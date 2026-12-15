import { type BedSection, type BedTrack } from '../edit/audio'
import { bedSections, stopSpans } from '../edit/bed'
import { applyOps } from '../edit/ops'
import { resolveCut, type Resolved } from '../edit/resolve'
import type { Cut, EditDoc, Op } from '../edit/schema'
import { ideaStarts } from './plan'

/**
 * The music's stops and section changes: /music stop, /music change and /music louder or quieter over a picked
 * stretch, and the stop /all puts under a video's verdict, as the owner cuts the music before a payoff
 * (docs/research/sound-design.md).
 */

/** What reading a track found (main/music): its length, how loud it is, its beats, and where it plays at its full level. */
export interface TrackRead {
  durationSec: number
  lufs: number | null
  bpm: number | null
  beats: number[]
  bodySec: number | null
}

/** A read track as a music bed. */
export function trackOp(path: string, read: TrackRead): Op {
  return {
    op: 'music',
    set: {
      path,
      durationSec: read.durationSec,
      ...(read.lufs !== null ? { lufs: read.lufs } : {}),
      ...(read.bpm !== null ? { bpm: read.bpm } : {}),
      beats: read.beats
    }
  }
}

/**
 * A bed that has to land at once (the steady bed of presets/finish) starts where its track plays at full level, past
 * an intro that swells in, so the hook lands on the music.
 */
export function landing(op: Op, bodySec: number | null, steady: boolean): Op {
  if (!steady || bodySec === null || op.op !== 'music' || !op.set) return op
  return { ...op, set: { ...op.set, inSec: bodySec } }
}

/** A line as it plays: its first and last word, and where it starts and ends. */
export interface Line {
  from: string
  to: string
  startSec: number
  endSec: number
}

/** A stopped line runs at most this long: a longer sentence is stopped for its start, the music back on a word. */
export const STOP_LINE_SEC = 5.5
/** A gap this long ends a line even without a full stop. */
const LINE_GAP_SEC = 1
/** /music louder or quieter over a stretch steps it this much. */
export const SECTION_STEP_DB = 6
/** /all stops the music under the verdict only in a video this long, in a last section this long, this far in. */
const VERDICT_MIN_VIDEO_SEC = 60
const VERDICT_MIN_SECTION_SEC = 10
const VERDICT_MIN_START_SEC = 30

