import { encodeXml } from './xml'

/**
 * Captions as Premiere's own text: a clip of text for every page, on a track
 * of its own, so a word is put right in Premiere as any title is.
 *
 * Premiere keeps a title's words and face in a small binary (a FlatBuffer)
 * written as base64 in the xmeml. The one below was typed in Premiere Pro
 * 27.0.1 and read back; only its face and its words are changed here. The
 * words are its last field, so they may be any length. The face is in the
 * middle, so its name may be no longer than the one it was typed in.
 */
const TYPED =
  'fAEAAAAAAABEMyIRFAAAAAAADgAKAAQACQAAAAAACAAOAAAAZAAAAAEBXgAwABQAEAAAAAAALAAAAAAAAAAAAAAAKAAAACQAAAAgAAAAHAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPAAAACAAAAAAAGwAHAF4AAAAAAAABKAAAAAAAAAFEAAAAYAAAAAAAAAAAAAAAAAAgQQAAyEIkAAAAAgAAAEz///9Q////BAAGAAQAAAAAAAoACAAFAAYABwAKAAAAAAAAAAEAAAAEAAAAEQAAAE15cmlhZFByby1SZWd1bGFyAAAAAQAAAAwAAAAIAA4ABAAIAAgAAABkAAAAPAAAAAAANgAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAAIAAQANgAAAAIAAAAIAAAACAAAAPT////4/////P///wQABAAEAAAADwAAAFlvdXIgVGl0bGUgSGVyZQA='
const TYPED_FACE = 'MyriadPro-Regular'
const TYPED_WORDS = 'Your Title Here'

/** Ticks in a second, Premiere's smallest unit of time. */
export const PREMIERE_TICKS = 254016000000

export interface PremiereRate {
  timebase: number
  ntsc: boolean
}

/** Frames a second: 29.97 for timebase 30 with ntsc. */
export const rateFps = (r: PremiereRate): number => (r.ntsc ? (r.timebase * 1000) / 1001 : r.timebase)

/** Ticks in a frame: a whole number at every rate Premiere has. */
export const rateTick = (r: PremiereRate): number => Math.round(PREMIERE_TICKS / rateFps(r))

/** A page of captions: its words, and when it is up, in frames of the sequence. */
export interface TextPage {
  text: string
  start: number
  end: number
}

export interface TextLook {
  rate: PremiereRate
  width: number
  height: number
  /** The face by its PostScript name, at most 17 letters: one every Mac or every PC has. */
  face: string
  /** The size of the letters, in pixels of the frame. */
  px: number
  /** Where the words stand, as a share of the frame's height from its top. */
  baseline: number
}

