import { keys } from '../anim'
import type { MotionCall } from '../schema'
import type { Frame } from '../theme'
import type { Layer } from '../types'
import { register, type BuildContext } from './registry'

/**
 * Footage from elsewhere on the owner's grey: a screen recording, a phone clip from TikTok or Instagram, someone
 * else's video, played on a card over their cool grey ground while they talk over it. Measured per frame on "I Tried
 * Replacing My MacBook With a Googlebook" (0:32, 1:02; 3 December 2026):
 *
 * - The ground is (237, 239, 243) and fills the frame from the cut; it ends on a cut too.
 * - One wide clip rises: the cut holds the grey alone for 8 frames at 30 (0.27 s), then the card comes up from just
 *   below the frame, streaked by motion blur, fast and then settling dead: cubic-bezier(0.2, 1, 0.6, 1) over 0.42 s
 *   fits their frames to 0.7% of the way (an exponential ease creeps on for a third of a second longer). It settles
 *   centred at 81% of the frame's width.
 * - Phone clips pop: each is cropped to 3:4 at 0.735 of the frame's height, two side by side 0.072 of its width
 *   apart, the pair centred. Each grows from 76% about the frame's bottom middle, blurred, on cubic-bezier(0.1, 0.6,
 *   0, 1) over 0.26 s (to 0.2% of their frames); the first on the cut, the next 8 frames later or on its word.
 * - The cards are square-cornered, with a strong soft shadow all round: about 54 levels darker than the ground at
 *   the card's edge, gone 26 pixels out at 720p.
 *
 * Captions stay over it, as the owner's do. Each row is a clip: its material (a3), where in it to start, in seconds
 * (note), and when it comes in (at).
 */

const STYLES = ['grey'] as const

/** The owner's ground, measured: (237, 239, 243). */
export const FOOTAGE_GREY = '#EDEFF3'
/** The grey alone after the cut, before a wide card rises: 8 frames at 30. */
const BLANK_SEC = 8 / 30
/** The rise: fast, then settling dead, this long, from just below the frame. */
const RISE_SEC = 0.42
const RISE_EASE = { bezier: [0.2, 1, 0.6, 1] as [number, number, number, number] }
/** Where a rising card's top starts, as a share of the frame's height: just below it, so its blur peeks in. */
const RISE_FROM = 0.95
/** On a Short, how far below its place it starts, as a share of the frame's width: as the article page's. */
const SHORT_RISE = 0.45
/** The pop: from this share of its size, about the frame's bottom middle, on this curve, this long. */
const POP_FROM = 0.76
const POP_SEC = 0.26
const POP_EASE = { bezier: [0.1, 0.6, 0, 1] as [number, number, number, number] }
/** The next card, unless it is named: 8 frames at 30 after the one before. */
const NEXT_SEC = 8 / 30
/** Both streak as a camera with a 50th of a second's shutter would draw them, as their article page's slide. */
const SHUTTER = 1 / 50
/** A wide clip's card: this share of the frame's width, at most this share of its height. */
const WIDE_W = 0.81
const WIDE_H = 0.845
/** A phone clip's card: 3:4, this share of the frame's height; cards this share of its width apart. */
const TALL_H = 0.735
const TALL_ASPECT = 3 / 4
const GAP = 0.072
/** The shadow, its blur a share of the frame's shorter side; the corners are square. */
const SHADOW_BLUR = 0.033
const SHADOW = 'rgba(0, 0, 0, 0.5)'
const ASSET = /^a\d+$/

/** A clip as a call names it: its material, where in it to start, and when it comes in. */
export interface FootageClip {
  id: string
  inSec: number
  at: string
}

export function footageClips(call: Pick<MotionCall, 'items'>): FootageClip[] {
  return call.items
    .filter((r) => ASSET.test(r.value.trim()))
    .slice(0, 2)
    .map((r) => ({ id: r.value.trim(), inSec: Math.max(0, Number.parseFloat(r.note) || 0), at: r.at.trim() }))
}

/** Where each card sits, by the clips' shapes (width over height): centres and sizes in the frame's pixels. */
export function footageLayout(frame: Pick<Frame, 'width' | 'height'>, aspects: number[]): { x: number; y: number; w: number; h: number }[] {
  const W = frame.width
  const H = frame.height
  const wide = W >= H
  const tall = aspects.every((a) => a < 1)
  if (aspects.length === 1) {
    const a = aspects[0]
    if (a >= 1) {
      let w = W * (wide ? WIDE_W : 0.9)
      let h = w / a
      const most = H * (wide ? WIDE_H : 0.5)
      if (h > most) {
        h = most
        w = h * a
      }
      return [{ x: W / 2, y: wide ? H / 2 : H * 0.42, w, h }]
    }
    const h = wide ? H * TALL_H : Math.min(H * 0.55, (W * 0.78) / TALL_ASPECT)
    return [{ x: W / 2, y: wide ? H / 2 : H * 0.42, w: h * TALL_ASPECT, h }]
  }
  // Two: side by side in a wide frame, one over the other in a tall one, each the same size.
  const shape = tall ? TALL_ASPECT : 16 / 9
  if (wide) {
    let h = tall ? H * TALL_H : 0
    let w = tall ? h * shape : (W * 0.9 - W * GAP) / 2
    if (!tall) h = w / shape
    const left = W / 2 - w - (W * GAP) / 2
    return [
      { x: left + w / 2, y: H / 2, w, h },
      { x: W / 2 + (W * GAP) / 2 + w / 2, y: H / 2, w, h }
    ]
  }
  const gap = H * 0.03
  let h = H * (tall ? 0.36 : 0.26)
  let w = h * shape
  if (w > W * 0.9) {
    w = W * 0.9
    h = w / shape
  }
  const mid = H * 0.43
  return [
    { x: W / 2, y: mid - gap / 2 - h / 2, w, h },
    { x: W / 2, y: mid + gap / 2 + h / 2, w, h }
  ]
}

