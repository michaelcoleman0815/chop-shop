import { tail } from '../anim'
import type { MotionCall } from '../schema'
import type { Fill, Key, Layer, Shadow, Stroke, TextLayer } from '../types'
import { counterTimes } from './counter'
import { numberIn } from './keyword'
import { clamp, whenSaid } from './kit'
import { logoSource } from './logos'
import { textWidth } from './measure'
import { chestOf } from './pops'
import { register, type BuildContext } from './registry'

/**
 * A badge that stays up across the cuts and changes as the speaker names each thing (docs/research/tech-content.md,
 * "The big channels"), each kind measured frame by frame on the creator's own:
 *
 * - tag: Mrwhosetheboss's price tag ("World's most expensive keyboard"). A glossy pill at the top that turns over
 *   like a three-sided drum to each new price, its colour climbing from blue to green as the price climbs.
 * - total: Linus's running "Total Cost:" ("How Expensive is the Fastest PC"). A green figure that counts up each
 *   part's price in about 1.2 s, with a tilted "+$X" that pops as each count lands.
 * - disc: Mrwhosetheboss's logo disc ("Which AI is smartest?"). A white disc with the subject's logo that flips like
 *   a coin to the next as it is named.
 * - number: Matt Wolfe's big green number over the chest. It pops out of a thin streak, rolls its digits to each
 *   new number, and drops out of the frame.
 * - swap: Fireship's year. A plain figure at the top that changes on one frame, just before each is said.
 */

const STYLES = ['tag', 'total', 'disc', 'number', 'swap'] as const
type Style = (typeof STYLES)[number]
/** auto is where each kind sat in the creator's own: the tag, the total and the year at the top, the rest on the chest. */
const PLACES = ['auto', 'top', 'chest'] as const

/** Frames at the creators' own rates, as seconds. */
const f30 = (n: number): number => n / 30
const f60 = (n: number): number => n / 60

export const BADGE = {
  /**
   * Mrwhosetheboss's tag, in design units of a 1080-wide Short: 0.388 of the width by 0.099 of the height, its middle
   * 0.1505 down, the price's figures 0.044 of the height tall.
   */
  tag: { w: 419, h: 190, middle: 0.1505, figures: 84 },
  /**
   * How far the drum has turned on each frame of the tag's change at 30 fps, from the scan of $2 to $10 (and $350 to
   * $500): the old face tips away below as the new one comes over the top, a third of a turn in ten frames.
   */
  turn: [0, 0.09, 0.31, 0.45, 0.575, 0.66, 0.75, 0.82, 0.88, 0.93, 1],
  /** The tag's first pop: 0.67 of its width on its first frame, 1.07 two frames on, settled two after that. */
  tagIn: [0.67, 1.07, 1],
  /**
   * The colour climbing with the price, sampled off the tag's lower half at each of its twelve prices, $2 to $20,000:
   * blue, indigo, violet, magenta, red, orange, light orange, gold, lime, green, deep green and teal.
   */
  climb: ['#1F32E8', '#4A28F5', '#731AF2', '#AB0FDA', '#D01817', '#C14519', '#FA8A35', '#CAA60B', '#8ABF00', '#2BB200', '#1E9A0C', '#05A16E'],
  /**
   * Linus's total: "Total Cost:" with capitals 0.026 of the height at 0.107, figures 0.065 of it at 0.185; each part
   * counts in 1.28 s, straight, from the word that names it.
   */
  total: { label: 50, labelY: 0.107, figures: 125, figuresY: 0.185, green: '#25FE00', count: 1.28 },
  /**
   * The "+$X" as each count lands, its width on each 60 fps frame against its settled width: 0.26, 0.76, 1.0, 1.12,
   * 1.16, 1.12, 1.07, 1.02, 1.0; it holds about 0.9 s and shrinks back away over five frames.
   */
  plus: { size: 0.55, tilt: -15, hold: 0.9 },
  /** Mrwhosetheboss's disc: 0.282 of the width across, its middle at 0.79 of the height. */
  disc: { size: 305, middle: 0.79 },
  /** How much of the new disc shows on each 30 fps frame of a flip, as it turns face on. */
  flip: [0.21, 0.34, 0.7, 0.88, 0.96, 1],
  /**
   * Matt Wolfe's number: figures 0.1 of the height over the chest, 0.75 to 0.87 down; out of a streak at 0.66 of its
   * width, to 1.08 six frames on and back to its size, rolled to the next in five frames, dropped out in six.
   */
  number: { figures: 0.1, middle: 0.81, green: '#3A9232', roll: f30(5), drop: f30(6) },
  /** Fireship's year: figures 0.096 of the height, centred 0.16 down, changing a frame or two before it is said. */
  swap: { figures: 184, middle: 0.16, lead: 0.05 }
}

