import type { ResolvedWord } from '../../edit/resolve'
import type { MotionCall } from '../schema'
import { wordsBetween } from '../timing'
import type { Animator, Ease, Key, Layer, TextLayer } from '../types'
import { mixColor, tail } from '../anim'
import { numberIn } from './keyword'
import { accentOf, clamp, whenSaid } from './kit'
import { chestOf } from './pops'
import { logoSource } from './logos'
import { lineWidth } from './measure'
import { register, type BuildContext } from './registry'

/**
 * Graphics that type on (docs/research/tech-content.md, build item 5), each measured frame by frame on the creator's
 * own:
 *
 * - list spec: Dave2D's spec card ("MacBook Neo Review", 2:11). Beside the product the room washes to warm white in
 *   half a second, then a teal heading and bulleted lines type on at about 100 characters a second, each line as the
 *   one before ends. A new character is pale cyan and soft on its first frame, bright cyan on its second, then its
 *   own colour, so a glowing edge runs along the line; each bullet fades up over five frames.
 * - list table: Dave2D's comparison table (the same video, near its end). A dark board on the cut; its rules draw
 *   across, left to right, in half a second; the labels type down the rows one row a frame from 0.07 s, the column
 *   heads at 0.13 s and the values at 0.18 s, at about 300 characters a second, the better value in green.
 * - list ticks: Jeff Su's list beside him ("Learn 80% of Claude in Under 20 Minutes", the opening). The frame split,
 *   warm paper on one half with the things he names in grey; each lifts onto a white chip as the clause that names it
 *   starts, and takes its verdict on the word: a green tick just after it, a red cross on it, question marks round it
 *   on one frame, or a quarter bigger over half a second.
 * - chart bars: Dave2D's benchmark board (2:31). A dark board on the cut: the title typed a letter every 0.05 s, each
 *   dim for two frames; the rows' names typed; each track a dot that rings and then opens out; then a row's two bars
 *   grow together in 0.45 s, rows five frames apart, their figures counting up as their digits type in.
 *
 * Nothing here has an exit: each holds still and leaves on the cut, as all three creators' do.
 */

const LIST_STYLES = ['spec', 'table', 'ticks', 'stack'] as const
type ListStyle = (typeof LIST_STYLES)[number]
const CHART_STYLES = ['bars'] as const

/** Frames at the creators' rates, as seconds. */
const f60 = (n: number): number => n / 60
const f24 = (n: number): number => (n * 1001) / 24000

/** Dave2D's face. */
const COND = 'Roboto Condensed Bold'
/** Its capital height as a share of its size. */
const COND_CAP = 1456 / 2048

export const TYPED = {
  /**
   * Dave2D's spec card on a 1080p frame: capitals 38 px tall, the block's left edge 0.671 of the width in, the
   * heading's baseline 0.307 down and the lines' from 0.381, 0.0497 of the height apart, the words 36 px in from
   * the bullets. The room washes to #EDE7E4 over 0.48 s, fast at first, and the heading starts 0.75 s after it began;
   * 87 characters a second on average, 110 at first and slowing to 48 by the last (per line: 1.83, 1.64, 1.33, 1.11
   * and 0.8 a frame at 60 fps).
   */
  spec: {
    cap: 38,
    /** Letter spacing as a share of the size: the heading's and the lines'. */
    headTrack: 0.052,
    lineTrack: 0.07,
    left: 0.671,
    headBase: 0.307,
    firstBase: 0.381,
    pitch: 0.0497,
    indent: 36,
    rate: 87,
    slowing: 1.45,
    wash: { sec: 0.48, ease: { bezier: [0.04, 0.44, 0.92, 1] } as Ease },
    typeAt: f60(44.5),
    /** Cutalong's exit: the lines un-type over 0.24 s, then the wash goes over the last 0.34. */
    exit: { untype: 0.24, wash: 0.34 },
    heading: '#00A9C9',
    ink: '#1B1515',
    bullet: '#00AACE',
    room: [237, 231, 228] as const,
    /** Behind the product, where the room is cut round it. */
    near: '#FDF8F9',
    glow: '#1ED6F5'
  },
  /**
   * Dave2D's table on a 1080p frame: columns 376 px wide (the labels' set right at the first's edge, the values
   * centred in the next, 56 px further on), rows 71.2 px apart on 3 px grey rules, capitals 26 px, heads and all. The
   * rules draw across from the cut in 0.49 s; labels from the fifth frame after it, a row a frame, heads from the
   * ninth, values from the twelfth, a row every 0.82 frames; about 450 characters a second. (Each start is half a frame
   * before the first frame it shows on.) The labels fade up together over 0.3 s from the cut, the heads and values
   * over 0.29 s from 0.09 s, both easing out.
   */
  table: {
    col: 376,
    gap: 56,
    margin: 17,
    pitch: 71.2,
    head: 47,
    cap: 26,
    headCap: 26,
    track: 0.015,
    rate: 450,
    labels: f60(3.5),
    heads: f60(7.5),
    values: f60(10.5),
    valueRows: f60(0.82),
    labelFade: { at: 0.017, sec: 0.3 },
    valueFade: { at: 0.088, sec: 0.29 },
    rules: { at: 0.006, sec: 0.49, ease: { bezier: [0.34, 0.03, 0.68, 1] } as Ease },
    ink: '#FCFCFC',
    best: '#2CEC68',
    rule: '#929292'
  },
  /**
   * Jeff Su's list on a 1080p frame: paper #EEE7E0 to the middle, the things named 102 px type (Figtree) centred
   * half way across it, 292 px apart; a chip #FAF7F4 50 px wider each side than its word and 175 px tall; the marks
   * 126 px discs at 0.837 of the paper's width, with soft shadows.
   */
  ticks: {
    paper: '#EEE7E0',
    seam: '#F8F2EE',
    size: 102,
    pitch: 292,
    across: 0.508,
    marks: 0.837,
    chipPad: 50,
    chipH: 175,
    chipRadius: 24,
    chip: '#FAF7F4',
    grey: '#76706A',
    ink: '#000000',
    disc: 126,
    tick: '#00A700',
    cross: '#DD1A27',
    ask: '#CA6C58',
    tile: '#212124',
    /** The first chip fades up over 0.42 s, the later ones over three frames. */
    firstIn: 0.42,
    lift: f24(3),
    /**
     * A mark's first frame is three quarters of its size and pale; three frames on (at 24 fps) it is 1.05 of its size
     * and solid, and it settles over 0.3 s (measured 94, 116, 130 and 132 px across, on 126).
     */
    pop: { from: 0.75, pale: 0.35, frames: 3, peak: 1.05, settle: 0.3 },
    grow: { by: 1.249, before: 0.31, sec: 0.568, ease: { bezier: [0.75, 0, 0.37, 0.94] } as Ease },
    /**
     * Cutalong's own way in: the paper slides in from its side over 0.6 s, fast and then easing a long way into place;
     * the rows rise 26 px onto it from 0.42 s, 0.06 s apart; question marks spring in 0.025 s apart.
     */
    enter: { sec: 0.6, secTall: 0.85, ease: { bezier: [0.25, 0.5, 0.25, 1] } as Ease, rows: 0.42, each: 0.06, rise: 26, riseSec: 0.32, fade: 0.2, ask: 0.025, askSec: 0.24 }
  },
  /**
   * Dave2D's benchmark board on a 1080p frame: the title's capitals 82 px with their baseline at 280, the legend's
   * squares 60 px at 377, rows 84.7 px apart from 519, names (capitals 28 px) set right at 0.189 of the width, the
   * track from 0.2016 to 0.8505 and 54 px tall, the bars inside it 36 px tall, the figures from 0.8604.
   */
  bars: {
    titleCap: 82,
    /** Letter spacing as a share of the size: the title's, the names', the legend's. */
    titleTrack: 0.052,
    nameTrack: 0.025,
    legendTrack: 0.07,
    titleBase: 280,
    legendY: 377,
    legendBox: 60,
    legendCap: 28,
    firstRow: 519,
    pitch: 84.7,
    nameRight: 0.189,
    trackLeft: 0.2016,
    trackRight: 0.8505,
    trackH: 54,
    barInset: 9,
    barH: 36,
    figures: 0.8604,
    cap: 28,
    /** A letter every 0.0455 s from the cut, each dim for two frames; the names' and figures' newest for one. */
    title: { at: f60(0.5), every: 0.0455 },
    names: { at: f60(1), every: f60(5), rate: 115 },
    /** A row's dot is there as its name starts; its ring draws round it four frames on, over six. */
    ring: f60(4),
    track: { at: 0.35, sec: 0.466, ease: { bezier: [0.65, 0.04, 0.35, 0.96] } as Ease },
    legend: { boxes: 0.267, fill: 0.41, fillSec: 0.13, words: 0.433, rate: 95 },
    bar: { at: 0.557, sec: 0.45, ease: { bezier: [0.33, 0.28, 0.66, 1] } as Ease },
    /**
     * After its bar starts: the first figure counts from 0.202 s for 0.303 s, its digits showing one every two frames
     * from 0.205; the bar between them at 0.276; the second counts from 0.253 s for 0.301 s while hidden, its digits
     * showing from 0.362, one every 0.025 s. Fitted to the counts on each frame.
     */
    count: [
      { at: 0.202, sec: 0.303, ease: { bezier: [0.675, 0.815, 0.705, 0.87] } as Ease, digits: 0.205, each: f60(2) },
      { at: 0.253, sec: 0.301, ease: { bezier: [0.57, 1, 0.87, 1] } as Ease, digits: 0.362, each: 0.025 }
    ],
    dividerAt: 0.276,
    track0: '#060606',
    trackLine: '#464646',
    one: ['#B6B6B6', '#D0D0D0'] as const,
    two: ['#25AFBC', '#2DD9EA'] as const,
    twoInk: '#3DDCD8',
    divider: '#585858'
  }
}

