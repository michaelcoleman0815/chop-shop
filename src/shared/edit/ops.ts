import { addMotion, removeMotion, updateMotion, type MotionOpContext, type MotionResult } from '../motion/apply'
import { CAPTION_PRESETS } from '../caption-presets'
import { addFx, removeFx, updateFx, type FxResult } from '../fx/apply'
import { applyTrackOp, type TrackResult } from '../tracks/apply'
import { applyMixOp } from '../mix/apply'
import type { MotionItem } from '../motion/schema'
import { timelineFor } from '../motion/timing'
import { DEFAULT_MUSIC, MAX_STOP_WORDS_SEC, MusicSchema, type BedStop, type Music } from './audio'
import type { Camera } from './camera'
import { punchAim } from './operator'
import { fillMode } from './fill'
import { STAGE_CAPTIONS } from '../stage/schema'
import { mergeLook } from './look'
import type { Sfx } from './sfx'
import { indexWords, resolveCut, type WordIndex } from './resolve'
import { keptTransition, MIN_TRANSITION_SEC, TRANSITION_INFO } from './transitions'
import {
  DEFAULT_CAPTIONS,
  DEFAULT_PAD_IN,
  DEFAULT_PAD_OUT,
  DEFAULT_TREATMENT,
  OpSchema,
  type Beat,
  type BeatInput,
  type Cut,
  type Op,
  type Source,
  type Treatment,
  type Word,
  type TightenSpec
} from './schema'

/**
 * Applies ops to a cut. Pure: the cut passed in is never touched.
 *
 * A rejected op leaves the cut exactly as it was and says why in a sentence a
 * person can read, because these come back to the chat when a model proposes
 * something that cannot be done ("There is no beat b9").
 */

export class OpError extends Error {}

export interface OpContext {
  words: Word[]
  sources: Source[]
  /** The edit's material, so graphics that show a picture can check it is there. */
  assets?: { id: string; kind: string }[]
}

export interface OpsResult {
  cut: Cut
  applied: Op[]
  rejected: { op: unknown; reason: string }[]
}

interface Ctx {
  index: WordIndex
  sources: Map<string, Source>
  /** Picture asset ids, or null when the caller did not say. */
  pictures: Set<string> | null
  /** Material a grid panel can show (footage and pictures), or null when the caller did not say. */
  material: Set<string> | null
  /** Every asset id, or null when the caller did not say. */
  assetIds: Set<string> | null
}

function makeCtx(ctx: OpContext): Ctx {
  return {
    index: indexWords(ctx.words),
    sources: new Map(ctx.sources.map((s) => [s.id, s])),
    pictures: ctx.assets ? new Set(ctx.assets.filter((a) => a.kind === 'image').map((a) => a.id)) : null,
    material: ctx.assets
      ? new Set(ctx.assets.filter((a) => a.kind === 'image' || a.kind === 'video').map((a) => a.id))
      : null,
    assetIds: ctx.assets ? new Set(ctx.assets.map((a) => a.id)) : null
  }
}

/**
 * Why an op was refused, in words: an op it does not know by name, or one it knows whose shape is wrong, saying
 * where ("The cold-open op is not right: bites: Too big..." rather than "Not an op I know" for an op it knows).
 */
function refusal(raw: unknown, issue: { message: string; path?: PropertyKey[]; code?: string } | undefined): string {
  const name = raw && typeof raw === 'object' && typeof (raw as { op?: unknown }).op === 'string' ? (raw as { op: string }).op : null
  const unknown = !issue || /discriminator/i.test(issue.message) || issue.code === 'invalid_union'
  if (name === null || unknown) return `Not an op I know: ${issue?.message ?? 'bad shape'}`
  const where = issue.path?.length ? `${issue.path.map(String).join('.')}: ` : ''
  return `The ${name} op is not right: ${where}${issue.message}`
}

export function applyOps(cut: Cut, ops: unknown[], context: OpContext): OpsResult {
  const ctx = makeCtx(context)
  let current = cut
  const applied: Op[] = []
  const rejected: OpsResult['rejected'] = []
  for (const raw of ops) {
    const parsed = OpSchema.safeParse(raw)
    if (!parsed.success) {
      rejected.push({ op: raw, reason: refusal(raw, parsed.error.issues[0]) })
      continue
    }
    try {
      current = step(current, parsed.data, ctx)
      applied.push(parsed.data)
    } catch (e) {
      if (!(e instanceof OpError)) throw e
      rejected.push({ op: parsed.data, reason: e.message })
    }
  }
  return { cut: current, applied, rejected }
}

/** Applies one op, throwing OpError when it cannot be done. */
export function applyOp(cut: Cut, op: Op, context: OpContext): Cut {
  return step(cut, OpSchema.parse(op), makeCtx(context))
}

/**
 * Tightened, two beats meet as closely as two runs of words inside one do. Left at their usual room, every join kept
 * 0.2 s of nothing however tight the rest was: the owner's "still slight pauses of nothing", whose own cut of the same
 * take keeps 0.04 s (10 December 2026). Room someone gave a beat themselves stays, and so does a beat played as said.
 */
function tightJoins(beat: Beat, was: TightenSpec | null, now: TightenSpec | null): Beat {
  if (beat.from === null || beat.treatment.asSaid) return beat
  const room = (usual: number, spec: TightenSpec | null): number => (spec ? Math.min(usual, spec.padSec) : usual)
  const fit = (pad: number, usual: number): number => (pad === usual || pad === room(usual, was) ? room(usual, now) : pad)
  const padIn = fit(beat.padIn, DEFAULT_PAD_IN)
  const padOut = fit(beat.padOut, DEFAULT_PAD_OUT)
  return padIn === beat.padIn && padOut === beat.padOut ? beat : { ...beat, padIn, padOut }
}

/**
 * A cold open's bites keep the breath before a word and the end of the last one, as the beats of the
 * conversation do: cut closer, they start and stop mid-breath.
 */
const COLD_PAD_IN = DEFAULT_PAD_IN
const COLD_PAD_OUT = DEFAULT_PAD_OUT
/** Out of a cold open and into the conversation: a short dip to black, the one transition it makes itself. */
const COLD_DIP_SEC = 0.3
/** How long a stacked opener holds before the Short goes full frame: theirs, 2.4 to 2.6 s. */
const OPENER_SEC = 2.5

