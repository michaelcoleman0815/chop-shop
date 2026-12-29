import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas'
import { spawn } from 'child_process'
import { existsSync, promises as fs } from 'fs'
import { join } from 'path'
import {
  activeSpans,
  MOTION_FONTS,
  renderFrame,
  shutterFor,
  type DrawResources,
  type IconNode,
  type Layer,
  type LogoMark,
  type MotionScene,
  type Scene3DLayer,
  type Size,
  type VideoLayer
} from '../shared/motion'
import type { BaseFrames } from './base-frames'
import { decodeSize, videoFacts, videoFrames, type VideoFrames } from './video-frames'
import type { Scene3DFrames } from './three-render'
import { frameRate, frameSize, type OverlaySpan } from './cut-render'
import { mapResourcesFor, usesMap } from './map-data'
import { sceneForCut, type CutMotionInput } from './motion-scene'
import type { MapResources } from '../shared/maps'
import type { CutoutTrack } from '../shared/fx'
import { drawsBehind } from '../shared/tracks/mattes'
import { stageMattes, type MatteFrames } from './stage'
import { exportMattes } from './matte-cutouts'

/**
 * Motion graphics for the export: the same scene the editor draws, painted
 * frame by frame on Skia through @napi-rs/canvas at the output's size and
 * frame rate, and piped as raw RGBA into ffmpeg.
 *
 * Only the stretches where something is on screen are drawn. Each becomes a
 * short PNG-in-QuickTime file with straight alpha (getImageData's pixels,
 * not the canvas's premultiplied ones, which composite wrongly in YUV), and
 * cut-render overlays them in its final pass. PNG rather than QuickTime
 * Animation: as lossless, but a third the size where a graphic holds video
 * (two phone clips side by side ran 116 MB a second as Animation, 39 as PNG),
 * so a comparison's spans fit on a nearly full disk. No Electron imports: the
 * binary, the fonts folder and the work folder arrive as arguments.
 */

/** Overlay inputs the final pass takes at most; more spans than this are merged. */
const MAX_OVERLAYS = 12

let registered: string | null = null

/** Registers the bundled faces with Skia once. Returns the families that were missing. */
export function registerMotionFonts(dir: string | null): string[] {
  if (!dir) return MOTION_FONTS.map((f) => f.family)
  const missing: string[] = []
  if (registered === dir) return missing
  for (const f of MOTION_FONTS) {
    const file = join(dir, f.file)
    if (!existsSync(file) || !GlobalFonts.registerFromPath(file, f.family)) missing.push(f.family)
  }
  registered = dir
  if (missing.length) console.warn(`[motion] fonts missing from ${dir}: ${missing.join(', ')}`)
  return missing
}

