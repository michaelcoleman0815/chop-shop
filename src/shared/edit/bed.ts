import {
  END_LIFT_MAX_SEC,
  END_LIFT_MIN_SEC,
  OPEN_LIFT_MAX_SEC,
  OPEN_LIFT_MIN_SEC,
  STEP_SEC,
  STOP_CUT_SEC,
  STOP_DB,
  STOP_FOLLOW_SEC,
  STOP_HOLD_SEC,
  STOP_LEAD_SEC,
  STOP_MAX_SEC,
  duckingKeys,
  liftKeys,
  sumKeys,
  type BedTrack,
  type LevelKey,
  type Music
} from './audio'
import type { Resolved } from './resolve'
import type { Cut } from './schema'

/**
 * Where a bed's opening lift ends and its ending lift starts in a cut, on the video's clock. The opening is the
 * cold open when there is one; or else whole beats from the start until at least OPEN_LIFT_MIN_SEC, cut short at
 * the last word to end inside OPEN_LIFT_MAX_SEC. The ending is whole beats back from the end until at least a tenth
 * of the video (END_LIFT_MIN_SEC at most), cut short at the first word to start inside the last END_LIFT_MAX_SEC,
 * so the rise comes in on a word.
 */
export function bedStretches(
  resolved: Pick<Resolved, 'beats' | 'words' | 'durationSec'>,
  cut?: Pick<Cut, 'beats'>
): { openEnd: number | null; endStart: number | null } {
  const beats = [...resolved.beats].sort((a, b) => a.outStart - b.outStart)
  if (beats.length === 0) return { openEnd: null, endStart: null }
  const total = resolved.durationSec
  const lastOpen = [...(cut?.beats ?? [])].reverse().find((b) => b.coldOpen)
  const coldOpen = lastOpen ? beats.find((b) => b.id === lastOpen.id) : undefined
  let openEnd: number | null = (coldOpen ?? beats.find((b) => b.outEnd >= OPEN_LIFT_MIN_SEC) ?? beats[beats.length - 1])
    .outEnd
  if (!coldOpen && openEnd > OPEN_LIFT_MAX_SEC) {
    const ends = resolved.words.map((w) => w.outEnd).filter((t) => t <= OPEN_LIFT_MAX_SEC)
    openEnd = ends.length ? Math.max(...ends) : null
  }
  const least = Math.min(END_LIFT_MIN_SEC, total / 10)
  let endStart: number | null = ([...beats].reverse().find((b) => total - b.outStart >= least) ?? beats[0]).outStart
  if (endStart < total - END_LIFT_MAX_SEC) {
    const starts = resolved.words.map((w) => w.outStart).filter((t) => t >= total - END_LIFT_MAX_SEC)
    endStart = starts.length ? Math.min(...starts) : null
  }
  return { openEnd, endStart }
}

/** The bed's whole level curve in a cut: its dips under the words, its lifts, its sections' steps and its stops. */
export function bedKeys(
  music: Pick<Music, 'duckDb' | 'openDb' | 'endDb' | 'sections' | 'stops'>,
  resolved: Pick<Resolved, 'beats' | 'words' | 'durationSec'>,
  cut?: Pick<Cut, 'beats'>
): LevelKey[] {
  const total = resolved.durationSec
  const curves = [duckingKeys(resolved.words, music.duckDb, total)]
  const openDb = music.openDb ?? 0
  const endDb = music.endDb ?? 0
  if (openDb > 0 || endDb > 0) {
    const { openEnd, endStart } = bedStretches(resolved, cut)
    curves.push(liftKeys(openEnd, openDb, endStart, endDb, total))
  }
  curves.push(stepKeys(bedSections(music, resolved), total), stopKeys(stopSpans(music, resolved), total))
  return curves.reduce((sum, c) => sumKeys(sum, c), [] as LevelKey[])
}

/** A section where it plays: from `startSec` on the video's clock, its step, and the track it changes to. */
export interface PlacedSection {
  beat: string
  startSec: number
  db: number
  track?: BedTrack
}

/** The bed's sections in the order they play; a section on a beat that does not play is left out. */
export function bedSections(music: Pick<Music, 'sections'>, resolved: Pick<Resolved, 'beats'>): PlacedSection[] {
  const at = new Map(resolved.beats.map((b) => [b.id, b.outStart]))
  const out: PlacedSection[] = []
  for (const s of music.sections ?? []) {
    const startSec = at.get(s.beat)
    if (startSec === undefined) continue
    out.push({ beat: s.beat, startSec, db: s.db ?? 0, ...(s.track ? { track: s.track } : {}) })
  }
  return out.sort((a, b) => a.startSec - b.startSec)
}

/** The sections' steps as level keys: each from its start, over STEP_SEC centred on it, until the next. */
export function stepKeys(sections: PlacedSection[], durationSec: number): LevelKey[] {
  if (!sections.some((s) => s.db !== 0)) return []
  const keys: LevelKey[] = [{ t: 0, db: 0 }]
  let level = 0
  for (const s of sections) {
    if (s.db === level) continue
    if (s.startSec <= STEP_SEC / 2 && keys.length === 1) {
      keys[0] = { t: 0, db: s.db }
    } else {
      const from = Math.max(keys[keys.length - 1].t, s.startSec - STEP_SEC / 2)
      const to = Math.min(durationSec, Math.max(from, s.startSec + STEP_SEC / 2))
      keys.push({ t: from, db: level }, { t: to, db: s.db })
    }
    level = s.db
  }
  return keys
}

