import { createCanvas, type Canvas } from '@napi-rs/canvas'
import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, promises as fs } from 'fs'
import { join } from 'path'
import type { Cut, Piece, Resolved, Source } from '../shared/edit'
import type { DrawResources, FaceSample } from '../shared/motion'
import { stageCube, type StageColour } from '../shared/stage/colour'
import { faceOnPage, placeSpeaker, speakerTrack, type FaceAt, type Run } from '../shared/stage/place'
import { PAGE, stageStyle, type StageStyle } from '../shared/stage/styles'
import { outputRate } from '../shared/fx/apply'
import { FramePipe } from './frame-pipe'

/**
 * A speaker cut out of the recording and stood on a page of their own (shared/stage): the Mac's Vision helper cuts them
 * out of every frame the clip plays (vision.swift --stage) and lays them on the page, which the export then plays as
 * another camera on the same take, so the words and the sound stay the recording's own. Where they are is kept beside
 * it, for the words that go behind them.
 */

export interface StagePlate {
  path: string
  matte: string
  /** Where in the recording the files start, and how long they run. */
  offsetSec: number
  durationSec: number
  fps: number
  /** The recording it was made from. */
  of: string
  /** The speaker's face on the page, on the output's clock. */
  faces: FaceSample[]
}

export interface StageTools {
  ffmpeg: string
  /** The Mac's Vision helper. */
  vision: string
  /** Where made pages are kept, by what they were made from. */
  dir: string
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

/** A look round each end, for a frame either side of a cut. */
const ROUND = 0.4
const FACES_HZ = 15

function once(bin: string, args: string[], onLine?: (line: string) => void, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { signal })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d.toString()))
    child.stderr.on('data', (d) => {
      const text: string = d.toString()
      err = (err + text).slice(-2000)
      if (onLine) for (const line of text.split('\n')) if (line) onLine(line)
    })
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').pop() || `the helper stopped with ${code}`))))
  })
}

/** Once more when it fails: the system's own video reader is now and then not ready the first time it is asked. */
async function run(bin: string, args: string[], onLine?: (line: string) => void, signal?: AbortSignal): Promise<string> {
  try {
    return await once(bin, args, onLine, signal)
  } catch (e) {
    if (signal?.aborted) throw e
    await new Promise((r) => setTimeout(r, 1000))
    return once(bin, args, onLine, signal)
  }
}

/** What a piece shows of its recording. */
const span = (p: Piece): Run => (p.picture ? { from: p.picture.srcStart, to: p.picture.srcEnd } : { from: p.srcStart, to: p.srcEnd })

/** The stretches that play, one after another, two that run straight on made one. */
export function stageRuns(resolved: Resolved): Run[] {
  const runs: Run[] = []
  for (const p of resolved.pieces) {
    const s = span(p)
    const last = runs[runs.length - 1]
    if (last && Math.abs(s.from - last.to) < 0.06) last.to = Math.max(last.to, s.to)
    else runs.push({ ...s })
  }
  return runs
}

/** Cells across and down the page that say where the speaker is: 20 page pixels each. */
const GRID = { cols: 54, rows: 96 } as const

/** Where the speaker is in every frame of the page, small: GRID's cells a byte each, frame after frame. */
async function bodies(ffmpeg: string, matte: string, kept: string, signal?: AbortSignal): Promise<Uint8Array> {
  if (!existsSync(kept)) {
    await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', matte, '-vf', `scale=${GRID.cols}:${GRID.rows}:flags=area:in_range=tv:out_range=pc,format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'gray', kept], undefined, signal)
  }
  return fs.readFile(kept)
}

/** The recording a cut stands on a page, when all of it is one recording played straight. */
export function stagedSource(cut: Pick<Cut, 'aspect'>, resolved: Resolved, sources: Source[]): Source | null {
  const id = resolved.pieces[0]?.source
  if (!id || cut.aspect !== 'vertical') return null
  if (resolved.pieces.some((p) => p.source !== id || p.reverse || p.steps || p.hold !== undefined)) return null
  return sources.find((s) => s.id === id) ?? null
}

async function save(canvas: Canvas, path: string): Promise<string> {
  await fs.writeFile(path, await canvas.encode('png'))
  return path
}

