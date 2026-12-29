// Clips from a sermon, for the media team: add the sermon (a link or the video), and its clips, the full sermon or both
// come back on a page of its own. Tick the ones to send, and each goes to the pastors by itself.
// Cutalong makes them (server/clips.js), on a computer this page opens it on and connects by itself. One that isn't right
// yet is changed by asking, on its own page, and comes back in the same place.

import { h, icon, api, link, go, menu, toast, problem, confirmBox, plural, fill, fileUrl, clock, day, called, face, firstName, long, ApiError, arrive, shift, softly, filling } from './ui.js'
import { whole as picture, cover, sign } from './media.js'
import { drawSide, standsLine } from './side.js'
import { askForKey } from './settings.js'
import { stages } from './steps.js'
import { goesIn, goesNote, tellDialog, teamItem } from './team.js'
import { prepare, inParts, patiently, keepAwake, kindOf, typeOf, usable } from './upload.js'

// What was asked for last time is what's asked for next time.
const MAKING = 'sermon-makes'
function kept() {
  try {
    const was = localStorage.getItem(MAKING)
    return ['clips', 'full', 'both'].includes(was) ? was : 'clips'
  } catch {
    return 'clips'
  }
}

// Files going up from this browser. They carry on while the person looks at other pages.
const sending = new Map()
const warn = (event) => event.preventDefault()
// A computer rather than a phone or tablet: the one place Cutalong can be opened from here.
const desk = window.matchMedia('(hover: hover) and (pointer: fine)')

async function sendUp(file, make) {
  const started = await api.post('/api/clips', { make, file: { name: file.name, type: typeOf(file), size: file.size } })
  const job = { part: 0, stop: new AbortController() }
  const { signal } = job.stop
  sending.set(started.id, job)
  window.addEventListener('beforeunload', warn)
  keepAwake(true)
  const run = async () => {
    try {
      // A picture of it, once this browser has found one. The upload doesn't wait for it, or mind if there isn't one.
      prepare(file).then((info) => info.view && !signal.aborted && fetch(`/api/clips/${started.id}/thumb`, { method: 'PUT', body: info.view, headers: { 'Content-Type': 'image/jpeg' } }))
        .then((r) => r && page && look()).catch(() => {})
      const parts = await inParts(file, started, `/api/clips/${started.id}/part`, (part) => {
        job.part = part
        page?.draw()
      }, signal)
      await patiently(() => api.post(`/api/clips/${started.id}/uploaded`, { parts }), signal)
    } catch (error) {
      await api.del(`/api/clips/${started.id}`).catch(() => {})
      if (!signal.aborted) problem(error)
    } finally {
      sending.delete(started.id)
      if (!sending.size) {
        window.removeEventListener('beforeunload', warn)
        keepAwake(false)
      }
      if (page) look()
    }
  }
  run()
  return started
}

// Opens Cutalong on this computer. The link carries a code that works once, which connects it the first time; after
// that it only brings it up.
async function openCutalong() {
  try {
    const { link: open } = await api.post('/api/computers/code')
    // Leaving for another app isn't leaving the page, so a file going up doesn't ask about it.
    window.removeEventListener('beforeunload', warn)
    location.href = open
    setTimeout(() => sending.size && window.addEventListener('beforeunload', warn), 1000)
  } catch (error) {
    problem(error)
  }
}

// ---------- Words ----------

const STAGE = {
  getting: () => 'Getting the video',
  listening: () => 'Listening',
  finding: () => 'Finding the best moments',
  making: (s) => (s.n && s.of ? `Making clip ${s.n} of ${s.of}` : 'Making the clips'),
  sending: (s) => (s.n && s.of ? `Making clip ${s.n} of ${s.of}` : 'Making the clips'),
  whole: () => 'Making the full sermon'
}

// What a sermon goes through, and how much of the whole job each step is (Cutalong's own shares, src/main/sermons.ts).
// One from this device goes up first, and coming down again to Cutalong is the end of the same step.
const SHARES = {
  clips: { getting: [0, 0.12], listening: [0.12, 0.5], finding: [0.5, 0.58], making: [0.58, 1] },
  full: { getting: [0, 0.12], listening: [0.12, 0.5], whole: [0.5, 1] },
  both: { getting: [0, 0.08], listening: [0.08, 0.34], finding: [0.34, 0.4], making: [0.4, 0.68], whole: [0.68, 1] }
}
const STEPS = { getting: 'Getting the video', listening: 'Listening to the sermon', finding: 'Finding the best moments', making: 'Making the clips', whole: 'Making the full sermon' }
const UP = 0.8
// About to begin: there's a Cutalong open that can make it, and nothing else before it.
const starting = (s, computers) => s.status === 'waiting' && computers.some((c) => c.on && canMake(s, c)) && !data.sermons.some((x) => x.status === 'working' && !x.quiet)
function steps(s) {
  const shares = SHARES[s.make] || SHARES.clips
  const names = Object.keys(shares).map((k) => (k === 'getting' && s.from === 'file' ? 'Uploading the video' : STEPS[k]))
  const from = s.from === 'file' ? UP : 0
  if (s.status === 'done') return { names, at: names.length }
  if (s.status === 'uploading') {
    const up = sending.get(s.id)?.part ?? s.percent
    return { names, at: 0, part: up * UP, more: `${Math.floor(up * UP * 100)}%` }
  }
  if (s.status !== 'working') return { names, at: from || starting(s, data.computers) ? 0 : -1, part: from, more: '' }
  const stage = s.stage === 'sending' ? 'making' : shares[s.stage] ? s.stage : 'getting'
  const [a, b] = shares[stage]
  const got = Math.min(1, Math.max(0, (s.percent - a) / (b - a)))
  const part = stage === 'getting' ? from + (1 - from) * got : got
  return { names, at: Object.keys(shares).indexOf(stage), part, more: stage === 'making' ? (s.n && s.of ? `${s.n} of ${s.of}` : '') : part ? `${Math.floor(part * 100)}%` : '' }
}

