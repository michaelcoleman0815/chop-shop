// The two ways the pages show steps. Where a review is on its way out: a few steps across the top of the page, each a bar that fills with its name under it.
// The step you're on is the dark one, any step already open to you can be tapped, and a step still working (the photos
// going up) fills its own bar while you get on with the next.

import { h, icon, filling } from './ui.js'

export function stepper(names, onGo) {
  const steps = names.map((name, k) => {
    const bar = h('i')
    const mark = h('span', { class: 'step-mark', 'aria-hidden': 'true' }, String(k + 1))
    const more = h('span', { class: 'step-more' })
    const button = h('button', { type: 'button', class: 'step', onclick: () => onGo(k + 1) },
      h('span', { class: 'step-bar', 'aria-hidden': 'true' }, bar), h('span', { class: 'step-name' }, mark, name, more))
    return { bar, fills: null, mark, more, button, ticked: false }
  })
  const el = h('nav', { class: 'way', 'aria-label': 'Steps' }, steps.map((s) => s.button))
  return {
    el,
    // Each step's { open, done, part, more, needs }: whether it can be gone to, whether it's finished, how far it has got
    // (0 to 1), a word or two about it, and whether it's waiting on the team. The buttons are changed in place and never made again, so a tap always lands.
    draw(at, states) {
      steps.forEach((s, k) => {
        const { open, done, part = done ? 1 : 0, more = '', needs = false } = states[k]
        s.button.disabled = !open
        if (k + 1 === at) s.button.setAttribute('aria-current', 'step')
        else s.button.removeAttribute('aria-current')
        s.button.dataset.done = done ? '1' : ''
        s.button.dataset.needs = needs ? '1' : ''
        const share = Math.max(0, Math.min(1, part))
        s.fills ||= filling(s.bar, { pull: 6, from: share })
        s.fills.to(share)
        if (s.more.textContent !== more) s.more.textContent = more
        if (s.ticked !== Boolean(done)) {
          s.ticked = Boolean(done)
          s.mark.replaceChildren(done ? icon('check', 13) : String(k + 1))
        }
      })
    }
  }
}

// What a sermon goes through, one under the other: a tick for what's been done, a ring that fills round the one it's on,
// and the ones still to come.
const SVG = 'http://www.w3.org/2000/svg'
export function stages() {
  const el = h('ol', { class: 'job' })
  let rows = []
  let shown = ''
  function row(name) {
    const ring = document.createElementNS(SVG, 'svg')
    ring.setAttribute('viewBox', '0 0 32 32')
    const [track, part] = ['job-track', 'job-part'].map((cls) => {
      const c = document.createElementNS(SVG, 'circle')
      for (const [k, v] of Object.entries({ class: cls, cx: 16, cy: 16, r: 14, pathLength: 100 })) c.setAttribute(k, v)
      return c
    })
    ring.append(track, part)
    // Nothing at all while it's empty: a round end would leave a dot.
    const paint = (share) => { part.style.strokeDasharray = share > 0.002 ? `${(share * 100).toFixed(2)} 200` : '0 200'; part.style.opacity = share > 0.002 ? '1' : '0' }
    const words = h('span', { class: 'job-name' }, name)
    const more = h('span', { class: 'job-more' })
    const li = h('li', { class: 'job-step' }, h('span', { class: 'job-mark', 'aria-hidden': 'true' }, ring, icon('check', 17)), words, more)
    // An hour's work: it only ever edges ahead a hair.
    return { li, words, more, fills: filling(part, { lead: 0.01, paint }) }
  }
  return {
    el,
    // `at` is the step it's on (none yet at -1, and past the last once it's all done), `part` how far that one has got,
    // `more` a word or two about it, and `still` whether nothing's being heard about it just now.
    draw(names, at, { part = 0, more = '', still = false } = {}) {
      if (shown !== String(names.length)) {
        shown = String(names.length)
        rows = names.map(row)
        el.replaceChildren(...rows.map((r) => r.li))
      }
      rows.forEach((r, k) => {
        if (r.words.textContent !== names[k]) r.words.textContent = names[k]
        const is = k < at ? 'done' : k === at ? 'now' : ''
        if (is === 'now') r.li.setAttribute('aria-current', 'step')
        else r.li.removeAttribute('aria-current')
        const said = is === 'now' ? more : ''
        if (r.more.textContent !== said) r.more.textContent = said
        r.li.dataset.still = is === 'now' && still ? '1' : ''
        if (is === 'now') {
          // Begun again: what was ticked is on its way once more.
          if (['done', 'ending'].includes(r.li.dataset.is)) r.fills.clear()
          r.fills.to(part)
          r.li.dataset.is = is
        } else if (is === 'done' && r.li.dataset.is === 'now') {
          // It gets to the end before its tick comes.
          r.li.dataset.is = 'ending'
          r.fills.full().then(() => { if (r.li.dataset.is === 'ending') r.li.dataset.is = 'done' })
        } else if (r.li.dataset.is !== 'ending' || is !== 'done') {
          if (!is && r.li.dataset.is) r.fills.clear()
          r.li.dataset.is = is
        }
      })
    },
    // Once the last of them has its tick.
    over: () => Promise.all(rows.map((r) => (r.li.dataset.is === 'done' ? null : r.fills.full())))
  }
}
