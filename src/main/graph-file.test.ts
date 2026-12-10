import { existsSync, readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'
import { graphInFile, mostArgs } from './cut-render'

/**
 * A filter graph too long for a command line goes to ffmpeg in a file: a blurred camera move repeats its expressions
 * for each moment of its shutter, and an edit with many of them ran past what a Mac starts a program with (E2BIG).
 */
describe('a filter graph too long for a command line', () => {
  it('goes in a file, read with -filter_complex_script, and the file is gone afterwards', async () => {
    const graph = `[0:v]${'null,'.repeat(Math.ceil(mostArgs(process.platform) / 5))}null[out]`
    const given = ['-i', 'in.mp4', '-filter_complex', graph, '-map', '[out]', 'out.mp4']
    const { args, done } = await graphInFile(given)
    expect(args).not.toContain('-filter_complex')
    const i = args.indexOf('-filter_complex_script')
    expect(i).toBe(2)
    expect(readFileSync(args[i + 1], 'utf8')).toBe(graph)
    expect(args.slice(i + 2)).toEqual(['-map', '[out]', 'out.mp4'])
    await done()
    expect(existsSync(args[i + 1])).toBe(false)
  })

  it('stays on the command line when it fits', async () => {
    const given = ['-i', 'in.mp4', '-filter_complex', '[0:v]null[out]', '-map', '[out]', 'out.mp4']
    expect((await graphInFile(given)).args).toEqual(given)
  })
})
