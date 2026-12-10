import { MAX_VIEW_ZOOM, type CameraPlan, type Ease, type FrameMove, type Key } from '../../shared/edit'
import { cameraShutter, type CameraShutter } from '../../shared/edit'

/**
 * A camera move as ffmpeg's perspective filter: per frame, the frame's window
 * on the recording is carried to the corners of the picture, sampled between
 * pixels, so a slow push-in glides instead of stepping a pixel at a time the
 * way crop and zoompan do. The numbers are the plan's, the ones the preview
 * draws, so the two move together.
 *
 * Positions are worked out against the picture's real width and height (W
 * and H in the expressions), so a recording whose stored size is off still
 * keeps its shape: the window always has the finished frame's shape.
 */

const n = (v: number): string => (Math.abs(v) < 1e-12 ? '0' : v.toFixed(6))

/** An easing curve over the stored progress, ld(8): the curves edit/camera eases by, number for number. */
export function easeExpr(e: Ease): string {
  if (e === 'linear') return 'ld(8)'
  if (e === 'out') return '(1-pow(1-ld(8),3))'
  // In and out on a cube, as edit/camera's glide.
  if (e === 'glide') return '(if(lt(ld(8),0.5),4*pow(ld(8),3),1-pow(2-2*ld(8),3)/2))'
  if (e === 'punch') {
    // edit/camera punchEase: the curve's parameter in closed form (q in ld(7), then s), and a smoothstep of it.
    const d = 'sqrt(ld(7)*ld(7)/4+0.000064)'
    return `(st(7,0.112-0.4*ld(8));st(7,clip(0.4+pow(${d}-ld(7)/2,1/3)-pow(${d}+ld(7)/2,1/3),0,1));ld(7)*ld(7)*(3-2*ld(7)))`
  }
  return '(ld(8)*ld(8)*(3-2*ld(8)))'
}

/** Stores a key's view, as zoom, x and y in variables 1 to 3. */
const hold = (k: Key): string => `(st(1,${n(k.zoom)});st(2,${n(k.x)});st(3,${n(k.y)}))`

/** Stores the view between two keys at the time in ld(0): eased, zoom moving evenly in scale. */
function between(a: Key, b: Key): string {
  const la = Math.log(a.zoom)
  const lb = Math.log(b.zoom)
  const len = Math.max(1e-6, b.t - a.t)
  return (
    `(st(8,clip((ld(0)-${n(a.t)})/${n(len)},0,1));st(9,${easeExpr(b.ease)});` +
    `st(1,exp(${n(la)}+${n(lb - la)}*ld(9)));st(2,${n(a.x)}+${n(b.x - a.x)}*ld(9));st(3,${n(a.y)}+${n(b.y - a.y)}*ld(9)))`
  )
}

/** A balanced tree of if()s over the keys, storing the view at ld(0). */
function viewTree(keys: Key[]): string {
  if (keys.length === 1) return hold(keys[0])
  // Segment i runs from keys[i - 1] to keys[i]; before the first and after the last, the ends hold.
  const tree = (lo: number, hi: number): string => {
    if (lo === hi) return between(keys[lo - 1], keys[lo])
    const mid = (lo + hi + 1) >> 1
    return `if(lt(ld(0),${n(keys[mid - 1].t)}),${tree(lo, mid - 1)},${tree(mid, hi)})`
  }
  const last = keys[keys.length - 1]
  return `if(lt(ld(0),${n(keys[0].t)}),${hold(keys[0])},if(gte(ld(0),${n(last.t)}),${hold(last)},${tree(1, keys.length - 1)}))`
}

/** A shake's jolts added to the centre in ld(2) and ld(3), decaying, scaled to the window. */
function shakeParts(plan: CameraPlan): string[] {
  if (!plan.shake) return []
  const { start, sec, amp } = plan.shake
  const jolt = (hz: number, phase: number): string =>
    `if(between(ld(0),${n(start)},${n(start + sec)}),${n(amp)}*pow(1-(ld(0)-${n(start)})/${n(sec)},2)*sin(${n(2 * Math.PI * hz)}*(ld(0)-${n(start)})+${n(phase)}),0)`
  return [`st(2,ld(2)+${jolt(9, 0)}*ld(4)/ld(1))`, `st(3,ld(3)+${jolt(7, 1.3)}*ld(5)/ld(1))`]
}

/**
 * The same move without the perspective filter, for an ffmpeg built without
 * its GPL parts, as a phone's is (perspective is GPL; scale and crop are not).
 *
 * The picture, `picture` in size, is scaled each frame so the window is
 * exactly `out` wide, then cropped to the window. Scale and crop place it to
 * the nearest pixel of the finished frame where perspective samples between
 * pixels, so a slow push-in steps by up to half a pixel. The view is the
 * plan's, worked out by the same expressions, so the move is the same.
 */