function step(cut: Cut, op: Op, ctx: Ctx): Cut {
  switch (op.op) {
    case 'remove': {
      for (const id of op.beats) findBeat(cut, id)
      const drop = new Set(op.beats)
      return withBeats(cut, cut.beats.filter((b) => !drop.has(b.id)))
    }

    case 'strike':
    case 'unstrike': {
      const [a, b] = wordRange(ctx, op.from, op.to)
      const ids = ctx.index.words.slice(a, b + 1).map((w) => w.id)
      const removed = new Set(cut.removed)
      for (const id of ids) {
        if (op.op === 'strike') removed.add(id)
        else removed.delete(id)
      }
      // Kept in word order so equal cuts serialise identically.
      const ordered = [...removed].sort((x, y) => (ctx.index.pos.get(x) ?? 0) - (ctx.index.pos.get(y) ?? 0))
      return { ...cut, removed: ordered }
    }

    case 'move': {
      const at = findBeat(cut, op.beat)
      const beats = [...cut.beats]
      const [beat] = beats.splice(at, 1)
      beats.splice(Math.min(op.to, beats.length), 0, beat)
      return { ...cut, beats }
    }

    case 'split': {
      const at = findBeat(cut, op.beat)
      const beat = cut.beats[at]
      if (beat.from === null || beat.to === null) {
        throw new OpError(`${beat.id} has no words to split at.`)
      }
      const [a, b] = beatRange(ctx, beat)
      const s = ctx.index.pos.get(op.at)
      if (s === undefined) throw new OpError(`There is no word ${op.at}.`)
      if (s <= a || s > b) {
        throw new OpError(`${op.at} is not inside ${beat.id}, or it is already its first word.`)
      }
      const bigAt = beat.treatment.bigWord === null ? undefined : ctx.index.pos.get(beat.treatment.bigWord)
      // A freeze frame, like a big word, belongs to the half that holds its
      // word; so does a camera move that lands on one. Other moves go on both.
      const freezeAt = beat.treatment.freeze ? ctx.index.pos.get(beat.treatment.freeze.word) : undefined
      const cameraAt = beat.treatment.camera?.word ? ctx.index.pos.get(beat.treatment.camera.word) : undefined
      const camera = (treatment: Treatment, inHead: boolean): Treatment => {
        if (cameraAt === undefined || cameraAt < s === inHead) return treatment
        const { camera: _c, ...rest } = treatment
        return rest
      }
      const inTail = (e: Sfx): boolean => !!e.word && (ctx.index.pos.get(e.word) ?? -1) >= s
      const headSfx = (beat.sfx ?? []).filter((e) => !inTail(e))
      const tailSfx = (beat.sfx ?? []).filter(inTail)
      const head: Beat = {
        ...beat,
        ...(beat.sfx ? { sfx: headSfx } : {}),
        to: ctx.index.words[s - 1].id,
        padOut: DEFAULT_PAD_OUT,
        treatment: camera(
          {
            ...beat.treatment,
            bigWord: bigAt !== undefined && bigAt < s ? beat.treatment.bigWord : null,
            ...(freezeAt !== undefined ? { freeze: freezeAt < s ? beat.treatment.freeze : null } : {})
          },
          true
        )
      }
      // The way the beat came in stays with its head; the tail carries straight on.
      const { transition: _in, splitEdit: _split, sfx: _sfx, ...rest } = beat
      const tail: Beat = {
        ...rest,
        ...(tailSfx.length ? { sfx: tailSfx } : {}),
        id: nextBeatId(cut),
        from: op.at,
        padIn: DEFAULT_PAD_IN,
        treatment: camera(
          {
            ...beat.treatment,
            bigWord: bigAt !== undefined && bigAt >= s ? beat.treatment.bigWord : null,
            ...(freezeAt !== undefined ? { freeze: freezeAt >= s ? beat.treatment.freeze : null } : {})
          },
          false
        )
      }
      const beats = [...cut.beats]
      beats.splice(at, 1, head, tail)
      return withBeats(cut, beats)
    }

    case 'join': {
      const at = findBeat(cut, op.beat)
      const beat = cut.beats[at]
      const next = cut.beats[at + 1]
      if (!next) throw new OpError(`${beat.id} is the last beat; there is nothing after it to join.`)
      if (beat.from === null || beat.to === null || next.from === null || next.to === null) {
        throw new OpError(`Only beats made of words can be joined.`)
      }
      if (beat.source !== next.source) throw new OpError(`${beat.id} and ${next.id} come from different recordings.`)
      const [, end] = beatRange(ctx, beat)
      const [start] = beatRange(ctx, next)
      // Joining is only honest when nothing the viewer has not seen comes back:
      // the words between the two must already be struck.
      const removed = new Set(cut.removed)
      const between = ctx.index.words.slice(end + 1, start)
      if (start <= end || between.some((w) => !removed.has(w.id))) {
        throw new OpError(`${beat.id} and ${next.id} are not next to each other in the recording.`)
      }
      const kept = [...(beat.sfx ?? []), ...(next.sfx ?? []).filter((e) => e.word)]
      const joined: Beat = { ...beat, to: next.to, padOut: next.padOut, ...(kept.length ? { sfx: kept } : {}) }
      const beats = [...cut.beats]
      beats.splice(at, 2, joined)
      // The beat joined on is gone, and its id with it.
      return withBeats(cut, beats)
    }

    case 'trim': {
      const at = findBeat(cut, op.beat)
      const beat = cut.beats[at]
      const beats = [...cut.beats]
      if (beat.from !== null && beat.to !== null) {
        if (!op.word) throw new OpError(`${beat.id} is cut on words; say which word it should ${op.edge === 'in' ? 'start' : 'end'} on.`)
        const from = op.edge === 'in' ? op.word : beat.from
        const to = op.edge === 'out' ? op.word : beat.to
        const [a] = wordRange(ctx, from, to)
        if (ctx.index.words[a].source !== beat.source) throw new OpError(`${op.word} is in another recording than ${beat.id}.`)
        beats[at] = { ...beat, from, to }
        return { ...cut, beats }
      }
      if (op.sec === undefined) throw new OpError(`${beat.id} is a stretch of its recording; say the second to trim it to.`)
      const inSec = op.edge === 'in' ? op.sec : (beat.inSec ?? 0)
      const outSec = op.edge === 'out' ? op.sec : (beat.outSec ?? ctx.sources.get(beat.source)?.durationSec ?? op.sec)
      const length = ctx.sources.get(beat.source)?.durationSec
      if (outSec - inSec < 0.05) throw new OpError(`${beat.id} would be gone: its in point would pass its out point.`)
      if (length !== undefined && outSec > length + 1e-3) throw new OpError(`${beat.id} cannot run past the end of its recording.`)
      beats[at] = { ...beat, inSec, outSec }
      return { ...cut, beats }
    }

    case 'pad': {
      const at = findBeat(cut, op.beat)
      const beats = [...cut.beats]
      beats[at] = {
        ...beats[at],
        padIn: op.padIn ?? beats[at].padIn,
        padOut: op.padOut ?? beats[at].padOut
      }
      return { ...cut, beats }
    }

    case 'treat': {
      const targets = op.beats.map((id) => findBeat(cut, id))
      // A grid shows what the edit has: its recordings, and its material when the caller said what that is.
      for (const panel of op.set.grid?.panels ?? []) {
        const id = panel.show.trim()
        if (id && !ctx.sources.has(id) && ctx.material && !ctx.material.has(id))
          throw new OpError(`There is no recording or material ${id} in this edit to put in the grid.`)
      }
      if (op.set.bigWord !== undefined && op.set.bigWord !== null) {
        if (targets.length !== 1) throw new OpError('A big word belongs to one beat; name only that beat.')
        const beat = cut.beats[targets[0]]
        const p = ctx.index.pos.get(op.set.bigWord)
        if (beat.from === null || beat.to === null || p === undefined) {
          throw new OpError(`${op.set.bigWord} is not a word in ${beat.id}.`)
        }
        const [a, b] = beatRange(ctx, beat)
        if (p < a || p > b) throw new OpError(`${op.set.bigWord} is not a word in ${beat.id}.`)
      }
      const beats = [...cut.beats]
      for (const i of targets) {
        const treatment = { ...beats[i].treatment, ...op.set }
        const showsCutaway = treatment.frame === 'broll' || treatment.frame === 'split'
        if (showsCutaway && treatment.broll === null) {
          // Asked outright for a cutaway with none to show: refuse. A cutaway
          // taken away underneath one: the beat goes back to the speaker.
          if (op.set.frame !== undefined) {
            throw new OpError(`${beats[i].id} needs a cutaway before it can show one.`)
          }
          treatment.frame = 'speaker'
        }
        beats[i] = { ...beats[i], treatment }
      }
      return { ...cut, beats }
    }

    case 'cold-open': {
      // The cold open there was goes, its slug's title with it; the conversation's first beat can have no way
      // in, with nothing before it.
      const body = cut.beats.filter((b) => !b.coldOpen)
      const gone = new Set(cut.beats.filter((b) => b.coldOpen).map((b) => b.id))
      const unslugged: Cut = cut.motion?.some((m) => isSlug(m, gone))
        ? { ...cut, motion: cut.motion.filter((m) => !isSlug(m, gone)) }
        : cut
      const strip = (b: Beat): Beat => {
        const { transition: _t, ...rest } = b
        return rest
      }
      if (op.bites.length === 0) return withBeats(unslugged, body.map((b, i) => (i === 0 ? strip(b) : b)))
      if (body.length === 0) throw new OpError('There is no conversation to open on.')
      let n = highestBeat(cut) + 1
      const opened = op.bites.map((bite, i): Beat => {
        const [a] = wordRange(ctx, bite.from, bite.to)
        const beat = buildBeat({ source: ctx.index.words[a].source, from: bite.from, to: bite.to }, `b${n++}`, ctx)
        // Hard cuts between bites: a flash on a pattern lands at random (the owner, 22 November).
        return { ...beat, padIn: COLD_PAD_IN, padOut: COLD_PAD_OUT, coldOpen: true }
      })
      const [first, ...rest] = body
      // The show's title between the two (a slug): a silent stretch of the conversation's own recording, its
      // captions off, under the title on black, a hard cut in; the dip after it fades the conversation up.
      const slug = op.slug && op.slug.title.trim() ? slugBeat(first, op.slug.sec, `b${n++}`, ctx) : null
      const made = withBeats(unslugged, [
        ...opened,
        ...(slug ? [slug] : []),
        { ...strip(first), transition: keptTransition('dip-to-black', COLD_DIP_SEC) },
        ...rest
      ])
      if (!slug || !op.slug) return made
      const call = { kind: 'end-card', from: slug.id, to: `${slug.id}.end`, text: [op.slug.title.trim()], style: 'slug' }
      return motionCut(addMotion(made, call, motionContext(made, ctx)))
    }

    case 'insert': {
      const beat = buildBeat(op.beat, nextBeatId(cut), ctx)
      const beats = [...cut.beats]
      beats.splice(Math.min(op.to, beats.length), 0, beat)
      return withBeats(cut, beats)
    }

    case 'captions': {
      // A burned-in look comes with its own words a page (tech-split's one at a time as said), as it comes with its
      // own size and colour, unless the op names how many; a drawn look (pop, hierarchy) keeps the cut's.
      const look = op.set.preset !== cut.captions.preset && op.set.wordsPerScreen === undefined
      const own = look ? CAPTION_PRESETS.find((p) => p.id === op.set.preset)?.style.wordsPerGroup : undefined
      return { ...cut, captions: { ...cut.captions, ...op.set, ...(own ? { wordsPerScreen: own } : {}) } }
    }

    case 'tighten':
      return { ...cut, tighten: op.set, beats: cut.beats.map((beat) => tightJoins(beat, cut.tighten, op.set)) }

    case 'aspect':
      return { ...cut, aspect: op.aspect }

    case 'loudness':
      return { ...cut, loudness: op.lufs }

    case 'transition': {
      const targets = op.beats.map((id) => findBeat(cut, id))
      // Nothing comes before the first beat, so nothing can transition into
      // it; the whole video fades in instead.
      const into = targets.filter((i) => i > 0)
      if (op.kind !== 'cut' && into.length === 0) {
        throw new OpError(`Nothing comes before ${cut.beats[targets[0]].id}, so it can only fade in. Use a fade.`)
      }
      const beats = [...cut.beats]
      for (const i of op.kind === 'cut' ? targets : into) {
        // A beat comes in one way: a transition replaces a J or L cut.
        const { transition: _old, splitEdit: _split, ...beat } = beats[i]
        beats[i] =
          op.kind === 'cut'
            ? { ...beat, ...(beats[i].splitEdit ? { splitEdit: beats[i].splitEdit } : {}) }
            : { ...beat, transition: keptTransition(op.kind, op.sec ?? TRANSITION_INFO[op.kind].defaultSec) }
      }
      return { ...cut, beats }
    }

    case 'speed': {
      const targets = op.beats.map((id) => findBeat(cut, id))
      const beats = [...cut.beats]
      const still = Math.abs(op.speed - 1) < 1e-6 && !(op.ramp && (op.ramp.inSec > 0 || op.ramp.outSec > 0))
      for (const i of targets) {
        const t = beats[i].treatment
        // A beat showing a cutaway speeds the cutaway: the voice under it keeps its pace.
        const of = op.of ?? (t.broll && t.frame !== 'speaker' ? 'cutaway' : 'beat')
        if (of === 'cutaway') {
          if (!t.broll) throw new OpError(`${beats[i].id} shows no cutaway to change the speed of.`)
          const { speed: _s, ramp: _r, ...broll } = t.broll
          beats[i] = {
            ...beats[i],
            treatment: { ...t, broll: still ? broll : { ...broll, speed: op.speed, ramp: op.ramp ?? null } }
          }
        } else {
          const { speed: _s, ramp: _r, ...rest } = t
          beats[i] = { ...beats[i], treatment: still ? rest : { ...rest, speed: op.speed, ramp: op.ramp ?? null } }
        }
      }
      return { ...cut, beats }
    }

    case 'freeze': {
      const i = findBeat(cut, op.beat)
      const beat = cut.beats[i]
      if (op.sec > 0) {
        const p = ctx.index.pos.get(op.word)
        if (beat.from === null || beat.to === null || p === undefined) {
          throw new OpError(`${op.word} is not a word in ${beat.id}.`)
        }
        const [a, b] = beatRange(ctx, beat)
        if (p < a || p > b) throw new OpError(`${op.word} is not a word in ${beat.id}.`)
        if (cut.removed.includes(op.word)) throw new OpError(`${op.word} is struck, so there is nothing to freeze on.`)
      }
      const { freeze: _f, ...rest } = beat.treatment
      const beats = [...cut.beats]
      beats[i] = {
        ...beat,
        treatment: op.sec > 0 ? { ...rest, freeze: { word: op.word, sec: Math.max(0.1, op.sec) } } : rest
      }
      return { ...cut, beats }
    }

    case 'reverse': {
      const targets = op.beats.map((id) => findBeat(cut, id))
      const beats = [...cut.beats]
      for (const i of targets) {
        const t = beats[i].treatment
        // Like speed: a beat showing a cutaway reverses the cutaway, not the voice under it.
        const of = op.of ?? (t.broll && t.frame !== 'speaker' ? 'cutaway' : 'beat')
        if (of === 'cutaway') {
          if (!t.broll) throw new OpError(`${beats[i].id} shows no cutaway to play backwards.`)
          const { reverse: _r, ...broll } = t.broll
          beats[i] = { ...beats[i], treatment: { ...t, broll: op.on ? { ...broll, reverse: true } : broll } }
        } else {
          const { reverse: _r, ...rest } = t
          beats[i] = { ...beats[i], treatment: op.on ? { ...rest, reverse: true } : rest }
        }
      }
      return { ...cut, beats }
    }

    case 'camera': {
      const targets = op.beats.map((id) => findBeat(cut, id))
      const beats = [...cut.beats]
      for (const i of targets) {
        const beat = beats[i]
        const t = beat.treatment
        if (op.move?.word) {
          // A punch-in or a shake lands on a word the beat plays.
          const p = ctx.index.pos.get(op.move.word)
          const [a, b] = beat.from !== null && beat.to !== null ? beatRange(ctx, beat) : [-1, -2]
          if (p === undefined || p < a || p > b) throw new OpError(`${op.move.word} is not a word in ${beat.id}.`)
        }
        // Like speed: a beat showing a cutaway moves over the cutaway.
        const of = op.of ?? (t.broll && t.frame !== 'speaker' ? 'cutaway' : 'beat')
        if (of === 'cutaway') {
          if (!t.broll) throw new OpError(`${beat.id} shows no cutaway to move over.`)
          if (t.frame === 'card' && op.move)
            throw new OpError(`${beat.id} shows its picture on a card, which stays still.`)
          const { camera: _c, ...broll } = t.broll
          beats[i] = { ...beat, treatment: { ...t, broll: op.move ? { ...broll, camera: op.move } : broll } }
        } else {
          const { camera: _c, ...rest } = t
          beats[i] = { ...beat, treatment: op.move ? { ...rest, camera: ownPunch(op.move, cut, beat, ctx) } : rest }
        }
      }
      return { ...cut, beats }
    }

    case 'jcut':
    case 'lcut': {
      const targets = op.beats.map((id) => findBeat(cut, id))
      const into = targets.filter((i) => i > 0)
      if (op.sec > 0 && into.length === 0) {
        throw new OpError(`Nothing comes before ${cut.beats[targets[0]].id}, so its sound and picture start together.`)
      }
      const beats = [...cut.beats]
      for (const i of op.sec > 0 ? into : targets) {
        // A J or L cut replaces a transition: the edit is one or the other.
        const { transition: _old, splitEdit: _split, ...beat } = beats[i]
        beats[i] =
          op.sec > 0
            ? { ...beat, splitEdit: { kind: op.op === 'jcut' ? 'j' : 'l', sec: Math.max(MIN_TRANSITION_SEC, op.sec) } }
            : { ...beat, ...(beats[i].transition ? { transition: beats[i].transition } : {}) }
      }
      return { ...cut, beats }
    }

    case 'sfx': {
      const targets = op.beats.map((id) => findBeat(cut, id))
      const add = op.add
      if (add?.word) {
        if (targets.length !== 1) throw new OpError('A sound on a word belongs to one beat; name only that beat.')
        const beat = cut.beats[targets[0]]
        const p = ctx.index.pos.get(add.word)
        const inside =
          beat.from !== null && p !== undefined && p >= beatRange(ctx, beat)[0] && p <= beatRange(ctx, beat)[1]
        if (!inside) throw new OpError(`${add.word} is not a word in ${beat.id}.`)
      }
      const beats = [...cut.beats]
      for (const t of targets) {
        const { sfx: was, ...rest } = beats[t]
        if (add === null) {
          const kept = op.graphics ? (was ?? []).filter((e) => !e.motion) : []
          beats[t] = kept.length ? { ...rest, sfx: kept } : rest
          continue
        }
        // The same sound on the same moment is replaced, so adding it again changes it.
        const at = (e: Sfx): string => `${e.word ?? ''}@${e.offsetSec ?? 0}`
        const same = (e: Sfx): boolean => at(e) === at(add) && (e.kind ?? e.path) === (add.kind ?? add.path)
        const next = [...(was ?? []).filter((e) => !same(e)), add]
        if (next.length > 12) throw new OpError(`${beats[t].id} has as many sounds as a beat can hold.`)
        beats[t] = { ...rest, sfx: next }
      }
      return { ...cut, beats }
    }

    case 'sync': {
      const camera = ctx.sources.get(op.source)
      if (!camera) throw new OpError(`There is no recording ${op.source}.`)
      const others = (cut.angles ?? []).filter((a) => a.source !== op.source || (op.of !== null && a.of !== op.of))
      if (op.of === null) {
        // The camera leaves the edit, and every beat that showed it shows its own recording again.
        const beats = cut.beats.map((b) => {
          if (b.treatment.angle?.source !== op.source) return b
          const { angle: _a, ...treatment } = b.treatment
          return { ...b, treatment }
        })
        const { angles: _was, ...rest } = cut
        return others.length ? { ...rest, beats, angles: others } : { ...rest, beats }
      }
      if (op.of === op.source) throw new OpError('A recording cannot be another camera of itself.')
      if (!ctx.sources.has(op.of)) throw new OpError(`There is no recording ${op.of}.`)
      const was = (cut.angles ?? []).find((a) => a.source === op.source && a.of === op.of)
      const offsetSec = op.offsetSec ?? was?.offsetSec ?? 0
      return { ...cut, angles: [...others, { source: op.source, of: op.of, offsetSec }] }
    }

    case 'reframe': {
      const { reframe: _was, ...rest } = cut
      return op.on ? { ...rest, reframe: true } : rest
    }
    case 'respell': {
      const word = ctx.index.words[ctx.index.pos.get(op.word) ?? -1]
      if (!word) throw new OpError(`There is no word ${op.word}.`)
      const { [op.word]: _was, ...rest } = cut.spelled ?? {}
      // Set back to what was heard, it is no longer a correction.
      const spelled = op.text === word.text ? rest : { ...rest, [op.word]: op.text }
      if (Object.keys(spelled).length === 0) {
        const { spelled: _old, ...without } = cut
        return without
      }
      return { ...cut, spelled }
    }

    case 'punch-jumps': {
      if (cut.punchJumps === op.on) return cut
      return { ...cut, punchJumps: op.on }
    }

    case 'operator': {
      const { operator: _was, ...rest } = cut
      return op.set ? { ...rest, operator: op.set } : rest
    }

    case 'loop': {
      // A loop plays round on a phone; a wide video does not (edit/loop).
      if (op.set && cut.aspect !== 'vertical') throw new OpError('A loop is for a Short: a wide video does not play round.')
      const { loop: _was, ...rest } = cut
      return op.set ? { ...rest, loop: op.set } : rest
    }

    case 'opener': {
      const first = cut.beats[0]
      if (!first) throw new OpError('There is nothing to open on.')
      const t = first.treatment
      if (t.frame !== 'speaker' || t.grid || (t.angle && t.angle.source))
        throw new OpError(`${first.id} is not the speaker's own picture, so it cannot open stacked.`)
      // About the first 2.5 s, split off at the word that starts nearest then (theirs go full frame at 2.4 to 2.6 s),
      // keeping at least 1.2 s stacked and leaving the rest of the beat more than a beat's worth.
      const want = op.sec ?? OPENER_SEC
      let made = cut
      if (first.from !== null && first.to !== null) {
        const r = resolveCut(cut, ctx.index.words, [...ctx.sources.values()])
        const own = r.words.filter((w) => w.beat === first.id)
        const ends = r.beats.find((b) => b.id === first.id)?.outEnd ?? 0
        // The cut lands the padding before the word.
        const cutAt = (w: (typeof own)[number]): number => w.outStart - first.padIn
        let at: (typeof own)[number] | null = null
        for (const w of own.slice(1))
          if (cutAt(w) >= 1.2 && (!at || Math.abs(cutAt(w) - want) < Math.abs(cutAt(at) - want))) at = w
        if (at && ends - at.outStart > 0.6) made = step(made, { op: 'split', beat: first.id, at: at.id }, ctx)
      }
      const head = made.beats[0]
      const beats = [...made.beats]
      beats[0] = { ...head, treatment: { ...head.treatment, frame: 'split', broll: op.picture, captions: false } }
      const stacked = withBeats(made, beats)
      const call = { kind: 'opener', from: head.id, to: `${head.id}.end`, text: op.title, style: op.look ?? 'block' }
      return motionCut(addMotion(stacked, call, motionContext(stacked, ctx)))
    }

    case 'brand':
      return { ...cut, brand: op.id }

    case 'box': {
      const { box: _was, ...rest } = cut
      return op.set ? { ...rest, box: op.set } : rest
    }

    case 'stack': {
      const { stack: _was, ...rest } = cut
      return op.set ? { ...rest, stack: op.set } : rest
    }

    case 'stage': {
      const { stage: was, ...rest } = cut
      // Its words come with it, and go back to the plain ones when it goes.
      if (op.set) return { ...rest, stage: op.set, captions: { ...cut.captions, on: true, preset: STAGE_CAPTIONS } }
      return was ? { ...rest, captions: { ...cut.captions, preset: DEFAULT_CAPTIONS.preset } } : rest
    }

    case 'fill':
      // Said outright, auto too: a cut that says nothing was made before the fill, and is cropped.
      return fillMode(cut) === op.mode ? cut : { ...cut, fill: op.mode }

    case 'framing': {
      const beats = [...cut.beats]
      for (const i of op.beats.map((id) => findBeat(cut, id))) {
        const { framing: _was, ...treatment } = beats[i].treatment
        beats[i] = { ...beats[i], treatment: op.x === null ? treatment : { ...treatment, framing: op.x } }
      }
      return { ...cut, beats }
    }

    case 'angle': {
      const targets = op.beats.map((id) => findBeat(cut, id))
      const beats = [...cut.beats]
      for (const i of targets) {
        const beat = beats[i]
        const { angle: was, ...treatment } = beat.treatment
        if (op.source === null) {
          beats[i] = { ...beat, treatment }
          continue
        }
        if (!(cut.angles ?? []).some((a) => a.source === op.source && a.of === beat.source)) {
          throw new OpError(`${op.source} is not lined up as a camera of ${beat.id}'s recording.`)
        }
        const layout = op.layout ?? (was?.source === op.source ? was.layout : 'full')
        beats[i] = { ...beat, treatment: { ...treatment, angle: { source: op.source, layout } } }
      }
      return { ...cut, beats }
    }

    case 'chapters': {
      const { chapters: _was, ...rest } = cut
      if (op.set === null || op.set.length === 0) return rest
      const ids = new Set(cut.beats.map((b) => b.id))
      const missing = op.set.find((c) => !ids.has(c.beat))
      if (missing) throw new OpError(`${missing.beat} is not a beat in this cut.`)
      // One chapter per beat, the later naming winning, in the cut's order.
      const byBeat = new Map(op.set.map((c) => [c.beat, { beat: c.beat, title: c.title.trim() }]))
      return { ...rest, chapters: cut.beats.filter((b) => byBeat.has(b.id)).map((b) => byBeat.get(b.id)!) }
    }

    case 'look': {
      const { look: _was, ...rest } = cut
      const look = mergeLook(cut.look, op.set, op.replace)
      return look ? { ...rest, look } : rest
    }

    case 'direction': {
      const { direction: was, ...rest } = cut
      return op.set ? { ...rest, direction: { ...was, ...op.set } } : rest
    }

    case 'voice': {
      const { voice: _v, ...rest } = cut
      const room = op.room ?? cut.voice?.room ?? false
      return op.polish > 0 || room ? { ...rest, voice: { polish: op.polish, ...(room ? { room: true } : {}) } } : rest
    }

    case 'music': {
      if (op.set === null) return { ...cut, music: null }
      const was = cut.music ?? null
      if (!was && !op.set.path) throw new OpError('There is no music yet. Choose a track for the bed first.')
      // A new track brings its own beats, length and loudness, or none.
      const fresh = !!op.set.path && op.set.path !== was?.path
      const base =
        was && !fresh ? was : { ...DEFAULT_MUSIC, ...(was ? pickLevels(was) : {}), path: op.set.path as string }
      return { ...cut, music: MusicSchema.parse({ ...base, ...op.set }) }
    }

    case 'music-stop': {
      const music = cut.music
      if (!music) throw new OpError('There is no music to stop. Put a bed in first.')
      const a = ctx.index.pos.get(op.from)
      const b = ctx.index.pos.get(op.to)
      if (a === undefined) throw new OpError(`${op.from} is not a word.`)
      if (b === undefined) throw new OpError(`${op.to} is not a word.`)
      const [lo, hi] = a <= b ? [a, b] : [b, a]
      const touches = (s: BedStop): boolean => {
        const x = ctx.index.pos.get(s.from) ?? -1
        const y = ctx.index.pos.get(s.to) ?? -1
        return Math.min(x, y) <= hi && Math.max(x, y) >= lo
      }
      const kept = (music.stops ?? []).filter((s) => !touches(s))
      const { stops: _was, ...rest } = music
      if (op.off) return { ...cut, music: kept.length ? { ...rest, stops: kept } : rest }
      const first = ctx.index.words[lo]
      const last = ctx.index.words[hi]
      if (first.source !== last.source || last.endSec - first.startSec > MAX_STOP_WORDS_SEC)
        throw new OpError('A dead stop holds the music for a line: name its first and last word.')
      if (kept.length >= 60) throw new OpError('The music has as many stops as it can hold.')
      return { ...cut, music: { ...rest, stops: [...kept, { from: first.id, to: last.id }] } }
    }

    case 'music-section': {
      const music = cut.music
      if (!music) throw new OpError('There is no music to change. Put a bed in first.')
      findBeat(cut, op.beat)
      const kept = (music.sections ?? []).filter((s) => s.beat !== op.beat)
      const { sections: _was, ...rest } = music
      if (op.off) return { ...cut, music: kept.length ? { ...rest, sections: kept } : rest }
      if (kept.length >= 40) throw new OpError('The music has as many sections as it can hold.')
      const section = { beat: op.beat, ...(op.db ? { db: op.db } : {}), ...(op.track ? { track: op.track } : {}) }
      return { ...cut, music: { ...rest, sections: [...kept, section] } }
    }

    case 'fade': {
      const was = cut.fade ?? { inSec: 0, outSec: 0, color: 'black' as const }
      const blur = op.blurInSec ?? was.blurInSec ?? 0
      const fade = {
        inSec: op.inSec ?? was.inSec,
        outSec: op.outSec ?? was.outSec,
        color: op.color ?? was.color,
        ...(blur > 0 ? { blurInSec: blur } : {})
      }
      return { ...cut, fade: fade.inSec > 0 || fade.outSec > 0 || blur > 0 ? fade : null }
    }

    // Graphics over the picture. The checks and the merging live in shared/motion.
    case 'motion-add': {
      const { op: _op, ...call } = op
      return motionCut(addMotion(cut, call, motionContext(cut, ctx)))
    }
    case 'motion-update': {
      const { op: _op, id, ...change } = op
      const next = motionCut(updateMotion(cut, id, change, motionContext(cut, ctx)))
      // A change to when its parts land leaves its sounds off the picture: they go, for /sfx graphics to place again.
      const was = (cut.motion ?? []).find((m) => m.id === id)
      return was && retimes(was, change) ? withoutSoundsFor(next, [id]) : next
    }
    case 'motion-remove':
      return withoutSoundsFor(motionCut(removeMotion(cut, op.ids)), op.ids)
    // Scene effects on the picture. The checks live in shared/fx.
    case 'fx-add': {
      const { op: _op, ...call } = op
      return fxCut(addFx(cut, call, motionContext(cut, ctx)))
    }
    case 'fx-update': {
      const { op: _op, id, ...change } = op
      return fxCut(updateFx(cut, id, change, motionContext(cut, ctx)))
    }
    case 'fx-remove':
      return fxCut(removeFx(cut, op.ids))
    // Layer tracks. The checks live in shared/tracks.
    case 'track-add':
    case 'track-update':
    case 'track-remove':
    case 'clip-add':
    case 'clip-update':
    case 'clip-move':
    case 'clip-trim':
    case 'clip-split':
    case 'clip-remove':
    case 'key-set':
    case 'key-remove':
    case 'clip-expr':
      return tracksCut(
        applyTrackOp(cut, op, {
          ...motionContext(cut, ctx),
          hasMedia: (id) => ctx.sources.has(id) || (ctx.assetIds ? ctx.assetIds.has(id) : true),
          timeline: () => {
            const words = ctx.index.words
            return timelineFor(cut, resolveCut(cut, words, [...ctx.sources.values()]), words)
          }
        })
      )
    // The mixer. The checks live in shared/mix.
    case 'mix':
      return tracksCut(applyMixOp(cut, op))
  }
}

