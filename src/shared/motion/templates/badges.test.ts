import { createCanvas } from '@napi-rs/canvas'
import * as SIMPLE_ICONS from 'simple-icons'
import INDEX from 'simple-icons/icons.json'
import { describe, expect, it } from 'vitest'
import { createDoc, currentCut, resolveCut, wordsFromTranscript } from '../../edit'
import { DEFAULT_THEME, frameFor, logoLookup, marksFrom, planMotionCommand, renderFrame, type LogoEntry } from '..'
import { MotionItemSchema } from '../schema'
import type { Key, Layer } from '../types'
import { BADGE, badgeSteps, climbColours, turnAt } from './badges'
import { template, type BuildContext } from './registry'
import './index'

type Group = Extract<Layer, { kind: 'group' }>
type Text = Extract<Layer, { kind: 'text' }>

const SHORT = frameFor({ width: 1080, height: 1920 })
const WIDE = frameFor({ width: 1920, height: 1080 })

/** A badge up from 1 s to 20 s, each step said where its anchor (p0, p1, …) says. */
function build(style: string, rows: [string, number, string?][], more: Partial<BuildContext> & { text?: string[] } = {}): Layer[] {
  const item = MotionItemSchema.parse({
    id: 'm1',
    kind: 'badge',
    from: 'start',
    to: '19s',
    style,
    text: more.text ?? [],
    items: rows.map(([label, , value = ''], i) => ({ label, value, at: `p${i}` }))
  })
  const tpl = template('badge')
  if (!tpl) throw new Error('no badge')
  return tpl.build({
    item,
    frame: SHORT,
    theme: DEFAULT_THEME,
    span: { start: 1, end: 20, at: 1 },
    tl: { words: [], duration: 25 } as never,
    time: (ref) => rows[Number(ref.slice(1))]?.[1] ?? null,
    faces: [],
    picture: () => null,
    ...more
  })
}

const keysOf = (a: unknown): Key<number>[] => (a as { keys: Key<number>[] }).keys
/** Where keys straight between them have got to at t. */
function at(keys: Key<number>[], t: number): number {
  if (t <= keys[0].t) return keys[0].v
  for (let i = 1; i < keys.length; i++)
    if (t <= keys[i].t) return keys[i - 1].v + ((keys[i].v - keys[i - 1].v) * (t - keys[i - 1].t)) / (keys[i].t - keys[i - 1].t || 1)
  return keys[keys.length - 1].v
}

describe('what a badge steps through', () => {
  it('reads its rows as written, with their figures, and its colour climbs with the price', () => {
    const steps = badgeSteps({ items: [{ label: '$2', value: '', at: 'w1' }, { label: '$20,000', value: '', at: 'w9' }, { label: 'ChatGPT', value: 'si:openai', at: '' }], values: [] })
    expect(steps.map((s) => s.n)).toEqual([2, 20000, null])
    // Twelve prices take the creator's twelve colours, blue to teal; three spread over them, cheapest blue.
    const twelve = badgeSteps({ items: [], values: [2, 10, 30, 50, 120, 200, 350, 500, 720, 1000, 2000, 20000] })
    expect(climbColours(twelve)).toEqual(BADGE.climb)
    const three = badgeSteps({ items: [], values: [500, 2, 30] })
    expect(climbColours(three)).toEqual([BADGE.climb[11], BADGE.climb[0], BADGE.climb[6]])
  })
})

