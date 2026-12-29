// Everything the review page asks of the server, in one router. Cloudflare runs it as Pages Functions
// (functions/api and functions/in hand every request here); scripts/serve.mjs runs the same code locally.
//
// env.DB is a D1 database and env.FILES an R2 bucket. env.SETUP_CODE lets the first person in, once.
// The rest of env is optional: the sending services in send.js.

import config from '../review.config.mjs'
import { channels, wording, byHand, deliver } from './send.js'
import { driveReady, driveInfo, folderId, listFolder, fileInfo, fileBody, picture } from './drive.js'
import { loginReady, sendCode, checkCode } from './login.js'
import { pushTo, pushEach, pushEndpoint, pushKeys, vapidKeys, savePush } from './push.js'
import { rawPicture, isRaw, RAW_EXTENSIONS } from './raw.js'
import { filingReady, filingInfo, connectUrl, connected, disconnect, filePass, standing as filingStanding, tryAgain, WAITING } from './filing.js'
import { claudeReady, checkPhotos, sameMoments, MOST } from './alike.js'
import { claudeKeyInfo, saveClaudeKey, dropClaudeKey, withClaudeKey } from './keys.js'
import { clipRoutes, clipsComing, computerIn, computersNow, stillFilling, tidyClips } from './clips.js'
import {
  json, redirect, plain, Fail, fail, now, id, secret, sha256, cookie, text, number, fraction, database, counted, countWords, firstName, CURRENT
} from './util.js'

const COOKIE = 'tlc'
const SESSION_SECONDS = 400 * 24 * 3600
const DAY = 24 * 3600 * 1000
// Files go up in parts this size: under any upload limit Cloudflare has, over R2's 5 MB smallest part.
const PART = 8 * 1024 * 1024
const MAX_PART = 12 * 1024 * 1024
const MAX_PREVIEW = 12 * 1024 * 1024
const MAX_VOICE = 12 * 1024 * 1024
const MAX_JSON = 64 * 1024

// Shown inline in the page. Anything else is offered as a download, so an uploaded web page can't run here.
const INLINE = /^(image\/(jpeg|png|gif|webp|avif|heic|heif)|video\/(mp4|quicktime|webm|x-m4v)|audio\/[\w.+-]+|application\/pdf)$/i

// Camera RAW files, by name (the page makes their pictures from the JPEG inside; see public/js/upload.js).
const RAW_NAME = RAW_EXTENSIONS.map((ext) => `lower(v.name) LIKE '%.${ext}'`).join(' OR ')

// Who may ask: anyone ('public'), anyone signed in, the media team, a computer connected on the Clips page
// ('computer', server/clips.js), or either of those last two for sending files up ('sender').
const routes = []
function route(method, path, run, who = 'signed') {
  const re = new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[^/]+)')}/?$`)
  routes.push({ method, re, run, who })
}

export async function handle(request, env = {}, ctx = {}) {
  const url = new URL(request.url)
  try {
    let matched = false
    for (const r of routes) {
      const m = r.re.exec(url.pathname)
      if (!m) continue
      matched = true
      if (r.method !== request.method && !(r.method === 'GET' && request.method === 'HEAD')) continue
      if (request.method !== 'GET' && request.method !== 'HEAD') sameSite(request, url)
      const db = await database(env)
      const me = (r.who !== 'computer' && (await signedIn(request, db))) || (['computer', 'sender'].includes(r.who) && (await computerIn(request, db))) || null
      if (r.who === 'computer' && !me) fail(401, 'not-connected', 'This computer isn’t connected any more. Press Open Cutalong on the Clips page to connect it again.')
      if (r.who !== 'public' && !me) fail(401, 'signed-out', 'You’re signed out. Sign in with your email.')
      if ((r.who === 'team' && me.role !== 'team') || (r.who === 'sender' && me.role === 'pastor')) fail(403, 'team-only', 'Only the media team can do that.')
      const params = Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]))
      return await r.run({ request, env, ctx, url, params, db, me })
    }
    if (matched) return json({ ok: false, error: 'method', message: 'That isn’t something this address does.' }, 405)
    return json({ ok: false, error: 'not-found', message: 'There’s nothing at this address.' }, 404)
  } catch (error) {
    if (error instanceof Fail) return json({ ok: false, error: error.code, message: error.message }, error.status)
    // Never the key in a sign-in link or a link to what's approved: whoever reads the log could open it.
    const where = url.pathname.replace(/^(\/in|\/api\/shared)\/[^/]+/, '$1/…')
    console.error(`review: ${request.method} ${where} failed (${error?.stack || error})`)
    return json({ ok: false, error: 'broken', message: 'Something went wrong and nothing was saved. Try again in a minute.' }, 500)
  }
}

// A write must come from this page, not from another site that happens to have the cookie.
function sameSite(request, url) {
  const origin = request.headers.get('Origin')
  if (origin && origin !== url.origin) fail(403, 'cross-site', 'Use the review page itself for that.')
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') fail(403, 'cross-site', 'Use the review page itself for that.')
}

async function body(request, max = MAX_JSON) {
  if (!/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) {
    fail(415, 'not-json', 'The page sent something it shouldn’t have. Reload it and try again.')
  }
  if (Number(request.headers.get('Content-Length')) > max) fail(413, 'too-large', 'That was too long to save.')
  const raw = await request.text()
  if (raw.length > max) fail(413, 'too-large', 'That was too long to save.')
  try {
    const data = JSON.parse(raw || '{}')
    return data && typeof data === 'object' ? data : {}
  } catch {
    fail(400, 'not-json', 'The page sent something it shouldn’t have. Reload it and try again.')
  }
}

async function bytes(request, max) {
  const declared = Number(request.headers.get('Content-Length'))
  if (declared > max) fail(413, 'too-large', 'That part is larger than the page sends.')
  // Counted as it arrives, so one that doesn't say its size, or lies about it, is let go at the limit.
  const chunks = []
  let size = 0
  const reader = request.body?.getReader()
  for (let got = await reader?.read(); got && !got.done; got = await reader.read()) {
    size += got.value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => {})
      fail(413, 'too-large', 'That part is larger than the page sends.')
    }
    chunks.push(got.value)
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    all.set(chunk, at)
    at += chunk.byteLength
  }
  return all.buffer
}

function files(env) {
  if (!env.FILES) fail(503, 'no-storage', 'The review page isn’t connected to its file storage yet. The README says how.')
  return env.FILES
}

// ---------- Who is asking ----------

async function signedIn(request, db) {
  const token = cookie(request, COOKIE)
  if (!token || token.length > 128) return null
  const hash = await sha256(token)
  const row = await db.first(
    `SELECT p.id, p.name, p.role, p.phone, p.email, s.seen_at AS session_seen
     FROM sessions s JOIN people p ON p.id = s.person_id
     WHERE s.hash = ? AND p.removed_at IS NULL`,
    hash
  )
  if (!row) return null
  if (Date.now() - Date.parse(row.session_seen) > 3600 * 1000) {
    const at = now()
    await db.batch([
      ['UPDATE sessions SET seen_at = ? WHERE hash = ?', at, hash],
      ['UPDATE people SET seen_at = ? WHERE id = ?', at, row.id]
    ])
  }
  return { id: row.id, name: row.name, role: row.role, phone: row.phone, email: row.email, token, hash }
}

