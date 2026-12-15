import { resolveCut, type Resolved } from '../edit/resolve'
import type { Cut, EditDoc, Op } from '../edit/schema'
import { placeSfx, sfxName, type Sfx, type SfxKind } from '../edit/sfx'
import { partsOf } from '../motion/appear'
import { graphicName } from '../motion/describe'
import { buildScene, type MotionScene } from '../motion/scene'
import type { MotionKind } from '../motion/schema'
import { DEFAULT_THEME, designSize } from '../motion/theme'

/**
 * Sound on what appears (docs/research/sound-design.md, items 4 and 5): where several things land one after another
 * (a list's rows, UI cards, labels on a product, from one graphic or a few), each makes a soft sound as it lands, a
 * pop or, for something you would click, a click; a title card lands with one sound of its own, the owner's boom on
 * the first frame and a whoosh after it. A graphic that comes in alone, and the talking between, stay quiet: the
 * creators' sounds come in bursts where the picture is busy, and only 0 to 6 of a Short's cuts carry one.
 *
 * The moments are read off the built graphics (motion/appear), and each sound hangs on the word it lands nearest,
 * a fraction of a second after it where it falls between two, so it moves with the edit. It carries its graphic's id,
 * so it goes when the graphic does (edit/ops), and /sfx graphics places them all again.
 */

/** Parts that land this close one after another, from one graphic or several, make a run. */
export const RUN_GAP_SEC = 3
/** A run is at least this many parts landing. */
export const RUN_MIN = 3
/** At most this many sounds in one run. */
const RUN_MAX = 12
/** Never two sounds closer than this, nor one this near a sound already there. */
const APART_SEC = 0.25
/** A run's sounds sit this far under their kind's usual level, felt more than heard under the voice. */
export const RUN_GAIN_DB = -3
/** A title card that comes in on the cut's first frame lands with a boom (a hit) there, as the owner's videos open. */
const FIRST_FRAME_SEC = 0.05
/** A beat holds at most this many sounds (edit/ops). */
const BEAT_MAX = 12

/** Graphics that land with one sound of their own. */
const TITLES: ReadonlySet<MotionKind> = new Set(['opener', 'title', 'headline'])
/** Graphics you would click, whose parts land with a click. */
const CLICKS: ReadonlySet<MotionKind> = new Set([
  'video-cards',
  'prompt',
  'board',
  'doc',
  'checklist',
  'screenshot',
  'layers',
  'dial',
  'clock'
])
/** Pages, cutaways and what brings its own sound stay quiet: article, footage, device, end-card, subscribe. */
const QUIET: ReadonlySet<MotionKind> = new Set(['article', 'footage', 'device', 'end-card', 'subscribe'])

/** The sound a graphic's parts land with in a run; null for one that stays quiet. */
export function partSound(kind: MotionKind): SfxKind | null {
  if (QUIET.has(kind) || TITLES.has(kind)) return null
  // A character comes up from under the frame and the next in from the side: each on a whoosh, as Finzar's do.
  if (kind === 'character') return 'whoosh'
  return CLICKS.has(kind) ? 'click' : 'pop'
}

/** A sound to place: when it lands, what it is, and the graphic it is for. */
export interface Landing {
  at: number
  kind: SfxKind
  motion: string
  /** A run's, sitting under its usual level; a title's, at it. */
  run: boolean
}

/** The graphics as they play, and the frame they play in: what landings reads. */
type Played = Pick<MotionScene, 'items'> & Partial<Pick<MotionScene, 'frame'>>

/**
 * Where sounds go on what appears, in order: every title card's landing, and each part of every run. With `every`
 * (asked for by /sfx graphics), a graphic that comes in alone gets one too, as it lands. `taken` is when sounds
 * already there land, which these keep clear of. `skip` holds kinds ruled out (the never list).
 */
export function landings(
  scene: Played,
  taken: number[] = [],
  skip: SfxKind[] = [],
  every = false
): Landing[] {
  const titles: Landing[] = []
  const parts: Landing[] = []
  for (const item of scene.items) {
    const at = partsOf(item.layers, scene.frame).filter((t) => t >= item.start - 1e-6 && t < item.end - 0.2)
    if (at.length === 0) continue
    if (TITLES.has(item.kind)) {
      // One that opens the video lands with the boom on its first frame, under the title as it comes on.
      const opens = item.start <= FIRST_FRAME_SEC
      titles.push({ at: opens ? item.start : at[0], kind: opens ? 'hit' : 'whoosh', motion: item.id, run: false })
      continue
    }
    const kind = partSound(item.kind)
    if (kind) parts.push(...at.map((t) => ({ at: t, kind, motion: item.id, run: true })))
  }
  parts.sort((a, b) => a.at - b.at)
  const runs: Landing[][] = []
  for (const p of parts) {
    const run = runs[runs.length - 1]
    if (run && p.at - run[run.length - 1].at <= RUN_GAP_SEC) run.push(p)
    else runs.push([p])
  }
  const inRuns = runs.filter((r) => r.length >= RUN_MIN).flatMap((r) => r.slice(0, RUN_MAX))
  // Asked for, a graphic none of whose parts is in a run lands with one sound.
  const sounded = new Set(inRuns.map((l) => l.motion))
  const alone = every
    ? runs.flat().filter((l, i, all) => !sounded.has(l.motion) && all.findIndex((o) => o.motion === l.motion) === i)
    : []
  const wanted = [...titles, ...inRuns, ...alone]
  const kept: Landing[] = []
  const near = (t: number): boolean => [...taken, ...kept.map((k) => k.at)].some((u) => Math.abs(u - t) < APART_SEC)
  for (const l of wanted.sort((a, b) => a.at - b.at)) if (!skip.includes(l.kind) && !near(l.at)) kept.push(l)
  return kept
}

