// The list down the left of a computer: every review, or every sermon, depending on which part of the site you're in.
// Each is a picture, its name and where it stands, so going from one to another never means going back to a list first.
// A phone and a tablet have no room for it; there the same list is a page.

import { h, icon, api, link, fill, plural, firstName } from './ui.js'
import { cover } from './media.js'

const room = window.matchMedia('(min-width: 72rem)')
export const roomForList = () => room.matches

// "Done" only once they've sent their answers.
export const hasSent = (p) => Boolean(p.finished ?? p.finishedAt)

// Where a review stands, in a word or two: who it's waiting on, or what came back.
export function stands(r) {
  if (!r.sentAt) return { words: 'Not sent yet' }
  if (r.status === 'approved') return { is: 'fine', sign: 'check', words: 'Approved' }
  if (r.status === 'out') return { is: 'out', sign: 'x', words: 'Not approved' }
  if (r.status === 'skipped') return { is: 'skipped', sign: 'minus', words: 'Not answered' }
  const changes = r.reviewers.reduce((n, p) => n + p.changes, 0)
  if (changes) return { is: 'changes', sign: 'message', words: plural(changes, 'change') }
  const waiting = r.reviewers.filter((p) => p.waiting || !hasSent(p))
  return { words: waiting.length ? `Waiting on ${waiting.length === 1 ? firstName(waiting[0].name) : waiting.length}` : 'Waiting' }
}
export const standsLine = ({ is = '', sign, words }) => h('span', { class: 'stands', dataset: { is } }, sign ? icon(sign, 15) : null, h('span', null, words))

const reviewRows = (requests) => requests.map((r) => ({
  id: r.id, to: `/r/${r.id}`, title: r.title || 'Untitled review', stands: stands(r), pics: [r.thumbs, r.tall]
}))

const list = h('div', { class: 'side-rows' })
// The ones finished with are a page of their own, at the end of the list.
const away = link('/?archived=1', { class: 'side-away' }, 'Reviews put away')
export const sideList = h('nav', { class: 'side-list', 'aria-label': 'Reviews' }, list, away)
let showing = ''
let drawn = new Map()

// The rows as they are now. One that hasn't changed is left alone, so nothing blinks.
export function drawSide(which, rows) {
  if (which !== showing) return
  const next = new Map()
  for (const row of rows) {
    const key = JSON.stringify(row)
    const had = drawn.get(row.id)
    next.set(row.id, had?.key === key ? had : { key, to: row.to, el: link(row.to, { class: 'side-row' },
      row.picture !== undefined ? h('span', { class: 'cover', 'aria-hidden': 'true' }, row.picture ? h('img', { src: row.picture, alt: '', decoding: 'async' }) : icon('video', 20)) : cover(row.pics?.[0], row.pics?.[1], { little: true }),
      h('span', { class: 'side-words' }, h('b', null, row.title), standsLine(row.stands))) })
  }
  const wanted = [...next.values()].map((r) => r.el)
  if (wanted.length !== list.children.length || wanted.some((el, k) => el !== list.children[k])) fill(list, wanted)
  drawn = next
  here()
}

function here() {
  for (const { to, el } of drawn.values()) {
    if (location.pathname === to || location.pathname.startsWith(`${to}/`)) {
      if (!el.hasAttribute('aria-current')) {
        el.setAttribute('aria-current', 'page')
        el.scrollIntoView({ block: 'nearest' })
      }
    } else el.removeAttribute('aria-current')
  }
}

// Which list it is, and `kept`: its rows as they were last time, there at once.
export function sideFor(which, kept) {
  if (which !== showing) {
    showing = which
    drawn = new Map()
    fill(list)
    sideList.hidden = !which
    away.hidden = which !== 'reviews'
    sideList.setAttribute('aria-label', which === 'clips' ? 'Sermons' : 'Reviews')
    const rows = kept?.()
    if (rows) drawSide(which, rows)
  }
  here()
}

let asking = null
export async function lookAtReviews() {
  if (showing !== 'reviews' || !roomForList() || document.hidden) return
  asking ||= api.get('/api/requests', { quiet: true }).finally(() => (asking = null))
  try {
    drawSide('reviews', reviewRows((await asking).requests))
  } catch {
    // What's there stays until the next look.
  }
}
export function keptReviews(memory) {
  const had = memory.read('/api/requests')
  return had && reviewRows(had.requests)
}
setInterval(lookAtReviews, 30000)
document.addEventListener('visibilitychange', lookAtReviews)
room.addEventListener('change', lookAtReviews)
