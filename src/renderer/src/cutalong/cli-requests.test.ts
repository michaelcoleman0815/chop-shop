import { describe, expect, it, vi } from 'vitest'
import { createDoc, type EditDoc } from '../../../shared/edit'
import { answerAsk, CHANGED, CLIP_OPEN, NOT_OPEN, OPENING, whenFree, type WindowNow } from './cli-requests'

/**
 * The window's side of Claude Code's changes (cli-requests.ts): the chat open
 * here is changed here only on the edit it handed out and while nothing runs
 * in it, and a chat changed in its file waits to be opened until that is done.
 */

const edit = (): EditDoc =>
  createDoc({ id: 'e', title: 'E', source: { id: 's1', path: '/a.mov', durationSec: 5, width: 1920, height: 1080, fps: 30 }, words: [] })

function windowWith(state: Partial<WindowNow>) {
  const now: WindowNow = { chat: { path: '/c/a.cutalong', name: 'A' }, doc: edit(), clip: false, changing: false, busy: null, ...state }
  const act = { setDoc: vi.fn(), say: vi.fn(), show: vi.fn(async () => null), refresh: vi.fn() }
  const taken = new Map<string, EditDoc | null>()
  return { now, act, taken, ask: (a: Parameters<typeof answerAsk>[0]) => answerAsk(a, () => now, act, taken) }
}

describe('the window answering Claude Code', () => {
  it('hands out the open chat’s edit, and keeps a change made from it', async () => {
    const w = windowWith({})
    expect(await w.ask({ kind: 'take', path: '/c/a.cutalong' })).toEqual({ kind: 'take', open: true, doc: w.now.doc, busy: null, clip: false })
    const next = { ...w.now.doc!, title: 'Next' }
    expect(await w.ask({ kind: 'put', path: '/c/a.cutalong', doc: next, line: 'Claude Code made v2.' })).toEqual({ kind: 'put', refused: null })
    expect(w.act.setDoc).toHaveBeenCalledWith(next)
    expect(w.act.say).toHaveBeenCalledWith('Claude Code made v2.')
  })

  it('refuses a change once the edit has moved on, the chat has gone, or work is running', async () => {
    const moved = windowWith({})
    await moved.ask({ kind: 'take', path: '/c/a.cutalong' })
    moved.now.doc = edit()
    expect(await moved.ask({ kind: 'put', path: '/c/a.cutalong', doc: edit(), line: '' })).toEqual({ kind: 'put', refused: CHANGED })

    const gone = windowWith({})
    await gone.ask({ kind: 'take', path: '/c/a.cutalong' })
    gone.now.chat = null
    expect(await gone.ask({ kind: 'put', path: '/c/a.cutalong', doc: edit(), line: '' })).toEqual({ kind: 'put', refused: NOT_OPEN })

    const busy = windowWith({ busy: 'Working.' })
    expect(await busy.ask({ kind: 'take', path: '/c/a.cutalong' })).toMatchObject({ busy: 'Working.' })
    expect(await busy.ask({ kind: 'put', path: '/c/a.cutalong', doc: edit(), line: '' })).toEqual({ kind: 'put', refused: 'Working.' })
    expect(busy.act.setDoc).not.toHaveBeenCalled()

    expect(await windowWith({ clip: true }).ask({ kind: 'take', path: '/c/a.cutalong' })).toMatchObject({ busy: CLIP_OPEN })
    expect(await windowWith({ changing: true }).ask({ kind: 'take', path: '/c/a.cutalong' })).toMatchObject({ busy: OPENING })
  })

  it('holds a chat changed in its file from opening until main lets it go', async () => {
    const w = windowWith({})
    expect(await w.ask({ kind: 'take', path: '/c/b.cutalong' })).toEqual({ kind: 'take', open: false })
    let opened = false
    const opening = whenFree('/c/b.cutalong').then(() => (opened = true))
    await Promise.resolve()
    expect(opened).toBe(false)
    await w.ask({ kind: 'release', path: '/c/b.cutalong' })
    await opening
    expect(opened).toBe(true)
    await expect(whenFree('/c/other.cutalong')).resolves.toBeUndefined()
  })

  it('says which chat is open, opens one when asked, and reads the list again', async () => {
    const w = windowWith({})
    expect(await w.ask({ kind: 'open' })).toEqual({ kind: 'open', chat: { path: '/c/a.cutalong', name: 'A' } })
    expect(await w.ask({ kind: 'show', path: '/c/b.cutalong' })).toEqual({ kind: 'show', refused: null })
    expect(w.act.show).toHaveBeenCalledWith('/c/b.cutalong')
    await w.ask({ kind: 'changed', path: '/c/b.cutalong' })
    expect(w.act.refresh).toHaveBeenCalled()
  })
})
