import { describe, expect, it } from 'vitest'
import { applyOps, commit, createDoc, currentCut, resolveCut, wordsFromTranscript, type Cut, type EditDoc } from '.'
import {
  crowdShare,
  DEFAULT_REFRAME,
  frameAt,
  headPop,
  headTop,
  pieceFraming,
  planReframe,
  popRows,
  subjectFrom,
  windowShare,
  withoutPops,
  type Subject
} from './reframe'
import { BEHIND_EDGE, cutoutView, firmEdge, pictureWindow, poppedWindow, type CutoutTrack } from '../fx'
import { describePlan, reframeCommand } from '../presets'

const face = (cx: number, w = 0.1): { x: number; y: number; w: number; h: number } => ({
  x: cx - w / 2,
  y: 0.3,
  w,
  h: w
})

describe('finding the speaker', () => {
  it('keeps to the largest face, but stays with the one it is on when two are alike, and marks where none was', () => {
    const subject = subjectFrom(
      [
        { t: 0, faces: [face(0.3, 0.12), face(0.7, 0.1)] },
        // About the same size: it stays on the one at 0.3.
        { t: 0.5, faces: [face(0.31, 0.1), face(0.7, 0.101)] },
        { t: 1.5, faces: [face(0.7, 0.2)] }
      ],
      2,
      2
    )
    expect(subject).toEqual({ hz: 2, x: [0.3, 0.31, null, 0.7] })
  })
})

describe('the window following the speaker', () => {
  const at = (xs: (number | null)[]): Subject => ({ hz: 2, x: xs })

  it('holds still through small movements, moves on one smooth curve to a speaker who has moved, and cuts across to someone new', () => {
    // Nods inside the dead zone: nothing moves.
    const nods = planReframe(at([0.5, 0.52, 0.48, 0.53, 0.47, 0.51, 0.5, 0.52]))
    for (let t = 0; t <= 3.5; t += 0.05) expect(frameAt(nods, t)).toBe(0.5)
    // A move of 0.15: the window goes over without stopping on the way, and its speed never jumps from one frame
    // to the next, as an ease over 0.6 s to the reading, which stopped dead at it, did (0.0028 a frame).
    const keys = planReframe(at([0.5, 0.52, 0.48, 0.53, 0.65, 0.65, 0.65, 0.65, 0.2, 0.2, 0.2, 0.2]))
    const frames = Array.from({ length: 119 }, (_, f) => frameAt(keys, f / 30))
    const steps = frames.slice(1).map((x, f) => x - frames[f])
    expect(Math.min(...steps.slice(15, 90))).toBeGreaterThan(0)
    expect(Math.max(...steps.slice(1).map((s, f) => Math.abs(s - steps[f])))).toBeLessThan(3e-4)
    expect(frameAt(keys, 0)).toBeCloseTo(0.5, 2)
    expect(frameAt(keys, 3.5)).toBeCloseTo(0.65, 2)
    // A jump of 0.45: a cut, not a pan across the room.
    expect(frameAt(keys, 3.99)).toBeCloseTo(0.65, 1)
    expect(frameAt(keys, 4.01)).toBeCloseTo(0.2, 6)
  })

  it('stays in the middle with nobody to follow, and holds where it was through a gap', () => {
    expect(planReframe(at([null, null]))).toEqual([{ t: 0, x: 0.5 }])
    const keys = planReframe(at([0.3, 0.3, null, null, null, 0.3]))
    expect(frameAt(keys, 1.5)).toBeCloseTo(0.3, 6)
  })

  it('places a narrow window across a wide picture, and never past its edges', () => {
    const wide = { width: 1920, height: 1080 }
    expect(windowShare(0.5, wide, 9 / 16)).toBeCloseTo(0.5, 9)
    expect(windowShare(0.05, wide, 9 / 16)).toBe(0)
    expect(windowShare(0.99, wide, 9 / 16)).toBe(1)
    // The window is 0.316 of the picture wide: looking at 0.25 puts its left edge at 0.092, 13% of the room.
    expect(windowShare(0.25, wide, 9 / 16)).toBeCloseTo((0.25 - 0.31640625 / 2) / (1 - 0.31640625), 9)
    // A picture no wider than the frame has nowhere to move.
    expect(windowShare(0.2, { width: 1080, height: 1920 }, 9 / 16)).toBe(0.5)
  })
})

