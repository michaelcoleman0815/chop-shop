import { z } from 'zod'

/**
 * The sound of the whole video beyond the words: a voice made clean and
 * even, and a music bed that sits under it and dips whenever anyone speaks.
 *
 * Ducking is worked out from the words, not listened for: the bed is already
 * down when a sentence starts and comes back up after it ends, the same way
 * in every render. A leaf module, like timing.ts, so the schema can use it.
 */

/** How much clean-up the voice gets: 0 is none, 1 the most. */
export const VoiceSchema = z.object({
  polish: z.number().min(0).max(1),
  /**
   * A voice in a room, as a sermon is: the room under it is taken down by as
   * much as turning the voice up would let it be heard, from a print of the
   * room the render finds in the pauses, and the pauses that are only room
   * are dipped (main/render/levels). Absent leaves the room as recorded.
   */
  room: z.boolean().optional()
})
export type Voice = z.infer<typeof VoiceSchema>

/** A track a bed changes to at a section: where in it to start, and what was found when it was added. */
export const BedTrackSchema = z.object({
  path: z.string().min(1),
  /** Where in the track it comes in, in seconds: its first beat, so it lands on the cut. */
  inSec: z.number().min(0),
  durationSec: z.number().positive().optional(),
  lufs: z.number().optional(),
  bpm: z.number().positive().optional(),
  beats: z.array(z.number().min(0)).max(20000).optional()
})
export type BedTrack = z.infer<typeof BedTrackSchema>

/**
 * From a beat on, until the next section, the bed steps up or down, changes track, or both, as the owner's videos
 * step theirs at section breaks (docs/research/sound-design.md): Tech Expensive about 10 dB up for a section and
 * back, Googlebook a different track for its last part. A section names its own step: absent is the bed's level.
 */
export const BedSectionSchema = z.object({
  beat: z.string().min(1),
  /** How much louder (or quieter) the bed sits in this section, in dB. */
  db: z.number().min(-20).max(20).optional(),
  /** A different track from here on, coming in on the cut; absent keeps the one playing. */
  track: BedTrackSchema.optional()
})
export type BedSection = z.infer<typeof BedSectionSchema>

/**
 * The music cut dead under a line, from a word to a word, coming back as the next line starts, as creators cut it
 * before a payoff (0.5 to 5.5 s at a time). A riser leading it back in is a sound on the next line's word (edit/sfx).
 */
export const BedStopSchema = z.object({ from: z.string().min(1), to: z.string().min(1) })
export type BedStop = z.infer<typeof BedStopSchema>

/** A beat of the music: its time in the track, in seconds. */
export const MusicSchema = z.object({
  path: z.string().min(1),
  /** How loud the bed sits under the voice when nobody speaks, in dB against the voice: -12 is well under it. */
  levelDb: z.number().min(-40).max(0),
  /** How much further it dips while anyone speaks, in dB. 0 never dips. */
  duckDb: z.number().min(0).max(30),
  /** Where in the track it starts, in seconds. */
  inSec: z.number().min(0),
  fadeInSec: z.number().min(0).max(10),
  fadeOutSec: z.number().min(0).max(10),
  // Found when the track was added; absent until then.
  /** How long the track runs; it loops past that. */
  durationSec: z.number().positive().optional(),
  /** Its loudness as mastered, in LUFS, so any track sits at the same level. */
  lufs: z.number().optional(),
  /** Its tempo, in beats per minute, where it is steady. */
  bpm: z.number().positive().optional(),
  /** Every beat, in seconds of the track. */
  beats: z.array(z.number().min(0)).max(20000).optional(),
  /**
   * Under the cold open only (op cold-open), fading out where the conversation starts, as a podcast's is.
   * Absent, it is, when the edit has a cold open; false plays it under everything.
   */
  coldOpenOnly: z.boolean().optional(),
  /**
   * How much louder it plays under the opening, in dB: the cold open, or else the first beat (at most the first
   * 15 s), dropping to its level as the video proper starts. Absent or 0 is no lift.
   */
  openDb: z.number().min(0).max(20).optional(),
  /** How much louder it comes up for the ending, in dB: the last beat, at most the last 40 s. Absent or 0 is none. */
  endDb: z.number().min(0).max(20).optional(),
  /** Where it steps or changes track, by beat (op music-section). */
  sections: z.array(BedSectionSchema).max(40).optional(),
  /** Where it is cut dead under a line (op music-stop). */
  stops: z.array(BedStopSchema).max(60).optional()
})
export type Music = z.infer<typeof MusicSchema>

