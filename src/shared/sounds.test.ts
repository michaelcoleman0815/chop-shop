import { describe, expect, it } from 'vitest'
import { placeSfx, sfxGainDb, SfxSchema } from './edit/sfx'
import type { Op } from './edit/schema'
import {
  bestSounds,
  landOf,
  ownFor,
  ownSoundOps,
  placedSound,
  soundById,
  soundKindOf,
  soundsLines,
  withOwnSounds,
  type OwnSound
} from './sounds'

const own = (kind: OwnSound['kind'], name: string, over: Partial<OwnSound> = {}): OwnSound => ({
  path: `/sounds/${kind}/${name}.wav`,
  name,
  kind,
  sec: 0.6,
  leadSec: 0.04,
  landSec: kind === 'whoosh' ? 0.3 : kind === 'riser' ? 0.6 : 0,
  peakDb: -3,
  ...over
})
const LIBRARY = [own('whoosh', 'Air 1'), own('whoosh', 'Air 2'), own('pop', 'Hollow Pop', { sec: 0.1 }), own('paper', 'Page turn')]
const timing = { beats: [{ id: 'b1', outStart: 2 }], words: [{ id: 'w1', outStart: 5 }] }

describe('own sounds', () => {
  it('says what a file is from its folder when that names a kind, else its name, else its folder', () => {
    expect(soundKindOf('Air 1', 'whoosh')).toBe('whoosh')
    expect(soundKindOf('Mechanical Keyboard Click 15')).toBe('type')
    expect(soundKindOf('Camera Shutter Click 01')).toBe('shutter')
    expect(soundKindOf('Swooshy Approach 05')).toBe('riser')
    expect(soundKindOf('turn_fast_paper_01')).toBe('paper')
    expect(soundKindOf('10', 'Whooshes')).toBe('whoosh')
    expect(soundKindOf('Always Sunny Theme')).toBe('other')
  })

  it('lands a whoosh at its loudest, a riser where it ends, and anything else as it starts', () => {
    expect(landOf('whoosh', 0.9, 0.4)).toBe(0.4)
    expect(landOf('riser', 2.2, 2.1)).toBe(2.2)
    expect(landOf('pop', 0.1, 0.02)).toBe(0)
    // On a beat at 2 s: the whoosh starts 0.3 s before it, with the file's silence skipped.
    const sfx = SfxSchema.parse(placedSound(LIBRARY[0]))
    const [p] = placeSfx([{ id: 'b1', sfx: [sfx] }], timing)
    expect(p.startSec).toBeCloseTo(1.7, 9)
    expect(p.trimSec).toBeCloseTo(0.04, 9)
    // On the first moment of the video, the part that would come before it is trimmed, so it still lands in time.
    const [first] = placeSfx([{ id: 'b1', sfx: [sfx] }], { ...timing, beats: [{ id: 'b1', outStart: 0.1 }] })
    expect(first.startSec).toBe(0)
    expect(first.trimSec).toBeCloseTo(0.24, 9)
  })

  it('plays only part of a long recording, and less of it where its start would come before the video', () => {
    const stroke = SfxSchema.parse({ path: '/s/marker.wav', leadSec: 10, playSec: 0.6, landSec: 0.2, peakDb: -26 })
    const [p] = placeSfx([{ id: 'b1', sfx: [stroke] }], timing)
    expect([p.startSec, p.trimSec, p.playSec]).toEqual([expect.closeTo(1.8, 9), 10, 0.6])
    const at = (outStart: number) => placeSfx([{ id: 'b1', sfx: [stroke] }], { ...timing, beats: [{ id: 'b1', outStart }] })
    // A tenth of a second of it would come first: that much is trimmed and the rest still ends in time.
    const [cutShort] = at(0.1)
    expect([cutShort.startSec, cutShort.trimSec, cutShort.playSec]).toEqual([0, expect.closeTo(10.1, 9), expect.closeTo(0.5, 9)])
    // Without it the file plays to its end, as before.
    const whole = placeSfx([{ id: 'b1', sfx: [SfxSchema.parse({ path: '/s/marker.wav' })] }], timing)
    expect(whole[0]).not.toHaveProperty('playSec')
  })

  it('sits 20 dB down, under the voice, however loud its file is; a hit or a boom is as loud as a made hit', () => {
    for (const [kind, peak] of [['whoosh', -20], ['pop', -20], ['riser', -20], ['paper', -20], ['hit', -5], ['boom', -5]] as const)
      for (const peakDb of [-12, -0.5]) {
        const s = placedSound(own(kind, 'x', { peakDb }))
        expect(peakDb + sfxGainDb(s), kind).toBeCloseTo(peak, 9)
      }
  })

  it('takes a recording over a sound made on a computer, which it keeps for where there is nothing else', () => {
    const all = [
      { ...own('pop', 'Synthetic Pop 1'), fit: 1, theirs: false },
      { ...own('pop', 'Digital Pop'), fit: 0.95, theirs: false },
      { ...own('pop', 'Mouth Pop'), fit: 0.7, theirs: false },
      { ...own('click', 'UI Click Synth'), fit: 0.9, theirs: false }
    ]
    expect(bestSounds(all).map((s) => s.name)).toEqual(['Mouth Pop', 'Synthetic Pop 1', 'Digital Pop', 'UI Click Synth'])
  })

  it('makes a planned sound one of theirs, the next one each time, and keeps what it names', () => {
    const planned = [
      { op: 'sfx', beats: ['b1'], kind: 'whoosh', sound: '', word: '', gainDb: 0 },
      { op: 'sfx', beats: ['b2'], kind: 'whoosh', sound: '', word: '', gainDb: -3 },
      { op: 'sfx', beats: ['b3'], kind: 'whoosh', sound: '', word: '', gainDb: 0 },
      { op: 'sfx', beats: ['b4'], kind: 'click', sound: 's4', word: 'w9', gainDb: 0 },
      { op: 'sfx', beats: ['b5'], kind: 'ding', sound: '', word: '', gainDb: 0 },
      { op: 'sfx', beats: ['b6'], kind: 'none', sound: '', word: '', gainDb: 0 },
      { op: 'music', path: '' }
    ]
    const out = withOwnSounds(planned, LIBRARY) as { own?: { name?: string; word?: string; as?: string; gainDb?: number } }[]
    expect(out.map((o) => o.own?.name ?? null)).toEqual(['Air 1', 'Air 2', 'Air 1', 'Page turn', null, null, null])
    expect(out[3].own).toMatchObject({ word: 'w9', as: 'whoosh' })
    // Quieter than usual by what was asked.
    expect((out[0].own?.gainDb ?? 0) - (out[1].own?.gainDb ?? 0)).toBeCloseTo(3, 9)
    // Nothing of theirs, nothing changed.
    expect(withOwnSounds(planned, [])).toBe(planned)
  })

  it('makes /all’s whooshes and a stop’s riser theirs, a different one each time, and leaves the rest', () => {
    const library = [...LIBRARY, own('riser', 'Swell', { sec: 3 })]
    const out = ownSoundOps(
      [
        { op: 'sfx', beats: ['b2'], add: { kind: 'whoosh' } },
        { op: 'sfx', beats: ['b4'], add: { kind: 'whoosh', gainDb: -3 } },
        { op: 'sfx', beats: ['b5'], add: { kind: 'riser', word: 'w40' } },
        { op: 'sfx', beats: ['b6'], add: { kind: 'ding' } },
        { op: 'sfx', beats: ['b7'], add: { path: '/mine/boom.wav', name: 'Boom' } },
        { op: 'music-stop', from: 'w30', to: 'w39' }
      ],
      library
    )
    const adds = out.map((o) => (o.op === 'sfx' ? o.add : null))
    expect(adds.map((a) => a?.name ?? null)).toEqual(['Air 1', 'Air 2', 'Swell', null, 'Boom', null])
    expect(adds[2]).toMatchObject({ path: '/sounds/riser/Swell.wav', word: 'w40', as: 'riser' })
    expect(adds[3]).toEqual({ kind: 'ding' })
    expect(ownSoundOps(out, [])).toBe(out)
  })

  it('gives one graphic’s run a different take of one sound each time, round again when they run out', () => {
    const takes = [1, 2, 3].map((n) => own('pop', `Mouth Pop ${n}`, { sec: 0.1 }))
    const pop = (motion: string): Op => ({ op: 'sfx', beats: ['b1'], add: { kind: 'pop', word: 'w1', motion, gainDb: -3 } })
    const out = ownSoundOps([pop('m1'), pop('m1'), pop('m1'), pop('m1')], [...takes, own('pop', 'Cork Pop', { sec: 0.1 })])
    const adds = out.map((o) => (o.op === 'sfx' ? o.add : null))
    expect(adds.map((a) => a?.name)).toEqual(['Mouth Pop 1', 'Mouth Pop 2', 'Mouth Pop 3', 'Mouth Pop 1'])
    // 20 dB down like any other: a run's own turning down is for the made ones, which sit loud.
    expect(adds.map((a) => Math.round(-3 + sfxGainDb(a!)))).toEqual([-20, -20, -20, -20])
  })

  it('leaves out a sound nobody asked for rather than make one, where they have none of their own', () => {
    const ops: Op[] = [
      { op: 'sfx', beats: ['b1'], add: null },
      { op: 'sfx', beats: ['b2'], add: { kind: 'whoosh' } },
      { op: 'sfx', beats: ['b3'], add: { kind: 'ding' } },
      { op: 'sfx', beats: ['b4'], add: { path: '/mine/boom.wav', name: 'Boom' } }
    ]
    expect(ownSoundOps(ops, [], true)).toEqual([ops[0], ops[3]])
    expect(ownSoundOps(ops, LIBRARY, true).map((o) => (o.op === 'sfx' ? (o.add?.name ?? null) : null))).toEqual([null, 'Air 1', 'Boom'])
  })

  it('gives one graphic’s run the same one of theirs where they have no more takes, and the next run the next', () => {
    const library = [...LIBRARY, own('pop', 'Bubble', { sec: 0.1 })]
    const pop = (beat: string, motion: string, offsetSec: number): Op => ({
      op: 'sfx',
      beats: [beat],
      add: { kind: 'pop', word: 'w1', offsetSec, motion, gainDb: -3 }
    })
    const out = ownSoundOps([pop('b1', 'm1', 0.1), pop('b2', 'm1', 0.2), pop('b3', 'm2', 0), pop('b4', 'm1', 0)], library)
    const adds = out.map((o) => (o.op === 'sfx' ? o.add : null))
    expect(adds.map((a) => a?.name)).toEqual(['Hollow Pop', 'Hollow Pop', 'Bubble', 'Hollow Pop'])
    expect(adds[1]).toMatchObject({ word: 'w1', offsetSec: 0.2, motion: 'm1', as: 'pop' })
  })

  it('leaves a kind made when theirs run too long to stand in for it', () => {
    expect(ownFor([own('pop', 'Long pop', { sec: 2 })], 'pop', 0)).toBeNull()
    expect(soundById(LIBRARY, 's9')).toBeNull()
    expect(soundById(LIBRARY, 'whoosh')).toBeNull()
  })

  it('reads to the planner as a line a kind, names and lengths only', () => {
    expect(soundsLines(LIBRARY)).toEqual([
      'whoosh: s1 "Air 1" 0.6 s; s2 "Air 2" 0.6 s',
      'pop: s3 "Hollow Pop" 0.1 s',
      'paper: s4 "Page turn" 0.6 s'
    ])
    expect(soundsLines(LIBRARY).join()).not.toContain('/sounds/')
  })
})
