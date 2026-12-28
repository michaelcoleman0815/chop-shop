import { promises as fs } from 'fs'
import { join } from 'path'
import { DEFAULT_LOUDNESS } from '../shared/edit/schema'
import { onFrames, type Stretch } from '../shared/clipping/whole'
import { frameRate, frameSize, runRender, soundChannelOf } from './cut-render'
import { FFMPEG_PATH, H264_ENCODER, probe } from './ffmpeg'
import { colorConversion, hasZscale } from './intake'
import { loudnessTo, roomClean, type RoomClean } from './render/audio'
import { measureSound, planSound, printRuns, writePrint, type SoundSpan } from './render/levels'

/**
 * A whole sermon as a file ready to post: its stretches (shared/clipping/whole) joined, the voice brought up to where
 * YouTube plays things through the same room and loudness steps an edit's goes through, and nothing over the picture.
 *
 * An edit is rendered twice over, through intermediate files many times its size, which suits a minute and not the
 * forty a sermon runs. Here each stretch is encoded once, at the size it will be posted, and they are joined without
 * encoding again. A stretch already made is kept, so a computer that was shut carries on where it was.
 */

/** One stretch melts into the next over this long, so a cut on the same shot doesn't jump. */
const DISSOLVE_SEC = 0.2
const FADE_OUT_SEC = 0.8
/** Each stretch's sound eases in and out over this, in the quiet it was cut in, so nothing clicks. */
const EASE_SEC = 0.02

/**
 * Bits a second for a sermon that goes up to a page, down to a phone and on to YouTube, which makes its own copies:
 * enough that a speaker under stage light holds up (6 Mb/s at 1080p60, 4.5 at 30), and forty minutes still under 2 GB.
 */
export function sermonBitrate(width: number, height: number, fps: number): number {
  const full = fps > 31 ? 6e6 : 4.5e6
  return Math.round(Math.max(1.5e6, full * Math.min(1, (width * height) / (1920 * 1080))) / 1e5) * 1e5
}

const sec = (t: number): string => t.toFixed(6)

/** The sound of the whole cut, once: each stretch from the recording, the room taken down, the voice brought up. */
async function renderSound(path: string, stretches: { startSec: number; endSec: number }[], totalSec: number, dir: string, onProgress: (f: number) => void, signal?: AbortSignal): Promise<string> {
  const out = join(dir, 'sound.m4a')
  if (await fs.stat(out).catch(() => null)) return out
  const channel = await soundChannelOf(FFMPEG_PATH, path)
  let outStart = 0
  const spans: SoundSpan[] = stretches.map((s) => {
    const length = s.endSec - s.startSec
    const span = { path, startSec: s.startSec, srcSec: length, outStart, outSec: length, ...(channel === null ? {} : { channel }) }
    outStart += length
    return span
  })
  const levels = await measureSound(FFMPEG_PATH, spans, signal).catch(() => null)
  signal?.throwIfAborted()
  onProgress(0.4)
  const plan = planSound(DEFAULT_LOUDNESS, levels, true)
  let room: RoomClean | null = null
  if (plan.clean && levels) {
    const print = join(dir, 'room.wav')
    const samples = await writePrint(FFMPEG_PATH, printRuns(levels), print, signal).catch(() => null)
    room = { ...plan.clean, print: samples ? { path: print, samples } : null }
  }
  const inputs = spans.flatMap((s) => ['-ss', sec(s.startSec), '-t', sec(s.srcSec + 0.1), '-vn', '-sn', '-dn', '-i', path])
  const both = channel === null ? '' : `pan=stereo|c0=c${channel}|c1=c${channel},`
  const chains = spans.map((s, k) =>
    `[${k}:a]${both}aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=end_sample=${Math.round((s.outStart + s.outSec) * 48000) - Math.round(s.outStart * 48000)},` +
    `asetpts=PTS-STARTPTS,afade=t=in:d=${EASE_SEC},afade=t=out:st=${sec(Math.max(0, s.srcSec - EASE_SEC))}:d=${EASE_SEC}[a${k}]`)
  chains.push(`${spans.map((_, k) => `[a${k}]`).join('')}concat=n=${spans.length}:v=0:a=1[cut]`)
  let label = 'cut'
  if (room) {
    if (room.print) inputs.push('-i', room.print.path)
    chains.push(...roomClean(room, label, 'room', totalSec, room.print ? spans.length : null))
    label = 'room'
  }
  if (plan.lufs !== null && levels) {
    chains.push(loudnessTo(plan.lufs, label, 'loud', totalSec))
    label = 'loud'
  }
  // Which speakers it is for, said here: nothing after this says it, and ffmpeg won't guess past loudnorm.
  chains.push(`[${label}]aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=out:st=${sec(Math.max(0, totalSec - FADE_OUT_SEC))}:d=${FADE_OUT_SEC}[out]`)
  await runRender(
    FFMPEG_PATH, ['-y', '-hide_banner', ...inputs, '-filter_complex', chains.join(';'), '-map', '[out]', '-c:a', 'aac', '-b:a', '192k', '-f', 'mp4', `${out}.part`], totalSec,
    (f) => onProgress(0.4 + f * 0.6), signal
  )
  await fs.rename(`${out}.part`, out)
  return out
}

