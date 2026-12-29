import { CAPTION_PRESETS } from './caption-presets'
import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { fileURLToPath } from 'url'
import { beforeAll, describe, expect, it } from 'vitest'
import { applyOps, createDoc, currentCut, DEFAULT_CAPTIONS, resolveCut, wordsFromTranscript } from './edit'
import { buildScene, DEFAULT_THEME, designSize, fontInfo, MOTION_FONTS } from './motion'
import {
  captionStyleFor,
  drawSubtitle,
  layoutSubtitle,
  SHADOW_ALPHA,
  subtitleAt,
  subtitleCues,
  subtitleWords,
  type SubtitleCue,
  type TextMeasurer, fitFontPx, plainWords, buildGroups, BUILD_HOLD_SEC, shownWords, onPictureCuts, landedGroups, styleCues, landsLine, CAPTION_HOLD_SEC,
  captionSeams, SEAM_FRAC, subtitleBand, WIDE_POSITION_FRAC, captionSits, sentenceStarts, voiceColor } from './subtitles'
import type { CaptionStyle, TranscriptWord } from './types'
import { groupWords } from './words'

/**
 * Burned-in captions as the export draws them and the preview copies: the
 * cues, the layout by libass's rules and the drawing. Where libass really
 * puts them is checked against ffmpeg in main/subtitles-render.test.ts.
 */

const FONTS = fileURLToPath(new URL('../../resources/fonts/', import.meta.url))

beforeAll(() => {
  for (const f of MOTION_FONTS) GlobalFonts.registerFromPath(FONTS + f.file, f.family)
})

const presetStyle = (id: string) => CAPTION_PRESETS.find((p) => p.id === id)!.style

const said = (texts: string[], from = 1, step = 0.4, each = 0.3): TranscriptWord[] =>
  texts.map((text, i) => ({ text, startSec: from + i * step, endSec: from + i * step + each }))

/**
 * A measurer with round numbers: every character half the em wide, ink from
 * the pen to the advance, 0.7 em up and 0.2 em down. Records what it was set to.
 */
function fakeMeasurer(): TextMeasurer & { fonts: string[] } {
  const m = {
    font: '',
    fontKerning: 'normal',
    fonts: [] as string[],
    measureText(text: string) {
      const em = Number(/([\d.]+)px/.exec(m.font)?.[1] ?? 10)
      m.fonts.push(m.font)
      const width = text.length * em * 0.5
      return {
        width,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: text.trim() ? width : 0,
        actualBoundingBoxAscent: 0.7 * em,
        actualBoundingBoxDescent: 0.2 * em
      }
    }
  }
  return m
}

const cueOf = (texts: string[], active = 0): SubtitleCue => ({
  start: 1,
  end: 2,
  words: said(texts),
  active
})

