import { SLIDE_SEC } from '../../edit/slide'
import { initials } from '../logos'
import type { Color, Key, Layer } from '../types'
import type { FaceBox } from '../captions'
import { facesOf } from './ink'
import { logoBrands, logoSource } from './logos'
import { inkSpan, lineWidth } from './measure'
import { register, type BuildContext } from './registry'

/**
 * Name cards in the room over the speaker, as Ali Abdaal names what he talks about in his Shorts, set in a split's
 * strip with the top of the speaker's head over its seam in front. Their motion is his, measured frame by frame at 25
 * fps (8 December 2026, his Telegram, Grok Bot, Readwise to Kindle, Momentum and Notion cards):
 * - app: the app's icon on its tile grows from a speck, past 1.04 at a quarter second and back by 0.4 (grow); its
 *   name types on beside it as it grows, a letter every 0.07 s, each there at once but narrow, a fifth of its width,
 *   opening round its own middle over half a second (typed); and a word or two is written under it by hand, its
 *   letters 0.022 s apart, each growing from a third of its size (written), while a curl draws down from under the
 *   icon to the note's start;
 * - pair: the first icon grows as the app's; the second lands, from 1.17 past 0.96 to rest (landed), as his Kindle
 *   came in beside Readwise; then a dashed arc draws on from the one to the other, its dashes still as it goes, and a
 *   word is written over it;
 * - person: a name written on by hand in yellow over footage of them, with an arrow down towards them, kept to one
 *   side of the strip and off their face;
 * - who: someone not named yet, a figure in shadow with a question mark over its head (whoCard).
 * Each leaves in its last quarter second: all of it fading together and drawing in to 0.93, as his Telegram went
 * before Grok Bot came (leaving), and the room's light going with it. The app and the pair sit in a dark room lit by
 * their own icons (litRoom); the person is written over the footage itself. Everything is drawn behind the speaker,
 * so the head over the seam passes in front of it.
 */

const STYLES = ['app', 'pair', 'person', 'who'] as const
type Style = (typeof STYLES)[number]

/** His yellow, the names he writes over people. */
export const NAME_YELLOW = '#FFD43B'

const styleOf = (s: string): Style => ((STYLES as readonly string[]).includes(s) ? (s as Style) : 'app')

interface Room {
  /** Where it may set things: under the platform's bar, over the speaker's part. */
  top: number
  bottom: number
  /** The whole part it covers, for the ground. */
  strip: { y: number; h: number }
}

/** A split's strip, its top kept under the platform's bar; off a split, the top of the frame down to over the face. */
function roomOf(ctx: BuildContext): Room {
  const { frame } = ctx
  const H = frame.height
  let strip = ctx.strip ?? null
  if (!strip) {
    const face = ctx.faces.length ? ctx.faces.reduce((a, f) => (f.w * f.h > a.w * a.h ? f : a)) : null
    strip = { y: 0, h: face ? Math.max(H * 0.22, (face.y - face.h * 0.5) * H) : H * 0.33 }
  }
  return {
    top: Math.max(strip.y, frame.safe.top),
    bottom: Math.min(strip.y + strip.h, H - frame.safe.bottom),
    strip
  }
}

/**
 * Where to put the line a card is laid out from (its icons' middle) so that what it draws, `above` that line up to
 * `below` it down, sits in the middle of the strip; moved down only as far as keeps its top under the platform's bar.
 */
function middleOf(room: Room, above: number, below: number): number {
  const mid = room.strip.y + room.strip.h / 2 + (above - below) / 2
  return Math.min(Math.max(mid, room.top + above), room.bottom - below)
}

/** An arrow along a curve, its head's two strokes a little open round the curve's last direction, all in pixels. */
function inked(
  from: { x: number; y: number },
  c1: { x: number; y: number },
  c2: { x: number; y: number },
  to: { x: number; y: number },
  head: number
): { line: string; head: string; back: string } {
  const f = (n: number): string => n.toFixed(1)
  const line = `M ${f(from.x)} ${f(from.y)} C ${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(to.x)} ${f(to.y)}`
  const a = Math.atan2(to.y - c2.y, to.x - c2.x)
  const side = (turn: number) => ({ x: to.x - head * Math.cos(a + turn), y: to.y - head * Math.sin(a + turn) })
  const l = side(0.55)
  const r = side(-0.55)
  return {
    line,
    head: `M ${f(l.x)} ${f(l.y)} L ${f(to.x)} ${f(to.y)} L ${f(r.x)} ${f(r.y)}`,
    back: `M ${f(to.x)} ${f(to.y)} C ${f(c2.x)} ${f(c2.y)} ${f(c1.x)} ${f(c1.y)} ${f(from.x)} ${f(from.y)}`
  }
}

/**
 * A hand-drawn arrow from one point to another, bowed to one side: its line as a path and its head as another, both in
 * the frame's pixels. `bow` is how far the line swings out, as a share of its length, signed for the side.
 */
export function handArrow(
  from: { x: number; y: number },
  to: { x: number; y: number },
  bow: number,
  head: number
): { line: string; head: string; back: string } {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const len = Math.hypot(dx, dy) || 1
  const nx = -dy / len
  const ny = dx / len
  const c1 = { x: from.x + dx * 0.25 + nx * bow * len * 1.3, y: from.y + dy * 0.25 + ny * bow * len * 1.3 }
  const c2 = { x: from.x + dx * 0.8 - nx * bow * len * 0.35, y: from.y + dy * 0.8 - ny * bow * len * 0.35 }
  return inked(from, c1, c2, to, head)
}

/**
 * A hand-drawn arrow up one side of a face and in at it: from the words under them, out to the edge of the frame, and
 * round to end heading at their jaw, a little upward. One bowed straight up beside a face points past them at the
 * wall: the owner on 10 December 2026, "point at him that would make more sense". `inward` is the way to the face, 1
 * from the left, and `edges` how near the frame's sides it may swing.
 */
export function hookArrow(
  from: { x: number; y: number },
  to: { x: number; y: number },
  inward: 1 | -1,
  head: number,
  edges: { left: number; right: number }
): ReturnType<typeof handArrow> {
  const up = from.y - to.y
  const within = (x: number): number => Math.min(edges.right, Math.max(edges.left, x))
  const c1 = { x: within(from.x - inward * up * 0.3), y: from.y - up * 0.4 }
  const c2 = { x: within(to.x - inward * up * 0.42), y: to.y + up * 0.15 }
  return inked(from, c1, c2, to, head)
}

