import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { commit, createDoc, currentCut, resolveCut, wordsFromTranscript, type EditDoc, type Op, type Source } from '../shared/edit'
import { coverWholeTimeline } from '../shared/premiere/round-trip'
import { cutReply, flipOps, panelLines, readyToCut, runsFor } from '../shared/premiere/panel-cut'
import { padsToShots, withoutFlashes, type Keep } from '../shared/premiere/cut-xmeml'
import { parseXmeml, type XmemlSequence } from '../shared/premiere/xmeml'
import { planPreset } from '../shared/plan/styles'
import { BUILT_IN_PRESETS } from '../shared/presets'
import type { PremiereMedia } from './premiere-cut'
import { keepsOf, musicClips, sliceForPremiere, sliceFrame } from './premiere-slice'

/**
 * A version of an edit made from a Premiere sequence, as a sequence of its
 * own: what is on every frame of every track is checked against the sequence
 * the cut took it from.
 */

const XML = readFileSync(join(__dirname, 'premiere-fixtures', 'sequence.xml'), 'utf8')
const SEQ = parseXmeml(XML) as XmemlSequence
const FPS = SEQ.fps
const DURATION = 450 / FPS
const COPY = '/Users/you/Library/Cutalong/premiere/copy.mp4'
const SONG = '/Users/you/Music/night drive.mp3'

/** A line said twice, the first time broken off, with a long pause after the third. */
const SAID: [string, number, number][] = [
  ['So here is the um', 1.0, 2.2],
  ['So here is the plan.', 2.9, 4.1],
  ['We start with the kitchen.', 4.5, 6.1],
  ['Then the chair goes in.', 9.2, 10.8],
  ['And that is the whole thing.', 11.2, 13.4]
]

const words = SAID.flatMap(([phrase, a, b]) => {
  const said = phrase.split(' ')
  const each = (b - a) / said.length
  return said.map((text, i) => ({ text, startSec: a + i * each, endSec: a + (i + 1) * each - 0.04 }))
})

function imported(source: Partial<Source> = {}): EditDoc {
  const s: Source = { id: 's1', path: COPY, durationSec: DURATION, width: 1920, height: 1080, fps: FPS, ...source }
  return coverWholeTimeline(createDoc({ id: 'p', title: 'Interview', source: s, words: wordsFromTranscript(words, 's1') }))
}

const edit = (doc: EditDoc, ops: Op[]): EditDoc => {
  const r = commit(doc, ops, 'Edit.')
  if (r.rejected.length) throw new Error(JSON.stringify(r.rejected))
  return r.doc
}
const preset = (doc: EditDoc, command: string): Op[] =>
  planPreset(doc, BUILT_IN_PRESETS.find((p) => p.command === command)!, '').ops
const text = (doc: EditDoc): string => resolveCut(currentCut(doc), doc.words, doc.sources).words.map((w) => w.text).join(' ')

const facts = {
  ffmpeg: 'ffmpeg',
  sfxDir: '/tmp/none',
  name: 'Interview v1',
  face: 'Helvetica-Bold',
  uuid: () => 'uuid',
  readMedia: async (path: string): Promise<PremiereMedia> =>
    path === SONG
      ? { durationSec: 60, video: null, channels: 2 }
      : { durationSec: DURATION, video: { width: 1920, height: 1080, fps: FPS, still: false }, channels: 2 },
  makeSound: async () => SONG
}

/** Which file frame each track has on a frame of a sequence. */
function shows(seq: XmemlSequence, frame: number, videoTracks = seq.video.length, audioTracks = seq.audio.length): string[] {
  return [...seq.video.slice(0, videoTracks), ...seq.audio.slice(0, audioTracks)].map((t) => {
    const c = t.clips.find((x) => frame >= x.shownStart && frame < x.shownEnd)
    return c ? `${c.name}:${c.in + (frame - c.start)}${c.enabled ? '' : ' off'}` : '-'
  })
}