describe('subtitle cues', () => {
  it('never has two captions up at once, a word said in a blink held and the next one waiting', () => {
    // "just a second", as said on the owner's news Short: "a" is 25 ms long.
    const said = [
      { id: 'a', text: 'just', startSec: 16.845, endSec: 17.075 },
      { id: 'b', text: 'a', startSec: 17.075, endSec: 17.1 },
      { id: 'c', text: 'second.', startSec: 17.1, endSec: 17.417 }
    ]
    const cues = subtitleCues(said, 1)
    expect(cues[1].end - cues[1].start).toBeGreaterThan(0.06)
    for (let i = 1; i < cues.length; i++) expect(cues[i].start).toBeGreaterThanOrEqual(cues[i - 1].end)
    expect(cues[2].start - 17.1).toBeLessThan(0.06)
  })

  it('has the first caption up on the first frame when the first word is said within a moment of it', () => {
    const podcast = CAPTION_PRESETS.find((p) => p.id === 'podcast')!.style
    // "I saw you at the roast." from 0.1 s: the first frame is the video's face in the feed, never bare.
    const opening = styleCues(said(['I', 'saw', 'you', 'at', 'the', 'roast.'], 0.1), podcast)
    expect(opening[0].start).toBe(0)
    expect(opening[1].start).toBeCloseTo(0.5)
    // A first word two seconds in waits for itself.
    expect(styleCues(said(['I', 'saw', 'you.'], 2), podcast)[0].start).toBe(2)
  })

  it('starts a sentence with a capital where the cut starts one', () => {
    // "right now." then a bite that began after an um: "a lot of the crazy stuff", as Deep End's cold open cuts it.
    const texts = sentenceStarts(said(['crazy', 'right', 'now.', 'a', 'lot', 'of', 'iPhone', 'fans.', 'iPhone', 'too.'])).map((w) => w.text)
    expect(texts).toEqual(['Crazy', 'right', 'now.', 'A', 'lot', 'of', 'iPhone', 'fans.', 'iPhone', 'too.'])
    // Words heard without full stops are left as they were heard.
    expect(sentenceStarts(said(['one', 'two', 'three']))[0].text).toBe('one')
  })

  it('leaves a phrase’s comma and full stop off in a bare look, and keeps its question mark', () => {
    const note = CAPTION_PRESETS.find((p) => p.id === 'note')!.style
    const cues = styleCues(said(['Even', 'at', '120', 'million', 'views.', 'Is', 'it', 'India?', 'No,', 'but', 'yes.']), {
      ...note,
      wordsPerGroup: 3
    })
    const pages = [...new Set(cues.map((c) => c.words.map((w) => w.text).join(' ')))]
    // Its chest sits lower than the usual chest.
    expect(captionStyleFor({ ...DEFAULT_CAPTIONS, preset: 'note', position: 'chest' }, 1080).positionFrac).toBe(0.72)
    expect(captionStyleFor({ ...DEFAULT_CAPTIONS, preset: 'podcast', position: 'chest' }, 1080).positionFrac).toBe(0.66)
    // A sentence within two words of the group's size stays whole; a comma inside a phrase goes too.
    expect(pages).toEqual(['Even at 120 million views', 'Is it India?', 'No but yes'])
  })

  it('leaves a broken-off word’s dash, a quote mark on its own and an "uh" off in a bare look', () => {
    const white: CaptionStyle = { ...presetStyle('split-white'), stops: false }
    const shown = (words: string[], style = white): string[] => [
      ...new Set(styleCues(said(words), style).map((c) => c.words.map((w) => w.text).join(' ')))
    ]
    expect(shown(['Twitch-', 'finally', 'wants,', 'uh,', 'the', 'gamers."', 'Right?"'])).toEqual([
      'twitch', 'finally', 'wants', 'the', 'gamers', 'right?'
    ])
    // Both marks on one page say something, and stay; so does a hyphen inside a word.
    const note = { ...CAPTION_PRESETS.find((p) => p.id === 'note')!.style, wordsPerGroup: 3 }
    expect(shown(['the', '"small', 'streamers"'], note)).toEqual(['the "small streamers"'])
    expect(shown(['long-time', 'gamer'])).toEqual(['long-time', 'gamer'])
    // One that keeps its stops still leaves those off.
    expect(shown(['Twitch-', 'wants,', 'uh,', 'gamers."'], { ...white, stops: true })).toEqual(['twitch', 'wants,', 'gamers.'])
    // A look that writes what was said keeps it all.
    expect(shown(['wants,', 'uh,'], { ...white, bare: false })).toEqual(['wants,', 'uh,'])
    // "Mm-hmm" as Whisper hyphenates it is as unsaid as "mhm".
    expect(shown(['Mm-hmm.', 'You', 'hear?', 'Mhmm.'], white)).toEqual(['you', 'hear?'])
  })

  it('sets the owner’s white split look a word a page in lower case, as punctuated', () => {
    const white = CAPTION_PRESETS.find((p) => p.id === 'split-white')!.style
    const cues = styleCues(said(['Twitch', 'has', 'a', 'new', 'CEO.', 'Who', 'cares,', 'genuinely?']), white)
    expect([...new Set(cues.map((c) => c.words.map((w) => w.text).join(' ')))]).toEqual([
      'twitch', 'has', 'a', 'new', 'ceo.', 'who', 'cares,', 'genuinely?'
    ])
    // But for the names of God, which keep their capital on a church reel; "I" does not.
    const praise = styleCues(said(['Oh', 'my', 'God,', 'I', 'can', 'hear.', 'Thank', 'you', 'Jesus.']), white)
    expect([...new Set(praise.map((c) => c.words.map((w) => w.text).join(' ')))]).toEqual([
      'oh', 'my', 'God,', 'i', 'can', 'hear.', 'thank', 'you', 'Jesus.'
    ])
    // All of it white, none picked out, with a soft shadow and no edge, in a tight Helvetica the app ships.
    expect(white).toMatchObject({ textColor: '#FFFFFF', activeColor: '#FFFFFF', outlinePx: 0 })
    expect(white.keyColor).toBeUndefined()
    const face = fontInfo(white.fontFamily)
    expect(face.family).toBe(white.fontFamily)
    expect(GlobalFonts.has(face.family)).toBe(true)
    // Its letters as close as theirs, as a share of the letters' size rather than of the cell libass sizes by.
    expect((white.tracking ?? 0) * (face.winAscent + face.winDescent)).toBeCloseTo(-0.083, 3)
    // A usual word is at full size, and a long one is still inside the margins as the face really draws it.
    expect(fitFontPx(['community'], white, 1080)).toBe(white.fontSizePx)
    const ctx = createCanvas(10, 10).getContext('2d')
    for (const word of ['recommendations', 'commencement', 'misunderstandings', 'telecommunications']) {
      const size = fitFontPx([word], white, 1080)
      ctx.font = `${size / (face.winAscent + face.winDescent)}px "${face.family}"`
      const wide = ctx.measureText(word).width + (word.length - 1) * (white.tracking ?? 0) * size
      expect(wide, word).toBeLessThanOrEqual(1080 * 0.84)
    }
  })

  it('ends each caption where a phrase does', () => {
    const groups = (texts: string[], n: number): string[] =>
      groupWords(said(texts), n).map((g) => g.map((w) => w.text).join(' '))
    // A sentence that finishes within two more words stays whole.
    expect(groups(['I', 'saw', 'you', 'at', 'the', 'roast.', 'And'], 5)).toEqual(['I saw you at the roast.', 'And'])
    // A full group breaks after its last comma.
    expect(groups(['I', 'was', 'like,', 'wow', "that's", 'so', 'nice', 'of', 'her'], 5)).toEqual([
      'I was like,',
      "wow that's so nice",
      'of her'
    ])
    // And never on a word that leads into the next.
    expect(groups(['and', 'she', 'jammed', 'her', 'tongue', 'down', 'my', 'throat', 'and', 'then'], 4)).toEqual([
      'and she jammed',
      'her tongue down',
      'my throat and then'
    ])
    // One or two words at a time are counted as they were.
    expect(groups(['one', 'two', 'three.'], 2)).toEqual(['one two', 'three.'])
  })

  it('shows each group with one word picked out, held until the next word starts', () => {
    const cues = subtitleCues(said(['one', 'two', 'three', 'four', 'five', 'six.', 'seven']), 3)
    expect(cues.map((c) => [c.words.map((w) => w.text).join(' '), c.active])).toEqual([
      ['one two three', 0],
      ['one two three', 1],
      ['one two three', 2],
      ['four five six.', 0],
      ['four five six.', 1],
      ['four five six.', 2],
      ['seven', 0]
    ])
    // Held to the next word's start, the group's last word too, so nothing blinks off between groups.
    expect(cues[0]).toMatchObject({ start: 1, end: 1.4 })
    expect(cues[2].end).toBeCloseTo(2.2)
    // The last word stays a moment after it is said.
    expect(cues[6].end).toBeCloseTo(cues[6].words[0].endSec + CAPTION_HOLD_SEC)
    // A pause of more than CAPTION_JOIN_SEC clears the screen, CAPTION_HOLD_SEC after the word.
    const paused = subtitleCues([...said(['Amen.']), { text: 'Next', startSec: 3, endSec: 3.3 }], 3)
    expect(paused[0].end).toBeCloseTo(1.3 + CAPTION_HOLD_SEC)
    // Before a card or a beat without captions, the caption ends with its word.
    const before = shownWords(
      [{ id: 'w1', text: 'Grace.', outStart: 1, outEnd: 1.3 }],
      {},
      [{ id: 'w1' }, { id: 'w2' }]
    )
    expect(subtitleCues([...before, ...said(['After'], 1.5)], 3)[0].end).toBeCloseTo(1.3)
    // A word too short to show still shows for a twentieth of a second, and stays its moment after.
    const blink = subtitleCues([{ text: 'a', startSec: 1, endSec: 1.01 }], 3)
    expect(blink[0].end).toBeCloseTo(1.01 + CAPTION_HOLD_SEC)
  })

  it('comes up with the new shot where a word starts within a blink of a cut, not a few frames into it', () => {
    const line = [
      { text: 'ceo.', startSec: 1, endSec: 2.5 },
      { text: 'for', startSec: 2.54, endSec: 2.7 },
      { text: 'some', startSec: 2.7, endSec: 3 },
      { text: 'reason', startSec: 3.3, endSec: 3.6 }
    ]
    const cues = subtitleCues(onPictureCuts(line, [2.503, 3.1], 60), 1)
    // On the frame the cut falls on (the 150th, at 2.5 s), and not on the one before it.
    expect(subtitleAt(cues, 150 / 60)?.words[0].text).toBe('for')
    expect(subtitleAt(cues, 149 / 60)?.words[0].text).toBe('ceo.')
    // A word said well after a cut waits for its sound.
    expect(cues[3].start).toBe(3.3)
    expect(onPictureCuts(line, [], 60)).toBe(line)
  })

  it('clears a word held over a pause on the cut, rather than keep it up over the next shot', () => {
    // "healed." over the pastor's face on the owner's church reel: said on one camera, held into the other.
    const line = [
      { text: 'just', startSec: 1, endSec: 1.3 },
      { text: 'healed.', startSec: 1.4, endSec: 1.9 },
      { text: 'she', startSec: 3, endSec: 3.2 }
    ]
    const cues = subtitleCues(onPictureCuts(line, [2.4], 60), 1)
    expect(subtitleAt(cues, 2.3)?.words[0].text).toBe('healed.')
    expect(subtitleAt(cues, 144 / 60)).toBeNull()
    expect(subtitleAt(cues, 3.05)?.words[0].text).toBe('she')
    // Without the cut it is held until the next word, as before.
    expect(subtitleAt(subtitleCues(line, 1), 2.6)?.words[0].text).toBe('healed.')
  })

  it('keeps a phrase said on across a cut up over it, and ends one at a comma there', () => {
    const at = (text: string, startSec: number, endSec: number) => ({ text, startSec, endSec })
    const last = [at('this', 1, 1.1), at('is', 1.1, 1.2), at('my', 1.2, 1.4), at('last', 1.4, 1.6), at('sunrise.', 1.9, 2.4)]
    const held = subtitleCues(onPictureCuts(last, [1.6], 60), 3)
    for (const t of [1.5, 1.62, 1.8, 2]) expect(subtitleAt(held, t)?.words.map((w) => w.text).join(' ')).toBe('this is my last sunrise.')
    const come = [at('the', 1, 1.1), at('sunrise', 1.1, 1.4), at('come', 1.4, 1.9), at('up,', 1.9, 2.1), at('and', 2.4, 2.5), at('right', 2.5, 2.8), at('out,', 2.8, 3.1)]
    const split = subtitleCues(onPictureCuts(come, [2.2], 60), 3)
    expect(subtitleAt(split, 2.1)?.words.map((w) => w.text).join(' ')).toBe('the sunrise come up,')
    expect(subtitleAt(split, 2.25)).toBeNull()
    expect(subtitleAt(split, 2.6)?.words.map((w) => w.text).join(' ')).toBe('and right out,')
  })

  it('takes the capital off a quote begun after a comma with its mark, and leaves a name its own', () => {
    const look = { wordsPerGroup: 3, bare: true, stops: true }
    const texts = (words: string[]) => [...new Set(styleCues(said(words, 1, 0.3), look).map((c) => c.words.map((w) => w.text).join(' ')))]
    expect(texts(['I', 'said,', '"The', 'next', 'report', 'I', 'hear,']).join(' ')).toBe('I said, the next report I hear,')
    expect(texts(['He', 'said,', '"God', 'can', 'do', 'it.']).join(' ')).toBe('He said, God can do it.')
  })

  it('clears a word that ends on the cut itself, too', () => {
    const line = [
      { text: 'me.', startSec: 2, endSec: 2.4 },
      { text: 'And', startSec: 2.6, endSec: 2.9 }
    ]
    const cues = subtitleCues(onPictureCuts(line, [2.4], 60), 1)
    expect(subtitleAt(cues, 143 / 60)?.words[0].text).toBe('me.')
    expect(subtitleAt(cues, 144 / 60)).toBeNull()
    expect(subtitleAt(cues, 2.7)?.words[0].text).toBe('And')
  })

  it('picks the cue on screen as libass does, to the hundredth: from its start, up to its end', () => {
    const cues = subtitleCues(said(['one', 'two', 'three.', 'four'], 1, 0.4), 3)
    expect(subtitleAt(cues, 0.99)).toBeNull()
    expect(subtitleAt(cues, 1)?.active).toBe(0)
    expect(subtitleAt(cues, 1.399)?.active).toBe(0)
    expect(subtitleAt(cues, 1.4)?.active).toBe(1)
    // Between "three." (out at 2.1) and "four" (in at 2.2) "three." stays: no blink.
    expect(subtitleAt(cues, 2.15)?.words[0].text).toBe('one')
    expect(subtitleAt(cues, 2.2)?.words[0].text).toBe('four')
  })

  it('leaves out the words of beats whose captions are off, and gives back the same cut when none are', () => {
    const words = wordsFromTranscript(said(['One', 'two.', 'Three', 'four.']), 's1')
    const source = { id: 's1', path: '/a.mov', durationSec: 4, width: 1920, height: 1080, fps: 30 }
    const doc = createDoc({ id: 'd', title: 't', source, words })
    const cut = currentCut(doc)
    const resolved = resolveCut(cut, doc.words, doc.sources)
    expect(subtitleWords(cut, resolved, { items: [] })).toBe(resolved)
    const off = applyOps(cut, [{ op: 'treat', beats: [cut.beats[0].id], set: { captions: false } }], {
      words: doc.words,
      sources: doc.sources
    }).cut
    const kept = subtitleWords(off, resolveCut(off, doc.words, doc.sources), { items: [] }).words.map((w) => w.text)
    expect(kept).not.toContain(resolved.words[0].text)
    expect(kept.length).toBeLessThan(resolved.words.length)
  })

  it('drops the words said under a keyword pop below it, holds them when there is no room, and leaves a clear one be', () => {
    const words = wordsFromTranscript(said(['If', 'you', 'get', 'paged', 'at', 'night', 'you', 'go.']), 's1')
    const source = { id: 's1', path: '/a.mov', durationSec: 5, width: 1080, height: 1920, fps: 30 }
    const doc = createDoc({ id: 'd', title: 't', source, words })
    const cut = { ...currentCut(doc), captions: { ...DEFAULT_CAPTIONS, on: true, preset: 'slant', position: 'chest' as const } }
    const resolved = resolveCut(cut, doc.words, doc.sources)
    const frame = { width: 1080, height: 1920 }
    const own = subtitleBand(cut.captions, frame)
    // Up from "paged" to "night": those three are said under it.
    const at = (text: string) => resolved.words.find((w) => w.text === text)!
    const [start, end] = [at('paged').outStart - 0.05, at('night').outEnd]
    const pop = (top: number, bottom: number) => ({ items: [{ start, end, band: { top, bottom } }], frame })
    // Room under it: the three said under it drop below it, and none is held.
    expect(subtitleWords(cut, resolved, pop(own.top + 20, own.bottom + 200)).words).toHaveLength(resolved.words.length)
    const sits = captionSits(cut, resolved.words, pop(own.top + 20, own.bottom + 200))
    expect(resolved.words.filter((w) => sits.has(w.id)).map((w) => w.text)).toEqual(['paged', 'at', 'night'])
    for (const foot of sits.values()) expect(foot * 1920).toBeGreaterThan(own.bottom + 200)
    // A pop down to the foot of the frame leaves no room under it: they wait for it to go.
    const low = subtitleWords(cut, resolved, pop(own.top + 20, 1800)).words.map((w) => w.text)
    expect(low).toEqual(['If', 'you', 'get', 'you', 'go.'])
    // A pop at the top of the frame leaves the subtitles at the chest be.
    expect(subtitleWords(cut, resolved, pop(170, 540))).toBe(resolved)
  })
})

