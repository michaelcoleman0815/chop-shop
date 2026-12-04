/**
 * How the `cutalong` command (src/cli) and the running app (main/control.ts)
 * talk: one line of JSON asked over a socket only this person can use, lines
 * of progress back, then one line with the answer. The command does nothing
 * itself; everything happens in the app, the same way the window does it.
 * No Node or Electron here: both sides share it.
 */

/** Raised when what is asked or answered changes shape, so an old command and a new app say so plainly. */
export const PROTOCOL = 1

/** The longest line either side reads: ops with drawn graphics in them, or a dozen stills, fit well inside it. */
export const MAX_LINE = 16 * 1024 * 1024

/** The command's exit codes. */
export const EXIT = {
  done: 0,
  /** The app said no: an op that doesn't fit, an edit changed since it was read, work running in the chat. */
  refused: 1,
  /** The command was asked wrongly. */
  usage: 2,
  /** The app isn't running and couldn't be started, or couldn't be reached. */
  unreachable: 3
} as const
export type ExitCode = (typeof EXIT)[keyof typeof EXIT]

/** What the app leaves in its folder while it listens, for the command to find it: `<userData>/cli.json`, readable by this person only. */
export interface CliHandle {
  /** The socket's path (a named pipe's on Windows). */
  socket: string
  token: string
  pid: number
  version: string
  protocol: number
}

export const HANDLE_FILE = 'cli.json'

export interface CliRequest {
  id: string
  token: string
  protocol: number
  verb: string
  args: Record<string, unknown>
}

/** A file the app made for the command to write where Claude can open it: a still, as base64. */
export interface CliFile {
  name: string
  base64: string
}

export type CliMessage =
  | { id: string; kind: 'progress'; stage: string; percent: number | null }
  | { id: string; kind: 'result'; ok: true; text: string; data?: unknown; files?: CliFile[] }
  | { id: string; kind: 'result'; ok: false; message: string; code: ExitCode }

/** What a verb answers: words for Claude to read, what a script would want with --json, and any stills. */
export type CliAnswer =
  | { ok: true; text: string; data?: unknown; files?: CliFile[] }
  | { ok: false; message: string; code?: ExitCode }

export const refuse = (message: string, code: ExitCode = EXIT.refused): CliAnswer => ({ ok: false, message, code })
