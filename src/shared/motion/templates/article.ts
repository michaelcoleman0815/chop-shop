import type { PageText } from '../../edit/schema'
import { keys, tail } from '../anim'
import type { MotionCall } from '../schema'
import type { Fill, Layer } from '../types'
import { register, type BuildContext } from './registry'

/**
 * A real article: the page itself filling the frame, as the owner shows the news they talk about
 * (docs/research/tech-content.md, measured on every frame of their videos).
 *
 * - slide: the cut lands on the page's white and the page comes up from below on a fast exponential ease, streaked
 *   by motion blur, settled in about half a second, with no scale and no sideways move. cut: in place on the cut.
 * - It then pushes in evenly, 3.5% a second for 3.4 s (theirs run 2.5 to 4.5%), about the lines it marks, and holds.
 * - A spotlight: everything outside a band across the full width through those lines darkens to 55% in a straight
 *   ramp over 1.1 s, from 0.3 s in; the band's edges are soft, 7% of the height.
 * - A marker: pure yellow (248, 251, 15) behind the words, the text staying black, square corners, line by line,
 *   left to right at an even speed (0.7 of the frame's width a second), from the word where the speaker starts to
 *   read them (each row's `at`). The words are found on the page by what it says (Asset.text, read on this Mac), so
 *   it marks the very words read, not a guess at where lines fall.
 *
 * Captions stay where they are over it, as the owner keeps theirs.
 */

const STYLES = ['slide', 'cut'] as const

/** The owner's marker yellow, measured on their frames. */
export const MARKER_YELLOW = '#F8FB0F'
/** How fast the marker draws along a line, in frame widths a second. */
const SWEEP = 0.7
/** Where the lines it marks sit in the frame: the middle of the owner's band (0.39 to 0.54 of the height). */
const FOCUS_Y = 0.465
/** The push: even, this much a second, for this long, then still. */
const PUSH_RATE = 0.035
const PUSH_SEC = 3.4
/**
 * The slide: the cut holds the page's white alone for a 60th of a second, then the page comes up from this far below
 * (a share of the frame's shorter side, so a Short's page comes up as far as a wide one's) on an exponential ease this long, each 60th about 0.83 of the way left, as theirs (0.703,
 * 0.558, 0.492, 0.447 ... of the height), streaked by a shutter of a 50th: heavy for the first few frames, as theirs,
 * and nearly sharp by a tenth of a second.
 */
const WHITE_SEC = 1 / 60
const SLIDE_FROM = 0.45
const SLIDE_SEC = 0.62
const SHUTTER = 1 / 50
/** The spotlight: what the rest is darkened to, when it starts, how long it takes, and the band's soft edge. */
const DIM = 0.45
const DIM_FROM = 0.3
const DIM_SEC = 1.1
const SOFT = 0.07
/** A marker row with no word to start on starts this long after the page lands. */
const MARK_AFTER = 0.5

const ASSET_ID = /^a\d+$/
const pageAsset = (text: string[]): string => (text[0] ?? '').trim()

/** A word as it is compared: lower case, letters and figures only. */
const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** Whether two words read the same, allowing a letter's slip in a long one (the page's text is read, not typed). */
function same(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  let j = 0
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++
  return Math.max(a.length, b.length) - i - j <= 1
}

/** A word on the page, with the line it is on. */
export interface PageWord {
  text: string
  box: [number, number, number, number]
  line: number
}

/**
 * The run of words on the page that says the quote, in reading order, or null when no run says most of it: the
 * longest start that matches at least 60% of the quote's words in order, a word missing or misread here and there.
 */