describe('Lecrae’s title and captions', () => {
  // "TEACHING BEYOND WORDS" over the chest for the opening seconds, the quiet captions three at a time under it.
  const text = ['So', 'some', 'of', 'the', 'most', 'theatrical', 'sermons,', 'illustrations,', 'like', 'dynamic', 'things.', 'You', 'see', 'it']
  const lecrae = (size?: number) => {
    const words = wordsFromTranscript(said(text, 0.2, 0.35, 0.3), 's1')
    const source = { id: 's1', path: '/a.mov', durationSec: 8, width: 1080, height: 1920, fps: 30 }
    const doc = createDoc({ id: 'd', title: 't', source, words })
    const cut = applyOps(
      currentCut(doc),
      [
        { op: 'captions', set: { on: true, preset: 'sermon-quiet', position: 'middle', wordsPerScreen: 3, uppercase: false, ...(size ? { size } : {}) } },
        { op: 'motion-add', kind: 'banner', from: 'start', to: '3s', text: ['Teaching beyond words'], style: 'condensed', place: 'middle' }
      ],
      { words: doc.words, sources: doc.sources }
    ).cut
    const resolved = resolveCut(cut, doc.words, doc.sources)
    const scene = buildScene({ cut, resolved, words: doc.words, size: designSize(cut.aspect, source), theme: DEFAULT_THEME })
    return { cut, resolved, scene }
  }

  it('sets the quiet captions a fifth bigger when asked, and three words a page, never more', () => {
    const { cut } = lecrae(1.2)
    const style = captionStyleFor(cut.captions, 1080, null, 1920)
    const own = presetStyle('sermon-quiet')
    expect(style.fontSizePx).toBe(Math.round(own.fontSizePx * 1.2))
    // The sentence ending two words past a page's third word is not run on to finish it.
    const pages = new Set(styleCues(said(text), style).map((c) => c.words.map((w) => w.text).join(' ')))
    expect([...pages].every((p) => p.split(' ').length <= 3)).toBe(true)
    expect([...pages]).toEqual(['so some of', 'the most theatrical', 'sermons,', 'illustrations,', 'like dynamic things.', 'you see it'])
  })

  it('drops the captions below a title held over the chest while it is up, and back after', () => {
    const { cut, resolved, scene } = lecrae()
    const band = scene.items[0].band!
    // Two lines of condensed capitals centred about 52% down.
    expect((band.top + band.bottom) / 2 / 1920).toBeCloseTo(0.524, 1)
    expect(band.bottom - band.top).toBeGreaterThan(190)
    expect(band.bottom - band.top).toBeLessThan(260)
    // None of the words said under it are held back: they drop below it instead.
    expect(subtitleWords(cut, resolved, scene).words).toHaveLength(resolved.words.length)
    const sits = captionSits(cut, resolved.words, scene)
    const under = resolved.words.filter((w) => w.outStart < 3)
    const after = resolved.words.filter((w) => w.outStart >= 3.05)
    expect(under.length).toBeGreaterThan(5)
    for (const w of under) {
      const foot = sits.get(w.id)!
      // Clear of the title by more than a line, and well off the foot of the frame: a line's foot about 136 px
      // under the band, as the Short sets its captions (their tops 88 px under it, the 58 px caption measured).
      const size = captionStyleFor(cut.captions, 1080, null, 1920).fontSizePx
      expect(foot * 1920 - band.bottom).toBeGreaterThan(size * 2)
      expect(foot * 1920 - band.bottom).toBeLessThan(size * 2.45)
      expect(foot).toBeLessThan(0.75)
    }
    for (const w of after) expect(sits.has(w.id)).toBe(false)
  })
})

