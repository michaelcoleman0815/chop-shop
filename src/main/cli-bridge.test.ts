import type { WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { cliBridge } from './cli-bridge'
import type { EditDoc } from '../shared/edit'
import type { WindowRequest } from '../shared/cli/window'

const doc = {} as EditDoc

/** A bridge whose window can be opened: it shows the chat it's asked to, once it has said it's ready. */
function setup() {
  let page: WebContents | null = null
  const asked: string[] = []
  const send = (_channel: string, { id, ask }: WindowRequest): void => {
    asked.push(ask.kind)
    bridge.answered({ id, answer: { kind: 'show', refused: null } })
  }
  const open = vi.fn(() => {
    page = { isDestroyed: () => false, send } as unknown as WebContents
    setTimeout(() => bridge.ready(), 5)
  })
  const bridge = cliBridge(() => page, open)
  return { bridge, open, asked }
}

describe('Claude Code while Cutalong has no window', () => {
  it('changes a chat in its own file, with no window opened for it', async () => {
    const { bridge, open } = setup()
    expect(await bridge.open()).toBeNull()
    expect(await bridge.take('/c/a.cutalong')).toEqual({ open: false })
    await bridge.release('/c/a.cutalong')
    bridge.changed('/c/a.cutalong')
    expect(open).not.toHaveBeenCalled()
  })

  it('opens the window for a chat it’s asked to show', async () => {
    const { bridge, open, asked } = setup()
    expect(await bridge.show('/c/a.cutalong')).toBeNull()
    expect(open).toHaveBeenCalledTimes(1)
    expect(asked).toEqual(['show'])
  })

  it('says at once that a window closed under a change', async () => {
    const { bridge, open } = setup()
    await expect(bridge.put('/c/a.cutalong', doc, 'Cut it')).rejects.toThrow('window is closed')
    expect(open).not.toHaveBeenCalled()
  })
})
