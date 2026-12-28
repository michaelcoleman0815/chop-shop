// The review page: asks who is here, draws the bar along the top, and shows the page for the address.
//
//   /                     a pastor's list, or the media team's reviews (?archived=1 for the ones put away)
//   /r/:id                a pastor answers it one item at a time; the media team sees it whole
//   /r/:id/:item          a pastor on one item
//   /r/:id/i/:item        the media team on one item
//   /review/:id           a media team member answering a review they were asked to
//   /clips                sermons for Cutalong to make clips from, for the media team
//   /folders              links to the team's own folders, for everyone
//   /settings             the media team's people, and its Claude key

import { h, icon, api, mark, link, menu, initial, setNavigator, problem, confirmBox, ApiError, fill, memory, fromMemory, changes, backForOverlay } from './ui.js'
import { pastorHome, pastorReview } from './pastor.js'
import { teamHome, teamRequest, teamItem } from './team.js'
import { foldersPage } from './folders.js'
import { clipsPage } from './clips.js'
import { settingsPage } from './settings.js'
import { keepFiling } from './filing.js'
import { signedOut, setup } from './welcome.js'
import { startWorker, keepPush, turnOff, needsGate, notifyGate } from './notify.js'

// The way round the page: a bar down the left of a computer, or along the top when there's only one place to be.
const top = h('header', { class: 'top' })
const body = h('div', { id: 'view' })
const foot = h('footer', { class: 'foot' })
// The same places again along the bottom of a phone, in reach of a thumb, on the pages that aren't a review.
const tabbar = h('nav', { class: 'tabbar', 'aria-label': 'Main' })
let app = null
let current = null
let drawing = 0

// What the bars were last drawn with. Drawn once and then kept, so the place you press changes under your finger rather
// than the whole bar being swapped for another.
let drawn = ''

function bar() {
  const here = location.pathname
  const team = app.me?.role === 'team'
  const gated = !app.me || needsGate(app)
  const places = gated ? [] : [
    ['/', 'Reviews', 'image', here === '/' || here.startsWith('/r/') || here.startsWith('/review/')],
    team ? ['/clips', 'Clips', 'scissors', here === '/clips'] : null,
    // A pastor sees Folders once there's one to open.
    team || app.folders ? ['/folders', 'Folders', 'folder', here === '/folders'] : null,
    team ? ['/settings', 'Settings', 'sliders', here === '/settings'] : null
  ].filter(Boolean)
  const several = places.length > 1
  const now = JSON.stringify([app.team, app.me?.name, places.map(([to]) => to)])
  if (now !== drawn) {
    drawn = now
    fill(tabbar, places.map(([to, name, shape]) => link(to, null, icon(shape, 24), h('span', null, name))))
    fill(top, h('div', { class: 'top-row' },
      link('/', { class: 'brand', 'aria-label': `${app.team} review, home` }, mark(28), h('span', { class: 'brand-name' }, app.team), h('span', { class: 'brand-sub' }, 'review')),
      several ? h('nav', { class: 'nav', 'aria-label': 'Main' },
        places.map(([to, name, shape]) => link(to, { class: to === '/settings' ? 'nav-last' : null }, icon(shape, 21), h('span', null, name)))) : null,
      app.me ? menu('You', () => [
        { note: app.me.name },
        { label: 'Sign out', icon: 'out', run: signOut }
      ], { face: initial(app.me.name), name: app.me.name }) : null
    ))
  }
  for (const a of [...tabbar.children, ...top.querySelectorAll('.nav a')]) {
    if (places.some(([to, , , on]) => on && to === a.getAttribute('href'))) a.setAttribute('aria-current', 'page')
    else a.removeAttribute('aria-current')
  }
  // Which bars the page has, put on with the page itself: until it's ready, the one before keeps its own.
  return () => {
    // A review takes the whole screen: its own bar has the way back.
    document.body.dataset.on = gated ? 'gate' : /^\/(r|review)\//.test(here) ? (team && here.startsWith('/r/') ? 'team-review' : 'review') : 'list'
    document.body.classList.toggle('has-tabbar', several && document.body.dataset.on === 'list')
    document.body.classList.toggle('has-side', several && document.body.dataset.on !== 'review')
  }
}

