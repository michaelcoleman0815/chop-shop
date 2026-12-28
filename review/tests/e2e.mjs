// The whole thing in a real browser: the media team sets up, adds a pastor, makes a review with photos and
// a video and sends it; the pastor opens their link on a phone, approves one, marks a spot and leaves a typed
// and a voice note; the team sees the answers and uploads a fixed version.
//
//   node tests/e2e.mjs [--shots <folder>]
//
// Needs Playwright's Chromium and ffmpeg (to make the test photos and video).

import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { fakeDrive, serviceAccount } from './fake-drive.mjs'
import { fakePush, fakePhone } from './fake-push.mjs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

// Playwright is installed where require() finds it, not as this folder's dependency, so ask require().
const { chromium, devices } = createRequire(import.meta.url)('playwright')

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const SHOTS = args.includes('--shots') ? resolve(args[args.indexOf('--shots') + 1]) : null
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'tlc-e2e-'))
const port = 4500 + Math.floor(Math.random() * 400)
const base = `http://localhost:${port}`

function fixtures() {
  const out = join(work, 'media')
  mkdirSync(out)
  const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a])
  // Two "photos": soft colour fields at camera size, one wide and one tall.
  ff('-f', 'lavfi', '-i', 'gradients=s=3000x2000:c0=0xf4c27a:c1=0x6c8fd6:c2=0xe6889a:n=3:seed=4', '-frames:v', '1', '-q:v', '3', join(out, 'choir.jpg'))
  ff('-f', 'lavfi', '-i', 'gradients=s=1800x2400:c0=0x7ec4a4:c1=0x3a4f8c:n=2:seed=9', '-frames:v', '1', '-q:v', '3', join(out, 'greeting-team.jpg'))
  // A 12-second video with sound.
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=12', '-f', 'lavfi', '-i', 'sine=f=440:d=12',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-c:a', 'aac', '-shortest', join(out, 'welcome-video.mp4'))
  // A Sunday's worth, scaled down: 30 photos named the way a camera names them.
  const sunday = join(out, 'sunday')
  mkdirSync(sunday)
  for (let k = 1; k <= 30; k++) {
    const colours = ['0xf4c27a', '0x6c8fd6', '0xe6889a', '0x7ec4a4', '0x3a4f8c', '0xd9a05b']
    ff('-f', 'lavfi', '-i', `gradients=s=1200x800:c0=${colours[k % 6]}:c1=${colours[(k + 2) % 6]}:n=2:seed=${k}`, '-frames:v', '1', '-q:v', '5', join(sunday, `IMG_${String(4100 + k)}.jpg`))
  }
  return out
}

// Whole pages, except where something sticks to the screen (the full-screen view, the finish bar): those are
// shot as the phone shows them.
const shot = async (page, name, { full = true } = {}) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: full })
}

const media = fixtures()

// A photographer's Drive folder, shared with the review page's service account.
const sa = serviceAccount()
const shotFile = (n) => readFileSync(join(media, 'sunday', `IMG_${4100 + n}.jpg`))
const driveItems = { folderBaptism1: { name: 'Baptism Sunday (from the photographer)', mimeType: 'application/vnd.google-apps.folder', shared: true } }
for (let n = 1; n <= 6; n++) {
  driveItems[`baptismPhoto0${n}`] = { name: `DSC_08${n}0.jpg`, mimeType: 'image/jpeg', parent: 'folderBaptism1', bytes: shotFile(n), thumb: shotFile(n), meta: { imageMediaMetadata: { width: 1200, height: 800 } } }
}
driveItems.baptismVideo01 = { name: 'DSC_0900.mp4', mimeType: 'video/mp4', parent: 'folderBaptism1', bytes: readFileSync(join(media, 'welcome-video.mp4')), thumb: readFileSync(join(media, 'choir.jpg')), meta: { videoMediaMetadata: { width: 1280, height: 720, durationMillis: '12000' } } }
const drive = await fakeDrive({ items: driveItems, publicKey: sa.publicKey, email: sa.email })

