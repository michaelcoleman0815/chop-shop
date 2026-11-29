// Sending a file up: a screen-sized copy and a thumbnail are made here in the browser (so a pastor's phone
// never loads a 40 MB original), then the original goes in 8 MB parts, three at a time, each tried again if
// the connection drops. A pastor swiping through 300 photos loads about 300 KB each, and the grid about 25 KB.

import { api, ApiError } from './ui.js'

const PHOTO = /\.(jpe?g|png|gif|webp|heic|heif|avif|tiff?)$/i
const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i

// Every file in what was dropped, folders opened all the way down, in the order the camera named them.
// The entries have to be taken while the drop event is still running, so this is called from inside it.
export function dropped(dataTransfer) {
  const entries = [...(dataTransfer?.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean)
  const loose = [...(dataTransfer?.files || [])]
  if (!entries.length) return Promise.resolve(usable(loose))
  const out = []
  const walk = async (entry) => {
    if (entry.isFile) out.push(await new Promise((resolve, reject) => entry.file(resolve, reject)))
    else if (entry.isDirectory) {
      const reader = entry.createReader()
      for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))
        if (!batch.length) break
        for (const e of batch) await walk(e)
      }
    }
  }
  return Promise.all(entries.map(walk)).then(() => usable(out))
}

// Photos, videos and PDFs, without the hidden files cameras and computers leave in folders.
export function usable(files) {
  return files
    .filter((f) => f.size > 0 && !f.name.startsWith('.') && (kindOf(f) !== 'file' || /\.pdf$/i.test(f.name)))
    .sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, undefined, { numeric: true }))
}

export function kindOf(file) {
  if (file.type.startsWith('image/') || PHOTO.test(file.name)) return 'photo'
  if (file.type.startsWith('video/') || VIDEO.test(file.name)) return 'video'
  return 'file'
}

function typeOf(file) {
  if (file.type) return file.type
  const ext = (file.name.split('.').pop() || '').toLowerCase()
  return { heic: 'image/heic', heif: 'image/heif', mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' }[ext] || 'application/octet-stream'
}

function scaled(source, width, height, longest, quality) {
  const s = Math.min(1, longest / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * s))
  canvas.height = Math.max(1, Math.round(height * s))
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality))
}

const wait = (target, event, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), ms)
  target.addEventListener(event, () => {
    clearTimeout(timer)
    resolve()
  }, { once: true })
  target.addEventListener('error', () => {
    clearTimeout(timer)
    reject(new Error('error'))
  }, { once: true })
})

// What can be learned about a file before it goes up, and its two small pictures where the browser can make them.
export async function prepare(file) {
  const kind = kindOf(file)
  if (kind === 'photo') {
    try {
      const bitmap = await createImageBitmap(file)
      const out = {
        kind,
        width: bitmap.width,
        height: bitmap.height,
        view: await scaled(bitmap, bitmap.width, bitmap.height, 1800, 0.82),
        thumb: await scaled(bitmap, bitmap.width, bitmap.height, 400, 0.76)
      }
      bitmap.close?.()
      return out
    } catch {
      // A photo this browser can't read (an iPhone's HEIC in Chrome): the original still goes up.
      return { kind }
    }
  }
  if (kind === 'video') {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.src = url
    try {
      await wait(video, 'loadedmetadata', 20000)
      const out = { kind, width: video.videoWidth || null, height: video.videoHeight || null, duration: Number.isFinite(video.duration) ? video.duration : null }
      if (video.videoWidth) {
        video.currentTime = Math.min(1.5, (video.duration || 0) * 0.1)
        await wait(video, 'seeked', 20000)
        out.view = await scaled(video, video.videoWidth, video.videoHeight, 1280, 0.82)
        out.thumb = await scaled(video, video.videoWidth, video.videoHeight, 400, 0.76)
      }
      return out
    } catch {
      return { kind }
    } finally {
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
    }
  }
  return { kind }
}

// One part, with progress as it goes.
function putPart(path, blob, onBytes, signal) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', path)
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.setRequestHeader('Accept', 'application/json')
    xhr.upload.onprogress = (event) => onBytes(event.loaded)
    xhr.onload = () => {
      let data = null
      try {
        data = JSON.parse(xhr.responseText)
      } catch {
        // fall through
      }
      if (xhr.status >= 200 && xhr.status < 300 && data?.ok) resolve(data)
      else reject(new ApiError(xhr.status, data?.error || 'broken', data?.message || 'Part of the file didn’t arrive.'))
    }
    xhr.onerror = () => reject(new ApiError(0, 'offline', 'The connection dropped.'))
    xhr.onabort = () => reject(new ApiError(0, 'stopped', 'Stopped.'))
    if (signal) signal.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(blob)
  })
}