describe('a second voice in a colour of its own', () => {
  it('sets the words of anyone but the voice heard most in the edit’s colour, and keeps a brand’s off them', () => {
    const spec = { ...DEFAULT_CAPTIONS, preset: 'split-white', otherColor: '#B57CFF' }
    const style = captionStyleFor(spec, 1080, { text: '#FFD400', accent: '#FF0000' }, 1920)
    expect(style.otherColor).toBe('#B57CFF')
    expect(style.textColor).toBe('#FFFFFF')
    const words = shownWords(
      [
        { id: 'a', text: 'she', outStart: 0, outEnd: 0.2 },
        { id: 'b', text: 'said,', outStart: 0.2, outEnd: 0.5 },
        { id: 'c', text: 'oh', outStart: 1, outEnd: 1.2 }
      ],
      {},
      undefined,
      new Map(),
      new Map([['a', 0], ['b', 0], ['c', 1]])
    )
    expect(words.map((w) => voiceColor(w, false, style))).toEqual(['#FFFFFF', '#FFFFFF', '#B57CFF'])
    expect(captionStyleFor({ ...DEFAULT_CAPTIONS, preset: 'split-white' }, 1080, null, 1920).otherColor).toBeUndefined()
  })
})

describe('long-form captions', () => {
  it('starts a wide recording without captions and an upright one with them', () => {
    const words = wordsFromTranscript(said(['One', 'two.']), 's1')
    const wide = createDoc({ id: 'w', title: 't', source: { id: 's1', path: '/w.mov', durationSec: 3, width: 1920, height: 1080, fps: 30 }, words })
    const upright = createDoc({ id: 'u', title: 't', source: { id: 's1', path: '/u.mov', durationSec: 3, width: 1080, height: 1920, fps: 30 }, words })
    expect(currentCut(wide).captions.on).toBe(false)
    expect(currentCut(upright).captions.on).toBe(true)
  })

  it('sizes a wide frame’s captions by its height, smaller than a Short’s, low and still', () => {
    const spec = { ...DEFAULT_CAPTIONS, preset: 'clean', position: 'chest' as const }
    const short = captionStyleFor(spec, 1080, { text: '#FFFFFF', accent: '#FFD400' }, 1920)
    const long = captionStyleFor(spec, 1920, { text: '#FFFFFF', accent: '#FFD400' }, 1080)
    // Sora 70 on a Short; three quarters of it on a 1080 high wide frame, not 124 as by its width.
    expect(short.fontSizePx).toBe(70)
    expect(long.fontSizePx).toBe(53)
    expect(captionStyleFor(spec, 3840, null, 2160).fontSizePx).toBe(105)
    // Low in the frame, as long-form subtitles stand, and still: the word said is not lit in the accent.
    expect(long.positionFrac).toBe(WIDE_POSITION_FRAC.chest)
    // Never higher than the foot, at the chest or the middle either.
    for (const position of ['chest', 'middle', 'bottom'] as const) expect(captionStyleFor({ ...spec, position }, 1920, null, 1080).positionFrac).toBe(0.88)
    expect(short.activeColor).toBe('#FFD400')
    expect(long.activeColor).toBe(long.textColor)
    expect(long.outlinePx).toBeLessThan(short.outlinePx)
  })
  it('sets a look measured from a channel’s long-form as it stands there, not by the long-form defaults', () => {
    // The owner's tech captions (docs/research/tech-content.md): Montserrat Bold capitals 5.3% of the height, the
    // baseline 0.90 down, a black edge a quarter of the capitals.
    const spec = { ...DEFAULT_CAPTIONS, preset: 'tech', position: 'bottom' as const }
    const long = captionStyleFor(spec, 1920, null, 1080)
    const cap = 0.053 * 1080
    expect(long.fontSizePx).toBe(Math.round((cap * (1.109 + 0.27)) / 0.7))
    expect(long.outlinePx).toBe(Math.round(cap / 4))
    // libass stands the line's box on the margin: the box's foot is the baseline plus the face's descent.
    expect(long.positionFrac).toBeCloseTo(0.9 + (long.fontSizePx * 0.27) / 1.379 / 1080, 6)
    expect(long.positionFrac).toBeGreaterThan(WIDE_POSITION_FRAC.bottom)
    // Still, as every long-form look.
    expect(long.activeColor).toBe(long.textColor)
    // At the top it takes the long-form's own place.
    expect(captionStyleFor({ ...spec, position: 'top' }, 1920, null, 1080).positionFrac).toBe(WIDE_POSITION_FRAC.top)
    // A Short sets it by its width, as any look.
    expect(captionStyleFor(spec, 1080, null, 1920).fontSizePx).toBe(113)
  })
})

