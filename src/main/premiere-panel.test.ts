import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, promises, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createDoc, currentCut, currentVersion, resolveCut, wordsFromTranscript, type EditDoc } from '../shared/edit'
import { BrandSchema, type Brand } from '../shared/brand'
import type { Brands } from '../shared/brands'
import { BUILT_IN_PRESETS, CAPTION_STYLE_PRESETS } from '../shared/presets'
import { coverWholeTimeline } from '../shared/premiere/round-trip'
import { PANEL_PROTOCOL, type PanelAnswer, type PanelCall, type PanelDone, type PanelEvent, type PanelSequence, type PanelView } from '../shared/premiere/panel'
import { sequenceSignature } from '../shared/premiere/digest'
import { runsFor } from '../shared/premiere/panel-cut'
import { parseXmeml } from '../shared/premiere/xmeml'
import { money, type PlanQuote } from '../shared/setup'
import type { Project, ProjectSummary } from '../shared/types'
import type { CliWindow, VerbDeps } from './cli-verbs'
import { cliJobs } from './cli-jobs'
import { dryRun } from './planner'
import { freeName, premierePanel, type PanelDeps } from './premiere-panel'
import { sliceForPremiere } from './premiere-slice'

/**
 * The panel's conversation as it goes in Premiere: a stand-in Premiere writes
 * its sequences out and takes new ones in, and the person asks, looks over
 * the script and opens the cut.
 */

const FIXTURE = join(__dirname, 'premiere-fixtures', 'sequence.xml')
const XML = readFileSync(FIXTURE, 'utf8')
const FPS = parseXmeml(XML)!.fps
const DURATION = 450 / FPS

const SAID: [string, number, number][] = [
  ['So here is the um', 1.0, 2.2],
  ['So here is the plan.', 2.9, 4.1],
  ['We start with the kitchen.', 4.5, 6.1],
  ['Then the chair goes in.', 9.2, 10.8],
  ['And that is the whole thing.', 11.2, 13.4]
]
const words = SAID.flatMap(([phrase, a, b]) => {
  const said = phrase.split(' ')
  const each = (b - a) / said.length
  return said.map((text, i) => ({ text, startSec: a + i * each, endSec: a + (i + 1) * each - 0.04 }))
})

const brand: Brand = BrandSchema.parse({
  v: 1,
  name: 'Mike Tech',
  colors: { text: '#ffffff', accent: '#ffcc00' },
  logo: null,
  captions: {},
  voice: '',
  videos: [],
  style: {},
  autoApply: false,
  updatedAt: '2026-12-01T00:00:00Z'
})

let root = ''
beforeAll(() => void (root = mkdtempSync(join(tmpdir(), 'panel-'))))
afterAll(async () => {
  // What was asked is written a moment after it is answered.
  await new Promise((r) => setTimeout(r, 100))
  rmSync(root, { recursive: true, force: true })
})

