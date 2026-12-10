import { cameraPlan, coverWindow, viewAt, windowAt } from '../edit/camera'
import { cutawayFit, pictureFit } from '../edit/fill'
import { cameraClock, cutawayAt, cutawayClock, layersAt } from '../edit/playback'
import { beatMove, operatorZooms, shotWindow, type ShotZoom } from '../edit/operator'
import { frameAt, headPop, headTop, pieceFraming, popRows, windowShare } from '../edit/reframe'
import { pictureSpan, type Resolved } from '../edit/resolve'
import { headOverSeam, splitShare, type Cut, type Source } from '../edit/schema'
import { slideDrop, splitSlides } from '../edit/slide'
import { pageRoom } from '../screen'
import { BEHIND_EDGE, firmEdge, mixMasks, placeMask, type Mask } from './pixels'

/**
 * Cut-outs: a person, or the objects in a picture, as masks through time,
 * and where those masks land in the finished frame.
 *
 * On a Mac, Vision makes them: person segmentation for someone talking or
 * flying past, and foreground instance masks ("lift subject") for the
 * objects in a shot (main/cutout.ts). They are sampled a few times a second
 * and kept beside the recording, and a moment between two samples mixes the
 * two. Elsewhere there are none, and every effect has a version that needs
 * none: the whole frame, or a region of it.
 *
 * A mask follows the picture through the edit: the moment of the recording
 * on screen, cropped and scaled the way the export frames it (cover or
 * whole, following the speaker or framed by hand, punched in, or moved by a
 * camera move). Cutaways and cards show other footage, so they have none.
 */

export type CutoutKind = 'person' | 'objects'

/** One mask in a sample: an object's id stays the same from sample to sample. */
export interface CutoutMask {
  id: number
  /** The PNG, grey: white where it is. */
  file: string
  /** Its box as fractions of the picture: x, y, width, height. */
  box: [number, number, number, number]
}

export interface CutoutSample {
  /** Seconds into the recording. */
  t: number
  masks: CutoutMask[]
}

/** What Vision found in one recording, of one kind. */
export interface CutoutTrack {
  /** The recording, by path. */
  path: string
  kind: CutoutKind
  /** The masks' own size. */
  width: number
  height: number
  samples: CutoutSample[]
}

/** The masks, read, by file: whoever loads them (the preview from its server, the export from disk). */
export type LoadedMasks = Map<string, Mask>

/** Where a recording's picture sits in the frame at a moment: its window, as fractions of the recording. */
export interface FrameWindow {
  source: Source
  /** The moment of the recording on screen. */
  srcSec: number
  window: { x: number; y: number; w: number; h: number }
}

/** The edit's camera over each piece (edit/operator), worked out once for an edit as resolved. */
const shotCache = new WeakMap<Resolved, { cut: Cut; sources: Source[]; zooms: (ShotZoom | null)[] }>()
function shotsOf(cut: Cut, resolved: Resolved, sources: Source[]): (ShotZoom | null)[] {
  if (!cut.operator) return []
  const had = shotCache.get(resolved)
  if (had && had.cut === cut && had.sources === sources) return had.zooms
  const zooms = operatorZooms(cut, resolved, sources)
  shotCache.set(resolved, { cut, sources, zooms })
  return zooms
}

/**
 * The recording on screen at output time `t`, and the window of it the
 * frame shows; null when what shows is not a recording's own picture across
 * the frame (a cutaway, a card, another camera, a picture with no picture, a
 * grid of panels). `allow.split` answers for a split's speaker part too, as
 * though `frame` were that part.
 */
