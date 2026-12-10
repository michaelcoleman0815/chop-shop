import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() } }))

import { facesOf, screenEvery } from './screen-read'

describe('screenEvery', () => {
  it('reads a Short already cut every half second, so each of its cuts a second or two apart has a reading of its own', () => {
    // The owner’s own cut of the news Short: 56 s, its framing changing every 1.3 to 4 s.
    expect(screenEvery(56)).toBe(0.5)
    expect(screenEvery(120)).toBe(0.5)
  })

  it('reads a longer recording sparser, so it is still read in seconds', () => {
    expect(screenEvery(121)).toBe(2)
    expect(screenEvery(600)).toBe(2)
    expect(screenEvery(1800)).toBe(5)
    expect(screenEvery(3600)).toBe(10)
  })
})

describe('facesOf', () => {
  it('keeps each reading’s faces at its own moment, half a second apart', () => {
    const raw = [0, 0.5, 1].map((t) => ({ t, lines: [], windows: [], faces: [{ x: 0.3, y: 0.2 + t / 10, w: 0.4, h: 0.25 }] }))
    const read = facesOf(raw as never, 0.5)
    expect(read?.everySec).toBe(0.5)
    expect(read?.samples.map((s) => s.t)).toEqual([0, 0.5, 1])
    expect(read?.samples[1].faces[0][1]).toBeCloseTo(0.25)
  })
})
