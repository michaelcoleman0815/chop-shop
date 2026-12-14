import { z } from 'zod'
import { pictureSpan, type Piece } from './resolve'
import type { Cut } from './schema'
import { srcToOut } from './timing'

/**
 * Following the speaker when a recording is cropped to a narrower frame: a
 * wide recording made vertical keeps the person in the window instead of
 * whatever is in the middle.
 *
 * Where the speaker is comes from face finding (main/track.ts detectFaces,
 * the Mac's Vision helper), a few times a second, kept with the recording as
 * `subject`. Here it becomes a calm camera: the window holds still while the
 * speaker moves a little, glides over when they move further, and cuts
 * straight across when the subject changes, so it never chases every nod. A
 * beat can be framed by hand instead (`framing`), which wins.
 *
 * Positions are the window's centre across the recording, 0 at the left edge
 * and 1 at the right; the window never leaves the picture.
 */

/** Where the speaker's face was, `hz` times a second from the start of the recording; null where none was found. */
export const SubjectSchema = z.object({
  hz: z.number().positive().max(30),
  x: z.array(z.number().min(0).max(1).nullable()).max(200000),
  // Added for clips cut from long recordings, so optional: absent is as before.
  /** Where the first sample sits in the recording, in seconds, when only part of it was looked at. */
  from: z.number().nonnegative().optional(),
  /**
   * The camera cuts of a switched feed, in seconds of the recording
   * (main/shots): the window cuts with the camera instead of gliding
   * through a shot it was never measuring.
   */
  cuts: z.array(z.number().nonnegative()).max(20000).optional(),
  /**
   * Of the cuts, the camera's own, in seconds of the recording; the rest are turns to another speaker. A beat
   * framed by hand keeps its framing through a turn, and gives it up only where the camera cuts away.
   */
  shots: z.array(z.number().nonnegative()).max(20000).optional(),
  /**
   * Where each speaker sits across a shot that holds them all (shared/speakers/seats), by speaker: what
   * framing a beat on the one listening uses, in a two-shot cropped to a narrower frame.
   */
  seats: z
    .array(z.object({ speaker: z.number().int().nonnegative(), x: z.number().min(0).max(1) }))
    .max(16)
    .optional()
})
export type Subject = z.infer<typeof SubjectSchema>

/**
 * The speaker across a recording from the faces found in it: at each sample
 * the largest face, except that staying with the face it was on is worth
 * something, so two people of a size do not trade places frame to frame.
 * `from` is where the samples start in the recording, when only a stretch
 * of it was looked at; their times are counted from there.
 */
export function subjectFrom(
  samples: {
    t: number
    faces: { x: number; y: number; w: number; h: number }[]
    people?: { x: number; y: number; w: number; h: number }[]
  }[],
  durationSec: number,
  hz = 2,
  from = 0
): Subject {
  const x: (number | null)[] = new Array(Math.max(1, Math.ceil(durationSec * hz))).fill(null)
  let previous: number | null = null
  for (const s of [...samples].sort((a, b) => a.t - b.t)) {
    const i = Math.round(s.t * hz)
    // With no face, a speaker turned away is still a body: the nearest one standing as tall as a speaker does.
    const bodies = (s.people ?? []).filter((p) => p.h >= SPEAKER_BODY)
    const seen: { x: number; y: number; w: number; h: number }[] =
      s.faces.length > 0 ? s.faces : previous !== null ? bodies : []
    if (i < 0 || i >= x.length || seen.length === 0) continue
    const faced = seen === s.faces
    const best: { c: number; score: number } = seen
      .map((f) => {
        const c = f.x + f.w / 2
        const away = previous === null ? 0 : Math.abs(c - previous)
        // A face by its size, staying with the one it was on worth a little; a body by how near it stands.
        return { c, score: faced ? f.w * f.h - away * 0.05 : -away }
      })
      .reduce((a, b) => (b.score > a.score ? b : a))
    previous = best.c
    x[i] = Math.min(1, Math.max(0, Math.round(best.c * 1e4) / 1e4))
  }
  return from > 0 ? { hz, x, from } : { hz, x }
}

