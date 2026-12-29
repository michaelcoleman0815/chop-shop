import type { ResolvedWord } from '../edit/resolve'
import { hierarchyPages, importance, type BodyGrid, type FaceSample } from '../motion/captions'
import { keys as keyed } from '../motion/anim'
import { kerning, lineWidth } from '../motion/templates/measure'
import type { Layer, TextLayer } from '../motion/types'
import { PAGE, STAGES, type StageId } from './styles'

/**
 * The words on a speaker's page (stage/styles). Each page sets them its own way, and in all of them a word comes on the
 * moment it is said and the page clears where the sentence does, as the clips they are after do. Only words that were
 * said are ever set. Nothing goes over the speaker's face: the big word goes behind their head, the small ones beside it.
 *
 * Laid out in page pixels, 1080 by 1920, and scaled with the frame.
 */

export interface StageWords {
  words: ResolvedWord[]
  duration: number
  /** The words they lean on, by id. */
  keys: string[]
  /** The speaker's face on the page through the clip, on the output's clock. */
  faces?: FaceSample[]
}

interface Face {
  family: string
  /** A capital's height, to the size. */
  cap: number
  weight?: number
}

const HEROS: Face = { family: 'TeXGyreHeros-Bold', cap: 0.722 }
const ANTON: Face = { family: 'Anton', cap: 0.86 }
const CINZEL: Face = { family: 'Cinzel', cap: 0.7, weight: 900 }
const ITALIC: Face = { family: 'Instrument Serif Italic', cap: 0.72 }
const SERIF: Face = { family: 'Instrument Serif', cap: 0.72 }

/** How long a page stays once its last word is out, when nothing follows it. */
const HOLD = 1.1
/** A gap to the next page shorter than this is held through, so the page is never bare between two of them. */
const BRIDGE = 1.6

const letters = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, '')
/** A word as a poster sets it: capitals, with no comma or full stop hanging off it. */
const bare = (text: string): string => text.trim().replace(/^["'“”‘(]+|["”)]+$/g, '').replace(/[.,;:…—–-]+$/u, '').toUpperCase()

/** As it is drawn, with its pairs closed up: left out, "ALWAYS" is followed by a gap twice as wide as the one before it. */
const widthOf = (text: string, face: Face, size: number, tracking = 0): number => lineWidth(text, face.family, size, tracking) + kerning(text, face.family, size)

interface Page {
  words: ResolvedWord[]
  start: number
  end: number
}

/** A page up for less than this, in seconds, is gone before it is read. */
const TOO_SHORT = 0.24

/** The pages with when each is up: from its first word until the next one's, or a beat after its last. */
function timed(pages: ResolvedWord[][], duration: number, bridge = BRIDGE): Page[] {
  return pages.map((words, i) => {
    const next = pages[i + 1]?.[0].outStart ?? Infinity
    const said = words[words.length - 1].outEnd
    return {
      words,
      // Up with the first frame only when its first word is as good as said: never before they open their mouth.
      start: i === 0 && words[0].outStart < 0.034 ? 0 : words[0].outStart,
      end: Math.min(duration, next - said <= bridge ? next : said + Math.min(HOLD, bridge))
    }
  })
}

/** When a word shows: as it is said, the page's first one with the page. */
const showsAt = (page: Page, i: number): number => (i === 0 ? page.start : Math.max(page.start, page.words[i].outStart))

interface Head {
  left: number
  right: number
  /** The top of the hair. */
  top: number
  /** The middle of the face. */
  middle: number
}

/** The room the speaker's head takes while a page is up. */
function headOver(faces: FaceSample[] | undefined, start: number, end: number, usual: Head): Head {
  const seen = (faces ?? []).filter((s) => s.t >= start - 0.1 && s.t <= end + 0.1).flatMap((s) => s.faces)
  if (seen.length === 0) return usual
  // Where their hair really starts, when the frame says; else as high as a head goes over a face.
  const hair = (faces ?? [])
    .filter((s) => s.body && s.faces.length > 0 && s.t >= start - 0.1 && s.t <= end + 0.1)
    .map((s) => hairTop(s.body!, s.faces[0]))
    .filter((y): y is number => y !== null)
  const boxes = seen.map((f) => {
    const h = f.h * PAGE.height
    const cx = (f.x + f.w / 2) * PAGE.width
    return { left: cx - h * 0.92, right: cx + h * 0.92, top: f.y * PAGE.height - h * 0.52, middle: (f.y + f.h / 2) * PAGE.height }
  })
  const tops = (hair.length ? hair : boxes.map((b) => b.top)).sort((a, b) => a - b)
  return {
    left: Math.min(...boxes.map((b) => b.left)),
    right: Math.max(...boxes.map((b) => b.right)),
    // The usual top, not the one frame they looked up in.
    top: tops[Math.floor(tops.length * 0.35)],
    middle: boxes.map((b) => b.middle).sort((a, b) => a - b)[Math.floor(boxes.length / 2)]
  }
}

/** How much of a cell has to be them for it to count. */
const THEIRS = 60

function hairTop(body: BodyGrid, face: { x: number; w: number; h: number }): number | null {
  const mid = (face.x + face.w / 2) * body.cols
  const half = Math.max(1, face.w * body.cols * 0.3)
  for (let row = 0; row < body.rows; row++)
    for (let col = Math.max(0, Math.floor(mid - half)); col <= Math.min(body.cols - 1, Math.ceil(mid + half)); col++)
      if (body.on[row * body.cols + col] > THEIRS) return (row * PAGE.height) / body.rows
  return null
}

/** What stays clear of the speaker all the while a page is up: how far in from each side, a row of cells at a time. */
interface Clear {
  /** A row's height. */
  cell: number
  left: number[]
  right: number[]
}

function clearOver(faces: FaceSample[] | undefined, start: number, end: number): Clear | null {
  // A hand is somewhere else a sixth of a second later, so a little either side counts too.
  const bodies = (faces ?? []).flatMap((s) => (s.body && s.t >= start - 0.18 && s.t <= end + 0.18 ? [s.body] : []))
  if (bodies.length === 0) return null
  const { cols, rows } = bodies[0]
  const wide = PAGE.width / cols
  const left = new Array<number>(rows).fill(PAGE.width)
  const right = new Array<number>(rows).fill(0)
  for (const b of bodies)
    for (let row = 0; row < rows; row++) {
      let a = 0
      while (a < cols && b.on[row * cols + a] <= THEIRS) a++
      if (a === cols) continue
      let z = cols - 1
      while (b.on[row * cols + z] <= THEIRS) z--
      left[row] = Math.min(left[row], a * wide)
      right[row] = Math.max(right[row], (z + 1) * wide)
    }
  return { cell: PAGE.height / rows, left, right }
}

