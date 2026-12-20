import { randomUUID } from 'crypto'
import {
  captionedWords,
  currentCut,
  pictureCuts,
  pictureSpan,
  resolveCut,
  type Cut,
  type EditDoc,
  type Resolved,
  type SfxKind
} from '../shared/edit'
import { captionStyleFor, onPictureCuts, shownWords, styleCues, type SubtitleCue } from '../shared/subtitles'
import { fontInfo } from '../shared/motion/fonts'
import { cutXmeml, mergeKeeps, toFrames, withoutFlashes, type Keep } from '../shared/premiere/cut-xmeml'
import { captionTrack, type TextLook, type TextPage } from '../shared/premiere/text'
import { addToXmeml, parseXmeml, type XmemlClip, type XmemlSequence } from '../shared/premiere/xmeml'
import { frameSize } from './cut-render'
import { premiereAdditions, premierePlanFor, type PremiereMedia } from './premiere-cut'

/**
 * A version of an edit made from a Premiere sequence, as a sequence of its
 * own (the Cutalong panel in Premiere): the person's sequence sliced where
 * the version cuts it, every track of it (shared/premiere/cut-xmeml), with
 * the version's cutaways, music and sounds on tracks of their own and its
 * captions as Premiere text.
 */

/** The face captions are set in: one every Mac, and every PC, has, so Premiere never asks for a font. */
export const captionFace = (platform: string = process.platform): string => (platform === 'win32' ? 'Arial-BoldMT' : 'Helvetica-Bold')
/** How tall its capitals stand, as a share of its size. */
const FACE_CAP = 0.72

/** A clip this long may be music: shorter sounds are cut with the picture they were placed on. */
const BED_SEC = 8

/**
 * The clips of music on a sequence's sound tracks, by id: a sound of its own,
 * not a clip's, kept as songs are (an MP3 or such) or in a folder or under a
 * name that says so. A second recording of the talking, which must be cut
 * with the picture, is a WAV with no such name.
 */
export function musicClips(seq: XmemlSequence): Set<string> {
  const pictures = new Set(seq.video.flatMap((t) => t.clips.map((c) => c.file?.id)))
  const says = /(^|[^a-z])(music|song|songs|track|beat|beats|instrumental|soundtrack|bgm|bed|score|epidemic|artlist|lofi|lo-fi)([^a-z]|$)/i
  const isBed = (c: XmemlClip): boolean => {
    const path = c.file?.path
    if (!path || !c.file || c.file.video || pictures.has(c.file.id)) return false
    if ((c.end - c.start) / seq.fps < BED_SEC) return false
    const parts = path.split(/[\\/]/)
    return /\.(mp3|m4a|aac|ogg|flac)$/i.test(path) || parts.slice(-3).some((p) => says.test(p))
  }
  return new Set(seq.audio.flatMap((t) => t.clips.filter(isBed).map((c) => c.id)))
}

/** Where the speaker is while a stretch of the recording plays, 0 left to 1 right, or null where they were not looked for. */
function lookOver(doc: EditDoc, fromSec: number, toSec: number): number | null {
  const s = doc.sources[0]?.subject
  if (!s) return null
  const at = (sec: number): number => Math.round((sec - (s.from ?? 0)) * s.hz)
  const seen = s.x.slice(Math.max(0, at(fromSec)), Math.max(0, at(toSec)) + 1).filter((x): x is number => x !== null)
  if (seen.length === 0) return null
  return [...seen].sort((a, b) => a - b)[Math.floor(seen.length / 2)]
}

/**
 * What a version keeps of its sequence, in the sequence's frames, in the
 * order it plays it. Two pieces that a transition lays over each other are
 * cut in its middle, as Premiere has no such overlap on one track.
 */
