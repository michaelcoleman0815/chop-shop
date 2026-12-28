import { createWriteStream, promises as fs } from 'fs'
import { basename, join, relative, sep } from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { WHOLE, type MadeClip } from '../shared/clipping/answers'
import type { TimedWord } from '../shared/clipping/sentences'
import type { Stretch, WholePick } from '../shared/clipping/whole'
import type { Heard } from './clip-answers'

/**
 * Sermons for a church's own page (tlcmedia.cutalong.io, the review/ site): somebody pastes a link there and presses
 * Make clips, and this computer makes them, the whole sermon cut down to its message (main/whole-pick), or both. The page opens Cutalong with a link that connects the two by itself;
 * from then on, while Cutalong is open, it asks the page for work, gets the video, clips it with /clipping
 * (main/clipping, the church profile), and sends each clip back as it's made. The page's own Claude key picks the
 * moments and never comes here (main/claude-via). What the pastors answer comes back too, so the next sermon is
 * picked better (shared/clipping/answers).
 *
 * Each clip's edit is kept for as long as the page keeps the clip, so when somebody there wants one different ("start
 * later", "smaller words") Cutalong's own AI editor changes it (main/ask-clip) and it goes back as a new version.
 *
 * This file is the conversation with the page and the order of the work. What does the work is handed in
 * (main/sermons-host), so all of it can be tested with no page, no video and no Electron.
 */

export interface Site {
  origin: string
  token: string
}

/** A moment picked, as it's kept until its clip has been sent: picking again would cost the church again. */
export interface Picked {
  title: string
  hook: string
  reason: string
  score: number
  startSec: number
  endSec: number
  words: string
  /** The edit, for whoever renders it. */
  doc: unknown
  /** What was said either side of it, for starting it sooner or letting it run on. */
  near?: TimedWord[]
}

/** The whole sermon as it was cut, kept until it has been sent, as a moment is. */
export interface PickedWhole {
  title: string
  stretches: Stretch[]
  /** What was left out of the middle, in a line. */
  reason: string
  /** Its first line, and what is said in it. */
  hook: string
  words: string
  /** The cut by its lines, as Claude answered, for changing it. */
  lines?: WholePick
}

/** One turn of what was asked about a clip and what came of it. */
export interface Turn {
  role: 'user' | 'assistant'
  text: string
}

/** What was made of an ask: the edit changed, or null where nothing is, and what to tell whoever asked. */
export interface Changed<T> {
  made: T | null
  said: string
}

/** A clip, or a whole sermon, as it was sent, kept so it can be changed. */
interface KeptEdit {
  v: 1
  item: string
  whole: boolean
  sermon: Sermon
  /** Each version by the page's own name for it, so one undone there goes back to the edit it was. */
  versions: Record<string, Picked | PickedWhole>
}

export interface Made {
  path: string
  width: number
  height: number
  durationSec: number
}

export interface SermonTools {
  fetch: typeof fetch
  version: string
  /** What this computer is called, for the page's Settings. */
  name: () => Promise<string>
  /** Where a sermon's files are kept while it's being clipped. */
  dir: string
  site: { read: () => Site | null; save: (site: Site | null) => void }
  /** A YouTube or Drive video, into a folder. */
  download: (url: string, into: string, progress: (fraction: number) => void) => Promise<{ path: string; title: string }>
  /** The moments, picked by Claude through the page. Throws a sentence when it can't. */
  find: (path: string, site: Site, progress: (stage: 'listening' | 'finding', fraction: number) => void) => Promise<Picked[]>
  /** Called off by `signal` when it isn't wanted any more, as the whole sermon's is. */
  render: (pick: Picked, into: string, progress: (fraction: number) => void, signal: AbortSignal) => Promise<Made>
  /** The whole sermon: where the message starts and ends and what has nothing to do with it, picked the same way. */
  findWhole: (path: string, ask: string, site: Site, progress: (stage: 'listening' | 'whole', fraction: number) => void) => Promise<PickedWhole>
  renderWhole: (path: string, pick: PickedWhole, into: string, progress: (fraction: number) => void, signal: AbortSignal) => Promise<Made>
  /** A clip's edit, or a whole sermon's cut, changed the way somebody asked. Throws a sentence when it can't be tried. */
  change: (path: string, pick: Picked, ask: string, chat: Turn[], site: Site) => Promise<Changed<Picked>>
  changeWhole: (path: string, pick: PickedWhole, ask: string, chat: Turn[], site: Site) => Promise<Changed<PickedWhole>>
  /** Where the edits of what was sent are kept. */
  edits: string
  /** Room left on the disk, in bytes. */
  free: () => Promise<number>
  /** A JPEG of the picture at a moment, at most `size` on its longer side. */
  still: (path: string, atSec: number, size: number) => Promise<Buffer>
  /** Whether a file is a video to every tool that will open it, asked so that nothing it names is opened. */
  opens: (path: string) => Promise<boolean>
  length: (path: string) => Promise<number>
  learn: { save: (clip: MadeClip) => Promise<void>; answers: (heard: Heard[]) => Promise<unknown>; asked: (item: string, ask: string) => Promise<void> }
  /** Keeps the computer awake while a sermon is being clipped. */
  awake?: (on: boolean) => void
  wait: (ms: number) => Promise<void>
  log: (...said: unknown[]) => void
}

