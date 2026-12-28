import { createWriteStream, promises as fs } from 'fs'
import { basename, join } from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { WHOLE, type MadeClip } from '../shared/clipping/answers'
import type { Stretch } from '../shared/clipping/whole'
import type { Heard } from './clip-answers'

/**
 * Sermons for a church's own page (tlcmedia.cutalong.io, the review/ site): somebody pastes a link there and presses
 * Make clips, and this computer makes them, the whole sermon cut down to its message (main/whole-pick), or both. The page opens Cutalong with a link that connects the two by itself;
 * from then on, while Cutalong is open, it asks the page for work, gets the video, clips it with /clipping
 * (main/clipping, the church profile), and sends each clip back as it's made. The page's own Claude key picks the
 * moments and never comes here (main/claude-via). What the pastors answer comes back too, so the next sermon is
 * picked better (shared/clipping/answers).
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
  render: (pick: Picked, into: string, progress: (fraction: number) => void) => Promise<Made>
  /** The whole sermon: where the message starts and ends and what has nothing to do with it, picked the same way. */
  findWhole: (path: string, ask: string, site: Site, progress: (stage: 'listening' | 'whole', fraction: number) => void) => Promise<PickedWhole>
  renderWhole: (path: string, pick: PickedWhole, into: string, progress: (fraction: number) => void) => Promise<Made>
  /** A JPEG of the picture at a moment, at most `size` on its longer side. */
  still: (path: string, atSec: number, size: number) => Promise<Buffer>
  /** Whether a file is a video to every tool that will open it, asked so that nothing it names is opened. */
  opens: (path: string) => Promise<boolean>
  length: (path: string) => Promise<number>
  learn: { save: (clip: MadeClip) => Promise<void>; answers: (heard: Heard[]) => Promise<unknown> }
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
const SAY_EVERY_MS = 4 * SECOND
const LEARN_EVERY_MS = 6 * 60 * MINUTE
/** A sermon that didn't work out keeps its files here this long, for another try. */
const KEEP_MS = 3 * 24 * 60 * MINUTE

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
  let every = 30 * SECOND
  let timer: ReturnType<typeof setTimeout> | null = null
  let running: Promise<void> | null = null
  let stopped = false
  let learnedAt = 0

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

  // ---------- One sermon ----------

  async function clip(site: Site, sermon: Sermon): Promise<void> {
    const dir = join(tools.dir, sermon.id.replace(/[^\w-]/g, ''))
    await fs.mkdir(dir, { recursive: true })
    const base = `/api/computer/sermons/${sermon.id}`
    const make = sermon.make ?? 'clips'

    // How it's going, said when it changes and at least every so often, so the page knows it's still being made.
    let now: { stage: Stage; n?: number; of?: number; percent: number; title?: string } = { stage: 'getting', percent: 0 }
    let saidAt = 0
    let gone: Error | null = null
    const send = (): void => {
      saidAt = Date.now()
      call(site, 'POST', `${base}/progress`, { json: now, once: true }).catch((err) => {
        if (err instanceof LetGo || err instanceof Disconnected) gone = err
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

    const clips = async (path: string, title: string): Promise<void> => {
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
        const clip = await made(`clip-${k + 1}.json`, () => tools.render(pick, join(dir, `clip-${k + 1}`), (f) => step(f * 0.8)))
        still()
        const item = await sendClip(site, base, `${pick.title}.mp4`, { position: k + 1 }, clip, (f) => step(0.8 + f * 0.2))
        const { doc: _doc, title: named, ...why } = pick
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
      const video = await made('whole-made.json', () => tools.renderWhole(path, pick, join(dir, 'whole'), (f) => say('whole', 0.06 + f * 0.74)))
      still()
      const item = await sendClip(site, base, `${pick.title}.mp4`, { full: true }, video, (f) => say('whole', 0.8 + f * 0.2))
      const { stretches, title: named, ...why } = pick
      await remember({
        item, profile: `church${WHOLE}`, recording: title, title: named, durationSec: video.durationSec,
        pick: { ...why, score: 0, startSec: stretches[0].startSec, endSec: stretches[stretches.length - 1].endSec, version: tools.version }
      })
    }

    const heart = setInterval(send, HEARTBEAT_MS)
    tools.awake?.(true)
    try {
      // The video.
      const at = join(dir, 'video.json')
      let video = await fs.readFile(at, 'utf8').then((s) => JSON.parse(s) as { path: string; title: string }, () => null)
      if (!video || !(await fs.stat(video.path).catch(() => null))) {
        send()
        if (sermon.file) {
          video = { path: join(dir, `sermon${/\.\w{2,4}$/.exec(basename(sermon.file.name))?.[0] ?? '.mp4'}`), title: sermon.title }
          await fetchFile(site, sermon, video.path, (f) => say('getting', f))
        } else video = await tools.download(videoLink(sermon.link), dir, (f) => say('getting', f))
        if (!startsLikeVideo(await readHead(video.path)) || !(await tools.opens(video.path))) {
          await fs.rm(dir, { recursive: true, force: true })
          throw new Refused('That file isn’t a video Cutalong can open. Try it as an MP4 or MOV.')
        }
        await fs.writeFile(at, JSON.stringify(video))
      }
      still()
      const { path, title } = video
      const lengthSec = await tools.length(path)
      say('listening', 0, { title })
      if (sermon.needsPicture) {
        // A third of the way in is somebody preaching more often than the start is.
        const picture = await tools.still(path, lengthSec / 3, 640).catch(() => null)
        if (picture) await call(site, 'PUT', `${base}/thumb`, { body: picture, type: 'image/jpeg' })
      }

      // The clips first: they're ready sooner, and can be looked over while the whole sermon is made.
      if (make !== 'full') await clips(path, title)
      if (make !== 'clips')
        await whole(path, title).catch((err) => {
          if (make === 'full' || gone || err instanceof LetGo || err instanceof Disconnected || err instanceof Offline) throw err
          tools.log('the whole sermon did not work out:', err)
          throw new Refused(`The clips are here, but the full sermon didn’t work out. ${plainReason(err)}`)
        })
      await call(site, 'POST', `${base}/done`, { json: {} })
      await fs.rm(dir, { recursive: true, force: true })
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
      tools.awake?.(false)
    }
  }

  async function sendClip(site: Site, base: string, name: string, place: { position: number } | { full: true }, made: Made, progress: (f: number) => void): Promise<string> {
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
    const done = await call<{ itemId: string }>(site, 'POST', `/api/uploads/${up.id}/done`, {
      json: { parts, width: made.width, height: made.height, duration: made.durationSec }
    })
    return done.itemId
  }

  // ---------- What came back ----------

  async function learn(site: Site): Promise<void> {
    learnedAt = Date.now()
    const { clips } = await call<{ clips: Heard[] }>(site, 'GET', '/api/computer/answers?whole=1', { once: true })
    await tools.learn.answers(clips)
  }

  /** Files of sermons nobody tried again. */
  async function tidy(): Promise<void> {
    for (const name of await fs.readdir(tools.dir).catch(() => [] as string[])) {
      const path = join(tools.dir, name)
      const stat = await fs.stat(path).catch(() => null)
      if (stat && Date.now() - stat.mtimeMs > KEEP_MS) await fs.rm(path, { recursive: true, force: true })
    }
  }

  // ---------- Asking ----------

  async function work(): Promise<void> {
    for (;;) {
      const site = tools.site.read()
      if (!site || stopped) return
      try {
        const next = await call<{ sermon: Sermon | null; every: number }>(site, 'POST', '/api/computer/next', {
          json: { version: tools.version, name: await tools.name() }, once: true
        })
        every = Math.max(10, next.every || 30) * SECOND
        if (next.sermon) {
          await clip(site, next.sermon)
          continue
        }
        if (Date.now() - learnedAt > LEARN_EVERY_MS) {
          await learn(site)
          await tidy()
        }
      } catch (err) {
        // Let go of from the page's Settings: it's connected again the next time the page opens Cutalong.
        // One that connected again meanwhile has a new key, and keeps it.
        if (err instanceof Disconnected) {
          if (tools.site.read()?.token === site.token) tools.site.save(null)
        }
        else if (!(err instanceof Offline)) tools.log('asking for a sermon failed:', err)
      }
      return
    }
  }

  function wake(): Promise<void> {
    if (timer) clearTimeout(timer)
    timer = null
    running ??= work().finally(() => {
      running = null
      if (!stopped && tools.site.read()) timer = setTimeout(() => void wake(), every)
    })
    return running
  }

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
    await running?.catch(() => undefined)
    void wake()
    return true
  }

  return {
    opened,
    wake,
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
    }
  }
}