function tracksCut(result: TrackResult): Cut {
  if (!result.ok) throw new OpError(result.reason)
  return result.cut
}

function fxCut(result: FxResult): Cut {
  if (!result.ok) throw new OpError(result.reason)
  return result.cut
}

function motionContext(cut: Cut, ctx: Ctx): MotionOpContext {
  const pictures = ctx.pictures
  const material = ctx.material
  return {
    hasWord: (id) => ctx.index.pos.has(id),
    hasBeat: (id) => cut.beats.some((b) => b.id === id),
    ...(pictures ? { hasPicture: (id: string) => pictures.has(id) } : {}),
    ...(material ? { hasMaterial: (id: string) => material.has(id) } : {})
  }
}

/** A slug's title: the end card on black (motion titles) that a cold open put on one of its own beats. */
function isSlug(m: { kind: string; style: string; from: string }, beats: Set<string>): boolean {
  return m.kind === 'end-card' && m.style === 'slug' && beats.has(m.from)
}

/**
 * The beat a slug plays: `sec` of the recording the conversation starts in, from where it starts, muted and
 * without captions. Its picture is under the title card; what plays is only there to be cut to.
 */
function slugBeat(first: Beat, sec: number, id: string, ctx: Ctx): Beat {
  const source = ctx.sources.get(first.source)
  if (!source) throw new OpError(`There is no recording ${first.source}.`)
  const pos = first.from !== null ? ctx.index.pos.get(first.from) : undefined
  const at = pos !== undefined ? ctx.index.words[pos].startSec : (first.inSec ?? 0)
  const inSec = Math.max(0, Math.min(at, source.durationSec - sec))
  const beat = buildBeat({ source: source.id, inSec, outSec: Math.min(source.durationSec, inSec + sec) }, id, ctx)
  return { ...beat, padIn: 0, padOut: 0, coldOpen: true, treatment: { ...beat.treatment, mute: true, captions: false } }
}