export function pictureWindow(
  cut: Cut,
  resolved: Resolved,
  sources: Source[],
  t: number,
  frame: { width: number; height: number },
  allow?: { split?: boolean }
): FrameWindow | null {
  const layers = layersAt(resolved, t).filter((l) => l.visible)
  // Inside a transition, the picture coming in.
  const layer = layers[layers.length - 1]
  if (!layer) return null
  const piece = resolved.pieces[layer.piece]
  const beat = cut.beats.find((b) => b.id === piece.beat)
  const source = sources.find((s) => s.id === piece.source)
  if (!beat || !source || source.width <= 0 || source.height <= 0) return null
  const tr = beat.treatment
  // A grid shows the recording in a panel, not across the frame (edit/grid): no cut-out lines up with it. With
  // `split` asked for, a split's speaker part, `frame` being that part's size (faces facesAt).
  const part = !!allow?.split && tr.frame === 'split' && !!tr.broll
  if ((tr.frame !== 'speaker' && !part) || (tr.angle && tr.angle.source) || tr.grid) return null
  const frameAspect = frame.width / Math.max(1, frame.height)
  const sourceAspect = source.width / source.height
  let win: FrameWindow['window']
  // A punch-in the edit's camera runs is part of the shot instead (edit/operator).
  const own = beatMove(cut, tr)
  const clock = own ? cameraClock(resolved, beat.id, t, own.word) : null
  if (own && clock) {
    const room = source.screen ? pageRoom(source.screen, piece.srcStart, piece.srcEnd) : null
    const plan = cameraPlan(own, clock.length, clock.wordAt, sourceAspect, frameAspect, room)
    win = windowAt(viewAt(plan, clock.t), plan.fw, plan.fh)
  } else {
    const fit = pictureFit(cut, beat, source, frame)
    if (fit === 'cover') {
      const { fw, fh } = coverWindow(sourceAspect, frameAspect)
      const keys = pieceFraming(cut, tr, piece, source.subject)
      const left = keys
        ? windowShare(frameAt(keys, t - pictureSpan(piece).outStart), source, frameAspect) * (1 - fw)
        : (1 - fw) / 2
      // Cropped top and foot, it keeps the speaker's head, as the export crops it (edit/reframe headTop); under a
      // split's seam with the head over it, from lower down (headPop).
      const pop = part && headOverSeam(tr) && fh < 0.999 ? headPop(source, pictureSpan(piece)) : null
      const head = pop ? pop.top : fh < 0.999 ? headTop(source, pictureSpan(piece)) : null
      win = { x: left, y: head === null ? (1 - fh) / 2 : Math.min(1 - fh, head), w: fw, h: fh }
    } else {
      // Shown whole: the frame reaches past the picture on two sides.
      const k = Math.min(frame.width / source.width, frame.height / source.height)
      const w = frame.width / k / source.width
      const h = frame.height / k / source.height
      win = { x: (1 - w) / 2, y: (1 - h) / 2, w, h }
    }
  }
  // A punch-in crops the middle of what the frame shows.
  const z = tr.zoom > 1.001 ? tr.zoom : 1
  if (z > 1) {
    const w = win.w / z
    const h = win.h / z
    win = { x: win.x + (win.w - w) / 2, y: win.y + (win.h - h) / 2, w, h }
  }
  // The edit's camera over the speaker's shot (edit/operator): its part of the frame, about the top of their face.
  const shot = !own ? shotsOf(cut, resolved, sources)[layer.piece] : null
  if (shot) {
    const part = shotWindow(shot, t - pictureSpan(piece).outStart)
    win = { x: win.x + part.x * win.w, y: win.y + part.y * win.h, w: part.w * win.w, h: part.h * win.h }
  }
  return { source, srcSec: layer.srcSec, window: win }
}

/** A picture's size, for a file shown as a cutaway: an asset's, as the edit has it. */
export type SizeOf = (path: string) => { width: number; height: number } | null

/** Sizes of the edit's own files (EditDoc.assets), for cutawayWindow. */
export function assetSizes(assets: readonly { path: string; width: number | null; height: number | null }[] | undefined): SizeOf {
  return (path) => {
    const a = assets?.find((x) => x.path === path)
    return a && a.width && a.height ? { width: a.width, height: a.height } : null
  }
}

/**
 * A cutaway on screen at output time `t` filling the frame (frame broll): its file, the moment of it on screen, and
 * the window of it the frame shows, as pictureWindow gives a recording's: centred and cropped to cover the frame, or
 * shown whole, or where the cutaway's own camera move has it. Null for anything else, or a file of unknown size.
 */
export function cutawayWindow(
  cut: Cut,
  resolved: Resolved,
  t: number,
  frame: { width: number; height: number },
  sizeOf: SizeOf
): { path: string; srcSec: number; window: FrameWindow['window'] } | null {
  const layer = layersAt(resolved, t).filter((l) => l.visible).pop()
  if (!layer) return null
  const beat = cut.beats.find((b) => b.id === resolved.pieces[layer.piece].beat)
  const tr = beat?.treatment
  if (!beat || !tr || tr.frame !== 'broll' || !tr.broll || tr.grid) return null
  const size = sizeOf(tr.broll.path)
  if (!size || size.width <= 0 || size.height <= 0) return null
  const clock = cutawayClock(resolved, beat.id, t)
  if (!clock) return null
  const { srcSec } = cutawayAt(tr.broll, clock.length, clock.offset)
  const frameAspect = frame.width / Math.max(1, frame.height)
  const aspect = size.width / size.height
  const cam = tr.broll.camera ? cameraClock(resolved, beat.id, t, tr.broll.camera.word) : null
  let win: FrameWindow['window']
  if (tr.broll.camera && cam) {
    const plan = cameraPlan(tr.broll.camera, cam.length, cam.wordAt, aspect, frameAspect, null)
    win = windowAt(viewAt(plan, cam.t), plan.fw, plan.fh)
  } else if (cutawayFit(cut, beat, size, frame) === 'cover') {
    const { fw, fh } = coverWindow(aspect, frameAspect)
    win = { x: (1 - fw) / 2, y: (1 - fh) / 2, w: fw, h: fh }
  } else {
    // Shown whole: the frame reaches past the picture on two sides.
    const k = Math.min(frame.width / size.width, frame.height / size.height)
    const w = frame.width / k / size.width
    const h = frame.height / k / size.height
    win = { x: (1 - w) / 2, y: (1 - h) / 2, w, h }
  }
  return { path: tr.broll.path, srcSec, window: win }
}