/** A body this tall, as a share of the picture's height, is the speaker's where no face is seen. */
const SPEAKER_BODY = 0.45

/** A body this tall, as a share of the picture's height, stands between the camera and the room. */
const NEAR_BODY = 0.6

/**
 * How much of a stretch is filmed through the crowd: the share of samples with two or more people standing
 * close to the camera, as a service's camera at the back of the room sees the preacher between the
 * shoulders of the congregation. From the front the preacher is one body; a people count Vision did not
 * give (YuNet, an older helper) is none.
 */
export function crowdShare(samples: { people?: { h: number }[] }[]): number {
  if (samples.length === 0) return 0
  const crowded = samples.filter((s) => (s.people ?? []).filter((p) => p.h >= NEAR_BODY).length >= 2).length
  return crowded / samples.length
}

/** A point the window passes through: its centre at a moment of the recording. */
export interface FrameKey {
  t: number
  x: number
  /**
   * How fast the window is moving there, in shares of the picture's width a second: a followed path passes
   * through its keys at speed, on one smooth curve. Absent, still, so a move between two keys eases in and out.
   */
  v?: number
}

export interface ReframeOptions {
  /** The window keeps its aim until the speaker is this far from it, as a share of the picture's width. */
  deadzone: number
  /** How long the window takes over a move: its path is smoothed over about this long, so it never starts or stops dead. */
  glideSec: number
  /** A jump this far, as a share of the picture's width, is a new subject: the window cuts over instead of gliding. */
  cutOver: number
  /** Samples averaged either side, so one stray detection does not move the window. */
  smoothing: number
  /**
   * How far from the window's middle the speaker may get while it moves, as a share of the picture's width: a path
   * smooth enough not to jolt lags a preacher who paces, so it is kept within this of them. No less than the
   * deadzone, or it pulls the window through the stillness the deadzone keeps. Unset, it is not held.
   */
  reach?: number
  /**
   * One framing a shot, as podcast editors frame a seated conversation: the window holds on the middle of
   * where the speaker was across each stretch between cuts (the camera's, or a turn to the other person),
   * and moves only by cutting at those cuts, never by gliding or following a gesture.
   */
  locked?: boolean
}

export const DEFAULT_REFRAME: ReframeOptions = { deadzone: 0.06, glideSec: 0.9, cutOver: 0.3, smoothing: 2, reach: 0.06 }

/**
 * The window's path across a recording: keys it moves through, eased between
 * them, on one smooth curve where it follows someone (`followed`). Missing
 * samples hold where it was; a recording with no face at all stays in the
 * middle. Where a switched feed cuts to another camera (`cuts`), the window
 * cuts with it, jumping to where the speaker is in the new shot, and no
 * smoothing ever reaches across a cut.
 */
export function planReframe(subject: Subject, opts: ReframeOptions = DEFAULT_REFRAME): FrameKey[] {
  const xs = subject.x
  const step = 1 / subject.hz
  const from = subject.from ?? 0
  const cuts = [...(subject.cuts ?? [])].sort((a, b) => a - b)
  if (opts.locked) return lockedPath(xs, step, from, cuts)
  // Which shot a moment is in: samples either side of a camera cut are never mixed.
  const shotAt = (t: number): number => {
    let n = 0
    while (n < cuts.length && cuts[n] <= t) n++
    return n
  }
  const shots = xs.map((_, i) => shotAt(from + i * step))
  // A median of the samples around each one, in its own shot: a moment's misdetection does not count.
  const steady = xs.map((x, i) => {
    if (x === null) return null
    const lo = Math.max(0, i - opts.smoothing)
    const near = xs
      .slice(lo, i + opts.smoothing + 1)
      .filter((v, k): v is number => v !== null && shots[lo + k] === shots[i])
    const sorted = [...near].sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)]
  })
  if (steady.every((x) => x === null)) return [{ t: from, x: 0.5 }]
  return followed(steady, shots, step, from, cuts, opts)
}

/** How long before a cut's first frame the window takes the new shot's framing. */
const SWITCH_SEC = 2e-3

/** How many times a followed path is pulled back within reach of the speaker and smoothed again. */
const REACH_PASSES = 80