describe('the price tag', () => {
  const [tag] = build('tag', [['$2', 1.1], ['$10', 5.015], ['$30', 9]]) as Group[]
  const faces = tag.children as Group[]

  it('sits at the top of a Short, the size of Mrwhosetheboss’s, and pops in past its size and back', () => {
    expect(tag.transform?.x).toBe(540)
    expect((tag.transform?.y as number) / 1920).toBeCloseTo(BADGE.tag.middle, 4)
    const plate = faces[0].children[0]
    if (plate.kind !== 'shape' || plate.shape.type !== 'rect') throw new Error('no plate')
    expect(plate.shape.w / 1080).toBeCloseTo(0.388, 3)
    expect(plate.shape.h / 1920).toBeCloseTo(0.099, 3)
    expect(keysOf(tag.transform?.scale).slice(0, 3).map((k) => k.v)).toEqual([0.67, 1.07, 1])
    expect(tag.motionBlur).toBeDefined()
  })

  it('turns over like a three-sided drum on each price: the new face over the top as the old tips away below', () => {
    // The turn starts a hair before "$10" is said, at 5.015 s, and takes ten 30ths.
    const t = 5 - 1
    const old = faces[0]
    const next = faces[1]
    expect(next.start).toBeCloseTo(5, 6)
    expect(old.end).toBeCloseTo(5 + 1 / 3, 6)
    const oldY = keysOf(old.transform?.y)
    const oldS = keysOf(old.transform?.scaleY)
    const newY = keysOf(next.transform?.y)
    const newS = keysOf(next.transform?.scaleY)
    // Half way through the turn: the old face below and flattened, the new one above and opening, a third of a turn apart.
    const mid = turnAt(0.5) * 120
    expect(at(oldS, t + 1 / 6)).toBeCloseTo(Math.cos((mid * Math.PI) / 180), 2)
    expect(at(oldY, t + 1 / 6)).toBeGreaterThan(0)
    expect(at(newS, 1 / 6)).toBeCloseTo(Math.cos(((mid - 120) * Math.PI) / 180), 2)
    expect(at(newY, 1 / 6)).toBeLessThan(0)
    // Done: the new face square on, the old gone.
    expect(at(newS, 1 / 3)).toBeCloseTo(1, 6)
    expect(at(newY, 1 / 3)).toBeCloseTo(0, 6)
    expect(at(oldS, t + 1 / 3)).toBeCloseTo(0, 6)
  })

  it('wears each price’s colour, climbing as the price climbs', () => {
    const fill = (g: Group): string => {
      const plate = g.children[0]
      if (plate.kind !== 'shape' || !plate.fill || typeof plate.fill !== 'object' || !('gradient' in plate.fill)) throw new Error('no gloss')
      return plate.fill.stops[2][1]
    }
    expect(faces.map(fill)).toEqual([BADGE.climb[0], BADGE.climb[6], BADGE.climb[11]])
  })
})

describe('the running total', () => {
  const [g] = build('total', [['$889', 2.03], ['$300', 10.63]], { text: ['Total Cost:'] }) as Group[]
  const [label, figure, ...pluses] = g.children as [Text, Text, ...Group[]]

  it('labels a green figure at the top of a Short, as Linus’s', () => {
    expect(label).toMatchObject({ kind: 'text', text: 'Total Cost:', fill: '#FFFFFF' })
    expect(((label as Text).transform?.y as number) / 1920).toBeCloseTo(BADGE.total.labelY, 2)
    expect(figure.fill).toBe(BADGE.total.green)
    expect((figure.transform?.y as number) / 1920).toBeCloseTo(BADGE.total.figuresY, 2)
  })

  it('counts each part up from the word that names it, straight, landing 1.28 s later', () => {
    expect(figure.count).toMatchObject({ from: 0, to: 1189, prefix: '$' })
    const p = keysOf(figure.count?.progress)
    // Named at 2.03, counting from 1.95 (a hair early), on $889 at 3.23, on $1,189 at 11.83.
    expect(at(p, 0.94) * 1189).toBeCloseTo(0, 0)
    expect(at(p, 0.95 + 0.64) * 1189).toBeCloseTo(444.5, 0)
    expect(at(p, 2.23) * 1189).toBeCloseTo(889, 0)
    expect(at(p, 9) * 1189).toBeCloseTo(889, 0)
    expect(at(p, 10.83) * 1189).toBeCloseTo(1189, 0)
  })

  it('pops a tilted “+$X” under its end as each count lands, past its size and back, and shrinks it away', () => {
    expect(pluses).toHaveLength(2)
    const first = pluses[0]
    expect(first.start).toBeCloseTo(3.23, 6)
    expect(first.transform?.rotation).toBe(-15)
    expect((first.children[0] as Text).text).toBe('+$889')
    const s = keysOf(first.transform?.scale)
    expect(s.slice(0, 3).map((k) => [k.t * 60, k.v])).toEqual([[0, 0.26], [4, 1.16], [8, 1]])
    expect(s[s.length - 1].v).toBeLessThan(0.3)
    // It sits to the right of the figure's middle and below it.
    expect(first.transform?.x as number).toBeGreaterThan(540)
    expect(first.transform?.y as number).toBeGreaterThan(figure.transform?.y as number)
  })
})

