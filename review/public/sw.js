// The page's service worker. It only shows notifications and opens the page when one is tapped: it keeps no
// copies of anything, so the page is always the newest version.

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {}
  event.waitUntil(self.registration.showNotification(data.title || 'TLC Media review', {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/badge.png',
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    data: { url: data.url || '/' }
  }))
})

// Tapping it opens the review: in the page if it's open already, otherwise in a new one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const page = open.find((c) => new URL(c.url).origin === self.location.origin)
    if (page) {
      await page.focus()
      if (page.url !== url && 'navigate' in page) await page.navigate(url).catch(() => {})
      return
    }
    await self.clients.openWindow(url)
  })())
})
