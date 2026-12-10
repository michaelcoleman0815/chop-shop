import { describe, expect, it } from 'vitest'
import { readStreamLayout, usualFace, type FaceTuple, type GreyFrames } from './layout'

/** A repeatable pseudo-random stream. */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

/**
 * Frames of a made-up stream: a game of big random tiles that move every frame, and, where asked, a camera box
 * over it holding a still room with a face that wanders a little.
 */
function stream(cam: { x0: number; y0: number; x1: number; y1: number } | null, n = 30): GreyFrames {
  const width = 160
  const height = 90
  const r = rng(7)
  const frames: Uint8Array[] = []
  for (let k = 0; k < n; k++) {
    const f = new Uint8Array(width * height)
    const ox = Math.floor(r() * 8)
    const oy = Math.floor(r() * 8)
    const tiles = new Map<string, number>()
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const key = `${Math.floor((x + ox) / 8)},${Math.floor((y + oy) / 8)}`
        if (!tiles.has(key)) tiles.set(key, Math.floor(r() * 256))
        f[y * width + x] = tiles.get(key)!
      }
    if (cam) {
      const fx = Math.round((cam.x0 + cam.x1) / 2 + (r() - 0.5) * 4)
      const fy = Math.round((cam.y0 + cam.y1) / 2 + (r() - 0.5) * 4)
      for (let y = cam.y0; y < cam.y1; y++)
        for (let x = cam.x0; x < cam.x1; x++) f[y * width + x] = Math.hypot(x - fx, y - fy) < 7 ? 200 : 40
    }
    frames.push(f)
  }
  return { width, height, frames }
}

/** The face the finder would report in each frame, as shares of the frame. */
const faceIn = (cam: { x0: number; y0: number; x1: number; y1: number }, n = 30): FaceTuple[][] =>
  Array.from({ length: n }, () => [[((cam.x0 + cam.x1) / 2 - 7) / 160, ((cam.y0 + cam.y1) / 2 - 7) / 90, 14 / 160, 14 / 90]])

describe('the face that stays put', () => {
  it('is the one in the same place most of the time, not one that passes through', () => {
    const samples: FaceTuple[][] = [
      ...Array.from({ length: 8 }, (): FaceTuple[] => [[0.05, 0.6, 0.1, 0.2]]),
      [[0.7, 0.1, 0.1, 0.2]],
      [[0.7, 0.1, 0.1, 0.2], [0.06, 0.61, 0.1, 0.2]],
      []
    ]
    const found = usualFace(samples)
    expect(found?.face.x).toBeCloseTo(0.05, 2)
    expect(found?.seen).toBeCloseTo(9 / 11, 2)
  })

  it('is none when no face is there in a third of the frames', () => {
    expect(usualFace([[[0.1, 0.1, 0.1, 0.1]], [], [], [], [[0.6, 0.6, 0.1, 0.1]]])).toBeNull()
  })
})

describe('reading a stream’s layout', () => {
  it('finds a camera boxed in the bottom-left corner over a moving game', () => {
    const cam = { x0: 0, y0: 50, x1: 53, y1: 90 }
    const layout = readStreamLayout(stream(cam), faceIn(cam))
    expect(layout.cam).not.toBeNull()
    expect(layout.cam!.x).toBe(0)
    expect(layout.cam!.y).toBeCloseTo(50 / 90, 1)
    expect(layout.cam!.w).toBeCloseTo(53 / 160, 1)
    expect(layout.cam!.y + layout.cam!.h).toBeCloseTo(1, 2)
  })

  it('finds a camera floating away from the edges', () => {
    const cam = { x0: 100, y0: 10, x1: 150, y1: 45 }
    const layout = readStreamLayout(stream(cam), faceIn(cam))
    expect(layout.cam!.x).toBeCloseTo(100 / 160, 1)
    expect(layout.cam!.y).toBeCloseTo(10 / 90, 1)
    expect(layout.cam!.x + layout.cam!.w).toBeCloseTo(150 / 160, 1)
    expect(layout.cam!.y + layout.cam!.h).toBeCloseTo(45 / 90, 1)
  })

  it('finds a camera whose face is mostly behind a hand, where its box is beyond doubt, and not where it is not', () => {
    const box = { x0: 100, y0: 0, x1: 160, y1: 40 }
    const rarely = faceIn(box).map((f, i) => (i % 5 === 0 ? f : []))
    const cam = readStreamLayout(stream(box), rarely).cam
    expect(cam?.x).toBeCloseTo(100 / 160, 1)
    expect(cam?.y).toBe(0)
    // Seen as rarely with no box round it, it is someone passing.
    expect(readStreamLayout(stream(null), rarely)).toMatchObject({ cam: null, face: null })
  })

  it('finds none where the face is not in a box: a full-screen game with a face in it', () => {
    const cam = { x0: 60, y0: 30, x1: 100, y1: 60 }
    const layout = readStreamLayout(stream(null), faceIn(cam))
    expect(layout.cam).toBeNull()
    expect(layout.face).not.toBeNull()
  })

  it('finds none without a face, and none when the camera is the whole picture', () => {
    expect(readStreamLayout(stream(null), []).cam).toBeNull()
    const whole = { x0: 0, y0: 0, x1: 160, y1: 90 }
    expect(readStreamLayout(stream(whole), faceIn(whole)).cam).toBeNull()
  })
})
