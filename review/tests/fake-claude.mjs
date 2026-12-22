// A stand-in for the Claude API, for the tests and for trying the page without a key: POST /v1/messages as
// server/alike.js sends it. It checks the key and the request, then answers from the photos' names, so a test (or
// a person trying the page) decides what Claude would say: `answer(names)` returns { sets: [{ photos, keep, why }] }
// with photo numbers counted from 1, as Claude's are. `trouble` makes the next answers fail: an HTTP status, or
// 'refusal'.

import { createServer } from 'node:http'

export async function fakeClaude({ key = 'test-key', answer = () => ({ sets: [] }), port = 0 } = {}) {
  const calls = []
  const state = { trouble: [] }
  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      const data = Buffer.from(JSON.stringify(body))
      res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': data.length })
      res.end(data)
    }
    // Listing models is how a key is checked before it's saved.
    if (req.method === 'GET' && req.url.startsWith('/v1/models')) {
      const trouble = state.trouble.shift()
      if (typeof trouble === 'number') return send(trouble, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })
      return req.headers['x-api-key'] === key ? send(200, { data: [], has_more: false }) : send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })
    }
    if (req.method !== 'POST' || req.url !== '/v1/messages') return send(404, { type: 'error', error: { type: 'not_found_error', message: 'Not found' } })
    const chunks = []
    for await (const c of req) chunks.push(c)
    const request = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (req.headers['x-api-key'] !== key) return send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })
    const content = request.messages?.[0]?.content || []
    const names = content.filter((b) => b.type === 'text' && /^Photo \d+: /.test(b.text)).map((b) => b.text.replace(/^Photo \d+: /, ''))
    const images = content.filter((b) => b.type === 'image')
    calls.push({ headers: req.headers, request, names, images: images.length })
    const trouble = state.trouble.shift()
    if (trouble === 'credit') return send(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } })
    if (typeof trouble === 'number') return send(trouble, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } })
    const stop = trouble === 'refusal' ? 'refusal' : 'end_turn'
    const text = trouble === 'refusal' ? '' : JSON.stringify(answer(names))
    send(200, {
      id: `msg_${calls.length}`,
      type: 'message',
      role: 'assistant',
      model: request.model,
      content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text }],
      stop_reason: stop,
      usage: { input_tokens: 100 * images.length, output_tokens: 200 }
    })
  })
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    trouble: (...next) => state.trouble.push(...next),
    close: () => new Promise((resolve) => server.close(resolve))
  }
}

// Run on its own for the local server: node tests/fake-claude.mjs 8793, then CLAUDE_API=http://127.0.0.1:8793
// ANTHROPIC_API_KEY=test-key. It calls shots repeats when their numbers are within 2 of each other and keeps the
// middle one.
if (import.meta.url === `file://${process.argv[1]}`) {
  const number = (name) => Number((/(\d+)\D*$/.exec(name) || [])[1])
  const near = (names) => {
    const sets = []
    let run = [1]
    for (let k = 2; k <= names.length; k++) {
      if (number(names[k - 1]) - number(names[k - 2]) <= 2) run.push(k)
      else {
        if (run.length > 1) sets.push(run)
        run = [k]
      }
    }
    if (run.length > 1) sets.push(run)
    return { sets: sets.map((photos) => ({ photos, keep: photos[photos.length >> 1], why: 'Sharpest, and eyes open' })) }
  }
  const fake = await fakeClaude({ answer: near, port: Number(process.argv[2] || 8793) })
  console.log(`Stand-in Claude at ${fake.url} (key "test-key")`)
}
