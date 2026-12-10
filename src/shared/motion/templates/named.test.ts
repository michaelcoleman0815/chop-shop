import { describe, expect, it } from 'vitest'
import { applyOps, createDoc, currentCut, resolveCut, wordsFromTranscript } from '../../edit'
import { buildScene, DEFAULT_THEME, frameFor } from '..'
import { designSize } from '../theme'
import { MotionItemSchema } from '../schema'
import type { Key, Layer } from '../types'
import { inkSpan, lineWidth } from './measure'
import { NAME_YELLOW } from './named'
import { template } from './registry'
import './index'

type Text = Extract<Layer, { kind: 'text' }>
type Shape = Extract<Layer, { kind: 'shape' }>
type Image = Extract<Layer, { kind: 'image' }>
type Group = Extract<Layer, { kind: 'group' }>

const SHORT = frameFor({ width: 1080, height: 1920 })
/** A tech Short's strip: the top third, the speaker under it. */
const STRIP = { y: 0, h: 634 }

function build(call: Record<string, unknown>, strip: { y: number; h: number } | null = STRIP): Layer[] {
  const item = MotionItemSchema.parse({ id: 'm1', kind: 'named', from: 'start', to: '3s', ...call })
  return template('named')!.build({
    item,
    frame: SHORT,
    theme: DEFAULT_THEME,
    span: { start: 1, end: 4, at: 1 },
    tl: { words: [], duration: 6 } as never,
    time: () => null,
    faces: [],
    picture: () => null,
    strip
  })
}

const keysOf = (a: unknown): Key<number>[] => (a as { keys: Key<number>[] }).keys
/** What a card draws on its room, which leaves together: the last layer, a group. */
const partsOf = (layers: Layer[]): Layer[] => (layers[layers.length - 1] as Group).children
const texts = (layers: Layer[]): Text[] => partsOf(layers).filter((l): l is Text => l.kind === 'text')

