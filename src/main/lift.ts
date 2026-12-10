import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { existsSync } from 'fs'
import { basename, dirname, extname, join } from 'path'
import { VISION_PATH } from './track'

/**
 * A picture's subject lifted from its background on this computer, by the Vision helper (chopshop-vision --lift),
 * as "lift subject" does in Photos: a product photo becomes a cut-out for a pop on the chest
 * (shared/motion/templates/pops), as the owner's tech videos set products under the chin with no background. A
 * picture that is already a cut-out (a product page's transparent image) is only trimmed. Null where there is no
 * helper (not a Mac, or older than macOS 14), nothing stands out, or the subject is the whole picture: a scene is
 * not a product.
 */

export interface LiftAnswer {
  width: number
  height: number
  /** The share of the picture's pixels the cut-out keeps. */
  kept: number
  /** Lifted from its background, or only trimmed. */
  lifted: boolean
}

export interface Cutout {
  path: string
  width: number
  height: number
}

/**
 * Whether the helper's answer is a cut-out worth keeping. A lift that keeps nearly the whole picture took no
 * background away; one that keeps a sliver found only a speck. A picture that was already cut out is kept as it is.
 */
export function keepsLift(a: LiftAnswer): boolean {
  if (!(a.width > 0 && a.height > 0)) return false
  if (!a.lifted) return true
  return a.kept >= 0.01 && a.kept <= 0.9
}

/**
 * Where a picture's cut-out is kept: in `dir`, the app's own folder, under the picture's name and a short mark of
 * where it came from, so two pictures of one name do not share one; beside it where no folder is given. Never in a
 * folder of the person's own, where a dropped photo of theirs would gain a file they did not make.
 */
export function cutoutPathFor(path: string, dir?: string): string {
  const name = basename(path, extname(path))
  if (!dir) return join(dirname(path), `${name}-cutout.png`)
  return join(dir, `${name}-${createHash('sha1').update(path).digest('hex').slice(0, 8)}-cutout.png`)
}

/** Lifts a picture's subject into a PNG beside it; null when it cannot, never an error. */
export function liftPicture(path: string, opts: { bin?: string; out?: string; timeoutMs?: number } = {}): Promise<Cutout | null> {
  const bin = opts.bin ?? VISION_PATH()
  if (process.platform !== 'darwin' || !existsSync(bin)) return Promise.resolve(null)
  const out = opts.out ?? cutoutPathFor(path)
  return new Promise((resolve) => {
    const child = spawn(bin, ['--lift', path, out], { stdio: ['ignore', 'pipe', 'ignore'] })
    const chunks: Buffer[] = []
    // A minute: on a Mac whose accurate text reader has just failed, lifting waits behind it for up to that long.
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 60_000)
    child.stdout.on('data', (d: Buffer) => chunks.push(d))
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) return resolve(null)
      try {
        const a = JSON.parse(Buffer.concat(chunks).toString('utf8')) as LiftAnswer
        resolve(keepsLift(a) && existsSync(out) ? { path: out, width: Math.round(a.width), height: Math.round(a.height) } : null)
      } catch {
        resolve(null)
      }
    })
  })
}
