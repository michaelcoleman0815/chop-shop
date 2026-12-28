// Clips from a sermon, for the media team: paste a link or choose the video, and its clips, the full sermon or both come
// back underneath.
// Cutalong makes them (server/clips.js), on a computer this page opens it on and connects by itself. Each sermon's
// clips are a review that hasn't been sent to anyone yet.

import { h, icon, api, link, menu, toast, problem, confirmBox, plural, fill, fileUrl, clock, ApiError, arrive, shift } from './ui.js'
import { whole as picture } from './media.js'
import { askForKey } from './settings.js'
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
let page = null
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
        .then((r) => r && page?.look()).catch(() => {})
      const parts = await inParts(file, started, `/api/clips/${started.id}/part`, (part) => {
        job.part = part
        page?.tick(started.id)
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
      page?.look()
    }
  }
  run()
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
    if (computers.some((c) => c.on && canMake(s, c))) return 'Up next'
    return computers.length && !computers.some((c) => canMake(s, c)) ? 'Update Cutalong to start' : 'Waiting for Cutalong'
  }
  if (s.status === 'working') return s.quiet ? 'Waiting for Cutalong' : (STAGE[s.stage] || STAGE.getting)(s)
  if (s.status === 'done') return `${made(s.clips)}${s.sent ? ' · Sent' : ''}`
  if (s.status === 'failed') return s.why
  return 'Stopped'
}

// ---------- One clip ----------

