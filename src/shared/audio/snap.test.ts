import { describe, expect, it } from 'vitest'
import { levels, partAtDips, pastBreaths, snapWords, unstretch, waited, type Envelope } from './snap'
import type { Word } from '../edit/schema'

const HOP = 0.01

/** Room tone at -62 dB with speech at -18 dB over the given spans. */
function envelope(totalSec: number, speech: [number, number][]): Envelope {
  const db = new Float32Array(Math.round(totalSec / HOP)).fill(-62)
  for (const [a, b] of speech) for (let f = Math.round(a / HOP); f < Math.round(b / HOP); f++) db[f] = -18
  return { hopSec: HOP, db }
}

const word = (id: string, text: string, startSec: number, endSec: number): Word => ({
  id,
  source: 's1',
  text,
  startSec,
  endSec
})

describe('levels', () => {
  it('finds the room and the voice', () => {
    const l = levels(
      envelope(4, [
        [0.5, 1.5],
        [2, 3]
      ])
    )
    expect(l.floor).toBe(-62)
    expect(l.speech).toBe(-18)
    expect(l.threshold).toBeCloseTo(-62 + 44 / 3, 5)
  })
})

describe('snapping words to the sound', () => {
  // Speech really runs 0.50-0.90 and 1.30-1.80; the recogniser was loose both ways.
  const env = envelope(3, [
    [0.5, 0.9],
    [1.3, 1.8]
  ])

  it('moves loose edges onto the onset and the decay', () => {
    const [a, b] = snapWords([word('w1', 'Most', 0.38, 1.02), word('w2', 'people', 1.2, 1.95)], env)
    expect(a.startSec).toBeCloseTo(0.49, 2)
    expect(a.endSec).toBeCloseTo(0.93, 2)
    expect(b.startSec).toBeCloseTo(1.29, 2)
    expect(b.endSec).toBeCloseTo(1.83, 2)
    expect([a.id, a.text, b.id, b.text]).toEqual(['w1', 'Most', 'w2', 'people'])
  })

  it('finds an onset that starts late, inside the word', () => {
    const [a] = snapWords([word('w1', 'Most', 0.42, 0.88)], envelope(2, [[0.5, 0.9]]))
    expect(a.startSec).toBeCloseTo(0.49, 2)
  })

  it('starts the first word after the breath it is heard in, not on the line before', () => {
    // "days." ends at 0.72 and "In the" is said from 1.03, heard from 0.86.
    const env = envelope(2, [
      [0.1, 0.72],
      [1.03, 1.6]
    ])
    const [a] = snapWords([word('w1', 'In', 0.86, 1.14), word('w2', 'the', 1.14, 1.26)], env)
    expect(a.startSec).toBeCloseTo(1.02, 2)
    // Heard late, with nothing after it in reach: the sound before is its own.
    const [late] = snapWords([word('w1', 'I', 0.8, 0.9)], envelope(3, [[0.6, 0.76], [2, 2.6]]))
    expect(late.startSec).toBeCloseTo(0.59, 2)
  })

  it('never lets a word cross its neighbour', () => {
    // Two words share one stretch of sound with no gap: the boundary stays put.
    const shared = envelope(2, [[0.5, 1.4]])
    const [a, b] = snapWords([word('w1', 'never', 0.5, 0.95), word('w2', 'open', 0.95, 1.4)], shared)
    expect(a.endSec).toBeLessThanOrEqual(b.startSec)
    expect(a.endSec).toBeCloseTo(0.95, 2)
  })

  it('starts a word after the pause when the recogniser stretched it back over the last word’s tail', () => {
    // "um" is said 5.02-5.53 and "a lot" from 6.17; the recogniser gave "a" 5.28-6.21 and "um" only to 5.28.
    const heard = envelope(8, [
      [5.02, 5.53],
      [6.17, 6.48]
    ])
    const [um, a, lot] = snapWords([word('w1', 'um', 4.9, 5.28), word('w2', 'a', 5.28, 6.21), word('w3', 'lot', 6.21, 6.48)], heard)
    expect(a.startSec).toBeCloseTo(6.16, 2)
    expect(um.endSec).toBeCloseTo(5.56, 2)
    expect(a.endSec).toBeLessThanOrEqual(lot.startSec)
    // A word that runs on in one breath from the last is left where it was.
    const joined = snapWords([word('w1', 'never', 0.5, 0.95), word('w2', 'open', 0.95, 1.4)], envelope(2, [[0.5, 1.4]]))
    expect(joined[1].startSec).toBeCloseTo(0.95, 2)
  })

  it('ends a word at the pause when the next word’s sound began inside it', () => {
    // "just" is said 1.00-1.24, then a breath, then "look at" from 1.60; the recogniser gave "just" to 1.78.
    const heard = envelope(3, [
      [1.0, 1.24],
      [1.6, 2.05]
    ])
    const [just, look, at] = snapWords(
      [word('w1', 'just', 1.0, 1.78), word('w2', 'look', 1.78, 1.84), word('w3', 'at', 1.84, 2.05)],
      heard
    )
    expect(just.endSec).toBeCloseTo(1.27, 2)
    expect(look.startSec).toBeCloseTo(1.59, 2)
    expect(look.endSec).toBeLessThanOrEqual(at.startSec)
    // So the pause is a gap between words, which tightening can close.
    expect(look.startSec - just.endSec).toBeGreaterThan(0.3)
  })

  it('ends a word at its own sound when the next line comes up just before the recogniser started it', () => {
    // "offline." is said 0.50-0.90, then ten seconds of room, then "Does" from 10.95; the recogniser held
    // "offline." to 10.9 and started "Does" at 11.1, so a look past its end found the next line's sound.
    const heard = envelope(12, [
      [0.5, 0.9],
      [10.95, 11.6]
    ])
    const [offline, does] = snapWords([word('w1', 'offline.', 0.5, 10.9), word('w2', 'Does', 11.1, 11.6)], heard)
    expect(offline.endSec).toBeCloseTo(0.93, 2)
    expect(does.startSec).toBeCloseTo(10.94, 2)
  })

  it('starts a word after a breath taken before it', () => {
    // A breath at -40 dB at 0.40-0.43, room, then "Twitch" said at 1.00 with the voice at -18.
    const heard = envelope(2, [[1.0, 1.5]])
    for (let f = 40; f < 43; f++) (heard.db as Float32Array)[f] = -40
    const [twitch] = snapWords([word('w1', 'Twitch', 0.38, 1.5)], heard)
    expect(twitch.startSec).toBeCloseTo(0.99, 2)
  })

  it('keeps a soft sound that runs straight into the word as its start', () => {
    // The same faint sound, but with no pause after it: the word's own soft onset.
    const heard = envelope(2, [[1.0, 1.5]])
    for (let f = 90; f < 100; f++) (heard.db as Float32Array)[f] = -40
    const [has] = snapWords([word('w1', 'has', 0.88, 1.5)], heard)
    expect(has.startSec).toBeCloseTo(0.89, 2)
  })

  it('keeps the recogniser’s timing when it cannot hear the word', () => {
    const [a] = snapWords([word('w1', 'psst', 2.2, 2.5)], env)
    expect(a.startSec).toBe(2.2)
    expect(a.endSec).toBe(2.5)
  })

  it('leaves words alone with no recording to listen to', () => {
    const words = [word('w1', 'a', 1, 2)]
    expect(snapWords(words, { hopSec: HOP, db: [] })).toBe(words)
  })
})