describe('a beat’s framing', () => {
  const said = ['One', 'two', 'three.', 'Four', 'five', 'six.'].map((text, i) => ({
    text,
    startSec: 0.5 + i * 0.5 + Math.floor(i / 3) * 0.6,
    endSec: 0.8 + i * 0.5 + Math.floor(i / 3) * 0.6
  }))
  const subject: Subject = { hz: 2, x: Array.from({ length: 12 }, (_, i) => (i < 6 ? 0.3 : 0.7)) }
  const talk = (): EditDoc =>
    createDoc({
      id: 'd',
      title: 'Talk',
      source: { id: 's1', path: '/a.mov', durationSec: 6, width: 1920, height: 1080, fps: 30, subject },
      words: wordsFromTranscript(said, 's1')
    })

  it('follows the speaker through each piece on its own clock, at its speed, unless framed by hand', () => {
    const doc = commit(talk(), [{ op: 'reframe', on: true }], 'x').doc
    const cut = currentCut(doc)
    const resolved = resolveCut(cut, doc.words, doc.sources)
    const [p1, p2] = resolved.pieces
    const k1 = pieceFraming(cut, cut.beats[0].treatment, p1, subject)!
    expect(k1[0]).toEqual({ t: 0, x: 0.3 })
    // The cut across to 0.7 at 3 s of the recording lands in the second beat, at its own moment.
    const k2 = pieceFraming(cut, cut.beats[1].treatment, p2, subject)!
    const cutAt = k2.find((k) => k.x === 0.7)!.t
    expect(cutAt).toBeCloseTo(3.001 - p2.srcStart, 6)
    // At 2x the same moment comes twice as soon.
    const fast = applyOps(cut, [{ op: 'speed', beats: ['b2'], speed: 2 }], doc).cut
    const p2fast = resolveCut(fast, doc.words, doc.sources).pieces[1]
    const k2fast = pieceFraming(fast, fast.beats[1].treatment, p2fast, subject)!
    expect(k2fast.find((k) => k.x === 0.7)!.t).toBeCloseTo(cutAt / 2, 6)
    // By hand wins; off keeps the middle.
    const byHand = applyOps(cut, [{ op: 'framing', beats: ['b1'], x: 0.1 }], doc).cut
    expect(pieceFraming(byHand, byHand.beats[0].treatment, p1, subject)).toEqual([{ t: 0, x: 0.1 }])
    expect(pieceFraming({ reframe: false }, cut.beats[0].treatment, p1, subject)).toBeNull()
  })

  it('follows a step it would let go when the beat is punched in, as the window it shows is narrower', () => {
    // The speaker steps 0.05 of the picture to the right: inside the wide window's slack, outside the punched-in one's.
    const stepped: Subject = { hz: 2, x: Array.from({ length: 12 }, (_, i) => (i < 2 ? 0.4 : 0.45)) }
    const doc = commit(talk(), [{ op: 'reframe', on: true }], 'x').doc
    const cut = currentCut(doc)
    const piece = resolveCut(cut, doc.words, doc.sources).pieces[0]
    const xs = (zoom: number): number[] =>
      pieceFraming(cut, { ...cut.beats[0].treatment, zoom }, piece, stepped)!.map((k) => k.x)
    expect(Math.max(...xs(1))).toBeCloseTo(0.4, 6)
    expect(Math.max(...xs(1.45))).toBeGreaterThan(0.42)
  })

  it('reads /reframe, and says what changed', () => {
    const bare = talk()
    expect(reframeCommand(bare, '', 'b1')).toEqual({
      say: 'The frame is as wide as the recording, so there is nothing to follow. Once the edit is vertical or square, it can follow you.'
    })
    const vertical = commit(bare, [{ op: 'aspect', aspect: 'vertical' }], 'x').doc
    expect(reframeCommand(vertical, '', 'b1')).toEqual({ ops: [{ op: 'reframe', on: true }] })
    const unseen = { ...vertical, sources: vertical.sources.map((s) => ({ ...s, subject: undefined })) }
    expect(reframeCommand(unseen, '', 'b1')).toEqual({ find: { sources: ['s1'] } })
    expect(reframeCommand(vertical, 'left', 'b2')).toEqual({ ops: [{ op: 'framing', beats: ['b2'], x: 0 }] })
    expect(reframeCommand(vertical, '0.35', null)).toEqual({ ops: [{ op: 'framing', beats: ['b1', 'b2'], x: 0.35 }] })
    expect(reframeCommand(vertical, 'auto', 'b2')).toEqual({ say: 'This beat is not framed by hand.' })
    expect(reframeCommand(vertical, 'off', null)).toEqual({ say: 'The picture already keeps the middle.' })
    const cut = currentCut(vertical)
    const before = resolveCut(cut, vertical.words, vertical.sources)
    const r = applyOps(
      cut,
      [
        { op: 'reframe', on: true },
        { op: 'framing', beats: ['b2'], x: 0 }
      ],
      vertical
    )
    expect(describePlan(r.applied, before, before, r.cut)).toBe(
      'The picture follows you and beat 2 is framed by hand at the left.'
    )
  })
})

