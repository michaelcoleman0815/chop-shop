// The whole review loop through the server, on the local D1 and R2 stand-ins: setting up, adding a pastor,
// signing in with a link, uploading in parts, sending, answering, a fixed version, and cleaning up.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { d1, r2 } from '../scripts/local.mjs'
import { handle, parseRange, folderUrl } from '../server/app.js'
import { fakeDrive, serviceAccount } from './fake-drive.mjs'
import { fakePush, fakePhone } from './fake-push.mjs'
import { fakeClaude } from './fake-claude.mjs'
import { execFileSync } from 'node:child_process'
import { folderId } from '../server/drive.js'
import { createServer } from 'node:http'
import { sermonLink, tidyClips } from '../server/clips.js'
import { database } from '../server/util.js'
import { stampOf, stamped } from '../scripts/stamp.mjs'

const ORIGIN = 'https://tlcmedia.cutalong.io'

function world({ outbox = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tlc-review-'))
  const env = { DB: d1(':memory:'), FILES: r2(dir), SETUP_CODE: 'grace-2026', ...(outbox ? { OUTBOX: outbox } : {}) }
  return { env, done: () => rmSync(dir, { recursive: true, force: true }) }
}

// A browser: keeps its cookie, sends JSON or bytes, says where it came from.
function browser(env, ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)') {
  let jar = ''
  const call = async (method, path, { json, body, headers = {} } = {}) => {
    const h = new Headers({ 'User-Agent': ua, ...headers })
    if (jar) h.set('Cookie', jar)
    if (method !== 'GET') h.set('Origin', ORIGIN)
    let payload = body
    if (json !== undefined) {
      h.set('Content-Type', 'application/json')
      payload = JSON.stringify(json)
    }
    const response = await handle(new Request(ORIGIN + path, { method, headers: h, body: payload }), env, {})
    const set = response.headers.get('Set-Cookie')
    if (set) jar = /Max-Age=0/.test(set) ? '' : set.split(';')[0]
    return response
  }
  const api = async (method, path, options) => {
    const response = await call(method, path, options)
    const data = await response.json()
    return { status: response.status, ...data }
  }
  return { call, api, signedIn: () => Boolean(jar) }
}

async function signInWith(env, link, ua) {
  const b = browser(env, ua)
  const response = await b.call('GET', new URL(link).pathname + new URL(link).search)
  return { b, response }
}

test('the page asks for the code as it is now, so no phone is left on an old copy', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
  assert.equal(html, stamped(html, stampOf()), 'public/js or app.css changed: run npm run stamp')
  assert.ok(!/(href|src)="\/(js\/|app\.css)/.test(html))
  // Its modules ask for each other by name, so they all come from under the same stamp.
  const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8')
  assert.ok(!/from '\//.test(app))
})

test('a sign-in link only ever goes somewhere on this site afterwards', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const dave = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })).person
    const key = new URL((await lead.api('POST', `/api/people/${dave.id}/link`, { json: {} })).url).pathname.slice(4)
    const goes = async (b, to, k = key) => (await b.call('GET', `/in/${k}?to=${to}`)).headers.get('Location')
    for (const bad of ['/%09/evil.example/sign-in', '/%09%5Cevil.example', '//evil.example', '/%5Cevil.example', 'https://evil.example',
      '/%0A/evil.example', '%09//evil.example', '/in/other', '/i%09n/other', 'javascript:alert(1)']) {
      assert.equal(await goes(lead, bad, 'not-a-real-key'), '/', bad)
      assert.equal(await goes(browser(env), bad), '/', bad)
    }
    assert.equal(await goes(lead, encodeURIComponent('/r/abc?x=1#top'), 'not-a-real-key'), '/r/abc?x=1#top')
  } finally {
    done()
  }
})

test('a folder link is made safe to open, and opens the same for everyone', () => {
  const id = 'exampleFolder1'
  assert.equal(folderUrl(`https://drive.google.com/drive/folders/${id}?usp=sharing`), `https://drive.google.com/drive/folders/${id}?usp=sharing`)
  assert.equal(folderUrl(`  drive.google.com/drive/folders/${id} `), `https://drive.google.com/drive/folders/${id}`)
  assert.equal(folderUrl(`https://drive.google.com/drive/u/1/folders/${id}`), `https://drive.google.com/drive/folders/${id}`, 'not the paster’s own second account')
  assert.equal(folderUrl('http://www.dropbox.com/sh/abc'), 'https://www.dropbox.com/sh/abc')
  for (const bad of ['', 'raw photos', 'Raw', 'javascript:alert(1)', 'data:text/html,hi', 'ftp://example.org/x', 'https://localhost/x', 'https://name:word@drive.google.com/x', '//evil', null, 7]) {
    assert.throws(() => folderUrl(bad), /doesn’t look like a link/, String(bad))
  }
})

test('everyone signed in sees the folders; only the media team changes them', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const dave = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })).person
    const { b: pastor } = await signInWith(env, (await lead.api('POST', `/api/people/${dave.id}/link`, { json: {} })).url)
    assert.equal((await browser(env).api('GET', '/api/folders')).status, 401)
    assert.deepEqual((await pastor.api('GET', '/api/folders')).folders, [])
    assert.equal((await pastor.api('GET', '/api/me')).folders, 0)

    assert.equal((await lead.api('POST', '/api/folders', { json: { name: ' ', url: 'https://drive.google.com/a' } })).error, 'no-name')
    assert.equal((await lead.api('POST', '/api/folders', { json: { name: 'Raw photos', url: 'nope' } })).error, 'not-a-link')
    const raw = (await lead.api('POST', '/api/folders', { json: { name: 'Raw photos', url: 'https://drive.google.com/drive/folders/raw' } })).folder
    await lead.api('POST', '/api/folders', { json: { name: 'Approved photos', url: 'https://drive.google.com/drive/folders/approved' } })
    assert.deepEqual((await pastor.api('GET', '/api/folders')).folders.map((f) => f.name), ['Raw photos', 'Approved photos'])
    assert.equal((await pastor.api('GET', '/api/me')).folders, 2)

    for (const [method, path] of [['POST', '/api/folders'], ['PATCH', `/api/folders/${raw.id}`], ['DELETE', `/api/folders/${raw.id}`]]) {
      assert.equal((await pastor.api(method, path, { json: { name: 'Mine', url: 'https://example.org/x' } })).status, 403, method)
    }
    // Changing the name keeps the link, and the other way round.
    assert.deepEqual((({ name, url }) => ({ name, url }))((await lead.api('PATCH', `/api/folders/${raw.id}`, { json: { name: 'Raw pictures' } })).folder), { name: 'Raw pictures', url: 'https://drive.google.com/drive/folders/raw' })
    assert.equal((await lead.api('PATCH', `/api/folders/${raw.id}`, { json: { url: 'javascript:alert(1)' } })).status, 400)
    assert.equal((await lead.api('DELETE', `/api/folders/${raw.id}`)).status, 200)
    assert.equal((await lead.api('DELETE', `/api/folders/${raw.id}`)).status, 404)
    assert.deepEqual((await pastor.api('GET', '/api/folders')).folders.map((f) => f.name), ['Approved photos'])
  } finally {
    done()
  }
})

test('a range header reads as the bytes it names', () => {
  assert.deepEqual(parseRange('bytes=0-1', 10), { start: 0, end: 1 })
  assert.deepEqual(parseRange('bytes=5-', 10), { start: 5, end: 9 })
  assert.deepEqual(parseRange('bytes=-3', 10), { start: 7, end: 9 })
  assert.deepEqual(parseRange('bytes=8-100', 10), { start: 8, end: 9 })
  assert.equal(parseRange('bytes=10-', 10), 'bad')
  assert.equal(parseRange('items=0-1', 10), 'bad')
  assert.equal(parseRange(null, 10), null)
})

test('the review loop, from setup to a fixed version', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')

    // Nobody yet: the page offers setup, and only with the right code.
    assert.equal((await lead.api('GET', '/api/me')).setup, true)
    assert.equal((await lead.api('POST', '/api/setup', { json: { code: 'nope', name: 'Sam' } })).status, 403)
    const setup = await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    assert.equal(setup.ok, true)
    assert.equal(setup.me.role, 'team')
    assert.equal((await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Someone else' } })).status, 409)
    const me = await lead.api('GET', '/api/me')
    assert.equal(me.me.name, 'Sam Rivera')
    assert.equal(me.setup, false)
    assert.deepEqual(me.can, { email: false, text: false, login: false })

    // A pastor, and their link. Nothing is sent without a service; the team gets the message to send by hand.
    const added = await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave Collins', phone: '(615) 555-0142' } })
    assert.equal(added.person.role, 'pastor')
    const invite = await lead.api('POST', `/api/people/${added.person.id}/link`, { json: { send: true } })
    assert.equal(invite.sent, null)
    assert.match(invite.message, /^Hi Pastor Dave, you’re on TLC Media review/)
    assert.match(invite.sms, /^sms:6155550142\?&body=/)
    assert.equal(invite.mailto, null)

    // Opening the link signs the phone in, and an outsider without it gets nowhere.
    const { b: dave, response: opened } = await signInWith(env, invite.url)
    assert.equal(opened.status, 303)
    assert.equal(opened.headers.get('Location'), '/')
    assert.match(opened.headers.get('Set-Cookie'), /HttpOnly; SameSite=Lax; Max-Age=34560000; Secure/)
    assert.equal((await dave.api('GET', '/api/me')).me.role, 'pastor')
    assert.equal((await dave.api('GET', '/api/people')).status, 403)
    const stranger = browser(env)
    assert.equal((await stranger.api('GET', '/api/requests')).status, 401)
    const bad = await stranger.call('GET', '/in/not-a-real-key')
    assert.equal(bad.headers.get('Location'), '/?link=old')

    // A review. The pastor is asked by default.
    const made = await lead.api('POST', '/api/requests', { json: { title: 'Sunday, December 7' } })
    let detail = await lead.api('GET', `/api/requests/${made.id}`)
    assert.deepEqual(detail.reviewers.map((p) => p.name), ['Pastor Dave Collins'])
    assert.equal((await dave.api('GET', `/api/requests/${made.id}`)).status, 404, 'a draft is the team’s alone')

    // A 9 MB video goes up in two parts, with a poster picture.
    const size = 9 * 1024 * 1024
    const video = new Uint8Array(size).map((_, i) => i % 251)
    const up = await lead.api('POST', `/api/requests/${made.id}/uploads`, { json: { name: 'welcome.mp4', type: 'video/mp4', size, kind: 'video' } })
    assert.equal(up.parts, 2)
    const parts = []
    for (let n = 1; n <= up.parts; n++) {
      const slice = video.slice((n - 1) * up.partSize, n * up.partSize)
      parts.push(await lead.api('PUT', `/api/uploads/${up.id}/part/${n}`, { body: slice, headers: { 'Content-Type': 'application/octet-stream' } }))
    }
    assert.equal((await lead.api('PUT', `/api/uploads/${up.id}/thumb`, { body: new Uint8Array([255, 216, 255]), headers: { 'Content-Type': 'image/jpeg' } })).ok, true)
    const finished = await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts, width: 1920, height: 1080, duration: 12.5 } })
    assert.equal(finished.ok, true)

    // A photo too, in one part.
    const photo = await lead.api('POST', `/api/requests/${made.id}/uploads`, { json: { name: 'choir.jpg', type: 'image/jpeg', size: 4, kind: 'photo' } })
    const only = await lead.api('PUT', `/api/uploads/${photo.id}/part/1`, { body: new Uint8Array([1, 2, 3, 4]), headers: { 'Content-Type': 'application/octet-stream' } })
    assert.equal((await lead.api('POST', `/api/uploads/${photo.id}/done`, { json: { parts: [only], width: 4000, height: 3000 } })).ok, true)

    detail = await lead.api('GET', `/api/requests/${made.id}`)
    assert.equal(detail.items.length, 2)
    assert.equal(detail.request.things, '1 photo and 1 video')
    const [clip, choir] = detail.items
    assert.equal(clip.current.size, size)
    assert.equal(clip.current.thumb, true)
    assert.equal(clip.current.duration, 12.5)

    // Sending: one link each, pointing at the review, with the words ready.
    const sent = await lead.api('POST', `/api/requests/${made.id}/send`, { json: {} })
    assert.equal(sent.results.length, 1)
    assert.match(sent.results[0].message, /TLC Media has 1 photo and 1 video for “Sunday, December 7” ready for you to look at/)
    assert.match(sent.results[0].url, /\?to=%2Fr%2F/)

    // The pastor sees it waiting, and can play the video from any point.
    let list = await dave.api('GET', '/api/requests')
    assert.equal(list.requests.length, 1)
    assert.deepEqual(list.requests[0].mine, { approved: 0, changes: 0, out: 0, skipped: 0, waiting: 2, finished: false })
    assert.equal(list.requests[0].reviewers, undefined, 'a pastor doesn’t see everyone’s answers')
    const ranged = await dave.call('GET', `/api/files/${clip.current.id}/original`, { headers: { Range: 'bytes=8388600-8388610' } })
    assert.equal(ranged.status, 206)
    assert.equal(ranged.headers.get('Content-Range'), `bytes 8388600-8388610/${size}`)
    assert.deepEqual([...new Uint8Array(await ranged.arrayBuffer())], [...video.slice(8388600, 8388611)])
    assert.equal((await stranger.call('GET', `/api/files/${clip.current.id}/original`)).status, 401)

    // Looks good on the video; a voice note pinned on the photo means it needs changes.
    assert.equal((await dave.api('PUT', `/api/versions/${clip.current.id}/decision`, { json: { verdict: 'approved' } })).finished, false)
    const form = new FormData()
    form.set('text', 'Please crop out the boy in the back row')
    form.set('x', '0.81')
    form.set('y', '0.22')
    form.set('seconds', '4.2')
    form.set('voice', new Blob([new Uint8Array(500)], { type: 'audio/mp4' }), 'voice.m4a')
    const note = await dave.api('POST', `/api/versions/${choir.current.id}/notes`, { body: form })
    assert.equal(note.verdict, 'changes')
    assert.equal(note.finished, false, 'answering the last one isn’t sending the answers')
    assert.equal((await dave.api('POST', `/api/requests/${made.id}/all`, { json: { do: 'send' } })).finished, true)
    assert.equal(note.note.x, 0.81)
    assert.equal((await dave.call('GET', `/api/notes/${note.note.id}/voice`)).headers.get('Content-Type'), 'audio/mp4')

    // The team sees every answer.
    let summary = (await lead.api('GET', '/api/requests')).requests[0]
    assert.equal(summary.status, 'changes')
    assert.deepEqual(summary.reviewers.map((p) => [p.approved, p.changes, p.waiting]), [[1, 1, 0]])
    assert.equal(summary.openNotes, 1)

    // A fixed photo: the pastor looks again, and the old note stays with the old version.
    const fix = await lead.api('POST', `/api/requests/${made.id}/uploads`, { json: { name: 'choir-cropped.jpg', type: 'image/jpeg', size: 3, kind: 'photo', itemId: choir.id } })
    const fixPart = await lead.api('PUT', `/api/uploads/${fix.id}/part/1`, { body: new Uint8Array([9, 9, 9]), headers: { 'Content-Type': 'application/octet-stream' } })
    await lead.api('POST', `/api/uploads/${fix.id}/done`, { json: { parts: [fixPart] } })
    detail = await lead.api('GET', `/api/requests/${made.id}`)
    const fixed = detail.items.find((i) => i.id === choir.id)
    assert.equal(fixed.current.number, 2)
    assert.equal(fixed.earlier[0].notes[0].text, 'Please crop out the boy in the back row')
    list = await dave.api('GET', '/api/requests')
    assert.deepEqual(list.requests[0].mine, { approved: 1, changes: 0, out: 0, skipped: 0, waiting: 1, finished: false })
    assert.equal((await dave.api('PUT', `/api/versions/${choir.current.id}/decision`, { json: { verdict: 'approved' } })).status, 409, 'the old version can’t be answered')
    assert.equal((await dave.api('PUT', `/api/versions/${fixed.current.id}/decision`, { json: { verdict: 'approved' } })).finished, false)
    assert.equal((await dave.api('POST', `/api/requests/${made.id}/all`, { json: { do: 'send' } })).finished, true)
    summary = (await lead.api('GET', '/api/requests')).requests[0]
    assert.equal(summary.status, 'approved')

    // Another site can't write with the pastor's cookie.
    const forged = await handle(new Request(`${ORIGIN}/api/versions/${fixed.current.id}/decision`, {
      method: 'PUT', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"verdict":"changes"}'
    }), env, {})
    assert.equal(forged.status, 403)

    // Signing the pastor out everywhere stops their phone and their links.
    await lead.api('POST', `/api/people/${added.person.id}/signout`, { json: {} })
    assert.equal((await dave.api('GET', '/api/requests')).status, 401)
    assert.equal((await signInWith(env, invite.url)).response.headers.get('Location'), '/?link=old')

    // Deleting the review takes its files with it.
    assert.ok(env.FILES.keys().length >= 5)
    await lead.api('DELETE', `/api/requests/${made.id}`)
    assert.deepEqual(env.FILES.keys(), [])
  } finally {
    done()
  }
})

test('with sending set up, reviews and new links go out by text or email, and the sender hears when a pastor finishes', async () => {
  const outbox = []
  const { env, done } = world({ outbox })
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const text = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Ruth', phone: '615 555 0199' } })).person
    const mail = (await lead.api('POST', '/api/people', { json: { name: 'Elder Joe Park', email: 'Joe@Example.org' } })).person
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Easter photos' } })
    const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name: 'a.jpg', type: 'image/jpeg', size: 2, kind: 'photo' } })
    const p = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([1, 2]), headers: { 'Content-Type': 'application/octet-stream' } })
    await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [p] } })

    const sent = await lead.api('POST', `/api/requests/${r.id}/send`, { json: { auto: true } })
    assert.deepEqual(sent.results.map((x) => [x.person.name, x.sent]).sort(), [['Elder Joe Park', 'email'], ['Pastor Ruth', 'text']])
    assert.deepEqual(outbox.map((m) => [m.by, m.to]).sort(), [['email', 'joe@example.org'], ['text', '+16155550199']])
    assert.match(outbox.find((m) => m.by === 'text').body, /^Hi Pastor Ruth, TLC Media has 1 photo for “Easter photos”/)

    // A reminder says so.
    outbox.length = 0
    await lead.api('POST', `/api/requests/${r.id}/send`, { json: { auto: true, only: [text.id] } })
    assert.match(outbox[0].body, /a reminder from TLC Media: “Easter photos” is still waiting for you/)

    // Ruth opens the review link and approves; Sam gets an email saying she finished.
    const ruthLink = sent.results.find((x) => x.person.id === text.id).url
    const { b: ruth, response } = await signInWith(env, ruthLink)
    assert.equal(response.headers.get('Location'), `/r/${r.id}`)
    const item = (await ruth.api('GET', `/api/requests/${r.id}`)).items[0]
    outbox.length = 0
    assert.equal((await ruth.api('PUT', `/api/versions/${item.current.id}/decision`, { json: { verdict: 'approved' } })).finished, false)
    assert.equal(outbox.length, 0)
    assert.equal((await ruth.api('POST', `/api/requests/${r.id}/all`, { json: { do: 'send' } })).finished, true)
    assert.equal(outbox.length, 1)
    assert.equal(outbox[0].to, 'sam@example.org')
    assert.match(outbox[0].body, /Pastor Ruth finished looking at “Easter photos”: approved/)
  } finally {
    done()
  }
})