interface Sermon {
  id: string
  title: string
  from: 'youtube' | 'drive' | 'file'
  link: string | null
  ask: string
  file: { name: string; size: number } | null
  needsPicture: boolean
  /** What to make of it: its clips, the whole sermon, or both. A page from before it could be asked says nothing. */
  make?: 'clips' | 'full' | 'both'
}

/** Something somebody on the page wants different about a clip that was sent. */
interface Change {
  id: string
  ask: string
  item: string
  /** The version they were looking at. */
  version: string
  chat: Turn[]
}

type Stage = 'getting' | 'listening' | 'finding' | 'making' | 'whole'

/** The page stopped this sermon, or gave it to another computer. */
class LetGo extends Error {}
/** The page doesn't know this computer any more. */
class Disconnected extends Error {}
/** The page said no, in words of its own. */
class Refused extends Error {}
/** The page couldn't be reached. */
class Offline extends Error {}

const SECOND = 1000
const MINUTE = 60 * SECOND
/** The page counts a computer as gone after ten minutes; until a little before that, a dropped connection is waited out. */
const WAIT_OUT_MS = 8 * MINUTE
/** The page counts a sermon as quiet after three. */
const HEARTBEAT_MS = 45 * SECOND
const ASK_HEARTBEAT_MS = 5 * SECOND
const SAY_EVERY_MS = 4 * SECOND
const LEARN_EVERY_MS = 6 * 60 * MINUTE
/** A sermon that didn't work out keeps its files here this long, for another try. */
const KEEP_MS = 3 * 24 * 60 * MINUTE
/**
 * One that did keeps its video, for changing what was made of it, for as long as that is likely and there's room: a
 * service is gigabytes, and one from a link can be fetched again. The edits are small, and stay as long as the page
 * keeps what was sent.
 */
const KEEP_VIDEO_MS = 7 * 24 * 60 * MINUTE
const KEEP_EDITS_MS = 30 * 24 * 60 * MINUTE
const ROOM = 6e9
/** In a sermon's folder once it's done, when there's only its video in it. */
const DONE = 'done'
/** A page from before changes could be asked for is only tried this often. */
const NO_CHANGES_MS = 10 * MINUTE

/** Each stage's share of the bar. Hearing an hour of words is most of the wait; what's made of it is most of the rest. */
const SHARE: Record<NonNullable<Sermon['make']>, Record<Stage, [number, number]>> = {
  clips: { getting: [0, 0.12], listening: [0.12, 0.5], finding: [0.5, 0.58], making: [0.58, 1], whole: [1, 1] },
  full: { getting: [0, 0.12], listening: [0.12, 0.5], finding: [0.5, 0.5], making: [0.5, 0.5], whole: [0.5, 1] },
  both: { getting: [0, 0.08], listening: [0.08, 0.34], finding: [0.34, 0.4], making: [0.4, 0.68], whole: [0.68, 1] }
}

/** The churches' pages Cutalong connects to. A link can be put anywhere by anyone, so each one is named here. */
const PAGES = ['tlcmedia.cutalong.io']

/**
 * The page and code in a link that opened Cutalong; null for any other link. Only the pages above are ever
 * connected to, whatever a link says; `local` lets a copy being worked on use this computer.
 */
export function siteLink(link: string, local = false): { origin: string; code: string } | null {
  try {
    const url = new URL(link)
    if (url.protocol !== 'cutalong:' || url.hostname !== 'clips') return null
    const site = new URL(url.searchParams.get('site') ?? '')
    const ours = site.protocol === 'https:' && !site.port && PAGES.includes(site.hostname)
    const here = local && site.protocol === 'http:' && site.hostname === 'localhost'
    const code = url.searchParams.get('code') ?? ''
    return (ours || here) && /^[\w-]{20,100}$/.test(code) ? { origin: site.origin, code } : null
  } catch {
    return null
  }
}