export function markedWords(page: PageText, quote: string): PageWord[] | null {
  const words: PageWord[] = page.lines.flatMap((l, line) => l.words.map((w) => ({ text: w.text, box: w.box, line })))
  const said = quote.split(/\s+/).map(norm).filter(Boolean)
  if (said.length === 0 || words.length === 0) return null
  const seen = words.map((w) => norm(w.text))
  let best: { from: number; to: number; hits: number } | null = null
  for (let i = 0; i < seen.length; i++) {
    if (!same(seen[i], said[0]) && !(said.length > 1 && same(seen[i], said[1]))) continue
    // Walk the quote along the page from here, skipping a page word or a quote word where one is missing.
    let p = i
    let q = same(seen[i], said[0]) ? 0 : 1
    let hits = 0
    let last = i
    while (p < seen.length && q < said.length) {
      if (same(seen[p], said[q])) {
        hits++
        last = p
        p++
        q++
      } else if (p + 1 < seen.length && same(seen[p + 1], said[q])) p++
      else q++
    }
    if (!best || hits > best.hits) best = { from: i, to: last, hits }
  }
  if (!best || best.hits < Math.max(1, Math.ceil(said.length * 0.6))) return null
  return words.slice(best.from, best.to + 1)
}

/** How much of the frame's width the page's text column fills, and the most it is zoomed to get there. */
const COLUMN = 0.84
const MAX_ZOOM = 2.5

/**
 * Where the page's running text is, across: its left edge and width as shares of the page, from the lines of four
 * words or more (a headline's or a menu's short lines aside), the edges most of them keep to. Null on a page with
 * too few such lines to tell.
 */
export function textColumn(page: PageText): [number, number] | null {
  const body = page.lines.filter((l) => l.words.length >= 4)
  if (body.length < 3) return null
  const at = (v: number[], q: number): number => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(q * v.length))]
  const left = at(body.map((l) => l.box[0]), 0.1)
  const right = at(body.map((l) => l.box[0] + l.box[2]), 0.9)
  return right - left > 0.05 ? [left, right - left] : null
}

/** The marked words as one box per line, in page shares: where the marker draws. */
export function markedLines(words: PageWord[]): [number, number, number, number][] {
  const lines = new Map<number, PageWord[]>()
  for (const w of words) lines.set(w.line, [...(lines.get(w.line) ?? []), w])
  return [...lines.values()].map((ws) => {
    const x0 = Math.min(...ws.map((w) => w.box[0]))
    const x1 = Math.max(...ws.map((w) => w.box[0] + w.box[2]))
    const y0 = Math.min(...ws.map((w) => w.box[1]))
    const y1 = Math.max(...ws.map((w) => w.box[1] + w.box[3]))
    return [x0, y0, x1 - x0, y1 - y0]
  })
}

