import type { FacesReading } from '../faces-reading'
import type { Rect, StreamLayout } from '../stream/layout'
import { cameraPlan, coverWindow, viewAt, type Camera, type CameraPlan, type Key, type Point } from './camera'
import { cutawayFit } from './fill'
import { beatPicture, cutawayAt, cutawayClock } from './playback'
import type { ShotZoom } from './operator'
import type { Resolved } from './resolve'
import type { Beat, Broll, Cut } from './schema'

/**
 * The camera over a cutaway filling the frame: the one person it shows kept in the middle as they move, and, with the
 * edit's camera on (Cut.operator), a slow zoom through every shot of it.
 *
 * A wide clip in an upright frame shows a third of its width, and it was taken from the middle, or from one point
 * given by hand. On the owner's news Short the speaker on stage moved from 0.37 to 0.48 across the stage while the crop
 * stayed at 0.36, so their face sat up to a quarter of the frame off ("faces are not centered, I wish there were slow
 * zooms on broll", 9 December 2026). An editor keyframes the crop after the person; so does this, smoothly, from the
 * faces read in the footage.
 *
 * Worked out once, as a cut whose cutaways carry their moves (framedCutaways), so the export, the captions and the
 * graphics placed by the faces in it all see the same picture.
 */

/** What a cutaway's camera needs of its footage, by its file: CutawayPictures (shared/faces) has it. */
export interface CutawayFootage {
  size(path: string): { width: number; height: number } | null
  faces(path: string): FacesReading | null
  layout?(path: string): StreamLayout | null
}

/** How fast a cutaway zooms, as a share of its scale a second: a slow push, seen on a 2 s shot without hurrying a 5 s one. */
export const CUTAWAY_ZOOM_RATE = 0.03
/** The most a cutaway's own slow zoom gets to, however long the shot. */
export const CUTAWAY_ZOOM_MAX = 1.15
/** Keys this far apart along a followed move: straight lines between them, a hair off the curve. */
const KEY_SEC = 0.1
/**
 * How softly the camera goes after a face: the spread, in seconds, of the stretch either side that each moment is
 * the average of. A head's bob and turn stay in the picture; where the person goes is followed, with no lag.
 */
const FOLLOW_SEC = 0.4
/** A face at least this tall, as a share of the footage, is one a shot is of. */
const FACE_TALL = 0.08
/** The next biggest face is at most this much of it, or the shot is of a group and nobody is followed. */
const NEXT_FACE = 0.5
/** How far down the frame the middle of a face sits in a shot framed closer, as a share of its height. */
const FACE_AT = 0.36
/** The share of the readings a person has to be in to be what the shot is of. */
const SEEN = 0.6
/** Two cutaways whose footage runs on this closely, in seconds, are one shot: a cut the speaker made under it. */
const RUNS_ON_SEC = 0.12

/** The moves that say how close and how fast, and can take where from the face: the rest go from somewhere to somewhere. */
const FOLLOWS: readonly Camera['kind'][] = ['push-in', 'pull-out', 'drift', 'punch-in', 'hold', 'settle']

/** A face at a moment of the footage, by its middle. */
interface Seen {
  t: number
  x: number
  y: number
  w: number
}

const median = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]

/**
 * The one person a stretch of footage is of: their face at each reading, in runs with no cut between them. Null where
 * it shows nobody, or several as big as each other.
 */
export function personIn(reading: FacesReading | null | undefined, fromSec: number, toSec: number): Seen[][] | null {
  if (!reading) return null
  const pad = 3 * FOLLOW_SEC
  const near = reading.samples.filter((s) => s.t >= fromSec - pad && s.t <= toSec + pad)
  const within = near.filter((s) => s.t >= fromSec - reading.everySec && s.t <= toSec + reading.everySec)
  const area = (f: readonly number[]): number => f[2] * f[3]
  const ranked = (s: FacesReading['samples'][number]) => [...s.faces].sort((a, b) => area(b) - area(a))
  const found = within.map(ranked).filter((f) => f.length > 0)
  if (found.length === 0 || found.length < within.length * SEEN) return null
  if (median(found.map((f) => f[0][3])) < FACE_TALL) return null
  if (median(found.map((f) => (f[1] ? area(f[1]) : 0) / area(f[0]))) > NEXT_FACE) return null
  const runs: Seen[][] = []
  let last: Seen | null = null
  for (const s of near) {
    const big = ranked(s)[0]
    if (!big) continue
    const seen: Seen = { t: s.t, x: big[0] + big[2] / 2, y: big[1] + big[3] / 2, w: big[2] }
    // Further than a face's width and a half between two readings is another shot, not a person moving.
    const jumped = !!last && Math.hypot(seen.x - last.x, seen.y - last.y) > 1.5 * Math.max(seen.w, last.w)
    if (!last || jumped) runs.push([])
    runs[runs.length - 1].push(seen)
    last = seen
  }
  return runs.length > 0 ? runs : null
}

