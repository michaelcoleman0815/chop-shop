import { beatsFromWords, commit, currentCut, wordsFromTranscript } from '../edit/doc'
import { JUMP_PUNCH } from '../edit/punch'
import { resolveCut } from '../edit/resolve'
import type { Stack } from '../edit/stack'
import {
  DEFAULT_CAPTIONS,
  DEFAULT_LOUDNESS,
  type Beat,
  type CaptionSpec,
  type Cut,
  type EditDoc,
  type Op,
  type Source
} from '../edit/schema'
import { describePlan } from '../presets/plan'
import { captionStyleFor } from '../subtitles'
import type { ClipLook, ClipProfile } from './profile'
import { lightOn, looksFor, type ClipPage } from './turns'
import { mergeLook, type Look } from '../edit/look'
import { restartsIn } from './restarts'
import type { TimedWord } from './sentences'

/**
 * A clip as an edit: the recording it comes from, only the moment's words,
 * and two versions, so it opens in the editor like any edit and Undo goes
 * back to the moment as it was said.
 *
 * v1 is the moment as it was said, split into beats. Pauses the kind of
 * recording keeps stay whole between beats (a prayer's, up to 1.5 s), and
 * so does laughter in a pause, however long; longer quiet is cut back to
 * the words, as any edit's beats are.
 *
 * v2 makes it a finished short: vertical 9:16, following the speaker when
 * the recording knows where they are, captions in the brand's style, and
 * tightened the way the cutting profile tightens. Where the kind of clip
 * asks for it, the lines the speaker broke off and began again are struck
 * (shared/clipping/restarts): crossed out in the script, so one is a click
 * from coming back.
 */

export interface ClipDocInput {
  id: string
  title: string
  /** The whole recording; its id in the clip's edit is always s1. */
  source: Omit<Source, 'id'>
  /** The clip's words, on the recording's clock. */
  words: TimedWord[]
  profile: ClipProfile
  /** Laughter in the recording, on its clock, from the audio map. */
  laughter?: { startSec: number; endSec: number }[]
  /** The brand's caption choices, over a short's two words at chest height. */
  captions?: Partial<CaptionSpec>
  /** Follow the speaker: the source knows where they are. */
  reframe?: boolean
  /** How long the clip runs on past its last word: the laugh at a punchline, kept whole. */
  tailSec?: number
  /** The bed under it, where the kind of clip has one: a pad made for it (main/pads), with its facts. */
  music?: { path: string; durationSec?: number; lufs?: number | null; mood?: string }
  /** Its turn among the looks it may wear (clipping/turns turnsFor). */
  variant?: number
  /** What is on its picture that a page has to work round, where this computer can make one; absent, it wears a plain look. */
  page?: ClipPage | null
  /**
   * How far down the recording's picture the speaker's chin is, as a share of its height, so a look whose words
   * would land on their face in a close shot gives way to one that keeps off it. Null where no face was found.
   */
  chin?: number | null
  /** How tall the speaker's face is in the recording, as a share of its height; null where none was found. */
  face?: number | null
  /** What takes the stage's light off the speaker's face (shared/clipping/skin), on top of the look's own grade. */
  light?: Look | null
  /** How long nobody speaks after the last word, for a clip that holds a beat at its end. */
  quietSec?: number
  /** The line that hooks a stranger, for a look that puts one on screen. */
  hook?: string
  /**
   * A stream's camera over its game (edit/stack), where one was found in its box: the clip is then a streamer's
   * own Short, the camera across the top, the game under it and the hook said once at the join.
   */
  stack?: Stack | null
  at?: string
}

/** Kept quiet up to this long is held by the beats' own padding; longer laughter is a beat of its own. */
const PAD_REACH = 1.8

/** The cutting profile a clip's edit asks for, so /tighten and /all on it cut the same way. */
const CUTTING: Record<ClipProfile['id'], string | undefined> = {
  church: 'church',
  podcast: 'podcast',
  livestream: 'livestream',
  talk: undefined
}

