import { BrowserWindow, app, shell } from 'electron'
import electronUpdater from 'electron-updater'
import type { UpdateState } from '../shared/types'

const { autoUpdater } = electronUpdater

export const RELEASES_URL = 'https://github.com/michaelcoleman0815/chop-shop/releases/latest'

let current: UpdateState = { status: 'idle' }
let window: () => BrowserWindow | null = () => null

function push(state: UpdateState): void {
  current = state
  const win = window()
  try {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('update:state', state)
    }
  } catch {
    // Same reason as safeSend: update events outlive the window.
  }
}

/**
 * An update check's failure, said plainly. A release carries Windows'
 * installer and latest.yml beside the Mac's files, but one made before
 * Windows releases (0.3.2 and older), or one whose Windows build failed,
 * has none: on Windows the check then finds no latest.yml to read. That is
 * no fault of this copy, and it says so instead of the updater's HTTP error.
 */
export function updateFailure(err: unknown, platform = process.platform): string {
  const text = err instanceof Error ? err.message : String(err)
  if (platform === 'win32' && /latest\.yml/.test(text) && /404|cannot find/i.test(text)) {
    return 'The newest release has no Windows version yet.'
  }
  return text
}

export function getUpdateState(): UpdateState {
  return current
}

export function initUpdater(target: () => BrowserWindow | null): void {
  window = target
  // An update comes down by itself and goes in the next time Cutalong quits, so no one has to go
  // looking for it in Settings. The app says once that it is ready, and offers to restart now.
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  // Update problems only show up on real installs, so leave the lifecycle
  // visible in the app's stdout rather than debugging them blind.
  autoUpdater.logger = {
    info: (m: unknown) => console.log('[updater]', m),
    warn: (m: unknown) => console.warn('[updater]', m),
    error: (m: unknown) => console.error('[updater]', m),
    debug: () => undefined
  }

  autoUpdater.on('checking-for-update', () => push({ status: 'checking' }))

  autoUpdater.on('update-available', (info) => {
    push({
      status: 'available',
      version: info.version,
      notes: typeof info.releaseNotes === 'string' ? info.releaseNotes : '',
      releaseUrl: RELEASES_URL
    })
  })

  autoUpdater.on('update-not-available', () => push({ status: 'none', version: app.getVersion() }))

  autoUpdater.on('download-progress', (p) => {
    const version = 'version' in current ? (current as { version: string }).version : ''
    push({ status: 'downloading', version, percent: Math.round(p.percent) })
  })

  autoUpdater.on('update-downloaded', (info) => push({ status: 'ready', version: info.version }))

  autoUpdater.on('error', (err) => {
    // An unsigned or ad-hoc signed build cannot self-install on macOS; the
    // banner falls back to "open the release page" in that case.
    push({ status: 'error', message: updateFailure(err), releaseUrl: RELEASES_URL })
  })
}

export async function checkForUpdates(silent = false): Promise<UpdateState> {
  if (!app.isPackaged) {
    // electron-updater refuses to run against a dev build; say so plainly
    // instead of throwing a confusing "dev-app-update.yml missing" error.
    push({ status: 'none', version: app.getVersion() })
    return current
  }
  try {
    await autoUpdater.checkForUpdates()
  } catch (err) {
    if (!silent) {
      push({ status: 'error', message: updateFailure(err), releaseUrl: RELEASES_URL })
    }
  }
  return current
}

export function downloadUpdate(): void {
  autoUpdater.downloadUpdate().catch((err) => {
    push({ status: 'error', message: updateFailure(err), releaseUrl: RELEASES_URL })
  })
}

/** Quietly, Windows shows no installer; Cutalong comes back either way. */
export function installUpdate(quietly = false): void {
  if (quietly) autoUpdater.quitAndInstall(true, true)
  else autoUpdater.quitAndInstall()
}

export function openReleasesPage(): void {
  shell.openExternal(RELEASES_URL)
}
