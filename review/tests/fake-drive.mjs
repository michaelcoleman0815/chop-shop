// A stand-in for Google Drive and Google's sign-in, for the tests: the endpoints server/drive.js calls, with
// folders shared with the service account, folders set to "Anyone with the link", and ones shared with nobody.
// It checks the service account's signed token with the real public key, and pages lists two at a time so the
// paging is tested too.

import { createServer } from 'node:http'
import { createVerify, generateKeyPairSync } from 'node:crypto'

export function serviceAccount() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
  return { privateKey, publicKey, email: 'tlc-review@tlc-review-test.iam.gserviceaccount.com' }
}

const FOLDER = 'application/vnd.google-apps.folder'

// items: id → { name, mimeType, parent, shared (with the service account), public, bytes, meta, thumb }
export async function fakeDrive({ items, publicKey, email, apiKey }) {
  const calls = { token: 0, thumbs: [], media: 0 }
  const fromBase64url = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

  const canSee = (item, auth) => {
    if (!item) return false
    const top = (it) => (it.parent && items[it.parent] ? top(items[it.parent]) : it)
    const root = top(item)
    if (auth === 'account') return Boolean(item.shared || root.shared || item.public || root.public)
    if (auth === 'key') return Boolean(item.public || root.public)
    return false
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://drive')
    const send = (status, body, type = 'application/json') => {
      const data = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': data.length })
      res.end(data)
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const form = new URLSearchParams(Buffer.concat(chunks).toString())
      const [h, c, sig] = String(form.get('assertion')).split('.')
      const verify = createVerify('RSA-SHA256')
      verify.update(`${h}.${c}`)
      const claims = JSON.parse(fromBase64url(c).toString())
      if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer' || !verify.verify(publicKey, fromBase64url(sig)) ||
        claims.iss !== email || claims.scope !== 'https://www.googleapis.com/auth/drive.readonly' || !claims.aud.endsWith('/token')) {
        return send(400, { error: 'invalid_grant' })
      }
      calls.token += 1
      return send(200, { access_token: 'fake-token', expires_in: 3600, token_type: 'Bearer' })
    }
    const auth = req.headers.authorization === 'Bearer fake-token' ? 'account' : url.searchParams.get('key') === apiKey ? 'key' : null
    if (url.pathname.startsWith('/thumb/')) {
      const [, id, size] = /^\/thumb\/([\w-]+)=s(\d+)$/.exec(url.pathname) || []
      if (!items[id]) return send(404, 'no')
      calls.thumbs.push(`${id}@${size}`)
      return send(200, items[id].thumb || Buffer.from([0xff, 0xd8, 0xff, Number(size) % 256]), 'image/jpeg')
    }
    if (url.pathname === '/drive/v3/files') {
      const parent = /'([\w-]+)' in parents/.exec(url.searchParams.get('q') || '')?.[1]
      if (!canSee(items[parent], auth)) return send(404, { error: { code: 404, message: 'File not found' } })
      const children = Object.entries(items).filter(([, it]) => it.parent === parent).map(([id, it]) => ({ id, name: it.name, mimeType: it.mimeType, size: it.bytes ? String(it.bytes.length) : undefined }))
      const from = Number(url.searchParams.get('pageToken') || 0)
      const page = children.slice(from, from + 2)
      return send(200, { files: page, ...(from + 2 < children.length ? { nextPageToken: String(from + 2) } : {}) })
    }
    const id = /^\/drive\/v3\/files\/([\w-]+)$/.exec(url.pathname)?.[1]
    const item = items[id]
    if (!canSee(item, auth)) return send(404, { error: { code: 404, message: 'File not found' } })
    if (url.searchParams.get('alt') === 'media') {
      calls.media += 1
      return send(200, item.bytes, item.mimeType)
    }
    return send(200, {
      id, name: item.name, mimeType: item.mimeType, size: item.bytes ? String(item.bytes.length) : undefined,
      ...(item.mimeType !== FOLDER ? { thumbnailLink: `http://localhost:${server.address().port}/thumb/${id}=s220` } : {}),
      ...(item.meta || {})
    })
  })
  await new Promise((resolve) => server.listen(0, resolve))
  return { url: `http://localhost:${server.address().port}`, calls, close: () => server.close() }
}