/** Opacity there from `t` on, in a frame. */
const on = (t: number) => ({ keys: [{ t: Math.max(0, t - 0.04), v: 0 }, { t, v: 1 }] })

/**
 * Words written on by hand: each letter there as the pen reaches it, a third of its size, and growing to it round its
 * own middle over half a second, as his notes are (his "where I talk to my" measured 0.37, 0.58, 0.68, 0.79, 0.84 of
 * its size a frame apart).
 */
const written = (delay: number, stagger: number) => [
  { by: 'char' as const, delay, stagger, duration: 0, ease: 'hold' as const, from: { opacity: 0 } },
  { by: 'char' as const, delay, stagger, duration: 0.55, ease: 'out-quad' as const, from: { scale: 0.3 } }
]

/**
 * Letters typed on, each there at once but narrow, a fifth of its width, and opening round its own middle over half a
 * second while the next come, as his app names come (his "Telegram"'s T measured 0.25, 0.46, 0.59, 0.68, 0.78 of its
 * width a frame apart, its middle still).
 */
const typed = (delay: number, per: number) => [
  { by: 'char' as const, delay, stagger: per, duration: 0, ease: 'hold' as const, from: { opacity: 0 } },
  { by: 'char' as const, delay, stagger: per, duration: 0.5, ease: 'out-cubic' as const, from: { scaleX: 0.2 } }
]

/** An icon growing from a speck: past 1.04 at a quarter second and back by 0.4, as his Telegram icon (0.46, 0.71, 0.88, 0.98, 1.02, 1.04, 1.04, 1.03, 1). */
function grow(t: number): Key<number>[] {
  return [
    { t, v: 0, ease: 'out-cubic' },
    { t: t + 0.26, v: 1.04, ease: 'in-out-quad' },
    { t: t + 0.4, v: 1 }
  ]
}

/** A second icon landing beside the first: there at 1.17, down past 0.96, and back, as his Kindle came in by Readwise. */
function landed(t: number): Key<number>[] {
  return [
    { t, v: 1.17, ease: 'out-quad' },
    { t: t + 0.2, v: 0.96, ease: 'in-out-quad' },
    { t: t + 0.4, v: 1 }
  ]
}

/** How long a card takes to leave, at the end of its time: his Telegram faded over six frames. */
const LEAVE = 0.24

/**
 * A card's parts as one, leaving together: in its last quarter second all of it fades and draws in to 0.93 round its
 * middle, as his Telegram card went before Grok Bot came. One up to a cut stays whole and goes with the picture: the
 * owner's "New Pixley CEO" faded out just before its footage cut away ("it should just cut away with the b-roll
 * footage", 9 December 2026). Behind the speaker as a whole, so the person is cut from it once.
 */
function leaving(ctx: BuildContext, children: Layer[], middle: { x: number; y: number }, behind = true): Layer {
  const { span } = ctx
  const len = Math.max(0.01, span.end - span.start)
  const out = Math.max(0, len - LEAVE)
  const whole = children.map((c) => ({ ...c, behind: false }) as Layer)
  if (ctx.cutAt?.(span.end)) return { kind: 'group', start: span.start, end: span.end, behind, children: whole }
  return {
    kind: 'group',
    start: span.start,
    end: span.end,
    behind,
    transform: {
      x: middle.x,
      y: middle.y,
      anchorX: middle.x,
      anchorY: middle.y,
      scale: { keys: [{ t: out, v: 1, ease: 'in-quad' }, { t: len, v: 0.93 }] },
      opacity: { keys: [{ t: out, v: 1, ease: 'linear' }, { t: len, v: 0 }] }
    },
    children: whole
  }
}

/** A card: the room it sits in, what is on it, and the middle it leaves round. */
interface Card {
  room: Layer[]
  /** In front of the person rather than behind them: written across their chest. */
  over?: boolean
  parts: Layer[]
  middle: { x: number; y: number }
}

/** An icon lighting the room: its brand, where it sits and when it lands. */
interface Light {
  brand: ReturnType<typeof logoBrands>[number]
  x: number
  y: number
  at: number
}

/**
 * The room an app or a pair sits in, lit rather than flat, as his wall is under the light: dark, with each icon's own
 * tile very large and blurred behind it, filling the strip with its brand's colour as it lands (a pair runs from one
 * brand's colour to the other's) and growing a little while it is up; a soft shaft of light across it, drifting; and
 * the edges falling away dark. One group, held to the strip so none of the colour spills onto the speaker under it,
 * and drawn behind them, as everything here is.
 */