test('the last person on the media team stays on it', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env)
    const setup = await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam' } })
    assert.equal((await lead.api('PATCH', `/api/people/${setup.me.id}`, { json: { role: 'pastor' } })).status, 409)
    assert.equal((await lead.api('DELETE', `/api/people/${setup.me.id}`)).status, 409)
  } finally {
    done()
  }
})

test('a Sunday of 300 photos: checked to approve, all at once or one by one, the unchecked not answered, every request inside D1’s 50 queries', async () => {
  const outbox = []
  const { env, done } = world({ outbox })
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const pastor = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave Collins', phone: '615 555 0142' } })).person
    await lead.api('POST', '/api/people', { json: { name: 'Pastor Ruth Okafor', email: 'ruth@example.org' } })
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Sunday, December 7' } })

    // Uploaded out of order, as several at once finish; each says where it belongs.
    const order = Array.from({ length: 300 }, (_, k) => k).sort((a, b) => ((a * 7919) % 300) - ((b * 7919) % 300))
    for (const k of order) {
      const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name: `IMG_${String(k + 1).padStart(4, '0')}.jpg`, type: 'image/jpeg', size: 1, kind: 'photo', position: k + 1 } })
      const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([k % 256]), headers: { 'Content-Type': 'application/octet-stream' } })
      await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })
    }
    // Each request below may use at most 50 statements, counting every statement of a batch.
    const counted = async (b, method, path, options) => {
      const before = env.DB.queries
      const result = await b.api(method, path, options)
      const used = env.DB.queries - before
      assert.ok(used <= 50, `${method} ${path} used ${used} queries`)
      return result
    }
    let detail = await counted(lead, 'GET', `/api/requests/${r.id}`)
    assert.equal(detail.items.length, 300)
    assert.deepEqual(detail.items.slice(0, 3).map((i) => i.current.name), ['IMG_0001.jpg', 'IMG_0002.jpg', 'IMG_0003.jpg'], 'shooting order')
    assert.equal(detail.request.things, '300 photos')
    const sent = await counted(lead, 'POST', `/api/requests/${r.id}/send`, { json: { auto: true } })
    assert.match(outbox.find((m) => m.by === 'text').body, /300 photos for “Sunday, December 7”/)

    const { b: dave } = await signInWith(env, sent.results.find((x) => x.person.id === pastor.id).url)
    detail = await counted(dave, 'GET', `/api/requests/${r.id}`)
    const [a, b, c] = [detail.items[4], detail.items[41], detail.items[200]].map((i) => i.current.id)
    const mineNow = async () => (await counted(dave, 'GET', '/api/requests')).requests[0].mine

    // Check all, and uncheck all, each in one go.
    assert.equal((await counted(dave, 'POST', `/api/requests/${r.id}/all`, { json: { do: 'check' } })).changed, 300)
    assert.deepEqual(await mineNow(), { approved: 300, changes: 0, out: 0, skipped: 0, waiting: 0, finished: false }, 'checking all is not finishing')
    assert.equal((await counted(dave, 'POST', `/api/requests/${r.id}/all`, { json: { do: 'uncheck' } })).changed, 300)
    assert.deepEqual(await mineNow(), { approved: 0, changes: 0, out: 0, skipped: 0, waiting: 300, finished: false })

    // Check all again, uncheck two, and ask for a change on a third.
    await counted(dave, 'POST', `/api/requests/${r.id}/all`, { json: { do: 'check' } })
    await counted(dave, 'PUT', `/api/versions/${a}/decision`, { json: { verdict: null } })
    await counted(dave, 'PUT', `/api/versions/${b}/decision`, { json: { verdict: null } })
    await counted(dave, 'PUT', `/api/versions/${c}/decision`, { json: { verdict: 'changes' } })
    const form = new FormData()
    form.set('text', 'Brighten this one, it’s dark on the left')
    await counted(dave, 'POST', `/api/versions/${c}/notes`, { body: form })
    assert.deepEqual(await mineNow(), { approved: 297, changes: 1, out: 0, skipped: 0, waiting: 2, finished: false })
    // Unchecking all keeps the change asked for.
    await counted(dave, 'POST', `/api/requests/${r.id}/all`, { json: { do: 'uncheck' } })
    assert.deepEqual(await mineNow(), { approved: 0, changes: 1, out: 0, skipped: 0, waiting: 299, finished: false })
    await counted(dave, 'POST', `/api/requests/${r.id}/all`, { json: { do: 'check' } })
    await dave.api('PUT', `/api/versions/${a}/decision`, { json: { verdict: null } })
    await dave.api('PUT', `/api/versions/${b}/decision`, { json: { verdict: null } })

    // Nobody has been told Dave finished: he hasn't sent his answers.
    assert.equal(outbox.filter((m) => /finished looking/.test(m.body)).length, 0)

    // Sending: what's still unchecked says it was never answered, which isn't a no, and the sender hears.
    outbox.length = 0
    const sentAnswers = await counted(dave, 'POST', `/api/requests/${r.id}/all`, { json: { do: 'send' } })
    assert.equal(sentAnswers.changed, 2)
    assert.equal(sentAnswers.finished, true)
    assert.deepEqual(await mineNow(), { approved: 297, changes: 1, out: 0, skipped: 2, waiting: 0, finished: true })
    assert.match(outbox[0].body, /Pastor Dave Collins finished looking at “Sunday, December 7”: 297 approved, 1 needs changes, 2 not answered/)
    // Sending again changes nothing.
    assert.equal((await dave.api('POST', `/api/requests/${r.id}/all`, { json: { do: 'send' } })).changed, 0)
    assert.equal((await dave.api('POST', `/api/requests/${r.id}/all`, { json: { do: 'tidy' } })).status, 400)

    const summary = (await counted(lead, 'GET', '/api/requests')).requests[0]
    assert.equal(summary.status, 'changes')
    assert.equal(summary.thumbs.length, 0)
    assert.deepEqual(summary.reviewers.map((p) => [p.name, p.approved, p.changes, p.out, p.skipped, p.waiting]),
      [['Pastor Dave Collins', 297, 1, 0, 2, 0], ['Pastor Ruth Okafor', 0, 0, 0, 0, 300]])

    // Deleting all 300, with their files, still fits.
    assert.equal(env.FILES.keys().length, 300)
    await counted(lead, 'DELETE', `/api/requests/${r.id}`)
    assert.deepEqual(env.FILES.keys(), [])
  } finally {
    done()
  }
})

test('a Drive folder link reads as its folder', () => {
  assert.equal(folderId('https://drive.google.com/drive/folders/1AbCdEfGhIjK_lmn-op?usp=sharing'), '1AbCdEfGhIjK_lmn-op')
  assert.equal(folderId('https://drive.google.com/drive/u/1/folders/1AbCdEfGhIjK_lmn-op'), '1AbCdEfGhIjK_lmn-op')
  assert.equal(folderId('https://drive.google.com/open?id=1AbCdEfGhIjK_lmn-op'), '1AbCdEfGhIjK_lmn-op')
  assert.equal(folderId('  1AbCdEfGhIjK_lmn-op '), '1AbCdEfGhIjK_lmn-op')
  assert.equal(folderId('https://example.com/photos'), null)
})

test('a Google Drive folder comes in from Google, with Google’s pictures, once, and only when it’s shared', async () => {
  const sa = serviceAccount()
  const jpeg = (n) => Buffer.from(Array.from({ length: n }, (_, k) => k % 256))
  const items = {
    folderSunday01: { name: 'Sunday, December 7', mimeType: 'application/vnd.google-apps.folder', shared: true },
    imgTen00000001: { name: 'IMG_0010.jpg', mimeType: 'image/jpeg', parent: 'folderSunday01', bytes: jpeg(900), meta: { imageMediaMetadata: { width: 4000, height: 3000, rotation: 1 } } },
    imgTwo00000001: { name: 'IMG_0002.jpg', mimeType: 'image/jpeg', parent: 'folderSunday01', bytes: jpeg(700), meta: { imageMediaMetadata: { width: 4000, height: 3000 } } },
    imgOne00000001: { name: 'IMG_0001.HEIC', mimeType: 'image/heic', parent: 'folderSunday01', bytes: jpeg(800), meta: { imageMediaMetadata: { width: 4032, height: 3024, rotation: 1 } } },
    sermonClip0001: { name: 'sermon.mp4', mimeType: 'video/mp4', parent: 'folderSunday01', bytes: jpeg(1500), meta: { videoMediaMetadata: { width: 1080, height: 1920, durationMillis: '42000' } } },
    runSheet00001: { name: 'run sheet.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', parent: 'folderSunday01', bytes: jpeg(10) },
    editedFolder01: { name: 'Edited', mimeType: 'application/vnd.google-apps.folder', parent: 'folderSunday01' },
    folderPublic01: { name: 'Easter (anyone with the link)', mimeType: 'application/vnd.google-apps.folder', public: true },
    easterPhoto001: { name: 'easter.jpg', mimeType: 'image/jpeg', parent: 'folderPublic01', bytes: jpeg(300) },
    folderPrivate1: { name: 'Youth retreat', mimeType: 'application/vnd.google-apps.folder' },
    loneFile000001: { name: 'poster.jpg', mimeType: 'image/jpeg', shared: true, bytes: jpeg(5) }
  }
  const drive = await fakeDrive({ items, publicKey: sa.publicKey, email: sa.email, apiKey: 'test-api-key' })
  const outbox = []
  const { env, done } = world({ outbox })
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera' } })
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Sunday, December 7' } })

    // Not set up: the page says so, and offers nothing.
    assert.equal((await lead.api('GET', '/api/me')).drive, null)
    assert.equal((await lead.api('POST', `/api/requests/${r.id}/drive/look`, { json: { link: 'folderSunday01' } })).status, 503)

    // Set up with a service account: the page shows the address to share with.
    env.DRIVE_API = drive.url
    env.GOOGLE_SERVICE_ACCOUNT = JSON.stringify({ type: 'service_account', client_email: sa.email, private_key: sa.privateKey, token_uri: `${drive.url}/token` })
    assert.deepEqual((await lead.api('GET', '/api/me')).drive, { email: sa.email })

    const look = await lead.api('POST', `/api/requests/${r.id}/drive/look`, { json: { link: 'https://drive.google.com/drive/folders/folderSunday01?usp=sharing' } })
    assert.equal(look.folder.name, 'Sunday, December 7')
    assert.deepEqual(look.files.map((f) => [f.name, f.kind, f.already]),
      [['IMG_0001.HEIC', 'photo', false], ['IMG_0002.jpg', 'photo', false], ['IMG_0010.jpg', 'photo', false], ['sermon.mp4', 'video', false]])
    assert.deepEqual(look.folders.map((f) => f.name), ['Edited'])
    assert.equal(look.skipped, 1)

    // One file: the original byte for byte, Google's pictures for the screen and the grid, upright dimensions.
    const before = env.DB.queries
    const one = await lead.api('POST', `/api/requests/${r.id}/drive`, { json: { fileId: 'imgTen00000001', position: 3 } })
    assert.equal(one.ok, true)
    assert.ok(env.DB.queries - before <= 50)
    assert.deepEqual(drive.calls.thumbs.sort(), ['imgTen00000001@1800', 'imgTen00000001@400'])
    let detail = await lead.api('GET', `/api/requests/${r.id}`)
    const v = detail.items[0].current
    assert.deepEqual([v.name, v.width, v.height, v.view, v.thumb, v.size], ['IMG_0010.jpg', 3000, 4000, true, true, 900])
    const original = await lead.call('GET', `/api/files/${v.id}/original`)
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), items.imgTen00000001.bytes)

    // Again: nothing new, and the folder says it's already here.
    assert.equal((await lead.api('POST', `/api/requests/${r.id}/drive`, { json: { fileId: 'imgTen00000001', position: 3 } })).already, true)
    assert.equal(drive.calls.media, 1)
    const again = await lead.api('POST', `/api/requests/${r.id}/drive/look`, { json: { link: 'folderSunday01' } })
    assert.deepEqual(again.files.filter((f) => f.already).map((f) => f.name), ['IMG_0010.jpg'])

    // An iPhone photo and a vertical video, in the folder's order.
    await lead.api('POST', `/api/requests/${r.id}/drive`, { json: { fileId: 'imgOne00000001', position: 1 } })
    await lead.api('POST', `/api/requests/${r.id}/drive`, { json: { fileId: 'sermonClip0001', position: 4 } })
    detail = await lead.api('GET', `/api/requests/${r.id}`)
    assert.deepEqual(detail.items.map((i) => [i.current.name, i.kind]), [['IMG_0001.HEIC', 'photo'], ['IMG_0010.jpg', 'photo'], ['sermon.mp4', 'video']])
    assert.equal(detail.items[0].current.view, true, 'a HEIC photo shows from Google’s picture of it')
    assert.deepEqual([detail.items[2].current.width, detail.items[2].current.height, detail.items[2].current.duration], [1080, 1920, 42])
    assert.equal(drive.calls.token, 1, 'one sign-in, kept for the hour')

    // Not a document, not a lone file, not a folder nobody shared.
    assert.equal((await lead.api('POST', `/api/requests/${r.id}/drive`, { json: { fileId: 'runSheet00001' } })).status, 415)
    const lone = await lead.api('POST', `/api/requests/${r.id}/drive/look`, { json: { link: 'https://drive.google.com/file/d/loneFile000001/view' } })
    assert.equal(lone.status, 400)
    const file = await lead.api('POST', `/api/requests/${r.id}/drive/look`, { json: { link: 'loneFile000001' } })
    assert.equal(file.error, 'not-a-folder')
    const closed = await lead.api('POST', `/api/requests/${r.id}/drive/look`, { json: { link: 'folderPrivate1' } })
    assert.equal(closed.status, 404)
    assert.match(closed.message, new RegExp(`share it with ${sa.email.replace(/\./g, '\\.')}`))

    // A pastor can't bring anything in.
    const pastor = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave' } })).person
    const { b: dave } = await signInWith(env, (await lead.api('POST', `/api/people/${pastor.id}/link`, { json: {} })).url)
    assert.equal((await dave.api('POST', `/api/requests/${r.id}/drive`, { json: { fileId: 'imgTwo00000001' } })).status, 403)
    assert.equal((await dave.api('GET', '/api/me')).drive, null)

    // With an API key only, a folder set to Anyone with the link comes in, and a private one says how to share it.
    delete env.GOOGLE_SERVICE_ACCOUNT
    env.GOOGLE_API_KEY = 'test-api-key'
    assert.deepEqual((await lead.api('GET', '/api/me')).drive, { email: null })
    const open = await lead.api('POST', `/api/requests/${r.id}/drive/look`, { json: { link: 'folderPublic01' } })
    assert.deepEqual(open.files.map((f) => f.name), ['easter.jpg'])
    assert.equal((await lead.api('POST', `/api/requests/${r.id}/drive`, { json: { fileId: 'easterPhoto001' } })).ok, true)
    const onlyShared = await lead.api('POST', `/api/requests/${r.id}/drive/look`, { json: { link: 'folderSunday01' } })
    assert.match(onlyShared.message, /set it to Anyone with the link can view/)
  } finally {
    drive.close()
    done()
  }
})

test('a media team member with no link signs back in with the setup code, and guessing it is slow', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', phone: '615 555 0142' } })

    // A new browser, no link: the one team member comes back with the code alone.
    const again = browser(env)
    assert.equal((await again.api('GET', '/api/me')).me, null)
    const back = await again.api('POST', '/api/recover', { json: { code: 'grace-2026' } })
    assert.equal(back.me.name, 'Sam Rivera')
    assert.equal((await again.api('GET', '/api/me')).me.role, 'team')

    // With two on the team, the code needs to know which one; a pastor's number isn't a way in.
    await lead.api('POST', '/api/people', { json: { name: 'Jo Park', role: 'team', phone: '615 555 0199' } })
    const third = browser(env)
    assert.equal((await third.api('POST', '/api/recover', { json: { code: 'grace-2026' } })).error, 'which')
    assert.equal((await third.api('POST', '/api/recover', { json: { code: 'grace-2026', contact: '615-555-0142' } })).error, 'which')
    assert.equal((await third.api('POST', '/api/recover', { json: { code: 'grace-2026', contact: '(615) 555-0199' } })).me.name, 'Jo Park')

    // Five wrong codes, and even the right one waits.
    const guesser = browser(env)
    for (let k = 0; k < 5; k++) assert.equal((await guesser.api('POST', '/api/recover', { json: { code: `guess-${k}` } })).error, 'wrong-code')
    assert.equal((await guesser.api('POST', '/api/recover', { json: { code: 'grace-2026', contact: 'sam@example.org' } })).status, 429)
  } finally {
    done()
  }
})

