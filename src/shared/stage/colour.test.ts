import { describe, expect, it } from 'vitest'
import { CUBE_SIDE, stageCube, type StageColour } from './colour'

/** A colour as a table hands it back, to the nearest cell. */
function through(colour: StageColour, rgb: [number, number, number], light = 1): number[] {
  const n = CUBE_SIDE
  const [r, g, b] = rgb.map((v) => Math.round(v * (n - 1)))
  const i = (b * n * n + g * n + r) * 4
  return [...stageCube(colour, light).slice(i, i + 3)]
}

describe('the colours a cut-out speaker wears', () => {
  it('turns pink-lit skin back to skin', () => {
    const [r, g, b] = through('natural', [0.85, 0.5, 0.65])
    expect(r).toBeGreaterThan(g)
    expect(g).toBeGreaterThan(b)
  })

  it('leaves black, white and plain skin about as they were', () => {
    expect(Math.max(...through('natural', [0.02, 0.02, 0.02]))).toBeLessThan(0.1)
    expect(Math.min(...through('natural', [0.97, 0.97, 0.97]))).toBeGreaterThan(0.9)
    const skin = through('natural', [0.8, 0.6, 0.48])
    expect(Math.abs(skin[0] - 0.8)).toBeLessThan(0.12)
  })

  it('takes black and white as black and white', () => {
    const [r, g, b] = through('mono', [0.8, 0.3, 0.4])
    expect(r).toBe(g)
    expect(g).toBe(b)
  })

  it('calls a stage screen cold, and skin, hair and warm cloth not', () => {
    expect(through('cold', [0.35, 0.85, 0.92])[0]).toBeGreaterThan(0.9)
    expect(through('cold', [0.35, 0.45, 0.7])[0]).toBeGreaterThan(0.8)
    // A violet post beside the screen, and grey hair and a white shirt under the same light.
    expect(through('cold', [0.537, 0.38, 0.51])[1]).toBeGreaterThan(0.6)
    for (const warm of [[0.443, 0.278, 0.341], [0.71, 0.59, 0.65], [0.78, 0.66, 0.75], [0.85, 0.55, 0.6], [0.2, 0.1, 0.1], [0.7, 0.62, 0.55], [0.5, 0.5, 0.5]] as [number, number, number][]) expect(Math.max(...through('cold', warm)), String(warm)).toBeLessThan(0.1)
  })
})

describe('somebody on the stage they were filmed on', () => {
  const light = ([r, g, b]: number[]): number => 0.2126 * r + 0.7152 * g + 0.0722 * b

  it('has the same colours as the stage behind them, so no edge shows between the two', () => {
    // The screen, in light and shade, as it is over their shoulder and as it is caught at the edge of their hair.
    for (const c of [[0.2, 0.8, 0.82], [0.1, 0.45, 0.6], [0.35, 0.9, 0.9]] as [number, number, number][]) {
      const them = through('lit', c)
      through('evening', c).forEach((v, i) => expect(Math.abs(v - them[i]), String(c)).toBeLessThan(0.08))
    }
  })

  it('turns a burnt-out screen down for white words, and leaves a face its light', () => {
    expect(light(through('evening', [0.95, 1, 1]))).toBeLessThan(0.62)
    expect(light(through('lit', [1, 0.82, 0.8]))).toBeGreaterThan(0.75)
  })

  it('takes the stage’s pink off their skin', () => {
    const [r, g, b] = through('lit', [0.85, 0.5, 0.65])
    expect(r).toBeGreaterThan(g)
    expect(g).toBeGreaterThan(b)
  })
})