/** A stop where it plays: the music silent from `startSec` to `endSec`, back on `back`, the next line's first word. */
export interface StopSpan {
  startSec: number
  endSec: number
  back: string | null
}

/**
 * Where the bed's stops fall: from a little before the line's first word to the start of the next line, or held
 * STOP_HOLD_SEC past its last word when nothing follows within a pause; never more than STOP_MAX_SEC, coming back on
 * a word when it is cut short. A stop whose words do not play is left out; stops that overlap are one.
 */
export function stopSpans(music: Pick<Music, 'stops'>, resolved: Pick<Resolved, 'words' | 'durationSec'>): StopSpan[] {
  if (!music.stops?.length) return []
  const words = [...resolved.words].sort((a, b) => a.outStart - b.outStart)
  const index = new Map(words.map((w, i) => [w.id, i]))
  const spans: StopSpan[] = []
  for (const stop of music.stops) {
    const i = index.get(stop.from)
    const j = index.get(stop.to)
    if (i === undefined || j === undefined) continue
    const first = words[Math.min(i, j)]
    const last = words[Math.max(i, j)]
    const next = words[Math.max(i, j) + 1]
    const startSec = Math.max(0, first.outStart - STOP_LEAD_SEC)
    const follows = next && next.outStart - last.outEnd <= STOP_FOLLOW_SEC
    let endSec = follows ? next.outStart : Math.min(resolved.durationSec, last.outEnd + STOP_HOLD_SEC)
    let back = follows ? next.id : null
    if (endSec - startSec > STOP_MAX_SEC) {
      // Cut short, it comes back as a word starts.
      const on = words.filter((w) => w.outStart > startSec + 0.5 && w.outStart <= startSec + STOP_MAX_SEC).pop()
      endSec = on ? on.outStart : startSec + STOP_MAX_SEC
      back = on ? on.id : null
    }
    if (endSec > startSec) spans.push({ startSec, endSec, back })
  }
  spans.sort((a, b) => a.startSec - b.startSec)
  const merged: StopSpan[] = []
  for (const s of spans) {
    const prev = merged[merged.length - 1]
    if (prev && s.startSec <= prev.endSec + STOP_CUT_SEC * 2) {
      if (s.endSec > prev.endSec) merged[merged.length - 1] = { ...prev, endSec: s.endSec, back: s.back }
    } else merged.push(s)
  }
  return merged
}

/** The stops as level keys: down to STOP_DB over STOP_CUT_SEC into each, and back as fast at its end. */
export function stopKeys(spans: StopSpan[], durationSec: number): LevelKey[] {
  if (spans.length === 0) return []
  const keys: LevelKey[] = [{ t: 0, db: 0 }]
  for (const s of spans) {
    const prev = keys[keys.length - 1].t
    if (s.startSec <= prev) {
      // A stop from the very start: silent from the first moment.
      keys[keys.length - 1] = { t: prev, db: STOP_DB }
    } else {
      const from = Math.max(prev, s.startSec - STOP_CUT_SEC)
      keys.push({ t: from, db: 0 }, { t: s.startSec, db: STOP_DB })
    }
    const end = Math.min(durationSec, s.endSec)
    keys.push({ t: Math.max(end, keys[keys.length - 1].t), db: STOP_DB })
    if (end < durationSec) keys.push({ t: Math.min(durationSec, end + STOP_CUT_SEC), db: 0 })
  }
  return keys
}

/** A stretch of the bed with one track: on the video's clock, the track coming in at its `inSec` at `startSec`. */
export interface BedPart {
  track: BedTrack
  startSec: number
  endSec: number
}

/**
 * The bed's tracks in turn: its own from the start, then each section's track from that section on. A change at
 * the very start plays from the start in place of the bed's own track.
 */
export function bedParts(
  music: Pick<Music, 'path' | 'inSec' | 'durationSec' | 'lufs' | 'bpm' | 'beats' | 'sections'>,
  resolved: Pick<Resolved, 'beats' | 'durationSec'>
): BedPart[] {
  const total = resolved.durationSec
  const own: BedTrack = {
    path: music.path,
    inSec: music.inSec,
    ...(music.durationSec !== undefined ? { durationSec: music.durationSec } : {}),
    ...(music.lufs !== undefined ? { lufs: music.lufs } : {}),
    ...(music.bpm !== undefined ? { bpm: music.bpm } : {}),
    ...(music.beats !== undefined ? { beats: music.beats } : {})
  }
  const parts: BedPart[] = [{ track: own, startSec: 0, endSec: total }]
  for (const s of bedSections(music, resolved)) {
    if (!s.track || s.startSec >= total) continue
    const last = parts[parts.length - 1]
    if (s.startSec <= last.startSec + 0.01) parts[parts.length - 1] = { ...last, track: s.track }
    else {
      parts[parts.length - 1] = { ...last, endSec: s.startSec }
      parts.push({ track: s.track, startSec: s.startSec, endSec: total })
    }
  }
  return parts
}

/** Where in its track a part is at a moment of the video, looping as the export loops it. */
export function partTrackSec(part: BedPart, t: number, lengthSec: number = part.track.durationSec ?? Infinity): number {
  const at = part.track.inSec + Math.max(0, t - part.startSec)
  return Number.isFinite(lengthSec) && lengthSec > 0 ? at % lengthSec : at
}
