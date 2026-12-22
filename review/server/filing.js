// Filing the approved photos and videos in the media team's own Google Drive: once everyone asked has sent their
// answers, the page makes a folder named after the review and copies the originals everyone approved into it.
//
// Someone on the media team connects their Google account once (Folders page). The page asks for one permission,
// drive.file, which lets it see and change only what it made itself: it can't open, list or touch anything else in
// that Drive. It needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (README, "Saving approved photos to Drive"). The
// service account that brings photos in can't do this: it has no storage of its own to put files in.
//
// Copying is done a few files at a time (a "pass"), because one request on Cloudflare's free plan may only ask other
// servers 50 things and has about half a minute after it answers. Passes run when a pastor finishes, while anyone has
// the page open, and when the reminder clock knocks. A file goes up in pieces to an address Google keeps for a week, so
// a pass that's cut off carries on where it stopped, and each file is claimed first, so two passes never copy it twice.
//
// The folder holds what's approved now. If someone later says a photo shouldn't go out, or a newer version of it is
// filed, the page puts its own copy in Drive's trash (where it can be got back for 30 days). Deleting a review, by hand
// or after config.keepDays, leaves its folder in Drive alone.

import config from '../review.config.mjs'
import { Fail, CURRENT, now, secret, sha256 } from './util.js'

const SCOPE = 'https://www.googleapis.com/auth/drive.file'
const FOLDER = 'application/vnd.google-apps.folder'
// Google takes pieces in multiples of 256 KB. One is held in memory at a time, by up to LANES files at once.
const PIECE = 16 * 1024 * 1024
const LANES = 3
const MOST_TRIES = 4
const CLAIM_MS = 2 * 60 * 1000

const drive = (env) => env.DRIVE_API || 'https://www.googleapis.com'
const signin = (env) => env.GOOGLE_OAUTH || 'https://oauth2.googleapis.com'
const consent = (env) => env.GOOGLE_CONSENT || 'https://accounts.google.com/o/oauth2/v2/auth'

export const filingReady = (env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)

// ---------- What the page keeps about the connection, in settings ----------

async function kept(db, key) {
  const row = await db.first('SELECT value FROM settings WHERE key = ?', key)
  try {
    return row ? JSON.parse(row.value) : null
  } catch {
    return null
  }
}
const keep = (db, key, value) => db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', key, JSON.stringify(value))
const drop = (db, key) => db.run('DELETE FROM settings WHERE key = ?', key)

// For the media team's page. Never the key itself.
export function filingInfo(env, account, root) {
  if (!filingReady(env)) return { ready: false, on: false }
  if (!account) return { ready: true, on: false }
  return { ready: true, on: !account.broken, broken: Boolean(account.broken), full: Boolean(account.full), email: account.email || null, url: root?.url || null }
}

// ---------- Connecting an account ----------

const backTo = (origin) => `${origin}/api/filing/back`

// Where to send the person to say yes. `state` ties the answer to who asked, once, for fifteen minutes.
export async function connectUrl(env, db, me, origin) {
  if (!filingReady(env)) throw new Fail(503, 'no-google', 'Saving to Drive isn’t set up in Cloudflare yet. The README says how.')
  const state = secret()
  await keep(db, 'filing_state', { hash: await sha256(state), by: me.id, until: Date.now() + 15 * 60 * 1000 })
  const u = new URL(consent(env))
  for (const [k, v] of Object.entries({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: backTo(origin), response_type: 'code', scope: SCOPE,
    // Offline and asked every time, so Google hands over a key that keeps working when nobody is here.
    access_type: 'offline', prompt: 'consent select_account', state
  })) u.searchParams.set(k, v)
  return u.toString()
}

