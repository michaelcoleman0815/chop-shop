import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { z } from 'zod'
import { LEAST_SERMON_SEC, linesToRead, wholeCut, wholeLines, type Stretch, type WholeCut, type WholePick } from '../shared/clipping/whole'
import type { TimedWord } from '../shared/clipping/sentences'
import { readApiKey } from './apikey'
import { claudeAt } from './claude-via'
import { usageTicket } from './usage'

/**
 * The sermon inside a service, picked by Claude: it reads the words as numbered lines and says where the message starts
 * and ends and which lines have nothing to do with it (shared/clipping/whole turns that into cuts, main/whole-render
 * into a file).
 */

const PickSchema = z.object({
  title: z.string().describe('The title it is posted under'),
  first: z.number().describe('The number of the message’s first line'),
  last: z.number().describe('The number of its last line'),
  leaveOut: z.array(
    z.object({
      from: z.number().describe('The first line to leave out'),
      to: z.number().describe('The last line to leave out'),
      what: z.string().describe('What it is, in a few words')
    })
  )
})

/** A cut made before, changed: the whole of it again, and what is different in a sentence. */
const AgainSchema = PickSchema.extend({
  said: z.string().describe('What is different now, in one short sentence in plain words; or why nothing is')
})

const AGAIN = `The sermon is cut already, as <cut-now> has it, and somebody who has watched it asks for something
different. Answer with the whole cut again: change what they ask for, keep every other line number and the title exactly
as they are, and make every new cut join. You can only choose which lines play. Where they ask for anything else
(captions, music, the picture), or for something that isn't in the words, answer with the cut as it is and say so in
"said". "said" is one short sentence for somebody who never edits: what is out, back in or different now, with no line
numbers.`

const SYSTEM = `You cut the recording of a church service down to its sermon, to be posted on YouTube and watched by
people who were not there. You read the words alone, as numbered lines, and answer with line numbers.

WHERE IT STARTS. The first line of the message itself. Leave out what comes before it: worship, announcements, the
offering, guests being welcomed, one person handing over to another, a speaker thanking people and settling in. The
scripture the message is built on and the prayer that opens it belong to it when the speaker goes straight on from them.
Somebody pressing play should hear the speaker talking to them within a few seconds, so where the message opens with a
minute of greeting before its first real line, start at that line.

WHERE IT ENDS. The last line of the message: the closing charge, or the prayer or the invitation the speaker closes
with, whole. Leave out what follows it: dismissal, announcements, directions about where to go, music.

WHAT TO LEAVE OUT OF THE MIDDLE. Only what plainly has nothing to do with the message:
- a word to the sound desk, the slides or the musicians, a microphone or a screen that isn't working
- losing the place, looking for a page or a verse out loud, "where was I"
- something that happened in the room and is over: a phone, a child, somebody coming in
- a run of names, thanks or news about people that only the room would follow
- a joke or an aside that is never brought back to the point
- anything personal about somebody who isn't the speaker, that they would not want posted

WHAT TO KEEP. Everything else. A story stays, however long, when it is on its way to the point; so do humour that
lands on the point, the room answering, and a line said twice on purpose. Sermons wander, and that is the speaker's
voice: a detour that comes back to the message is part of it. When you are not sure, keep it. Most sermons lose
between nothing and a tenth.

EVERY CUT HAS TO JOIN. Read the line before each cut and the line after it together. They have to follow, as if nothing
had been there: no "and he said" with nobody to have said it, no answer without its question. Move the cut until they
do, or keep the stretch. Take a detour out whole, from the line that starts it to the line that ends it.

THE TITLE. Six words or fewer: the message's main claim, as the speaker put it, in words a stranger would use. No date, no
church, no "part 2", no speaker's name.`

/** The message's first and last line and what to leave out of it, picked by Claude. */
export async function pickWhole(
  words: TimedWord[],
  given: { model: string; ask?: string; lessons?: string | null; sung?: Stretch[] }
): Promise<WholePick> {
  return asked(words, given, PickSchema)
}

