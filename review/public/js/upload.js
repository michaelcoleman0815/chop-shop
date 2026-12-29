// Sending a file up: a screen-sized copy and a thumbnail are made here in the browser (so a pastor's phone
// never loads a 40 MB original), then the original goes in 8 MB parts, three at a time, each tried again if
// the connection drops. A pastor swiping through 300 photos loads about 300 KB each, and the grid about 25 KB.

import { api, ApiError } from './ui.js'
import { measure } from './dupes.js'

// Camera RAW files (Sony .ARW, Canon .CR2/.CR3, Nikon .NEF, .DNG, Fuji .RAF and the rest): no browser can show
// them, but each carries the camera's own JPEG of the photo. That JPEG becomes the pictures pastors see, and the
// RAW file goes up untouched for the team to download.
export const RAW = /\.(arw|srf|sr2|cr2|cr3|crw|nef|nrw|dng|raf|orf|rw2|pef|srw|3fr|iiq|rwl|x3f)$/i
const RAW_TYPES = { arw: 'image/x-sony-arw', cr2: 'image/x-canon-cr2', cr3: 'image/x-canon-cr3', nef: 'image/x-nikon-nef', dng: 'image/x-adobe-dng', raf: 'image/x-fuji-raf', orf: 'image/x-olympus-orf', rw2: 'image/x-panasonic-rw2', pef: 'image/x-pentax-pef', srw: 'image/x-samsung-srw' }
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
  if (file.type.startsWith('image/') || PHOTO.test(file.name) || RAW.test(file.name)) return 'photo'
  if (file.type.startsWith('video/') || VIDEO.test(file.name)) return 'video'
  return 'file'
}

export function typeOf(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase()
  if (RAW.test(file.name)) return RAW_TYPES[ext] || (file.type.startsWith('image/') ? file.type : 'image/x-raw')
  if (file.type) return file.type
  return { heic: 'image/heic', heif: 'image/heif', mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' }[ext] || 'application/octet-stream'
}

// A smaller JPEG of `source`, turned the way the camera says (EXIF orientation 3, 6 or 8) for RAW previews.
export function scaled(source, width, height, longest, quality, turn = 1) {
  const s = Math.min(1, longest / Math.max(width, height))
  const w = Math.max(1, Math.round(width * s))
  const h = Math.max(1, Math.round(height * s))
  const sideways = turn === 6 || turn === 8
  const canvas = document.createElement('canvas')
  canvas.width = sideways ? h : w
  canvas.height = sideways ? w : h
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingQuality = 'high'
  if (turn === 3) {
    ctx.translate(w, h)
    ctx.rotate(Math.PI)
  } else if (turn === 6) {
    ctx.translate(h, 0)
    ctx.rotate(Math.PI / 2)
  } else if (turn === 8) {
    ctx.translate(0, w)
    ctx.rotate(-Math.PI / 2)
  }
  ctx.drawImage(source, 0, 0, w, h)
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

// ---------- The camera's own JPEG inside a RAW file ----------

// Reads parts of a file without loading all of it (a RAW file is 20 to 60 MB; its JPEG is a few).
export const fromBlob = (blob) => ({
  size: blob.size,
  read: async (start, length) => new Uint8Array(await blob.slice(start, Math.min(blob.size, start + length)).arrayBuffer())
})

// Where a JPEG that starts at `s` ends, by walking its segments (so a small JPEG inside its EXIF is stepped over).
function jpegEnd(b, s) {
  let i = s + 2
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return 0
    const m = b[i + 1]
    if (m === 0xd9) return i + 2
    if (m === 0xff) {
      i++
      continue
    }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2
      continue
    }
    i += 2 + ((b[i + 2] << 8) | b[i + 3])
    if (m === 0xda) {
      // The picture itself: runs until a marker that isn't a stuffed FF00 or a restart.
      while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0 && b[i + 1] !== 0xff && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i++
    }
  }
  return 0
}

