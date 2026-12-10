import { describe, expect, it } from 'vitest'
import type { AudioMap } from '../audio/map'
import { commit, createDoc, currentCut, resolveCut, throughId, type EditDoc, type Word } from '../edit'
import { momentsOf, povCoverage, povSessionOf, povSounds, type PovPlan } from './choose'
import { planFriends, PLAYER_COLOURS, playerColours } from './friends'
import { readPovWords } from './modes'

/**
 * Three players: s1 (home, a game with no camera), s2 with a camera boxed bottom left, s3 with one keyed over the
 * game. s2 talks and laughs hard into their own microphone; everyone laughs together at 62 s.
 */
function session(): EditDoc {
  const lines: { who: 's1' | 's2' | 's3'; at: number; n: number }[] = [
    { who: 's1', at: 1, n: 8 },
    { who: 's2', at: 7, n: 6 },
    { who: 's1', at: 12, n: 10 },
    { who: 's3', at: 20, n: 8 },
    { who: 's2', at: 26, n: 6 },
    { who: 's2', at: 33, n: 8 },
    { who: 's1', at: 39, n: 8 },
    { who: 's3', at: 48, n: 6 },
    { who: 's1', at: 53, n: 10 },
    { who: 's2', at: 67, n: 8 }
  ]
  const words: Word[] = []
  const said = new Map<string, string>()
  for (const line of lines)
    for (let k = 0; k < line.n; k++) {
      const id = `w${words.length + 1}`
      words.push({ id, source: 's1', text: k === line.n - 1 ? 'done.' : 'word', startSec: line.at + k * 0.4, endSec: line.at + k * 0.4 + 0.3 })
      said.set(id, line.who)
    }
  const home = { id: 's1', path: '/Session pov-1.mp4', durationSec: 80, width: 1920, height: 1080, fps: 30 }
  let doc = createDoc({ id: 'd', title: 'Session', source: home, words })
  doc = {
    ...doc,
    sources: [
      ...doc.sources,
      {
        id: 's2',
        path: '/Session pov-2.mp4',
        durationSec: 80,
        width: 1920,
        height: 1080,
        fps: 30,
        layout: { cam: { x: 0.02, y: 0.55, w: 0.3, h: 0.42 }, face: { x: 0.1, y: 0.62, w: 0.1, h: 0.18 }, score: 0.8, seen: 0.9 }
      },
      {
        id: 's3',
        path: '/Session pov-3.mp4',
        durationSec: 90,
        width: 1920,
        height: 1080,
        fps: 30,
        layout: { cam: { x: 0.6, y: 0.55, w: 0.3, h: 0.45 }, face: { x: 0.7, y: 0.55, w: 0.12, h: 0.2 }, score: 0.6, seen: 0.9 }
      }
    ]
  }
  doc = commit(doc, [{ op: 'sync', source: 's2', of: 's1', offsetSec: -5 }, { op: 'sync', source: 's3', of: 's1', offsetSec: 3 }], 'Lined up.').doc
  const map = (view: string, segments: AudioMap['segments']): AudioMap => ({
    v: 1,
    words: Object.fromEntries(words.map((w) => [w.id, [said.get(w.id) === view ? -20 : -32, null]])),
    segments,
    emphasis: [],
    level: { floor: -60, speech: -20 }
  })
  // s2's own laugh, loud in their microphone and faint through the chat in the others'.
  const laugh = (db: number) => ({ kind: 'laughter' as const, startSec: 30, endSec: 31.5, db })
  const together = (db: number) => ({ kind: 'laughter' as const, startSec: 62, endSec: 64, db })
  return {
    ...doc,
    audio: {
      s1: map('s1', [laugh(-34), together(-18)]),
      [throughId('s1', 's2')]: map('s2', [laugh(-8), together(-19)]),
      [throughId('s1', 's3')]: map('s3', [laugh(-34), together(-17)])
    }
  }
}

describe('friends playing together', () => {
  it('is what /povs friends and a gaming edit ask for', () => {
    expect(readPovWords('friends')?.mode).toBe('friends')
    expect(readPovWords('edit it like the goobers')?.mode).toBe('friends')
    expect(readPovWords('talking')?.mode).toBe('talking')
  })

  it('gives each player a colour of their own, the person first', () => {
    const colours = playerColours({
      home: { id: 's1', label: 'Mine', offsetSec: 0 },
      others: [
        { id: 's2', label: 'Two', offsetSec: 0 },
        { id: 's3', label: 'Three', offsetSec: 0 }
      ]
    })
    expect(colours.get('s1')).toBe(PLAYER_COLOURS[0])
    expect(new Set(colours.values()).size).toBe(3)
  })

  it("draws only the on-screen player's own camera, never one over another's view, and leaves a keyed one be", () => {
    const doc = session()
    const plan = planFriends(doc, { mode: 'friends' }) as PovPlan
    expect('ops' in plan).toBe(true)
    // Jelly never snaps the whole frame in.
    expect(plan.ops.some((o) => o.op === 'camera')).toBe(false)
    const cut = currentCut(commit(doc, plan.ops, 'friends').doc)
    const shownOf = (b: (typeof cut.beats)[number]): string => (b.treatment.angle?.layout === 'full' ? b.treatment.angle.source : 's1')
    const played = cut.beats.filter((b) => b.treatment.player)
    expect(played.length).toBeGreaterThan(0)
    for (const b of played) {
      const cam = b.treatment.player!.cam
      // s2's boxed camera on s2's view only; s3's keyed one and s1's none are never drawn.
      expect(cam).toBe(shownOf(b) === 's2' ? 's2' : null)
    }
    expect(played.some((b) => b.treatment.player!.cam === 's2')).toBe(true)
  })

  it("grows a player's camera on their own big reaction, on their own view, from the moment it starts", () => {
    const doc = session()
    const session_ = povSessionOf(doc)!
    const big = momentsOf(povSounds(doc, session_), doc.words, povCoverage(doc, session_)).filter((m) => m.view === 's2' && m.kind === 'laugh')
    expect(big.length).toBeGreaterThan(0)
    // With the play between the lines in, as when a session comes in, so the laugh is in the cut.
    const after = commit(doc, (planFriends(doc, { mode: 'friends', fill: true }) as PovPlan).ops, 'friends').doc
    const cut = currentCut(after)
    const resolved = resolveCut(cut, after.words, after.sources)
    const grown = cut.beats.filter((b) => b.treatment.player?.grow != null)
    expect(grown.length).toBeGreaterThan(0)
    for (const b of grown) {
      expect(b.treatment.player!.cam).not.toBeNull()
      const pieces = resolved.pieces.filter((p) => p.beat === b.id)
      const from = Math.min(...pieces.map((p) => p.srcStart))
      const to = Math.max(...pieces.map((p) => p.srcEnd))
      expect(b.treatment.player!.grow!).toBeGreaterThanOrEqual(from)
      expect(b.treatment.player!.grow!).toBeLessThan(to)
    }
    // s2's laugh is on s2's view when the cut is there for it.
    const onIt = cut.beats.find((b) => {
      const ps = resolved.pieces.filter((p) => p.beat === b.id)
      return b.treatment.player?.cam === 's2' && ps.some((p) => p.srcStart <= 30.2 && p.srcEnd > 30.2)
    })
    expect(onIt).toBeDefined()
    const start = Math.min(...resolved.pieces.filter((p) => p.beat === onIt!.id).map((p) => p.srcStart))
    expect(onIt!.treatment.player!.grow).toBeCloseTo(Math.max(big[0].startSec, start), 2)
  })
})
