// A video's copy for phones, made in the media team's browser. A camera's original can be 4K at 100 megabits a
// second or more, so a pastor's phone stalled and stuttered streaming and playing it. The copy is 720p H.264 with AAC
// sound, at most 30 frames a second, with a key frame every two seconds and its index at the front, so it starts at
// once and jumps to a spot quickly. Pastors play it; the original stays for downloading.
//
// The copy is made from the file on this computer when it has just gone up, or read from storage otherwise (a video
// brought in from Google Drive, or one uploaded before copies were made). It goes up in parts as it's made, so a
// long video never has to fit in memory. Mediabunny 1.66.7 (public/js/vendor, MPL-2.0) reads, decodes, encodes and
// writes it with the browser's own WebCodecs; it's loaded only when there's a copy to make.

import { api, ApiError, fileUrl } from './ui.js'

const LONGEST = 1280
const VIDEO_BITS = 2_500_000
const AUDIO_BITS = 128_000

let library = null
function load() {
  if (!library) {
    // Its helpers run in a worker; one made from a blob is refused by the page's content security policy, so it has
    // its own file.
    globalThis[Symbol.for('mediabunny:workerUrl')] = new URL('./vendor/mediabunny.worker.js', import.meta.url).href
    library = import('./vendor/mediabunny.js').catch((error) => {
      library = null
      throw error
    })
  }
  return library
}

// A computer that might make copies: it has WebCodecs, and isn't a phone (which would get hot doing it, and stop
// when the screen locks). A phone on the media team leaves them for the next time a computer opens the review.
export function mightMakeCopies() {
  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined' || typeof WritableStream === 'undefined') return false
  return !(matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600)
}

// Why a copy wasn't made. `final`: this video can't be copied (the browser can't read it), so it isn't tried again;
// otherwise it stopped part way and is tried again next time. `browser`: this browser can't make copies at all, so
// this page stops trying, and says nothing to the server.
export class CantCopy extends Error {
  constructor(message, { final = false, browser = false } = {}) {
    super(message)
    this.final = final
    this.browser = browser
  }
}

export async function makeCopy(version, { file = null, onProgress = () => {}, signal } = {}) {
  const mb = await load()
  if (!(await mb.canEncodeVideo('avc', { width: LONGEST, height: 720, bitrate: VIDEO_BITS }).catch(() => false))) {
    throw new CantCopy('This browser can’t make video copies. Open the review in Chrome or Edge.', { browser: true })
  }
  const source = file
    ? new mb.BlobSource(file)
    : new mb.UrlSource(fileUrl(version.id, 'original'), { getRetryDelay: (tries) => (tries < 5 ? 2 ** tries : null) })
  const input = new mb.Input({ formats: mb.ALL_FORMATS, source })
  let out = null
  try {
    const track = await input.getPrimaryVideoTrack().catch(() => null)
    if (!track) throw new CantCopy('It isn’t a video this browser can read.', { final: true })
    const w = await track.getDisplayWidth()
    const h = await track.getDisplayHeight()
    // The long side at 1280 (never larger than it was), the other kept in proportion; H.264 wants even sides.
    const scale = Math.min(1, LONGEST / Math.max(w, h))
    const even = (n) => Math.max(2, Math.round(n / 2) * 2)
    const rate = (await track.computePacketStats(120).catch(() => null))?.averagePacketRate
    const started = await api.post(`/api/versions/${version.id}/phone`, {})
    if (started.already) return { already: true }
    out = partsWriter(version.id, started.partSize, signal)
    const output = new mb.Output({
      format: new mb.Mp4OutputFormat({ fastStart: 'reserve' }),
      // Written as made, in the order it's made: the parts writer below relies on that to know which parts can go.
      target: new mb.StreamTarget(out.stream)
    })
    const conversion = await mb.Conversion.init({
      input,
      output,
      tracks: 'primary',
      video: {
        codec: 'avc',
        width: even(w * scale),
        height: even(h * scale),
        fit: 'fill',
        bitrate: VIDEO_BITS,
        keyFrameInterval: 2,
        ...(rate && Number.isFinite(rate) && rate > 31 ? { frameRate: 30 } : {})
      },
      // AAC sound in stereo or mono is kept as it is; anything else (a camera's uncompressed or four-channel sound)
      // becomes stereo AAC.
      audio: (sound) => ({
        codec: 'aac',
        bitrate: AUDIO_BITS,
        ...(sound.numberOfChannels > 2 ? { numberOfChannels: 2 } : {}),
        ...(sound.sampleRate > 48000 ? { sampleRate: 48000 } : {})
      }),
      showWarnings: false
    })
    // A copy without its sound would be worse than the original, so a track left out for any reason means no copy.
    const lost = conversion.discardedTracks.filter((d) => d.reason !== 'discarded_by_user')
    if (!conversion.isValid || lost.length) {
      const reasons = lost.map((d) => `${d.track.type}: ${d.reason}`).join(', ') || 'nothing to copy'
      if (lost.some((d) => d.reason === 'no_encodable_target_codec')) {
        throw new CantCopy(`This browser can’t make video copies (${reasons}). Open the review in Chrome or Edge.`, { browser: true })
      }
      const sound = lost.some((d) => d.track.type === 'audio')
      throw new CantCopy(`Browsers can’t read the ${sound ? 'sound in this video' : 'kind of video this is'}, so it can’t be made smaller (${reasons}).`, { final: true })
    }
    conversion.onProgress = (fraction) => onProgress(fraction)
    const stop = () => conversion.cancel()
    signal?.addEventListener('abort', stop, { once: true })
    try {
      await conversion.execute()
    } catch (error) {
      if (signal?.aborted || out.failed()) throw out.failed() || error
      // Reading or making the video went wrong part way: tried again next time, a few times.
      throw new CantCopy(`It stopped part way (${error.message || error}).`)
    } finally {
      signal?.removeEventListener('abort', stop)
    }
    const { parts, size } = await out.finish()
    await api.post(`/api/versions/${version.id}/phone/done`, { parts, size })
    out = null
    return { size }
  } finally {
    await out?.abandon()
    input.dispose()
  }
}

