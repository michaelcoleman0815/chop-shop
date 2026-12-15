import { promises as fs } from 'fs'
import { join, posix, win32 } from 'path'
import { randomUUID } from 'crypto'
import {
  shimCmd,
  shimSh,
  skillMarkdown,
  STAMP_FILE,
  type AgentToolsStatus,
  type SkillStamp
} from '../shared/cli/skill'

/**
 * Cutalong's skill for Claude Code, kept in ~/.claude/skills/cutalong
 * (shared/cli/skill): written when the person installs it from Settings, and
 * written again at every launch after an update or a move, so the skill and
 * its command always match the app. Only a folder Cutalong wrote (it holds
 * `.cutalong.json`) is ever written over or taken away.
 */

/** This copy of Cutalong, as the skill is written for it. */
export interface SkillPlace {
  /** The person's home folder. */
  home: string
  /** The app's own folder (userData), where the command finds it. */
  userData: string
  /** The app's program (process.execPath) and its resources folder. */
  exe: string
  resources: string
  version: string
  packaged: boolean
  platform: NodeJS.Platform
}

export const skillFolder = (home: string): string => join(home, '.claude', 'skills', 'cutalong')
/** The command's script in the app's Resources, in the app's platform's own path (the tests make one platform's on another). */
const cliOf = (p: SkillPlace): string => (p.platform === 'win32' ? win32 : posix).join(p.resources, 'cli', 'cutalong.cjs')
/** What starts the app: its bundle on a Mac, for `open -a`; its program elsewhere. */
const appOf = (p: SkillPlace): string => (p.platform === 'darwin' ? (/^(.*?\.app)(?:\/|$)/.exec(p.exe)?.[1] ?? p.exe) : p.exe)

/** Why this copy can't write the skill: one that isn't installed would leave a command that stops working. */
export function blockedReason(p: SkillPlace): string | null {
  if (!p.packaged) return 'This is a development copy of Cutalong. Install the skill from an installed Cutalong.'
  if (p.platform === 'darwin' && (p.exe.includes('/AppTranslocation/') || p.exe.startsWith('/Volumes/')))
    return 'Move Cutalong into Applications and open it from there first: the copy opened from the download moves each time it opens.'
  return null
}

async function readStamp(folder: string): Promise<SkillStamp | null> {
  try {
    const s = JSON.parse(await fs.readFile(join(folder, STAMP_FILE), 'utf8')) as Partial<SkillStamp>
    return typeof s.version === 'string' && typeof s.exe === 'string' ? (s as SkillStamp) : null
  } catch {
    return null
  }
}

const exists = (path: string): Promise<boolean> =>
  fs.access(path).then(
    () => true,
    () => false
  )

export async function skillStatus(p: SkillPlace): Promise<AgentToolsStatus> {
  const folder = skillFolder(p.home)
  const stamp = await readStamp(folder)
  const claudeCode = await exists(join(p.home, '.claude'))
  const theirs = !stamp && (await exists(join(folder, 'SKILL.md')))
  return {
    installed: !!stamp,
    folder,
    command: stamp ? join(folder, 'cutalong') : null,
    claudeCode,
    blocked: theirs ? `There is already a skill called cutalong in ${folder} that Cutalong didn’t write. Move it away to install Cutalong’s.` : blockedReason(p)
  }
}

/** Writes one file whole beside itself, then over it. */
async function writeWhole(path: string, text: string, mode: number): Promise<void> {
  const partial = `${path}.${randomUUID()}.saving`
  try {
    await fs.writeFile(partial, text, { mode, flag: 'wx' })
    await fs.chmod(partial, mode)
    await fs.rename(partial, path)
  } catch (err) {
    await fs.rm(partial, { force: true }).catch(() => undefined)
    throw err
  }
}

/** Writes the skill and its command for this copy of Cutalong. Refuses a folder Cutalong didn't write. */
export async function installSkill(p: SkillPlace): Promise<AgentToolsStatus> {
  const before = await skillStatus(p)
  if (before.blocked) return before
  const folder = before.folder
  await fs.mkdir(folder, { recursive: true })
  const command = join(folder, 'cutalong')
  const parts = { exe: p.exe, cli: cliOf(p), home: p.userData, app: appOf(p), version: p.version }
  const windows = p.platform === 'win32'
  await writeWhole(command, shimSh(parts, windows), 0o755)
  if (windows) await writeWhole(join(folder, 'cutalong.cmd'), shimCmd(parts), 0o644)
  await writeWhole(join(folder, 'SKILL.md'), skillMarkdown(command, p.version), 0o644)
  // Last, so a folder half written is never taken for one that is whole.
  const stamp: SkillStamp = { version: p.version, exe: p.exe, cli: parts.cli, home: p.userData }
  await writeWhole(join(folder, STAMP_FILE), JSON.stringify(stamp, null, 2), 0o644)
  return skillStatus(p)
}

/** Takes the skill away, only when Cutalong wrote it. */
export async function removeSkill(p: SkillPlace): Promise<AgentToolsStatus> {
  const folder = skillFolder(p.home)
  if (await readStamp(folder)) {
    for (const name of ['SKILL.md', 'cutalong', 'cutalong.cmd', STAMP_FILE]) await fs.rm(join(folder, name), { force: true })
    // The folder too, when nothing of the person's is left in it.
    await fs.rmdir(folder).catch(() => undefined)
  }
  return skillStatus(p)
}

/**
 * At launch: a skill Cutalong wrote is written again when it was written by another version or for a copy of the
 * app somewhere else, so an update or a move never leaves it pointing at what is gone. Nothing happens to a skill
 * that isn't installed, or from a copy that can't write it.
 *
 * The install line on cutalong.io counts on this: it leaves a stamp of its own in an empty folder, opens the app, and
 * the skill is written here (site/src/public/install.sh and install.ps1).
 */
export async function refreshSkillOnLaunch(p: SkillPlace): Promise<'rewritten' | 'current' | 'absent' | 'blocked'> {
  const stamp = await readStamp(skillFolder(p.home))
  if (!stamp) return 'absent'
  if (blockedReason(p)) return 'blocked'
  if (stamp.version === p.version && stamp.exe === p.exe && stamp.cli === cliOf(p) && stamp.home === p.userData) return 'current'
  await installSkill(p)
  return 'rewritten'
}