function litRoom(ctx: BuildContext, room: Room, lights: Light[]): Layer[] {
  const { frame, span } = ctx
  const u = frame.u
  const W = frame.width
  const { y, h } = room.strip
  const cy = y + h / 2
  const len = Math.max(0.5, span.end - span.start)
  const base = { kind: 'shape' as const, start: span.start, end: span.end }
  const whole = { type: 'rect' as const, w: W, h }
  const children: Layer[] = [
    { ...base, shape: whole, fill: { gradient: 'linear', angle: 115, stops: [[0, '#1C1B24'], [0.55, '#111016'], [1, '#08080B']] }, transform: { x: W / 2, y: cy } }
  ]
  for (const l of lights) {
    const size = h * 0.95
    children.push({
      kind: 'image',
      start: span.start,
      end: span.end,
      ...logoSource(l.brand, ctx.theme),
      tile: 'square',
      fallback: { text: initials(l.brand.name), family: ctx.theme.body },
      w: size,
      h: size,
      effects: { blur: 110 * u },
      transform: {
        x: l.x,
        y: l.y,
        rotation: 12,
        // Lit as its icon lands, and out with the card as it leaves.
        opacity: {
          keys: [
            { t: l.at, v: 0, ease: 'out-cubic' },
            { t: l.at + 0.5, v: 0.72, ease: 'linear' },
            { t: Math.max(l.at + 0.5, len - LEAVE), v: 0.72, ease: 'linear' },
            { t: Math.max(l.at + 0.51, len), v: 0 }
          ]
        },
        scale: { keys: [{ t: l.at, v: 0.8, ease: 'out-cubic' }, { t: l.at + 0.5, v: 1, ease: 'linear' }, { t: Math.max(l.at + 0.6, len), v: 1.08 }] }
      }
    })
  }
  // The shafts of light, falling from the top left and drifting right while it is up.
  for (const [w, a, x0] of [
    [190 * u, 0.13, 0.16],
    [64 * u, 0.08, 0.36]
  ] as const) {
    children.push({
      ...base,
      shape: { type: 'rect', w, h: h * 2.6 },
      fill: { gradient: 'linear', angle: 0, stops: [[0, 'rgba(255, 255, 255, 0)'], [0.5, `rgba(255, 255, 255, ${a})`], [1, 'rgba(255, 255, 255, 0)']] },
      effects: { blur: 18 * u },
      transform: { x: { keys: [{ t: 0, v: W * x0, ease: 'linear' }, { t: len, v: W * x0 + 90 * u }] }, y: cy, rotation: 32 }
    })
  }
  // Dark at the sides, and a little at the top under the platform's bar and at the seam the head comes over.
  children.push(
    { ...base, shape: whole, fill: { gradient: 'radial', stops: [[0, 'rgba(0, 0, 0, 0)'], [0.55, 'rgba(0, 0, 0, 0)'], [1, 'rgba(0, 0, 0, 0.55)']] }, transform: { x: W / 2, y: cy } },
    { ...base, shape: whole, fill: { gradient: 'linear', angle: 90, stops: [[0, 'rgba(0, 0, 0, 0.35)'], [0.25, 'rgba(0, 0, 0, 0)'], [0.78, 'rgba(0, 0, 0, 0)'], [1, 'rgba(0, 0, 0, 0.32)']] }, transform: { x: W / 2, y: cy } }
  )
  return [{ kind: 'group', start: span.start, end: span.end, behind: true, mask: { shape: whole, transform: { x: W / 2, y: cy } }, children }]
}

function tileAt(
  ctx: BuildContext,
  brand: ReturnType<typeof logoBrands>[number],
  x: number,
  y: number,
  size: number,
  at: number,
  scale: Key<number>[] = grow(at)
): Layer {
  const u = ctx.frame.u
  return {
    kind: 'image',
    start: ctx.span.start,
    end: ctx.span.end,
    behind: true,
    ...logoSource(brand, ctx.theme),
    tile: 'square',
    fallback: { text: initials(brand.name), family: ctx.theme.body },
    w: size,
    h: size,
    effects: { shadow: { color: 'rgba(0, 0, 0, 0.45)', blur: 30 * u, y: 12 * u } },
    // There whole from its first frame, as his icons are: a speck growing, or a second icon landing large.
    transform: { x, y, scale: { keys: scale }, opacity: { keys: [{ t: Math.max(0, at - 0.001), v: 0 }, { t: at, v: 1 }] } }
  }
}

/** Where an arrow moves to as it follows someone: offsets from where it was drawn, in design pixels. */
type Follow = { x: Key<number>[]; y: Key<number>[] } | null

function inkLine(ctx: BuildContext, d: string, width: number, color: Color, at: number, draw: number, follow: Follow = null): Layer {
  return {
    kind: 'shape',
    start: ctx.span.start,
    end: ctx.span.end,
    behind: true,
    shape: { type: 'path', d },
    stroke: { color, width, cap: 'round', join: 'round' },
    trim: { end: { keys: [{ t: at, v: 0, ease: 'in-out-cubic' }, { t: at + draw, v: 1 }] } },
    transform: { opacity: on(at + 0.02), ...(follow ? { x: { keys: follow.x }, y: { keys: follow.y } } : {}) }
  }
}

function inkHead(ctx: BuildContext, d: string, width: number, color: Color, at: number, follow: Follow = null): Layer {
  return {
    kind: 'shape',
    start: ctx.span.start,
    end: ctx.span.end,
    behind: true,
    shape: { type: 'path', d },
    stroke: { color, width, cap: 'round', join: 'round' },
    transform: { opacity: on(at), ...(follow ? { x: { keys: follow.x }, y: { keys: follow.y } } : {}) }
  }
}

const SHADE = (u: number) => ({ shadow: { color: 'rgba(0, 0, 0, 0.5)', blur: 16 * u, y: 3 * u } })
/**
 * The dark edge round a person's name and its arrow, written over footage of them: the yellow went into his yellow
 * jacket behind "New Pixley CEO" on the news Short (9 December 2026), the soft shade alone too faint to part them.
 */
const EDGE = 'rgba(12, 10, 6, 0.8)'
const EDGE_W = 4

