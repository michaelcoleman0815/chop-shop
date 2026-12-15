import { randomUUID } from 'crypto'
import { currentVersion, type EditDoc, type Op } from '../shared/edit'
import type { OwnSound } from '../shared/sounds'
import { withDoc } from '../shared/clipping'
import type { NeverItem } from '../shared/never'
import type { Brand } from '../shared/brand'
import type { ChatMessage, Project, ProjectSummary } from '../shared/types'
import { EXIT, refuse, type CliAnswer } from '../shared/cli/protocol'
import type { Still } from './plan-frames'
import type { dryRun as DryRun } from './planner'
import type { Jobs } from './cli-jobs'
import type { FootageDeps } from './cli-footage'
import type { CommandDeps } from './cli-commands'

/**
 * What the `cutalong` command's verbs share (main/cli-verbs, cli-footage, cli-commands): the app's side they are
 * given, finding a chat, reading its edit, and changing it where it is held.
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
  /** Footage in (main/cli-footage), and Cutalong's own commands that need no AI (main/cli-commands). */
  footage: FootageDeps
  commands: CommandDeps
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

export type Progress = (stage: string, percent: number | null) => void


export const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
/** A running time as the app says one: 0:52, 12:04. */
export const runtime = (sec: number): string => {
  const total = Math.max(0, Math.round(sec))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
export const num = (v: unknown): number | null => {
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

export async function withChat(
  deps: VerbDeps,
  args: Record<string, unknown>,
  then: (chat: ProjectSummary) => Promise<CliAnswer>
): Promise<CliAnswer> {
  const found = findChat(await chats(deps), text(args.chat))
  return typeof found === 'string' ? refuse(found, text(args.chat) ? EXIT.refused : EXIT.usage) : then(found)
}

/** The person's chats, newest first. */
export const chats = async (deps: VerbDeps): Promise<ProjectSummary[]> => (await deps.recent()).filter((c) => c.mode === 'cut')

/**
 * A chat's edit as it is now: the window's while it is open there, else its file's. With one of its clips open in
 * the window, or the window between chats, the file holds the chat's own edit as it was last kept.
 */
export async function editOf(deps: VerbDeps, chat: ProjectSummary): Promise<{ doc: EditDoc | null; project: Project | null }> {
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

export const NO_EDIT = 'This chat has no edit yet. Start one from footage with `cutalong new <files or folder>`.'

// ---------- Changing an edit ----------

/** What a change comes to: the edit with it made, and the line the chat says. */
export interface Change {
  next: EditDoc
  line: string
}

/** Kept, or why not: `later` when the window was busy in the chat or it changed meanwhile, so asking again may work. */
export type Kept = { kept: true } | { kept: false; answer: CliAnswer; later: boolean }

/** A line the chat says, as the window keeps one. */
export const chatLine = (line: string): ChatMessage => ({ id: randomUUID(), role: 'assistant', text: line })

/**
 * Changes a chat's edit where it is held: by the window while it is open there, else in its file, held from being
 * opened meanwhile. `make` is given the edit as it is at that moment, and gives back the next one with the line the
 * chat says, or the answer to stop with.
 */
export async function changeEdit(
  deps: VerbDeps,
  chat: Pick<ProjectSummary, 'path'>,
  make: (doc: EditDoc) => Promise<Change | CliAnswer> | Change | CliAnswer
): Promise<Kept> {
  const not = (answer: CliAnswer, later = false): Kept => ({ kept: false, answer, later })
  const taken = await deps.window.take(chat.path)
  try {
    if (taken.open && taken.busy) return not(refuse(taken.busy), true)
    const doc = taken.open ? taken.doc : ((await deps.peek(chat.path)).edit ?? null)
    if (!doc) return not(refuse(NO_EDIT))
    const made = await make(doc)
    if ('ok' in made) return not(made)
    if (taken.open) {
      const why = await deps.window.put(chat.path, made.next, made.line)
      return why ? not(refuse(why), true) : { kept: true }
    }
    const now = currentVersion(doc).n
    const written = await deps.change(chat.path, (p) => {
      // The edit read above is still the file's: anything saved since means reading it again.
      if (!p.edit || currentVersion(p.edit).n !== now || p.edit.id !== doc.id) return null
      return { ...withDoc(p, made.next), chat: [...(p.chat ?? []), chatLine(made.line)] }
    })
    if (!written) return not(refuse('The chat changed meanwhile. Run `cutalong show` again.'), true)
    deps.window.changed(chat.path)
    return { kept: true }
  } finally {
    // Let go of the chat; a window that has gone meanwhile has let go of it already.
    if (!taken.open) await deps.window.release(chat.path).catch(() => undefined)
  }
}
