import type { SuggestedClip, TranscriptWord } from '../shared/types'

export interface RawClip {
  startSec: number
  endSec: number
  title: string
  hook: string
  reason: string
  score: number
  /** Stretches inside it to leave out. */
  skips?: { startSec: number; endSec: number }[]
}

/**
 * Renders the transcript as timestamped lines.
 *
 * Word-level timing is what the captions need but it is noise to a reader, and
 * it triples the token count. Lines break on sentence ends and on pauses, which
 * is also where a clip can legitimately start or stop.
 */
export function transcriptLines(words: TranscriptWord[]): string {
  const lines: string[] = []
  let current: TranscriptWord[] = []

  const flush = (): void => {
    if (current.length === 0) return
    lines.push(`[${current[0].startSec.toFixed(1)}] ${current.map((w) => w.text).join(' ')}`)
    current = []
  }

  for (let i = 0; i < words.length; i++) {
    current.push(words[i])
    const endsSentence = /[.!?]$/.test(words[i].text)
    const gap = words[i + 1] ? words[i + 1].startSec - words[i].endSec : 0
    if (endsSentence || gap > 0.8 || current.length >= 30) flush()
  }
  flush()

  return lines.join('\n')
}

/**
 * Trusts the model's judgement about which moments matter, and nothing about
 * its arithmetic. Times get clamped to the video, snapped to word boundaries so
 * a clip never opens mid-word, and dropped if they are too short to use.
 */
/** Fewest seconds worth leaving out of the middle of a clip: shorter, the join shows more than the words cost. */
const LEAST_SKIP = 2
/** As many as a story bears before it plays in pieces. */
const MOST_SKIPS = 6

/**
 * The stretches to leave out of a clip, onto the words they hold: from the first word starting inside to the last
 * one ending inside, never the clip's own first or last word, in order, and none that overlap.
 */
function skipsIn(skips: { startSec: number; endSec: number }[], words: TranscriptWord[], from: number, to: number): { startSec: number; endSec: number }[] {
  const inside = words.filter((w) => w.startSec >= from - 0.05 && w.endSec <= to + 0.05)
  const out: { startSec: number; endSec: number }[] = []
  for (const s of [...skips].sort((a, b) => a.startSec - b.startSec)) {
    const held = inside.slice(1, -1).filter((w) => w.startSec >= s.startSec - 0.35 && w.endSec <= s.endSec + 0.35 && (w.startSec + w.endSec) / 2 > s.startSec && (w.startSec + w.endSec) / 2 < s.endSec)
    if (held.length === 0) continue
    const [a, b] = [held[0].startSec, held[held.length - 1].endSec]
    if (b - a < LEAST_SKIP || a < (out[out.length - 1]?.endSec ?? 0)) continue
    out.push({ startSec: a, endSec: b })
  }
  return out.slice(0, MOST_SKIPS)
}

/** A breath before the first word, not a pause: two frames at 30fps. */
const LEAD_IN = 0.07
/** Long enough for the last word to land, short enough not to drift. */
const LEAD_OUT = 0.45

export function normaliseClips(
  clips: RawClip[],
  words: TranscriptWord[],
  durationSec: number
): SuggestedClip[] {
  const snap = (t: number, pick: (w: TranscriptWord) => number): number => {
    let best: number | null = null
    for (const w of words) {
      const v = pick(w)
      if (Math.abs(v - t) < 1.2 && (best === null || Math.abs(v - t) < Math.abs(best - t))) {
        best = v
      }
    }
    return best ?? t
  }

  return clips
    .map((c) => {
      const rawStart = Math.min(c.startSec, c.endSec)
      const rawEnd = Math.max(c.startSec, c.endSec)
      const snapped = Math.max(0, Math.min(durationSec, snap(rawStart, (w) => w.startSec)))
      const end = Math.max(0, Math.min(durationSec, snap(rawEnd, (w) => w.endSec)))

      // Never open on silence. A clip that starts a second before anyone
      // speaks is a second of nothing at the exact moment a viewer decides
      // whether to stay, so the start is pulled onto the first word inside the
      // range however far away it is. The snap above only reaches 1.2s, which
      // leaves any longer gap sitting there.
      const first = words.find((w) => w.startSec >= snapped - 0.35 && w.startSec < end)
      const start = first ? Math.max(0, first.startSec - LEAD_IN) : snapped

      // Trailing silence costs less but still runs the clip past its ending.
      // A short beat after the last word is kept deliberately; a long one is
      // dead weight.
      const last = [...words].reverse().find((w) => w.endSec <= end + 0.05 && w.endSec > start)
      const trimmedEnd = last && end - last.endSec > 1.2 ? last.endSec + LEAD_OUT : end

      const skips = skipsIn(c.skips ?? [], words, start, trimmedEnd)
      return {
        ...(skips.length > 0 ? { skips } : {}),
        startSec: start,
        // A little lead-out stops the last word being clipped by the encoder.
        endSec: Math.min(durationSec, trimmedEnd + 0.15),
        title: c.title.trim(),
        hook: c.hook.trim(),
        reason: c.reason.trim(),
        score: Math.max(0, Math.min(100, Math.round(c.score)))
      }
    })
    .filter((c) => c.endSec - c.startSec >= 5)
    .sort((a, b) => b.score - a.score)
}
