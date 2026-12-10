import { cameraPlan, coverWindow, viewAt, windowAt } from './edit/camera'
import { cameraClock, layersAt } from './edit/playback'
import { grownBox } from './edit/player-cam'
import { splitShare, type Cut, type Source } from './edit/schema'
import type { Resolved } from './edit/resolve'
import { cutawayStack } from './edit/stack'
import type { FacesReading } from './faces-reading'
import { cutawayWindow, pictureWindow } from './fx/masks'
import type { StreamLayout } from './stream/layout'

/**
 * Where the faces are in a recording, found now and then as its picture is read (main/screen-read), so a graphic
 * keeps off the speaker's face and the planner knows which side of them is free. Boxes are [x, y, width, height]
 * as shares of the recording, origin top left.
 */

/** A face in the frame at a moment, as shares of the frame. */
export interface FrameFace {
  x: number
  y: number
  w: number
  h: number
}

/** How often the faces are told through an edit, in seconds. */
const STEP_SEC = 0.5

/**
 * What an export knows of its cutaways' pictures (main/cut-work readCutaways): each file's size, the faces in the
 * stretch of it on screen, and a stream's camera where its clip has one. With them a cutaway filling the frame keeps
 * captions and graphics off the faces in it, as the recording's own picture does.
 */
export interface CutawayPictures {
  size(path: string): { width: number; height: number } | null
  faces(path: string): FacesReading | null
  layout(path: string): StreamLayout | null
}

/**
 * The faces in the frame through an edit, as it is framed: the recording's faces where its own picture shows; where
 * a cutaway fills the frame, the faces read in it (`cutaways`), or none. Empty for an edit nothing was read in.
 */
export function facesThrough(
  cut: Cut,
  resolved: Resolved,
  sources: Source[],
  size: { width: number; height: number },
  cutaways?: CutawayPictures | null
): { t: number; faces: FrameFace[] }[] {
  if (!cutaways && !sources.some((s) => s.faces || s.layout?.cam || s.layout?.face)) return []
  const out: { t: number; faces: FrameFace[] }[] = []
  for (let t = 0; t < resolved.durationSec; t += STEP_SEC)
    out.push({ t, faces: facesAt(cut, resolved, sources, t, size, false, cutaways) })
  return out
}

/**
 * The faces in the frame at output time `t`, as it is framed: none where a cutaway covers the recording's own picture.
 * `glide` moves each face between the readings either side of the moment, for something that must stay on a face
 * frame by frame (a spot blur); otherwise the nearest reading's.
 */
export function facesAt(
  cut: Cut,
  resolved: Resolved,
  sources: Source[],
  t: number,
  size: { width: number; height: number },
  glide = false,
  cutaways?: CutawayPictures | null
): FrameFace[] {
  let shown = pictureWindow(cut, resolved, sources, t, size) ?? viewWindow(cut, resolved, sources, t, size)
  // A split (a stacked opener): the speaker's part, worked out as its own picture and laid in its half.
  let band: { y: number; h: number } | null = null
  if (!shown) {
    const onTop = speakerOnTop(cut, resolved, t)
    if (onTop !== null) {
      // The cutaway's part of the height (Broll.share), the speaker's the rest, as the export lays them.
      const half = Math.round((size.height * splitShareAt(cut, resolved, t)) / 2) * 2
      const part = { width: size.width, height: size.height - half }
      shown = pictureWindow(cut, resolved, sources, t, part, { split: true })
      if (shown) band = { y: onTop ? 0 : half / size.height, h: part.height / size.height }
    }
  }
  if (!shown && cutaways) return cutawayFaces(cut, resolved, t, size, cutaways)
  const reading = shown?.source.faces
  // A stream's usual face (stream/layout), where its faces were never read.
  const usual = shown?.source.layout?.face
  let faces: [number, number, number, number][] = []
  const cam = shown?.source.layout?.cam
  // A camera boxed over a game: the whole box, first, for the face in it moves about and is read only now and then;
  // grown, in a friends' edit, once its player's big reaction has started (edit/player-cam).
  const box = cam && grownNow(cut, resolved, t) ? grownBox(cam) : cam
  if (box) faces = [[box.x, box.y, box.w, box.h]]
  else if (shown && reading) {
    const between = glide ? facesBetween(reading, shown.srcSec) : null
    if (between) faces = between
    else {
      let near: FacesReading['samples'][number] | null = null
      for (const s of reading.samples) if (!near || Math.abs(s.t - shown.srcSec) < Math.abs(near.t - shown.srcSec)) near = s
      faces = near && Math.abs(near.t - shown.srcSec) <= reading.everySec ? near.faces : []
    }
  } else if (shown && usual) faces = [[usual.x, usual.y, usual.w, usual.h]]
  const window = shown?.window
  const inFrame = window
    ? faces.map(([x, y, w, h]) => ({ x: (x - window.x) / window.w, y: (y - window.y) / window.h, w: w / window.w, h: h / window.h }))
    : []
  if (band) for (const f of inFrame) [f.y, f.h] = [band.y + f.y * band.h, f.h * band.h]
  return inFrame.filter((f) => f.x + f.w > 0.01 && f.x < 0.99 && f.y + f.h > 0.01 && f.y < 0.99)
}