describe('a word stretched over the quiet after it', () => {
  it('ends where saying it would, and leaves a word held on purpose alone', () => {
    const words = [
      { text: 'the', startSec: 173.06, endSec: 173.26 },
      { text: 'window.', startSec: 173.26, endSec: 178.23 },
      { text: 'Goood', startSec: 180, endSec: 181.6 },
      { text: 'Nooooooooo!', startSec: 185, endSec: 187.4 }
    ]
    const out = unstretch(words)
    expect(out[0]).toEqual(words[0])
    expect(out[1].endSec - out[1].startSec).toBeLessThan(1)
    expect(out[1].startSec).toBe(173.26)
    expect(out[2]).toEqual(words[2])
    expect(out[3]).toEqual(words[3])
  })
})

describe('words as Whisper places them on a talking head', () => {
  // A take of the owner's: room at -62 dB, the voice at -18, a knock or a click at -30 for a frame or two.
  const take = (totalSec: number, speech: [number, number][], marks: [number, number, number][] = []): Envelope => {
    const env = envelope(totalSec, speech)
    for (const [a, b, db] of marks) for (let f = Math.round(a / HOP); f < Math.round(b / HOP); f++) (env.db as Float32Array)[f] = db
    return env
  }

  it('ends a word where the next begins when the recogniser ran it on over the line after it', () => {
    // "about." heard from 114.51 to 125.02 s over "But there's", said by 114.68; a knock at 116.08, something
    // unheard at 117.36, then "But" from 118.42.
    const heard = take(
      120,
      [
        [114.4, 114.68],
        [117.36, 117.81],
        [118.42, 118.44],
        [118.55, 119.0]
      ],
      [[116.08, 116.1, -30]]
    )
    const [about, but, theres] = snapWords(
      [word('w1', 'about.', 114.51, 125.02), word('w2', 'But', 118.62, 118.72), word('w3', "there's", 118.76, 118.98)],
      heard
    )
    expect(about.endSec).toBeCloseTo(114.71, 2)
    expect(but.startSec).toBeCloseTo(118.41, 2)
    expect(but.endSec).toBeLessThanOrEqual(theres.startSec)
  })

  it('follows the next line’s sound back across a dip in it, past a knock in the pause', () => {
    // "offline." held from 0.5 to 10.9 s; a knock at 4; "Does" heard from 11.0 but begun at 10.3, dipping at 10.57.
    const heard = take(
      12,
      [
        [0.4, 0.69],
        [10.3, 10.57],
        [10.6, 11.5]
      ],
      [[4.0, 4.03, -30]]
    )
    const [offline, does] = snapWords([word('w1', 'offline.', 0.5, 10.9), word('w2', 'Does', 11.0, 11.2)], heard)
    expect(offline.endSec).toBeCloseTo(0.72, 2)
    expect(does.startSec).toBeCloseTo(10.29, 2)
  })

  it('keeps only a moment of a word held where nothing is heard, and starts a late word on its sound', () => {
    // "about." said at the end of "talking", then held over three seconds of room; "Steven" begun 0.8 s early.
    const heard = take(7, [
      [0.4, 1.0],
      [4.73, 5.6]
    ])
    const [talking, about, steven] = snapWords(
      [word('w1', 'talking', 0.5, 1.0), word('w2', 'about.', 1.0, 3.8), word('w3', 'Steven', 5.5, 5.6)],
      heard
    )
    expect(talking.endSec).toBeCloseTo(1.0, 2)
    expect(about.startSec).toBeCloseTo(1.0, 2)
    expect(about.endSec).toBeCloseTo(1.25, 2)
    expect(steven.startSec).toBeCloseTo(4.72, 2)
  })

  it('gives the sound after a long pause to the next line, not to the word held over it', () => {
    // "a second." said by 0.61 s; Whisper held "second." to 4.48 with a click at 2.8; "But" begun at 3.86.
    const heard = take(
      6,
      [
        [0.3, 0.61],
        [3.86, 4.7]
      ],
      [[2.8, 2.81, -30]]
    )
    const [a, second, but] = snapWords(
      [word('w1', 'a', 0.36, 0.6), word('w2', 'second.', 0.6, 4.48), word('w3', 'But', 4.54, 4.66)],
      heard
    )
    expect(a.endSec).toBeCloseTo(0.6, 2)
    expect(second.startSec).toBeCloseTo(0.6, 2)
    expect(second.endSec).toBeLessThan(0.9)
    expect(but.startSec).toBeCloseTo(3.85, 2)
  })

  it('never lets a word run on past a pause a second and a half long', () => {
    // "gamer." said by 0.65 s, held to 4.1 over a faint breath at 3.7 before "He".
    const heard = take(
      5,
      [
        [0.3, 0.65],
        [4.05, 4.6]
      ],
      [
        [3.7, 3.74, -40],
        [3.75, 3.78, -40]
      ]
    )
    const [gamer] = snapWords([word('w1', 'gamer.', 0.5, 4.1), word('w2', 'He', 4.27, 4.37)], heard)
    expect(gamer.endSec).toBeCloseTo(0.68, 2)
  })

  it('starts a word after the pause even when the word before pulled it back onto a throat clear', () => {
    // "*clears throat*" to 5.89 s, a click at 6.38, "Twitch" said from 6.97; Whisper held "Twitch-" over the line.
    const heard = take(
      9,
      [
        [3.6, 4.5],
        [4.66, 5.89],
        [6.97, 6.98],
        [7.01, 7.7],
        [7.74, 8.0]
      ],
      [[6.38, 6.4, -30]]
    )
    const out = snapWords(
      [
        word('w1', 'throat*', 4.12, 4.67),
        word('w2', 'Twitch-', 5.68, 13.37),
        word('w3', 'Twitch', 7.3, 7.4),
        word('w4', 'finally', 7.72, 8.02)
      ],
      heard
    )
    const [throat, twitch] = out
    expect(throat.endSec).toBeCloseTo(5.92, 2)
    expect(twitch.startSec).toBeCloseTo(6.96, 2)
    for (let i = 1; i < out.length; i++) expect(out[i].startSec).toBeGreaterThanOrEqual(out[i - 1].endSec)
  })
})

