// Notifications on this phone or computer: the card that offers them, asking for them, and telling the server
// which phone is whose. They're free (the browser's own push service carries them). An iPhone only offers them
// once the page is on its home screen, so there the card says how.

import { h, icon, api, toast, problem, fill, dialog } from './ui.js'

const DAY = 24 * 3600 * 1000
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
const iPhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const onHomeScreen = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches
const keyBytes = (key) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const sameKey = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

let registration = null
let starting = null
export function startWorker() {
  if (!('serviceWorker' in navigator)) return Promise.resolve(null)
  starting ||= navigator.serviceWorker.register('/sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then((reg) => (registration = reg))
    .catch(() => null)
  return starting
}

// On every visit: a phone that already allows notifications stays tied to whoever is signed in on it now.
// True once the server has it.
export async function keepPush(app) {
  if (!app.me || !app.push || !supported() || Notification.permission !== 'granted') return false
  try {
    const reg = await startWorker()
    if (!reg) return false
    const key = keyBytes(app.push.key)
    let sub = await reg.pushManager.getSubscription()
    const old = sub?.options?.applicationServerKey
    if (sub && old && !sameKey(new Uint8Array(old), key)) {
      await sub.unsubscribe()
      sub = null
    }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
    await api.post('/api/push', sub.toJSON())
    return true
  } catch {
    return false
  }
}

// From the tap itself: an iPhone only asks when it's the tap that asks. Chrome sometimes asks quietly, with a
// small bell in the address bar instead of a question, so after half a minute it says to look there.
async function turnOn(app) {
  const reg = registration || (await startWorker())
  if (!reg) throw new Error('This browser couldn’t start notifications. Reload the page and try again.')
  const sub = await Promise.race([
    reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(app.push.key) }),
    new Promise((resolve, reject) => setTimeout(() => reject(new Error(
      'The browser didn’t ask. Look for a bell or a “Notifications blocked” note by the address bar, tap it, and allow them.')), 30000))
  ])
  await api.post('/api/push', { ...sub.toJSON(), hello: true })
}

// How to allow them again on this phone or computer, once they were blocked.
function unblockSteps() {
  if (onHomeScreen() && iPhone()) {
    return ['Open the iPhone’s ', h('b', null, 'Settings'), ', then ', h('b', null, 'Notifications'), ', then ', h('b', null, 'TLC Review'), ', and turn on ', h('b', null, 'Allow Notifications'), '.']
  }
  if (/Android/.test(navigator.userAgent)) {
    return ['Tap the icon at the left of the address bar, then ', h('b', null, 'Permissions'), ' (or ', h('b', null, 'Site settings'), '), then ', h('b', null, 'Notifications'), ', and choose ', h('b', null, 'Allow'), '.']
  }
  return ['Click the icon at the left of the address bar, and allow ', h('b', null, 'Notifications'), ' for this page.']
}

// Sends a test notification and says what happened at each step, on this phone and at the push service, so a
// screenshot of it says where notifications stop.
async function test(app) {
  const facts = []
  const fact = (label, value, good) => facts.push(h('li', null, h('span', { class: good ? 'ok' : 'not-ok' }, good ? '✓ ' : '✕ '), h('b', null, `${label}: `), value))
  const permission = Notification.permission
  fact('This phone allows them', permission === 'granted' ? 'yes' : permission === 'denied' ? 'no, they’re blocked' : 'not asked yet', permission === 'granted')
  let sub = null
  try {
    const reg = await navigator.serviceWorker.getRegistration()
    fact('Notification helper', reg?.active ? 'running' : reg ? 'starting' : 'missing', Boolean(reg?.active))
    sub = await reg?.pushManager.getSubscription()
    if (!sub && permission === 'granted') {
      await keepPush(app)
      sub = await reg?.pushManager.getSubscription()
    }
    fact('Signed up with the push service', sub ? new URL(sub.endpoint).host : 'no', Boolean(sub))
    if (sub) await api.post('/api/push', sub.toJSON())
  } catch (error) {
    fact('Setting up', error?.message || String(error), false)
  }
  let sent = []
  try {
    sent = (await api.post('/api/push/test', {})).results
  } catch (error) {
    fact('Sending', error.message, false)
  }
  const rows = sent.map((r) => h('li', null, h('span', { class: r.ok ? 'ok' : 'not-ok' }, r.ok ? '✓ ' : '✕ '),
    h('b', null, `${r.device || 'A phone'}: `),
    r.ok ? `sent through ${r.host}` : `${r.host} didn’t take it (${r.status || 'no answer'}${r.said ? `: ${r.said}` : ''})`))
  await dialog('Test notification', h('div', { class: 'stack' },
    h('ul', { class: 'facts' }, ...facts),
    h('p', { class: 'label' }, 'Sent to'),
    rows.length ? h('ul', { class: 'facts' }, ...rows) : h('p', null, 'No phones are signed up for your notifications yet.'),
    h('p', { class: 'muted small' }, sent.some((r) => r.ok)
      ? 'It should show in a few seconds. If it says sent but nothing shows, check Do Not Disturb, and that Chrome may show notifications for this site.'
      : 'Send a screenshot of this to whoever set the page up.')
  ), { actions: [{ label: 'Done', primary: true }] })
}

