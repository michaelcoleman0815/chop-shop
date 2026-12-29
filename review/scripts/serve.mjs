// Runs the review page on this computer, the way Cloudflare Pages runs it: public/ as the site (with the
// rules in public/_headers, and index.html for any address that isn't a file), and server/app.js for /api
// and /in. The database and files are kept in .data/ until you delete it.
//
//   node scripts/serve.mjs [--port 4400] [--data .data] [--outbox] [--fresh]
//
// The setup code is "local" unless SETUP_CODE says otherwise. With --outbox, texts and emails that would be
// sent automatically are printed here instead, so you can try that path without Twilio or Resend.

import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { d1, r2 } from './local.mjs'
import { handle } from '../server/app.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const PORT = Number(opt('--port', process.env.PORT || 4400))
const DATA = resolve(ROOT, opt('--data', '.data'))
const PUBLIC = join(ROOT, 'public')

if (args.includes('--fresh')) rmSync(DATA, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })

const outbox = []
outbox.push = (message) => {
  console.log(`\n[would send by ${message.by} to ${message.to}]\n${message.subject ? `${message.subject}\n` : ''}${message.body}\n`)
  return Array.prototype.push.call(outbox, message)
}

const env = {
  DB: d1(join(DATA, 'review.db')),
  FILES: r2(join(DATA, 'files')),
  SETUP_CODE: process.env.SETUP_CODE || 'local',
  // Google Drive, Twilio, Resend and Claude, if you have keys to try them with (README).
  ...Object.fromEntries([
    'GOOGLE_SERVICE_ACCOUNT', 'GOOGLE_API_KEY', 'DRIVE_API', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_OAUTH', 'GOOGLE_CONSENT',
    'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM', 'PUSH_ALLOW_LOCAL', 'RESEND_API_KEY', 'MAIL_FROM',
    'ANTHROPIC_API_KEY', 'CLAUDE_API',
    // Where a shared video's name and picture come from, for trying it without the internet.
    'DRIVE', 'YOUTUBE'
  ].filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
  ...(args.includes('--outbox') ? { OUTBOX: outbox } : {})
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json', '.json': 'application/json'
}

function headerRules() {
  const out = []
  let current = null
  for (const line of readFileSync(join(PUBLIC, '_headers'), 'utf8').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    if (/^\s/.test(line) && current) {
      const at = line.indexOf(':')
      current.headers.push([line.slice(0, at).trim(), line.slice(at + 1).trim()])
    } else {
      current = { pattern: line.trim(), headers: [] }
      out.push(current)
    }
  }
  return out
}
const matches = (pattern, path) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(path)

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`)
    // The code's address carries a stamp (public/_redirects).
    const path = decodeURIComponent(url.pathname).replace(/^\/v\/[^/]+\/(?=js\/|app\.css$)/, '/')
    if (path === '/api' || path.startsWith('/api/') || path.startsWith('/in/')) {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const hasBody = !['GET', 'HEAD'].includes(req.method)
      const headers = new Headers()
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v)
      const request = new Request(url, { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined })
      const response = await handle(request, env, {})
      const out = {}
      response.headers.forEach((v, k) => (out[k] = v))
      res.writeHead(response.status, out)
      if (response.body && req.method !== 'HEAD') Readable.fromWeb(response.body).pipe(res)
      else res.end()
      return
    }
    // Pages serves index.html for any address that isn't a file, as long as there's no 404.html.
    let file = join(PUBLIC, path)
    if (!file.startsWith(PUBLIC) || path.startsWith('/_')) file = join(PUBLIC, 'index.html')
    else if (!existsSync(file) || statSync(file).isDirectory()) file = existsSync(join(file, 'index.html')) ? join(file, 'index.html') : join(PUBLIC, 'index.html')
    const headers = { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=0, must-revalidate' }
    for (const rule of headerRules()) if (matches(rule.pattern, path)) for (const [k, v] of rule.headers) headers[k] = v
    res.writeHead(200, headers)
    res.end(readFileSync(file))
  } catch (error) {
    console.error(error)
    res.writeHead(500).end('local server error')
  }
}).listen(PORT, () => {
  console.log(`TLC review page at http://localhost:${PORT}  (data in ${DATA}, setup code "${env.SETUP_CODE}")`)
})
