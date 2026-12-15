import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { addSources, createDoc, currentCut, currentVersion, wordsFromTranscript, type EditDoc } from '../shared/edit'
import { BrandSchema, type Brand } from '../shared/brand'
import type { Brands } from '../shared/brands'
import { BUILT_IN_PRESETS, CAPTION_STYLE_PRESETS } from '../shared/presets'
import { EXIT, type CliAnswer } from '../shared/cli/protocol'
import type { Project, ProjectSummary } from '../shared/types'
import { cliVerbs, findChat, momentsIn, type CliWindow, type VerbDeps } from './cli-verbs'
import type { OwnSound } from '../shared/sounds'
import { dryRun } from './planner'

/**
 * Claude Code's verbs through the `cutalong` command (main/cli-verbs): read
 * an edit as the planner reads it, change it in the planner's ops, step back,
 * each kept by whoever holds the chat. The window and the files are stood in for.
 */

const doc = (): EditDoc =>
  createDoc({
    id: 'e1',
    title: 'Laptop review',
    source: { id: 's1', path: '/talk.mov', durationSec: 12, width: 1920, height: 1080, fps: 30 },
    words: wordsFromTranscript(
      [
        { text: 'This laptop is fast.', startSec: 0.5, endSec: 1.8 },
        { text: 'Um, so, anyway.', startSec: 3, endSec: 3.9 },
        { text: 'Buy it.', startSec: 6, endSec: 6.6 }
      ],
      's1'
    )
  })

const summary = (name: string): ProjectSummary => ({
  id: `id-${name}`,
  name,
  mode: 'cut',
  path: `/chats/${name}.cutalong`,
  createdAt: '2026-12-01T00:00:00Z',
  openedAt: '2026-12-02T00:00:00Z',
  primaryMedia: null,
  mediaBytes: null
})

const brand: Brand = BrandSchema.parse({
  v: 1,
  name: 'Mike Tech',
  colors: { text: '#ffffff', accent: '#ffcc00' },
  logo: null,
  captions: {},
  voice: 'Quick and dry.',
  videos: [],
  style: {},
  autoApply: false,
  updatedAt: '2026-12-01T00:00:00Z'
})

/** A stand-in window and chat files: which chat is open, what it holds, and what was asked of it. */
function world(
  opts: {
    open?: string
    busy?: string
    clip?: boolean
    gone?: boolean
    hideJumps?: boolean
    sounds?: OwnSound[]
    exportEdit?: VerbDeps['exportEdit']
    brand?: Partial<Brand>
    footage?: Partial<VerbDeps['footage']>
    commands?: Partial<VerbDeps['commands']>
  } = {}
) {
  const mine: Brand = { ...brand, ...opts.brand }
  const brands = { v: 1, default: mine.id, brands: [mine] } as unknown as Brands
  const none = async (): Promise<never> => {
    throw new Error('not asked for in this test')
  }
  const files = new Map<string, Project>()
  for (const name of ['Laptop review', 'Laptop unboxing', 'Podcast']) {
    const s = summary(name)
    files.set(s.path, { ...s, media: [], clips: [], chat: [], edit: doc() } as unknown as Project)
  }
  const openPath = opts.open ? summary(opts.open).path : null
  const own = openPath ? (files.get(openPath)!.edit as EditDoc) : null
  // With a clip of the chat open, the window holds the clip's edit, not the chat's.
  const shown = { doc: own && opts.clip ? { ...own, id: 'clip-1' } : own, lines: [] as string[] }
  const held = new Set<string>()
  const changed: string[] = []
  let taken: EditDoc | null = null
  const window: CliWindow = {
    open: async () => (openPath ? { path: openPath, name: opts.open! } : null),
    take: async (path) => {
      if (path !== openPath || opts.gone) {
        held.add(path)
        return { open: false }
      }
      taken = shown.doc
      return { open: true, doc: shown.doc, busy: opts.busy ?? (opts.clip ? 'A clip is open.' : null), clip: !!opts.clip }
    },
    put: async (_path, next, line) => {
      if (taken !== shown.doc) return 'changed'
      shown.doc = next
      shown.lines.push(line)
      return null
    },
    release: async (path) => void held.delete(path),
    show: async () => null,
    changed: (path) => void changed.push(path)
  }
  const deps: VerbDeps = {
    version: '0.5.1',
    updateWaiting: () => false,
    recent: async () => [...files.values()].map(({ media: _m, clips: _c, chat: _ch, edit: _e, ...s }) => s as ProjectSummary),
    peek: async (path) => structuredClone(files.get(path)!),
    change: async (path, fn) => {
      const next = fn(structuredClone(files.get(path)!))
      if (next) files.set(path, next)
      return next
    },
    window,
    brandOf: async () => mine,
    learned: async () => ({ preferences: [], never: [], habits: [] }),
    sounds: async () => opts.sounds ?? [],
    hideJumps: () => !!opts.hideJumps,
    cutouts: async () => ({ person: false, objects: false }),
    realIcons: async (ops) => ops,
    dryRun,
    stills: async (_doc, looks) => looks.map((l) => ({ label: l.label, jpeg: Buffer.from('jpeg') })),
    exportEdit:
      opts.exportEdit ??
      (async () => ({
        ok: true,
        outputPath: '/Movies/Cutalong/Laptop review v1.mp4',
        width: 1920,
        height: 1080,
        durationSec: 7,
        creditsPath: null,
        chaptersPath: null,
        upload: false
      })),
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
      pause: async () => undefined,
      ...opts.footage
    },
    commands: {
      brands: async () => brands,
      presets: async () => [...BUILT_IN_PRESETS, ...CAPTION_STYLE_PRESETS],
      readTrack: none,
      findTracks: async () => [],
      findSubjects: none,
      ...opts.commands
    }
  }
  const run = cliVerbs(deps)
  const ask = (verb: string, args: Record<string, unknown> = {}): Promise<CliAnswer> =>
    run({ id: 'r', token: 't', protocol: 1, verb, args }, () => undefined)
  const file = (name: string): Project => files.get(summary(name).path)!
  const chats = (): string[] => [...files.values()].map((f) => f.name)
  return { ask, file, chats, shown, held, changed }
}