// Until the phone is back: online again, and this page in front (a phone pauses a page in the background).
function untilBack(signal) {
  const back = () => navigator.onLine !== false && document.visibilityState !== 'hidden'
  if (back()) return null
  return new Promise((resolve) => {
    // The events say when it's back; looking every two seconds as well covers a browser that doesn't say.
    const every = setInterval(() => check(), 2000)
    const check = () => {
      if (!back() && !signal?.aborted) return
      clearInterval(every)
      window.removeEventListener('online', check)
      document.removeEventListener('visibilitychange', check)
      signal?.removeEventListener('abort', check)
      resolve()
    }
    window.addEventListener('online', check)
    document.addEventListener('visibilitychange', check)
    signal?.addEventListener('abort', check)
  })
}

// Tries again when the connection drops, waiting first. Time spent offline, or with the page in the background,
// doesn't count against the tries: the upload carries on when the phone is back.
async function tries(run, signal, times = 5) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (signal?.aborted || (error.status >= 400 && error.status < 500)) throw error
      const away = untilBack(signal)
      if (away) {
        await away
        attempt--
        continue
      }
      if (attempt >= times) throw error
      await new Promise((r) => setTimeout(r, 800 * 2 ** attempt))
    }
  }
}

// For other steps worth the same patience (bringing a file in from Google Drive, which is safe to ask twice).
export const patiently = (run, signal) => tries(run, signal)

// The screen stays on while files go up: a phone that locks itself pauses the page, and the upload with it.
let lock = null
let awake = false
async function holdLock() {
  try {
    if (awake && !lock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      lock = await navigator.wakeLock.request('screen')
      lock.addEventListener('release', () => (lock = null))
    }
  } catch {
    lock = null
  }
}
document.addEventListener('visibilitychange', holdLock)
export function keepAwake(on) {
  awake = on
  if (on) holdLock()
  else if (lock) lock.release().catch(() => {}).finally(() => (lock = null))
}

export async function upload(requestId, file, { itemId = null, position = null, onProgress = () => {}, onPrepared = () => {}, signal } = {}) {
  onProgress(0, 'Getting it ready')
  const info = await prepare(file)
  onPrepared(info)
  // A dropped connection here waits and tries again too, instead of failing every file still in the queue.
  const started = await tries(() => api.post(`/api/requests/${requestId}/uploads`, {
    name: file.name, type: typeOf(file), size: file.size, kind: info.kind, itemId, position
  }), signal)
  const uid = started.id
  const stop = () => api.del(`/api/uploads/${uid}`).catch(() => {})
  try {
    for (const which of ['thumb', 'view']) {
      if (info[which]) {
        await tries(() => fetch(`/api/uploads/${uid}/${which}`, {
          method: 'PUT', body: info[which], headers: { 'Content-Type': 'image/jpeg', Accept: 'application/json' }, signal
        }).then((r) => {
          if (!r.ok) throw new ApiError(r.status, 'preview', 'The preview didn’t arrive.')
        }), signal)
      }
    }
    const loaded = new Array(started.parts).fill(0)
    const report = () => onProgress(loaded.reduce((a, b) => a + b, 0) / file.size, 'Uploading')
    const done = []
    let next = 1
    const worker = async () => {
      while (next <= started.parts) {
        const n = next++
        const slice = file.slice((n - 1) * started.partSize, Math.min(file.size, n * started.partSize))
        const part = await tries(() => putPart(`/api/uploads/${uid}/part/${n}`, slice, (bytes) => {
          loaded[n - 1] = bytes
          report()
        }, signal), signal)
        loaded[n - 1] = slice.size
        report()
        done.push({ n: part.n, etag: part.etag })
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, started.parts) }, worker))
    onProgress(1, 'Finishing')
    // Safe to ask again: the server gives back the same photo if it had already finished it.
    return await tries(() => api.post(`/api/uploads/${uid}/done`, {
      parts: done, width: info.width, height: info.height, duration: info.duration
    }), signal)
  } catch (error) {
    await stop()
    throw error
  }
}
