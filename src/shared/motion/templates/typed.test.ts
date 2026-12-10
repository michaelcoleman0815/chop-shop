import { createCanvas } from '@napi-rs/canvas'
import { describe, expect, it } from 'vitest'
import { createDoc, currentCut, resolveCut, wordsFromTranscript } from '../../edit'
import type { ResolvedWord } from '../../edit/resolve'
import { DEFAULT_THEME, frameFor, planMotionCommand, renderFrame } from '..'
import { MotionItemSchema, type MotionCallInput } from '../schema'
import type { Key, Layer } from '../types'
import { template, type BuildContext } from './registry'
import { barRows, clauseStart, marksOf, specLines, tableRows, typeOn, TYPED } from './typed'
import './index'

type Group = Extract<Layer, { kind: 'group' }>
type Text = Extract<Layer, { kind: 'text' }>
type Shape = Extract<Layer, { kind: 'shape' }>

const WIDE = frameFor({ width: 1920, height: 1080 })
const W = WIDE.width
const H = WIDE.height

/** Jeff Su's opening words, as transcribed: "…if you use Claude Chat every day, are intimidated by Claude Code, and no Cowork exists…". */
const JEFF: [string, number, number][] = [
  ['You’re', 0.07, 0.24], ['in', 0.24, 0.3], ['the', 0.3, 0.43], ['right', 0.43, 0.62], ['place', 0.62, 0.85], ['if', 0.85, 0.88],
  ['you', 0.88, 0.93], ['use', 0.93, 1.0], ['Claude', 1.0, 1.37], ['chat', 1.37, 1.75], ['every', 1.75, 2.22], ['day,', 2.22, 2.56],
  ['are', 2.56, 2.64], ['intimidated', 2.64, 3.27], ['by', 3.27, 3.36], ['Claude', 3.36, 3.7], ['code,', 3.7, 4.56], ['and', 4.56, 4.82],
  ['no', 4.82, 4.99], ['co-work', 4.99, 5.58], ['exists,', 5.58, 6.27], ['but', 6.27, 6.53]
]
const said = (list: [string, number, number][]): ResolvedWord[] =>
  list.map(([text, a, b], i) => ({ id: `w${i}`, text, beat: 'b1', outStart: a, outEnd: b }))

function build(call: Omit<MotionCallInput, 'from'>, more: Partial<BuildContext> & { words?: [string, number, number][]; span?: BuildContext['span'] } = {}): Layer[] {
  const item = MotionItemSchema.parse({ id: 'm1', from: 'start', to: '8s', ...call })
  const tpl = template(item.kind)
  if (!tpl) throw new Error(`no ${item.kind}`)
  const problem = tpl.check(item)
  if (problem) throw new Error(problem)
  const words = said(more.words ?? [])
  return tpl.build({
    item,
    frame: WIDE,
    theme: DEFAULT_THEME,
    span: more.span ?? { start: 0, end: 8, at: 0 },
    tl: { words: new Map(words.map((w) => [w.id, w])), beats: new Map(), duration: 10 } as never,
    time: (ref) => words.find((w) => w.id === ref)?.outStart ?? null,
    faces: [],
    picture: () => null,
    ...more
  })
}

const keysOf = (a: unknown): Key<number>[] => (a as { keys: Key<number>[] }).keys
const texts = (layers: Layer[]): Text[] =>
  layers.flatMap((l): Text[] => (l.kind === 'text' ? [l] : l.kind === 'group' ? texts(l.children) : []))
const textOf = (layers: Layer[], s: string): Text => {
  const t = texts(layers).find((x) => x.text === s)
  if (!t) throw new Error(`no "${s}"`)
  return t
}
const xOf = (l: Layer): number => l.transform?.x as number
const yOf = (l: Layer): number => l.transform?.y as number
/** When a text starts to type. */
const typesAt = (t: Text): number => t.animators?.[0].delay ?? NaN

