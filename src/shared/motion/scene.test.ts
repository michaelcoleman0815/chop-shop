import { describe, expect, it } from 'vitest'
import {
  applyOps,
  commit,
  createDoc,
  currentCut,
  EditDocSchema,
  OpSchema,
  resolveCut,
  wordsFromTranscript,
  type EditDoc
} from '../edit'
import { describePlan } from '../presets'
import { activeSpans, buildScene, DEFAULT_THEME, parseAnchor, parseLength, type MotionScene } from '.'

/**
 * Graphics as ops on the edit: added, changed and removed as versions, and
 * resolved onto the output clock through the cut, so they follow the speech.
 */

const source = { id: 's1', path: '/take.mov', durationSec: 12, width: 1080, height: 1920, fps: 30 }
const words = wordsFromTranscript(
  [
    ['So', 0.5, 0.7],
    ["here's", 0.72, 1.0],
    ['the', 1.02, 1.1],
    ['thing.', 1.12, 1.5],
    ['Um', 2.4, 2.6],
    ['most', 2.7, 2.95],
    ['people', 3.0, 3.4],
    ['never', 3.45, 3.8],
    ['open', 3.85, 4.1],
    ['the', 4.12, 4.2],
    ['settings.', 4.25, 4.9]
  ].map(([text, startSec, endSec]) => ({
    text: text as string,
    startSec: startSec as number,
    endSec: endSec as number
  })),
  's1'
)

const box = { kind: 'shape' as const, shape: { type: 'rect' as const, w: 100, h: 100 }, fill: '#ff0000' }
const custom = (from: string, to = '', extra: Record<string, unknown> = {}) => ({
  op: 'motion-add' as const,
  kind: 'layers' as const,
  from,
  to,
  layers: [box],
  ...extra
})

function scene(doc: EditDoc): MotionScene {
  const cut = currentCut(doc)
  return buildScene({
    cut,
    resolved: resolveCut(cut, doc.words, doc.sources),
    words: doc.words,
    size: { width: 1080, height: 1920 },
    theme: DEFAULT_THEME
  })
}

const fresh = (): EditDoc => createDoc({ id: 'd', title: 't', source, words })

describe('anchors', () => {
  it('reads words, beats, the cut’s ends, offsets and lengths', () => {
    expect(parseAnchor('w12')).toEqual({ on: 'id', id: 'w12', edge: 'start', offset: 0 })
    expect(parseAnchor('w12.end')).toEqual({ on: 'id', id: 'w12', edge: 'end', offset: 0 })
    expect(parseAnchor('w12-0.3')).toEqual({ on: 'id', id: 'w12', edge: 'start', offset: -0.3 })
    expect(parseAnchor('b3.end+1')).toEqual({ on: 'id', id: 'b3', edge: 'end', offset: 1 })
    expect(parseAnchor('end-2')).toEqual({ on: 'cut', id: null, edge: 'end', offset: -2 })
    expect(parseAnchor('start')).toEqual({ on: 'cut', id: null, edge: 'start', offset: 0 })
    expect(parseAnchor('12')).toBeNull()
    expect(parseAnchor('w12.middle')).toBeNull()
    expect(parseAnchor('start.end')).toBeNull()
    expect(parseAnchor('')).toBeNull()
    expect(parseLength('4s')).toBe(4)
    expect(parseLength('1.5 s')).toBe(1.5)
    expect(parseLength('w4')).toBeNull()
  })
})

