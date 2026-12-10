import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => process.cwd() } }))
import { applyOps, createDoc, currentCut, resolveCut, wordsFromTranscript } from '../shared/edit'
import { readCutaways } from './cut-work'

describe('the cutaways an export reads', () => {
  const words = wordsFromTranscript(
    [
      { text: 'Discord', startSec: 0.5, endSec: 1 },
      { text: 'is', startSec: 1, endSec: 1.2 },
      { text: 'where', startSec: 3, endSec: 3.4 },
      { text: 'streamers', startSec: 3.4, endSec: 4 },
      { text: 'live.', startSec: 4, endSec: 4.5 }
    ],
    's1'
  )
  const source = { id: 's1', path: '/talk.mov', durationSec: 6, width: 1920, height: 1080, fps: 30 }
  const doc = createDoc({ id: 'd', title: 't', source, words })
  const [first, second] = currentCut(doc).beats
  const cut = applyOps(
    currentCut(doc),
    [
      { op: 'treat', beats: [first.id], set: { frame: 'split', broll: { path: '/stage.mp4', inSec: 57, muted: true } } },
      { op: 'treat', beats: [second.id], set: { frame: 'broll', broll: { path: '/max.mp4', inSec: 1.75, muted: true } } }
    ],
    doc
  ).cut
  const resolved = resolveCut(cut, doc.words, doc.sources)
  const probe = async (): Promise<{ durationSec: number; width: number; height: number; fps: number; facts: null }> => ({
    durationSec: 7,
    width: 1920,
    height: 1080,
    fps: 60,
    facts: null
  })

  it('reads only those filling the frame, over the stretch on screen and enough either side to tell a camera', async () => {
    const asked: [string, number, number][] = []
    const cam = { x: 0.737, y: 0.015, w: 0.257, h: 0.25 }
    const read = await readCutaways(cut, resolved, {
      probe,
      cutaway: async (path, startSec, endSec) => {
        asked.push([path, startSec, endSec])
        return { faces: { everySec: 0.5, samples: [{ t: startSec, faces: [[0.8, 0.05, 0.09, 0.15]] }] }, layout: { cam, face: null, score: 0.6, seen: 1 } }
      }
    })
    // The split's picture is not read; the clip filling the frame is, from just before 1.75 s, at least 6 s of it,
    // and never past its end.
    expect(asked.map((a) => a[0])).toEqual(['/max.mp4'])
    const [, from, to] = asked[0]
    expect(from).toBeLessThan(1.75)
    expect(to).toBeLessThanOrEqual(7)
    expect(to - from).toBeGreaterThanOrEqual(5)
    expect(read!.size('/max.mp4')).toEqual({ width: 1920, height: 1080 })
    expect(read!.layout('/max.mp4')?.cam).toEqual(cam)
    expect(read!.faces('/max.mp4')?.samples).toHaveLength(1)
    expect(read!.layout('/stage.mp4')).toBeNull()
  })

  it('reads none where this computer cannot, or nothing fills the frame', async () => {
    expect(await readCutaways(cut, resolved, { probe })).toBeNull()
    const split = applyOps(cut, [{ op: 'treat', beats: [second.id], set: { frame: 'split' } }], doc).cut
    const never = vi.fn()
    expect(await readCutaways(split, resolveCut(split, doc.words, doc.sources), { probe, cutaway: never })).toBeNull()
    expect(never).not.toHaveBeenCalled()
  })
})
