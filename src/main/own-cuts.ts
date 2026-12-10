import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { currentCut, currentVersion, resolveCut, type EditDoc } from '../shared/edit'
import { showsSpeaker } from '../shared/plan-talk'

/**
 * The cuts a recording already has in it. A video that was edited before it came here (cutaways between stretches of
 * talk) is cut into beats at its sentences, whose edges fall a few frames either side of its own cuts: a camera move
 * on one beat then lets two frames of the shot before it through. Here each beat's edge is set on the cut itself, and
 * the pauses that edit left in are played: they are somebody's timing, not silence to take out.
 *
 * A talking head the speaker cut themselves (jump cuts from one take to the next, no cutaways) keeps its beats as they
 * are, but its cuts are found where two sentences meet with no breath between them and kept on the recording
 * (Source.cuts): a cutaway or a split set on one of those sentences then comes and goes on the cut. On the news
 * Short (9 December 2026) the owner's next take showed for two frames before three cutaways.
 */

/** A change of picture this great between two frames is a cut. */
const CUT = 0.2
/** The most places looked at. */
const MOST = 48
/** A pause longer than this is let go as any other. */
const LONGEST_KEPT = 1.6
/** Two sentences this close, in talk throughout, were joined by a cut: nobody draws no breath between sentences. */
const JOINED = 0.12
/**
 * A jump from one take to the next in the same room changes the picture far less than a cut away does (0.04 to 0.23
 * on the owner's news Short, where the frames between moved 0.02 at most), but far more than the frames either
 * side of it: at least this much, this many times the frame before, and twice the frame after (which still carries
 * some of the jump).
 */
const LEAST_JUMP = 0.03
const SPIKE = 4

/** The cuts in a recording within `half` seconds of a moment, in its own seconds. */
export function cutsNear(ffmpeg: string, path: string, at: number, half: number): Promise<number[]> {
  const from = Math.max(0, at - half)
  return new Promise((resolve) =>
    execFile(
      ffmpeg,
      ['-hide_banner', '-nostats', '-ss', from.toFixed(3), '-t', (half * 2).toFixed(3), '-i', path, '-an', '-vf', `scale=320:-2,select='gt(scene,${CUT})',showinfo`, '-f', 'null', '-'],
      { maxBuffer: 8 << 20 },
      (_err, _out, err) => resolve([...String(err).matchAll(/pts_time:\s*([\d.]+)/g)].map((m) => from + Number(m[1])))
    )
  )
}

/** The jump cuts in a recording within `half` seconds of a moment, in its own seconds: frames changed far more than both their neighbours. */
export function jumpsNear(ffmpeg: string, path: string, at: number, half: number): Promise<number[]> {
  const from = Math.max(0, at - half)
  return new Promise((resolve) =>
    execFile(
      ffmpeg,
      ['-hide_banner', '-nostats', '-ss', from.toFixed(3), '-t', (half * 2).toFixed(3), '-i', path, '-an', '-vf', "scale=320:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score", '-f', 'null', '-'],
      { maxBuffer: 8 << 20 },
      (_err, _out, err) => {
        const frames: { t: number; score: number }[] = []
        let t: number | null = null
        for (const m of String(err).matchAll(/pts_time:\s*([\d.]+)|lavfi\.scene_score=([\d.]+)/g)) {
          if (m[1] !== undefined) t = Number(m[1])
          else if (t !== null) frames.push({ t: from + t, score: Number(m[2]) }), (t = null)
        }
        resolve(
          frames
            .filter((f, i) => i > 0 && f.score >= LEAST_JUMP && f.score >= SPIKE * frames[i - 1].score && f.score >= 2 * (frames[i + 1]?.score ?? 0))
            .map((f) => f.t)
        )
      }
    )
  )
}

