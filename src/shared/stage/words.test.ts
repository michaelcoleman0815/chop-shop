import { describe, expect, it } from 'vitest'
import type { ResolvedWord } from '../edit/resolve'
import type { FaceSample } from '../motion/captions'
import { lineWidth } from '../motion/templates/measure'
import type { Layer, TextLayer } from '../motion/types'
import { PAGE, STAGE_IDS } from './styles'
import { stageWords } from './words'

/** Words said one after another, a new beat at each full stop. */
function said(text: string, each = 0.3): ResolvedWord[] {
  let beat = 1
  return text.split(' ').map((t, i) => {
    const w = { id: `w${i + 1}`, text: t, beat: `b${beat}`, outStart: i * each, outEnd: (i + 1) * each - 0.02 }
    if (/[.!?]$/.test(t)) beat++
    return w
  })
}

/** Somebody standing in the middle of the page: a head, shoulders, and one arm out to the right. */
function standing(seconds: number): FaceSample[] {
  const cols = 54
  const rows = 96
  const on = new Uint8Array(cols * rows)
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const head = y >= 25 && y < 50 && x >= 18 && x < 37
      const body = y >= 50 && x >= 10 && x < 45
      const arm = y >= 46 && y < 54 && x >= 45
      if (head || body || arm) on[y * cols + x] = 255
    }
  return Array.from({ length: Math.ceil(seconds * 6) }, (_, i) => ({ t: i / 6, faces: [{ x: 0.4, y: 0.32, w: 0.22, h: 0.13 }], body: { cols, rows, on } }))
}

const at = (v: unknown): number => (typeof v === 'number' ? v : Number((v as { v: number }[])?.[0]?.v ?? 0))
/** The words on a page: one drawn a letter at a time is one word again, on from its first letter. */
const texts = (layers: Layer[]): TextLayer[] =>
  layers
    .flatMap((l) => (l.kind === 'text' ? [l] : l.kind === 'group' ? texts(l.children) : []))
    .reduce<TextLayer[]>((out, l) => {
      const last = out[out.length - 1]
      const joins = last && last.font.family === 'Instrument Serif Italic' && l.font.family === last.font.family && l.end === last.end && Math.abs(at(last.transform?.x) + lineWidth(last.text, last.font.family, last.font.size, last.font.tracking ?? -0.014 * last.font.size) - at(l.transform?.x)) < last.font.size * 0.06
      if (joins) out[out.length - 1] = { ...last, text: last.text + l.text }
      else out.push(l)
      return out
    }, [])
const speech = 'When you are never in the word, you will always be broke. She died with a heart attack. But see you got to know that at the blood of Jesus it stops. Yes. All things are new.'

describe('a page read from the top', () => {
  it.each(['wall', 'poster'] as const)('on %s never has what was said after the big word over it', (id) => {
    // Shoulder to shoulder with the page's sides, so nothing fits beside them.
    const wide = standing(4).map((s) => ({ ...s, body: { ...s.body!, on: s.body!.on.map((v, i) => (i >= 27 * 54 ? 255 : v)) } }))
    const words = said('Nothing she was.')
    const laid = texts(stageWords(id, { words, duration: 3, keys: ['w1'], faces: wide }))
    const big = laid.find((l) => l.text === 'NOTHING')!
    for (const t of ['SHE', 'WAS']) expect(at(laid.find((l) => l.text === t)!.transform?.y)).toBeGreaterThan(at(big.transform?.y))
  })

  it('never has the first words of a sentence read last', () => {
    // Room for a word or two beside their face on the left, less and less of it further down.
    for (const from of [27, 31, 35, 40]) {
      const lean = standing(4).map((s) => ({ ...s, body: { ...s.body!, on: s.body!.on.map((v, i) => (i % 54 > 27 || i >= from * 54 ? 255 : v)) } }))
      const laid = texts(stageWords('poster', { words: said('I wish it would.'), duration: 3, keys: ['w2'], faces: lean }))
      const y = (t: string): number => at(laid.find((l) => l.text === t)!.transform?.y)
      if (y('I') > y('WISH')) expect(y('IT'), String(from)).toBeGreaterThan(y('I'))
    }
  })

  it('puts the words before the big one over it when the ones after would land under them', () => {
    // No room on the right of their face, plenty on the left.
    const right = standing(4).map((s) => ({ ...s, body: { ...s.body!, on: s.body!.on.map((v, i) => (i % 54 > 27 && i >= 25 * 54 ? 255 : v)) } }))
    for (const id of ['wall', 'poster'] as const) {
      const laid = texts(stageWords(id, { words: said("in Jesus' name."), duration: 3, keys: ['w2'], faces: right }))
      const y = (t: RegExp): number => at(laid.find((l) => t.test(l.text) && l.text.length < 8)!.transform?.y)
      expect(y(/^IN$/i), id).toBeLessThan(y(/^JESUS/i))
      expect(y(/^JESUS/i), id).toBeLessThan(y(/^NAME$/i))
    }
  })
})

