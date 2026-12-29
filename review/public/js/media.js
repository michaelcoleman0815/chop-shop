// Showing one photo, video or file, sized to fit the screen, with numbered pins where people pointed.
// Tapping a photo zooms in where it was tapped, and dragging moves around it; tapping again zooms out. Showing a
// spot is never a tap on the picture by accident: "Show the spot" lays a layer over it that takes one tap.

import { h, icon, fileUrl, size, clock, fill, softly } from './ui.js'

export function viewer(item, { onPoint = null, onPin = null, maxHeight = 0.62 } = {}) {
  const v = item.current ? item.current : item
  const kind = item.kind
  const stage = h('div', { class: 'stage' })
  const frame = h('div', { class: 'frame' })
  let aspect = v.width && v.height ? v.width / v.height : kind === 'video' ? 16 / 9 : 4 / 3
  let media = null
  let pins = []
  let pending = null
  let pointing = false
  let tapLayer = null
  let lit = null

  const fit = () => {
    if (!media) return
    const width = stage.clientWidth || window.innerWidth
    // 'fill' takes all the room its stage has (full screen); a number is a share of the window's height, or a function
    // giving one where it depends on how wide the window is.
    const share = typeof maxHeight === 'function' ? maxHeight() : maxHeight
    const most = share === 'fill' ? Math.max(160, stage.clientHeight) : Math.max(240, Math.min(window.innerHeight * share, 1100))
    const w = Math.min(width, most * aspect)
    frame.style.setProperty('width', `${Math.round(w)}px`)
    frame.style.setProperty('height', `${Math.round(w / aspect)}px`)
  }

  const where = (event) => {
    const box = frame.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height))
    }
  }

  const fallback = (why) => {
    fill(stage, h('div', { class: 'file-card' },
      icon(kind === 'video' ? 'video' : kind === 'photo' ? 'image' : 'file'),
      h('p', { class: 'small' }, why),
      h('a', { class: 'btn btn-quiet btn-small', href: fileUrl(v.id, 'original', true), style: { color: 'var(--color-on-stage)' } }, icon('download', 20), `Download ${v.name}`)
    ))
    media = null
  }

  if (kind === 'photo') {
    const img = h('img', {
      src: fileUrl(v.id, v.view ? 'view' : 'original'),
      alt: v.name,
      decoding: 'async',
      draggable: 'false',
      onload: () => {
        if (img.naturalWidth && img.naturalHeight) aspect = img.naturalWidth / img.naturalHeight
        fit()
      },
      onerror: () => fallback('This photo can’t be shown in this browser. Download it to look at it.')
    })
    // The small picture shows underneath while the screen-sized one arrives, so swiping never shows black.
    if (v.thumb && v.view) img.style.setProperty('background-image', `url("${fileUrl(v.id, 'thumb')}")`)
    media = img
    frame.append(img)
    stage.append(frame)
    zoomable(frame, img)
  } else if (kind === 'video') {
    // The copy made for phones when there is one: the original can be 4K at 100 megabits a second, which a phone
    // stalls and stutters on. Download still gives the original.
    let copy = Boolean(v.phone)
    const video = h('video', {
      src: fileUrl(v.id, copy ? 'phone' : 'original'),
      playsinline: true,
      preload: 'metadata',
      poster: v.view ? fileUrl(v.id, 'view') : null,
      onloadedmetadata: () => {
        if (video.videoWidth && video.videoHeight) aspect = video.videoWidth / video.videoHeight
        fit()
      },
      ontimeupdate: () => place(),
      onseeked: () => place(),
      // The copy for phones not playing for some reason: the original, before giving up.
      onerror: () => {
        if (copy) {
          copy = false
          video.src = fileUrl(v.id, 'original')
          return
        }
        fallback('This video can’t be played in this browser. Download it to watch it.')
      }
    })
    video.setAttribute('playsinline', '')
    video.setAttribute('aria-label', v.name)
    media = video
    frame.append(video, playBar(video, frame, v.duration))
    stage.append(frame)
  } else {
    stage.append(h('div', { class: 'file-card' },
      icon('file'),
      h('p', null, h('b', null, v.name), h('br'), h('span', { class: 'small' }, size(v.size || 0))),
      h('a', { class: 'btn btn-primary', href: fileUrl(v.id, 'original'), target: '_blank', rel: 'noopener' }, 'Open it')
    ))
  }

  // Pins near the moment the video is at show; on a photo they all do.
  const near = (t) => kind !== 'video' || t === null || t === undefined || !media || Math.abs(media.currentTime - t) < 2.5

  // A video asks four times a second while it plays; the pins are drawn again only when which ones show changes.
  let drawn = null
  function place() {
    const showing = pins.filter((p) => p.x !== null && p.x !== undefined && near(p.t))
    const key = `${showing.map((p) => `${p.id}:${p.n}:${p.x},${p.y}`).join()}|${lit}|${pending ? `${pending.x},${pending.y}` : ''}`
    if (key === drawn) return
    drawn = key
    for (const el of frame.querySelectorAll('.pin')) el.remove()
    pins.forEach((p, i) => {
      if (p.x === null || p.x === undefined || !near(p.t)) return
      const el = h('button', {
        type: 'button',
        class: `pin${lit === p.id ? ' lit' : ''}`,
        style: { left: `${p.x * 100}%`, top: `${p.y * 100}%` },
        'aria-label': `Note ${p.n ?? i + 1}`,
        onclick: (event) => {
          event.stopPropagation()
          if (onPin) onPin(p)
        }
      }, String(p.n ?? i + 1))
      frame.append(el)
    })
    if (pending) {
      frame.append(h('span', { class: 'pin pending', style: { left: `${pending.x * 100}%`, top: `${pending.y * 100}%` }, 'aria-hidden': 'true' }))
    }
  }

  const observer = new ResizeObserver(() => fit())
  observer.observe(stage)
  window.addEventListener('resize', fit)
  requestAnimationFrame(fit)

  return {
    el: stage,
    kind,
    video: kind === 'video' ? media : null,
    setPins(list) {
      pins = list
      place()
    },
    setPending(point) {
      pending = point
      place()
    },
    light(noteId) {
      lit = noteId
      place()
    },
    time: () => (kind === 'video' && media ? media.currentTime : null),
    seek(t) {
      if (kind !== 'video' || !media) return
      media.currentTime = t
      media.pause()
      stage.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    },
    // Lay a layer over the picture that takes one tap, says where, then goes away.
    point(on) {
      if (!media) return
      pointing = on
      if (tapLayer) tapLayer.remove()
      tapLayer = null
      if (!on) return
      frame.unzoom?.()
      if (kind === 'video') media.pause()
      tapLayer = h('div', {
        class: 'tap-layer',
        onclick: (event) => {
          const spot = where(event)
          this.point(false)
          if (onPoint) onPoint({ ...spot, t: kind === 'video' ? media.currentTime : null })
        }
      }, h('span', null, 'Tap the spot'))
      frame.append(tapLayer)
      frame.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    },
    zoomed: () => frame.classList.contains('zoomed'),
    pointing: () => pointing,
    stop() {
      observer.disconnect()
      window.removeEventListener('resize', fit)
      if (kind === 'video' && media) media.pause()
    }
  }
}