describe('subtitle layout', () => {
  const wide = { width: 1920, height: 1080 }
  const tall = { width: 1080, height: 1920 }

  it("sizes a caption by the face's cell and stands its line on MarginV, centred between the margins", () => {
    const style = captionStyleFor({ ...DEFAULT_CAPTIONS, preset: 'clean', position: 'chest' }, wide.width)
    const m = fakeMeasurer()
    const layout = layoutSubtitle(cueOf(['Bright', 'colours']), style, wide, m)
    const sora = fontInfo('Sora')
    // Clean is Sora 70 at 1080 wide, so 124 at 1920: a cell 124 tall, an em of 124 / 1.54.
    expect(style.fontSizePx).toBe(124)
    const em = 124 / (sora.winAscent + sora.winDescent)
    expect(m.fonts[0]).toBe(`400 ${em.toFixed(2)}px "Sora"`)
    // libass does not kern, and neither does the measuring.
    expect(m.fontKerning).toBe('none')
    const [line] = layout.blocks[0].lines
    // MarginV is 1080 * (1 - 0.66), rounded: the cell's foot is 367 up from the bottom.
    expect(line.baseline + em * sora.winDescent).toBeCloseTo(1080 - 367)
    const first = line.runs[0]
    const last = line.runs[line.runs.length - 1]
    expect((first.x + last.x + last.width) / 2).toBeCloseTo(960)
    expect(line.runs.map((r) => r.text)).toEqual(['Bright', ' ', 'colours'])
    // The outline and the shadow are around and below the ink.
    expect(layout.bounds.x).toBeCloseTo(first.x - style.outlinePx)
    expect(layout.bounds.y + layout.bounds.h).toBeCloseTo(line.baseline + 0.2 * em + style.outlinePx + style.shadowPx)
  })

  it('sets a caption said over a split on the seam, in the preview and the export alike', () => {
    const doc = createDoc({
      id: 'd',
      title: 't',
      source: { id: 's1', path: '/x.mp4', durationSec: 10, width: 1920, height: 1080, fps: 30 },
      words: wordsFromTranscript(
        [
          { text: 'You', startSec: 0.5, endSec: 0.8 },
          { text: 'saved', startSec: 0.8, endSec: 1.2 },
          { text: 'him.', startSec: 1.2, endSec: 1.6 },
          { text: 'Right?', startSec: 3, endSec: 3.5 }
        ],
        's1'
      )
    })
    const cut = applyOps(
      currentCut(doc),
      [
        {
          op: 'treat',
          beats: [currentCut(doc).beats[1].id],
          set: { frame: 'split', broll: { path: '/b.mp4', inSec: 0, muted: true, below: true } }
        }
      ],
      doc
    ).cut
    const resolved = resolveCut(cut, doc.words, doc.sources)
    const words = shownWords(resolved.words, cut.captions, resolved.words, captionSeams(cut, resolved.words))
    const style = captionStyleFor({ ...DEFAULT_CAPTIONS, preset: 'slant', position: 'bottom' }, tall.width)
    const cues = styleCues(words, style)
    const over = cues.find((c) => c.words.some((w) => w.text === 'Right?'))!
    const before = cues[0]
    expect(over.words[over.active].at).toBe(SEAM_FRAC)
    expect(before.words[before.active].at).toBeUndefined()
    // Its foot just above the middle of the frame, where the footage below meets the speaker above.
    const foot = (c: typeof over): number => {
      const b = layoutSubtitle(c, style, tall, fakeMeasurer()).bounds
      return b.y + b.h
    }
    expect(foot(over)).toBeLessThan(tall.height * 0.5)
    expect(foot(over)).toBeGreaterThan(tall.height * 0.45)
    expect(foot(before)).toBeGreaterThan(tall.height * 0.75)
  })

  it('sets the split look on the speaker under a strip of picture, under their chin where their face reaches past it', () => {
    const doc = createDoc({
      id: 'd',
      title: 't',
      source: { id: 's1', path: '/x.mp4', durationSec: 10, width: 1080, height: 1920, fps: 30 },
      words: wordsFromTranscript(
        [
          { text: 'Twitch', startSec: 0.5, endSec: 0.9 },
          { text: 'needs', startSec: 0.9, endSec: 1.3 },
          { text: 'one.', startSec: 1.3, endSec: 1.6 },
          { text: 'Discord', startSec: 3, endSec: 3.5 }
        ],
        's1'
      )
    })
    const [first, second] = currentCut(doc).beats
    const cut = applyOps(
      currentCut(doc),
      [
        { op: 'captions', set: { on: true, preset: 'tech-split' } },
        { op: 'treat', beats: [first.id], set: { frame: 'split', broll: { path: '/b.mp4', inSec: 0, muted: true, share: 0.33 } } },
        { op: 'treat', beats: [second.id], set: { frame: 'broll', broll: { path: '/b.mp4', inSec: 0, muted: true } } }
      ],
      doc
    ).cut
    const resolved = resolveCut(cut, doc.words, doc.sources)
    const said = (sits: Map<string, number>, text: string): number | undefined =>
      sits.get(resolved.words.find((w) => w.text === text)!.id)
    // The look's own height under the seam, a third of the way down: 0.33 + 0.67 x 0.4; over the picture filling the
    // frame, high, as the reference has it.
    const plain = captionSeams(cut, resolved.words)
    expect(said(plain, 'needs')).toBeCloseTo(0.598, 3)
    expect(said(plain, 'Discord')).toBe(0.34)
    // A big face in a portrait take reaches to 0.7: the caption goes under it, a line and a little air lower.
    const faces = [{ t: 1, faces: [{ x: 0.3, y: 0.5, w: 0.4, h: 0.2 }] }]
    const low = captionSeams(cut, resolved.words, faces)
    const line = (87 * 1.5 * 1.25) / 1920 + 0.012
    expect(said(low, 'needs')).toBeCloseTo(0.7 + line, 3)
    expect(said(low, 'Discord')).toBe(0.34)
    // A face that ends over the look's own height leaves it there.
    expect(said(captionSeams(cut, resolved.words, [{ t: 1, faces: [{ x: 0.3, y: 0.36, w: 0.4, h: 0.12 }] }]), 'needs')).toBeCloseTo(0.598, 3)
    // Over the picture filling the frame, someone on a stage with their chin at 0.32: under it, as on a split.
    const at = resolved.words.find((w) => w.text === 'Discord')!.outStart + 0.2
    const stage = [{ t: at, faces: [{ x: 0.42, y: 0.16, w: 0.16, h: 0.16 }] }]
    expect(said(captionSeams(cut, resolved.words, stage), 'Discord')).toBeCloseTo(0.32 + line, 3)
    // A face clear of the caption's line, under it or off to the side, leaves it high.
    expect(said(captionSeams(cut, resolved.words, [{ t: at, faces: [{ x: 0.4, y: 0.5, w: 0.2, h: 0.2 }] }]), 'Discord')).toBe(0.34)
    expect(said(captionSeams(cut, resolved.words, [{ t: at, faces: [{ x: 0.85, y: 0.2, w: 0.1, h: 0.15 }] }]), 'Discord')).toBe(0.34)
    // And a face seen only before the words are said does not move it.
    expect(said(captionSeams(cut, resolved.words, [{ t: 0.5, faces: stage[0].faces }]), 'Discord')).toBe(0.34)
  })

  it('sets a tight look closer, its key word at its own size', () => {
    const style = captionStyleFor({ ...DEFAULT_CAPTIONS, preset: 'tech-split', position: 'chest' }, tall.width)
    const loose = layoutSubtitle(cueOf(['Twitch']), { ...style, tracking: undefined }, tall, fakeMeasurer())
    const tight = layoutSubtitle(cueOf(['Twitch']), style, tall, fakeMeasurer())
    const run = (l: typeof tight) => l.blocks[0].lines[0].runs[0]
    // Six letters, each 0.06 of the size closer, as libass's Spacing sets them.
    const spacing = Math.round(-0.06 * style.fontSizePx * 10) / 10
    expect(run(tight).spacing).toBe(spacing)
    expect(run(tight).width).toBeCloseTo(run(loose).width + 6 * spacing)
    const key = layoutSubtitle({ ...cueOf(['Twitch']), words: [{ ...cueOf(['Twitch']).words[0], key: true }] }, style, tall, fakeMeasurer())
    expect(run(key).spacing).toBe(Math.round(-0.06 * Math.round(style.fontSizePx * 1.5) * 10) / 10)
  })

  it('scales the word being said from its pen, which makes its line a taller cell', () => {
    const style = captionStyleFor({ ...DEFAULT_CAPTIONS, preset: 'punch', position: 'bottom' }, tall.width)
    const flat = layoutSubtitle(cueOf(['Big', 'jump']), { ...style, activeScale: 1 }, tall, fakeMeasurer())
    const layout = layoutSubtitle(cueOf(['Big', 'jump'], 1), style, tall, fakeMeasurer())
    const [line] = layout.blocks[0].lines
    const big = line.runs[2]
    expect(big.font).toContain(`${((style.fontSizePx / 1.347) * 1.16).toFixed(2)}px`)
    expect(big.color).toBe(style.activeColor)
    expect(line.runs[0].color).toBe(style.textColor)
    // The foot stays where it was; the baseline rises by the scaled descent.
    const d = (style.fontSizePx / 1.347) * 0.312
    expect(line.baseline).toBeCloseTo(flat.blocks[0].lines[0].baseline - d * 0.16)
  })

  it('breaks a line too wide for the margins at a space, then evens the lines out with the top one wider', () => {
    const style = { ...captionStyleFor({ ...DEFAULT_CAPTIONS, preset: 'stack', position: 'middle' }, tall.width) }
    // The margins leave 1080 - 2 * 86 = 908 pixels; each character is half an em of 54.9 here.
    const layout = layoutSubtitle(
      cueOf(['AAAAAAAA', 'BBBBBBBB', 'CC', 'DDDD', 'EEEEEEEEE']),
      { ...style, activeScale: 1 },
      tall,
      fakeMeasurer()
    )
    const lines = layout.blocks[0].lines.map((l) =>
      l.runs
        .filter((r) => r.text.trim())
        .map((r) => r.text)
        .join(' ')
    )
    // Greedily only the last word goes down; moving DDDD and then CC down after it evens the lines out.
    expect(lines).toEqual(['AAAAAAAA BBBBBBBB', 'CC DDDD EEEEEEEEE'])
    const [top, bottom] = layout.blocks[0].lines
    const em = style.fontSizePx / 1.347
    // Stacked cell on cell, the last cell's foot on MarginV.
    expect(bottom.baseline - top.baseline).toBeCloseTo(style.fontSizePx)
    expect(bottom.baseline + em * 0.312).toBeCloseTo(1920 - Math.round(1920 * 0.48))
    // A word wider than the margins stays whole on its own line.
    const long = layoutSubtitle(cueOf(['W'.repeat(40), 'x']), style, tall, fakeMeasurer())
    expect(long.blocks[0].lines.map((l) => l.runs.length)).toEqual([1, 1])
  })

  it('draws the second tier under the word being said, gapPx below its foot', () => {
    const style = captionStyleFor(
      { ...DEFAULT_CAPTIONS, preset: 'feature', position: 'middle', wordsPerScreen: 5 },
      wide.width
    )
    const layout = layoutSubtitle(cueOf(['one', 'two', 'three'], 1), style, wide, fakeMeasurer())
    expect(layout.blocks).toHaveLength(2)
    const [big, rest] = layout.blocks
    expect(big.lines[0].runs.map((r) => r.text)).toEqual(['two'])
    expect(big.lines[0].runs[0].color).toBe(style.textColor)
    expect(rest.lines[0].runs.filter((r) => r.text.trim()).map((r) => r.text)).toEqual(['one', 'three'])
    const tier = style.second as NonNullable<typeof style.second>
    const marginV = Math.round(1080 * (1 - 0.52))
    const sora = fontInfo('Sora')
    const em2 = tier.fontSizePx / (sora.winAscent + sora.winDescent)
    expect(rest.lines[0].baseline + em2 * sora.winDescent).toBeCloseTo(1080 - (marginV - tier.gapPx))
    // The tier is bold: libass draws it a 64th of its em wider.
    expect(rest.embolden).toBeCloseTo(em2 / 64)
    expect(big.embolden).toBe(0)
  })

  it('puts a boxed style on a plate of its cells, the outline width out on every side', () => {
    const style = captionStyleFor({ ...DEFAULT_CAPTIONS, preset: 'marker', position: 'top' }, wide.width, {
      text: '#101010',
      accent: '#202020'
    })
    const layout = layoutSubtitle(cueOf(['one', 'two']), style, wide, fakeMeasurer())
    const [line] = layout.blocks[0].lines
    expect(layout.blocks[0].box).toBe('#c8f04a')
    // The brand's colours reach the words.
    expect(line.runs[0].color).toBe('#202020')
    expect(line.runs[2].color).toBe('#101010')
    const first = line.runs[0]
    const last = line.runs[2]
    const b = layout.bounds
    expect(b.x).toBeCloseTo(first.x - style.outlinePx)
    expect(b.y).toBeCloseTo(line.baseline - first.ascent - style.outlinePx)
    expect(b.w).toBeCloseTo(last.x + last.width - first.x + 2 * style.outlinePx)
    expect(b.h).toBeCloseTo(style.fontSizePx + 2 * style.outlinePx)
  })
})

