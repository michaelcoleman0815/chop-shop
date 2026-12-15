import { connect } from 'net'
import { spawn } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join, resolve } from 'path'
import { randomUUID } from 'crypto'
import { EXIT, HANDLE_FILE, PROTOCOL, type CliHandle, type CliMessage, type ExitCode } from '../shared/cli/protocol'

/**
 * `cutalong`, the command Claude Code runs (its skill: shared/cli/skill). It
 * does nothing itself: it finds the running Cutalong through the `cli.json`
 * the app leaves in its folder, starts the app when it is closed, asks it one
 * thing over its socket (main/control.ts), prints the progress to stderr and
 * the answer to stdout, and writes any stills to a folder Claude can open.
 * Run by the app's own program as Node (the skill's shim), so nobody needs Node.
 */

const USAGE = `cutalong <verb> [...]

  status                          Cutalong's version, and the chat open in its window
  projects                        the chats
  new <files or folder...> [--name "..."] [--as talking] [--about "..."] [--brand "..."] [--wait <s>]
                                  make a chat and its first cut from footage: the talking is cut from, better sound
                                  goes under it, the rest is material to place; --as talking puts every video in
                                  the cut in the order given; waits 100 s, then hands back a job
  add <chat> <files or folder...> [--as talking|sound|broll|camera] [--wait <s>]
                                  more footage for an edit, as material to place unless --as says: on the end of
                                  the cut, under it as better sound, or as another camera of the same take
  run <chat> [command] [--base <n>] [--wait <s>]
                                  Cutalong's own commands, as a new version: takes, tighten, shorts, captions,
                                  length 10 minutes, music <file or name>, reframe, brand, all... (no command lists them)
  show <chat>                     the edit as Cutalong's editor reads it, with its version
  docs [name...]                  how to write ops: the basics, or ops, graphics and topics by name
  apply <chat> <ops.json|-> --base <n> [--summary "..."] [--dry-run] [--look] [--out <dir>]
                                  make the ops a new version; --summary names it when the ops say nothing
                                  of their own, --look draws stills of graphics and camera moves added
  look <chat> [--at 12.5,1:05,b4,w30] [--out <dir>]
                                  stills of the edit, into --out or a temporary folder
  history <chat>                  the versions
  undo <chat> [--base <n>]        back one version, as a new one
  open <chat>                     show the chat in Cutalong's window
  export <chat> [--preview] [--upload-kit] [--wait <s>]
                                  export as Cutalong's Export does; waits 100 s, then hands back a job
  wait [job] [--wait <s>]         wait on a job: footage being read, or an export (the newest, unless named)
  jobs                            what has been started from here

  --json                          the answer as JSON
A chat is its name as \`projects\` lists it, the start of it, or its file.`

export interface Parsed {
  verb: string
  positional: string[]
  flags: Record<string, string | true>
}

const BOOLEAN = new Set(['json', 'dry-run', 'look', 'help', 'preview', 'upload-kit'])

export function parseArgs(argv: string[]): Parsed {
  const positional: string[] = []
  const flags: Record<string, string | true> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '-' || !a.startsWith('-')) {
      positional.push(a)
      continue
    }
    const body = a.replace(/^--?/, '')
    const eq = body.indexOf('=')
    const name = eq > 0 ? body.slice(0, eq) : body
    if (eq > 0) flags[name] = body.slice(eq + 1)
    else if (BOOLEAN.has(name) || i + 1 >= argv.length || argv[i + 1].startsWith('--')) flags[name] = true
    else flags[name] = argv[++i]
  }
  return { verb: positional.shift() ?? '', positional, flags }
}

/** The flags given with words of their own, by name. */
const given = (p: Parsed, names: string[]): Record<string, string> =>
  Object.fromEntries(names.flatMap((n) => (typeof p.flags[n] === 'string' ? [[n, p.flags[n] as string]] : [])))