describe('motion ops', () => {
  it('leaves documents saved before graphics existed readable, with none', () => {
    const doc = fresh()
    const old = JSON.parse(JSON.stringify(doc)) as { versions: { cut: Record<string, unknown> }[] }
    for (const v of old.versions) delete v.cut.motion
    const parsed = EditDocSchema.parse(old)
    expect(currentCut(parsed).motion).toEqual([])
  })

  it('adds a graphic as an op the schema knows, with the next id', () => {
    expect(OpSchema.safeParse(custom('w6')).success).toBe(true)
    let doc = commit(fresh(), [custom('w6')], 'x').doc
    doc = commit(doc, [custom('w8')], 'x').doc
    expect(currentCut(doc).motion.map((m) => m.id)).toEqual(['m1', 'm2'])
    // Slots it left out take their defaults.
    expect(currentCut(doc).motion[0]).toMatchObject({ to: '', text: [], style: '', fx: [] })
  })

  it('refuses what it cannot place, with a sentence, and leaves the cut alone', () => {
    const doc = fresh()
    const cut = currentCut(doc)
    const ctx = { words: doc.words, sources: doc.sources }
    const r = applyOps(
      cut,
      [
        custom('w99'),
        custom('w6', 'b9'),
        custom('w6', '', { color: 'yellow' }),
        { ...custom('w6'), layers: [] },
        { op: 'motion-update', id: 'm7', style: 'bar' },
        { op: 'motion-remove', ids: ['m3'] },
        { op: 'motion-add', kind: 'layers', from: 'later' }
      ],
      ctx
    )
    expect(r.applied).toHaveLength(0)
    expect(r.rejected.map((x) => x.reason)).toEqual([
      'There is no word or beat w99.',
      'There is no word or beat b9.',
      'yellow is not a colour I can use; give it as #RRGGBB.',
      'A custom graphic needs at least one layer.',
      'There is no graphic m7.',
      'There is no graphic m3.',
      'There is no word or beat later.'
    ])
    expect(r.cut).toBe(cut)
  })

  it('changes only what an update names, and removes by id', () => {
    let doc = commit(fresh(), [custom('w6', '3s', { text: ['one'], place: 'top' })], 'x').doc
    doc = commit(doc, [{ op: 'motion-update', id: 'm1', to: '', text: [], place: 'bottom', color: '#ff0000' }], 'x').doc
    expect(currentCut(doc).motion[0]).toMatchObject({ to: '3s', text: ['one'], place: 'bottom', color: '#ff0000' })
    doc = commit(doc, [{ op: 'motion-update', id: 'm1', color: 'none', to: 'none' }], 'x').doc
    expect(currentCut(doc).motion[0]).toMatchObject({ color: '', to: '' })
    doc = commit(doc, [{ op: 'motion-remove', ids: ['m1'] }], 'x').doc
    expect(currentCut(doc).motion).toEqual([])
  })

  it('says what changed in the version summary', () => {
    const doc = fresh()
    const r = resolveCut(currentCut(doc), doc.words, doc.sources)
    expect(describePlan([custom('w6')] as never, r, r)).toBe('A custom graphic of one layer comes in.')
    expect(describePlan([{ op: 'motion-remove', ids: ['m1', 'm2'] }], r, r)).toBe('Two graphics are gone.')
  })
})