async function signOut() {
  const ok = await confirmBox('Sign out?', `To open the page on this ${/Mobi|iPhone|Android/.test(navigator.userAgent) ? 'phone' : 'computer'} again, you’ll sign in with your email.`, 'Sign out')
  if (!ok) return
  memory.forget()
  try {
    await turnOff()
    await api.post('/api/signout')
  } catch {
    // Signed out either way once the page reloads.
  }
  location.assign('/')
}

async function view() {
  const path = location.pathname.replace(/\/+$/, '') || '/'
  const query = new URLSearchParams(location.search)
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent)
  // A sign-in link's address still showing (the Home Screen steps put one there) is just the start.
  if (parts[0] === 'in') {
    history.replaceState(null, '', '/')
    return view()
  }
  if (!app.me) {
    if (app.setup) return setup(app, (to) => boot(to))
    return signedOut(app)
  }
  // Pastors turn notifications on first, then carry on to where they were going.
  if (needsGate(app)) return notifyGate(app, () => boot(location.pathname + location.search))
  const team = app.me.role === 'team'
  if (path === '/') return team ? teamHome(app, { archived: query.get('archived') === '1' }) : pastorHome(app)
  // People lived on a page of its own once: a link to it still opens where they are now.
  if (parts[0] === 'people' && team) {
    history.replaceState(null, '', '/settings')
    bar()
    return settingsPage(app)
  }
  if (parts[0] === 'clips' && team) return clipsPage(app)
  if (parts[0] === 'folders') return foldersPage(app)
  if (parts[0] === 'settings' && team) return settingsPage(app)
  if (parts[0] === 'review' && parts[1]) return pastorReview(app, parts[1], parts[2])
  if (parts[0] === 'r' && parts[1]) {
    if (!team) return pastorReview(app, parts[1], parts[2])
    if (parts[2] === 'i' && parts[3]) return teamItem(app, parts[1], parts[3])
    return teamRequest(app, parts[1])
  }
  return h('main', { class: 'page stack', id: 'main' }, h('h1', null, 'There’s nothing here'), h('p', { class: 'lead' }, link('/', null, 'Go to the start')))
}

// No "loading" screens. A list the phone has opened before (the reviews, the people) shows straight away from
// what it remembers, and is drawn again only if the server says something changed. Anything else keeps the page
// that's showing until the next one is ready, with a thin line along the top if that takes a moment.
const QUICK = new Set(['/', '/clips', '/folders', '/settings'])

// How a page arrives (app.css, data-enter): into something, back out of it, or across to another place. A page drawn
// again a moment later, with what the server says, picks the movement up where the first one had got to.
const level = (path) => (QUICK.has(path) ? 0 : /^\/(r|review)\/[^/]+$/.test(path) ? 1 : 2)
let at = ''
let entered = 0
function way() {
  const [from, to] = [level(at), level(location.pathname)]
  return to > from ? 'in' : to < from ? 'back' : to === 2 ? 'step' : 'across'
}

function show(result, how) {
  current?.stop?.()
  current = result instanceof Node ? null : result
  const el = result instanceof Node ? result : result.el
  const since = Math.round(performance.now() - entered)
  if (how && since < 240) {
    el.dataset.enter = how
    el.style.setProperty('--since', `${-since}ms`)
    setTimeout(() => delete el.dataset.enter, 400)
  }
  bar()()
  fill(body, el)
  document.title = `${app.team} review`
}