export const DEFAULT_MUSIC = { levelDb: -12, duckDb: 12, inSec: 0, fadeInSec: 1, fadeOutSec: 2 }

/**
 * A bed under the whole video, as tech and explainer channels run theirs (docs/research/sound-design.md): steady
 * while anyone speaks, a little up in a real pause, up for the opening hook and the ending, and in at once rather
 * than faded up, so the hook lands on it. Measured on the owner's own videos (the hook 8 to 13 dB up, the ending 6
 * to 8) and six of nine creators' (no pumping between words). Its level, 20 dB under the voice's loudness while
 * anyone speaks, measures in an export as about 23 dB under the voice's loud moments, as the creators' beds (19 to
 * 24) and the owner's Googlebook (21 to 26) do.
 */
export const STEADY_BED = { levelDb: -17, duckDb: 3, openDb: 8, endDb: 6, coldOpenOnly: false, fadeInSec: 0.3 }

/**
 * How long the opening lift lasts without a cold open: whole beats from the start until at least the first 5 s,
 * never past 15 s. The ending's: whole beats back from the end until at least a tenth of the video (15 s at most),
 * never more than the last 40 s.
 */
export const OPEN_LIFT_MIN_SEC = 5
export const OPEN_LIFT_MAX_SEC = 15
export const END_LIFT_MIN_SEC = 15
export const END_LIFT_MAX_SEC = 40
/** How long the opening lift takes to drop away, and the ending's to come up. */
export const OPEN_DROP_SEC = 0.8
export const END_RISE_SEC = 2
/** Lifts this close together are one: a video too short for both keeps the opening's only. */
const LIFTS_APART_SEC = 5
/** How long a section's step takes, centred on its start, so it lands with the cut. */
export const STEP_SEC = 0.3
/**
 * A stop: the music drops this far, this fast, a little before the line's first word, so the word starts in
 * silence; and comes back as fast as the next line starts. Held no longer than STOP_MAX_SEC (the longest
 * measured, 5.5 s), and a line with nothing straight after it is held STOP_HOLD_SEC past its last word.
 */
export const STOP_DB = -80
export const STOP_LEAD_SEC = 0.08
export const STOP_CUT_SEC = 0.03
export const STOP_MAX_SEC = 6
export const STOP_HOLD_SEC = 0.6
/** The next line follows a stopped one when it starts within this; further off, the stop holds STOP_HOLD_SEC. */
export const STOP_FOLLOW_SEC = 1.5
/** The words a stop names span at most this in their recording: a line or two, never a stretch of the video. */
export const MAX_STOP_WORDS_SEC = 15
/** How long the old track takes to go when the bed changes track; the new one comes in on the cut, in this long. */
export const CHANGE_OUT_SEC = 0.35
export const CHANGE_IN_SEC = 0.04

/**
 * The level a voice is usually recorded at. Whatever plays the recording as it
 * is, rather than at the loudness target (the preview, a project opened in
 * Premiere), sets the music and the sounds against this.
 */
export const RECORDED_VOICE_LUFS = -20

/** A point on the bed's level: at `t` seconds of the video, `db` relative to where it sits. */
export interface LevelKey {
  t: number
  db: number
}

/** How early the bed starts to dip before speech, and how long it takes to come back after. */
export const DUCK_ATTACK_SEC = 0.2
export const DUCK_RELEASE_SEC = 0.5
/** Words closer than this are one stretch of speech: the bed does not bob up between them. */
export const DUCK_JOIN_SEC = 0.8

/**
 * The bed's level over the video from the words' times: down by `duckDb`
 * from just before each stretch of speech to just after it, as straight
 * ramps between keys. Empty when it never dips.
 */