function motionCut(result: MotionResult): Cut {
  if (!result.ok) throw new OpError(result.reason)
  return result.cut
}

/**
 * Whether a change to a graphic moves when its parts land: a new start, end, style or layers, rows that come at other
 * words or are more or fewer, or more or fewer lines. New words in the same rows and lines land as the old ones did.
 */
function retimes(was: MotionItem, change: Partial<MotionItem>): boolean {
  if ([change.from, change.to, change.style, change.layers].some((v) => v !== undefined)) return true
  const items = change.items
  if (items && (items.length !== was.items.length || items.some((r, i) => r.at !== was.items[i].at))) return true
  return !!change.text && change.text.length !== was.text.length
}

/** The cut without the sounds that were placed for these graphics (Sfx.motion). */
function withoutSoundsFor(cut: Cut, ids: string[]): Cut {
  const gone = new Set(ids)
  if (!cut.beats.some((b) => b.sfx?.some((s) => s.motion && gone.has(s.motion)))) return cut
  const beats = cut.beats.map((b) => {
    if (!b.sfx?.some((s) => s.motion && gone.has(s.motion))) return b
    const { sfx, ...rest } = b
    const kept = sfx.filter((s) => !(s.motion && gone.has(s.motion)))
    return kept.length ? { ...rest, sfx: kept } : rest
  })
  return { ...cut, beats }
}

