import { takeAudioOf } from '../audio/map'
import { currentCut } from '../edit/doc'
import { applyOps } from '../edit/ops'
import { indexWords, resolveCut, type Resolved } from '../edit/resolve'
import type { Cut, EditDoc, Op, Word } from '../edit/schema'
import { clock, seconds } from '../presets/preset'
import {
  analyzeTakes,
  DEFAULT_TAKES,
  ordinal,
  type TakeAudio,
  type TakeGroup,
  type TakesAnalysis,
  type TakesOptions
} from './takes'

/**
 * Takes as an edit: strikes on the takes that lose, a move when the keeper
 * was filmed somewhere else, one sentence for the version, and the removals
 * that were not certain enough, left in and offered instead.
 *
 * Nothing is deleted. A struck take stays in the doc, so "use the second
 * take of the intro" is a strike and an unstrike away, from a sentence, the
 * planner or the takes panel.
 */

/** At or above this a removal is made; between offerAt and this it is offered. */
export interface TakesThresholds {
  applyAt: number
  offerAt: number
}

export const DEFAULT_THRESHOLDS: TakesThresholds = { applyAt: 0.75, offerAt: 0.45 }

export interface TakesOffer {
  /** Where it plays in the cut, for "at 2:14". */
  outSec: number
  kind: 'retake' | 'false start' | 'set-up talk'
  /** What it is, in a few words, for the takes panel: "a possible retake of “The battery lasts”". */
  what: string
  ops: Op[]
}

export interface TakesPlan {
  ops: Op[]
  /** One sentence for the version, empty when there was nothing to do. */
  summary: string
  /** The sentence that offers the uncertain ones, empty when there are none. */
  offerText: string
  offers: TakesOffer[]
  counts: { lines: number; takes: number; falseStarts: number; setup: number; deadAirSec: number }
  analyses: TakesAnalysis[]
}

export interface TakesPlanOptions {
  takes?: TakesOptions
  thresholds?: TakesThresholds
  /** What Cutalong heard, by source id. */
  audio?: Record<string, TakeAudio | undefined>
}

const analysed = new WeakMap<Word[], { sources: string; audio: EditDoc['audio']; analyses: TakesAnalysis[] }>()

/**
 * The takes of every recording in a doc. Takes depend on the words alone,
 * so with the default options the answer is kept per word list: the first
 * reply, the takes panel and /takes all share one analysis. Callers must not
 * change what it returns.
 */
export function takesOf(doc: EditDoc, opts: TakesPlanOptions = {}): TakesAnalysis[] {
  const plain = !opts.audio && !opts.takes
  const sources = doc.sources.map((s) => s.id).join(',')
  const hit = plain ? analysed.get(doc.words) : undefined
  if (hit && hit.sources === sources && hit.audio === doc.audio) return hit.analyses
  // What the recording sounds like, when Cutalong listened: loudness and
  // pitch per word, and the laughs and noises between words.
  const heard = (id: string): TakeAudio | null => {
    const map = doc.audio?.[id]
    return opts.audio?.[id] ?? (map ? takeAudioOf(map) : null)
  }
  const analyses = doc.sources.map((s) => analyzeTakes(doc.words, s.id, heard(s.id), opts.takes ?? DEFAULT_TAKES))
  if (plain) analysed.set(doc.words, { sources, audio: doc.audio, analyses })
  return analyses
}

interface Span {
  from: string
  to: string
}

const indexes = new WeakMap<Word[], ReturnType<typeof indexWords>>()

/** The doc's words in order with positions, worked out once per word list. */
function indexOf(words: Word[]): ReturnType<typeof indexWords> {
  let index = indexes.get(words)
  if (!index) {
    index = indexWords(words)
    indexes.set(words, index)
  }
  return index
}

/** What a cut does with a stretch of words: plays all of it, plays part, strikes it, or leaves it out with its beat. */
export type TakeState = 'plays' | 'plays in part' | 'struck' | 'left out'

const keptBy = new WeakMap<Cut, { held: Set<string>; removed: Set<string> }>()

/** The words a cut's beats hold and the ones it strikes, worked out once per cut. */
function keptOf(doc: EditDoc, cut: Cut): { held: Set<string>; removed: Set<string> } {
  let kept = keptBy.get(cut)
  if (!kept) {
    const index = indexOf(doc.words)
    const held = new Set<string>()
    for (const b of cut.beats) {
      const a = b.from ? index.pos.get(b.from) : undefined
      const z = b.to ? index.pos.get(b.to) : undefined
      if (a !== undefined && z !== undefined) for (let i = a; i <= z; i++) held.add(index.words[i].id)
    }
    kept = { held, removed: new Set(cut.removed) }
    keptBy.set(cut, kept)
  }
  return kept
}

