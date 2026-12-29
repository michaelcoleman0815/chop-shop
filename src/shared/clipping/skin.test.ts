import { describe, expect, it } from 'vitest'
import { lookMatrix, throughMatrix, type Look } from '../edit/look'
import { lightOff, skinOf, type SkinReading } from './skin'

const face = (r: number, g: number, b: number): SkinReading => ({ r, g, b })
const five = (s: SkinReading): SkinReading[] => Array.from({ length: 5 }, () => s)

/** A reading as the look leaves it. */
function through(s: SkinReading, look: Look): SkinReading {
  const [r, g, b] = throughMatrix(lookMatrix(look), [s.r, s.g, s.b])
  return { r, g, b }
}

describe('the stage’s light on a face', () => {
  it('leaves a face in natural colour alone, whatever its shade', () => {
    expect(lightOff(five(face(0.85, 0.66, 0.55)))).toBeNull()
    expect(lightOff(five(face(0.42, 0.28, 0.2)))).toBeNull()
  })

  it('takes a pink light off, towards green, and never far', () => {
    const pink = face(0.8, 0.51, 0.47)
    const look = lightOff(five(pink))!
    expect(look.tint).toBeLessThan(-0.3)
    expect(look.tint).toBeGreaterThanOrEqual(-0.4)
    const after = through(pink, look)
    expect(after.g / after.r).toBeGreaterThan(0.665)
    expect(after.g / after.r).toBeLessThan(0.7)
    // A stage lit magenta stops at the most the walls can take.
    expect(lightOff(five(face(0.9, 0.35, 0.33)))!.tint).toBe(-0.4)
  })

  it('warms a face lit blue', () => {
    const look = lightOff(five(face(0.6, 0.45, 0.52)))!
    expect(look.temperature).toBeGreaterThan(0.1)
    expect(look.temperature).toBeLessThanOrEqual(0.3)
  })

  it('says nothing from a face burnt out, in the dark or hardly seen', () => {
    expect(lightOff(five(face(1, 0.6, 0.6)))).toBeNull()
    expect(lightOff(five(face(0.1, 0.05, 0.05)))).toBeNull()
    expect(lightOff([face(0.8, 0.5, 0.45)])).toBeNull()
  })

  it('reads the skin past the eyes, the beard and the shine', () => {
    const px = [
      ...Array.from({ length: 30 }, () => [20, 15, 15]),
      ...Array.from({ length: 50 }, () => [200, 130, 110]),
      ...Array.from({ length: 20 }, () => [255, 255, 255])
    ].flat()
    const s = skinOf(Uint8Array.from(px))!
    expect(s.r).toBeCloseTo(200 / 255, 2)
    expect(s.g / s.r).toBeCloseTo(0.65, 2)
    expect(skinOf(new Uint8Array(0))).toBeNull()
  })
})