describe('subtitle drawing', () => {
  /** The box of every pixel drawn. */
  function inked(data: Uint8ClampedArray, w: number, h: number): { x0: number; y0: number; x1: number; y1: number } {
    let x0 = w
    let y0 = h
    let x1 = -1
    let y1 = -1
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (data[(y * w + x) * 4 + 3] > 24) {
          x0 = Math.min(x0, x)
          y0 = Math.min(y0, y)
          x1 = Math.max(x1, x + 1)
          y1 = Math.max(y1, y + 1)
        }
    return { x0, y0, x1, y1 }
  }

  it('draws inside the laid-out bounds, at any scale, with the shadow laid down once', () => {
    const style = captionStyleFor({ ...DEFAULT_CAPTIONS, preset: 'clean', position: 'chest' }, 1920)
    for (const scale of [1, 0.5]) {
      const w = 1920 * scale
      const h = 1080 * scale
      const canvas = createCanvas(w, h)
      const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D
      const layout = layoutSubtitle(cueOf(['Bright', 'colours'], 1), style, { width: 1920, height: 1080 }, ctx)
      drawSubtitle(ctx, layout, scale, (cw, ch) => createCanvas(cw, ch) as unknown as HTMLCanvasElement)
      const got = inked(ctx.getImageData(0, 0, w, h).data, w, h)
      const b = layout.bounds
      expect(Math.abs(got.x0 - b.x * scale)).toBeLessThanOrEqual(1.5)
      expect(Math.abs(got.y0 - b.y * scale)).toBeLessThanOrEqual(1.5)
      expect(Math.abs(got.x1 - (b.x + b.w) * scale)).toBeLessThanOrEqual(1.5)
      expect(Math.abs(got.y1 - (b.y + b.h) * scale)).toBeLessThanOrEqual(1.5)
      if (scale === 1) {
        // Just below and right of the outline at the line's last letter: shadow only, at its one alpha.
        const line = layout.blocks[0].lines[0]
        const last = line.runs[line.runs.length - 1]
        const data = ctx.getImageData(0, 0, w, h).data
        const x = Math.round(last.x + last.ink.right + style.outlinePx + style.shadowPx / 2)
        let alpha = 0
        for (let y = Math.round(line.baseline - 20); y < Math.round(line.baseline + 10); y++)
          alpha = Math.max(alpha, data[(y * w + x) * 4 + 3])
        expect(alpha / 255).toBeCloseTo(SHADOW_ALPHA, 1)
      }
    }
  })
})