function article(ctx: BuildContext): Layer[] {
  const { frame, item, span } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const length = end - start
  const id = pageAsset(item.text)
  const size = ctx.picture(id)
  if (!size) throw new Error(`There is no picture ${id} in this edit.`)
  const style = (STYLES as readonly string[]).includes(item.style) ? item.style : 'slide'
  const aspect = size.width > 0 && size.height > 0 ? size.height / size.width : 9 / 16
  const page = ctx.pageText?.(id) ?? null

  // The page's text column fills most of the frame's width, as the owner zooms theirs (0.84 of it in Tech
  // Expensive), the page always covering the frame; without its words read, the whole page fills the width.
  const column = page ? textColumn(page) : null
  const zoom = column ? Math.min(MAX_ZOOM, Math.max(1, COLUMN / column[1])) : 1
  const pw = W * zoom
  const ph = pw * aspect
  const left = column ? Math.min(0, Math.max(W - pw, W / 2 - (column[0] + column[1] / 2) * pw)) : 0
  // What it marks: each row's words, found on the page, as boxes per line.
  const marks = (item.items ?? [])
    .map((row) => ({ row, words: page && row.value.trim() ? markedWords(page, row.value) : null }))
    .filter((m): m is { row: (typeof item.items)[number]; words: PageWord[] } => m.words !== null)
    .map((m) => ({ row: m.row, lines: markedLines(m.words) }))
  // The region it lights and pushes in on: the marked lines, else the box asked for (page shares), else none.
  const all = marks.flatMap((m) => m.lines)
  const asked = item.box.length === 4 && item.box[2] > 0.005 && item.box[3] > 0.005 ? (item.box as [number, number, number, number]) : null
  const focus: [number, number, number, number] | null = all.length
    ? [
        Math.min(...all.map((b) => b[0])),
        Math.min(...all.map((b) => b[1])),
        Math.max(...all.map((b) => b[0] + b[2])) - Math.min(...all.map((b) => b[0])),
        Math.max(...all.map((b) => b[1] + b[3])) - Math.min(...all.map((b) => b[1]))
      ]
    : asked
  // On a Short, a page made for a wide screen is unreadable at the frame's width (the plan's critic, 2 December 2026).
  if (frame.shape === 'vertical') {
    const words = page && column ? passageWords(page, (item.items ?? []).map((r) => r.value).filter((v) => v.trim()), asked) : []
    return words.length
      ? stackedPage(ctx, { id, aspect, page: page as PageText, words, ats: (item.items ?? []).map((r) => r.at), style })
      : pictureCard(ctx, { id, aspect, style, focus })
  }
  // Where the page's top sits at rest: the focus at the band's place, the page always covering the frame.
  const fy = focus ? (focus[1] + focus[3] / 2) * ph : ph * 0.25
  let top = H * FOCUS_Y - fy
  top = ph >= H ? Math.min(0, Math.max(H - ph, top)) : (H - ph) / 2
  const cx = W / 2
  const cy = top + fy
  // At rest, the band's top and bottom in the frame.
  const band = focus ? { y0: top + focus[1] * ph, y1: top + (focus[1] + focus[3]) * ph } : null

  // In: slid up from below on a fast exponential ease, or in place on the cut.
  const slide = style === 'slide'
  const landed = slide ? WHITE_SEC + Math.min(SLIDE_SEC, length * 0.3) : 0
  const rise = Math.min(W, H) * SLIDE_FROM
  const pushEnd = Math.min(length, landed + PUSH_SEC)
  const push = 1 + PUSH_RATE * (pushEnd - landed)
  const group: Layer = {
    kind: 'group',
    start,
    end,
    transform: {
      // Scaled about the marked lines, so they stay where they are as it pushes in.
      x: cx,
      y: slide ? keys([0, cy + rise, 'hold'], [WHITE_SEC, cy + rise, 'out-expo'], [landed, cy]) : cy,
      anchorX: cx,
      anchorY: cy,
      scale: keys([0, 1], [landed, 1, 'linear'], [pushEnd, push]),
      ...(slide ? { opacity: keys([0, 0, 'hold'], [WHITE_SEC, 1]) } : {})
    },
    // The fast first frames of the slide streak, as a camera's shutter would draw them.
    ...(slide ? { motionBlur: { shutter: SHUTTER, samples: 10 } } : {}),
    children: [
      { kind: 'image', start, end, asset: id, w: pw, h: ph, fit: 'fill', transform: { x: left + pw / 2, y: top + ph / 2 } },
      ...marks.flatMap((m) => markerLayers(ctx, m.row.at, m.lines, { left, top, pw, ph, landed })),
      ...(band ? spotlight(start, end, { W, H, band }) : [])
    ]
  }
  // The page's white behind it, so the cut lands on white and the slide comes up over it.
  const ground: Layer = {
    kind: 'shape',
    start,
    end,
    shape: { type: 'rect', w: W, h: H },
    fill: '#FFFFFF',
    transform: { x: W / 2, y: H / 2, opacity: { keys: [{ t: 0, v: 1 }, ...tail([0.04, 1], [0, 0])] } }
  }
  return [ground, group]
}

/** When a row's marker sets off: on its word, else a little after the page lands. */
function markStart(ctx: BuildContext, at: string, landed: number): number {
  const when = at.trim() ? ctx.time(at) : null
  return Math.max(landed, when !== null ? when - ctx.span.start : landed + MARK_AFTER)
}

