import { z } from 'zod'

/**
 * Where things sit in a recording of a game or a stream: the streamer's camera in its box over the game. A box
 * over a game is a rectangle whose edges stay put while the game under and around it moves, so the edges that
 * are there in most frames are found, and the rectangle around the face that most often has such edges on all
 * four sides is the camera's. A side may be the frame's own edge (a camera in a corner). Measured on Jynxzi's
 * Rainbow Six stream (docs/research/gaming-streaming.md): the camera bottom left, 33% of the width by 44% of the
 * height, its inner sides there in 40% and 70% of frames; recordings with no boxed camera (a full-screen game, an
 * avatar, friends' facecams cut in by an editor) score under 0.25 on their inner sides.
 *
 * Rectangles are shares of the frame, origin top left. A leaf module, so the edit's schema can hold a layout.
 */

const share = z.number().min(0).max(1)
export const RectSchema = z.object({ x: share, y: share, w: share, h: share })
/** A rectangle as shares of the frame, origin top left. */
export type Rect = z.infer<typeof RectSchema>

export const StreamLayoutSchema = z.object({
  /** The streamer's camera, boxed over the game; null where none was found. */
  cam: RectSchema.nullable(),
  /** The face's usual place inside the frame (not the box): where a crop of the camera centres. */
  face: RectSchema.nullable(),
  /** How sure the box is, 0 to 1: how often its inner sides are there. */
  score: z.number().min(0).max(1),
  /** The share of the frames read in which the face was in that place. */
  seen: z.number().min(0).max(1)
})
export type StreamLayout = z.infer<typeof StreamLayoutSchema>

/** Grey frames sampled through a recording, small, one byte a pixel, rows top to bottom. */
export interface GreyFrames {
  width: number
  height: number
  frames: Uint8Array[]
}

/** A face as [x, y, w, h] shares of the frame, as the Vision helper reads them (shared/faces-reading). */
export type FaceTuple = [number, number, number, number]

/** How much brighter or darker one pixel must be than its neighbour to count as an edge, of 255. */
const EDGE_STEP = 14
/** A side on the frame's own edge counts this much: a camera in a corner has two. */
const FRAME_SIDE = 0.55
/** Each inner side of a camera's box must be there in at least this share of frames. */
const MIN_SIDE = 0.3
/** And the box as a whole must score this much. */
const MIN_SCORE = 0.35
/** A face must be in its place in at least this share of the frames read to be the streamer's. */
const MIN_SEEN = 0.3
/**
 * A face seen less often than that, a hand or a microphone over it, still has its box where the box itself is beyond
 * doubt: A streamer's camera over their Discord on the news Short, their face found in 13 of 48 readings of 6 s, its
 * sides scoring 0.81 (9 December 2026).
 */
const RARELY_SEEN = 0.12
const SURE_SCORE = 0.6
/**
 * What a box must score to be believed from a few seconds of a clip alone (a cutaway's): a locked-off camera's own
 * set has edges that stay put too. Everett Collins on a stage scored 0.38 over 6 s, and the stage was split in two as
 * a stream; a real box is well over this.
 */
export const CLIP_SCORE = 0.5
/** A camera's box covers at most this share of the frame: more, and the camera is the picture. */
const MAX_AREA = 0.45
const MIN_AREA = 0.02