describe('following the speaker through a switched feed', () => {
  // Two cameras: the wide one has the speaker at 0.42, the close one at 0.58.
  // 0.16 apart is a glide on one camera; across a cut it must be a cut.
  const xs = [0.42, 0.42, 0.43, 0.42, 0.58, 0.58, 0.57, 0.58, 0.42, 0.42]
  const cuts = [62, 64]

  it('cuts with the camera instead of gliding through a shot it was never measuring', () => {
    const keys = planReframe({ hz: 2, x: xs, from: 60, cuts })
    // Before the cut, the window holds on the wide shot's speaker; just after it, it is on the close one's.
    expect(frameAt(keys, 61.99)).toBeCloseTo(0.42, 6)
    expect(frameAt(keys, 62.01)).toBeCloseTo(0.58, 2)
    expect(frameAt(keys, 63.9)).toBeCloseTo(0.58, 2)
    expect(frameAt(keys, 64.05)).toBeCloseTo(0.42, 2)
    // Without the cuts, the same samples glide for 0.6 s across the change.
    const glide = planReframe({ hz: 2, x: xs, from: 60 })
    expect(frameAt(glide, 62.3)).toBeGreaterThan(0.43)
    expect(frameAt(glide, 62.3)).toBeLessThan(0.57)
  })

  it('places samples from where they were looked at, for a clip late in a long recording', () => {
    const subject = subjectFrom(
      [
        { t: 0, faces: [face(0.3)] },
        { t: 0.5, faces: [face(0.3)] }
      ],
      1,
      2,
      3600
    )
    expect(subject).toEqual({ hz: 2, x: [0.3, 0.3], from: 3600 })
    expect(planReframe(subject)[0]).toEqual({ t: 3600, x: 0.3 })
    // A subject from before clipping, with no start, reads from the recording's start as always.
    expect(planReframe({ hz: 2, x: [0.3] })[0]).toEqual({ t: 0, x: 0.3 })
  })
})

describe('filmed through the crowd', () => {
  const body = (h: number): { h: number } => ({ h })
  it('is the share of moments with two or more people close to the camera', () => {
    const front = { people: [body(0.88)] }
    const back = { people: [body(0.95), body(0.9), body(0.4)] }
    expect(crowdShare([front, front, back, back])).toBe(0.5)
    // A singer small behind the preacher is not a crowd; nor is a helper that saw no one.
    expect(crowdShare([{ people: [body(0.9), body(0.3)] }, { people: [] }, {}])).toBe(0)
    expect(crowdShare([])).toBe(0)
  })
})

describe('a speaker turned away', () => {
  const face = (x: number) => ({ x: x - 0.04, y: 0.2, w: 0.08, h: 0.15 })
  const body = (x: number, h = 0.62) => ({ x: x - 0.12, y: 0.1, w: 0.24, h })
  it('is followed by the body nearest where the face was, once a face has been seen', () => {
    const subject = subjectFrom(
      [
        { t: 0, faces: [face(0.6)], people: [body(0.6)] },
        // Turned away, walking left: no face, and a smaller figure at the keys behind him.
        { t: 0.5, faces: [], people: [body(0.45), body(0.9, 0.3)] },
        { t: 1, faces: [], people: [body(0.35), body(0.9, 0.3)] },
        { t: 1.5, faces: [face(0.3)], people: [body(0.3)] }
      ],
      2
    )
    expect(subject.x).toEqual([0.6, 0.45, 0.35, 0.3])
    // Before any face, a body is no one in particular.
    expect(subjectFrom([{ t: 0, faces: [], people: [body(0.5)] }], 1).x).toEqual([null, null])
  })
})

