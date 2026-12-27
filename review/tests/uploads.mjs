// Uploads on a bad connection, in Chromium: a Sunday's photos, videos, a big file in parts, an iPhone photo
// this browser can't read, and the files a folder hides, while a quarter of the parts fail, three finishes lose
// their answer on the way back, the connection drops for a few seconds, and the team leaves the page and comes
// back. Every file should arrive exactly once, with nothing to retry by hand.
//
//   node tests/uploads.mjs

import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'tlc-uploads-'))
const port = 4900 + Math.floor(Math.random() * 90)
const base = `http://localhost:${port}`

// The files: 40 camera-size photos, two short videos, a 50 MB "sermon" (seven parts), an iPhone HEIC photo
// (not really one, so this browser can't read it either), and an empty file and a .DS_Store that are left out.
const folder = join(work, 'sunday')
mkdirSync(folder)
const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a])
const colours = ['0xf4c27a', '0x6c8fd6', '0xe6889a', '0x7ec4a4', '0x3a4f8c', '0xd9a05b']
for (let k = 1; k <= 40; k++) {
  ff('-f', 'lavfi', '-i', `gradients=s=3000x2000:c0=${colours[k % 6]}:c1=${colours[(k + 2) % 6]}:n=2:seed=${k}`, '-frames:v', '1', '-q:v', '4', join(folder, `IMG_${4200 + k}.jpg`))
}
for (const name of ['clip-1.mp4', 'clip-2.mp4']) {
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', join(folder, name))
}
writeFileSync(join(folder, 'sermon.mov'), randomBytes(50 * 1024 * 1024))
writeFileSync(join(folder, 'IMG_0001.HEIC'), randomBytes(2 * 1024 * 1024))
writeFileSync(join(folder, 'empty.jpg'), '')
writeFileSync(join(folder, '.DS_Store'), randomBytes(4096))
const expected = 40 + 2 + 1 + 1

const server = spawn(process.execPath, [join(ROOT, 'scripts/serve.mjs'), '--port', String(port), '--data', join(work, 'data')], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise((resolve) => server.stdout.once('data', resolve))
const browser = await chromium.launch()
const errors = []
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } })
  const team = await ctx.newPage()
  team.on('pageerror', (e) => errors.push(e.message))
  await team.goto(base)
  await team.getByLabel('Setup code').fill('local')
  await team.getByLabel('Your name').fill('Sam Rivera')
  await team.getByLabel(/Your email/).fill('sam@example.org')
  await team.getByRole('button', { name: 'Set it up' }).click()
  await team.getByRole('button', { name: 'Add the pastors' }).click()
  await team.getByRole('link', { name: 'Reviews' }).click()
  await team.getByRole('button', { name: 'New review' }).click()
  await team.locator('#pick').waitFor({ state: 'attached' })
  const reviewUrl = team.url()

  // The bad connection.
  let parts = 0
  let failedParts = 0
  let lostFinishes = 0
  await ctx.route('**/api/uploads/*/part/*', async (route) => {
    parts++
    if (parts % 4 === 0) {
      failedParts++
      return route.abort('failed')
    }
    return route.continue()
  })
  await ctx.route('**/api/uploads/*/done', async (route) => {
    if (lostFinishes < 3) {
      lostFinishes++
      // The server finishes it, but the answer never arrives.
      await route.fetch()
      return route.abort('failed')
    }
    return route.continue()
  })

  const started = Date.now()
  const all = [...Array.from({ length: 40 }, (_, k) => `IMG_${4201 + k}.jpg`), 'clip-1.mp4', 'clip-2.mp4', 'sermon.mov', 'IMG_0001.HEIC', 'empty.jpg', '.DS_Store']
  await team.locator('#pick').setInputFiles(all.map((n) => join(folder, n)))
  await team.getByText(/Uploading: \d+ of 44/).waitFor()

  // The connection drops for four seconds.
  await team.waitForFunction(() => /Uploading: ([5-9]|\d\d) of 44/.test(document.body.innerText), null, { timeout: 120000 })
  await ctx.setOffline(true)
  await new Promise((r) => setTimeout(r, 4000))
  await ctx.setOffline(false)

  // The team goes to People and comes back while it carries on.
  await team.getByRole('link', { name: 'Settings' }).click()
  await team.getByRole('heading', { name: 'Settings' }).waitFor()
  await new Promise((r) => setTimeout(r, 1500))
  await team.goBack()
  await team.waitForURL(reviewUrl)

  // Everything arrives, once, with nothing to retry.
  const status = setInterval(async () => {
    const said = await team.locator('.rbar-line').innerText().catch(() => '')
    if (process.env.VERBOSE) console.log(`[${Math.round((Date.now() - started) / 1000)}s]`, said.replace(/\s+/g, ' ').slice(0, 120), '| parts', parts)
  }, 3000)
  const deadline = Date.now() + 240000
  let items = []
  for (;;) {
    const id = reviewUrl.split('/r/')[1]
    const data = await team.evaluate(async (rid) => (await fetch(`/api/requests/${rid}`)).json(), id)
    items = data.items
    const left = await team.evaluate(async (rid) => (await fetch(`/api/requests/${rid}`)).json().then((d) => d.uploads?.length ?? 0), id)
    if (items.length >= expected && !left) break
    if (Date.now() > deadline) break
    await new Promise((r) => setTimeout(r, 1000))
  }
  clearInterval(status)
  const names = items.map((i) => i.current.name).sort()
  const failedBox = await team.getByText(/didn’t upload/).count()
  const seconds = Math.round((Date.now() - started) / 1000)
  console.log({ seconds, items: items.length, expected, partsTried: parts, partsFailedOnPurpose: failedParts, finishesWithLostAnswers: lostFinishes, failedBox, errors })

  assert.equal(failedBox, 0, 'nothing left to retry by hand')
  assert.equal(items.length, expected, 'every file arrived')
  assert.equal(new Set(names).size, names.length, 'no file arrived twice')
  assert.ok(!names.includes('empty.jpg') && !names.includes('.DS_Store'), 'empty and hidden files are left out')
  const byName = Object.fromEntries(items.map((i) => [i.current.name, i.current]))
  assert.ok(byName['IMG_4201.jpg'].thumb && byName['IMG_4201.jpg'].view, 'photos have their small pictures')
  assert.equal(byName['IMG_4201.jpg'].width, 3000)
  assert.ok(byName['clip-1.mp4'].thumb, 'videos have a picture from the video')
  assert.equal(byName['sermon.mov'].size, 50 * 1024 * 1024, 'the big file arrived whole')
  assert.ok(byName['IMG_0001.HEIC'], 'a photo the browser can’t read still goes up')
  assert.deepEqual(items.slice(0, 3).map((i) => i.current.name), ['clip-1.mp4', 'clip-2.mp4', 'IMG_0001.HEIC'], 'in the order the camera named them')
  assert.deepEqual(errors, [])
  console.log('uploads: passed')
} finally {
  await browser.close()
  server.kill()
  rmSync(work, { recursive: true, force: true })
}