describe('typing on', () => {
  it('types plainly, with a dim newest letter, or along a glowing edge', () => {
    expect(typeOn(1, 0.01, 'plain', 1)).toHaveLength(1)
    const dim = typeOn(1, 0.05, 'dim', 1)
    expect(dim[1]).toMatchObject({ delay: 1 + 2 / 60, from: { opacity: 0.4 } })
    expect(typeOn(1, 0.05, 'dim', 1, undefined, 1)[1].delay).toBeCloseTo(1 + 1 / 60)
    // Dave2D's edge: half there and soft for a frame and a half, cyan for two, then its own colour.
    const glow = typeOn(1, 0.01, 'glow', 1)
    expect(glow[1]).toMatchObject({ duration: 1.5 / 60, from: { opacity: 0.5, blur: 5 } })
    expect(glow[2]).toMatchObject({ delay: 1 + 2 / 60, from: { color: TYPED.spec.glow } })
  })
})

describe('the spec card', () => {
  const call = {
    kind: 'list' as const,
    style: 'spec',
    text: ['MacBook Neo'],
    items: [{ label: '2408 x 1506', value: '60Hz' }, { label: '509 Nits' }, { label: 'sRGB', value: '98%' }, { label: 'P3', value: '76%' }]
  }
  const layers = build(call)

  it('joins each row into a line, or takes the lines after the heading', () => {
    expect(specLines(MotionItemSchema.parse({ id: 'm', from: 'start', ...call }))).toEqual(['2408 x 1506 - 60Hz', '509 Nits', 'sRGB - 98%', 'P3 - 76%'])
    expect(specLines(MotionItemSchema.parse({ id: 'm', from: 'start', kind: 'list', text: ['Phone', '6.3" OLED', '120Hz'] }))).toEqual(['6.3" OLED', '120Hz'])
  })

  it('sits where Dave2D’s does, its heading in teal and its lines dark', () => {
    const heading = textOf(layers, 'MacBook Neo')
    expect(xOf(heading)).toBeCloseTo(W * 0.671, 0)
    expect(yOf(heading)).toBeCloseTo(H * 0.307, 0)
    expect(heading.fill).toBe(TYPED.spec.heading)
    expect(heading.font.family).toBe('Roboto Condensed Bold')
    // Capitals 38 px on a 1080p frame.
    expect(heading.font.size * (1456 / 2048)).toBeCloseTo(38, 0)
    const lines = ['2408 x 1506 - 60Hz', '509 Nits', 'sRGB - 98%', 'P3 - 76%'].map((l) => textOf(layers, l))
    lines.forEach((l, i) => expect(yOf(l)).toBeCloseTo(H * (0.381 + 0.0497 * i), 0))
    expect(lines[0].fill).toBe(TYPED.spec.ink)
  })

  it('washes the room over in under half a second, then types one stream that slows as it goes', () => {
    const wash = build({ ...call, fx: ['cut'] })[0] as Shape
    expect(keysOf(wash.transform?.opacity).map((k) => k.t)).toEqual([0, 0.48])
    const heading = textOf(layers, 'MacBook Neo')
    expect(typesAt(heading)).toBeCloseTo(44.5 / 60)
    const starts = ['2408 x 1506 - 60Hz', '509 Nits', 'sRGB - 98%', 'P3 - 76%'].map((l) => typesAt(textOf(layers, l)))
    // Each line after the one before, as Dave2D's started 5, 15, 20 and 28 frames after the heading.
    expect(starts.map((t) => Math.round((t - typesAt(heading)) * 60))).toEqual([5, 15, 20, 28])
    // A glyph of the last line takes longer than one of the first.
    const each = (s: string): number => textOf(layers, s).animators?.[0].stagger ?? 0
    expect(each('P3 - 76%')).toBeGreaterThan(each('2408 x 1506 - 60Hz') * 1.5)
  })

  it('moves to the other side of a face, and washes dark when asked', () => {
    const left = build(call, { faces: [{ x: 0.6, y: 0.1, w: 0.15, h: 0.3 }] })
    expect(xOf(textOf(left, 'MacBook Neo'))).toBeLessThan(W / 2)
    const dark = build({ ...call, fx: ['dark'] })
    expect(textOf(dark, '509 Nits').fill).not.toBe(TYPED.spec.ink)
  })

  it('draws its newest letters cyan, and none once typed', () => {
    const canvas = createCanvas(W, H)
    const ctx = canvas.getContext('2d')
    const cyanAt = (t: number): number => {
      ctx.clearRect(0, 0, W, H)
      renderFrame(ctx as unknown as CanvasRenderingContext2D, t, layers, WIDE, WIDE, { images: new Map(), createCanvas: (w: number, h: number) => createCanvas(w, h) as never } as never)
      const px = ctx.getImageData(Math.round(W * 0.69), Math.round(H * 0.33), Math.round(W * 0.29), Math.round(H * 0.08)).data
      let n = 0
      for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 200 && px[i + 2] > 200 && px[i + 1] > 170 && px[i] < 120) n++
      return n
    }
    expect(cyanAt(typesAt(textOf(layers, '2408 x 1506 - 60Hz')) + 0.05)).toBeGreaterThan(0)
    expect(cyanAt(3)).toBe(0)
  })

  it('washes the whole room round the product where the Mac has cut it out, else the card’s side', () => {
    expect(template('list')?.cutouts?.(MotionItemSchema.parse({ id: 'm', from: 'start', ...call }))).toBe('objects')
    const make = (w: number, h: number): never => createCanvas(w, h) as never
    // The product: a box on the left of the frame.
    const product = createCanvas(W, H)
    const p = product.getContext('2d')
    p.fillStyle = '#ffffff'
    p.fillRect(W * 0.1, H * 0.2, W * 0.4, H * 0.6)
    const alphaAt = (mattes: boolean, x: number, y: number): number => {
      const canvas = createCanvas(W, H)
      const ctx = canvas.getContext('2d')
      const res = { images: new Map(), createCanvas: make, ...(mattes ? { mattes: (from: string) => (from === 'objects' ? product : null) } : {}) }
      renderFrame(ctx as unknown as CanvasRenderingContext2D, 2, layers, WIDE, WIDE, res as never)
      return ctx.getImageData(Math.round(W * x), Math.round(H * y), 1, 1).data[3]
    }
    // Cut out: the room left of the product washed, the product not, the card's side washed.
    expect(alphaAt(true, 0.05, 0.5)).toBe(255)
    expect(alphaAt(true, 0.3, 0.5)).toBe(0)
    expect(alphaAt(true, 0.9, 0.9)).toBe(255)
    // Not cut out: only the card's side.
    expect(alphaAt(false, 0.05, 0.5)).toBe(0)
    expect(alphaAt(false, 0.3, 0.5)).toBe(0)
    expect(alphaAt(false, 0.9, 0.9)).toBe(255)
  })
})

