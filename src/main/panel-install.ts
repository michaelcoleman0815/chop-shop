import { execFile } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import { join, posix, win32 } from 'path'
import { PANEL_ID, PANEL_NAME, PANEL_PORTS, type PremierePanelStatus } from '../shared/premiere/panel'
import { zipOf } from './zip-write'

/**
 * The Cutalong panel put into Premiere Pro, with the installer Adobe ships
 * with its apps (the one a double-clicked .ccx opens): no account, no store
 * and no window of its own. The panel's files ride in the app
 * (src/premiere-panel, built by scripts/build-premiere-panel.mjs), and it is
 * put in again after an update that changed them, while Premiere is closed.
 */

export interface PanelPlace {
  /** The app's own folder for the panel (userData/premiere). */
  dir: string
  /** The panel's files as the app carries them. */
  source: string
  /** The person's folder for apps' own data, where Adobe lists what is installed. */
  appData: string
  version: string
  packaged: boolean
  platform: NodeJS.Platform
  /** What the panel calls the app with (main/panel-server). */
  token: string
  /** Premiere Pro's program, or null when there is none. */
  premiere: () => Promise<string | null>
  /** Whether Premiere is open now. */
  running: () => Promise<boolean>
  /** Runs Adobe's installer; resolves to what it printed, and rejects when it fails. */
  agent?: (args: string[]) => Promise<string>
  /** Where Adobe's installer is, when not the usual place (the tests). */
  agentPath?: string
}

const agentPathOf = (p: PanelPlace): string =>
  p.agentPath ??
  (p.platform === 'win32'
    ? win32.join(
        process.env.CommonProgramFiles ?? 'C:\\Program Files\\Common Files',
        'Adobe\\Adobe Desktop Common\\RemoteComponents\\UPI\\UnifiedPluginInstallerAgent\\UnifiedPluginInstallerAgent.exe'
      )
    : posix.join(
        '/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent',
        'UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent'
      ))

const runAgent = (p: PanelPlace, args: string[]): Promise<string> =>
  p.agent
    ? p.agent(args)
    : new Promise((resolve, reject) =>
        execFile(agentPathOf(p), args, { timeout: 120_000, windowsHide: true }, (err, out, errText) =>
          err ? reject(new Error(`${out}${errText}`.trim() || err.message)) : resolve(`${out}${errText}`)
        )
      )

/** Adobe's installer takes its words with dashes on a Mac and slashes on Windows. */
const flag = (p: PanelPlace, word: string): string => (p.platform === 'win32' ? `/${word}` : `--${word}`)

const exists = (path: string): Promise<boolean> =>
  fs.access(path).then(
    () => true,
    () => false
  )

interface Stamp {
  hash: string
  version: string
}
const stampPath = (p: PanelPlace): string => join(p.dir, 'panel.json')
const readStamp = async (p: PanelPlace): Promise<Stamp | null> => {
  try {
    const s = JSON.parse(await fs.readFile(stampPath(p), 'utf8')) as Partial<Stamp>
    return typeof s.hash === 'string' && typeof s.version === 'string' ? (s as Stamp) : null
  } catch {
    return null
  }
}

/** Whether Adobe lists the panel as in Premiere; null when its list cannot be read, as before anything was installed. */
async function listed(p: PanelPlace): Promise<boolean | null> {
  try {
    const list = JSON.parse(await fs.readFile(join(p.appData, 'Adobe', 'UXP', 'PluginsInfo', 'v1', 'premierepro.json'), 'utf8')) as {
      plugins?: { pluginId?: string }[]
    }
    return Array.isArray(list.plugins) ? list.plugins.some((x) => x.pluginId === PANEL_ID) : null
  } catch {
    return null
  }
}

/** Why the panel can't be put in from here, in a sentence that says what to do. */
async function blockedReason(p: PanelPlace): Promise<string | null> {
  if (p.platform !== 'darwin' && p.platform !== 'win32') return 'Premiere Pro runs on a Mac or Windows.'
  if (!p.packaged) return 'This is a development copy of Cutalong. Install the panel from an installed Cutalong.'
  if (!(await p.premiere())) return 'There’s no Premiere Pro on this computer.'
  if (!p.agent && !(await exists(agentPathOf(p)))) return 'This needs Adobe’s Creative Cloud app, which puts panels into Premiere. Install it from adobe.com, then come back here.'
  if (!(await exists(join(p.source, 'index.js')))) return 'This copy of Cutalong came without the panel. Update Cutalong and try again.'
  return null
}

export async function panelStatus(p: PanelPlace): Promise<PremierePanelStatus> {
  const stamp = await readStamp(p)
  return {
    installed: !!stamp && (await listed(p)) !== false,
    premiere: !!(await p.premiere()),
    blocked: await blockedReason(p),
    open: stamp ? await p.running() : false
  }
}

