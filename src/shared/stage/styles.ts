/**
 * The pages a speaker is cut out and stood on, as the most-watched church and podcast clips are designed: what
 * separates them is a page of their own under the speaker, not a caption font. Each
 * has a ground, how big the speaker stands and where, their colours, and words laid out for it (stage/words).
 *
 * Every number is in page pixels, 1080 by 1920.
 */

export const PAGE = { width: 1080, height: 1920 } as const

export const STAGE_IDS = ['duet', 'wall', 'strip', 'story', 'poster'] as const
export type StageId = (typeof STAGE_IDS)[number]

export interface StageStyle {
  id: StageId
  name: string
  /** The look in a few plain words, for the clip's version. */
  says: string
  /** The page's own flat colour. */
  ground: { color: string }
  speaker: {
    /** Their own colours under plain light, black and white, or a film's. */
    colour: 'natural' | 'mono' | 'film' | 'lit'
    /** Their face's height and where its middle sits. */
    face: number
    head: { x: number; y: number }
    /** The lowest row of the page they have to reach. */
    foot: number
    /** Where the top of their hair goes instead, however much of it they have: for words that stand behind it. */
    crown?: number
    /** The light shadow they cast on the page. */
    shadow?: { x: number; y: number; blur: number; alpha: number }
  }
  /** The room they were filmed in kept behind them, in a window of the page. */
  /** `above` is how far the room may carry on over the top of what was filmed, for words over a head filmed near it, and `chest`
   * how much darker it is from there down, for words that go there. */
  room?: { x: number; y: number; w: number; h: number; colour: 'dusk' | 'evening'; blur: number; above?: number; chest?: number }
}

/** The stage they were filmed on, filling the page, and them as near the foot of it as the recording lets them stand. */
const REAL_STAGE: NonNullable<StageStyle['room']> = { x: 0, y: 0, w: PAGE.width, h: PAGE.height, colour: 'evening', blur: 0, above: 190, chest: 0.08 }
const ON_STAGE: StageStyle['speaker'] = { colour: 'lit', face: 240, head: { x: 540, y: 640 }, foot: PAGE.height, crown: 480 }

export const STAGES: Record<StageId, StageStyle> = {
  // VOUS Church's type poster: the speaker on the stage they were filmed on, one word taller than their head behind them,
  // the rest small beside it. The wall behind is the church's own.
  wall: {
    id: 'wall',
    name: 'Behind them',
    says: 'on the real stage, the big word behind them',
    ground: { color: '#000000' },
    speaker: ON_STAGE,
    room: REAL_STAGE
  },
  // Lewis Howes and Steven Furtick: the same stage, and all the design in the words on their chest.
  duet: {
    id: 'duet',
    name: 'On the stage',
    says: 'on the real stage, the word that matters in a slanted serif',
    ground: { color: '#000000' },
    speaker: { ...ON_STAGE, face: 270, crown: 330 },
    room: { ...REAL_STAGE, above: 60, chest: 0.34 }
  },
  // Elevation's wide strip: a film's frame on black, the words that matter in capitals behind the speaker.
  strip: {
    id: 'strip',
    name: 'Film strip',
    says: 'a dark film strip, the big words behind them',
    ground: { color: '#000000' },
    speaker: { colour: 'film', face: 184, head: { x: 540, y: 760 }, foot: 1334, crown: 592 },
    room: { x: 0, y: 470, w: 1080, h: 864, colour: 'dusk', blur: 2.2 }
  },
  // The Moth's story page: the sentence waits on paper in grey and turns to ink as it is told.
  story: {
    id: 'story',
    name: 'Story page',
    says: 'a page of the story filling in as it is told',
    ground: { color: '#F6EFE2' },
    speaker: { colour: 'mono', face: 206, head: { x: 540, y: 1186 }, foot: 1920 }
  },
  poster: {
    id: 'poster',
    name: 'Red poster',
    says: 'black and white on a red poster, the big word behind them',
    ground: { color: '#E23A24' },
    speaker: { colour: 'mono', face: 268, head: { x: 540, y: 948 }, foot: 1920 }
  }
}

export function stageStyle(id: string | null | undefined): StageStyle | null {
  return id && id in STAGES ? STAGES[id as StageId] : null
}