/** The page itself, and what is laid over the room, over everything and round the speaker, as pictures. */
async function drawPage(style: StageStyle, dir: string): Promise<{ backdrop: string; shade?: string; over?: string; clip?: string }> {
  const { width, height } = PAGE
  const page = createCanvas(width, height)
  const c = page.getContext('2d')
  c.fillStyle = style.ground.color
  c.fillRect(0, 0, width, height)
  const out: { backdrop: string; shade?: string; over?: string; clip?: string } = { backdrop: await save(page, join(dir, 'page.png')) }
  if (style.room) {
    // Where the speaker may show: in the room's window.
    const mask = createCanvas(width, height)
    const m = mask.getContext('2d')
    m.fillStyle = '#000000'
    m.fillRect(0, 0, width, height)
    m.fillStyle = '#FFFFFF'
    m.beginPath()
    m.rect(style.room.x, style.room.y, style.room.w, style.room.h)
    m.fill()
    out.clip = await save(mask, join(dir, 'clip.png'))
  }
  if (style.room) {
    const { x, y, w, h } = style.room
    const whole = h >= height
    // The room falls away at its sides and foot, and the speaker comes up out of the dark with it.
    const shade = createCanvas(width, height)
    const s = shade.getContext('2d')
    const round = s.createRadialGradient(x + w * 0.5, y + h * 0.42, h * 0.3, x + w * 0.5, y + h * 0.5, h * 0.86)
    round.addColorStop(0, 'rgba(0,0,0,0)')
    round.addColorStop(1, `rgba(0,0,0,${whole ? 0.22 : 0.72})`)
    s.fillStyle = round
    s.fillRect(x, y, w, h)
    if (style.room.above && style.room.above > 100) {
      // Deeper toward the top, where white words stand on it.
      const sky = s.createLinearGradient(0, y, 0, y + h * 0.42)
      sky.addColorStop(0, 'rgba(0,8,14,0.34)')
      sky.addColorStop(1, 'rgba(0,8,14,0)')
      s.fillStyle = sky
      s.fillRect(x, y, w, h * 0.42)
    }
    out.shade = await save(shade, join(dir, 'shade.png'))
    const over = createCanvas(width, height)
    const o = over.getContext('2d')
    // Words on their chest want it darker from there down; words over their head only want the foot of it gone.
    const top = y + h * (whole ? 0.4 : 0.7)
    const foot = o.createLinearGradient(0, top, 0, y + h)
    foot.addColorStop(0, 'rgba(0,0,0,0)')
    if (whole) foot.addColorStop(0.3, `rgba(0,0,0,${style.room.chest ?? 0})`)
    foot.addColorStop(1, `rgba(0,0,0,${whole ? 0.62 : 0.78})`)
    o.fillStyle = foot
    o.fillRect(x, top, w, y + h - top + 1)
    out.over = await save(over, join(dir, 'over.png'))
  }
  return out
}

export interface StageAsk {
  style: string
  /** Rows of the recording from here down never show, as a share of its height: the heads in front of a stage. */
  floor?: number
  /** How much of the stage's coloured light is on the speaker, 0 to 1. */
  light?: number
  /** Bars of words on the recording itself: from and to in its seconds, and where each starts, as a share of its height. */
  bars?: { from: number; to: number; top: number }[]
}

/** Made pages kept, the ones used last: each is 150 MB or so, and a sermon makes ten of them. */
const PAGES_KEPT = 4

/** Clears away the pages used longest ago, down to that many. */
export async function clearPages(dir: string, keep = PAGES_KEPT): Promise<void> {
  const names = await fs.readdir(dir).catch(() => [])
  const pages: { path: string; used: number }[] = []
  for (const name of names) {
    // Only folders this made, by the name it gives them.
    if (!/^[0-9a-f]{20}$/.test(name)) continue
    const path = join(dir, name)
    const stat = await fs.stat(path).catch(() => null)
    if (stat?.isDirectory()) pages.push({ path, used: stat.mtimeMs })
  }
  pages.sort((a, b) => b.used - a.used)
  for (const page of pages.slice(keep)) await fs.rm(page.path, { recursive: true, force: true }).catch(() => undefined)
}

