import type { EditDoc } from '../../../shared/edit'
import type { WindowAnswer, WindowAsk } from '../../../shared/cli/window'

/**
 * The window's side of Claude Code's changes through the `cutalong` command
 * (main/cli-bridge, shared/cli/window). The chat open here is changed here,
 * only while its edit is still the one handed out and nothing is running in
 * it; a chat main is changing in its file is not opened until main is done,
 * so neither ever writes over the other.
 */

/** Chats held from opening while main changes their files; let go by main, or after a minute in any case. */
const holds = new Map<string, { release: () => void; done: Promise<void> }>()
const HOLD_MS = 60_000

export function hold(path: string): void {
  if (holds.has(path)) return
  let let_go = (): void => undefined
  const done = new Promise<void>((resolve) => (let_go = resolve))
  const timer = setTimeout(() => letGo(path), HOLD_MS)
  holds.set(path, {
    done,
    release: () => {
      clearTimeout(timer)
      let_go()
    }
  })
}

export function letGo(path: string): void {
  const h = holds.get(path)
  if (!h) return
  holds.delete(path)
  h.release()
}

/** Settles once main has finished with this chat's file: what opening it waits on. */
export function whenFree(path: string): Promise<void> {
  return holds.get(path)?.done ?? Promise.resolve()
}

/** The window as an ask finds it. */
export interface WindowNow {
  /** The chat open, if any. */
  chat: { path: string; name: string } | null
  /** Its edit as the window has it. */
  doc: EditDoc | null
  /** The edit open is one of the chat's clips (/clipping), not its own. */
  clip: boolean
  /** Another chat is being opened or made. */
  changing: boolean
  /** Why nothing should change now: work running in the chat. */
  busy: string | null
}

export interface WindowActions {
  /** Makes the edit the window's, saved as the window saves it. */
  setDoc: (doc: EditDoc) => void
  /** Says a line in the chat. */
  say: (line: string) => void
  /** Opens a chat; why not, when it can't be now. */
  show: (path: string) => Promise<string | null>
  /** Reads the list of chats again. */
  refresh: () => void
}

export const OPENING = 'Cutalong is opening a chat. Try again in a moment.'
export const CLIP_OPEN = 'A clip from this chat is open in Cutalong. Go back to the chat’s own edit there first.'
export const CHANGED = 'The edit changed in Cutalong meanwhile. Run `cutalong show` again.'
export const NOT_OPEN = 'The chat isn’t open in Cutalong any more. Run `cutalong show` again.'

/**
 * One ask answered. `taken` remembers, per chat, the edit handed out last, so a change is kept only on the edit it
 * was made from.
 */
export async function answerAsk(
  ask: WindowAsk,
  now: () => WindowNow,
  act: WindowActions,
  taken: Map<string, EditDoc | null>
): Promise<WindowAnswer> {
  switch (ask.kind) {
    case 'open':
      return { kind: 'open', chat: now().chat }
    case 'take': {
      const w = now()
      if (w.changing) return { kind: 'take', open: true, doc: null, busy: OPENING, clip: false }
      if (w.chat?.path !== ask.path) {
        hold(ask.path)
        return { kind: 'take', open: false }
      }
      taken.set(ask.path, w.doc)
      return { kind: 'take', open: true, doc: w.doc, busy: w.busy ?? (w.clip ? CLIP_OPEN : null), clip: w.clip }
    }
    case 'put': {
      const w = now()
      const was = taken.get(ask.path)
      taken.delete(ask.path)
      if (w.chat?.path !== ask.path) return { kind: 'put', refused: NOT_OPEN }
      if (w.busy) return { kind: 'put', refused: w.busy }
      if (w.clip) return { kind: 'put', refused: CLIP_OPEN }
      if (was === undefined || w.doc !== was) return { kind: 'put', refused: CHANGED }
      act.setDoc(ask.doc)
      act.say(ask.line)
      return { kind: 'put', refused: null }
    }
    case 'release':
      letGo(ask.path)
      return { kind: 'release' }
    case 'show':
      return { kind: 'show', refused: await act.show(ask.path) }
    case 'changed':
      act.refresh()
      return { kind: 'changed' }
  }
}
