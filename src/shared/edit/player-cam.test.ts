import { describe, expect, it } from 'vitest'
import { anchorOf, CAM_GROW, fillsAsIs, GROW_SEC, growAt, grownBox, ownCamera, tiltSign } from './player-cam'

/** Jelly's camera at its own size in his heist video, top right: 21.6% of the width, square in 16:9. */
const JELLY = { x: 0.776, y: 0.171, w: 0.216, h: 0.384 }

describe("a player's own camera, grown as Jelly's", () => {
  it('grows on the curve measured frame by frame: 1.04, 1.11, 1.20, 1.25, 1.28, then 1.30 a 60th apart', () => {
    const at = [0, 1, 2, 3, 4, 5, 6].map((f) => growAt(f / 60).scale)
    expect(at.map((v) => +v.toFixed(2))).toEqual([1, 1.04, 1.11, 1.2, 1.25, 1.28, 1.3])
    expect(growAt(-0.5).scale).toBe(1)
    expect(growAt(2).scale).toBe(CAM_GROW)
    expect(GROW_SEC).toBeCloseTo(0.1, 5)
  })

  it('is blurred on the 1st to the 4th frame and tips out and back, straight by the 5th', () => {
    expect([0, 1, 2, 3, 4, 5].map((f) => growAt(f / 60).blurred)).toEqual([false, true, true, true, true, false])
    expect(growAt(2 / 60).tilt).toBeCloseTo(3.5, 5)
    expect(growAt(5 / 60).tilt).toBe(0)
  })

  it('grows from the corner of the frame it sits in, inwards, and stays in the frame', () => {
    expect(anchorOf(JELLY)).toEqual({ right: true, bottom: false })
    const big = grownBox(JELLY)
    // Measured: 28.1% of the width, its right and top edges where they were.
    expect(big.w).toBeCloseTo(0.281, 3)
    expect(big.x + big.w).toBeCloseTo(JELLY.x + JELLY.w, 5)
    expect(big.y).toBeCloseTo(JELLY.y, 5)
    const low = grownBox({ x: 0.01, y: 0.6, w: 0.3, h: 0.39 })
    expect(low.x).toBeCloseTo(0.01, 5)
    expect(low.y + low.h).toBeCloseTo(0.99, 5)
    expect(grownBox({ x: 0, y: 0, w: 0.9, h: 0.9 }).w).toBe(1)
  })

  it('tips its free corner away from the corner it grows from', () => {
    expect(tiltSign(JELLY)).toBe(1)
    expect(tiltSign({ x: 0.01, y: 0.02, w: 0.2, h: 0.3 })).toBe(-1)
    expect(tiltSign({ x: 0.01, y: 0.6, w: 0.2, h: 0.3 })).toBe(1)
  })

  it("draws a boxed camera and leaves one keyed over the game as recorded, as Jelly leaves a friend's", () => {
    const boxed = { cam: { x: 0.02, y: 0.55, w: 0.3, h: 0.42 }, face: { x: 0.1, y: 0.62, w: 0.1, h: 0.18 }, score: 0.8, seen: 0.9 }
    expect(ownCamera(boxed)).toEqual(boxed.cam)
    // The box stops at the hair: the face reaches its top.
    const keyed = { cam: { x: 0.6, y: 0.55, w: 0.3, h: 0.45 }, face: { x: 0.7, y: 0.55, w: 0.12, h: 0.2 }, score: 0.8, seen: 0.9 }
    expect(ownCamera(keyed)).toBeNull()
    expect(ownCamera(null)).toBeNull()
    expect(ownCamera({ cam: null, face: null, score: 0, seen: 0 })).toBeNull()
  })

  it('draws it only where the recording fills the frame as it is', () => {
    expect(fillsAsIs({ width: 1920, height: 1080 }, { width: 1280, height: 720 })).toBe(true)
    expect(fillsAsIs({ width: 1920, height: 1080 }, { width: 1080, height: 1920 })).toBe(false)
    expect(fillsAsIs({ width: 0, height: 0 }, { width: 1920, height: 1080 })).toBe(false)
  })
})