/** The face that stays in one place through most of a recording, with how often it is there; null when none does. */
export function usualFace(samples: FaceTuple[][], least = MIN_SEEN): { face: Rect; seen: number } | null {
  const read = samples.length
  if (read === 0) return null
  // Count each sample once per tenth of the frame its face centres fall in, then take the busiest.
  const counts = new Map<string, number>()
  const keyOf = (f: FaceTuple): string => `${Math.floor((f[0] + f[2] / 2) * 10)},${Math.floor((f[1] + f[3] / 2) * 10)}`
  for (const faces of samples) for (const k of new Set(faces.map(keyOf))) counts.set(k, (counts.get(k) ?? 0) + 1)
  let best: [string, number] | null = null
  for (const e of counts) if (!best || e[1] > best[1]) best = e
  if (!best) return null
  const [bx, by] = best[0].split(',').map((v) => (Number(v) + 0.5) / 10)
  const near: FaceTuple[] = []
  let seenIn = 0
  for (const faces of samples) {
    let pick: FaceTuple | null = null
    let d = Infinity
    for (const f of faces) {
      const dd = Math.hypot(f[0] + f[2] / 2 - bx, f[1] + f[3] / 2 - by)
      if (dd < 0.12 && dd < d) [pick, d] = [f, dd]
    }
    if (pick) {
      near.push(pick)
      seenIn += 1
    }
  }
  const seen = seenIn / read
  if (seen < least) return null
  const mid = (i: number): number => median(near.map((f) => f[i]))
  return { face: { x: mid(0), y: mid(1), w: mid(2), h: mid(3) }, seen }
}

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/**
 * How often each edge between neighbouring pixels is there through the frames: `across` between a pixel and the
 * one to its right (width - 1 a row), `down` between a pixel and the one under it (height - 1 rows).
 */
export function edgesThatStay(g: GreyFrames): { across: Float32Array; down: Float32Array } {
  const { width: w, height: h, frames } = g
  const across = new Float32Array(h * (w - 1))
  const down = new Float32Array((h - 1) * w)
  for (const f of frames) {
    for (let y = 0; y < h; y++) {
      const row = y * w
      for (let x = 0; x < w - 1; x++) if (Math.abs(f[row + x + 1] - f[row + x]) > EDGE_STEP) across[y * (w - 1) + x] += 1
      if (y < h - 1) for (let x = 0; x < w; x++) if (Math.abs(f[row + w + x] - f[row + x]) > EDGE_STEP) down[y * w + x] += 1
    }
  }
  const n = Math.max(1, frames.length)
  for (let i = 0; i < across.length; i++) across[i] /= n
  for (let i = 0; i < down.length; i++) down[i] /= n
  return { across, down }
}