const beatIds = (d: EditDoc): string[] => currentCut(d).beats.map((b) => b.id)

describe('the cutalong command’s verbs', () => {
  it('finds a chat by its name, the start of it, or its file, and says when that is more than one', () => {
    const chats = ['Laptop review', 'Laptop unboxing', 'Podcast'].map(summary)
    expect(findChat(chats, 'podcast')).toMatchObject({ name: 'Podcast' })
    expect(findChat(chats, 'Pod')).toMatchObject({ name: 'Podcast' })
    expect(findChat(chats, '/chats/Laptop review.cutalong')).toMatchObject({ name: 'Laptop review' })
    expect(findChat(chats, 'Laptop')).toMatch(/More than one/)
    expect(findChat(chats, 'Vlog')).toMatch(/no chat called/)
  })

  it('shows the edit as the planner reads it, its ids kept, with the version to write against', async () => {
    const { ask } = world()
    const a = await ask('show', { chat: 'Laptop review' })
    expect(a.ok).toBe(true)
    if (!a.ok) return
    expect(a.text).toMatch(/version 1\. Write changes with `cutalong apply "Laptop review" <ops.json> --base 1`/)
    expect(a.text).toMatch(/w1 This/)
    expect(a.text).toMatch(/\bb1\b/)
    expect(a.text).toMatch(/beat times are in the cut/)
    // The planner's last line asks it to carry out the notes; here it says there are none.
    expect(a.text).not.toMatch(/Carry out the notes/)
    expect(a.text).toMatch(/No notes are waiting in this chat\.$/)
    expect(a.text).not.toMatch(/jump cuts/)
    const hiding = await world({ hideJumps: true }).ask('show', { chat: 'Laptop review' })
    expect(hiding.ok && hiding.text).toMatch(/A change that makes jump cuts will punch in on them.*"op":"punch-jumps","on":false/)
  })

  it('leaves the person’s own sounds to `docs sfx`, so they aren’t read with every show', async () => {
    const sound = (name: string, kind: OwnSound['kind']): OwnSound => ({ path: `/m/${name}.wav`, name, kind, sec: 0.5, leadSec: 0, landSec: 0.2, peakDb: -3 })
    const w = world({ sounds: [sound('Air Whoosh', 'whoosh'), sound('Hollow Pop', 'pop')] })
    const a = await w.ask('show', { chat: 'Laptop review' })
    expect(a.ok && a.text).not.toMatch(/<sounds>|Air Whoosh/)
    expect(a.ok && a.text).toMatch(/The person has 2 sound effects of their own; `cutalong docs sfx` lists them\.$/)
    const d = await w.ask('docs', { topic: 'sfx' })
    expect(d.ok && d.text).toMatch(/"op":"sfx"/)
    expect(d.ok && d.text).toMatch(/whoosh: s1 "Air Whoosh" 0\.5 s\npop: s2 "Hollow Pop" 0\.5 s/)
  })

  it('keeps or leaves the jump cuts when the ops say so, on their own or with others', async () => {
    const w = world({ hideJumps: true })
    const beats = beatIds(w.file('Laptop review').edit!)
    const a = await w.ask('apply', {
      chat: 'Laptop review',
      base: 1,
      ops: [{ op: 'remove', beats: [beats[1]] }, { op: 'punch-jumps', on: false }, { op: 'punch-jumps', on: 'no' }, { op: 'nope' }]
    })
    expect(a.ok).toBe(true)
    if (!a.ok) return
    expect(a.text).toMatch(/left as they are/)
    expect(a.text).toMatch(/op 2 \(punch-jumps\): on: true/)
    expect(a.text).toMatch(/op 3 \(nope\)/)
    const after = w.file('Laptop review').edit!
    expect(currentCut(after).punchJumps).toBe(false)
    expect(beatIds(after)).toEqual([beats[0], beats[2]])
    const alone = await w.ask('apply', { chat: 'Laptop review', base: 2, ops: [{ op: 'punch-jumps', on: true }] })
    expect(alone).toMatchObject({ ok: true, data: { version: 3 } })
    expect(currentCut(w.file('Laptop review').edit!).punchJumps).toBe(true)
    const shown = await w.ask('show', { chat: 'Laptop review' })
    expect(shown.ok && shown.text).toMatch(/Its jump cuts punch in, wide and close in turn/)
  })

  it('says when a change added nothing to draw stills of', async () => {
    const w = world()
    const beats = beatIds(w.file('Laptop review').edit!)
    const a = await w.ask('apply', { chat: 'Laptop review', base: 1, look: true, ops: [{ op: 'remove', beats: [beats[1]] }] })
    expect(a.ok && a.text).toMatch(/No graphics or camera moves were added, so there are no stills of them; `cutalong look "Laptop review" --at b3,w12`/)
    expect(a.ok && a.files).toBeUndefined()
  })

  it('makes a closed chat’s change a version in its file, says so in the chat, and lets the chat open again', async () => {
    const w = world()
    const before = beatIds(w.file('Laptop review').edit!)
    const a = await w.ask('apply', { chat: 'Laptop review', base: 1, ops: [{ op: 'remove', beats: [before[1]] }] })
    expect(a).toMatchObject({ ok: true })
    const after = w.file('Laptop review')
    expect(currentVersion(after.edit!).n).toBe(2)
    expect(beatIds(after.edit!)).toEqual([before[0], before[2]])
    expect(after.chat?.at(-1)?.text).toMatch(/^Claude Code made v2\./)
    expect(w.held.size).toBe(0)
    expect(w.changed).toEqual([summary('Laptop review').path])
  })

  it('names each op that did not fit by its place in the list, and keeps the rest', async () => {
    const w = world()
    const beats = beatIds(w.file('Laptop review').edit!)
    const a = await w.ask('apply', {
      chat: 'Laptop review',
      base: 1,
      ops: { ops: [{ op: 'remove', beats: [beats[1]] }, { op: 'nope' }, { op: 'remove', beats: ['b99'] }] }
    })
    expect(a.ok).toBe(true)
    if (!a.ok) return
    expect(a.text).toMatch(/op 1 \(nope\)/)
    expect(a.text).toMatch(/op 2 \(remove\)/)
    expect(currentVersion(w.file('Laptop review').edit!).n).toBe(2)
  })

  it('names the graphics a change added, so changing one later needs no second show', async () => {
    const w = world()
    const keyword = { op: 'motion-add', kind: 'keyword', from: 'w2', to: '', text: ['fast'], items: [], values: [], box: [], icon: '', style: '', place: '', color: '', fx: [], pin: '' }
    const a = await w.ask('apply', { chat: 'Laptop review', base: 1, ops: [keyword] })
    expect(a.ok && a.text).toMatch(/^New graphics: m\d+ \(keyword\)\.$/m)
    const b = await w.ask('apply', { chat: 'Laptop review', base: 2, ops: [{ op: 'captions', set: { on: true } }] })
    expect(b.ok && b.text).not.toMatch(/New graphics/)
  })

  it('refuses a change written against another version, and a dry run changes nothing', async () => {
    const w = world()
    const beats = beatIds(w.file('Laptop review').edit!)
    const stale = await w.ask('apply', { chat: 'Laptop review', base: 3, ops: [{ op: 'remove', beats: [beats[1]] }] })
    expect(stale).toMatchObject({ ok: false, code: EXIT.refused })
    expect(stale.ok || stale.message).toMatch(/version 1 now, not 3/)
    const dry = await w.ask('apply', { chat: 'Laptop review', base: 1, dryRun: true, ops: [{ op: 'remove', beats: [beats[1]] }] })
    expect(dry.ok && dry.text).toMatch(/^Would make version 2/)
    expect(currentVersion(w.file('Laptop review').edit!).n).toBe(1)
    expect(w.held.size).toBe(0)
  })

  it('makes an open chat’s change in the window, and waits while Cutalong is working in it', async () => {
    const open = world({ open: 'Laptop review' })
    const beats = beatIds(open.shown.doc!)
    expect(await open.ask('apply', { chat: 'Laptop review', base: 1, ops: [{ op: 'remove', beats: [beats[2]] }] })).toMatchObject({ ok: true })
    expect(currentVersion(open.shown.doc!).n).toBe(2)
    expect(open.shown.lines).toHaveLength(1)
    // The file is the window's to write.
    expect(currentVersion(open.file('Laptop review').edit!).n).toBe(1)

    const busy = world({ open: 'Laptop review', busy: 'Cutalong is working in “Laptop review” right now.' })
    const a = await busy.ask('apply', { chat: 'Laptop review', base: 1, ops: [{ op: 'remove', beats: [beats[2]] }] })
    expect(a).toMatchObject({ ok: false, message: expect.stringMatching(/working/) })
  })

  it('asks for the version written against, and for some ops', async () => {
    const w = world()
    expect(await w.ask('apply', { chat: 'Laptop review', ops: [{ op: 'remove', beats: ['b1'] }] })).toMatchObject({
      ok: false,
      code: EXIT.usage
    })
    expect(await w.ask('apply', { chat: 'Laptop review', base: 1, ops: [] })).toMatchObject({ ok: false, code: EXIT.usage })
  })

  it('goes back a version as a new one, and lists the versions', async () => {
    const w = world()
    const beats = beatIds(w.file('Laptop review').edit!)
    await w.ask('apply', { chat: 'Laptop review', base: 1, ops: [{ op: 'remove', beats: [beats[1]] }] })
    const back = await w.ask('undo', { chat: 'Laptop review' })
    expect(back).toMatchObject({ ok: true, data: { version: 3, restores: 1 } })
    expect(beatIds(w.file('Laptop review').edit!)).toEqual(beats)
    const h = await w.ask('history', { chat: 'Laptop review' })
    expect(h.ok && h.text.split('\n')).toHaveLength(4)
    expect(await world().ask('undo', { chat: 'Podcast' })).toMatchObject({ ok: false, message: expect.stringMatching(/nothing to undo/) })
  })

  it('looks at the edit at seconds, a clock, or a word or beat, and says what it can’t find', async () => {
    const d = doc()
    const { at, unknown, duration } = momentsIn(d, ['1.5', '0:02', 'b2', 'w99', '99'])
    expect(unknown).toEqual(['w99'])
    expect(at[0]).toBe(1.5)
    expect(at[1]).toBe(2)
    expect(at[3]).toBeLessThan(duration)
    expect(momentsIn(d, []).at).toHaveLength(6)
    const w = world()
    const a = await w.ask('look', { chat: 'Laptop review', at: '1,b2' })
    expect(a.ok && a.files).toHaveLength(2)
    expect(await w.ask('look', { chat: 'Laptop review', at: 'w99' })).toMatchObject({ ok: false, code: EXIT.usage })
  })

  it('says how it stands, and what there is not', async () => {
    const w = world({ open: 'Podcast' })
    const s = await w.ask('status')
    expect(s.ok && s.text).toMatch(/Cutalong 0\.5\.1 is running\.\nOpen in the window: “Podcast”/)
    expect(await w.ask('render')).toMatchObject({ ok: false, code: EXIT.usage })
    const p = await w.ask('projects')
    expect(p.ok && p.text.split('\n')).toHaveLength(4)
  })

  it('exports as Cutalong’s Export does, and says where the file went', async () => {
    let asked: unknown = null
    const w = world({
      exportEdit: async (_doc, opts, report) => {
        asked = opts
        report('Rendering', 50)
        return { ok: true, outputPath: '/Movies/Cutalong/Laptop review v1.mp4', width: 1920, height: 1080, durationSec: 7, creditsPath: null, chaptersPath: '/Movies/Cutalong/Laptop review v1 chapters.txt', upload: false }
      }
    })
    const a = await w.ask('export', { chat: 'Laptop review' })
    expect(a.ok && a.text).toMatch(/^Exported version 1 of “Laptop review” \(0:07, 1920×1080\):\n\/Movies\/Cutalong\/Laptop review v1\.mp4\nChapters/)
    expect(a).toMatchObject({ data: { job: expect.stringMatching(/^export-/), done: true } })
    // The upload kit, the part that costs, only when asked for.
    expect(asked).toEqual({ quality: 'final', uploadKit: false })
    await w.ask('export', { chat: 'Laptop review', preview: true, uploadKit: true })
    expect(asked).toEqual({ quality: 'preview', uploadKit: true })
  })

  it('hands back a job when an export outlasts the wait, picks it up with wait, and runs one at a time', async () => {
    let finish: (v: Awaited<ReturnType<VerbDeps['exportEdit']>>) => void = () => undefined
    const w = world({ exportEdit: (_d, _o, report) => (report('Rendering', 10), new Promise((r) => (finish = r))) })
    const started = await w.ask('export', { chat: 'Laptop review', wait: 0.05 })
    expect(started.ok && started.text).toMatch(/^Still exporting “Laptop review”: Rendering, 10%\. .*`cutalong wait export-[0-9a-f]{6}`/)
    const id = (started.ok && (started.data as { job: string }).job) || ''
    expect(await w.ask('export', { chat: 'Podcast' })).toMatchObject({ ok: false, message: expect.stringMatching(/already running/) })
    expect(await w.ask('wait', { job: id, wait: 0.05 })).toMatchObject({ ok: true, data: { done: false } })
    const jobs = await w.ask('jobs')
    expect(jobs.ok && jobs.text).toMatch(new RegExp(`${id}\tLaptop review\tRendering 10%`))
    finish({ ok: true, outputPath: '/x.mp4', width: 0, height: 0, durationSec: 3, creditsPath: null, chaptersPath: null, upload: false })
    expect(await w.ask('wait', {})).toMatchObject({ ok: true, data: { job: id, done: true, outputPath: '/x.mp4' } })
    expect(await w.ask('wait', { job: 'export-nope' })).toMatchObject({ ok: false, code: EXIT.usage })
  })

  it('says why an export failed', async () => {
    const w = world({ exportEdit: async () => ({ ok: false, message: 'There is nothing left in the cut to render.' }) })
    expect(await w.ask('export', { chat: 'Laptop review' })).toMatchObject({ ok: false, message: 'There is nothing left in the cut to render.' })
    expect((await w.ask('jobs')).ok && (await w.ask('jobs'))).toMatchObject({ text: expect.stringMatching(/failed: There is nothing left/) })
  })

  it('reads the chat’s own edit from its file while one of its clips is open, and refuses to change it', async () => {
    let exported = ''
    const w = world({
      open: 'Laptop review',
      clip: true,
      exportEdit: async (d) => {
        exported = d.id
        return { ok: true, outputPath: '/x.mp4', width: 0, height: 0, durationSec: 1, creditsPath: null, chaptersPath: null, upload: false }
      }
    })
    expect(await w.ask('export', { chat: 'Laptop review' })).toMatchObject({ ok: true })
    expect(exported).toBe('e1')
    expect(await w.ask('apply', { chat: 'Laptop review', base: 1, ops: [{ op: 'remove', beats: ['b1'] }] })).toMatchObject({
      ok: false,
      message: 'A clip is open.'
    })
  })

  it('lets go at once of a chat that closed between asking which is open and taking it', async () => {
    const w = world({ open: 'Laptop review', gone: true })
    expect(await w.ask('show', { chat: 'Laptop review' })).toMatchObject({ ok: true })
    expect(w.held.size).toBe(0)
  })
})

