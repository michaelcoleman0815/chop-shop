import { describe, expect, it } from 'vitest'
import { commit, createDoc, currentCut, resolveCut, wordsFromTranscript } from '../../edit'
import { buildScene, DEFAULT_THEME, frameFor, splitUnder } from '..'
import { MotionItemSchema } from '../schema'
import type { Key, Layer } from '../types'
import { POP, popKeys, RISE, SUBSCRIBE } from './pops'
import { template, type BuildContext } from './registry'
import './index'

/** The owner's framing in Tech Expensive at 47.5 s: Vision's face box, as shares of the frame. */
const FACE = { x: 0.353, y: 0.26, w: 0.228, h: 0.405 }
const frame = frameFor({ width: 1920, height: 1080 })

type Group = Extract<Layer, { kind: 'group' }>

function build(kind: string, call: Record<string, unknown>, more: Partial<BuildContext> = {}): Layer[] {
  const item = MotionItemSchema.parse({ id: 'm1', kind, from: 'start', to: '3.5s', ...call })
  const tpl = template(item.kind)
  if (!tpl) throw new Error(`no ${kind}`)
  return tpl.build({
    item,
    frame,
    theme: DEFAULT_THEME,
    span: { start: 10, end: 13.5, at: 10 },
    tl: { words: [], duration: 20 } as never,
    time: (ref) => (/^p\d$/.test(ref) ? 10.1 + Number(ref.slice(1)) * 0.6 : null),
    faces: [FACE],
    picture: (id) => (id === 'a1' ? { width: 1600, height: 800 } : null),
    cutout: (id) => (id === 'a1' ? { file: '/cutouts/ram.png', width: 400, height: 200 } : null),
    ...more
  })
}

const keysOf = (a: unknown): Key<number>[] => (a as { keys: Key<number>[] }).keys
const at = (keys: Key<number>[], t: number): number => {
  // Linear between keys is enough to read where a curve has got to at its keys.
  const k = keys.findIndex((x) => x.t > t)
  if (k <= 0) return k === 0 ? keys[0].v : keys[keys.length - 1].v
  return keys[k - 1].v
}

describe('a pop’s size over its stay', () => {
  it('grows from nothing on the exponential ease the owner’s does, with no bounce, and shrinks away faster and faster', () => {
    const keys = popKeys('pop', 1, null)
    expect(keys[0]).toMatchObject({ t: 1, v: 0, ease: 'out-expo' })
    expect(keys[1]).toMatchObject({ t: 1 + POP.in, v: 1 })
    expect(Math.max(...keys.map((k) => k.v))).toBe(1)
    // Out from the end: in-expo over 0.17 s, to nothing.
    expect(keys[2]).toMatchObject({ t: POP.out, v: 1, ease: 'in-expo', from: 'end' })
    expect(keys[3]).toMatchObject({ t: 0, v: 0, from: 'end' })
  })

  it('overshoots to 110% and back for a louder edit, and leaves in order when the next one comes early', () => {
    const over = popKeys('overshoot', 0, null)
    expect(over.map((k) => k.v).slice(0, 3)).toEqual([0.15, 1.1, 1])
    const short = popKeys('pop', 0, 0.1)
    for (let i = 1; i < short.length; i++) expect(short[i].t).toBeGreaterThan(short[i - 1].t)
  })
})

