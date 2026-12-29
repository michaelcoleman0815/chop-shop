import { describe, expect, it } from 'vitest'
import { at, faceOnPage, placedAt, placeSpeaker, speakerTrack, type FaceAt } from './place'
import { PAGE, STAGE_IDS, STAGES } from './styles'

const size = { width: 1920, height: 1080 }
/** Somebody whose face is `h` of the frame high, walking from one side to the other, with a face in the front row. */
const walk = (seconds: number, from: number, to: number, h = 0.15): FaceAt[] =>
  Array.from({ length: seconds * 4 + 1 }, (_, i) => {
    const x = from + ((to - from) * i) / (seconds * 4)
    return { t: i / 4, faces: [{ x: 0.8, y: 0.9, w: 0.03, h: 0.05 }, { x: x - 0.04, y: 0.2, w: 0.08, h }] }
  })

describe('the speaker’s face through a clip', () => {
  it('keeps to the one it was on, whoever else comes into the shot', () => {
    const samples = walk(4, 0.4, 0.5)
    // Someone nearer the camera walks in on the other side.
    for (const s of samples.slice(8)) s.faces.push({ x: 0.02, y: 0.15, w: 0.1, h: 0.2 })
    const track = speakerTrack(samples, size)
    expect(track).toHaveLength(samples.length)
    expect(Math.min(...track.map((p) => p.cx))).toBeGreaterThan(700)
  })

  it('turns to whoever the camera turned to, with a cut, once the one it was on is leaving the shot', () => {
    // The camera swings left: one slides out on the right as the other comes in from the left.
    const samples: FaceAt[] = Array.from({ length: 17 }, (_, i) => ({
      t: i / 8,
      faces: [{ x: Math.min(0.92, 0.5 + i * 0.045), y: 0.2, w: 0.08, h: 0.15 }, ...(i > 5 ? [{ x: Math.min(0.4, (i - 6) * 0.06), y: 0.18, w: 0.08, h: 0.16 }] : [])]
    }))
    const track = speakerTrack(samples, size)
    const turned = track.findIndex((p) => p.cut)
    expect(track[turned].t).toBeGreaterThan(0.8)
    expect(track.filter((p) => p.cut)).toHaveLength(1)
    const keys = placeSpeaker({ track, runs: [{ from: 0, to: 2 }], style: STAGES.strip, size })
    expect(keys.filter((k) => k.cut)).toHaveLength(1)
    // Each is followed up to the cut and from it, and never halfway between the two.
    const face = (t: number): number => faceOnPage(track, keys, t)!.x
    expect(Math.abs(face(track[turned].t + 0.05) - face(track[turned].t + 0.4))).toBeLessThan(0.2)
  })

  it('turns between two looks, before the one it was on is half off the side', () => {
    // From a real hand-over: at 0.13 s the new one is well in and the old one at the edge, and the next look is late.
    const cx = (x: number, h: number): FaceAt['faces'][number] => ({ x: x - 0.03, y: 0.2, w: 0.06, h })
    const samples: FaceAt[] = [
      { t: 0, faces: [cx(0.72, 0.116)] },
      { t: 0.12, faces: [cx(0.81, 0.11), cx(0.09, 0.14)] },
      { t: 0.25, faces: [cx(0.896, 0.109), cx(0.17, 0.145)] },
      { t: 0.37, faces: [cx(0.96, 0.109), cx(0.24, 0.147)] },
      { t: 0.5, faces: [cx(0.31, 0.15)] }
    ]
    const track = speakerTrack(samples, size)
    const cut = track.findIndex((p) => p.cut)
    expect(track.filter((p) => p.cut)).toHaveLength(1)
    expect(track[cut].t).toBeGreaterThan(0.18)
    expect(track[cut].t).toBeLessThan(0.25)
    expect(track[cut].cx / size.width).toBeGreaterThan(0.155)
    expect(track[cut - 1].cx / size.width).toBeLessThan(0.84)
    expect(track.map((p) => p.t)).toEqual([...track.map((p) => p.t)].sort((a, b) => a - b))
  })

  it('gives a stretch that starts as the camera turns to whoever it turns to, from its first frame', () => {
    const samples: FaceAt[] = Array.from({ length: 24 }, (_, i) => ({
      t: i / 8,
      faces: [...(i < 5 ? [{ x: Math.max(0, 0.12 - i * 0.04), y: 0.2, w: 0.08, h: 0.16 }] : []), ...(i > 0 ? [{ x: Math.max(0.5, 0.92 - i * 0.05), y: 0.2, w: 0.08, h: 0.15 }] : [])]
    }))
    const track = speakerTrack(samples, size, [{ from: 0.1, to: 2.8 }])
    const keys = placeSpeaker({ track, runs: [{ from: 0.1, to: 2.8 }], style: STAGES.strip, size })
    expect(keys.some((k) => k.cut)).toBe(false)
    expect(at(track, 0.12).cx).toBeGreaterThan(size.width * 0.8)
    expect(at(track, 0.5).cx).toBeGreaterThan(size.width * 0.6)
  })

  it('turns as soon as somebody else is well in the shot, when the one it was on has gone off the side', () => {
    const samples: FaceAt[] = Array.from({ length: 24 }, (_, i) => ({
      t: i / 8,
      faces: [...(i < 2 ? [{ x: 0.1 - i * 0.06, y: 0.2, w: 0.08, h: 0.14 }] : []), ...(i > 3 ? [{ x: Math.max(0.5, 0.95 - (i - 3) * 0.05), y: 0.28, w: 0.08, h: 0.13 }] : [])]
    }))
    const track = speakerTrack(samples, size, [{ from: 0.3, to: 2.8 }])
    expect(at(track, 0.31).cx).toBeGreaterThan(size.width * 0.6)
    expect(track.filter((p) => p.cut)).toHaveLength(1)
  })

  it('leaves out the moments they were not seen', () => {
    const samples = walk(2, 0.4, 0.4)
    samples[3].faces = []
    expect(speakerTrack(samples, size)).toHaveLength(samples.length - 1)
  })
})