// A JPEG's own EXIF orientation, and the JPEG without its EXIF, so the browser doesn't turn it as well.
function withoutExif(b) {
  let turn = 0
  const keep = [b.subarray(0, 2)]
  let i = 2
  while (i + 4 <= b.length && b[i] === 0xff) {
    const m = b[i + 1]
    if (m === 0xda) break
    const length = 2 + ((b[i + 2] << 8) | b[i + 3])
    if (m === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66) {
      turn = tiffOrientation(b.subarray(i + 10, i + length)) || turn
    } else {
      keep.push(b.subarray(i, i + length))
    }
    i += length
  }
  keep.push(b.subarray(i))
  return { turn, blob: new Blob(keep, { type: 'image/jpeg' }) }
}

function tiffOrientation(t) {
  try {
    const le = t[0] === 0x49
    const v = new DataView(t.buffer, t.byteOffset, t.byteLength)
    const ifd = v.getUint32(4, le)
    const count = v.getUint16(ifd, le)
    for (let k = 0; k < count; k++) {
      const at = ifd + 2 + k * 12
      if (v.getUint16(at, le) === 0x0112) return v.getUint16(at + 8, le)
    }
  } catch {}
  return 0
}

// The JPEGs a TIFF-shaped RAW file (ARW, CR2, NEF, DNG, ORF, RW2, PEF) points to, and how the camera was held.
async function tiffJpegs(r) {
  const head = await r.read(0, 8)
  const le = head[0] === 0x49 && head[1] === 0x49
  if (!le && !(head[0] === 0x4d && head[1] === 0x4d)) return null
  const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength)
  const u16 = (b, o) => view(b).getUint16(o, le)
  const u32 = (b, o) => view(b).getUint32(o, le)
  const found = []
  const seen = new Set()
  let turn = 0
  const walk = async (start, first) => {
    let offset = start
    while (offset && offset + 2 <= r.size && !seen.has(offset) && seen.size < 40) {
      seen.add(offset)
      const count = u16(await r.read(offset, 2), 0)
      if (!count || count > 1000) return
      const e = await r.read(offset + 2, count * 12 + 4)
      if (e.length < count * 12 + 4) return
      let jpeg = 0
      let jpegLength = 0
      let strip = 0
      let stripLength = 0
      let compression = 0
      const subs = []
      for (let k = 0; k < count; k++) {
        const at = k * 12
        const tag = u16(e, at)
        const type = u16(e, at + 2)
        const n = u32(e, at + 4)
        const value = type === 3 ? u16(e, at + 8) : u32(e, at + 8)
        if (tag === 0x0112 && first && !turn) turn = value
        else if (tag === 0x0201) jpeg = value
        else if (tag === 0x0202) jpegLength = value
        else if (tag === 0x0103) compression = value
        else if (tag === 0x0111 && n === 1) strip = value
        else if (tag === 0x0117 && n === 1) stripLength = value
        else if (tag === 0x014a) {
          if (n === 1) subs.push(value)
          else if (n < 64) {
            const list = await r.read(value, n * 4)
            for (let j = 0; j < n; j++) subs.push(u32(list, j * 4))
          }
        }
      }
      if (jpeg && jpegLength) found.push({ start: jpeg, length: jpegLength })
      if ((compression === 6 || compression === 7) && strip && stripLength) found.push({ start: strip, length: stripLength })
      for (const sub of subs) await walk(sub, false)
      first = false
      offset = u32(e, count * 12)
    }
  }
  await walk(u32(head, 4), true)
  return { found, turn }
}