/**
 * How a bed was set to sit, kept when its track is swapped for another: its levels, fades, lifts, where it plays,
 * its sections and its stops.
 */
function pickLevels(
  m: Music
): Pick<
  Music,
  'levelDb' | 'duckDb' | 'fadeInSec' | 'fadeOutSec' | 'openDb' | 'endDb' | 'coldOpenOnly' | 'sections' | 'stops'
> {
  return {
    levelDb: m.levelDb,
    duckDb: m.duckDb,
    fadeInSec: m.fadeInSec,
    fadeOutSec: m.fadeOutSec,
    ...(m.openDb !== undefined ? { openDb: m.openDb } : {}),
    ...(m.endDb !== undefined ? { endDb: m.endDb } : {}),
    ...(m.coldOpenOnly !== undefined ? { coldOpenOnly: m.coldOpenOnly } : {}),
    // Its sections and stops belong to the edit's lines and beats, not to the track: a new track keeps them.
    ...(m.sections?.length ? { sections: m.sections } : {}),
    ...(m.stops?.length ? { stops: m.stops } : {})
  }
}

/**
 * A punch-in under the edit's camera (edit/operator) takes its punch: how close and how long, on the punch curve,
 * unless the move says so itself. Any other move is kept as it is.
 */
function ownPunch(move: Camera, cut: Cut, beat: Beat, ctx: Ctx): Camera {
  const punch = cut.operator?.punch
  if (move.kind !== 'punch-in' || !punch) return move
  const own: Camera = { ...move, zoom: move.zoom ?? punch.zoom, sec: move.sec ?? punch.sec, ease: move.ease ?? 'punch' }
  if (move.to || move.from) return own
  // About the top of the speaker's face, as on the word it lands on (or where the beat starts).
  const source = ctx.sources.get(beat.source)
  const at = move.word ? ctx.index.pos.get(move.word) : beat.from ? ctx.index.pos.get(beat.from) : undefined
  const word = at !== undefined ? ctx.index.words[at] : undefined
  const srcSec = word ? word.startSec : (beat.inSec ?? 0)
  const aim = source ? punchAim(cut, source, srcSec, own.zoom ?? punch.zoom) : null
  return aim ? { ...own, ...aim } : own
}

