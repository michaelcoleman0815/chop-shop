import { describe, expect, it } from 'vitest'
import { DEFAULT_THEME, frameFor } from '..'
import { ease } from '../ease'
import { MotionItemSchema } from '../schema'
import type { Layer } from '../types'
import { FOOTAGE_GREY, footageLayout } from './footage'
import { template } from './registry'
import { leaveOf } from '../leave'
import { addAsset, applyOps, createDoc, currentCut, wordsFromTranscript } from '../../edit'
import { picturesIn } from '../apply'
import { planMotionCommand } from '../commands'
import { resolveCut } from '../../edit'
import './index'

const wide = frameFor({ width: 1920, height: 1080 })
const tall = frameFor({ width: 1080, height: 1920 })

/** The clips by asset id: a wide screen recording, and two phone clips. */
const CLIPS: Record<string, { path: string; width: number; height: number }> = {
  a1: { path: '/footage/screen.mp4', width: 1920, height: 1080 },
  a2: { path: '/footage/tiktok-1.mp4', width: 1080, height: 1920 },
  a3: { path: '/footage/tiktok-2.mp4', width: 1080, height: 1920 }
}

function build(rows: { value: string; note?: string; at?: string }[], frame = wide, said: Record<string, number> = {}): Layer[] {
  const item = MotionItemSchema.parse({ id: 'm1', kind: 'footage', from: 'start', to: '5s', items: rows })
  return template('footage')!.build({
    item,
    frame,
    theme: DEFAULT_THEME,
    span: { start: 10, end: 15, at: 10 },
    tl: null as never,
    time: (ref) => said[ref] ?? null,
    faces: [],
    picture: () => null,
    video: (id) => CLIPS[id] ?? null
  })
}

const groups = (layers: Layer[]): Extract<Layer, { kind: 'group' }>[] =>
  layers.filter((l): l is Extract<Layer, { kind: 'group' }> => l.kind === 'group')

/** The video a card plays, inside its mask. */
function videoOf(card: Extract<Layer, { kind: 'group' }>): Extract<Layer, { kind: 'video' }> {
  const masked = card.children.find((c) => c.kind === 'group')
  const v = masked && masked.kind === 'group' ? masked.children[0] : undefined
  if (!v || v.kind !== 'video') throw new Error('no video')
  return v
}

type Keys = { keys: { t: number; v: number; ease?: unknown }[] }

