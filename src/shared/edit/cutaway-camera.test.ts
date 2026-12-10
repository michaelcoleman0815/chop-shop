import { describe, expect, it } from 'vitest'
import type { FacesReading } from '../faces-reading'
import { cameraPlan, viewAt, windowAt } from './camera'
import { framedCutaways, personIn, stackZooms, CUTAWAY_ZOOM_RATE, type CutawayFootage } from './cutaway-camera'
import { createDoc, currentCut } from './doc'
import { applyOps } from './ops'
import { beatPicture } from './playback'
import { resolveCut } from './resolve'
import type { Cut, Op, Source, Word } from './schema'

const ME: Source = { id: 's1', path: '/me.mp4', durationSec: 30, width: 1080, height: 1920, fps: 60 }
const WORDS: Word[] = Array.from({ length: 24 }, (_, i) => ({
  id: `w${i + 1}`,
  source: 's1',
  text: i % 6 === 5 ? 'end.' : 'word',
  startSec: i * 0.5,
  endSec: i * 0.5 + 0.45
}))
const HD = { width: 1920, height: 1080 }
const SHORT = { width: 1080, height: 1920 }
const WIDE = HD.width / HD.height
const TALL = SHORT.width / SHORT.height

/** A CEO walking a stage, as Vision read the owner's footage: from 0.37 across to 0.48, a face 0.17 wide. */
const walks = (t: number): number => 0.37 + 0.11 * Math.min(1, Math.max(0, (t - 1) / 2))
const reading = (at: (t: number) => [number, number, number, number][]): FacesReading => ({
  everySec: 0.25,
  samples: Array.from({ length: 80 }, (_, i) => ({ t: i * 0.25, faces: at(i * 0.25) }))
})
const CEO = reading((t) => [[walks(t) - 0.085, 0.22, 0.17, 0.3]])
const CROWD = reading((t) => [
  [0.2, 0.5, 0.06, 0.1],
  [0.7, 0.4 + 0.01 * Math.sin(t), 0.055, 0.1]
])

const footage = (faces: FacesReading | null, cam?: { x: number; y: number; w: number; h: number }): CutawayFootage => ({
  size: () => HD,
  faces: () => faces,
  layout: () => (cam ? { cam, face: null, score: 1, seen: 1 } : null)
})

function cutWith(ops: Op[]): { cut: Cut; resolved: ReturnType<typeof resolveCut> } {
  const doc = createDoc({ id: 'd', title: 'CEO', source: ME, words: WORDS })
  const cut = applyOps(currentCut(doc), ops, { words: WORDS, sources: [ME] }).cut
  return { cut, resolved: resolveCut(cut, WORDS, [ME]) }
}
const shows = (beat: string, inSec = 0): Op => ({ op: 'treat', beats: [beat], set: { frame: 'broll', broll: { path: '/ceo.mp4', inSec, muted: true } } }) as Op
const OPERATOR = { op: 'operator', set: { push: { zoom: 1.1, sec: 5.5, minSec: 2.7 } } } as Op
const brollOf = (cut: Cut, beat: string) => cut.beats.find((b) => b.id === beat)!.treatment.broll!