describe('the scene', () => {
  it('puts a graphic on its word, and moves it when the cut changes', () => {
    let doc = commit(fresh(), [custom('w7', '2s')], 'x').doc
    const before = scene(doc).items[0]
    const said = resolveCut(currentCut(doc), doc.words, doc.sources).words.find((w) => w.id === 'w7')!
    expect(before.at).toBeCloseTo(said.outStart)
    expect(before.end - before.at).toBeCloseTo(2)
    expect(before.layers[0].start).toBeCloseTo(before.start)
    // Cutting the first beat pulls "people" earlier, and the graphic with it.
    doc = commit(doc, [{ op: 'remove', beats: ['b1'] }], 'x').doc
    const after = scene(doc).items[0]
    const now = resolveCut(currentCut(doc), doc.words, doc.sources).words.find((w) => w.id === 'w7')!
    expect(after.at).toBeCloseTo(now.outStart)
    expect(after.at).toBeLessThan(before.at - 0.5)
    // Moving its beat to the front moves it to the front.
    doc = commit(doc, [{ op: 'move', beat: 'b2', to: 0 }], 'x').doc
    expect(scene(doc).items[0].at).toBeLessThan(1.5)
  })

  it('lands on the next word said when its own is struck, and hides when its beat is gone', () => {
    let doc = commit(fresh(), [custom('w7', '1s')], 'x').doc
    doc = commit(doc, [{ op: 'strike', from: 'w7', to: 'w7' }], 'x').doc
    const r = resolveCut(currentCut(doc), doc.words, doc.sources)
    expect(scene(doc).items[0].at).toBeCloseTo(r.words.find((w) => w.id === 'w8')!.outStart)
    doc = commit(doc, [{ op: 'remove', beats: ['b2'] }], 'x').doc
    const s = scene(doc)
    expect(s.items).toHaveLength(0)
    expect(s.hidden).toEqual([{ id: 'm1', reason: 'What it was on is no longer in the cut.' }])
  })

  it('ends on an anchor, a length, the cut’s end, or its own length', () => {
    const doc = commit(
      fresh(),
      [custom('start', 'w4.end'), custom('w6', '1.5s'), custom('w6', 'end'), custom('w6'), custom('w9', 'w6')],
      'x'
    ).doc
    const r = resolveCut(currentCut(doc), doc.words, doc.sources)
    const [a, b, c, d, e] = scene(doc).items
    expect(a.start).toBe(0)
    expect(a.end).toBeCloseTo(r.words.find((w) => w.id === 'w4')!.outEnd)
    expect(b.end - b.at).toBeCloseTo(1.5)
    expect(c.end).toBeCloseTo(r.durationSec)
    // A custom graphic lasts 3 s by itself, held to the end of the cut.
    expect(d.end).toBeCloseTo(Math.min(r.durationSec, d.at + 3))
    // An end that comes before the start once the cut is arranged falls back to the length.
    expect(e.end).toBeCloseTo(Math.min(r.durationSec, e.at + 3))
  })

  it('times hand-built layers from the graphic’s start, or from anchors', () => {
    const doc = commit(
      fresh(),
      [
        custom('w6', '3s', {
          layers: [
            { ...box, start: 0.5, end: 1 },
            { ...box, start: 'w8', end: 'w9.end' }
          ]
        })
      ],
      'x'
    ).doc
    const r = resolveCut(currentCut(doc), doc.words, doc.sources)
    const item = scene(doc).items[0]
    expect(item.layers[0].start).toBeCloseTo(item.start + 0.5)
    expect(item.layers[0].end).toBeCloseTo(item.start + 1)
    expect(item.layers[1].start).toBeCloseTo(r.words.find((w) => w.id === 'w8')!.outStart)
    expect(item.layers[1].end).toBeCloseTo(r.words.find((w) => w.id === 'w9')!.outEnd)
  })

  it('lays a hand-built graphic’s wash under the captions, so it never dims them, and keeps what stands on it over', () => {
    // The planner's secure-screen panel: a dark wash up the lower half, the panel on it (2 December 2026).
    const wash = { kind: 'shape' as const, shape: { type: 'rect' as const, w: 1080, h: 1056 }, fill: 'rgba(8,8,10,0.8)', transform: { x: 540, y: 1392 } }
    const panel = { kind: 'shape' as const, shape: { type: 'rect' as const, w: 900, h: 136, radius: 30 }, fill: '#202024', transform: { x: 540, y: 1235 } }
    const doc = commit(fresh(), [custom('w5', 'w11.end', { place: 'foot', layers: [wash, panel] })], 'x').doc
    const s = scene(doc)
    const has = (l: unknown, h: number): boolean => JSON.stringify(l).includes(`"h":${h}`)
    expect(s.under?.some((l) => has(l, 1056))).toBe(true)
    expect(s.under?.some((l) => has(l, 136))).toBe(false)
    expect(s.layers.findIndex((l) => has(l, 1056))).toBeLessThan(s.layers.findIndex((l) => has(l, 136)))
  })

  it('finds the stretches with something to draw, merging short gaps', () => {
    const l = (start: number, end: number) => ({ ...box, start, end })
    expect(activeSpans([l(1, 2), l(2.1, 3), l(5, 6), l(5.5, 7)], 10)).toEqual([
      { start: 1, end: 3 },
      { start: 5, end: 7 }
    ])
    expect(activeSpans([l(-1, 0.5), l(9, 12)], 10)).toEqual([
      { start: 0, end: 0.5 },
      { start: 9, end: 10 }
    ])
  })
})

