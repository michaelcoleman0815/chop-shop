import { build } from 'esbuild'
import { join } from 'path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { PanelAnswer, PanelCall, PanelState, PanelView } from '../shared/premiere/panel'
import { startPanelServer, type PanelServer } from './panel-server'

/**
 * The panel's own script (src/premiere-panel/index.ts), bundled as it ships
 * and run with a stand-in Premiere and page, against the port the app opens
 * for it (main/panel-server).
 */

let code = ''
beforeAll(async () => {
  const r = await build({
    entryPoints: [join(__dirname, '../premiere-panel/index.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2021',
    external: ['premierepro', 'uxp'],
    logLevel: 'silent'
  })
  code = r.outputFiles[0].text
})

const view = (text: string): PanelView => ({ sequence: { name: 'Interview', length: '1:00' }, items: [{ kind: 'reply', text }], work: null, script: null, foot: null, next: [], placeholder: '' })

interface Clip {
  start: number
  end: number
}
interface Seq {
  guid: { toString(): string }
  name: string
  picked: Clip[]
  at: number
  getEndTime(): Promise<{ seconds: number }>
  getSelection(): Promise<unknown>
  setPlayerPosition(t: { seconds: number }): Promise<boolean>
}
const sequence = (guid: string, name: string): Seq => ({
  guid: { toString: () => guid },
  name,
  picked: [],
  at: 0,
  getEndTime: async () => ({ seconds: 60 }),
  async getSelection() {
    return { getTrackItems: async () => this.picked.map((c) => ({ getStartTime: async () => ({ seconds: c.start }), getEndTime: async () => ({ seconds: c.end }) })) }
  },
  async setPlayerPosition(t) {
    this.at = t.seconds
    return true
  }
})

const running: (() => void)[] = []
const servers: PanelServer[] = []
afterEach(async () => {
  for (const stop of running.splice(0)) stop()
  for (const s of servers.splice(0)) await s.close()
})

/** The panel open in a Premiere with one sequence, calling on the ports given. */
function panel(ports: number[], token = 'right') {
  const seqs = [sequence('seq-0', 'Interview')]
  const premiere = { active: seqs[0] as Seq | null, seqs, opened: [] as string[], wrote: [] as string[] }
  const project = {
    getActiveSequence: async () => premiere.active,
    getSequences: async () => [...premiere.seqs],
    getRootItem: async () => ({}),
    importFiles: async () => {
      premiere.seqs.push(sequence(`seq-${premiere.seqs.length}`, 'Interview v1'))
      return true
    },
    openSequence: async (s: Seq) => (premiere.opened.push(s.guid.toString()), true),
    setActiveSequence: async (s: Seq) => ((premiere.active = s), true)
  }
  const modules: Record<string, unknown> = {
    premierepro: {
      Project: { getActiveProject: async () => project },
      ProjectConverter: { exportAsFinalCutProXML: async (_s: Seq, path: string) => (premiere.wrote.push(path), true) },
      TickTime: { createWithSeconds: (seconds: number) => ({ seconds }) }
    },
    uxp: { shell: { openExternal: async () => '' } }
  }
  const hears: ((e: { data: unknown }) => void)[] = []
  const shown: PanelState[] = []
  const page = { setAttribute: () => undefined, addEventListener: () => undefined, postMessage: (m: string) => void shown.push(JSON.parse(m) as PanelState) }
  const timers: ReturnType<typeof setInterval>[] = []
  const window = { CUTALONG: { token, ports, version: '0.8.0' }, addEventListener: (_: string, f: (e: { data: unknown }) => void) => void hears.push(f) }
  new Function('window', 'document', 'require', 'getComputedStyle', 'setInterval', code)(
    window,
    { createElement: () => page, body: { appendChild: () => undefined } },
    (name: string) => modules[name],
    () => ({ backgroundColor: 'rgb(31, 31, 31)' }),
    (f: () => void, ms: number) => {
      const t = setInterval(f, ms / 10)
      timers.push(t)
      return t
    }
  )
  running.push(() => timers.forEach(clearInterval))
  const say = (m: unknown): void => hears.forEach((f) => f({ data: JSON.stringify(m) }))
  say({ kind: 'ready' })
  return { premiere, shown, say, last: () => shown[shown.length - 1] }
}

const until = async (done: () => boolean, ms = 4000): Promise<void> => {
  const end = Date.now() + ms
  while (!done()) {
    if (Date.now() > end) throw new Error('it never happened')
    await new Promise((r) => setTimeout(r, 10))
  }
}

const listen = async (answer: (c: PanelCall) => Partial<PanelAnswer>, ports = [47931, 47932]): Promise<{ calls: PanelCall[]; server: PanelServer }> => {
  const calls: PanelCall[] = []
  const server = await startPanelServer({
    token: 'right',
    ports,
    call: async (c) => {
      calls.push(c)
      return { view: null, rev: 1, jobs: [], wait: 60_000, ...answer(c) }
    }
  })
  servers.push(server)
  return { calls, server }
}

describe('the panel’s script in Premiere', () => {
  it('says which sequence is open, and shows what the app answers', async () => {
    const { calls } = await listen((c) => ({ view: c.rev === 1 ? null : view('Hello') }))
    const p = panel([47931, 47932])
    await until(() => p.last()?.app === 'open')
    expect(calls[0]).toMatchObject({ sequence: { guid: 'seq-0', name: 'Interview', seconds: 60 }, batch: 0, events: [], done: [], rev: -1 })
    expect(p.last()).toMatchObject({ theme: 'dark', picked: null, view: { items: [{ text: 'Hello' }] } })
  })

  it('sends what was asked once, and does each job once', async () => {
    let asked = 0
    const jobs = [
      { id: 'a', kind: 'export' as const, guid: 'seq-0', path: '/tmp/out.xml' },
      { id: 'b', kind: 'import' as const, path: '/tmp/in.xml', name: 'Interview v1', back: '/tmp/back.xml' },
      { id: 'c', kind: 'seek' as const, guid: 'seq-1', seconds: 12 },
      { id: 'd', kind: 'seek' as const, guid: 'gone', seconds: 1 }
    ]
    const done = new Map<string, unknown>()
    const { calls } = await listen((c) => {
      asked += c.events.length
      for (const d of c.done) done.set(d.id, d)
      return { jobs: asked ? jobs.filter((j) => !done.has(j.id)) : [], wait: asked && done.size < 4 ? 30 : 60_000 }
    })
    const p = panel([47931, 47932])
    await until(() => p.last()?.app === 'open')
    p.say({ kind: 'event', event: { type: 'ask', text: '/takes', picked: null } })
    await until(() => done.size === 4)
    expect(asked).toBe(1)
    expect(calls.filter((c) => c.batch === 1 && c.events.length).length).toBe(1)
    expect(done.get('a')).toMatchObject({ ok: true, names: ['Interview'] })
    expect(done.get('b')).toMatchObject({ ok: true, guid: 'seq-1', names: ['Interview', 'Interview v1'] })
    expect(done.get('d')).toMatchObject({ ok: false, message: 'That sequence isn’t in the project that’s open now.' })
    expect(p.premiere).toMatchObject({ opened: ['seq-1'], wrote: ['/tmp/out.xml', '/tmp/back.xml'] })
    expect(p.premiere.seqs[1].at).toBe(12)
  })

  it('says what is picked, each clip with its sound once, and nothing for all of it', async () => {
    await listen(() => ({ view: view('Hello') }))
    const p = panel([47931, 47932])
    await until(() => p.last()?.app === 'open')
    p.premiere.seqs[0].picked = [{ start: 4, end: 5.5 }, { start: 4, end: 5.5 }, { start: 5.5, end: 7 }, { start: 5.5, end: 7 }]
    await until(() => !!p.last()?.picked)
    expect(p.last().picked).toEqual({ clips: 2, from: 4, to: 7 })
    p.premiere.seqs[0].picked = [{ start: 0, end: 60 }]
    await until(() => p.last()?.picked === null)
  })

  it('says Cutalong is closed, lets go of what was clicked then, and comes back by itself', async () => {
    const p = panel([47931, 47932])
    await until(() => p.last()?.app === 'closed')
    p.say({ kind: 'event', event: { type: 'ask', text: '/takes', picked: null } })
    await new Promise((r) => setTimeout(r, 100))
    const { calls } = await listen(() => ({ view: view('Back') }))
    await until(() => p.last()?.app === 'open')
    expect(calls.flatMap((c) => c.events)).toEqual([])
  })

  it('passes by another app on its port', async () => {
    const other = await startPanelServer({ token: 'another', ports: [47931], call: async () => ({ view: view('Wrong'), rev: 1, jobs: [], wait: 60_000 }) })
    servers.push(other)
    const { calls } = await listen(() => ({ view: view('Right') }), [47932])
    const p = panel([47931, 47932])
    await until(() => p.last()?.app === 'open')
    expect(calls.length).toBeGreaterThan(0)
    expect(p.last().view?.items[0].text).toBe('Right')
  })
})