test('signing in with an email address and a code', async () => {
  const outbox = []
  const { env, done } = world()
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera' } })
    const dave = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'Dave@Example.org' } })).person
    // The invite says how to sign in, and still opens the page in one tap the first time.
    const invite = await lead.api('POST', `/api/people/${dave.id}/link`, { json: { send: false } })
    assert.match(invite.message, /To sign in, go to tlcmedia\.cutalong\.io and type dave@example\.org\. We’ll email you a code\. Or tap here to open it now:\nhttps:\/\/tlcmedia\.cutalong\.io\/in\//)

    // Not set up: the page says so, and nothing is sent.
    const phone = browser(env)
    assert.equal((await phone.api('GET', '/api/me')).can.login, false)
    assert.equal((await phone.api('POST', '/api/login/start', { json: { email: 'dave@example.org' } })).status, 503)

    env.OUTBOX = outbox
    assert.equal((await phone.api('GET', '/api/me')).can.login, true)

    // An email that isn't on the list gets nothing; half an address is asked for in full.
    assert.equal((await phone.api('POST', '/api/login/start', { json: { email: 'someone@example.org' } })).error, 'not-on-list')
    assert.equal((await phone.api('POST', '/api/login/start', { json: { email: 'dave' } })).error, 'email')
    assert.equal(outbox.length, 0)

    // Dave's email, typed any way, gets a code: in the subject, and big in the email.
    assert.equal((await phone.api('POST', '/api/login/start', { json: { email: '  DAVE@example.org ' } })).ok, true)
    assert.deepEqual(outbox.map((m) => [m.by, m.to]), [['email', 'dave@example.org']])
    const codeIn = (m) => m.subject.match(/^(\d{6}) is your TLC Media sign-in code$/)[1]
    const code = codeIn(outbox[0])
    assert.match(outbox[0].body, /^Hi Pastor Dave,/)
    assert.ok(outbox[0].body.includes(code) && outbox[0].html.includes(code))

    assert.equal((await phone.api('POST', '/api/login/check', { json: { email: 'dave@example.org', code: '12345' } })).error, 'no-code')
    const wrong = code === '000000' ? '111111' : '000000'
    assert.equal((await phone.api('POST', '/api/login/check', { json: { email: 'dave@example.org', code: wrong } })).error, 'wrong-code')
    const inside = await phone.api('POST', '/api/login/check', { json: { email: 'Dave@example.org', code: code.replace(/(\d{3})/, '$1 ') } })
    assert.equal(inside.me.name, 'Pastor Dave')
    assert.equal((await phone.api('GET', '/api/me')).me.role, 'pastor')
    // A code works once.
    assert.equal((await browser(env).api('POST', '/api/login/check', { json: { email: 'dave@example.org', code } })).error, 'code-old')

    // Five wrong tries and even the right code stops working; a new code replaces the old one.
    const laptop = browser(env, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')
    await laptop.api('POST', '/api/login/start', { json: { email: 'dave@example.org' } })
    const second = codeIn(outbox.at(-1))
    for (let k = 0; k < 5; k++) {
      const guess = String((Number(second) + 1 + k) % 1000000).padStart(6, '0')
      assert.equal((await laptop.api('POST', '/api/login/check', { json: { email: 'dave@example.org', code: guess } })).error, 'wrong-code')
    }
    assert.equal((await laptop.api('POST', '/api/login/check', { json: { email: 'dave@example.org', code: second } })).error, 'too-many')
    await laptop.api('POST', '/api/login/start', { json: { email: 'dave@example.org' } })
    const third = codeIn(outbox.at(-1))
    if (third !== second) {
      assert.equal((await laptop.api('POST', '/api/login/check', { json: { email: 'dave@example.org', code: second } })).error, 'wrong-code')
    }
    assert.equal((await laptop.api('POST', '/api/login/check', { json: { email: 'dave@example.org', code: third } })).me.name, 'Pastor Dave')

    // Five codes an hour to one person, then it waits.
    await laptop.api('POST', '/api/login/start', { json: { email: 'dave@example.org' } })
    await laptop.api('POST', '/api/login/start', { json: { email: 'dave@example.org' } })
    assert.equal(outbox.length, 5)
    assert.equal((await laptop.api('POST', '/api/login/start', { json: { email: 'dave@example.org' } })).error, 'too-many')
    assert.equal(outbox.length, 5)

    // Removed from the list: signed out, and no more codes.
    await lead.api('DELETE', `/api/people/${dave.id}`)
    assert.equal((await phone.api('GET', '/api/requests')).status, 401)
    assert.equal((await browser(env).api('POST', '/api/login/start', { json: { email: 'dave@example.org' } })).error, 'not-on-list')

    // Trying email after email stops after twenty misses.
    const scanner = browser(env)
    for (let k = 0; k < 18; k++) await scanner.api('POST', '/api/login/start', { json: { email: `guess${k}@example.org` } })
    assert.equal((await scanner.api('POST', '/api/login/start', { json: { email: 'guess99@example.org' } })).status, 429)
    assert.equal(outbox.length, 5)
  } finally {
    done()
  }
})

// A time zone where it's this hour right now, so reminder hours can be tested at any time of day.
function zoneAt(hours) {
  for (const hour of hours) {
    const behind = new Date().getUTCHours() - hour
    if (behind >= -14 && behind <= 12) return behind >= 0 ? `Etc/GMT+${behind}` : `Etc/GMT${behind}`
  }
  throw new Error('no zone')
}

test('phone notifications: turned on, sent with reviews, when someone finishes, and as daily reminders', async () => {
  const outbox = []
  const service = await fakePush()
  const { env, done } = world({ outbox })
  env.PUSH_ALLOW_LOCAL = '1'
  const rerun = () => env.DB.prepare("DELETE FROM settings WHERE key = 'reminded_at'").run()
  try {
    const lead = browser(env, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const dave = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })).person
    const ruth = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Ruth', email: 'ruth@example.org' } })).person
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Easter photos' } })
    const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name: 'a.jpg', type: 'image/jpeg', size: 2, kind: 'photo' } })
    const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([1, 2]), headers: { 'Content-Type': 'application/octet-stream' } })
    await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })

    // Signed in, the page has the key a phone needs. Dave turns notifications on and hears hello.
    const davePhone = fakePhone(service, 'dave')
    const daveB = (await signInWith(env, (await lead.api('POST', `/api/people/${dave.id}/link`, { json: {} })).url)).b
    const before = await daveB.api('GET', '/api/me')
    const key = before.push.key
    assert.equal(Buffer.from(key, 'base64url').length, 65)
    // A pastor must turn them on before going on; the media team needn't.
    assert.deepEqual([before.mustNotify, before.alerts], [true, 0])
    assert.equal((await lead.api('GET', '/api/me')).mustNotify, false)
    assert.equal((await daveB.api('POST', '/api/push', { json: { endpoint: 'https://example.com/steal', keys: davePhone.subscription.keys } })).error, 'push')
    assert.equal((await daveB.api('POST', '/api/push', { json: { ...davePhone.subscription, hello: true } })).ok, true)
    assert.deepEqual(davePhone.inbox().map((m) => [m.title, m.key]), [['Notifications are on', key]])
    assert.equal((await daveB.api('GET', '/api/me')).alerts, 1)
    // Seeing it again on the next visit says nothing new.
    await daveB.api('POST', '/api/push', { json: { ...davePhone.subscription, hello: true } })
    assert.equal(davePhone.inbox().length, 1)
    assert.equal((await lead.api('GET', '/api/people')).people.find((p) => p.id === dave.id).alerts, 1)

    // Sam turns them on too, on his computer.
    const samComputer = fakePhone(service, 'sam')
    await lead.api('POST', '/api/push', { json: samComputer.subscription })
    // A test says what each push service answered.
    const tried = await lead.api('POST', '/api/push/test', { json: {} })
    assert.deepEqual(tried.results.map((x) => [x.device, x.ok, x.status]), [['Mac', true, 201]])
    assert.deepEqual(samComputer.inbox().map((m) => m.title), ['Test notification'])
    service.status.set('/send/sam', 403)
    const refused = await lead.api('POST', '/api/push/test', { json: {} })
    assert.deepEqual(refused.results.map((x) => [x.ok, x.status]), [[false, 403]])
    service.status.delete('/send/sam')
    service.received.splice(0, Infinity, ...service.received.filter((m) => m.path !== '/send/sam'))

    // Sending the review: Dave gets an email and a notification; Ruth, with none turned on, an email.
    const sent = await lead.api('POST', `/api/requests/${r.id}/send`, { json: { auto: true } })
    assert.deepEqual(sent.results.map((x) => [x.person.name, x.sent, x.pushed]).sort(), [['Pastor Dave', 'email', true], ['Pastor Ruth', 'email', false]])
    assert.deepEqual(davePhone.inbox().at(-1), { key, title: 'Easter photos', body: 'TLC Media has 1 photo ready for you to look at.', url: `/r/${r.id}`, tag: `review-${r.id}` })

    // Nothing is due yet: the reminder clock knocks and nobody hears.
    await rerun()
    outbox.length = 0
    await lead.api('POST', '/api/time-zone', { json: { timeZone: zoneAt([12]) } })
    assert.equal((await lead.api('GET', '/api/me')).timeZone, zoneAt([12]))
    assert.equal((await browser(env).api('POST', '/api/daily')).ok, true)
    assert.equal(davePhone.inbox().length, 2)
    assert.equal(outbox.length, 0)

    // A day later: Dave's reminder comes as a notification, Ruth's as an email.
    const yesterday = new Date(Date.now() - 25 * 3600 * 1000).toISOString()
    await env.DB.prepare('UPDATE reviewers SET told_at = ?').bind(yesterday).run()
    await rerun()
    await browser(env).api('POST', '/api/daily')
    assert.deepEqual(davePhone.inbox().at(-1), { key, title: 'Still waiting: Easter photos', body: 'TLC Media is waiting for your answers. Tap to open it.', url: `/r/${r.id}`, tag: 'reminder' })
    assert.deepEqual(outbox.map((m) => [m.to, m.subject]), [['ruth@example.org', 'Still waiting: Easter photos']])
    assert.match(outbox[0].body, /^Hi Pastor Ruth, a reminder from TLC Media: “Easter photos” is still waiting for you\. Tap to open it:\nhttps:\/\/tlcmedia\.cutalong\.io\/in\//)

    // Not twice in one day, however often the clock knocks or the page is opened.
    await rerun()
    await browser(env).api('POST', '/api/daily')
    await lead.api('GET', '/api/me')
    assert.equal(davePhone.inbox().length, 3)
    assert.equal(outbox.length, 1)

    // Not at night where the media team is.
    await env.DB.prepare('UPDATE reviewers SET told_at = ?').bind(yesterday).run()
    await lead.api('POST', '/api/time-zone', { json: { timeZone: zoneAt([3, 2, 22, 23, 5]) } })
    await rerun()
    await browser(env).api('POST', '/api/daily')
    assert.equal(davePhone.inbox().length, 3)

    // Dave approves: he isn't reminded again, and Sam hears on his computer.
    await lead.api('POST', '/api/time-zone', { json: { timeZone: zoneAt([12]) } })
    const item = (await daveB.api('GET', `/api/requests/${r.id}`)).items[0]
    await daveB.api('PUT', `/api/versions/${item.current.id}/decision`, { json: { verdict: 'approved' } })
    assert.equal((await daveB.api('POST', `/api/requests/${r.id}/all`, { json: { do: 'send' } })).finished, true)
    assert.deepEqual(samComputer.inbox().map((m) => [m.title, m.body, m.url]), [['Pastor Dave finished “Easter photos”', 'Approved.', `/r/${r.id}`]])
    await rerun()
    await browser(env).api('POST', '/api/daily')
    assert.equal(davePhone.inbox().length, 3)
    assert.equal(outbox.filter((m) => m.to === 'ruth@example.org').length, 2)

    // A phone that turned notifications off since is forgotten the first time it's tried.
    service.status.set('/send/dave', 410)
    await lead.api('POST', `/api/requests/${r.id}/send`, { json: { auto: true, only: [dave.id] } })
    assert.equal((await lead.api('GET', '/api/people')).people.find((p) => p.id === dave.id).alerts, 0)

    // Signing out on a phone turns its notifications off; removing someone forgets all of theirs.
    await lead.api('POST', '/api/push/off', { json: { endpoint: samComputer.endpoint } })
    assert.equal((await lead.api('GET', '/api/people')).people.find((p) => p.role === 'team').alerts, 0)
    const ruthPhone = fakePhone(service, 'ruth')
    const ruthB = (await signInWith(env, (await lead.api('POST', `/api/people/${ruth.id}/link`, { json: {} })).url)).b
    await ruthB.api('POST', '/api/push', { json: ruthPhone.subscription })
    await lead.api('DELETE', `/api/people/${ruth.id}`)
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs').first()).n, 0)
  } finally {
    service.close()
    done()
  }
})

test('fixes: one email per person, guesses counted per connection, a code’s five tries hold when sent at once', async () => {
  const outbox = []
  const service = await fakePush()
  const { env, done } = world({ outbox })
  env.PUSH_ALLOW_LOCAL = '1'
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const dave = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })).person

    // Two people can't share an email, adding or editing.
    const twin = await lead.api('POST', '/api/people', { json: { name: 'Pastor Ruth', email: 'DAVE@example.org' } })
    assert.deepEqual([twin.status, twin.error], [409, 'email-taken'])
    assert.match(twin.message, /^Pastor Dave already has that email/)
    const ruth = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Ruth', email: 'ruth@example.org' } })).person
    assert.equal((await lead.api('PATCH', `/api/people/${ruth.id}`, { json: { email: 'dave@example.org' } })).error, 'email-taken')
    assert.equal((await lead.api('PATCH', `/api/people/${dave.id}`, { json: { email: 'dave@example.org', name: 'Pastor Dave C' } })).ok, true)

    // A stranger guessing emails only slows themselves down.
    const from = (ip) => ({ headers: { 'CF-Connecting-IP': ip } })
    const stranger = browser(env)
    for (let k = 0; k < 20; k++) await stranger.call('POST', '/api/login/start', { json: { email: `guess${k}@example.org` }, ...from('203.0.113.9') })
    assert.equal((await stranger.call('POST', '/api/login/start', { json: { email: 'dave@example.org' }, ...from('203.0.113.9') })).status, 429)
    assert.equal((await browser(env).call('POST', '/api/login/start', { json: { email: 'dave@example.org' }, ...from('198.51.100.7') })).status, 200)
    // The same for the setup code: their five wrong ones don't lock the media team out.
    for (let k = 0; k < 5; k++) await stranger.call('POST', '/api/recover', { json: { code: `guess-${k}` }, ...from('203.0.113.9') })
    assert.equal((await stranger.call('POST', '/api/recover', { json: { code: 'grace-2026' }, ...from('203.0.113.9') })).status, 429)
    assert.equal((await browser(env).call('POST', '/api/recover', { json: { code: 'grace-2026' }, ...from('198.51.100.7') })).status, 200)

    // Twenty guesses at once at Dave's code: five are tried, the rest refused, and the code is then used up.
    const code = outbox.at(-1).subject.match(/^(\d{6})/)[1]
    const guesses = Array.from({ length: 20 }, (_, k) => String((Number(code) + 1 + k) % 1000000).padStart(6, '0'))
    const answers = await Promise.all(guesses.map((g) => browser(env).api('POST', '/api/login/check', { json: { email: 'dave@example.org', code: g } })))
    assert.equal(answers.filter((a) => a.error === 'wrong-code').length, 5)
    assert.equal(answers.filter((a) => a.error === 'too-many').length, 15)
    assert.equal((await browser(env).api('POST', '/api/login/check', { json: { email: 'dave@example.org', code } })).error, 'too-many')

    // Finishing an upload twice (the first answer lost on the way) gives back the same photo, not a second one.
    const twice = await lead.api('POST', '/api/requests', { json: { title: 'Twice' } })
    const once = await lead.api('POST', `/api/requests/${twice.id}/uploads`, { json: { name: 'b.jpg', type: 'image/jpeg', size: 3, kind: 'photo' } })
    const bit = await lead.api('PUT', `/api/uploads/${once.id}/part/1`, { body: new Uint8Array([1, 2, 3]), headers: { 'Content-Type': 'application/octet-stream' } })
    const first = await lead.api('POST', `/api/uploads/${once.id}/done`, { json: { parts: [bit] } })
    const second = await lead.api('POST', `/api/uploads/${once.id}/done`, { json: { parts: [bit] } })
    assert.deepEqual([second.ok, second.again, second.itemId, second.versionId], [true, true, first.itemId, first.versionId])
    assert.equal((await lead.api('GET', `/api/requests/${twice.id}`)).items.length, 1)
    assert.equal((await lead.api('POST', '/api/uploads/never-was/done', { json: { parts: [bit] } })).error, 'no-upload')

    // Notifications go with a review even when email and texts aren't set up to send by themselves.
    const phone = fakePhone(service, 'dave')
    const daveB = (await signInWith(env, (await lead.api('POST', `/api/people/${dave.id}/link`, { json: {} })).url)).b
    await daveB.api('POST', '/api/push', { json: phone.subscription })
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Easter photos' } })
    const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name: 'a.jpg', type: 'image/jpeg', size: 2, kind: 'photo' } })
    const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([1, 2]), headers: { 'Content-Type': 'application/octet-stream' } })
    await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })
    const sent = await lead.api('POST', `/api/requests/${r.id}/send`, { json: { auto: false, only: [dave.id] } })
    assert.deepEqual(sent.results.map((x) => [x.sent, x.pushed]), [[null, true]])
    assert.equal(phone.inbox().at(-1).title, 'Easter photos')
  } finally {
    service.close()
    done()
  }
})

test('reviews delete themselves, files and all, 14 days after they were sent', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })
    const made = []
    for (const title of ['Old', 'Recent']) {
      const r = await lead.api('POST', '/api/requests', { json: { title } })
      const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name: `${title}.jpg`, type: 'image/jpeg', size: 4, kind: 'photo' } })
      await lead.call('PUT', `/api/uploads/${up.id}/thumb`, { body: new Uint8Array([255, 216, 255, 1]), headers: { 'Content-Type': 'image/jpeg' } })
      const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([1, 2, 3, 4]), headers: { 'Content-Type': 'application/octet-stream' } })
      const finished = await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })
      await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })
      made.push({ id: r.id, version: finished.versionId })
    }
    const list = await lead.api('GET', '/api/requests')
    assert.deepEqual(list.storage, { used: 8, free: 10 * 1024 ** 3, keepDays: 14 })
    assert.equal((await lead.api('GET', '/api/me')).keepDays, 14)

    // Fifteen days on for one, thirteen for the other.
    const daysAgo = (n) => new Date(Date.now() - n * 24 * 3600 * 1000).toISOString()
    await env.DB.prepare('UPDATE requests SET sent_at = ? WHERE id = ?').bind(daysAgo(15), made[0].id).run()
    await env.DB.prepare('UPDATE requests SET sent_at = ? WHERE id = ?').bind(daysAgo(13), made[1].id).run()
    await env.DB.prepare("DELETE FROM settings WHERE key = 'reminded_at'").run()
    await browser(env).api('POST', '/api/daily')

    const left = (await lead.api('GET', '/api/requests')).requests.map((r) => r.title)
    assert.deepEqual(left, ['Recent'])
    assert.equal((await lead.api('GET', `/api/requests/${made[0].id}`)).status, 404)
    assert.equal(await env.FILES.head(`v/${made[0].version}/original`), null)
    assert.equal(await env.FILES.head(`v/${made[0].version}/thumb`), null)
    assert.ok(await env.FILES.head(`v/${made[1].version}/original`))
    assert.equal((await lead.api('GET', '/api/requests')).storage.used, 4)
  } finally {
    done()
  }
})

test('a review isn’t sent half done: not while files upload, nor while RAW photos lack pictures', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Saturday' } })
    const put = async (name, type, pictured) => {
      const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name, type, size: 2, kind: 'photo' } })
      if (pictured) await lead.call('PUT', `/api/uploads/${up.id}/view`, { body: new Uint8Array([255, 216, 255, 0]), headers: { 'Content-Type': 'image/jpeg' } })
      const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([1, 2]), headers: { 'Content-Type': 'application/octet-stream' } })
      return { up, part }
    }
    const jpg = await put('a.jpg', 'image/jpeg', true)
    await lead.api('POST', `/api/uploads/${jpg.up.id}/done`, { json: { parts: [jpg.part] } })

    // A file still going up holds it.
    const going = await put('b.jpg', 'image/jpeg', true)
    assert.equal((await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })).error, 'still-uploading')
    await lead.api('POST', `/api/uploads/${going.up.id}/done`, { json: { parts: [going.part] } })

    // A RAW photo without its picture holds it, until it has one, or the team sends anyway.
    const raw = await put('DSC09758.ARW', 'image/x-sony-arw', false)
    const rawDone = await lead.api('POST', `/api/uploads/${raw.up.id}/done`, { json: { parts: [raw.part] } })
    const held = await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })
    assert.deepEqual([held.status, held.error], [409, 'still-processing'])
    assert.match(held.message, /^1 RAW photo doesn’t have its picture yet/)
    await lead.call('PUT', `/api/versions/${rawDone.versionId}/view`, { body: new Uint8Array([255, 216, 255, 0]), headers: { 'Content-Type': 'image/jpeg' } })
    assert.equal((await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })).ok, true)

    // Reminders aren't held up; and a review can go with a RAW photo that won't give a picture, on purpose.
    // And it goes only to who the page said it would: someone unticked in a save that never arrived isn't told.
    const r2 = await lead.api('POST', '/api/requests', { json: { title: 'Sunday' } })
    const up2 = await lead.api('POST', `/api/requests/${r2.id}/uploads`, { json: { name: 'DSC1.NEF', type: 'application/octet-stream', size: 2, kind: 'photo' } })
    const part2 = await lead.api('PUT', `/api/uploads/${up2.id}/part/1`, { body: new Uint8Array([1, 2]), headers: { 'Content-Type': 'application/octet-stream' } })
    await lead.api('POST', `/api/uploads/${up2.id}/done`, { json: { parts: [part2] } })
    assert.equal((await lead.api('POST', `/api/requests/${r2.id}/send`, { json: {} })).error, 'still-processing')
    const asked = (await lead.api('GET', `/api/requests/${r2.id}`)).reviewers.map((p) => p.id)
    for (const to of [[], ['someone-else'], [...asked, 'someone-else']]) {
      const refused = await lead.api('POST', `/api/requests/${r2.id}/send`, { json: { anyway: true, to } })
      assert.deepEqual([refused.status, refused.error], [409, 'people-changed'])
    }
    assert.equal((await lead.api('GET', `/api/requests/${r2.id}`)).request.sentAt, null)
    assert.equal((await lead.api('POST', `/api/requests/${r2.id}/send`, { json: { anyway: true, to: asked } })).ok, true)
    assert.equal((await lead.api('POST', `/api/requests/${r2.id}/send`, { json: {} })).ok, true)
  } finally {
    done()
  }
})