// ---------- Typing ----------

/** How a character arrives: plainly, dim for two frames, or pale and cyan along a glowing edge. */
export type Edge = 'plain' | 'dim' | 'glow'

/**
 * Animators that type a text on, `at` seconds into its layer, one glyph every `each` seconds (spaces cost no time of
 * their own, so a caller spreads a line's time over its glyphs).
 */
export function typeOn(at: number, each: number, edge: Edge, u: number, glow: string = TYPED.spec.glow, dim = 2): Animator[] {
  const appear: Animator = { by: 'char', stagger: each, delay: at, duration: 0, from: { opacity: 0 } }
  if (edge === 'plain') return [appear]
  if (edge === 'dim') return [appear, { by: 'char', stagger: each, delay: at + f60(dim), duration: 0, from: { opacity: 0.4 } }]
  return [
    appear,
    // Half there and soft for a frame,
    { by: 'char', stagger: each, delay: at, duration: f60(1.5), ease: 'linear', from: { opacity: 0.5, blur: 5 * u } },
    // and cyan for two, then its own colour.
    { by: 'char', stagger: each, delay: at + f60(2), duration: 0, from: { color: glow } }
  ]
}

/** Glyphs in a line: what a char animator counts. */
const glyphs = (s: string): number => s.replace(/\s/g, '').length
/** Seconds a glyph, so a line typed at `rate` characters a second (spaces included) takes its time. */
const eachFor = (s: string, rate: number): number => s.length / rate / Math.max(1, glyphs(s))

/** Keys sampled from a bezier move, so a shape that cannot take the curve itself follows it. */
function curve(t0: number, sec: number, from: number, to: number, ease: Ease): Key<number>[] {
  return [
    { t: t0, v: from, ease },
    { t: t0 + sec, v: to }
  ]
}

