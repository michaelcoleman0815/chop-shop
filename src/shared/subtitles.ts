import { presetById } from './caption-presets'
import { captionedWords, type Resolved } from './edit/resolve'
import type { CaptionSpec } from './edit/schema'
import { isFiller } from './fillers'
import { fontInfo, fontString, graphicBands, OPEN_SEC, SEAM_FRAC, splitSits, type MotionScene } from './motion'
import type { CaptionStyle, TranscriptWord } from './types'
import { groupWords } from './words'

/**
 * Burned-in captions as the export draws them, for the export and the editor
 * alike. The export writes them into an ASS file that libass draws
 * (main/captions); the editor's preview draws the same cues on a canvas, laid
 * out here by libass's own rules at the export's size, so a caption is the
 * same size in the same place in both.
 *
 * libass's rules, as followed here:
 * - A style's font size is the face's cell, its Windows ascent plus descent
 *   (OS/2 usWinAscent and usWinDescent), not its em. A line is a cell tall.
 * - The foot of the last line sits MarginV above the foot of the frame, and
 *   a line is centred between the side margins on its advance.
 * - A line too wide for the margins breaks at the space before the word that
 *   reaches them, then the breaks even out with the top line the wider.
 * - The word being said is scaled from its pen on the baseline, which makes
 *   its line's cell taller too.
 * - A boxed style draws a box around each glyph's cell, the outline width
 *   out on every side; the boxes join into one along a line.
 * - The shadow is the text with its outline (or its box) moved down and
 *   right, in 61% black (in the box's colour for a boxed style).
 * - Pairs of letters are not kerned: the ffmpeg builds the app runs on
 *   (6.0, 6.1 and 7.0) all set a line with each glyph's own advance.
 * - Bold on a face of one weight is drawn a 64th of the em wider and taller,
 *   growing right and up, with the advance unchanged.
 */

/** Where each caption position puts the foot of its line, as a share of the frame's height. */
export const POSITION_FRAC: Record<CaptionSpec['position'], number> = {
  top: 0.22,
  middle: 0.52,
  chest: 0.66,
  // Clear of what Shorts, Reels and TikTok lay over the foot of the frame (the title, the channel, the
  // buttons), which covers the lowest fifth; the most-watched podcast clips set their captions' foot here.
  bottom: 0.78
}

/**
 * Where captions stand on a wide frame: low, as long-form subtitles stand, clear of the player's controls
 * (the safe area's bottom tenth), and never higher than that: a Short's chest height, or the middle, would put them
 * over a seated speaker.
 */
export const WIDE_POSITION_FRAC: Record<CaptionSpec['position'], number> = {
  top: 0.14,
  middle: 0.88,
  chest: 0.88,
  bottom: 0.88
}

/**
 * A wide frame's captions against a Short's, both sized by the frame's height: long-form subtitles are a
 * smaller share of the picture, read from further off on a bigger screen. Sora's 70 is 52 on a 1080 high frame.
 */
export const WIDE_CAPTION_SCALE = 0.75

/**
 * The caption look for a spec, sized for the frame being rendered, in the brand's colours when there is one.
 * Given the frame's height, a wide frame gets long-form captions: sized by its height rather than its width
 * (sized by width, a 1920 wide frame set them at 1.8 times a Short's, 124 px on a 1080 px picture), low in the
 * frame, with a thinner edge, and still: the word being said is not picked out in another colour.
 */
export function captionStyleFor(
  spec: CaptionSpec,
  width: number,
  colors: { text: string; accent: string } | null = null,
  height?: number
): CaptionStyle {
  const base = presetById(spec.preset).style
  const wide = height !== undefined && width > height * 1.2
  const scale = (wide ? (height / 1080) * WIDE_CAPTION_SCALE : width / 1080) * (spec.size ?? 1)
  const style: CaptionStyle = {
    ...base,
    // The brand's colours; a plain look keeps every word in the text colour, rather than painting each
    // one in the accent as it is said.
    // A look that colours by voice keeps its colours: they say who is talking.
    ...(colors && !base.otherColor && !spec.otherColor
      ? {
          textColor: colors.text,
          activeColor: base.plain || base.steady ? colors.text : colors.accent,
          // A look that marks the words leant on marks them in the brand's accent.
          ...(base.keyColor && !base.ownKey ? { keyColor: colors.accent } : {})
        }
      : {}),
    // The other voices in a colour of the edit's own choosing.
    ...(spec.otherColor ? { otherColor: spec.otherColor } : {}),
    wordsPerGroup: spec.wordsPerScreen,
    uppercase: spec.uppercase || base.uppercase,
    positionFrac: wide ? WIDE_POSITION_FRAC[spec.position] : (base.positions?.[spec.position] ?? POSITION_FRAC[spec.position]),
    fontSizePx: Math.max(8, Math.round(base.fontSizePx * scale)),
    // A look with no outline has none, rather than a pixel of black round thin letters; a plate keeps its padding.
    outlinePx: base.outlinePx > 0 || base.boxColor ? Math.max(1, Math.round(base.outlinePx * scale)) : 0,
    shadowPx: Math.round(base.shadowPx * scale),
    second: base.second
      ? {
          ...base.second,
          fontSizePx: Math.max(8, Math.round(base.second.fontSizePx * scale)),
          gapPx: Math.round(base.second.gapPx * scale)
        }
      : base.second
  }
  if (!wide) return style
  // Long-form: still lines, the word being said in the words' own colour, and a thinner edge.
  const text = style.textColor
  const still = { ...style, activeColor: text, activeScale: 1, steady: true }
  if (base.measured) return { ...still, ...measuredWide(base, base.measured, spec, height ?? 1080) }
  return {
    ...still,
    outlinePx: style.outlinePx > 0 ? Math.max(1, Math.round(style.outlinePx * 0.6)) : 0
  }
}

/**
 * A look taken from a channel's own long-form, on a wide frame: its capitals as tall as theirs, its baseline where
 * theirs sits, and its outline as thick against the capitals (CaptionStyle.measured). libass sizes a face by its
 * Windows ascent and descent together, so the size is the capitals' height over the face's cap share of that.
 * Only the top stays the long-form's own place.
 */