/** The app with its chats in memory, Premiere with its sequences, and the panel between them. */
function world(opts: { ready?: boolean; quote?: PlanQuote | null; edit?: PanelDeps['plan']['edit']; missing?: string[]; silent?: boolean } = {}) {
  const dir = mkdtempSync(join(root, 'w-'))
  const files = new Map<string, Project>()
  const none = async (): Promise<never> => {
    throw new Error('not asked for in this test')
  }
  const summary = (name: string): ProjectSummary =>
    ({ id: `id-${name}`, name, mode: 'cut', path: `/chats/${name}.cutalong`, createdAt: '', openedAt: '', primaryMedia: null, mediaBytes: null }) as ProjectSummary
  const window: CliWindow = {
    open: async () => null,
    take: async () => ({ open: false }),
    put: async () => null,
    release: async () => undefined,
    show: async () => null,
    changed: () => undefined
  }
  const brands = { v: 1, default: brand.id, brands: [brand] } as unknown as Brands
  const verbs: VerbDeps = {
    version: '0.8.0',
    updateWaiting: () => false,
    recent: async () => [...files.values()] as unknown as ProjectSummary[],
    peek: async (path) => structuredClone(files.get(path)!),
    change: async (path, fn) => {
      const next = fn(structuredClone(files.get(path)!))
      if (next) files.set(path, next)
      return next
    },
    window,
    brandOf: async () => brand,
    learned: async () => ({ preferences: [], never: [], habits: [] }),
    sounds: async () => [],
    hideJumps: () => false,
    cutouts: async () => ({ person: false, objects: false }),
    realIcons: async (ops) => ops,
    dryRun,
    stills: none,
    exportEdit: none,
    footage: {
      brands: async () => brands,
      sort: none,
      prepare: none,
      extend: none,
      bringIn: none,
      listen: none,
      lineUp: none,
      create: async (name) => {
        const s = { ...summary(name), media: [], clips: [], chat: [], edit: null } as unknown as Project
        files.set(s.path, s)
        return structuredClone(s)
      },
      save: async (p) => void files.set(p.path, p),
      pause: async () => undefined
    },
    commands: {
      brands: async () => brands,
      presets: async () => [...BUILT_IN_PRESETS, ...CAPTION_STYLE_PRESETS],
      readTrack: none,
      findTracks: async () => [],
      findSubjects: async () => ({ ok: false, finder: false, message: 'No face finder here.' })
    }
  }
  const asked: { doc: EditDoc; request: string; agreed?: unknown }[] = []
  let reads = 0
  const deps: PanelDeps = {
    verbs,
    jobs: cliJobs(),
    dir,
    read: async (xmlPath, progress) => {
      reads++
      progress('Rendering a copy of your sequence to play here', 40)
      progress('Transcribing', 50)
      const kept = join(dir, `kept-${reads}.xml`)
      writeFileSync(kept, readFileSync(xmlPath))
      const source = { id: 's1', path: '/copy.mp4', durationSec: DURATION, width: 1920, height: 1080, fps: FPS }
      const doc = createDoc({ id: `p${reads}`, title: 'Interview', source, words: opts.silent ? [] : wordsFromTranscript(words, 's1') })
      const whole = coverWholeTimeline(doc)
      return {
        ok: true,
        doc: { ...whole, premiere: { xmlPath: kept, originalPath: xmlPath, name: 'Interview', fps: FPS, width: 1920, height: 1080, durationSec: DURATION, clips: 6, files: 3 } },
        read: { missing: opts.missing ?? [] } as never
      }
    },
    slice: (doc, xmeml, name) =>
      sliceForPremiere(doc, xmeml, {
        name,
        ffmpeg: 'ffmpeg',
        sfxDir: dir,
        face: 'Helvetica-Bold',
        readMedia: async () => ({ durationSec: DURATION, video: { width: 1920, height: 1080, fps: FPS, still: false }, channels: 2 })
      }),
    plan: {
      ready: async () => opts.ready ?? false,
      quote: async () => opts.quote ?? null,
      edit: async (req, progress) => {
        asked.push(req)
        if (!opts.edit) throw new Error('not asked for in this test')
        return opts.edit(req, progress)
      }
    }
  }

  // Premiere: sequences by guid, each export with ids of its own, as Premiere writes them.
  const sequences = new Map<string, { name: string; xml: string }>([['seq-0', { name: 'Interview', xml: XML }]])
  const sought: { guid: string; seconds: number }[] = []
  let exports = 0
  const written = (xml: string): string => {
    exports++
    return xml.replace(/ id="([^"]*)"/g, (_m, id: string) => ` id="${id}-x${exports}"`)
  }
  let panel = premierePanel(deps)
  let session = 'run-1'
  let batch = 0
  let rev = -1
  let view: PanelView | null = null
  let sequence: PanelSequence | null = { guid: 'seq-0', name: 'Interview', seconds: DURATION }
  let refuse: string | null = null
  const done = new Set<string>()

  const call = async (events: PanelEvent[], results: PanelDone[]): Promise<PanelAnswer> => {
    const req: PanelCall = { protocol: PANEL_PROTOCOL, session, sequence, batch, events, done: results, rev }
    const a = await panel.call(JSON.parse(JSON.stringify(req)))
    if (a.view) view = a.view
    rev = a.rev
    return a
  }
  /** The panel going round until nothing is left to do, as it does on its own; `stop` after that many rounds. */
  const go = async (events: PanelEvent[] = []): Promise<PanelView> => {
    if (events.length) batch++
    let results: PanelDone[] = []
    let first = events
    for (let i = 0; i < 400; i++) {
      const a = await call(first, results)
      first = []
      results = []
      for (const j of a.jobs) {
        if (done.has(j.id)) continue
        done.add(j.id)
        if (refuse) {
          results.push({ id: j.id, ok: false, message: refuse })
          continue
        }
        if (j.kind === 'export') {
          writeFileSync(j.path, written(sequences.get(j.guid)!.xml))
          results.push({ id: j.id, ok: true, names: [...sequences.values()].map((s) => s.name) })
        } else if (j.kind === 'import') {
          const guid = `seq-${sequences.size}`
          sequences.set(guid, { name: j.name, xml: readFileSync(j.path, 'utf8') })
          writeFileSync(j.back, written(sequences.get(guid)!.xml))
          sequence = { guid, name: j.name, seconds: 0 }
          results.push({ id: j.id, ok: true, guid, names: [...sequences.values()].map((s) => s.name) })
        } else sought.push({ guid: j.guid, seconds: j.seconds })
      }
      if (!view!.work && results.length === 0 && a.jobs.every((j) => j.kind === 'seek')) return view!
      await new Promise((r) => setTimeout(r, 2))
    }
    throw new Error(`still going: ${JSON.stringify(view!.work)}`)
  }
  const doc = (name = 'Interview'): EditDoc => files.get(`/chats/${name}.cutalong`)!.edit as EditDoc
  return {
    dir,
    files,
    sequences,
    sought,
    asked,
    doc,
    go,
    call,
    raw: (over: Partial<PanelCall>) => panel.call({ protocol: PANEL_PROTOCOL, session, sequence, batch, events: [], done: [], rev, ...over }),
    ask: (text: string) => go([{ type: 'ask', text }]),
    reads: () => reads,
    at: (guid: string) => {
      const s = sequences.get(guid)!
      sequence = { guid, name: s.name, seconds: DURATION }
    },
    change: (guid: string) => {
      const s = sequences.get(guid)!
      s.xml = s.xml.replace(/<enabled>TRUE<\/enabled>/, '<enabled>FALSE</enabled>')
    },
    refuse: (why: string | null) => void (refuse = why),
    /** Premiere, or Cutalong, closed and opened again. */
    again: () => {
      panel = premierePanel(deps)
      session = `run-${Math.random()}`
      batch = 0
      rev = -1
      view = null
    }
  }
}

