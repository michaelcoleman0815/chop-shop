import { commit, type EditDoc, type Op, type Source } from '../edit'
import type { StreamLayout } from '../stream/layout'
import { joinViews, planPovs, type PovAsk } from './choose'

/** Another player's view of the session, lined up with the person's own (main/session-povs). */
export interface LinedView {
  path: string
  offsetSec: number
  sure?: boolean
  camera: Omit<Source, 'id'>
}

/** What each view sounds like on the person's own clock, and where its camera sits in its picture (main: pov:listen). */
export type Heard =
  | { ok: true; maps: NonNullable<EditDoc['audio']>; layouts?: Record<string, StreamLayout> }
  | { ok: false; message: string }

/**
 * The other players' views of one session, once the edit is made from the
 * person's own: each a camera of it at its line-up, heard on its clock
 * (main: pov:listen), and the edit made one timeline of the whole session
 * that stays on theirs and cuts to the others for their reactions, with
 * everyone at once where everyone reacts (shared/pov) — the ops of one version. A view
 * whose line-up is unsure is in, heard and ready, but not cut to until the
 * person checks it (main/session-povs says so). Null when there is no other view to join.
 */
export async function joinSession(
  doc: EditDoc,
  views: LinedView[],
  listen: (lined: EditDoc) => Promise<Heard | null>
): Promise<{ doc: EditDoc; ops: Op[]; said: string } | null> {
  const joined = joinViews(doc, views)
  const lines = joined.ops
  if (lines.length === 0) return null
  const lined = commit(joined.doc, lines, 'The other players’ views are lined up with yours.').doc
  const heard = await listen(lined).catch(() => null)
  const maps = heard && heard.ok ? heard.maps : {}
  // Where each player's camera sits, for a friends' edit to put it in a corner.
  const layouts = heard && heard.ok ? (heard.layouts ?? {}) : {}
  const next: EditDoc = {
    ...joined.doc,
    sources: joined.doc.sources.map((s) => (layouts[s.id] ? { ...s, layout: layouts[s.id] } : s)),
    audio: { ...(joined.doc.audio ?? {}), ...maps }
  }
  const sure = next.sources.filter((s) => views.some((p) => p.path === s.path && p.sure !== false)).map((s) => s.id)
  const ask: PovAsk = sure.length ? { mode: 'reactions', everyone: true, fill: true, only: sure } : { mode: 'mine', fill: true }
  const plan = planPovs({ ...lined, sources: next.sources, audio: next.audio }, ask)
  return 'ops' in plan
    ? { doc: next, ops: [...lines, ...plan.ops], said: plan.summary }
    : {
        doc: next,
        ops: lines,
        said: `The other players’ views are lined up with yours, but I couldn’t hear them${heard && !heard.ok ? `: ${heard.message}` : ''}, so it stays on yours.`
      }
}