/** What the app is asked: the verb's arguments, from the words and flags given. Throws a usage sentence. */
export function argsFor(p: Parsed, read: (file: string) => string): Record<string, unknown> {
  const chat = p.positional[0] ?? ''
  const needChat = (): void => {
    if (!chat) throw new Error(`\`cutalong ${p.verb}\` needs a chat: its name as \`cutalong projects\` lists it.`)
  }
  switch (p.verb) {
    case 'status':
    case 'projects':
    case 'jobs':
      return {}
    case 'wait':
      return { job: p.positional[0] ?? '', ...(typeof p.flags.wait === 'string' ? { wait: p.flags.wait } : {}) }
    case 'new':
      if (p.positional.length === 0) throw new Error('`cutalong new` needs footage: video files, or a folder of them.')
      return { files: p.positional.map((f) => resolve(f)), ...given(p, ['name', 'as', 'about', 'brand', 'wait']) }
    case 'add':
      needChat()
      if (p.positional.length < 2) throw new Error('`cutalong add` needs a chat, then the files to add.')
      return { chat, files: p.positional.slice(1).map((f) => resolve(f)), ...given(p, ['as', 'wait']) }
    case 'run': {
      needChat()
      const rest = p.positional.slice(2).join(' ')
      // A track named as a file is the file here; any other words are for the app to read.
      const file = rest && (/[\\/]/.test(rest) || existsSync(resolve(rest))) ? resolve(rest) : rest
      return { chat, command: p.positional[1] ?? '', rest: file, ...given(p, ['base', 'wait']) }
    }
    case 'export':
      needChat()
      return {
        chat,
        ...(p.flags.preview === true ? { preview: true } : {}),
        ...(p.flags['upload-kit'] === true ? { uploadKit: true } : {}),
        ...(typeof p.flags.wait === 'string' ? { wait: p.flags.wait } : {})
      }
    case 'docs':
      return { topic: p.positional.join(' ') }
    case 'show':
    case 'history':
    case 'open':
      needChat()
      return { chat }
    case 'undo':
      needChat()
      return { chat, ...(typeof p.flags.base === 'string' ? { base: p.flags.base } : {}) }
    case 'look':
      needChat()
      return { chat, ...(typeof p.flags.at === 'string' ? { at: p.flags.at } : {}) }
    case 'apply': {
      needChat()
      const from = p.positional[1]
      if (!from) throw new Error('`cutalong apply` needs the ops: a JSON file, or - to read them from stdin.')
      let ops: unknown
      const raw = read(from)
      try {
        ops = JSON.parse(raw)
      } catch (err) {
        throw new Error(`${from === '-' ? 'What came in on stdin' : from} isn’t JSON: ${err instanceof Error ? err.message : String(err)}`)
      }
      return {
        chat,
        ops,
        ...(typeof p.flags.base === 'string' ? { base: p.flags.base } : {}),
        ...(typeof p.flags.summary === 'string' ? { summary: p.flags.summary } : {}),
        ...(p.flags['dry-run'] === true ? { dryRun: true } : {}),
        ...(p.flags.look === true ? { look: true } : {})
      }
    }
    default:
      throw new Error(p.verb ? `There is no “${p.verb}”.\n\n${USAGE}` : USAGE)
  }
}

