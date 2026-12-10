import type { CameraPlan, Key, Point } from './camera'
import type { Cut } from './schema'

/**
 * A Short that loops, as HaylsWorld's do, measured per frame on the first and last 3 s of two of theirs (3 December
 * 2026, docs/research/tech-content.md):
 *
 * - It opens on a whip out: about 3.1x on the first frame, out to the whole frame 9 frames later at 30 (0.3 s),
 *   almost evenly (0.24x a frame), stopping dead. Blurred along the zoom.
 * - With an end, it ends on a whip back in over its last two frames, 1.20x and then 1.54x, so the last frame runs on
 *   into the 3.1x of the first: the join reads as one zoom through, and the Short plays round without a seam. The
 *   other of the two opens the same way and ends still.
 *
 * Both are the camera over the finished picture, before the captions and the graphics go on, which stay where they
 * are (render: main/cut-render, preview: the editor's picture). The point held still is the top of the speaker's
 * face, where the zoom lands on what the Short is about; the middle of the frame where no face shows.
 */

/** The open: from this close, out to the whole frame over `sec`, evenly. */
export const LOOP_OPEN = { zoom: 3.1, sec: 9 / 30 }
/** The end: how close each of the last frames is at 30 a second, the last frame's last; the frame before them whole. */
export const LOOP_END = [1.2, 1.54] as const

/** A camera move over the finished picture: from `startFrame` up to but not including `endFrame`. */
export interface FrameMove {
  startFrame: number
  endFrame: number
  /** The move, its keys in seconds from the time of `startFrame`; fw and fh of 1, the picture already the frame. */
  plan: CameraPlan
  /** The point held still, as shares of the frame. */
  at: Point
}

/** The window's middle that keeps `at` still at `zoom`, as edit/operator's shot plans keep theirs. */
const keyAt = (t: number, zoom: number, at: Point): Key => ({
  t,
  zoom,
  x: at.x + (0.5 - at.x) / zoom,
  y: at.y + (0.5 - at.y) / zoom,
  ease: 'linear'
})

/**
 * The open's zoom, evenly in its value as theirs is (keys every thirtieth of a second, the move between two of them
 * even in scale, which is even in value to a hair), and before it, when the Short ends on a whip in, that whip's
 * last frame, so the first frame's blur runs on from it.
 */
function openKeys(at: Point, joined: boolean): Key[] {
  const { zoom, sec } = LOOP_OPEN
  const steps = Math.round(sec * 30)
  const keys = Array.from({ length: steps + 1 }, (_, i) => keyAt((i / steps) * sec, zoom - ((zoom - 1) * i) / steps, at))
  return joined ? [keyAt(-1 / 30, LOOP_END[LOOP_END.length - 1], at), ...keys] : keys
}

/** The end's zoom, in seconds before the end: whole a frame before the whip, then each frame of it, then on to the open's first. */
function endKeys(at: Point, end: number): Key[] {
  const n = LOOP_END.length
  return [
    keyAt(end - (n + 1) / 30, 1, at),
    ...LOOP_END.map((z, i) => keyAt(end - (n - i) / 30, z, at)),
    keyAt(end, LOOP_OPEN.zoom, at)
  ]
}

/**
 * The loop's moves over an edit of `totalFrames` at `fps`: the open over its first frames and, with an end, the
 * whip in over its last. `pointAt` says where to zoom about at an output time, when the loop does not say
 * (faces loopPoint). None for an edit that does not loop, or one too short to hold both.
 */
export function loopMoves(cut: Pick<Cut, 'loop'>, fps: number, totalFrames: number, pointAt: (t: number) => Point): FrameMove[] {
  const loop = cut.loop
  if (!loop) return []
  const openFrames = Math.round(LOOP_OPEN.sec * fps) + 1
  const endFrames = Math.ceil(((LOOP_END.length + 1) / 30) * fps)
  if (totalFrames < openFrames + (loop.end ? endFrames : 0) + fps) return []
  const total = totalFrames / fps
  const first = loop.at ?? pointAt(0)
  const moves: FrameMove[] = [
    { startFrame: 0, endFrame: openFrames, plan: { keys: openKeys(first, loop.end), shake: null, fw: 1, fh: 1 }, at: first }
  ]
  if (loop.end) {
    const last = loop.at ?? pointAt(Math.max(0, total - 1 / fps))
    const startFrame = totalFrames - endFrames
    // Keys on the stretch's own clock: the end, where the next frame would be, at its frame count from the start.
    const keys = endKeys(last, endFrames / fps)
    moves.push({ startFrame, endFrame: totalFrames, plan: { keys, shake: null, fw: 1, fh: 1 }, at: last })
  }
  return moves
}

/** How close the loop has the frame at output time `t`, and about which point; null outside its moves. */
export function loopZoomAt(moves: FrameMove[], t: number, fps: number): { move: FrameMove; at: number } | null {
  for (const m of moves) {
    const from = m.startFrame / fps
    if (t >= from - 1e-6 && t < m.endFrame / fps) return { move: m, at: t - from }
  }
  return null
}
