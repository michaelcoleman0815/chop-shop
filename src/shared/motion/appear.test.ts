import { describe, expect, it } from 'vitest'
import { partsOf } from './appear'
import { frameFor } from './theme'
import type { Layer } from './types'

/**
 * When a graphic's parts land, read off its layers: the first thing seen, then each burst of things coming into view
 * that brings words or a picture, a group holding back what is in it.
 */

const START = 10
const END = 16
/** Fades in over 0.2 s from `at` seconds into the graphic: seen 0.1 s after. */
const fadeAt = (at: number) => ({
  opacity: { keys: [{ t: at, v: 0, ease: 'linear' as const }, { t: at + 0.2, v: 1 }] }
})
/** Fading in from `at`, or there from the start. */
const fades = (at: number) => (at > 0 ? { transform: fadeAt(at) } : {})
const text = (words: string, at = 0, extra: Record<string, unknown> = {}): Layer =>
  ({
    kind: 'text',
    text: words,
    start: START,
    end: END,
    font: { family: 'Inter', size: 40 },
    ...(at > 0 ? { transform: fadeAt(at) } : {}),
    ...extra
  }) as unknown as Layer
const shape = (at = 0): Layer =>
  ({
    kind: 'shape',
    shape: { type: 'rect', w: 100, h: 20 },
    start: START,
    end: END,
    ...(at > 0 ? { transform: fadeAt(at) } : {})
  }) as unknown as Layer
const icon = (at = 0): Layer =>
  ({ kind: 'image', icon: 'check', start: START, end: END, ...fades(at) }) as unknown as Layer
const group = (children: Layer[], at = 0): Layer =>
  ({ kind: 'group', start: START, end: END, children, ...fades(at) }) as unknown as Layer

describe('when a graphic’s parts land', () => {
  it('lands the graphic, then each row as its picture and words come into view', () => {
    const rows = [group([icon(), text('Battery', 0.15)], 1), group([icon(), text('Screen', 0.15)], 2.5)]
    const parts = partsOf([shape(), ...rows])
    expect(parts).toHaveLength(3)
    expect(parts[0]).toBeCloseTo(START, 1)
    expect(parts[1]).toBeCloseTo(START + 1.1, 1)
    expect(parts[2]).toBeCloseTo(START + 2.6, 1)
  })

  it('holds back what is in a group until the group is seen', () => {
    const parts = partsOf([shape(), group([text('Seen with its group')], 2)])
    expect(parts[1]).toBeCloseTo(START + 2.1, 1)
  })

  it('makes one part of a plate, a line and words landing close together, and none of a line on its own', () => {
    // A line, its plate 0.2 s later and the words 0.2 s after that: one part, as the line lands.
    expect(partsOf([shape(), shape(0.1), text('Row', 0.3)])).toEqual([START])
    // A dot that moves in later brings no words: it is not a part.
    expect(partsOf([text('Row'), shape(3)])).toEqual([START])
  })

  it('sees a line that draws itself on once it has drawn some of itself', () => {
    const line = {
      ...shape(),
      trim: { end: { keys: [{ t: 1, v: 0, ease: 'linear' }, { t: 2, v: 1 }] } }
    } as unknown as Layer
    // Drawn a tenth of the way by 1.1 s: seen then, not at its start.
    expect(partsOf([line, text('Row', 1.0)])[0]).toBeCloseTo(START + 1.06, 1)
  })

  it('leaves out the wash a graphic lays down to stand on, given the frame', () => {
    const frame = frameFor({ width: 1080, height: 1920 })
    const wash = { ...shape(), shape: { type: 'rect', w: 1080, h: 900 } } as unknown as Layer
    // The wash is up at once; the first icon comes in half a second later.
    expect(partsOf([wash, group([icon(), text('Movie studios')], 0.5)], frame)[0]).toBeCloseTo(START + 0.6, 1)
    expect(partsOf([wash, group([icon(), text('Movie studios')], 0.5)])[0]).toBeCloseTo(START, 1)
  })

  it('waits for the first spoken word of words that come in as they are said', () => {
    const said = text('Who locks it', 0, {
      spans: [{ text: 'Who ', t: 1.5 }, { text: 'locks ', t: 1.8 }, { text: 'it', t: 2 }],
      animators: [{ by: 'word', timing: 'spoken', duration: 0.3, from: { opacity: 0 } }]
    })
    expect(partsOf([group([said])])[0]).toBeCloseTo(START + 1.65, 2)
  })

  it('has no parts when nothing of it is ever seen', () => {
    const hidden = { opacity: 0 }
    expect(partsOf([{ ...shape(), transform: hidden } as unknown as Layer])).toEqual([])
    expect(partsOf([])).toEqual([])
  })
})