function laughIn(laughter: ClipDocInput['laughter'], a: number, b: number): boolean {
  return (laughter ?? []).some((l) => Math.min(b, l.endSec) - Math.max(a, l.startSec) >= Math.min(0.3, (b - a) / 2))
}

/** The beats of a clip, with the pauses and laughter its kind of recording keeps held between them. */
function clipBeats(input: ClipDocInput, words: ReturnType<typeof wordsFromTranscript>): Beat[] {
  const beats = beatsFromWords(words, 's1')
  const byId = new Map(words.map((w) => [w.id, w]))
  const out: Beat[] = []
  beats.forEach((beat, i) => {
    out.push(beat)
    const next = beats[i + 1]
    if (!next || !beat.to || !next.from) return
    const last = byId.get(beat.to)
    const first = byId.get(next.from)
    if (!last || !first) return
    const gap = first.startSec - last.endSec
    const laugh = input.profile.keepsLaughter && laughIn(input.laughter, last.endSec, first.startSec)
    if (!laugh && gap > input.profile.keepPauseSec) {
      // A pause too long to keep comes down to what tightening leaves of one inside a sentence.
      const left = input.profile.tighten?.padSec ?? 0
      beat.padOut = Math.max(beat.padOut, left)
      next.padIn = Math.max(next.padIn, left)
      return
    }
    if (gap <= PAD_REACH) {
      // Each side pads halfway into the pause; where they meet, the pause plays whole.
      const half = Math.min(1, gap / 2 + 0.02)
      beat.padOut = Math.max(beat.padOut, half)
      next.padIn = Math.max(next.padIn, half)
    } else {
      // Laughter longer than the padding reaches: a beat of its own, held as it was.
      out.push({
        id: 'held',
        source: 's1',
        from: null,
        to: null,
        inSec: last.endSec,
        outSec: first.startSec,
        padIn: 0,
        padOut: 0,
        treatment: { ...beat.treatment, zoom: 1, bigWord: null, broll: null }
      })
    }
  })
  // The laugh at the last line, when the clip ends a beat after its punchline.
  const end = words[words.length - 1]
  const tail = input.tailSec ?? 0
  if (end && tail > 0.2 && laughIn(input.laughter, end.endSec, end.endSec + tail)) {
    const last = out[out.length - 1]
    out.push({
      id: 'held',
      source: 's1',
      from: null,
      to: null,
      inSec: end.endSec,
      outSec: Math.min(input.source.durationSec, end.endSec + tail),
      padIn: 0,
      padOut: 0,
      treatment: { ...last.treatment, zoom: 1, bigWord: null, broll: null }
    })
  }
  // The last word heard out, and a beat after it.
  const close = out[out.length - 1]
  if (close?.to && input.profile.endSec)
    close.padOut = Math.max(close.padOut, Math.min(input.profile.endSec, Math.max(0, (input.quietSec ?? input.profile.endSec) - 0.06)))
  out.forEach((b, i) => (b.id = `b${i + 1}`))
  return out
}

/** How close a clip's frame goes: its look's own, or as close as brings the speaker's face to the size asked for. */
export function zoomFor(input: Pick<ClipDocInput, 'profile' | 'face'>, look: ClipLook | null): number {
  const zoom = look?.zoom ?? input.profile.zoom ?? 1
  if (typeof zoom === 'number') return zoom
  // Hundredths, so two clips of one sermon a hair apart are framed the same.
  return input.face ? Math.round(Math.min(zoom.most, Math.max(1, zoom.face / input.face)) * 100) / 100 : 1
}

