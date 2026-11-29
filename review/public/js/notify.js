// Notifications on this phone or computer: the card that offers them, asking for them, and telling the server
// which phone is whose. They're free (the browser's own push service carries them). An iPhone only offers them
// once the page is on its home screen, so there the card says how.

import { h, icon, api, toast, problem, fill } from './ui.js'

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

// From the tap itself: an iPhone only asks when it's the tap that asks.
async function turnOn(app) {
  const reg = registration || (await startWorker())
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(app.push.key) })
  await api.post('/api/push', { ...sub.toJSON(), hello: true })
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

// A small line under the reviews offering notifications, or nothing when there's nothing to offer. It's only an
// offer: everything works without them, and No thanks puts it away for a month.
export function notifyCard(app) {
  if (!app.me || !app.push || later()) return null
  const phone = /Mobi|iPhone|Android/.test(navigator.userAgent) ? 'phone' : 'computer'
  const what = app.me.role === 'team' ? 'when a pastor finishes a review' : 'when there’s something to look at'
  const noThanks = h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => {
    try {
      localStorage.setItem('notify-later', String(Date.now() + 30 * DAY))
    } catch {}
    card.remove()
  } }, 'No thanks')
  let card
  if (!supported()) {
    if (!iPhone() || onHomeScreen()) return null
    card = h('div', { class: 'notify' },
      h('span', { class: 'notify-icon', 'aria-hidden': 'true' }, icon('bell', 20)),
      h('p', null, `Want a notification ${what}? Tap `, h('span', { class: 'inline-icon' }, icon('share', 16)),
        ' Share, then ', h('b', null, 'Add to Home Screen'), ', and turn them on from there.'),
      noThanks)
    return card
  }
  if (Notification.permission !== 'default') return null
  const on = h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: async () => {
    on.disabled = true
    try {
      await turnOn(app)
      card.remove()
      toast('Notifications are on.')
    } catch (error) {
      on.disabled = false
      if (Notification.permission === 'denied' || error?.name === 'NotAllowedError') {
        card.remove()
        toast(`Notifications are blocked for this page. You can allow them in this ${phone}’s settings.`)
      } else {
        problem(error)
      }
    }
  } }, 'Turn on')
  card = h('div', { class: 'notify' },
    h('span', { class: 'notify-icon', 'aria-hidden': 'true' }, icon('bell', 20)),
    h('p', null, `Get a notification on this ${phone} ${what}.`),
    h('div', { class: 'row notify-actions' }, on, noThanks))
  return card
}

// ---------- Required for pastors ----------

// A pastor with notifications on nowhere yet turns them on before going on. A browser that can't do them at all
// (an old one, or an app's built-in browser) lets them through; an iPhone can, from the home screen.
export function needsGate(app) {
  return Boolean(app.me && app.mustNotify && app.push && !app.alerts && (supported() || iPhone()))
}

export function notifyGate(app, done) {
  const card = h('div', { class: 'card stack' })
  const heading = (words) => h('h1', { class: 'h-small' }, words)
  const why = h('p', { class: 'lead' }, `${app.team} lets you know here when there’s something to look at, and reminds you while it waits. Turn them on to use the review page.`)
  const help = h('p', { class: 'muted small' }, `Stuck? Ask ${app.team} for help.`)
  const again = h('button', { type: 'button', class: 'btn btn-primary btn-block btn-tall', onclick: () => location.reload() }, 'Try again')

  const blocked = () => {
    const where = onHomeScreen() && iPhone()
      ? ['Open the iPhone’s ', h('b', null, 'Settings'), ', then ', h('b', null, 'Notifications'), ', then ', h('b', null, 'TLC Review'), ', and turn on ', h('b', null, 'Allow Notifications'), '. Then come back and tap Try again.']
      : /Android/.test(navigator.userAgent)
        ? ['Tap the icon at the left of the address bar, then ', h('b', null, 'Permissions'), ' (or ', h('b', null, 'Site settings'), '), then ', h('b', null, 'Notifications'), ', and choose ', h('b', null, 'Allow'), '. Then tap Try again.']
        : ['Click the icon at the left of the address bar, and allow ', h('b', null, 'Notifications'), ' for this page. Then press Try again.']
    fill(card, heading('Notifications are blocked'), h('p', { class: 'lead' }, 'They were turned off for this page. To use it, turn them back on:'), h('p', null, ...where), again, help)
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
    fill(card, heading('Turn on notifications'), why, on, help)
  }

  if (!supported()) {
    // iPhone in Safari, or in an email app's browser: only a page on the home screen can have notifications.
    fill(card,
      heading('Add TLC Review to your Home Screen'),
      h('p', { class: 'lead' }, `${app.team} lets you know when there’s something to look at. iPhones only allow that from the Home Screen. It takes a moment, once:`),
      h('ol', { class: 'steps' },
        h('li', null, 'Tap ', h('span', { class: 'inline-icon' }, icon('share', 18)), ' ', h('b', null, 'Share'), ' at the bottom of Safari. (Opened from an email? Tap ', h('b', null, 'Open in Safari'), ' first.)'),
        h('li', null, 'Tap ', h('b', null, 'Add to Home Screen'), ', then ', h('b', null, 'Add'), '.'),
        h('li', null, 'Open ', h('b', null, 'TLC Review'), ' from your Home Screen, sign in with your email, and turn notifications on.')),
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
