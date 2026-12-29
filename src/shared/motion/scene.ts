import { presetById } from '../caption-presets'
import { captionedWords, pictureSpan, type Resolved } from '../edit/resolve'
import { layersAt } from '../edit/playback'
import { splitShare, type Cut, type PageText, type Source, type Word } from '../edit/schema'
import { pictureCutAt, splitSlides } from '../edit/slide'
import { facesThrough } from '../faces'
import { showsSpeaker } from '../plan-talk'
import { captionLayers, facesNear, facesOver, splitSits, type CaptionBand, type CaptionCover, type FaceSample } from './captions'
import { followPath, type FollowPicture } from './follow'
import { pushed, withFx } from './fx'
import { groundOf, leaveOf, leaving } from './leave'
import type { MotionItem, MotionKind } from './schema'
import { template } from './templates'
import { OWN_RIM } from './templates/boards'
import { TIMING } from './templates/kit'
import { directed, frameFor, type Frame, type MotionTheme } from './theme'
import { anchorTime, spanFor, timelineFor, type Timeline, type TimeSpan } from './timing'
import { sampleTransform } from './draw'
import { windowDuring, type ScreenBox } from '../screen'
import { PAGE } from '../stage/styles'
import { stageWords } from '../stage/words'
import type { Key, Layer, Size } from './types'

/**
 * The cut's graphics on the output clock. Every call is checked, placed and
 * built into layers with absolute times; what does not fit the cut (its
 * anchor's beat is gone, or it would start after the end) is left out and
 * says why, for the editor to show.
 */

export interface SceneItem {
  id: string
  kind: MotionKind
  /** The moment its anchor lands on. */
  at: number
  start: number
  end: number
  layers: Layer[]
  /** The same, as it is drawn: with the way it leaves (motion/leave). Absent where it ends as it was built. */
  leaves?: Layer[]
  /** How it meets the captions: its template's, or this call's own. */
  covers?: 'backdrop' | 'card'
  /** Drawn under the captions, which stay over it (Template.underCaptions): a page, a pop on the chest. */
  under?: boolean
  /** The stretch of the frame's height it holds while up, in pixels, that captions keep out of (Template.band). */
  band?: { top: number; bottom: number }
  /** The same, held piece by piece as its parts come and go (Template.bands), in output seconds. */
  bands?: CaptionBand[]
}

export interface MotionScene {
  size: Size
  frame: Frame
  duration: number
  /** Everything to draw, bottom first. */
  layers: Layer[]
  /**
   * The part of `layers` that goes under the captions (SceneItem.under), the same objects. Captions drawn in the
   * scene are already over them in `layers`; captions burned in by the export, or shown by the editor's own
   * subtitles, go between these and the rest.
   */
  under: Layer[]
  items: SceneItem[]
  /** Graphics in the doc that are not drawn, with the reason. */
  hidden: { id: string; reason: string }[]
  /** The faces in frame through the cut that the graphics keep off, for burned-in captions to keep off too. */
  faces?: FaceSample[]
}

export interface SceneInput {
  cut: Cut
  resolved: Resolved
  words: Word[]
  /** The full-size output frame: design pixels. */
  size: Size
  theme: MotionTheme
  /** Faces through the cut, from face tracking, for drawn captions to keep off. */
  faces?: FaceSample[]
  /** How strongly each word is stressed, 0 to 1, by word id, for which caption words go big. */
  emphasis?: Record<string, number>
  /** The edit's pictures, for graphics that show one at its own shape. */
  assets?: {
    id: string
    kind: string
    width: number | null
    height: number | null
    text?: PageText
    cutout?: { path: string; width: number; height: number }
    /** The file, for footage a graphic plays (motion/templates/footage). */
    path?: string
  }[]
  /** The edit's recordings with their sizes, for graphics that follow an object in one (motion/follow). */
  pictures?: FollowPicture[]
  /**
   * The export's frame rate, when drawn for one. Its picture cuts on the output frame nearest each cut (cut-render),
   * so a graphic that comes or goes on a cut does so on that frame too (onCuts).
   */
  fps?: number
}

/** What a graphic that follows an object needs to find it on screen. */
interface FollowContext {
  cut: Cut
  resolved: Resolved
  pictures: FollowPicture[]
}

