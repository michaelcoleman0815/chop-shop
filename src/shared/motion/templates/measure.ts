import { fontInfo } from '../fonts'
import { INK, KERN } from './glyph-ink'
import { ADVANCE, GLYPHS } from './glyphs'

/**
 * How wide a line of text will draw, before there is a canvas to measure it
 * on. Templates lay graphics out when the scene is built, and text is only
 * measured when it is drawn; where a layout depends on a width (chips that
 * must not overlap, a pill sized before its number counts up), this gives one
 * close enough to place by. Text still draws at its measured size; only the
 * placing uses the estimate.
 *
 * Average advances of the bundled faces, as fractions of the size, measured
 * from the files at 100 px with @napi-rs/canvas (digits as tabular layout
 * sets them: each as wide as a zero).
 */

interface Advances {
  digit: number
  upper: number
  lower: number
  punct: number
  space: number
}

const ADVANCES: Record<string, Advances> = {
  'Archivo Black': { digit: 0.667, upper: 0.769, lower: 0.615, punct: 0.333, space: 0.333 },
  'Gochi Hand': { digit: 0.568, upper: 0.557, lower: 0.468, punct: 0.333, space: 0.237 },
  'Lilita One': { digit: 0.639, upper: 0.61, lower: 0.49, punct: 0.339, space: 0.188 },
  'Montserrat Bold': { digit: 0.679, upper: 0.736, lower: 0.604, punct: 0.318, space: 0.283 },
  Anton: { digit: 0.494, upper: 0.474, lower: 0.455, punct: 0.236, space: 0.234 },
  // Weight 700; lighter weights run up to 2% narrower.
  Sora: { digit: 0.763, upper: 0.73, lower: 0.6, punct: 0.273, space: 0.21 },
  'Barlow Condensed ExtraBold': { digit: 0.46, upper: 0.478, lower: 0.425, punct: 0.241, space: 0.2 },
  'Roboto Condensed Bold': { digit: 0.505, upper: 0.572, lower: 0.45, punct: 0.264, space: 0.23 },
  // Read from the files' advance widths.
  'Inter SemiBold': { digit: 0.66, upper: 0.695, lower: 0.554, punct: 0.323, space: 0.252 },
  'Inter ExtraBold': { digit: 0.692, upper: 0.709, lower: 0.574, punct: 0.356, space: 0.219 },
  // At optical size 80, as Ali Abdaal's words are set.
  Fraunces: { digit: 0.61, upper: 0.67, lower: 0.475, punct: 0.215, space: 0.189 },
  'Fraunces SemiBold': { digit: 0.613, upper: 0.657, lower: 0.464, punct: 0.226, space: 0.173 },
  'Fraunces Bold': { digit: 0.643, upper: 0.703, lower: 0.488, punct: 0.259, space: 0.173 },
  Figtree: { digit: 0.641, upper: 0.67, lower: 0.507, punct: 0.235, space: 0.247 },
  'Figtree SemiBold': { digit: 0.645, upper: 0.68, lower: 0.52, punct: 0.255, space: 0.241 },
  'Figtree Bold': { digit: 0.648, upper: 0.686, lower: 0.528, punct: 0.268, space: 0.238 },
  'Figtree Italic': { digit: 0.641, upper: 0.67, lower: 0.511, punct: 0.236, space: 0.247 }
}

/** Where each character is in a face's advances. */
const AT = new Map([...GLYPHS].map((ch, i) => [ch, i]))

/**
 * The width a line of text draws at, in design pixels, from each character's own advance (kerning aside), so a
 * marker or a line drawn to fit a word fits it. `tracking` is the space added after each character, in pixels.
 */
export function lineWidth(text: string, family: string, size: number, tracking = 0, uppercase = false): number {
  const a = ADVANCE[fontInfo(family).family]
  if (!a) return textWidth(text, family, size, uppercase) + tracking * text.length
  let w = 0
  let n = 0
  for (const ch of uppercase ? text.toUpperCase() : text) {
    w += a[AT.get(ch) ?? 14] ?? 560
    n++
  }
  return (w * size) / 1000 + tracking * Math.max(0, n - 1)
}

/** A face's kerned pairs, read from KERN the first time they are asked for. */
const kerned = new Map<string, Map<string, number>>()
function kernsOf(family: string): Map<string, number> {
  let pairs = kerned.get(family)
  if (!pairs) {
    pairs = new Map((KERN[family] ?? '').split(' ').filter(Boolean).map((p) => [p.slice(0, 2), Number(p.slice(2))]))
    kerned.set(family, pairs)
  }
  return pairs
}

/** What a face's kerned pairs add to a line's width, in design pixels, most often less than nothing: the W and A of "ALWAYS". */
export function kerning(text: string, family: string, size: number): number {
  const pairs = kernsOf(fontInfo(family).family)
  const chars = [...text]
  return (chars.reduce((k, c, i) => k + (i > 0 ? (pairs.get(chars[i - 1] + c) ?? 0) : 0), 0) * size) / 1000
}

/**
 * Where a line's ink starts and stops, in design pixels from where it is set (its left end, as `align: 'left'` sets
 * it): its advances closed up where the face kerns a pair, less the space before its first letter's ink and after its
 * last one's, so a line is centred on what is drawn. A face without measured ink is taken as inked from end to end.
 */
export function inkSpan(text: string, family: string, size: number, tracking = 0): { left: number; right: number } {
  const face = fontInfo(family).family
  const chars = [...text]
  const width = lineWidth(text, family, size, tracking) + kerning(text, family, size)
  const ink = INK[face]
  const first = chars.findIndex((c) => c.trim())
  const last = chars.length - 1 - [...chars].reverse().findIndex((c) => c.trim())
  if (!ink || first < 0) return { left: 0, right: width }
  const at = (c: string): number => AT.get(c) ?? 14
  // Spaces at the ends draw nothing, so the ink is in from them too.
  const before = lineWidth(chars.slice(0, first).join(''), family, size, tracking) + (first > 0 ? tracking : 0)
  const after = lineWidth(chars.slice(last + 1).join(''), family, size, tracking) + (last < chars.length - 1 ? tracking : 0)
  return {
    left: before + (ink[0][at(chars[first])] * size) / 1000,
    right: width - after - (ink[1][at(chars[last])] * size) / 1000
  }
}

/** The width a line of text draws at, in design pixels, near enough to lay out by. */
export function textWidth(text: string, family: string, size: number, uppercase = false): number {
  // An unknown family draws in the fallback face, so it is measured as that.
  const a = ADVANCES[fontInfo(family).family] ?? ADVANCES.Sora
  let w = 0
  for (const ch of uppercase ? text.toUpperCase() : text) {
    if (/\d/.test(ch)) w += a.digit
    else if (ch === ' ') w += a.space
    // A capital I is a stem and little else: by the capitals' average, "ISIS." measured half as wide again.
    else if (/[.,:;'’!|I]/.test(ch)) w += a.punct
    else if (/\p{Lu}/u.test(ch)) w += a.upper
    else w += a.lower
  }
  return w * size
}
