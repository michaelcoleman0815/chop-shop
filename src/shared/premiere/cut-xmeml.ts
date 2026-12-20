import { resolveCut, type Cut, type Op, type Source, type Word } from '../edit'
import { childOf, childrenOf, descendantsOf, encodeXml, numberOf, pathOf, textOf, type XmlNode } from './xml'
import type { XmemlClip, XmemlSequence, XmemlTrack } from './xmeml'
import { PREMIERE_TICKS, rateTick } from './text'

/**
 * A cut of a Premiere sequence, made of the sequence itself: every clip on
 * every track is sliced where the cut slices it and moved to where it plays,
 * so titles, colour, levels and second cameras stay on every piece of it.
 * The clips are the ones Premiere wrote, text and all; only where they start
 * and end, what they are linked to and their ids are written again.
 */

/**
 * A stretch of the sequence that is kept, in whole frames: it starts in the
 * cut at `start`, is read from `start + shift` on the sequence as it was, and
 * its picture and its sound may run a little past each other (a J or L cut).
 */
export interface Keep {
  picture: { start: number; end: number }
  sound: { start: number; end: number }
  /** Frames from a moment in the cut to the same moment on the sequence. */
  shift: number
  /** How much closer than the sequence has it the picture is here: 1.12 is a punch-in. */
  zoom?: number
  /** Where on the sequence's picture the middle of the frame looks, 0 left to 1 right. Absent is the middle. */
  look?: number
}

export interface CutSpec {
  keeps: Keep[]
  name: string
  uuid: string
  /** A new shape for the picture, which fills it. Absent keeps the sequence's. */
  frame?: { width: number; height: number }
  /**
   * Clips of music, by id, which play on through the cut rather than being
   * cut with the picture: from where each is first heard to where it is last.
   */
  beds?: ReadonlySet<string>
}

/** Keeps that carry straight on from each other become one, so a clip is only cut where the cut cuts it. */
export function mergeKeeps(keeps: Keep[]): Keep[] {
  const out: Keep[] = []
  for (const k of keeps) {
    if (k.picture.end <= k.picture.start && k.sound.end <= k.sound.start) continue
    const last = out[out.length - 1]
    const same = last && last.shift === k.shift && (last.zoom ?? 1) === (k.zoom ?? 1) && last.look === k.look
    if (same && last.picture.end === k.picture.start && last.sound.end === k.sound.start) {
      last.picture.end = k.picture.end
      last.sound.end = k.sound.end
    } else out.push({ ...k, picture: { ...k.picture }, sound: { ...k.sound } })
  }
  return out
}

/** The longest another shot may show at a cut's edge and still be there by accident, in seconds. */
const FLASH_SEC = 0.25

/** What a sequence shows on a frame: every clip that is on, so a title coming or going counts too. */
function onScreen(seq: XmemlSequence, frame: number): string {
  if (frame < 0 || frame >= seq.durationFrames) return 'off the end'
  return seq.video
    .flatMap((t, i) => (t.enabled ? t.clips.flatMap((c, j) => (c.enabled && frame >= c.shownStart && frame < c.shownEnd ? [`${i}.${j}`] : [])) : []))
    .join(' ')
}

/** How many frames of another shot run up to `edge` before it (or on from it), or 0 where that is more than a flash. */
function flashAt(seq: XmemlSequence, edge: number, step: -1 | 1, room: number): number {
  const first = step < 0 ? edge - 1 : edge
  const shown = onScreen(seq, first)
  const most = Math.min(room - 1, Math.round(FLASH_SEC * seq.fps))
  for (let n = 1; n <= most; n++) if (onScreen(seq, first + step * n) !== shown) return n
  return 0
}

/**
 * The room left around a line can run a few frames past an edit point the
 * person made, and flash the shot on its other side. How much of each beat's
 * room does, as the ops that stop it there.
 */
