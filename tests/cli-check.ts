/**
 * The `cutalong` command end to end (scripts/cli-check.mjs): the built app
 * started on folders of the check's own (CUTALONG_TEST_DATA), a short test
 * chat in them, and the command run the way Claude Code's skill runs it, the
 * app's own program as Node on out/cli/cutalong.cjs. Every verb, a change to a
 * chat the window hasn't open and to one it has, and what each left in the file.
 */
import { spawn, spawnSync, type ChildProcess } from 'child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createDoc, currentCut, wordsFromTranscript, type EditDoc } from '../src/shared/edit'
import { installSkill, skillFolder } from '../src/main/agent-skill'

const root = process.cwd()
// eslint-disable-next-line @typescript-eslint/no-require-imports
const electron = require('electron') as string
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ffmpeg = require('ffmpeg-static') as string
const keep = process.argv.includes('--keep')
/**
 * A packaged app to check instead (`--app <path to Cutalong.app>`): the command is then run as the skill runs it,
 * by the app's own program on the script in its Resources, with nothing of this shell's around it (no Node on the
 * path), and the skill is installed into a home folder of the check's own and its command run.
 */
const appAt = process.argv.indexOf('--app')
const packaged = appAt > 0 ? process.argv[appAt + 1] : null
const appExe = packaged ? join(packaged, 'Contents/MacOS/Cutalong') : electron
const cliScript = packaged ? join(packaged, 'Contents/Resources/cli/cutalong.cjs') : join(root, 'out/cli/cutalong.cjs')

const T = mkdtempSync(join(tmpdir(), 'cutalong-cli-check-'))
const userData = join(T, 'userData')
const projects = join(T, 'videos', 'Cutalong', 'Projects')
mkdirSync(userData, { recursive: true })
mkdirSync(projects, { recursive: true })

