import { describe, expect, it } from 'vitest'
import { normaliseClips } from './clip-shape'

/** Twelve sentences of four words, half a second a word. */
const words = Array.from({ length: 48 }, (_, i) => ({
  text: i % 4 === 3 ? `w${i}.` : `w${i}`,
  startSec: i * 0.5,
  endSec: i * 0.5 + 0.4
}))
const clip = { startSec: 0, endSec: 24, title: 'A story', hook: '', reason: '', score: 90 }

describe('stretches a picked clip leaves out', () => {
  it('moves each onto the words it holds', () => {
    const [c] = normaliseClips([{ ...clip, skips: [{ startSec: 7.9, endSec: 12.05 }] }], words, 30)
    expect(c.skips).toEqual([{ startSec: 8, endSec: 11.9 }])
  })

  it('never takes the clip’s first or last word, a blink, or the same stretch twice', () => {
    const of = (skips: { startSec: number; endSec: number }[]) => normaliseClips([{ ...clip, skips }], words, 30)[0].skips
    expect(of([{ startSec: -1, endSec: 4 }])![0].startSec).toBe(0.5)
    expect(of([{ startSec: 20, endSec: 40 }])![0].endSec).toBeLessThan(23.5)
    expect(of([{ startSec: 8, endSec: 9 }])).toBeUndefined()
    expect(of([{ startSec: 4, endSec: 10 }, { startSec: 6, endSec: 12 }])).toHaveLength(1)
    expect(of([])).toBeUndefined()
  })
})