describe('a page with little room over their head', () => {
  it('sets its big word smaller, and keeps the line over it on the page', () => {
    // As wide as the page from the ears down, with the top of their head higher and higher up it.
    for (const top of [17, 20, 24])
      for (const said_ of ['I wish it would.', 'Fill it back up every day.', 'fall asleep in two minutes.']) {
        const high = standing(6).map((s) => ({
          ...s,
          faces: [{ x: 0.4, y: (top + 5) / 96, w: 0.22, h: 0.13 }],
          body: { ...s.body!, on: s.body!.on.map((_, i) => ((i / 54 >= top && i % 54 >= 18 && i % 54 < 37) || i / 54 >= top + 6 ? 255 : 0)) }
        }))
        const words = said(said_)
        const keys = words.filter((w) => /wish|every|day|two|minutes/i.test(w.text)).map((w) => w.id)
        for (const l of texts(stageWords('wall', { words, duration: 4, keys, faces: high }))) {
          // Drawn round the middle of its capitals where it is stretched, and from its foot where it is not.
          const tall = l.font.size * 0.722 * at(l.transform?.scaleY ?? 1)
          expect(at(l.transform?.y) - (l.transform?.anchorY ? tall / 2 : tall), `${l.text} at ${top}`).toBeGreaterThan(60)
        }
      }
  })
})

describe('a page of one colour', () => {
  it('is drawn whole behind them from the first frame to the last, since the recording is whole under it', () => {
    const [first] = stageWords('poster', { words: said('He gave it all.'), duration: 4, keys: [] })
    expect(first).toMatchObject({ kind: 'shape', behind: true, start: 0, end: 4 })
    for (const id of ['wall', 'duet', 'strip'] as const) expect(stageWords(id, { words: said('He gave it all.'), duration: 4, keys: [] })[0].kind, id).toBe('text')
  })
})

describe('a page that turns to another colour', () => {
  const long = said("It is not a one time faith. When you pull money out, money don't run back. You go to work. You go get your check. You fill it up again. It is every day that you fill it. And when it comes you stand on it, and you stay there.", 0.42)
  const seconds = long[long.length - 1].outEnd + 0.4

  it('keeps it for a whole thought: four seconds at the least, whatever lands meanwhile', () => {
    const layers = stageWords('poster', { words: long, duration: seconds, keys: long.filter((_, i) => i % 2 === 0).map((w) => w.id) })
    const whole = (l: Layer): boolean => (l.kind === 'shape' && (l.shape as { w?: number }).w! > PAGE.width) || (l.kind === 'group' && l.children.some(whole))
    const grounds = layers.filter(whole).slice(1)
    expect(grounds.length).toBeGreaterThan(0)
    const turns = [...new Set([0, ...grounds.map((l) => l.start), ...grounds.map((l) => l.end)])].filter((t) => t < seconds - 0.01).sort((x, y) => x - y)
    for (let i = 1; i < turns.length; i++) expect(turns[i] - turns[i - 1]).toBeGreaterThanOrEqual(4)
    // Only where something they said has ended.
    for (const turn of turns.slice(1)) expect(long.filter((w) => w.outStart < turn - 0.01).at(-1)!.text).toMatch(/[.,]$/)
  })

  it('sets the poster’s words in what can be read on the colour under them', () => {
    const layers = stageWords('poster', { words: long, duration: seconds, keys: ['w7'] })
    const cream = layers.filter((l) => l.kind === 'shape' && l.fill === '#F6EFE2')
    for (const l of texts(layers)) {
      const on = cream.some((c) => l.start >= c.start - 0.01 && l.start < c.end - 0.01)
      expect(on ? ['#E23A24', '#EFDCCB'] : ['#F6EFE2', '#D23420'], `${l.text} at ${l.start}`).toContain(l.fill)
    }
  })
})