describe('a full-frame graphic near a cut', () => {
  it('takes its end onto a cut a few frames after it, and its start onto one a few frames either side', async () => {
    const { onCuts, STRIP_NEAR_CUT } = await import('./scene')
    const tl = { duration: 20, beats: new Map([['b1', { outStart: 0 }], ['b2', { outStart: 5.54 }], ['b3', { outStart: 9.9 }]]) } as never
    // Ends 0.04 s before the cut to B-roll: now on it, so the speaker does not flash for two frames.
    expect(onCuts({ at: 3.3, start: 3.26, end: 5.5 }, tl)).toEqual({ at: 3.3, start: 3.26, end: 5.54 })
    // Starts a tenth after a cut: now on it.
    expect(onCuts({ at: 10, start: 10, end: 12 }, tl)).toMatchObject({ start: 9.9, end: 12 })
    // Far from a cut, left alone.
    expect(onCuts({ at: 6, start: 6, end: 8 }, tl)).toEqual({ at: 6, start: 6, end: 8 })
    // What fills a split's strip reaches further: a third of a second before one, as a name card's last word was, or
    // 0.6 s, is still a flash of the strip's footage, so it goes on to the cut. Most of a second is a shot.
    expect(onCuts({ at: 3.3, start: 3.26, end: 5.21 }, tl).end).toBe(5.21)
    expect(onCuts({ at: 3.3, start: 3.26, end: 5.21 }, tl, STRIP_NEAR_CUT).end).toBe(5.54)
    expect(onCuts({ at: 3.3, start: 3.26, end: 4.94 }, tl, STRIP_NEAR_CUT).end).toBe(5.54)
    expect(onCuts({ at: 3.3, start: 3.26, end: 4.7 }, tl, STRIP_NEAR_CUT).end).toBe(4.7)
    // Its lead before a first word said just after a cut, a tenth before it: on to the cut, not over the shot before.
    expect(onCuts({ at: 9.8, start: 9.8, end: 12 }, tl, STRIP_NEAR_CUT)).toEqual({ at: 9.9, start: 9.9, end: 12 })
    expect(onCuts({ at: 9.8, start: 9.8, end: 12 }, tl)).toMatchObject({ start: 9.9 })
    // Most of a fifth of a second before it is its own, and stays.
    expect(onCuts({ at: 9.7, start: 9.7, end: 12 }, tl).start).toBe(9.7)
    // Where the picture cuts, rather than where the beat starts: a beat's picture moved onto a cut in the recording
    // (Source.cuts) 23 ms before its first word, so a card in the split's strip before it leaves with that split, not
    // two frames over the footage after it (the news Short, 9 December 2026).
    const moved = { ...(tl as object), cuts: [0, 5.517, 9.9] } as never
    expect(onCuts({ at: 3.3, start: 3.26, end: 5.21 }, moved, STRIP_NEAR_CUT).end).toBe(5.517)
    // Drawn for an export, the export's picture cuts on the output frame nearest the cut, so a graphic on a cut comes and
    // goes on that frame: a card ending on a cut at 16.19 s leaves on 16.183 s, the frame the next shot starts on, not
    // a frame over it (the news Short). One that ends on the cut exactly is taken there too, and so is a start.
    const at60 = { duration: 20, beats: new Map([['b1', { outStart: 0 }], ['b2', { outStart: 16.19 }]]), fps: 60 } as never
    expect(onCuts({ at: 14, start: 14, end: 16.19 }, at60).end).toBeCloseTo(971 / 60, 6)
    expect(onCuts({ at: 14, start: 14, end: 16.1 }, at60).end).toBeCloseTo(971 / 60, 6)
    expect(onCuts({ at: 16.19, start: 16.19, end: 18 }, at60).start).toBeCloseTo(971 / 60, 6)
    // Off a cut, left on its own time.
    expect(onCuts({ at: 10, start: 10, end: 12.004 }, at60)).toEqual({ at: 10, start: 10, end: 12.004 })
  })

  it('reads where the picture cuts from the cut itself, J and L cuts and all', async () => {
    const { timelineFor } = await import('./timing')
    const words = wordsFromTranscript(
      'One two three. Four five six.'.split(' ').map((text, i) => ({ text, startSec: i * 0.5, endSec: i * 0.5 + 0.4 })),
      's1'
    )
    const source = { id: 's1', path: '/v/take.mp4', durationSec: 4, width: 1080, height: 1920, fps: 30, cuts: [1.4] }
    const doc = createDoc({ id: 'd', title: 't', source, words })
    const cut = commit(doc, [{ op: 'treat', beats: ['b2'], set: { frame: 'broll', broll: { path: '/v/b.mp4', inSec: 0, muted: true } } }], 'x').doc
    const c = currentCut(cut)
    const resolved = resolveCut(c, cut.words, cut.sources)
    const tl = timelineFor(c, resolved, cut.words)
    const b2 = resolved.beats.find((b) => b.id === 'b2')!
    // The cutaway's picture comes in on the speaker's own cut, two frames of the recording before it, ahead of its words.
    expect(tl.cuts![1]).toBeCloseTo(1.4 - 2 / 30, 3)
    expect(tl.cuts![1]).toBeLessThan(b2.outStart)
  })
})

