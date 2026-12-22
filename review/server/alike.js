// Which shots in a burst are the same moment, asked of Claude: the page sends the small pictures of up to 16 photos
// taken one after another, and Claude says which are repeats of one moment and which of each it would keep.
//
// Its key comes from the page's Settings (server/keys.js), or from Cloudflare as a Secret:
//   ANTHROPIC_API_KEY   a key from the Claude Console (platform.claude.com → API keys). It stays on the server: the
//                       page never sees it, and only the media team can ask.
// Without it the page finds near-identical photos by their pixels alone, and keeps anything where somebody moved.
//
// The key is used only for this, with the model and instructions fixed here: the page sends pictures and names,
// nothing else.

import { fail } from './util.js'

const api = (env) => env.CLAUDE_API || 'https://api.anthropic.com'
export const MODEL = 'claude-opus-5-5'
export const MOST = 16
// A thumbnail is about 25 KB; a busy one can be three times that.
const MOST_BYTES = 200 * 1024
const TYPES = ['image/jpeg', 'image/png', 'image/webp']

export function claudeReady(env) {
  return Boolean(env.ANTHROPIC_API_KEY)
}

const SYSTEM = `You sort a church photographer's shots before the pastors look at them. Storage is limited, so when the photographer pressed the shutter several times on the same moment, only the best frame is kept and the rest are deleted.

You see photos taken one after another, numbered in the order they were shot, at thumbnail size.

Find the sets that are the same moment: the same people in the same place, framed the same way, that someone looking through the album would see as repeats. Small changes still make a repeat: a hand moved a little, a head tilted, a mouth half open, a baby wriggling, the camera nudged.

A photo is its own moment, and belongs in no set, when it shows something the others don't: a different pose or gesture that changes the picture, people turning to each other, an expression worth keeping (a laugh beside a smile), different people in the frame, or a clearly different framing or zoom.

In each set, keep the frame a photographer would deliver: sharp, eyes open, a natural expression, nobody blinking, caught mid-word or blurred by movement, and nothing in front of a face. Say why in a few words, for the media team (for example "Eyes open and the baby is looking up").

When you aren't sure two photos are the same moment, leave them apart: a wrong deletion loses a moment for good, while a missed repeat only costs a little space. Photos that are each their own moment are simply left out of the answer.`

const SCHEMA = {
  type: 'object',
  properties: {
    sets: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          photos: { type: 'array', items: { type: 'integer' }, description: 'The photo numbers in this set.' },
          keep: { type: 'integer', description: 'The number of the photo to keep.' },
          why: { type: 'string', description: 'Why that one, in a few words.' }
        },
        required: ['photos', 'keep', 'why'],
        additionalProperties: false
      }
    }
  },
  required: ['sets'],
  additionalProperties: false
}

// The photos as the page sends them: [{ name, type, data }], data being the picture in base64.
export function checkPhotos(photos) {
  if (!Array.isArray(photos) || photos.length < 2 || photos.length > MOST) {
    fail(400, 'bad-photos', `Send between 2 and ${MOST} photos to compare.`)
  }
  return photos.map((p) => {
    const ok = p && typeof p.name === 'string' && TYPES.includes(p.type) && typeof p.data === 'string' && p.data.length > 0 && p.data.length <= MOST_BYTES
    if (!ok) fail(400, 'bad-photos', 'A picture the page sent couldn’t be read. Reload the page and try again.')
    return { name: p.name.slice(0, 200), type: p.type, data: p.data }
  })
}

// Claude's answer, checked: numbers that exist, each photo in one set at most, at least two to a set, and the
// one kept among them. Numbers come back counted from 0, as the page sent them.
export function readSets(answer, count) {
  const used = new Set()
  const sets = []
  for (const s of Array.isArray(answer?.sets) ? answer.sets : []) {
    const photos = [...new Set((Array.isArray(s?.photos) ? s.photos : []).filter((n) => Number.isInteger(n) && n >= 1 && n <= count && !used.has(n)))]
    if (photos.length < 2 || !photos.includes(s.keep)) continue
    photos.forEach((n) => used.add(n))
    sets.push({ photos: photos.sort((a, b) => a - b).map((n) => n - 1), keep: s.keep - 1, why: typeof s.why === 'string' ? s.why.slice(0, 200) : '' })
  }
  return sets
}

// What went wrong, in words the media team can act on.
async function refused(response) {
  let message = ''
  try {
    message = (await response.json())?.error?.message || ''
  } catch {
    // An answer that isn't JSON says nothing more.
  }
  const s = response.status
  if (s === 401 || s === 403) fail(503, 'claude-key', 'Anthropic turned down the Claude key. Make a new one in the Claude Console and put it in Settings, under your initial.')
  if (/credit balance/i.test(message)) fail(503, 'claude-credit', 'The Anthropic account has no credit left. Add some in the Claude Console, under Billing.')
  if (s === 429 || s === 529 || s >= 500) fail(429, 'claude-busy', 'Claude is busy. Trying again in a moment.')
  fail(502, 'claude-failed', `Claude couldn’t look at these photos (${s}${message ? `: ${message.slice(0, 160)}` : ''}).`)
}

export async function sameMoments(env, photos) {
  if (!claudeReady(env)) fail(503, 'no-claude', 'Claude isn’t on yet. Add its key in Settings, under your initial.')
  const content = []
  photos.forEach((p, k) => {
    content.push({ type: 'text', text: `Photo ${k + 1}: ${p.name}` })
    content.push({ type: 'image', source: { type: 'base64', media_type: p.type, data: p.data } })
  })
  content.push({ type: 'text', text: `Which of these ${photos.length} photos are the same moment, and which of each would you keep?` })
  let response
  try {
    response = await fetch(`${api(env)}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2026-10-21',
        // If Claude declines (it shouldn't, for church photos), the same request goes to the model Anthropic picks.
        'anthropic-beta': 'server-side-fallback-2026-07-01'
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 16000,
        system: SYSTEM,
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
        fallbacks: 'default',
        messages: [{ role: 'user', content }]
      })
    })
  } catch {
    fail(429, 'claude-busy', 'Claude couldn’t be reached. Trying again in a moment.')
  }
  if (!response.ok) await refused(response)
  const message = await response.json()
  // Declined or cut short: nothing is called a repeat, so nothing is deleted.
  if (message.stop_reason === 'refusal' || message.stop_reason === 'max_tokens') return { sets: [], unsure: true }
  const text = (message.content || []).find((b) => b.type === 'text')?.text
  let answer
  try {
    answer = JSON.parse(text)
  } catch {
    return { sets: [], unsure: true }
  }
  return { sets: readSets(answer, photos.length) }
}