interface Setting {
  x: number
  /** The baseline. */
  y: number
  size: number
  face: Face
  color: string
  start: number
  end: number
  tracking?: number
  /** Taller than the face is drawn. */
  stretch?: number
  behind?: boolean
  /** Lands from this much of its size over this many seconds; at once when absent. */
  land?: { from: number; over: number; past?: number }
  /** Comes up out of the dark over this long. */
  glow?: number
  /** Leans, in degrees. */
  tilt?: number
  align?: 'left' | 'center'
  shade?: number
}

function set(text: string, s: Setting): TextLayer {
  const land = s.land
  return {
    kind: 'text',
    start: s.start,
    end: s.end,
    text,
    font: { family: s.face.family, size: s.size, ...(s.face.weight ? { weight: s.face.weight } : {}), ...(s.tracking ? { tracking: s.tracking } : {}) },
    fill: s.color,
    align: s.align ?? 'left',
    valign: 'baseline',
    transform: {
      x: s.x,
      y: s.y,
      // Round the middle of its capitals, so it lands where it stays.
      ...(land || s.tilt ? { anchorY: -(s.size * s.face.cap) / 2, y: s.y - (s.size * s.face.cap * (s.stretch ?? 1)) / 2 } : {}),
      ...(s.stretch && s.stretch !== 1 ? { scaleY: s.stretch } : {}),
      ...(land ? { scale: land.past ? keyed([0, land.from, 'out-quad'], [land.over * 0.6, land.past, 'in-out-quad'], [land.over, 1]) : keyed([0, land.from, 'out-cubic'], [land.over, 1]) } : {}),
      ...(s.tilt ? { rotation: s.tilt } : {}),
      ...(s.glow ? { opacity: keyed([0, 0.45, 'linear'], [s.glow, 1]) } : {})
    },
    ...(s.shade ? { effects: { shadow: { color: `rgba(0,0,0,${s.shade})`, blur: 18, x: 0, y: 3 } } } : {}),
    ...(s.behind ? { behind: true } : {})
  } as TextLayer
}

/** Lines no wider than `room`, each word kept whole; null where one word alone is wider. */
function wrap(texts: string[], face: Face, size: number, room: number, tracking: number): number[][] | null {
  const lines: number[][] = []
  for (let i = 0; i < texts.length; i++) {
    if (widthOf(texts[i], face, size, tracking) > room) return null
    const last = lines[lines.length - 1]
    if (last && widthOf([...last, i].map((n) => texts[n]).join(' '), face, size, tracking) <= room) last.push(i)
    else lines.push([i])
  }
  return lines
}

/** Content words that say little by themselves: never what a page is about unless they were leaned on. */
const SLIGHT = new Set('said say says saying know knows see things thing going come comes back make makes telling tell always never every when that this there these those because want wants need look something about thats its hes shes youre theyre im ive youve youll weve dont cant wont didnt isnt lets theres whats gonna'.split(' '))

/** What a page is about, set big: the words leaned on, on one line or one under another; null on a page about none of its words. */
function bigOf(words: ResolvedWord[], leant: Set<string>, longest: number): { from: number; to: number; lines: number[][] } | null {
  const best = { from: 0, to: 0, score: 0.95 }
  words.forEach((w, i) => {
    const key = leant.has(w.id)
    const text = letters(w.text)
    if (!key && SLIGHT.has(text.toLowerCase())) return
    const score = importance(w.text, i === 0) + (key ? 3 : 0) - Math.max(0, text.length - 11) * 0.2 + i * 0.01
    if (score > best.score) Object.assign(best, { from: i, to: i + 1, score })
  })
  if (best.to === 0) return null
  // "ONE WORD", "HEART ATTACK": the rest of a run they leaned on goes big with it, under it when it is too long beside it.
  const size = (from: number, to: number): number => letters(words.slice(from, to).map((w) => w.text).join('')).length
  while (leant.has(words[best.to]?.id) && best.to - best.from < 3 && size(best.from, best.to + 1) <= 15) best.to++
  while (leant.has(words[best.from - 1]?.id) && best.to - best.from < 3 && size(best.from - 1, best.to) <= 15) best.from--
  const all = Array.from({ length: best.to - best.from }, (_, i) => best.from + i)
  if (size(best.from, best.to) <= longest || all.length === 1) return { from: best.from, to: best.to, lines: [all] }
  // Two lines as near the same length as they come.
  let at = 1
  for (let i = 1; i < all.length; i++) if (Math.abs(size(best.from, best.from + i) * 2 - size(best.from, best.to)) < Math.abs(size(best.from, best.from + at) * 2 - size(best.from, best.to))) at = i
  return { from: best.from, to: best.to, lines: [all.slice(0, at), all.slice(at)] }
}

interface PosterLook {
  big: Face
  bigColor: string
  bigTracking: number
  /** The tallest the big word is stretched, and the biggest it is set. */
  stretch: number
  most: number
  small: Face
  smallSize: number
  smallTracking: number
  /** From one line to the next, to the size. */
  leading: number
  smallColor: string
  keyColor: string
  /** The most words on a page, and in a run set big. */
  words: number
  run: number
  /** The top of the page's words. */
  top: number
  usual: Head
  /** How the big word lands, where it does: on a real picture it comes on where it stays. */
  land?: { from: number; over: number }
  /** The least the big word is squashed to go in over their head. */
  squat?: number
  /** How dark a shadow the small words have, where they cross the picture. */
  shade?: number
  /** A word they leaned on, set over and over behind them in this. */
  faint?: string
  /** The page's other colours, which it turns over to for a thought at a time. */
  turned?: { ground: string; ink: string; faint: string }
}

const WALL: PosterLook = {
  big: HEROS,
  bigColor: '#FFFFFF',
  bigTracking: -0.052,
  stretch: 1.3,
  squat: 0.62,
  most: 430,
  small: HEROS,
  smallSize: 76,
  smallTracking: -0.034,
  leading: 1.06,
  smallColor: '#FFFFFF',
  keyColor: '#FFE2A0',
  words: 6,
  run: 6,
  shade: 0.5,
  top: 112,
  usual: { left: 330, right: 760, top: 350, middle: 560 }
}