function sessionCookie(url, token, maxAge = SESSION_SECONDS) {
  const secure = url.protocol === 'https:' ? '; Secure' : ''
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`
}

async function startSession(db, personId, request) {
  const token = secret()
  const at = now()
  await db.batch([
    ['INSERT INTO sessions (hash, person_id, created_at, seen_at, device) VALUES (?, ?, ?, ?, ?)',
      await sha256(token), personId, at, at, device(request)],
    ['UPDATE people SET seen_at = ? WHERE id = ?', at, personId]
  ])
  return token
}

// "iPhone", "Android phone", "Mac": enough for the team to recognise which device is signed in.
function device(request) {
  const ua = request.headers.get('User-Agent') || ''
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet'
  if (/Macintosh/.test(ua)) return 'Mac'
  if (/Windows/.test(ua)) return 'Windows computer'
  if (/CrOS/.test(ua)) return 'Chromebook'
  return 'Computer'
}

async function makeLink(db, url, person, { to = '/', by = null } = {}) {
  const key = secret()
  await db.run(
    'INSERT INTO links (hash, person_id, made_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    await sha256(key), person.id, by, now(), new Date(Date.now() + config.linkDays * DAY).toISOString()
  )
  return `${url.origin}/in/${key}${to && to !== '/' ? `?to=${encodeURIComponent(to)}` : ''}`
}

// Where a sign-in link may go afterwards: only somewhere on this site. The address is read the way a browser
// reads it (which ignores tabs and treats \ as /), so nothing that looks like a path here can lead elsewhere.
function safePath(value, origin) {
  if (typeof value !== 'string' || !value.startsWith('/') || /[\x00-\x20\\]/.test(value)) return '/'
  try {
    const u = new URL(value, origin)
    if (u.origin !== origin || u.pathname.startsWith('/in/')) return '/'
    return u.pathname + u.search + u.hash
  } catch {
    return '/'
  }
}

const person = (p) => p && { id: p.id, name: p.name, role: p.role, phone: p.phone || '', email: p.email || '' }

// ---------- Signing in ----------

// The link in a text or email. Opening it signs this phone in and goes where the link points.
route('GET', '/in/:key', async ({ request, url, params, db }) => {
  const to = safePath(url.searchParams.get('to'), url.origin)
  const hash = await sha256(params.key)
  const link = await db.first(
    `SELECT l.person_id, l.expires_at, l.made_by, l.used_at FROM links l JOIN people p ON p.id = l.person_id
     WHERE l.hash = ? AND p.removed_at IS NULL`,
    hash
  )
  const me = await signedIn(request, db)
  const once = link?.made_by === HOME_SCREEN
  const old = () => (me ? redirect(to) : redirect('/?link=old'))
  // An old link on a phone that is already signed in still goes where it pointed.
  if (!link || Date.parse(link.expires_at) < Date.now() || (once && link.used_at)) return old()
  if (once) {
    // Kept for the Home Screen: Safari reloading the page it was made on doesn't use it up.
    if (me && me.id === link.person_id) return redirect(to)
    const used = await db.run('UPDATE links SET used_at = ? WHERE hash = ? AND used_at IS NULL', now(), hash)
    if (!used.meta?.changes) return old()
    // The Home Screen copy is signed in now; any other such link made for them (the page reloaded, or the link
    // was shared by mistake from the Share sheet) stops working.
    await db.run('DELETE FROM links WHERE person_id = ? AND made_by = ? AND used_at IS NULL', link.person_id, HOME_SCREEN)
  } else {
    await db.run('UPDATE links SET used_at = ? WHERE hash = ?', now(), hash)
  }
  if (me && me.id === link.person_id) return redirect(to)
  const token = await startSession(db, link.person_id, request)
  return redirect(to, { 'Set-Cookie': sessionCookie(url, token) })
}, 'public')

// iPhones allow notifications only from a page on the Home Screen, and a page added there starts signed out. So
// the page is added with a sign-in link as its address, good once and for three hours: opened from the Home
// Screen the first time, it signs the pastor in there without another emailed code. Later it just opens.
const HOME_SCREEN = 'home-screen'
const HOME_SCREEN_HOURS = 1

route('POST', '/api/home-screen-link', async ({ db, me }) => {
  const key = secret()
  await db.run(
    'INSERT INTO links (hash, person_id, made_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    await sha256(key), me.id, HOME_SCREEN, now(), new Date(Date.now() + HOME_SCREEN_HOURS * 3600 * 1000).toISOString()
  )
  return json({ ok: true, path: `/in/${key}` })
})

// The app's manifest, starting at that link, for an iPhone that takes the Home Screen address from it.
route('GET', '/api/manifest', async ({ url }) => {
  const start = url.searchParams.get('start') || '/'
  return new Response(JSON.stringify({
    id: '/',
    name: `${config.church} Media review`,
    short_name: `${config.church} Review`,
    start_url: /^\/in\/[\w-]{43}$/.test(start) ? start : '/',
    scope: '/',
    display: 'standalone',
    background_color: '#f9f9fa',
    theme_color: '#f9f9fa',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }
    ]
  }), { headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-store' } })
}, 'public')

route('GET', '/api/me', async ({ env, ctx, url, db, me }) => {
  const nobody = me ? false : !(await db.first('SELECT id FROM people WHERE removed_at IS NULL LIMIT 1'))
  // Anyone opening the page is a chance to send the day's reminders, if they're due.
  await background(ctx, remindersDue(env, db, url.origin))
  // How many of their phones have notifications on, and the media team's time zone, in one trip to the database.
  let alerts = 0
  let zone = null
  let folders = 0
  let filing = null
  let waiting = false
  let claude = false
  if (me) {
    const [[counted], [stored], [links], drive, [filings]] = (await db.batch([
      ['SELECT COUNT(*) AS n FROM push_subs WHERE person_id = ?', me.id],
      ["SELECT value FROM settings WHERE key = 'time_zone'"],
      ['SELECT COUNT(*) AS n FROM folders'],
      ["SELECT key, value FROM settings WHERE key IN ('filing', 'filing_root', 'claude_key')"],
      [WAITING]
    ])).map((r) => r.results || [])
    alerts = counted.n
    folders = links.n
    const saved = Object.fromEntries(drive.map((row) => [row.key, JSON.parse(row.value)]))
    if (me.role === 'team') {
      filing = filingInfo(env, saved.filing, saved.filing_root)
      claude = Boolean(saved.claude_key) || claudeReady(env)
    }
    waiting = Boolean(filings.n && saved.filing && !saved.filing.broken && filingReady(env))
    zone = stored?.value && zoneOk(stored.value) ? stored.value : config.timeZone
  }
  return json(
    {
      ok: true,
      me: person(me),
      church: config.church,
      team: config.team,
      can: { ...channels(env), login: loginReady(env) },
      setup: nobody,
      maxUploadMB: config.maxUploadMB,
      maxVoiceSeconds: config.maxVoiceSeconds,
      keepDays: config.keepDays,
      // Whether Google Drive folders can be brought in, and the address to share them with.
      drive: me?.role === 'team' ? driveInfo(env) : null,
      // Whether Claude can say which near-identical photos are the same moment (an Anthropic key is set).
      claude,
      // The key a phone needs to turn on notifications, how many of this person's phones have, and whether they
      // must before going on.
      push: me ? { key: (await vapidKeys(db)).publicKey } : null,
      alerts,
      // How many folder links there are: a pastor's page only shows Folders once there's one to open.
      folders,
      // Saving approved photos to the team's Drive: how it's set up (for the team), and whether there's some left to do,
      // which any open page helps along.
      filing,
      filingLeft: waiting,
      mustNotify: Boolean(config.requireNotifications && me?.role === 'pastor'),
      // The media team's time zone as the page has it, so their browser can correct it.
      timeZone: me?.role === 'team' ? zone : null
    },
    200,
    // Each visit keeps the phone signed in for another 400 days.
    me ? { 'Set-Cookie': sessionCookie(url, me.token) } : {}
  )
}, 'public')

// Wrong guesses, counted for the connection they came from (Cloudflare says which), so one stranger guessing
// slows down only themselves. `most` is how many in fifteen minutes; `all` caps everyone together.
const who = (request) => request.headers.get('CF-Connecting-IP') || 'here'
async function guessesLeft(db, request, kind, { most, all = Infinity }) {
  const since = new Date(Date.now() - 15 * 60 * 1000).toISOString()
  const [[mine], [everyone]] = (await db.batch([
    ['SELECT COUNT(*) AS n FROM guesses WHERE kind = ? AND who = ? AND at > ?', kind, who(request), since],
    ['SELECT COUNT(*) AS n FROM guesses WHERE kind = ? AND at > ?', kind, since]
  ])).map((r) => r.results || [])
  return mine.n < most && everyone.n < all
}
async function wrongGuess(db, request, kind) {
  await db.batch([
    ['INSERT INTO guesses (kind, who, at) VALUES (?, ?, ?)', kind, who(request), now()],
    ['DELETE FROM guesses WHERE at < ?', new Date(Date.now() - DAY).toISOString()]
  ])
}

// The setup code, checked slowly: after five wrong ones in fifteen minutes from one connection (or fifty from
// everywhere) it refuses for a while, so it can't be guessed by trying.
async function checkSetupCode(env, db, request, given) {
  if (!env.SETUP_CODE) fail(503, 'no-code', 'Add SETUP_CODE to the Cloudflare project first. The README says how.')
  if (!(await guessesLeft(db, request, 'setup', { most: 5, all: 50 }))) {
    fail(429, 'slow-down', 'That was the wrong code too many times. Wait 15 minutes, then try again.')
  }
  if ((await sha256(text(given))) !== (await sha256(String(env.SETUP_CODE).trim()))) {
    await wrongGuess(db, request, 'setup')
    fail(403, 'wrong-code', 'That isn’t the setup code. It’s the SETUP_CODE in the Cloudflare project’s settings.')
  }
}

// The very first person in: the media team lead, with the code set in Cloudflare.
route('POST', '/api/setup', async ({ request, env, url, db }) => {
  const data = await body(request)
  if (await db.first('SELECT id FROM people WHERE removed_at IS NULL LIMIT 1')) {
    fail(409, 'set-up', 'The review page is already set up. Ask the media team for a link.')
  }
  await checkSetupCode(env, db, request, data.code)
  const fields = personFields(data)
  const pid = id()
  await db.run(
    'INSERT INTO people (id, name, role, phone, email, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    pid, fields.name, 'team', fields.phone, fields.email, now()
  )
  const token = await startSession(db, pid, request)
  return json({ ok: true, me: { id: pid, ...fields, role: 'team' } }, 200, { 'Set-Cookie': sessionCookie(url, token) })
}, 'public')

// ---------- Signing in with an email address and a code ----------

async function personByEmail(db, given) {
  const email = text(given, 200).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'email', 'Type your whole email address, like name@example.com.')
  return db.first('SELECT id, name, role, phone, email FROM people WHERE removed_at IS NULL AND email = ? ORDER BY created_at LIMIT 1', email)
}

const noLogin = () => fail(503, 'no-login', `Signing in with a code isn’t set up yet. Use the link ${config.team} sent you.`)

route('POST', '/api/login/start', async ({ request, env, db }) => {
  if (!loginReady(env)) noLogin()
  const data = await body(request)
  if (!(await guessesLeft(db, request, 'email', { most: 20 }))) {
    fail(429, 'slow-down', 'Too many emails tried. Wait 15 minutes, then try again.')
  }
  const p = await personByEmail(db, data.email)
  if (!p) {
    await wrongGuess(db, request, 'email')
    fail(404, 'not-on-list', `That email isn’t on ${config.team}’s list. Check it, or ask ${config.team} to add it.`)
  }
  await sendCode(env, db, p)
  return json({ ok: true })
}, 'public')

route('POST', '/api/login/check', async ({ request, env, url, db }) => {
  if (!loginReady(env)) noLogin()
  const data = await body(request)
  const code = text(data.code, 20).replace(/\D/g, '')
  if (code.length !== 6) fail(400, 'no-code', 'Type the 6-digit code from the email.')
  const p = await personByEmail(db, data.email)
  if (!p) fail(404, 'not-on-list', `That email isn’t on ${config.team}’s list.`)
  await checkCode(db, p, code)
  const token = await startSession(db, p.id, request)
  return json({ ok: true, me: person(p) }, 200, { 'Set-Cookie': sessionCookie(url, token) })
}, 'public')

// A media team member without a link (a new phone, a cleared browser, the only one on the team) signs back in
// with the setup code. With more than one on the team, their mobile number or email says which one they are.
route('POST', '/api/recover', async ({ request, env, url, db }) => {
  const data = await body(request)
  await checkSetupCode(env, db, request, data.code)
  const team = await db.all("SELECT id, name, role, phone, email FROM people WHERE role = 'team' AND removed_at IS NULL ORDER BY created_at")
  if (!team.length) fail(409, 'not-set-up', 'Nobody is set up yet. Reload the page to set it up.')
  const given = text(data.contact, 200)
  const digits = given.replace(/\D/g, '')
  const match = given && team.find((p) => (given.includes('@')
    ? (p.email || '').toLowerCase() === given.toLowerCase()
    : digits.length >= 7 && (p.phone || '').replace(/\D/g, '').endsWith(digits.slice(-10))))
  const who = match || (team.length === 1 ? team[0] : null)
  if (!who) fail(400, 'which', 'More than one person is on the media team. Type your mobile number or email the way it is in Settings.')
  const token = await startSession(db, who.id, request)
  return json({ ok: true, me: person(who) }, 200, { 'Set-Cookie': sessionCookie(url, token) })
}, 'public')

route('POST', '/api/signout', async ({ url, db, me }) => {
  await db.run('DELETE FROM sessions WHERE hash = ?', me.hash)
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(url, '', 0) })
})

// ---------- Notifications on a phone ----------

// Work that shouldn't hold up the answer: Cloudflare finishes it after replying. Locally and in tests it's
// done before replying, so what it does can be seen straight away.
async function background(ctx, promise) {
  const safe = Promise.resolve(promise).catch((error) => console.error(`review: background work failed (${error?.stack || error})`))
  if (ctx.waitUntil) ctx.waitUntil(safe)
  else await safe
}

// This phone turned notifications on: remember it for whoever is signed in, and say hello on it.
route('POST', '/api/push', async ({ request, env, ctx, db, me }) => {
  const data = await body(request)
  const endpoint = pushEndpoint(env, data.endpoint)
  const keys = pushKeys(data.keys)
  if (!endpoint || !keys) fail(400, 'push', 'This browser’s notifications can’t be used here. Try Chrome or Safari.')
  const known = await db.first('SELECT person_id FROM push_subs WHERE endpoint = ?', endpoint)
  await savePush(db, me, endpoint, keys, device(request))
  if (data.hello && known?.person_id !== me.id) {
    await background(ctx, pushTo(env, db, new Map([[me.id, {
      title: 'Notifications are on',
      body: me.role === 'team' ? 'You’ll hear here when a pastor finishes a review.' : `You’ll hear here when ${config.team} has something for you to look at.`,
      url: '/', tag: 'hello'
    }]])))
  }
  return json({ ok: true })
})

// A test notification to every phone this person has them on for, saying what each push service answered.
route('POST', '/api/push/test', async ({ env, db, me }) => {
  const results = await pushEach(env, db, new Map([[me.id, {
    title: 'Test notification', body: 'Notifications work on this phone.', url: '/', tag: 'test'
  }]]))
  return json({ ok: true, results: results.map(({ device, host, ok, status, said }) => ({ device, host, ok, status, said })) })
})

route('POST', '/api/push/off', async ({ request, db, me }) => {
  const data = await body(request)
  await db.run('DELETE FROM push_subs WHERE endpoint = ? AND person_id = ?', text(data.endpoint, 1000), me.id)
  return json({ ok: true })
})

// ---------- Reminders every day ----------

const zoneOk = (zone) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch {
    return false
  }
}
async function timeZone(db) {
  const zone = (await db.first("SELECT value FROM settings WHERE key = 'time_zone'"))?.value
  return zone && zoneOk(zone) ? zone : config.timeZone
}

// The media team's browser says where they are, so reminders go out in the morning there.
route('POST', '/api/time-zone', async ({ request, db }) => {
  const zone = text((await body(request)).timeZone, 80)
  if (!zoneOk(zone)) fail(400, 'time-zone', 'That isn’t a time zone.')
  await db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('time_zone', ?)", zone)
  return json({ ok: true })
}, 'team')

// Everyone asked who hasn't finished hears again once a day: a notification on their phone, or an email when
// they haven't turned notifications on. Only between config.remindFrom and config.remindUntil o'clock in the
// media team's time zone, for config.remindDays days after the review went out, and never twice within 20 hours.
// It runs whenever someone opens the page and whenever the reminder clock knocks (README), but does the work at
// most once every ten minutes, whoever asks.
async function remindersDue(env, db, origin, { filing = true } = {}) {
  const claimed = await db.run(
    `INSERT INTO settings (key, value) VALUES ('reminded_at', ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE settings.value < ?`,
    now(), new Date(Date.now() - 10 * 60 * 1000).toISOString()
  )
  if (!claimed?.meta?.changes) return 0
  // Old reviews go first, whatever the hour, so nobody is reminded about one that's about to go.
  try {
    await tidyOld(env, db)
    await tidyClips(env, db, files)
    await pictureRawBacklog(env, db)
    // Fewer questions for Google than usual: the reminders need some of this request's share.
    if (filing) await filePass(env, db, env.FILES, { calls: 18, ms: 12000 })
  } catch (error) {
    console.error(`review: background work failed (${error?.stack || error})`)
  }
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: await timeZone(db), hour: 'numeric', hourCycle: 'h23' }).format(new Date()))
  if (hour < config.remindFrom || hour >= config.remindUntil) return 0
  const due = await db.all(
    `SELECT rv.request_id, r.title, p.id, p.name, p.role, p.phone, p.email
     FROM reviewers rv
     JOIN requests r ON r.id = rv.request_id AND r.archived_at IS NULL AND r.sent_at > ?
     JOIN people p ON p.id = rv.person_id AND p.removed_at IS NULL
     WHERE rv.finished_at IS NULL AND rv.told_at IS NOT NULL AND rv.told_at < ?
     ORDER BY r.sent_at`,
    new Date(Date.now() - config.remindDays * DAY).toISOString(), new Date(Date.now() - 20 * 3600 * 1000).toISOString()
  )
  // One reminder per person, however many reviews wait for them; a dozen people a time keeps within what one
  // request may send, and anyone left over is reminded ten minutes later.
  const people = new Map()
  for (const row of due) {
    if (!people.has(row.id)) {
      if (people.size >= 12) continue
      people.set(row.id, { person: row, reviews: [] })
    }
    people.get(row.id).reviews.push({ id: row.request_id, title: row.title })
  }
  if (!people.size) return 0
  const notes = new Map()
  for (const { person: p, reviews } of people.values()) {
    const one = reviews.length === 1
    notes.set(p.id, {
      title: one ? `Still waiting: ${reviews[0].title || 'photos and videos'}` : `${reviews.length} reviews are waiting for you`,
      body: one ? `${config.team} is waiting for your answers. Tap to open it.` : reviews.map((r) => r.title || 'Photos and videos').join(' · '),
      url: one ? `/r/${reviews[0].id}` : '/',
      tag: 'reminder'
    })
  }
  const pushed = await pushTo(env, db, notes)
  const at = now()
  const writes = []
  for (const { person: p, reviews } of people.values()) {
    for (const r of reviews) writes.push(['UPDATE reviewers SET told_at = ? WHERE request_id = ? AND person_id = ?', at, r.id, p.id])
    if (pushed.has(p.id) || !(p.email || p.phone)) continue
    const key = secret()
    const to = reviews.length === 1 ? `/r/${reviews[0].id}` : '/'
    writes.push([
      'INSERT INTO links (hash, person_id, made_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
      await sha256(key), p.id, 'reminder', at, new Date(Date.now() + config.linkDays * DAY).toISOString()
    ])
    const link = `${origin}/in/${key}${to === '/' ? '' : `?to=${encodeURIComponent(to)}`}`
    const message = reviews.length === 1
      ? wording('reminder', { person: p, url: link, title: reviews[0].title })
      : wording('reminders', { person: p, url: link, titles: reviews.map((r) => r.title) })
    await deliver(env, p, message)
  }
  await db.batch(writes)
  return people.size
}

// For the reminder clock: a Cloudflare Worker that knocks here every hour (README). Safe for anyone to call,
// since it only sends what's due, and files only what's waiting for Drive. `more` asks the clock to knock again.
route('POST', '/api/daily', async ({ env, url, db }) => {
  await remindersDue(env, db, url.origin, { filing: false })
  const { more } = await filePass(env, db, env.FILES, { calls: 18 })
  return json({ ok: true, more })
}, 'public')

// ---------- People ----------

function personFields(data, { partial = false } = {}) {
  const out = {}
  if (!partial || 'name' in data) {
    out.name = text(data.name, 80)
    if (!out.name) fail(400, 'no-name', 'Write a name first.')
  }
  if (!partial || 'phone' in data) {
    out.phone = text(data.phone, 40)
    if (out.phone && out.phone.replace(/\D/g, '').length < 7) fail(400, 'phone', 'That phone number looks too short.')
  }
  if (!partial || 'email' in data) {
    out.email = text(data.email, 200).toLowerCase()
    if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) fail(400, 'email', 'That email address looks incomplete.')
  }
  if (!partial || 'role' in data) {
    out.role = data.role === 'team' ? 'team' : 'pastor'
  }
  return out
}

route('GET', '/api/people', async ({ db }) => {
  const people = await db.all(
    `SELECT p.id, p.name, p.role, p.phone, p.email, p.created_at, p.seen_at,
       (SELECT COUNT(*) FROM sessions s WHERE s.person_id = p.id) AS devices,
       (SELECT GROUP_CONCAT(DISTINCT s.device) FROM sessions s WHERE s.person_id = p.id) AS device_names,
       (SELECT COUNT(*) FROM push_subs ps WHERE ps.person_id = p.id) AS alerts
     FROM people p WHERE p.removed_at IS NULL ORDER BY p.role DESC, p.name COLLATE NOCASE`
  )
  return json({ ok: true, people })
}, 'team')

// Each person signs in with their own email, so two people on the list can't share one.
async function emailFree(db, email, except = '') {
  if (!email) return
  const other = await db.first('SELECT name FROM people WHERE removed_at IS NULL AND email = ? AND id != ?', email, except)
  if (other) fail(409, 'email-taken', `${other.name} already has that email. Each person needs their own to sign in.`)
}

route('POST', '/api/people', async ({ request, db }) => {
  const fields = personFields(await body(request))
  await emailFree(db, fields.email)
  const pid = id()
  await db.run(
    'INSERT INTO people (id, name, role, phone, email, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    pid, fields.name, fields.role, fields.phone, fields.email, now()
  )
  return json({ ok: true, person: { id: pid, ...fields } })
}, 'team')

async function findPerson(db, pid) {
  const p = await db.first('SELECT id, name, role, phone, email FROM people WHERE id = ? AND removed_at IS NULL', pid)
  if (!p) fail(404, 'no-person', 'That person isn’t on the list any more.')
  return p
}

async function teamLeft(db, without) {
  const row = await db.first("SELECT COUNT(*) AS n FROM people WHERE role = 'team' AND removed_at IS NULL AND id != ?", without)
  return row.n
}

route('PATCH', '/api/people/:id', async ({ request, db, params }) => {
  const p = await findPerson(db, params.id)
  const fields = personFields(await body(request), { partial: true })
  if ('email' in fields) await emailFree(db, fields.email, p.id)
  if (fields.role === 'pastor' && p.role === 'team' && (await teamLeft(db, p.id)) === 0) {
    fail(409, 'last-team', 'Someone has to stay on the media team. Add another team member first.')
  }
  const next = { ...p, ...fields }
  await db.batch([
    ['UPDATE people SET name = ?, role = ?, phone = ?, email = ? WHERE id = ?', next.name, next.role, next.phone, next.email, p.id],
    // Off the media team, the links they gave out to what's approved stop, as they do for someone who's left.
    ...(next.role === 'team' ? [] : [['DELETE FROM shares WHERE made_by = ?', p.id]])
  ])
  return json({ ok: true, person: person(next) })
}, 'team')

route('DELETE', '/api/people/:id', async ({ db, params, me }) => {
  const p = await findPerson(db, params.id)
  if (p.id === me.id) fail(409, 'yourself', 'You can’t remove yourself. Ask another team member.')
  await db.batch([
    ['UPDATE people SET removed_at = ? WHERE id = ?', now(), p.id],
    ['DELETE FROM sessions WHERE person_id = ?', p.id],
    ['DELETE FROM links WHERE person_id = ?', p.id],
    ['DELETE FROM login_codes WHERE person_id = ?', p.id],
    ['DELETE FROM push_subs WHERE person_id = ?', p.id],
    // The computers they connected, and any code not used yet. A sermon one was on goes to another once it's gone quiet.
    ['UPDATE computers SET removed_at = ? WHERE added_by = ? AND removed_at IS NULL', now(), p.id],
    ['DELETE FROM computer_codes WHERE made_by = ?', p.id],
    // And the links they gave out to what's approved.
    ['DELETE FROM shares WHERE made_by = ?', p.id]
  ])
  return json({ ok: true })
}, 'team')

// A sign-in link for someone, to send now or by hand.
route('POST', '/api/people/:id/link', async ({ request, env, url, db, params, me }) => {
  const data = await body(request)
  const p = await findPerson(db, params.id)
  const link = await makeLink(db, url, p, { by: me.id })
  const message = wording('invite', { person: p, url: link })
  const sent = data.send ? await deliver(env, p, message) : null
  return json({ ok: true, url: link, sent, ...byHand(p, message) })
}, 'team')

// Signs someone out on every phone and computer, and stops every link they were sent.
route('POST', '/api/people/:id/signout', async ({ url, db, params, me }) => {
  const p = await findPerson(db, params.id)
  await db.batch([
    ['DELETE FROM sessions WHERE person_id = ?', p.id],
    ['DELETE FROM links WHERE person_id = ?', p.id],
    ['DELETE FROM push_subs WHERE person_id = ?', p.id]
  ])
  return json({ ok: true }, 200, p.id === me.id ? { 'Set-Cookie': sessionCookie(url, '', 0) } : {})
}, 'team')

// ---------- Folders ----------

// Links to the team's own folders: raw footage, raw photos, the approved and the edited ones. Everyone signed in
// sees them; the media team keeps them.
const MOST_FOLDERS = 60

// A pasted link, made safe to open: https only, and a Drive address that names one of the paster's own Google
// accounts (/drive/u/1/) without it, since on someone else's phone that opens the wrong account.
export function folderUrl(given) {
  const bad = () => fail(400, 'not-a-link', 'That doesn’t look like a link. In Google Drive, open the folder, tap Share, then Copy link.')
  let typed = text(given, 2000)
  if (!typed || /\s/.test(typed)) bad()
  if (/^[\w-]+(\.[\w-]+)+([/?#]|$)/.test(typed)) typed = `https://${typed}`
  let url
  try {
    url = new URL(typed)
  } catch {
    bad()
  }
  if (url.protocol === 'http:') url.protocol = 'https:'
  if (url.protocol !== 'https:' || !url.hostname.includes('.') || url.username || url.password) bad()
  if (url.hostname === 'drive.google.com') url.pathname = url.pathname.replace(/^\/drive\/u\/\d+\//, '/drive/')
  return url.href
}

function folderName(given) {
  const name = text(given, 80)
  if (!name) fail(400, 'no-name', 'Give the folder a name, like Raw photos.')
  return name
}

route('GET', '/api/folders', async ({ db }) => {
  const folders = await db.all('SELECT id, name, url, updated_at FROM folders ORDER BY created_at, rowid')
  return json({ ok: true, folders: folders.map((f) => ({ id: f.id, name: f.name, url: f.url, updatedAt: f.updated_at })) })
})

route('POST', '/api/folders', async ({ request, db, me }) => {
  const data = await body(request)
  const name = folderName(data.name)
  const url = folderUrl(data.url)
  if ((await db.first('SELECT COUNT(*) AS n FROM folders')).n >= MOST_FOLDERS) fail(409, 'too-many', `That’s ${MOST_FOLDERS} folders already. Remove one you don’t need first.`)
  const fid = id()
  const at = now()
  await db.run('INSERT INTO folders (id, name, url, added_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', fid, name, url, me.id, at, at)
  return json({ ok: true, folder: { id: fid, name, url, updatedAt: at } })
}, 'team')

async function findFolder(db, fid) {
  const f = await db.first('SELECT id, name, url FROM folders WHERE id = ?', fid)
  if (!f) fail(404, 'no-folder', 'That folder isn’t on the list any more.')
  return f
}

route('PATCH', '/api/folders/:id', async ({ request, db, params }) => {
  const f = await findFolder(db, params.id)
  const data = await body(request)
  const name = 'name' in data ? folderName(data.name) : f.name
  const url = 'url' in data ? folderUrl(data.url) : f.url
  const at = now()
  await db.run('UPDATE folders SET name = ?, url = ?, updated_at = ? WHERE id = ?', name, url, at, f.id)
  return json({ ok: true, folder: { id: f.id, name, url, updatedAt: at } })
}, 'team')

// Takes the link off the page. The folder itself, in Drive, isn't touched.
route('DELETE', '/api/folders/:id', async ({ db, params }) => {
  const f = await findFolder(db, params.id)
  await db.run('DELETE FROM folders WHERE id = ?', f.id)
  return json({ ok: true })
}, 'team')

// ---------- Saving approved photos to Drive ----------

// Off to Google to say yes.
route('POST', '/api/filing/connect', async ({ env, url, db, me }) => json({ ok: true, url: await connectUrl(env, db, me, url.origin) }), 'team')

// And back again, in the person's own browser, so it answers with a page to go to rather than data.
route('GET', '/api/filing/back', async ({ env, url, db, me }) => {
  if (me?.role !== 'team') return redirect('/')
  return redirect(`/folders?drive=${await connected(env, db, me, url.origin, url.searchParams)}`)
}, 'public')

route('DELETE', '/api/filing', async ({ env, db }) => {
  await disconnect(env, db)
  return json({ ok: true })
}, 'team')

// Any page that's open helps the copying along, a few files at a time. A pastor's too: it says only whether there's more.
route('POST', '/api/filing/more', async ({ env, db }) => {
  const { did, more } = await filePass(env, db, files(env))
  return json({ ok: true, did, more })
})

// One review's, from its own page: `include` files one finished before Drive was connected, `again` retries.
route('POST', '/api/requests/:id/filing', async ({ request, env, db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  const data = await body(request)
  if (data.again) await tryAgain(db, r.id)
  const { did, more } = await filePass(env, db, files(env), { only: r.id, include: Boolean(data.include) })
  return json({ ok: true, did, more, filing: await filingStanding(db, r.id) })
}, 'team')

// ---------- Reviews ----------

// Where each review stands, counted by the database rather than here: a Sunday can be a few hundred photos,
// and a Function on Cloudflare's free plan has 10 ms of its own time per request.
async function readSummaries(db, scope, args) {
  const [requests, counts, thumbs, reviewers, notes] = await db.batch([
    [`SELECT r.* FROM requests r WHERE ${scope} ORDER BY COALESCE(r.sent_at, r.created_at) DESC LIMIT 200`, ...args],
    [`SELECT i.request_id, COUNT(*) AS n, SUM(i.kind = 'photo') AS photos, SUM(i.kind = 'video') AS videos,
        SUM(EXISTS (SELECT 1 FROM versions v JOIN decisions d ON d.version_id = v.id AND d.verdict = 'out'
          WHERE v.item_id = i.id AND ${CURRENT})) AS out,
        SUM(EXISTS (SELECT 1 FROM versions v JOIN decisions d ON d.version_id = v.id AND d.verdict = 'out' AND d.skipped = 0
          WHERE v.item_id = i.id AND ${CURRENT})) AS no
      FROM requests r JOIN items i ON i.request_id = r.id WHERE ${scope} GROUP BY i.request_id`, ...args],
    // Four pictures from across the review, not its first four: those are often one moment shot four times.
    [`SELECT request_id, version_id, tall, shape FROM (
        SELECT i.request_id, v.id AS version_id, v.height > v.width * 1.3 AS tall, ROUND(v.width * 1.0 / v.height, 3) AS shape, ROW_NUMBER() OVER (PARTITION BY i.request_id ORDER BY i.position) AS k,
          COUNT(*) OVER (PARTITION BY i.request_id) AS n
        FROM requests r JOIN items i ON i.request_id = r.id JOIN versions v ON v.item_id = i.id AND ${CURRENT} AND v.has_thumb = 1
        WHERE ${scope}) WHERE n <= 4 OR k IN (1, 1 + n / 4, 1 + n / 2, 1 + n * 3 / 4) ORDER BY request_id, k`, ...args],
    [`SELECT rv.request_id, rv.told_at, rv.finished_at, p.id, p.name, p.role,
        COALESCE(SUM(d.verdict = 'approved'), 0) AS approved, COALESCE(SUM(d.verdict = 'changes'), 0) AS changes,
        COALESCE(SUM(d.verdict = 'out' AND d.skipped = 0), 0) AS out, COALESCE(SUM(d.skipped), 0) AS skipped
      FROM requests r JOIN reviewers rv ON rv.request_id = r.id JOIN people p ON p.id = rv.person_id AND p.removed_at IS NULL
      LEFT JOIN items i ON i.request_id = r.id
      LEFT JOIN versions v ON v.item_id = i.id AND ${CURRENT}
      LEFT JOIN decisions d ON d.version_id = v.id AND d.person_id = p.id
      WHERE ${scope} GROUP BY rv.request_id, p.id`, ...args],
    [`SELECT i.request_id, COUNT(*) AS open
      FROM requests r JOIN items i ON i.request_id = r.id JOIN versions v ON v.item_id = i.id AND ${CURRENT}
      JOIN notes n ON n.version_id = v.id AND n.done_at IS NULL WHERE ${scope} GROUP BY i.request_id`, ...args]
  ]).then((results) => results.map((r) => r.results || []))
  const by = (rows) => {
    const map = new Map()
    for (const row of rows) map.set(row.request_id, [...(map.get(row.request_id) || []), row])
    return map
  }
  const countOf = by(counts)
  const thumbsOf = by(thumbs)
  const reviewersOf = by(reviewers)
  const notesOf = by(notes)
  return requests.map((r) => {
    const c = countOf.get(r.id)?.[0] || { n: 0, photos: 0, videos: 0, out: 0, no: 0 }
    const list = (reviewersOf.get(r.id) || [])
      .map((p) => ({
        id: p.id, name: p.name, role: p.role, toldAt: p.told_at, finished: Boolean(p.finished_at),
        approved: p.approved, changes: p.changes, out: p.out, skipped: p.skipped, waiting: c.n - p.approved - p.changes - p.out - p.skipped
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
    return {
      id: r.id,
      title: r.title,
      note: r.note,
      createdAt: r.created_at,
      sentAt: r.sent_at,
      archivedAt: r.archived_at,
      things: countWords(c.n, c.photos, c.videos),
      count: c.n,
      thumbs: (thumbsOf.get(r.id) || []).map((t) => t.version_id),
      tall: (thumbsOf.get(r.id) || []).every((t) => t.tall),
      // How wide the first of them is for its height.
      shape: thumbsOf.get(r.id)?.[0]?.shape || null,
      reviewers: list,
      openNotes: notesOf.get(r.id)?.[0]?.open || 0,
      status: status(r, c, list)
    }
  })
}

// Not sent yet; all of it turned down; someone asked for changes; everyone has sent their answers, with something to go
// out or, for want of an answer, nothing; or waiting.
function status(r, count, reviewers) {
  if (!r.sent_at) return 'draft'
  if (!count.n || !reviewers.length) return 'waiting'
  if (count.no === count.n) return 'out'
  if (reviewers.some((p) => p.changes)) return 'changes'
  // Ready once everyone asked has sent their answers, not just answered them all.
  if (reviewers.every((p) => p.waiting === 0 && p.finished)) return count.out === count.n ? 'skipped' : 'approved'
  return 'waiting'
}

// What the originals take up in storage, and the videos' copies for phones (the small pictures and voice notes add little).
async function storage(db) {
  const { bytes } = await db.first(
    'SELECT (SELECT COALESCE(SUM(size), 0) FROM versions) + (SELECT COALESCE(SUM(size), 0) FROM phone_copies WHERE made_at IS NOT NULL) + (SELECT COALESCE(SUM(file_size), 0) FROM clip_jobs WHERE file_ready = 1) AS bytes'
  )
  return { used: bytes, free: config.freeStorageGB * 1024 ** 3, keepDays: config.keepDays }
}

route('GET', '/api/requests', async ({ url, db, me }) => {
  if (me.role === 'team') {
    // A review started and left empty for a day is tidied away.
    await db.batch([
      [`DELETE FROM requests WHERE sent_at IS NULL AND created_at < ? AND NOT EXISTS (SELECT 1 FROM items i WHERE i.request_id = requests.id)
        AND NOT EXISTS (SELECT 1 FROM uploads u WHERE u.request_id = requests.id)`, new Date(Date.now() - DAY).toISOString()],
      ['DELETE FROM reviewers WHERE NOT EXISTS (SELECT 1 FROM requests r WHERE r.id = reviewers.request_id)']
    ])
    const archived = url.searchParams.get('archived') === '1'
    // A sermon's clips are on the Clips page until they're sent.
    const list = await readSummaries(db, archived ? 'r.archived_at IS NOT NULL'
      : 'r.archived_at IS NULL AND (r.sent_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM clip_jobs j WHERE j.request_id = r.id))', [])
    return json({ ok: true, requests: list, storage: await storage(db) })
  }
  const list = await readSummaries(
    db,
    'r.sent_at IS NOT NULL AND r.archived_at IS NULL AND EXISTS (SELECT 1 FROM reviewers x WHERE x.request_id = r.id AND x.person_id = ?)',
    [me.id]
  )
  // A pastor sees their own progress, not everyone's.
  return json({
    ok: true,
    requests: list.map(({ reviewers, openNotes, ...r }) => {
      const mine = reviewers.find((p) => p.id === me.id) || { approved: 0, changes: 0, out: 0, skipped: 0, waiting: r.count, finished: false }
      return { ...r, mine: { approved: mine.approved, changes: mine.changes, out: mine.out, skipped: mine.skipped, waiting: mine.waiting, finished: mine.finished } }
    })
  })
})

route('POST', '/api/requests', async ({ request, db, me }) => {
  const data = await body(request)
  const rid = id()
  const pastors = await db.all("SELECT id FROM people WHERE role = 'pastor' AND removed_at IS NULL")
  await db.batch([
    ['INSERT INTO requests (id, title, note, created_by, created_at) VALUES (?, ?, ?, ?, ?)', rid, text(data.title, 120), '', me.id, now()],
    // Every pastor is asked by default; the team can take anyone off before sending.
    ...pastors.map((p) => ['INSERT INTO reviewers (request_id, person_id) VALUES (?, ?)', rid, p.id])
  ])
  return json({ ok: true, id: rid })
}, 'team')

async function findRequest(db, rid, me) {
  const r = await db.first('SELECT * FROM requests WHERE id = ?', rid)
  if (r && me.role === 'team') return r
  if (r && r.sent_at && !r.archived_at && (await isReviewer(db, rid, me.id))) return r
  fail(404, 'no-request', 'This review isn’t here any more. The media team may have finished with it.')
}

async function isReviewer(db, rid, pid) {
  return Boolean(await db.first('SELECT 1 AS yes FROM reviewers WHERE request_id = ? AND person_id = ?', rid, pid))
}

route('GET', '/api/requests/:id', async ({ db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  const team = me.role === 'team'
  const asked = await db.first('SELECT finished_at FROM reviewers WHERE request_id = ? AND person_id = ?', r.id, me.id)
  const [items, versions, reviewers, decisions, notes, uploads, sermon, shares] = await db.batch([
    ['SELECT id, kind, position, created_at FROM items WHERE request_id = ? ORDER BY position', r.id],
    [`SELECT v.*, pc.made_at AS phone_made, CASE WHEN pc.tries >= ${MAX_PHONE_TRIES} THEN pc.why END AS phone_why
      FROM versions v JOIN items i ON i.id = v.item_id
      LEFT JOIN phone_copies pc ON pc.version_id = v.id WHERE i.request_id = ? ORDER BY v.number`, r.id],
    [`SELECT rv.told_at, rv.finished_at, p.id, p.name, p.role, p.phone, p.email
      FROM reviewers rv JOIN people p ON p.id = rv.person_id AND p.removed_at IS NULL WHERE rv.request_id = ? ORDER BY p.name COLLATE NOCASE`, r.id],
    [`SELECT d.* FROM decisions d JOIN versions v ON v.id = d.version_id JOIN items i ON i.id = v.item_id WHERE i.request_id = ?`, r.id],
    [`SELECT n.*, p.name AS person_name, p.role AS person_role FROM notes n JOIN versions v ON v.id = n.version_id
      JOIN items i ON i.id = v.item_id JOIN people p ON p.id = n.person_id WHERE i.request_id = ? ORDER BY n.created_at`, r.id],
    ['SELECT id, name, created_at FROM uploads WHERE request_id = ? ORDER BY position', r.id],
    ['SELECT id FROM clip_jobs WHERE request_id = ? OR id = ?', r.id, r.sermon_id],
    ['SELECT COUNT(*) AS n FROM shares WHERE request_id = ?', r.id]
  ]).then((results) => results.map((x) => x.results || []))

  const shapeNote = (n) => ({
    id: n.id, by: { id: n.person_id, name: n.person_name, role: n.person_role }, text: n.text,
    voice: n.voice_type ? { type: n.voice_type, seconds: n.voice_seconds } : null,
    x: n.x, y: n.y, t: n.t, at: n.created_at, done: Boolean(n.done_at), mine: n.person_id === me.id
  })
  // Grouped once, so a review of a few hundred photos is shaped in one pass.
  const group = (rows, key) => {
    const map = new Map()
    for (const row of rows) {
      const list = map.get(row[key])
      if (list) list.push(row)
      else map.set(row[key], [row])
    }
    return map
  }
  const decisionsOf = group(team ? decisions : decisions.filter((d) => d.person_id === me.id), 'version_id')
  const notesOf = group(team ? notes : notes.filter((n) => n.person_id === me.id), 'version_id')
  const versionsOf = group(versions, 'item_id')
  const shapeVersion = (v) => ({
    id: v.id, number: v.number, name: v.name, type: v.type, size: v.size, width: v.width, height: v.height,
    duration: v.duration, view: Boolean(v.has_view), thumb: Boolean(v.has_thumb), at: v.created_at,
    // A video's copy for phones, once it's made; the team also hears why one couldn't be, once it's given up on.
    phone: Boolean(v.phone_made), ...(team && v.phone_why ? { phoneWhy: v.phone_why } : {}),
    decisions: (decisionsOf.get(v.id) || []).map((d) => ({ by: d.person_id, verdict: d.verdict, at: d.at, ...(d.skipped ? { skipped: true } : {}) })),
    notes: (notesOf.get(v.id) || []).map(shapeNote)
  })
  const shaped = items.map((i) => {
    const all = (versionsOf.get(i.id) || []).map(shapeVersion)
    return { id: i.id, kind: i.kind, position: i.position, current: all[all.length - 1], earlier: team ? all.slice(0, -1).reverse() : [] }
  }).filter((i) => i.current)

  const progress = (pid) => {
    const out = { approved: 0, changes: 0, out: 0, skipped: 0, waiting: 0 }
    for (const i of shaped) {
      const d = i.current.decisions.find((x) => x.by === pid)
      out[d?.skipped ? 'skipped' : d?.verdict || 'waiting'] += 1
    }
    return out
  }
  return json({
    ok: true,
    request: {
      id: r.id, title: r.title, note: r.note, createdAt: r.created_at, sentAt: r.sent_at, archivedAt: r.archived_at,
      things: counted(shaped), ...(team ? { sermon: sermon[0]?.id || null, shared: shares[0].n > 0 } : {})
    },
    // A pastor sees the request and their own answers; the team sees who else was asked and every answer.
    reviewers: team
      ? reviewers.map((p) => ({ ...person(p), toldAt: p.told_at, finishedAt: p.finished_at, ...progress(p.id) }))
      : [],
    reviewing: Boolean(asked),
    // Whether this person has finished: answered the last of a few, or pressed Send my answers on a grid.
    finished: Boolean(asked?.finished_at),
    // How much of what's approved is in the team's Drive.
    filing: team ? await filingStanding(db, r.id) : null,
    items: shaped,
    // Uploads left behind (the page closed while they went up), for the team to clear and add again.
    stalled: team ? uploads.filter((u) => Date.parse(u.created_at) < Date.now() - STALLED_MS).map((u) => ({ id: u.id, name: u.name })) : []
  })
})

route('PATCH', '/api/requests/:id', async ({ request, db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  const data = await body(request)
  const writes = []
  if ('title' in data) writes.push(['UPDATE requests SET title = ? WHERE id = ?', text(data.title, 120), r.id])
  if ('note' in data) writes.push(['UPDATE requests SET note = ? WHERE id = ?', text(data.note, 2000), r.id])
  if ('archived' in data) writes.push(['UPDATE requests SET archived_at = ? WHERE id = ?', data.archived ? now() : null, r.id])
  if (Array.isArray(data.reviewers)) {
    const wanted = new Set(data.reviewers.filter((x) => typeof x === 'string').slice(0, 100))
    const people = await db.all('SELECT id FROM people WHERE removed_at IS NULL')
    const valid = people.map((p) => p.id).filter((pid) => wanted.has(pid))
    const current = (await db.all('SELECT person_id FROM reviewers WHERE request_id = ?', r.id)).map((x) => x.person_id)
    for (const pid of valid) if (!current.includes(pid)) writes.push(['INSERT INTO reviewers (request_id, person_id) VALUES (?, ?)', r.id, pid])
    for (const pid of current) if (!valid.includes(pid)) writes.push(['DELETE FROM reviewers WHERE request_id = ? AND person_id = ?', r.id, pid])
  }
  if (writes.length) await db.batch(writes)
  return json({ ok: true })
}, 'team')

// A review and everything in it: files in storage, answers, notes, uploads still going.
async function removeRequest(env, db, r) {
  await removeVersions(env, db, 'v.item_id IN (SELECT id FROM items WHERE request_id = ?)', r.id)
  const uploads = await db.all('SELECT * FROM uploads WHERE request_id = ?', r.id)
  for (const u of uploads) await abortUpload(env, db, u)
  await db.batch([
    ['DELETE FROM items WHERE request_id = ?', r.id],
    ['DELETE FROM reviewers WHERE request_id = ?', r.id],
    // Its folder in Drive stays, with what's in it.
    ['DELETE FROM drive_saves WHERE request_id = ?', r.id],
    ['DELETE FROM drive_folders WHERE request_id = ?', r.id],
    ['DELETE FROM shares WHERE request_id = ?', r.id],
    ['DELETE FROM requests WHERE id = ?', r.id]
  ])
}

route('DELETE', '/api/requests/:id', async ({ env, db, params, me }) => {
  await removeRequest(env, db, await findRequest(db, params.id, me))
  return json({ ok: true })
}, 'team')

// Reviews past config.keepDays (counted from when they were sent, or started if never sent) delete themselves, a
// few at a time, so each run stays within what one request may do on Cloudflare's free plan.
async function tidyOld(env, db) {
  if (!config.keepDays) return 0
  const old = await db.all(
    'SELECT id FROM requests WHERE COALESCE(sent_at, created_at) < ? ORDER BY COALESCE(sent_at, created_at) LIMIT 3',
    new Date(Date.now() - config.keepDays * DAY).toISOString()
  )
  for (const r of old) await removeRequest(env, db, r)
  return old.length
}

route('POST', '/api/requests/:id/send', async ({ request, env, url, db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  return json({ ok: true, ...(await sendOut({ env, url, db, me }, r, await body(request))) })
}, 'team')

// Sends the review to the pastors, or reminds the ones named. Each gets their own link to it, and a notification
// on any phone they turned them on for.
async function sendOut({ env, url, db, me }, r, data) {
  const items = await db.all('SELECT kind FROM items WHERE request_id = ?', r.id)
  if (!items.length) fail(409, 'empty', 'Add at least one photo or video first.')
  if (await clipsComing(db, r.id)) fail(409, 'clips-coming', 'Cutalong is still working on these. Send it when they’re all in.')
  const reviewers = await db.all(
    `SELECT p.id, p.name, p.role, p.phone, p.email, rv.told_at FROM reviewers rv JOIN people p ON p.id = rv.person_id AND p.removed_at IS NULL
     WHERE rv.request_id = ?`, r.id
  )
  if (!reviewers.length) fail(409, 'nobody', 'Choose who should look at this first.')
  const only = Array.isArray(data.only) ? new Set(data.only) : null
  const first = !r.sent_at
  // The page says who it showed. If that isn't who's here (someone unticked, and the save never arrived), nobody is told.
  if (first && Array.isArray(data.to)) {
    const shown = new Set(data.to)
    if (shown.size !== reviewers.length || reviewers.some((p) => !shown.has(p.id))) {
      fail(409, 'people-changed', 'Who should look has changed. Check the names, then send.')
    }
  }
  // Nothing goes to the pastors half done: not while files are still going up (heard from in the last few minutes:
  // an upload left behind by a closed tab doesn't hold it up), nor while RAW photos are still without pictures,
  // unless the team has seen that some won't get one and sends anyway.
  if (first) {
    const [[uploading], [unpictured]] = (await db.batch([
      ['SELECT COUNT(*) AS n FROM uploads WHERE request_id = ? AND created_at > ?', r.id, new Date(Date.now() - STALLED_MS).toISOString()],
      [`SELECT COUNT(*) AS n FROM items i JOIN versions v ON v.item_id = i.id AND ${CURRENT}
        WHERE i.request_id = ? AND v.has_view = 0 AND (${RAW_NAME})`, r.id]
    ])).map((x) => x.results || [])
    if (uploading.n) fail(409, 'still-uploading', 'Some files are still uploading. Send once they’ve finished.')
    if (unpictured.n && !data.anyway) {
      const one = unpictured.n === 1
      fail(409, 'still-processing', `${unpictured.n} RAW photo${one ? ' doesn’t have its picture' : 's don’t have their pictures'} yet. Keep the review open until they’re made, then send.`)
    }
  }
  const at = now()
  if (first) {
    // Asked again in the same write: a file that began to finish since the look above goes in first.
    const going = await db.run(
      'UPDATE requests SET sent_at = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM uploads WHERE request_id = ? AND created_at > ?)',
      at, r.id, r.id, new Date(Date.now() - STALLED_MS).toISOString()
    )
    if (!going.meta?.changes) fail(409, 'still-uploading', 'Some files are still uploading. Send once they’ve finished.')
  }
  const things = counted(items)
  const asked = reviewers.filter((x) => !only || only.has(x.id))
  const notes = new Map(asked.map((p) => [p.id, p.told_at
    ? { title: `Still waiting: ${r.title || 'photos and videos'}`, body: `${config.team} is waiting for your answers on ${things}.`, url: `/r/${r.id}`, tag: `review-${r.id}` }
    : { title: r.title || 'Something to look at', body: `${config.team} has ${things} ready for you to look at.`, url: `/r/${r.id}`, tag: `review-${r.id}` }]))
  // Notifications are free and need nothing set up, so they always go; `auto` is about email and texts.
  const pushed = await pushTo(env, db, notes)
  const results = []
  for (const p of asked) {
    const link = await makeLink(db, url, p, { to: `/r/${r.id}`, by: me.id })
    const message = wording(p.told_at ? 'reminder' : 'review', { person: p, url: link, title: r.title, things })
    const sent = data.auto ? await deliver(env, p, message) : null
    await db.run('UPDATE reviewers SET told_at = ? WHERE request_id = ? AND person_id = ?', at, r.id, p.id)
    results.push({ person: person(p), url: link, sent, pushed: pushed.has(p.id), ...byHand(p, message) })
  }
  return { sentAt: r.sent_at || at, results }
}

// ---------- Uploading ----------

route('POST', '/api/requests/:id/uploads', async ({ request, env, db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  return json({ ok: true, ...(await startUpload(env, db, r, await body(request), me)) })
}, 'team')

async function startUpload(env, db, r, data, me) {
  const name = text(data.name, 200) || 'Untitled'
  const size = number(data.size)
  if (!size || size < 1) fail(400, 'empty-file', `“${name}” is empty.`)
  if (size > config.maxUploadMB * 1024 * 1024) fail(413, 'too-large', `“${name}” is larger than ${config.maxUploadMB} MB.`)
  const kind = ['photo', 'video', 'file'].includes(data.kind) ? data.kind : 'file'
  let itemId = null
  if (data.itemId) {
    const item = await db.first('SELECT id FROM items WHERE id = ? AND request_id = ?', String(data.itemId), r.id)
    if (!item) fail(404, 'no-item', 'That photo or video isn’t in this review any more.')
    itemId = item.id
  }
  const type = text(data.type, 100).toLowerCase() || 'application/octet-stream'
  // Several files go up at once and finish in any order; the page says where each belongs, so a Sunday's
  // photos stay in the order they were shot.
  const position = number(data.position)
  const versionId = id()
  const multipart = await files(env).createMultipartUpload(`v/${versionId}/original`, { httpMetadata: { contentType: type } })
  const uid = id()
  await db.run(
    `INSERT INTO uploads (id, request_id, item_id, version_id, r2_id, name, type, size, kind, position, created_by, created_at, from_sec)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    uid, r.id, itemId, versionId, multipart.uploadId, name, type, size, kind, position, me.id, now(), data.fromSec ?? null
  )
  return { id: uid, partSize: PART, parts: Math.ceil(size / PART) }
}

// An upload not heard from for this long was left behind (the page was closed while it went up).
const STALLED_MS = 5 * 60 * 1000

// A computer only reaches the uploads it started itself.
async function findUpload(db, uid, me) {
  const u = await db.first('SELECT * FROM uploads WHERE id = ?', uid)
  if (!u || (me.role === 'computer' && u.created_by !== me.id)) fail(404, 'no-upload', 'That upload was stopped. Drop the file in again.')
  if (me.role === 'computer') await stillFilling(db, u, me)
  return u
}

route('PUT', '/api/uploads/:id/part/:n', async ({ request, env, db, params, me }) => {
  const u = await findUpload(db, params.id, me)
  const n = Number(params.n)
  if (!Number.isInteger(n) || n < 1 || n > Math.ceil(u.size / PART)) fail(400, 'part', 'That part isn’t one this file has.')
  const buffer = await bytes(request, MAX_PART)
  const multipart = files(env).resumeMultipartUpload(`v/${u.version_id}/original`, u.r2_id)
  const part = await multipart.uploadPart(n, buffer)
  // created_at doubles as "last heard from": an upload still going keeps it fresh, part by part.
  await db.run('UPDATE uploads SET created_at = ? WHERE id = ?', now(), u.id)
  return json({ ok: true, n: part.partNumber, etag: part.etag })
}, 'sender')

// The page makes a picture to show on screen and a small one for lists, in the browser, while the original
// goes up. A pastor's phone then never has to load a 40 MB photo.
for (const which of ['view', 'thumb']) {
  route('PUT', `/api/uploads/:id/${which}`, async ({ request, env, db, params, me }) => {
    const u = await findUpload(db, params.id, me)
    const buffer = await bytes(request, MAX_PREVIEW)
    if (!/^image\/(jpeg|webp|png)$/.test(request.headers.get('Content-Type') || '')) fail(415, 'not-image', 'A preview has to be a picture.')
    await files(env).put(`v/${u.version_id}/${which}`, buffer, { httpMetadata: { contentType: request.headers.get('Content-Type') } })
    await db.run(`UPDATE uploads SET has_${which} = 1 WHERE id = ?`, u.id)
    return json({ ok: true })
  }, 'sender')
}

// A picture for a photo already in a review that went up without one (a RAW file, before the page could read
// them): the team's browser makes it from the file in storage and sends it here. Only where there's none yet.
for (const which of ['view', 'thumb']) {
  route('PUT', `/api/versions/:id/${which}`, async ({ request, env, url, db, params, me }) => {
    const v = await findVersion(db, params.id, me)
    if (v[`has_${which}`]) return json({ ok: true, already: true })
    const buffer = await bytes(request, MAX_PREVIEW)
    if (request.headers.get('Content-Type') !== 'image/jpeg') fail(415, 'not-image', 'A preview has to be a picture.')
    await files(env).put(`v/${v.id}/${which}`, buffer, { httpMetadata: { contentType: 'image/jpeg' } })
    const w = number(url.searchParams.get('w'))
    const h = number(url.searchParams.get('h'))
    await db.run(
      `UPDATE versions SET has_${which} = 1, width = COALESCE(width, ?), height = COALESCE(height, ?) WHERE id = ?`,
      w && w > 0 ? Math.round(w) : null, h && h > 0 ? Math.round(h) : null, v.id
    )
    return json({ ok: true })
  }, 'team')
}

const MAX_PHONE_TRIES = 3

// A video's copy for phones: 720p H.264 at a few megabits a second, made in the media team's browser from the
// original and sent here in parts like one. A camera's original can be 4K at 100 megabits or more, which a phone
// can't stream or play smoothly; pastors play this copy instead, and the original stays for downloading.
async function findVideo(db, vid, me) {
  const v = await findVersion(db, vid, me)
  if (v.kind !== 'video') fail(400, 'not-video', 'Only a video gets a copy for phones.')
  return v
}

route('POST', '/api/versions/:id/phone', async ({ request, env, db, params, me }) => {
  const v = await findVideo(db, params.id, me)
  const data = await body(request)
  const had = await db.first('SELECT made_at FROM phone_copies WHERE version_id = ?', v.id)
  if (had?.made_at) return json({ ok: true, already: true })
  // A copy that couldn't be made: remembered, with why. One the browser can't read at all (`final`) isn't tried
  // again; one that stopped part way (a laptop going to sleep, say) is, a few times. The pastors play the original.
  if (data.failed) {
    const tries = data.final ? MAX_PHONE_TRIES : 1
    await db.run(
      `INSERT INTO phone_copies (version_id, why, tries, at) VALUES (?, ?, ?, ?)
       ON CONFLICT (version_id) DO UPDATE SET upload_id = NULL, why = excluded.why,
         tries = MIN(?, phone_copies.tries + excluded.tries), at = excluded.at`,
      v.id, text(data.failed, 300) || 'It couldn’t be made.', tries, now(), MAX_PHONE_TRIES
    )
    return json({ ok: true })
  }
  const multipart = await files(env).createMultipartUpload(`v/${v.id}/phone`, { httpMetadata: { contentType: 'video/mp4' } })
  await db.run(
    `INSERT INTO phone_copies (version_id, upload_id, at) VALUES (?, ?, ?)
     ON CONFLICT (version_id) DO UPDATE SET upload_id = excluded.upload_id, why = NULL, at = excluded.at`,
    v.id, multipart.uploadId, now()
  )
  return json({ ok: true, partSize: PART })
}, 'team')

async function phoneUpload(db, v) {
  const copy = await db.first('SELECT upload_id FROM phone_copies WHERE version_id = ? AND made_at IS NULL', v.id)
  if (!copy?.upload_id) fail(404, 'no-upload', 'That copy was stopped. Open the review again to make it.')
  return copy.upload_id
}

route('PUT', '/api/versions/:id/phone/part/:n', async ({ request, env, db, params, me }) => {
  const v = await findVideo(db, params.id, me)
  const n = Number(params.n)
  if (!Number.isInteger(n) || n < 1 || n > 10000) fail(400, 'part', 'That part isn’t one this copy has.')
  const uploadId = await phoneUpload(db, v)
  const buffer = await bytes(request, MAX_PART)
  const part = await files(env).resumeMultipartUpload(`v/${v.id}/phone`, uploadId).uploadPart(n, buffer)
  return json({ ok: true, n: part.partNumber, etag: part.etag })
}, 'team')

route('POST', '/api/versions/:id/phone/done', async ({ request, env, db, params, me }) => {
  const v = await findVideo(db, params.id, me)
  const data = await body(request)
  const had = await db.first('SELECT made_at FROM phone_copies WHERE version_id = ?', v.id)
  // Finished already: the browser didn't hear the answer and asked again.
  if (had?.made_at) return json({ ok: true, again: true })
  const uploadId = await phoneUpload(db, v)
  const size = number(data.size)
  const parts = (Array.isArray(data.parts) ? data.parts : [])
    .map((p) => ({ partNumber: Number(p.n), etag: String(p.etag || '') }))
    .filter((p) => Number.isInteger(p.partNumber) && p.etag)
    .sort((a, b) => a.partNumber - b.partNumber)
  if (!size || parts.length !== Math.ceil(size / PART)) fail(400, 'parts', 'Some of the copy didn’t arrive. Open the review again to make it.')
  const object = await files(env).resumeMultipartUpload(`v/${v.id}/phone`, uploadId).complete(parts)
  if (object.size !== size) {
    await files(env).delete(`v/${v.id}/phone`)
    await db.run('DELETE FROM phone_copies WHERE version_id = ?', v.id)
    fail(400, 'size', 'The copy arrived a different size than it left. Open the review again to make it.')
  }
  await db.run('UPDATE phone_copies SET upload_id = NULL, size = ?, made_at = ?, why = NULL WHERE version_id = ?', size, now(), v.id)
  return json({ ok: true })
}, 'team')

route('POST', '/api/uploads/:id/done', async ({ request, env, db, params, me }) => {
  const data = await body(request)
  const u = await db.first('SELECT * FROM uploads WHERE id = ?', params.id)
  if (u && me.role === 'computer') await findUpload(db, u.id, me)
  if (!u) {
    // Finished already: the browser didn't hear the answer and asked again.
    const before = await db.first('SELECT item_id, version_id FROM finished_uploads WHERE id = ?', params.id)
    if (before) return json({ ok: true, itemId: before.item_id, versionId: before.version_id, again: true })
    fail(404, 'no-upload', 'That upload was stopped. Drop the file in again.')
  }
  const parts = (Array.isArray(data.parts) ? data.parts : [])
    .map((p) => ({ partNumber: Number(p.n), etag: String(p.etag || '') }))
    .filter((p) => Number.isInteger(p.partNumber) && p.etag)
    .sort((a, b) => a.partNumber - b.partNumber)
  if (parts.length !== Math.ceil(u.size / PART)) fail(400, 'parts', 'Some of the file didn’t arrive. Drop it in again.')
  // Heard from again, which holds the review back from being sent until this one is in. A computer's only goes in
  // while the review is still unsent, settled in the one write, so the two can't pass each other.
  const held = await db.run(
    `UPDATE uploads SET created_at = ? WHERE id = ?${me.role === 'computer' ? ` AND EXISTS (SELECT 1 FROM requests r WHERE r.id = uploads.request_id AND r.sent_at IS NULL)
      AND (item_id IS NULL OR EXISTS (SELECT 1 FROM items i WHERE i.id = uploads.item_id AND i.request_id = uploads.request_id))` : ''}`, now(), u.id
  )
  if (!held.meta?.changes) fail(409, 'sent', 'Its review was sent before all the clips were in.')
  const multipart = files(env).resumeMultipartUpload(`v/${u.version_id}/original`, u.r2_id)
  const object = await multipart.complete(parts)
  if (object.size !== u.size) {
    await files(env).delete(`v/${u.version_id}/original`)
    fail(400, 'size', 'The file arrived a different size than it left. Drop it in again.')
  }
  const itemId = await addVersion(db, {
    requestId: u.request_id, itemId: u.item_id, versionId: u.version_id, name: u.name, type: u.type, size: u.size,
    kind: u.kind, position: u.position, width: number(data.width), height: number(data.height), duration: number(data.duration),
    hasView: u.has_view, hasThumb: u.has_thumb, by: me.id, fromSec: u.from_sec,
    also: [
      ['DELETE FROM uploads WHERE id = ?', u.id],
      ['INSERT OR IGNORE INTO finished_uploads (id, item_id, version_id, at) VALUES (?, (SELECT item_id FROM versions WHERE id = ?), ?, ?)', u.id, u.version_id, u.version_id, now()],
      ['DELETE FROM finished_uploads WHERE at < ?', new Date(Date.now() - DAY).toISOString()],
      ...(me.role === 'computer' && data.keeps ? [['INSERT OR REPLACE INTO clip_edits (version_id, computer_id, at) VALUES (?, ?, ?)', u.version_id, me.computer, now()]] : [])
    ]
  })
  // A RAW file the browser couldn't make pictures for gets them here, straight away.
  if (isRaw(u.name) && !u.has_view) await pictureRaw(env, db, { id: u.version_id, name: u.name, size: u.size }).catch(() => {})
  return json({ ok: true, itemId, versionId: u.version_id })
}, 'sender')

// The camera's JPEG out of a stored RAW file, as both its pictures. Remembers a failure, with why, and throws.
async function pictureRaw(env, db, v) {
  try {
    const { jpeg, width, height } = await rawPicture(files(env), `v/${v.id}/original`, v.size)
    for (const which of ['view', 'thumb']) await files(env).put(`v/${v.id}/${which}`, jpeg, { httpMetadata: { contentType: 'image/jpeg' } })
    await db.batch([
      ['UPDATE versions SET has_view = 1, has_thumb = 1, width = COALESCE(width, ?), height = COALESCE(height, ?) WHERE id = ?', width, height, v.id],
      ['DELETE FROM raw_tries WHERE version_id = ?', v.id]
    ])
  } catch (error) {
    const why = String(error?.message || error).slice(0, 500)
    console.error(`raw: no picture for ${v.name} (${why})`)
    await db.run('INSERT OR REPLACE INTO raw_tries (version_id, at, why) VALUES (?, ?, ?)', v.id, now(), why)
    throw new Fail(422, 'no-picture', why)
  }
}

// RAW photos in a review still without pictures: makes them a few at a time (each is a few reads and writes in
// storage, within what one request may do), and says how many are left. The page asks until none are.
route('POST', '/api/requests/:id/raw-pictures', async ({ request, env, db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  const skip = new Set((await body(request)).skip || [])
  const waiting = (await db.all(
    `SELECT v.id, v.name, v.size FROM items i JOIN versions v ON v.item_id = i.id AND ${CURRENT}
     WHERE i.request_id = ? AND (v.has_view = 0 OR v.has_thumb = 0) AND (${RAW_NAME}) ORDER BY i.position`, r.id
  )).filter((v) => !skip.has(v.id))
  const made = []
  const failed = []
  for (const v of waiting.slice(0, 6)) {
    try {
      await pictureRaw(env, db, v)
      made.push(v.id)
    } catch (error) {
      failed.push({ id: v.id, name: v.name, why: error.message })
    }
  }
  return json({ ok: true, made, failed, left: Math.max(0, waiting.length - made.length - failed.length) })
}, 'team')

// The same in the background, for any review, so it finishes even when nobody has the page open.
async function pictureRawBacklog(env, db) {
  const waiting = await db.all(
    `SELECT v.id, v.name, v.size FROM versions v
     WHERE (v.has_view = 0 OR v.has_thumb = 0) AND (${RAW_NAME})
       AND NOT EXISTS (SELECT 1 FROM raw_tries t WHERE t.version_id = v.id AND t.at > ?)
     ORDER BY v.created_at DESC LIMIT 6`,
    new Date(Date.now() - 7 * DAY).toISOString()
  )
  for (const v of waiting) await pictureRaw(env, db, v).catch(() => {})
}

// A file whose bytes are in R2 becomes a version: of a new item at `position`, or a fixed version of `itemId`.
// Either way there's something new to look at, so nobody asked is finished with the review until they have.
async function addVersion(db, v) {
  const at = now()
  let itemId = v.itemId
  const writes = []
  if (itemId && !(await db.first('SELECT id FROM items WHERE id = ?', itemId))) itemId = null
  if (!itemId) {
    itemId = id()
    const place = v.position ?? ((await db.first('SELECT MAX(position) AS p FROM items WHERE request_id = ?', v.requestId))?.p ?? 0) + 1
    writes.push(['INSERT INTO items (id, request_id, position, kind, created_at, from_sec) VALUES (?, ?, ?, ?, ?, ?)', itemId, v.requestId, place, v.kind, at, v.fromSec ?? null])
  } else {
    writes.push(['UPDATE items SET kind = ? WHERE id = ?', v.kind, itemId])
  }
  writes.push(['UPDATE reviewers SET finished_at = NULL WHERE request_id = ?', v.requestId])
  const prior = await db.first('SELECT MAX(number) AS n FROM versions WHERE item_id = ?', itemId)
  writes.push([
    `INSERT INTO versions (id, item_id, number, name, type, size, width, height, duration, has_view, has_thumb, uploaded_by, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v.versionId, itemId, (prior?.n ?? 0) + 1, v.name, v.type, v.size,
    v.width && Math.round(v.width), v.height && Math.round(v.height), v.duration ?? null, v.hasView ? 1 : 0, v.hasThumb ? 1 : 0,
    v.by, v.source || null, at
  ])
  await db.batch([...writes, ...(v.also || [])])
  return itemId
}

// ---------- Google Drive ----------

// What's in a Drive folder, and which of it is already in this review.
route('POST', '/api/requests/:id/drive/look', async ({ request, env, db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  if (!driveReady(env)) fail(503, 'no-drive', 'Google Drive isn’t set up for the review page yet. The README says how.')
  const data = await body(request)
  const folder = folderId(data.link)
  if (!folder) fail(400, 'not-a-link', 'That doesn’t look like a Google Drive folder link. In Drive, open the folder and copy the address, or use Share, then Copy link.')
  const listing = await listFolder(env, folder)
  const here = new Set((await db.all(
    `SELECT v.source FROM versions v JOIN items i ON i.id = v.item_id WHERE i.request_id = ? AND v.source LIKE 'drive:%'`, r.id
  )).map((x) => x.source.slice(6)))
  return json({ ok: true, ...listing, files: listing.files.map((f) => ({ ...f, already: here.has(f.id) })) })
}, 'team')

// One file from Drive into the review: the original straight from Google into R2, and Google's own pictures of it
// for the grid and the screen. The page calls this once per file, a few at a time.
route('POST', '/api/requests/:id/drive', async ({ request, env, db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  if (!driveReady(env)) fail(503, 'no-drive', 'Google Drive isn’t set up for the review page yet. The README says how.')
  const data = await body(request)
  const fileId = text(data.fileId, 200)
  if (!/^[\w-]{10,}$/.test(fileId)) fail(400, 'not-a-file', 'That isn’t a Google Drive file.')
  const source = `drive:${fileId}`
  const already = await db.first(
    'SELECT v.id, v.item_id FROM versions v JOIN items i ON i.id = v.item_id WHERE i.request_id = ? AND v.source = ?', r.id, source
  )
  if (already) return json({ ok: true, itemId: already.item_id, versionId: already.id, already: true })
  const f = await fileInfo(env, fileId)
  if (!f.kind) fail(415, 'not-media', `“${f.name}” isn’t a photo, video or PDF.`)
  // R2 takes one piece up to 5 GB; anything larger comes in by dragging it in, in parts.
  const most = Math.min(config.maxUploadMB, 5000) * 1024 * 1024
  if (f.size > most) fail(413, 'too-large', `“${f.name}” is over ${Math.round(most / 1024 / 1024 / 1000)} GB. Download it from Drive and drag it in instead.`)
  const versionId = id()
  const original = await fileBody(env, fileId)
  await files(env).put(`v/${versionId}/original`, sized(original.body, f.size), { httpMetadata: { contentType: f.type } })
  const [view, thumb] = await Promise.all([picture(env, f.thumbnail, 1800), picture(env, f.thumbnail, 400)])
  if (view) await files(env).put(`v/${versionId}/view`, view.bytes, { httpMetadata: { contentType: view.type } })
  if (thumb) await files(env).put(`v/${versionId}/thumb`, thumb.bytes, { httpMetadata: { contentType: thumb.type } })
  const itemId = await addVersion(db, {
    requestId: r.id, itemId: null, versionId, name: f.name, type: f.type, size: f.size, kind: f.kind,
    position: number(data.position), width: f.width, height: f.height, duration: f.duration,
    hasView: Boolean(view), hasThumb: Boolean(thumb), by: me.id, source
  })
  return json({ ok: true, itemId, versionId })
}, 'team')

// On Cloudflare, R2 needs a stream's length up front; Drive says how long the file is.
function sized(stream, length) {
  if (typeof FixedLengthStream === 'undefined' || !length) return stream
  const { readable, writable } = new FixedLengthStream(length)
  stream.pipeTo(writable).catch(() => {})
  return readable
}

async function abortUpload(env, db, u) {
  try {
    await files(env).resumeMultipartUpload(`v/${u.version_id}/original`, u.r2_id).abort()
  } catch {
    // Already finished or already gone.
  }
  await files(env).delete([`v/${u.version_id}/view`, `v/${u.version_id}/thumb`])
  await db.run('DELETE FROM uploads WHERE id = ?', u.id)
}

route('DELETE', '/api/uploads/:id', async ({ env, db, params, me }) => {
  await abortUpload(env, db, await findUpload(db, params.id, me))
  return json({ ok: true })
}, 'sender')

// Deletes every version matching `where` (written against versions v), its files, answers and notes. It takes a
// few statements whatever the number of photos: D1 allows 50 queries per request on Cloudflare's free plan.
async function removeVersions(env, db, where, ...args) {
  const [versions, voices] = await db.batch([
    [`SELECT v.id FROM versions v WHERE ${where}`, ...args],
    [`SELECT n.id FROM notes n JOIN versions v ON v.id = n.version_id WHERE ${where} AND n.voice_type IS NOT NULL`, ...args]
  ]).then((results) => results.map((r) => r.results || []))
  if (!versions.length) return
  const keys = versions.flatMap((v) => [`v/${v.id}/original`, `v/${v.id}/view`, `v/${v.id}/thumb`, `v/${v.id}/phone`]).concat(voices.map((n) => `n/${n.id}/voice`))
  for (let i = 0; i < keys.length; i += 1000) await files(env).delete(keys.slice(i, i + 1000))
  await db.batch([
    [`DELETE FROM notes WHERE version_id IN (SELECT v.id FROM versions v WHERE ${where})`, ...args],
    [`DELETE FROM decisions WHERE version_id IN (SELECT v.id FROM versions v WHERE ${where})`, ...args],
    [`DELETE FROM phone_copies WHERE version_id IN (SELECT v.id FROM versions v WHERE ${where})`, ...args],
    [`DELETE FROM drive_saves WHERE version_id IN (SELECT v.id FROM versions v WHERE ${where})`, ...args],
    [`DELETE FROM clip_edits WHERE version_id IN (SELECT v.id FROM versions v WHERE ${where})`, ...args],
    [`DELETE FROM clip_asks WHERE version_id IN (SELECT v.id FROM versions v WHERE ${where})`, ...args],
    [`DELETE FROM versions WHERE id IN (SELECT v.id FROM versions v WHERE ${where})`, ...args]
  ])
}

route('DELETE', '/api/items/:id', async ({ env, db, params }) => {
  const item = await db.first('SELECT id FROM items WHERE id = ?', params.id)
  if (item) await removeItem(env, db, item.id)
  return json({ ok: true })
}, 'team')

async function removeItem(env, db, iid) {
  await removeVersions(env, db, 'v.item_id = ?', iid)
  await db.run('DELETE FROM items WHERE id = ?', iid)
}

// Many photos out of one review at once (the near-identical ones of a burst), with their files, answers and notes,
// in a few statements however many there are. The list goes in as one JSON value: D1 takes 100 values a statement.
route('POST', '/api/requests/:id/remove', async ({ request, env, db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  const ids = [...new Set(((await body(request)).items || []).filter((x) => typeof x === 'string'))].slice(0, 1000)
  if (!ids.length) return json({ ok: true, removed: 0 })
  const list = JSON.stringify(ids)
  const mine = 'SELECT i.id FROM items i WHERE i.request_id = ? AND i.id IN (SELECT value FROM json_each(?))'
  const found = await db.all(mine, r.id, list)
  await removeVersions(env, db, `v.item_id IN (${mine})`, r.id, list)
  await db.run('DELETE FROM items WHERE request_id = ? AND id IN (SELECT value FROM json_each(?))', r.id, list)
  return json({ ok: true, removed: found.length })
}, 'team')

// Which of up to 16 photos shot one after another are the same moment, and the one of each to keep, from Claude.
// The page sends their small pictures; nothing is kept or changed here.
route('POST', '/api/requests/:id/alike', async ({ request, env, db, params, me }) => {
  await findRequest(db, params.id, me)
  const photos = checkPhotos((await body(request, MOST * 280 * 1024)).photos)
  return json({ ok: true, ...(await sameMoments(await withClaudeKey(env, db), photos)) })
}, 'team')

// The media team's Settings: the Claude key, put in, changed or taken out. Only its last four characters come back.
route('GET', '/api/settings', async ({ env, db }) => json({ ok: true, claude: await claudeKeyInfo(env, db), computers: await computersNow(db), storage: await storage(db) }), 'team')
route('POST', '/api/settings/claude', async ({ request, env, db }) => {
  await saveClaudeKey(env, db, (await body(request)).key)
  return json({ ok: true, claude: await claudeKeyInfo(env, db) })
}, 'team')
route('DELETE', '/api/settings/claude', async ({ env, db }) => {
  await dropClaudeKey(db)
  return json({ ok: true, claude: await claudeKeyInfo(env, db) })
}, 'team')

// ---------- Looking ----------

// The version, its item and its review, if this person may see it.
async function findVersion(db, vid, me) {
  const v = await db.first(
    `SELECT v.*, i.request_id, i.kind, (SELECT MAX(number) FROM versions x WHERE x.item_id = v.item_id) AS newest
     FROM versions v JOIN items i ON i.id = v.item_id WHERE v.id = ?`,
    vid
  )
  if (!v) fail(404, 'no-version', 'This photo or video isn’t here any more.')
  await findRequest(db, v.request_id, me)
  return v
}

const WHICH = ['original', 'view', 'thumb', 'phone']
route('GET', '/api/files/:version/:which', async ({ request, env, url, db, params, me }) => {
  if (!WHICH.includes(params.which)) fail(404, 'not-found', 'There’s nothing at this address.')
  return serveVersion(request, env, url, await findVersion(db, params.version, me), params.which)
})

function serveVersion(request, env, url, v, which, keep) {
  const base = v.name.replace(/\.[^.]+$/, '')
  return serve(request, env, `v/${v.id}/${which}`, {
    name: which === 'original' ? v.name : which === 'phone' ? `${base}-phone.mp4` : `${base}-${which}.jpg`,
    download: url.searchParams.get('download') === '1', keep
  })
}

// ---------- What's approved, for someone who doesn't sign in ----------

// The newest version of everything in a review that someone asked has approved, with no one against it: the only ones a
// link given out ever opens. It doesn't wait for everyone, since whoever edits the photos can start on what there is; the
// rest join as they're approved, and one somebody turns down or wants changed goes.
const ASKED = 'SELECT rv.person_id FROM reviewers rv JOIN people p ON p.id = rv.person_id AND p.removed_at IS NULL WHERE rv.request_id = i.request_id'
const approved = (also = '') => `FROM items i JOIN versions v ON v.item_id = i.id AND ${CURRENT} ${also}
  WHERE i.request_id = ?
  AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.version_id = v.id AND d.verdict != 'approved')
  AND EXISTS (${ASKED} AND EXISTS (SELECT 1 FROM decisions d WHERE d.version_id = v.id AND d.person_id = rv.person_id AND d.verdict = 'approved'))`
const MOST_SHARES = 50

// The page makes the key itself, so it can hand the link to the phone's Share sheet the moment the button is pressed;
// a phone won't open that for something that comes back later. `off` takes back one that wasn't sent after all.
route('POST', '/api/requests/:id/share', async ({ request, db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  const data = await body(request)
  const key = text(data.key, 60)
  if (!/^[\w-]{43}$/.test(key)) fail(400, 'no-key', 'That link didn’t save. Try again.')
  const hash = await sha256(key)
  if (data.off === true) {
    await db.run('DELETE FROM shares WHERE hash = ? AND request_id = ?', hash, r.id)
    return json({ ok: true })
  }
  if (!(await db.first(`SELECT v.id ${approved()} LIMIT 1`, r.id))) fail(409, 'none-approved', 'Nothing here is approved yet.')
  await db.batch([
    ['INSERT OR IGNORE INTO shares (hash, request_id, made_by, created_at) VALUES (?, ?, ?, ?)', hash, r.id, me.id, now()],
    ['DELETE FROM shares WHERE request_id = ?1 AND hash NOT IN (SELECT hash FROM shares WHERE request_id = ?1 ORDER BY created_at DESC LIMIT ?2)', r.id, MOST_SHARES]
  ])
  return json({ ok: true })
}, 'team')

route('DELETE', '/api/requests/:id/share', async ({ db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  await db.run('DELETE FROM shares WHERE request_id = ?', r.id)
  return json({ ok: true })
}, 'team')

async function findShare(db, key) {
  const r = await db.first(
    `SELECT r.id, r.title FROM shares s JOIN requests r ON r.id = s.request_id
     JOIN people p ON p.id = s.made_by AND p.role = 'team' AND p.removed_at IS NULL WHERE s.hash = ?`, await sha256(key)
  )
  if (!r) fail(404, 'no-share', 'This link has been turned off, or what it opened has been cleared away. Ask whoever sent it for a new one.')
  return r
}

// Nothing about who approved it or what was said: the files, and what the review is called.
route('GET', '/api/shared/:key', async ({ db, params }) => {
  const r = await findShare(db, params.key)
  const rows = await db.all(
    `SELECT i.id AS item, i.kind, v.*, pc.made_at AS phone_made ${approved('LEFT JOIN phone_copies pc ON pc.version_id = v.id')} ORDER BY i.position`, r.id
  )
  const items = rows.map((v) => ({
    id: v.item, kind: v.kind,
    current: {
      id: v.id, name: v.name, type: v.type, size: v.size, width: v.width, height: v.height, duration: v.duration,
      view: Boolean(v.has_view), thumb: Boolean(v.has_thumb), phone: Boolean(v.phone_made), notes: [], decisions: []
    }
  }))
  return json({ ok: true, title: r.title, things: counted(items), items })
}, 'public')

route('GET', '/api/shared/:key/files/:version/:which', async ({ request, env, url, db, params }) => {
  if (!WHICH.includes(params.which)) fail(404, 'not-found', 'There’s nothing at this address.')
  const r = await findShare(db, params.key)
  const v = await db.first(`SELECT v.id, v.name ${approved()} AND v.id = ?`, r.id, params.version)
  if (!v) fail(404, 'no-version', 'This one isn’t approved any more.')
  // Not kept long by whoever opens it: it may be turned off, or stop being approved.
  return serveVersion(request, env, url, v, params.which, 600)
}, 'public')

async function serve(request, env, key, { name, download, keep = 31536000 }) {
  const bucket = files(env)
  const head = await bucket.head(key)
  if (!head) return json({ ok: false, error: 'not-found', message: 'That file isn’t here any more.' }, 404)
  const type = head.httpMetadata?.contentType || 'application/octet-stream'
  const inline = INLINE.test(type) && !download
  const headers = {
    'Content-Type': inline || download ? type : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
    'Accept-Ranges': 'bytes',
    // A version's files never change (a fix is a new version), so a phone can keep them.
    'Cache-Control': `private, max-age=${keep}, immutable`,
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
    ETag: head.httpEtag
  }
  if (request.headers.get('If-None-Match') === head.httpEtag) return plain(null, 304, headers)
  const size = head.size
  const range = parseRange(request.headers.get('Range'), size)
  if (range === 'bad') return plain(null, 416, { ...headers, 'Content-Range': `bytes */${size}` })
  if (request.method === 'HEAD') return plain(null, 200, { ...headers, 'Content-Length': String(size) })
  if (range) {
    const object = await bucket.get(key, { range: { offset: range.start, length: range.end - range.start + 1 } })
    return plain(object.body, 206, {
      ...headers, 'Content-Length': String(range.end - range.start + 1), 'Content-Range': `bytes ${range.start}-${range.end}/${size}`
    })
  }
  const object = await bucket.get(key)
  return plain(object.body, 200, { ...headers, 'Content-Length': String(size) })
}

export function parseRange(header, size) {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (m[1] === '' && m[2] === '')) return 'bad'
  let start
  let end
  if (m[1] === '') {
    const suffix = Number(m[2])
    if (!suffix) return 'bad'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (start > end || start >= size) return 'bad'
  return { start, end }
}

// ---------- Answering ----------

async function answerable(db, vid, me) {
  const v = await findVersion(db, vid, me)
  if (v.number !== v.newest) fail(409, 'old-version', 'There’s a newer version of this one. Reload the page to see it.')
  return v
}

// Someone is finished with a review when they press Send my answers, whatever its size: answering the last one
// isn't the same as being done looking. Then the person who sent it hears about it, if sending is set up.
async function maybeFinished(env, ctx, db, url, requestId, me, { send = false } = {}) {
  const [[r], [tally], [reviewer]] = await db.batch([
    ['SELECT * FROM requests WHERE id = ?', requestId],
    [`SELECT COUNT(*) AS n, COALESCE(SUM(d.verdict = 'approved'), 0) AS good, COALESCE(SUM(d.verdict = 'changes'), 0) AS changes,
        COALESCE(SUM(d.verdict = 'out' AND d.skipped = 0), 0) AS out, COALESCE(SUM(d.skipped), 0) AS skipped
      FROM items i JOIN versions v ON v.item_id = i.id AND ${CURRENT}
      LEFT JOIN decisions d ON d.version_id = v.id AND d.person_id = ? WHERE i.request_id = ?`, me.id, requestId],
    ['SELECT finished_at FROM reviewers WHERE request_id = ? AND person_id = ?', requestId, me.id]
  ]).then((results) => results.map((x) => x.results || []))
  const done = tally.n > 0 && tally.good + tally.changes + tally.out + tally.skipped === tally.n
  if (!reviewer) return done
  if (!send && done) return Boolean(reviewer.finished_at)
  if (!done) {
    if (reviewer.finished_at) await db.run('UPDATE reviewers SET finished_at = NULL WHERE request_id = ? AND person_id = ?', requestId, me.id)
    return false
  }
  if (reviewer.finished_at) return true
  await db.run('UPDATE reviewers SET finished_at = ? WHERE request_id = ? AND person_id = ?', now(), requestId, me.id)
  const sender = await db.first('SELECT id, name, phone, email FROM people WHERE id = ? AND removed_at IS NULL', r.created_by)
  if (sender && sender.id !== me.id) {
    const title = `${firstName(me.name)} finished “${r.title || 'a review'}”`
    const words = tallyWords(tally)
    const message = { subject: title, body: `${me.name} finished looking at “${r.title || 'a review'}”: ${words}.\n${url.origin}/r/${r.id}` }
    const can = channels(env)
    await background(ctx, Promise.all([
      can.email || can.text ? deliver(env, sender, message) : null,
      pushTo(env, db, new Map([[sender.id, { title, body: `${words[0].toUpperCase()}${words.slice(1)}.`, url: `/r/${r.id}`, tag: `finished-${r.id}` }]]))
    ]))
  }
  return true
}

// "180 approved, 33 not approved, 1 needs changes, 4 not answered", or "all 3 approved".
export function tallyWords({ n, good, changes, out, skipped = 0 }) {
  if (good === n) return n === 1 ? 'approved' : `all ${n} approved`
  return [
    good ? `${good} approved` : '',
    out ? `${out} not approved` : '',
    changes ? `${changes} need${changes === 1 ? 's' : ''} changes` : '',
    skipped ? `${skipped} not answered` : ''
  ].filter(Boolean).join(', ')
}

const VERDICTS = ['approved', 'changes', 'out']

route('PUT', '/api/versions/:id/decision', async ({ request, env, ctx, url, db, params, me }) => {
  const v = await answerable(db, params.id, me)
  if (!(await isReviewer(db, v.request_id, me.id))) fail(403, 'not-asked', 'You weren’t asked to review this one.')
  const data = await body(request)
  const verdict = VERDICTS.includes(data.verdict) ? data.verdict : null
  if (verdict) {
    await db.run(
      `INSERT INTO decisions (version_id, person_id, verdict, at) VALUES (?, ?, ?, ?)
       ON CONFLICT (version_id, person_id) DO UPDATE SET verdict = excluded.verdict, at = excluded.at, skipped = 0`,
      v.id, me.id, verdict, now()
    )
  } else {
    await db.run('DELETE FROM decisions WHERE version_id = ? AND person_id = ?', v.id, me.id)
  }
  const finished = await maybeFinished(env, ctx, db, url, v.request_id, me)
  if (finished) await background(ctx, filePass(env, db, env.FILES, { only: v.request_id }))
  return json({ ok: true, verdict, finished })
}, 'signed')

// A pastor checks the photos they approve. Three things act on a whole review at once, each one statement
// however many photos there are:
//   check    approve every photo this person hasn't answered ("Check all")
//   uncheck  take back every approval ("Uncheck all"); a "Needs changes" stays
//   send     send the answers: every photo still without one stays out of what's approved, marked as not answered
const ALL = {
  check: `INSERT INTO decisions (version_id, person_id, verdict, at)
    SELECT v.id, ?1, 'approved', ?2 FROM items i JOIN versions v ON v.item_id = i.id AND ${CURRENT}
    WHERE i.request_id = ?3 AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.version_id = v.id AND d.person_id = ?1 AND d.skipped = 0)
    ON CONFLICT (version_id, person_id) DO UPDATE SET verdict = excluded.verdict, at = excluded.at, skipped = 0`,
  uncheck: `DELETE FROM decisions WHERE person_id = ?1 AND verdict = 'approved' AND ?2 IS NOT NULL AND version_id IN (
    SELECT v.id FROM items i JOIN versions v ON v.item_id = i.id AND ${CURRENT} WHERE i.request_id = ?3)`,
  send: `INSERT INTO decisions (version_id, person_id, verdict, at, skipped)
    SELECT v.id, ?1, 'out', ?2, 1 FROM items i JOIN versions v ON v.item_id = i.id AND ${CURRENT}
    WHERE i.request_id = ?3 AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.version_id = v.id AND d.person_id = ?1)`
}

route('POST', '/api/requests/:id/all', async ({ request, env, ctx, url, db, params, me }) => {
  const r = await findRequest(db, params.id, me)
  if (!(await isReviewer(db, r.id, me.id))) fail(403, 'not-asked', 'You weren’t asked to review this one.')
  const data = await body(request)
  if (!Object.hasOwn(ALL, data.do)) fail(400, 'unknown', 'Reload the page and try again.')
  const result = await db.run(ALL[data.do], me.id, now(), r.id)
  const finished = await maybeFinished(env, ctx, db, url, r.id, me, { send: data.do === 'send' })
  if (finished) await background(ctx, filePass(env, db, env.FILES, { only: r.id }))
  return json({ ok: true, changed: result.meta?.changes ?? 0, finished })
})

route('POST', '/api/versions/:id/notes', async ({ request, env, ctx, url, db, params, me }) => {
  const v = await answerable(db, params.id, me)
  const reviewer = await isReviewer(db, v.request_id, me.id)
  if (!reviewer && me.role !== 'team') fail(403, 'not-asked', 'You weren’t asked to review this one.')
  if (!/^multipart\/form-data\b/i.test(request.headers.get('Content-Type') || '')) fail(415, 'not-form', 'Reload the page and try again.')
  if (Number(request.headers.get('Content-Length')) > MAX_VOICE + MAX_JSON) fail(413, 'too-large', 'That voice note is too long to save.')
  const form = await request.formData()
  const said = text(form.get('text'), 4000)
  const voice = form.get('voice')
  const hasVoice = voice && typeof voice === 'object' && voice.size > 0
  if (!said && !hasVoice) fail(400, 'empty', 'Type something or record a voice note first.')
  if (hasVoice && voice.size > MAX_VOICE) fail(413, 'too-large', 'That voice note is too long to save.')
  const voiceType = hasVoice ? String(voice.type || 'audio/webm').split(';')[0].toLowerCase() : null
  if (hasVoice && !/^audio\/[\w.+-]+$/.test(voiceType)) fail(415, 'not-audio', 'That voice note didn’t record properly. Try again.')
  const given = number(form.get('seconds'))
  const seconds = given === null ? null : Math.max(0, Math.min(given, config.maxVoiceSeconds + 5))
  const nid = id()
  if (hasVoice) await files(env).put(`n/${nid}/voice`, await voice.arrayBuffer(), { httpMetadata: { contentType: voiceType } })
  const x = fraction(form.get('x'))
  const y = fraction(form.get('y'))
  const t = number(form.get('t'))
  const at = now()
  const writes = [[
    `INSERT INTO notes (id, version_id, person_id, text, voice_type, voice_seconds, x, y, t, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    nid, v.id, me.id, said, voiceType, hasVoice ? seconds : null,
    x !== null && y !== null ? x : null, x !== null && y !== null ? y : null, t !== null && t >= 0 ? t : null, at
  ]]
  // A note from someone asked to review, who hadn't answered yet, means it needs changes. One sent from Needs changes
  // or Disapprove says so whatever the earlier answer was. (`changes` is what pages open since before Disapprove send.)
  if (reviewer) {
    const answer = ['changes', 'out'].find((x) => x === form.get('answer')) || (form.get('changes') === '1' ? 'changes' : null)
    writes.push([
      `INSERT INTO decisions (version_id, person_id, verdict, at) VALUES (?, ?, ?, ?)
       ON CONFLICT (version_id, person_id) DO UPDATE SET verdict = excluded.verdict, at = excluded.at, skipped = 0 ${answer ? '' : 'WHERE decisions.skipped = 1'}`,
      v.id, me.id, answer || 'changes', at
    ])
  }
  await db.batch(writes)
  const decision = await db.first('SELECT verdict FROM decisions WHERE version_id = ? AND person_id = ?', v.id, me.id)
  const finished = reviewer ? await maybeFinished(env, ctx, db, url, v.request_id, me) : false
  return json({
    ok: true,
    note: {
      id: nid, by: { id: me.id, name: me.name, role: me.role }, text: said, voice: hasVoice ? { type: voiceType, seconds } : null,
      x: x !== null && y !== null ? x : null, y: x !== null && y !== null ? y : null, t: t !== null && t >= 0 ? t : null,
      at, done: false, mine: true
    },
    verdict: decision?.verdict || null,
    finished
  })
})

async function findNote(db, nid, me) {
  const n = await db.first('SELECT * FROM notes WHERE id = ?', nid)
  if (!n) fail(404, 'no-note', 'That note isn’t here any more.')
  await findVersion(db, n.version_id, me)
  if (me.role !== 'team' && n.person_id !== me.id) fail(404, 'no-note', 'That note isn’t here any more.')
  return n
}

route('GET', '/api/notes/:id/voice', async ({ request, env, db, params, me }) => {
  const n = await findNote(db, params.id, me)
  if (!n.voice_type) fail(404, 'no-voice', 'That note has no voice recording.')
  return serve(request, env, `n/${n.id}/voice`, { name: `voice-note.${n.voice_type.includes('mp4') ? 'm4a' : 'webm'}`, download: false })
})

route('PATCH', '/api/notes/:id', async ({ request, db, params, me }) => {
  const n = await findNote(db, params.id, me)
  const data = await body(request)
  await db.run('UPDATE notes SET done_at = ? WHERE id = ?', data.done ? now() : null, n.id)
  return json({ ok: true })
}, 'team')

route('DELETE', '/api/notes/:id', async ({ env, db, params, me }) => {
  const n = await findNote(db, params.id, me)
  if (n.person_id !== me.id && me.role !== 'team') fail(403, 'not-yours', 'Only the person who left a note can delete it.')
  if (n.voice_type) await files(env).delete(`n/${n.id}/voice`)
  // Taking back the only note on something you said needs changes takes back the answer too: the team shouldn't be left
  // with nothing to go on. A No stands by itself, with a reason or without.
  const [, [left], [said]] = (await db.batch([
    ['DELETE FROM notes WHERE id = ?', n.id],
    ['SELECT COUNT(*) AS n FROM notes WHERE version_id = ? AND person_id = ?', n.version_id, n.person_id],
    ['SELECT verdict FROM decisions WHERE version_id = ? AND person_id = ?', n.version_id, n.person_id]
  ])).map((r) => r.results || [])
  let verdict = said?.verdict || null
  if (n.person_id === me.id && verdict === 'changes' && !left.n) {
    // It has no answer now, so they aren't finished with the review: reminders start again, and sending
    // their answers tells the team again.
    await db.batch([
      ["DELETE FROM decisions WHERE version_id = ? AND person_id = ? AND verdict = 'changes'", n.version_id, n.person_id],
      [`UPDATE reviewers SET finished_at = NULL WHERE person_id = ? AND request_id = (
          SELECT i.request_id FROM versions v JOIN items i ON i.id = v.item_id WHERE v.id = ?)`, n.person_id, n.version_id]
    ])
    verdict = null
  }
  return json({ ok: true, verdict })
})

// ---------- Clips from a sermon ----------

clipRoutes(route, { body, bytes, files, serve, guessesLeft, wrongGuess, background, removeRequest, removeItem, removeVersions, startUpload, sendOut })
