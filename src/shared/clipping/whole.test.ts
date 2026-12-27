import { describe, expect, it } from 'vitest'
import type { Envelope } from '../audio/snap'
import { linesToRead, onFrames, wholeCut, wholeLines } from './whole'

/** Sentences as said, each word 0.3 s and 0.1 s apart, a second between sentences unless told otherwise. */
function said(...sentences: (string | number)[]): { text: string; startSec: number; endSec: number }[] {
  const words: { text: string; startSec: number; endSec: number }[] = []
  let t = 1
  for (const s of sentences) {
    if (typeof s === 'number') {
      t += s
      continue
    }
    for (const text of s.split(' ')) {
      words.push({ text, startSec: t, endSec: t + 0.3 })
      t += 0.4
    }
    t += 0.9
  }
  return words
}

/** The recording's loudness: the voice where there are words, the room elsewhere, and anything else at its own level. */
function heard(words: { startSec: number; endSec: number }[], lengthSec: number, more: [number, number, number][] = []): Envelope {
  const db = new Float32Array(Math.round(lengthSec * 100)).fill(-60)
  for (const [a, b, level] of [...words.map((w): [number, number, number] => [w.startSec, w.endSec, -20]), ...more])
    db.fill(level, Math.round(a * 100), Math.round(b * 100))
  return { hopSec: 0.01, db }
}

describe('a whole sermon', () => {
  const words = said(
    'Welcome everybody to church.', 'Faith is not real until it is tested.', 'Can you turn that microphone up?', 'Thank you.',
    'Abraham went up the mountain.', 'He did not know the end.', 'Let us pray together now.', 'Coffee is in the lobby.'
  )
  const lines = wholeLines(words)
  const end = words[words.length - 1].endSec + 3
  const env = heard(words, end)

  it('is read as numbered lines, one thought each', () => {
    expect(lines.map((l) => l.text)).toHaveLength(8)
    expect(linesToRead(lines).split('\n')[1]).toBe('2 [0:03] Faith is not real until it is tested.')
    // Whisper stops writing full stops late in a long recording: a pause ends a line, and so do enough words.
    const run = wholeLines(said('one two three', 'four five', Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ')))
    expect(run.map((l) => l.to - l.from + 1)).toEqual([3, 2, 18, 18, 4])
    // By then each thought starts with a capital instead.
    const texts = wholeLines(said('God is wanting the best He’s just What is the scripture saying I can’t think about it How much greater does he want')).map((l) => l.text)
    expect(texts).toEqual(['God is wanting the best', 'He’s just What is the scripture saying I can’t think about it', 'How much greater does he want'])
  })

  it('keeps the message, leaves out what was in the way, and cuts between words', () => {
    const cut = wholeCut({ title: 'Tested', first: 2, last: 7, leaveOut: [{ from: 3, to: 4, what: 'the sound desk' }] }, lines, words, end, env)
    expect(cut.stretches).toHaveLength(2)
    const [a, b] = cut.stretches
    const inside = (t: number): boolean => words.some((w) => t > w.startSec && t < w.endSec)
    for (const t of [a.startSec, a.endSec, b.startSec, b.endSec]) expect(inside(t), String(t)).toBe(false)
    const at = (k: number): { startSec: number; endSec: number } => ({ startSec: words[lines[k - 1].from].startSec, endSec: words[lines[k - 1].to].endSec })
    expect(a.startSec).toBeGreaterThan(at(1).endSec)
    expect(a.startSec).toBeLessThan(at(2).startSec)
    expect(a.endSec).toBeLessThan(at(3).startSec)
    expect(b.startSec).toBeGreaterThan(at(4).endSec)
    // The last word lands before the picture goes, and nothing after it comes in.
    expect(b.endSec).toBeGreaterThan(at(7).endSec + 0.7)
    expect(b.endSec).toBeLessThan(at(8).startSec)
    expect(cut.left).toEqual([{ startSec: at(3).startSec, endSec: at(4).endSec, what: 'the sound desk' }])
  })

  it('takes answers that run over, overlap or make no sense', () => {
    const over = wholeCut({ title: 'T', first: 2, last: 7, leaveOut: [{ from: 6, to: 99, what: 'a' }, { from: 5, to: 6, what: 'b' }, { from: 1, to: 1, what: 'c' }] }, lines, words, end, env)
    // Lines 5 to 7 are out, and what comes before the message was never in it.
    expect(over.stretches).toHaveLength(1)
    for (const pick of [{ first: 7, last: 2 }, { first: 0, last: 3 }, { first: 2, last: 40 }])
      expect(wholeCut({ title: 'T', leaveOut: [], ...pick }, lines, words, end, env).stretches).toEqual([])
    // Everything left out leaves nothing, not a file of silence.
    expect(wholeCut({ title: 'T', first: 2, last: 3, leaveOut: [{ from: 2, to: 3, what: 'all' }] }, lines, words, end, env).durationSec).toBe(0)
  })

  it('shortens dead air, and leaves a pause the room fills', () => {
    const talk = said('He stopped there.', 6, 'Then he went on again.', 6, 'And the room stood up.')
    const l = wholeLines(talk)
    const length = talk[talk.length - 1].endSec + 2
    // The second long pause is applause.
    const from = talk[l[1].to].endSec
    const cut = wholeCut({ title: 'T', first: 1, last: 3, leaveOut: [] }, l, talk, length, heard(talk, length, [[from + 0.5, from + 5, -25]]))
    expect(cut.stretches).toHaveLength(2)
    expect(cut.stretches[0].endSec).toBeCloseTo(talk[l[0].to].endSec + 0.6, 5)
    expect(cut.stretches[1].startSec).toBeCloseTo(talk[l[1].from].startSec - 0.4, 5)
    // Nobody listened: every pause stays.
    expect(wholeCut({ title: 'T', first: 1, last: 3, leaveOut: [] }, l, talk, length, null).stretches).toHaveLength(1)
  })

  it('lands on whole frames', () => {
    for (const fps of [24, 25, 30, 50, 60]) {
      const cut = onFrames([{ startSec: 1.017, endSec: 3.333 }, { startSec: 9.99, endSec: 10.001 }], fps)
      for (const s of cut) expect((s.endSec - s.startSec) * fps).toBeCloseTo(s.frames, 6)
      expect(cut[1].frames).toBeGreaterThanOrEqual(1)
    }
  })
})