const bytesOf = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
const base64Of = (bytes: Uint8Array): string => {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

function indexOf(bytes: Uint8Array, text: string): number {
  const want = new TextEncoder().encode(text)
  for (let i = 0; i + want.length <= bytes.length; i++) if (want.every((b, k) => bytes[i + k] === b)) return i
  throw new Error(`Premiere's text has no ${text} in it.`)
}

/** The binary Premiere keeps a title in, saying these words in this face. */
export function premiereText(words: string, face: string): Uint8Array {
  const typed = bytesOf(TYPED)
  const name = new TextEncoder().encode(face)
  if (name.length > TYPED_FACE.length) throw new Error(`${face} is too long a name for Premiere's text.`)
  const at = indexOf(typed, TYPED_FACE)
  typed.fill(0, at, at + TYPED_FACE.length)
  typed.set(name, at)
  new DataView(typed.buffer).setUint32(at - 4, name.length, true)
  const said = new TextEncoder().encode(words)
  const from = indexOf(typed, TYPED_WORDS) - 4
  // The words with a zero after them, made up to a whole four bytes.
  const tail = Math.ceil((4 + said.length + 1) / 4) * 4
  const out = new Uint8Array(from + tail)
  out.set(typed.subarray(0, from))
  out.set(said, from + 4)
  const view = new DataView(out.buffer)
  view.setUint32(from, said.length, true)
  view.setUint32(0, out.length - 12, true)
  return out
}

/** Letters' widths in Helvetica Bold and Arial Bold, which are drawn to the same widths, in thousandths of their size. */
const WIDTHS: Record<string, number> = {
  ' ': 278, '!': 333, '"': 474, '$': 556, '%': 889, '&': 722, "'": 238, '’': 278, '‘': 278, '(': 333, ')': 333, '*': 389, '+': 584,
  ',': 278, '-': 333, '.': 278, '/': 278, ':': 333, ';': 333, '?': 611, '@': 975, '—': 1000, '–': 556, '“': 500, '”': 500, '…': 1000,
  A: 722, B: 722, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 556, K: 722, L: 611, M: 833, N: 722, O: 778, P: 667,
  Q: 778, R: 722, S: 667, T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  a: 556, b: 611, c: 556, d: 611, e: 556, f: 333, g: 611, h: 611, i: 278, j: 278, k: 556, l: 278, m: 889, n: 611, o: 611, p: 611,
  q: 611, r: 389, s: 556, t: 333, u: 611, v: 556, w: 778, x: 556, y: 556, z: 500
}

/** How wide words run, in ems. A letter not in the table is taken to be as wide as a wide one. */
export const textEms = (words: string): number =>
  [...words].reduce((n, c) => n + (WIDTHS[c] ?? (/\d/.test(c) ? 556 : 722)), 0) / 1000

/** The most of the frame's width a page of captions fills before it is set smaller. */
const WIDEST = 0.88

/** When Premiere's parameters never change: before any moment there is. */
const ALWAYS = '-91445760000000000'

type Param = [name: string, value: string, opts?: { control?: number; lower?: string; upper?: string }]

/** The parameters of a title, in Premiere's own order; the nameless ones are Premiere's. */
function params(look: TextLook, scale: string): Param[] {
  const still = ',0,0,0,0,0,0'
  const point = ',0,0,0,0,0,0,5,4,0,0,0,0'
  const size = { lower: '0', upper: '4000' }
  const turn = { control: 3, lower: '-32768', upper: '32767' }
  const part = { lower: '-100', upper: '1000000000' }
  const parent = { lower: '0', upper: '20000' }
  const edge = { lower: '0', upper: '32768' }
  return [
    ['Transform', `false${still}`, { control: 11, upper: 'false' }],
    ['Position', `0.5:${look.baseline.toFixed(6)}${point}`],
    ['Scale', `${scale}${still}`, size],
    ['Horizontal Scale', `${scale}${still}`, size],
    [' ', `true${still}`],
    ['Rotation', `0.${still}`, turn],
    ['Opacity', `100.${still}`, { lower: '0', upper: '100' }],
    ['Anchor Point', `0:0${point}`],
    ['', `false${still}`, { control: 12, upper: 'false' }],
    [' ', `11.${still}`, edge],
    [' ', `11.${still}`, edge],
    ['start', `1.${still}`, part],
    ['end', `1.${still}`, part],
    [' ', `false${still}`],
    [' ', `false${still}`],
    [' ', `false${still}`],
    [' ', `false${still}`],
    ['Parent Width', `0.${still}`, parent],
    ['Parent Height', `0.${still}`, parent],
    ['Parent Rotation', `0.${still}`, turn],
    [' ', `false${still}`]
  ]
}

/**
 * A track of captions, as a <track> of xmeml named "Cutalong captions". Each
 * page is set in one line, smaller where it would run past the sides.
 * `uuid` makes a new id for each page's text.
 */
export function captionTrack(pages: TextPage[], look: TextLook, uuid: () => string, name = 'Cutalong captions'): string {
  const fps = rateFps(look.rate)
  const tick = rateTick(look.rate)
  const rate = `<rate><timebase>${look.rate.timebase}</timebase><ntsc>${look.rate.ntsc ? 'TRUE' : 'FALSE'}</ntsc></rate>`
  // Premiere starts a title an hour into itself, so it can be made longer either way.
  const inF = Math.floor(3600 * fps)
  const duration = Math.floor(43200 * fps)
  const file = (first: boolean): string =>
    first
      ? `<file id="cutalong-text"><name>Graphic</name><mediaSource>GraphicAndType</mediaSource>${rate}<timecode>${rate}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode><media><video><samplecharacteristics>${rate}<width>${look.width}</width><height>${look.height}</height><anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics></video></media></file>`
      : '<file id="cutalong-text"/>'
  const items = pages.map((page, n) => {
    const bytes = premiereText(page.text, look.face)
    // Premiere knows a title's words by this: an id of its own, ending in how long the words' binary is.
    const hash = uuid().slice(0, 28) + (bytes.length + 12).toString(16).padStart(8, '0')
    // Typed at 100, so its scale is its size in pixels.
    const scale = Math.min(look.px, (look.width * WIDEST) / Math.max(0.5, textEms(page.text))).toFixed(2)
    const length = Math.max(1, page.end - page.start)
    const parameters = params(look, scale).map(
      ([label, value, o], i) =>
        `\t\t\t<parameter authoringApp="PremierePro"><parameterid>${i + 2}</parameterid><name>${label}</name>${
          o?.control === undefined ? '' : `<ParameterControlType>${o.control}</ParameterControlType>`
        }${o?.lower === undefined ? '' : `<LowerBound>${o.lower}</LowerBound>`}${
          o?.upper === undefined ? '' : `<UpperBound>${o.upper}</UpperBound>`
        }<value>${ALWAYS},${value}</value></parameter>`
    )
    return [
      `\t<clipitem id="cutalong-text-${n + 1}">`,
      `\t\t<masterclipid>cutalong-text-master-${n + 1}</masterclipid><name>${encodeXml(page.text)}</name><enabled>TRUE</enabled>`,
      `\t\t<duration>${duration}</duration>${rate}`,
      `\t\t<start>${page.start}</start><end>${page.start + length}</end><in>${inF}</in><out>${inF + length}</out>`,
      `\t\t<pproTicksIn>${inF * tick}</pproTicksIn><pproTicksOut>${(inF + length) * tick}</pproTicksOut>`,
      '\t\t<alphatype>straight</alphatype><pixelaspectratio>square</pixelaspectratio><anamorphic>FALSE</anamorphic>',
      `\t\t${file(n === 0)}`,
      `\t\t<filter><effect><name>${encodeXml(page.text)}</name><effectid>GraphicAndType</effectid><effectcategory>graphic</effectcategory><effecttype>filter</effecttype><mediatype>video</mediatype><pproBypass>false</pproBypass>`,
      `\t\t\t<parameter authoringApp="PremierePro"><parameterid>1</parameterid><name>Source Text</name><hash>${hash}</hash><value>${base64Of(bytes)}</value></parameter>`,
      ...parameters,
      '\t\t</effect></filter>',
      '\t</clipitem>'
    ].join('\n')
  })
  return [`<track MZ.TrackName="${encodeXml(name)}">`, ...items, '\t<enabled>TRUE</enabled>', '\t<locked>FALSE</locked>', '</track>'].join('\n')
}
