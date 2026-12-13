import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  applyOps,
  createDoc,
  currentCut,
  resolveCut,
  stopSpans,
  wordsFromTranscript,
  type EditDoc,
  type Music
} from '../shared/edit'
import { bedFor, loopsFor, renderCut } from './cut-render'
import { ffmpegRun, findFfmpeg, makeColourClip, toneLevel } from './test-media'

/**
 * The bed's sections and stops in a whole export, read back from the file: the bed's own track (a 1000 Hz tone)
 * plays until the section that changes it to another (2500 Hz), and is silent under the stopped line, back as the
 * next line starts. The voice is a 440 Hz tone, apart from both.
 */

const FFMPEG = findFfmpeg()

describe.skipIf(!FFMPEG)('the bed’s sections and stops in an export', () => {
  const ffmpeg = FFMPEG as string
  let dir = ''
  let doc: EditDoc
  let own = ''
  let other = ''

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cutalong-bed-'))
    const base = { id: 's1', path: join(dir, 'base.mp4'), durationSec: 12, width: 320, height: 180, fps: 30 }
    makeColourClip(ffmpeg, base.path, [{ color: '0x808080', hz: 440, sec: 12 }])
    // Five sentences of three words.
    const said = Array.from({ length: 15 }, (_, i) => ({
      text: i % 3 === 2 ? `end${i}.` : `word${i}`,
      startSec: 0.3 + i * 0.7,
      endSec: 0.8 + i * 0.7
    }))
    doc = createDoc({ id: 'd', title: 'Bed', source: base, words: wordsFromTranscript(said, 's1') })
    own = join(dir, 'own.wav')
    other = join(dir, 'other.wav')
    ffmpegRun(ffmpeg, ['-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=20', own])
    ffmpegRun(ffmpeg, ['-f', 'lavfi', '-i', 'sine=frequency=2500:sample_rate=48000:duration=20', other])
  }, 60_000)

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('changes track at its section and is silent under its stop', async () => {
    const start = currentCut(doc)
    const music: Music = {
      path: own,
      inSec: 0,
      levelDb: -6,
      duckDb: 0,
      fadeInSec: 0,
      fadeOutSec: 0,
      durationSec: 20,
      coldOpenOnly: false
    }
    const r = applyOps(
      start,
      [
        { op: 'aspect', aspect: 'original' },
        { op: 'captions', set: { on: false } },
        { op: 'loudness', lufs: null },
        { op: 'music', set: music },
        { op: 'music-stop', from: 'w4', to: 'w6' },
        { op: 'music-section', beat: start.beats[3].id, track: { path: other, inSec: 0, durationSec: 20 } }
      ],
      doc
    )
    expect(r.rejected).toEqual([])
    const cut = r.cut
    const resolved = resolveCut(cut, doc.words, doc.sources)
    // Both tracks go in, each from its own stretch.
    const bed = bedFor(cut.music as Music, resolved, null, cut)
    expect(bed.parts?.map((p) => p.path)).toEqual([own, other])
    const out = await renderCut(cut, resolved, doc.sources.map((s) => ({ ...s, hasAudio: true })), {
      ffmpeg,
      outputPath: join(dir, 'bed.mp4'),
      workDir: join(dir, 'work'),
      quality: 'preview'
    })
    const [stop] = stopSpans(cut.music as Music, resolved)
    const change = resolved.beats.find((b) => b.id === start.beats[3].id)?.outStart as number
    const level = (from: number, to: number, hz: number): number => toneLevel(ffmpeg, out, from, to - from, hz)
    // Before the stop: the bed's own track, and none of the other.
    expect(level(0.2, stop.startSec - 0.1, 1000)).toBeGreaterThan(-40)
    expect(level(0.2, stop.startSec - 0.1, 2500)).toBeLessThan(-70)
    // Under the stopped line: nothing.
    expect(level(stop.startSec + 0.1, stop.endSec - 0.1, 1000)).toBeLessThan(-70)
    // Back as the next line starts, until the section changes it.
    expect(level(stop.endSec + 0.1, change - 0.1, 1000)).toBeGreaterThan(-40)
    // After the change, the other track only, once the old one has gone.
    expect(level(change + 0.5, resolved.durationSec - 0.2, 2500)).toBeGreaterThan(-40)
    expect(level(change + 0.5, resolved.durationSec - 0.2, 1000)).toBeLessThan(-70)
  }, 120_000)

  it('finishes when the track runs out just after the video does', async () => {
    // Read round without end, this one froze ffmpeg once the file was written.
    const resolved0 = resolveCut(currentCut(doc), doc.words, doc.sources)
    const sec = resolved0.durationSec + 0.05
    const fitted = join(dir, 'fitted.wav')
    ffmpegRun(ffmpeg, ['-f', 'lavfi', '-i', `sine=frequency=1000:sample_rate=48000:duration=${sec}`, fitted])
    const music: Music = {
      ...{ path: fitted, inSec: 0, durationSec: sec, coldOpenOnly: false },
      ...{ levelDb: -6, duckDb: 0, fadeInSec: 0, fadeOutSec: 0 }
    }
    const { cut, rejected } = applyOps(
      currentCut(doc),
      [{ op: 'aspect', aspect: 'original' }, { op: 'captions', set: { on: false } }, { op: 'music', set: music }],
      doc
    )
    expect(rejected).toEqual([])
    const resolved = resolveCut(cut, doc.words, doc.sources)
    const out = await renderCut(cut, resolved, doc.sources.map((s) => ({ ...s, hasAudio: true })), {
      ffmpeg,
      outputPath: join(dir, 'fitted.mp4'),
      workDir: join(dir, 'work-fitted'),
      quality: 'preview'
    })
    expect(toneLevel(ffmpeg, out, resolved.durationSec - 1, 0.8, 1000)).toBeGreaterThan(-40)
  }, 60_000)
})

describe('how often a track is read round', () => {
  it('only as often as the video needs, and without end when its length is not known', () => {
    expect(loopsFor(0, 56, 56.05)).toBe('0')
    expect(loopsFor(0, 56, 56)).toBe('0')
    expect(loopsFor(10, 56, 60)).toBe('1')
    expect(loopsFor(0, 56, 20)).toBe('2')
    expect(loopsFor(0, 56, undefined)).toBe('-1')
  })
})