describe('the logo disc', () => {
  const discs = build('disc', [['ChatGPT', 1.05, 'si:openai'], ['Gemini', 6, 'si:googlegemini'], ['Siri', 13.66, 'si:apple']]) as Group[]

  it('sits where Mrwhosetheboss’s does on a Short, white, its logo kept dark on it', () => {
    expect(discs).toHaveLength(3)
    expect(discs[0].transform).toMatchObject({ x: 540, y: 1920 * BADGE.disc.middle })
    const [plate, logo] = discs[0].children
    if (plate.kind !== 'shape' || plate.shape.type !== 'ellipse') throw new Error('no disc')
    expect(plate.shape.w / 1080).toBeCloseTo(0.282, 3)
    expect(plate.fill).toBe('#FFFFFF')
    expect(logo).toMatchObject({ kind: 'image', logo: 'openai', ground: 'light' })
  })

  it('fades the first in over four frames and flips each after it face on, the old one gone at once', () => {
    expect(keysOf(discs[0].transform?.opacity).map((k) => [Math.round(k.t * 30), k.v])).toEqual([[0, 0], [4, 1]])
    const flip = keysOf(discs[2].transform?.scaleY).map((k) => k.v)
    expect(flip).toEqual(BADGE.flip)
    // The old face ends as the new one starts, both half a blur's shutter before the flip.
    expect(discs[1].end).toBeCloseTo(discs[2].start, 6)
    expect(discs[2].start).toBeLessThan(13.66 - 0.03)
  })

  it('draws a dark brand’s mark dark on it, which over a picture is drawn white', () => {
    const logos = logoLookup(INDEX as unknown as LogoEntry[], marksFrom(SIMPLE_ICONS as unknown as Record<string, unknown>))
    const size = { width: 200, height: 200 }
    const ink = (ground?: 'light'): number => {
      const c = createCanvas(200, 200)
      const ctx = c.getContext('2d')
      renderFrame(ctx as never, 0, [{ kind: 'image', start: 0, end: 1, logo: 'apple', ground, w: 160, h: 160, transform: { x: 100, y: 100 } }], size, size, { logos } as never)
      const d = ctx.getImageData(0, 0, 200, 200).data
      let dark = 0
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && d[i] < 60) dark++
      return dark
    }
    expect(ink('light')).toBeGreaterThan(2000)
    expect(ink()).toBe(0)
  })
})