/** The window the speaker is kept in on the screen recording playing at a moment of the output, if it holds one. */
function speakerWindow(f: FollowContext, at: number): ScreenBox | null {
  const piece = f.resolved.pieces.find((p) => p.outStart <= at + 1e-6 && at < p.outEnd) ?? f.resolved.pieces.find((p) => p.outStart >= at)
  const screen = piece ? f.pictures.find((p) => p.id === piece.source)?.screen : undefined
  return piece && screen ? windowDuring(screen, piece.srcStart, piece.srcEnd) : null
}

/** How much two boxes share: their overlap over their union. */
function overlapShare(a: ScreenBox, b: ScreenBox): number {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1])
  const shared = Math.max(0, w) * Math.max(0, h)
  return shared / Math.max(1e-9, a[2] * a[3] + b[2] * b[3] - shared)
}

/** The words on a speaker's page (stage/words), scaled from the page to the frame. */
function stageLayers(input: SceneInput, duration: number, frame: Frame, faces: FaceSample[] | undefined): Layer[] {
  const stage = input.cut.stage
  if (!stage) return []
  const words = captionedWords(input.cut, input.resolved).words
  const laid = stageWords(stage.style, { words, duration, keys: input.cut.captions.keys ?? [], faces })
  const k = frame.width / PAGE.width
  const group = (children: Layer[], behind: boolean): Layer =>
    ({ kind: 'group', start: Math.min(...children.map((l) => l.start)), end: Math.max(...children.map((l) => l.end)), transform: { scale: k }, children, ...(behind ? { behind: true } : {}) }) as Layer
  // Everything behind them is cut to them in one go. Cut one by one, the soft edge of each lets the one under it
  // through, and the last page's colour is left as a line around them.
  const back = laid.filter((l) => l.behind).map((l) => ({ ...l, behind: undefined }) as Layer)
  const over = laid.filter((l) => !l.behind)
  return [...(back.length > 0 ? [group(back, true)] : []), ...(Math.abs(k - 1) < 1e-6 ? over : over.map((l) => group([l], false)))]
}

