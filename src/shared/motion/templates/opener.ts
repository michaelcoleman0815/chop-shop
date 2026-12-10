import type { MotionCall } from '../schema'
import type { Layer, Span } from '../types'
import { fontInfo } from '../fonts'
import { lineWidth } from './measure'
import { register, type BuildContext } from './registry'

/**
 * A stacked opener's title: the words over the seam of a Short that opens with a picture on top and the speaker
 * below, as Varun Mayya and Jeff Su open theirs (measured per frame on four of each one's Shorts, 3 December 2026;
 * docs/research/tech-content.md). The stacking is the beat's (edit/ops opener: a split, the picture over the
 * speaker, captions off); this is the title that goes with it.
 *
 * - block (Varun Mayya): one or two lines of very wide, very heavy capitals, each line set to the same 78% of the
 *   frame's width, so a short line comes out big and a long one small ("ONE-CLICK" 0.048 of the height, "BUILD YOUR
 *   OWN APP" 0.023 under it), centred, the last line's foot just above the seam. The key words in orange. The first
 *   line's letters come on in a scattered order from the 2nd frame and are all on by the 20th at 30; the second
 *   line's as the first finishes, in 0.3 s (theirs start 0.5 to 0.8 s in).
 * - plain (Jeff Su): bold geometric capitals at their own width, 0.026 of the height, lines 0.044 apart, centred,
 *   the last line's foot at 0.466 of the height; the key words yellow (255, 195, 4). Every line's letters come on in
 *   a scattered order together, from the 9th frame, all on by the 20th.
 * - A dark fade behind the words, down the bottom of the picture to the seam, so they read on any picture.
 *
 * Key words are set off with asterisks: "4 *CLAUDE CODE*". Gone on the cut, as theirs are.
 */

const STYLES = ['block', 'plain'] as const

/** Where the picture meets the speaker, as a share of the frame's height. */
const SEAM = 0.5
const BLOCK = {
  family: 'Archivo Expanded Black',
  width: 0.78,
  /** The biggest a short line may get, as a cap height over the frame's height. */
  maxCap: 0.05,
  gap: 0.009,
  /** The last line's baseline, as a share of the frame's height. */
  foot: 0.487,
  key: '#F58A4B',
  /** First line from the 2nd frame at 30 to the 20th; the second as the first finishes, in 0.3 s (theirs 0.5 to 0.8 s in). */
  firstAt: 2 / 30,
  firstFor: 18 / 30,
  secondFor: 9 / 30
}
const PLAIN = { family: 'Montserrat Bold', cap: 0.026, pitch: 0.044, foot: 0.466, key: '#FFC304', at: 9 / 30, for: 11 / 30 }
const ASTERISKS = /\*([^*]+)\*/g

/** A line's words with its key words marked: "4 *CLAUDE CODE*" is "4 " plain, then "CLAUDE CODE" in the key colour. */
export function openerSpans(line: string, key: string): { text: string; spans: Span[] } {
  const spans: Span[] = []
  let text = ''
  let last = 0
  for (const m of line.matchAll(ASTERISKS)) {
    if (m.index! > last) spans.push({ text: line.slice(last, m.index) })
    spans.push({ text: m[1], color: key })
    last = m.index! + m[0].length
  }
  if (last < line.length) spans.push({ text: line.slice(last) })
  for (const s of spans) text += s.text
  return { text: text.toUpperCase(), spans: spans.map((s) => ({ ...s, text: s.text.toUpperCase() })) }
}

export function openerLines(call: Pick<MotionCall, 'text'>): string[] {
  return call.text
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 2)
}

/** Letters on in a scattered order over `over` seconds from `at`: as theirs, a few a frame, each on at once. */
const scattered = (at: number, over: number, chars: number) => ({
  by: 'char' as const,
  order: 'random' as const,
  delay: at,
  stagger: chars > 1 ? over / (chars - 1) : 0,
  duration: 0,
  ease: 'hold' as const,
  from: { opacity: 0 }
})