export function padsToShots(cut: Cut, words: Word[], sources: Source[], seq: XmemlSequence): Op[] {
  const { pieces, beats } = resolveCut(cut, words, sources)
  const frame = (sec: number): number => Math.round(sec * seq.fps)
  const said = new Map(words.map((w) => [w.id, w]))
  const ops: Op[] = []
  for (const b of beats) {
    const beat = cut.beats.find((x) => x.id === b.id)
    const [first, last] = [said.get(b.words[0]), said.get(b.words[b.words.length - 1])]
    const at = pieces.flatMap((p, i) => (p.beat === b.id ? [i] : []))
    if (!beat || !first || !last || at.length === 0) continue
    const [head, tail] = [pieces[at[0]], pieces[at[at.length - 1]]]
    const [before, after] = [pieces[at[0] - 1], pieces[at[at.length - 1] + 1]]
    const set: { padIn?: number; padOut?: number } = {}
    const room = frame(tail.srcEnd) - frame(head.srcStart)
    // Where the recording carries straight on there is no cut to flash at.
    if (!before || Math.abs(before.srcEnd - head.srcStart) * seq.fps > 0.5) {
      const n = flashAt(seq, frame(head.srcStart), 1, room)
      const lead = first.startSec - (frame(head.srcStart) + n) / seq.fps
      if (n > 0 && lead > -1e-6) set.padIn = Math.max(0, Math.min(beat.padIn, lead))
    }
    if (!after || Math.abs(after.srcStart - tail.srcEnd) * seq.fps > 0.5) {
      const n = flashAt(seq, frame(tail.srcEnd), -1, room)
      const trail = (frame(tail.srcEnd) - n) / seq.fps - last.endSec
      if (n > 0 && trail > -1e-6) set.padOut = Math.max(0, Math.min(beat.padOut, trail))
    }
    if (set.padIn !== undefined || set.padOut !== undefined) ops.push({ op: 'pad', beat: b.id, ...set })
  }
  return ops
}

/**
 * A flash that is left, where a word runs across the person's edit point: the
 * picture of the piece on the other side of the cut comes in that much early,
 * or goes on that much late, where it has the same shot to show. The sound,
 * and so every time in the cut, stays.
 */
export function withoutFlashes(keeps: Keep[], seq: XmemlSequence): Keep[] {
  const out = keeps.map((k) => ({ ...k, picture: { ...k.picture } }))
  const holds = (from: number, to: number, shot: string): boolean => {
    for (let f = from; f < to; f++) if (onScreen(seq, f) !== shot) return false
    return true
  }
  for (let i = 1; i < out.length; i++) {
    const [a, b] = [out[i - 1], out[i]]
    const edge = a.picture.end
    if (edge !== b.picture.start || a.shift === b.shift) continue
    const late = flashAt(seq, edge + a.shift, -1, edge - a.picture.start)
    const early = flashAt(seq, edge + b.shift, 1, b.picture.end - edge)
    // A flash on both sides has no shot to cover it with.
    if (late && !early && holds(edge - late + b.shift, edge + b.shift, onScreen(seq, edge + b.shift))) a.picture.end = b.picture.start = edge - late
    else if (early && !late && holds(edge + a.shift, edge + early + a.shift, onScreen(seq, edge - 1 + a.shift))) a.picture.end = b.picture.start = edge + early
  }
  return out
}

interface Change {
  at: number
  to: number
  text: string
}

/** Text with changes made to it, each given where it was in the whole document. */
function changed(text: string, from: number, to: number, changes: Change[]): string {
  let out = ''
  let at = from
  for (const c of [...changes].sort((a, b) => a.at - b.at || a.to - b.to)) {
    if (c.at < at) continue
    out += text.slice(at, c.at) + c.text
    at = c.to
  }
  return out + text.slice(at, to)
}

const ITEMS = new Set(['clipitem', 'generatoritem', 'transitionitem'])

/** A clip of the cut: which one it is a piece of, and where it goes. */
interface Slice {
  kind: 'video' | 'audio'
  track: number
  node: XmlNode
  clip: XmemlClip
  keep: number
  id: string
  /** Its place on its track, from 1, as links name it. */
  index: number
  start: number
  end: number
  /** Frames into the clip, from its own start, that it begins. */
  skip: number
  /** Whether the transition at each end comes with it, which is written as -1 there. */
  joins: { in: boolean; out: boolean }
}

/** What goes on a track, in order: pieces of clips, and the transitions between them. */
type Placed = { slice: Slice } | { transition: XmlNode; start: number; end: number }