/** Where the person is at `srcSec`, smoothed over the readings either side of it in the same run. */
function smoothed(runs: Seen[][], srcSec: number): Point {
  const gap = (run: Seen[]): number => Math.max(run[0].t - srcSec, srcSec - run[run.length - 1].t, 0)
  const run = runs.reduce((a, b) => (gap(b) < gap(a) ? b : a))
  // Off the end of what was read, as at the end.
  const at = Math.min(run[run.length - 1].t, Math.max(run[0].t, srcSec))
  let sum = 0
  let x = 0
  let y = 0
  for (const s of run) {
    const k = Math.exp(-(((s.t - at) / FOLLOW_SEC) ** 2) / 2)
    sum += k
    x += k * s.x
    y += k * s.y
  }
  return { x: x / sum, y: y / sum }
}

/** A beat's cutaway filling the frame and cropped to it: the only one a camera here moves. Null for any other. */
function filling(cut: Cut, beat: Beat, footage: CutawayFootage | null, frame: { width: number; height: number }): Broll | null {
  const t = beat.treatment
  if (t.frame !== 'broll' || !t.broll || t.grid || t.broll.reverse) return null
  const size = footage?.size(t.broll.path) ?? null
  return cutawayFit(cut, beat, size, frame) === 'cover' ? t.broll : null
}

/** A cutaway's place in the shot it is part of, which runs on under the speaker's cuts where its footage does. */
interface InShot {
  offset: number
  length: number
}

/** Each beat's cutaway in its shot: cutaways one after another whose footage runs straight on are one. */
function shotsOf(cut: Cut, resolved: Resolved, shown: Map<string, Broll>): Map<string, InShot> {
  const order = resolved.pieces.map((p) => p.beat).filter((b, i, all) => b !== all[i - 1])
  const out = new Map<string, InShot>()
  let run: string[] = []
  const start = (id: string): number => beatPicture(resolved, id)?.start ?? 0
  const end = (id: string): number => beatPicture(resolved, id)?.end ?? 0
  const close = (): void => {
    for (const id of run) out.set(id, { offset: start(id) - start(run[0]), length: end(run[run.length - 1]) - start(run[0]) })
    run = []
  }
  for (const id of order) {
    const b = shown.get(id)
    const before = run.length > 0 ? shown.get(run[run.length - 1]) : undefined
    const clock = before ? cutawayClock(resolved, run[run.length - 1], end(run[run.length - 1])) : null
    const runsOn =
      !!b &&
      !!before &&
      !!clock &&
      b.path === before.path &&
      !b.camera &&
      !before.camera &&
      (b.speed ?? 1) === (before.speed ?? 1) &&
      Math.abs(cutawayAt(before, clock.length, clock.length).srcSec - b.inSec) <= RUNS_ON_SEC
    if (!runsOn) close()
    if (b) run.push(id)
  }
  close()
  return out
}

/**
 * The cut with the camera of every cutaway that fills the frame worked out: its own move, or with the edit's camera on
 * a slow zoom (CUTAWAY_ZOOM_RATE), in on the person it shows, or out where it is of no one in particular, so the whole
 * of it is seen by the end. Where it shows one person and the move was not told where to look, they are kept in the
 * middle as they move. A hold with no aim says how close the shot starts, and the edit's slow zoom goes on from there:
 * on the same Short the captions sat on the white logo across the last CEO's shirt until the shot was 1.2x closer.
 * A stream stacked over itself (edit/stack) zooms inside each part (stackZooms).
 *
 * `footage` is what was read of the cutaways; where no faces were (the editor's preview) they zoom in on the middle. The same
 * cut comes back where nothing changes.
 */