describe.each(STAGE_IDS)('an apostrophe on %s', (id) => {
  it('is a printer’s, not a typewriter’s', () => {
    const all = texts(stageWords(id, { words: said("He won't let go of God's people."), duration: 4, keys: [] })).map((l) => l.text).join(' ')
    expect(all).toMatch(/won’t/i)
    expect(all).toMatch(/God’s/i)
    expect(all).not.toContain("'")
  })
})

describe("the strip's words", () => {
  it('light up only the word they lean on, not the small one beside it', () => {
    const laid = texts(stageWords('strip', { words: said('He wants to see us.'), duration: 3, keys: ['w2'] }))
    const page = laid.find((l) => l.text.includes('WANTS'))!
    const of = (word: string): unknown => page.spans?.find((s) => s.text.trim() === word)?.color
    expect(page.spans?.map((s) => s.text).join('')).toBe(page.text)
    expect(of('WANTS')).toBe('#F98E5E')
    for (const s of page.spans ?? []) if (s.text.trim() !== 'WANTS') expect(s.color).toBe('#F6F1E7')
  })
})

describe.each(['wall', 'duet'] as const)('on the real stage, %s', (id) => {
  it('never has a word up before it is said, the first one of all included', () => {
    const words = said(speech).map((w) => ({ ...w, outStart: w.outStart + 0.4, outEnd: w.outEnd + 0.4 }))
    const laid = texts(stageWords(id, { words, duration: 14, keys: ['w4', 'w18'], faces: standing(14) }))
    expect(Math.min(...laid.map((l) => l.start))).toBeGreaterThanOrEqual(0.4)
    for (const l of laid) {
      const said = words.filter((w) => w.text.replace(/[^\p{L}]/gu, '').toLowerCase() === l.text.replace(/[^\p{L}]/gu, '').toLowerCase())
      expect(said.some((w) => l.start >= w.outStart - 1e-6 && l.start < w.outEnd), `${l.text} at ${l.start}`).toBe(true)
    }
  })

  it('leaves a word where it came on: nothing travels or changes size', () => {
    for (const l of texts(stageWords(id, { words: said(speech), duration: 14, keys: ['w4', 'w18'], faces: standing(14) }))) {
      expect(typeof l.transform?.x, l.text).toBe('number')
      expect(typeof l.transform?.y, l.text).toBe('number')
      expect(typeof (l.transform?.scale ?? 1), l.text).toBe('number')
    }
  })
})

describe('the slanted serif', () => {
  it('sets the word that matters far bigger than the rest, and drops only a sentence’s own capital', () => {
    const laid = texts(stageWords('duet', { words: said('He died with a heart attack. God gave him a new one.'), duration: 5, keys: ['w5', 'w10'] }))
    const of = (t: string): TextLayer => laid.find((l) => l.text === t)!
    expect(of('he')).toBeTruthy()
    expect(of('God')).toBeTruthy()
    expect(of('heart').font.size).toBeGreaterThan(of('died').font.size * 2)
    expect(of('heart').font.family).toBe('Instrument Serif Italic')
  })
})