let failures = 0
const check = (ok: boolean, what: string, detail = ''): void => {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && detail ? `\n     ${detail.split('\n').join('\n     ')}` : ''}`)
}

// A 9 s test picture with a tone, and a transcript laid on it by hand.
const clip = join(T, 'talk.mp4')
spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '9', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip], { stdio: 'inherit' })
const said = (text: string, from: number): { text: string; startSec: number; endSec: number }[] =>
  text.split(' ').map((w, i) => ({ text: w, startSec: from + i * 0.4, endSec: from + i * 0.4 + 0.3 }))
const doc = createDoc({
  id: 'cli-check',
  title: 'CLI check',
  source: { id: 's1', path: clip, durationSec: 9, width: 1280, height: 720, fps: 30 },
  words: wordsFromTranscript([...said('This laptop is fast.', 0.5), ...said('Um, so, anyway.', 3), ...said('Buy it today.', 6)], 's1')
})
const now = new Date().toISOString()
const chatPath = join(projects, 'CLI check.cutalong')
const summary = { id: 'cli-check-chat', name: 'CLI check', mode: 'cut', path: chatPath, createdAt: now, openedAt: now, primaryMedia: clip, mediaBytes: null }
writeFileSync(chatPath, JSON.stringify({ ...summary, media: [clip], clips: [], chat: [], edit: doc }, null, 2))
writeFileSync(join(userData, 'projects.json'), JSON.stringify([summary], null, 2))
// Exports go to a folder of the check's own, never the person's Movies.
const exports = join(T, 'exports')
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ outputDir: exports }, null, 2))
const onDisk = (): { edit: { versions: { n: number }[] }; chat: { text: string }[] } => JSON.parse(readFileSync(chatPath, 'utf8'))

const cli = (args: string[], input?: string): { code: number; out: string; err: string } => {
  const r = spawnSync(appExe, [cliScript, ...args], {
    env: packaged
      ? { HOME: T, PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1', CUTALONG_HOME: userData }
      : { ...process.env, ELECTRON_RUN_AS_NODE: '1', CUTALONG_HOME: userData, CUTALONG_APP: '' },
    input,
    encoding: 'utf8',
    timeout: 120_000
  })
  return { code: r.status ?? -1, out: r.stdout ?? '', err: r.stderr ?? '' }
}

async function main(): Promise<void> {
  if (!existsSync(cliScript)) throw new Error('Build first: npx electron-vite build && node scripts/build-cli.mjs')
  // With nothing running, the command says so (it isn't told where the app is, so it can't start it).
  const before = cli(['status'])
  check(before.code === 3 && /isn’t running/.test(before.err), 'with Cutalong closed, it says it isn’t running', before.err)

  const appLog = join(T, 'app.log')
  const app: ChildProcess = spawn(appExe, packaged ? ['--from-cli'] : [root, '--from-cli'], {
    env: { ...process.env, CUTALONG_TEST_DATA: T, ELECTRON_RUN_AS_NODE: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  app.stdout?.on('data', (d) => writeFileSync(appLog, d, { flag: 'a' }))
  app.stderr?.on('data', (d) => writeFileSync(appLog, d, { flag: 'a' }))
  try {
    for (let waited = 0; !existsSync(join(userData, 'cli.json')); waited += 250) {
      if (waited > 60_000) throw new Error(`the app never listened; its log is ${appLog}`)
      await new Promise((r) => setTimeout(r, 250))
    }
    const status = cli(['status'])
    check(status.code === 0 && /is running/.test(status.out), 'status: the app answers', status.out + status.err)

    const list = cli(['projects'])
    check(list.code === 0 && list.out.includes('CLI check'), 'projects: lists the chat', list.out + list.err)

    const show = cli(['show', 'CLI'])
    check(show.code === 0 && /version 1\./.test(show.out) && /\bw1\b/.test(show.out), 'show: the edit with its ids and version', show.out.slice(0, 600) + show.err)
    const beats = [...show.out.matchAll(/^\s*(b\d+) \[/gm)].map((m) => m[1])
    check(beats.length >= 1, 'show: the beats are listed', show.out.slice(0, 1200))
    check(!/Carry out the notes/.test(show.out) && /No notes are waiting in this chat\./.test(show.out), 'show: says there are no notes, rather than asking for them', show.out.slice(-400))

    // A long answer comes through a pipe whole, as it does into a file (the command lets stdout drain before it ends).
    const piped = cli(['docs', 'all']).out
    const toFile = join(T, 'docs-all.txt')
    const fd = openSync(toFile, 'w')
    spawnSync(appExe, [cliScript, 'docs', 'all'], {
      env: packaged ? { HOME: T, PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1', CUTALONG_HOME: userData } : { ...process.env, ELECTRON_RUN_AS_NODE: '1', CUTALONG_HOME: userData, CUTALONG_APP: '' },
      stdio: ['ignore', fd, 'ignore']
    })
    closeSync(fd)
    const whole = readFileSync(toFile, 'utf8')
    check(piped.length > 65536 && piped === whole, 'docs all: a long answer comes through a pipe whole', `piped ${piped.length}, file ${whole.length}`)

    const docs = cli(['docs', 'operations'])
    check(docs.code === 0 && docs.out.includes('"op":"strike"'), 'docs operations: the planner’s op reference', docs.err)
    const basics = cli(['docs'])
    check(
      basics.code === 0 && basics.out.includes('"op":"strike"') && basics.out.includes('## How to edit') && basics.out.length < 16000,
      'docs: the basics, every op in a line, short enough to read once',
      `${basics.out.length} characters ${basics.err}`
    )
    const two = cli(['docs', 'captions', 'aside'])
    check(two.code === 0 && two.out.includes('"preset":"hierarchy"') && two.out.includes('"kind":"aside"'), 'docs: several names at once, whole', two.err)

    const ops = JSON.stringify([
      { op: 'strike', from: 'w5', to: 'w7' },
      { op: 'captions', set: { on: true, wordsPerScreen: 2, position: 'bottom', uppercase: false } },
      { op: 'nonsense' },
      { op: 'punch-jumps', on: false }
    ])
    const dry = cli(['apply', 'CLI check', '-', '--base', '1', '--dry-run'], ops)
    check(dry.code === 0 && /^Would make version 2/.test(dry.out) && /op 2 \(nonsense\)/.test(dry.out), 'apply --dry-run: what it would do, and the op that isn’t one', dry.out + dry.err)
    check(onDisk().edit.versions.length === 1, 'apply --dry-run: the file is as it was')

    const opsFile = join(T, 'ops.json')
    writeFileSync(opsFile, ops)
    const made = cli(['apply', 'CLI check', opsFile, '--base', '1'])
    check(made.code === 0 && /^Made version 2/.test(made.out), 'apply: a new version in a chat the window hasn’t open', made.out + made.err)
    const file = onDisk()
    check(file.edit.versions.length === 2 && /^Claude Code made v2\./.test(file.chat.at(-1)?.text ?? ''), 'apply: the version and its line are in the file', JSON.stringify(file.chat))
    check(currentCut(file.edit as unknown as EditDoc).punchJumps === false && /left as they are/.test(made.out), 'apply: leaves the jump cuts as they are when the ops say so', made.out)

    const stale = cli(['apply', 'CLI check', opsFile, '--base', '1'])
    check(stale.code === 1 && /version 2 now, not 1/.test(stale.err), 'apply: refuses ops written against an old version', stale.err)

    const outDir = join(T, 'stills')
    const look = cli(['look', 'CLI check', '--at', `${beats[0] ?? 'b1'},4.5`, '--out', outDir])
    const stills = existsSync(outDir) ? readdirSync(outDir).map((f) => join(outDir, f)) : []
    const jpegs = stills.filter((p) => readFileSync(p).subarray(0, 2).equals(Buffer.from([0xff, 0xd8])))
    check(look.code === 0 && jpegs.length === 2, 'look: two JPEG stills written where asked', look.out + look.err)

    const hist = cli(['history', 'CLI check'])
    check(hist.code === 0 && /^v2\t/m.test(hist.out), 'history: lists v2', hist.out + hist.err)

    const undo = cli(['undo', 'CLI check'])
    check(undo.code === 0 && /Back to version 1, as version 3/.test(undo.out), 'undo: back to v1 as v3', undo.out + undo.err)

    const open = cli(['open', 'CLI check'])
    check(open.code === 0, 'open: the chat opens in the window', open.err)
    const status2 = cli(['status'])
    check(/Open in the window: “CLI check”/.test(status2.out), 'status: says the chat is open', status2.out + status2.err)

    const inWindow = cli(['apply', 'CLI check', opsFile, '--base', '3', '--look', '--out', join(T, 'stills-2')])
    check(inWindow.code === 0 && /^Made version 4/.test(inWindow.out), 'apply: a change made through the window', inWindow.out + inWindow.err)
    check(/No graphics or camera moves were added/.test(inWindow.out), 'apply --look: says when there is nothing new to draw', inWindow.out)
    // The window saves a moment after its chat settles.
    let saved = false
    for (let waited = 0; waited < 10_000 && !saved; waited += 250) {
      await new Promise((r) => setTimeout(r, 250))
      const f = onDisk()
      saved = f.edit.versions.length === 4 && f.chat.some((m) => /^Claude Code made v4\./.test(m.text))
    }
    check(saved, 'apply: the window saved v4 and its line to the file')

    const preview = cli(['export', 'CLI check', '--preview'])
    check(preview.code === 0 && /^Exported version 4 of “CLI check” as a preview/.test(preview.out), 'export --preview: a quick export', preview.out + preview.err)
    const started = cli(['export', 'CLI check', '--wait', '0'])
    check(started.code === 0 && /^Still exporting “CLI check”/.test(started.out), 'export: hands back a job when it stops waiting', started.out + started.err)
    const finished = cli(['wait', '--wait', '300'])
    const out = finished.out.split('\n')[1] ?? ''
    check(
      finished.code === 0 && /^Exported version 4 of “CLI check” \(0:0\d, 1280×720\):/.test(finished.out) && out.startsWith(exports) && existsSync(out),
      'wait: the export finished, in the export folder',
      finished.out + finished.err
    )
    const jobs = cli(['jobs'])
    check(jobs.code === 0 && /\tCLI check\tdone/.test(jobs.out), 'jobs: lists the export as done', jobs.out + jobs.err)

    if (packaged) {
      // The skill as Settings installs it, into a home of the check's own, and its command run as Claude Code would.
      const home = join(T, 'home')
      mkdirSync(join(home, '.claude'), { recursive: true })
      const resources = join(packaged, 'Contents/Resources')
      const s = await installSkill({ home, userData, exe: appExe, resources, version: 'check', packaged: true, platform: 'darwin' })
      check(s.installed && !s.blocked, 'skill: installs from a packaged app', JSON.stringify(s))
      const shim = join(skillFolder(home), 'cutalong')
      const r = spawnSync('/bin/sh', [shim, 'status'], { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 60_000 })
      check(r.status === 0 && /is running/.test(r.stdout), 'skill: its command reaches the app with no Node about', `${r.stdout}${r.stderr}`)
      const skill = readFileSync(join(skillFolder(home), 'SKILL.md'), 'utf8')
      check(skill.includes(shim), 'skill: SKILL.md names its command by its full path')
    }
  } finally {
    app.kill()
    await new Promise((r) => setTimeout(r, 500))
    if (!keep) rmSync(T, { recursive: true, force: true })
    else console.log(`kept ${T}`)
  }
  console.log(failures ? `\n${failures} failed` : '\nall passed')
  process.exitCode = failures ? 1 : 0
}

void main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