/** The pieces of one track's clips that the cut keeps, and the transitions that still have both their sides. */
function sliceTrack(
  kind: 'video' | 'audio',
  track: XmemlTrack,
  node: XmlNode,
  n: number,
  keeps: Keep[],
  beds: ReadonlySet<string>
): Placed[] {
  const items = node.children.filter((c) => ITEMS.has(c.name))
  const clipOf = new Map<XmlNode, XmemlClip>()
  let i = 0
  for (const item of items) if (item.name !== 'transitionitem') clipOf.set(item, track.clips[i++])
  const out: Placed[] = []
  let index = 0
  keeps.forEach((keep, k) => {
    const span = kind === 'video' ? keep.picture : keep.sound
    const from = span.start + keep.shift
    const to = span.end + keep.shift
    // A transition is kept when all of it is, with the clips it joins.
    const whole = (t: XmlNode | undefined): boolean =>
      t?.name === 'transitionitem' && numberOf(t, 'start', -1) >= from && numberOf(t, 'end', -1) <= to
    items.forEach((item, at) => {
      if (item.name === 'transitionitem') {
        if (!whole(item)) return
        const sides = [items[at - 1], items[at + 1]].filter((x) => x && x.name !== 'transitionitem')
        if (sides.length === 0) return
        out.push({ transition: item, start: numberOf(item, 'start', 0) - keep.shift, end: numberOf(item, 'end', 0) - keep.shift })
        return
      }
      const clip = clipOf.get(item) as XmemlClip
      if (beds.has(clip.id)) return
      const joins = {
        in: whole(items[at - 1]) && numberOf(item, 'start', -1) < 0,
        out: whole(items[at + 1]) && numberOf(item, 'end', -1) < 0
      }
      const a = Math.max(from, joins.in ? clip.start : clip.shownStart)
      const b = Math.min(to, joins.out ? clip.end : clip.shownEnd)
      if (b <= a) return
      if (item.name === 'clipitem') index++
      out.push({
        slice: {
          kind,
          track: n,
          node: item,
          clip,
          keep: k,
          id: '',
          index,
          start: a - keep.shift,
          end: b - keep.shift,
          skip: a - clip.start,
          joins
        }
      })
    })
  })
  // Music is one piece, where the cut first hears it to where it last does, read straight on.
  for (const [item, clip] of clipOf) {
    if (!beds.has(clip.id)) continue
    const heard = keeps.flatMap((keep, k) => {
      const a = Math.max(keep.sound.start + keep.shift, clip.shownStart)
      const b = Math.min(keep.sound.end + keep.shift, clip.shownEnd)
      return b > a ? [{ k, start: a - keep.shift, end: b - keep.shift, from: a }] : []
    })
    if (heard.length === 0) continue
    const first = heard.reduce((x, y) => (y.start < x.start ? y : x))
    const end = Math.max(...heard.map((h) => h.end))
    out.push({
      slice: { kind, track: n, node: item, clip, keep: first.k, id: '', index: 0, start: first.start, end, skip: first.from - clip.start, joins: { in: false, out: false } }
    })
  }
  if (beds.size > 0) {
    const at = (p: Placed): number => ('slice' in p ? p.slice.start : p.start)
    out.sort((a, b) => at(a) - at(b))
    let place = 0
    for (const p of out) if ('slice' in p && p.slice.node.name === 'clipitem') p.slice.index = ++place
  }
  return out
}

/** A number as xmeml writes one: no more figures than it needs. */
const figure = (n: number): string => String(Number(n.toFixed(6)))

/**
 * A clip's Basic Motion in the new frame: what it was placed at in the old
 * one, made `k` times the size and moved over by `over` (a share of the new
 * frame's width, which is how xmeml counts a centre both ways), on every
 * keyframe it has.
 */