// A video's own bar along its foot: play, where it is, how long it is, and full screen. A tap on the video itself plays or
// stops it. While it plays the bar gets out of the way of the picture (and of a clip's captions) until the pointer moves.
function playBar(video, frame, length) {
  const symbol = h('span', { class: 'ctl-symbol' }, icon('play', 24))
  const play = h('button', { type: 'button', class: 'ctl-play', 'aria-label': 'Play', onclick: () => toggle() }, symbol)
  const place = h('input', { type: 'range', class: 'ctl-place', min: '0', max: '1000', step: '1', value: '0', 'aria-label': 'Where it is', oninput: () => {
    const all = whole()
    if (all) video.currentTime = (place.value / 1000) * all
    draw()
  } })
  const time = h('span', { class: 'ctl-time' })
  const sound = h('button', { type: 'button', class: 'ctl-sound', 'aria-label': 'Sound off', onclick: () => (video.muted = !video.muted) }, icon('sound', 22))
  const full = h('button', { type: 'button', class: 'ctl-full', 'aria-label': 'Full screen', onclick: () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else if (frame.requestFullscreen) frame.requestFullscreen().catch(() => {})
    // An iPhone only puts the video itself full screen, with its own controls.
    else video.webkitEnterFullscreen?.()
  } }, icon('full', 21))
  const bar = h('div', { class: 'ctl' }, play, place, time, sound, full)
  const whole = () => (Number.isFinite(video.duration) && video.duration) || length || 0
  const toggle = () => (video.paused ? video.play().catch(() => {}) : video.pause())
  let going = 0
  let hush = 0
  function draw() {
    const all = whole()
    const part = all ? Math.min(1, video.currentTime / all) : 0
    place.style.setProperty('--part', `${part * 100}%`)
    if (document.activeElement !== place || !video.paused) place.value = String(Math.round(part * 1000))
    place.setAttribute('aria-valuetext', clock(video.currentTime))
    const words = video.currentTime > 0.05 ? `${clock(video.currentTime)} / ${clock(all)}` : clock(all)
    if (time.textContent !== words) time.textContent = words
  }
  const run = () => {
    draw()
    going = video.paused || !frame.isConnected ? 0 : requestAnimationFrame(run)
  }
  const wake = () => {
    clearTimeout(hush)
    delete frame.dataset.quiet
    if (!video.paused) hush = setTimeout(() => !bar.querySelector(':focus-visible') && (frame.dataset.quiet = '1'), 1600)
  }
  const turned = () => {
    fill(symbol, icon(video.paused ? 'play' : 'pause', 24))
    play.setAttribute('aria-label', video.paused ? 'Play' : 'Pause')
    frame.dataset.playing = video.paused ? '' : '1'
    if (!video.paused && !going) run()
    wake()
  }
  for (const type of ['play', 'pause', 'ended']) video.addEventListener(type, turned)
  for (const type of ['loadedmetadata', 'seeked', 'durationchange']) video.addEventListener(type, draw)
  video.addEventListener('volumechange', () => {
    fill(sound, icon(video.muted ? 'mute' : 'sound', 22))
    sound.setAttribute('aria-label', video.muted ? 'Sound on' : 'Sound off')
  })
  video.addEventListener('click', toggle)
  frame.addEventListener('pointermove', wake)
  bar.addEventListener('focusin', wake)
  draw()
  return bar
}

