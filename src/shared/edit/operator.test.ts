import { describe, expect, it } from 'vitest'
import { applyOps } from './ops'
import { createDoc, currentCut } from './doc'
import { pictureSpan, resolveCut } from './resolve'
import { cameraPlan, ease, OWN_CAMERA, punchEase, viewAt } from './camera'
import { jumpZooms } from './jumps'
import { beatMove, operatorZooms, shotPlan, shotWindow, shotZoomAt, type ShotZoom } from './operator'
import { settleOps } from './settle'
import { planStyle } from '../presets/plan'
import { SKILL_PRESETS } from '../presets/skills'
import { neverFilter, neverStrip } from '../never'
import type { Cut, Op, Source, Word } from './schema'

/**
 * A tech talking head shot upright for a Short, with a face read every half second: its box is [x, y, w, h] of the
 * recording, the top of the face a fifth of the way down, as the owner sits in their Netflix take.
 */
const FACE: [number, number, number, number] = [0.3, 0.2, 0.4, 0.3]
const UPRIGHT: Source = {
  id: 's1',
  path: '/footage/netflix.mp4',
  durationSec: 120,
  width: 1080,
  height: 1920,
  fps: 60,
  faces: { everySec: 0.5, samples: Array.from({ length: 240 }, (_, i) => ({ t: i * 0.5, faces: [FACE] })) }
}

