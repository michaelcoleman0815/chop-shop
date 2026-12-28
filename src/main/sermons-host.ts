import { execFile, spawn } from 'child_process'
import { app, powerSaveBlocker, safeStorage } from 'electron'
import { promises as fs } from 'fs'
import { hostname } from 'os'
import { join } from 'path'
import { currentCut, wordsFromTranscript } from '../shared/edit/doc'
import { resolveCut } from '../shared/edit/resolve'
import { EditDocSchema, type EditDoc } from '../shared/edit/schema'
import { snapWords } from '../shared/audio/snap'
import { askClip, stretchOf, withAround, wordsAround } from './ask-clip'
import { explain } from './assets'
import { withClaudeVia, type ClaudeVia } from './claude-via'
import { readMadeClips, saveAnswers, saveAsked, saveMadeClip } from './clip-answers'
import { lessonsFrom, WHOLE } from '../shared/clipping/answers'
import { readClipAsk } from '../shared/clipping/ask'
import { planRecording } from '../shared/clipping/plan'
import type { WholePick } from '../shared/clipping/whole'
import { defaultTools, findClips, hearRecording, madeClipsDir, speakerIn } from './clipping'
import { renderEdit } from './cut-work'
import { macWork } from './cutalong'
import { fetchVideo } from './fetch-video'
import { FFMPEG_PATH, FFPROBE_PATH, probe } from './ffmpeg'
import { keyFile } from './keychain'
import { claudeErrorText, MODEL, planEdit } from './planner'
import { measureScopes } from './scopes'
import { sermons, siteLink, type Picked, type PickedWhole, type SermonTools, type Site } from './sermons'
import { getSettings } from './store'
import { cutOf, pickAgain, pickWhole, samePick } from './whole-pick'
import { renderWhole } from './whole-render'

/** Sermons for a church's page (main/sermons), done with this computer's own tools. */

const JOB = 'Clips from this sermon.'

const kept = keyFile('clips-site.key', { dir: () => app.getPath('userData'), sealer: () => safeStorage })

const site = {
  read: (): Site | null => {
    try {
      const s = JSON.parse(kept.read() ?? 'null') as Site | null
      return s?.origin && s.token ? s : null
    } catch {
      return null
    }
  },
  save: (s: Site | null): void => {
    if (s) kept.set(JSON.stringify(s))
    else kept.clear()
    // Let go of while a page is connecting: there's nothing to say until that's done.
    if (s || !connecting) told.connection()
  }
}

/** Where the page this computer is connected to is. */
export const connectedTo = (): string | null => site.read()?.origin ?? null

/** Pages connecting right now. */
let connecting = 0

/** What main/background goes by: a page connecting, letting go or failing to connect, and a sermon started or done. */
let told = { connection: (): void => undefined, work: (): void => undefined }
export function onSermons(tell: typeof told): void {
  told = tell
}

/** What the person calls this computer. */
const computerName = (): Promise<string> =>
  new Promise((resolve) => {
    const plain = hostname().replace(/\.(local|lan|home)$/i, '').replace(/-/g, ' ')
    if (process.platform !== 'darwin') return resolve(plain)
    execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], (err, out) => resolve((!err && out.trim()) || plain))
  })

const still = (path: string, atSec: number, size: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const fit = `scale='min(${size},iw)':'min(${size},ih)':force_original_aspect_ratio=decrease`
    const child = spawn(FFMPEG_PATH, ['-nostdin', '-v', 'error', '-ss', Math.max(0, atSec).toFixed(2), '-i', path, '-frames:v', '1', '-vf', fit, '-pix_fmt', 'yuvj420p', '-q:v', '3', '-f', 'mjpeg', '-'])
    const out: Buffer[] = []
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', () => undefined)
    child.on('error', reject)
    child.on('close', (code) => (code === 0 && out.length ? resolve(Buffer.concat(out)) : reject(new Error('No picture could be taken from the video.'))))
  })