/** Builds every graphic in the cut. Never throws on a bad call: it is hidden instead. */
export function buildScene(given: SceneInput): MotionScene {
  // The video's own look over the house's, or the brand's.
  const input: SceneInput = { ...given, theme: directed(given.theme, given.cut.direction) }
  const frame = frameFor(input.size)
  const tl = { ...timelineFor(input.cut, input.resolved, input.words), fps: input.fps }
  const items: SceneItem[] = []
  const hidden: MotionScene['hidden'] = []
  const following: FollowContext = { cut: input.cut, resolved: input.resolved, pictures: input.pictures ?? [] }
  // The faces in frame, for graphics to keep off: as found by face tracking, else as the recordings were read.
  const faces = input.faces ?? facesThrough(input.cut, input.resolved, (input.pictures ?? []) as Source[], input.size)
  for (const item of input.cut.motion ?? []) {
    const built = buildItem(item, tl, frame, input.theme, faces, input.assets ?? [], following)
    if ('reason' in built) hidden.push({ id: item.id, reason: built.reason })
    else items.push(built)
  }
  // A card that comes in while graphics round the speaker are up takes the screen from them:
  // they are built again to leave as it arrives, rather than staying on top of the page.
  const cards = items.filter((i) => i.covers === 'card')
  items.forEach((built, n) => {
    if (!template(built.kind)?.aroundSpeaker) return
    const card = cards.find((c) => c.start > built.start + 0.05 && c.start < built.end)
    const item = card ? (input.cut.motion ?? []).find((m) => m.id === built.id) : undefined
    if (!card || !item) return
    const again = buildItem(item, tl, frame, input.theme, faces, input.assets ?? [], following, card.start + TIMING.exit)
    if (!('reason' in again)) items[n] = again
  })
  // What is built beside the speaker (an aside, a ticked list, both making room on their picture) is gone on the cut to a
  // page or card that fills the frame, rather than sliding off over it (the Netflix Short, 2 December 2026).
  const fills = items.filter((i) => i.kind === 'article' || i.kind === 'footage' || i.covers === 'card' || i.covers === 'backdrop')
  items.forEach((built, n) => {
    const item = (input.cut.motion ?? []).find((m) => m.id === built.id)
    if (!item || !template(item.kind)?.room?.(item)) return
    const fill = fills.find((c) => c.id !== built.id && c.start > built.start + 0.05 && c.start < built.end)
    if (!fill) return
    const again = buildItem(item, tl, frame, input.theme, faces, input.assets ?? [], following, fill.start)
    if (!('reason' in again)) items[n] = again
  })
  // One after another: what stands beside or under the speaker is out of the way before the next of them comes in,
  // where the two would only cross for a moment.
  const takesRoom = (id: string): MotionItem | undefined => (input.cut.motion ?? []).find((m) => m.id === id && ONE_AT_A_TIME.has(m.kind))
  items.forEach((built, n) => {
    const item = takesRoom(built.id)
    if (!item) return
    const next = items
      .filter((o) => o.id !== built.id && takesRoom(o.id) && o.start > built.start + 1.5 && o.start < built.end && built.end - o.start < CROSS_SEC)
      .sort((a, b) => a.start - b.start)[0]
    if (!next) return
    const again = buildItem(item, tl, frame, input.theme, faces, input.assets ?? [], following, next.start + 0.1, true)
    if (!('reason' in again)) items[n] = again
  })
  // A board's window over a screen recording is the speaker's own window, as read off the picture: a box a hair
  // off it would show the recording's rim beside the board's.
  items.forEach((built, n) => {
    if (built.kind !== 'board') return
    const item = (input.cut.motion ?? []).find((m) => m.id === built.id)
    const box = item?.box && item.box.length === 4 ? (item.box as ScreenBox) : null
    const own = box ? speakerWindow(following, built.start) : null
    if (!item || !box || !own || overlapShare(own, box) < 0.5) return
    // The recording frames its window already: the board cuts the hole and draws no rim of its own.
    const snapped = { ...item, box: [...own], fx: [...(item.fx ?? []).filter((f) => f !== OWN_RIM), OWN_RIM] }
    const again = buildItem(snapped, tl, frame, input.theme, faces, input.assets ?? [], following)
    if (!('reason' in again)) items[n] = again
  })
  // A paper board shows nothing of its own: it comes up with the first graphic set on it, never as empty paper.
  items.forEach((board, n) => {
    if (board.kind !== 'board') return
    const on = items.filter((c) => c !== board && c.kind !== 'board' && c.start < board.end && c.end > board.start + 0.05)
    const first = Math.min(...on.map((c) => firstShown(c.layers, c.start, c.end)))
    if (!Number.isFinite(first) || first <= board.start + 0.25 || first >= board.end - 0.1) return
    items[n] = { ...board, start: first, layers: board.layers.map((l) => ({ ...l, start: Math.max(l.start, first) })) }
  })
  const covers: CaptionCover[] = items.flatMap((i) => (i.covers ? [{ start: i.start, end: i.end, kind: i.covers }] : []))
  // A speaker's page has its words laid out for it.
  const captions = input.cut.stage && input.cut.captions.on
    ? stageLayers(input, tl.duration, frame, faces)
    : captionLayers({
    spec: input.cut.captions,
    // Beats whose captions are off are left out of drawn captions as of subtitles.
    resolved: captionedWords(input.cut, input.resolved),
    frame,
    theme: input.theme,
    duration: tl.duration,
    // The same faces the graphics keep off, so a caption never sits on one either.
    faces,
    emphasis: input.emphasis,
    speakers: speakersOf(input.words),
    covers,
    bands: graphicBands(items),
    sits: seamSits(input.cut, input.resolved, faces),
    players: Object.fromEntries(
      input.cut.beats.flatMap((b) => (b.treatment.player ? [[b.id, b.treatment.player.color] as [string, string]] : []))
    )
  })
  // Backdrops replace the picture, so they go under the captions; everything else goes over. Cards hold
  // the screen, so what stands beside one (a counter by a page) goes over it, whichever came first.
  // Pages and chest pops go under the captions too, over the backdrops: the owner's captions stay over both.
  // So does a wash a graphic lays across the picture to stand on, so it never dims them (the planner's own
  // secure-screen panel on the Netflix Short, 2 December 2026); what stands on it stays over them.
  const drawn = (i: SceneItem): Layer[] => i.leaves ?? i.layers
  const isWash = (i: SceneItem, n: number): boolean => i.layers[n] !== undefined && groundOf(i.layers[n], frame) === 'wash'
  const over = items.filter((i) => !i.covers && !i.under)
  const under = [...items.filter((i) => i.under).flatMap(drawn), ...over.flatMap((i) => drawn(i).filter((_, n) => isWash(i, n)))]
  return {
    size: input.size,
    frame,
    duration: tl.duration,
    layers: [
      ...items.filter((i) => i.covers === 'backdrop').flatMap(drawn),
      ...under,
      ...captions,
      ...items.filter((i) => i.covers === 'card').flatMap(drawn),
      ...over.flatMap((i) => drawn(i).filter((_, n) => !isWash(i, n)))
    ],
    under,
    items,
    hidden,
    ...(faces.length ? { faces } : {})
  }
}