/** A sentence of `n` words from `from` seconds, 0.32 s a word. */
function said(n: number, from: number, prefix: string): Word[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`,
    source: 's1',
    text: i === n - 1 ? 'end.' : 'word',
    startSec: from + i * 0.32,
    endSec: from + i * 0.32 + 0.26
  }))
}

/**
 * Short lines of four words (about 1.2 s each) with a retake of three words after each, which is struck: every join
 * between two kept lines is then a jump in one shot. Last, one long line of 14 words (about 4.5 s).
 */
const SHORT = Array.from({ length: 9 }, (_, k) => said(4, 1 + k * 3, `l${k}-`))
const RETAKES = Array.from({ length: 9 }, (_, k) => said(3, 2.4 + k * 3, `r${k}-`))
const LONG = said(14, 30, 'long-')
const WORDS = [...SHORT.flat(), ...RETAKES.flat(), ...LONG].sort((a, b) => a.startSec - b.startSec)
const ctx = { words: WORDS, sources: [UPRIGHT] }

function made(ops: Op[] = []): { cut: Cut; resolved: ReturnType<typeof resolveCut> } {
  const doc = createDoc({ id: 'd', title: 'Netflix', source: UPRIGHT, words: WORDS })
  const strikes: Op[] = RETAKES.map((r) => ({ op: 'strike', from: r[0].id, to: r[r.length - 1].id }))
  const cut = applyOps(currentCut(doc), [...strikes, ...ops], ctx).cut
  return { cut, resolved: resolveCut(cut, WORDS, [UPRIGHT]) }
}

/** The shot zoom of the piece playing a word. */
function zoomOf(zooms: (ShotZoom | null)[], resolved: ReturnType<typeof resolveCut>, word: Word): ShotZoom | null {
  const i = resolved.pieces.findIndex((p) => p.srcStart <= word.startSec + 0.01 && word.startSec < p.srcEnd)
  return zooms[i]
}

/** cubic-bezier(x1, y1, x2, y2) at u, solved by bisection: the reference the closed form is held to. */
function bezier(x1: number, y1: number, x2: number, y2: number, u: number): number {
  const at = (a: number, b: number, s: number): number => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s ** 2 * b + s ** 3
  let lo = 0
  let hi = 1
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2
    if (at(x1, x2, mid) < u) lo = mid
    else hi = mid
  }
  return at(y1, y2, (lo + hi) / 2)
}

describe("the owner's punch curve", () => {
  it('is cubic-bezier(0.5, 0, 0, 1) exactly, in closed form', () => {
    for (let k = 0; k <= 50; k++) expect(punchEase(k / 50)).toBeCloseTo(bezier(0.5, 0, 0, 1, k / 50), 6)
    expect(ease('punch', 0)).toBe(0)
    expect(ease('punch', 1)).toBeCloseTo(1, 9)
  })

  it('runs as their 1.15 punch did on the Googlebook video, frame by frame, to within 3% of the way', () => {
    // The shot cut to at 123.22 s of "I Tried Replacing My MacBook With a Googlebook" (29.97 fps): the zoom of
    // frames after the one following the cut, against that one, read by fitting each frame to it (3 December 2026).
    // The punch sets off on the cut itself, a frame before the one they are read against.
    const seen = [1.0016, 1.0073, 1.0168, 1.0361, 1.0704, 1.0957, 1.1107, 1.1207, 1.128, 1.1335, 1.1382, 1.1418, 1.1443, 1.146]
    const frames = [3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29]
    const plan = cameraPlan({ kind: 'punch-in', zoom: 1.1495, sec: 1.3, ease: 'punch' }, 4, 0, 9 / 16, 9 / 16)
    frames.forEach((f, k) => {
      const way = (viewAt(plan, (f + 1) / 29.97).zoom - 1) / 0.1495
      expect(Math.abs(way - (seen[k] - 1) / 0.1495)).toBeLessThan(0.015)
    })
  })
})

describe('the camera over the speaker’s shots', () => {
  it('stands every shot still where the edit has no camera of its own', () => {
    const { cut, resolved } = made()
    expect(operatorZooms(cut, resolved, [UPRIGHT]).every((z) => z === null)).toBe(true)
  })

  it('pushes a long shot to 1.10 over 5.5 s, eased in and out, from the usual framing', () => {
    const { cut, resolved } = made([{ op: 'operator', set: OWN_CAMERA }])
    const zooms = operatorZooms(cut, resolved, [UPRIGHT])
    const z = zoomOf(zooms, resolved, LONG[0])!
    expect(z.keys).toEqual([
      { t: 0, zoom: 1, ease: 'linear' },
      { t: 5.5, zoom: 1.1, ease: 'in-out' }
    ])
    expect(shotZoomAt(z, 0)).toBe(1)
    // Half way through the move, half way in scale; 2.7% a second at its fastest, as theirs.
    expect(shotZoomAt(z, 2.75)).toBeCloseTo(Math.sqrt(1.1), 4)
    expect((shotZoomAt(z, 2.8) - shotZoomAt(z, 2.7)) / 0.1).toBeCloseTo(0.027, 2)
    // The shot is about 4.5 s, so it ends part way, as their 4.5 s shots end at 1.08 or so.
    expect(shotZoomAt(z, z.length)).toBeGreaterThan(1.07)
    expect(shotZoomAt(z, z.length)).toBeLessThan(1.095)
  })

  it('lands every fourth cut between still shots of the speaker closer, held, and goes back on the next', () => {
    const { cut, resolved } = made([{ op: 'operator', set: OWN_CAMERA }])
    const zooms = operatorZooms(cut, resolved, [UPRIGHT])
    const shots = SHORT.map((line) => zoomOf(zooms, resolved, line[0]))
    // Four cuts between still shots, the fourth into the 5th, which lands at 1.15 and holds; the cut out of it goes
    // back to the usual framing and starts the count again, so the 9th is the third after it.
    expect(shots.map((z) => (z ? z.keys.map((k) => k.zoom) : null))).toEqual([null, null, null, null, [1.15], null, null, null, null])
    expect(SHORT.map((line) => zoomOf(zooms, resolved, line[0])).filter(Boolean)).toHaveLength(1)
  })

  it('goes back to the usual framing on a cut the speaker made before the recording came here', () => {
    // Two sentences said straight on in one file, with the speaker's own cut a few frames into the second's start.
    const words = [...said(14, 1, 'a'), ...said(14, 5.5, 'b')]
    const own: Source = { ...UPRIGHT, cuts: [5.46] }
    const plan = (source: Source): { resolved: ReturnType<typeof resolveCut>; zooms: (ShotZoom | null)[] } => {
      const doc = createDoc({ id: 'd', title: 'Twitch', source, words })
      const cut = applyOps(currentCut(doc), [{ op: 'operator', set: { punch: { zoom: 1.2, sec: 2 } } }, { op: 'camera', beats: ['b1'], move: { kind: 'punch-in', word: 'a3' } }], {
        words,
        sources: [source]
      }).cut
      const resolved = resolveCut(cut, words, [source])
      return { resolved, zooms: operatorZooms(cut, resolved, [source]) }
    }
    const { resolved, zooms } = plan(own)
    const second = resolved.pieces.findIndex((p) => p.beat !== resolved.pieces[0].beat)
    expect(zooms[0]!.keys[zooms[0]!.keys.length - 1].zoom).toBe(1.2)
    expect(zooms.slice(second).every((z) => z === null)).toBe(true)
    // The picture changes hands on the cut itself, to a hair, and nothing heard moves.
    expect(pictureSpan(resolved.pieces[second]).srcStart).toBeCloseTo(5.459, 3)
    expect(pictureSpan(resolved.pieces[second - 1]).srcEnd).toBeCloseTo(5.459, 3)
    // With no cut known there it is one shot, and the punch holds through.
    const one = plan(UPRIGHT)
    expect(one.resolved.pieces.map((p) => [p.outStart, p.outEnd])).toEqual(resolved.pieces.map((p) => [p.outStart, p.outEnd]))
    if (Math.abs(one.resolved.pieces[second].srcStart - one.resolved.pieces[second - 1].srcEnd) < 0.02)
      expect(shotZoomAt(one.zooms[second]!, 0)).toBeGreaterThan(1.15)
  })

  it('holds the top of the face still as it zooms', () => {
    const { cut, resolved } = made([{ op: 'operator', set: OWN_CAMERA }])
    const z = zoomOf(operatorZooms(cut, resolved, [UPRIGHT]), resolved, LONG[0])!
    // The face's middle across, and a sixth of the way down it.
    expect(z.at.x).toBeCloseTo(0.5, 6)
    expect(z.at.y).toBeCloseTo(0.25, 6)
    const part = shotWindow(z, 5.5)
    // The held point is as far into the part shown as into the whole frame.
    expect((z.at.x - part.x) / part.w).toBeCloseTo(z.at.x, 6)
    expect((z.at.y - part.y) / part.h).toBeCloseTo(z.at.y, 6)
    // The export's plan keeps it there too, at either end.
    const plan = shotPlan(z)
    for (const t of [0, 5.5]) {
      const v = viewAt(plan, t)
      expect(v.x - 0.5 / v.zoom + z.at.x / v.zoom).toBeCloseTo(z.at.x, 6)
      expect(v.y - 0.5 / v.zoom + z.at.y / v.zoom).toBeCloseTo(z.at.y, 6)
    }
  })

  it('leaves a shot with a move of its own alone, and takes over the jump cuts', () => {
    const { cut, resolved } = made([
      { op: 'operator', set: OWN_CAMERA },
      { op: 'punch-jumps', on: true }
    ])
    const beat = cut.beats.find((b) => b.from === LONG[0].id)!
    const moved = applyOps(cut, [{ op: 'camera', beats: [beat.id], move: { kind: 'drift' } }], ctx).cut
    const after = resolveCut(moved, WORDS, [UPRIGHT])
    expect(zoomOf(operatorZooms(moved, after, [UPRIGHT]), after, LONG[0])).toBeNull()
    expect(jumpZooms(cut, resolved, [UPRIGHT]).every((z) => z === 1)).toBe(true)
  })

  it('runs on from a glide aside that came back, pushing from the whole frame, and never jumps without a cut', () => {
    // Three lines said straight on, one shot with no cut: a list beside the speaker glides them aside over the first
    // and back, as the Netflix Short's does; the two after it run on from there.
    const lines = [said(6, 1, 'g-'), said(12, 3, 'h-'), said(12, 7, 'i-')]
    const words = lines.flat()
    const doc = createDoc({ id: 'd', title: 'Netflix', source: UPRIGHT, words })
    const own = { words, sources: [UPRIGHT] }
    const base = applyOps(currentCut(doc), [{ op: 'operator', set: OWN_CAMERA }], own).cut
    const beatOf = (w: Word): string => base.beats.find((b) => b.from === w.id)!.id
    const glide: Op = {
      op: 'camera',
      beats: [beatOf(lines[0][0])],
      move: { kind: 'glide', zoom: 1.3, to: { x: 0.38, y: 0.5 }, sec: 0.6, in: 0, back: 0.8 }
    }
    const aside = applyOps(base, [glide], own).cut
    const r = resolveCut(aside, words, [UPRIGHT])
    const zooms = operatorZooms(aside, r, [UPRIGHT])
    const after = zoomOf(zooms, r, lines[1][0])!
    expect(after.keys.map((k) => k.zoom)).toEqual([1, 1.1])
    expect(shotZoomAt(after, 0)).toBe(1)
    expect(zoomOf(zooms, r, lines[0][0])).toBeNull()
    // A drift of its own on the last line: the stretch before it runs straight into it, so it stands still, or it
    // would drop from its push to the drift's whole frame between two words.
    const drifting = applyOps(aside, [{ op: 'camera', beats: [beatOf(lines[2][0])], move: { kind: 'drift' } }], own).cut
    const r2 = resolveCut(drifting, words, [UPRIGHT])
    expect(zoomOf(operatorZooms(drifting, r2, [UPRIGHT]), r2, lines[1][0])).toBeNull()
    // A glide that stays aside to the end leaves nothing to run on from.
    const stays = applyOps(base, [{ ...glide, move: { kind: 'glide', zoom: 1.3, to: { x: 0.38, y: 0.5 }, sec: 0.6, in: 0 } } as Op], own).cut
    const r3 = resolveCut(stays, words, [UPRIGHT])
    expect(zoomOf(operatorZooms(stays, r3, [UPRIGHT]), r3, lines[1][0])).toBeNull()
  })

  it('runs a punch-in asked for on a word inside the shot it lands in: still until the word, then in to the cut', () => {
    // A short line, then the punch early in the next: under 3 s into the shot, before a push would have begun.
    const lines = [said(5, 1, 'p-'), said(12, 2.6, 'q-')]
    const words = lines.flat()
    const doc = createDoc({ id: 'd', title: 'Netflix', source: UPRIGHT, words })
    const own = { words, sources: [UPRIGHT] }
    const base = applyOps(currentCut(doc), [{ op: 'operator', set: OWN_CAMERA }], own).cut
    const second = base.beats.find((b) => b.from === lines[1][0].id)!.id
    // On the second line's second word: the take runs on from the first line with no cut, so the shot is both lines.
    const punched = applyOps(base, [{ op: 'camera', beats: [second], move: { kind: 'punch-in', word: lines[1][1].id } }], own).cut
    const r = resolveCut(punched, words, [UPRIGHT])
    const zooms = operatorZooms(punched, r, [UPRIGHT])
    const z = zoomOf(zooms, r, lines[0][0])!
    // One shot over both lines: the second line's piece is the same move, further into it.
    const later = zoomOf(zooms, r, lines[1][6])!
    expect(later.keys).toEqual(z.keys)
    expect(later.offset).toBeGreaterThan(1.4)
    const word = r.words.find((w) => w.id === lines[1][1].id)!
    const at = word.outStart - r.pieces[0].outStart
    expect(z.keys).toEqual([
      { t: 0, zoom: 1, ease: 'linear' },
      { t: at, zoom: 1, ease: 'linear' },
      { t: at + 1.3, zoom: 1.15, ease: 'punch' }
    ])
    // Not drawn twice: the beat's own move is the camera's to run.
    expect(beatMove(punched, punched.beats.find((b) => b.id === second)!.treatment)).toBeUndefined()
    // Nothing is let out after it into a beat that runs on: it holds to the cut.
    expect(settleOps(punched, r, [UPRIGHT], 9 / 16)).toEqual([])
  })

  it('leaves out a punch in the last second of a shot, and in the first second of one a whip brought in', () => {
    // Two takes far apart in the recording, so the second line is a shot of its own, about 3.4 s long.
    const lines = [said(5, 1, 'p-'), said(10, 10, 'q-')]
    const words = lines.flat()
    const doc = createDoc({ id: 'd', title: 'Gifts', source: UPRIGHT, words })
    const own = { words, sources: [UPRIGHT] }
    const base = applyOps(currentCut(doc), [{ op: 'operator', set: OWN_CAMERA }], own).cut
    const second = base.beats.find((b) => b.from === lines[1][0].id)!.id
    const punches = (cut: Cut, word: Word): boolean => {
      const ops: Op[] = [{ op: 'camera', beats: [second], move: { kind: 'punch-in', word: word.id } }]
      const punched = applyOps(cut, ops, own).cut
      const r = resolveCut(punched, words, [UPRIGHT])
      const z = zoomOf(operatorZooms(punched, r, [UPRIGHT]), r, lines[1][0])
      return !!z && z.keys.some((k) => k.ease === 'punch')
    }
    // Early in the shot it punches; on the last word, under a second before the cut, it does not ("i dont need to
    // do fast zooms at the end of a clip").
    expect(punches(base, lines[1][1])).toBe(true)
    expect(punches(base, lines[1][9])).toBe(false)
    // Brought in on a whip, the shot settles for a second first.
    const whipped = applyOps(base, [{ op: 'transition', beats: [second], kind: 'whip-left', sec: 0.3 }], own).cut
    expect(punches(whipped, lines[1][1])).toBe(false)
    expect(punches(whipped, lines[1][4])).toBe(true)
  })

  it('in a long take, pushes in until a late punch and lands the punch on top of the push', () => {
    const lines = [said(30, 1, 'm-')]
    const words = lines.flat()
    const doc = createDoc({ id: 'd', title: 'Netflix', source: UPRIGHT, words })
    const own = { words, sources: [UPRIGHT] }
    const base = applyOps(currentCut(doc), [{ op: 'operator', set: OWN_CAMERA }], own).cut
    // The take is split into beats as it reads; the word is in the last, and the take runs on through them uncut.
    const beat = resolveCut(base, words, [UPRIGHT]).words.find((w) => w.id === words[25].id)!.beat
    const punched = applyOps(base, [{ op: 'camera', beats: [beat], move: { kind: 'punch-in', word: words[25].id } }], own).cut
    const r = resolveCut(punched, words, [UPRIGHT])
    const z = operatorZooms(punched, r, [UPRIGHT])[0]!
    const at = r.words.find((w) => w.id === words[25].id)!.outStart - r.pieces[0].outStart
    // The push as it would have run, to the word, within a thousandth.
    for (const t of [1, 2.6, 4, 5.4]) expect(shotZoomAt(z, t)).toBeCloseTo(Math.exp(Math.log(1.1) * ease('in-out', t / 5.5)), 3)
    // Then 1.15 on top of where it got to, over 1.3 s on the punch curve, and held.
    expect(shotZoomAt(z, at + 1.3)).toBeCloseTo(1.1 * 1.15, 3)
    expect(shotZoomAt(z, at + 0.65) / shotZoomAt(z, at)).toBeCloseTo(Math.exp(Math.log(1.15) * punchEase(0.5)), 3)
  })

  it('gives a punch-in asked for on a word the owner’s 1.15 over 1.3 s, about the top of the face', () => {
    const { cut } = made([{ op: 'operator', set: OWN_CAMERA }])
    const beat = cut.beats.find((b) => b.from === LONG[0].id)!
    const punched = applyOps(cut, [{ op: 'camera', beats: [beat.id], move: { kind: 'punch-in', word: LONG[5].id } }], ctx).cut
    const camera = punched.beats.find((b) => b.id === beat.id)!.treatment.camera!
    expect(camera).toMatchObject({ kind: 'punch-in', zoom: 1.15, sec: 1.3, ease: 'punch', from: { x: 0.5, y: 0.5 } })
    // The window's middle that keeps the point at (0.5, 0.25) where it was, at 1.15.
    expect(camera.to!.x).toBeCloseTo(0.5, 4)
    expect(camera.to!.y).toBeCloseTo(0.25 + 0.25 / 1.15, 4)
    // Asked for in so many words, it keeps them.
    const own = applyOps(cut, [{ op: 'camera', beats: [beat.id], move: { kind: 'punch-in', zoom: 1.3, sec: 0.25 } }], ctx).cut
    expect(own.beats.find((b) => b.id === beat.id)!.treatment.camera).toMatchObject({ zoom: 1.3, sec: 0.25, ease: 'punch' })
  })

  it('comes on with /tech-camera, in place of alternate punch-ins, and goes with a never on camera moves', () => {
    const doc = createDoc({ id: 'd', title: 'Netflix', source: UPRIGHT, words: WORDS })
    const tech = SKILL_PRESETS.find((p) => p.command === 'tech-camera')!
    const plan = planStyle(doc, { ...tech.style, pace: { secondsPerShot: 2.5 } })
    expect(plan.ops).toContainEqual({ op: 'operator', set: OWN_CAMERA })
    expect(plan.ops.some((o) => o.op === 'treat' && (o.set.zoom ?? 1) > 1)).toBe(false)
    const { cut } = made([{ op: 'operator', set: OWN_CAMERA }])
    const never = { words: WORDS, sources: [UPRIGHT], assets: [] }
    expect(neverStrip(cut, ['camera'], never).ops).toContainEqual({ op: 'operator', set: null })
    expect(neverFilter([{ op: 'operator', set: OWN_CAMERA }], ['punch-in'], never).ops).toEqual([])
  })
})
