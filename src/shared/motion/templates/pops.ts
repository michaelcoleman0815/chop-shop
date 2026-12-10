import { tail } from '../anim'
import type { FaceBox } from '../captions'
import { initials, titleToSlug } from '../logos'
import type { MotionCall } from '../schema'
import type { Gradient, ImageLayer, Key, Layer } from '../types'
import { facesOf } from './ink'
import { clamp, whenSaid } from './kit'
import { logoSource } from './logos'
import { register, type BuildContext } from './registry'

/**
 * Pops on the chest, as the owner's tech videos set them (docs/research/tech-content.md, measured frame by frame):
 * a product cut-out, an app icon or a logo appears just under the chin as it is named, holds a second or two, and
 * shrinks away. Never on the face, and under the captions, which stay over its foot. Two named together sit
 * either side of the chest, beside the shoulders; more follow one another under the chin, each taking over from
 * the one before. The subscribe ask that closes a video is drawn here too: a like thumb, a red SUBSCRIBE button and
 * a bell in a row on the chest, clicked one by one.
 */

const STYLES = ['pop', 'overshoot'] as const
const PLACES = ['auto', 'chest', 'sides'] as const

/** The owner's pop, measured per frame (Tech Expensive's RAM at 60 fps, Googlebook's CapCut icon at 30). */
export const POP = {
  /**
   * In: from nothing on an exponential ease, about its centre: 0.6 of its size a frame after it shows, 0.85 by the
   * fourth, settled by 0.26 s.
   */
  in: 0.2,
  /** Out: shrinking faster and faster, half its size on its last frame, gone in ten frames at 60 fps. */
  out: 0.17,
  /** Tech Burner's overshoot: from 15% up past its size to 110% in 0.2 s, then back to it in 0.2 s more. */
  over: 0.2,
  /** A fast scale's blur: a 60 fps frame's worth, as the first frames of the owner's pops streak. */
  shutter: 1 / 60,
  /** It shows as the word that names it starts: two frames ahead, so its first big frame is on the word. */
  lead: 0.03
}

export interface PopThing {
  name: string
  /**
   * An asset id (a3), si:slug, brand:Name, icon:name, who for someone not named yet (who:a3 for that picture's own
   * outline with no one in it), or empty for the name's own mark.
   */
  value: string
  at: string
}

/**
 * A person cut out, as the owner's Short on Steve Jobs brings him in (Steve Jobs said Apple would never do this, read
 * per frame at 1.4 s): up from under the frame in 0.3 s, streaked, 0.045 of the height past where they rest, back
 * down onto it over 0.3 s more, and gone on the cut. The top of the head rests under the caption line and the body
 * runs off the foot of the frame.
 */
export const RISE = { in: 0.3, over: 0.045, settle: 0.3, out: 0.2, width: 0.72 }
/** How long before its end a pop may meet the cut it goes on. */
const SEAM_SEC = 0.2

/**
 * Apps whose own icon is white (or another ink) on a colour: the ground and the mark's colour. The owner's Shorts pop
 * the icon off the phone, Instagram's in its full gradient and Premiere's in its own purple, where a row of the same
 * white tiles read as made by a machine (the news Short, 9 December 2026). Any other brand keeps its own colour
 * on white, as their Meta, CapCut, Apple and Windows tiles have it.
 */
const APP_ICONS: Record<string, { ground: string | Gradient; ink: string; dark?: boolean; echo?: [string, string] }> = {
  twitch: { ground: '#9146FF', ink: '#FFFFFF' },
  discord: { ground: '#5865F2', ink: '#FFFFFF' },
  // The note in white over its cyan and red echoes.
  tiktok: { ground: '#010101', ink: '#FFFFFF', dark: true, echo: ['#25F4EE', '#FE2C55'] },
  instagram: {
    ground: {
      gradient: 'linear',
      angle: -45,
      stops: [
        [0, '#FEDA75'],
        [0.25, '#FA7E1E'],
        [0.5, '#D62976'],
        [0.75, '#962FBF'],
        [1, '#4F5BD5']
      ]
    },
    ink: '#FFFFFF'
  },
  whatsapp: { ground: '#25D366', ink: '#FFFFFF' },
  x: { ground: '#000000', ink: '#FFFFFF', dark: true },
  threads: { ground: '#000000', ink: '#FFFFFF', dark: true },
  kick: { ground: '#0B0E0F', ink: '#53FC18', dark: true },
  netflix: { ground: '#000000', ink: '#E50914', dark: true }
}