/**
 * A scene in two: what goes under captions shown apart from it (the editor's subtitles, the export's burned-in
 * ones), and the rest, to draw over them. `under` is null when nothing goes under.
 */
export function splitUnder(scene: MotionScene): { under: MotionScene | null; over: MotionScene } {
  if (!scene.under?.length) return { under: null, over: scene }
  const below = new Set(scene.under)
  return {
    under: { ...scene, layers: scene.under },
    over: { ...scene, layers: scene.layers.filter((l) => !below.has(l)) }
  }
}

/** How near a cut a full-frame graphic's start or end is taken onto it. */
const NEAR_CUT = 0.25

/**
 * How near for what fills a split's strip (a template's onCuts): the strip's own footage showing for under three
 * quarters of a second between it and a cut reads as a flash, not a shot. On the news Short a screenshot under
 * a card flashed up for 0.33 s, and again for 0.6 s once the cuts moved onto the gaps between words.
 */
export const STRIP_NEAR_CUT = 0.75

/**
 * How far before a cut a graphic's start is taken on to it: its lead before a first word said just after the cut. On
 * the news Short (8 December 2026) the name cards on a split's first word came a tenth of a second early, over
 * the speaker alone or the footage before.
 */
const EARLY_CUT = 0.15

/**
 * A full-frame graphic's span, its start and end taken onto a cut that is a few frames off, so the picture under it
 * never flashes between it and the cut (the Netflix Short, 2 December 2026: the speaker flashed for two frames
 * between a page that ended on a word and the B-roll cut 0.04 s after it). `near` is how far off a cut may be: further
 * for what fills a strip (the news Short, 8 December: a Discord screenshot showed for 0.33 s between a name
 * card's last word and the cut to the next card).
 */
export function onCuts(span: TimeSpan, tl: Timeline, near = NEAR_CUT): TimeSpan {
  // Where the picture itself cuts: a beat's picture moved onto a cut in the recording ends a card in its strip there
  // too, or the card's room stays over the footage after it (the news Short, 9 December 2026: for two frames).
  const cuts = (tl.cuts ?? [...tl.beats.values()].map((b) => b.outStart)).filter((t) => t > 0.001)
  // Drawn for an export, on the output frame the picture cuts on, the nearest to the cut: a graphic ending on a cut
  // that frame rounds down stayed a frame over the next shot (a Discord card's room over the speaker's hair, 16.18 s).
  const fps = tl.fps
  const grid = (t: number): number => (fps ? Math.round(t * fps) / fps : t)
  const hair = fps ? 0.5 / fps : 1e-6
  const after = cuts.filter((c) => c > span.end - hair && c - span.end <= near).sort((a, b) => a - b)[0]
  // A start just before a cut is the lead before a first word said just after it: on to the cut, not over the shot before.
  const early = cuts.filter((c) => c >= span.start && c - span.start <= EARLY_CUT && c < span.end).sort((a, b) => a - b)[0]
  const before = cuts.filter((c) => c < span.start && span.start - c <= near).sort((a, b) => b - a)[0]
  const on = early ?? before
  const start = on !== undefined ? grid(on) : span.start
  const end = Math.min(tl.duration, after !== undefined ? grid(after) : span.end)
  return { at: Math.max(span.at, start), start, end }
}

/**
 * Where the split on screen at an output time leaves, on the export's frame grid when drawn for one: the end of the
 * last split's picture in its run, straight on from one split to the next. Null off a split.
 */
function stripGone(following: FollowContext, at: number, fps: number | undefined): number | null {
  const { resolved, cut } = following
  const layer = layersAt(resolved, at)
    .filter((l) => l.visible)
    .pop()
  const split = (i: number): boolean => {
    const tr = cut.beats.find((b) => b.id === resolved.pieces[i].beat)?.treatment
    return !!tr && tr.frame === 'split' && !!tr.broll
  }
  if (!layer || !split(layer.piece)) return null
  let i = layer.piece
  while (i + 1 < resolved.pieces.length && split(i + 1)) i++
  const end = pictureSpan(resolved.pieces[i]).outEnd
  return fps ? Math.round(end * fps) / fps : end
}

