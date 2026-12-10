import { describe, expect, it } from 'vitest'
import {
  STEADY_BED,
  STOP_DB,
  applyOps,
  bedKeys,
  bedParts,
  bedSections,
  bedStretches,
  createDoc,
  currentCut,
  duckingKeys,
  levelAt,
  liftKeys,
  partTrackSec,
  resolveCut,
  stepKeys,
  stopSpans,
  sumKeys,
  wordsFromTranscript,
  type Cut,
  type EditDoc,
  type Music
} from './index'

/** Sentences of four words, each 0.3 s long and 0.1 s apart, `gap` seconds between sentences. */
function talk(sentences: number, gap = 1): EditDoc {
  const said: { text: string; startSec: number; endSec: number }[] = []
  let t = 0.5
  for (let s = 0; s < sentences; s++) {
    for (let i = 0; i < 4; i++) {
      said.push({ text: i === 3 ? `end${s}.` : `word${s}${i}`, startSec: t, endSec: t + 0.3 })
      t += i === 3 ? 0.3 + gap : 0.4
    }
  }
  const source = { id: 's1', path: '/take.mov', durationSec: Math.ceil(t) + 1, width: 1920, height: 1080, fps: 30 }
  return createDoc({ id: 'd', title: 't', source, words: wordsFromTranscript(said, 's1') })
}

const BED: Music = { path: '/bed.mp3', inSec: 0, fadeOutSec: 2, ...STEADY_BED }

describe('the bed’s lifts', () => {
  it('plays the opening up, drops as the video proper starts, and comes up for the ending', () => {
    const keys = liftKeys(10, 8, 50, 6, 60)
    expect(levelAt(keys, 0)).toBe(8)
    expect(levelAt(keys, 9.6)).toBe(8)
    // The drop is over by 0.5 s after the hook's last word.
    expect(levelAt(keys, 10.5)).toBe(0)
    expect(levelAt(keys, 30)).toBe(0)
    expect(levelAt(keys, 48.9)).toBe(0)
    expect(levelAt(keys, 51)).toBeCloseTo(6, 6)
    expect(levelAt(keys, 60)).toBe(6)
  })

  it('leaves out a lift with no height or no place, and an ending too close to the opening', () => {
    expect(liftKeys(10, 0, null, 6, 60)).toEqual([])
    expect(levelAt(liftKeys(null, 8, 50, 6, 60), 0)).toBe(0)
    expect(levelAt(liftKeys(null, 8, 50, 6, 60), 55)).toBe(6)
    const close = liftKeys(10, 8, 13, 6, 20)
    expect(levelAt(close, 19)).toBe(0)
  })

  it('adds to the dips under the words', () => {
    const ducks = [
      { t: 2, db: 0 },
      { t: 2.2, db: -3 },
      { t: 30, db: -3 },
      { t: 30.5, db: 0 }
    ]
    const keys = sumKeys(ducks, liftKeys(10, 8, 50, 6, 60))
    expect(levelAt(keys, 1)).toBe(8)
    expect(levelAt(keys, 5)).toBe(5)
    expect(levelAt(keys, 20)).toBe(-3)
    expect(levelAt(keys, 40)).toBe(0)
    expect(levelAt(keys, 59)).toBe(6)
    expect(sumKeys(ducks, [])).toBe(ducks)
  })
})

