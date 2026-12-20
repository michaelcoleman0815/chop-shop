import { promises as fs } from 'fs'
import { basename, isAbsolute } from 'path'
import { currentCut, currentVersion, sentence, type EditDoc, type Op, type Subject } from '../shared/edit'
import { isAudioFile, isVideoFile } from '../shared/assets'
import { brandPreset, type Brand } from '../shared/brand'
import { brandInSentence, brandName, type Brands } from '../shared/brands'
import { covering, neverFinishNote, neverLeftOut, type NeverItem } from '../shared/never'
import { listOf, profileFor } from '../shared/plan/intake'
import { planBrand, planPreset } from '../shared/plan/styles'
import { versionOf } from '../shared/plan/version'
import {
  findPreset,
  finishFor,
  finishOps,
  landing,
  reframeCommand,
  trackOp,
  withBed,
  type Preset,
  type TrackRead
} from '../shared/presets'
import { needsTopics, planLength, readLengthCommand } from '../shared/raw'
import { ownSoundOps } from '../shared/sounds'
import type { ProjectSummary } from '../shared/types'
import { EXIT, refuse, type CliAnswer } from '../shared/cli/protocol'
import { answerOf, type Jobs } from './cli-jobs'
import { changeEdit, editOf, NO_EDIT, num, text, type Progress, type VerbDeps } from './cli-chats'

/**
 * Cutalong's own commands, run for Claude Code (`cutalong run`): the ones
 * that are worked out on this computer from the edit itself, so they need no
 * key and cost nothing. Best takes, pauses, captions and the other styles,
 * the brand, a length, the finishing touches, music and following the
 * speaker; each makes a version as the window's slash menu does.
 */

export interface CommandDeps {
  /** The styles there are: the built-in ones, with the person's habits in /tighten, and the ones they saved. */
  presets: (brand: Brand) => Promise<Preset[]>
  brands: () => Promise<Brands>
  readTrack: (path: string) => Promise<{ ok: true; facts: TrackRead } | { ok: false; message: string }>
  /** The person's own music, by name. */
  findTracks: (query: string) => Promise<{ path: string; name: string }[]>
  findSubjects: (
    sources: { id: string; path: string; durationSec: number }[]
  ) => Promise<{ ok: true; subjects: Record<string, Subject> } | { ok: false; finder: boolean; message: string }>
}

/** The commands that are not styles, as `cutalong run` lists them. */
const OTHERS: [string, string][] = [
  ['brand [name]', 'the brand’s look, and nothing it never uses'],
  ['length <what>', 'a length, as "10 minutes" or "under 60 seconds"; also "no intro", or a stretch to keep'],
  ['all [music file or name]', 'the finishing touches a video of its kind gets, as one version'],
  ['music <file or name>', 'a music bed, from a file or the person’s Music folder; "off" takes it out'],
  ['reframe', 'finds the speaker and keeps them in a vertical or square frame; "off" keeps the middle']
]

/** What a command comes to on the edit as it is: ops for one version, with what to say about them. */
interface Planned {
  ops: Op[]
  fallback: string
  preset?: string
  lead?: { text: string; ops: number; timed?: boolean }
  /** Said after the version: what is left to choose, what was left out. */
  notes: string[]
  /** Said when nothing changes. */
  already: string
  /** The edit with what was found in the pictures, when the command looked. */
  seen?: (doc: EditDoc) => EditDoc
}

type Plan = (doc: EditDoc, never: NeverItem[], brand: Brand) => Promise<Planned | CliAnswer> | Planned | CliAnswer