export function framedCutaways(
  cut: Cut,
  resolved: Resolved,
  footage: CutawayFootage | null,
  frame: { width: number; height: number }
): Cut {
  const shown = new Map<string, Broll>()
  for (const b of cut.beats) {
    const broll = filling(cut, b, footage, frame)
    if (broll) shown.set(b.id, broll)
  }
  if (shown.size === 0) return cut
  const shots = shotsOf(cut, resolved, shown)
  const beats = cut.beats.map((b): Beat => {
    const broll = shown.get(b.id)
    const shot = shots.get(b.id)
    const span = beatPicture(resolved, b.id)
    if (!broll || !shot || !span) return b
    const camera = framed(cut, resolved, b.id, broll, shot, span, footage, frame)
    return camera ? { ...b, treatment: { ...b.treatment, broll: { ...broll, camera } } } : b
  })
  return beats.some((b, i) => b !== cut.beats[i]) ? { ...cut, beats } : cut
}

function framed(
  cut: Cut,
  resolved: Resolved,
  id: string,
  broll: Broll,
  shot: InShot,
  span: { start: number; end: number },
  footage: CutawayFootage | null,
  frame: { width: number; height: number }
): Camera | null {
  const own = broll.camera
  if (own && (!FOLLOWS.includes(own.kind) || own.from || own.to || own.word)) return null
  const size = footage?.size(broll.path) ?? null
  const frameAspect = frame.width / Math.max(1, frame.height)
  const aspect = size ? size.width / size.height : frameAspect
  const length = span.end - span.start
  const srcAt = (t: number): number => {
    const clock = cutawayClock(resolved, id, span.start + t)
    return clock ? cutawayAt(broll, clock.length, clock.offset).srcSec : broll.inSec + t
  }
  const reading = size ? (footage?.faces(broll.path) ?? null) : null
  const runs = personIn(reading, srcAt(0), srcAt(length))
  // How close it starts, where a hold says with the edit's camera on: its slow zoom goes on from there.
  const held = own?.kind === 'hold' && cut.operator?.push ? cameraPlan(own, length, null, aspect, frameAspect).keys[0].zoom : null
  const zooms = (!own || held !== null) && !!cut.operator?.push
  if (!own && !zooms && !runs) return null
  const layout = own ? null : footage?.layout?.(broll.path)
  const stacked = !!layout?.cam
  const closest = Math.min(CUTAWAY_ZOOM_MAX, Math.exp(CUTAWAY_ZOOM_RATE * shot.length))
  // Out from a shot of no one in particular, in on anyone, and on a stream, whose parts are each of something.
  const out = zooms && !runs && !stacked && !!reading
  const move: Camera = own ?? { kind: zooms ? (out ? 'pull-out' : 'drift') : 'hold', zoom: zooms ? closest : 1 }
  // Its own slow zoom runs at one speed from cut to cut, over the whole of the shot it is in.
  const plan: CameraPlan | null = own ? cameraPlan(own, length, null, aspect, frameAspect) : null
  const zoomAt = (t: number): number => {
    if (plan && held === null) return viewAt(plan, t).zoom
    if (!zooms) return 1
    const u = Math.min(1, Math.max(0, (shot.offset + t) / Math.max(0.04, shot.length)))
    return (held ?? 1) * Math.exp(Math.log(closest) * (out ? 1 - u : u))
  }
  const { fw, fh } = coverWindow(aspect, frameAspect)
  // Where the footage fills the frame across or down there is nowhere to go at zoom 1: the zoom is about the face then.
  const still = runs ? { x: median(runs.flat().map((s) => s.x)), y: median(runs.flat().map((s) => s.y)) } : { x: 0.5, y: 0.5 }
  // Held closer in, a face goes to where a head sits in a frame, as far as there is picture over it; the zoom from
  // there is about it. At the usual framing that is where it is already.
  const near = held ?? 1
  const top = Math.min(1 - 1 / near, Math.max(0, still.y - FACE_AT / near))
  const rests = (still.y - top) * near
  const count = Math.max(1, Math.ceil(length / KEY_SEC - 1e-6))
  const keys: Key[] = []
  for (let i = 0; i <= count; i++) {
    const t = Math.min(length, i * KEY_SEC)
    const zoom = zoomAt(t)
    const face = runs ? smoothed(runs, srcAt(t)) : still
    keys.push({
      t,
      zoom,
      x: fw < 0.999 ? face.x : still.x + (0.5 - still.x) / zoom,
      // A wide frame on a tall picture: the face a little above the middle, as a person is framed.
      y: fh < 0.999 ? face.y + (0.08 * fh) / zoom : still.y + (0.5 - rests) / zoom,
      ease: 'linear'
    })
  }
  if (!layout?.cam) return { ...move, keys }
  const face = faceInside(reading, layout.cam, srcAt(0), srcAt(length)) ?? layout.face
  return { ...move, keys, stacked: true, ...(face ? { face } : {}) }
}

