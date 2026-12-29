import type { CaptionStyle } from './types'

export interface CaptionPreset {
  id: string
  name: string
  style: CaptionStyle
}

const BASE: CaptionStyle = {
  wordsPerGroup: 4,
  fontFamily: 'Archivo Black',
  fontSizePx: 84,
  positionFrac: 0.72,
  textColor: '#F2F1EE',
  activeColor: '#FF6076',
  outlineColor: '#16151A',
  outlinePx: 8,
  shadowPx: 0,
  uppercase: true,
  activeScale: 1.08
}

/**
 * Named looks rather than a pile of sliders. Each is a whole configuration, so
 * switching preset changes size, position, colour and rhythm together, which is
 * how these actually differ in practice.
 */
export const CAPTION_PRESETS: CaptionPreset[] = [
  {
    id: 'feature',
    name: 'Feature',
    style: {
      ...BASE,
      // One word carries the frame; the sentence finishes quietly beneath it.
      wordsPerGroup: 5,
      fontFamily: 'Anton',
      fontSizePx: 112,
      positionFrac: 0.42,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 3,
      shadowPx: 0,
      uppercase: false,
      activeScale: 1,
      second: {
        fontFamily: 'Sora',
        fontSizePx: 42,
        textColor: '#ffffff',
        outlineColor: '#000000',
        outlinePx: 2,
        shadowPx: 3,
        uppercase: false,
        bold: true,
        gapPx: 96
      }
    }
  },
  {
    id: 'marker',
    name: 'Marker',
    style: {
      ...BASE,
      // A highlighter pen: one word at a time on a block of colour, dark text.
      wordsPerGroup: 1,
      fontSizePx: 78,
      positionFrac: 0.28,
      textColor: '#16151a',
      activeColor: '#16151a',
      outlinePx: 12,
      shadowPx: 0,
      uppercase: false,
      activeScale: 1,
      boxColor: '#c8f04a'
    }
  },
  {
    id: 'headline',
    name: 'Headline',
    style: {
      ...BASE,
      // Condensed and enormous, sitting high like a cover line.
      wordsPerGroup: 2,
      fontFamily: 'Anton',
      fontSizePx: 132,
      positionFrac: 0.68,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 4,
      shadowPx: 0,
      uppercase: true,
      activeScale: 1
    }
  },
  {
    id: 'plate',
    name: 'Plate',
    style: {
      ...BASE,
      // One word on a solid block, centred. The plate does the legibility work,
      // so there is no outline and no per-word colour change.
      wordsPerGroup: 1,
      fontSizePx: 86,
      positionFrac: 0.5,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlinePx: 14,
      shadowPx: 0,
      uppercase: true,
      activeScale: 1,
      boxColor: '#08080b'
    }
  },
  {
    id: 'stack',
    name: 'Stack',
    style: {
      ...BASE,
      // Two lines of heavy uppercase with the spoken line picked out in yellow,
      // over a hard black edge that survives any background.
      wordsPerGroup: 5,
      fontSizePx: 74,
      positionFrac: 0.34,
      textColor: '#ffffff',
      activeColor: '#ffd400',
      outlineColor: '#000000',
      outlinePx: 9,
      shadowPx: 0,
      uppercase: true,
      activeScale: 1.05
    }
  },
  {
    id: 'sermon',
    name: 'Sermon',
    style: {
      ...BASE,
      // Lecrae's Shorts (docs/research/sermon-clips.md, "The owner's next three"): three words at a time at
      // most, small and clean in Inter, as said, punctuation and all, over the chest. The words the preacher
      // lands on turn yellow in the same face and size, so the clip keeps one look from start to end: a line
      // set big in a heavier face read as a second style dropped into the clip (the owner, 21 November 2026).
      // Capitals 2.2% of the frame's height, the middle of 56 sermon clips measured,
      // with a thin dark edge: at two thirds of that and with a shadow alone they were lost on a cream jumper.
      steady: true,
      bare: true,
      stops: true,
      wordsPerGroup: 3,
      fontFamily: 'Inter SemiBold',
      fontSizePx: 74,
      letterEm: 0.58,
      keyColor: '#FFD84D',
      positionFrac: 0.56,
      positions: { middle: 0.56, chest: 0.63, bottom: 0.73 },
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 3,
      shadowPx: 3,
      uppercase: false,
      activeScale: 1
    }
  },
  {
    id: 'sermon-red',
    name: 'Sermon red',
    style: {
      ...BASE,
      // The words landed on in red, as Lecrae lands "That ain't biblical": otherwise the Sermon look, three
      // words at a time in Inter, one face and size throughout. The red is the look's own, whatever accent
      // the brand brings.
      steady: true,
      wordsPerGroup: 3,
      fontFamily: 'Inter SemiBold',
      fontSizePx: 54,
      letterEm: 0.58,
      keyColor: '#FF3B30',
      ownKey: true,
      positionFrac: 0.52,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 3,
      uppercase: false,
      activeScale: 1
    }
  },
  {
    id: 'voices',
    name: 'Condensed, coloured by voice',
    style: {
      ...BASE,
      // Flagrant's Shorts (measured): three or four words at a time in small condensed capitals, a little below
      // the middle, the guest (the voice heard most) in yellow and the hosts in white, with a thin black edge.
      // Nothing marks the word being said: the colour says who is talking.
      wordsPerGroup: 3,
      fontFamily: 'Anton',
      fontSizePx: 108,
      bare: true,
      steady: true,
      ownKey: true,
      positionFrac: 0.6,
      positions: { middle: 0.6, chest: 0.6 },
      textColor: '#F6F04E',
      activeColor: '#F6F04E',
      otherColor: '#FFFFFF',
      outlineColor: '#000000',
      outlinePx: 3,
      shadowPx: 2,
      uppercase: true,
      activeScale: 1
    }
  },
  {
    id: 'slant',
    name: 'Slanted, keywords in yellow',
    style: {
      ...BASE,
      // Impaulsive's Shorts (measured): two or three words at a time in a heavy sans slanted forward, white
      // with a soft shadow, the words the speaker leans on in yellow (the edit's keys), about 58 px tall on a
      // 1080 × 1920 frame and low on it. Nothing marks the word being said.
      wordsPerGroup: 3,
      fontFamily: 'Inter ExtraBold',
      fontSizePx: 74,
      letterEm: 0.6,
      italic: true,
      bare: true,
      // Its yellow and white are the look itself, whatever the brand's colours.
      steady: true,
      ownKey: true,
      positionFrac: 0.82,
      positions: { bottom: 0.82 },
      textColor: '#ffffff',
      activeColor: '#ffffff',
      keyColor: '#FFE81A',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 3,
      uppercase: false,
      activeScale: 1
    }
  },
  {
    id: 'sermon-word',
    name: 'Sermon one word',
    style: {
      ...BASE,
      // Rodney Howard-Browne's Shorts (the owner's reference): one word at a time, as said, in clean heavy
      // capitals at the middle of the frame, white with a soft shadow, about 57 px tall on a 1080 × 1920 frame.
      // No punctuation, nothing picked out.
      wordsPerGroup: 1,
      fontFamily: 'Inter ExtraBold',
      fontSizePx: 96,
      letterEm: 0.6,
      plain: true,
      positionFrac: 0.52,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 3,
      uppercase: true,
      activeScale: 1
    }
  },
  {
    id: 'sermon-word-tall',
    name: 'Sermon one word, tall',
    style: {
      ...BASE,
      // 2819 Church's Shorts: one word at a time in tall condensed capitals, big and white in the middle.
      wordsPerGroup: 1,
      fontFamily: 'Bebas Neue',
      fontSizePx: 230,
      // Bebas Neue's capitals run about 0.36 of the size each: a longer word fits by shrinking.
      letterEm: 0.3,
      plain: true,
      positionFrac: 0.52,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 4,
      uppercase: true,
      activeScale: 1
    }
  },
  {
    id: 'sermon-quiet',
    name: 'Sermon quiet',
    style: {
      ...BASE,
      // The Life Church's newest Shorts: small lower-case words, three at a time, as said, under a hook card.
      // Lecrae's set the same look a fifth bigger (CaptionSpec.size 1.2), and neither runs a page over its count.
      steady: true,
      exact: true,
      wordsPerGroup: 3,
      fontFamily: 'Inter SemiBold',
      fontSizePx: 48,
      letterEm: 0.56,
      lowercase: true,
      positionFrac: 0.52,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 3,
      uppercase: false,
      activeScale: 1
    }
  },
  {
    id: 'sermon-box',
    name: 'Sermon square',
    style: {
      ...BASE,
      // Under a square picture on black: three words at a time, white on the black, the key words in yellow.
      steady: true,
      wordsPerGroup: 3,
      fontFamily: 'Inter SemiBold',
      fontSizePx: 58,
      letterEm: 0.58,
      keyColor: '#FFD84D',
      positionFrac: 0.84,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 0,
      uppercase: false,
      activeScale: 1
    }
  },
  {
    id: 'sermon-build',
    name: 'Sermon build',
    style: {
      ...BASE,
      // Elevation's Shorts: the sentence building word by word as it is said, up to three lines, then clearing;
      // the words leant on in yellow.
      wordsPerGroup: 8,
      fontFamily: 'Inter ExtraBold',
      fontSizePx: 60,
      letterEm: 0.6,
      plain: true,
      build: true,
      keyColor: '#FFD84D',
      positionFrac: 0.66,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 2,
      shadowPx: 3,
      uppercase: true,
      activeScale: 1
    }
  },
  {
    id: 'sermon-serif',
    name: 'Sermon serif',
    style: {
      ...BASE,
      // The Life Church's own Shorts (docs/research/sermon-clips.md, "The church's own clips"): one word at a
      // time in a bold display serif, as said, white with a soft shadow and the thinnest dark edge, over the
      // preacher's chest. No highlight: the word on screen is the word being said.
      wordsPerGroup: 1,
      fontFamily: 'DM Serif Display',
      // About 70% of the frame for a word like "whenever", as the church's own clips set it.
      fontSizePx: 180,
      // DM Serif Display's lower case averages 0.515 em (measured from the font): a longer word fits by shrinking.
      letterEm: 0.52,
      plain: true,
      positionFrac: 0.5,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 2,
      shadowPx: 5,
      uppercase: false,
      activeScale: 1
    }
  },
  // The owner's six reference reels (docs/research/sermon-clips.md, "The owner's six reels, 22 November"): small,
  // still captions that change with each word or two, no pop and no highlight, each in a face of its own. Sizes
  // are the measured cap heights on a 720 × 1280 reel, at 1080 × 1920; a caption's size is its face's Windows
  // ascent and descent, as libass sets it (shared/motion/fonts).
  {
    id: 'film-word',
    name: 'Film, one word',
    style: {
      ...BASE,
      // "He shows us": one heavy capital word at a time, off-white like the film look's highlights, low on the
      // chest, no outline or shadow; punctuation gone, apostrophes kept. Cap height 72 px.
      wordsPerGroup: 1,
      fontFamily: 'Inter ExtraBold',
      fontSizePx: 120,
      letterEm: 0.58,
      plain: true,
      positionFrac: 0.66,
      textColor: '#F0F0E7',
      activeColor: '#F0F0E7',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 0,
      uppercase: true,
      activeScale: 1
    }
  },
  {
    id: 'whisper',
    name: 'Whisper',
    style: {
      ...BASE,
      // The worship reel: one small italic serif word at a time, as said, punctuation and all, white at the dead
      // middle, nothing round it, like whispered subtitles. Cap height 54 px.
      wordsPerGroup: 1,
      fontFamily: 'Instrument Serif Italic',
      fontSizePx: 98,
      letterEm: 0.33,
      steady: true,
      positionFrac: 0.52,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 0,
      uppercase: false,
      activeScale: 1
    }
  },
  {
    id: 'stage-caps',
    name: 'Stage capitals',
    style: {
      ...BASE,
      // "If I have nothing": tiny, tight grotesque capitals, one or two words, commas and quotes kept, white at
      // the middle over a moving stage camera. Cap height 45 px.
      wordsPerGroup: 2,
      fontFamily: 'Instrument Sans Bold',
      fontSizePx: 84,
      letterEm: 0.48,
      steady: true,
      positionFrac: 0.52,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 0,
      uppercase: true,
      activeScale: 1
    }
  },
  {
    id: 'wide-caps',
    name: 'Wide capitals',
    style: {
      ...BASE,
      // "I came to save a life": one or two words in very wide, very heavy capitals at the middle, set smaller
      // rather than wrapped when they run long. Cap height 50 px.
      wordsPerGroup: 2,
      fontFamily: 'Archivo Expanded Black',
      fontSizePx: 109,
      letterEm: 0.64,
      plain: true,
      positionFrac: 0.52,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 0,
      uppercase: true,
      activeScale: 1
    }
  },
  {
    id: 'serif-caps',
    name: 'Serif capitals',
    style: {
      ...BASE,
      // "Planted in the house": one or two words in condensed serif capitals, letters close, white at the dead
      // middle over one long stage shot. Cap height 64 px.
      wordsPerGroup: 2,
      fontFamily: 'Instrument Serif',
      fontSizePx: 116,
      letterEm: 0.38,
      plain: true,
      positionFrac: 0.52,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 0,
      uppercase: true,
      activeScale: 1
    }
  },
  {
    id: 'editorial',
    name: 'Editorial',
    style: {
      ...BASE,
      // "Not every delay": small sans lines in a narrow column on the chest, filling in place word by word, the
      // names, numbers and themes swapped into a 1.5× italic serif on the same baseline. As said, punctuation
      // kept. Cap height 45 px.
      wordsPerGroup: 6,
      fontFamily: 'Instrument Sans Bold',
      fontSizePx: 84,
      letterEm: 0.3,
      steady: true,
      build: true,
      keyFace: 'Instrument Serif Italic',
      keyScale: 1.5,
      wrapFrac: 0.5,
      positionFrac: 0.66,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 0,
      uppercase: false,
      activeScale: 1
    }
  },
  {
    id: 'sentence',
    name: 'Sentence',
    style: {
      ...BASE,
      // Sentence case, no shouting, sitting low. For talking heads where the
      // face is the subject and the words are support.
      wordsPerGroup: 4,
      fontFamily: 'Sora',
      fontSizePx: 46,
      positionFrac: 0.17,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 3,
      shadowPx: 3,
      uppercase: false,
      activeScale: 1,
      bold: true
    }
  },
  {
    id: 'chop',
    name: 'Chop Shop',
    style: BASE
  },
  {
    // A podcast cold open's captions, as Deep End with Lecrae sets them (measured): plain white semibold, three
    // words to a page that swap on a cut, a soft shadow and no edge, low in a wide frame (position chest). Its
    // letters are 110 px to the em in a 1080p frame; sizes here are libass's, the face's ascent and descent
    // together (1.21 em for Inter), and a wide frame sets them at three quarters.
    id: 'cold-open',
    name: 'Cold open',
    style: {
      ...BASE,
      fontFamily: 'Inter SemiBold',
      wordsPerGroup: 3,
      fontSizePx: 178,
      textColor: '#FFFFFF',
      activeColor: '#FFFFFF',
      outlinePx: 0,
      shadowPx: 5,
      uppercase: false,
      activeScale: 1,
      steady: true
    }
  },
  {
    // As the most-watched podcast clips set them (docs/research/podcasts.md; Bobbi Althoff's own clips,
    // measured): a phrase at a time in bold white capitals with a thin dark edge and a soft shadow, two short
    // lines whose capitals stand 3.5% of the frame's height, the foot of the last about three quarters of the
    // way down, every word white, nothing growing as it is said.
    id: 'podcast',
    name: 'Podcast',
    style: {
      ...BASE,
      fontFamily: 'Inter ExtraBold',
      wordsPerGroup: 5,
      fontSizePx: 112,
      positionFrac: 0.78,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 6,
      shadowPx: 4,
      activeScale: 1,
      // Every word white, a brand's accent or not.
      steady: true
    }
  },
  {
    id: 'punch',
    name: 'Punch',
    style: {
      ...BASE,
      wordsPerGroup: 3,
      fontSizePx: 104,
      positionFrac: 0.62,
      outlinePx: 12,
      activeScale: 1.16
    }
  },
  {
    id: 'lower',
    name: 'Lower third',
    style: {
      ...BASE,
      wordsPerGroup: 6,
      fontSizePx: 62,
      positionFrac: 0.86,
      outlinePx: 6,
      activeScale: 1.0
    }
  },
  {
    // As Colin & Samir caption their Shorts (measured): a short phrase at a time in small white sentence case,
    // no edge, a soft shadow, every word white and nothing growing as it is said, with no comma or full stop
    // hanging off a phrase.
    id: 'note',
    name: 'Note',
    style: {
      ...BASE,
      fontFamily: 'Inter SemiBold',
      wordsPerGroup: 5,
      fontSizePx: 64,
      positionFrac: 0.66,
      textColor: '#ffffff',
      activeColor: '#ffffff',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 3,
      uppercase: false,
      activeScale: 1,
      steady: true,
      bare: true,
      // Their chest is lower than most looks': under the hands, about seven tenths down.
      positions: { chest: 0.72 }
    }
  },
  // Tech (docs/research/tech-content.md, measured on every frame). Every one is still: a page shows whole on one
  // frame and is replaced on one frame, with nothing growing or lighting as it is said. Sizes are libass's (the
  // face's Windows ascent and descent together) in a 1080 by 1920 frame, worked from the capitals' height.
  {
    // The owner's own tech videos: one to three words a page ("a Pixel", "the phone connection"), lower case but
    // names, no punctuation, white Montserrat Bold (its stems match theirs; SemiBold's are a fifth thinner) with a
    // solid black edge a quarter of the capitals' height, no shadow, no box. In their long-form the capitals stand
    // 5.3% of the height with the baseline 0.90 down, and the look keeps that there (measured), as the owner asked
    // for their own tech long-form (2026-11-29). In a Short its capitals stand 3% of the height.
    id: 'tech',
    name: 'Tech',
    style: {
      ...BASE,
      fontFamily: 'Montserrat Bold',
      wordsPerGroup: 3,
      exact: true,
      fontSizePx: 113,
      textColor: '#FFFFFF',
      activeColor: '#FFFFFF',
      outlineColor: '#000000',
      outlinePx: 14,
      shadowPx: 0,
      uppercase: false,
      activeScale: 1,
      plain: true,
      measured: { cap: 0.053, foot: 0.9, outlineOfCap: 0.25 }
    }
  },
  {
    // MKBHD's Shorts: one to three words in white capitals of a bold geometric sans (Poppins-like; Figtree Bold runs
    // as wide for its height, where Montserrat ran 10% wider), a thin black edge (0.046 of the capitals) and a small
    // hard shadow, punctuation kept. Capitals 2.8% of the height, the baseline 0.773 down.
    id: 'tech-caps',
    name: 'Tech capitals',
    style: {
      ...BASE,
      fontFamily: 'Figtree Bold',
      wordsPerGroup: 3,
      exact: true,
      fontSizePx: 94,
      textColor: '#FFFFFF',
      activeColor: '#FFFFFF',
      outlineColor: '#000000',
      outlinePx: 3,
      shadowPx: 2,
      uppercase: true,
      activeScale: 1,
      steady: true,
      positions: { chest: 0.782, bottom: 0.782 }
    }
  },
  {
    // Dave2D's Shorts: a word or a term a page in white sentence case with a soft shadow and no edge, under the
    // chin (the baseline 0.512 down), the key term in amber #FFBA12. Capitals 2.4% of the height. His face is a
    // wide rounded one, wider than any bundled; Montserrat Bold is the nearest, set a little large to meet it.
    id: 'tech-key',
    name: 'Tech key word',
    style: {
      ...BASE,
      fontFamily: 'Montserrat Bold',
      wordsPerGroup: 2,
      exact: true,
      fontSizePx: 96,
      textColor: '#FFFFFF',
      activeColor: '#FFFFFF',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 3,
      uppercase: false,
      activeScale: 1,
      steady: true,
      keyColor: '#FFBA12',
      ownKey: true,
      positions: { chest: 0.522, middle: 0.522 }
    }
  },
  {
    // JerryRigEverything's Shorts: one word at a time in lower case, as said, white semibold with a soft shadow
    // and no edge, low (the baseline 0.821 down). Tall letters 4.6% of the height in a face narrower than Inter, so
    // set between his height and his width.
    id: 'tech-word',
    name: 'Tech one word',
    style: {
      ...BASE,
      fontFamily: 'Inter SemiBold',
      wordsPerGroup: 1,
      fontSizePx: 132,
      textColor: '#FFFFFF',
      activeColor: '#FFFFFF',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 3,
      uppercase: false,
      activeScale: 1,
      steady: true,
      lowercase: true,
      positions: { chest: 0.835, bottom: 0.835 }
    }
  },
  {
    // The split-screen tech Short (pictures in a strip across the top, the speaker under it): one word a page as
    // said, white bold grotesque set tight with a soft shadow, the key word lemon #F9FD61 half as big again on the
    // same baseline. Lower case 3% of the height; the baseline 0.585 down on a split, 0.33 over a picture filling
    // the frame, 0.63 over the speaker alone. Its face is narrower than Inter, so Inter is set closer to meet it.
    id: 'tech-split',
    name: 'Tech split word',
    style: {
      ...BASE,
      fontFamily: 'Inter SemiBold',
      wordsPerGroup: 1,
      exact: true,
      fontSizePx: 87,
      tracking: -0.06,
      textColor: '#FFFFFF',
      activeColor: '#FFFFFF',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 3,
      uppercase: false,
      activeScale: 1,
      steady: true,
      keyColor: '#F9FD61',
      ownKey: true,
      keyFace: 'Inter SemiBold',
      keyScale: 1.5,
      positions: { chest: 0.64, middle: 0.64, bottom: 0.64 },
      sits: { split: 0.4, cutaway: 0.34 }
    }
  },
  {
    // The owner's pick for their split Shorts (8 and 9 December 2026, their "brightness," and "available"), on the whole
    // time: one word a page in lower case, its comma or full stop kept, no word picked out, in a white bold Helvetica set
    // so tight the letters touch. TeX Gyre Heros Bold, sized and tracked over their "available": 0.083 em closer, a
    // pixel or two off their letters at 1080p. Its baseline is the split word's.
    id: 'split-white',
    name: 'Split word, white',
    style: {
      ...BASE,
      fontFamily: 'TeXGyreHeros-Bold',
      wordsPerGroup: 1,
      exact: true,
      fontSizePx: 171,
      letterEm: 0.35,
      tracking: -0.058,
      textColor: '#FFFFFF',
      activeColor: '#FFFFFF',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 2,
      uppercase: false,
      activeScale: 1,
      steady: true,
      lowercase: true,
      bare: true,
      stops: true,
      positions: { chest: 0.6455, middle: 0.6455, bottom: 0.6455 },
      sits: { split: 0.4055, cutaway: 0.3455 }
    }
  },
  {
    // Varun Mayya's news Shorts: two to four words in yellow sentence case on a black rounded plate, small
    // (capitals 1.7% of the height), the baseline 0.744 down, on the pages too.
    id: 'news-box',
    name: 'News box',
    style: {
      ...BASE,
      fontFamily: 'Inter SemiBold',
      wordsPerGroup: 4,
      exact: true,
      fontSizePx: 58,
      textColor: '#FFFF00',
      activeColor: '#FFFF00',
      outlineColor: '#000000',
      outlinePx: 12,
      shadowPx: 0,
      uppercase: false,
      activeScale: 1,
      steady: true,
      boxColor: '#000000',
      positions: { chest: 0.75, bottom: 0.75 }
    }
  },
  {
    // Jeff Su's Shorts: two to four words in dark sentence case on a light grey rounded plate, small (letters 1.9%
    // of the height), the plate from 0.751 to 0.788 down.
    id: 'news-pill',
    name: 'News pill',
    style: {
      ...BASE,
      fontFamily: 'Inter SemiBold',
      wordsPerGroup: 4,
      exact: true,
      fontSizePx: 57,
      textColor: '#1A1A1A',
      activeColor: '#1A1A1A',
      outlineColor: '#B4B4B4',
      outlinePx: 7,
      shadowPx: 0,
      uppercase: false,
      activeScale: 1,
      steady: true,
      boxColor: '#B4B4B4',
      positions: { chest: 0.784, bottom: 0.784 }
    }
  },
  {
    // Cleo Abram's Shorts: three to five words on one line in small white grotesque capitals (Instrument Sans Bold
    // runs as wide for its height), no plate, a faint shadow; capitals 1.6% of the height, the baseline 0.799 down.
    id: 'tech-small-caps',
    name: 'Tech small capitals',
    style: {
      ...BASE,
      fontFamily: 'Instrument Sans Bold',
      wordsPerGroup: 4,
      exact: true,
      fontSizePx: 58,
      textColor: '#FFFFFF',
      activeColor: '#FFFFFF',
      outlineColor: '#000000',
      outlinePx: 0,
      shadowPx: 2,
      uppercase: true,
      activeScale: 1,
      steady: true,
      positions: { chest: 0.807, bottom: 0.807 }
    }
  },
  {
    // TechLinked's news Shorts: two lines of two to four words in white heavy sentence case with a black edge,
    // bigger than the rest (capitals 3.2% of the height), lines up to 0.79 of the width, the last baseline 0.792 down.
    // Their letters are set tight; Inter's run wider, so it is set a little smaller on a wider line to break the same.
    id: 'news-big',
    name: 'News big',
    style: {
      ...BASE,
      fontFamily: 'Inter ExtraBold',
      wordsPerGroup: 4,
      fontSizePx: 96,
      wrapFrac: 0.9,
      textColor: '#FFFFFF',
      activeColor: '#FFFFFF',
      outlineColor: '#000000',
      outlinePx: 7,
      shadowPx: 0,
      uppercase: false,
      activeScale: 1,
      steady: true,
      positions: { chest: 0.8, bottom: 0.8 }
    }
  },
  {
    id: 'clean',
    name: 'Clean',
    style: {
      ...BASE,
      fontFamily: 'Sora',
      fontSizePx: 70,
      uppercase: false,
      activeColor: '#F2F1EE',
      outlinePx: 6,
      activeScale: 1.0,
      shadowPx: 4
    }
  },
  {
    id: 'karaoke',
    name: 'Karaoke',
    style: {
      ...BASE,
      wordsPerGroup: 5,
      fontSizePx: 76,
      positionFrac: 0.78,
      textColor: '#8B8880',
      activeColor: '#F2F1EE',
      activeScale: 1.12
    }
  }
]

/** The tech looks the planner may name (docs/research/tech-content.md): the owner's own, then the big channels' Shorts. */
export const TECH_CAPTION_LOOKS = ['tech', 'tech-caps', 'tech-key', 'tech-word', 'tech-split', 'split-white', 'news-box', 'news-pill', 'tech-small-caps', 'news-big'] as const

export function presetById(id: string): CaptionPreset {
  return CAPTION_PRESETS.find((p) => p.id === id) ?? CAPTION_PRESETS[0]
}
