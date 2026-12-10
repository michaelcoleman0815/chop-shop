import { describe, expect, it } from 'vitest'
import {
  applyOps,
  createDoc,
  currentCut,
  placeSfx,
  resolveCut,
  STEADY_BED,
  stopSpans,
  wordsFromTranscript,
  type Cut,
  type EditDoc,
  type Music
} from '../edit'
import { changeOps, stepOps, stopLine, stopOps, verdictLine } from './music'
import { describePlan } from './plan'

/** Sentences of five words, 0.45 s apart, with a longer pause after every fifth: a section of 12 s. */
function talk(sentences: number): EditDoc {
  const said: { text: string; startSec: number; endSec: number }[] = []
  let t = 0.5
  for (let s = 0; s < sentences; s++) {
    for (let i = 0; i < 5; i++) {
      said.push({ text: i === 4 ? `end${s}.` : `word${s}${i}`, startSec: t, endSec: t + 0.35 })
      t += 0.45
    }
    t += (s + 1) % 5 === 0 ? 1.4 : 0.35
  }
  const source = { id: 's1', path: '/a.mov', durationSec: Math.ceil(t) + 1, width: 1920, height: 1080, fps: 30 }
  return createDoc({ id: 'd', title: 't', source, words: wordsFromTranscript(said, 's1') })
}

const BED: Music = { path: '/bed.mp3', inSec: 0, fadeOutSec: 2, ...STEADY_BED }
const bedded = (doc: EditDoc): Cut => ({ ...currentCut(doc), music: BED })
const ctx = (doc: EditDoc) => ({ words: doc.words, sources: doc.sources, assets: doc.assets })

describe('/music stop', () => {
  it('stops the music under the sentence at the playhead', () => {
    const doc = talk(8)
    const cut = bedded(doc)
    const resolved = resolveCut(cut, doc.words, doc.sources)
    const w7 = resolved.words.find((w) => w.id === 'w7')
    const line = stopLine(doc, cut, { at: w7?.outStart })
    expect(line).toMatchObject({ from: 'w6', to: 'w10' })
  })

  it('stops it under a picked stretch’s words when they make a line, or else its first sentence', () => {
    const doc = talk(8)
    const cut = bedded(doc)
    const beatOf = (id: string): string => cut.beats.find((b) => b.from === id)?.id as string
    expect(stopLine(doc, cut, { picked: [beatOf('w6')] })).toMatchObject({ from: 'w6', to: 'w10' })
    // Three sentences picked run past 5.5 s: the first of them.
    const three = [beatOf('w6'), beatOf('w11'), beatOf('w16')]
    expect(stopLine(doc, cut, { picked: three })).toMatchObject({ from: 'w6', to: 'w10' })
    expect(stopLine(doc, cut, {})).toBeNull()
  })

  it('brings the music back with a riser that lands as the next line starts', () => {
    const doc = talk(8)
    const cut = bedded(doc)
    const line = stopLine(doc, cut, { at: 3 })
    if (!line) throw new Error('no line')
    const ops = stopOps(doc, cut, line, true)
    expect(ops[0]).toEqual({ op: 'music-stop', from: line.from, to: line.to })
    const done = applyOps(cut, ops, ctx(doc))
    expect(done.rejected).toEqual([])
    const resolved = resolveCut(done.cut, doc.words, doc.sources)
    const [span] = stopSpans(done.cut.music as Music, resolved)
    const [riser] = placeSfx(done.cut.beats, resolved)
    expect(riser.sfx.kind).toBe('riser')
    // A riser ends on its moment: the music's return.
    expect(riser.atSec).toBeCloseTo(span.endSec, 6)
    expect(stopOps(doc, cut, line, false)).toHaveLength(1)
  })
})

describe('/music change and stepping a stretch', () => {
  it('changes the track from the beat at hand, keeping its step; from the first beat, it swaps the bed', () => {
    const doc = talk(8)
    const cut = bedded(doc)
    const track = { path: '/b.mp3', inSec: 0.3 }
    expect(changeOps(doc, cut, cut.beats[0].id, track)).toEqual([{ op: 'music', set: track }])
    const stepped = { ...cut, music: { ...BED, sections: [{ beat: cut.beats[3].id, db: 6 }] } }
    expect(changeOps(doc, stepped, cut.beats[3].id, track)).toEqual([
      { op: 'music-section', beat: cut.beats[3].id, track, db: 6 }
    ])
  })

  it('steps a picked stretch and puts it back where it was after it, again and again', () => {
    const doc = talk(8)
    const cut = bedded(doc)
    const [b2, b3, b4] = [cut.beats[2].id, cut.beats[3].id, cut.beats[4].id]
    const once = applyOps(cut, stepOps(doc, cut, [b2, b3], 6), ctx(doc)).cut
    expect(once.music?.sections).toEqual(expect.arrayContaining([{ beat: b2, db: 6 }, { beat: b4 }]))
    const twice = applyOps(once, stepOps(doc, once, [b2, b3], 6), ctx(doc)).cut
    expect(twice.music?.sections).toEqual(expect.arrayContaining([{ beat: b2, db: 12 }, { beat: b4 }]))
    const back = applyOps(twice, stepOps(doc, twice, [b2, b3], -12), ctx(doc)).cut
    expect(back.music?.sections?.find((s) => s.beat === b2)?.db).toBeUndefined()
  })
})

describe('the verdict /all stops the music under', () => {
  it('is the first line of the last section, in a video of a minute or more', () => {
    const doc = talk(30)
    const line = verdictLine(doc, currentCut(doc))
    // The last section is sentences 26 to 30; its first line is sentence 26, words w126 to w130.
    expect(line).toMatchObject({ from: 'w126', to: 'w130' })
    expect(verdictLine(talk(8), currentCut(talk(8)))).toBeNull()
  })
})

describe('what the reply says', () => {
  it('names the line the music stops under, the track it changes to, and when', () => {
    const doc = talk(8)
    const cut = bedded(doc)
    const before = resolveCut(cut, doc.words, doc.sources)
    const line = stopLine(doc, cut, { at: 3 })
    if (!line) throw new Error('no line')
    const ops = [
      ...stopOps(doc, cut, line, false),
      { op: 'music-section' as const, beat: cut.beats[4].id, track: { path: '/music/Lofi study loop.mp3', inSec: 0 } }
    ]
    const done = applyOps(cut, ops, ctx(doc)).cut
    const after = resolveCut(done, doc.words, doc.sources)
    const said = describePlan(ops, before, after, done)
    expect(said).toContain('The music stops dead under “word10 word11 word12 word13 end1” at 0:0')
    expect(said).toContain('and comes back as the next line starts')
    expect(said).toMatch(/the music changes to Lofi study loop from 0:\d\d/)
    const stepped = stepOps(doc, cut, [cut.beats[2].id], 6)
    const steppedCut = applyOps(cut, stepped, ctx(doc)).cut
    expect(describePlan(stepped, before, resolveCut(steppedCut, doc.words, doc.sources), steppedCut)).toMatch(
      /^The music sits 6 dB louder from 0:\d\d and the music is back at its level from 0:\d\d\./
    )
  })
})
