import { dirname, basename, normalize } from 'path'
import { describe, expect, it } from 'vitest'
import { cutoutPathFor, keepsLift } from './lift'

describe('a lifted picture', () => {
  it('is kept when the Mac took a background away, and not when it kept the whole picture or a speck', () => {
    // Two phones off a white spec sheet kept about half of it.
    expect(keepsLift({ width: 614, height: 354, kept: 0.53, lifted: true })).toBe(true)
    // A scene with no background to take away is not a product.
    expect(keepsLift({ width: 1920, height: 1080, kept: 0.97, lifted: true })).toBe(false)
    expect(keepsLift({ width: 20, height: 20, kept: 0.002, lifted: true })).toBe(false)
    // A product page's own cut-out, only trimmed, is kept as it is, however much it fills.
    expect(keepsLift({ width: 614, height: 354, kept: 0.9, lifted: false })).toBe(true)
    expect(keepsLift({ width: 0, height: 354, kept: 0.5, lifted: false })).toBe(false)
  })

  it('is kept in the app’s own folder under the picture’s name, never beside a picture of the person’s own', () => {
    const kept = cutoutPathFor('/Users/me/Documents/Raw/ram.jpg', '/app/cutouts')
    expect(dirname(kept)).toBe(normalize('/app/cutouts'))
    expect(basename(kept)).toMatch(/^ram-[0-9a-f]{8}-cutout\.png$/)
    expect(cutoutPathFor('/Users/me/Desktop/ram.jpg', '/app/cutouts')).not.toBe(kept)
  })
})
