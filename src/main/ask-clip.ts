import { applyOps, currentCut, currentVersion, resolveCut, type EditDoc, type Op, type Word } from '../shared/edit'
import { snapWords, type Envelope } from '../shared/audio/snap'
import type { TimedWord } from '../shared/clipping/sentences'
import type { PlannedCommand } from '../shared/plan/commands'
import { profileFor } from '../shared/plan/intake'
import { planPreset } from '../shared/plan/styles'
import { versionOf } from '../shared/plan/version'
import { CAPTION_STYLE_PRESETS, findPreset } from '../shared/presets'
import { needsTopics, planLength, readLengthCommand } from '../shared/raw'
import type { PlanEditResult, PlanInput } from './planner'

/**
 * A finished clip changed the way somebody asked, with no window open: Claude plans it as it plans any ask in the
 * chat, and the plan is made into a version of the clip's edit here. For a church's own page (main/sermons), where the
 * people who look the clips over say what they want different about one.
 */

/** How much of what was said either side of a clip is kept with it, to start it sooner or let it run on. */
export const AROUND_SEC = 45

/** What was said just before a moment and just after it: the recording's words that aren't the clip's own. */
export function wordsAround(all: TimedWord[], startSec: number, endSec: number): TimedWord[] {
  return all
    .filter((w) => w.text.trim() && ((w.endSec <= startSec + 0.05 && w.endSec > startSec - AROUND_SEC) || (w.startSec >= endSec - 0.05 && w.startSec < endSec + AROUND_SEC)))
    .map(({ text, startSec: a, endSec: b }) => ({ text, startSec: a, endSec: b }))
}

/** The clip's edit with those words in it as well, moved onto their sound; the cut plays none of them until one is asked for. */
export function withAround(doc: EditDoc, near: TimedWord[], env: (Envelope & { fromSec: number }) | null): EditDoc {
  const source = doc.sources[0]
  const own = doc.words.filter((w) => w.source === source.id)
  if (!own.length || !near.length) return doc
  const first = Math.min(...own.map((w) => w.startSec))
  const last = Math.max(...own.map((w) => w.endSec))
  const had = new Set(doc.words.map((w) => w.id))
  const named = near.map((w, k): Word => ({ id: `${w.startSec < first ? 'before' : 'after'}${k + 1}`, source: source.id, text: w.text.trim(), startSec: w.startSec, endSec: w.endSec }))
  const from = env?.fromSec ?? 0
  const heard = env
    ? snapWords(named.map((w) => ({ ...w, startSec: Math.max(0, w.startSec - from), endSec: Math.max(0, w.endSec - from) })), env)
        .map((w) => ({ ...w, startSec: w.startSec + from, endSec: w.endSec + from }))
    : named
  const outside = heard.filter((w) => !had.has(w.id) && (w.endSec <= first + 0.02 || w.startSec >= last - 0.02))
  return outside.length ? { ...doc, words: [...doc.words, ...outside].sort((a, b) => (a.source === b.source ? a.startSec - b.startSec : 0)) } : doc
}

/** The commands a clip can be changed with from there. The others cut it again from the start, which nobody asked for. */
const STYLES = CAPTION_STYLE_PRESETS

/** Said with every ask, so a change is that change and nothing else. */
const about = (doc: EditDoc): string => {
  const around = doc.words.some((w) => /^(before|after)\d+$/.test(w.id))
  return [
    '(This is one finished clip from a longer recording, looked over on a page by the people it was made for. Change only what is asked for and leave everything else as it is.',
    around ? 'The words whose ids start with “before” and “after” were said either side of it and are not in the clip: bring them in only when it should start sooner, run on or take something in.' : '',
    'There is nobody to choose a file or answer a button, and no footage, pictures or music beyond what the edit has: where that is what is asked for, change nothing and say so.',
    'Reply in one short sentence, two at most, about what is different now, in the words somebody who never edits would use: no ids, no version numbers, no settings.)'
  ].filter(Boolean).join(' ')
}

/** Where an edit names a file, and what one looks like wherever it is named. */
const NAMES_FILE = /^(path|file|lut|src|url|href|audio|video)$/i
const LOCAL_FILE = /^\s*(\/|~|\\\\|[A-Za-z]:[\\/]|file:)/

