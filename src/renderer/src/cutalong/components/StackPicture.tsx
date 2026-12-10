import { useEffect, useRef, type CSSProperties, type RefObject } from 'react'
import type { Rect } from '../../../../shared/stream/layout'

/**
 * A streamer's Short as the export stacks it (shared/edit/stack): the camera's crop across the top of the frame
 * and the game's crop under it, both drawn from the one playing picture each frame, so they never drift. The
 * video itself stays playing underneath, unseen.
 */
export function StackPicture({
  of,
  top,
  cam,
  game,
  bw
}: {
  of: RefObject<HTMLVideoElement>
  /** The share of the frame's height the camera takes. */
  top: number
  /** The camera's and the game's crops, as shares of the recording's frame. */
  cam: Rect
  game: Rect
  bw?: boolean
}): JSX.Element {
  const upper = useRef<HTMLCanvasElement>(null)
  const lower = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let frame = 0
    const draw = (): void => {
      const video = of.current
      if (video && video.videoWidth > 0 && video.readyState >= 2) {
        for (const [canvas, r] of [
          [upper.current, cam],
          [lower.current, game]
        ] as const) {
          if (!canvas) continue
          const w = Math.max(1, Math.round(canvas.clientWidth * devicePixelRatio))
          const h = Math.max(1, Math.round(canvas.clientHeight * devicePixelRatio))
          if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h]
          const ctx = canvas.getContext('2d')
          if (!ctx) continue
          const vw = video.videoWidth
          const vh = video.videoHeight
          ctx.drawImage(video, r.x * vw, r.y * vh, r.w * vw, r.h * vh, 0, 0, w, h)
        }
      }
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [of, cam, game])
  const filter: CSSProperties = bw ? { filter: 'grayscale(1)' } : {}
  return (
    <span className="cl-stack" aria-hidden="true" style={{ position: 'absolute', inset: 0, display: 'block' }}>
      <canvas
        ref={upper}
        style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: `${top * 100}%`, ...filter }}
      />
      <canvas
        ref={lower}
        style={{ position: 'absolute', left: 0, top: `${top * 100}%`, width: '100%', bottom: 0, height: `${(1 - top) * 100}%`, ...filter }}
      />
    </span>
  )
}

/** A still's crop as a background: the region `r` of the image filling its box. */
export function cropBackground(src: string, r: Rect): CSSProperties {
  const at = (pos: number, size: number): string => (size < 0.9999 ? `${(pos / (1 - size)) * 100}%` : '0%')
  return {
    backgroundImage: `url("${src}")`,
    backgroundRepeat: 'no-repeat',
    backgroundSize: `${100 / r.w}% ${100 / r.h}%`,
    backgroundPosition: `${at(r.x, r.w)} ${at(r.y, r.h)}`
  }
}