/** The things a call pops: its rows, or its lines when it has none. Six at most. */
export function popThings(call: Pick<MotionCall, 'items' | 'text'>): PopThing[] {
  const rows = call.items.filter((r) => r.label.trim() || r.value.trim())
  if (rows.length)
    return rows.slice(0, 6).map((r) => ({ name: r.label.trim() || r.value.trim(), value: r.value.trim(), at: r.at.trim() }))
  return call.text
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 6)
    .map((name) => ({ name, value: '', at: '' }))
}

/** The speaker: the biggest face in frame. */
const speaker = (faces: FaceBox[]): FaceBox | null =>
  faces.length ? faces.reduce((a, f) => (f.w * f.h > a.w * a.h ? f : a)) : null

/**
 * Where the chest is: the middle of the body and the chin's height, in pixels. The owner frames themself in the
 * middle and centres pops on the frame, as the captions are; a speaker set well off to one side has them under
 * their own chin instead. The bottom of the face Vision finds sits at the chin, where the owner's pops start
 * (0.64 to 0.66 of the height against faces ending at 0.65 to 0.67).
 */
export function chestOf(ctx: Pick<BuildContext, 'faces' | 'frame'>): { cx: number; chin: number; face: FaceBox | null } {
  const { frame } = ctx
  const W = frame.width
  const H = frame.height
  const face = speaker(ctx.faces)
  const vertical = frame.shape === 'vertical'
  if (!face) return { cx: W / 2, chin: H * (vertical ? 0.47 : 0.645), face: null }
  const mid = (face.x + face.w / 2) * W
  return { cx: Math.abs(mid - W / 2) < W * 0.08 ? W / 2 : mid, chin: (face.y + face.h) * H, face }
}

type Shows =
  | { kind: 'picture'; layer: Pick<ImageLayer, 'asset' | 'file'>; aspect: number }
  | { kind: 'who'; layer: Pick<ImageLayer, 'asset' | 'file'>; aspect: number }
  | { kind: 'mark'; thing: PopThing }

/** The picture a value shows: its asset id, with or without the who: that keeps the person in it unseen. */
const pictureOf = (value: string): string | null => /^(?:who:)?(a\d+)$/.exec(value)?.[1] ?? null

/** What a thing shows: its picture as a cut-out where it has one, the picture itself, or a mark on a white tile. */
function showsOf(ctx: BuildContext, thing: PopThing): Shows {
  const id = pictureOf(thing.value)
  if (id) {
    const kind = thing.value === id ? ('picture' as const) : ('who' as const)
    const cut = ctx.cutout?.(id)
    if (cut && cut.width > 0 && cut.height > 0) return { kind, layer: { file: cut.file }, aspect: cut.width / cut.height }
    const p = ctx.picture(id)
    if (p) return { kind, layer: { asset: id }, aspect: p.width > 0 && p.height > 0 ? p.width / p.height : 1 }
    if (kind === 'who') return { kind: 'mark', thing: { ...thing, value: 'who' } }
  }
  return { kind: 'mark', thing }
}

/** A picture's size fitted inside a box, keeping its shape. */
function fit(aspect: number, maxW: number, maxH: number): { w: number; h: number } {
  return aspect >= maxW / maxH ? { w: maxW, h: maxW / aspect } : { w: maxH * aspect, h: maxH }
}

/**
 * Someone not named yet, on the same white tile: a profile picture with no one in it, a dark head and shoulders cut
 * off by the tile's corners, with a question mark on the head. The owner's "?" person for a hook that asks who (8
 * December 2026), here as their chest pops are now that their Shorts have no splits for it to stand in (9 December).
 */