describe('a page over something beside the speaker', () => {
  it('ends the list beside the speaker on the cut to the page, rather than sliding it off over the page', async () => {
    const { createDoc, currentCut, resolveCut, wordsFromTranscript, applyOps } = await import('../edit')
    const { buildScene, DEFAULT_THEME, designSize } = await import('.')
    const words = wordsFromTranscript(Array.from({ length: 30 }, (_, i) => ({ text: `w${i}`, startSec: 0.5 + i * 0.4, endSec: 0.8 + i * 0.4 })), 's1')
    const source = { id: 's1', path: '/x.mov', durationSec: 14, width: 1080, height: 1920, fps: 30 }
    const doc = createDoc({ id: 'd', title: 't', source, words })
    const asset = { id: 'a1', kind: 'image' as const, path: '/page.png', title: 'page', durationSec: null, width: 1560, height: 720, origin: { type: 'file' as const, url: null, author: null, license: null, range: null } }
    const ops = [
      { op: 'motion-add', kind: 'aside', from: doc.words[2].id, to: doc.words[20].id, style: 'list', place: 'left', items: [{ label: 'One', at: doc.words[3].id }, { label: 'Two', at: doc.words[6].id }] },
      { op: 'motion-add', kind: 'article', from: doc.words[12].id, to: doc.words[16].id, text: ['a1'], style: 'cut' }
    ]
    const r = applyOps(currentCut(doc), ops as never, { words: doc.words, sources: doc.sources, assets: [asset] })
    const resolved = resolveCut(r.cut, doc.words, doc.sources)
    const scene = buildScene({ cut: r.cut, resolved, words: doc.words, size: designSize(r.cut.aspect, source), theme: DEFAULT_THEME, assets: [asset] })
    const aside = scene.items.find((i) => i.kind === 'aside')
    const page = scene.items.find((i) => i.kind === 'article')
    expect(page).toBeDefined()
    expect(aside?.end).toBeCloseTo(page?.start ?? -1, 3)
  })
})

describe('a card in a split’s strip', () => {
  it('slides in and out with the split over the speaker’s own picture, on its curve, rather than popping on', async () => {
    const { createDoc, currentCut, resolveCut, wordsFromTranscript, applyOps, pictureSpan, splitShare } = await import('../edit')
    const { buildScene, DEFAULT_THEME, designSize } = await import('.')
    // Three sentences said straight on, the middle one a split.
    const said = Array.from({ length: 18 }, (_, i) => ({
      text: i % 6 === 5 ? `end${i}.` : `w${i}`,
      startSec: 0.3 + i * 0.32,
      endSec: 0.3 + (i + 1) * 0.32
    }))
    const source = { id: 's1', path: '/x.mov', durationSec: 8, width: 1080, height: 1920, fps: 30 }
    const doc = createDoc({ id: 'd', title: 't', source, words: wordsFromTranscript(said, 's1') })
    const broll = { path: '/stage.mp4', inSec: 0, muted: true, share: 0.33 }
    const ops = [
      { op: 'treat', beats: ['b2'], set: { frame: 'split', broll } },
      { op: 'motion-add', kind: 'named', from: doc.words[6].id, to: doc.words[11].id, style: 'app', items: [{ label: 'Twitch' }], text: ['Twitch'], color: '#9146FF' }
    ]
    const r = applyOps(currentCut(doc), ops as never, { words: doc.words, sources: doc.sources })
    expect(r.rejected).toEqual([])
    const resolved = resolveCut(r.cut, doc.words, doc.sources)
    const size = designSize(r.cut.aspect, source)
    const scene = buildScene({ cut: r.cut, resolved, words: doc.words, size, theme: DEFAULT_THEME, assets: [] })
    const card = scene.items.find((i) => i.kind === 'named')
    const group = card?.layers[0]
    expect(group?.kind).toBe('group')
    const y = group?.transform?.y as { keys: { t: number; v: number }[] }
    const span = pictureSpan(resolved.pieces.find((p) => p.beat === 'b2')!)
    const h = Math.round((scene.frame.height * splitShare(broll)) / 2) * 2
    // Up out of the frame as the split starts, down in place 0.4 s on; back up over its last 0.4 s.
    expect(y.keys.map((k) => k.v)).toEqual([-h, 0, 0, -h])
    const at = y.keys.map((k) => k.t + (group?.start ?? 0))
    expect(at[0]).toBeCloseTo(span.outStart, 3)
    expect(at[1]).toBeCloseTo(span.outStart + 0.4, 3)
    expect(at[3]).toBeCloseTo(span.outEnd, 3)
  })
})
