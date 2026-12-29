// Clips from a sermon: the media team adds one here (a YouTube or Google Drive link, or the file itself), Cutalong
// makes the clips, the whole sermon cut down to its message, or both, and they wait on the Clips page in a review nobody
// has been sent. The team sends the ones it picks, or the full sermon, each time as a review of their own.
//
// Until it's sent, a clip can be changed by asking ("start later", "smaller words"): Cutalong still has the edit behind it,
// its AI editor makes the change, and the clip comes back as a new version, which can be undone.
//
// Nothing is edited here. The Clips page opens Cutalong with a link holding a one-time code, which Cutalong swaps for
// a key of its own; nobody types or pastes anything. Only the key's hash is kept, and all it opens is what's below:
// ask for a sermon or a change, ask Claude about it (with the key in this page's Settings, which stays here), say how it's going,
// put clips in that sermon's own review, and hear what was said about the clips Cutalong made, so it picks better next
// time. It can't read anything else in the reviews, or who said what.

import config from '../review.config.mjs'
import { pushTo } from './push.js'
import { claudeKeyInfo, withClaudeKey } from './keys.js'
import { json, fail, now, id, secret, sha256, text, number, CURRENT } from './util.js'

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const CODE_MINUTES = 15
// How often Cutalong asks for something to do, and how long after its last word it still counts as on.
const ASK_SECONDS = 30
// With somebody on the Clips page it asks for changes more often than that, so one starts almost as soon as it's asked for.
const SOON_SECONDS = 5
const LOOKING_MS = 90 * 1000
const ON_MS = 3 * MINUTE
// A sermon being clipped that nothing has been heard about for this long goes back in the line (the computer was
// shut, say), three times at most.
const LOST_MS = 10 * MINUTE
const MOST_TRIES = 3
// A sermon's own file is erased once its clips are made; one that didn't work out keeps its file this long to try again.
const KEEP_FILE_DAYS = 3
const PART = 8 * 1024 * 1024
const MAX_PART = 12 * 1024 * 1024
const MAX_PICTURE = 4 * 1024 * 1024
// A long service's words are a few hundred KB; nothing Cutalong asks Claude is near this.
const MAX_QUESTION = 4 * 1024 * 1024
// The newest clips Cutalong hears back about at once.
const MOST_ANSWERS = 150
const STAGES = ['getting', 'listening', 'finding', 'making', 'sending', 'whole']
// What can be made of a sermon, and the first Cutalong that makes more than its clips.
const MAKES = ['clips', 'full', 'both']
const MAKES_WHOLE = [0, 7, 7]
const makesWhole = (version) => {
  const v = /^(\d+)\.(\d+)\.(\d+)/.exec(version || '')?.slice(1).map(Number)
  const k = v ? MAKES_WHOLE.findIndex((n, i) => v[i] !== n) : 0
  return Boolean(v) && (k < 0 || v[k] > MAKES_WHOLE[k])
}
// The whole sermon goes ahead of its clips in their review, in the one place nothing else is put.
const WHOLE_PLACE = 0

const file = (jid) => `s/${jid}/sermon`
const still = (jid) => `s/${jid}/thumb`
const since = (ms) => new Date(Date.now() - ms).toISOString()

// ---------- What can be added ----------

// A YouTube video or a Google Drive file, as the one address it's kept and opened by. Nothing else is ever handed to a
// computer to fetch.
export function sermonLink(given) {
  let u
  try {
    const s = String(given || '').trim()
    u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
  } catch {
    return null
  }
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '')
  let m
  if (host === 'youtu.be') m = /^\/([\w-]{11})(?:\/|$)/.exec(u.pathname)
  else if (host === 'youtube.com') m = /^\/(?:live|shorts|embed)\/([\w-]{11})(?:\/|$)/.exec(u.pathname) || (u.pathname === '/watch' && /^([\w-]{11})$/.exec(u.searchParams.get('v') || ''))
  if (m) return { from: 'youtube', id: m[1], url: `https://www.youtube.com/watch?v=${m[1]}` }
  if (host === 'drive.google.com') {
    m = /^\/file\/(?:u\/\d+\/)?d\/([\w-]{10,})/.exec(u.pathname) || (/^\/(open|uc)$/.test(u.pathname) && /^([\w-]{10,})$/.exec(u.searchParams.get('id') || ''))
    if (m) return { from: 'drive', id: m[1], url: `https://drive.google.com/file/d/${m[1]}/view` }
    if (/\/folders\//.test(u.pathname)) return { from: 'folder' }
  }
  return null
}

