import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'fs'
import { connect } from 'net'
import { join } from 'path'
import { tmpdir } from 'os'
import { HANDLE_FILE, type CliHandle } from '../shared/cli/protocol'
import { socketPathFor, startControl, type Answer } from './control'
import { ask, readHandle } from '../cli'

/**
 * The `cutalong` command reaching the running app (main/control.ts) over a
 * real socket in a folder of the test's own, through the command's own client
 * (src/cli): only with the app's token, progress before the answer, and
 * nothing left behind once the app stops.
 */

const unix = process.platform !== 'win32'
const stops: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})

async function app(answer: Answer): Promise<{ dir: string; handle: CliHandle }> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'cutalong-control-'))
  const control = await startControl({ dir, version: '9.9.9', answer })
  stops.push(async () => {
    await control.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  return { dir, handle: control.handle }
}

/** Sends one raw line and gathers every line back until the app ends the connection. */
const raw = (socket: string, line: string): Promise<string[]> =>
  new Promise((resolve, reject) => {
    const sock = connect(socket)
    let got = ''
    sock.setEncoding('utf8')
    sock.on('connect', () => sock.write(line))
    sock.on('data', (d: string) => (got += d))
    sock.on('error', reject)
    sock.on('close', () => resolve(got.split('\n').filter(Boolean)))
  })

describe('the command’s way into the app', () => {
  it('answers the command with its progress first, and leaves cli.json for this person only', async () => {
    const { dir, handle } = await app(async (req, progress) => {
      progress('Reading the edit', null)
      return { ok: true, text: `${req.verb} ${String(req.args.chat)}`, data: { n: 2 } }
    })
    const said: string[] = []
    const result = await ask(handle, 'show', { chat: 'Laptop' }, (s) => said.push(s))
    expect(said).toEqual(['Reading the edit'])
    expect(result).toMatchObject({ kind: 'result', ok: true, text: 'show Laptop', data: { n: 2 } })
    expect(readHandle([dir])).toMatchObject({ socket: handle.socket, pid: process.pid, version: '9.9.9', protocol: 1 })
    if (unix) expect((await fs.stat(join(dir, HANDLE_FILE))).mode & 0o777).toBe(0o600)
  })

  it('turns away a request without the token, or from another version of the command', async () => {
    let asked = 0
    const { handle } = await app(async () => {
      asked++
      return { ok: true, text: '' }
    })
    const wrong = await ask({ ...handle, token: 'not-it' }, 'status', {}, () => undefined)
    expect(wrong).toMatchObject({ ok: false, code: 3 })
    const old = await raw(handle.socket, `${JSON.stringify({ id: 'x', token: handle.token, protocol: 0, verb: 'status', args: {} })}\n`)
    expect(JSON.parse(old[0])).toMatchObject({ ok: false, message: expect.stringMatching(/another version/) })
    const junk = await raw(handle.socket, 'not json\n')
    expect(JSON.parse(junk[0])).toMatchObject({ ok: false, code: 2 })
    expect(asked).toBe(0)
  })

  it('says why when a verb fails, and takes its socket and cli.json away when it stops', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'cutalong-control-'))
    // A socket left by an app that crashed is taken over.
    if (unix) await fs.writeFile(socketPathFor(dir), '')
    const control = await startControl({
      dir,
      version: '1',
      answer: async () => {
        throw new Error('The edit could not be read.')
      }
    })
    const r = await ask(control.handle, 'show', {}, () => undefined)
    expect(r).toMatchObject({ ok: false, message: 'The edit could not be read.' })
    await control.close()
    expect(readHandle([dir])).toBeNull()
    if (unix) await expect(fs.access(control.handle.socket)).rejects.toThrow()
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('keeps the socket where a Unix socket fits, and names a pipe on Windows', () => {
    expect(socketPathFor('/Users/me/Library/Application Support/Cutalong', 'darwin')).toBe('/Users/me/Library/Application Support/Cutalong/cli.sock')
    expect(socketPathFor(`/Users/${'x'.repeat(120)}`, 'darwin', '/var/folders/ab/T')).toMatch(/^\/var\/folders\/ab\/T\/cutalong-[0-9a-f]{16}\.sock$/)
    expect(socketPathFor('C:\\Users\\me\\AppData\\Roaming\\Cutalong', 'win32')).toMatch(/^\\\\\.\\pipe\\cutalong-[0-9a-f]{16}$/)
  })
})
