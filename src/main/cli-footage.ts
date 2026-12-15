import { promises as fs } from 'fs'
import { basename, extname, join } from 'path'
import {
  addAsset,
  currentCut,
  currentVersion,
  filledIn,
  fillMode,
  fillNotice,
  mergeExtension,
  nextSourceId,
  resolveCut,
  sentence,
  type Asset,
  type EditDoc,
  type Source
} from '../shared/edit'
import { isAudioFile, isImagePath, isVideoFile } from '../shared/assets'
import { brandPreset, type Brand } from '../shared/brand'
import { brandInSentence, brandName, defaultBrand, type Brands } from '../shared/brands'
import { withDoc } from '../shared/clipping'
import { neverFinishNote, stripDoc } from '../shared/never'
import { describeLined, footageRuns, intakeNotes, listOf, takesFound, type LinedUp } from '../shared/plan/intake'
import { planBrand } from '../shared/plan/styles'
import { versionOf } from '../shared/plan/version'
import { joinSession, type Heard, type LinedView } from '../shared/pov'
import { clock } from '../shared/presets'
import type { Project, ProjectSummary } from '../shared/types'
import { EXIT, refuse, type CliAnswer } from '../shared/cli/protocol'
import type { NewAsset } from './assets'
import type { Job, Jobs } from './cli-jobs'
import { answerOf } from './cli-jobs'
import { changeEdit, chatLine, editOf, NO_EDIT, text, type Progress, type VerbDeps } from './cli-chats'

/**
 * Footage in from Claude Code: `cutalong new` makes a chat and its first
 * cut out of files, and `cutalong add` puts more into an edit, the way
 * dropping them into the window does (useCutalong). No AI is called, so
 * none needs a key: the files are sorted by what they sound like, and the
 * words are heard on this computer, or by the service the person chose in
 * Settings. Reading footage takes minutes, so both are jobs that carry on
 * in the app when the command stops waiting.
 */

/** Which recording is which, by what was measured of it. */
interface Sorted {
  ok: true
  roles: { talking: string[]; sound: string[]; broll: string[]; reply: string; povs?: LinedView[] }
  facts: { path: string; durationSec: number; speech: number }[]
}

interface Failed {
  ok: false
  message: string
}

/** What reading recordings into an edit gives back (main/cut-work). */
interface Read {
  ok: true
  doc: EditDoc
  warning: string | null
  lined: LinedUp[]
  notice: string | null
  intake?: { sentence: string }
  untranscribed?: string[]
}

export interface FootageDeps {
  brands: () => Promise<Brands>
  /** Sorts recordings by measuring them; `session` also looks for several players' views of one game. */
  sort: (req: { request: string; paths: string[]; session: boolean }, progress: Progress) => Promise<Sorted | Failed>
  prepare: (req: { paths: string[]; soundPaths: string[]; brand: string }, progress: Progress) => Promise<Read | Failed>
  extend: (req: { doc: EditDoc; paths: string[]; soundPaths: string[] }, progress: Progress) => Promise<Read | Failed>
  /** A file as an edit's material. */
  bringIn: (docId: string, path: string) => Promise<NewAsset>
  listen: (doc: EditDoc, progress: Progress) => Promise<Heard>
  lineUp: (
    path: string,
    of: string
  ) => Promise<{ ok: true; camera: Omit<Source, 'id'>; offsetSec: number; sure: boolean; hasSound: boolean } | Failed>
  create: (name: string) => Promise<Project>
  save: (project: Project) => Promise<void>
  /** Waits a moment before asking a busy window again. */
  pause?: (ms: number) => Promise<void>
}

/** More files than this in one go is a folder named by mistake. */
const MAX_FILES = 200
/** Camera cards keep their clips a few folders down. */
const MAX_DEPTH = 4
/** How long new footage waits for a chat Cutalong is working in, before it gives up. */
const BUSY_FOR_MS = 15 * 60_000
const ASK_AGAIN_MS = 3000