// The largest JPEG of the camera's inside a RAW file, ready to draw, and which way up it goes; or null, with
// rawPreview.why saying what was found instead (for the team to pass on when a camera's files don't work).
export async function rawPreview(r) {
  let found = []
  let turn = 0
  const notes = []
  try {
    const tiff = await tiffJpegs(r)
    if (tiff) ({ found, turn } = tiff)
    else notes.push('not TIFF')
  } catch (error) {
    notes.push(`TIFF: ${error?.message || error}`)
  }
  // Fuji's RAF says where its JPEG is near the start.
  const head = await r.read(0, 92)
  if (head.length >= 92 && String.fromCharCode(...head.subarray(0, 8)) === 'FUJIFILM') {
    const v = new DataView(head.buffer, head.byteOffset)
    found.push({ start: v.getUint32(84), length: v.getUint32(88) })
  }
  // Anything else (Canon's CR3): look through the start of the file for whole JPEGs.
  if (!found.length) {
    const b = await r.read(0, 16 * 1024 * 1024)
    for (let i = 0; i + 3 < b.length && found.length < 40; i++) {
      if (b[i] === 0xff && b[i + 1] === 0xd8 && b[i + 2] === 0xff) {
        const end = jpegEnd(b, i)
        if (end) {
          found.push({ start: i, length: end - i })
          i = end - 1
        }
      }
    }
  }
  notes.push(`found ${found.map((f) => `${f.start}+${f.length}`).join(', ') || 'no JPEGs'}`)
  found = found.filter((f) => f.length > 1024 && f.start + f.length <= r.size).sort((a, b) => b.length - a.length)
  // Opened as it is, then without its EXIF, then through an <img>: browsers differ in what they'll take.
  const attempts = (bytes, clean) => [
    ['as is', () => createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }))],
    ['clean', () => createImageBitmap(clean.blob)],
    ['img', async () => {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))
      try {
        const img = new Image()
        img.src = url
        await img.decode()
        return await createImageBitmap(img)
      } finally {
        URL.revokeObjectURL(url)
      }
    }]
  ]
  const jpegs = []
  for (const f of found.slice(0, 4)) {
    let bytes
    try {
      bytes = await r.read(f.start, f.length)
    } catch (error) {
      notes.push(`${f.start}: ${error?.message || error}`)
      continue
    }
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      notes.push(`${f.start} starts ${hex(bytes.subarray(0, 4))}`)
      continue
    }
    const clean = withoutExif(bytes)
    const shape = jpegShape(bytes)
    jpegs.push({ bytes, clean, shape })
    for (const [how, open] of attempts(bytes, clean)) {
      try {
        const bitmap = await open()
        return { bitmap, turn: turn || clean.turn || 1 }
      } catch (error) {
        notes.push(`${f.start} ${how}: ${error?.message || error}`)
      }
    }
    notes.push(`${f.start} is ${shape ? `${shape.width}x${shape.height} SOF${shape.sof.toString(16)}` : 'no SOF'}, ends ${hex(bytes.subarray(-4))}`)
  }
  // This browser can't open the camera's JPEG at all: use it as it is (other browsers can), knowing its size from
  // its header and which way up it goes from the RAW file.
  const usable = jpegs.filter((j) => j.shape)
  if (usable.length) {
    const big = usable[0]
    const small = usable[usable.length - 1]
    return { jpeg: big.clean, small: small.clean, shape: big.shape, turn: turn || big.clean.turn || 1, why: notes.join(' · ') }
  }
  rawPreview.why = `${hex(await r.read(0, 12))} · ${notes.join(' · ')}`
  return null
}

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

// A JPEG's size and kind from its frame header, without opening the picture.
function jpegShape(b) {
  let i = 2
  while (i + 9 < b.length && b[i] === 0xff) {
    const m = b[i + 1]
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2
      continue
    }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { sof: m, height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] }
    }
    if (m === 0xda) return null
    i += 2 + ((b[i + 2] << 8) | b[i + 3])
  }
  return null
}

// The camera's JPEG with an EXIF orientation added, so a browser shows it the right way up without it being redrawn.
function turned(clean, turn) {
  if (turn === 1) return clean.blob
  const exif = new Uint8Array([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, turn, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00
  ])
  return new Blob([clean.blob.slice(0, 2), exif, clean.blob.slice(2)], { type: 'image/jpeg' })
}

// Reads parts of a file already in storage, a range at a time; the start of it is fetched once, since that's
// where a RAW file's directory is.
export function fromUrl(url, size) {
  const HEAD = 256 * 1024
  let head = null
  const get = async (start, end) => {
    const r = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } })
    if (!r.ok) throw new Error(`The file didn’t open (${r.status}).`)
    const b = new Uint8Array(await r.arrayBuffer())
    return r.status === 206 ? b : b.subarray(start, end)
  }
  return {
    size,
    read: async (start, length) => {
      const end = Math.min(size, start + length)
      if (end <= HEAD) {
        head ||= await get(0, Math.min(size, HEAD))
        return head.subarray(start, end)
      }
      return get(start, end)
    }
  }
}