describe('a close follow', () => {
  it('keeps up with a speaker walking across the picture, where the wide window lets them get further first', () => {
    // Walking left a tenth of the picture a second, sampled four times a second.
    const walking: Subject = { hz: 4, x: Array.from({ length: 16 }, (_, i) => 0.7 - i * 0.025) }
    const lag = (keys: ReturnType<typeof planReframe>): number =>
      Math.max(...walking.x.map((x, i) => Math.abs(frameAt(keys, i / 4) - (x as number))))
    const close = planReframe(walking, { ...DEFAULT_REFRAME, deadzone: 0.02, smoothing: 1, reach: 0.045 })
    const calm = planReframe(walking, DEFAULT_REFRAME)
    expect(lag(close)).toBeLessThan(0.03)
    expect(lag(calm)).toBeGreaterThan(lag(close))
    expect(lag(calm)).toBeLessThan((DEFAULT_REFRAME.reach ?? 0) + 0.01)
  })

  it('follows a preacher who paces on one smooth curve, never jolting, and keeps them in the window', () => {
    // As a sermon clip's preacher: across 0.40 to 0.78 of the picture and back every four seconds, read four times
    // a second with a little noise, the beat punched in to 1.45, so the window is 0.218 of the picture wide.
    const hz = 4
    const pacing: Subject = {
      hz,
      x: Array.from({ length: 160 }, (_, i) => 0.59 - 0.19 * Math.cos((2 * Math.PI * i) / (4 * hz)) + 0.01 * Math.sin(i * 12.9898))
    }
    const zoom = 1.45
    const keys = planReframe(pacing, {
      ...DEFAULT_REFRAME,
      deadzone: DEFAULT_REFRAME.deadzone / zoom / 2,
      smoothing: 1,
      reach: (DEFAULT_REFRAME.reach ?? 0) / zoom / 2
    })
    const frames = Array.from({ length: 39 * 30 }, (_, f) => frameAt(keys, f / 30))
    const steps = frames.slice(1).map((x, f) => x - frames[f])
    // Its speed changes by under 0.001 of the picture from one frame to the next (about five pixels of a vertical
    // Short), where a window that moved reading by reading, stopping at each, changed it by six times that.
    expect(Math.max(...steps.slice(1).map((s, f) => Math.abs(s - steps[f])))).toBeLessThan(1e-3)
    // And the preacher stays near its middle, never three tenths of the way to an edge, where a path pulled back
    // towards them but smoothed again each pass, settling short, left them nearly half way there.
    const half = 0.3164 / zoom / 2
    pacing.x.forEach((x, i) => expect(Math.abs((x as number) - frameAt(keys, i / hz)) / half).toBeLessThan(0.3))
  })
})