// Tap to zoom in at that spot (2.5 times), drag to look around, tap again to zoom out. Pinching still works too.
function zoomable(frame, img) {
  const SCALE = 2.5
  let origin = null
  let down = null
  const set = () => {
    frame.classList.toggle('zoomed', Boolean(origin))
    img.style.setProperty('transform-origin', origin ? `${origin.x * 100}% ${origin.y * 100}%` : '')
    img.style.setProperty('transform', origin ? `scale(${SCALE})` : '')
  }
  frame.unzoom = () => {
    origin = null
    set()
  }
  const clamp = (n) => Math.min(1, Math.max(0, n))
  img.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary) return
    down = { x: event.clientX, y: event.clientY, from: origin, moved: false }
    if (origin) img.setPointerCapture?.(event.pointerId)
  })
  img.addEventListener('pointermove', (event) => {
    if (!down) return
    // Moved more than a few pixels: a swipe or a drag, not a tap, zoomed in or not.
    if (Math.abs(event.clientX - down.x) + Math.abs(event.clientY - down.y) > 6) down.moved = true
    if (!down.from) return
    const box = frame.getBoundingClientRect()
    const dx = (event.clientX - down.x) / box.width
    const dy = (event.clientY - down.y) / box.height
    // The picture follows the finger: the point under it stays under it.
    origin = { x: clamp(down.from.x - dx / (SCALE - 1)), y: clamp(down.from.y - dy / (SCALE - 1)) }
    set()
  })
  const up = (event) => {
    if (!down) return
    const was = down
    down = null
    if (was.moved || event.type === 'pointercancel') return
    if (origin) {
      origin = null
    } else {
      const box = frame.getBoundingClientRect()
      origin = { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) }
    }
    set()
  }
  img.addEventListener('pointerup', up)
  img.addEventListener('pointercancel', up)
}

// A small picture for lists: the thumbnail made at upload, or an icon when there isn't one.
export function thumb(version, kind, alt = '') {
  if (version?.thumb) return softly(h('img', { src: fileUrl(version.id, 'thumb'), alt, loading: 'lazy', decoding: 'async' }))
  return icon(kind === 'video' ? 'video' : kind === 'photo' ? 'image' : 'file', 32)
}

