import { describe, expect, it } from 'vitest'
import { DEFAULT_THEME, frameFor } from '..'
import { MotionItemSchema } from '../schema'
import type { Layer } from '../types'
import { fontInfo } from '../fonts'
import { lineWidth } from './measure'
import { openerSpans } from './opener'
import { template } from './registry'
import { applyOps, createDoc, currentCut, resolveCut, type Source, type Word } from '../../edit'
import './index'

const tall = frameFor({ width: 1080, height: 1920 })

function build(text: string[], style = ''): Layer[] {
  const item = MotionItemSchema.parse({ id: 'm1', kind: 'opener', from: 'start', to: '2.5s', text, style })
  return template('opener')!.build({
    item,
    frame: tall,
    theme: DEFAULT_THEME,
    span: { start: 0, end: 2.5, at: 0 },
    tl: null as never,
    time: () => null,
    faces: [],
    picture: () => null
  })
}

const texts = (layers: Layer[]): Extract<Layer, { kind: 'text' }>[] =>
  layers.filter((l): l is Extract<Layer, { kind: 'text' }> => l.kind === 'text')

describe('a stacked opener’s title', () => {
  it('colours the key words set off with asterisks, in capitals', () => {
    const { text, spans } = openerSpans('4 *claude code*', '#F58A4B')
    expect(text).toBe('4 CLAUDE CODE')
    expect(spans).toEqual([{ text: '4 ' }, { text: 'CLAUDE CODE', color: '#F58A4B' }])
  })

  it('sets Varun Mayya’s block: each line 78% of the width, the last one’s foot just above the seam', () => {
    const [a, b] = texts(build(['ONE-CLICK', 'BUILD YOUR OWN APP']))
    for (const t of [a, b]) {
      const w = lineWidth(t.text, t.font.family, t.font.size)
      expect(w / 1080).toBeCloseTo(0.78, 2)
    }
    // A short line comes out big and a long one small, as theirs: 0.048 and 0.023 of the height.
    const cap = (t: typeof a): number => (t.font.size * fontInfo(t.font.family).cap) / 1920
    expect(cap(a)).toBeGreaterThan(cap(b) * 1.6)
    expect(cap(a)).toBeLessThanOrEqual(0.05 + 1e-9)
    expect((b.transform!.y as number) / 1920).toBeCloseTo(0.487, 3)
    expect((a.transform!.y as number) < (b.transform!.y as number)).toBe(true)
    // Letters on in a scattered order: the first line from the 2nd frame, all on by the 20th; the second as it ends.
    expect(a.animators?.[0]).toMatchObject({ by: 'char', order: 'random', duration: 0 })
    expect(a.animators![0].delay).toBeCloseTo(2 / 30, 6)
    expect(a.animators![0].delay! + a.animators![0].stagger! * ('ONE-CLICK'.length - 1)).toBeCloseTo(20 / 30, 6)
    expect(b.animators![0].delay).toBeCloseTo(20 / 30, 6)
  })

  it('sets Jeff Su’s plain capitals at their own width, 0.026 of the height, key words yellow, on together from the 9th frame', () => {
    const [a, b] = texts(build(['COMMON *AI TERMS*', 'EXPLAINED'], 'plain'))
    expect((a.font.size * fontInfo(a.font.family).cap) / 1920).toBeCloseTo(0.026, 4)
    expect(a.font.size).toBe(b.font.size)
    expect(((b.transform!.y as number) - (a.transform!.y as number)) / 1920).toBeCloseTo(0.044, 6)
    expect(a.spans?.find((s) => s.color)?.color).toBe('#FFC304')
    for (const t of [a, b]) expect(t.animators![0].delay).toBeCloseTo(9 / 30, 6)
  })
})

describe('the opener op', () => {
  const UPRIGHT: Source = { id: 's1', path: '/footage/netflix.mp4', durationSec: 30, width: 1080, height: 1920, fps: 60 }
  const words: Word[] = 'If you have ever tried to screenshot on Netflix you just get a black screen and that is on purpose'
    .split(' ')
    .map((text, i, all) => ({ id: `w${i + 1}`, source: 's1', text: i === all.length - 1 ? `${text}.` : text, startSec: 0.1 + i * 0.3, endSec: 0.1 + i * 0.3 + 0.24 }))
  const ctx = { words, sources: [UPRIGHT] }
  const picture = { path: '/footage/player.jpg', inSec: 0, muted: true }

  it('stacks about the first 2.5 s, the picture over the speaker, captions off, with the title over it', () => {
    const doc = createDoc({ id: 'd', title: 'Netflix', source: UPRIGHT, words })
    const r = applyOps(currentCut(doc), [{ op: 'opener', title: ['WHY *NETFLIX*', 'BLOCKS SCREENSHOTS'], picture }], ctx)
    expect(r.rejected).toEqual([])
    const [head, rest] = r.cut.beats
    expect(head.treatment).toMatchObject({ frame: 'split', broll: picture, captions: false })
    expect(rest.treatment.frame).toBe('speaker')
    const resolved = resolveCut(r.cut, words, [UPRIGHT])
    const cutAt = resolved.beats[1].outStart
    // Theirs go full frame 2.4 to 2.6 s in; on word boundaries a word either way.
    expect(cutAt).toBeGreaterThan(2.2)
    expect(cutAt).toBeLessThan(2.8)
    const title = r.cut.motion.find((m) => m.kind === 'opener')!
    expect(title).toMatchObject({ from: head.id, to: `${head.id}.end`, style: 'block', text: ['WHY *NETFLIX*', 'BLOCKS SCREENSHOTS'] })
  })

  it('opens on what is there: a first beat that is not the speaker’s own picture cannot be stacked', () => {
    const doc = createDoc({ id: 'd', title: 'Netflix', source: UPRIGHT, words })
    const cut = currentCut(doc)
    const away = applyOps(cut, [{ op: 'treat', beats: [cut.beats[0].id], set: { frame: 'broll', broll: picture } }], ctx).cut
    const r = applyOps(away, [{ op: 'opener', title: ['WHY'], picture }], ctx)
    expect(r.rejected[0].reason).toMatch(/not the speaker's own picture/)
  })
})
