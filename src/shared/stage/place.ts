import { PAGE, type StageStyle } from './styles'

/**
 * Where the recording is laid on the page so the speaker stands where the page wants them (stage/styles). On a plain page
 * there is nothing behind them to say that a camera turned or that they walked, so any move of theirs across it reads as
 * them popping about. So the base of their neck is held in one place for the whole clip, and only what they do with
 * their head, their arms and their shoulders is left: not their face, which goes from side to side as they look round and
 * would take the rest of them with it. They are one size through every cut, and the page only goes in on them, slowly,
 * from its first frame to its last.
 */

/** A face in a frame of the recording, as fractions of it. */
export interface Face {
  x: number
  y: number
  w: number
  h: number
}

/** Somebody's shoulders in a frame, as fractions of it: the base of the neck between them, and how sure that is. */
export interface Shoulders {
  nx: number
  ny: number
  sure: number
}

export interface FaceAt {
  /** Seconds of the recording. */
  t: number
  faces: Face[]
  shoulders?: Shoulders[]
  /** Where the hair over the biggest face starts, as a share of the frame's height: looked for now and then. */
  hair?: number
}

/** The recording on the page from a moment on: its top left corner, and page pixels to one of its own. */
export interface Placed {
  t: number
  x: number
  y: number
  k: number
  /** Comes on with a cut rather than being moved to. */
  cut?: boolean
}

export interface Run {
  from: number
  to: number
}

/** The speaker's face through a stretch, in the recording's pixels: its middle and its height. */
export interface Track {
  t: number
  cx: number
  cy: number
  h: number
  /** The base of their neck. */
  nx?: number
  ny?: number
  /** The top of their hair, where it was looked for. */
  top?: number
  /** Somebody else from here on: the one before was leaving the shot. */
  cut?: boolean
}

/** A face this near the shot's edge, as a share of its width, is on its way out of it. */
const LEAVING = 0.1
/** And whoever takes over is at least this far in. */
const ARRIVED = 0.16
/** A stretch that starts this close before somebody takes over, in seconds, is theirs from its first frame. */
const SOON = 0.8

/** How far a face can go in a second and still be the same one, in heights of a frame. */
const FASTEST = 1.2
/** How closely their neck is held, in seconds: enough to take the shake out of where it was seen, and no more. */
const HOLD = 0.13
const KEY_HZ = 30
/** Where a neck is when only a face was seen, in heights of the face under its middle, and how far off it one can be. */
const NECK = 1.12
const NECK_NEAR = 1.6
/** The top of their hair over the middle of their face, in heights of the face. */
const HAIR = 0.72
/** How much closer the page is at the end of a clip than at its start. */
const PUSH = 0.07
/** A shoulder and an arm, in heights of the face: nearer the side of what was filmed than this, they are cut off by it. */
const SIDE = [0.6, 1.5] as const
/** How long somebody left to one side takes to come back to the middle, in seconds. */
const RETURN = 1
/** The longest a side of the room may be on the page before they go with it, in seconds. */
const SWING = 0.3

const clamp = (n: number, a: number, b: number): number => Math.min(b, Math.max(a, n))
const middle = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/**
 * The speaker's face at each look: the biggest, except that the one it was on is kept to while it is there, so a face in
 * the front row or on a screen behind never takes the frame. When it is on its way out of the shot and somebody else as big
 * is well inside it, the camera has turned to them, and so does the page; a stretch of `runs` that starts as it turns is
 * theirs from the start. Where a face was not seen, it is where it would have been on the way from the last sighting to
 * the next.
 */
