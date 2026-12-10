import { describe, expect, it } from 'vitest'
import { applyOps } from './ops'
import { createDoc, currentCut } from './doc'
import { resolveCut } from './resolve'
import type { Source, Word } from './schema'

/**
 * A Short opens on the talk and ends on the payoff, as the big tech channels cut theirs (docs/research/tech-content.md,
 * "Ten more Shorts"): talk by the third frame, the end 0.03 to 0.25 s after the last word.
 */
const UPRIGHT: Source = { id: 's1', path: '/footage/take.mp4', durationSec: 30, width: 1080, height: 1920, fps: 60 }
const WIDE: Source = { ...UPRIGHT, width: 1920, height: 1080 }

/** A sentence from 2 s; with `still`, its mouth still a while before it and long after its last word, as a held pose is. */
function words(still = true): Word[] {
  return 'Netflix blocks every screenshot you take'.split(' ').map((text, i) => ({
    id: `w${i + 1}`,
    source: 's1',
    text: i === 6 ? 'take.' : text,
    startSec: 2 + i * 0.32,
    endSec: 2 + i * 0.32 + 0.26,
    ...(still && i === 0 ? { stillBefore: [1.2, 1.7] as [number, number] } : {}),
    ...(still && i === 6 ? { stillAfter: [4.5, 5.6] as [number, number] } : {})
  }))
}

function ends(source: Source, padIn: number, padOut: number, still = true): { lead: number; tail: number } {
  const ws = words(still)
  const doc = createDoc({ id: 'd', title: 'Short', source, words: ws })
  const cut = currentCut(doc)
  const padded = applyOps(cut, cut.beats.map((b) => ({ op: 'pad' as const, beat: b.id, padIn, padOut })), { words: ws, sources: [source] }).cut
  const r = resolveCut(padded, ws, [source])
  const first = r.pieces[0]
  const last = r.pieces[r.pieces.length - 1]
  return { lead: ws[0].startSec - first.srcStart, tail: last.srcEnd - ws[ws.length - 1].endSec }
}

describe('a Short’s ends', () => {
  it('opens at most a tenth of a second before its first word, and ends at most 0.25 s after its last', () => {
    const { lead, tail } = ends(UPRIGHT, 0.6, 0.9)
    expect(lead).toBeLessThanOrEqual(0.1 + 1e-9)
    expect(tail).toBeLessThanOrEqual(0.25 + 1e-9)
    expect(tail).toBeGreaterThanOrEqual(0.03)
  })

  it('keeps the usual padding where it is already that tight', () => {
    const { lead, tail } = ends(UPRIGHT, 0.08, 0.12, false)
    expect(lead).toBeCloseTo(0.08, 6)
    expect(tail).toBeCloseTo(0.12, 6)
  })

  it('leaves a wide video’s ends as they were padded', () => {
    const { lead, tail } = ends(WIDE, 0.6, 0.9)
    expect(lead).toBeGreaterThan(0.3)
    expect(tail).toBeGreaterThan(0.5)
  })
})