/** Kinds of file that hold their own picture and sound. Playlists and other lists of files aren't among them. */
const VIDEOS = ['-format_whitelist', 'mov,matroska,avi,mpegts,mpeg,asf,mxf,flv', '-protocol_whitelist', 'file']

/**
 * Whether both tools take a file for a video. They settle what it is before the list is checked, and refuse it there,
 * before opening anything it names; opened later without the list, the same file is the same kind. They aren't the same
 * build and don't know the same kinds, so both are asked.
 */
const opens = async (path: string): Promise<boolean> => {
  const ok = (tool: string, args: string[]): Promise<boolean> =>
    new Promise((resolve) => execFile(tool, args, { timeout: 60_000, maxBuffer: 16e6 }, (err) => resolve(!err)))
  const said = await Promise.all([
    ok(FFMPEG_PATH, ['-nostdin', '-v', 'error', ...VIDEOS, '-i', path, '-map', '0:v:0', '-c', 'copy', '-frames:v', '1', '-f', 'null', '-']),
    ok(FFPROBE_PATH, ['-v', 'error', ...VIDEOS, '-show_entries', 'format=format_name', path])
  ])
  return said.every(Boolean)
}

/**
 * With nobody's sign-in, whatever Settings lends other downloads: whoever pastes the link sees the clips, and a video
 * only this computer's owner can open isn't theirs to hand over.
 */
async function download(url: string, into: string, progress: (fraction: number) => void): Promise<{ path: string; title: string }> {
  try {
    const { path, title } = await fetchVideo(url, (p) => progress(p / 100), undefined, null, into)
    return { path, title }
  } catch (err) {
    const said = err instanceof Error ? err.message : String(err)
    if (/drive\.google\.com/.test(url) && /access|permission|sign ?in|login|cookies|not available|unable to extract|HTTP Error 40[134]/i.test(said))
      throw new Error('Google Drive won’t open that video. Set its sharing to “Anyone with the link”, then try again.')
    if (/quota|too many users/i.test(said)) throw new Error('Google Drive has stopped downloads of that video for today. Choose the file itself instead.')
    if (/sign in to confirm|not a bot|login required|cookies/i.test(said)) throw new Error('YouTube won’t hand that video over without signing in. Choose the file itself instead.')
    throw new Error(explain(said) ?? said)
  }
}

/** Claude asked with the page's own key. */
const through = (at: Site): ClaudeVia => ({ apiKey: at.token, baseURL: `${at.origin}/api/computer/claude` })

/** /clipping on the sermon, with the page's own key; what Claude picks, or why it couldn't, and never a guess instead. */
async function find(path: string, at: Site, progress: (stage: 'listening' | 'finding', fraction: number) => void): Promise<Picked[]> {
  const tools = defaultTools()
  let why: string | null = null
  const found = await withClaudeVia(through(at), () =>
    findClips(
      { paths: [path], ask: JOB },
      {
        ...tools,
        engine: async () => ({ by: 'claude', model: MODEL }),
        suggest: async (...given) => {
          try {
            return await tools.suggest(...given)
          } catch (err) {
            why = claudeErrorText(err)
            throw err
          }
        }
      },
      ({ stage, percent }) => {
        if (/^(Transcribing|Listening to|Watching)/.test(stage)) progress('listening', (percent ?? 0) / 95)
        else progress('finding', percent === null ? 0.1 : (percent - 90) / 10)
      }
    )
  )
  if (why) throw new Error(`Claude couldn’t pick the moments: ${why}`)
  if (!found.ok) throw new Error(found.message)
  if (found.recordings[0]?.none === 'short') throw new Error('It’s too short to make clips from.')
  // Every word of it, kept from a moment ago, for what was said either side of each clip.
  const { words: all } = await hearRecording(path, await tools.probe(path), tools, { name: 'it', say: () => undefined })
  return found.clips.map((c) => {
    const cut = currentCut(c.doc)
    return {
      near: wordsAround(all, c.startSec, c.endSec),
      title: c.title, hook: c.hook, reason: c.reason, score: c.score, startSec: c.startSec, endSec: c.endSec, doc: c.doc,
      words: resolveCut(cut, c.doc.words, c.doc.sources).words.map((w) => w.text).join(' ').slice(0, 3000)
    }
  })
}

