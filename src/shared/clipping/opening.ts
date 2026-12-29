/**
 * Where a clip starts speaking: past the filler a preacher opens a breath
 * with ("And, but if…", "So…", "Um…", "You know…") and what only leads up to
 * the statement ("What he showed me was that…"), so the first word on
 * screen and in the ear is one that means something. The owner's word for a
 * clip opening "And um if": a horrible hook.
 */

/** Words that open a breath and carry nothing: dropped from a clip's start. */
const FILLER = new Set(['and', 'but', 'so', 'um', 'umm', 'uh', 'uhh', 'er', 'ah', 'well', 'now', 'okay', 'ok', 'alright', 'like', 'or', 'yeah', 'oh'])

/** Two-word fillers, by their first word. */
const PAIRS: Record<string, string> = { you: 'know', i: 'mean' }

/** What "you know" asks about where it is no filler: "You know how a tin can has a high-pitched sound" lost its sense without it. */
const ASKS = new Set(['how', 'what', 'why', 'when', 'where', 'who', 'which', 'that'])

/**
 * What leads up to a statement without being any of it: "What he showed me was that faith is not real faith unless it's
 * been tested" opens on "Faith is not real faith". Each one hands over with its "that".
 */
const LEADS = [
  /^what \p{L}+ (?:has |had )?(?:showed|shown|told|taught|said to|reminded|revealed to) (?:me|us) (?:was|is) that /u,
  /^i(?:'m| am)? (?:want you to know|need you to know|want to tell you|(?:just )?telling you|here to tell you|came to tell you) that /u,
  /^the (?:truth|point|thing|fact) is that /u
]
/** The least a sentence has left, in words, for its lead-up to go. */
const STATES = 5

/** How many words of a lead-up start here; 0 where none does, or where too little of a sentence would follow it. */
function leadUp(words: { text: string }[], from: number): number {
  const next = words.slice(from, from + 14)
  const said = next.map((w) => bare(w.text).replace(/’/g, "'"))
  const found = LEADS.map((lead) => lead.exec(`${said.join(' ')} `)?.[0]).find(Boolean)
  if (!found) return 0
  const long = found.trim().split(' ').length
  // A stop inside it means the "that" belongs to something else.
  if (next.slice(0, long).some((w) => /[.!?]["'”’)\]]*$/.test(w.text.trim()))) return 0
  const rest = words.slice(from + long)
  const ends = rest.findIndex((w) => /[.!?]["'”’)\]]*$/.test(w.text.trim()))
  return (ends < 0 ? rest.length : ends + 1) >= STATES ? long : 0
}

const bare = (text: string): string =>
  text
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}']+$/gu, '')
    .trim()

/**
 * The first word from `from` worth opening on: filler and stray marks skipped, at most `most` words of
 * them, so a clip that truly opens on "And" in a line that needs it ("And God said…") is never gutted.
 */
export function strongOpening(words: { text: string }[], from = 0, most = 6): number {
  let i = from
  while (i < words.length && i - from < most) {
    const w = bare(words[i].text)
    if (!w || FILLER.has(w)) {
      i++
      continue
    }
    const pair = PAIRS[w]
    const asks = pair === 'know' && !/[.,!?;:…]$/.test(words[i + 1]?.text.trim() ?? '') && ASKS.has(bare(words[i + 2]?.text ?? ''))
    if (pair && !asks && i + 1 < words.length && bare(words[i + 1].text) === pair) {
      i += 2
      continue
    }
    break
  }
  // Never past the clip's end, and never onto a word that ends its sentence alone ("And so. Grace…" opens on Grace).
  return i < words.length ? i + leadUp(words, i) : from
}

/** Whether a word starts a sentence or a clause: the first, or after one ending in punctuation. */
export function startsClause(words: { text: string }[], i: number): boolean {
  return i === 0 || /[.,!?;:…—-]["'”’)\]]*$/.test(words[i - 1]?.text.trim() ?? '')
}