/** How far out of reach a followed path may still be once it is done, as a share of the picture's width: a pixel or so. */
const REACH_SLACK = 2e-4

/** How far a followed path's keys may stray from the curve they were taken from, as a share of the picture's width. */
const KEY_SLACK = 1e-4

/** The most readings one pair of a followed path's keys spans, so a long still stretch still has keys now and then. */
const KEY_SPAN = 40

/**
 * The window's path through a single camera's picture, as one smooth curve rather than a move at each reading: it
 * aims where the speaker is and holds that aim until they are further than the deadzone from it, and the aim is
 * smoothed over about glideSec, so the window speeds up and slows down gently and never starts or stops dead. Where
 * the smoothing would leave the speaker further than `reach` from where it looks, the path is pulled back towards them
 * and smoothed again. It cuts, never pans, with the camera and to someone new (cutOver). A follow that reached each
 * reading as it came, stopping at every one, jolted all the way through a sermon (the owner, 13 December 2026).
 */
function followed(
  steady: (number | null)[],
  shots: number[],
  step: number,
  from: number,
  cuts: number[],
  opts: ReframeOptions
): FrameKey[] {
  // The stretches followed as one: a shot's readings from where the speaker is first seen in it, split where they
  // jump by cutOver or more (someone else). Out of sight, they are held where they were last seen.
  const runs: { shot: number; start: number; face: number[]; aim: number[] }[] = []
  let at = 0
  steady.forEach((seen, i) => {
    const run = runs[runs.length - 1]
    if (seen === null) {
      if (run && run.shot === shots[i]) {
        run.face.push(run.face[run.face.length - 1])
        run.aim.push(at)
      }
      return
    }
    if (!run || run.shot !== shots[i] || Math.abs(seen - at) >= opts.cutOver) {
      runs.push({ shot: shots[i], start: i, face: [seen], aim: [seen] })
      at = seen
      return
    }
    if (Math.abs(seen - at) > opts.deadzone) at = seen
    run.face.push(seen)
    run.aim.push(at)
  })
  const sigma = opts.glideSec / step
  const keys: FrameKey[] = []
  runs.forEach((run, r) => {
    const aimed = smoothed(run.aim, sigma)
    let path = aimed
    const reach = opts.reach
    if (reach !== undefined) {
      // Each pass smooths how far the path is still out of reach and adds it to the pulls before, so the pull spreads
      // round where the speaker got away and the window otherwise moves when they do, not seconds before. Kept
      // instead of added, a pull smoothed again each pass settled short: on a preacher crossing a fifth of the
      // picture in a second the window kept them at three quarters of the way to its edge (13 December 2026).
      for (let pass = 0; pass < REACH_PASSES; pass++) {
        const out = path.map((x, i) => Math.min(run.face[i] + reach, Math.max(run.face[i] - reach, x)) - x)
        if (out.every((o) => Math.abs(o) < REACH_SLACK)) break
        const pull = smoothed(out, sigma / 2, true)
        path = path.map((x, i) => x + pull[i])
      }
    }
    const start = from + run.start * step
    const pace = (i: number): number => {
      const a = Math.max(0, i - 1)
      const b = Math.min(path.length - 1, i + 1)
      return b > a ? (path[b] - path[a]) / ((b - a) * step) : 0
    }
    const curve = path.map((x, i) => moving(start + i * step, x, pace(i)))
    if (r === 0) {
      // Not seen at first: still where they are first seen, until then.
      if (start > from + 1e-9) {
        keys.push({ t: from, x: path[0] })
        curve[0] = moving(start, path[0], 0)
      }
    } else {
      // The camera's cut into this shot, or, for someone new in the same shot, just after the moment they are seen.
      const jump = run.shot !== runs[r - 1].shot ? cuts[run.shot - 1] - SWITCH_SEC : start + 1e-3
      const last = keys[keys.length - 1]
      const hold = Math.max(jump - 1e-3, last.t + 1e-6)
      const land = hold + 1e-3
      // Seen up to the jump, the window runs into it at its speed, and out of it at the speed the new path starts
      // with, as a camera's picture does through a cut. Out of sight for a while either side, it is still there.
      const into = hold - last.t <= 2 * step ? (last.v ?? 0) : 0
      const out = start - land <= 2 * step ? (curve[0].v ?? 0) : 0
      keys[keys.length - 1] = moving(last.t, last.x, into)
      curve[0] = moving(start, path[0], out)
      const before = last.x + into * (hold - last.t)
      const after = path[0] - out * (start - land)
      if (Math.abs(after - before) > 1e-6) keys.push(moving(hold, before, into), moving(land, after, out))
    }
    const done = keys.length ? keys[keys.length - 1].t + 1e-6 : -Infinity
    keys.push(...sparse(curve.filter((k) => k.t > done)))
  })
  return keys
}

