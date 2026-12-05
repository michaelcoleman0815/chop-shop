import { describe, expect, it } from 'vitest'
import { createDoc, currentCut, currentVersion, wordsFromTranscript, type EditDoc } from '../shared/edit'
import { BrandSchema, type Brand } from '../shared/brand'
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
  opts: { open?: string; busy?: string; clip?: boolean; gone?: boolean; hideJumps?: boolean; sounds?: OwnSound[]; exportEdit?: VerbDeps['exportEdit'] } = {}
) {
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
    brandOf: async () => brand,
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
      }))
  }
  const run = cliVerbs(deps)
  const ask = (verb: string, args: Record<string, unknown> = {}): Promise<CliAnswer> =>
    run({ id: 'r', token: 't', protocol: 1, verb, args }, () => undefined)
  const file = (name: string): Project => files.get(summary(name).path)!
  return { ask, file, shown, held, changed }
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
