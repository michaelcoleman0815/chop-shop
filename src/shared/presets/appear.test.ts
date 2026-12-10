import { describe, expect, it } from 'vitest'
import {
  applyOps,
  createDoc,
  currentCut,
  OpSchema,
  placeSfx,
  resolveCut,
  wordsFromTranscript,
  type EditDoc,
  type Op
} from '../edit'
import { partsOf } from '../motion/appear'
import type { MotionKind } from '../motion/schema'
import type { Layer } from '../motion/types'
import { appearOps, landings, RUN_GAIN_DB, sceneOf } from './appear'
import { finishOps } from './finish'
import { describePlan } from './plan'
import { sfxCommand } from './sfx'

/**
 * Sound on what appears: a soft sound on each part of a run of graphics landing, one on a title card, and none on a
 * graphic that comes in alone or on the talking between, placed where the picture lands.
 */

/** A graphic whose parts land at these moments: a line of words fading in at each. */
function item(id: string, kind: MotionKind, at: number[]) {
  const start = at[0] - 0.1
  const layers = at.map(
    (t) =>
      ({
        kind: 'text',
        text: `part at ${t}`,
        start,
        end: start + 30,
        font: { family: 'Inter', size: 40 },
        transform: { opacity: { keys: [{ t: t - start - 0.1, v: 0, ease: 'linear' }, { t: t - start + 0.1, v: 1 }] } }
      }) as unknown as Layer
  )
  return { id, kind, start, end: start + 30, layers }
}
const scene = (...items: ReturnType<typeof item>[]) => ({ items }) as Parameters<typeof landings>[0]
const at = (ls: { at: number }[]): number[] => ls.map((l) => Math.round(l.at * 10) / 10)

describe('where sounds go on what appears', () => {
  it('sounds each part of a run, from one graphic or a few, and leaves a graphic alone that comes in alone', () => {
    const run = landings(scene(item('m1', 'list', [10, 11, 12]), item('m2', 'keyword', [20])))
    expect(at(run)).toEqual([10, 11, 12])
    expect(run.every((l) => l.kind === 'pop' && l.run && l.motion === 'm1')).toBe(true)
    // Three labels from three graphics, each within 3 s of the last, are a run too.
    const labels = landings(scene(item('a', 'callout', [30]), item('b', 'callout', [31.5]), item('c', 'badge', [33])))
    expect(at(labels)).toEqual([30, 31.5, 33])
    // Two, or three with a long gap, are not.
    expect(landings(scene(item('m1', 'list', [40, 41]), item('m2', 'chips', [44.5])))).toEqual([])
  })

  it('sounds a graphic that comes in alone, once, only when asked', () => {
    const lone = scene(item('m1', 'chips', [10]), item('m2', 'list', [20, 21]), item('m3', 'list', [30, 31, 32]))
    expect(at(landings(lone, [], [], true))).toEqual([10, 20, 30, 31, 32])
    expect(at(landings(lone))).toEqual([30, 31, 32])
  })

  it('clicks for what you would click, and keeps pages and cutaways quiet', () => {
    const cards = landings(scene(item('m1', 'video-cards', [10, 11, 12])))
    expect(cards.map((l) => l.kind)).toEqual(['click', 'click', 'click'])
    expect(landings(scene(item('m1', 'article', [10, 11, 12])))).toEqual([])
    expect(landings(scene(item('m1', 'footage', [10, 11, 12])))).toEqual([])
  })

  it('lands a title card with one sound: a boom on the first frame, a whoosh later on', () => {
    // One that comes in on the first frame lands with the owner's boom there, as its title comes on.
    const titles = landings(scene(item('m1', 'opener', [0.1, 0.7]), item('m2', 'title', [30, 31, 32])))
    expect(titles.map((l) => [l.kind, l.motion, l.run, Math.round(l.at * 10) / 10])).toEqual([
      ['hit', 'm1', false, 0],
      ['whoosh', 'm2', false, 30]
    ])
    expect(landings(scene(item('m1', 'opener', [0.6, 1]))).map((l) => l.kind)).toEqual(['whoosh'])
  })

  it('keeps clear of sounds already there and of each other, caps a run, and leaves out kinds ruled out', () => {
    expect(at(landings(scene(item('m1', 'list', [10, 11, 12])), [11.05]))).toEqual([10, 12])
    expect(landings(scene(item('m1', 'list', [10, 11, 12])), [], ['pop'])).toEqual([])
    const long = item('m1', 'list', Array.from({ length: 15 }, (_, i) => 10 + i))
    expect(landings(scene(long))).toHaveLength(12)
  })
})