describe('a version of a Premiere sequence as a sequence of its own', () => {
  it('gets an edit of the whole sequence ready to cut: its pauses go, and what Premiere shows on its own stays', () => {
    const doc = imported()
    const ready = edit(doc, readyToCut(doc, SEQ))
    expect(text(ready)).toBe(text(doc))
    expect(runsFor(doc, 1)).toBeCloseTo(DURATION, 1)
    // The first second and the pause before the chair are gone, or no longer than speech needs.
    expect(runsFor(ready, 2)).toBeLessThan(DURATION - 2)
    expect(currentCut(ready).beats.filter((b) => b.from === null)).toEqual([])

    // The title is now only in the pause before the chair, so that stretch is something to see.
    const only = { ...SEQ, video: SEQ.video.map((t) => ({ ...t, clips: t.clips.map((c) => (c.kind === 'generatoritem' ? { ...c, start: 200, shownStart: 200, end: 250, shownEnd: 250 } : c)) })) }
    const kept = currentCut(edit(doc, readyToCut(doc, only))).beats.filter((b) => b.from === null)
    expect(kept.length).toBe(1)
    // All of it is there, and the talking either side runs up to it.
    const at = resolveCut(currentCut(edit(doc, readyToCut(doc, only))), doc.words, doc.sources).pieces.filter((p) => p.srcEnd * FPS > 200 && p.srcStart * FPS < 250)
    expect(at[0].srcStart * FPS).toBeLessThan(200)
    expect(at[at.length - 1].srcEnd * FPS).toBeGreaterThan(250)
    for (let i = 1; i < at.length; i++) expect(at[i].srcStart).toBeCloseTo(at[i - 1].srcEnd, 3)
  })

  it('plays on every frame what the sequence had where the cut took it from, on every track', async () => {
    const doc = imported()
    const ready = edit(doc, [...readyToCut(doc, SEQ)])
    const cut = edit(ready, [...preset(ready, 'tighten'), { op: 'captions', set: { on: false } }, { op: 'loudness', lufs: null }])
    expect(text(cut)).not.toContain('um')
    const resolved = resolveCut(currentCut(cut), cut.words, cut.sources)
    const keeps = keepsOf(cut, currentCut(cut), resolved, SEQ)
    expect(keeps.length).toBeGreaterThan(2)
    const made = await sliceForPremiere(cut, XML, { ...facts, readMedia: facts.readMedia })
    const seq = parseXmeml(made.xml) as XmemlSequence
    expect(seq.name).toBe('Interview v1')
    expect([seq.width, seq.height]).toEqual([1920, 1080])
    expect(Math.abs(seq.durationFrames / FPS - resolved.durationSec)).toBeLessThan(0.05)
    for (const k of keeps)
      for (let f = k.picture.start; f < k.picture.end; f++) expect(shows(seq, f, 2, 2), `frame ${f}`).toEqual(shows(SEQ, f + k.shift, 2, 2))
    // The music under it plays straight on, as one piece.
    expect(made.beds).toBe(2)
    const bed = seq.audio[2].clips
    expect(bed.length).toBe(1)
    expect(bed[0].out - bed[0].in).toBe(bed[0].end - bed[0].start)
    // Each word starts where it does in the cut, to the frame.
    for (const w of resolved.words) {
      const said = cut.words.find((x) => x.id === w.id)!
      const k = keeps.find((x) => w.outStart * FPS >= x.sound.start - 0.5 && w.outStart * FPS < x.sound.end)!
      expect(Math.abs(w.outStart * FPS + k.shift - said.startSec * FPS), w.text).toBeLessThan(1)
    }
  })

  it('makes a Short in a tall frame that the picture fills, looking where the speaker is', async () => {
    // Seen right of the middle all the way through.
    const doc = imported({ subject: { hz: 2, x: Array.from({ length: 31 }, () => 0.62) } } as Partial<Source>)
    const ready = edit(doc, readyToCut(doc, SEQ))
    const short = edit(ready, [...preset(ready, 'shorts'), { op: 'loudness', lufs: null }])
    expect(sliceFrame(currentCut(short), SEQ)).toEqual({ width: 1080, height: 1920 })
    const made = await sliceForPremiere(short, XML, facts)
    const seq = parseXmeml(made.xml) as XmemlSequence
    expect([seq.width, seq.height]).toEqual([1080, 1920])
    const first = seq.video[0].clips[0]
    // 1920 x 1080 filling 1920 tall is 178%, closer still where the Short punches in.
    expect(first.motion!.scale).toBeGreaterThan(177)
    // Moved left, so what was right of the middle is in it.
    expect(first.motion!.centerX).toBeLessThan(-0.3)
    // Its captions are text on a track of their own, above everything.
    const top = seq.video[seq.video.length - 1]
    expect(made.captions).toBeGreaterThan(5)
    expect(top.clips.length).toBe(made.captions)
    expect(made.xml).toContain('Cutalong captions')
    for (let i = 1; i < top.clips.length; i++) expect(top.clips[i].start).toBeGreaterThanOrEqual(top.clips[i - 1].end)
  })

  /** The sequence with one shot up to a frame, and another from it. */
  const twoShots = (...at: number[]): XmemlSequence => {
    const c = SEQ.video[0].clips[0]
    const edges = [0, ...at, SEQ.durationFrames]
    const clips = edges.slice(1).map((end, i) => ({ ...c, id: `shot-${i}`, start: edges[i], shownStart: edges[i], end, shownEnd: end }))
    return { ...SEQ, video: [{ enabled: true, clips }] }
  }

  it('stops the room around a line at an edit point of theirs, rather than flashing the next shot', () => {
    const doc = imported()
    const ready = edit(doc, readyToCut(doc, SEQ))
    const id = (said: string): string => ready.words.find((w) => w.text === said)!.id
    // The kitchen goes, so the plan is cut out of: its last word ends at 4.06 s, and their own edit is two frames later.
    const cut = edit(ready, [{ op: 'strike', from: id('We'), to: id('kitchen.') }])
    const plan = ready.words.filter((w) => w.text === 'plan.')[0]
    const seq = twoShots(Math.round(plan.endSec * FPS) + 2)
    const ends = (d: EditDoc): number => Math.round(resolveCut(currentCut(d), d.words, d.sources).pieces.filter((p) => p.srcStart < plan.startSec + 0.01).at(-1)!.srcEnd * FPS)
    expect(ends(cut)).toBeGreaterThan(seq.video[0].clips[0].end)
    const ops = padsToShots(currentCut(cut), cut.words, cut.sources, seq)
    expect(ops).toHaveLength(1)
    const kept = edit(cut, ops)
    expect(ends(kept)).toBe(seq.video[0].clips[0].end)
    expect(text(kept)).toBe(text(cut))
    expect(padsToShots(currentCut(kept), kept.words, kept.sources, seq)).toEqual([])
    // An edit of theirs well inside what is kept is theirs, and so is one where nothing was cut.
    expect(padsToShots(currentCut(cut), cut.words, cut.sources, twoShots(100))).toEqual([])
    expect(padsToShots(currentCut(doc), doc.words, doc.sources, seq)).toEqual([])
  })

  it('covers a flash a word leaves with the picture of the next piece, and leaves the sound', () => {
    const keep = (start: number, end: number, shift: number): Keep => ({ picture: { start, end }, sound: { start, end }, shift })
    const keeps = [keep(0, 104, 0), keep(104, 160, 50)]
    const made = withoutFlashes(keeps, twoShots(100))
    expect(made.map((k) => k.picture)).toEqual([{ start: 0, end: 100 }, { start: 100, end: 160 }])
    expect(made.map((k) => k.sound)).toEqual(keeps.map((k) => k.sound))
    // The other way round: the piece before goes on over it.
    expect(withoutFlashes([keep(0, 80, 0), keep(80, 160, 116)], twoShots(200)).map((k) => k.picture)).toEqual([{ start: 0, end: 84 }, { start: 84, end: 160 }])
    // With another shot on both sides there is nothing to cover it with, and a shot that stays is no flash.
    for (const same of [twoShots(100, 157), twoShots(60)]) expect(withoutFlashes(keeps, same)).toEqual(keeps)
  })

  it('counts the clips of the person’s own files, and not a title of theirs', async () => {
    const made = await sliceForPremiere(imported(), XML, facts)
    const clips = (parseXmeml(made.xml) as XmemlSequence).video.flatMap((t) => t.clips)
    expect(clips.some((c) => !c.file?.path)).toBe(true)
    expect(made.clips).toBe(clips.filter((c) => c.enabled && c.file?.path).length)
  })

  it('puts the music under the cut on tracks of its own, and leaves every cut in the sequence as it is', async () => {
    const doc = imported()
    const scored = edit(doc, [{ op: 'music', set: { path: SONG, levelDb: -18, duckDb: 6 } } as Op, { op: 'loudness', lufs: null }])
    const made = await sliceForPremiere(scored, XML, facts)
    const seq = parseXmeml(made.xml) as XmemlSequence
    expect(made.music).toBe(true)
    expect(seq.audio.length).toBe(SEQ.audio.length + 2)
    expect(seq.durationFrames).toBe(SEQ.durationFrames)
    for (let f = 0; f < SEQ.durationFrames; f++) expect(shows(seq, f, 2, 4)).toEqual(shows(SEQ, f))
  })

  it('takes a song on a sound track to be music, and a second recording of the talking not to be', () => {
    const of = (xml: string): string[] => {
      const seq = parseXmeml(xml) as XmemlSequence
      const ids = musicClips(seq)
      return seq.audio.flatMap((t) => t.clips.filter((c) => ids.has(c.id)).map((c) => c.name))
    }
    expect(of(XML)).toEqual(['Bed.wav', 'Bed.wav'])
    expect(of(XML.replace('Shoot/Music/Bed.wav', 'Shoot/Day%201/night%20drive.mp3'))).toEqual(['Bed.wav', 'Bed.wav'])
    expect(of(XML.replace('Shoot/Music/Bed.wav', 'Shoot/Day%201/ZOOM0004.wav'))).toEqual([])
  })
})

