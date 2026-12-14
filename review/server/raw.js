// Pictures for camera RAW files (Sony .ARW, Canon .CR2/.CR3, Nikon .NEF, .DNG, Fuji .RAF and the rest), made here
// on the server as soon as one is stored: no browser has to open anything, so nobody waits on a page.
//
// Every RAW file carries the camera's own JPEG of the photo (a Sony's is 1616 x 1080). It's found by reading the
// file's TIFF directory (or Fuji's header, or looking through the start of a CR3), copied out of storage a range
// at a time, and stored as the picture, with an EXIF orientation added so browsers show it the right way up. It
// isn't redrawn: that would mean decoding it here, too slow for Cloudflare's free plan. public/js/upload.js does
// the same in the browser, and makes smaller pictures there when the browser can open the JPEG.

export const RAW_EXTENSIONS = ['arw', 'srf', 'sr2', 'cr2', 'cr3', 'crw', 'nef', 'nrw', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw', '3fr', 'iiq', 'rwl', 'x3f']
export const isRaw = (name) => new RegExp(`\\.(${RAW_EXTENSIONS.join('|')})$`, 'i').test(String(name || ''))

// Reads parts of a stored file; the start, where a RAW file's directory is, is fetched once.
function reader(bucket, key, size) {
  const HEAD = 256 * 1024
  let head = null
  const get = async (start, end) => {
    const object = await bucket.get(key, { range: { offset: start, length: end - start } })
    if (!object) throw new Error('The file isn’t in storage.')
    return new Uint8Array(await new Response(object.body).arrayBuffer())
  }
  return {
    size,
    read: async (start, length) => {
      const end = Math.min(size, start + length)
      if (start >= end) return new Uint8Array(0)
      if (end <= HEAD) {
        head ||= await get(0, Math.min(size, HEAD))
        return head.subarray(start, end)
      }
      return get(start, end)
    }
  }
}

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

// The JPEGs a TIFF-shaped RAW file points to, and how the camera was held.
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

// Where a JPEG that starts at `s` ends, stepping over its segments.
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
      while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0 && b[i + 1] !== 0xff && !(b[i + 1] >= 0xd0 && b[i + 1] <= 0xd7))) i++
    }
  }
  return 0
}

// A JPEG's size from its frame header, without opening the picture.
function jpegShape(b) {
  let i = 2
  while (i + 9 < b.length && b[i] === 0xff) {
    const m = b[i + 1]
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2
      continue
    }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] }
    }
    if (m === 0xda) return null
    i += 2 + ((b[i + 2] << 8) | b[i + 3])
  }
  return null
}

// The JPEG with its own EXIF taken out and one saying `turn` put in, so it shows the way the camera was held.
function withTurn(b, turn) {
  const keep = [b.subarray(0, 2)]
  let own = 0
  let i = 2
  while (i + 4 <= b.length && b[i] === 0xff) {
    const m = b[i + 1]
    if (m === 0xda) break
    const length = 2 + ((b[i + 2] << 8) | b[i + 3])
    const exif = m === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66
    if (exif) own = orientationIn(b.subarray(i + 10, i + length)) || own
    else keep.push(b.subarray(i, i + length))
    i += length
  }
  keep.push(b.subarray(i))
  const t = turn || own || 1
  if (t !== 1) {
    keep.splice(1, 0, new Uint8Array([
      0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, t, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00
    ]))
  }
  const out = new Uint8Array(keep.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of keep) {
    out.set(p, at)
    at += p.length
  }
  return { bytes: out, turn: t }
}

function orientationIn(t) {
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

// The camera's largest JPEG inside a stored RAW file, ready to store as its picture, and the photo's size as shown.
// Throws with what was found when there's none.
export async function rawPicture(bucket, key, size) {
  const r = reader(bucket, key, size)
  let found = []
  let turn = 0
  const notes = []
  try {
    const tiff = await tiffJpegs(r)
    if (tiff) ({ found, turn } = tiff)
  } catch (error) {
    notes.push(`TIFF: ${error?.message || error}`)
  }
  const head = await r.read(0, 92)
  if (head.length >= 92 && String.fromCharCode(...head.subarray(0, 8)) === 'FUJIFILM') {
    const v = new DataView(head.buffer, head.byteOffset)
    found.push({ start: v.getUint32(84), length: v.getUint32(88) })
  }
  // A CR3 keeps its preview near the start: look through the first 2 MB for whole JPEGs.
  if (!found.length) {
    const b = await r.read(0, 2 * 1024 * 1024)
    for (let i = 0; i + 3 < b.length && found.length < 20; i++) {
      if (b[i] === 0xff && b[i + 1] === 0xd8 && b[i + 2] === 0xff) {
        const end = jpegEnd(b, i)
        if (end) {
          found.push({ start: i, length: end - i })
          i = end - 1
        }
      }
    }
  }
  found = found.filter((f) => f.length > 1024 && f.length < 12 * 1024 * 1024 && f.start + f.length <= size).sort((a, b) => b.length - a.length)
  for (const f of found.slice(0, 3)) {
    const bytes = await r.read(f.start, f.length)
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      notes.push(`${f.start} starts ${hex(bytes.subarray(0, 4))}`)
      continue
    }
    const shape = jpegShape(bytes)
    if (!shape || shape.width < 320) {
      notes.push(`${f.start} is ${shape ? `${shape.width}x${shape.height}` : 'no picture'}`)
      continue
    }
    const out = withTurn(bytes, turn)
    const sideways = out.turn >= 5 && out.turn <= 8
    return { jpeg: out.bytes, width: sideways ? shape.height : shape.width, height: sideways ? shape.width : shape.height }
  }
  throw new Error(`No picture found inside (${hex(head.subarray(0, 12))} · found ${found.map((f) => `${f.start}+${f.length}`).join(', ') || 'no JPEGs'}${notes.length ? ` · ${notes.join(' · ')}` : ''}).`)
}
