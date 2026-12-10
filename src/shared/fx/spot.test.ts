import { describe, expect, it } from 'vitest'
import { applyOps, createDoc, currentCut, layersAt, resolveCut, wordsFromTranscript, type Source } from '../edit'
import { buildFxScene, checkFx, NO_CUTOUTS, planFxCommand, SPOT, type Mask } from '.'

/**
 * A spot blur hides a spot for a stretch: a box that stays on what it covers as the camera moves, or the faces,
 * followed between readings. Whole from its first frame to its last, so nothing shows as it comes or goes.
 */

const words = wordsFromTranscript(
  ['My', 'email', 'is', 'right', 'here', 'on', 'the', 'screen', 'so', 'look'].map((text, i) => ({
    text,
    startSec: 0.2 + i * 0.45,
    endSec: 0.5 + i * 0.45
  })),
  's1'
)
const W = 360
const H = 640
const UPRIGHT: Source = { id: 's1', path: '/a.mp4', durationSec: 5, width: W, height: H, fps: 30 }

function scene(ops: unknown[], source: Source = UPRIGHT) {
  const doc = createDoc({ id: 'd', title: 't', source, words })
  const r = applyOps(currentCut(doc), [{ op: 'aspect', aspect: 'original' }, ...ops] as never, { words: doc.words, sources: doc.sources })
  expect(r.rejected).toEqual([])
  const resolved = resolveCut(r.cut, doc.words, doc.sources)
  const said = (id: string) => resolved.words.find((w) => w.id === id) as { outStart: number; outEnd: number }
  const built = buildFxScene({ cut: r.cut, resolved, words: doc.words, sources: doc.sources, size: { width: W, height: H }, fps: 30 })
  expect(built.hidden).toEqual([])
  return { ...built, said, cut: r.cut, resolved }
}

/** A box as the spot pads it, as shares of the frame: a tenth of its size each side, at least SPOT.padMin of the short side. */
function padded(b: [number, number, number, number]): { x0: number; y0: number; x1: number; y1: number } {
  const px = Math.max(b[2] * SPOT.pad, (Math.min(W, H) * SPOT.padMin) / W)
  const py = Math.max(b[3] * SPOT.pad, (Math.min(W, H) * SPOT.padMin) / H)
  return { x0: b[0] - px, y0: b[1] - py, x1: b[0] + b[2] + px, y1: b[1] + b[3] + py }
}

/** Where a mask is whole, as shares of the frame. */
function whole(m: Mask): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = m.width
  let y0 = m.height
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < m.height; y++)
    for (let x = 0; x < m.width; x++) {
      if (m.data[y * m.width + x] < 255) continue
      x0 = Math.min(x0, x)
      y0 = Math.min(y0, y)
      x1 = Math.max(x1, x)
      y1 = Math.max(y1, y)
    }
  return x1 < 0 ? null : { x0: x0 / m.width, y0: y0 / m.height, x1: (x1 + 1) / m.width, y1: (y1 + 1) / m.height }
}