/**
 * A drum of three faces, each a little short of the drum's side so a sliver shows between them as it turns: each
 * face's middle is this far from the axis, as a share of its height (the new face's middle rises 0.28 of it, the old
 * one's falls 0.45, a frame's blur apart).
 */
const APOTHEM = 0.38

export interface BadgeStep {
  /** As written: "$20,000", "ChatGPT", "2006". */
  label: string
  /** A logo or picture for a disc: si:slug, brand:Name, icon:name or an asset id. */
  value: string
  at: string
  /** Its figure, when it is a number. */
  n: number | null
}

/** What a badge steps through: its rows, or its values. Twelve at most. */
export function badgeSteps(call: { items: Pick<MotionCall['items'][number], 'label' | 'value' | 'at'>[]; values: number[] }): BadgeStep[] {
  const rows = call.items
    .map((r) => ({ label: r.label.trim() || r.value.trim(), value: r.value.trim(), at: r.at.trim() }))
    .filter((r) => r.label)
  const steps = rows.length
    ? rows
    : call.values.filter((v) => Number.isFinite(v)).map((v) => ({ label: String(v), value: '', at: '' }))
  return steps.slice(0, 12).map((s) => ({ ...s, n: numberIn(s.label)?.to ?? null }))
}

const styleOf = (call: Pick<MotionCall, 'style'>): Style =>
  (STYLES as readonly string[]).includes(call.style) ? (call.style as Style) : 'tag'

/**
 * When each step comes, in seconds from the badge's start, `lead` before it is said: on its own word, else when the
 * figure or the name is said, else shared out over the badge. The first is no earlier than the start.
 */
export function stepTimes(ctx: BuildContext, steps: BadgeStep[], lead: number, gap: number): number[] {
  const { span } = ctx
  const length = span.end - span.start
  if (steps.every((s) => s.n !== null)) {
    return counterTimes(ctx, steps.map((s) => ({ value: s.n as number, at: s.at })), 0, gap).map((t) => Math.max(0, t - lead))
  }
  let from = span.at - 0.2
  const found = steps.map((s): number | null => {
    const t = s.at ? ctx.time(s.at) : whenSaid(ctx.tl, s.label.split(/\s+/)[0] ?? '', from, span.end - 0.3)
    if (t !== null) from = t + 0.1
    return t === null ? null : t - span.start
  })
  if (found[0] === null) found[0] = Math.max(0, span.at - span.start)
  const out: number[] = []
  found.forEach((t, i) => {
    const even = (found[0] as number) + ((length - 0.6 - (found[0] as number)) * i) / Math.max(1, steps.length)
    const want = t ?? even
    out.push(i === 0 ? Math.max(0, want - lead) : clamp(Math.max(want - lead, out[i - 1] + gap), 0, Math.max(0, length - 0.3)))
  })
  return out
}

