// Where a review is on its way out: a few steps across the top of the page, each a bar that fills with its name under it.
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
