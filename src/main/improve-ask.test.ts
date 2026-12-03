import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const os = await import('os')
  return {
    app: { getPath: () => os.tmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
    ipcMain: { handle: () => undefined },
    safeStorage: { isEncryptionAvailable: () => false }
  }
})
vi.mock('./apikey', () => ({ readApiKey: () => null, hasApiKey: () => false }))

import { keyMessage } from '../shared/setup'
import { improveAsk, IMPROVE_SYSTEM, improveRequest, readImproved, type ImproveInput } from './improve-ask'
import { MODEL } from './planner'

/**
 * Improve on Start (main/improve-ask.ts): what was typed, written out by
 * Claude for the person to read and change before it goes. Through the real
 * SDK, with the network stood in for.
 */

const ASK = 'Make a vertical Short under a minute. Open on the best line and show captions one word at a time. It’s about '

const INPUT: ImproveInput = {
  ask: `${ASK}Google’s new laptop`,
  kind: 'Short',
  channel: { name: 'Mike Tech', niche: 'tech', voice: 'Quick and dry, no hype.' },
  commands: [{ command: 'shorts', summary: 'Vertical cuts under a minute' }]
}

const BETTER =
  'Make a vertical Short under a minute that opens on my best line in the first two seconds. Cut every pause, keep me centred, and show captions one word at a time, lit as I say them. It’s about Google’s new laptop'

const message = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function standIn(answer: () => Response): { fetch: typeof fetch; sent: Record<string, unknown>[] } {
  const sent: Record<string, unknown>[] = []
  const spy = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return answer()
  })
  return { fetch: spy as unknown as typeof fetch, sent }
}

const answered = (ask: string, stop = 'end_turn') => () =>
  message({
    id: 'msg_improve',
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content: [{ type: 'text', text: JSON.stringify({ ask }) }],
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 }
  })

describe('Improve on Start', () => {
  it('sends the kind picked, the channel, the presets and the words as typed', () => {
    expect(improveRequest(INPUT)).toBe(
      [
        '<kind>Short</kind>',
        '<channel>\nname: Mike Tech\nkind of videos: tech\nhow edits should sound: Quick and dry, no hype.\n</channel>',
        '<commands>\nshorts: Vertical cuts under a minute\n</commands>',
        `<typed>\n${INPUT.ask}\n</typed>`
      ].join('\n\n')
    )
    // No kind and an empty channel send only the words.
    expect(improveRequest({ ask: 'tighten it', kind: null, channel: { name: '', niche: '', voice: '' } })).toBe(
      '<typed>\ntighten it\n</typed>'
    )
  })

  it('tells Claude to keep every request and the topic, ask only for what Cutalong does, and write as the person', () => {
    expect(IMPROVE_SYSTEM).toMatch(/Never drop a request, never change their topic/)
    expect(IMPROVE_SYSTEM).toMatch(/Ask only for what Cutalong does/)
    expect(IMPROVE_SYSTEM).toMatch(/first person/)
    expect(IMPROVE_SYSTEM).toMatch(/end yours with those same unfinished words/)
  })

  it('keeps an open ask open, with the caret ready after it', () => {
    // Typed open, and Claude's version ends open: a space after it.
    expect(readImproved(ASK, 'Make a vertical Short. It’s about')).toBe('Make a vertical Short. It’s about ')
    // Typed open, and Claude closed it: the open words go back on the end.
    expect(readImproved(ASK, 'Make a vertical Short that opens on my best line.')).toBe(
      'Make a vertical Short that opens on my best line. It’s about '
    )
    // Typed finished: Claude's version as it is, in one paragraph.
    expect(readImproved('Cut my pauses.', 'Cut my pauses and ums.\n\nAdd captions.')).toBe('Cut my pauses and ums. Add captions.')
    // Nothing usable keeps the words.
    expect(readImproved('Cut my pauses.', '  ')).toBe('Cut my pauses.')
  })

  it('asks Claude once, cheaply, and gives back its version', async () => {
    const net = standIn(answered(BETTER))
    const r = await improveAsk(INPUT, { key: () => 'sk-ant-test', fetch: net.fetch })
    expect(r).toEqual({ ok: true, ask: BETTER })
    expect(net.sent).toHaveLength(1)
    const body = net.sent[0]
    expect(body.model).toBe(MODEL)
    expect(body.output_config).toMatchObject({ effort: 'low' })
    expect(JSON.stringify(body.messages)).toContain('<kind>Short</kind>')
  })

  it('says why when there is no key, Claude declines, or there were no words', async () => {
    expect(await improveAsk(INPUT, { key: () => null })).toEqual({ ok: false, message: keyMessage('none'), keyState: 'none' })
    const declined = await improveAsk(INPUT, { key: () => 'sk-ant-test', fetch: standIn(answered('', 'refusal')).fetch })
    expect(declined).toMatchObject({ ok: false, message: expect.stringMatching(/send it as it is/) })
    const net = standIn(answered(BETTER))
    expect(await improveAsk({ ...INPUT, ask: '  ' }, { key: () => 'sk-ant-test', fetch: net.fetch })).toEqual({ ok: true, ask: '  ' })
    expect(net.sent).toHaveLength(0)
  })
})