// Upright, as it's posted; the full sermon is as wide as it was filmed. On a computer, resting the pointer on one plays it without sound.
function clipTile(rid, c) {
  const pic = h('span', { class: 'clip-pic' }, picture(fileUrl(c.version, 'thumb')), c.duration ? h('span', { class: 'clip-time' }, clock(c.duration)) : null)
  const el = link(`/r/${rid}/i/${c.id}`, { class: 'clip' }, pic, h('span', { class: 'clip-name' }, c.name.replace(/\.[^.]+$/, '')))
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

// Drawn once, then kept up to date in place, so a picture never blinks and a bar moves along rather than starting again.
function sermonRow(id, { look }) {
  const pic = h('div', { class: 'sermon-pic', 'aria-hidden': 'true' }, icon('video', 24))
  const title = h('h2', { class: 'sermon-title' })
  const line = h('p', { class: 'sermon-line' })
  const part = h('i')
  const bar = h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', hidden: true }, part)
  const act = h('div', { class: 'sermon-act' })
  const full = h('div', { class: 'full', hidden: true })
  const clips = h('ul', { class: 'clips', hidden: true })
  const tiles = new Map()
  let now = null
  const more = menu('More for this sermon', () => [
    now.canRetry && ['failed', 'stopped'].includes(now.status) ? { label: 'Try again', icon: 'refresh', run: retry } : null,
    now.status === 'working' ? { label: 'Stop', icon: 'stop', run: () => ask(() => api.post(`/api/clips/${id}/stop`)) } : null,
    now.status === 'uploading' ? { label: 'Stop', icon: 'stop', run: drop } : null,
    !['working', 'uploading'].includes(now.status) ? { label: 'Take it off this page', icon: 'trash', run: drop } : null
  ].filter(Boolean))
  const el = h('li', { class: 'sermon', dataset: { key: id } }, h('div', { class: 'sermon-head' }, pic, h('div', { class: 'sermon-words' }, title, line), act, more), bar, h('div', { class: 'made' }, full, clips))

  async function ask(run, words) {
    try {
      await run()
      if (words) toast(words)
    } catch (error) {
      problem(error)
    }
    look()
  }
  function drop() {
    const mine = sending.get(id)
    if (mine) return mine.stop.abort()
    return ask(() => api.del(`/api/clips/${id}`), now.status === 'done' ? 'It’s still in Reviews.' : null)
  }
  async function retry() {
    if (now.clips.length && !now.sent && !(await confirmBox('Start again?', `What it had made (${made(now.clips).toLowerCase()}) will be made again.`, 'Start again'))) return
    await ask(() => api.post(`/api/clips/${id}/retry`))
  }

  // The one thing to do next, if there is one.
  const next = { open: () => h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: openCutalong }, 'Open Cutalong'),
    retry: () => h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: retry }, 'Try again'),
    review: () => link(`/r/${now.requestId}`, { class: 'btn btn-quiet btn-small' }, 'Review') }

  function update(s, computers) {
    const was = now
    now = s
    el.dataset.status = s.status
    if (was?.title !== s.title) fill(title, s.title)
    if (s.hasThumb && !was?.hasThumb) fill(pic, picture(`/api/clips/${id}/thumb`))
    const words = says(s, computers)
    if (line.textContent !== words) {
      // Only its number going up isn't news.
      const same = line.textContent.replace(/\d+/g, '') === words.replace(/\d+/g, '')
      fill(line, words)
      if (was && !same) arrive(line)
    }

    const going = (s.status === 'uploading' && (sending.has(id) || !s.quiet)) || (s.status === 'working' && !s.quiet)
    const share = Math.round((sending.get(id)?.part ?? s.percent) * 100)
    bar.hidden = !going
    bar.setAttribute('aria-valuenow', String(share))
    bar.setAttribute('aria-label', s.title)
    part.style.width = `${share}%`

    const waits = (s.status === 'waiting' || (s.status === 'working' && s.quiet)) && !computers.some((c) => c.on)
    const todo = waits && desk.matches ? 'open' : s.status === 'failed' && s.canRetry ? 'retry' : s.status === 'done' && !s.sent ? 'review' : ''
    if (act.dataset.shows !== todo) {
      act.dataset.shows = todo
      fill(act, todo ? next[todo]() : null)
      if (was) arrive(act.firstChild, { scale: 0.96 })
    }

    // The full sermon, wide, ahead of its clips. Both have room kept for what's still to come.
    const whole = s.clips.find((c) => c.whole)
    const busy = s.status === 'working' && !s.quiet && ['making', 'sending', 'whole'].includes(s.stage)
    const shows = whole ? whole.version : busy && s.make !== 'clips' ? 'coming' : ''
    if ((full.dataset.shows || '') !== shows) {
      full.dataset.shows = shows
      fill(full, whole ? clipTile(s.requestId, whole) : shows ? h('span', { class: 'clip-pic clip-coming', 'aria-hidden': 'true' }) : null)
      if (was) arrive(full.firstChild, { ms: 260 })
    }
    full.hidden = !shows

    const short = s.clips.filter((c) => !c.whole)
    const coming = s.status === 'working' && ['making', 'sending'].includes(s.stage) ? Math.max(0, (s.of || 0) - short.length) : 0
    const seen = new Set(short.map((c) => c.version))
    for (const [version, tile] of tiles) {
      if (seen.has(version)) continue
      tile.remove()
      tiles.delete(version)
    }
    short.forEach((c, k) => {
      const fresh = !tiles.has(c.version)
      if (fresh) tiles.set(c.version, h('li', null, clipTile(s.requestId, c)))
      const tile = tiles.get(c.version)
      if (clips.children[k] !== tile) clips.insertBefore(tile, clips.children[k] || null)
      if (fresh && was) arrive(tile, { ms: 260 })
    })
    while (clips.children.length > short.length + coming) clips.lastChild.remove()
    while (clips.children.length < short.length + coming) clips.append(h('li', { class: 'clip-coming', 'aria-hidden': 'true' }, h('span', { class: 'clip-pic' })))
    clips.hidden = !clips.children.length
    pic.hidden = !clips.hidden || !full.hidden
  }
  return { el, update, tick: (computers) => now && update(now, computers) }
}

// ---------- The page ----------

