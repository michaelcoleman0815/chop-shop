import type { CaptionSpec, TightenSpec } from '../edit/schema'
import type { Look } from '../edit/look'
import { STAGES, type StageId } from '../stage/styles'
import { profileById } from '../raw/profiles'

/**
 * How a kind of long recording is clipped: how long a clip runs, how many a
 * recording of a given length holds, which pauses and sounds a clip keeps,
 * and how it is tightened. The cutting profiles (shared/raw/profiles) set the
 * tightening; the lengths are the ones that travel for each kind of moment
 * (docs/research/raw-footage.md, section 5).
 */

/**
 * The picture as it looks to somebody in the room: a touch of contrast and crispness against a wide recording made
 * larger, and nothing tinted, darkened or muted. The stage's own light is taken off the faces first
 * (shared/clipping/skin). 59 of the 60 sermon clips measured are in natural colour.
 */
const NATURAL: Look = { contrast: 0.06, sharpen: 0.2 }

export type ClipProfileId = 'church' | 'podcast' | 'livestream' | 'talk'

export interface ClipProfile {
  id: ClipProfileId
  /** How the reply names a clip's kind of recording: "the service", "the podcast". */
  name: string
  /** The kind of moment, for the chips: "Sermon", "Podcast". */
  label: string
  minSec: number
  maxSec: number
  /**
   * The longest a clip of this kind may run when its moment needs the room, past maxSec: what the platform it is
   * posted to allows. A model is told it may go this far, and its pick is ended sooner only past it; maxSec stays
   * where clips usually land, and what measuring makes. Absent, maxSec is the longest too.
   */
  longestSec?: number
  /**
   * The shortest a model's pick may be and still be left as it is. Under minSec one is otherwise run on into the next
   * sentences to reach it, past the line it was picked to end on.
   */
  shortestSec?: number
  /** Where a clip of this kind usually lands, inside the bounds. */
  targetSec: number
  /** One clip for about this many minutes of usable talk. */
  minutesPerClip: number
  maxClips: number
  /** A model's pick it scored under this is not made, however few that leaves: a set is never padded to a number. */
  least?: number
  /** Pauses up to this long stay in a clip: prayer pauses in a service, a beat before a punchline. */
  keepPauseSec: number
  /** The tightening a clip gets, from the cutting profile; null leaves pauses alone. */
  tighten: TightenSpec | null
  /** Laughter in a pause stays, whatever its length. */
  keepsLaughter: boolean
  /**
   * Each clip heard again closely and the lines he broke off and began again cut ("religion never- religion
   * never points"), as a church's editor cuts them (shared/clipping/restarts).
   */
  restarts?: boolean
  /**
   * A voice in a room: the room taken down by as much as turning the voice up would let it be heard, and the
   * pauses that are only room dipped (edit/audio Voice.room, main/render/levels).
   */
  room?: boolean
  /** The guidance the clip finder's prompt has for it (main/clips GENRE_NOTE). */
  genre: string
  /** How its clips are captioned, unless the brand has a look of its own. */
  captions?: Partial<CaptionSpec>
  /** A soft bed under each clip, made for it (main/pads), and where it sits against the voice. */
  bed?: { levelDb: number; duckDb: number }
  /**
   * A closer frame on every beat: 1.2 is chest-up where the crop alone shows the speaker waist-up. As a size for the
   * speaker's face instead (a share of the frame's height), it goes only as close as that needs, up to `most`.
   */
  zoom?: number | { face: number; most: number }
  /**
   * Where that closer frame sits, from the top of the picture (0) to its foot (1); absent, the middle.
   * From the top, it keeps heads and leaves out the foot of the picture, where a stream lays its
   * lower thirds and scripture.
   */
  zoomAt?: number
  /** A grade over the picture (edit/look). */
  look?: Look
  /** The light on the speaker's face measured, and its colour taken off (shared/clipping/skin). */
  skin?: boolean
  /** How long the picture runs on past the last word. */
  endSec?: number
  /** Rows of the recording from here down are the heads in front of the stage, as a share of its height: a page never shows them. */
  floor?: number
  /** Jumps left by words taken out are hidden with a punch-in, wide and close in turn (edit/jumps). */
  hidesJoins?: boolean
  /**
   * Looks a set of clips takes in turn, so no two in a row look alike, as the churches the owner follows post
   * theirs: each its own captions, framing and hook. A look's settings stand in for the profile's.
   */
  looks?: ClipLook[]
}