function appCard(ctx: BuildContext, room: Room): Card {
  const { frame, theme, item, span } = ctx
  const u = frame.u
  const W = frame.width
  const { HEAVY } = facesOf(theme)
  const HAND = 'Gochi Hand'
  const brand = logoBrands(item)[0]
  const name = (item.text[0] ?? '').trim() || brand.name
  const note = (item.text[1] ?? '').trim()
  const usable = room.bottom - room.top
  // His proportions: the icon about 1.6 of the name's capitals tall, the two across about two thirds of the frame.
  const across = (s: number): number => 1.6 * 0.727 * s * 1.2 + lineWidth(name, HEAVY, s)
  const nameSize = Math.min(150 * u, usable * 0.3, (W * 0.66) / Math.max(0.01, across(1)))
  const tile = 1.6 * 0.727 * nameSize
  const gap = tile * 0.2
  const tracking = -0.02 * nameSize
  const noteSize = Math.min(nameSize * 0.62, usable * 0.17)
  // Centred on its ink: from the tile's left edge to where the name or the note under it stops, whichever is further.
  const reach = Math.max(
    inkSpan(name, HEAVY, nameSize, tracking).right,
    note ? 4 * u + inkSpan(note, HAND, noteSize).right : 0
  )
  const x0 = (W - (tile + gap + reach)) / 2
  // And from the tile's top to the note's foot, or the tile's.
  const below = note ? tile / 2 + 10 * u + noteSize * 0.75 : tile / 2
  const cy = middleOf(room, tile / 2, below)
  const tx = x0 + tile / 2
  const nx = x0 + tile + gap
  // The icon from a speck; its first letter a frame after, the rest 0.07 s apart; the note two frames after the last.
  const t0 = 0.06
  const typeAt = t0 + 0.04
  const per = 0.07
  const lastAt = typeAt + per * Math.max(0, [...name].length - 1)
  const room_ = item.fx.includes('clear') ? [] : litRoom(ctx, room, [{ brand, x: tx, y: cy, at: t0 }])
  const layers: Layer[] = [
    tileAt(ctx, brand, tx, cy, tile, t0),
    {
      kind: 'text',
      start: span.start,
      end: span.end,
      behind: true,
      text: name,
      font: { family: HEAVY, size: nameSize, lineHeight: 1, tracking },
      fill: '#FFFFFF',
      align: 'left',
      valign: 'middle',
      effects: SHADE(u),
      animators: typed(typeAt, per),
      transform: { x: nx, y: cy + nameSize * 0.04 }
    }
  ]
  if (note) {
    const ny = cy + tile / 2 + 10 * u + noteSize * 0.45
    const wrote = lastAt + 0.08
    const ink = '#FFFFFF'
    layers.push({
      kind: 'text',
      start: span.start,
      end: span.end,
      behind: true,
      text: note,
      font: { family: HAND, size: noteSize, lineHeight: 1 },
      fill: ink,
      align: 'left',
      valign: 'middle',
      effects: SHADE(u),
      animators: written(wrote, 0.022),
      transform: { x: nx + 4 * u, y: ny, rotation: -3 }
    })
    // A curl from under the icon down to the note's start, drawn as the note is written, with no head: his "(".
    const curl = handArrow({ x: nx - 8 * u, y: ny + noteSize * 0.12 }, { x: tx + tile * 0.08, y: cy + tile * 0.5 + 16 * u }, -0.45, 16 * u)
    layers.push(inkLine(ctx, curl.back, 5 * u, ink, wrote + 0.04, 0.4))
  }
  return { room: room_, parts: layers, middle: { x: W / 2, y: cy + (below - tile / 2) / 2 } }
}

function pairCard(ctx: BuildContext, room: Room): Card {
  const { frame, theme, item, span } = ctx
  const u = frame.u
  const W = frame.width
  const { HEAVY } = facesOf(theme)
  const brands = logoBrands(item).slice(0, 2)
  if (brands.length < 2) return appCard(ctx, room)
  const note = (item.text[0] ?? '').trim()
  const usable = room.bottom - room.top
  const tile = Math.min(190 * u, usable * 0.36)
  const xs = [W * 0.26, W * 0.74]
  // The first grows from a speck; the second lands once the first is in.
  const at = [0.06, 0.5]
  const nameSize = Math.min(52 * u, usable * 0.11)
  const noteSize = Math.min(64 * u, usable * 0.14)
  // The arc's rise over the icons; the word over it, or the arc's top, down to the names' foot sits in the middle.
  const lift = tile * 0.85
  const above = note ? lift * 0.5 + 14 * u + noteSize * 0.93 : lift * 0.5 + tile * 0.09 + 3 * u
  const below = tile / 2 + 20 * u + nameSize * 0.84
  const cy = middleOf(room, above, below)
  const lights = brands.map((brand, i) => ({ brand, x: xs[i], y: cy, at: at[i] }))
  const room_ = item.fx.includes('clear') ? [] : litRoom(ctx, room, lights)
  const layers: Layer[] = []
  brands.forEach((b, i) => {
    layers.push(tileAt(ctx, b, xs[i], cy, tile, at[i], i === 0 ? grow(at[i]) : landed(at[i])))
    layers.push({
      kind: 'text',
      start: span.start,
      end: span.end,
      behind: true,
      text: b.name,
      font: { family: HEAVY, size: nameSize, lineHeight: 1 },
      fill: '#FFFFFF',
      align: 'center',
      valign: 'top',
      effects: SHADE(u),
      animators: typed(at[i] + 0.04, 0.07),
      transform: { x: xs[i], y: cy + tile / 2 + 20 * u }
    })
  })
  // The dashed arc over the top, drawn on from the one to the other once the second is in, its dashes still as it
  // goes, as his Readwise to Kindle (0.4 s, easing as it arrives); no heads, as his has none.
  const a = { x: xs[0] + tile * 0.55, y: cy - tile * 0.18 }
  const b = { x: xs[1] - tile * 0.55, y: cy - tile * 0.18 }
  const f = (n: number): string => n.toFixed(1)
  const arcAt = at[1] + 0.4
  const draw = 0.42
  layers.push({
    kind: 'shape',
    start: span.start,
    end: span.end,
    behind: true,
    shape: { type: 'path', d: `M ${f(a.x)} ${f(a.y)} Q ${f(W / 2)} ${f(cy - lift)} ${f(b.x)} ${f(b.y)}` },
    stroke: { color: 'rgba(255, 255, 255, 0.85)', width: 5 * u, cap: 'round', dash: [16 * u, 13 * u] },
    trim: { end: { keys: [{ t: arcAt, v: 0, ease: 'out-quad' }, { t: arcAt + draw, v: 1 }] } },
    transform: { opacity: on(arcAt + 0.02) }
  })
  if (note) {
    layers.push({
      kind: 'text',
      start: span.start,
      end: span.end,
      behind: true,
      text: note,
      font: { family: 'Gochi Hand', size: noteSize, lineHeight: 1 },
      fill: NAME_YELLOW,
      align: 'center',
      valign: 'bottom',
      effects: SHADE(u),
      animators: written(arcAt + draw + 0.04, 0.022),
      transform: { x: W / 2, y: cy - lift * 0.5 - 14 * u, rotation: -2 }
    })
  }
  return { room: room_, parts: layers, middle: { x: W / 2, y: cy + (below - above) / 2 } }
}

/**
 * The speaker's face through a stretch: the biggest face, grown to take in each place it was read at while it moved
 * (a face read within its own size of it), as top-left corner and size. Null with no face.
 */
