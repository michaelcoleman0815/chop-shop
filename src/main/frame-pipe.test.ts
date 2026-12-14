import { spawn } from 'child_process'
import { describe, expect, it } from 'vitest'
import { AHEAD_FRAMES, FramePipe } from './frame-pipe'
import { findFfmpeg } from './test-media'

const FFMPEG = findFfmpeg()

describe.skipIf(!FFMPEG)('frames read off ffmpeg', () => {
  it('holds only a few frames ahead while nothing is drawn, then gives every frame in order', async () => {
    const [w, h, count] = [320, 180, 240]
    // Each frame's first pixel carries its number, so the order can be checked.
    const child = spawn(FFMPEG as string, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${w}x${h}:r=30:d=${count / 30}`,
      '-vf', "geq=r='N':g='N':b='N',format=rgba", '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'
    ])
    const pipe = new FramePipe(child.stdout, w * h * 4)
    // ffmpeg makes these far faster than this; a reader that never paused would hold most of the clip by now.
    await new Promise((r) => setTimeout(r, 600))
    expect(pipe.held).toBeGreaterThanOrEqual(1)
    expect(pipe.held).toBeLessThan(AHEAD_FRAMES + 1)
    const firsts: number[] = []
    for (let f = await pipe.next(); f; f = await pipe.next()) firsts.push(f[0])
    expect(firsts).toHaveLength(count)
    expect(firsts.every((v, i) => v === i % 256)).toBe(true)
    expect(await pipe.next()).toBeNull()
  })
})