function whoTile(ctx: BuildContext, size: number, start: number, end: number): Layer[] {
  const { HEAVY } = facesOf(ctx.theme)
  const s = size
  const f = (n: number): string => n.toFixed(1)
  const ink = '#1F2024'
  const head = { y: -0.13 * s, w: 0.36 * s, h: 0.4 * s }
  const neck = 0.11 * s
  const side = 0.4 * s
  const foot = 0.5 * s + 2
  const body =
    `M ${f(-side)} ${f(foot)} L ${f(-side)} ${f(0.4 * s)} C ${f(-side)} ${f(0.22 * s)} ${f(-0.22 * s)} ${f(neck)} 0 ${f(neck)} ` +
    `C ${f(0.22 * s)} ${f(neck)} ${f(side)} ${f(0.22 * s)} ${f(side)} ${f(0.4 * s)} L ${f(side)} ${f(foot)} Z`
  const mark = head.h * 0.78
  return [
    { kind: 'shape', start, end, shape: { type: 'rect', w: s, h: s, radius: s * 0.23 }, fill: '#FFFFFF' },
    {
      kind: 'group',
      start,
      end,
      mask: { shape: { type: 'rect', w: s, h: s, radius: s * 0.23 } },
      children: [
        { kind: 'shape', start, end, shape: { type: 'path', d: body }, fill: ink },
        { kind: 'shape', start, end, shape: { type: 'ellipse', w: head.w, h: head.h }, fill: ink, transform: { y: head.y } }
      ]
    },
    {
      kind: 'text',
      start,
      end,
      text: '?',
      font: { family: HEAVY, size: mark, lineHeight: 1 },
      fill: '#FFFFFF',
      align: 'center',
      valign: 'middle',
      transform: { y: head.y + mark * 0.04, rotation: 8 }
    }
  ]
}

/**
 * When a pop is gone: its end, or the cut a few frames before it. The word after a cut is said a moment into the next
 * shot, so a pop up to that word ran on over it: the figure slid down over the very person it stood for, and a speck
 * of the Discord icon showed on the speaker for a frame (the news Short, 9 December 2026). `least` is how long
 * it must have been up by then, in seconds from its start.
 */
function endOf(ctx: BuildContext, least: number): { end: number; seam: boolean } {
  const { span, tl } = ctx
  const seam = (tl.cuts ?? []).filter((c) => c > span.start + least && c > span.end - SEAM_SEC && c <= span.end + 0.04).pop()
  if (seam === undefined) return { end: span.end, seam: false }
  return { end: Math.min(span.end, tl.fps ? Math.round(seam * tl.fps) / tl.fps : seam), seam: true }
}

/**
 * Someone not named yet, from their own picture: their outline in near black with a white question mark on the head,
 * risen from under the frame as the owner's cut-out of Steve Jobs does (RISE). It wants a head-and-shoulders cut-out
 * with the head in the middle: the head is taken as 0.4 of the shoulders' width tall, from the top.
 */
function whoRise(ctx: BuildContext, layer: Pick<ImageLayer, 'asset' | 'file'>, aspect: number, at: number, top: number, cx: number): Layer {
  const { span, frame } = ctx
  const { start } = span
  const { end, seam } = endOf(ctx, at + RISE.in)
  const H = frame.height
  const { HEAVY } = facesOf(ctx.theme)
  // Tall enough that the body still runs off the foot of the frame when it is past its rest.
  const h = Math.max((frame.width * (frame.shape === 'vertical' ? RISE.width : RISE.width * 0.42)) / aspect, H * (1 + RISE.over) - top)
  const w = h * aspect
  const size = w * 0.3
  const rest = top + h / 2
  const under = H + h / 2
  // On the cut it goes with the picture; otherwise back down the way it came.
  const cut = seam || (ctx.cutAt?.(end) ?? false)
  const y: Key<number>[] = [
    { t: at, v: under, ease: 'out-cubic' },
    { t: at + RISE.in, v: rest - H * RISE.over, ease: 'in-out-quad' },
    { t: at + RISE.in + RISE.settle, v: rest }
  ]
  const leave = end - start - RISE.out
  if (!cut && leave > at + RISE.in) {
    if (leave < y[2].t + 0.02) y.pop()
    y[y.length - 1].ease = 'in-out-quad'
    y.push({ t: leave, v: rest, ease: 'in-cubic' }, { t: leave + RISE.out, v: under })
  }
  return {
    kind: 'group',
    start,
    end,
    // It crosses a third of the frame in 0.3 s: at 8 samples the question mark came out as a stack of copies.
    motionBlur: { shutter: POP.shutter, samples: 24 },
    transform: { x: cx, y: { keys: y } },
    children: [
      {
        kind: 'image',
        start,
        end,
        ...layer,
        // Black to the last bit: anything else comes out of the blur a shade off, and the figure changed colour as it
        // came to rest.
        flat: '#000000',
        w,
        h,
        fit: 'contain',
        // A thin light edge, or near black on a dark jacket has no shape.
        effects: { shadow: { color: 'rgba(255, 255, 255, 0.9)', blur: 14 * frame.u } }
      },
      {
        kind: 'text',
        start,
        end,
        text: '?',
        font: { family: HEAVY, size, lineHeight: 1 },
        fill: '#FFFFFF',
        align: 'center',
        valign: 'middle',
        transform: { y: -h / 2 + w * 0.2, rotation: 8 }
      }
    ]
  }
}