describe.each(STAGE_IDS)('the words on %s', (id) => {
  const words = said(speech)
  const duration = words[words.length - 1].outEnd + 1
  const keys = ['w12', 'w17', 'w18', 'w30', 'w32', 'w33', 'w37']
  const laid = stageWords(id, { words, duration, keys, faces: standing(duration) })

  it('sets every word that is said, and no other', () => {
    const plain = (t: string): string => t.toUpperCase().replace(/[^A-Z ]/g, '')
    const set = new Set(texts(laid).flatMap((l) => plain(l.text).split(' ')))
    for (const w of words) expect(set.has(plain(w.text)), w.text).toBe(true)
  })

  it('has every word on when it is said, inside the page', () => {
    for (const w of words) {
      const own = texts(laid).filter((l) => l.text.toUpperCase().replace(/[^A-Z ]/g, '').split(' ').includes(w.text.toUpperCase().replace(/[^A-Z]/g, '')))
      expect(own.some((l) => l.start <= w.outStart + 0.05 && l.end > w.outStart + 0.05), w.text).toBe(true)
    }
    for (const l of laid) expect(l.end).toBeLessThanOrEqual(duration + 0.01)
  })

  it('puts nothing over them that is not behind them', () => {
    if (id === 'duet') {
      // Its words are on their chest: never on their face.
      for (const l of texts(laid)) expect(at(l.transform?.y) - l.font.size * 0.75, l.text).toBeGreaterThan((0.32 + 0.13) * PAGE.height)
      return
    }
    for (const l of texts(laid)) {
      if (l.behind) continue
      const x = at(l.transform?.x)
      const y = at(l.transform?.y)
      const wide = lineWidth(l.text, l.font.family, l.font.size, l.font.tracking ?? 0)
      const box = { left: x, right: x + wide, top: y - l.font.size * 0.75, bottom: y }
      const cell = PAGE.width / 54
      for (let row = Math.floor(box.top / 20); row <= Math.floor(box.bottom / 20); row++)
        for (let col = Math.floor(box.left / cell); col <= Math.floor(box.right / cell); col++) {
          const them = (row >= 25 && row < 50 && col >= 18 && col < 37) || (row >= 50 && col >= 10 && col < 45) || (row >= 46 && row < 54 && col >= 45)
          expect(them, `${l.text} at ${Math.round(x)}, ${Math.round(y)}`).toBe(false)
        }
    }
  })
})

describe('two plain lines on their chest', () => {
  it('go lower, and smaller at the last, where they look down into them', () => {
    // Their chin where it usually is, then lower and lower.
    for (const chin of [0.5, 0.55, 0.58, 0.6]) {
      const down = standing(6).map((s) => ({ ...s, faces: [{ x: 0.4, y: chin - 0.13, w: 0.22, h: 0.13 }] }))
      const laid = texts(stageWords('duet', { words: said('never have anything.', 0.4), duration: 4, keys: [], faces: down }))
      expect(laid.length).toBeGreaterThan(0)
      for (const l of laid) {
        expect(at(l.transform?.y) - l.font.size * 0.75, `${l.text} at ${chin}`).toBeGreaterThan(chin * PAGE.height)
        expect(at(l.transform?.y), `${l.text} at ${chin}`).toBeLessThan(0.7 * PAGE.height)
      }
    }
  })
  it('keep off their chin with a large word among them too, on one line where there is no room for three', () => {
    // "you" over "watch" over "him" went over their mouth where they lean in.
    for (const chin of [0.5, 0.54, 0.57, 0.6]) {
      const down = standing(6).map((s) => ({ ...s, faces: [{ x: 0.4, y: chin - 0.13, w: 0.22, h: 0.13 }] }))
      for (const [line, keys] of [['you watch him.', ['w1']], ['that you get tested.', ['w3']], ['resistance is what builds.', ['w0']]] as const) {
        const laid = texts(stageWords('duet', { words: said(line, 0.4), duration: 4, keys: [...keys], faces: down }))
        expect(laid.map((l) => l.text).join('').length, `${line} at ${chin}`).toBeGreaterThanOrEqual(line.replace(/[ .]/g, '').length)
        for (const l of laid) {
          expect(at(l.transform?.y) - l.font.size * (/[bdfhklt]/i.test(l.text) || l.font.size < 120 ? 0.72 : 0.5), `${l.text} of ${line} at ${chin}`).toBeGreaterThan(chin * PAGE.height)
          expect(at(l.transform?.y), `${l.text} of ${line} at ${chin}`).toBeLessThan(0.7 * PAGE.height)
        }
      }
    }
  })
})
