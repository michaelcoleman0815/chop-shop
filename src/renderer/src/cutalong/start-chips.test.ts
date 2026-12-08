import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Composer } from './components/Composer'
import { chipOf, START_CHIPS, withChip } from './start-chips'

/**
 * The kinds of video under the composer on Start (start-chips.ts): each
 * writes its ask, open at the end for the person to finish, and never
 * throws away what they had already typed.
 */

const [talk, short, , , vlog] = START_CHIPS

describe('the kinds of video on Start', () => {
  it('writes each kind’s ask, open at the end, into an empty composer', () => {
    expect(withChip('', talk)).toBe(talk.ask)
    expect(withChip('   ', short)).toBe(short.ask)
    for (const c of START_CHIPS) expect(c.ask).toMatch(/ $/)
  })

  it('keeps what was typed first as the end of the ask', () => {
    expect(withChip('my new laptop review', talk)).toBe(`${talk.ask}my new laptop review`)
  })

  it('swaps one kind’s ask for another and keeps the words after it', () => {
    const typed = `${talk.ask}Google’s new laptop`
    expect(chipOf(typed)).toBe(talk)
    expect(withChip(typed, short)).toBe(`${short.ask}Google’s new laptop`)
    expect(withChip(typed, talk)).toBe(typed)
    expect(chipOf(withChip(typed, vlog))).toBe(vlog)
  })

  it('says what goes in each ask’s open end, to show pale after the caret until it is written', () => {
    for (const c of START_CHIPS) expect(c.blank).toMatch(/^[a-z]/)
    expect(talk.blank).toBe('your topic')
  })

  it('reads no kind from words that do not start with one', () => {
    expect(chipOf('tighten this up')).toBeNull()
    expect(chipOf('')).toBeNull()
  })

  it('only asks for what Cutalong does, and names the road each takes', () => {
    // Clips and podcasts say "clips", which main/triage reads as clips from a long recording; a vlog says vlog.
    expect(START_CHIPS.map((c) => c.label)).toEqual(['Talking head', 'Short', 'Clips from a long video', 'Podcast', 'Vlog'])
    expect(START_CHIPS.find((c) => c.id === 'clips')?.ask).toMatch(/\bclip\b/)
    expect(START_CHIPS.find((c) => c.id === 'podcast')?.ask).toMatch(/\bclips\b/)
    expect(vlog.ask).toMatch(/\bvlog\b/)
  })

  it('shows the kinds as toggle buttons under the composer, and Improve beside Send, off until there are words', () => {
    const html = renderToStaticMarkup(
      createElement(Composer, {
        placeholder: 'Drop a video, or say what you need',
        presets: [],
        onSubmit: () => undefined,
        chips: START_CHIPS,
        onImprove: async () => null
      })
    )
    expect(html).toContain('role="group" aria-label="What kind of video"')
    expect(html.match(/class="cl-chip" aria-pressed="false"/g)).toHaveLength(START_CHIPS.length)
    expect(html).toMatch(/aria-label="Improve my ask" title="Improve my ask" class="cl-icon-btn cl-spark" disabled=""/)
    // Improve sits before Send, on the composer's one line.
    expect(html.indexOf('Improve my ask')).toBeLessThan(html.indexOf('aria-label="Send"'))
  })

  it('shows neither in the thread, where the composer has no kinds and no Improve', () => {
    const html = renderToStaticMarkup(
      createElement(Composer, { placeholder: 'Reply', presets: [], onSubmit: () => undefined })
    )
    expect(html).not.toContain('cl-kinds')
    expect(html).not.toContain('cl-spark')
  })
})