// A picture shown whole in a space of another shape. One that nearly fits fills it; anything further off (a vertical
// clip in a wide card) keeps its own shape, over a soft copy of itself, so nobody's face is cut out of it.
const NEARLY = 1.14
export function whole(src, { small = src, onerror = null } = {}) {
  const img = h('img', {
    src, alt: '', loading: 'lazy', decoding: 'async', onerror,
    onload: () => {
      const room = box.clientWidth / box.clientHeight
      const off = img.naturalWidth / img.naturalHeight / room
      if (room && off < NEARLY && off > 1 / NEARLY) box.dataset.fits = '1'
    }
  })
  const box = h('span', { class: 'whole', style: { '--pic': `url("${small}")` } }, img)
  softly(img, small === src ? box : null)
  return box
}

// A review's cover in a list: its first picture, whole and in its own shape, or vertical clips side by side. The
// screen-sized picture goes over its thumbnail, so it's sharp on a phone and never blank. `little` is the one in the
// sidebar, which the thumbnail is enough for.
export function cover(versionIds = [], tall = false, { shape: ratio = 0, little = false } = {}) {
  if (!versionIds.length) return h('span', { class: 'cover empty-cover', 'aria-hidden': 'true' }, icon('image', little ? 20 : 34))
  const pic = (vid) => whole(fileUrl(vid, little ? 'thumb' : 'view'), {
    small: fileUrl(vid, 'thumb'),
    onerror: (event) => {
      if (!event.target.src.endsWith('/thumb')) event.target.src = fileUrl(vid, 'thumb')
    }
  })
  const beside = tall ? Math.min(3, versionIds.length) : 1
  return h('span', { class: `cover${beside > 1 ? ` tall-${beside}` : ''}`, style: !tall && ratio ? { '--shape': String(Math.min(2, Math.max(1.2, ratio))) } : null, 'aria-hidden': 'true' },
    versionIds.slice(0, beside).map(pic))
}

// Where one photo or clip stands, as a small round sign on its corner: approved, approved by some of the people asked,
// a change asked for, turned down, or left without an answer when the answers were sent. A blue dot while nobody has answered.
const SIGNS = { fine: ['yes', 'check'], some: ['part', 'check'], changes: ['wants', 'message'], out: ['no', 'x'], skipped: ['none', 'minus'] }
export function sign(state, words = '') {
  const said = words ? h('span', { class: 'visually-hidden' }, words) : null
  if (!SIGNS[state]) return h('span', { class: 'sign wait', title: words || null }, said)
  return h('span', { class: `sign ${SIGNS[state][0]}`, title: words || null }, icon(SIGNS[state][1], 15), said)
}

// A finger going left or right across the picture: on to the next, or back. A zoomed photo, showing a spot and a video's
// own bar take the touch instead.
export function swipes(el, view, step) {
  let from = null
  el.addEventListener('touchstart', (event) => {
    from = event.touches.length > 1 || event.target.closest('.tap-layer, .zoomed, .ctl') ? null : { x: event.touches[0].clientX, y: event.touches[0].clientY }
  }, { passive: true })
  el.addEventListener('touchend', (event) => {
    if (!from || view()?.zoomed()) return (from = null)
    const dx = event.changedTouches[0].clientX - from.x
    const dy = event.changedTouches[0].clientY - from.y
    from = null
    if (Math.abs(dx) > 60 && Math.abs(dy) < 60) step(dx < 0 ? 1 : -1)
  })
}

// How wide a photo or video is for its height, for rows that show each one whole. Kept within reason, so one
// panorama doesn't take a row to itself.
export const shape = (version, kind) => {
  const ratio = version?.width && version?.height ? version.width / version.height : kind === 'video' ? 16 / 9 : 3 / 2
  return String(Math.round(Math.min(2.4, Math.max(0.56, ratio)) * 1000) / 1000)
}

// The one shape a review's photos and videos share, if they do: '' when they're a mix.
export function sameShape(items) {
  const all = items.map((i) => Number(shape(i.current, i.kind)))
  return all.length && Math.max(...all) / Math.min(...all) < 1.1 ? String(all[0]) : ''
}

export const atWords = (t) => (t === null || t === undefined ? '' : `at ${clock(t)}`)