// Google's answer. Gives one word for the page: on, declined, expired, unticked or refused.
export async function connected(env, db, me, origin, query) {
  const asked = await kept(db, 'filing_state')
  await drop(db, 'filing_state')
  if (query.get('error')) return 'declined'
  if (!asked || asked.until < Date.now() || asked.by !== me.id || asked.hash !== await sha256(query.get('state') || '')) return 'expired'
  const response = await fetch(`${signin(env)}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code: query.get('code') || '', redirect_uri: backTo(origin),
      client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET
    })
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data.access_token || !data.refresh_token) {
    console.error(`filing: Google refused the connection (${response.status} ${data.error || ''})`)
    return 'refused'
  }
  // Google lets people untick a permission and carry on.
  if (!String(data.scope || '').split(' ').includes(SCOPE)) return 'unticked'
  const about = await fetch(`${drive(env)}/drive/v3/about?fields=user(emailAddress)`, { headers: { Authorization: `Bearer ${data.access_token}` } })
  const email = about.ok ? (await about.json()).user?.emailAddress || null : null
  const before = await kept(db, 'filing')
  // Another account's Drive starts with folders of its own.
  if (before?.email !== email) await db.batch([["DELETE FROM settings WHERE key = 'filing_root'"], ['DELETE FROM drive_folders']])
  const account = { key: data.refresh_token, email, by: me.id, since: before && before.email === email ? before.since : now() }
  await keep(db, 'filing', account)
  // The folder is there straight away, to be moved wherever the church keeps its approved photos.
  await rootFolder({ env, db, account, calls: 6, until: Date.now() + 15000 }).catch((error) => console.error(`filing: no folder yet (${error.message})`))
  return 'on'
}

// Nothing in Drive is touched. Google is told to forget the key too, so it's no use to anyone.
export async function disconnect(env, db) {
  const account = await kept(db, 'filing')
  await db.batch([
    ["DELETE FROM settings WHERE key IN ('filing', 'filing_state')"],
    ['DELETE FROM drive_saves WHERE saved_at IS NULL']
  ])
  if (account?.key) await fetch(`${signin(env)}/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: account.key }) }).catch(() => {})
}

// ---------- Asking Google ----------

// Why a pass stops: `more` says whether it's worth another go soon.
class Stop extends Error {
  constructor(why, more = true) {
    super(why)
    this.why = why
    this.more = more
  }
}

let cached = null

