import type { Rect, StreamLayout } from '../stream/layout'
import { keyed } from './stack'

/**
 * A player's own camera in a friends' edit, drawn as Jelly draws his and his friends' (docs/research/gaming-streaming.md,
 * measured frame by frame at 60 fps on his heist, six stars and sumo videos):
 * - the camera shown is always the one of the player whose view is on screen, where their recording has it, with a
 *   border in their colour; nothing of another player's is laid over a view;
 * - on a big reaction of theirs it grows 1.3 times from the corner of the frame it sits in, over 6 frames, blurred
 *   with the movement and tipping a few degrees, then holds;
 * - it is back to its size in one frame, with no animation, on the next beat.
 * A camera keyed over the game, with no box of its own, is left as recorded, as Jelly leaves a friend's.
 */

/** How much bigger the camera grows: Jelly's 21.6% of the frame's width to 28.1%. */
export const CAM_GROW = 1.3

/**
 * The camera's size on each 60th of a second of the growth, from its first frame: measured on every frame of three
 * (heist 292.38, 177.20 and 500.63 s), 1.04, 1.11, 1.20, 1.25, 1.28 and 1.30 times. The picture inside is scaled with
 * it, not widened.
 */
export const GROW_KEYS = [1, 1.04, 1.11, 1.2, 1.25, 1.28, 1.3] as const

/** The tip on the same frames, in degrees: its free corner swings out on frames 1 to 3 and is straight by frame 5. */
export const TILT_KEYS = [0, 2, 3.5, 2, 0.5, 0, 0] as const

/** One frame of the growth: a 60th of a second. */
export const GROW_STEP_SEC = 1 / 60

/** How long the growth takes: 6 frames at 60 fps. */
export const GROW_SEC = (GROW_KEYS.length - 1) * GROW_STEP_SEC

/**
 * How blurred each frame of the growth is, as a share of the heaviest, a 60th of a second apart: his 1st and 3rd
 * frames blurred, his 2nd the most, his 4th a little, his 5th sharp, as stepping through his frames shows.
 */
export const BLUR_KEYS = [0, 0.6, 1, 0.6, 0.3, 0, 0] as const

/** How strong the blur is at its heaviest, as a share of the camera's width: about 5.5 px on his 276. */
export const BLUR_OF_WIDTH = 0.02

/** The border's thickness, as a share of the frame's width: about 1%, as Jelly's. */
export const CAM_RIM = 0.01

/** A value between keys a frame apart, `sec` from the first; the last key after them. */
function keyed60(keys: readonly number[], sec: number): number {
  if (sec <= 0) return keys[0]
  const at = sec / GROW_STEP_SEC
  const i = Math.floor(at)
  if (i >= keys.length - 1) return keys[keys.length - 1]
  return keys[i] + (keys[i + 1] - keys[i]) * (at - i)
}

/** How the camera stands `sec` after it starts to grow: its scale, its tip in degrees, and whether its frame is blurred. */
export function growAt(sec: number): { scale: number; tilt: number; blurred: boolean } {
  return {
    scale: keyed60(GROW_KEYS, sec),
    tilt: keyed60(TILT_KEYS, sec),
    blurred: (BLUR_KEYS[Math.round(sec / GROW_STEP_SEC)] ?? 0) > 0
  }
}

/** The corner of the frame a camera grows from: the one nearest it, so it grows inwards. */
export function anchorOf(box: Rect): { right: boolean; bottom: boolean } {
  return { right: box.x + box.w / 2 >= 0.5, bottom: box.y + box.h / 2 >= 0.5 }
}

/**
 * Which way the camera tips as it grows: its free corner swings away from the corner it grows from. 1 is clockwise
 * (a camera at the top right, or the bottom left), -1 the other way.
 */
export function tiltSign(box: Rect): 1 | -1 {
  const a = anchorOf(box)
  return a.right !== a.bottom ? 1 : -1
}

/** The camera's box grown `scale` times from its corner, kept inside the frame. Shares of the frame. */
export function grownBox(box: Rect, scale: number = CAM_GROW): Rect {
  const a = anchorOf(box)
  const w = Math.min(1, box.w * scale)
  const h = Math.min(1, box.h * scale)
  const x = a.right ? box.x + box.w - w : box.x
  const y = a.bottom ? box.y + box.h - h : box.y
  return { x: Math.max(0, Math.min(1 - w, x)), y: Math.max(0, Math.min(1 - h, y)), w, h }
}

/**
 * A recording's own camera as a box to draw and grow: the box its layout found (stream/layout), unless the camera is
 * keyed over the game (edit/stack keyed), whose box stops at the hair and has nothing round it to grow.
 */
export function ownCamera(layout: StreamLayout | null | undefined): Rect | null {
  const cam = layout?.cam
  if (!cam || cam.w <= 0 || cam.h <= 0) return null
  if (layout?.face && keyed(cam, layout.face)) return null
  return cam
}

/**
 * Whether a recording's picture fills the frame as it is, so its camera's box is the same box in the frame: the same
 * shape to within 1%.
 */
export function fillsAsIs(source: { width: number; height: number }, frame: { width: number; height: number }): boolean {
  if (source.width <= 0 || source.height <= 0 || frame.width <= 0 || frame.height <= 0) return false
  return Math.abs(source.width / source.height / (frame.width / frame.height) - 1) <= 0.01
}