/** One rect per marked line, drawn left to right at an even speed, one line after another, multiplied into the page. */
function markerLayers(
  ctx: BuildContext,
  at: string,
  lines: [number, number, number, number][],
  place: { left: number; top: number; pw: number; ph: number; landed: number; speed?: number }
): Layer[] {
  const { start, end } = ctx.span
  const W = ctx.frame.width
  let t = markStart(ctx, at, place.landed)
  return lines.map(([x, y, w, h]) => {
    const left = place.left + x * place.pw
    const width = w * place.pw
    const tall = h * place.ph * 1.18
    const from = t
    t += width / (place.speed ?? SWEEP * W)
    return {
      kind: 'shape',
      start,
      end,
      // From its left edge, so it grows rightward.
      shape: { type: 'rect', w: width, h: tall, x: width / 2 },
      fill: MARKER_YELLOW,
      blend: 'multiply',
      transform: {
        x: left,
        y: place.top + (y + h / 2) * place.ph,
        scaleX: keys([0, 0], [from, 0, 'linear'], [t, 1])
      }
    } satisfies Layer
  })
}

/** Everything but a band across the full width darkened, in a straight ramp, the band's edges soft. */
function spotlight(start: number, end: number, at: { W: number; H: number; band: { y0: number; y1: number }; across?: { x: number; w: number } }): Layer[] {
  const { W, H, band } = at
  const across = at.across ?? { x: W / 2, w: W * 1.4 }
  const soft = H * SOFT
  // Room round the lines, so the band holds them whole with their marker.
  const pad = (band.y1 - band.y0) * 0.35 + H * 0.01
  const y0 = band.y0 - pad
  const y1 = band.y1 + pad
  const shade = `rgba(0, 0, 0, ${DIM})`
  const clear = 'rgba(0, 0, 0, 0)'
  const opacity = keys([0, 0], [DIM_FROM, 0, 'linear'], [DIM_FROM + DIM_SEC, 1])
  // Wider and taller than the frame, so neither the slide nor the push ever shows an edge.
  const rect = (y: number, h: number, fill: Fill): Layer => ({
    kind: 'shape',
    start,
    end,
    shape: { type: 'rect', w: across.w, h },
    fill,
    transform: { x: across.x, y, opacity }
  })
  return [
    rect(y0 - soft - H, H * 2, shade),
    rect(y0 - soft / 2, soft, { gradient: 'linear', angle: 90, stops: [[0, shade], [1, clear]] }),
    rect(y1 + soft / 2, soft, { gradient: 'linear', angle: 90, stops: [[0, clear], [1, shade]] }),
    rect(y1 + soft + H, H * 2, shade)
  ]
}

// ---------- On a Short ----------

/** The passage's words this tall on a Short: about 50 px on a 1920 frame, the hero of the frame and read on a phone. */
const SHORT_WORDS = 0.026
/** How wide a stacked piece of a line may be, and where the stack's left edge sits, as shares of the frame's width. */
const SHORT_ROW = 0.86
const SHORT_LEFT = 0.07

/** The page's in and its slow push, as on a wide frame: up from below, streaked, or in place on the cut. */
function pageMotion(style: string, length: number, W: number, H: number): { slide: boolean; landed: number; rise: number; pushEnd: number; push: number } {
  const slide = style === 'slide'
  const landed = slide ? WHITE_SEC + Math.min(SLIDE_SEC, length * 0.3) : 0
  const pushEnd = Math.min(length, landed + PUSH_SEC)
  return { slide, landed, rise: Math.min(W, H) * SLIDE_FROM, pushEnd, push: 1 + PUSH_RATE * (pushEnd - landed) }
}

/** The words a Short's page shows: those it marks, else those in the box asked for, in reading order. */
export function passageWords(page: PageText, quotes: string[], box: [number, number, number, number] | null): PageWord[] {
  const marked = quotes.flatMap((q) => markedWords(page, q) ?? [])
  if (marked.length) return marked
  if (!box) return []
  const [x, y, w, h] = box
  return page.lines.flatMap((l, line) =>
    l.words
      .filter((wd) => {
        const cx = wd.box[0] + wd.box[2] / 2
        const cy = wd.box[1] + wd.box[3] / 2
        return cx >= x && cx <= x + w && cy >= y && cy <= y + h
      })
      .map((wd) => ({ text: wd.text, box: wd.box, line }))
  )
}