describe('two words said together, with no quiet between', () => {
  // The same take from 6.90 s, every 10 ms as measured: "Twitch-" from 7.01, closing to -28 dB at 7.27 before its "ch",
  // which runs to 7.40; the sound falls to -45 dB at 7.41, the second "Twitch" sounds from 7.42, then "finally".
  const measured = [
    -44.3, -42.7, -44.2, -42.5, -47.6, -47.9, -41.4, -38.4, -45.6, -47.8, -43.1, -17.8, -15.1, -7.8, -8.4, -9.8, -16.2,
    -17.6, -15.7, -20.7, -23.5, -26.7, -26.8, -25.0, -22.9, -19.6, -8.8, -7.3, -8.7, -8.6, -10.0, -10.0, -12.1, -13.2,
    -21.5, -25.0, -26.8, -28.2, -21.2, -11.5, -11.2, -10.2, -13.8, -17.8, -18.7, -21.1, -24.6, -30.7, -30.3, -30.9,
    -32.8, -44.7, -33.4, -28.6, -19.7, -10.7, -16.3, -18.6, -16.2, -16.3, -13.1, -12.4, -10.7, -10.8, -10.2, -12.0,
    -11.5, -13.1, -16.4, -14.6, -13.9, -15.6, -16.7, -20.4, -18.8, -19.2, -17.6, -15.0, -15.3, -14.7, -14.5, -13.6
  ]
  /** Measured values from `at` s in a recording whose room is at -50 dB and whose voice, elsewhere, is at -12. */
  const recorded = (values: number[], at: number): Envelope => {
    const first = Math.round(at / HOP)
    const room = first + values.length + 600
    // A quarter of the recording is voice, so its loudness reads as speech and its quiet threshold as the take's.
    const db = new Float32Array(room + Math.ceil(room / 3)).fill(-50)
    values.forEach((v, i) => (db[first + i] = v))
    db.fill(-12, room)
    return { hopSec: HOP, db }
  }
  const take = (): Envelope => recorded(measured, 6.9)

  it('parts them at the deepest dip between their sounds, so a cut keeping the second opens on its first consonant', () => {
    const [first, second, finally_] = partAtDips(
      [word('w3', 'Twitch-', 6.96, 7.37), word('w4', 'Twitch', 7.37, 7.64), word('w5', 'finally', 7.64, 8.22)],
      take()
    )
    // The fall before the second "T" at 7.41, not the first word's own closure at 7.27: a cut there opened
    // on the first word's "ch".
    expect(first.endSec).toBeCloseTo(7.415, 5)
    expect(second.startSec).toBeCloseTo(7.415, 5)
    expect(first.startSec).toBe(6.96)
    // "Twitch finally" stays parted where it was: a search wider than 0.15 s reached a dip 0.17 s back, in "Twitch".
    expect(second.endSec).toBe(7.64)
    expect(finally_.startSec).toBe(7.64)
  })

  it('takes the nearer of two dips as deep', () => {
    const env = take()
    // Another dip as deep as the one at 7.41, nearer the recogniser's 7.37.
    for (const [f, v] of [[734, -18], [735, -44.7], [736, -18]] as const) (env.db as Float32Array)[f] = v
    const [first] = partAtDips([word('w3', 'Twitch-', 6.96, 7.37), word('w4', 'Twitch', 7.37, 7.64)], env)
    expect(first.endSec).toBeCloseTo(7.355, 5)
  })

  it('parts them at a pause the recogniser set inside the first word', () => {
    // The same take from 39.40 s: "that." ends in 0.2 s of quiet, and "They're" sounds from 39.60; Whisper set them at 39.70.
    const before = [
      -52.7, -45.7, -49.5, -49.6, -50.1, -47.4, -47.3, -47.1, -47.8, -48.3, -52.0, -44.2, -56.2, -56.5, -56.4, -53.6,
      -55.3, -57.3, -57.8, -58.3, -33.2, -19.6, -14.8, -11.7, -11.0, -11.5, -12.4, -12.8, -13.1, -12.6, -12.0, -12.1,
      -13.1, -14.5, -16.0, -17.3, -17.4, -17.2, -16.8, -17.6, -21.7, -25.1, -28.2, -31.7, -34.8, -40.5, -40.8
    ]
    const env = recorded([-14, -15, -16, -18, -22, -30, -40, -48, -50, -51, ...before], 39.3)
    const [that, theyre] = partAtDips([word('w62', 'that.', 39.3, 39.7), word('w63', 'They’re', 39.7, 40.1)], env)
    expect(theyre.startSec).toBeCloseTo(39.59, 5)
    expect(that.endSec).toBeLessThan(39.5)
    expect(that.endSec).toBeGreaterThan(that.startSec)
    // The same take from 196.80 s: "it," fades to quiet by 196.95, and "but" sounds from 196.99; set at 196.93.
    const it_ = [
      -16.9, -16.9, -16.7, -16.4, -14.3, -16.2, -17.8, -19.9, -24.5, -26.4, -27.7, -30.7, -34.0, -31.7, -35.6, -39.0,
      -39.5, -38.2, -42.4, -23.4, -19.4, -15.8, -12.8, -12.9, -13.5, -18.9, -24.3, -22.8, -27.3, -32.8, -30.5
    ]
    const env2 = recorded([-13, -12, -12, -13, -14, -15, -14, -13, -14, -15, -15, -16, -16, -17, ...it_], 196.66)
    const [said, but] = partAtDips([word('w294', 'it,', 196.42, 196.93), word('w295', 'but', 196.93, 197.1)], env2)
    expect(but.startSec).toBeCloseTo(196.98, 5)
    expect(said.endSec).toBeCloseTo(196.98, 5)
  })

  it('does not take the p closing in “appeal” for a pause, but goes as far to a real one', () => {
    const word_ = (quietSec: number): number => {
      // A word's sound, 0.18 s into it a stretch of quiet, then sound again; the recogniser parted the two at 10.00 s.
      const closed = Math.round(quietSec / HOP)
      const env = recorded([...Array(48).fill(-14), ...Array(closed).fill(-48), ...Array(40).fill(-13)], 9.7)
      return partAtDips([word('w1', 'to', 9.75, 10), word('w2', 'appeal', 10, 10.5)], env)[1].startSec
    }
    expect(word_(0.06)).toBe(10)
    expect(word_(0.12)).toBeCloseTo(10.29, 5)
  })

  it('starts a word on its sound when the word before was set over the pause in front of it', () => {
    // The same take from 31.55 s: "like," to 31.76, quiet until "who" sounds at 32.37, the dip at 32.52 being "who" giving
    // way to "cares". Whisper set "like," over the quiet, 31.82 to 32.48 s, and "who" from 32.48.
    const like = [
      -23.1, -19.0, -16.7, -17.7, -18.1, -14.3, -15.5, -16.2, -17.1, -18.3, -16.3, -18.0, -16.9, -17.0, -20.1, -17.8, -18.0,
      -18.0, -18.8, -21.2, -17.6, -21.9, -30.7, -30.3, -33.1, -34.0, -38.6
    ]
    const who = [
      -48, -48, -47, -48, -47, -47.2, -40.7, -39.4, -35.3, -23.3, -10.9, -7.1, -8.3, -10.7, -13.4, -12.5, -12.7, -19.0,
      -19.9, -22.4, -27.4, -30.6, -32.2, -28.0, -22.4, -22.1, -20.3, -19.5, -20.7, -24.8, -28.7, -20.4, -13.6, -9.9, -9.8
    ]
    const env = recorded([...like, ...new Array(48).fill(-49), ...who], 31.55)
    const [likeWord, whoWord] = partAtDips([word('w43', 'like,', 31.82, 32.48), word('w44', 'who', 32.48, 32.74)], env)
    expect(whoWord.startSec).toBeCloseTo(32.37, 5)
    expect(likeWord.endSec).toBeLessThanOrEqual(32.37)
  })

  it('takes the quiet before a take begins for the pause in front of both words, not one between them', () => {
    // The lab session: quiet until 0.80 s, then "Hey", and "everyone," from the dip at 0.98. Whisper set "Hey" from
    // 0 s over the quiet; ending it before the quiet ends would put it before it is said, and part the line in two.
    const hey = [
      -45, -40, -35, -33, -31, -30, -30, -22, -19, -15, -15, -15, -15, -14, -15, -17, -19, -21, -22, -22, -21, -20, -17,
      -17, -15, -17, -18, -16, -17, -17, -18, -19, -22, -22, -22, -26, -30, -35, -38, -38, -38, -35, -34, -34, -34, -33
    ]
    const env = recorded([...new Array(80).fill(-55), ...hey], 0)
    const [first, second] = partAtDips([word('w1', 'Hey', 0, 0.98), word('w2', 'everyone,', 0.98, 1.63)], env)
    expect(first.endSec).toBeGreaterThan(0.8)
    expect(second.startSec).toBeGreaterThan(0.8)
    expect(second.startSec).toBeCloseTo(first.endSec, 5)
  })

  it('leaves them where one held sound gives no dip, or where quiet already parts them', () => {
    const held = envelope(2, [[0.5, 1.4]])
    const joined = [word('w1', 'never', 0.5, 0.95), word('w2', 'open', 0.95, 1.4)]
    expect(partAtDips(joined, held)).toEqual(joined)
    const apart = [word('w1', 'never', 0.5, 0.9), word('w2', 'open', 1.0, 1.4)]
    expect(partAtDips(apart, envelope(2, [[0.5, 0.9], [1.0, 1.4]]))).toEqual(apart)
  })

  it('never leaves either word shorter than a word can be', () => {
    const env = take()
    // The recogniser gave the first word only from 7.23 and the second only to 7.45: the dip at 7.27 would leave the
    // first 0.045 s, and the one at 7.41 the second 0.035 s.
    const [first, second] = partAtDips([word('w3', 'Tw-', 7.23, 7.3), word('w4', 'Twi-', 7.3, 7.45)], env)
    expect(first.endSec).toBe(7.3)
    expect(second.startSec).toBe(7.3)
  })
})

