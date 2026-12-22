// Near-identical photos (public/js/dupes.js): what counts as one moment, what counts as someone moving, and which
// photo of a set is kept. The pictures are made here: a soft scene of blobs, then the same scene shaken, exposed
// differently, grainy, or with one hand-sized patch changed.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SIDE, NEAR, LONE, lookOf, moved, sharpness, findSets, bestOf, batches, sameFiles } from '../public/js/dupes.js'

function random(seed) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
}

// A scene of soft blobs, the same for the same seed. `extra` blobs are drawn on top: a hand, a turned head.
function scene(seed, { extra = [], shift = [0, 0], gain = 1, lift = 0, grain = 0 } = {}) {
  const rand = random(seed)
  const blobs = Array.from({ length: 40 }, () => ({ x: rand() * SIDE, y: rand() * SIDE, r: 4 + rand() * 14, a: (rand() - 0.5) * 140 }))
  const noise = random(seed + 99)
  const grey = new Uint8Array(SIDE * SIDE)
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const sx = x - shift[0]
      const sy = y - shift[1]
      let v = 120
      for (const b of [...blobs, ...extra]) v += b.a * Math.exp(-((sx - b.x) ** 2 + (sy - b.y) ** 2) / (2 * b.r * b.r))
      v = v * gain + lift + (noise() - 0.5) * 2 * grain
      grey[y * SIDE + x] = Math.max(0, Math.min(255, Math.round(v)))
    }
  }
  return grey
}

const hand = (amount = 90) => [{ x: 80, y: 60, r: 5, a: amount }]
const photo = (name, grey, more = {}) => ({ id: name, name, size: 36_000_000, raw: true, pixels: 24e6, sharp: 100, look: grey && lookOf(grey), ...more })

test('the same moment measures as nothing moved: shaken a little, exposed differently, or grainy', () => {
  const still = lookOf(scene(1))
  assert.equal(moved(still, lookOf(scene(1))), 0)
  for (const [what, other] of [
    ['shaken 3 cells', scene(1, { shift: [3, -2] })],
    ['a stop darker', scene(1, { gain: 0.6, lift: 10 })],
    ['grainy', scene(1, { grain: 6 })]
  ]) {
    const m = moved(still, lookOf(other))
    assert.ok(m < NEAR / 2, `${what}: ${m.toFixed(3)}`)
  }
})

test('one hand-sized patch changing is movement, even with the rest of the frame the same', () => {
  const m = moved(lookOf(scene(2)), lookOf(scene(2, { extra: hand() })))
  assert.ok(m > NEAR * 1.5, `a hand lifted: ${m.toFixed(3)}`)
  // And the same patch, shaken as well.
  const shaken = moved(lookOf(scene(2)), lookOf(scene(2, { extra: hand(), shift: [2, 2] })))
  assert.ok(shaken > NEAR * 1.5, `a hand lifted in a shaken frame: ${shaken.toFixed(3)}`)
})

test('a burst becomes a set; a photo where someone moved starts its own', () => {
  const photos = [
    photo('DSC0001.ARW', scene(3)),
    photo('DSC0002.ARW', scene(3, { shift: [1, 0] }), { sharp: 140 }),
    photo('DSC0003.ARW', scene(3, { grain: 4 })),
    photo('DSC0004.ARW', scene(3, { extra: hand() })),
    photo('DSC0005.ARW', scene(3, { extra: hand(), shift: [0, 1] })),
    photo('DSC0006.ARW', scene(4))
  ]
  const sets = findSets(photos)
  assert.deepEqual(sets.map((s) => s.map((p) => p.name)), [['DSC0001.ARW', 'DSC0002.ARW', 'DSC0003.ARW'], ['DSC0004.ARW', 'DSC0005.ARW']])
  assert.equal(bestOf(sets[0]).name, 'DSC0002.ARW')
})

test('a slow change never creeps into one set: each photo has to match every photo already in it', () => {
  const a = scene(5)
  const b = scene(5, { extra: hand(30) })
  const c = scene(5, { extra: hand(60) })
  const ab = moved(lookOf(a), lookOf(b))
  const bc = moved(lookOf(b), lookOf(c))
  const ac = moved(lookOf(a), lookOf(c))
  assert.ok(ac > Math.max(ab, bc), `${ab.toFixed(3)} ${bc.toFixed(3)} ${ac.toFixed(3)}`)
  const near = (Math.max(ab, bc) + ac) / 2
  const sets = findSets([photo('a.jpg', a), photo('b.jpg', b), photo('c.jpg', c)], near)
  assert.deepEqual(sets.map((s) => s.map((p) => p.name)), [['a.jpg', 'b.jpg']])
})