async function draw({ how = '', top: toTop = false } = {}) {
  const mine = ++drawing
  at = location.pathname
  const bars = bar()
  let shown = false
  const first = (result) => {
    entered = performance.now()
    show(result, how)
    if (toTop) window.scrollTo({ top: 0 })
    shown = true
  }
  if (app.me && QUICK.has(location.pathname) && !needsGate(app)) {
    const quick = await fromMemory(view)
    if (quick && mine === drawing) {
      first(quick)
    } else {
      quick?.stop?.()
    }
  }
  if (!shown && !body.firstChild) {
    bars()
    fill(body, h('main', { class: 'page', id: 'main' }))
  }
  if (!shown) document.body.classList.add('busy')
  const before = changes()
  let result
  let failed = null
  try {
    result = await view()
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return
    failed = error
    result = h('main', { class: 'page stack', id: 'main' },
      h('h1', { class: 'h-small' }, error.status === 404 ? 'Not here any more' : 'That didn’t open'),
      h('p', { class: 'lead' }, error.message),
      h('div', { class: 'row' }, link('/', { class: 'btn btn-quiet' }, icon('left', 20), 'Go to the start'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => draw() }, 'Try again')))
  }
  if (mine !== drawing) {
    result?.stop?.()
    return
  }
  document.body.classList.remove('busy')
  if (shown && (failed || changes() === before)) {
    // What was remembered is still right (or the server couldn't be reached, so it's the best there is).
    result?.stop?.()
    if (failed) problem(failed)
    return
  }
  if (!shown) return first(result)
  const y = window.scrollY
  show(result, how)
  window.scrollTo({ top: y })
}

setNavigator((to, { replace = false } = {}) => {
  if (replace) history.replaceState(null, '', to)
  else history.pushState(null, '', to)
  const how = way()
  // The arrow keys go from photo to photo as fast as they're pressed.
  draw({ how: how === 'step' ? '' : how, top: true })
})

document.addEventListener('click', (event) => {
  const a = event.target.closest?.('a[data-go]')
  if (!a || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const url = new URL(a.href, location.href)
  if (url.origin !== location.origin) return
  event.preventDefault()
  history.pushState(null, '', url.pathname + url.search)
  draw({ how: way(), top: true })
})
// Swiping back on a phone moves the page itself, so it isn't moved again.
window.addEventListener('popstate', (event) => backForOverlay() || draw({ how: event.hasUAVisualTransition ? '' : way() }))

function mount() {
  fill(foot, `${app.team} review · on `, h('a', { href: 'https://cutalong.io', rel: 'noopener' }, 'cutalong'))
  if (top.parentNode !== document.body) fill(document.body, h('a', { class: 'visually-hidden', href: '#main' }, 'Skip to the page'), top, body, foot, tabbar)
}

// Signed in before on this phone: the page draws at once from what it remembers, while the server is asked
// who's here. If the answer differs, it draws again.
async function boot(to) {
  if (to) history.replaceState(null, '', to)
  const remembered = to ? null : memory.read('/api/me')
  if (remembered?.me) {
    app = remembered
    mount()
    draw()
  }
  let fresh
  try {
    fresh = await api.get('/api/me')
  } catch (error) {
    if (remembered?.me) return
    fill(document.body, h('main', { class: 'welcome' }, h('div', { class: 'card' },
      h('h1', { class: 'h-small' }, 'The review page didn’t open'),
      h('p', { class: 'lead' }, error.message),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => location.reload() }, 'Try again'))))
    return
  }
  if (remembered?.me && fresh.me?.id !== remembered.me.id) memory.forget()
  const same = remembered?.me && JSON.stringify(remembered) === JSON.stringify(fresh)
  if (same) {
    Object.assign(app, fresh)
  } else {
    app = fresh
    mount()
    draw()
  }
  if (app.me) {
    startWorker()
    keepPush(app)
    if (app.filingLeft) keepFiling()
    // Reminders go out in the morning where the media team is.
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (app.me.role === 'team' && zone && zone !== app.timeZone) api.post('/api/time-zone', { timeZone: zone }).catch(() => {})
  }
}

window.addEventListener('unhandledrejection', (event) => {
  if (event.reason instanceof ApiError && event.reason.status === 401) return
  problem(event.reason)
})

boot()