const ENDS = /[.!?]["')\]]*$/

type PlayingWord = Resolved['words'][number] & { text: string }

/** The words as they play, with their text. */
function playingWords(doc: Pick<EditDoc, 'words'>, resolved: Resolved): PlayingWord[] {
  const text = new Map(doc.words.map((w) => [w.id, w.text]))
  return [...resolved.words].sort((a, b) => a.outStart - b.outStart).map((w) => ({ ...w, text: text.get(w.id) ?? '' }))
}

/** The sentence the i-th playing word is in, cut short to STOP_LINE_SEC at a word. */
function sentenceAt(words: PlayingWord[], i: number): Line {
  let a = i
  while (a > 0 && !ENDS.test(words[a - 1].text) && words[a].outStart - words[a - 1].outEnd < LINE_GAP_SEC) a--
  let z = i
  const runsOn = (k: number): boolean => !ENDS.test(words[k].text) && words[k + 1].outStart - words[k].outEnd < LINE_GAP_SEC
  while (z < words.length - 1 && runsOn(z)) z++
  while (z > a && words[z].outEnd - words[a].outStart > STOP_LINE_SEC) z--
  return { from: words[a].id, to: words[z].id, startSec: words[a].outStart, endSec: words[z].outEnd }
}

/**
 * The line to stop the music under: the picked stretch's words when they make a line short enough, or else the
 * sentence it starts with; with nothing picked, the sentence at the playhead. Null when no words play there.
 */
export function stopLine(
  doc: Pick<EditDoc, 'words' | 'sources'>,
  cut: Cut,
  where: { picked?: string[] | null; at?: number | null }
): Line | null {
  const resolved = resolveCut(cut, doc.words, doc.sources)
  const words = playingWords(doc, resolved)
  if (words.length === 0) return null
  if (where.picked?.length) {
    const picked = new Set(where.picked)
    const inside = words.map((w, i) => (picked.has(w.beat) ? i : -1)).filter((i) => i >= 0)
    if (inside.length === 0) return null
    const [a, z] = [inside[0], inside[inside.length - 1]]
    if (words[z].outEnd - words[a].outStart <= STOP_LINE_SEC)
      return { from: words[a].id, to: words[z].id, startSec: words[a].outStart, endSec: words[z].outEnd }
    return sentenceAt(words, a)
  }
  if (where.at === null || where.at === undefined) return null
  const at = where.at
  const i = words.findIndex((w) => w.outEnd > at)
  return sentenceAt(words, i >= 0 ? i : words.length - 1)
}

/**
 * The ops that stop the music under a line, and, with `riser`, a riser that lands as it comes back: on the next
 * line's first word, when one follows.
 */
export function stopOps(
  doc: Pick<EditDoc, 'words' | 'sources' | 'assets'>,
  cut: Cut,
  line: Line,
  riser: boolean
): Op[] {
  const ops: Op[] = [{ op: 'music-stop', from: line.from, to: line.to }]
  if (!riser) return ops
  const trial = applyOps(cut, ops, { words: doc.words, sources: doc.sources, assets: doc.assets })
  if (!trial.cut.music) return ops
  const resolved = resolveCut(trial.cut, doc.words, doc.sources)
  const spans = stopSpans(trial.cut.music, resolved)
  const span = spans.find((s) => s.startSec <= line.startSec + 0.01 && s.endSec > line.startSec)
  const back = span?.back ? resolved.words.find((w) => w.id === span.back) : undefined
  if (!back) return ops
  return [...ops, { op: 'sfx', beats: [back.beat], add: { kind: 'riser', word: back.id } }]
}

/**
 * The verdict: the first line of a video's last section, where the owner cuts the music dead before the payoff.
 * Only in a video of a minute or more, in a last section of 10 s or more that starts 30 s in or later.
 */
export function verdictLine(doc: EditDoc, cut: Cut): Line | null {
  const resolved = resolveCut(cut, doc.words, doc.sources)
  const total = resolved.durationSec
  if (total < VERDICT_MIN_VIDEO_SEC) return null
  const at = new Map(resolved.beats.map((b) => [b.id, b.outStart]))
  const starts = ideaStarts(doc, cut)
    .map((id) => at.get(id))
    .filter((t): t is number => t !== undefined && t >= VERDICT_MIN_START_SEC && total - t >= VERDICT_MIN_SECTION_SEC)
  if (starts.length === 0) return null
  const from = Math.max(...starts)
  const words = playingWords(doc, resolved)
  const i = words.findIndex((w) => w.outStart >= from - 0.01)
  if (i < 0) return null
  const line = sentenceAt(words, i)
  return line.endSec - line.startSec >= 0.5 ? line : null
}

/** The step the bed sits at as a beat starts: its last section's at or before it. */
function stepAt(cut: Cut, resolved: Resolved, t: number): number {
  if (!cut.music) return 0
  return [...bedSections(cut.music, resolved)].reverse().find((s) => s.startSec <= t + 0.01)?.db ?? 0
}

/**
 * /music change: the bed changes to `track` from `beat` on, keeping that beat's step. From the first beat, it is the
 * bed's own track that changes, so the music op swaps it.
 */
export function changeOps(doc: Pick<EditDoc, 'words' | 'sources'>, cut: Cut, beat: string, track: BedTrack): Op[] {
  const resolved = resolveCut(cut, doc.words, doc.sources)
  const first = [...resolved.beats].sort((a, b) => a.outStart - b.outStart)[0]
  if (!cut.music || first?.id === beat) return [{ op: 'music', set: { ...track } }]
  const was = cut.music.sections?.find((s) => s.beat === beat)
  return [{ op: 'music-section', beat, track, ...(was?.db ? { db: was.db } : {}) }]
}

/**
 * /music louder or quieter over a picked stretch: the bed steps by `db` from the stretch's first beat and back to
 * where it was on the beat after it; a step already inside the stretch moves with it.
 */
export function stepOps(doc: Pick<EditDoc, 'words' | 'sources'>, cut: Cut, picked: string[], db: number): Op[] {
  const music = cut.music
  if (!music) return []
  const resolved = resolveCut(cut, doc.words, doc.sources)
  const order = [...resolved.beats].sort((a, b) => a.outStart - b.outStart)
  const set = new Set(picked)
  const inside = order.filter((b) => set.has(b.id))
  if (inside.length === 0) return []
  const head = inside[0]
  const tail = inside[inside.length - 1]
  const after = order[order.indexOf(tail) + 1]
  const clamp = (x: number): number => Math.max(-20, Math.min(20, x))
  const ops: Op[] = []
  const sectionAt = (id: string): BedSection | undefined => music.sections?.find((s) => s.beat === id)
  const put = (id: string, step: number): void => {
    const was = sectionAt(id)
    const track = was?.track ? { track: was.track } : {}
    ops.push({ op: 'music-section', beat: id, ...(step !== 0 ? { db: step } : {}), ...track })
  }
  // Every level is read from the cut as it was, so the stretch steps and then goes back to where it was after it.
  put(head.id, clamp(stepAt(cut, resolved, head.outStart) + db))
  for (const b of inside.slice(1)) {
    const was = sectionAt(b.id)
    if (was) put(b.id, clamp((was.db ?? 0) + db))
  }
  if (after && !sectionAt(after.id)) put(after.id, stepAt(cut, resolved, after.outStart))
  return ops
}