function build(ctx: BuildContext): Layer[] {
  const { frame, span, item } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const S = Math.min(W, H)
  const clips = footageClips(item)
    .map((c) => {
      const v = ctx.video?.(c.id) ?? null
      const p = v ? null : ctx.picture(c.id)
      const size = v ?? p
      return size && size.width > 0 && size.height > 0 ? { ...c, video: v, aspect: size.width / size.height } : null
    })
    .filter((c): c is NonNullable<typeof c> => c !== null)
  const ground: Layer = { kind: 'shape', start, end, shape: { type: 'rect', w: W, h: H }, fill: FOOTAGE_GREY, transform: { x: W / 2, y: H / 2 } }
  if (clips.length === 0) return [ground]
  const boxes = footageLayout(frame, clips.map((c) => c.aspect))
  const r = 0
  // One wide clip rises from below after the grey alone; anything else pops, one after another.
  const rises = clips.length === 1 && clips[0].aspect >= 1
  let at = 0
  const cards = clips.map((c, k): Layer => {
    const b = boxes[k]
    const said = c.at ? ctx.time(c.at) : null
    at = k === 0 ? 0 : Math.max(at + 0.05, said !== null ? said - start : at + NEXT_SEC)
    const on = start + Math.min(at, Math.max(0, end - start - 0.1))
    const picture: Layer = c.video
      ? { kind: 'video', id: `${item.id}-clip${k}`, start: on, end, src: c.video.path, in: c.inSec, w: b.w, h: b.h, fit: 'cover', transform: { x: b.x, y: b.y } }
      : { kind: 'image', start: on, end, asset: c.id, w: b.w, h: b.h, fit: 'cover', transform: { x: b.x, y: b.y } }
    const card: Layer[] = [
      {
        kind: 'shape',
        start: on,
        end,
        shape: { type: 'rect', w: b.w, h: b.h, radius: r },
        fill: '#000000',
        effects: { shadow: { color: SHADOW, blur: S * SHADOW_BLUR, y: 0 } },
        transform: { x: b.x, y: b.y }
      },
      { kind: 'group', start: on, end, mask: { shape: { type: 'rect', w: b.w, h: b.h, radius: r, x: b.x, y: b.y } }, children: [picture] }
    ]
    if (rises) {
      // From just below the frame, as theirs; on a Short, whose card sits high in a tall frame, from as far below its
      // place as the article page comes up there, so it never crosses more of the narrow width in a frame.
      const rise = W >= H ? H * RISE_FROM - (b.y - b.h / 2) : S * SHORT_RISE
      return {
        kind: 'group',
        start: on,
        end,
        transform: {
          y: keys([0, rise, 'hold'], [BLANK_SEC, rise, RISE_EASE], [BLANK_SEC + RISE_SEC, 0]),
          opacity: keys([0, 0, 'hold'], [BLANK_SEC, 1])
        },
        motionBlur: { shutter: SHUTTER, samples: 10 },
        children: card
      }
    }
    // Grown about the frame's bottom middle, as theirs come up from below and toward the middle as they grow.
    return {
      kind: 'group',
      start: on,
      end,
      transform: { x: W / 2, y: H, anchorX: W / 2, anchorY: H, scale: keys([0, POP_FROM, POP_EASE], [POP_SEC, 1]) },
      motionBlur: { shutter: SHUTTER, samples: 10 },
      children: card
    }
  })
  return [ground, ...cards]
}

register({
  kind: 'footage',
  title: 'Footage on a card',
  about:
    "Footage from elsewhere on the owner's grey: a screen recording, a phone clip or someone else's video playing on a rounded card over a cool grey ground, while the speaker talks over it. One wide clip rises from below after a beat of grey; phone clips pop in, cropped to 3:4, two side by side. Each row is a clip: value its material (a3), note where in it to start in seconds, at when it comes in. Gone on the cut.",
  styles: STYLES,
  places: [],
  length: 4,
  lead: 0,
  underCaptions: true,
  fields: [{ slot: 'items', label: 'Clips' }],
  example: {
    call: { from: 'w12', to: 'w30', items: [{ label: '', value: 'a3', note: '0', mark: '', at: '' }] },
    says: 'the screen recording a3 rises on a card over grey'
  },
  check: (call) => {
    const clips = footageClips(call)
    if (clips.length === 0) return 'Name the footage to show, by its material id, like a3.'
    return null
  },
  footage: (call) => footageClips(call).map((c) => c.id),
  build,
  name: (call) => {
    const n = footageClips(call).length
    return n > 1 ? `${n} clips on cards` : 'a clip on a card'
  }
})