describe('putting words past the breath before them', () => {
  /** Room at -48 dB with sounds set in it, each with its loudness and whether it has a pitch. */
  function sound(totalSec: number, parts: [number, number, number, boolean][]): { env: Envelope; f0: Float32Array } {
    const n = Math.round(totalSec / HOP)
    const db = new Float32Array(n).fill(-48)
    const f0 = new Float32Array(n)
    for (const [a, b, level, pitched] of parts)
      for (let f = Math.round(a / HOP); f < Math.round(b / HOP); f++) {
        db[f] = level
        f0[f] = pitched ? 120 : 0
      }
    return { env: { hopSec: HOP, db }, f0 }
  }
  // "guy." then, after a pause, a click of lips at 1.98, a breath, and "If it's" said from 2.37: the owner's take at 160 s.
  const line: [number, number, number, boolean][] = [
    [0.2, 0.9, -9, true],
    [1.97, 1.99, -9, false],
    [1.99, 2.31, -28, false],
    [2.37, 2.5, -7, true],
    [2.5, 2.6, -20, false],
    [2.6, 3.4, -8, true]
  ]

  it('starts a line on its first word, not on the click and breath before it', () => {
    const { env, f0 } = sound(4, line)
    const [, b] = pastBreaths([word('w1', 'guy.', 0.2, 0.93), word('w2', 'If', 1.08, 2.45)], env, f0)
    expect(b.startSec).toBeCloseTo(2.36, 2)
    expect(b.endSec).toBeCloseTo(2.45, 2)
  })

  it('shares the sound between two words when the first was set wholly on the breath', () => {
    const { env, f0 } = sound(4, line)
    const [b, c] = pastBreaths([word('w2', 'If', 1.9, 2.3), word('w3', 'it’s', 2.36, 2.7)], env, f0)
    expect(b.startSec).toBeCloseTo(2.36, 2)
    expect(b.endSec).toBeGreaterThan(b.startSec)
    expect(c.startSec).toBeCloseTo(b.endSec, 5)
    expect(c.endSec).toBe(2.7)
  })

  it('gives none of the sound to a dash written for the breath', () => {
    const { env, f0 } = sound(4, line)
    const [dash, b] = pastBreaths([word('w2', '-', 1.5, 1.96), word('w3', 'If', 1.97, 2.7)], env, f0)
    expect([dash.startSec, dash.endSec]).toEqual([1.5, 1.96])
    expect(b.startSec).toBeCloseTo(2.36, 2)
  })

  it('keeps the consonant a word starts with', () => {
    // "So": the s hisses from 2.37 for 0.12 s before the vowel.
    const { env, f0 } = sound(4, [line[0], line[1], line[2], [2.37, 2.49, -7, false], [2.49, 3, -8, true]])
    const [, b] = pastBreaths([word('w1', 'guy.', 0.2, 0.93), word('w2', 'So', 1.96, 2.9)], env, f0)
    expect(b.startSec).toBeCloseTo(2.36, 2)
  })

  it('keeps a faint consonant said straight after the word before', () => {
    // "or form" in the owner's Twitch Short: the f is 0.16 s of hiss, as faint as a breath, with no pause before it.
    const { env, f0 } = sound(2, [
      [0.2, 0.8, -9, true],
      [0.8, 0.96, -24, false],
      [1, 1.4, -10, true]
    ])
    const [, form] = pastBreaths([word('w1', 'or', 0.2, 0.8), word('w2', 'form', 0.8, 1.42)], env, f0)
    expect(form.startSec).toBe(0.8)
  })

  it('leaves a word said on its consonants alone, before its neighbour’s vowel', () => {
    // "about to quit": the "to" is two bursts at 1.03 and 1.09, with no pitch, and "quit" from 1.2.
    const { env, f0 } = sound(2, [
      [0.2, 0.9, -9, true],
      [1.03, 1.08, -16, false],
      [1.09, 1.12, -15, false],
      [1.2, 1.28, -20, false],
      [1.28, 1.6, -12, true]
    ])
    const said = [word('w1', 'about', 0.2, 0.93), word('w2', 'to', 1.0, 1.18), word('w3', 'quit', 1.18, 1.63)]
    expect(pastBreaths(said, env, f0).map((w) => w.startSec)).toEqual([0.2, 1.0, 1.18])
  })

  it('leaves words alone over music, and with no pitch to go by', () => {
    const { env, f0 } = sound(4, [[0, 2.37, -26, true], ...line])
    const said = [word('w2', 'If', 1.08, 2.45)]
    expect(pastBreaths(said, env, new Float32Array(env.db.length).fill(100))).toEqual(said)
    expect(pastBreaths(said, env, f0.slice(0, 0))).toEqual(said)
  })

  it('carries a word on to the end of its last consonant when it was still sounding', () => {
    // "videos?" ended at 0.95 with its s running to 1.1.
    const { env, f0 } = sound(3, [
      [0.2, 0.85, -9, true],
      [0.85, 1.1, -22, false],
      [2, 2.6, -9, true]
    ])
    const [a] = pastBreaths([word('w1', 'videos?', 0.2, 0.95), word('w2', 'I', 1.99, 2.6)], env, f0)
    expect(a.endSec).toBeCloseTo(1.13, 2)
  })
})

