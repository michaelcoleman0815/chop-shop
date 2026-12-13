import { describe, expect, it } from 'vitest'
import { DEFAULT_THEME, frameFor } from '..'
import { MotionItemSchema } from '../schema'
import type { Key, Layer } from '../types'
import { CHARACTER, characterRows } from './character'
import { FOOTAGE_GREY } from './footage'
import { template } from './registry'
import './index'

const wide = frameFor({ width: 1920, height: 1080 })

/** Two headless bodies on 1920 by 1080 canvases, as the pack's, and a square profile picture. */
const PICTURES: Record<string, { width: number; height: number }> = {
  a3: { width: 1920, height: 1080 },
  a4: { width: 400, height: 400 },
  a5: { width: 1920, height: 1080 }
}

type Row = { value: string; label?: string; note?: string; at?: string }

function build(rows: Row[], said: Record<string, number> = {}, cuts: number[] = [15]): Layer[] {
  const item = MotionItemSchema.parse({ id: 'm1', kind: 'character', from: 'start', to: '5s', items: rows })
  return template('character')!.build({
    item,
    frame: wide,
    theme: DEFAULT_THEME,
    span: { start: 10, end: 15, at: 10 },
    tl: { cuts } as never,
    time: (ref) => said[ref] ?? null,
    faces: [],
    cutAt: (t) => cuts.some((c) => Math.abs(c - t) < 0.02),
    picture: (id) => PICTURES[id] ?? null
  })
}

const groups = (layers: Layer[]): Extract<Layer, { kind: 'group' }>[] =>
  layers.filter((l): l is Extract<Layer, { kind: 'group' }> => l.kind === 'group')
const keysOf = (v: unknown): Key<number>[] => (v as { keys: Key<number>[] }).keys

const TWO: Row[] = [
  { value: 'a3', label: 'a4', note: '0.489 0.318 0.331', at: 'w1' },
  { value: 'a5', note: '0.483 0.372 0.331', at: 'w2' }
]

describe('characters, as Finzar animates them', () => {
  it('reads each row as a body, a face, where the face goes and when', () => {
    const rows = characterRows({ items: MotionItemSchema.parse({ id: 'm', kind: 'character', from: 'start', items: TWO }).items })
    expect(rows).toEqual([
      { body: 'a3', head: 'a4', place: { x: 0.489, y: 0.318, d: 0.331 }, at: 'w1' },
      // The face of the row before when it names none.
      { body: 'a5', head: 'a4', place: { x: 0.483, y: 0.372, d: 0.331 }, at: 'w2' }
    ])
    expect(template('character')!.check({ items: [{ label: '', value: 'a3', note: '', mark: '', at: '' }] } as never)).toMatch(/face/)
    expect(template('character')!.pictures!({ items: rows.map((r) => ({ label: r.head, value: r.body, note: '', mark: '', at: '' })) } as never)).toEqual(['a3', 'a4', 'a5'])
  })

  it('stands them on the owner’s grey, the head a disc of the profile picture on the body’s neck', () => {
    const layers = build(TWO, { w1: 10, w2: 12 })
    expect(layers[0]).toMatchObject({ kind: 'shape', start: 10, end: 15, fill: FOOTAGE_GREY })
    const [a] = groups(layers)
    const [body, head] = a.children
    expect(head).toMatchObject({ kind: 'image', asset: 'a4', tile: 'round', w: 1080 * CHARACTER.head, h: 1080 * CHARACTER.head })
    // The body is scaled so its head's place is the disc's size, and set so that place is on the group's origin.
    const scale = (1080 * CHARACTER.head) / (0.331 * 1080)
    expect(body).toMatchObject({ kind: 'image', asset: 'a3', fit: 'fill' })
    expect((body as { w: number }).w).toBeCloseTo(1920 * scale)
    expect((body as { transform: { x: number } }).transform.x).toBeCloseTo((0.5 - 0.489) * 1920 * scale)
    // The pack's drop shadow, down and to the right.
    expect(body.effects?.shadow).toMatchObject({ color: 'rgba(0, 0, 0, 0.69)', blur: 25 })
    expect(body.effects!.shadow!.x).toBeCloseTo(14.14, 1)
    expect(body.effects!.shadow!.y).toBeCloseTo(14.14, 1)
  })

  it('brings the first up from under the frame past its rest and back, after the grey alone', () => {
    const [a] = groups(build(TWO, { w1: 10, w2: 12 }))
    expect(a.start).toBeCloseTo(10 + CHARACTER.blank)
    const ys = keysOf(a.transform!.y)
    const rest = 1080 * CHARACTER.headY
    expect(ys[0].v).toBeGreaterThan(rest + 1080 - (rest - (1080 * CHARACTER.head) / 2) - 1)
    expect(ys[1]).toMatchObject({ t: CHARACTER.rise })
    expect(ys[1].v).toBeCloseTo(rest - 1080 * CHARACTER.over)
    expect(ys[2]).toMatchObject({ t: CHARACTER.rise + CHARACTER.settle, v: rest })
  })

  it('hands over by the side: the one up goes off the left as the next comes in from the right', () => {
    const [a, b] = groups(build(TWO, { w1: 10, w2: 12 }))
    const inAt = 12 - CHARACTER.lead
    expect(b.start).toBeCloseTo(inAt)
    const bx = keysOf(b.transform!.x)
    expect(bx[0].v).toBeGreaterThan(1920)
    expect(bx[1].v).toBeCloseTo(960 - 1080 * CHARACTER.over)
    expect(bx[2].v).toBe(960)
    const ax = keysOf(a.transform!.x)
    // Still where it rose to until then.
    expect(ax[0]).toMatchObject({ t: 0, v: 960 })
    expect(a.start + ax[1].t).toBeCloseTo(inAt - CHARACTER.handover)
    expect(ax[2].v).toBeLessThan(0)
    expect(a.end).toBeCloseTo(inAt - CHARACTER.handover + CHARACTER.out)
  })

  it('takes the last down just before the cut, which takes it on its way', () => {
    const [, b] = groups(build(TWO, { w1: 10, w2: 12 }))
    expect(b.end).toBe(15)
    const ys = keysOf(b.transform!.y)
    expect(b.start + ys[ys.length - 2].t).toBeCloseTo(15 - CHARACTER.lastOut)
  })

  it('punches in on a row that repeats the body, about the head, past its new size and back', () => {
    const rows: Row[] = [...TWO, { value: 'a5', note: '0.483 0.372 0.331', at: 'w3' }]
    const layers = build(rows, { w1: 10, w2: 12, w3: 13.5 })
    // Still two characters: the third row is the second punching in.
    expect(groups(layers)).toHaveLength(2)
    const [, b] = groups(layers)
    const z = CHARACTER.zoom
    const scale = keysOf(b.transform!.scale)
    expect(b.start + scale[0].t).toBeCloseTo(13.5 - z.lead)
    expect(scale.map((k) => k.v)).toEqual([1, z.over, z.to])
    expect(scale[2].t - scale[0].t).toBeCloseTo(z.in + z.settle)
  })
})
