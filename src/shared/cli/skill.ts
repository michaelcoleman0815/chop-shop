/**
 * Cutalong's skill for Claude Code: SKILL.md and the `cutalong` command
 * beside it, written into ~/.claude/skills/cutalong by the app
 * (main/agent-skill) and written again whenever the app updates, so they always
 * match it. The skill stays short: the details come from `cutalong docs`,
 * printed by the running app from the same words its own editor works by.
 */

export interface AgentToolsStatus {
  /** Installed by Cutalong. */
  installed: boolean
  /** The skill's folder. */
  folder: string
  /** The command's path, once installed. */
  command: string | null
  /** Claude Code looks to be on this computer: its folder is there. */
  claudeCode: boolean
  /** Why this copy of Cutalong can't install it, when it can't. */
  blocked: string | null
}

/** What a skill folder of Cutalong's says about the Cutalong that wrote it: `.cutalong.json`. */
export interface SkillStamp {
  version: string
  /** The app's program, the command's script and the app's folder, as written into the command. */
  exe: string
  cli: string
  home: string
}

export const STAMP_FILE = '.cutalong.json'

export const SKILL_DESCRIPTION =
  'Edit and export videos in Cutalong, the video editor people talk to, with its `cutalong` command: read a chat’s edit as a transcript with word and beat ids, change it with Cutalong’s own edit operations (cutting words and beats, captions, graphics, camera moves, transitions, sound, the look), look at stills of the result, undo, and export. Use when the person mentions Cutalong, a Cutalong chat or edit, or asks to edit a video they have in Cutalong.'

/** SKILL.md, naming the command by its full path. */
export function skillMarkdown(command: string, version: string): string {
  return `---
name: cutalong
description: "${SKILL_DESCRIPTION.replace(/"/g, '\\"')}"
---

# Cutalong

Cutalong cuts talking-head videos from their transcript. Each chat in it holds one edit, and every change makes a new version that the person sees in the app and can undo.

The command is \`"${command}"\`; below it is written \`cutalong\`. It talks to the running Cutalong app and starts it when it is closed. It edits and exports; it never calls Claude or costs anything unless asked to (\`--upload-kit\`). \`cutalong\` on its own lists every command and flag. It exits 0 when done, 1 when it refused or nothing changed (it says why), 2 when it was run wrongly, and 3 when Cutalong can't be reached. \`--json\` gives the answer as JSON, with the version and any ops that didn't fit where a command has them. Written by Cutalong ${version}, and written again whenever Cutalong updates.

## The loop

1. \`cutalong projects\` lists the chats; \`cutalong status\` says what is open in Cutalong's window.
2. \`cutalong show "<chat>"\` prints the edit as Cutalong's own editor reads it: the transcript with word ids (w12), the cut as beats (b3) with their times and treatments, graphics, and any notes and brand rules the person has. It names the version to write against.
3. \`cutalong docs\` is what you need to write ops: the edit, a line for every op, and how Cutalong's editor edits. Read it once, in the same command as the first \`show\`. Then read only what the change uses, in one go: an op whose line ends "all of it", a graphic, a topic (\`cutalong docs captions camera\`; \`cutalong docs graphics\`, then \`cutalong docs aside\`). What you read is read again at every step, so read nothing twice and nothing you won't use.
4. Write the ops as a JSON list in a file and run \`cutalong apply "<chat>" ops.json --base <n>\` (\`-\` reads them from stdin). Each op is tried in turn; any that don't fit come back with why, numbered by their place in the list, so fix those and apply them again. \`--dry-run\` says what would change; \`--look\` also draws stills of the graphics and camera moves added. The answer names the new version: write the next change against it, and \`show\` again only to read the edit as it now is.
5. \`cutalong look "<chat>" --at 12.5,1:05,b4,w30\` draws stills of the edit (JPEGs, 960 wide, in a temporary folder it names; open them to see). With no \`--at\`, six moments across the edit.
6. \`cutalong history "<chat>"\` lists the versions; \`cutalong undo "<chat>"\` goes back one, as a new version.
7. \`cutalong open "<chat>"\` shows the chat in Cutalong's window, so the person can play it.
8. \`cutalong export "<chat>"\` exports the edit as Cutalong's Export does, to the same folder (\`--preview\` for a quick one). It waits up to 100 s; a longer export carries on in Cutalong and the command hands back a job, so run \`cutalong wait <job>\` until it is done. Only \`--upload-kit\` has Claude write the upload's description and titles, which costs the person; ask first.

## Editing well

- Do what was asked and nothing else. Use only ids \`show\` printed; they never change.
- The How to edit part of \`cutalong docs\` is how Cutalong's own editor works; follow it. The brand's rules and what this channel never uses come with \`show\`.
- Nothing goes over the speaker's face: titles and pops sit low. Never draw a figure of speech as an object, and add no graphic over footage that already shows the point.
- When the chat is open in Cutalong, the change is made there. If Cutalong is busy in it, or the edit changed since you read it, the command says so: wait, or run \`show\` again.
- Cutting out of one shot leaves jump cuts. When the person's Settings say to hide them, Cutalong punches in on them, wide and close in turn, and \`show\` and the change's summary say so. Add \`{"op":"punch-jumps","on":false}\` to the ops to leave them as they are.
- Stills don't show plain captions, words set behind the speaker, or the punch-in on jump cuts; \`export --preview\` does. New footage and Cutalong's own commands (/shorts, /tighten, …) happen in the app for now.
`
}

/** A path inside a single-quoted sh word. */
const sh = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * The command for a shell (macOS, and Git Bash on Windows): the app's own program run as Node on the command's
 * script, so nobody needs Node, with the app's folder and where to start it from.
 */
export function shimSh(p: { exe: string; cli: string; home: string; app: string; version: string }, windows = false): string {
  const path = (s: string): string => sh(windows ? s.replace(/\\/g, '/') : s)
  return `#!/bin/sh
# Cutalong's command for Claude Code, written by Cutalong ${p.version}. Cutalong writes it again when it updates.
CUTALONG_HOME=${path(p.home)} CUTALONG_APP=${path(p.app)} ELECTRON_RUN_AS_NODE=1 exec ${path(p.exe)} ${path(p.cli)} "$@"
`
}

/** The same for Windows' own shells. */
export function shimCmd(p: { exe: string; cli: string; home: string; app: string; version: string }): string {
  return [
    '@echo off',
    `rem Cutalong's command for Claude Code, written by Cutalong ${p.version}. Cutalong writes it again when it updates.`,
    'setlocal',
    `set "CUTALONG_HOME=${p.home}"`,
    `set "CUTALONG_APP=${p.app}"`,
    'set "ELECTRON_RUN_AS_NODE=1"',
    `"${p.exe}" "${p.cli}" %*`,
    ''
  ].join('\r\n')
}