/**
 * A sermon's link, if it's a YouTube video or a file in Google Drive written the way the page writes them. The page
 * checks too; this is the computer that would open whatever it was handed.
 */
export function videoLink(link: string | null): string {
  if (link && /^https:\/\/(www\.youtube\.com\/watch\?v=[\w-]{11}|drive\.google\.com\/file\/d\/[\w-]{10,100}\/view)$/.test(link)) return link
  throw new Refused('That isn’t a link to a YouTube video or to a video in Google Drive.')
}

/**
 * Whether a file starts the way a video does: MP4 and MOV, MKV and WebM, AVI, a camera's or a broadcast's transport
 * stream, MPEG, WMV, MXF or FLV. A list of other files (a playlist) reads as a video too, and would have ffmpeg open
 * whatever is named in it on this computer, so anything else is turned away before a tool reads it. A list can be
 * written to begin like a video, so the tools themselves have the last word (`SermonTools.opens`).
 */
export function startsLikeVideo(head: Buffer): boolean {
  const word = (from: number, to: number): string => head.toString('latin1', from, to)
  const starts = (...bytes: number[]): boolean => head.length >= bytes.length && bytes.every((b, k) => head[k] === b)
  const packets = (from: number, size: number): boolean => head.includes(0) && head[from] === 0x47 && head[from + size] === 0x47 && head[from + 2 * size] === 0x47
  return (
    (head[0] === 0 && ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(word(4, 8))) ||
    starts(0x1a, 0x45, 0xdf, 0xa3) ||
    (word(0, 4) === 'RIFF' && word(8, 12) === 'AVI ') ||
    packets(0, 188) ||
    packets(4, 192) ||
    starts(0x00, 0x00, 0x01, 0xba) ||
    starts(0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11) ||
    starts(0x06, 0x0e, 0x2b, 0x34) ||
    word(0, 3) === 'FLV'
  )
}

async function readHead(path: string): Promise<Buffer> {
  const file = await fs.open(path)
  try {
    const head = Buffer.alloc(1024)
    const { bytesRead } = await file.read(head, 0, head.length, 0)
    return head.subarray(0, bytesRead)
  } finally {
    await file.close()
  }
}

/** Something a person can act on, for the reasons that come from the computer rather than from a sentence of ours. */
export function plainReason(err: unknown): string {
  const code = (err as { code?: string } | null)?.code
  const said = err instanceof Error ? err.message : ''
  if (code === 'ENOSPC' || /no space left|ENOSPC/i.test(said)) return 'The computer Cutalong is on has run out of space.'
  // A sentence of ours is passed on; what a tool or the system printed (a path, a code) means nothing on a church's page.
  const ours = !code && said.trim() && !/[\\/][\w.-]+[\\/]|\b(spawn|exited with|E[A-Z]{4,})\b/.test(said)
  return ours ? said.trim().slice(0, 280) : 'Something went wrong on the computer Cutalong is on.'
}

