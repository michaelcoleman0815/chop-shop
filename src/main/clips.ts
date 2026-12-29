import { usageTicket } from './usage'
import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { z } from 'zod'
import { readApiKey } from './apikey'
import { claudeAt } from './claude-via'
import type { SuggestedClip, Transcript } from '../shared/types'
import { normaliseClips, transcriptLines } from './clip-shape'
import { selectLocally } from './local-llm'
import { localHost } from './local-server'

/** Ollama's default. Nothing else listens here. */
export const OLLAMA_HOST = 'http://127.0.0.1:11434'


const ClipsSchema = z.object({
  clips: z.array(
    z.object({
      startSec: z.number().describe('Start time in seconds, on a sentence boundary'),
      endSec: z.number().describe('End time in seconds, on a sentence boundary'),
      skips: z
        .array(z.object({ startSec: z.number(), endSec: z.number() }))
        .describe('Stretches inside the clip to leave out, whole sentences each; empty when it plays straight through'),
      title: z.string().describe('Five words or fewer, no punctuation at the end'),
      hook: z.string().describe('The opening line as spoken, quoted from the transcript'),
      reason: z.string().describe('One sentence on why this stands alone'),
      score: z.number().describe('0 to 100 confidence that this holds attention')
    })
  )
})

const SYSTEM = `You find the moments in a long recording that work as standalone
short vertical clips, judging from the transcript alone.

Work in this order.

FIRST, the gate. Discard anything that fails these rather than trying to fix it:
- Cold-open test. Reading only the words inside the clip, would a stranger who
  has never heard this recording know who is speaking about what, and why it
  matters? If not, discard it. Do not extend the window to rescue it.
- Closed loop. A question asked, a problem set up, or a story begun inside the
  clip must also be answered, solved or finished inside it. An open loop that
  resolves later is a failed clip, not a teaser.
- Thought boundaries, not sentence boundaries. A grammatically complete last
  sentence that leaves the idea unfinished is a failure. Check the final words
  for pivots: "so anyway", "which brings me to", "but the thing is", "now, the
  second thing".

Disqualify outright:
- Opening on a pronoun with no antecedent inside the clip: it, that, this, he,
  they, "that was when".
- Backreference: "like we talked about earlier", "as I said", "last week",
  "in verse 3 we saw".
- A premise that is off-screen: laughter or a punchline whose setup is missing,
  or pointing at something visual ("look at this", "the slide behind me").
- Throat-clearing openers: greetings, housekeeping, "before I get into it",
  "turn with me to chapter four".
- Sponsor reads, subscribe asks, announcements, event dates, sign-up
  instructions, room directions.
- Names, books or passages referenced as though already known.
- Agreement between speakers with no new information and no friction.
- An extreme line that ends immediately before the speaker qualifies or
  reverses it. Never select for shock by cutting away the qualifier.

SECOND, the hook. Score the first sentence on its own; it must carry weight
without what follows, ideally inside about twelve words. Strongest openings,
roughly in order: a claim that contradicts something the viewer assumes; an
admission that cost the speaker something; a specific question aimed at a real
pain, not a generic one; a hard number, date or superlative; the middle of an
action ("I was nineteen with forty dollars left"). Begin on the strongest line
even if that means starting mid-sentence, and leave out the run-up. A hook with
nothing after it is still a bad clip: at least one further beat of substance
must follow.

THIRD, the shape. Roughly two thirds setup, one third payoff, with the payoff
landing before the end rather than on the last word. The strongest line opens
and the second strongest closes; a clip that ends on its weakest sentence loses
the replay. One clip, one idea: split a window holding two thoughts and judge
each separately.

What is worth clipping, in rough order: a personal story with concrete stakes;
a candid admission of failure or struggle; a claim that contradicts consensus;
a specific number, date or figure; a reframe that makes a familiar idea land
differently; a direct challenge to the viewer; genuine disagreement between two
speakers. Prefer the concrete to the abstract, and a problem a stranger already
has to one that assumes membership of the room.

For a sermon or talk: testimony and disclosed struggle travel furthest, then a
hard truth, then a story with stakes told whole, then a familiar passage
reframed with one line of application. A story starts at its first concrete
detail and ends at its stated meaning, and both must be inside the clip. What
does not travel: announcements, giving appeals, series recaps, worship, doctrine
with no story, and anything addressed to the room ("those of you visiting").
Where a moment states a human problem in plain words rather than in-house
vocabulary, rank it higher.

For an interview or podcast: a guest's surprising admission, a concrete war
story with numbers, a contrarian claim, or real disagreement. Include the host's
question only when the answer is unintelligible without it, and prefer questions
punchy enough to be the hook themselves; if more than one sentence of question
is needed first, the moment is weaker. Skip banter, warm-up, plugs and inside
references.

Length: aim for 30 to 60 seconds. Go up to 90 only when a complete story
genuinely needs the room, and past 90 only as far as the request allows when it
says a clip may run longer. Go under 30 only for a single devastating line or a
sharp exchange that fully resolves. Never pad to reach a length, and never
truncate a resolved arc to hit one. Find the natural boundary of the thought
first, then check it against the range.

Spread the selection across the recording and across these kinds of moment
rather than returning variations of one idea from a single stretch. Score
honestly: a long recording rarely holds more than a handful of genuinely strong
moments, and a low score on a weak one is more useful than a flattering one.
Return fewer clips rather than padding the list. Never overlap clips. Order them
best first.`

