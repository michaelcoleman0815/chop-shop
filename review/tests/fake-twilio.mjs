// A stand-in for Twilio Verify, for the tests: it checks the account's credentials, "texts" a code by keeping
// it (the tests read it from `sent`), allows five codes per number, and approves the right code once.

import { createServer } from 'node:http'

export async function fakeTwilio({ sid, token, service }) {
  const pending = new Map()
  const sent = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const form = new URLSearchParams(Buffer.concat(chunks).toString())
    const reply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.headers.authorization !== `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`) return reply(401, { code: 20003 })
    const to = form.get('To')
    if (req.url === `/v2/Services/${service}/Verifications`) {
      const count = sent.filter((s) => s.to === to).length
      if (count >= 5) return reply(429, { code: 60203 })
      const code = String(100000 + Math.floor(Math.random() * 900000))
      pending.set(to, code)
      sent.push({ to, code, channel: form.get('Channel') })
      return reply(201, { status: 'pending', to })
    }
    if (req.url === `/v2/Services/${service}/VerificationCheck`) {
      if (!pending.has(to)) return reply(404, { code: 20404 })
      if (pending.get(to) !== form.get('Code')) return reply(200, { status: 'pending' })
      pending.delete(to)
      return reply(200, { status: 'approved' })
    }
    reply(404, { code: 20404 })
  })
  await new Promise((resolve) => server.listen(0, resolve))
  return { url: `http://localhost:${server.address().port}`, sent, close: () => server.close() }
}