/**
 * What a spot in the frame lies on at output time `t`: the recording's own picture (keyed by its id) or a cutaway's
 * file (keyed by its path), the moment of it, and the window of it the frame shows (fx/effects spotPlan,
 * main/spot-follow). Null where neither fills the frame.
 */
export function spotWindow(
  cut: Cut,
  resolved: Resolved,
  sources: Source[],
  t: number,
  frame: { width: number; height: number },
  sizeOf: SizeOf
): { key: string; file: string; srcSec: number; window: FrameWindow['window'] } | null {
  const own = pictureWindow(cut, resolved, sources, t, frame)
  if (own) return { key: own.source.id, file: own.source.path, srcSec: own.srcSec, window: own.window }
  const away = cutawayWindow(cut, resolved, t, frame, sizeOf)
  return away ? { key: away.path, file: away.path, srcSec: away.srcSec, window: away.window } : null
}

/** The samples either side of a moment, and how far between them it is. */
function around(track: CutoutTrack, t: number): { a: CutoutSample; b: CutoutSample; k: number } | null {
  const s = track.samples
  if (s.length === 0) return null
  if (t <= s[0].t) return { a: s[0], b: s[0], k: 0 }
  const last = s[s.length - 1]
  if (t >= last.t) return { a: last, b: last, k: 0 }
  let i = 1
  while (s[i].t < t) i++
  const a = s[i - 1]
  const b = s[i]
  return { a, b, k: (t - a.t) / Math.max(1e-6, b.t - a.t) }
}

/**
 * The masks at a moment of the recording, in the masks' own pixels: each
 * id's mask, mixed between the samples either side. An object in only one
 * of them fades with the mix, so it never pops.
 */
export function masksAt(track: CutoutTrack, t: number, loaded: LoadedMasks): { id: number; mask: Mask }[] {
  const at = around(track, t)
  if (!at) return []
  const empty = (): Mask => ({ data: new Uint8Array(track.width * track.height), width: track.width, height: track.height })
  const read = (m: CutoutMask | undefined): Mask | null => (m ? (loaded.get(m.file) ?? null) : null)
  const ids = [...new Set([...at.a.masks, ...at.b.masks].map((m) => m.id))].sort((x, y) => x - y)
  const out: { id: number; mask: Mask }[] = []
  for (const id of ids) {
    const ma = read(at.a.masks.find((m) => m.id === id))
    const mb = read(at.b.masks.find((m) => m.id === id))
    if (!ma && !mb) continue
    if (at.k <= 1e-6 && ma) out.push({ id, mask: ma })
    else if (at.k >= 1 - 1e-6 && mb) out.push({ id, mask: mb })
    else out.push({ id, mask: mixMasks(ma ?? empty(), mb ?? empty(), at.k) })
  }
  return out
}

/** What the effects ask of the cut-outs at a moment, in the frame's own pixels. */
export interface CutoutView {
  /** The person in the frame at output time t, or null when there is no cut-out of them. */
  person(t: number, w: number, h: number): Mask | null
  /** Each object in the frame at t, by id, or null when there is no cut-out of them. */
  objects(t: number, w: number, h: number): { id: number; mask: Mask }[] | null
}

/** No cut-outs: every effect does its version that needs none. */
export const NO_CUTOUTS: CutoutView = { person: () => null, objects: () => null }

export interface CutoutInput {
  cut: Cut
  resolved: Resolved
  sources: Source[]
  /** The full-size frame, which the window is worked out against. */
  frame: { width: number; height: number }
  tracks: CutoutTrack[]
  loaded: LoadedMasks
}

/**
 * A split's speaker under a seam their head breaks over (Broll.pop), as the whole frame would show their picture: the
 * window of it running from the frame's top to its foot, and the share of the frame's height above which nothing of
 * them is drawn (the band over the seam the export draws the head in, cut-render). Null for anything else.
 */
