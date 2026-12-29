// A stand-in for a person's own Google account, for the tests: Google's yes page, its sign-in, and a Drive the page may
// only touch through drive.file, so anything it didn't make itself is "File not found". Files arrive in pieces, as
// Google takes them: in order, in multiples of 256 KB, answered 308 until the last. `trouble` makes it misbehave.

import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'

const FOLDER = 'application/vnd.google-apps.folder'
const SCOPE = 'https://www.googleapis.com/auth/drive.file'

export async function fakeGoogle({ id = 'client-1', secret = 'shh', email = 'media@example.org' } = {}) {
  const files = new Map([['theirs', { name: 'Their own folder', mimeType: FOLDER, parents: ['root'], owned: false }]])
  const uploads = new Map()
  const codes = new Map()
  const keys = new Set()
  const tokens = new Set()
  const calls = { all: 0, pieces: 0, started: 0 }
  const trouble = { busy: 0, slow: 0, full: false, loseLast: 0, scope: SCOPE, email }
  const make = () => randomBytes(9).toString('hex')

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`)
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks)
    const send = (status, data, headers = {}) => {
      const out = data === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(data))
      res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': out.length, ...headers })
      res.end(out)
    }
    calls.all++
    if (trouble.slow) await new Promise((resolve) => setTimeout(resolve, trouble.slow))
    const form = new URLSearchParams(body.toString())
    if (url.pathname === '/token') {
      if (form.get('client_id') !== id || form.get('client_secret') !== secret) return send(401, { error: 'invalid_client' })
      if (form.get('grant_type') === 'authorization_code') {
        const asked = codes.get(form.get('code'))
        codes.delete(form.get('code'))
        if (!asked || asked !== form.get('redirect_uri')) return send(400, { error: 'invalid_grant' })
        const key = `key-${make()}`
        const token = `token-${make()}`
        keys.add(key)
        tokens.add(token)
        return send(200, { access_token: token, refresh_token: key, expires_in: 3600, scope: trouble.scope })
      }
      if (!keys.has(form.get('refresh_token'))) return send(400, { error: 'invalid_grant' })
      const token = `token-${make()}`
      tokens.add(token)
      return send(200, { access_token: token, expires_in: 3600, scope: trouble.scope })
    }
    if (url.pathname === '/consent') {
      // For trying it in a browser: someone who always presses Allow.
      res.writeHead(302, { Location: api.allow(url.href) })
      return res.end()
    }
    if (url.pathname === '/revoke') {
      keys.delete(form.get('token'))
      tokens.clear()
      return send(200, {})
    }
    if (!tokens.has((req.headers.authorization || '').replace(/^Bearer /, ''))) return send(401, { error: { code: 401 } })
    if (trouble.busy > 0) {
      trouble.busy--
      return send(503, { error: { code: 503 } })
    }
    const missing = () => send(404, { error: { code: 404, message: 'File not found' } })
    const mine = (fid) => files.get(fid)?.owned
    if (url.pathname === '/drive/v3/about') return send(200, { user: { emailAddress: trouble.email } })
    if (url.pathname === '/drive/v3/files' && req.method === 'POST') {
      const meta = JSON.parse(body)
      if (meta.parents?.some((p) => !mine(p))) return missing()
      const fid = make()
      files.set(fid, { name: meta.name, mimeType: meta.mimeType, parents: meta.parents || ['root'], owned: true, trashed: false })
      return send(200, { id: fid, webViewLink: `https://drive.google.com/drive/folders/${fid}` })
    }
    const fid = /^\/drive\/v3\/files\/(\w+)$/.exec(url.pathname)?.[1]
    if (fid) {
      if (!mine(fid)) return missing()
      if (req.method === 'PATCH') Object.assign(files.get(fid), JSON.parse(body))
      return send(200, { id: fid, trashed: files.get(fid).trashed })
    }
    if (url.pathname === '/upload/drive/v3/files' && req.method === 'POST') {
      const meta = JSON.parse(body)
      if (trouble.full) return send(403, { error: { code: 403, errors: [{ reason: 'storageQuotaExceeded' }] } })
      if (!mine(meta.parents[0])) return missing()
      const uid = make()
      calls.started++
      uploads.set(uid, { meta, type: req.headers['x-upload-content-type'], size: Number(req.headers['x-upload-content-length']), got: Buffer.alloc(0), file: null })
      return send(200, undefined, { Location: `http://${req.headers.host}/session/${uid}` })
    }
    const up = uploads.get(/^\/session\/(\w+)$/.exec(url.pathname)?.[1])
    if (!up) return missing()
    const range = req.headers['content-range'] || ''
    const more = () => send(308, undefined, up.got.length ? { Range: `bytes=0-${up.got.length - 1}` } : {})
    if (up.file) return send(200, { id: up.file })
    if (/^bytes \*\//.test(range)) return more()
    const [, from, to, size] = (/^bytes (\d+)-(\d+)\/(\d+)$/.exec(range) || []).map(Number)
    const last = to + 1 === size
    if (size !== up.size || from !== up.got.length || body.length !== to - from + 1 || (!last && body.length % (256 * 1024))) return send(400, { error: { code: 400 } })
    calls.pieces++
    up.got = Buffer.concat([up.got, body])
    if (!last) return more()
    up.file = make()
    files.set(up.file, { name: up.meta.name, mimeType: up.type, parents: up.meta.parents, owned: true, trashed: false, bytes: up.got })
    if (trouble.loseLast > 0) {
      // It has the file, but the answer never arrives.
      trouble.loseLast--
      return req.socket.destroy()
    }
    return send(200, { id: up.file })
  })
  await new Promise((resolve) => server.listen(0, resolve))
  const at = `http://localhost:${server.address().port}`
  const inside = (parent) => [...files].filter(([, f]) => f.parents[0] === parent && !f.trashed).map(([fid, f]) => ({ id: fid, ...f }))
  const api = {
    env: { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret, GOOGLE_OAUTH: at, DRIVE_API: at, GOOGLE_CONSENT: 'https://accounts.google.com/o/oauth2/v2/auth' },
    // The person pressing Allow on Google's page: gives the address Google sends them back to.
    allow(link) {
      const u = new URL(link)
      const code = make()
      codes.set(code, u.searchParams.get('redirect_uri'))
      return `${u.searchParams.get('redirect_uri')}?state=${encodeURIComponent(u.searchParams.get('state'))}&code=${code}`
    },
    files, uploads, calls, trouble, keys, inside,
    // What's in Drive, as { folder: [names] }, under the page's own folder.
    tree() {
      const root = inside('root').find((f) => f.owned)
      return root ? Object.fromEntries(inside(root.id).map((f) => [f.name, inside(f.id).map((x) => x.name).sort()])) : null
    },
    forget: () => tokens.clear(),
    close: () => server.close()
  }
  return api
}