export function keepsOf(doc: EditDoc, cut: Cut, resolved: Resolved, seq: XmemlSequence, zooms: number[] = []): Keep[] {
  const fps = seq.fps
  const beats = new Map(cut.beats.map((b) => [b.id, b]))
  const keeps: Keep[] = []
  let last: { offset: number; shift: number } | null = null
  resolved.pieces.forEach((p, i) => {
    if (p.source !== doc.sources[0].id) return
    const offset = p.srcStart - p.outStart
    // The same stretch carrying on has the same frames: a part of a frame in the sum is not a cut.
    const shift: number = last && Math.abs(offset - last.offset) * fps < 0.2 ? last.shift : toFrames(offset, fps)
    last = { offset, shift }
    const pic = pictureSpan(p)
    const zoom = zooms[i] ?? 1
    const framing = beats.get(p.beat)?.treatment.framing
    const look = typeof framing === 'number' ? framing : undefined
    keeps.push({
      picture: { start: toFrames(pic.outStart, fps), end: toFrames(pic.outEnd, fps) },
      sound: { start: toFrames(p.outStart, fps), end: toFrames(p.outEnd, fps) },
      shift,
      ...(Math.abs(zoom - 1) > 1e-3 ? { zoom } : {}),
      ...(look !== undefined ? { look } : {})
    })
  })
  for (let i = 1; i < keeps.length; i++)
    for (const side of ['picture', 'sound'] as const) {
      const [a, b] = [keeps[i - 1][side], keeps[i][side]]
      if (b.start >= a.end) continue
      a.end = b.start = Math.round((a.end + b.start) / 2)
    }
  const merged = mergeKeeps(keeps)
  // The copy that was listened to can be a frame or two off the sequence's own length: its ends are the sequence's.
  const first = merged[0]
  const end = merged[merged.length - 1]
  if (first && first.picture.start === 0 && first.shift !== 0 && Math.abs(first.shift) <= 1 && merged.length === 1) first.shift = 0
  if (end) {
    const over = end.picture.end + end.shift - seq.durationFrames
    if (seq.durationFrames > 0 && over !== 0 && Math.abs(over) <= 2) {
      end.picture.end -= over
      end.sound.end -= over
    }
  }
  return withoutFlashes(merged, seq)
}

/** The size a version's picture is, in pixels: the sequence's own, or the size an export of its shape is. */
export function sliceFrame(cut: Cut, seq: XmemlSequence): { width: number; height: number } {
  const own = { width: seq.width, height: seq.height }
  const asked = frameSize(cut.aspect, own)
  // A sequence already that shape keeps its own size: a 4K Short stays 4K.
  return Math.abs(asked.width / asked.height - own.width / own.height) < 0.02 ? own : asked
}

/** The caption pages of a version as its export shows them, in frames, with the look Premiere sets them in. */
export function captionPagesFor(
  doc: EditDoc,
  cut: Cut,
  resolved: Resolved,
  frame: { width: number; height: number },
  seq: XmemlSequence,
  face: string
): { pages: TextPage[]; look: TextLook } | null {
  if (!cut.captions.on) return null
  const style = captionStyleFor(cut.captions, frame.width, null, frame.height)
  const words = shownWords(captionedWords(cut, resolved).words, cut.captions, resolved.words)
  const cues = styleCues(onPictureCuts(words, pictureCuts(cut, resolved, doc.sources), Math.min(60, seq.fps)), style)
  if (cues.length === 0) return null
  // A cue a word becomes a clip a page: the words stay up together in Premiere.
  const groups: { words: SubtitleCue['words']; start: number; end: number }[] = []
  for (const c of cues) {
    const last = groups[groups.length - 1]
    if (last && last.words === c.words) last.end = c.end
    else groups.push({ words: c.words, start: c.start, end: c.end })
  }
  const total = toFrames(resolved.durationSec, seq.fps)
  const pages: TextPage[] = []
  for (const g of groups) {
    const said = g.words.map((w) => w.text).join(' ')
    const start = Math.max(toFrames(g.start, seq.fps), pages[pages.length - 1]?.end ?? 0)
    const end = Math.min(total, toFrames(g.end, seq.fps))
    if (end > start) pages.push({ text: style.uppercase ? said.toUpperCase() : said, start, end })
  }
  // As tall as the look's own capitals, on its own line: libass counts a size from ascent to descent.
  const info = fontInfo(style.fontFamily)
  const box = info.winAscent + info.winDescent
  return {
    pages,
    look: {
      rate: { timebase: seq.timebase, ntsc: seq.ntsc },
      width: frame.width,
      height: frame.height,
      face,
      px: (style.fontSizePx * info.cap) / box / FACE_CAP,
      baseline: style.positionFrac - (style.fontSizePx * info.winDescent) / box / frame.height
    }
  }
}