function measuredWide(
  base: CaptionStyle,
  measured: NonNullable<CaptionStyle['measured']>,
  spec: CaptionSpec,
  height: number
): Pick<CaptionStyle, 'fontSizePx' | 'positionFrac' | 'outlinePx' | 'shadowPx'> {
  const face = fontInfo(base.fontFamily)
  const cap = measured.cap * height * (spec.size ?? 1)
  const size = Math.max(8, Math.round((cap * (face.winAscent + face.winDescent)) / face.cap))
  // libass stands a bottom line's box on the margin, and the box runs the face's descent below the baseline.
  const descent = (size * face.winDescent) / (face.winAscent + face.winDescent) / height
  return {
    fontSizePx: size,
    positionFrac: spec.position === 'top' ? WIDE_POSITION_FRAC.top : measured.foot + descent,
    outlinePx: base.outlinePx > 0 ? Math.max(1, Math.round(cap * measured.outlineOfCap)) : 0,
    shadowPx: Math.round((base.shadowPx * cap) / (base.fontSizePx * (face.cap / (face.winAscent + face.winDescent))))
  }
}

/**
 * The words the subtitles show: every captioned word but those said while a
 * card holds the screen (an end card, a title quoting the speech), as drawn
 * captions wait for them too. The same object when nothing is left out.
 */
export function subtitleWords(
  cut: { beats: { id: string; treatment: { captions?: boolean } }[]; captions?: CaptionSpec },
  resolved: Resolved,
  scene: {
    items: Pick<MotionScene['items'][number], 'start' | 'end' | 'covers' | 'band' | 'bands'>[]
    frame?: { width: number; height: number }
  }
): Resolved {
  // What covers the screen is the graphic's own say: a full-frame map holds the captions, a map inset does not.
  const cards = scene.items.filter((i) => i.covers === 'card')
  // A graphic across the picture where the subtitles sit (a keyword pop, a title over the chest) holds them
  // too, while it is up, unless they drop below it (captionsUnder).
  const own = cut.captions && scene.frame ? subtitleBand(cut.captions, scene.frame) : null
  const across = own ? graphicBands(scene.items).filter((b) => b.top < own.bottom && b.bottom > own.top) : []
  const under = across.length ? captionsUnder(cut, resolved.words, scene) : new Map<string, number>()
  const during = (w: { outStart: number; outEnd: number }, c: { start: number; end: number }) => w.outEnd > c.start && w.outStart < c.end
  // A sentence's capital is read from every word said, before any are left out: a bite after one hidden under
  // a cutaway ("…their Muslim neighbors." then "politicians on") still starts its sentence.
  const cased = new Map(
    sentenceStarts(resolved.words)
      .filter((w, i) => w !== resolved.words[i])
      .map((w) => [w.id, w.text])
  )
  // Beats whose captions are off are left out too.
  const words = captionedWords(cut, resolved)
    .words.filter((w) => !cards.some((c) => during(w, c)) && (under.has(w.id) || !across.some((c) => during(w, c))))
    .map((w) => (cased.has(w.id) ? { ...w, text: cased.get(w.id) as string } : w))
  return words.length === resolved.words.length && cased.size === 0 ? resolved : { ...resolved, words }
}

/**
 * How far under a graphic a caption's foot drops, in its look's size: one line's foot where Lecrae's Shorts set
 * it, measured (its top 1.5 sizes under the band), and room still for a page that wraps to two lines.
 */
const UNDER_SIZES = 2.34

/** The lowest a caption's foot drops to, as a share of the frame's height: lower, it would sit under a feed's buttons. */
const LOWEST_FOOT = 0.9

/**
 * The words said while a graphic sits across the subtitles (a title held over the chest, a keyword pop), by id,
 * with where their caption's foot drops to instead, as a share of the frame's height: below the graphic, as
 * Lecrae's Shorts drop theirs under the title while it is up. A graphic with no room under it leaves its words
 * out of this, and subtitleWords holds them until it is gone.
 */
export function captionsUnder(
  cut: { captions?: CaptionSpec },
  words: { id: string; outStart: number; outEnd: number }[],
  scene: { items: Pick<MotionScene['items'][number], 'start' | 'end' | 'band' | 'bands'>[]; frame?: { width: number; height: number } }
): Map<string, number> {
  const out = new Map<string, number>()
  if (!cut.captions || !scene.frame) return out
  const own = subtitleBand(cut.captions, scene.frame)
  const size = captionStyleFor(cut.captions, scene.frame.width, null, scene.frame.height).fontSizePx
  for (const band of graphicBands(scene.items)) {
    if (band.top >= own.bottom || band.bottom <= own.top) continue
    const foot = (band.bottom + size * UNDER_SIZES) / scene.frame.height
    if (foot > LOWEST_FOOT) continue
    for (const w of words) {
      if (w.outEnd > band.start && w.outStart < band.end) out.set(w.id, Math.max(out.get(w.id) ?? 0, foot))
    }
  }
  return out
}

/**
 * Where words' burned-in captions sit instead of the look's own height, by id, as shares of the frame's height
 * for the caption's foot: on a split's seam (captionSeams), or under a graphic across them (captionsUnder).
 */
export function captionSits(
  cut: Parameters<typeof captionSeams>[0] & { captions?: CaptionSpec },
  words: { id: string; beat: string; outStart: number; outEnd: number }[],
  scene: Parameters<typeof captionsUnder>[2] & { faces?: Parameters<typeof splitSits>[2] }
): Map<string, number> {
  return new Map([...captionSeams(cut, words, scene.faces), ...captionsUnder(cut, words, scene)])
}

/**
 * The stretch of the frame's height a caption look's lines take, in pixels: from two lines over its foot (a
 * landed line's bigger face, a second tier) to a little under it, for what keeps out of the subtitles' way.
 */
export function subtitleBand(spec: CaptionSpec, frame: { width: number; height: number }): { top: number; bottom: number } {
  const style = captionStyleFor(spec, frame.width, null, frame.height)
  const foot = style.positionFrac * frame.height
  const second = style.second ? style.second.fontSizePx * 1.2 + style.second.gapPx : 0
  return { top: foot - style.fontSizePx * (style.keyScale ?? 1) * 2.4 - second, bottom: foot + style.fontSizePx * 0.3 }
}

