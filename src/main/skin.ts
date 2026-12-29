import { FFMPEG_PATH } from './ffmpeg'
import { platform } from './platform'
import type { VisionSample } from './track'
import { lightOff, skinOf, type SkinReading } from '../shared/clipping/skin'
import type { Look } from '../shared/edit/look'

/** Frames a clip's light is read from: enough for a stage that changes its lights part way through. */
const FRAMES = 9
/** The skin of a face, sampled this many pixels across and down. */
const PATCH = 16
/** Read at once, so a clip's light takes about a second. */
const AT_ONCE = 3

/** The middle of a face, below the eyes and above the mouth: cheeks and nose, clear of hair, beard and background. */
function patch(face: VisionSample['faces'][number]): { x: number; y: number; w: number; h: number } {
  return { x: face.x + face.w * 0.22, y: face.y + face.h * 0.4, w: face.w * 0.56, h: face.h * 0.28 }
}

/** The skin of one face in one frame, or null where the frame could not be read. */
async function readAt(path: string, sec: number, face: VisionSample['faces'][number]): Promise<SkinReading | null> {
  const p = patch(face)
  const parts: Uint8Array[] = []
  const n = (v: number): string => v.toFixed(5)
  const args = [
    '-hide_banner', '-nostats', '-loglevel', 'error', '-ss', sec.toFixed(3), '-i', path, '-an', '-frames:v', '1',
    '-vf', `crop=iw*${n(p.w)}:ih*${n(p.h)}:iw*${n(p.x)}:ih*${n(p.y)},scale=${PATCH}:${PATCH}:flags=area,format=rgb24`,
    '-f', 'rawvideo', 'pipe:1'
  ]
  const r = await platform().run(FFMPEG_PATH, args, { onBytes: (b) => parts.push(b) })
  const all = Buffer.concat(parts)
  return r.code === 0 && all.length >= PATCH * PATCH * 3 ? skinOf(all.subarray(0, PATCH * PATCH * 3)) : null
}

/**
 * What takes the stage's light off the speaker over a stretch, from their face in a few frames of it (the samples
 * timed from `startSec`, as the face finder gives them); null where it is natural already or can't be read.
 */
export async function readLight(path: string, samples: VisionSample[], startSec: number): Promise<Look | null> {
  const seen = samples.filter((s) => s.faces.length > 0)
  const at = seen.length <= FRAMES ? seen : Array.from({ length: FRAMES }, (_, i) => seen[Math.floor(((i + 0.5) * seen.length) / FRAMES)])
  const readings: SkinReading[] = []
  for (let i = 0; i < at.length; i += AT_ONCE) {
    const some = at.slice(i, i + AT_ONCE).map((s) => {
      const face = s.faces.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a))
      return readAt(path, startSec + s.t, face).catch(() => null)
    })
    for (const r of await Promise.all(some)) if (r) readings.push(r)
  }
  return lightOff(readings)
}