test('the same file twice is a set wherever the two are; a photo that could not be read is left alone', () => {
  const photos = [
    photo('IMG_1.JPG', scene(6), { size: 5_000_000, raw: false }),
    photo('IMG_2.JPG', scene(7), { size: 5_000_000, raw: false }),
    photo('IMG_1.JPG', null, { id: 'again', size: 5_000_000, raw: false }),
    photo('IMG_3.JPG', scene(8), { raw: false }),
    photo('IMG_4.HEIC', null, { raw: false }),
    photo('IMG_5.JPG', scene(8), { raw: false })
  ]
  const sets = findSets(photos)
  assert.deepEqual(sets.map((s) => s.map((p) => p.id)), [['IMG_1.JPG', 'again']])
})

test('the one kept: a RAW file over a JPEG, then clearly more pixels, then the sharpest', () => {
  const p = (id, raw, pixels, sharp) => ({ id, raw, pixels, sharp })
  assert.equal(bestOf([p('jpeg', false, 24e6, 400), p('raw', true, 24e6, 90)]).id, 'raw')
  assert.equal(bestOf([p('small', true, 12e6, 400), p('big', true, 24e6, 90)]).id, 'big')
  assert.equal(bestOf([p('soft', true, 24e6, 90), p('sharp', true, 23.5e6, 300), p('softer', true, 24e6, 40)]).id, 'sharp')
})

test('a blurred frame measures less sharp than the same frame in focus', () => {
  const w = 200
  const h = 120
  const rand = random(9)
  const sharp = Uint8Array.from({ length: w * h }, () => Math.round(rand() * 255))
  const blurred = new Uint8Array(w * h)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let s = 0
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) s += sharp[(y + j) * w + x + i]
      blurred[y * w + x] = Math.round(s / 9)
    }
  }
  assert.ok(sharpness(sharp, w, h) > 4 * sharpness(blurred, w, h))
})

test('for Claude: shots go in batches of 16 at most, a burst kept together, and a lone shot not sent', () => {
  // Scenes of 3, 1 and 20 shots, the 20 being two bursts of 10 with people moving inside each.
  const burst = (seed, n, from) => Array.from({ length: n }, (_, k) => photo(`DSC${String(from + k).padStart(5, '0')}.ARW`, scene(seed, { extra: k % 2 ? hand(40) : [], shift: [k % 3, 0] })))
  const photos = [...burst(10, 3, 1), ...burst(11, 1, 4), ...burst(12, 10, 5), ...burst(13, 10, 15), photo('DSC00025.ARW', null)]
  for (const [a, b] of [[2, 3], [3, 4], [13, 14]]) assert.ok(moved(photos[a].look, photos[b].look) > LONE, `a new scene between ${a} and ${b}`)
  const out = batches(photos)
  assert.ok(out.every((b) => b.length >= 2 && b.length <= 16), out.map((b) => b.length).join(' '))
  const sent = out.flat().map((p) => p.name)
  assert.ok(!sent.includes('DSC00004.ARW'), 'the lone shot')
  assert.ok(!sent.includes('DSC00025.ARW'), 'one that couldn’t be read')
  assert.equal(sent.length, 23)
  const where = (name) => out.findIndex((b) => b.some((p) => p.name === name))
  assert.equal(new Set(photos.slice(4, 14).map((p) => where(p.name))).size, 1, 'the first burst of 10 in one batch')
  assert.equal(new Set(photos.slice(14, 24).map((p) => where(p.name))).size, 1, 'the second in one batch')
  assert.deepEqual(batches(photos, 16).map((b) => b.map((p) => p.name)), out.map((b) => b.map((p) => p.name)), 'the same every time')
})

test('the same file twice is found by name and size', () => {
  const a = photo('DSC0001.ARW', null, { size: 10 })
  const b = photo('DSC0001.ARW', null, { size: 10 })
  const c = photo('DSC0001.ARW', null, { size: 11 })
  assert.deepEqual(sameFiles([a, b, c]), [[a, b]])
})
