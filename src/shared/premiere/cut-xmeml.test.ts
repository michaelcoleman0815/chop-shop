import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { cutXmeml, mergeKeeps, type Keep } from './cut-xmeml'
import { parseXmeml, type XmemlSequence } from './xmeml'
import { childOf, childrenOf, descendantsOf, numberOf, parseXml, pathOf, textOf } from './xml'

const TEXT = readFileSync(join(__dirname, '../../main/premiere-fixtures/sequence.xml'), 'utf8')
const SEQ = parseXmeml(TEXT) as XmemlSequence
const FPS = 30000 / 1001

/** A straight keep: from the sequence's frame `from`, `length` frames, placed at `at`. */
const keep = (at: number, from: number, length: number): Keep => ({
  picture: { start: at, end: at + length },
  sound: { start: at, end: at + length },
  shift: from - at
})

/** Which file frame each track shows or plays on a frame of a sequence, by the file's name. */
function shows(seq: XmemlSequence, frame: number): string[] {
  const at = (tracks: XmemlSequence['video']): string[] =>
    tracks.map((t) => {
      const c = t.clips.find((x) => frame >= x.shownStart && frame < x.shownEnd)
      return c ? `${c.name}:${c.in + (frame - c.start)}${c.enabled ? '' : ' off'}` : '-'
    })
  return [...at(seq.video), ...at(seq.audio)]
}

const cut = (keeps: Keep[], more: Partial<Parameters<typeof cutXmeml>[2]> = {}): { text: string; seq: XmemlSequence } => {
  const text = cutXmeml(TEXT, SEQ, { keeps, name: 'Tech gifts v1', uuid: 'new-uuid', ...more })
  return { text, seq: parseXmeml(text) as XmemlSequence }
}

