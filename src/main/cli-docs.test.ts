import { describe, expect, it } from 'vitest'
import { EXIT } from '../shared/cli/protocol'
import { basics, docs, graphicEntries, opEntries } from './cli-docs'
import { plannerSections } from './planner-prompt'

/**
 * `cutalong docs` (main/cli-docs): the in-app editor's own instructions, cut so Claude Code reads the basics once and
 * the rest only for what it uses, with nothing of them lost on the way.
 */

const section = (topic: string): string => plannerSections().find((s) => s.topic === topic)!.text

describe('cutalong docs', () => {
  it('gives the basics with no topic: the edit, a line for every op, how to edit, and where the rest is', async () => {
    const a = await docs('')
    expect(a.ok).toBe(true)
    if (!a.ok) return
    expect(a.text).toBe(basics())
    expect(a.text).toContain(section('edit'))
    expect(a.text).toContain(section('how-to-edit'))
    expect(a.text).toMatch(/Ops apply in order/)
    for (const op of ['remove', 'strike', 'unstrike', 'split', 'treat', 'captions', 'camera', 'sfx', 'look', 'fill']) {
      expect(a.text, op).toMatch(new RegExp(`\\{"op":"${op}"`))
    }
    // A short op is whole; a long one has its first sentence and where the rest is.
    expect(a.text).toContain(opEntries(section('operations')).entries.find((e) => e.names[0] === 'split')!.text)
    expect(a.text).toMatch(/"uppercase":false\}\}: positions are top, middle, chest, bottom\. \(all of it: `cutalong docs captions`\)/)
    expect(a.text).toMatch(/cutalong docs graphics/)
    expect(a.text).toMatch(/scene-effects/)
    // Well under what reading the edit, operations and how-to-edit whole costs (about 60% of it as they stand).
    expect(a.text.length).toBeLessThan((section('edit').length + section('operations').length + section('how-to-edit').length) * 0.7)
  })

  it('loses no line of the operations, or of the graphics, in cutting them up', () => {
    const ops = section('operations')
    const { entries, after } = opEntries(ops)
    expect(entries.length).toBeGreaterThan(25)
    const back = [...entries.map((e) => e.text).join('\n').split('\n'), ...after.split('\n')]
    for (const line of ops.split('\n').slice(1).filter((l) => l.trim())) expect(back, line.slice(0, 60)).toContain(line)

    const graphics = section('graphics')
    const g = graphicEntries(graphics)
    expect(g.entries.length).toBeGreaterThan(20)
    const kept = `${g.rest}\n${g.entries.map((e) => e.text).join('\n')}`
    for (const line of graphics.split('\n').filter((l) => l.trim() && l !== 'The templates:')) {
      expect(kept.includes(line) || kept.includes(line.replace(/^- /, '')), line.slice(0, 60)).toBe(true)
    }
    expect(g.rest.length).toBeLessThan(graphics.length / 3)
  })

  it('gives ops, graphics and topics by name, several at once', async () => {
    const a = await docs('captions aside')
    expect(a.ok && a.text).toMatch(/"preset":"hierarchy"/)
    expect(a.ok && a.text).toMatch(/^aside: Something built in the empty side/m)
    expect(a.ok && a.text).toMatch(/For example: \{"op":"motion-add","kind":"aside"/)
    const g = await docs('graphics')
    expect(g.ok && g.text).toMatch(/^## Graphics/)
    expect(g.ok && g.text).toMatch(/- aside: Something built in the empty side of the frame/)
    expect(g.ok && g.text).not.toMatch(/"kind":"aside"/)
    // One example stays, so the page shows what a motion-add is.
    expect(g.ok && g.text.match(/\{"op":"motion-add"/g)).toHaveLength(1)
    expect((await docs('operations')).ok && (await docs('operations'))).toMatchObject({ text: section('operations') })
    expect(await docs('unstrike')).toMatchObject({ ok: true, text: expect.stringMatching(/"op":"strike"/) })
    const all = await docs('all')
    expect(all.ok && all.text).toContain(section('graphics'))
  })

  it('says what it doesn’t have, and leaves out what is the app’s alone', async () => {
    expect(await docs('nonsense')).toMatchObject({ ok: false, code: EXIT.usage })
    expect((await docs('when-to-ask')).ok).toBe(false)
    const some = await docs('captions nonsense')
    expect(some.ok && some.text).toMatch(/There is no “nonsense”\.$/)
  })
})