/** A key, with its speed where it has one. */
function moving(t: number, x: number, v: number): FrameKey {
  return Math.abs(v) > 1e-9 ? { t, x, v } : { t, x }
}

/**
 * A list smoothed with a Gaussian `sigma` entries wide. Past either end it runs on as it was going (turned about
 * the end), so a steady walk stays steady to the end of its shot rather than slowing as if the speaker had stopped,
 * and a still stretch stays exactly where it is; or, `held`, it stays as it ends.
 */
function smoothed(xs: number[], sigma: number, held = false): number[] {
  if (sigma < 1e-3 || xs.length < 2) return xs.slice()
  const r = Math.ceil(sigma * 3)
  const w = Array.from({ length: 2 * r + 1 }, (_, k) => Math.exp(-((k - r) ** 2) / (2 * sigma * sigma)))
  const total = w.reduce((a, b) => a + b, 0)
  const last = xs.length - 1
  const at = (j: number): number =>
    held
      ? xs[Math.min(last, Math.max(0, j))]
      : j < 0
        ? 2 * xs[0] - xs[Math.min(last, -j)]
        : j > last
          ? 2 * xs[last] - xs[Math.max(0, 2 * last - j)]
          : xs[j]
  return xs.map((x, i) => {
    let sum = 0
    for (let k = -r; k <= r; k++) sum += (at(i + k) - x) * w[k + r]
    return x + sum / total
  })
}

/**
 * A curve's keys with those it can do without left out: one is kept only where the keys either side of it, with their
 * speeds, would draw the curve further than KEY_SLACK from where it runs, at a key or halfway between two.
 */
function sparse(curve: FrameKey[]): FrameKey[] {
  if (curve.length < 3) return curve
  const kept = [curve[0]]
  let a = 0
  while (a < curve.length - 1) {
    let b = a + 1
    while (b + 1 < curve.length && b + 1 - a <= KEY_SPAN && drawsCurve(curve, a, b + 1)) b++
    kept.push(curve[b])
    a = b
  }
  return kept
}

/** Whether keys `a` and `b` of a curve alone draw it, within KEY_SLACK, through every key between them and halfway on. */
function drawsCurve(curve: FrameKey[], a: number, b: number): boolean {
  for (let i = a; i < b; i++) {
    const mid = (curve[i].t + curve[i + 1].t) / 2
    if (Math.abs(eased(curve[a], curve[b], curve[i].t) - curve[i].x) > KEY_SLACK) return false
    if (Math.abs(eased(curve[a], curve[b], mid) - eased(curve[i], curve[i + 1], mid)) > KEY_SLACK) return false
  }
  return true
}

/**
 * Where the window is between two keys: through each at its speed (still, where it has none), on a cubic, so a move
 * between two still keys eases in and out and a followed path runs on without stopping at its keys.
 */
function eased(a: FrameKey, b: FrameKey, t: number): number {
  const span = b.t - a.t
  if (span <= 1e-9) return b.x
  const k = (t - a.t) / span
  return a.x + (b.x - a.x) * (k * k * (3 - 2 * k)) + span * ((a.v ?? 0) * k * (1 - k) * (1 - k) - (b.v ?? 0) * k * k * (1 - k))
}

