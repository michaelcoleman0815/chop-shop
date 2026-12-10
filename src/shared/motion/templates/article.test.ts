import { describe, expect, it } from 'vitest'
import type { PageText } from '../../edit/schema'
import { DEFAULT_THEME, frameFor } from '..'
import { MotionItemSchema } from '../schema'
import type { Layer } from '../types'
import { MARKER_YELLOW, markedLines, markedWords, textColumn } from './article'
import { template } from './registry'
import './index'

/** A page of two paragraphs, as the Vision helper reads one: each line and each word with its box. */
function pageOf(lines: string[]): PageText {
  return {
    lines: lines.map((text, i) => {
      let x = 0.06
      const words = text.split(' ').map((w) => {
        const box: [number, number, number, number] = [x, 0.1 + i * 0.05, w.length * 0.012, 0.03]
        x += w.length * 0.012 + 0.008
        return { text: w, box }
      })
      return { text, box: [0.06, 0.1 + i * 0.05, x - 0.068, 0.03], words }
    })
  }
}

const PAGE = pageOf([
  'Epic Games comments on planned Linux distribution support',
  'Speaking to Jake Jones, Communications Director at Epic Games, they said:',
  '"Hey Liam! The new Epic Games Launcher is still in Preview and we plan to support as many Linux',
  'distributions as possible, including Fedora, SteamOS, Cachy, Omarchy, and more. We are testing',
  'packaging formats and will restore Applmage this month."'
])

describe('the words an article marks', () => {
  it('finds the quote on the page across its lines, from mid-line, through a misread letter', () => {
    const words = markedWords(PAGE, 'The new Epic Games Launcher is still in Preview and we plan to support as many Linux distributions as possible')
    expect(words?.[0].text).toBe('The')
    expect(words?.[0].line).toBe(2)
    expect(words?.[words.length - 1].text).toBe('possible,')
    // "AppImage" read as "Applmage" still matches.
    expect(markedWords(PAGE, 'restore AppImage this month')?.map((w) => w.text)).toEqual(['restore', 'Applmage', 'this', 'month."'])
    // Words not on the page mark nothing.
    expect(markedWords(PAGE, 'Valve has added CD-ROM drive support')).toBeNull()
  })

  it('draws one box per line, from the first marked word to the last', () => {
    const words = markedWords(PAGE, 'Linux distributions as possible')
    if (!words) throw new Error('not found')
    const lines = markedLines(words)
    expect(lines).toHaveLength(2)
    // The first runs from "Linux" to the end of its line; the second from the line's start.
    const linux = PAGE.lines[2].words.find((w) => w.text === 'Linux')
    expect(lines[0][0]).toBeCloseTo(linux?.box[0] ?? -1, 6)
    expect(lines[1][0]).toBeCloseTo(PAGE.lines[3].words[0].box[0], 6)
  })
})

describe('the page’s text column', () => {
  it('is where the running text keeps to, a headline’s short line aside', () => {
    const narrow: PageText = {
      lines: [
        { text: 'Short head', box: [0.1, 0.05, 0.8, 0.05], words: [] },
        ...Array.from({ length: 6 }, (_, i) => ({
          text: 'four words on line',
          box: [0.3, 0.2 + i * 0.04, 0.4, 0.02] as [number, number, number, number],
          words: ['four', 'words', 'on', 'line'].map((w) => ({ text: w, box: [0.3, 0.2 + i * 0.04, 0.1, 0.02] as [number, number, number, number] }))
        }))
      ]
    }
    const column = textColumn(narrow)
    expect(column?.[0]).toBeCloseTo(0.3, 6)
    expect(column?.[1]).toBeCloseTo(0.4, 6)
    expect(textColumn({ lines: narrow.lines.slice(0, 2) })).toBeNull()
  })
})