export function speakerTrack(samples: FaceAt[], size: { width: number; height: number }, runs: Run[] = []): Track[] {
  const found: Track[] = []
  const usual = middle(samples.flatMap((s) => (s.faces.length ? [Math.max(...s.faces.map((f) => f.h))] : [])).concat(0.0001))
  const big = (s: FaceAt): Track[] =>
    s.faces
      .map((f) => ({ t: s.t, cx: (f.x + f.w / 2) * size.width, cy: (f.y + f.h / 2) * size.height, h: f.h * size.height }))
      .filter((f) => f.h > usual * size.height * 0.55)
      .map((f) => {
        const off = (b: Shoulders): number => Math.hypot(b.nx * size.width - f.cx, b.ny * size.height - f.cy - NECK * f.h)
        const own = [...(s.shoulders ?? [])].sort((a, b) => off(a) - off(b))[0]
        const top = s.hair !== undefined && f.h >= Math.max(...s.faces.map((o) => o.h)) * size.height - 1e-6 ? { top: s.hair * size.height } : {}
        return { ...f, ...top, ...(own && off(own) < NECK_NEAR * f.h ? { nx: own.nx * size.width, ny: own.ny * size.height } : {}) }
      })
  const within = (f: Track, of: Track): boolean => Math.abs(f.cx - of.cx) <= Math.max(0.25, Math.abs(f.t - of.t)) * FASTEST * size.height
  let last: Track | null = null
  const inside = (f: Track, by: number): boolean => f.cx > size.width * by && f.cx < size.width * (1 - by)
  // How far from one look to the next somebody was when they crossed the line `ARRIVED` in from the edge.
  const crossed = (a: Track, b: Track): number => {
    if (inside(a, ARRIVED) === inside(b, ARRIVED)) return 0
    const out = inside(a, ARRIVED) ? b : a
    const line = size.width * (out.cx < size.width / 2 ? ARRIVED : 1 - ARRIVED)
    return Math.min(1, Math.max(0, (line - a.cx) / (b.cx - a.cx)))
  }
  // Two people passing in and out of the shot while the camera turns: the page turns as the new one is well in it and
  // the old one on the way out, which is mostly between two looks and sometimes a look or two back.
  const turning = (k: number, to: Track, from: Track): Track[] => {
    const theirs = [to]
    let old = from
    for (let i = k - 1; i >= 0 && found.length > 1; i--) {
      const was = found[found.length - 1]
      const them: Track | undefined = big(samples[i])
        .filter((f) => f.cx !== was.cx && within(f, theirs[0]))
        .sort((a, b) => Math.abs(a.cx - theirs[0].cx) - Math.abs(b.cx - theirs[0].cx))[0]
      if (was.t !== samples[i].t || !them) break
      if (inside(them, ARRIVED) && !inside(was, ARRIVED)) {
        found.pop()
        old = was
        theirs.unshift(them)
        continue
      }
      const f = Math.max(crossed(them, theirs[0]), crossed(was, old))
      const mix = (a: number, b: number): number => a + (b - a) * f
      if (f < 1) theirs.unshift({ ...between(them, theirs[0], f), t: mix(them.t, theirs[0].t) })
      break
    }
    return [{ ...theirs[0], cut: true }, ...theirs.slice(1)]
  }
  for (const [k, s] of samples.entries()) {
    const could = big(s)
    const near: Track[] = last ? could.filter((f) => within(f, last!)) : could
    const biggest = (fs: Track[]): Track | undefined => [...fs].sort((a, b) => b.h - a.h)[0]
    const best = biggest(near)
    // On its way out, or gone off the side already.
    const leaving: Track | null = best ? (inside(best, LEAVING) ? null : best) : last && !inside(last, ARRIVED) ? last : null
    const next: Track | undefined = last && leaving ? biggest(could.filter((f) => f !== best && inside(f, ARRIVED) && f.h > leaving.h * 0.7)) : undefined
    const other: Track | undefined = next ?? (best || (last && s.t - last.t < 1) ? undefined : biggest(could))
    const now: Track | undefined = other ? { ...other, ...(last ? { cut: true } : {}) } : best
    if (!now) continue
    if (next && best) found.push(...turning(k, next, best))
    else found.push(now)
    last = now
  }
  for (const run of runs) {
    const i = found.findIndex((p) => p.cut && p.t > run.from && p.t < run.from + SOON)
    if (i < 0) continue
    // Whoever takes over, back to where they were first seen, and held there up to the start of the stretch.
    const back: Track[] = [{ ...found[i], cut: undefined }]
    for (const s of samples.filter((s) => s.t < found[i].t && s.t > run.from).reverse()) {
      const them = big(s).filter((f) => within(f, back[0])).sort((a, b) => Math.abs(a.cx - back[0].cx) - Math.abs(b.cx - back[0].cx))[0]
      if (them) back.unshift(them)
    }
    const from = found.findIndex((p) => p.t >= run.from)
    found.splice(from, i + 1 - from, { ...back[0], t: run.from - 0.001, cut: true }, ...back)
  }
  return necks(found)
}