describe('words set in the quiet before their line', () => {
  // The sermon of 27 December 2026: a clip whose words came up half a second before they were said.
  const said = (words: [string, number, number][]): Word[] => words.map(([text, startSec, endSec], i) => ({ id: `w${i + 1}`, source: 's1', text, startSec, endSec }))
  const starts = (words: Word[]): number[] => words.map((w) => Number(w.startSec.toFixed(2)))

  it('start with the voice, however long the recogniser held them', () => {
    const env = envelope(3, [[0.2, 0.9], [1.4, 2.6]])
    const out = waited(said([['mama.', 0.5, 0.92], ['She', 0.93, 1.58], ['died', 1.58, 1.9]]), env)
    expect(starts(out)).toEqual([0.5, 1.39, 1.58])
  })

  it('share what is left with the words after, when all of one was set in the quiet', () => {
    const env = envelope(3, [[0.2, 0.9], [1.4, 2.6]])
    const out = waited(said([['drunk.', 0.5, 0.92], ['That’s', 0.95, 1.05], ['how', 1.42, 1.81], ['you’re', 1.81, 2.1]]), env)
    expect(out[1].startSec).toBeCloseTo(1.39, 2)
    expect(out[2].startSec).toBeGreaterThan(1.55)
    expect(out[2].startSec).toBeLessThan(1.75)
    expect(starts(out)[3]).toBe(1.81)
    out.forEach((w, i) => expect(w.endSec, w.text).toBeLessThanOrEqual((out[i + 1]?.startSec ?? 9) + 1e-6))
  })

  it('start after the breath drawn for them, not on it', () => {
    // "passed away. (in) Nothing": the breath a third of the way up from the room to the voice, for a quarter of a second.
    const quiet = envelope(3, [[0.2, 0.9], [1.4, 2.6]])
    const db = Array.from(quiet.db)
    const peak = Math.max(...db)
    const env = { ...quiet, db: db.map((v, f) => (f * quiet.hopSec >= 1 && f * quiet.hopSec < 1.33 ? peak - 17 : v)) }
    expect(starts(waited(said([['away.', 0.5, 0.92], ['Nothing', 0.93, 1.9], ['that', 1.9, 2.2]]), env))).toEqual([0.5, 1.39, 1.9])
  })

  it('leave the end of a line with no full stop where it was, and still start a word no line ends on late', () => {
    // "tested all year (…) never buy": "year" was said, and does not take the start of "never".
    const env = envelope(3, [[0.2, 0.9], [1.4, 2.6]])
    expect(starts(waited(said([['all', 0.5, 0.9], ['year', 0.95, 1.35], ['never', 1.39, 1.9]]), env))).toEqual([0.5, 0.95, 1.39])
    const [, first, next] = waited(said([['listen', 0.5, 0.9], ['you’re', 0.95, 1.35], ['just', 1.39, 1.9]]), env)
    expect(first.startSec).toBeCloseTo(1.39, 1)
    expect(next.startSec).toBeGreaterThan(first.startSec)
  })

  it('leave a word that closes its line where it was: that one was said before the quiet', () => {
    const env = envelope(3, [[0.2, 0.9], [1.6, 2.6]])
    const words = said([['talking', 0.4, 0.92], ['about.', 0.95, 1.5], ['So', 1.6, 1.8]])
    expect(waited(words, env)[1]).toEqual(words[1])
  })

  it('leave words that start on their sound alone', () => {
    const env = envelope(3, [[0.2, 0.9], [1.4, 2.6]])
    const words = said([['one', 0.2, 0.5], ['two', 0.52, 0.9], ['three', 1.38, 1.8]])
    expect(waited(words, env)).toEqual(words)
  })
})
