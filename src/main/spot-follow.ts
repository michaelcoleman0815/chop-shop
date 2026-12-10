import { applyOps, currentCut, resolveCut, type Cut, type EditDoc, type Op } from '../shared/edit'
import { assetSizes, effectsOf, FX_INFO, spotWindow } from '../shared/fx'
import { designSize, spanFor, timelineFor } from '../shared/motion'
import type { Followed } from './clip-follow'
import { FOLLOW_RATE, followOf, followWindow, type Track } from './plan-follow'
import type { PlanEditResult } from './planner'
import { trackObject } from './track'

/**
 * Spot blurs that follow what they hide (fx/effects spotPlan): each spot with a box over the recording's own
 * picture or a cutaway filling the frame, and no path yet, has what the box covers at its word followed through that
 * footage by the Mac's Vision helper, from that word to the spot's end, and its path put on it with one fx-update op.
 * A plate on a passing car or a phone held up is then hidden wherever it goes. A spot held to the frame (on frame)
 * and one on the faces (which follow the faces' own readings) are left as they are, as is everything where the helper
 * cannot run; those hold still on the footage.
 */
export async function followSpots(
  cut: Cut,
  doc: Pick<EditDoc, 'words' | 'sources' | 'assets'>,
  track: Track = trackObject
): Promise<Followed> {
  const asks = effectsOf(cut).filter(
    (x) => x.kind === 'spot' && x.box?.length === 4 && !x.follow && x.on !== 'frame' && x.on !== 'subject'
  )
  if (asks.length === 0) return { ops: [], said: '' }
  const resolved = resolveCut(cut, doc.words, doc.sources)
  const tl = timelineFor(cut, resolved, doc.words)
  const design = designSize(cut.aspect, doc.sources[0])
  const ops: Op[] = []
  let lost = 0
  let noVision = false
  const sizeOf = assetSizes(doc.assets)
  for (const item of asks) {
    if (noVision) break
    const span = spanFor(tl, item.from, item.to, FX_INFO.spot.length, FX_INFO.spot.lead)
    // What the box covers at its word, on the footage: the same place the blur is held to without a path.
    const shown = span ? spotWindow(cut, resolved, doc.sources, span.at, design, sizeOf) : null
    if (!span || !shown) continue
    // On the recording's own picture, followed over every stretch of it the spot is over; on a cutaway, from its
    // moment on for as long as the spot lasts.
    const own = doc.sources.find((s) => s.id === shown.key)
    const window = own ? followWindow(cut, resolved, span) : { source: shown.key, start: shown.srcSec, duration: Math.min(60, Math.max(0.5, span.end - span.at)) }
    if (!window || window.source !== shown.key) continue
    const [bx, by, bw, bh] = item.box
    const v = shown.window
    const box: [number, number, number, number] = [v.x + bx * v.w, v.y + by * v.h, bw * v.w, bh * v.h]
    try {
      const tracked = await track(shown.file, window.start, window.duration, FOLLOW_RATE, box)
      const follow = followOf(window.source, window.start, window.duration, tracked)
      if (follow) ops.push({ op: 'fx-update', id: item.id, follow } as Op)
      else lost++
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.warn('[fx] could not follow a spot:', message)
      if (/Vision|chopshop-vision/.test(message)) noVision = true
      else lost++
    }
  }
  const said = noVision
    ? 'Following what a blur hides needs Cutalong on a Mac, so the blur holds still where it was put.'
    : lost > 0
      ? `I could not follow what ${lost === 1 ? 'one blur hides' : `${lost} blurs hide`}, so ${lost === 1 ? 'it holds' : 'they hold'} still where ${lost === 1 ? 'it was' : 'they were'} put.`
      : ''
  return { ops, said }
}

/** A plan's spot blurs followed, as the planner's graphics and clips are once a plan is dry-run (main/planner). */
export async function followPlannedSpots(doc: EditDoc, result: PlanEditResult, track?: Track): Promise<PlanEditResult> {
  if (!result.ok) return result
  const asked = result.ops.some((op) => op.op === 'fx-add' && (op as { kind?: string }).kind === 'spot')
  if (!asked) return result
  const planned = applyOps(currentCut(doc), result.ops, doc).cut
  const { ops, said } = await followSpots(planned, doc, track)
  return {
    ...result,
    ops: [...result.ops, ...ops],
    steps: ops.length > 0 ? [...result.steps, { ops }] : result.steps,
    rejected: said ? [...result.rejected, said] : result.rejected
  }
}