describe('the table', () => {
  const rows = [
    { label: 'Price', value: '$500 (Edu Price) | *$760* (Apple Refurb)' },
    { label: 'Chip', value: 'A18 Pro | *M4*' },
    { label: 'Storage', value: '256 GB', note: '256 GB' },
    { label: 'Keyboard', value: 'No Lighting | Backlit', mark: 'right' }
  ]
  const call = { kind: 'list' as const, style: 'table', text: ['MacBook Neo', 'MacBook Air 13'], items: rows }

  it('reads each row’s values, the better green: starred words, or the side it is marked', () => {
    const t = tableRows(MotionItemSchema.parse({ id: 'm', from: 'start', ...call }))
    expect(t[0].cells[1].runs).toEqual([{ text: '$760', best: true }, { text: '(Apple Refurb)', best: false }])
    expect(t[1].cells[1].runs).toEqual([{ text: 'M4', best: true }])
    expect(t[2].cells.map((c) => c.text)).toEqual(['256 GB', '256 GB'])
    expect(t[3].cells[1].runs[0].best).toBe(true)
  })

  it('draws a rule under the heads and every row across together, then types the labels before the values', () => {
    const layers = build({ ...call, fx: ['cut'] })
    const rules = layers.filter((l): l is Shape => l.kind === 'shape' && l.fill === TYPED.table.rule)
    expect(rules).toHaveLength(rows.length + 1)
    expect(keysOf(rules[0].transform?.scaleX)).toMatchObject([{ t: 0.006, v: 0 }, { t: 0.496, v: 1 }])
    const [labels, values] = layers.filter((l): l is Group => l.kind === 'group')
    expect(keysOf(labels.transform?.opacity)[0].t).toBeCloseTo(0.017)
    expect(keysOf(values.transform?.opacity)[0].t).toBeCloseTo(0.088)
    expect(typesAt(textOf(layers, 'Price'))).toBeCloseTo(3.5 / 60)
    expect(typesAt(textOf(layers, 'MacBook Neo'))).toBeCloseTo(7.5 / 60)
    expect(typesAt(textOf(layers, 'A18 Pro'))).toBeCloseTo(10.5 / 60 + 0.82 / 60)
    // Part of a value green: its runs coloured; a whole value green: its fill.
    expect(textOf(layers, '$760 (Apple Refurb)').spans?.map((s) => s.color)).toEqual([TYPED.table.best, TYPED.table.ink])
    expect(textOf(layers, 'M4').fill).toBe(TYPED.table.best)
    // The labels set right at the first column’s edge, the values centred in theirs, 376 px apart.
    expect(textOf(layers, 'Price').align).toBe('right')
    expect(xOf(textOf(layers, 'A18 Pro')) + 376).toBeCloseTo(xOf(textOf(layers, 'M4')), 0)
  })
})

