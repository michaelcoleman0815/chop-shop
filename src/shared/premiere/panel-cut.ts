import {
  applyOps,
  beatWords,
  currentCut,
  DEFAULT_PAD_IN,
  DEFAULT_PAD_OUT,
  indexWords,
  resolveCut,
  type Cut,
  type EditDoc,
  type Op,
  type Word
} from '../edit'
import { clockOf, type PanelLine } from './panel'
import type { XmemlSequence } from './xmeml'

/**
 * The edit's side of the panel in Premiere (shared/premiere/panel): a whole
 * sequence made ready to cut, the script as the panel shows it with what each
 * version cut, lines turned either way by hand, and what is said of a cut.
 */


/**
 * A stretch with no talking: whether a track shows something there that it
 * shows on neither side of it, as a title or other footage between two lines
 * does. A pause shows what the talking around it shows.
 */
function showsSomething(seq: XmemlSequence, fromSec: number, toSec: number): boolean {
  const frame = 1 / seq.fps
  return seq.video.some((t) => {
    if (!t.enabled) return false
    const at = (sec: number): string => {
      const f = sec * seq.fps
      const c = t.clips.find((x) => x.enabled && f >= x.shownStart && f < x.shownEnd)
      return c ? (c.file?.path ?? c.file?.id ?? c.id ?? c.name) : ''
    }
    const around = new Set(['', at(Math.max(0, fromSec - 2 * frame)), at(toSec + 2 * frame)])
    // Every clip that has a moment inside it, however short.
    return t.clips.some((c) => {
      const mid = (Math.max(c.shownStart / seq.fps, fromSec) + Math.min(c.shownEnd / seq.fps, toSec)) / 2
      const shown = Math.min(c.shownEnd / seq.fps, toSec) - Math.max(c.shownStart / seq.fps, fromSec)
      return c.enabled && shown > 2 * frame && !around.has(at(mid))
    })
  })
}

/**
 * An edit of a whole sequence, made ready to be cut: what covers every second
 * of it (round-trip.ts) is let go, so the pauses between phrases are the
 * cut's to take. A pause where Premiere shows something else, a title or
 * other footage between two lines, stays whole.
 */
export function readyToCut(doc: EditDoc, seq: XmemlSequence): Op[] {
  const cut = currentCut(doc)
  const index = indexWords(doc.words)
  const spoken = cut.beats.flatMap((b, i) => {
    if (b.from === null || b.to === null) return []
    const [first, last] = [doc.words[index.pos.get(b.from) ?? 0], doc.words[index.pos.get(b.to) ?? 0]]
    return [{ i, beat: b, start: first.startSec, end: last.endSec }]
  })
  if (spoken.length === 0) return []
  const total = doc.sources[0].durationSec
  /** The quiet before each phrase, and after the last: whether it stays. */
  const stays = [...spoken, null].map((s, k) => showsSomething(seq, spoken[k - 1]?.end ?? 0, s?.start ?? total))
  const ops: Op[] = []
  spoken.forEach(({ beat }, k) => {
    const padIn = stays[k] ? beat.padIn : Math.min(beat.padIn, DEFAULT_PAD_IN)
    const padOut = stays[k + 1] ? beat.padOut : Math.min(beat.padOut, DEFAULT_PAD_OUT)
    if (padIn !== beat.padIn || padOut !== beat.padOut) ops.push({ op: 'pad', beat: beat.id, padIn, padOut })
  })
  const pauses = cut.beats.filter((b, i) => b.from === null && !stays[spoken.filter((s) => s.i < i).length])
  if (pauses.length > 0) ops.push({ op: 'remove', beats: pauses.map((b) => b.id) })
  return ops
}

// ---- The script ----

const cutOf = (doc: EditDoc, n: number): Cut => doc.versions.find((v) => v.n === n)?.cut ?? currentCut(doc)

/** The words a cut plays, by id, with when each is heard. */
export function playedWords(doc: EditDoc, cut: Cut): Map<string, number> {
  return new Map(resolveCut(cut, doc.words, doc.sources).words.map((w) => [w.id, w.outStart]))
}

/** A phrase of the sequence, as its first version split it. */
interface Phrase {
  words: Word[]
}

const phrasesOf = (doc: EditDoc): Phrase[] =>
  doc.versions[0].cut.beats.flatMap((b) => {
    const words = beatWords(doc, b)
    return words.length ? [{ words }] : []
  })