export function sermons(tools: SermonTools): {
  /** A link that opened Cutalong: connects to its page if it's one, and asks it for work at once. */
  opened: (link: string, local?: boolean) => Promise<boolean>
  /** Asks for work now, and from here on. */
  wake: () => Promise<void>
  stop: () => void
} {
  let stopped = false
  let learnedAt = 0
  let busy = 0
  const awake = (on: boolean): void => {
    busy += on ? 1 : -1
    if (busy === (on ? 1 : 0)) tools.awake?.(on)
  }
  /** Folders whose video is being read. */
  const reading: string[] = []

  // ---------- The page ----------

  async function call<T>(site: Site | { origin: string }, method: string, path: string, given: { json?: unknown; body?: Buffer; type?: string; once?: boolean } = {}): Promise<T & { ok: true }> {
    const began = Date.now()
    for (let tries = 1; ; tries++) {
      let res: Response | null = null
      let answer: { ok?: boolean; error?: string; message?: string } | null = null
      try {
        res = await tools.fetch(site.origin + path, {
          method,
          headers: {
            ...('token' in site ? { Authorization: `Bearer ${site.token}` } : {}),
            ...(given.json !== undefined ? { 'Content-Type': 'application/json' } : given.type ? { 'Content-Type': given.type } : {})
          },
          body: given.json !== undefined ? JSON.stringify(given.json) : given.body ? new Uint8Array(given.body) : undefined,
          signal: AbortSignal.timeout(5 * MINUTE)
        })
        answer = await res.json()
      } catch {
        // No answer, or half of one.
      }
      if (res && answer?.ok) return answer as T & { ok: true }
      if (res?.status === 401) throw new Disconnected(answer?.message)
      if (res?.status === 410) throw new LetGo(answer?.message)
      if (res && answer?.message && res.status < 500 && res.status !== 429) throw new Refused(answer.message)
      const wait = Math.min(30, 2 ** tries) * SECOND
      if (given.once || Date.now() - began + wait > WAIT_OUT_MS) throw new Offline('The page couldn’t be reached.')
      await tools.wait(wait)
    }
  }

  /** The sermon's own file, picked up where it stopped if the connection drops. */
  async function fetchFile(site: Site, sermon: Sermon, path: string, progress: (fraction: number) => void): Promise<void> {
    const size = (sermon.file as { size: number }).size
    const began = Date.now()
    let last = -1
    let idle = 0
    for (;;) {
      let had = await fs.stat(path).then((s) => s.size, () => 0)
      if (had === size) return
      if (had > size) {
        await fs.rm(path, { force: true })
        had = 0
      }
      idle = had > last ? 0 : idle + 1
      last = had
      if (idle > 12) throw new Offline(`The page couldn’t be reached for ${Math.round((Date.now() - began) / MINUTE)} minutes.`)
      if (idle) await tools.wait(Math.min(30, 2 ** idle) * SECOND)
      const res = await tools
        .fetch(`${site.origin}/api/computer/sermons/${sermon.id}/file`, { headers: { Authorization: `Bearer ${site.token}`, Range: `bytes=${had}-` } })
        .catch(() => null)
      if (res?.status === 401) throw new Disconnected()
      if (res?.status === 410) throw new LetGo()
      if (!res?.ok || !res.body) continue
      // Not the part asked for: the whole of it again.
      if (res.status !== 206) had = 0
      const count = new Transform({
        transform(chunk: Buffer, _enc, done) {
          had += chunk.length
          progress(had / size)
          done(null, chunk)
        }
      })
      try {
        await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), count, createWriteStream(path, { flags: res.status === 206 ? 'a' : 'w' }))
      } catch (err) {
        if ((err as { code?: string }).code === 'ENOSPC') throw err
      }
    }
  }

  /** A sermon's video: the one here already, or fetched, and turned away if it isn't one. */
  async function videoOf(site: Site, sermon: Sermon, dir: string, progress: (fraction: number) => void): Promise<{ path: string; title: string }> {
    const at = join(dir, 'video.json')
    const had = await fs.readFile(at, 'utf8').then((s) => JSON.parse(s) as { path: string; title: string; heardAt?: number }, () => null)
    if (had && (await fs.stat(had.path).catch(() => null))) return had
    await fs.mkdir(dir, { recursive: true })
    await tidy()
    progress(0)
    let video: { path: string; title: string }
    if (sermon.file) {
      video = { path: join(dir, `sermon${/\.\w{2,4}$/.exec(basename(sermon.file.name))?.[0] ?? '.mp4'}`), title: sermon.title }
      await fetchFile(site, sermon, video.path, progress)
    } else video = await tools.download(videoLink(sermon.link), dir, progress)
    if (!startsLikeVideo(await readHead(video.path)) || !(await tools.opens(video.path))) {
      await fs.rm(dir, { recursive: true, force: true })
      throw new Refused('That file isn’t a video Cutalong can open. Try it as an MP4 or MOV.')
    }
    // Words are kept by a file's name, size and time. Fetched again it's the same video, so it's given the same time,
    // and an hour of it isn't heard twice.
    const heardAt = had?.heardAt ?? Math.floor(Date.now() / SECOND)
    await fs.utimes(video.path, heardAt, heardAt).catch(() => undefined)
    await fs.writeFile(at, JSON.stringify({ ...video, heardAt }))
    return video
  }

  const folderOf = (sermon: Sermon): string => join(tools.dir, sermon.id.replace(/[^\w-]/g, ''))

  // ---------- One sermon ----------

  async function clip(site: Site, sermon: Sermon): Promise<void> {
    const dir = folderOf(sermon)
    await fs.mkdir(dir, { recursive: true })
    await fs.rm(join(dir, DONE), { force: true })
    const base = `/api/computer/sermons/${sermon.id}`
    const make = sermon.make ?? 'clips'

    // How it's going, said when it changes and at least every so often, so the page knows it's still being made.
    let now: { stage: Stage; n?: number; of?: number; percent: number; title?: string } = { stage: 'getting', percent: 0 }
    let saidAt = 0
    let gone: Error | null = null
    const off = new AbortController()
    const send = (): void => {
      saidAt = Date.now()
      call(site, 'POST', `${base}/progress`, { json: now, once: true }).catch((err) => {
        if (!(err instanceof LetGo || err instanceof Disconnected)) return
        gone = err
        off.abort(err)
      })
    }
    const say = (stage: Stage, fraction: number, more: { n?: number; of?: number; title?: string } = {}): void => {
      const [from, to] = SHARE[make][stage]
      const turned = stage !== now.stage || more.n !== now.n
      now = { ...now, n: undefined, of: undefined, stage, percent: Math.max(now.percent, from + (to - from) * Math.min(1, Math.max(0, fraction))), ...more }
      if (turned || Date.now() - saidAt > SAY_EVERY_MS) send()
    }
    const still = (): void => {
      if (gone) throw gone
    }
    /** Something worth keeping until it has been sent: asked for once, however many tries it takes to make. */
    const once = async <T>(name: string, ask: () => Promise<T>): Promise<T> => {
      const at = join(dir, name)
      const had = await fs.readFile(at, 'utf8').then((s) => JSON.parse(s) as T, () => null)
      if (had) return had
      const got = await ask()
      await fs.writeFile(`${at}.tmp`, JSON.stringify(got))
      await fs.rename(`${at}.tmp`, at)
      return got
    }
    /** A video made here, or the one made before Cutalong was closed. */
    const made = async (name: string, render: () => Promise<Made>): Promise<Made> => {
      const at = join(dir, name)
      const had = await fs.readFile(at, 'utf8').then((s) => JSON.parse(s) as Made, () => null)
      if (had && (await fs.stat(had.path).catch(() => null))) return had
      const got = await render()
      await fs.writeFile(at, JSON.stringify(got))
      return got
    }
    const remember = (clip: Omit<MadeClip, 'v' | 'madeAt' | 'answer'>): Promise<void> =>
      tools.learn
        .save({ v: 1, ...clip, madeAt: new Date().toISOString(), answer: null })
        .catch((err) => tools.log('could not keep a pick to learn from:', err))

    const clips = async (path: string, title: string, length: number): Promise<void> => {
      const picks = await once('picks.json', async () => {
        await learn(site).catch(() => undefined)
        const found = await tools.find(path, site, (stage, f) => say(stage, f))
        if (!found.length && make === 'clips') throw new Refused('No moment in it stood on its own as a clip.')
        return found
      })
      // Each one, sent as soon as it's made.
      const of = picks.length
      for (const [k, pick] of picks.entries()) {
        still()
        const step = (f: number): void => say('making', (k + f) / of, { n: k + 1, of })
        step(0)
        const clip = await made(`clip-${k + 1}.json`, () => tools.render(pick, join(dir, `clip-${k + 1}`), (f) => step(f * 0.8), off.signal))
        still()
        const { item, version } = await sendClip(site, base, `${pick.title}.mp4`, { position: k + 1, start: pick.startSec, length }, clip, (f) => step(0.8 + f * 0.2))
        await keepEdit({ v: 1, item, whole: false, sermon, versions: { [version]: pick } })
        const { doc: _doc, near: _near, title: named, ...why } = pick
        await remember({ item, profile: 'church', recording: title, title: named, durationSec: clip.durationSec, pick: { ...why, version: tools.version } })
      }
    }

    const whole = async (path: string, title: string): Promise<void> => {
      still()
      say(make === 'full' ? 'listening' : 'whole', 0)
      const pick = await once('whole.json', async () => {
        if (make === 'full') await learn(site).catch(() => undefined)
        return tools.findWhole(path, sermon.ask, site, (stage, f) => say(stage, stage === 'whole' ? f * 0.06 : f))
      })
      still()
      const video = await made('whole-made.json', () => tools.renderWhole(path, pick, join(dir, 'whole'), (f) => say('whole', 0.06 + f * 0.74), off.signal))
      still()
      const { item, version } = await sendClip(site, base, `${pick.title}.mp4`, { full: true }, video, (f) => say('whole', 0.8 + f * 0.2))
      await keepEdit({ v: 1, item, whole: true, sermon, versions: { [version]: pick } })
      const { stretches, lines: _lines, title: named, ...why } = pick
      await remember({
        item, profile: `church${WHOLE}`, recording: title, title: named, durationSec: video.durationSec,
        pick: { ...why, score: 0, startSec: stretches[0].startSec, endSec: stretches[stretches.length - 1].endSec, version: tools.version }
      })
    }

    const heart = setInterval(send, HEARTBEAT_MS)
    awake(true)
    reading.push(dir)
    try {
      const { path, title } = await videoOf(site, sermon, dir, (f) => (f ? say('getting', f) : send()))
      still()
      const lengthSec = await tools.length(path)
      say('listening', 0, { title })
      if (sermon.needsPicture) {
        // A third of the way in is somebody preaching more often than the start is.
        const picture = await tools.still(path, lengthSec / 3, 640).catch(() => null)
        if (picture) await call(site, 'PUT', `${base}/thumb`, { body: picture, type: 'image/jpeg' })
      }

      // The clips first: they're ready sooner, and can be looked over while the whole sermon is made.
      if (make !== 'full') await clips(path, title, lengthSec)
      if (make !== 'clips')
        await whole(path, title).catch((err) => {
          if (make === 'full' || gone || err instanceof LetGo || err instanceof Disconnected || err instanceof Offline) throw err
          tools.log('the whole sermon did not work out:', err)
          throw new Refused(`The clips are here, but the full sermon didn’t work out. ${plainReason(err)}`)
        })
      await call(site, 'POST', `${base}/done`, { json: {} })
      await settle(dir, path)
    } catch (err) {
      const why = gone ?? err
      if (why instanceof LetGo) {
        await fs.rm(dir, { recursive: true, force: true })
        return
      }
      if (why instanceof Disconnected || why instanceof Offline) throw why
      tools.log('a sermon did not work out:', why)
      await call(site, 'POST', `${base}/failed`, { json: { why: plainReason(why) } }).catch((e) => {
        if (!(e instanceof LetGo)) throw e
      })
    } finally {
      clearInterval(heart)
      reading.splice(reading.indexOf(dir), 1)
      awake(false)
      await tidy().catch(() => undefined)
    }
  }

  // ---------- What was sent, changed ----------

  const editAt = (item: string): string => join(tools.edits, `${item.replace(/[^\w-]/g, '')}.json`)
  async function keepEdit(edit: KeptEdit): Promise<void> {
    try {
      await fs.mkdir(tools.edits, { recursive: true })
      const at = editAt(edit.item)
      await fs.writeFile(`${at}.tmp`, JSON.stringify(edit))
      await fs.rename(`${at}.tmp`, at)
    } catch (err) {
      tools.log('could not keep an edit to change later:', err)
    }
  }

  async function change(site: Site, asked: Change): Promise<void> {
    const base = `/api/computer/changes/${asked.id}`
    const into = join(tools.edits, `making-${asked.id.replace(/[^\w-]/g, '')}`)
    let percent = 0
    let saidAt = 0
    let gone: Error | null = null
    const off = new AbortController()
    const send = (): void => {
      saidAt = Date.now()
      call(site, 'POST', `${base}/progress`, { json: { percent }, once: true }).catch((err) => {
        if (!(err instanceof LetGo || err instanceof Disconnected)) return
        gone = err
        off.abort(err)
      })
    }
    const say = (to: number): void => {
      percent = Math.max(percent, Math.min(1, to))
      if (Date.now() - saidAt > SECOND) send()
    }
    const still = (): void => {
      if (gone) throw gone
    }
    // Somebody is watching this one, and may stop it: heard about while it's being thought over as well.
    const heart = setInterval(send, ASK_HEARTBEAT_MS)
    const wanted = <T>(work: Promise<T>): Promise<T> =>
      Promise.race([work, new Promise<never>((_, no) => off.signal.addEventListener('abort', () => no(gone), { once: true }))])
    let dir: string | null = null
    awake(true)
    try {
      const edit = await fs.readFile(editAt(asked.item), 'utf8').then((s) => JSON.parse(s) as KeptEdit, () => null)
      const pick = edit?.versions[asked.version]
      if (!edit || !pick) throw new Refused('Cutalong doesn’t have the edit behind this one any more.')
      dir = folderOf(edit.sermon)
      reading.push(dir)
      const here = await fs.stat(join(dir, 'video.json')).catch(() => null)
      if (edit.sermon.file && !here) throw new Refused('Its video isn’t on that computer any more. Add the sermon again to change it.')
      const { path } = await videoOf(site, edit.sermon, dir, (f) => say(f * 0.15))
      if (!here) await fs.writeFile(join(dir, DONE), '')
      still()
      say(0.15)
      const { made, said } = await wanted<Changed<Picked | PickedWhole>>(edit.whole
        ? tools.changeWhole(path, pick as PickedWhole, asked.ask, asked.chat, site)
        : tools.change(path, pick as Picked, asked.ask, asked.chat, site))
      still()
      let version: string | null = null
      if (made) {
        say(0.35)
        const step = (f: number): void => say(0.35 + f * 0.5)
        const video = edit.whole ? await tools.renderWhole(path, made as PickedWhole, into, step, off.signal) : await tools.render(made as Picked, into, step, off.signal)
        still()
        version = (await sendClip(site, base, `${made.title}.mp4`, edit.whole ? { full: true } : {}, video, (f) => say(0.85 + f * 0.15))).version
        await keepEdit({ ...edit, versions: { ...edit.versions, [version]: made } })
        await tools.learn.asked(asked.item, asked.ask).catch((err) => tools.log('could not keep an ask to learn from:', err))
      }
      await call(site, 'POST', `${base}/done`, { json: { said, version } })
    } catch (err) {
      const why = gone ?? err
      if (why instanceof LetGo) return
      if (why instanceof Disconnected || why instanceof Offline) throw why
      tools.log('a change did not work out:', why)
      await call(site, 'POST', `${base}/failed`, { json: { why: plainReason(why) } }).catch((e) => {
        if (!(e instanceof LetGo)) throw e
      })
    } finally {
      clearInterval(heart)
      if (dir) reading.splice(reading.indexOf(dir), 1)
      awake(false)
      await fs.rm(into, { recursive: true, force: true })
    }
  }

  type Place = { position: number; start: number; length: number } | { full: true } | Record<string, never>
  async function sendClip(site: Site, base: string, name: string, place: Place, made: Made, progress: (f: number) => void): Promise<{ item: string; version: string }> {
    const { size } = await fs.stat(made.path)
    const up = await call<{ id: string; partSize: number; parts: number }>(site, 'POST', `${base}/clips`, { json: { name, size, ...place } })
    // A second in: past anything that fades up, with the first words on screen. A whole sermon has nothing on screen to
    // wait for, and a third of the way in is somebody well into it.
    const at = 'full' in place ? made.durationSec / 3 : Math.min(1, made.durationSec / 3)
    await call(site, 'PUT', `/api/uploads/${up.id}/view`, { body: await tools.still(made.path, at, 1800), type: 'image/jpeg' })
    await call(site, 'PUT', `/api/uploads/${up.id}/thumb`, { body: await tools.still(made.path, at, 400), type: 'image/jpeg' })
    const parts: { n: number; etag: string }[] = []
    const file = await fs.open(made.path)
    try {
      for (let n = 1; n <= up.parts; n++) {
        const part = Buffer.alloc(Math.min(up.partSize, size - (n - 1) * up.partSize))
        await file.read(part, 0, part.length, (n - 1) * up.partSize)
        const { etag } = await call<{ etag: string }>(site, 'PUT', `/api/uploads/${up.id}/part/${n}`, { body: part })
        parts.push({ n, etag })
        progress(n / up.parts)
      }
    } finally {
      await file.close()
    }
    const done = await call<{ itemId: string; versionId: string }>(site, 'POST', `/api/uploads/${up.id}/done`, {
      // `keeps`: it can be changed when somebody asks.
      json: { parts, width: made.width, height: made.height, duration: made.durationSec, keeps: true }
    })
    return { item: done.itemId, version: done.versionId }
  }

  // ---------- What came back ----------

  async function learn(site: Site): Promise<void> {
    learnedAt = Date.now()
    const { clips } = await call<{ clips: Heard[] }>(site, 'GET', '/api/computer/answers?whole=1', { once: true })
    await tools.learn.answers(clips)
  }

  /** A finished sermon's folder, down to its video. */
  async function settle(dir: string, video: string): Promise<void> {
    const [keep] = relative(dir, video).split(sep)
    for (const name of await fs.readdir(dir)) if (name !== keep && name !== 'video.json') await fs.rm(join(dir, name), { recursive: true, force: true })
    await fs.writeFile(join(dir, DONE), '')
  }

  /** Files of sermons nobody tried again, and of finished ones that are old or in the way, oldest first; and old edits. */
  async function tidy(): Promise<void> {
    const age = async (path: string): Promise<number> => fs.stat(path).then((s) => Math.max(0, Date.now() - s.mtimeMs), () => -1)
    const done: { path: string; age: number }[] = []
    for (const name of await fs.readdir(tools.dir).catch(() => [] as string[])) {
      const path = join(tools.dir, name)
      if (reading.includes(path)) continue
      const finished = await age(join(path, DONE))
      if (finished >= 0) done.push({ path, age: finished })
      else if ((await age(path)) > KEEP_MS) await fs.rm(path, { recursive: true, force: true })
    }
    for (const d of done.sort((a, b) => b.age - a.age))
      if (d.age > KEEP_VIDEO_MS || (await tools.free().catch(() => Infinity)) < ROOM) await fs.rm(d.path, { recursive: true, force: true })
    for (const name of await fs.readdir(tools.edits).catch(() => [] as string[]))
      if ((await age(join(tools.edits, name))) > (name.startsWith('making-') ? KEEP_MS : KEEP_EDITS_MS)) await fs.rm(join(tools.edits, name), { recursive: true, force: true })
  }

  // ---------- Asking ----------

  /**
   * Asks the page for one kind of work, over and over: does what it's given and asks again at once, and otherwise
   * waits as long as the page says. Sermons and changes are asked for apart, so a clip can be changed while an hour's
   * sermon is still being made.
   */
  function asking(ask: (site: Site) => Promise<{ again: boolean; everyMs: number }>): { wake: () => Promise<void>; running: () => Promise<void> | null; stop: () => void } {
    let everyMs = 30 * SECOND
    let timer: ReturnType<typeof setTimeout> | null = null
    let running: Promise<void> | null = null
    async function work(): Promise<void> {
      for (;;) {
        const site = tools.site.read()
        if (!site || stopped) return
        try {
          const next = await ask(site)
          everyMs = next.everyMs
          if (next.again) continue
        } catch (err) {
          // Let go of from the page's Settings: it's connected again the next time the page opens Cutalong.
          // One that connected again meanwhile has a new key, and keeps it.
          if (err instanceof Disconnected) {
            if (tools.site.read()?.token === site.token) tools.site.save(null)
          } else if (!(err instanceof Offline)) tools.log('asking for work failed:', err)
        }
        return
      }
    }
    function wake(): Promise<void> {
      if (timer) clearTimeout(timer)
      timer = null
      running ??= work().finally(() => {
        running = null
        if (!stopped && tools.site.read()) timer = setTimeout(() => void wake(), everyMs)
      })
      return running
    }
    return { wake, running: () => running, stop: () => timer && clearTimeout(timer) }
  }

  const forSermons = asking(async (site) => {
    const next = await call<{ sermon: Sermon | null; every: number }>(site, 'POST', '/api/computer/next', {
      json: { version: tools.version, name: await tools.name() }, once: true
    })
    if (next.sermon) await clip(site, next.sermon)
    else if (Date.now() - learnedAt > LEARN_EVERY_MS) {
      await learn(site)
      await tidy()
    }
    return { again: !!next.sermon, everyMs: Math.max(10, next.every || 30) * SECOND }
  })

  const forChanges = asking(async (site) => {
    const next = await call<{ change?: Change | null; every?: number }>(site, 'POST', '/api/computer/changes/next', { json: {}, once: true }).catch((err) => {
      if (err instanceof Refused) return { change: null, every: NO_CHANGES_MS / SECOND }
      throw err
    })
    if (next.change) await change(site, next.change)
    return { again: !!next.change, everyMs: Math.max(3, next.every || 30) * SECOND }
  })

  const wake = async (): Promise<void> => void (await Promise.all([forSermons.wake(), forChanges.wake()]))

  async function opened(link: string, local = false): Promise<boolean> {
    const to = siteLink(link, local)
    if (!to) return false
    const site = tools.site.read()
    // Connected already: the code is left to run out.
    const known = site?.origin === to.origin && (await call(site, 'GET', '/api/computer/answers', { once: true }).then(() => true, (err) => !(err instanceof Disconnected)))
    if (!known) {
      const { token } = await call<{ token: string }>({ origin: to.origin }, 'POST', '/api/computer/connect', {
        json: { code: to.code, name: await tools.name(), version: tools.version }
      })
      tools.site.save({ origin: to.origin, token })
    }
    await forSermons.running()?.catch(() => undefined)
    void wake()
    return true
  }

  return {
    opened,
    wake,
    stop: () => {
      stopped = true
      forSermons.stop()
      forChanges.stop()
    }
  }
}
