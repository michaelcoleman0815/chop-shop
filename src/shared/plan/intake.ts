import { currentCut, filledIn, fillMode, fillNotice, resolveCut, type EditDoc } from '../edit'
import { clock } from '../presets/preset'
import { DEFAULT_PROFILE, profileById, suggestProfile, takesOf, type CuttingProfile } from '../raw'

/**
 * What is said of footage just made into an edit, the same wherever it came in: dropped into the window
 * (useCutalong) or handed over by Claude Code through the `cutalong` command (main/cli-footage).
 */

/** "a", "a and b", "a, b and c". */
export function listOf(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** The profile an edit is cut with: its own, the brand's niche, what its words suggest, or a talking head. */
export function profileFor(doc: EditDoc, niche: string): CuttingProfile {
  return profileById(doc.profile) ?? profileById(niche) ?? suggestProfile(doc.words)?.profile ?? DEFAULT_PROFILE
}

/**
 * The takes found in a fresh recording, in a sentence for the first reply:
 * "I found 14 lines said more than once and 9 false starts." Empty when none.
 */
export function takesFound(doc: EditDoc): string {
  const analyses = takesOf(doc)
  const lines = analyses.reduce((n, a) => n + a.groups.length, 0)
  const starts = analyses.reduce((n, a) => n + a.restarts.length, 0)
  if (lines === 0 && starts === 0) return ''
  const parts: string[] = []
  if (lines > 0) parts.push(lines === 1 ? 'one line said more than once' : `${lines} lines said more than once`)
  if (starts > 0) parts.push(starts === 1 ? 'one false start' : `${starts} false starts`)
  return `I found ${parts.join(' and ')}.`
}

/** A recording whose sound was swapped for a better one, lined up by ear. */
export interface LinedUp {
  name: string
  sound: string
  offsetSec: number
}

/** Where the better sound went, in one sentence with the numbers. */
export function describeLined(lined: LinedUp[]): string | null {
  if (lined.length === 0) return null
  if (lined.length === 1) {
    const l = lined[0]
    const at =
      l.offsetSec >= 0
        ? `${l.offsetSec.toFixed(2)} s into ${l.sound}`
        : `${(-l.offsetSec).toFixed(2)} s before ${l.sound} starts`
    return `The sound is from ${l.sound}, lined up by ear: ${l.name} starts ${at}.`
  }
  const sounds = [...new Set(lined.map((l) => l.sound))]
  return `The sound is from ${listOf(sounds)}, lined up by ear under all ${lined.length} clips.`
}

/** How long new footage runs and what was heard in it: "talk.mov runs 3:20: 512 words in 40 beats." */
export function footageRuns(doc: EditDoc, names: string[]): string {
  const one = names.length === 1
  const runs = `${one ? names[0] : `The ${names.length} clips`} ${one ? 'runs' : 'run'} ${clock(resolveCut(currentCut(doc), doc.words, doc.sources).durationSec)}`
  return doc.words.length > 0 ? `${runs}: ${doc.words.length} words in ${currentCut(doc).beats.length} beats.` : `${runs}.`
}

/** What was noticed while footage came in, in a few sentences: the better sound, what the pictures show, the kind of video it sounds like. */
export function intakeNotes(
  doc: EditDoc,
  read: { lined?: LinedUp[]; notice?: string | null; intake?: { sentence: string } },
  niche: string
): string {
  const suggested = niche ? null : suggestProfile(doc.words)
  return [
    describeLined(read.lined ?? []) ?? '',
    read.notice ?? '',
    read.intake?.sentence ?? '',
    suggested && suggested.profile.id !== DEFAULT_PROFILE.id
      ? `It sounds like a ${suggested.profile.name.toLowerCase()} video, so I'll cut it as one.`
      : '',
    // Clips of another shape than the frame, shown whole on a blurred copy (edit/fill).
    fillNotice([], filledIn(doc), fillMode(currentCut(doc))) ?? ''
  ]
    .filter(Boolean)
    .join(' ')
}
