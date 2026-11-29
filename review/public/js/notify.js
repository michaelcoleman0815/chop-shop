// Notifications on this phone or computer: the card that offers them, asking for them, and telling the server
// which phone is whose. They're free (the browser's own push service carries them). An iPhone only offers them
// once the page is on its home screen, so there the card says how.

import { h, icon, api, toast, problem } from './ui.js'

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
export async function keepPush(app) {
  if (!app.me || !app.push || !supported() || Notification.permission !== 'granted') return
  try {
    const reg = await startWorker()
    if (!reg) return
    const key = keyBytes(app.push.key)
    let sub = await reg.pushManager.getSubscription()
    const old = sub?.options?.applicationServerKey
    if (sub && old && !sameKey(new Uint8Array(old), key)) {
      await sub.unsubscribe()
      sub = null
    }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
    await api.post('/api/push', sub.toJSON())
  } catch {}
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

// The card on the home page, or nothing when there's nothing to offer.
export function notifyCard(app) {
  if (!app.me || !app.push || later()) return null
  const phone = /Mobi|iPhone|Android/.test(navigator.userAgent) ? 'phone' : 'computer'
  const what = app.me.role === 'team' ? 'when a pastor finishes a review' : `when ${app.team} has something for you to look at`
  const notNow = () => {
    try {
      localStorage.setItem('notify-later', String(Date.now() + 7 * DAY))
    } catch {}
    card.remove()
  }
  let card
  if (!supported()) {
    if (!iPhone() || onHomeScreen()) return null
    card = h('div', { class: 'callout notify' },
      h('div', { class: 'stack', style: { gap: '6px' } },
        h('b', null, 'Get notified on this iPhone'),
        h('p', null, 'Tap ', h('span', { class: 'inline-icon' }, icon('share', 18)), ' Share at the bottom of Safari, then ',
          h('b', null, 'Add to Home Screen'), '. Open TLC Review from your home screen, sign in, and turn notifications on there.')),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: notNow }, 'Not now')))
    return card
  }
  if (Notification.permission !== 'default') return null
  const on = h('button', { type: 'button', class: 'btn btn-primary btn-small', onclick: async () => {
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
  } }, icon('bell', 20), 'Turn on notifications')
  card = h('div', { class: 'callout notify' },
    h('div', { class: 'stack', style: { gap: '6px' } },
      h('b', null, `Get notified on this ${phone}`),
      h('p', null, `A notification ${what}, like a text.`)),
    h('div', { class: 'row' }, on, h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: notNow }, 'Not now')))
  return card
}
