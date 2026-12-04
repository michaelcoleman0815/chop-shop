import { randomUUID } from 'crypto'
import {
  currentCut,
  currentVersion,
  openNotes,
  resolveCut,
  restore,
  undoTarget,
  type EditDoc,
  type Op
} from '../shared/edit'
import { plainIds } from '../shared/edit/plain'
import { anchorTime, timelineFor } from '../shared/motion'
import { isPlanCommand } from '../shared/plan/commands'
import { versionOf } from '../shared/plan/version'
import { withOwnSounds, type OwnSound } from '../shared/sounds'
import { withDoc } from '../shared/clipping'
import { neverForPlanner, neverLeftOut, type NeverItem } from '../shared/never'
import { brandInSentence } from '../shared/brands'
import type { Brand } from '../shared/brand'
import type { ChatMessage, Project, ProjectSummary } from '../shared/types'
import { EXIT, refuse, type CliAnswer, type CliFile, type CliRequest } from '../shared/cli/protocol'
import { plannerSections, readOps, renderRequest, renderTranscript, type Plan, type PlannerOp } from './planner-prompt'
import { isDesign, type DesignOp } from './plan-design'
import { looksAt, piecesOf } from './plan-critic'
import { clock, type Still } from './plan-frames'
import type { dryRun as DryRun, LeftOutOp } from './planner'
import { cliJobs, type Job, type Jobs } from './cli-jobs'

/**
 * What Claude Code can ask of Cutalong through the `cutalong` command
 * (src/cli, main/control.ts): read an edit as the in-app planner reads it,
 * write changes to it in the planner's own ops, look at it, and step back.
 * Claude Code writes the ops itself, so nothing here calls Claude or costs
 * anything. A change is made the way the window makes one (shared/plan/version)
 * and kept by whoever holds the chat: the window when it is open there, else
 * its file, so neither writes over the other.
 */

/** The window's side of a change (main/cli-bridge, answered by the renderer's cli-requests). */
export interface CliWindow {
  /** The chat open in the window, if any. */
  open(): Promise<{ path: string; name: string } | null>
  /**
   * Takes a chat to change: open in the window, its edit as it is there and why it can't be changed now, if it
   * can't; not open, held from being opened until released.
   */
  take(path: string): Promise<{ open: true; doc: EditDoc | null; busy: string | null; clip: boolean } | { open: false }>
  /** The window keeps the new edit and says so in the chat, if its edit is still the one taken. Null, or why not. */
  put(path: string, doc: EditDoc, line: string): Promise<string | null>
  release(path: string): Promise<void>
  /** Shows the chat in the window. */
  show(path: string): Promise<string | null>
  /** A chat's file changed without the window: its list is read again. */
  changed(path: string): void
}

export interface VerbDeps {
  version: string
  /** An update downloaded and waiting for Cutalong to restart. */
  updateWaiting: () => boolean
  recent: () => Promise<ProjectSummary[]>
  /** A chat read from its file. */
  peek: (path: string) => Promise<Project>
  /** A chat changed in its file's turn (projects.changeInFile). */
  change: (path: string, fn: (p: Project) => Project | null) => Promise<Project | null>
  window: CliWindow
  /** The brand an edit is in, as an export or a plan of it is. */
  brandOf: (doc: EditDoc) => Promise<Brand>
  /** What this brand has learned and never does, for the planner's request. */
  learned: (brand: Brand) => Promise<{ preferences: string[]; never: NeverItem[]; habits: string[] }>
  sounds: () => Promise<OwnSound[]>
  hideJumps: () => boolean
  cutouts: () => Promise<{ person: boolean; objects: boolean }>
  realIcons: <T>(ops: T[]) => Promise<T[]>
  dryRun: typeof DryRun
  stills: (doc: EditDoc, looks: { label: string; at: number }[], brand: Brand | null) => Promise<(Still | null)[]>
  /** The app's own export of an edit (cut-work renderEdit on the Mac's host); Claude writes the upload kit only when asked. */
  exportEdit: (
    doc: EditDoc,
    opts: { quality: 'preview' | 'final'; uploadKit: boolean },
    report: (stage: string, percent: number) => void
  ) => Promise<Exported | { ok: false; message: string }>
  /** Exports and other long work, kept between commands; made fresh when not given. */
  jobs?: Jobs
}