/** Every look with a neck: where one was not seen, as far from the face as the last time it was, and one that jumps off for a look or two put back. */
function necks(track: Track[]): Track[] {
  let off = { x: 0, y: NECK }
  const first = track.find((p) => p.nx !== undefined)
  if (first) off = { x: (first.nx! - first.cx) / first.h, y: (first.ny! - first.cy) / first.h }
  const all = track.map((p) => {
    if (p.nx !== undefined) off = { x: (p.nx - p.cx) / p.h, y: (p.ny! - p.cy) / p.h }
    return p.nx !== undefined ? p : { ...p, nx: p.cx + off.x * p.h, ny: p.cy + off.y * p.h }
  })
  const person: number[] = []
  all.forEach((p, i) => person.push((person[i - 1] ?? 0) + (p.cut ? 1 : 0)))
  return all.map((p, i) => {
    const near = [-2, -1, 0, 1, 2].map((d) => i + d).filter((j) => all[j] && person[j] === person[i] && Math.abs(all[j].t - p.t) < 0.4)
    // The same number either side, so a neck on the move is not pulled back at the ends.
    const sides = Math.min(near.filter((j) => j < i).length, near.filter((j) => j > i).length)
    const looks = near.filter((j) => Math.abs(j - i) <= sides)
    return { ...p, nx: middle(looks.map((j) => all[j].nx!)), ny: middle(looks.map((j) => all[j].ny!)) }
  })
}

/** Part of the way from one look to the next. */
function between(a: Track, b: Track, f: number): Track {
  const mix = (x: number, y: number): number => x + (y - x) * f
  const neck = a.nx !== undefined && b.nx !== undefined ? { nx: mix(a.nx, b.nx), ny: mix(a.ny!, b.ny!) } : {}
  return { t: mix(a.t, b.t), cx: mix(a.cx, b.cx), cy: mix(a.cy, b.cy), h: mix(a.h, b.h), ...neck }
}

/** A track's value at a moment, straight on between two sightings. */
export function at(track: Track[], t: number): Track {
  let i = track.findIndex((p) => p.t >= t)
  if (i < 0) return { ...track[track.length - 1], t }
  if (i === 0) return { ...track[0], t }
  // Up to somebody else, the one before stays where they were.
  if (track[i].cut) return track[i].t - t < 1e-6 ? { ...track[i], cut: undefined } : { ...track[i - 1], cut: undefined, t }
  const a = track[i - 1]
  const b = track[i]
  return { ...between(a, b, (t - a.t) / Math.max(1e-6, b.t - a.t)), t }
}

/** Their neck at a moment with the shake taken out, inside one stretch: what is past a cut is another shot. */
function neckAt(track: Track[], t: number, run: Run): { x: number; y: number } {
  // As far either side of the moment as the stretch goes, so somebody on the move is not held back at its ends.
  const reach = Math.min(1, Math.max(0, Math.min(t - run.from, run.to - t)) / (2 * HOLD))
  let x = 0
  let y = 0
  let sum = 0
  for (let d = -2; d <= 2.0001; d += 0.25) {
    const p = at(track, clamp(t + d * reach * HOLD, run.from, run.to))
    const w = Math.exp((-d * d) / 2)
    x += (p.nx ?? p.cx) * w
    y += (p.ny ?? p.cy + NECK * p.h) * w
    sum += w
  }
  return { x: x / sum, y: y / sum }
}

export interface PlaceInput {
  track: Track[]
  /** The stretches that play, in order, in seconds of the recording. */
  runs: Run[]
  style: StageStyle
  size: { width: number; height: number }
  /** Rows of the recording from here down never show: the heads in front of a stage. */
  floor?: number
  /** Bars of words on the recording itself, across its foot: a stretch with one ends above it. */
  bars?: { from: number; to: number; top: number }[]
}

