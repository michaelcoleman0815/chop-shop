import { levels, type Envelope } from '../audio/snap'
import { endsSentence, FUNCTION_WORDS, GRAMMATICAL_DOUBLES, isFiller, lcs, normWord } from '../raw/text'

/**
 * Where a preacher starts a line, breaks off and says it again: "religion never- religion never points you to
 * God", "we- we just- we can't find it", "his blood became- or his sweat became". Sermon clips cut these, as the
 * churches' own editors do; the line he meant is what is left.
 *
 * A long recording is heard fast for its moments (main/clipping clippingModel), and that hearing smooths a
 * restart into one line: the words say "religion never points" while the sound says it twice. So each clip is
 * heard again, closely, with CLOSE_PROMPT, which gets Whisper to write a broken-off word with a dash. Measured
 * on six clips of the owner's own Sunday service (docs/research/sermon-clips.md, "Restarts"), the small model
 * wrote most restarts with a dash and the rest with commas, and repetition he meant ("this, this, this and
 * this", "He did. He did.", "it's gonna be one of those days, it's gonna be one of those days") with commas and
 * full stops, never a dash.
 *
 * Three kinds are struck, the first of each:
 *
 * - A broken-off word (ending in a dash), with the words before it back to where he starts again, when he
 *   starts again with the word they start with ("religion never- religion never"), and an "or" or a filler
 *   between ("became- or his sweat"). A broken-off word whose restart says something else goes alone.
 * - Up to three words said twice running, with no full stop between and more of the sentence after: "you
 *   ever, you ever studied", "I am, I am in bond", "as he is, as he is present". One word only when it is a
 *   grammar word ("it's, it's gonna"): "never, never" is meant.
 * - A few grammar words broken off at a comma and begun again: "we just, we can't find it".
 *
 * A word said three times or more ("no, no, no", "this, this, this and this"), a line said again after a full
 * stop ("He did. He did."), and anything longer ("it's gonna be one of those days, it's gonna be one of those
 * days") are said that way on purpose, and stay.
 */

/** What Whisper reads before hearing a clip again: broken-off words written with a dash. */
export const CLOSE_PROMPT = 'Um, uh, I- I- I mean, the- the, we- we just, you- you know.'

interface Said {
  text: string
  startSec: number
  endSec: number
  /** Part of a side story left out, struck as a restart is. */
  left?: boolean
}