/** Makes the page a cut plays on, or finds the one made for it before. Null where it cannot be made. */
export async function makeStage(ask: StageAsk, cut: Cut, resolved: Resolved, sources: Source[], tools: StageTools): Promise<StagePlate | null> {
  const style = stageStyle(ask.style)
  const source = stagedSource(cut, resolved, sources)
  if (!style || !source || process.platform !== 'darwin' || !existsSync(tools.vision)) return null
  const runs = stageRuns(resolved)
  const from = Math.max(0, Math.min(...runs.map((r) => r.from)) - ROUND)
  const to = Math.min(source.durationSec, Math.max(...runs.map((r) => r.to)) + ROUND)
  const rate = outputRate(source.fps)
  const fps = rate > 31 ? rate / 2 : rate
  const found = JSON.parse(await run(tools.vision, ['--faces', source.path, from.toFixed(3), (to - from).toFixed(3), String(FACES_HZ)], undefined, tools.signal)) as FaceAt[]
  const size = { width: source.width, height: source.height }
  const track = speakerTrack(found.map((s) => ({ ...s, t: from + s.t })), size, runs)
  if (track.length < 4) return null
  const floor = Math.round(size.height * (ask.floor ?? 1))
  const place = placeSpeaker({ track, runs, style, size, floor, bars: ask.bars?.map((b) => ({ ...b, top: b.top * size.height })) })
  const light = ask.light ?? 1
  const stat = await fs.stat(source.path)
  const { speaker, room, ground } = style
  const made = {
    v: 13, path: source.path, size: stat.size, at: Math.round(stat.mtimeMs), speaker, room, ground, floor, light, fps, from, to,
    runs: runs.map((r) => [r.from.toFixed(3), r.to.toFixed(3)]),
    place: place.map((p) => [p.t.toFixed(3), p.x.toFixed(2), p.y.toFixed(2), p.k.toFixed(4)])
  }
  const key = createHash('sha1').update(JSON.stringify(made)).digest('hex').slice(0, 20)
  const dir = join(tools.dir, key)
  const path = join(dir, 'page.mp4')
  const matte = join(dir, 'matte.mp4')
  const done = join(dir, 'done')
  await fs.mkdir(dir, { recursive: true })
  // Used now, whether it was made before or is about to be.
  await fs.utimes(dir, new Date(), new Date()).catch(() => undefined)
  await clearPages(tools.dir)
  if (!existsSync(done)) {
    const drawn = await drawPage(style, dir)
    const cube = async (name: string, colour: StageColour, edge = false): Promise<string> => {
      const file = join(dir, `${name}.cube`)
      await fs.writeFile(file, Buffer.from(stageCube(colour, light, edge).buffer))
      return file
    }
    const colour = style.speaker.colour
    const spec = {
      video: source.path, out: path, matte, width: PAGE.width, height: PAGE.height, fps, offset: from, duration: to - from,
      runs, place, faces: track.flatMap((p, i) => [...(p.cut && i > 0 ? [{ t: p.t - 0.002, x: track[i - 1].cx, y: track[i - 1].cy, h: track[i - 1].h }] : []), { t: p.t, x: p.cx, y: p.cy, h: p.h }]), backdrop: drawn.backdrop, shade: drawn.shade, over: drawn.over, clip: drawn.clip,
      ...(style.room ? { room: [style.room.x, style.room.y, style.room.w, style.room.h], roomCube: await cube('room', style.room.colour), roomBlur: style.room.blur, roomAbove: style.room.above ?? 0 } : {}),
      cube: await cube('them', colour), edgeCube: await cube('edge', colour, true), coldCube: await cube('cold', 'cold'), whole: !style.room, floor, shadow: style.speaker.shadow, sharpen: 0.35
    }
    const file = join(dir, 'spec.json')
    await fs.writeFile(file, JSON.stringify(spec))
    await run(tools.vision, ['--stage', file], (line) => {
      const m = /frame (\d+) of (\d+)/.exec(line)
      if (m) tools.onProgress?.(Number(m[1]) / Number(m[2]))
    }, tools.signal)
    await fs.writeFile(done, '')
  }
  // Their face through the video and all the room they take, for the words to keep off and go behind.
  const taken = await bodies(tools.ffmpeg, matte, join(dir, 'bodies.gray'), tools.signal)
  const faces: FaceSample[] = []
  for (const p of resolved.pieces) {
    const s = span(p)
    const out = p.picture ? { from: p.picture.outStart, to: p.picture.outEnd } : { from: p.outStart, to: p.outEnd }
    const steps = Math.max(1, Math.round((out.to - out.from) * 6))
    for (let i = 0; i <= steps; i++) {
      // Inside its own piece, so a face from the other side of a cut is never read here.
      const f = Math.min(0.999, Math.max(0.001, i / steps))
      const t = s.from + (s.to - s.from) * f
      const face = faceOnPage(track, place, t)
      const n = Math.round((t - from) * fps)
      const cells = taken.subarray(n * GRID.cols * GRID.rows, (n + 1) * GRID.cols * GRID.rows)
      if (face) faces.push({ t: out.from + (out.to - out.from) * f, faces: [face], ...(cells.length === GRID.cols * GRID.rows ? { body: { ...GRID, on: cells } } : {}) })
    }
  }
  return { path, matte, offsetSec: from, durationSec: to - from, fps, of: source.id, faces }
}