/**
 * A mark on its app-icon tile, flat with no shadow, as the owner's CapCut, Apple and Windows icons sit: the app's own
 * icon where it is one on a colour (APP_ICONS), else the brand's colour on white.
 */
function tile(ctx: BuildContext, thing: PopThing, size: number, start: number, end: number): Layer[] {
  if (thing.value === 'who') return whoTile(ctx, size, start, end)
  const source =
    thing.value.startsWith('icon:')
      ? { icon: thing.value.slice(5), color: '#1F2024', strokeWidth: 2.2 }
      : logoSource({ name: thing.name, value: thing.value, at: '' }, ctx.theme)
  // A logo the creator gave on the brand page is drawn as they gave it.
  const icon = 'logo' in source && source.logo ? APP_ICONS[titleToSlug(source.logo)] : undefined
  if (icon) {
    const mark = (color: string, off: number): Layer => ({
      kind: 'image',
      start,
      end,
      ...source,
      color,
      fallback: { text: initials(thing.name), family: ctx.theme.body, color },
      w: size * 0.6,
      h: size * 0.6,
      transform: { x: off, y: off }
    })
    return [
      {
        kind: 'shape',
        start,
        end,
        shape: { type: 'rect', w: size, h: size, radius: size * 0.23 },
        fill: icon.ground,
        // A black icon on a dark jacket keeps its edge, as a phone set to dark draws one.
        ...(icon.dark ? { stroke: { color: 'rgba(255, 255, 255, 0.28)', width: size * 0.012 } } : {})
      },
      ...(icon.echo ? [mark(icon.echo[0], -size * 0.013), mark(icon.echo[1], size * 0.013)] : []),
      mark(icon.ink, 0)
    ]
  }
  return [
    { kind: 'shape', start, end, shape: { type: 'rect', w: size, h: size, radius: size * 0.23 }, fill: '#FFFFFF' },
    {
      kind: 'image',
      start,
      end,
      ...source,
      ground: 'light',
      fallback: { text: initials(thing.name), family: ctx.theme.body, color: '#1F2024' },
      w: size * 0.6,
      h: size * 0.6
    }
  ]
}

/** A pop's size over its stay: in at `t`, out by `leave`, both seconds from the graphic's start. */
export function popKeys(style: string, t: number, leave: number | null): Key<number>[] {
  const keys: Key<number>[] =
    style === 'overshoot'
      ? [
          { t, v: 0.15, ease: 'out-cubic' },
          { t: t + POP.over, v: 1.1, ease: 'in-out-quad' },
          { t: t + POP.over * 2, v: 1 }
        ]
      : [
          { t, v: 0, ease: 'out-expo' },
          { t: t + POP.in, v: 1 }
        ]
  const settled = keys[keys.length - 1].t
  if (leave === null) return [...keys, ...tail([POP.out, 1, 'in-expo'], [0, 0])]
  const go = Math.max(settled + 0.05, leave - POP.out)
  return [...keys, { t: go, v: 1, ease: 'in-expo' }, { t: go + POP.out, v: 0 }]
}

/** When each thing is named, in seconds from the graphic's start: its word, else when it is said, else in turn. */
function namedAt(ctx: BuildContext, things: PopThing[]): number[] {
  const { span } = ctx
  const length = span.end - span.start
  let last = -Infinity
  return things.map((b, i) => {
    const said = b.at ? ctx.time(b.at) : whenSaid(ctx.tl, b.name.split(/\s+/)[0] ?? '', span.at - 0.2, span.end - 0.4)
    const t = said !== null ? said - span.start - POP.lead : (span.at - span.start) + i * 0.6
    last = clamp(Math.max(t, last + 0.12), 0, Math.max(0, length - 0.5))
    return last
  })
}