/** Written broken off: a letter, then a dash. */
const brokenOff = (text: string): boolean => /[\p{L}\p{N}'’][-–—]$/u.test(text.trim())

/** Words a repair is said through: "became- or his sweat", "the- uh, the". */
const throughRepair = (text: string): boolean => normWord(text) === 'or' || isFiller(text)

/** Farthest back a restart reaches before the broken-off word, in words. */
const MOST_BACK = 3
/** A restart follows the break within this long; past it he has moved on. */
const RESTART_SEC = 1.5
/** A word said twice, or grammar words begun again, this far apart are two thoughts, not a stumble. */
const DOUBLE_GAP_SEC = 0.6

/** Positions of the words to strike, in order. */
export function restartsIn(words: Said[]): number[] {
  const norm = words.map((w) => normWord(w.text))
  const strike = new Set<number>()

  // Broken off, and said again.
  for (let i = 0; i < words.length; i++) {
    if (!brokenOff(words[i].text) || !norm[i]) continue
    let r = i + 1
    while (r < words.length && throughRepair(words[r].text)) r++
    // The last word of a clip trailing off has nothing said after it, and is no restart.
    if (r >= words.length || words[r].startSec - words[i].endSec > RESTART_SEC) continue
    strike.add(i)
    for (let k = i + 1; k < r; k++) strike.add(k)
    for (let m = 1; m <= MOST_BACK && i - m >= 0; m++) {
      const at = i - m
      // Not back past a full stop: the restart repeats this sentence, not the one before.
      if (endsSentence(words[at].text)) break
      // The broken-off word said again whole is all of the restart ("I wish it would, but it- it just don't"), unless
      // the word after it is said again too ("he said he- he said").
      if (norm[i] === norm[r] && norm[at + 1] !== norm[r + 1]) continue
      if (norm[at] && norm[at] === norm[r]) {
        for (let k = at; k < i; k++) strike.add(k)
        break
      }
    }
  }

  // Said again straight away, with no full stop between and more of the sentence after.
  const grammar = (i: number): boolean =>
    FUNCTION_WORDS.has(norm[i]) || /^(i|you|we|he|she|they|it|there|that|what)(s|m|re|ll|ve|d)$/.test(norm[i])
  const same = (a: number, b: number, n: number): boolean => {
    for (let k = 0; k < n; k++) if (b + k >= words.length || !norm[a + k] || norm[a + k] !== norm[b + k]) return false
    return true
  }
  // One word three times or more ("no, no, no", "this, this, this and this") is said that way on purpose.
  const run = words.map(() => 1)
  for (let i = 1; i < words.length; i++) if (norm[i] && norm[i] === norm[i - 1]) run[i] = run[i - 1] + 1
  for (let i = words.length - 2; i >= 0; i--) if (norm[i] && norm[i] === norm[i + 1]) run[i] = run[i + 1]
  const chanted = (a: number, b: number): boolean => run.slice(a, b).some((r) => r >= 3)
  // Said again within the gap, the sentence not finished between, and no word of it chanted.
  const flows = (a: number, b: number, gapSec: number): boolean =>
    words[b].startSec - words[b - 1].endSec < gapSec && !endsSentence(words[b - 1].text) && !chanted(a, b + 1)
  for (let i = 0; i < words.length; i++) {
    for (let n = MOST_BACK; n >= 1; n--) {
      const b = i + n
      if (b >= words.length - 1) continue
      const all = Array.from({ length: n }, (_, k) => i + k)
      if (same(i, b, n)) {
        // A phrase is begun again after a breath as often as straight away; one word, straight away.
        if (!flows(i, b, n === 1 ? DOUBLE_GAP_SEC : RESTART_SEC)) continue
        // A word or phrase said twice ("as he is, as he is present", "religion never, religion never points"):
        // the first goes, unless it is said a third time, ends the sentence the second time, or is one word
        // that means it ("never, never").
        if (b + n >= words.length || endsSentence(words[b + n - 1].text)) continue
        if (same(b, b + n, n) || (i - n >= 0 && same(i - n, i, n))) continue
        if (n === 1 && (!grammar(i) || GRAMMATICAL_DOUBLES.has(norm[i]))) continue
        // "Every day, every day": leaned on, not begun again.
        if (n > 1 && /^(every|all)$/.test(norm[i]) && /,$/.test(words[b - 1].text.trim())) continue
      } else {
        // A few grammar words broken off at a comma and begun again: "we just, we can't", "it's a, it's gonna".
        if (n === 1 || norm[b] !== norm[i] || !/,$/.test(words[b - 1].text.trim()) || !all.every(grammar)) continue
        if (!flows(i, b, DOUBLE_GAP_SEC)) continue
      }
      for (const k of all) strike.add(k)
      break
    }
  }
  return [...strike].sort((a, b) => a - b)
}

/** Whether a word fills longer than it takes to say, however slowly: others may have been said in it that were not written. */
export const heldTooLong = (w: Said): boolean => w.endSec - w.startSec > Math.max(1.15, 0.3 + 0.1 * normWord(w.text).length)

/** Most words of a phrase said twice that are looked for again. */
const MOST_AGAIN = 4

/**
 * What was said in a word that fills too long, from that stretch heard by itself: Whisper writes a phrase said twice
 * once ("fill it back up every day, every day, deposit things" lost one "every day"), and gives its time to the word
 * after, which then shows most of a second before it is said. The phrase again and the word where it starts, to stand
 * in for the word; null where the stretch does not have the words before it twice.
 */
export function saidAgain<T extends Said>(words: T[], i: number, heard: T[]): T[] | null {
  const word = words[i]
  for (let n = Math.min(MOST_AGAIN, i); n >= 1; n--) {
    const before = words.slice(i - n, i).map((w) => normWord(w.text))
    if (before.some((w) => !w)) continue
    const want = [...before, ...before, normWord(word.text)]
    const at = heard.findIndex((_, s) => want.every((w, k) => heard[s + k] !== undefined && normWord(heard[s + k].text) === w))
    if (at < 0) continue
    const again = heard.slice(at + n, at + 2 * n)
    const start = heard[at + 2 * n].startSec
    const room = (start - word.startSec) / n
    if (room < LEAST_WORD_SEC || start > word.endSec - 0.06) return null
    // Each where it was heard, one after another inside the time the word had.
    const starts = again.map((w, k) => (k === 0 ? word.startSec : Math.min(start - (n - k) * LEAST_WORD_SEC, Math.max(word.startSec + k * LEAST_WORD_SEC, w.startSec))))
    // Written as it was the first time: by itself the stretch comes back as sentences ("Every day. Every day.").
    return [...again.map((w, k) => ({ ...w, text: words[i - n + k].text, startSec: starts[k], endSec: starts[k + 1] ?? start })), { ...word, startSec: start }]
  }
  return null
}

/** Of the words first heard, at least this share must be heard again for the close hearing to stand in. */
const AGREES = 0.8
/** More words than this many times those first heard is Whisper hearing things. */
const MOST_MORE = 1.5
/** A word heard again starting this near one first heard, and saying the same, is that word. */
const SAME_SEC = 0.3
/** Where the clip's first or last word is not heard again as itself, the word heard starting nearest it, this near. */
const NEAR_SEC = 0.5
/** How far from where it was first heard a clip's first or last word may be heard again. */
const LAST_SEC = 1
/** And how far with the two words next to it: a first word before a laugh was placed 1.7 s early. */
const PHRASE_SEC = 3

/**
 * Longest a word only the close hearing heard may run: its letters at a slow preacher's pace. Whisper lets a
 * word before a pause run on to the next one, and in a service the band or the room fills that pause, so the
 * sound does not pull it back (shared/audio/snap); held that long, the pause is hidden from the tightening.
 */
const longest = (text: string): number => Math.min(1.5, 0.35 + 0.1 * normWord(text).length)

/**
 * A clip's words as heard closely, in place of those first heard, when the two agree: from the clip's own first
 * word to its last, so long as it heard nearly every word first heard and not many more. Null when they
 * disagree, and the words first heard stay.
 *
 * Each word heard both times ends where it ended first, if that is sooner: the first hearing's ends were the
 * ones the clips were cut on, and the close hearing's run on into pauses. A word only heard closely (a restart)
 * runs no longer than its letters take to say.
 */
export function heardClosely<T extends Said>(first: T[], close: T[]): T[] | null {
  if (first.length === 0 || close.length === 0) return null
  const same = (a: Said, b: Said): boolean =>
    Math.abs(a.startSec - b.startSec) < SAME_SEC && normWord(a.text) !== '' && normWord(a.text) === normWord(b.text)
  const head = first[0]
  const tail = first[first.length - 1]
  // The clip's first and last words heard again: the same word at about the same time, or else the word
  // starting nearest it ("there's-" for "There", a restart Whisper first heard as one word).
  const nearest = (w: Said): number => {
    let best = -1
    for (let i = 0; i < close.length; i++) {
      const d = Math.abs(close[i].startSec - w.startSec)
      if (d < NEAR_SEC && (best < 0 || d < Math.abs(close[best].startSec - w.startSec))) best = i
    }
    return best
  }
  /** The word heard again nearest where it was first heard, of those that pass. */
  const closest = (to: Said, within: number, passes: (w: Said) => boolean): number => {
    const off = (w: Said): number => Math.abs(w.startSec - to.startSec)
    let best = -1
    close.forEach((w, i) => {
      const it = off(w) < within && normWord(w.text) !== '' && normWord(w.text) === normWord(to.text) && passes(w)
      if (it && (best < 0 || off(w) < off(close[best]))) best = i
    })
    return best
  }
  /** Where three words in a row are heard again, by the first of them, the nearest to where they were. */
  const phrase = (ws: T[]): number => {
    const off = (i: number): number => Math.abs(close[i].startSec - ws[0].startSec)
    let best = -1
    if (ws.length < 3 || ws.some((w) => !normWord(w.text))) return best
    for (let i = 0; i + ws.length <= close.length; i++)
      if (off(i) < PHRASE_SEC && ws.every((w, k) => normWord(w.text) === normWord(close[i + k].text)) && (best < 0 || off(i) < off(best))) best = i
    return best
  }
  // Not on a broken-off copy of it where it was heard whole: that is the sentence before ending on the same word.
  let lo = closest(head, SAME_SEC, (w) => !brokenOff(w.text))
  if (lo < 0) lo = closest(head, SAME_SEC, () => true)
  // A first word after a pause can be placed most of a second early ("So," of "So, I would text"), and the word nearest
  // it is then the last one of the sentence before.
  if (lo < 0) lo = closest(head, LAST_SEC, () => true)
  if (lo < 0) lo = phrase(first.slice(0, 3))
  if (lo < 0) lo = nearest(head)
  let hi = -1
  for (let i = close.length - 1; i >= 0 && hi < 0; i--) if (same(close[i], tail)) hi = i
  // Heard at another time, but heard: a last word run on into a pause was placed up to half a second off, and the word
  // nearest it is then the one before ("all things are" of "all things are possible").
  if (hi < 0) hi = closest(tail, LAST_SEC, () => true)
  if (hi < 0 && first.length > 3) {
    const at = phrase(first.slice(-3))
    if (at >= 0) hi = at + 2
  }
  if (hi < 0) hi = nearest(tail)
  if (lo < 0 || hi < lo) return null
  const inside = close.slice(lo, hi + 1).filter((w) => w.text.trim())
  const tokens = (ws: Said[]): string[] => ws.map((w) => normWord(w.text)).filter(Boolean)
  const was = tokens(first)
  const now = tokens(inside)
  if (now.length > was.length * MOST_MORE || lcs(was, now) < AGREES * was.length) return null
  return inside.map((w) => {
    const twin = first.find((f) => same(f, w))
    const end = twin ? Math.min(w.endSec, Math.max(twin.endSec, w.startSec + 0.06)) : Math.min(w.endSec, w.startSec + longest(w.text))
    return end === w.endSec ? w : { ...w, endSec: end }
  })
}

/** The same words, said short: "gonna" and "going to". */
const SAID_SHORT: Record<string, string> = { gonna: 'going to', wanna: 'want to', gotta: 'got to', cause: 'because', kinda: 'kind of' }
/** This many words in a row that only the close hearing has are ones the better one skipped, not ones it made up. */
const SKIPPED = 4
/** Less room than this a word and it was not said there. */
const LEAST_WORD_SEC = 0.08

/**
 * A clip's words in the wording of a better hearing. The fast model writes the restarts and says where each word
 * falls; the large one gets the words right ("five or six of He was in the blind" was "five or six of us in the
 * blind") but smooths half the restarts away. So the restarts and the timing stay, and everything between them
 * reads as the better hearing has it. The words come back as they were where the two hardly agree.
 *
 * Both hear a little either side of the clip, so past its first or last word only one first heard in it is let in:
 * "having me" had lost its "me", and the sentence after must not come with it.
 */
export function wordedBy<T extends Said>(close: T[], better: Said[], first: Said[] = close): T[] {
  if (close.length === 0 || better.length === 0) return close
  const stuttered = new Set(restartsIn(close))
  const doubled = new Set(restartsIn(better))
  const mine = close.map((_, i) => i).filter((i) => !stuttered.has(i))
  // The one nearest where it was first heard: of "sunrise, I'm sorry, sunrise", first heard once, the last is the clip's.
  const own = new Set<Said>()
  for (const f of first) {
    const again = better.filter((w) => Math.abs(f.startSec - w.startSec) < 0.6 && normWord(f.text) !== '' && normWord(f.text) === normWord(w.text))
    if (again.length > 0) own.add(again.reduce((a, b) => (Math.abs(b.startSec - f.startSec) < Math.abs(a.startSec - f.startSec) ? b : a)))
  }
  const ownWord = (w: Said): boolean => own.has(w)
  const inside = (w: Said): boolean => w.startSec > close[0].startSec - 0.05 && w.startSec < close[close.length - 1].endSec - 0.05
  // Its first word is let in from a little further off where the same word comes after it in both.
  const says = (a: Said | undefined, b: Said | undefined): boolean => !!a && !!b && normWord(a.text) !== '' && normWord(a.text) === normWord(b.text)
  const opener = better.findIndex((w, i) => Math.abs(w.startSec - close[0].startSec) < 1.2 && says(w, close[0]) && says(better[i + 1], close[1]))
  const theirs = better.map((_, i) => i).filter((i) => !doubled.has(i) && (inside(better[i]) || ownWord(better[i]) || i === opener))
  const from = Math.min(close[0].startSec, ...theirs.slice(0, 1).map((i) => better[i].startSec))
  const to = Math.max(close[close.length - 1].endSec, ...theirs.slice(-1).map((i) => better[i].endSec))
  // The longest run of words both have, in order, each at about the same time.
  const same = (i: number, j: number): boolean => {
    const [a, b] = [close[mine[i]], better[theirs[j]]]
    return Math.abs(a.startSec - b.startSec) < 1.2 && normWord(a.text) !== '' && normWord(a.text) === normWord(b.text)
  }
  const [n, m] = [mine.length, theirs.length]
  const best: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) best[i][j] = same(i, j) ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1])
  if (best[0][0] < AGREES * 0.9 * Math.min(n, m) || best[0][0] < 0.6 * n) return close
  const spelt = (ws: Said[]): string => ws.map((w) => SAID_SHORT[normWord(w.text)] ?? normWord(w.text)).join(' ')
  const out: T[] = []
  /** What each has between two words both have. */
  const between = (a: number[], b: number[], before: number, after: number): T[] => {
    const [heard, said] = [a.map((i) => close[i]), b.map((j) => better[j])]
    if (said.length === 0) return heard.length >= SKIPPED ? heard : []
    // A word or two that neither of the other hearings has is a slip of this one ("I mean, the God, the Holy Ghost").
    if (heard.length === 0 && said.length < 3 && !said.every(ownWord)) return []
    if (spelt(heard) === spelt(said)) return heard
    if (heard.length === said.length) return heard.map((w, k) => ({ ...w, text: said[k].text }))
    if (after - before < said.length * LEAST_WORD_SEC) return heard
    // In the better hearing's own places, held between their neighbours and in order.
    let at = before
    return said.map((w, k) => {
      const left = after - (said.length - k - 1) * LEAST_WORD_SEC
      const startSec = Math.min(Math.max(at, w.startSec), left - LEAST_WORD_SEC)
      const endSec = Math.min(Math.max(startSec + LEAST_WORD_SEC, w.endSec), left)
      at = endSec
      return { ...(heard[Math.min(k, heard.length - 1)] ?? close[0]), text: w.text, startSec, endSec }
    })
  }
  let [i, j] = [0, 0]
  let a: number[] = []
  let b: number[] = []
  const flush = (after: number): void => {
    const before = out.length > 0 ? out[out.length - 1].endSec : from
    out.push(...between(a, b, before, after))
    a = []
    b = []
  }
  /** The restarts keep their places among the words kept. */
  let next = 0
  const restartsTo = (index: number): void => {
    for (; next < index; next++) if (stuttered.has(next)) out.push(close[next])
    next = Math.max(next, index + 1)
  }
  while (i < n || j < m) {
    if (i < n && j < m && same(i, j)) {
      const stutter = Array.from({ length: mine[i] - next }, (_, k) => next + k).some((k) => stuttered.has(k))
      if (stutter) {
        // Words between two both have, with a restart among them, stay as they were heard: which side of it a
        // change falls on can't be told.
        for (let k = next; k < mine[i]; k++) out.push(close[k])
        a = []
        b = []
        next = mine[i] + 1
      } else {
        flush(close[mine[i]].startSec)
        restartsTo(mine[i])
      }
      const [w, said] = [close[mine[i]], better[theirs[j]]]
      // The clip's first word from where the later of the two begins it: "days. In the last day" had its "In" over the end
      // of "days", and the clip opened on the sentence before. A start placed late is found again (cutsOnPauses).
      const after = close[mine[i] + 1]?.startSec ?? Infinity
      const later = Math.min(said.startSec, after - LEAST_WORD_SEC)
      const opens = i === 0 && out.length === 0 && later > w.startSec
      const at = opens ? { startSec: later, endSec: Math.min(Math.max(w.endSec, said.endSec), after) } : null
      // A capital in the middle of a sentence is the better hearing starting afresh ("that you will Feast on").
      const slip = out.length > 0 && !endsSentence(out[out.length - 1].text) && /^\p{Ll}/u.test(w.text.trim())
      out.push({ ...w, text: slip ? said.text.replace(/^(\P{L}*)(\p{Lu})/u, (_, a: string, b: string) => a + b.toLowerCase()) : said.text, ...at })
      i++
      j++
    } else if (j >= m || (i < n && best[i + 1][j] >= best[i][j + 1])) a.push(mine[i++])
    else b.push(theirs[j++])
  }
  const rest = Array.from({ length: close.length - next }, (_, k) => next + k)
  if (rest.some((k) => stuttered.has(k))) for (const k of rest) out.push(close[k])
  // Nothing said after them to go by, the better hearing is the worse one of a clip's last words: "revelation that you will
  // feast on" came back as "Three stone". Where both of the others heard the same, theirs stay.
  else if (a.length > 0 && b.length > 0 && first !== close && a.every((k, n) => says(close[k], first[first.length - a.length + n]))) out.push(...a.map((k) => close[k]))
  else flush(to)
  return out
}