const replies = (v: PanelView): string[] => v.items.filter((i) => i.kind === 'reply').map((i) => i.text)
const lastReply = (v: PanelView): string => replies(v).at(-1) ?? ''
const plays = (doc: EditDoc): string => resolveCut(currentCut(doc), doc.words, doc.sources).words.map((w) => w.text).join(' ')

describe('the panel’s conversation', () => {
  it('starts with nothing asked of the sequence that is open', async () => {
    const w = world()
    const v = await w.go()
    expect(v).toMatchObject({ sequence: { name: 'Interview', length: '0:15' }, items: [], work: null, script: null, foot: null })
  })

  it('cuts to the best takes, shows the script to look over, and opens the cut as a new sequence', async () => {
    const w = world()
    const v = await w.ask('/takes')
    expect(v.items[0]).toEqual({ kind: 'you', text: '/takes' })
    expect(lastReply(v)).toMatch(/^The cut is ready\. It runs 0:\d\d, down from 0:15\./)
    expect(v.script!.lines.map((l) => l.cut)).toEqual([true, false, false, false, false])
    expect(v.foot).toMatchObject({ label: 'Make the cut', event: { type: 'make' } })
    // Nothing is in Premiere until they say so, and the chat is in Cutalong like any other.
    expect(w.sequences.size).toBe(1)
    expect([...w.files.keys()]).toEqual(['/chats/Interview.cutalong'])

    const made = await w.go([{ type: 'make' }])
    expect(lastReply(made)).toMatch(/^The cut is open in Premiere as a new sequence, Interview v1\. It’s \d+ clips from your own files/)
    expect(w.sequences.get('seq-1')!.name).toBe('Interview v1')
    expect(w.sequences.get('seq-0')!.xml).toBe(XML)
    expect(made.foot).toBeNull()
    expect(made.script!.lines).toHaveLength(5)
    // What went between is gone again.
    expect(readdirSync(join(w.dir, 'passing'))).toEqual([])
  })

  it('brings a line back and cuts another, and says how long it runs before it is made', async () => {
    const w = world()
    const v = await w.ask('/takes')
    const [first, , third] = v.script!.lines
    let now = await w.go([{ type: 'flip', id: third.id }])
    expect(now.script!.lines[2].cut).toBe(true)
    now = await w.go([{ type: 'flip', id: first.id }])
    expect(now.script!.lines[0].cut).toBe(false)
    now = await w.go([{ type: 'flip', id: first.id }])
    expect(now.script!.lines[0].cut).toBe(true)
    const made = await w.go([{ type: 'make' }])
    expect(plays(w.doc())).toBe('So here is the plan. Then the chair goes in. And that is the whole thing.')
    expect(made.foot).toBeNull()

    // Changed once it is made: the foot offers the cut again, as another sequence.
    const turned = await w.go([{ type: 'flip', id: third.id }])
    expect(turned.foot).toMatchObject({ label: 'Update the cut' })
    const again = await w.go([{ type: 'make' }])
    expect(lastReply(again)).toContain('Interview v2')
    expect(w.sequences.size).toBe(3)
    expect(plays(w.doc())).toContain('We start with the kitchen.')
  })

  it('puts captions on the cut that is open, as a sequence of its own, with no second listen', async () => {
    const w = world()
    await w.ask('/takes')
    await w.go([{ type: 'make' }])
    const v = await w.ask('/captions')
    expect(w.reads()).toBe(1)
    expect(lastReply(v)).toMatch(/^Captions are on, .* at a time\. They’re Premiere text on a track of their own/)
    expect(lastReply(v)).toContain('Interview v2')
    const made = parseXmeml(w.sequences.get('seq-2')!.xml)!
    expect(made.video.at(-1)!.clips.length).toBeGreaterThan(2)
    // The cut under the captions is the one they were asked for on.
    expect(made.video[0].clips.length).toBe(parseXmeml(w.sequences.get('seq-1')!.xml)!.video[0].clips.length)
  })

  it('stays on the chat while a sequence it opened is read back, however long that takes', async () => {
    const w = world()
    await w.ask('/takes')
    const read = promises.readFile.bind(promises)
    const slow = vi.spyOn(promises, 'readFile').mockImplementation((async (path: string, ...rest: never[]) => {
      if (String(path).includes('passing')) await new Promise((r) => setTimeout(r, 80))
      return read(path, ...rest)
    }) as never)
    const v = await w.go([{ type: 'make' }]).finally(() => slow.mockRestore())
    expect(v.items.length).toBeGreaterThan(0)
    expect(lastReply(v)).toContain('The cut is open in Premiere')
  })

  it('makes no sequence for what Cutalong only draws itself, and says so', async () => {
    const w = world()
    await w.ask('/takes')
    await w.go([{ type: 'make' }])
    const v = await w.ask('/all')
    expect(lastReply(v)).toBe(
      'That only adds what Cutalong draws itself, which can’t go into Premiere: the look and the voice polish. It’s on the edit in Cutalong. Name a song after /music, and I’ll put it under the whole cut.'
    )
    expect(v.next).toContain('/music ')
    expect(w.sequences.size).toBe(2)
  })

  it('puts captions asked for on a cut still being looked over into that cut', async () => {
    const w = world()
    await w.ask('/takes')
    const v = await w.ask('/captions')
    expect(lastReply(v)).toContain('It goes in when you make the cut.')
    expect(v.foot).toMatchObject({ label: 'Make the cut' })
    await w.go([{ type: 'make' }])
    expect(w.sequences.size).toBe(2)
    expect(parseXmeml(w.sequences.get('seq-1')!.xml)!.video.at(-1)!.clips.length).toBeGreaterThan(2)
  })

  it('makes a vertical cut of the whole sequence, and says it keeps the middle where no face was found', async () => {
    const w = world()
    const v = await w.ask('/shorts')
    expect(lastReply(v)).toContain('It’s vertical, 1080 by 1920, and keeps the middle of the picture.')
    await w.go([{ type: 'make' }])
    expect(parseXmeml(w.sequences.get('seq-1')!.xml)).toMatchObject({ width: 1080, height: 1920 })
  })

  it('shows the cut where only pauses went, with the length asked for already met by that', async () => {
    const w = world()
    // Every word fits in 12 s once the long pauses are gone: that is the cut, not “it already runs under 0:12”.
    const v = await w.ask('/length under 12 seconds')
    expect(lastReply(v)).toMatch(/^The cut is ready\. It runs 0:\d\d, down from 0:15\./)
    expect(v.foot).toMatchObject({ label: 'Make the cut' })
    // Then it does run that, and says so.
    expect(lastReply(await w.ask('/length under 14 seconds'))).toMatch(/^It already runs 0:/)
  })

  it('keeps every pause when it only moves the strongest line to the front', async () => {
    const w = world()
    await w.ask('/hook')
    expect(Math.abs(runsFor(w.doc(), w.doc().versions.at(-1)!.n) - DURATION)).toBeLessThan(0.3)
  })

  it('takes an answer only with the sequence open that it asked about', async () => {
    const w = world()
    await w.ask('/takes')
    await w.go([{ type: 'make' }])
    w.change('seq-1')
    const asked = await w.ask('/captions')
    expect(asked.items.at(-1)).toMatchObject({ kind: 'reply', actions: [{ label: 'Read it again' }] })
    w.at('seq-0')
    expect(await w.go()).toMatchObject({ sequence: { name: 'Interview' } })
    expect((await w.go()).items.some((i) => i.kind === 'reply' && i.actions)).toBe(false)
    const reads = w.reads()
    await w.go([{ type: 'again' }])
    expect(w.reads()).toBe(reads)
    w.at('seq-1')
    expect((await w.go()).items.at(-1)).toMatchObject({ actions: [{ label: 'Read it again' }] })
  })

  it('works from whichever sequence is open: the one it was read from is still the whole of it', async () => {
    const w = world()
    await w.ask('/takes')
    await w.go([{ type: 'make' }])
    w.at('seq-0')
    const v = await w.ask('/captions')
    expect(w.reads()).toBe(1)
    expect(plays(w.doc()).startsWith('So here is the um So here')).toBe(true)
    expect(lastReply(v)).toContain('Interview v2')
  })

  it('notices a sequence changed in Premiere, asks before reading it again, and then does what was asked', async () => {
    const w = world()
    await w.ask('/takes')
    await w.go([{ type: 'make' }])
    w.change('seq-1')
    const v = await w.ask('/captions')
    expect(lastReply(v)).toBe('You’ve changed Interview v1 since I last read it. I’ll read it again before I do anything else, so your changes stay.')
    expect(v.items.at(-1)).toMatchObject({ actions: [{ label: 'Read it again', event: { type: 'again' } }] })
    expect(v.script).toBeNull()
    expect(v.foot).toBeNull()
    expect(w.reads()).toBe(1)
    const read = await w.go([{ type: 'again' }])
    expect(w.reads()).toBe(2)
    expect(lastReply(read)).toMatch(/^Captions are on/)
    // Read as a chat of its own: the first one is as it was.
    expect(w.files.size).toBe(2)
    expect(read.items.filter((i) => i.kind === 'you').map((i) => i.text)).toEqual(['/takes', '/captions'])
  })

  it('notices a change made while the script was looked over, before it opens the cut', async () => {
    const w = world()
    await w.ask('/takes')
    w.change('seq-0')
    const v = await w.go([{ type: 'make' }])
    expect(lastReply(v)).toContain('You’ve changed Interview since I last read it.')
    expect(v.items.at(-1)).toMatchObject({ actions: [{ label: 'Read it again' }] })
    expect(w.sequences.size).toBe(1)
    const read = await w.go([{ type: 'again' }])
    expect(read.foot).toMatchObject({ label: 'Make the cut' })
    expect(w.reads()).toBe(2)
  })

  it('moves the playhead to a line clicked: where it is said on the sequence, or on the cut made from it', async () => {
    const w = world()
    const v = await w.ask('/takes')
    const [cut, second] = v.script!.lines
    await w.go([{ type: 'line', id: second.id }])
    expect(w.sought[0]).toMatchObject({ guid: 'seq-0' })
    expect(w.sought[0].seconds).toBeCloseTo(2.9, 2)
    await w.go([{ type: 'make' }])
    await w.go([{ type: 'line', id: second.id }])
    expect(w.sought[1].guid).toBe('seq-1')
    expect(w.sought[1].seconds).toBeLessThan(0.4)
    // A line the cut left out is nowhere on it.
    await w.go([{ type: 'line', id: cut.id }])
    expect(w.sought).toHaveLength(2)
  })

  it('says what asking in words needs when there is no key, and what needs none', async () => {
    const w = world()
    const v = await w.ask('cut the intro and make it punchier')
    expect(lastReply(v)).toContain('no Anthropic key yet')
    expect(v.next).toContain('/takes')
    // Nothing was read for it.
    expect(w.reads()).toBe(0)
  })

  it('says the price first where it is worth asking, then does it for what was agreed', async () => {
    const quote = { ask: true, change: false, quality: 'careful', about: 0.62, most: 1.1, quick: { about: 0.2, most: 0.4 } } as unknown as PlanQuote
    const w = world({
      ready: true,
      quote,
      edit: async (req) => {
        const line = req.doc.words.filter((x) => x.startSec > 4.4 && x.endSec < 6.2).map((x) => x.id)
        return {
          ok: true,
          ops: [],
          steps: [{ ops: [{ op: 'strike', from: line[0], to: line.at(-1) }] }],
          question: null,
          summary: 'Cut the kitchen.',
          reply: 'Cut it.',
          needs: [],
          rejected: [],
          brollWanted: [],
          cost: 0.48
        } as never
      }
    })
    const v = await w.ask('lose the kitchen')
    expect(v.items.at(-1)).toMatchObject({
      actions: [
        { label: 'Edit it · 60 cents', event: { type: 'agree', quality: 'careful', most: 1.1 } },
        { label: 'Quick instead · 20 cents', event: { type: 'agree', quality: 'quick', most: 0.4 } }
      ]
    })
    expect(w.asked).toHaveLength(0)
    const done = await w.go([{ type: 'agree', quality: 'careful', most: 1.1 }])
    expect(w.asked[0]).toMatchObject({ agreed: { quality: 'careful', most: 1.1 } })
    expect(w.asked[0].request).toContain('lose the kitchen')
    expect(plays(w.doc())).not.toContain('kitchen')
    expect(done.foot).toMatchObject({ label: 'Make the cut' })
    expect(done.items.at(-1)).toMatchObject({ aside: `It cost ${money(0.48)}.` })
    expect(done.items.filter((i) => i.kind === 'you')).toHaveLength(1)
  })

  it('keeps an edit asked of picked clips inside them', async () => {
    const w = world({
      ready: true,
      edit: async (req) =>
        ({
          ok: true,
          steps: [{ ops: req.doc.words.filter((x) => /^(So|chair)$/.test(x.text)).map((x) => ({ op: 'strike', from: x.id, to: x.id })) }],
          question: null,
          summary: 'Cut the So.',
          reply: '',
          ops: [],
          needs: [],
          rejected: [],
          brollWanted: []
        }) as never
    })
    const v = await w.go([{ type: 'ask', text: 'cut the so', picked: { clips: 2, from: 0, to: 4.2 } }])
    expect(v.items[0]).toEqual({ kind: 'you', text: 'cut the so', picked: '2 clips, 0:00 to 0:04' })
    expect(w.asked[0].request).toContain('picked in Premiere')
    // The chair is said after what was picked, so it stays.
    expect(plays(w.doc())).toBe('here is the um here is the plan. We start with the kitchen. Then the chair goes in. And that is the whole thing.')
  })

  it('says a command is for the whole sequence when some clips are picked', async () => {
    const w = world()
    const v = await w.go([{ type: 'ask', text: '/takes', picked: { clips: 1, from: 9, to: 15 } }])
    expect(v.items[0]).toEqual({ kind: 'you', text: '/takes' })
    expect(lastReply(v)).toMatch(/^The cut is ready\. .*That’s the whole sequence, not only what you picked: \/takes can’t do part of it\. Your own words can\.$/)
    expect(v.script!.lines[0].cut).toBe(true)
  })

  it('goes on where it was after Cutalong or Premiere is opened again', async () => {
    const w = world()
    const before = await w.ask('/takes')
    await new Promise((r) => setTimeout(r, 30))
    w.again()
    const v = await w.go()
    expect(v).toEqual(before)
    const made = await w.go([{ type: 'make' }])
    expect(lastReply(made)).toContain('Interview v1')
    expect(w.reads()).toBe(1)
  })

  it('lets go of what it was waiting for when Premiere is closed in the middle of it', async () => {
    const w = world()
    const first = await w.call([{ type: 'ask', text: '/takes' }], [])
    void first
    // The panel's first call has batch 0, taken as its first batch.
    w.again()
    const v = await w.go()
    expect(v.work).toBeNull()
  })

  it('says what Premiere said when it will not give the sequence', async () => {
    const w = world()
    w.refuse('The sequence is locked by someone else.')
    const v = await w.ask('/takes')
    expect(lastReply(v)).toBe('The sequence is locked by someone else.')
    expect(v.work).toBeNull()
    w.refuse(null)
    expect((await w.ask('/takes')).foot).toMatchObject({ label: 'Make the cut' })
  })

  it('names the files it could not find, and what there is to do with a sequence nobody talks in', async () => {
    const w = world({ missing: ['wide.mov'], silent: true })
    const v = await w.ask('/takes')
    expect(replies(v)[0]).toBe('I can’t find wide.mov, so I listened to it without it. It stays where you put it.')
    expect(lastReply(v)).toContain('I can’t hear anyone talking')
    expect(v.foot).toBeNull()
  })

  it('turns down a command there is none of before it reads anything', async () => {
    const w = world()
    const v = await w.ask('/sparkle')
    expect(lastReply(v)).toContain('There’s no /sparkle here.')
    expect(w.reads()).toBe(0)
  })

  it('starts over without touching the chat or the sequences', async () => {
    const w = world()
    await w.ask('/takes')
    await w.go([{ type: 'make' }])
    const v = await w.go([{ type: 'reset' }])
    expect(v.items).toEqual([])
    expect(w.files.size).toBe(1)
    expect(w.sequences.size).toBe(2)
    expect(existsSync(join(w.dir, 'threads.json'))).toBe(true)
  })

  it('tells a panel from another version to come back after Premiere is opened again', async () => {
    const w = world()
    const a = await w.raw({ protocol: PANEL_PROTOCOL + 1 })
    expect(a.view!.items[0].text).toContain('Close Premiere and open it again')
    expect(a.jobs).toEqual([])
  })
})

describe('what a sequence is, to compare', () => {
  it('is the same for two exports of one nobody touched, and another once a clip is switched off', () => {
    const other = XML.replace(/ id="([^"]*)"/g, ' id="$1-again"')
    expect(sequenceSignature(other)).toBe(sequenceSignature(XML))
    expect(sequenceSignature(XML.replace('<enabled>TRUE</enabled>', '<enabled>FALSE</enabled>'))).not.toBe(sequenceSignature(XML))
  })
  it('takes the next number no sequence has', () => {
    expect(freeName('Interview', ['Interview', 'interview V1', 'Interview v3'])).toBe('Interview v2')
  })
  it('reads the edit’s version of a doc', () => {
    expect(currentVersion(createDoc({ id: 'a', title: 'a', source: { id: 's', path: '/a', durationSec: 1, width: 1, height: 1, fps: 30 }, words: [] })).n).toBe(1)
  })
})