function findBeat(cut: Cut, id: string): number {
  const i = cut.beats.findIndex((b) => b.id === id)
  if (i < 0) throw new OpError(`There is no beat ${id}.`)
  return i
}

function wordRange(ctx: Ctx, from: string, to: string): [number, number] {
  const a = ctx.index.pos.get(from)
  const b = ctx.index.pos.get(to)
  if (a === undefined) throw new OpError(`There is no word ${from}.`)
  if (b === undefined) throw new OpError(`There is no word ${to}.`)
  if (a > b) throw new OpError(`${from} comes after ${to}.`)
  if (ctx.index.words[a].source !== ctx.index.words[b].source) {
    throw new OpError(`${from} and ${to} are in different recordings.`)
  }
  return [a, b]
}

function beatRange(ctx: Ctx, beat: Beat): [number, number] {
  return wordRange(ctx, beat.from as string, beat.to as string)
}

/**
 * The highest beat number a cut has given: the one it keeps (Cut.lastBeat), or the highest of its own beats
 * when it keeps none or they run past it.
 */
export function highestBeat(cut: Pick<Cut, 'beats' | 'lastBeat'>): number {
  let max = cut.lastBeat ?? 0
  for (const b of cut.beats) {
    const n = /^b(\d+)$/.exec(b.id)
    if (n) max = Math.max(max, Number(n[1]))
  }
  return max
}

