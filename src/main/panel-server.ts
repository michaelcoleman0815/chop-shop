import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { randomBytes, timingSafeEqual } from 'crypto'
import { promises as fs } from 'fs'
import { join } from 'path'
import { PANEL_PORTS, PANEL_TOKEN, type PanelAnswer, type PanelCall } from '../shared/premiere/panel'

/**
 * Where the Cutalong panel in Premiere reaches the running app. Premiere lets
 * a panel talk only to addresses its manifest names, so this is one of three
 * fixed ports on this computer alone, and it answers only a call that carries
 * the token the app put in the panel when it was installed (main/panel-install).
 * The one thing it takes is the panel's own call (shared/premiere/panel).
 */

/** The most a call may be: what the panel sends is a few hundred characters. */
const MAX_BODY = 256 * 1024

export interface PanelServer {
  port: number
  close: () => Promise<void>
}

/** The panel's token, made once and kept where only this person can read it. */
export async function panelToken(dir: string): Promise<string> {
  const path = join(dir, 'panel-token')
  const kept = await fs.readFile(path, 'utf8').catch(() => '')
  if (/^[0-9a-f]{48}$/.test(kept.trim())) return kept.trim()
  const token = randomBytes(24).toString('hex')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path, token, { mode: 0o600 })
  return token
}

export async function startPanelServer(deps: {
  token: string
  call: (req: PanelCall) => Promise<PanelAnswer>
  ports?: readonly number[]
}): Promise<PanelServer> {
  const server = createServer((req, res) => void serve(req, res, deps))
  // A page in a browser keeps no line open here, and a call that never ends is let go.
  server.requestTimeout = 15_000
  for (const port of deps.ports ?? PANEL_PORTS) {
    if (await listens(server, port)) {
      const at = server.address()
      return {
        port: typeof at === 'object' && at ? at.port : port,
        close: () =>
          new Promise((resolve) => {
            server.close(() => resolve())
            server.closeAllConnections()
          })
      }
    }
  }
  throw new Error(`Ports ${(deps.ports ?? PANEL_PORTS).join(', ')} are all taken by other programs.`)
}

const listens = (server: Server, port: number): Promise<boolean> =>
  new Promise((resolve, reject) => {
    const failed = (err: NodeJS.ErrnoException): void => {
      server.off('listening', up)
      if (err.code === 'EADDRINUSE' || err.code === 'EACCES') resolve(false)
      else reject(err)
    }
    const up = (): void => {
      server.off('error', failed)
      resolve(true)
    }
    server.once('error', failed)
    server.once('listening', up)
    // This computer only: nothing on the network can reach it.
    server.listen(port, '127.0.0.1')
  })

const same = (given: unknown, token: string): boolean => {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function serve(
  req: IncomingMessage,
  res: ServerResponse,
  deps: { token: string; call: (req: PanelCall) => Promise<PanelAnswer> }
): Promise<void> {
  const answer = (status: number, body: unknown): void => {
    if (res.writableEnded) return
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  try {
    // A web page can send here, whoever wrote it: one always says where it is from, and none is let in. Nor is one that
    // had its own name pointed at this computer, which the host it asks for gives away.
    if (/^https?:/i.test(req.headers.origin ?? '')) return answer(403, { message: 'Not for web pages.' })
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host ?? '')) return answer(403, { message: 'Not for web pages.' })
    if (!same(req.headers[PANEL_TOKEN], deps.token)) return answer(401, { message: 'This panel belongs to another copy of Cutalong.' })
    if (req.method !== 'POST' || req.url !== '/panel') return answer(404, { message: 'Nothing here.' })
    const body = await bodyOf(req)
    if (body === null) return answer(413, { message: 'Too long.' })
    let call: unknown
    try {
      call = JSON.parse(body)
    } catch {
      return answer(400, { message: 'Not a call.' })
    }
    const read = readCall(call)
    if (!read) return answer(400, { message: 'Not a call.' })
    answer(200, await deps.call(read))
  } catch (err) {
    console.error('[premiere] a call from the panel failed:', err)
    answer(500, { message: 'That failed in Cutalong.' })
  }
}

const bodyOf = (req: IncomingMessage): Promise<string | null> =>
  new Promise((resolve, reject) => {
    const parts: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        resolve(null)
        req.destroy()
      } else parts.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')))
    req.on('error', reject)
  })

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isText = (v: unknown, most = 4000): v is string => typeof v === 'string' && v.length <= most
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** A call with only what one may hold, or null for something that is not one. */
export function readCall(v: unknown): PanelCall | null {
  if (!isObject(v) || !isNumber(v.protocol) || !isText(v.session, 100) || !isNumber(v.rev) || !isNumber(v.batch)) return null
  const s = v.sequence
  const sequence =
    isObject(s) && isText(s.guid, 200) && isText(s.name, 1000) ? { guid: s.guid, name: s.name, seconds: isNumber(s.seconds) ? s.seconds : 0 } : null
  const events: PanelCall['events'] = []
  for (const e of Array.isArray(v.events) ? v.events.slice(0, 50) : []) {
    if (!isObject(e)) return null
    if (e.type === 'ask' && isText(e.text)) {
      const p = e.picked
      const picked = isObject(p) && isNumber(p.clips) && isNumber(p.from) && isNumber(p.to) ? { clips: p.clips, from: p.from, to: p.to } : null
      events.push({ type: 'ask', text: e.text, picked })
    } else if ((e.type === 'line' || e.type === 'flip') && isText(e.id, 100)) events.push({ type: e.type, id: e.id })
    else if (e.type === 'make' || e.type === 'again' || e.type === 'reset') events.push({ type: e.type })
    else if (e.type === 'agree' && isText(e.quality, 20) && isNumber(e.most)) events.push({ type: 'agree', quality: e.quality, most: e.most })
    else return null
  }
  const done: PanelCall['done'] = []
  for (const d of Array.isArray(v.done) ? v.done.slice(0, 50) : []) {
    if (!isObject(d) || !isText(d.id, 100)) return null
    done.push({
      id: d.id,
      ok: d.ok === true,
      ...(isText(d.message) ? { message: d.message } : {}),
      ...(isText(d.guid, 200) ? { guid: d.guid } : {}),
      ...(Array.isArray(d.names) ? { names: d.names.filter((n): n is string => isText(n, 1000)).slice(0, 5000) } : {})
    })
  }
  return { protocol: v.protocol, session: v.session, sequence, batch: v.batch, events, done, rev: v.rev }
}
