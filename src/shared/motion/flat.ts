import type { DrawResources } from './types'

/**
 * A picture's own outline filled with one colour: someone cut out with no one in it, for a hook that asks who before
 * they are named. The picture's transparency is the shape, so it needs a cut-out (main/lift) or a transparent PNG.
 * Worked once for each picture and colour, and kept while the picture is.
 */

type Make = NonNullable<DrawResources['createCanvas']>

const flats = new WeakMap<object, Map<string, CanvasImageSource>>()

/** The filled outline, at the picture's own size; null where there is no canvas to make it on. */
export function flatPicture(
  img: CanvasImageSource,
  width: number,
  height: number,
  colour: string,
  make: Make | undefined
): CanvasImageSource | null {
  if (!make || width < 1 || height < 1) return null
  let kept = flats.get(img as object)
  if (!kept) flats.set(img as object, (kept = new Map()))
  const had = kept.get(colour)
  if (had) return had
  const canvas = make(Math.round(width), Math.round(height))
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | null
  if (!ctx) return null
  ctx.drawImage(img, 0, 0, Math.round(width), Math.round(height))
  ctx.globalCompositeOperation = 'source-in'
  ctx.fillStyle = colour
  ctx.fillRect(0, 0, Math.round(width), Math.round(height))
  kept.set(colour, canvas as unknown as CanvasImageSource)
  return canvas as unknown as CanvasImageSource
}