/** A pause a cut can land in: this long or longer under the speech threshold. A stop inside a word is shorter. */
const PAUSE_SEC = 0.05
/** How far a restart's cut moves to land in a pause. Whisper's word edges were measured up to 0.27 s out. */
const REACH_SEC = 0.3
/** The pause a clip opens in: longer than a stop inside a word ("reli-gion"), as the breath before a line is. */
const OPENING_PAUSE_SEC = 0.1
/** How far before its first word, as Whisper placed it, a clip may open. */
const OPENING_REACH_SEC = 0.35

/**
 * The words with each cut a restart makes moved into a pause in the sound. Whisper's edges for words said
 * without a pause between can be a quarter of a second out, and a strike cuts where they say: a word kept after a
 * restart lost its first syllable ("God's will to- that she was" played as "God's will, she was"). So the cut
 * after a restart lands at the end of the last pause before the word kept, within reach and after the last word
 * struck has begun; the struck words give way. With no pause there, the cut stays where Whisper put it. The cut
 * before a restart stays too: moved on, it brought back what he broke off, and no word kept was found clipped
 * there.
 *
 * A side story left out of the middle is cut the same way.
 *
 * And the clip opens in the breath before its first word, where Whisper started it late: a sentence's first word
 * after a pause was measured starting 0.27 s before Whisper said. Times are on the envelope's clock.
 */
