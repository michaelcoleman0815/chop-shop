// A pretend push service (what Google, Apple and Mozilla run for real) and a pretend phone: the phone makes its
// keys the way a browser does, and reads what it's sent the way a browser does (RFC 8291), with node:crypto rather
// than the WebCrypto the server uses, so the two have to agree.

import { createServer } from 'node:http'
import crypto from 'node:crypto'
import assert from 'node:assert/strict'

export async function fakePush() {
  const received = []
  const status = new Map()
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) })
      res.writeHead(status.get(req.url) || 201).end()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${server.address().port}`
  return { origin, received, status, close: () => server.close() }
}

export function fakePhone(service, name) {
  const keys = crypto.createECDH('prime256v1')
  keys.generateKeys()
  const auth = crypto.randomBytes(16)
  const endpoint = `${service.origin}/send/${name}`
  return {
    endpoint,
    subscription: { endpoint, keys: { p256dh: keys.getPublicKey('base64url'), auth: auth.toString('base64url') } },
    // What this phone was sent, read and checked: the server's signature, and the message only this phone can open.
    inbox() {
      return service.received.filter((m) => m.path === `/send/${name}`).map((m) => {
        assert.equal(m.headers['content-encoding'], 'aes128gcm')
        assert.ok(Number(m.headers.ttl) > 0)
        const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(m.headers.authorization)
        const [head, claims, signature] = token.split('.')
        const raw = Buffer.from(key, 'base64url')
        const pub = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } })
        assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')), 'signed by the site')
        const said = JSON.parse(Buffer.from(claims, 'base64url'))
        assert.equal(said.aud, service.origin)
        assert.match(said.sub, /^https:\/\//)

        const body = m.body
        const salt = body.subarray(0, 16)
        const idlen = body[20]
        const theirs = body.subarray(21, 21 + idlen)
        const sealed = body.subarray(21 + idlen)
        const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest()
        const ikm = hmac(hmac(auth, keys.computeSecret(theirs)), Buffer.concat([Buffer.from('WebPush: info\0'), keys.getPublicKey(), theirs, Buffer.from([1])]))
        const prk = hmac(salt, ikm)
        const decipher = crypto.createDecipheriv('aes-128-gcm', hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16), hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12))
        decipher.setAuthTag(sealed.subarray(-16))
        const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()])
        let end = plain.length - 1
        while (plain[end] === 0) end--
        assert.equal(plain[end], 2)
        return { key, ...JSON.parse(plain.subarray(0, end)) }
      })
    }
  }
}