/** How fast the window moves at a moment, in shares of the picture's width a second (eased, differentiated). */
function speedAt(keys: FrameKey[], t: number): number {
  const i = keys.findIndex((k) => t <= k.t)
  if (i <= 0) return 0
  const a = keys[i - 1]
  const b = keys[i]
  const span = b.t - a.t
  // A cut has no speed.
  if (span < 0.01) return 0
  const k = (t - a.t) / span
  return (b.x - a.x) * 6 * k * (1 - k) / span + (a.v ?? 0) * (1 - k) * (1 - 3 * k) - (b.v ?? 0) * k * (2 - 3 * k)
}

/** Locked, a stretch whose speaker sits within this of the last framing keeps it. */
const LOCKED_STAY = 0.02

/** One framing a stretch between cuts, cutting from each to the next: ReframeOptions.locked. */
function lockedPath(xs: (number | null)[], step: number, from: number, cuts: number[]): FrameKey[] {
  const end = from + xs.length * step
  const bounds = [from, ...cuts.filter((c) => c > from && c < end), end]
  const keys: FrameKey[] = []
  let at: number | null = null
  for (let k = 0; k < bounds.length - 1; k++) {
    const [a, b] = [bounds[k], bounds[k + 1]]
    const seen = xs.filter((x, i): x is number => x !== null && from + i * step >= a && from + i * step < b)
    // A stretch with no face seen holds where the window was.
    if (seen.length === 0) continue
    const sorted = [...seen].sort((p, q) => p - q)
    const x = sorted[Math.floor(sorted.length / 2)]
    if (at === null) {
      keys.push({ t: from, x })
      at = x
    }
    // Across a cut to much the same place, the window stays where it is rather than jolt a hair.
    else if (Math.abs(x - at) > LOCKED_STAY) {
      // Switched a hair before the cut's first frame, so a picture that opens on that frame (an edit point set
      // just before it) opens framed for it; no frame falls between.
      const before = Math.max(a - SWITCH_SEC - 1e-3, keys[keys.length - 1].t + 1e-6)
      keys.push({ t: before, x: at }, { t: before + 1e-3, x })
      at = x
    }
  }
  return keys.length ? keys : [{ t: from, x: 0.5 }]
}

/**
 * Whether a recording's speaker is framed one shot at a time (ReframeOptions.locked): a seated conversation,
 * with the seats found, or a switched feed of several cameras. Someone walking about a single camera's
 * picture is followed instead.
 */
export function framedByShot(subject: Subject | undefined): boolean {
  return !!subject && ((subject.seats?.length ?? 0) > 1 || (subject.cuts?.length ?? 0) > 0)
}

/** Where the window looks at a moment of the recording. */
export function frameAt(keys: FrameKey[], t: number): number {
  if (keys.length === 0) return 0.5
  if (t <= keys[0].t) return keys[0].x
  for (let i = 1; i < keys.length; i++) if (t <= keys[i].t) return eased(keys[i - 1], keys[i], t)
  return keys[keys.length - 1].x
}

/**
 * Where a window of a frame's shape sits across a picture of the recording's
 * shape, scaled to cover the frame, to look at `x`: the left edge of the
 * window as a share of the room it can move in, 0 to 1. A picture no wider
 * than the frame has no room, and sits as it is.
 */
export function windowShare(x: number, picture: { width: number; height: number }, frameAspect: number): number {
  const aspect = picture.height > 0 ? picture.width / picture.height : frameAspect
  if (aspect <= frameAspect + 1e-6) return 0.5
  const w = frameAspect / aspect
  return Math.min(1, Math.max(0, (x - w / 2) / (1 - w)))
}

/**
 * Where a piece's picture looks, as keys on its own clock from where its
 * picture starts (output seconds), or null for the middle as always. A beat
 * framed by hand holds there; otherwise, when the cut follows the speaker and
 * the recording knows where they were, the window's path through the piece,
 * through its speed. Backwards or frozen, it holds where the piece starts.
 */