// What it's called, if anyone ever called it something: not where it came from, or what a camera named the file.
function titled(title) {
  const name = title.replace(/\.(mp4|mov|m4v|mkv|webm|avi)$/i, '')
  return /^(YouTube|Google Drive) video$/.test(name) || /^\p{L}{1,4}[ _-]?\d{3,}$/u.test(name) || !/\p{L}{3}/u.test(name) ? '' : name
}

// "Full sermon and 6 clips"
function made(clips) {
  const full = clips.filter((c) => c.whole).length
  const rest = clips.length - full
  return [full && 'Full sermon', (rest || !full) && plural(rest, 'clip')].filter(Boolean).join(' and ')
}

// A Cutalong from before it made whole sermons leaves them waiting.
const canMake = (s, c) => s.make === 'clips' || c.whole

function says(s, computers) {
  if (s.status === 'uploading') return s.quiet && !sending.has(s.id) ? 'The upload stopped' : 'Uploading'
  if (s.status === 'waiting') {
    if (computers.some((c) => c.on && canMake(s, c))) return starting(s, computers) ? 'Starting' : 'Up next'
    return computers.length && !computers.some((c) => canMake(s, c)) ? 'Update Cutalong to start' : 'Waiting for Cutalong'
  }
  if (s.status === 'working') return s.quiet ? 'Waiting for Cutalong' : (STAGE[s.stage] || STAGE.getting)(s)
  if (s.status === 'done') return `${made(s.clips)}${s.sent ? ' · Sent' : ''}`
  if (s.status === 'failed') return s.why
  return 'Stopped'
}

// The day it was added, unless two were that day: then what each is called, if it's called anything.
const nameOf = (s) => (data.sermons.filter((x) => day(x.createdAt) === day(s.createdAt)).length > 1 && titled(s.title)) || day(s.createdAt)
const isSent = (s) => s.clips.some((c) => c.review)
// Clips delete themselves like a review does: this long after they were sent, or made if they never were. Only worth a
// word once that's close.
function goesSoon(s, keepDays) {
  const goes = s.goesFrom && s.status !== 'working' ? goesIn({ createdAt: s.goesFrom }, keepDays) : null
  return goes?.soon ? (isSent(s) && !s.sent ? `What isn’t sent deletes ${goes.words}` : `Deletes ${goes.words}`) : ''
}
// Being changed right now, so it isn't sent yet.
const changing = (c) => ['waiting', 'working'].includes(c.ask?.status)

// Where a sermon stands, in a word or two.
function place(s, computers) {
  if (s.status === 'done') return isSent(s) ? { is: 'fine', sign: 'check', words: 'Sent' } : { words: made(s.clips) }
  if (s.status === 'failed') return { is: 'out', sign: 'x', words: 'Didn’t work' }
  return { words: says(s, computers) }
}

// ---------- What's read, for whichever page is open ----------

let data = { sermons: [], computers: [], claude: true }
let page = null
let timer = 0
let asked = 0

const rowsOf = ({ sermons, computers }) => sermons.map((s) => ({ id: s.id, to: `/clips/${s.id}`, title: nameOf(s), picture: s.hasThumb ? `/api/clips/${s.id}/thumb` : '', stands: place(s, computers) }))
export function keptSermons(memory) {
  const had = memory.read('/api/clips')
  if (!had) return null
  data = had
  return rowsOf(data)
}

async function read(options) {
  data = await api.get('/api/clips', options)
  drawSide('clips', rowsOf(data))
}