/** A line's words cut into pieces no wider than `most` (page shares), at the gaps between words. */
export function piecesOf(words: PageWord[], most: number): PageWord[][] {
  const out: PageWord[][] = []
  for (const wd of words) {
    const last = out[out.length - 1]
    const first = last?.[0]
    const fits = first && first.line === wd.line && wd.box[0] + wd.box[2] - first.box[0] <= most
    if (fits) last.push(wd)
    else out.push([wd])
  }
  return out
}

/**
 * A text page on a Short, Cutalong's own way: a line made for a wide screen is unreadable at a Short's width and too
 * long to pan along (the plan's critic, 2 December 2026), so the passage it reads, or the box asked for, is cut from
 * the real page at the gaps between words and stacked in a column, about 50 px tall, on the page's white. Its marker
 * sweeps each piece in turn at the pace there is time for. It comes up as the page does, and pushes in slowly.
 */
function stackedPage(
  ctx: BuildContext,
  p: { id: string; aspect: number; page: PageText; words: PageWord[]; ats: string[]; style: string }
): Layer[] {
  const { frame, span } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const length = end - start
  const heights = p.words.map((w) => w.box[3]).sort((a, b) => a - b)
  const wordH = heights[Math.floor(heights.length / 2)] ?? 0.012
  const pw = (SHORT_WORDS * H) / Math.max(1e-4, wordH * p.aspect)
  const ph = pw * p.aspect
  const pieces = piecesOf(p.words, (SHORT_ROW * W) / pw)
  const padX = 0.004
  const padY = wordH * 0.35
  const rowH = (wordH + 2 * padY) * ph
  const pitch = rowH * 1.12
  const blockH = pitch * (pieces.length - 1) + rowH
  const top0 = H * FOCUS_Y - blockH / 2
  const m = pageMotion(p.style, length, W, H)
  // The marker's pace: the frame's own sweep, or faster where the pieces would not be drawn before it goes.
  const widths = pieces.map((pc) => (pc[pc.length - 1].box[0] + pc[pc.length - 1].box[2] - pc[0].box[0] + 2 * padX) * pw)
  const first = markStart(ctx, p.ats[0] ?? '', m.landed)
  const speed = Math.max(SWEEP * W, widths.reduce((a, b) => a + b, 0) / Math.max(1.2, length - 0.5 - first))
  let t = first
  const layers: Layer[] = []
  // A piece's room either side stops half way to the words beside it on the page, so none shows a sliver of them.
  const room = (w: PageWord, side: -1 | 1): number => {
    const line = p.page.lines[w.line]?.words ?? []
    const at = line.findIndex((o) => o.box[0] === w.box[0] && o.box[1] === w.box[1])
    const other = at < 0 ? undefined : line[at + side]
    if (!other) return padX
    const gap = side > 0 ? other.box[0] - (w.box[0] + w.box[2]) : w.box[0] - (other.box[0] + other.box[2])
    return Math.max(0, Math.min(padX, gap / 2))
  }
  // And above and below, half way to the lines over and under it, so none carries their tops or tails either
  // (v4 of the Netflix Short, 2 December 2026: a grey seam of the next line under three of Apple's).
  const roomY = (pc: PageWord[], x0: number, x1: number, side: -1 | 1): number => {
    const top = Math.min(...pc.map((w) => w.box[1]))
    const bottom = Math.max(...pc.map((w) => w.box[1] + w.box[3]))
    const mid = (top + bottom) / 2
    let gap = Infinity
    p.page.lines.forEach((l, li) => {
      if (li === pc[0].line) return
      for (const o of l.words) {
        if (o.box[0] + o.box[2] <= x0 || o.box[0] >= x1) continue
        const oMid = o.box[1] + o.box[3] / 2
        if (side > 0 && oMid > mid + wordH / 2) gap = Math.min(gap, Math.max(0, o.box[1] - bottom))
        if (side < 0 && oMid < mid - wordH / 2) gap = Math.min(gap, Math.max(0, top - (o.box[1] + o.box[3])))
      }
    })
    return Math.min(padY, gap / 2)
  }
  pieces.forEach((pc, i) => {
    const x0 = pc[0].box[0] - room(pc[0], -1)
    const x1 = pc[pc.length - 1].box[0] + pc[pc.length - 1].box[2] + room(pc[pc.length - 1], 1)
    const top = Math.min(...pc.map((w) => w.box[1]))
    const bottom = Math.max(...pc.map((w) => w.box[1] + w.box[3]))
    const y0 = top - roomY(pc, x0, x1, -1)
    const y1 = bottom + roomY(pc, x0, x1, 1)
    const w = (x1 - x0) * pw
    const h = (y1 - y0) * ph
    const left = W * SHORT_LEFT
    // The words, not the piece, sit on the row's line, so rows with less room above than below still line up.
    const y = top0 + i * pitch + rowH / 2 - ((top + bottom) / 2 - (y0 + y1) / 2) * ph
    const from = t
    t += w / speed
    layers.push(
      {
        kind: 'image',
        start,
        end,
        asset: p.id,
        w,
        h,
        fit: 'fill',
        crop: { left: Math.max(0, x0), right: Math.max(0, 1 - x1), top: Math.max(0, y0), bottom: Math.max(0, 1 - y1) },
        transform: { x: left + w / 2, y }
      },
      {
        kind: 'shape',
        start,
        end,
        shape: { type: 'rect', w, h: h * 0.92, x: w / 2 },
        fill: MARKER_YELLOW,
        blend: 'multiply',
        transform: { x: left, y, scaleX: keys([0, 0], [from, 0, 'linear'], [t, 1]) }
      }
    )
  })
  const cx = W / 2
  const cy = top0 + blockH / 2
  return [
    whiteGround(ctx),
    {
      kind: 'group',
      start,
      end,
      transform: {
        x: cx,
        y: m.slide ? keys([0, cy + m.rise, 'hold'], [WHITE_SEC, cy + m.rise, 'out-expo'], [m.landed, cy]) : cy,
        anchorX: cx,
        anchorY: cy,
        scale: keys([0, 1], [m.landed, 1, 'linear'], [m.pushEnd, 1 + (m.push - 1) * 0.6]),
        ...(m.slide ? { opacity: keys([0, 0, 'hold'], [WHITE_SEC, 1]) } : {})
      },
      ...(m.slide ? { motionBlur: { shutter: SHUTTER, samples: 10 } } : {}),
      children: layers
    }
  ]
}