describe('the article graphic', () => {
  const frame = frameFor({ width: 1920, height: 1080 })
  const build = (style: string, at: number | null): Layer[] => {
    const item = MotionItemSchema.parse({
      id: 'm1',
      kind: 'article',
      from: 'start',
      to: '5s',
      text: ['a1'],
      style,
      items: [{ value: 'The new Epic Games Launcher is still in Preview', at: at === null ? '' : 'w9' }]
    })
    const tpl = template('article')
    if (!tpl) throw new Error('no article')
    return tpl.build({
      item,
      frame,
      theme: DEFAULT_THEME,
      span: { start: 10, end: 15, at: 10 },
      tl: null as never,
      time: (ref) => (ref === 'w9' && at !== null ? at : null),
      faces: [],
      picture: () => ({ width: 1920, height: 1080 }),
      pageText: () => PAGE
    })
  }
  const page = (layers: Layer[]): Extract<Layer, { kind: 'group' }> => {
    const g = layers.find((l) => l.kind === 'group')
    if (!g || g.kind !== 'group') throw new Error('no page')
    return g
  }

  it('holds the page’s white for a frame, then slides the page up from below', () => {
    const g = page(build('slide', null))
    const opacity = g.transform?.opacity as { keys: { t: number; v: number }[] }
    expect(opacity.keys[0]).toMatchObject({ t: 0, v: 0 })
    expect(opacity.keys[1].t).toBeCloseTo(1 / 60, 6)
    const y = g.transform?.y as { keys: { t: number; v: number }[] }
    expect(y.keys[0].v).toBeGreaterThan(y.keys[y.keys.length - 1].v + 1080 * 0.4)
    expect(g.motionBlur).toBeDefined()
    // Cut: in place, no streak.
    expect(typeof page(build('cut', null)).transform?.y).toBe('number')
  })

  it('sweeps the marker from the word where the speaker starts reading, in the owner’s yellow, multiplied into the page', () => {
    const marks = page(build('cut', 11.5)).children.filter((l) => l.kind === 'shape' && l.fill === MARKER_YELLOW)
    expect(marks.length).toBeGreaterThan(0)
    const first = marks[0]
    if (first.kind !== 'shape') throw new Error('not a shape')
    expect(first.blend).toBe('multiply')
    const sx = first.transform?.scaleX as { keys: { t: number; v: number }[] }
    // Read from w9 at 11.5 s, 1.5 s into the graphic: nothing drawn till then, all of it after.
    expect(sx.keys[1]).toMatchObject({ t: 1.5, v: 0 })
    expect(sx.keys[2].v).toBe(1)
  })

  it('darkens all but the marked lines, in a straight ramp from 0.3 s', () => {
    // The page, the marker's lines, then the four pieces of shade: above, its soft edge, the soft edge below, below.
    const shades = page(build('cut', null)).children.filter((l) => l.kind === 'shape' && l.fill !== MARKER_YELLOW)
    expect(shades).toHaveLength(4)
    const op = shades[0].transform?.opacity as { keys: { t: number; v: number }[] }
    expect(op.keys.map((k) => k.v)).toEqual([0, 0, 1])
    expect(op.keys[1].t).toBeCloseTo(0.3, 6)
    expect(op.keys[2].t).toBeCloseTo(1.4, 6)
  })
})