/** One of the looks a set of clips takes in turn. */
export interface ClipLook {
  name: string
  /** The look in a few plain words, for the clip's version: "a square picture on black". */
  says: string
  captions: Partial<CaptionSpec>
  zoom?: number
  zoomAt?: number
  /**
   * The clip's hook on screen: a title across the top, or a white card for its first seconds. A look has no picture boxed
   * on black: the owner, of a sermon clip that was one, "this one is horrible, NEVER AGAIN" (29 December 2026).
   */
  hook?: { style: 'title' | 'card'; place: 'top' | 'middle' | 'chest'; sec: number | null }
  /** Its own grade (edit/look), in place of the profile's. */
  look?: Look
  /**
   * On a page of the speaker's own (shared/stage), where this computer can make one. The rest of the look is what the
   * clip wears if its page cannot be made after all.
   */
  stage?: StageId
  /** Its big word goes over their head, so there can be nothing written on the wall there. */
  needsWall?: boolean
  /** Into its first frame and out of its last: a white flash in, a fade to black at the end (edit fade). */
  fade?: { inSec?: number; outSec?: number; color?: 'black' | 'white' }
}

/** The longest a Short runs: YouTube Shorts and Instagram Reels both take three minutes. */
export const SHORT_LONGEST_SEC = 180

/** The cutting profile's tightening, as a clip takes it. */
function tightenOf(id: string, fallback: TightenSpec | null): TightenSpec | null {
  const p = profileById(id)
  if (!p) return fallback
  return p.tighten ? { maxGapSec: p.tighten.maxGapSec, padSec: p.tighten.padSec, fillers: p.fillers } : null
}

/** What a clip on its stage wears if the page cannot be made: the plain captions, and no card. */
const ON_THE_STAGE: Pick<ClipLook, 'captions' | 'look'> = {
  captions: { preset: 'sermon', wordsPerScreen: 3, position: 'middle', uppercase: false },
  look: NATURAL
}