describe('the chest pop', () => {
  it('sets a product’s cut-out under the chin, centred on the frame as the owner’s are, the size of their RAM', () => {
    const [pop] = build('pop', { items: [{ label: 'RAM', value: 'a1', at: 'p0' }] }) as Group[]
    expect(pop.kind).toBe('group')
    const image = pop.children[0]
    expect(image).toMatchObject({ kind: 'image', file: '/cutouts/ram.png' })
    if (image.kind !== 'image') throw new Error('not an image')
    expect(image.w / 1920).toBeCloseTo(0.205, 3)
    expect(pop.transform?.x).toBe(960)
    // Its top at the bottom of the face, where the chin is: never on the face.
    const top = (pop.transform?.y as number) - image.h / 2
    expect(top / 1080).toBeCloseTo(FACE.y + FACE.h - 0.005, 3)
    expect(pop.motionBlur).toBeDefined()
    // In when it is named: a hair before the word.
    expect(keysOf(pop.transform?.scale)[0].t).toBeCloseTo(0.1 - POP.lead, 6)
  })

  it('shows a brand without a picture as its mark on a white tile, as the owner’s CapCut icon', () => {
    const [pop] = build('pop', { items: [{ label: 'CapCut', value: '', at: 'p0' }] }) as Group[]
    expect(pop.children[0]).toMatchObject({ kind: 'shape', fill: '#FFFFFF' })
    expect(pop.children[1]).toMatchObject({ kind: 'image', logo: 'capcut', ground: 'light' })
    if (pop.children[0].kind !== 'shape' || pop.children[0].shape.type !== 'rect') throw new Error('no tile')
    expect(pop.children[0].shape.w / 1920).toBeCloseTo(0.145, 3)
  })

  it('shows someone not named yet as a head and shoulders with a question mark, cut to the same tile', () => {
    const [pop] = build('pop', { items: [{ label: '?', value: 'who', at: 'p0' }] }) as Group[]
    const [ground, figure, mark] = pop.children
    expect(ground).toMatchObject({ kind: 'shape', fill: '#FFFFFF' })
    if (ground.kind !== 'shape' || ground.shape.type !== 'rect') throw new Error('no tile')
    expect(ground.shape.w / 1920).toBeCloseTo(0.145, 3)
    // The shoulders run off the tile's foot and are cut at its rounded corners.
    expect(figure).toMatchObject({ kind: 'group', mask: { shape: { type: 'rect', w: ground.shape.w, radius: ground.shape.radius } } })
    expect(mark).toMatchObject({ kind: 'text', text: '?', fill: '#FFFFFF' })
    expect(pop.children.some((c) => c.kind === 'image')).toBe(false)
  })

  it('raises someone not named yet from their own picture: their outline only, up past its rest and back, gone on a cut', () => {
    const tall = frameFor({ width: 1080, height: 1920 })
    const line = 0.64 * 1920
    const call = { items: [{ label: '?', value: 'who:a1', at: 'p0' }] }
    const [who] = build('pop', call, { frame: tall, captionLine: line, cutAt: () => true }) as Group[]
    const [figure, mark] = who.children
    // The picture itself is never drawn: only its shape, in one colour.
    expect(figure).toMatchObject({ kind: 'image', file: '/cutouts/ram.png', flat: '#000000' })
    expect(mark).toMatchObject({ kind: 'text', text: '?', fill: '#FFFFFF' })
    if (figure.kind !== 'image') throw new Error('no figure')
    const keys = keysOf(who.transform?.y)
    expect(keys[0].v - figure.h / 2).toBeGreaterThanOrEqual(1920)
    const rest = keys[keys.length - 1].v
    expect(rest - figure.h / 2).toBeGreaterThan(line)
    expect(keys[1].v).toBeCloseTo(rest - 1920 * RISE.over, 3)
    expect(keys[1].t - keys[0].t).toBeCloseTo(RISE.in, 6)
    // Ending anywhere but on a cut, it goes back down; with no such picture, it is the plain figure on its tile.
    const [back] = build('pop', call, { frame: tall, captionLine: line, cutAt: () => false }) as Group[]
    const down = keysOf(back.transform?.y)
    expect(down[down.length - 1].v).toBe(keys[0].v)
    expect(down[down.length - 1].t).toBeCloseTo(3.5, 6)
    const [none] = build('pop', { items: [{ label: '?', value: 'who:a9', at: 'p0' }] }, { frame: tall, captionLine: line }) as Group[]
    expect(none.children[0]).toMatchObject({ kind: 'shape', fill: '#FFFFFF' })
    // Where its end is a word said a moment after the cut, it goes on the cut all the same.
    const tl = { words: [], duration: 20, cuts: [10, 13.4], fps: 60 } as never
    const [early] = build('pop', call, { frame: tall, captionLine: line, cutAt: () => false, tl }) as Group[]
    expect(early.end).toBeCloseTo(13.4, 6)
    expect(keysOf(early.transform?.y)).toHaveLength(3)
    expect(template('pop')?.pictures?.(MotionItemSchema.parse({ id: 'm1', kind: 'pop', from: 'start', to: '2s', ...call }))).toEqual(['a1'])
  })

  it('draws an app’s own icon where it is one on a colour, and keeps white for the rest', () => {
    const tileFor = (label: string, value = ''): Layer[] => (build('pop', { items: [{ label, value, at: 'p0' }] }) as Group[])[0].children
    expect(tileFor('Twitch')).toMatchObject([{ kind: 'shape', fill: '#9146FF' }, { kind: 'image', logo: 'twitch', color: '#FFFFFF' }])
    expect(tileFor('The blue one', 'si:discord')).toMatchObject([{ fill: '#5865F2' }, { logo: 'discord', color: '#FFFFFF' }])
    // The note over its cyan and red echoes.
    expect(tileFor('TikTok').map((l) => (l.kind === 'image' ? l.color : 'ground'))).toEqual(['ground', '#25F4EE', '#FE2C55', '#FFFFFF'])
    expect(tileFor('YouTube')).toMatchObject([{ fill: '#FFFFFF' }, { logo: 'youtube', ground: 'light' }])
  })

  it('in a Short whose captions hold one line on the chest, sets the logo under that line, as the owner’s Shorts do', () => {
    const tall = frameFor({ width: 1080, height: 1920 })
    // The owner on the news Short at 0.6 s: their face, and the split-white captions' baseline 0.64 down.
    const face = { x: 0.37, y: 0.29, w: 0.3, h: 0.17 }
    const line = 0.64 * 1920
    const tileOf = (g: Group): number => {
      const c = g.children[0]
      if (c.kind !== 'shape' || c.shape.type !== 'rect') throw new Error('no tile')
      return c.shape.w
    }
    const yOf = (g: Group): number => g.transform?.y as number
    const [under] = build('pop', { items: [{ label: 'Twitch', value: '', at: 'p0' }] }, { frame: tall, faces: [face], captionLine: line }) as Group[]
    const size = tileOf(under)
    expect(yOf(under) - size / 2).toBeGreaterThan(line + 20)
    expect(yOf(under) + size / 2).toBeLessThanOrEqual(1920 * 0.8 + 0.5)
    expect(size / 1080).toBeGreaterThan(0.2)
    expect(size / 1080).toBeLessThanOrEqual(0.26)
    // Under the middle of the words, wherever the face is; two sit close either side of it.
    const aside = { ...face, x: 0.6 }
    const [off] = build('pop', { items: [{ label: 'Discord', value: '', at: 'p0' }] }, { frame: tall, faces: [aside], captionLine: line }) as Group[]
    expect(off.transform?.x).toBe(540)
    const two = build('pop', { items: [{ label: 'YouTube', at: 'p0' }, { label: 'TikTok', at: 'p1' }] }, { frame: tall, faces: [aside], captionLine: line }) as Group[]
    expect((two[0].transform?.x as number) + (two[1].transform?.x as number)).toBeCloseTo(1080, 6)
    expect((two[1].transform?.x as number) - (two[0].transform?.x as number) - tileOf(two[0])).toBeCloseTo(54, 6)
    // With no steady line to keep under, it sits just under the chin as before.
    const [chin] = build('pop', { items: [{ label: 'Twitch', value: '', at: 'p0' }] }, { frame: tall, faces: [face] }) as Group[]
    expect(yOf(chin) - tileOf(chin) / 2).toBeCloseTo((face.y + face.h) * 1920 - 0.005 * 1920, 0)
  })

  it('puts two named together either side of the chest, clear of the face', () => {
    const pair = build('pop', {
      items: [
        { label: 'MacBook', value: 'a1', at: 'p0' },
        { label: 'iPad', value: 'si:apple', at: 'p1' }
      ]
    }) as Group[]
    const [left, right] = pair
    const half = (g: Group): number => {
      const c = g.children[0]
      return (c.kind === 'image' || (c.kind === 'shape' && c.shape.type === 'rect') ? (c.kind === 'image' ? c.w : (c.shape as { w: number }).w) : 0) / 2
    }
    expect((left.transform?.x as number) + half(left)).toBeLessThanOrEqual(FACE.x * 1920)
    expect((right.transform?.x as number) - half(right)).toBeGreaterThanOrEqual((FACE.x + FACE.w) * 1920)
    // Both stay up together.
    expect(keysOf(left.transform?.scale).some((k) => k.from === 'end')).toBe(true)
  })

  it('has three or more follow one another under the chin, each leaving as the next arrives', () => {
    const three = build('pop', {
      items: [
        { label: 'Roblox', at: 'p0' },
        { label: 'Steam', at: 'p1' },
        { label: 'Xbox', at: 'p2' }
      ]
    }) as Group[]
    expect(three.map((g) => g.transform?.x)).toEqual([960, 960, 960])
    const first = keysOf(three[0].transform?.scale)
    const second = keysOf(three[1].transform?.scale)
    // The first is gone by the time the second is fully in.
    expect(first[first.length - 1]).toMatchObject({ v: 0 })
    expect(first[first.length - 1].t).toBeLessThanOrEqual(second[1].t)
    expect(at(first, second[1].t + 0.01)).toBe(0)
  })
})