export function poppedWindow(
  cut: Cut,
  resolved: Resolved,
  sources: Source[],
  t: number,
  frame: { width: number; height: number }
): (FrameWindow & { from: number }) | null {
  const layer = layersAt(resolved, t).filter((l) => l.visible).pop()
  const beat = layer ? cut.beats.find((b) => b.id === resolved.pieces[layer.piece].beat) : undefined
  if (!beat || !headOverSeam(beat.treatment) || (beat.treatment.zoom ?? 1) > 1.001 || beatMove(cut, beat.treatment)) return null
  if (shotsOf(cut, resolved, sources)[layer!.piece]) return null
  // A split sliding in or out moves the speaker's whole picture down under it and draws no head over its seam
  // (cut-render's Segment.slide), so nothing in the strip passes behind one: on the news Short (9 December
  // 2026) the opening "?" card showed the footage under it through a hole the shape of the owner's head.
  const piece = resolved.pieces[layer!.piece]
  const slide = slidesOf(cut, resolved, sources)[layer!.piece]
  const own = sources.find((s) => s.id === piece.source)
  if (own && slide && (slide.in > 0 || slide.out > 0)) {
    const head = headTop(own, pictureSpan(piece))
    if (slideDrop(own, frame, beat.treatment.broll?.share, head ?? undefined) !== null) return null
  }
  // The seam's row as the export cuts it, even (cut-render).
  const seam = Math.max(2, Math.round((frame.height * splitShare(beat.treatment.broll)) / 2) * 2)
  const part = { width: frame.width, height: frame.height - seam }
  const win = pictureWindow(cut, resolved, sources, t, part, { split: true })
  if (!win || part.height <= 0) return null
  const pop = headPop(win.source, pictureSpan(resolved.pieces[layer!.piece]))
  const rows = pop ? popRows(pop, win.source, part) : null
  if (!rows) return null
  const perRow = win.window.h / part.height
  return {
    ...win,
    window: { ...win.window, y: win.window.y - seam * perRow, h: frame.height * perRow },
    from: (seam - rows.band) / frame.height
  }
}

/** Each piece's split slides (edit/slide), worked out once for a cut as it plays. */
const slidesKept = new WeakMap<Resolved, { cut: Cut; sources: Source[]; slides: ReturnType<typeof splitSlides> }>()
function slidesOf(cut: Cut, resolved: Resolved, sources: Source[]): ReturnType<typeof splitSlides> {
  const kept = slidesKept.get(resolved)
  if (kept && kept.cut === cut && kept.sources === sources) return kept.slides
  const slides = splitSlides(cut, resolved, sources)
  slidesKept.set(resolved, { cut, sources, slides })
  return slides
}

/** The cut-outs of an edit, placed in the frame on demand and kept for the frame being drawn. */
export function cutoutView(input: CutoutInput): CutoutView {
  const kept = new Map<string, Mask | { id: number; mask: Mask }[] | null>()
  const place = (kind: CutoutKind, t: number, w: number, h: number): { id: number; mask: Mask }[] | null => {
    // A split's speaker with their head over its seam too, so a graphic in the strip passes behind the head.
    const whole = pictureWindow(input.cut, input.resolved, input.sources, t, input.frame)
    const popped = whole ? null : poppedWindow(input.cut, input.resolved, input.sources, t, input.frame)
    const win = whole ?? popped
    if (!win) return null
    const track = input.tracks.find((tr) => tr.path === win.source.path && tr.kind === kind)
    if (!track || track.samples.length === 0) return null
    const masks = masksAt(track, win.srcSec, input.loaded)
    const r = {
      x: win.window.x * track.width,
      y: win.window.y * track.height,
      w: win.window.w * track.width,
      h: win.window.h * track.height
    }
    const from = popped ? Math.max(0, Math.round(popped.from * h)) : 0
    return masks.map((m) => {
      // On a split with the head over its seam, cut away only where that head is solid (BEHIND_EDGE in firmEdge): a
      // graphic cut where the head is still fading in leaves a pale rim round the hair, where the strip's picture
      // shows through both.
      const mask = popped ? firmEdge(placeMask(m.mask, r, w, h), BEHIND_EDGE) : placeMask(m.mask, r, w, h)
      // Over the seam only as far as the head is drawn there.
      if (from > 0) mask.data.fill(0, 0, Math.min(h, from) * w)
      return { id: m.id, mask }
    })
  }
  const memo = <T,>(key: string, make: () => T): T => {
    if (kept.has(key)) return kept.get(key) as T
    // One frame's worth: the effects of a frame all ask about the same moment.
    if (kept.size > 16) kept.clear()
    const v = make()
    kept.set(key, v as never)
    return v
  }
  return {
    person: (t, w, h) =>
      memo(`p ${t.toFixed(4)} ${w} ${h}`, () => {
        const placed = place('person', t, w, h)
        return placed && placed.length > 0 ? placed[0].mask : null
      }),
    objects: (t, w, h) => memo(`o ${t.toFixed(4)} ${w} ${h}`, () => place('objects', t, w, h))
  }
}

