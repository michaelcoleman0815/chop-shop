import { describe, expect, it } from 'vitest'
import { streamLine } from '../clipping/doc'
import { cutawayStack, stackFor, stackRects, STACK_TOP_MAX, STACK_TOP_MIN } from './stack'

const HD = { width: 1920, height: 1080 }
const TALL = { width: 1080, height: 1920 }
/** Jynxzi's stream, as the layout reader found it: the camera bottom left, a third of the width. */
const JYNXZI = {
  cam: { x: 0, y: 0.556, w: 0.33, h: 0.444 },
  face: { x: 0.108, y: 0.557, w: 0.123, h: 0.219 },
  score: 0.48,
  seen: 1
}

describe('a streamer’s stack', () => {
  it('puts a 4:3 camera across the top two fifths, as Jynxzi’s own Shorts do', () => {
    const stack = stackFor(JYNXZI, 's1', HD, TALL)!
    expect(stack.top).toBe(STACK_TOP_MAX)
    expect(stack.source).toBe('s1')
  })

  it('gives a 16:9 camera a third of the height, as CaseOh’s, and never less than that to a wider one', () => {
    const wide = { ...JYNXZI, cam: { x: 0.7, y: 0, w: 0.3, h: 0.3 }, face: { x: 0.8, y: 0.05, w: 0.08, h: 0.15 } }
    expect(stackFor(wide, 's1', HD, TALL)!.top).toBeCloseTo(0.32, 2)
    const wider = { ...wide, cam: { x: 0.6, y: 0, w: 0.4, h: 0.2 } }
    expect(stackFor(wider, 's1', HD, TALL)!.top).toBe(STACK_TOP_MIN)
  })

  it('is none without a camera', () => {
    expect(stackFor({ ...JYNXZI, cam: null }, 's1', HD, TALL)).toBeNull()
    expect(stackFor(null, 's1', HD, TALL)).toBeNull()
  })

  it('moves the game’s crop off a camera beside the middle, keeping the middle of the play in its middle half', () => {
    const stack = stackFor(JYNXZI, 's1', HD, TALL)!
    const r = stackRects(stack, HD, TALL)
    expect(r.game.x).toBeGreaterThanOrEqual(JYNXZI.cam.x + JYNXZI.cam.w - 0.001)
    const middle = (0.5 - r.game.x) / r.game.w
    expect(middle).toBeGreaterThanOrEqual(0.25)
    expect(middle).toBeLessThanOrEqual(0.75)
  })

  it('crops each half to the shape it fills, so nothing is stretched', () => {
    const stack = stackFor(JYNXZI, 's1', HD, TALL)!
    const r = stackRects(stack, HD, TALL)
    const camShape = (r.cam.w * HD.width) / (r.cam.h * HD.height)
    const gameShape = (r.game.w * HD.width) / (r.game.h * HD.height)
    expect(camShape).toBeCloseTo(TALL.width / r.topPx, 2)
    expect(gameShape).toBeCloseTo(TALL.width / (TALL.height - r.topPx), 2)
    expect(r.topPx % 2).toBe(0)
  })

  it('keeps a bordered camera’s crop inside its box', () => {
    const boxed = { ...JYNXZI, face: { x: 0.11, y: 0.62, w: 0.1, h: 0.18 } }
    const r = stackRects(stackFor(boxed, 's1', HD, TALL)!, HD, TALL)
    expect(r.cam.x).toBeGreaterThanOrEqual(boxed.cam.x)
    expect(r.cam.y).toBeGreaterThanOrEqual(boxed.cam.y)
    expect(r.cam.y + r.cam.h).toBeLessThanOrEqual(boxed.cam.y + boxed.cam.h + 1e-9)
  })

  it('frames a keyed camera, whose box stops at the top of the head, round the face with room above it', () => {
    // Jynxzi in play: the background is taken out, so the box found starts at his hair.
    const r = stackRects(stackFor(JYNXZI, 's1', HD, TALL)!, HD, TALL)
    expect(r.cam.y).toBeLessThan(JYNXZI.face.y - JYNXZI.face.h * 0.4)
    expect(JYNXZI.face.h / r.cam.h).toBeCloseTo(0.4, 1)
    const faceMid = JYNXZI.face.x + JYNXZI.face.w / 2
    expect(faceMid).toBeGreaterThan(r.cam.x)
    expect(faceMid).toBeLessThan(r.cam.x + r.cam.w)
    expect(r.cam.x).toBeGreaterThanOrEqual(0)
    expect(r.cam.y + r.cam.h).toBeLessThanOrEqual(1 + 1e-9)
  })
})

describe('a stream’s clip as a cutaway', () => {
  /** A streamer's stream with their Discord open: the camera top right, as the clip's layout was read. */
  const STREAM = { cam: { x: 0.737, y: 0.015, w: 0.257, h: 0.25 }, face: { x: 0.8, y: 0.05, w: 0.09, h: 0.15 }, score: 0.6, seen: 1 }
  const broll = { path: '/max.mp4', inSec: 1.75, muted: true }

  it('fills the frame as a streamer’s Short does, the camera across the top and the stream under it', () => {
    const stack = cutawayStack({ frame: 'broll', broll }, STREAM, HD, TALL)!
    expect(stack.top).toBeCloseTo(0.31, 2)
    // The stream's crop in its middle, clear of the camera to its right.
    const { game } = stackRects(stack, HD, TALL)
    expect(game.x + game.w).toBeLessThanOrEqual(STREAM.cam.x)
  })

  it('is not stacked in a split or under a camera move, backwards, or with no camera in it', () => {
    expect(cutawayStack({ frame: 'split', broll }, STREAM, HD, TALL)).toBeNull()
    expect(cutawayStack({ frame: 'broll', broll: { ...broll, camera: { kind: 'push-in' } } }, STREAM, HD, TALL)).toBeNull()
    expect(cutawayStack({ frame: 'broll', broll: { ...broll, reverse: true } }, STREAM, HD, TALL)).toBeNull()
    expect(cutawayStack({ frame: 'broll', broll }, { ...STREAM, cam: null }, HD, TALL)).toBeNull()
    expect(cutawayStack({ frame: 'broll', broll }, STREAM, null, TALL)).toBeNull()
  })
})

describe('a stream’s line', () => {
  it('reads in sentence case, keeping names said in the clip and capitals', () => {
    const words = ['I', 'think', 'Jynxzi', 'is', 'cracked'].map((text) => ({ text }))
    expect(streamLine('Jynxzi Hits A No Look 1 Tap', words)).toBe('Jynxzi hits a no look 1 tap')
    expect(streamLine('The 1V5 Clutch Nobody Saw Coming', words)).toBe('The 1V5 clutch nobody saw coming')
    expect(streamLine('Then I Heard The Carpet Crinkle', words)).toBe('Then I heard the carpet crinkle')
  })
})