/** The panel's files as they go in: what the app carries, with a manifest and what it needs to reach this app. */
async function filesOf(p: PanelPlace): Promise<{ name: string; data: Buffer }[]> {
  const names = (await fs.readdir(p.source)).filter((n) => !n.startsWith('.')).sort()
  const files = await Promise.all(names.map(async (name) => ({ name, data: await fs.readFile(join(p.source, name)) })))
  return [
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifestOf(p.version), null, 2)) },
    { name: 'pair.js', data: Buffer.from(`window.CUTALONG = ${JSON.stringify({ token: p.token, ports: PANEL_PORTS, version: p.version })}\n`) },
    ...files
  ]
}

/** What Premiere is told of the panel: its name and size, and the only addresses and links it may open. */
export function manifestOf(version: string): object {
  const at = PANEL_PORTS.map((n) => `http://localhost:${n}`)
  const icon = (name: string, size: number, theme: string[]): object => ({ width: size, height: size, path: `${name}.png`, scale: [1, 2], theme })
  return {
    manifestVersion: 5,
    id: PANEL_ID,
    name: PANEL_NAME,
    // Three numbers are all Adobe takes: a test build's "-beta.1" goes.
    version: /^\d+\.\d+\.\d+/.exec(version)?.[0] ?? '1.0.0',
    main: 'index.html',
    host: { app: 'premierepro', minVersion: '25.6.0' },
    entrypoints: [
      {
        type: 'panel',
        id: 'cutalong',
        label: { default: PANEL_NAME },
        minimumSize: { width: 280, height: 320 },
        preferredDockedSize: { width: 360, height: 700 },
        preferredFloatingSize: { width: 380, height: 720 },
        icons: [icon('icon-dark', 23, ['darkest', 'dark', 'medium']), icon('icon-light', 23, ['lightest', 'light'])]
      }
    ],
    icons: [{ ...icon('icon-dark', 24, ['darkest', 'dark', 'medium']), species: ['pluginList'] }, { ...icon('icon-light', 24, ['lightest', 'light']), species: ['pluginList'] }],
    requiredPermissions: {
      network: { domains: at },
      webview: { allow: 'yes', allowLocalRendering: 'yes', domains: at, enableMessageBridge: 'localAndRemote' },
      launchProcess: { schemes: ['cutalong'], extensions: [] },
      localFileSystem: 'plugin'
    }
  }
}

/** What would go in now, as one line to compare: the panel's own files and the app it talks to, not the version alone. */
const hashOf = (files: { name: string; data: Buffer }[], version: string): string => {
  const h = createHash('sha256')
  for (const f of files) h.update(f.name).update('\0').update(f.data.toString('latin1').split(version).join('')).update('\0')
  return h.digest('hex')
}

/** Takes every copy of the panel out: Adobe's installer takes one at a time, and says no when there is none. */
async function takeOut(p: PanelPlace): Promise<void> {
  for (let i = 0; i < 4; i++) {
    if ((await listed(p)) === false) return
    try {
      await runAgent(p, [flag(p, 'remove'), PANEL_NAME])
    } catch {
      return
    }
  }
}

export async function installPanel(p: PanelPlace): Promise<PremierePanelStatus> {
  const blocked = await blockedReason(p)
  if (blocked) return panelStatus(p)
  const files = await filesOf(p)
  await fs.mkdir(p.dir, { recursive: true })
  const ccx = join(p.dir, `${randomUUID()}.ccx`)
  // Holds the panel's token, so only this person may read it, and it goes once it is in.
  await fs.writeFile(ccx, zipOf(files), { mode: 0o600 })
  try {
    await takeOut(p)
    await runAgent(p, [flag(p, 'install'), ccx])
  } catch (err) {
    console.error('[premiere] the panel did not go in:', err)
    await fs.rm(stampPath(p), { force: true })
    return { ...(await panelStatus(p)), failed: 'Adobe’s installer didn’t take the panel. Open Creative Cloud, let it finish any update, and try again.' }
  } finally {
    await fs.rm(ccx, { force: true }).catch(() => undefined)
  }
  if ((await listed(p)) === false)
    return { ...(await panelStatus(p)), failed: 'Adobe’s installer finished, but Premiere doesn’t list the panel. Check that Premiere Pro is version 25.6 or newer.' }
  await fs.writeFile(stampPath(p), JSON.stringify({ hash: hashOf(files, p.version), version: p.version } satisfies Stamp))
  return panelStatus(p)
}

export async function removePanel(p: PanelPlace): Promise<PremierePanelStatus> {
  await takeOut(p)
  await fs.rm(stampPath(p), { force: true })
  return panelStatus(p)
}

/**
 * The panel put in again when an update of Cutalong changed it: only one that was put in before, and only while
 * Premiere is closed, since taking the old one out closes its window. 'later' says to try again once it is.
 */
export async function refreshPanel(p: PanelPlace): Promise<'absent' | 'current' | 'later' | 'blocked' | 'rewritten'> {
  const stamp = await readStamp(p)
  if (!stamp) return 'absent'
  // Taken out in Creative Cloud: it stays out.
  if ((await listed(p)) === false) return 'absent'
  if (!p.packaged || (await blockedReason(p))) return 'blocked'
  if (stamp.hash === hashOf(await filesOf(p), p.version)) return 'current'
  if (await p.running()) return 'later'
  const after = await installPanel(p)
  return after.failed ? 'blocked' : 'rewritten'
}