describe('where the bed’s lifts fall in a cut', () => {
  it('lifts whole beats for at least the first 5 s, and at least the last tenth of the video', () => {
    const doc = talk(30)
    const cut = currentCut(doc)
    const resolved = resolveCut(cut, doc.words, doc.sources)
    const { openEnd, endStart } = bedStretches(resolved, cut)
    // Short beats: the opening runs to the end of the first beat that reaches 5 s.
    expect(resolved.beats[0].outEnd).toBeLessThan(5)
    const opening = resolved.beats.find((b) => b.outEnd >= 5)
    expect(openEnd).toBe(opening?.outEnd)
    expect(openEnd).toBeLessThan(15)
    // The ending starts at a beat, at least a tenth of the video from the end.
    const least = resolved.durationSec / 10
    expect(resolved.beats.some((b) => b.outStart === endStart)).toBe(true)
    expect(resolved.durationSec - (endStart as number)).toBeGreaterThanOrEqual(least)
    const next = resolved.beats.find((b) => b.outStart > (endStart as number))
    expect(resolved.durationSec - (next?.outStart ?? 0)).toBeLessThan(least)
  })

  it('cuts a long first beat short at a word inside the first 15 s, and a long last one to the last 40 s', () => {
    const doc = talk(40, 0.2)
    // One beat for the whole talk: every sentence joined.
    const first = currentCut(doc).beats[0]
    const cut = { ...currentCut(doc), beats: [{ ...first, to: doc.words[doc.words.length - 1].id }] }
    const resolved = resolveCut(cut, doc.words, doc.sources)
    expect(resolved.beats).toHaveLength(1)
    const { openEnd, endStart } = bedStretches(resolved, cut)
    expect(openEnd).toBeLessThanOrEqual(15)
    expect(resolved.words.some((w) => w.outEnd === openEnd)).toBe(true)
    expect(endStart).toBeGreaterThanOrEqual(resolved.durationSec - 40)
    expect(resolved.words.some((w) => w.outStart === endStart)).toBe(true)
  })

  it('lifts the cold open, to the end of its last moment', () => {
    const doc = talk(30)
    const opened = applyOps(currentCut(doc), [{ op: 'cold-open', bites: [{ from: 'w80', to: 'w83' }] }], {
      words: doc.words,
      sources: doc.sources
    }).cut
    const resolved = resolveCut(opened, doc.words, doc.sources)
    const last = [...opened.beats].reverse().find((b) => b.coldOpen)
    expect(last).toBeDefined()
    const { openEnd } = bedStretches(resolved, opened)
    expect(openEnd).toBe(resolved.beats.find((b) => b.id === last?.id)?.outEnd)
  })

  it('is the dips alone for a bed with no lifts, as before', () => {
    const doc = talk(10)
    const cut = currentCut(doc)
    const resolved = resolveCut(cut, doc.words, doc.sources)
    const plain = { duckDb: 12 }
    expect(bedKeys(plain, resolved, cut)).toEqual(duckingKeys(resolved.words, 12, resolved.durationSec))
    const lifted = bedKeys(BED, resolved, cut)
    // Under the hook's words: 8 up, 3 down for the speech.
    expect(levelAt(lifted, resolved.words[1].outStart)).toBeCloseTo(5, 6)
    // Under a word in the middle: the dip alone.
    const mid = resolved.words[Math.floor(resolved.words.length / 2)]
    expect(levelAt(lifted, (mid.outStart + mid.outEnd) / 2)).toBeCloseTo(-3, 6)
  })

  it('keeps a bed’s lifts and where it plays when its track is swapped', () => {
    const doc = talk(4)
    const ctx = { words: doc.words, sources: doc.sources }
    const first = applyOps(currentCut(doc), [{ op: 'music', set: { path: '/a.mp3', ...STEADY_BED } }], ctx).cut
    const swapped = applyOps(first, [{ op: 'music', set: { path: '/b.mp3' } }], ctx).cut
    expect(swapped.music).toMatchObject({ path: '/b.mp3', ...STEADY_BED })
  })
})

/** The talk with this bed, resolved. */
function withBed(doc: EditDoc, music: Music): { cut: Cut; resolved: ReturnType<typeof resolveCut> } {
  const cut = { ...currentCut(doc), music }
  return { cut, resolved: resolveCut(cut, doc.words, doc.sources) }
}
const word = (r: ReturnType<typeof resolveCut>, id: string): { outStart: number; outEnd: number } =>
  r.words.find((w) => w.id === id) as { outStart: number; outEnd: number }