/** A colour mixed toward another: 0 keeps it, 1 is the other. */
function mix(a: string, b: string, k: number): string {
  const p = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const [x, y] = [p(a), p(b)]
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join('')}`
}

/** Each step's colour on the tag: its rank among the prices, low blue to high green, as the climb runs. */
export function climbColours(steps: BadgeStep[]): string[] {
  const ramp = BADGE.climb
  if (steps.length === 1) return [ramp[0]]
  const numbers = steps.every((s) => s.n !== null)
  const order = numbers ? [...steps.map((s) => s.n as number)].sort((a, b) => a - b) : []
  return steps.map((s, i) => {
    const rank = numbers ? order.indexOf(s.n as number) : i
    return ramp[Math.round((rank * (ramp.length - 1)) / (steps.length - 1))]
  })
}

/** The badge's own size: the creators' design units, smaller on a wide frame, where it is seen bigger. */
const unitOf = (ctx: BuildContext): number => ctx.frame.u * (ctx.frame.shape === 'vertical' ? 1 : 0.72)

/**
 * Where a block w by h centred on (x, y) goes at the top: as the creator set it on a Short; on a wide frame at the
 * top of the safe area, unless that would sit on the head (the face Vision finds, and the hair above it, about 0.45
 * of the face's height), when it moves to the top corner with more room beside it. The owner sits higher in a wide
 * frame than Mrwhosetheboss's guests do in a Short, where the tag clears both heads.
 */
function topOf(ctx: BuildContext, w: number, h: number, middle: number): { x: number; y: number } {
  const { frame } = ctx
  const W = frame.width
  const H = frame.height
  const x = W / 2
  if (frame.shape === 'vertical') return { x, y: H * middle }
  const y = frame.safe.top + h / 2
  const face = chestOf(ctx).face
  if (!face || y + h / 2 + H * 0.015 <= (face.y - face.h * 0.45) * H) return { x, y }
  const roomLeft = face.x * W - frame.safe.left
  const roomRight = W - frame.safe.right - (face.x + face.w) * W
  const m = W * 0.015
  return roomLeft >= roomRight
    ? { x: clamp(frame.safe.left + w / 2, w / 2, face.x * W - m - w / 2), y }
    : { x: clamp(W - frame.safe.right - w / 2, (face.x + face.w) * W + m + w / 2, W - w / 2), y }
}

/** Where a block goes on the chest: its top just under the chin, centred on the body. */
function chestBlock(ctx: BuildContext, h: number): { x: number; y: number } {
  const { cx, chin } = chestOf(ctx)
  const bottom = ctx.frame.height - ctx.frame.safe.bottom * 0.5
  return { x: cx, y: Math.min(chin + ctx.frame.height * 0.01 + h / 2, bottom - h / 2) }
}

const placeOf = (ctx: BuildContext, style: Style): 'top' | 'chest' => {
  const p = ctx.item.place
  if (p === 'top' || p === 'chest') return p
  return style === 'disc' || style === 'number' ? 'chest' : 'top'
}

/** Keys sampled from a curve every 60th of a second over [t0, t0 + d], straight between. */
function sampled(t0: number, d: number, at: (p: number) => number): Key<number>[] {
  const n = Math.max(2, Math.round(d * 60))
  return Array.from({ length: n + 1 }, (_, i) => ({ t: t0 + (d * i) / n, v: at(i / n) }))
}

/** How far the drum has turned at p of its change: the measured frames, straight between. */
export function turnAt(p: number): number {
  const c = BADGE.turn
  const x = clamp(p, 0, 1) * (c.length - 1)
  const i = Math.min(c.length - 2, Math.floor(x))
  return c[i] + (c[i + 1] - c[i]) * (x - i)
}

const ROLL = f30(BADGE.turn.length - 1)

/** A face of the tag: the glossy pill in its colour, the white ring inside it, and the price in white italic. */
function tagFace(ctx: BuildContext, label: string, colour: string, u: number, start: number, end: number): Layer[] {
  const { w, h, figures } = BADGE.tag
  const gloss: Fill = {
    gradient: 'linear',
    angle: 90,
    stops: [
      [0, mix(colour, '#FFFFFF', 0.3)],
      [0.455, mix(colour, '#FFFFFF', 0.4)],
      [0.47, colour],
      [1, mix(colour, '#000000', 0.12)]
    ]
  }
  const size = (figures / 0.7) * u
  const shown = label.length > 7 ? (size * 7) / label.length : size
  return [
    {
      kind: 'shape',
      start,
      end,
      shape: { type: 'rect', w: w * u, h: h * u, radius: 24 * u },
      fill: gloss,
      stroke: { color: mix(colour, '#000000', 0.35), width: 3 * u },
      effects: { shadow: { color: 'rgba(0, 0, 0, 0.3)', blur: 14 * u, y: 5 * u } }
    },
    {
      kind: 'shape',
      start,
      end,
      shape: { type: 'rect', w: (w - 25) * u, h: (h - 25) * u, radius: 15 * u },
      stroke: { color: '#FFFFFF', width: 5.5 * u }
    },
    {
      kind: 'text',
      start,
      end,
      text: label,
      font: { family: 'Montserrat Bold', size: shown, slant: 0.2 },
      fill: '#FFFFFF',
      stroke: { color: '#FFFFFF', width: 2.6 * u },
      align: 'center',
      valign: 'middle',
      transform: { y: 2 * u },
      effects: { shadow: { color: 'rgba(18, 10, 64, 0.85)', blur: 2 * u, x: 6 * u, y: 7 * u } }
    }
  ]
}

function tag(ctx: BuildContext, steps: BadgeStep[]): Layer[] {
  const { span } = ctx
  const { start, end } = span
  const length = end - start
  const u = unitOf(ctx)
  const w = BADGE.tag.w * u
  const h = BADGE.tag.h * u
  const at = placeOf(ctx, 'tag') === 'chest' ? chestBlock(ctx, h) : topOf(ctx, w, h, BADGE.tag.middle)
  const colours = climbColours(steps)
  // The drum starts to turn just before the price is said: a tenth of a turn a frame after.
  const times = stepTimes(ctx, steps, 0.015, ROLL + 0.05)
  const turn = (deg: (p: number) => number, t0: number): { y: Key<number>[]; s: Key<number>[] } => {
    const angle = (p: number): number => (deg(turnAt(p)) * Math.PI) / 180
    return {
      y: sampled(t0, ROLL, (p) => APOTHEM * h * Math.sin(angle(p))),
      s: sampled(t0, ROLL, (p) => Math.max(0, Math.cos(angle(p))))
    }
  }
  const faces = steps.map((s, i): Layer => {
    const comes = i === 0 ? 0 : times[i]
    const goes = i + 1 < steps.length ? times[i + 1] : null
    const y: Key<number>[] = []
    const sy: Key<number>[] = []
    if (i > 0) {
      const t = turn((p) => -120 + 120 * p, comes)
      y.push(...t.y)
      sy.push(...t.s)
    } else {
      y.push({ t: 0, v: 0 })
      sy.push({ t: 0, v: 1 })
    }
    if (goes !== null) {
      const t = turn((p) => 120 * p, goes)
      y.push(...t.y)
      sy.push(...t.s)
    }
    const until = goes === null ? end : start + Math.min(length, goes + ROLL)
    return {
      kind: 'group',
      start: start + comes,
      end: until,
      transform: { y: { keys: y.map((k) => ({ ...k, t: k.t - comes })) }, scaleY: { keys: sy.map((k) => ({ ...k, t: k.t - comes })) } },
      children: tagFace(ctx, s.label, colours[i], u, start + comes, until)
    }
  })
  const [a, b, c] = BADGE.tagIn
  return [
    {
      kind: 'group',
      start,
      end,
      motionBlur: { shutter: 1 / 40, samples: 8 },
      transform: {
        x: at.x,
        y: at.y,
        scale: {
          keys: [
            { t: 0, v: a, ease: 'out-quad' },
            { t: f30(2), v: b, ease: 'in-out-quad' },
            { t: f30(4), v: c },
            ...tail([0.17, 1, 'in-expo'], [0, 0])
          ]
        }
      },
      children: faces
    }
  ]
}

/** A figure written as a step writes it: the step's own prefix, grouping and decimals. */
function written(value: number, like: string): string {
  const n = numberIn(like)
  const decimals = n?.decimals ?? 0
  const fixed = Math.abs(value).toFixed(decimals)
  const [whole, frac] = fixed.split('.')
  const group = n?.group || Math.abs(value) >= 10000
  const grouped = group ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : whole
  return `${value < 0 ? '-' : ''}${n?.prefix ?? ''}${grouped}${frac !== undefined ? `.${frac}` : ''}${n?.suffix ?? ''}`
}

const outline = (width: number): Stroke => ({ color: '#000000', width, join: 'round' })
const hard = (u: number, x: number, y: number): Shadow => ({ color: 'rgba(0, 0, 0, 0.92)', blur: 1.5 * u, x: x * u, y: y * u })

function total(ctx: BuildContext, steps: BadgeStep[]): Layer[] {
  const { span } = ctx
  const { start, end } = span
  const length = end - start
  const u = unitOf(ctx)
  const T = BADGE.total
  const parts = steps.filter((s) => s.n !== null)
  if (!parts.length) return []
  // Written as the steps are: the first one's currency, and grouped when any of them is.
  const first = numberIn(parts[0].label)
  const grouped = parts.some((s) => numberIn(s.label)?.group)
  const like = grouped && first && !first.group ? `${first.prefix ?? ''}1,000${first.suffix ?? ''}` : parts[0].label
  const n = numberIn(like)
  const label = (ctx.item.text[0] ?? '').trim() || 'Total cost:'
  const sums = parts.reduce<number[]>((a, s) => [...a, (a[a.length - 1] ?? 0) + (s.n as number)], [])
  const sum = sums[sums.length - 1]
  const figSize = (T.figures / 0.7) * u
  const labelSize = (T.label / 0.7) * u
  const widest = Math.max(...sums.map((v) => textWidth(written(v, like), 'Montserrat Bold', figSize)))
  const blockH = (T.figuresY - T.labelY) * 1920 * u + figSize
  const block = placeOf(ctx, 'total') === 'chest' ? chestBlock(ctx, blockH) : topOf(ctx, widest * 1.4, blockH, (T.labelY + T.figuresY) / 2)
  const gap = (T.figuresY - T.labelY) * 1920 * u
  const labelY = block.y - gap / 2
  const figY = block.y + gap / 2
  const x = block.x
  const times = stepTimes(ctx, parts, 0.08, 0.5)
  // Each count runs 1.2 s, or less when the next part comes sooner.
  const lands = times.map((t, i) => Math.min(t + T.count, i + 1 < times.length ? times[i + 1] - 0.05 : length - 0.1))
  const progress: Key<number>[] = [{ t: 0, v: 0 }]
  times.forEach((t, i) => {
    progress.push({ t, v: (sums[i - 1] ?? 0) / (sum || 1) }, { t: Math.max(t + 0.05, lands[i]), v: sums[i] / (sum || 1) })
  })
  const fade = { keys: [{ t: 0, v: 0 }, { t: f30(4), v: 1 }, ...tail([0.33, 1], [0, 0])] }
  const pluses = parts.map((s, i): Layer | null => {
    const L = lands[i]
    if (L >= length - 0.05) return null
    const nextCount = i + 1 < times.length ? times[i + 1] : length
    const go = Math.max(L + f60(9), Math.min(L + f60(8) + BADGE.plus.hold, nextCount - f60(5)))
    const after = written(sums[i], like)
    const w = textWidth(after, 'Montserrat Bold', figSize)
    const size = figSize * BADGE.plus.size
    const text = `+${s.label.replace(/^\+/, '')}`
    const pw = textWidth(text, 'Montserrat Bold', size)
    return {
      kind: 'group',
      start: start + L,
      end: start + Math.min(length, go + f60(5)),
      // Its middle under the figure's last digit and a little past it, at the figures' foot.
      transform: {
        x: x + w / 2 - 0.13 * w,
        y: figY + figSize * 0.4,
        rotation: BADGE.plus.tilt,
        scale: {
          keys: [
            { t: 0, v: 0.26, ease: 'out-cubic' },
            { t: f60(4), v: 1.16, ease: 'in-out-quad' },
            { t: f60(8), v: 1 },
            { t: go - L, v: 1, ease: 'out-quad' },
            { t: go - L + f60(1), v: 1.14, ease: 'in-cubic' },
            { t: go - L + f60(5), v: 0.2 }
          ]
        }
      },
      children: [
        {
          kind: 'text',
          start: start + L,
          end: start + Math.min(length, go + f60(5)),
          text,
          font: { family: 'Montserrat Bold', size },
          fill: T.green,
          stroke: outline(size * 0.075),
          align: 'center',
          valign: 'middle',
          effects: { shadow: hard(u, 4, 5) }
        }
      ]
    }
  })
  const figure: TextLayer = {
    kind: 'text',
    start,
    end,
    text: written(sum, like),
    font: { family: 'Montserrat Bold', size: figSize },
    fill: T.green,
    stroke: outline(figSize * 0.075),
    align: 'center',
    valign: 'middle',
    transform: { x, y: figY },
    effects: { shadow: hard(u, 7, 9) },
    count: {
      from: 0,
      to: sum,
      decimals: n?.decimals ?? 0,
      prefix: n?.prefix ?? '',
      suffix: n?.suffix ?? '',
      group: !!n?.group || Math.abs(sum) >= 10000,
      progress: { keys: progress }
    }
  }
  return [
    {
      kind: 'group',
      start,
      end,
      transform: { opacity: fade },
      children: [
        {
          kind: 'text',
          start,
          end,
          text: label,
          font: { family: 'Montserrat Bold', size: labelSize },
          fill: '#FFFFFF',
          stroke: outline(labelSize * 0.09),
          align: 'center',
          valign: 'middle',
          transform: { x, y: labelY },
          effects: { shadow: hard(u, 3, 4) }
        },
        figure,
        // The "+$X" over the figure's last digit and the outline under it, as Linus's.
        ...pluses.filter((p): p is Layer => p !== null).map((p) => ({ ...p, motionBlur: { shutter: f60(1), samples: 6 } }))
      ]
    }
  ]
}

/** A disc's face: white, softly shadowed, with the thing's logo or picture inside. */
function discFace(ctx: BuildContext, s: BadgeStep, d: number, start: number, end: number): Layer[] {
  const inner = d * 0.62
  const cut = /^a\d+$/.test(s.value) ? ctx.cutout?.(s.value) : null
  const source = cut ? { file: cut.file } : logoSource({ name: s.label, value: s.value, at: '' }, ctx.theme)
  return [
    {
      kind: 'shape',
      start,
      end,
      shape: { type: 'ellipse', w: d, h: d },
      fill: '#FFFFFF',
      effects: { shadow: { color: 'rgba(0, 0, 0, 0.32)', blur: d * 0.08, y: d * 0.02 } }
    },
    {
      kind: 'image',
      start,
      end,
      ...source,
      ground: 'light',
      fallback: { text: s.label.slice(0, 2).toUpperCase(), family: ctx.theme.body, color: '#1F2024' },
      w: inner,
      h: inner,
      fit: 'contain'
    }
  ]
}

function disc(ctx: BuildContext, steps: BadgeStep[]): Layer[] {
  const { span, frame } = ctx
  const { start, end } = span
  const u = unitOf(ctx)
  const d = BADGE.disc.size * u
  // On a Short it sits where Mrwhosetheboss's does, between the captions and the foot; on a wide frame, on the chest.
  const at =
    placeOf(ctx, 'disc') === 'top'
      ? topOf(ctx, d, d, 0.16)
      : frame.shape === 'vertical' && ctx.item.place !== 'chest'
        ? { x: frame.width / 2, y: frame.height * BADGE.disc.middle }
        : chestBlock(ctx, d)
  const times = stepTimes(ctx, steps, 0.03, f30(7))
  const flip = BADGE.flip
  // Its blur spans a shutter about each frame: each face changes half a shutter early, so the frame a flip starts on
  // shows only the new face, whole, rather than both half there.
  const shutter = 1 / 40
  return steps.map((s, i): Layer => {
    const comes = i === 0 ? 0 : times[i] - shutter / 2
    const goes = i + 1 < steps.length ? start + times[i + 1] - shutter / 2 : end
    // The first fades in over four frames, with no scale; each after it turns face on, the old one gone at once.
    const transform =
      i === 0
        ? { x: at.x, y: at.y, opacity: { keys: [{ t: 0, v: 0 }, { t: f30(4), v: 1 }] } }
        : { x: at.x, y: at.y, scaleY: { keys: flip.map((v, k) => ({ t: shutter / 2 + f30(k), v })) } }
    return {
      kind: 'group',
      start: start + comes,
      end: goes,
      motionBlur: { shutter, samples: 6 },
      transform,
      children: discFace(ctx, s, d, start + comes, goes)
    }
  })
}

/** Each character of a figure and where its middle sits, the whole centred on 0. */
function columns(text: string, family: string, size: number): { ch: string; x: number; w: number }[] {
  const ws = [...text].map((ch) => textWidth(ch, family, size))
  const all = ws.reduce((a, b) => a + b, 0)
  let x = -all / 2
  return [...text].map((ch, i) => {
    const c = { ch, x: x + ws[i] / 2, w: ws[i] }
    x += ws[i]
    return c
  })
}

function number(ctx: BuildContext, steps: BadgeStep[]): Layer[] {
  const { span, frame } = ctx
  const { start, end } = span
  const length = end - start
  const W = frame.width
  const H = frame.height
  const N = BADGE.number
  const family = 'Archivo Black'
  const labels = steps.map((s) => s.label)
  const widest = Math.max(...labels.map((l) => textWidth(l, family, 1)))
  const size = Math.min((N.figures * H) / 0.72, (W * 0.9) / widest)
  const figH = size * 0.72
  const place = placeOf(ctx, 'number')
  // Under the chin where the face is known, clear of the captions at the foot; else where Matt Wolfe's sits.
  const chest = chestOf(ctx)
  const at =
    frame.shape !== 'vertical' && place === 'chest'
      ? { x: chest.face ? chest.cx : W / 2, y: chest.face ? chest.chin + H * 0.025 + figH / 2 : H * N.middle }
      : place === 'top'
        ? topOf(ctx, widest * size, figH * 1.3, 0.16)
        : chestBlock(ctx, figH * 1.3)
  const times = stepTimes(ctx, steps, 0.05, N.roll + 0.05)
  const look = (text: string, s: number, e: number, keys?: Key<number>[]): TextLayer => ({
    kind: 'text',
    start: s,
    end: e,
    text,
    font: { family, size, tabular: true },
    fill: N.green,
    stroke: { color: '#0A1408', width: size * 0.03, join: 'round' },
    align: 'center',
    valign: 'middle',
    ...(keys ? { transform: { y: { keys } } } : {}),
    effects: { shadow: { color: 'rgba(0, 0, 0, 0.95)', blur: size * 0.01, x: size * 0.045, y: size * 0.055 } }
  })
  const cell = figH * 1.25
  const layers: Layer[] = []
  steps.forEach((s, i) => {
    const from = i === 0 ? 0 : times[i] + N.roll
    const to = i + 1 < steps.length ? times[i + 1] : length
    if (to > from) layers.push(...columns(s.label, family, size).map((c): Layer => ({ ...look(c.ch, start + from, start + to), transform: { x: c.x } })))
    if (i === 0) return
    // The change: each figure that differs rolls down to the next in its own slot; the rest hold still.
    const before = steps[i - 1].label
    const t = start + times[i]
    const roll = (old: string, next: string, x: number, w: number): Layer => ({
      kind: 'group',
      start: t,
      end: t + N.roll,
      transform: { x },
      mask: { shape: { type: 'rect', w: w + size * 0.2, h: cell, x: size * 0.03, y: size * 0.03 } },
      children: [
        look(old, t, t + N.roll, [{ t: 0, v: 0, ease: 'out-quad' }, { t: N.roll, v: cell }]),
        look(next, t, t + N.roll, [{ t: 0, v: -cell, ease: 'out-quad' }, { t: N.roll, v: 0 }])
      ]
    })
    const a = columns(before, family, size)
    const b = columns(s.label, family, size)
    if (a.length === b.length && a.every((c, k) => /\d/.test(c.ch) === /\d/.test(b[k].ch) && (/\d/.test(c.ch) || c.ch === b[k].ch))) {
      b.forEach((c, k) => {
        if (/\d/.test(c.ch)) layers.push(roll(a[k].ch, c.ch, c.x, c.w))
        else layers.push({ ...look(c.ch, t, t + N.roll), transform: { x: c.x } })
      })
    } else {
      layers.push(roll(before, s.label, 0, Math.max(widest * size, 1)))
    }
  })
  // In out of a thin streak, as Matt Wolfe's: 0.66 of its width for two frames, out to 1.08 by the sixth, back to
  // its size; flat to start, full height by the fifth. Out by dropping as far as his falls off the foot of a wide
  // frame, a quarter of its height; on a taller frame, where that leaves it short of the foot, it fades as it goes.
  const fall = H - at.y + figH
  const drop = Math.min(fall, 0.27 * 1080 * frame.u)
  return [
    {
      kind: 'group',
      start,
      end,
      motionBlur: { shutter: 1 / 40, samples: 8 },
      transform: {
        x: at.x,
        y: {
          keys: [{ t: 0, v: at.y }, ...tail([N.drop, at.y, 'in-quad'], [0, at.y + drop])]
        },
        ...(drop < fall ? { opacity: { keys: [{ t: 0, v: 1 }, ...tail([N.drop / 2, 1], [0, 0])] } } : {}),
        scaleX: {
          keys: [
            { t: 0, v: 0.66, ease: 'linear' },
            { t: f30(2), v: 0.66, ease: 'out-quad' },
            { t: f30(6), v: 1.077, ease: 'in-out-quad' },
            { t: f30(10), v: 1 }
          ]
        },
        scaleY: {
          keys: [
            { t: 0, v: 0.04, ease: 'in-quad' },
            { t: f30(2), v: 0.2, ease: 'out-quad' },
            { t: f30(4), v: 1 }
          ]
        }
      },
      children: layers
    }
  ]
}

function swap(ctx: BuildContext, steps: BadgeStep[]): Layer[] {
  const { span } = ctx
  const { start, end } = span
  const length = end - start
  const u = unitOf(ctx)
  const S = BADGE.swap
  const family = 'Archivo Black'
  const size = (S.figures / 0.72) * u
  const widest = Math.max(...steps.map((s) => textWidth(s.label, family, size)))
  const shown = Math.min(size, (size * ctx.frame.width * 0.8) / Math.max(1, widest))
  const at = placeOf(ctx, 'swap') === 'chest' ? chestBlock(ctx, shown * 0.8) : topOf(ctx, widest, shown * 0.8, S.middle)
  const times = stepTimes(ctx, steps, S.lead, f30(2))
  return steps.map((s, i): Layer => {
    const from = i === 0 ? 0 : times[i]
    const to = i + 1 < steps.length ? times[i + 1] : length
    return {
      kind: 'text',
      start: start + from,
      end: start + Math.max(from, to),
      text: s.label,
      font: { family, size: shown, tabular: true, tracking: shown * 0.04 },
      fill: '#FFFFFF',
      align: 'center',
      valign: 'middle',
      transform: { x: at.x, y: at.y },
      effects: { shadow: { color: 'rgba(0, 0, 0, 0.45)', blur: 18 * u, y: 4 * u } }
    }
  })
}

function build(ctx: BuildContext): Layer[] {
  const steps = badgeSteps(ctx.item)
  if (!steps.length) return []
  const style = styleOf(ctx.item)
  if (style === 'total') return total(ctx, steps)
  if (style === 'disc') return disc(ctx, steps)
  if (style === 'number') return number(ctx, steps)
  if (style === 'swap') return swap(ctx, steps)
  return tag(ctx, steps)
}

register({
  kind: 'badge',
  title: 'Badge',
  about:
    'One badge that stays up across the cuts and changes as the speaker names each thing, for a Short or a run of prices, ranks or years. items are what it shows in order, each with the word it changes on, like [{"label":"$2","at":"w4"},{"label":"$10","at":"w19"},{"label":"$30","at":"w33"}]; set to past the last change, often to the end. tag is a glossy price tag at the top that turns over like a drum to each new one, blue climbing to green as the price climbs; total is a running total that counts up each item’s price from zero, with a tilted "+$X" as each lands, text the label over it ("Total cost:"); disc is a white disc on the chest with each thing’s logo (value si:slug, brand:Name or an asset) that flips like a coin to the next as it is named; number is a big green number over the chest that rolls its digits to each new one, starting 0.4 s before the first is said ("w20-0.4"); swap is a plain figure at the top that changes a frame before each is said, a year as a story moves on. Each change wants a low boom on its word. Never over a face.',
  styles: STYLES,
  places: PLACES,
  length: 6,
  lead: 0.03,
  underCaptions: true,
  fields: [
    { slot: 'items', label: 'What it shows, one a line' },
    { slot: 'text', index: 0, label: 'Label (a total)' }
  ],
  example: {
    call: {
      from: 'w4',
      to: 'w40.end',
      items: [
        { label: '$2', at: 'w4' },
        { label: '$10', at: 'w19' },
        { label: '$30', at: 'w33' }
      ]
    },
    says: 'a price tag at the top that rolls from $2 to $10 to $30 as each is said, staying across the cuts'
  },
  check: (call) => {
    const steps = badgeSteps(call)
    const style = styleOf(call)
    if (call.style && !(STYLES as readonly string[]).includes(call.style))
      return `A badge is ${STYLES.join(', ')}; ${call.style} is not one of them.`
    if (call.place && !(PLACES as readonly string[]).includes(call.place))
      return `A badge goes ${PLACES.join(', ')}; ${call.place} is not one of them.`
    if (!steps.length) return 'A badge needs what it shows, like $2 then $10 then $30, each with the word it changes on.'
    if ((style === 'total' || style === 'number') && steps.some((s) => s.n === null))
      return `A ${style === 'total' ? 'running total' : 'big number'} needs figures, like $889 and $300.`
    return null
  },
  pictures: (call) => call.items.map((r) => r.value.trim()).filter((v) => /^a\d+$/.test(v)),
  build,
  name: (call) => {
    const steps = badgeSteps(call)
    const style = styleOf(call)
    const first = steps[0]?.label ?? ''
    const last = steps[steps.length - 1]?.label ?? ''
    const run = steps.length > 1 ? `from ${first} to ${last}` : `showing ${first}`
    if (style === 'total') {
      const sum = steps.reduce((a, s) => a + (s.n ?? 0), 0)
      return `a running total to ${first ? written(sum, first) : sum}`
    }
    if (style === 'disc') return `a logo disc ${run}`
    if (style === 'number') return `a big number ${run}`
    if (style === 'swap') return `a counter ${run}`
    return `a price tag ${run}`
  }
})
