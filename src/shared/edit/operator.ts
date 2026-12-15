import { windowDuring } from '../screen'
import { coverWindow, ease, type Camera, type CameraPlan, type Ease, type Key, type Operator } from './camera'
import { frameAspect, punchable } from './punch'
import { frameAt, pieceFraming, windowShare } from './reframe'
import { pictureSpan, type Piece, type Resolved } from './resolve'
import { splitSlides } from './slide'
import type { Beat, Cut, Source, Treatment } from './schema'

/**
 * The camera operator: the speaker's own shots framed and moved shot by shot, as the edit's camera says
 * (Cut.operator, edit/camera OperatorSchema). A shot is a run of the speaker's picture with no cut in it, across
 * beats or not; each starts at the usual framing, so every cut after a closer shot goes back to it.
 *
 * - A shot as long as push.minSec pushes in to push.zoom over push.sec, eased in and out, and is cut wherever it
 *   ends: the owner's pushes are one move set on the clip, so a 3.5 s shot ends at 1.06 and a 6 s one at 1.10.
 * - One cut in tight.every from one shot of the speaker to the next lands closer and holds, where the shot before
 *   stood still at the usual framing and this one is too short to push: the jump reads as a cut to a new shot.
 * - A punch-in asked for on a word (Cut.operator.punch) runs inside the shot the word lands in, as the owner's do:
 *   still until the word, or from the cut when it starts the shot, then in on the punch curve, held to the cut. In a
 *   long take whose word comes after it would have started pushing, it pushes until the word and punches on top. A
 *   word later than that needs a second of the shot after it, and a shot a transition brought in settles for a
 *   second first; otherwise the shot does without the punch.
 * - A shot running straight into a split that slides in (edit/slide) ends on the whole frame, which the split moves
 *   down under its seam: one cut into starts closer (push.zoom) and eases out over the shot; a shorter one stands still.
 * - Anything else stands still.
 *
 * A stretch with a move of a beat's own (a punch-in, a glide aside for a graphic, a focus on a screen) keeps it and
 * is left alone, as is a beat punched in already, a freeze, a picture played backwards, a screen recording with the
 * speaker in a window, and a picture cropped so close already that going closer would show the pixels (edit/punch).
 * Where the take runs on from such a move with no cut, the rest of it may push in from the whole frame once the move
 * has come back to it (a glide aside and back); a stretch running straight into one stands still, so the picture
 * never jumps between two words.
 *
 * The zoom is about a point that stays put: the top of the speaker's face, as the owner's do (their zooms hold the
 * point a sixth of the way down the face, x 0.45 to 0.50, y 0.28 to 0.33 of the frame), so the head never rises
 * out of the frame. Worked out on the frame as shown, after any crop to the frame's shape, so it composes with a
 * crop that follows the speaker.
 */

/** A shot's zoom: keys on the shot's own clock, the point held still, and how far into the shot a piece starts. */
export interface ShotZoom {
  keys: { t: number; zoom: number; ease: Ease }[]
  /** The point of the frame that stays put, as shares of the frame. */
  at: { x: number; y: number }
  /** Seconds into the shot where this piece's picture starts. */
  offset: number
  /** How long the shot is. */
  length: number
}

/** A run of the speaker's picture with no cut in it: its pieces, in playing order, and the shot of theirs just before. */
interface Shot {
  pieces: number[]
  start: number
  end: number
  source: string
  /** The speaker's shot cut straight to this one, or null where something else came between. */
  before: Shot | null
  /**
   * False where the picture runs straight on from the stretch before it, which a move of a beat's own was framing:
   * it may push in from the whole frame where that move left it, but never jump closer, for there is no cut.
   */
  cut: boolean
}

/** Where the zoom holds without a face to go by: a little above the middle, where a head usually is. */
const NO_FACE = { x: 0.5, y: 0.4 }
/** A push carried up to a punch is drawn through keys this far apart: straight lines between them, a hair off its curve. */
const PUSH_STEP = 0.25
/** The closest a punch on top of a push goes: the owner's tightest held framing in Tech Expensive. */
const MAX_ZOOM = 1.32
/** Two pieces this close in the recording, and in the edit, are one shot. */
const JOIN_SEC = 0.045
/** How near a join is to a cut the recording already had for it to be that cut: edit/resolve sets it there, to a hair. */
const ON_CUT_SEC = 0.004
/**
 * The least of a shot left after a punch-in's word, where the punch does not start the shot: "i dont need to do fast
 * zooms at the end of a clip" (the owner, 14 December 2026, of punches 0.4 to 0.6 s before the cut). Theirs land
 * about 1.3 s before it.
 */