function faceThrough(faces: FaceBox[]): FaceBox | null {
  if (faces.length === 0) return null
  const big = faces.reduce((a, f) => (f.w * f.h > a.w * a.h ? f : a))
  const same = faces.filter(
    (f) => Math.abs(f.x + f.w / 2 - (big.x + big.w / 2)) < big.w && Math.abs(f.y + f.h / 2 - (big.y + big.h / 2)) < big.h
  )
  const left = Math.min(...same.map((f) => f.x))
  const top = Math.min(...same.map((f) => f.y))
  return { x: left, y: top, w: Math.max(...same.map((f) => f.x + f.w)) - left, h: Math.max(...same.map((f) => f.y + f.h)) - top }
}

/** The speaker among the faces at a moment: the biggest whose middle is inside where their face went through the card. */
function speakerIn(faces: FaceBox[], through: FaceBox): FaceBox | null {
  const inside = faces.filter((f) => {
    const cx = f.x + f.w / 2
    const cy = f.y + f.h / 2
    return cx >= through.x && cx <= through.x + through.w && cy >= through.y && cy <= through.y + through.h
  })
  return inside.length ? inside.reduce((a, f) => (f.w * f.h > a.w * a.h ? f : a)) : null
}

/**
 * Keys that carry an arrow after the speaker, from when it lands to the card's end, at each reading of their face
 * (every half second), easing between: the move each reading asks for, held where they were not read. Null where the
 * faces through time are not known or it never moves.
 */
function followed(
  ctx: BuildContext,
  through: FaceBox,
  landAt: number,
  move: (f: FaceBox) => { dx: number; dy: number }
): Follow {
  const at = ctx.facesAt
  if (!at) return null
  const { span } = ctx
  const x: Key<number>[] = [{ t: landAt - span.start, v: 0, ease: 'in-out-quad' }]
  const y: Key<number>[] = [{ t: landAt - span.start, v: 0, ease: 'in-out-quad' }]
  let last = { dx: 0, dy: 0 }
  for (let s = Math.ceil(landAt / 0.5 + 1e-6) * 0.5; s < span.end; s += 0.5) {
    const f = speakerIn(at(s), through)
    if (f) last = move(f)
    x.push({ t: s - span.start, v: last.dx, ease: 'in-out-quad' })
    y.push({ t: s - span.start, v: last.dy, ease: 'in-out-quad' })
  }
  return x.some((k) => Math.abs(k.v) > 1) || y.some((k) => Math.abs(k.v) > 1) ? { x, y } : null
}