const rgba = (c: readonly [number, number, number], a: number): string => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`

/** Units of a 1080p frame's height. */
const unitOf = (ctx: BuildContext): number => ctx.frame.height / 1080

const listStyle = (call: Pick<MotionCall, 'style'>): ListStyle =>
  (LIST_STYLES as readonly string[]).includes(call.style) ? (call.style as ListStyle) : 'spec'

// ---------- The spec card ----------

/** The card's lines: each row's label, then " - " and its value when it has one; else the text after the heading. */
export function specLines(call: Pick<MotionCall, 'items' | 'text'>): string[] {
  const rows = call.items
    .map((r) => [r.label.trim(), r.value.trim()].filter(Boolean).join(' - '))
    .filter(Boolean)
  return (rows.length ? rows : call.text.slice(1).map((t) => t.trim()).filter(Boolean)).slice(0, 8)
}

/** The side the card takes: as asked, else away from a face, else the right, as Dave2D's. */
function specSide(ctx: BuildContext): 'left' | 'right' {
  if (ctx.item.place === 'left' || ctx.item.place === 'right') return ctx.item.place
  const face = ctx.faces.reduce<(typeof ctx.faces)[number] | null>((a, f) => (!a || f.w * f.h > a.w * a.h ? f : a), null)
  return face && face.x + face.w / 2 > 0.5 ? 'left' : 'right'
}

function spec(ctx: BuildContext): Layer[] {
  const { frame, item, span } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const u = unitOf(ctx)
  const S = TYPED.spec
  const dark = item.fx.includes('dark')
  const vertical = frame.shape === 'vertical'
  const side = specSide(ctx)
  const heading = (item.text[0] ?? '').trim()
  const lines = specLines(item)
  let cap = S.cap * u * (vertical ? 1.2 : 1)
  let size = cap / COND_CAP
  const headTrack = (s: number): number => s * S.headTrack
  const lineTrack = (s: number): number => s * S.lineTrack
  const widest = (s: number): number =>
    Math.max(
      heading ? lineWidth(heading, COND, s, headTrack(s), true) : 0,
      ...lines.map((l) => S.indent * u * (s / size) + lineWidth(l, COND, s, lineTrack(s)))
    )
  const room = vertical ? W - frame.safe.left - frame.safe.right - W * 0.04 : W * (1 - S.left) - frame.safe.right * 0.6
  const fit = Math.min(1, room / Math.max(1, widest(size)))
  size *= fit
  cap *= fit
  const indent = S.indent * u * fit
  const blockW = widest(size)
  const x0 = vertical ? frame.safe.left + W * 0.03 : side === 'right' ? W * S.left : Math.max(frame.safe.left, W * (1 - S.left) - blockW)
  const pitch = S.pitch * H * (vertical ? 9 / 16 : 1) * fit
  let headBase = vertical ? H * 0.6 : H * S.headBase
  let firstBase = heading ? headBase + (S.firstBase - S.headBase) * (vertical ? H * (9 / 16) : H) * fit : headBase
  // A long card rises so its last line stays clear of the foot.
  const foot = firstBase + pitch * Math.max(0, lines.length - 1)
  const over = foot - (H - frame.safe.bottom - cap)
  if (over > 0) {
    headBase -= over
    firstBase -= over
  }
  const roomColour = dark ? ([10, 10, 12] as const) : S.room
  const ink = dark ? '#F4F2F0' : S.ink
  const out: Layer[] = []
  // The room washes over, leaving the product: where the Mac has cut the product out, the whole picture round it, as
  // Dave2D's is; where it has not, the side the card takes, fading out towards the product.
  const washW = vertical ? W : W * 0.56
  const washH = vertical ? H * 0.52 : H
  const stops: [number, string][] = [
    [0, rgba(roomColour, 0)],
    [0.24, rgba(roomColour, 1)],
    [1, rgba(roomColour, 1)]
  ]
  // Cutalong's own way out, where Dave2D's ends on the cut (fx ["cut"] keeps that): the lines un-type backwards
  // together, then the room comes back.
  const leaves = !item.fx.includes('cut') && end - start > S.typeAt + 1.6
  const washIn = { keys: [...curve(0, S.wash.sec, 0, 1, S.wash.ease), ...(leaves ? tail([S.exit.wash, 1, 'in-out-quad'], [0, 0]) : [])] }
  out.push(
    {
      kind: 'shape',
      start,
      end,
      shape: { type: 'rect', w: W, h: H },
      // Near white behind the product, warming to the room's colour on the card's side, as Dave2D's is.
      fill: dark
        ? rgba(roomColour, 1)
        : {
            gradient: 'linear',
            angle: vertical ? 90 : side === 'right' ? 0 : 180,
            stops: [
              [0, S.near],
              [0.3, S.near],
              [0.55, rgba(roomColour, 1)],
              [1, rgba(roomColour, 1)]
            ]
          },
      matte: { from: 'objects', mode: 'alpha', invert: true, only: 'with' },
      transform: { x: W / 2, y: H / 2, opacity: washIn }
    },
    {
      kind: 'shape',
      start,
      end,
      shape: { type: 'rect', w: washW, h: washH },
      fill: { gradient: 'linear', angle: vertical ? 90 : side === 'right' ? 0 : 180, stops },
      matte: { from: 'objects', mode: 'alpha', invert: true, only: 'without' },
      transform: {
        x: vertical ? W / 2 : side === 'right' ? W - washW / 2 : washW / 2,
        y: vertical ? H - washH / 2 : H / 2,
        opacity: washIn
      }
    }
  )
  // One stream of typing, the heading then each line as the one before ends, slowing as it goes: by a share u of its
  // time it has typed 1 - (1 - u)^1.45 of its characters, as Dave2D's does.
  const strings = [...(heading ? [heading] : []), ...lines]
  const total = strings.reduce((n, x) => n + x.length, 0)
  const sec = total / S.rate
  const when = (k: number): number => S.typeAt + sec * (1 - Math.pow(Math.max(0, 1 - k / Math.max(1, total)), 1 / S.slowing))
  let k = 0
  const typed = (str: string, base: number, x: number, fill: string, upper: boolean, track: number): { layer: TextLayer; at: number } => {
    const at = when(k)
    const last = when(k + str.length - 1)
    k += str.length
    return {
      at,
      layer: {
        kind: 'text',
        start,
        end,
        text: str,
        font: { family: COND, size, tracking: track, uppercase: upper },
        fill,
        align: 'left',
        valign: 'baseline',
        animators: [
          ...typeOn(at, (last - at) / Math.max(1, glyphs(str) - 1), 'glow', u),
          ...(leaves
            ? [{ by: 'char' as const, out: true, order: 'backward' as const, stagger: S.exit.untype / Math.max(1, glyphs(str) - 1), delay: S.exit.wash, duration: 0, from: { opacity: 0 } }]
            : [])
        ],
        transform: { x, y: base }
      }
    }
  }
  if (heading) out.push(typed(heading, headBase, x0, S.heading, true, headTrack(size)).layer)
  lines.forEach((l, i) => {
    const base = firstBase + i * pitch
    const { layer, at } = typed(l, base, x0 + indent, ink, false, lineTrack(size))
    out.push(
      {
        kind: 'shape',
        start,
        end,
        shape: { type: 'ellipse', w: cap * 0.35, h: cap * 0.35 },
        fill: S.bullet,
        transform: {
          x: x0 + cap * 0.18,
          y: base - cap * 0.5,
          opacity: {
            keys: [
              { t: 0, v: 0, ease: 'hold' },
              { t: at, v: 0.25, ease: 'out-quad' },
              { t: at + f60(5), v: 1 },
              ...(leaves ? tail([S.exit.wash + 0.04, 1, 'in-quad'], [S.exit.wash - 0.02, 0]) : [])
            ]
          },
          scale: { keys: [{ t: at, v: 0.6, ease: 'out-quad' }, { t: at + f60(5), v: 1 }, ...(leaves ? tail([S.exit.wash + 0.04, 1, 'in-quad'], [S.exit.wash - 0.02, 0.5]) : [])] }
        }
      },
      layer
    )
  })
  return out
}

// ---------- The table ----------

interface TableRow {
  label: string
  /** Each value as runs of words, the better ones (between *asterisks*, or the whole value marked left or right) green. */
  cells: { text: string; runs: { text: string; best: boolean }[] }[]
}

/** A value's runs: its *starred* words and the rest. */
function runsOf(value: string, whole: boolean): { text: string; runs: { text: string; best: boolean }[] } {
  const runs = value
    .split(/(\*[^*]+\*)/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (/^\*.+\*$/.test(p) ? { text: p.slice(1, -1).trim(), best: true } : { text: p, best: whole }))
  return { text: runs.map((r) => r.text).join(' '), runs }
}

/** A table's rows: each row's label and its values, split on "|" (or its value and note), *starred* or marked left or right as the better. */
export function tableRows(call: Pick<MotionCall, 'items'>): TableRow[] {
  return call.items
    .filter((r) => r.label.trim() || r.value.trim())
    .slice(0, 12)
    .map((r) => {
      const parts = [...r.value.split('|'), ...(r.note.trim() ? [r.note] : [])].map((p) => p.trim()).filter(Boolean)
      const mark = r.mark.trim().toLowerCase()
      return {
        label: r.label.trim(),
        cells: parts.slice(0, 3).map((p, i) => runsOf(p, (mark === 'left' && i === 0) || (mark === 'right' && i === parts.length - 1)))
      }
    })
}

/** A dark board lit from a little above the middle, as both Dave2D's boards are. */
function board(ctx: BuildContext): Layer[] {
  const { frame, span } = ctx
  const W = frame.width
  const H = frame.height
  return [
    { kind: 'shape', start: span.start, end: span.end, shape: { type: 'rect', w: W, h: H }, fill: '#090909', transform: { x: W / 2, y: H / 2 } },
    {
      kind: 'shape',
      start: span.start,
      end: span.end,
      // A rect, not an ellipse: the light is a circle the size of its longer side either way, and a rect's edge stays
      // out of the frame on a tall one too.
      shape: { type: 'rect', w: W * 1.25, h: H * 1.5 },
      fill: { gradient: 'radial', stops: [[0, '#1D1D1D'], [0.45, '#161616'], [0.8, '#0C0C0C'], [1, 'rgba(9, 9, 9, 0)']] },
      transform: { x: W / 2, y: H * 0.42 }
    }
  ]
}

/** A layer and all in it starting `d` seconds later, its keys with it. */
function later(l: Layer, d: number): Layer {
  const moved = { ...l, start: l.start + d } as Layer
  return moved.kind === 'group' ? ({ ...moved, children: moved.children.map((c) => later(c, d)) } as Layer) : moved
}

/**
 * How a board comes in, Cutalong's own way rather than on a cut (the owner, 2 December 2026: "they don't need to just
 * pop in"): it rises a twentieth of the frame into place out of nothing as it settles from a touch larger, over a
 * third of a second, and what is on it starts as it lands. fx ["cut"] keeps the creator's hard cut.
 */
export const BOARD_IN = { sec: 0.34, rise: 0.05, from: 1.035, content: 0.2, ease: 'out-quart' as Ease }

function boardIn(ctx: BuildContext, layers: Layer[], grounds: number): Layer[] {
  if (ctx.item.fx.includes('cut')) return layers
  const { frame, span } = ctx
  const W = frame.width
  const H = frame.height
  const B = BOARD_IN
  return [
    {
      kind: 'group',
      start: span.start,
      end: span.end,
      transform: {
        x: W / 2,
        y: { keys: [{ t: 0, v: H / 2 + H * B.rise, ease: B.ease }, { t: B.sec, v: H / 2 }] },
        anchorX: W / 2,
        anchorY: H / 2,
        scale: { keys: [{ t: 0, v: B.from, ease: B.ease }, { t: B.sec, v: 1 }] },
        opacity: { keys: [{ t: 0, v: 0, ease: 'out-quad' }, { t: B.sec * 0.5, v: 1 }] }
      },
      children: [...layers.slice(0, grounds), ...layers.slice(grounds).map((l) => later(l, B.content))]
    }
  ]
}

function table(ctx: BuildContext): Layer[] {
  const { frame, item, span } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const u = unitOf(ctx)
  const T = TYPED.table
  const rows = tableRows(item)
  const heads = item.text.map((t) => t.trim()).filter(Boolean).slice(0, 3)
  const n = Math.max(1, heads.length, ...rows.map((r) => r.cells.length))
  // On a wide frame, Dave2D's own columns. On a Short his would leave the words small in the middle of an empty board
  // (the plan's critic, 2 December 2026), so there the columns fit their words, capitals about 32 px across 1080.
  const vertical = frame.shape === 'vertical'
  const wordsAt = (sz: number): { label: number; value: number } => ({
    label: Math.max(1, ...rows.map((r) => lineWidth(r.label, COND, sz, sz * T.track))),
    value: Math.max(1, ...heads.map((h) => lineWidth(h, COND, sz, sz * T.track)), ...rows.flatMap((r) => r.cells.map((c) => lineWidth(c.text, COND, sz, sz * T.track))))
  })
  let s: number
  let col: number
  let labelCol: number
  if (vertical) {
    s = (W / 1080) * 1.25
    const fitTo = (sv: number): { label: number; value: number; total: number } => {
      const w = wordsAt((T.cap * sv) / COND_CAP)
      const label = w.label + 40 * sv
      const value = w.value + 70 * sv
      return { label, value, total: label + T.gap * sv + value * n + T.margin * sv }
    }
    let f = fitTo(s)
    if (f.total > W * 0.94) {
      s *= (W * 0.94) / f.total
      f = fitTo(s)
    }
    s = Math.min(s, (H * 0.88) / (T.head + T.pitch * rows.length))
    f = fitTo(s)
    labelCol = f.label
    col = f.value
  } else {
    const natural = (T.col * (n + 1) + T.gap + T.margin) * u
    s = u * Math.min(1, (W * 0.92) / natural, (H * 0.88) / ((T.head + T.pitch * rows.length) * u))
    col = T.col * s
    labelCol = col
  }
  const total = labelCol + T.gap * s + col * n + T.margin * s
  const left = W / 2 - total / 2 - (vertical ? 0 : 10 * s)
  const pitch = T.pitch * s
  const top = H / 2 - ((T.head + T.pitch * rows.length) * s) / 2
  const firstRule = top + T.head * s
  const size = (T.cap * s) / COND_CAP
  const headSize = (T.headCap * s) / COND_CAP
  const labelRight = left + labelCol
  const centreOf = (i: number): number => left + labelCol + T.gap * s + col / 2 + i * col
  const out: Layer[] = [...board(ctx)]
  // The rules, drawn across together.
  for (let r = 0; r <= rows.length; r++) {
    out.push({
      kind: 'shape',
      start,
      end,
      shape: { type: 'rect', w: total, h: 3 * s, x: total / 2 },
      fill: T.rule,
      transform: { x: left, y: firstRule + r * pitch, scaleX: { keys: curve(T.rules.at, T.rules.sec, 0, 1, T.rules.ease) } }
    })
  }
  const fitted = (s0: string, room: number, sz: number): number => Math.min(sz, (sz * room) / Math.max(1, lineWidth(s0, COND, sz, sz * T.track)))
  const cell = (
    text: string,
    at: number,
    x: number,
    y: number,
    align: 'left' | 'center' | 'right',
    fill: string,
    sz: number,
    room: number,
    runs?: { text: string; best: boolean }[]
  ): TextLayer => {
    const fs = fitted(text, room, sz)
    const mixed = runs && runs.some((r) => r.best) && runs.some((r) => !r.best)
    return {
      kind: 'text',
      start,
      end,
      text,
      ...(mixed ? { spans: runs.map((r) => ({ text: r.text, color: r.best ? T.best : T.ink })) } : {}),
      font: { family: COND, size: fs, tracking: fs * T.track },
      fill: runs && runs.every((r) => r.best) ? T.best : fill,
      align,
      valign: 'middle',
      animators: typeOn(at, eachFor(text, T.rate), 'plain', s),
      transform: { x, y }
    }
  }
  const labels: Layer[] = []
  const values: Layer[] = heads.map((h, i) => cell(h, T.heads, centreOf(i), firstRule - 36 * s, 'center', T.ink, headSize, col * 0.94))
  // The labels one row a frame, a long one holding the next back a little.
  let at = T.labels
  rows.forEach((r, i) => {
    const y = firstRule + (i + 0.5) * pitch
    if (i > 0) at += Math.max(f60(1), rows[i - 1].label.length / T.rate - f60(0.5))
    if (r.label) labels.push(cell(r.label, at, labelRight, y, 'right', T.ink, size, labelCol * 0.96))
    r.cells.forEach((c, j) => values.push(cell(c.text, T.values + i * T.valueRows, centreOf(j), y, 'center', T.ink, size, col * 0.94, c.runs)))
  })
  // Each column of words fades up as a whole while it types: the labels first, then the heads and values together.
  const fade = (f: { at: number; sec: number }): { keys: Key<number>[] } => ({ keys: [{ t: f.at, v: 0, ease: 'out-quad' }, { t: f.at + f.sec, v: 1 }] })
  out.push(
    { kind: 'group', start, end, transform: { opacity: fade(T.labelFade) }, children: labels },
    { kind: 'group', start, end, transform: { opacity: fade(T.valueFade) }, children: values }
  )
  return boardIn(ctx, out, 2)
}

// ---------- The ticked list ----------

type Mark = 'tick' | 'cross' | 'ask' | 'grow'

/** What a row's mark asks for: a tick (pro, yes), a cross (con, no), question marks (ask, ?) and growing (hi, grow); any of them. */
export function marksOf(mark: string): Mark[] {
  const out = new Set<Mark>()
  for (const w of mark.toLowerCase().split(/[\s,+/]+/).filter(Boolean)) {
    if (['pro', 'yes', 'tick', 'check', '✓'].includes(w)) out.add('tick')
    else if (['con', 'no', 'cross', 'x', '✗'].includes(w)) out.add('cross')
    else if (['ask', '?', 'unsure', 'question'].includes(w)) out.add('ask')
    else if (['hi', 'grow', 'big'].includes(w)) out.add('grow')
  }
  return [...out]
}

/** The word a row is named on: its anchor, else the first word of its label said from `from` on. */
function namedWord(ctx: BuildContext, label: string, at: string, from: number): ResolvedWord | null {
  const t = at ? ctx.time(at) : whenSaid(ctx.tl, label.split(/\s+/)[0] ?? '', from, ctx.span.end - 0.2)
  if (t === null) return null
  return wordsBetween(ctx.tl, t - 0.02, t + 0.02)[0] ?? null
}

/**
 * When the clause naming a word starts: the word after the last comma, stop or pause before it, within 1.3 s. With
 * none so near, 0.6 s before the word, so the chip (which lifts a tenth of a second before its clause) lifts 0.7 s
 * before it, as Jeff Su's first does.
 */
export function clauseStart(words: ResolvedWord[], named: ResolvedWord): number {
  const before = words.filter((w) => w.outStart < named.outStart - 1e-6).sort((a, b) => b.outStart - a.outStart)
  let from = named.outStart
  let next = named
  for (const w of before) {
    if (/[,.;:!?]$/.test(w.text.trim()) || next.outStart - w.outEnd > 0.25) return from
    if (named.outStart - w.outStart > 1.3) break
    from = w.outStart
    next = w
  }
  return named.outStart - 0.6
}

function ticks(ctx: BuildContext): Layer[] {
  const { frame, item, span, theme } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const u = unitOf(ctx)
  const K = TYPED.ticks
  const vertical = frame.shape === 'vertical'
  const side = item.place === 'right' ? 'right' : 'left'
  // The paper takes half the frame, stopping short of a face.
  let paperW = vertical ? W : W * 0.499
  if (!vertical) {
    for (const f of ctx.faces) {
      const edge = side === 'left' ? f.x * W - W * 0.02 : W - (f.x + f.w) * W - W * 0.02
      if (edge < paperW) paperW = Math.max(W * 0.3, edge)
    }
  }
  const paperH = vertical ? H * 0.42 : H
  const paperTop = vertical ? H - paperH : 0
  const paperX = side === 'left' || vertical ? 0 : W - paperW
  const along = (f: number): number => (side === 'left' || vertical ? paperX + paperW * f : paperX + paperW * (1 - f))
  const rows = item.items.filter((r) => r.label.trim()).slice(0, 6)
  // The list's scale (a narrower paper, a vertical frame), and the words' own: a long name shrinks only once the column
  // has moved as far over as it can.
  const k = u * Math.min(1, vertical ? 0.8 : paperW / (W * 0.499))
  const d = K.disc * k
  const gap = 16 * k
  const mx = along(K.marks)
  const edge = paperW * 0.06
  const reach = Math.abs(mx - along(0)) - d / 2 - gap - edge
  const widest = Math.max(1, ...rows.map((r) => lineWidth(r.label.trim(), 'Figtree', K.size * k)))
  const fit = Math.min(1, reach / (widest + 2 * K.chipPad * k))
  const size = K.size * k * fit
  const s = k * fit
  const chipW = widest * fit + 2 * K.chipPad * s
  const pitch = Math.min(K.pitch * k, (paperH * 0.82) / Math.max(1, rows.length))
  const middle = vertical ? paperTop + paperH * 0.5 : H * 0.492
  const want = along(K.across)
  const flush = side === 'left' || vertical ? mx - d / 2 - gap - chipW / 2 : mx + d / 2 + gap + chipW / 2
  const cx = side === 'left' || vertical ? Math.min(want, flush) : Math.max(want, flush)
  // Cutalong's own way in, where Jeff Su's is there on the cut (fx ["cut"] keeps that): the paper slides in from its
  // side as the shot makes room, then each thing named rises onto it in turn.
  const entering = !item.fx.includes('cut')
  const E = K.enter
  // Up a Short's height it has further to come, so longer.
  const slideSec = vertical ? E.secTall : E.sec
  const along2 = (v: number, offset: number): number | { keys: Key<number>[] } =>
    entering ? { keys: [{ t: 0, v: v + offset, ease: E.ease }, { t: slideSec, v }] } : v
  const off = vertical ? paperH : side === 'left' ? -paperW : paperW
  const slideX = (x: number): number | { keys: Key<number>[] } => (vertical ? x : along2(x, off))
  const slideY = (y: number): number | { keys: Key<number>[] } => (vertical ? along2(y, off) : y)
  const out: Layer[] = [
    { kind: 'shape', start, end, shape: { type: 'rect', w: paperW, h: paperH }, fill: K.paper, transform: { x: slideX(paperX + paperW / 2), y: slideY(paperTop + paperH / 2) } }
  ]
  if (!vertical) {
    out.push({
      kind: 'shape',
      start,
      end,
      shape: { type: 'rect', w: 8 * u, h: H },
      fill: K.seam,
      transform: { x: slideX(side === 'left' ? paperW - 4 * u : W - paperW + 4 * u), y: H / 2 }
    })
  }
  // The brand's icon in a dark tile at the paper's top corner.
  if (item.icon.trim() && !vertical) {
    const tile = 143 * k
    const tx = side === 'left' ? 49 * k + tile / 2 : W - 49 * k - tile / 2
    const ty = 47 * k + tile / 2
    const name = item.icon.trim().replace(/^(?:si|brand|icon):/, '')
    out.push(
      { kind: 'shape', start, end, shape: { type: 'rect', w: tile, h: tile, radius: tile * 0.12 }, fill: K.tile, transform: { x: slideX(tx), y: ty } },
      {
        kind: 'image',
        start,
        end,
        ...logoSource({ name: item.icon.trim(), value: item.icon.trim(), at: '' }, theme),
        fallback: { text: name.slice(0, 2).toUpperCase(), family: 'Figtree Bold', color: '#FFFFFF' },
        w: tile * 0.78,
        h: tile * 0.78,
        fit: 'contain',
        transform: { x: slideX(tx), y: ty }
      }
    )
  }
  const paperLayers = out.length
  // When each row is named (in any order: Jeff Su lists Chat, Cowork, Code and names them Chat, Code, Cowork), and
  // when its chip lifts: as the clause naming it starts, the one before dropping back as it does.
  const said = wordsBetween(ctx.tl, start - 2, end)
  const named = rows.map((r) => namedWord(ctx, r.label.trim(), r.at.trim(), start - 0.3))
  const order = rows
    .map((_, i) => i)
    .sort((a, b) => (named[a]?.outStart ?? Infinity) - (named[b]?.outStart ?? Infinity) || a - b)
  const length = end - start
  const lifts = new Array<number>(rows.length).fill(0)
  order.forEach((i, k) => {
    const w = named[i]
    const even = 0.6 + ((length - 1.2) * k) / Math.max(1, rows.length)
    const want = w ? clauseStart(said, w) - 0.1 - start : even
    const floor = k === 0 ? (entering ? E.rows + rows.length * E.each + 0.1 : 0.25) : lifts[order[k - 1]] + 0.3
    lifts[i] = clamp(want, floor, Math.max(floor, length - 0.4))
  })
  const rowSlices: [number, number][] = []
  rows.forEach((r, i) => {
    const fromLayer = out.length
    const y = middle + (i - (rows.length - 1) / 2) * pitch
    const label = r.label.trim()
    const tw = lineWidth(label, 'Figtree', size)
    const lift = lifts[i]
    const rank = order.indexOf(i)
    const fadeIn = rank === 0 ? K.firstIn : K.lift
    const drop = rank + 1 < order.length ? lifts[order[rank + 1]] : null
    const chipOpacity: Key<number>[] = [
      { t: 0, v: 0, ease: 'hold' },
      { t: lift, v: 0, ease: 'out-quad' },
      { t: lift + fadeIn, v: 1, ease: 'hold' },
      ...(drop !== null ? ([{ t: drop, v: 1, ease: 'in-out-quad' }, { t: drop + K.lift, v: 0 }] as Key<number>[]) : [])
    ]
    const inkKeys: Key<string>[] = [
      { t: 0, v: K.grey, ease: 'hold' },
      { t: lift, v: K.grey, ease: 'out-quad' },
      { t: lift + fadeIn, v: K.ink, ease: 'hold' },
      ...(drop !== null ? ([{ t: drop, v: K.ink, ease: 'in-out-quad' }, { t: drop + K.lift, v: K.grey }] as Key<string>[]) : [])
    ]
    const marks = marksOf(r.mark)
    const w = named[i]
    const wordStart = w ? w.outStart - start : lift + 0.7
    // A word's end as transcribed can run on into a pause; no word is said for longer than 0.6 s.
    const wordEnd = w ? Math.min(w.outEnd, w.outStart + 0.6) - start : lift + 1
    const grow = marks.includes('grow')
    const growAt = wordEnd - K.grow.before
    out.push({
      kind: 'group',
      start,
      end,
      transform: {
        x: cx,
        y,
        ...(grow ? { scale: { keys: curve(Math.max(lift, growAt), K.grow.sec, 1, K.grow.by, K.grow.ease) } } : {})
      },
      children: [
        {
          kind: 'shape',
          start,
          end,
          shape: { type: 'rect', w: tw + 2 * K.chipPad * s, h: K.chipH * s, radius: K.chipRadius * s },
          fill: K.chip,
          transform: { opacity: { keys: chipOpacity } }
        },
        {
          kind: 'text',
          start,
          end,
          text: label,
          font: { family: 'Figtree', size },
          fill: { keys: inkKeys },
          align: 'center',
          valign: 'middle'
        }
      ]
    })
    const pop = (land: number): { scale: { keys: Key<number>[] }; opacity: { keys: Key<number>[] } } => ({
      scale: {
        keys: [
          { t: land - f24(K.pop.frames), v: K.pop.from, ease: 'out-quad' },
          { t: land, v: K.pop.peak, ease: 'in-out-quad' },
          { t: land + K.pop.settle, v: 1 }
        ]
      },
      opacity: { keys: [{ t: 0, v: 0, ease: 'hold' }, { t: land - f24(K.pop.frames) - 0.002, v: K.pop.pale, ease: 'linear' }, { t: land, v: 1 }] }
    })
    const disc = (fill: string, glyph: Layer, land: number): Layer => ({
      kind: 'group',
      start,
      end,
      transform: { x: mx, y, ...pop(land) },
      children: [
        { kind: 'shape', start, end, shape: { type: 'ellipse', w: d, h: d }, fill, effects: { shadow: { color: 'rgba(0, 0, 0, 0.32)', blur: d * 0.11, x: d * 0.02, y: d * 0.05 } } },
        glyph
      ]
    })
    const stroke = { color: '#FFFFFF', width: d * 0.1, cap: 'round' as const, join: 'round' as const }
    // A tick lands just after its word ends, its check drawn on from the short stroke over six frames; a cross on the
    // word, its strokes growing out of the middle as long.
    const drawn = (land: number, from: number): { keys: Key<number>[] } => ({
      keys: [
        { t: land - f24(K.pop.frames) - 0.002, v: from, ease: 'linear' },
        { t: land + f24(3), v: 1 }
      ]
    })
    if (marks.includes('tick')) {
      const land = wordEnd + 0.085
      out.push(
        disc(
          K.tick,
          { kind: 'shape', start, end, shape: { type: 'path', d: `M ${-0.23 * d} ${0.01 * d} L ${-0.07 * d} ${0.16 * d} L ${0.24 * d} ${-0.15 * d}` }, stroke, trim: { end: drawn(land, 0.08) } },
          land
        )
      )
    } else if (marks.includes('cross')) {
      const a = 0.16 * d
      const land = wordStart + 0.095
      out.push(
        disc(
          K.cross,
          { kind: 'shape', start, end, shape: { type: 'path', d: `M ${-a} ${-a} L ${a} ${a} M ${a} ${-a} L ${-a} ${a}` }, stroke, transform: { scale: drawn(land, 0.15) } },
          land
        )
      )
    }
    // Question marks round it, all on one frame.
    if (marks.includes('ask')) {
      const cw = (tw + 2 * K.chipPad * s) / 2
      const ch = (K.chipH * s) / 2
      const at = wordEnd + 0.45
      const spots: [number, number, number][] = [
        [-1.15, -1.46, -8],
        [-0.05, -1.65, 6],
        [1.16, -1.0, 10],
        [-1.2, -0.1, -4],
        [-1.14, 1.49, 7],
        [-0.36, 1.58, -6],
        [0.5, 1.49, 4],
        [1.16, 1.26, 9]
      ]
      for (const [q, [dx, dy, rot]] of spots.entries()) {
        out.push({
          kind: 'text',
          start,
          end,
          text: '?',
          font: { family: 'Figtree SemiBold', size: size * 0.92 },
          fill: K.ask,
          align: 'center',
          valign: 'middle',
          // Jeff Su's are all there on one frame; Cutalong's spring in one after another.
          transform: {
            x: cx + dx * cw * (grow ? K.grow.by : 1),
            y: y + dy * ch * (grow ? K.grow.by : 1),
            rotation: rot,
            opacity: { keys: [{ t: 0, v: 0, ease: 'hold' }, { t: at + (entering ? q * E.ask : 0), v: 1 }] },
            ...(entering ? { scale: { keys: [{ t: at + q * E.ask, v: 0.2, ease: 'back-out' as const }, { t: at + q * E.ask + E.askSec, v: 1 }] } } : {})
          }
        })
      }
    }
    rowSlices.push([fromLayer, out.length])
  })
  if (!entering) return out
  // Each row and its marks rise onto the paper in turn once it has landed.
  return [
    ...out.slice(0, paperLayers),
    ...rowSlices.map(([a, b], i): Layer => {
      const at = E.rows + i * E.each
      return {
        kind: 'group',
        start,
        end,
        transform: {
          y: { keys: [{ t: at, v: E.rise * k, ease: 'out-cubic' }, { t: at + E.riseSec, v: 0 }] },
          opacity: { keys: [{ t: 0, v: 0, ease: 'hold' }, { t: at, v: 0, ease: 'out-quad' }, { t: at + E.fade, v: 1 }] }
        },
        children: out.slice(a, b)
      }
    })
  ]
}

// ---------- Cutalong's own: the stack ----------

/**
 * Cutalong's own look, not a creator's: a compact frosted card of facts under the chin on a Short, or beside the
 * speaker on a wide video, never over the face. It rises into place out of nothing; each row slides out from behind
 * the card's edge as it is said, an accent bar growing beside it and its value typing on in the accent along a
 * glowing edge. It holds still, and drops away as the small things do.
 */
export const STACK = {
  label: 40,
  head: 26,
  row: 76,
  pad: 30,
  gap: 34,
  bar: { w: 6, h: 32, gap: 20 },
  card: 'rgba(14, 16, 22, 0.8)',
  edge: 'rgba(255, 255, 255, 0.12)',
  in: { sec: 0.34, rise: 30, from: 0.96, ease: 'out-quart' as Ease },
  rowIn: { sec: 0.36, by: 44, ease: 'out-cubic' as Ease, value: 0.12, rate: 40 }
}

function stack(ctx: BuildContext): Layer[] {
  const { frame, item, span, theme } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const K = STACK
  const vertical = frame.shape === 'vertical'
  const rows = item.items.filter((r) => r.label.trim() || r.value.trim()).slice(0, 5)
  const heading = (item.text[0] ?? '').trim()
  const accent = accentOf(item.color, theme)
  const glow = mixColor(accent, '#FFFFFF', 0.55)
  const LABEL = 'Inter SemiBold'
  const VALUE = 'Inter ExtraBold'
  let s = vertical ? (W / 1080) * 1.2 : H / 1080
  const widths = (sc: number): { label: number; value: number; head: number } => ({
    label: Math.max(0, ...rows.map((r) => lineWidth(r.label.trim(), LABEL, K.label * sc))),
    value: Math.max(0, ...rows.map((r) => lineWidth(r.value.trim(), VALUE, K.label * sc))),
    head: heading ? lineWidth(heading, LABEL, K.head * sc, K.head * sc * 0.12, true) : 0
  })
  const cardWidth = (sc: number): number => {
    const w = widths(sc)
    return Math.max(w.head, K.bar.w * sc + K.bar.gap * sc + w.label + (w.value ? K.gap * sc + w.value : 0)) + 2 * K.pad * sc
  }
  const room = vertical ? W * 0.86 : W * 0.4
  if (cardWidth(s) > room) s *= room / cardWidth(s)
  const w = widths(s)
  const cardW = cardWidth(s)
  const headH = heading ? K.head * s * 1.9 : 0
  const cardH = 2 * K.pad * s + headH + rows.length * K.row * s - (K.row - K.label * 1.25) * s
  // Under the chin on a Short; beside the speaker, on the side with more room, on a wide video.
  const { cx, chin, face } = chestOf(ctx)
  let x: number
  let y: number
  if (vertical) {
    x = cx
    y = Math.min(chin + H * 0.035 + cardH / 2, H * 0.78 - cardH / 2)
  } else {
    const fx = face ? (face.x + face.w / 2) * W : W / 2
    const right = !face || fx < W / 2
    x = right ? Math.max(fx + (face ? (face.w / 2) * W : 0) + W * 0.04 + cardW / 2, W * 0.72) : Math.min(fx - (face ? (face.w / 2) * W : 0) - W * 0.04 - cardW / 2, W * 0.28)
    x = clamp(x, cardW / 2 + W * 0.04, W - cardW / 2 - W * 0.04)
    y = H * 0.5
  }
  const left = x - cardW / 2
  const top = y - cardH / 2
  // When each row comes: on its own word, else on the first word of it said, else one after another.
  let from = start - 0.3
  const times = rows.map((r, i) => {
    const t = r.at.trim() ? ctx.time(r.at.trim()) : whenSaid(ctx.tl, (r.label.trim() || r.value.trim()).split(/\s+/)[0] ?? '', from, end - 0.3)
    if (t !== null) from = t + 0.05
    const even = K.in.sec + 0.1 + i * 0.35
    return clamp(t === null ? even : t - start - 0.08, K.in.sec * 0.6, Math.max(K.in.sec, end - start - 0.8))
  })
  for (let i = 1; i < times.length; i++) times[i] = Math.max(times[i], times[i - 1] + 0.12)
  // The card grows down to hold each row as it comes, its top edge still.
  const heightFor = (n: number): number => 2 * K.pad * s + headH + (n > 0 ? n * K.row * s - (K.row - K.label * 1.25) * s : 0)
  const grow: Key<number>[] = [
    { t: 0, v: heightFor(0) / cardH, ease: 'hold' },
    ...times.flatMap((t, i): Key<number>[] => [
      { t, v: heightFor(i) / cardH, ease: 'out-cubic' },
      { t: t + 0.3, v: heightFor(i + 1) / cardH, ease: 'hold' }
    ])
  ]
  const inner: Layer[] = []
  if (heading) {
    inner.push({
      kind: 'text',
      start,
      end,
      text: heading,
      font: { family: LABEL, size: K.head * s, tracking: K.head * s * 0.12, uppercase: true },
      fill: accent,
      align: 'left',
      valign: 'baseline',
      animators: typeOn(K.in.sec * 0.6, 1 / 50, 'glow', s, glow),
      transform: { x: left + K.pad * s, y: top + K.pad * s + K.head * s * 0.75 }
    })
  }
  rows.forEach((r, i) => {
    const t = times[i]
    const mid = top + K.pad * s + headH + i * K.row * s + K.label * s * 0.62
    const bx = left + K.pad * s + (K.bar.w * s) / 2
    const lx = left + K.pad * s + K.bar.w * s + K.bar.gap * s
    const value = r.value.trim()
    const row: Layer[] = [
      {
        kind: 'shape',
        start,
        end,
        shape: { type: 'rect', w: K.bar.w * s, h: K.bar.h * s, radius: (K.bar.w * s) / 2 },
        fill: accent,
        transform: { x: bx, y: mid, scaleY: { keys: [{ t, v: 0, ease: 'back-out' as Ease }, { t: t + 0.3, v: 1 }] } }
      },
      {
        kind: 'group',
        start,
        end,
        // Out from behind the card's edge: what is left of the bar is not drawn.
        mask: { shape: { type: 'rect', w: cardW - (lx - left) - K.pad * s * 0.4, h: K.row * s, x: lx + (cardW - (lx - left) - K.pad * s * 0.4) / 2, y: mid } },
        transform: {
          x: { keys: [{ t, v: -K.rowIn.by * s, ease: K.rowIn.ease }, { t: t + K.rowIn.sec, v: 0 }] },
          opacity: { keys: [{ t: 0, v: 0, ease: 'hold' }, { t, v: 0, ease: 'out-quad' }, { t: t + 0.18, v: 1 }] }
        },
        children: [
          { kind: 'text', start, end, text: r.label.trim(), font: { family: LABEL, size: K.label * s }, fill: '#FFFFFF', align: 'left', valign: 'middle', transform: { x: lx, y: mid } }
        ]
      }
    ]
    if (value) {
      row.push({
        kind: 'text',
        start,
        end,
        text: value,
        font: { family: VALUE, size: K.label * s, tabular: true },
        fill: accent,
        align: 'right',
        valign: 'middle',
        animators: typeOn(t + K.rowIn.value, eachFor(value, K.rowIn.rate), 'glow', s, glow),
        transform: { x: left + cardW - K.pad * s, y: mid }
      })
    }
    inner.push(...row)
  })
  return [
    {
      kind: 'group',
      start,
      end,
      transform: {
        x,
        y: { keys: [{ t: 0, v: y + K.in.rise * s, ease: K.in.ease }, { t: K.in.sec, v: y }] },
        anchorX: x,
        anchorY: y,
        scale: { keys: [{ t: 0, v: K.in.from, ease: K.in.ease }, { t: K.in.sec, v: 1 }] },
        opacity: { keys: [{ t: 0, v: 0, ease: 'out-quad' }, { t: K.in.sec * 0.5, v: 1 }] }
      },
      children: [
        {
          kind: 'shape',
          start,
          end,
          shape: { type: 'rect', w: cardW, h: cardH, radius: 26 * s },
          fill: K.card,
          stroke: { color: K.edge, width: 2 * s },
          mask: {
            shape: { type: 'rect', w: cardW + 4 * s, h: cardH + 4 * s, radius: 26 * s },
            transform: { anchorY: -cardH / 2 - 2 * s, y: -cardH / 2 - 2 * s, scaleY: { keys: grow } }
          },
          transform: { x, y }
        },
        ...inner
      ]
    }
  ]
}

// ---------- The bar chart ----------

interface BarRow {
  label: string
  values: number[]
  shown: string[]
}

/** A chart's rows: each row's label and one or two figures ("3400 | 8600", or its value and note); else its values. */
export function barRows(call: Pick<MotionCall, 'items' | 'values'>): BarRow[] {
  const rows = call.items
    .map((r) => {
      const parts = [...r.value.split('|'), ...(r.note.trim() ? [r.note] : [])].map((p) => p.trim()).filter(Boolean)
      const figures = parts.map((p) => numberIn(p)).filter((x): x is NonNullable<typeof x> => x !== null).slice(0, 2)
      return { label: r.label.trim(), values: figures.map((f) => f.to), shown: parts.slice(0, figures.length) }
    })
    .filter((r) => r.values.length > 0)
  if (rows.length) return rows.slice(0, 6)
  return call.values.slice(0, 6).map((v, i) => ({ label: String(i + 1), values: [v], shown: [String(v)] }))
}

function bars(ctx: BuildContext): Layer[] {
  const { frame, item, span } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const u = unitOf(ctx)
  const B = TYPED.bars
  const rows = barRows(item)
  const series = Math.max(1, ...rows.map((r) => r.values.length))
  const title = (item.text[0] ?? '').trim()
  const names = item.text.slice(1, 1 + series).map((t) => t.trim())
  const legend = series > 1 || names.some(Boolean)
  const max = Math.max(1e-9, ...rows.flatMap((r) => r.values))
  // Laid out on a wide frame's design; a vertical one takes it narrower.
  const s = frame.shape === 'wide' ? u : (W / 1920) * 1.0
  const block = (B.firstRow + (rows.length - 1) * B.pitch + B.trackH / 2 - (B.titleBase - B.titleCap)) * s
  const top = H * 0.46 - block / 2 - (B.titleBase - B.titleCap) * s
  const Y = (y: number): number => top + y * s
  const X = (f: number): number => f * W
  const out: Layer[] = [...board(ctx)]
  if (title) {
    const size = (B.titleCap * s) / COND_CAP
    out.push({
      kind: 'text',
      start,
      end,
      text: title,
      font: { family: COND, size, tracking: size * B.titleTrack, uppercase: true },
      fill: { gradient: 'linear', angle: 90, stops: [[0, '#FFFFFF'], [1, '#D5D5D5']] },
      align: 'center',
      valign: 'baseline',
      animators: typeOn(B.title.at, B.title.every, 'dim', s),
      transform: { x: W / 2, y: Y(B.titleBase) }
    })
  }
  const labelSize = (B.cap * s) / COND_CAP
  const labelTrack = labelSize * B.nameTrack
  const legendSize = (B.legendCap * s) / COND_CAP
  const legendTrack = legendSize * B.legendTrack
  if (legend) {
    const box = B.legendBox * s
    const words = names.map((n, i) => n || `Series ${i + 1}`)
    const widths = words.map((w) => lineWidth(w, COND, legendSize, legendTrack, true))
    const each = widths.map((w) => box + 24 * s + w)
    const whole = each.reduce((a, b) => a + b, 0) + 94 * s * (words.length - 1)
    let x = W / 2 - whole / 2
    words.forEach((w, i) => {
      const fill = i === 0 && series > 1 ? '#FFFFFF' : '#2DDBEC'
      const bx = x + box / 2
      const y = Y(B.legendY)
      out.push(
        { kind: 'shape', start, end, shape: { type: 'rect', w: box, h: box, radius: box * 0.24 }, fill: '#000000', stroke: { color: '#414141', width: 4 * s }, transform: { x: bx, y, opacity: { keys: [{ t: 0, v: 0, ease: 'hold' }, { t: B.legend.boxes, v: 1 }] } } },
        { kind: 'shape', start, end, shape: { type: 'rect', w: box - 14 * s, h: box - 14 * s, radius: box * 0.18 }, fill, transform: { x: bx, y, opacity: { keys: [{ t: B.legend.fill, v: 0, ease: 'out-quad' }, { t: B.legend.fill + B.legend.fillSec, v: 1 }] } } },
        {
          kind: 'text',
          start,
          end,
          text: w,
          font: { family: COND, size: legendSize, tracking: legendTrack, uppercase: true },
          fill: '#FFFFFF',
          align: 'left',
          valign: 'middle',
          animators: typeOn(B.legend.words, eachFor(w, B.legend.rate), 'dim', s, undefined, 1),
          transform: { x: x + box + 24 * s, y }
        }
      )
      x += each[i] + 94 * s
    })
  }
  const trackL = X(B.trackLeft)
  const trackR = X(B.trackRight)
  const th = B.trackH * s
  const line = 3.5 * s
  const barL = trackL + B.barInset * s
  const innerW = trackR - B.barInset * s - barL
  const bh = B.barH * s
  rows.forEach((r, i) => {
    const y = Y(B.firstRow + i * B.pitch)
    const row = i * B.names.every
    // The name, typed with a dim edge.
    out.push({
      kind: 'text',
      start,
      end,
      text: r.label,
      font: { family: COND, size: labelSize, tracking: labelTrack, uppercase: true },
      fill: '#FFFFFF',
      align: 'right',
      valign: 'middle',
      animators: typeOn(B.names.at + row, eachFor(r.label, B.names.rate), 'dim', s, undefined, 1),
      transform: { x: X(B.nameRight), y }
    })
    // The track: a dark dot that rings, then opens out to the right.
    const dotAt = B.names.at + row
    const openAt = B.track.at + row
    const appear = { keys: [{ t: 0, v: 0, ease: 'hold' as const }, { t: dotAt, v: 1 }] }
    const cap = (x: number | { keys: Key<number>[] }): Layer => ({
      kind: 'shape',
      start,
      end,
      shape: { type: 'ellipse', w: th, h: th, startAngle: -90 },
      fill: B.track0,
      stroke: { color: B.trackLine, width: line },
      trim: { end: { keys: [{ t: dotAt + B.ring, v: 0, ease: 'out-quad' }, { t: dotAt + B.ring + f60(6), v: 1 }] } },
      transform: { x, y, opacity: appear }
    })
    const bodyW = trackR - trackL - th
    const open = curve(openAt, B.track.sec, 0, 1, B.track.ease)
    out.push(
      cap(trackL + th / 2),
      cap({ keys: curve(openAt, B.track.sec, trackL + th / 2, trackR - th / 2, B.track.ease) }),
      { kind: 'shape', start, end, shape: { type: 'rect', w: bodyW, h: th - line, x: bodyW / 2 }, fill: B.track0, transform: { x: trackL + th / 2, y, scaleX: { keys: open } } },
      ...[-1, 1].map(
        (side): Layer => ({
          kind: 'shape',
          start,
          end,
          shape: { type: 'rect', w: bodyW, h: line, x: bodyW / 2 },
          fill: B.trackLine,
          transform: { x: trackL + th / 2, y: y + side * (th / 2 - line / 2), scaleX: { keys: open } }
        })
      )
    )
    // The bars, the second series under the first, growing together and showing a gradient fixed to the track.
    const barAt = B.bar.at + row
    const lengthOf = (v: number): number => bh + (v / max) * (innerW - bh)
    const order = r.values.map((v, k) => ({ v, k })).reverse()
    for (const { v, k } of order) {
      const colours = series > 1 && k === 0 ? B.one : B.two
      const len = lengthOf(v)
      out.push({
        kind: 'shape',
        start,
        end,
        shape: { type: 'rect', w: innerW, h: bh, radius: bh / 2, x: barL + innerW / 2, y },
        fill: { gradient: 'linear', angle: 0, stops: [[0, colours[0]], [1, colours[1]]] },
        ...(k === 0 && series > 1 ? { effects: { shadow: { color: 'rgba(0, 0, 0, 0.45)', blur: 6 * s, x: 3 * s } } } : {}),
        mask: {
          shape: { type: 'rect', w: innerW, h: bh + 2, radius: bh / 2, x: -innerW / 2, y },
          transform: { x: { keys: curve(barAt, B.bar.sec, barL, barL + len, B.bar.ease) } }
        }
      })
    }
    // The figures, counting up as their digits type in.
    const figSize = labelSize
    let fx = X(B.figures)
    r.values.forEach((v, k) => {
      const n = numberIn(r.shown[k]) ?? { to: v, decimals: 0, prefix: '', suffix: '', group: false }
      const C = B.count[k] ?? B.count[0]
      const final = `${n.prefix ?? ''}${r.shown[k].replace(/^\D*/, '').replace(/\D*$/, '')}${n.suffix ?? ''}`
      out.push({
        kind: 'text',
        start,
        end,
        text: final,
        font: { family: COND, size: figSize, tabular: true },
        fill: series > 1 && k === 0 ? '#FFFFFF' : B.twoInk,
        align: 'left',
        valign: 'middle',
        count: {
          from: 0,
          to: n.to,
          decimals: n.decimals,
          prefix: n.prefix,
          suffix: n.suffix,
          group: n.group,
          progress: { keys: curve(barAt + C.at, C.sec, 0, 1, C.ease) }
        },
        animators: typeOn(barAt + C.digits, C.each, 'dim', s, undefined, 1),
        transform: { x: fx, y }
      })
      fx += lineWidth(final, COND, figSize) + 16 * s
      if (k === 0 && r.values.length > 1) {
        out.push({
          kind: 'shape',
          start,
          end,
          shape: { type: 'rect', w: 5 * s, h: 30 * s },
          fill: B.divider,
          transform: { x: fx + 2.5 * s, y, opacity: { keys: [{ t: 0, v: 0, ease: 'hold' }, { t: barAt + B.dividerAt, v: 1 }] } }
        })
        fx += 20 * s
      }
    })
  })
  return boardIn(ctx, out, 2)
}

// ---------- Registering ----------

register({
  kind: 'list',
  title: 'Typed list',
  about:
    'Words that type on, as tech reviewers set their data. spec is a spec card beside the product, as Dave2D sets one, on a held shot of the product with room beside it (his is locked off; on a shot that moves the wash would catch the product): the room on that side washes to warm white and a teal heading (text[0], the product) and bulleted lines type on with a glowing cyan edge; each row is a line, its label and value joined by " - ", like {label: "sRGB", value: "98%"}; place left or right, else away from a face; fx ["dark"] washes dark with white words. table is a comparison on a dark board, as Dave2D compares two laptops: text is the column heads, like ["MacBook Neo", "MacBook Air 13"], and each row a label and its values split by "|", like {label: "RAM", value: "8GB | *16GB*"}, the better between *asterisks* in green; up to 12 rows, typed down the board in a third of a second. ticks is a list beside the speaker on warm paper, as Jeff Su opens his videos: each row is a thing named, at the word that names it, and mark its verdict: pro (a green tick just after the word), con (a red cross on it), ask (question marks round it) or hi (it grows a quarter bigger), or two of them, like "hi ask"; icon a brand logo for the paper’s corner; place is the paper’s side, left by default, and the shot moves over to make room. stack is Cutalong’s own: a compact frosted card of facts under the chin on a Short, or beside the speaker on a wide video, never over the face; each row (label and value, like {label: "Chrome", value: "1080p"}, at the word it comes on) slides out as it is said, its value typing on in the accent; text[0] an optional small heading; up to five rows. Each comes in and goes by moving; fx ["cut"] keeps a creator’s own hard cut for spec, table and ticks.',
  styles: LIST_STYLES,
  places: ['', 'left', 'right'],
  length: 5,
  lead: 0,
  underCaptions: true,
  coversFor: (call) => (listStyle(call) === 'table' ? 'card' : undefined),
  room: (call) => (listStyle(call) === 'ticks' ? (call.place === 'right' ? 'right' : 'left') : null),
  cutouts: (call) => (listStyle(call) === 'spec' ? 'objects' : null),
  fields: [
    { slot: 'text', index: 0, label: 'Heading' },
    { slot: 'items', label: 'Rows' },
    { slot: 'icon', label: 'Logo' }
  ],
  example: {
    call: {
      from: 'w8',
      to: '4s',
      style: 'spec',
      text: ['MacBook Neo'],
      items: [
        { label: '2408 x 1506', value: '60Hz' },
        { label: '509 Nits' },
        { label: 'sRGB', value: '98%' },
        { label: 'P3', value: '76%' }
      ]
    },
    says: 'the display’s specs typed on beside the laptop'
  },
  check: (call) => {
    if (call.style && !(LIST_STYLES as readonly string[]).includes(call.style)) return `A typed list is ${LIST_STYLES.join(', ')}; ${call.style} is not one of them.`
    const style = listStyle(call)
    if (style === 'spec' && specLines(call).length === 0) return 'A spec card needs a line or two to type.'
    if (style === 'table') {
      const rows = tableRows(call)
      if (rows.length === 0 || rows.every((r) => r.cells.length === 0)) return 'A table needs rows with values, like {label: "RAM", value: "8GB | 16GB"}.'
    }
    if (style === 'ticks' && call.items.filter((r) => r.label.trim()).length < 2) return 'A ticked list needs at least two things named.'
    if (style === 'stack' && call.items.every((r) => !r.label.trim() && !r.value.trim())) return 'A stack needs a row or two, like {label: "Chrome", value: "1080p"}.'
    return null
  },
  build: (ctx) => ({ spec, table, ticks, stack })[listStyle(ctx.item)](ctx),
  pictures: (call) => (listStyle(call) === 'ticks' && /^a\d+$/.test(call.icon.trim()) ? [call.icon.trim()] : []),
  name: (call) => {
    const style = listStyle(call)
    if (style === 'table') return `a table of ${tableRows(call).length} rows`
    if (style === 'stack') return `a stack of ${call.items.length}`
    if (style === 'ticks') return `a ticked list of ${call.items.filter((r) => r.label.trim()).length}`
    const what = (call.text[0] ?? '').trim()
    return what ? `${what}’s specs typed on` : 'a spec card'
  }
})

register({
  kind: 'chart',
  title: 'Bar chart',
  about:
    'A benchmark board, as Dave2D sets his scores: a dark board, the title (text[0]) typed letter by letter, a row a thing, each with a track that opens out and one or two bars that grow together, their figures counting up at the end. Each row is a label and its figures, like {label: "MacBook Neo", value: "3400 | 8600"} for two scores, the first light and the second teal; text[1] and text[2] name the two for the legend, like ["Geekbench", "Single core", "Multi core"]. Up to six rows, scaled to the biggest figure. It holds and leaves on the cut; 4 to 6 seconds.',
  styles: CHART_STYLES,
  places: [],
  length: 5,
  lead: 0,
  covers: 'card',
  fields: [
    { slot: 'text', index: 0, label: 'Title' },
    { slot: 'text', index: 1, label: 'First figure' },
    { slot: 'text', index: 2, label: 'Second figure' },
    { slot: 'items', label: 'Rows' }
  ],
  example: {
    call: {
      from: 'w14',
      to: '5s',
      text: ['Geekbench', 'Single core', 'Multi core'],
      items: [
        { label: 'MacBook Neo', value: '3400 | 8600' },
        { label: 'MacBook Air M1', value: '2400 | 8400' },
        { label: 'MacBook Air M4', value: '3600 | 14700' }
      ]
    },
    says: 'the scores as bars on a dark board'
  },
  check: (call) => {
    if (call.style && !(CHART_STYLES as readonly string[]).includes(call.style)) return `A bar chart is ${CHART_STYLES.join(', ')}; ${call.style} is not one of them.`
    return barRows(call).length ? null : 'A bar chart needs rows with figures, like {label: "MacBook Neo", value: "3400 | 8600"}.'
  },
  build: bars,
  name: (call) => {
    const what = (call.text[0] ?? '').trim()
    return what ? `${what} as bars` : `a bar chart of ${barRows(call).length}`
  }
})