describe('the name card', () => {
  it('names an app as Ali Abdaal does: its icon grows from a speck, its name types on, a note is written under it', () => {
    const layers = build({ style: 'app', items: [{ label: 'Twitch' }], text: ['Twitch', 'finally.'], color: '#9146FF' })
    // All of it behind the speaker, so the head over the seam passes in front.
    expect(layers.every((l) => l.behind)).toBe(true)
    // A lit room over the whole strip and held to it, so none of its colour reaches the speaker under the seam.
    const room = layers[0] as Group
    expect(room.kind).toBe('group')
    expect(room.mask?.shape).toMatchObject({ type: 'rect', w: 1080, h: 634 })
    expect(room.mask?.transform?.y).toBe(317)
    // Lit by the icon's own tile, very large and blurred, in its brand's colour, coming up as the icon lands.
    const bloom = room.children.find((l): l is Image => l.kind === 'image')!
    expect(bloom).toMatchObject({ logo: 'twitch', tile: 'square' })
    expect(bloom.w).toBeGreaterThan(500)
    expect(bloom.effects?.blur).toBeGreaterThan(80)
    // Lit as the icon lands, and dark again as the card leaves in its last quarter second (the span is 3 s).
    expect(keysOf(bloom.transform?.opacity).map((k) => k.v)).toEqual([0, 0.72, 0.72, 0])
    expect(keysOf(bloom.transform?.opacity).map((k) => k.t).slice(2)).toEqual([2.76, 3])
    // A shaft of light across it that drifts while it is up, and darker edges.
    const shafts = room.children.filter((l): l is Shape => l.kind === 'shape' && l.transform?.rotation === 32)
    expect(shafts.length).toBeGreaterThan(0)
    expect(keysOf(shafts[0].transform?.x).map((k) => k.v)[1]).toBeGreaterThan(keysOf(shafts[0].transform?.x)[0].v)
    // The icon on its tile, growing from a speck past 1.04 at a quarter second and back, as his Telegram icon did.
    const icon = partsOf(layers).find((l): l is Image => l.kind === 'image')!
    expect(icon).toMatchObject({ logo: 'twitch', tile: 'square' })
    const grow = keysOf(icon.transform?.scale)
    expect(grow.map((k) => k.v)).toEqual([0, 1.04, 1])
    expect(grow[1].t - grow[0].t).toBeCloseTo(0.26, 5)
    // His proportions: the icon about 1.6 of the name's capitals, the two across about two thirds of the width.
    const [name, note] = texts(layers)
    expect(icon.w / (name.font.size * 0.727)).toBeCloseTo(1.6, 2)
    const across = (name.transform!.x as number) + lineWidth('Twitch', name.font.family, name.font.size) - ((icon.transform!.x as number) - icon.w / 2)
    expect(across / 1080).toBeGreaterThan(0.6)
    expect(across / 1080).toBeLessThan(0.72)
    // Centred across on what it draws, from the tile's left edge to where the name or the note under it stops.
    const left = (icon.transform!.x as number) - icon.w / 2
    const right = Math.max(
      (name.transform!.x as number) + inkSpan('Twitch', name.font.family, name.font.size, name.font.tracking).right,
      (note.transform!.x as number) + inkSpan('finally.', note.font.family, note.font.size).right
    )
    expect((left + right) / 2).toBeCloseTo(540, 0)
    // And up and down in the strip, from the tile's top to the note's foot.
    const top = (icon.transform!.y as number) - icon.h / 2
    const foot = (note.transform!.y as number) + note.font.size * 0.3
    expect((top + foot) / 2).toBeCloseTo(317, 0)
    // Each letter there at once, a letter every 0.07 s from a frame after the icon starts to grow, each narrow, a
    // fifth of its width, and opening over half a second.
    expect(name.animators![0]).toMatchObject({ by: 'char', stagger: 0.07, duration: 0, ease: 'hold' })
    expect(name.animators![1]).toMatchObject({ by: 'char', stagger: 0.07, duration: 0.5, from: { scaleX: 0.2 } })
    expect(name.animators![0].delay! - grow[0].t).toBeCloseTo(0.04, 5)
    // The note by hand, written on two frames after the last letter, under it, fast, each letter growing from a third.
    expect(note.font.family).toBe('Gochi Hand')
    expect(note.animators![0].delay!).toBeCloseTo(name.animators![0].delay! + 0.07 * 5 + 0.08, 5)
    expect(note.animators![1]).toMatchObject({ stagger: 0.022, from: { scale: 0.3 } })
    expect(note.transform!.y as number).toBeGreaterThan(name.transform!.y as number)
    // A curl drawn down from under the icon as the note is written, with no head.
    const curl = partsOf(layers).filter((l): l is Shape => l.kind === 'shape' && l.shape.type === 'path')
    expect(curl).toHaveLength(1)
    expect(keysOf(curl[0].trim!.end).map((k) => k.v)).toEqual([0, 1])
    expect(keysOf(curl[0].trim!.end)[0].t).toBeCloseTo(note.animators![0].delay! + 0.04, 5)
    const d = (curl[0].shape as { d: string }).d.split(' ')
    expect(Number(d[2])).toBeLessThan(Number(d[d.length - 1]))
    // It all leaves together in its last quarter second, fading and drawing in round its middle.
    const parts = layers[layers.length - 1] as Group
    expect(parts.kind).toBe('group')
    expect(keysOf(parts.transform?.opacity).map((k) => [k.t, k.v])).toEqual([
      [2.76, 1],
      [3, 0]
    ])
    expect(keysOf(parts.transform?.scale).map((k) => k.v)).toEqual([1, 0.93])
    expect(parts.transform).toMatchObject({ x: 540, anchorX: 540 })
    expect(parts.children.every((l) => !l.behind)).toBe(true)
    // Under the platform's bar at the top, and inside the strip.
    for (const l of [icon, name, note]) {
      expect(l.transform!.y as number).toBeGreaterThan(SHORT.safe.top)
      expect(l.transform!.y as number).toBeLessThan(634)
    }
  })

  it('writes a person’s name in yellow in the outer third, away from a face in the middle, and points in', () => {
    for (const place of ['left', 'right']) {
      const layers = build({ style: 'person', text: ['Everett Collins', 'new CEO'], place })
      const [first, second, note] = texts(layers)
      expect([first.text, second.text, note.text]).toEqual(['Everett', 'Collins', 'new CEO'])
      expect(first.fill).toBe(NAME_YELLOW)
      for (const l of [first, second, note]) {
        const w = lineWidth(l.text, l.font.family, l.font.size)
        const x = l.transform!.x as number
        const [a, b] = l.align === 'right' ? [x - w, x] : [x, x + w]
        // Clear of the middle third, where the footage's face is.
        if (place === 'left') expect(b).toBeLessThan(1080 * 0.34 + 2)
        else expect(a).toBeGreaterThan(1080 * 0.66 - 2)
      }
      // Written letter by letter, the second line after the first.
      expect(second.animators![0].delay!).toBeGreaterThan(first.animators![0].delay! + 0.05 * 6)
      const parts = partsOf(layers)
      const head = parts[parts.length - 1] as Shape
      expect(head.shape.type).toBe('path')
    }
    // A short name stays on one line.
    expect(texts(build({ style: 'person', text: ['Ali'] })).map((t) => t.text)).toEqual(['Ali'])
  })

  it('over footage of them filling the frame, writes the name big beside their face and points the arrow at its side', () => {
    // The news Short's first shot of who it is about: a close shot, his face from a seventh to seven tenths across
    // as Vision read it (top-left corner and size), and where it went as he leaned while the card was up.
    const face = { x: 0.141, y: 0.2, w: 0.558, h: 0.314 }
    const leaned = { x: 0.161, y: 0.209, w: 0.565, h: 0.318 }
    const item = MotionItemSchema.parse({ id: 'm1', kind: 'named', from: 'start', to: '3s', style: 'person', text: ['New Pixley CEO'], place: 'right' })
    const layers = template('named')!.build({
      item,
      frame: SHORT,
      theme: DEFAULT_THEME,
      span: { start: 1, end: 4, at: 1 },
      tl: { words: [], duration: 6 } as never,
      time: () => null,
      faces: [face],
      facesDuring: [face, leaned],
      picture: () => null,
      strip: null
    })
    const right = (leaned.x + leaned.w) * SHORT.width
    const lines = texts(layers)
    expect(lines.map((l) => l.text).join(' ')).toBe('New Pixley CEO')
    // Big enough to read on a phone: it had been squeezed into the outer third over his head.
    expect(lines[0].font.size).toBeGreaterThan(55)
    // Every line clear of the face, on its right.
    for (const l of lines) {
      const x = (l.transform as { x: number }).x
      expect(x - lineWidth(l.text, 'Gochi Hand', l.font.size)).toBeGreaterThan(right)
    }
    // Edged dark so the yellow reads over anything.
    expect(lines[0].stroke?.width).toBeGreaterThan(0)
    // The arrow's head ends at the side of the face, outside it, between its top and its chin.
    const heads = partsOf(layers).filter((l): l is Shape => l.kind === 'shape' && (l.shape as { type: string }).type === 'path')
    const head = heads[heads.length - 1]
    const nums = ((head.shape as { d: string }).d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number)
    const xs = nums.filter((_, i) => i % 2 === 0)
    const ys = nums.filter((_, i) => i % 2 === 1)
    expect(Math.min(...xs)).toBeGreaterThan(right)
    expect(Math.min(...xs)).toBeLessThan(right + 60)
    expect(Math.max(...ys)).toBeGreaterThan(face.y * SHORT.height)
    expect(Math.max(...ys)).toBeLessThan((face.y + face.h) * SHORT.height)
  })

  it('points the arrow at the face where it is as the arrow lands, and carries it after them as they lean', () => {
    // Everett Collins on stage in the news Short, as Vision read him: upright, then leaning towards the name
    // for a moment.
    const upright = { x: 0.452, y: 0.209, w: 0.518, h: 0.291 }
    const leaning = { x: 0.287, y: 0.237, w: 0.48, h: 0.27 }
    const at = (t: number): (typeof upright)[] => [t >= 1.75 && t < 2.25 ? leaning : upright]
    const item = MotionItemSchema.parse({ id: 'm1', kind: 'named', from: 'start', to: '3s', style: 'person', text: ['Everett Collins', 'new CEO'], place: 'left' })
    const layers = template('named')!.build({
      item,
      frame: SHORT,
      theme: DEFAULT_THEME,
      span: { start: 0, end: 3, at: 0 },
      tl: { words: [], duration: 6 } as never,
      time: () => null,
      faces: [upright],
      facesDuring: [upright, leaning],
      facesAt: at,
      picture: () => null,
      strip: null
    })
    // The name keeps clear of the face even where it leaned.
    for (const l of texts(layers)) expect((l.transform as { x: number }).x + lineWidth(l.text, 'Gochi Hand', l.font.size)).toBeLessThan(leaning.x * SHORT.width)
    const ink = partsOf(layers).filter((l): l is Shape => l.kind === 'shape' && (l.shape as { type: string }).type === 'path')
    const head = ink[ink.length - 1]
    const nums = ((head.shape as { d: string }).d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number)
    const xs = nums.filter((_, i) => i % 2 === 0)
    // Drawn to the side of the face as it sat when the arrow landed, not out at the wall where it leaned once.
    expect(Math.max(...xs)).toBeLessThan(upright.x * SHORT.width)
    expect(Math.max(...xs)).toBeGreaterThan(upright.x * SHORT.width - 60)
    // Then carried after them: over to the side of the face as it leaned, and back.
    const keys = ((head.transform as { x?: { keys: { t: number; v: number }[] } }).x?.keys ?? []).map((k) => k.v)
    const lean = (leaning.x - upright.x) * SHORT.width
    expect(Math.min(...keys)).toBeLessThan(lean + 20)
    expect(Math.min(...keys)).toBeGreaterThan(lean - 20)
    expect(keys[keys.length - 1]).toBeCloseTo(0, 0)
  })

  it('over a face in the middle of the frame, writes the name big across the chest under the captions, pointing up at the jaw', () => {
    // The news Short's podcast shot once the crop follows him: his face in the middle, 0.22 to 0.78 across.
    const face = { x: 0.22, y: 0.205, w: 0.56, h: 0.31 }
    const given = {
      item: MotionItemSchema.parse({ id: 'm1', kind: 'named', from: 'start', to: '3s', style: 'person', text: ['New Pixley CEO'], place: 'right' }),
      frame: SHORT,
      theme: DEFAULT_THEME,
      span: { start: 1, end: 4.85, at: 1 },
      tl: { words: [], duration: 6 } as never,
      time: () => null,
      faces: [face],
      facesDuring: [face],
      captionLine: 0.62 * SHORT.height,
      picture: () => null,
      strip: null
    }
    const layers = template('named')!.build(given)
    const [line, ...more] = texts(layers)
    expect(more).toHaveLength(0)
    expect(line.text).toBe('New Pixley CEO')
    // Big, where beside him it came out at 46 px; under the captions and over the platform's words; in front of him.
    expect(line.font.size).toBeGreaterThan(100)
    expect((line.transform!.y as number) - line.font.size / 2).toBeGreaterThan(0.64 * SHORT.height)
    expect((line.transform!.y as number) + line.font.size / 2).toBeLessThan(SHORT.height - SHORT.safe.bottom)
    expect(layers.every((l) => !l.behind)).toBe(true)
    // The arrow ends just outside his jaw, on the side asked for.
    const ink = partsOf(layers).filter((l): l is Shape => l.kind === 'shape' && (l.shape as { type: string }).type === 'path')
    const nums = ((ink[ink.length - 1].shape as { d: string }).d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number)
    const [tipX, tipY] = [nums[2], nums[3]]
    expect(tipX).toBeGreaterThan((face.x + face.w) * SHORT.width)
    expect(tipX).toBeLessThan((face.x + face.w) * SHORT.width + 60)
    expect(tipY).toBeGreaterThan((face.y + face.h / 2) * SHORT.height)
    expect(tipY).toBeLessThan((face.y + face.h) * SHORT.height)
    // Off a cut it fades as it goes; up to a cut it stays whole and goes with the picture.
    const card = (of: typeof layers): Group => of[of.length - 1] as Group
    expect(keysOf(card(layers).transform?.opacity).map((k) => k.v)).toEqual([1, 0])
    const cut = card(template('named')!.build({ ...given, cutAt: (t: number) => t === 4.85 }))
    expect(cut.transform).toBeUndefined()
    expect(cut.end).toBe(4.85)
  })

  it('curls its arrow in at the face from either side, never straight up past them', () => {
    // In the middle of the frame, with no room for words beside him on either side.
    const face = { x: 0.24, y: 0.13, w: 0.52, h: 0.4 }
    for (const place of ['left', 'right']) {
      const layers = template('named')!.build({
        item: MotionItemSchema.parse({ id: 'm1', kind: 'named', from: 'start', to: '3s', style: 'person', text: ['New Pixley CEO'], place }),
        frame: SHORT,
        theme: DEFAULT_THEME,
        span: { start: 1, end: 4.85, at: 1 },
        tl: { words: [], duration: 6 } as never,
        time: () => null,
        faces: [face],
        facesDuring: [face],
        captionLine: 0.62 * SHORT.height,
        picture: () => null,
        strip: null
      })
      const toFace = place === 'left' ? 1 : -1
      const ink = partsOf(layers).filter((l): l is Shape => l.kind === 'shape' && (l.shape as { type: string }).type === 'path')
      const path = (l: Shape): number[] => ((l.shape as { d: string }).d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number)
      const [x0, , c1x, , c2x, c2y, tipX, tipY] = path(ink[ink.length - 2])
      const side = (place === 'left' ? face.x : face.x + face.w) * SHORT.width
      // Its point beside the jaw, short of it, and heading at it more than up.
      expect((side - tipX) * toFace).toBeGreaterThan(0)
      expect((side - tipX) * toFace).toBeLessThan(60)
      expect((tipX - c2x) * toFace).toBeGreaterThan(c2y - tipY)
      // Out round the captions on that side, and never off the frame.
      expect((x0 - c1x) * toFace).toBeGreaterThan(0)
      for (const x of [x0, c1x, c2x]) {
        expect(x).toBeGreaterThanOrEqual(40)
        expect(x).toBeLessThanOrEqual(SHORT.width - 40)
      }
      // The words stay clear of the platform's buttons.
      const [line] = texts(layers)
      const wide = lineWidth(line.text, 'Gochi Hand', line.font.size)
      const at = line.transform!.x as number
      const end = line.align === 'right' ? at : at + wide
      expect(end).toBeLessThanOrEqual(SHORT.width - SHORT.safe.right + 0.01)
      expect(end - wide).toBeGreaterThanOrEqual(SHORT.safe.left - 0.01)
    }
  })

  it('joins a pair with a dashed arc drawn on between them and a word over it', () => {
    const layers = build({ style: 'pair', items: [{ label: 'Twitch' }, { label: 'Discord' }], text: ['partners?'] })
    const icons = partsOf(layers).filter((l): l is Image => l.kind === 'image')
    expect(icons.map((i) => i.logo)).toEqual(['twitch', 'discord'])
    // The first grows from a speck; the second lands once it is in, from 1.17 past 0.96, as his Kindle did.
    expect(keysOf(icons[0].transform?.scale).map((k) => k.v)).toEqual([0, 1.04, 1])
    expect(keysOf(icons[1].transform?.scale).map((k) => k.v)).toEqual([1.17, 0.96, 1])
    expect(keysOf(icons[1].transform?.scale)[0].t).toBeGreaterThan(keysOf(icons[0].transform?.scale)[0].t + 0.4)
    // The room lit from each side in its own brand's colour.
    const blooms = (layers[0] as Group).children.filter((l): l is Image => l.kind === 'image')
    expect(blooms.map((b) => b.logo)).toEqual(['twitch', 'discord'])
    expect(blooms[0].transform!.x as number).toBeLessThan(540)
    expect(blooms[1].transform!.x as number).toBeGreaterThan(540)
    // The arc drawn on from the one to the other once the second is in, with no heads.
    const arc = partsOf(layers).find((l): l is Shape => l.kind === 'shape' && !!l.stroke?.dash)!
    expect(arc.shape.type).toBe('path')
    expect(keysOf(arc.trim!.end).map((k) => k.v)).toEqual([0, 1])
    expect(keysOf(arc.trim!.end)[0].t).toBeGreaterThan(keysOf(icons[1].transform?.scale)[0].t)
    expect(partsOf(layers).filter((l) => l.kind === 'shape' && !l.stroke?.dash)).toHaveLength(0)
    const [first, , word] = texts(layers)
    expect(texts(layers).map((t) => t.text)).toEqual(['Twitch', 'Discord', 'partners?'])
    // The two icons either side of the middle, and the word over the arc to the names under the icons in the middle
    // of the strip, or as near it as keeps the word under the platform's bar.
    expect(((icons[0].transform!.x as number) + (icons[1].transform!.x as number)) / 2).toBeCloseTo(540, 5)
    const top = (word.transform!.y as number) - word.font.size * 0.93
    const foot = (first.transform!.y as number) + first.font.size * 0.84
    expect(top).toBeGreaterThanOrEqual(SHORT.safe.top - 0.01)
    expect(Math.abs((top + foot) / 2 - 317)).toBeLessThan(3)
  })

  it('asks who with a figure in shadow rising from the seam, a question mark growing over its head, lit in the brand’s colour', () => {
    const layers = build({ style: 'who', items: [{ label: 'Twitch' }], color: '#9146FF' })
    expect(layers.every((l) => l.behind)).toBe(true)
    const parts = partsOf(layers)
    // Kept to the strip, as the light is, so the shoulders running on under the seam are cut there.
    const kept = parts.find((l): l is Group => l.kind === 'group')!
    expect(kept.mask?.shape).toMatchObject({ type: 'rect', w: 1080, h: STRIP.h })
    expect(kept.mask?.transform).toMatchObject({ x: 540, y: STRIP.y + STRIP.h / 2 })
    const figure = kept.children[0] as Group
    const head = figure.children.find((l): l is Shape => l.kind === 'shape' && l.shape.type === 'ellipse')!
    const body = figure.children.find((l): l is Shape => l.kind === 'shape' && l.shape.type === 'path')!
    // Lit from behind its head by the brand's own tile, blurred.
    const bloom = (layers[0] as Group).children.find((l): l is Image => l.kind === 'image')!
    expect(bloom).toMatchObject({ logo: 'twitch' })
    expect(bloom.transform?.x).toBe(head.transform?.x)
    expect(bloom.transform?.y).toBe(head.transform?.y)
    // In the middle of the strip, its foot under the seam where the mask cuts it, so no edge shows.
    expect(head.transform?.x).toBe(540)
    const ys = [...(body.shape as { d: string }).d.matchAll(/ (-?\d+\.\d)/g)].map((m) => Number(m[1]))
    expect(Math.max(...ys)).toBeGreaterThan(STRIP.h)
    expect(head.transform!.y as number).toBeGreaterThan(SHORT.safe.top)
    // It rises into the light as it comes, then holds.
    expect(keysOf(figure.transform?.y).map((k) => k.v)).toEqual([expect.any(Number), 0])
    expect(keysOf(figure.transform?.opacity).map((k) => k.v)).toEqual([0, 1])
    // The mark: white, on the head, growing from a speck once the figure is in, past 1.04 and back.
    const mark = parts.find((l): l is Text => l.kind === 'text')!
    expect(mark).toMatchObject({ text: '?', fill: '#FFFFFF' })
    expect(mark.transform?.x).toBe(head.transform?.x)
    expect(Math.abs((mark.transform!.y as number) - (head.transform!.y as number))).toBeLessThan(20)
    const grows = keysOf(mark.transform?.scale)
    expect(grows.map((k) => k.v)).toEqual([0, 1.04, 1])
    expect(grows[0].t).toBeGreaterThan(keysOf(figure.transform?.opacity)[0].t)
    // Without a brand, the room is dark and nothing lights it.
    const plain = build({ style: 'who' })
    expect((plain[0] as Group).children.some((l) => l.kind === 'image')).toBe(false)
    expect(partsOf(plain).some((l) => l.kind === 'text' && l.text === '?')).toBe(true)
  })

  it('asks for what it names', () => {
    const check = (call: Record<string, unknown>) => template('named')!.check(MotionItemSchema.parse({ id: 'm', kind: 'named', from: 'start', ...call }))
    expect(check({ style: 'app' })).toMatch(/brand/)
    expect(check({ style: 'person' })).toMatch(/name/)
    expect(check({ style: 'pair', items: [{ label: 'Twitch' }] })).toMatch(/two/)
    expect(check({ style: 'app', items: [{ label: 'Twitch' }] })).toBeNull()
    // Someone not named yet needs nothing named.
    expect(check({ style: 'who' })).toBeNull()
  })

  it('fills a split’s strip from cut to cut, and is drawn behind the head over its seam', () => {
    const said = 'Twitch finally has a new look and people are mad about it'
    const words = wordsFromTranscript(
      said.split(' ').map((text, i) => ({ text, startSec: i * 0.4, endSec: i * 0.4 + 0.3 })),
      's1'
    )
    const source = { id: 's1', path: '/v/take.mp4', durationSec: 6, width: 1080, height: 1920, fps: 30 }
    const doc = createDoc({ id: 'd', title: 't', source, words })
    let cut = currentCut(doc)
    const beat = cut.beats[0].id
    cut = applyOps(cut, [
      { op: 'treat', beats: [beat], set: { frame: 'split', broll: { path: '/v/page.png', inSec: 0, muted: true, share: 0.33, pop: true } } },
      { op: 'motion-add', kind: 'named', from: 'w1', to: 'w4', style: 'app', items: [{ label: 'Twitch' }], text: ['Twitch'] }
    ] as never, { words: doc.words, sources: doc.sources } as never).cut
    const scene = buildScene({ cut, resolved: resolveCut(cut, doc.words, doc.sources), words: doc.words, size: designSize(cut.aspect, source), theme: DEFAULT_THEME })
    const item = scene.items.find((i) => i.kind === 'named')!
    expect(item).toBeDefined()
    // The split opens the edit, so it slides in from the first frame (edit/slide) with its strip's card inside the move.
    const slide = item.layers[0] as Group
    expect(slide.transform?.y).toMatchObject({ keys: [{ t: 0, v: -Math.round(0.33 * 1920) }, { v: 0 }] })
    const room = slide.children[0] as Group
    expect(room.mask?.shape).toMatchObject({ type: 'rect', h: Math.round(0.33 * 1920) })
    expect(template('named')!.behind!(MotionItemSchema.parse({ id: 'm', kind: 'named', from: 'w1' }))).toBe(true)
  })

  it('brings its own room down over footage playing on, as a split’s strip slides, and comes on with a cut at once', () => {
    const said = 'Twitch finally has a new look. It copies the look of Discord today.'
    const words = wordsFromTranscript(
      said.split(' ').map((text, i) => ({ text, startSec: i * 0.4, endSec: i * 0.4 + 0.3 })),
      's1'
    )
    const source = { id: 's1', path: '/v/take.mp4', durationSec: 8, width: 1080, height: 1920, fps: 30 }
    const doc = createDoc({ id: 'd', title: 't', source, words })
    const base = currentCut(doc)
    const [b1, b2] = base.beats.map((b) => b.id)
    const stage = (inSec: number) => ({ frame: 'broll', broll: { path: '/v/stage.mp4', inSec, muted: true } })
    const sceneWith = (second: number) => {
      const first = resolveCut(applyOps(base, [{ op: 'treat', beats: [b1], set: stage(0) }] as never, { words: doc.words, sources: doc.sources } as never).cut, doc.words, doc.sources)
      const played = first.pieces[0].outEnd - first.pieces[0].outStart
      const cut = applyOps(base, [
        { op: 'treat', beats: [b1], set: stage(0) },
        { op: 'treat', beats: [b2], set: stage(second < 0 ? played : second) },
        { op: 'motion-add', kind: 'named', from: 'w7', to: 'w10', style: 'app', items: [{ label: 'Discord' }], text: ['Discord'] }
      ] as never, { words: doc.words, sources: doc.sources } as never).cut
      const scene = buildScene({ cut, resolved: resolveCut(cut, doc.words, doc.sources), words: doc.words, size: designSize(cut.aspect, source), theme: DEFAULT_THEME })
      return scene.items.find((i) => i.kind === 'named')!
    }
    // The second beat plays the stage footage straight on from the first: no cut, so the room comes down over it.
    const on = sceneWith(-1)
    const slide = on.layers[0] as Group
    const keys = (slide.transform?.y as { keys: { t: number; v: number }[] }).keys
    // Down at its start, and back up at its end in the middle of the shot.
    expect(keys.map((k) => k.v)).toEqual([keys[0].v, 0, 0, keys[0].v])
    expect(keys[0].v).toBeLessThan(-600)
    expect(keys[1].t - keys[0].t).toBeCloseTo(0.4, 6)
    expect(keys[3].t - keys[2].t).toBeCloseTo(0.4, 6)
    // Another stretch of it is a cut, and the room comes on with it: it only goes back up.
    const cutTo = sceneWith(30)
    const going = ((cutTo.layers[0] as Group).transform?.y as { keys: { v: number }[] }).keys
    expect(going.map((k) => k.v)).toEqual([0, keys[0].v])
  })

  it('leaves its split’s strip when the split does, on the speaker’s own cut before the card’s last word', () => {
    const said = 'Twitch finally has a new look. Twitch needs one right now. It is true.'
    const words = wordsFromTranscript(
      said.split(' ').map((text, i) => ({ text, startSec: i * 0.4, endSec: i * 0.4 + 0.3 })),
      's1'
    )
    // The speaker's own cut to their next take inside the second sentence's last word, a tenth before its beat ends.
    const source = { id: 's1', path: '/v/take.mp4', durationSec: 8, width: 1080, height: 1920, fps: 60, cuts: [4.25] }
    const doc = createDoc({ id: 'd', title: 't', source, words })
    const base = currentCut(doc)
    const [, b2] = base.beats.map((b) => b.id)
    const cut = applyOps(base, [
      { op: 'treat', beats: [b2], set: { frame: 'split', broll: { path: '/v/page.png', inSec: 0, muted: true, share: 0.33 } } },
      { op: 'motion-add', kind: 'named', from: 'w7', to: 'w11', style: 'app', items: [{ label: 'Twitch' }], text: ['Twitch'] }
    ] as never, { words: doc.words, sources: doc.sources } as never).cut
    const resolved = resolveCut(cut, doc.words, doc.sources)
    const scene = buildScene({ cut, resolved, words: doc.words, size: designSize(cut.aspect, source), theme: DEFAULT_THEME, fps: 60 })
    const item = scene.items.find((i) => i.kind === 'named')!
    const split = resolved.pieces.find((p) => p.beat === b2)!
    const gone = split.picture?.outEnd ?? split.outEnd
    // The split's picture leaves on the cut, before its words do...
    expect(gone).toBeLessThan(split.outEnd - 0.05)
    // ...and the card with it, on the export's frame, not over the speaker's whole picture after it.
    expect(Math.max(...item.layers.map((l) => l.end))).toBeLessThanOrEqual(Math.round(gone * 60) / 60 + 1e-9)
  })
})