export interface MotionRenderOptions {
  ffmpeg: string
  workDir: string
  /** The output's pixels and frame rate. */
  width: number
  height: number
  fps: number
  /** The full-size frame the scene was laid out in. */
  design: Size
  duration: number
  fontsDir: string | null
  /** Image layers' asset ids and their files. */
  images?: Map<string, string>
  icons?: (name: string) => IconNode[] | undefined
  logos?: (slug: string) => LogoMark | undefined
  /** Map data and satellite tiles, for map graphics. */
  map?: MapResources
  /** Video clips' frames, for the layer tracks' video layers (main/video-frames). */
  video?: VideoFrames
  /** The person and objects as mattes, from the cut-outs (main/matte-cutouts), for layers cut to them or drawn behind the person. */
  mattes?: DrawResources['mattes']
  /** The speaker on their page, read a frame at a time in step with the drawing (main/stage), instead. */
  stage?: MatteFrames
  /** 3D clips' frames, for the layer tracks' 3D layers (main/three-render). */
  scene3d?: Scene3DFrames
  /** The overlay files' names start with this: "motion" unless said. */
  prefix?: string
  /** The stretches to draw, instead of every stretch something is on screen. */
  spans?: { start: number; end: number }[]
  /** The edit's own picture for each frame drawn, laid under the layers (main/base-frames). */
  base?: BaseFrames
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

/** Every video layer, inside groups too. */
function videoLayersOf(layers: Layer[], out: VideoLayer[] = []): VideoLayer[] {
  for (const l of layers) {
    if (l.kind === 'video') out.push(l)
    else if (l.kind === 'group') videoLayersOf(l.children, out)
  }
  return out
}

/** Every 3D layer, inside groups too. */
function scene3dLayersOf(layers: Layer[], out: Scene3DLayer[] = []): Scene3DLayer[] {
  for (const l of layers) {
    if (l.kind === '3d') out.push(l)
    else if (l.kind === 'group') scene3dLayersOf(l.children, out)
  }
  return out
}

/** The stretches to draw, merged until there are few enough for the final pass. */
export function overlaySpans(layers: Layer[], duration: number, max = MAX_OVERLAYS): { start: number; end: number }[] {
  let gap = 0.25
  let spans = activeSpans(layers, duration, gap)
  while (spans.length > max) {
    gap *= 2
    spans = activeSpans(layers, duration, gap)
  }
  return spans
}

/** The pictures the layers draw: asset ids, and `file:` keys for the brand's own logos. */
export function assetIds(layers: Layer[], out = new Set<string>()): Set<string> {
  for (const l of layers) {
    if (l.kind === 'image' && l.asset) out.add(l.asset)
    if (l.kind === 'image' && l.file) out.add(`file:${l.file}`)
    if (l.kind === 'particles' && l.file) out.add(`file:${l.file}`)
    if (l.kind === 'group') assetIds(l.children, out)
  }
  return out
}

function usesIcons(layers: Layer[]): boolean {
  return layers.some((l) => (l.kind === 'image' && !!l.icon) || (l.kind === 'group' && usesIcons(l.children)))
}

function usesLogos(layers: Layer[]): boolean {
  return layers.some((l) => (l.kind === 'image' && !!l.logo) || (l.kind === 'group' && usesLogos(l.children)))
}

/** The output frames whose time falls inside each span, on the output's own grid. */
export function spanFrames(spans: { start: number; end: number }[], fps: number): { first: number; count: number }[] {
  return spans.map((s) => {
    const first = Math.ceil(s.start * fps - 1e-6)
    const last = Math.max(first, Math.ceil(s.end * fps - 1e-6) - 1)
    return { first, count: last - first + 1 }
  })
}

/** Draws every active stretch of the layers into its own overlay file. */
export async function renderMotion(layers: Layer[], opts: MotionRenderOptions): Promise<OverlaySpan[]> {
  const spans = opts.spans ?? overlaySpans(layers, opts.duration)
  if (spans.length === 0) return []
  registerMotionFonts(opts.fontsDir)
  await fs.mkdir(opts.workDir, { recursive: true })

  const images = new Map<string, CanvasImageSource>()
  for (const id of assetIds(layers)) {
    const path = id.startsWith('file:') ? id.slice(5) : opts.images?.get(id)
    // Pictures come from this computer. A link in their place is never fetched: the export makes no requests.
    if (!path || /^[a-z][a-z0-9+.-]*:\/\//i.test(path)) continue
    try {
      images.set(id, (await loadImage(path)) as unknown as CanvasImageSource)
    } catch (err) {
      console.warn(`[motion] could not load ${path}:`, err instanceof Error ? err.message : err)
    }
  }
  const resources: DrawResources = {
    images,
    icons: opts.icons,
    logos: opts.logos,
    map: opts.map,
    // Scratch canvases, for motion blur.
    createCanvas: (w, h) => createCanvas(w, h) as unknown as ReturnType<NonNullable<DrawResources['createCanvas']>>,
    // Everything that moves is blurred across half a frame, as a camera's 180-degree shutter sees it.
    shutter: shutterFor(opts.fps),
    ...(opts.video ? { video: (layer: VideoLayer, local: number) => opts.video?.frame(layer, local) ?? null } : {}),
    ...(opts.stage ? { mattes: opts.stage.mattes } : opts.mattes ? { mattes: opts.mattes } : {}),
    ...(opts.scene3d ? { scene3d: (layer: Scene3DLayer) => opts.scene3d?.frame(layer) ?? null } : {})
  }
  const videos = opts.video ? videoLayersOf(layers) : []
  const solids = opts.scene3d ? scene3dLayersOf(layers) : []

  const { width, height, fps } = opts
  const frames = spanFrames(spans, fps)
  const total = frames.reduce((n, f) => n + f.count, 0)
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D
  const out: OverlaySpan[] = []
  let done = 0

  try {
    for (let i = 0; i < spans.length; i++) {
      const { first, count } = frames[i]
      const path = join(opts.workDir, `${opts.prefix ?? 'motion'}-${String(i).padStart(3, '0')}.mov`)
      await encode(opts.ffmpeg, path, width, height, fps, opts.signal, async (write) => {
        for (let n = 0; n < count; n++) {
          const t = (first + n) / fps
          if (videos.length) await opts.video?.prepare(t, videos)
          await opts.stage?.prepare(t)
          // The picture under the layers, for blends and adjustments that work on it.
          if (opts.base) resources.base = (await opts.base.advance(first + n)) ? opts.base.canvas : null
          if (solids.length) await opts.scene3d?.prepare(t, solids)
          renderFrame(ctx, t, layers, opts.design, { width, height }, resources)
          const pixels = ctx.getImageData(0, 0, width, height).data
          await write(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength))
          done++
          if (done % 10 === 0) opts.onProgress?.(done / total)
        }
      })
      out.push({ path, startSec: first / fps, durationSec: count / fps })
    }
  } finally {
    opts.video?.close()
    opts.stage?.close()
    opts.scene3d?.close()
  }
  opts.onProgress?.(1)
  return out
}

/** Runs one ffmpeg encode fed raw RGBA frames on stdin, written by `feed`. */
function encode(
  ffmpeg: string,
  path: string,
  width: number,
  height: number,
  fps: number,
  signal: AbortSignal | undefined,
  feed: (write: (frame: Buffer) => Promise<void>) => Promise<void>
): Promise<void> {
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-s',
    `${width}x${height}`,
    '-r',
    String(fps),
    '-i',
    'pipe:0',
    '-c:v',
    'png',
    '-pix_fmt',
    'rgba',
    path
  ]
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { signal, stdio: ['pipe', 'ignore', 'pipe'] })
    let stderr = ''
    let failed: Error | null = null
    child.stderr.on('data', (d) => (stderr = (stderr + d.toString()).slice(-4000)))
    child.on('error', (err) => {
      failed = err
      reject(err)
    })
    child.on('close', (code) => {
      if (failed) return
      if (code === 0) resolve()
      else reject(new Error(stderr.trim().split('\n').slice(-4).join('\n') || `ffmpeg exited with ${code}`))
    })
    // A closed pipe surfaces through 'close' with ffmpeg's own message.
    child.stdin.on('error', () => undefined)
    const write = (frame: Buffer): Promise<void> =>
      new Promise((ok) => {
        if (failed || child.stdin.destroyed) return ok()
        if (child.stdin.write(frame)) ok()
        else child.stdin.once('drain', ok)
      })
    feed(write)
      .then(() => child.stdin.end())
      .catch((err) => {
        failed = err instanceof Error ? err : new Error(String(err))
        child.kill()
        reject(failed)
      })
  })
}