/** A cut this short inside a line that stays, an um or a repeated word, is struck in the line rather than a line of its own. */
const INLINE_WORDS = 2

/**
 * The sequence's words as lines, each kept or cut as version `n` has it, with
 * the lines in `flipped` the other way. A phrase cut in part is a line for
 * each part, and a word or two cut inside a line is struck in it.
 */
export function panelLines(doc: EditDoc, n: number, flipped: ReadonlySet<string> = new Set()): (PanelLine & { words: string[] })[] {
  const played = playedWords(doc, cutOf(doc, n))
  return phrasesOf(doc).flatMap(({ words }) => {
    const runs: { cut: boolean; words: Word[] }[] = []
    for (const w of words) {
      const cut = !played.has(w.id)
      const last = runs[runs.length - 1]
      if (last && last.cut === cut) last.words.push(w)
      else runs.push({ cut, words: [w] })
    }
    // A short cut between two kept parts joins them as one line.
    const lines: { cut: boolean; parts: { cut: boolean; words: Word[] }[] }[] = []
    runs.forEach((r, i) => {
      const last = lines[lines.length - 1]
      const small = r.cut && r.words.length <= INLINE_WORDS && runs.length > 1
      if (last && !last.cut && (small || !r.cut)) last.parts.push(r)
      else if (small && runs[i + 1]) lines.push({ cut: false, parts: [r] })
      else lines.push({ cut: r.cut, parts: [r] })
    })
    return lines.map((line) => {
      const ids = line.parts.flatMap((p) => p.words.map((w) => w.id))
      const flip = flipped.has(ids[0])
      return {
        id: ids[0],
        cut: flip ? !line.cut : line.cut,
        words: ids,
        parts: flip
          ? [{ text: line.parts.flatMap((p) => p.words.map((w) => w.text)).join(' '), cut: !line.cut }]
          : line.parts.map((p) => ({ text: p.words.map((w) => w.text).join(' '), cut: p.cut }))
      }
    })
  })
}

/** What was not certain enough to leave out, by its line in the script: "Line 3 may be a retake…", or nothing. */
export function maybesSaid(doc: EditDoc, n: number, offers: { ops: Op[] }[]): string {
  const cut = cutOf(doc, n)
  const had = playedWords(doc, cut)
  const lines = panelLines(doc, n)
  const at = new Set<number>()
  for (const { ops } of offers) {
    const left = playedWords(doc, applyOps(cut, ops, { words: doc.words, sources: doc.sources }).cut)
    lines.forEach((l, i) => l.words.some((w) => had.has(w) && !left.has(w)) && at.add(i + 1))
  }
  const which = [...at].sort((a, b) => a - b)
  if (which.length === 0) return ''
  return which.length === 1
    ? `Line ${which[0]} may be another try at a line. I left it in; cut it in the script if you don’t want it.`
    : `Lines ${listed(which.map(String))} may be other tries at a line. I left them in; cut them in the script if you don’t want them.`
}

/** The ops that turn the flipped lines of version `n` the other way: cut where they play, brought back where they do not. */
export function flipOps(doc: EditDoc, n: number, flipped: ReadonlySet<string>): Op[] {
  if (flipped.size === 0) return []
  const context = { words: doc.words, sources: doc.sources, assets: doc.assets }
  const index = indexWords(doc.words)
  const pos = (id: string): number => index.pos.get(id) ?? 0
  let cut = cutOf(doc, n)
  const ops: Op[] = []
  const make = (op: Op): void => {
    ops.push(op)
    cut = applyOps(cut, [op], context).cut
  }
  for (const line of panelLines(doc, n)) {
    if (!flipped.has(line.id)) continue
    const [from, to] = [line.words[0], line.words[line.words.length - 1]]
    if (!line.cut) {
      make({ op: 'strike', from, to })
      continue
    }
    const covered = new Set(cut.beats.flatMap((b) => beatWords({ ...doc, words: doc.words }, b).map((w) => w.id)))
    if (!line.words.every((w) => covered.has(w))) {
      // Its beat went with it: it comes back after the last line that is said before it.
      const before = cut.beats.map((b, i) => ({ i, at: b.to === null ? -1 : pos(b.to) })).filter((b) => b.at >= 0 && b.at < pos(from))
      const at = before.length ? before.reduce((a, b) => (b.at > a.at ? b : a)).i + 1 : 0
      make({ op: 'insert', to: at, beat: { source: doc.words[pos(from)].source, from, to } } as Op)
    }
    if (cut.removed.some((w) => line.words.includes(w))) make({ op: 'unstrike', from, to })
  }
  return ops
}

