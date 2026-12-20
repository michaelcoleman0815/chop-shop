import {
  PANEL_PROTOCOL,
  PANEL_TOKEN,
  type PanelAnswer,
  type PanelCall,
  type PanelDone,
  type PanelEvent,
  type PanelJob,
  type PanelPicked,
  type PanelSaid,
  type PanelSequence,
  type PanelState
} from '../shared/premiere/panel'

/**
 * The Cutalong panel's script, run by Premiere itself. It tells the Cutalong
 * app which sequence is open and what the person did, does what the app asks
 * of Premiere (write a sequence out, take a new one in, move the playhead),
 * and hands the app's view to the page that draws it (view.tsx). It changes
 * nothing in a sequence that is there.
 */

const ppro = require('premierepro')
const uxp = require('uxp')
const pair = window.CUTALONG

/** Looks at what is open this often; Cutalong itself is asked when something changed, or when it said to ask again. */
const LOOK = 250
/** While Cutalong is not open. */
const RETRY = 1500
/** Reading what is picked asks Premiere twice for every clip, so a big pick is read less often. */
const MANY_PICKED = 40

const session = `${Date.now()}-${Math.random().toString(36).slice(2)}`

// ---- The page ----

const page = document.createElement('webview') as WebviewElement
page.setAttribute('src', 'plugin:/view.html')
page.setAttribute('uxpAllowInspector', 'false')
document.body.appendChild(page)

const state: PanelState = { app: 'trying', view: null, picked: null, theme: 'dark', stuck: false }
let shown = ''
let ready = false
const show = (): void => {
  if (!ready) return
  const now = JSON.stringify(state)
  if (now === shown) return
  shown = now
  page.postMessage(now)
}

const hear = (e: Event): void => {
  let m = (e as MessageEvent).data as unknown
  if (typeof m === 'string') {
    try {
      m = JSON.parse(m)
    } catch {
      return
    }
  }
  if (!m || typeof m !== 'object' || !('kind' in m)) return
  const said = m as PanelSaid
  if (said.kind === 'ready') {
    ready = true
    shown = ''
    show()
  } else if (said.kind === 'event') {
    events.push(said.event)
    void turn(true)
  } else if (said.kind === 'open') {
    uxp.shell.openExternal('cutalong://open', 'Opens Cutalong, which this panel works through.').then(
      (why) => stuck(!!why),
      () => stuck(true)
    )
  }
}
window.addEventListener('message', hear)
page.addEventListener('message', hear)

const stuck = (is: boolean): void => {
  state.stuck = is
  show()
}

/** Premiere's own light or dark, read from what its style gives this page. */
function themeNow(): 'dark' | 'light' {
  const [r, g, b] = (getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g) ?? ['31', '31', '31']).map(Number)
  return r + g + b > 382 ? 'light' : 'dark'
}

// ---- What is open ----

const project = (): Promise<PremiereProject | null> => ppro.Project.getActiveProject().catch(() => null)

async function open(): Promise<{ at: PremiereSequence; is: PanelSequence } | null> {
  try {
    const at = await (await project())?.getActiveSequence()
    if (!at) return null
    return { at, is: { guid: at.guid.toString(), name: at.name, seconds: (await at.getEndTime()).seconds } }
  } catch {
    return null
  }
}

let pickedAt = 0
let pickWait = 0
/** The clips picked on the timeline, each with its sound counted once; null for none, and for all of it. */
async function picked(seq: { at: PremiereSequence; is: PanelSequence }): Promise<PanelPicked | null> {
  if (Date.now() - pickedAt < pickWait) return state.picked
  pickedAt = Date.now()
  try {
    const items = (await (await seq.at.getSelection())?.getTrackItems()) ?? []
    pickWait = items.length > MANY_PICKED ? 5000 : 500
    if (items.length === 0) return null
    const spans = new Set<string>()
    let from = Infinity
    let to = 0
    for (const c of items.slice(0, 400)) {
      const a = (await c.getStartTime()).seconds
      const b = (await c.getEndTime()).seconds
      spans.add(`${a.toFixed(3)} ${b.toFixed(3)}`)
      from = Math.min(from, a)
      to = Math.max(to, b)
    }
    if (!(to > from) || to - from > seq.is.seconds * 0.98) return null
    return { clips: spans.size, from, to }
  } catch {
    return null
  }
}

// ---- What Cutalong asks for ----

