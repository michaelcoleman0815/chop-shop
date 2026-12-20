import { execFileSync } from 'child_process'
import { promises as fs } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { PANEL_ID, PANEL_PORTS } from '../shared/premiere/panel'
import { installPanel, panelStatus, refreshPanel, removePanel, type PanelPlace } from './panel-install'
import { zipOf } from './zip-write'

/**
 * The panel put into Premiere and taken out again (main/panel-install), with
 * a stand-in for Adobe's installer that keeps Adobe's list as the real one
 * does: one copy a removal, and an error when there is none to remove.
 */

/**
 * Opens a zip with the computer's own program. On Windows that is its own tar, which reads zips: the tar a build
 * machine puts first, Git's, reads neither zips nor C:\ (it takes "C:" for another computer).
 */
const unzip = (zip: string, to: string): Buffer =>
  process.platform === 'win32'
    ? execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', to])
    : execFileSync('unzip', ['-q', zip, '-d', to])

const homes: string[] = []
afterEach(async () => {
  for (const h of homes.splice(0)) await fs.rm(h, { recursive: true, force: true })
})

interface World {
  place: PanelPlace
  asked: string[][]
  /** The files of the package taken in last. */
  went: () => Record<string, string>
  list: () => Promise<string[]>
  premiere: { open: boolean }
}

async function world(over: Partial<PanelPlace> = {}): Promise<World> {
  const home = await fs.mkdtemp(join(tmpdir(), 'panel-install-'))
  homes.push(home)
  const source = join(home, 'app')
  const appData = join(home, 'data')
  const listAt = join(appData, 'Adobe', 'UXP', 'PluginsInfo', 'v1')
  await fs.mkdir(source, { recursive: true })
  await fs.mkdir(listAt, { recursive: true })
  for (const [name, text] of Object.entries({ 'index.html': '<webview>', 'index.js': 'panel()', 'view.html': '<p>é</p>', 'icon-dark.png': 'png' })) await fs.writeFile(join(source, name), text)
  const list = async (): Promise<string[]> =>
    (JSON.parse(await fs.readFile(join(listAt, 'premierepro.json'), 'utf8')) as { plugins: { pluginId: string }[] }).plugins.map((p) => p.pluginId)
  const write = (ids: string[]): Promise<void> => fs.writeFile(join(listAt, 'premierepro.json'), JSON.stringify({ plugins: ids.map((pluginId) => ({ pluginId })) }))
  await write(['com.someone.else'])
  const asked: string[][] = []
  let files: Record<string, string> = {}
  const premiere = { open: false }
  return {
    asked,
    went: () => files,
    list,
    premiere,
    place: {
      dir: join(home, 'user', 'premiere-panel'),
      source,
      appData,
      version: '0.8.0',
      packaged: true,
      platform: 'darwin',
      token: 'a-token',
      premiere: async () => '/Applications/Adobe Premiere Pro',
      running: async () => premiere.open,
      agent: async (args) => {
        asked.push(args)
        const now = await list()
        if (/remove/.test(args[0])) {
          if (!now.includes(PANEL_ID)) throw new Error('not installed')
          now.splice(now.indexOf(PANEL_ID), 1)
          await write(now)
          return ''
        }
        const out = await fs.mkdtemp(join(home, 'in-'))
        unzip(args[1], out)
        files = Object.fromEntries(await Promise.all((await fs.readdir(out)).map(async (n) => [n, await fs.readFile(join(out, n), 'utf8')] as const)))
        await write([...now, PANEL_ID])
        return ''
      },
      ...over
    }
  }
}