/** Whether a look's words, in a vertical frame, start below a chin this far down the recording's picture. */
function keepsOff(look: ClipLook, chin: number, close: number, zoomAt = 0.5): boolean {
  const zoom = Math.max(1, close)
  const inPicture = (chin - (look.zoomAt ?? zoomAt) * (1 - 1 / zoom)) * zoom
  const spec = { ...DEFAULT_CAPTIONS, ...look.captions }
  const style = captionStyleFor(spec, 1080, null, 1920)
  const lines = Math.ceil(spec.wordsPerScreen / 3)
  // With a little air under it: words touching a chin read as on the face.
  const top = style.positionFrac - (lines * style.fontSizePx * (style.keyScale ?? 1) * 1.25) / 1920 - 0.01
  return top >= inPicture
}

/**
 * A clip's turn among the looks its kind takes, by its place in the set; null for a kind with one look. A look
 * whose words would cover the speaker's face sets them as far down the chest as clears it, and otherwise the next
 * look that keeps off it takes the turn: a close shot fills the frame down to where the big single words go.
 */
function turnOf(input: Pick<ClipDocInput, 'profile' | 'variant' | 'chin' | 'face' | 'page'>): ClipLook | null {
  const looks = looksFor(input.profile, input.page)
  if (looks.length === 0) return null
  const at = (k: number): ClipLook => looks[((k % looks.length) + looks.length) % looks.length]
  const own = at(input.variant ?? 0)
  const chin = input.chin
  // A page lays its own words round the face it is given.
  if (own.stage || chin === null || chin === undefined) return own
  for (let k = 0; k < looks.length; k++) {
    const look = at((input.variant ?? 0) + k)
    // As close as the frame goes where it hides a join.
    const close = Math.max(1, zoomFor(input, look)) * (input.profile.hidesJoins ? JUMP_PUNCH : 1)
    if (keepsOff(look, chin, close, input.profile.zoomAt)) return look
    if (look.captions.position !== 'middle') continue
    for (const position of ['chest', 'bottom'] as const) {
      const lower: ClipLook = { ...look, captions: { ...look.captions, position } }
      if (keepsOff(lower, chin, close, input.profile.zoomAt)) return lower
    }
  }
  return own
}

/** How each caption look reads, in plain words. */
const CAPTIONS_SAY: Record<string, string> = {
  sermon: 'captions three words at a time',
  'sermon-red': 'captions three words at a time',
  'sermon-box': 'captions three words at a time under the picture',
  'sermon-quiet': 'small lower-case captions',
  'sermon-word': 'one word at a time',
  'sermon-word-tall': 'one tall word at a time',
  'sermon-build': 'the sentence building as it is said',
  'sermon-serif': 'one word at a time in a serif',
  'film-word': 'one heavy word at a time',
  whisper: 'one small italic word at a time',
  'stage-caps': 'small capitals a word or two at a time',
  'wide-caps': 'wide capitals a word or two at a time',
  'serif-caps': 'serif capitals a word or two at a time',
  editorial: 'lines that fill in word by word'
}

/**
 * What the person reads about a finished clip: its look in a sentence, the way an editor would say it, not a
 * list of settings ("exposure -0.5, contrast +0.25"). Null for a kind of clip without looks, which says its ops.
 */
export function clipSummary(
  input: Pick<ClipDocInput, 'profile' | 'variant' | 'hook' | 'music' | 'captions' | 'page'>,
  keyed: boolean,
  /** Lines broken off and begun again, struck. */
  restarts = 0
): string | null {
  const turn = turnOf(input)
  if (!turn) return null
  const parts = [turn.says]
  const hook = input.hook?.trim()
  if (turn.hook && hook) parts.push(turn.hook.style === 'card' ? `opening on a “${hook}” card` : `with “${hook}” above it`)
  const preset = String((input.captions?.preset ?? turn.captions.preset) || '')
  const captions = CAPTIONS_SAY[preset] ?? 'captions'
  const key = turn.captions.preset === 'sermon-red' ? 'red' : 'yellow'
  // Only the looks that colour the key words say so.
  const colours = ['sermon', 'sermon-red', 'sermon-box', 'sermon-build'].includes(preset)
  // A page's words are what its look says already.
  if (!turn.stage) parts.push(
    keyed && colours
      ? `${captions}, the words leaned on in ${key}`
      : keyed && preset === 'editorial'
        ? `${captions}, the words leaned on in a big italic`
        : captions
  )
  if (restarts > 0) parts.push(restarts === 1 ? 'one false start cut' : `${restarts} false starts cut`)
  if (input.music && input.profile.bed) {
    const mood = input.music.mood === 'tense' || input.music.mood === 'hopeful' ? input.music.mood : 'curious'
    parts.push(`a quiet ${mood === 'curious' ? 'ambient' : mood} bed under the voice`)
  }
  return parts.length === 1 ? `A finished short: ${parts[0]}.` : `A finished short: ${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}.`
}