const PUNCH_ROOM_SEC = 1
/**
 * How long a shot a transition brought in holds before a punch-in: the whip already moved it, and a snap straight
 * after reads as one move piled on another (theirs held 1.1 s after the whip at 55.4 s in RXQjPGBKwQQ).
 */
const SETTLE_SEC = 1

function ownPicture(beat: Beat | undefined): boolean {
  const t = beat?.treatment
  return !!t && t.frame === 'speaker' && !t.grid && !(t.angle && t.angle.source)
}

/**
 * Whether the edit's camera runs a beat's punch-in itself, inside the shot its word lands in: on the speaker's own
 * picture, while the camera has a punch. The beat keeps the move, so it reads and can be taken off as before.
 */
export function absorbed(cut: Pick<Cut, 'operator'>, t: Pick<Treatment, 'camera' | 'frame'> | undefined): boolean {
  return !!cut.operator?.punch && t?.camera?.kind === 'punch-in' && t.frame === 'speaker'
}

/** The move a beat makes over the speaker's picture on its own: its camera, less a punch-in the edit's camera runs. */
export function beatMove(cut: Pick<Cut, 'operator'>, t: Pick<Treatment, 'camera' | 'frame'> | undefined): Camera | undefined {
  return t && !absorbed(cut, t) ? t.camera : undefined
}

/**
 * The edit's runs of the speaker's own picture, each a shot with no cut in it. A run is split too where beats with a
 * move of their own start or stop, so the stretch the edit's camera may frame is its own (Shot.cut false).
 *
 * A cut the recording already had between two beats (Source.cuts: a take the speaker cut themselves before it came
 * here) is a cut like any other, and the next shot starts at the usual framing. Taken for one shot, the last 18 s of
 * the owner's news Short punched in on one word and stayed there through five of their cuts (9 December 2026),
 * where all 23 of their own Shorts go back on every cut.
 */
function shotsOf(cut: Cut, resolved: Resolved, sources: readonly Pick<Source, 'id' | 'cuts'>[]): Shot[] {
  const beats = new Map(cut.beats.map((b) => [b.id, b]))
  const moved = (q: Piece): boolean => !!beatMove(cut, beats.get(q.beat)?.treatment)
  const shots: Shot[] = []
  let open: Shot | null = null
  let last: Piece | null = null
  for (let i = 0; i < resolved.pieces.length; i++) {
    const p = resolved.pieces[i]
    if (!ownPicture(beats.get(p.beat))) {
      // Something else on screen: the speaker coming back follows nothing of theirs.
      open = null
      last = null
      continue
    }
    const span = pictureSpan(p)
    const moving = (q: Piece): boolean => q.hold === undefined && !q.reverse
    const owned = sources.find((s) => s.id === p.source)?.cuts?.some((c) => Math.abs(c - span.srcStart) <= ON_CUT_SEC) ?? false
    const runsOn =
      !!open &&
      !!last &&
      !owned &&
      last.source === p.source &&
      !p.transition &&
      moving(p) &&
      moving(last) &&
      Math.abs(span.srcStart - pictureSpan(last).srcEnd) <= JOIN_SEC &&
      Math.abs(span.outStart - pictureSpan(last).outEnd) <= JOIN_SEC
    if (open && last && runsOn && moved(p) === moved(last)) {
      open.pieces.push(i)
      open.end = span.outEnd
    } else {
      const shot: Shot = { pieces: [i], start: span.outStart, end: span.outEnd, source: p.source, before: open, cut: !runsOn }
      shots.push(shot)
      open = shot
    }
    last = p
  }
  return shots
}