const isFootage = (path: string): boolean => isVideoFile(path) || isAudioFile(path) || isImagePath(path)
const withoutExt = (path: string): string => basename(path, extname(path))

/** The recordings and pictures named, folders opened up; or why one of them can't be used. */
export async function footageIn(paths: string[]): Promise<{ files: string[] } | { why: string }> {
  const files: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(join(dir, e.name), depth + 1)
      } else if (isFootage(e.name)) files.push(join(dir, e.name))
      if (files.length > MAX_FILES) return
    }
  }
  for (const path of paths) {
    try {
      const at = await fs.stat(path)
      if (at.isDirectory()) {
        const had = files.length
        await walk(path, 0)
        if (files.length === had) return { why: `There is no video, sound or picture in ${path}.` }
        continue
      }
      if (/\.(xml|prproj)$/i.test(path)) return { why: `${basename(path)} is a Premiere project. Drop it into a new edit in Cutalong.` }
      if (!isFootage(path)) return { why: `${basename(path)} isn’t a video, a sound or a picture Cutalong can read.` }
      // Opened once here: a file macOS keeps from Cutalong says so now, not minutes in.
      await (await fs.open(path, 'r')).close()
      files.push(path)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return { why: `There is no file at ${path}.` }
      if (code === 'EPERM' || code === 'EACCES')
        return {
          why: `Cutalong isn’t allowed to read ${path}. On a Mac, the person can allow it in System Settings › Privacy & Security › Files and Folders.`
        }
      return { why: `${path} can’t be read. ${(err as Error).message}` }
    }
  }
  const all = [...new Set(files)]
  if (all.length > MAX_FILES) return { why: `That is more than ${MAX_FILES} files. Name the ones this video is made of.` }
  return { files: all }
}

const named = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [v]).filter((p): p is string => typeof p === 'string' && p.trim() !== '')

/** The brand asked for by name, or the one new edits are in. */
function brandAsked(list: Brands, asked: string): Brand | string {
  if (!asked) return defaultBrand(list)
  const same = (b: Brand): boolean => brandName(b).toLowerCase() === asked.toLowerCase() || b.id === asked
  return list.brands.find(same) ?? `There is no brand called “${asked}”. There ${list.brands.length === 1 ? 'is' : 'are'} ${listOf(list.brands.map((b) => `“${brandName(b)}”`))}.`
}

/** "a2 “beach.mov” (0:12)": how an op names it, what it is, and how long it runs. */
const materialLine = (a: Asset): string => `  ${a.id} ${a.kind} “${a.title}”${a.durationSec ? ` (${clock(a.durationSec)})` : ''}`

/** Brings files in as material, and says which would not come. */
async function broughtIn(
  deps: FootageDeps,
  docId: string,
  paths: string[],
  report: Progress
): Promise<{ assets: NewAsset[]; failed: string[] }> {
  const assets: NewAsset[] = []
  const failed: string[] = []
  for (const [i, path] of paths.entries()) {
    report(`Bringing in ${basename(path)}${paths.length > 1 ? ` (${i + 1} of ${paths.length})` : ''}`, Math.round((i / paths.length) * 100))
    try {
      assets.push(await deps.bringIn(docId, path))
    } catch (err) {
      failed.push(`I couldn't bring ${basename(path)} in: ${sentence(err instanceof Error ? err.message : String(err))}`)
    }
  }
  return { assets, failed }
}

/** What added files are for: the end of the cut, better sound under it, material to place, or another camera. */
type Kind = 'talking' | 'sound' | 'material' | 'camera'

export interface FootageVerbs {
  create: (args: Record<string, unknown>, progress: Progress) => Promise<CliAnswer>
  add: (chat: ProjectSummary, args: Record<string, unknown>, progress: Progress) => Promise<CliAnswer>
}

