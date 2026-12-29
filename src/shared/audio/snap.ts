import type { Word } from '../edit/schema'

/**
 * Listening to the recording so cuts are snappy.
 *
 * Speech recognisers place words loosely: a start can sit 100 to 200 ms
 * before the sound begins and an end can trail into the pause. Every cut
 * inherits that slack, which is what makes an automatic cut feel late. Here
 * each word's edges are moved to where its sound actually starts and stops,
 * read from the loudness of the recording, so a cut can land a hair before a
 * word's onset and just after it decays, without clipping a consonant.
 *
 * The loudness itself is measured in the main process (main/audio-envelope);
 * this part is pure so it can be tested to the frame.
 */

/** Loudness of a recording in dBFS, one value per hop. */
export interface Envelope {
  hopSec: number
  db: ArrayLike<number>
}

export interface Levels {
  /** Room tone: the quiet the recording sits in. */
  floor: number
  /** Typical speech loudness. */
  speech: number
  /** Above this, a frame counts as sound worth keeping. */
  threshold: number
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return -90
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))]
}

/**
 * Room tone and speech level from the recording itself. The threshold sits a
 * third of the way from the room to the voice, and never closer than 8 dB to
 * the room, so hiss and hum never count as speech.
 */
export function levels(env: Envelope): Levels {
  const values = Array.from(env.db).filter((v) => Number.isFinite(v))
  const floor = percentile(values, 0.1)
  const speech = percentile(values, 0.9)
  const threshold = floor + Math.max(8, (speech - floor) / 3)
  return { floor, speech, threshold }
}

export interface SnapOptions {
  /** How far before the recogniser's start an onset is looked for. */
  leadSec: number
  /** How far into the word an onset may be found, at least; up to its middle for long words. */
  lateSec: number
  /** How far past the recogniser's end the sound may continue. */
  trailSec: number
  /** Kept before the first loud frame, so the attack is whole. */
  preRollSec: number
  /** Kept after the last loud frame, so the decay is whole. */
  postRollSec: number
  /** No word ends up shorter than this. */
  minWordSec: number
  /** A silence this long inside a word that began in the last word's tail means the word starts after it. */
  breathSec: number
}

export const DEFAULT_SNAP: SnapOptions = {
  leadSec: 0.15,
  lateSec: 0.12,
  trailSec: 0.2,
  preRollSec: 0.01,
  postRollSec: 0.03,
  minWordSec: 0.06,
  breathSec: 0.2
}

/** A sound before a word no longer than this, and this far under the voice, is a breath or a click, not the word. */
const BLIP_SEC = 0.15
const FAINT_DB = 18
/** A loud moment this short, with nothing else loud within a breath of it, is a click or a knock: no word is that short. */
const CLICK_SEC = 0.04
/** A recogniser stretches a word back over a pause up to about this long; past it, the sound after is the next line's. */
const LONG_PAUSE_SEC = 1.5
/** A word held this long where nothing is heard was said before it, and keeps only `UNHEARD_SEC` where it starts. */
const UNHEARD_HELD_SEC = 0.6
const UNHEARD_SEC = 0.25

/**
 * Moves each word's start and end onto the sound. A word whose edges cannot
 * be heard (music under it, a whisper below the threshold) keeps the
 * recogniser's timing rather than a guess. Words never cross their
 * neighbours, and ids, text and order never change.
 *
 * Whisper, on this computer, holds the last word of a line over the pause
 * after it and starts the next line late: "offline." heard as 177.92 to
 * 188.30 s when it is said by 178.1 and "Does" from 187.94. A word it held
 * over the line after it ("Twitch-" from 5.68 to 13.37 s, the next five words
 * inside it) ends where the next begins before it is listened for; clicks
 * in a pause are not taken for words; and a word held where nothing is heard
 * at all keeps only a moment, so a cut after it does not hold the pause.
 */
