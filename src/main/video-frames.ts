import { createCanvas, ImageData, type Canvas } from '@napi-rs/canvas'
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import type { VideoLayer } from '../shared/motion/types'
import { colorConversion, hasZscale, type ColorEncoding } from './intake'
import { FramePipe } from './frame-pipe'

/**
 * Video clips' frames for the export's compositor: each clip decoded by
 * ffmpeg at the output's frame rate, from where it starts in its file and at
 * its speed, as raw RGBA, and read in step with the frames being drawn. The
 * compositor draws synchronously, so `prepare` reads ahead to the moment
 * about to be drawn and `frame` hands back what was read.
 */

export interface VideoFacts {
  width: number
  height: number
  hasAudio: boolean
}

/** What ffmpeg says of a file when asked to open it with nothing to do. */
function report(ffmpeg: string, path: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-i', path])
    let err = ''
    child.stderr.on('data', (d) => (err += d.toString()))
    child.on('close', () => resolve(err))
    child.on('error', () => resolve(''))
  })
}

/**
 * How a file's picture is encoded, from ffmpeg's report of its video stream: a Pixel's or an iPhone's HDR clip is
 * HLG ("arib-std-b67") or PQ ("smpte2084"), anything else ordinary video.
 */
export function colorFromReport(text: string): ColorEncoding {
  const video = /Stream #[^\n]*Video:[^\n]*/.exec(text)?.[0] ?? ''
  return /arib-std-b67/.test(video) ? 'hlg' : /smpte2084/.test(video) ? 'pq' : 'sdr'
}

/** A file's picture size as it plays (turned the way its rotation says) and whether it has sound. */
export async function videoFacts(ffmpeg: string, path: string): Promise<VideoFacts | null> {
  const text = await report(ffmpeg, path)
  const video = /Stream #[^\n]*Video:[^\n]*?\b(\d{2,5})x(\d{2,5})\b/.exec(text)
  if (!video) return null
  const turned = /displaymatrix: rotation of (-?[\d.]+) degrees/.exec(text) ?? /\brotate\s*:\s*(-?\d+)/.exec(text)
  const quarter = turned ? Math.round(Math.abs(Number(turned[1])) / 90) % 2 === 1 : false
  const w = Number(video[1])
  const h = Number(video[2])
  return { width: quarter ? h : w, height: quarter ? w : h, hasAudio: /Stream #[^\n]*Audio:/.test(text) }
}

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)

/**
 * The size to decode a clip at: big enough to fill the frame (its keys may
 * scale it up), never bigger than the file itself.
 */
export function decodeSize(file: { width: number; height: number }, frame: { width: number; height: number }): { width: number; height: number } {
  const k = Math.min(1, Math.max(frame.width / file.width, frame.height / file.height))
  return { width: even(file.width * k), height: even(file.height * k) }
}

/**
 * ffmpeg's arguments for a clip's frames from `local` seconds into it, at `fps`, as raw RGBA. An HDR clip is converted
 * first (`convert`, intake's colorConversion), as a recording or a cutaway is: read as ordinary video, a phone's HLG
 * comes out flat and grey, which beside an ordinary clip makes a camera comparison unfair.
 */
export function decodeArgs(
  layer: VideoLayer,
  local: number,
  fps: number,
  size: { width: number; height: number },
  convert: string | null = null
): string[] {
  const speed = layer.speed ?? 1
  const from = Math.max(0, layer.in + local * speed)
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-ss',
    from.toFixed(3),
    '-i',
    layer.src,
    '-an',
    '-vf',
    `${convert ? `${convert},` : ''}setpts=(PTS-STARTPTS)/${speed},fps=${fps},scale=${size.width}:${size.height}:flags=bicubic,format=rgba`,
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    'pipe:1'
  ]
}

/** One clip being read: frames come off ffmpeg's pipe one at a time. */
class Reader {
  /** The clip's frame index the next frame read will be. */
  next: number
  private readonly child: ChildProcessWithoutNullStreams
  private readonly pipe: FramePipe
  readonly canvas: Canvas
  shown = false

  constructor(
    ffmpeg: string,
    layer: VideoLayer,
    first: number,
    fps: number,
    readonly size: { width: number; height: number },
    convert: string | null
  ) {
    this.next = first
    this.canvas = createCanvas(size.width, size.height)
    this.child = spawn(ffmpeg, decodeArgs(layer, first / fps, fps, size, convert)) as ChildProcessWithoutNullStreams
    this.pipe = new FramePipe(this.child.stdout, size.width * size.height * 4)
    this.child.on('error', () => this.pipe.end())
    this.child.stderr.on('data', () => undefined)
  }

  /** The next frame's bytes, or null once the file has none left. */
  private async read(): Promise<Buffer | null> {
    const frame = await this.pipe.next()
    if (frame) this.next++
    return frame
  }

  /** Reads up to frame `index` and shows it; past the file's end the last frame holds. */
  async advance(index: number): Promise<void> {
    let frame: Buffer | null = null
    while (this.next <= index) {
      const f = await this.read()
      if (!f) break
      frame = f
    }
    if (frame) {
      const ctx = this.canvas.getContext('2d')
      ctx.putImageData(new ImageData(new Uint8ClampedArray(frame.buffer, frame.byteOffset, frame.byteLength), this.size.width, this.size.height), 0, 0)
      this.shown = true
    }
  }

  close(): void {
    this.pipe.close()
    if (this.child.exitCode === null) this.child.kill()
  }
}

/** Reads more than this many frames ahead and it is quicker to start the clip again from there. */
const JUMP_FRAMES = 90

export interface VideoFrames {
  /** Reads every video layer on screen at `t` to its frame for `t`. */
  prepare(t: number, layers: VideoLayer[]): Promise<void>
  /** The frame `prepare` read for a layer. */
  frame(layer: VideoLayer, local: number): CanvasImageSource | null
  close(): void
}

/** Frames for the video layers of an export, at `fps`, decoded at sizes fit for `frame`. */
export function videoFrames(ffmpeg: string, fps: number, sizes: Map<string, { width: number; height: number }>): VideoFrames {
  const readers = new Map<VideoLayer, Reader>()
  // Each file's colour conversion, asked once: null for ordinary video.
  const converts = new Map<string, Promise<string | null>>()
  const convertOf = (src: string): Promise<string | null> => {
    let hit = converts.get(src)
    if (!hit) {
      hit = report(ffmpeg, src).then(async (text) => colorConversion(colorFromReport(text), await hasZscale(ffmpeg)))
      converts.set(src, hit)
    }
    return hit
  }
  return {
    async prepare(t, layers) {
      for (const layer of layers) {
        if (t < layer.start || t >= layer.end) {
          const r = readers.get(layer)
          if (r) {
            r.close()
            readers.delete(layer)
          }
          continue
        }
        const size = sizes.get(layer.src)
        if (!size) continue
        const index = Math.max(0, Math.round((t - layer.start) * fps))
        let r = readers.get(layer)
        if (r && (index < r.next - 1 || index - r.next > JUMP_FRAMES)) {
          r.close()
          r = undefined
        }
        if (!r) {
          r = new Reader(ffmpeg, layer, index, fps, size, await convertOf(layer.src))
          readers.set(layer, r)
        }
        await r.advance(index)
      }
    },
    frame(layer) {
      const r = readers.get(layer)
      return r?.shown ? (r.canvas as unknown as CanvasImageSource) : null
    },
    close() {
      for (const r of readers.values()) r.close()
      readers.clear()
    }
  }
}