describe('the subscribe ask', () => {
  const [row] = build('subscribe', {}) as Group[]
  const kids = row.children
  // The thumb, the pill and the bell, each in the group that pops it.
  const inner = (i: number): Layer => {
    const g = kids[i]
    if (g.kind !== 'group') throw new Error('not a part')
    return g.children[0]
  }

  it('sits on the chest, centred, 0.06 of the height under the chin', () => {
    expect(row.transform?.x).toBe(960)
    expect((row.transform?.y as number) / 1080).toBeCloseTo(FACE.y + FACE.h + 0.059, 3)
  })

  it('clicks the like 1.25 s in, the pill 0.9 s later and the bell 0.6 s after that, each turning red', () => {
    const like = POP.in + SUBSCRIBE.clicks[0]
    expect(like).toBeCloseTo(1.25, 6)
    const thumb = inner(0)
    if (thumb.kind !== 'image') throw new Error('no thumb')
    expect(thumb.icon).toBe('thumbs-up')
    const turn = (thumb.color as { keys: Key<string>[] }).keys
    expect(turn[0].v).toBe('#FFFFFF')
    expect(turn[1]).toMatchObject({ t: like, v: SUBSCRIBE.red })
    // The pill: white with red letters, then red with white.
    const pill = inner(1)
    if (pill.kind !== 'group') throw new Error('no pill')
    const [plate, words] = pill.children
    if (plate.kind !== 'shape' || words.kind !== 'text') throw new Error('no plate')
    expect((plate.fill as { keys: Key<string>[] }).keys.map((k) => k.v)).toEqual(['#FFFFFF', SUBSCRIBE.red])
    expect((words.fill as { keys: Key<string>[] }).keys.map((k) => k.v)).toEqual([SUBSCRIBE.red, '#FFFFFF'])
    expect((plate.fill as { keys: Key<string>[] }).keys[1].t).toBeCloseTo(like + 0.9, 6)
    if (plate.shape.type !== 'rect') throw new Error('not a pill')
    expect(plate.shape.w / 1920).toBeCloseTo(0.164, 3)
    expect(plate.shape.h / 1080).toBeCloseTo(0.067, 3)
  })

  it('pops in part by part, left to right, and shrinks away as the chest pops do', () => {
    const parts = kids.slice(0, 3) as Group[]
    expect(parts.map((g) => keysOf(g.transform?.scale)[0].t)).toEqual([0, 2 / 60, 4 / 60])
    for (const g of parts) {
      expect(keysOf(g.transform?.scale)[0]).toMatchObject({ v: 0, ease: 'out-expo' })
      expect(keysOf(g.transform?.scale).slice(-1)[0]).toMatchObject({ t: 0, v: 0, from: 'end' })
    }
  })
})

