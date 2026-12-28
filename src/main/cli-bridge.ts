import { randomUUID } from 'crypto'
import type { WebContents } from 'electron'
import type { WindowAnswer, WindowAsk, WindowReply } from '../shared/cli/window'
import type { CliWindow } from './cli-verbs'

/**
 * Claude Code's changes, handed to the window that holds the chat (shared/cli/window): asked over `cli:ask`,
 * answered over `cli:answer`, once the window has said it is ready (`cli:ready`, after it has opened the chat it
 * reopens at launch). Nothing waits for ever: an ask the window doesn't answer fails with a sentence.
 *
 * With no window (main/background) no chat is open in one, so a change goes straight into the chat's file. Only a chat
 * to be shown opens the window.
 */

const READY_WAIT_MS = 30_000
const ANSWER_WAIT_MS = 20_000
const CLOSED = 'Cutalong’s window is closed. Open Cutalong and try again.'

export interface Bridge extends CliWindow {
  /** The window's answer to an ask (`cli:answer`). */
  answered(reply: WindowReply): void
  /** The window is ready for asks (`cli:ready`): after a launch, or after it reloads. */
  ready(): void
  /** The window went: everything waiting fails. */
  gone(): void
}

/** What a window with nothing open in it would answer. */
function noWindow(ask: WindowAsk): WindowAnswer | null {
  if (ask.kind === 'open') return { kind: 'open', chat: null }
  if (ask.kind === 'take') return { kind: 'take', open: false }
  if (ask.kind === 'release' || ask.kind === 'changed') return { kind: ask.kind }
  return null
}

export function cliBridge(contents: () => WebContents | null, openWindow: () => void): Bridge {
  const waiting = new Map<string, { resolve: (a: WindowAnswer) => void; reject: (e: Error) => void }>()
  let isReady = false
  let readyWaiters: (() => void)[] = []

  const whenReady = (): Promise<void> =>
    isReady
      ? Promise.resolve()
      : new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Cutalong’s window isn’t ready yet. Try again in a moment.')), READY_WAIT_MS)
          readyWaiters.push(() => {
            clearTimeout(timer)
            resolve()
          })
        })

  const ask = async (a: WindowAsk): Promise<WindowAnswer> => {
    if (!contents()) {
      const answer = noWindow(a)
      if (answer) return answer
      if (a.kind !== 'show') throw new Error(CLOSED)
      openWindow()
    }
    await whenReady()
    const wc = contents()
    if (!wc || wc.isDestroyed()) throw new Error(CLOSED)
    const id = randomUUID()
    return new Promise<WindowAnswer>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error('Cutalong’s window didn’t answer. Try again.'))
      }, ANSWER_WAIT_MS)
      waiting.set(id, {
        resolve: (answer) => {
          clearTimeout(timer)
          resolve(answer)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        }
      })
      wc.send('cli:ask', { id, ask: a })
    })
  }

  const expect = <K extends WindowAnswer['kind']>(answer: WindowAnswer, kind: K): Extract<WindowAnswer, { kind: K }> => {
    if (answer.kind !== kind) throw new Error('Cutalong’s window answered something else.')
    return answer as Extract<WindowAnswer, { kind: K }>
  }

  return {
    answered: (reply) => {
      const w = waiting.get(reply?.id)
      if (!w) return
      waiting.delete(reply.id)
      w.resolve(reply.answer)
    },
    ready: () => {
      isReady = true
      const now = readyWaiters
      readyWaiters = []
      for (const go of now) go()
    },
    gone: () => {
      isReady = false
      for (const [id, w] of waiting) {
        waiting.delete(id)
        w.reject(new Error('Cutalong’s window closed while it was being asked. Try again.'))
      }
    },
    open: async () => expect(await ask({ kind: 'open' }), 'open').chat,
    take: async (path) => {
      const a = expect(await ask({ kind: 'take', path }), 'take')
      return a.open ? { open: true, doc: a.doc, busy: a.busy, clip: a.clip } : { open: false }
    },
    put: async (path, doc, line) => expect(await ask({ kind: 'put', path, doc, line }), 'put').refused,
    release: async (path) => {
      expect(await ask({ kind: 'release', path }), 'release')
    },
    show: async (path) => expect(await ask({ kind: 'show', path }), 'show').refused,
    changed: (path) => {
      void ask({ kind: 'changed', path }).catch(() => undefined)
    }
  }
}