export function runVerb(
  deps: VerbDeps,
  jobs: Jobs,
  /** Who ran it, as the chat says it. */
  by = 'Claude Code'
): (chat: ProjectSummary, args: Record<string, unknown>, progress: Progress) => Promise<CliAnswer> {
  const own = deps.commands

  return async (chat, args, progress) => {
    const { doc } = await editOf(deps, chat)
    if (!doc) return refuse(NO_EDIT)
    const brand = await deps.brandOf(doc)
    const presets = await own.presets(brand)
    const command = text(args.command).toLowerCase().replace(/^\//, '')
    const rest = text(args.rest)
    const list = [
      ...presets.map((p) => `  ${p.command}: ${p.summary}`),
      ...OTHERS.map(([c, what]) => `  ${c}: ${what}`)
    ].join('\n')
    if (!command) return { ok: true, text: `What \`cutalong run "${chat.name}" <command>\` runs:\n${list}` }
    const plan = planOf(command, rest, doc, brand, presets)
    if (!plan) return refuse(`\`run\` has no “${command}”. It runs:\n${list}`, EXIT.usage)
    if ('ok' in plan) return plan

    const base = num(args.base)
    const job = jobs.start('run', chat.name, async (report) => {
      report(`Running ${command}`, null)
      const ready = await plan.ready(report)
      if (ready) return ready
      return made(chat, command, base, plan.plan)
    })
    return answerOf(jobs, job, args.wait, progress)
  }

  /** The version a command makes of the edit as it is at that moment, kept where the chat is held. */
  async function made(chat: ProjectSummary, command: string, base: number | null, plan: Plan): Promise<CliAnswer> {
    const cutouts = await deps.cutouts()
    let answer: CliAnswer = refuse('Nothing changed in the edit.')
    const kept = await changeEdit(deps, chat, async (doc) => {
      const now = currentVersion(doc).n
      if (base !== null && base !== now)
        return refuse(`The edit is at version ${now} now, not ${base}: it changed since it was read. Run \`cutalong show\` again.`)
      const brand = await deps.brandOf(doc)
      const { never } = await deps.learned(brand)
      const p = await plan(doc, never, brand)
      if ('ok' in p) return p
      const seen = p.seen ? p.seen(doc) : doc
      let left: NeverItem[] = []
      const v = versionOf(
        seen,
        p.ops,
        { never, hideJumps: deps.hideJumps(), cutouts, fallback: p.fallback, preset: p.preset, lead: p.lead },
        (l) => (left = l)
      )
      const notes = [...p.notes, left.length ? neverLeftOut(brandInSentence(brand), left) : ''].filter(Boolean)
      if (!v) return refuse([p.already, ...notes].join('\n'))
      const follow = framedByMiddle(v.next)
      answer = {
        ok: true,
        text: [
          `Made version ${v.n} of “${chat.name}”: ${v.summary}`,
          ...notes,
          v.notice ?? '',
          follow ? `The frame is narrower than the recording and keeps its middle: \`cutalong run "${chat.name}" reframe\` finds the speaker and keeps them in it.` : ''
        ]
          .filter(Boolean)
          .join('\n'),
        data: { done: true, chat: chat.name, version: v.n, summary: v.summary, command }
      }
      return { next: v.next, line: `${by} ran /${command}: v${v.n}. ${v.summary}` }
    })
    return kept.kept ? answer : kept.answer
  }

  /** How a command is worked out: what has to be read before the edit is held, then its ops on the edit as it is. */
  function planOf(
    command: string,
    rest: string,
    doc: EditDoc,
    brand: Brand,
    presets: Preset[]
  ): { ready: (report: Progress) => Promise<CliAnswer | null>; plan: Plan } | CliAnswer | null {
    const atOnce = (plan: Plan): { ready: () => Promise<null>; plan: Plan } => ({ ready: async () => null, plan })
    const preset = findPreset(command, presets)
    if (preset)
      return atOnce((d, _never, b) => {
        const p = planPreset(d, preset, b.niche)
        return {
          ops: p.ops,
          fallback: `${preset.title} is on.`,
          preset: preset.command,
          ...(p.takes ? { lead: { text: p.takes.summary, ops: p.takes.opCount } } : {}),
          notes: [p.takes?.offerText ?? '', ...p.open],
          already: p.takes ? 'Every line already plays its best take, and there are no false starts left.' : `/${command} is already how this cut looks.`
        }
      })

    if (command === 'brand') {
      let target = brand
      return {
        ready: async () => {
          if (!rest) return null
          const { brands } = await own.brands()
          const found = brands.find((b) => brandName(b).toLowerCase() === rest.toLowerCase() || b.id === rest)
          if (!found) return refuse(`There is no brand called “${rest}”. There ${brands.length === 1 ? 'is' : 'are'} ${listOf(brands.map((b) => `“${brandName(b)}”`))}.`, EXIT.usage)
          target = found
          return null
        },
        plan: async (d) => {
          const { never } = await deps.learned(target)
          const p = planBrand(d, target, never, !!brandPreset(target))
          return {
            ops: p.ops,
            fallback: `${p.preset?.title ?? brandName(target)} is on.`,
            preset: 'brand',
            ...(p.takes ? { lead: { text: p.takes.summary, ops: 1 + p.takes.opCount } } : {}),
            notes: [p.takes?.offerText ?? '', ...p.open, p.stripped.length ? neverFinishNote(brandInSentence(target), p.stripped) : ''],
            already: '/brand is already how this cut looks.'
          }
        }
      }
    }

    if (command === 'length') {
      const ask = readLengthCommand(rest)
      if (!ask) return refuse('Say the length: `cutalong run "<chat>" length 10 minutes`, “under 60 seconds” or “no intro”.', EXIT.usage)
      if (needsTopics(ask))
        return refuse('What a topic is takes reading the words, which is yours to do: cut it with remove and strike ops (`cutalong show`, `cutalong apply`), then ask for the length on its own.', EXIT.usage)
      return atOnce((d, _never, b) => {
        const p = planLength(d, ask, { profile: profileFor(d, b.niche) })
        return {
          ops: p.ops,
          fallback: p.summary,
          preset: 'length',
          // The summary already says how long it runs.
          lead: { text: p.summary, ops: p.ops.length, timed: true },
          notes: p.note ? [sentence(p.note)] : [],
          already: p.note ? '' : 'That is already how long it runs.'
        }
      })
    }

    if (command === 'music') {
      if (!rest) return refuse('Name the track: `cutalong run "<chat>" music <file, or a name in the Music folder>`.', EXIT.usage)
      if (/^(off|none|no)$/i.test(rest))
        return atOnce(() => ({ ops: [{ op: 'music', set: null }], fallback: 'The music is out.', notes: [], already: 'There is no music in this edit.' }))
      let track: { path: string; facts: TrackRead } | null = null
      return {
        ready: async (report) => {
          const r = await trackOf(rest, report)
          if ('ok' in r) return r
          track = r
          return null
        },
        plan: (d, _never, b) => {
          const t = track as unknown as { path: string; facts: TrackRead }
          const op = trackOp(t.path, t.facts)
          // A first bed sits the way this kind of video sits its bed; a swapped track keeps how the last one sat.
          const sits = finishFor(profileFor(d, b.niche).id).bed
          return {
            ops: [currentCut(d).music ? op : withBed(landing(op, t.facts.bodySec, !!sits), sits)],
            fallback: `${basename(t.path)} is the music.`,
            notes: [],
            already: 'That is already the music.'
          }
        }
      }
    }

    if (command === 'all') {
      let track: { path: string; facts: TrackRead } | null = null
      return {
        ready: async (report) => {
          if (!rest) return null
          const r = await trackOf(rest, report)
          if ('ok' in r) return r
          track = r
          return null
        },
        plan: async (d, never, b) => {
          const profile = profileFor(d, b.niche)
          const wants = finishFor(profile.id).music && !currentCut(d).music && !covering(never, 'music')
          const t = track as { path: string; facts: TrackRead } | null
          const music = t && wants ? landing(trackOp(t.path, t.facts), t.facts.bodySec, !!finishFor(profile.id).bed) : null
          const p = finishOps(d, profile.id, music, never)
          // Its sounds are the person's own: nobody asked for these by name, so where there are none it stays quiet.
          const ops = ownSoundOps(p.ops, await deps.sounds(), true)
          const quiet = p.ops.some((o) => o.op === 'sfx' && o.add) && !ops.some((o) => o.op === 'sfx' && o.add)
          return {
            ops,
            fallback: 'The finishing touches are on.',
            preset: 'all',
            notes: [
              ...p.notes.map((n) => (n.startsWith('There is no music bed') ? 'There is no music bed: `cutalong run` with music and a file or a name puts one in.' : n)),
              quiet ? 'It has no sound effects, as the person has none of their own in a Sound Effects folder in Music.' : '',
              neverFinishNote(brandInSentence(b), p.left)
            ],
            already: 'Everything /all does is already on this cut.'
          }
        }
      }
    }

    if (command === 'reframe') {
      let found: Record<string, Subject> = {}
      const seen = (d: EditDoc): EditDoc => ({ ...d, sources: d.sources.map((s) => (found[s.id] ? { ...s, subject: found[s.id] } : s)) })
      return {
        ready: async (report) => {
          const read = reframeCommand(doc, rest, null)
          if (!('find' in read)) return null
          report('Finding the speaker in the picture', null)
          const r = await own.findSubjects(
            doc.sources.filter((s) => read.find.sources.includes(s.id)).map((s) => ({ id: s.id, path: s.path, durationSec: s.durationSec }))
          )
          if (!r.ok)
            return refuse(
              r.finder
                ? `The speaker could not be found in the picture. ${r.message}`
                : 'This computer has no face finder, so nothing can follow the speaker. `run … reframe left`, `centre` or `right` frames it by hand.'
            )
          found = r.subjects
          return null
        },
        plan: (d) => {
          const read = reframeCommand(seen(d), rest, null)
          if ('say' in read) return refuse(read.say)
          if ('find' in read) return refuse('The footage changed while I was looking for the speaker. Run it again.')
          return { ops: read.ops, fallback: 'The framing has changed.', notes: [], already: 'That is already how it is framed.', seen }
        }
      }
    }
    return null
  }

  /** A track by its file, or by its name in the person's Music folder, read for its length, loudness and beats. */
  async function trackOf(asked: string, report: Progress): Promise<{ path: string; facts: TrackRead } | CliAnswer> {
    let path = asked
    if (isAbsolute(asked)) {
      if (!isAudioFile(asked) && !isVideoFile(asked)) return refuse(`${basename(asked)} isn’t a sound Cutalong can read.`)
      if (!(await fs.stat(asked).catch(() => null))) return refuse(`There is no file at ${asked}.`)
    } else {
      const found = await own.findTracks(asked)
      if (found.length === 0) return refuse(`There is no track called “${asked}” in the Music folder. Name a file instead.`)
      path = found[0].path
    }
    report('Finding the beat', null)
    const r = await own.readTrack(path)
    return r.ok ? { path, facts: r.facts } : refuse(r.message)
  }
}

/** Whether a frame narrower than a recording is keeping its middle for want of knowing where the speaker is. */
function framedByMiddle(doc: EditDoc): boolean {
  const read = reframeCommand(doc, '', null)
  return 'find' in read
}
