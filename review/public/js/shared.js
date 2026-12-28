// What's approved in a review, for someone who isn't on the page: whoever edits the photos, or posts them. The media team
// presses Share and sends the link; opening it shows those photos and videos, whole, to look through and download, with no
// sign-in. Nothing else of the review is there: not who was asked, what they said, or what wasn't approved. The server
// checks each file it hands over the same way (server/app.js), and the team can turn the links off.

import { h, icon, api, link, go, toast, problem, mark, fill, plural, called, long, clock, size, fileUrl, filesFrom, copy, softly, ApiError } from './ui.js'
import { viewer, thumb, shape, swipes } from './media.js'
import { saveAll } from './team.js'

// ---------- Giving it out ----------

// A phone's own Share sheet goes straight to Messages; a computer copies. Either has to happen as the button is pressed,
// so the link is made here and saved while it's being sent.
export async function share(app, request) {
  const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const url = `${location.origin}/s/${key}`
  const path = `/api/requests/${request.id}/share`
  const saved = api.post(path, { key })
  saved.catch(() => {})
  let sent = false
  if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ title: `${request.title || app.team} approved`, url })
      sent = true
    } catch (error) {
      if (error?.name === 'AbortError') {
        await saved.then(() => api.post(path, { key, off: true })).catch(() => {})
        return
      }
    }
  }
  const copied = !sent && (await copy(url))
  try {
    await saved
  } catch (error) {
    return problem(sent ? new Error(`That link won’t open. ${error.message}`) : error)
  }
  request.shared = true
  if (!sent) toast(copied ? 'Link copied. Anyone who has it can see what’s approved.' : 'Couldn’t copy the link. Try again.', { bad: !copied })
}

export async function stopSharing(request) {
  try {
    await api.del(`/api/requests/${request.id}/share`)
    request.shared = false
    toast('The links to this one don’t open any more.')
  } catch (error) {
    problem(error)
  }
}

// ---------- Opening it ----------

// Where they were among the photos, for coming back to.
let lastSeen = ''

export async function sharedPage(app, key, itemId = '') {
  const base = `/s/${encodeURIComponent(key)}`
  filesFrom(`/api/shared/${encodeURIComponent(key)}/files`)
  let data
  try {
    data = await api.get(`/api/shared/${encodeURIComponent(key)}`, { within: 60000 })
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404) throw error
    return h('main', { class: 'welcome', id: 'main' }, h('div', { class: 'card' }, h('h1', { class: 'h-small' }, 'This link doesn’t open any more'), h('p', { class: 'lead' }, error.message)))
  }
  const name = data.title || app.team
  // A link to one thing is that thing.
  const item = data.items.length === 1 ? data.items[0] : itemId && data.items.find((i) => i.id === itemId)
  if (item) return one(app, data, item, base, name)

  const { items } = data
  const say = h('p', { class: 'hero-sub', role: 'status' })
  const count = () => fill(say, items.length ? `${items.length} approved ${items.every((i) => i.kind === 'photo') ? `photo${items.length === 1 ? '' : 's'}` : items.every((i) => i.kind === 'video') ? `video${items.length === 1 ? '' : 's'}` : ''}`.trim() : 'Nothing is approved right now.')
  count()
  const get = h('button', { type: 'button', class: 'btn btn-primary btn-tall', hidden: !items.length, onclick: async () => {
    get.disabled = true
    try {
      const how = await saveAll(items, (k, n) => (k < n ? fill(say, `Saving ${k + 1} of ${n}`) : count()))
      if (how === 'folder') toast(`Saved ${plural(items.length, 'file')} in the folder you picked.`)
      if (how === 'downloads') toast(`${plural(items.length, 'download')} started. If the browser asks whether to allow several, say yes.`)
    } catch (error) {
      problem(error)
    }
    count()
    get.disabled = false
  } }, icon('download', 20), `Download all ${items.length}`)

  const ratio = (i) => Number(shape(i.current, i.kind))
  const seen = items.filter((i) => i.current.view)
  const small = window.matchMedia('(max-width: 47.99rem)').matches
  const pick = small ? seen.find((i) => ratio(i) < 0.9) || seen[0] : seen.find((i) => ratio(i) >= 1.2)
  const upright = items.every((i) => ratio(i) < 0.8)
  const el = h('main', { class: 'page wide review-page shared-page', id: 'main', dataset: { pic: pick ? 'yes' : 'no' } },
    h('header', { class: 'hero' },
      h('span', { class: 'hero-pic', 'aria-hidden': 'true', style: pick ? { '--shape': String(ratio(pick)) } : null }, pick ? softly(h('img', { src: fileUrl(pick.current.id, 'view'), alt: '', decoding: 'async' })) : null),
      h('div', { class: 'shared-from' }, mark(26), app.team),
      h('div', { class: 'hero-say' }, h('h1', { dataset: { long: long(name) } }, name), say, h('div', { class: 'acts' }, get))),
    h('div', { class: `items ${upright ? 'upright' : 'rows'}${items.length <= 6 ? ' few' : ''}` }, items.map((i) => link(`${base}/${i.id}`, {
      class: 'item', id: `tile-${i.id}`, 'aria-label': called(i.current.name), title: called(i.current.name), style: { '--shape': shape(i.current, i.kind) }
    }, i.current.thumb ? softly(h('img', { src: fileUrl(i.current.id, i.current.view && items.length <= 40 ? 'view' : 'thumb'), alt: '', loading: 'lazy', decoding: 'async' })) : thumb(i.current, i.kind),
      i.kind === 'video' && i.current.duration ? h('span', { class: 'time' }, clock(i.current.duration)) : null))))
  if (lastSeen) {
    const back = lastSeen
    lastSeen = ''
    requestAnimationFrame(() => document.getElementById(`tile-${back}`)?.scrollIntoView({ block: 'center' }))
  }
  return { el, title: name }
}

