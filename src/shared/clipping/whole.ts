import { levels, type Envelope } from '../audio/snap'
import { ENDS, type TimedWord } from './sentences'

/**
 * A whole service cut down to its sermon: where the message starts and ends, and what in the middle has nothing to do
 * with it (a word to the sound desk, a lost page, a hunt for a microphone). Claude reads the words as numbered lines
 * and answers with line numbers (main/whole-sermon), so nothing depends on it getting a time right; what is here turns
 * those numbers into stretches of the recording that start and stop in the quiet between words.
 */

/** A line of the recording's words, short enough that leaving one out never takes much with it. */
export interface WholeLine {
  n: number
  /** Its first and last word, in the recording's words. */
  from: number
  to: number
  startSec: number
  endSec: number
  text: string
}

export interface WholePick {
  title: string
  /** The message's first and last line, by number. */
  first: number
  last: number
  leaveOut: { from: number; to: number; what: string }[]
}

export interface Stretch {
  startSec: number
  endSec: number
}

export interface WholeCut {
  title: string
  stretches: Stretch[]
  /** What was left out of the middle, for whoever wants to know. */
  left: (Stretch & { what: string })[]
  durationSec: number
}

/** A pause this long ends a line, a shorter one ends a line already long, and so does this many words. */
const LINE_BREAK_SEC = 0.6
const BREATH_SEC = 0.3
const LONG_WORDS = 9
const LINE_WORDS = 18
/**
 * An hour in, Whisper often stops writing full stops and starts each thought with a capital instead ("the best He's
 * just What is the scripture"). After this many words with no stop, a capital starts a line; "I" says nothing.
 */
