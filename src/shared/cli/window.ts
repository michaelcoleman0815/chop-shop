import type { EditDoc } from '../edit'

/**
 * What main asks the window on behalf of Claude Code's `cutalong` command
 * (main/cli-bridge), and what the window answers (renderer cli-requests): the
 * window holds the chat open in it, so a change to that chat is made there,
 * and a chat about to be changed in its file is not opened until it has been.
 */
export type WindowAsk =
  | { kind: 'open' }
  | { kind: 'take'; path: string }
  | { kind: 'put'; path: string; doc: EditDoc; line: string }
  | { kind: 'release'; path: string }
  | { kind: 'show'; path: string }
  | { kind: 'changed'; path: string }

export type WindowAnswer =
  | { kind: 'open'; chat: { path: string; name: string } | null }
  | { kind: 'take'; open: true; doc: EditDoc | null; busy: string | null; clip: boolean }
  | { kind: 'take'; open: false }
  | { kind: 'put'; refused: string | null }
  | { kind: 'release' }
  | { kind: 'show'; refused: string | null }
  | { kind: 'changed' }

export interface WindowRequest {
  id: string
  ask: WindowAsk
}

export interface WindowReply {
  id: string
  answer: WindowAnswer
}
