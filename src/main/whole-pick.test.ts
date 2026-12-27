import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const os = await import('os')
  return { app: { getPath: () => os.tmpdir(), isPackaged: false, getAppPath: () => process.cwd() }, ipcMain: { handle: () => undefined }, safeStorage: { isEncryptionAvailable: () => false } }
})
vi.mock('./apikey', () => ({ readApiKey: () => 'sk-ant-api03-test', hasApiKey: () => true }))

import { wholeLines } from '../shared/clipping/whole'
import { MODEL } from './planner'
import { cutOf, pickWhole } from './whole-pick'

/** The question as Claude gets it, through the real SDK with the network stood in for. */
const words = Array.from({ length: 60 }, (_, s) => `This is line ${s + 1} of it.`.split(' ').map((text, i) => ({ text, startSec: 5 + s * 4 + i * 0.4, endSec: 5.3 + s * 4 + i * 0.4 }))).flat()

afterEach(() => vi.unstubAllGlobals())

describe('the sermon inside a service, picked by Claude', () => {
  it('is asked for by line, with what’s sung, what was said before and what was asked, and comes back as a cut', async () => {
    const sent: { model: string; system: string; messages: { content: string }[] }[] = []
    const answer = { title: 'Line by line.', first: 11, last: 50, leaveOut: [{ from: 20, to: 22, what: 'the sound desk' }] }
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)))
      const message = { id: 'msg', type: 'message', role: 'assistant', model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } }
      const events = [
        { type: 'message_start', message },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: JSON.stringify(answer) } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } },
        { type: 'message_stop' }
      ]
      return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    })
    const pick = await pickWhole(words, { model: MODEL, ask: 'keep the bread story', lessons: 'Approved: one like it', sung: [{ startSec: 0, endSec: 65 }] })
    const [{ messages, model }] = sent
    expect(model).toBe(MODEL)
    expect(messages[0].content).toContain('11 [0:45] This is line 11 of it.')
    expect(messages[0].content).toContain('Sung, not spoken, and never part of the message:\n- 0:00 to 1:05')
    expect(messages[0].content).toContain('Approved: one like it')
    expect(messages[0].content).toContain('<asked-for>\nkeep the bread story\n</asked-for>')

    const cut = cutOf(pick, words, 260, null)
    expect(cut.title).toBe('Line by line')
    expect(cut.stretches).toHaveLength(2)
    expect(wholeLines(words)).toHaveLength(60)
    expect(cut.stretches[0].startSec).toBeLessThanOrEqual(45)
    expect(cut.left).toMatchObject([{ what: 'the sound desk' }])
    expect(cut.durationSec).toBeGreaterThan(140)
  })

  it('is said to be missing when what’s left isn’t a sermon', () => {
    expect(() => cutOf({ title: 'x', first: 3, last: 6, leaveOut: [] }, words, 260, null)).toThrow('No sermon was found in it.')
    expect(() => cutOf({ title: 'x', first: 0, last: 0, leaveOut: [] }, words, 260, null)).toThrow('No sermon was found in it.')
  })
})