describe('a spot blur', () => {
  it('hides the box whole from its first frame to its last, with a soft edge only outside it', () => {
    const s = scene([{ op: 'fx-add', kind: 'spot', from: 'w2', to: 'w8', box: [0.2, 0.3, 0.5, 0.1] }])
    const plan = s.plans[0]
    expect(plan.start).toBeCloseTo(s.said('w2').outStart, 6)
    for (const t of [plan.start, (plan.start + plan.end) / 2, plan.end - 1 / 30]) {
      const m = plan.frame(t, W, H, NO_CUTOUTS).masks[0]
      const b = whole(m)!
      // Whole over the box and a little round it, so the foot of a line of text cannot show under the soft edge.
      const want = padded([0.2, 0.3, 0.5, 0.1])
      expect(b.x0).toBeCloseTo(want.x0, 2)
      expect(b.x1).toBeCloseTo(want.x1, 2)
      expect(b.y0).toBeCloseTo(want.y0, 2)
      expect(b.y1).toBeCloseTo(want.y1, 2)
      // Feathered outside that, and nothing far from it.
      expect(m.data[Math.round(0.35 * H) * W + Math.round((want.x1 + 0.005) * W)]).toBeGreaterThan(0)
      expect(m.data[Math.round(0.8 * H) * W + Math.round(0.5 * W)]).toBe(0)
    }
    // A heavy blur, then merged through the mask.
    expect(plan.program.map((p) => p.op)).toEqual(['blur', 'merge'])
  })

  it('stays on what it covers when the picture is punched in', () => {
    // The spot marked at w2, on the picture as it is; the beat from w6 on is shown 1.5 times closer about the middle.
    const s = scene([
      { op: 'split', beat: 'b1', at: 'w6' },
      { op: 'treat', beats: ['b2'], set: { zoom: 1.5 } },
      { op: 'fx-add', kind: 'spot', from: 'w2', to: 'end', box: [0.3, 0.3, 0.2, 0.1] }
    ])
    const plan = s.plans[0]
    const before = whole(plan.frame(s.said('w3').outStart, W, H, NO_CUTOUTS).masks[0])!
    const after = whole(plan.frame(s.said('w8').outStart, W, H, NO_CUTOUTS).masks[0])!
    expect(before.x0).toBeCloseTo(padded([0.3, 0.3, 0.2, 0.1]).x0, 2)
    // Half again as big, and as far again from the middle.
    const closer = padded([0.5 + (0.3 - 0.5) * 1.5, 0.5 + (0.3 - 0.5) * 1.5, 0.2 * 1.5, 0.1 * 1.5])
    expect(after.x0).toBeCloseTo(closer.x0, 2)
    expect(after.x1 - after.x0).toBeCloseTo(closer.x1 - closer.x0, 2)
    expect(after.y0).toBeCloseTo(closer.y0, 2)
  })

  it('follows the faces between readings, grown to the head, and only the one nearest a point when given', () => {
    const faced: Source = {
      ...UPRIGHT,
      faces: {
        everySec: 1,
        samples: [0, 1, 2, 3, 4].map((t) => ({
          t,
          faces: [
            [0.1 + 0.1 * t, 0.2, 0.2, 0.15],
            [0.1, 0.6, 0.15, 0.1]
          ] as [number, number, number, number][]
        }))
      }
    }
    const s = scene([{ op: 'fx-add', kind: 'spot', from: 'w1', to: 'end', on: 'subject' }], faced)
    const plan = s.plans[0]
    expect(plan.target).toBe('subject')
    const m = plan.frame(1.5, W, H, NO_CUTOUTS).masks[0]
    // Between the readings either side of the moment the recording plays then: the first face's middle moves
    // from 0.3 across at 1 s to 0.4 at 2 s, evenly, rather than jumping from one reading to the next.
    const src = layersAt(s.resolved, 1.5).filter((l) => l.visible).pop()!.srcSec
    const row = Math.round(0.275 * H)
    const covered = Array.from({ length: W }, (_, x) => m.data[row * W + x] === 255)
    const left = covered.indexOf(true) / W
    const right = covered.lastIndexOf(true) / W
    expect((left + right) / 2).toBeCloseTo(0.3 + 0.1 * (src - 1), 2)
    // Widened by half the way it moved either side (0.1 across between readings), then grown half as wide again
    // to the head: the face is 0.2 wide.
    expect(right - left).toBeCloseTo((0.2 + 0.1) * SPOT.faceWide, 1)
    // The second face too.
    expect(m.data[Math.round(0.65 * H) * W + Math.round(0.175 * W)]).toBe(255)
    // With a point, only the face nearest it.
    const one = scene([{ op: 'fx-add', kind: 'spot', from: 'w1', to: 'end', on: 'subject', at: [0.2, 0.65] }], faced).plans[0]
    const m1 = one.frame(1.5, W, H, NO_CUTOUTS).masks[0]
    expect(m1.data[Math.round(0.65 * H) * W + Math.round(0.175 * W)]).toBe(255)
    expect(m1.data[row * W + Math.round(0.35 * W)]).toBe(0)
  })

  it('moves with what it covers along the path Vision followed, and keeps it hidden where the tracker lost it', () => {
    // A plate on a car crossing the frame: followed every twelfth of a second, lost for two boxes in the middle.
    const boxes = Array.from({ length: 49 }, (_, i): [number, number, number, number] | null =>
      i === 24 || i === 25 ? null : [0.1 + i * 0.01, 0.6, 0.15, 0.05]
    )
    const follow = { source: 's1', at: 0, step: 1 / 12, boxes }
    const s = scene([{ op: 'fx-add', kind: 'spot', from: 'start', to: 'end', box: [0.1, 0.6, 0.15, 0.05] }])
    const doc = createDoc({ id: 'd', title: 't', source: UPRIGHT, words })
    const cut = applyOps(s.cut, [{ op: 'fx-update', id: s.cut.fx![0].id, follow }], { words: doc.words, sources: doc.sources }).cut
    expect(cut.fx![0].follow).toEqual(follow)
    const resolved = resolveCut(cut, doc.words, doc.sources)
    const plan = buildFxScene({ cut, resolved, words: doc.words, sources: doc.sources, size: { width: W, height: H }, fps: 30 }).plans[0]
    const middle = (t: number): number => {
      const b = whole(plan.frame(t, W, H, NO_CUTOUTS).masks[0])!
      return (b.x0 + b.x1) / 2
    }
    const src = (t: number): number => layersAt(resolved, t).filter((l) => l.visible).pop()!.srcSec
    // Where the path has it at that moment of the recording: its middle 0.175 across at 0 s, a hundredth further each box.
    for (const t of [0.5, 1.2, 3.5]) expect(middle(t)).toBeCloseTo(0.175 + src(t) * 12 * 0.01, 2)
    // Lost at 2 s of the recording: still covered, where it was last seen or next.
    const lost = middle(2.01 - (src(1) - 1))
    expect(Math.abs(lost - (0.175 + 24 * 0.01))).toBeLessThan(0.02)
    // A new box drops the old path.
    const moved = applyOps(cut, [{ op: 'fx-update', id: cut.fx![0].id, box: [0.5, 0.5, 0.1, 0.1] }], { words: doc.words, sources: doc.sources }).cut
    expect(moved.fx![0].follow).toBeUndefined()
    expect(moved.fx![0].box).toEqual([0.5, 0.5, 0.1, 0.1])
  })

  it('blocks it out in a mosaic, or blacks it out', () => {
    const mosaic = scene([{ op: 'fx-add', kind: 'spot', from: 'w2', box: [0.2, 0.3, 0.5, 0.1], style: 'mosaic' }]).plans[0]
    expect(mosaic.program[0]).toMatchObject({ op: 'mosaic', block: Math.min(W, H) * SPOT.block })
    const bar = scene([{ op: 'fx-add', kind: 'spot', from: 'w2', box: [0.2, 0.3, 0.5, 0.1], style: 'bar' }]).plans[0]
    expect(bar.program[0]).toMatchObject({ op: 'dim', level: 0 })
  })

  it('asks for its spot, and reads /blur', () => {
    const ctx = { hasWord: (id: string) => /^w\d+$/.test(id), hasBeat: () => false }
    const call = { kind: 'spot', from: 'w2', to: '', on: 'frame', at: [], box: [], style: '', color: '', strength: 0, extra: [] }
    expect(checkFx(call as never, ctx)).toMatch(/needs the spot/)
    expect(checkFx({ ...call, box: [0.1, 0.2] } as never, ctx)).toMatch(/across, down, wide and tall/)
    expect(checkFx({ ...call, box: [0.1, 0.2, 0.3, 0.1] } as never, ctx)).toBeNull()
    const resolved = resolveCut(currentCut(createDoc({ id: 'd', title: 't', source: UPRIGHT, words })), words, [UPRIGHT])
    const faces = planFxCommand('blur', 'faces mosaic 4s', { resolved, time: null })
    expect(faces).toMatchObject({ op: { op: 'fx-add', kind: 'spot', on: 'subject', style: 'mosaic', to: '4s' } })
    const boxed = planFxCommand('blur', '0.6, 0.1, 0.3, 0.06 black', { resolved, time: 1 })
    expect(boxed).toMatchObject({ op: { kind: 'spot', box: [0.6, 0.1, 0.3, 0.06], style: 'bar' } })
    expect(planFxCommand('blur', '0.6 0.1', { resolved, time: 1 })).toMatchObject({ problem: expect.stringMatching(/four numbers/) })
  })
})