function pops(ctx: BuildContext): Layer[] {
  const { frame, item, span } = ctx
  const { start } = span
  const { end } = endOf(ctx, POP.in + POP.out)
  const W = frame.width
  const H = frame.height
  const vertical = frame.shape === 'vertical'
  const style = (STYLES as readonly string[]).includes(item.style) ? item.style : 'pop'
  const things = popThings(item)
  if (!things.length) return []
  const sides = item.place === 'sides' || (item.place !== 'chest' && things.length === 2)
  const { cx, chin, face } = chestOf(ctx)
  const at = namedAt(ctx, things)
  const length = end - start
  const bottom = H - frame.safe.bottom
  const blur = { shutter: POP.shutter, samples: 8 }

  // Sizes as the owner's: the RAM 0.205 of the width by 0.21 of the height, the CapCut icon 0.145 of the width; a
  // MacBook and an iPad either side 0.27 and 0.19 wide, up to 0.35 high; the Apple and Windows tiles 0.1 wide.
  const pictureBox: { w: number; h: number } = sides
    ? { w: W * (vertical ? 0.36 : 0.27), h: H * (vertical ? 0.2 : 0.35) }
    : { w: W * (vertical ? 0.42 : 0.205), h: H * (vertical ? 0.2 : 0.235) }
  // Under the captions where they hold one line on the chest, as the owner's own Shorts set their icons (Meta Made
  // an App to Get You Offline: the words 0.46 to 0.5 down, the Meta, Instagram and IRL tiles 0.26 of the width with
  // their middles 0.72 down). Set under the chin, the words ran across the logo (the news Short, 9 December
  // 2026). There it is no bigger than the room between the words and the platform's caption block allows.
  const line = vertical ? (ctx.captionLine ?? null) : null
  const clear = line === null ? null : line + H * 0.02
  const room = clear === null ? Infinity : Math.max(0, bottom - clear)
  if (clear !== null) {
    pictureBox.h = Math.min(pictureBox.h, room)
    pictureBox.w = Math.min(pictureBox.w, W * 0.42)
  }
  // Under the words is under the middle of them, which is the frame's: off to one side with a face that sits off
  // centre, the Discord icon hung 0.2 of the width from its own word.
  const middle = clear === null ? cx : W / 2
  const tileSize = Math.min(W * (sides ? (vertical ? 0.22 : 0.105) : vertical ? (clear !== null ? 0.26 : 0.3) : 0.145), room)

  return things.map((thing, i): Layer => {
    const shows = showsOf(ctx, thing)
    if (shows.kind === 'who')
      return whoRise(ctx, shows.layer, shows.aspect, at[i], clear ?? chin + H * 0.02, clamp(middle, frame.safe.left, W - frame.safe.right))
    const size = shows.kind === 'picture' ? fit(shows.aspect, pictureBox.w, pictureBox.h) : { w: tileSize, h: tileSize }
    let x: number
    let y: number
    if (sides && i < 2) {
      // Beside the face, clear of it, at the shoulders: the inner edge a hair outside the face's side, the foot
      // just above the captions (the owner's sit 0.52 to 0.87 down, with the captions' letters from 0.85).
      const left = i === 0
      const fx0 = face ? face.x * W : cx - W * 0.11
      const fx1 = face ? (face.x + face.w) * W : cx + W * 0.11
      x = left ? fx0 - W * 0.01 - size.w / 2 : fx1 + W * 0.01 + size.w / 2
      // Under the words there is no face to keep clear of: side by side, close, either side of their middle.
      if (clear !== null) x = middle + (left ? -1 : 1) * (W * 0.025 + size.w / 2)
      x = clamp(x, frame.safe.left + size.w / 2, W - frame.safe.right - size.w / 2)
      y = vertical ? chin + size.h / 2 : Math.max(chin + H * 0.02, H * 0.85 - size.h / 2)
    } else {
      // Under the chin, centred on the chest.
      x = clamp(middle, frame.safe.left + size.w / 2, W - frame.safe.right - size.w / 2)
      y = chin - H * 0.005 + size.h / 2
    }
    if (clear !== null) y = Math.max(y, clear + size.h / 2)
    y = Math.min(y, bottom - size.h / 2)
    // Two side by side stay together; one after another, each leaves as the next arrives.
    const together = sides && i < 2
    const next = together ? null : at.slice(i + 1).find((t) => t > at[i])
    const leave = next === undefined || next === null ? null : Math.min(next + POP.lead, length)
    const scale: Key<number>[] = popKeys(style, at[i], leave)
    const shown =
      style === 'overshoot'
        ? { opacity: { keys: [{ t: Math.max(0, at[i] - 1 / 120), v: 0 }, { t: at[i], v: 1 }] } }
        : {}
    const body: Layer[] =
      shows.kind === 'picture'
        ? [{ kind: 'image', start, end, ...shows.layer, w: size.w, h: size.h, fit: 'contain' }]
        : tile(ctx, thing, size.w, start, end)
    return {
      kind: 'group',
      start,
      end,
      motionBlur: blur,
      transform: { x, y, scale: { keys: scale }, ...shown },
      children: body
    }
  })
}