/** The ops that make a clip a finished short. */
export function finishClipOps(
  input: Pick<ClipDocInput, 'profile' | 'captions' | 'reframe' | 'music' | 'variant' | 'hook' | 'stack' | 'chin' | 'face' | 'light' | 'page'>,
  cut: Cut,
  /** The words the speaker leans on, by id, for a caption look that picks them out. */
  keys: string[] = [],
  /** Lines broken off and begun again, to strike, by their first and last word. */
  restarts: { from: string; to: string }[] = [],
  /** Side stories left out of the moment, the same way. */
  skips: { from: string; to: string }[] = []
): Op[] {
  const ops: Op[] = [...restarts, ...skips].map((r): Op => ({ op: 'strike', from: r.from, to: r.to }))
  // This clip's turn among the looks its kind takes, so no two in a row look alike.
  const turn = turnOf(input)
  if (cut.aspect !== 'vertical') ops.push({ op: 'aspect', aspect: 'vertical' })
  if (input.stack) return [...ops, ...stackedOps(input, input.stack, cut)]
  ops.push({
    op: 'captions',
    // The brand's own look, whole, when it has one; otherwise the look clips of this kind wear.
    set: {
      on: true,
      wordsPerScreen: 2,
      position: 'chest',
      ...(input.captions && Object.keys(input.captions).length > 0
        ? input.captions
        : (turn?.captions ?? input.profile.captions ?? {})),
      ...(keys.length > 0 ? { keys } : {})
    }
  })
  if (input.profile.tighten) ops.push({ op: 'tighten', set: input.profile.tighten })
  if (cut.loudness !== DEFAULT_LOUDNESS) ops.push({ op: 'loudness', lufs: DEFAULT_LOUDNESS })
  if (input.profile.room && !cut.voice?.room) ops.push({ op: 'voice', polish: cut.voice?.polish ?? 0, room: true })
  if (input.reframe) ops.push({ op: 'reframe', on: true })
  // Closer, and graded, where the kind of clip asks for it.
  // Wide wherever words come out of the middle, which leaves room to go closer on the join and back.
  const zoom = input.profile.hidesJoins && skips.length > 0 ? 1 : zoomFor(input, turn)
  const zoomAt = turn?.zoomAt ?? input.profile.zoomAt
  // Where a jump is hidden by going closer, it goes closer from there too, so the head stays in.
  if (zoom > 1.001 || (input.profile.hidesJoins && zoomAt !== undefined))
    ops.push({ op: 'treat', beats: cut.beats.map((b) => b.id), set: { zoom, ...(zoomAt !== undefined ? { zoomAt } : {}) } })
  if (input.profile.hidesJoins) ops.push({ op: 'punch-jumps', on: true })
  const own = turn?.look ?? input.profile.look
  // The stage's light off his face, under the look's own grade.
  const grade = input.light ? mergeLook(input.light, own ?? {}) : own
  if (grade) ops.push({ op: 'look', set: grade, replace: true })
  // Stood on its page, over all of that: what a page has no use for is left off as it is made (main/stage onStage).
  if (turn?.stage) {
    const bars = input.page?.bars ?? []
    ops.push({
      op: 'stage',
      set: { style: turn.stage, light: lightOn(input.light), ...(input.profile.floor ? { floor: input.profile.floor } : {}), ...(bars.length > 0 ? { bars } : {}) }
    })
  }
  // In from a flash of white, out to black, where the look has it.
  if (turn?.fade) ops.push({ op: 'fade', ...turn.fade })
  // The hook on screen, where the look has one and there are words for it.
  const hook = input.hook?.trim()
  if (turn?.hook && hook) {
    ops.push({
      op: 'motion-add',
      kind: 'banner',
      from: 'start',
      to: turn.hook.sec === null ? 'end' : `${turn.hook.sec}s`,
      text: [hook],
      style: turn.hook.style,
      place: turn.hook.place
    } as Op)
  }
  // A sermon's soft bed, where the profile lays one and a pad was made for it.
  const bed = input.profile.bed
  if (bed && input.music) {
    const { path, durationSec, lufs } = input.music
    ops.push({
      op: 'music',
      set: {
        path,
        levelDb: bed.levelDb,
        duckDb: bed.duckDb,
        inSec: 0,
        fadeInSec: 1.5,
        fadeOutSec: 2,
        ...(durationSec ? { durationSec } : {}),
        ...(typeof lufs === 'number' ? { lufs } : {})
      }
    })
  }
  return ops
}