export async function clipsPage(app) {
  let data = await api.get('/api/clips')
  const rows = new Map()
  let timer = 0
  let left = false
  let asking = false

  // One field and one button. A file starts as soon as it's chosen or dropped.
  const url = h('input', {
    class: 'sermon-input', id: 'sermon-link', type: 'text', inputmode: 'url', enterkeyhint: 'go', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    placeholder: 'Paste a sermon link', 'aria-label': 'A link to the sermon, on YouTube or in Google Drive', oninput: () => ready()
  })
  const pick = h('input', { type: 'file', accept: 'video/*,.mov,.mp4,.m4v,.mkv', class: 'visually-hidden', tabindex: '-1', 'aria-hidden': 'true', onchange: () => {
    take([...pick.files])
    pick.value = ''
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
  const bar = h('form', { class: 'sermon-add', novalidate: true, onsubmit: (event) => {
    event.preventDefault()
    const pasted = url.value
    if (!make.disabled) add(() => api.post('/api/clips', { link: pasted, make: making }))
  } }, url, h('button', { type: 'button', class: 'btn btn-plain btn-icon', 'aria-label': 'Choose a video instead', title: 'Choose a video', onclick: () => pick.click() }, icon('upload', 22)), make, pick)
  const form = h('div', { class: 'sermon-new', dataset: { key: 'new' } }, bar, choose)
  const ready = () => { make.disabled = !url.value.trim() }

  // The field is clear for the next one as soon as it's pressed, and has the link back if it didn't take.
  async function add(run) {
    const pasted = url.value
    url.value = ''
    ready()
    try {
      await run()
      await look()
      if (!data.computers.some((c) => c.on) && desk.matches) openCutalong()
    } catch (error) {
      if (!url.value) url.value = pasted
      ready()
      problem(error)
    }
  }
  function take(files) {
    const video = usable(files).find((f) => kindOf(f) === 'video')
    if (!video) return toast('That isn’t a video.', { bad: true })
    return add(() => sendUp(video, making))
  }

  const list = h('ul', { class: 'sermons' })
  // Until there's a key (it's kept in Settings), adding it is the one thing to do here.
  const key = h('button', {
    class: 'btn btn-primary', type: 'button', hidden: true, onclick: async () => {
      if (!(await askForKey())) return
      app.claude = true
      data = { ...data, claude: true }
      render()
      bar.querySelector('input').focus()
    }
  }, 'Add your Claude key')

  const render = () => shift(el, redraw)
  function redraw() {
    const { sermons, computers, claude } = data
    const seen = new Set()
    sermons.forEach((s, k) => {
      seen.add(s.id)
      if (!rows.has(s.id)) rows.set(s.id, sermonRow(s.id, { look }))
      const row = rows.get(s.id)
      row.update(s, computers)
      if (list.children[k] !== row.el) list.insertBefore(row.el, list.children[k] || null)
    })
    for (const [id, row] of rows) {
      if (seen.has(id)) continue
      row.el.remove()
      rows.delete(id)
    }
    list.hidden = !sermons.length
    el.dataset.empty = sermons.length ? '' : '1'
    key.hidden = claude
    form.hidden = !claude
  }

  // Asked again every few seconds while something's being made, and now and then otherwise.
  async function look() {
    clearTimeout(timer)
    if (left || asking) return
    asking = true
    try {
      if (!document.hidden) {
        data = await api.get('/api/clips')
        if (!left) render()
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return
    } finally {
      asking = false
    }
    next()
  }
  function next() {
    clearTimeout(timer)
    if (!left) timer = setTimeout(look, data.sermons.some((s) => ['waiting', 'working', 'uploading'].includes(s.status)) ? 4000 : 20000)
  }
  const back = () => !document.hidden && look()

  // A video dropped anywhere on the page.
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
      take([...event.dataTransfer.files])
    }
  }
  for (const [type, run] of Object.entries(dragging)) window.addEventListener(type, run)
  document.addEventListener('visibilitychange', back)

  const el = h('main', { class: 'page wide stack-lg clips-page', id: 'main' }, h('div', { class: 'page-head' }, h('h1', { dataset: { key: 'title' } }, 'Clips'), form, key), list, overlay)
  chosen()
  ready()
  render()
  next()
  const mine = { look, tick: (id) => rows.get(id)?.tick(data.computers) }
  page = mine

  return {
    el,
    stop: () => {
      left = true
      clearTimeout(timer)
      if (page === mine) page = null
      for (const [type, run] of Object.entries(dragging)) window.removeEventListener(type, run)
      document.removeEventListener('visibilitychange', back)
    }
  }
}
