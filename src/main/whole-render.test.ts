import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FFMPEG_PATH, FFPROBE_PATH } from './ffmpeg'
import { countFrames, ffmpegRun, findFfmpeg, loudnessOf, onsets } from './test-media'
import { renderWhole, sermonBitrate } from './whole-render'

/**
 * A made-up service, rendered for real: every two seconds a white flash and a beep start together, quietly, over a
 * hiss. In the finished sermon they still start together, however many cuts came before.
 */
describe.skipIf(!findFfmpeg() || !existsSync(FFMPEG_PATH))('a whole sermon, rendered', () => {
  let dir = ''
  let path = ''
  const FPS = 30

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cutalong-whole-'))
    path = join(dir, 'service.mp4')
    ffmpegRun(FFMPEG_PATH, [
      '-f', 'lavfi', '-i', `color=c=0x203040:s=320x180:r=30000/1001:d=60,drawbox=c=white:t=fill:enable='lt(mod(t,2),0.3)'`,
      '-f', 'lavfi', '-i', `aevalsrc='0.012*sin(2*PI*600*t)*lt(mod(t,2),0.3)+0.0002*random(0)':s=48000:d=60`,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '90', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path
    ])
  })
  afterAll(() => dir && rmSync(dir, { recursive: true, force: true }))

  /** When the picture turns white, from every frame's brightness. */
  const flashes = (file: string): number[] => {
    const out = execFileSync(FFMPEG_PATH, ['-v', 'error', '-i', file, '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-an', '-f', 'null', '-']).toString()
    const frames = [...out.matchAll(/pts_time:([\d.]+)[\s\S]*?YAVG=([\d.]+)/g)].map((m) => ({ t: Number(m[1]), y: Number(m[2]) }))
    return frames.filter((f, i) => i > 0 && f.y > 180 && frames[i - 1].y <= 180).map((f) => f.t)
  }

  it('is as long as its stretches, with picture and sound still together after every cut', async () => {
    const stretches = [
      { startSec: 3.5, endSec: 13.41 }, { startSec: 17.03, endSec: 23.7 }, { startSec: 24.9, endSec: 25.6 }, { startSec: 31.217, endSec: 41.5 }, { startSec: 45.5, endSec: 57.77 }
    ]
    const work = join(dir, 'work')
    const progress: number[] = []
    const made = await renderWhole(path, stretches, work, (f) => progress.push(f)).catch((e) => { throw new Error(e.said ?? e.message) })
    const kept = stretches.reduce((n, s) => n + s.endSec - s.startSec, 0)
    expect(Math.abs(made.durationSec - kept)).toBeLessThan(0.1)
    expect([made.width, made.height]).toEqual([320, 180])
    expect(countFrames(FFMPEG_PATH, made.path)).toBe(Math.round(made.durationSec * FPS))

    // Every frame a frame after the one before, across the joins too.
    const times = execFileSync(FFPROBE_PATH, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'csv=p=0', made.path])
      .toString().split('\n').map((l) => parseFloat(l)).filter((t) => !Number.isNaN(t))
    times.forEach((t, i) => i > 0 && expect(t - times[i - 1], `frame ${i}`).toBeCloseTo(1 / FPS, 3))

    const seen = flashes(made.path)
    const heard = onsets(FFMPEG_PATH, made.path, -30, 0.1, 'bandpass=f=600:width_type=q:w=3')
    // Where each flash that starts well inside a stretch should be.
    let out = 0
    const want: number[] = []
    for (const s of stretches) {
      for (let t = Math.ceil(s.startSec / 2) * 2; t < s.endSec - 0.4; t += 2) if (t > s.startSec + 0.3) want.push(out + t - s.startSec)
      out += s.endSec - s.startSec
    }
    expect(want.length).toBeGreaterThan(14)
    for (const t of want) {
      const near = (list: number[]): number => list.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a), Infinity)
      expect(Math.abs(near(seen) - t), `picture at ${t.toFixed(2)}`).toBeLessThan(0.07)
      expect(Math.abs(near(heard) - near(seen)), `sound at ${t.toFixed(2)}`).toBeLessThan(0.05)
    }

    // Recorded about 40 dB down, it comes up by as much as an edit's voice may, and stays under the peak.
    const before = loudnessOf(FFMPEG_PATH, path)
    const after = loudnessOf(FFMPEG_PATH, made.path)
    expect(after.lufs - before.lufs).toBeGreaterThan(15)
    expect(after.lufs - before.lufs).toBeLessThan(28)
    expect(after.truePeak).toBeLessThan(-0.5)

    expect(progress.every((f, i) => i === 0 || f >= progress[i - 1] - 1e-9)).toBe(true)
    expect(progress[progress.length - 1]).toBeCloseTo(1, 5)
  }, 60_000)

  it('carries on where it was after being stopped, and has room for a phone’s picture', async () => {
    // The first stretch is made already, in red so it can be told apart, and isn't made again.
    const work = join(dir, 'again')
    mkdirSync(work)
    ffmpegRun(FFMPEG_PATH, ['-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=30', '-frames:v', '120', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-video_track_timescale', String(FPS * 512), join(work, 'piece-000.mp4')])
    const made = await renderWhole(path, [{ startSec: 4, endSec: 8 }, { startSec: 17, endSec: 20 }], work)
    const [red, , blue] = execFileSync(FFMPEG_PATH, ['-v', 'error', '-ss', '1', '-i', made.path, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
    expect(red).toBeGreaterThan(200)
    expect(blue).toBeLessThan(60)
    expect(made.durationSec).toBeCloseTo(7, 1)
    // Once it's whole, the pieces are gone: a long sermon's are gigabytes.
    expect(readdirSync(work)).toEqual(['sermon.mp4'])
    // Forty minutes under 2 GB, whatever it was filmed at.
    for (const [w, h, fps] of [[1920, 1080, 60], [1920, 1080, 30], [1280, 720, 30]]) expect((sermonBitrate(w, h, fps) * 2400) / 8).toBeLessThan(1.9e9)
  }, 60_000)
})