/** The part of the frame a split's cutaway holds at an output time, in design pixels; null off a split. */
function stripAt(following: FollowContext, t: number, frame: Frame): { y: number; h: number } | null {
  const layer = layersAt(following.resolved, t)
    .filter((l) => l.visible)
    .pop()
  const piece = layer ? following.resolved.pieces[layer.piece] : undefined
  const tr = piece ? following.cut.beats.find((b) => b.id === piece.beat)?.treatment : undefined
  if (!tr || tr.frame !== 'split' || !tr.broll) return null
  // Its rows as the export cuts them, even (cut-render).
  const h = Math.max(2, Math.round((frame.height * splitShare(tr.broll)) / 2) * 2)
  return tr.broll.below ? { y: frame.height - h, h } : { y: 0, h }
}

function buildItem(
  item: MotionItem,
  tl: Timeline,
  frame: Frame,
  theme: MotionTheme,
  faces: FaceSample[] | undefined,
  assets: NonNullable<SceneInput['assets']>,
  following: FollowContext,
  /** Gone by this time on the output clock, whatever its call says (a card took the screen). */
  until?: number,
  /** Whether it still leaves the way it does, for that: making way, rather than covered. */
  makesWay = false
): SceneItem | { reason: string } {
  const tpl = template(item.kind)
  if (!tpl) return { reason: `There is no ${item.kind} graphic.` }
  const problem = tpl.check(item)
  if (problem) return { reason: problem }
  const found = spanFor(tl, item.from, item.to, tpl.length, tpl.lead)
  if (!found) return { reason: 'What it was on is no longer in the cut.' }
  // A page or footage that fills the frame comes and goes on cuts.
  const whole = tpl.onCuts
    ? onCuts(found, tl, STRIP_NEAR_CUT)
    : item.kind === 'article' || item.kind === 'footage' || (tpl.coversFor?.(item) ?? tpl.covers)
      ? onCuts(found, tl)
      : found
  const held = tpl.room?.(item) ? withItsShots(whole, following.resolved, following.pictures as Source[]) : whole
  // A card in a split's strip goes when the strip does. The split's picture can end before the card's last word, on a
  // cut the speaker made (edit/resolve): on the news Short the "Twitch needs one" card faded out over the owner's
  // whole picture for six frames after its split left on their cut (48.30 s, 9 December 2026).
  const gone = stripGone(following, held.at, tl.fps)
  const limit = gone !== null && (until === undefined || gone < until) ? gone : until
  const span = limit !== undefined && limit < held.end ? { ...held, end: Math.max(held.start + 0.1, limit) } : held
  // An object to move with: where it is when the graphic lands, and how it moves from there.
  const path = item.follow
    ? followPath({ follow: item.follow, ...following, frame, at: span.at, start: span.start, end: span.end })
    : null
  // A graphic that points at something, told nothing to point at, points at the object.
  const pointsAt = path && item.box.length === 0 && tpl.fields?.some((f) => f.slot === 'box')
  const call = pointsAt && path ? { ...item, box: [...path.land] } : item
  const ctx = {
    item: call,
    frame,
    theme,
    span,
    tl,
    time: (ref: string) => anchorTime(tl, ref),
    faces: facesNear(faces, span.at),
    facesDuring: facesOver(faces, span.start, span.end),
    facesAt: (t: number) => facesNear(faces, t),
    captionLine: captionLineOf(following.cut, frame),
    strip: stripAt(following, span.at, frame),
    cutAt: (t: number) => pictureCutAt(following.cut, following.resolved, following.pictures as Source[], t),
    picture: (id: string) => {
      const a = assets.find((x) => x.id === id && x.kind === 'image')
      return a ? { width: a.width ?? 0, height: a.height ?? 0 } : null
    },
    pageText: (id: string) => assets.find((x) => x.id === id && x.kind === 'image')?.text ?? null,
    cutout: (id: string) => {
      const c = assets.find((x) => x.id === id && x.kind === 'image')?.cutout
      return c ? { file: c.path, width: c.width, height: c.height } : null
    },
    video: (id: string) => {
      const a = assets.find((x) => x.id === id && x.kind === 'video')
      return a?.path && a.width && a.height ? { path: a.path, width: a.width, height: a.height } : null
    }
  }
  let layers: Layer[]
  let leaves: Layer[] | null = null
  // What it holds of the frame's height, unless it moves with an object.
  let band: SceneItem['band'] | null = null
  let bands: CaptionBand[] = []
  try {
    // The fx any graphic takes (motion/fx), on top of what its template makes of its own.
    layers = pushed(withFx(tpl.build(ctx), call.fx ?? [], theme, frame.u, tpl.ownFx), call.fx ?? [], frame.height)
    band = path ? null : (tpl.band?.(ctx) ?? null)
    bands = path ? [] : (tpl.bands?.(ctx) ?? [])
    // It leaves by moving, unless a card took the screen from it or the template ends it on a cut.
    const leave = (until === undefined || makesWay) && !path ? leaveOf(call) : null
    if (leave) leaves = leaving(layers, leave, frame, span)
  } catch (err) {
    return { reason: `It could not be drawn: ${err instanceof Error ? err.message : String(err)}` }
  }
  // The whole graphic moves with the object, its own animation inside the move.
  if (path && [...path.x, ...path.y].some((k) => Math.abs(k.v) > 0.5)) {
    layers = [
      {
        kind: 'group',
        start: span.start,
        end: span.end,
        transform: { x: { keys: path.x }, y: { keys: path.y } },
        children: layers
      }
    ]
  }
  // In a split's strip, it comes and goes with the split where that slides (edit/slide).
  const strip = ctx.strip
  layers = slidingWith(layers, strip, following)
  if (leaves) leaves = slidingWith(leaves, strip, following)
  const covers = tpl.coversFor ? tpl.coversFor(item) : tpl.covers
  return {
    id: item.id,
    kind: item.kind,
    at: span.at,
    start: span.start,
    end: span.end,
    layers,
    ...(leaves && leaves !== layers ? { leaves } : {}),
    ...(covers ? { covers } : {}),
    ...(tpl.underCaptions && !covers ? { under: true } : {}),
    ...(band && !covers ? { band } : {}),
    ...(bands.length && !covers ? { bands } : {})
  }
}

