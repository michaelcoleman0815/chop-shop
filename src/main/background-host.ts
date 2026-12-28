import { readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app, ipcMain, Menu, nativeImage, powerMonitor, Tray } from 'electron'
import type { SermonsStatus } from '../shared/sermons'
import { background, type Background } from './background'
import { resourcePath } from './resources'
import { connectedTo, onSermons, opensForPage, working } from './sermons-host'
import { getSettings, saveSettings } from './store'
import { getUpdateState, installUpdate } from './updater'

/** Cutalong with no window (main/background), on this computer: the icon in the menu bar or by the clock, and login. */

const BY_ITSELF = '--background'
const MINUTE = 60_000
/** An update goes in by itself once there has been no window for this long: an export may still have been finishing. */
const UPDATE_AFTER = 30 * MINUTE

export interface Windows {
  there: () => boolean
  open: () => void
  /** Whether something started by Claude Code is still being made. */
  busy: () => boolean
}

let windows: Windows = { there: () => false, open: () => undefined, busy: () => false }
let icon: Tray | null = null
let goneAt = 0

/** Left by an update that went in with no window, so the start after it opens none. */
const mark = (): string => join(app.getPath('userData'), 'opened-quietly')

function wasPutBack(): boolean {
  try {
    const at = Number(readFileSync(mark(), 'utf8'))
    rmSync(mark(), { force: true })
    return Date.now() - at < 10 * MINUTE
  } catch {
    return false
  }
}

function menu(): Menu {
  return Menu.buildFromTemplate([
    { label: working() ? 'Making a sermon’s clips' : 'Waiting for sermons', enabled: false },
    { type: 'separator' },
    { label: 'Open Cutalong', click: () => windows.open() },
    {
      label: 'Quit Cutalong',
      click: () => {
        mode.leave()
        app.quit()
      }
    }
  ])
}

function showIcon(shown: boolean): void {
  if (process.platform === 'darwin') {
    // Hidden as well, so whatever the person was in is in front again.
    if (shown) {
      app.dock?.hide()
      app.hide()
    } else {
      void app.dock?.show()
      app.show()
    }
  }
  if (!shown) {
    icon?.destroy()
    icon = null
    return
  }
  goneAt = Date.now()
  if (icon) return
  // A Mac colours a template picture for its menu bar by itself.
  const image = nativeImage.createFromPath(resourcePath('tray', process.platform === 'darwin' ? 'waitingTemplate.png' : 'waiting.png'))
  icon = new Tray(image)
  icon.setToolTip('Cutalong')
  icon.setContextMenu(menu())
  if (process.platform !== 'darwin') icon.on('click', () => windows.open())
}

/** Only the installed app starts with the computer: not a copy being worked on, nor one still in its download. */
function atLogin(on: boolean): void {
  if (!app.isPackaged) return
  if (on && process.platform === 'darwin' && !app.isInApplicationsFolder()) return
  app.setLoginItemSettings({ openAtLogin: on, args: [BY_ITSELF] })
}

const mode: Background = background({
  connected: () => connectedTo() !== null,
  setting: { read: () => getSettings().sermonsInBackground, save: (sermonsInBackground) => void saveSettings({ sermonsInBackground }) },
  atLogin,
  hasWindow: () => windows.there(),
  icon: showIcon,
  quit: () => app.quit()
})

export const { stays, keepsOn, windowGone, windowOpens, leave } = mode

/** An update never waits for a quit that doesn't come: with no window and nothing under way, it goes in and Cutalong comes back. */
function updateQuietly(): void {
  if (!icon || working() || windows.busy() || Date.now() - goneAt < UPDATE_AFTER || getUpdateState().status !== 'ready') return
  try {
    writeFileSync(mark(), String(Date.now()))
  } catch {
    return
  }
  mode.leave()
  installUpdate(true)
}

/** Whether to open no window this time. Asked once, when the app is ready. */
export function startsQuietly(given: Windows): boolean {
  windows = given
  const putBack = wasPutBack()
  const login = process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin
  return mode.quiet({ byItself: putBack || login || process.argv.includes(BY_ITSELF), byPage: opensForPage() })
}

/** After the window, or the start without one. */
export function startBackground(): void {
  onSermons({ connection: mode.connection, work: () => icon?.setContextMenu(menu()) })
  // A Mac asks every app to quit as it shuts down, and one that stays would hold it up.
  if (process.platform !== 'win32') powerMonitor.on('shutdown', () => mode.leave())
  setInterval(updateQuietly, 5 * MINUTE)

  const status = (): SermonsStatus => {
    const page = connectedTo()
    return { page: page && new URL(page).host, background: getSettings().sermonsInBackground !== false }
  }
  ipcMain.handle('sermons:status', status)
  ipcMain.handle('sermons:background', (_e, on: boolean) => {
    mode.change(on === true)
    return status()
  })
}