/**
 * Which cut-outs there are of what plays between two output times: a
 * track of the recording on screen that covers some of the stretch of it
 * shown. What an effect there can work on.
 */
export function cutoutsDuring(
  cut: Cut,
  resolved: Resolved,
  sources: Source[],
  tracks: CutoutTrack[],
  start: number,
  end: number
): { person: boolean; objects: boolean } {
  const out = { person: false, objects: false }
  for (const p of resolved.pieces) {
    const span = pictureSpan(p)
    if (span.outEnd <= start || span.outStart >= end) continue
    const beat = cut.beats.find((b) => b.id === p.beat)
    if (!beat || beat.treatment.frame !== 'speaker' || beat.treatment.grid) continue
    const source = sources.find((s) => s.id === p.source)
    if (!source) continue
    const lo = Math.min(span.srcStart, span.srcEnd)
    const hi = Math.max(span.srcStart, span.srcEnd)
    for (const t of tracks) {
      if (t.path !== source.path || t.samples.length === 0) continue
      const a = t.samples[0].t
      const b = t.samples[t.samples.length - 1].t
      if (b < lo - 0.5 || a > hi + 0.5) continue
      if (t.kind === 'person') out.person = true
      else out.objects = true
    }
  }
  return out
}

/** Every mask file a track names, for loading them before drawing. */
export function trackFiles(tracks: CutoutTrack[]): string[] {
  return [...new Set(tracks.flatMap((t) => t.samples.flatMap((s) => s.masks.map((m) => m.file))))]
}

// ---------- Following objects from sample to sample ----------

const iou = (a: CutoutMask['box'], b: CutoutMask['box']): number => {
  const x0 = Math.max(a[0], b[0])
  const y0 = Math.max(a[1], b[1])
  const x1 = Math.min(a[0] + a[2], b[0] + b[2])
  const y1 = Math.min(a[1] + a[3], b[1] + b[3])
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0)
  const union = a[2] * a[3] + b[2] * b[3] - inter
  return union > 0 ? inter / union : 0
}

/**
 * Gives each object one id through the samples. Vision numbers the objects
 * it finds afresh in every picture, so an object is followed by its box: the
 * best overlap with an object of the sample before keeps that one's id
 * (each id once per sample), and anything else is new.
 */
export function followObjects(samples: CutoutSample[], least = 0.2): CutoutSample[] {
  let next = 1
  let before: CutoutMask[] = []
  return samples.map((s) => {
    const taken = new Set<number>()
    const pairs = s.masks
      .flatMap((m, i) => before.map((p) => ({ i, id: p.id, score: iou(m.box, p.box) })))
      .filter((p) => p.score >= least)
      .sort((a, b) => b.score - a.score)
    const ids = new Map<number, number>()
    for (const p of pairs) {
      if (ids.has(p.i) || taken.has(p.id)) continue
      ids.set(p.i, p.id)
      taken.add(p.id)
    }
    const masks = s.masks.map((m, i) => ({ ...m, id: ids.get(i) ?? next++ }))
    before = masks
    return { ...s, masks }
  })
}

// ---------- Without a cut-out ----------

/**
 * A soft oval mask: 255 inside an ellipse centred on (cx, cy) with radii rx
 * and ry, falling to 0 over `feather`, all in pixels. The region an effect
 * keeps or works on when there is no cut-out.
 */
export function ovalMask(
  w: number,
  h: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  feather: number
): Mask {
  const out = new Uint8Array(w * h)
  const f = Math.max(1, feather)
  for (let y = 0; y < h; y++) {
    const dy = (y + 0.5 - cy) / Math.max(1, ry)
    for (let x = 0; x < w; x++) {
      const dx = (x + 0.5 - cx) / Math.max(1, rx)
      // Distance past the edge, in pixels along the nearer radius.
      const d = (Math.sqrt(dx * dx + dy * dy) - 1) * Math.min(rx, ry)
      const u = Math.min(1, Math.max(0, 0.5 - d / f))
      out[y * w + x] = Math.round(255 * u * u * (3 - 2 * u))
    }
  }
  return { data: out, width: w, height: h }
}