/**
 * b1, b2, ... continuing after the highest number the edit has given, beats since cut out included, so a new
 * beat never takes the id of one that notes, graphics or earlier versions still name.
 */
export function nextBeatId(cut: Cut): string {
  return `b${highestBeat(cut) + 1}`
}

/**
 * The cut playing these beats in place of its own, still knowing the highest beat number it has given
 * (Cut.lastBeat) once that beat is no longer among them. A cut that has never lost its highest beat says
 * nothing, as before, so it serialises as it always did.
 */
function withBeats(cut: Cut, beats: Beat[]): Cut {
  const shown = highestBeat({ beats })
  const given = Math.max(highestBeat(cut), shown)
  return given > shown || cut.lastBeat !== undefined ? { ...cut, beats, lastBeat: given } : { ...cut, beats }
}

function buildBeat(input: BeatInput, id: string, ctx: Ctx): Beat {
  const source = ctx.sources.get(input.source)
  if (!source) throw new OpError(`There is no recording ${input.source}.`)
  const treatment = { ...DEFAULT_TREATMENT, ...input.treatment }
  const from = input.from ?? null
  const to = input.to ?? null

  if (from !== null || to !== null) {
    if (from === null || to === null) throw new OpError('A beat made of words needs both a first and a last word.')
    const [a] = wordRange(ctx, from, to)
    if (ctx.index.words[a].source !== source.id) throw new OpError(`${from} is not in ${source.id}.`)
    return {
      id,
      source: source.id,
      from,
      to,
      inSec: null,
      outSec: null,
      padIn: DEFAULT_PAD_IN,
      padOut: DEFAULT_PAD_OUT,
      treatment
    }
  }

  const inSec = input.inSec ?? null
  const outSec = input.outSec ?? null
  if (inSec === null || outSec === null || outSec <= inSec) {
    throw new OpError('A beat without words needs a start and an end, the end after the start.')
  }
  if (inSec >= source.durationSec) throw new OpError(`${source.id} is only ${source.durationSec.toFixed(1)} s long.`)
  return {
    id,
    source: source.id,
    from: null,
    to: null,
    inSec,
    outSec: Math.min(outSec, source.durationSec),
    padIn: 0,
    padOut: 0,
    treatment
  }
}

