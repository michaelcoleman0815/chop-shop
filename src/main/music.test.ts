import { describe, expect, it } from 'vitest'
import { bodyStart } from './music'

const RATE = 1000

/** A tone this loud (0 to 1) for these seconds, one stretch after another. */
function track(parts: [number, number][]): Float32Array {
  const out = new Float32Array(parts.reduce((n, [sec]) => n + Math.round(sec * RATE), 0))
  let at = 0
  for (const [sec, amp] of parts) {
    for (let i = 0; i < Math.round(sec * RATE); i++) out[at + i] = amp * Math.sin((2 * Math.PI * 110 * (at + i)) / RATE)
    at += Math.round(sec * RATE)
  }
  return out
}
const beatsEvery = (sec: number, upTo: number): number[] => Array.from({ length: Math.floor(upTo / sec) }, (_, i) => 0.1 + i * sec)

describe('where a track’s body starts', () => {
  it('is the first beat once an intro that swells in has finished rising', () => {
    // Four seconds of a quiet intro rising, then the track at its level.
    const samples = track([[1, 0.02], [1, 0.05], [1, 0.1], [1, 0.2], [30, 0.6]])
    expect(bodyStart(samples, RATE, beatsEvery(0.5, 34))).toBeCloseTo(4.1, 6)
  })

  it('counts a quieter verse as the track playing, and skips only the rise', () => {
    // A quick swell, a verse 5 dB under the chorus that comes later.
    const samples = track([[1, 0.01], [12, 0.34], [20, 0.6]])
    expect(bodyStart(samples, RATE, beatsEvery(0.5, 33))).toBeCloseTo(1.1, 6)
  })

  it('is the first beat for a track at its level from the start, and none for silence or a rise past a minute', () => {
    expect(bodyStart(track([[20, 0.5]]), RATE, beatsEvery(0.5, 20))).toBeCloseTo(0.1, 6)
    expect(bodyStart(new Float32Array(RATE * 5), RATE, [])).toBeNull()
    // Rising 1.5 dB a second for 70 s, then level: still rising at a minute.
    const build = track([...Array.from({ length: 70 }, (_, i): [number, number] => [1, 1e-4 * 1.189 ** i]), [30, 1.7]])
    expect(bodyStart(build, RATE, [])).toBeNull()
  })
})