/**
 * A picture that is not a page of text on a Short (a screenshot of a player, a photo): a card across the width with
 * rounded corners, over a darkened, blurred copy of itself filling the frame, as MKBHD squares footage from elsewhere.
 * It comes up as the page does and pushes in slowly, about the box asked for where there is one.
 */
function pictureCard(ctx: BuildContext, p: { id: string; aspect: number; style: string; focus: [number, number, number, number] | null }): Layer[] {
  const { frame, span } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const length = end - start
  let cw = W * 0.9
  let ch = cw * p.aspect
  if (ch > H * 0.6) {
    ch = H * 0.6
    cw = ch / p.aspect
  }
  const cx = W / 2
  const cy = H * 0.42
  const m = pageMotion(p.style, length, W, H)
  const cover = Math.max(W, H / p.aspect) * 1.12
  const r = W * 0.035
  const anchorX = p.focus ? cx - cw / 2 + (p.focus[0] + p.focus[2] / 2) * cw : cx
  const anchorY = p.focus ? cy - ch / 2 + (p.focus[1] + p.focus[3] / 2) * ch : cy
  return [
    { kind: 'image', start, end, asset: p.id, w: cover, h: cover * p.aspect, fit: 'fill', effects: { blur: W * 0.04 }, transform: { x: W / 2, y: H / 2 } },
    { kind: 'shape', start, end, shape: { type: 'rect', w: W, h: H }, fill: 'rgba(0, 0, 0, 0.5)', transform: { x: W / 2, y: H / 2 } },
    {
      kind: 'group',
      start,
      end,
      transform: {
        x: anchorX,
        y: m.slide ? keys([0, anchorY + m.rise, 'hold'], [WHITE_SEC, anchorY + m.rise, 'out-expo'], [m.landed, anchorY]) : anchorY,
        anchorX,
        anchorY,
        scale: keys([0, 1], [m.landed, 1, 'linear'], [m.pushEnd, 1 + (m.push - 1) * 0.6]),
        ...(m.slide ? { opacity: keys([0, 0, 'hold'], [WHITE_SEC, 1]) } : {})
      },
      ...(m.slide ? { motionBlur: { shutter: SHUTTER, samples: 10 } } : {}),
      children: [
        { kind: 'shape', start, end, shape: { type: 'rect', w: cw, h: ch, radius: r }, fill: '#000000', effects: { shadow: { color: 'rgba(0, 0, 0, 0.5)', blur: W * 0.05, y: W * 0.015 } }, transform: { x: cx, y: cy } },
        {
          kind: 'group',
          start,
          end,
          mask: { shape: { type: 'rect', w: cw, h: ch, radius: r, x: cx, y: cy } },
          children: [{ kind: 'image', start, end, asset: p.id, w: cw, h: ch, fit: 'fill', transform: { x: cx, y: cy } }]
        }
      ]
    }
  ]
}