// A file laid out like a Sony ARW: the camera's 1616 x 1080 JPEG at IFD0's 0x0201/0x0202, held sideways
// (orientation 6), a 160 x 120 thumbnail at IFD1's, and the sensor data in a SubIFD.
function sonyArw() {
  const dir = mkdtempSync(join(tmpdir(), 'tlc-arw-'))
  const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a])
  ff('-f', 'lavfi', '-i', 'color=c=red:s=1616x1080', '-frames:v', '1', '-q:v', '4', join(dir, 'p.jpg'))
  ff('-f', 'lavfi', '-i', 'color=c=red:s=160x120', '-frames:v', '1', '-q:v', '6', join(dir, 't.jpg'))
  const preview = readFileSync(join(dir, 'p.jpg'))
  const thumb = readFileSync(join(dir, 't.jpg'))
  rmSync(dir, { recursive: true, force: true })
  const ifd = (entries, next) => {
    const b = Buffer.alloc(2 + entries.length * 12 + 4)
    b.writeUInt16LE(entries.length, 0)
    entries.forEach(([tag, type, value], k) => {
      b.writeUInt16LE(tag, 2 + k * 12); b.writeUInt16LE(type, 4 + k * 12); b.writeUInt32LE(1, 6 + k * 12)
      if (type === 3) b.writeUInt16LE(value, 10 + k * 12); else b.writeUInt32LE(value, 10 + k * 12)
    })
    b.writeUInt32LE(next, 2 + entries.length * 12)
    return b
  }
  const at0 = 8; const at1 = at0 + 2 + 5 * 12 + 4; const atSub = at1 + 2 + 3 * 12 + 4; const atThumb = atSub + 2 + 3 * 12 + 4
  const atPreview = atThumb + thumb.length; const atSensor = atPreview + preview.length
  return Buffer.concat([
    Buffer.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0]),
    ifd([[0x0103, 3, 6], [0x0112, 3, 6], [0x014a, 4, atSub], [0x0201, 4, atPreview], [0x0202, 4, preview.length]], at1),
    ifd([[0x0103, 3, 6], [0x0201, 4, atThumb], [0x0202, 4, thumb.length]], 0),
    ifd([[0x0103, 3, 32767], [0x0111, 4, atSensor], [0x0117, 4, 4096]], 0),
    thumb, preview, Buffer.alloc(4096, 7)
  ])
}

test('RAW photos get their pictures on the server, as soon as they’re stored', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Saturday' } })
    const send = async (name, bytes) => {
      const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name, type: 'image/x-sony-arw', size: bytes.length, kind: 'photo' } })
      const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: bytes, headers: { 'Content-Type': 'application/octet-stream' } })
      return lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })
    }
    // Sent up with no pictures (a browser that couldn't open the camera's JPEG): it has them when the upload ends.
    const arw = await send('DSC09758.ARW', sonyArw())
    const v = (await lead.api('GET', `/api/requests/${r.id}`)).items[0].current
    assert.deepEqual([v.view, v.thumb, v.width, v.height], [true, true, 1080, 1616])
    const view = Buffer.from(await (await lead.call('GET', `/api/files/${arw.versionId}/view`)).arrayBuffer())
    assert.equal(view.readUInt16BE(0), 0xffd8)
    assert.equal(view.subarray(6, 12).toString('latin1'), 'Exif\0\0')
    assert.equal(view.readUInt16LE(30), 6, 'turned the way the camera was held')

    // One that isn't really a RAW file says why, and the review's request for the rest says so too.
    await send('DSC09759.ARW', Buffer.alloc(300000, 3))
    const tried = await lead.api('POST', `/api/requests/${r.id}/raw-pictures`, { json: {} })
    assert.deepEqual([tried.made.length, tried.failed.length, tried.left], [0, 1, 0])
    assert.match(tried.failed[0].why, /^No picture found inside \(030303/)
    assert.deepEqual((await lead.api('POST', `/api/requests/${r.id}/raw-pictures`, { json: { skip: [tried.failed[0].id] } })).left, 0)
  } finally {
    done()
  }
})


test('an iPhone’s Home Screen copy signs in once with its own link, and a note from Needs changes says so', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const added = await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })
    const invite = await lead.api('POST', `/api/people/${added.person.id}/link`, { json: {} })
    const { b: safari } = await signInWith(env, invite.url)

    // Safari makes the link; reloading the page on it there doesn't use it up.
    assert.equal((await browser(env).api('POST', '/api/home-screen-link')).status, 401)
    const { path } = await safari.api('POST', '/api/home-screen-link')
    assert.match(path, /^\/in\/[\w-]{43}$/)
    assert.equal((await safari.call('GET', path)).headers.get('Location'), '/')
    const manifest = await (await browser(env).call('GET', `/api/manifest?start=${encodeURIComponent(path)}`)).json()
    assert.equal(manifest.start_url, path)
    assert.equal(manifest.display, 'standalone')
    for (const odd of ['https://evil.example/in/x', '/in/short', `${path}?to=/r/x`, '//evil.example']) {
      assert.equal((await (await browser(env).call('GET', `/api/manifest?start=${encodeURIComponent(odd)}`)).json()).start_url, '/')
    }

    // The Home Screen copy, with no cookie, is signed in by it, once.
    const home = browser(env)
    const opened = await home.call('GET', path)
    assert.equal(opened.headers.get('Location'), '/')
    assert.equal((await home.api('GET', '/api/me')).me.name, 'Pastor Dave')
    assert.equal((await home.call('GET', path)).headers.get('Location'), '/', 'opening it again just opens')
    const late = browser(env)
    assert.equal((await late.call('GET', path)).headers.get('Location'), '/?link=old')
    assert.equal(late.signedIn(), false)

    // An approved photo, then Needs changes with a note: it needs changes. A note on its own keeps the answer.
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Sunday' } })
    const versions = []
    for (const name of ['a.jpg', 'b.jpg']) {
      const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name, type: 'image/jpeg', size: 4, kind: 'photo' } })
      const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([1, 2, 3, 4]), headers: { 'Content-Type': 'application/octet-stream' } })
      versions.push((await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })).versionId)
    }
    await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })
    const note = (text, changes) => {
      const form = new FormData()
      form.set('text', text)
      if (changes) form.set('changes', '1')
      return form
    }
    for (const v of versions) await home.api('PUT', `/api/versions/${v}/decision`, { json: { verdict: 'approved' } })
    assert.equal((await home.api('POST', `/api/versions/${versions[0]}/notes`, { body: note('Too dark', true) })).verdict, 'changes')
    const lovely = await home.api('POST', `/api/versions/${versions[1]}/notes`, { body: note('Lovely') })
    assert.equal(lovely.verdict, 'approved')

    // Deleting the only note on one that needs changes takes the answer back; on an approved one it stays.
    const tooDark = (await home.api('GET', `/api/requests/${r.id}`)).items.find((i) => i.current.id === versions[0]).current.notes[0]
    assert.equal((await home.api('DELETE', `/api/notes/${tooDark.id}`)).verdict, null)
    assert.equal((await home.api('DELETE', `/api/notes/${lovely.note.id}`)).verdict, 'approved')
  } finally {
    done()
  }
})

test('disapproving can say why, shows as not approved, and stays if the reason is taken back', async () => {
  const { env, done } = world({ outbox: [] })
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const people = []
    for (const name of ['Dave', 'Ruth']) {
      const added = await lead.api('POST', '/api/people', { json: { name: `Pastor ${name}`, email: `${name.toLowerCase()}@example.org` } })
      const invite = await lead.api('POST', `/api/people/${added.person.id}/link`, { json: {} })
      people.push((await signInWith(env, invite.url)).b)
    }
    const [dave, ruth] = people
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Clips' } })
    const versions = []
    for (const name of ['a.jpg', 'b.jpg']) {
      const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name, type: 'image/jpeg', size: 4, kind: 'photo' } })
      const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([1, 2, 3, 4]), headers: { 'Content-Type': 'application/octet-stream' } })
      versions.push((await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })).versionId)
    }
    await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })
    const statusNow = async () => (await lead.api('GET', '/api/requests')).requests[0].status
    const say = (b, v, answer, words) => {
      const form = new FormData()
      form.set('text', words)
      form.set('answer', answer)
      return b.api('POST', `/api/versions/${v}/notes`, { body: form })
    }

    // It doesn't have to say why (an empty note isn't one), and with a reason it takes the place of an earlier answer.
    assert.equal((await say(dave, versions[0], 'out', '')).status, 400)
    assert.equal((await dave.api('PUT', `/api/versions/${versions[0]}/decision`, { json: { verdict: 'out' } })).verdict, 'out')
    const plainly = (await lead.api('GET', `/api/requests/${r.id}`)).items.find((i) => i.current.id === versions[0]).current
    assert.deepEqual([plainly.decisions.map((d) => d.verdict), plainly.notes], [['out'], []])
    await dave.api('PUT', `/api/versions/${versions[0]}/decision`, { json: { verdict: 'approved' } })
    const no = await say(dave, versions[0], 'out', 'The family asked us not to share it')
    assert.equal(no.verdict, 'out')
    const seen = (await lead.api('GET', `/api/requests/${r.id}`)).items.find((i) => i.current.id === versions[0]).current
    assert.deepEqual(seen.decisions.map((d) => d.verdict), ['out'])
    assert.equal(seen.notes[0].text, 'The family asked us not to share it')

    // One of the two can still go out. Once neither can, the review says so, whoever else is still to answer.
    assert.equal(await statusNow(), 'waiting')
    await say(ruth, versions[1], 'out', 'Out of focus')
    assert.equal(await statusNow(), 'out')
    // An answer that isn't one of the two is read as a plain note, which leaves the answer alone.
    assert.equal((await say(ruth, versions[1], 'approved', 'Hm')).verdict, 'out')

    // Taking the reason back leaves the no: it never needed one.
    assert.equal((await dave.api('DELETE', `/api/notes/${no.note.id}`)).verdict, 'out')
    assert.equal(await statusNow(), 'out')
  } finally {
    done()
  }
})

test('a review is finished only when the answers are sent, and taking back a lone note opens it again', async () => {
  const { env, done } = world({ outbox: [] })
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const added = await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })
    const invite = await lead.api('POST', `/api/people/${added.person.id}/link`, { json: {} })
    const { b: dave } = await signInWith(env, invite.url)
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Sunday' } })
    const versions = []
    for (const name of ['a.jpg', 'b.jpg']) {
      const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name, type: 'image/jpeg', size: 4, kind: 'photo' } })
      const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([1, 2, 3, 4]), headers: { 'Content-Type': 'application/octet-stream' } })
      versions.push((await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })).versionId)
    }
    await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })
    const statusNow = async () => (await lead.api('GET', '/api/requests')).requests[0].status
    const mineNow = async () => (await dave.api('GET', '/api/requests')).requests[0].mine

    // Everything answered, nothing sent: still with the pastor, and not Done.
    await dave.api('PUT', `/api/versions/${versions[0]}/decision`, { json: { verdict: 'approved' } })
    const form = new FormData()
    form.set('text', 'Too dark')
    form.set('changes', '1')
    const note = await dave.api('POST', `/api/versions/${versions[1]}/notes`, { body: form })
    assert.equal(note.finished, false)
    assert.equal(await statusNow(), 'changes')
    await dave.api('PUT', `/api/versions/${versions[1]}/decision`, { json: { verdict: 'approved' } })
    assert.equal(await statusNow(), 'waiting', 'all answered but not sent')
    assert.equal((await dave.api('POST', `/api/requests/${r.id}/all`, { json: { do: 'send' } })).finished, true)
    assert.equal(await statusNow(), 'approved')

    // Needs changes with a note, sent; then the note is taken back: no answer, not finished, reminded again.
    await dave.api('PUT', `/api/versions/${versions[1]}/decision`, { json: { verdict: 'changes' } })
    assert.equal((await mineNow()).finished, true)
    assert.equal((await dave.api('DELETE', `/api/notes/${note.note.id}`)).verdict, null)
    assert.deepEqual(await mineNow(), { approved: 1, changes: 0, out: 0, skipped: 0, waiting: 1, finished: false })
    assert.equal(await statusNow(), 'waiting')
    assert.equal((await dave.api('POST', `/api/requests/${r.id}/all`, { json: { do: 'send' } })).finished, true)
    assert.deepEqual(await mineNow(), { approved: 1, changes: 0, out: 0, skipped: 1, waiting: 0, finished: true })
  } finally {
    done()
  }
})

test('sent before the end: what had no answer says so, stays out of what’s approved, and can still be answered', async () => {
  const { env, done } = world({ outbox: [] })
  try {
    // The live site's database is from before an answer said whether it was one: its Nos are kept as they were.
    env.DB.batch([env.DB.prepare(`CREATE TABLE decisions (version_id TEXT NOT NULL, person_id TEXT NOT NULL,
      verdict TEXT NOT NULL CHECK (verdict IN ('approved', 'changes', 'out')), at TEXT NOT NULL, PRIMARY KEY (version_id, person_id))`).bind(),
    env.DB.prepare("INSERT INTO decisions VALUES ('old', 'someone', 'out', '2026-12-20T10:00:00.000Z')").bind()])
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    assert.deepEqual({ ...(await env.DB.prepare('SELECT verdict, skipped FROM decisions').bind().first()) }, { verdict: 'out', skipped: 0 })
    const people = []
    for (const name of ['Dave', 'Ruth']) {
      const added = await lead.api('POST', '/api/people', { json: { name: `Pastor ${name}`, email: `${name.toLowerCase()}@example.org` } })
      const invite = await lead.api('POST', `/api/people/${added.person.id}/link`, { json: {} })
      people.push({ id: added.person.id, ...(await signInWith(env, invite.url)) })
    }
    const [{ b: dave, id: daveId }, { b: ruth }] = people
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Sunday' } })
    const v = []
    for (const name of ['a.jpg', 'b.jpg', 'c.jpg']) {
      const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name, type: 'image/jpeg', size: 4, kind: 'photo' } })
      const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([1, 2, 3, 4]), headers: { 'Content-Type': 'application/octet-stream' } })
      v.push((await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })).versionId)
    }
    await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })
    const answer = (b, version, verdict) => b.api('PUT', `/api/versions/${version}/decision`, { json: { verdict } })
    const send = (b) => b.api('POST', `/api/requests/${r.id}/all`, { json: { do: 'send' } })
    const listed = async () => (await lead.api('GET', '/api/requests')).requests[0]
    const seen = async (b, version) => (await b.api('GET', `/api/requests/${r.id}`)).items.find((i) => i.current.id === version).current.decisions

    // Dave says yes to one and no to another, and sends. The third is neither, for him and for the team.
    await answer(dave, v[0], 'approved')
    await answer(dave, v[1], 'out')
    assert.equal((await send(dave)).finished, true)
    for (const b of [dave, lead]) {
      assert.deepEqual((await seen(b, v[1])).map((d) => [d.verdict, d.skipped]), [['out', undefined]])
      assert.deepEqual((await seen(b, v[2])).map((d) => [d.by, d.skipped]), [[daveId, true]])
    }
    // He isn't being waited for any more; the review waits on Ruth, and not for him.
    const his = (await listed()).reviewers.find((p) => p.id === daveId)
    assert.deepEqual([his.approved, his.out, his.skipped, his.waiting, his.finished], [1, 1, 1, 0, true])
    assert.equal((await listed()).status, 'waiting')

    // It isn't given out with what's approved, even once Ruth has approved it.
    for (const version of v) await answer(ruth, version, 'approved')
    const key = 'k'.repeat(43)
    assert.equal((await lead.api('POST', `/api/requests/${r.id}/share`, { json: { key } })).status, 200)
    await send(ruth)
    assert.equal((await listed()).status, 'approved')
    const given = async () => (await browser(env).api('GET', `/api/shared/${key}`)).items.map((i) => i.current.name)
    assert.deepEqual(await given(), ['a.jpg'])
    // An answer to it later is an answer like any other, and he's still finished.
    assert.equal((await answer(dave, v[2], 'approved')).finished, true)
    assert.deepEqual((await seen(lead, v[2])).map((d) => [d.verdict, d.skipped]), [['approved', undefined], ['approved', undefined]])
    assert.deepEqual(await given(), ['a.jpg', 'c.jpg'])

    // Nothing left to go out, and not all of it for a no: the review says it wasn't answered.
    await answer(dave, v[0], 'out')
    await answer(dave, v[2], null)
    assert.equal((await listed()).status, 'waiting')
    await send(dave)
    assert.equal((await listed()).status, 'skipped')
    await answer(dave, v[2], 'out')
    assert.equal((await listed()).status, 'out')
  } finally {
    done()
  }
})

