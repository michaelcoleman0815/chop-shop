// Stand-ins for Cloudflare's D1 database and R2 bucket, for the local server and the tests. They answer the
// calls server/ makes and no others: D1's prepare/bind/first/all/run/batch over Node's own SQLite, and R2's
// head/get/put/delete and multipart uploads over a folder.

import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'

process.removeAllListeners('warning')
process.on('warning', (w) => {
  if (w.name !== 'ExperimentalWarning') console.warn(w)
})

const clean = (args) => args.map((a) => (a === undefined ? null : typeof a === 'boolean' ? Number(a) : a))
const plainRow = (row) => (row ? { ...row } : null)

export function d1(path = ':memory:') {
  const db = new DatabaseSync(path)
  // How many statements have run, batches counted statement by statement, as D1's per-request limit counts them.
  let queries = 0
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
  const statement = (sql, args = []) => ({
    sql,
    args,
    bind: (...next) => statement(sql, clean(next)),
    first: async (column) => {
      queries++
      const row = plainRow(db.prepare(sql).get(...args))
      return row && column ? row[column] : row
    },
    all: async () => {
      queries++
      return { success: true, meta: {}, results: db.prepare(sql).all(...args).map(plainRow) }
    },
    run: async () => {
      queries++
      const r = db.prepare(sql).run(...args)
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) }, results: [] }
    },
    now() {
      queries++
      if (/^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql)) return { success: true, meta: {}, results: db.prepare(sql).all(...args).map(plainRow) }
      const r = db.prepare(sql).run(...args)
      return { success: true, meta: { changes: Number(r.changes) }, results: [] }
    }
  })
  return {
    prepare: (sql) => statement(sql),
    // D1 runs a batch as one transaction.
    batch: async (list) => {
      db.exec('BEGIN')
      try {
        const out = list.map((s) => s.now())
        db.exec('COMMIT')
        return out
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    exec: async (sql) => db.exec(sql),
    close: () => db.close(),
    get queries() {
      return queries
    }
  }
}

const md5 = (buffer) => createHash('md5').update(buffer).digest('hex')

function toBuffer(value) {
  if (typeof value === 'string') return Buffer.from(value)
  if (value instanceof ArrayBuffer) return Buffer.from(value)
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  throw new Error('local R2 takes strings, ArrayBuffers and typed arrays')
}

export function r2(dir) {
  mkdirSync(join(dir, '.multipart'), { recursive: true })
  const file = (key) => join(dir, encodeURIComponent(key))
  const metaFile = (key) => `${file(key)}.meta.json`

  const head = async (key) => {
    if (!existsSync(metaFile(key))) return null
    const meta = JSON.parse(readFileSync(metaFile(key), 'utf8'))
    return { key, size: meta.size, etag: meta.etag, httpEtag: `"${meta.etag}"`, httpMetadata: meta.httpMetadata || {} }
  }
  const write = (key, buffer, httpMetadata = {}) => {
    writeFileSync(file(key), buffer)
    writeFileSync(metaFile(key), JSON.stringify({ size: buffer.length, etag: md5(buffer), httpMetadata }))
  }

  const multipart = (key, uploadId) => {
    const parts = join(dir, '.multipart', uploadId)
    return {
      key,
      uploadId,
      async uploadPart(n, value) {
        if (!existsSync(parts)) throw new Error('local R2: no such multipart upload')
        const buffer = toBuffer(value)
        writeFileSync(join(parts, String(n)), buffer)
        return { partNumber: n, etag: md5(buffer) }
      },
      async complete(list) {
        if (!existsSync(parts)) throw new Error('local R2: no such multipart upload')
        const options = JSON.parse(readFileSync(join(parts, 'options.json'), 'utf8'))
        writeFileSync(file(key), Buffer.alloc(0))
        const hash = createHash('md5')
        for (const p of list) {
          const buffer = readFileSync(join(parts, String(p.partNumber)))
          if (md5(buffer) !== p.etag) throw new Error(`local R2: part ${p.partNumber} does not match its etag`)
          appendFileSync(file(key), buffer)
          hash.update(buffer)
        }
        const size = statSync(file(key)).size
        writeFileSync(metaFile(key), JSON.stringify({ size, etag: hash.digest('hex'), httpMetadata: options.httpMetadata || {} }))
        rmSync(parts, { recursive: true, force: true })
        return head(key)
      },
      async abort() {
        rmSync(parts, { recursive: true, force: true })
      }
    }
  }

  return {
    head,
    async get(key, options = {}) {
      const object = await head(key)
      if (!object) return null
      const range = options.range
      const start = range?.offset ?? 0
      const end = range ? start + range.length - 1 : object.size - 1
      const stream = object.size === 0 ? Readable.from([]) : createReadStream(file(key), { start, end })
      return { ...object, range: range ? { offset: start, length: end - start + 1 } : undefined, body: Readable.toWeb(stream) }
    },
    async put(key, value, options = {}) {
      // A stream (a file coming straight from Google Drive) is read to the end first.
      if (value && typeof value.getReader === 'function') value = await new Response(value).arrayBuffer()
      write(key, toBuffer(value), options.httpMetadata)
      return head(key)
    },
    async delete(keys) {
      for (const key of [].concat(keys)) {
        rmSync(file(key), { force: true })
        rmSync(metaFile(key), { force: true })
      }
    },
    async createMultipartUpload(key, options = {}) {
      const uploadId = randomUUID()
      const parts = join(dir, '.multipart', uploadId)
      mkdirSync(parts, { recursive: true })
      writeFileSync(join(parts, 'options.json'), JSON.stringify(options))
      return multipart(key, uploadId)
    },
    resumeMultipartUpload: (key, uploadId) => multipart(key, uploadId),
    // For the tests: every key stored, multipart leftovers aside.
    keys: () => readdirSync(dir).filter((f) => f.endsWith('.meta.json')).map((f) => decodeURIComponent(f.slice(0, -10)))
  }
}