/** The page's white behind it, so the cut lands on white and the slide comes up over it. */
function whiteGround(ctx: BuildContext): Layer {
  const { frame, span } = ctx
  return {
    kind: 'shape',
    start: span.start,
    end: span.end,
    shape: { type: 'rect', w: frame.width, h: frame.height },
    fill: '#FFFFFF',
    transform: { x: frame.width / 2, y: frame.height / 2, opacity: { keys: [{ t: 0, v: 1 }, ...tail([0.04, 1], [0, 0])] } }
  }
}

register({
  kind: 'article',
  title: 'Article',
  about:
    'A real article, post or page filling the frame, as a tech news video shows what it is talking about: text is the page’s picture id from the material, like ["a3"] (a page captured from its link, whose words the material lists). slide (the default) cuts to the page’s white and slides the page up from below in half a second, streaked; cut shows it in place on the cut. It then pushes in slowly on the lines it marks. items mark what the speaker reads off the page: each row’s value is the words as they are on the page, quoted exactly, a sentence or two, and its at is the word where the speaker starts reading them, like [{"value":"Valve has added CD-ROM drive support","at":"w212"}]; the marker sweeps along them in yellow as they are read, and everything but those lines dims. Mark one passage, two at most. box is a region of the page to light instead, as shares of the page picture, when nothing is read off it. Captions stay on over it.',
  styles: STYLES,
  places: [],
  length: 5,
  lead: 0,
  fields: [{ slot: 'items', label: 'The words it marks, as on the page, and the word each is read from' }],
  check: (call) => {
    if (!ASSET_ID.test(pageAsset(call.text))) return 'An article needs the picture of its page, like ["a3"].'
    if (call.style && !(STYLES as readonly string[]).includes(call.style))
      return `An article is ${STYLES.join(' or ')}; ${call.style} is not one of them.`
    return null
  },
  example: {
    call: { from: 'w12', to: '6s', text: ['a1'], items: [{ value: 'Valve has added CD-ROM drive support', at: 'w14' }] },
    says: 'the page in a1 slides up, pushes in, and marks the line the speaker reads from w14'
  },
  pictures: (call: MotionCall) => (ASSET_ID.test(pageAsset(call.text)) ? [pageAsset(call.text)] : []),
  // The owner's captions stay over the page.
  underCaptions: true,
  build: article,
  name: () => 'an article'
})