function motionChanges(text: string, item: XmlNode, k: number, ratio: number, over: number): Change[] {
  for (const filter of childrenOf(item, 'filter')) {
    const effect = childOf(filter, 'effect')
    if (textOf(effect, 'effectid') !== 'basic' || textOf(filter, 'enabled') === 'FALSE') continue
    const changes: Change[] = []
    const params = childrenOf(effect, 'parameter')
    const param = (id: string): XmlNode | undefined => params.find((p) => textOf(p, 'parameterid') === id)
    const values = (p: XmlNode): XmlNode[] => [
      ...childrenOf(p, 'value'),
      ...childrenOf(p, 'keyframe').flatMap((f) => childrenOf(f, 'value'))
    ]
    const scale = param('scale')
    const center = param('center')
    const add: string[] = []
    if (scale) {
      for (const v of values(scale)) {
        const was = Number(v.text.trim())
        if (Number.isFinite(was)) changes.push({ at: v.innerStart, to: v.innerEnd, text: figure(was * k) })
      }
    } else add.push(scaleParam(100 * k))
    if (center) {
      for (const v of values(center)) {
        const h = childOf(v, 'horiz')
        const w = childOf(v, 'vert')
        if (h) changes.push({ at: h.innerStart, to: h.innerEnd, text: figure(numberOf(v, 'horiz', 0) * ratio + over) })
        if (w) changes.push({ at: w.innerStart, to: w.innerEnd, text: figure(numberOf(v, 'vert', 0) * ratio) })
      }
    } else if (Math.abs(over) > 1e-6) add.push(centerParam(over))
    if (add.length && effect) changes.push({ at: effect.innerEnd, to: effect.innerEnd, text: add.join('') })
    return changes
  }
  // Placed as it came until now: the filter Premiere writes for a clip that is moved, after the file.
  const file = childOf(item, 'file') ?? childOf(item, 'sequence')
  const at = file ? file.end : item.innerEnd
  const filter = `<filter><effect><name>Basic Motion</name><effectid>basic</effectid><effectcategory>motion</effectcategory><effecttype>motion</effecttype><mediatype>video</mediatype>${scaleParam(100 * k)}${centerParam(over)}</effect></filter>`
  return [{ at, to: at, text: filter }]
}

const scaleParam = (percent: number): string =>
  `<parameter authoringApp="PremierePro"><parameterid>scale</parameterid><name>Scale</name><valuemin>0</valuemin><valuemax>1000</valuemax><value>${figure(percent)}</value></parameter>`
const centerParam = (horiz: number): string =>
  `<parameter authoringApp="PremierePro"><parameterid>center</parameterid><name>Center</name><value><horiz>${figure(horiz)}</horiz><vert>0</vert></value></parameter>`

/**
 * The xmeml of the sequence cut to `spec.keeps`, as a sequence of its own.
 * The one it came from is not changed: this has its own name and uuid, and
 * Premiere finds the media both play by where it is on the disk.
 */
