import type { Look } from '../edit/look'
import type { StageSpec } from '../stage/schema'
import type { ClipLook, ClipProfile } from './profile'

/**
 * Which of the looks its kind takes each clip of a set wears (ClipProfile.looks), so a batch is never one look over and
 * over. Looks on a page of the speaker's own (shared/stage) are for a computer that can cut the speaker out; anywhere
 * else a clip wears the kind's plain ones.
 */

/** What is on a clip's own picture that a page has to work round: read off the recording before it is made (main/picture-words). */
export interface ClipPage {
  /** There are words on the wall behind the speaker's head, a verse on the stage's screen: no big word goes over them. */
  busy: boolean
  /** For how much of the clip, 0 to 1; absent, none. */
  under?: number
  /** Bars of words across the foot of the recording, as the edit's page takes them (stage/schema). */
  bars: NonNullable<StageSpec['bars']>
}

/** The looks a clip may wear: those on a page where one can be made, less any its own picture is in the way of. */
export function looksFor(profile: Pick<ClipProfile, 'looks'>, page: ClipPage | null | undefined): ClipLook[] {
  const looks = profile.looks ?? []
  const plain = looks.filter((l) => !l.stage)
  if (!page) return plain
  const staged = looks.filter((l) => l.stage && !(l.needsWall && page.busy))
  return staged.length > 0 ? staged : plain
}

/**
 * Each clip's turn, as its place in the looks it may wear: never the look of the one before it where it has another to
 * wear, nor one that leaves a clip further on no choice but to repeat it, and otherwise the one worn least so far.
 */
export function turnsFor(clips: { profile: ClipProfile; page?: ClipPage | null }[]): number[] {
  const may = clips.map(({ profile, page }) => looksFor(profile, page).map((l) => `${profile.id} ${l.name}`))
  // The fewest repeats from each clip to the end of the set, by the look it wears.
  const after: Map<string, number>[] = []
  for (let k = clips.length - 1; k >= 0; k--) {
    const next = may[k + 1] ?? []
    const least = (name: string): number => (next.length ? Math.min(...next.map((n) => (n === name ? 1 : 0) + after[k + 1].get(n)!)) : 0)
    after[k] = new Map(may[k].map((name) => [name, least(name)]))
  }
  const worn = new Map<string, number>()
  let last = ''
  return may.map((names, k) => {
    if (names.length === 0) return 0
    const cost = (name: string): number => (worn.get(name) ?? 0) + 1000 * ((name === last ? 1 : 0) + after[k].get(name)!)
    const at = names.reduce((best, name, i) => (cost(name) < cost(names[best]) ? i : best), 0)
    last = names[at]
    worn.set(last, (worn.get(last) ?? 0) + 1)
    return at
  })
}

/** How much of the stage's coloured light is on the speaker, 0 to 1, from what it takes to have it off their face (clipping/skin). */
export function lightOn(off: Look | null | undefined): number {
  if (!off) return 0
  // As far as that look ever goes is all of it: a tint of -0.4, or a warmth of 0.3.
  const share = Math.max(-(off.tint ?? 0) / 0.4, (off.temperature ?? 0) / 0.3)
  return Math.round(Math.min(1, Math.max(0, share)) * 100) / 100
}
