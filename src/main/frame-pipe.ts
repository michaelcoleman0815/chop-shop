import type { Readable } from 'stream'

/**
 * Frames a reader holds ahead of the one being drawn, at most. ffmpeg decodes far faster than the graphics draw
 * (a phone clip piled up 2.9 GB, 344 frames at 1080 by 1920, in four seconds with nobody drawing), so a reader
 * that never paused held whole clips in memory: the two clips of a side-by-side comparison ran a Mac into swap
 * with its disk nearly full, and the export stalled for good. Past this, the pipe is paused and ffmpeg waits.
 */
export const AHEAD_FRAMES = 3

/** Raw frames of `bytes` each, read off a pipe in order, the pipe paused while enough are held. */
export class FramePipe {
  private buffered: Buffer[] = []
  private have = 0
  private ended = false
  private waiting: (() => void) | null = null

  constructor(
    private readonly out: Readable,
    private readonly bytes: number
  ) {
    out.on('data', (d: Buffer) => {
      this.buffered.push(d)
      this.have += d.length
      if (this.have >= bytes * AHEAD_FRAMES) out.pause()
      this.wake()
    })
    out.on('end', () => this.end())
  }

  /** Frames held and not yet read, whole or part. */
  get held(): number {
    return this.have / this.bytes
  }

  /** No more frames will come: what is held is read, then null. */
  end(): void {
    this.ended = true
    this.wake()
  }

  private wake(): void {
    const w = this.waiting
    this.waiting = null
    w?.()
  }

  /** The next frame's bytes, or null once the pipe has none left. */
  async next(): Promise<Buffer | null> {
    while (this.have < this.bytes && !this.ended) {
      this.out.resume()
      await new Promise<void>((r) => (this.waiting = r))
    }
    if (this.have < this.bytes) return null
    const all = this.buffered.length === 1 ? this.buffered[0] : Buffer.concat(this.buffered)
    const frame = all.subarray(0, this.bytes)
    const rest = all.subarray(this.bytes)
    this.buffered = rest.length ? [rest] : []
    this.have = rest.length
    if (this.have < this.bytes * AHEAD_FRAMES) this.out.resume()
    return frame
  }

  close(): void {
    this.out.removeAllListeners()
  }
}
