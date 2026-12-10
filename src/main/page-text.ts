import { spawn } from 'child_process'
import { existsSync } from 'fs'
import type { PageText } from '../shared/edit'
import { VISION_PATH } from './track'

/**
 * The words on a picture of a page, read on this computer by the Vision helper (chopshop-vision --text): each line
 * and each word with where it sits, as shares of the picture. An article graphic sweeps its marker along the very
 * words the speaker reads (shared/motion/templates/article). Null where there is no helper (not a Mac), it fails, or
 * the picture holds fewer than three lines: a photo is not a page.
 */

interface RawBox {
  x: number
  y: number
  w: number
  h: number
}

interface RawPage {
  width: number
  height: number
  lines: (RawBox & { text: string; words: (RawBox & { text: string })[] })[]
  /** "accurate", "fast" where the accurate reader did not finish in time, or "fast only" as asked. */
  reader?: string
}

/**
 * Whether this Mac's accurate reader has failed to finish: on some it never loads, and holds up other reading for a
 * minute each time it is tried, so once it has failed the fast one reads every page after it.
 */
let accurateFails = false

const round = (v: number): number => Math.round(v * 10000) / 10000
const boxOf = (b: RawBox): [number, number, number, number] => [round(b.x), round(b.y), round(b.w), round(b.h)]

/** The helper's reading as the edit keeps it: at most 300 lines of 80 words, the way the schema holds them. */
export function pageTextOf(raw: RawPage): PageText | null {
  const lines = raw.lines.filter((l) => l.text.trim())
  if (lines.length < 3) return null
  return {
    lines: lines.slice(0, 300).map((l) => ({
      text: l.text.trim().slice(0, 400),
      box: boxOf(l),
      words: l.words
        .filter((w) => w.text.trim())
        .slice(0, 80)
        .map((w) => ({ text: w.text.trim().slice(0, 80), box: boxOf(w) }))
    }))
  }
}

/** Reads the words on a picture; null when it cannot, never an error. */
export function readPageText(path: string, opts: { bin?: string; timeoutMs?: number } = {}): Promise<PageText | null> {
  const bin = opts.bin ?? VISION_PATH()
  if (process.platform !== 'darwin' || !existsSync(bin)) return Promise.resolve(null)
  return new Promise((resolve) => {
    const child = spawn(bin, ['--text', path, ...(accurateFails ? ['--fast'] : [])], { stdio: ['ignore', 'pipe', 'ignore'] })
    const out: Buffer[] = []
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 20_000)
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) return resolve(null)
      try {
        const raw = JSON.parse(Buffer.concat(out).toString('utf8')) as RawPage
        if (raw.reader === 'fast') accurateFails = true
        resolve(pageTextOf(raw))
      } catch {
        resolve(null)
      }
    })
  })
}
