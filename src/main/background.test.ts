import { describe, expect, it, vi } from 'vitest'
import { background } from './background'

/** A computer with Cutalong on it: whether a page is connected, what Settings holds, and what was asked of it. */
function computer(over: { connected?: boolean; setting?: boolean; window?: boolean } = {}) {
  const c = {
    connected: over.connected ?? false,
    setting: over.setting,
    window: over.window ?? false,
    login: null as boolean | null,
    icon: false,
    quit: vi.fn()
  }
  const mode = background({
    connected: () => c.connected,
    setting: { read: () => c.setting, save: (on) => void (c.setting = on) },
    atLogin: (on) => void (c.login = on),
    hasWindow: () => c.window,
    icon: (shown) => void (c.icon = shown),
    quit: c.quit
  })
  return { c, mode }
}

describe('Cutalong with no window', () => {
  it('opens none for a page, connects, and starts with the computer from then on', () => {
    const { c, mode } = computer()
    expect(mode.quiet({ byItself: false, byPage: true })).toBe(true)
    mode.windowGone()
    expect(c.icon).toBe(true)
    c.connected = true
    mode.connection()
    expect([c.setting, c.login]).toEqual([true, true])
    expect(mode.stays()).toBe(true)
    expect(c.quit).not.toHaveBeenCalled()
    expect(mode.quiet({ byItself: true, byPage: false })).toBe(true)
  })

  it('opens its window for whoever asks for it, and for a login nobody turned this on for', () => {
    const on = computer({ connected: true, setting: true })
    expect(on.mode.quiet({ byItself: false, byPage: false })).toBe(false)
    expect(computer().mode.quiet({ byItself: true, byPage: false })).toBe(false)
  })

  it('stays when its window is asked to quit, and quits when that’s asked with none', () => {
    const { c, mode } = computer({ connected: true, setting: true, window: true })
    expect(mode.keepsOn()).toBe(true)
    c.window = false
    mode.windowGone()
    expect(c.icon).toBe(true)
    expect(mode.keepsOn()).toBe(false)
  })

  it('quits for good when it’s meant: from the icon’s menu, for an update, or with the computer', () => {
    const { c, mode } = computer({ connected: true, setting: true, window: true })
    mode.leave()
    expect(mode.keepsOn()).toBe(false)
    expect(mode.stays()).toBe(false)
    c.window = false
    mode.windowGone()
    expect(c.icon).toBe(false)
  })

  it('is as it always was where no page has connected', () => {
    const { c, mode } = computer({ window: true })
    mode.connection()
    expect([c.setting, c.login]).toEqual([undefined, null])
    expect(mode.keepsOn()).toBe(false)
    expect(c.quit).not.toHaveBeenCalled()
  })

  it('stays off once turned off, however often the page connects', () => {
    const { c, mode } = computer({ connected: true, setting: true, window: true })
    mode.change(false)
    expect([c.setting, c.login]).toEqual([false, false])
    c.connected = false
    mode.connection()
    c.connected = true
    mode.connection()
    expect(c.setting).toBe(false)
    expect(mode.keepsOn()).toBe(false)
    expect(mode.quiet({ byItself: false, byPage: true })).toBe(false)
  })

  it('stops starting with the computer when the page lets go, and has no reason to run without a window', () => {
    const { c, mode } = computer({ setting: true })
    mode.windowGone()
    mode.connection()
    expect([c.setting, c.login, c.icon]).toEqual([undefined, false, false])
    expect(c.quit).toHaveBeenCalledTimes(1)
  })

  it('leaves an open window alone when the page lets go', () => {
    const { c, mode } = computer({ setting: true, window: true })
    mode.connection()
    expect([c.setting, c.login]).toEqual([undefined, false])
    expect(c.quit).not.toHaveBeenCalled()
  })
})
