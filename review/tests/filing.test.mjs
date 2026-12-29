// Saving approved photos to Google Drive (server/filing.js), against a pretend Google: connecting an account, what goes
// in the folder and what doesn't, big files, bad connections, a full Drive, and access taken away.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { d1, r2 } from '../scripts/local.mjs'
import { handle } from '../server/app.js'
import { fakeGoogle } from './fake-google.mjs'

const ORIGIN = 'https://tlcmedia.cutalong.io'

function browser(env) {
  let jar = ''
  const call = async (method, path, json, body) => {
    const headers = new Headers(jar ? { Cookie: jar } : {})
    if (method !== 'GET') headers.set('Origin', ORIGIN)
    if (json !== undefined) headers.set('Content-Type', 'application/json')
    const response = await handle(new Request(new URL(path, ORIGIN), { method, headers, body: json !== undefined ? JSON.stringify(json) : body }), env, {})
    const set = response.headers.get('Set-Cookie')
    if (set) jar = set.split(';')[0]
    return response
  }
  return { call, api: async (...a) => { const r = await call(...a); return { status: r.status, ...(await r.json()) } } }
}

// A media team, two pastors, and Google ready to be asked.
async function church({ connect = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tlc-filing-'))
  const google = await fakeGoogle()
  const env = { DB: d1(':memory:'), FILES: r2(dir), SETUP_CODE: 'grace', ...google.env }
  const team = browser(env)
  await team.api('POST', '/api/setup', { code: 'grace', name: 'Sam Rivera', email: 'sam@example.org' })
  const pastor = async (name) => {
    const { person } = await team.api('POST', '/api/people', { name, email: `${name.split(' ')[1].toLowerCase()}@example.org` })
    const b = browser(env)
    await b.call('GET', new URL((await team.api('POST', `/api/people/${person.id}/link`, {})).url).pathname)
    return Object.assign(b, { id: person.id })
  }
  const dave = await pastor('Pastor Dave')
  const ruth = await pastor('Pastor Ruth')
  const add = async (rid, name, bytes = randomBytes(5000), itemId) => {
    const u = await team.api('POST', `/api/requests/${rid}/uploads`, { name, size: bytes.length, kind: 'photo', type: 'image/jpeg', itemId })
    const parts = []
    for (let n = 1; n <= u.parts; n++) parts.push(await team.api('PUT', `/api/uploads/${u.id}/part/${n}`, undefined, bytes.subarray((n - 1) * u.partSize, n * u.partSize)))
    const done = await team.api('POST', `/api/uploads/${u.id}/done`, { parts })
    return { ...done, bytes }
  }
  const review = async (title, names, { send = true } = {}) => {
    const { id } = await team.api('POST', '/api/requests', { title })
    const photos = []
    for (const n of names) photos.push(await add(id, n))
    if (send) await team.api('POST', `/api/requests/${id}/send`, {})
    return { id, photos }
  }
  const say = (who, photo, verdict) => who.api('PUT', `/api/versions/${photo.versionId}/decision`, { verdict })
  const finish = (who, id) => who.api('POST', `/api/requests/${id}/all`, { do: 'send' })
  const checkAll = async (id) => {
    for (const who of [dave, ruth]) {
      await who.api('POST', `/api/requests/${id}/all`, { do: 'check' })
      await finish(who, id)
    }
  }
  const link = async () => {
    const { url } = await team.api('POST', '/api/filing/connect', {})
    return (await team.call('GET', google.allow(url))).headers.get('Location')
  }
  if (connect) assert.equal(await link(), '/folders?drive=on')
  return { env, google, team, dave, ruth, add, review, say, finish, checkAll, link, done: () => { google.close(); rmSync(dir, { recursive: true, force: true }) } }
}
// Passes until there's nothing more to do, as an open page asks for them.
const until = async (who, most = 60) => {
  for (let n = 0; n < most; n++) if (!(await who.api('POST', '/api/filing/more')).more) return n
  throw new Error('never finished')
}

test('without its Google keys the page says it isn’t set up, and nothing is asked of Google', async () => {
  const c = await church({ connect: false })
  try {
    delete c.env.GOOGLE_CLIENT_ID
    assert.deepEqual((await c.team.api('GET', '/api/me')).filing, { ready: false, on: false })
    assert.equal((await c.team.api('POST', '/api/filing/connect', {})).error, 'no-google')
    const r = await c.review('Sunday', ['a.jpg'])
    await c.checkAll(r.id)
    assert.equal(c.google.calls.all, 0)
  } finally {
    c.done()
  }
})

test('connecting: only the media team, only once per try, and only what the page made itself', async () => {
  const c = await church({ connect: false })
  try {
    assert.equal((await c.dave.api('POST', '/api/filing/connect', {})).status, 403)
    assert.equal((await c.dave.api('DELETE', '/api/filing')).status, 403)
    const { url } = await c.team.api('POST', '/api/filing/connect', {})
    const asked = new URL(url)
    assert.equal(asked.origin, 'https://accounts.google.com')
    assert.equal(asked.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file')
    assert.equal(asked.searchParams.get('redirect_uri'), `${ORIGIN}/api/filing/back`)
    const back = c.google.allow(url)
    const goes = async (who, link) => (await who.call('GET', link)).headers.get('Location')
    // Someone else's answer, a made-up one, or the same one twice isn't taken.
    assert.equal(await goes(c.dave, back), '/')
    assert.equal(await goes(browser(c.env), back), '/')
    assert.equal(await goes(c.team, back.replace(/state=[^&]+/, 'state=made-up')), '/folders?drive=expired')
    assert.equal(await goes(c.team, back), '/folders?drive=expired', 'a wrong try uses it up')
    assert.equal(await goes(c.team, `${ORIGIN}/api/filing/back?error=access_denied`), '/folders?drive=declined')
    c.google.trouble.scope = 'https://www.googleapis.com/auth/userinfo.email'
    assert.equal(await c.link(), '/folders?drive=unticked')
    assert.equal((await c.team.api('GET', '/api/me')).filing.on, false)
    c.google.trouble.scope = 'https://www.googleapis.com/auth/drive.file'
    assert.equal(await c.link(), '/folders?drive=on')
    const me = await c.team.api('GET', '/api/me')
    assert.equal(me.filing.on, true)
    assert.equal(me.filing.email, 'media@example.org')
    assert.match(me.filing.url, /^https:\/\/drive\.google\.com\/drive\/folders\/\w+$/)
    // The key itself never leaves the server, and a pastor isn't told whose Drive it is.
    for (const key of c.google.keys) assert.ok(!JSON.stringify(me).includes(key))
    assert.equal((await c.dave.api('GET', '/api/me')).filing, null)
    assert.deepEqual(c.google.tree(), {})
  } finally {
    c.done()
  }
})

test('what everyone approved is filed once the last one sends, and nothing else', async () => {
  const c = await church()
  try {
    const r = await c.review('Sunday, December 20', ['1.jpg', '2.jpg', '3.jpg', '4.jpg'])
    const [one, two, three, four] = r.photos
    for (const p of [one, two, three]) await c.say(c.dave, p, 'approved')
    await c.finish(c.dave, r.id)
    assert.deepEqual(c.google.tree(), {}, 'Ruth hasn’t answered')
    await c.say(c.ruth, one, 'approved')
    await c.say(c.ruth, two, 'approved')
    await c.say(c.ruth, three, 'changes')
    assert.deepEqual(c.google.tree(), {}, 'she’s still looking')
    await c.finish(c.ruth, r.id)
    assert.deepEqual(c.google.tree(), { 'Sunday, December 20 approved': ['1.jpg', '2.jpg'] })
    const root = c.google.inside('root').find((f) => f.owned)
    const filed = c.google.inside(c.google.inside(root.id)[0].id)
    assert.ok(filed.find((f) => f.name === '1.jpg').bytes.equals(one.bytes), 'the original, byte for byte')
    assert.equal(filed[0].mimeType, 'image/jpeg')
    const { filing } = await c.team.api('GET', `/api/requests/${r.id}`)
    assert.deepEqual({ total: filing.total, saved: filing.saved, failed: filing.failed }, { total: 2, saved: 2, failed: 0 })
    assert.equal((await c.dave.api('GET', `/api/requests/${r.id}`)).filing, null)
    // Asked again, nothing goes twice.
    const before = c.google.calls.started
    await until(c.team)
    assert.equal(c.google.calls.started, before)
    void four
  } finally {
    c.done()
  }
})

test('a photo someone turns down later comes out of the folder; a fixed one goes in, in the old one’s place', async () => {
  const c = await church()
  try {
    const r = await c.review('Baptism', ['a.jpg', 'b.jpg'])
    await c.checkAll(r.id)
    assert.deepEqual(c.google.tree(), { 'Baptism approved': ['a.jpg', 'b.jpg'] })
    await c.say(c.ruth, r.photos[0], 'out')
    assert.deepEqual(c.google.tree(), { 'Baptism approved': ['b.jpg'] })
    assert.equal([...c.google.files.values()].filter((f) => f.trashed).length, 1, 'in the trash, not gone')
    // Changed her mind back.
    await c.say(c.ruth, r.photos[0], 'approved')
    assert.deepEqual(c.google.tree(), { 'Baptism approved': ['a.jpg', 'b.jpg'] })
    const fixed = await c.add(r.id, 'b.jpg', randomBytes(7000), r.photos[1].itemId)
    assert.deepEqual(c.google.tree(), { 'Baptism approved': ['a.jpg', 'b.jpg'] })
    await c.checkAll(r.id)
    await until(c.team)
    assert.deepEqual(c.google.tree(), { 'Baptism approved': ['a.jpg', 'b.jpg'] })
    const [folder] = c.google.inside(c.google.inside('root').find((f) => f.owned).id)
    assert.ok(c.google.inside(folder.id).find((f) => f.name === 'b.jpg').bytes.equals(fixed.bytes), 'the new version')
    // Taking a photo out of the review, or deleting the review, leaves Drive alone.
    await c.team.api('DELETE', `/api/items/${r.photos[0].itemId}`)
    await c.team.api('DELETE', `/api/requests/${r.id}`)
    await until(c.team)
    assert.deepEqual(c.google.tree(), { 'Baptism approved': ['a.jpg', 'b.jpg'] })
  } finally {
    c.done()
  }
})

test('a Sunday goes over in passes, each within what one request may ask, and none twice', async () => {
  const c = await church()
  try {
    const names = Array.from({ length: 70 }, (_, k) => `IMG_${4100 + k}.jpg`)
    const r = await c.review('Sunday', names)
    await c.dave.api('POST', `/api/requests/${r.id}/all`, { do: 'check' })
    await c.finish(c.dave, r.id)
    await c.ruth.api('POST', `/api/requests/${r.id}/all`, { do: 'check' })
    let asked = c.google.calls.all
    let queries = c.env.DB.queries
    await c.finish(c.ruth, r.id)
    assert.ok(c.google.calls.all - asked <= 40, `${c.google.calls.all - asked} questions to Google in one request`)
    assert.ok(c.env.DB.queries - queries <= 50, `${c.env.DB.queries - queries} database queries in one request`)
    assert.equal((await c.dave.api('GET', '/api/me')).filingLeft, true)
    // Two pages open at once, both helping.
    for (let n = 0; n < 40; n++) {
      asked = c.google.calls.all
      queries = c.env.DB.queries
      const [x, y] = await Promise.all([c.team.api('POST', '/api/filing/more'), c.dave.api('POST', '/api/filing/more')])
      assert.ok(c.google.calls.all - asked <= 80 && c.env.DB.queries - queries <= 100)
      assert.deepEqual(Object.keys(y).sort(), ['did', 'more', 'ok', 'status'], 'a pastor hears only whether there’s more')
      if (!x.more && !y.more) break
    }
    assert.deepEqual(c.google.tree(), { 'Sunday approved': names })
    assert.equal(c.google.calls.started, 70)
    assert.equal((await c.dave.api('GET', '/api/me')).filingLeft, false)
  } finally {
    c.done()
  }
})

test('big files go in pieces, and carry on after a bad moment without starting again or doubling', async () => {
  const c = await church()
  try {
    const { id } = await c.team.api('POST', '/api/requests', { title: 'Sermon' })
    const big = await c.add(id, 'sermon.mov', randomBytes(40 * 1024 * 1024 + 123))
    const same = await c.add(id, 'sermon.mov')
    await c.team.api('POST', `/api/requests/${id}/send`, {})
    c.google.trouble.loseLast = 1
    await c.checkAll(id)
    await until(c.team)
    const [folder] = c.google.inside(c.google.inside('root').find((f) => f.owned).id)
    const filed = c.google.inside(folder.id)
    assert.deepEqual(filed.map((f) => f.name).sort(), ['sermon (2).mov', 'sermon.mov'], 'two with one name are told apart')
    assert.ok(filed.find((f) => f.name === 'sermon.mov').bytes.equals(big.bytes))
    assert.ok(filed.find((f) => f.name === 'sermon (2).mov').bytes.equals(same.bytes))
    assert.equal(c.google.calls.started, 2, 'neither was started twice')
    // Google too busy to answer: it's kept for later, not given up on.
    const r = await c.review('Evening', ['x.jpg'])
    c.google.trouble.busy = 3
    await c.checkAll(r.id)
    await until(c.team)
    assert.deepEqual(c.google.tree()['Evening approved'], ['x.jpg'])
  } finally {
    c.done()
  }
})

test('a full Drive and access taken away are said, wait, and carry on once put right', async () => {
  const c = await church()
  try {
    c.google.trouble.full = true
    const r = await c.review('Sunday', ['1.jpg', '2.jpg'])
    await c.checkAll(r.id)
    let me = await c.team.api('GET', '/api/me')
    assert.equal(me.filing.full, true)
    assert.equal((await c.team.api('POST', '/api/filing/more')).more, false, 'an open page doesn’t keep asking')
    c.google.trouble.full = false
    await until(c.team)
    assert.deepEqual(c.google.tree(), { 'Sunday approved': ['1.jpg', '2.jpg'] })
    assert.equal((await c.team.api('GET', '/api/me')).filing.full, false)

    c.google.keys.clear()
    c.google.forget()
    const next = await c.review('Wednesday', ['3.jpg'])
    await c.checkAll(next.id)
    me = await c.team.api('GET', '/api/me')
    assert.equal(me.filing.broken, true)
    assert.equal(me.filing.on, false)
    assert.equal(await c.link(), '/folders?drive=on')
    await until(c.team)
    assert.deepEqual(c.google.tree(), { 'Sunday approved': ['1.jpg', '2.jpg'], 'Wednesday approved': ['3.jpg'] }, 'in the same folder as before')
  } finally {
    c.done()
  }
})

test('reviews finished before Drive was connected stay out until they’re asked for', async () => {
  const c = await church({ connect: false })
  try {
    const old = await c.review('Last week', ['old.jpg'])
    await c.checkAll(old.id)
    await new Promise((resolve) => setTimeout(resolve, 5))
    await c.link()
    await until(c.team)
    assert.deepEqual(c.google.tree(), {})
    const { filing } = await c.team.api('POST', `/api/requests/${old.id}/filing`, { include: true })
    assert.equal(filing.saved, 1)
    assert.deepEqual(c.google.tree(), { 'Last week approved': ['old.jpg'] })
    // The folder moved, renamed: still found. Deleted: made again, whole, when there's more to put in it.
    const root = c.google.inside('root').find((f) => f.owned)
    c.google.files.get(root.id).parents = ['theirs']
    const next = await c.review('This week', ['new.jpg'])
    await c.checkAll(next.id)
    assert.deepEqual(c.google.inside(root.id).map((f) => f.name).sort(), ['Last week approved', 'This week approved'])
    c.google.files.get(c.google.inside(root.id).find((f) => f.name === 'This week approved').id).trashed = true
    await c.add(next.id, 'late.jpg')
    await c.checkAll(next.id)
    await until(c.team)
    const again = c.google.inside(root.id).find((f) => f.name === 'This week approved')
    assert.deepEqual(c.google.inside(again.id).map((f) => f.name).sort(), ['late.jpg', 'new.jpg'])
    // Disconnecting tells Google to forget the key and leaves every file where it is.
    await c.team.api('DELETE', '/api/filing')
    assert.equal(c.google.keys.size, 0)
    assert.equal((await c.team.api('GET', '/api/me')).filing.on, false)
    assert.equal(c.google.inside(again.id).length, 2)
  } finally {
    c.done()
  }
})
