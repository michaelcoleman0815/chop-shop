/**
 * The Cutalong panel in Premiere: what it shows, what it asks and what it is
 * told to do, shared by the app (main/premiere-panel), the panel's script
 * and its page (src/premiere-panel). The app does the thinking and says what
 * is on screen; the panel draws it and works Premiere.
 */

/** Goes up when an older panel could no longer talk to the app. */
export const PANEL_PROTOCOL = 1
/** Where the app listens, the first of these that is free. Premiere lets the panel reach only what its manifest names. */
export const PANEL_PORTS = [47821, 47822, 47823] as const
export const PANEL_ID = 'io.cutalong.premiere'
export const PANEL_NAME = 'Cutalong'
/** The header every call carries the panel's token in. */
export const PANEL_TOKEN = 'x-cutalong-panel'

export interface PanelSequence {
  guid: string
  name: string
  seconds: number
}

/** What is picked on Premiere's timeline, in seconds of the sequence. */
export interface PanelPicked {
  clips: number
  from: number
  to: number
}

export interface PanelLine {
  /** Its first word's id, which names it. */
  id: string
  parts: { text: string; cut: boolean }[]
  cut: boolean
}

export interface PanelButton {
  label: string
  event: PanelEvent
}

export interface PanelStep {
  text: string
  done: boolean
}

export type PanelItem =
  | { kind: 'you'; text: string; picked?: string }
  | {
      kind: 'reply'
      text: string
      /** A quieter line under it: what a price is made of. */
      aside?: string
      error?: boolean
      /** What can be answered to it, the first one the likely one. Only the newest reply's are shown. */
      actions?: PanelButton[]
    }

export interface PanelView {
  /** The sequence open in Premiere. */
  sequence: { name: string; length: string } | null
  /** What was asked and answered about it, oldest first; empty on a sequence nothing was asked of yet. */
  items: PanelItem[]
  /** What is being done now: nothing else can be asked until it is. */
  work: { steps: PanelStep[]; percent: number | null; note: string } | null
  script: { lines: PanelLine[]; runs: string } | null
  /** The one button at the foot. */
  foot: { label: string; note: string; event: PanelEvent } | null
  /** What to ask next, as commands. */
  next: string[]
  placeholder: string
}

/** What the person does in the panel. */
export type PanelEvent =
  | { type: 'ask'; text: string; picked?: PanelPicked | null }
  /** A line clicked: the playhead goes to it. */
  | { type: 'line'; id: string }
  /** A line cut, or brought back. */
  | { type: 'flip'; id: string }
  | { type: 'make' }
  /** The sequence read again after it was changed in Premiere, then what was asked. */
  | { type: 'again' }
  /** A price agreed to. */
  | { type: 'agree'; quality: string; most: number }
  | { type: 'reset' }

/** What the app has the panel do in Premiere. */
export type PanelJob =
  /** The sequence as xmeml at `path`, with the names of every sequence in its project. */
  | { id: string; kind: 'export'; guid: string; path: string }
  /** The xmeml at `path` into the project, its sequence opened, and written back to `back` as Premiere now has it. */
  | { id: string; kind: 'import'; path: string; name: string; back: string }
  | { id: string; kind: 'seek'; guid: string; seconds: number }

export interface PanelDone {
  id: string
  ok: boolean
  message?: string
  /** The sequence an import made. */
  guid?: string
  names?: string[]
}

/** A call from the panel: where Premiere is, what was done there, and what the person did. */
export interface PanelCall {
  protocol: number
  /** This run of the panel: a new one means Premiere was opened again, and what it was doing is gone. */
  session: string
  sequence: PanelSequence | null
  /** What the person did since the last call, each once: a call sent again after no answer came has the same batch. */
  batch: number
  events: PanelEvent[]
  done: PanelDone[]
  /** The view the panel has, so one that has not changed is not sent again. */
  rev: number
}

export interface PanelAnswer {
  /** Null when it is the one the panel has. */
  view: PanelView | null
  rev: number
  jobs: PanelJob[]
  /** How long until the panel asks again, in milliseconds. */
  wait: number
}

/** The five asks the panel opens with. A command that ends in a space wants something said after it. */
export const PANEL_ROWS: { title: string; command: string; what: string }[] = [
  { title: 'Cut it to the best takes', command: '/takes', what: 'The best take of each line, without the false starts.' },
  { title: 'Tighten the pauses', command: '/tighten', what: 'Cuts pauses longer than a third of a second, and the ums.' },
  { title: 'Make a Short', command: '/shorts', what: 'Vertical, under a minute, opens fast.' },
  { title: 'Add captions', command: '/captions', what: 'In your channel’s style, on a track of their own.' },
  { title: 'Add music', command: '/music ', what: 'A song from your Music folder, kept under your voice.' }
]

/** Every command the panel offers as a slash is typed: the ones whose work can go into Premiere. */
export const PANEL_COMMANDS: { command: string; what: string }[] = [
  ...PANEL_ROWS.slice(0, 2).map(({ command, what }) => ({ command, what })),
  { command: '/hook', what: 'Opens on the strongest line.' },
  { command: '/length ', what: 'To a length you name: 8 minutes, under 60 seconds.' },
  ...PANEL_ROWS.slice(2).map(({ command, what }) => ({ command, what })),
  { command: '/music off', what: 'Takes Cutalong’s music out again.' }
]

/** A running time as the app says one: 0:52, 12:04. */
export const clockOf = (sec: number): string => {
  const total = Math.max(0, Math.round(sec))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** What was asked, as one of Cutalong's commands, or null when it is in the person's own words. */
export function commandIn(said: string): { command: string; rest: string } | null {
  const t = said.trim()
  const row = PANEL_ROWS.find((r) => r.title.toLowerCase() === t.toLowerCase().replace(/[.!]$/, ''))
  if (row) return { command: row.command.slice(1).trim(), rest: '' }
  const m = /^\/([a-z][\w-]*)\s*([\s\S]*)$/i.exec(t)
  return m ? { command: m[1].toLowerCase(), rest: m[2].trim() } : null
}

/** What the panel's page is told by the panel's script. */
export interface PanelState {
  /** Whether Cutalong answers: 'trying' until the first call came to something. */
  app: 'trying' | 'open' | 'closed'
  view: PanelView | null
  /** What is picked on the timeline, or null for nothing. */
  picked: PanelPicked | null
  theme: 'dark' | 'light'
  /** Cutalong was asked to open and Premiere could not do it. */
  stuck: boolean
}

/** What the page tells the script. */
export type PanelSaid = { kind: 'ready' } | { kind: 'event'; event: PanelEvent } | { kind: 'open' }

/** How the panel stands on this computer, for Settings (main/panel-install). */
export interface PremierePanelStatus {
  installed: boolean
  /** Premiere Pro is on this computer. */
  premiere: boolean
  /** Why it can't be installed here, or null. */
  blocked: string | null
  /** Premiere is open, so it has to be opened again to show a panel just put in. */
  open: boolean
  /** Why the last try failed. */
  failed?: string
}