// Asked again every few seconds while something's being made, and now and then otherwise.
async function look() {
  clearTimeout(timer)
  const mine = ++asked
  try {
    if (!document.hidden) {
      const now = await api.get('/api/clips')
      if (mine !== asked || !page) return
      data = now
      drawSide('clips', rowsOf(data))
      page.draw()
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return
  }
  if (mine === asked) next()
}
function next() {
  clearTimeout(timer)
  if (page) timer = setTimeout(look, data.sermons.some((s) => ['waiting', 'working', 'uploading'].includes(s.status) || s.clips.some(changing)) ? 3000 : 20000)
}
// Kept up to date for as long as it's the page that's open.
function watch(draw) {
  const mine = { draw }
  const back = () => !document.hidden && look()
  document.addEventListener('visibilitychange', back)
  page = mine
  next()
  return () => {
    if (page === mine) {
      page = null
      clearTimeout(timer)
    }
    document.removeEventListener('visibilitychange', back)
  }
}

// What all of these pages share: they're kept up to date, and a sermon can be dropped anywhere on one.
function live(el, draw, stop = null) {
  const overlay = h('div', { class: 'drop-overlay', hidden: true, 'aria-hidden': 'true' }, h('div', null, icon('upload', 40), h('p', null, 'Drop the sermon here')))
  let depth = 0
  const holds = (event) => data.claude && [...(event.dataTransfer?.types || [])].includes('Files')
  const dragging = {
    dragenter: (event) => {
      if (!holds(event)) return
      event.preventDefault()
      depth += 1
      overlay.hidden = false
    },
    dragover: (event) => holds(event) && event.preventDefault(),
    dragleave: (event) => {
      if (!holds(event)) return
      depth = Math.max(0, depth - 1)
      overlay.hidden = depth === 0
    },
    drop: (event) => {
      if (!holds(event)) return
      event.preventDefault()
      depth = 0
      overlay.hidden = true
      takeFiles([...event.dataTransfer.files], kept()).catch(problem)
    }
  }
  for (const [type, run] of Object.entries(dragging)) window.addEventListener(type, run)
  el.append(overlay)
  draw()
  const away = watch(draw)
  return {
    el,
    stop: () => {
      away()
      for (const [type, run] of Object.entries(dragging)) window.removeEventListener(type, run)
      stop?.()
    }
  }
}

// ---------- Adding one ----------

// Added: on to its own page, where it's made.
async function opened(id) {
  await read()
  go(`/clips/${id}`)
  if (!data.computers.some((c) => c.on) && desk.matches) openCutalong()
}
async function takeFiles(files, make) {
  const video = usable(files).find((f) => kindOf(f) === 'video')
  if (!video) return toast('That isn’t a video.', { bad: true })
  return opened((await sendUp(video, make)).id)
}

export async function newSermon(app) {
  await read({ within: 3000 })
  // One field and one button. A file starts as soon as it's chosen or dropped.
  const url = h('input', {
    class: 'sermon-input', id: 'sermon-link', type: 'text', inputmode: 'url', enterkeyhint: 'go', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    placeholder: 'Paste a sermon link', 'aria-label': 'A link to the sermon, on YouTube or in Google Drive', oninput: () => ready()
  })
  const pick = h('input', { type: 'file', accept: 'video/*,.mov,.mp4,.m4v,.mkv', class: 'visually-hidden', tabindex: '-1', 'aria-hidden': 'true', onchange: () => {
    const files = [...pick.files]
    pick.value = ''
    takeFiles(files, making).catch(problem)
  } })
  const make = h('button', { type: 'submit', class: 'btn btn-primary' })
  // What to make of it: on and off like the people a review goes to, with at least one always on.
  let making = kept()
  const chips = [['clips', 'Clips'], ['full', 'Full sermon']].map(([what, name]) => {
    const chip = h('button', { type: 'button', class: 'chip', onclick: () => {
      const other = what === 'clips' ? 'full' : 'clips'
      // Turning off the only one on turns the other on instead.
      making = making === 'both' ? other : making === what ? other : 'both'
      try {
        localStorage.setItem(MAKING, making)
      } catch {
        // Not kept in a private window.
      }
      chosen()
    } }, h('span', { class: 'box', 'aria-hidden': 'true' }, icon('check', 15)), name)
    return { chip, what }
  })
  const choose = h('div', { class: 'chips sermon-makes', role: 'group', 'aria-label': 'What to make' }, chips.map((c) => c.chip))
  function chosen() {
    for (const { chip, what } of chips) {
      chip.setAttribute('aria-pressed', String(making === what || making === 'both'))
    }
    const words = h('span', null, { clips: 'Make clips', full: 'Make sermon', both: 'Make both' }[making])
    const was = make.textContent
    fill(make, words)
    if (was) arrive(words, { ms: 160 })
  }
  // The field has the link back if it didn't take.
  const bar = h('form', { class: 'sermon-add', novalidate: true, onsubmit: async (event) => {
    event.preventDefault()
    if (make.disabled) return
    make.disabled = true
    try {
      await opened((await api.post('/api/clips', { link: url.value, make: making })).id)
    } catch (error) {
      ready()
      problem(error)
    }
  } }, url, h('button', { type: 'button', class: 'btn btn-plain btn-icon', 'aria-label': 'Choose a video instead', title: 'Choose a video', onclick: () => pick.click() }, icon('upload', 22)), make, pick)
  const form = h('div', { class: 'sermon-new' }, bar, choose)
  const ready = () => { make.disabled = !url.value.trim() }
  // Until there's a key (it's kept in Settings), adding it is the one thing to do here.
  const key = h('button', {
    class: 'btn btn-primary btn-tall', type: 'button', onclick: async () => {
      if (!(await askForKey())) return
      app.claude = true
      data = { ...data, claude: true }
      draw()
      url.focus()
    }
  }, 'Add your Claude key')
  const draw = () => {
    key.hidden = data.claude
    form.hidden = !data.claude
  }
  chosen()
  ready()
  if (data.claude && desk.matches) requestAnimationFrame(() => url.focus({ preventScroll: true }))
  return live(h('main', { class: 'page clips-new', id: 'main' },
    data.sermons.length ? link('/clips', { class: 'round clips-back', 'aria-label': 'All sermons' }, icon('back', 25)) : null,
    h('h1', null, 'Add a sermon'), form, key), draw)
}

// ---------- Every sermon, on a phone ----------

export async function clipsPage(app) {
  await read()
  if (!data.sermons.length) return newSermon(app)
  const list = h('div', { class: 'revs' })
  const cards = new Map()
  const draw = () => shift(list, () => {
    const now = data.sermons.map((s) => {
      const stands = place(s, data.computers)
      const soon = goesSoon(s, app.keepDays)
      const key = JSON.stringify([nameOf(s), stands, soon, s.hasThumb, !s.hasThumb && s.clips.map((c) => c.version)])
      const had = cards.get(s.id)
      if (had?.key === key) return had.el
      const el = link(`/clips/${s.id}`, { class: 'rev', dataset: { key: s.id } },
        s.hasThumb ? h('span', { class: 'cover', 'aria-hidden': 'true' }, picture(`/api/clips/${s.id}/thumb`)) : cover(s.clips.filter((c) => !c.whole).map((c) => c.version), true),
        h('span', { class: 'rev-line' }, h('b', null, nameOf(s)), standsLine(stands)),
        soon ? h('span', { class: 'goes-soon' }, soon) : null)
      cards.set(s.id, { key, el })
      return el
    })
    if (now.length !== list.children.length || now.some((el, k) => el !== list.children[k])) fill(list, now)
  })
  return live(h('main', { class: 'page wide stack-lg', id: 'main' },
    h('div', { class: 'page-head' }, h('h1', null, 'Clips'),
      link('/clips/new', { class: 'round round-main', 'aria-label': 'Add a sermon' }, icon('plus', 24))),
    list), draw)
}

// ---------- One clip ----------

// Everything's going unless it's been left out. What's been left out is remembered on this computer.
const LEFT = 'clips-left-out'
const leftOut = new Set((() => {
  try {
    return JSON.parse(localStorage.getItem(LEFT)) || []
  } catch {
    return []
  }
})())
function leave(cid, out) {
  if (out) leftOut.add(cid)
  else leftOut.delete(cid)
  try {
    localStorage.setItem(LEFT, JSON.stringify([...leftOut].slice(-300)))
  } catch {
    // Not kept in a private window.
  }
}

const ANSWERS = { fine: 'Approved', some: 'Partly approved', changes: 'A change asked for', out: 'Not approved', skipped: 'Not answered', waiting: 'Waiting for an answer' }

// Upright and whole, as it's posted. On a computer, resting the pointer on one plays it without sound.
function clipTile(sid, c, ticked) {
  const name = called(c.name)
  const pic = link(c.review ? `/r/${c.review}/i/${c.id}` : `/clips/${sid}/${c.id}`, { class: 'clip-pic', 'aria-label': name, title: name },
    picture(fileUrl(c.version, 'view'), { small: fileUrl(c.version, 'thumb') }), c.duration ? h('span', { class: 'time' }, clock(c.duration)) : null)
  const tick = c.review ? sign(c.answer, ANSWERS[c.answer]) : changing(c) ? h('span', { class: 'busy-dot', role: 'img', 'aria-label': 'Being changed' }) : h('button', { type: 'button', class: 'tick', 'aria-label': `Send ${name}`, onclick: () => {
    leave(c.id, !leftOut.has(c.id))
    set()
    ticked()
  } }, h('span', null, icon('check', 19)))
  const el = h('li', { class: 'clip', dataset: { key: c.id } }, pic, tick)
  const set = () => {
    if (c.review || changing(c)) return
    tick.setAttribute('aria-pressed', String(!leftOut.has(c.id)))
    el.dataset.out = leftOut.has(c.id) ? '1' : ''
  }
  set()
  let soon = 0
  let playing = null
  const stop = () => {
    clearTimeout(soon)
    playing?.remove()
    playing = null
  }
  el.addEventListener('pointerenter', () => {
    if (!desk.matches || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    soon = setTimeout(() => {
      playing = h('video', { src: fileUrl(c.version, 'original'), muted: true, loop: true, playsinline: true, 'aria-hidden': 'true', onplaying: (event) => event.target.classList.add('on') })
      playing.muted = true
      pic.append(playing)
      playing.play().catch(stop)
    }, 200)
  })
  el.addEventListener('pointerleave', stop)
  return el
}

// ---------- One sermon ----------

const SVG = 'http://www.w3.org/2000/svg'

// Drawn once, then kept up to date in place, so a picture never blinks and a bar moves along rather than starting again.
export async function sermonPage(app, id) {
  const [, { people }] = await Promise.all([read({ within: 3000 }), api.get('/api/people')])
  const pastors = people.filter((p) => p.role === 'pastor')
  // Everyone's sent them until someone's tapped off.
  const to = new Set(pastors.map((p) => p.id))
  let now = null
  if (!data.sermons.some((s) => s.id === id)) {
    return h('main', { class: 'page stack', id: 'main' }, link('/clips', { class: 'back' }, icon('back', 20), 'Clips'), h('h1', null, 'Not here any more'))
  }

  const heroPic = h('div', { class: 'hero-pic', dataset: { key: 'pic' } })
  const title = h('h1', { dataset: { key: 'day' } })
  const sub = h('p', { class: 'hero-sub', dataset: { key: 'name' } })
  const line = h('p', { class: 'hero-line' })
  const way = stages()
  way.el.hidden = true
  // Between the last step being done and the list of them making way: what comes next waits for that.
  let ending = false
  const whom = h('div', { class: 'progress', role: 'group', 'aria-label': 'Who they go to' }, pastors.map((p) => h('button', { type: 'button', class: 'progress-chip', 'aria-pressed': 'true', onclick: (event) => {
    if (to.has(p.id)) to.delete(p.id)
    else to.add(p.id)
    event.currentTarget.setAttribute('aria-pressed', String(to.has(p.id)))
    drawActs()
  } }, face(p.name), h('b', null, firstName(p.name)))))
  const act = h('span', { class: 'act' })
  const fullAct = h('span', { class: 'act act-full' })
  const more = menu('More for this sermon', () => [
    now.canRetry && ['failed', 'stopped'].includes(now.status) ? { label: 'Try again', icon: 'refresh', run: retry } : null,
    now.status === 'working' ? { label: 'Stop', icon: 'stop', run: () => ask(() => api.post(`/api/clips/${id}/stop`)) } : null,
    now.status === 'uploading' ? { label: 'Stop', icon: 'stop', run: drop } : null,
    !['working', 'uploading'].includes(now.status) ? { label: 'Take it off this page', icon: 'trash', run: drop } : null,
    now.goesFrom ? goesNote({ createdAt: now.goesFrom }, app.keepDays, isSent(now) && !now.sent ? 'What isn’t sent deletes itself' : 'Deletes itself') : null
  ].filter(Boolean))
  const marks = h('div', { class: 'talk-line' })
  const wires = document.createElementNS(SVG, 'svg')
  wires.setAttribute('class', 'wires')
  const talk = h('div', { class: 'talk', hidden: true, 'aria-hidden': 'true', dataset: { key: 'talk' } }, marks, wires)
  const clips = h('ul', { class: 'clips', hidden: true })
  // On a phone the full sermon has a line of its own under the clips.
  const fullRow = h('div', { class: 'full-row', hidden: true })
  const tiles = new Map()

  async function ask(run, words) {
    try {
      await run()
      if (words) toast(words)
    } catch (error) {
      problem(error)
    }
    look()
  }
  async function drop() {
    const mine = sending.get(id)
    if (mine) mine.stop.abort()
    else await ask(() => api.del(`/api/clips/${id}`), isSent(now) ? 'What you sent is still in Reviews.' : null)
    go('/clips', { replace: true })
  }
  async function retry() {
    const waiting = now.clips.filter((c) => !c.review)
    if (waiting.length && !(await confirmBox('Start again?', `What it had made (${made(waiting).toLowerCase()}) will be made again.`, 'Start again'))) return
    await ask(() => api.post(`/api/clips/${id}/retry`))
  }

  let going = false
  async function send(items, words) {
    if (going) return
    going = true
    drawActs()
    try {
      const { results } = await api.post(`/api/clips/${id}/send`, { items: items.map((c) => c.id), to: [...to], auto: app.can.text || app.can.email })
      going = false
      await look()
      await tellDialog(app, results, words)
    } catch (error) {
      going = false
      problem(error)
      look()
    }
    going = false
    if (now) drawActs()
  }

  // `rest`: the words a phone leaves out, where what they're about is right there.
  const button = (words, run, { main = true, shape = '', rest = '' } = {}) => h('button', { type: 'button', class: `btn ${main ? 'btn-primary' : 'btn-quiet'}`, 'aria-label': words + rest, onclick: run }, shape ? icon(shape, 20) : null, h('span', null, words, rest ? h('span', { class: 'rest' }, rest) : null))
  const put = (slot, key, el) => {
    if (slot.dataset.shows === key) return
    const first = slot.dataset.shows === undefined
    slot.dataset.shows = key
    const it = key ? el() : null
    fill(slot, it)
    slot.hidden = !key
    if (!first && it) arrive(it.querySelector('span') || it, { ms: 160 })
  }

  // The one thing to do next: send the ticked ones once it's made, or get it going again.
  function drawActs() {
    const s = now
    const waits = (s.status === 'waiting' || (s.status === 'working' && s.quiet)) && !data.computers.some((c) => c.on)
    const ready = !ending && ['done', 'failed', 'stopped'].includes(s.status)
    const short = s.clips.filter((c) => !c.whole && !c.review)
    const ticked = short.filter((c) => !leftOut.has(c.id) && !changing(c))
    const whole = s.clips.find((c) => c.whole)
    const noone = pastors.length && !to.size
    if (waits && desk.matches) put(act, 'open', () => button('Open Cutalong', openCutalong))
    else if (['failed', 'stopped'].includes(s.status) && s.canRetry && !short.length) put(act, 'retry', () => button('Try again', retry, { shape: 'refresh' }))
    else if (ready && short.length) {
      put(act, `send-${ticked.length}`, () => button(ticked.length ? `Send ${ticked.length}` : 'Send', () => {
        if (!pastors.length) return toast('Add your pastors in Settings first.')
        const list = now.clips.filter((c) => !c.whole && !c.review && !leftOut.has(c.id) && !changing(c))
        send(list, `${plural(list.length, 'clip')} sent`)
      }, { shape: 'send', rest: ticked.length === 1 ? ' clip' : ' clips' }))
      act.firstChild.disabled = going || !ticked.length || noone
    } else put(act, '', null)
    if (ready && whole && !whole.review) {
      const run = () => (pastors.length ? send([now.clips.find((c) => c.whole)], 'Full sermon sent') : toast('Add your pastors in Settings first.'))
      put(fullAct, 'full', () => button('Send', run, { main: !short.length, shape: short.length ? '' : 'send', rest: ' full sermon' }))
      fullAct.firstChild.disabled = going || noone || changing(whole)
    } else if (whole?.review) put(fullAct, `sent-${whole.answer}`, () => link(`/r/${whole.review}`, { class: 'btn btn-quiet' }, sign(whole.answer, ANSWERS[whole.answer]), h('span', null, 'Full sermon')))
    else put(fullAct, '', null)
    whom.hidden = pastors.length < 2 || !(ready && s.clips.some((c) => !c.review))
    clips.dataset.picking = ready ? '1' : ''
  }

  // The whole sermon as a line, a mark where each clip was taken from, and on a computer a thread down to the clip itself.
  function drawTalk() {
    const short = shorts()
    const on = short.length > 0 && short.every((c) => c.at !== null)
    talk.hidden = !on
    if (!on) return
    const key = short.map((c) => `${c.id}${leftOut.has(c.id) && !c.review ? '-' : '+'}`).join()
    if (marks.dataset.shows !== key) {
      marks.dataset.shows = key
      fill(marks, short.map((c) => h('i', { dataset: { out: leftOut.has(c.id) && !c.review ? '1' : '' }, style: { left: `${c.at * 100}%` } })))
    }
    wire()
  }
  function wire() {
    const short = shorts()
    const box = talk.getBoundingClientRect()
    const at = short.map((c) => tiles.get(c.version)?.getBoundingClientRect())
    // Only where they're all in one row, under the line.
    const threaded = box.width > 0 && at.every((r) => r && Math.abs(r.top - at[0].top) < 2) && !window.matchMedia('(max-width: 47.99rem)').matches
    talk.dataset.threaded = threaded ? '1' : ''
    wires.setAttribute('viewBox', `0 0 ${Math.max(1, Math.round(box.width))} 38`)
    wires.replaceChildren(...(threaded ? short.map((c, k) => {
      const from = Math.round(c.at * box.width)
      const till = Math.round(at[k].left - box.left + at[k].width / 2)
      const path = document.createElementNS(SVG, 'path')
      path.setAttribute('d', `M${from} 10 C${from} 26 ${till} 18 ${till} 37`)
      if (leftOut.has(c.id) && !c.review) path.setAttribute('class', 'out')
      return path
    }) : []))
  }
  // In the order they come in the sermon, once that's known; until then, best first.
  const shorts = () => {
    const short = now.clips.filter((c) => !c.whole)
    return short.length && short.every((c) => c.at !== null) ? [...short].sort((a, b) => a.at - b.at) : short
  }

  function draw() {
    const s = data.sermons.find((x) => x.id === id)
    if (!s) return
    const was = now
    now = s
    const { computers } = data
    root.dataset.status = s.status
    const whole = s.clips.find((c) => c.whole)

    const shown = `${whole?.version || ''} ${s.hasThumb}`
    if (heroPic.dataset.shows !== shown) {
      heroPic.dataset.shows = shown
      const src = whole ? fileUrl(whole.version, 'view') : s.hasThumb ? `/api/clips/${id}/thumb` : ''
      root.dataset.pic = src ? 'yes' : 'no'
      fill(heroPic, src ? softly(h('img', { src, alt: '', decoding: 'async' })) : icon('video', 40),
        // The full sermon plays from its own picture.
        whole ? link(whole.review ? `/r/${whole.review}/i/${whole.id}` : `/clips/${id}/${whole.id}`, { class: 'hero-play', 'aria-label': 'Play the full sermon' }, h('span', { class: 'play' }, icon('play', 26)), whole.duration ? h('span', null, clock(whole.duration)) : null) : null)
    }
    const name = day(s.createdAt)
    if (title.textContent !== name) {
      title.dataset.long = long(name)
      fill(title, name)
    }
    const named = titled(s.title)
    if (sub.textContent !== named) fill(sub, named)
    sub.hidden = !named
    // Its steps say how it's going, and once there's something to look at, the clips speak for themselves until they're
    // about to go. What's left for the line is anything that's holding it up.
    const soon = s.status === 'done' ? goesSoon(s, app.keepDays) : ''
    const working = (s.status === 'uploading' && (sending.has(id) || !s.quiet)) || (s.status === 'working' && !s.quiet) || starting(s, computers)
    const words = s.status === 'done' ? soon : working ? '' : says(s, computers)
    if (line.textContent !== words) {
      // Only its number going up isn't news.
      const same = line.textContent.replace(/\d+/g, '') === words.replace(/\d+/g, '')
      fill(line, words)
      line.hidden = !words
      if (was && !same) arrive(line)
    }
    line.dataset.bad = s.status === 'failed' || soon ? '1' : ''

    const busy = ['uploading', 'waiting', 'working'].includes(s.status)
    if (busy) {
      ending = false
      const { names, at, ...how } = steps(s)
      way.draw(names, at, { ...how, still: !working })
      way.el.hidden = false
    } else if (!way.el.hidden && s.status === 'done') {
      // The last ring gets to the end and has its tick for a moment, then the clips move up into the room, and can be sent.
      way.draw(steps(s).names, steps(s).at)
      if (!ending) {
        ending = true
        way.over().then(() => setTimeout(() => {
          if (!ending) return
          ending = false
          shift(root, () => {
            way.el.hidden = true
            root.dataset.busy = ''
            drawActs()
            placeFull()
          })
          drawTalk()
        }, 700))
      }
    } else if (!ending) way.el.hidden = true
    root.dataset.busy = busy || ending ? '1' : ''

    const short = shorts()
    const coming = s.status === 'working' && ['making', 'sending'].includes(s.stage) ? Math.max(0, (s.of || 0) - short.length) : 0
    // A tile is drawn again only when it's been sent or answered since.
    const keyOf = (c) => `${c.version} ${c.review} ${c.answer} ${changing(c)}`
    const seen = new Map(short.map((c) => [c.version, keyOf(c)]))
    for (const [version, tile] of tiles) {
      if (seen.get(version) === tile.dataset.is) continue
      tile.remove()
      tiles.delete(version)
    }
    short.forEach((c, k) => {
      const fresh = !tiles.has(c.version)
      if (fresh) {
        const tile = clipTile(id, c, ticked)
        tile.dataset.is = keyOf(c)
        tiles.set(c.version, tile)
      }
      const tile = tiles.get(c.version)
      if (clips.children[k] !== tile) clips.insertBefore(tile, clips.children[k] || null)
      if (fresh && was) arrive(tile, { ms: 260 })
    })
    while (clips.children.length > short.length + coming) clips.lastChild.remove()
    while (clips.children.length < short.length + coming) clips.append(h('li', { class: 'clip clip-coming', 'aria-hidden': 'true' }, h('span', { class: 'clip-pic' })))
    clips.hidden = !clips.children.length
    clips.style.setProperty('--n', String(Math.max(4, Math.min(7, clips.children.length))))

    drawActs()
    drawTalk()
    const rowKey = whole ? `${whole.version} ${whole.review}` : ''
    if (fullRow.dataset.shows !== rowKey) {
      fullRow.dataset.shows = rowKey
      fullRow.hidden = !whole
      fill(fullRow, whole ? h('b', null, 'Full sermon') : null)
    }
    placeFull()
  }
  const ticked = () => {
    drawActs()
    drawTalk()
  }
  // Sending the full sermon sits beside the main button, or on its own line on a phone.
  const small = window.matchMedia('(max-width: 47.99rem)')
  function placeFull() {
    const alone = small.matches && now.clips.some((c) => !c.whole)
    const home = alone ? fullRow : acts
    fullRow.hidden = !alone || !now.clips.some((c) => c.whole)
    if (fullAct.parentNode !== home) home === acts ? acts.insertBefore(fullAct, more) : fullRow.append(fullAct)
  }

  const acts = h('div', { class: 'acts' }, act, fullAct, more)
  const root = h('main', { class: 'page wide sermon-page', id: 'main' },
    h('header', { class: 'hero hero-sermon' }, heroPic,
      h('div', { class: 'hero-say' }, title, sub, line, way.el, whom, acts),
      link('/clips', { class: 'round rbar-back', 'aria-label': 'All sermons' }, icon('back', 25))),
    talk, clips, fullRow)
  const measure = window.ResizeObserver ? new ResizeObserver(() => now && !talk.hidden && wire()) : null
  measure?.observe(clips)
  const turned = () => now && (placeFull(), drawTalk())
  small.addEventListener('change', turned)
  return live(root, draw, () => {
    measure?.disconnect()
    small.removeEventListener('change', turned)
  })
}

// ---------- Asking for a change ----------

// What's half typed about one stays while the others are looked at.
const typed = new Map()

const hasIt = (a) => a.status === 'working' && !a.quiet
function step(a) {
  if (!hasIt(a)) return data.computers.some((c) => c.on) && !a.quiet ? 'Starting' : 'Waiting for Cutalong'
  return a.percent < 0.35 ? 'Working it out' : a.percent < 0.85 ? 'Making it' : 'Almost there'
}

// One field. What was asked takes its place while it's being done, and then what's different, which can be undone.
function askBox(cid) {
  let clip = null
  // Asked this moment, before the page has heard back.
  let sent = null
  const base = `/api/clips/items/${cid}/ask`
  const field = h('textarea', { class: 'ask-field', rows: '1', maxlength: '500', enterkeyhint: 'send', placeholder: 'Ask for a change', 'aria-label': 'Ask for a change', value: typed.get(cid) || '',
    oninput: () => ready(),
    onkeydown: (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
      event.preventDefault()
      form.requestSubmit()
    } })
  const go = h('button', { type: 'submit', class: 'ask-go', 'aria-label': 'Ask' }, icon('up', 22))
  const form = h('form', { class: 'ask-form', novalidate: true, onsubmit: async (event) => {
    event.preventDefault()
    const words = field.value.trim()
    if (!words || sent) return
    sent = { text: words, status: 'waiting', percent: 0 }
    put('')
    draw()
    try {
      await api.post(base, { text: words })
      await look()
    } catch (error) {
      put(words)
      problem(error)
    }
    sent = null
    draw()
  } }, field, go)
  const words = h('p', { class: 'ask-words' })
  const state = h('span')
  const part = h('i')
  const bar = h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'How far it’s got', 'aria-valuemin': '0', 'aria-valuemax': '100' }, part)
  const fills = filling(part)
  const stop = h('button', { type: 'button', class: 'round ask-stop', 'aria-label': 'Stop', title: 'Stop', onclick: () => {
    const was = clip.ask?.text
    if (was && !field.value) put(was)
    run(stop, `${base}/stop`)
  } }, icon('x', 20))
  const doing = h('div', { class: 'ask-doing' }, h('div', null, words, h('p', { class: 'ask-state', role: 'status' }, h('i', { class: 'busy-dot', 'aria-hidden': 'true' }), state)), stop, bar)
  const reply = h('p')
  const undo = h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => run(undo, `${base}/undo`) }, 'Undo')
  const said = h('div', { class: 'ask-said', role: 'status' }, reply, undo)
  const el = h('div', { class: 'ask' }, said, doing, form)

  function put(text) {
    field.value = text
    ready()
  }
  function ready() {
    typed.set(cid, field.value)
    go.disabled = !field.value.trim()
  }
  async function run(button, path) {
    button.disabled = true
    try {
      await api.post(path)
    } catch (error) {
      problem(error)
    }
    await look()
    button.disabled = false
  }

  let shows = null
  function draw(now = clip) {
    clip = now
    const a = sent || clip.ask
    const busy = Boolean(sent) || changing(clip)
    const is = busy ? 'doing' : a ? a.status : 'idle'
    el.hidden = !busy && !clip.canAsk && !a
    form.hidden = busy || !clip.canAsk
    doing.hidden = !busy
    said.hidden = busy || !a
    if (busy) {
      if (words.textContent !== a.text) fill(words, a.text)
      const at = step(a)
      if (state.textContent !== at) {
        fill(state, at)
        if (shows === 'doing') arrive(state, { ms: 160 })
      }
      if (shows !== 'doing') fills.clear()
      bar.setAttribute('aria-valuenow', String(Math.round(a.percent * 100)))
      // Empty while there's no computer to do it.
      fills.to(a.percent, hasIt(a) ? 0.16 : at === 'Starting' ? 0.1 : 0)
    } else if (a) {
      if (reply.textContent !== a.reply) fill(reply, a.reply)
      said.dataset.bad = a.status === 'failed' ? '1' : ''
      undo.hidden = !a.undo
      // What didn't work is there to change and ask again.
      if (shows === 'doing' && a.status === 'failed' && !field.value) put(a.text)
    }
    if (shows !== null && shows !== is) arrive(busy ? doing : said.hidden ? form : said, { y: 6, ms: 240 })
    shows = is
  }
  ready()
  // Once it's done the bar gets to the end before what's different takes its place.
  const over = (next) => (shows === 'doing' && !sent && next.ask?.status === 'done' ? fills.full() : null)
  return { el, draw, field, over }
}