/** What an export made. */
export interface Exported {
  ok: true
  outputPath: string
  width: number
  height: number
  durationSec: number
  creditsPath: string | null
  chaptersPath: string | null
  /** An upload kit was written beside it. */
  upload: boolean
}

type Progress = (stage: string, percent: number | null) => void

/** The verbs, by name; each answers in words for Claude to read and, with --json, data a script can use. */
export function cliVerbs(deps: VerbDeps): (req: CliRequest, progress: Progress) => Promise<CliAnswer> {
  const jobs = deps.jobs ?? cliJobs()
  const verbs: Record<string, (args: Record<string, unknown>, progress: Progress) => Promise<CliAnswer>> = {
    status: () => status(deps),
    projects: () => projects(deps),
    show: (a) => withChat(deps, a, (chat) => show(deps, chat)),
    docs: async (a) => docs(text(a.topic)),
    apply: (a, p) => withChat(deps, a, (chat) => apply(deps, chat, a, p)),
    look: (a, p) => withChat(deps, a, (chat) => look(deps, chat, a, p)),
    undo: (a) => withChat(deps, a, (chat) => undo(deps, chat, a)),
    history: (a) => withChat(deps, a, (chat) => history(deps, chat)),
    export: (a, p) => withChat(deps, a, (chat) => exportChat(deps, jobs, chat, a, p)),
    wait: (a, p) => waitFor(jobs, a, p),
    jobs: async () => jobsNow(jobs),
    open: (a) => withChat(deps, a, async (chat) => {
      const why = await deps.window.show(chat.path)
      return why ? refuse(why) : { ok: true, text: `“${chat.name}” is open in Cutalong.` }
    })
  }
  return async (req, progress) => {
    const verb = verbs[req.verb]
    if (!verb) return refuse(`There is no “${req.verb}”. Try: ${Object.keys(verbs).join(', ')}.`, EXIT.usage)
    return verb(req.args, progress)
  }
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
/** A running time as the app says one: 0:52, 12:04. */
const runtime = (sec: number): string => {
  const total = Math.max(0, Math.round(sec))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}

// ---------- Chats ----------

/** A chat by its name, its id, its file, or the start of its name, when only one starts that way. */
export function findChat(chats: ProjectSummary[], asked: string): ProjectSummary | string {
  const q = asked.trim()
  if (!q) return 'Name the chat: its name, as `cutalong projects` lists it, or its file.'
  const lower = q.toLowerCase()
  const exact = chats.filter((c) => c.path === q || c.id === q || c.name.toLowerCase() === lower)
  if (exact.length === 1) return exact[0]
  const starts = (exact.length ? exact : chats).filter((c) => c.name.toLowerCase().startsWith(lower))
  if (starts.length === 1) return starts[0]
  if (starts.length > 1)
    return `More than one chat is called that: ${starts
      .slice(0, 5)
      .map((c) => `“${c.name}” (${c.path})`)
      .join(', ')}. Give its file instead.`
  return `There is no chat called “${q}”. \`cutalong projects\` lists them.`
}

async function withChat(
  deps: VerbDeps,
  args: Record<string, unknown>,
  then: (chat: ProjectSummary) => Promise<CliAnswer>
): Promise<CliAnswer> {
  const found = findChat(await chats(deps), text(args.chat))
  return typeof found === 'string' ? refuse(found, text(args.chat) ? EXIT.refused : EXIT.usage) : then(found)
}

/** The person's chats with an edit in them, newest first. */
const chats = async (deps: VerbDeps): Promise<ProjectSummary[]> => (await deps.recent()).filter((c) => c.mode === 'cut')

/**
 * A chat's edit as it is now: the window's while it is open there, else its file's. With one of its clips open in
 * the window, or the window between chats, the file holds the chat's own edit as it was last kept.
 */
async function editOf(deps: VerbDeps, chat: ProjectSummary): Promise<{ doc: EditDoc | null; project: Project | null }> {
  const open = await deps.window.open()
  if (open?.path === chat.path) {
    const taken = await deps.window.take(chat.path)
    if (taken.open && taken.doc && !taken.clip) return { doc: taken.doc, project: null }
    // Closed meanwhile: the hold the window put on it is let go at once, as nothing here writes.
    if (!taken.open) await deps.window.release(chat.path).catch(() => undefined)
  }
  const project = await deps.peek(chat.path)
  return { doc: project.edit ?? null, project }
}

const NO_EDIT = 'This chat has no edit yet: footage goes in through Cutalong first.'

// ---------- status, projects, docs ----------

async function status(deps: VerbDeps): Promise<CliAnswer> {
  const open = await deps.window.open()
  const waiting = deps.updateWaiting()
  const lines = [
    `Cutalong ${deps.version} is running.`,
    open ? `Open in the window: “${open.name}”.` : 'No chat is open in the window.',
    ...(waiting ? ['An update is downloaded and goes in when Cutalong restarts.'] : [])
  ]
  return { ok: true, text: lines.join('\n'), data: { version: deps.version, open, updateWaiting: waiting } }
}

async function projects(deps: VerbDeps): Promise<CliAnswer> {
  const list = await chats(deps)
  if (list.length === 0) return { ok: true, text: 'There are no chats yet. Start one in Cutalong with some footage.', data: [] }
  const rows = list.map((c) => `${c.name}\t${c.openedAt.slice(0, 10)}\t${c.path}`)
  return {
    ok: true,
    text: ['name\topened\tfile', ...rows].join('\n'),
    data: list.map((c) => ({ name: c.name, id: c.id, path: c.path, openedAt: c.openedAt }))
  }
}

export function docs(topic: string): CliAnswer {
  const sections = plannerSections()
  const list = (): string =>
    [
      'Topics (`cutalong docs <topic>`); read edit and operations before writing ops:',
      ...sections.map((s) => `  ${s.topic.padEnd(28)} ${s.title}`),
      '  all                          every topic above'
    ].join('\n')
  if (!topic) return { ok: true, text: list(), data: sections.map((s) => s.topic) }
  if (topic === 'all') return { ok: true, text: sections.map((s) => s.text).join('\n\n') }
  const lower = topic.toLowerCase()
  const hit = sections.find((s) => s.topic === lower) ?? sections.find((s) => s.topic.startsWith(lower))
  return hit ? { ok: true, text: hit.text } : refuse(`There is no topic “${topic}”.\n${list()}`, EXIT.usage)
}

// ---------- show ----------

/** The edit as the in-app planner reads it, ids and all, headed with the version to write changes against. */
async function show(deps: VerbDeps, chat: ProjectSummary): Promise<CliAnswer> {
  const { doc } = await editOf(deps, chat)
  if (!doc) return refuse(NO_EDIT)
  const brand = await deps.brandOf(doc)
  const learned = await deps.learned(brand)
  const sounds = await deps.sounds()
  const n = currentVersion(doc).n
  const cut = currentCut(doc)
  const notes = openNotes(doc)
  const head = [
    `“${chat.name}”, version ${n}. Write changes with \`cutalong apply "${chat.name}" <ops.json> --base ${n}\`.`,
    'Word times are in the recording; beat times are in the cut, to the second.',
    jumpsLine(cut.punchJumps, deps.hideJumps())
  ]
    .filter(Boolean)
    .join('\n')
  // The planner's request ends by asking it to carry out the notes; here there is no planner to ask.
  const request = renderRequest(
    doc,
    '',
    notes,
    brand.voice,
    learned.preferences,
    brand.logos.map((l) => l.name),
    neverForPlanner(learned.never),
    { habits: learned.habits, sounds }
  ).replace(/\n?Carry out the notes\.$/, '')
  const ruled = brand.voice.trim() || learned.preferences.length || learned.never.length || learned.habits.length
  const none = [notes.length ? '' : 'No notes are waiting in this chat.', ruled ? '' : 'Its brand has no rules or preferences yet.'].filter(Boolean)
  return { ok: true, text: [head, renderTranscript(doc), request, ...(none.length ? [none.join(' ')] : [])].join('\n\n'), data: { version: n } }
}

/** What happens to jump cuts (shared/edit/jumps), which no op Claude Code writes asks for. */
export function jumpsLine(punchJumps: boolean | undefined, hideJumps: boolean): string {
  const off = 'To leave them as they are, add `{"op":"punch-jumps","on":false}` to the ops.'
  if (punchJumps === true) return `Its jump cuts punch in, wide and close in turn, as the person’s Settings say. ${off}`
  if (punchJumps === undefined && hideJumps) return `A change that makes jump cuts will punch in on them, wide and close in turn, as the person’s Settings say. ${off}`
  return ''
}

// ---------- apply ----------

/** Why each of Cutalong's commands is left to its own verb, or to the window. */
const COMMAND_INSTEAD: Record<string, string> = {
  undo: 'Use `cutalong undo`.',
  export: 'Use `cutalong export`.'
}

interface Problem {
  at: number
  op: string
  reason: string
}

const problemLines = (problems: Problem[]): string[] =>
  problems.length
    ? ['Left out:', ...problems.sort((a, b) => a.at - b.at).map((p) => `  op ${p.at} (${p.op}): ${p.reason}`)]
    : []

/**
 * Ops written as the planner writes them (`cutalong docs operations`), made into a version of the edit at
 * `--base`, the way the window makes one: the brand's never list kept, jump cuts punched in as Settings say
 * (unless a punch-jumps op among them says otherwise), each op tried in turn and the ones that don't fit named
 * with why.
 */
async function apply(deps: VerbDeps, chat: ProjectSummary, args: Record<string, unknown>, progress: Progress): Promise<CliAnswer> {
  const given = args.ops
  const raw = Array.isArray(given) ? given : given && typeof given === 'object' ? (given as { ops?: unknown }).ops : null
  if (!Array.isArray(raw) || raw.length === 0) return refuse('Give the ops as a JSON list, or {"ops": [...]}.', EXIT.usage)
  const base = num(args.base)
  if (base === null) return refuse('Say which version the ops were written against: --base <n>, from `cutalong show`.', EXIT.usage)

  // Jump cuts are no op of the planner's, but they are the person's to keep or leave (`show` says how they stand).
  const jumps: Op[] = []
  const rest: { at: number; one: unknown }[] = []
  const problems: Problem[] = []
  raw.forEach((one, at) => {
    if (!one || typeof one !== 'object' || (one as { op?: unknown }).op !== 'punch-jumps') rest.push({ at, one })
    else if (typeof (one as { on?: unknown }).on === 'boolean') jumps.push({ op: 'punch-jumps', on: (one as { on: boolean }).on })
    else problems.push({ at, op: 'punch-jumps', reason: 'on: true punches the jump cuts in, false leaves them as they are' })
  })
  const read = readOps(rest.map((r) => r.one))
  problems.push(...read.unread.map((u) => ({ at: rest[u.at].at, op: u.op, reason: u.issue })))
  const ops: PlannerOp[] = []
  const origin: number[] = []
  for (const [i, op] of read.ops.entries()) {
    const at = rest[read.at[i]].at
    if (isPlanCommand(op)) {
      problems.push({ at, op: op.op, reason: `This is one of Cutalong's commands, which the command doesn't run. ${COMMAND_INSTEAD[op.op] ?? 'Ask for it in Cutalong.'}` })
      continue
    }
    if (isDesign(op) && !(op as unknown as DesignOp).layers?.length) {
      problems.push({ at, op: op.op, reason: 'A design needs its layers written out (`cutalong docs graphics`).' })
      continue
    }
    ops.push(op)
    origin.push(at)
  }
  if (ops.length === 0 && jumps.length === 0) return refuse(['Nothing to apply.', ...problemLines(problems)].join('\n'))

  progress('Reading the edit', null)
  const taken = await deps.window.take(chat.path)
  const held = !taken.open
  try {
    if (taken.open && taken.busy) return refuse(taken.busy)
    const project = taken.open ? null : await deps.peek(chat.path)
    const doc = taken.open ? taken.doc : (project?.edit ?? null)
    if (!doc) return refuse(NO_EDIT)
    const now = currentVersion(doc).n
    if (now !== base)
      return refuse(`The edit is at version ${now} now, not ${base}: it changed since it was read. Run \`cutalong show\` again and write the ops against version ${now}.`)

    // Icons Lucide does not have become the closest one it does, and sounds the person's own where they have one.
    let applied: Op[] = []
    if (ops.length) {
      const finished = withOwnSounds(await deps.realIcons(ops), await deps.sounds())
      const plan: Plan = { ops: finished, summary: '', reply: '', notesHandled: [], needs: [], question: { text: '', options: [] } }
      progress('Trying each change on the edit', null)
      const { result, left } = await deps.dryRun(doc, plan)
      problems.push(...left.map((l: LeftOutOp) => ({ at: origin[l.at] ?? l.at, op: l.op, reason: l.reason })))
      applied = result.ok ? result.ops : []
    }
    applied = [...applied, ...jumps]

    const brand = await deps.brandOf(doc)
    const { never } = await deps.learned(brand)
    let neverLeft: NeverItem[] = []
    const summary = text(args.summary)
    const made = applied.length
      ? versionOf(
          doc,
          applied,
          { never, hideJumps: deps.hideJumps(), cutouts: await deps.cutouts(), fallback: summary ? plainIds(doc, summary) : 'Claude Code changed the edit.' },
          (l) => (neverLeft = l)
        )
      : null
    const neverLine = neverLeft.length ? neverLeftOut(brandInSentence(brand), neverLeft) : ''
    if (!made) return refuse(['Nothing changed in the edit.', neverLine, ...problemLines(problems)].filter(Boolean).join('\n'))

    const report = (verb: string): string =>
      [`${verb} version ${made.n} of “${chat.name}”: ${made.summary}`, neverLine, ...problemLines(problems)].filter(Boolean).join('\n')
    if (args.dryRun === true) return { ok: true, text: report('Would make'), data: { version: made.n, problems, dryRun: true } }

    const line = `Claude Code made v${made.n}. ${made.summary}`
    progress('Keeping the new version', null)
    if (taken.open) {
      const why = await deps.window.put(chat.path, made.next, line)
      if (why) return refuse(why)
    } else {
      const written = await deps.change(chat.path, (p) => {
        // The edit read above is still the file's: anything saved since means reading it again.
        if (!p.edit || currentVersion(p.edit).n !== now || p.edit.id !== doc.id) return null
        const said: ChatMessage = { id: randomUUID(), role: 'assistant', text: line }
        return { ...withDoc(p, made.next), chat: [...(p.chat ?? []), said] }
      })
      if (!written) return refuse('The chat changed while the edit was being made. Run `cutalong show` again.')
      deps.window.changed(chat.path)
    }
    const files = args.look === true ? await stillsOfChange(deps, doc, made.next, made.applied, brand, progress) : []
    const nothingToSee =
      args.look === true && files.length === 0
        ? `No graphics or camera moves were added, so there are no stills of them; \`cutalong look "${chat.name}" --at b3,w12\` draws any moment.`
        : ''
    return {
      ok: true,
      text: [report('Made'), ...files.map((f) => `Still: ${f.name}`), nothingToSee].filter(Boolean).join('\n'),
      data: { version: made.n, summary: made.summary, problems },
      ...(files.length ? { files } : {})
    }
  } finally {
    // Let go of the chat; a window that has gone meanwhile has let go of it already.
    if (held) await deps.window.release(chat.path).catch(() => undefined)
  }
}

/** Stills of what a change added (its graphics and camera moves), as the planner's critic looks at them. */
async function stillsOfChange(
  deps: VerbDeps,
  before: EditDoc,
  after: EditDoc,
  applied: Op[],
  brand: Brand,
  progress: Progress
): Promise<CliFile[]> {
  const looks = looksAt(piecesOf(before, applied.map((op, i) => ({ op, from: i }))))
  if (looks.length === 0) return []
  progress('Drawing stills of the change', null)
  return toFiles(await deps.stills(after, looks.map((l) => ({ label: l.label, at: l.at })), brand), looks.map((l) => l.at))
}

const toFiles = (stills: (Still | null)[], at: number[]): CliFile[] =>
  stills.flatMap((s, i) =>
    s ? [{ name: `still-${String(i + 1).padStart(2, '0')}-${clock(at[i]).replace(':', 'm')}s.jpg`, base64: s.jpeg.toString('base64') }] : []
  )

// ---------- look ----------

/**
 * Where to look: seconds of the edit ("12.5"), a clock ("1:05"), or a word or beat and its edge ("w30", "b4",
 * "b4.end", "start+3"), as the graphics are timed.
 */
export function momentsIn(doc: EditDoc, asked: string[]): { at: number[]; unknown: string[]; duration: number } {
  const cut = currentCut(doc)
  const tl = timelineFor(cut, resolveCut(cut, doc.words, doc.sources), doc.words)
  const duration = tl.duration
  const clamp = (t: number): number => Math.min(Math.max(0, t), Math.max(0, duration - 0.04))
  if (asked.length === 0) {
    // Six moments across the edit: a look at the whole thing.
    const at = duration > 0 ? Array.from({ length: 6 }, (_, i) => clamp(((i + 0.5) / 6) * duration)) : []
    return { at, unknown: [], duration }
  }
  const at: number[] = []
  const unknown: string[] = []
  for (const a of asked) {
    const clockMatch = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(a)
    if (/^\d+(\.\d+)?s?$/.test(a)) at.push(clamp(Number(a.replace(/s$/, ''))))
    else if (clockMatch) at.push(clamp(Number(clockMatch[1]) * 60 + Number(clockMatch[2])))
    else {
      const t = anchorTime(tl, a)
      if (t === null || !Number.isFinite(t)) unknown.push(a)
      // A word or beat as it is under way rather than on its very first or last frame, unless an offset says when.
      else at.push(clamp(/[+-]\d/.test(a) ? t : /\.end$/.test(a) ? t - 0.1 : t + 0.15))
    }
  }
  return { at, unknown, duration }
}

async function look(deps: VerbDeps, chat: ProjectSummary, args: Record<string, unknown>, progress: Progress): Promise<CliAnswer> {
  const { doc } = await editOf(deps, chat)
  if (!doc) return refuse(NO_EDIT)
  const asked = (Array.isArray(args.at) ? args.at : text(args.at) ? text(args.at).split(',') : []).map((a) => String(a).trim()).filter(Boolean)
  const { at, unknown, duration } = momentsIn(doc, asked)
  if (unknown.length) return refuse(`I couldn't find ${unknown.map((u) => `“${u}”`).join(', ')} in the edit. Use seconds, m:ss, or a word or beat id from \`cutalong show\`.`, EXIT.usage)
  if (at.length === 0) return refuse('The edit has nothing in it to look at.')
  progress(at.length === 1 ? 'Drawing a still' : `Drawing ${at.length} stills`, null)
  const brand = await deps.brandOf(doc)
  const files = toFiles(await deps.stills(doc, at.map((t) => ({ label: clock(t), at: t })), brand), at)
  return {
    ok: true,
    text: [
      `Version ${currentVersion(doc).n} of “${chat.name}”, ${runtime(duration)} long. Stills at ${at.map((t) => clock(t)).join(', ')}.`,
      'Stills show the graphics and drawn captions; plain captions, and words set behind the speaker, show only in an export.'
    ].join('\n'),
    files
  }
}

// ---------- undo and history ----------

async function undo(deps: VerbDeps, chat: ProjectSummary, args: Record<string, unknown>): Promise<CliAnswer> {
  const taken = await deps.window.take(chat.path)
  try {
    if (taken.open && taken.busy) return refuse(taken.busy)
    const doc = taken.open ? taken.doc : ((await deps.peek(chat.path)).edit ?? null)
    if (!doc) return refuse(NO_EDIT)
    const now = currentVersion(doc).n
    const base = num(args.base)
    if (base !== null && base !== now) return refuse(`The edit is at version ${now} now, not ${base}. Run \`cutalong history\` again.`)
    const to = undoTarget(doc)
    if (to === null) return refuse('There is nothing to undo: this is the first version.')
    const next = restore(doc, to)
    const n = currentVersion(next).n
    const line = `Claude Code went back to v${to} (now v${n}).`
    if (taken.open) {
      const why = await deps.window.put(chat.path, next, line)
      if (why) return refuse(why)
    } else {
      const written = await deps.change(chat.path, (p) => {
        if (!p.edit || currentVersion(p.edit).n !== now || p.edit.id !== doc.id) return null
        return { ...withDoc(p, next), chat: [...(p.chat ?? []), { id: randomUUID(), role: 'assistant', text: line }] }
      })
      if (!written) return refuse('The chat changed meanwhile. Run `cutalong history` again.')
      deps.window.changed(chat.path)
    }
    return { ok: true, text: `Back to version ${to}, as version ${n}.`, data: { version: n, restores: to } }
  } finally {
    if (!taken.open) await deps.window.release(chat.path).catch(() => undefined)
  }
}

async function history(deps: VerbDeps, chat: ProjectSummary): Promise<CliAnswer> {
  const { doc } = await editOf(deps, chat)
  if (!doc) return refuse(NO_EDIT)
  const rows = doc.versions.map((v) => `v${v.n}\t${v.at.slice(0, 16).replace('T', ' ')}\t${v.summary}`)
  return {
    ok: true,
    text: [`“${chat.name}” is at version ${currentVersion(doc).n}.`, ...rows].join('\n'),
    data: doc.versions.map((v) => ({ n: v.n, at: v.at, summary: v.summary, restores: v.restores ?? null }))
  }
}

// ---------- export, wait and jobs ----------

/** How long a command waits on long work before it hands back the job to wait for: inside Claude Code's two minutes. */
export const WAIT_SEC = 100
const MAX_WAIT_SEC = 540

const waitMs = (v: unknown): number => {
  const n = num(v)
  return Math.round(Math.min(MAX_WAIT_SEC, Math.max(0, n ?? WAIT_SEC)) * 1000)
}

const stillGoing = (job: Job): CliAnswer => ({
  ok: true,
  text: `Still ${job.what === 'export' ? 'exporting' : 'working on'} “${job.chat}”: ${job.stage}${job.percent !== null ? `, ${Math.round(job.percent)}%` : ''}. It carries on in Cutalong; run \`cutalong wait ${job.id}\` to wait for it.`,
  data: { job: job.id, done: false, stage: job.stage, percent: job.percent }
})

/**
 * Exports the edit as Cutalong's Export does, the same file in the same place (a preview with --preview), as a job
 * that carries on in the app if the command stops waiting. Claude writes the upload kit only with --upload-kit,
 * since that is the one part that costs.
 */
async function exportChat(deps: VerbDeps, jobs: Jobs, chat: ProjectSummary, args: Record<string, unknown>, progress: Progress): Promise<CliAnswer> {
  const { doc } = await editOf(deps, chat)
  if (!doc) return refuse(NO_EDIT)
  // Checked here, with nothing awaited before the start, so two asked at once can't both begin.
  const running = jobs.running('export')
  if (running) return refuse(`An export from Claude Code is already running (“${running.chat}”). Run \`cutalong wait ${running.id}\` for it first.`)
  const n = currentVersion(doc).n
  const quality = args.preview === true ? 'preview' : 'final'
  const job = jobs.start('export', chat.name, async (report) => {
    const r = await deps.exportEdit(doc, { quality, uploadKit: args.uploadKit === true }, (stage, percent) => report(stage, percent))
    if (!r.ok) return refuse(r.message)
    const size = r.width && r.height ? `, ${r.width}×${r.height}` : ''
    return {
      ok: true,
      text: [
        `Exported version ${n} of “${chat.name}”${quality === 'preview' ? ' as a preview' : ''} (${runtime(r.durationSec)}${size}):`,
        r.outputPath,
        ...(r.creditsPath ? [`Credits for footage from elsewhere: ${r.creditsPath}`] : []),
        ...(r.chaptersPath ? [`Chapters for the description: ${r.chaptersPath}`] : []),
        ...(r.upload ? ['The upload kit is beside it.'] : [])
      ].join('\n'),
      data: { job: undefined, done: true, version: n, ...r }
    }
  })
  progress(`Exporting version ${n} as job ${job.id}`, null)
  const answer = await jobs.wait(job.id, waitMs(args.wait), progress)
  return answer ? withJob(answer, job.id) : stillGoing(job)
}

const withJob = (a: CliAnswer, id: string): CliAnswer =>
  a.ok && a.data && typeof a.data === 'object' ? { ...a, data: { ...(a.data as object), job: id } } : a

/** Waits on a job (the newest, when none is named) for what it came to. */
async function waitFor(jobs: Jobs, args: Record<string, unknown>, progress: Progress): Promise<CliAnswer> {
  const asked = text(args.job)
  const job = asked ? jobs.get(asked) : jobs.list()[0]
  if (!job) return refuse(asked ? `There is no job “${asked}”. \`cutalong jobs\` lists them.` : 'Nothing has been started from Claude Code yet.', EXIT.usage)
  const answer = await jobs.wait(job.id, waitMs(args.wait), progress)
  return answer ? withJob(answer, job.id) : stillGoing(job)
}

function jobsNow(jobs: Jobs): CliAnswer {
  const list = jobs.list()
  if (list.length === 0) return { ok: true, text: 'Nothing has been started from Claude Code since Cutalong opened.', data: [] }
  const state = (j: Job): string =>
    !j.answer ? `${j.stage}${j.percent !== null ? ` ${Math.round(j.percent)}%` : ''}` : j.answer.ok ? 'done' : `failed: ${j.answer.message}`
  return {
    ok: true,
    text: ['job\tchat\tstate', ...list.map((j) => `${j.id}\t${j.chat}\t${state(j)}`)].join('\n'),
    data: list.map((j) => ({ id: j.id, what: j.what, chat: j.chat, done: !!j.answer, ok: j.answer?.ok ?? null, stage: j.stage, percent: j.percent }))
  }
}