/**
 * The subscribe ask, as the owner closes Googlebook ("please like and subscribe…"), measured per frame at 312 to
 * 315.3 s: a white like thumb, a white pill with SUBSCRIBE in red, and a white bell, in a row on the chest. The pill
 * is 0.164 of the width by 0.067 of the height, centred on the frame, its middle 0.06 of the height under the chin;
 * the thumb (0.05 wide) and the bell (0.035) sit 0.02 of the width either side. A black pointer with a white edge
 * then clicks the thumb 1.25 s after the ask starts, the pill 0.9 s after that and the bell 0.6 s after that,
 * each with a ring; the thumb and the bell turn red, and the pill turns red with its letters white. It all shrinks
 * away half a second after the bell. The thumb, the pill and the bell pop in one after another, two frames apart. The owner's comes in and goes on a stock burst of flame; this one pops in and
 * out as their chest pops do, and draws everything itself.
 */
export const SUBSCRIBE = {
  /** The owner's red, sampled off the clicked pill: YouTube's own. */
  red: '#FF0000',
  /**
   * Seconds from the settle to the like, then to the pill, then to the bell: the like 1.25 s after the ask starts,
   * as the owner's is (their entrance burst takes 0.6 s of that; this pop, 0.2).
   */
  clicks: [1.05, 0.9, 0.6],
  /** After the bell, before it goes. */
  rest: 0.55
}

/**
 * A solid bell's outline in a 24 grid, its knob on top at (12, 2.5), and its clapper below: the icon set's bell is
 * only an outline.
 */
const BELL: [number, number][] = [
  [4.6, 18.5], [4.3, 17.6], [6, 15.2], [6, 10.8], [6.3, 9], [7.1, 7.4], [8.3, 6], [9.6, 5.1], [10.4, 4.7], [10.4, 4.1],
  [10.8, 3], [12, 2.5], [13.2, 3], [13.6, 4.1], [13.6, 4.7], [14.4, 5.1], [15.7, 6], [16.9, 7.4], [17.7, 9], [18, 10.8],
  [18, 15.2], [19.7, 17.6], [19.4, 18.5]
]

/** A pointer's arrow, its tip at the origin, in a 12 by 19 grid. */
const ARROW: [number, number][] = [
  [0, 0],
  [0, 16],
  [4, 12.4],
  [6.8, 19],
  [9.3, 18],
  [6.6, 11.4],
  [11.6, 11.4]
]