/** The words a caption shows, in output time, with the ones the spec marks key (CaptionSpec.keys) marked. */
export function shownWords(
  words: { id: string; text: string; outStart: number; outEnd: number }[],
  spec: Pick<CaptionSpec, 'keys'>,
  /** Every word the edit plays, shown or not: a word followed by one not shown clears as it ends (until). */
  all: { id: string }[] = words,
  /** Where some words' captions sit instead of the look's own height, by id (captionSeams). */
  sits: Map<string, number> = new Map(),
  /** Who says each word, by id, where speakers are told apart (wordSpeakers): the rest are marked other. */
  speakers: Map<string, number> = new Map()
): TranscriptWord[] {
  const keys = new Set(spec.keys ?? [])
  const shown = new Set(words.map((w) => w.id))
  // The voice heard most among the words shown; the others are marked, for a look that sets them apart.
  const heard = new Map<number, number>()
  for (const w of words) {
    const s = speakers.get(w.id)
    if (s !== undefined) heard.set(s, (heard.get(s) ?? 0) + 1)
  }
  const main = heard.size > 1 ? [...heard.entries()].sort((a, b) => b[1] - a[1])[0][0] : null
  const at = new Map(all.map((w, i) => [w.id, i]))
  return words.map((w) => {
    const i = at.get(w.id)
    const next = i === undefined ? undefined : all[i + 1]
    return {
      text: w.text,
      startSec: w.outStart,
      endSec: w.outEnd,
      ...(keys.has(w.id) ? { key: true } : {}),
      // A card or a beat without captions may start before its first word does: the caption ends with its word.
      ...(next && !shown.has(next.id) ? { until: w.outEnd } : {}),
      ...(sits.has(w.id) ? { at: sits.get(w.id) } : {}),
      ...(main !== null && speakers.has(w.id) && speakers.get(w.id) !== main ? { other: true } : {})
    }
  })
}

/** How far after a cut a word may start and still have its caption come up with the new shot, and how far before. */
const AFTER_CUT_SEC = 0.09
const BEFORE_CUT_SEC = 0.04

/**
 * The words with each caption that comes up within a blink of a cut coming up on it, as an editor sets them: the last
 * word of a line was held a frame to four into the next shot, and read as a flicker (the owner's news Short, 9
 * December 2026). `cuts` are the output times the picture cuts at (edit/slide pictureCuts).
 */
export function onPictureCuts(words: TranscriptWord[], cuts: readonly number[], fps: number): TranscriptWord[] {
  if (cuts.length === 0) return words
  const out = [...words]
  for (const c of cuts) {
    // Half a frame before the new shot's first one: the files' times are in hundredths, which may fall after it.
    const at = Math.max(0, (Math.round(c * fps) - 0.5) / fps)
    const i = out.findIndex((w) => w.startSec >= at - BEFORE_CUT_SEC)
    if (i < 0 || out[i].startSec > at + AFTER_CUT_SEC || out[i].endSec <= at) {
      // No word comes up with the new shot: one said before the cut and held over the pause clears on it, rather
      // than hanging into the next shot ("healed." over the pastor's face on the owner's church reel, 13 December 2026).
      let k = out.length - 1
      while (k >= 0 && out[k].startSec >= at) k--
      // Its own end may be the cut itself, half a frame past the new shot's first.
      if (k >= 0 && out[k].endSec <= at + 1 / fps)
        out[k] = {
          ...out[k],
          endSec: Math.min(out[k].endSec, at),
          ...((out[k].until ?? Infinity) > at ? { until: at, cutAfter: true } : {})
        }
      continue
    }
    out[i] = { ...out[i], startSec: at }
    // The word before ends by then, however long it was drawn out.
    if (i > 0 && out[i - 1].endSec > at) out[i - 1] = { ...out[i - 1], endSec: Math.max(out[i - 1].startSec, at) }
  }
  return out
}

/** Who says each word, by id, for the words whose speaker is known: for shownWords. */
export function wordSpeakers(words: { id: string; speaker?: number }[]): Map<string, number> {
  return new Map(words.filter((w) => w.speaker !== undefined).map((w) => [w.id, w.speaker as number]))
}

/**
 * A word's colour in a caption, outside its key colour: the active one picked out, else its voice's. A look
 * that colours by voice (otherColor) picks out no word: the colour says who is talking.
 */
export function voiceColor(w: Pick<TranscriptWord, 'other'>, active: boolean, style: CaptionStyle): string {
  if (active && style.activeColor !== style.textColor && !style.otherColor) return style.activeColor
  return w.other && style.otherColor ? style.otherColor : style.textColor
}

/**
 * Where a caption sits over a split (a cutaway above or below the speaker): on the seam, its foot just above
 * the line, as Impaulsive and The Diary of a CEO set theirs, rather than over the middle of either picture.
 */
export { SEAM_FRAC }

/** The words said over a split or a cutaway filling the frame, by id, with where their captions sit (splitSits): for shownWords. */
export function captionSeams(
  cut: Parameters<typeof splitSits>[0],
  words: Parameters<typeof splitSits>[1],
  faces?: Parameters<typeof splitSits>[2]
): Map<string, number> {
  return splitSits(cut, words, faces)
}

/** One subtitle event: a group of words on screen while one of them is said. */
export interface SubtitleCue {
  /** Output seconds. */
  start: number
  end: number
  words: TranscriptWord[]
  /** The word being said, by its place in the group. */
  active: number
}

/**
 * The events the subtitles are made of: one per word, showing its whole
 * group with that word picked out, and held until the next word starts so the
 * line never flickers off between words.
 */
/** Names that keep their capital wherever they fall: a plain caption still writes God, not god. */
const KEEPS_CAPITAL = /^(I|I'm|I'll|I've|I'd|God|God's|Jesus|Jesus'|Christ|Lord|Lord's|Holy|Spirit|Father|Bible|Amen)$/

/**
 * The names of God a lower-case look still writes with their capital, as Whisper wrote them: "oh my God" on a church
 * reel in the owner's split look (13 December 2026). "I" stays lower case there, as the owner's own Shorts have it.
 */
const SACRED_NAME = /^(God|God's|Jesus|Jesus'|Christ|Lord|Lord's|Holy|Spirit|Father|Bible)$/

/** A word in lower case, but for a name of God. */
function lowered(text: string): string {
  const bare = text.trim().replace(/^["'“”‘’(«\[]+/, '').replace(/[.,!?;:"“”’)»\]…—-]+$/, '')
  return SACRED_NAME.test(bare) ? text : text.toLowerCase()
}

/**
 * The words as a plain caption shows them, one at a time (the church's own clips): no punctuation hanging
 * off a word ("And," is "and"), and a capital only where the word has one, not where a sentence began.
 */