describe('a cutaway’s camera', () => {
  it('keeps the one person it shows in the middle as they move', () => {
    const { cut, resolved } = cutWith([shows('b2')])
    const framed = framedCutaways(cut, resolved, footage(CEO), SHORT)
    const camera = brollOf(framed, 'b2').camera!
    const span = beatPicture(resolved, 'b2')!
    const plan = cameraPlan(camera, span.end - span.start, null, WIDE, TALL)
    for (let t = 0; t <= span.end - span.start; t += 0.2) {
      const w = windowAt(viewAt(plan, t), plan.fw, plan.fh)
      // Their face within a twentieth of the frame's width of the middle, where a fixed crop was a quarter off.
      expect(Math.abs((walks(t) - w.x) / w.w - 0.5)).toBeLessThan(0.05)
    }
    // No zoom of its own without the edit's camera.
    expect(camera.keys!.every((k) => k.zoom === 1)).toBe(true)
  })

  it('goes after them smoothly: never faster than they go, and no jump between two frames', () => {
    const bobs = reading((t) => [[walks(t) - 0.085 + 0.012 * Math.sin(9 * t), 0.22, 0.17, 0.3]])
    const { cut, resolved } = cutWith([shows('b2')])
    const keys = brollOf(framedCutaways(cut, resolved, footage(bobs), SHORT), 'b2').camera!.keys!
    const speeds = keys.slice(1).map((k, i) => (k.x - keys[i].x) / (k.t - keys[i].t))
    // They walk at 0.055 of the footage a second; the bob, 0.1 a second, is left in the picture.
    expect(Math.max(...speeds)).toBeLessThan(0.07)
    expect(Math.min(...speeds)).toBeGreaterThan(-0.02)
  })

  it('zooms in slowly on every shot with the edit’s camera on, and out from one of nobody in particular', () => {
    const { cut, resolved } = cutWith([shows('b2'), OPERATOR])
    const on = brollOf(framedCutaways(cut, resolved, footage(CEO), SHORT), 'b2').camera!.keys!
    const span = beatPicture(resolved, 'b2')!
    expect(on[0].zoom).toBe(1)
    expect(on[on.length - 1].zoom).toBeCloseTo(Math.exp(CUTAWAY_ZOOM_RATE * (span.end - span.start)), 5)
    // Their face stays at the height it was filmed at while it grows.
    const y = (k: (typeof on)[number]): number => (0.37 - k.y) * k.zoom + 0.5
    expect(y(on[on.length - 1])).toBeCloseTo(y(on[0]), 3)
    const crowd = brollOf(framedCutaways(cut, resolved, footage(CROWD), SHORT), 'b2').camera!.keys!
    expect(crowd[0].zoom).toBeGreaterThan(1.05)
    expect(crowd[crowd.length - 1].zoom).toBeCloseTo(1, 5)
    expect(crowd.every((k) => k.x === 0.5)).toBe(true)
  })

  it('runs one zoom through two beats of footage that runs straight on under the speaker’s cut', () => {
    const { resolved: was } = cutWith([])
    const first = beatPicture(was, 'b2')!
    const { cut, resolved } = cutWith([shows('b2', 4), shows('b3', 4 + first.end - first.start), OPERATOR])
    const framed = framedCutaways(cut, resolved, footage(CEO), SHORT)
    const a = brollOf(framed, 'b2').camera!.keys!
    const b = brollOf(framed, 'b3').camera!.keys!
    expect(b[0].zoom).toBeCloseTo(a[a.length - 1].zoom, 5)
    expect(b[0].x).toBeCloseTo(a[a.length - 1].x, 5)
    expect(b[b.length - 1].zoom).toBeGreaterThan(b[0].zoom)
    // Another place in the footage is another shot.
    const apart = cutWith([shows('b2', 4), shows('b3', 12), OPERATOR])
    expect(brollOf(framedCutaways(apart.cut, apart.resolved, footage(CEO), SHORT), 'b3').camera!.keys![0].zoom).toBe(1)
  })

  it('starts as close as a hold says, and zooms slowly on from there', () => {
    const held = { op: 'camera', beats: ['b2'], move: { kind: 'hold', zoom: 1.2 } } as Op
    const { cut, resolved } = cutWith([shows('b2'), held, OPERATOR])
    const keys = brollOf(framedCutaways(cut, resolved, footage(CEO), SHORT), 'b2').camera!.keys!
    expect(keys[0].zoom).toBeCloseTo(1.2, 3)
    expect(keys[keys.length - 1].zoom).toBeGreaterThan(1.25)
    // The middle of the face (0.37 down the footage) where a head sits in a frame, and it stays there as it zooms.
    for (const k of keys) expect((0.37 - (k.y - 0.5 / k.zoom)) * k.zoom).toBeCloseTo(0.36, 3)
    // Without the edit's camera it holds.
    const still = brollOf(framedCutaways({ ...cut, operator: undefined }, resolved, footage(CEO), SHORT), 'b2').camera!.keys!
    expect(new Set(still.map((k) => k.zoom))).toEqual(new Set([1.2]))
  })

  it('keeps a move told where to look as it is, and follows with one that was not', () => {
    const aimed = { op: 'camera', beats: ['b2'], of: 'cutaway', move: { kind: 'push-in', to: { x: 0.2, y: 0.5 } } } as Op
    const told = cutWith([shows('b2'), aimed, OPERATOR])
    expect(framedCutaways(told.cut, told.resolved, footage(CEO), SHORT)).toBe(told.cut)
    const free = cutWith([shows('b2'), { ...aimed, move: { kind: 'push-in', zoom: 1.3 } } as Op])
    const keys = brollOf(framedCutaways(free.cut, free.resolved, footage(CEO), SHORT), 'b2').camera!.keys!
    expect(keys[keys.length - 1].zoom).toBeCloseTo(1.3, 5)
    expect(keys[keys.length - 1].x).toBeGreaterThan(0.45)
  })

  it('leaves the edit as it was: the worked-out move is for drawing, and the same cut comes back with nothing to do', () => {
    const { cut, resolved } = cutWith([shows('b2'), OPERATOR])
    framedCutaways(cut, resolved, footage(CEO), SHORT)
    expect(brollOf(cut, 'b2').camera).toBeUndefined()
    const still = cutWith([shows('b2')])
    expect(framedCutaways(still.cut, still.resolved, footage(null), SHORT)).toBe(still.cut)
    const none = cutWith([OPERATOR])
    expect(framedCutaways(none.cut, none.resolved, null, SHORT)).toBe(none.cut)
  })

  it('zooms a stacked stream inside its parts, its camera about the streamer’s face', () => {
    const cam = { x: 0.737, y: 0.015, w: 0.257, h: 0.25 }
    const { cut, resolved } = cutWith([shows('b2', 2.7), OPERATOR])
    const camera = brollOf(framedCutaways(cut, resolved, footage(CROWD, cam), SHORT), 'b2').camera!
    expect(camera.stacked).toBe(true)
    const zooms = stackZooms(camera, cam, { x: 0.84, y: 0.1, w: 0.1, h: 0.14 })!
    const shownAt = (k: { zoom: number }): number => zooms.cam.at.x + ((0.89 - cam.x) / cam.w - zooms.cam.at.x) * k.zoom
    // Off to the right of their camera, it starts closer, and their face is in the middle of it all through.
    expect(zooms.cam.keys[0].zoom).toBeGreaterThan(1.1)
    for (const k of zooms.cam.keys) expect(Math.abs(shownAt(k) - 0.5)).toBeLessThan(0.05)
    expect(zooms.cam.keys[zooms.cam.keys.length - 1].zoom / zooms.cam.keys[0].zoom).toBeGreaterThan(1.05)
    expect(zooms.game.keys[0].zoom).toBe(1)
    expect(zooms.game.at).toEqual({ x: 0.5, y: 0.5 })
    // Where they sit in this stretch of it, over where they usually do.
    const leans = reading((t) => [[0.76, 0.1, 0.06 + 0.001 * Math.sin(t), 0.1]])
    expect(brollOf(framedCutaways(cut, resolved, footage(leans, cam), SHORT), 'b2').camera!.face!.x).toBeCloseTo(0.76, 2)
    // Their hand over it all through: where it was just before, not where they sat a while ago.
    const hidden = reading((t) => (t < 1 ? [[0.9, 0.1, 0.06, 0.1]] : t < 2.6 ? [[0.8, 0.1, 0.06, 0.1]] : []))
    expect(brollOf(framedCutaways(cut, resolved, footage(hidden, cam), SHORT), 'b2').camera!.face!.x).toBeCloseTo(0.8, 2)
    // A move of the person's own is drawn over the whole clip instead.
    expect(stackZooms({ kind: 'push-in' }, cam, null)).toBeNull()
  })

  it('brings a streamer two thirds of the way across their camera near its middle, without going in so close it is soft', () => {
    // Typical Gamer's camera, read from a GTA 6 stream: the box 0.21 of the frame wide, his face 0.667 across it.
    const cam = { x: 0.007, y: 0.4, w: 0.21, h: 0.2375 }
    const face = { x: cam.x + 0.667 * cam.w - 0.022, y: 0.45, w: 0.044, h: 0.075 }
    const zooms = stackZooms({ kind: 'drift', stacked: true, face, keys: [{ t: 0, zoom: 1, x: 0.5, y: 0.5, ease: 'linear' }, { t: 1.8, zoom: 1.055, x: 0.5, y: 0.5, ease: 'linear' }] }, cam, null)!
    for (const k of zooms.cam.keys) {
      const shown = zooms.cam.at.x + (0.667 - zooms.cam.at.x) * k.zoom
      expect(Math.abs(shown - 0.5)).toBeLessThan(0.06)
      expect(k.zoom).toBeLessThan(1.45)
    }
    // One in the middle but low in it comes in no closer than takes the row under them out.
    const low = { ...face, x: cam.x + 0.5 * cam.w - 0.022, y: cam.y + 0.7 * cam.h - 0.037 }
    expect(stackZooms({ kind: 'hold', stacked: true, face: low, keys: [{ t: 0, zoom: 1, x: 0.5, y: 0.5, ease: 'linear' }] }, cam, null)!.cam.keys[0].zoom).toBeCloseTo(1.2, 5)
  })
})

describe('who a shot is of', () => {
  it('is the one person in most of it, not one of a crowd or someone passing', () => {
    expect(personIn(CEO, 2, 5)).not.toBeNull()
    expect(personIn(CROWD, 2, 5)).toBeNull()
    expect(personIn(reading((t) => (t > 3 && t < 3.6 ? [[0.4, 0.2, 0.2, 0.3]] : [])), 2, 5)).toBeNull()
    expect(personIn(null, 2, 5)).toBeNull()
  })

  it('is taken in runs where the footage cuts, so the crop never pans between two shots', () => {
    const cuts = reading((t) => [[t < 3.1 ? 0.1 : 0.7, 0.2, 0.17, 0.3]])
    expect(personIn(cuts, 2, 5)).toHaveLength(2)
  })
})