describe('a portrait take cropped top and foot', () => {
  // A take of the owner's: a big face high in an upright frame, the box [0.289, 0.288, 0.40, 0.224].
  const reading = {
    everySec: 1,
    samples: [
      { t: 0, faces: [[0.29, 0.29, 0.4, 0.22], [0.8, 0.7, 0.05, 0.03]] as [number, number, number, number][] },
      { t: 1, faces: [[0.28, 0.28, 0.4, 0.23]] as [number, number, number, number][] },
      { t: 2, faces: [[0.3, 0.3, 0.4, 0.22]] as [number, number, number, number][] },
      { t: 9, faces: [[0.3, 0.6, 0.4, 0.22]] as [number, number, number, number][] }
    ]
  }

  it('keeps the head in, from the biggest face read through the beat, a little room over it', () => {
    // The middle top 0.29 less 0.7 of the middle height 0.22; the small face behind and the reading at 9 s left out.
    expect(headTop({ faces: reading }, { srcStart: 0, srcEnd: 2 })).toBeCloseTo(0.29 - 0.7 * 0.22, 5)
    // No face read then, or none read at all: the middle, as before.
    expect(headTop({ faces: reading }, { srcStart: 4, srcEnd: 6 })).toBeNull()
    expect(headTop({}, { srcStart: 0, srcEnd: 2 })).toBeNull()
    // Never above the picture's top.
    expect(headTop({ faces: { everySec: 1, samples: [{ t: 0, faces: [[0.3, 0.05, 0.4, 0.22]] }] } }, { srcStart: 0, srcEnd: 1 })).toBe(0)
  })

  it('crops a split’s speaker below its head rather than through the middle, as the export does', () => {
    const words = wordsFromTranscript(
      'Twitch finally has a new look'.split(' ').map((text, i) => ({ text, startSec: i * 0.4, endSec: i * 0.4 + 0.3 })),
      's1'
    )
    const source = { id: 's1', path: '/v/take.mp4', durationSec: 3, width: 1080, height: 1920, fps: 30, faces: reading }
    const doc = createDoc({ id: 'd', title: 't', source, words })
    const cut = currentCut(doc)
    const resolved = resolveCut(cut, doc.words, doc.sources)
    // The part of a split under a third of picture: 1080 by 1286, so a 1080 by 1920 take loses a third of its height.
    const win = pictureWindow(cut, resolved, doc.sources, 0.5, { width: 1080, height: 1286 })
    expect(win).not.toBeNull()
    const w = win!.window
    expect(w.h).toBeCloseTo(1286 / 1920, 2)
    expect(w.y).toBeCloseTo(0.29 - 0.7 * 0.22, 3)
    // Without a face, the middle.
    const plain = createDoc({ id: 'd', title: 't', source: { ...source, faces: undefined }, words })
    const mid = pictureWindow(currentCut(plain), resolveCut(currentCut(plain), plain.words, plain.sources), plain.sources, 0.5, { width: 1080, height: 1286 })
    expect(mid!.window.y).toBeCloseTo((1 - 1286 / 1920) / 2, 3)
  })

  it('starts the window lower when the head breaks over a split’s seam, the cut-out reaching over it for the hair', () => {
    // 0.4 of a face over the face's box: the hair, half a face or more over it, rises a tenth of a face or more over the seam.
    const pop = headPop({ faces: reading }, { srcStart: 0, srcEnd: 2 })
    expect(pop!.top).toBeCloseTo(0.29 - 0.4 * 0.22, 5)
    expect(pop!.band).toBeCloseTo(0.5 * 0.22, 5)
    expect(headPop({ faces: reading }, { srcStart: 4, srcEnd: 6 })).toBeNull()
    // Never past the picture's top: a face at the very top leaves nothing over the window.
    const high = headPop({ faces: { everySec: 1, samples: [{ t: 0, faces: [[0.3, 0.05, 0.4, 0.22]] }] } }, { srcStart: 0, srcEnd: 1 })
    expect(high).toEqual({ top: 0, band: 0 })
    // In the export's rows, the owner's take under a third of picture: the window where it was, the band 0.11 of
    // 1920 rows, even.
    const take = { width: 1080, height: 1920 }
    const part = { width: 1080, height: 1286 }
    const rows = popRows(pop!, take, part)
    expect(rows!.top).toBeCloseTo(pop!.top, 5)
    expect(rows!.band).toBe(210)
    // Kept inside the picture at its foot; none where the part would crop a wide picture's sides, or with no room.
    expect(popRows({ top: 0.5, band: 0.1 }, take, part)!.top).toBeCloseTo(1 - 1286 / 1920, 5)
    expect(popRows(pop!, { width: 1920, height: 1080 }, part)).toBeNull()
    expect(popRows(high!, take, part)).toBeNull()
  })

  it('places the speaker of a split lower where their head is over its seam, as the export draws them', () => {
    const words = wordsFromTranscript(
      'Twitch finally has a new look'.split(' ').map((text, i) => ({ text, startSec: i * 0.4, endSec: i * 0.4 + 0.3 })),
      's1'
    )
    const source = { id: 's1', path: '/v/take.mp4', durationSec: 3, width: 1080, height: 1920, fps: 30, faces: reading }
    const doc = createDoc({ id: 'd', title: 't', source, words })
    const split = (more: { pop?: boolean; below?: boolean }) => {
      const cut = currentCut(doc)
      const broll = { path: '/v/page.png', inSec: 0, muted: true, share: 0.33, ...more }
      return { ...cut, beats: cut.beats.map((b) => ({ ...b, treatment: { ...b.treatment, frame: 'split' as const, broll } })) }
    }
    const at = (cut: Cut) =>
      pictureWindow(cut, resolveCut(cut, doc.words, doc.sources), doc.sources, 0.5, { width: 1080, height: 1286 }, { split: true })!.window.y
    expect(at(split({ pop: true }))).toBeCloseTo(0.29 - 0.4 * 0.22, 3)
    // Under the seam as before: no head over it, or the speaker over the picture.
    expect(at(split({}))).toBeCloseTo(0.29 - 0.7 * 0.22, 3)
    expect(at(split({ pop: true, below: true }))).toBeCloseTo(0.29 - 0.7 * 0.22, 3)
    // Where the person cannot be cut out the heads come off the seams, the rest of the split kept.
    const off = withoutPops(split({ pop: true }))
    expect(off.beats[0].treatment.broll).toEqual({ path: '/v/page.png', inSec: 0, muted: true, share: 0.33 })
    expect(at(off)).toBeCloseTo(0.29 - 0.7 * 0.22, 3)
    const none = split({})
    expect(withoutPops(none)).toBe(none)
    // Across the whole frame, for a graphic in the strip drawn behind the head: the part's window carried up over the
    // strip, at the same scale, and nothing of the person over the band the head is drawn in.
    const frame = { width: 1080, height: 1920 }
    const popped = split({ pop: true })
    // A split that comes on at a cut in the recording: it switches rather than sliding in (edit/slide).
    const cutUp = [{ ...doc.sources[0], cuts: [0.1] }]
    const whole = poppedWindow(popped, resolveCut(popped, doc.words, cutUp), cutUp, 0.5, frame)!
    const seam = 634
    const top = 0.29 - 0.4 * 0.22
    expect(whole.window.h).toBeCloseTo(1, 3)
    expect(whole.window.y).toBeCloseTo(top - seam / 1920, 3)
    expect(whole.from * 1920).toBeCloseTo(seam - 210, 0)
    // Only with the head over the seam: under it, or with the speaker over the picture, it has no part in the strip.
    expect(poppedWindow(none, resolveCut(none, doc.words, doc.sources), doc.sources, 0.5, frame)).toBeNull()
    const below = split({ pop: true, below: true })
    expect(poppedWindow(below, resolveCut(below, doc.words, doc.sources), doc.sources, 0.5, frame)).toBeNull()
    // Nor while the split slides in over the speaker: their whole picture moves down under it and no head is drawn over
    // the seam (cut-render), so nothing in the strip passes behind one. On the news Short the opening card showed
    // the footage under it through a hole the shape of the owner's head.
    expect(poppedWindow(popped, resolveCut(popped, doc.words, doc.sources), doc.sources, 0.5, frame)).toBeNull()
    // The person the strip's graphics are cut by there is firmed (BEHIND_EDGE): where Vision is only faintly sure, the
    // graphic stays, so nothing of the strip under it shows round the hair.
    const mask = { data: new Uint8Array(108 * 192).fill(60), width: 108, height: 192 }
    mask.data.fill(255, 60 * 108, 192 * 108)
    const tracks: CutoutTrack[] = [
      { path: '/v/take.mp4', kind: 'person', width: 108, height: 192, samples: [{ t: 0, masks: [{ id: 1, file: 'p', box: [0, 0, 1, 1] }] }] }
    ]
    const person = (cut: Cut) =>
      cutoutView({ cut, resolved: resolveCut(cut, doc.words, cutUp), sources: cutUp, frame, tracks, loaded: new Map([['p', mask]]) })
        .person(0.5, 108, 192)!
    const faint = (m: { data: Uint8Array }) => m.data.filter((v) => v > 0 && v < 128).length
    const firm = person(popped)
    // At most the row its edge falls across.
    expect(faint(firm)).toBeLessThanOrEqual(108)
    expect(firm.data[191 * 108]).toBe(255)
    // Elsewhere the cut-out keeps its soft edge.
    expect(faint(person(currentCut(doc)))).toBeGreaterThan(1000)
    // And a graphic is cut away only where the head drawn over the seam (main/pop-render) is already solid.
    const ramp = { data: Uint8Array.from({ length: 256 }, (_, v) => v), width: 256, height: 1 }
    const head = firmEdge(ramp)
    const cut = firmEdge(ramp, BEHIND_EDGE)
    for (let v = 0; v < 256; v++) if (cut.data[v] > 0) expect(head.data[v]).toBe(255)
    expect(cut.data[255]).toBe(255)
    expect(head.data.filter((a) => a > 0 && a < 255).length).toBeGreaterThan(30)
  })
})
