// Clips from a sermon, for the media team: paste a link or choose the video, and its clips come back underneath.
// Cutalong makes them (server/clips.js), on a computer this page opens it on and connects by itself. Each sermon's
// clips are a review that hasn't been sent to anyone yet.

import { h, icon, api, link, menu, toast, problem, confirmBox, plural, fill, fileUrl, clock, ApiError } from './ui.js'
import { whole } from './media.js'
import { askForKey } from './settings.js'
import { prepare, inParts, patiently, keepAwake, kindOf, typeOf, usable } from './upload.js'

// Files going up from this browser. They carry on while the person looks at other pages.
const sending = new Map()
let page = null
const warn = (event) => event.preventDefault()
// A computer rather than a phone or tablet: the one place Cutalong can be opened from here.
const desk = window.matchMedia('(hover: hover) and (pointer: fine)')

async function sendUp(file) {
  const started = await api.post('/api/clips', { file: { name: file.name, type: typeOf(file), size: file.size } })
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
  sending: (s) => (s.n && s.of ? `Making clip ${s.n} of ${s.of}` : 'Making the clips')
}

function says(s, computers) {
  if (s.status === 'uploading') return s.quiet && !sending.has(s.id) ? 'The upload stopped' : 'Uploading'
  if (s.status === 'waiting') return computers.some((c) => c.on) ? 'Up next' : 'Waiting for Cutalong'
  if (s.status === 'working') return s.quiet ? 'Waiting for Cutalong' : (STAGE[s.stage] || STAGE.getting)(s)
  if (s.status === 'done') return `${plural(s.clips.length, 'clip')}${s.sent ? ' · Sent' : ''}`
  if (s.status === 'failed') return s.why
  return 'Stopped'
}

// ---------- One clip ----------

// Upright, as it's posted. On a computer, resting the pointer on one plays it without sound.
function clipTile(rid, c) {
  const pic = h('span', { class: 'clip-pic' }, whole(fileUrl(c.version, 'thumb')), c.duration ? h('span', { class: 'clip-time' }, clock(c.duration)) : null)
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
  return h('li', null, el)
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
  const clips = h('ul', { class: 'clips', hidden: true })
  const tiles = new Map()
  let now = null
  const more = menu('More for this sermon', () => [
    now.canRetry && ['failed', 'stopped'].includes(now.status) ? { label: 'Try again', icon: 'refresh', run: retry } : null,
    now.status === 'working' ? { label: 'Stop', icon: 'stop', run: () => ask(() => api.post(`/api/clips/${id}/stop`)) } : null,
    now.status === 'uploading' ? { label: 'Stop', icon: 'stop', run: drop } : null,
    !['working', 'uploading'].includes(now.status) ? { label: 'Take it off this page', icon: 'trash', run: drop } : null
  ].filter(Boolean))
  const el = h('li', { class: 'sermon' }, h('div', { class: 'sermon-head' }, pic, h('div', { class: 'sermon-words' }, title, line), act, more), bar, clips)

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
    return ask(() => api.del(`/api/clips/${id}`), now.status === 'done' ? 'Its clips are still in Reviews.' : null)
  }
  async function retry() {
    if (now.clips.length && !now.sent && !(await confirmBox('Start again?', `The ${plural(now.clips.length, 'clip')} it had made will be made again.`, 'Start again'))) return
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
    if (s.hasThumb && !was?.hasThumb) fill(pic, whole(`/api/clips/${id}/thumb`))
    const words = says(s, computers)
    if (line.textContent !== words) fill(line, words)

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
    }

    // The clips as they arrive, with room kept for the ones still to come.
    const coming = s.status === 'working' && ['making', 'sending'].includes(s.stage) ? Math.max(0, (s.of || 0) - s.clips.length) : 0
    const seen = new Set(s.clips.map((c) => c.version))
    for (const [version, tile] of tiles) {
      if (seen.has(version)) continue
      tile.remove()
      tiles.delete(version)
    }
    s.clips.forEach((c, k) => {
      if (!tiles.has(c.version)) tiles.set(c.version, clipTile(s.requestId, c))
      const tile = tiles.get(c.version)
      if (clips.children[k] !== tile) clips.insertBefore(tile, clips.children[k] || null)
    })
    while (clips.children.length > s.clips.length + coming) clips.lastChild.remove()
    while (clips.children.length < s.clips.length + coming) clips.append(h('li', { class: 'clip-coming', 'aria-hidden': 'true' }, h('span', { class: 'clip-pic' })))
    clips.hidden = !clips.children.length
    pic.hidden = !clips.hidden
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
  const make = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Make clips')
  const bar = h('form', { class: 'sermon-add', novalidate: true, onsubmit: (event) => {
    event.preventDefault()
    if (!make.disabled) add(() => api.post('/api/clips', { link: url.value }))
  } }, url, h('button', { type: 'button', class: 'btn btn-plain btn-icon', 'aria-label': 'Choose a video instead', title: 'Choose a video', onclick: () => pick.click() }, icon('upload', 22)), make, pick)
  const ready = () => { make.disabled = !url.value.trim() }

  async function add(run) {
    make.disabled = true
    try {
      await run()
      url.value = ''
      await look()
      if (!data.computers.some((c) => c.on) && desk.matches) openCutalong()
    } catch (error) {
      problem(error)
    }
    ready()
  }
  function take(files) {
    const video = usable(files).find((f) => kindOf(f) === 'video')
    if (!video) return toast('That isn’t a video.', { bad: true })
    return add(() => sendUp(video))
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

  function render() {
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
    bar.hidden = !claude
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

  const el = h('main', { class: 'page wide stack-lg clips-page', id: 'main' }, h('div', { class: 'page-head' }, h('h1', null, 'Clips'), bar, key), list, overlay)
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