describe('a cut of a Premiere sequence made of the sequence itself', () => {
  it('shows and plays on every frame what the sequence had where the cut took it from, on every track', () => {
    // Out of order, across a transition, through a title and a clip switched off.
    const keeps = [keep(0, 340, 60), keep(60, 10, 80), keep(140, 205, 110)]
    const { seq } = cut(keeps)
    expect(seq.durationFrames).toBe(250)
    let seen = 0
    for (const k of keeps)
      for (let f = k.picture.start; f < k.picture.end; f++) {
        expect(shows(seq, f), `frame ${f}`).toEqual(shows(SEQ, f + k.shift))
        seen++
      }
    expect(seen).toBe(250)
  })

  it('leaves the whole sequence as it was when all of it is kept', () => {
    const { seq } = cut([keep(0, 0, 450)])
    for (let f = 0; f < 450; f++) expect(shows(seq, f)).toEqual(shows(SEQ, f))
    const items = (s: XmemlSequence): number => [...s.video, ...s.audio].reduce((n, t) => n + t.clips.length, 0)
    expect(items(seq)).toBe(items(SEQ))
    // Its one transition too, with the clips either side still meeting in it.
    expect(descendantsOf(seq.at.sequence, 'transitionitem').length).toBe(descendantsOf(SEQ.at.sequence, 'transitionitem').length)
  })

  it('keeps a transition only when all of it is kept, and cuts in its middle when not', () => {
    // 195 to 225 on the first track.
    const whole = cut([keep(0, 180, 60)])
    const t = childOf(pathOf(whole.seq.at.video, 'track'), 'transitionitem')
    expect([numberOf(t, 'start', -1), numberOf(t, 'end', -1)]).toEqual([15, 45])
    const part = cut([keep(0, 200, 60)])
    expect(descendantsOf(part.seq.at.video!, 'transitionitem')).toEqual([])
    const [a, b] = part.seq.video[0].clips
    expect([a.start, a.end, b.start, b.end]).toEqual([0, 10, 10, 60])
  })

  it('writes each file in full once, gives every piece an id of its own, and links only pieces that are there', () => {
    const { text, seq } = cut([keep(0, 340, 60), keep(60, 10, 80), keep(140, 100, 50)])
    const doc = parseXml(text)
    const files = descendantsOf(doc, 'file')
    const defined = files.filter((f) => f.children.length > 0).map((f) => f.attrs.id)
    expect(new Set(defined).size).toBe(defined.length)
    // Defined before it is named, as Premiere reads from the top.
    const seen = new Set<string>()
    for (const f of files) {
      if (f.children.length > 0) seen.add(f.attrs.id)
      else expect(seen.has(f.attrs.id), f.attrs.id).toBe(true)
    }
    const clips = descendantsOf(doc, 'clipitem')
    const ids = clips.map((c) => c.attrs.id)
    expect(new Set(ids).size).toBe(ids.length)
    const tracks = { video: childrenOf(seq.at.video, 'track'), audio: childrenOf(seq.at.audio, 'track') }
    let links = 0
    for (const c of clips)
      for (const l of childrenOf(c, 'link')) {
        links++
        const track = tracks[textOf(l, 'mediatype') as 'video' | 'audio'][numberOf(l, 'trackindex', 0) - 1]
        const there = childrenOf(track, 'clipitem')[numberOf(l, 'clipindex', 0) - 1]
        expect(there?.attrs.id).toBe(textOf(l, 'linkclipref'))
        // Linked to the piece that plays with it.
        expect(numberOf(there, 'start', -2)).toBe(numberOf(c, 'start', -3))
      }
    expect(links).toBeGreaterThan(3)
  })

  it('keeps a linked picture and sound in step to the tick, through a J cut too', () => {
    const ticks = (c: ReturnType<typeof parseXml>): number => numberOf(c, 'pproTicksIn', NaN)
    // The second piece's sound comes in 8 frames before its picture.
    const j: Keep[] = [
      { picture: { start: 0, end: 60 }, sound: { start: 0, end: 52 }, shift: 10 },
      { picture: { start: 60, end: 100 }, sound: { start: 52, end: 100 }, shift: 60 }
    ]
    const { seq, text } = cut(j)
    const byId = new Map(descendantsOf(parseXml(text), 'clipitem').map((c) => [c.attrs.id, c]))
    const v = byId.get('clipitem-1-cut-2')!
    const a = byId.get('clipitem-6-cut-2')!
    expect([numberOf(v, 'start', 0), numberOf(a, 'start', 0)]).toEqual([60, 52])
    expect(numberOf(v, 'in', 0) - 60).toBe(numberOf(a, 'in', 0) - 52)
    expect(ticks(v)).toBe(254270270270 + 120 * ((254016000000 * 1001) / 30000))
    expect(shows(seq, 70)[0]).toBe(shows(SEQ, 130)[0])
  })

  it('has its own name, uuid and length, and leaves everything else as Premiere wrote it', () => {
    const { seq, text } = cut([keep(0, 10, 30)])
    expect([seq.name, seq.uuid, seq.durationFrames]).toEqual(['Tech gifts v1', 'new-uuid', 30])
    const head = (t: string): string => t.slice(0, t.indexOf('<uuid>')).replace(/MZ\.(EditLine|WorkInPoint|WorkOutPoint)="\d+"/g, '')
    expect(head(text)).toBe(head(TEXT))
    const audio = (t: string): string => /<audio>\s*<numOutputChannels>[\s\S]*?<\/outputs>/.exec(t)?.[0] ?? ''
    expect(audio(text)).toBe(audio(TEXT))
    expect(audio(text).length).toBeGreaterThan(50)
  })

  it('fills a new frame with the picture, the speaker in the middle of it, and never a bar at its sides', () => {
    const keeps = [keep(0, 10, 50), { ...keep(50, 340, 20), look: 0.6 }, { ...keep(70, 100, 20), look: 1 }]
    const { seq } = cut(keeps, { frame: { width: 1080, height: 1920 } })
    expect([seq.width, seq.height]).toEqual([1080, 1920])
    const k = 1920 / SEQ.height
    const [a, b, c] = seq.video[0].clips.map((x) => x.motion!)
    expect(a).toEqual({ scale: expect.closeTo(100 * k, 3), centerX: 0, centerY: 0 })
    // Punched in already, so punched in as far again.
    expect(b.scale).toBeCloseTo(120 * k, 3)
    // The speaker, a tenth of the old width right of the middle, is brought back to it.
    expect(b.centerX * 1080).toBeCloseTo(-0.1 * SEQ.width * k, 1)
    // As far over as the picture goes.
    expect(c.centerX * 1080).toBeCloseTo(-(SEQ.width * k - 1080) / 2, 1)
  })

  it('punches in where the cut does, and leaves the rest as it was placed', () => {
    const { seq, text } = cut([keep(0, 10, 50), { ...keep(50, 60, 40), zoom: 1.1 }])
    const [a, b] = seq.video[0].clips
    expect(a.motion).toBeNull()
    expect(b.motion).toEqual({ scale: expect.closeTo(110, 3), centerX: 0, centerY: 0 })
    // That piece of the first track, and of the second track's clip that is switched off there.
    expect((text.match(/<effectid>basic<\/effectid>/g) ?? []).length).toBe(2)
  })

  it('plays music straight on through the cut, from where it is first heard to where it is last', () => {
    // The second clip of the first sound track, 210 to 330, is taken to be music.
    const beds = new Set(['clipitem-7'])
    const { seq } = cut([keep(0, 180, 60), keep(60, 260, 20), keep(80, 300, 60)], { beds })
    const music = seq.audio[0].clips.filter((c) => c.name === 'B001.mov')
    // Heard from 210, at 30 in the cut, and last at 329, at 109.
    expect(music.map((c) => [c.start, c.end, c.in, c.out])).toEqual([[30, 110, 100, 180]])
    // The same track's other clips are still cut with the picture, and its pair too, as that was not said to be music.
    expect(seq.audio[0].clips.filter((c) => c.name === 'A001.mov').map((c) => [c.start, c.end])).toEqual([[0, 30], [110, 140]])
    expect(seq.audio[1].clips.filter((c) => c.name === 'B001.mov').length).toBe(3)
  })

  it('joins keeps that carry straight on', () => {
    expect(mergeKeeps([keep(0, 10, 20), keep(20, 30, 5), keep(25, 90, 0), keep(25, 60, 5)])).toEqual([keep(0, 10, 25), keep(25, 60, 5)])
  })

  it('reads at the sequence’s own rate', () => {
    expect(SEQ.fps).toBeCloseTo(FPS, 6)
  })
})
