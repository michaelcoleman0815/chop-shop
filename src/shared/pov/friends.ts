import { commit, currentCut, resolveCut, type Beat, type EditDoc, type Op } from '../edit'
import { ownCamera } from '../edit/player-cam'
import {
  MIN_SHOT_SEC,
  momentsOf,
  planPovs,
  povCoverage,
  povSessionOf,
  povSounds,
  talkerOf,
  type Moment,
  type PovAsk,
  type PovPlan,
  type PovSession
} from './choose'

/**
 * Friends playing together, edited as the friend groups edit (docs/research/gaming-streaming.md, the Goobers,
 * aCookieGod, Sapnap and Jelly, measured): the view of whoever is talking, cut to quickly (18 to 22 cuts a minute);
 * each player in their own colour; on screen, only the camera of the player whose view it is, where their own
 * recording has it, bordered in their colour, and growing 1.3 times on a big reaction of theirs, as Jelly's do
 * (edit/player-cam; he never snaps the whole frame in, and never lays one player's camera over another's view);
 * and big captions a word or two at a time in the talker's colour. The owner chose the fast cuts and big captions
 * for gaming edits only (2026-11-26), and pointed at Jelly's videos (2026-11-27).
 */

/**
 * The players' colours, in the order their views came in, as Jelly's videos give them (measured on his 1080p frames):
 * his own green, NapGTA's blue, Crainer's gold and a friend's orange, then a red and a purple. Each fills that
 * player's captions and borders their camera.
 */
export const PLAYER_COLOURS = ['#08CF06', '#1E8EF0', '#EDBA30', '#FA6C0F', '#F03C50', '#A35CF0'] as const

/** The shortest a view stays in a friends' edit: their shots run 1.7 to 2.5 s in the middle, some far shorter. */
export const FRIENDS_SHOT_SEC = 1.2

/**
 * A camera grows for the big moments: a scream or a laugh this far past its threshold, at most one in this long
 * (Jelly's grow about 4.5 times a minute, one in 13 s; these are only the biggest).
 */
const GROW_STRENGTH_DB = 4
const GROW_EVERY_SEC = 8

/** One of the person's own sounds, found in their folders and measured (main/sfx), for the friends' jokes. */
export interface KitSound {
  path: string
  name: string
  leadSec?: number
  peakDb?: number
}

/**
 * The sounds a friends' edit puts on its reactions, from the person's own folders (never shipped): a boom on a
 * scream or a bang, laughter under a laugh. Meme rips included: the owner chose them for gaming edits
 * (2026-11-26).
 */
export type GamingKit = Partial<Record<'boom' | 'laugh', KitSound>>

/** What each kit sound is called in the folders, best first: every word must be in the file's name. */
export const GAMING_KIT_NAMES: Record<keyof GamingKit, string[]> = {
  boom: ['vine boom', 'boom'],
  laugh: ['wheezing laugh', 'laugh']
}

/** At most one added sound in this long: the friend groups' 6 to 8 a minute. */
const SOUND_EVERY_SEC = 7.5
/** How loud each sits against its usual level: laughter under the voices, a boom near full. */
const SOUND_GAIN_DB: Record<keyof GamingKit, number> = { boom: -2, laugh: -9 }

/** Each view's colour: home first, then the others in order. */
export function playerColours(session: PovSession): Map<string, string> {
  const ids = [session.home.id, ...session.others.map((v) => v.id)]
  return new Map(ids.map((id, i) => [id, PLAYER_COLOURS[i % PLAYER_COLOURS.length]]))
}

/** Who a beat shows: home, or the view it is shown through. */
function shownIn(beat: Beat, home: string): string {
  const a = beat.treatment.angle
  return a && a.layout === 'full' ? a.source : home
}

/** The one who talks most in a beat, by its words; null when nobody is told apart. */
function talkerIn(words: string[], sounds: ReturnType<typeof povSounds>): string | null {
  const count = new Map<string, number>()
  for (const w of words) {
    const who = talkerOf(w, sounds)
    if (who) count.set(who, (count.get(who) ?? 0) + 1)
  }
  let best: [string, number] | null = null
  for (const e of count) if (!best || e[1] > best[1]) best = e
  return best ? best[0] : null
}

/**
 * The friends' look over a cut already cutting between the views: each beat's player and colour, the camera of the
 * player on screen bordered in theirs, that camera growing on their big reactions, and the big captions.
 */