test('a link to what’s approved opens only that, with no sign-in, until it’s turned off', async () => {
  const { env, done } = world({ outbox: [] })
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const people = []
    for (const name of ['Dave', 'Ruth']) {
      const added = await lead.api('POST', '/api/people', { json: { name: `Pastor ${name}`, email: `${name.toLowerCase()}@example.org` } })
      const invite = await lead.api('POST', `/api/people/${added.person.id}/link`, { json: {} })
      people.push((await signInWith(env, invite.url)).b)
    }
    const [dave, ruth] = people
    const reviewOf = async (title, names) => {
      const r = await lead.api('POST', '/api/requests', { json: { title } })
      const versions = []
      for (const name of names) {
        const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name, type: 'image/jpeg', size: 4, kind: 'photo' } })
        const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([1, 2, 3, 4]), headers: { 'Content-Type': 'application/octet-stream' } })
        versions.push((await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })).versionId)
      }
      await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })
      return { id: r.id, versions }
    }
    const say = (b, v, verdict) => b.api('PUT', `/api/versions/${v}/decision`, { json: { verdict } })
    const r = await reviewOf('Baptism', ['both.jpg', 'one.jpg', 'change.jpg', 'waiting.jpg'])
    const [both, one, change, waiting] = r.versions
    const other = await reviewOf('Private', ['other.jpg'])
    for (const b of people) await say(b, other.versions[0], 'approved')

    const key = 'k'.repeat(43)
    const path = `/api/requests/${r.id}/share`
    // Nothing to give out yet, nobody but the team gives it out, and a short key isn't one.
    assert.equal((await lead.api('POST', path, { json: { key } })).status, 409)
    for (const b of people) await say(b, both, 'approved')
    await say(dave, change, 'approved')
    await say(ruth, change, 'changes')
    assert.equal((await dave.api('POST', path, { json: { key } })).status, 403)
    assert.equal((await browser(env).api('POST', path, { json: { key } })).status, 401)
    assert.equal((await lead.api('POST', path, { json: { key: 'short' } })).status, 400)
    assert.equal((await lead.api('GET', `/api/requests/${r.id}`)).request.shared, false)
    assert.equal((await lead.api('POST', path, { json: { key } })).ok, true)
    assert.equal((await lead.api('GET', `/api/requests/${r.id}`)).request.shared, true)
    assert.equal((await dave.api('GET', `/api/requests/${r.id}`)).request.shared, undefined)
    // The key itself isn't kept.
    assert.ok(!JSON.stringify((await env.DB.prepare('SELECT * FROM shares').all()).results).includes(key))

    // Someone with no sign-in sees the approved one, and nothing about who or what was said.
    const editor = browser(env)
    const seen = await editor.api('GET', `/api/shared/${key}`)
    assert.equal(seen.title, 'Baptism')
    assert.equal(seen.things, '1 photo')
    assert.deepEqual(seen.items.map((i) => i.current.id), [both])
    assert.ok(!/Dave|Ruth|Sam|example\.org/.test(JSON.stringify(seen)))
    const file = (v, which = 'original', k = key) => editor.call('GET', `/api/shared/${k}/files/${v}/${which}`)
    const got = await file(both)
    assert.equal(got.status, 200)
    assert.deepEqual([...new Uint8Array(await got.arrayBuffer())], [1, 2, 3, 4])
    for (const v of [one, change, waiting, other.versions[0], 'nothing']) assert.equal((await file(v)).status, 404, v)
    assert.equal((await file(both, 'raw')).status, 404)
    assert.equal((await file(both, 'original', 'x'.repeat(43))).status, 404)
    // The link opens that and only that: not the review, nor its files the ordinary way.
    assert.equal((await editor.call('GET', `/api/requests/${r.id}`)).status, 401)
    assert.equal((await editor.call('GET', `/api/files/${both}/original`)).status, 401)

    // It follows the answers: one more approved comes in, without waiting for everyone, and one somebody goes back on goes.
    await say(dave, one, 'approved')
    assert.deepEqual((await editor.api('GET', `/api/shared/${key}`)).items.map((i) => i.current.id), [both, one])
    await say(dave, both, 'changes')
    assert.deepEqual((await editor.api('GET', `/api/shared/${key}`)).items.map((i) => i.current.id), [one])
    assert.equal((await file(both)).status, 404)

    // One that wasn't sent after all is taken back by itself; turning it off stops the lot.
    const second = 'm'.repeat(43)
    await lead.api('POST', path, { json: { key: second } })
    await lead.api('POST', path, { json: { key: second, off: true } })
    assert.equal((await editor.call('GET', `/api/shared/${second}`)).status, 404)
    assert.equal((await editor.call('GET', `/api/shared/${key}`)).status, 200)
    assert.equal((await dave.api('DELETE', path)).status, 403)
    await lead.api('DELETE', path)
    assert.equal((await editor.call('GET', `/api/shared/${key}`)).status, 404)
    assert.equal((await file(one)).status, 404)

    // One given out by someone who then leaves the media team stops, whether they're made a pastor or taken off the page.
    for (const [k, leave] of [['p', (id) => lead.api('PATCH', `/api/people/${id}`, { json: { role: 'pastor' } })], ['q', (id) => lead.api('DELETE', `/api/people/${id}`)]]) {
      const added = await lead.api('POST', '/api/people', { json: { name: `Tess ${k}`, email: `tess-${k}@example.org`, role: 'team' } })
      const { b: tess } = await signInWith(env, (await lead.api('POST', `/api/people/${added.person.id}/link`, { json: {} })).url)
      await tess.api('POST', path, { json: { key: k.repeat(43) } })
      assert.equal((await editor.call('GET', `/api/shared/${k.repeat(43)}`)).status, 200)
      await lead.api('PATCH', `/api/people/${added.person.id}`, { json: { phone: '555 0100' } })
      assert.equal((await editor.call('GET', `/api/shared/${k.repeat(43)}`)).status, 200, 'a new number changes nothing')
      await leave(added.person.id)
      assert.equal((await editor.call('GET', `/api/shared/${k.repeat(43)}`)).status, 404)
    }
    assert.equal((await lead.api('GET', `/api/requests/${r.id}`)).request.shared, false)

    // When something breaks, neither a link's key nor a sign-in link's goes in the log.
    const logged = []
    const was = console.error
    console.error = (...words) => logged.push(words.join(' '))
    try {
      const broken = { ...env, DB: { prepare: () => { throw new Error('down') }, batch: async () => { throw new Error('down') } } }
      for (const at of [`/api/shared/${second}`, `/api/shared/${second}/files/${both}/original`, `/in/${second}`]) await browser(broken).call('GET', at)
    } finally {
      console.error = was
    }
    assert.ok(logged.length >= 3 && logged.every((l) => !l.includes(second)), logged.join('\n'))

    // And it goes with the review.
    await lead.api('POST', path, { json: { key: second } })
    await lead.api('DELETE', `/api/requests/${r.id}`)
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM shares').all()).results[0].n, 0)
  } finally {
    done()
  }
})

test('a Home Screen sign-in link stops working once another of them has signed the Home Screen copy in', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const added = await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })
    const invite = await lead.api('POST', `/api/people/${added.person.id}/link`, { json: {} })
    const { b: safari } = await signInWith(env, invite.url)
    const first = (await safari.api('POST', '/api/home-screen-link')).path
    const second = (await safari.api('POST', '/api/home-screen-link')).path
    const home = browser(env)
    assert.equal((await home.call('GET', second)).headers.get('Location'), '/')
    assert.equal((await home.api('GET', '/api/me')).me.name, 'Pastor Dave')
    const someoneElse = browser(env)
    assert.equal((await someoneElse.call('GET', first)).headers.get('Location'), '/?link=old', 'the other one went')
    assert.equal(someoneElse.signedIn(), false)
  } finally {
    done()
  }
})

test('an upload left behind by a closed page doesn’t hold up sending, and the team is told about it', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Sunday' } })
    const one = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name: 'a.jpg', type: 'image/jpeg', size: 4, kind: 'photo' } })
    const part = await lead.api('PUT', `/api/uploads/${one.id}/part/1`, { body: new Uint8Array([1, 2, 3, 4]), headers: { 'Content-Type': 'application/octet-stream' } })
    await lead.api('POST', `/api/uploads/${one.id}/done`, { json: { parts: [part] } })
    // A big one started, a part went up, then the page closed.
    const big = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name: 'sermon.mov', type: 'video/quicktime', size: 20 * 1024 * 1024, kind: 'video' } })
    await lead.api('PUT', `/api/uploads/${big.id}/part/1`, { body: new Uint8Array(big.partSize), headers: { 'Content-Type': 'application/octet-stream' } })
    assert.deepEqual((await lead.api('GET', `/api/requests/${r.id}`)).stalled, [], 'still going')
    const early = await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })
    assert.equal(early.error, 'still-uploading')

    // Six minutes on, nothing more has arrived: it's left behind.
    await env.DB.prepare('UPDATE uploads SET created_at = ? WHERE id = ?').bind(new Date(Date.now() - 6 * 60 * 1000).toISOString(), big.id).run()
    assert.deepEqual((await lead.api('GET', `/api/requests/${r.id}`)).stalled, [{ id: big.id, name: 'sermon.mov' }])
    assert.equal((await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })).ok, true)
    assert.equal((await lead.api('DELETE', `/api/uploads/${big.id}`)).ok, true)
    assert.deepEqual((await lead.api('GET', `/api/requests/${r.id}`)).stalled, [])
  } finally {
    done()
  }
})

test('a video gets a copy for phones: sent up in parts by the team, played by pastors, given up on after a few tries', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const added = await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })
    const invite = await lead.api('POST', `/api/people/${added.person.id}/link`, { json: {} })
    const { b: dave } = await signInWith(env, invite.url)
    const r = await lead.api('POST', '/api/requests', { json: { title: 'Sunday' } })
    const put = async (name, kind, bytes) => {
      const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name, type: kind === 'video' ? 'video/mp4' : 'image/jpeg', size: bytes.length, kind } })
      const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: bytes, headers: { 'Content-Type': 'application/octet-stream' } })
      return (await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })).versionId
    }
    const clip = await put('welcome.mp4', 'video', new Uint8Array(1000).fill(7))
    const sermon = await put('sermon.mov', 'video', new Uint8Array(1000).fill(8))
    const prores = await put('prores.mov', 'video', new Uint8Array(1000).fill(9))
    const photo = await put('choir.jpg', 'photo', new Uint8Array([1, 2, 3, 4]))
    await lead.api('POST', `/api/requests/${r.id}/send`, { json: {} })
    const current = async (who, vid) => (await who.api('GET', `/api/requests/${r.id}`)).items.map((i) => i.current).find((v) => v.id === vid)
    assert.equal((await current(lead, clip)).phone, false)

    // Only the team makes copies, and only of videos.
    assert.equal((await dave.api('POST', `/api/versions/${clip}/phone`, { json: {} })).status, 403)
    assert.equal((await lead.api('POST', `/api/versions/${photo}/phone`, { json: {} })).status, 400)

    // A 9 MB copy in two parts. Telling it a part is missing, or the wrong size, is refused.
    const started = await lead.api('POST', `/api/versions/${clip}/phone`, { json: {} })
    assert.equal(started.partSize, 8 * 1024 * 1024)
    const size = 9 * 1024 * 1024
    const copy = new Uint8Array(size).map((_, i) => i % 249)
    const parts = []
    for (let n = 1; n <= 2; n++) {
      const slice = copy.slice((n - 1) * started.partSize, n * started.partSize)
      parts.push(await lead.api('PUT', `/api/versions/${clip}/phone/part/${n}`, { body: slice, headers: { 'Content-Type': 'application/octet-stream' } }))
    }
    assert.equal((await lead.api('POST', `/api/versions/${clip}/phone/done`, { json: { parts: parts.slice(0, 1), size } })).status, 400)
    assert.equal((await lead.api('POST', `/api/versions/${clip}/phone/done`, { json: { parts, size } })).ok, true)
    assert.equal((await lead.api('POST', `/api/versions/${clip}/phone/done`, { json: { parts, size } })).again, true, 'asking twice is safe')
    assert.equal((await lead.api('POST', `/api/versions/${clip}/phone`, { json: {} })).already, true)

    // The pastor's phone plays the copy, from any point; the original is still there to download.
    assert.equal((await current(dave, clip)).phone, true)
    const ranged = await dave.call('GET', `/api/files/${clip}/phone`, { headers: { Range: 'bytes=8388600-8388610' } })
    assert.equal(ranged.status, 206)
    assert.equal(ranged.headers.get('Content-Type'), 'video/mp4')
    assert.deepEqual([...new Uint8Array(await ranged.arrayBuffer())], [...copy.slice(8388600, 8388611)])
    const saved = await dave.call('GET', `/api/files/${clip}/phone?download=1`)
    assert.match(saved.headers.get('Content-Disposition'), /welcome-phone\.mp4/)
    assert.equal((await dave.call('GET', `/api/files/${clip}/original`)).status, 200)
    assert.equal((await lead.api('GET', '/api/requests')).storage.used, 3000 + 4 + size)

    // One that stopped part way is tried again, three times; one the browser can't read isn't tried again.
    for (let n = 1; n <= 3; n++) {
      assert.equal((await current(lead, sermon)).phoneWhy, undefined)
      await lead.api('POST', `/api/versions/${sermon}/phone`, { json: { failed: 'It stopped part way (decoder reset).' } })
    }
    assert.equal((await current(lead, sermon)).phoneWhy, 'It stopped part way (decoder reset).')
    await lead.api('POST', `/api/versions/${prores}/phone`, { json: { failed: 'It’s in a form this browser can’t read.', final: true } })
    assert.equal((await current(lead, prores)).phoneWhy, 'It’s in a form this browser can’t read.')
    assert.equal((await current(dave, prores)).phoneWhy, undefined, 'pastors aren’t told why')
    assert.equal((await current(dave, prores)).phone, false)
    assert.equal((await dave.call('GET', `/api/files/${prores}/phone`)).status, 404)

    // Deleting the review takes the copy with it.
    await lead.api('DELETE', `/api/requests/${r.id}`)
    assert.deepEqual(env.FILES.keys(), [])
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM phone_copies').first('n')), 0)
  } finally {
    done()
  }
})

test('near-identical photos come out of a review in one request: their files go, the review’s others and other reviews stay', async () => {
  const { env, done } = world()
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const dave = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })).person
    const sunday = await lead.api('POST', '/api/requests', { json: { title: 'Sunday, December 14' } })
    const other = await lead.api('POST', '/api/requests', { json: { title: 'Christmas Eve' } })
    const put = async (r, k) => {
      const up = await lead.api('POST', `/api/requests/${r.id}/uploads`, { json: { name: `DSC0${8400 + k}.JPG`, type: 'image/jpeg', size: 1, kind: 'photo', position: k } })
      const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([k % 256]), headers: { 'Content-Type': 'application/octet-stream' } })
      await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })
    }
    for (let k = 1; k <= 300; k++) await put(sunday, k)
    await put(other, 1)
    const items = (await lead.api('GET', `/api/requests/${sunday.id}`)).items
    const elsewhere = (await lead.api('GET', `/api/requests/${other.id}`)).items[0]
    const going = items.filter((_, k) => k % 5 !== 0).map((i) => i.id)
    assert.equal(going.length, 240)

    const before = env.DB.queries
    const out = await lead.api('POST', `/api/requests/${sunday.id}/remove`, { json: { items: [...going, elsewhere.id, 'nothing-here'] } })
    assert.ok(env.DB.queries - before <= 50, `removing 240 used ${env.DB.queries - before} queries`)
    assert.equal(out.removed, 240, 'only this review’s photos, and only ones that exist')
    const left = (await lead.api('GET', `/api/requests/${sunday.id}`)).items
    assert.deepEqual(left.map((i) => i.id), items.filter((_, k) => k % 5 === 0).map((i) => i.id))
    assert.equal((await lead.api('GET', `/api/requests/${other.id}`)).items.length, 1, 'another review keeps its photo')
    assert.equal(env.FILES.keys().length, 61, 'the files of the 240 are gone')

    // Pastors can't take photos out.
    const sent = await lead.api('POST', `/api/requests/${sunday.id}/send`, { json: { auto: true } })
    const { b } = await signInWith(env, sent.results.find((x) => x.person.id === dave.id).url)
    assert.equal((await b.api('POST', `/api/requests/${sunday.id}/remove`, { json: { items: [left[0].id] } })).status, 403)
    assert.equal((await lead.api('GET', `/api/requests/${sunday.id}`)).items.length, 60)
  } finally {
    done()
  }
})

test('Claude says which shots are the same moment: only for the media team, only with a key, and its answer checked', async () => {
  const { env, done } = world()
  // DSC08423-25 one moment, 29-30 another; it also says things that can't be: a photo that isn't there, a set of
  // one, a kept photo outside its set, and a photo in two sets.
  const claude = await fakeClaude({
    key: 'sk-test',
    answer: () => ({
      sets: [
        { photos: [1, 2, 3], keep: 3, why: 'Eyes open' },
        { photos: [5, 6], keep: 6, why: 'Sharper' },
        { photos: [7, 9], keep: 9, why: 'Not there' },
        { photos: [4], keep: 4, why: 'Alone' },
        { photos: [4, 7], keep: 1, why: 'Kept outside' },
        { photos: [3, 4], keep: 4, why: 'Taken already' }
      ]
    })
  })
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const dave = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })).person
    const sunday = await lead.api('POST', '/api/requests', { json: { title: 'Sunday, December 21' } })
    const names = ['DSC08423.ARW', 'DSC08424.ARW', 'DSC08425.ARW', 'DSC08428.ARW', 'DSC08429.ARW', 'DSC08430.ARW', 'DSC08796.ARW', 'DSC08797.ARW']
    const photos = names.map((name) => ({ name, type: 'image/jpeg', data: Buffer.from(`a thumbnail of ${name}`).toString('base64') }))
    const ask = (b, list = photos) => b.api('POST', `/api/requests/${sunday.id}/alike`, { json: { photos: list } })

    // No key: the page doesn't offer it, and asking says how to set it up.
    assert.equal((await lead.api('GET', '/api/me')).claude, false)
    const none = await ask(lead)
    assert.equal(none.status, 503)
    assert.equal(none.error, 'no-claude')

    env.ANTHROPIC_API_KEY = 'sk-test'
    env.CLAUDE_API = claude.url
    assert.equal((await lead.api('GET', '/api/me')).claude, true)
    const out = await ask(lead)
    assert.equal(out.status, 200)
    assert.deepEqual(out.sets, [
      { photos: [0, 1, 2], keep: 2, why: 'Eyes open' },
      { photos: [4, 5], keep: 5, why: 'Sharper' }
    ], 'counted from 0, and only sets that can be')
    const sent = claude.calls[0]
    assert.equal(sent.headers['anthropic-version'], '2026-10-21')
    assert.equal(sent.request.model, 'claude-opus-5-5')
    assert.equal(sent.request.output_config.format.type, 'json_schema')
    assert.equal(sent.images, 8)
    assert.deepEqual(sent.names, names)

    // What the page may send: 2 to 16 pictures it can read.
    assert.equal((await ask(lead, photos.slice(0, 1))).status, 400)
    assert.equal((await ask(lead, Array.from({ length: 17 }, (_, k) => ({ ...photos[0], name: `DSC0${k}.ARW` })))).status, 400)
    assert.equal((await ask(lead, [photos[0], { ...photos[1], type: 'text/html' }])).status, 400)
    assert.equal(claude.calls.length, 1, 'none of those reached Claude')

    // Anthropic's answers when something's wrong, in words the team can act on.
    claude.trouble(529)
    assert.equal((await ask(lead)).error, 'claude-busy')
    claude.trouble('credit')
    const broke = await ask(lead)
    assert.equal(broke.error, 'claude-credit')
    assert.match(broke.message, /Billing/)
    claude.trouble('refusal')
    const refused = await ask(lead)
    assert.deepEqual([refused.sets, refused.unsure], [[], true], 'declined: nothing is called a repeat')
    env.ANTHROPIC_API_KEY = 'sk-wrong'
    assert.equal((await ask(lead)).error, 'claude-key')
    env.ANTHROPIC_API_KEY = 'sk-test'

    // Pastors can't use the key.
    const up = await lead.api('POST', `/api/requests/${sunday.id}/uploads`, { json: { name: 'DSC08423.JPG', type: 'image/jpeg', size: 1, kind: 'photo', position: 1 } })
    const part = await lead.api('PUT', `/api/uploads/${up.id}/part/1`, { body: new Uint8Array([1]), headers: { 'Content-Type': 'application/octet-stream' } })
    await lead.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [part] } })
    const invite = await lead.api('POST', `/api/requests/${sunday.id}/send`, { json: { auto: true } })
    const { b } = await signInWith(env, invite.results.find((x) => x.person.id === dave.id).url)
    assert.equal((await b.api('GET', '/api/me')).claude, false)
    assert.equal((await ask(b)).status, 403)
    assert.equal(claude.calls.length, 4, 'and nothing they sent reached Claude (a wrong key is turned away before it counts)')
  } finally {
    await claude.close()
    done()
  }
})