const POSTER: PosterLook = {
  big: ANTON,
  bigColor: '#F6EFE2',
  bigTracking: -0.008,
  stretch: 1.3,
  most: 640,
  small: ANTON,
  smallSize: 92,
  smallTracking: 0,
  leading: 1.14,
  smallColor: '#F6EFE2',
  keyColor: '#F6EFE2',
  words: 5,
  run: 7,
  land: { from: 1.24, over: 0.14 },
  faint: '#D23420',
  turned: { ground: '#F6EFE2', ink: '#E23A24', faint: '#EFDCCB' },
  top: 130,
  usual: { left: 330, right: 750, top: 690, middle: 930 }
}

const MARGIN = 56

/** Words set small in a column: how they break, at what size, and how far down they reach. */
interface Column {
  lines: number[][]
  size: number
  height: number
}

/** A column with its place on the page. */
type Placed = Column & { x: number; y: number }

function column(texts: string[], look: PosterLook, room: number, most: number): Column | null {
  if (texts.length === 0) return { lines: [], size: look.smallSize, height: 0 }
  for (const s of [1, 0.9, 0.8, 0.7]) {
    const size = look.smallSize * s
    const lines = wrap(texts, look.small, size, room, look.smallTracking * size)
    if (lines && lines.length <= most) return { lines, size, height: lines.length * size * look.leading }
  }
  return null
}

/** The lowest a page's words go: under it is where an app's own buttons and captions are. */
const LOWEST = 1330
/** Between the words and the speaker. */
const APART = 26

/** Small words beside the speaker, only ever where the page is clear of them the whole time: as big as fits, as near `around` as it goes. */
function beside(texts: string[], look: PosterLook, side: 'left' | 'right', clear: Clear | null, head: Head, around: number, from: number, least = 0.79): Placed | null {
  if (texts.length === 0) return null
  const edge = (y: number, h: number): number => {
    if (!clear) return side === 'left' ? head.left : head.right
    const rows = clear[side].slice(Math.max(0, Math.floor((y - 12) / clear.cell)), Math.ceil((y + h + 12) / clear.cell))
    return side === 'left' ? Math.min(...rows) : Math.max(...rows)
  }
  for (let s = 1; s >= least - 1e-6; s -= 0.07) {
    const size = look.smallSize * s
    let best: (Column & { x: number; y: number }) | null = null
    let cost = Infinity
    for (let y = from; y < LOWEST - size; y += 20) {
      for (let count = 1; count <= Math.min(6, texts.length); count++) {
        const height = count * size * look.leading
        if (y + height > LOWEST) break
        const e = edge(y, height)
        const room = side === 'left' ? e - APART - MARGIN : PAGE.width - MARGIN - e - APART
        const lines = room > 90 ? wrap(texts, look.small, size, Math.min(room, 420), look.smallTracking * size) : null
        if (!lines || lines.length > count) continue
        const c = Math.abs(y + height / 2 - around) + lines.length * 14
        if (c < cost) {
          cost = c
          best = { lines, size, height, x: side === 'left' ? MARGIN : e + APART, y }
        }
        break
      }
    }
    if (best) return best
  }
  return null
}

/** The word on a page over and over down it behind them, the rows drifting past each other. */
function wallOf(text: string, look: PosterLook, s: { faint: string; at: number; end: number; below: number }): Layer[] {
  const out: Layer[] = []
  const size = 330
  const step = size * look.big.cap + 34
  const one = widthOf(`${text} `, look.big, size, look.bigTracking * size)
  const line = `${text} `.repeat(Math.ceil((PAGE.width * 1.6) / one) + 1).trim()
  const long = Math.max(0.5, s.end - s.at)
  for (let row = 0, y = s.below + step; y < PAGE.height + step; row++, y += step) {
    const slide = 36 * long
    const from = row % 2 ? -one : -one * 0.4
    out.push({
      ...set(line, { x: 0, y, size, face: look.big, color: s.faint, tracking: look.bigTracking * size, start: s.at + row * 0.034, end: s.end, behind: true }),
      transform: { x: keyed([0, from, 'linear'], [long, from + (row % 2 ? slide : -slide)]), y }
    } as Layer)
  }
  return out
}

/** The least time a page keeps its colour, and the longest it waits for a sentence to end before a comma will do. */
const KEEPS = 4
const WAITS = 6

/** Which pages the poster turns over on. A colour is kept for a whole thought: one that turns with every word that lands is a strobe. */
function turnsOf(pages: Page[], duration: number): number[] {
  const turns: number[] = []
  let last = 0
  pages.forEach((p, i) => {
    const before = pages[i - 1]?.words.at(-1)?.text ?? ''
    const kept = p.start - last
    const ended = /[.!?]["”’)]*$/u.test(before) ? kept >= KEEPS : /[,;:]["”’)]*$/u.test(before) && kept >= WAITS
    if (!ended || duration - p.start < KEEPS / 2) return
    turns.push(i)
    last = p.start
  })
  return turns
}

/** A page about none of its words in particular: all of them the same size over the speaker's head, line after line across the page. */
function evenPage(page: Page, n: number, look: PosterLook, head: Head): Layer[] {
  const texts = page.words.map((w) => bare(w.text))
  const room = PAGE.width - MARGIN * 2
  const foot = head.top + 24
  let size = Math.min(look.smallSize * 2.5, 190)
  let lines: number[][] | null = null
  for (; size > look.smallSize; size -= 6) {
    lines = wrap(texts, look.small, size, room, look.smallTracking * size)
    if (lines && lines.length <= 3 && lines.length * size * 0.92 <= foot - look.top) break
  }
  if (!lines) return []
  const tracking = look.smallTracking * size
  const wide = lines.map((line) => widthOf(line.map((i) => texts[i]).join(' '), look.small, size, tracking))
  const top = foot - lines.length * size * 0.92
  return lines.flatMap((line, row) => {
    const slack = room - wide[row]
    // Stepping across the page, one way and then the other.
    const share = lines.length === 1 ? (n % 2 ? 1 : 0) : (n % 2 ? lines.length - 1 - row : row) / (lines.length - 1)
    let x = MARGIN + slack * share
    return line.map((i) => {
      const at = x
      x += widthOf(`${texts[i]} `, look.small, size, tracking) + tracking
      return set(texts[i], { x: at, y: top + size * look.small.cap + row * size * 0.92, size, face: look.small, tracking, color: look.smallColor, start: showsAt(page, i), end: page.end, behind: true, shade: look.shade })
    })
  })
}

/** The least of its size a page's big word is set at before the page is split in two, and how long each half has to be up. */
const CRAMPED = 0.75
const EACH_HALF = 0.3