export function placeSpeaker(input: PlaceInput): Placed[] {
  const { track, style, size } = input
  if (track.length === 0) return [{ t: 0, x: 0, y: 0, k: PAGE.height / size.height }]
  // Where somebody else takes over is a cut like any other.
  const cuts = track.filter((p) => p.cut).map((p) => p.t)
  const runs = input.runs.flatMap((r) => {
    const parts = [r.from, ...cuts.filter((t) => t > r.from + 0.2 && t < r.to - 0.2), r.to]
    return parts.slice(1).map((to, i) => ({ from: parts[i], to, who: cuts.filter((t) => t <= parts[i] + 1e-6).length }))
  })
  const floor = input.floor ?? size.height
  const ends = (run: Run): number => Math.min(floor, ...(input.bars ?? []).filter((b) => b.from < run.to && b.to > run.from).map((b) => b.top))
  const full = !!style.room && style.room.h >= PAGE.height
  const above = style.room?.above ?? 0
  const hair = style.speaker.crown ?? style.speaker.head.y - HAIR * style.speaker.face
  // Each of them at one size: as big as the page wants them, and never so small that they end before its foot.
  const people = new Map<number, { k: number; neck: number }>()
  // From their neck to their face with their head up: somebody who mostly reads with it bowed looks up now and then, and
  // stands no higher on the page for it.
  const upright = (rises: number[]): number => [...rises].sort((a, b) => a - b)[Math.floor((rises.length - 1) * 0.8)]
  for (const who of new Set(runs.map((r) => r.who))) {
    const theirs = runs.filter((r) => r.who === who)
    const looks = theirs.map((r) => ({ end: ends(r), seen: track.filter((p) => p.t >= r.from - 0.1 && p.t <= r.to + 0.1) }))
    const all = looks.flatMap((l) => l.seen)
    const seen = all.length ? all : track
    const face = Math.max(1, middle(seen.map((p) => p.h)))
    const tops = style.speaker.crown === undefined ? [] : seen.flatMap((p) => (p.top === undefined ? [] : [(p.cy - p.top) / p.h]))
    const neck = (tops.length ? clamp(middle(tops), 0.5, 1.6) : HAIR) * face + upright(seen.map((p) => (p.ny ?? p.cy + NECK * p.h) - p.cy))
    const under = Math.min(...looks.flatMap((l) => l.seen.map((p) => l.end - (p.ny ?? p.cy + NECK * p.h))), floor)
    // The stage filling the page has to reach its top as well, wherever they stand on it, with a little to spare to hold them still in.
    const cover = full ? ((PAGE.height + 6 - above) * 1.03) / Math.min(...looks.map((l) => l.end)) : 0
    people.set(who, { k: Math.max(cover, style.speaker.face / face, (style.speaker.foot + 6 - hair) / Math.max(1, neck + under)), neck })
  }
  const plays = runs.reduce((sum, r) => sum + r.to - r.from, 0)
  const out: Placed[] = []
  let played = 0
  /** Who the last stretch was of, and how far from the middle it left them. */
  let before = { who: -1, off: 0 }
  for (const run of runs) {
    const { k: own, neck } = people.get(run.who)!
    const steps = Math.max(1, Math.ceil((run.to - run.from) * KEY_HZ))
    // Somebody else taking over in its last moments is left for the next stretch to show.
    const over = cuts.find((t) => t > run.from + 1e-6 && t <= run.to + 1e-6)
    const alone = { from: run.from, to: over === undefined ? run.to : over - 0.002 }
    const steady = Array.from({ length: steps + 1 }, (_, i) => {
      const t = run.from + ((run.to - run.from) * i) / steps
      const k = own * (1 + (PUSH * (played + t - run.from)) / Math.max(1, plays))
      const base = neckAt(track, Math.min(t, alone.to), alone)
      return { t, k, base, h: at(track, Math.min(t, alone.to)).h, x: style.speaker.head.x - base.x * k }
    })
    const aside = style.room ? 0 : beside(steady, size.width)
    // A side of the room that comes on for a few frames, as the camera swings off, is a blur: held through, not followed.
    const swings = steady.filter((p) => p.x > 0 || p.x + size.width * p.k < PAGE.width).length < KEY_HZ * SWING
    if (run.who !== before.who) before = { who: run.who, off: 0 }
    for (const [i, { t, k, base, h, x: middled }] of steady.entries()) {
      // With the room behind them, a stretch starts from where the last one left them and comes back to the middle as the
      // camera turns.
      const back = 1 - Math.min(1, (t - run.from) / RETURN)
      const from = middled + before.off * back * back * (3 - 2 * back)
      const x = !style.room
        ? held(middled + aside, base.x / h, (size.width - base.x) / h, size.width * k)
        : swings ? from : clamp(from, Math.min(0, PAGE.width - size.width * k), 0)
      if (i === steps) before = { who: run.who, off: x - middled }
      // Their hair stays where it is as the page goes in, so the words over them keep their room, and never off the foot
      // of what was filmed.
      const y = Math.min(full ? above : Infinity, Math.max(hair + neck * k - base.y * k, style.speaker.foot + 6 - ends(run) * k))
      const put = { t, x, y, k }
      // In place a moment before the stretch starts: its first frame on the page is the one that was already up by then.
      const last = Math.max(0, ...runs.filter((r) => r !== run && r.to <= run.from + 1e-6).map((r) => r.to))
      if (i === 0) out.push({ ...put, t: t - Math.min(0.1, Math.max(0, t - last) / 2), cut: true })
      if (i > 0 || out[out.length - 1].t < t - 1e-6) out.push(put)
    }
    played += run.to - run.from
  }
  // In the recording's own order, whatever order the clip plays them in.
  out.sort((a, b) => a.t - b.t)
  delete out[0].cut
  return out
}