// One of them, as big as the screen lets it be, with the arrow keys or a swipe for the next.
function one(app, data, item, base, name) {
  const only = data.items.length === 1
  lastSeen = only ? '' : item.id
  const at = data.items.indexOf(item)
  const v = item.current
  const step = (by) => data.items[at + by] && go(`${base}/${data.items[at + by].id}`)
  const keys = (event) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return
    if (event.key === 'ArrowLeft') step(-1)
    else if (event.key === 'ArrowRight') step(1)
    else if (event.key === 'Escape' && !only) go(base)
    else return
    event.preventDefault()
  }
  document.addEventListener('keydown', keys)
  const wide = window.matchMedia('(min-width: 62rem)')
  const view = viewer(item, { maxHeight: () => (wide.matches ? 'fill' : 0.66) })
  const stage = h('div', { class: 'solo-stage' }, view.el)
  swipes(stage, () => view, (by) => step(by))
  const words = only ? name : called(v.name)
  const facts = [v.width && v.height ? `${v.width} × ${v.height}` : null, v.duration ? clock(v.duration) : null, size(v.size || 0)].filter(Boolean).join(' · ')
  const strip = !only ? h('nav', { class: 'strip', 'aria-label': 'The others' }, data.items.map((i) => link(`${base}/${i.id}`, {
    class: 'strip-one', title: called(i.current.name), 'aria-label': called(i.current.name), 'aria-current': i === item ? 'true' : null, style: { '--shape': shape(i.current, i.kind) }
  }, thumb(i.current, i.kind)))) : null
  if (strip) {
    requestAnimationFrame(() => {
      const here = strip.children[at]
      strip.scrollTop = here.offsetTop - (strip.clientHeight - here.offsetHeight) / 2
    })
  }
  return {
    title: name,
    el: h('main', { class: 'solo', id: 'main' },
      h('header', { class: 'solo-head' }, only ? mark(26) : link(base, { class: 'round', 'aria-label': `Back to ${name}` }, icon('back', 25)), h('span', null, only ? app.team : name),
        only ? null : h('em', null, `${at + 1} of ${data.items.length}`)),
      strip,
      stage,
      h('div', { class: 'solo-say' },
        h('div', { class: 'solo-name' }, h('h1', { dataset: { long: long(words) } }, words)),
        only ? null : link(base, { class: 'solo-from' }, icon('back', 18), name),
        h('p', { class: 'muted' }, facts),
        h('div', { class: 'solo-acts' }, h('a', { class: 'btn btn-primary', href: fileUrl(v.id, 'original', true) }, icon('download', 20), 'Download')))),
    stop: () => {
      view.stop()
      document.removeEventListener('keydown', keys)
    }
  }
}