/** An edit just made from footage, its beats' edges set on the footage's own cuts; as it was where none are found. */
export async function onItsOwnCuts(ffmpeg: string, doc: EditDoc): Promise<EditDoc> {
  const cut = currentCut(doc)
  const resolved = resolveCut(cut, doc.words, doc.sources)
  const index = new Map(doc.words.map((w, i) => [w.id, i]))
  const beatOf = new Map(cut.beats.map((b) => [b.id, b]))
  const seams = resolved.beats.slice(1).flatMap((next, i) => {
    const a = beatOf.get(resolved.beats[i].id)
    const b = beatOf.get(next.id)
    if (!a || !b || a.source !== b.source || a.to === null || b.from === null) return []
    const last = index.get(a.to)
    const first = index.get(b.from)
    if (last === undefined || first !== last + 1) return []
    const from = doc.words[last].endSec
    const to = doc.words[first].startSec
    const before = showsSpeaker(resolved.beats[i], resolved, doc.sources)
    const after = showsSpeaker(next, resolved, doc.sources)
    return to >= from ? [{ a, b, from, to, turns: before !== null && after !== null && before !== after }] : []
  })
  const turns = seams.filter((s) => s.turns).length
  // Talk throughout: no cutaways were cut into it, but its takes may have been cut together where sentences meet.
  if (turns < 2) return withCuts(doc, await joins(ffmpeg, doc, seams.filter((s) => s.to - s.from <= JOINED)))
  const pads = new Map<string, { padIn?: number; padOut?: number }>()
  const set = (id: string, pad: { padIn?: number; padOut?: number }): void => void pads.set(id, { ...pads.get(id), ...pad })
  const capped = (n: number): number => Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000
  let looked = 0
  const found = new Map<string, number[]>()
  for (const s of seams) {
    const gap = s.to - s.from
    const path = doc.sources.find((x) => x.id === s.a.source)?.path
    const cuts = s.turns && path && existsSync(path) && looked++ < MOST ? await cutsNear(ffmpeg, path, (s.from + s.to) / 2, gap / 2 + 0.4) : []
    const on = cuts.find((c) => c >= s.from - 0.03 && c <= s.to + 0.03)
    if (on !== undefined) found.set(s.a.source, [...(found.get(s.a.source) ?? []), on])
    if (on !== undefined) {
      set(s.a.id, { padOut: capped(on - s.from) })
      set(s.b.id, { padIn: capped(s.to - on) })
    } else if (gap <= LONGEST_KEPT) {
      set(s.a.id, { padOut: capped(gap / 2) })
      set(s.b.id, { padIn: capped(gap / 2) })
    }
  }
  if (pads.size === 0) return withCuts(doc, found)
  const beats = cut.beats.map((b) => ({ ...b, ...pads.get(b.id) }))
  const version = currentVersion(doc)
  return withCuts({ ...doc, versions: doc.versions.map((v) => (v.n === version.n ? { ...v, cut: { ...v.cut, beats } } : v)) }, found)
}

/** The cuts found where sentences meet with no breath between them, by recording. */
async function joins(ffmpeg: string, doc: EditDoc, seams: { a: { source: string }; from: number; to: number }[]): Promise<Map<string, number[]>> {
  const found = new Map<string, number[]>()
  for (const s of seams.slice(0, MOST)) {
    const path = doc.sources.find((x) => x.id === s.a.source)?.path
    if (!path || !existsSync(path)) continue
    const cuts = await jumpsNear(ffmpeg, path, (s.from + s.to) / 2, (s.to - s.from) / 2 + 0.4)
    // A take ends a little into the word the recogniser has running on to the next one's start.
    const on = cuts.filter((c) => c >= s.from - 0.15 && c <= s.to + 0.15).sort((x, y) => Math.abs(x - (s.from + s.to) / 2) - Math.abs(y - (s.from + s.to) / 2))[0]
    if (on !== undefined) found.set(s.a.source, [...(found.get(s.a.source) ?? []), on])
  }
  return found
}

/** A doc with each recording's own cuts kept on it; as it was when none were found. */
function withCuts(doc: EditDoc, found: Map<string, number[]>): EditDoc {
  if (found.size === 0) return doc
  const round = (n: number): number => Math.round(n * 1000) / 1000
  const sources = doc.sources.map((s) => {
    const cuts = found.get(s.id)
    return cuts ? { ...s, cuts: [...new Set([...(s.cuts ?? []), ...cuts].map(round))].sort((a, b) => a - b) } : s
  })
  return { ...doc, sources }
}
