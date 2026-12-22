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
    assert.deepEqual(list.requests[0].mine, { approved: 0, changes: 0, out: 0, waiting: 2, finished: false })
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
    assert.deepEqual(list.requests[0].mine, { approved: 1, changes: 0, out: 0, waiting: 1, finished: false })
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

test('a Sunday of 300 photos: checked to approve, all at once or one by one, the unchecked not approved, every request inside D1’s 50 queries', async () => {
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
    assert.deepEqual(await mineNow(), { approved: 300, changes: 0, out: 0, waiting: 0, finished: false }, 'checking all is not finishing')
    assert.equal((await counted(dave, 'POST', `/api/requests/${r.id}/all`, { json: { do: 'uncheck' } })).changed, 300)
    assert.deepEqual(await mineNow(), { approved: 0, changes: 0, out: 0, waiting: 300, finished: false })

    // Check all again, uncheck two, and ask for a change on a third.
    await counted(dave, 'POST', `/api/requests/${r.id}/all`, { json: { do: 'check' } })
    await counted(dave, 'PUT', `/api/versions/${a}/decision`, { json: { verdict: null } })
    await counted(dave, 'PUT', `/api/versions/${b}/decision`, { json: { verdict: null } })
    await counted(dave, 'PUT', `/api/versions/${c}/decision`, { json: { verdict: 'changes' } })
    const form = new FormData()
    form.set('text', 'Brighten this one, it’s dark on the left')
    await counted(dave, 'POST', `/api/versions/${c}/notes`, { body: form })
    assert.deepEqual(await mineNow(), { approved: 297, changes: 1, out: 0, waiting: 2, finished: false })
    // Unchecking all keeps the change asked for.
    await counted(dave, 'POST', `/api/requests/${r.id}/all`, { json: { do: 'uncheck' } })
    assert.deepEqual(await mineNow(), { approved: 0, changes: 1, out: 0, waiting: 299, finished: false })
    await counted(dave, 'POST', `/api/requests/${r.id}/all`, { json: { do: 'check' } })
    await dave.api('PUT', `/api/versions/${a}/decision`, { json: { verdict: null } })
    await dave.api('PUT', `/api/versions/${b}/decision`, { json: { verdict: null } })

    // Nobody has been told Dave finished: he hasn't sent his answers.
    assert.equal(outbox.filter((m) => /finished looking/.test(m.body)).length, 0)

    // Sending: what's still unchecked is not approved, and the sender hears.
    outbox.length = 0
    const sentAnswers = await counted(dave, 'POST', `/api/requests/${r.id}/all`, { json: { do: 'send' } })
    assert.equal(sentAnswers.changed, 2)
    assert.equal(sentAnswers.finished, true)
    assert.deepEqual(await mineNow(), { approved: 297, changes: 1, out: 2, waiting: 0, finished: true })
    assert.match(outbox[0].body, /Pastor Dave Collins finished looking at “Sunday, December 7”: 297 approved, 2 not approved, 1 needs changes/)
    // Sending again changes nothing.
    assert.equal((await dave.api('POST', `/api/requests/${r.id}/all`, { json: { do: 'send' } })).changed, 0)
    assert.equal((await dave.api('POST', `/api/requests/${r.id}/all`, { json: { do: 'tidy' } })).status, 400)

    const summary = (await counted(lead, 'GET', '/api/requests')).requests[0]
    assert.equal(summary.status, 'changes')
    assert.equal(summary.thumbs.length, 0)
    assert.deepEqual(summary.reviewers.map((p) => [p.name, p.approved, p.changes, p.out, p.waiting]),
      [['Pastor Dave Collins', 297, 1, 2, 0], ['Pastor Ruth Okafor', 0, 0, 0, 300]])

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
    const r2 = await lead.api('POST', '/api/requests', { json: { title: 'Sunday' } })
    const up2 = await lead.api('POST', `/api/requests/${r2.id}/uploads`, { json: { name: 'DSC1.NEF', type: 'application/octet-stream', size: 2, kind: 'photo' } })
    const part2 = await lead.api('PUT', `/api/uploads/${up2.id}/part/1`, { body: new Uint8Array([1, 2]), headers: { 'Content-Type': 'application/octet-stream' } })
    await lead.api('POST', `/api/uploads/${up2.id}/done`, { json: { parts: [part2] } })
    assert.equal((await lead.api('POST', `/api/requests/${r2.id}/send`, { json: {} })).error, 'still-processing')
    assert.equal((await lead.api('POST', `/api/requests/${r2.id}/send`, { json: { anyway: true } })).ok, true)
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
    assert.deepEqual(await mineNow(), { approved: 1, changes: 0, out: 0, waiting: 1, finished: false })
    assert.equal(await statusNow(), 'waiting')
    assert.equal((await dave.api('POST', `/api/requests/${r.id}/all`, { json: { do: 'send' } })).finished, true)
    assert.deepEqual(await mineNow(), { approved: 1, changes: 0, out: 1, waiting: 0, finished: true })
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