describe('what goes under the captions', () => {
  const source = { id: 's1', path: '/take.mov', durationSec: 12, width: 1920, height: 1080, fps: 30 }
  const words = wordsFromTranscript(
    ['So', 'this', 'is', 'the', 'memory', 'inside', 'every', 'one', 'of', 'these', 'devices', 'now.'].map((text, i) => ({
      text,
      startSec: 0.5 + i * 0.4,
      endSec: 0.8 + i * 0.4
    })),
    's1'
  )

  it('keeps pops and pages under the captions, and everything else over them', () => {
    let doc = createDoc({ id: 'd', title: 't', source, words })
    doc = commit(
      doc,
      [
        { op: 'motion-add', kind: 'pop', from: 'w4', items: [{ label: 'Steam', value: 'si:steam', at: 'w4' }] },
        { op: 'motion-add', kind: 'lower-third', from: 'w1', text: ['Sam Lee'] }
      ] as never,
      'x'
    ).doc
    const cut = currentCut(doc)
    const scene = buildScene({
      cut,
      resolved: resolveCut(cut, doc.words, doc.sources),
      words: doc.words,
      size: { width: 1920, height: 1080 },
      theme: DEFAULT_THEME
    })
    const pop = scene.items.find((i) => i.kind === 'pop')
    expect(pop?.under).toBe(true)
    expect(scene.items.find((i) => i.kind === 'lower-third')?.under).toBeUndefined()
    expect(scene.under.length).toBeGreaterThan(0)
    const { under, over } = splitUnder(scene)
    expect(under?.layers).toEqual(scene.under)
    expect(over.layers.some((l) => scene.under.includes(l))).toBe(false)
    expect((under?.layers.length ?? 0) + over.layers.length).toBe(scene.layers.length)
    // The page goes under them too, as the owner's captions stay over it.
    expect(template('article')?.underCaptions).toBe(true)
  })
})
