/**
 * The kinds of video on Start, each a chip under the composer that writes the
 * ask for that kind, ready to finish ("It's about "): the person never has to
 * know how to put it, and can change any word before it goes. Every ask only
 * asks for what Cutalong does, and says which road it takes (main/triage):
 * an edit, clips from a long recording, or a vlog.
 */

export interface StartChip {
  id: string
  label: string
  ask: string
  /**
   * What goes after the ask's open end, shown pale after the caret until the
   * person writes it, so the ask reads as a blank to fill, not words cut off.
   */
  blank: string
}

export const START_CHIPS: StartChip[] = [
  {
    id: 'talk',
    label: 'Talking head',
    ask: 'Take out the retakes, pauses and ums, open on my strongest line, and add captions. It’s about ',
    blank: 'your topic'
  },
  {
    id: 'short',
    label: 'Short',
    ask: 'Make a vertical Short under a minute. Open on the best line and show captions one word at a time. It’s about ',
    blank: 'your topic'
  },
  {
    id: 'clips',
    label: 'Clips from a long video',
    ask: 'Find the moments that stand on their own and make each one a vertical clip with captions. The recording is ',
    blank: 'a talk, a stream or an interview'
  },
  {
    id: 'podcast',
    label: 'Podcast',
    ask: 'Make clips from this episode that follow whoever is talking, each opening on its best line. The people talking are ',
    blank: 'their names'
  },
  {
    id: 'vlog',
    label: 'Vlog',
    ask: 'Make a vlog of today’s clips. Leave out the shaky and repeated ones and tell the day in order. Today I ',
    blank: 'what you did'
  }
]

/** The chip whose ask the words start with, if any. */
export function chipOf(text: string, chips: StartChip[] = START_CHIPS): StartChip | null {
  return chips.find((c) => text.startsWith(c.ask)) ?? null
}

/**
 * The words once a chip is picked. Its ask goes first and what the person
 * wrote after it is kept: another chip's ask is swapped for this one's, and
 * words typed before any chip become the end of the ask ("my new laptop"
 * after "It's about "). Picking the chip already there changes nothing.
 */
export function withChip(text: string, chip: StartChip, chips: StartChip[] = START_CHIPS): string {
  const was = chipOf(text, chips)
  const own = (was ? text.slice(was.ask.length) : text).trim()
  return own ? `${chip.ask}${own}` : chip.ask
}
