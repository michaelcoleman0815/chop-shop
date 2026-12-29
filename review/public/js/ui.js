// The small toolkit every screen uses: making elements, icons, talking to the server, dialogs and toasts,
// and the words for times and sizes.

export function h(tag, props, ...kids) {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue
    if (key === 'class') el.className = value
    else if (key === 'style') for (const [k, v] of Object.entries(value)) el.style.setProperty(k, v)
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value)
    else if (key === 'dataset') Object.assign(el.dataset, value)
    else if (key === 'value') el.value = value
    else if (key in el && typeof value !== 'string') el[key] = value
    else el.setAttribute(key, value === true ? '' : value)
  }
  append(el, kids)
  return el
}

// Puts these children in place of what's there, skipping the empty ones (the DOM's own replaceChildren
// would print null as the word "null").
export function fill(el, ...kids) {
  el.textContent = ''
  append(el, kids)
  return el
}

function append(el, kids) {
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)))
  }
}

// Lucide's shapes (ISC licence), drawn the way Lucide draws them: 24 units, 2-unit round strokes.
const PATHS = {
  check: ['M20 6 9 17l-5-5'],
  pencil: ['M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z', 'm15 5 4 4'],
  mic: ['M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v3'],
  stop: ['M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z'],
  trash: ['M3 6h18', 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6', 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2'],
  left: ['m12 19-7-7 7-7', 'M19 12H5'],
  right: ['M5 12h14', 'm12 5 7 7-7 7'],
  chevron: ['m9 18 6-6-6-6'],
  back: ['m15 18-6-6 6-6'],
  plus: ['M5 12h14', 'M12 5v14'],
  minus: ['M5 12h14'],
  up: ['m6 11 6-6 6 6', 'M12 5v14'],
  upload: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm17 8-5-5-5 5', 'M12 3v12'],
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5', 'M12 15V3'],
  message: ['M7.9 20A9 9 0 1 0 4 16.1L2 22Z'],
  mail: ['M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'm22 6-10 7L2 6'],
  copy: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
  pin: ['M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0', 'M12 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
  clock: ['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'M12 6v6l4 2'],
  file: ['M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z', 'M14 2v4a2 2 0 0 0 2 2h4'],
  play: ['m6 3 14 9-14 9V3z'],
  pause: ['M7 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M15 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z'],
  sound: ['M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z', 'M16 9a5 5 0 0 1 0 6', 'M19.364 18.364a9 9 0 0 0 0-12.728'],
  mute: ['M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z', 'm22 9-6 6', 'm16 9 6 6'],
  full: ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'],
  x: ['M18 6 6 18', 'm6 6 12 12'],
  refresh: ['M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8', 'M21 3v5h-5', 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16', 'M8 16H3v5'],
  archive: ['M3 3h18v5H3z', 'M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8', 'M10 12h4'],
  send: ['M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z', 'm21.854 2.147-10.94 10.939'],
  link: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'],
  out: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'm16 17 5-5-5-5', 'M21 12H9'],
  image: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M9 7a2 2 0 1 0 0 4 2 2 0 0 0 0-4z', 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21'],
  video: ['m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5', 'M4 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z'],
  cloud: ['M12 13v8', 'M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242', 'm8 17 4 4 4-4'],
  folder: ['M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'],
  zoom: ['M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16z', 'm21 21-4.3-4.3', 'M11 8v6', 'M8 11h6'],
  bell: ['M10.268 21a2 2 0 0 0 3.464 0', 'M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326'],
  share: ['M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8', 'm16 6-4-4-4 4', 'M12 2v13'],
  more: ['M5 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0', 'M11 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0', 'M17 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0'],
  people: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  eye: ['M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
  grid: ['M3 3h7v7H3z', 'M14 3h7v7h-7z', 'M14 14h7v7h-7z', 'M3 14h7v7H3z'],
  edit: ['M12 20h9', 'M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z'],
  scissors: ['M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'M8.12 8.12 12 12', 'M20 4 8.12 15.88', 'M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'M14.8 14.8 20 20'],
  monitor: ['M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M8 21h8', 'M12 17v4'],
  sliders: ['M4 7h9', 'M17 7h3', 'M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z', 'M4 17h3', 'M11 17h9', 'M9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4z'],
  spark: ['M12 3.5 14 9.6a1 1 0 0 0 .6.6L20.5 12l-5.9 1.8a1 1 0 0 0-.6.6L12 20.5l-2-6.1a1 1 0 0 0-.6-.6L3.5 12l5.9-1.8a1 1 0 0 0 .6-.6z']
}

export function icon(name, size = 22, cls = '') {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  for (const [k, v] of Object.entries({
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false'
  })) svg.setAttribute(k, v)
  if (cls) svg.setAttribute('class', cls)
  for (const d of PATHS[name] || []) {
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

// The Cutalong mark: the take above the cut line.
export function mark(size = 26) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('width', size)
  svg.setAttribute('height', size)
  svg.setAttribute('viewBox', '0 0 48 48')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = '<rect class="mark-take" x="6" y="12" width="28" height="9" rx="4.5"/><line class="mark-cut" x1="17" y1="32" x2="42" y2="32"/>'
  return svg
}

// ---------- The server ----------

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

// ---------- What the phone remembers ----------

// Each page's data from last time, so a page opened before shows straight away and then catches up. Kept in this
// browser only, and forgotten when someone signs out or is signed out.
const MEMORY = 'remember:'
export const memory = {
  read(path) {
    try {
      const raw = localStorage.getItem(MEMORY + path)
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  },
  write(path, text) {
    try {
      localStorage.setItem(MEMORY + path, text)
    } catch {}
  },
  drop(path) {
    try {
      localStorage.removeItem(MEMORY + path)
    } catch {}
  },
  forget() {
    try {
      for (const key of Object.keys(localStorage)) if (key.startsWith(MEMORY)) localStorage.removeItem(key)
    } catch {}
  }
}

// While `recalling`, api.get answers from memory, and fails for anything not remembered. Pages read their data
// in one go, so this lasts no longer than the page takes to draw from it.
let recalling = false
let changed = 0
// Only what run() asks for straight away is answered from memory: anything asked after that, from here or
// elsewhere (like the check of who's signed in, started a moment later), goes to the server as usual.
export async function fromMemory(run) {
  let drawing
  recalling = true
  try {
    drawing = run()
  } catch {
    return null
  } finally {
    recalling = false
  }
  try {
    return await drawing
  } catch {
    return null
  }
}
// How many answers from the server have differed from what was remembered, so a page drawn from memory is only
// drawn again when something changed.
export const changes = () => changed

// What was asked for in the last few seconds, for going from one photo to the next without asking again. Anything saved
// from here clears it.
const lately = new Map()

async function request(method, path, { json, body, headers, quiet = false, within = 0 } = {}) {
  const had = within && !recalling && lately.get(path)
  if (had && Date.now() - had.at < within) return had.data
  if (method !== 'GET') lately.clear()
  if (method === 'GET' && recalling) {
    const kept = memory.read(path)
    if (!kept) throw new ApiError(0, 'not-remembered', 'Not remembered.')
    return kept
  }
  const init = { method, credentials: 'same-origin', headers: { Accept: 'application/json', ...headers } }
  if (json !== undefined) {
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(json)
  } else if (body !== undefined) {
    init.body = body
  }
  let response
  try {
    response = await fetch(path, init)
  } catch {
    throw new ApiError(0, 'offline', 'Your phone couldn’t reach the review page. Check the internet connection and try again.')
  }
  let data = null
  try {
    data = await response.json()
  } catch {
    // Not JSON: an error page from somewhere between here and the server.
  }
  if (response.status === 401 && path !== '/api/me') {
    memory.forget()
    location.reload()
    throw new ApiError(401, 'signed-out', 'Signed out.')
  }
  if (!response.ok || !data?.ok) {
    throw new ApiError(response.status, data?.error || 'broken', data?.message || 'Something went wrong. Try again in a minute.')
  }
  if (method === 'GET') {
    const text = JSON.stringify(data)
    let before = null
    try {
      before = localStorage.getItem(MEMORY + path)
    } catch {}
    if (before !== text) {
      if (!quiet) changed++
      memory.write(path, text)
    }
    lately.set(path, { at: Date.now(), data })
  }
  return data
}

export const api = {
  // `quiet`: for a list beside the page, which isn't a reason to draw the page again. `within`: an answer from the last few
  // seconds (in ms) will do.
  get: (path, options) => request('GET', path, options),
  post: (path, json = {}) => request('POST', path, { json }),
  put: (path, json = {}) => request('PUT', path, { json }),
  patch: (path, json = {}) => request('PATCH', path, { json }),
  del: (path) => request('DELETE', path),
  form: (path, form) => request('POST', path, { body: form })
}

// Someone without a sign-in gets a review's files through the link they were given (shared.js).
let filesAt = '/api/files'
export const filesFrom = (path = '/api/files') => { filesAt = path }
export const fileUrl = (versionId, which = 'original', download = false) =>
  `${filesAt}/${encodeURIComponent(versionId)}/${which}${download ? '?download=1' : ''}`

// ---------- Moving things ----------

// What script moves, on the same curves as app.css. Nothing travels far or bounces, and with Reduce Motion on things
// only fade.
const still = window.matchMedia('(prefers-reduced-motion: reduce)')
const ENTER = 'cubic-bezier(0.22, 1, 0.36, 1)'
const MOVE = 'cubic-bezier(0.2, 0, 0, 1)'

// Something that wasn't there a moment ago fades in, from a little way off if it says so.
export function arrive(el, { x = 0, y = 0, scale = 1, ms = 200, pseudoElement } = {}) {
  if (!el?.animate || document.hidden) return
  const frames = { opacity: [0, 1] }
  if (!still.matches && (x || y || scale !== 1)) frames.transform = [`translate(${x}px, ${y}px) scale(${scale})`, 'none']
  el.animate(frames, { duration: ms, easing: ENTER, pseudoElement })
}

// Makes a change to a list and lets it settle: whatever is still there slides from where it was to where it is, and
// what's new fades in. Things are told apart by data-key, so drawing the list again from nothing works too.
export function shift(root, change) {
  const keyed = () => [...root.querySelectorAll('[data-key]')]
  const before = root.isConnected && !document.hidden ? new Map(keyed().map((el) => [el.dataset.key, el.getBoundingClientRect()])) : null
  change()
  if (!before) return
  for (const el of keyed()) {
    for (const going of el.getAnimations()) if (going.id === 'shift') going.cancel()
    const was = before.get(el.dataset.key)
    const now = el.getBoundingClientRect()
    if (!now.height) continue
    if (!was?.height) arrive(el, { y: 8, ms: 240 })
    else if (!still.matches && Math.hypot(was.left - now.left, was.top - now.top) > 1) {
      el.animate({ transform: [`translate(${was.left - now.left}px, ${was.top - now.top}px)`, 'none'] }, { id: 'shift', duration: 280, easing: MOVE })
    }
  }
}

// A bar that fills. What's told about how far something has got comes in jumps, seconds apart, so the bar makes its way
// there on a spring with no bounce: it starts empty, never leaps and never goes back unless what it's showing does.
// `lead` lets it edge a little past what's been told, slower and slower, while nothing new is heard. `full` fills it to
// the end, for whatever takes its place to wait on. A bar slides along; anything else says how it's `paint`ed.
export function filling(part, { lead = 0, pull = 1.3, from = 0, paint = (share) => { part.style.transform = `translateX(${((share - 1) * 100).toFixed(2)}%)` } } = {}) {
  let at = from
  let speed = 0
  let goal = from
  let told = 0
  let ahead = 0
  let since = 0
  let last = 0
  let frame = 0
  let unseen = 0
  // Opened with something half done, it gets there at once and then keeps pace.
  let opening = true
  let ending = null
  const put = () => paint(Math.min(1, at))
  function step(time) {
    frame = 0
    // Drawn before it's on the page, and gone with the page it was on.
    unseen = part.isConnected ? 0 : unseen + 1
    const passed = last ? (time - last) / 1000 : 0
    last = time
    if (!ending && ahead) goal = Math.max(goal, Math.min(0.97, told + (ahead * Math.max(0, time - since)) / (time - since + 8000)))
    const k = ending ? 9 : opening ? 4 : pull
    const off = at - goal
    const push = speed + k * off
    const less = Math.exp(-k * passed)
    at = still.matches ? goal : goal + (off + push * passed) * less
    speed = still.matches ? 0 : (speed - k * push * passed) * less
    const there = Math.abs(goal - at) < 0.004
    if (there) opening = false
    if (there && ending) at = 1
    put()
    if (there && ending) return void setTimeout(ending.done, 120)
    const resting = there && Math.abs(speed) < 0.0005 && (!ahead || time - since > 90000)
    if (!resting && unseen < 120) frame = requestAnimationFrame(step)
    else last = 0
  }
  const move = () => { frame ||= requestAnimationFrame(step) }
  put()
  return {
    to(share, edge = lead) {
      if (ending) return
      if (share !== told || !since) since = performance.now()
      goal = share < told ? share : Math.max(goal, share)
      told = share
      ahead = edge
      unseen = 0
      move()
    },
    // Empty again, for the next thing.
    clear() {
      at = speed = goal = told = ahead = since = 0
      opening = true
      ending = null
      put()
    },
    full() {
      if (document.hidden || !part.isConnected) return Promise.resolve()
      if (!ending) {
        ending = {}
        ending.over = new Promise((done) => { ending.done = done })
        goal = 1
        move()
      }
      return ending.over
    }
  }
}

// A row going from a list drawn as one card: it closes up, and the card with it.
export async function fold(el) {
  if (!el?.animate || document.hidden) return
  el.style.setProperty('overflow', 'hidden')
  const frames = still.matches ? { opacity: [1, 0] } : { height: [`${el.offsetHeight}px`, '0px'], opacity: [1, 0] }
  await el.animate(frames, { duration: 220, easing: MOVE, fill: 'forwards' }).finished.catch(() => {})
}

// A picture that took a moment to come fades in; one the browser already had is just there.
export function softly(img, behind = null) {
  const asked = performance.now()
  img.addEventListener('load', () => {
    if (performance.now() - asked < 80) return
    arrive(img, { ms: 240 })
    if (behind) arrive(behind, { ms: 240, pseudoElement: '::before' })
  }, { once: true })
  return img
}

// Closes a dialog. It's shut at once, so the page under it is in use again straight away; what's still on screen for a
// moment is only its picture going back the way it came (app.css, data-leaving).
export function shut(el) {
  if (el.open) el.close()
  if (!el.isConnected || !el.showPopover || document.hidden || 'leaving' in el.dataset) return el.remove()
  el.dataset.leaving = ''
  el.inert = true
  el.popover = 'manual'
  el.showPopover()
  // Unless it's been opened again meanwhile.
  const gone = () => 'leaving' in el.dataset && el.remove()
  el.addEventListener('animationend', (event) => event.target === el && gone(), { once: true })
  setTimeout(gone, 500)
}

// ---------- A menu from a button ----------

// The less frequent actions, behind one button: `items()` is read each time it opens, so it's always current.
// Each item is { label, icon, run, danger } , '-' for a rule, or { note } for a line of text. It closes on a
// choice, Escape, or a tap elsewhere, and the arrow keys move through it. `face` puts someone's initial on the
// button instead of the dots.
export function menu(label, items, { face = '', name = '' } = {}) {
  const list = h('div', { class: 'menu-list', role: 'menu', hidden: true })
  const button = h('button', {
    type: 'button', class: `btn ${face ? 'btn-face' : 'btn-plain'} btn-icon`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': label, title: label
  }, face ? [h('span', { class: 'face-mark' }, face), name ? h('span', { class: 'face-name' }, name) : null] : icon('more', 22))
  const wrap = h('div', { class: 'menu' }, button, list)
  const entries = () => [...list.querySelectorAll('[role="menuitem"]')]
  const close = (refocus = false) => {
    list.hidden = true
    button.setAttribute('aria-expanded', 'false')
    document.removeEventListener('pointerdown', outside, true)
    document.removeEventListener('keydown', keys, true)
    if (refocus) button.focus()
  }
  const outside = (event) => {
    if (!wrap.contains(event.target)) close()
  }
  const keys = (event) => {
    // The page changed while it was open: let go, and leave the key to the new page.
    if (!wrap.isConnected) return close()
    const all = entries()
    const at = all.indexOf(document.activeElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      close(true)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      all[(at + (event.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus()
    } else if (event.key === 'Tab') {
      close()
    }
  }
  const build = (item) => {
    if (!item) return null
    if (item === '-') return h('hr', { class: 'menu-rule', role: 'separator' })
    if (item.note) return h('p', { class: 'menu-note' }, item.note)
    return h('button', {
      type: 'button', role: 'menuitem', class: item.danger ? 'danger' : null,
      onclick: () => {
        close()
        item.run()
      }
    }, item.icon ? icon(item.icon, 18) : null, item.label)
  }
  button.addEventListener('click', (event) => {
    // Opened from the keyboard, it's just there.
    list.toggleAttribute('data-still', !event.detail)
    if (!list.hidden) return close()
    fill(list, ...items().map(build))
    list.classList.remove('menu-start', 'menu-up')
    list.hidden = false
    // It opens under the button towards the middle of the page: leftwards from a button on the right, rightwards
    // from one on the left, so it never runs off the screen.
    const box = button.getBoundingClientRect()
    if (box.left + box.width / 2 < document.documentElement.clientWidth / 2) list.classList.add('menu-start')
    // And upwards from one near the foot of the screen, as the sidebar's is.
    if (box.bottom + list.offsetHeight + 12 > window.innerHeight && box.top > list.offsetHeight + 12) list.classList.add('menu-up')
    button.setAttribute('aria-expanded', 'true')
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', keys, true)
    entries()[0]?.focus()
  })
  return wrap
}

// ---------- Moving between pages ----------

// Something over the page (a photo full screen) that the phone's Back button closes, rather than leaving the
// page. `backCloses(fn)` adds a step to the history for it and returns `release(how)`: call it when the
// overlay closes some other way. With 'button' the step is taken back off; with 'leave' (going to another
// page) it's left alone, since the page has already moved on.
let closer = null
let swallow = false
export function backCloses(fn) {
  history.pushState(history.state, '', location.href)
  closer = fn
  return (how = 'button') => {
    if (closer !== fn) return
    closer = null
    if (how === 'button') {
      swallow = true
      history.back()
    }
  }
}
// For the page's popstate: true when Back was for an overlay, so the page stays as it is.
export function backForOverlay() {
  if (swallow) {
    swallow = false
    return true
  }
  if (!closer) return false
  const fn = closer
  closer = null
  fn()
  return true
}

let navigate = (path) => location.assign(path)
export function setNavigator(fn) {
  navigate = fn
}
export const go = (path, options) => navigate(path, options)

export function link(href, props, ...kids) {
  return h('a', { href, 'data-go': '', ...props }, ...kids)
}

// ---------- Telling people things ----------

let toastRoot = null
export function toast(message, { bad = false, ms = 3200 } = {}) {
  if (!toastRoot) {
    toastRoot = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite', popover: 'manual' })
    document.body.append(toastRoot)
  }
  // Over an open dialog or a full-screen photo too: opened again, it goes on top of whatever opened since.
  if (toastRoot.showPopover) {
    const open = toastRoot.matches(':popover-open')
    const under = open && document.querySelector('dialog:is([open], [data-leaving])')
    if (under) toastRoot.hidePopover()
    if (under || !open) toastRoot.showPopover()
  }
  const el = h('div', { class: `toast${bad ? ' bad' : ''}` }, bad ? null : icon('check', 20), message)
  // Something that worked clears what went wrong before it.
  if (!bad) toastRoot.querySelectorAll('.bad').forEach((old) => old.remove())
  toastRoot.append(el)
  setTimeout(() => {
    el.dataset.leaving = ''
    setTimeout(() => el.remove(), 180)
  }, bad ? ms + 2000 : ms)
}

export function problem(error) {
  toast(error?.message || 'Something went wrong. Try again in a minute.', { bad: true })
}

// A dialog, closed with its buttons, Escape, or a tap outside it. Resolves with what closed it.
export function dialog(title, content, { actions = [], wide = false } = {}) {
  return new Promise((resolve) => {
    const heading = h('h2', { id: `d-${Math.random().toString(36).slice(2)}` }, title)
    const el = h('dialog', { 'aria-labelledby': heading.id, class: wide ? 'wide' : '' })
    const close = (value) => {
      shut(el)
      resolve(value)
    }
    const buttons = actions.map((a) => h('button', {
      type: a.submit ? 'submit' : 'button',
      class: `btn ${a.primary ? 'btn-primary' : a.danger ? 'btn-danger' : 'btn-quiet'}`,
      onclick: async (event) => {
        if (a.run) {
          event.preventDefault()
          const button = event.currentTarget
          button.disabled = true
          try {
            const result = await a.run()
            if (result !== false) close(a.value ?? true)
          } catch (error) {
            problem(error)
          } finally {
            button.disabled = false
          }
        } else {
          close(a.value ?? null)
        }
      }
    }, a.label))
    el.append(h('div', { class: 'dialog-body' }, heading, content, buttons.length ? h('div', { class: 'dialog-actions' }, buttons) : null))
    el.addEventListener('cancel', (event) => {
      event.preventDefault()
      close(null)
    })
    el.addEventListener('click', (event) => {
      if (event.target === el) close(null)
    })
    document.body.append(el)
    el.showModal()
  })
}

export async function confirmBox(title, message, ok = 'Yes', { danger = false } = {}) {
  return (await dialog(title, h('p', { class: 'lead' }, message), {
    actions: [{ label: 'Cancel', value: false }, { label: ok, value: true, primary: !danger, danger }]
  })) === true
}

export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = h('textarea', { class: 'visually-hidden' })
    area.value = text
    document.body.append(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  }
}

// ---------- Words ----------

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export function ago(iso) {
  if (!iso) return ''
  const then = new Date(iso)
  const seconds = (Date.now() - then.getTime()) / 1000
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  const today = new Date()
  const days = Math.round((new Date(today.toDateString()) - new Date(then.toDateString())) / 86400000)
  const time = then.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (days === 0) return `today at ${time}`
  if (days === 1) return `yesterday at ${time}`
  if (days < 7) return `${DAYS[then.getDay()]} at ${time}`
  return `${MONTHS[then.getMonth()].slice(0, 3)} ${then.getDate()}${then.getFullYear() !== today.getFullYear() ? `, ${then.getFullYear()}` : ''}`
}

// "December 27", with its year once that isn't this one.
export function day(iso) {
  const then = new Date(iso)
  return `${MONTHS[then.getMonth()]} ${then.getDate()}${then.getFullYear() !== new Date().getFullYear() ? `, ${then.getFullYear()}` : ''}`
}

export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0))
  const hh = Math.floor(s / 3600)
  const mm = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`
}

export function size(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
}

export function firstName(name) {
  const words = String(name || '').trim().split(/\s+/)
  if (words.length > 1 && /^(pastor|pr\.?|rev\.?|reverend|father|fr\.?|elder|deacon|bishop|minister)$/i.test(words[0])) return `${words[0]} ${words[1]}`
  return words[0] || ''
}

export function initial(name) {
  const words = String(name || '?').trim().split(/\s+/)
  const pick = words.length > 1 && /^(pastor|pr\.?|rev\.?|reverend|father|fr\.?|elder|deacon|bishop|minister)$/i.test(words[0]) ? words[1] : words[0]
  return (pick || '?')[0].toUpperCase()
}

// Someone, as their initial in a ring that fills as they answer, and is green all over once they're done.
export const face = (name, part = 0, done = false) => h('span', { class: 'face', 'aria-hidden': 'true', dataset: { done: done ? '1' : '' }, style: { '--part': `${Math.round(part * 100)}%` } }, h('i', null, initial(name)))

// "Dave", "Dave and Ruth", "Dave, Ruth and Hal", or "4 people".
export function listWords(names) {
  const short = names.map((n) => firstName(n))
  if (short.length > 3) return `${short.length} people`
  return short.length > 1 ? `${short.slice(0, -1).join(', ')} and ${short.at(-1)}` : short[0] || ''
}

// A file's name without its ending: what a clip is called.
export const called = (name) => String(name || '').replace(/\.[a-z0-9]{2,4}$/i, '')

// How long a title is, for a heading as big as it can be.
export const long = (title) => (title.length > 44 ? 'long' : title.length > 20 ? 'some' : '')

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function kindWord(kind) {
  return kind === 'photo' ? 'photo' : kind === 'video' ? 'video' : 'file'
}
