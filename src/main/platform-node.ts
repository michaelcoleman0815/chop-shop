import { spawn } from 'child_process'
import { createWriteStream, promises as fs } from 'fs'
import { availableParallelism, tmpdir } from 'os'
import { join } from 'path'
import type { Platform, PlatformSecrets, PlatformSettings, RunOptions, RunResult, ToolName } from './platform'

/**
 * The platform on a computer: tools run as programs, files through Node.
 * The Electron main process installs it with its own folders, keychain and
 * network (index.ts); the tests install it with temporary folders. Nothing
 * here imports Electron.
 */

const STDERR_KEPT = 64 * 1024

export interface NodePlatformOptions {
  tools: Record<ToolName, () => string>
  userData: () => string
  temp?: () => string
  exports: () => string
  projects: () => string
  fonts: () => string | null
  /** Settings as the app stores them; a JSON file in userData when absent. */
  settings?: PlatformSettings
  /** The keychain; kept in memory when absent, as the tests do. */
  secrets?: PlatformSecrets
  fetch?: typeof fetch
}

/** Runs a program, streaming what it writes. Rejects only when it cannot start or is stopped. */
export function runProgram(bin: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, opts.signal ? { signal: opts.signal } : {})
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d: Buffer) => {
      if (opts.onBytes) {
        opts.onBytes(d)
        return
      }
      const text = d.toString()
      stdout += text
      opts.onStdout?.(text)
    })
    child.stderr.on('data', (d: Buffer) => {
      const text = d.toString()
      stderr = (stderr + text).slice(-STDERR_KEPT)
      opts.onStderr?.(text)
    })
    child.on('error', reject)
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
  })
}

/** A large download that keeps breaking off is picked up where it stopped, this many tries in all. */
export const DOWNLOAD_TRIES = 8
/** No bytes for this long and the try is given up, to pick up on a fresh connection. */
const STALL_MS = 45_000

export interface DownloadOptions {
  tries?: number
  /** How long to wait before the nth try after the first: a second, then twice as long each time, up to 15 s. */
  waitMs?: (n: number) => number
  stallMs?: number
}

/** A refusal asking again will not change (a 404, a 403): said at once, not tried again. */
class Refused extends Error {}

/** A try that stopped short, with how much of the file is beside it so far. */
class Short extends Error {
  constructor(
    readonly have: number,
    readonly total: number
  ) {
    super(`Model download incomplete: ${mb(have)} of ${mb(total)} MB.`)
  }
}

const mb = (bytes: number): number => Math.round(bytes / 1e6)

/**
 * Fetches a large file beside dest as dest.part, then renames it into place.
 * A connection that breaks off or goes quiet is picked up where it stopped
 * with a Range request, a few seconds later, up to DOWNLOAD_TRIES tries; a
 * partial file from an earlier run is picked up the same way. A server that
 * ignores the range sends the whole file, which replaces it.
 */
export async function downloadFile(
  fetcher: typeof fetch,
  url: string,
  dest: string,
  onProgress: (percent: number) => void,
  opts: DownloadOptions = {}
): Promise<void> {
  const tries = opts.tries ?? DOWNLOAD_TRIES
  const waitMs = opts.waitMs ?? ((n: number) => Math.min(15_000, 1000 * 2 ** (n - 1)))
  let last: unknown = null
  for (let n = 0; n < tries; n++) {
    if (n > 0) await new Promise((r) => setTimeout(r, waitMs(n)))
    try {
      await downloadOnce(fetcher, url, dest, onProgress, opts.stallMs ?? STALL_MS)
      return
    } catch (err) {
      if (err instanceof Refused) throw err
      last = err
    }
  }
  // The partial stays beside it, so the next run picks up from there.
  if (last instanceof Short) {
    throw new Error(
      `The model download kept breaking off: ${mb(last.have)} of ${mb(last.total)} MB came in ${tries} tries. Try again and I'll pick up from there.`
    )
  }
  throw last instanceof Error ? last : new Error(String(last))
}