describe('the bed’s stops', () => {
  it('drops out a little before the line, silent under it, and comes back as the next line starts', () => {
    const doc = talk(10, 0.5)
    const { cut, resolved } = withBed(doc, { ...BED, stops: [{ from: 'w5', to: 'w8' }] })
    const [span] = stopSpans(cut.music as Music, resolved)
    expect(span.startSec).toBeCloseTo(word(resolved, 'w5').outStart - 0.08, 6)
    expect(span.endSec).toBeCloseTo(word(resolved, 'w9').outStart, 6)
    expect(span.back).toBe('w9')
    const keys = bedKeys(cut.music as Music, resolved, cut)
    expect(levelAt(keys, (span.startSec + span.endSec) / 2)).toBeLessThan(STOP_DB + 10)
    expect(levelAt(keys, span.startSec - 0.05)).toBeGreaterThan(-10)
    expect(levelAt(keys, span.endSec + 0.05)).toBeGreaterThan(-10)
    // The step down and back up are each over in a few hundredths of a second.
    expect(levelAt(keys, span.startSec)).toBeLessThan(STOP_DB + 10)
    expect(levelAt(keys, span.endSec + 0.03)).toBeGreaterThan(-10)
  })

  it('holds past a line nothing follows, and stops no longer than 6 s, coming back on a word', () => {
    // The last line: nothing follows it.
    const ending = talk(3, 0.5)
    const a = withBed(ending, { ...BED, stops: [{ from: 'w9', to: 'w12' }] })
    const [held] = stopSpans(a.cut.music as Music, a.resolved)
    expect(held.endSec).toBeCloseTo(Math.min(a.resolved.durationSec, word(a.resolved, 'w12').outEnd + 0.6), 6)
    expect(held.back).toBeNull()
    const run = talk(10, 0.2)
    const b = withBed(run, { ...BED, stops: [{ from: 'w1', to: 'w16' }] })
    const [long] = stopSpans(b.cut.music as Music, b.resolved)
    expect(long.endSec - long.startSec).toBeLessThanOrEqual(6)
    expect(long.back).not.toBeNull()
    expect(long.endSec).toBeCloseTo(word(b.resolved, long.back as string).outStart, 6)
  })

  it('leaves out a stop whose words do not play, and makes stops that run into each other one', () => {
    const doc = talk(10, 0.5)
    const ctx = { words: doc.words, sources: doc.sources }
    const struck = applyOps({ ...currentCut(doc), music: { ...BED, stops: [{ from: 'w5', to: 'w8' }] } }, [
      { op: 'strike', from: 'w5', to: 'w8' }
    ], ctx).cut
    expect(stopSpans(struck.music as Music, resolveCut(struck, doc.words, doc.sources))).toEqual([])
    const { cut, resolved } = withBed(doc, { ...BED, stops: [{ from: 'w5', to: 'w6' }, { from: 'w6', to: 'w8' }] })
    const spans = stopSpans(cut.music as Music, resolved)
    expect(spans).toHaveLength(1)
    expect(spans[0].endSec).toBeCloseTo(word(resolved, 'w9').outStart, 6)
  })

  it('keeps a step where two curves meet, rather than ramping across it', () => {
    const step = [
      { t: 0, db: 0 },
      { t: 5, db: 0 },
      { t: 5, db: -80 },
      { t: 8, db: -80 },
      { t: 8, db: 0 }
    ]
    const keys = sumKeys([{ t: 0, db: -3 }, { t: 10, db: -3 }], step)
    expect(levelAt(keys, 4.999)).toBeCloseTo(-3, 3)
    expect(levelAt(keys, 5.001)).toBeCloseTo(-83, 3)
    expect(levelAt(keys, 8.001)).toBeCloseTo(-3, 3)
  })
})