describe('where they stand on the page', () => {
  it.each(STAGE_IDS)('on %s their face is the page’s size and their body reaches its foot', (id) => {
    const style = STAGES[id]
    const track = speakerTrack(walk(6, 0.35, 0.6), size)
    const keys = placeSpeaker({ track, runs: [{ from: 0, to: 6 }], style, size })
    for (const k of keys) expect(k.y + size.height * k.k).toBeGreaterThanOrEqual(style.speaker.foot)
    const face = faceOnPage(track, keys, 3)!
    expect(face.h * PAGE.height).toBeGreaterThanOrEqual(style.speaker.face * 0.99)
  })

  /** A camera swinging after somebody who looks from side to side: their face goes a long way, their neck with the camera. */
  const looking = (seconds: number, from: number, to: number): FaceAt[] =>
    Array.from({ length: seconds * 15 + 1 }, (_, i) => {
      const nx = from + (to - from) * (0.5 - 0.5 * Math.cos((i / 15) * 1.3))
      const face = nx + 0.06 * Math.sin((i / 15) * 3)
      return { t: i / 15, faces: [{ x: face - 0.04, y: 0.2, w: 0.08, h: 0.14 + 0.02 * Math.sin(i) }], shoulders: [{ nx, ny: 0.43, sure: 0.8 }] }
    })

  it.each(STAGE_IDS)('on %s they never slide about: their neck keeps its place whatever the camera and their head do, and through a cut', (id) => {
    const track = speakerTrack(looking(20, 0.35, 0.65), size)
    const runs = [{ from: 0.2, to: 5 }, { from: 6.1, to: 11 }, { from: 14, to: 19 }]
    const keys = placeSpeaker({ track, runs, style: STAGES[id], size })
    const neck = (t: number): { x: number; y: number } => {
      const p = placedAt(keys, t)
      const a = at(track, t)
      return { x: a.nx! * p.k + p.x, y: a.ny! * p.k + p.y }
    }
    for (const run of runs) for (let t = run.from; t < run.to; t += 1 / 30) expect(Math.abs(neck(t).x - 540)).toBeLessThan(14)
    for (const [a, b] of [[4.99, 6.1], [10.99, 14]]) {
      expect(Math.abs(neck(a).x - neck(b).x)).toBeLessThan(14)
      expect(Math.abs(neck(a).y - neck(b).y)).toBeLessThan(6)
      expect(placedAt(keys, b).k / placedAt(keys, a).k).toBeCloseTo(1, 2)
    }
  })

  it('cuts from one of two people to the other with nothing in between: neither page is ever half way to the next', () => {
    // One goes off to the right as the camera turns, and somebody else comes in from the left.
    const pan = (t: number): number => 0.5 + Math.min(0.72, Math.max(0, t - 2) * 0.5)
    const samples: FaceAt[] = Array.from({ length: 91 }, (_, i) => {
      const t = i / 15
      const one = pan(t)
      const two = one - 0.72
      const seen = [one, two].filter((x) => x > 0.02 && x < 0.98)
      return { t, faces: seen.map((x) => ({ x: x - 0.04, y: 0.2, w: 0.08, h: 0.14 })), shoulders: seen.map((x) => ({ nx: x, ny: 0.36, sure: 0.8 })) }
    })
    const track = speakerTrack(samples, size)
    const turn = track.find((p) => p.cut)!.t
    const keys = placeSpeaker({ track, runs: [{ from: 0, to: 5.5 }], style: STAGES.poster, size })
    expect(keys.filter((k) => k.cut)).toHaveLength(1)
    for (let t = 0; t < 5.5; t += 1 / 120) {
      const p = placedAt(keys, t)
      expect(Math.abs((pan(t) - (t < turn ? 0 : 0.72)) * size.width * p.k + p.x - 540), `at ${t.toFixed(3)}`).toBeLessThan(260)
    }
  })

  it('never shows past what was filmed where the room is on the page, and comes back to the middle without a jump', () => {
    const at15 = (n: number, x: (t: number) => number): FaceAt[] => Array.from({ length: n }, (_, i) => ({ t: i / 15, faces: [{ x: x(i / 15) - 0.04, y: 0.2, w: 0.08, h: 0.14 }], shoulders: [{ nx: x(i / 15), ny: 0.36, sure: 0.8 }] }))
    // At the side of the shot for three seconds, and then the camera finds them again.
    const track = speakerTrack(at15(121, (t) => (t < 3.2 ? 0.1 : Math.min(0.5, 0.1 + (t - 3.2) * 0.4))), size)
    const keys = placeSpeaker({ track, runs: [{ from: 0, to: 3 }, { from: 3.2, to: 8 }], style: STAGES.strip, size })
    for (const k of keys) {
      expect(k.x).toBeLessThanOrEqual(0)
      expect(k.x + size.width * k.k).toBeGreaterThanOrEqual(PAGE.width)
    }
    const neck = (t: number): number => at(track, t).nx! * placedAt(keys, t).k + placedAt(keys, t).x
    expect(Math.abs(neck(2.98) - neck(3.21))).toBeLessThan(12)
    for (let t = 3.24; t < 8; t += 1 / 30) expect(Math.abs(neck(t) - neck(t - 1 / 30))).toBeLessThan(26)
    expect(neck(5)).toBeCloseTo(540, -1)
  })

  it('holds somebody as still to one side when the camera cut their arm off for most of a stretch', () => {
    const track = speakerTrack(Array.from({ length: 61 }, (_, i) => ({ t: i / 15, faces: [{ x: 0.02 + 0.0004 * i, y: 0.2, w: 0.08, h: 0.14 }], shoulders: [{ nx: 0.06 + 0.0004 * i, ny: 0.36, sure: 0.8 }] })), size)
    const keys = placeSpeaker({ track, runs: [{ from: 0, to: 4 }], style: STAGES.poster, size })
    const neck = (t: number): number => at(track, t).nx! * placedAt(keys, t).k + placedAt(keys, t).x
    for (const k of keys) expect(k.x).toBeLessThanOrEqual(1)
    for (let t = 0; t < 4; t += 0.1) expect(Math.abs(neck(t) - neck(0))).toBeLessThan(8)
  })

  it('leaves room over them for when they look up, however long they read with their head bowed', () => {
    const track = speakerTrack(Array.from({ length: 76 }, (_, i) => ({ t: i / 15, faces: [{ x: 0.46, y: i > 15 && i < 38 ? 0.2 : 0.26, w: 0.08, h: 0.14 }], shoulders: [{ nx: 0.5, ny: 0.43, sure: 0.8 }] })), size)
    const keys = placeSpeaker({ track, runs: [{ from: 0, to: 5 }], style: STAGES.poster, size })
    const { head, face } = STAGES.poster.speaker
    expect(faceOnPage(track, keys, 1.8)!.y * PAGE.height).toBeGreaterThan(head.y - face * 0.72)
  })

  it('fills the page with the stage from its top to its foot, with no more over the top of the shot than is allowed', () => {
    for (const id of ['wall', 'duet'] as const) {
      const floor = 0.95 * size.height
      const track = speakerTrack(looking(20, 0.4, 0.6).map((s, i) => ({ ...s, ...(i % 15 ? {} : { hair: 0.12 }) })), size)
      for (const k of placeSpeaker({ track, runs: [{ from: 0, to: 6 }], style: STAGES[id], size, floor })) {
        expect(k.y).toBeLessThanOrEqual(STAGES[id].room!.above!)
        // What stands in for it over the top is the top quarter of the shot the other way up.
        expect(k.y).toBeLessThanOrEqual(size.height * 0.25 * k.k)
        expect(k.y + floor * k.k).toBeGreaterThanOrEqual(PAGE.height)
        expect(k.x).toBeLessThanOrEqual(0)
        expect(k.x + size.width * k.k).toBeGreaterThanOrEqual(PAGE.width)
      }
    }
  })

  it('leaves the words behind them their room, however much hair they have', () => {
    const hair = (top: number): number => {
      const track = speakerTrack(Array.from({ length: 46 }, (_, i) => ({ t: i / 15, faces: [{ x: 0.46, y: 0.24, w: 0.08, h: 0.14 }], shoulders: [{ nx: 0.5, ny: 0.45, sure: 0.8 }], ...(i % 15 ? {} : { hair: top }) })), size)
      const k = placeSpeaker({ track, runs: [{ from: 0, to: 3 }], style: STAGES.strip, size })[20]
      return top * size.height * k.k + k.y
    }
    expect(hair(0.2)).toBeCloseTo(STAGES.strip.speaker.crown!, -1)
    expect(hair(0.12)).toBeCloseTo(STAGES.strip.speaker.crown!, -1)
  })

  it('only goes in on them, slowly, from the first frame to the last', () => {
    const track = speakerTrack(looking(20, 0.4, 0.6), size)
    const keys = placeSpeaker({ track, runs: [{ from: 0, to: 8 }, { from: 9, to: 20 }], style: STAGES.wall, size })
    for (let i = 1; i < keys.length; i++) {
      expect(keys[i].k).toBeGreaterThanOrEqual(keys[i - 1].k)
      expect(keys[i].k / keys[i - 1].k).toBeLessThan(1.002)
    }
    expect(keys[keys.length - 1].k / keys[0].k).toBeCloseTo(1.07, 2)
  })

  it('holds one it can see no shoulders of by where a neck would be, and is not thrown by a look that got them wrong', () => {
    const samples = looking(6, 0.5, 0.5).map((s, i) => (i % 9 === 4 ? { ...s, shoulders: undefined } : i % 9 === 7 ? { ...s, shoulders: [{ nx: 0.62, ny: 0.4, sure: 0.3 }] } : s))
    const keys = placeSpeaker({ track: speakerTrack(samples, size), runs: [{ from: 0, to: 6 }], style: STAGES.wall, size })
    for (let i = 1; i < keys.length; i++) expect(Math.abs(keys[i].x - keys[i - 1].x)).toBeLessThan(8)
  })

  it('keeps them where the page wants them past the side of what was filmed, until it cuts their arm off', () => {
    const still = (x: number): FaceAt[] => Array.from({ length: 31 }, (_, i) => ({ t: i / 15, faces: [{ x: x - 0.04, y: 0.2, w: 0.08, h: 0.14 }], shoulders: [{ nx: x, ny: 0.36, sure: 0.8 }] }))
    const x = (at: number): { left: number; neck: number } => {
      const k = placeSpeaker({ track: speakerTrack(still(at), size), runs: [{ from: 0, to: 2 }], style: STAGES.poster, size })[10]
      return { left: k.x, neck: at * size.width * k.k + k.x }
    }
    expect(x(0.15).left).toBeGreaterThan(0)
    expect(x(0.15).neck).toBeCloseTo(540, 0)
    expect(Math.abs(x(0.03).left)).toBeLessThan(5)
  })

  it('is already in place on the frame before a stretch, which the export shows first when a cut falls inside a frame', () => {
    const track = speakerTrack(walk(20, 0.3, 0.7), size)
    const keys = placeSpeaker({ track, runs: [{ from: 14, to: 18 }, { from: 0, to: 4 }], style: STAGES.wall, size })
    expect(keys.map((k) => k.t)).toEqual([...keys.map((k) => k.t)].sort((a, b) => a - b))
    expect(placedAt(keys, 14 - 1 / 30)).toMatchObject({ x: placedAt(keys, 14).x, k: placedAt(keys, 14).k })
    expect(placedAt(keys, 4 + 1 / 30).k).toBeCloseTo(placedAt(keys, 4).k, 2)
    expect(keys.filter((k) => k.cut)).toHaveLength(1)
  })

  it('never shows below the floor, where the heads in front of the stage are', () => {
    const track = speakerTrack(walk(3, 0.5, 0.5), size)
    const floor = 0.9 * size.height
    for (const k of placeSpeaker({ track, runs: [{ from: 0, to: 3 }], style: STAGES.wall, size, floor })) expect(k.y + floor * k.k).toBeGreaterThanOrEqual(1920)
  })

  it('ends above a bar of words on the recording for the whole of the stretch that has one', () => {
    const track = speakerTrack(walk(20, 0.5, 0.5), size)
    const runs = [{ from: 0, to: 4 }, { from: 14, to: 18 }]
    const top = 0.72 * size.height
    const style = STAGES.poster
    const keys = placeSpeaker({ track, runs, style, size, bars: [{ from: -2, to: 1.5, top }] })
    const plain = placeSpeaker({ track, runs, style, size })
    keys.forEach((k, i) => {
      if (k.t <= 4) expect(k.y + top * k.k).toBeGreaterThanOrEqual(style.speaker.foot)
      // One size for the whole clip all the same: as big as that stretch needs.
      expect(k.k).toBeGreaterThanOrEqual(plain[i].k)
    })
    expect(placedAt(keys, 14).k / placedAt(keys, 4).k).toBeCloseTo(1, 2)
  })
})