describe('the sermon serif look', () => {
  const sermon = CAPTION_PRESETS.find((p) => p.id === 'sermon-serif')!.style
  it('sets a long word smaller so it stays inside the frame, and a short one at full size', () => {
    expect(fitFontPx(['whenever'], sermon, 1080)).toBe(sermon.fontSizePx)
    const long = fitFontPx(['understanding'], sermon, 1080)
    expect(long).toBeLessThan(sermon.fontSizePx)
    // Thirteen letters at the face's width fill no more than the frame less its margins.
    expect(13 * (sermon.letterEm ?? 0) * long).toBeLessThanOrEqual(1080 * 0.84)
  })

  it('stays white under a brand with a yellow accent: a look with no highlight keeps none', () => {
    const style = captionStyleFor(
      { on: true, wordsPerScreen: 1, position: 'middle', preset: 'sermon-serif', uppercase: false },
      1080,
      { text: '#FFFFFF', accent: '#FFD84D' }
    )
    expect(style.activeColor).toBe('#FFFFFF')
    const marker = captionStyleFor(
      { on: true, wordsPerScreen: 3, position: 'chest', preset: 'stack', uppercase: true },
      1080,
      { text: '#FFFFFF', accent: '#FFD84D' }
    )
    expect(marker.activeColor).toBe('#FFD84D')
  })
})

describe('plain one-word captions', () => {
  it('shows each word bare, lower-casing only a capital a sentence gave it', () => {
    const said = ['So', 'religion', 'kills', 'people,', 'and', 'God', 'saves', 'people.', 'Religion', 'never', 'says?"', 'I', 'know.', '"And', 'Jesus', 'wept."']
    const shown = plainWords(said.map((text) => ({ text, startSec: 0, endSec: 0 }))).map((w) => w.text)
    expect(shown).toEqual(['so', 'religion', 'kills', 'people', 'and', 'God', 'saves', 'people', 'religion', 'never', 'says', 'I', 'know', 'and', 'Jesus', 'wept'])
  })
  it('keeps the capital of a name that starts a sentence, when it is written with one elsewhere', () => {
    const said = ['I', 'tried', 'a', 'Pixel.', 'Pixel', 'phones', 'are', 'good.', 'The', 'Googlebook', 'is', 'not.']
    const shown = plainWords(said.map((text) => ({ text, startSec: 0, endSec: 0 }))).map((w) => w.text)
    expect(shown).toEqual(['I', 'tried', 'a', 'Pixel', 'Pixel', 'phones', 'are', 'good', 'the', 'Googlebook', 'is', 'not'])
  })
})

describe('built captions', () => {
  const sermon = captionStyleFor(
    { on: true, wordsPerScreen: 8, position: 'chest', preset: 'sermon-build', uppercase: true },
    1080,
    { text: '#FFFFFF', accent: '#FFD84D' }
  )

  it('breaks a sentence where the speaker does: at its end, at a pause, at a comma once it has words, at eight', () => {
    const words = said(['Even', 'if', 'you', 'were', 'the', 'one', 'who', 'let', 'go.', 'God', 'is', 'not', 'done,', 'and', 'he', 'restores.'])
    expect(buildGroups(words, 8).map((g) => g.map((w) => w.text).join(' '))).toEqual([
      'Even if you were the one who let',
      'go.',
      'God is not done, and he restores.'
    ])
    // A pause of more than six tenths of a second clears the screen.
    const paused = [...said(['When', 'I', 'pray']), { text: 'everything', startSec: 3, endSec: 3.4 }]
    expect(buildGroups(paused, 8).map((g) => g.length)).toEqual([3, 1])
  })

  it('never shows a dash or a stray mark as a word', () => {
    const cues = subtitleCues(said(['-', 'I', 'was', 'preaching', '...', 'there.']), 8, true, true)
    expect(cues.map((c) => c.words[c.active].text)).toEqual(['I', 'was', 'preaching', 'there'])
  })

  it('shows each word from when it is said and holds the sentence a moment after its last', () => {
    const words = [...said(['We', 'are', 'more', 'than', 'conquerors.']), ...said(['Amen.'], 6)]
    const cues = subtitleCues(words, 8, true, true)
    expect(cues.map((c) => c.active)).toEqual([0, 1, 2, 3, 4, 0])
    const last = cues[4]
    expect(last.end).toBeCloseTo(words[4].endSec + BUILD_HOLD_SEC, 5)
    // Plain: no punctuation on screen, and no capital a sentence gave.
    expect(last.words.map((w) => w.text)).toEqual(['we', 'are', 'more', 'than', 'conquerors'])
    // The next sentence starting sooner than the hold cuts it short.
    const close = [...said(['He', 'is', 'risen.']), ...said(['Amen.'], 2.15)]
    const held = subtitleCues(close, 8, true, true)[2]
    expect(held.end).toBeCloseTo(2.15, 5)
  })

  it('lays the sentence out whole and draws only the words said, the key ones in the accent', () => {
    expect(sermon.build).toBe(true)
    expect(sermon.keyColor).toBe('#FFD84D')
    expect(sermon.activeColor).toBe('#FFFFFF')
    const words = shownWords(
      [
        { id: 'w1', text: 'More', outStart: 1, outEnd: 1.3 },
        { id: 'w2', text: 'than', outStart: 1.4, outEnd: 1.6 },
        { id: 'w3', text: 'conquerors', outStart: 1.7, outEnd: 2.2 },
        { id: 'w4', text: 'through', outStart: 2.3, outEnd: 2.5 },
        { id: 'w5', text: 'him', outStart: 2.6, outEnd: 2.8 }
      ],
      { keys: ['w1', 'w2', 'w3'] }
    )
    const cues = subtitleCues(words, sermon.wordsPerGroup, true, true)
    const frame = { width: 1080, height: 1920 }
    const early = layoutSubtitle(cues[1], sermon, frame, fakeMeasurer())
    const late = layoutSubtitle(cues[4], sermon, frame, fakeMeasurer())
    const runs = (l: typeof early): { text: string; x: number; color: string; hidden?: boolean }[] =>
      l.blocks[0].lines.flatMap((line) => line.runs).filter((r) => r.text.trim())
    // Every word has its place from the first, so nothing moves as the sentence fills in.
    expect(runs(early).map((r) => r.x)).toEqual(runs(late).map((r) => r.x))
    expect(runs(early).map((r) => !!r.hidden)).toEqual([false, false, true, true, true])
    expect(runs(late).map((r) => r.color)).toEqual(['#FFD84D', '#FFD84D', '#FFD84D', '#FFFFFF', '#FFFFFF'])
    // What is drawn is what is said: the words not said yet are outside the bounds.
    expect(early.bounds.w).toBeLessThan(late.bounds.w)
  })
})

