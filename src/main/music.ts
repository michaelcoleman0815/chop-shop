import { basename, extname, join } from 'path'
import { findBeats, readMono, SAMPLE_RATE } from './beats'
import { platform } from './platform'

/**
 * A music track made ready to be a bed: how long it runs, how loud it was
 * mastered, its tempo and every beat. And the person's own music, searched
 * by name. Nothing leaves the machine.
 */

export interface TrackFacts {
  durationSec: number
  lufs: number | null
  bpm: number | null
  beats: number[]
  /**
   * The first beat once an opening that swells in has finished rising: where a bed that has to land at once (a
   * section change, a hook) comes in. The first beat when it plays at its level from the start; null when it is
   * still rising after the first minute.
   */
  bodySec: number | null
}

/**
 * How the body is found, from half-second levels: the first moment within BODY_DB of the level the next
 * BODY_AHEAD_SEC hold, and that level no more than BODY_FLOOR_DB under the track's usual one, so a quiet verse
 * counts as the track playing and only a rise is skipped.
 */
const BODY_STEP_SEC = 0.5
const BODY_DB = 3
const BODY_AHEAD_SEC = 6
const BODY_FLOOR_DB = 15
const BODY_LATEST_SEC = 60

/** Where a track's body starts (TrackFacts.bodySec), from its samples and beats. */
export function bodyStart(samples: Float32Array, sampleRate: number, beats: number[]): number | null {
  const step = Math.round(sampleRate * BODY_STEP_SEC)
  const levels: number[] = []
  for (let i = 0; i + step <= samples.length; i += step) {
    let sum = 0
    for (let j = i; j < i + step; j++) sum += samples[j] * samples[j]
    levels.push(10 * Math.log10(sum / step + 1e-12))
  }
  const sounding = levels.filter((l) => l > -60).sort((a, b) => a - b)
  if (sounding.length === 0) return null
  // Its usual level: most of the track is at least this loud.
  const usual = sounding[Math.floor(sounding.length * 0.6)]
  const ahead = Math.round(BODY_AHEAD_SEC / BODY_STEP_SEC)
  const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  for (let i = 0; i < levels.length && i * BODY_STEP_SEC <= BODY_LATEST_SEC; i++) {
    const next = median(levels.slice(i, i + ahead))
    if (levels[i] < next - BODY_DB || next < usual - BODY_FLOOR_DB) continue
    const at = i * BODY_STEP_SEC
    // On a beat: the first one from a quarter of a step before it, so a beat just ahead of the level counts.
    const beat = beats.find((b) => b >= at - BODY_STEP_SEC / 4)
    return Number((beat !== undefined && beat - at < 1 ? beat : at).toFixed(4))
  }
  return null
}

const AUDIO = /\.(mp3|m4a|aac|wav|aiff?|flac|ogg|opus)$/i

/** Integrated loudness of a file, from ffmpeg's EBU R128 meter; null when it cannot say. */
export async function trackLoudness(ffmpeg: string, path: string, signal?: AbortSignal): Promise<number | null> {
  let log = ''
  try {
    await platform().run(ffmpeg, ['-hide_banner', '-nostats', '-i', path, '-vn', '-af', 'ebur128', '-f', 'null', '-'], {
      signal,
      onStderr: (text) => (log = (log + text).slice(-6000))
    })
  } catch {
    return null
  }
  const m = /I:\s+(-?\d+(?:\.\d+)?) LUFS/.exec(log.slice(log.lastIndexOf('Summary:')))
  return m ? Number(m[1]) : null
}

/** Everything a bed needs to know about a track. */
export async function analyzeTrack(ffmpeg: string, path: string, signal?: AbortSignal): Promise<TrackFacts> {
  const [samples, lufs] = await Promise.all([readMono(ffmpeg, path, 900, signal), trackLoudness(ffmpeg, path, signal)])
  if (samples.length === 0) throw new Error(`${basename(path)} has no sound to use.`)
  const grid = findBeats(samples)
  const beats = grid.beats.map((b) => Number(b.toFixed(4)))
  return {
    durationSec: samples.length / SAMPLE_RATE,
    lufs: lufs !== null && Number.isFinite(lufs) && lufs > -70 ? lufs : null,
    bpm: grid.bpm > 0 ? grid.bpm : null,
    beats,
    bodySec: bodyStart(samples, SAMPLE_RATE, beats)
  }
}

/**
 * Tracks in the music folders whose names hold every word asked for, best
 * matches first: a name that starts with the words, then the shortest. Looks
 * two folders deep and stops after a few thousand files.
 */
export async function findTracks(query: string, roots: string[], limit = 8): Promise<{ path: string; name: string }[]> {
  const words = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  const found: { path: string; name: string }[] = []
  let seen = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 2 || seen > 5000) return
    const entries = await platform().files.list(dir)
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const path = join(dir, e.name)
      if (e.directory) await walk(path, depth + 1)
      else if (AUDIO.test(e.name)) {
        seen++
        const name = basename(e.name, extname(e.name))
        const lower = name.toLowerCase()
        if (words.every((w) => lower.includes(w))) found.push({ path, name })
      }
    }
  }
  for (const root of roots) await walk(root, 0)
  const first = words[0] ?? ''
  return found
    .sort((a, b) => {
      const sa = a.name.toLowerCase().startsWith(first) ? 0 : 1
      const sb = b.name.toLowerCase().startsWith(first) ? 0 : 1
      return sa - sb || a.name.length - b.name.length
    })
    .slice(0, limit)
}
