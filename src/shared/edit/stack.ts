import { z } from 'zod'
import { RectSchema, type Rect, type StreamLayout } from '../stream/layout'

/**
 * A streamer's Short from one recording of their stream: the camera from its box over the game, cropped across
 * the top of the tall frame, and the game cropped under it, both from the same frame so they never drift. Measured
 * on the streamers' own Shorts (docs/research/gaming-streaming.md): the camera takes the top 41 to 42% (Jynxzi) or
 * 33% (CaseOh), cropped to its face; the game below is cropped to the middle of the play. A leaf module, like
 * box.ts, so the schema can use it.
 */

export const StackSchema = z.object({
  /** The recording the camera's box was found in: other recordings in the edit fill the frame as before. */
  source: z.string().min(1).max(64),
  /** The camera's box in that recording, as shares of its frame. */
  cam: RectSchema,
  /** The face's usual place in the recording, so the camera is cropped round it; null crops its middle. */
  face: RectSchema.nullable(),
  /** The share of the frame's height the camera takes, from the top. */
  top: z.number().min(0.2).max(0.6),
  /** Where the game's crop centres across the recording, 0 to 1. */
  gameX: z.number().min(0).max(1)
})
export type Stack = z.infer<typeof StackSchema>

/** The camera takes between these shares of the frame's height: CaseOh's 33% to Jynxzi's 42%, a little either side. */
export const STACK_TOP_MIN = 0.3
export const STACK_TOP_MAX = 0.42
/** Trimmed off each side of a camera's box, as a share of it: its rim and any border drawn round it. */
const RIM = 0.02
/** The game's crop moves off the camera, but never so far that the middle of the play leaves its middle half. */
const PLAY_KEPT = 0.25

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

/** The camera's box without its rim, in the recording's pixels. */
function camPixels(cam: Rect, src: { width: number; height: number }): { x: number; y: number; w: number; h: number } {
  const w = cam.w * src.width
  const h = cam.h * src.height
  return { x: cam.x * src.width + w * RIM, y: cam.y * src.height + h * RIM, w: w * (1 - 2 * RIM), h: h * (1 - 2 * RIM) }
}

/**
 * The stack for a recording whose layout has a camera, in a frame of the given size; null when there is no camera.
 * The camera keeps its own shape across the frame's width where it can, between a third and two fifths of the
 * height; the game's crop centres on the middle of the play, moved aside so the camera does not show twice.
 */
export function stackFor(
  layout: StreamLayout | null | undefined,
  sourceId: string,
  src: { width: number; height: number },
  frame: { width: number; height: number }
): Stack | null {
  if (!layout?.cam || src.width <= 0 || src.height <= 0) return null
  const cam = camPixels(layout.cam, src)
  if (cam.w < 8 || cam.h < 8) return null
  const top = Math.round(clamp(frame.width / (cam.w / cam.h) / frame.height, STACK_TOP_MIN, STACK_TOP_MAX) * 1000) / 1000
  const stack: Stack = { source: sourceId, cam: layout.cam, face: layout.face, top, gameX: 0.5 }
  return { ...stack, gameX: Math.round(gameCentre(stack, src, frame) * 1000) / 1000 }
}

/**
 * A stream's clip as a cutaway filling the frame (frame broll), stacked as the streamer's own Shorts are: its
 * camera's crop across the top and the rest of the stream under it, from the camera found in the clip
 * (main/stream-read). Null for a clip with no camera, for a split's or a card's picture, and for one a camera move of
 * its own or playing backwards has instead; the slow zoom inside its parts is not one (edit/cutaway-camera).
 */
export function cutawayStack(
  treatment: { frame: string; broll: { path: string; camera?: { kind?: string; stacked?: boolean }; reverse?: boolean } | null },
  layout: StreamLayout | null | undefined,
  size: { width: number; height: number } | null | undefined,
  frame: { width: number; height: number }
): Stack | null {
  const b = treatment.broll
  if (treatment.frame !== 'broll' || !b || (b.camera && !b.camera.stacked) || b.reverse || !size) return null
  return stackFor(layout, 'cutaway', size, frame)
}