/** The box around a face whose sides stay put, in pixels [left, top, right, bottom], with its score and sides'. */
function searchBox(
  g: GreyFrames,
  edges: { across: Float32Array; down: Float32Array },
  face: Rect
): { box: [number, number, number, number]; score: number; inner: number[] } | null {
  const { width: w, height: h } = g
  const { across, down } = edges
  // Sums along columns and rows, so a side's share is two lookups.
  const colSum = new Float32Array((w - 1) * (h + 1))
  for (let x = 0; x < w - 1; x++) for (let y = 0; y < h; y++) colSum[x * (h + 1) + y + 1] = colSum[x * (h + 1) + y] + across[y * (w - 1) + x]
  const rowSum = new Float32Array((h - 1) * (w + 1))
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w; x++) rowSum[y * (w + 1) + x + 1] = rowSum[y * (w + 1) + x] + down[y * w + x]
  const vert = (x: number, t: number, b: number): number => {
    if (x <= 0 || x >= w - 1) return FRAME_SIDE
    let best = 0
    for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 2, x + 1); xx++) {
      best = Math.max(best, (colSum[xx * (h + 1) + b] - colSum[xx * (h + 1) + t]) / Math.max(1, b - t))
    }
    return best
  }
  const horiz = (y: number, l: number, r: number): number => {
    if (y <= 0 || y >= h - 1) return FRAME_SIDE
    let best = 0
    for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 2, y + 1); yy++) {
      best = Math.max(best, (rowSum[yy * (w + 1) + r] - rowSum[yy * (w + 1) + l]) / Math.max(1, r - l))
    }
    return best
  }
  const sides = (b: number[]): number[] => [vert(b[0], b[1], b[3]), vert(b[2], b[1], b[3]), horiz(b[1], b[0], b[2]), horiz(b[3], b[0], b[2])]
  const scoreOf = (s: number[]): number => Math.min(...s) * 0.6 + (s.reduce((a, v) => a + v, 0) / 4) * 0.4
  // The box must hold the face; each side moves within its own range.
  const fl = Math.floor(face.x * w)
  const ft = Math.floor(face.y * h)
  const fr = Math.ceil((face.x + face.w) * w)
  const fb = Math.ceil((face.y + face.h) * h)
  // In the box's own order: left, top, right, bottom.
  const ranges: [number, number][] = [
    [0, Math.max(0, fl)],
    [0, Math.max(0, ft)],
    [Math.min(w - 1, fr), w - 1],
    [Math.min(h - 1, fb), h - 1]
  ]
  const fits = (b: number[]): boolean => {
    const area = ((b[2] - b[0]) * (b[3] - b[1])) / (w * h)
    return area >= MIN_AREA && area <= MAX_AREA
  }
  let best: { box: [number, number, number, number]; score: number; inner: number[] } | null = null
  const fw = (fr - fl) || 1
  const fh = (fb - ft) || 1
  for (const grow of [1.2, 2, 3]) {
    const box = [
      Math.max(0, Math.round(fl - fw * grow)),
      Math.max(0, Math.round(ft - fh * grow * 0.6)),
      Math.min(w - 1, Math.round(fr + fw * grow)),
      Math.min(h - 1, Math.round(fb + fh * grow * 0.6))
    ]
    for (let round = 0; round < 6; round++) {
      let moved = false
      for (let k = 0; k < 4; k++) {
        const [lo, hi] = ranges[k]
        let pick = box[k]
        let pickScore = fits(box) ? scoreOf(sides(box)) : -1
        for (let v = lo; v <= hi; v++) {
          const b2 = [...box]
          b2[k] = v
          if (!fits(b2)) continue
          const s = scoreOf(sides(b2))
          if (s > pickScore + 1e-6) [pick, pickScore] = [v, s]
        }
        if (pick !== box[k]) {
          box[k] = pick
          moved = true
        }
      }
      if (!moved) break
    }
    if (!fits(box)) continue
    const s = sides(box)
    const score = scoreOf(s)
    if (!best || score > best.score) {
      // A side within 1.5% of the frame's edge is on it (a recording's own thin border is not a camera's).
      const near = (v: number, size: number): boolean => v <= size * 0.015 || v >= size * 0.985 - 1
      const onFrame = [near(box[0], w), near(box[2], w), near(box[1], h), near(box[3], h)]
      best = { box: box as [number, number, number, number], score, inner: s.filter((_, i) => !onFrame[i]) }
    }
  }
  return best
}

/**
 * Where the streamer's camera sits in a recording, from grey frames sampled through it and the faces found in
 * frames sampled likewise. The camera is null when no face stays in one place, when the box around it is most of
 * the frame (the camera is the picture), or when its sides are not there often enough to be a box.
 */
export function readStreamLayout(g: GreyFrames, faces: FaceTuple[][]): StreamLayout {
  const often = usualFace(faces)
  const usual = often ?? usualFace(faces, RARELY_SEEN)
  if (!usual || g.frames.length < 4 || g.width < 16 || g.height < 16) {
    return { cam: null, face: often?.face ?? null, score: 0, seen: often?.seen ?? 0 }
  }
  const found = searchBox(g, edgesThatStay(g), usual.face)
  const ok = found && found.score >= (often ? MIN_SCORE : SURE_SCORE) && found.inner.length > 0 && found.inner.every((s) => s >= MIN_SIDE)
  if (!found || !ok) return { cam: null, face: often?.face ?? null, score: found ? round(found.score) : 0, seen: round(often?.seen ?? 0) }
  const { width: w, height: h } = g
  // A side within 1.5% of the frame's edge is on it (a recording's own thin border is not a camera's).
  const snap = (v: number, at: number): number => (Math.abs(v - at) < 0.015 ? at : v)
  const l = snap(found.box[0] / w, 0)
  const t = snap(found.box[1] / h, 0)
  const r = snap((found.box[2] + 1) / w, 1)
  const b = snap((found.box[3] + 1) / h, 1)
  return {
    cam: { x: round(l), y: round(t), w: round(r - l), h: round(b - t) },
    face: usual.face,
    score: round(found.score),
    seen: round(usual.seen)
  }
}

const round = (v: number): number => Math.round(Math.max(0, Math.min(1, v)) * 1000) / 1000
