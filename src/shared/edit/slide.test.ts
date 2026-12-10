import { describe, expect, it } from 'vitest'
import { applyOps } from './ops'
import { createDoc, currentCut } from './doc'
import { resolveCut } from './resolve'
import { ease, OWN_CAMERA } from './camera'
import { operatorZooms, shotZoomAt } from './operator'
import { pictureCutAt, pictureCuts, SLIDE_SEC, slideAt, slideDrop, splitSlides } from './slide'
import { pictureSpan } from './resolve'
import type { Cut, Op, Source, Word } from './schema'

const UPRIGHT: Source = {
  id: 's1',
  path: '/footage/take.mp4',
  durationSec: 60,
  width: 1080,
  height: 1920,
  fps: 30,
  faces: { everySec: 0.5, samples: Array.from({ length: 120 }, (_, i) => ({ t: i * 0.5, faces: [[0.3, 0.2, 0.4, 0.3]] })) }
}

/** Sentences of `n` words straight after one another, 0.32 s a word, the talk running on with no pause between them. */
function talk(sentences: number, n: number): Word[] {
  return Array.from({ length: sentences * n }, (_, i) => ({
    id: `w${i}`,
    source: 's1',
    text: i % n === n - 1 ? 'end.' : 'word',
    startSec: 1 + i * 0.32,
    endSec: 1 + i * 0.32 + 0.3
  }))
}

const SPLIT = { frame: 'split', broll: { path: '/footage/stage.mp4', inSec: 0, muted: true, share: 0.33 } } as const

function made(words: Word[], ops: Op[]): { cut: Cut; resolved: ReturnType<typeof resolveCut> } {
  const doc = createDoc({ id: 'd', title: 'Talk', source: UPRIGHT, words })
  const cut = applyOps(currentCut(doc), ops, { words, sources: [UPRIGHT] }).cut
  return { cut, resolved: resolveCut(cut, words, [UPRIGHT]) }
}

/** The slides of the pieces of a beat, in order. */
function slidesOf(m: ReturnType<typeof made>, beat: string): { in: number; out: number }[] {
  const all = splitSlides(m.cut, m.resolved)
  return m.resolved.pieces.flatMap((p, i) => (p.beat === beat ? [all[i]] : []))
}