test('the Claude key goes in on Settings: checked first, only for the media team, and never shown again', async () => {
  const { env, done } = world()
  const key = 'sk-ant-api03-aGoodKeyForTests-7Qz9'
  const claude = await fakeClaude({ key, answer: () => ({ sets: [{ photos: [1, 2], keep: 2, why: 'Sharper' }] }) })
  env.CLAUDE_API = claude.url
  try {
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const put = (k, b = lead) => b.api('POST', '/api/settings/claude', { json: { key: k } })
    assert.deepEqual((await lead.api('GET', '/api/settings')).claude, { on: false, here: false })

    // Not a key, a key Anthropic doesn't know, and Anthropic not answering: nothing is saved.
    assert.equal((await put('hello')).error, 'not-a-key')
    assert.equal((await put('sk-ant-api03-notTheRightOne')).error, 'claude-key')
    claude.trouble(529)
    assert.equal((await put(key)).error, 'claude-busy')
    assert.equal((await lead.api('GET', '/api/me')).claude, false)

    // A good one, pasted with a line break in it.
    const on = await put(` ${key.slice(0, 20)}\n${key.slice(20)} `)
    assert.equal(on.status, 200)
    assert.equal(on.claude.end, '7Qz9')
    assert.ok(!JSON.stringify([on, await lead.api('GET', '/api/settings'), await lead.api('GET', '/api/me')]).includes(key), 'the page is never told the key')
    const kept = await env.DB.prepare("SELECT value FROM settings WHERE key = 'claude_key'").first()
    assert.ok(!kept.value.includes('aGoodKey'), 'and it isn’t readable in the database')
    assert.equal((await lead.api('GET', '/api/me')).claude, true)

    // It's the one used, ahead of Cloudflare's.
    env.ANTHROPIC_API_KEY = 'sk-old'
    const sunday = await lead.api('POST', '/api/requests', { json: { title: 'Sunday' } })
    const photos = ['DSC01.JPG', 'DSC02.JPG'].map((name) => ({ name, type: 'image/jpeg', data: 'aGk=' }))
    const ask = () => lead.api('POST', `/api/requests/${sunday.id}/alike`, { json: { photos } })
    assert.deepEqual((await ask()).sets, [{ photos: [0, 1], keep: 1, why: 'Sharper' }])

    // With another setup code it can't be read, and the page says what to do.
    env.SETUP_CODE = 'another'
    const locked = await ask()
    assert.equal(locked.error, 'claude-key')
    assert.match(locked.message, /Settings/)
    env.SETUP_CODE = 'grace-2026'

    // Nobody else: a pastor, or someone signed out.
    const dave = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })).person
    const { b } = await signInWith(env, (await lead.api('POST', `/api/people/${dave.id}/link`, { json: {} })).url)
    assert.equal((await b.api('GET', '/api/settings')).status, 403)
    assert.equal((await put(key, b)).status, 403)
    assert.equal((await b.api('DELETE', '/api/settings/claude')).status, 403)
    assert.equal((await browser(env).api('GET', '/api/settings')).status, 401)

    // Taken out: Cloudflare's is used again, or none.
    assert.deepEqual((await lead.api('DELETE', '/api/settings/claude')).claude, { on: true, here: false })
    delete env.ANTHROPIC_API_KEY
    assert.equal((await lead.api('GET', '/api/me')).claude, false)
  } finally {
    await claude.close()
    done()
  }
})

// ---------- Clips from a sermon ----------

test('only a YouTube video or a Google Drive file is taken as a sermon', () => {
  const watch = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  for (const good of [watch, 'youtu.be/dQw4w9WgXcQ?si=abc', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=4s', 'https://youtube.com/live/dQw4w9WgXcQ?feature=share',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ', '  www.youtube.com/watch?app=desktop&v=dQw4w9WgXcQ ']) assert.equal(sermonLink(good)?.url, watch, good)
  for (const good of ['https://drive.google.com/file/d/1AbCdEfGhIj_kL/view?usp=sharing', 'drive.google.com/open?id=1AbCdEfGhIj_kL', 'https://drive.google.com/file/u/1/d/1AbCdEfGhIj_kL/edit']) {
    assert.equal(sermonLink(good)?.url, 'https://drive.google.com/file/d/1AbCdEfGhIj_kL/view', good)
  }
  assert.equal(sermonLink('https://drive.google.com/drive/folders/1AbCdEfGhIj_kL').from, 'folder')
  for (const bad of ['', 'sunday', 'https://youtube.com/@church', 'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ', 'https://evil.example/?u=youtu.be/dQw4w9WgXcQ',
    'https://www.youtube.com/playlist?list=PL123', 'https://user:pw@evil.example/file/d/1AbCdEfGhIj_kL/view', 'file:///etc/passwd', 'http://127.0.0.1/watch?v=dQw4w9WgXcQ', 'https://vimeo.com/1234']) {
    assert.equal(sermonLink(bad), null, bad)
  }
})

// YouTube, as far as this page asks it: one video with a name and a picture, and nothing else.
async function fakeYouTube() {
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://x')
    if (url.pathname === '/still.jpg') return response.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    if (url.pathname !== '/oembed' || !url.searchParams.get('url').endsWith('goodVideo01')) return response.writeHead(404).end('Not Found')
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ title: 'Faith over fear', thumbnail_url: `${base}/still.jpg` }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return { url: base, close: () => new Promise((resolve) => server.close(resolve)) }
}

// Google Drive, as somebody with only a link sees it: a page named after the video, and a picture of it. One that isn't
// shared is a page to sign in on.
async function sharedDrive() {
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://x')
    if (url.pathname === '/thumbnail' && url.searchParams.get('id') === 'sharedVideo01') return response.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    if (url.pathname === '/file/d/sharedVideo01/view') return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<html><title>Rooted &amp; Built Up.mp4 - Google Drive</title></html>')
    if (url.pathname.startsWith('/file/')) return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<html><title>Google Drive: Sign-in</title></html>')
    response.writeHead(404, { 'Content-Type': 'text/html' }).end('Not Found')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) }
}