export function pieceFraming(
  cut: { reframe?: boolean },
  treatment: { framing?: number | null; zoom?: number },
  piece: Piece,
  subject: Subject | undefined,
  opts: ReframeOptions = DEFAULT_REFRAME
): FrameKey[] | null {
  const hand = typeof treatment.framing === 'number' ? treatment.framing : null
  // Framed by hand on one camera's picture, a beat the feed cuts away from mid-way follows the new shot from
  // the cut: a crop on one seat of a two-shot shows a wall in the other camera's single.
  const handCut =
    hand !== null && framedByShot(subject)
      ? (subject?.shots ?? subject?.cuts ?? []).find(
          (c) => c > pictureSpan(piece).srcStart + 0.01 && c < pictureSpan(piece).srcEnd - 0.01
        )
      : undefined
  if (hand !== null && handCut === undefined) return [{ t: 0, x: hand }]
  if (hand === null && (!cut.reframe || !subject)) return null
  if (!subject) return [{ t: 0, x: hand ?? 0.5 }]
  // A beat punched in shows a narrower window: the speaker may stray only as far within it before it moves, and
  // it is held nearer them, or a preacher who walks is out of it before it follows. It moves as smoothly, and keeps
  // them as near its middle: held at the reach a wide window allows, a pacing preacher sat two fifths of the way to
  // the edge for long stretches (the owner's sermon clips, 13 December 2026).
  const zoom = treatment.zoom ?? 1
  const close: ReframeOptions = {
    ...opts,
    deadzone: opts.deadzone / zoom / 2,
    smoothing: Math.max(1, Math.round(opts.smoothing / zoom)),
    reach: opts.reach === undefined ? undefined : opts.reach / zoom / 2
  }
  // A seated conversation or a switched feed holds one framing a shot, punched in or not.
  const path = planReframe(subject, framedByShot(subject) ? { ...opts, locked: true } : zoom > 1.001 ? close : opts)
  const pic = piece.picture ?? piece
  if (piece.reverse || piece.hold !== undefined) return [{ t: 0, x: frameAt(path, pic.srcStart) }]
  const steps = piece.steps ?? [{ srcSec: piece.srcEnd - piece.srcStart, speed: 1 }]
  // Seconds of output from the picture's start for a moment of the recording.
  const out = (src: number): number => srcToOut(steps, src - piece.srcStart) - (pic.outStart - piece.outStart)
  // A key on the piece's clock: where the window is then, and how fast it moves through the piece's own seconds,
  // so a followed path runs on through the piece's ends and its speed changes instead of starting from still.
  const onClock = (src: number, t = out(src), x = frameAt(path, src), v = speedAt(path, src)): FrameKey => {
    const rate = (out(src + 1e-3) - out(src - 1e-3)) / 2e-3
    return v && rate > 1e-6 ? { t, x, v: v / rate } : { t, x }
  }
  const moved = (k: FrameKey): FrameKey => onClock(k.t, out(k.t), k.x, k.v ?? 0)
  if (hand !== null && handCut !== undefined) {
    // By hand until the cut, then the shot's own framing.
    const at = handCut - SWITCH_SEC
    const after = path.filter((k) => k.t > at && k.t < pic.srcEnd)
    const keys = [
      { t: 0, x: hand },
      { t: out(at - 1e-3), x: hand },
      onClock(handCut, out(at)),
      ...after.map(moved),
      onClock(pic.srcEnd)
    ]
    return keys.filter((k, i) => i === 0 || k.t > keys[i - 1].t + 1e-6)
  }
  const inside = path.filter((k) => k.t > pic.srcStart && k.t < pic.srcEnd)
  const keys = [onClock(pic.srcStart + SWITCH_SEC, 0), ...inside.map(moved), onClock(pic.srcEnd)]
  return keys.filter((k, i) => i === 0 || k.t > keys[i - 1].t + 1e-6)
}

/** How a beat's framing reads: "framed by hand at the left", "framed in the middle". */
export function describeFraming(x: number): string {
  const where = x < 0.34 ? 'at the left' : x > 0.66 ? 'at the right' : 'in the middle'
  return `framed by hand ${where}`
}

/** Room kept over the face, in face heights, when a picture is cropped from the top: the hair and a little air. */
const HEAD_ROOM = 0.7