export function plainWords<T extends { text: string }>(words: T[]): T[] {
  const bareOf = (text: string): string => text.trim().replace(/^["'“”‘’(«\[]+/, '').replace(/[.,!?;:"“”’)»\]…—-]+$/, '')
  const starts = (i: number): boolean => i === 0 || /[.!?…]["'”’)]*$/.test(words[i - 1].text.trim())
  // A word written with a capital where no sentence starts is a name ("Google said" after "a Pixel from Google"):
  // it keeps its capital at a sentence's start too.
  const names = new Set(words.flatMap((w, i) => (!starts(i) && /^[A-Z]/.test(bareOf(w.text)) ? [bareOf(w.text)] : [])))
  return words.map((w, i) => {
    const bare = bareOf(w.text)
    if (!bare) return w
    const lower = starts(i) && /^[A-Z][a-z]/.test(bare) && !KEEPS_CAPITAL.test(bare) && !names.has(bare)
    return { ...w, text: lower ? bare[0].toLowerCase() + bare.slice(1) : bare }
  })
}

/**
 * The words with a capital where the cut starts a sentence: a bite cut in after one that ended ("right now." then
 * "a lot of the crazy stuff") reads "A lot", as the creators' cold opens caption it. Only an all-lower-case word
 * is touched, so "iPhone" stays as it is, and only in words written in sentences: a transcript with no full stops
 * is left as it was heard. Read from every word the cut says (subtitleWords), before any are held under a card: a
 * word after hidden ones is not a sentence's start because the hidden ones are gone.
 */
