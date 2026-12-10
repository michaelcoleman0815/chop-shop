import { groundOf } from '../leave'
import type { LayerInput } from '../schema'
import type { CaptionBand } from '../captions'
import type { Frame } from '../theme'
import type { Anim, Layer } from '../types'
import { register, type BuildContext } from './registry'

/**
 * Hand-built layers: anything the model can describe that no template does.
 * A layer's start and end are seconds from the graphic's start, or anchors on
 * the edit; left out, it lasts as long as the graphic. Keyframes count from
 * each layer's own start, as everywhere else.
 */

function resolveTime(value: number | string | undefined, ctx: BuildContext, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value === 'number') return ctx.span.start + value
  return ctx.time(value) ?? fallback
}

function resolveLayer(input: LayerInput, ctx: BuildContext, start: number, end: number): Layer | null {
  const s = Math.max(start, resolveTime(input.start, ctx, start))
  const e = Math.min(end, resolveTime(input.end, ctx, end))
  if (e <= s) return null
  if (input.kind === 'group') {
    const children = input.children.map((c) => resolveLayer(c, ctx, s, e)).filter((c): c is Layer => c !== null)
    return { ...input, start: s, end: e, children }
  }
  return { ...input, start: s, end: e } as Layer
}

/** Where an animated value comes to rest: its last key, or the value itself. */
function settled(v: Anim<number> | undefined, fallback: number): number {
  if (v === undefined) return fallback
  if (typeof v === 'number') return v
  return v.keys.length ? v.keys[v.keys.length - 1].v : fallback
}

/** A layer's own height about its origin, before any transform: [top, bottom]. */
function ownRows(l: Layer): [number, number] | null {
  if (l.kind === 'shape') {
    const g = l.shape
    if (g.type === 'rect' || g.type === 'ellipse') return [(g.y ?? 0) - g.h / 2, (g.y ?? 0) + g.h / 2]
    if (g.type === 'star') return [(g.y ?? 0) - g.outer, (g.y ?? 0) + g.outer]
    if (g.type === 'line' || g.type === 'arrow' || g.type === 'polygon') {
      const ys = g.points.map((p) => p[1])
      return ys.length ? [Math.min(...ys), Math.max(...ys)] : null
    }
    return null
  }
  if (l.kind === 'image') return [-l.h / 2, l.h / 2]
  if (l.kind === 'text') {
    const lines = l.text.split('\n').length
    const h = l.font.size * 1.2 * lines
    return l.valign === 'top' ? [0, h] : l.valign === 'bottom' || l.valign === 'baseline' ? [-h, 0] : [-h / 2, h / 2]
  }
  return null
}

/** When a layer is first seen, in output seconds: its start, or where its opacity first rises from nothing. */
function seenFrom(l: Layer): number {
  const o = l.transform?.opacity
  if (o === undefined) return l.start
  if (typeof o === 'number') return o > 0.02 ? l.start : Infinity
  const up = o.keys.findIndex((k) => k.v > 0.02)
  if (up < 0) return Infinity
  return l.start + (up === 0 ? 0 : o.keys[up - 1].t)
}

/**
 * The rows of the frame hand-built layers hold, each from when its part is first seen to when it ends, washes
 * left out (the captions go over those): each layer's height carried out through its transforms and its groups',
 * where they come to rest. Parts seen over the same stretch share one band.
 */
export function heldRows(layers: Layer[], frame: Frame): CaptionBand[] {
  const held = new Map<string, CaptionBand>()
  const walk = (ls: Layer[], out: (y: number) => number, after: number, depth: number): void => {
    for (const l of ls) {
      if (depth === 0 && groundOf(l, frame)) continue
      const from = Math.max(after, seenFrom(l))
      if (!(from < l.end)) continue
      const t = l.transform
      const y = settled(t?.y, 0)
      const ay = settled(t?.anchorY, 0)
      const sy = settled(t?.scaleY, 1) * settled(t?.scale, 1)
      const to = (v: number): number => out((v - ay) * sy + y)
      if (l.kind === 'group') walk(l.children, to, from, depth + 1)
      const own = ownRows(l)
      if (!own) continue
      const [a, b] = [to(own[0]), to(own[1])].sort((m, n) => m - n)
      const key = `${from.toFixed(2)}-${l.end.toFixed(2)}`
      const was = held.get(key)
      held.set(key, {
        start: from,
        end: l.end,
        top: Math.max(0, Math.min(was?.top ?? Infinity, a)),
        bottom: Math.min(frame.height, Math.max(was?.bottom ?? -Infinity, b))
      })
    }
  }
  walk(layers, (v) => v, -Infinity, 0)
  return [...held.values()].sort((a, b) => a.start - b.start)
}

/** All the rows hand-built layers hold at one time or another: top and bottom. */
export function rowsOf(layers: Layer[], frame: Frame): { top: number; bottom: number } | null {
  const held = heldRows(layers, frame)
  return held.length ? { top: Math.min(...held.map((h) => h.top)), bottom: Math.max(...held.map((h) => h.bottom)) } : null
}

const built = (ctx: BuildContext): Layer[] =>
  ctx.item.layers.map((l) => resolveLayer(l, ctx, ctx.span.start, ctx.span.end)).filter((l): l is Layer => l !== null)

register({
  kind: 'layers',
  title: 'Custom graphic',
  about: 'Layers built by hand, for anything no other graphic does.',
  styles: [''],
  places: ['', 'left', 'right', 'foot', 'full', 'over'],
  length: 3,
  lead: 0,
  // Drawn for one side of the frame, as a designed one may be (main/plan-design), or on a ground of its own.
  room: (call) => (call.place === 'left' || call.place === 'right' ? call.place : null),
  coversFor: (call) => (call.place === 'full' ? 'card' : undefined),
  fields: [],
  example: { call: { from: 'w1', layers: [] }, says: 'hand-built layers' },
  check: (call) => (call.layers.length === 0 ? 'A custom graphic needs at least one layer.' : null),
  build: (ctx) => built(ctx),
  // What it holds of the frame's height, part by part as each comes in, so the captions step out of its way rather
  // than under it (the planner's two phone screens sat on "screenshots just come out as blank" in the Netflix
  // Short, 2 December 2026), and stay where they are until a part needs their place.
  bands: (ctx) => heldRows(built(ctx), ctx.frame),
  name: (call) => `a custom graphic of ${call.layers.length === 1 ? 'one layer' : `${call.layers.length} layers`}`
})