// Signing out: this phone stops getting someone else's notifications.
export async function turnOff() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration()
    const sub = await reg?.pushManager.getSubscription()
    if (!sub) return
    await api.post('/api/push/off', { endpoint: sub.endpoint }).catch(() => {})
    await sub.unsubscribe()
  } catch {}
}

const later = () => {
  try {
    return Number(localStorage.getItem('notify-later') || 0) > Date.now()
  } catch {
    return false
  }
}

// A small line under the reviews: an offer of notifications when this phone hasn't been asked (No thanks puts it
// away for a month), that they're on with a way to test them, or that they're blocked with how to fix it.
// `offer` leaves out the one saying they're on: that's for the People page, where the test is.
export function notifyCard(app, { offer = false } = {}) {
  if (!app.me || !app.push) return null
  const phone = /Mobi|iPhone|Android/.test(navigator.userAgent) ? 'phone' : 'computer'
  const what = app.me.role === 'team' ? 'when a pastor finishes a review' : 'when there’s something to look at'
  const bell = () => h('span', { class: 'notify-icon', 'aria-hidden': 'true' }, icon('bell', 20))
  let card
  const noThanks = h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => {
    try {
      localStorage.setItem('notify-later', String(Date.now() + 30 * DAY))
    } catch {}
    card.remove()
  } }, 'No thanks')
  const testButton = () => h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: async (event) => {
    event.currentTarget.disabled = true
    const button = event.currentTarget
    try {
      await test(app)
    } finally {
      button.disabled = false
    }
  } }, 'Send a test')

  if (!supported()) {
    if (!iPhone() || onHomeScreen() || later()) return null
    card = h('div', { class: 'notify' }, bell(),
      h('p', null, `Want a notification ${what}? Tap `, h('span', { class: 'inline-icon' }, icon('share', 16)),
        ' Share, then ', h('b', null, 'Add to Home Screen'), ', and turn them on from there.'),
      noThanks)
    return card
  }
  if (Notification.permission === 'granted') {
    if (offer) return null
    return h('div', { class: 'notify' }, bell(),
      h('p', null, `Notifications are on for this ${phone}.`),
      h('div', { class: 'row notify-actions' }, testButton()))
  }
  if (Notification.permission === 'denied') {
    return h('div', { class: 'notify' }, bell(),
      h('p', null, `Notifications are blocked on this ${phone}.`),
      h('div', { class: 'row notify-actions' }, h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => dialog('Allow notifications',
        h('div', { class: 'stack' }, h('p', null, ...unblockSteps()), h('p', { class: 'muted' }, 'Then reload this page.')),
        { actions: [{ label: 'Reload', primary: true, run: () => location.reload() }] }) }, 'How to fix')))
  }
  if (later()) return null
  const on = h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: async () => {
    on.disabled = true
    try {
      await turnOn(app)
      card.replaceWith(notifyCard(app) || '')
      toast('Notifications are on. A “Notifications are on” message should show in a moment.')
    } catch (error) {
      on.disabled = false
      if (Notification.permission === 'denied' || error?.name === 'NotAllowedError') card.replaceWith(notifyCard(app) || '')
      else problem(error)
    }
  } }, 'Turn on')
  card = h('div', { class: 'notify' }, bell(),
    h('p', null, `Get a notification on this ${phone} ${what}.`),
    h('div', { class: 'row notify-actions' }, on, noThanks))
  return card
}

// ---------- Required for pastors ----------

// A pastor with notifications on nowhere yet turns them on before going on. A browser that can't do them at all
// (an old one, or an app's built-in browser) lets them through; an iPhone can, from the home screen.
export function needsGate(app) {
  return Boolean(app.me && app.mustNotify && app.push && !app.alerts && (supported() || (iPhone() && !onHomeScreen())))
}