/** What they leaned on behind their head from side to side of the page, and the rest of the sentence small round it. */
function posterPage(page: Page, n: number, look: PosterLook, leant: Set<string>, faces: FaceSample[] | undefined, turnedOver: boolean): Layer[] {
  const { words } = page
  const head = headOver(faces, page.start, page.end, look.usual)
  const big = bigOf(words, leant, look.run)
  const turn = turnedOver && look.turned ? look.turned : null
  if (!big) return evenPage(page, n, turn ? { ...look, smallColor: turn.ink, keyColor: turn.ink } : look, head)
  const { from, to } = big
  const clear = clearOver(faces, page.start, page.end)
  const texts = words.map((w) => bare(w.text))
  const before = texts.slice(0, from)
  const after = texts.slice(to)
  const out: Layer[] = []
  const small = (col: Column, first: number, x: number, top: number): void => {
    col.lines.forEach((line, row) => {
      let at = x
      const y = top + col.size * look.small.cap + row * col.size * look.leading
      line.forEach((i) => {
        const word = words[first + i]
        const tracking = look.smallTracking * col.size
        const color = turn ? turn.ink : leant.has(word.id) ? look.keyColor : look.smallColor
        out.push(set(texts[first + i], { x: at, y, size: col.size, face: look.small, tracking, color, start: showsAt(page, first + i), end: page.end, shade: look.shade }))
        at += widthOf(`${texts[first + i]} `, look.small, col.size, tracking) + tracking
      })
    })
  }

  // The big word: as wide as the page, as tall as the room over their head and a little behind it. One under another when
  // there are two lines of them.
  const lines = big.lines.map((line) => {
    const text = line.map((i) => texts[i]).join(' ')
    const width = widthOf(text, look.big, 1000, look.bigTracking * 1000) / 1000
    return { line, text, width, size: Math.min(look.most, (PAGE.width - MARGIN * 2 + 24) / width) }
  })
  const gap = 20
  // How much of it their hair may cover: less of a short word, which is lost with one letter's foot.
  const shortest = letters(lines[lines.length - 1].text).length
  const behind = shortest <= 3 ? 0.08 : shortest <= 5 ? 0.18 : 0.27
  const lay = (top: number, foot = head.top, hid = behind): { tall: number; stretch: number; size: number; y: number }[] => {
    const room = foot - top - gap * (lines.length - 1)
    const each = room / (lines.length - hid)
    const full = lines.map((l) => {
      const stretch = Math.max(lines.length > 1 ? 0.5 : (look.squat ?? 0.8), Math.min(look.stretch, each / (l.size * look.big.cap)))
      return { stretch, size: l.size, tall: l.size * stretch * look.big.cap }
    })
    // Squashed as far as it goes and still too tall for the room over them, it is set smaller: left at its size it would
    // push the line over it off the top of the page.
    const needs = full.reduce((sum, l) => sum + l.tall, 0) - full[full.length - 1].tall * hid
    const fit = Math.max(0.35, Math.min(1, room / needs))
    const shaped = full.map((l) => ({ stretch: l.stretch, size: l.size * fit, tall: l.tall * fit }))
    let y = foot + shaped[shaped.length - 1].tall * hid
    return shaped
      .reverse()
      .map((s) => {
        const at = { ...s, y }
        y -= s.tall + gap
        return at
      })
      .reverse()
  }

  // The words before it: beside their head, or in a line or two over the big word, one page and then the other, so two in a
  // row are never set alike. With words after it as well they always go over it: "I" beside their face would be read last in
  // "I wish it would", and "in Jesus' name" would read as "Jesus' in name".
  const under = lay(look.top)
  const foot = under[under.length - 1].y + 30
  const left = beside(before, look, 'left', clear, head, head.middle - 30, foot)
  const over = column(before, look, PAGE.width - MARGIN * 2, 2)
  // The words after it: beside their head on the right, under the words on the left, or in a line under the big word and
  // over their hair. Never over the big word: "nothing she was" is not "she was nothing".
  const around = (above: boolean): { above: boolean; laid: ReturnType<typeof lay>; right: Placed | null; next: Placed | null; last: Column | null } => {
    const top = above && over ? look.top + over.height + 24 : look.top
    const laid = above ? lay(top) : under
    const low = laid[laid.length - 1].y + 30
    const right = beside(after, look, 'right', clear, head, head.middle, low)
    const next = right ? null : beside(after, look, 'left', clear, head, head.middle + (above ? 0 : 160), !above && left ? left.y + left.lines.length * left.size * look.leading + 16 : low)
    const last = right || next || after.length === 0 ? null : column(after, look, PAGE.width - MARGIN * 2, 2)
    return { above, laid: last ? lay(top, head.top - last.height - 30, 0) : laid, right, next, last }
  }
  const { above, laid, right, next, last } = around(before.length > 0 && over !== null && (!left || after.length > 0 || n % 2 === 1))
  // With so little room over their head that the big word would shrink to nothing much, the page is two: what is under it
  // on one of its own, or what is over it on one before.
  if (laid[0].size < lines[0].size * CRAMPED) {
    for (const cut of [last ? to : 0, above ? from : 0]) {
      const splits = cut > 0 ? words[cut].outStart : 0
      // The big word itself too: "wish" said in a breath before "it would" was up for one frame.
      if (splits - page.start < EACH_HALF || page.end - splits < EACH_HALF || (cut === to && splits - showsAt(page, from) < EACH_HALF)) continue
      const halves = [{ words: words.slice(0, cut), start: page.start, end: splits }, { words: words.slice(cut), start: splits, end: page.end }]
      return halves.flatMap((half) => posterPage(half, n, look, leant, faces, turnedOver))
    }
    // Said too fast to split: every word of it the same size, over their head.
    if (last || laid[0].size < lines[0].size * 0.5) return evenPage(page, n, turn ? { ...look, smallColor: turn.ink, keyColor: turn.ink } : look, head)
  }
  const start = showsAt(page, from)
  // Leaned on: said again and again down the page behind them.
  const faint = turn ? turn.faint : look.faint
  if (faint && n > 0 && words.slice(from, to).some((w) => leant.has(w.id))) out.push(...wallOf(lines.map((l) => l.text).join(' '), look, { faint, at: start, end: page.end, below: laid[laid.length - 1].y }))
  // On a page of a word or two the wall's big word is in its red.
  const color = turn ? turn.ink : !look.turned && n > 0 && words.length <= 2 && words.slice(from, to).some((w) => leant.has(w.id)) ? look.keyColor : look.bigColor
  lines.forEach((l, i) => {
    const s = laid[i]
    const tracking = look.bigTracking * s.size
    // Each word of a line on as it is said.
    let x = (PAGE.width - l.width * s.size) / 2
    l.line.forEach((w) => {
      const wide = widthOf(texts[w], look.big, s.size, tracking)
      out.push(set(texts[w], { x: x + wide / 2, y: s.y, size: s.size, face: look.big, tracking, color, start: showsAt(page, w), end: page.end, stretch: s.stretch, behind: true, align: 'center', ...(look.land ? { land: look.land } : { glow: 0.067, shade: look.shade }) }))
      x += wide + widthOf(' ', look.big, s.size, tracking) + tracking
    })
  })
  const line = laid[0].y - laid[0].tall - 24
  if (above && over) small(over, 0, MARGIN, line - over.height)
  else if (left) small(left, 0, left.x, left.y)
  if (right) small(right, to, right.x, right.y)
  else if (next) small(next, to, next.x, next.y)
  else if (last) small(last, to, MARGIN, laid[laid.length - 1].y + 24)
  return out
}

