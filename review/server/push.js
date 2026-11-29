// Notifications on a phone, free: Web Push. The browser's own push service (Google's for Chrome and Android,
// Apple's for iPhone and Safari, Mozilla's for Firefox) carries them, and nothing is set up anywhere first.
// On an iPhone the page has to be on the home screen (Share, Add to Home Screen) before it can ask.
//
// Each message is encrypted for the one phone that asked (RFC 8291) and signed with this site's own key
// (VAPID, RFC 8292), made the first time it's needed and kept in the settings table.

import config from '../review.config.mjs'
import { now } from './util.js'

const enc = new TextEncoder()

export const b64u = {
  enc: (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (text) => Uint8Array.from(atob(String(text).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data))
}

// Only the push services browsers use: a subscription can't make this site send requests anywhere else.
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/

export function pushEndpoint(env, value) {
  try {
    const u = new URL(String(value))
    if (String(value).length > 1000) return null
    if (u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname)) return u.href
    // Tests and the local server point at a pretend push service on this computer.
    if (env.PUSH_ALLOW_LOCAL && u.hostname === '127.0.0.1') return u.href
  } catch {}
  return null
}

// A subscription's keys as the browser gives them: the phone's public key (65 bytes) and a 16-byte secret.
export function pushKeys(keys) {
  try {
    const p256dh = b64u.dec(keys?.p256dh)
    const auth = b64u.dec(keys?.auth)
    if (p256dh.length === 65 && p256dh[0] === 4 && auth.length === 16) return { p256dh: b64u.enc(p256dh), auth: b64u.enc(auth) }
  } catch {}
  return null
}

// This site's signing key, made once. Kept per database, so tests with their own databases get their own.
const keyCache = new WeakMap()
export async function vapidKeys(db) {
  const cached = keyCache.get(db.d1)
  if (cached) return cached
  let row = await db.first("SELECT value FROM settings WHERE key = 'vapid'")
  if (!row) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const value = JSON.stringify({
      jwk: await crypto.subtle.exportKey('jwk', pair.privateKey),
      publicKey: b64u.enc(await crypto.subtle.exportKey('raw', pair.publicKey))
    })
    // Two first visits at once: whichever lands first is the key.
    await db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('vapid', ?)", value)
    row = await db.first("SELECT value FROM settings WHERE key = 'vapid'")
  }
  const keys = JSON.parse(row.value)
  keyCache.set(db.d1, keys)
  return keys
}

async function vapidHeader(keys, endpoint) {
  const part = (data) => b64u.enc(enc.encode(JSON.stringify(data)))
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: `https://${config.domain}`
  })}`
  const key = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned))
  return `vapid t=${unsigned}.${b64u.enc(signature)}, k=${keys.publicKey}`
}

// The message, encrypted so only the phone that subscribed can read it (RFC 8291, aes128gcm).
export async function encrypt(text, p256dh, auth) {
  const phoneKey = b64u.dec(p256dh)
  const secret = b64u.dec(auth)
  const mine = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const myKey = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey))
  const theirs = await crypto.subtle.importKey('raw', phoneKey, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, mine.privateKey, 256))
  const ikm = await hmac(await hmac(secret, shared), concat(enc.encode('WebPush: info\0'), phoneKey, myKey, Uint8Array.of(1)))
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const prk = await hmac(salt, ikm)
  const cek = (await hmac(prk, enc.encode('Content-Encoding: aes128gcm\0\x01'))).slice(0, 16)
  const nonce = (await hmac(prk, enc.encode('Content-Encoding: nonce\0\x01'))).slice(0, 12)
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(enc.encode(text), Uint8Array.of(2))))
  const header = new Uint8Array(21)
  header.set(salt)
  new DataView(header.buffer).setUint32(16, 4096)
  header[20] = myKey.length
  return concat(header, myKey, sealed)
}

// Sends each person their notification ({ title, body, url, tag }) on every phone they turned them on for.
// `messages` maps a person's id to theirs. Returns the ids of the people it reached on at least one phone.
export async function pushTo(env, db, messages) {
  return new Set((await pushEach(env, db, messages)).filter((r) => r.ok).map((r) => r.person))
}

// The same, saying what each phone's push service answered. Phones that have turned them off since are forgotten.
export async function pushEach(env, db, messages) {
  const results = []
  const ids = [...messages.keys()]
  if (!ids.length) return results
  const subs = await db.all(
    `SELECT endpoint, person_id, p256dh, auth, device FROM push_subs WHERE person_id IN (${ids.map(() => '?').join(', ')})`, ...ids
  )
  if (!subs.length) return results
  const keys = await vapidKeys(db)
  const headers = new Map()
  const gone = []
  await Promise.all(subs.map(async (s) => {
    const host = new URL(s.endpoint).host
    try {
      const aud = new URL(s.endpoint).origin
      if (!headers.has(aud)) headers.set(aud, vapidHeader(keys, s.endpoint))
      const response = await fetch(s.endpoint, {
        method: 'POST',
        headers: {
          Authorization: await headers.get(aud),
          TTL: String(3 * 24 * 3600),
          Urgency: 'normal',
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream'
        },
        body: await encrypt(JSON.stringify(messages.get(s.person_id)), s.p256dh, s.auth)
      })
      const said = response.ok ? '' : (await response.text().catch(() => '')).slice(0, 200)
      results.push({ person: s.person_id, device: s.device, host, ok: response.ok, status: response.status, said })
      if (response.status === 404 || response.status === 410) gone.push(s.endpoint)
      else if (!response.ok) console.error(`push: ${host} answered ${response.status}: ${said}`)
    } catch (error) {
      results.push({ person: s.person_id, device: s.device, host, ok: false, status: 0, said: String(error?.message || error).slice(0, 200) })
      console.error(`push: ${host} could not be reached (${error?.message || error})`)
    }
  }))
  if (gone.length) await db.batch(gone.map((endpoint) => ['DELETE FROM push_subs WHERE endpoint = ?', endpoint]))
  return results
}

// Remembers this phone for this person, or moves it to them if someone else signed in on it before.
export async function savePush(db, person, endpoint, keys, device) {
  await db.batch([
    [`INSERT INTO push_subs (endpoint, person_id, p256dh, auth, device, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (endpoint) DO UPDATE SET person_id = excluded.person_id, p256dh = excluded.p256dh, auth = excluded.auth,
        device = excluded.device`, endpoint, person.id, keys.p256dh, keys.auth, device, now()],
    // Ten phones and computers each is plenty; the oldest go.
    [`DELETE FROM push_subs WHERE person_id = ? AND endpoint NOT IN
      (SELECT endpoint FROM push_subs WHERE person_id = ? ORDER BY created_at DESC LIMIT 10)`, person.id, person.id]
  ])
}