function subscribe(ctx: BuildContext): Layer[] {
  const { frame, span } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const u = frame.u
  const length = end - start
  const { cx, chin } = chestOf(ctx)
  // Sizes in the frame's units (1080 tall: the owner's at 720 times 1.5).
  const pw = 315 * u
  const ph = 72 * u
  const thumbX = -242 * u
  const bellX = 232 * u
  const row = 2 * (Math.abs(thumbX) + 56 * u)
  const cy = Math.min(chin + H * 0.059, H - frame.safe.bottom - 60 * u)
  const x = clamp(cx, frame.safe.left + row / 2, W - frame.safe.right - row / 2)
  // The clicks, from the settle, squeezed to fit a shorter ask.
  const full = POP.in + SUBSCRIBE.clicks.reduce((p, q) => p + q, 0) + SUBSCRIBE.rest + POP.out
  const k = Math.min(1, Math.max(0.4, length / full))
  const like = POP.in + SUBSCRIBE.clicks[0] * k
  const sub = like + SUBSCRIBE.clicks[1] * k
  const bell = sub + SUBSCRIBE.clicks[2] * k
  const soft = { shadow: { color: 'rgba(0, 0, 0, 0.28)', blur: 8 * u, y: 2 * u } }
  const bellUnit = 4.4 * u
  // Turns at a click, on that frame.
  const turns = <T extends string>(t: number, from: T, to: T): { keys: Key<string>[] } => ({
    keys: [
      { t: t - 0.001, v: from, ease: 'hold' },
      { t, v: to }
    ]
  })
  const press = (t: number, to: number): Key<number>[] => [
    { t: t - 0.05, v: 1, ease: 'out-quad' },
    { t, v: to, ease: 'out-cubic' },
    { t: t + 0.2, v: 1 }
  ]
  const ring = (t: number, at: number): Layer => ({
    kind: 'shape',
    start,
    end,
    shape: { type: 'ellipse', w: 40 * u, h: 40 * u },
    stroke: { color: '#8FEAFF', width: 4 * u },
    transform: {
      x: at,
      scale: { keys: [{ t, v: 0.4, ease: 'out-quad' }, { t: t + 0.3, v: 3 }] },
      opacity: { keys: [{ t: t - 0.001, v: 0, ease: 'hold' }, { t, v: 1, ease: 'in-quad' }, { t: t + 0.3, v: 0 }] }
    }
  })
  const layers: Layer[] = [
    {
      kind: 'image',
      start,
      end,
      icon: 'thumbs-up',
      iconFill: true,
      color: turns(like, '#FFFFFF', SUBSCRIBE.red),
      strokeWidth: 1.2,
      w: 100 * u,
      h: 100 * u,
      effects: soft,
      transform: { y: -4 * u, scale: { keys: [{ t: 0, v: 1 }, ...press(like, 0.86)] } }
    },
    {
      kind: 'group',
      start,
      end,
      transform: { scale: { keys: [{ t: 0, v: 1 }, ...press(sub, 0.93)] } },
      children: [
        {
          kind: 'shape',
          start,
          end,
          shape: { type: 'rect', w: pw, h: ph, radius: 11 * u },
          fill: turns(sub, '#FFFFFF', SUBSCRIBE.red),
          effects: soft
        },
        {
          kind: 'text',
          start,
          end,
          text: 'SUBSCRIBE',
          // Heavy capitals 0.033 of the height tall across 0.137 of the width: Inter's, drawn a touch narrower.
          font: { family: 'Inter ExtraBold', size: 49 * u, lineHeight: 1 },
          fill: turns(sub, SUBSCRIBE.red, '#FFFFFF'),
          align: 'center',
          valign: 'middle',
          transform: { y: 1 * u, scaleX: 0.92 }
        }
      ]
    },
    {
      // The bell, 0.035 of the width by 0.079 of the height, its knob 0.034 of the height over the row's middle. It
      // rings: three swings that die away, about the knob.
      kind: 'group',
      start,
      end,
      transform: {
        y: -37 * u,
        rotation: {
          keys: [
            { t: 0, v: 0 },
            { t: bell, v: 0, ease: 'in-out-quad' },
            { t: bell + 0.08, v: 16, ease: 'in-out-quad' },
            { t: bell + 0.18, v: -12, ease: 'in-out-quad' },
            { t: bell + 0.28, v: 6, ease: 'in-out-quad' },
            { t: bell + 0.38, v: 0 }
          ]
        }
      },
      children: [
        {
          kind: 'shape',
          start,
          end,
          shape: { type: 'ellipse', w: 4.4 * bellUnit, h: 4.4 * bellUnit, x: 0, y: (19.6 - 2.5) * bellUnit },
          fill: turns(bell, '#FFFFFF', SUBSCRIBE.red)
        },
        {
          kind: 'shape',
          start,
          end,
          shape: { type: 'polygon', points: BELL.map(([gx, gy]) => [(gx - 12) * bellUnit, (gy - 2.5) * bellUnit] as [number, number]) },
          fill: turns(bell, '#FFFFFF', SUBSCRIBE.red),
          effects: soft
        }
      ]
    },
    ring(like, thumbX),
    ring(sub, 0),
    ring(bell, bellX)
  ]
  // The pointer: in at the thumb's lower right half a second before its click, onto it, then gliding to the pill
  // and the bell in turn, pressing on each. Its tip is its origin.
  const glide = 0.32
  const arrive = Math.max(POP.in * 0.5, like - 0.5)
  const hold = (t: number, v: number, ease: Key<number>['ease'] = 'in-out-cubic'): Key<number> => ({ t, v, ease })
  const tipX: Key<number>[] = [
    hold(0, thumbX + 70 * u),
    hold(arrive, thumbX + 70 * u),
    hold(like - 0.08, thumbX + 14 * u),
    hold(sub - glide - 0.06, thumbX + 14 * u),
    hold(sub - 0.06, 40 * u),
    hold(bell - glide - 0.06, 40 * u),
    { t: bell - 0.06, v: bellX + 8 * u }
  ]
  const tipY: Key<number>[] = [hold(0, 70 * u), hold(arrive, 70 * u), { t: like - 0.08, v: 14 * u }]
  const unit = 2.4 * u
  layers.push({
    kind: 'shape',
    start,
    end,
    shape: { type: 'polygon', points: ARROW.map(([px, py]) => [px * unit, py * unit] as [number, number]) },
    fill: '#000000',
    stroke: { color: '#FFFFFF', width: 2.4 * u, join: 'round' },
    transform: {
      x: { keys: tipX },
      y: { keys: tipY },
      opacity: { keys: [{ t: arrive - 0.001, v: 0, ease: 'hold' }, { t: arrive, v: 1 }] },
      scale: { keys: [{ t: 0, v: 1 }, ...press(like, 0.85), ...press(sub, 0.85), ...press(bell, 0.85)] }
    }
  })
  // Each part pops about its own middle, two frames after the one to its left, and all leave together; one pop of
  // the whole row would fling its ends a fifth of a vertical frame in a frame.
  const [thumb, pill, bellPart, ...rest] = layers
  const part = (layer: Layer, i: number, px: number): Layer => ({
    kind: 'group',
    start,
    end,
    transform: { x: px, scale: { keys: popKeys('pop', i * (2 / 60), null) } },
    children: [layer]
  })
  const pointer = rest.pop() as Layer
  return [
    {
      kind: 'group',
      start,
      end,
      motionBlur: { shutter: POP.shutter, samples: 8 },
      transform: { x, y: cy },
      children: [
        part(thumb, 0, thumbX),
        part(pill, 1, 0),
        part(bellPart, 2, bellX),
        ...rest,
        { kind: 'group', start, end, transform: { opacity: { keys: [{ t: 0, v: 1 }, ...tail([POP.out, 1, 'in-quad'], [0, 0])] } }, children: [pointer] }
      ]
    }
  ]
}

