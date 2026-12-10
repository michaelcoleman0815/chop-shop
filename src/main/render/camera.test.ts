import { execFileSync, spawnSync } from 'child_process'
import { existsSync } from 'fs'
import { describe, expect, it } from 'vitest'
import { ease, CAMERA_SHUTTER, LOOP_END, LOOP_OPEN, loopMoves, viewAt, type CameraPlan, type Ease } from '../../shared/edit'
import { graphInFile } from '../cut-render'
import { blurredMove, easeExpr, frameMoveChains, perspectiveFor, PHONE_MOMENTS, planShutter } from './camera'

/** An ffmpeg to evaluate the expressions with: the one asked for, the app's own, or the system's. */
function findFfmpeg(): string | null {
  const candidates = [process.env.FFMPEG_PATH, 'ffmpeg']
  try {
    candidates.splice(1, 0, require('ffmpeg-static') as string)
  } catch {
    // Not installed here: the system's, if any.
  }
  for (const bin of candidates) {
    if (!bin) continue
    if (bin !== 'ffmpeg' && !existsSync(bin)) continue
    if (spawnSync(bin, ['-version']).status === 0) return bin
  }
  return null
}

const FFMPEG = findFfmpeg()
const RATE = 400

describe.skipIf(!FFMPEG)("the export's camera curves", () => {
  it.each<Ease>(['linear', 'in-out', 'out', 'glide', 'punch'])('ease %s runs as the preview’s, number for number', (kind) => {
    // ffmpeg itself works the expression out at every step of the way, as the perspective filter does each frame.
    const raw = execFileSync(FFMPEG as string, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `aevalsrc='st(8,t);${easeExpr(kind)}':s=${RATE}:d=1.01`,
      '-f',
      'f64le',
      '-acodec',
      'pcm_f64le',
      '-'
    ])
    const got = new Float64Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 8))
    expect(got.length).toBeGreaterThanOrEqual(RATE)
    for (let k = 0; k <= RATE; k += 8) expect(got[k]).toBeCloseTo(ease(kind, k / RATE), 6)
  })
})

