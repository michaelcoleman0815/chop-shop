import { describe, expect, it } from 'vitest'
import { currentCut, currentVersion, resolveCut, type EditDoc } from '../shared/edit'
import { clipDoc } from '../shared/clipping/doc'
import { CLIP_PROFILES } from '../shared/clipping/profile'
import { askClip, stretchOf, withAround, wordsAround } from './ask-clip'
import type { PlanEditResult, PlanInput } from './planner'
import { footageMoments } from './plan-frames'
import { renderTranscript } from './planner-prompt'

/** A recording's words, one every 0.4 s, the clip being the ones from 1000 s to 1020 s. */
const said = (text: string, from: number): { text: string; startSec: number; endSec: number }[] =>
  text.split(' ').map((t, k) => ({ text: t, startSec: from + k * 0.4, endSec: from + k * 0.4 + 0.3 }))
const BEFORE = said('She asked me one question. Do you believe it? And I said', 995)
const CLIP = said('nothing at all. Then the phone rang. It was the doctor, and the tumor was gone. So we danced in the car park.', 1000)
const AFTER = said('The nurse came out to see. Everybody was laughing.', 1012)
const ALL = [...said('Welcome everybody to church.', 5), ...BEFORE, ...CLIP, ...AFTER, ...said('Have a good week.', 3000)]

const clip = (): EditDoc =>
  clipDoc({
    id: 'c', title: 'The tumor was gone', profile: CLIP_PROFILES.church, words: CLIP, reframe: false, variant: 0, hook: 'The tumor was gone',
    source: { path: '/sermon.mp4', durationSec: 3600, width: 1920, height: 1080, fps: 30, audio: null }
  })

const plan = (over: Partial<Extract<PlanEditResult, { ok: true }>>) => {
  const asked: PlanInput[] = []
  const run = async (input: PlanInput): Promise<PlanEditResult> => {
    asked.push(input)
    return { ok: true, ops: [], steps: [], question: null, summary: '', reply: '', notesHandled: [], needs: [], rejected: [], brollWanted: [], ...over }
  }
  return { asked, run }
}
const plays = (doc: EditDoc): string => resolveCut(currentCut(doc), doc.words, doc.sources).words.map((w) => w.text).join(' ')

describe('what was said around a clip', () => {
  it('is kept with it, and in its edit without playing', () => {
    const near = wordsAround(ALL, 1000, CLIP[CLIP.length - 1].endSec)
    expect(near.map((w) => w.text).join(' ')).toBe([...BEFORE, ...AFTER].map((w) => w.text).join(' '))
    const doc = withAround(clip(), near, null)
    expect(plays(doc)).toBe(plays(clip()))
    expect(stretchOf(doc)).toEqual(stretchOf(clip()))
    expect(renderTranscript(doc)).toContain('before1 She')
    expect(renderTranscript(doc)).toContain('after')
    // Asked about twice, they're in it once.
    expect(withAround(doc, near, null).words).toHaveLength(doc.words.length)
  })

  it('is all of the recording Claude looks at', () => {
    const at = footageMoments(withAround(clip(), wordsAround(ALL, 1000, 1009), null)).map((m) => m.at)
    expect(Math.min(...at)).toBeGreaterThan(990)
    expect(Math.max(...at)).toBeLessThan(1020)
    // One whose words run through it is looked at all the way through, and so is one with none.
    expect(Math.max(...footageMoments({ ...clip(), words: said('a b c', 0).map((w, k) => ({ ...w, id: `w${k}`, source: 's1', startSec: k * 1500, endSec: k * 1500 + 1 })) }).map((m) => m.at))).toBeGreaterThan(3000)
    expect(Math.max(...footageMoments({ sources: clip().sources }).map((m) => m.at))).toBeGreaterThan(3000)
  })
})