export function cropMove(
  plan: CameraPlan,
  offset: number,
  fps: number,
  picture: { width: number; height: number },
  out: { width: number; height: number }
): string {
  const aspect = out.width / out.height
  // The frame's width and height at zoom 1, as fractions of this picture: constants here.
  const fw = Math.min(1, (aspect * picture.height) / picture.width)
  const fh = Math.min(1, picture.width / (aspect * picture.height))
  const prefix = [
    // Scale and crop count frames from 0.
    `st(0,${n(offset)}+n/${fps})`,
    `st(4,${n(fw)})`,
    `st(5,${n(fh)})`,
    viewTree(plan.keys),
    ...shakeParts(plan),
    `st(6,clip(ld(1),1,${MAX_VIEW_ZOOM}))`
  ].join(';')
  // The picture's size once the window is the frame's width, kept even.
  const scaled = (side: number): string => `2*trunc(${n(side / 2)}*ld(6)/${n(fw)}+0.5)`
  const sw = scaled(out.width)
  const sh = scaled((out.width * picture.height) / picture.width)
  const hw = 'ld(4)/(2*ld(6))'
  const hh = 'ld(5)/(2*ld(6))'
  const left = `${prefix};trunc((clip(ld(2),${hw},1-${hw})-${hw})*${sw}+0.5)`
  const top = `${prefix};trunc((clip(ld(3),${hh},1-${hh})-${hh})*${sh}+0.5)`
  const q = (e: string): string => `'${e}'`
  return (
    `scale=w=${q(`${prefix};${sw}`)}:h=${q(`${prefix};${sh}`)}:eval=frame,` +
    `crop=${out.width}:${out.height}:x=${q(left)}:y=${q(top)}:exact=1`
  )
}

/**
 * The perspective filter for a plan, on a picture whose finished shape is
 * `aspect` (width over height). `offset` is how far into the beat's picture
 * this piece starts, in seconds; frames count from it at `fps`.
 */
export function perspectiveFor(plan: CameraPlan, offset: number, fps: number, aspect: number, enable?: string): string {
  const parts = [
    // perspective counts output frames from 1.
    `st(0,${n(offset)}+(on-1)/${fps})`,
    // The frame's width and height at zoom 1, as fractions of this picture.
    `st(4,min(1,${n(aspect)}*H/W))`,
    `st(5,min(1,W/(${n(aspect)}*H)))`,
    viewTree(plan.keys),
    ...shakeParts(plan)
  ]
  parts.push(`st(6,clip(ld(1),1,${MAX_VIEW_ZOOM}))`)
  const prefix = parts.join(';')
  // Half the window across and down, and its clamped centre.
  const hw = 'ld(4)/(2*ld(6))'
  const hh = 'ld(5)/(2*ld(6))'
  const cx = `clip(ld(2),${hw},1-${hw})`
  const cy = `clip(ld(3),${hh},1-${hh})`
  const left = `${prefix};(${cx}-${hw})*W`
  const right = `${prefix};(${cx}+${hw})*W`
  const top = `${prefix};(${cy}-${hh})*H`
  const bottom = `${prefix};(${cy}+${hh})*H`
  const q = (e: string): string => `'${e}'`
  return (
    `perspective=x0=${q(left)}:y0=${q(top)}:x1=${q(right)}:y1=${q(top)}:x2=${q(left)}:y2=${q(bottom)}` +
    `:x3=${q(right)}:y3=${q(bottom)}:interpolation=linear:sense=source:eval=frame` +
    (enable ? `:enable='${enable}'` : '')
  )
}

/** The frames a move's blur covers, as a timeline: n counts the picture's frames from 0. */
const during = (s: CameraShutter): string => s.stretches.map(([a, b]) => `between(n,${a},${b})`).join('+')

/**
 * How far a plan runs from `offset` on, in frames: to its last key, past which it holds still. Its blur is looked
 * for over that stretch.
 */
export function framesMoving(plan: CameraPlan, offset: number, fps: number): number {
  const last = Math.max(plan.keys[plan.keys.length - 1].t, plan.shake ? plan.shake.start + plan.shake.sec : -Infinity)
  return Math.max(1, Math.min(fps * 600, Math.ceil((last - offset) * fps) + 2))
}

/**
 * A move with its motion blur (edit/shutter), for the middle of a filter chain: the picture is split into a copy
 * for each moment of the shutter, each moved as it stands at that moment, and the copies mixed evenly. `move`
 * makes the move from a clock offset, with a timeline when one is given. The first copy is the frame's own moment;
 * outside the frames that smear, the other copies pass their frames on unmoved and the mix passes the first, so the
 * picture there is exactly the move without blur, at next to no cost. Where the move filter has no timeline (a
 * phone's scale and crop), the copies move all the way, so there are only PHONE_MOMENTS of them, and the mix still
 * takes the first outside the smear.
 *
 * `label` keeps this move's links apart from every other's in the graph. Where nothing smears, the move as it was.
 */
