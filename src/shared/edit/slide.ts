import { ease } from './camera'
import { pictureSpan, type Piece, type Resolved } from './resolve'
import { splitShare, type Cut, type Source, type Treatment } from './schema'

/**
 * A split sliding in over the speaker's own picture and back out of it (Treatment.frame 'split'): the cutaway comes
 * down from the top of the frame while the speaker's picture moves down under it into its place below the seam, eased
 * both ends, and goes back up the same way. Asked for by the owner on 9 December 2026: "All of the damn split views
 * should be sliding in an out smooth, not popping in / Unless there's a cut of me". So a split switches at once only
 * where the speaker's own picture cuts there too (another take, another stretch of this one, another camera, or a cut
 * the recording had before it came here, Source.cuts), where the beat coming in has a transition of its own, or where
 * the speaker's picture is moving on its own. A split that opens the edit slides in over its first moments, so the
 * first frame is the speaker's: on the news Short its strip opened across the owner's eyes as they sat back.
 *
 * A leaf of the edit, like camera.ts: it imports nothing that imports it.
 */

/** How long a split takes to slide in or out: the edit's slide transitions' own length. */
export const SLIDE_SEC = 0.4
/** The shortest slide drawn: shorter, the split just switches. */
const SHORTEST_SLIDE = 0.15
/** Two pieces this close in the recording, and in the edit, are one run of the picture with no cut in it. */
const JOIN_SEC = 0.045

/** Seconds a piece slides in over at its start and out over at its end: 0 where it switches at once. */
export interface Slide {
  in: number
  out: number
}

const NONE: Slide = { in: 0, out: 0 }

/** A beat showing the speaker's own picture filling the frame, nothing of its own moving it. */
function ownStill(cut: Pick<Cut, 'operator'>, t: Treatment | undefined): boolean {
  if (!t || t.frame !== 'speaker' || t.grid || (t.angle && t.angle.source) || t.zoom > 1.001) return false
  // A punch-in on a word the edit's camera runs itself (edit/operator absorbed), which keeps the meeting whole.
  return !t.camera || (!!cut.operator?.punch && t.camera.kind === 'punch-in')
}

/** A split whose speaker is the picture under its seam, nothing of its own moving them. */
function splitOver(t: Treatment | undefined): boolean {
  return !!t && t.frame === 'split' && !!t.broll && !t.broll.below && !t.camera && t.zoom <= 1.001 && !t.grid
}

/** Whether piece b runs straight on from piece a: one recording, played on, with no cut between. */
function runsOn(a: Piece, b: Piece): boolean {
  if (a.source !== b.source || a.hold !== undefined || b.hold !== undefined || a.reverse || b.reverse) return false
  const x = pictureSpan(a)
  const y = pictureSpan(b)
  return Math.abs(y.srcStart - x.srcEnd) <= JOIN_SEC && Math.abs(y.outStart - x.outEnd) <= JOIN_SEC
}

/**
 * Each piece's slides, in playing order: a split piece slides in where the speaker's own picture runs straight into
 * it, and out where it runs straight on into theirs, unless the piece coming in has a transition of its own. One
 * split after another of the same share stays up between them. A short piece slides for a third of itself at most.
 */
export function splitSlides(
  cut: Pick<Cut, 'beats' | 'operator'>,
  resolved: Pick<Resolved, 'pieces'>,
  sources: readonly Pick<Source, 'id' | 'cuts'>[] = []
): Slide[] {
  const beats = new Map(cut.beats.map((b) => [b.id, b.treatment]))
  const pieces = resolved.pieces
  return pieces.map((p, i) => {
    const t = beats.get(p.beat)
    if (!splitOver(t)) return NONE
    const span = pictureSpan(p)
    const length = span.outEnd - span.outStart
    const most = Math.min(SLIDE_SEC, length / 3)
    if (most < SHORTEST_SLIDE) return NONE
    const before = pieces[i - 1]
    const after = pieces[i + 1]
    // A cut of the speaker's own as it comes or goes: it switches on that.
    const own = sources.find((s) => s.id === p.source)?.cuts ?? []
    const cutBetween = (a: number, b: number): boolean => own.some((c) => c > a - JOIN_SEC && c < b + JOIN_SEC)
    const opens = !before && span.outStart < 1e-6
    const slidesIn =
      !p.transition &&
      !cutBetween(span.srcStart, span.srcStart + most) &&
      (opens || (!!before && ownStill(cut, beats.get(before.beat)) && runsOn(before, p)))
    const slidesOut =
      !!after && !after.transition && ownStill(cut, beats.get(after.beat)) && runsOn(p, after) && !cutBetween(span.srcEnd - most, span.srcEnd)
    return { in: slidesIn ? most : 0, out: slidesOut ? most : 0 }
  })
}

/** A beat showing its own recording: filling the frame, or beside a cutaway in a split. */
function showsOwn(t: Treatment | undefined): boolean {
  return !!t && !t.grid && !t.angle && ((t.frame === 'speaker' && !t.broll) || t.frame === 'split')
}