function personCard(ctx: BuildContext, room: Room): Card | null {
  const { frame, item, span } = ctx
  const u = frame.u
  const W = frame.width
  const name = (item.text[0] ?? '').trim()
  if (!name) return null
  const note = (item.text[1] ?? '').trim()
  const right = item.place === 'right'
  const H = frame.height
  const HAND = 'Gochi Hand'
  const margin = Math.max(frame.safe.left, 40 * u)
  // Off a split, over footage of them filling the frame: beside their face rather than over it, from under the
  // platform's bar down to their chin, as wide as the room beside the face, and the arrow ends at its side. Squeezed
  // into the outer third over their head, "Everett Collins" came out too small to read on a phone on the news
  // Short; the owner asked for an arrow at him saying "New Pixley CEO" (9 December 2026). The card holds still while
  // they move, so it keeps clear of everywhere their face goes while it is up.
  const face = ctx.strip ? null : faceThrough(ctx.facesDuring?.length ? ctx.facesDuring : ctx.faces)
  const edge = face ? (right ? face.x + face.w : face.x) * W : 0
  const gap = 30 * u
  const roomBeside = face ? (right ? W - margin - (edge + gap) : edge - gap - margin) : 0
  // Beside it where that is at least a sixth of the frame across; else kept to the outer third, clear of a face in
  // the middle of the footage, as in a split's strip.
  const beside = face && roomBeside >= W / 6 ? face : null
  // A face in the middle of an upright frame, as their footage is cropped to them (edit/cutaway-camera), leaves
  // nothing beside it worth writing in: the name goes big across their chest instead, pointing up at them.
  if (face && !beside && frame.shape === 'vertical') {
    const under = underFace(ctx, face, name, note, right)
    if (under) return under
  }
  const wide = beside ? roomBeside : W * 0.33 - margin
  const top = room.top
  const bottom = beside ? Math.min(H - frame.safe.bottom, (beside.y + beside.h) * H) : room.bottom
  const usable = bottom - top
  // On one line, or two, or beside a face three, whichever sets it biggest: each line whole inside the room, each
  // after the first set in a step.
  const words = name.split(/\s+/)
  const splits: string[][] = [[name]]
  for (let i = 1; i < words.length; i++) {
    splits.push([words.slice(0, i).join(' '), words.slice(i).join(' ')])
    if (beside) for (let j = i + 1; j < words.length; j++) splits.push([words.slice(0, i), words.slice(i, j), words.slice(j)].map((w) => w.join(' ')))
  }
  const sized = splits.map((ls) => ({
    lines: ls,
    size: Math.min(92 * u, usable * 0.2, wide / Math.max(0.01, ...ls.map((l, i) => lineWidth(l, HAND, 1) + i * 0.18)))
  }))
  // The fewest lines within a hair of the biggest.
  const most = Math.max(...sized.map((o) => o.size))
  const chosen = sized.find((o) => o.size >= most * 0.97) ?? sized[0]
  const size = chosen.size
  const lines = chosen.lines
  // The same margin both sides: up in the strip the platform's buttons down the right are below it.
  const x = right ? W - margin : margin
  const lead = size * 0.95
  const y0 = top + size * 0.62
  const tilt = right ? 3 : -3
  const t0 = 0.12
  // A twentieth of a second a letter, as a hand writes, but the name written inside a third of the card (at most
  // 0.55 s) and the arrow drawn as the note is: "Everett Collins" took 1.3 s, and its arrow landed 0.3 s before his
  // 1.9 s shot cut away (news Short, 9 December 2026).
  const letters = lines.reduce((n, l) => n + [...l].length, 0)
  const per = Math.min(0.05, Math.max(0.025, Math.min(0.55, (span.end - span.start) / 3) / Math.max(1, letters)))
  const layers: Layer[] = []
  let t = t0
  lines.forEach((line, i) => {
    layers.push({
      kind: 'text',
      start: span.start,
      end: span.end,
      behind: true,
      text: line,
      font: { family: HAND, size, lineHeight: 1 },
      fill: NAME_YELLOW,
      stroke: { color: EDGE, width: EDGE_W * u, join: 'round' },
      align: right ? 'right' : 'left',
      valign: 'middle',
      effects: SHADE(u),
      animators: written(t, per),
      transform: { x: x + (right ? -1 : 1) * i * size * 0.18, y: y0 + i * lead, rotation: tilt }
    })
    t += per * [...line].length + 0.05
  })
  // The arrow is drawn from when the name is written, as the note is.
  const named = t
  const lastY = y0 + (lines.length - 1) * lead
  const lastW = lineWidth(lines[lines.length - 1], HAND, size)
  const lastX = x + (right ? -1 : 1) * (lines.length - 1) * size * 0.18
  let below = lastY + size * 0.5
  if (note) {
    // Inside the room too: "the last CEO" ran wider than "Clancy" over it.
    const noteSize = Math.min(size * 0.62, wide / Math.max(0.01, lineWidth(note, HAND, 1)))
    below += noteSize * 0.62
    layers.push({
      kind: 'text',
      start: span.start,
      end: span.end,
      behind: true,
      text: note,
      font: { family: HAND, size: noteSize, lineHeight: 1 },
      fill: '#FFFFFF',
      stroke: { color: EDGE, width: (EDGE_W - 1) * u, join: 'round' },
      align: right ? 'right' : 'left',
      valign: 'middle',
      effects: SHADE(u),
      animators: written(t + 0.05, Math.min(0.04, per)),
      transform: { x, y: below, rotation: tilt }
    })
    t += 0.05 + Math.min(0.04, per) * [...note].length
    below += noteSize * 0.4
  }
  const inward = right ? -1 : 1
  let from: { x: number; y: number }
  let to: { x: number; y: number }
  let follow: Follow = null
  const arrowAt = named + 0.06
  if (beside) {
    // At the side of the face, a third of the way down it, where the eyes are.
    const tipOf = (f: FaceBox): { x: number; y: number } => ({
      x: (right ? f.x + f.w : f.x) * W - inward * gap * 0.6,
      y: Math.min(bottom, (f.y + f.h * 0.35) * H)
    })
    // The face where it is as the arrow lands: aimed at the edge of everywhere it goes, it pointed at the wall beside
    // Everett Collins while he sat up, for the one moment he leaned in (news Short, 9 December 2026).
    const landAt = span.start + arrowAt + 0.32
    const landed = speakerIn(ctx.facesAt?.(landAt) ?? [], beside) ?? beside
    const aim = tipOf(landed)
    if (aim.y > below + 50 * u) {
      // From under the name, and on after them as they move, the name holding still: it keeps clear of the face
      // wherever it goes, and the arrow's point keeps to its side.
      // Its tail under the last line, as far in along it as keeps it in frame wherever it is carried.
      const raw = followed(ctx, beside, landAt, (f) => ({ dx: tipOf(f).x - aim.x, dy: 0 }))
      const dxs = raw ? raw.x.map((k) => k.v) : [0]
      const need = right
        ? (lastX - W + 20 * u + Math.max(0, ...dxs)) / Math.max(1, lastW)
        : (20 * u - Math.min(0, ...dxs) - lastX) / Math.max(1, lastW)
      from = { x: lastX + inward * lastW * Math.min(1, Math.max(0.55, need)), y: below + 8 * u }
      to = aim
      follow = followed(ctx, beside, landAt, (f) => {
        const tip = tipOf(f)
        // Its tail kept in frame and under the writing.
        const dx = Math.min(W - 20 * u - from.x, Math.max(20 * u - from.x, tip.x - aim.x))
        const dy = Math.max(below + 4 * u - from.y, tip.y - aim.y)
        return { dx, dy }
      })
    } else {
      // From the name's inner end across, at the edge of everywhere the face goes: following it would run the arrow
      // back through the name.
      const still = tipOf(beside)
      from = { x: lastX + inward * (lastW + 14 * u), y: lastY + size * 0.15 }
      to = { x: still.x, y: Math.min(bottom, Math.max(still.y, from.y + 40 * u)) }
    }
  } else {
    // From the end of the name round and in towards them, stopping at the edge of the outer third.
    from = { x: lastX + inward * (lastW + 14 * u), y: lastY + size * 0.15 }
    to = { x: right ? W - margin - wide - 10 * u : margin + wide + 10 * u, y: Math.min(room.bottom - 30 * u, Math.max(below, from.y) + usable * 0.16) }
    if (Math.abs(to.x - from.x) < 30 * u) to.x += inward * 40 * u
  }
  const arrow = handArrow(from, to, right ? -0.3 : 0.3, 18 * u)
  // Its dark edge under it, drawn on with it.
  const edged = (6 + 2 * EDGE_W) * u
  layers.push(
    inkLine(ctx, arrow.line, edged, EDGE, arrowAt, 0.32, follow),
    inkHead(ctx, arrow.head, edged, EDGE, arrowAt + 0.32, follow),
    inkLine(ctx, arrow.line, 6 * u, NAME_YELLOW, arrowAt, 0.32, follow),
    inkHead(ctx, arrow.head, 6 * u, NAME_YELLOW, arrowAt + 0.32, follow)
  )
  // It leaves round the middle of what it wrote, from the name's top to the arrow's point.
  const width = Math.max(...lines.map((l) => lineWidth(l, HAND, size)))
  const mx = right ? x - width / 2 : x + width / 2
  return { room: [], parts: layers, middle: { x: mx, y: (y0 - size * 0.5 + to.y) / 2 } }
}

/** Under a face, how far below the captions' steady line a name's letters start, as a share of the frame's height. */
const UNDER_CAPTIONS = 0.045

/**
 * A person's name written across their chest, under their chin and any captions held there, with the arrow up from its
 * end to the side of their jaw. Null where there is no room for it above the platform's own words.
 */