describe.skipIf(!FFMPEG)("the export's camera blur", () => {
  const fps = 30
  const W = 192
  const H = 108
  const FRAMES = 24
  // A whip from 2x to the whole frame in a third of a second, from 0.2 s in, about the middle.
  const plan: CameraPlan = {
    keys: [
      { t: 0.2, zoom: 2, x: 0.5, y: 0.5, ease: 'linear' },
      { t: 0.53, zoom: 1, x: 0.5, y: 0.5, ease: 'linear' }
    ],
    shake: null,
    fw: 1,
    fh: 1
  }
  /** The frames a chain over a test picture makes, grey, one array each. */
  function frames(chain: string): Uint8Array[] {
    const raw = execFileSync(FFMPEG as string, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=s=${W}x${H}:r=${fps}:d=${FRAMES / fps}`,
      '-filter_complex',
      `[0:v]format=gray,${chain}[out]`,
      '-map',
      '[out]',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      '-'
    ], { maxBuffer: 64 << 20 })
    const size = W * H
    return Array.from({ length: Math.floor(raw.byteLength / size) }, (_, i) => new Uint8Array(raw.buffer, raw.byteOffset + i * size, size))
  }

  it('averages the view across a 150-degree shutter where it moves fast, and leaves every other frame exactly as it was', () => {
    const shutter = planShutter(plan, 0, fps, { width: W, height: H })!
    expect(shutter).not.toBeNull()
    // Sharp while it holds; blurred from the frame the move starts in to the last it still smears in.
    expect(shutter.stretches).toEqual([[7, 15]])
    expect(shutter.offsets[0]).toBe(0)
    expect(Math.max(...shutter.offsets) - Math.min(...shutter.offsets)).toBeCloseTo(CAMERA_SHUTTER / fps, 9)
    const sharp = frames(perspectiveFor(plan, 0, fps, W / H))
    const blurred = frames(blurredMove((o, on) => perspectiveFor(plan, o, fps, W / H, on), 0, shutter, 't0'))
    const each = shutter.offsets.map((d) => frames(perspectiveFor(plan, d, fps, W / H)))
    expect(blurred.length).toBe(FRAMES)
    for (let i = 0; i < FRAMES; i++) {
      const [from, to] = shutter.stretches[0]
      if (i < from || i > to) {
        expect(Buffer.compare(Buffer.from(blurred[i]), Buffer.from(sharp[i])), `frame ${i}`).toBe(0)
        continue
      }
      let worst = 0
      let moved = 0
      for (let p = 0; p < W * H; p++) {
        const mean = each.reduce((sum, f) => sum + f[i][p], 0) / each.length
        worst = Math.max(worst, Math.abs(blurred[i][p] - mean))
        moved += Math.abs(blurred[i][p] - sharp[i][p])
      }
      expect(worst, `frame ${i}`).toBeLessThanOrEqual(1)
      // And the blur shows where the whip is under way: the frame is not its sharp self.
      if (i > from + 1 && i < to - 1) expect(moved / (W * H), `frame ${i}`).toBeGreaterThan(0.3)
    }
  })

  it('draws a phone’s move, whose scale and crop have no timeline, from five moments across the same shutter', () => {
    const shutter = planShutter(plan, 0, fps, { width: 1080, height: 1920 })!
    expect(shutter.offsets.length).toBeGreaterThan(PHONE_MOMENTS)
    const graph = blurredMove((o) => `move(${o.toFixed(5)})`, 0, shutter, 'p', false)
    const moments = [...graph.matchAll(/move\((-?[\d.]+)\)/g)].map((m) => Number(m[1]))
    expect(moments).toHaveLength(PHONE_MOMENTS)
    expect(moments[0]).toBe(0)
    expect(Math.max(...moments) - Math.min(...moments)).toBeCloseTo(CAMERA_SHUTTER / fps, 4)
    // The mix still passes the frame's own moment outside the stretches that smear.
    expect(graph).toMatch(/mix=inputs=5:enable='between\(n,\d+,\d+\)'/)
  })

  it('leaves a move too slow to smear as it was', () => {
    const slow: CameraPlan = { ...plan, keys: [{ ...plan.keys[0], t: 0, zoom: 1.1 }, { ...plan.keys[1], t: 5.5 }] }
    expect(planShutter(slow, 0, fps, { width: 1080, height: 1920 })).toBeNull()
    expect(blurredMove((o) => `move${o}`, 0.5, null, 'x')).toBe('move0.5')
  })
})

describe.skipIf(!FFMPEG)("a loop's whips over the finished picture", () => {
  const fps = 30
  const W = 108
  const H = 192
  const TOTAL = 60
  const at = { x: 0.5, y: 0.3 }
  const moves = loopMoves({ loop: { end: true } }, fps, TOTAL, () => at)
  /** The frames of a test picture through a chain, grey. */
  async function run(graph: (input: string) => { chains: string[]; out: string }): Promise<Uint8Array[]> {
    const g = graph('pic')
    // As the export hands it over: in a file where it is longer than a command line, which on Windows it is.
    const { args, done } = await graphInFile([
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=s=${W}x${H}:r=${fps}:d=${TOTAL / fps}`,
      '-filter_complex',
      [`[0:v]format=gray[pic]`, ...g.chains, `[${g.out}]null[out]`].join(';'),
      '-map',
      '[out]',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      '-'
    ])
    const raw = execFileSync(FFMPEG as string, args, { maxBuffer: 64 << 20 })
    await done()
    const size = W * H
    return Array.from({ length: Math.floor(raw.byteLength / size) }, (_, i) => new Uint8Array(raw.buffer, raw.byteOffset + i * size, size))
  }

  it('opens at 3.1x, out to the whole frame on the 10th frame, ends at 1.20x and 1.54x, and leaves the middle alone', async () => {
    expect(moves.map((m) => [m.startFrame, m.endFrame])).toEqual([
      [0, 10],
      [57, 60]
    ])
    const [open, end] = moves
    expect(viewAt(open.plan, 0).zoom).toBeCloseTo(LOOP_OPEN.zoom, 6)
    expect(viewAt(open.plan, 9 / 30).zoom).toBeCloseTo(1, 6)
    // Evenly in its value, as theirs: 0.233x a frame.
    for (let i = 0; i <= 9; i++) expect(viewAt(open.plan, i / 30).zoom).toBeCloseTo(3.1 - (2.1 * i) / 9, 6)
    expect(viewAt(end.plan, 0).zoom).toBeCloseTo(1, 6)
    expect(viewAt(end.plan, 1 / 30).zoom).toBeCloseTo(LOOP_END[0], 6)
    expect(viewAt(end.plan, 2 / 30).zoom).toBeCloseTo(LOOP_END[1], 6)
    // The point held still stays where it is in the frame at every zoom.
    for (const t of [0, 0.1, 0.2]) {
      const v = viewAt(open.plan, t)
      expect(v.x + (at.x - 0.5) / v.zoom).toBeCloseTo(at.x, 9)
      expect(v.y + (at.y - 0.5) / v.zoom).toBeCloseTo(at.y, 9)
    }
    const plain = await run((input) => ({ chains: [], out: input }))
    const whipped = await run((input) => frameMoveChains(moves, input, fps, TOTAL, { width: W, height: H }))
    expect(whipped.length).toBe(TOTAL)
    const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0
    for (let i = 10; i < 57; i++) expect(same(whipped[i], plain[i]), `frame ${i}`).toBe(true)
    for (const i of [0, 4, 8, 58, 59]) expect(same(whipped[i], plain[i]), `frame ${i}`).toBe(false)
  })

  it('needs a Short long enough to hold both', () => {
    expect(loopMoves({ loop: { end: true } }, 30, 40, () => at)).toEqual([])
    expect(loopMoves({}, 30, 600, () => at)).toEqual([])
    expect(loopMoves({ loop: { end: false } }, 30, 600, () => at).length).toBe(1)
  })
})