/** Whether a move of a beat's own ends on the whole frame, so the picture can run on from it without a jump. */
function endsWhole(cut: Cut, beat: Beat | undefined): boolean {
  const m = beatMove(cut, beat?.treatment)
  if (!m) return true
  return (m.kind === 'glide' && m.back !== undefined) || m.kind === 'pull-out'
}

/** The speaker's face at a moment of the recording, as shares of the frame shown: its middle across and its top. */
function faceIn(
  cut: Cut,
  beat: Beat,
  piece: Piece,
  source: Source,
  aspect: number
): { x: number; top: number; h: number } | null {
  const samples = source.faces?.samples
  if (!samples?.length || source.width <= 0 || source.height <= 0) return null
  const srcSec = pictureSpan(piece).srcStart + 0.2
  let near = samples[0]
  for (const s of samples) if (Math.abs(s.t - srcSec) < Math.abs(near.t - srcSec)) near = s
  if (Math.abs(near.t - srcSec) > 3 || near.faces.length === 0) return null
  const [fx, fy, fw, fh] = near.faces.reduce((a, f) => (f[2] * f[3] > a[2] * a[3] ? f : a))
  const win = coverWindow(source.width / source.height, aspect)
  const keys = pieceFraming(cut, beat.treatment, piece, source.subject)
  const left = keys ? windowShare(frameAt(keys, 0), source, aspect) * (1 - win.fw) : (1 - win.fw) / 2
  const top = (1 - win.fh) / 2
  return { x: (fx + fw / 2 - left) / win.fw, top: (fy - top) / win.fh, h: fh / win.fh }
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/** The point a zoom holds still, as shares of the frame, from a face found there: its middle across, a sixth down it. */
function heldPoint(face: { x: number; top: number; h: number } | null): { x: number; y: number } {
  return face ? { x: clamp(face.x, 0.15, 0.85), y: clamp(face.top + face.h / 6, 0.1, 0.7) } : NO_FACE
}

/**
 * Where a punch-in under the edit's camera starts and lands, as centres on the recording (edit/camera's from and
 * to): from the whole frame, in to `zoom` about the top of the speaker's face at `srcSec`, as the owner's punches
 * hold it. A move of a beat's own shows the recording cropped in the middle, so that is the frame it works on.
 * Null without a face read near then.
 */
export function punchAim(
  cut: Pick<Cut, 'aspect'>,
  source: Pick<Source, 'width' | 'height' | 'faces'>,
  srcSec: number,
  zoom: number
): { from: { x: number; y: number }; to: { x: number; y: number } } | null {
  const samples = source.faces?.samples
  if (!samples?.length || source.width <= 0 || source.height <= 0) return null
  let near = samples[0]
  for (const s of samples) if (Math.abs(s.t - srcSec) < Math.abs(near.t - srcSec)) near = s
  if (Math.abs(near.t - srcSec) > 3 || near.faces.length === 0) return null
  const [fx, fy, fw, fh] = near.faces.reduce((a, f) => (f[2] * f[3] > a[2] * a[3] ? f : a))
  const win = coverWindow(source.width / source.height, frameAspect(cut, source))
  const left = (1 - win.fw) / 2
  const top = (1 - win.fh) / 2
  const p = heldPoint({ x: (fx + fw / 2 - left) / win.fw, top: (fy - top) / win.fh, h: fh / win.fh })
  const r = (v: number): number => Math.round(v * 10000) / 10000
  return {
    from: { x: 0.5, y: 0.5 },
    to: { x: r(left + win.fw * (p.x + (0.5 - p.x) / zoom)), y: r(top + win.fh * (p.y + (0.5 - p.y) / zoom)) }
  }
}

/**
 * Each piece's zoom from the edit's camera, in playing order: null where it stands still at the usual framing, or
 * where the edit has no camera of its own.
 */
export function operatorZooms(cut: Cut, resolved: Resolved, sources: Source[]): (ShotZoom | null)[] {
  const out: (ShotZoom | null)[] = resolved.pieces.map(() => null)
  const style: Operator | undefined = cut.operator
  if (!style || (!style.push && !style.tight && !style.punch)) return out
  const beats = new Map(cut.beats.map((b) => [b.id, b]))
  const bySource = new Map(sources.map((s) => [s.id, s]))
  const shots = shotsOf(cut, resolved, sources)
  /** Whether the operator may frame a shot: nothing of its own, and the pixels to go closer. */
  const free = (shot: Shot): boolean => {
    const source = bySource.get(shot.source)
    if (!source || !punchable(cut, source)) return false
    return shot.pieces.every((i) => {
      const p = resolved.pieces[i]
      const t = beats.get(p.beat)?.treatment
      if (!t || beatMove(cut, t) || t.zoom > 1.001 || p.hold !== undefined || p.reverse) return false
      // A screen recording with the speaker in a window: a zoom would crop the page and push them off the edge.
      return !(source.screen && windowDuring(source.screen, p.srcStart, p.srcEnd))
    })
  }
  // The punch-ins the camera runs: where each lands on the edit's clock, and how.
  const punches: { at: number; move: Camera }[] = []
  for (const b of cut.beats) {
    if (!absorbed(cut, b.treatment)) continue
    const move = b.treatment.camera!
    const word = move.word ? resolved.words.find((w) => w.id === move.word && w.beat === b.id) : undefined
    const first = resolved.pieces.find((p) => p.beat === b.id)
    const at = word ? word.outStart : first ? pictureSpan(first).outStart : null
    if (at !== null) punches.push({ at, move })
  }
  /** What each shot did, for the one after it: still at the usual framing, or not. */
  const stood = new Map<Shot, boolean>()
  // A stretch running straight on into a move of a beat's own, with no cut between, ends where that move starts:
  // on the whole frame, so it stands still.
  const intoMove = new Set(shots.filter((s) => !s.cut && s.before).map((s) => s.before as Shot))
  // A shot running straight into a split that slides in (edit/slide) meets it on the whole frame, so the picture
  // moving down under the seam is the very one on screen: from a cut it starts closer and eases out to it, as the
  // owner's slow pull-outs run (1.3% a second on their Meta Short, measured 9 December 2026); otherwise it stands still.
  const slides = splitSlides(cut, resolved, sources)
  const intoSlide = new Set(shots.filter((s) => (slides[s.pieces[s.pieces.length - 1] + 1]?.in ?? 0) > 0))
  let since = 0
  for (const shot of shots) {
    const before = shot.before
    const length = shot.end - shot.start
    // Running straight on from a move of a beat's own, only where that move has come back to the whole frame.
    const after = before ? beats.get(resolved.pieces[before.pieces[before.pieces.length - 1]].beat) : undefined
    const ok = free(shot) && (shot.cut || endsWhole(cut, after)) && !intoMove.has(shot)
    let keys: ShotZoom['keys'] | null = null
    const cameIn = !!resolved.pieces[shot.pieces[0]].transition
    const punch = punches.find((p) => {
      if (p.at < shot.start - 0.02 || p.at >= shot.end - 0.1) return false
      const into = p.at - shot.start
      if (cameIn && into < SETTLE_SEC) return false
      // From the cut, a punch has the whole shot; later, it needs room before the next cut.
      return into < 0.04 || shot.end - p.at >= PUNCH_ROOM_SEC
    })
    if (intoSlide.has(shot)) {
      const push = style.push
      if (ok && push && shot.cut && length >= push.minSec)
        keys = [
          { t: 0, zoom: push.zoom, ease: 'linear' },
          { t: length, zoom: 1, ease: 'in-out' }
        ]
    } else if (ok && punch && style.punch) {
      // Still until its word, or from the cut when the word starts the shot; in, and held to the cut.
      const at = Math.max(0, punch.at - shot.start)
      const zoom = punch.move.zoom ?? style.punch.zoom
      const sec = punch.move.sec ?? style.punch.sec
      const e: Ease = punch.move.ease ?? 'punch'
      const push = style.push
      if (push && length >= push.minSec && at >= push.minSec) {
        // A long take pushes in until the word, and the punch lands on top of where the push has got to (as
        // Tech Expensive runs a punch and a push in one shot). The push to there, a key every quarter second.
        const pushed: ShotZoom['keys'] = [{ t: 0, zoom: 1, ease: 'linear' }]
        const ahead = (t: number): number => Math.exp(Math.log(push.zoom) * ease('in-out', t / push.sec))
        for (let t = PUSH_STEP; t < at; t += PUSH_STEP) pushed.push({ t, zoom: ahead(t), ease: 'linear' })
        const there = ahead(at)
        keys = [...pushed, { t: at, zoom: there, ease: 'linear' }, { t: at + sec, zoom: Math.min(MAX_ZOOM, there * zoom), ease: e }]
      } else
        keys =
          at < 0.04
            ? [
                { t: 0, zoom: 1, ease: 'linear' },
                { t: sec, zoom, ease: e }
              ]
            : [
                { t: 0, zoom: 1, ease: 'linear' },
                { t: at, zoom: 1, ease: 'linear' },
                { t: at + sec, zoom, ease: e }
              ]
    } else if (ok && style.push && length >= style.push.minSec) {
      keys = [
        { t: 0, zoom: 1, ease: 'linear' },
        { t: style.push.sec, zoom: style.push.zoom, ease: 'in-out' }
      ]
    } else if (ok && shot.cut && style.tight && before && before.source === shot.source && stood.get(before)) {
      // A cut from one shot of the speaker to the next: every so often it lands closer.
      since++
      if (since >= style.tight.every) {
        since = 0
        keys = [{ t: 0, zoom: style.tight.zoom, ease: 'linear' }]
      }
    }
    stood.set(shot, ok && keys === null)
    if (!keys) continue
    const first = resolved.pieces[shot.pieces[0]]
    const beat = beats.get(first.beat)!
    const source = bySource.get(shot.source)!
    const face = faceIn(cut, beat, first, source, frameAspect(cut, source))
    const at = heldPoint(face)
    for (const i of shot.pieces) {
      out[i] = { keys, at, offset: pictureSpan(resolved.pieces[i]).outStart - shot.start, length }
    }
  }
  return out
}

/** How close a shot's zoom is `t` seconds into its piece's picture: eased between its keys, evenly in scale. */
export function shotZoomAt(z: ShotZoom, t: number): number {
  const at = t + z.offset
  const { keys } = z
  if (at <= keys[0].t) return keys[0].zoom
  const last = keys[keys.length - 1]
  if (at >= last.t) return last.zoom
  let i = 1
  while (keys[i].t < at) i++
  const a = keys[i - 1]
  const b = keys[i]
  const e = ease(b.ease, (at - a.t) / Math.max(1e-9, b.t - a.t))
  return Math.exp(Math.log(a.zoom) + (Math.log(b.zoom) - Math.log(a.zoom)) * e)
}

/**
 * A shot's zoom as a camera plan over a picture already the frame's shape (fw and fh of 1), for the export's
 * perspective filter (render/camera): the window's middle at each key is where it keeps the held point still.
 * Between keys the middle moves with the eased progress while the zoom moves evenly in scale, so the held point
 * strays by under a thousandth of the frame on a 1.15 punch.
 */
export function shotPlan(z: ShotZoom): CameraPlan {
  const keys: Key[] = z.keys.map((k) => ({
    t: k.t,
    zoom: k.zoom,
    x: z.at.x + (0.5 - z.at.x) / k.zoom,
    y: z.at.y + (0.5 - z.at.y) / k.zoom,
    ease: k.ease
  }))
  return { keys, shake: null, fw: 1, fh: 1 }
}

/** The CSS for a shot's zoom on a picture filling the frame: scale about the held point. */
export function shotTransform(z: ShotZoom, t: number, zoom = 1): { transform: string; transformOrigin: string } | null {
  const v = shotZoomAt(z, t) * zoom
  if (v <= 1.0005) return null
  return { transform: `scale(${v.toFixed(5)})`, transformOrigin: `${(z.at.x * 100).toFixed(3)}% ${(z.at.y * 100).toFixed(3)}%` }
}

/**
 * The part of the frame a shot's zoom shows at `t`, as shares of the frame: for anything lined up with the
 * picture (a cut-out, a face), as a punch-in's crop is.
 */
export function shotWindow(z: ShotZoom, t: number): { x: number; y: number; w: number; h: number } {
  const v = shotZoomAt(z, t)
  const w = 1 / v
  return { x: z.at.x * (1 - w), y: z.at.y * (1 - w), w, h: w }
}