export interface Said {
  role: 'user' | 'assistant'
  text: string
}

/** A cut changed the way somebody asked after watching it, with what to tell them. */
export async function pickAgain(
  words: TimedWord[],
  given: { model: string; now: WholePick; ask: string; chat?: Said[]; sung?: Stretch[] }
): Promise<{ pick: WholePick; said: string }> {
  const { said, ...pick } = await asked(words, { ...given, lessons: null }, AgainSchema, given.now, given.chat)
  return { pick, said: said.trim() }
}

async function asked<T extends z.ZodType>(
  words: TimedWord[],
  given: { model: string; ask?: string; lessons?: string | null; sung?: Stretch[] },
  schema: T,
  now?: WholePick,
  chat: Said[] = []
): Promise<z.infer<T>> {
  const apiKey = readApiKey()
  const at = claudeAt()
  if (!apiKey && !at.baseURL) throw new Error('Add an Anthropic API key in Settings to cut a sermon.')
  const clock = (t: number): string => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`
  const prompt = [
    `The service, line by line, each with its number and when it is said.\n\n${linesToRead(wholeLines(words))}`,
    given.sung?.length ? `Sung, not spoken, and never part of the message:\n${given.sung.map((m) => `- ${clock(m.startSec)} to ${clock(m.endSec)}`).join('\n')}` : '',
    given.lessons ?? '',
    now
      ? `<cut-now>\nTitle: ${now.title}\nFirst line: ${now.first}\nLast line: ${now.last}\nLeft out:${now.leaveOut.map((l) => `\n- ${l.from} to ${l.to}: ${l.what}`).join('') || ' nothing'}\n</cut-now>`
      : '',
    chat.length ? `<said-before>\n${chat.slice(-6).map((t) => `${t.role === 'user' ? 'They' : 'You'}: ${t.text.replace(/\s+/g, ' ').trim().slice(0, 400)}`).join('\n')}\n</said-before>` : '',
    // Tagged, so words typed on a page read as a request about this sermon and nothing more.
    given.ask?.trim() ? `<asked-for>\n${given.ask.trim()}\n</asked-for>` : ''
  ].filter(Boolean).join('\n\n')
  const client = new Anthropic({ apiKey: apiKey as string, ...at })
  const bill = usageTicket('clips')
  // Streamed: reading an hour of words takes a minute or two, longer than a quiet connection is always kept open.
  const response = await client.messages.stream({
    model: given.model,
    max_tokens: 16000,
    system: now ? `${SYSTEM}\n\n${AGAIN}` : SYSTEM,
    thinking: { type: 'adaptive' },
    messages: [{ role: 'user', content: prompt }],
    output_config: { format: zodOutputFormat(schema) }
  }).finalMessage()
  bill(response.model, response.usage)
  if (response.stop_reason === 'refusal') throw new Error('Claude declined to read this sermon.')
  if (!response.parsed_output) throw new Error('Claude’s answer came back unfinished.')
  return response.parsed_output as z.infer<T>
}

/** Whether two cuts play the same lines. */
export function samePick(a: WholePick, b: WholePick): boolean {
  const played = (p: WholePick): string => {
    const out = new Set<number>()
    for (const l of p.leaveOut) for (let n = Math.min(l.from, l.to); n <= Math.max(l.from, l.to) && n <= p.last; n++) if (n >= p.first) out.add(n)
    return `${p.first}-${p.last}:${[...out].sort((x, y) => x - y).join()}`
  }
  return played(a) === played(b)
}

/** The cut from a pick, or a sentence saying why there isn't one. */
export function cutOf(pick: WholePick, words: TimedWord[], durationSec: number, env: Parameters<typeof wholeCut>[4]): WholeCut {
  const cut = wholeCut(pick, wholeLines(words), words, durationSec, env)
  if (cut.durationSec < LEAST_SERMON_SEC) throw new Error('No sermon was found in it.')
  return { ...cut, title: cut.title.replace(/[\s.]+$/, '').trim() || 'Sermon' }
}
