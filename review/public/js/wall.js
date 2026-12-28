// The photos on their way in, every one of them on one screen, like a contact sheet: each turns up as it's looked at,
// and lights up as it goes. So how far along it is is the photos themselves, not a bar. All drawn on one canvas, which
// costs about the same for eight photos as for eight hundred.
//
// A tile is { state, part, picture }: where it's got to, how much of it has gone up (0 to 1), and its small picture (a
// Blob) once there is one. Whoever moves a photo along changes its tile and calls show() again.

import { h } from './ui.js'

const BIGGEST = 440 // px wide, so three photos don't fill a whole desk
const PACE = 8 // how fast a tile settles: the bigger, the sooner
// How bright a photo is at each point. Waiting its turn it's dim, and it comes up from the foot as it goes.
const LIGHT = { new: 1, seen: 0.4, ask: 1, ok: 1, wait: 0.24, going: 0.24, done: 1, bad: 0.4 }

export function wall({ frames = 0 } = {}) {
  const canvas = h('canvas')
  const el = h('div', { class: 'wall', 'aria-hidden': 'true' }, canvas)
  const ctx = canvas.getContext('2d')
  const still = window.matchMedia('(prefers-reduced-motion: reduce)')
  const dark = window.matchMedia('(prefers-color-scheme: dark)')
  const drawn = new Map() // each tile's place, brightness and decoded picture, as last drawn
  const empty = Array.from({ length: frames }, () => ({ state: 'new', part: 0 }))
  let tiles = empty
  let count = tiles.length
  let box = { w: 0, h: 0, dpr: 1 }
  let ink = {}
  let frame = 0
  let before = 0
  let decoding = 0

  // The rows and columns that show every photo as big as they'll go while filling the width they have. Every cell is one shape, tall when most of the
  // photos are, and each photo sits whole inside its own.
  function place() {
    const n = tiles.length
    if (!n || !box.w || !box.h) return
    const known = tiles.map((t) => drawn.get(t)?.ratio).filter(Boolean)
    const tall = known.length >= Math.min(12, n) && known.filter((r) => r < 1).length > known.length / 2
    const cell = tall ? 0.62 : 1.5
    const gap = n > 160 ? 4 : n > 40 ? 6 : 10
    let best = { worth: 0 }
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols)
      const w = Math.min(tall ? BIGGEST * 0.6 : BIGGEST, (box.w - gap * (cols - 1)) / cols, ((box.h - gap * (rows - 1)) / rows) * cell)
      const worth = w * (cols * w + gap * (cols - 1)) / box.w
      if (worth >= best.worth) best = { worth, w, cols, rows }
    }
    const { w, cols, rows } = best
    const high = w / cell
    // The empty frames sit in the middle; photos run from the top left, with a little room left over shared out between
    // them, so the wall is as wide as the page it's on.
    const over = box.w - cols * w - (cols - 1) * gap
    const across = tiles !== empty && cols > 1 && over < w * 0.6 ? gap + over / (cols - 1) : gap
    const left = tiles === empty ? over / 2 : 0
    const top = tiles === empty ? (box.h - rows * high - (rows - 1) * gap) / 2 : 0
    tiles.forEach((t, k) => {
      const was = drawn.get(t)
      const ratio = was?.ratio || cell
      const pw = Math.min(w, high * ratio)
      const ph = pw / ratio
      const to = {
        x: left + (k % cols) * (w + across) + (w - pw) / 2, y: top + Math.floor(k / cols) * (high + gap) + (high - ph) / 2, w: pw, h: ph
      }
      if (was) Object.assign(was, { to, gone: false })
      // One just added opens out where it sits.
      else drawn.set(t, { ...to, x: to.x + pw * 0.06, y: to.y + ph * 0.06, w: pw * 0.88, h: ph * 0.88, to, light: 0, part: 0, picture: null, from: null, ratio: 0 })
    })
    // One taken out (a repeat that isn't going up) fades where it was.
    const here = new Set(tiles)
    for (const [t, d] of drawn) if (!here.has(t)) d.gone = true
  }

  // Each photo's picture is decoded at the size it's shown, a few at a time.
  function decode() {
    for (const [t, d] of drawn) {
      if (decoding >= 6) return
      if (!t.picture || d.gone || d.busy) continue
      const need = Math.ceil(d.to.w * box.dpr)
      if (d.picture && d.from === t.picture && (d.picture.width >= need * 0.8 || d.whole)) continue
      d.busy = true
      d.from = t.picture
      decoding += 1
      createImageBitmap(t.picture, { resizeWidth: Math.max(24, need), resizeQuality: 'high' })
        .catch(() => createImageBitmap(t.picture))
        .then((bitmap) => {
          d.picture?.close?.()
          d.picture = bitmap
          d.whole = need >= 400
          const ratio = bitmap.width / bitmap.height
          if (Math.abs(ratio - d.ratio) > 0.01) {
            d.ratio = ratio
            place()
          }
        }, () => {
          d.whole = true
        })
        .finally(() => {
          d.busy = false
          decoding -= 1
          wake()
        })
    }
  }

  const round = (d, r, inset = 0) => {
    ctx.beginPath()
    ctx.roundRect(d.x + inset, d.y + inset, d.w - inset * 2, d.h - inset * 2, Math.max(0, r - inset))
  }

  function paint(now) {
    frame = 0
    const step = still.matches ? 1 : 1 - Math.exp((-PACE * Math.min(64, now - (before || now - 16))) / 1000)
    before = now
    let moving = false
    const near = (from, to, small) => {
      if (Math.abs(to - from) < small) return to
      moving = true
      return from + (to - from) * step
    }
    ctx.setTransform(box.dpr, 0, 0, box.dpr, 0, 0)
    ctx.clearRect(0, 0, box.w, box.h)
    for (const [t, d] of drawn) {
      for (const k of ['x', 'y', 'w', 'h']) d[k] = near(d[k], d.to[k], 0.2)
      d.light = near(d.light, d.gone ? 0 : LIGHT[t.state] ?? 1, 0.01)
      d.part = near(d.part, t.state === 'done' ? 1 : t.state === 'going' ? t.part : 0, 0.004)
      if (d.gone && d.light === 0) {
        d.picture?.close?.()
        drawn.delete(t)
        continue
      }
      const r = Math.min(8, d.w * 0.07)
      ctx.globalAlpha = d.picture ? 1 : Math.min(1, d.light)
      round(d, r)
      if (!d.picture) {
        // Not looked at yet: an empty frame, filling as it goes if there'll never be a picture of it.
        ctx.fillStyle = ink.well
        ctx.fill()
      }
      if (d.picture || d.part) {
        ctx.save()
        ctx.clip()
        if (d.picture) {
          ctx.globalAlpha = d.light
          ctx.drawImage(d.picture, d.x, d.y, d.w, d.h)
        }
        if (d.part > 0 && d.light < 0.99) {
          ctx.beginPath()
          ctx.rect(d.x, d.y + d.h * (1 - d.part), d.w, d.h * d.part)
          ctx.clip()
          ctx.globalAlpha = 1
          if (d.picture) ctx.drawImage(d.picture, d.x, d.y, d.w, d.h)
          else {
            ctx.fillStyle = ink.mid
            ctx.fill()
          }
        }
        ctx.restore()
      }
      if (t.state === 'ask' || t.state === 'bad') {
        ctx.globalAlpha = 1
        ctx.strokeStyle = t.state === 'bad' ? ink.bad : ink.ink
        ctx.lineWidth = Math.max(1.5, Math.min(3, d.w * 0.03))
        round(d, r, ctx.lineWidth / 2)
        ctx.stroke()
      }
    }
    ctx.globalAlpha = 1
    decode()
    if (moving) wake()
    else before = 0
  }

  function wake() {
    frame ||= requestAnimationFrame(paint)
  }

  function measure() {
    const css = getComputedStyle(el)
    ink = { well: css.getPropertyValue('--color-well'), mid: css.getPropertyValue('--color-rule-mid'), ink: css.getPropertyValue('--color-ink'), bad: css.getPropertyValue('--out') }
    const w = el.clientWidth
    const high = el.clientHeight
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    if (w !== box.w || high !== box.h || dpr !== box.dpr) {
      const first = !box.w
      box = { w, h: high, dpr }
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(high * dpr)
      place()
      // The window changing size isn't the photos moving: they're simply there.
      if (!first) for (const d of drawn.values()) Object.assign(d, d.to)
    }
    wake()
  }

  const watch = new ResizeObserver(measure)
  watch.observe(el)
  dark.addEventListener('change', measure)

  return {
    el,
    // The tiles as they are now: placed again when there are more or fewer, and otherwise only drawn again.
    show(list) {
      const next = list.length ? list : empty
      if (next !== tiles || next.length !== count) {
        tiles = next
        count = next.length
        place()
      }
      wake()
    },
    stop() {
      watch.disconnect()
      dark.removeEventListener('change', measure)
      cancelAnimationFrame(frame)
      for (const d of drawn.values()) d.picture?.close?.()
      drawn.clear()
    }
  }
}