// The two pictures for a RAW file (from the camera's JPEG inside it), and its size as shown; or null.
export async function rawPictures(reader) {
  const preview = await rawPreview(reader)
  if (!preview) throw new Error(`No picture found inside (${rawPreview.why}).`)
  const { bitmap, turn } = preview
  const sideways = turn === 6 || turn === 8
  if (!bitmap) {
    return {
      width: sideways ? preview.shape.height : preview.shape.width,
      height: sideways ? preview.shape.width : preview.shape.height,
      view: turned(preview.jpeg, turn),
      thumb: turned(preview.small, turn),
      untouched: true
    }
  }
  return {
    width: sideways ? bitmap.height : bitmap.width,
    height: sideways ? bitmap.width : bitmap.height,
    view: await scaled(bitmap, bitmap.width, bitmap.height, 1800, 0.82, turn),
    thumb: await scaled(bitmap, bitmap.width, bitmap.height, 400, 0.76, turn)
  }
}

// A photo looked at for near-identical ones before it goes up (dupes.js): its two measures, how many pixels it
// has, and a small picture to show. A RAW file is looked at through the camera's JPEG inside it. Null when this
// browser can't open it, and then it goes up as it is.
export async function lookAt(file) {
  let bitmap
  let turn = 1
  if (RAW.test(file.name)) {
    const preview = await rawPreview(fromBlob(file)).catch(() => null)
    if (!preview?.bitmap) return null
    ;({ bitmap, turn } = preview)
  } else {
    bitmap = await createImageBitmap(file).catch(() => null)
    if (!bitmap) return null
  }
  try {
    return {
      ...measure(bitmap, bitmap.width, bitmap.height),
      pixels: bitmap.width * bitmap.height,
      // As big as a thumbnail, so Claude can see faces when it's asked which shots are repeats.
      small: await scaled(bitmap, bitmap.width, bitmap.height, 400, 0.76, turn)
    }
  } finally {
    bitmap.close?.()
  }
}

// What can be learned about a file before it goes up, and its two small pictures where the browser can make them.
export async function prepare(file) {
  const kind = kindOf(file)
  if (kind === 'photo') {
    try {
      let bitmap
      let turn = 1
      if (RAW.test(file.name)) {
        try {
          return { kind, ...(await rawPictures(fromBlob(file))) }
        } catch {
          return { kind }
        }
      } else {
        bitmap = await createImageBitmap(file)
      }
      const sideways = turn === 6 || turn === 8
      const out = {
        kind,
        width: sideways ? bitmap.height : bitmap.width,
        height: sideways ? bitmap.width : bitmap.height,
        view: await scaled(bitmap, bitmap.width, bitmap.height, 1800, 0.82, turn),
        thumb: await scaled(bitmap, bitmap.width, bitmap.height, 400, 0.76, turn)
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

const stopped = () => new ApiError(0, 'stopped', 'Stopped.')

// One part, with progress as it goes.
function putPart(path, blob, onBytes, signal) {
  return new Promise((resolve, reject) => {
    // An abort that already happened is never heard by a listener added now, so it's looked at first.
    if (signal?.aborted) return reject(stopped())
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
    xhr.onabort = () => reject(stopped())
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
    if (signal?.aborted) throw stopped()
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

// A file's parts, three at a time, each to `path`/n. Gives back what the server needs to put them together.
export async function inParts(file, { parts, partSize }, path, onPart, signal) {
  const loaded = new Array(parts).fill(0)
  const report = () => onPart(loaded.reduce((a, b) => a + b, 0) / file.size)
  const done = []
  let next = 1
  const worker = async () => {
    while (next <= parts) {
      const n = next++
      const slice = file.slice((n - 1) * partSize, Math.min(file.size, n * partSize))
      const part = await tries(() => putPart(`${path}/${n}`, slice, (bytes) => {
        loaded[n - 1] = bytes
        report()
      }, signal), signal)
      loaded[n - 1] = slice.size
      report()
      done.push({ n: part.n, etag: part.etag })
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, parts) }, worker))
  return done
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
    const done = await inParts(file, started, `/api/uploads/${uid}/part`, (part) => onProgress(part, 'Uploading'), signal)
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