export function snapWords(words: Word[], env: Envelope, opts: SnapOptions = DEFAULT_SNAP): Word[] {
  if (env.db.length === 0 || env.hopSec <= 0) return words
  const { threshold, speech } = levels(env)
  const hop = env.hopSec
  const frames = env.db.length
  const loud = (i: number): boolean => i >= 0 && i < frames && env.db[i] >= threshold
  const frameAt = (t: number): number => Math.max(0, Math.min(frames - 1, Math.floor(t / hop)))
  const breath = Math.ceil(opts.breathSec / hop - 1e-9)

  // Clicks and knocks: a loud moment no longer than CLICK_SEC with nothing loud within a breath either side.
  const clicks = new Uint8Array(frames)
  const clickLength = Math.max(1, Math.round(CLICK_SEC / hop))
  for (let f = 0; f < frames; ) {
    if (!loud(f)) {
      f++
      continue
    }
    let e = f
    while (e < frames && loud(e)) e++
    if (e - f <= clickLength) {
      let near = false
      for (let g = Math.max(0, f - breath); g < f && !near; g++) near = loud(g)
      for (let g = e; g < Math.min(frames, e + breath) && !near; g++) near = loud(g)
      if (!near) clicks.fill(1, f, e)
    }
    f = e
  }
  /** Sound worth keeping that is not a click. */
  const heard = (i: number): boolean => loud(i) && clicks[i] === 0
  /** The first frame of the sound heard at `f`, followed back across any quiet too short to be a breath, not before `to`. */
  const runStart = (f: number, to: number): number => {
    let s = f
    for (;;) {
      while (s > to && heard(s - 1)) s--
      let g = s - 1
      while (g >= to && !heard(g)) g--
      if (g < to || s - 1 - g >= breath) return s
      s = g
    }
  }
  const heardBetween = (a: number, b: number): boolean => {
    for (let f = frameAt(a); f <= frameAt(b); f++) if (heard(f)) return true
    return false
  }

  const sorted = [...words].sort((a, b) => a.startSec - b.startSec)
  // A word the recogniser ran on past the start of the next ends where the next begins: its own sound is before.
  const listed = sorted.map((w, i) => {
    const next = sorted[i + 1]
    return next && next.source === w.source && w.endSec > next.startSec
      ? { ...w, endSec: Math.max(w.startSec, next.startSec) }
      : w
  })
  const out: Word[] = []
  // Where the word before found this word's sound already begun, inside its own span.
  let pulled: number | null = null
  listed.forEach((w, i) => {
    const prev = out[out.length - 1]
    const next = listed[i + 1]
    const sameSource = (x?: Word): x is Word => !!x && x.source === w.source
    const floor = sameSource(prev) ? prev.endSec : 0
    const ceiling = sameSource(next) ? next.startSec : Infinity

    // Onset: the first loud frame from a little before the word to halfway into it, or, in a word no longer than one
    // takes to say, to its end: Whisper gives the quiet before a word to it ("This" from 52.74, said at 52.96 s).
    let start = Math.max(floor, w.startSec)
    const from = frameAt(Math.max(floor, w.startSec - opts.leadSec))
    const span = w.endSec - w.startSec
    const into = span <= UNHEARD_HELD_SEC ? span - opts.minWordSec : span / 2
    const until = frameAt(Math.min(w.endSec, w.startSec + Math.max(opts.lateSec, into)))
    // Sound where the look begins that stops for a breath over the word's own start is the end of the line before: "In"
    // from 300.86 s, said at 301.03 after a third of a second of quiet, with "days." ending at 300.72. The word is what
    // comes next, where there is something in reach.
    let look = from
    const own = frameAt(w.startSec)
    if (loud(from) && !loud(own)) {
      let quiet = from
      while (loud(quiet)) quiet++
      let back = quiet
      while (back <= until && !heard(back)) back++
      if (quiet <= own && back > own && back <= until && back - quiet >= breath) look = back
    }
    for (let f = look; f <= until; f++) {
      if (loud(f)) {
        // Sound already going where the look begins: the recogniser started the word late, inside it ("Steven"
        // heard from 125.94 s, said from 125.17). The word starts where that sound does, after the word before.
        const s = f === from && look === from && heard(f) && f > frameAt(floor) + 1 ? runStart(f, frameAt(floor) + 1) : f
        start = Math.max(floor, s * hop - opts.preRollSec)
        break
      }
    }
    const pulledHere = pulled !== null
    if (pulled !== null) start = Math.max(floor, pulled)
    pulled = null

    // A recogniser that leaves no gaps stretches a word back over the pause
    // before it: "a" heard as 5.28-6.21 s when it is said at 6.17, the sound at
    // its start being the last word's tail. When the sound at a word's start
    // began before it and then stops for a breath inside the word, the word is
    // what comes after the pause, and the tail goes back to the word before. A
    // pause of more than a second or so is the other way about: the word was
    // said at its start and held on over the pause, and the sound after it is
    // the next line's. A start the word before pulled back is looked at again the same way: "Twitch-" pulled onto
    // the end of a throat clear that stops a second before it is said.
    let afterBreath = false
    const at = frameAt(w.startSec)
    if (loud(at) && loud(at - 1) && sameSource(prev)) {
      let quiet = at
      while (quiet < frames && loud(quiet) && quiet * hop < w.endSec) quiet++
      let back = quiet
      while (back < frames && !heard(back) && back * hop < w.endSec) back++
      const pause = (back - quiet) * hop
      if (back * hop < w.endSec && pause >= opts.breathSec && pause < LONG_PAUSE_SEC) {
        start = back * hop - opts.preRollSec
        afterBreath = true
        prev.endSec = Math.max(prev.endSec, Math.min(start, quiet * hop + opts.postRollSec))
      }
    }

    // A breath or a click taken before the word: a moment of faint sound, a breath's quiet, then the word. "Twitch"
    // heard from 6.37 s, a breath at -35 dB with the voice at -12, when it is said at 7.01 after 0.6 s of quiet.
    // The word starts after the quiet, so a cut opening on it does not open on the breath.
    if (!pulledHere) {
      const first = frameAt(start + opts.preRollSec)
      let f = first
      let peak = -Infinity
      while (f < frames && loud(f) && (f - first) * hop < BLIP_SEC) peak = Math.max(peak, env.db[f++])
      if (f > first && !loud(f) && peak < speech - FAINT_DB) {
        let back = f
        while (back < frames && !heard(back) && back * hop < w.endSec) back++
        if (back * hop < w.endSec - opts.minWordSec && (back - f) * hop >= opts.breathSec) start = back * hop - opts.preRollSec
      }
    }

    // Offset: the last loud frame, looking back from a little past the
    // recogniser's end as far as the onset, so an end that trails far into
    // the pause is pulled all the way back.
    let end = w.endSec
    // And forward over the pause after it: a word heard from its onset, then a
    // breath, then more sound at the recogniser's end that runs straight into
    // the next word. That sound is the next word's, begun early, from where it
    // starts; anything said or knocked between is neither's.
    let split = false
    if (sameSource(next) && next.startSec - w.endSec < 0.03) {
      const last = frameAt(w.endSec)
      const top = heard(last) ? last : heard(last - 1) ? last - 1 : -1
      const into = top >= 0 ? runStart(top, frameAt(start)) : -1
      let f = frameAt(start + opts.minWordSec)
      while (f < into && !split) {
        if (heard(f)) {
          f++
          continue
        }
        let back = f
        while (back < into && !heard(back)) back++
        if (back - f >= breath && heard(f - 1)) {
          end = f * hop + opts.postRollSec
          pulled = into * hop - opts.preRollSec
          split = true
        }
        f = back
      }
    }
    const tailTo = frameAt(start)
    // Sound at the top of that look that runs on past it is the next word's, begun before the recogniser said:
    // "offline." heard as 177.92 to 188.30 s when it ends at 178.1 and "Does" starts at 187.94, dipping for a
    // moment on the way. Across a breath's quiet, the word ends at its own last sound and the next starts at its own.
    let tailFrom = frameAt(Math.min(ceiling, w.endSec + opts.trailSec))
    if (!split && sameSource(next) && heard(tailFrom) && heard(tailFrom + 1)) {
      const s = runStart(tailFrom, tailTo)
      let own = s - 1
      while (own > tailTo && !heard(own)) own--
      if (heard(own) && s - 1 - own >= breath) {
        tailFrom = own
        if (s * hop < next.startSec) pulled = s * hop - opts.preRollSec
      }
    }
    for (let f = tailFrom; f >= tailTo && !split; f--) {
      if (heard(f)) {
        end = Math.min(ceiling, (f + 1) * hop + opts.postRollSec)
        break
      }
    }
    // No word is split by a pause that long: sound after one is not this word's. "gamer." held from 213.32 to
    // 216.94 s, said by 213.47, with a breath at 216.5 before "He"; "fashion." over twelve seconds and a cough.
    if (!split) {
      const longPause = Math.round(LONG_PAUSE_SEC / hop)
      let lastHeard = -1
      for (let f = frameAt(start); f < frameAt(end); f++) {
        if (!heard(f)) continue
        if (lastHeard >= 0 && f - lastHeard > longPause) {
          end = (lastHeard + 1) * hop + opts.postRollSec
          break
        }
        lastHeard = f
      }
    }

    // Held far longer than a word where nothing is heard: said before where the recogniser put it.
    const held = Math.min(ceiling, w.endSec) - Math.max(floor, w.startSec)
    if (afterBreath && end - start < opts.minWordSec) {
      // A short word said into the next one ("a lot"): heard where it starts, given room to be whole.
      end = start + opts.minWordSec
    } else if (end - start < opts.minWordSec) {
      // Too little heard to trust: keep the recogniser's edges, inside the neighbours, or a moment of one held long.
      start = Math.max(floor, w.startSec)
      end = Math.max(start + opts.minWordSec, held > UNHEARD_HELD_SEC ? start + UNHEARD_SEC : Math.min(ceiling, w.endSec))
    } else if (end - start > UNHEARD_HELD_SEC && !heardBetween(start, end)) {
      // "about." held from 120.44 to 123.26 s in the room's quiet, said at the end of "talking".
      end = start + UNHEARD_SEC
    }
    out.push({ ...w, startSec: start, endSec: end })
  })
  return partAtDips(waited(out, env, opts), env, opts)
}