const render: SermonTools['render'] = async (pick, into, progress, signal) => {
  const host = { ...macWork, outputDir: () => into, claudeWritesUpload: () => false, apiKey: async () => null }
  const r = await renderEdit(host, { doc: pick.doc, quality: 'final', name: pick.title }, (_stage, percent) => progress(percent / 100), (p) => p, signal)
  if (!r.ok) throw new Error(r.message)
  return { path: r.outputPath, width: r.width, height: r.height, durationSec: r.durationSec }
}

/** How far past the clip's own ends the speaker was looked for when it was made. */
const LOOKED_SEC = 0.6

/** A clip changed by Cutalong's own AI editor, with the page's own key. */
const change: SermonTools['change'] = async (path, pick, ask, chat, at) => {
  const tools = defaultTools()
  const kept = EditDocSchema.parse(pick.doc)
  const own = stretchOf(kept)
  // Where the video is now, and how bright this part of it is rather than the whole service.
  const scopes = kept.sources[0].scopes ?? (await measureScopes(FFMPEG_PATH, path, own.endSec - own.startSec, own.startSec).catch(() => null))
  const here: EditDoc = { ...kept, sources: kept.sources.map((s, k) => (k ? s : { ...s, path, ...(scopes ? { scopes } : {}) })) }
  const near = pick.near ?? []
  const fromSec = Math.max(0, Math.min(own.startSec, ...near.map((w) => w.startSec)) - 1)
  const toSec = Math.max(own.endSec, ...near.map((w) => w.endSec)) + 1
  const env = near.length ? await tools.envelope(path, fromSec, toSec - fromSec).then((e) => ({ ...e, fromSec }), () => null) : null
  // Stills of the footage go only where this computer's own setting lets Claude see them, as they do in the app.
  const { claudeSeesFrames } = getSettings()
  const { doc, said } = await withClaudeVia(through(at), () =>
    askClip({ doc: withAround(here, near, env), ask, chat }, (input) => planEdit(input, { through: through(at), prefs: { planQuality: 'quick', claudeSeesFrames } }))
  )
  if (!doc) return { made: null, said }
  const plays = stretchOf(doc)
  // Playing more of the recording than it did, the speaker is found in the rest as well.
  if (plays.startSec < own.startSec - LOOKED_SEC || plays.endSec > own.endSec + LOOKED_SEC) {
    const { subject } = await speakerIn(tools, path, plays.startSec, plays.endSec)
    if (subject) doc.sources[0] = { ...doc.sources[0], subject }
  }
  return { made: { ...pick, doc, startSec: plays.startSec, endSec: plays.endSec }, said }
}

type Heard = Awaited<ReturnType<typeof hearSermon>>
/** A whole sermon's words, moved onto their sound, and what was sung in it. */
async function hearSermon(path: string, progress: (fraction: number) => void) {
  const tools = defaultTools()
  const meta = await tools.probe(path)
  const { facts } = await hearRecording(path, meta, tools, { name: 'it', say: (_stage, f) => progress(f) })
  progress(1)
  const env = await tools.envelope(path, 0, meta.durationSec).catch(() => null)
  const words = env ? snapWords(wordsFromTranscript(facts.words, 's1'), env) : facts.words
  return { words, env, durationSec: meta.durationSec, sung: planRecording(facts, readClipAsk(''), null).regions.filter((r) => r.kind === 'music') }
}

/** The whole sermon in it: heard as /clipping hears it, once for both, and cut by Claude with the page's own key. */
async function findWhole(path: string, ask: string, at: Site, progress: (stage: 'listening' | 'whole', fraction: number) => void): Promise<PickedWhole> {
  const heard = await hearSermon(path, (f) => progress('listening', f))
  const lessons = lessonsFrom(await readMadeClips(madeClipsDir()), `church${WHOLE}`)
  progress('whole', 0.3)
  const pick = await withClaudeVia(through(at), () =>
    pickWhole(heard.words, { model: MODEL, ask, lessons, sung: heard.sung }).catch((err) => {
      throw new Error(`Claude couldn’t cut the sermon: ${claudeErrorText(err)}`)
    })
  )
  return cutFrom(pick, heard)
}

