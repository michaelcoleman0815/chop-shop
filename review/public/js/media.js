// Showing one photo, video or file, sized to fit the screen, with numbered pins where people pointed.
// Tapping a photo says where; a video takes a tap only after "Point at the picture", so its own controls work.

import { h, icon, fileUrl, size, clock, fill } from './ui.js'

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
    const most = Math.max(240, Math.min(window.innerHeight * maxHeight, 820))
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
      onerror: () => fallback('This photo can’t be shown in this browser. Download it to look at it.'),
      onclick: (event) => onPoint && onPoint({ ...where(event), t: null })
    })
    // The small picture shows underneath while the screen-sized one arrives, so swiping never shows black.
    if (v.thumb && v.view) img.style.setProperty('background-image', `url("${fileUrl(v.id, 'thumb')}")`)
    media = img
    frame.append(img)
    stage.append(frame)
  } else if (kind === 'video') {
    const video = h('video', {
      src: fileUrl(v.id, 'original'),
      controls: true,
      playsinline: true,
      preload: 'metadata',
      poster: v.view ? fileUrl(v.id, 'view') : null,
      onloadedmetadata: () => {
        if (video.videoWidth && video.videoHeight) aspect = video.videoWidth / video.videoHeight
        fit()
      },
      ontimeupdate: () => place(),
      onseeked: () => place(),
      onerror: () => fallback('This video can’t be played in this browser. Download it to watch it.')
    })
    video.setAttribute('playsinline', '')
    video.setAttribute('aria-label', v.name)
    media = video
    frame.append(video)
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

  function place() {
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
    // For a video: lay a layer over it that takes one tap, then goes away.
    point(on) {
      if (kind !== 'video' || !media) return
      pointing = on
      if (tapLayer) tapLayer.remove()
      tapLayer = null
      if (!on) return
      media.pause()
      tapLayer = h('div', {
        class: 'tap-layer',
        onclick: (event) => {
          const spot = where(event)
          this.point(false)
          if (onPoint) onPoint({ ...spot, t: media.currentTime })
        }
      }, h('span', null, 'Tap the spot'))
      frame.append(tapLayer)
    },
    pointing: () => pointing,
    stop() {
      observer.disconnect()
      window.removeEventListener('resize', fit)
      if (kind === 'video' && media) media.pause()
    }
  }
}

// A small picture for lists: the thumbnail made at upload, or an icon when there isn't one.
export function thumb(version, kind, alt = '') {
  if (version?.thumb) return h('img', { src: fileUrl(version.id, 'thumb'), alt, loading: 'lazy', decoding: 'async' })
  return icon(kind === 'video' ? 'video' : kind === 'photo' ? 'image' : 'file', 32)
}

// Up to four thumbnails, for a review in a list.
export function mosaic(versionIds = []) {
  const n = Math.min(4, versionIds.length)
  if (!n) return h('div', { class: 'mosaic empty', 'aria-hidden': 'true' }, icon('image', 28))
  return h('div', { class: `mosaic${n === 1 ? ' one' : n === 3 ? ' three' : ''}`, 'aria-hidden': 'true' },
    versionIds.slice(0, n).map((vid) => h('img', { src: fileUrl(vid, 'thumb'), alt: '', loading: 'lazy', decoding: 'async' })))
}

export const atWords = (t) => (t === null || t === undefined ? '' : `at ${clock(t)}`)
