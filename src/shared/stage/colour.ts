/**
 * The colours a cut-out speaker wears on their page, as tables a pixel at a time (Core Image's colour cube, red fastest,
 * four floats a colour). Church stages are lit pink, purple and blue; on a page of its own that reads as a camera set
 * wrong, so the light is turned back to what the same skin is under a plain lamp, and what is truly red stays red.
 */

type Rgb = [number, number, number]
type Lab = [number, number, number]

const clamp = (n: number, a = 0, b = 1): number => Math.min(b, Math.max(a, n))

function toLab([r, g, b]: Rgb): Lab {
  const [R, G, B] = [r, g, b].map((v) => (v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92))
  const f = (v: number): number => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116)
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.9505)
  const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B)
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.089)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}

function toRgb([l, a, b]: Lab): Rgb {
  const y = (l + 16) / 116
  const g = (v: number): number => (v > 0.20689 ? v ** 3 : (v - 16 / 116) / 7.787)
  const X = g(y + a / 500) * 0.9505
  const Y = g(y)
  const Z = g(y - b / 200) * 1.089
  const e = (v: number): number => clamp(v > 0.0031308 ? 1.055 * clamp(v) ** (1 / 2.4) - 0.055 : 12.92 * v)
  return [e(3.2406 * X - 1.5372 * Y - 0.4986 * Z), e(-0.9689 * X + 1.8758 * Y + 0.0415 * Z), e(0.0557 * X - 0.204 * Y + 1.057 * Z)]
}

/** The stage's light off a colour. `light` is how much of it there is on them, 0 to 1. */
function natural(c: Rgb, light: number): Rgb {
  const [l, a, b] = toLab(c)
  const chroma = Math.hypot(a, b)
  const hue = (Math.atan2(b, a) * 180) / Math.PI
  // Purple round to pink and red: where the light has pushed skin, hair and white cloth.
  const pushed = clamp((hue + 100) / 25) * clamp((46 - hue) / 22) * clamp((chroma - 2) / 6) * light
  const lit = clamp((l - 12) / 20)
  const to = 50 - clamp((chroma - 34) / 40) * 14
  let turned = hue + pushed * (to - hue) * 0.92
  let kept = chroma * (1 - pushed * (0.3 + 0.16 * clamp((chroma - 20) / 25))) * (1 - (1 - lit) * pushed * 0.45)
  // The yellow-green that light leaves in the folds of pale cloth, once the pink beside it is gone.
  const sour = clamp((turned - 70) / 14) * clamp((165 - turned) / 20) * light
  kept *= 1 - sour * 0.58
  turned -= sour * Math.max(0, turned - 62) * 0.8
  // A bright, glowing blue is never cloth: it is the screen behind, caught between their fingers.
  kept *= 1 - 0.85 * cold(c)[0] * clamp((l - 48) / 12) * clamp((chroma - 14) / 8)
  const r = (turned * Math.PI) / 180
  return toRgb([clamp(l * 1.06 + 1.5, 0, 100), kept * Math.cos(r), kept * Math.sin(r) + 1.2 * light])
}

/** A colour at the edge of them, where the wall behind shines through: what is cold in it goes. */
function edged(c: Rgb): Rgb {
  const [l, a, b] = toLab(c)
  const hue = (Math.atan2(b, a) * 180) / Math.PI
  const cold = (hue > 130 || hue < -40 ? 1 : clamp((hue - 105) / 25) + clamp((-15 - hue) / 25)) * clamp((Math.hypot(a, b) - 1) / 4)
  return toRgb([l * (1 - 0.42 * clamp(cold)), a * (1 - clamp(cold)), b * (1 - clamp(cold))])
}

/** How cold a colour is: red for the blues of a stage's screens and lights, green for a violet wall, black for skin, hair and warm cloth. */
function cold(c: Rgb): Rgb {
  const [l, a, b] = toLab(c)
  const hue = (Math.atan2(b, a) * 180) / Math.PI
  const from = hue < 0 ? hue + 360 : hue
  const chroma = Math.hypot(a, b)
  const screen = clamp((from - 130) / 25) * clamp((320 - from) / 8) * clamp((chroma - 6) / 7) * clamp((l - 14) / 14)
  // A wall under violet light, which a white shirt under it nearly matches: that is paler, and less of a colour.
  const wall = clamp((from - 312) / 8) * clamp((340 - from) / 8) * clamp((chroma - 18) / 5) * clamp((58 - l) / 6) * clamp((l - 14) / 14)
  // And the lit yellow-green tube along a screen's edge.
  const tube = clamp((from - 92) / 10) * clamp((150 - from) / 10) * clamp((chroma - 26) / 12) * clamp((l - 58) / 12)
  return [Math.max(screen, tube), wall, 0]
}

/** Black and white with a press photograph's contrast. */
function mono([r, g, b]: Rgb): Rgb {
  const v = clamp((0.25 * r + 0.62 * g + 0.13 * b - 0.055) / 0.855) ** 0.92
  const s = v < 0.5 ? 2 * v * v * 0.92 + v * 0.08 : 1 - 2 * (1 - v) ** 2
  return [s, s, s]
}