function underFace(ctx: BuildContext, face: FaceBox, name: string, note: string, right: boolean): Card | null {
  const { frame, span } = ctx
  const u = frame.u
  const W = frame.width
  const H = frame.height
  const HAND = 'Gochi Hand'
  const left = Math.max(frame.safe.left, 40 * u)
  const across = W - Math.max(frame.safe.right, 40 * u) - left
  const chin = (face.y + face.h) * H
  const top = Math.max(chin + 60 * u, (ctx.captionLine ?? 0) + H * UNDER_CAPTIONS)
  const bottom = H - frame.safe.bottom
  // The arrow leaves from past the name's end, so the name takes what is left of the width.
  const size = Math.min(150 * u, (across * 0.86) / Math.max(0.01, lineWidth(name, HAND, 1)), (bottom - top) / (note ? 1.6 : 1))
  if (size < 60 * u) return null
  const inward: 1 | -1 = right ? -1 : 1
  // From the left margin, clear of the platform's buttons down the right, a little in from it where the arrow goes up
  // that side; uphill either way, as a hand writes.
  const x = right ? left : left + size * 0.25
  const y = top + size * 0.5
  const tilt = -3
  const letters = [...name].length
  const per = Math.min(0.05, Math.max(0.025, Math.min(0.55, (span.end - span.start) / 3) / Math.max(1, letters)))
  const t0 = 0.12
  const line = (text: string, px: number, at: number, fill: string, t: number): Layer => ({
    kind: 'text',
    start: span.start,
    end: span.end,
    behind: true,
    text,
    font: { family: HAND, size: px, lineHeight: 1 },
    fill,
    stroke: { color: EDGE, width: EDGE_W * u, join: 'round' },
    align: 'left',
    valign: 'middle',
    effects: SHADE(u),
    animators: written(t, per),
    transform: { x, y: at, rotation: tilt }
  })
  const layers: Layer[] = [line(name, size, y, NAME_YELLOW, t0)]
  const named = t0 + per * letters + 0.05
  if (note) layers.push(line(note, size * 0.6, y + size * 0.82, '#FFFFFF', named + 0.05))
  const arrowAt = named + 0.06
  const tipOf = (f: FaceBox): { x: number; y: number } => ({
    x: (right ? f.x + f.w : f.x) * W - inward * 26 * u,
    y: (f.y + f.h * 0.72) * H
  })
  const landAt = span.start + arrowAt + 0.32
  const landed = speakerIn(ctx.facesAt?.(landAt) ?? [], face) ?? face
  const width = lineWidth(name, HAND, size)
  const end = right ? x + width : x
  const tip = tipOf(landed)
  // Up from over the letters at that end, which the tilt has lifted at the far one, out round the captions, and in at
  // the jaw.
  const lift = (end - x) * Math.sin((3 * Math.PI) / 180)
  const from = { x: Math.min(W - 40 * u, Math.max(40 * u, end + inward * size * 0.35)), y: y - size * 0.62 - lift }
  const to = { x: Math.min(W - 30 * u, Math.max(30 * u, tip.x)), y: tip.y }
  const follow = followed(ctx, face, landAt, (f) => ({ dx: tipOf(f).x - tip.x, dy: 0 }))
  const arrow = hookArrow(from, to, inward, 34 * u, { left: 46 * u, right: W - 46 * u })
  const ink = 8 * u
  const edged = ink + 2 * EDGE_W * u
  layers.push(
    inkLine(ctx, arrow.line, edged, EDGE, arrowAt, 0.32, follow),
    inkHead(ctx, arrow.head, edged, EDGE, arrowAt + 0.32, follow),
    inkLine(ctx, arrow.line, ink, NAME_YELLOW, arrowAt, 0.32, follow),
    inkHead(ctx, arrow.head, ink, NAME_YELLOW, arrowAt + 0.32, follow)
  )
  return { room: [], parts: layers, middle: { x: x + width / 2, y }, over: true }
}

/**
 * Someone not named yet, for a hook that asks who: a figure in shadow, head and shoulders, rising from the seam into a
 * room lit behind it in the brand's colour, and a white question mark growing over its head as the app's icons grow.
 * Its foot runs under the seam, so the speaker's head comes up in front of it. The owner asked for it on 8 December
 * 2026, for "Twitch finally has a new look" before it is named.
 */
function whoCard(ctx: BuildContext, room: Room): Card {
  const { frame, theme, item, span } = ctx
  const u = frame.u
  const W = frame.width
  const { HEAVY } = facesOf(theme)
  const brand = logoBrands(item)[0]
  const usable = room.bottom - room.top
  const H = usable * 0.92
  const cx = W / 2
  const top = room.bottom - H
  // Its foot a little under the seam, out of sight behind the speaker, so no edge shows where it stops.
  const foot = room.bottom + 24 * u
  const f = (n: number): string => n.toFixed(1)
  // As a profile picture with no one in it: a round head, and the shoulders a broad dome just under it.
  const head = { x: cx, y: top + 0.25 * H, w: 0.42 * H, h: 0.48 * H }
  const neck = top + 0.545 * H
  const side = top + 0.9 * H
  const body =
    `M ${f(cx - 0.62 * H)} ${f(foot)} L ${f(cx - 0.62 * H)} ${f(side)} C ${f(cx - 0.62 * H)} ${f(top + 0.68 * H)} ` +
    `${f(cx - 0.36 * H)} ${f(neck)} ${f(cx)} ${f(neck)} C ${f(cx + 0.36 * H)} ${f(neck)} ${f(cx + 0.62 * H)} ${f(top + 0.68 * H)} ` +
    `${f(cx + 0.62 * H)} ${f(side)} L ${f(cx + 0.62 * H)} ${f(foot)} Z`
  const t0 = 0.04
  const rise = 0.36
  const shadow = { gradient: 'linear' as const, angle: 90, stops: [[0, '#2A2833'], [1, '#09080C']] as [number, string][] }
  const rim = { color: 'rgba(255, 255, 255, 0.16)', width: 3 * u }
  const base = { kind: 'shape' as const, start: span.start, end: span.end }
  // The figure rises a little into the light as it comes, then holds still.
  const figure: Layer = {
    kind: 'group',
    start: span.start,
    end: span.end,
    behind: true,
    transform: {
      y: { keys: [{ t: t0, v: 36 * u, ease: 'out-cubic' }, { t: t0 + rise, v: 0 }] },
      opacity: { keys: [{ t: t0, v: 0, ease: 'out-cubic' }, { t: t0 + rise * 0.7, v: 1 }] }
    },
    children: [
      { ...base, shape: { type: 'path', d: body }, fill: shadow, stroke: rim },
      { ...base, shape: { type: 'ellipse', w: head.w, h: head.h }, fill: shadow, stroke: rim, transform: { x: head.x, y: head.y } }
    ]
  }
  // The mark grows from a speck once the figure is in, tipped a little, as a question is asked.
  const markAt = t0 + rise * 0.6
  const markSize = head.h * 1.05
  const mark: Layer = {
    kind: 'text',
    start: span.start,
    end: span.end,
    behind: true,
    text: '?',
    font: { family: HEAVY, size: markSize, lineHeight: 1 },
    fill: '#FFFFFF',
    align: 'center',
    valign: 'middle',
    effects: SHADE(u),
    transform: {
      x: head.x,
      y: head.y + markSize * 0.04,
      rotation: 8,
      scale: { keys: grow(markAt) },
      opacity: { keys: [{ t: Math.max(0, markAt - 0.001), v: 0 }, { t: markAt, v: 1 }] }
    }
  }
  const room_ = item.fx.includes('clear') ? [] : litRoom(ctx, room, brand ? [{ brand, x: head.x, y: head.y, at: t0 }] : [])
  // Kept to the strip as the light is: its shoulders run on under the seam, behind the speaker's head, and are cut
  // there rather than showing on the wall either side of it.
  const { y: stripY, h: stripH } = room.strip
  const kept: Layer = {
    kind: 'group',
    start: span.start,
    end: span.end,
    behind: true,
    mask: { shape: { type: 'rect', w: W, h: stripH }, transform: { x: W / 2, y: stripY + stripH / 2 } },
    children: [{ ...figure, behind: false } as Layer]
  }
  return { room: room_, parts: [kept, mark], middle: { x: cx, y: top + H / 2 } }
}

