import { num } from './anim'
import { sampleTransform } from './draw'
import { groundOf } from './leave'
import type { Frame } from './theme'
import type { Layer, TextLayer } from './types'

/**
 * When a graphic's parts land, read off its built layers, so a sound on what appears lands with the picture
 * (presets/appear) however the template times its parts. Everything drawn comes into view at some moment; moments
 * that follow each other within PART_GAP_SEC are one part landing (a row's plate, its icon, then its words), and a
 * part lands when the first of them does. A part is the graphic's first, or one that brings words or a picture: a
 * line drawing itself on or a dot moving along it is not a part of its own, and a line is seen once it has drawn
 * some of itself. A group shows nothing of its own: it holds back what is in it until it is seen. Opacity, size and
 * drawing on are read; a part that slides in from outside the frame at full opacity is taken as landing as it starts.
 */

/** Arrivals closer than this, one after another, are one part landing. */
export const PART_GAP_SEC = 0.3
/** How often a layer is looked at for when it comes into view, in seconds. */
const STEP = 1 / 60
/** Seen: at least this opaque, and at least this much of its size. */
const SEEN_OPACITY = 0.5
const SEEN_SCALE = 0.3

/** Seen: a line that draws itself on has drawn at least this share of itself. */
const SEEN_DRAWN = 0.05

function seenAt(l: Layer, t: number): boolean {
  const local = t - l.start
  const length = l.end - l.start
  const s = sampleTransform(l.transform, local, length)
  if (s.opacity <= SEEN_OPACITY || Math.abs(s.sx) <= SEEN_SCALE || Math.abs(s.sy) <= SEEN_SCALE) return false
  if (l.kind !== 'shape' || !l.trim) return true
  return num(l.trim.end, local, length, 1) - num(l.trim.start, local, length, 0) > SEEN_DRAWN
}

/** The first moment at or after `from` that a layer itself is seen; null when it never is. */
function cameAt(l: Layer, from: number): number | null {
  for (let t = Math.max(from, l.start); t < l.end; t += STEP) if (seenAt(l, t)) return t
  return null
}

/**
 * When a text's first unit is halfway in, for text whose units come in one by one (an animator that is not
 * leaving): its first spoken word, or its stagger's delay. Its own start when nothing holds its units back.
 */
function textIn(l: TextLayer, at: number): number {
  const hidden = (a: { from: { opacity?: number; scale?: number } }): boolean =>
    (a.from.opacity ?? 1) < SEEN_OPACITY || (a.from.scale ?? 1) < SEEN_SCALE
  const comes = (l.animators ?? []).filter((a) => !a.out && hidden(a))
  if (comes.length === 0) return at
  const firsts = comes.map((a) => {
    const said = (l.spans ?? []).map((s) => s.t).filter((t): t is number => t !== undefined)
    const own = a.timing === 'spoken' && said.length ? Math.min(...said) : 0
    return l.start + own + (a.delay ?? 0) + a.duration / 2
  })
  return Math.max(at, Math.min(...firsts))
}

/**
 * Each moment a graphic's parts land, in order, on the output clock: the first is when anything of it is first
 * seen. Empty when nothing of it is ever seen. Given the frame, the ground a graphic lays across the picture to
 * stand on (a wash, a fill over much of it: leave.ts groundOf) is not something that appears: it darkens before the
 * first icon is in.
 */
export function partsOf(layers: Layer[], frame?: Frame): number[] {
  const came: { at: number; content: boolean }[] = []
  const walk = (list: Layer[], from: number): void => {
    for (const l of list) {
      if (frame && groundOf(l, frame)) continue
      const seen = cameAt(l, from)
      if (seen === null) continue
      if (l.kind === 'group') walk(l.children, seen)
      else {
        const content = l.kind === 'text' || l.kind === 'image'
        came.push({ at: l.kind === 'text' ? textIn(l, seen) : seen, content })
      }
    }
  }
  walk(layers, -Infinity)
  came.sort((a, b) => a.at - b.at)
  const bursts: { at: number; content: boolean; last: number }[] = []
  for (const c of came) {
    const burst = bursts[bursts.length - 1]
    if (burst && c.at - burst.last <= PART_GAP_SEC) {
      burst.last = c.at
      burst.content ||= c.content
    } else bursts.push({ at: c.at, content: c.content, last: c.at })
  }
  return bursts.filter((b, i) => i === 0 || b.content).map((b) => b.at)
}