export const CLIP_PROFILES: Record<ClipProfileId, ClipProfile> = {
  church: {
    id: 'church',
    name: 'the service',
    label: 'Sermon',
    // The owner's own rules for them (28 December 2026): half a minute to a minute, 75 to 150 words, and up to about a
    // hundred seconds only for a story that earns it. The rest of the rules are in the picker's words (main/clips).
    minSec: 30,
    maxSec: 60,
    longestSec: 100,
    // One that lands in twenty ends there, rather than running on to make thirty.
    shortestSec: 20,
    targetSec: 45,
    // A few good ones: a sermon holds a handful of moments a stranger would stop for, not ten.
    minutesPerClip: 6,
    maxClips: 5,
    // Only the genuinely strong ones.
    least: 70,
    // Pauses stay, as they do in the clips that travel: a preacher's second of quiet is part of the line. A longer one
    // comes down to half a second, which leaves enough out for the join to be hidden as any other (edit/jumps), so no
    // cut jumps inside one framing.
    keepPauseSec: 1.5,
    tighten: { maxGapSec: 1.5, padSec: 0.25, fillers: false },
    // A beat after the last word on a full, bright picture, never a fade over it.
    endSec: 0.5,
    keepsLaughter: true,
    restarts: true,
    // One camera: where words come out, the frame goes closer and back, so the join reads as a cut between two shots.
    hidesJoins: true,
    // A service is recorded from across a room, often quietly: turned up to -14 LUFS, the air handling comes up too.
    room: true,
    genre: 'sermon',
    // Three words at a time in small white Inter over the chest, the line he lands in yellow.
    captions: { preset: 'sermon', wordsPerScreen: 3, position: 'middle', uppercase: false },
    // No bed: the chords the app makes itself filled every pause and sounded generated, which the owner never wants (29
    // December 2026). The voice and the room it is in carry the clip.
    // Waist-up with the hands in it: as wide as an upright frame goes, and closer only where he is far away.
    zoom: { face: 0.155, most: 1.15 },
    zoomAt: 0,
    look: NATURAL,
    // The stage's coloured light taken off his face.
    skin: true,
    floor: 0.92,
    // On the church's own stage, the design all in the words, and the two of them in turn (the owner's pick, 28 December
    // 2026: "Both, I like variety"). The plain one is for a computer that cannot cut the speaker out: its card says what a
    // story is about, under his face, and is gone before the captions start.
    looks: [
      { ...ON_THE_STAGE, name: 'behind', says: STAGES.wall.says, stage: 'wall', needsWall: true },
      { ...ON_THE_STAGE, name: 'serif', says: STAGES.duet.says, stage: 'duet' },
      {
        name: 'house',
        says: 'full frame in natural colour',
        captions: { preset: 'sermon', wordsPerScreen: 3, position: 'middle', uppercase: false },
        hook: { style: 'card', place: 'chest', sec: 2.5 },
        look: NATURAL
      }
    ]
  },
  podcast: {
    id: 'podcast',
    name: 'the podcast',
    label: 'Podcast',
    minSec: 30,
    maxSec: 90,
    // A Short runs to three minutes, and the most-watched podcast Shorts often run one to two: an answer or a
    // story told whole keeps the room it needs, rather than ending at the 90 seconds most clips land inside.
    longestSec: SHORT_LONGEST_SEC,
    targetSec: 55,
    minutesPerClip: 4,
    maxClips: 12,
    keepPauseSec: 0.6,
    tighten: tightenOf('podcast', { maxGapSec: 0.6, padSec: 0.08, fillers: false }),
    keepsLaughter: true,
    genre: 'podcast',
    // As the most-watched podcast clips are set (docs/research/podcasts.md): a phrase at a time in heavy white
    // capitals with a dark edge, low in the frame, clear of the title Shorts lays over the foot; no zooms,
    // which few of them use.
    captions: { preset: 'podcast', wordsPerScreen: 5, position: 'bottom', uppercase: true },
    looks: [
      {
        name: 'headline',
        says: 'the headline across the top',
        captions: { preset: 'podcast', wordsPerScreen: 5, position: 'bottom', uppercase: true },
        // The headline over the opening, as The Diary of a CEO, Club Shay Shay and Shawn Ryan put one on every clip.
        hook: { style: 'title', place: 'top', sec: 3 }
      },
      {
        name: 'card',
        says: 'a headline card, then small captions',
        // Colin & Samir's way: a headline card for the first seconds, then small captions. Theirs sits mid-frame, over
        // a wide shot; in an upright one that is the speaker's face, so it goes above the head.
        captions: { preset: 'clean', wordsPerScreen: 3, position: 'middle', uppercase: false },
        hook: { style: 'card', place: 'top', sec: 3 }
      }
    ]
  },
  livestream: {
    id: 'livestream',
    name: 'the stream',
    label: 'Stream',
    // Reactions run short: Jynxzi's own Shorts are 11 and 28 s (docs/research/gaming-streaming.md).
    minSec: 10,
    maxSec: 60,
    targetSec: 35,
    minutesPerClip: 5,
    maxClips: 15,
    // A stream's cutting profile leaves pauses alone; only dead air between lines goes.
    keepPauseSec: 1.2,
    tighten: tightenOf('livestream', null),
    keepsLaughter: true,
    genre: 'stream'
  },
  talk: {
    id: 'talk',
    name: 'the recording',
    label: 'Talk',
    minSec: 30,
    maxSec: 60,
    targetSec: 45,
    minutesPerClip: 4,
    maxClips: 10,
    keepPauseSec: 0.35,
    tighten: tightenOf('talking-head', { maxGapSec: 0.35, padSec: 0.06, fillers: true }),
    keepsLaughter: true,
    genre: 'talk'
  }
}