/** Where the game's crop centres across the recording: the middle, moved off the camera as far as it may go. */
function gameCentre(stack: Stack, src: { width: number; height: number }, frame: { width: number; height: number }): number {
  const game = gameShare(stack, src, frame)
  const half = game.w / 2
  const camL = stack.cam.x
  const camR = stack.cam.x + stack.cam.w
  let x = 0.5
  // Only a camera beside the middle is stepped round: one across the middle would leave no play to show.
  if (camR < 0.5 && camR > x - half) x = Math.min(camR + half, 0.5 + game.w * PLAY_KEPT)
  else if (camL > 0.5 && camL < x + half) x = Math.max(camL - half, 0.5 - game.w * PLAY_KEPT)
  return clamp(x, half, 1 - half)
}

/** The game's crop as shares of the recording: as tall as it can be at the shape of the frame under the camera. */
function gameShare(stack: Stack, src: { width: number; height: number }, frame: { width: number; height: number }): Rect {
  const aspect = frame.width / Math.max(1, frame.height * (1 - stack.top))
  let h = src.height
  let w = h * aspect
  if (w > src.width) {
    w = src.width
    h = w / aspect
  }
  return { x: 0, y: (1 - h / src.height) / 2, w: w / src.width, h: h / src.height }
}

/**
 * Where the two halves come from and go, for the export and the preview: the camera's crop and the game's, as
 * shares of the recording, and the camera's height in the frame's pixels (even, as the export needs).
 */
export function stackRects(
  stack: Stack,
  src: { width: number; height: number },
  frame: { width: number; height: number }
): { topPx: number; cam: Rect; game: Rect } {
  const even = (v: number): number => Math.max(2, Math.round(v / 2) * 2)
  const topPx = Math.min(even(frame.height * stack.top), even(frame.height) - 2)
  const cam = camCrop(stack.cam, stack.face, src, frame.width / topPx)
  const game = gameShare(stack, src, frame)
  const gx = clamp(stack.gameX - game.w / 2, 0, 1 - game.w)
  return { topPx, cam, game: { ...game, x: gx } }
}

/**
 * A camera's box cropped to a shape (its width over its height), round the face: at the sides when the box is
 * wider, top and foot when taller with the face a little above the middle, as a camera frames a head. Shares of
 * the recording, the box's rim trimmed.
 */
export function camCrop(cam: Rect, face: Rect | null, src: { width: number; height: number }, want: number): Rect {
  if (face && keyed(cam, face)) return aroundFace(face, src, want)
  const c = camPixels(cam, src)
  let { x, y, w, h } = c
  if (w / h > want) {
    const nw = h * want
    const fx = face ? (face.x + face.w / 2) * src.width : x + w / 2
    x = clamp(fx - nw / 2, c.x, c.x + c.w - nw)
    w = nw
  } else {
    const nh = w / want
    const fy = face ? (face.y + face.h * 0.45) * src.height : y + h / 2
    y = clamp(fy - nh * 0.45, c.y, c.y + c.h - nh)
    h = nh
  }
  return { x: x / src.width, y: y / src.height, w: w / src.width, h: h / src.height }
}

/**
 * A camera with its background taken out (keyed over the game, as Jynxzi's is in play) has no box of its own: the
 * edges found are the person's, and the box's top sits on the top of their head. Told by a face that reaches the
 * box's top or past any side of it.
 */
export function keyed(cam: Rect, face: Rect): boolean {
  const slack = face.h * 0.15
  return (
    face.y < cam.y + slack ||
    face.x < cam.x - slack ||
    face.x + face.w > cam.x + cam.w + slack ||
    face.y + face.h > cam.y + cam.h + slack
  )
}

/** In the streamers' own Shorts the face is about two fifths of the camera's height, its top a quarter down. */
const FACE_OF_HEIGHT = 0.4
const FACE_TOP_AT = 0.25

/**
 * The camera's crop framed round the face as a camera frames a head and shoulders, from the whole recording, for a
 * camera with no box of its own. Shares of the recording.
 */
function aroundFace(face: Rect, src: { width: number; height: number }, want: number): Rect {
  let h = Math.min(src.height, (face.h * src.height) / FACE_OF_HEIGHT)
  let w = h * want
  if (w > src.width) {
    w = src.width
    h = w / want
  }
  const fx = (face.x + face.w / 2) * src.width
  const x = clamp(fx - w / 2, 0, src.width - w)
  const y = clamp(face.y * src.height - h * FACE_TOP_AT, 0, src.height - h)
  return { x: x / src.width, y: y / src.height, w: w / src.width, h: h / src.height }
}

/** How a stack reads: "the camera across the top 42%, the game under it". */
export function describeStack(stack: Stack): string {
  return `the camera across the top ${Math.round(stack.top * 100)}%, the game under it`
}