// Cutalong on a computer: no cookie, no Origin, only the key it was given.
function cutalong(env) {
  const c = { token: null }
  c.call = (method, path, { json, body, headers = {} } = {}) => handle(new Request(ORIGIN + path, {
    method, headers: { ...(c.token ? { Authorization: `Bearer ${c.token}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: json ? JSON.stringify(json) : body
  }), env, {})
  c.api = async (...given) => {
    const before = env.DB.queries
    const response = await c.call(...given)
    assert.ok(env.DB.queries - before <= 50, `${given[0]} ${given[1]} used ${env.DB.queries - before} queries`)
    return { status: response.status, ...(await response.json()) }
  }
  c.connect = async (link, name = 'Church Mac') => {
    const answer = await c.api('POST', '/api/computer/connect', { json: { code: new URL(link).searchParams.get('code'), name, version: '0.7.6' } })
    if (answer.ok) c.token = answer.token
    return answer
  }
  c.clip = (sermon, name, place) => c.up(`sermons/${sermon}`, name, place)
  c.up = async (what, name, { bytes = 'the clip itself', keeps, ...place } = {}) => {
    const up = await c.api('POST', `/api/computer/${what}/clips`, { json: { name, size: Buffer.byteLength(bytes), ...place } })
    if (!up.ok) return up
    for (const which of ['thumb', 'view']) assert.equal((await c.api('PUT', `/api/uploads/${up.id}/${which}`, { body: 'jpeg', headers: { 'Content-Type': 'image/jpeg' } })).status, 200)
    const part = await c.api('PUT', `/api/uploads/${up.id}/part/1`, { body: bytes })
    return c.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [{ n: 1, etag: part.etag }], width: 1080, height: 1920, duration: 41, keeps } })
  }
  return c
}

async function clipsWorld() {
  const { env, done } = world()
  const youtube = await fakeYouTube()
  env.YOUTUBE = youtube.url
  const drive = await sharedDrive()
  env.DRIVE = drive.url
  // Anthropic, as far as it's asked anything here: what it was sent, sent back.
  const asked = []
  const anthropic = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    asked.push({ url: request.url, headers: request.headers, body })
    response.writeHead(asked.status || 200, { 'Content-Type': 'application/json', 'request-id': 'req_1', 'set-cookie': 'a=b' }).end(asked.answer || '{"type":"message"}')
  })
  await new Promise((resolve) => anthropic.listen(0, '127.0.0.1', resolve))
  env.CLAUDE_API = `http://127.0.0.1:${anthropic.address().port}`
  env.ANTHROPIC_API_KEY = 'sk-ant-the-churchs-own'
  const lead = browser(env)
  await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
  const dave = (await lead.api('POST', '/api/people', { json: { name: 'Pastor Dave', email: 'dave@example.org' } })).person
  const { b: pastor } = await signInWith(env, (await lead.api('POST', `/api/people/${dave.id}/link`, { json: {} })).url)
  const connect = async (name) => {
    const c = cutalong(env)
    assert.equal((await c.connect((await lead.api('POST', '/api/computers/code', { json: {} })).link, name)).ok, true)
    return c
  }
  const sermons = async () => (await lead.api('GET', '/api/clips')).sermons
  const age = (table, column, minutes, where = '1 = 1') => env.DB.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${where}`).bind(new Date(Date.now() - minutes * 60000).toISOString()).run()
  return { env, lead, pastor, connect, sermons, age, asked, done: async () => { await youtube.close(); await drive.close(); await new Promise((resolve) => anthropic.close(resolve)); done() } }
}

test('a sermon goes from a link to a review full of clips, made by a connected computer', async () => {
  const { env, lead, pastor, connect, sermons, done } = await clipsWorld()
  try {
    // The media team's alone.
    for (const [method, path] of [['GET', '/api/clips'], ['POST', '/api/clips'], ['POST', '/api/computers/code']]) {
      assert.equal((await pastor.api(method, path, method === 'POST' ? { json: { link: 'youtu.be/goodVideo01' } } : {})).status, 403, path)
      assert.equal((await browser(env).api(method, path, method === 'POST' ? { json: {} } : {})).status, 401, path)
    }
    assert.equal((await lead.api('POST', '/api/clips', { json: { link: 'our sermon' } })).error, 'not-a-link')
    assert.equal((await lead.api('POST', '/api/clips', { json: { link: 'https://drive.google.com/drive/folders/1AbCdEfGhIj_kL' } })).error, 'a-folder')
    assert.equal((await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/nobodyHome1' } })).error, 'no-video')
    const { id } = await lead.api('POST', '/api/clips', { json: { link: 'https://youtu.be/goodVideo01?si=x', ask: 'The part about fear' } })
    let [s] = await sermons()
    assert.deepEqual([s.title, s.status, s.hasThumb, s.by, s.requestId], ['Faith over fear', 'waiting', true, 'Sam Rivera', null])
    assert.equal((await lead.call('GET', `/api/clips/${id}/thumb`)).headers.get('Content-Type'), 'image/jpeg')
    assert.equal((await pastor.call('GET', `/api/clips/${id}/thumb`)).status, 403)

    // Nothing answers without a computer's own key; a person's sign-in isn't one, and a computer's isn't a person's.
    assert.equal((await cutalong(env).api('POST', '/api/computer/next', { json: {} })).status, 401)
    assert.equal((await lead.api('POST', '/api/computer/next', { json: {} })).status, 401)
    const mac = await connect('Church Mac')
    for (const path of ['/api/me', '/api/people', '/api/requests', '/api/clips', '/api/folders', '/api/settings']) {
      const r = await mac.api('GET', path)
      assert.ok(path === '/api/me' ? !r.me : r.status === 401, path)
    }
    assert.deepEqual((await lead.api('GET', '/api/clips')).computers.map((c) => [c.name, c.on]), [['Church Mac', true]])

    const { sermon } = await mac.api('POST', '/api/computer/next', { json: { version: '0.7.6' } })
    assert.deepEqual([sermon.id, sermon.link, sermon.ask, sermon.file], [id, 'https://www.youtube.com/watch?v=goodVideo01', 'The part about fear', null])
    await mac.api('POST', `/api/computer/sermons/${id}/progress`, { json: { stage: 'finding', percent: 0.4 } })
    ;[s] = await sermons()
    assert.deepEqual([s.status, s.stage, s.percent, s.quiet, s.clips], ['working', 'finding', 0.4, false, []])
    await mac.api('POST', `/api/computer/sermons/${id}/progress`, { json: { stage: 'making', n: 1, of: 2, percent: 7 } })
    ;[s] = await sermons()
    assert.deepEqual([s.stage, s.n, s.of, s.percent], ['making', 1, 2, 1])

    // The clips land in one review of their own, asked of the pastors, sent to nobody, and not sendable half full.
    assert.equal((await mac.clip(id, 'Fear is a liar.mp4')).ok, true)
    ;[s] = await sermons()
    assert.deepEqual(s.clips.map((c) => [c.name, c.duration]), [['Fear is a liar.mp4', 41]], 'each shows as soon as it’s in')
    assert.equal((await lead.call('GET', `/api/files/${s.clips[0].version}/thumb`)).status, 200)
    assert.equal((await lead.api('POST', `/api/requests/${s.requestId}/send`, { json: {} })).error, 'clips-coming')
    assert.equal((await mac.clip(id, 'Walk on the water.mp4')).ok, true)
    assert.equal((await mac.api('POST', `/api/computer/sermons/${id}/done`, { json: {} })).ok, true)
    ;[s] = await sermons()
    assert.deepEqual([s.status, s.clips.map((c) => c.name), s.sent], ['done', ['Fear is a liar.mp4', 'Walk on the water.mp4'], false])
    const review = await lead.api('GET', `/api/requests/${s.requestId}`)
    assert.equal(review.request.title, 'Faith over fear')
    assert.deepEqual(review.items.map((i) => i.current.name), ['Fear is a liar.mp4', 'Walk on the water.mp4'])
    assert.deepEqual(review.reviewers.map((p) => p.name), ['Pastor Dave'])
    assert.equal((await lead.api('POST', `/api/requests/${s.requestId}/send`, { json: {} })).ok, true)
    assert.equal((await sermons())[0].sent, true)

    // Finished with: nothing more goes in, and there's nothing else to do.
    assert.equal((await mac.api('POST', `/api/computer/sermons/${id}/clips`, { json: { name: 'x.mp4', size: 3 } })).status, 410)
    assert.equal((await mac.api('POST', '/api/computer/next', { json: {} })).sermon, null)

    // Taking the row away leaves the review.
    await lead.api('DELETE', `/api/clips/${id}`)
    assert.deepEqual(await sermons(), [])
    assert.equal((await lead.api('GET', `/api/requests/${s.requestId}`)).status, 200)
  } finally {
    await done()
  }
})

test('a sermon shared from Drive has its name and picture as soon as it’s added, and one that isn’t is left for Cutalong to open', async () => {
  const { lead, connect, sermons, done } = await clipsWorld()
  try {
    const add = async (which) => (await lead.api('POST', '/api/clips', { json: { link: `https://drive.google.com/file/d/${which}/view?usp=sharing` } })).id
    const shared = await add('sharedVideo01')
    const [first] = await sermons()
    assert.deepEqual([first.id, first.title, first.hasThumb], [shared, 'Rooted & Built Up.mp4', true])
    assert.equal((await lead.call('GET', `/api/clips/${shared}/thumb`)).headers.get('Content-Type'), 'image/jpeg')
    const mac = await connect('Church Mac')
    assert.equal((await mac.api('POST', '/api/computer/next', { json: { version: '0.7.9' } })).sermon.needsPicture, false)
    const closed = await add('privateVideo1')
    const other = (await sermons()).find((s) => s.id === closed)
    assert.deepEqual([other.title, other.hasThumb], ['Google Drive video', false])
  } finally {
    await done()
  }
})

test('the clips that are ticked go to the pastors, and the rest wait on the Clips page', async () => {
  const { env, lead, pastor, connect, sermons, done } = await clipsWorld()
  try {
    const mac = await connect()
    const { id } = await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01', make: 'both' } })
    await mac.api('POST', '/api/computer/next', { json: { version: '0.7.8' } })
    // Where each came from in the sermon, from a Cutalong that says; one from before that says nothing about it.
    assert.equal((await mac.clip(id, 'Fear is a liar.mp4', { position: 1, start: 600, length: 2400 })).ok, true)
    assert.equal((await mac.clip(id, 'Walk on the water.mp4', { position: 2, start: 1800, length: 2400 })).ok, true)
    assert.equal((await mac.clip(id, 'Ask for more.mp4', { position: 3 })).ok, true)
    assert.equal((await mac.clip(id, 'Faith is tested.mp4', { full: true })).ok, true)
    assert.equal((await mac.api('POST', `/api/computer/sermons/${id}/done`, { json: {} })).ok, true)
    let [s] = await sermons()
    assert.deepEqual(s.clips.map((c) => [c.name, c.whole, c.at, c.review, c.answer]), [
      ['Faith is tested.mp4', true, null, null, null], ['Fear is a liar.mp4', false, 0.25, null, null], ['Walk on the water.mp4', false, 0.75, null, null], ['Ask for more.mp4', false, null, null, null]
    ])
    const [whole, fear, water, more] = s.clips.map((c) => c.id)

    // They aren't among the reviews until they're sent, and nobody but the media team can send them.
    const titles = async (who) => (await who.api('GET', '/api/requests')).requests.map((r) => r.title)
    assert.deepEqual(await titles(lead), [])
    const to = [(await lead.api('GET', '/api/people')).people.find((p) => p.name === 'Pastor Dave').id]
    const send = (json, who = lead) => who.api('POST', `/api/clips/${id}/send`, { json })
    assert.equal((await send({ items: [fear], to }, pastor)).status, 403)
    assert.equal((await send({ items: [], to })).error, 'nothing')
    assert.equal((await send({ items: [fear], to: [] })).error, 'nobody')
    assert.equal((await send({ items: [fear], to: ['somebody-else'] })).error, 'nobody')
    assert.equal((await send({ items: [fear, 'not-one-of-them'], to })).error, 'gone')
    assert.deepEqual(await titles(lead), [], 'nothing was made by any of those')

    // Two of them: a review of their own, sent.
    const first = await send({ items: [fear, more], to })
    assert.deepEqual([first.ok, first.results.map((r) => r.person.name)], [true, ['Pastor Dave']])
    assert.deepEqual(await titles(pastor), ['Clips: Faith over fear'])
    assert.deepEqual((await pastor.api('GET', `/api/requests/${first.id}`)).items.map((i) => i.current.name), ['Fear is a liar.mp4', 'Ask for more.mp4'])
    assert.equal((await lead.api('GET', `/api/requests/${first.id}`)).request.sermon, id)
    ;[s] = await sermons()
    assert.deepEqual([s.sent, s.clips.map((c) => [c.id, c.review, c.answer])], [false, [[whole, null, null], [fear, first.id, 'waiting'], [water, null, null], [more, first.id, 'waiting']]])
    assert.equal((await send({ items: [fear], to })).error, 'gone', 'one that has been sent can’t be sent again')

    // What the pastor says shows on the sermon's page.
    await pastor.api('PUT', `/api/versions/${s.clips[1].version}/decision`, { json: { verdict: 'approved' } })
    assert.equal((await sermons())[0].clips[1].answer, 'fine')

    // The full sermon and a clip by itself are named for what they are.
    assert.deepEqual((await lead.api('GET', `/api/requests/${(await send({ items: [whole], to })).id}`)).request.title, 'Full sermon: Faith over fear')
    assert.deepEqual((await lead.api('GET', `/api/requests/${(await send({ items: [water], to })).id}`)).request.title, 'Walk on the water')
    assert.equal((await sermons())[0].sent, true)

    // Cutalong still hears which sermon they were from.
    assert.deepEqual((await mac.api('GET', '/api/computer/answers')).clips.map((c) => [c.name, c.sermon]), [['Fear is a liar.mp4', 'Faith over fear']])
  } finally {
    await done()
  }
})

test('a clip is changed by asking, on the computer that made it, until it’s sent', async () => {
  const { env, lead, pastor, connect, sermons, age, asked, done } = await clipsWorld()
  try {
    const mac = await connect()
    const other = await connect('Someone’s laptop')
    const { id } = await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01' } })
    await mac.api('POST', '/api/computer/next', { json: { version: '0.7.9' } })
    const fear = await mac.clip(id, 'Fear is a liar.mp4', { position: 1, keeps: true })
    const old = await mac.clip(id, 'From before.mp4', { position: 2 })
    const water = await mac.clip(id, 'Walk on the water.mp4', { position: 3, keeps: true })
    await mac.api('POST', `/api/computer/sermons/${id}/done`, { json: {} })
    const clip = async (item = fear.itemId) => (await sermons())[0].clips.find((c) => c.id === item)
    const ask = (words, { item = fear.itemId, who = lead } = {}) => who.api('POST', `/api/clips/items/${item}/ask`, { json: { text: words } })
    const next = async (c = mac) => c.api('POST', '/api/computer/changes/next', { json: {} })
    const change = (aid, what, json) => mac.api('POST', `/api/computer/changes/${aid}/${what}`, { json })

    // Only where the edit is still kept, and only by the media team.
    assert.deepEqual((await sermons())[0].clips.map((c) => [c.canAsk, c.ask]), [[true, null], [false, null], [true, null]])
    assert.equal((await ask('Start later', { item: old.itemId })).error, 'no-edit')
    assert.equal((await ask('  ')).error, 'nothing')
    assert.equal((await ask('Start later', { item: 'nobody' })).error, 'gone')
    assert.equal((await ask('Start later', { who: pastor })).status, 403)

    // One at a time, for the computer that has the edit, which asks more often while somebody's on the page.
    assert.equal((await next()).change, null)
    const { id: aid } = await ask('Start on the question')
    assert.equal((await ask('And bigger words')).error, 'busy')
    assert.deepEqual([(await clip()).ask.status, (await clip()).ask.text], ['waiting', 'Start on the question'])
    assert.equal((await next(other)).change, null)
    const first = await next()
    assert.deepEqual([first.every, first.change], [5, { id: aid, ask: 'Start on the question', item: fear.itemId, version: fear.versionId, chat: [] }])
    assert.equal((await other.api('POST', `/api/computer/changes/${aid}/progress`, { json: {} })).error, 'let-go')
    await change(aid, 'progress', { percent: 0.4 })
    assert.deepEqual([(await clip()).ask.status, (await clip()).ask.percent, (await clip()).ask.undo], ['working', 0.4, false])
    // It has a change to make, so Claude answers it.
    const question = () => mac.api('POST', '/api/computer/claude/v1/messages', { json: { model: 'claude-opus-5-5' } })
    assert.equal((await question()).status, 200)
    assert.equal(asked.length, 1)

    // Nothing's sent half changed.
    const to = [(await lead.api('GET', '/api/people')).people.find((p) => p.name === 'Pastor Dave').id]
    const send = (items) => lead.api('POST', `/api/clips/${id}/send`, { json: { items, to } })
    assert.equal((await send([fear.itemId])).error, 'changing')
    assert.equal((await lead.api('POST', `/api/requests/${(await sermons())[0].requestId}/send`, { json: {} })).error, 'clips-coming')

    // It comes back in the same place, and says what's different.
    const second = await mac.up(`changes/${aid}`, 'Fear is a liar.mp4', { bytes: 'with the change', keeps: true })
    assert.equal(second.itemId, fear.itemId)
    assert.equal((await change(aid, 'done', { said: 'x', version: 'made-up' })).error, 'no-clip')
    assert.equal((await change(aid, 'done', { said: 'It opens on the question now.', version: second.versionId })).ok, true)
    let c = await clip()
    assert.deepEqual([c.version, c.canAsk, c.ask], [second.versionId, true, { id: aid, text: 'Start on the question', status: 'done', percent: 1, reply: 'It opens on the question now.', undo: true, quiet: false }])
    assert.equal((await sermons())[0].clips.length, 3)
    assert.equal((await question()).status, 409)

    // The next goes on from there, with what's been said. Nothing changed: only an answer, and the version stays.
    const why = await ask('Why does it start there?')
    const told = (await next()).change
    assert.deepEqual([told.version, told.chat], [second.versionId, [{ role: 'user', text: 'Start on the question' }, { role: 'assistant', text: 'It opens on the question now.' }]])
    await change(why.id, 'done', { said: 'It’s the strongest line.', version: null })
    c = await clip()
    assert.deepEqual([c.version, c.ask.reply, c.ask.undo], [second.versionId, 'It’s the strongest line.', false])

    // Didn't work, and stopped.
    const bad = await ask('Smaller words')
    await next()
    await change(bad.id, 'failed', { why: 'Its video isn’t on that computer any more.' })
    assert.deepEqual([(await clip()).ask.status, (await clip()).ask.reply], ['failed', 'Its video isn’t on that computer any more.'])
    const unwanted = await ask('Smaller words')
    await next()
    await lead.api('POST', `/api/clips/items/${fear.itemId}/ask/stop`)
    assert.equal((await change(unwanted.id, 'progress', { percent: 0.9 })).status, 410)
    assert.equal((await mac.up(`changes/${unwanted.id}`, 'x.mp4')).status, 410)

    // Closed part way: it's given again, three times at most, and one that was all but finished counts as made.
    const again = await ask('Slower')
    for (const n of [1, 2, 3]) assert.equal((await next()).change.id, again.id, `try ${n}`)
    assert.equal((await next()).change, null)
    assert.match((await clip()).ask.reply, /stopped part way/)
    const nearly = await ask('Slower')
    await next()
    const third = await mac.up(`changes/${nearly.id}`, 'Fear is a liar.mp4', { bytes: 'slower', keeps: true })
    assert.equal((await next()).change, null)
    c = await clip()
    assert.deepEqual([c.version, c.ask.status, c.ask.undo], [third.versionId, 'done', true])

    // Undone, it's as it was, file and all; what was asked before is there again to undo too.
    const undo = () => lead.api('POST', `/api/clips/items/${fear.itemId}/ask/undo`)
    const about = await ask('Is that better?')
    await next()
    await change(about.id, 'done', { said: 'It’s slower.', version: null })
    assert.equal((await clip()).ask.reply, 'It’s slower.')
    assert.equal((await undo()).ok, true)
    assert.equal(await env.FILES.head(`v/${third.versionId}/original`), null)
    c = await clip()
    assert.equal(c.version, second.versionId)
    assert.deepEqual([c.ask.id, c.ask.reply, c.ask.undo], [aid, 'It opens on the question now.', true])
    assert.equal((await lead.call('GET', `/api/files/${c.version}/original`)).status, 200)

    // Sent, it goes as the one version it ended up as, and can't be changed any more.
    const review = await send([fear.itemId])
    assert.equal(review.ok, true)
    const { items } = await pastor.api('GET', `/api/requests/${review.id}`)
    assert.deepEqual(items.map((i) => [i.current.id, i.current.number]), [[second.versionId, 1]])
    assert.equal(await env.FILES.head(`v/${fear.versionId}/original`), null)
    c = await clip()
    assert.deepEqual([c.canAsk, c.ask], [false, null])
    for (const answer of [await ask('Start later'), await undo()]) assert.equal(answer.error, 'gone')
    // What the pastor says about it is what Cutalong learns from.
    await pastor.api('PUT', `/api/versions/${second.versionId}/decision`, { json: { verdict: 'approved' } })
    assert.deepEqual((await mac.api('GET', '/api/computer/answers')).clips.map((x) => [x.item, x.approved]), [[fear.itemId, 1]])

    // Not looked at for a while, it's asked for less often. Taken out, or the computer gone, there's nothing to change.
    await age('computers', 'wanted_at', 5)
    assert.equal((await next()).every, 30)
    await ask('Shorter', { item: water.itemId })
    const [{ id: cid }] = (await lead.api('GET', '/api/settings')).computers
    await lead.api('DELETE', `/api/computers/${cid}`)
    c = await clip(water.itemId)
    assert.deepEqual([c.canAsk, c.ask.status, c.ask.reply], [false, 'failed', 'That computer isn’t connected any more.'])
    await lead.api('DELETE', `/api/items/${water.itemId}`)
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM clip_asks WHERE item_id = ?').bind(water.itemId).first()).n, 0)
  } finally {
    await done()
  }
})

test('the full sermon: asked for on its own or with the clips, made only by a Cutalong that can, and first in the review', async () => {
  const { env, lead, pastor, connect, sermons, done } = await clipsWorld()
  try {
    const add = async (make) => (await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01', make } })).id
    const next = (c, version) => c.api('POST', '/api/computer/next', { json: { version } })
    const mac = await connect()
    const both = await add('both')
    // One from before full sermons leaves it, and takes the clips behind it.
    const plain = await add('nonsense')
    assert.equal((await lead.api('GET', '/api/clips')).computers[0].whole, false)
    let { sermon } = await next(mac, '0.7.6')
    assert.deepEqual([sermon.id, sermon.make], [plain, 'clips'])
    await mac.clip(plain, 'One.mp4', { position: 1 })
    assert.equal((await mac.api('POST', `/api/computer/sermons/${plain}/done`, { json: {} })).ok, true)
    for (const old of ['0.7.6', '0.6.12', '', 'soon']) assert.equal((await next(mac, old)).sermon, null, old)
    for (const [version, can] of [['0.7.7', true], ['0.8.0', true], ['1.0.0', true], ['0.7.10', true]]) {
      if (version !== '0.7.7') await mac.api('POST', `/api/computer/sermons/${both}/failed`, { json: { why: 'x' } })
      if (version !== '0.7.7') await lead.api('POST', `/api/clips/${both}/retry`)
      ;({ sermon } = await next(mac, version))
      assert.equal(Boolean(sermon), can, version)
    }
    assert.deepEqual([sermon.id, sermon.make], [both, 'both'])
    assert.equal((await lead.api('GET', '/api/clips')).computers[0].whole, true)

    // The clips arrive first; the full sermon still goes ahead of them.
    await mac.clip(both, 'Fear is a liar.mp4', { position: 1 })
    await mac.clip(both, 'Walk on the water.mp4', { position: 2 })
    assert.equal((await mac.api('POST', `/api/computer/sermons/${both}/done`, { json: {} })).error, 'no-sermon')
    assert.equal((await mac.api('POST', `/api/computer/sermons/${both}/progress`, { json: { stage: 'whole', percent: 0.8 } })).ok, true)
    assert.equal((await sermons()).find((s) => s.id === both).stage, 'whole')
    await mac.clip(both, 'Faith is tested.mp4', { full: true })
    assert.equal((await mac.api('POST', `/api/computer/sermons/${both}/done`, { json: {} })).ok, true)
    const s = (await sermons()).find((x) => x.id === both)
    assert.deepEqual([s.status, s.make], ['done', 'both'])
    assert.deepEqual(s.clips.map((c) => [c.name, c.whole]), [['Faith is tested.mp4', true], ['Fear is a liar.mp4', false], ['Walk on the water.mp4', false]])

    // What's said about it isn't told to a Cutalong that would take it for a clip.
    await lead.api('POST', `/api/requests/${s.requestId}/send`, { json: {} })
    for (const { version } of s.clips.slice(0, 2)) assert.equal((await pastor.api('PUT', `/api/versions/${version}/decision`, { json: { verdict: 'approved' } })).status, 200)
    assert.deepEqual((await mac.api('GET', '/api/computer/answers')).clips.map((c) => [c.name, c.full]), [['Fear is a liar.mp4', undefined]])
    assert.deepEqual((await mac.api('GET', '/api/computer/answers?whole=1')).clips.map((c) => [c.name, c.full]).sort(), [['Faith is tested.mp4', true], ['Fear is a liar.mp4', undefined]])

    // On its own.
    const full = await add('full')
    assert.equal((await next(mac, '0.7.7')).sermon.make, 'full')
    assert.equal((await mac.api('POST', `/api/computer/sermons/${full}/done`, { json: {} })).error, 'no-clips')
    await mac.clip(full, 'Faith is tested.mp4', { full: true })
    assert.equal((await mac.api('POST', `/api/computer/sermons/${full}/done`, { json: {} })).ok, true)
  } finally {
    await done()
  }
})

test('a page set up before full sermons gains them, and keeps the sermons it has', async () => {
  const { env, done } = world()
  try {
    await env.DB.prepare(`CREATE TABLE clip_jobs (id TEXT PRIMARY KEY, title TEXT NOT NULL, from_where TEXT NOT NULL, link TEXT, file_name TEXT, file_size INTEGER, file_ready INTEGER NOT NULL DEFAULT 0,
      upload_id TEXT, has_thumb INTEGER NOT NULL DEFAULT 0, ask TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, stage TEXT, n INTEGER, of_n INTEGER, percent REAL NOT NULL DEFAULT 0, why TEXT,
      tries INTEGER NOT NULL DEFAULT 0, clips INTEGER NOT NULL DEFAULT 0, computer_id TEXT, request_id TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, seen_at TEXT, finished_at TEXT)`).run()
    await env.DB.prepare("INSERT INTO clip_jobs (id, title, from_where, status, created_by, created_at) VALUES ('old', 'Last week', 'youtube', 'failed', 'x', ?)").bind(new Date().toISOString()).run()
    const lead = browser(env)
    await lead.api('POST', '/api/setup', { json: { code: 'grace-2026', name: 'Sam Rivera', email: 'sam@example.org' } })
    const { sermons } = await lead.api('GET', '/api/clips')
    assert.deepEqual(sermons.map((s) => [s.title, s.make]), [['Last week', 'clips']])
    // And where clips came from, which came later still.
    for (const [table, column] of [['clip_jobs', 'length_sec'], ['requests', 'sermon_id'], ['items', 'from_sec'], ['uploads', 'from_sec'], ['computers', 'wanted_at']]) await env.DB.prepare(`SELECT ${column} FROM ${table}`).all()
  } finally {
    done()
  }
})

test('a sermon sent up as a file is fetched by the computer, then erased', async () => {
  const { env, lead, connect, sermons, done } = await clipsWorld()
  try {
    assert.equal((await lead.api('POST', '/api/clips', { json: { file: { name: 'notes.pdf', type: 'application/pdf', size: 9 } } })).error, 'not-video')
    assert.equal((await lead.api('POST', '/api/clips', { json: { file: { name: 'all.mp4', type: 'video/mp4', size: 9e9 } } })).status, 413)
    const bytes = Buffer.alloc(8 * 1024 * 1024 + 10, 7)
    const { id, parts } = await lead.api('POST', '/api/clips', { json: { file: { name: 'Sunday 10am.mp4', type: 'video/mp4', size: bytes.length } } })
    assert.equal(parts, 2)
    const mac = await connect()
    assert.equal((await mac.api('POST', '/api/computer/next', { json: {} })).sermon, null, 'not while it’s still going up')
    const sent = []
    for (const n of [1, 2]) sent.push(await lead.api('PUT', `/api/clips/${id}/part/${n}`, { body: bytes.subarray((n - 1) * 8 * 1024 * 1024, n * 8 * 1024 * 1024) }))
    assert.equal((await lead.api('PUT', `/api/clips/${id}/part/3`, { body: 'x' })).status, 400)
    assert.equal((await lead.api('POST', `/api/clips/${id}/uploaded`, { json: { parts: sent.slice(0, 1) } })).error, 'parts')
    assert.equal((await lead.api('POST', `/api/clips/${id}/uploaded`, { json: { parts: sent } })).ok, true)
    assert.equal((await lead.api('POST', `/api/clips/${id}/uploaded`, { json: { parts: sent } })).again, true)
    assert.equal((await lead.api('PUT', `/api/clips/${id}/thumb`, { body: 'jpeg', headers: { 'Content-Type': 'image/jpeg' } })).ok, true)
    assert.equal((await lead.api('GET', '/api/requests')).storage.used, bytes.length)

    const { sermon } = await mac.api('POST', '/api/computer/next', { json: {} })
    assert.deepEqual([sermon.title, sermon.file, sermon.needsPicture], ['Sunday 10am', { name: 'Sunday 10am.mp4', size: bytes.length }, false])
    const got = await mac.call('GET', `/api/computer/sermons/${id}/file`, { headers: { Range: 'bytes=8388600-' } })
    assert.equal(got.status, 206)
    assert.equal((await got.arrayBuffer()).byteLength, 18)
    // Another computer can't fetch it.
    const other = await connect('Someone’s laptop')
    assert.equal((await other.call('GET', `/api/computer/sermons/${id}/file`)).status, 410)

    // It didn't work out: the reason shows, the file stays for another try, and then goes when the clips are made.
    await mac.api('POST', `/api/computer/sermons/${id}/failed`, { json: { why: 'Your Claude account is out of credit.' } })
    let [s] = await sermons()
    assert.deepEqual([s.status, s.why, s.canRetry], ['failed', 'Your Claude account is out of credit.', true])
    await lead.api('POST', `/api/clips/${id}/retry`)
    await mac.api('POST', '/api/computer/next', { json: {} })
    assert.equal((await mac.api('POST', `/api/computer/sermons/${id}/done`, { json: {} })).error, 'no-clips')
    await mac.clip(id, 'One.mp4')
    await mac.api('POST', `/api/computer/sermons/${id}/done`, { json: {} })
    ;[s] = await sermons()
    assert.equal(s.status, 'done')
    assert.equal(await env.FILES.head(`s/${id}/sermon`), null)
    assert.equal((await lead.api('GET', '/api/requests')).storage.used, 'the clip itself'.length)
  } finally {
    await done()
  }
})

test('connecting a computer: a code works once, for fifteen minutes, and a disconnected one is shut out', async () => {
  const { env, lead, connect, sermons, age, done } = await clipsWorld()
  try {
    const { link } = await lead.api('POST', '/api/computers/code', { json: {} })
    // What the page opens: Cutalong itself, told which page is asking.
    assert.match(link, /^cutalong:\/\/clips\?/)
    assert.equal(new URL(link).searchParams.get('site'), ORIGIN)
    // It isn't a way to sign in.
    assert.equal((await browser(env).call('GET', `/in/${new URL(link).searchParams.get('code')}`)).headers.get('Set-Cookie'), null)
    const one = cutalong(env)
    assert.equal((await one.connect(link)).ok, true)
    assert.equal((await cutalong(env).connect(link)).error, 'old-code')
    const late = (await lead.api('POST', '/api/computers/code', { json: {} })).link
    await age('computer_codes', 'expires_at', 1)
    assert.equal((await cutalong(env).connect(late)).error, 'old-code')
    for (let n = 0; n < 8; n++) await cutalong(env).connect(`cutalong://clips?code=wrong${n}`)
    assert.equal((await cutalong(env).connect('cutalong://clips?code=again')).status, 429)
    const kept = JSON.stringify((await env.DB.prepare('SELECT * FROM computers').all()).results)
    assert.ok(!kept.includes(one.token))

    // Disconnected from the page: what it was doing goes back in the line.
    await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01' } })
    await one.api('POST', '/api/computer/next', { json: {} })
    const [{ id }] = (await lead.api('GET', '/api/settings')).computers
    await lead.api('DELETE', `/api/computers/${id}`)
    assert.equal((await one.api('POST', '/api/computer/next', { json: {} })).error, 'not-connected')
    assert.equal((await sermons())[0].status, 'waiting')
    assert.deepEqual((await lead.api('GET', '/api/clips')).computers, [])
  } finally {
    await done()
  }
})

test('a computer stops being let in when whoever connected it leaves the team', async () => {
  const { env, lead, sermons, age, done } = await clipsWorld()
  try {
    const jo = (await lead.api('POST', '/api/people', { json: { name: 'Jo Park', email: 'jo@example.org', role: 'team' } })).person
    const { b: helper } = await signInWith(env, (await lead.api('POST', `/api/people/${jo.id}/link`, { json: {} })).url)
    const code = async () => (await helper.api('POST', '/api/computers/code', { json: {} })).link
    const laptop = cutalong(env)
    assert.equal((await laptop.connect(await code(), 'Jo’s laptop')).ok, true)
    const unused = await code()
    await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01' } })
    assert.ok((await laptop.api('POST', '/api/computer/next', { json: {} })).sermon)

    // A pastor now, not on the media team: shut out at once, even before the row is cleared.
    await env.DB.prepare("UPDATE people SET role = 'pastor' WHERE id = ?").bind(jo.id).run()
    assert.equal((await laptop.api('POST', '/api/computer/next', { json: {} })).error, 'not-connected')
    assert.deepEqual((await lead.api('GET', '/api/settings')).computers, [])
    await env.DB.prepare("UPDATE people SET role = 'team' WHERE id = ?").bind(jo.id).run()
    assert.equal((await laptop.api('GET', '/api/computer/answers')).ok, true)

    await lead.api('DELETE', `/api/people/${jo.id}`)
    for (const [method, path] of [['POST', '/api/computer/next'], ['GET', '/api/computer/answers'], ['POST', '/api/computer/claude/v1/messages']])
      assert.equal((await laptop.api(method, path, method === 'POST' ? { json: {} } : {})).status, 401, path)
    assert.equal((await cutalong(env).connect(unused)).error, 'old-code')
    assert.deepEqual((await lead.api('GET', '/api/settings')).computers, [])
    // Its sermon isn't stuck: another computer has it once it's been quiet a while.
    await age('clip_jobs', 'seen_at', 11)
    const mac = cutalong(env)
    await mac.connect((await lead.api('POST', '/api/computers/code', { json: {} })).link)
    assert.ok((await mac.api('POST', '/api/computer/next', { json: {} })).sermon)
    assert.equal((await sermons())[0].status, 'working')
  } finally {
    await done()
  }
})

test('nothing is added to a review the pastors already have', async () => {
  const { env, lead, connect, sermons, age, done } = await clipsWorld()
  try {
    const mac = await connect()
    const { id } = await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01' } })
    await mac.api('POST', '/api/computer/next', { json: {} })
    assert.equal((await mac.clip(id, 'One.mp4')).ok, true)
    // The second is on its way up when the computer goes quiet, and the team sends what's there.
    const up = await mac.api('POST', `/api/computer/sermons/${id}/clips`, { json: { name: 'Two.mp4', size: 3 } })
    const part = await mac.api('PUT', `/api/uploads/${up.id}/part/1`, { body: 'two' })
    const { requestId } = (await sermons())[0]
    assert.equal((await lead.api('POST', `/api/requests/${requestId}/send`, { json: {} })).error, 'clips-coming')
    await age('clip_jobs', 'seen_at', 11)
    await age('uploads', 'created_at', 11)
    assert.equal((await lead.api('POST', `/api/requests/${requestId}/send`, { json: {} })).ok, true)
    // Sent at the very moment a clip was finishing: whichever is written first wins, and the other is turned away.
    const prepare = env.DB.prepare
    await env.DB.prepare('UPDATE requests SET sent_at = NULL WHERE id = ?').bind(requestId).run()
    env.DB.prepare = function (sql) {
      const made = prepare.call(this, sql)
      if (!sql.startsWith('UPDATE uploads SET created_at')) return made
      return { bind: (...given) => ({ run: async () => {
        await prepare.call(this, 'UPDATE requests SET sent_at = ? WHERE id = ?').bind(new Date().toISOString(), requestId).run()
        return made.bind(...given).run()
      } }) }
    }
    assert.equal((await mac.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [{ n: 1, etag: part.etag }] } })).error, 'sent')
    env.DB.prepare = prepare
    assert.equal((await lead.api('GET', `/api/requests/${requestId}`)).items.length, 1)
    // Back again: neither that one nor another gets in.
    assert.equal((await mac.api('POST', `/api/uploads/${up.id}/done`, { json: { parts: [{ n: 1, etag: part.etag }] } })).error, 'sent')
    assert.equal((await mac.api('POST', `/api/computer/sermons/${id}/clips`, { json: { name: 'Three.mp4', size: 3 } })).error, 'sent')
    assert.equal((await lead.api('GET', `/api/requests/${requestId}`)).items.length, 1)
    // Stopped by the team: what was going up stops too.
    const { id: next } = await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01' } })
    await mac.api('POST', `/api/computer/sermons/${id}/failed`, { json: { why: 'Its review was sent.' } })
    await mac.api('POST', '/api/computer/next', { json: {} })
    const other = await mac.api('POST', `/api/computer/sermons/${next}/clips`, { json: { name: 'Four.mp4', size: 3 } })
    await lead.api('POST', `/api/clips/${next}/stop`)
    assert.equal((await mac.api('PUT', `/api/uploads/${other.id}/part/1`, { body: 'four' })).status, 410)
  } finally {
    await done()
  }
})

test('Cutalong asks Claude with the key in Settings, which never leaves the page', async () => {
  const { env, lead, connect, sermons, asked, done } = await clipsWorld()
  try {
    // No key: nothing starts, and the page knows to ask for one.
    delete env.ANTHROPIC_API_KEY
    assert.equal((await lead.api('GET', '/api/clips')).claude, false)
    assert.equal((await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01' } })).error, 'no-claude')
    env.ANTHROPIC_API_KEY = 'sk-ant-the-churchs-own'
    assert.equal((await lead.api('GET', '/api/clips')).claude, true)

    const mac = await connect()
    // As Claude's own library sends it: the computer's key where Anthropic's would be, and no Bearer.
    const ask = (key = mac.token, body = '{"model":"claude-opus-5-5"}', query = '') => handle(new Request(`${ORIGIN}/api/computer/claude/v1/messages${query}`, {
      method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'a,b', 'Content-Type': 'application/json', Cookie: 'x=y' }, body
    }), env, {})
    assert.equal((await ask()).status, 409, 'only while it has a sermon')
    const { id } = await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01' } })
    await mac.api('POST', '/api/computer/next', { json: {} })
    const answer = await ask(mac.token, '{"model":"claude-opus-5-5"}', '?beta=true&x=1')
    assert.deepEqual([answer.status, answer.headers.get('request-id'), answer.headers.get('set-cookie'), await answer.json()], [200, 'req_1', null, { type: 'message' }])
    assert.equal(asked.length, 1)
    assert.deepEqual([asked[0].url, asked[0].body], ['/v1/messages?beta=true', '{"model":"claude-opus-5-5"}'])
    assert.deepEqual([asked[0].headers['x-api-key'], asked[0].headers['anthropic-version'], asked[0].headers['anthropic-beta'], asked[0].headers.cookie], ['sk-ant-the-churchs-own', '2023-06-01', 'a,b', undefined])
    assert.ok(!JSON.stringify(await mac.api('POST', '/api/computer/next', { json: {} })).includes('sk-ant'))

    // What Anthropic says comes back as it said it, for Cutalong to put in words.
    asked.status = 400
    asked.answer = '{"type":"error","error":{"message":"Your credit balance is too low"}}'
    const no = await ask()
    assert.deepEqual([no.status, (await no.json()).error.message], [400, 'Your credit balance is too low'])
    // Too much to ask is refused by what arrives, whether or not its size was said first.
    const big = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); if ((this.n = (this.n || 0) + 1) > 4) c.close() } })
    const huge = await handle(new Request(`${ORIGIN}/api/computer/claude/v1/messages`, { method: 'POST', headers: { 'x-api-key': mac.token, 'Content-Type': 'application/json' }, body: big, duplex: 'half' }), env, {})
    assert.equal(huge.status, 413)
    let sent = 0
    const endless = new ReadableStream({ pull(c) { sent++; c.enqueue(new Uint8Array(1024 * 1024)) } })
    const never = await handle(new Request(`${ORIGIN}/api/computer/claude/v1/messages`, { method: 'POST', headers: { 'x-api-key': mac.token, 'Content-Type': 'application/json' }, body: endless, duplex: 'half' }), env, {})
    assert.equal(never.status, 413)
    assert.ok(sent < 10, `${sent} MB were read`)
    assert.equal(asked.length, 2)
    // Nobody else's, and nothing once the sermon is let go.
    assert.equal((await ask('a'.repeat(43))).status, 401)
    assert.equal((await lead.call('POST', '/api/computer/claude/v1/messages', { json: {} })).status, 401)
    await lead.api('POST', `/api/clips/${id}/stop`)
    assert.equal((await ask()).status, 409)
    assert.equal(asked.length, 2)
    assert.equal((await sermons())[0].status, 'stopped')
  } finally {
    await done()
  }
})