describe('the panel in Premiere', () => {
  it('goes in with its files, a manifest of its own and what it needs to reach this app', async () => {
    const w = await world()
    expect(await panelStatus(w.place)).toEqual({ installed: false, premiere: true, blocked: null, open: false })
    expect(await installPanel(w.place)).toMatchObject({ installed: true, blocked: null })
    expect(w.went()).toMatchObject({ 'index.js': 'panel()', 'view.html': '<p>é</p>' })
    expect(w.went()['pair.js']).toContain('"token":"a-token"')
    const manifest = JSON.parse(w.went()['manifest.json'])
    expect(manifest).toMatchObject({ id: PANEL_ID, version: '0.8.0', main: 'index.html', host: { app: 'premierepro' } })
    expect(manifest.requiredPermissions.network.domains).toEqual(PANEL_PORTS.map((n) => `http://localhost:${n}`))
    // The package held the token: it does not stay.
    expect((await fs.readdir(w.place.dir)).filter((n) => n.endsWith('.ccx'))).toEqual([])
    expect(await w.list()).toEqual(['com.someone.else', PANEL_ID])
  })

  it('comes out, and leaves other panels be', async () => {
    const w = await world()
    await installPanel(w.place)
    expect(await removePanel(w.place)).toMatchObject({ installed: false })
    expect(await w.list()).toEqual(['com.someone.else'])
  })

  it('goes in again only for an update that changed it, and waits for Premiere to close', async () => {
    const w = await world()
    expect(await refreshPanel(w.place)).toBe('absent')
    await installPanel(w.place)
    const before = w.asked.length
    expect(await refreshPanel(w.place)).toBe('current')
    expect(await refreshPanel({ ...w.place, version: '0.8.1' })).toBe('current')
    expect(w.asked.length).toBe(before)

    await fs.writeFile(join(w.place.source, 'index.js'), 'panel(2)')
    w.premiere.open = true
    expect(await refreshPanel({ ...w.place, version: '0.8.1' })).toBe('later')
    expect(w.asked.length).toBe(before)
    w.premiere.open = false
    expect(await refreshPanel({ ...w.place, version: '0.8.1' })).toBe('rewritten')
    expect(w.went()['index.js']).toBe('panel(2)')
    expect((await w.list()).filter((id) => id === PANEL_ID)).toHaveLength(1)
  })

  it('stays out once it was taken out in Creative Cloud', async () => {
    const w = await world()
    await installPanel(w.place)
    await w.place.agent!(['--remove', 'Cutalong'])
    await fs.writeFile(join(w.place.source, 'index.js'), 'panel(2)')
    expect(await refreshPanel(w.place)).toBe('absent')
    expect(await panelStatus(w.place)).toMatchObject({ installed: false })
  })

  it('says what is missing, and asks nothing of Adobe’s installer then', async () => {
    const none = await world({ premiere: async () => null })
    expect((await installPanel(none.place)).blocked).toBe('There’s no Premiere Pro on this computer.')
    const noAdobe = await world({ agent: undefined, agentPath: '/nowhere/agent' })
    expect((await installPanel(noAdobe.place)).blocked).toContain('Creative Cloud')
    const dev = await world({ packaged: false })
    expect((await installPanel(dev.place)).blocked).toContain('development copy')
    expect([...none.asked, ...dev.asked]).toEqual([])
  })

  it('says so when the installer fails, and does not claim it went in', async () => {
    const w = await world()
    const agent = w.place.agent!
    const after = await installPanel({ ...w.place, agent: (args) => (/install/.test(args[0]) ? Promise.reject(new Error('code 1')) : agent(args)) })
    expect(after).toMatchObject({ installed: false })
    expect(after.failed).toContain('Creative Cloud')
  })

  it('asks in Windows’ own words on Windows', async () => {
    const w = await world({ platform: 'win32' })
    await installPanel(w.place)
    await removePanel(w.place)
    expect(w.asked.map((a) => a[0])).toEqual(['/install', '/remove'])
  })
})

describe('zipOf', () => {
  it('writes what another program opens, names and bytes whole', async () => {
    const home = await fs.mkdtemp(join(tmpdir(), 'zip-'))
    homes.push(home)
    const bytes = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 37) % 256))
    await fs.writeFile(join(home, 'a.zip'), zipOf([{ name: 'a@2x.bin', data: bytes }, { name: 'empty.txt', data: Buffer.alloc(0) }]))
    if (process.platform !== 'win32') expect(execFileSync('unzip', ['-t', join(home, 'a.zip')], { encoding: 'utf8' })).toContain('No errors')
    unzip(join(home, 'a.zip'), home)
    expect((await fs.readFile(join(home, 'a@2x.bin'))).equals(bytes)).toBe(true)
    expect((await fs.readFile(join(home, 'empty.txt'))).length).toBe(0)
  })
})