/** How long a version runs, with lines turned the other way. */
export function runsFor(doc: EditDoc, n: number, flipped: ReadonlySet<string> = new Set()): number {
  const context = { words: doc.words, sources: doc.sources, assets: doc.assets }
  const cut = applyOps(cutOf(doc, n), flipOps(doc, n, flipped), context).cut
  return resolveCut(cut, doc.words, doc.sources).durationSec
}

// ---- What is said ----

const listed = (parts: string[]): string =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`

/** The line a version opens on, said when it is not the first it plays of the sequence: the script below is in the sequence's order. */
function opensOn(doc: EditDoc, n: number): string {
  const { words } = resolveCut(cutOf(doc, n), doc.words, doc.sources)
  const index = indexWords(doc.words)
  const pos = (id: string): number => index.pos.get(id) ?? 0
  if (words.length === 0 || words.every((w) => pos(w.id) >= pos(words[0].id))) return ''
  const line = phrasesOf(doc).find((p) => p.words.some((w) => w.id === words[0].id))
  const said = line ? line.words.map((w) => w.text) : []
  const short = said.length > 8 ? `${said.slice(0, 8).join(' ')}…` : said.join(' ')
  return short ? `It opens on “${short}”` + (/[.!?…]$/.test(short) ? '' : '.') : ''
}

/** Whether a version plays other words than one before it, or the same ones at other times. */
export function playsOtherwise(doc: EditDoc, before: number, after: number): boolean {
  const [a, b] = [playedWords(doc, cutOf(doc, before)), playedWords(doc, cutOf(doc, after))]
  return a.size !== b.size || [...a].some(([id, at]) => Math.abs((b.get(id) ?? Infinity) - at) > 0.25) || Math.abs(runsFor(doc, before) - runsFor(doc, after)) > 0.25
}

/** How long a version runs, beside the one before it. */
function runsSaid(doc: EditDoc, before: number, after: number): string {
  const was = Math.round(runsFor(doc, before))
  const runs = Math.round(runsFor(doc, after))
  return was === runs ? `It still runs ${clockOf(runs)}.` : `It runs ${clockOf(runs)}, ${runs < was ? 'down' : 'up'} from ${clockOf(was)}.`
}

/** The reply to a cut: how long it runs now, and what went since the version before. `said` is Claude's own account of it, in place of the counts. */
export function cutReply(doc: EditDoc, before: number, after: number, command: string | null, said = ''): string {
  if (said) return `${said} ${runsSaid(doc, before, after)}`
  const had = playedWords(doc, cutOf(doc, before))
  const played = playedWords(doc, cutOf(doc, after))
  const was = panelLines(doc, before)
  const lines = panelLines(doc, after)
  const gone = lines.filter((l, i) => l.cut && !was[i]?.cut).length
  const struck = lines.filter((l) => !l.cut && l.words.some((w) => had.has(w) && !played.has(w))).length
  // What the words that went ran for, and so whether pauses went as well.
  const talk = doc.words.filter((w) => had.has(w.id) && !played.has(w.id)).reduce((n, w) => n + w.endSec - w.startSec, 0)
  const pauses = runsFor(doc, before) - runsFor(doc, after) - talk > 0.5
  const out = [
    gone ? `${gone} ${gone === 1 ? 'line' : 'lines'}` : '',
    struck ? `a word or two in ${struck} ${gone ? 'more' : struck === 1 ? 'line' : 'lines'}` : '',
    pauses ? 'the long pauses' : ''
  ].filter(Boolean)
  const went = out.length ? `left out ${listed(out)}` : ''
  const kept = command === 'takes' || command === 'tighten' ? 'kept the best take of each line' : ''
  const did = [kept, went].filter(Boolean).join(' and ')
  return [`The cut is ready. ${runsSaid(doc, before, after)}`, did ? `I ${did}.` : '', opensOn(doc, after)].filter(Boolean).join(' ')
}

/** Sentences meant for someone typing commands in a terminal, left out of what the panel says. */
export const withoutCommands = (said: string): string =>
  said
    .split('\n')
    .map((line) =>
      line
        .split(/(?<=[.!?])\s+/)
        .filter((s) => !s.includes('`'))
        .join(' ')
    )
    .filter(Boolean)
    .join(' ')
    .trim()