/**
 * Where the streamer's face is in their camera over a stretch of the stream, since they sit elsewhere in it at other
 * times; where a hand or a microphone hides it all through, as it was found just before and just after.
 */
function faceInside(reading: FacesReading | null, cam: Rect, fromSec: number, toSec: number): Rect | null {
  const inside = (f: readonly number[]): boolean =>
    f[0] + f[2] / 2 > cam.x && f[0] + f[2] / 2 < cam.x + cam.w && f[1] + f[3] / 2 > cam.y && f[1] + f[3] / 2 < cam.y + cam.h
  const seen = (reading?.samples ?? []).flatMap((s) => {
    const face = s.faces.filter(inside).sort((a, b) => b[2] * b[3] - a[2] * a[3])[0]
    return face ? [{ t: s.t, face }] : []
  })
  const during = seen.filter((s) => s.t >= fromSec && s.t <= toSec)
  const around = [seen.filter((s) => s.t < fromSec).pop(), seen.find((s) => s.t > toSec)].filter((s) => s !== undefined)
  const used = during.length > 0 ? during : around
  if (used.length === 0) return null
  const mid = (i: 0 | 1 | 2 | 3): number => median(used.map((s) => s.face[i]))
  return { x: mid(0), y: mid(1), w: mid(2), h: mid(3) }
}

/**
 * The closest a streamer's camera starts in its part of a stack, to bring them to the middle of it: up and down, where
 * a face a little low is fine, and across, where it is not. At 1.2 one sitting two thirds of the way across their
 * camera stayed a tenth of the frame off; by 1.5 a webcam is soft and too tight.
 */
const CAM_CLOSER = { down: 1.2, across: 1.35 }

/**
 * The slow zoom inside each part of a stream stacked over itself (edit/stack): the rest of the stream about its middle,
 * its camera on the streamer, the line between them where it was. Streamers sit off to a side of their camera, often low
 * in it under a row of goals and counters: theirs starts as close as it takes to bring their face to the middle, up to
 * CAM_CLOSER, which takes most of that row out too ("faces are not centered", 9 December 2026). `cam` is a share of the clip's
 * frame, as `usual` is: where their face usually is, for a move that did not find it.
 */
export function stackZooms(
  camera: Camera | undefined,
  cam: Rect,
  usual: Rect | null | undefined
): { cam: Omit<ShotZoom, 'offset' | 'length'>; game: Omit<ShotZoom, 'offset' | 'length'> } | null {
  const keys = camera?.stacked ? camera.keys?.map((k) => ({ t: k.t, zoom: k.zoom, ease: k.ease })) : undefined
  if (!keys || keys.length === 0) return null
  const game = { keys, at: { x: 0.5, y: 0.5 } }
  const face = camera?.face ?? usual
  if (!face) return { cam: { keys, at: { x: 0.5, y: 0.4 } }, game }
  const within = (v: number): number => Math.min(0.95, Math.max(0.05, v))
  const x = within((face.x + face.w / 2 - cam.x) / cam.w)
  const y = within((face.y + face.h / 2 - cam.y) / cam.h)
  // How close a window centred on the face has to be to stay inside the picture; up and down, near the middle will do.
  const centred = (v: number): number => 1 / (2 * Math.min(v, 1 - v))
  const closer = Math.max(1, Math.min(CAM_CLOSER.across, centred(x)), Math.min(CAM_CLOSER.down, centred(Math.min(0.65, Math.max(0.35, y)))))
  const closerKeys = keys.map((k) => ({ ...k, zoom: k.zoom * closer }))
  // The point that stays put is the one that has the face in the middle halfway through: a hair off it at either end.
  const half = (closerKeys[0].zoom + closerKeys[closerKeys.length - 1].zoom) / 2
  const still = (v: number): number => (half > 1.001 ? Math.min(1, Math.max(0, (v * half - 0.5) / (half - 1))) : 0.5)
  return { cam: { keys: closerKeys, at: { x: still(x), y: still(y) } }, game }
}