const found = async (guid: string): Promise<{ p: PremiereProject; s: PremiereSequence; all: PremiereSequence[] }> => {
  const p = await project()
  if (!p) throw new Error('No project is open in Premiere.')
  const all = await p.getSequences()
  const s = all.find((x) => x.guid.toString() === guid)
  if (!s) throw new Error('That sequence isn’t in the project that’s open now.')
  return { p, s, all }
}

async function work(job: PanelJob): Promise<PanelDone> {
  try {
    if (job.kind === 'seek') {
      const { s } = await found(job.guid)
      await s.setPlayerPosition(ppro.TickTime.createWithSeconds(job.seconds))
      return { id: job.id, ok: true }
    }
    if (job.kind === 'export') {
      const { s, all } = await found(job.guid)
      if (!(await ppro.ProjectConverter.exportAsFinalCutProXML(s, job.path, true))) throw new Error('Premiere couldn’t write that sequence out.')
      return { id: job.id, ok: true, names: all.map((x) => x.name) }
    }
    const p = await project()
    if (!p) throw new Error('No project is open in Premiere.')
    const before = new Set((await p.getSequences()).map((x) => x.guid.toString()))
    const took = await p.importFiles([job.path], true, await p.getRootItem(), false)
    const all = await p.getSequences()
    const made = all.filter((x) => !before.has(x.guid.toString()))
    const s = made.find((x) => x.name === job.name) ?? made[0]
    if (!took || !s) throw new Error('Premiere didn’t take the new sequence in. Nothing in your project changed.')
    await p.openSequence(s)
    await p.setActiveSequence(s)
    await ppro.ProjectConverter.exportAsFinalCutProXML(s, job.back, true).catch(() => false)
    return { id: job.id, ok: true, guid: s.guid.toString(), names: all.map((x) => x.name) }
  } catch (err) {
    return { id: job.id, ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

// ---- Cutalong ----

const events: PanelEvent[] = []
let sending: { batch: number; events: PanelEvent[] } = { batch: 0, events: [] }
const done: PanelDone[] = []
const taken = new Set<string>()
let queue: Promise<void> = Promise.resolve()
let rev = -1
let next = 0
let last = ''
let port = 0
let busy = false
let again = false

/** Cutalong's answer, or null when nothing there is the Cutalong this panel came from. */
async function call(req: PanelCall): Promise<PanelAnswer | null> {
  if (!pair) return null
  const body = JSON.stringify(req)
  for (const n of port ? [port, ...pair.ports.filter((x) => x !== port)] : pair.ports) {
    try {
      const r = await Promise.race([
        fetch(`http://localhost:${n}/panel`, { method: 'POST', headers: { 'content-type': 'application/json', [PANEL_TOKEN]: pair.token }, body }),
        new Promise<never>((_, no) => setTimeout(() => no(new Error('no answer')), 8000))
      ])
      if (!r.ok) continue
      const answer = (await r.json()) as PanelAnswer
      port = n
      return answer
    } catch {
      // Nothing on that port, or something else.
    }
  }
  port = 0
  return null
}

/** Looks at Premiere, and asks Cutalong when there is something to say or it is time. */
async function turn(now = false): Promise<void> {
  if (busy) {
    again ||= now
    return
  }
  busy = true
  try {
    const seq = await open()
    state.theme = themeNow()
    state.picked = seq ? await picked(seq) : null
    const key = JSON.stringify(seq?.is ?? null)
    if (now || key !== last || (done.length > 0 && state.app === 'open') || Date.now() >= next) {
      last = key
      if (sending.events.length === 0 && events.length > 0) sending = { batch: sending.batch + 1, events: events.splice(0) }
      const telling = done.slice()
      const answer = await call({ protocol: PANEL_PROTOCOL, session, sequence: seq?.is ?? null, batch: sending.batch, events: sending.events, done: telling, rev })
      if (answer) {
        sending.events = []
        done.splice(0, telling.length)
        if (answer.view) state.view = answer.view
        rev = answer.rev
        next = Date.now() + answer.wait
        state.app = 'open'
        state.stuck = false
        for (const job of answer.jobs) {
          if (taken.has(job.id)) continue
          taken.add(job.id)
          queue = queue.then(async () => {
            done.push(await work(job))
            void turn(true)
          })
        }
      } else {
        // What was clicked with nobody there is let go of, rather than done whenever Cutalong opens again.
        sending.events = []
        events.length = 0
        rev = -1
        next = Date.now() + RETRY
        state.app = 'closed'
      }
    }
    show()
  } finally {
    busy = false
    if (again) {
      again = false
      void turn(true)
    }
  }
}

setInterval(() => void turn(), LOOK)
void turn(true)
