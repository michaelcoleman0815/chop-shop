import type { Cut } from '../edit/schema'

/** The cut with its page left off: the recording in the frame, with captions of the plain kind. */
export function offStage(cut: Cut): Cut {
  const { stage: _stage, ...rest } = cut
  return { ...rest, captions: { ...cut.captions, preset: 'sermon', position: 'middle' } }
}

const plain = new WeakMap<Cut, Cut>()

/**
 * The cut as it is drawn anywhere its page has not been made: a page is baked as the clip is exported, and its words are
 * laid out for that, so over the recording itself they would sit anywhere. The same cut gives the same answer back.
 */
export function plainCut(cut: Cut): Cut {
  if (!cut.stage) return cut
  const had = plain.get(cut)
  if (had) return had
  const made = offStage(cut)
  plain.set(cut, made)
  return made
}