/** The words clause by clause, so "nothing my mama did" is never split from its "nothing" to even two pages up. */
function clauses(words: ResolvedWord[]): ResolvedWord[][] {
  const out: ResolvedWord[][] = [[]]
  words.forEach((w, i) => {
    out[out.length - 1].push(w)
    if (/[,;:—–.!?]["”’)]*$/u.test(w.text) && out[out.length - 1].length >= 3 && i < words.length - 1) out.push([])
  })
  return out
}

/** A word that belongs to the next one, left at the end of a page, goes on to it: "all things", "my mama". */
const HOLDS = new Set('a an the all every each no my your his her our their this these those i\u2019m i'.split(' '))
function gathered(pages: ResolvedWord[][]): ResolvedWord[][] {
  const out = pages.map((p) => [...p])
  for (let i = out.length - 2; i >= 0; i--) {
    const last = out[i][out[i].length - 1]
    const runsOn = out[i + 1][0].outStart - last.outEnd < 0.3
    if (runsOn && out[i].length > 1 && out[i + 1].length < 6 && HOLDS.has(last.text.trim().toLowerCase().replace(/'/g, '’'))) out[i + 1].unshift(out[i].pop() as ResolvedWord)
  }
  return out
}

/** Pages with a word or two that say nothing by themselves joined to the rest of their sentence. */
function joined(pages: ResolvedWord[][], most: number, leant: Set<string>): ResolvedWord[][] {
  const out: ResolvedWord[][] = []
  for (const page of pages) {
    const last = out[out.length - 1]
    const end = last?.[last.length - 1]
    if (last && last.length <= 2 && last.length + page.length <= most + 1 && !/[.!?]["”’)]*$/u.test(end!.text) && page[0].outStart - end!.outEnd < 0.8 && !last.some((w) => leant.has(w.id))) last.push(...page)
    else out.push([...page])
  }
  return out
}

/**
 * The film strip: what they say a word at a time in capitals behind their head, each one coming up out of the dark over
 * two frames and gone a frame or two before the next. A line with a word they lean on is bigger, and that word is in the
 * lights' orange.
 */
function stripWords(input: StageWords): Layer[] {
  const leant = new Set(input.keys)
  const pages = timed(opened(slowed(leaning(fewWords(input.words, 11, 3, leant), 13, leant), 16), 16), input.duration, 0.5)
  return pages.map((page, n) => {
    const text = page.words.map((w) => bare(w.text)).join(' ')
    const key = page.words.some((w) => leant.has(w.id))
    const tracking = 0.012
    // Drawn heavier than the weight its widths are kept at, and that much wider.
    const width = (widthOf(text, CINZEL, 1000, tracking * 1000) / 1000) * 1.048
    const size = Math.min(key ? 214 : 150, 980 / width)
    const head = headOver(input.faces, page.start, page.end, { left: 380, right: 700, top: 590, middle: 742 })
    const tall = size * CINZEL.cap
    // Its foot just behind their hair, and always inside the strip.
    const y = Math.max(470 + 40 + tall, head.top + tall * 0.2)
    const start = n === 0 ? page.start : Math.max(0, page.start - 0.03)
    const next = pages[n + 1]?.start ?? Infinity
    const end = Math.max(start + 0.1, Math.min(page.end, next - 0.03 - (next - start > 0.24 ? 0.06 : 0.03)))
    const line = set(text, { x: PAGE.width / 2, y, size, face: CINZEL, tracking: tracking * size, color: '#F6F1E7', start, end, align: 'center', behind: true, ...(start > 0 ? { glow: 0.067 } : {}) })
    if (!key) return line
    // A small word between two of them goes with them.
    const lit = (i: number): boolean => leant.has(page.words[i].id)
    const own = page.words.map((_, i) => lit(i) || (i > 0 && i < page.words.length - 1 && lit(i - 1) && lit(i + 1)))
    return { ...line, spans: page.words.map((w, i) => ({ text: (i > 0 ? ' ' : '') + bare(w.text), color: own[i] ? '#F98E5E' : '#F6F1E7' })) }
  })
}

/** A stroke of a pen, drawn on a few frames at a time as a hand draws. */
function pen(d: string, s: { x: number; y: number; start: number; end: number; over: number }): Layer {
  return {
    kind: 'shape',
    start: s.start,
    end: s.end,
    fps: 15,
    shape: { type: 'path', d },
    stroke: { color: '#D8402A', width: 8, cap: 'round', join: 'round' },
    trim: { end: keyed([0, 0, 'in-out-quad'], [s.over, 1]) },
    transform: { x: s.x, y: s.y }
  } as Layer
}

/** Words that lean on the one after them: a line of a story never turns the page on one. */
const LEANS = new Set('a an the to of in on at by for from with and but or so as is are was be been am i you he she we they my your his her its our their this that if when who it’s it\'s'.split(' '))
/** And the ones a new line of it can well start with. */
const OPENS = new Set('and but so because that when if who which where while until to for in at with or than'.split(' '))

/**
 * A story's pages: a sentence, or as much of one as is said in a breath. A long one is turned where a reader would take a
 * breath too, after a comma or before an "and" or a "that", and never between a small word and the one it belongs to. Each
 * sentence starts with a capital, whatever was cut out before it.
 */
function storyPages(words: ResolvedWord[], most = 14): ResolvedWord[][] {
  const out: ResolvedWord[][] = []
  const ends = (w: ResolvedWord): boolean => /[.!?]["”’)]*$/u.test(w.text)
  let from = 0
  words.forEach((w, i) => {
    if (!ends(w) && i < words.length - 1) return
    const said = words.slice(from, i + 1).map((x, n) => (n === 0 ? { ...x, text: x.text.replace(/^(["“‘(]*)(\p{Ll})/u, (_, q: string, c: string) => q + c.toUpperCase()) } : x))
    from = i + 1
    // The cheapest way through it: what each page costs by its length, and each turn by where it falls.
    const cost = [0]
    const back = [0]
    for (let to = 1; to <= said.length; to++) {
      cost[to] = Infinity
      for (let at = Math.max(0, to - most); at < to; at++) {
        const n = to - at
        let c = cost[at] + 1 + Math.abs(n - 9) * 0.12 + (n < 4 && said.length > n ? 3 : 0)
        if (to < said.length) {
          const last = said[to - 1]
          const next = said[to]
          const word = last.text.toLowerCase()
          if (!/[,;:—–]["”’)]*$/u.test(last.text)) c += OPENS.has(next.text.toLowerCase()) ? 1.6 : 3.4
          if (LEANS.has(word) || /[’'](ve|re|m|ll|d)$/u.test(word)) c += 5
          c -= Math.min(1.5, Math.max(0, next.outStart - last.outEnd) * 2)
        }
        if (c < cost[to]) {
          cost[to] = c
          back[to] = at
        }
      }
    }
    const turns: number[] = []
    for (let to = said.length; to > 0; to = back[to]) turns.unshift(to)
    turns.forEach((to, n) => out.push(said.slice(n ? turns[n - 1] : 0, to)))
  })
  return out
}

const STORY_TOP = 196
const STORY_ROOM = 928
/** Lines of the story's type this far apart, in heights of it. */
const STORY_LEADING = 1.05

/** The biggest the story's type can be with every page over the speaker's head: one size through the whole clip. */
function storySize(pages: Page[], faces: FaceSample[] | undefined): number {
  const feet = pages.map((p) => Math.min(headOver(faces, p.start, p.end, { left: 330, right: 750, top: 960, middle: 1180 }).top - 44, 960))
  for (let size = 156; size > 84; size -= 4) {
    const fits = pages.every((p, i) => {
      const lines = wrap(p.words.map((w) => w.text.trim()), SERIF, size, STORY_ROOM, -0.017 * size)
      return lines && ((lines.length - 1) * STORY_LEADING + SERIF.cap + 0.2) * size <= feet[i] - STORY_TOP
    })
    if (fits) return size
  }
  return 84
}

/** The story page: the sentence waits in grey, each word turns to ink as it is said, a marker drawn over what matters. */
function storyPage(page: Page, n: number, size: number, leant: Set<string>): Layer[] {
  const texts = page.words.map((w) => w.text.trim())
  const lines = wrap(texts, SERIF, size, STORY_ROOM, -0.017 * size) ?? texts.map((_, i) => [i])
  const tracking = -0.017 * size
  const out: Layer[] = []
  const marks: Layer[] = []
  lines.forEach((line, row) => {
    const y = STORY_TOP + size * SERIF.cap + row * size * STORY_LEADING
    let x = 78
    line.forEach((i) => {
      const w = page.words[i]
      const wide = widthOf(texts[i], SERIF, size, tracking)
      const space = widthOf(' ', SERIF, size, tracking) + tracking
      const start = showsAt(page, i)
      const base = { x, y, size, face: SERIF, tracking }
      // The sentence is laid down a line after another, then inked in as it is told.
      const laid = page.start + (n === 0 ? 0 : Math.min(row * 0.05, 0.2))
      if (start > laid + 0.02) {
        const grey = set(texts[i], { ...base, color: '#C4BCAE', start: laid, end: start })
        out.push(n === 0 ? grey : { ...grey, transform: { ...grey.transform, y: keyed([0, y + 30, 'out-cubic'], [0.26, y]), opacity: keyed([0, 0, 'linear'], [0.16, 1]) } })
      }
      out.push(set(texts[i], { ...base, color: '#1B1815', start, end: page.end }))
      if (leant.has(w.id)) {
        // Drawn on across the word as it is said, and on to the next when that is marked too.
        const on = line.includes(i + 1) && leant.has(page.words[i + 1]?.id)
        const from = x - (leant.has(page.words[i - 1]?.id) && line.includes(i - 1) ? 0 : 12)
        const to = x + wide + (on ? space : 12)
        const over = Math.max(0.16, Math.min(0.5, w.outEnd - w.outStart))
        if (n % 3 === 1) {
          // A pen, twice under it.
          marks.push(pen(`M0 0 C ${(to - from) * 0.3} -9, ${(to - from) * 0.62} 7, ${to - from} -4 S ${(to - from) * 0.5} 13, ${(to - from) * 0.12} 19`, { x: from, y: y + size * 0.15, start, end: page.end, over: over + 0.16 }))
        } else {
          marks.push({
            kind: 'shape',
            start,
            end: page.end,
            shape: { type: 'rect', w: to - from, h: size * 0.62, x: (to - from) / 2, y: 0 },
            fill: '#FFD95A',
            transform: { x: from, y: y - size * 0.27, scaleX: keyed([0, 0.02, 'out-cubic'], [over, 1]) }
          } as Layer)
        }
      }
      x += wide + space
    })
  })
  return [...marks, ...out]
}

/** Names a sentence can start with that keep their capital where the rest of it loses its own. */
const NAMES = new Set('god jesus christ lord bible scripture satan spirit father ephesians romans genesis exodus psalms proverbs isaiah matthew mark luke john acts corinthians galatians philippians james peter paul moses david abraham sarah joseph mary israel egypt jerusalem christian christians sunday monday december christmas easter pastor'.split(' '))
/** A word as it is set inside a line: no capital only because it came first, no comma hanging off it. */
function inLine(w: ResolvedWord, first: boolean): string {
  const text = w.text.trim().replace(/^["“‘(]+|["”)]+$/g, '').replace(/[.,;:…—–-]+$/u, '')
  if (!first || /^I(?:$|['’])/u.test(text) || NAMES.has(letters(text).toLowerCase().replace(/s$/, '')) || NAMES.has(letters(text).toLowerCase())) return text
  return text.replace(/^\p{Lu}(?=[\p{Ll}'’]|$)/u, (c) => c.toLowerCase())
}

const DUET = { small: 88, even: 118, most: 340, foot: 1212, room: 920, line: 880, white: '#FFFFFF', key: '#FFF1CF' }

/** Comes into focus where it stays: words on a real picture that also travel are one movement too many. */
function focus(layer: TextLayer, s: { over: number; soft: number }): TextLayer {
  return { ...layer, transform: { ...layer.transform, opacity: keyed([0, 0, 'out-quad'], [s.over, 1]) }, effects: { ...layer.effects, blur: keyed([0, s.soft, 'out-quad'], [s.over, 0]) } } as TextLayer
}

/**
 * On the real stage: a line of small bold words on their chest, and the word that matters large under it in a thin slanted
 * serif, coming into focus a letter after another as it is said. What comes after it goes in a line under it.
 */
function duetPage(page: Page, starts: Set<string>, leant: Set<string>, faces: FaceSample[] | undefined): Layer[] {
  const texts = page.words.map((w) => inLine(w, starts.has(w.id)))
  const out: Layer[] = []
  const shade = 0.62
  const tracking = -0.036
  const line = (ids: number[], x: number, y: number, size: number): void => {
    let at = x
    for (const i of ids) {
      out.push(focus(set(texts[i], { x: at, y, size, face: HEROS, tracking: tracking * size, color: DUET.white, start: showsAt(page, i), end: page.end, shade }), { over: 0.1, soft: 7 }))
      at += widthOf(`${texts[i]} `, HEROS, size, tracking * size) + tracking * size
    }
  }
  const wide = (ids: number[], size: number): number => widthOf(ids.map((i) => texts[i]).join(' '), HEROS, size, tracking * size)
  const wrapped = (ids: number[], size: number, room: number): number[][] => (ids.length === 0 ? [] : (wrap(ids.map((i) => texts[i]), HEROS, size, room, tracking * size) ?? ids.map((_, n) => [n])).map((row) => row.map((n) => ids[n])))

  // The words that matter that stand together, the longest of them when there are two lots.
  const lots: number[][] = []
  page.words.forEach((w, i) => {
    if (!leant.has(w.id)) return
    const last = lots[lots.length - 1]
    if (last && last[last.length - 1] === i - 1 && letters(last.map((n) => texts[n]).join('') + texts[i]).length <= 14) last.push(i)
    else lots.push([i])
  })
  const key = [...lots].sort((a, b) => letters(b.map((n) => texts[n]).join('')).length - letters(a.map((n) => texts[n]).join('')).length)[0]
  const every = page.words.map((_, i) => i)
  // How low their chin comes while this is up: nothing is ever set over their face.
  const chin = Math.max(0, ...(faces ?? []).filter((f) => f.t >= page.start - 0.1 && f.t <= page.end + 0.1).flatMap((f) => f.faces.map((b) => (b.y + b.h) * PAGE.height)))
  // All of it alike. Lower on their chest where they look down into it, and smaller only where that is not enough.
  const plain = (): Layer[] => {
    for (let size = DUET.even; ; size -= 6) {
      const rows = wrapped(every, size, DUET.room)
      const over = (rows.length - 1) * size * 0.98 + size * 0.75
      const y = Math.max(DUET.foot - 20, chin + 24 + over)
      if (y > LOWEST - 14 && size > DUET.small) continue
      rows.forEach((row, n) => line(row, (PAGE.width - wide(row, size)) / 2, y - (rows.length - 1 - n) * size * 0.98, size))
      return out
    }
  }
  if (!key) return plain()
  const word = key.map((i) => texts[i]).join(' ')
  const tall = /[\p{Lu}bdfhklt\d]/u.test(word) ? 0.73 : 0.5
  const deep = /[gjpqy]/u.test(word) ? 0.2 : 0.02
  // The large word, its letters in one after another.
  const large = (left: number, y: number, size: number): void => {
    const track = -0.014 * size
    let x = left
    for (const i of key) {
      const start = showsAt(page, i)
      const chars = [...texts[i]]
      // Its letters within the first of its sound, never still arriving when the next word is said.
      const step = Math.min(0.03, Math.max(0.05, (page.words[i].outEnd - page.words[i].outStart) * 0.45) / chars.length)
      chars.forEach((c, n) => {
        const at = x + (n ? widthOf(chars.slice(0, n + 1).join(''), ITALIC, size, track) - widthOf(chars[n], ITALIC, size, track) : 0)
        out.push(focus({ ...set(c, { x: at, y, size, face: ITALIC, color: DUET.key, start: start + n * step, end: page.end, shade: 0.55 }) }, { over: 0.16, soft: 16 }))
      })
      x += widthOf(`${texts[i]} `, ITALIC, size, track) + track
    }
  }
  let size = Math.min(DUET.most, DUET.room / (widthOf(word, ITALIC, 1000, -14) / 1000))
  const before = wrapped(every.filter((i) => i < key[0]), DUET.small, DUET.line)
  const rest = every.filter((i) => i > key[key.length - 1])
  // Nothing under it: it sits lower, and is bigger for it.
  let y = DUET.foot + (rest.length ? 0 : 56)
  const lead = before.length * DUET.small * 0.98 + (before.length ? 24 : 0)
  size = Math.max(170, Math.min(size, (y - chin - 24 - lead) / tall))
  const track = -0.014 * size
  const width = widthOf(word, ITALIC, size, track)
  const after = wrapped(rest, DUET.small, Math.max(DUET.line, width))
  // Its smallest, and the line over it is still on their chin: the lot goes down their chest. Where that would put its foot
  // among the app's own buttons it is all said on one line, and alike where even that is too long.
  const gap = before.length && /[gjpqy,]/u.test(before[before.length - 1].map((i) => texts[i]).join('')) ? 36 : 22
  const top = size * tall + (before.length ? gap + DUET.small * (0.75 + (before.length - 1) * 0.98) : 0)
  const foot = after.length ? size * deep + DUET.small * (1.1 + (after.length - 1) * 0.98) : size * deep
  y = Math.max(y, chin + 24 + top)
  if (y + foot > LOWEST + 10) {
    const first = every.filter((i) => i < key[0])
    for (let one = 230; one >= 130; one -= 10) {
      const track = -0.014 * one
      const small = (ids: number[]): number => (ids.length ? wide(ids, DUET.small) + 26 : 0)
      const middle = widthOf(word, ITALIC, one, track)
      const across = small(first) + middle + small(rest)
      const line1 = Math.max(DUET.foot, chin + 24 + Math.max(one * tall, DUET.small * 0.75))
      if (across > DUET.room || line1 + one * deep > LOWEST + 10) continue
      const left = (PAGE.width - across) / 2
      line(first, left, line1, DUET.small)
      large(left + small(first), line1, one)
      line(rest, left + small(first) + middle + 26, line1, DUET.small)
      return out
    }
    return plain()
  }
  // The large word in the middle of the page, the lines round it hung off its two ends.
  const left = (PAGE.width - width) / 2
  before.forEach((row, n) => {
    const w = wide(row, DUET.small)
    line(row, w > width ? (PAGE.width - w) / 2 : left + size * 0.03, y - size * tall - gap - (before.length - 1 - n) * DUET.small * 0.98, DUET.small)
  })
  after.forEach((row, n) => {
    const w = wide(row, DUET.small)
    line(row, w > width ? (PAGE.width - w) / 2 : left + width - w, y + size * deep + DUET.small * (0.9 + n * 0.98), DUET.small)
  })
  large(left, y, size)
  return out
}

function duetWords(input: StageWords): Layer[] {
  const leant = new Set(input.keys)
  const starts = new Set(input.words.filter((_, i) => i === 0 || /[.!?…]["”’)]*$/u.test(input.words[i - 1].text)).map((w) => w.id))
  const pages = timed(joined(gathered(clauses(input.words).flatMap((c) => hierarchyPages(c, 5))), 5, leant), input.duration, 0.9)
  return pages.flatMap((p, n) => duetPage(n === 0 ? { ...p, start: Math.max(0, p.words[0].outStart) } : p, starts, leant, input.faces))
}

/** A small word at the end of a page moved on to the one it belongs to: "the word", "of God", and never "the word of". */
function leaning(pages: ResolvedWord[][], letterCount: number, leant: Set<string>): ResolvedWord[][] {
  const out: ResolvedWord[][] = []
  for (const page of [...pages].reverse().map((p) => [...p])) {
    const next = out[0]
    // Nothing but small words before one that is leaned on: that one keeps its page.
    const apart = !next || (page.every(small) && next.some((w) => leant.has(w.id)))
    while (!apart && page.length > 0) {
      const w = page[page.length - 1]
      const fits = next.length < 4 && letters([w, ...next].map((x) => x.text).join('')).length <= letterCount
      if (!small(w) || !fits || next[0].outStart - w.outEnd > 0.25) break
      next.unshift(page.pop() as ResolvedWord)
    }
    if (page.length > 0) out.unshift(page)
  }
  return out
}

/** A small word that runs on into the next one. */
const small = (w: ResolvedWord): boolean => LEANS.has(bare(w.text).toLowerCase()) && !/[.!?,;:]["”’)]*$/u.test(w.text)

/** A clip never opens on "a" by itself, the picture it is seen by before it plays: that goes with the page after it. */
function opened(pages: ResolvedWord[][], letterCount: number): ResolvedWord[][] {
  const [first, second, ...rest] = pages
  if (!second || !first.every(small) || second[0].outStart - first[first.length - 1].outEnd > 0.25) return pages
  const both = [...first, ...second]
  return letters(both.map((w) => w.text).join('')).length <= letterCount ? [both, ...rest] : pages
}

/** Pages up too short a time to be read put with the one before, where the two are one breath: "bumping an" and "angel". */
function slowed(pages: ResolvedWord[][], letterCount: number): ResolvedWord[][] {
  const out: ResolvedWord[][] = []
  pages.forEach((page, i) => {
    const last = out[out.length - 1]
    const next = pages[i + 1]?.[0].outStart ?? Infinity
    const end = last?.[last.length - 1]
    const fits = last && letters([...last, ...page].map((w) => w.text).join('')).length <= letterCount
    if (fits && next - page[0].outStart < TOO_SHORT && page[0].outStart - end!.outEnd < 0.2 && !/[.!?]["”’)]*$/u.test(end!.text)) last.push(...page)
    else out.push([...page])
  })
  return out
}

/** A word at a time, or two or three when they are small and run together; one leaned on is never put with one that is not. */
function fewWords(words: ResolvedWord[], letterCount: number, most: number, leant?: Set<string>): ResolvedWord[][] {
  const out: ResolvedWord[][] = []
  words.forEach((w, i) => {
    const last = out[out.length - 1]
    const before = words[i - 1]
    const fits = last && last.length < most && letters([...last, w].map((x) => x.text).join('')).length <= letterCount
    const close = before && before.beat === w.beat && w.outStart - before.outEnd < 0.2 && !/[.!?,;:]["”’)]*$/u.test(before.text)
    if (fits && close && (!leant || leant.has(before.id) === leant.has(w.id))) last.push(w)
    else out.push([w])
  })
  return out
}

/** A page of one colour, drawn behind them through the whole clip: the recording is whole under it (main/stage). */
function groundOf(id: StageId, duration: number): Layer[] {
  const { ground, room } = STAGES[id]
  if (room) return []
  return [{ kind: 'shape', start: 0, end: duration, behind: true, shape: { type: 'rect', w: PAGE.width + 4, h: PAGE.height + 4 }, fill: ground.color, transform: { x: PAGE.width / 2, y: PAGE.height / 2 } } as Layer]
}

/** Everything on the page but the speaker. */
export function stageWords(id: StageId, input: StageWords): Layer[] {
  // At this size a typewriter's apostrophe shows.
  const words = input.words.map((w) => (w.text.includes("'") ? { ...w, text: w.text.replace(/(?<=[\p{L}\d])'/gu, '’') } : w))
  return [...groundOf(id, input.duration), ...wordsOf(id, { ...input, words })]
}

function wordsOf(id: StageId, input: StageWords): Layer[] {
  if (input.words.length === 0) return []
  const leant = new Set(input.keys)
  if (id === 'story') {
    const pages = timed(storyPages(input.words), input.duration)
    const size = storySize(pages, input.faces)
    return pages.flatMap((p, n) => storyPage(p, n, size, leant))
  }
  if (id === 'strip') return stripWords(input)
  if (id === 'duet') return duetWords(input)
  const look = id === 'wall' ? WALL : POSTER
  const pages = timed(joined(gathered(clauses(input.words).flatMap((c) => hierarchyPages(c, look.words))), look.words, leant), input.duration)
  const turns = look.turned ? turnsOf(pages, input.duration) : []
  const grounds = turns.flatMap((page, i): Layer[] => (i % 2 ? [] : [{
    kind: 'shape', start: pages[page].start, end: i + 1 < turns.length ? pages[turns[i + 1]].start : input.duration, behind: true, fill: look.turned!.ground,
    shape: { type: 'rect', w: PAGE.width + 4, h: PAGE.height + 4 }, transform: { x: PAGE.width / 2, y: PAGE.height / 2 }
  } as Layer]))
  return [...grounds, ...pages.flatMap((p, n) => posterPage(p, n, look, leant, input.faces, turns.filter((t) => t <= n).length % 2 === 1))]
}