export function duckingKeys(
  words: { outStart: number; outEnd: number }[],
  duckDb: number,
  durationSec: number
): LevelKey[] {
  if (duckDb <= 0 || words.length === 0) return []
  const spans: [number, number][] = []
  for (const w of [...words].sort((a, b) => a.outStart - b.outStart)) {
    const last = spans[spans.length - 1]
    if (last && w.outStart - last[1] < DUCK_JOIN_SEC) last[1] = Math.max(last[1], w.outEnd)
    else spans.push([w.outStart, w.outEnd])
  }
  // Stretches are further apart than the dip and the rise take together, so
  // each one's ramps stay clear of the next.
  const keys: LevelKey[] = []
  for (const [a, b] of spans) {
    const down = Math.max(0, a - DUCK_ATTACK_SEC)
    const up = Math.min(durationSec, b + DUCK_RELEASE_SEC)
    keys.push({ t: down, db: 0 }, { t: a, db: -duckDb }, { t: b, db: -duckDb }, { t: up, db: 0 })
  }
  return keys
}

/**
 * The bed's lifts as level keys: `openDb` up from the start until `openEnd`, dropping over OPEN_DROP_SEC as the
 * video proper starts, and `endDb` up from `endStart`, rising over END_RISE_SEC. A lift with no place (null) or no
 * height is left out, and an ending too close to the opening is dropped.
 */
export function liftKeys(
  openEnd: number | null,
  openDb: number,
  endStart: number | null,
  endDb: number,
  durationSec: number
): LevelKey[] {
  const keys: LevelKey[] = []
  const open = openEnd !== null && openDb > 0 && openEnd > 0
  if (open) {
    // The drop is centred a little after the opening's last word, so the hook plays whole at its height.
    const from = Math.max(0, openEnd - OPEN_DROP_SEC * 0.4)
    keys.push({ t: 0, db: openDb }, { t: from, db: openDb }, { t: Math.min(durationSec, from + OPEN_DROP_SEC), db: 0 })
  }
  const afterOpen = open ? (openEnd as number) + LIFTS_APART_SEC : 0
  if (endStart !== null && endDb > 0 && endStart < durationSec && endStart >= afterOpen) {
    const from = Math.max(endStart - END_RISE_SEC / 2, keys.length ? keys[keys.length - 1].t : 0)
    if (keys.length === 0) keys.push({ t: 0, db: 0 })
    const up = Math.min(durationSec, from + END_RISE_SEC)
    keys.push({ t: from, db: 0 }, { t: up, db: endDb }, { t: durationSec, db: endDb })
  }
  return keys
}

/**
 * Two level curves played together: at every key of either, the sum of both. Where either steps (two keys at one
 * moment, as a dead stop does), the sum steps there too: the level up to it, then the level from it.
 */
export function sumKeys(a: LevelKey[], b: LevelKey[]): LevelKey[] {
  if (a.length === 0) return b
  if (b.length === 0) return a
  const times = [...new Set([...a, ...b].map((k) => k.t))].sort((x, y) => x - y)
  const out: LevelKey[] = []
  for (const t of times) {
    const before = levelAt(a, t) + levelAt(b, t)
    const after = levelAfter(a, t) + levelAfter(b, t)
    out.push({ t, db: before })
    if (Math.abs(after - before) > 1e-9) out.push({ t, db: after })
  }
  return out
}

/** The level just after a moment: where keys share that moment, the last of them. */
function levelAfter(keys: LevelKey[], t: number): number {
  let last = -1
  for (let i = 0; i < keys.length && keys[i].t <= t; i++) last = i
  if (last >= 0 && keys[last].t === t) return keys[last].db
  return levelAt(keys, t)
}

/** The bed's level at a moment, in dB relative to where it sits. */
export function levelAt(keys: LevelKey[], t: number): number {
  if (keys.length === 0 || t <= keys[0].t) return keys[0]?.db ?? 0
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i].t) {
      const a = keys[i - 1]
      const b = keys[i]
      return a.db + ((b.db - a.db) * (t - a.t)) / Math.max(1e-9, b.t - a.t)
    }
  }
  return keys[keys.length - 1].db
}

/**
 * The music's beats on the video's clock: the track's own beats from where
 * the bed starts, carried on through every loop, up to `durationSec`.
 */
export function beatsOnClock(music: Music, durationSec: number): number[] {
  const beats = music.beats ?? []
  if (beats.length === 0) return []
  const length = music.durationSec ?? beats[beats.length - 1] + 0.5
  const out: number[] = []
  for (let loop = 0; loop < 1000; loop++) {
    const shift = loop * length - music.inSec
    for (const b of beats) {
      const t = b + shift
      if (t < 0) continue
      if (t > durationSec) return out
      out.push(t)
    }
    if (length <= 0) break
  }
  return out
}
