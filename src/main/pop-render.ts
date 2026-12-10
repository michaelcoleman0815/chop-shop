import { promises as fs } from 'fs'
import { join } from 'path'
import { outToSrc } from '../shared/edit'
import { firmEdge, masksAt, placeMask, type CutoutTrack } from '../shared/fx'
import type { Segment } from './cut-render'
import { encoder, loadMasks, maskFrame } from './fx-render'

/**
 * The cut-outs a split's speaker is drawn through where their head breaks over the seam (Segment.pop, Broll.pop):
 * for each such segment, the band over its window, white where Vision found the person, frame for frame from the
 * segment's first, as a lossless file the split lays the band through (cut-render). Read from the same picture the
 * segment plays, through its own speed. A segment whose stretch has no cut-out gets none, and its head is not drawn
 * over the seam.
 */
export async function preparePops(
  segments: Segment[],
  input: {
    tracks: CutoutTrack[]
    width: number
    fps: number
    ffmpeg: string
    workDir: string
    signal?: AbortSignal
  }
): Promise<void> {
  const wanted = segments.filter((s) => s.pop && s.headTop !== undefined && !s.hold && !s.reverse && s.treatment?.frame === 'split')
  if (wanted.length === 0) return
  const people = input.tracks.filter((t) => t.kind === 'person' && t.samples.length > 0)
  if (people.length === 0) return
  const loaded = await loadMasks(people)
  const dir = join(input.workDir, 'pops')
  await fs.mkdir(dir, { recursive: true })
  for (const [n, s] of wanted.entries()) {
    const pop = s.pop as NonNullable<Segment['pop']>
    const track = people.find((t) => t.path === s.path)
    if (!track) continue
    const pic = s.picture
      ? { startSec: s.picture.startSec, durationSec: s.picture.durationSec, steps: s.picture.steps }
      : { startSec: s.startSec, durationSec: s.durationSec, steps: s.steps }
    // The band over the window, in the cut-out's own pixels: the picture's whole width, from `from` to the window.
    const r = {
      x: 0,
      y: pop.from * track.height,
      w: track.width,
      h: ((s.headTop as number) - pop.from) * track.height
    }
    const path = join(dir, `pop-${String(n).padStart(2, '0')}.mkv`)
    const out = encoder(input.ffmpeg, path, input.width, pop.band, input.fps, 'gbrp', input.signal)
    // A frame past the picture's end, as the segment reads it.
    const frames = Math.ceil(pic.durationSec * input.fps) + 2
    try {
      for (let f = 0; f < frames; f++) {
        const o = f / input.fps
        const t = pic.startSec + (pic.steps ? outToSrc(pic.steps, o) : o)
        const person = masksAt(track, t, loaded)[0]?.mask
        await out.write(maskFrame(person ? firmEdge(placeMask(person, r, input.width, pop.band)) : undefined, input.width, pop.band))
      }
      await out.end()
    } catch (err) {
      out.kill()
      console.warn(`[pop] no cut-out band for ${s.path}:`, err instanceof Error ? err.message : err)
      continue
    }
    pop.mask = path
  }
}
