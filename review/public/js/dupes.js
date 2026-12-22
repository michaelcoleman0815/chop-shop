// Near-identical photos: the same moment shot several times in a row (a burst), and the same photo added twice.
// Only the best of each set needs keeping, which saves storage: a Sunday's RAW files are 35 MB each.
//
// Two photos are one moment only when nothing in them moved. Each is looked at once, small: a 128 by 128 grey
// picture, softened a little so the blur of a shaken frame doesn't count as movement. Two pictures are lined up
// (a hand-held camera shifts a little between shots), and then every hand-sized patch of one is compared with the
// same patch of the other: a head turning, a hand lifting or a mouth opening changes one patch a lot while the
// rest stays put, so the patch that changed most is the measure, not the average. How sharp the middle is, at
// 800 pixels wide, chooses between them.
//
// Measured on a real Sunday's 802 RAW photos: a speaker gesturing, a couple turning to each other and someone
// talking with their hands measured 0.38 and up from the shot before (a turned head, 0.8). The pairs NEAR lets
// through, every one looked at side by side, are the same pose and face, 0.25 and under; a small head tilt in a
// posed burst comes out between the two and stays its own photo. Leaving a near copy is a few MB; losing a moment
// can't be undone.

export const SIDE = 128
const SOFT = 1 // cells each way the grey picture is softened by
const SHIFT = 6 // cells each way a shot may have shifted from the one before
const PATCH = 8 // cells a side of a patch: a hand, or a face in a group
const WIDE = 800
const MOST_IN_SET = 30
// The most a patch may change, in steps of the picture's own contrast, for two photos to be one moment.
export const NEAR = 0.25

// ---------- Plain numbers, so the tests run them too ----------

// A look from a SIDE by SIDE grey picture: softened, with its brightness and contrast measured, so two looks
// compare whatever the exposure.
export function lookOf(grey) {
  const n = SIDE
  const soft = new Uint8Array(n * n)
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let sum = 0
      let count = 0
      for (let j = Math.max(0, y - SOFT); j <= Math.min(n - 1, y + SOFT); j++) {
        for (let i = Math.max(0, x - SOFT); i <= Math.min(n - 1, x + SOFT); i++) {
          sum += grey[j * n + i]
          count++
        }
      }
      soft[y * n + x] = Math.round(sum / count)
    }
  }
  let mean = 0
  for (const v of soft) mean += v
  mean /= soft.length
  let sd = 0
  for (const v of soft) sd += (v - mean) ** 2
  sd = Math.sqrt(sd / soft.length) || 1
  return { grey: soft, mean, sd }
}

// How much the patch of b that changed most differs from a, once b is lined up on a.
export function moved(a, b) {
  const n = SIDE
  const ka = 1 / a.sd
  const kb = 1 / b.sd
  const at = (look, k, i) => (look.grey[i] - look.mean) * k
  // Line them up: the shift that makes them most alike, from every fourth cell.
  let least = Infinity
  let sx = 0
  let sy = 0
  for (let dy = -SHIFT; dy <= SHIFT; dy++) {
    for (let dx = -SHIFT; dx <= SHIFT; dx++) {
      let sum = 0
      for (let y = SHIFT; y < n - SHIFT; y += 4) {
        for (let x = SHIFT; x < n - SHIFT; x += 4) sum += Math.abs(at(a, ka, y * n + x) - at(b, kb, (y + dy) * n + x + dx))
      }
      if (sum < least) {
        least = sum
        sx = dx
        sy = dy
      }
    }
  }
  // Every patch's change, from a running total of the differences.
  const m = n - 2 * SHIFT
  const total = new Float64Array((m + 1) * (m + 1))
  for (let y = 0; y < m; y++) {
    let row = 0
    for (let x = 0; x < m; x++) {
      const i = (y + SHIFT) * n + x + SHIFT
      row += Math.abs(at(a, ka, i) - at(b, kb, i + sy * n + sx))
      total[(y + 1) * (m + 1) + x + 1] = total[y * (m + 1) + x + 1] + row
    }
  }
  let most = 0
  const step = PATCH / 2
  for (let y = 0; y + PATCH <= m; y += step) {
    for (let x = 0; x + PATCH <= m; x += step) {
      const sum = total[(y + PATCH) * (m + 1) + x + PATCH] - total[y * (m + 1) + x + PATCH] - total[(y + PATCH) * (m + 1) + x] + total[y * (m + 1) + x]
      most = Math.max(most, sum / (PATCH * PATCH))
    }
  }
  return most
}

// How sharp a grey picture is: how much its edges vary, in the middle where the subject is (a blurred frame of a
// burst has softer edges than the rest).
export function sharpness(grey, width, height) {
  let sum = 0
  let squares = 0
  let n = 0
  const top = Math.max(1, Math.floor(height * 0.15))
  const left = Math.max(1, Math.floor(width * 0.15))
  for (let y = top; y < Math.min(height - 1, Math.ceil(height * 0.85)); y++) {
    for (let x = left; x < Math.min(width - 1, Math.ceil(width * 0.85)); x++) {
      const i = y * width + x
      const edge = 4 * grey[i] - grey[i - 1] - grey[i + 1] - grey[i - width] - grey[i + width]
      sum += edge
      squares += edge * edge
      n++
    }
  }
  if (!n) return 0
  const mean = sum / n
  return squares / n - mean * mean
}

