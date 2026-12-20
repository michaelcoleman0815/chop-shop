import { execFile } from 'child_process'
import { app, ipcMain } from 'electron'
import { join } from 'path'
import { FFMPEG_PATH } from './ffmpeg'
import { canPlan, macWork, planFor, quoteFor, sfxDir } from './cutalong'
import type { VerbDeps } from './cli-chats'
import type { Jobs } from './cli-jobs'
import { findPremiere } from './premiere-cut'
import { importPremiere } from './premiere-import'
import { premierePanel } from './premiere-panel'
import { sliceForPremiere } from './premiere-slice'
import { installPanel, panelStatus, refreshPanel, removePanel, type PanelPlace } from './panel-install'
import { panelToken, startPanelServer, type PanelServer } from './panel-server'

/**
 * The Cutalong panel in Premiere Pro, from this app: its switch in Settings
 * (main/panel-install), and while it is installed, the port it calls
 * (main/panel-server) with the conversation behind it (main/premiere-panel).
 */

/** Whether Premiere Pro is open, asked of the computer's own list of what runs. */
const premiereOpen = (): Promise<boolean> =>
  new Promise((resolve) => {
    if (process.platform === 'win32')
      execFile('tasklist', ['/FI', 'IMAGENAME eq Adobe Premiere Pro.exe', '/NH'], { windowsHide: true }, (_err, out) =>
        resolve(/Adobe Premiere Pro\.exe/i.test(String(out)))
      )
    else execFile('/usr/bin/pgrep', ['-f', '/Adobe Premiere Pro[^/]*\\.app/Contents/MacOS/Adobe Premiere Pro'], (err) => resolve(!err))
  })

/** How long until an update's panel is tried again, when Premiere was open. */
const TRY_AGAIN = 5 * 60_000

export function startPremierePanel(verbs: VerbDeps, jobs: Jobs): void {
  const dir = join(app.getPath('userData'), 'premiere-panel')
  // A copy being worked on has its own switch: the panel in Premiere belongs to the installed one.
  const packaged = app.isPackaged || !!process.env.CUTALONG_PANEL
  const place = async (): Promise<PanelPlace> => ({
    dir,
    source: app.isPackaged ? join(process.resourcesPath, 'premiere-panel') : join(app.getAppPath(), 'out', 'premiere-panel-app'),
    appData: app.getPath('appData'),
    version: app.getVersion(),
    packaged,
    platform: process.platform,
    token: await panelToken(dir),
    premiere: findPremiere,
    running: premiereOpen
  })

  const panel = premierePanel({
    verbs,
    jobs,
    dir,
    read: async (path, progress) => importPremiere(macWork, { path }, progress, (p) => p, join(app.getPath('userData'), 'premiere')),
    slice: (doc, xmeml, name) => sliceForPremiere(doc, xmeml, { name, ffmpeg: FFMPEG_PATH, sfxDir: sfxDir() }),
    plan: { ready: canPlan, quote: quoteFor, edit: planFor }
  })

  // What the panel's own "Open Cutalong" asks for. A Mac knows it from the app itself (electron-builder.yml).
  if (process.platform === 'win32' && app.isPackaged) app.setAsDefaultProtocolClient('cutalong')

  // The port is open only while the panel is installed: nobody else has a use for it.
  let server: Promise<PanelServer> | null = null
  const listen = async (): Promise<void> => {
    server ??= panelToken(dir).then((token) => startPanelServer({ token, call: panel.call }))
    await server.catch((err) => {
      server = null
      console.error('[premiere] the panel cannot reach this app:', err)
    })
  }
  const hush = async (): Promise<void> => {
    const was = server
    server = null
    await was?.then((s) => s.close()).catch(() => undefined)
  }
  app.on('will-quit', () => void hush())

  ipcMain.handle('panel:status', async () => panelStatus(await place()))
  ipcMain.handle('panel:install', async () => {
    const after = await installPanel(await place())
    if (after.installed) await listen()
    return after
  })
  ipcMain.handle('panel:remove', async () => {
    const after = await removePanel(await place())
    if (!after.installed) await hush()
    return after
  })

  const refresh = async (): Promise<void> => {
    const done = await refreshPanel(await place())
    if (done === 'absent') return
    await listen()
    if (done === 'rewritten') console.log('[premiere] put the panel in again for', app.getVersion())
    if (done === 'later') setTimeout(() => void refresh().catch(failed), TRY_AGAIN).unref()
  }
  const failed = (err: unknown): void => console.error('[premiere] could not look after the panel:', err)
  void refresh().catch(failed)
}