/** Quiet at a word's start no longer than this is its own attack coming up. */
const ATTACK_SEC = 0.05
/** A word up for less than this before it is said is not seen to be early. */
const SEEN_SEC = 0.1
/** How far past a word's start the voice is waited for. */
const WAIT_SEC = 1.2
/** This far under the loudest of a word is the breath before it, not the word. */
const UNDER_DB = 14
/** And this far under that, the consonant a word opens on is still part of it: the s of "said". */
const OPENS_DB = 8
const CLOSES = /[.,;:!?…]["”’)]*$/u
/** Words no line ends on: one of them in the quiet belongs to what comes next, whatever came before it. */
const LEADS = /^(?:(?:i|you|he|she|it|we|they|that|there|who)['’](?:m|re|ve|ll|s|d)|an?|the|and|but|my|your|our|their|if|because)$/iu

/**
 * A word set in the quiet before its line starts where the voice does. "She" set from 8.20 to 8.84 s after "mama.", said
 * from 8.66; "That's" set whole in half a second of nothing, 13.10 to 13.20, before "how" at 13.57, when the two of them
 * are said from 13.55. On screen the word is up before they open their mouth, and a cut on it opens on the pause. The words
 * that start before it is out share what is left with it, by their letters.
 *
 * Only a word that opens on something new: one that closes its line in the quiet was said before it, and held.
 */
export function waited(words: Word[], env: Envelope, opts: SnapOptions = DEFAULT_SNAP): Word[] {
  if (env.db.length === 0 || env.hopSec <= 0) return words
  const { threshold, speech } = levels(env)
  const hop = env.hopSec
  const blip = Math.round(BLIP_SEC / hop)
  // The voice, not a lip or a breath on the way to it: "You're" set at 6.38 s, a smack at 6.46 far under the voice, said at 6.86.
  const loud = (f: number, bar: number): boolean => {
    if (!(env.db[f] >= threshold)) return false
    for (let g = f; g <= f + blip && g < env.db.length; g++) if (env.db[g] >= bar) return true
    return false
  }
  const out = words.map((w) => ({ ...w }))
  for (let i = 0; i < out.length; i++) {
    const w = out[i]
    const from = Math.max(0, Math.floor(w.startSec / hop + 1e-6))
    // Against the word itself, where it is in its own span: a breath drawn before "Nothing" is 20 dB under it.
    let own = -Infinity
    for (let g = from; g < env.db.length && g * hop < w.endSec; g++) own = Math.max(own, env.db[g])
    const bar = Math.max(speech - FAINT_DB, own - UNDER_DB)
    let f = from
    while (f < env.db.length && !loud(f, bar) && (f - from) * hop < WAIT_SEC) f++
    if (f >= env.db.length || !loud(f, bar) || (f - from) * hop <= ATTACK_SEC) continue
    // From the first of the voice back over the consonant it opens on, and no further than the dip after a breath.
    let g = f
    while (g < f + blip && env.db[g] < bar) g++
    while (g > f && env.db[g - 1] >= bar - OPENS_DB) g--
    f = g
    const voice = f * hop - opts.preRollSec
    // Less than is seen, and it may be the word's own first consonant: the p of "platform", 20 dB under the rest of it.
    if (voice - w.startSec < SEEN_SEC) continue
    // Said by then, and held on over the quiet: it closes its line, or nothing before it did, as "year" in "this year",
    // set in the half a second of nothing before "never", which would lose its first sound to it.
    const before = out[i - 1]
    const opens = !before || before.source !== w.source || CLOSES.test(before.text) || LEADS.test(w.text)
    if ((CLOSES.test(w.text) || !opens) && voice > w.endSec - opts.minWordSec) continue
    // Who else was to have started by the time it is out: they and it are said in what is left.
    let last = i
    const least = (n: number): number => voice + (n - i + 1) * opts.minWordSec
    while (last + 1 < out.length && out[last + 1].source === w.source && out[last + 1].startSec < Math.max(least(last), last === i && voice >= w.endSec ? voice + UNHEARD_SEC : 0)) last++
    const next = out[last + 1]
    const end = Math.max(out[last].endSec, least(last))
    if (next && next.source === w.source && end > next.startSec + 1e-6) continue
    const share = out.slice(i, last + 1).map((x) => Math.max(1, x.text.replace(/[^\p{L}\p{N}]/gu, '').length))
    const all = share.reduce((a, b) => a + b, 0)
    let at = voice
    for (let n = i; n <= last; n++) {
      out[n].startSec = at
      at = n === last ? end : at + ((end - voice) * share[n - i]) / all
      out[n].endSec = last === i ? end : at
    }
  }
  return out
}

/**
 * How far a pause between two words said together is looked for: before where the recogniser parts them, and after.
 * Further after, since Whisper gives the quiet before a word to that word (main/whisper-parse). Measured in December
 * 2026 on the owner's news Short and on speech with known word starts, with three models: words start within
 * 40 ms of their sound on average, where the wider reaches before it took a word's own closures for a pause.
 */
const PAUSE_BACK_SEC = 0.12
const PAUSE_ON_SEC = 0.25
/** Quiet this long is a pause between two words; shorter is a consonant closing inside one (the t of "Twitch"). */
const PAUSE_SEC = 0.04
/** Past `PAUSE_BACK_SEC` it takes this much quiet, longer than any consonant closes for: the p of "appeal" is not a pause. */
const PAUSE_FAR_SEC = 0.1
/** How far either side a dip is looked for, where no pause parts them: further, and a word's own closures come in reach. */
const DIP_REACH_SEC = 0.06
/** How far the sound rises either side of a dip, within `DIP_SIDE_SEC`, for it to part two sounds rather than waver. */
const DIP_DB = 6
const DIP_SIDE_SEC = 0.05

/**
 * Two words the recogniser set back to back part where their sounds do, not where it guessed. A cut that keeps one
 * and drops the other then lands between them rather than in one. Measured on a take of the owner's (the news
 * Short, 8 December 2026), where Whisper's boundary was 0.1 to 0.15 s off and a cut on it clipped the word kept:
 *
 * - A pause between them, at least `PAUSE_SEC` of quiet in reach: the first ends where it starts
 *   and the second starts where it ends. "that. They're" set in the first word, with "They're" sounding from 39.60 after
 *   0.2 s of quiet; "like, who" with "who" from 32.37.
 * - Else the deepest dip, the sound falling `DIP_DB` and rising again, within `DIP_REACH_SEC`: they part in it.
 *   "Twitch- Twitch" set at 7.37 s: the first word's "ch" runs to 7.40, the sound falls to -58 dB before the second
 *   "T" at 7.42, and a cut before it opened the Short on a hiss that sounded like "Twitch" cut off. The first word's
 *   own closure before its "ch", at 7.27, dips only to -30 dB, though nearer. "it, but" set at 196.83, with "it,"
 *   running on to a dip at 196.98.
 * - Else (one held sound) they stay. Neither is left shorter than `minWordSec`, and a boundary with quiet on
 *   either side is left alone: snapping put it at a sound's edge, or a cut there already lands in quiet. It runs on words already snapped, so a recording listened to
 *   before can be parted again.
 */
export function partAtDips(words: Word[], env: Envelope, opts: SnapOptions = DEFAULT_SNAP): Word[] {
  if (env.db.length === 0 || env.hopSec <= 0) return words
  const { threshold } = levels(env)
  const hop = env.hopSec
  const frames = env.db.length
  const db = (f: number): number => env.db[Math.max(0, Math.min(frames - 1, f))]
  const quiet = (f: number): boolean => f >= 0 && f < frames && env.db[f] < threshold
  const pauseFrames = Math.max(1, Math.round(PAUSE_SEC / hop))
  const side = Math.max(1, Math.round(DIP_SIDE_SEC / hop))
  const rises = (f: number, dir: 1 | -1): boolean => {
    for (let k = 1; k <= side; k++) if (db(f + dir * k) - db(f) >= DIP_DB) return true
    return false
  }
  const out = words.map((w) => ({ ...w }))
  const order = out.map((_, i) => i).sort((a, b) => out[a].startSec - out[b].startSec)
  for (let k = 0; k + 1 < order.length; k++) {
    const w = out[order[k]]
    const next = out[order[k + 1]]
    if (w.source !== next.source || next.startSec - w.endSec > 0.03) continue
    const at = (w.endSec + next.startSec) / 2
    const f0 = Math.floor(at / hop)
    // Sound on one side of where they meet or none: it is at a sound's edge, where snapping put it, or in quiet.
    if (quiet(f0) || quiet(f0 - 1)) continue
    const fits = (end: number, start: number): boolean =>
      end - w.startSec >= opts.minWordSec - 1e-9 && next.endSec - start >= opts.minWordSec - 1e-9 && end <= start + 1e-9

    // Some of the first word's sound before a run of quiet, after the word before it ends.
    const before = k > 0 && out[order[k - 1]].source === w.source ? out[order[k - 1]].endSec : 0
    const saidBefore = (a: number): boolean => {
      for (let g = Math.max(0, Math.floor(before / hop)); g < Math.floor(a / hop); g++) if (!quiet(g)) return true
      return false
    }

    // A pause: the run of quiet nearest the boundary.
    // From where the quiet at the window's edge begins, if it is quiet there: a pause is measured whole.
    let lo = Math.max(0, Math.floor((at - PAUSE_BACK_SEC) / hop))
    while (lo > 0 && quiet(lo) && quiet(lo - 1)) lo--
    const hi = Math.min(frames - 1, Math.ceil((at + PAUSE_ON_SEC) / hop))
    let pause: { end: number; start: number; far: number } | null = null
    for (let f = lo; f <= hi; ) {
      if (!quiet(f)) {
        f++
        continue
      }
      let e = f
      while (e < frames && quiet(e)) e++
      const a = f * hop
      const b = e * hop
      // Quiet that ends before the next word does: a run that goes on over it is a pause after both. One that began
      // before the first word is fine: that word was set in the quiet ("like," at 31.82 to 32.48 s, said at 31.6).
      // A run over before the first word could be said is the pause in front of both, and so is one that began before
      // it with none of its sound ahead of it: "Hey" set from 0 s over the 0.8 s of quiet before a take begins.
      const front = a <= w.startSec + 1e-9 && !saidBefore(a)
      if (e - f >= pauseFrames && !front && b >= w.startSec + opts.minWordSec && b <= next.endSec - opts.minWordSec) {
        const far = at < a ? a - at : at > b ? at - b : 0
        const end = Math.max(w.startSec + opts.minWordSec, Math.min(a + opts.postRollSec, b))
        const start = Math.min(next.endSec - opts.minWordSec, Math.max(b - opts.preRollSec, end))
        const reach = at < a && (e - f) * hop >= PAUSE_FAR_SEC - 1e-9 ? PAUSE_ON_SEC : PAUSE_BACK_SEC
        if (far <= reach && fits(end, start) && (!pause || far < pause.far)) pause = { end, start, far }
      }
      f = e
    }
    if (pause) {
      w.endSec = pause.end
      next.startSec = pause.start
      continue
    }

    // A dip: the deepest, and of two as deep the nearer. A consonant closing inside a word dips too, but the sound
    // seldom falls as far there as between two words.
    const reach = Math.round(DIP_REACH_SEC / hop)
    let best = -1
    for (let f = Math.max(1, f0 - reach); f <= Math.min(frames - 2, f0 + reach); f++) {
      if (db(f) > db(f - 1) || db(f) > db(f + 1) || !rises(f, -1) || !rises(f, 1)) continue
      const t = (f + 0.5) * hop
      if (!fits(t, t)) continue
      const better =
        best < 0 ||
        db(f) < db(best) - 1e-6 ||
        (db(f) <= db(best) + 1e-6 && Math.abs(t - at) < Math.abs((best + 0.5) * hop - at) - 1e-9)
      if (better) best = f
    }
    if (best < 0) continue
    const t = (best + 0.5) * hop
    w.endSec = t
    next.startSec = t
  }
  return out
}

/** A breath, or the quiet and the click of lips before a line, shorter than this is left: it is not heard in a cut. */
const RUN_UP_SEC = 0.12
/** How far under the voice a word's own voiced sound may sit; a breath, unvoiced, is not it however loud. */
const VOICED_DB = 12
/** What is passed over sits this far under the voice, a click aside: anything louder may be a word. */
const BREATH_DB = 9
/** A click of lips or a tap, at any loudness, is no longer than this, all of them together. */
const LIP_SEC = 0.05
/** The longest a consonant runs before its vowel ("s" in "So", "Simply"). */
const CONSONANT_SEC = 0.25
/** How far past its end a word still sounding is followed, to the end of its last consonant. */
const TAIL_SEC = 0.35

/**
 * Words put past the breath before them, by the pitch of the sound.
 *
 * By loudness alone a breath is sound, so a line after a pause starts on the click of lips and the breath in: on a
 * take of the owner's (10 December 2026) nine lines of thirteen did, "If" from 160.08 when it is said at 161.37, and
 * each cut opened on it. A breath has no pitch and sits well under the voice. The word starts where the first
 * pitched, voice-loud sound does, back through the consonant in front of it to the quiet before that. When that
 * sound is past the word's own end, the word and the next were both said in it, and share it by their letters.
 * Nothing moves where what would be passed over has a pitch (music, a murmur) or is as loud as the voice.
 *
 * And a word whose last sound was still going where the recogniser's reach ended ("videos?", its "s" cut at 146.39
 * of 146.55) ends where that sound does.
 */
export function pastBreaths(
  words: Word[],
  env: Envelope,
  f0: ArrayLike<number>,
  opts: SnapOptions = DEFAULT_SNAP
): Word[] {
  if (env.db.length === 0 || env.hopSec <= 0 || f0.length === 0) return words
  const { threshold, speech } = levels(env)
  const hop = env.hopSec
  const frames = Math.min(env.db.length, f0.length)
  const db = (f: number): number => env.db[Math.max(0, Math.min(frames - 1, f))]
  const frameAt = (t: number): number => Math.max(0, Math.min(frames - 1, Math.floor(t / hop + 1e-6)))
  const lip = Math.round(LIP_SEC / hop)
  /** Three frames running as loud as a voice, two of them pitched. */
  const voice = (f: number): boolean => {
    let pitched = 0
    for (let k = 0; k < 3; k++) {
      if (f + k >= frames || db(f + k) < speech - VOICED_DB) return false
      if (f0[f + k] > 0) pitched++
    }
    return pitched >= 2
  }
  /**
   * Nothing in it that could be a word: unpitched where it sounds, and no louder than a breath but for a click's
   * length in all. More is the consonants of a word said without its vowel: the "to" of "about to quit", 0.08 s.
   */
  const breathOnly = (a: number, b: number): boolean => {
    let sounding = 0
    let pitched = 0
    let loudest = 0
    for (let f = a; f < b; f++) {
      if (db(f) >= speech - BREATH_DB && ++loudest > lip) return false
      if (db(f) < threshold) continue
      sounding++
      if (f0[f] > 0) pitched++
    }
    return pitched <= sounding * 0.2
  }

  const out = words.map((w) => ({ ...w }))
  const order = out.map((_, i) => i).sort((a, b) => out[a].startSec - out[b].startSec)
  order.forEach((at, k) => {
    const w = out[at]
    const after = k + 1 < order.length ? out[order[k + 1]] : null
    const next = after && after.source === w.source ? after : null
    const from = frameAt(w.startSec)
    // The voice, in the word or, when the word was set wholly on the breath, in the one after it.
    const own = frameAt(w.endSec)
    const last = next && next.startSec - w.endSec < opts.breathSec ? Math.max(own, frameAt(next.endSec)) : own
    let v = from
    while (v <= last && !voice(v)) v++
    if (v <= last) {
      // Back through the consonant in front of it to the quiet, or to the deepest dip where a breath runs into it.
      const furthest = Math.max(from, v - Math.round(CONSONANT_SEC / hop))
      let s = v
      while (s > furthest && db(s - 1) >= threshold) s--
      if (s === furthest && s > from) {
        let dip = s
        for (let f = s; f < v; f++) if (db(f) < db(dip)) dip = f
        s = dip + 1
      }
      const start = s * hop - opts.preRollSec
      // Only after a pause longer than a consonant: in "or form" the f, as faint as a breath, is all there is between.
      const before = k > 0 ? out[order[k - 1]] : null
      const pause = before && before.source === w.source ? start - before.endSec : Infinity
      if (start - w.startSec >= RUN_UP_SEC && pause >= CONSONANT_SEC && breathOnly(from, s)) {
        if (next && v > own) {
          const letters = (x: Word): number => x.text.replace(/[^\p{L}\p{N}]/gu, '').length
          const share = letters(w) / Math.max(1, letters(w) + letters(next))
          const part = Math.max(opts.minWordSec, (next.endSec - start) * share)
          if (letters(w) === 0) {
            // A dash the recogniser wrote for the breath is not said: it stays there, and all the sound is the word's.
            if (start <= next.endSec - opts.minWordSec) next.startSec = Math.max(next.startSec, start)
          } else if (start + part <= next.endSec - opts.minWordSec) {
            w.startSec = start
            w.endSec = start + part
            next.startSec = w.endSec
          }
        } else if (start <= w.endSec - opts.minWordSec) w.startSec = start
      }
    }

    // Still sounding where the word was ended, with quiet or a pause before the next: on to where the sound stops.
    const room = next ? next.startSec - w.endSec : Infinity
    if (room >= opts.breathSec / 2) {
      const sounding = frameAt(w.endSec - opts.postRollSec - hop / 2)
      if (db(sounding) >= threshold) {
        const limit = frameAt(Math.min(next ? next.startSec - opts.preRollSec : Infinity, w.endSec + TAIL_SEC))
        let f = sounding
        while (f < limit && db(f) >= threshold) f++
        // Only to a stop: sound that goes on past that is not this word's last consonant.
        if (db(f) < threshold || f < limit) {
          const end = Math.min(f * hop + opts.postRollSec, next ? next.startSec : Infinity)
          if (end > w.endSec) w.endSec = end
        }
      }
    }
  })
  return out
}

/**
 * A word the recogniser stretched over the quiet after it, where the recording never goes quiet to show it (a
 * game's sound under a streamer, music under a singer): "window." heard as 173.26 to 178.23 s at the end of a line
 * said in under a second, so a clip ending on it runs on for four seconds of play. A word held far longer than its
 * letters could take (three times over, and past 1.5 s) ends where saying it would; a word held on purpose, a
 * preacher's "Goood", stays.
 */
export function unstretch<W extends { text: string; startSec: number; endSec: number }>(words: W[]): W[] {
  return words.map((w) => {
    const letters = w.text.replace(/[^\p{L}\p{N}]/gu, '').length
    const said = Math.max(0.45, 0.11 * letters + 0.25)
    const held = w.endSec - w.startSec
    return held > 1.5 && held > said * 3 ? { ...w, endSec: w.startSec + said } : w
  })
}