/**
 * The faces in a cutaway filling the frame at `t`, as the frame shows it: a stream's camera, stacked across the top
 * (edit/stack), as the whole of its band, for the face in it moves about; otherwise the faces read nearest that
 * moment of the cutaway, through the window of it the frame shows. None where it was not read.
 */
function cutawayFaces(
  cut: Cut,
  resolved: Resolved,
  t: number,
  size: { width: number; height: number },
  cutaways: CutawayPictures
): FrameFace[] {
  const away = cutawayWindow(cut, resolved, t, size, (path) => cutaways.size(path))
  if (!away) return []
  const layer = layersAt(resolved, t).filter((l) => l.visible).pop()
  const tr = layer ? cut.beats.find((b) => b.id === resolved.pieces[layer.piece].beat)?.treatment : undefined
  const stack = tr ? cutawayStack(tr, cutaways.layout(away.path), cutaways.size(away.path), size) : null
  if (stack) return [{ x: 0, y: 0, w: 1, h: stack.top }]
  const reading = cutaways.faces(away.path)
  if (!reading) return []
  let near: FacesReading['samples'][number] | null = null
  for (const s of reading.samples) if (!near || Math.abs(s.t - away.srcSec) < Math.abs(near.t - away.srcSec)) near = s
  if (!near || Math.abs(near.t - away.srcSec) > reading.everySec) return []
  const w = away.window
  return near.faces
    .map(([x, y, fw, fh]) => ({ x: (x - w.x) / w.w, y: (y - w.y) / w.h, w: fw / w.w, h: fh / w.h }))
    .filter((f) => f.x + f.w > 0.01 && f.x < 0.99 && f.y + f.h > 0.01 && f.y < 0.99)
}

/**
 * The faces of the readings either side of `srcSec`, each moved toward the nearest face of the later one by how far
 * the moment is between them, and widened by half the way it moved: a face read every second or two glides rather
 * than jumping, and stays covered. Null where there is no reading either side within a little over two readings'
 * time, which the nearest reading answers instead.
 */
function facesBetween(reading: FacesReading, srcSec: number): [number, number, number, number][] | null {
  let a: FacesReading['samples'][number] | null = null
  let b: FacesReading['samples'][number] | null = null
  for (const s of reading.samples) {
    if (s.t <= srcSec && (!a || s.t > a.t)) a = s
    if (s.t > srcSec && (!b || s.t < b.t)) b = s
  }
  if (!a || !b || b.t - a.t > reading.everySec * 2.5) return null
  const u = (srcSec - a.t) / Math.max(1e-6, b.t - a.t)
  const later = b.faces
  return a.faces.map((f) => {
    const cx = f[0] + f[2] / 2
    const cy = f[1] + f[3] / 2
    let best: [number, number, number, number] | null = null
    let bestD = Infinity
    for (const g of later) {
      const d = Math.hypot(g[0] + g[2] / 2 - cx, g[1] + g[3] / 2 - cy)
      if (d < bestD) [best, bestD] = [g, d]
    }
    // The same face only when it moved less than its own width: another face is not this one moving.
    if (!best || bestD > f[2]) return f
    const g = best
    // Between readings the face may not have gone straight: half the way it moved either side, so whatever hides it
    // still covers it.
    const mx = Math.abs(g[0] + g[2] / 2 - cx) / 2
    const my = Math.abs(g[1] + g[3] / 2 - cy) / 2
    return [
      f[0] + (g[0] - f[0]) * u - mx,
      f[1] + (g[1] - f[1]) * u - my,
      f[2] + (g[2] - f[2]) * u + 2 * mx,
      f[3] + (g[3] - f[3]) * u + 2 * my
    ]
  })
}

/** Whether a split on screen at `t` has its speaker on top (its picture below them); null where no split shows. */
function speakerOnTop(cut: Cut, resolved: Resolved, t: number): boolean | null {
  const layer = layersAt(resolved, t).filter((l) => l.visible).pop()
  if (!layer) return null
  const tr = cut.beats.find((b) => b.id === resolved.pieces[layer.piece].beat)?.treatment
  if (!tr || tr.frame !== 'split' || !tr.broll) return null
  // Broll.below puts the picture under the speaker: the speaker is then on top.
  return !!tr.broll.below
}