/** One try: from where the partial file stops to the end, or until the connection breaks off or goes quiet. */
async function downloadOnce(
  fetcher: typeof fetch,
  url: string,
  dest: string,
  onProgress: (percent: number) => void,
  stallMs: number
): Promise<void> {
  const tmp = `${dest}.part`
  let have = (await fs.stat(tmp).catch(() => null))?.size ?? 0
  let total = 0
  const quiet = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  // Gone quiet: the connection is dropped, and the next try picks up on a fresh one.
  const listen = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => quiet.abort(new Error('The model download went quiet.')), stallMs)
  }
  listen()
  try {
    const response = await fetcher(url, {
      signal: quiet.signal,
      ...(have > 0 ? { headers: { Range: `bytes=${have}-` } } : {})
    })
    if (response.status === 416 && have > 0) {
      // The partial is as long as the file or longer, so it is not part of this one: started over on the next try.
      await fs.rm(tmp, { force: true })
      throw new Error('Model download restarted.')
    }
    if (!response.ok || !response.body) {
      const err = `Model download failed: HTTP ${response.status}`
      throw response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429
        ? new Refused(err)
        : new Error(err)
    }

    // A server that ignores the range header sends 200 and the whole file, so the
    // partial has to be discarded rather than appended to.
    const resuming = response.status === 206
    if (!resuming) have = 0
    const whole = /\/(\d+)\s*$/.exec(response.headers.get('content-range') ?? '')
    total = whole ? Number(whole[1]) : have + Number(response.headers.get('content-length') ?? 0)
    let received = have

    const out = createWriteStream(tmp, resuming ? { flags: 'a' } : { flags: 'w' })
    const closed = new Promise<void>((resolve, reject) => {
      out.on('close', () => resolve())
      out.on('error', reject)
    })
    try {
      const reader = response.body.getReader()
      for (;;) {
        listen()
        const { done, value } = await reader.read()
        if (done) break
        received += value.byteLength
        if (!out.write(Buffer.from(value))) {
          await new Promise<void>((resolve, reject) => {
            out.once('drain', () => resolve())
            out.once('error', reject)
          })
        }
        if (total > 0) onProgress(Math.min(99, Math.round((received / total) * 100)))
      }
    } finally {
      // What came is on disk before this try ends, however it ends, for the next to pick up from.
      out.end()
      await closed
    }

    const finalSize = (await fs.stat(tmp)).size
    if (total > 0 && finalSize < total) throw new Short(finalSize, total)
  } catch (err) {
    // A connection dropped or gone quiet is a try that stopped short, with what came so far kept.
    if (err instanceof Refused || err instanceof Short || total === 0) throw err
    throw new Short((await fs.stat(tmp).catch(() => null))?.size ?? 0, total)
  } finally {
    clearTimeout(timer)
  }

  await fs.rename(tmp, dest)
}

function memorySecrets(): PlatformSecrets {
  const kept = new Map<string, string>()
  return {
    get: async (name) => kept.get(name) ?? null,
    set: async (name, value) => void kept.set(name, value),
    remove: async (name) => void kept.delete(name),
    has: async (name) => kept.has(name)
  }
}

export function nodePlatform(o: NodePlatformOptions): Platform {
  const temp = o.temp ?? tmpdir
  const settingsFile = (): string => join(o.userData(), 'settings.json')
  const net: typeof fetch = o.fetch ?? ((input, init) => fetch(input, init))
  return {
    kind: 'computer',
    os: process.platform,
    processors: availableParallelism(),
    tool: (name) => o.tools[name](),
    run: runProgram,
    files: {
      readText: (path) => fs.readFile(path, 'utf8'),
      readBytes: (path) => fs.readFile(path),
      writeText: (path, text) => fs.writeFile(path, text),
      mkdir: async (path) => void (await fs.mkdir(path, { recursive: true })),
      remove: (path) => fs.rm(path, { recursive: true, force: true }),
      stat: async (path) => {
        const s = await fs.stat(path).catch(() => null)
        return s ? { size: s.size, mtimeMs: s.mtimeMs, directory: s.isDirectory() } : null
      },
      rename: (from, to) => fs.rename(from, to),
      copy: (from, to) => fs.copyFile(from, to),
      link: (from, to) => fs.link(from, to),
      list: async (dir) => {
        const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
        return entries.map((e) => ({ name: e.name, directory: e.isDirectory(), file: e.isFile() }))
      },
      tempDir: async (prefix) => {
        await fs.mkdir(temp(), { recursive: true })
        return fs.mkdtemp(join(temp(), prefix))
      },
      claim: async (path) => {
        try {
          await (await fs.open(path, 'wx')).close()
          return true
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false
          throw err
        }
      }
    },
    paths: { userData: o.userData, temp, exports: o.exports, projects: o.projects, fonts: o.fonts },
    settings: o.settings ?? {
      read: async () => JSON.parse(await fs.readFile(settingsFile(), 'utf8')) as unknown,
      write: async (value) => fs.writeFile(settingsFile(), JSON.stringify(value, null, 2))
    },
    secrets: o.secrets ?? memorySecrets(),
    fetch: net,
    download: (url, dest, onProgress) => downloadFile(net, url, dest, onProgress)
  }
}
