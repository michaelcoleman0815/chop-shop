import { promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import type { Cut, Resolved, Source } from '../shared/edit'
import { clearPages, onStage, pageFrameAt, stagedSource, stageRuns, type StagePlate } from './stage'
import { offStage, plainCut } from '../shared/stage/plain'

const piece = (srcStart: number, srcEnd: number, outStart: number, over: object = {}): Resolved['pieces'][number] =>
  ({ source: 's1', srcStart, srcEnd, outStart, outEnd: outStart + srcEnd - srcStart, ...over }) as Resolved['pieces'][number]
const resolved = (pieces: Resolved['pieces'], words: Resolved['words'] = []): Resolved => ({ pieces, words, beats: [], durationSec: pieces[pieces.length - 1].outEnd })
const source = { id: 's1', path: '/a.mp4', width: 1920, height: 1080, fps: 60, durationSec: 100, color: { warmth: 1 } } as unknown as Source

describe('the page a clip plays on', () => {
  it('makes one stretch of pieces that run straight on, and two where the recording jumps', () => {
    expect(stageRuns(resolved([piece(10, 14, 0), piece(14.01, 18, 4), piece(30, 33, 8)]))).toEqual([{ from: 10, to: 18 }, { from: 30, to: 33 }])
  })

  it('is only for one recording played straight, upright', () => {
    const one = resolved([piece(0, 4, 0)])
    expect(stagedSource({ aspect: 'vertical' } as Cut, one, [source])?.id).toBe('s1')
    expect(stagedSource({ aspect: 'original' } as Cut, one, [source])).toBeNull()
    expect(stagedSource({ aspect: 'vertical' } as Cut, resolved([piece(0, 4, 0), piece(9, 12, 4, { source: 's2' })]), [source])).toBeNull()
    expect(stagedSource({ aspect: 'vertical' } as Cut, resolved([piece(0, 4, 0, { hold: 1 })]), [source])).toBeNull()
  })

  it('is masked with the very frame on show, at a join in the middle of a frame too', () => {
    // As the export cuts it, measured frame for frame: on the nearest whole frame, and on from where the piece starts.
    const cut = resolved([piece(20, 21.675, 0), piece(30, 34.635, 1.675), piece(50, 60, 6.31)])
    const on = (frame: number): number | null => pageFrameAt({ fps: 30, offsetSec: 19 }, cut, frame / 30)
    expect([49, 50, 51].map(on)).toEqual([79, 330, 331])
    expect([188, 189, 190].map(on)).toEqual([468, 930, 931])
    expect(pageFrameAt({ fps: 30, offsetSec: 19 }, cut, 40)).toBeGreaterThan(1229)
  })

  it('plays the page for every beat, with the recording’s own crop and title left off', () => {
    const cut = {
      aspect: 'vertical', reframe: true, punchJumps: true, look: { contrast: 1 }, stage: { style: 'wall' }, captions: { on: true, preset: 'stage' },
      motion: [{ id: 'm1', kind: 'banner' }, { id: 'm2', kind: 'number' }], beats: [{ id: 'b1', treatment: { zoom: 1.2, bw: true } }]
    } as unknown as Cut
    const plate = { path: '/page.mp4', matte: '/m.mp4', offsetSec: 9, durationSec: 20, fps: 30, of: 's1', faces: [] } as StagePlate
    const on = onStage(cut, [source], plate)
    expect(on.cut).toMatchObject({ reframe: false, punchJumps: false, motion: [{ id: 'm2' }], angles: [{ source: 'stage', of: 's1', offsetSec: -9 }] })
    expect(on.cut.look).toBeUndefined()
    expect(on.cut.beats[0].treatment).toMatchObject({ zoom: 1, bw: false, angle: { source: 'stage', layout: 'full' } })
    expect(on.sources.map((s) => [s.id, s.fps])).toEqual([['s1', 30], ['stage', 30]])
    const off = offStage(cut)
    expect(off.stage).toBeUndefined()
    expect(off.captions.preset).toBe('sermon')
    expect(plainCut(on.cut).stage).toBeUndefined()
  })

  it('keeps the few pages used last, and touches nothing it did not make', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'pages-'))
    try {
      const names = ['a', 'b', 'c', 'd', 'e'].map((c) => c.repeat(20))
      for (const [i, name] of [...names, 'someone-elses'].entries()) {
        await fs.mkdir(join(dir, name))
        await fs.writeFile(join(dir, name, 'page.mp4'), '')
        await fs.utimes(join(dir, name), 1000 + i, 1000 + i)
      }
      await fs.utimes(join(dir, 'someone-elses'), 1, 1)
      await clearPages(dir, 3)
      expect((await fs.readdir(dir)).sort()).toEqual([...names.slice(2), 'someone-elses'])
      await clearPages(join(dir, 'not-there'))
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