export function notifyGate(app, done) {
  const card = h('div', { class: 'card stack' })
  const heading = (words) => h('h1', { class: 'h-small' }, words)
  const why = h('p', { class: 'lead' }, `${app.team} lets you know here when there’s something to look at, and reminds you while it waits. Turn them on to use the review page.`)
  const help = h('p', { class: 'muted small' }, `Stuck? Ask ${app.team} for help.`)
  const again = h('button', { type: 'button', class: 'btn btn-primary btn-block btn-tall', onclick: () => location.reload() }, 'Try again')
  // What's waiting on the other side, so it's clear what this is for.
  const waiting = h('p', { class: 'gate-waiting', hidden: true })
  api.get('/api/requests').then(({ requests }) => {
    const open = requests.filter((r) => r.mine && r.count && (r.mine.waiting > 0 || !r.mine.finished))
    if (!open.length) return
    fill(waiting, icon('image', 20), h('span', null, open.length === 1
      ? h('span', null, 'Waiting for you: ', h('b', null, open[0].title || 'photos and videos'))
      : `${open.length} reviews are waiting for you.`))
    waiting.hidden = false
  }).catch(() => {})

  const blocked = () => {
    fill(card, heading('Notifications are blocked'), h('p', { class: 'lead' }, 'They were turned off for this page. To use it, turn them back on:'),
      h('p', null, ...unblockSteps(), ' Then tap Try again.'), again, help)
  }

  const ask = () => {
    const on = h('button', { type: 'button', class: 'btn btn-primary btn-block btn-tall', onclick: async () => {
      on.disabled = true
      try {
        await turnOn(app)
        done()
      } catch (error) {
        if (Notification.permission === 'denied' || error?.name === 'NotAllowedError') return blocked()
        on.disabled = false
        problem(error)
      }
    } }, icon('bell', 22), 'Turn on notifications')
    fill(card, heading('Turn on notifications'), waiting, why, on, help)
  }

  if (!supported()) {
    // iPhone in Safari, or in an email app's browser: only a page on the Home Screen can have notifications. The
    // page is added with a one-time sign-in link as its address, so the Home Screen copy opens signed in.
    const name = `${app.church || 'TLC'} Review`
    const last = h('li', null, h('span', { class: 'step-words' }, 'Open ', h('b', null, name), ' from your Home Screen, sign in with your email, and tap ', h('b', null, 'Turn on notifications'), '.'))
    api.post('/api/home-screen-link').then(({ path }) => {
      // The page may have moved on (the gate drawn from memory, then not needed after all).
      if (!card.isConnected) return
      history.replaceState(history.state, '', path)
      document.querySelector('link[rel="manifest"]')?.setAttribute('href', `/api/manifest?start=${encodeURIComponent(path)}`)
      fill(last, h('span', { class: 'step-words' }, 'Open ', h('b', null, name), ' from your Home Screen. You’ll be signed in already: just tap ', h('b', null, 'Turn on notifications'), '.'))
    }).catch(() => {})
    fill(card,
      heading('Put this page on your Home Screen'),
      waiting,
      h('p', { class: 'lead' }, `iPhones only let ${app.team} send you a notification from a page on the Home Screen. It takes a minute, and only once.`),
      h('ol', { class: 'steps steps-big' },
        h('li', null, h('span', { class: 'step-words' }, 'Tap ', h('b', null, 'Share'), ' ', h('span', { class: 'inline-icon' }, icon('share', 18)), ' at the bottom of the screen. Don’t see it? Tap ', h('b', null, '⋯'), ' first.')),
        h('li', null, h('span', { class: 'step-words' }, 'Scroll down and tap ', h('b', null, 'Add to Home Screen'), '. Then tap ', h('b', null, 'Add'), '.')),
        last),
      h('p', { class: 'muted small' }, 'Opened this from an email and there’s no Add to Home Screen? Tap ', h('b', null, 'Open in Safari'), ' first.'),
      help)
  } else if (Notification.permission === 'denied') {
    blocked()
  } else if (Notification.permission === 'granted') {
    // Allowed already (on this phone, for someone else, or before): just finish turning them on.
    fill(card, heading('Turning on notifications…'))
    keepPush(app).then((ok) => (ok ? done() : fill(card, heading('Notifications didn’t turn on'), h('p', { class: 'lead' }, 'Something went wrong. Check your connection and try again.'), again, help)))
  } else {
    ask()
  }
  return h('main', { class: 'welcome', id: 'main' }, card)
}
