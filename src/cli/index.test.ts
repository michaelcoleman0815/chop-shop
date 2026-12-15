import { describe, expect, it } from 'vitest'
import { join, resolve } from 'path'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { argsFor, homeDirs, parseArgs, readHandle } from '.'

/** The `cutalong` command's own part (src/cli): reading what Claude Code typed, and where to find the app. */

describe('the cutalong command', () => {
  it('reads the verb, the words after it and its flags', () => {
    expect(parseArgs(['apply', 'Laptop review', 'ops.json', '--base', '3', '--dry-run', '--summary=Tighter'])).toEqual({
      verb: 'apply',
      positional: ['Laptop review', 'ops.json'],
      flags: { base: '3', 'dry-run': true, summary: 'Tighter' }
    })
    expect(parseArgs(['look', 'Pod', '--at', '1:05,b4', '--json'])).toEqual({
      verb: 'look',
      positional: ['Pod'],
      flags: { at: '1:05,b4', json: true }
    })
    expect(parseArgs(['apply', 'x', '-']).positional).toEqual(['x', '-'])
  })

  it('asks the app for each verb with what it needs, and says plainly what is missing', () => {
    const read = (f: string): string => (f === 'ops.json' ? '[{"op":"remove","beats":["b2"]}]' : 'not json')
    expect(argsFor(parseArgs(['apply', 'Pod', 'ops.json', '--base', '2', '--look']), read)).toEqual({
      chat: 'Pod',
      ops: [{ op: 'remove', beats: ['b2'] }],
      base: '2',
      look: true
    })
    expect(() => argsFor(parseArgs(['apply', 'Pod', 'bad.json']), read)).toThrow(/bad\.json isn’t JSON/)
    expect(() => argsFor(parseArgs(['apply', 'Pod']), read)).toThrow(/needs the ops/)
    expect(() => argsFor(parseArgs(['show']), read)).toThrow(/needs a chat/)
    expect(() => argsFor(parseArgs(['render', 'Pod']), read)).toThrow(/There is no “render”/)
    expect(argsFor(parseArgs(['docs', 'graphics']), read)).toEqual({ topic: 'graphics' })
    expect(argsFor(parseArgs(['docs', 'captions', 'aside']), read)).toEqual({ topic: 'captions aside' })
    expect(argsFor(parseArgs(['export', 'Pod', '--preview', '--upload-kit', '--wait', '30']), read)).toEqual({
      chat: 'Pod',
      preview: true,
      uploadKit: true,
      wait: '30'
    })
    expect(argsFor(parseArgs(['wait']), read)).toEqual({ job: '' })
    // Files are named from where the command runs; the app has a folder of its own.
    expect(argsFor(parseArgs(['new', 'a.mov', '/shoot', '--name', 'Pod 2', '--as', 'talking']), read)).toEqual({
      files: [resolve('a.mov'), resolve('/shoot')],
      name: 'Pod 2',
      as: 'talking'
    })
    expect(() => argsFor(parseArgs(['new']), read)).toThrow(/needs footage/)
    expect(argsFor(parseArgs(['add', 'Pod', 'b.mov', '--as', 'broll']), read)).toEqual({ chat: 'Pod', files: [resolve('b.mov')], as: 'broll' })
    expect(() => argsFor(parseArgs(['add', 'Pod']), read)).toThrow(/then the files/)
    expect(argsFor(parseArgs(['run', 'Pod', 'length', '10', 'minutes', '--base', '2']), read)).toEqual({ chat: 'Pod', command: 'length', rest: '10 minutes', base: '2' })
    expect(argsFor(parseArgs(['run', 'Pod', 'music', './bed.mp3']), read)).toMatchObject({ rest: resolve('bed.mp3') })
    expect(argsFor(parseArgs(['run', 'Pod']), read)).toEqual({ chat: 'Pod', command: '', rest: '' })
    expect(argsFor(parseArgs(['jobs']), read)).toEqual({})
  })

  it('looks for the app’s folder where the skill says first, then where Cutalong keeps it', () => {
    expect(homeDirs({ CUTALONG_HOME: '/x/Cutalong' }, 'darwin', '/Users/me')).toEqual([
      '/x/Cutalong',
      join('/Users/me/Library/Application Support', 'Cutalong'),
      join('/Users/me/Library/Application Support', 'Chop Shop'),
      join('/Users/me/Library/Application Support', 'chop-shop')
    ])
    expect(homeDirs({ APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'win32', 'C:\\Users\\me')[0]).toBe(join('C:\\Users\\me\\AppData\\Roaming', 'Cutalong'))
  })

  it('finds the running app’s handle, but never the one that just failed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cutalong-handle-'))
    try {
      writeFileSync(join(dir, 'cli.json'), JSON.stringify({ socket: '/s', token: 'a', pid: process.pid, version: '1', protocol: 1 }))
      expect(readHandle([dir])).toMatchObject({ token: 'a' })
      expect(readHandle([dir], 'a')).toBeNull()
      writeFileSync(join(dir, 'cli.json'), JSON.stringify({ socket: '/s', token: 'b', pid: 2 ** 22 + 7, version: '1', protocol: 1 }))
      expect(readHandle([dir])).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
