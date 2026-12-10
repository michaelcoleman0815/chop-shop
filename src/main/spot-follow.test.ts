import { describe, expect, it } from 'vitest'
import { applyOps, createDoc, currentCut, wordsFromTranscript, type Source } from '../shared/edit'
import { followSpots } from './spot-follow'
import type { TrackedObject } from './track'

/**
 * A spot blur's box is followed by Vision from its word to its end, starting from what the box covers on the
 * recording, and the path goes on the spot with one fx-update.
 */
const words = wordsFromTranscript(
  ['Here', 'is', 'my', 'car', 'and', 'its', 'plate', 'going', 'past', 'now'].map((text, i) => ({
    text,
    startSec: 0.2 + i * 0.4,
    endSec: 0.5 + i * 0.4
  })),
  's1'
)
const UPRIGHT: Source = { id: 's1', path: '/footage/car.mp4', durationSec: 5, width: 1080, height: 1920, fps: 30 }

function cutWith(ops: unknown[]) {
  const doc = createDoc({ id: 'd', title: 't', source: UPRIGHT, words })
  const r = applyOps(currentCut(doc), ops as never, { words: doc.words, sources: doc.sources })
  expect(r.rejected).toEqual([])
  return { doc, cut: r.cut }
}

describe('a spot blur that follows what it hides', () => {
  it('follows the box from its word on the recording and puts the path on the spot', async () => {
    const { doc, cut } = cutWith([{ op: 'fx-add', kind: 'spot', from: 'w4', to: 'w9', box: [0.2, 0.6, 0.2, 0.05] }])
    const asked: { path: string; start: number; duration: number; box?: number[] }[] = []
    const track = async (path: string, start: number, duration: number, _rate?: number, box?: [number, number, number, number]): Promise<TrackedObject> => {
      asked.push({ path, start, duration, box })
      return { found: 'given', samples: Array.from({ length: 13 }, (_, i) => ({ t: i / 12, box: [0.2 + i * 0.01, 0.6, 0.2, 0.05] as [number, number, number, number], c: 0.9 })) }
    }
    const { ops, said } = await followSpots(cut, doc, track)
    expect(said).toBe('')
    expect(asked).toHaveLength(1)
    // From the word on the recording's clock, with the box as it is there: an upright take fills an upright frame.
    expect(asked[0].path).toBe('/footage/car.mp4')
    expect(asked[0].start).toBeCloseTo(words[3].startSec, 1)
    expect(asked[0].box!.map((v) => Number(v.toFixed(3)))).toEqual([0.2, 0.6, 0.2, 0.05])
    expect(ops).toHaveLength(1)
    expect(ops[0]).toMatchObject({ op: 'fx-update', id: cut.fx![0].id, follow: { source: 's1', step: 1 / 12 } })
    const followed = applyOps(cut, ops, { words: doc.words, sources: doc.sources }).cut
    expect(followed.fx![0].follow?.boxes[12]).toEqual([0.32, 0.6, 0.2, 0.05])
  })

  it('follows a spot on a cutaway in the cutaway’s own file', async () => {
    const doc0 = createDoc({ id: 'd', title: 't', source: UPRIGHT, words })
    const doc = { ...doc0, assets: [{ id: 'a1', kind: 'video' as const, path: '/footage/street.mp4', title: 'street', durationSec: 10, width: 1920, height: 1080, origin: { type: 'file' as const, url: null, author: null, license: null, range: null } }] }
    const r = applyOps(currentCut(doc), [
      { op: 'treat', beats: ['b1'], set: { frame: 'broll', broll: { path: '/footage/street.mp4', inSec: 3, muted: true } } },
      { op: 'fx-add', kind: 'spot', from: 'w2', to: 'w6', box: [0.4, 0.5, 0.2, 0.05] }
    ] as never, { words: doc.words, sources: doc.sources, assets: doc.assets })
    expect(r.rejected).toEqual([])
    const asked: { path: string; start: number; box?: number[] }[] = []
    const { ops } = await followSpots(r.cut, doc, async (path, start, _d, _rate, box) => {
      asked.push({ path, start, box })
      return { found: 'given', samples: [{ t: 0, box: box!, c: 1 }] }
    })
    expect(asked).toHaveLength(1)
    expect(asked[0].path).toBe('/footage/street.mp4')
    // A wide clip cropped to cover an upright frame shows its middle 0.316 of its width: the box is in that part.
    const fw = (1080 / 1920) * (1080 / 1920)
    expect(asked[0].box![0]).toBeCloseTo((1 - fw) / 2 + 0.4 * fw, 3)
    expect(asked[0].box![2]).toBeCloseTo(0.2 * fw, 3)
    expect(asked[0].start).toBeGreaterThan(3)
    expect(ops[0]).toMatchObject({ op: 'fx-update', follow: { source: '/footage/street.mp4' } })
  })

  it('leaves faces, spots held to the frame and spots already followed alone, and says when there is no Vision', async () => {
    const { doc, cut } = cutWith([
      { op: 'fx-add', kind: 'spot', from: 'w2', on: 'subject' },
      { op: 'fx-add', kind: 'spot', from: 'w2', on: 'frame', box: [0.1, 0.1, 0.2, 0.1] }
    ])
    let called = 0
    const none = await followSpots(cut, doc, async () => {
      called++
      throw new Error('never')
    })
    expect(called).toBe(0)
    expect(none).toEqual({ ops: [], said: '' })
    const boxed = cutWith([{ op: 'fx-add', kind: 'spot', from: 'w2', box: [0.1, 0.1, 0.2, 0.1] }])
    const noMac = await followSpots(boxed.cut, boxed.doc, async () => {
      throw new Error('Following an object needs the Mac’s Vision.')
    })
    expect(noMac.ops).toEqual([])
    expect(noMac.said).toMatch(/needs Cutalong on a Mac/)
  })
})