// The sets among `photos` (in the order the camera took them), each of two or more. A photo joins the set before
// it only when nothing moved between it and every photo already in that set, so a slow change never creeps into
// one long set. The same file twice (same name and size) is a set wherever the two are. Each photo is
// { id, name, size, raw, pixels, look, sharp }; ones without a look are left as they are.
export function findSets(photos, near = NEAR) {
  const sets = []
  let current = []
  for (const p of photos) {
    if (p.look && current.length && current.length < MOST_IN_SET && current.every((q) => moved(q.look, p.look) < near)) {
      current.push(p)
    } else {
      if (current.length > 1) sets.push(current)
      current = p.look ? [p] : []
    }
  }
  if (current.length > 1) sets.push(current)
  // The same file added twice, wherever it is.
  const inSet = new Set(sets.flat())
  const byFile = new Map()
  for (const p of photos) {
    if (inSet.has(p)) continue
    const key = `${p.name}|${p.size}`
    byFile.set(key, [...(byFile.get(key) || []), p])
  }
  for (const same of byFile.values()) if (same.length > 1) sets.push(same)
  return sets
}

// The same file more than once (the same name and size): the groups of them.
export function sameFiles(photos) {
  const byFile = new Map()
  for (const p of photos) {
    const key = `${p.name}|${p.size}`
    byFile.set(key, [...(byFile.get(key) || []), p])
  }
  return [...byFile.values()].filter((same) => same.length > 1)
}

// For Claude, the photos in the order they were shot, in batches of at most `most`. A photo unlike the shots on
// both sides of it (a new scene each way) can't be a repeat and isn't sent; a run longer than a batch is cut where
// one shot differs most from the next, so a burst stays together; and runs are packed into batches in order.
// On the card: repeats differed by up to 1.5 from the shot before (a hand or a baby moving), a new scene by 2.4
// and over.
export const LONE = 2.5
export function batches(photos, most = 16) {
  const runs = []
  let run = []
  let last = null
  for (const p of photos) {
    if (!p.look) {
      last = null
      continue
    }
    if (last && moved(last.look, p.look) <= LONE) run.push(p)
    else {
      if (run.length > 1) runs.push(run)
      run = [p]
    }
    last = p
  }
  if (run.length > 1) runs.push(run)
  const pieces = []
  const split = (r) => {
    if (r.length <= most) return pieces.push(r)
    let at = 1
    let widest = -1
    for (let k = 1; k < r.length; k++) {
      const gap = moved(r[k - 1].look, r[k].look)
      if (gap > widest) [widest, at] = [gap, k]
    }
    split(r.slice(0, at))
    split(r.slice(at))
  }
  runs.forEach(split)
  const out = []
  for (const piece of pieces) {
    const open = out[out.length - 1]
    if (open && open.length + piece.length <= most) open.push(...piece)
    else out.push([...piece])
  }
  return out.filter((b) => b.length > 1)
}

// Which of a set to keep: a RAW file over a JPEG of it, then the most pixels, then the sharpest.
export function bestOf(set) {
  let best = set[0]
  for (const p of set.slice(1)) {
    if (p.raw !== best.raw) {
      if (p.raw) best = p
      continue
    }
    const pixels = (p.pixels || 0) / (best.pixels || 1)
    if (pixels > 1.1) best = p
    else if (pixels > 0.9 && (p.sharp || 0) > (best.sharp || 0)) best = p
  }
  return best
}

// ---------- In the page ----------

const canvasOf = (w, h) => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

function greyOf(source, w, h) {
  const canvas = canvasOf(w, h)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, w, h)
  const rgba = ctx.getImageData(0, 0, w, h).data
  const grey = new Uint8Array(w * h)
  for (let i = 0, j = 0; j < grey.length; i += 4, j++) grey[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8
  return grey
}

// The grey picture SIDE by SIDE, each cell the average of the four under it at twice the size, as near as a canvas
// gets to averaging every pixel it covers.
function smallGrey(source) {
  const big = greyOf(source, SIDE * 2, SIDE * 2)
  const grey = new Uint8Array(SIDE * SIDE)
  const w = SIDE * 2
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const i = 2 * y * w + 2 * x
      grey[y * SIDE + x] = (big[i] + big[i + 1] + big[i + w] + big[i + w + 1] + 2) >> 2
    }
  }
  return grey
}

// The two measures of a picture (an ImageBitmap, <img> or canvas) that is `width` by `height`.
export function measure(source, width, height) {
  const look = lookOf(smallGrey(source))
  const w = Math.min(WIDE, width)
  const h = Math.max(2, Math.round((w * height) / width))
  return { look, sharp: sharpness(greyOf(source, w, h), w, h) }
}
