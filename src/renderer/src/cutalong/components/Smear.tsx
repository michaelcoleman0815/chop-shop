import { useEffect, useRef, type RefObject } from 'react'

/** One moment of the shutter: where the camera has the picture then. */
export interface SmearMoment {
  transform?: string
  transformOrigin?: string
}

/**
 * A fast camera move's motion blur in the preview, as the export draws it (edit/shutter, render/camera blurredMove):
 * the frame on screen drawn once, fitted to cover the box where the video shows it, and laid as a stack of copies,
 * each moved as the camera stands at one moment of the shutter. The k-th copy is drawn at 1/(k+1) opacity over the
 * ones before it, so every moment weighs the same. Shown only over the frames that smear; the video plays on
 * underneath, unseen, and the copies follow every frame it shows.
 */
export function Smear({
  of,
  moments,
  objectPosition,
  bw
}: {
  of: RefObject<HTMLVideoElement>
  /** The frame's own moment first. */
  moments: SmearMoment[]
  /** Where the cover crop looks, as the video's own object-position: "40% 50%". */
  objectPosition?: string
  bw?: boolean
}): JSX.Element {
  const canvases = useRef<(HTMLCanvasElement | null)[]>([])
  const count = moments.length
  useEffect(() => {
    const [px, py] = (objectPosition ?? '50% 50%').split(/\s+/).map((v) => (Number.parseFloat(v) || 50) / 100)
    const draw = (): void => {
      const video = of.current
      const first = canvases.current[0]
      if (video && first && video.videoWidth > 0 && video.readyState >= 2) {
        const w = Math.max(1, Math.round(first.clientWidth * devicePixelRatio))
        const h = Math.max(1, Math.round(first.clientHeight * devicePixelRatio))
        for (const c of canvases.current.slice(0, count)) {
          if (c && (c.width !== w || c.height !== h)) [c.width, c.height] = [w, h]
        }
        const ctx = first.getContext('2d')
        if (ctx) {
          // Cover the box, as the video element does, looking where its object-position says.
          const vw = video.videoWidth
          const vh = video.videoHeight
          const k = Math.max(w / vw, h / vh)
          const cw = w / k
          const ch = h / k
          ctx.drawImage(video, (vw - cw) * px, (vh - ch) * py, cw, ch, 0, 0, w, h)
          for (const c of canvases.current.slice(1, count)) c?.getContext('2d')?.drawImage(first, 0, 0)
        }
      }
    }
    // Drawn at once, and again for every frame the video shows, playing or stepped to (as Backdrop is): never left
    // blank over the hidden video while the page waits for an animation frame.
    draw()
    const el = of.current
    const events = ['loadeddata', 'seeked']
    for (const e of events) el?.addEventListener(e, draw)
    let frame = 0
    let stopped = false
    const each = (): void => {
      if (stopped || !el) return
      draw()
      frame = el.requestVideoFrameCallback(each)
    }
    if (el && typeof el.requestVideoFrameCallback === 'function') frame = el.requestVideoFrameCallback(each)
    return () => {
      stopped = true
      for (const e of events) el?.removeEventListener(e, draw)
      if (el && frame && typeof el.cancelVideoFrameCallback === 'function') el.cancelVideoFrameCallback(frame)
    }
  }, [of, count, objectPosition])
  return (
    <span className="cl-smear" aria-hidden="true" style={{ position: 'absolute', inset: 0, display: 'block', overflow: 'hidden' }}>
      {moments.map((m, k) => (
        <canvas
          key={k}
          ref={(el) => {
            canvases.current[k] = el
          }}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            transform: m.transform,
            transformOrigin: m.transformOrigin,
            opacity: 1 / (k + 1),
            filter: bw ? 'grayscale(1)' : undefined
          }}
        />
      ))}
    </span>
  )
}