/** A whole sermon's cut changed: the same service read again, with the cut as it is and what somebody wants different. */
const changeWhole: SermonTools['changeWhole'] = async (path, now, ask, chat, at) => {
  if (!now.lines) throw new Error('Cutalong doesn’t have the edit behind this one any more.')
  const heard = await hearSermon(path, () => undefined)
  const lines = now.lines
  const { pick, said } = await withClaudeVia(through(at), () =>
    pickAgain(heard.words, { model: MODEL, now: lines, ask, chat, sung: heard.sung }).catch((err) => {
      throw new Error(`Claude couldn’t work on it: ${claudeErrorText(err)}`)
    })
  )
  return samePick(pick, lines) ? { made: null, said } : { made: { ...cutFrom(pick, heard), title: now.title }, said }
}

function cutFrom(pick: WholePick, { words, env, durationSec }: Heard): PickedWhole {
  const { title, stretches, left } = cutOf(pick, words, durationSec, env)
  const said = words.filter((w) => stretches.some((s) => w.startSec >= s.startSec && w.endSec <= s.endSec)).map((w) => w.text.trim())
  return {
    title, stretches, lines: pick, hook: said.slice(0, 20).join(' '), words: said.join(' ').slice(0, 3000),
    reason: left.length ? `left out: ${left.map((l) => l.what).join('; ')}`.slice(0, 1000) : 'nothing left out'
  }
}

let blocker: number | null = null

/** Whether a sermon is being made. */
export const working = (): boolean => blocker !== null

const worker = sermons({
  fetch: (...given) => fetch(...given),
  version: app.getVersion(),
  name: computerName,
  dir: join(app.getPath('userData'), 'sermons'),
  site,
  download,
  find,
  render,
  findWhole,
  renderWhole: (path, pick, into, progress, signal) => renderWhole(path, pick.stretches, into, progress, signal),
  change,
  changeWhole,
  edits: join(app.getPath('userData'), 'sermon-edits'),
  free: async () => {
    const { bavail, bsize } = await fs.statfs(app.getPath('userData'))
    return bavail * bsize
  },
  still,
  opens,
  length: async (path) => (await probe(path)).durationSec,
  learn: { save: (clip) => saveMadeClip(madeClipsDir(), clip), answers: (heard) => saveAnswers(madeClipsDir(), heard, 'church'), asked: (item, ask) => saveAsked(madeClipsDir(), item, ask) },
  awake: (on) => {
    if (on) blocker ??= powerSaveBlocker.start('prevent-app-suspension')
    else if (blocker !== null) {
      powerSaveBlocker.stop(blocker)
      blocker = null
    }
    told.work()
  },
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: (...said) => console.error('[sermons]', ...said)
})

let started = false
const before: string[] = []

/** Whether a link is a church's page asking for this computer, rather than somebody after Cutalong's window. */
export const fromPage = (link: string | undefined): boolean => !!link && siteLink(link, !app.isPackaged) !== null

/** Whether a page is what opened Cutalong. */
export const opensForPage = (): boolean => before.some(fromPage)

/** A link that opened Cutalong; one that came before the app was ready waits for it. */
export function openedByLink(link: string | undefined): void {
  if (!link?.startsWith('cutalong:')) return
  if (!started) return void before.push(link)
  connecting++
  void worker
    .opened(link, !app.isPackaged)
    .catch((err) => console.error('[sermons] could not connect:', err))
    .finally(() => {
      connecting--
      if (!connecting) told.connection()
    })
}

export function startSermons(): void {
  started = true
  const asked = opensForPage()
  for (const link of before.splice(0)) openedByLink(link)
  if (!asked) told.connection()
  void worker.wake()
}