describe('the ticked list', () => {
  it('reads a verdict, or two', () => {
    expect(marksOf('pro')).toEqual(['tick'])
    expect(marksOf('no')).toEqual(['cross'])
    expect(marksOf('hi ask')).toEqual(['grow', 'ask'])
    expect(marksOf('maybe')).toEqual([])
  })

  it('finds where the clause naming a word starts: after a comma, after a pause, or 0.6 s before it', () => {
    const words = said(JEFF)
    expect(clauseStart(words, words[16])).toBe(2.56)
    expect(clauseStart(words, words[19])).toBe(4.56)
    expect(clauseStart(words, words[9])).toBeCloseTo(0.77)
    const paused = said([['so', 1, 1.2], ['then', 2, 2.2], ['Chat', 2.3, 2.6]])
    expect(clauseStart(paused, paused[2])).toBe(2)
  })

  const call = {
    kind: 'list' as const,
    style: 'ticks',
    icon: 'claude',
    items: [
      { label: 'Chat', mark: 'pro', at: 'w9' },
      { label: 'Cowork', mark: 'hi ask', at: 'w19' },
      { label: 'Code', mark: 'con', at: 'w16' }
    ]
  }
  const layers = build({ ...call, fx: ['cut'] }, { words: JEFF })
  const rowsOf = layers.filter((l): l is Group => l.kind === 'group' && l.children.some((c) => c.kind === 'text'))
  const chipOf = (g: Group): Shape => g.children[0] as Shape

  it('lays the list on warm paper over the left half, the things named grey', () => {
    const paper = layers[0] as Shape
    expect(paper.fill).toBe(TYPED.ticks.paper)
    expect(xOf(paper)).toBeCloseTo((W * 0.499) / 2, 0)
    expect(rowsOf.map((g) => Math.round(xOf(g)))).toEqual([Math.round(W * 0.499 * 0.508), Math.round(W * 0.499 * 0.508), Math.round(W * 0.499 * 0.508)])
    expect(rowsOf.map((g) => Math.round(yOf(g)))).toEqual([Math.round(H * 0.492 - 292), Math.round(H * 0.492), Math.round(H * 0.492 + 292)])
  })

  it('lifts each onto a chip as the clause naming it starts, in the order they are said, the one before dropping back', () => {
    const [chat, cowork, code] = rowsOf.map(chipOf)
    const liftOf = (s: Shape): number => keysOf(s.transform?.opacity)[1].t
    // Jeff Su's lifted at 0.667, 2.50 and 4.38.
    expect(liftOf(chat)).toBeCloseTo(0.67)
    expect(liftOf(code)).toBeCloseTo(2.46)
    expect(liftOf(cowork)).toBeCloseTo(4.46)
    expect(keysOf(chat.transform?.opacity).slice(-2).map((k) => k.t)).toEqual([2.46, 2.46 + TYPED.ticks.lift])
    expect(keysOf(code.transform?.opacity).slice(-2)[0].t).toBeCloseTo(4.46)
    // The last stays lifted.
    expect(keysOf(cowork.transform?.opacity).at(-1)?.v).toBe(1)
  })

  it('ticks just after its word, crosses on it, asks round it on one frame and grows a quarter', () => {
    const discs = layers.filter((l): l is Group => l.kind === 'group' && l.children[0]?.kind === 'shape' && (l.children[0] as Shape).shape.type === 'ellipse')
    const peak = (g: Group): number => keysOf(g.transform?.scale).find((k) => k.v === TYPED.ticks.pop.peak)?.t ?? NaN
    const tick = discs.find((g) => (g.children[0] as Shape).fill === TYPED.ticks.tick) as Group
    const cross = discs.find((g) => (g.children[0] as Shape).fill === TYPED.ticks.cross) as Group
    expect(peak(tick)).toBeCloseTo(1.835)
    expect(peak(cross)).toBeCloseTo(3.795)
    const asks = texts(layers).filter((t) => t.text === '?')
    expect(asks).toHaveLength(8)
    expect(new Set(asks.map((a) => keysOf(a.transform?.opacity)[1].t))).toEqual(new Set([5.58 + 0.45]))
    const grow = keysOf(rowsOf[1].transform?.scale)
    expect(grow[0].t).toBeCloseTo(5.27)
    expect(grow[1]).toMatchObject({ v: TYPED.ticks.grow.by })
    expect(grow[1].t).toBeCloseTo(5.838)
  })

  it('stops the paper short of a face, and needs two things named', () => {
    const narrow = build({ ...call, fx: ['cut'] }, { words: JEFF, faces: [{ x: 0.42, y: 0.1, w: 0.14, h: 0.3 }] })
    expect((narrow[0] as Shape).shape).toMatchObject({ w: W * 0.4 })
    expect(template('list')?.check(MotionItemSchema.parse({ id: 'm', from: 'start', kind: 'list', style: 'ticks', items: [{ label: 'Chat' }] }))).toMatch(/two/)
    expect(template('list')?.room?.(MotionItemSchema.parse({ id: 'm', from: 'start', ...call }))).toBe('left')
  })
})