describe('an article on a Short', () => {
  const SHORT = frameFor({ width: 1080, height: 1920 })
  const build = (text: string, picture: { width: number; height: number }, pageText: PageText | null, box: number[] = []): Layer[] => {
    const item = MotionItemSchema.parse({
      id: 'm1',
      kind: 'article',
      from: 'start',
      to: '5s',
      text: ['a1'],
      box,
      items: text ? [{ value: text, at: 'w9' }] : []
    })
    return template('article')!.build({
      item,
      frame: SHORT,
      theme: DEFAULT_THEME,
      span: { start: 10, end: 15, at: 10 },
      tl: null as never,
      time: (ref) => (ref === 'w9' ? 11 : null),
      faces: [],
      picture: () => picture,
      pageText: () => pageText
    })
  }
  const images = (layers: Layer[]): Extract<Layer, { kind: 'image' }>[] =>
    layers.flatMap((l) => (l.kind === 'image' ? [l] : l.kind === 'group' ? images(l.children) : []))

  it('cuts a wide line into pieces at the gaps between words, no piece wider than it may be', async () => {
    const { passageWords, piecesOf } = await import('./article')
    const words = passageWords(PAGE, ['The new Epic Games Launcher is still in Preview and we plan to support as many Linux distributions as possible'], null)
    const pieces = piecesOf(words, 0.3)
    expect(pieces.flat().map((w) => w.text)).toEqual(words.map((w) => w.text))
    for (const pc of pieces) {
      expect(new Set(pc.map((w) => w.line)).size).toBe(1)
      const last = pc[pc.length - 1]
      if (pc.length > 1) expect(last.box[0] + last.box[2] - pc[0].box[0]).toBeLessThanOrEqual(0.3)
    }
    // A box asked for takes the words in it.
    const boxed = passageWords(PAGE, [], [0, 0.24, 1, 0.04])
    expect(boxed.length).toBeGreaterThan(5)
    expect(new Set(boxed.map((w) => w.line))).toEqual(new Set([3]))
  })

  it('stacks the passage read off a page in pieces of the page itself, big enough to read, each swept in turn', () => {
    const layers = build('The new Epic Games Launcher is still in Preview and we plan to support as many Linux distributions as possible', { width: 2880, height: 2322 }, PAGE)
    const pieces = images(layers)
    expect(pieces.length).toBeGreaterThan(1)
    for (const pc of pieces) {
      expect(pc.crop).toBeDefined()
      expect(pc.w).toBeLessThanOrEqual(1080 * 0.86 + 1080 * 0.02)
      // About 50 px tall on a 1920 frame, with a little room above and below the words.
      expect(pc.h).toBeGreaterThan(1920 * 0.026)
    }
    const markers = (layers[1] as Extract<Layer, { kind: 'group' }>).children.filter((c) => c.kind === 'shape')
    const starts = markers.map((m) => ((m.transform?.scaleX as { keys: { t: number }[] }).keys[1].t))
    expect(starts[0]).toBeCloseTo(1)
    for (let i = 1; i < starts.length; i++) expect(starts[i]).toBeGreaterThan(starts[i - 1])
  })

  it('crops no piece into the lines above or below it, however tight the page is set', () => {
    // Lines 0.034 apart and 0.03 tall: 0.004 between them, so a piece may take 0.002 either side.
    const tight: PageText = { lines: PAGE.lines.map((l, i) => ({ ...l, box: [l.box[0], 0.1 + i * 0.034, l.box[2], 0.03], words: l.words.map((w) => ({ ...w, box: [w.box[0], 0.1 + i * 0.034, w.box[2], 0.03] as [number, number, number, number] })) })) }
    const layers = build('The new Epic Games Launcher is still in Preview and we plan to support as many Linux distributions as possible', { width: 2880, height: 2322 }, tight)
    const pieces = images(layers)
    expect(pieces.length).toBeGreaterThan(1)
    // A piece's crop, as the shares of the page it keeps (numbers here: nothing in it moves).
    const cropOf = (pc: (typeof pieces)[number]) => pc.crop as { left: number; top: number; right: number; bottom: number }
    for (const pc of pieces) {
      const top = cropOf(pc).top
      const bottom = 1 - cropOf(pc).bottom
      const x0 = cropOf(pc).left
      const x1 = 1 - cropOf(pc).right
      // Every word over or under it, in the columns it takes, stays a clear half gap away.
      for (const o of tight.lines.flatMap((l) => l.words)) {
        if (o.box[0] + o.box[2] <= x0 || o.box[0] >= x1) continue
        if (o.box[1] >= bottom) expect(bottom).toBeLessThanOrEqual(o.box[1] - 0.002 + 1e-9)
        if (o.box[1] + o.box[3] <= top) expect(top).toBeGreaterThanOrEqual(o.box[1] + o.box[3] + 0.002 - 1e-9)
        expect(o.box[1] >= bottom || o.box[1] + o.box[3] <= top || Math.abs(o.box[1] - (top + bottom) / 2 + 0.015) < 0.02).toBe(true)
      }
    }
    // The words still sit on even rows: each piece's words centred on its row line.
    const ys = pieces.map((pc) => {
      const top = cropOf(pc).top
      const bottom = 1 - cropOf(pc).bottom
      const mid = 0.1 + Math.round((top + 0.002 - 0.1) / 0.034) * 0.034 + 0.015
      return (pc.transform?.y as number) + (mid - (top + bottom) / 2) * (pc.h / (bottom - top))
    })
    for (let i = 2; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeCloseTo(ys[1] - ys[0], 3)
  })

  it('sets a picture that is not a page as a card across the width over a blurred copy of itself', () => {
    const layers = build('', { width: 1560, height: 720 }, null)
    const [blur, , card] = layers
    expect(blur).toMatchObject({ kind: 'image', effects: { blur: 1080 * 0.04 } })
    const inside = images([card])
    expect(inside[0].w).toBeCloseTo(1080 * 0.9)
    expect(inside[0].h).toBeCloseTo(1080 * 0.9 * (720 / 1560))
  })
})