describe('the script in the panel', () => {
  const doc = imported()
  const ready = edit(doc, readyToCut(doc, SEQ))
  const cut = edit(ready, preset(ready, 'takes'))

  it('shows each line kept or cut as the version has it', () => {
    const lines = panelLines(cut, 3)
    expect(lines.map((l) => l.parts.map((p) => p.text).join(' ')).join(' ')).toBe(words.map((w) => w.text).join(' '))
    expect(lines.filter((l) => l.cut).map((l) => l.parts[0].text)).toEqual(['So here is the um'])
    expect(cutReply(cut, 1, 3, 'takes')).toMatch(/^The cut is ready\. It runs 0:\d\d, down from 0:15\. I kept the best take of each line and left out 1 line and the long pauses\.$/)
  })

  it('brings a line back where it was said, and cuts one that was kept', () => {
    const lines = panelLines(cut, 3)
    const gone = lines.find((l) => l.cut)!
    const kept = lines.find((l) => l.parts[0].text.startsWith('Then the chair'))!
    const flipped = new Set([gone.id, kept.id])
    expect(panelLines(cut, 3, flipped).filter((l) => l.cut).map((l) => l.id)).toEqual([kept.id])
    const next = edit(cut, flipOps(cut, 3, flipped))
    expect(text(next)).toBe('So here is the um So here is the plan. We start with the kitchen. And that is the whole thing.')
    expect(runsFor(cut, 3, flipped)).toBeCloseTo(runsFor(next, 4), 3)
    // Turned back, it is the version as it was.
    expect(text(edit(next, flipOps(next, 4, new Set(panelLines(next, 4).filter((l) => l.id === gone.id).map((l) => l.id)))))).not.toContain('um')
  })
})