/** Models the key can actually reach, newest first, as the API reports them. */
export async function listModels(): Promise<{ id: string; name: string }[]> {
  const apiKey = readApiKey()
  if (!apiKey) return []
  const client = new Anthropic({ apiKey })
  const models: { id: string; name: string }[] = []
  for await (const model of client.models.list()) {
    models.push({ id: model.id, name: model.display_name ?? model.id })
  }
  return models
}

const GENRE_NOTE: Record<string, string> = {
  sermon: `This is a sermon or church service. These are the church's own rules for its clips, and where they and
the guidance above differ, these win.

1. Standalone. It makes sense with zero context from the rest of the sermon. Every "he", "it" and "this" in it is
answered inside it: "he" for the enemy, said two minutes earlier, is a clip that fails, unless you can start on a
later line that needs no introduction.
2. Length. 30 to 60 seconds, which is 75 to 150 spoken words. Up to about 100 seconds only when a story earns it.
3. Hook. The first sentence grabs: a bold claim, a question, or something that makes a stranger curious. No warm-up:
not "one of the things", "I was telling somebody", "so", "and", "you know", and not the sentence that leads up to
the strong one. If the second sentence is the stronger, start there. Quoting the lie before it is answered is a
strong opening ("You'll always be broke. You're going to be just like your mama."), as long as the answer is in
the clip.
4. Payoff. It ends on the landing, the punchline or the declaration: the sentence people would say amen to. Never on
a tangent, a second thought, or the first line of the next point. If they go on after it lands, end where it landed.
5. Testimonies are fair game when they support the message: the speaker's own story, or somebody telling theirs.
6. Teaching only. Leave out announcements, giving appeals, prayer requests, the closing prayer and worship; inside
jokes; the name of anybody in the congregation or on the staff, first name or title and name ("Pastor Dan and
them"); a private story about somebody who is not the one telling it, even with no name in it; politics; and
anything that needs church context ("those of you visiting", "stand with me", "last week"). If one of these is a
sentence inside an otherwise strong moment, take it out with a skip where what is left follows on, or start after
it; otherwise leave the moment.
7. Only the genuinely strong ones. The number asked for is the most to return, never a target. Two strong clips are
a better answer than five.

Score by those rules: 70 or more only for a clip that passes every one of them, and under 70 for one that breaks any.
Nothing under 70 is made. In "reason", say what the hook is and what it lands on.

How a preached moment is cut. A story starts inside its first event, with at most a line of setup, and ends on the
line that lands it, with both inside the clip; cutting into the middle of an illustration is the most common way a
sermon clip fails. A preacher wanders: use skips to leave out a side story, a rewind ("let me back up"), a repeat, or
a word to the room, so what plays runs straight through. Each skip is whole sentences, at least three seconds, and
what plays either side of it must follow on. Never skip what the ending needs, and never use a skip to change what
was meant. The length counts only what plays. A point made and then applied is one moment, not two. Scripture read
aloud and then explained is one moment; scripture read without the explanation is not.

Of the moments that pass, the strongest first: a testimony or something the speaker admits cost them; a story with
something at stake; a question people really ask, answered; a hard truth stated plainly; a familiar passage reframed
so it lands differently; a direct challenge a stranger could act on. Prefer the human problem in ordinary words to
the church's vocabulary for it. Applause, an amen or laughter is a reaction to a moment, not the moment: do not end
on one or start after one.`,
  podcast: `This is a podcast or interview with more than one speaker. Apply the interview guidance,
and watch for answers that cannot stand without the question that prompted them. The most-watched podcast
clips open most often on the question itself, short and pointed ("Are you scared to leave the country?"),
with the answer's payoff landing inside about three seconds of it; next on the guest's claim or payoff said
first, then on a story's first concrete sentence. Start on the first word of that question or line, with no
run-up. A clip may end on the punchline or on the laugh that follows it: here laughter is part of the
moment.`,
  talk:
    'This is a talk, lecture or keynote by one speaker. Expect a structured argument: prefer a single point made whole over a fragment of the through-line, and treat section transitions as boundaries rather than content.',
  stream: `This is a livestream recording: hours of one person talking to a chat,
often over a game. What travels: a story told whole, a question from chat
answered well, a real reaction to something that happened on screen, and a
claim or admission with stakes. Read a reaction with its setup: the moment
before it is part of it. A reaction clip is short, as the streamers' own are
(11 to 28 seconds): start on the line that sets it up, end a beat after the
reaction or the line that explains it, and leave out the walk to it. What does not travel: thanking subscribers and
reading alerts, talk about the stream itself (settings, schedule, the
overlay), long stretches of play with little said, and anything that only
makes sense to someone watching live.`,
  comedy:
    'This is comedy or a performance. A bit starts at its first setup word and ends a beat after its punchline; never cut between a setup and its payoff, and never include a punchline whose setup is off-screen.'
}