register(
  {
    kind: 'pop',
    title: 'Chest pop',
    about:
      'A thing popping onto the chest just under the chin as it is named, as tech reviewers set products: a product cut-out, an app icon or a logo, held a second or two, then shrinking away. Never on the face; the captions stay over its foot. items are the things: label the name, value the picture (an asset id like a3, shown as its cut-out with no background; si:slug for a Simple Icons mark; brand:Name for one of the creator’s own logos; icon:name for a Lucide icon; who for someone not named yet, a dark head and shoulders with a question mark on the head, for a hook that asks who before they are named; who:a3 for the same from a head-and-shoulders picture of them, their own outline blacked out and risen from the foot of a Short’s frame, best when the next shot shows them; empty for the brand’s own mark by its name), at the word that names it, like [{"label":"RAM","value":"a3","at":"w14"}]. One sits under the chin; two named together go either side of the chest by the shoulders, like a MacBook and an iPad; three or more follow one another under the chin. pop grows from nothing with no bounce; overshoot goes past its size to 110% and back, for a louder edit. Use it for the thing itself, never for a figure of speech.',
    styles: STYLES,
    places: PLACES,
    length: 1.8,
    lead: POP.lead,
    fields: [{ slot: 'items', label: 'Things' }],
    example: {
      call: { from: 'w12', to: '1.8s', items: [{ label: 'RAM', value: 'a1', at: 'w12' }] },
      says: 'the RAM’s cut-out pops onto the chest as it is named'
    },
    check: (call) => {
      if (!popThings(call).length) return 'A chest pop needs a thing to show, like a product picture or a brand.'
      if (call.style && !(STYLES as readonly string[]).includes(call.style))
        return `A chest pop is ${STYLES.join(' or ')}; ${call.style} is not one of them.`
      if (call.place && call.place !== 'auto' && !(PLACES as readonly string[]).includes(call.place))
        return `A chest pop goes ${PLACES.join(', ')}; not ${call.place}.`
      return null
    },
    pictures: (call) => popThings(call).flatMap((t) => pictureOf(t.value) ?? []),
    underCaptions: true,
    build: pops,
    name: (call) => {
      const names = popThings(call).map((t) => t.name)
      return names.length === 1 ? `a pop of the ${names[0]}` : `pops of ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
    }
  },
  {
    kind: 'subscribe',
    title: 'Subscribe ask',
    about:
      'The ask to like and subscribe, on the chest under the chin: a like thumb, a SUBSCRIBE button and a bell in a row, popping in as the ask starts; a pointer then clicks the like, the button and the bell in turn, each turning red, and it shrinks away. from the word that starts the ask (often "like" or "subscribe"), for about 3.5 s. Once a video, near the end.',
    styles: [],
    places: [],
    length: 3.5,
    lead: POP.lead,
    fields: [],
    example: { call: { from: 'w12', to: '3.5s' }, says: 'the like, subscribe and bell row on the chest, each clicked in turn' },
    check: () => null,
    underCaptions: true,
    build: subscribe,
    name: () => 'the subscribe ask'
  }
)