const NO_STOPS_WORDS = 4
const CAPITAL = /^[“"']?[A-Z]/
const SAYS_I = /^I(['’]|$)/

export function wholeLines(words: TimedWord[]): WholeLine[] {
  const out: WholeLine[] = []
  let from = 0
  for (let k = 0; k < words.length; k++) {
    const next = words[k + 1]
    const n = k - from + 1
    const ends = (): boolean => {
      if (!next || n >= LINE_WORDS || ENDS.test(words[k].text.trim())) return true
      const pause = next.startSec - words[k].endSec
      if (pause >= LINE_BREAK_SEC || (n >= LONG_WORDS && pause >= BREATH_SEC)) return true
      const begins = next.text.trim()
      return n >= NO_STOPS_WORDS && CAPITAL.test(begins) && !SAYS_I.test(begins) && !words.slice(from, k + 1).some((w) => /[,;:]$/.test(w.text.trim()))
    }
    if (!ends()) continue
    out.push({
      n: out.length + 1, from, to: k, startSec: words[from].startSec, endSec: words[k].endSec,
      text: words.slice(from, k + 1).map((w) => w.text.trim()).join(' ')
    })
    from = k + 1
  }
  return out
}

/** The lines as Claude reads them: a number, when it is said, and the words. */
export const linesToRead = (lines: WholeLine[]): string =>
  lines.map((l) => `${l.n} [${Math.floor(l.startSec / 60)}:${String(Math.floor(l.startSec % 60)).padStart(2, '0')}] ${l.text}`).join('\n')

/** Room kept before the first word after a cut and after the last word before one, where the recording has it. */
const LEAD_SEC = 0.22
const TRAIL_SEC = 0.3
/** At the very start and end: a breath in, and a moment for the last word to land. */
const OPEN_SEC = 0.5
const CLOSE_SEC = 1.6
/** Quiet this long, with nobody saying or doing anything in it, is dead air; this much of it stays. */
const DEAD_AIR_SEC = 3
const KEPT_AIR_SEC = 1
/** A scrap this short between two cuts goes with them. */
const SCRAP_SEC = 2
/** How much of a pause may be louder than the room and still be nothing: a cough, a page. */
const NOTHING_SHARE = 0.08
/** Less than this is not a message. */
export const LEAST_SERMON_SEC = 60

/**
 * The stretches to keep, in order. `env` is the recording's loudness, to tell a silence from the room answering; a
 * silence is only taken for dead air when it was heard to be one.
 */
export function wholeCut(pick: WholePick, lines: WholeLine[], words: TimedWord[], durationSec: number, env: Envelope | null): WholeCut {
  const none: WholeCut = { title: pick.title, stretches: [], left: [], durationSec: 0 }
  const line = (n: number): WholeLine | undefined => lines[Math.round(n) - 1]
  const first = line(pick.first)
  const last = line(pick.last)
  if (!first || !last || last.n < first.n) return none

  // Words to leave out, each with the reason of the first cut that takes it.
  const what = new Map<number, string>()
  for (const cut of pick.leaveOut) {
    const a = line(Math.max(first.n, Math.min(cut.from, cut.to)))
    const b = line(Math.min(last.n, Math.max(cut.from, cut.to)))
    if (!a || !b || b.n < a.n) continue
    for (let k = a.from; k <= b.to; k++) if (!what.has(k)) what.set(k, cut.what)
  }

  // Runs of words that stay.
  let runs: { from: number; to: number }[] = []
  for (let k = first.from; k <= last.to; k++) {
    if (what.has(k)) continue
    const run = runs[runs.length - 1]
    if (run && run.to === k - 1) run.to = k
    else runs.push({ from: k, to: k })
  }
  if (runs.length > 2) runs = runs.filter((r, i) => i === 0 || i === runs.length - 1 || words[r.to].endSec - words[r.from].startSec >= SCRAP_SEC)

  const threshold = env ? levels(env).threshold : 0
  const isNothing = (a: number, b: number): boolean => {
    if (!env) return false
    const from = Math.max(0, Math.round((a + 0.25) / env.hopSec))
    const to = Math.min(env.db.length, Math.round((b - 0.15) / env.hopSec))
    let loud = 0
    for (let i = from; i < to; i++) if (env.db[i] >= threshold) loud++
    return to > from && loud / (to - from) <= NOTHING_SHARE
  }

  const stretches: Stretch[] = []
  runs.forEach((r, i) => {
    // Never into a word on the other side of the cut: half the gap where there is less room than wanted.
    const before = r.from > 0 ? words[r.from - 1].endSec : 0
    const after = r.to + 1 < words.length ? words[r.to + 1].startSec : durationSec
    const lead = Math.min(i === 0 ? OPEN_SEC : LEAD_SEC, Math.max(0, (words[r.from].startSec - before) * (i === 0 ? 0.9 : 0.5)))
    const trail = Math.min(i === runs.length - 1 ? CLOSE_SEC : TRAIL_SEC, Math.max(0, (after - words[r.to].endSec) * (i === runs.length - 1 ? 0.9 : 0.5)))
    let start = words[r.from].startSec - lead
    for (let k = r.from; k < r.to; k++) {
      const a = words[k].endSec
      const b = words[k + 1].startSec
      if (b - a < DEAD_AIR_SEC || !isNothing(a, b)) continue
      stretches.push({ startSec: start, endSec: a + KEPT_AIR_SEC * 0.6 })
      start = b - KEPT_AIR_SEC * 0.4
    }
    stretches.push({ startSec: start, endSec: words[r.to].endSec + trail })
  })

  const kept = stretches.filter((s) => s.endSec - s.startSec > 0.2)
  const left: WholeCut['left'] = []
  for (const [k, why] of [...what.entries()].sort((a, b) => a[0] - b[0])) {
    const cut = left[left.length - 1]
    if (cut && what.get(k - 1) === why) cut.endSec = words[k].endSec
    else left.push({ startSec: words[k].startSec, endSec: words[k].endSec, what: why })
  }
  return { title: pick.title, stretches: kept, left, durationSec: kept.reduce((n, s) => n + s.endSec - s.startSec, 0) }
}

/** On the picture's frames, so that each piece of picture and its sound are exactly as long as each other. */
export function onFrames(stretches: Stretch[], fps: number): { startSec: number; endSec: number; frames: number }[] {
  return stretches
    .map((s) => {
      const from = Math.round(s.startSec * fps)
      const frames = Math.max(1, Math.round(s.endSec * fps) - from)
      return { startSec: from / fps, endSec: (from + frames) / fps, frames }
    })
}