describe('the bar chart', () => {
  const call = {
    kind: 'chart' as const,
    text: ['Geekbench', 'Single core', 'Multi core'],
    items: [
      { label: 'MacBook Neo', value: '3400 | 8600' },
      { label: 'MacBook Air M1', value: '2400 | 8400' },
      { label: 'MacBook Air M5', value: '4200 | 17800' }
    ]
  }
  const layers = build({ ...call, fx: ['cut'] })

  it('reads one or two figures a row', () => {
    expect(barRows(MotionItemSchema.parse({ id: 'm', from: 'start', ...call })).map((r) => r.values)).toEqual([[3400, 8600], [2400, 8400], [4200, 17800]])
    expect(barRows({ items: [], values: [3, 5] }).map((r) => r.values)).toEqual([[3], [5]])
  })

  it('types the title a letter every 0.0455 s, and the names, each with a dim edge', () => {
    const title = textOf(layers, 'Geekbench')
    expect(title.font.uppercase).toBe(true)
    expect(title.animators?.[0].stagger).toBe(0.0455)
    expect(title.animators?.[1].from.opacity).toBe(0.4)
    expect(typesAt(textOf(layers, 'MacBook Air M1')) - typesAt(textOf(layers, 'MacBook Neo'))).toBeCloseTo(5 / 60)
  })

  it('grows a row’s two bars together in 0.45 s, rows five frames apart, the biggest figure filling the track', () => {
    const bars = layers.filter((l): l is Shape => l.kind === 'shape' && !!l.mask)
    expect(bars).toHaveLength(6)
    const moves = bars.map((b) => keysOf(b.mask?.transform?.x))
    expect(moves[0][0].t).toBeCloseTo(0.557)
    expect(moves[0][1].t).toBeCloseTo(0.557 + 0.45)
    expect(moves[2][0].t - moves[0][0].t).toBeCloseTo(5 / 60)
    const B = TYPED.bars
    const barL = W * B.trackLeft + B.barInset
    const innerW = W * B.trackRight - B.barInset - barL
    // Multi core is drawn first, under single core; the M5's fills the track.
    expect(moves[4][1].v - moves[4][0].v).toBeCloseTo(innerW, 0)
    expect((moves[0][1].v - moves[0][0].v) / (moves[1][1].v - moves[1][0].v)).toBeGreaterThan(2)
  })

  it('counts its figures up as their digits type in, the second after the first', () => {
    const one = texts(layers).find((t) => t.count?.to === 3400) as Text
    const two = texts(layers).find((t) => t.count?.to === 8600) as Text
    const start = (t: Text): number => keysOf(t.count?.progress)[0].t
    expect(start(one)).toBeCloseTo(0.557 + 0.202)
    expect(start(two)).toBeCloseTo(0.557 + 0.253)
    expect(typesAt(two)).toBeCloseTo(0.557 + 0.362)
    expect(two.fill).toBe(TYPED.bars.twoInk)
  })

  it('needs figures', () => {
    expect(template('chart')?.check(MotionItemSchema.parse({ id: 'm', from: 'start', kind: 'chart', items: [{ label: 'Neo', value: 'fast' }] }))).toMatch(/figures/)
  })
})