describe('the big number', () => {
  const [g] = build('number', [['$1,500,000,000,000', 2.1], ['$2,000,000,000,000', 3.3]], { frame: WIDE }) as Group[]

  it('sits over the chest of a wide frame, green, and opens out of a flat streak', () => {
    expect(((g.transform?.y as { keys: Key<number>[] }).keys[0].v / 1080)).toBeCloseTo(BADGE.number.middle, 2)
    expect(keysOf(g.transform?.scaleY)[0].v).toBeLessThan(0.1)
    expect(keysOf(g.transform?.scaleX).map((k) => k.v)).toEqual([0.66, 0.66, 1.077, 1])
    const first = g.children[0] as Text
    expect(first.fill).toBe(BADGE.number.green)
  })

  it('rolls each digit to the next in its own slot, leaving the $ and the commas still', () => {
    const rolls = g.children.filter((c): c is Group => c.kind === 'group')
    // Thirteen digits roll; the $ and four commas hold for the roll.
    expect(rolls).toHaveLength(13)
    expect(rolls.every((r) => r.mask && Math.abs(r.end - r.start - BADGE.number.roll) < 1e-9)).toBe(true)
    const [old, next] = rolls[0].children as Text[]
    expect([old.text, next.text]).toEqual(['1', '2'])
    expect(keysOf(next.transform?.y)[0].v).toBeLessThan(0)
    expect(keysOf(next.transform?.y)[1].v).toBe(0)
  })

  it('rolls the whole figure when the new one is a different shape', () => {
    const [h] = build('number', [['$900', 2.1], ['$1,200', 3.3]], { frame: WIDE }) as Group[]
    expect(h.children.filter((c) => c.kind === 'group')).toHaveLength(1)
  })
})

describe('the counter that swaps', () => {
  it('changes on one frame, a frame or two before each is said', () => {
    const years = build('swap', [['1995', 1.1], ['2006', 8.96]]) as Text[]
    expect(years.map((y) => y.text)).toEqual(['1995', '2006'])
    expect(years[1].start).toBeCloseTo(8.96 - BADGE.swap.lead, 6)
    expect(years[0].end).toBe(years[1].start)
    expect(years[0].transform?.y as number).toBeCloseTo(1920 * BADGE.swap.middle, 6)
  })
})

describe('checking a call', () => {
  const check = (call: Record<string, unknown>): string | null =>
    template('badge')?.check(MotionItemSchema.parse({ id: 'm', kind: 'badge', from: 'w1', ...call })) ?? null
  it('needs what it shows, and figures for a total or a big number', () => {
    expect(check({})).toMatch(/needs what it shows/)
    expect(check({ style: 'total', items: [{ label: 'CPU', at: 'w2' }] })).toMatch(/needs figures/)
    expect(check({ style: 'disc', items: [{ label: 'ChatGPT', value: 'si:openai', at: 'w2' }] })).toBeNull()
    expect(check({ style: 'wobble', items: [{ label: '$2' }] })).toMatch(/not one of them/)
  })
})

describe('/badge', () => {
  const said = 'It starts at $2 then this one is $10 and the last one costs $30 so ChatGPT and Gemini both lost'
  let t = 0.5
  const words = wordsFromTranscript(
    said.split(' ').map((text) => {
      const w = { text, startSec: t, endSec: t + 0.3 }
      t += 0.4
      return w
    }),
    's1'
  )
  const source = { id: 's1', path: '/take.mov', durationSec: t + 1, width: 1080, height: 1920, fps: 30 }
  const doc = createDoc({ id: 'd', title: 't', source, words })
  const ctx = { doc, resolved: resolveCut(currentCut(doc), doc.words, doc.sources), time: null, brandName: '' }

  it('puts each price on the word that says it, and stays from the first to past the last', () => {
    const made = planMotionCommand('badge', '$2, $10, $30', ctx)
    if ('problem' in made) throw new Error(made.problem)
    const ids = doc.words.map((w) => w.id)
    expect(made.op).toMatchObject({ kind: 'badge', style: '', from: ids[3], to: `${ids[14]}.end+2` })
    expect(made.op.items?.map((r) => [r.label, r.at])).toEqual([['$2', ids[3]], ['$10', ids[8]], ['$30', ids[14]]])
  })

  it('reads a style and names with their logos', () => {
    const made = planMotionCommand('badge', 'disc ChatGPT: si:openai, Gemini', ctx)
    if ('problem' in made) throw new Error(made.problem)
    expect(made.op.style).toBe('disc')
    expect(made.op.items?.map((r) => [r.label, r.value])).toEqual([['ChatGPT', 'si:openai'], ['Gemini', '']])
    expect(planMotionCommand('badge', '', ctx)).toMatchObject({ problem: expect.stringMatching(/Tell me what it shows/) })
  })
})
