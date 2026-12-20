import { childOf, childrenOf, pathOf, textOf, type XmlNode } from './xml'
import { parseXmeml } from './xmeml'

/**
 * What a Premiere sequence is, as one line of text to compare: two exports of
 * a sequence nobody has touched come to the same one, whatever ids, dates and
 * playhead Premiere wrote in each, and any cut, move, effect or word changed
 * on it comes to another. Hashed by whoever keeps it.
 */
export function sequenceSignature(text: string): string | null {
  const seq = parseXmeml(text)
  if (!seq) return null
  const files = new Map<string, string>()
  const fileOf = (item: XmlNode): string => {
    const f = childOf(item, 'file')
    if (!f) return ''
    const path = textOf(f, 'pathurl')
    if (path) files.set(f.attrs.id ?? '', path)
    return files.get(f.attrs.id ?? '') ?? ''
  }
  /** An effect's own text, less the ids and hashes that can be new in every export of the same thing. */
  const plain = (n: XmlNode): string =>
    text.slice(n.start, n.end).replace(/\sid\s*=\s*"[^"]*"/g, '').replace(/<hash>[^<]*<\/hash>/g, '').replace(/\s+/g, ' ')
  const item = (c: XmlNode): string =>
    [
      c.name,
      ...['enabled', 'start', 'end', 'in', 'out', 'alignment'].map((k) => textOf(c, k) ?? ''),
      // A name Premiere gives the text itself, so it changes with it.
      textOf(c, 'name') ?? '',
      fileOf(c),
      ...[...childrenOf(c, 'filter'), ...childrenOf(c, 'effect')].map(plain)
    ].join('|')
  const tracks = (kind: XmlNode | null): string[] =>
    childrenOf(kind, 'track').map((t) =>
      [textOf(t, 'enabled') ?? '', ...t.children.filter((c) => /^(clipitem|generatoritem|transitionitem)$/.test(c.name)).map(item)].join('\n')
    )
  const size = pathOf(seq.at.video, 'format', 'samplecharacteristics')
  return [
    `${textOf(size, 'width')}x${textOf(size, 'height')} ${seq.timebase} ${seq.ntsc}`,
    ...tracks(seq.at.video),
    '--',
    ...tracks(seq.at.audio)
  ].join('\n')
}
