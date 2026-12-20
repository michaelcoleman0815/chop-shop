import { createHash, randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import { basename, join } from 'path'
import { amend, commit, currentCut, currentVersion, resolveCut, restore, type EditDoc, type Op } from '../shared/edit'
import { opsInside } from '../shared/edit/range'
import { withDoc } from '../shared/clipping'
import { versionOf } from '../shared/plan/version'
import type { PlannedCommand } from '../shared/plan/commands'
import { padsToShots } from '../shared/premiere/cut-xmeml'
import { sequenceSignature } from '../shared/premiere/digest'
import { timelineMoves } from '../shared/premiere/round-trip'
import { planTakes } from '../shared/raw/plan'
import { parseXmeml, sequenceFiles, type XmemlSequence } from '../shared/premiere/xmeml'
import {
  clockOf,
  commandIn,
  PANEL_PROTOCOL,
  type PanelAnswer,
  type PanelCall,
  type PanelEvent,
  type PanelItem,
  type PanelJob,
  type PanelDone,
  type PanelPicked,
  type PanelSequence,
  type PanelStep,
  type PanelView
} from '../shared/premiere/panel'
import { cutReply, flipOps, maybesSaid, panelLines, playedWords, playsOtherwise, readyToCut, runsFor, withoutCommands } from '../shared/premiere/panel-cut'
import { money, quoteLines, type PlanQuote } from '../shared/setup'
import { planQualityOf, type PlanQuality } from '../shared/plan-quality'
import type { CliAnswer } from '../shared/cli/protocol'
import type { ProjectSummary } from '../shared/types'
import { changeEdit, chatLine, editOf, type VerbDeps } from './cli-chats'
import { runVerb } from './cli-commands'
import type { Job, Jobs } from './cli-jobs'
import type { PremiereRead } from './premiere-import'
import type { Sliced } from './premiere-slice'
import type { planEdit } from './planner'

/**
 * The Cutalong panel in Premiere, from the app's side: what was asked of each
 * sequence, where it got to, and what Premiere is to do next. The panel draws
 * the view this gives it and works Premiere (src/premiere-panel); the edit is
 * a chat in Cutalong like any other, so it can be opened there too.
 *
 * The sequence that is open is the one worked from, and it is never changed:
 * every cut opens as a new sequence beside it, made of the person's own clips
 * (main/premiere-slice).
 */

export interface PanelDeps {
  verbs: VerbDeps
  jobs: Jobs
  /** A folder of the panel's own: where sequences pass between Premiere and here, and what was asked is kept. */
  dir: string
  /** A sequence into an edit (main/premiere-import). */
  read: (
    xmlPath: string,
    progress: (stage: string, percent: number) => void
  ) => Promise<{ ok: true; doc: EditDoc; read: PremiereRead } | { ok: false; message: string }>
  /** A version of an edit as a sequence of its own (main/premiere-slice). */
  slice: (doc: EditDoc, xmeml: string, name: string) => Promise<Sliced>
  /** Claude's side, for what is asked in words (main/cutalong). */
  plan: {
    ready: () => Promise<boolean>
    quote: (req: PlanAsk) => Promise<PlanQuote | null>
    edit: (req: PlanAsk & { agreed?: { quality: PlanQuality; most: number } }, progress: (stage: string) => void) => ReturnType<typeof planEdit>
  }
}

export interface PlanAsk {
  doc: EditDoc
  request: string
  notes: never[]
  commands: { command: string; summary: string }[]
  chat: { role: 'user' | 'assistant'; text: string }[]
}

/** A sequence the panel made, and the version of the edit it is. */
interface Made {
  guid: string
  name: string
  version: number
  /** What it was in Premiere when it was made; null when that could not be read back. */
  digest: string | null
}

interface Asked {
  text: string
  picked: PanelPicked | null
  /** The sequence it was asked of, while it waits for an answer. */
  on?: string
}

/** Everything asked of a sequence, and of the ones made from it. */
interface Thread {
  guid: string
  name: string
  /** The edit's chat in Cutalong, once the sequence was read. */
  chat: { path: string; name: string } | null
  digest: string | null
  made: Made[]
  items: PanelItem[]
  /** The version whose lines are shown, what it was made from, and the command that made it; `open` once it is in Premiere. */
  show: { version: number; before: number; command: string | null; open: boolean } | null
  /** Lines turned the other way since, not yet made into a version. */
  flipped: string[]
  next: string[]
  /** What was asked, waiting for the sequence to be read again or a price to be agreed. */
  waiting: Asked | null
}

/** Something to tell the person as it is, in place of what was asked. */
class Say extends Error {
  constructor(
    message: string,
    readonly next: string[] = []
  ) {
    super(message)
  }
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const hash = (text: string): string => createHash('sha256').update(text).digest('hex')

/** Threads kept on the disk: the newest ones, as sequences come and go. */
const KEPT_THREADS = 40
/** Replies a thread keeps. */
const KEPT_ITEMS = 24
/** The most often the panel asks again: while something is being done, and while nothing is. */
const WAIT_BUSY = 350
const WAIT_IDLE = 2000

/** What each command is called while it runs, and once it has. */
const DOING: Record<string, [string, string]> = {
  takes: ['Picking the best takes', 'Picked the best takes'],
  tighten: ['Tightening the pauses', 'Tightened the pauses'],
  snappy: ['Tightening the pauses', 'Tightened the pauses'],
  shorts: ['Making the Short', 'Made the Short'],
  hook: ['Finding the strongest line', 'Found the strongest line'],
  length: ['Cutting it to length', 'Cut it to length'],
  captions: ['Setting the captions', 'Set the captions'],
  music: ['Putting the music under it', 'Put the music under it'],
  all: ['Adding the finishing touches', 'Added the finishing touches'],
  reframe: ['Finding you in the picture', 'Found you in the picture'],
  brand: ['Putting your brand on it', 'Put your brand on it']
}

const AS_TEXT = 'They’re Premiere text on a track of their own'

/** The commands that only leave things out. */
const LEAVES_OUT = new Set(['takes', 'tighten', 'length'])

/** Said when a command finds nothing to do. */
const ALREADY: Record<string, string> = {
  takes: 'It’s already the best take of each line.',
  tighten: 'The pauses are already tight.',
  hook: 'It already opens on its strongest line.',
  shorts: 'It’s already a Short.',
  captions: 'The captions are already on.',
  brand: 'It already has your brand’s style.'
}

/** Told to Claude with what was asked: where this edit goes, and what can go with it. */
const FOR_PREMIERE =
  '(This edit is the sequence open in Premiere Pro, and it goes back there as clips of their own files. Cuts, the order of lines, punch-ins, captions, music, sound effects and cutaways carry over. Motion graphics, camera moves, transitions and the look do not, so leave them out unless they are asked for by name.)'

export interface PremierePanel {
  call: (req: PanelCall) => Promise<PanelAnswer>
}

export function premierePanel(deps: PanelDeps): PremierePanel {
  const run = runVerb(deps.verbs, deps.jobs, 'The Premiere panel')
  const keptPath = join(deps.dir, 'threads.json')
  let threads: Thread[] = []
  const loaded = fs
    .readFile(keptPath, 'utf8')
    .then((t) => {
      const kept = JSON.parse(t) as { v: number; threads: Thread[] }
      if (kept.v === 1 && Array.isArray(kept.threads)) threads = kept.threads
    })
    .catch(() => undefined)

  let session = ''
  let batch = -1
  let sequence: PanelSequence | null = null
  /** The names the open project's sequences have, so a new one gets one of its own. */
  let names: string[] = []
  let busy: { thread: Thread; steps: PanelStep[]; percent: number | null; note: string } | null = null
  const docs = new Map<string, EditDoc>()
  // From anywhere, so a panel that knew this app before it was opened again is never told it has this view.
  let rev = Math.floor(Math.random() * 1e9)
  let last = ''

  // ---- What Premiere is asked to do ----

  const waiting = new Map<string, { job: PanelJob; done: (d: PanelDone) => void }>()
  type Work = PanelJob extends infer J ? (J extends PanelJob ? Omit<J, 'id'> : never) : never
  const inPremiere = (job: Work): Promise<PanelDone> =>
    new Promise((resolve) => {
      const id = randomUUID()
      waiting.set(id, { job: { ...job, id } as PanelJob, done: resolve })
    })
  const gone = (): void => {
    for (const { job, done } of waiting.values()) done({ id: job.id, ok: false, message: 'Premiere was closed before that was done.' })
    waiting.clear()
  }

  // ---- Keeping ----

  let saving: Promise<void> = Promise.resolve()
  const keep = (): void => {
    saving = saving.then(async () => {
      await fs.mkdir(deps.dir, { recursive: true })
      const partial = `${keptPath}.saving`
      await fs.writeFile(partial, JSON.stringify({ v: 1, threads: threads.slice(-KEPT_THREADS) }), { mode: 0o600 })
      await fs.rename(partial, keptPath)
    }).catch((err) => console.error('[premiere] could not keep what was asked:', err))
  }

  const threadOf = (seq: PanelSequence | null): Thread | null =>
    seq ? (threads.find((t) => t.guid === seq.guid || t.made.some((m) => m.guid === seq.guid)) ?? null) : null

  const say = (t: Thread, item: PanelItem): void => {
    t.items = [...t.items, item].slice(-KEPT_ITEMS)
  }

  const chatOf = async (t: Thread): Promise<ProjectSummary> => {
    const path = t.chat?.path
    const found = path ? (await deps.verbs.recent()).find((c) => c.path === path) : undefined
    if (!found) throw new Say('The chat this was being edited in is gone from Cutalong. Start over, and I’ll read your sequence again.')
    return found
  }

  /** The edit as it is now, from wherever it is held. */
  const docOf = async (t: Thread, fresh = true): Promise<EditDoc> => {
    const path = t.chat?.path ?? ''
    const had = docs.get(path)
    if (had && !fresh) return had
    const { doc } = await editOf(deps.verbs, await chatOf(t))
    if (!doc) throw new Say('The chat this was being edited in has no edit any more. Start over, and I’ll read your sequence again.')
    docs.set(path, doc)
    return doc
  }

  /** A change kept as a version where the chat is held, or why it was not. */
  const change = async (t: Thread, make: (doc: EditDoc) => EditDoc | null, line: (doc: EditDoc) => string): Promise<EditDoc> => {
    let made: EditDoc | null = null
    const kept = await changeEdit(deps.verbs, await chatOf(t), (doc) => {
      made = make(doc)
      return made ? { next: made, line: line(made) } : { ok: true, text: '' }
    })
    if (!made) return docOf(t)
    if (!kept.kept) throw new Say(kept.answer.ok ? '' : withoutCommands(kept.answer.message))
    docs.set(t.chat?.path ?? '', made)
    return made
  }

  // ---- Reading ----

  /** A sequence as Premiere has it now. */
  async function exported(seq: PanelSequence): Promise<{ path: string; text: string; digest: string | null }> {
    const dir = join(deps.dir, 'passing')
    await fs.mkdir(dir, { recursive: true })
    const path = join(dir, `${randomUUID()}.xml`)
    const done = await inPremiere({ kind: 'export', guid: seq.guid, path })
    if (!done.ok) throw new Say(done.message || 'Premiere couldn’t give me that sequence.')
    if (done.names) names = done.names
    const text = await fs.readFile(path, 'utf8').catch(() => {
      throw new Say('Premiere said it wrote the sequence out, but I can’t find it.')
    })
    const signature = sequenceSignature(text)
    return { path, text, digest: signature === null ? null : hash(signature) }
  }

  const step = (text: string): void => {
    if (!busy) return
    const steps = busy.steps.map((s) => (s.done ? s : { text: past(s.text), done: true }))
    busy.steps = [...steps, { text, done: false }]
  }
  const restage = (text: string): void => {
    if (busy?.steps.length) busy.steps[busy.steps.length - 1] = { text, done: false }
  }

  /** The sequence read whole into a chat of its own: a copy of it listened to, every second of it in the cut. */
  async function read(t: Thread, seq: PanelSequence, path: string, digest: string | null, text: string): Promise<void> {
    const parsed = parseXmeml(text)
    const files = parsed ? sequenceFiles(parsed).filter((f) => f.path) : []
    const heard = files.length === 1 ? basename(files[0].path as string) : seq.name
    let stage = 0
    const r = await deps.read(path, (said, percent) => {
      if (/^Rendering a copy/.test(said)) {
        if (stage < 1) step('Making a copy to listen to')
        stage = 1
        if (busy) busy.percent = 5 + percent * 0.35
      } else if (stage >= 1) {
        if (stage < 2) step(`Listening to ${heard}`)
        stage = 2
        if (/^Downloading/.test(said)) restage(`${said}, which does the listening`)
        else if (!/^Failed|^Ready/.test(said)) restage(`Listening to ${heard}`)
        if (busy) busy.percent = 40 + percent * 0.5
      }
    })
    if (!r.ok) throw new Say(r.message)
    const project = await deps.verbs.footage.create(seq.name)
    const doc: EditDoc = { ...r.doc, title: project.name }
    const missing = r.read.missing.length
    await deps.verbs.footage.save({
      ...withDoc(project, doc),
      chat: [chatLine(`Started from ${seq.name} in Premiere, with the Cutalong panel there.`)]
    })
    deps.verbs.window.changed(project.path)
    docs.set(project.path, doc)
    t.chat = { path: project.path, name: project.name }
    t.guid = seq.guid
    t.name = seq.name
    t.digest = digest
    t.made = []
    t.show = null
    t.flipped = []
    if (missing > 0)
      say(t, {
        kind: 'reply',
        text: `${missing === 1 ? `I can’t find ${r.read.missing[0]}` : `I can’t find ${missing} of its files`}, so I listened to it without ${missing === 1 ? 'it' : 'them'}. ${missing === 1 ? 'It stays' : 'They stay'} where you put ${missing === 1 ? 'it' : 'them'}.`
      })
    if (doc.words.length === 0) throw new Say('I can’t hear anyone talking in this sequence, so there are no words to cut by. Captions and takes need some.', ['/music '])
  }

  // ---- Asking ----

  /** Does something for a thread with the checklist up, and says what came of it or went wrong. */
  async function working(t: Thread, first: string, note: string, work: () => Promise<void>): Promise<void> {
    if (busy) {
      say(t, { kind: 'reply', text: `I’m still working on ${busy.thread.name}. Ask me again when that’s done.` })
      return
    }
    busy = { thread: t, steps: [{ text: first, done: false }], percent: 2, note }
    t.next = []
    try {
      await work()
    } catch (err) {
      if (!(err instanceof Say)) console.error('[premiere]', err)
      say(t, { kind: 'reply', text: message(err) || 'That didn’t work.', error: !(err instanceof Say) })
      if (err instanceof Say) t.next = err.next
    } finally {
      busy = null
      keep()
    }
  }

  const KEEP_EDITING = 'Keep editing if you like. I’ll tell you here when it’s ready.'

  async function ask(asked: Asked, seq: PanelSequence | null, opts: { again?: boolean; agreed?: { quality: PlanQuality; most: number } } = {}): Promise<void> {
    if (!seq) return
    const t = threadOf(seq) ?? begin(seq)
    const words = asked.text.trim()
    if (!words) return
    const cmd = commandIn(words)
    if (!opts.again && !opts.agreed)
      say(t, { kind: 'you', text: words, ...(asked.picked && !cmd ? { picked: pickedSaid(asked.picked) } : {}) })
    t.waiting = null
    await working(t, 'Reading the sequence', KEEP_EDITING, async () => {
      if (cmd) await known(cmd.command, cmd.rest, t)
      else if (!(await deps.plan.ready()))
        throw new Say(
          'Asking in your own words takes Claude, and Cutalong has no Anthropic key yet. Add one in Cutalong, in Settings, under Claude. These need no key:',
          ['/takes', '/tighten', '/shorts', '/captions']
        )
      const version = await at(t, seq, asked, !!opts.again)
      if (version === null) return
      if (cmd) await command(t, seq, cmd, version, asked.picked)
      else await inWords(t, seq, words, asked.picked, version, opts.agreed)
    })
  }

  /** Refuses a command there is none of, and one that needs something said after it, before anything is read. */
  async function known(command: string, rest: string, t: Thread): Promise<void> {
    const doc = t.chat ? await docOf(t).catch(() => null) : null
    const brands = await deps.verbs.commands.brands()
    const brand = doc ? await deps.verbs.brandOf(doc) : brands.brands.find((b) => b.id === brands.default) ?? brands.brands[0]
    const presets = await deps.verbs.commands.presets(brand)
    const others = ['brand', 'length', 'all', 'music', 'reframe']
    if (!presets.some((p) => p.command === command) && !others.includes(command))
      throw new Say(`There’s no /${command} here. Say it in your own words, or try one of these:`, ['/takes', '/tighten', '/shorts', '/captions', '/all'])
    if (command === 'music' && !rest) throw new Say('Name the track after it: a song in your Music folder, or a file. /music off takes it out.', ['/music '])
    if (command === 'length' && !rest) throw new Say('Say how long after it, like /length 8 minutes or /length under 60 seconds.', ['/length '])
  }

  /**
   * The version of the edit the open sequence is, with the sequence read first where it is new here. Null when it was
   * changed in Premiere since it was read, which is asked about.
   */
  async function at(t: Thread, seq: PanelSequence, asked: Asked, again: boolean): Promise<number | null> {
    const now = await exported(seq)
    try {
      const made = t.made.find((m) => m.guid === seq.guid)
      const was = made ? made.digest : t.digest
      if (t.chat && !again && was !== null && was !== now.digest) {
        t.waiting = { ...asked, on: seq.guid }
        say(t, {
          kind: 'reply',
          text: `You’ve changed ${seq.name} since I last read it. I’ll read it again before I do anything else, so your changes stay.`,
          actions: [{ label: 'Read it again', event: { type: 'again' } }]
        })
        return null
      }
      if (!t.chat || again || was === null) {
        await read(t, seq, now.path, now.digest, now.text)
        return 1
      }
      // A cut being looked at, not yet in Premiere, is what is meant; else the sequence that is open.
      if (t.show && !t.show.open) return (await turned(t)).version
      if (t.show && made && t.flipped.length > 0 && t.show.version === made.version) return (await turned(t)).version
      return made ? made.version : 1
    } finally {
      await fs.rm(now.path, { force: true }).catch(() => undefined)
    }
  }

  /** The lines turned the other way made a version, and the version that is shown now. */
  async function turned(t: Thread): Promise<{ doc: EditDoc; version: number }> {
    const show = t.show as NonNullable<Thread['show']>
    if (t.flipped.length === 0) return { doc: await docOf(t), version: show.version }
    const flipped = new Set(t.flipped)
    const changed = await change(
      t,
      (d) => {
        const back = currentVersion(d).n === show.version ? d : restore(d, show.version)
        const ops = flipOps(back, show.version, flipped)
        const n = flipped.size
        const made = commit(back, ops, `${n} ${n === 1 ? 'line' : 'lines'} changed by hand in Premiere.`)
        return made.applied.length ? made.doc : null
      },
      (d) => `From Premiere: v${currentVersion(d).n}. ${currentVersion(d).summary}`
    )
    const doc = await inShots(t, changed)
    t.flipped = []
    t.show = { ...show, version: currentVersion(doc).n, open: false }
    return { doc, version: currentVersion(doc).n }
  }

  /** The edit put back to a version, when it has moved on from it. */
  async function backTo(t: Thread, version: number): Promise<EditDoc> {
    const doc = await docOf(t)
    if (currentVersion(doc).n === version) return doc
    return change(t, (d) => (currentVersion(d).n === version ? null : restore(d, version)), (d) => `From Premiere: ${currentVersion(d).summary}`)
  }

  const sequenceXml = async (doc: EditDoc): Promise<string> => {
    const path = doc.premiere?.xmlPath
    const text = path ? await fs.readFile(path, 'utf8').catch(() => null) : null
    if (!text) throw new Say('I can’t find the copy of your sequence I kept. Start over, and I’ll read it again.')
    return text
  }

  /** Keeps the room around each line to the shot it is in: past an edit point of theirs, it flashes the next one. */
  async function inShots(t: Thread, doc: EditDoc): Promise<EditDoc> {
    const seq = parseXmeml(await sequenceXml(doc)) as XmemlSequence
    const ops = padsToShots(currentCut(doc), doc.words, doc.sources, seq)
    if (ops.length === 0) return doc
    return change(
      t,
      (d) => amend(d, ops, '').doc,
      (d) => `From Premiere: v${currentVersion(d).n}. Its cuts stop at your own edit points.`
    )
  }

  /** Lets go of the pauses a whole sequence is covered with, so a command that cuts can cut them. */
  async function freed(t: Thread, doc: EditDoc): Promise<EditDoc> {
    if (timelineMoves(doc) !== null) return doc
    const seq = parseXmeml(await sequenceXml(doc)) as XmemlSequence
    const ops = readyToCut(doc, seq)
    if (ops.length === 0) return doc
    return change(
      t,
      (d) => commit(d, ops, 'Your sequence, with its pauses free to cut.').doc,
      (d) => `From Premiere: v${currentVersion(d).n}. ${currentVersion(d).summary}`
    )
  }

  /** Runs one of Cutalong's own commands on the edit, and gives back what it said. */
  async function runs(t: Thread, command: string, rest: string): Promise<CliAnswer> {
    const chat = await chatOf(t)
    let answer = await run(chat, { command, rest, base: null, wait: 540 }, (_stage, percent) => {
      if (busy && percent !== null) busy.percent = 90 + percent * 0.08
    })
    const id = answer.ok && answer.data && (answer.data as { done?: boolean }).done === false ? (answer.data as Pick<Job, 'id'> & { job: string }).job : null
    if (id) for (let more: CliAnswer | null = null; !more; ) if ((more = await deps.jobs.wait(id, 60_000, () => undefined))) answer = more
    await docOf(t)
    return answer
  }

  /** Whether a command leaves words or pauses out, rather than moving them or putting something on top. */
  async function cuts(command: string, doc: EditDoc): Promise<boolean> {
    if (command === 'length') return true
    const brand = await deps.verbs.brandOf(doc)
    const style = (await deps.verbs.commands.presets(brand)).find((p) => p.command === command)?.style
    return !!style && !!(style.takes || style.tighten || style.maxLengthSec)
  }

  async function command(
    t: Thread,
    seq: PanelSequence,
    cmd: { command: string; rest: string },
    version: number,
    picked: PanelPicked | null
  ): Promise<void> {
    // A command is one setting for the whole edit (how long a pause may be, the frame), so it can't stop at a few clips.
    const notes = picked ? [`That’s the whole sequence, not only what you picked: /${cmd.command} can’t do part of it. Your own words can.`] : []
    const [doing] = DOING[cmd.command] ?? [`Running /${cmd.command}`]
    step(doing)
    if (busy) busy.percent = 90
    let doc = await backTo(t, version)
    const from = currentVersion(doc).n
    if (await cuts(cmd.command, doc)) doc = await freed(t, doc)
    const answer = await runs(t, cmd.command, cmd.rest)
    // Nothing more to leave out once the pauses went: that is the cut. (Opening on another line leaves nothing out.)
    if (!answer.ok && LEAVES_OUT.has(cmd.command) && playsOtherwise(doc, from, currentVersion(doc).n)) {
      await answered(t, seq, doc, from, cmd.command, { notes })
      return
    }
    if (!answer.ok) throw new Say(ALREADY[cmd.command] ?? (withoutCommands(answer.message) || 'That changes nothing here.'), suggestions(t, doc))
    // A frame narrower than the sequence follows the speaker, where they can be found; else it keeps the middle.
    doc = await docOf(t)
    if (cmd.command === 'shorts' && !doc.sources[0]?.subject) {
      step(DOING.reframe[0])
      await runs(t, 'reframe', '').catch(() => undefined)
      doc = await docOf(t)
    }
    await answered(t, seq, doc, from, cmd.command, { notes })
  }

  /** What was asked in the person's own words: priced where it costs enough to ask, then planned and carried out. */
  async function inWords(
    t: Thread,
    seq: PanelSequence,
    words: string,
    picked: PanelPicked | null,
    version: number,
    agreed?: { quality: PlanQuality; most: number }
  ): Promise<void> {
    step('Working out the edit')
    if (busy) busy.percent = 90
    let doc = await backTo(t, version)
    const from = currentVersion(doc).n
    const held = picked ? beatsIn(t, doc, seq, picked) : null
    const brand = await deps.verbs.brandOf(doc)
    const req: PlanAsk = {
      doc,
      request: [held ? `${words}\n(This is about what they have picked in Premiere, beats ${held.join(', ')}, and nothing outside it.)` : words, FOR_PREMIERE].join('\n'),
      notes: [],
      commands: (await deps.verbs.commands.presets(brand)).map((p) => ({ command: p.command, summary: p.summary })),
      chat: t.items
        .slice(0, -1)
        .slice(-6)
        .map((i) => ({ role: i.kind === 'you' ? ('user' as const) : ('assistant' as const), text: i.text }))
    }
    const quote = agreed ? null : await deps.plan.quote(req)
    if (quote?.ask) {
      const { text, aside } = quoteLines(quote)
      t.waiting = { text: words, picked, on: seq.guid }
      say(t, {
        kind: 'reply',
        text,
        aside,
        actions: [
          { label: `${quote.change ? 'Go ahead' : 'Edit it'} · ${money(quote.about)}`, event: { type: 'agree', quality: quote.quality, most: quote.most } },
          ...(quote.quick ? [{ label: `Quick instead · ${money(quote.quick.about)}`, event: { type: 'agree' as const, quality: 'quick', most: quote.quick.most } }] : [])
        ]
      })
      return
    }
    const terms = agreed ?? (quote ? { quality: quote.quality, most: quote.most } : undefined)
    const r = await deps.plan.edit({ ...req, ...(terms ? { agreed: terms } : {}) }, (stage) => restage(stage))
    if (!r.ok) throw new Say(r.message)
    const notes: string[] = []
    const { never } = await deps.verbs.learned(brand)
    const cutouts = await deps.verbs.cutouts()
    for (const s of r.steps) {
      if ('command' in s) {
        const c = asCommand(s.command)
        if (!c) {
          if (s.command.op !== 'run' || s.command.command !== 'premiere') notes.push('One part of that is done in Cutalong itself, so I left it out here.')
          continue
        }
        doc = await docOf(t)
        if (await cuts(c.command, doc)) await freed(t, doc)
        const a = await runs(t, c.command, c.rest)
        if (!a.ok) notes.push(withoutCommands(a.message))
        continue
      }
      let ops = s.ops as Op[]
      if (held) {
        const now = await docOf(t)
        ops = opsInside(currentCut(now), ops, held, { words: now.words, sources: now.sources, assets: now.assets }).inside
      }
      // A pause asked to be cut is the sequence's to give up first.
      if (ops.some((o) => o.op === 'tighten' && o.set)) await freed(t, await docOf(t))
      if (ops.length === 0) continue
      await change(
        t,
        (d) => versionOf(d, ops, { never, hideJumps: deps.verbs.hideJumps(), cutouts, fallback: r.summary || 'Changed as you asked.' })?.next ?? null,
        (d) => `From Premiere: v${currentVersion(d).n}. ${currentVersion(d).summary}`
      )
    }
    doc = await docOf(t)
    const cost = r.cost !== undefined ? `It cost ${money(r.cost)}.` : ''
    const unchanged = currentVersion(doc).n === from
    if (unchanged) {
      const text = [r.question?.text || r.reply || 'That changes nothing here.', ...new Set(notes)].filter(Boolean).join(' ')
      say(t, {
        kind: 'reply',
        text,
        ...(cost ? { aside: cost } : {}),
        ...(r.question?.options.length ? { actions: r.question.options.slice(0, 3).map((o) => ({ label: o, event: { type: 'ask' as const, text: o } })) } : {})
      })
      return
    }
    await answered(t, seq, doc, from, null, { lead: r.reply || r.summary, notes: [...new Set(notes), r.question?.text ?? ''].filter(Boolean), aside: cost })
  }

  /** A plan's command step as one the panel runs, or null for one only Cutalong's window has. */
  function asCommand(c: PlannedCommand): { command: string; rest: string } | null {
    if (c.op === 'run') return c.command === 'premiere' || c.command === 'export' ? null : { command: c.command.replace(/^\//, ''), rest: c.rest }
    if (c.op === 'length') {
      const part = (sec: number): string => `${Math.round(sec)} seconds`
      const rest = c.targetSec > 0 ? part(c.targetSec) : c.under && c.maxSec > 0 ? `under ${part(c.maxSec)}` : c.maxSec > 0 ? `${Math.round(c.minSec)} to ${part(c.maxSec)}` : c.intro ? 'no intro' : ''
      return rest ? { command: 'length', rest } : null
    }
    if (c.op === 'music-track') return c.find ? { command: 'music', rest: c.find } : null
    if (c.op === 'brand') return { command: 'brand', rest: c.name }
    return null
  }

  /** The beats of the edit under what is picked on the open sequence. */
  function beatsIn(t: Thread, doc: EditDoc, seq: PanelSequence, picked: PanelPicked): string[] | null {
    const made = t.made.find((m) => m.guid === seq.guid)
    const shown = made ? doc.versions.find((v) => v.n === made.version)?.cut : doc.versions[0].cut
    if (!shown) return null
    const words = new Set(
      resolveCut(shown, doc.words, doc.sources)
        .words.filter((w) => (w.outStart + w.outEnd) / 2 > picked.from && (w.outStart + w.outEnd) / 2 < picked.to)
        .map((w) => w.id)
    )
    const now = resolveCut(currentCut(doc), doc.words, doc.sources)
    const beats = [...new Set(now.words.filter((w) => words.has(w.id)).map((w) => w.beat))]
    return beats.length ? beats : null
  }

  /**
   * What an ask came to: a change to which words play is shown as the script first, to look over; anything that goes
   * on top opens in Premiere at once. What Cutalong would only draw itself makes no sequence, and says so.
   */
  async function answered(
    t: Thread,
    seq: PanelSequence,
    doc: EditDoc,
    from: number,
    command: string | null,
    told: { lead?: string; notes?: string[]; aside?: string } = {}
  ): Promise<void> {
    const n = currentVersion(doc).n
    if (playsOtherwise(doc, from, n)) doc = await inShots(t, doc)
    const pending = t.show && !t.show.open ? t.show : null
    const before = pending ? pending.before : from
    const reply = (...parts: string[]): void =>
      say(t, { kind: 'reply', text: [...parts, ...(told.notes ?? [])].filter(Boolean).join(' '), ...(told.aside ? { aside: told.aside } : {}) })
    t.flipped = []
    const xml = await sequenceXml(doc)
    const then = await deps.slice({ ...doc, versions: doc.versions.filter((v) => v.n <= from) }, xml, seq.name)
    const now = await deps.slice(doc, xml, seq.name)
    const top = onTop(doc, from, then, now, t.items.map((i) => i.text))
    if (playsOtherwise(doc, from, n)) {
      t.show = { version: n, before, command, open: false }
      const maybes = command === 'takes' ? maybesSaid(doc, n, planTakes(doc).offers) : ''
      reply(cutReply(doc, before, n, command, told.lead), maybes, ...(told.lead ? [] : top), top.length ? left(now, then) : '')
      return
    }
    if (sequenceSignature(then.xml) === sequenceSignature(now.xml)) {
      const only = now.leftOut.filter((x) => !then.leftOut.includes(x))
      const song = command === 'all' && !currentCut(doc).music ? 'Name a song after /music, and I’ll put it under the whole cut.' : ''
      reply(
        only.length
          ? `That only adds what Cutalong draws itself, which can’t go into Premiere: ${listed(only)}. It’s on the edit in Cutalong.`
          : 'That changes nothing here.',
        song
      )
      if (pending) t.show = { ...pending, version: n }
      t.next = suggestions(t, doc)
      return
    }
    // Put on top of a cut still being looked at: it waits there with it.
    if (pending) {
      t.show = { ...pending, version: n }
      reply(...(told.lead ? [told.lead] : top), 'It goes in when you make the cut.', left(now, then))
      return
    }
    t.show = { version: n, before, command, open: false }
    const { made } = await opened(t, seq, doc)
    reply(...(told.lead ? [told.lead] : top), `It’s a new sequence, ${made.name}.`, left(now, then))
    t.next = suggestions(t, doc)
  }

  /** What is on top of the cut that was not before, each in a sentence. */
  function onTop(doc: EditDoc, from: number, then: Sliced, now: Sliced, said: string[]): string[] {
    const cut = currentCut(doc)
    const was = doc.versions.find((v) => v.n === from)?.cut ?? cut
    const other = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)
    const parts: string[] = []
    if (now.width !== then.width || now.height !== then.height) {
      const shape = now.height > now.width ? 'vertical' : now.height === now.width ? 'square' : 'wide'
      const follows = doc.sources.some((s) => s.subject?.x.some((x) => x !== null))
      parts.push(`It’s ${shape}, ${now.width} by ${now.height}${shape === 'wide' ? '' : follows ? ', and keeps you in the frame' : ', and keeps the middle of the picture'}.`)
    }
    if (now.captions > 0 && (then.captions === 0 || other(cut.captions, was.captions))) {
      const per = cut.captions.wordsPerScreen
      parts.push(
        `Captions are on, ${per === 1 ? 'one word' : `${['', '', 'two', 'three', 'four', 'five', 'six'][per] ?? per} words`} at a time.${
          said.some((x) => x.includes(AS_TEXT)) ? '' : ` ${AS_TEXT}, so you can retype or restyle any of them.`
        }`
      )
    } else if (then.captions > 0 && now.captions === 0) parts.push('The captions are off.')
    if (now.music && other(cut.music, was.music)) parts.push(`${cut.music ? `${basename(cut.music.path).replace(/\.\w+$/, '')} is` : 'The music is'} on a track of its own, kept under your voice.`)
    else if (then.music && !now.music) parts.push('The music is out.')
    const sounds = now.sounds - then.sounds
    if (sounds > 0) parts.push(`${sounds === 1 ? 'One sound effect is' : `${sounds} sound effects are`} on tracks below yours.`)
    const cutaways = now.cutaways - then.cutaways
    if (cutaways > 0) parts.push(`${cutaways === 1 ? 'One cutaway is' : `${cutaways} cutaways are`} above your footage.`)
    return parts
  }

  /** What stays in Cutalong, in a sentence. */
  const left = (s: Sliced, before: Sliced | null = null): string => {
    const out = s.leftOut.filter((x) => !before?.leftOut.includes(x))
    return out.length ? `Not in it, as Cutalong draws ${out.length === 1 ? 'it' : 'them'} itself: ${listed(out)}.` : ''
  }

  const suggestions = (t: Thread, doc: EditDoc): string[] => {
    const cut = currentCut(doc)
    return [
      ...(t.show || timelineMoves(doc) !== null ? [] : ['/takes']),
      ...(cut.captions.on ? [] : ['/captions']),
      ...(cut.music ? [] : ['/music ']),
      ...(cut.aspect === 'vertical' || cut.aspect === 'square' ? [] : ['/shorts'])
    ].slice(0, 3)
  }

  // ---- Into Premiere ----

  /** The version shown, opened in Premiere as a sequence of its own. */
  async function opened(t: Thread, seq: PanelSequence, doc: EditDoc): Promise<{ made: Made; sliced: Sliced }> {
    step('Opening it in Premiere')
    if (busy) busy.percent = 96
    const version = currentVersion(doc).n
    const base = t.name.replace(/ v\d+$/, '')
    const name = freeName(base, [...names, seq.name, ...t.made.map((m) => m.name)])
    const sliced = await deps.slice(doc, await sequenceXml(doc), name)
    const dir = join(deps.dir, 'passing')
    await fs.mkdir(dir, { recursive: true })
    const path = join(dir, `${fileName(name)}.xml`)
    const back = join(dir, `${randomUUID()}.xml`)
    await fs.writeFile(path, sliced.xml)
    try {
      const done = await inPremiere({ kind: 'import', path, name, back })
      if (!done.ok || !done.guid) throw new Say(done.message || 'Premiere didn’t take the new sequence in. Nothing in your project changed.')
      if (done.names) names = done.names
      // This chat's from the moment it is open: Premiere shows it already, and the panel would find no chat for it.
      const made: Made = { guid: done.guid, name, version, digest: null }
      t.made.push(made)
      // As Premiere has it now, so a change made to it there is noticed.
      const signature = await fs.readFile(back, 'utf8').then(sequenceSignature, () => null)
      if (signature !== null) made.digest = hash(signature)
      if (t.show) t.show.open = true
      return { made, sliced }
    } finally {
      await fs.rm(path, { force: true }).catch(() => undefined)
      await fs.rm(back, { force: true }).catch(() => undefined)
    }
  }

  async function make(seq: PanelSequence | null): Promise<void> {
    const t = threadOf(seq)
    if (!t || !seq || !t.show) return
    await working(t, 'Checking the sequence', 'This takes a few seconds.', async () => {
      // The sequence may have been worked on while the script was looked over.
      const shown = t.made.find((m) => m.guid === seq.guid)
      const now = await exported(seq)
      await fs.rm(now.path, { force: true }).catch(() => undefined)
      const was = shown ? shown.digest : t.digest
      if (was !== null && was !== now.digest) {
        const asked = lastAsked(t)
        t.waiting = asked && { ...asked, on: seq.guid }
        throw changedSay(seq.name)
      }
      const { doc, version } = await turned(t)
      const at = currentVersion(doc).n === version ? doc : await backTo(t, version)
      const { made, sliced } = await opened(t, seq, at)
      const clips = `It’s ${sliced.clips} ${sliced.clips === 1 ? 'clip' : 'clips'} from your own files, so you can trim and grade them as usual.`
      const extra = sliced.captions > 0 && !t.items.some((i) => i.text.includes(AS_TEXT)) ? 'The captions are Premiere text on a track of their own.' : ''
      const bed = sliced.beds > 0 ? 'Your music plays straight on under it.' : ''
      say(t, { kind: 'reply', text: [`The cut is open in Premiere as a new sequence, ${made.name}.`, clips, bed, extra, left(sliced)].filter(Boolean).join(' ') })
      t.next = suggestions(t, at)
    })
    if (t.waiting && t.items[t.items.length - 1]?.kind === 'reply') {
      const item = t.items[t.items.length - 1] as Extract<PanelItem, { kind: 'reply' }>
      item.actions = [{ label: 'Read it again', event: { type: 'again' } }]
      item.error = false
    }
  }

  const changedSay = (name: string): Say =>
    new Say(`You’ve changed ${name} since I last read it. I’ll read it again before I cut it, so your changes stay.`)

  const lastAsked = (t: Thread): Asked | null => {
    const you = [...t.items].reverse().find((i) => i.kind === 'you')
    return you ? { text: you.text, picked: null } : null
  }

  // ---- What the person does ----

  const begin = (seq: PanelSequence): Thread => {
    const t: Thread = { guid: seq.guid, name: seq.name, chat: null, digest: null, made: [], items: [], show: null, flipped: [], next: [], waiting: null }
    threads.push(t)
    if (threads.length > KEPT_THREADS) threads = threads.slice(-KEPT_THREADS)
    return t
  }

  async function handle(e: PanelEvent, seq: PanelSequence | null): Promise<void> {
    const t = threadOf(seq)
    if (e.type === 'ask') return ask({ text: e.text, picked: e.picked ?? null }, seq)
    if (!t || !seq) return
    if (e.type === 'again' || e.type === 'agree') {
      const asked = t.waiting
      if (!asked || busy || asked.on !== seq.guid) return
      stripActions(t)
      return ask(asked, seq, e.type === 'again' ? { again: true } : { agreed: { quality: planQualityOf(e.quality), most: e.most } })
    }
    if (e.type === 'make') return make(seq)
    if (e.type === 'reset') {
      if (busy?.thread === t) return
      threads = threads.filter((x) => x !== t)
      keep()
      return
    }
    if (busy?.thread === t || !t.show) return
    if (e.type === 'flip') {
      t.flipped = t.flipped.includes(e.id) ? t.flipped.filter((x) => x !== e.id) : [...t.flipped, e.id]
      keep()
      return
    }
    if (e.type === 'line') {
      const doc = await docOf(t, false)
      const line = panelLines(doc, t.show.version).find((l) => l.id === e.id)
      if (!line) return
      const made = t.made.find((m) => m.guid === seq.guid)
      // On the sequence that is open: the one that was read has every line, one made from it those it kept.
      const at = made
        ? line.words.map((w) => playedWords(doc, doc.versions.find((v) => v.n === made.version)?.cut ?? currentCut(doc)).get(w)).find((x) => x !== undefined)
        : doc.words.find((w) => w.id === line.words[0])?.startSec
      if (at !== undefined) void inPremiere({ kind: 'seek', guid: seq.guid, seconds: Math.max(0, at) })
    }
  }

  const stripActions = (t: Thread): void => {
    t.items = t.items.map((i) => (i.kind === 'reply' && i.actions ? { ...i, actions: undefined } : i))
  }

  // ---- What is shown ----

  const scripts = new Map<string, { key: string; script: PanelView['script'] }>()
  async function scriptOf(t: Thread): Promise<PanelView['script']> {
    if (!t.show || !t.chat) return null
    const key = `${t.show.version}|${t.flipped.join(',')}`
    const had = scripts.get(t.chat.path)
    if (had?.key === key) return had.script
    const doc = await docOf(t, false).catch(() => null)
    if (!doc) return null
    const flipped = new Set(t.flipped)
    const script = {
      lines: panelLines(doc, t.show.version, flipped).map(({ id, parts, cut }) => ({ id, parts, cut })),
      runs: clockOf(runsFor(doc, t.show.version, flipped))
    }
    scripts.set(t.chat.path, { key, script })
    return script
  }

  async function view(): Promise<PanelView> {
    const t = threadOf(sequence)
    const head = sequence ? { name: sequence.name, length: clockOf(sequence.seconds) } : null
    const blank: PanelView = { sequence: head, items: [], work: null, script: null, foot: null, next: [], placeholder: 'Say what you want, or type /' }
    if (!t) return blank
    const mine = busy?.thread === t ? busy : null
    // A question is about one sequence, and can be answered only with that one open.
    const asking = !!t.waiting && t.waiting.on === sequence?.guid
    const items = t.items.map((i, k) => (i.kind === 'reply' && i.actions && (k < t.items.length - 1 || mine || !asking) ? { ...i, actions: undefined } : i))
    if (mine) return { ...blank, items, work: { steps: mine.steps, percent: mine.percent, note: mine.note } }
    const script = asking ? null : await scriptOf(t)
    const changed = !!t.show && (!t.show.open || t.flipped.length > 0)
    return {
      ...blank,
      items,
      script,
      foot:
        script && changed
          ? {
              label: t.made.length > 0 ? 'Update the cut' : 'Make the cut',
              note: t.made.length > 0 ? `Runs ${script.runs}. Opens as a new sequence, and the last one stays.` : 'Opens as a new sequence, next to this one.',
              event: { type: 'make' }
            }
          : null,
      next: asking || (script && changed) ? [] : t.next,
      placeholder: t.items.length ? 'Say what to change, or type /' : blank.placeholder
    }
  }

  return {
    async call(req) {
      await loaded
      if (req.protocol !== PANEL_PROTOCOL)
        return {
          view: {
            sequence: null,
            items: [{ kind: 'reply', text: 'Cutalong was updated while Premiere was open. Close Premiere and open it again, and this panel will match it.' }],
            work: null,
            script: null,
            foot: null,
            next: [],
            placeholder: ''
          },
          rev: 1,
          jobs: [],
          wait: 10_000
        }
      if (req.session !== session) {
        gone()
        session = req.session
        batch = -1
      }
      sequence = req.sequence
      for (const d of req.done) {
        const w = waiting.get(d.id)
        waiting.delete(d.id)
        w?.done(d)
      }
      if (req.batch > batch) {
        batch = req.batch
        const seq = sequence
        const done = req.events.map((e) =>
          handle(e, seq).catch((err) => {
            console.error('[premiere]', err)
            const t = threadOf(seq)
            if (t) say(t, { kind: 'reply', text: message(err), error: !(err instanceof Say) })
          })
        )
        // What is quick, a line cut or clicked, is in this answer; what takes longer shows as it goes.
        if (done.length) await Promise.race([Promise.all(done), new Promise((r) => setTimeout(r, 120))])
      }
      // Anything let go of by what just came back gets to say what it wants next.
      if (req.done.length) await new Promise((r) => setTimeout(r, 15))
      const now = await view()
      const text = JSON.stringify(now)
      if (text !== last) {
        last = text
        rev++
      }
      const jobs = [...waiting.values()].map((w) => w.job)
      // The playhead is only sent: nothing waits on where it went.
      for (const j of jobs) if (j.kind === 'seek') waiting.delete(j.id)
      return { view: req.rev === rev ? null : now, rev, jobs, wait: busy ? WAIT_BUSY : WAIT_IDLE }
    }
  }
}

/** "Interview v1", or the next number that nothing in the project has. */
export function freeName(base: string, taken: string[]): string {
  const has = new Set(taken.map((n) => n.toLowerCase()))
  for (let n = 1; ; n++) if (!has.has(`${base} v${n}`.toLowerCase())) return `${base} v${n}`
}

const fileName = (name: string): string => name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 80) || 'Sequence'

const listed = (parts: string[]): string =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`

/** "2 clips, 0:04 to 0:07", as the bubble says what was picked. */
export const pickedSaid = (p: PanelPicked): string => `${p.clips} ${p.clips === 1 ? 'clip' : 'clips'}, ${clockOf(p.from)} to ${clockOf(p.to)}`

/** A step as it is said once it is done. */
function past(text: string): string {
  const named = Object.values(DOING).find(([now]) => now === text)
  if (named) return named[1]
  return text
    .replace(/^Reading /, 'Read ')
    .replace(/^Checking /, 'Checked ')
    .replace(/^Making /, 'Made ')
    .replace(/^Listening /, 'Listened ')
    .replace(/^Working out /, 'Worked out ')
    .replace(/^Thinking.*/, 'Worked out the edit')
    .replace(/^Opening /, 'Opened ')
    .replace(/^Running /, 'Ran ')
    .replace(/^Downloading (.*), which does the listening$/, 'Downloaded $1')
}
