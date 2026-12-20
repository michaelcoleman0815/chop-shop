import { describe, expect, it } from 'vitest'
import { brollAsk } from './ask'

/** B-roll asked for in so many words, read with no Claude to read it (main/triage plainTriage, the preview). */

describe('B-roll asked for in words', () => {
  it('reads what to look for after what is asked for', () => {
    expect(brollAsk('find me B-roll of a city at night')).toBe('a city at night')
    expect(brollAsk('Find me some b roll of rain on a window please.')).toBe('rain on a window')
    expect(brollAsk('can you get photos of the Golden Gate Bridge?')).toBe('the Golden Gate Bridge')
    expect(brollAsk('looking for footage showing people shopping in an Apple Store')).toBe('people shopping in an Apple Store')
    expect(brollAsk('b-roll for a coffee shop morning')).toBe('a coffee shop morning')
  })

  it('leaves words that ask for something else', () => {
    expect(brollAsk('make clips of this stream')).toBeNull()
    expect(brollAsk('tighten it up')).toBeNull()
    expect(brollAsk('find me some b-roll')).toBeNull()
    expect(brollAsk('add captions')).toBeNull()
  })
})
