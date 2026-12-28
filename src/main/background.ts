/**
 * Cutalong with no window. Once a church's page has connected (main/sermons), nobody opens Cutalong for a sermon
 * again: it starts with the computer, stays when its window is closed, and waits in the menu bar, or by the clock on
 * Windows. A page that opens it to connect opens no window either.
 *
 * It's on from the first connection, off for good once turned off in Settings, and gone with the connection.
 */

export interface BackgroundTools {
  /** Whether a page is connected. */
  connected: () => boolean
  /** What Settings holds; nothing until a page has connected. */
  setting: { read: () => boolean | undefined; save: (on: boolean | undefined) => void }
  /** Starts Cutalong with the computer, or stops that. */
  atLogin: (on: boolean) => void
  hasWindow: () => boolean
  /** The icon that stands in for the window: shown while there's none. */
  icon: (shown: boolean) => void
  quit: () => void
}

/** What opened Cutalong, when it wasn't somebody after its window. */
export interface Start {
  /** The computer starting, or an update putting it back as it was. */
  byItself: boolean
  /** A page that wants a sermon made. */
  byPage: boolean
}

export interface Background {
  /** Whether this start is one to open no window for. */
  quiet: (start: Start) => boolean
  /** Whether Cutalong goes on without its window. */
  stays: () => boolean
  /** A quit asked for while the window is open closes the window alone; true when it does. One asked for with no window is meant. */
  keepsOn: () => boolean
  /** No window now, from a quiet start or because it was closed. */
  windowGone: () => void
  windowOpens: () => void
  /** A page connected, let go, or couldn't connect. */
  connection: () => void
  /** The switch in Settings. */
  change: (on: boolean) => void
  /** The next quit is a real one: Quit in the icon's menu, an update going in, the computer shutting down. */
  leave: () => void
}

export function background(tools: BackgroundTools): Background {
  let leaving = false

  const stays = (): boolean => !leaving && tools.setting.read() !== false && tools.connected()

  return {
    quiet: ({ byItself, byPage }) => (byPage ? tools.setting.read() !== false : byItself && tools.setting.read() === true),
    stays,
    keepsOn: () => tools.hasWindow() && stays(),
    windowGone: () => {
      if (!leaving) tools.icon(true)
    },
    windowOpens: () => tools.icon(false),
    connection: () => {
      const on = tools.setting.read()
      if (tools.connected()) {
        if (on !== undefined) return
        tools.setting.save(true)
        tools.atLogin(true)
        return
      }
      if (on) {
        tools.setting.save(undefined)
        tools.atLogin(false)
      }
      // With no window and nothing to wait for, there's no reason to be running.
      if (tools.hasWindow() || leaving) return
      leaving = true
      tools.icon(false)
      tools.quit()
    },
    change: (on) => {
      tools.setting.save(on)
      tools.atLogin(on)
    },
    leave: () => {
      leaving = true
    }
  }
}