describe('a split sliding in over the speaker and back out (edit/slide)', () => {
  const words = talk(3, 6)

  it('slides in where the speaker’s own picture runs straight into it, and out where it runs on into theirs', () => {
    const m = made(words, [{ op: 'treat', beats: ['b2'], set: SPLIT }])
    expect(m.cut.beats.map((b) => b.id)).toEqual(['b1', 'b2', 'b3'])
    expect(slidesOf(m, 'b2')).toEqual([{ in: SLIDE_SEC, out: SLIDE_SEC }])
    // The speaker's own beats have nothing to slide.
    expect(slidesOf(m, 'b1')).toEqual([{ in: 0, out: 0 }])
  })

  it('switches at once where the speaker’s picture cuts there too: “Unless there’s a cut of me”', () => {
    // The last word before the split struck: the picture jumps from before it to the split's first word.
    const m = made(words, [
      { op: 'treat', beats: ['b2'], set: SPLIT },
      { op: 'strike', from: 'w5', to: 'w5' }
    ])
    const [first] = slidesOf(m, 'b2')
    expect(first.in).toBe(0)
    expect(first.out).toBe(SLIDE_SEC)
  })

  it('keeps a transition the beat has of its own, and stays up from one split to the next', () => {
    const own = made(words, [
      { op: 'treat', beats: ['b2'], set: SPLIT },
      { op: 'transition', beats: ['b2'], kind: 'dissolve' }
    ])
    expect(slidesOf(own, 'b2')[0].in).toBe(0)
    const two = made(words, [{ op: 'treat', beats: ['b2', 'b3'], set: SPLIT }])
    expect(slidesOf(two, 'b2')).toEqual([{ in: SLIDE_SEC, out: 0 }])
    expect(slidesOf(two, 'b3')).toEqual([{ in: 0, out: 0 }])
  })

  it('leaves a split under the speaker, or one moving them, to switch', () => {
    const under = { frame: 'split', broll: { path: '/footage/stage.mp4', inSec: 0, muted: true, below: true } } as const
    const below = made(words, [{ op: 'treat', beats: ['b2'], set: under }])
    expect(slidesOf(below, 'b2')).toEqual([{ in: 0, out: 0 }])
    const moving = made(words, [
      { op: 'treat', beats: ['b2'], set: SPLIT },
      { op: 'camera', beats: ['b2'], move: { kind: 'push-in' }, of: 'beat' }
    ])
    expect(slidesOf(moving, 'b2')).toEqual([{ in: 0, out: 0 }])
  })

  it('eases on the glide’s cube, down by the start and back by the end', () => {
    const s = { in: 0.4, out: 0.4 }
    expect(slideAt(s, 0, 2)).toBe(0)
    expect(slideAt(s, 0.2, 2)).toBeCloseTo(0.5, 6)
    expect(slideAt(s, 0.1, 2)).toBeCloseTo(ease('glide', 0.25), 6)
    expect(slideAt(s, 1, 2)).toBe(1)
    expect(slideAt(s, 1.9, 2)).toBeCloseTo(ease('glide', 0.25), 6)
    expect(slideAt({ in: 0, out: 0.4 }, 0, 2)).toBe(1)
  })

  it('moves the speaker’s picture down to the very window the split crops under its seam', () => {
    // Upright in an upright frame, a third for the cutaway (634 rows), the window under it from a tenth down.
    expect(slideDrop({ width: 1080, height: 1920 }, { width: 1080, height: 1920 }, 0.33, 0.1)).toBe(634 - 192)
    // Kept in the middle, without a head to go by.
    expect(slideDrop({ width: 1080, height: 1920 }, { width: 1080, height: 1920 }, 0.33, undefined)).toBe(634 - 317)
    // A wide recording is drawn smaller under the seam than over the whole frame: that split switches.
    expect(slideDrop({ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, 0.33, 0.1)).toBeNull()
  })
})

describe('the edit’s camera into a sliding split (edit/operator)', () => {
  it('meets the split on the whole frame: from a cut it starts closer and eases out, a shot too short stands still', () => {
    // Three sentences of the speaker, the third a split: the second is cut into from the first by a struck word.
    const words = talk(3, 12)
    const m = made(words, [
      { op: 'treat', beats: ['b3'], set: SPLIT },
      { op: 'strike', from: 'w11', to: 'w11' },
      { op: 'operator', set: OWN_CAMERA }
    ])
    const zooms = operatorZooms(m.cut, m.resolved, [UPRIGHT])
    const i = m.resolved.pieces.findIndex((p) => p.beat === 'b2')
    const z = zooms[i]
    expect(z).not.toBeNull()
    expect(shotZoomAt(z!, 0)).toBeCloseTo(OWN_CAMERA.push!.zoom, 6)
    expect(shotZoomAt(z!, z!.length)).toBeCloseTo(1, 6)
    // The shot before it is too short to ease out, and runs straight into nothing of the split's: as before.
    const short = made(talk(3, 6), [
      { op: 'treat', beats: ['b3'], set: SPLIT },
      { op: 'strike', from: 'w5', to: 'w5' },
      { op: 'operator', set: OWN_CAMERA }
    ])
    const j = short.resolved.pieces.findIndex((p) => p.beat === 'b2')
    expect(operatorZooms(short.cut, short.resolved, [UPRIGHT])[j]).toBeNull()
  })
})

describe('a recording the speaker cut before it came here (Source.cuts)', () => {
  const words = talk(3, 6)
  // The speaker's own cuts from one take to the next, a frame or so off where the recogniser put the sentences' edges.
  const CUT: Source = { ...UPRIGHT, cuts: [2.89, 4.86] }
  const STAGE = { frame: 'broll', broll: { path: '/footage/stage.mp4', inSec: 0, muted: true } } as const
  function cutUp(ops: Op[]): { cut: Cut; resolved: ReturnType<typeof resolveCut> } {
    const doc = createDoc({ id: 'd', title: 'Talk', source: CUT, words })
    const cut = applyOps(currentCut(doc), ops, { words, sources: [CUT] }).cut
    return { cut, resolved: resolveCut(cut, words, [CUT]) }
  }
  const first = (m: ReturnType<typeof cutUp>, beat: string) => m.resolved.pieces.find((p) => p.beat === beat)!

  it('brings a cutaway in on the speaker’s own cut, and takes it off on the next, the sound as it was', () => {
    const plain = made(words, [{ op: 'treat', beats: ['b2'], set: STAGE }])
    const m = cutUp([{ op: 'treat', beats: ['b2'], set: STAGE }])
    const b2 = first(m, 'b2')
    // The cutaway's picture starts two frames of the recording before the cut before the sentence: through a piece the
    // export can run a frame ahead, so no frame of the next take shows before it...
    expect(pictureSpan(b2).srcStart).toBeCloseTo(2.89 - 2 / CUT.fps, 3)
    // ...and runs on to the cut after it, so the speaker comes back on their next take's first frame.
    expect(pictureSpan(b2).srcEnd).toBeCloseTo(4.859, 3)
    expect(pictureSpan(first(m, 'b3')).srcStart).toBeCloseTo(4.859, 3)
    // What is heard is where it was.
    expect(b2.srcStart).toBeCloseTo(first(plain, 'b2').srcStart, 6)
    expect(b2.outStart).toBeCloseTo(first(plain, 'b2').outStart, 6)
  })

  it('switches a split at once where the speaker’s own cut falls in its slide', () => {
    const m = cutUp([{ op: 'treat', beats: ['b2'], set: SPLIT }])
    const all = splitSlides(m.cut, m.resolved, [CUT])
    expect(all[m.resolved.pieces.indexOf(first(m, 'b2'))]).toEqual({ in: 0, out: 0 })
    // Without the recording's cuts it slides both ways.
    expect(splitSlides(m.cut, m.resolved)[m.resolved.pieces.indexOf(first(m, 'b2'))]).toEqual({ in: SLIDE_SEC, out: SLIDE_SEC })
  })

  it('tells where the picture cuts: not where one cutaway plays straight on into the next, but where the speaker’s own cut is', () => {
    const plain = made(words, [{ op: 'treat', beats: ['b1'], set: STAGE }])
    const b1 = pictureSpan(first(plain, 'b1'))
    const on = { frame: 'broll', broll: { path: '/footage/stage.mp4', inSec: b1.outEnd - b1.outStart, muted: true } } as const
    const m = made(words, [
      { op: 'treat', beats: ['b1'], set: STAGE },
      { op: 'treat', beats: ['b2'], set: on }
    ])
    const seam = (beat: string): number => pictureSpan(first(m as never, beat)).outStart
    expect(pictureCutAt(m.cut, m.resolved, [UPRIGHT], seam('b2'))).toBe(false)
    expect(pictureCutAt(m.cut, m.resolved, [UPRIGHT], seam('b3'))).toBe(true)
    expect(pictureCutAt(m.cut, m.resolved, [UPRIGHT], 0)).toBe(true)
    // Another stretch of the footage is a cut.
    const jump = made(words, [
      { op: 'treat', beats: ['b1'], set: STAGE },
      { op: 'treat', beats: ['b2'], set: { ...on, broll: { ...on.broll, inSec: 20 } } }
    ])
    expect(pictureCutAt(jump.cut, jump.resolved, [UPRIGHT], pictureSpan(first(jump as never, 'b2')).outStart)).toBe(true)
    // Inside the speaker's own beat, only their own cut.
    const own = made(words, [])
    const b3 = pictureSpan(first(own as never, 'b3'))
    const mid = b3.outStart + 0.5
    expect(pictureCutAt(own.cut, own.resolved, [UPRIGHT], mid)).toBe(false)
    expect(pictureCutAt(own.cut, own.resolved, [{ id: 's1', cuts: [b3.srcStart + 0.5] }], mid)).toBe(true)
    // All of them, in order.
    expect(pictureCuts(m.cut, m.resolved, [UPRIGHT])).toEqual([seam('b3')])
    const mine = pictureCuts(own.cut, own.resolved, [{ id: 's1', cuts: [b3.srcStart + 0.5] }])
    expect(mine).toHaveLength(1)
    expect(mine[0]).toBeCloseTo(mid, 6)
  })

  it('slides a split that opens the edit in from the first frame, so the first frame is the speaker’s', () => {
    const m = made(words, [{ op: 'treat', beats: ['b1'], set: SPLIT }])
    expect(slidesOf(m, 'b1')).toEqual([{ in: SLIDE_SEC, out: SLIDE_SEC }])
  })
})