/** Whether the cut plays a word: a beat holds it and it is not struck. */
const playsIn =
  (doc: EditDoc, cut: Cut) =>
  (id: string): boolean => {
    const { held, removed } = keptOf(doc, cut)
    return held.has(id) && !removed.has(id)
  }

/**
 * What the cut plays of a stretch of words, such as a take. Words play when a beat holds them and they are not
 * struck, so a take whose beat was removed is left out, though none of its words is struck.
 */
export function takeState(doc: EditDoc, cut: Cut, span: { from: string; to: string }): TakeState {
  const index = indexOf(doc.words)
  const a = index.pos.get(span.from)
  const z = index.pos.get(span.to)
  if (a === undefined || z === undefined || a > z) return 'left out'
  const { held, removed } = keptOf(doc, cut)
  let inBeat = 0
  let playing = 0
  for (let i = a; i <= z; i++) {
    const id = index.words[i].id
    if (!held.has(id)) continue
    inBeat++
    if (!removed.has(id)) playing++
  }
  if (playing === z - a + 1) return 'plays'
  if (playing > 0) return 'plays in part'
  return inBeat > 0 ? 'struck' : 'left out'
}

/** True when the cut plays any of a stretch of words. */
function playsAny(doc: EditDoc, cut: Cut, span: Span): boolean {
  const state = takeState(doc, cut, span)
  return state === 'plays' || state === 'plays in part'
}

/** Strike ops covering these spans, skipping words already struck, in word order. */
export function strikeOps(doc: EditDoc, spans: Span[], cut: Cut = currentCut(doc)): Op[] {
  const index = indexOf(doc.words)
  const removed = new Set(cut.removed)
  const marked = new Set<number>()
  for (const s of spans) {
    const a = index.pos.get(s.from)
    const b = index.pos.get(s.to)
    if (a === undefined || b === undefined) continue
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (!removed.has(index.words[i].id)) marked.add(i)
  }
  const sorted = [...marked].sort((x, y) => x - y)
  const ops: Op[] = []
  let runStart = -1
  let prev = -2
  const flush = (): void => {
    if (runStart >= 0) ops.push({ op: 'strike', from: index.words[runStart].id, to: index.words[prev].id })
  }
  for (const i of sorted) {
    const sameSource = prev >= 0 && index.words[prev].source === index.words[i].source
    if (i !== prev + 1 || !sameSource) {
      flush()
      runStart = i
    }
    prev = i
  }
  flush()
  return ops
}

/** Unstrike ops for spans, only over words currently struck. */
function unstrikeOps(doc: EditDoc, spans: Span[], cut: Cut): Op[] {
  const index = indexOf(doc.words)
  const removed = new Set(cut.removed)
  const ops: Op[] = []
  for (const s of spans) {
    const a = index.pos.get(s.from)
    const b = index.pos.get(s.to)
    if (a === undefined || b === undefined) continue
    let start = -1
    for (let i = a; i <= b + 1; i++) {
      const isStruck = i <= b && removed.has(index.words[i].id)
      if (isStruck && start < 0) start = i
      if (!isStruck && start >= 0) {
        ops.push({ op: 'unstrike', from: index.words[start].id, to: index.words[i - 1].id })
        start = -1
      }
    }
  }
  return ops
}

/** The beat a word sits in, by position in the cut. */
function beatOf(cut: Cut, doc: EditDoc, wordId: string): number {
  const index = indexOf(doc.words)
  const p = index.pos.get(wordId)
  if (p === undefined) return -1
  return cut.beats.findIndex((b) => {
    if (b.from === null || b.to === null) return false
    const a = index.pos.get(b.from)
    const z = index.pos.get(b.to)
    return a !== undefined && z !== undefined && a <= p && p <= z
  })
}

/**
 * Ops that move a take's words to play where an earlier take of the same
 * line sat: split them out of their beat, then move the pieces in front of
 * the beat holding the earlier take.
 */