/** Lifted off a dark room: a little less colour, a little more contrast. */
function film(c: Rgb, light: number): Rgb {
  const [r, g, b] = natural(c, light)
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return [r, g, b].map((v) => clamp((y + (v - y) * 0.84 - 0.47) * 1.13 + 0.455)) as Rgb
}

/** The room behind them for a film: nearly dark, green-blue, its lamps still warm. */
function dusk([r, g, b]: Rgb): Rgb {
  const y = 0.3 * r + 0.55 * g + 0.15 * b
  const v = clamp((y - 0.1) * 1.05) ** 1.35 * 0.74
  const warm = clamp((r - b) * 2.2) * clamp((y - 0.42) * 3)
  return [clamp(v * (0.34 + 0.86 * warm)), clamp(v * (0.62 + 0.24 * warm)), clamp(v * (0.72 - 0.16 * warm))]
}

/** The light off somebody still standing on their stage: skin as skin is, and no patch of it left orange where the pink was deepest. */
function skin(c: Rgb, light: number): Rgb {
  const [l, a, b] = toLab(c)
  const chroma = Math.hypot(a, b)
  const hue = (Math.atan2(b, a) * 180) / Math.PI
  const pushed = clamp((hue + 100) / 25) * clamp((46 - hue) / 22) * clamp((chroma - 2) / 6) * light
  let turned = hue + pushed * (50 - hue) * 0.9
  const lit = clamp((l - 12) / 20)
  const eased = chroma * (1 - pushed * 0.16) * (1 - (1 - lit) * pushed * 0.4)
  let kept = eased < 25 ? eased : 25 + (eased - 25) * (1 - 0.72 * pushed)
  // The yellow-green left in the folds of pale cloth once the pink beside it is gone.
  const sour = clamp((turned - 68) / 14) * clamp((165 - turned) / 20) * light
  kept *= 1 - sour * 0.62
  turned -= sour * Math.max(0, turned - 62) * 0.8
  const r = (turned * Math.PI) / 180
  const up = clamp(l * 1.08 + 1, 0, 100)
  // The brightest of it held back a little, so a cheek in the light keeps its shape.
  return toRgb([up > 80 ? 80 + (up - 80) * 0.6 : up, kept * Math.cos(r), kept * Math.sin(r)])
}

/** The stage's own screen and lights, turned down to a deep colour of the same hue for white words to stand on. */
function deep(c: Rgb): Rgb {
  const [l, a, b] = toLab(c)
  // What is burnt out to white on a blue screen takes some of the blue back.
  const chroma = Math.hypot(a, b)
  const burnt = clamp((l - 58) / 36) * clamp((34 - chroma) / 34)
  // And what is nearly dark is a shadow, not a violet.
  const kept = 1.02 * (1 - 0.5 * clamp((34 - l) / 14))
  return toRgb([l * (0.66 - 0.06 * clamp((l - 60) / 40)), a * kept - 20 * burnt, b * kept - 11 * burnt])
}

const mix = (x: Rgb, y: Rgb, f: number): Rgb => x.map((v, i) => v + (y[i] - v) * f) as Rgb

/**
 * The stage they were filmed on and them on it, as one picture: the same colours for both, so nothing shows where one
 * stops and the other starts. Only what is burnt out to white is told apart: a screen's is turned down, a face's stays.
 */
function lit(c: Rgb, light: number): Rgb {
  return mix(skin(c, light), deep(c), cold(c)[0])
}
/** `pale` is how much of a colour still counts as burnt out: little of one at the edge of them, where a cheek may be. */
function evening(c: Rgb, light: number, pale = 34): Rgb {
  const [l, a, b] = toLab(c)
  const white = clamp((l - 56) / 26) * clamp((pale - Math.hypot(a, b)) / 12)
  return mix(skin(c, light).map((v) => v * 0.86) as Rgb, deep(c), Math.max(cold(c)[0], white))
}

export type StageColour = 'natural' | 'mono' | 'film' | 'dusk' | 'cold' | 'lit' | 'evening'

export const CUBE_SIDE = 40

export function stageCube(colour: StageColour, light: number, edge = false): Float32Array {
  const n = CUBE_SIDE
  const out = new Float32Array(n * n * n * 4)
  let i = 0
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const c: Rgb = [r / (n - 1), g / (n - 1), b / (n - 1)]
        let made: Rgb = colour === 'mono' ? mono(c) : colour === 'film' ? film(c, light) : colour === 'dusk' ? dusk(c) : colour === 'lit' ? lit(c, light) : colour === 'evening' ? evening(c, light) : colour === 'cold' ? cold(c) : natural(c, light)
        if (edge) made = colour === 'mono' ? (made.map((v) => v * 0.8) as Rgb) : colour === 'lit' ? mix(lit(c, light), evening(c, light, 14), 0.7) : edged(made)
        out[i++] = made[0]
        out[i++] = made[1]
        out[i++] = made[2]
        out[i++] = 1
      }
  return out
}