function build(ctx: BuildContext): Layer[] {
  const { frame, span, item } = ctx
  const { start, end } = span
  const W = frame.width
  const H = frame.height
  const lines = openerLines(item)
  const style = item.style === 'plain' ? 'plain' : 'block'
  const key = item.color.trim() || (style === 'plain' ? PLAIN.key : BLOCK.key)
  // A dark fade down the foot of the picture to the seam, behind the words.
  const fade: Layer = {
    kind: 'shape',
    start,
    end,
    shape: { type: 'rect', w: W, h: H * 0.24 },
    // As theirs: the words sit on near black, whatever the picture has there.
    fill: { gradient: 'linear', angle: 90, stops: [[0, 'rgba(0, 0, 0, 0)'], [0.45, 'rgba(0, 0, 0, 0.75)'], [1, 'rgba(0, 0, 0, 0.92)']] },
    transform: { x: W / 2, y: H * (SEAM - 0.12) }
  }
  const words: Layer[] = []
  if (style === 'block') {
    const info = fontInfo(BLOCK.family)
    // Each line as big as fills the width, short ones no bigger than the most.
    const sizes = lines.map((l) => {
      const per = lineWidth(openerSpans(l, key).text, BLOCK.family, 1000) / 1000
      return Math.min((W * BLOCK.width) / Math.max(per, 1e-6), (H * BLOCK.maxCap) / info.cap)
    })
    let base = H * BLOCK.foot
    const bases = lines.map(() => 0)
    for (let i = lines.length - 1; i >= 0; i--) {
      bases[i] = base
      base -= sizes[i] * info.cap + H * BLOCK.gap
    }
    lines.forEach((l, i) => {
      const { text, spans } = openerSpans(l, key)
      const at = i === 0 ? BLOCK.firstAt : BLOCK.firstAt + BLOCK.firstFor
      const over = i === 0 ? BLOCK.firstFor : BLOCK.secondFor
      words.push({
        kind: 'text',
        start,
        end,
        text,
        spans,
        font: { family: BLOCK.family, size: sizes[i] },
        fill: '#FFFFFF',
        align: 'center',
        valign: 'baseline',
        animators: [scattered(at, over, text.replace(/\s/g, '').length)],
        transform: { x: W / 2, y: bases[i] }
      })
    })
  } else {
    const size = (H * PLAIN.cap) / fontInfo(PLAIN.family).cap
    lines.forEach((l, i) => {
      const { text, spans } = openerSpans(l, key)
      words.push({
        kind: 'text',
        start,
        end,
        text,
        spans,
        font: { family: PLAIN.family, size },
        fill: '#FFFFFF',
        align: 'center',
        valign: 'baseline',
        animators: [scattered(PLAIN.at, PLAIN.for, text.replace(/\s/g, '').length)],
        transform: { x: W / 2, y: H * (PLAIN.foot - PLAIN.pitch * (lines.length - 1 - i)) }
      })
    })
  }
  return [fade, ...words]
}

register({
  kind: 'opener',
  title: 'Stacked opener title',
  about:
    "A Short's opening title over the seam, for a Short that opens stacked: the picture on top, the speaker below (the opener op makes the whole of it). text is one or two lines; key words between asterisks take the colour, like [\"4 *CLAUDE CODE*\", \"SKILLS YOU NEED\"]. block (Varun Mayya) sets each line in very wide heavy capitals as wide as the others, key words orange; plain (Jeff Su) sets bold capitals at their own width, key words yellow. Letters come on in a scattered order. Gone on the cut.",
  styles: STYLES,
  places: [],
  length: 2.5,
  lead: 0,
  covers: 'card',
  fields: [
    { slot: 'text', index: 0, label: 'First line' },
    { slot: 'text', index: 1, label: 'Second line' }
  ],
  example: {
    call: { from: 'start', to: '2.5s', text: ['4 *CLAUDE CODE*', 'SKILLS YOU NEED'] },
    says: 'the title over the seam of a stacked opening'
  },
  check: (call) => {
    if (openerLines(call).length === 0) return 'An opener needs its words, like /opener 4 *CLAUDE CODE* | SKILLS YOU NEED'
    if (call.style && !(STYLES as readonly string[]).includes(call.style)) return `An opener is block or plain; ${call.style} is not one of them.`
    return null
  },
  build,
  name: (call) => `an opener saying “${openerLines(call).join(' ').replace(/\*/g, '')}”`
})