async function token(w) {
  if (cached && cached.for === w.account.key && cached.until > Date.now() + 60_000) return cached.token
  w.calls--
  const response = await fetch(`${signin(w.env)}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: w.account.key, client_id: w.env.GOOGLE_CLIENT_ID, client_secret: w.env.GOOGLE_CLIENT_SECRET
    })
  })
  const data = await response.json().catch(() => ({}))
  if (data.error === 'invalid_grant') {
    // They took the page's access away, or Google ended it: say so on the page until someone connects again.
    w.account.broken = now()
    await keep(w.db, 'filing', w.account)
    throw new Stop('signed-out', false)
  }
  if (!response.ok || !data.access_token) {
    console.error(`filing: Google wouldn’t renew the sign-in (${response.status} ${data.error || ''})`)
    throw new Stop('google', data.error !== 'invalid_client')
  }
  cached = { for: w.account.key, token: data.access_token, until: Date.now() + (Number(data.expires_in) || 3600) * 1000 }
  return cached.token
}

// One question to Google, out of the few this pass may ask.
async function ask(w, url, { headers = {}, ...init } = {}) {
  const go = async () => {
    if (w.calls <= 0) throw new Stop('enough')
    const auth = `Bearer ${await token(w)}`
    w.calls--
    // 308 is Google's "keep going" for a file in pieces, not a redirect.
    return fetch(url, { ...init, headers: { ...headers, Authorization: auth }, redirect: 'manual' })
  }
  let response
  try {
    response = await go()
    if (response.status === 401) {
      cached = null
      response = await go()
    }
  } catch (error) {
    throw error instanceof Stop ? error : new Stop('offline')
  }
  if (response.status === 429 || response.status >= 500) throw new Stop('busy')
  if (response.status === 403) {
    const reason = (await response.clone().json().catch(() => null))?.error?.errors?.[0]?.reason || ''
    if (/rateLimit/i.test(reason)) throw new Stop('busy')
    if (/storageQuota/i.test(reason)) throw new Stop('full', false)
  }
  return response
}

const filesUrl = (w, path = '', params = {}) => {
  const u = new URL(`${drive(w.env)}/drive/v3/files${path}`)
  for (const [k, v] of Object.entries({ supportsAllDrives: 'true', ...params })) u.searchParams.set(k, v)
  return u.toString()
}

// ---------- Folders ----------

async function makeFolder(w, name, parent = null) {
  const response = await ask(w, filesUrl(w, '', { fields: 'id,webViewLink' }), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}) })
  })
  if (!response.ok) throw new Error(`Google Drive wouldn’t make the folder (${response.status}).`)
  const made = await response.json()
  return { id: made.id, url: made.webViewLink || `https://drive.google.com/drive/folders/${made.id}` }
}

async function stillThere(w, id) {
  const response = await ask(w, filesUrl(w, `/${encodeURIComponent(id)}`, { fields: 'id,trashed' }))
  return response.ok && !(await response.json()).trashed
}

// The one folder every review's folder goes in. It can be moved anywhere in Drive and renamed; the page knows it by id.
async function rootFolder(w) {
  const root = await kept(w.db, 'filing_root')
  if (root && await stillThere(w, root.id)) return root
  const made = await makeFolder(w, `${config.team} approved`)
  await keep(w.db, 'filing_root', made)
  return made
}

const folderName = (title) => (/approved$/i.test(title) ? title : `${title || 'Photos and videos'} approved`)

async function reviewFolder(w, requestId) {
  const row = await w.db.first('SELECT f.folder_id, r.title FROM requests r LEFT JOIN drive_folders f ON f.request_id = r.id WHERE r.id = ?', requestId)
  if (!row) throw new Error('The review isn’t there any more.')
  if (row.folder_id) {
    if (await stillThere(w, row.folder_id)) return row.folder_id
    // Someone deleted it in Drive, and there's more to file: start it again, whole.
    await w.db.batch([
      ["UPDATE drive_folders SET folder_id = NULL, url = NULL, at = '' WHERE request_id = ?", requestId],
      ['UPDATE drive_saves SET file_id = NULL, upload_url = NULL, saved_at = NULL WHERE request_id = ?', requestId]
    ])
  }
  // Only one pass makes it.
  const mine = await w.db.run(
    `INSERT INTO drive_folders (request_id, at) VALUES (?1, ?2)
     ON CONFLICT (request_id) DO UPDATE SET at = excluded.at WHERE drive_folders.folder_id IS NULL AND drive_folders.at < ?3`,
    requestId, now(), new Date(Date.now() - 60_000).toISOString()
  )
  if (!mine?.meta?.changes) throw new Stop('waiting')
  try {
    const made = await makeFolder(w, folderName(row.title), (await rootFolder(w)).id)
    await w.db.run('UPDATE drive_folders SET folder_id = ?, url = ? WHERE request_id = ?', made.id, made.url, requestId)
    return made.id
  } catch (error) {
    // Didn't work out: the next pass needn't wait for this one.
    await w.db.run("UPDATE drive_folders SET at = '' WHERE request_id = ? AND folder_id IS NULL", requestId)
    throw error
  }
}

// ---------- What belongs in Drive ----------

const ASKED = 'SELECT rv.person_id, rv.finished_at FROM reviewers rv JOIN people p ON p.id = rv.person_id AND p.removed_at IS NULL WHERE rv.request_id = r.id'

// The newest version of everything approved by everyone asked, with no one against it, in reviews where they've all
// sent their answers: the same photos the review's Approved tab shows. Reviews finished before Drive was connected are
// left out unless the team asks for one (it then has a row in drive_folders). `?1` is when it was connected.
const WANTED = `SELECT v.id AS version_id, r.id AS request_id FROM requests r
  JOIN items i ON i.request_id = r.id JOIN versions v ON v.item_id = i.id AND ${CURRENT}
  WHERE r.sent_at IS NOT NULL AND EXISTS (${ASKED}) AND NOT EXISTS (${ASKED} AND rv.finished_at IS NULL)
  AND (EXISTS (SELECT 1 FROM drive_folders f WHERE f.request_id = r.id) OR EXISTS (${ASKED} AND rv.finished_at >= ?1))
  AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.version_id = v.id AND d.verdict != 'approved')
  AND NOT EXISTS (${ASKED} AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.version_id = v.id AND d.person_id = rv.person_id))`

// Filed, and not to be there any more: someone has since said no, or a newer version is filed in its place.
const UNWANTED = `SELECT s.version_id, s.file_id FROM drive_saves s JOIN versions v ON v.id = s.version_id
  WHERE s.saved_at IS NOT NULL AND (
    EXISTS (SELECT 1 FROM decisions d WHERE d.version_id = s.version_id AND d.verdict != 'approved')
    OR EXISTS (SELECT 1 FROM versions v2 JOIN drive_saves s2 ON s2.version_id = v2.id AND s2.saved_at IS NOT NULL
      WHERE v2.item_id = v.item_id AND v2.number > v.number))
  LIMIT 8`

const PENDING = `saved_at IS NULL AND tries < ${MOST_TRIES}`

// ---------- One file ----------

const reached = (response) => {
  const m = /bytes=0-(\d+)/.exec(response.headers.get('Range') || '')
  return m ? Number(m[1]) + 1 : 0
}

// Asks Google for somewhere to put it. Gives the address, which is good for a week.
async function begin(w, row) {
  const folder = await (w.folders[row.request_id] ||= reviewFolder(w, row.request_id))
  // Two with one name in a review (from two cameras) are told apart.
  const name = row.same ? row.name.replace(/(\.[^.]*)?$/, ` (${row.same + 1})$1`) : row.name
  const response = await ask(w, `${drive(w.env)}/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': row.type || 'application/octet-stream', 'X-Upload-Content-Length': String(row.size)
    },
    body: JSON.stringify({ name, parents: [folder] })
  })
  const link = response.ok ? response.headers.get('Location') : null
  if (!link) throw new Error(`Google Drive wouldn’t take it (${response.status}).`)
  return link
}

// Sends it there, piece by piece, and gives Google's id for it.
async function send(w, row) {
  let sent = 0
  if (row.resumed) {
    // Begun by an earlier pass: ask how much Google has. All of it, if only the answer went missing.
    const response = await ask(w, row.upload_url, { method: 'PUT', headers: { 'Content-Range': `bytes */${row.size}` } })
    if (response.ok) return (await response.json()).id
    if (response.status !== 308) throw new Error(`Google Drive stopped taking it (${response.status}).`)
    sent = reached(response)
  }
  for (;;) {
    if (w.stopped || Date.now() > w.until) throw new Stop('enough')
    const length = Math.min(PIECE, row.size - sent)
    const object = await w.files.get(`v/${row.version_id}/original`, { range: { offset: sent, length } })
    if (!object) throw new Error('The original isn’t in the review’s storage.')
    const bytes = await new Response(object.body).arrayBuffer()
    const response = await ask(w, row.upload_url, {
      method: 'PUT',
      headers: { 'Content-Range': `bytes ${sent}-${sent + bytes.byteLength - 1}/${row.size}` },
      body: bytes
    })
    if (response.ok) return (await response.json()).id
    if (response.status !== 308) throw new Error(`Google Drive stopped taking it (${response.status}).`)
    const next = reached(response)
    if (next <= sent) throw new Stop('busy')
    sent = next
  }
}

// `work` on each row, LANES at a time, until they're done or the pass has to stop. A row that can't be done is noted
// and left; the rest carry on.
async function lanes(w, rows, work) {
  const queue = [...rows]
  await Promise.all(Array.from({ length: LANES }, async () => {
    while (queue.length && !w.stopped) {
      const row = queue.shift()
      try {
        await work(row)
      } catch (error) {
        if (error instanceof Stop) w.stopped ||= error
        else {
          console.error(`filing: ${row.name} (${error.message})`)
          row.why = String(error.message).slice(0, 200)
        }
      }
    }
  }))
}

// ---------- A pass ----------

// Files as much as one request may. `only` keeps it to one review; `include` files that review even though it was
// finished before Drive was connected. Gives { did, more }: how many it filed, and whether there's more to do.
export async function filePass(env, db, files, { only = null, include = false, calls = 32, ms = 20000 } = {}) {
  const account = filingReady(env) ? await kept(db, 'filing') : null
  if (!account || account.broken) return { did: 0, more: false }
  const at = now()
  if (only && include) await db.run("INSERT OR IGNORE INTO drive_folders (request_id, at) VALUES (?, '')", only)
  await db.batch([
    [`INSERT OR IGNORE INTO drive_saves (version_id, request_id, at) SELECT version_id, request_id, ?2 FROM (${WANTED})`, account.since, at],
    [`DELETE FROM drive_saves WHERE saved_at IS NULL AND (claimed_until IS NULL OR claimed_until < ?2) AND version_id NOT IN (SELECT version_id FROM (${WANTED}))`, account.since, at]
  ])
  const w = { env, db, files, account, calls, until: Date.now() + ms, folders: {}, stopped: null }
  let did = 0
  try {
    for (const old of await db.all(UNWANTED)) {
      const response = await ask(w, filesUrl(w, `/${encodeURIComponent(old.file_id)}`), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"trashed":true}' })
      if (!response.ok && response.status !== 404) continue
      await db.run('DELETE FROM drive_saves WHERE version_id = ?', old.version_id)
      did++
    }
  } catch (error) {
    if (!(error instanceof Stop)) throw error
    w.stopped = error
  }

  // A handful at a time, with what's written about them written together: a request also has only 50 questions for the
  // database. The addresses are written down before anything is sent, so a pass cut off mid-file doubles nothing.
  while (!w.stopped && w.calls >= 3 && Date.now() < w.until) {
    const mine = await db.all(
      `UPDATE drive_saves SET claimed_until = ?1 WHERE version_id IN (
         SELECT version_id FROM drive_saves WHERE ${PENDING} AND (claimed_until IS NULL OR claimed_until < ?2) AND (?3 IS NULL OR request_id = ?3) ORDER BY rowid LIMIT ?4)
       RETURNING version_id`,
      new Date(Date.now() + CLAIM_MS).toISOString(), now(), only, Math.min(6, Math.ceil((w.calls - 2) / 2))
    )
    if (!mine.length) break
    const list = JSON.stringify(mine.map((m) => m.version_id))
    const rows = await db.all(
      `SELECT s.version_id, s.request_id, s.upload_url, s.upload_url IS NOT NULL AS resumed, v.name, v.type, v.size,
         (SELECT COUNT(*) FROM items i2 JOIN versions v2 ON v2.item_id = i2.id WHERE i2.request_id = s.request_id AND v2.name = v.name AND i2.position < i.position) AS same
       FROM drive_saves s JOIN versions v ON v.id = s.version_id JOIN items i ON i.id = v.item_id
       WHERE s.version_id IN (SELECT value FROM json_each(?)) ORDER BY i.position`, list
    )
    await lanes(w, rows.filter((row) => !row.resumed), async (row) => {
      row.upload_url = await begin(w, row)
    })
    const begun = rows.filter((row) => row.upload_url && !row.resumed)
    if (begun.length) {
      await db.run(
        `UPDATE drive_saves SET upload_url = (SELECT j.value ->> 1 FROM json_each(?1) j WHERE j.value ->> 0 = drive_saves.version_id)
         WHERE version_id IN (SELECT j.value ->> 0 FROM json_each(?1) j)`, JSON.stringify(begun.map((row) => [row.version_id, row.upload_url]))
      )
    }
    await lanes(w, rows.filter((row) => row.upload_url), async (row) => {
      row.file_id = await send(w, row)
    })
    const saved = rows.filter((row) => row.file_id)
    const failed = rows.filter((row) => row.why)
    did += saved.length
    await db.batch([
      [`UPDATE drive_saves SET saved_at = ?2, upload_url = NULL, why = NULL,
          file_id = (SELECT j.value ->> 1 FROM json_each(?1) j WHERE j.value ->> 0 = drive_saves.version_id)
        WHERE version_id IN (SELECT j.value ->> 0 FROM json_each(?1) j)`, JSON.stringify(saved.map((row) => [row.version_id, row.file_id])), now()],
      // Another try starts afresh, up to MOST_TRIES.
      [`UPDATE drive_saves SET tries = tries + 1, upload_url = NULL,
          why = (SELECT j.value ->> 1 FROM json_each(?1) j WHERE j.value ->> 0 = drive_saves.version_id)
        WHERE version_id IN (SELECT j.value ->> 0 FROM json_each(?1) j)`, JSON.stringify(failed.map((row) => [row.version_id, row.why]))],
      ['UPDATE drive_saves SET claimed_until = NULL WHERE version_id IN (SELECT value FROM json_each(?))', list]
    ])
  }

  const full = w.stopped?.why === 'full'
  if (full !== Boolean(account.full) && !account.broken && (full || did)) await keep(db, 'filing', { ...account, full })
  const left = await db.first(`SELECT COUNT(*) AS n FROM drive_saves WHERE ${PENDING}`)
  return { did, more: left.n > 0 && w.stopped?.more !== false }
}

// How one review's filing stands, for the media team's page.
export const STANDING = `SELECT COUNT(*) AS total, COALESCE(SUM(saved_at IS NOT NULL), 0) AS saved,
  COALESCE(SUM(saved_at IS NULL AND tries >= ${MOST_TRIES}), 0) AS failed,
  (SELECT v.name || ': ' || s.why FROM drive_saves s JOIN versions v ON v.id = s.version_id WHERE s.request_id = ?1 AND s.saved_at IS NULL AND s.tries >= ${MOST_TRIES} LIMIT 1) AS why,
  (SELECT url FROM drive_folders WHERE request_id = ?1) AS url
  FROM drive_saves WHERE request_id = ?1`

export async function standing(db, requestId) {
  const { total, saved, failed, why, url } = await db.first(STANDING, requestId)
  return { total, saved, failed, why, url }
}

// Another go at the ones that didn't take.
export const tryAgain = (db, requestId) => db.run('UPDATE drive_saves SET tries = 0, why = NULL, upload_url = NULL WHERE request_id = ? AND saved_at IS NULL', requestId)

export const WAITING = `SELECT EXISTS (SELECT 1 FROM drive_saves WHERE ${PENDING}) AS n`