// Phones' push service, pretend: Dave's phone turns notifications on through it.
const push = await fakePush()
const davePhone = fakePhone(push, 'dave')

const server = spawn(process.execPath, [join(ROOT, 'scripts/serve.mjs'), '--port', String(port), '--data', join(work, 'data')], {
  env: {
    ...process.env,
    PUSH_ALLOW_LOCAL: '1',
    DRIVE_API: drive.url,
    GOOGLE_SERVICE_ACCOUNT: JSON.stringify({ type: 'service_account', client_email: sa.email, private_key: sa.privateKey, token_uri: `${drive.url}/token` })
  },
  stdio: ['ignore', 'pipe', 'inherit']
})
await new Promise((resolve) => server.stdout.once('data', resolve))

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
try {

  // ---------- The media team, on a computer ----------
  const desk = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 })
  const team = await desk.newPage()
  const errors = []
  team.on('pageerror', (e) => errors.push(`team: ${e.message}`))
  await team.goto(base)
  await team.getByRole('heading', { name: 'Set up TLC Media review' }).waitFor()
  await shot(team, '01-setup')
  await team.getByLabel('Setup code').fill('local')
  await team.getByLabel('Your name').fill('Sam Rivera')
  await team.getByLabel(/Your email/).fill('sam@example.org')
  await team.getByRole('button', { name: 'Set it up' }).click()
  await team.getByRole('heading', { name: 'You’re in.' }).waitFor()
  await team.getByRole('button', { name: 'Add the pastors' }).click()
  await team.getByRole('heading', { name: 'Settings' }).waitFor()

  await team.getByRole('button', { name: 'Add someone' }).click()
  await team.getByLabel('Name').fill('Pastor Dave Collins')
  await team.getByLabel('Mobile number').fill('(615) 555-0142')
  await team.getByRole('button', { name: 'Add them' }).click()
  await team.getByRole('heading', { name: 'Invite Pastor Dave?' }).waitFor()
  await team.getByRole('button', { name: 'Send invite' }).click()
  await team.getByRole('heading', { name: 'Invite Pastor Dave', exact: true }).waitFor()
  await shot(team, '02-link-by-hand')
  const sms = await team.getByRole('link', { name: 'Text from my phone' }).getAttribute('href')
  assert.match(sms, /^sms:6155550142\?&body=Hi%20Pastor%20Dave%2C%20you%E2%80%99re%20on%20TLC%20Media%20review/)
  await team.getByRole('button', { name: 'Done' }).click()

  await team.getByRole('button', { name: 'Add someone' }).click()
  await team.getByLabel('Name').fill('Pastor Ruth Okafor')
  await team.getByLabel(/Email/).fill('ruth@example.org')
  await team.getByRole('button', { name: 'Add them' }).click()
  await team.getByRole('button', { name: 'Cancel' }).click()
  await team.getByText('Pastor Ruth Okafor').waitFor()
  await shot(team, '03-people')

  // A review with two photos and a video.
  await team.getByRole('link', { name: 'Reviews', exact: true }).first().click()
  await team.getByRole('button', { name: 'New review' }).first().click()
  await team.getByLabel('What this review is called').fill('Sunday, December 7')
  await shot(team, '04-review-new')
  await team.locator('#pick').setInputFiles([join(media, 'choir.jpg'), join(media, 'greeting-team.jpg'), join(media, 'welcome-video.mp4')])
  await team.locator('a.item').nth(2).waitFor({ timeout: 30000 })
  // One step at a time: the photos, who should look, then the note and Send, which names who it goes to.
  await team.getByRole('heading', { name: '2 photos and 1 video' }).waitFor()
  await team.getByRole('button', { name: 'Next', exact: true }).click()
  await team.getByRole('heading', { name: 'Who should look?' }).waitFor()
  await shot(team, '04-review-people')
  await team.getByRole('button', { name: 'Next', exact: true }).click()
  await team.getByLabel(/A note for the pastors/).fill('These go on Instagram on Friday. Please check the children’s faces.')
  await team.waitForTimeout(800) // a second click left over from Next doesn't send
  await shot(team, '04-review-send')
  await team.getByRole('button', { name: 'Send to Pastor Dave and Pastor Ruth' }).click()
  await team.getByRole('heading', { name: 'Sent for review' }).waitFor()
  await shot(team, '05-sent')
  const daveSms = await team.locator('.tell', { hasText: 'Pastor Dave Collins' }).getByRole('link', { name: 'Text from my phone' }).getAttribute('href')
  const daveLink = decodeURIComponent(daveSms).match(/https?:\/\/\S+/)[0]
  assert.ok(daveLink.includes('/in/'))
  assert.ok(await team.locator('.tell', { hasText: 'Pastor Ruth Okafor' }).getByRole('link', { name: 'Email' }).count())
  await team.getByRole('button', { name: 'Done' }).click()
  const reviewUrl = team.url()

  // ---------- Pastor Dave, on his phone ----------
  const phone = await browser.newContext({ ...devices['iPhone 13'], permissions: ['microphone'] })
  // The phone's notifications, as a browser offers them: not asked yet, then allowed when he taps.
  await phone.addInitScript((sub) => {
    let perm = sessionStorage.getItem('perm') || 'default'
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => perm })
    const made = { endpoint: sub.endpoint, options: {}, toJSON: () => sub, unsubscribe: async () => true }
    PushManager.prototype.subscribe = async function () {
      perm = 'granted'
      sessionStorage.setItem('perm', perm)
      return made
    }
    PushManager.prototype.getSubscription = async function () {
      return perm === 'granted' ? made : null
    }
  }, davePhone.subscription)
  const dave = await phone.newPage()
  dave.on('pageerror', (e) => errors.push(`pastor: ${e.message}`))
  await dave.goto(daveLink.replace(/^https?:\/\/[^/]+/, base))
  // Notifications first: nothing else until they're on, then straight on to the review.
  await dave.getByRole('heading', { name: 'Turn on notifications' }).waitFor()
  assert.equal(await dave.locator('.one-count').count(), 0)
  await shot(dave, '06a-pastor-notifications')
  await dave.getByRole('button', { name: 'Turn on notifications' }).click()
  const at = (n, of = 3) => dave.locator('.one-count', { hasText: `${n} of ${of}` }).waitFor()
  await at(1)
  assert.deepEqual(davePhone.inbox().map((m) => m.title), ['Notifications are on'])
  await dave.locator('.frame img').waitFor()
  await dave.waitForFunction(() => document.querySelector('.frame img')?.complete)
  await shot(dave, '06-pastor-first-photo')

  // An answer goes on to the next one.
  await dave.getByRole('button', { name: 'Approve' }).click()
  await at(2)
  await dave.waitForFunction(() => document.querySelector('.frame img')?.complete)

  // Tapping the photo only zooms in, and again zooms out: no answer, no spot.
  const box = await dave.locator('.frame img').boundingBox()
  await dave.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.3)
  await dave.locator('.frame.zoomed').waitFor()
  await dave.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5)
  await dave.locator('.frame:not(.zoomed)').waitFor()
  assert.equal(await dave.getByText('Spot shown').count(), 0)

  // Change asks what should change, and Send waits for an answer; closing it leaves no answer.
  const change = dave.getByRole('button', { name: 'Change', exact: true })
  const sheet = dave.locator('dialog.why')
  const send = sheet.getByRole('button', { name: 'Send', exact: true })
  await change.click()
  await sheet.getByRole('heading', { name: 'What should change?' }).waitFor()
  assert.equal(await send.isDisabled(), true)
  await sheet.getByRole('button', { name: 'Close' }).click()
  await sheet.waitFor({ state: 'detached' })
  assert.equal(await change.getAttribute('aria-pressed'), 'false')
  await at(2)

  // Then for real: show the spot, and say what should change.
  await change.click()
  await sheet.getByRole('button', { name: 'Show the spot' }).click()
  await dave.locator('.one-tap').getByText('Tap the spot').waitFor()
  const layer = await dave.locator('.tap-layer').boundingBox()
  await dave.locator('.tap-layer').click({ position: { x: layer.width * 0.7, y: layer.height * 0.3 } })
  await sheet.getByText('Spot shown').waitFor()
  await sheet.getByRole('textbox', { name: 'What should change?' }).fill('Please crop out the boy on the right, his family asked us not to post him.')
  await shot(dave, '07-pastor-marks-a-spot')
  await send.click()
  await at(3)

  // Back to it, for a voice note too.
  await dave.locator('.one-count').click()
  await dave.getByRole('heading', { name: '1 to go' }).waitFor()
  await dave.getByRole('link', { name: 'Photo 2: change asked for' }).click()
  await dave.locator('.quote', { hasText: 'Please crop out the boy' }).waitFor()
  assert.equal(await change.getAttribute('aria-pressed'), 'true')
  await change.click()
  await sheet.getByRole('button', { name: /voice note/i }).click()
  await sheet.getByRole('button', { name: 'Stop' }).waitFor()
  await dave.waitForTimeout(1600)
  await shot(dave, '08-pastor-recording')
  await sheet.getByRole('button', { name: 'Stop' }).click()
  await send.click()
  await at(3)
  await dave.locator('video').waitFor()
  await dave.waitForFunction(() => document.querySelector('video')?.readyState >= 1)
  await shot(dave, '10-pastor-video')
  // The last answer finishes it.
  await dave.getByRole('button', { name: 'Approve' }).click()
  await dave.getByRole('heading', { name: 'Thank you, Pastor Dave' }).waitFor()
  await dave.getByText('2 approved, 1 change').waitFor()
  await shot(dave, '11-pastor-done')

  await dave.getByRole('link', { name: 'Done' }).click()
  await dave.getByText('Sunday, December 7').waitFor()
  await shot(dave, '12-pastor-home')

  // ---------- The team sees the answers ----------
  await team.goto(reviewUrl)
  // Each pastor's progress, in the bar; the next step is reminding whoever hasn't finished.
  await team.locator('.progress-chip', { hasText: 'Pastor Ruth' }).getByText('0 of 3').waitFor()
  await team.locator('.hero').getByRole('button', { name: 'Remind Pastor Ruth' }).waitFor()
  await shot(team, '13-team-answers')
  await team.goto(base)
  await team.getByText('Sunday, December 7').waitFor()
  await shot(team, '14-team-reviews')
  await team.goto(reviewUrl)
  await team.locator('a.item').nth(1).click()
  await team.getByText('Please crop out the boy on the right').waitFor()
  await team.waitForFunction(() => document.querySelector('.frame img')?.complete)
  assert.equal(await team.locator('.pin').count(), 1)
  await shot(team, '15-team-item-notes')

  // A fixed version: Dave is asked to look again.
  await team.locator('#replace').setInputFiles(join(media, 'choir.jpg'))
  await team.getByText('Version 2', { exact: true }).waitFor({ timeout: 30000 })
  await team.getByText('Earlier versions').waitFor()
  await dave.goto(base)
  await dave.getByText('2 of 3').waitFor()
  await shot(dave, '16-pastor-fixed-version-waiting')

  // ---------- A Sunday: 30 photos at once, answered one at a time ----------
  await team.goto(base)
  await team.getByRole('button', { name: 'New review' }).first().click()
  await team.getByLabel('What this review is called').fill('Sunday photos, December 14')
  const shots30 = Array.from({ length: 30 }, (_, k) => join(media, 'sunday', `IMG_${4101 + k}.jpg`))
  await team.locator('#pick').setInputFiles(shots30)
  await team.getByText(/Uploading: \d+ of 30/).waitFor()
  await shot(team, '20-team-bulk-uploading')
  await team.getByRole('heading', { name: '30 photos' }).waitFor({ timeout: 90000 })
  await team.locator('a.item').nth(29).waitFor()
  assert.deepEqual(await team.locator('a.item').evaluateAll((els) => els.slice(0, 3).map((e) => e.title)), ['IMG_4101', 'IMG_4102', 'IMG_4103'], 'camera order')
  await team.getByRole('button', { name: 'Next', exact: true }).click()
  await team.getByRole('button', { name: 'Pastor Ruth Okafor' }).click()
  await team.getByRole('button', { name: 'Next', exact: true }).click()
  await team.waitForTimeout(800)
  await team.getByRole('button', { name: 'Send to Pastor Dave' }).click()
  // Dave has notifications on, so he's told on his phone straight away, with nothing to text by hand.
  await team.locator('.tell', { hasText: 'Pastor Dave Collins' }).getByText('Notified').waitFor()
  assert.equal(await team.getByRole('link', { name: 'Text from my phone' }).count(), 0)
  assert.deepEqual(davePhone.inbox().at(-1), { key: davePhone.inbox()[0].key, title: 'Sunday photos, December 14', body: 'TLC Media has 30 photos ready for you to look at.', url: new URL(team.url()).pathname, tag: `review-${new URL(team.url()).pathname.split('/')[2]}` })
  await team.getByRole('button', { name: 'Done' }).click()
  const bulkUrl = team.url()

  await dave.goto(base)
  await dave.getByText('Sunday photos, December 14').click()
  await at(1, 30)
  await dave.waitForFunction(() => document.querySelector('.frame img')?.complete)
  await dave.waitForTimeout(800) // the photo decodes after it loads
  await shot(dave, '21-pastor-one', { full: false })

  // A finger swiping across the photo moves to the next one; it doesn't zoom in, and it isn't an answer.
  const swipe = async (from, to) => {
    const cdp = await dave.context().newCDPSession(dave)
    const box = await dave.locator('.frame img').boundingBox()
    const y = box.y + box.height / 2
    const x0 = box.x + box.width * from
    const x1 = box.x + box.width * to
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] })
    for (let k = 1; k <= 8; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * k) / 8, y }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
  }
  await swipe(0.8, 0.15)
  await at(2, 30)
  assert.equal(await dave.locator('.frame.zoomed').count(), 0)
  await swipe(0.15, 0.8)
  await at(1, 30)

  // Every photo: no to the third, with why; a change on the fourth; the rest approved.
  for (let n = 1; n <= 30; n++) {
    await at(n, 30)
    if (n === 3 || n === 4) {
      await dave.getByRole('button', { name: n === 3 ? 'No' : 'Change', exact: true }).click()
      await sheet.getByRole('textbox').fill(n === 3 ? 'His eyes are shut' : 'Too dark, can you brighten it?')
      if (n === 3) await shot(dave, '22-pastor-why', { full: false })
      await send.click()
    } else await dave.getByRole('button', { name: 'Approve' }).click()
    // Part way, all of them small: what's been said, and what's left.
    if (n === 6) {
      await at(7, 30)
      await dave.locator('.one-count').click()
      await dave.getByRole('heading', { name: '24 to go' }).waitFor()
      assert.equal(await dave.getByRole('link', { name: /: approved$/ }).count(), 4)
      await shot(dave, '23-pastor-all', { full: false })
      await dave.getByRole('button', { name: 'Look at the other 24' }).click()
    }
  }
  await dave.getByRole('heading', { name: 'Thank you, Pastor Dave' }).waitFor()
  await dave.getByText('28 approved, 1 change, 1 no').waitFor()
  await shot(dave, '24-pastor-bulk-done')

  await team.goto(bulkUrl)
  const word = (name) => team.locator('.sort').getByRole('button', { name })
  assert.equal(await word(/^Approved/).textContent(), 'Approved28')
  assert.equal(await word(/^Changes/).textContent(), 'Changes1')
  await word(/^No/).click()
  assert.equal(await team.locator('a.item').count(), 1)
  // The word is in the address, so a photo and back keeps it.
  assert.match(team.url(), /\?show=out$/)
  await team.locator('a.item').click()
  await team.getByText('His eyes are shut').waitFor()
  await team.keyboard.press('Escape')
  await team.locator('.sort').getByRole('button', { name: /^No/, pressed: true }).waitFor()
  await word(/^All/).click()
  // Everyone has answered: the next step is taking the approved ones.
  await team.locator('.hero').getByRole('button', { name: /Download 28/ }).waitFor()
  await shot(team, '25-team-bulk-answers')

  // Dave changes his mind after sending: the team sees the new answer.
  await dave.getByRole('link', { name: 'Photo 3: not approved' }).click()
  await dave.getByRole('button', { name: 'Approve' }).click()
  await dave.getByRole('heading', { name: 'Thank you, Pastor Dave' }).waitFor()
  await team.reload()
  await word(/^Approved/).waitFor()
  assert.equal(await word(/^Approved/).textContent(), 'Approved29')

  // ---------- Straight from the photographer's Google Drive folder ----------
  await team.goto(base)
  await team.getByRole('button', { name: 'New review' }).first().click()
  await team.getByLabel('What this review is called').fill('Baptism Sunday')
  await team.getByRole('button', { name: 'From Google Drive' }).click()
  await team.getByText(sa.email).waitFor()
  await team.getByLabel('The folder’s link').fill('https://drive.google.com/drive/folders/folderBaptism1?usp=sharing')
  await team.getByRole('button', { name: 'Look in the folder' }).click()
  await team.getByText(/^6 photos and 1 video, /).waitFor()
  await shot(team, '26-team-drive', { full: false })
  await team.getByRole('button', { name: 'Bring in all 7' }).click()
  await team.getByText('7 files brought in from Google Drive.').waitFor({ timeout: 60000 })
  await team.locator('a.item').nth(6).waitFor()
  assert.deepEqual(await team.locator('a.item').evaluateAll((els) => els.map((e) => e.title)), ['DSC_0810', 'DSC_0820', 'DSC_0830', 'DSC_0840', 'DSC_0850', 'DSC_0860', 'DSC_0900'])
  await team.waitForFunction(() => [...document.querySelectorAll('a.item img')].length === 7 && [...document.querySelectorAll('a.item img')].every((i) => i.complete && i.naturalWidth > 0))
  await shot(team, '27-team-drive-in')
  // Looking again says they're all here already.
  await team.getByRole('button', { name: 'From Google Drive' }).click()
  await team.getByLabel('The folder’s link').fill('folderBaptism1')
  await team.getByRole('button', { name: 'Look in the folder' }).click()
  await team.getByText('Everything in it is already in this review.').waitFor()
  await team.getByRole('button', { name: 'Close' }).click()

  // Signed out, even from an old link: just the sign-in page (here email isn't set up, so it says so).
  const stranger = await browser.newContext({ ...devices['iPhone 13'] })
  const nobody = await stranger.newPage()
  await nobody.goto(`${base}/in/not-a-real-link`)
  await nobody.getByRole('heading', { name: 'Sign in' }).waitFor()
  await nobody.getByText('Signing in isn’t switched on yet.').waitFor()
  assert.equal(await nobody.getByText(/link/i).count(), 0)
  await shot(nobody, '17-signed-out')

  // The pastor's phone at the widest text size iOS offers without accessibility sizes: nothing scrolls sideways.
  const wide = await dave.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
  assert.equal(wide, false, 'the pastor’s page scrolls sideways')

  assert.deepEqual(errors, [])
  console.log(`e2e: passed${SHOTS ? `, screenshots in ${SHOTS}` : ''}`)
} finally {
  await browser.close()
  server.kill()
  push.close()
  drive.close()
  rmSync(work, { recursive: true, force: true })
}
