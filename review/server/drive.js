// Bringing a photographer's Google Drive folder into a review, Google to R2 directly: nothing passes through the
// media team's computer, and Google's own thumbnails become the grid's and the screen's pictures (so an iPhone's
// HEIC photos show in every browser).
//
// The page reaches Drive one of two ways, set in Cloudflare:
//   GOOGLE_SERVICE_ACCOUNT  the JSON key of a Google service account. Folders shared with its address (as with a
//                           person) can be read, and stay private. The page shows the address to share with.
//   GOOGLE_API_KEY          a Google API key. Only folders set to "Anyone with the link" can be read.
// With both, the service account is tried first.

import { Fail } from './util.js'

const SCOPE = 'https://www.googleapis.com/auth/drive.readonly'
const FOLDER = 'application/vnd.google-apps.folder'
const FIELDS = 'id,name,mimeType,size,thumbnailLink,imageMediaMetadata(width,height,rotation),videoMediaMetadata(width,height,durationMillis)'

const api = (env) => env.DRIVE_API || 'https://www.googleapis.com'

function account(env) {
  if (!env.GOOGLE_SERVICE_ACCOUNT) return null
  try {
    const a = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT)
    return a.client_email && a.private_key ? a : null
  } catch {
    return null
  }
}

export function driveReady(env) {
  return Boolean(account(env) || env.GOOGLE_API_KEY)
}

// What the page tells the media team: the address to share folders with, if there is one.
export function driveInfo(env) {
  if (!driveReady(env)) return null
  return { email: account(env)?.client_email || null }
}

export function folderId(link) {
  const s = String(link || '').trim()
  const m = /\/folders\/([\w-]{10,})/.exec(s) || /[?&]id=([\w-]{10,})/.exec(s) || /^([\w-]{10,})$/.exec(s)
  return m ? m[1] : null
}