/**
 * How far to one side of where the page wants them somebody stands for the whole of a stretch: the camera had them so near
 * the side of its shot, for most of it, that it cut their arm off. They are held as still there as in the middle.
 */
function beside(steady: { k: number; base: { x: number }; h: number; x: number }[], width: number): number {
  const near = (gap: (p: (typeof steady)[number]) => number, away: (p: (typeof steady)[number]) => number): number => {
    const shows = steady.filter((p) => gap(p) > 0 && away(p) / p.h < SIDE[1])
    return shows.length < steady.length / 2 ? 0 : Math.max(...shows.map(gap))
  }
  const left = near((p) => p.x, (p) => p.base.x)
  return left > 0 ? -left : near((p) => PAGE.width - p.x - width * p.k, (p) => width - p.base.x)
}

/**
 * How far across a plain page the recording goes: where their neck wants it, even when that brings a side of what was
 * filmed onto the page, as nothing but them is seen of it. Only when they are so near that side that it cuts their arm
 * off do they go to the page's own side with it. `left` and `right` are the room either side of them, in heights of
 * their face.
 */
function held(x: number, left: number, right: number, width: number): number {
  const free = (space: number): number => clamp((space - SIDE[0]) / (SIDE[1] - SIDE[0]), 0, 1)
  if (x > 0) return x * free(left)
  if (x + width < PAGE.width) return PAGE.width - width - (PAGE.width - width - x) * free(right)
  return x
}

/** Where the recording is on the page at a moment. */
export function placedAt(keys: Placed[], t: number): Placed {
  const i = keys.findIndex((p) => p.t > t + 1e-6)
  if (i < 0) return keys[keys.length - 1]
  if (i === 0) return keys[0]
  const a = keys[i - 1]
  const b = keys[i]
  if (b.cut) return a
  const f = (t - a.t) / Math.max(1e-6, b.t - a.t)
  return { t, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, k: a.k + (b.k - a.k) * f }
}

/** The speaker's face on the page at a moment of the recording, as fractions of the page. */
export function faceOnPage(track: Track[], keys: Placed[], t: number): Face | null {
  if (track.length === 0) return null
  const f = at(track, t)
  const p = placedAt(keys, t)
  const h = f.h * p.k
  return { x: (f.cx * p.k + p.x - h / 2) / PAGE.width, y: (f.cy * p.k + p.y - h / 2) / PAGE.height, w: h / PAGE.width, h: h / PAGE.height }
}