describe('the bed’s sections', () => {
  it('steps from a beat until the next section, landing with the cut', () => {
    const doc = talk(10, 0.5)
    const beats = currentCut(doc).beats
    const { cut, resolved } = withBed(doc, { ...BED, sections: [{ beat: beats[2].id, db: 10 }, { beat: beats[4].id }] })
    const placed = bedSections(cut.music as Music, resolved)
    expect(placed.map((s) => s.db)).toEqual([10, 0])
    const keys = stepKeys(placed, resolved.durationSec)
    const at = (i: number): number => resolved.beats.find((b) => b.id === beats[i].id)?.outStart as number
    expect(levelAt(keys, at(2) - 0.2)).toBe(0)
    expect(levelAt(keys, at(2))).toBeCloseTo(5, 6)
    expect(levelAt(keys, at(2) + 0.2)).toBe(10)
    expect(levelAt(keys, at(4) - 0.2)).toBe(10)
    expect(levelAt(keys, at(4) + 0.2)).toBe(0)
    // A step from the first beat sits there from the start.
    const first = withBed(doc, { ...BED, sections: [{ beat: beats[0].id, db: -6 }] })
    expect(levelAt(stepKeys(bedSections(first.cut.music as Music, first.resolved), 60), 0)).toBe(-6)
  })

  it('changes track at a section, the bed’s own playing before it', () => {
    const doc = talk(10, 0.5)
    const beats = currentCut(doc).beats
    const track = { path: '/b.mp3', inSec: 0.5, lufs: -10, durationSec: 30 }
    const { resolved } = withBed(doc, { ...BED, sections: [{ beat: beats[3].id, track }] })
    const parts = bedParts({ ...BED, sections: [{ beat: beats[3].id, track }] }, resolved)
    const change = resolved.beats.find((b) => b.id === beats[3].id)?.outStart as number
    expect(parts.map((p) => p.track.path)).toEqual(['/bed.mp3', '/b.mp3'])
    expect(parts[0].endSec).toBe(change)
    expect(parts[1]).toMatchObject({ startSec: change, endSec: resolved.durationSec })
    expect(partTrackSec(parts[1], change + 1)).toBeCloseTo(1.5, 6)
    // Looped as the export loops it.
    expect(partTrackSec(parts[1], change + 31)).toBeCloseTo(1.5, 6)
    // A change on the first beat plays from the start, in place of the bed's own track.
    const instead = bedParts({ ...BED, sections: [{ beat: beats[0].id, track }] }, resolved)
    expect(instead.map((p) => p.track.path)).toEqual(['/b.mp3'])
  })
})

describe('the music-stop and music-section ops', () => {
  const doc = talk(10, 0.5)
  const ctx = { words: doc.words, sources: doc.sources }
  const bedded = applyOps(currentCut(doc), [{ op: 'music', set: { path: '/a.mp3', ...STEADY_BED } }], ctx).cut

  it('puts a stop on a line, in place of one it touches, and takes it away with off', () => {
    const once = applyOps(bedded, [{ op: 'music-stop', from: 'w8', to: 'w5' }], ctx).cut
    expect(once.music?.stops).toEqual([{ from: 'w5', to: 'w8' }])
    const moved = applyOps(once, [{ op: 'music-stop', from: 'w7', to: 'w8' }], ctx).cut
    expect(moved.music?.stops).toEqual([{ from: 'w7', to: 'w8' }])
    const two = applyOps(moved, [{ op: 'music-stop', from: 'w1', to: 'w2' }], ctx).cut
    expect(two.music?.stops).toHaveLength(2)
    const off = applyOps(two, [{ op: 'music-stop', from: 'w1', to: 'w1', off: true }], ctx).cut
    expect(off.music?.stops).toEqual([{ from: 'w7', to: 'w8' }])
    // A new track keeps its stops and sections: they belong to the lines, not the track.
    const swapped = applyOps(off, [{ op: 'music', set: { path: '/b.mp3' } }], ctx).cut
    expect(swapped.music?.stops).toEqual([{ from: 'w7', to: 'w8' }])
  })

  it('stops only under a line, and only music there is', () => {
    expect(applyOps(currentCut(doc), [{ op: 'music-stop', from: 'w1', to: 'w2' }], ctx).rejected).toHaveLength(1)
    expect(applyOps(bedded, [{ op: 'music-stop', from: 'w1', to: 'w40' }], ctx).rejected[0]?.reason).toMatch(/a line/)
  })

  it('puts a section on a beat in place of the one it had, and takes it away with off', () => {
    const b = bedded.beats[3].id
    const up = applyOps(bedded, [{ op: 'music-section', beat: b, db: 6 }], ctx).cut
    expect(up.music?.sections).toEqual([{ beat: b, db: 6 }])
    const track = { path: '/c.mp3', inSec: 0.4 }
    const changed = applyOps(up, [{ op: 'music-section', beat: b, db: 6, track }], ctx).cut
    expect(changed.music?.sections).toEqual([{ beat: b, db: 6, track }])
    expect(applyOps(changed, [{ op: 'music-section', beat: b, off: true }], ctx).cut.music?.sections).toBeUndefined()
    expect(applyOps(bedded, [{ op: 'music-section', beat: 'b999', db: 6 }], ctx).rejected).toHaveLength(1)
  })
})