// The same for a video in Drive that anyone with its link can open: its page is named after it, and Drive has a picture of
// it. One that isn't shared that way, or that Drive won't show just now, is left for Cutalong to open.
async function aboutDrive(env, link) {
  const base = env.DRIVE || 'https://drive.google.com'
  const get = (address) => fetch(address, { signal: AbortSignal.timeout(4000) })
  const name = async () => {
    const page = await get(`${base}/file/d/${link.id}/view`)
    const said = page.ok ? /<title>([^<]{1,300}) - Google Drive<\/title>/.exec(await page.text())?.[1] : ''
    return (said || '').replace(/&(?:amp|lt|gt|quot|#39);/g, (c) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': '’' })[c])
  }
  const picture = async () => {
    const p = await get(`${base}/thumbnail?id=${link.id}&sz=w1280`)
    const bytes = p.ok && p.headers.get('Content-Type') === 'image/jpeg' ? await p.arrayBuffer() : null
    return bytes?.byteLength && bytes.byteLength <= MAX_PICTURE ? bytes : null
  }
  const [title, thumb] = await Promise.all([name().catch(() => ''), picture().catch(() => null)])
  return { title: text(title, 120), thumb }
}

// A YouTube video's own name and picture, which YouTube gives to anyone. Not worth waiting long for: without them the
// row says "YouTube video" until Cutalong has opened it.
async function aboutYouTube(env, link) {
  const base = env.YOUTUBE || 'https://www.youtube.com'
  const get = (address) => fetch(address, { signal: AbortSignal.timeout(4000) })
  try {
    const about = await get(`${base}/oembed?format=json&url=${encodeURIComponent(link.url)}`)
    // 400 and 404 are for an address that isn't a video. (401 is only a video that can't be shown on other sites, and
    // whether a private one can be opened is for Cutalong to find out.)
    if ([400, 404].includes(about.status)) return { gone: true }
    if (!about.ok) return {}
    const { title, thumbnail_url: picture } = await about.json()
    let thumb = null
    if (/^https:\/\/i\.ytimg\.com\//.test(picture || '') || (env.YOUTUBE && String(picture).startsWith(env.YOUTUBE))) {
      const p = await get(picture)
      if (p.ok && p.headers.get('Content-Type') === 'image/jpeg') thumb = await p.arrayBuffer()
    }
    return { title: text(title, 120), thumb: thumb && thumb.byteLength <= MAX_PICTURE ? thumb : null }
  } catch {
    return {}
  }
}

// ---------- Which computer is asking ----------

export async function computerIn(request, db) {
  // Where Claude's own library puts a key, for the one route that stands in for Anthropic.
  const token = /^(?:Bearer )?([\w-]{43})$/.exec(request.headers.get('Authorization') || request.headers.get('x-api-key') || '')?.[1]
  if (!token) return null
  // Only for as long as whoever connected it is on the media team.
  const c = await db.first(
    `SELECT c.id, c.name FROM computers c JOIN people p ON p.id = c.added_by AND p.role = 'team' AND p.removed_at IS NULL WHERE c.hash = ? AND c.removed_at IS NULL`,
    await sha256(token)
  )
  return c && { id: `computer:${c.id}`, role: 'computer', name: c.name, computer: c.id }
}

async function forgetComputer(db, cid) {
  await db.batch([
    ['UPDATE computers SET removed_at = ? WHERE id = ?', now(), cid],
    // What it was in the middle of goes back in the line for another.
    ["UPDATE clip_jobs SET status = 'waiting', computer_id = NULL, stage = NULL, percent = 0 WHERE computer_id = ? AND status = 'working'", cid],
    // The edits went with it.
    ['DELETE FROM clip_edits WHERE computer_id = ?', cid],
    ["UPDATE clip_asks SET status = 'failed', reply = 'That computer isn’t connected any more.', finished_at = ? WHERE computer_id = ? AND status IN ('waiting', 'working')", now(), cid]
  ])
}

const COMPUTERS = `SELECT c.id, c.name, c.seen_at, c.version FROM computers c JOIN people p ON p.id = c.added_by AND p.role = 'team' AND p.removed_at IS NULL
  WHERE c.removed_at IS NULL ORDER BY c.created_at`
const shapeComputer = (c) => ({ id: c.id, name: c.name, on: c.seen_at > since(ON_MS), whole: makesWhole(c.version) })
export const computersNow = async (db) => (await db.all(COMPUTERS)).map(shapeComputer)

const BUSY = "a.status IN ('waiting', 'working')"
// Whether a review is one Cutalong is in the middle of filling, or changing something in.
export const clipsComing = async (db, rid) => Boolean(await db.first(
  `SELECT id FROM clip_jobs WHERE request_id = ? AND status = 'working' AND seen_at > ? UNION SELECT a.id FROM clip_asks a JOIN items i ON i.id = a.item_id WHERE i.request_id = ? AND ${BUSY} LIMIT 1`,
  rid, since(LOST_MS), rid
))

// A computer only puts files in the review of the sermon it's on, or a new version of the clip it's changing, and never in one the pastors already have: nobody on
// the team would have looked at what it added.
const notSent = (r) => (r.sent_at ? fail(409, 'sent', 'Its review was sent before all the clips were in.') : r)
export async function stillFilling(db, u, me) {
  const r = u.item_id
    ? await db.first(`SELECT r.sent_at FROM clip_asks a JOIN items i ON i.id = a.item_id JOIN requests r ON r.id = i.request_id WHERE a.item_id = ? AND a.computer_id = ? AND a.status = 'working'`, u.item_id, me.computer)
    : await db.first(`SELECT r.sent_at FROM clip_jobs j JOIN requests r ON r.id = j.request_id WHERE j.request_id = ? AND j.computer_id = ? AND j.status = 'working'`, u.request_id, me.computer)
  notSent(r || fail(410, 'let-go', u.item_id ? 'That change was stopped.' : 'That sermon was stopped.'))
}

// ---------- Clearing up ----------

async function dropFile(env, db, files, j) {
  if (j.upload_id) await files(env).resumeMultipartUpload(file(j.id), j.upload_id).abort().catch(() => {})
  await files(env).delete(file(j.id))
  await db.run('UPDATE clip_jobs SET upload_id = NULL, file_ready = 0 WHERE id = ?', j.id)
}

async function removeJob(env, db, files, j) {
  if (j.upload_id) await files(env).resumeMultipartUpload(file(j.id), j.upload_id).abort().catch(() => {})
  await files(env).delete([file(j.id), still(j.id)])
  await db.run('DELETE FROM clip_jobs WHERE id = ?', j.id)
}

// Run with the page's other tidying: rows as old as a review gets, uploads nobody finished, and the files of sermons
// that didn't work out. A few at a time, to stay within what one request may do. A sermon stays for as long as any of its
// clips do: one that's sent has config.keepDays from then, however long ago its sermon was added.
export async function tidyClips(env, db, files) {
  const old = await db.all(
    `SELECT j.id, j.upload_id FROM clip_jobs j WHERE (j.created_at < ? AND COALESCE(j.seen_at, j.created_at) < ?
        AND NOT EXISTS (SELECT 1 FROM requests r JOIN items i ON i.request_id = r.id WHERE r.id = j.request_id OR r.sermon_id = j.id))
      OR (j.status = 'uploading' AND j.seen_at < ?) LIMIT 3`,
    since((config.keepDays || 30) * DAY), since(DAY), since(DAY)
  )
  for (const j of old) await removeJob(env, db, files, j)
  const spent = await db.all(
    "SELECT id, upload_id FROM clip_jobs WHERE file_ready = 1 AND status IN ('failed', 'stopped') AND finished_at < ? LIMIT 3", since(KEEP_FILE_DAYS * DAY)
  )
  for (const j of spent) await dropFile(env, db, files, j)
  await db.run('DELETE FROM computer_codes WHERE expires_at < ?', now())
}

// ---------- The routes ----------

export function clipRoutes(route, { body, bytes, files, serve, guessesLeft, wrongGuess, background, removeRequest, removeItem, removeVersions, startUpload, sendOut }) {
  const find = async (db, jid) => (await db.first('SELECT * FROM clip_jobs WHERE id = ?', jid)) || fail(404, 'no-sermon', 'That sermon isn’t here any more.')

  // Every review with something from this sermon in it: the one its clips wait in, and the ones they've been sent in.
  const OF_SERMON = '(r.id = j.request_id OR r.sermon_id = j.id)'

  // What everyone asked has said about one, as the review's own page has it.
  const answer = (said, asked) => said.includes('out') ? 'out' : said.includes('changes') ? 'changes' : said.includes('skipped') ? 'skipped'
    : asked && said.length >= asked ? 'fine' : said.length ? 'some' : 'waiting'
  // What was last asked about one, and whether what it made is the version there now, so it can be undone.
  const shapeAsk = (a, current) => ({
    id: a.id, text: a.text, status: a.status, percent: a.percent, reply: a.reply, undo: Boolean(a.made_version_id) && a.made_version_id === current,
    quiet: a.status === 'working' && a.seen_at < since(ON_MS)
  })
  // One Cutalong can change: nobody's been sent it, and a connected computer has the edit behind it.
  const CHANGEABLE = `r.sent_at IS NULL AND EXISTS (SELECT 1 FROM clip_edits e JOIN computers c ON c.id = e.computer_id AND c.removed_at IS NULL WHERE e.version_id = v.id)`

  const shapeClip = (c, length) => ({
    id: c.id, version: c.version, name: c.name, duration: c.duration, whole: c.position === WHOLE_PLACE, from: c.sent_at || c.review_at,
    // How far into the sermon it starts, 0 to 1, from a Cutalong that says.
    at: c.from_sec !== null && length ? Math.min(1, Math.max(0, c.from_sec / length)) : null,
    review: c.sent_at ? c.review : null, answer: c.sent_at ? answer(c.said ? c.said.split(',') : [], c.asked) : null,
    canAsk: Boolean(c.can_ask), ask: c.sent_at || !c.ask ? null : shapeAsk(JSON.parse(c.ask), c.version)
  })
  // One made again after it was sent (Cutalong was closed part way) is only here once.
  const once = (clips) => {
    const sent = new Set(clips.filter((c) => c.sent_at).map((c) => c.position))
    return clips.filter((c) => c.sent_at || !sent.has(c.position))
  }

  const shape = (j, clips) => ({
    id: j.id, title: j.title, from: j.from_where, link: j.link, ask: j.ask, make: j.make, status: j.status, stage: j.stage, n: j.n, of: j.of_n, percent: j.percent,
    // Said once here, whichever page asks: a sermon nothing has been heard about for a while.
    quiet: ['working', 'uploading'].includes(j.status) && j.seen_at < since(ON_MS), why: j.why, clips,
    requestId: j.review_id || null, sent: clips.length > 0 && clips.every((c) => c.review), canRetry: Boolean(j.link || j.file_ready), hasThumb: Boolean(j.has_thumb), by: j.by_name || null,
    // What its days until it deletes itself count from: when the ones still waiting were made, or, once they've all been sent, when the first were.
    goesFrom: (clips.some((c) => !c.review) ? clips.filter((c) => !c.review) : clips).map((c) => c.from).sort()[0] || null,
    createdAt: j.created_at, finishedAt: j.finished_at
  })

  // Somebody's on the Clips page, noted now and then for the computers to hear.
  const looking = (db) => db.run('UPDATE computers SET wanted_at = ? WHERE removed_at IS NULL AND (wanted_at IS NULL OR wanted_at < ?)', now(), since(LOOKING_MS / 2))

  route('GET', '/api/clips', async ({ env, db }) => {
    const [jobs, computers, made] = (await db.batch([
      // One whose clips have all been deleted since has nothing left to show.
      [`SELECT j.*, p.name AS by_name, (SELECT r.id FROM requests r WHERE r.id = j.request_id) AS review_id FROM clip_jobs j
        LEFT JOIN people p ON p.id = j.created_by
        WHERE j.status != 'done' OR EXISTS (SELECT 1 FROM requests r JOIN items i ON i.request_id = r.id WHERE ${OF_SERMON}) ORDER BY j.created_at DESC LIMIT 60`],
      [COMPUTERS],
      [`SELECT j.id AS sermon, r.id AS review, r.sent_at, r.created_at AS review_at, i.id, i.position, i.from_sec, v.id AS version, v.name, v.duration,
          (SELECT GROUP_CONCAT(CASE WHEN d.skipped THEN 'skipped' ELSE d.verdict END) FROM decisions d JOIN reviewers rv ON rv.request_id = r.id AND rv.person_id = d.person_id WHERE d.version_id = v.id) AS said,
          (SELECT COUNT(*) FROM reviewers rv JOIN people p ON p.id = rv.person_id AND p.removed_at IS NULL WHERE rv.request_id = r.id) AS asked,
          ${CHANGEABLE} AS can_ask,
          (SELECT json_object('id', a.id, 'text', a.text, 'status', a.status, 'percent', a.percent, 'reply', a.reply, 'made_version_id', a.made_version_id, 'seen_at', a.seen_at)
            FROM clip_asks a WHERE a.item_id = i.id ORDER BY a.created_at DESC LIMIT 1) AS ask
        FROM clip_jobs j JOIN requests r ON ${OF_SERMON} JOIN items i ON i.request_id = r.id JOIN versions v ON v.item_id = i.id AND ${CURRENT} ORDER BY i.position, i.created_at`]
    ])).map((r) => r.results || [])
    if (made.some((c) => c.can_ask)) await looking(db)
    return json({
      ok: true, claude: (await claudeKeyInfo(env, db)).on,
      sermons: jobs.map((j) => shape(j, once(made.filter((c) => c.sermon === j.id)).map((c) => shapeClip(c, j.length_sec)))),
      computers: computers.map(shapeComputer)
    })
  }, 'team')

  route('POST', '/api/clips', async ({ request, env, db, me }) => {
    if (!(await claudeKeyInfo(env, db)).on) fail(409, 'no-claude', 'Add your Claude key in Settings first.')
    const data = await body(request)
    const jid = id()
    const at = now()
    const ask = text(data.ask, 300)
    const make = MAKES.includes(data.make) ? data.make : 'clips'
    let title = text(data.title, 120)
    if (data.file) {
      const name = text(data.file.name, 200) || 'Sermon'
      const size = number(data.file.size)
      const type = text(data.file.type, 100).toLowerCase()
      if (!size || size < 1) fail(400, 'empty-file', `“${name}” is empty.`)
      if (!type.startsWith('video/')) fail(415, 'not-video', `“${name}” isn’t a video.`)
      if (size > config.maxUploadMB * 1024 * 1024) fail(413, 'too-large', `“${name}” is larger than ${Math.round(config.maxUploadMB / 1000)} GB. Put it in Google Drive and paste its link instead.`)
      const up = await files(env).createMultipartUpload(file(jid), { httpMetadata: { contentType: type } })
      await db.run(
        `INSERT INTO clip_jobs (id, title, from_where, file_name, file_size, upload_id, ask, make, status, created_by, created_at, seen_at)
         VALUES (?, ?, 'file', ?, ?, ?, ?, ?, 'uploading', ?, ?, ?)`,
        jid, title || name.replace(/\.[^.]+$/, ''), name, Math.round(size), up.uploadId, ask, make, me.id, at, at
      )
      return json({ ok: true, id: jid, partSize: PART, parts: Math.ceil(size / PART) })
    }
    const link = sermonLink(data.link)
    if (link?.from === 'folder') fail(400, 'a-folder', 'That’s a whole Drive folder. Open the sermon’s video in Drive and copy the link to that.')
    if (!link) fail(400, 'not-a-link', 'Paste a link to a YouTube video or to a video in Google Drive.')
    const about = await (link.from === 'youtube' ? aboutYouTube : aboutDrive)(env, link)
    if (about.gone) fail(400, 'no-video', 'YouTube won’t open that video. Check the link, and that the video is Public or Unlisted.')
    title ||= about.title || (link.from === 'youtube' ? 'YouTube video' : 'Google Drive video')
    if (about.thumb) await files(env).put(still(jid), about.thumb, { httpMetadata: { contentType: 'image/jpeg' } })
    await db.run(
      `INSERT INTO clip_jobs (id, title, from_where, link, ask, make, status, has_thumb, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`,
      jid, title, link.from, link.url, ask, make, about.thumb ? 1 : 0, me.id, at
    )
    return json({ ok: true, id: jid })
  }, 'team')

  route('PUT', '/api/clips/:id/part/:n', async ({ request, env, db, params }) => {
    const j = await find(db, params.id)
    const n = Number(params.n)
    if (j.status !== 'uploading' || !j.upload_id) fail(404, 'no-upload', 'That upload was stopped. Add the sermon again.')
    if (!Number.isInteger(n) || n < 1 || n > Math.ceil(j.file_size / PART)) fail(400, 'part', 'That part isn’t one this file has.')
    const part = await files(env).resumeMultipartUpload(file(j.id), j.upload_id).uploadPart(n, await bytes(request, MAX_PART))
    // How far it's got, for everyone else looking at the page.
    await db.run('UPDATE clip_jobs SET seen_at = ?, percent = MIN(0.99, percent + ?) WHERE id = ?', now(), 1 / Math.ceil(j.file_size / PART), j.id)
    return json({ ok: true, n: part.partNumber, etag: part.etag })
  }, 'team')

  route('POST', '/api/clips/:id/uploaded', async ({ request, env, db, params }) => {
    const j = await find(db, params.id)
    // Finished already: the browser didn't hear the answer and asked again.
    if (j.file_ready) return json({ ok: true, again: true })
    if (j.status !== 'uploading' || !j.upload_id) fail(404, 'no-upload', 'That upload was stopped. Add the sermon again.')
    const parts = ((await body(request, 1024 * 1024)).parts || [])
      .map((p) => ({ partNumber: Number(p.n), etag: String(p.etag || '') })).filter((p) => Number.isInteger(p.partNumber) && p.etag)
      .sort((a, b) => a.partNumber - b.partNumber)
    if (parts.length !== Math.ceil(j.file_size / PART)) fail(400, 'parts', 'Some of the file didn’t arrive. Add the sermon again.')
    const object = await files(env).resumeMultipartUpload(file(j.id), j.upload_id).complete(parts)
    if (object.size !== j.file_size) {
      await removeJob(env, db, files, { id: j.id })
      fail(400, 'size', 'The file arrived a different size than it left. Add the sermon again.')
    }
    await db.run("UPDATE clip_jobs SET status = 'waiting', upload_id = NULL, file_ready = 1, percent = 0 WHERE id = ?", j.id)
    return json({ ok: true })
  }, 'team')

  // The sermon's picture: a frame the browser or Cutalong took, while there isn't one.
  const putStill = async ({ request, env, db }, j) => {
    if (j.has_thumb) return json({ ok: true, already: true })
    if (request.headers.get('Content-Type') !== 'image/jpeg') fail(415, 'not-image', 'A picture has to be a JPEG.')
    await files(env).put(still(j.id), await bytes(request, MAX_PICTURE), { httpMetadata: { contentType: 'image/jpeg' } })
    await db.run('UPDATE clip_jobs SET has_thumb = 1 WHERE id = ?', j.id)
    return json({ ok: true })
  }
  route('PUT', '/api/clips/:id/thumb', async (c) => putStill(c, await find(c.db, c.params.id)), 'team')
  route('GET', '/api/clips/:id/thumb', async ({ request, env, db, params }) => serve(request, env, still((await find(db, params.id)).id), { name: 'sermon.jpg' }), 'team')

  route('POST', '/api/clips/:id/stop', async ({ db, params }) => {
    const j = await find(db, params.id)
    await db.run("UPDATE clip_jobs SET status = 'stopped', finished_at = ? WHERE id = ? AND status IN ('waiting', 'working')", now(), j.id)
    return json({ ok: true })
  }, 'team')

  // From the start again. Clips it had already made go, unless someone has sent them on.
  route('POST', '/api/clips/:id/retry', async ({ env, db, params }) => {
    const j = await find(db, params.id)
    if (!['failed', 'stopped'].includes(j.status)) return json({ ok: true })
    if (!j.link && !j.file_ready) fail(409, 'no-file', 'The file has been erased since. Add the sermon again.')
    await clearReview(env, db, j)
    await db.run(
      "UPDATE clip_jobs SET status = 'waiting', tries = 0, why = NULL, stage = NULL, n = NULL, of_n = NULL, percent = 0, clips = 0, computer_id = NULL, finished_at = NULL WHERE id = ?", j.id
    )
    return json({ ok: true })
  }, 'team')

  // The ones picked on the Clips page go to the pastors as a review of their own; the rest wait here, to send later or not
  // at all.
  route('POST', '/api/clips/:id/send', async ({ request, env, url, db, params, me }) => {
    const j = await find(db, params.id)
    const data = await body(request)
    const wanted = new Set((Array.isArray(data.items) ? data.items : []).filter((x) => typeof x === 'string').slice(0, 60))
    if (!wanted.size) fail(400, 'nothing', 'Tick at least one first.')
    const picked = (await db.all(
      `SELECT i.id, i.position, v.name FROM requests r JOIN items i ON i.request_id = r.id JOIN versions v ON v.item_id = i.id AND ${CURRENT}
       WHERE r.id = ? AND r.sent_at IS NULL ORDER BY i.position`, j.request_id
    )).filter((i) => wanted.has(i.id))
    if (picked.length !== wanted.size) fail(409, 'gone', 'Some of those have been sent or taken out since. Here’s what’s left.')
    const list = JSON.stringify(picked.map((i) => i.id))
    if (await db.first(`SELECT a.id FROM clip_asks a WHERE ${BUSY} AND a.item_id IN (SELECT value FROM json_each(?))`, list)) fail(409, 'changing', `Cutalong is still changing ${picked.length === 1 ? 'it' : 'one of those'}.`)
    const to = new Set(Array.isArray(data.to) ? data.to : [])
    const people = (await db.all('SELECT id FROM people WHERE removed_at IS NULL')).filter((p) => to.has(p.id))
    if (!people.length) fail(409, 'nobody', 'Choose who should look at this first.')
    const title = picked.every((i) => i.position === WHOLE_PLACE) ? `Full sermon: ${j.title}`
      : picked.length === 1 ? picked[0].name.replace(/\.[^.]+$/, '') : `Clips: ${j.title}`
    const r = { id: id(), title: text(title, 120), sent_at: null }
    await db.batch([
      ['INSERT INTO requests (id, title, note, created_by, created_at, sermon_id) VALUES (?, ?, ?, ?, ?, ?)', r.id, r.title, '', me.id, now(), j.id],
      ...people.map((p) => ['INSERT INTO reviewers (request_id, person_id) VALUES (?, ?)', r.id, p.id]),
      ...picked.map((i) => ['UPDATE items SET request_id = ? WHERE id = ? AND request_id = ?', r.id, i.id, j.request_id])
    ])
    // Each goes as the one version it ended up as. What it was before a change was asked for was nobody else's to see.
    const before = await db.all('SELECT version_id AS id FROM clip_asks WHERE made_version_id IS NOT NULL AND item_id IN (SELECT value FROM json_each(?))', list)
    if (before.length) {
      await removeVersions(env, db, 'v.id IN (SELECT value FROM json_each(?))', JSON.stringify(before.map((v) => v.id)))
      await db.run('UPDATE versions SET number = 1 WHERE item_id IN (SELECT value FROM json_each(?)) AND (SELECT COUNT(*) FROM versions x WHERE x.item_id = versions.item_id) = 1', list)
    }
    return json({ ok: true, id: r.id, ...(await sendOut({ env, url, db, me }, r, { auto: data.auto })) })
  }, 'team')

  route('DELETE', '/api/clips/:id', async ({ env, db, params }) => {
    const j = await db.first('SELECT id, upload_id FROM clip_jobs WHERE id = ?', params.id)
    if (j) await removeJob(env, db, files, j)
    return json({ ok: true })
  }, 'team')

  async function clearReview(env, db, j) {
    if (!j.request_id) return
    const r = await db.first('SELECT * FROM requests WHERE id = ? AND sent_at IS NULL', j.request_id)
    if (r) await removeRequest(env, db, r)
    await db.run('UPDATE clip_jobs SET request_id = NULL, clips = 0 WHERE id = ?', j.id)
  }

  // ---------- Changing one ----------

  // A clip nobody's been sent, and the version of it there now.
  const unsent = async (db, iid) => (await db.first(
    `SELECT i.id, i.request_id, v.id AS version, (SELECT e.computer_id FROM clip_edits e JOIN computers c ON c.id = e.computer_id AND c.removed_at IS NULL WHERE e.version_id = v.id) AS computer
     FROM items i JOIN requests r ON r.id = i.request_id AND r.sent_at IS NULL JOIN clip_jobs j ON j.request_id = r.id JOIN versions v ON v.item_id = i.id AND ${CURRENT} WHERE i.id = ?`, iid
  )) || fail(409, 'gone', 'It’s been sent or taken out since.')

  // Said in their own words, one thing at a time.
  route('POST', '/api/clips/items/:id/ask', async ({ request, env, db, params, me }) => {
    const c = await unsent(db, params.id)
    const words = text((await body(request)).text, 500)
    if (!words) fail(400, 'nothing', 'Say what should change first.')
    if (!c.computer) fail(409, 'no-edit', 'Cutalong doesn’t have the edit behind this one any more.')
    if (!(await claudeKeyInfo(env, db)).on) fail(409, 'no-claude', 'Add your Claude key in Settings first.')
    const aid = id()
    const added = await db.run(
      `INSERT INTO clip_asks (id, item_id, version_id, text, status, computer_id, created_by, created_at)
       SELECT ?, ?, ?, ?, 'waiting', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM clip_asks a WHERE a.item_id = ? AND ${BUSY})`,
      aid, c.id, c.version, words, c.computer, me.id, now(), c.id
    )
    if (!added.meta?.changes) fail(409, 'busy', 'It’s still on the last change.')
    await looking(db)
    return json({ ok: true, id: aid })
  }, 'team')

  // Not wanted after all: the computer hears at its next word.
  route('POST', '/api/clips/items/:id/ask/stop', async ({ db, params }) => {
    await db.run(`DELETE FROM clip_asks AS a WHERE a.item_id = ? AND ${BUSY}`, params.id)
    return json({ ok: true })
  }, 'team')

  // Back to how it was before the last change, as though it hadn't been asked for.
  route('POST', '/api/clips/items/:id/ask/undo', async ({ env, db, params }) => {
    const c = await unsent(db, params.id)
    const last = await db.first('SELECT id FROM clip_asks WHERE item_id = ? AND made_version_id = ?', c.id, c.version)
    if (!last) fail(409, 'nothing', 'There’s nothing to undo.')
    if (await db.first(`SELECT a.id FROM clip_asks a WHERE a.item_id = ? AND ${BUSY}`, c.id)) fail(409, 'busy', 'It’s still on the last change.')
    // Answers and what didn't work go as well, so what's said about it is the last change that's still in it.
    await db.run('DELETE FROM clip_asks WHERE id = ? OR (item_id = ? AND made_version_id IS NULL)', last.id, c.id)
    await removeVersions(env, db, 'v.id = ?', c.version)
    return json({ ok: true })
  }, 'team')

  // ---------- Connecting a computer ----------

  // Opens Cutalong, which only takes a code from a page it knows (main/sermons in Cutalong).
  route('POST', '/api/computers/code', async ({ url, db, me }) => {
    const code = secret()
    await db.run('INSERT INTO computer_codes (hash, made_by, expires_at) VALUES (?, ?, ?)', await sha256(code), me.id, new Date(Date.now() + CODE_MINUTES * MINUTE).toISOString())
    return json({ ok: true, link: `cutalong://clips?site=${encodeURIComponent(url.origin)}&code=${code}`, minutes: CODE_MINUTES })
  }, 'team')

  route('DELETE', '/api/computers/:id', async ({ db, params }) => {
    await forgetComputer(db, params.id)
    return json({ ok: true })
  }, 'team')

  route('POST', '/api/computer/connect', async ({ request, db }) => {
    if (!(await guessesLeft(db, request, 'computer', { most: 10 }))) fail(429, 'slow-down', 'Too many tries. Wait 15 minutes, then press Open Cutalong again.')
    const data = await body(request)
    const hash = await sha256(text(data.code, 100))
    const code = await db.first(
      `DELETE FROM computer_codes WHERE hash = ? AND expires_at > ? AND EXISTS
        (SELECT 1 FROM people p WHERE p.id = made_by AND p.role = 'team' AND p.removed_at IS NULL) RETURNING made_by`, hash, now()
    )
    if (!code) {
      await wrongGuess(db, request, 'computer')
      fail(403, 'old-code', `That link has been used or is more than ${CODE_MINUTES} minutes old. Press Open Cutalong on the Clips page again.`)
    }
    const token = secret()
    await db.run(
      'INSERT INTO computers (id, name, hash, added_by, version, created_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id(), text(data.name, 60) || 'Computer', await sha256(token), code.made_by, text(data.version, 20), now(), now()
    )
    return json({ ok: true, token, team: config.team, every: ASK_SECONDS })
  }, 'public')

  route('DELETE', '/api/computer', async ({ db, me }) => {
    await forgetComputer(db, me.computer)
    return json({ ok: true })
  }, 'computer')

  // ---------- What a connected computer does ----------

  // The next sermon: the one it was in the middle of (Cutalong was closed and opened again), or the oldest one waiting,
  // or one another computer went quiet on. A whole sermon waits for a Cutalong that can make one.
  route('POST', '/api/computer/next', async ({ request, env, db, me }) => {
    const data = await body(request)
    const at = now()
    const version = text(data.version, 20)
    await db.run('UPDATE computers SET seen_at = ?, version = ?, name = COALESCE(NULLIF(?, \'\'), name) WHERE id = ?', at, version, text(data.name, 60), me.computer)
    for (;;) {
      const j = await db.first(
        `UPDATE clip_jobs SET status = 'working', computer_id = ?, seen_at = ?, stage = 'getting', n = NULL, of_n = NULL, percent = 0, tries = tries + 1
         WHERE id = (SELECT id FROM clip_jobs WHERE (status = 'waiting' OR (status = 'working' AND (computer_id = ? OR seen_at < ?)))
           AND (make = 'clips' OR ?) ORDER BY (status = 'working' AND computer_id = ?) DESC, created_at LIMIT 1) RETURNING *`,
        me.computer, at, me.computer, since(LOST_MS), makesWhole(version) ? 1 : 0, me.computer
      )
      if (!j) return json({ ok: true, sermon: null, every: ASK_SECONDS })
      if (j.tries > MOST_TRIES) {
        await db.run("UPDATE clip_jobs SET status = 'failed', why = ?, finished_at = ? WHERE id = ?", `Cutalong stopped part way ${MOST_TRIES} times. Check the computer has room and stays awake, then try again.`, at, j.id)
        continue
      }
      // Begun before: what it had made is made again.
      await clearReview(env, db, j)
      return json({
        ok: true, every: ASK_SECONDS,
        sermon: { id: j.id, title: j.title, from: j.from_where, link: j.link, ask: j.ask, make: j.make, file: j.file_ready ? { name: j.file_name, size: j.file_size } : null, needsPicture: !j.has_thumb }
      })
    }
  }, 'computer')

  // A sermon this computer still has. One that was stopped, removed or given to another says so, and it lets go.
  const mine = async (db, jid, me) => {
    const j = await db.first("SELECT * FROM clip_jobs WHERE id = ? AND computer_id = ? AND status = 'working'", jid, me.computer)
    return j || fail(410, 'let-go', 'That sermon was stopped.')
  }

  route('POST', '/api/computer/sermons/:id/progress', async ({ request, db, params, me }) => {
    const j = await mine(db, params.id, me)
    const data = await body(request)
    const at = now()
    const title = text(data.title, 120)
    const count = (x) => (Number.isInteger(x) && x > 0 && x < 100 ? x : null)
    await db.batch([
      [`UPDATE clip_jobs SET seen_at = ?, stage = ?, n = ?, of_n = ?, percent = ?, title = CASE WHEN ? != '' AND title IN ('YouTube video', 'Google Drive video') THEN ? ELSE title END WHERE id = ?`,
        at, STAGES.includes(data.stage) ? data.stage : j.stage, count(data.n), count(data.of), Math.min(1, Math.max(0, number(data.percent) ?? 0)), title, title, j.id],
      ['UPDATE computers SET seen_at = ? WHERE id = ?', at, me.computer]
    ])
    return json({ ok: true })
  }, 'computer')

  // Cutalong's questions for Claude, asked with the key in Settings. The key never leaves here, and it only answers a
  // computer that has a sermon, or a change to make.
  route('POST', '/api/computer/claude/v1/messages', async ({ request, url, env, db, me }) => {
    if (!(await db.first("SELECT id FROM clip_jobs WHERE computer_id = ? AND status = 'working' UNION SELECT id FROM clip_asks WHERE computer_id = ? AND status = 'working'", me.computer, me.computer))) fail(409, 'let-go', 'That was stopped.')
    const question = await bytes(request, MAX_QUESTION)
    const { ANTHROPIC_API_KEY: key } = await withClaudeKey(env, db)
    if (!key) fail(409, 'no-claude', 'Add your Claude key in Settings first.')
    const headers = { 'Content-Type': 'application/json', 'x-api-key': key }
    for (const name of ['anthropic-version', 'anthropic-beta']) if (request.headers.get(name)) headers[name] = request.headers.get(name)
    const answer = await fetch(`${env.CLAUDE_API || 'https://api.anthropic.com'}/v1/messages${url.searchParams.get('beta') === 'true' ? '?beta=true' : ''}`, { method: 'POST', headers, body: question })
    const back = { 'Content-Type': answer.headers.get('Content-Type') || 'application/json', 'Cache-Control': 'no-store' }
    for (const name of ['retry-after', 'request-id']) if (answer.headers.get(name)) back[name] = answer.headers.get(name)
    return new Response(answer.body, { status: answer.status, headers: back })
  }, 'computer')

  // What the pastors said about clips Cutalong made, for it to learn from: the answers, and what was typed with them,
  // with nobody's name. Only its own cuts (a fixed one somebody sent later says nothing about the pick, and neither does
  // one left without an answer). A Cutalong that makes whole sermons asks for what was said about those as well; an
  // older one would take them for clips.
  route('GET', '/api/computer/answers', async ({ url, db }) => {
    const made = `versions v JOIN items i ON i.id = v.item_id JOIN requests r ON r.id = i.request_id
      WHERE v.uploaded_by LIKE 'computer:%'${url.searchParams.get('whole') ? '' : ` AND i.position != ${WHOLE_PLACE}`}`
    const [clips, notes] = (await db.batch([
      [`SELECT i.id AS item, i.position, COALESCE((SELECT j.title FROM clip_jobs j WHERE j.id = r.sermon_id), r.title) AS sermon, v.name, v.duration, MAX(d.at) AS at, SUM(d.verdict = 'approved') AS approved, SUM(d.verdict = 'changes') AS changes, SUM(d.verdict = 'out') AS out
        FROM decisions d JOIN ${made} AND v.id = d.version_id AND d.skipped = 0 GROUP BY v.id ORDER BY at DESC LIMIT ${MOST_ANSWERS}`],
      [`SELECT i.id AS item, n.text, d.verdict FROM notes n JOIN decisions d ON d.version_id = n.version_id AND d.person_id = n.person_id JOIN ${made} AND v.id = n.version_id AND n.text != ''
        ORDER BY n.created_at DESC LIMIT ${MOST_ANSWERS * 2}`]
    ])).map((r) => r.results || [])
    return json({
      ok: true,
      clips: clips.map(({ position, ...c }) => ({ ...c, ...(position === WHOLE_PLACE ? { full: true } : {}), why: notes.filter((n) => n.item === c.item).map((n) => ({ verdict: n.verdict, text: n.text.slice(0, 300) })).reverse() }))
    })
  }, 'computer')

  route('GET', '/api/computer/sermons/:id/file', async ({ request, env, db, params, me }) => {
    const j = await mine(db, params.id, me)
    if (!j.file_ready) fail(404, 'no-file', 'That sermon has no file here.')
    return serve(request, env, file(j.id), { name: j.file_name, download: true })
  }, 'computer')

  route('PUT', '/api/computer/sermons/:id/thumb', async (c) => putStill(c, await mine(c.db, c.params.id, c.me)), 'computer')

  // One clip, or the whole sermon, on its way into the sermon's review: this makes the review for the first, and gives back an upload that
  // goes up in parts like any other file (the uploads routes let a computer finish the ones it started).
  route('POST', '/api/computer/sermons/:id/clips', async ({ request, env, db, params, me }) => {
    const j = await mine(db, params.id, me)
    const data = await body(request)
    let r = j.request_id && (await db.first('SELECT * FROM requests WHERE id = ?', j.request_id))
    if (r) notSent(r)
    else {
      r = { id: id() }
      const pastors = await db.all("SELECT id FROM people WHERE role = 'pastor' AND removed_at IS NULL")
      await db.batch([
        ['INSERT INTO requests (id, title, note, created_by, created_at) VALUES (?, ?, ?, ?, ?)', r.id, j.title, '', j.created_by, now()],
        ...pastors.map((p) => ['INSERT INTO reviewers (request_id, person_id) VALUES (?, ?)', r.id, p.id]),
        ['UPDATE clip_jobs SET request_id = ? WHERE id = ?', r.id, j.id]
      ])
    }
    const length = number(data.length)
    if (length > 0 && !j.length_sec) await db.run('UPDATE clip_jobs SET length_sec = ? WHERE id = ?', length, j.id)
    // Without a place of its own, after the last one there's been, sent or not.
    const last = () => db.first(`SELECT COALESCE(MAX(i.position), 0) AS n FROM clip_jobs j JOIN requests r ON ${OF_SERMON} JOIN items i ON i.request_id = r.id WHERE j.id = ?`, j.id)
    const position = data.full ? WHOLE_PLACE : number(data.position) || (await last()).n + 1
    return json({ ok: true, ...(await startUpload(env, db, r, { name: data.name, size: data.size, type: 'video/mp4', kind: 'video', position, fromSec: data.full ? null : number(data.start) }, me)) })
  }, 'computer')

  // The next change for this computer: only it has the edit. One it was in the middle of (Cutalong was closed and opened
  // again) comes first, and may have been finished all but for saying so.
  route('POST', '/api/computer/changes/next', async ({ db, me }) => {
    const at = now()
    const [, { results: [c] }] = await db.batch([
      ['UPDATE computers SET seen_at = ? WHERE id = ?', at, me.computer], ['SELECT wanted_at FROM computers WHERE id = ?', me.computer]
    ])
    const every = c.wanted_at > since(LOOKING_MS) ? SOON_SECONDS : ASK_SECONDS
    for (;;) {
      const a = await db.first(
        `UPDATE clip_asks SET status = 'working', seen_at = ?, percent = 0, tries = tries + 1
         WHERE id = (SELECT a.id FROM clip_asks a WHERE a.computer_id = ? AND ${BUSY} ORDER BY a.status = 'working' DESC, a.created_at LIMIT 1) RETURNING *`, at, me.computer
      )
      if (!a) return json({ ok: true, change: null, every })
      const current = await db.first(`SELECT v.id, v.uploaded_by FROM items i JOIN versions v ON v.item_id = i.id AND ${CURRENT} WHERE i.id = ?`, a.item_id)
      if (current?.id !== a.version_id) {
        const own = current?.uploaded_by === me.id
        await db.run("UPDATE clip_asks SET status = ?, made_version_id = ?, reply = ?, finished_at = ? WHERE id = ?", own ? 'done' : 'failed', own ? current.id : null, own ? 'Here’s the new one.' : 'It’s been replaced since.', at, a.id)
        continue
      }
      if (a.tries > MOST_TRIES) {
        await db.run("UPDATE clip_asks SET status = 'failed', reply = ?, finished_at = ? WHERE id = ?", 'Cutalong stopped part way. Check the computer stays awake, then ask again.', at, a.id)
        continue
      }
      const before = await db.all("SELECT text, reply FROM clip_asks WHERE item_id = ? AND status = 'done' AND reply IS NOT NULL ORDER BY created_at DESC LIMIT 3", a.item_id)
      return json({
        ok: true, every, change: {
          id: a.id, ask: a.text, item: a.item_id, version: a.version_id,
          chat: before.reverse().flatMap((b) => [{ role: 'user', text: b.text }, { role: 'assistant', text: b.reply }])
        }
      })
    }
  }, 'computer')

  const changing = async (db, aid, me) => (await db.first("SELECT * FROM clip_asks WHERE id = ? AND computer_id = ? AND status = 'working'", aid, me.computer)) || fail(410, 'let-go', 'That change was stopped.')

  route('POST', '/api/computer/changes/:id/progress', async ({ request, db, params, me }) => {
    const a = await changing(db, params.id, me)
    const at = now()
    await db.batch([
      ['UPDATE clip_asks SET seen_at = ?, percent = ? WHERE id = ?', at, Math.min(1, Math.max(0, number((await body(request)).percent) ?? 0)), a.id],
      ['UPDATE computers SET seen_at = ? WHERE id = ?', at, me.computer]
    ])
    return json({ ok: true })
  }, 'computer')

  // The clip with the change made, on its way up as a new version of it.
  route('POST', '/api/computer/changes/:id/clips', async ({ request, env, db, params, me }) => {
    const a = await changing(db, params.id, me)
    const data = await body(request)
    const { request_id: rid } = await unsent(db, a.item_id)
    return json({ ok: true, ...(await startUpload(env, db, { id: rid }, { name: data.name, size: data.size, type: 'video/mp4', kind: 'video', itemId: a.item_id }, me)) })
  }, 'computer')

  const settleChange = async ({ request, env, ctx, db, params, me }, done) => {
    const a = await changing(db, params.id, me)
    const data = await body(request)
    const said = text(done ? data.said : data.why, 400) || (done ? 'Done.' : 'That didn’t work. Try again.')
    const made = done && data.version ? await db.first('SELECT v.id, v.name FROM versions v WHERE v.id = ? AND v.item_id = ? AND v.uploaded_by = ?', String(data.version), a.item_id, me.id) : null
    if (done && data.version && !made) fail(409, 'no-clip', 'The new version didn’t arrive.')
    await db.run('UPDATE clip_asks SET status = ?, reply = ?, made_version_id = ?, percent = 1, finished_at = ? WHERE id = ?', done ? 'done' : 'failed', said, made?.id ?? null, now(), a.id)
    // Told on their phone only if they've gone off to do something else meanwhile.
    const j = await db.first('SELECT j.id, v.name, c.wanted_at FROM items i JOIN clip_jobs j ON j.request_id = i.request_id JOIN versions v ON v.item_id = i.id JOIN computers c ON c.id = ? WHERE i.id = ? ORDER BY v.number DESC LIMIT 1', me.computer, a.item_id)
    if (j && !(j.wanted_at > since(LOOKING_MS)))
      await background(ctx, pushTo(env, db, new Map([[a.created_by, { title: j.name.replace(/\.[^.]+$/, ''), body: said, url: `/clips/${j.id}/${a.item_id}`, tag: `ask-${a.item_id}` }]])))
    return json({ ok: true })
  }
  route('POST', '/api/computer/changes/:id/done', (c) => settleChange(c, true), 'computer')
  route('POST', '/api/computer/changes/:id/failed', (c) => settleChange(c, false), 'computer')

  const arrived = (db, j) => db.first(
    `SELECT COUNT(DISTINCT i.position) AS n, COALESCE(MAX(i.position = ${WHOLE_PLACE}), 0) AS full FROM clip_jobs j JOIN requests r ON ${OF_SERMON} JOIN items i ON i.request_id = r.id WHERE j.id = ?`, j.id
  )
  // The second copy of anything that had been sent before Cutalong started over.
  async function dropRepeats(env, db, j) {
    const again = await db.all(
      `SELECT id FROM items WHERE request_id = ? AND position IN (SELECT i.position FROM items i JOIN requests r ON r.id = i.request_id WHERE r.sermon_id = ? AND r.sent_at IS NOT NULL)`, j.request_id, j.id
    )
    for (const i of again) await removeItem(env, db, i.id)
  }
  // "Full sermon and 6 clips", "Full sermon", "1 clip".
  const madeWords = (n, full) => [full && 'Full sermon', n > full && `${n - full} clip${n - full === 1 ? '' : 's'}`].filter(Boolean).join(' and ')
  const tell = (env, ctx, db, j, title, words) => (j.created_by
    ? background(ctx, pushTo(env, db, new Map([[j.created_by, { title, body: words, url: `/clips/${j.id}`, tag: `clips-${j.id}` }]])))
    : null)

  route('POST', '/api/computer/sermons/:id/done', async ({ env, ctx, db, params, me }) => {
    const j = await mine(db, params.id, me)
    const { n, full } = await arrived(db, j)
    if (!n) fail(409, 'no-clips', 'None of its clips arrived.')
    if (j.make !== 'clips' && !full) fail(409, 'no-sermon', 'The full sermon didn’t arrive.')
    await db.run("UPDATE clip_jobs SET status = 'done', clips = ?, percent = 1, finished_at = ? WHERE id = ?", n, now(), j.id)
    await dropFile(env, db, files, j)
    await dropRepeats(env, db, j)
    await tell(env, ctx, db, j, `${madeWords(n, full)} from “${j.title}”`, `Look ${n === 1 ? 'it' : 'them'} over, then send ${n === 1 ? 'it' : 'them'} to the pastors.`)
    return json({ ok: true })
  }, 'computer')

  route('POST', '/api/computer/sermons/:id/failed', async ({ request, env, ctx, db, params, me }) => {
    const j = await mine(db, params.id, me)
    const why = text((await body(request)).why, 300) || 'Cutalong couldn’t finish it.'
    const { n } = await arrived(db, j)
    await db.run("UPDATE clip_jobs SET status = 'failed', why = ?, clips = ?, finished_at = ? WHERE id = ?", why, n, now(), j.id)
    await dropRepeats(env, db, j)
    await tell(env, ctx, db, j, `“${j.title}” didn’t work out`, why)
    return json({ ok: true })
  }, 'computer')
}