/**
 * Problems that would make a cut play wrongly, as sentences. Empty means
 * sound. Run on anything loaded from disk or proposed from outside.
 */
export function checkCut(cut: Cut, context: OpContext): string[] {
  const ctx = makeCtx(context)
  const problems: string[] = []
  const seen = new Set<string>()
  for (const beat of cut.beats) {
    if (seen.has(beat.id)) problems.push(`${beat.id} appears twice.`)
    seen.add(beat.id)
    if (!ctx.sources.has(beat.source)) problems.push(`${beat.id} points at a missing recording.`)
    if (beat.from !== null || beat.to !== null) {
      try {
        const [a] = beatRange(ctx, beat)
        if (ctx.index.words[a].source !== beat.source) problems.push(`${beat.id}'s words are from another recording.`)
      } catch (e) {
        problems.push(`${beat.id}: ${(e as Error).message}`)
      }
    } else if (beat.inSec === null || beat.outSec === null || beat.outSec <= beat.inSec) {
      problems.push(`${beat.id} has neither words nor a start and end.`)
    }
    const big = beat.treatment.bigWord
    if (big !== null && !ctx.index.pos.has(big)) problems.push(`${beat.id}'s big word ${big} does not exist.`)
  }
  const graphics = new Set<string>()
  for (const m of cut.motion ?? []) {
    if (graphics.has(m.id)) problems.push(`Graphic ${m.id} appears twice.`)
    graphics.add(m.id)
  }
  return problems
}