export function cutXmeml(text: string, seq: XmemlSequence, spec: CutSpec): string {
  const keeps = spec.keeps
  const beds = spec.beds ?? new Set<string>()
  const duration = Math.max(0, ...keeps.map((k) => Math.max(k.picture.end, k.sound.end)))
  const videoTracks = childrenOf(seq.at.video, 'track')
  const audioTracks = childrenOf(seq.at.audio, 'track')
  const placed = {
    video: videoTracks.map((t, i) => sliceTrack('video', seq.video[i], t, i + 1, keeps, beds)),
    audio: audioTracks.map((t, i) => sliceTrack('audio', seq.audio[i], t, i + 1, keeps, beds))
  }
  // Each piece has an id of its own, and is found by the clip it came from and the keep it is in.
  const pieces = new Map<string, Slice>()
  for (const track of [...placed.video, ...placed.audio])
    for (const p of track) {
      if (!('slice' in p)) continue
      p.slice.id = `${p.slice.clip.id || p.slice.node.name}-cut-${p.slice.keep + 1}`
      pieces.set(`${p.slice.clip.id}|${p.slice.keep}`, p.slice)
    }

  // Files and nested sequences are written in full the first time they are played, and by id after that.
  const full = new Map<string, XmlNode>()
  for (const name of ['file', 'sequence'])
    for (const f of descendantsOf(seq.at.sequence, name)) {
      const key = `${name}|${f.attrs.id}`
      if (f.attrs.id && f.children.length > 0 && !full.has(key)) full.set(key, f)
    }
  const written = new Set<string>()
  /** The changes that write each file and nested sequence inside a node the way its place in the document asks. */
  const references = (node: XmlNode): Change[] => {
    const out: Change[] = []
    for (const child of node.children) {
      const key = `${child.name}|${child.attrs.id}`
      if ((child.name !== 'file' && child.name !== 'sequence') || !child.attrs.id) {
        out.push(...references(child))
        continue
      }
      if (written.has(key)) {
        out.push({ at: child.start, to: child.end, text: `<${child.name} id="${encodeXml(child.attrs.id)}"/>` })
        continue
      }
      written.add(key)
      const whole = full.get(key) ?? child
      // Read before it is written, as a nested sequence plays files of its own.
      const inner = references(whole)
      out.push({ at: child.start, to: child.end, text: changed(text, whole.start, whole.end, inner) })
    }
    return out
  }

  const tick = rateTick(seq)
  const frame = spec.frame ?? { width: seq.width, height: seq.height }
  // The old picture covers the new frame, as a cut to another shape does: never a bar at its sides.
  const cover = Math.max(frame.width / seq.width, frame.height / seq.height)
  /** A keep's picture in the new frame: its size against the old, and how far it is moved over, as a share of the new width. */
  const placing = (keep: Keep): { size: number; over: number } => {
    const size = cover * (keep.zoom ?? 1)
    // So where it looks is in the middle, as far as the picture's own edges go.
    const spare = (seq.width * size - frame.width) / 2
    const want = (0.5 - (keep.look ?? 0.5)) * seq.width * size
    return { size, over: Math.max(-spare, Math.min(spare, want)) / frame.width }
  }

  const writeSlice = (s: Slice): string => {
    const { node, clip } = s
    const changes: Change[] = references(node)
    const set = (name: string, value: string): void => {
      const c = childOf(node, name)
      if (c) changes.push({ at: c.innerStart, to: c.innerEnd, text: value })
    }
    // A clip sped up reads more of its file than it lasts.
    const length = clip.end - clip.start
    const pace = length > 0 && clip.out > clip.in ? (clip.out - clip.in) / length : 1
    const inF = clip.in + s.skip * pace
    const lasts = (s.end - s.start) * pace
    set('start', s.joins.in ? '-1' : String(s.start))
    set('end', s.joins.out ? '-1' : String(s.end))
    set('in', String(Math.round(inF)))
    set('out', String(Math.round(inF + lasts)))
    // To the tick, a part of a frame included, so picture and sound cut together stay in step.
    if (childOf(node, 'pproTicksIn')) {
      const from = numberOf(node, 'pproTicksIn', clip.in * tick)
      const ticksIn = from + Math.round(s.skip * pace * tick)
      set('pproTicksIn', String(ticksIn))
      set('pproTicksOut', String(ticksIn + Math.round(lasts * tick)))
    }
    for (const link of childrenOf(node, 'link')) {
      const other = pieces.get(`${textOf(link, 'linkclipref')}|${s.keep}`)
      if (!other) {
        changes.push({ at: link.start, to: link.end, text: '' })
        continue
      }
      const ref = childOf(link, 'linkclipref') as XmlNode
      changes.push({ at: ref.innerStart, to: ref.innerEnd, text: encodeXml(other.id) })
      const index = childOf(link, 'clipindex')
      if (index) changes.push({ at: index.innerStart, to: index.innerEnd, text: String(other.index) })
    }
    if (s.kind === 'video' && node.name === 'clipitem') {
      const { size, over } = placing(keeps[s.keep])
      if ((Math.abs(size - 1) > 1e-6 || Math.abs(over) > 1e-6) && !isText(node, full))
        changes.push(...motionChanges(text, node, size, (seq.width * size) / frame.width, over))
    }
    const open = text.slice(node.start, node.innerStart)
    const id = /(\sid\s*=\s*)("[^"]*"|'[^']*')/.exec(open)
    if (id) {
      const at = node.start + id.index + id[1].length
      changes.push({ at, to: at + id[2].length, text: `"${encodeXml(s.id)}"` })
    }
    return changed(text, node.start, node.end, changes)
  }

  const edits: Change[] = []
  const writeTrack = (node: XmlNode, items: Placed[]): void => {
    const was = node.children.filter((c) => ITEMS.has(c.name))
    if (was.length === 0) return
    const line = text.lastIndexOf('\n', was[0].start - 1)
    const pad = /^[\t ]*$/.test(text.slice(line + 1, was[0].start)) ? text.slice(line + 1, was[0].start) : ''
    const body = items.map((p) => {
      if ('slice' in p) return writeSlice(p.slice)
      const t = p.transition
      const at = (name: string, value: number): Change[] => {
        const c = childOf(t, name)
        return c ? [{ at: c.innerStart, to: c.innerEnd, text: String(value) }] : []
      }
      return changed(text, t.start, t.end, [...at('start', p.start), ...at('end', p.end)])
    })
    edits.push({ at: was[0].start, to: was[was.length - 1].end, text: body.join(`\n${pad}`) })
  }
  // Pictures first, as they come first in the document, so a file is written in full where it is first read.
  videoTracks.forEach((t, i) => writeTrack(t, placed.video[i]))
  audioTracks.forEach((t, i) => writeTrack(t, placed.audio[i]))

  const root = seq.at.sequence
  const setText = (node: XmlNode | null, value: string): void => {
    if (node && node.innerEnd > node.innerStart) edits.push({ at: node.innerStart, to: node.innerEnd, text: value })
  }
  setText(seq.at.name, encodeXml(spec.name))
  setText(seq.at.uuid, encodeXml(spec.uuid))
  setText(childOf(root, 'duration'), String(duration))
  // Marks for a part of the old one, and a playhead that may now be past the end.
  setText(childOf(root, 'in'), '-1')
  setText(childOf(root, 'out'), '-1')
  const open = text.slice(root.start, root.innerStart)
  for (const [name, value] of [['MZ.EditLine', '0'], ['MZ.WorkInPoint', '0'], ['MZ.WorkOutPoint', String(duration * tick)]] as const) {
    const m = new RegExp(`(\\s${name.replace('.', '\\.')}\\s*=\\s*)"[^"]*"`).exec(open)
    if (m) edits.push({ at: root.start + m.index + m[1].length, to: root.start + m.index + m[0].length, text: `"${value}"` })
  }
  if (frame.width !== seq.width || frame.height !== seq.height) {
    const size = pathOf(seq.at.video, 'format', 'samplecharacteristics')
    setText(childOf(size, 'width'), String(frame.width))
    setText(childOf(size, 'height'), String(frame.height))
    for (const [name, value] of [['Width', frame.width], ['Height', frame.height]] as const) {
      const m = new RegExp(`(\\sMZ\\.Sequence\\.PreviewFrameSize${name}\\s*=\\s*)"[^"]*"`).exec(open)
      if (m) edits.push({ at: root.start + m.index + m[1].length, to: root.start + m.index + m[0].length, text: `"${value}"` })
    }
  }
  // A marker goes where its moment went, once; one on a part that was left out goes with it.
  for (const m of childrenOf(root, 'marker')) {
    const at = numberOf(m, 'in', 0)
    const keep = keeps.find((x) => at >= x.picture.start + x.shift && at < x.picture.end + x.shift)
    if (!keep) {
      edits.push({ at: m.start, to: m.end, text: '' })
      continue
    }
    const out = numberOf(m, 'out', -1)
    setText(childOf(m, 'in'), String(at - keep.shift))
    if (out >= 0) setText(childOf(m, 'out'), String(Math.max(at, Math.min(out, keep.picture.end + keep.shift)) - keep.shift))
  }
  return changed(text, 0, text.length, edits)
}

/** Whether a clip is Premiere's own text or shapes, which have a place of their own in a frame rather than a file's. */
function isText(item: XmlNode, full: Map<string, XmlNode>): boolean {
  const file = childOf(item, 'file')
  if (!file) return false
  const whole = full.get(`file|${file.attrs.id}`) ?? file
  return textOf(whole, 'mediaSource') === 'GraphicAndType'
}

/** Seconds of the sequence as a whole number of its frames. */
export const toFrames = (sec: number, fps: number): number => Math.round(sec * fps)

/** A clip's first moment in its file, in seconds, to the tick where Premiere wrote it. */
export const ticksToSec = (ticks: number): number => ticks / PREMIERE_TICKS