export { sceneForCut, subtitleCut, subtitlePass, type CutMotionInput } from './motion-scene'

/**
 * Renders a cut's graphics to overlay files for renderCut. Empty when the cut has none. What goes under the
 * captions (MotionScene.under: a page, a pop on the chest) is drawn into overlays of its own, for renderCut to lay
 * on before it burns the captions in; everything else goes on after them.
 */
export async function renderCutMotion(
  input: CutMotionInput & { /** The cut-outs made for graphics drawn behind the person (main/matte-cutouts). */ cutouts?: CutoutTrack[] }
): Promise<{ overlays: OverlaySpan[]; under: OverlaySpan[]; scene: MotionScene }> {
  const scene = sceneForCut(input)
  if (scene.layers.length === 0) return { overlays: [], under: [], scene }
  const first = input.sources.find((s) => s.id === input.resolved.pieces[0]?.source) ?? input.sources[0]
  const { width, height } = frameSize(input.cut.aspect, first, input.quality === 'preview')
  const images = new Map(input.assets.filter((a) => a.kind === 'image').map((a) => [a.id, a.path]))
  const below = new Set(scene.under)
  const passes = [
    { layers: scene.layers.filter((l) => !below.has(l)), dir: input.workDir },
    { layers: scene.under, dir: join(input.workDir, 'under') }
  ]
  const share = (n: number): number => (scene.layers.length ? n / scene.layers.length : 0)
  // Footage a graphic plays on a card (motion/templates/footage): its frames read as the layer tracks' are.
  const clips = videoLayersOf(scene.layers)
  const sizes = new Map<string, { width: number; height: number }>()
  for (const src of new Set(clips.map((l) => l.src))) {
    const facts = await videoFacts(input.ffmpeg, src)
    if (facts) sizes.set(src, decodeSize(facts, { width, height }))
  }
  const made: OverlaySpan[][] = []
  let done = 0
  for (const pass of passes) {
    if (pass.layers.length === 0) {
      made.push([])
      continue
    }
    const part = share(pass.layers.length)
    const before = done
    made.push(
      await renderMotion(pass.layers, {
        ffmpeg: input.ffmpeg,
        workDir: pass.dir,
        width,
        height,
        fps: frameRate(first.fps),
        design: scene.size,
        duration: scene.duration,
        fontsDir: input.fontsDir,
        images,
        icons: usesIcons(pass.layers) && input.icons ? await input.icons() : undefined,
        logos: usesLogos(pass.layers) && input.logos ? await input.logos() : undefined,
        map: usesMap(pass.layers)
          ? await mapResourcesFor(pass.layers, { design: scene.size, pixels: { width, height }, fps: frameRate(first.fps) })
          : undefined,
        ...(input.stage && pass.layers.some((l) => l.behind) ? { stage: stageMattes(input.ffmpeg, input.stage, input.resolved, { width, height }) } : {}),
        mattes: !input.stage && drawsBehind(pass.layers) ? await exportMattes(input.cut, input.resolved, input.sources, input.cutouts) : undefined,
        ...(videoLayersOf(pass.layers).length ? { video: videoFrames(input.ffmpeg, frameRate(first.fps), sizes) } : {}),
        onProgress: input.onProgress ? (f) => input.onProgress?.(before + f * part) : undefined,
        signal: input.signal
      })
    )
    done += part
  }
  return { overlays: made[0], under: made[1], scene }
}
