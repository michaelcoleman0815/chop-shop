import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import { z } from 'zod'
import { keyMessage, type ClaudeKeyState } from '../shared/setup'
import { claude, describeError, keyDeps, MODEL } from './planner'
import { noteKeyFailure } from './claude-key'
import { chatLocally } from './local-llm'
import { renderCommands, type CommandLine } from './planner-prompt'
import { usageTicket } from './usage'

/**
 * Improve on Start: what the person typed, written out by Claude with what a
 * good editor would want settled for that kind of video, before it is sent.
 * It goes back into the composer in place of their words, so they read it
 * and can change any of it; nothing is made until they send it. Kept free of
 * Electron, so the phone asks the same way.
 */

export const IMPROVE_SYSTEM = `You improve what a video creator typed into Cutalong, a video editor people talk to, before they send it, so the editor has more to go on. Your version replaces what they typed in the box, and they read it and can change any word before it goes.

- Keep everything they asked for, and what the video is about in their own words. Never drop a request, never change their topic, and never make up facts about the footage, the topic or the people in it.
- Add what a good editor would want settled for this kind of video that they left open: where it opens, how tight the cut is, how long it runs, how many clips and how long each, how the captions show, what to leave out. Give a sensible amount when they gave none ("under a minute", "five clips, 30 to 60 seconds each").
- Ask only for what Cutalong does. It cuts from the transcript, taking out retakes, false starts, pauses and filler words; it picks the opening line, and adds captions, titles, B-roll, music from the person's own folder, sound effects, zooms and a look; it reframes to vertical, square or wide; it makes many clips from one long recording, follows whoever is talking in a podcast, and tells a day's clips as a vlog. The <commands> block lists its presets.
- When the <channel> block says what kind of videos they make or how their edits should sound, lean on it ("in my channel's style").
- Write it as theirs: first person ("my", "me"), plain words, one paragraph of at most 70 words, no lists, no exclamation marks, no emoji, no praise.
- When what they typed ends unfinished, such as "It's about " with nothing after it, end yours with those same unfinished words, so they can finish it.
- When it already settles all of that, change little. When it asks for nothing to be made, such as a question or a greeting, give it back as it is.`

export const ImprovedSchema = z.object({ ask: z.string() })

export interface ImproveInput {
  /** What is in the composer. */
  ask: string
  /** The kind of video picked on Start ("Short", "Podcast"), or null when none was. */
  kind: string | null
  /** The channel the chat is in: its name, its kind of videos and how its edits should sound. */
  channel?: { name: string; niche: string; voice: string } | null
  commands?: CommandLine[]
}

export type ImproveResult = { ok: true; ask: string } | { ok: false; message: string; keyState?: ClaudeKeyState }

/** What Claude is sent: the kind picked, the channel, the presets, and the words as typed. */
export function improveRequest(input: ImproveInput): string {
  const c = input.channel
  const channel = c
    ? [
        c.name.trim() && `name: ${c.name.trim()}`,
        c.niche.trim() && `kind of videos: ${c.niche.trim()}`,
        c.voice.trim() && `how edits should sound: ${c.voice.replace(/\s+/g, ' ').trim().slice(0, 600)}`
      ].filter(Boolean)
    : []
  return [
    input.kind ? `<kind>${input.kind}</kind>` : '',
    channel.length ? `<channel>\n${channel.join('\n')}\n</channel>` : '',
    renderCommands(input.commands ?? []),
    `<typed>\n${input.ask}\n</typed>`
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * Claude's version as the composer takes it: one paragraph, and, when what
 * was typed ended open ("It's about "), still open at the end with the caret
 * ready after it. Nothing usable keeps the words as they were.
 */
export function readImproved(said: string, ask: string): string {
  const better = ask.replace(/\s+/g, ' ').trim()
  if (!better) return said
  if (said === said.trimEnd()) return better
  // Typed open: Claude's version ends open too, or the open words go back on its end.
  if (!/[.!?…”"')]$/.test(better)) return `${better} `
  const open = said.trim().split(/(?<=[.!?…])\s+/).pop() ?? ''
  return /[.!?…”"')]$/.test(open) ? better : `${better} ${open} `
}

/** A model on this computer improves it, held to the same shape as Claude's answer. */
export async function improveLocally(input: ImproveInput, local: { host: string; model: string }): Promise<ImproveResult> {
  try {
    const raw = await chatLocally(local.host, local.model, IMPROVE_SYSTEM, improveRequest(input), z.toJSONSchema(ImprovedSchema))
    const t = ImprovedSchema.safeParse(raw)
    if (t.success) return { ok: true, ask: readImproved(input.ask, t.data.ask) }
  } catch {
    // Not running, or not in shape: said below.
  }
  return { ok: false, message: 'The model on this computer could not improve it. You can send it as it is.' }
}

/** Asks Claude for a fuller version of the ask, or the model on this computer chosen in Claude's place. */
export async function improveAsk(
  input: ImproveInput,
  deps: {
    key: () => string | null | Promise<string | null>
    fetch?: typeof fetch
    /** The local model chosen to edit with, and where it runs; null for Claude. */
    local?: () => Promise<{ host: string; model: string } | null>
  } = { key: () => keyDeps().read() }
): Promise<ImproveResult> {
  if (!input.ask.trim()) return { ok: true, ask: input.ask }
  const apiKey = await deps.key()
  if (!apiKey) {
    const local = deps.local ? await deps.local() : null
    if (local) return improveLocally(input, local)
    return { ok: false, message: keyMessage('none'), keyState: 'none' }
  }
  // Over the platform's network, or a fetch a test stands in.
  const client = claude(apiKey, deps.fetch ? { fetch: deps.fetch } : {})
  const bill = usageTicket('read')
  try {
    const response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      thinking: { type: 'adaptive' },
      system: [{ type: 'text', text: IMPROVE_SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: improveRequest(input) }],
      output_config: { effort: 'low', format: betaZodOutputFormat(ImprovedSchema) }
    })
    bill(response.model, response.usage)
    if (response.stop_reason === 'refusal') {
      return { ok: false, message: 'Claude would not rewrite this one. You can send it as it is.' }
    }
    const t = response.parsed_output
    if (!t) return { ok: false, message: 'Claude answered in a shape I could not read. Try again.' }
    return { ok: true, ask: readImproved(input.ask, t.ask) }
  } catch (err) {
    const keyState = noteKeyFailure(err, keyDeps())
    return { ok: false, message: describeError(err), ...(keyState ? { keyState } : {}) }
  }
}
