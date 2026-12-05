import { soundsLines, type OwnSound } from '../shared/sounds'
import { EXIT, refuse, type CliAnswer } from '../shared/cli/protocol'
import { plannerSections, type PlannerSection } from './planner-prompt'

/**
 * What `cutalong docs` prints: the in-app editor's own instructions (planner-prompt), cut so Claude Code reads only
 * what an edit needs, since everything it reads stays with it for the rest of the session. With no topic, the basics:
 * the edit, one line for every op and how to edit. An op or a graphic by name gives its whole entry, a topic its
 * section, and several can be asked for at once.
 */

/** An op, or a graphic's template: every line about it, and the one line the index gives it. */
export interface DocEntry {
  names: string[]
  text: string
  brief: string
}

/** An op whose entry is at most this long is given whole in the basics; a longer one gets its first line. */
const WHOLE = 320

/** The first sentence of some words: up to a full stop followed by a space or the end. */
const firstSentence = (s: string): string => s.match(/^(.*?\.)(\s|$)/)?.[1] ?? s

/** `cutalong docs <names>`, for the end of a line the index shortened. */
const whole = (name: string): string => `(all of it: \`cutalong docs ${name}\`)`

/** The Operations section as entries, one per op in its order, and the lines after them that hold for all. */
export function opEntries(operations: string): { entries: DocEntry[]; after: string } {
  const entries: DocEntry[] = []
  const after: string[] = []
  const byName = new Map<string, DocEntry>()
  let last: DocEntry | null = null
  for (const line of operations.split('\n').slice(1)) {
    const first = line.match(/^- \{"op":"([a-z-]+)"/)?.[1]
    if (first) {
      const head = line.slice(0, Math.max(0, line.indexOf('}: ')) || line.length)
      const names = [...new Set([...head.matchAll(/\{"op":"([a-z-]+)"/g)].map((m) => m[1]))]
      const known = byName.get(first)
      if (known) {
        known.text += `\n${line}`
        last = known
        continue
      }
      last = { names, text: line, brief: '' }
      entries.push(last)
      for (const n of names) if (!byName.has(n)) byName.set(n, last)
    } else if (line.startsWith('  ') && last) last.text += `\n${line}`
    else if (line.trim()) after.push(line)
  }
  for (const e of entries) {
    if (e.text.length <= WHOLE) e.brief = e.text
    else {
      const line = e.text.split('\n')[0]
      const cut = line.indexOf('}: ')
      e.brief = cut < 0 ? `${line} ${whole(e.names[0])}` : `${line.slice(0, cut + 3)}${firstSentence(line.slice(cut + 3))} ${whole(e.names[0])}`
    }
  }
  return { entries, after: after.join('\n') }
}

/** The Graphics section as its templates, each its example and what it is, and the rest with one line a template. */
export function graphicEntries(graphics: string): { entries: DocEntry[]; rest: string } {
  const lines = graphics.split('\n')
  const examples = new Map<string, string>()
  for (const line of lines) {
    const kind = line.match(/^- \{"op":"motion-add","kind":"([a-z0-9-]+)"/)?.[1]
    if (kind && !examples.has(kind)) examples.set(kind, line)
  }
  const listed = lines.indexOf('The templates:')
  const abouts = new Map<string, string>()
  lines.forEach((line, i) => {
    const kind = i > listed ? line.match(/^- ([a-z0-9-]+): /)?.[1] : undefined
    if (kind && examples.has(kind) && !abouts.has(kind)) abouts.set(kind, line)
  })
  const entries = [...examples.keys()].map((kind) => {
    const about = abouts.get(kind) ?? ''
    return {
      names: [kind],
      text: [about.replace(/^- /, '') || kind, `For example: ${examples.get(kind)!.replace(/^- /, '')}`].join('\n'),
      brief: `- ${kind}: ${firstSentence(about.replace(/^- [a-z0-9-]+: /, ''))}`
    }
  })
  // The first template's example stays, so the page shows what a motion-add looks like.
  const shown = examples.values().next().value
  const rest = lines
    .filter((line) => line === shown || (!examples.has(line.match(/^- \{"op":"motion-add","kind":"([a-z0-9-]+)"/)?.[1] ?? '') && !abouts.has(line.match(/^- ([a-z0-9-]+): /)?.[1] ?? '_')))
    .map((line) => (line === 'The templates:' ? `The templates, one line each; read a template's entry before using it (\`cutalong docs aside band\`):\n${entries.map((e) => e.brief).join('\n')}` : line))
    .join('\n')
  return { entries, rest }
}

interface Library {
  sections: PlannerSection[]
  ops: DocEntry[]
  opsAfter: string
  graphics: DocEntry[]
  graphicsRest: string
}

let library: Library | null = null
/** The instructions cut up once: they are the app's own and don't change while it runs. */
function libraryOf(): Library {
  if (library) return library
  const sections = plannerSections()
  const ops = opEntries(sections.find((s) => s.topic === 'operations')?.text ?? '')
  const graphics = graphicEntries(sections.find((s) => s.topic === 'graphics')?.text ?? '')
  library = { sections, ops: ops.entries, opsAfter: ops.after, graphics: graphics.entries, graphicsRest: graphics.rest }
  return library
}

/** What `cutalong docs` with no topic gives: enough to write the usual ops, and where the rest is. */
export function basics(): string {
  const lib = libraryOf()
  const section = (topic: string): string => lib.sections.find((s) => s.topic === topic)?.text ?? ''
  const others = lib.sections.filter((s) => !['edit', 'operations', 'how-to-edit'].includes(s.topic))
  return [
    'How to write ops for Cutalong. `cutalong docs <name>` gives any op, graphic or topic below in full, several at once (`cutalong docs captions camera`).',
    section('edit'),
    `## Operations\nOne line each. One that ends “all of it” has more to it: read that before using the op.\n${lib.ops.map((e) => e.brief).join('\n')}\n${lib.opsAfter}`,
    section('how-to-edit'),
    [
      '## More',
      'Graphics, how they are placed and one line for each: `cutalong docs graphics`. Other topics:',
      ...others.filter((s) => s.topic !== 'graphics').map((s) => `  ${s.topic.padEnd(28)} ${s.title}`),
      '  all                          everything, whole'
    ].join('\n')
  ].join('\n\n')
}

/**
 * `cutalong docs [names…]`: the basics with no name; otherwise each name, an op, a graphic's template or a topic,
 * given whole. The person's own sound effects come with sfx, since its "sound" names one of them.
 */
export async function docs(asked: string, sounds: () => Promise<OwnSound[]> = async () => []): Promise<CliAnswer> {
  const lib = libraryOf()
  const names = asked.toLowerCase().split(/[\s,]+/).filter(Boolean)
  if (names.length === 0) return { ok: true, text: basics(), data: lib.sections.map((s) => s.topic) }
  if (names.includes('all')) return { ok: true, text: lib.sections.map((s) => s.text).join('\n\n') }
  const find = (name: string): string | null => {
    const op = (e: DocEntry): boolean => e.names.includes(name)
    const section = lib.sections.find((s) => s.topic === name)
    if (section) return section.topic === 'graphics' ? lib.graphicsRest : section.text
    const exact = lib.ops.find(op) ?? lib.graphics.find(op)
    if (exact) return exact.text
    const prefix = lib.sections.find((s) => s.topic.startsWith(name))
    if (prefix) return prefix.topic === 'graphics' ? lib.graphicsRest : prefix.text
    return (lib.ops.find((e) => e.names.some((n) => n.startsWith(name))) ?? lib.graphics.find((e) => e.names[0].startsWith(name)))?.text ?? null
  }
  const found = names.map((name) => ({ name, text: find(name) }))
  const missing = found.filter((f) => f.text === null).map((f) => `“${f.name}”`)
  if (missing.length === found.length) {
    return refuse(`There is no ${missing.join(' or ')}. \`cutalong docs\` lists the ops, graphics and topics.`, EXIT.usage)
  }
  const texts = found.flatMap((f) => (f.text ? [f.text] : []))
  if (names.some((n) => n === 'sfx' || n === 'sound' || n === 'sounds')) {
    const own = soundsLines(await sounds())
    if (own.length) texts.push(`The person’s own sound effects, by kind; an sfx op’s "sound" names one by its id:\n${own.join('\n')}`)
  }
  if (missing.length) texts.push(`There is no ${missing.join(' or ')}.`)
  return { ok: true, text: [...new Set(texts)].join('\n\n') }
}