function moveOps(doc: EditDoc, cut: Cut, take: Span, target: Span): { ops: Op[]; cut: Cut } {
  const context = { words: doc.words, sources: doc.sources }
  const index = indexOf(doc.words)
  let running = cut
  const ops: Op[] = []
  const push = (op: Op): boolean => {
    const r = applyOps(running, [op], context)
    if (r.applied.length === 0) return false
    running = r.cut
    ops.push(op)
    return true
  }
  const splitBefore = (wordId: string): void => {
    const bi = beatOf(running, doc, wordId)
    if (bi < 0) return
    const beat = running.beats[bi]
    if (beat.from !== wordId) push({ op: 'split', beat: beat.id, at: wordId })
  }
  const afterTake = index.words[(index.pos.get(take.to) ?? -1) + 1]
  splitBefore(take.from)
  if (afterTake && afterTake.source === index.words[index.pos.get(take.to) ?? 0]?.source) splitBefore(afterTake.id)
  splitBefore(target.from)
  // The beats that now hold exactly the take, in order.
  const a = index.pos.get(take.from) ?? 0
  const z = index.pos.get(take.to) ?? 0
  const moving = running.beats
    .filter((b) => {
      if (b.from === null || b.to === null) return false
      const p = index.pos.get(b.from)
      const q = index.pos.get(b.to)
      return p !== undefined && q !== undefined && p >= a && q <= z
    })
    .map((b) => b.id)
  let to = beatOf(running, doc, target.from)
  if (to < 0) return { ops: [], cut }
  for (const id of moving) {
    const at = running.beats.findIndex((b) => b.id === id)
    if (at < 0) continue
    const dest = at < to ? to - 1 : to
    if (at !== dest) push({ op: 'move', beat: id, to: dest })
    to = running.beats.findIndex((b) => b.id === id) + 1
  }
  return { ops, cut: running }
}

/**
 * True when other lines still play between a group's first take and the
 * keeper, so the keeper has to move up to where the line belongs. Words that
 * don't play, like the false starts between takes or a stretch whose beat was
 * removed, do not count.
 */
function filmedElsewhere(group: TakeGroup, words: Word[], plays: (id: string) => boolean): boolean {
  const first = group.takes[0]
  const keep = group.takes[group.chosen]
  if (group.chosen === 0) return false
  const inGroup = (t: number): boolean => group.takes.some((x) => t >= x.startSec - 0.01 && t <= x.endSec + 0.01)
  return words.some(
    (w) =>
      w.startSec > first.endSec + 0.01 &&
      w.endSec < keep.startSec - 0.01 &&
      plays(w.id) &&
      !inGroup(w.startSec) &&
      /[\p{L}\p{N}]/u.test(w.text)
  )
}

const sourceOf = (doc: EditDoc, wordId: string): string | undefined => doc.words.find((w) => w.id === wordId)?.source

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

