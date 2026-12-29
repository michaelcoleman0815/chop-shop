import { spawn } from 'child_process'
import { existsSync, promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { ClipPage } from '../shared/clipping/turns'
import { FFMPEG_PATH } from './ffmpeg'
import { platform } from './platform'
import { VISION_PATH } from './track'

/**
 * The words already on a recording's picture through a clip, read on this Mac by the Vision helper (chopshop-vision
 * --text): a verse on the screen behind the speaker, and the bar of one a church's stream lays across the foot. A page of
 * the clip's own (shared/stage) keeps its big word off the first and frames the second out.
 */

export interface PictureLine {
  text: string
  x: number
  y: number
  w: number
  h: number
}

/** A frame this often, in seconds: nobody puts a verse up for less than two of them. */
const EVERY = 2
/** Read at once. */
const AT_ONCE = 3
/** The fast reader misses thin type on a picture smaller than this. */
const WIDE = 960

/**
 * The top of the picture once more, only its brightest parts and with room above them: the reader sees nothing in a
 * verse whose first line runs off the top of the picture, or whose last is half behind the speaker's hair. What it
 * makes of those is not words anyone would know, only that there are some.
 */
const WALL = 0.45
const WALL_ONLY = `crop=iw:ih*${WALL}:0:0,format=gray,curves=all='0/0 0.6/0 0.75/1 1/1',scale=1440:-2,pad=iw:ih+200:0:100`

const lettersIn = (text: string): number => (text.match(/\p{L}/gu) ?? []).length

/** A line of a bar across the foot: a long one, low down. */
const isBar = (l: PictureLine): boolean => l.y > 0.6 && l.w >= 0.25 && lettersIn(l.text) >= 10
/** Words on the wall behind their head. */
const isBehind = (l: PictureLine): boolean => l.w >= 0.12 && lettersIn(l.text) >= 4

/** What a page has to work round, from the lines read in each frame and in the wall of it alone, timed on the recording's clock. */
export function pageFrom(frames: { t: number; lines: PictureLine[]; wall?: PictureLine[] }[]): ClipPage {
  const bars: ClipPage['bars'] = []
  for (const f of frames) {
    const low = f.lines.filter(isBar)
    if (low.length === 0) continue
    // The bar starts above its first line by about that line's height again.
    const top = Math.max(0.4, Math.min(...low.map((l) => l.y - Math.max(0.04, l.h))))
    const last = bars[bars.length - 1]
    // Up from the frame before it was first seen to the one after it was last.
    if (last && f.t - EVERY * 1.5 <= last.to) Object.assign(last, { to: f.t + EVERY, top: Math.min(last.top, top) })
    else bars.push({ from: Math.max(0, f.t - EVERY), to: f.t + EVERY, top })
  }
  const behind = frames.filter((f) => (f.wall ?? []).some(isBehind) || f.lines.some((l) => l.y + l.h / 2 < WALL && isBehind(l)))
  const busy = behind.length >= 2
  return { busy, ...(busy ? { under: Math.round((behind.length / frames.length) * 100) / 100 } : {}), bars: bars.slice(0, 20) }
}

function read(bin: string, picture: string): Promise<PictureLine[]> {
  return new Promise((resolve) => {
    const child = spawn(bin, ['--text', picture, '--fast'], { stdio: ['ignore', 'pipe', 'ignore'] })
    const out: Buffer[] = []
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000)
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.on('error', () => {
      clearTimeout(timer)
      resolve([])
    })
    child.on('close', () => {
      clearTimeout(timer)
      try {
        resolve((JSON.parse(Buffer.concat(out).toString('utf8')) as { lines: PictureLine[] }).lines)
      } catch {
        resolve([])
      }
    })
  })
}

/** Whether this computer can cut a speaker out and stand them on a page (main/stage). */
export const canMakePages = (): boolean => process.platform === 'darwin' && existsSync(VISION_PATH())

/** What is on the picture through a stretch of a recording, less any of it that is left out; null where no page can be made. */
export async function readPicture(path: string, startSec: number, endSec: number, skips: { startSec: number; endSec: number }[] = []): Promise<ClipPage | null> {
  if (!canMakePages()) return null
  const times: number[] = []
  for (let t = startSec + 0.5; t < endSec; t += EVERY) if (!skips.some((s) => t > s.startSec && t < s.endSec)) times.push(t)
  const dir = await fs.mkdtemp(join(tmpdir(), 'cutalong-words-'))
  try {
    const frames: { t: number; lines: PictureLine[]; wall: PictureLine[] }[] = []
    for (let i = 0; i < times.length; i += AT_ONCE)
      frames.push(...(await Promise.all(times.slice(i, i + AT_ONCE).map(async (t, k) => {
        const [picture, wall] = [join(dir, `${i + k}.png`), join(dir, `${i + k}-wall.png`)]
        const one = (vf: string, to: string): string[] => ['-an', '-frames:v', '1', '-vf', vf, '-y', to]
        const r = await platform().run(FFMPEG_PATH, ['-hide_banner', '-nostats', '-loglevel', 'error', '-ss', t.toFixed(3), '-i', path, ...one(`scale=${WIDE}:-2`, picture), ...one(WALL_ONLY, wall)])
        if (r.code !== 0) return { t, lines: [], wall: [] }
        const [lines, behind] = await Promise.all([read(VISION_PATH(), picture), read(VISION_PATH(), wall)])
        return { t, lines, wall: behind }
      }))))
    return pageFrom(frames)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
