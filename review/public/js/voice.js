// A voice note: tap to record, tap to stop, listen back, record again or delete. No holding a button down.

import { h, icon, clock, fill } from './ui.js'

const TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus']

export function supported() {
  return Boolean(window.MediaRecorder && navigator.mediaDevices?.getUserMedia)
}

export function recorder({ max = 180, onChange = () => {} } = {}) {
  const el = h('div', { class: 'voice' })
  let take = null
  let live = null
  let dropping = false

  const show = (...kids) => fill(el, ...kids)

  function idle(message = '') {
    show(
      h('button', { type: 'button', class: 'btn btn-quiet btn-block', onclick: start }, icon('mic'), 'Record a voice note'),
      message ? h('p', { class: 'hint', role: 'alert' }, message) : null
    )
  }

  async function start() {
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      idle('The microphone isn’t allowed on this phone. You can type instead, or allow the microphone for this page in your settings.')
      return
    }
    const type = TYPES.find((t) => MediaRecorder.isTypeSupported?.(t)) || ''
    const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined)
    const chunks = []
    const began = performance.now()
    const time = h('span', { class: 'rec-time' }, '0:00')
    const timer = setInterval(() => {
      const s = (performance.now() - began) / 1000
      time.textContent = clock(s)
      if (s >= max) rec.stop()
    }, 250)
    let finished
    live = { rec, stream, timer, stopped: new Promise((resolve) => (finished = resolve)) }
    rec.addEventListener('dataavailable', (event) => event.data.size && chunks.push(event.data))
    rec.addEventListener('stop', () => {
      setTimeout(finished, 0)
      clearInterval(timer)
      for (const track of stream.getTracks()) track.stop()
      live = null
      if (dropping) {
        dropping = false
        return idle()
      }
      const seconds = Math.round(((performance.now() - began) / 1000) * 10) / 10
      const blob = new Blob(chunks, { type: (rec.mimeType || type || 'audio/webm').split(';')[0] })
      if (!blob.size) return idle('Nothing was recorded. Try again.')
      take = { blob, seconds, url: URL.createObjectURL(blob) }
      recorded()
      onChange(take)
    })
    rec.start(1000)
    show(h('div', { class: 'voice-live' },
      h('span', { class: 'rec-dot', 'aria-hidden': 'true' }),
      h('span', null, 'Recording ', time),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => rec.state !== 'inactive' && rec.stop() }, icon('stop'), 'Stop')
    ))
    onChange(null)
  }

  function recorded() {
    show(
      h('audio', { controls: true, src: take.url, preload: 'metadata' }),
      h('div', { class: 'row' },
        h('span', { class: 'muted small' }, `Your voice note, ${clock(take.seconds)}`),
        h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => clear() }, icon('trash', 20), 'Delete it')
      )
    )
  }

  function clear() {
    if (take) URL.revokeObjectURL(take.url)
    take = null
    idle()
    onChange(null)
  }

  if (supported()) idle()
  else show(h('p', { class: 'hint' }, 'Voice notes don’t work in this browser. You can type instead.'))

  return {
    el,
    value: () => take,
    recording: () => Boolean(live),
    clear,
    // Stops a recording in progress and throws it away.
    cancel() {
      if (live) {
        dropping = true
        if (live.rec.state !== 'inactive') live.rec.stop()
      } else {
        clear()
      }
    },
    // Stops a recording in progress; resolves once the note is ready to send.
    stop() {
      if (!live) return Promise.resolve()
      const { rec, stopped } = live
      if (rec.state !== 'inactive') rec.stop()
      return stopped
    }
  }
}