/** What a sliced sequence came to, for the reply. */
export interface Sliced {
  xml: string
  /** Pieces of the person's own picture files on it: a title or a matte is not one. */
  clips: number
  captions: number
  cutaways: number
  music: boolean
  sounds: number
  /** Clips of the sequence's own music, which play on through the cut. */
  beds: number
  /** What the version has that stays in Cutalong, as phrases for a sentence. */
  leftOut: string[]
  width: number
  height: number
  durationSec: number
}

/** What Premiere shows without being told: how the slices are framed and zoomed goes with them. */
const CARRIED = /^(the framing that follows you|the loudness|\d+ beats? framed by hand)$/

/** The version `doc` is at as a sequence of its own, made of the sequence in `xmeml`. */
export async function sliceForPremiere(
  doc: EditDoc,
  xmeml: string,
  opts: {
    name: string
    ffmpeg: string
    sfxDir: string
    face?: string
    readMedia?: (path: string) => Promise<PremiereMedia>
    makeSound?: (kind: SfxKind) => Promise<string>
    uuid?: () => string
  }
): Promise<Sliced> {
  const seq = parseXmeml(xmeml)
  if (!seq) throw new Error('The copy of your sequence I kept can’t be read. Start over, and I’ll read it again.')
  const uuid = opts.uuid ?? randomUUID
  const cut = currentCut(doc)
  const frame = sliceFrame(cut, seq)
  const planned = await premierePlanFor(doc, { ...opts, frame })
  const { resolved, segments } = planned
  const keeps = keepsOf(doc, cut, resolved, seq, segments.map((s) => s.treatment?.zoom ?? 1)).map((k) => {
    // A narrower frame holds on the speaker through each piece; the shot they are framed by hand in stays so.
    if (k.look !== undefined || frame.width / frame.height >= seq.width / seq.height - 1e-3) return k
    const look = lookOver(doc, (k.picture.start + k.shift) / seq.fps, (k.picture.end + k.shift) / seq.fps)
    return look === null ? k : { ...k, look }
  })
  if (keeps.length === 0) throw new Error('That cut has nothing left in it.')
  const beds = musicClips(seq)
  const sliced = cutXmeml(xmeml, seq, { keeps, name: opts.name, uuid: uuid(), frame, beds })
  const made = parseXmeml(sliced) as XmemlSequence

  // On the sequence's own clock, frame for frame. Graphics and chapters are marked; the rest of what stays in
  // Cutalong is said once in the reply rather than on the person's timeline.
  const plan = {
    ...planned.plan,
    fps: seq.fps,
    markers: planned.plan.markers.filter((m) => /^A (graphic|chapter)/.test(m.comment))
  }
  const add = premiereAdditions(plan, planned.media, { videoTracks: made.video.length, audioTracks: made.audio.length })
  const pages = captionPagesFor(doc, cut, resolved, frame, seq, opts.face ?? captionFace())
  if (pages) add.video.push(captionTrack(pages.pages, pages.look, uuid))
  return {
    xml: addToXmeml(sliced, made, add),
    clips: made.video.reduce((n, t) => n + t.clips.filter((c) => c.enabled && c.file?.path).length, 0),
    captions: pages?.pages.length ?? 0,
    cutaways: plan.cutaways.length,
    music: plan.music.length > 0,
    sounds: plan.sounds.flat().length,
    beds: beds.size,
    leftOut: plan.leftOut.filter((x) => !CARRIED.test(x)),
    width: frame.width,
    height: frame.height,
    durationSec: made.durationFrames / seq.fps
  }
}
