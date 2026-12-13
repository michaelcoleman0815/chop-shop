import { keys } from '../anim'
import type { MotionCall, MotionRow } from '../schema'
import type { Ease, Key, Layer } from '../types'
import { FOOTAGE_GREY } from './footage'
import { register, type BuildContext } from './registry'

/**
 * A character, as Finzar draws them (his Animations PACK, which the owner bought, and "How to Animate Cool Characters
 * in Premiere Pro", read per frame at 59.94 fps on 12 December 2026): a stock body cut out with no head, the channel's
 * own profile picture as a round head on its neck, standing on a plain ground while the speaker acts out what someone
 * said to them. The owner's grey is the ground here, as their cards' is.
 *
 * - The first comes up from under the frame after a beat of the ground alone (8 frames at 30, as the owner's cards;
 *   Finzar's rises 0.29 s into his shot). Up in 0.26 s, fast and then slowing: cubic-bezier(0.25, 0, 0.2, 1) fits the
 *   middle of his disc to 9 px a frame. It goes 0.047 of the frame's height past its rest (51 px at 1080: the owner's
 *   own cut-out of Steve Jobs goes 0.045), then back down onto it in 0.2 s on cubic-bezier(0.24, 0, 0.29, 1), to
 *   0.3 px a frame.
 * - The next takes over by the side, as his do: the one up goes off the left, faster and faster, and the next comes in
 *   from the right on the rise's own curve, past its rest by as much and back.
 * - Inside a hold it punches in, as his does on a line: 1.30 of its size in 7 frames at 60, then back to 1.24 in 5
 *   more, about its head, streaked (his disc went from 428 to 556 to 532 px across). His was on a narrow pose, a
 *   hand on the chest: a wide one, arms out in a shrug, loses its hands off the sides, so punch in on narrow ones.
 * - Leaving, it goes down faster and faster: cubic-bezier(0.94, 0, 0.86, 0.94) over 0.31 s for 1.03 of the frame's
 *   height fits his to a pixel a frame. The last starts down 0.28 s before the cut, which takes it on its way out.
 * - The head is the profile picture cut to a disc 0.435 of the frame's height across, its middle 0.365 down and across
 *   the middle; the body is scaled to it and runs off the foot of the frame. Both carry the pack's drop shadow (black
 *   at 69%, 20 px down and to the right, softness 25) and streak as his Transform does (a 360-degree shutter).
 *
 * Each row is a character: value its body, a cut-out picture with no head (a3); label the face to put on it, the
 * channel's profile picture (a4; the row before's when empty); note where the head sits on the body, as three shares
 * of the body's picture: the head's middle across and down, and its width over the picture's height ("0.49 0.32
 * 0.33"); at when it comes in. A row with the same body as the one before is not a new character: the one up
 * punches in at its time.
 */

const STYLES = ['grey'] as const

export const CHARACTER = {
  /** The ground alone after the cut, before the first comes up: 8 frames at 30. */
  blank: 8 / 30,
  /** Up from under the frame to past its rest. */
  rise: 0.26,
  riseEase: { bezier: [0.25, 0, 0.2, 1] } as Ease,
  /** How far past its rest, as a share of the frame's height. */
  over: 0.047,
  /** Back onto its rest. */
  settle: 0.203,
  settleEase: { bezier: [0.239, 0, 0.294, 1] } as Ease,
  /** Out, faster and faster, this far (a share of the frame's height) in this long. */
  out: 0.307,
  outEase: { bezier: [0.937, 0, 0.862, 0.943] } as Ease,
  outFar: 1110 / 1080,
  /** The last starts down this long before the cut. */
  lastOut: 0.275,
  /** The next comes in this long before its word, and the one up starts off this long before that. */
  lead: 0.1,
  handover: 0.15,
  /** A punch-in: past its new size, then back onto it, about the head. */
  zoom: { to: 1.243, over: 1.3, in: 0.117, settle: 0.083, lead: 0.05 },
  /** The head: a disc this share of the frame's height across, its middle this far down. */
  head: 0.435,
  headY: 0.365,
  /** The pack's PNG Drop Shadow, in pixels at 1080. */
  shadow: { opacity: 0.69, distance: 20, angle: 135, softness: 25 },
  /** A 360-degree shutter at 60 frames a second. */
  shutter: 1 / 60
}

const ASSET = /^a\d+$/

/** A character as a row names it. */
export interface CharacterRow {
  body: string
  head: string
  /** The head on the body: its middle across and down as shares of the picture, and its width over the height. */
  place: { x: number; y: number; d: number }
  at: string
}