describe('/specs, /ticks and /bars', () => {
  const words = wordsFromTranscript(
    JEFF.map(([text, a, b]) => ({ text, startSec: a, endSec: b })),
    's1'
  )
  const source = { id: 's1', path: '/take.mov', durationSec: 8, width: 1920, height: 1080, fps: 24 }
  const doc = createDoc({ id: 'd', title: 't', source, words })
  const ctx = { doc, resolved: resolveCut(currentCut(doc), doc.words, doc.sources), time: null, brandName: '' }
  const ids = doc.words.map((w) => w.id)

  it('reads a heading and its specs', () => {
    const made = planMotionCommand('specs', 'MacBook Neo: 2408 x 1506 - 60Hz, 509 Nits, sRGB - 98%', ctx)
    if ('problem' in made) throw new Error(made.problem)
    expect(made.op).toMatchObject({ kind: 'list', style: 'spec', text: ['MacBook Neo'] })
    expect(made.op.items?.map((r) => r.label)).toEqual(['2408 x 1506 - 60Hz', '509 Nits', 'sRGB - 98%'])
  })

  it('puts each thing on the word that names it, with its verdict', () => {
    const made = planMotionCommand('ticks', 'Chat yes, Cowork ask, Code no', ctx)
    if ('problem' in made) throw new Error(made.problem)
    expect(made.op.items?.map((r) => [r.label, r.mark, r.at])).toEqual([['Chat', 'yes', ids[9]], ['Cowork', 'ask', ids[19]], ['Code', 'no', ids[16]]])
    expect(made.op).toMatchObject({ style: 'ticks', from: `${ids[9]}-1`, to: `${ids[19]}.end+1.5` })
  })

  it('reads a title and rows of one or two figures', () => {
    const made = planMotionCommand('bars', 'Geekbench: MacBook Neo 3400 / 8600, MacBook Air M1 2400 / 8400', ctx)
    if ('problem' in made) throw new Error(made.problem)
    expect(made.op).toMatchObject({ kind: 'chart', text: ['Geekbench'] })
    expect(made.op.items?.map((r) => [r.label, r.value])).toEqual([['MacBook Neo', '3400 | 8600'], ['MacBook Air M1', '2400 | 8400']])
  })
})