/**
 * The word or beat a moment hangs on, and how far after it the moment falls: a word of the beat playing then, so the
 * sound stays with the picture it lands on if the beats are moved, the one said last before it or else the next.
 */
function anchorFor(resolved: Resolved, t: number): { beat: string; word?: string; offsetSec: number } | null {
  const beat = resolved.beats.find((b) => b.outStart <= t + 1e-6 && t < b.outEnd)
  if (!beat) return null
  const words = resolved.words.filter((w) => w.beat === beat.id).sort((a, b) => a.outStart - b.outStart)
  const before = words.filter((w) => w.outStart <= t + 0.02 && t - w.outStart <= 3).pop()
  const after = words.find((w) => w.outStart > t + 0.02 && w.outStart - t <= 3)
  const w = before ?? after
  if (w) return { beat: w.beat, word: w.id, offsetSec: round(t - w.outStart) }
  // No word near: from the beat's own moment, as placeSfx reads it.
  const through = resolved.transitions?.find((x) => x.beat === beat.id)
  const moment = through ? (through.at ?? (through.outStart + through.outEnd) / 2) : (beat.pictureStart ?? beat.outStart)
  const offsetSec = round(t - moment)
  return Math.abs(offsetSec) <= 3 ? { beat: beat.id, offsetSec } : null
}

const round = (x: number): number => Math.round(x * 100) / 100

/** The scene as it plays, for when its graphics land: the house look, at the cut's frame. */
export function sceneOf(doc: Pick<EditDoc, 'words' | 'sources' | 'assets'>, cut: Cut, resolved: Resolved): MotionScene {
  const first = doc.sources[0] ?? { width: 1920, height: 1080 }
  return buildScene({
    cut,
    resolved,
    words: doc.words,
    size: designSize(cut.aspect, first),
    theme: DEFAULT_THEME,
    assets: doc.assets
  })
}

/**
 * /all and /sfx graphics: the ops that put a sound on what appears, after taking off the ones placed before (every
 * sound that carries a graphic's id); `every` for /sfx graphics, which also sounds a graphic that comes in alone.
 * Empty when there is nothing to change.
 */
export function appearOps(
  doc: Pick<EditDoc, 'words' | 'sources' | 'assets'>,
  cut: Cut,
  { skip = [], every = false, scene }: { skip?: SfxKind[]; every?: boolean; scene?: Played } = {}
): Op[] {
  const resolved = resolveCut(cut, doc.words, doc.sources)
  const placedFor = (s: Sfx): boolean => !!s.motion
  // What stays: every sound not placed for a graphic, which the new ones keep clear of.
  const stays = cut.beats.map((b) => ({ id: b.id, sfx: (b.sfx ?? []).filter((s) => !placedFor(s)) }))
  const taken = placeSfx(stays, resolved).map((p) => p.atSec)
  const lands = landings(scene ?? sceneOf(doc, cut, resolved), taken, skip, every)
  const before = cut.beats.filter((b) => b.sfx?.some(placedFor)).map((b) => b.id)
  const ops: Op[] = before.length ? [{ op: 'sfx', beats: before, add: null, graphics: true }] : []
  const count = new Map(stays.map((b) => [b.id, b.sfx.length]))
  for (const l of lands) {
    const on = anchorFor(resolved, l.at)
    if (!on || (count.get(on.beat) ?? 0) >= BEAT_MAX) continue
    count.set(on.beat, (count.get(on.beat) ?? 0) + 1)
    const add: Sfx = {
      kind: l.kind,
      ...(on.word ? { word: on.word } : {}),
      ...(on.offsetSec ? { offsetSec: on.offsetSec } : {}),
      motion: l.motion,
      ...(l.run ? { gainDb: RUN_GAIN_DB } : {})
    }
    ops.push({ op: 'sfx', beats: [on.beat], add })
  }
  return ops
}

/**
 * The reply's words for sounds placed on graphics: "a list of 3 lands with a pop on each of its 3 parts", "an opener
 * saying … lands with a hit". `motion` is the cut's graphics, for their names.
 */
export function describeAppear(adds: Sfx[], motion: Cut['motion'] = []): string[] {
  const by = new Map<string, Sfx[]>()
  for (const s of adds) if (s.motion) by.set(s.motion, [...(by.get(s.motion) ?? []), s])
  const said: string[] = []
  for (const [id, sounds] of by) {
    const item = (motion ?? []).find((m) => m.id === id)
    const name = item ? graphicName(item) : 'a graphic'
    const what = sounds[0].kind ? sfxName(sounds[0]) : `“${sfxName(sounds[0])}”`
    said.push(`${name} lands with ${what}${sounds.length > 1 ? ` on each of its ${sounds.length} parts` : ''}`)
  }
  return said
}