// Tells the server a copy wasn't made, and why; pastors play the original meanwhile.
export const tellNotMade = (version, error) => api.post(`/api/versions/${version.id}/phone`, { failed: error.message, final: error.final }).catch(() => {})

// Where the copy's bytes go as they're made: the file is cut into parts of `size`, and each part goes up once
// nothing more will land in it. The MP4 is written in order, except that its index goes at the front at the end,
// into room left for it (the first jump forward in the writing) along with the size of its media box, so the parts
// over that room wait until last.
function partsWriter(vid, size, signal) {
  const held = new Map()
  const sent = new Set()
  const done = []
  const flying = new Set()
  let end = 0
  let holdUntil = size
  let problem = null

  const send = (k) => {
    const bytes = held.get(k) || new Uint8Array(size)
    const n = Math.min(size, end - k * size)
    held.delete(k)
    sent.add(k)
    const going = putPart(`/api/versions/${vid}/phone/part/${k + 1}`, bytes.subarray(0, n), signal)
      .then((part) => done.push({ n: part.n, etag: part.etag }))
      .catch((error) => {
        problem = problem || error
      })
      .finally(() => flying.delete(going))
    flying.add(going)
  }

  const write = async ({ data, position }) => {
    if (problem) throw problem
    if (position > end) holdUntil = Math.max(holdUntil, position + 64)
    let at = position
    let from = 0
    while (from < data.length) {
      const k = Math.floor(at / size)
      if (sent.has(k)) throw new Error('The copy wrote over a part already sent.')
      let part = held.get(k)
      if (!part) held.set(k, (part = new Uint8Array(size)))
      const offset = at - k * size
      const take = Math.min(data.length - from, size - offset)
      part.set(data.subarray(from, from + take), offset)
      from += take
      at += take
    }
    end = Math.max(end, position + data.length)
    // A part two behind where the writing has got to is finished, unless it's under the index's room.
    for (const k of [...held.keys()]) if (k * size >= holdUntil && (k + 2) * size <= end) send(k)
    // At most three parts going up at once: the copy waits for the connection rather than filling memory.
    while (flying.size >= 3) await Promise.race(flying)
    if (problem) throw problem
  }

  return {
    stream: new WritableStream({ write }),
    failed: () => problem,
    async finish() {
      const count = Math.ceil(end / size)
      for (let k = 0; k < count; k++) {
        if (!sent.has(k)) send(k)
        while (flying.size >= 3) await Promise.race(flying)
      }
      await Promise.all(flying)
      if (problem) throw problem
      return { parts: done.sort((a, b) => a.n - b.n), size: end }
    },
    async abandon() {
      held.clear()
      await Promise.allSettled(flying)
    }
  }
}

async function putPart(path, bytes, signal) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(path, {
        method: 'PUT', body: bytes, signal, headers: { 'Content-Type': 'application/octet-stream', Accept: 'application/json' }
      })
      const data = await response.json().catch(() => null)
      if (response.ok && data?.ok) return data
      throw new ApiError(response.status, data?.error || 'broken', data?.message || 'Part of the copy didn’t arrive.')
    } catch (error) {
      if (signal?.aborted || (error.status >= 400 && error.status < 500) || attempt >= 5) throw error
      await new Promise((r) => setTimeout(r, 800 * 2 ** attempt))
    }
  }
}
