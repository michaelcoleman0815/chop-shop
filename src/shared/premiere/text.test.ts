import { describe, expect, it } from 'vitest'
import { captionTrack, premiereText, rateTick, textEms, type TextLook } from './text'
import { childOf, childrenOf, numberOf, parseXml, textOf } from './xml'

const read = (b: Uint8Array): { length: number; face: string; words: string } => {
  const view = new DataView(b.buffer, b.byteOffset)
  const text = (at: number): string => new TextDecoder().decode(b.subarray(at + 4, at + 4 + view.getUint32(at, true)))
  // The face and the words sit where Premiere typed them.
  return { length: view.getUint32(0, true), face: text(0xe4), words: text(0x174) }
}

describe('captions as Premiere text', () => {
  it('puts the words and the face into the binary Premiere typed, and says how long it is', () => {
    for (const words of ['if', 'christmas', 'don’t', 'a much longer page of words than the one that was typed', 'été']) {
      const b = premiereText(words, 'Helvetica-Bold')
      expect(b.length % 4).toBe(0)
      expect(read(b)).toEqual({ length: b.length - 12, face: 'Helvetica-Bold', words })
    }
    // The words it was typed with, in the face it was typed in, are the bytes it was typed as.
    const typed = premiereText('Your Title Here', 'MyriadPro-Regular')
    expect(typed.length).toBe(392)
    expect(read(typed)).toEqual({ length: 380, face: 'MyriadPro-Regular', words: 'Your Title Here' })
    expect(() => premiereText('if', 'SomeFace-WithALongName')).toThrow(/too long/)
  })

  it('writes a page a clip on a named track, each with its words, its place and an id that says its length', () => {
    const look: TextLook = { rate: { timebase: 60, ntsc: true }, width: 1080, height: 1920, face: 'Helvetica-Bold', px: 80, baseline: 0.7 }
    const pages = [
      { text: 'if', start: 6, end: 21 },
      { text: 'Q&A', start: 21, end: 30 },
      { text: 'a page far too long for one line at this size', start: 30, end: 31 }
    ]
    let n = 0
    const doc = parseXml(captionTrack(pages, look, () => `00000000-0000-4000-8000-${String(n++).padStart(12, '0')}`))
    const track = childOf(doc, 'track')!
    expect(track.attrs['MZ.TrackName']).toBe('Cutalong captions')
    const clips = childrenOf(track, 'clipitem')
    expect(clips.map((c) => [textOf(c, 'name'), numberOf(c, 'start', -1), numberOf(c, 'end', -1)])).toEqual([
      ['if', 6, 21],
      ['Q&A', 21, 30],
      ['a page far too long for one line at this size', 30, 31]
    ])
    expect(new Set(clips.map((c) => c.attrs.id)).size).toBe(3)
    // The one file is written out once, and named after that.
    expect(clips.map((c) => childOf(c, 'file')!.children.length > 0)).toEqual([true, false, false])
    for (const [i, c] of clips.entries()) {
      expect(numberOf(c, 'out', 0) - numberOf(c, 'in', 0)).toBe(pages[i].end - pages[i].start)
      expect(numberOf(c, 'pproTicksIn', 0)).toBe(numberOf(c, 'in', 0) * rateTick(look.rate))
      const params = childrenOf(childOf(childOf(c, 'filter'), 'effect'), 'parameter')
      expect(params.length).toBe(22)
      const bytes = Uint8Array.from(atob(textOf(params[0], 'value')!), (x) => x.charCodeAt(0))
      expect(read(bytes).words).toBe(pages[i].text)
      expect(parseInt(textOf(params[0], 'hash')!.slice(-8), 16)).toBe(bytes.length + 12)
      expect(textOf(params[2], 'value')).toBe('-91445760000000000,0.5:0.700000,0,0,0,0,0,0,5,4,0,0,0,0')
    }
    const scales = clips.map((c) => Number(textOf(childrenOf(childOf(childOf(c, 'filter'), 'effect'), 'parameter')[3], 'value')!.split(',')[1]))
    expect(scales.slice(0, 2)).toEqual([80, 80])
    expect(scales[2] * textEms(pages[2].text)).toBeLessThanOrEqual(1080 * 0.88 + 1)
  })

  it('measures words as Premiere drew them: christmas at 80 px ran 377 px', () => {
    expect(textEms('christmas') * 80).toBeGreaterThan(370)
    expect(textEms('christmas') * 80).toBeLessThan(385)
  })
})
