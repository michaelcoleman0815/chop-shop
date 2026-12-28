import { z } from 'zod'

/**
 * What came back about clips made before: which were approved, which were turned down, and why, in the words of the
 * people who looked them over (main/sermons brings them in from a church's own page). The next recording of the
 * same kind is picked with them in mind, and an update to Cutalong is measured against them
 * (scripts/clip-lessons.mjs). They stay on this computer.
 */

export const VERDICTS = ['approved', 'changes', 'out'] as const
export type Verdict = (typeof VERDICTS)[number]

export const AnswerSchema = z.object({
  approved: z.number(),
  changes: z.number(),
  out: z.number(),
  why: z.array(z.object({ verdict: z.enum(VERDICTS), text: z.string() })),
  at: z.string()
})
export type Answer = z.infer<typeof AnswerSchema>

export const MadeClipSchema = z.object({
  v: z.literal(1),
  /** What it is called where it was looked over. */
  item: z.string(),
  /** The kind of recording (ClipProfile.id). */
  profile: z.string(),
  recording: z.string(),
  title: z.string(),
  durationSec: z.number(),
  /** Why it was picked, and what is said in it: only on the computer that made it. */
  pick: z
    .object({
      hook: z.string(),
      reason: z.string(),
      score: z.number(),
      startSec: z.number(),
      endSec: z.number(),
      words: z.string(),
      /** The Cutalong that picked it, to tell one update's picks from the next. */
      version: z.string()
    })
    .nullable(),
  madeAt: z.string(),
  answer: AnswerSchema.nullable(),
  /** What it was sent back for before anybody approved it, oldest first (main/sermons `change`). */
  asked: z.array(z.string()).optional()
})
export type MadeClip = z.infer<typeof MadeClipSchema>

/** What the answers add up to. One person against it is enough: that is what they were asked for. */
export function verdictOf(answer: Answer | null): Verdict | null {
  if (!answer) return null
  if (answer.out > 0) return 'out'
  if (answer.changes > 0) return 'changes'
  return answer.approved > 0 ? 'approved' : null
}

const MOST = { approved: 12, out: 12, changes: 6, asked: 10 }

/** On one line, with nothing in it that reads as a tag, and no longer than it needs to be. */
const plain = (text: string, most: number): string => {
  const line = text.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim()
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line
}

/** Whole sermons are kept with the clips, under a kind of their own: what makes a good clip says nothing about them. */
export const WHOLE = '-whole'

/** The answers as a picker is told them, newest first; null when there are none yet. */
export function lessonsFrom(clips: MadeClip[], profile: string): string | null {
  const whole = profile.endsWith(WHOLE)
  const own = clips.filter((c) => c.profile === profile)
  const heard = own.filter((c) => c.answer).sort((a, b) => (b.answer as Answer).at.localeCompare((a.answer as Answer).at))
  const asked = own
    .filter((c) => c.asked?.length)
    .sort((a, b) => b.madeAt.localeCompare(a.madeAt))
    .slice(0, MOST.asked)
    .map((c) => `- “${plain(c.title, 100)}”: ${(c.asked as string[]).slice(-4).map((a) => plain(a, 200)).join(' / ')}`)
  const said = (verdict: Verdict): string[] =>
    heard
      .filter((c) => verdictOf(c.answer) === verdict)
      .slice(0, MOST[verdict])
      .map((c) => {
        const why = (c.answer as Answer).why.filter((w) => w.verdict === verdict).map((w) => plain(w.text, 200))
        const opens = c.pick?.hook ? `, opening “${plain(c.pick.hook, 120)}”` : ''
        const long = whole ? `${Math.round(c.durationSec / 60)} minutes` : `${Math.round(c.durationSec)} s`
        // What was cut out of a sermon is what an answer to it is about.
        const cut = whole && c.pick?.reason ? `, ${plain(c.pick.reason, 300)}` : ''
        return `- “${plain(c.title, 100)}” (${long}${opens}${cut})${why.length ? `: ${why.join(' / ')}` : ''}`
      })
  const parts = [
    ['Approved:', said('approved')],
    ['Turned down, with why:', said('out')],
    [whole ? 'Sent back to be fixed:' : 'Sent back to be fixed, which may be about the edit rather than the moment:', said('changes')],
    [whole ? 'Changed when somebody first looked it over:' : 'Changed when somebody first looked them over. Where it was the moment they changed (where it starts, where it ends, what is in it), pick it right the first time:', asked]
  ] as const
  const lists = parts.filter(([, lines]) => lines.length).map(([head, lines]) => [head, ...lines].join('\n'))
  if (!lists.length) return null
  return [
    whole
      ? 'What the people these sermons are for said about ones cut before. Where they wanted something kept or taken out, do the same with anything like it here.'
      : 'What the people these clips are for said about ones picked before. Lean towards what they approved, leave out what they would turn down again for the same reason, and still judge each moment on its own.',
    ...lists
  ].join('\n')
}