/** Where the app keeps its folder: the one the skill's shim names first, then where each Cutalong would. */
export function homeDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, home = homedir()): string[] {
  const base =
    platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : platform === 'win32'
        ? (env.APPDATA ?? join(home, 'AppData', 'Roaming'))
        : (env.XDG_CONFIG_HOME ?? join(home, '.config'))
  const dirs = [env.CUTALONG_HOME, ...['Cutalong', 'Chop Shop', 'chop-shop'].map((n) => join(base, n))].filter(
    (d): d is string => !!d
  )
  return [...new Set(dirs)]
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The running app's handle, from the first folder that has a live one; never the one named stale, which just failed. */
export function readHandle(dirs: string[], stale?: string): CliHandle | null {
  for (const dir of dirs) {
    const path = join(dir, HANDLE_FILE)
    if (!existsSync(path)) continue
    try {
      const h = JSON.parse(readFileSync(path, 'utf8')) as CliHandle
      if (typeof h.socket === 'string' && typeof h.token === 'string' && h.token !== stale && alive(h.pid)) return h
    } catch {
      // Being written, or not ours: try the next.
    }
  }
  return null
}

/**
 * Starts Cutalong where Claude Code's shell can't take it down with it: through Launch Services on a Mac, `start`
 * on Windows. The app's program runs this command as Node, so that setting is taken out first, or the app would
 * start as Node too.
 */
export function launchApp(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): boolean {
  const app = env.CUTALONG_APP
  if (!app) return false
  const clean = { ...env }
  delete clean.ELECTRON_RUN_AS_NODE
  // On Windows the program itself, detached: `start` would read the forward slashes Git Bash's shim uses as switches.
  const [cmd, args] = platform === 'darwin' ? ['open', ['-g', '-a', app, '--args', '--from-cli']] : [app, ['--from-cli']]
  try {
    // Not windowsHide: on Windows that would start the app's own window hidden.
    const child = spawn(cmd as string, args as string[], { env: clean, detached: true, stdio: 'ignore' })
    child.on('error', () => undefined)
    child.unref()
    return true
  } catch {
    return false
  }
}

const SANDBOXED =
  'Claude Code’s sandbox kept this command from reaching Cutalong. Allow it to run outside the sandbox (or allow local sockets), then try again.'

class Unreachable extends Error {}

/** Asks the app one thing, passing its progress on as it comes. */
export function ask(
  handle: CliHandle,
  verb: string,
  args: Record<string, unknown>,
  progress: (stage: string, percent: number | null) => void
): Promise<Extract<CliMessage, { kind: 'result' }>> {
  return new Promise((resolvePromise, reject) => {
    const id = randomUUID()
    const sock = connect(handle.socket)
    let buffered = ''
    let done = false
    sock.setEncoding('utf8')
    sock.on('connect', () => sock.write(`${JSON.stringify({ id, token: handle.token, protocol: PROTOCOL, verb, args })}\n`))
    sock.on('data', (chunk: string) => {
      buffered += chunk
      let nl: number
      while ((nl = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, nl)
        buffered = buffered.slice(nl + 1)
        let m: CliMessage
        try {
          m = JSON.parse(line) as CliMessage
        } catch {
          continue
        }
        if (m.kind === 'progress') progress(m.stage, m.percent)
        else {
          done = true
          resolvePromise(m)
          sock.end()
        }
      }
    })
    sock.on('error', (err: NodeJS.ErrnoException) => {
      if (done) return
      reject(err.code === 'EPERM' || err.code === 'EACCES' ? new Unreachable(SANDBOXED) : err)
    })
    sock.on('close', () => {
      if (!done) reject(new Error('Cutalong closed the connection before it answered. Is it still open?'))
    })
  })
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The running app, started first when it isn't, for up to a minute. */
async function reach(env: NodeJS.ProcessEnv, say: (line: string) => void, stale?: string): Promise<CliHandle> {
  const dirs = homeDirs(env)
  const found = readHandle(dirs, stale)
  if (found) return found
  if (!launchApp(env)) throw new Unreachable('Cutalong isn’t running, and this command doesn’t know where it is. Open Cutalong and try again.')
  say('Opening Cutalong')
  for (let waited = 0; waited < 60_000; waited += 500) {
    await sleep(500)
    const h = readHandle(dirs, stale)
    if (h) return h
  }
  throw new Unreachable('Cutalong didn’t open within a minute. Open it yourself and try again.')
}

async function main(argv: string[], env: NodeJS.ProcessEnv): Promise<ExitCode> {
  const parsed = parseArgs(argv)
  const json = parsed.flags.json === true
  if (!parsed.verb || parsed.verb === 'help' || parsed.flags.help === true) {
    process.stdout.write(`${USAGE}\n`)
    return parsed.verb || parsed.flags.help ? EXIT.done : EXIT.usage
  }
  let args: Record<string, unknown>
  try {
    args = argsFor(parsed, (file) => readFileSync(file === '-' ? 0 : resolve(file), 'utf8'))
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    return EXIT.usage
  }
  const say = (line: string, percent: number | null = null): void =>
    void process.stderr.write(`… ${line}${percent !== null ? ` ${Math.round(percent)}%` : ''}\n`)
  let result: Extract<CliMessage, { kind: 'result' }>
  try {
    const handle = await reach(env, say)
    result = await ask(handle, parsed.verb, args, say).catch(async (err: NodeJS.ErrnoException) => {
      // A socket left by an app that has just quit, with nothing asked of it yet: once more, after starting it again.
      // reach starts the app again, and waits for the handle it leaves, not this one.
      if (err.code !== 'ECONNREFUSED' && err.code !== 'ENOENT') throw err
      return ask(await reach(env, say, handle.token), parsed.verb, args, say)
    })
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    return EXIT.unreachable
  }
  if (!result.ok) {
    if (json) process.stdout.write(`${JSON.stringify({ ok: false, message: result.message })}\n`)
    else process.stderr.write(`${result.message}\n`)
    return result.code
  }
  const written: string[] = []
  if (result.files?.length) {
    const out = typeof parsed.flags.out === 'string' ? resolve(parsed.flags.out) : mkdtempSync(join(tmpdir(), 'cutalong-stills-'))
    mkdirSync(out, { recursive: true })
    for (const f of result.files) {
      const path = join(out, f.name.replace(/[^\w.-]/g, '_'))
      writeFileSync(path, Buffer.from(f.base64, 'base64'))
      written.push(path)
    }
  }
  if (json) process.stdout.write(`${JSON.stringify({ ok: true, text: result.text, data: result.data ?? null, files: written })}\n`)
  else {
    process.stdout.write(`${result.text.replace(/^Still: .*$\n?/gm, '')}\n`)
    if (written.length) process.stdout.write(`\nStills:\n${written.map((p) => `  ${p}`).join('\n')}\n`)
  }
  return EXIT.done
}

// Run as the command (the bundle the shim runs); imported, as by the tests, it only lends its parts.
if (typeof require !== 'undefined' && require.main === module) {
  // The exit code is set, not exited on: a long `show` piped to Claude Code is written out whole first.
  void main(process.argv.slice(2), process.env).then(
    (code) => (process.exitCode = code),
    (err) => {
      process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`)
      process.exitCode = EXIT.unreachable
    }
  )
}