test('Cutalong hears what was said about the clips it made, and nothing else', async () => {
  const { env, lead, pastor, connect, sermons, done } = await clipsWorld()
  try {
    const mac = await connect()
    const { id } = await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01' } })
    await mac.api('POST', '/api/computer/next', { json: {} })
    const one = await mac.clip(id, 'Fear is a liar.mp4')
    const two = await mac.clip(id, 'The offering.mp4')
    await mac.clip(id, 'Not looked at.mp4')
    await mac.api('POST', `/api/computer/sermons/${id}/done`, { json: {} })
    assert.deepEqual((await mac.api('GET', '/api/computer/answers')).clips, [])
    const [s] = await sermons()
    await lead.api('POST', `/api/requests/${s.requestId}/send`, { json: {} })
    const say = async (version, answer, words) => {
      if (answer === 'approved') return pastor.api('PUT', `/api/versions/${version}/decision`, { json: { verdict: 'approved' } })
      const form = new FormData()
      form.set('text', words)
      form.set('answer', answer)
      return pastor.api('POST', `/api/versions/${version}/notes`, { body: form })
    }
    assert.equal((await say(one.versionId, 'approved')).status, 200)
    assert.equal((await say(two.versionId, 'out', 'Nobody outside the room needs this')).status, 200)
    // Sent without an answer to the third: that's no word on it either way, and the Clips page says as much.
    await pastor.api('POST', `/api/requests/${s.requestId}/all`, { json: { do: 'send' } })
    assert.deepEqual((await sermons())[0].clips.map((c) => [c.name, c.answer]).sort(),
      [['Fear is a liar.mp4', 'fine'], ['Not looked at.mp4', 'skipped'], ['The offering.mp4', 'out']])
    const { clips } = await mac.api('GET', '/api/computer/answers')
    const plain = Object.fromEntries(clips.map((c) => [c.name, [c.item, c.sermon, c.approved, c.changes, c.out, c.why]]))
    assert.deepEqual(plain, {
      'Fear is a liar.mp4': [one.itemId, 'Faith over fear', 1, 0, 0, []],
      'The offering.mp4': [two.itemId, 'Faith over fear', 0, 0, 1, [{ verdict: 'out', text: 'Nobody outside the room needs this' }]]
    })
    assert.ok(!/Dave|example\.org/.test(JSON.stringify(clips)), 'nobody’s name goes with it')
    // Another computer learns from them too; a person can't ask here, and a computer that's let go can't.
    assert.equal((await (await connect('Someone’s laptop')).api('GET', '/api/computer/answers')).clips.length, 2)
    assert.equal((await lead.api('GET', '/api/computer/answers')).status, 401)
    await mac.api('DELETE', '/api/computer')
    assert.equal((await mac.api('GET', '/api/computer/answers')).status, 401)
  } finally {
    await done()
  }
})

test('a computer that goes quiet: the sermon waits for it, then goes to another, and stops after three tries', async () => {
  const { lead, connect, sermons, age, done } = await clipsWorld()
  try {
    const { id } = await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01' } })
    const a = await connect('A')
    const b = await connect('B')
    const next = async (c) => (await c.api('POST', '/api/computer/next', { json: {} })).sermon?.id ?? null
    assert.equal(await next(a), id)
    await a.clip(id, 'Half made.mp4')
    const first = (await sermons())[0].requestId
    assert.equal(await next(b), null, 'someone else has it')
    await age('clip_jobs', 'seen_at', 5)
    assert.equal((await sermons())[0].quiet, true)
    assert.equal(await next(b), null, 'only quiet for a few minutes')
    await age('clip_jobs', 'seen_at', 11)
    assert.equal(await next(b), id)
    assert.equal((await lead.api('GET', `/api/requests/${first}`)).status, 404, 'what was half made is made again')
    assert.equal((await a.api('POST', `/api/computer/sermons/${id}/progress`, { json: {} })).error, 'let-go')
    // Closed and opened again: the same computer picks its own back up at once.
    assert.equal(await next(b), id)
    assert.equal(await next(b), null)
    const [s] = await sermons()
    assert.equal(s.status, 'failed')
    assert.match(s.why, /3 times/)
    // Stopped by someone while it's being made: the computer hears at its next word.
    await lead.api('POST', `/api/clips/${id}/retry`)
    assert.equal(await next(a), id)
    await lead.api('POST', `/api/clips/${id}/stop`)
    assert.equal((await a.api('POST', `/api/computer/sermons/${id}/progress`, { json: {} })).status, 410)
    assert.equal((await sermons())[0].status, 'stopped')
  } finally {
    await done()
  }
})

test('a clip that’s sent has 14 days from then, on the Clips page as well; one that never is has them from when it was made', async () => {
  const { env, lead, connect, sermons, age, done } = await clipsWorld()
  try {
    const mac = await connect()
    const { id } = await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01' } })
    await mac.api('POST', '/api/computer/next', { json: { version: '0.7.9' } })
    for (const [k, name] of ['Fear is a liar.mp4', 'Walk on the water.mp4'].entries()) assert.equal((await mac.clip(id, name, { position: k + 1 })).ok, true)
    await mac.api('POST', `/api/computer/sermons/${id}/done`, { json: {} })
    let [s] = await sermons()
    const [fear, water] = s.clips
    const to = [(await lead.api('GET', '/api/people')).people.find((p) => p.name === 'Pastor Dave').id]
    const sent = await lead.api('POST', `/api/clips/${id}/send`, { json: { items: [fear.id], to } })
    const file = (c) => env.FILES.head(`v/${c.version}/original`)
    // With one still waiting it's that one's days that are counted, even if the other was sent longer ago.
    await age('requests', 'sent_at', 5 * 24 * 60, `id = '${sent.id}'`)
    await age('requests', 'created_at', 24 * 60, `id = '${s.requestId}'`)
    assert.ok(Math.abs(Date.now() - Date.parse((await sermons())[0].goesFrom) - 24 * 3600 * 1000) < 60000)
    // As it is some days on: the sermon added and its clips made 15 days ago, and one of them sent 2 days ago.
    const DAYS = 24 * 60
    const later = async (days) => {
      await age('clip_jobs', 'created_at', 15 * DAYS)
      await age('clip_jobs', 'seen_at', 15 * DAYS)
      await age('items', 'created_at', 15 * DAYS)
      await age('requests', 'created_at', 15 * DAYS, `id = '${s.requestId}'`)
      await age('requests', 'sent_at', days * DAYS, `id = '${sent.id}'`)
      await env.DB.prepare("DELETE FROM settings WHERE key = 'reminded_at'").run()
      await browser(env).api('POST', '/api/daily')
    }
    await later(2)
    ;[s] = await sermons()
    assert.deepEqual(s.clips.map((c) => [c.name, c.review]), [['Fear is a liar.mp4', sent.id]], 'the one that was sent is still here, with its sermon')
    assert.ok(Math.abs(Date.now() - Date.parse(s.goesFrom) - 2 * DAYS * 60000) < 60000, 'and its days count from when it was sent')
    assert.ok(await file(fear))
    assert.equal(await file(water), null, 'the one that never was has gone')
    await later(13)
    assert.equal((await sermons()).length, 1)
    // Fourteen days after it was sent, all of it has gone.
    s.requestId = 'none'
    await later(14.01)
    assert.deepEqual(await sermons(), [])
    assert.equal((await lead.api('GET', `/api/requests/${sent.id}`)).status, 404)
    assert.equal(await file(fear), null)
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM clip_jobs').first()).n, 0, 'the sermon with it')
  } finally {
    await done()
  }
})

test('sermons are cleared up: old rows, uploads nobody finished, and files that weren’t needed', async () => {
  const { env, lead, connect, sermons, age, done } = await clipsWorld()
  try {
    const mac = await connect()
    const up = async (name) => {
      const { id } = await lead.api('POST', '/api/clips', { json: { file: { name, type: 'video/mp4', size: 3 } } })
      const part = await lead.api('PUT', `/api/clips/${id}/part/1`, { body: 'abc' })
      return { id, finish: () => lead.api('POST', `/api/clips/${id}/uploaded`, { json: { parts: [part] } }) }
    }
    const left = await up('Left half way.mp4')
    const failed = await up('Failed.mp4')
    await failed.finish()
    await mac.api('POST', '/api/computer/next', { json: {} })
    await mac.api('POST', `/api/computer/sermons/${failed.id}/failed`, { json: { why: 'No.' } })
    const old = await lead.api('POST', '/api/clips', { json: { link: 'youtu.be/goodVideo01' } })
    await age('clip_jobs', 'seen_at', 25 * 60, `id = '${left.id}'`)
    await age('clip_jobs', 'finished_at', 4 * 24 * 60, `id = '${failed.id}'`)
    await age('clip_jobs', 'created_at', 15 * 24 * 60, `id = '${old.id}'`)
    await tidyClips(env, await database(env), () => env.FILES)
    const rows = await sermons()
    assert.deepEqual(rows.map((s) => [s.id, s.canRetry]), [[failed.id, false]])
    assert.equal(await env.FILES.head(`s/${failed.id}/sermon`), null)
    assert.equal(await env.FILES.head(`s/${old.id}/thumb`), null)
    assert.equal((await lead.api('POST', `/api/clips/${failed.id}/retry`)).error, 'no-file')
  } finally {
    await done()
  }
})