export function friendsOps(
  doc: EditDoc,
  session: PovSession,
  kit: GamingKit = {}
): { ops: Op[]; cams: number; grows: number; sounds: number } {
  const cut = currentCut(doc)
  const home = session.home.id
  const sounds = povSounds(doc, session)
  const colours = playerColours(session)
  const sources = new Map(doc.sources.map((s) => [s.id, s]))
  // A camera boxed in the view's own recording; a keyed one is left as recorded.
  const hasCam = (view: string): boolean => !!ownCamera(sources.get(view)?.layout)
  const resolved = resolveCut(cut, doc.words, doc.sources)
  const wordsOf = new Map<string, string[]>()
  for (const w of resolved.words) wordsOf.set(w.beat, [...(wordsOf.get(w.beat) ?? []), w.id])
  const homeWords = doc.words.filter((w) => w.source === home)
  const reactions = momentsOf(sounds, homeWords, povCoverage(doc, session))
  const moments = reactions.filter((m) => (m.kind === 'scream' || m.kind === 'laugh') && m.strength >= GROW_STRENGTH_DB)
  const ops: Op[] = []
  let cams = 0
  let grows = 0
  let lastGrow = -Infinity
  for (const beat of cut.beats) {
    if (beat.source !== home || beat.treatment.grid) continue
    const shown = shownIn(beat, home)
    const talker = talkerIn(wordsOf.get(beat.id) ?? [], sounds)
    // A big reaction in this stretch of the play.
    const pieces = resolved.pieces.filter((p) => p.beat === beat.id)
    const from = Math.min(...pieces.map((p) => p.srcStart))
    const to = Math.max(...pieces.map((p) => p.srcEnd))
    const big: Moment | undefined = pieces.length
      ? moments.find((m) => m.startSec < to && m.endSec > from && m.startSec >= from - 0.5)
      : undefined
    const who = big?.view ?? talker ?? shown
    // Only the camera of the player whose view this is, as Jelly shows them; it grows when the big reaction is
    // theirs, from the moment it starts (or the beat's first frame, for one that began just before the cut).
    const cam = hasCam(shown) ? shown : null
    if (cam) cams++
    const growing = !!cam && !!big && big.view === shown && big.startSec - lastGrow >= GROW_EVERY_SEC && !beat.treatment.camera
    const grow = growing && big ? Math.max(from, big.startSec) : null
    if (grow !== null && big) {
      lastGrow = big.startSec
      grows++
    }
    ops.push({ op: 'treat', beats: [beat.id], set: { player: { color: colours.get(who) ?? PLAYER_COLOURS[0], cam, grow } } })
  }
  // A sound on the cut into each reaction, a few a minute: a boom on a scream or a bang, laughter under a laugh.
  let sounded = 0
  let lastSound = -Infinity
  for (const m of [...reactions].sort((a, b) => a.startSec - b.startSec)) {
    const want: keyof GamingKit = m.kind === 'laugh' ? 'laugh' : 'boom'
    const sound = kit[want]
    if (!sound || m.startSec - lastSound < SOUND_EVERY_SEC) continue
    // The beat that starts on the reaction (the plan cuts just before each one), or the one it falls in.
    const beat =
      cut.beats.find((b) => {
        const ps = resolved.pieces.filter((p) => p.beat === b.id)
        return ps.length > 0 && Math.abs(Math.min(...ps.map((p) => p.srcStart)) - (m.startSec - 0.4)) < 0.25
      }) ??
      cut.beats.find((b) => resolved.pieces.some((p) => p.beat === b.id && p.srcStart <= m.startSec && p.srcEnd > m.startSec))
    if (!beat || beat.source !== home || (beat.sfx?.length ?? 0) >= 12) continue
    const add = {
      path: sound.path,
      name: sound.name,
      gainDb: SOUND_GAIN_DB[want],
      ...(sound.leadSec !== undefined ? { leadSec: sound.leadSec } : {}),
      ...(sound.peakDb !== undefined ? { peakDb: sound.peakDb } : {})
    }
    ops.push({ op: 'sfx', beats: [beat.id], add })
    lastSound = m.startSec
    sounded++
  }
  ops.push({ op: 'captions', set: { on: true, preset: 'gaming', wordsPerScreen: 2, uppercase: true, position: 'bottom' } })
  return { ops, cams, grows, sounds: sounded }
}

/**
 * /povs friends: the views cut as whoever is talking, quickly, then the friends' look over them. One version:
 * the cuts and the look together.
 */
export function planFriends(doc: EditDoc, ask: PovAsk, kit: GamingKit = {}): PovPlan | { say: string } {
  const session = povSessionOf(doc)
  if (!session) return planPovs(doc, { ...ask, mode: 'talking' })
  const minSec = ask.minSec && ask.minSec > 0 ? ask.minSec : Math.min(MIN_SHOT_SEC, FRIENDS_SHOT_SEC)
  const cuts = planPovs(doc, { ...ask, mode: 'talking', minSec, everyone: false })
  if ('say' in cuts) return cuts
  const trial = commit(doc, cuts.ops, 'friends')
  const look = friendsOps(trial.doc, session, kit)
  // The cuts as played: each change of view from one piece to the next.
  const cut = currentCut(trial.doc)
  const resolved = resolveCut(cut, trial.doc.words, trial.doc.sources)
  const viewOfPiece = (beatId: string): string => {
    const b = cut.beats.find((x) => x.id === beatId)
    return b ? shownIn(b, session.home.id) : session.home.id
  }
  let changes = 0
  resolved.pieces.forEach((p, i) => {
    if (i > 0 && viewOfPiece(p.beat) !== viewOfPiece(resolved.pieces[i - 1].beat)) changes++
  })
  const perMinute = resolved.durationSec > 0 ? Math.round((changes * 60) / resolved.durationSec) : 0
  const parts = [
    cuts.away ? `It cuts to whoever is talking, about ${perMinute} times a minute` : 'It stays on your view: I didn’t hear the others talk on their own microphones',
    look.cams ? 'each of you in your own colour, round your own camera when it’s your view' : 'each of you in your own colour',
    look.grows ? `your camera growing on ${look.grows === 1 ? 'the biggest reaction' : `${look.grows} big reactions`}` : null,
    look.sounds ? `${look.sounds === 1 ? 'a sound' : `${look.sounds} sounds`} from your folders on the reactions` : null,
    'and big captions edged in the talker’s colour'
  ].filter((p): p is string => !!p)
  return { ops: [...cuts.ops, ...look.ops], summary: `${parts.join(', ')}.`, away: cuts.away, grids: 0 }
}