/**
 * A hook as a streamer's own Short says it ("Jynxzi hits no look 1 tap"): in sentence case, not a title's. A
 * word keeps its capital where the clip says it so mid-sentence (a name, a game), and capitals stay capitals
 * ("MVP", "1V5").
 */
export function streamLine(hook: string, words: { text: string }[]): string {
  const named = new Set<string>()
  words.forEach((w, i) => {
    const t = w.text.replace(/[^\p{L}\p{N}'’]/gu, '')
    const after = i > 0 && !/[.!?]$/.test(words[i - 1].text.trim())
    if (after && /^\p{Lu}/u.test(t)) named.add(t.toLowerCase())
  })
  let first = true
  return hook
    .trim()
    .split(/\s+/)
    .map((w) => {
      const bare = w.replace(/[^\p{L}\p{N}'’]/gu, '')
      // Capitals kept, and "I", "I'm", "I'll" as English writes them.
      const keep = (bare.length > 1 && bare === bare.toUpperCase() && /\p{L}/u.test(bare)) || /^I(['’]\p{L}+)?$/u.test(bare)
      const out = first ? w.charAt(0).toUpperCase() + (keep ? w.slice(1) : w.slice(1).toLowerCase()) : keep || named.has(bare.toLowerCase()) ? w : w.toLowerCase()
      first = false
      return out
    })
    .join(' ')
}

/**
 * A streamer's own Short (docs/research/gaming-streaming.md): the camera over the game, one line said once at the
 * join for the whole clip, no running captions and nothing added to the sound, as Jynxzi's and CaseOh's are.
 */
function stackedOps(input: Pick<ClipDocInput, 'profile' | 'hook'>, stack: Stack, cut: Cut): Op[] {
  const ops: Op[] = [{ op: 'stack', set: stack }]
  ops.push({ op: 'captions', set: { on: false } })
  if (input.profile.tighten) ops.push({ op: 'tighten', set: input.profile.tighten })
  if (cut.loudness !== DEFAULT_LOUDNESS) ops.push({ op: 'loudness', lufs: DEFAULT_LOUDNESS })
  const hook = input.hook?.trim()
  if (hook)
    ops.push({
      op: 'motion-add',
      kind: 'banner',
      from: 'start',
      to: 'end',
      text: [hook],
      style: 'stream',
      // Under the strip a game keeps along its top (a score, a timer), as Jynxzi's line sits.
      place: (stack.top + 0.065).toFixed(3)
    } as Op)
  return ops
}

export function clipDoc(input: ClipDocInput): EditDoc {
  const at = input.at ?? new Date().toISOString()
  const source: Source = { ...input.source, id: 's1' }
  const heard = wordsFromTranscript(input.words, 's1')
  // The lines he broke off and began again, for the finished short to strike, each run of them once.
  const struck = input.profile.restarts ? new Set(restartsIn(heard)) : new Set<number>()
  const restarts: { from: string; to: string }[] = []
  for (const i of [...struck].sort((a, b) => a - b)) {
    const last = restarts[restarts.length - 1]
    if (last && last.to === heard[i - 1]?.id) last.to = heard[i].id
    else restarts.push({ from: heard[i].id, to: heard[i].id })
  }
  // And the side stories left out of the moment, which stay in its script for whoever wants one back.
  const aside = new Set(input.words.filter((w) => w.left).map((w) => `${Math.max(0, w.startSec)}|${w.text.trim()}`))
  const skips: { from: string; to: string }[] = []
  heard.forEach((w, i) => {
    if (!aside.has(`${w.startSec}|${w.text}`)) return
    const last = skips[skips.length - 1]
    if (last && last.to === heard[i - 1]?.id) last.to = w.id
    else skips.push({ from: w.id, to: w.id })
  })
  // The dash Whisper writes on a broken-off word stays on the struck ones, which say so in the script; one
  // left in (the clip's last word, trailing off) reads as the word.
  const words = heard.map((w, i) => (struck.has(i) ? w : { ...w, text: w.text.replace(/([\p{L}\p{N}'’])[-–—]$/u, '$1') }))
  // The words marked key, found again among the doc's words by when they start and what they say.
  const keyed = new Set(input.words.filter((w) => w.key).map((w) => `${Math.max(0, w.startSec)}|${w.text.trim()}`))
  const keys = keyed.size ? heard.filter((w) => keyed.has(`${w.startSec}|${w.text}`)).map((w) => w.id) : []
  const beats: Beat[] =
    words.length > 0
      ? clipBeats(input, words)
      : [
          {
            id: 'b1',
            source: 's1',
            from: null,
            to: null,
            inSec: 0,
            outSec: source.durationSec,
            padIn: 0,
            padOut: 0,
            treatment: { frame: 'speaker', bw: false, zoom: 1, bigWord: null, broll: null }
          }
        ]
  const cut: Cut = {
    beats,
    removed: [],
    tighten: null,
    captions: { ...DEFAULT_CAPTIONS },
    aspect: source.height > source.width ? 'vertical' : 'original',
    loudness: DEFAULT_LOUDNESS,
    motion: [],
    fill: 'auto'
  }
  const cutting = CUTTING[input.profile.id]
  const doc: EditDoc = {
    v: 1,
    id: input.id,
    title: input.title,
    createdAt: at,
    sources: [source],
    words,
    versions: [{ n: 1, at, summary: 'The moment as it was said, split into beats.', ops: [], cut }],
    notes: [],
    assets: [],
    preset: null,
    ...(cutting ? { profile: cutting } : {})
  }
  const ops = finishClipOps(input, cut, keys, restarts, skips)
  const before = resolveCut(cut, doc.words, doc.sources)
  const trial = commit(doc, ops, '', { at })
  if (trial.applied.length === 0) return doc
  const after = resolveCut(currentCut(trial.doc), doc.words, doc.sources)
  // Its look in plain words; a kind without looks says what its ops did.
  const said = clipSummary(input, keys.length > 0, restarts.length) ?? describePlan(trial.applied, before, after, currentCut(trial.doc))
  const summary = said.startsWith('A finished short') ? said : said ? `A finished short. ${said}` : 'A finished short.'
  const versions = trial.doc.versions.map((v, i) => (i === trial.doc.versions.length - 1 ? { ...v, summary } : v))
  return { ...trial.doc, versions }
}