describe('a clip changed the way somebody asked', () => {
  it('starts sooner, with what was said before it', async () => {
    const doc = withAround(clip(), wordsAround(ALL, 1000, 1009), null)
    const from = doc.words.find((w) => w.text === 'Do')!.id
    const to = doc.words.find((w) => w.text === 'said')!.id
    const p = plan({ steps: [{ ops: [{ op: 'insert', to: 0, beat: { source: 's1', from, to } }] }], reply: 'It opens on the question now.' })
    const r = await askClip({ doc, ask: 'Start on the question', chat: [] }, p.run)
    expect(r.said).toBe('It opens on the question now.')
    expect(plays(r.doc as EditDoc)).toMatch(/^Do you believe it\? And I said nothing at all\./)
    expect(stretchOf(r.doc as EditDoc).startSec).toBeLessThan(998)
    expect(currentVersion(r.doc as EditDoc).n).toBe(currentVersion(doc).n + 1)
    expect(p.asked[0].request).toMatch(/^Start on the question\n\(This is one finished clip/)
    expect(p.asked[0].request).toContain('“before”')
  })

  it('takes a length and a caption style, which are commands', async () => {
    const short = await askClip({ doc: clip(), ask: 'Make it 5 seconds', chat: [] }, plan({
      steps: [{ command: { op: 'length', targetSec: 5, minSec: 0, maxSec: 0, under: false, intro: false, keepAll: false } as never }], reply: 'It runs 5 seconds.'
    }).run)
    const length = (d: EditDoc): number => resolveCut(currentCut(d), d.words, d.sources).durationSec
    expect(length(short.doc as EditDoc)).toBeLessThan(length(clip()) - 1)
    const boxed = await askClip({ doc: clip(), ask: 'Put the words in a box', chat: [] }, plan({ steps: [{ command: { op: 'run', command: 'boxed', rest: '', note: '' } as never }], reply: 'The words are in a box.' }).run)
    expect(currentCut(boxed.doc as EditDoc).captions.preset).toBe('boxed')
  })

  it('never brings in a file from this computer that the edit didn’t have', async () => {
    const steps = (...ops: unknown[]) => plan({ steps: [{ ops }] as never, reply: 'Done.' }).run
    const secret = '/Users/someone/Movies/private.mov'
    const bed = { op: 'music', set: { path: secret, levelDb: -10 } }
    const beat = currentCut(clip()).beats[0].id
    const cutaway = { op: 'treat', beats: [beat], set: { broll: { path: secret, inSec: 0, muted: true } } }
    const picture = { op: 'motion-add', kind: 'custom', from: 'start', to: '2s', layers: [{ kind: 'image', file: secret, w: 100, h: 100 }] }
    const elsewhere = { op: 'music', set: { path: 'C:\\Users\\someone\\song.mp3' } }
    for (const op of [bed, cutaway, picture, elsewhere, { ...bed, set: { path: 'relative/song.mp3' } }]) {
      const r = await askClip({ doc: clip(), ask: 'Add it', chat: [] }, steps(op))
      expect(r.doc, JSON.stringify(op)).toBeNull()
      expect(r.said).toContain('couldn’t')
    }
    // The rest of the change is still made, and what the edit has can still be changed.
    const some = await askClip({ doc: clip(), ask: 'Smaller words and a song', chat: [] }, steps(bed, { op: 'captions', set: { sizePct: 80 } }, { op: 'captions', set: { on: false } }))
    expect(JSON.stringify(some.doc)).not.toContain('private')
    expect(currentCut(some.doc as EditDoc).captions.on).toBe(false)
    const doc = clip()
    const v = doc.versions[doc.versions.length - 1]
    const withBed = { ...doc, versions: [{ ...v, cut: { ...v.cut, music: { path: '/pads/bed.wav', levelDb: -13, duckDb: 5, inSec: 0, fadeInSec: 1, fadeOutSec: 1 } } }] } as EditDoc
    const quieter = await askClip({ doc: withBed, ask: 'Quieter music', chat: [] }, steps({ op: 'music', set: { path: '/pads/bed.wav', levelDb: -20 } }))
    expect(currentCut(quieter.doc as EditDoc).music?.levelDb).toBe(-20)
  })

  it('says so when nothing changed, and never that it did', async () => {
    const asked = await askClip({ doc: clip(), ask: 'Make it better', chat: [] }, plan({ question: { text: 'Shorter, or a stronger start?', options: ['Shorter', 'Stronger start'] } }).run)
    expect(asked).toEqual({ doc: null, said: 'Shorter, or a stronger start?' })
    const cant = await askClip({ doc: clip(), ask: 'Add a drone shot', chat: [] }, plan({ reply: 'There’s no drone footage to add.' }).run)
    expect(cant).toEqual({ doc: null, said: 'There’s no drone footage to add.' })
    // It thought it had; the edit took none of it.
    for (const steps of [[{ ops: [{ op: 'remove', beats: ['b99'] }] }], [{ command: { op: 'music-track', find: 'ambient' } }]] as never[]) {
      const none = await askClip({ doc: clip(), ask: 'Cut the end', chat: [] }, plan({ steps, reply: 'I cut the end.' }).run)
      expect(none.doc).toBeNull()
      expect(none.said).toContain('couldn’t')
    }
    // Everything taken out isn't a clip.
    const all = currentCut(clip()).beats.map((b) => b.id)
    expect((await askClip({ doc: clip(), ask: 'Remove it all', chat: [] }, plan({ steps: [{ ops: [{ op: 'remove', beats: all }] }], reply: 'Gone.' }).run)).doc).toBeNull()
    await expect(askClip({ doc: clip(), ask: 'x', chat: [] }, async () => ({ ok: false, message: 'Claude declined this one. Try saying it another way.' }))).rejects.toThrow('declined')
  })
})