function listOf(parts: string[]): string {
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

/** How a line is named in a reply: "the intro", or its opening words in quotes. */
export function lineName(group: TakeGroup): string {
  return group.intro ? 'the intro' : `“${group.label}”`
}

const outTimes = new WeakMap<Resolved, Map<string, number>>()

/** Where a word plays in a resolved cut, or null when it does not play. */
function outTime(resolved: Resolved, wordId: string): number | null {
  let times = outTimes.get(resolved)
  if (!times) {
    times = new Map(resolved.words.map((w) => [w.id, w.outStart]))
    outTimes.set(resolved, times)
  }
  return times.get(wordId) ?? null
}

/** The nearest kept word at or after a word, for timing an offer that is not yet cut. */
function playsAt(resolved: Resolved, doc: EditDoc, wordId: string): number {
  const direct = outTime(resolved, wordId)
  if (direct !== null) return direct
  const index = indexOf(doc.words)
  const p = index.pos.get(wordId) ?? 0
  for (let i = p; i < index.words.length; i++) {
    const t = outTime(resolved, index.words[i].id)
    if (t !== null) return t
  }
  return resolved.durationSec
}

export function planTakes(doc: EditDoc, opts: TakesPlanOptions = {}, from: Cut = currentCut(doc)): TakesPlan {
  const thresholds = opts.thresholds ?? DEFAULT_THRESHOLDS
  const analyses = takesOf(doc, opts)
  const context = { words: doc.words, sources: doc.sources }
  const removed = new Set(from.removed)

  const sure: Span[] = []
  const offered: { span: Span[]; kind: TakesOffer['kind']; what: string; at: string }[] = []
  let takes = 0
  let falseStarts = 0
  let setup = 0
  const applied: TakeGroup[] = []

  for (const a of analyses) {
    for (const r of a.restarts) {
      // Already cut by the person, or by an earlier /takes: nothing to say.
      if (!playsAny(doc, from, r)) continue
      if (r.confidence >= thresholds.applyAt) {
        sure.push(r)
        falseStarts++
      } else if (r.confidence >= thresholds.offerAt) {
        offered.push({
          span: [r],
          kind: 'false start',
          what: `a possible false start before “${r.repeated}”`,
          at: r.from
        })
      }
    }
    for (const s of a.setup) {
      if (!playsAny(doc, from, s)) continue
      if (s.confidence >= thresholds.applyAt) {
        sure.push(s)
        setup++
      } else if (s.confidence >= thresholds.offerAt) {
        offered.push({ span: [s], kind: 'set-up talk', what: 'what may be set-up talk', at: s.from })
      }
    }
    for (const g of a.groups) {
      const losing = g.takes.filter((_, i) => i !== g.chosen)
      const open = losing.filter((t) => playsAny(doc, from, t))
      if (open.length === 0) continue
      if (g.confidence >= thresholds.applyAt) {
        sure.push(...open.map((t) => t.span))
        takes += open.length
        applied.push(g)
      } else if (g.confidence >= thresholds.offerAt) {
        offered.push({
          span: open.map((t) => t.span),
          kind: 'retake',
          what: `a possible retake of ${lineName(g)}`,
          at: open[0].from
        })
      }
    }
    for (const c of a.cues) {
      if (applied.length > 0) sure.push(c)
    }
  }

  // Strikes first, then the moves, worked out against the running cut.
  let ops = strikeOps(doc, sure, from)
  let running = applyOps(from, ops, context).cut
  const playsNow = playsIn(doc, running)
  const bySource = new Map<string, Word[]>()
  for (const w of doc.words) {
    const list = bySource.get(w.source)
    if (list) list.push(w)
    else bySource.set(w.source, [w])
  }
  const moves = applied.filter((g) =>
    filmedElsewhere(g, bySource.get(sourceOf(doc, g.takes[0].from) ?? '') ?? [], playsNow)
  )
  for (const group of moves) {
    const keep = group.takes[group.chosen]
    const first = group.takes[0]
    const moved = moveOps(doc, running, keep, first)
    ops = [...ops, ...moved.ops]
    running = moved.cut
  }

  const before = resolveCut(from, doc.words, doc.sources)
  const after = resolveCut(running, doc.words, doc.sources)
  const index = indexOf(doc.words)
  let speech = 0
  for (const id of running.removed) {
    if (removed.has(id)) continue
    const w = index.words[index.pos.get(id) ?? -1]
    if (w) speech += w.endSec - w.startSec
  }
  const deadAirSec = Math.max(0, before.durationSec - after.durationSec - speech)

  const offers: TakesOffer[] = offered
    .map((o) => ({
      outSec: playsAt(after, doc, o.at),
      kind: o.kind,
      what: o.what,
      ops: strikeOps(doc, o.span, running)
    }))
    .filter((o) => o.ops.length > 0)
    .sort((x, y) => x.outSec - y.outSec)

  return {
    ops,
    summary: sentence(applied, takes, falseStarts, setup, deadAirSec),
    offerText: offerSentence(offers),
    offers,
    counts: { lines: applied.length, takes, falseStarts, setup, deadAirSec },
    analyses
  }
}

function sentence(groups: TakeGroup[], takes: number, falseStarts: number, setup: number, deadAir: number): string {
  const removedParts: string[] = []
  if (takes > 0) removedParts.push(plural(takes, 'other take'))
  if (falseStarts > 0) removedParts.push(plural(falseStarts, 'false start'))
  if (setup > 0) removedParts.push(setup === 1 ? 'the set-up talk' : `${setup} stretches of set-up talk`)
  if (deadAir >= 1) removedParts.push(`${deadAir >= 60 ? clock(deadAir) : seconds(deadAir)} of dead air`)
  if (removedParts.length === 0) return ''
  if (groups.length === 1) {
    const g = groups[0]
    return `I kept the ${ordinal(g.chosen + 1)} take of ${lineName(g)}, ${g.reason}, and removed ${listOf(removedParts)}.`
  }
  if (groups.length > 1) {
    return `I kept the best take of ${groups.length} lines and removed ${listOf(removedParts)}.`
  }
  return `I removed ${listOf(removedParts)}.`
}

/** "I left one possible retake in at 2:14. Say “cut it” and it goes." */
function offerSentence(offers: TakesOffer[]): string {
  if (offers.length === 0) return ''
  if (offers.length === 1) {
    const o = offers[0]
    const what = o.kind === 'set-up talk' ? 'what may be set-up talk' : `one possible ${o.kind}`
    return `I left ${what} in at ${clock(o.outSec)}. Say “cut it” and it goes.`
  }
  const kinds = new Set(offers.map((o) => o.kind))
  const only = kinds.size === 1 ? [...kinds][0] : null
  const what =
    only === 'retake' ? 'possible retakes' : only === 'false start' ? 'possible false starts' : 'possible cuts'
  const times = offers.map((o) => clock(o.outSec))
  return `I left ${offers.length} ${what} in, at ${listOf(times)}. Say “cut them” and they go.`
}

/**
 * Ops that put back the words of a take that no beat holds, each run of them as a beat of its own: beside the
 * rest of the take when part of it is still in the cut, otherwise just before `instead`, the take it replaces,
 * and failing that where it was recorded.
 */
function restoreOps(doc: EditDoc, cut: Cut, take: Span, instead: Span | undefined): { ops: Op[]; cut: Cut } {
  const context = { words: doc.words, sources: doc.sources }
  const index = indexOf(doc.words)
  const a = index.pos.get(take.from)
  const z = index.pos.get(take.to)
  let running = cut
  const ops: Op[] = []
  if (a === undefined || z === undefined) return { ops, cut }
  const push = (op: Op): void => {
    const r = applyOps(running, [op], context)
    if (r.applied.length === 0) return
    running = r.cut
    ops.push(op)
  }
  const held = (i: number): boolean => keptOf(doc, running).held.has(index.words[i].id)
  // The first word of the take being replaced that a beat still holds, split to start a beat of its own.
  const beforeInstead = (): number => {
    const p = instead ? index.pos.get(instead.from) : undefined
    const q = instead ? index.pos.get(instead.to) : undefined
    if (p === undefined || q === undefined) return -1
    for (let i = p; i <= q; i++) {
      if (!held(i)) continue
      const at = beatOf(running, doc, index.words[i].id)
      if (at < 0) continue
      if (running.beats[at].from !== index.words[i].id) {
        push({ op: 'split', beat: running.beats[at].id, at: index.words[i].id })
      }
      return beatOf(running, doc, index.words[i].id)
    }
    return -1
  }
  let i = a
  while (i <= z) {
    if (held(i)) {
      i++
      continue
    }
    let j = i
    while (j < z && index.words[j + 1].source === index.words[i].source && !held(j + 1)) j++
    const next = j < z ? beatOf(running, doc, index.words[j + 1].id) : -1
    const prev = i > a ? beatOf(running, doc, index.words[i - 1].id) : -1
    let to = next >= 0 ? next : prev >= 0 ? prev + 1 : beforeInstead()
    if (to < 0) {
      const later = running.beats.findIndex((b) => b.from !== null && (index.pos.get(b.from) ?? -1) > i)
      to = later < 0 ? running.beats.length : later
    }
    push({ op: 'insert', to, beat: { source: index.words[i].source, from: index.words[i].id, to: index.words[j].id } })
    i = j + 1
  }
  return { ops, cut: running }
}

/**
 * Ops that switch a line to another of its takes: bring that take back,
 * strike the one playing now, and move it into place when it was filmed
 * somewhere else.
 */
export function switchTakeOps(doc: EditDoc, group: TakeGroup, takeIndex: number, cut: Cut = currentCut(doc)): Op[] {
  const take = group.takes[takeIndex]
  if (!take) return []
  const context = { words: doc.words, sources: doc.sources }
  const playing = group.takes.filter((t, i) => i !== takeIndex && playsAny(doc, cut, t))
  // A take that went with its beat comes back as a beat of its own, where the line plays now.
  const back = restoreOps(doc, cut, take, playing[playing.length - 1])
  let ops: Op[] = [
    ...back.ops,
    ...unstrikeOps(doc, [take.span], back.cut),
    ...strikeOps(
      doc,
      playing.map((t) => t.span),
      back.cut
    )
  ]
  let running = applyOps(cut, ops, context).cut
  const sourceWords = doc.words.filter((w) => w.source === sourceOf(doc, take.from))
  const probe = { ...group, chosen: takeIndex }
  if (takeIndex > 0 && filmedElsewhere(probe, sourceWords, playsIn(doc, running))) {
    // Already in place when it plays right before the first take's beat.
    const at = beatOf(running, doc, take.from)
    const target = beatOf(running, doc, group.takes[0].from)
    if (at < 0 || target < 0 || at > target || running.beats[at]?.from !== take.from) {
      const moved = moveOps(doc, running, take, group.takes[0])
      ops = [...ops, ...moved.ops]
      running = moved.cut
    }
  }
  return ops
}

/**
 * Which take of a group plays now, or -1 when none does: the last of those the cut plays any of. A take struck,
 * or left out with its beat, doesn't play.
 */
export function playingTake(doc: EditDoc, group: TakeGroup, cut: Cut = currentCut(doc)): number {
  for (let i = group.takes.length - 1; i >= 0; i--) if (playsAny(doc, cut, group.takes[i])) return i
  return -1
}

export { DEFAULT_TAKES }