/** Three sentences of four words, one a beat; a list whose rows come in as they are named. */
const doc: EditDoc = createDoc({
  id: 'd',
  title: 't',
  source: { id: 's1', path: '/a.mov', durationSec: 12, width: 1080, height: 1920, fps: 30 },
  words: wordsFromTranscript(
    [0, 1, 2].flatMap((k) =>
      ['Battery', 'screen', 'and', `price.`].map((text, i) => ({
        text,
        startSec: 0.5 + k * 2 + i * 0.4,
        endSec: 0.5 + k * 2 + i * 0.4 + 0.3
      }))
    ),
    's1'
  )
})
const ctx = { words: doc.words, sources: doc.sources }
const w = (i: number): string => doc.words[i].id
const LIST: Op = OpSchema.parse({
  op: 'motion-add',
  kind: 'list',
  style: 'stack',
  from: w(0),
  to: 'end',
  text: [],
  items: [
    { label: 'Battery', value: '20 h', at: w(0) },
    { label: 'Screen', value: '120 Hz', at: w(5) },
    { label: 'Price', value: '$999', at: w(11) }
  ]
})
const withList = (): EditDoc => {
  const r = applyOps(currentCut(doc), [{ op: 'aspect', aspect: 'vertical' }, LIST], ctx)
  expect(r.rejected).toEqual([])
  const last = doc.versions[doc.versions.length - 1]
  return { ...doc, versions: [...doc.versions.slice(0, -1), { ...last, cut: r.cut }] }
}

describe('sounds on what appears, in the edit', () => {
  it('puts a soft pop where each row lands, on the word it lands nearest, and says so', () => {
    const d = withList()
    const cut = currentCut(d)
    const resolved = resolveCut(cut, d.words, d.sources)
    const parts = partsOf(sceneOf(d, cut, resolved).items[0].layers)
    expect(parts.length).toBeGreaterThanOrEqual(3)
    const ops = appearOps(d, cut)
    const r = applyOps(cut, ops, ctx)
    expect(r.rejected).toEqual([])
    const placed = placeSfx(r.cut.beats, resolveCut(r.cut, d.words, d.sources))
    expect(placed.map((p) => p.atSec)).toEqual(parts.map((t) => expect.closeTo(t, 2)))
    expect(placed.every((p) => p.sfx.kind === 'pop' && p.sfx.gainDb === RUN_GAIN_DB && p.sfx.motion)).toBe(true)
    expect(describePlan(ops, resolved, resolveCut(r.cut, d.words, d.sources), r.cut)).toMatch(
      new RegExp(`lands with a pop on each of its ${parts.length} parts`)
    )
  })

  it('places them again rather than twice, and takes them off with the graphic or a change to its timing', () => {
    const d = withList()
    const once = applyOps(currentCut(d), appearOps(d, currentCut(d)), ctx).cut
    const twice = applyOps(once, appearOps(d, once), ctx).cut
    const sounds = (c: typeof once): number => c.beats.reduce((n, b) => n + (b.sfx?.length ?? 0), 0)
    expect(sounds(twice)).toBe(sounds(once))
    const id = once.motion![0].id
    expect(sounds(applyOps(once, [{ op: 'motion-update', id, color: '#ff0000' }], ctx).cut)).toBe(sounds(once))
    // New words in the same rows keep them; a row at another word does not.
    const rows = once.motion![0].items
    const renamed = rows.map((r) => ({ ...r, label: r.label.toUpperCase() }))
    expect(sounds(applyOps(once, [{ op: 'motion-update', id, items: renamed }], ctx).cut)).toBe(sounds(once))
    const moved = rows.map((r, i) => (i === 1 ? { ...r, at: w(6) } : r))
    expect(sounds(applyOps(once, [{ op: 'motion-update', id, items: moved }], ctx).cut)).toBe(0)
    expect(sounds(applyOps(once, [{ op: 'motion-update', id, from: w(1) }], ctx).cut)).toBe(0)
    expect(sounds(applyOps(once, [{ op: 'motion-remove', ids: [id] }], ctx).cut)).toBe(0)
    // A sound of the person's own on the same beat stays through all of it.
    const mine = applyOps(once, [{ op: 'sfx', beats: [once.beats[0].id], add: { kind: 'ding' } }], ctx).cut
    expect(sounds(applyOps(mine, [{ op: 'motion-remove', ids: [id] }], ctx).cut)).toBe(1)
  })

  it('/sfx graphics puts them on and /sfx graphics off takes only them off', () => {
    const d = withList()
    const on = sfxCommand(d, 'graphics', null, null)
    if (!('ops' in on)) throw new Error(JSON.stringify(on))
    const cut = applyOps(currentCut(d), [...on.ops, { op: 'sfx', beats: ['b1'], add: { kind: 'ding' } }], ctx).cut
    const off = sfxCommand({ ...d, versions: [{ ...d.versions[0], cut }] }, 'graphics off', null, null)
    if (!('ops' in off)) throw new Error(JSON.stringify(off))
    const after = applyOps(cut, off.ops, ctx).cut
    expect(after.beats.flatMap((b) => b.sfx ?? []).map((s) => s.kind)).toEqual(['ding'])
    expect(sfxCommand(doc, 'graphics', null, null)).toEqual({ say: 'There are no graphics for a sound to land with.' })
  })

  it('is part of /all for a talking head, and not for a podcast', () => {
    const d = withList()
    const kinds = (profile: string): number =>
      finishOps(d, profile).ops.filter((o) => o.op === 'sfx' && o.add?.motion).length
    expect(kinds('talking-head')).toBeGreaterThanOrEqual(3)
    expect(kinds('podcast')).toBe(0)
    // Never pops: none.
    const never = finishOps(d, 'talking-head', null, ['sfx:pop'])
    expect(never.ops.some((o) => o.op === 'sfx' && o.add?.motion)).toBe(false)
    expect(never.left).toEqual(['sfx:pop'])
  })
})
