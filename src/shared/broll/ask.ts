/**
 * B-roll asked for in so many words, with no footage to edit: "find me
 * B-roll of a city at night", "get me clips of people in an Apple Store".
 * Claude reads a message first (main/triage, its find route); this is the
 * reading left when Claude cannot be asked, and the browser preview's.
 */

/** Words that ask for something to be found rather than made. */
const ASKING = /\b(?:find|get|grab|pull|look(?:ing)? for|search(?: for)?|need|want|show me)\b/i

/** What is asked for, and what it shows: "B-roll of …", "stock footage of …", "photos of …". */
const WHAT =
  /\b(?:b[- ]?roll|stock(?: footage| clips?| videos?| photos?)?|footage|clips?|shots?|photos?|pictures?|images?|videos?|gifs?)\s+(?:of|for|showing|with)\s+(.+)$/i

/** What to look for, as a stock site is searched, or null when the words ask for something else. */
export function brollAsk(words: string): string | null {
  const said = words.replace(/\s+/g, ' ').trim()
  if (!ASKING.test(said) && !/\bb[- ]?roll\b/i.test(said)) return null
  const what = said.match(WHAT)?.[1] ?? null
  if (!what) return null
  const search = what
    .replace(/\b(?:please|pls|thanks|thank you)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.,;:!?]+$/, '')
  return search.length >= 2 ? search : null
}