export function blurredMove(
  move: (offset: number, enable?: string) => string,
  offset: number,
  shutter: CameraShutter | null,
  label: string,
  timeline = true
): string {
  if (!shutter || shutter.offsets.length < 2) return move(offset)
  // Without a timeline every copy moves every frame of the piece, so a phone draws a few moments, not seventeen.
  const offsets = timeline ? shutter.offsets : fewer(shutter.offsets, PHONE_MOMENTS)
  const n = offsets.length
  const when = during(shutter)
  const copies = offsets.map((_, k) => `[${label}c${k}]`)
  const moved = offsets.map((_, k) => `[${label}m${k}]`)
  const parts = [`split=${n}${copies.join('')}`]
  offsets.forEach((d, k) => {
    parts.push(`${copies[k]}${move(offset + d, k === 0 || !timeline ? undefined : when)}${moved[k]}`)
  })
  parts.push(`${moved.join('')}mix=inputs=${n}:enable='${when}'`)
  return parts.join(';')
}

/** The most moments a move is drawn from where its filter has no timeline (a phone's scale and crop). */
export const PHONE_MOMENTS = 5

/** As many moments as `n` across the same shutter, evenly, the frame's own first. */
function fewer(offsets: number[], n: number): number[] {
  if (offsets.length <= n) return offsets
  const lo = Math.min(...offsets)
  const hi = Math.max(...offsets)
  const count = Math.max(3, n | 1)
  const all = Array.from({ length: count }, (_, k) => lo + ((hi - lo) * k) / (count - 1))
  const middle = (count - 1) / 2
  return [0, ...all.filter((_, k) => k !== middle)]
}

/** A plan's blur over the frames it moves, for a picture that ends up `out` in size (edit/shutter). */
export function planShutter(plan: CameraPlan, offset: number, fps: number, out: { width: number; height: number }): CameraShutter | null {
  return cameraShutter(plan, offset, framesMoving(plan, offset, fps), fps, out)
}

/**
 * Camera moves over the finished picture (edit/loop): each over its own stretch of frames, cut out by frame number,
 * moved with its blur and joined again, so the frames either side pass through untouched and cost nothing, as the
 * scene effects' passes do (fx/ffmpeg). The picture is `size` and already the frame, so each plan's fw and fh are 1.
 * `perspective` false moves it by scale and crop, for a phone's ffmpeg.
 */
export function frameMoveChains(
  moves: FrameMove[],
  input: string,
  fps: number,
  totalFrames: number,
  size: { width: number; height: number },
  perspective = true
): { chains: string[]; out: string } {
  const chains: string[] = []
  let current = input
  moves.forEach((m, n) => {
    const start = Math.max(0, Math.min(totalFrames, m.startFrame))
    const end = Math.max(start, Math.min(totalFrames, m.endFrame))
    if (end - start < 1) return
    const p = `whip${n}`
    const before = start > 0
    const after = end < totalFrames
    const pieces = 1 + (before ? 1 : 0) + (after ? 1 : 0)
    if (pieces > 1) chains.push(`[${current}]split=${pieces}${before ? `[${p}a]` : ''}[${p}b]${after ? `[${p}c]` : ''}`)
    const mid = pieces > 1 ? `${p}b` : current
    if (before) chains.push(`[${p}a]trim=end_frame=${start},setpts=PTS-STARTPTS,setsar=1[${p}pre]`)
    if (after) chains.push(`[${p}c]trim=start_frame=${end},setpts=PTS-STARTPTS,setsar=1[${p}post]`)
    const shutter = cameraShutter(m.plan, 0, end - start, fps, size)
    const move = perspective
      ? blurredMove((o, on) => perspectiveFor(m.plan, o, fps, size.width / size.height, on), 0, shutter, `${p}m`)
      : blurredMove((o) => cropMove(m.plan, o, fps, size, size), 0, shutter, `${p}m`, false)
    chains.push(`[${mid}]trim=start_frame=${start}:end_frame=${end},setpts=PTS-STARTPTS,${move},setsar=1[${p}mid]`)
    const parts = [before ? `[${p}pre]` : '', `[${p}mid]`, after ? `[${p}post]` : ''].join('')
    // Joined and stamped again by count, so every frame is exactly where it was.
    chains.push(
      pieces > 1
        ? `${parts}concat=n=${pieces}:v=1:a=0,settb=1/${fps},setpts=N/(${fps}*TB)[${p}v]`
        : `[${p}mid]settb=1/${fps},setpts=N/(${fps}*TB)[${p}v]`
    )
    current = `${p}v`
  })
  return { chains, out: current }
}