/** Whether two pieces show the same picture running straight on: one cutaway played on, or the speaker framed alike. */
function samePicture(a: Piece, b: Piece, ta: Treatment | undefined, tb: Treatment | undefined): boolean {
  if (!ta || !tb || ta.frame !== tb.frame || !!ta.grid !== !!tb.grid || ta.angle?.source !== tb.angle?.source) return false
  // The speaker's part, where it shows, runs straight on.
  if (showsOwn(ta) && (!runsOn(a, b) || Math.abs(ta.zoom - tb.zoom) > 1e-3)) return false
  if (!ta.broll || !tb.broll) return !ta.broll && !tb.broll
  if (a.beat === b.beat) return true
  if (ta.broll.path !== tb.broll.path || splitShare(ta.broll) !== splitShare(tb.broll)) return false
  const x = pictureSpan(a)
  const played = (x.outEnd - x.outStart) * (ta.broll.speed ?? 1)
  return Math.abs(tb.broll.inSec - (ta.broll.inSec + played)) <= 0.05
}

/**
 * Whether the picture cuts at an output time, `near` either side: one piece gives way to another that does not run
 * straight on in what it shows (another recording, another stretch of one, a cutaway coming or going or another one,
 * another framing, a transition), or the recording on screen was cut there before it came here (Source.cuts). The
 * edit's first and last frames count as cuts. What comes on over footage filling the frame without a cut slides on
 * (motion/templates/named), as a split does.
 */
export function pictureCutAt(
  cut: Pick<Cut, 'beats'>,
  resolved: Pick<Resolved, 'pieces' | 'durationSec'>,
  sources: readonly Pick<Source, 'id' | 'cuts'>[],
  t: number,
  near = 0.04
): boolean {
  if (t <= near || t >= resolved.durationSec - near) return true
  const beats = new Map(cut.beats.map((b) => [b.id, b.treatment]))
  const pieces = resolved.pieces
  const ownCut = (p: Piece, at: number): boolean =>
    (sources.find((s) => s.id === p.source)?.cuts ?? []).some((c) => Math.abs(c - at) <= near)
  for (let i = 1; i < pieces.length; i++) {
    const a = pieces[i - 1]
    const b = pieces[i]
    const seam = pictureSpan(a).outEnd
    if (Math.abs(seam - t) > near) continue
    const ta = beats.get(a.beat)
    const tb = beats.get(b.beat)
    if (b.transition || !samePicture(a, b, ta, tb)) return true
    return showsOwn(ta) && ownCut(a, pictureSpan(a).srcEnd)
  }
  const p = pieces.find((x) => pictureSpan(x).outStart <= t && t < pictureSpan(x).outEnd)
  if (!p || !showsOwn(beats.get(p.beat)) || p.hold !== undefined || p.reverse) return false
  const span = pictureSpan(p)
  return ownCut(p, span.srcStart + (t - span.outStart))
}

/** Every output time the picture cuts at (pictureCutAt), in order: between pieces, and the cuts a recording came with. */
export function pictureCuts(
  cut: Pick<Cut, 'beats'>,
  resolved: Pick<Resolved, 'pieces' | 'durationSec'>,
  sources: readonly Pick<Source, 'id' | 'cuts'>[]
): number[] {
  const at: number[] = []
  resolved.pieces.forEach((p, i) => {
    const span = pictureSpan(p)
    if (i > 0) at.push(span.outStart)
    for (const c of sources.find((s) => s.id === p.source)?.cuts ?? []) {
      // One right on the piece's own edge is that edge.
      if (c > span.srcStart + 0.04 && c < span.srcEnd - 0.04) at.push(span.outStart + (c - span.srcStart))
    }
  })
  return at.filter((t) => t > 0.04 && t < resolved.durationSec - 0.04 && pictureCutAt(cut, resolved, sources, t)).sort((a, b) => a - b)
}

/**
 * How far a split is in, 0 to 1, `t` seconds into a piece `length` long: eased in and out on a cube over its slides
 * (the glide's curve, so it sets off and lands softly), 1 between.
 */
export function slideAt(slide: Slide, t: number, length: number): number {
  if (slide.in > 0 && t < slide.in) return ease('glide', Math.max(0, t) / slide.in)
  const left = length - t
  if (slide.out > 0 && left < slide.out) return ease('glide', Math.max(0, left) / slide.out)
  return 1
}

/**
 * How many rows the speaker's picture moves down as a split slides in, in a frame `frame` big: from the whole frame
 * to its place under the seam, the window cropped from over their head (`head`, edit/reframe headTop) as the split
 * crops it. Null where the picture under the seam is drawn at another size than the whole frame's, a recording wider
 * than the frame: that split switches at once.
 */
export function slideDrop(
  source: { width: number; height: number },
  frame: { width: number; height: number },
  share: number | undefined,
  head: number | undefined
): number | null {
  if (source.width <= 0 || source.height <= 0) return null
  const W = frame.width
  const H = frame.height
  const half = even(H * splitShare({ share }))
  // Cropped to the frame's width at both sizes only where the recording is at least as tall as the frame's shape.
  if (source.width / source.height > W / H + 1e-6) return null
  const ih = Math.round((source.height * W) / source.width)
  const top = (h: number): number =>
    head !== undefined ? Math.trunc(Math.min(head * ih, ih - h) / 2) * 2 : Math.trunc((ih - h) / 2)
  const drop = half - (top(H - half) - top(H))
  return drop >= 0 && drop <= half ? drop : null
}

const even = (n: number): number => Math.round(n / 2) * 2