export function kindOfType(type) {
  if (/^image\//.test(type)) return 'photo'
  if (/^video\//.test(type)) return 'video'
  if (type === 'application/pdf') return 'file'
  return null
}

// ---------- Signing in as the service account ----------

const b64url = (data) => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function pemBytes(pem) {
  const base64 = String(pem).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
}

let cached = null

async function token(env) {
  const a = account(env)
  if (!a) return null
  if (cached && cached.for === a.client_email && cached.until > Date.now() + 60_000) return cached.token
  const tokenUrl = a.token_uri || 'https://oauth2.googleapis.com/token'
  const now = Math.floor(Date.now() / 1000)
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({
    iss: a.client_email, scope: SCOPE, aud: tokenUrl, iat: now, exp: now + 3600
  }))}`
  let jwt
  try {
    const key = await crypto.subtle.importKey('pkcs8', pemBytes(a.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
    jwt = `${unsigned}.${b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)))}`
  } catch {
    throw new Fail(503, 'drive-key', 'The Google key in Cloudflare (GOOGLE_SERVICE_ACCOUNT) can’t be read. Paste the whole JSON file into it again.')
  }
  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt })
  })
  if (!response.ok) {
    console.error(`drive: Google refused the service account (${response.status})`)
    throw new Fail(503, 'drive-refused', 'Google refused the review page’s sign-in. Check the service account key in Cloudflare.')
  }
  const data = await response.json()
  cached = { for: a.client_email, token: data.access_token, until: Date.now() + (Number(data.expires_in) || 3600) * 1000 }
  return cached.token
}

// ---------- Asking Drive ----------

async function get(env, url, { asked } = {}) {
  let t = null
  try {
    t = await token(env)
  } catch (error) {
    // The service account is broken or refused: with an API key, folders open to anyone still open.
    if (!env.GOOGLE_API_KEY) throw error
    console.error(`drive: the service account didn’t work (${error?.message || error}); trying the API key`)
  }
  const tries = []
  if (t) tries.push({ headers: { Authorization: `Bearer ${t}` } })
  if (env.GOOGLE_API_KEY) tries.push({ key: env.GOOGLE_API_KEY })
  let last = null
  for (const attempt of tries) {
    const u = new URL(url)
    if (attempt.key) u.searchParams.set('key', attempt.key)
    last = await fetch(u, { headers: attempt.headers || {} })
    // A folder shared with "Anyone with the link" but not with the service account can still open with the key.
    if (last.ok || (last.status !== 404 && last.status !== 403)) return last
  }
  if (last && (last.status === 404 || last.status === 403)) {
    const a = account(env)
    throw new Fail(404, 'drive-not-shared', a
      ? `Google Drive won’t open that ${asked || 'folder'} for the review page. In Drive, share it with ${a.client_email} (as Viewer), or set it to Anyone with the link.`
      : `Google Drive won’t open that ${asked || 'folder'}. In Drive, set it to Anyone with the link can view.`)
  }
  if (!last) throw new Fail(503, 'no-drive', 'Google Drive isn’t set up for the review page yet. The README says how.')
  console.error(`drive: Google answered ${last.status}`)
  throw new Fail(502, 'drive-broken', 'Google Drive didn’t answer properly. Try again in a minute.')
}

function filesUrl(env, path, params) {
  const u = new URL(`${api(env)}/drive/v3/files${path}`)
  for (const [k, v] of Object.entries({ supportsAllDrives: 'true', ...params })) u.searchParams.set(k, v)
  return u.toString()
}

// A folder's photos, videos and PDFs (in the order the camera named them), and the folders inside it.
export async function listFolder(env, id) {
  const folder = await (await get(env, filesUrl(env, `/${encodeURIComponent(id)}`, { fields: 'id,name,mimeType' }))).json()
  if (folder.mimeType !== FOLDER) throw new Fail(400, 'not-a-folder', 'That link is to one file, not a folder. Copy the link to the folder it’s in.')
  const all = []
  let page = ''
  for (let n = 0; n < 10; n++) {
    const response = await get(env, filesUrl(env, '', {
      q: `'${id}' in parents and trashed = false`,
      fields: 'nextPageToken,files(id,name,mimeType,size)',
      pageSize: '1000',
      includeItemsFromAllDrives: 'true',
      ...(page ? { pageToken: page } : {})
    }))
    const data = await response.json()
    all.push(...(data.files || []))
    page = data.nextPageToken
    if (!page) break
  }
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })
  const media = all.filter((f) => kindOfType(f.mimeType)).sort(byName)
  return {
    folder: { id: folder.id, name: folder.name },
    files: media.map((f) => ({ id: f.id, name: f.name, type: f.mimeType, size: Number(f.size) || 0, kind: kindOfType(f.mimeType) })),
    folders: all.filter((f) => f.mimeType === FOLDER).sort(byName).map((f) => ({ id: f.id, name: f.name })),
    skipped: all.length - media.length - all.filter((f) => f.mimeType === FOLDER).length
  }
}

export async function fileInfo(env, id) {
  const f = await (await get(env, filesUrl(env, `/${encodeURIComponent(id)}`, { fields: FIELDS }), { asked: 'file' })).json()
  const image = f.imageMediaMetadata || {}
  const video = f.videoMediaMetadata || {}
  // Drive gives a photo's stored size and how far it's turned; a photo taken upright is stored on its side.
  const turned = (Number(image.rotation) || 0) % 2 === 1
  const width = Number(video.width || (turned ? image.height : image.width)) || null
  const height = Number(video.height || (turned ? image.width : image.height)) || null
  return {
    id: f.id,
    name: f.name,
    type: f.mimeType,
    kind: kindOfType(f.mimeType),
    size: Number(f.size) || 0,
    width,
    height,
    duration: video.durationMillis ? Number(video.durationMillis) / 1000 : null,
    thumbnail: f.thumbnailLink || null
  }
}

export async function fileBody(env, id) {
  return get(env, filesUrl(env, `/${encodeURIComponent(id)}`, { alt: 'media' }), { asked: 'file' })
}

// Google's picture of the file at `size` pixels on its longest side, as JPEG bytes, or null.
export async function picture(env, link, size) {
  if (!link) return null
  const url = link.replace(/=s\d+(-[a-z]+)?$/, '') + `=s${size}`
  try {
    let response = await fetch(url)
    if (response.status === 401 || response.status === 403) {
      const t = await token(env)
      if (t) response = await fetch(url, { headers: { Authorization: `Bearer ${t}` } })
    }
    if (!response.ok || !/^image\//.test(response.headers.get('Content-Type') || '')) return null
    const bytes = await response.arrayBuffer()
    return bytes.byteLength ? { bytes, type: response.headers.get('Content-Type').split(';')[0] } : null
  } catch {
    return null
  }
}
