import { describe, expect, it } from 'vitest'
import { createDoc, currentCut, currentVersion, wordsFromTranscript } from '../edit'
import { versionOf, type VersionInput } from './version'

/**
 * Changes made into a version (shared/plan/version.ts), as the window makes
 * them and Claude Code's `cutalong apply` does through the same function.
 */

const doc = createDoc({
  id: 'v',
  title: 'V',
  source: { id: 's1', path: '/a.mov', durationSec: 10, width: 1920, height: 1080, fps: 30 },
  words: wordsFromTranscript(
    [
      { text: 'One.', startSec: 0.5, endSec: 0.9 },
      { text: 'Two.', startSec: 3, endSec: 3.4 },
      { text: 'Three.', startSec: 6, endSec: 6.4 }
    ],
    's1'
  )
})

const input: VersionInput = { never: [], hideJumps: false, cutouts: { person: false, objects: false }, fallback: 'Changed.' }

describe('changes made into a version', () => {
  it('makes a new version that says what changed in the app’s words', () => {
    const beats = currentCut(doc).beats.map((b) => b.id)
    const made = versionOf(doc, [{ op: 'remove', beats: [beats[1]] }], input)
    expect(made?.n).toBe(currentVersion(doc).n + 1)
    expect(currentCut(made!.next).beats.map((b) => b.id)).toEqual([beats[0], beats[2]])
    expect(made!.summary).not.toBe('Changed.')
    expect(made!.applied).toHaveLength(1)
  })

  it('makes none when nothing applies, or the cut is as it was', () => {
    expect(versionOf(doc, [{ op: 'remove', beats: ['b99'] }], input)).toBeNull()
    expect(versionOf(doc, [], input)).toBeNull()
  })

  it('leaves out what the brand never uses, and says what it left', () => {
    const second = currentCut(doc).beats[1].id
    let left: string[] = []
    const made = versionOf(
      doc,
      [{ op: 'transition', beats: [second], kind: 'dissolve', sec: 0.5 }],
      { ...input, never: ['transition'] },
      (l) => (left = l)
    )
    expect(made).toBeNull()
    expect(left.join(' ')).toMatch(/transition/)
  })

  it('names the version as asked, and folds into the newest when asked to', () => {
    const beats = currentCut(doc).beats.map((b) => b.id)
    const named = versionOf(doc, [{ op: 'remove', beats: [beats[2]] }], { ...input, name: (said) => `On the ending: ${said}` })
    expect(named?.summary).toMatch(/^On the ending: /)
    const once = versionOf(doc, [{ op: 'remove', beats: [beats[2]] }], input)!
    const folded = versionOf(once.next, [{ op: 'remove', beats: [beats[1]] }], { ...input, amend: true })
    expect(folded?.n).toBe(once.n)
    expect(currentCut(folded!.next).beats).toHaveLength(1)
  })
})