describe('coming in and going, Cutalong’s own way (fx ["cut"] keeps the creators’ cuts)', () => {
  it('rises a board into place as it settles, and starts what is on it as it lands', () => {
    const [board] = build({ kind: 'chart', text: ['Geekbench'], items: [{ label: 'Neo', value: '3400' }] }) as Group[]
    expect(keysOf(board.transform?.y)).toMatchObject([{ t: 0, v: H / 2 + H * 0.05 }, { t: 0.34, v: H / 2 }])
    expect(keysOf(board.transform?.scale)[0].v).toBeCloseTo(1.035)
    // The ground is there from the start; the title starts as the board lands.
    expect(board.children[0].start).toBe(0)
    expect(textOf([board], 'Geekbench').start).toBeCloseTo(0.2)
    expect(template('chart')?.check(MotionItemSchema.parse({ id: 'm', from: 'start', kind: 'chart', items: [{ label: 'Neo', value: '3400' }] }))).toBeNull()
  })

  it('slides the paper in from its side, then raises each thing onto it in turn, and springs the question marks in', () => {
    const call = {
      kind: 'list' as const,
      style: 'ticks',
      items: [{ label: 'Chat', mark: 'pro', at: 'w9' }, { label: 'Cowork', mark: 'ask', at: 'w19' }, { label: 'Code', mark: 'con', at: 'w16' }]
    }
    const layers = build(call, { words: JEFF })
    const paper = layers[0] as Shape
    expect(keysOf(paper.transform?.x)).toMatchObject([{ t: 0, v: (W * 0.499) / 2 - W * 0.499 }, { t: 0.6, v: (W * 0.499) / 2 }])
    const rows = layers.filter((l): l is Group => l.kind === 'group')
    expect(rows.map((g) => keysOf(g.transform?.y)[0].t)).toEqual([0.42, 0.48, 0.54])
    // No chip lifts before its row has arrived.
    const chip = (rows[0].children[0] as Group).children[0] as Shape
    expect(keysOf(chip.transform?.opacity)[1].t).toBeGreaterThanOrEqual(0.42 + 3 * 0.06)
    const asks = texts(layers).filter((t) => t.text === '?')
    expect(new Set(asks.map((a) => keysOf(a.transform?.opacity)[1].t)).size).toBe(8)
    expect(keysOf(asks[0].transform?.scale)[0]).toMatchObject({ v: 0.2, ease: 'back-out' })
  })

  it('un-types a spec card’s lines backwards, then lets the room come back', () => {
    const layers = build({ kind: 'list', style: 'spec', text: ['Phone'], items: [{ label: '120Hz' }, { label: '5000 mAh' }] })
    const out = textOf(layers, '5000 mAh').animators?.find((a) => a.out)
    expect(out).toMatchObject({ by: 'char', order: 'backward', delay: 0.34, from: { opacity: 0 } })
    const wash = layers[0] as Shape
    expect(keysOf(wash.transform?.opacity).filter((k) => k.from === 'end').map((k) => [k.t, k.v])).toEqual([[0.34, 1], [0, 0]])
    // With the creator's own cut, it holds to the end.
    const cut = build({ kind: 'list', style: 'spec', text: ['Phone'], items: [{ label: '120Hz' }], fx: ['cut'] })
    expect(textOf(cut, '120Hz').animators?.some((a) => a.out)).toBe(false)
  })
})


describe('which figures count up', () => {
  it('counts a quantity, but never a name such as 4K, 1080p or 5G, a year or a single digit', async () => {
    const { counts, numberIn } = await import('./keyword')
    const of = (s: string): boolean => counts(numberIn(s)!)
    expect(['120Hz', '16GB', '$1,299', '683,594'].map(of)).toEqual([true, true, true, true])
    expect(['4K', '1080p', '5G', '2026', '3x'].map(of)).toEqual([false, false, false, false, false])
  })
})
