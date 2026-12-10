import { describe, expect, it } from 'vitest'
import { pageTextOf } from './page-text'
import { readsLine } from './planner-prompt'

const line = (text: string, y: number) => ({
  text,
  x: 0.1,
  y,
  w: 0.5,
  h: 0.03,
  words: text.split(' ').map((w, i) => ({ text: w, x: 0.1 + i * 0.1, y, w: 0.08, h: 0.03 }))
})

describe('the words on a page', () => {
  it('keeps a page of lines, each word with its box, rounded', () => {
    const page = pageTextOf({ width: 1920, height: 1080, lines: [line('One line', 0.123456789), line('Two', 0.2), line('Three here', 0.3)] })
    expect(page?.lines).toHaveLength(3)
    expect(page?.lines[0].box[1]).toBe(0.1235)
    expect(page?.lines[0].words.map((w) => w.text)).toEqual(['One', 'line'])
  })

  it('takes a picture with fewer than three lines for a photo, not a page', () => {
    expect(pageTextOf({ width: 1920, height: 1080, lines: [line('A sign', 0.5), line(' ', 0.6)] })).toBeNull()
  })

  it('shows the planner what a page says, in order, kept short', () => {
    expect(readsLine(undefined)).toBe('')
    expect(readsLine({ lines: [{ text: 'Epic Games comments' }, { text: 'on   Linux support' }] })).toBe(' | reads: "Epic Games comments / on Linux support"')
    const long = readsLine({ lines: Array.from({ length: 60 }, (_, i) => ({ text: `Line number ${i} of the article` })) })
    expect(long.length).toBeLessThan(940)
    expect(long.endsWith('…"')).toBe(true)
  })
})
