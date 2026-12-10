import { createCanvas } from '@napi-rs/canvas'
import { describe, expect, it } from 'vitest'
import { flatPicture } from './flat'

const make = (w: number, h: number): HTMLCanvasElement => createCanvas(w, h) as unknown as HTMLCanvasElement

/** A red square in the middle of an empty picture, half see-through down its right side. */
function person(): CanvasImageSource {
  const c = createCanvas(40, 40)
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#FF0000'
  ctx.fillRect(10, 10, 10, 20)
  ctx.globalAlpha = 0.5
  ctx.fillRect(20, 10, 10, 20)
  return c as unknown as CanvasImageSource
}

describe('a picture’s outline filled with one colour', () => {
  it('keeps the shape and its soft edge and nothing of the picture, worked once for each colour', () => {
    const img = person()
    const flat = flatPicture(img, 40, 40, '#0000FF', make)
    if (!flat) throw new Error('nothing made')
    const at = (x: number, y: number): number[] =>
      [...(flat as unknown as ReturnType<typeof createCanvas>).getContext('2d').getImageData(x, y, 1, 1).data]
    expect(at(15, 20)).toEqual([0, 0, 255, 255])
    expect(at(25, 20)[0]).toBe(0)
    expect(at(25, 20)[3]).toBeGreaterThan(120)
    expect(at(25, 20)[3]).toBeLessThan(135)
    expect(at(2, 2)[3]).toBe(0)
    expect(flatPicture(img, 40, 40, '#0000FF', make)).toBe(flat)
    expect(flatPicture(img, 40, 40, '#00FF00', make)).not.toBe(flat)
  })

  it('makes nothing without a canvas to make it on', () => {
    expect(flatPicture(person(), 40, 40, '#0000FF', undefined)).toBeNull()
  })
})