describe('landed lines', () => {
  const sermon = captionStyleFor(
    { on: true, wordsPerScreen: 3, position: 'middle', preset: 'sermon', uppercase: false },
    1080,
    { text: '#FFFFFF', accent: '#FFD84D' }
  )
  // A look that sets the landed line big in a heavier face (no sermon look does any more: see the next test).
  const landing = { ...sermon, keyFont: 'Inter ExtraBold', keyScale: 1.9 }
  const words = (texts: string[], keys: number[] = []): TranscriptWord[] =>
    said(texts).map((w, i) => (keys.includes(i) ? { ...w, key: true } : w))

  it('shows three words at a time, as said, and lets a key run finish its screen', () => {
    const w = words(['Look', 'at', 'the', 'flag', 'and', 'he', 'still', 'sits', 'down.', 'Every', 'week.'], [7, 8])
    // The landed line starts two words before its key run, so it reads as a phrase: "he still / sits down."
    expect(landedGroups(w, 3).map((g) => g.map((x) => x.text).join(' '))).toEqual([
      'Look at the',
      'flag and',
      'he still sits down.',
      'Every week.'
    ])
    // Never across a sentence's end.
    const after = words(['Amen.', 'Religion', 'kills', 'people.'], [2])
    expect(landedGroups(after, 3).map((g) => g.map((x) => x.text).join(' '))).toEqual(['Amen.', 'Religion kills', 'people.'])
  })

  it('keeps a look’s own red under a brand with a yellow accent', () => {
    const red = captionStyleFor(
      { on: true, wordsPerScreen: 3, position: 'middle', preset: 'sermon-red', uppercase: false },
      1080,
      { text: '#FFFFFF', accent: '#FFD84D' }
    )
    expect(red.keyColor).toBe('#FF3B30')
  })

  it('sets one word at a time in clean heavy capitals, no punctuation', () => {
    const word = captionStyleFor({ on: true, wordsPerScreen: 1, position: 'middle', preset: 'sermon-word', uppercase: true }, 1080)
    const cues = styleCues(words(['Just', 'be', 'a', 'good', 'believer.']), word)
    // Shown in capitals, so a sentence's own capital is let go with its punctuation.
    expect(cues.map((c) => c.words.map((w) => w.text))).toEqual([['just'], ['be'], ['a'], ['good'], ['believer']])
    expect(word.fontFamily).toBe('Inter ExtraBold')
    // The tall condensed version stays a look of its own.
    expect(captionStyleFor({ on: true, wordsPerScreen: 1, position: 'middle', preset: 'sermon-word-tall', uppercase: true }, 1080).fontFamily).toBe('Bebas Neue')
    // A long word still fits between the margins.
    expect(fitFontPx(['GLORIFYING'], word, 1080)).toBe(word.fontSizePx)
  })

  it('never picks out the word being said, whatever accent the brand brings', () => {
    expect(sermon.activeColor).toBe('#FFFFFF')
    expect(sermon.keyColor).toBe('#FFD84D')
  })

  it('keeps one face and size through a sermon clip: only the key words change, to yellow', () => {
    for (const preset of ['sermon', 'sermon-red', 'sermon-box']) {
      const look = captionStyleFor({ on: true, wordsPerScreen: 3, position: 'middle', preset, uppercase: false }, 1080)
      expect(look.keyFont, preset).toBeUndefined()
      expect(look.keyScale ?? 1, preset).toBe(1)
    }
    const frame = { width: 1080, height: 1920 }
    const cues = styleCues(words(['Look', 'at', 'the', 'flag', 'and', 'he', 'still', 'sits', 'down.'], [7, 8]), sermon)
    const runs = cues.flatMap((c) => layoutSubtitle(c, sermon, frame, fakeMeasurer()).blocks.flatMap((b) => b.lines.flatMap((l) => l.runs)))
    expect(new Set(runs.map((r) => r.font)).size).toBe(1)
    const keyed = cues.find((c) => c.words.some((w) => w.key))!
    const keyRuns = layoutSubtitle(keyed, sermon, frame, fakeMeasurer()).blocks.flatMap((b) => b.lines.flatMap((l) => l.runs))
    expect(keyRuns.filter((r) => r.text.trim() === 'sits' || r.text.trim() === 'down.').every((r) => r.color === '#FFD84D')).toBe(true)
    expect(keyRuns.filter((r) => r.text.trim() === 'still').every((r) => r.color === '#FFFFFF')).toBe(true)
  })

  it('sets a screen with a key word big in the heavy face, the key words in yellow on their own line', () => {
    const cues = styleCues(words(['He', 'still', 'sits', 'down.'], [2, 3]), landing)
    expect(cues.every((c) => landsLine(c, landing))).toBe(true)
    const layout = layoutSubtitle(cues[3], landing, { width: 1080, height: 1920 }, fakeMeasurer())
    const lines = layout.blocks[0].lines.map((l) => l.runs.filter((r) => r.text.trim()))
    expect(lines.map((l) => l.map((r) => r.text).join(' '))).toEqual(['He still', 'sits down.'])
    expect(lines[1].every((r) => r.color === '#FFD84D')).toBe(true)
    expect(lines[0].every((r) => r.color === '#FFFFFF')).toBe(true)
    expect(lines[0][0].font).toContain('Inter ExtraBold')
    // A screen with no key word stays small and white.
    const plain = styleCues(words(['and', 'he', 'said']), landing)
    expect(landsLine(plain[0], landing)).toBe(false)
  })

  it('never shows a dash Whisper wrote at a turn, punctuation kept or not', () => {
    expect(styleCues(words(['-', 'I', 'was', 'preaching.']), sermon).map((c) => c.words[c.active].text)).toEqual([
      'I',
      'was',
      'preaching.'
    ])
  })

  it('writes a quiet look in lower case', () => {
    const quiet = captionStyleFor({ on: true, wordsPerScreen: 3, position: 'middle', preset: 'sermon-quiet', uppercase: false }, 1080)
    expect(styleCues(words(['She', 'Was', 'healed.']), quiet)[0].words.map((w) => w.text)).toEqual(['she', 'was', 'healed.'])
  })
})
