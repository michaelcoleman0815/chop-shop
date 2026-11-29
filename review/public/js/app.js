// The review page: asks who is here, draws the bar along the top, and shows the page for the address.
//
//   /                     a pastor's list, or the media team's reviews (?archived=1 for the ones put away)
//   /r/:id                a pastor answers it one item at a time; the media team sees it whole
//   /r/:id/:item          a pastor on one item
//   /r/:id/i/:item        the media team on one item
//   /review/:id           a media team member answering a review they were asked to
//   /people               the media team's list of people

import { h, icon, api, mark, link, setNavigator, problem, confirmBox, ApiError, fill } from './ui.js'
import { pastorHome, pastorReview } from './pastor.js'
import { teamHome, teamRequest, teamItem, peoplePage } from './team.js'
import { signedOut, setup } from './welcome.js'
import { startWorker, keepPush, turnOff, needsGate, notifyGate } from './notify.js'

const top = h('header', { class: 'top' })
const body = h('div', { id: 'view' })
const foot = h('footer', { class: 'foot' })
let app = null
let current = null
let drawing = 0

function bar() {
  const here = location.pathname
  const team = app.me?.role === 'team'
  fill(top, h('div', { class: 'top-row' },
    link('/', { class: 'brand', 'aria-label': `${app.team} review, home` }, mark(28), h('span', { class: 'brand-name' }, app.team), h('span', { class: 'brand-sub' }, 'review')),
    team ? h('nav', { class: 'nav', 'aria-label': 'Main' },
      link('/', { 'aria-current': here === '/' || here.startsWith('/r/') ? 'page' : null }, 'Reviews'),
      link('/people', { 'aria-current': here === '/people' ? 'page' : null }, 'People')) : null,
    app.me ? h('div', { class: 'who' },
      h('span', { class: 'who-name muted small' }, app.me.name),
      h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: signOut, 'aria-label': 'Sign out' }, icon('out', 20))) : null
  ))
}

async function signOut() {
  const ok = await confirmBox('Sign out?', `To open the page on this ${/Mobi|iPhone|Android/.test(navigator.userAgent) ? 'phone' : 'computer'} again, you’ll sign in with your email.`, 'Sign out')
  if (!ok) return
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
  if (!app.me) {
    if (app.setup) return setup(app, (to) => boot(to))
    return signedOut(app)
  }
  // Pastors turn notifications on first, then carry on to where they were going.
  if (needsGate(app)) return notifyGate(app, () => boot(location.pathname + location.search))
  const team = app.me.role === 'team'
  if (path === '/') return team ? teamHome(app, { archived: query.get('archived') === '1' }) : pastorHome(app)
  if (parts[0] === 'people' && team) return peoplePage(app)
  if (parts[0] === 'review' && parts[1]) return pastorReview(app, parts[1], parts[2])
  if (parts[0] === 'r' && parts[1]) {
    if (!team) return pastorReview(app, parts[1], parts[2])
    if (parts[2] === 'i' && parts[3]) return teamItem(app, parts[1], parts[3])
    return teamRequest(app, parts[1])
  }
  return h('main', { class: 'page stack', id: 'main' }, h('h1', null, 'There’s nothing here'), h('p', { class: 'lead' }, link('/', null, 'Go to the start')))
}

async function draw() {
  const mine = ++drawing
  current?.stop?.()
  current = null
  bar()
  fill(body, h('main', { class: 'page', id: 'main' }, h('p', { class: 'loading', role: 'status' }, 'Opening…')))
  let result
  try {
    result = await view()
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return
    result = h('main', { class: 'page stack', id: 'main' },
      h('h1', { class: 'h-small' }, error.status === 404 ? 'Not here any more' : 'That didn’t open'),
      h('p', { class: 'lead' }, error.message),
      h('div', { class: 'row' }, link('/', { class: 'btn btn-quiet' }, icon('left', 20), 'Go to the start'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: draw }, 'Try again')))
  }
  if (mine !== drawing) {
    result?.stop?.()
    return
  }
  current = result instanceof Node ? null : result
  fill(body, result instanceof Node ? result : result.el)
  document.title = `${app.team} review`
}

setNavigator((to, { replace = false } = {}) => {
  if (replace) history.replaceState(null, '', to)
  else history.pushState(null, '', to)
  window.scrollTo({ top: 0 })
  draw()
})

document.addEventListener('click', (event) => {
  const a = event.target.closest?.('a[data-go]')
  if (!a || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const url = new URL(a.href, location.href)
  if (url.origin !== location.origin) return
  event.preventDefault()
  history.pushState(null, '', url.pathname + url.search)
  window.scrollTo({ top: 0 })
  draw()
})
window.addEventListener('popstate', draw)

async function boot(to) {
  try {
    app = await api.get('/api/me')
  } catch (error) {
    fill(document.body, h('main', { class: 'welcome' }, h('div', { class: 'card' },
      h('h1', { class: 'h-small' }, 'The review page didn’t open'),
      h('p', { class: 'lead' }, error.message),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => location.reload() }, 'Try again'))))
    return
  }
  if (to) history.replaceState(null, '', to)
  fill(foot, `${app.team} review · on `, h('a', { href: 'https://cutalong.io', rel: 'noopener' }, 'cutalong'))
  fill(document.body, h('a', { class: 'visually-hidden', href: '#main' }, 'Skip to the page'), top, body, foot)
  draw()
  if (app.me) {
    startWorker()
    keepPush(app)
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