/**
 * How long the clips should run, in seconds; and, past that, the longest one may run when its moment needs the
 * room (shared/clipping ClipProfile.longestSec), where it is longer.
 */
export interface ClipLength {
  minSec: number
  maxSec: number
  longestSec?: number
}

/** The same words go to whichever model is chosen, or the comparison is meaningless. */
function buildPrompt(
  transcript: Transcript,
  durationSec: number,
  maxClips: number,
  length?: ClipLength,
  lookFor?: string,
  genre?: string,
  music?: { startSec: number; endSec: number }[]
): string {
  return `Transcript of a ${Math.round(durationSec)} second video. Each line is prefixed with its start time in seconds.

${transcriptLines(transcript.words)}

${genre && GENRE_NOTE[genre] ? `${GENRE_NOTE[genre]}\n\n` : ''}${
          music && music.length > 0
            ? `These stretches are sung music, not speech, and are off limits: a clip touching one is blocked wherever it is posted, not merely weak. Do not select from them.\n${music
                .map(
                  (m) =>
                    `- ${Math.floor(m.startSec / 60)}:${String(Math.round(m.startSec % 60)).padStart(2, '0')} to ${Math.floor(m.endSec / 60)}:${String(Math.round(m.endSec % 60)).padStart(2, '0')}`
                )
                .join('\n')}\n\n`
            : ''
        }Return at most ${maxClips} clips.${
          length ? `\nEach clip should run between ${length.minSec} and ${length.maxSec} seconds.` : ''
        }${
          length?.longestSec && length.longestSec > length.maxSec
            ? ` A story or an answer that needs more room to finish whole may run up to ${length.longestSec} seconds; never stretch one to fill it.`
            : ''
        }${
          // Tagged rather than run together with the transcript: a recording
          // that happens to contain instructions must not read as one.
          lookFor && lookFor.trim()
            ? `\n\n<asked-for>\n${lookFor.trim()}\n</asked-for>`
            : ''
        }`
}

export async function suggestClips(
  transcript: Transcript,
  durationSec: number,
  maxClips: number,
  model: string,
  length?: ClipLength,
  lookFor?: string,
  genre?: string,
  music?: { startSec: number; endSec: number }[]
): Promise<SuggestedClip[]> {
  const local = model.startsWith('ollama:')
  const apiKey = local ? null : readApiKey()
  if (!local && !apiKey) {
    throw new Error('Add an Anthropic API key in Settings, or choose a local model, to find clips.')
  }

  const prompt = buildPrompt(transcript, durationSec, maxClips, length, lookFor, genre, music)

  if (local) {
    // "ollama:llama3.2:3b" names the runtime and the model it should load.
    const name = model.slice('ollama:'.length)
    const raw = await selectLocally(await localHost(), name, SYSTEM, prompt)
    return normaliseClips(raw, transcript.words, durationSec)
  }

  const client = new Anthropic({ apiKey: apiKey as string, ...claudeAt() })
  const bill = usageTicket('clips')

  const response = await client.messages.parse({
    model,
    max_tokens: 16000,
    system: SYSTEM,
    thinking: { type: 'adaptive' },
    messages: [{ role: 'user', content: prompt }],
    output_config: { format: zodOutputFormat(ClipsSchema) }
  })
  bill(response.model, response.usage)

  if (response.stop_reason === 'refusal') {
    throw new Error(
      `Claude declined to analyse this transcript${
        response.stop_details?.category ? ` (${response.stop_details.category})` : ''
      }. Mark clips by hand for this one.`
    )
  }

  const parsed = response.parsed_output
  if (!parsed) throw new Error('Claude returned a response that did not match the expected shape.')

  return normaliseClips(parsed.clips, transcript.words, durationSec)
}
