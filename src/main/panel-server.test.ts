import { afterEach, describe, expect, it } from 'vitest'
import { request } from 'http'
import { createServer } from 'net'
import { mkdtempSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { PANEL_PROTOCOL, PANEL_TOKEN, type PanelCall } from '../shared/premiere/panel'
import { panelToken, readCall, startPanelServer, type PanelServer } from './panel-server'

/** Who the app answers on the port Premiere's panel calls, and what it takes from it. */

const call: PanelCall = { protocol: PANEL_PROTOCOL, session: 's', sequence: { guid: 'g', name: 'Interview', seconds: 12 }, batch: 1, events: [{ type: 'ask', text: '/takes', picked: null }], done: [], rev: 0 }

const closing: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const c of closing.splice(0)) await c()
})

async function up(): Promise<{ server: PanelServer; got: PanelCall[] }> {
  const got: PanelCall[] = []
  const server = await startPanelServer({
    token: 'right',
    ports: [0],
    call: async (req) => {
      got.push(req)
      return { view: null, rev: 1, jobs: [], wait: 1000 }
    }
  })
  closing.push(server.close)
  return { server, got }
}

const send = (port: number, headers: Record<string, string>, body: string = JSON.stringify(call), method = 'POST', path = '/panel'): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
      let text = ''
      res.on('data', (c) => (text += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
    })
    r.on('error', reject)
    r.end(body)
  })

describe('the panel’s way in', () => {
  it('answers the panel it was installed with', async () => {
    const { server, got } = await up()
    const r = await send(server.port, { [PANEL_TOKEN]: 'right' })
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body)).toEqual({ view: null, rev: 1, jobs: [], wait: 1000 })
    expect(got).toEqual([call])
  })

  it('turns away a wrong token, a web page, and a name pointed at this computer', async () => {
    const { server, got } = await up()
    expect((await send(server.port, {})).status).toBe(401)
    expect((await send(server.port, { [PANEL_TOKEN]: 'wrong' })).status).toBe(401)
    expect((await send(server.port, { [PANEL_TOKEN]: 'right', origin: 'https://example.com' })).status).toBe(403)
    expect((await send(server.port, { [PANEL_TOKEN]: 'right', host: 'evil.example:80' })).status).toBe(403)
    expect((await send(server.port, { [PANEL_TOKEN]: 'right' }, '', 'GET')).status).toBe(404)
    expect((await send(server.port, { [PANEL_TOKEN]: 'right' }, 'not json')).status).toBe(400)
    expect(got).toHaveLength(0)
  })

  it('takes the next port when another program has the first', async () => {
    const other = createServer()
    const taken = await new Promise<number>((resolve) => other.listen(0, '127.0.0.1', () => resolve((other.address() as { port: number }).port)))
    closing.push(() => new Promise<void>((r) => void other.close(() => r())))
    const server = await startPanelServer({ token: 't', ports: [taken, 0], call: async () => ({ view: null, rev: 0, jobs: [], wait: 1 }) })
    closing.push(server.close)
    expect(server.port).not.toBe(taken)
    await expect(startPanelServer({ token: 't', ports: [taken], call: async () => ({ view: null, rev: 0, jobs: [], wait: 1 }) })).rejects.toThrow('taken by other programs')
  })

  it('reads only what a call may hold', () => {
    expect(readCall({ ...call, extra: 1, sequence: { ...call.sequence, path: '/etc' } })).toEqual(call)
    expect(readCall({ ...call, events: [{ type: 'shell', text: 'rm' }] })).toBeNull()
    expect(readCall({ ...call, session: 4 })).toBeNull()
    expect(readCall('hello')).toBeNull()
  })

  it('makes its token once, for this person only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'panel-token-'))
    closing.push(() => rmSync(dir, { recursive: true, force: true }))
    const token = await panelToken(dir)
    expect(token).toMatch(/^[0-9a-f]{48}$/)
    expect(await panelToken(dir)).toBe(token)
    if (process.platform !== 'win32') expect(statSync(join(dir, 'panel-token')).mode & 0o777).toBe(0o600)
  })
})
