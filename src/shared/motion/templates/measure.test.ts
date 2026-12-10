import { describe, expect, it } from 'vitest'
import { INK } from './glyph-ink'
import { ADVANCE } from './glyphs'
import { inkSpan, lineWidth } from './measure'

describe('where a line’s ink is', () => {
  it('is in from its advances by its end letters’ side spaces', () => {
    const w = lineWidth('HH', 'Inter ExtraBold', 100)
    const ink = inkSpan('HH', 'Inter ExtraBold', 100)
    expect(ink.left).toBeGreaterThan(2)
    expect(ink.right).toBeLessThan(w - 2)
    // An H is as far in at each side, near enough.
    expect(Math.abs(ink.left - (w - ink.right))).toBeLessThan(1.5)
    // Spaces at the ends draw nothing.
    const spaced = inkSpan('  HH ', 'Inter ExtraBold', 100)
    expect(spaced.left).toBeCloseTo(lineWidth('  ', 'Inter ExtraBold', 100) + ink.left, 5)
    expect(spaced.right).toBeCloseTo(lineWidth('  HH', 'Inter ExtraBold', 100) - (w - ink.right), 5)
  })

  it('closes up a pair the face kerns, as a T over a w', () => {
    const apart = lineWidth('Tw', 'Inter ExtraBold', 100)
    expect(inkSpan('Tw', 'Inter ExtraBold', 100).right).toBeLessThan(apart - 5)
    // Gochi Hand kerns nothing.
    const hand = inkSpan('Tw', 'Gochi Hand', 100)
    expect(hand.right - inkSpan('T', 'Gochi Hand', 100).left).toBeGreaterThan(lineWidth('Tw', 'Gochi Hand', 100) - 20)
  })

  it('is measured for every face with measured advances', () => {
    expect(Object.keys(INK).sort()).toEqual(Object.keys(ADVANCE).sort())
  })
})