function named(ctx: BuildContext): Layer[] {
  const room = roomOf(ctx)
  const style = styleOf(ctx.item.style)
  if (style === 'who') {
    const card = whoCard(ctx, room)
    return slidingRoom(ctx, room, card.room, [...card.room, leaving(ctx, card.parts, card.middle)])
  }
  if (style !== 'person' && !logoBrands(ctx.item).length) return []
  const card = style === 'person' ? personCard(ctx, room) : style === 'pair' ? pairCard(ctx, room) : appCard(ctx, room)
  if (!card) return []
  const layers = [...card.room, leaving(ctx, card.parts, card.middle, !card.over)]
  return style === 'person' ? layers : slidingRoom(ctx, room, card.room, layers)
}

/**
 * A room of its own over footage filling the frame (off a split) comes down from over the frame's top as a split's
 * strip does (edit/slide), and goes back up the same way, on the same curve; only where the picture cuts as it comes
 * or goes does it switch with the cut. The owner, 9 December 2026: split views slide in and out, "not popping in /
 * Unless there's a cut of me". On the news Short Discord's room dropped on at once over a shot playing on.
 */
function slidingRoom(ctx: BuildContext, room: Room, drawn: Layer[], layers: Layer[]): Layer[] {
  if (ctx.strip || !ctx.cutAt || drawn.length === 0 || layers.length === 0) return layers
  const { span } = ctx
  const h = room.strip.y + room.strip.h
  const start = Math.min(...layers.map((l) => l.start))
  const end = Math.max(...layers.map((l) => l.end))
  const most = Math.min(SLIDE_SEC, (span.end - span.start) / 3)
  const keys: Key<number>[] = []
  if (!ctx.cutAt(span.start)) keys.push({ t: span.start - start, v: -h, ease: 'in-out-cubic' }, { t: span.start + most - start, v: 0 })
  if (!ctx.cutAt(span.end)) keys.push({ t: span.end - most - start, v: 0, ease: 'in-out-cubic' }, { t: span.end - start, v: -h })
  if (keys.length === 0) return layers
  return [{ kind: 'group', start, end, transform: { y: { keys } }, children: layers }]
}

register({
  kind: 'named',
  title: 'Name card',
  about:
    'What is talked about, named in the room over the speaker as Ali Abdaal does, in a split’s strip with their head over it. app: the brand’s icon pops in and its name types on, text [name, note] with a note written under it by hand; items the brand, like [{"label":"Twitch"}]. pair: two brands a dashed arc apart, text [a word over the arc]. person: text [name, note] written in yellow over footage of them, place left or right, the side away from their face. who: someone not named yet, a figure in shadow with a question mark growing over its head, lit in the colour of the brand in items if one is given; for a hook that asks who, before they are named. fx clear drops the lit room under an app or pair, for the footage under it.',
  styles: STYLES,
  places: ['auto', 'left', 'right'],
  length: 2.5,
  lead: 0.1,
  onCuts: true,
  fields: [
    { slot: 'text', index: 0, label: 'Name' },
    { slot: 'text', index: 1, label: 'Note' },
    { slot: 'items', label: 'Brands' }
  ],
  example: {
    call: { from: 'w4', style: 'app', items: [{ label: 'Twitch' }], text: ['Twitch', 'finally'] },
    says: 'Twitch’s icon popping in over the speaker, its name typed beside it'
  },
  check: (call) => {
    const style = styleOf(call.style)
    if (call.style && !(STYLES as readonly string[]).includes(call.style)) return `A name card is ${STYLES.join(', ')}; ${call.style} is not one of them.`
    if (style === 'person' && !(call.text[0] ?? '').trim()) return 'A person’s name card needs their name.'
    if (style === 'who') return null
    if (style !== 'person' && !logoBrands(call).length) return 'A name card needs the brand it names.'
    if (style === 'pair' && logoBrands(call).length < 2) return 'A pair needs two brands.'
    return null
  },
  behind: () => true,
  build: named,
  name: (call) =>
    styleOf(call.style) === 'who'
      ? 'Someone not named yet'
      : styleOf(call.style) === 'person'
        ? `${(call.text[0] ?? '').trim()}’s name`
        : logoBrands(call)
            .map((b) => b.name)
            .join(' and ')
})
