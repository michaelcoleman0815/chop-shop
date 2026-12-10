import type { FacesReading } from '../shared/faces-reading'
import { readStreamLayout, type FaceTuple, type StreamLayout } from '../shared/stream/layout'
import { joinBytes, platform } from './platform'

/**
 * Where the streamer's camera sits in a recording of a game or a stream (shared/stream/layout), read from small
 * grey frames taken through it and the faces the picture reading already found. Each frame is its own short
 * ffmpeg run that seeks to its moment, so a three-hour stream is read in seconds, not decoded whole.
 *
 * Nothing leaves the machine: it is ffmpeg reading the file.
 */

/** The size frames are read at, in pixels: enough for a camera's edge, small enough to be quick. */
export const LAYOUT_W = 640
export const LAYOUT_H = 360
/** How many frames are read through the recording. */
const FRAMES = 40
/** How many ffmpeg runs at once. */
const AT_ONCE = 4

/**
 * The moments frames are taken at: evenly through a stretch of the recording, clear of its first and last
 * seconds when it is the whole of it. A stream changes scenes (a bigger camera in the menus than in play), so a
 * clip's camera is read over the clip itself.
 */
export function layoutMoments(startSec: number, endSec: number, count = FRAMES): number[] {
  const span = endSec - startSec
  if (!(span > 0)) return []
  const lead = startSec <= 0.01 ? Math.min(5, span * 0.05) : 0
  const inside = Math.max(0, span - lead * 2)
  const n = Math.max(1, Math.min(count, Math.floor(span)))
  return Array.from({ length: n }, (_, i) => startSec + lead + (inside * (i + 0.5)) / n)
}

/** One frame at a moment as grey pixels, or null when the recording has none there. */
async function greyFrameAt(ffmpeg: string, path: string, sec: number, signal?: AbortSignal): Promise<Uint8Array | null> {
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-ss',
    sec.toFixed(3),
    '-i',
    path,
    '-an',
    '-frames:v',
    '1',
    '-vf',
    `scale=${LAYOUT_W}:${LAYOUT_H}:flags=area,format=gray`,
    '-f',
    'rawvideo',
    '-pix_fmt',
    'gray',
    '-'
  ]
  const chunks: Uint8Array[] = []
  const r = await platform().run(ffmpeg, args, { signal, onBytes: (d) => chunks.push(d) })
  if (r.code !== 0) return null
  const all = joinBytes(chunks)
  return all.length >= LAYOUT_W * LAYOUT_H ? new Uint8Array(all.subarray(0, LAYOUT_W * LAYOUT_H)) : null
}

/** The faces read nearest each moment, as the layout reader takes them. */
export function facesAt(faces: FacesReading | null | undefined, moments: number[]): FaceTuple[][] {
  if (!faces || faces.samples.length === 0) return moments.map(() => [])
  return moments.map((t) => {
    let near = faces.samples[0]
    for (const s of faces.samples) if (Math.abs(s.t - t) < Math.abs(near.t - t)) near = s
    return Math.abs(near.t - t) <= faces.everySec * 1.5 ? (near.faces as FaceTuple[]) : []
  })
}

/** Faces at a moment of a recording, as [x, y, w, h] shares of the frame: the face finder at that moment. */
export type FacesAtMoment = (sec: number) => Promise<FaceTuple[]>

/**
 * The layout of a stretch of a recording: its camera's box, or none. Faces come from a reading of the whole picture already
 * made (every sample counts, so a face that comes and goes is counted fairly), or are found at each frame read.
 */
export async function readLayout(
  ffmpeg: string,
  path: string,
  span: { startSec: number; endSec: number },
  faces: FacesReading | FacesAtMoment | null | undefined,
  signal?: AbortSignal
): Promise<StreamLayout | null> {
  const moments = layoutMoments(span.startSec, span.endSec)
  if (moments.length < 4) return null
  const frames: (Uint8Array | null)[] = new Array(moments.length).fill(null)
  const found: FaceTuple[][] = moments.map(() => [])
  const find = typeof faces === 'function' ? faces : null
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < moments.length) {
      const i = next++
      frames[i] = await greyFrameAt(ffmpeg, path, moments[i], signal)
      if (find && frames[i]) found[i] = await find(moments[i]).catch(() => [])
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  const got = frames.filter((f): f is Uint8Array => f !== null)
  if (got.length < 4) return null
  const samples = find
    ? found.filter((_, i) => frames[i] !== null)
    : faces && typeof faces !== 'function'
      ? faces.samples.filter((s) => s.t >= span.startSec - 1 && s.t <= span.endSec + 1).map((s) => s.faces as FaceTuple[])
      : []
  return readStreamLayout({ width: LAYOUT_W, height: LAYOUT_H, frames: got }, samples)
}