/**
 * A graphic in a split's strip slides with the split (edit/slide): from over the frame's top as the split slides in
 * over the speaker, and back up as it slides out, on the same curve, so the strip's card and its footage come and go
 * as one rather than the card popping on over the footage's slide (the news Short, 9 December 2026).
 */
function slidingWith(layers: Layer[], strip: { y: number; h: number } | null, following: FollowContext): Layer[] {
  if (!strip || strip.y !== 0 || layers.length === 0) return layers
  const start = Math.min(...layers.map((l) => l.start))
  const end = Math.max(...layers.map((l) => l.end))
  const slides = splitSlides(following.cut, following.resolved, following.pictures as Source[])
  const keys: Key<number>[] = []
  following.resolved.pieces.forEach((p, i) => {
    const slide = slides[i]
    const span = pictureSpan(p)
    if (!slide || span.outEnd <= start || span.outStart >= end) return
    if (slide.in > 0 && span.outStart + slide.in > start) {
      keys.push({ t: span.outStart - start, v: -strip.h, ease: 'in-out-cubic' }, { t: span.outStart + slide.in - start, v: 0 })
    }
    if (slide.out > 0 && span.outEnd - slide.out < end) {
      keys.push({ t: span.outEnd - slide.out - start, v: 0, ease: 'in-out-cubic' }, { t: span.outEnd - start, v: -strip.h })
    }
  })
  if (keys.length === 0) return layers
  keys.sort((a, b) => a.t - b.t)
  return [{ kind: 'group', start, end, transform: { y: { keys } }, children: layers }]
}

/** Graphics that take a part of the picture to themselves, so two are never up in passing. */
const ONE_AT_A_TIME: ReadonlySet<MotionKind> = new Set(['aside', 'band', 'layers'])
/** Up together for less than this, two of them are only crossing. */
const CROSS_SEC = 1

/** How little of a shot a graphic beside the speaker may be up for before it is not up in that shot at all, in seconds. */
const SPILL = 0.6