/** The clip profile for a cutting profile or a brand's niche, when it names one. */
export function clipProfileFor(id: string | null | undefined): ClipProfile | null {
  if (!id) return null
  if (id === 'church' || id === 'podcast' || id === 'livestream' || id === 'talk') return CLIP_PROFILES[id]
  // Gaming is clipped the way a stream is: on moments, keeping the game's sound.
  if (id === 'gaming') return CLIP_PROFILES.livestream
  if (id === 'talking-head' || id === 'tech') return CLIP_PROFILES.talk
  return null
}

export interface ProfileEvidence {
  /** Said with the command: "clip this stream". */
  asked: string | null
  /** The brand's niche, a cutting profile id. */
  niche: string | null
  /** What the words suggest (shared/raw suggestProfile), a cutting profile id. */
  suggested: string | null
  durationSec: number
  /** Sung music found by repetition. */
  worship: boolean
  /** Stream furniture found: a frozen picture over music. */
  furniture: boolean
  /** Words from the first minutes that say what this is: "welcome to the podcast". */
  opening: string
  /** What the file's name calls it ("Sunday service.mp4"), a cutting profile id. */
  named?: string | null
}

const PODCAST_OPENING = /\b(podcast|episode|my guest|our guest|welcome (back )?to the show|on the show today)\b/i
const STREAM_OPENING = /\b(chat|stream|streaming|twitch|subs|subscribers|we'?re live|going live|raid)\b/i
const CHURCH_OPENING = /\b(church|worship|let us pray|sermon|scripture|the lord)\b/i

/**
 * What kind of recording this is, for clipping: what the person said, then
 * what the recording itself shows (a worship set, stream furniture), then
 * what its file is called, then the brand's niche, then the words, then its
 * length. A long recording nothing else names is clipped as a stream;
 * anything else as a talk.
 */
export function pickProfile(e: ProfileEvidence): ClipProfile {
  const asked = clipProfileFor(e.asked)
  if (asked) return asked
  if (e.worship) return CLIP_PROFILES.church
  if (e.furniture) return CLIP_PROFILES.livestream
  const named = clipProfileFor(e.named)
  if (named) return named
  const niche = clipProfileFor(e.niche)
  if (niche && niche.id !== 'talk') return niche
  if (CHURCH_OPENING.test(e.opening) && e.suggested === 'church') return CLIP_PROFILES.church
  if (PODCAST_OPENING.test(e.opening)) return CLIP_PROFILES.podcast
  if (STREAM_OPENING.test(e.opening)) return CLIP_PROFILES.livestream
  const suggested = clipProfileFor(e.suggested)
  if (suggested && suggested.id !== 'talk') return suggested
  if (e.durationSec >= 90 * 60) return CLIP_PROFILES.livestream
  return niche ?? CLIP_PROFILES.talk
}

/**
 * The longest clip anyone can ask for: ten minutes. Shows post clips of eight (Club Shay Shay's run 8 to 10), and a
 * Short told as a story is often cut down from a stretch this long, so the stretch has to come whole.
 */
export const LONGEST_CLIP_SEC = 600

/** How long clips run: what was asked, inside what any clip can be, or the profile's own. */
export function clipBounds(
  profile: ClipProfile,
  asked: { minSec: number; maxSec: number } | null
): { minSec: number; maxSec: number; targetSec: number } {
  if (!asked) return { minSec: profile.minSec, maxSec: profile.maxSec, targetSec: profile.targetSec }
  const maxSec = Math.max(10, Math.min(LONGEST_CLIP_SEC, asked.maxSec))
  const minSec = Math.max(5, Math.min(maxSec - 5, asked.minSec))
  return { minSec, maxSec, targetSec: Math.round((minSec + maxSec * 2) / 3) }
}

/**
 * How many clips a recording holds: what was asked, or one for every few
 * minutes of what is left once the stretches that never travel are out.
 */
export function clipCount(profile: ClipProfile, usableSec: number, asked: number | null, single = false): number {
  if (asked !== null) return Math.max(1, Math.min(50, Math.round(asked)))
  if (single) return 1
  const minutes = usableSec / 60
  return Math.max(1, Math.min(profile.maxClips, Math.round(minutes / profile.minutesPerClip)))
}