/** Every file named anywhere in a piece of an edit. */
function filesIn(part: unknown, key = '', found = new Set<string>()): Set<string> {
  if (typeof part === 'string') {
    if (part && (NAMES_FILE.test(key) || LOCAL_FILE.test(part))) found.add(part)
  } else if (Array.isArray(part)) for (const p of part) filesIn(p, key, found)
  else if (part && typeof part === 'object') for (const [k, p] of Object.entries(part)) filesIn(p, k, found)
  return found
}

export interface AskedClip {
  /** The edit with the change made, or null when there is nothing to make again: a question, or something it can't do. */
  doc: EditDoc | null
  said: string
}

const CANT = 'I couldn’t make that change to this clip. Try saying it another way.'

export async function askClip(
  given: { doc: EditDoc; ask: string; chat: PlanInput['chat'] },
  plan: (input: PlanInput) => Promise<PlanEditResult>
): Promise<AskedClip> {
  const { doc } = given
  const r = await plan({
    doc, request: `${given.ask}\n${about(doc)}`, notes: [], chat: given.chat,
    commands: STYLES.map((p) => ({ command: p.command, summary: p.summary }))
  })
  if (!r.ok) throw new Error(r.message)

  // Every step on the edit as the last one left it, made into the one version.
  let cut = currentCut(doc)
  const ops: Op[] = []
  let undone = r.rejected.length
  const context = { words: doc.words, sources: doc.sources, assets: doc.assets }
  // Whoever asks is on a web page, and what comes back goes there: a change never brings in a file from this computer
  // that the edit didn't already have, whatever was asked and whatever Claude made of it.
  const had = filesIn([doc.sources, doc.assets, currentCut(doc)])
  const take = (more: Op[]): void => {
    const own = more.filter((op) => [...filesIn(op)].every((f) => had.has(f)))
    const tried = applyOps(cut, own, context)
    undone += tried.rejected.length + more.length - own.length
    cut = tried.cut
    ops.push(...tried.applied)
  }
  for (const step of r.steps) {
    if ('ops' in step) take(step.ops as Op[])
    else {
      const more = opsOf({ ...doc, versions: [{ ...currentVersion(doc), cut }] }, step.command)
      if (more) take(more)
      else undone++
    }
  }
  const made = versionOf(doc, ops, { never: [], hideJumps: false, cutouts: { person: true, objects: false }, fallback: given.ask })
  // Asked something back, or told why not. A reply that says it's done when nothing changed is not passed on.
  if (!made || !resolveCut(currentCut(made.next), doc.words, doc.sources).pieces.length)
    return { doc: null, said: r.question?.text || (undone || ops.length ? CANT : r.reply || CANT) }
  return { doc: made.next, said: [r.reply || r.summary, r.question?.text, ...(undone ? r.rejected : [])].filter(Boolean).join(' ') }
}

function opsOf(doc: EditDoc, c: PlannedCommand): Op[] | null {
  if (c.op === 'run') {
    const preset = findPreset(c.command.replace(/^\//, ''), STYLES)
    return preset ? planPreset(doc, preset, doc.profile ?? '').ops : null
  }
  if (c.op === 'length') {
    const sec = (n: number): string => `${Math.round(n)} seconds`
    const ask = readLengthCommand(c.targetSec > 0 ? sec(c.targetSec) : c.maxSec > 0 ? (c.under || !c.minSec ? `under ${sec(c.maxSec)}` : `${Math.round(c.minSec)} to ${sec(c.maxSec)}`) : c.intro ? 'no intro' : '')
    return ask && !needsTopics(ask) ? planLength(doc, ask, { profile: profileFor(doc, doc.profile ?? '') }).ops : null
  }
  return null
}

/** The stretch of the recording a clip plays. */
export function stretchOf(doc: EditDoc): { startSec: number; endSec: number } {
  const { pieces } = resolveCut(currentCut(doc), doc.words, doc.sources)
  const own = pieces.filter((p) => p.source === doc.sources[0].id)
  return { startSec: Math.min(...own.map((p) => p.srcStart)), endSec: Math.max(...own.map((p) => p.srcEnd)) }
}