// One of its clips, before it's been sent to anyone: watch it, ask for a change, send it, or put a fixed one in its place.
export async function clipPage(app, id, clipId) {
  await read({ within: 20000 })
  const s = data.sermons.find((x) => x.id === id)
  const c = s?.clips.find((x) => x.id === clipId)
  if (!s) return sermonPage(app, id)
  if (c?.review) {
    history.replaceState(null, '', `/r/${c.review}/i/${clipId}`)
    return teamItem(app, c.review, clipId)
  }
  if (!s.requestId) return sermonPage(app, id)
  const { people } = await api.get('/api/people', { within: 60000 })
  const pastors = people.filter((p) => p.role === 'pastor')
  const send = h('button', { type: 'button', class: 'btn btn-primary', onclick: async () => {
    if (!pastors.length) return toast('Add your pastors in Settings first.')
    send.disabled = true
    try {
      const { results } = await api.post(`/api/clips/${id}/send`, { items: [clipId], to: pastors.map((p) => p.id), auto: app.can.text || app.can.email })
      go(`/clips/${id}`, { replace: true })
      await tellDialog(app, results, `${called(c.name)} sent`)
    } catch (error) {
      send.disabled = false
      problem(error)
    }
  } }, icon('send', 20), 'Send it')
  const box = askBox(clipId)
  const about = { to: `/clips/${id}`, title: nameOf(s), send, ask: box.el }
  const now = () => data.sermons.find((x) => x.id === id)?.clips.find((x) => x.id === clipId)
  let shown = c?.version
  let one = await teamItem(app, s.requestId, clipId, about)
  let gone = false
  if (c) box.draw(c)
  send.disabled = Boolean(c && changing(c))
  const away = watch(async () => {
    const clip = now()
    if (!clip || clip.review) return
    send.disabled = changing(clip)
    const over = box.over(clip)
    if (clip.version === shown) {
      await over
      return gone || box.draw(now() || clip)
    }
    // A new version, or the one before it back again: it takes the old one's place where it stands.
    const was = shown
    shown = clip.version
    let next
    try {
      // The box goes into the new page as soon as that's made, so its bar gets to the end first.
      await Promise.all([api.get(`/api/requests/${s.requestId}`), over])
      if (gone) return
      next = await teamItem(app, s.requestId, clipId, about)
    } catch {
      // Tried again the next time the page is.
      shown = was
      return
    }
    if (gone) return next.stop()
    const typing = document.activeElement === box.field
    one.stop()
    one.el.replaceWith(next.el)
    one = next
    box.draw(clip)
    if (typing) box.field.focus({ preventScroll: true })
    arrive(next.el.querySelector('.frame'), { ms: 320 })
  })
  return {
    el: one.el,
    stop: () => {
      gone = true
      away()
      one.stop()
    }
  }
}
