import { viewAt, windowAt, type CameraPlan } from './camera'

/**
 * Motion blur on the edit's camera: a frame shows the picture over the time a shutter is open, so a zoom that moves
 * fast smears along its path, outward from the point it holds, while the slow pushes stay sharp.
 *
 * The owner's own punches blur this way. Fitted on the Googlebook punch at 2:03 (4 December 2026), frame by frame
 * against the shot's still first frame zoomed along the punch curve and averaged over a shutter: 150 degrees fits
 * the six fastest frames best (120 to 180 within the noise; none and 270 or more clearly worse), centred on the
 * frame's own moment. At the punch's fastest, 0.37 s in, that smears the frame's far corner by about 10 pixels of
 * a 1080 by 1920 Short; HaylsWorld's 3.1x whip at the loop by over a hundred.
 *
 * A frame is drawn as the average of the view at a few moments across its shutter, the frame's own moment first,
 * so where nothing smears the first alone is the picture (render/camera blurredMove, and the preview's twin).
 */

/** The shutter as a share of a frame: 150 degrees. */
export const CAMERA_SHUTTER = 150 / 360

/** A smear shorter than this, in pixels of the finished frame, is not drawn: on a 1080 frame it cannot be seen. */
export const MIN_SMEAR_PX = 2.5
/** Moments across a shutter at most this far apart on the frame, in pixels, so a smear reads as one and never as copies. */
const STEP_PX = 2.5
/**
 * The most moments a frame is drawn from, odd so one is the frame's own: After Effects draws 16 by default. Each is
 * the camera's filter over the whole frame once more, so a whip with a smear of a hundred pixels is drawn from 17
 * moments 6 pixels apart, which its own blur hides, rather than 41.
 */
export const MAX_SHUTTER_SAMPLES = 17

/** How far the picture moves within the shutter of the frame at `t`, at the frame's farthest point, in pixels of `out`. */
export function cameraSmear(plan: CameraPlan, t: number, fps: number, out: { width: number; height: number }): number {
  const half = CAMERA_SHUTTER / fps / 2
  const a = windowAt(viewAt(plan, t - half), plan.fw, plan.fh)
  const b = windowAt(viewAt(plan, t + half), plan.fw, plan.fh)
  // Each corner of the frame, through the window as the shutter opens to the recording, and back out through the
  // window as it closes: the move is a scale and a shift, so a corner is where it moves most.
  let most = 0
  for (const [u, v] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1]
  ]) {
    const u2 = (a.x + u * a.w - b.x) / b.w
    const v2 = (a.y + v * a.h - b.y) / b.h
    most = Math.max(most, Math.hypot((u2 - u) * out.width, (v2 - v) * out.height))
  }
  return most
}

export interface CameraShutter {
  /**
   * The stretches of frames it blurs, counted from the piece's first (0), each from its first up to and including
   * its last: only where the camera moves fast enough to smear, so a camera that drifts between quick moves is
   * blurred over the quick moves alone.
   */
  stretches: [number, number][]
  /** When each moment is taken, in seconds from the frame's own: the frame's own first, then the rest across the shutter. */
  offsets: number[]
}

/** Stretches this few frames apart are one: copies switched off and on again for a frame or two save nothing. */
const JOIN_FRAMES = 3

/** The moments a shutter opens over, `n` of them evenly across it (n odd), the middle one first. */
export function cameraShutterOffsets(n: number, fps: number): number[] {
  const count = Math.max(1, n | 1)
  if (count === 1) return [0]
  const span = CAMERA_SHUTTER / fps
  const all = Array.from({ length: count }, (_, k) => (k / (count - 1) - 0.5) * span)
  const middle = (count - 1) / 2
  return [0, ...all.filter((_, k) => k !== middle)]
}

/**
 * The blur a plan needs over a piece of `frames` frames whose first is `offset` seconds into the plan's clock:
 * the stretch of frames that smear, and as many moments as keep the longest smear smooth. Null where every frame
 * is sharp, as a still shot and a slow push are.
 */
export function cameraShutter(
  plan: CameraPlan,
  offset: number,
  frames: number,
  fps: number,
  out: { width: number; height: number }
): CameraShutter | null {
  if (plan.keys.length < 2 && !plan.shake) return null
  const stretches: [number, number][] = []
  let most = 0
  for (let i = 0; i < frames; i++) {
    const s = cameraSmear(plan, offset + i / fps, fps, out)
    if (s < MIN_SMEAR_PX) continue
    most = Math.max(most, s)
    const last = stretches[stretches.length - 1]
    if (last && i - last[1] <= JOIN_FRAMES) last[1] = i
    else stretches.push([i, i])
  }
  if (stretches.length === 0) return null
  const n = Math.min(MAX_SHUTTER_SAMPLES, Math.max(3, 2 * Math.ceil(most / STEP_PX / 2) + 1))
  return { stretches, offsets: cameraShutterOffsets(n, fps) }
}

/**
 * The moments the frame at `t` is drawn from, for a preview that draws one frame at a time: null where it is sharp,
 * otherwise as many as keep its smear smooth, up to `most`.
 */
export function cameraMomentsAt(
  plan: CameraPlan,
  t: number,
  fps: number,
  out: { width: number; height: number },
  most = MAX_SHUTTER_SAMPLES
): number[] | null {
  const smear = cameraSmear(plan, t, fps, out)
  if (smear < MIN_SMEAR_PX) return null
  const n = Math.min(most, MAX_SHUTTER_SAMPLES, Math.max(3, 2 * Math.ceil(smear / STEP_PX / 2) + 1))
  return cameraShutterOffsets(n, fps)
}
