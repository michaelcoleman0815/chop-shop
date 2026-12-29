// Small pieces every route uses: replies, ids, hashes, cookies and the database.

import { SCHEMA } from './schema.js'

// Every reply from a Function sets its own headers: Pages doesn't apply _headers to them.
const BASE = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer'
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...BASE, 'Content-Type': 'application/json; charset=utf-8', ...headers }
  })
}

export function redirect(to, headers = {}) {
  return new Response(null, { status: 303, headers: { ...BASE, Location: to, ...headers } })
}

export function plain(body, status, headers = {}) {
  return new Response(body, { status, headers: { ...BASE, ...headers } })
}

// A refusal a route can throw; the router turns it into { error, message } with the status.
export class Fail extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export const fail = (status, code, message) => {
  throw new Fail(status, code, message)
}

export const now = () => new Date().toISOString()

// The newest version of an item, where a query has it as `v` and the item as `i`.
export const CURRENT = 'v.number = (SELECT MAX(v2.number) FROM versions v2 WHERE v2.item_id = i.id)'

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'

// An id for a row: 14 characters with no look-alikes, about 70 bits, plenty for one church's reviews.
export function id(length = 14) {
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  let out = ''
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length]
  return out
}

// A secret for a link or a cookie: 32 random bytes, written URL-safe.
export function secret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function cookie(request, name) {
  const header = request.headers.get('Cookie') || ''
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim()
  }
  return ''
}

export function text(value, max = 2000) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export function number(value) {
  const n = typeof value === 'string' && value !== '' ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

export function fraction(value) {
  const n = number(value)
  return n === null ? null : Math.min(1, Math.max(0, n))
}

// The database, as D1 gives it: prepare, bind, then first, all or run.
export class Db {
  constructor(d1) {
    this.d1 = d1
  }
  stmt(sql, args) {
    return this.d1.prepare(sql).bind(...args.map((a) => (a === undefined ? null : a)))
  }
  async first(sql, ...args) {
    return (await this.stmt(sql, args).first()) ?? null
  }
  async all(sql, ...args) {
    return (await this.stmt(sql, args).all()).results ?? []
  }
  async run(sql, ...args) {
    return this.stmt(sql, args).run()
  }
  // Several writes that land together or not at all.
  async batch(list) {
    return this.d1.batch(list.map(([sql, ...args]) => this.stmt(sql, args)))
  }
}

// A column a table has gained since it was first made here. Two copies of the Function may both find it missing.
async function addColumn(db, table, column, is) {
  const there = () => db.first(`SELECT ${column} FROM ${table} LIMIT 1`)
  try {
    await there()
  } catch {
    await db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${is}`).catch(there)
  }
}

// Every column added since, looked for in one go: only a database that's behind pays for more.
const ADDED = [['clip_jobs', 'make', "TEXT NOT NULL DEFAULT 'clips'"], ['clip_jobs', 'length_sec', 'REAL'], ['requests', 'sermon_id', 'TEXT'], ['items', 'from_sec', 'REAL'], ['uploads', 'from_sec', 'REAL'], ['computers', 'wanted_at', 'TEXT'],
  ['decisions', 'skipped', 'INTEGER NOT NULL DEFAULT 0']]
async function upToDate(db) {
  try {
    await db.first(`SELECT ${ADDED.map(([table, column]) => `${table}.${column}`).join(', ')} FROM ${[...new Set(ADDED.map(([table]) => table))].join(', ')} LIMIT 1`)
  } catch {
    for (const [table, column, is] of ADDED) await addColumn(db, table, column, is)
  }
}

// The tables are made once per running copy of the Function, the first time it is asked anything.
const ready = new WeakMap()
export async function database(env) {
  if (!env.DB) fail(503, 'no-database', 'The review page isn’t connected to its database yet. The README says how.')
  const db = new Db(env.DB)
  if (!ready.has(env.DB)) {
    ready.set(env.DB, db.batch(SCHEMA.map((sql) => [sql])).then(() => upToDate(db)).catch((error) => {
      ready.delete(env.DB)
      throw error
    }))
  }
  await ready.get(env.DB)
  return db
}

// "2 photos", "1 video", "200 photos and 2 videos", "3 things".
export function counted(items) {
  return countWords(items.length, items.filter((i) => i.kind === 'photo').length, items.filter((i) => i.kind === 'video').length)
}

export function countWords(n, photos, videos) {
  const many = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`
  if (n && photos === n) return many(n, 'photo')
  if (n && videos === n) return many(n, 'video')
  if (n && photos + videos === n) return `${many(photos, 'photo')} and ${many(videos, 'video')}`
  return many(n, 'thing')
}

export function firstName(name) {
  // "Pastor Dave Smith" reads as "Pastor Dave" in a greeting; a plain name reads as its first word.
  const words = String(name || '').trim().split(/\s+/)
  if (words.length > 1 && /^(pastor|pr\.?|rev\.?|reverend|father|fr\.?|elder|deacon|bishop|minister)$/i.test(words[0])) {
    return `${words[0]} ${words[1]}`
  }
  return words[0] || 'there'
}