export interface WholeMade {
  path: string
  width: number
  height: number
  durationSec: number
}

/** The finished sermon, in `dir`, which holds what's made so far until it's whole. */
export async function renderWhole(path: string, stretches: Stretch[], dir: string, onProgress: (fraction: number) => void = () => undefined, signal?: AbortSignal): Promise<WholeMade> {
  await fs.mkdir(dir, { recursive: true })
  const meta = await probe(path)
  const fps = frameRate(meta.fps > 0 ? meta.fps : 30)
  const { width, height } = frameSize('original', meta)
  const pieces = onFrames(stretches, fps)
  const totalSec = pieces.reduce((n, p) => n + p.frames, 0) / fps
  const rate = sermonBitrate(width, height, fps)
  const color = meta.facts.color === 'sdr' ? null : colorConversion(meta.facts.color, await hasZscale(FFMPEG_PATH))
  const picture = `${color ? `${color},` : ''}scale=${width}:${height}:flags=bicubic,setsar=1,fps=${fps},format=yuv420p`
  const read = process.platform === 'darwin' ? ['-hwaccel', 'videotoolbox'] : []

  const sound = meta.facts.audio === null ? null : await renderSound(path, pieces, totalSec, dir, (f) => onProgress(f * 0.08), signal)
  const from = sound ? 0.08 : 0

  const names: string[] = []
  let done = 0
  for (const [k, p] of pieces.entries()) {
    const name = `piece-${String(k).padStart(3, '0')}.mp4`
    names.push(name)
    const file = join(dir, name)
    const length = p.frames / fps
    if (!(await fs.stat(file).catch(() => null))) {
      // The stretch before runs on under this one's first moment, and melts away.
      const over = k > 0 ? Math.min(DISSOLVE_SEC, length / 2) : 0
      const inputs = [...read, '-ss', sec(p.startSec), '-t', sec(length + 1), '-i', path]
      const chains = [`[0:v:0]setpts=PTS-STARTPTS,${picture}[on]`]
      let label = 'on'
      if (over) {
        inputs.push(...read, '-ss', sec(pieces[k - 1].endSec), '-t', sec(over + 0.2), '-i', path)
        chains.push(`[1:v:0]setpts=PTS-STARTPTS,${picture},format=yuva420p,trim=end=${sec(over)},fade=t=out:st=0:d=${sec(over)}:alpha=1[off]`)
        chains.push(`[on][off]overlay=eof_action=pass,format=yuv420p[both]`)
        label = 'both'
      }
      if (k === pieces.length - 1) {
        chains.push(`[${label}]fade=t=out:st=${sec(Math.max(0, length - FADE_OUT_SEC))}:d=${FADE_OUT_SEC}[end]`)
        label = 'end'
      }
      chains.push(`[${label}]tpad=stop=-1:stop_mode=clone,trim=end_frame=${p.frames},setpts=N/${fps}/TB[v]`)
      await runRender(
        FFMPEG_PATH,
        [
          '-y', '-hide_banner', ...inputs, '-filter_complex', chains.join(';'), '-map', '[v]', '-an', ...H264_ENCODER, '-profile:v', 'high',
          '-b:v', String(rate), '-maxrate', String(Math.round(rate * 1.5)), '-bufsize', String(rate * 2), '-g', String(fps * 2), '-r', String(fps),
          '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-video_track_timescale', String(fps * 512), '-f', 'mp4', `${file}.part`
        ],
        length,
        (f) => onProgress(from + ((done + f * p.frames) / (totalSec * fps)) * (0.98 - from)),
        signal
      )
      await fs.rename(`${file}.part`, file)
    }
    done += p.frames
    onProgress(from + (done / (totalSec * fps)) * (0.98 - from))
  }

  const list = join(dir, 'pieces.ffconcat')
  await fs.writeFile(list, ['ffconcat version 1.0', ...names.flatMap((n, k) => [`file '${n}'`, `duration ${sec(pieces[k].frames / fps)}`]), ''].join('\n'))
  const out = join(dir, 'sermon.mp4')
  await runRender(
    FFMPEG_PATH, ['-y', '-hide_banner', '-f', 'concat', '-safe', '0', '-i', list, ...(sound ? ['-i', sound, '-map', '0:v:0', '-map', '1:a:0'] : ['-map', '0:v:0']), '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', `${out}.part`],
    totalSec, (f) => onProgress(0.98 + f * 0.02), signal
  )
  await fs.rename(`${out}.part`, out)
  // Joined, the pieces are only as much space again.
  for (const n of [...names, 'pieces.ffconcat', 'sound.m4a', 'room.wav']) await fs.rm(join(dir, n), { force: true })
  return { path: out, width, height, durationSec: totalSec }
}