export function cutsOnPauses<T extends Said>(words: T[], env: Envelope): T[] {
  if (words.length === 0 || env.db.length === 0 || env.hopSec <= 0) return words
  const struck = new Set([...restartsIn(words), ...words.flatMap((w, i) => (w.left ? [i] : []))])
  const { threshold } = levels(env)
  const pauses: { a: number; b: number }[] = []
  let from = -1
  for (let f = 0; f <= env.db.length; f++) {
    const quiet = f < env.db.length && env.db[f] < threshold
    if (quiet && from < 0) from = f
    if (!quiet && from >= 0) {
      if ((f - from) * env.hopSec >= PAUSE_SEC) pauses.push({ a: from * env.hopSec, b: f * env.hopSec })
      from = -1
    }
  }
  const out = words.map((w) => ({ ...w }))
  // The opening: the last breath before the first word, within reach.
  if (!struck.has(0)) {
    const first = out[0]
    const breath = [...pauses]
      .reverse()
      .find(
        (q) =>
          q.b - q.a >= OPENING_PAUSE_SEC && q.b <= first.startSec + 0.02 && q.b >= first.startSec - OPENING_REACH_SEC
      )
    if (breath) first.startSec = Math.min(first.startSec, Math.max(breath.a, breath.b - 0.02))
  }
  if (struck.size === 0) return out.some((w, i) => w.startSec !== words[i].startSec) ? out : words
  const runs: [number, number][] = []
  for (const i of [...struck].sort((x, y) => x - y)) {
    const last = runs[runs.length - 1]
    if (last && last[1] === i - 1) last[1] = i
    else runs.push([i, i])
  }
  for (const [i, j] of runs) {
    const before = i > 0 ? out[i - 1] : null
    const after = j + 1 < out.length ? out[j + 1] : null
    let right = after ? after.startSec : Infinity
    if (after) {
      // The last pause before the word kept, after the last word struck has begun: any earlier, and what he
      // broke off would play again with the word kept.
      const floor = before ? before.endSec + 0.02 : -Infinity
      const p = [...pauses]
        .reverse()
        .find(
          (q) =>
            q.a <= after.startSec + 0.02 &&
            q.b >= after.startSec - REACH_SEC &&
            q.a >= floor &&
            q.b - 0.02 >= out[j].startSec
        )
      // At the pause's end, a hair before the sound: the pause itself goes with the restart.
      if (p) {
        right = Math.max(floor, Math.min(Math.max(p.a, p.b - 0.02), after.startSec))
        after.startSec = Math.min(after.startSec, right)
      }
    }
    const left = before ? before.endSec : -Infinity
    for (let k = i; k <= j; k++) {
      out[k].startSec = Math.min(Math.max(out[k].startSec, left), right)
      out[k].endSec = Math.min(Math.max(out[k].endSec, out[k].startSec), right)
    }
  }
  return out
}