describe("footage from elsewhere on the owner's grey", () => {
  it('lays the owner’s grey over the whole frame from the cut to the cut', () => {
    const [ground] = build([{ value: 'a1' }])
    expect(ground).toMatchObject({ kind: 'shape', start: 10, end: 15, fill: FOOTAGE_GREY, shape: { type: 'rect', w: 1920, h: 1080 } })
    expect(FOOTAGE_GREY).toBe('#EDEFF3')
    // Gone on the cut, as theirs is: it leaves by nothing of its own.
    expect(leaveOf({ kind: 'footage', style: '', place: '' })).toBeNull()
    expect(template('footage')!.underCaptions).toBe(true)
  })

  it('sets a wide clip at 81% of the frame’s width, centred, and two phone clips 3:4 side by side', () => {
    const [one] = footageLayout(wide, [16 / 9])
    expect(one.w / 1920).toBeCloseTo(0.81, 6)
    expect(one.x).toBe(960)
    expect(one.y).toBe(540)
    const [a, b] = footageLayout(wide, [9 / 16, 9 / 16])
    // Their Googlebook pair, measured: 0.31 of the width and 0.735 of the height each, 0.072 of the width apart.
    expect(a.h / 1080).toBeCloseTo(0.735, 6)
    expect(a.w / a.h).toBeCloseTo(3 / 4, 6)
    expect(a.w / 1920).toBeCloseTo(0.31, 2)
    expect((b.x - b.w / 2 - (a.x + a.w / 2)) / 1920).toBeCloseTo(0.072, 6)
    expect((a.x + b.x) / 2).toBeCloseTo(960, 6)
    // On a Short, one over the other, inside the frame.
    const [c, d] = footageLayout(tall, [9 / 16, 9 / 16])
    expect(c.x).toBe(540)
    expect(d.y).toBeGreaterThan(c.y + c.h / 2)
    expect(c.w).toBeLessThanOrEqual(1080 * 0.9)
  })

  it('holds the grey alone for 8 frames at 30, then brings a wide clip up from just below the frame', () => {
    const layers = build([{ value: 'a1', note: '12.5' }])
    const [card] = groups(layers)
    const y = card.transform?.y as Keys
    const opacity = card.transform?.opacity as Keys
    expect(opacity.keys[1].t).toBeCloseTo(8 / 30, 6)
    expect(y.keys[1].t).toBeCloseTo(8 / 30, 6)
    // From the card's top at 0.95 of the frame's height, to its place, over 0.42 s, fast and settling dead.
    const box = footageLayout(wide, [16 / 9])[0]
    expect(box.y - box.h / 2 + y.keys[0].v).toBeCloseTo(1080 * 0.95, 6)
    expect(y.keys[2]).toMatchObject({ v: 0 })
    expect(y.keys[2].t - y.keys[1].t).toBeCloseTo(0.42, 6)
    expect(y.keys[1].ease).toEqual({ bezier: [0.2, 1, 0.6, 1] })
    // Their rise, measured per frame at 30: the share of the way left 1 to 10 frames on, to within 2%.
    const theirs = [0.69, 0.468, 0.327, 0.224, 0.15, 0.094, 0.053, 0.025, 0.008, 0]
    theirs.forEach((left, k) => expect(Math.abs(1 - ease(y.keys[1].ease as never, (k + 1) / 30 / 0.42) - left)).toBeLessThan(0.02))
    expect(card.motionBlur).toBeDefined()
    // The clip plays from where it was asked to, filling the card.
    const v = videoOf(card)
    expect(v).toMatchObject({ src: '/footage/screen.mp4', in: 12.5, fit: 'cover', w: box.w, h: box.h })
  })

  it('pops phone clips in from 76% about the frame’s foot, the second 8 frames on, or on its word', () => {
    const cards = groups(build([{ value: 'a2' }, { value: 'a3' }]))
    expect(cards.map((c) => c.start)).toEqual([10, 10 + 8 / 30])
    const scale = cards[0].transform?.scale as Keys
    expect(scale.keys[0]).toMatchObject({ t: 0, v: 0.76 })
    expect(scale.keys[1]).toMatchObject({ v: 1 })
    expect(scale.keys[1].t).toBeCloseTo(0.26, 6)
    expect(cards[0].transform).toMatchObject({ x: 960, y: 1080, anchorX: 960, anchorY: 1080 })
    // Their pop, measured per frame: the scale on the frames after the first, to within 1%.
    const theirs = [0.943, 0.97, 0.983, 0.992, 0.995, 0.998]
    theirs.forEach((s, k) => expect(Math.abs(0.76 + 0.24 * ease(scale.keys[0].ease as never, (k + 1.5) / 30 / 0.26) - s)).toBeLessThan(0.01))
    // Named, the second comes in on its word.
    const named = groups(build([{ value: 'a2' }, { value: 'a3', at: 'w9' }], wide, { w9: 11.4 }))
    expect(named[1].start).toBeCloseTo(11.4, 6)
    expect(videoOf(named[1]).start).toBeCloseTo(11.4, 6)
  })

  it('squares its corners and casts the owner’s shadow all round', () => {
    const [card] = groups(build([{ value: 'a1' }]))
    const back = card.children[0]
    if (back.kind !== 'shape') throw new Error('no card')
    expect(back.shape).toMatchObject({ type: 'rect', radius: 0 })
    expect(back.effects?.shadow).toMatchObject({ color: 'rgba(0, 0, 0, 0.5)', y: 0 })
  })

  it('plays only footage the edit has, and credits it', () => {
    const source = { id: 's1', path: '/footage/take.mp4', durationSec: 10, width: 1920, height: 1080, fps: 30 }
    const words = wordsFromTranscript([{ text: 'Look.', startSec: 0.2, endSec: 0.6 }], 's1')
    let doc = createDoc({ id: 'd', title: 'Take', source, words })
    doc = addAsset(doc, {
      kind: 'video',
      path: '/footage/tiktok-1.mp4',
      title: 'tiktok',
      durationSec: 12,
      width: 1080,
      height: 1920,
      origin: { type: 'link', url: 'https://www.tiktok.com/@someone/video/1', author: '@someone', license: null, range: null }
    }).doc
    const ctx = { words: doc.words, sources: doc.sources, assets: doc.assets }
    const add = (value: string) =>
      applyOps(currentCut(doc), [{ op: 'motion-add', kind: 'footage', from: 'start', items: [{ label: '', value, note: '', mark: '', at: '' }] }], ctx)
    expect(add('a9').rejected[0].reason).toBe('There is no footage a9 in this edit.')
    const ok = add('a1')
    expect(ok.rejected).toEqual([])
    expect(picturesIn(ok.cut)).toEqual(['a1'])
    // /footage puts the last clip brought in on a card, or the ones named.
    const cut = currentCut(doc)
    const cmd = { doc, resolved: resolveCut(cut, doc.words, doc.sources), time: 0, brandName: '' }
    expect(planMotionCommand('footage', '', cmd)).toMatchObject({ op: { kind: 'footage', items: [{ value: 'a1' }] } })
    expect(planMotionCommand('footage', 'a7', cmd)).toEqual({ problem: 'There is no footage a7 in this edit.' })
  })

  it('asks for footage by its material id', () => {
    const tpl = template('footage')!
    expect(tpl.check(MotionItemSchema.parse({ id: 'm1', kind: 'footage', from: 'start', items: [] }))).toMatch(/material id/)
    expect(tpl.footage?.(MotionItemSchema.parse({ id: 'm1', kind: 'footage', from: 'start', items: [{ value: 'a2' }, { value: 'a3' }] }))).toEqual(['a2', 'a3'])
  })
})