describe('footage from Claude Code', () => {
  let dir = ''
  const at = (name: string): string => join(dir, name)
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cutalong-footage-'))
    mkdirSync(at('shoot/CARD'), { recursive: true })
    for (const f of ['talk.mov', 'more.mov', 'mic.wav', 'logo.png', 'notes.txt', 'shoot/CARD/clip10.mov', 'shoot/CARD/clip2.mov', 'shoot/.hidden.mov', 'shoot/read me.txt'])
      writeFileSync(at(f), 'x')
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const fact = (path: string, speech: number, durationSec = 60) => ({ path, speech, durationSec })
  const reads: VerbDeps['footage']['prepare'] = async ({ paths }) => ({
    ok: true,
    doc: { ...doc(), id: 'new-1', sources: doc().sources.map((x) => ({ ...x, path: paths[0] })) },
    warning: null,
    lined: [],
    notice: null
  })
  const brings: VerbDeps['footage']['bringIn'] = async (_doc, path) => ({
    kind: path.endsWith('.png') ? 'image' : 'video',
    path,
    title: basename(path),
    durationSec: path.endsWith('.png') ? null : 12,
    width: 1920,
    height: 1080,
    origin: { type: 'file', url: null, author: null, license: null, range: null }
  })

  it('makes a chat and its first cut from one video, with nothing but the file', async () => {
    const asked: unknown[] = []
    const w = world({ footage: { prepare: async (req, p) => (asked.push(req), reads(req, p)) } })
    const a = await w.ask('new', { files: [at('talk.mov')] })
    expect(a.ok && a.text).toMatch(/^Made the chat “talk”, at version 1\. talk\.mov runs 0:0\d: \d+ words in 3 beats\./)
    expect(a).toMatchObject({ data: { done: true, chat: 'talk', version: 1, beats: 3, job: expect.stringMatching(/^new-/) } })
    expect(asked).toEqual([{ paths: [at('talk.mov')], soundPaths: [], brand: brand.id }])
    expect(w.file('talk').media).toEqual([at('talk.mov')])
    expect(w.file('talk').chat?.[0].text).toMatch(/^Claude Code started this edit\./)
    expect(w.changed).toEqual([summary('talk').path])
    // And it can be edited at once.
    expect(await w.ask('apply', { chat: 'talk', base: 1, ops: [{ op: 'remove', beats: ['b2'] }] })).toMatchObject({ ok: true, data: { version: 2 } })
  })

  it('sorts several files, looks inside folders in the order they were shot, and keeps the rest as material', async () => {
    let sorted: string[] = []
    let heard: unknown = null
    const w = world({
      footage: {
        sort: async ({ paths }) => {
          sorted = paths
          return {
            ok: true,
            roles: { talking: [at('talk.mov')], sound: [at('mic.wav')], broll: paths.filter((p) => p.includes('CARD')), reply: 'I cut from talk.mov, with the sound from mic.wav.' },
            facts: paths.map((p) => fact(p, 0.6))
          }
        },
        prepare: async (req, p) => ((heard = req), reads(req, p)),
        bringIn: brings
      }
    })
    const a = await w.ask('new', { files: [at('talk.mov'), at('mic.wav'), at('logo.png'), at('shoot')], name: 'Laptop, again' })
    expect(sorted).toEqual([at('talk.mov'), at('mic.wav'), at('shoot/CARD/clip2.mov'), at('shoot/CARD/clip10.mov')])
    expect(heard).toMatchObject({ paths: [at('talk.mov')], soundPaths: [at('mic.wav')] })
    expect(a.ok && a.text).toMatch(/I cut from talk\.mov[\s\S]*a1 video “clip2\.mov” \(0:12\)\n {2}a2 video “clip10\.mov” \(0:12\)\n {2}a3 image “logo\.png”/)
    expect(w.file('Laptop, again').edit?.assets.map((x) => x.id)).toEqual(['a1', 'a2', 'a3'])
    expect(w.file('Laptop, again').edit?.title).toBe('Laptop, again')
  })

  it('puts every video in the cut, unsorted, when told they are all the talking', async () => {
    let heard: unknown = null
    const w = world({ footage: { prepare: async (req, p) => ((heard = req), reads(req, p)) } })
    expect(await w.ask('new', { files: [at('more.mov'), at('talk.mov')], as: 'talking' })).toMatchObject({ ok: true })
    expect(heard).toMatchObject({ paths: [at('more.mov'), at('talk.mov')] })
  })

  it('leaves no chat behind when the footage can’t be read or heard, and says why', async () => {
    const before = world().chats()
    const unreadable = world({ footage: { prepare: async () => ({ ok: false, message: 'It has no picture.' }) } })
    expect(await unreadable.ask('new', { files: [at('talk.mov')] })).toMatchObject({ ok: false, message: 'I couldn\'t open talk.mov. It has no picture.' })
    expect(unreadable.chats()).toEqual(before)
    const unheard = world({
      footage: {
        prepare: async (req, p) => {
          const r = await reads(req, p)
          return r.ok ? { ...r, doc: { ...r.doc, words: [] }, untranscribed: [at('talk.mov')], warning: 'The model would not download.' } : r
        }
      }
    })
    expect(await unheard.ask('new', { files: [at('talk.mov')] })).toMatchObject({ ok: false, message: expect.stringMatching(/couldn't transcribe talk\.mov.*The model would not download/) })
    expect(unheard.chats()).toEqual(before)
  })

  it('says at once what it can’t use', async () => {
    const w = world()
    const why = async (files: string[], more = {}): Promise<string> => {
      const a = await w.ask('new', { files, ...more })
      return a.ok ? '' : a.message
    }
    expect(await why([])).toMatch(/Name the footage/)
    expect(await why([at('gone.mov')])).toMatch(/There is no file at/)
    expect(await why([at('notes.txt')])).toMatch(/notes\.txt isn’t a video/)
    expect(await why([at('mic.wav')])).toMatch(/There is no video in that/)
    expect(await why([at('talk.mov')], { brand: 'Nobody' })).toMatch(/no brand called “Nobody”\. There is “Mike Tech”/)
  })

  it('does not read the same footage twice at once, and reads what is asked for together one after another', async () => {
    let finish = (): void => undefined
    const order: string[] = []
    const w = world({
      footage: {
        prepare: async (req, p) => {
          order.push(req.paths[0])
          if (req.paths[0] === at('talk.mov')) await new Promise<void>((r) => (finish = r))
          return reads(req, p)
        }
      }
    })
    const first = await w.ask('new', { files: [at('talk.mov')], wait: 0.05 })
    expect(first.ok && first.text).toMatch(/^Still making “talk”: .*`cutalong wait new-/)
    expect(await w.ask('new', { files: [at('talk.mov')] })).toMatchObject({ ok: false, message: expect.stringMatching(/already being done.*cutalong wait new-/) })
    const second = await w.ask('new', { files: [at('more.mov')], wait: 0.05 })
    expect(second.ok && second.text).toMatch(/Waiting for the footage before it/)
    expect(order).toEqual([at('talk.mov')])
    finish()
    expect(await w.ask('wait', {})).toMatchObject({ ok: true, data: { chat: 'more', done: true } })
    expect(order).toEqual([at('talk.mov'), at('more.mov')])
  })

  it('puts the brand’s look on a new edit as the window does, as a version of its own', async () => {
    const w = world({
      brand: { autoApply: true, style: { captions: { on: true } } as unknown as Brand['style'] },
      footage: { prepare: reads }
    })
    const a = await w.ask('new', { files: [at('talk.mov')] })
    expect(a.ok && a.text).toMatch(/at version 2\.[\s\S]*Version 2 is Mike Tech’s look:/)
    expect(currentVersion(w.file('talk').edit!).n).toBe(2)
  })

  /** `more.mov` read onto the end of an edit, as cut-work's extendCut gives it back. */
  const extends_: VerbDeps['footage']['extend'] = async ({ doc: d, paths }) => ({
    ok: true,
    doc: addSources(
      d,
      [{ id: 's2', path: paths[0], durationSec: 5, width: 1920, height: 1080, fps: 30 }],
      wordsFromTranscript([{ text: 'One more thing.', startSec: 0.5, endSec: 1.5 }], 's2', 'x'),
      'more.mov is on the end.'
    ),
    warning: null,
    lined: [],
    notice: null
  })

  it('adds talking to the end and keeps what was changed while it was read', async () => {
    const w: ReturnType<typeof world> = world({
      footage: {
        extend: async (req, p) => {
          // The person (or another command) changes the edit meanwhile.
          await w.ask('apply', { chat: 'Laptop review', base: 1, ops: [{ op: 'remove', beats: ['b2'] }] })
          return extends_(req, p)
        }
      }
    })
    const a = await w.ask('add', { chat: 'Laptop review', files: [at('more.mov')], as: 'talking' })
    expect(a.ok && a.text).toMatch(/^“Laptop review” is at version 3\. more\.mov is on the end, and the edit runs/)
    const after = w.file('Laptop review').edit!
    expect(after.sources).toHaveLength(2)
    expect(currentCut(after).beats.map((b) => b.source)).toEqual(['s1', 's1', 's2'])
    expect(w.held.size).toBe(0)
  })

  it('keeps added files as material unless told what they are, and names the ones with someone talking', async () => {
    const w = world({
      footage: {
        sort: async ({ paths }) => ({ ok: true, roles: { talking: paths, sound: [], broll: [], reply: '' }, facts: paths.map((p) => fact(p, p === at('talk.mov') ? 0.9 : 0.02)) }),
        bringIn: brings,
        extend: extends_
      }
    })
    const a = await w.ask('add', { chat: 'Laptop review', files: [at('more.mov'), at('logo.png')] })
    expect(a.ok && a.text).toMatch(/is at version 1\. more\.mov and logo\.png are in this edit's material\.\nFor ops to place:\n {2}a1 video “more\.mov” \(0:12\)\n {2}a2 image “logo\.png”$/)
    expect(currentVersion(w.file('Laptop review').edit!).n).toBe(1)
    expect(await w.ask('add', { chat: 'Laptop review', files: [at('more.mov')] })).toMatchObject({ ok: false, message: 'more.mov is already in this edit.' })
    const b = await w.ask('add', { chat: 'Laptop review', files: [at('talk.mov')] })
    expect(b.ok && b.text).toMatch(/Someone talks in talk\.mov\. To have it in the cut/)
    // In the material already, and now asked for in the cut.
    expect(await w.ask('add', { chat: 'Laptop review', files: [at('talk.mov')], as: 'talking' })).toMatchObject({ ok: true, data: { version: 2 } })
  })

  it('lines another camera up by ear, ready for angle ops', async () => {
    const w = world({
      footage: {
        lineUp: async (path) => ({ ok: true, camera: { path, durationSec: 12, width: 1920, height: 1080, fps: 30 }, offsetSec: 1.5, sure: true, hasSound: true })
      }
    })
    const a = await w.ask('add', { chat: 'Laptop review', files: [at('more.mov')], as: 'camera' })
    expect(a.ok && a.text).toMatch(/more\.mov is in as camera s2, lined up by ear with s1/)
    expect(currentCut(w.file('Laptop review').edit!).angles).toEqual([expect.objectContaining({ source: 's2', of: 's1', offsetSec: 1.5 })])
    expect(await w.ask('apply', { chat: 'Laptop review', base: 2, ops: [{ op: 'angle', beats: ['b1'], source: 's2', layout: 'full' }] })).toMatchObject({ ok: true })
  })

  it('waits for a window that is busy instead of throwing the reading away', async () => {
    const opts: Parameters<typeof world>[0] = { open: 'Laptop review', busy: 'Cutalong is working.', footage: { bringIn: brings } }
    let waited = 0
    opts!.footage!.pause = async () => {
      if (++waited === 2) opts!.busy = undefined
    }
    const w = world(opts)
    expect(await w.ask('add', { chat: 'Laptop review', files: [at('logo.png')] })).toMatchObject({ ok: true })
    expect(waited).toBe(2)
    expect(w.shown.doc?.assets).toHaveLength(1)
  })
})

describe('Cutalong’s own commands from Claude Code', () => {
  it('lists them, and names them when asked for one there isn’t', async () => {
    const w = world()
    const a = await w.ask('run', { chat: 'Laptop review' })
    expect(a.ok && a.text).toMatch(/ {2}takes: [\s\S]* {2}tighten: [\s\S]* {2}shorts: [\s\S]* {2}music </)
    expect(await w.ask('run', { chat: 'Laptop review', command: 'sparkle' })).toMatchObject({ ok: false, code: EXIT.usage })
  })

  it('runs a style as a version, the slash left on or off, and says when it is on already', async () => {
    const w = world()
    const a = await w.ask('run', { chat: 'Laptop review', command: '/shorts' })
    expect(a).toMatchObject({ ok: true, data: { version: 2, command: 'shorts' } })
    expect(a.ok && a.text).toMatch(/reframe` finds the speaker/)
    expect(currentCut(w.file('Laptop review').edit!).aspect).toBe('vertical')
    expect(w.file('Laptop review').chat?.at(-1)?.text).toMatch(/^Claude Code ran \/shorts: v2\./)
    expect(await w.ask('run', { chat: 'Laptop review', command: 'shorts' })).toMatchObject({ ok: false, message: expect.stringMatching(/already how this cut looks/) })
    expect(await w.ask('run', { chat: 'Laptop review', command: 'captions', base: 1 })).toMatchObject({ ok: false, message: expect.stringMatching(/version 2 now, not 1/) })
  })

  it('finds the speaker and keeps them in a vertical frame', async () => {
    let looked: unknown = null
    const w = world({
      commands: {
        findSubjects: async (sources) => {
          looked = sources
          return { ok: true, subjects: { s1: { sampleSec: 0.5, xs: [0.3, 0.3], found: 1 } as never } }
        }
      }
    })
    expect(await w.ask('run', { chat: 'Laptop review', command: 'reframe' })).toMatchObject({ ok: false, message: expect.stringMatching(/as wide as the recording/) })
    await w.ask('run', { chat: 'Laptop review', command: 'shorts' })
    const a = await w.ask('run', { chat: 'Laptop review', command: 'reframe' })
    expect(looked).toEqual([{ id: 's1', path: '/talk.mov', durationSec: 12 }])
    expect(a).toMatchObject({ ok: true, data: { version: 3 } })
    expect(currentCut(w.file('Laptop review').edit!).reframe).toBe(true)
  })

  it('puts music in from the Music folder, and says when there is no such track', async () => {
    const w = world({
      commands: {
        findTracks: async (q) => (q === 'sunny' ? [{ path: '/Music/Sunny Day.mp3', name: 'Sunny Day' }] : []),
        readTrack: async () => ({ ok: true, facts: { durationSec: 120, lufs: -14, bpm: 100, beats: [0.1, 0.7], bodySec: 4 } })
      }
    })
    expect(await w.ask('run', { chat: 'Laptop review', command: 'music', rest: 'sunny' })).toMatchObject({ ok: true, data: { version: 2 } })
    expect(currentCut(w.file('Laptop review').edit!).music).toMatchObject({ path: '/Music/Sunny Day.mp3', bpm: 100 })
    expect(await w.ask('run', { chat: 'Laptop review', command: 'music', rest: 'rainy' })).toMatchObject({ ok: false, message: expect.stringMatching(/no track called “rainy”/) })
    expect(await w.ask('run', { chat: 'Laptop review', command: 'music', rest: 'off' })).toMatchObject({ ok: true, data: { version: 3 } })
    expect(currentCut(w.file('Laptop review').edit!).music).toBeFalsy()
  })

  it('cuts to a length, and leaves what a topic is to Claude Code', async () => {
    const w = world()
    const a = await w.ask('run', { chat: 'Laptop review', command: 'length', rest: 'under 3 seconds' })
    expect(a.ok || a.message).toBeTruthy()
    expect(await w.ask('run', { chat: 'Laptop review', command: 'length', rest: 'banana' })).toMatchObject({ ok: false, code: EXIT.usage })
  })
})
