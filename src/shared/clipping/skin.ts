import type { Look } from '../edit/look'

/**
 * The stage's light taken off the speaker's face. Churches light their stages pink, purple and blue, and a clip cut
 * straight from that reads as a camera set wrong: 59 of the 60 sermon clips measured are in natural colour. Skin of
 * any shade keeps close proportions of red, green and blue in white light, so what a face is short of says what the
 * light added; the look then gives back only that, and never far, so a warm room stays a warm room.
 */

/** A face in one frame: the average of its skin, each channel 0 to 1 as encoded. */
export interface SkinReading {
  r: number
  g: number
  b: number
}

/** Green against red below this is a pink or purple light: faces in the reference clips sit at 0.65 to 0.70. */
const PINK_BELOW = 0.66
/** Where a pink face is brought to. */
const GREEN_TO_RED = 0.685
/** Blue this close to green is a blue or purple light: skin always has less blue than green. */
const BLUE_NEAR_GREEN = 0.95
const BLUE_TO_GREEN = 0.86
/** As far as the look goes: past these the walls and the clothes turn before the face comes right. */
const MOST_TINT = 0.4
const MOST_WARMTH = 0.3
/** Less than this doesn't show. */
const LEAST = 0.08

const middle = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

const hundredths = (n: number): number => Math.round(n * 100) / 100

/**
 * What takes the light off, from the speaker's face in a handful of frames; null where the face is already in
 * natural colour, or was not seen well enough to say.
 */
export function lightOff(readings: SkinReading[]): Look | null {
  // A face burnt out or in the dark says nothing about the light on it.
  const seen = readings.filter((s) => s.r > 0.2 && s.r < 0.97 && s.g > 0.08)
  if (seen.length < 3) return null
  const green = middle(seen.map((s) => s.g / s.r))
  const blue = middle(seen.map((s) => s.b / s.g))
  const look: Look = {}
  if (green < PINK_BELOW) {
    // How far the look's tint has to go for that much more green against red (edit/look lookMatrix).
    const more = GREEN_TO_RED / green
    const tint = Math.max(-MOST_TINT, (1 - more) / (0.08 + 0.03 * more))
    if (tint < -LEAST) look.tint = hundredths(tint)
  }
  // What the tint leaves of the blue, which it takes down against the green.
  const left = blue * ((1 + 0.03 * (look.tint ?? 0)) / (1 - 0.08 * (look.tint ?? 0)))
  if (left > BLUE_NEAR_GREEN) {
    const less = BLUE_TO_GREEN / left
    const warmth = Math.min(MOST_WARMTH, (1 - less) / (0.12 + 0.02 * less))
    if (warmth > LEAST) look.temperature = hundredths(warmth)
  }
  return Object.keys(look).length > 0 ? look : null
}

/**
 * A face's skin from its pixels, as rows of r, g, b bytes: the middle of what is there, so a beard, the eyes and a
 * shine on the forehead don't count. Null where nothing is left.
 */
export function skinOf(rgb: Uint8Array): SkinReading | null {
  const px: { r: number; g: number; b: number; y: number }[] = []
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    const [r, g, b] = [rgb[i] / 255, rgb[i + 1] / 255, rgb[i + 2] / 255]
    px.push({ r, g, b, y: 0.2126 * r + 0.7152 * g + 0.0722 * b })
  }
  px.sort((a, b) => a.y - b.y)
  const kept = px.slice(Math.floor(px.length * 0.3), Math.ceil(px.length * 0.8))
  if (kept.length === 0) return null
  const mean = (of: (p: (typeof kept)[number]) => number): number => kept.reduce((n, p) => n + of(p), 0) / kept.length
  return { r: mean((p) => p.r), g: mean((p) => p.g), b: mean((p) => p.b) }
}