/** Where a head sits on a body when the row does not say: near the top, in the middle. */
const SOME_PLACE = { x: 0.5, y: 0.2, d: 0.3 }

function placeOf(note: string): { x: number; y: number; d: number } {
  const [x, y, d] = note.trim().split(/[\s,]+/).map(Number)
  if ([x, y, d].every((n) => Number.isFinite(n)) && d > 0 && x >= 0 && x <= 1 && y >= 0 && y <= 1) return { x, y, d }
  return SOME_PLACE
}

export function characterRows(call: Pick<MotionCall, 'items'>): CharacterRow[] {
  const rows: CharacterRow[] = []
  for (const r of call.items as MotionRow[]) {
    const body = r.value.trim()
    if (!ASSET.test(body)) continue
    const own = r.label.trim()
    const head = ASSET.test(own) ? own : (rows[rows.length - 1]?.head ?? '')
    rows.push({ body, head, place: placeOf(r.note), at: r.at.trim() })
  }
  return rows.slice(0, 6)
}

function build(ctx: BuildContext): Layer[] {
  const { frame, span, item } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const u = frame.u
  const ground: Layer = { kind: 'shape', start, end, shape: { type: 'rect', w: W, h: H }, fill: FOOTAGE_GREY, transform: { x: W / 2, y: H / 2 } }
  const sized = characterRows(item)
    .map((r) => {
      const p = ctx.picture(r.body)
      return p && p.width > 0 && p.height > 0 ? { ...r, pw: p.width, ph: p.height } : null
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
  // The same body again is the one up punching in, not a new one.
  const rows: ((typeof sized)[number] & { zooms: string[] })[] = []
  for (const r of sized) {
    const last = rows[rows.length - 1]
    if (last && last.body === r.body && last.head === r.head) last.zooms.push(r.at)
    else rows.push({ ...r, zooms: [] })
  }
  if (rows.length === 0) return [ground]
  const tall = H > W
  // The head: as theirs on a wide frame; on a tall one, as wide a share of the width, a little lower.
  const d = tall ? W * 0.5 : H * CHARACTER.head
  const restX = W / 2
  const restY = H * (tall ? 0.42 : CHARACTER.headY)
  const over = H * CHARACTER.over
  const s = CHARACTER.shadow
  const rad = (s.angle * Math.PI) / 180
  const shadow = {
    color: `rgba(0, 0, 0, ${s.opacity})`,
    blur: s.softness * u,
    x: Math.sin(rad) * s.distance * u,
    y: -Math.cos(rad) * s.distance * u
  }
  const length = end - start
  // When each comes in, in seconds from the start: the first after the ground alone, the rest on their words.
  const ins: number[] = []
  rows.forEach((r, k) => {
    const said = r.at ? ctx.time(r.at) : null
    const even = (length * k) / rows.length
    const want = k === 0 ? Math.max(CHARACTER.blank, said !== null ? said - start - CHARACTER.lead : 0) : said !== null ? said - start - CHARACTER.lead : even
    const least = k === 0 ? 0 : ins[k - 1] + CHARACTER.rise + CHARACTER.settle
    ins.push(Math.min(Math.max(want, least), Math.max(least, length - 0.3)))
  })
  const cutAtEnd = ctx.cutAt?.(end) ?? (ctx.tl?.cuts ?? []).some((c) => Math.abs(c - end) < 0.05)
  return [
    ground,
    ...rows.map((r, k): Layer => {
      const scale = d / (r.place.d * r.ph)
      const w = r.pw * scale
      const h = r.ph * scale
      // The picture's middle, from the head's.
      const bx = w / 2 - r.place.x * w
      const by = h / 2 - r.place.y * h
      const on = start + ins[k]
      const next = k + 1 < rows.length ? start + ins[k + 1] : null
      // Up from just under the frame (its head's top past the foot), or in from just past the right edge.
      const first = k === 0
      const under = H - (restY - d / 2) + 2 * s.distance * u
      const pastRight = W - (restX - bx - w / 2) + 2 * s.distance * u
      const arrive = (rest: number, from: number, sign: number): Key<number>[] => [
        { t: 0, v: from, ease: CHARACTER.riseEase },
        { t: CHARACTER.rise, v: rest - sign * over, ease: CHARACTER.settleEase },
        { t: CHARACTER.rise + CHARACTER.settle, v: rest }
      ]
      const xs: Key<number>[] = first ? [{ t: 0, v: restX }] : arrive(restX, restX + pastRight, 1)
      const ys: Key<number>[] = first ? arrive(restY, restY + under, 1) : [{ t: 0, v: restY }]
      // Punches in, each about the head, on its word.
      const z = CHARACTER.zoom
      const scales: Key<number>[] = []
      let size = 1
      let free = CHARACTER.rise + CHARACTER.settle
      const until = (next !== null ? next - CHARACTER.handover : end - CHARACTER.lastOut) - on
      for (const ref of r.zooms.slice(0, 2)) {
        const said = ctx.time(ref)
        if (said === null) continue
        const t = Math.max(said - on - z.lead, free)
        if (t + z.in + z.settle > until) continue
        scales.push(
          { t, v: size, ease: 'out-cubic' },
          { t: t + z.in, v: size * z.over, ease: 'in-out-quad' },
          { t: t + z.in + z.settle, v: size * z.to }
        )
        size *= z.to
        free = t + z.in + z.settle
      }
      let off = end
      if (next !== null) {
        // Off the left, as the next comes in.
        const go = Math.max(next - CHARACTER.handover, on + CHARACTER.rise + CHARACTER.settle) - on
        const far = restX + (bx + w / 2) * size + 2 * s.distance * u
        xs.push({ t: go, v: restX, ease: CHARACTER.outEase }, { t: go + CHARACTER.out, v: restX - far })
        off = Math.min(end, on + go + CHARACTER.out)
      } else {
        // Down: on a cut, starting just before it so the cut takes it; otherwise all the way.
        const go = Math.max(length - ins[k] - (cutAtEnd ? CHARACTER.lastOut : CHARACTER.out), CHARACTER.rise + CHARACTER.settle)
        const below = H - (restY - (d * size) / 2) + 2 * s.distance * u
        if (go < end - on) ys.push({ t: go, v: restY, ease: CHARACTER.outEase }, { t: go + CHARACTER.out, v: restY + Math.max(H * CHARACTER.outFar, below) })
      }
      const parts: Layer[] = [{ kind: 'image', start: on, end: off, asset: r.body, w, h, fit: 'fill', transform: { x: bx, y: by }, effects: { shadow } }]
      if (r.head) parts.push({ kind: 'image', start: on, end: off, asset: r.head, w: d, h: d, tile: 'round', fit: 'cover', effects: { shadow } })
      return {
        kind: 'group',
        start: on,
        end: off,
        motionBlur: { shutter: CHARACTER.shutter, samples: 24 },
        transform: {
          x: xs.length > 1 ? { keys: xs } : restX,
          y: ys.length > 1 ? { keys: ys } : restY,
          ...(scales.length > 1 ? { scale: { keys: scales } } : {})
        },
        children: parts
      }
    })
  ]
}

register({
  kind: 'character',
  title: 'Character',
  about:
    "A character acting out what someone said, as Finzar's are: a stock body with no head, the channel's own profile picture as its round head, rising from under the frame onto the owner's grey with a little bounce, the next taking over from the side. Each row is a character: value its body (a cut-out picture with no head, a3), label the face (the profile picture, a4), note where the head sits on the body as three shares of its picture (the head's middle across and down, and its width over the picture's height: 0.49 0.32 0.33), at when it comes in. The same body again on a later row punches in on that row's word (a narrow pose only: arms out go off the sides). Gone on the cut.",
  styles: STYLES,
  places: [],
  length: 3,
  lead: 0,
  underCaptions: true,
  fields: [{ slot: 'items', label: 'Characters' }],
  example: {
    call: {
      from: 'w12',
      to: 'w30',
      items: [
        { label: 'a4', value: 'a3', note: '0.49 0.32 0.33', mark: '', at: 'w12' },
        { label: '', value: 'a5', note: '0.48 0.37 0.33', mark: '', at: 'w21' }
      ]
    },
    says: 'the speaker as two characters, one after the other, saying what their friends said'
  },
  check: (call) => {
    const rows = characterRows(call)
    if (rows.length === 0) return 'Name the body to show, a cut-out picture with no head, by its id, like a3.'
    if (!rows[0].head) return 'Name the face to put on it, the channel’s profile picture, by its id in the label, like a4.'
    return null
  },
  pictures: (call) => [...new Set(characterRows(call).flatMap((r) => (r.head ? [r.body, r.head] : [r.body])))],
  build,
  name: (call) => {
    const n = characterRows(call).length
    return n > 1 ? `${n} characters` : 'a character'
  }
})