export function sentenceStarts<T extends { text: string }>(words: T[]): T[] {
  if (!words.some((w) => /[.!?]["'”’)]*$/.test(w.text.trim()))) return words
  return words.map((w, i) => {
    const starts = i === 0 || /[.!?…]["'”’)]*$/.test(words[i - 1].text.trim())
    if (!starts || !/^[a-z][^A-Z]*$/.test(w.text.trim())) return w
    const t = w.text.trim()
    return { ...w, text: t[0].toUpperCase() + t.slice(1) }
  })
}

export function subtitleCues(words: TranscriptWord[], perGroup: number, plain = false, build = false, exact = false): SubtitleCue[] {
  // A plain caption shows words, never a dash or a stray mark Whisper wrote at a turn.
  if (plain) words = words.filter((w) => SAYS.test(w.text))
  if (build) return buildCues(words, perGroup, plain)
  if (plain) words = plainWords(words)
  return cuesOf(groupWords(words, perGroup, exact))
}

/** A pause between words this long or shorter keeps the caption up: the next one replaces it, with no blink. */
export const CAPTION_JOIN_SEC = 1.2

/** How long a caption stays after its last word when a longer pause follows, before the screen clears. */
export const CAPTION_HOLD_SEC = 0.6

/** The least time a caption is up, so a word said in a blink ("a" in "just a second", 25 ms) can be seen. */
const LEAST_CUE_SEC = 0.08

/**
 * The cues of groups of words: one per word, each up from when it is said until the next word starts, so a
 * caption never blinks off between words, or between one group and the next. Only a real pause, longer than
 * CAPTION_JOIN_SEC, clears the screen, CAPTION_HOLD_SEC after the last word.
 *
 * Two are never up at once: libass stacks captions that overlap, so a word after one held for LEAST_CUE_SEC was
 * drawn a line higher ("second." and "longtime" on the owner's news Short, 9 December 2026). The next one
 * waits instead, for a few hundredths of a second.
 */
function cuesOf(groups: TranscriptWord[][]): SubtitleCue[] {
  const cues: SubtitleCue[] = []
  let free = 0
  groups.forEach((group, g) => {
    const after = groups[g + 1]?.[0]
    for (let i = 0; i < group.length; i++) {
      const word = group[i]
      const next = i < group.length - 1 ? group[i + 1] : after
      const held = !next
        ? word.endSec + CAPTION_HOLD_SEC
        : next.startSec - word.endSec <= CAPTION_JOIN_SEC
          ? next.startSec
          : word.endSec + CAPTION_HOLD_SEC
      // Never on into a card or a beat without captions. A cut in the middle of a phrase is neither: "this is my
      // last" went out at the cut and came back for "sunrise." a fifth of a second later (a sermon clip, 28 December 2026).
      const until = word.cutAfter && i < group.length - 1 ? Infinity : (word.until ?? Infinity)
      const end = Math.min(held, Math.max(until, word.endSec))
      const start = Math.max(word.startSec, free)
      free = Math.max(end, start + LEAST_CUE_SEC)
      cues.push({ start, end: free, words: group, active: i })
    }
  })
  return cues
}

/** A word with something in it to say: a letter or a digit. */
const SAYS = /[\p{L}\p{N}]/u

/** How long a built sentence stays up after its last word before a pause clears it (CAPTION_HOLD_SEC). */
export const BUILD_HOLD_SEC = 0.6

/**
 * A built caption's groups (CaptionStyle.build): a sentence, or as much of one as fits, broken where the
 * speaker breaks it: at its end, at a pause, and at a comma once the lines have some words on them. Read
 * with the punctuation still on, then shown without it when the look is plain.
 */
export function buildGroups<T extends TranscriptWord>(words: T[], perGroup: number): T[][] {
  const groups: T[][] = []
  let current: T[] = []
  const most = Math.max(1, perGroup)
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    current.push(w)
    const text = w.text.trim()
    const next = words[i + 1]
    const gap = next ? next.startSec - w.endSec : 0
    const ends = /[.!?…]["'”’)\]]*$/.test(text)
    const pause = /[,;:—–-]["'”’)\]]*$/.test(text) && current.length >= Math.ceil(most * 0.6)
    if (current.length >= most || ends || pause || gap > 0.6 || !next) {
      groups.push(current)
      current = []
    }
  }
  return groups
}

/** A built caption's cues: each word from when it is said, its group whole behind it, held at the end. */
function buildCues(words: TranscriptWord[], perGroup: number, plain: boolean): SubtitleCue[] {
  const shown = plain ? plainWords(words) : words
  const at = new Map(words.map((w, i) => [w, i]))
  return cuesOf(buildGroups(words, perGroup).map((g) => g.map((w) => shown[at.get(w) as number])))
}

/**
 * A landed line's groups (CaptionStyle.keyFont): a few words at a time, except that a run of key words
 * finishes the screen it starts on, so the line it lands is whole: "He still sits down." is one screen.
 */
export function landedGroups<T extends TranscriptWord>(words: T[], perGroup: number): T[][] {
  const groups: T[][] = []
  let current: T[] = []
  const most = Math.max(1, perGroup)
  const ends = (w: T): boolean => /[.!?…]["'”’)\]]*$/.test(w.text.trim())
  // A landed line starts at most two words before its key run, never across a sentence's end or a pause,
  // and the count never breaks it from there to the run's last word.
  const leads = new Set<number>()
  const landing = new Set<number>()
  for (let s = 0; s < words.length; s++) {
    if (!words[s].key || (s > 0 && words[s - 1].key)) continue
    let lead = s
    while (lead > s - 2 && lead > 0 && !ends(words[lead - 1]) && words[lead].startSec - words[lead - 1].endSec <= 0.6) lead--
    let last = s
    while (last + 1 < words.length && words[last + 1].key) last++
    leads.add(lead)
    for (let k = lead; k <= last; k++) landing.add(k)
  }
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (leads.has(i) && current.length > 0) {
      groups.push(current)
      current = []
    }
    current.push(w)
    const next = words[i + 1]
    const gap = next ? next.startSec - w.endSec : 0
    const landed = !!w.key && !next?.key
    const full = current.length >= most && !landing.has(i)
    if (ends(w) || gap > 0.6 || landed || full || current.length >= most + 3 || !next) {
      groups.push(current)
      current = []
    }
  }
  return groups
}

/**
 * Groups as a bare look shows them: each group grouped by its punctuation first, then its last word's comma,
 * full stop, colon or semicolon taken off, and a comma inside it too. A question or exclamation mark stays.
 *
 * Off too go the marks only a transcript has a use for: the dash after a word broken off, and a quote mark whose
 * partner is on another page. A word at a time they stood alone, and the owner's news Short opened on
 * "twitch-" and said 'gamers"' (9 December 2026). With `stops` those go and the comma and full stop stay.
 */
export function bareGroups(groups: TranscriptWord[][], stops = false): TranscriptWord[][] {
  // What someone said, begun after a comma: with its quote mark off, its capital stands in the middle of the line
  // ('I said, "The next report'). Only a word that is never a name.
  const all = groups.flat()
  const midLine = new Set(all.filter((w, i) => i > 0 && /,$/.test(all[i - 1].text.trim()) && OPENS_QUOTE.test(w.text.trim())))
  const bare = (text: string, last: boolean, quoted: boolean): string => {
    const own = (quoted ? text : text.replace(/["“”]/g, '')).replace(/[-–—]+$/, '')
    if (stops) return own || text
    const t = own.replace(last ? /[.,;:…]+(["'”’)]*)$/ : /,+(["'”’)]*)$/, '$1')
    return t || text
  }
  return groups.map((g) => {
    const marks = g.reduce((n, w) => n + (w.text.match(/["“”]/g)?.length ?? 0), 0)
    return g.map((w, i) => {
      const quoted = marks > 0 && marks % 2 === 0
      const text = bare(w.text, i === g.length - 1, quoted)
      return { ...w, text: !quoted && midLine.has(w) ? text.toLowerCase() : text }
    })
  })
}

/** A quote's first word that is never a name, its mark still on it. */
const OPENS_QUOTE =
  /^["“](The|A|An|This|That|These|Those|There|What|Where|When|Why|How|Who|You|You're|We|We're|He|She|It|It's|They|If|Do|Don't|Did|Are|Is|My|Your|No|Yes|Well|So|And|But|Not)[,.!?]?$/

/** Whether a cue is set as a landed line: big, in the key face, its key words on their own line. */
export function landsLine(cue: SubtitleCue, style: Pick<CaptionStyle, 'keyFont'>): boolean {
  return !!style.keyFont && cue.words.some((w) => w.key)
}

/** The cues of a caption look, as the export burns them and the preview draws them. */
export function styleCues(
  words: TranscriptWord[],
  style: Pick<CaptionStyle, 'wordsPerGroup' | 'plain' | 'build' | 'keyFont' | 'lowercase' | 'bare' | 'stops' | 'exact'>
): SubtitleCue[] {
  // Words only: never a dash or a stray mark Whisper wrote at a turn, whatever the look.
  // A bare look leaves "um" and "uh" unsaid as well, as someone typing their own captions does.
  const spoken = words.filter((w) => SAYS.test(w.text) && !(style.bare && isFiller(w.text)))
  const said = style.lowercase ? spoken.map((w) => ({ ...w, text: lowered(w.text) })) : spoken
  const cues =
    style.bare && !style.keyFont && !style.plain && !style.build
      ? cuesOf(bareGroups(groupWords(said, style.wordsPerGroup, style.exact === true), style.stops === true))
      : !style.keyFont
        ? subtitleCues(said, style.wordsPerGroup, style.plain === true, style.build === true, style.exact === true)
        : cuesOf(landedGroups(style.plain ? plainWords(said) : said, style.wordsPerGroup))
  // Up from the first frame when the first word is said that soon (OPEN_SEC).
  const first = cues[0]
  if (first && first.start > 0 && first.start <= OPEN_SEC) cues[0] = { ...first, start: 0 }
  return cues
}

/** The size a landed line is set at: the key face at its scale, smaller where its longest word would not fit. */
export function landedFontPx(words: string[], style: CaptionStyle, frameWidth: number): number {
  const big = Math.round(style.fontSizePx * (style.keyScale ?? 1.8))
  return fitFontPx(words, { ...style, fontSizePx: big, activeScale: 1 }, frameWidth)
}

/** A time as the ASS file holds it: whole hundredths of a second. */
function hundredths(sec: number): number {
  return Math.round(Math.max(0, sec) * 100)
}

/** The cue on screen at a moment of output time, as libass picks it from the file: from its start, up to its end. */
export function subtitleAt(cues: SubtitleCue[], t: number): SubtitleCue | null {
  const at = t * 100
  return cues.find((c) => at >= hundredths(c.start) && at < hundredths(c.end)) ?? null
}

/** What laying out text needs from a canvas: its font, and the advance and ink of a string in it. */
export interface TextMeasurer {
  font: string
  /** Set to 'none' where the canvas has it, as libass does not kern. */
  fontKerning?: string
  measureText(text: string): {
    width: number
    actualBoundingBoxLeft: number
    actualBoundingBoxRight: number
    actualBoundingBoxAscent: number
    actualBoundingBoxDescent: number
  }
}

/** A word, or the space after one, in one look. Frame pixels. */
export interface SubtitleRun {
  text: string
  /** Where its pen starts on the line's baseline. */
  x: number
  /** Its advance. */
  width: number
  font: string
  color: string
  /** Its cell above and below the baseline, as libass measures a line. */
  ascent: number
  descent: number
  /** How far its ink reaches from the pen: left, right, up and down. */
  ink: { left: number; right: number; up: number; down: number }
  /** A word of a built caption not said yet: it keeps its place on the line and draws nothing. */
  hidden?: boolean
  /** Pixels added after each letter, as libass's Spacing adds them (CaptionStyle.tracking). */
  spacing?: number
}

export interface SubtitleLine {
  baseline: number
  runs: SubtitleRun[]
}

/** The lines of one style: the caption, or the small line under a big word. */
export interface SubtitleBlock {
  lines: SubtitleLine[]
  outlineColor: string
  outlinePx: number
  shadowPx: number
  /** The plate's colour, for a boxed style. */
  box: string | null
  /** libass's bold for a face of one weight: each glyph this much wider, in pixels. */
  embolden: number
}

export interface SubtitleLayout {
  blocks: SubtitleBlock[]
  /** Everything drawn, outline, box and shadow included, in frame pixels. */
  bounds: { x: number; y: number; w: number; h: number }
}

/** The shadow's colour without a box: ASS's &H64000000, black at 155/255. */
export const SHADOW_ALPHA = 155 / 255

interface Look {
  family: string
  /** The cell, in pixels: what the style calls its font size. */
  size: number
  outlineColor: string
  outlinePx: number
  shadowPx: number
  bold: boolean
  italic: boolean
  box: string | null
  /** Letters set closer (negative) or further apart, in ems of each word's own size (CaptionStyle.tracking). */
  tracking?: number
}

interface Piece {
  text: string
  color: string
  scale: number
  /** Set in another face at its own size, as a key word in the editorial look (CaptionStyle.keyFace). */
  face?: { family: string; size: number }
  hidden?: boolean
  /** Starts a line of its own, as \N does in the export. */
  breakBefore?: boolean
}

/**
 * Lays a cue out at the frame's size, as libass draws it from buildAss's file.
 * `measure` is any canvas context with the bundled faces loaded.
 */
export function layoutSubtitle(
  cue: SubtitleCue,
  style: CaptionStyle,
  frame: { width: number; height: number },
  measure: TextMeasurer
): SubtitleLayout {
  const marginX = captionMarginX(style, frame.width)
  // A word set to sit elsewhere (on a split's seam) moves its caption there, as the export moves it.
  const marginV = Math.round(frame.height * (1 - (cue.words[cue.active]?.at ?? style.positionFrac)))
  const area = { left: marginX, width: frame.width - 2 * marginX, foot: frame.height - marginV }
  const upper = (text: string, on: boolean): string => (on ? text.toUpperCase() : text)
  const blocks: SubtitleBlock[] = []
  if (style.second) {
    // The word being said alone and big, and the rest of its group small beneath it.
    const big = cue.words[cue.active]
    blocks.push(
      block(
        [{ text: upper(big.text, style.uppercase), color: style.textColor, scale: 1 }],
        lookOf(style),
        area,
        measure
      )
    )
    const rest = cue.words.filter((_, i) => i !== cue.active).map((w) => w.text)
    if (rest.length > 0) {
      const tier = style.second
      const text = upper(rest.join(' '), tier.uppercase)
      blocks.push(
        block(
          text.split(' ').map((t) => ({ text: t, color: tier.textColor, scale: 1 })),
          {
            family: tier.fontFamily,
            size: tier.fontSizePx,
            outlineColor: tier.outlineColor,
            outlinePx: tier.outlinePx,
            shadowPx: tier.shadowPx,
            bold: tier.bold === true,
            italic: false,
            box: null
          },
          { ...area, foot: frame.height - Math.max(0, marginV - tier.gapPx) },
          measure
        )
      )
    }
  } else if (landsLine(cue, style)) {
    // The line landed: the key face, big, the key words in the key colour from the first of them on a line of their own.
    const first = cue.words.findIndex((w) => w.key)
    blocks.push(
      block(
        cue.words.map((w, i) => ({
          text: upper(w.text, style.uppercase),
          color: w.key && style.keyColor ? style.keyColor : voiceColor(w, false, style),
          scale: 1,
          ...(i === first && i > 0 ? { breakBefore: true } : {})
        })),
        {
          ...lookOf(
            style,
            landedFontPx(
              cue.words.map((w) => w.text),
              style,
              frame.width
            )
          ),
          family: style.keyFont as string
        },
        area,
        measure
      )
    )
  } else {
    const size = fitFontPx(
      cue.words.map((w) => w.text),
      style,
      frame.width
    )
    blocks.push(
      block(
        cue.words.map((w, i) => ({
          text: upper(w.text, style.uppercase),
          color: w.key && style.keyColor ? style.keyColor : voiceColor(w, i === cue.active, style),
          scale: i === cue.active && !(w.key && style.keyFace) ? style.activeScale : 1,
          // A key word in the editorial look: its own face, bigger, where it is said (keyFace).
          ...(w.key && style.keyFace ? { face: { family: style.keyFace, size: keyFacePx(style, size) } } : {}),
          // A built caption shows the words said so far, the rest keeping their places.
          ...(style.build && i > cue.active ? { hidden: true } : {})
        })),
        lookOf(style, size),
        area,
        measure
      )
    )
  }
  return { blocks, bounds: boundsOf(blocks) }
}

/**
 * The size a cue's words are set at: the style's, or smaller when its longest word would run past the
 * margins (8% each side). Estimated from the face's average letter width (letterEm), the same way here
 * and in the export (main/captions), so the preview and the file agree.
 */
export function fitFontPx(words: string[], style: CaptionStyle, frameWidth: number): number {
  if (!style.letterEm) return style.fontSizePx
  const longest = words.reduce((m, w) => Math.max(m, [...(style.uppercase ? w.toUpperCase() : w)].length), 0)
  const room = frameWidth - 2 * captionMarginX(style, frameWidth)
  const wide = longest * style.letterEm * style.fontSizePx * Math.max(1, style.activeScale) * (style.uppercase ? 1.2 : 1)
  return wide > room ? Math.max(8, Math.floor((style.fontSizePx * room) / wide)) : style.fontSizePx
}

/** The margin each side of a caption's lines, in pixels: 8% of the frame, or what its column leaves (wrapFrac). */
export function captionMarginX(style: Pick<CaptionStyle, 'wrapFrac'>, frameWidth: number): number {
  return Math.round(frameWidth * (style.wrapFrac ? (1 - style.wrapFrac) / 2 : 0.08))
}

/** The size a key word is set at in its own face (keyFace), from the size the rest of its line is set at. */
export function keyFacePx(style: Pick<CaptionStyle, 'keyScale'>, size: number): number {
  return Math.round(size * (style.keyScale ?? 1.5))
}

function lookOf(style: CaptionStyle, size = style.fontSizePx): Look {
  return {
    family: style.fontFamily,
    size,
    outlineColor: style.boxColor ?? style.outlineColor,
    outlinePx: style.outlinePx,
    shadowPx: style.shadowPx,
    bold: style.bold === true,
    italic: style.italic === true,
    box: style.boxColor ?? null,
    ...(style.tracking ? { tracking: style.tracking } : {})
  }
}

/** One style's words, wrapped between the margins and stacked up from the foot. */
function block(
  pieces: Piece[],
  look: Look,
  area: { left: number; width: number; foot: number },
  measure: TextMeasurer
): SubtitleBlock {
  const face = fontInfo(look.family)
  const em = look.size / (face.winAscent + face.winDescent)
  /** A piece's face and em: the block's, or its own (a key word in the editorial look). */
  const faceOf = (p?: Piece['face']): { face: typeof face; em: number } => {
    if (!p) return { face, em }
    const own = fontInfo(p.family)
    return { face: own, em: p.size / (own.winAscent + own.winDescent) }
  }
  const measured = (
    text: string,
    scale: number,
    own?: Piece['face']
  ): { width: number; ink: SubtitleRun['ink']; font: string; spacing?: number } => {
    const set = faceOf(own)
    // Slanted as libass slants it: the face's own italic where it has one, else drawn from it.
    const font = `${look.italic ? 'italic ' : ''}${fontString({ family: set.face.family, weight: 400 }, set.em * scale)}`
    measure.font = font
    if ('fontKerning' in measure) measure.fontKerning = 'none'
    const m = measure.measureText(text)
    // Tracking, as libass sets it: a word's own spacing after each of its letters, the last one's included.
    const spacing = look.tracking ? Math.round(look.tracking * (own ? own.size : look.size) * scale * 10) / 10 : 0
    const letters = [...text].length
    return {
      width: m.width + spacing * letters,
      font,
      ink: {
        left: m.actualBoundingBoxLeft,
        right: m.actualBoundingBoxRight + spacing * Math.max(0, letters - 1),
        up: m.actualBoundingBoxAscent,
        down: m.actualBoundingBoxDescent
      },
      ...(spacing ? { spacing } : {})
    }
  }
  const space = measured(' ', 1)
  const words = pieces.map((p) => ({ ...p, ...measured(p.text, p.scale, p.face) }))
  // Where each word starts with the event on one line, which is where libass measures its breaks.
  const at: number[] = []
  let pen = 0
  for (const w of words) {
    at.push(pen)
    pen += w.width + space.width
  }
  /** From the ink of word a to the ink of word b, on one line. */
  const reach = (a: number, b: number): number => at[b] + words[b].ink.right - (at[a] - words[a].ink.left)

  // Break at the space before the word whose ink reaches the margin; a word alone on its line stays whole.
  const lines: number[][] = []
  for (let i = 0; i < words.length; i++) {
    const line = lines[lines.length - 1]
    if (line && !words[i].breakBefore && reach(line[0], i) < area.width) line.push(i)
    else lines.push([i])
  }
  // Then even them out: the last word of a line moves down while that brings the two lines closer. A line
  // a hard break began keeps its first word, as libass evens only the breaks it made itself.
  for (let moved = true; moved; ) {
    moved = false
    for (let k = 1; k < lines.length; k++) {
      const a = lines[k - 1]
      const b = lines[k]
      if (a.length < 2 || words[b[0]].breakBefore) continue
      const last = a[a.length - 1]
      const before = Math.abs(reach(a[0], last) - reach(b[0], b[b.length - 1]))
      const after = Math.abs(reach(a[0], a[a.length - 2]) - reach(last, b[b.length - 1]))
      if (after < before) {
        b.unshift(a.pop() as number)
        moved = true
      }
    }
  }

  const laid = lines.map((line) => {
    const runs: SubtitleRun[] = []
    let x = 0
    line.forEach((i, j) => {
      const w = words[i]
      if (j > 0) {
        runs.push({
          text: ' ',
          x,
          width: space.width,
          font: space.font,
          color: w.color,
          ascent: em * face.winAscent,
          descent: em * face.winDescent,
          ink: space.ink,
          ...(w.hidden ? { hidden: true } : {})
        })
        x += space.width
      }
      const set = faceOf(w.face)
      runs.push({
        text: w.text,
        x,
        width: w.width,
        font: w.font,
        color: w.color,
        ascent: set.em * set.face.winAscent * w.scale,
        descent: set.em * set.face.winDescent * w.scale,
        ink: w.ink,
        ...(w.hidden ? { hidden: true } : {}),
        ...(w.spacing ? { spacing: w.spacing } : {})
      })
      x += w.width
    })
    const shift = area.left + (area.width - x) / 2
    for (const r of runs) r.x += shift
    return {
      runs,
      ascent: Math.max(...runs.map((r) => r.ascent)),
      descent: Math.max(...runs.map((r) => r.descent))
    }
  })
  let y = area.foot - laid.reduce((h, l) => h + l.ascent + l.descent, 0)
  const out: SubtitleLine[] = laid.map((l) => {
    const baseline = y + l.ascent
    y += l.ascent + l.descent
    return { baseline, runs: l.runs }
  })
  return {
    lines: out,
    outlineColor: look.outlineColor,
    outlinePx: look.outlinePx,
    shadowPx: look.shadowPx,
    box: look.box,
    // Faces here have one weight (Sora's file opens at its regular), so bold is libass's own.
    embolden: look.bold ? em / 64 : 0
  }
}

/** A run's box as a boxed style draws it: its cell, the outline width out on every side. */
function plateOf(r: SubtitleRun, baseline: number, pad: number): { x0: number; y0: number; x1: number; y1: number } {
  return { x0: r.x - pad, y0: baseline - r.ascent - pad, x1: r.x + r.width + pad, y1: baseline + r.descent + pad }
}

/** A run's ink with its outline, grown right and up by libass's bold. */
function inkOf(r: SubtitleRun, baseline: number, b: SubtitleBlock): { x0: number; y0: number; x1: number; y1: number } {
  const o = b.outlinePx
  return {
    x0: r.x - r.ink.left - o,
    y0: baseline - r.ink.up - b.embolden - o,
    x1: r.x + r.ink.right + b.embolden + o,
    y1: baseline + r.ink.down + o
  }
}

function boundsOf(blocks: SubtitleBlock[]): SubtitleLayout['bounds'] {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const b of blocks) {
    for (const line of b.lines) {
      for (const r of line.runs) {
        if (r.hidden || (!b.box && !r.text.trim())) continue
        const e = b.box ? plateOf(r, line.baseline, b.outlinePx) : inkOf(r, line.baseline, b)
        x0 = Math.min(x0, e.x0)
        y0 = Math.min(y0, e.y0)
        x1 = Math.max(x1, e.x1 + b.shadowPx)
        y1 = Math.max(y1, e.y1 + b.shadowPx)
      }
    }
  }
  return Number.isFinite(x0) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 }
}

type Ctx = CanvasRenderingContext2D
/** Makes an offscreen canvas, for drawing the shadow in one piece. */
export type MakeCanvas = (width: number, height: number) => { getContext(kind: '2d'): Ctx | null }

/**
 * Draws a laid-out cue, scaled from frame pixels to the canvas by `scale`,
 * in libass's order: every shadow, then every outline or box, then the text.
 * The shadow is drawn whole on its own canvas first and laid down once, so
 * where the text and its outline overlap it is no darker than elsewhere.
 */
export function drawSubtitle(ctx: Ctx, layout: SubtitleLayout, scale: number, makeCanvas?: MakeCanvas): void {
  ctx.save()
  prepare(ctx)
  for (const b of layout.blocks) {
    if (b.shadowPx > 0) drawShadow(ctx, b, scale, makeCanvas)
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    if (b.box) {
      ctx.fillStyle = b.box
      for (const line of b.lines) for (const r of line.runs) if (!r.hidden) fillPlate(ctx, plateOf(r, line.baseline, b.outlinePx))
    } else if (b.outlinePx > 0) {
      ctx.strokeStyle = b.outlineColor
      ctx.lineWidth = 2 * b.outlinePx + b.embolden
      eachGlyphRun(b, (r, x, y) => {
        setRun(ctx, r)
        ctx.strokeText(r.text, x, y)
      })
    }
    eachGlyphRun(b, (r, x, y) => {
      setRun(ctx, r)
      ctx.fillStyle = r.color
      ctx.fillText(r.text, x, y)
      if (b.embolden > 0) {
        ctx.strokeStyle = r.color
        ctx.lineWidth = b.embolden
        ctx.strokeText(r.text, x, y)
      }
    })
  }
  ctx.restore()
}

/** A run's font and its letters' spacing, where the canvas can space letters (else they sit as the face sets them). */
function setRun(ctx: Ctx, r: SubtitleRun): void {
  ctx.font = r.font
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${r.spacing ?? 0}px`
}

/** Text drawn as libass sets it: from the pen on the baseline, with no kerning and round joins. */
function prepare(ctx: Ctx): void {
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  if ('fontKerning' in ctx) ctx.fontKerning = 'none'
}

/**
 * Each run with letters in it, and where to draw it: libass's bold grows a
 * glyph right and up from its own outline, which a stroke half that width
 * either side does once the glyph is moved by half of it.
 */
function eachGlyphRun(b: SubtitleBlock, draw: (r: SubtitleRun, x: number, y: number) => void): void {
  for (const line of b.lines) {
    for (const r of line.runs) {
      if (r.text.trim() && !r.hidden) draw(r, r.x + b.embolden / 2, line.baseline - b.embolden / 2)
    }
  }
}

function fillPlate(ctx: Ctx, p: { x0: number; y0: number; x1: number; y1: number }): void {
  ctx.fillRect(p.x0, p.y0, p.x1 - p.x0, p.y1 - p.y0)
}

/** Text and outline as one solid shape, for the shadow. */
function silhouette(ctx: Ctx, b: SubtitleBlock, color: string): void {
  ctx.fillStyle = color
  ctx.strokeStyle = color
  if (b.box) {
    for (const line of b.lines) for (const r of line.runs) if (!r.hidden) fillPlate(ctx, plateOf(r, line.baseline, b.outlinePx))
    return
  }
  const width = 2 * b.outlinePx + b.embolden
  eachGlyphRun(b, (r, x, y) => {
    setRun(ctx, r)
    ctx.fillText(r.text, x, y)
    if (width > 0) {
      ctx.lineWidth = width
      ctx.strokeText(r.text, x, y)
    }
  })
}

function drawShadow(ctx: Ctx, b: SubtitleBlock, scale: number, makeCanvas?: MakeCanvas): void {
  // A boxed style's shadow is its box again, in the box's own colour and solid.
  if (b.box) {
    ctx.setTransform(scale, 0, 0, scale, b.shadowPx * scale, b.shadowPx * scale)
    silhouette(ctx, b, b.box)
    return
  }
  const area = boundsOf([{ ...b, shadowPx: 0 }])
  const x = Math.floor(area.x * scale) - 1
  const y = Math.floor(area.y * scale) - 1
  const w = Math.ceil(area.w * scale) + 3
  const h = Math.ceil(area.h * scale) + 3
  const made = w > 0 && h > 0 ? makeCanvas?.(w, h) : undefined
  const off = made?.getContext('2d')
  if (!made || !off) {
    // Without a canvas to spare, overlaps come out a little darker.
    ctx.globalAlpha = SHADOW_ALPHA
    ctx.setTransform(scale, 0, 0, scale, b.shadowPx * scale, b.shadowPx * scale)
    silhouette(ctx, b, '#000000')
    ctx.globalAlpha = 1
    return
  }
  prepare(off)
  off.setTransform(scale, 0, 0, scale, -x, -y)
  silhouette(off, b, '#000000')
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = SHADOW_ALPHA
  ctx.drawImage(made as unknown as CanvasImageSource, x + b.shadowPx * scale, y + b.shadowPx * scale)
  ctx.globalAlpha = 1
}