/** The cutaway's share of the height in the split on screen at `t` (Broll.share): half where none says. */
function splitShareAt(cut: Cut, resolved: Resolved, t: number): number {
  const layer = layersAt(resolved, t).filter((l) => l.visible).pop()
  const tr = layer ? cut.beats.find((b) => b.id === resolved.pieces[layer.piece].beat)?.treatment : undefined
  return splitShare(tr?.broll)
}

/** Whether the camera on screen at `t` has grown: its beat's player's big reaction has started (pov/friends). */
function grownNow(cut: Cut, resolved: Resolved, t: number): boolean {
  const layer = layersAt(resolved, t).filter((l) => l.visible).pop()
  if (!layer) return false
  const grow = cut.beats.find((b) => b.id === resolved.pieces[layer.piece].beat)?.treatment.player?.grow
  return grow !== undefined && grow !== null && layer.srcSec >= grow
}

/**
 * Where another player's view sits in the frame when it fills it (a friends' edit cuts to it as an angle): their
 * recording across the frame, cropped to cover it, and moved by a snap in like the rest of the frame. Null for
 * anything else.
 */
function viewWindow(
  cut: Cut,
  resolved: Resolved,
  sources: Source[],
  t: number,
  size: { width: number; height: number }
): { source: Source; srcSec: number; window: { x: number; y: number; w: number; h: number } } | null {
  const layer = layersAt(resolved, t).filter((l) => l.visible).pop()
  if (!layer) return null
  const piece = resolved.pieces[layer.piece]
  const beat = cut.beats.find((b) => b.id === piece.beat)
  const angle = beat?.treatment.angle
  if (!beat || !angle || angle.layout !== 'full' || beat.treatment.grid) return null
  const source = sources.find((s) => s.id === angle.source)
  if (!source || source.width <= 0 || source.height <= 0 || !(source.faces || source.layout?.cam || source.layout?.face)) return null
  const frameAspect = size.width / Math.max(1, size.height)
  const sourceAspect = source.width / source.height
  const tr = beat.treatment
  const clock = tr.camera ? cameraClock(resolved, beat.id, t, tr.camera.word) : null
  let win: { x: number; y: number; w: number; h: number }
  if (tr.camera && clock) {
    const plan = cameraPlan(tr.camera, clock.length, clock.wordAt, sourceAspect, frameAspect, null)
    win = windowAt(viewAt(plan, clock.t), plan.fw, plan.fh)
  } else {
    const { fw, fh } = coverWindow(sourceAspect, frameAspect)
    win = { x: (1 - fw) / 2, y: (1 - fh) / 2, w: fw, h: fh }
  }
  // Their recording's moment, through the line-up (Cut.angles), so their own faces read then can be used.
  const home = resolved.pieces[layer.piece].source
  const offset = cut.angles?.find((a) => a.source === source.id && a.of === home)?.offsetSec ?? 0
  return { source, srcSec: layer.srcSec + offset, window: win }
}

/**
 * Where a loop zooms about at output time `t` (edit/loop): the top of the biggest face, a sixth of the way down it,
 * as the edit's camera holds its zooms; the middle where no face shows.
 */
export function loopPoint(
  cut: Cut,
  resolved: Resolved,
  sources: Source[],
  t: number,
  size: { width: number; height: number }
): { x: number; y: number } {
  const faces = facesAt(cut, resolved, sources, t, size)
  if (faces.length === 0) return { x: 0.5, y: 0.5 }
  const f = faces.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a))
  const clamp = (v: number): number => Math.min(0.95, Math.max(0.05, v))
  return { x: clamp(f.x + f.w / 2), y: clamp(f.y + f.h / 6) }
}

const pct = (v: number): string => Math.max(0, Math.min(1, v)).toFixed(2)

/**
 * Where the speaker's face is over a stretch of the edit, for the planner: its box and the room either side of it
 * and under it. Null where no face was found, or too many to be one speaker.
 */
export function faceLine(through: { t: number; faces: FrameFace[] }[], from: number, to: number): string | null {
  const seen = through.filter((s) => s.t >= from - STEP_SEC && s.t <= to && s.faces.length > 0)
  if (seen.length === 0) return null
  const biggest = seen.map((s) => s.faces.reduce((a, f) => (f.w * f.h > a.w * a.h ? f : a)))
  const x0 = Math.min(...biggest.map((f) => f.x))
  const x1 = Math.max(...biggest.map((f) => f.x + f.w))
  const y0 = Math.min(...biggest.map((f) => f.y))
  const y1 = Math.max(...biggest.map((f) => f.y + f.h))
  if (x1 - x0 > 0.75) return null
  return `the speaker's face is at [${pct(x0)}, ${pct(y0)}, ${pct(x1 - x0)}, ${pct(y1 - y0)}]; room: left of it to ${pct(x0)}, right of it from ${pct(x1)}, above it to ${pct(y0)}, below it from ${pct(y1)}`
}
