import { createServer, type Socket } from 'net'
import { promises as fs } from 'fs'
import { dirname, join, posix } from 'path'
import { tmpdir } from 'os'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto'
import {
  EXIT,
  HANDLE_FILE,
  MAX_LINE,
  PROTOCOL,
  type CliAnswer,
  type CliHandle,
  type CliMessage,
  type CliRequest,
  type ExitCode
} from '../shared/cli/protocol'

/**
 * Where Claude Code's `cutalong` command reaches the running app
 * (shared/cli/protocol): a Unix socket beside the app's own files on a Mac, a
 * named pipe on Windows, each answering only with the token the app leaves in
 * `cli.json`, which only this person can read. One request a connection; the
 * verbs themselves are main/cli-verbs.
 */

export type Answer = (req: CliRequest, progress: (stage: string, percent: number | null) => void) => Promise<CliAnswer>

export interface ControlDeps {
  /** The app's own folder (userData), where `cli.json` is left. */
  dir: string
  version: string
  answer: Answer
  platform?: NodeJS.Platform
}

/**
 * The socket's path: in the app's folder while that fits a Unix socket's 104 bytes, else in this person's own
 * temporary folder (macOS gives each person one of their own, not /tmp, which anyone can write in); a named pipe on
 * Windows.
 */
export function socketPathFor(dir: string, platform: NodeJS.Platform = process.platform, temp = tmpdir()): string {
  const hash = createHash('sha256').update(dir).digest('hex').slice(0, 16)
  if (platform === 'win32') return `\\\\.\\pipe\\cutalong-${hash}`
  // A Unix socket's path, with a Unix computer's slashes whatever runs this (the tests run on Windows too).
  const inDir = posix.join(dir, 'cli.sock')
  if (Buffer.byteLength(inDir) < 100) return inDir
  return posix.join(temp, `cutalong-${hash}.sock`)
}

/** Starts listening and leaves `cli.json` for the command. `close` stops it and takes both away. */
export async function startControl(deps: ControlDeps): Promise<{ handle: CliHandle; close: () => Promise<void> }> {
  const platform = deps.platform ?? process.platform
  const socket = socketPathFor(deps.dir, platform)
  if (platform !== 'win32') {
    await fs.mkdir(dirname(socket), { recursive: true })
    // Only the app holding the single-instance lock gets here, so a socket left by one that crashed is safe to take away.
    await fs.rm(socket, { force: true })
  }
  const token = randomBytes(24).toString('hex')
  const server = createServer((conn) => serve(conn, token, deps.answer))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socket, () => {
      server.off('error', reject)
      resolve()
    })
  })
  if (platform !== 'win32') await fs.chmod(socket, 0o600).catch(() => undefined)
  const handle: CliHandle = { socket, token, pid: process.pid, version: deps.version, protocol: PROTOCOL }
  await writeHandle(deps.dir, handle)
  return {
    handle,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      if (platform !== 'win32') await fs.rm(socket, { force: true }).catch(() => undefined)
      await removeHandle(deps.dir, handle.pid)
    }
  }
}

/** `cli.json`, written whole beside itself and renamed over, readable by this person only. */
async function writeHandle(dir: string, handle: CliHandle): Promise<void> {
  const path = join(dir, HANDLE_FILE)
  const partial = `${path}.${randomUUID()}.saving`
  try {
    await fs.writeFile(partial, JSON.stringify(handle), { mode: 0o600, flag: 'wx' })
    await fs.rename(partial, path)
  } catch (err) {
    await fs.rm(partial, { force: true }).catch(() => undefined)
    throw err
  }
}

/** Takes `cli.json` away, when it is still this app's: another may have started since. */
async function removeHandle(dir: string, pid: number): Promise<void> {
  const path = join(dir, HANDLE_FILE)
  try {
    const now = JSON.parse(await fs.readFile(path, 'utf8')) as Partial<CliHandle>
    if (now.pid === pid) await fs.rm(path, { force: true })
  } catch {
    // Gone already, or not readable: nothing to take away.
  }
}

const sameToken = (given: unknown, token: string): boolean => {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** One connection: one request line in, progress lines and one answer out. */
function serve(conn: Socket, token: string, answer: Answer): void {
  let buffered = ''
  let asked = false
  const send = (m: CliMessage): void => {
    if (!conn.destroyed) conn.write(`${JSON.stringify(m)}\n`)
  }
  const fail = (id: string, message: string, code: ExitCode = EXIT.refused): void => {
    send({ id, kind: 'result', ok: false, message, code })
    conn.end()
  }
  conn.setEncoding('utf8')
  conn.on('error', () => undefined)
  conn.on('data', (chunk: string) => {
    if (asked) return
    buffered += chunk
    if (buffered.length > MAX_LINE) {
      asked = true
      fail('', 'That was too much to send in one go.', EXIT.usage)
      conn.destroy()
      return
    }
    const nl = buffered.indexOf('\n')
    if (nl < 0) return
    asked = true
    let req: CliRequest
    try {
      req = JSON.parse(buffered.slice(0, nl)) as CliRequest
    } catch {
      fail('', 'The request could not be read.', EXIT.usage)
      return
    }
    const id = typeof req?.id === 'string' ? req.id : ''
    if (!sameToken(req?.token, token)) {
      fail(id, 'Cutalong did not recognise this command. Open Cutalong again and retry.', EXIT.unreachable)
      return
    }
    if (req.protocol !== PROTOCOL) {
      fail(id, 'This cutalong command is from another version of Cutalong. Restart Cutalong so the two match, then try again.', EXIT.unreachable)
      return
    }
    const progress = (stage: string, percent: number | null): void => send({ id, kind: 'progress', stage, percent })
    void answer({ ...req, args: req.args && typeof req.args === 'object' ? req.args : {} }, progress)
      .then((a) => {
        if (a.ok) send({ id, kind: 'result', ok: true, text: a.text, ...(a.data !== undefined ? { data: a.data } : {}), ...(a.files ? { files: a.files } : {}) })
        else send({ id, kind: 'result', ok: false, message: a.message, code: a.code ?? EXIT.refused })
      })
      .catch((err: unknown) => send({ id, kind: 'result', ok: false, message: err instanceof Error ? err.message : String(err), code: EXIT.refused }))
      .finally(() => conn.end())
  })
}
