import {
  amend,
  applyOps,
  commit,
  currentCut,
  currentVersion,
  filledIn,
  fillMode,
  fillNotice,
  jumpOpsFor,
  resolveCut,
  sameValue,
  type EditDoc,
  type Op
} from '../edit'
import { covering, neverGuard, type NeverItem } from '../never'
import { describePlan } from '../presets'
import { fxNotice } from '../fx'

/**
 * Changes made into a version, the same way wherever they come from: the
 * window's chat and buttons (useCutalong's applyAsVersion) and Claude Code
 * through the `cutalong` command (main/cli-verbs). The brand's never list
 * holds for every change, the first cut out of one shot punches in on its jump
 * cuts as Settings say, and the version says what changed in the app's words.
 */

export interface VersionInput {
  /** What the brand never does (shared/never): what it rules out is left out. */
  never: NeverItem[]
  /** Settings' switch for hiding jump cuts with punch-ins (shared/edit/jumps). */
  hideJumps: boolean
  /** What this computer can cut out for the scene effects. */
  cutouts: { person: boolean; objects: boolean }
  /** Said when the changes describe nothing of their own. */
  fallback: string
  preset?: string
  /** A sentence for the first ops, said instead of describing them; timed when it already says how long the cut runs. */
  lead?: { text: string; ops: number; timed?: boolean }
  /** Names the summary, as the stretch picked on the strip does. */
  name?: (said: string, applied: Op[]) => string
  /** Folds the changes into the newest version instead of making one. */
  amend?: boolean
}

export interface Versioned {
  next: EditDoc
  summary: string
  n: number
  applied: Op[]
  /** What the never list left out. */
  left: NeverItem[]
  /** The first time a picture of another shape sits on a blurred copy of itself. */
  notice: string | null
}

/**
 * The doc with the changes made as a version, or null when nothing applied
 * or the cut is as it was; `left` is still worth saying then, so it comes
 * back through `onLeft`.
 */
export function versionOf(
  doc: EditDoc,
  proposed: Op[],
  input: VersionInput,
  onLeft?: (left: NeverItem[]) => void
): Versioned | null {
  const cut = currentCut(doc)
  const context = { words: doc.words, sources: doc.sources, assets: doc.assets }
  const jumps = covering(input.never, 'punch-in') ? [] : jumpOpsFor(cut, proposed, context, input.hideJumps)
  const guarded = neverGuard(cut, [...proposed, ...jumps], input.never, context)
  onLeft?.(guarded.left)
  const before = resolveCut(cut, doc.words, doc.sources)
  const trial = applyOps(cut, guarded.ops, context)
  if (trial.applied.length === 0) return null
  // Ops that leave the cut as it was make no version.
  if (sameValue(trial.cut, cut)) return null
  const after = resolveCut(trial.cut, doc.words, doc.sources)
  const led = input.lead && input.lead.text ? input.lead : null
  const rest = describePlan(led ? trial.applied.slice(led.ops) : trial.applied, led?.timed ? after : before, after, trial.cut)
  const notice = fillNotice(filledIn(doc), filledIn(doc, trial.cut), fillMode(trial.cut))
  // An effect that wants a cut-out this computer cannot make says what it does instead (shared/fx).
  const effects = fxNotice(cut, trial.cut, input.cutouts)
  const said = [led?.text, rest].filter(Boolean).join(' ') || input.fallback
  const named = input.name ? input.name(said, trial.applied) : said
  const summary = [named, notice, effects].filter(Boolean).join(' ')
  const opts = input.preset ? { preset: input.preset } : {}
  const next = input.amend ? amend(doc, trial.applied, summary, opts).doc : commit(doc, trial.applied, summary, opts).doc
  if (next === doc) return null
  return { next, summary, n: currentVersion(next).n, applied: trial.applied, left: guarded.left, notice }
}