/**
 * A graphic beside the speaker comes and goes with the shots reframed for it (edit/room): over the start of a shot
 * that was not, where the speaker stands elsewhere, it would lie across their face. Where the take runs on, the shot
 * glides with it and nothing need be held to the cut.
 */
function withItsShots<T extends { start: number; end: number }>(span: T, resolved: Resolved, sources: Source[]): T {
  const last = resolved.beats.find((b) => b.outStart < span.end && span.end <= b.outEnd + 1e-6)
  const first = resolved.beats.find((b) => b.outStart > span.start && b.outStart - span.start < SPILL)
  const end = last && last.outStart > span.start + 0.8 && span.end - last.outStart < SPILL && cutInto(last, resolved, sources) ? last.outStart : span.end
  const start = first && first.outStart < end - 0.8 && cutInto(first, resolved, sources) ? first.outStart : span.start
  return { ...span, start, end }
}

/** Whether a beat begins with a cut that shows: another recording, part of this one left out, or footage cut into it. */
function cutInto(beat: { id: string }, resolved: Resolved, sources: Source[]): boolean {
  const n = resolved.beats.findIndex((b) => b.id === beat.id)
  if (n > 0) {
    const was = showsSpeaker(resolved.beats[n - 1], resolved, sources)
    const is = showsSpeaker(resolved.beats[n], resolved, sources)
    if (was !== null && is !== null && was !== is) return true
  }
  const at = resolved.pieces.findIndex((p) => p.beat === beat.id)
  const before = resolved.pieces[at - 1]
  const piece = resolved.pieces[at]
  return !before || !piece || before.source !== piece.source || Math.abs(piece.srcStart - before.srcEnd) >= 0.3
}

/** The first moment any of a graphic's layers can be seen, in thirtieths of a second; Infinity when never. */
function firstShown(layers: Layer[], start: number, end: number): number {
  for (let t = start; t < end; t += 1 / 30)
    if (layers.some((l) => l.start <= t && t < l.end && sampleTransform(l.transform, t - l.start, l.end - l.start).opacity > 0.05)) return t
  return Infinity
}

/** Every stretch of output time when something is drawn, merged where gaps are short. */
export function activeSpans(layers: Layer[], duration: number, mergeGap = 0.25): { start: number; end: number }[] {
  const spans = layers
    .map((l) => ({ start: Math.max(0, l.start), end: Math.min(duration, l.end) }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start)
  const out: { start: number; end: number }[] = []
  for (const s of spans) {
    const last = out[out.length - 1]
    if (last && s.start <= last.end + mergeGap) last.end = Math.max(last.end, s.end)
    else out.push({ ...s })
  }
  return out
}

/**
 * Where the captions hold their one steady line in a Short, in pixels down the frame: the baseline of a steady look
 * set at its own height (caption-presets positions), while captions are on. Null where they move round the speaker,
 * are off, or the frame is not a Short's.
 */
function captionLineOf(cut: Cut, frame: Frame): number | null {
  const spec = cut.captions
  if (!spec?.on || frame.shape !== 'vertical') return null
  const style = presetById(spec.preset).style
  const share = style.steady ? style.positions?.[spec.position] : undefined
  return share === undefined ? null : share * frame.height
}

/** The graphics on screen at t, topmost last. */
export function itemsAt(scene: MotionScene, t: number): SceneItem[] {
  return scene.items.filter((i) => t >= i.start && t < i.end)
}

/** The stretches of the frame graphics hold while they are up, on the output clock, for captions to keep out of. */
export function graphicBands(items: Pick<SceneItem, 'start' | 'end' | 'band' | 'bands'>[]): CaptionBand[] {
  return items.flatMap((i) =>
    i.bands?.length ? i.bands : i.band ? [{ start: i.start, end: i.end, top: i.band.top, bottom: i.band.bottom }] : []
  )
}

/** The words said over a split or a cutaway filling the frame, by id, where their captions sit (splitSits). */
function seamSits(cut: Cut, resolved: Resolved, faces: FaceSample[]): Record<string, number> | undefined {
  const sits = splitSits(cut, resolved.words, faces)
  return sits.size === 0 ? undefined : Object.fromEntries(sits)
}

/** Who says each word, by word id, when the speakers were told apart. */
function speakersOf(words: Word[]): Record<string, number> | undefined {
  const known = words.filter((w) => w.speaker !== undefined)
  return known.length ? Object.fromEntries(known.map((w) => [w.id, w.speaker as number])) : undefined
}