/**
 * Where the top of a picture's window sits when the picture is taller than its box and is cropped top and foot, as a
 * share of its height: over the speaker's head with a little room, from the faces read through the piece (the
 * biggest face of each reading, its middle top and height). Null where no face was read then, which crops the middle
 * as always. A portrait take under a split's picture had been cut through the middle, taking the top of the head.
 * The export and the faces on screen both crop by it, clamped to what the picture has.
 */
export function headTop(source: FacesRead, span: { srcStart: number; srcEnd: number }): number | null {
  const face = middleFace(source, span)
  return face ? Math.max(0, face.top - HEAD_ROOM * face.height) : null
}

/** A recording's faces as read (Source.faces): the boxes [x, y, w, h] as shares of the picture, now and then. */
type FacesRead = { faces?: { everySec: number; samples: { t: number; faces: [number, number, number, number][] }[] } | null }

/** The biggest face of each reading through a piece, its middle top and height; null where none was read. */
function middleFace(source: FacesRead, span: { srcStart: number; srcEnd: number }): { top: number; height: number } | null {
  const reading = source.faces
  if (!reading) return null
  const near = reading.samples.filter((s) => s.t >= span.srcStart - reading.everySec && s.t <= span.srcEnd + reading.everySec)
  const faces = near.flatMap((s) => (s.faces.length ? [s.faces.reduce((a, f) => (f[2] * f[3] > a[2] * a[3] ? f : a))] : []))
  if (faces.length === 0) return null
  const middle = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  return { top: middle(faces.map((f) => f[1])), height: middle(faces.map((f) => f[3])) }
}

/**
 * Where the window starts over the face when the head breaks over a split's seam (Broll.pop), in face heights: hair
 * or a cap runs half a face or more over the face's box, so a tenth of the head or more rises over the seam, as a
 * tech Short's speaker's cap does (an eighth of his head; the owner's hair, a seventh).
 */
const POP_ROOM = 0.4
/** How far over the window the cut-out may reach, in face heights: the hair over the seam, and room to move. */
const POP_BAND = 0.5

/**
 * A split's speaker window with the head over the seam (Broll.pop), as shares of the picture's height: where the
 * window starts (`top`, lower than headTop's, under the top of the head), and how far over it the person is drawn
 * cut out (`band`), never past the picture's top. Null where no face was read through the piece, which keeps the
 * head under the seam. The export (cut-render) and the faces on screen (fx/masks) both place the speaker by it.
 */
export function headPop(source: FacesRead, span: { srcStart: number; srcEnd: number }): { top: number; band: number } | null {
  const face = middleFace(source, span)
  if (!face) return null
  const top = Math.max(0, face.top - POP_ROOM * face.height)
  return { top, band: Math.min(top, POP_BAND * face.height) }
}

/**
 * A split's speaker part with the head over the seam (headPop), worked out in the frame's rows for a picture of this
 * size cropped to fill a part of this size: where its window starts, as a share of the picture's height, clamped to
 * what it has, and how many rows over the part the cut-out reaches, even. Null where the part's height would
 * crop the picture's sides too, or there is no room over the window. The export draws by it, and the cut-out it
 * draws through is made by it (main/pop-masks).
 */
export function popRows(
  pop: { top: number; band: number },
  picture: { width: number; height: number },
  part: { width: number; height: number }
): { top: number; band: number } | null {
  if (picture.width <= 0 || picture.height <= 0) return null
  const rows = (picture.height * part.width) / picture.width
  if (rows < part.height + 8) return null
  const top = Math.min(pop.top, 1 - part.height / rows)
  const band = 2 * Math.floor((Math.min(top, pop.band) * rows) / 2)
  return band >= 8 ? { top, band } : null
}

/**
 * A cut with no head over any split's seam (Broll.pop): what an export does where the person cannot be cut out, so
 * the head stays under the seam and everything placed by the speaker's face agrees with it.
 */
export function withoutPops(cut: Cut): Cut {
  if (!cut.beats.some((b) => b.treatment.broll?.pop)) return cut
  return {
    ...cut,
    beats: cut.beats.map((b) => {
      const broll = b.treatment.broll
      if (!broll?.pop) return b
      const { pop: _pop, ...rest } = broll
      return { ...b, treatment: { ...b.treatment, broll: rest } }
    })
  }
}