export function footageVerbs(deps: VerbDeps, jobs: Jobs): FootageVerbs {
  const own = deps.footage
  const pause = own.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))

  // Reading footage takes the whole computer, so what is asked for at once is read one after another.
  let last: Promise<void> = Promise.resolve()
  let reading = 0
  const inTurn = async (report: Progress, work: () => Promise<CliAnswer>): Promise<CliAnswer> => {
    const before = last
    let done = (): void => undefined
    last = new Promise<void>((resolve) => (done = resolve))
    if (reading++ > 0) report('Waiting for the footage before it', null)
    await before
    try {
      return await work()
    } finally {
      reading--
      done()
    }
  }

  /** The same footage asked for again while it is still being read, as a command that timed out may be. */
  const under = new Map<string, Job>()
  const start = (what: string, chat: string, key: string, work: (report: Progress, job: () => Job | null) => Promise<CliAnswer>): Job | CliAnswer => {
    const already = under.get(key)
    if (already && !already.answer)
      return refuse(`That is already being done for “${already.chat}”. Run \`cutalong wait ${already.id}\` for it.`)
    let job: Job | null = null
    job = jobs.start(what, chat, (report) => inTurn(report, () => work(report, () => job)))
    under.set(key, job)
    return job
  }

  async function create(args: Record<string, unknown>, progress: Progress): Promise<CliAnswer> {
    const asked = named(args.files)
    if (asked.length === 0) return refuse('Name the footage: `cutalong new <files or a folder>`.', EXIT.usage)
    const as = text(args.as)
    if (as && as !== 'talking') return refuse('`new` takes --as talking, to put every clip in the cut in the order given. Add the rest with `cutalong add`.', EXIT.usage)
    const found = await footageIn(asked)
    if ('why' in found) return refuse(found.why)
    if (!found.files.some(isVideoFile)) return refuse('There is no video in that, and an edit is cut from one.')
    const brand = brandAsked(await own.brands(), text(args.brand))
    if (typeof brand === 'string') return refuse(brand, EXIT.usage)

    const name = text(args.name) || withoutExt(found.files.find(isVideoFile) as string)
    const job = start('new', name, `new|${found.files.join('|')}`, (report, now) => make(found.files, { name: text(args.name), as, about: text(args.about), brand, named: !!text(args.brand) }, report, now))
    if ('ok' in job) return job
    progress(`Making “${name}” as job ${job.id}`, null)
    return answerOf(jobs, job, args.wait, progress)
  }

  async function make(
    files: string[],
    ask: { name: string; as: string; about: string; brand: Brand; named: boolean },
    report: Progress,
    job: () => Job | null
  ): Promise<CliAnswer> {
    const { brand } = ask
    const videos = files.filter(isVideoFile)
    const recordings = files.filter((f) => !isImagePath(f))
    let talking = videos
    let sound: string[] = []
    let material = files.filter(isImagePath)
    let povs: LinedView[] = []
    let sorted = ''
    if (recordings.length > 1 && ask.as !== 'talking') {
      const r = await own.sort({ request: ask.about, paths: recordings, session: true }, report)
      if (!r.ok) return refuse(`I couldn't look through those files. ${r.message}`)
      if (r.roles.talking.length === 0)
        return refuse('I found nobody talking in those, so there is no telling which to cut from. Start with the one to cut from (`cutalong new <file>`), then `cutalong add` the rest.')
      talking = r.roles.talking
      sound = r.roles.sound
      povs = r.roles.povs ?? []
      const placed = new Set([...talking, ...sound, ...povs.map((p) => p.path)])
      material = [...recordings.filter((f) => !placed.has(f)), ...material]
      sorted = r.roles.reply
    } else if (ask.as === 'talking') material = [...recordings.filter((f) => !isVideoFile(f)), ...material]

    const names = talking.map((f) => basename(f))
    const read = await own.prepare({ paths: talking, soundPaths: sound, brand: brand.id }, report)
    if (!read.ok) return refuse(`I couldn't open ${listOf(names)}. ${read.message}`)
    if (read.untranscribed?.length && read.doc.words.length === 0)
      return refuse([`I couldn't transcribe ${listOf(names)}, so there is nothing to cut by.`, read.warning ?? ''].filter(Boolean).join(' '))

    let doc = read.doc
    const runs = footageRuns(doc, names)
    const said = [runs, doc.words.length === 0 ? 'Nobody talks in it, so there are no words to cut by, only times.' : takesFound(doc)].filter(Boolean).join(' ')
    const notes = [intakeNotes(doc, read, brand.niche), read.warning ?? ''].filter(Boolean)

    // The brand goes on first, as it does in the window: its look when it goes on new edits, and its never list kept.
    const { never } = await deps.learned(brand)
    const context = { never, hideJumps: deps.hideJumps(), cutouts: await deps.cutouts() }
    const made: string[] = []
    const look = brand.autoApply && !!brandPreset(brand)
    if (look || stripDoc(doc, never).ops.length > 0) {
      const plan = planBrand(doc, brand, never, look)
      const v = versionOf(doc, plan.ops, {
        ...context,
        fallback: `${plan.preset?.title ?? brandName(brand)} is on.`,
        preset: 'brand',
        ...(plan.takes ? { lead: { text: plan.takes.summary, ops: 1 + plan.takes.opCount } } : {})
      })
      if (v) {
        doc = v.next
        made.push(`Version ${v.n} is ${brandInSentence(brand)}’s look: ${v.summary}`)
        notes.push(...plan.open, plan.stripped.length ? neverFinishNote(brandInSentence(brand), plan.stripped) : '')
      }
    }
    if (povs.length > 0) {
      const joined = await joinSession(doc, povs, (lined) => own.listen(lined, report))
      if (joined) {
        const v = versionOf(joined.doc, joined.ops, { ...context, fallback: joined.said, lead: { text: joined.said, ops: joined.ops.length } })
        doc = v?.next ?? joined.doc
        made.push(v ? `Version ${v.n}: ${v.summary}` : joined.said)
      }
    }
    const brought = await broughtIn(own, doc.id, material, report)
    for (const a of brought.assets) doc = addAsset(doc, a).doc

    // The chat is made once there is an edit to put in it, so footage that could not be read leaves nothing behind.
    report('Saving the chat', null)
    const project = await own.create(ask.name || withoutExt(talking[0]))
    // Named here, the edit goes by that name too: in the window's header, and on its exports.
    if (ask.name) doc = { ...doc, title: project.name }
    const line = [`Claude Code started this edit. ${said}`, sorted, ...made, ...brought.failed].filter(Boolean).join(' ')
    await own.save({
      ...withDoc(project, doc),
      ...(ask.named ? { brand: brand.id } : {}),
      chat: [chatLine(line)]
    })
    deps.window.changed(project.path)
    const j = job()
    if (j) j.chat = project.name

    const n = currentVersion(doc).n
    return {
      ok: true,
      text: [
        `Made the chat “${project.name}”, at version ${n}. ${said}`,
        sorted,
        ...notes.filter(Boolean),
        ...made,
        ...(doc.assets.length ? ['In its material, for ops to place:', ...doc.assets.map(materialLine)] : []),
        ...brought.failed,
        `Read it with \`cutalong show "${project.name}"\` and write changes with --base ${n}; \`cutalong open "${project.name}"\` shows it in the window.`
      ]
        .filter(Boolean)
        .join('\n'),
      data: {
        done: true,
        chat: project.name,
        version: n,
        durationSec: resolveCut(currentCut(doc), doc.words, doc.sources).durationSec,
        words: doc.words.length,
        beats: currentCut(doc).beats.length,
        material: doc.assets.map((a) => ({ id: a.id, kind: a.kind, title: a.title, durationSec: a.durationSec }))
      }
    }
  }

  const KINDS: Record<string, Kind> = {
    talking: 'talking',
    sound: 'sound',
    material: 'material',
    broll: 'material',
    'b-roll': 'material',
    camera: 'camera'
  }

  async function add(chat: ProjectSummary, args: Record<string, unknown>, progress: Progress): Promise<CliAnswer> {
    const asked = named(args.files)
    if (asked.length === 0) return refuse('Name what to add: `cutalong add "<chat>" <files or a folder>`.', EXIT.usage)
    const said = text(args.as).toLowerCase()
    const as = said ? KINDS[said] : 'material'
    if (!as) return refuse('--as is talking, sound, broll or camera.', EXIT.usage)
    const found = await footageIn(asked)
    if ('why' in found) return refuse(found.why)
    const { doc } = await editOf(deps, chat)
    if (!doc) return refuse(NO_EDIT)
    // Something in the material can still go in the cut, or under it, once that is asked for.
    const has = new Set([
      ...doc.sources.flatMap((s) => [s.path, s.audio?.path ?? '']),
      ...(as === 'material' ? doc.assets.map((a) => a.path) : [])
    ])
    const fresh = found.files.filter((f) => !has.has(f))
    if (fresh.length === 0) return refuse(`${listOf(found.files.map((f) => basename(f)))} ${found.files.length === 1 ? 'is' : 'are'} already in this edit.`)
    const job = start('add', chat.name, `add|${chat.path}|${fresh.join('|')}`, (report) => put(chat, fresh, as, !said, report))
    if ('ok' in job) return job
    progress(`Adding to “${chat.name}” as job ${job.id}`, null)
    return answerOf(jobs, job, args.wait, progress)
  }

  async function put(
    chat: ProjectSummary,
    files: string[],
    as: Kind,
    /** Nobody said what the files are, so talking found in them is worth a word. */
    unsaid: boolean,
    report: Progress
  ): Promise<CliAnswer> {
    // Read now, not when it was asked for: the footage before it in line may have been this chat's.
    const { doc } = await editOf(deps, chat)
    if (!doc) return refuse(NO_EDIT)
    const recordings = files.filter((f) => !isImagePath(f))
    const talking = as === 'talking' ? recordings.filter(isVideoFile) : []
    const sound = as === 'sound' ? recordings : []
    const cameras = as === 'camera' ? recordings.filter(isVideoFile) : []
    // Nothing goes in the cut unless asked to, since B-roll often has someone talking in it; a clip that does is named.
    let talks: string[] = []
    if (unsaid && recordings.length > 0) {
      const r = await own.sort({ request: '', paths: recordings, session: false }, report)
      if (r.ok) talks = r.facts.filter((f) => f.durationSec >= 2 && f.speech >= 0.5).map((f) => basename(f.path))
    }
    const placed = new Set([...talking, ...sound, ...cameras])
    const material = files.filter((f) => !placed.has(f))

    let extended: Read | null = null
    if (talking.length > 0 || sound.length > 0) {
      const r = await own.extend({ doc, paths: talking, soundPaths: sound }, report)
      if (!r.ok) return refuse(`I couldn't add that footage. ${r.message}`)
      extended = r
    }
    const angles: { camera: Omit<Source, 'id'>; of: string; offsetSec: number; sure: boolean }[] = []
    const failed: string[] = []
    for (const path of cameras) {
      report(`Lining up ${basename(path)}`, null)
      const r = await linedUp(doc, path)
      if ('why' in r) failed.push(r.why)
      else angles.push(r)
    }
    const brought = await broughtIn(own, doc.id, material, report)
    failed.push(...brought.failed)
    if (!extended && angles.length === 0 && brought.assets.length === 0) return refuse(failed.join(' ') || 'Nothing was added.')

    const { never } = await deps.learned(await deps.brandOf(doc))
    const cutouts = await deps.cutouts()
    let answer: CliAnswer = refuse('Nothing was added.')
    const keep = (now: EditDoc): { next: EditDoc; line: string } | CliAnswer => {
      if (now.id !== doc.id) return refuse('This chat holds another edit now, so I left the footage out of it.')
      // Onto the edit as it is now, so versions made while the footage was read stay.
      let next = extended ? mergeExtension(now, doc, extended.doc) : now
      const lines: string[] = []
      if (talking.length > 0) {
        const names = listOf(talking.map((f) => basename(f)))
        lines.push(`${names} ${talking.length === 1 ? 'is' : 'are'} on the end, and the edit runs ${clock(resolveCut(currentCut(next), next.words, next.sources).durationSec)} now.`)
      } else if (extended) lines.push(extended.lined.length > 0 ? 'The better sound is under the footage now.' : 'The sound could not be lined up with the footage, so nothing changed.')
      for (const a of angles) {
        const id = nextSourceId(next)
        next = { ...next, sources: [...next.sources, { ...a.camera, id }] }
        const v = versionOf(next, [{ op: 'sync', source: id, of: a.of, offsetSec: a.offsetSec }], {
          never,
          hideJumps: deps.hideJumps(),
          cutouts,
          fallback: `${basename(a.camera.path)} is in as another camera.`
        })
        next = v?.next ?? next
        lines.push(
          a.sure
            ? `${basename(a.camera.path)} is in as camera ${id}, lined up by ear with ${a.of}.`
            : `${basename(a.camera.path)} is in as camera ${id} of ${a.of}, but it could not be lined up by ear, so it starts with no offset; a sync op moves it.`
        )
      }
      const added: Asset[] = []
      for (const a of brought.assets) {
        const r = addAsset(next, a)
        next = r.doc
        added.push(r.asset)
      }
      if (added.length > 0) lines.push(`${listOf(added.map((a) => a.title))} ${added.length === 1 ? 'is' : 'are'} in this edit's material.`)
      const n = currentVersion(next).n
      const notes = [
        describeLined(extended?.lined ?? []) ?? '',
        extended?.notice ?? '',
        extended?.warning ?? '',
        fillNotice(filledIn(now), filledIn(next), fillMode(currentCut(next))) ?? ''
      ]
      answer = {
        ok: true,
        text: [
          `“${chat.name}” is at version ${n}. ${lines.join(' ')}`,
          ...notes,
          ...(added.length ? ['For ops to place:', ...added.map(materialLine)] : []),
          talks.length
            ? `Someone talks in ${listOf(talks)}. To have ${talks.length === 1 ? 'it' : 'them'} in the cut, or as the sound, add ${talks.length === 1 ? 'it' : 'them'} again with --as talking or --as sound.`
            : '',
          ...failed
        ]
          .filter(Boolean)
          .join('\n'),
        data: {
          done: true,
          chat: chat.name,
          version: n,
          material: added.map((a) => ({ id: a.id, kind: a.kind, title: a.title, durationSec: a.durationSec }))
        }
      }
      return { next, line: `Claude Code added footage. ${lines.join(' ')}` }
    }

    // Minutes of reading are not thrown away because the window was busy when they were done: it is asked again.
    report('Putting it in the edit', null)
    for (let waited = 0; ; waited += ASK_AGAIN_MS) {
      const kept = await changeEdit(deps, chat, keep)
      if (kept.kept) return answer
      if (!kept.later || waited >= BUSY_FOR_MS) return kept.answer
      report(`Waiting for Cutalong to finish in “${chat.name}”`, null)
      await pause(ASK_AGAIN_MS)
    }
  }

  /** A camera lined up with the recording it was running beside: the first it clearly matches, or else the first there is. */
  async function linedUp(
    doc: EditDoc,
    path: string
  ): Promise<{ camera: Omit<Source, 'id'>; of: string; offsetSec: number; sure: boolean } | { why: string }> {
    const views = new Set((currentCut(doc).angles ?? []).map((a) => a.source))
    let first: { camera: Omit<Source, 'id'>; of: string; offsetSec: number; sure: boolean } | null = null
    for (const s of doc.sources.filter((x) => !views.has(x.id))) {
      const r = await own.lineUp(path, s.path)
      if (!r.ok) return { why: `I couldn't read ${basename(path)}. ${r.message}` }
      const at = { camera: r.camera, of: s.id, offsetSec: r.offsetSec, sure: r.sure }
      if (r.sure) return at
      first ??= at
    }
    return first ?? { why: `There is no recording for ${basename(path)} to go with.` }
  }

  return { create, add }
}