const STAGE_ID = 'stage'

/**
 * The cut played on its page: the page as another camera on the recording, shown whole for every beat, with what only
 * meant something to the recording's own picture (its crop, its grade, its punch-ins) left off.
 */
export function onStage<S extends Source>(cut: Cut, sources: S[], plate: StagePlate): { cut: Cut; sources: S[] } {
  const first = sources.find((s) => s.id === plate.of) as S
  const page = { ...first, id: STAGE_ID, path: plate.path, width: PAGE.width, height: PAGE.height, fps: plate.fps, durationSec: plate.durationSec, hasAudio: false, color: undefined, subject: undefined } as unknown as S
  const { look: _look, box: _box, operator: _camera, ...rest } = cut
  return {
    cut: {
      ...rest,
      reframe: false,
      punchJumps: false,
      // Its words are the hook too: a title over the page would be one thing too many.
      motion: cut.motion.filter((m) => m.kind !== 'banner'),
      angles: [...(cut.angles ?? []), { source: STAGE_ID, of: plate.of, offsetSec: -plate.offsetSec }],
      beats: cut.beats.map((b) => {
        const { zoomAt: _at, framing: _framing, ...treatment } = b.treatment
        return { ...b, treatment: { ...treatment, frame: 'speaker', zoom: 1, bw: false, angle: { source: STAGE_ID, layout: 'full' } } }
      })
    } as Cut,
    // The export runs at its first recording's rate: the page's.
    sources: [...sources.map((s) => (s.id === plate.of ? { ...s, fps: plate.fps } : s)), page]
  }
}

/** Frames taken one at a time, each before it is drawn. */
export interface MatteFrames {
  prepare(t: number): Promise<void>
  mattes: NonNullable<DrawResources['mattes']>
  close(): void
}

/** The frame of the page the export shows at a moment of the clip. A join in the middle of a frame is cut on the nearest whole one. */
export function pageFrameAt(plate: Pick<StagePlate, 'fps' | 'offsetSec'>, resolved: Pick<Resolved, 'pieces'>, t: number): number | null {
  const { pieces } = resolved
  if (pieces.length === 0) return null
  const u = t + 0.5 / plate.fps + 1e-6
  const piece = pieces.find((p) => u >= p.outStart && u < p.outEnd) ?? (u < pieces[0].outStart ? pieces[0] : pieces[pieces.length - 1])
  return Math.max(0, Math.round((piece.srcStart + (t - piece.outStart) - plate.offsetSec) * plate.fps))
}

/** Where the speaker is on the page, read in step with the frames being drawn, frame for frame with the page itself. */
export function stageMattes(ffmpeg: string, plate: StagePlate, resolved: Resolved, size: { width: number; height: number }): MatteFrames {
  const canvas = createCanvas(size.width, size.height)
  const ctx = canvas.getContext('2d')
  const picture = ctx.createImageData(size.width, size.height)
  let pipe: FramePipe | null = null
  let at = -1
  let stop = (): void => undefined
  const open = (n: number): void => {
    stop()
    const child = spawn(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-ss', ((n - 0.25) / plate.fps > 0 ? (n - 0.25) / plate.fps : 0).toFixed(5), '-i', plate.matte,
      '-vf', `scale=${size.width}:${size.height}:in_range=tv:out_range=pc,format=gray`, '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'
    ])
    child.stderr.resume()
    pipe = new FramePipe(child.stdout, size.width * size.height)
    at = n - 1
    stop = () => child.kill()
  }
  return {
    async prepare(t) {
      const n = pageFrameAt(plate, resolved, t)
      if (n === null || n === at) return
      if (!pipe || n < at || n - at > 90) open(n)
      let frame: Uint8Array | null = null
      while (at < n) {
        const next = await (pipe as unknown as FramePipe).next()
        at++
        if (!next) break
        frame = next
      }
      if (!frame) return
      for (let i = 0; i < frame.length; i++) picture.data[i * 4 + 3] = frame[i]
      ctx.putImageData(picture, 0, 0)
    },
    mattes: (from) => (from === 'person' ? (canvas as unknown as CanvasImageSource) : null),
    close: () => stop()
  }
}
