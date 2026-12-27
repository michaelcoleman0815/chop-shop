// What the media team sees: every review and where it stands, a page per review to drop files in and send
// it, a page per photo or video with every answer and note, and the list of people.

import { h, icon, api, link, go, toast, problem, ago, plural, firstName, initial, kindWord, clock, size, fileUrl, dialog, confirmBox, copy, fill, menu } from './ui.js'
import { notifyCard } from './notify.js'
import { viewer, thumb, cover, whole, shape, sameShape, atWords } from './media.js'
import { upload, dropped, usable, keepAwake, patiently, kindOf, RAW, lookAt } from './upload.js'
import { findSets, bestOf, sameFiles, batches, measure as measurePhoto } from './dupes.js'
import { wall as photoWall } from './wall.js'
import { stepper } from './steps.js'
import { mightMakeCopies, makeCopy, tellNotMade, CantCopy } from './phone.js'
import { answeredMarks } from './pastor.js'

const STATUS = { draft: 'Not sent yet', waiting: 'With pastors', changes: 'Needs changes', out: 'Not approved', approved: 'Ready to post' }
const pill = (status) => h('span', { class: `pill pill-${status}` }, STATUS[status])

// When a review deletes itself (config.keepDays after it was sent, or started), in words: "in 11 days".
function goesIn(r, keepDays) {
  if (!keepDays) return null
  const from = Date.parse(r.sentAt || r.createdAt)
  const days = Math.max(0, Math.ceil((from + keepDays * 24 * 3600 * 1000 - Date.now()) / (24 * 3600 * 1000)))
  return { days, words: days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`, soon: days <= 3 }
}

// How far one pastor has got: their initial in a ring that fills as they answer, "12 of 60" or "Done", and how many
// need changes. The review page and the list both show it.
// "Done" only once they've sent their answers; everything answered but not sent yet still reads "60 of 60".
export const hasSent = (p) => Boolean(p.finished ?? p.finishedAt)
export function progressChip(p, total) {
  const done = total - p.waiting
  return h('span', { class: 'progress-chip', title: p.toldAt ? `Told ${ago(p.toldAt)}` : 'Not told yet' },
    h('span', { class: 'face', 'aria-hidden': 'true', dataset: { done: p.waiting || !hasSent(p) ? '' : '1' }, style: { '--part': `${total ? Math.round((done / total) * 100) : 0}%` } }, h('i', null, initial(p.name))),
    h('b', null, firstName(p.name)),
    h('span', { class: 'muted' }, p.waiting || !hasSent(p) ? `${done} of ${total}` : 'Done'),
    p.changes ? h('span', { class: 'mark-pill pill-changes', 'aria-label': plural(p.changes, 'needs changes', 'need changes') }, icon('pencil'), String(p.changes)) : null)
}

async function newReview() {
  try {
    const { id } = await api.post('/api/requests', {})
    go(`/r/${id}`)
  } catch (error) {
    problem(error)
  }
}

// ---------- Every review ----------

export async function teamHome(app, { archived = false } = {}) {
  const [{ requests, storage }, { people }] = await Promise.all([api.get(`/api/requests${archived ? '?archived=1' : ''}`), api.get('/api/people')])
  const goes = (r) => goesIn(r, storage?.keepDays)
  const pastors = people.filter((p) => p.role === 'pastor')
  const row = (r) => link(`/r/${r.id}`, { class: 'tile' },
    cover(r.thumbs, r.tall),
    h('div', { class: 'tile-body' },
      h('div', null,
        h('div', { class: 'rq-head' }, h('div', { class: 'rq-title' }, r.title || 'Untitled review'), pill(r.status)),
        // When it deletes itself is only worth a word once that's close.
        h('div', { class: 'rq-meta' }, h('span', { class: r.count ? 'not-phone' : null }, `${r.count ? r.things : 'Nothing added yet'} · `),
          h('span', { class: goes(r)?.soon ? 'not-phone' : null }, `${r.sentAt ? `sent ${ago(r.sentAt)}` : `started ${ago(r.createdAt)}`}`),
          goes(r)?.soon ? h('span', { class: 'goes-soon' }, h('span', { class: 'not-phone' }, ' · '), `deletes ${goes(r).words}`) : null)
      ),
      r.sentAt && r.reviewers.length ? h('div', { class: 'progress' }, r.reviewers.map((p) => progressChip(p, r.count))) : null
    )
  )
  // The ones waiting on the team first (ready to post, turned down, or changes asked for), then the ones with the pastors, then the
  // ones not sent yet; newest first in each. The word beside each title says which it is.
  const TURN = { approved: 0, changes: 0, out: 0, waiting: 1, draft: 2 }
  const list = archived ? requests : [...requests].sort((a, b) => TURN[a.status] - TURN[b.status])
  return h('main', { class: 'page wide stack-lg', id: 'main' },
    h('div', { class: 'page-head' },
      h('h1', null, archived ? 'Put away' : 'Reviews'),
      archived
        ? link('/', { class: 'btn btn-quiet' }, icon('left', 20), 'Open reviews')
        : h('button', { type: 'button', class: 'btn btn-primary btn-new', onclick: newReview }, icon('plus', 20), h('span', null, 'New review'))
    ),
    pastors.length ? null : h('div', { class: 'callout row-between' },
      h('p', null, 'Add your pastors first, so there’s someone to send reviews to.'),
      link('/settings', { class: 'btn btn-primary btn-small' }, icon('plus', 20), 'Add pastors')),
    requests.length
      ? h('div', { class: 'tiles' }, list.map(row))
      : h('div', { class: 'card' }, h('p', { class: 'lead' }, archived
        ? 'Nothing put away yet. When a review is finished, put it away from its page and it moves here.'
        : 'No reviews yet. Press New review, drop in the photos and videos, and send it to the pastors.')),
    archived ? null : notifyCard(app, { offer: true }),
    archived ? null : h('div', { class: 'foot-line' }, storage ? storageLine(storage) : null, link('/?archived=1', null, 'Reviews put away'))
  )
}

// How much of Cloudflare's free storage the photos and videos take, and that old reviews go by themselves.
function storageLine({ used, free, keepDays }) {
  const share = free ? used / free : 0
  const words = `${size(used)} of the free ${size(free)} used`
  // One quiet line while there's room; a box with a bar once it's filling up.
  if (share < 0.6) return h('span', null, `${words}${keepDays ? `. Reviews delete themselves after ${keepDays} days.` : '.'}`)
  return h('div', { class: `storage${share > 0.8 ? ' storage-full' : ''}` },
    h('b', { class: 'small' }, `Storage: ${words}`),
    h('div', { class: 'bar' }, h('i', { style: { width: `${Math.min(100, Math.round(share * 100))}%` } })),
    share > 0.8 ? h('p', { class: 'small' }, 'Nearly full. Past the free amount Cloudflare charges a little each month, so delete reviews you’ve finished with.') : null)
}

// ---------- Telling people ----------

export async function tellDialog(app, results, title) {
  const rows = results.map((x) => {
    const p = x.person
    if (x.sent || x.pushed) {
      const how = [x.sent === 'text' ? 'Texted' : x.sent === 'email' ? 'Emailed' : '', x.pushed ? 'notified' : ''].filter(Boolean).join(' and ')
      return h('div', { class: 'tell' }, h('div', { class: 'row-between' },
        h('b', null, p.name),
        h('span', { class: 'tell-done' }, icon('check', 18), how[0].toUpperCase() + how.slice(1))))
    }
    const box = h('textarea', { class: 'copy-box', readonly: true, 'aria-label': `The message for ${p.name}` })
    box.value = x.message
    return h('div', { class: 'tell' },
      h('b', null, p.name),
      h('div', { class: 'row' },
        x.sms ? h('a', { class: 'btn btn-primary btn-small', href: x.sms }, icon('message', 20), 'Text from my phone') : null,
        x.mailto ? h('a', { class: `btn ${x.sms ? 'btn-quiet' : 'btn-primary'} btn-small`, href: x.mailto }, icon('mail', 20), 'Email') : null,
        h('button', {
          type: 'button', class: 'btn btn-quiet btn-small',
          onclick: async () => toast((await copy(x.message)) ? 'Copied. Paste it into a text or an email.' : 'Couldn’t copy. Select the message below and copy it.')
        }, icon('copy', 20), 'Copy message')
      ),
      x.sms || x.mailto ? null : h('p', { class: 'hint' }, `There’s no phone number or email for ${firstName(p.name)}. Copy the message and send it the way you usually reach them.`),
      h('details', null, h('summary', { class: 'small muted' }, 'See the message'), box)
    )
  })
  const lead = results.every((x) => x.sent || x.pushed)
    ? 'Everyone has been told.'
    : 'Each person has their own link, so their answers come back with their name. On your phone, Text from my phone opens Messages with it written.'
  await dialog(title, h('div', { class: 'stack' }, h('p', { class: 'muted' }, lead), ...rows), { actions: [{ label: 'Done', primary: true }] })
}

// ---------- One review ----------

// Where an item stands across everyone asked: someone didn't approve it, someone wants changes, everyone
// approved it, some approved it and the rest haven't answered, or nobody has answered yet.
export function standing(item, reviewers) {
  const said = item.current.decisions
  if (said.some((d) => d.verdict === 'out')) return 'out'
  if (said.some((d) => d.verdict === 'changes')) return 'changes'
  if (reviewers.length && reviewers.every((p) => said.some((d) => d.by === p.id && d.verdict === 'approved'))) return 'fine'
  if (said.some((d) => d.verdict === 'approved')) return 'some'
  return 'waiting'
}

const SHOWS = [['all', 'All'], ['fine', 'Approved'], ['some', 'Partly approved'], ['out', 'Not approved'], ['changes', 'Needs changes'], ['waiting', 'Not answered yet']]
const SAVE_WORDS = { fine: 'approved', some: 'partly approved', out: 'not approved', changes: 'needs changes', waiting: 'not answered yet' }

// Saves the originals: into a folder the person picks where the browser can (Chrome and Edge on a computer),
// otherwise one download after another.
async function saveAll(items, onProgress) {
  const used = new Map()
  const unique = (name) => {
    const n = used.get(name) || 0
    used.set(name, n + 1)
    return n ? name.replace(/(\.[^.]*)?$/, ` (${n + 1})$1`) : name
  }
  if (window.showDirectoryPicker) {
    let dir
    try {
      dir = await window.showDirectoryPicker({ mode: 'readwrite' })
    } catch {
      return null
    }
    for (const [k, item] of items.entries()) {
      onProgress(k, items.length)
      const response = await fetch(fileUrl(item.current.id, 'original', true))
      if (!response.ok) throw new Error(`“${item.current.name}” didn’t download. The rest before it are saved.`)
      const handle = await dir.getFileHandle(unique(item.current.name), { create: true })
      await response.body.pipeTo(await handle.createWritable())
    }
    onProgress(items.length, items.length)
    return 'folder'
  }
  for (const [k, item] of items.entries()) {
    onProgress(k, items.length)
    const a = h('a', { href: fileUrl(item.current.id, 'original', true), download: unique(item.current.name), hidden: true })
    document.body.append(a)
    a.click()
    a.remove()
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  onProgress(items.length, items.length)
  return 'downloads'
}

// Each review's uploads: what's waiting, what's going, and how the last batch went. Kept here rather than on
// the review's page, so the uploads carry on (and their failures stay listed) while the team looks elsewhere.
const uploadsByReview = new Map()
// One review's copies for phones at a time, and none in a browser that can't make them.
const copies = { going: false, cant: null }
function uploadsFor(id) {
  if (!uploadsByReview.has(id)) {
    uploadsByReview.set(id, {
      queue: [], running: new Map(), batch: { total: 0, bytes: 0, done: 0, doneBytes: 0, failed: [] }, nextPosition: 1, page: null, tried: new Set(),
      // Videos just uploaded from this computer, by version, so their copies for phones are made from the file here.
      files: new Map(), copyTried: new Set(), copying: null, lastCopy: null,
      // Before it's sent: the step the team is on, the photos on their way in (wall.js), and the bursts to choose from.
      step: 1, tiles: [], choosing: null
    })
  }
  return uploadsByReview.get(id)
}

export async function teamRequest(app, id) {
  let [data, { people }] = await Promise.all([api.get(`/api/requests/${id}`), api.get('/api/people')])
  const root = h('main', { class: 'page wide review-page', id: 'main' })
  // The tab and the photo just looked at come from the address, so going back lands where you were.
  const query = new URLSearchParams(location.search)
  let show = SHOWS.some(([k]) => k === query.get('show')) ? query.get('show') : 'all'
  const returnTo = query.get('at')

  const reload = async () => {
    data = await api.get(`/api/requests/${id}`)
    render()
  }

  const title = h('input', { class: 'input-title', placeholder: 'What is this?', 'aria-label': 'What this review is called', maxlength: '120' })
  title.value = data.request.title
  const note = h('textarea', { class: 'textarea', id: 'team-note', rows: 3, maxlength: '2000',
    placeholder: 'For example: these go on Instagram on Friday. Please check the children’s faces.' })
  note.value = data.request.note
  for (const [el, field] of [[title, 'title'], [note, 'note']]) {
    let timer = null
    let saved = el.value
    const save = async () => {
      clearTimeout(timer)
      if (el.value === saved) return
      const value = el.value
      try {
        await api.patch(`/api/requests/${id}`, { [field]: value })
        saved = value
        data.request[field] = value.trim()
      } catch (error) {
        problem(error)
      }
    }
    el.addEventListener('input', () => {
      clearTimeout(timer)
      timer = setTimeout(save, 800)
    })
    el.addEventListener('blur', save)
  }

  // ---------- Uploading: a Sunday is a few hundred photos, three going up at a time ----------

  // The uploads belong to the review, not to this page: leaving and coming back finds them still going (or
  // what didn't make it), and this page only draws them.
  const up = uploadsFor(id)
  const { queue, running } = up
  up.nextPosition = Math.max(up.nextPosition, Math.max(0, ...data.items.map((i) => i.position || 0)) + 1)
  let reloading = null
  const busy = () => running.size + queue.length > 0
  // One line under the review's name says what's happening: files going up, RAW pictures being made, what's
  // missing before it can be sent, or how far each pastor has got.
  const line = h('div', { class: 'rbar-line', role: 'status' })

  // The grid catches up every couple of seconds while photos arrive, and once at the end.
  function soon() {
    if (reloading) return
    reloading = setTimeout(async () => {
      reloading = null
      try {
        await reload()
      } catch {
        // The next one, or the one at the end, catches up.
      }
    }, 2000)
  }

  // A job is a file dropped from this computer ({ file }) or one in Google Drive ({ drive: { id, name, size } }).
  const jobName = (job) => job.file?.name || job.drive.name
  const jobSize = (job) => job.file?.size ?? job.drive.size
  // The same file: the same name and size.
  const sameFile = (f) => `${f.name}|${f.size}`
  // In the order the camera took them: DSC08423 before DSC08424, IMG_9 before IMG_10.
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })

  // Runs `work` over `list`, `at` at a time, counting on `run` and drawing the line as it goes, until run's Stop.
  async function pool(list, at, run, work) {
    const out = new Array(list.length)
    let next = 0
    const one = async () => {
      while (next < list.length && !run.controller.signal.aborted) {
        const k = next++
        out[k] = await work(list[k], k)
        run.done += 1
        up.page?.drawProgress()
      }
    }
    await Promise.all(Array.from({ length: Math.min(at, list.length) }, one))
    return out
  }

  // A picture as base64, as Claude takes it.
  const base64 = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  const pause = (ms, signal) => new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
  })

  // Claude's sets: each photo with a look and a small picture (p.small), in the order shot, sent in batches of up
  // to 16, two batches at a time. Each set comes back with the one Claude would keep (set.keep) and why (set.why).
  // A batch Claude can't answer is kept whole. A key or account that doesn't work stops it all with that error.
  async function claudeSets(photos, run) {
    const files = sameFiles(photos)
    const extra = new Set(files.flatMap((same) => same.slice(1)))
    const list = batches(photos.filter((p) => p.small && !extra.has(p)))
    const sets = files.map((same) => Object.assign(same, { keep: bestOf(same), why: 'The same file, added twice' }))
    run.done = 0
    run.total = list.reduce((n, b) => n + b.length, 0)
    run.asking = true
    // One unlike the shots either side of it isn't a repeat of anything: it's through already.
    const asked = new Set(list.flat())
    for (const p of photos) mark(p, asked.has(p) ? 'seen' : 'ok')
    drawLine()
    let kept = 0
    let stop = null
    const one = async (batch) => {
      const photos = await Promise.all(batch.map(async (p) => ({ name: p.name, type: p.small.type || 'image/jpeg', data: await base64(p.small) })))
      for (let tries = 0; !run.controller.signal.aborted && !stop; tries++) {
        try {
          const answer = await api.post(`/api/requests/${id}/alike`, { photos })
          for (const s of answer.sets) sets.push(Object.assign(s.photos.map((k) => batch[k]), { keep: batch[s.keep], why: s.why }))
          if (answer.unsure) kept += batch.length
          return
        } catch (error) {
          if (['no-claude', 'claude-key', 'claude-credit', 'team-only', 'signed-out'].includes(error.code)) stop = error
          else if (tries >= 4) kept += batch.length
          // Busy, a dropped connection, or a moment's trouble: wait, longer each time, and ask again.
          else await pause(10000 * (tries + 1), run.controller.signal)
          if (stop || tries >= 4) return
        }
      }
    }
    let next = 0
    const worker = async () => {
      while (next < list.length && !run.controller.signal.aborted && !stop) {
        const batch = list[next++]
        for (const p of batch) mark(p, 'ask')
        up.page?.drawProgress()
        await one(batch)
        for (const p of batch) mark(p, 'ok')
        run.done += batch.length
        up.page?.drawProgress()
      }
    }
    await Promise.all([worker(), worker()])
    run.asking = false
    if (stop) throw stop
    if (kept && !run.controller.signal.aborted) toast(`Claude couldn’t look at ${plural(kept, 'photo')}, so they’re all kept.`)
    return sets
  }

  // A photo on its way in moves along: its tile on the wall says how far it's got.
  const mark = (thing, state) => {
    if (thing.tile) thing.tile.state = state
  }

  function queueUp(jobs, from) {
    for (const job of jobs) {
      job.tile ||= { state: 'wait', part: 0, picture: null }
      Object.assign(job.tile, { state: 'wait', part: 0 })
    }
    const here = new Set(up.tiles)
    up.tiles = [...up.tiles, ...jobs.map((j) => j.tile).filter((t) => !here.has(t))]
    if (!busy() || up.batch.stopped) up.batch = { total: 0, bytes: 0, done: 0, doneBytes: 0, failed: [], from }
    for (const job of jobs) {
      queue.push(job)
      up.batch.total += 1
      up.batch.bytes += jobSize(job)
    }
    drawUploading()
    renderFooter()
    while (running.size < 3 && queue.length) startNext()
  }

  // Files added one lot after another: a second drop waits while the first is looked through.
  function add(files) {
    up.adding = (up.adding || Promise.resolve()).then(() => addNow(files)).catch(problem)
  }

  async function addNow(files) {
    files = usable(files)
    if (!files.length) return toast('Those weren’t photos or videos.', { bad: true })
    // A file already in this review, or on its way up, isn't added again (same name and size): the same folder
    // dropped again after a stop carries on where it left off.
    const have = new Set([
      ...data.items.map((i) => sameFile(i.current)),
      ...queue.filter((j) => j.file).map((j) => sameFile(j.file)),
      ...[...running.values()].filter((e) => e.file).map((e) => sameFile(e.file))
    ])
    const fresh = files.filter((f) => !have.has(sameFile(f)))
    const already = files.length - fresh.length
    if (!fresh.length) return toast(already === 1 ? 'That one is already in this review.' : `All ${already} are already in this review.`)
    if (already) toast(`Left out ${plural(already, 'file')} already in this review.`)
    // Every one of them on the wall at once, before any has been looked at.
    const tiles = new Map(fresh.map((file) => [file, { state: 'new', part: 0, picture: null }]))
    up.tiles = [...up.tiles, ...tiles.values()]
    let going = null
    try {
      going = await leaveOutNear(fresh, tiles)
    } finally {
      const staying = new Set(going || [])
      const out = new Set(fresh.filter((f) => !staying.has(f)).map((f) => tiles.get(f)))
      up.tiles = up.tiles.filter((t) => !out.has(t))
      up.page?.drawUploading()
    }
    if (going?.length) queueUp(going.map((file) => ({ file, position: up.nextPosition++, tile: tiles.get(file) })), 'computer')
  }

  // Before photos go up: the near-identical ones among them (a burst of the same moment), and only the best of
  // each set sent, so they don't take storage. Skip on the line sends them all without looking.
  async function leaveOutNear(files, tiles) {
    const photos = files.filter((f) => kindOf(f) === 'photo').sort(byName)
    if (photos.length < 2) return files
    const run = { done: 0, total: photos.length, controller: new AbortController(), skip: true }
    up.scanning = run
    keepAwake(true)
    drawLine()
    let looked
    let sets = []
    let by = 'pixels'
    try {
      looked = await pool(photos, 3, run, async (file, k) => {
        const seen = await lookAt(file).catch(() => null)
        const tile = tiles.get(file)
        Object.assign(tile, { state: 'seen', picture: seen?.small || null })
        return { tile, id: k, file, name: file.name, size: file.size, raw: RAW.test(file.name), ...(seen || {}) }
      })
      if (!run.controller.signal.aborted && app.claude) {
        try {
          sets = await claudeSets(looked, run)
          by = 'claude'
        } catch (error) {
          toast(`${error.message} Only photos where nobody moved are compared.`, { bad: true })
        }
      }
    } finally {
      up.scanning = null
      if (!busy() && !up.copying) keepAwake(false)
      up.page?.drawUploading()
    }
    if (run.controller.signal.aborted) return files
    if (by === 'pixels') sets = findSets(looked)
    if (!sets.length) return files
    const urls = looked.filter((p) => p.small).map((p) => (p.url = URL.createObjectURL(p.small)))
    try {
      const out = await chooseFromSets(sets, { picture: (p) => p.url, total: files.length, by, here: true })
      if (!out) {
        toast('Nothing was uploaded.')
        return null
      }
      return files.filter((f) => !out.has(f))
    } finally {
      urls.forEach((u) => URL.revokeObjectURL(u))
    }
  }

  // Photos already in the review: the near-identical ones, found from their thumbnails and judged on their
  // screen-sized pictures, and all but the best of each set deleted.
  async function removeNear() {
    if (busy() || up.scanning) return toast('Wait till the files going up have finished.')
    const photos = data.items.filter((i) => i.kind === 'photo' && i.current.thumb).sort((a, b) => byName(a.current, b.current))
    if (photos.length < 2) return toast('There aren’t two photos to compare yet.')
    const run = { done: 0, total: photos.length, controller: new AbortController() }
    up.scanning = run
    drawLine()
    let sets = []
    let by = 'pixels'
    try {
      const blob = async (v, which) => {
        const r = await fetch(fileUrl(v.id, which))
        if (!r.ok) throw new Error(`The ${which} didn’t load (${r.status}).`)
        return r.blob()
      }
      const picture = async (v, which) => createImageBitmap(await blob(v, which))
      const looked = await pool(photos, 6, run, async (item) => {
        const v = item.current
        const out = { id: item.id, item, name: v.name, size: v.size, raw: RAW.test(v.name), pixels: (v.width || 0) * (v.height || 0) }
        try {
          // The thumbnail is kept for Claude to look at, when it's set up.
          const small = await blob(v, 'thumb')
          const bitmap = await createImageBitmap(small)
          out.look = measurePhoto(bitmap, bitmap.width, bitmap.height).look
          bitmap.close?.()
          if (app.claude) out.small = small
        } catch {
          // Left as it is.
        }
        return out
      })
      if (run.controller.signal.aborted) return
      if (!looked.some((p) => p.look)) throw new Error('The photos’ small pictures didn’t load, so they couldn’t be compared. Try again.')
      if (app.claude) {
        try {
          sets = await claudeSets(looked, run)
          by = 'claude'
        } catch (error) {
          toast(`${error.message} Only photos where nobody moved are compared.`, { bad: true })
        }
        if (run.controller.signal.aborted) return
      }
      if (by === 'pixels') {
        sets = findSets(looked)
        // How sharp each is, from its screen-sized picture: a thumbnail is too small to tell.
        const members = sets.flat()
        run.done = 0
        run.total = members.length
        run.judging = true
        drawLine()
        await pool(members, 6, run, async (p) => {
          try {
            const bitmap = await picture(p.item.current, p.item.current.view ? 'view' : 'thumb')
            p.sharp = measurePhoto(bitmap, bitmap.width, bitmap.height).sharp
            bitmap.close?.()
          } catch {
            p.sharp = 0
          }
        })
        if (run.controller.signal.aborted) return
      }
    } finally {
      up.scanning = null
      drawLine()
    }
    if (!sets.length) return toast(by === 'claude' ? 'Claude found no moment shot twice here.' : 'No near-identical photos here.')
    const out = await chooseFromSets(sets, { picture: (p) => fileUrl(p.item.current.id, 'thumb'), deleting: true, by })
    if (!out?.size) return
    const ids = [...out].map((p) => p.id)
    try {
      for (let k = 0; k < ids.length; k += 500) await api.post(`/api/requests/${id}/remove`, { items: ids.slice(k, k + 500) })
      toast(`Deleted ${plural(ids.length, 'photo')}.`)
    } catch (error) {
      problem(error)
    }
    await reload().catch(problem)
  }

  // The sets found, each with the one kept ringed. A tap on another photo keeps that one instead, and Keep all keeps
  // the whole set. `changed` runs after each tap.
  function setsToPick(sets, { picture, changed }) {
    const first = (s) => s.keep || bestOf(s)
    const kept = new Map(sets.map((s) => [s, new Set([first(s)])]))
    const el = h('div', { class: 'dupe-list' }, sets.map((s) => {
      const tiles = s.map((p) => {
        const tile = h('button', { type: 'button', class: 'dupe-tile', title: p.name, 'aria-label': `Keep ${p.name}`, onclick: () => {
          kept.set(s, new Set([p]))
          paint()
          changed()
        } }, h('img', { src: picture(p), alt: '', loading: 'lazy', decoding: 'async' }), h('span', { class: 'dupe-keep', 'aria-hidden': 'true' }, 'Keep'),
          h('span', { class: 'dupe-name' }, p.name))
        return { p, tile }
      })
      const all = h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => {
        kept.set(s, kept.get(s).size === s.length ? new Set([first(s)]) : new Set(s))
        paint()
        changed()
      } }, 'Keep all')
      const paint = () => {
        const keep = kept.get(s)
        for (const { p, tile } of tiles) tile.setAttribute('aria-pressed', String(keep.has(p)))
        all.setAttribute('aria-pressed', String(keep.size === s.length))
      }
      paint()
      return h('div', { class: 'dupe-set', style: { '--many': String(s.length) } },
        h('div', { class: 'dupe-head' }, h('span', { class: 'muted' }, `${s.length} alike`), all),
        s.why ? h('p', { class: 'dupe-why' }, s.why) : null,
        h('div', { class: 'dupe-row' }, tiles.map((t) => t.tile)))
    }))
    return { el, leftOut: () => sets.flatMap((s) => s.filter((p) => !kept.get(s).has(p))) }
  }

  // Resolves with the photos left out, or null when closed without choosing. Before a review is sent this is part of its
  // Photos step (`here`), and it waits there while the team gets on with the others; otherwise it's a box over the page.
  async function chooseFromSets(sets, { picture, total = 0, deleting = false, by = 'pixels', here = false }) {
    const title = by === 'claude' ? `${plural(sets.length, 'moment')} shot more than once` : `${plural(sets.length, 'set')} of near-identical photos`
    const sum = h('p', { class: 'dupe-sum' })
    const goLabel = h('span')
    const draw = () => {
      const out = picking.leftOut()
      const bytes = out.reduce((n, p) => n + (p.size || 0), 0)
      const answered = out.filter((p) => p.item?.current.decisions.length || p.item?.current.notes.length).length
      sum.textContent = out.length
        ? `${deleting ? 'Deletes' : 'Leaves out'} ${plural(out.length, 'photo')}, ${size(bytes)}.` +
          (answered ? ` ${answered === 1 ? 'One has' : `${answered} have`} pastors’ answers, which go too.` : '')
        : 'Every photo is kept.'
      goLabel.textContent = deleting ? `Delete ${plural(out.length, 'photo')}` : `Upload ${plural(total - out.length, 'file')}`
      if (up.choosing) up.page?.renderFooter()
    }
    const picking = setsToPick(sets, { picture, changed: draw })
    draw()
    const files = () => new Set(picking.leftOut().map((p) => (deleting ? p : p.file)))
    if (here && up.page?.inSteps()) {
      try {
        return await new Promise((resolve) => {
          up.choosing = {
            sum, list: picking.el, title: `Keep the best of ${plural(sets.length, 'moment')}`,
            label: () => goLabel.textContent, go: () => resolve(files()), all: () => resolve(new Set())
          }
          up.page.drawUploading()
        })
      } finally {
        up.choosing = null
      }
    }
    const extra = sets.reduce((n, s) => n + s.length - 1, 0)
    const goes = deleting ? 'stays' : 'goes up'
    const lead = by === 'claude'
      ? `Claude found ${plural(sets.length, 'moment')} shot more than once, ${plural(extra + sets.length, 'photo')} in all. The one it would keep from each is ringed and ${goes}; tap another to keep it instead.`
      : `${plural(extra + sets.length, 'photo')} are the same moment shot more than once, with nobody moving. The best of each is ringed and ${goes}; tap another to keep it instead.`
    const choice = await dialog(title, h('div', { class: 'dupe-sheet' },
      h('p', { class: 'lead' }, lead),
      sum,
      picking.el), {
      wide: true,
      actions: deleting
        ? [{ label: 'Cancel', value: null }, { label: goLabel, value: 'chosen', danger: true }]
        : [{ label: `Upload all ${total}`, value: 'all' }, { label: goLabel, value: 'chosen', primary: true }]
    })
    if (choice === 'all') return new Set()
    if (choice === 'chosen') return files()
    return null
  }

  function addFromDrive(list) {
    queueUp(list.map((drive) => ({ drive, position: up.nextPosition++ })), 'drive')
  }

  function startNext() {
    const job = queue.shift()
    if (!job) return
    keepAwake(true)
    const key = Math.random().toString(36).slice(2)
    const entry = { size: jobSize(job), file: job.file || null, fraction: 0, controller: new AbortController() }
    running.set(key, entry)
    mark(job, 'going')
    // From Drive, Google sends the file to the review's storage itself; the page only asks, three at a time.
    const going = job.file
      ? upload(id, job.file, {
        position: job.position,
        signal: entry.controller.signal,
        // A video, or a photo nothing was compared with, gets its picture on the wall as it's got ready.
        onPrepared: (info) => {
          if (info.thumb) job.tile.picture ||= info.thumb
        },
        onProgress: (fraction) => {
          entry.fraction = fraction
          job.tile.part = fraction
          up.page?.drawProgress()
        }
      })
      : patiently(() => api.post(`/api/requests/${id}/drive`, { fileId: job.drive.id, position: job.position }), entry.controller.signal)
    // What happens next is drawn on whichever page shows this review by then, if any.
    going
      .then((made) => {
        if (job.file && made?.versionId && kindOf(job.file) === 'video') up.files.set(made.versionId, job.file)
        up.batch.done += 1
        up.batch.doneBytes += jobSize(job)
        mark(job, 'done')
        if (!job.tile.picture && made?.versionId) pictureOf(job.tile, made.versionId)
        up.page?.soon()
      })
      .catch((error) => {
        mark(job, 'bad')
        if (!entry.controller.signal.aborted) up.batch.failed.push({ ...job, message: error.message })
      })
      .finally(() => {
        running.delete(key)
        if (queue.length) startNext()
        up.page?.drawUploading()
        if (!busy()) {
          if (!up.copying) keepAwake(false)
          if (up.page) up.page.finished()
          else settle()
          if (up.batch.stopped) toast(`Stopped: ${up.batch.done} of ${plural(up.batch.total, 'file')} ${up.batch.from === 'drive' ? 'brought in from Google Drive' : 'uploaded'}.`)
          // On the review itself the photos have just said so.
          else if (!up.batch.failed.length && up.batch.done && !up.page?.inSteps()) toast(`${plural(up.batch.done, 'file')} ${up.batch.from === 'drive' ? 'brought in from Google Drive' : 'uploaded'}.`)
        }
      })
  }

  // One brought in from Drive has its picture once it's here.
  async function pictureOf(tile, versionId) {
    const r = await fetch(fileUrl(versionId, 'thumb')).catch(() => null)
    if (!r?.ok || !r.headers.get('content-type')?.startsWith('image/')) return
    tile.picture = await r.blob()
    up.page?.drawProgress()
  }

  // What went up is in the review now, so it leaves the wall; a lot still being looked through stays.
  function settle() {
    up.tiles = up.tiles.filter((t) => ['new', 'seen', 'ask', 'ok'].includes(t.state))
  }

  // Nothing more starts, and the files going up stop where they are (the server drops their parts). The line
  // says it's stopping until the last of them has let go, which is a moment for a RAW photo being read.
  function stopAll() {
    queue.length = 0
    if (running.size) up.batch.stopped = true
    for (const entry of running.values()) entry.controller.abort()
    drawLine()
  }

  function retry() {
    const again = up.batch.failed.map(({ message, ...job }) => job)
    const from = up.batch.from
    up.batch.failed = []
    queueUp(again, from)
  }

  const drawRaw = () => drawLine()
  const drawUploading = () => drawLine()
  const drawCopies = () => drawLine()
  // A file's progress, many times a second: only the words and bar of the line showing it, nothing else.
  const drawProgress = () => {
    if (live && line.contains(live.bar)) drawLine({ progress: true })
    if (!data.request.sentAt) drawSteps()
  }

  // The line while files go up or videos are made smaller. Its words and bar change in place and are never made
  // again, so Stop stays the same button under the pointer: a button made again between pressing and letting go
  // never gets the click, and Stop on a 709-photo upload did nothing (2026-12-20).
  let live = null
  function liveLine(kind, words, more, fraction, stop, label = 'Stop') {
    if (live?.kind !== kind || !line.contains(live.bar)) {
      live = { kind, words: h('b'), more: h('span', { class: 'muted' }), bar: h('i') }
      fill(line, h('span', { class: 'line-text' }, live.words, live.more), h('span', { class: 'line-bar' }, live.bar),
        stop ? h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: stop }, label) : null)
    }
    live.words.textContent = words
    live.more.textContent = more
    live.bar.style.width = `${Math.round(fraction * 100)}%`
  }

  async function clearStalled() {
    const left = data.stalled || []
    data.stalled = []
    drawLine()
    await Promise.allSettled(left.map((u) => api.del(`/api/uploads/${u.id}`)))
  }

  // How much of what's going up has gone, by size: 0 to 1.
  function sentSoFar() {
    const moving = [...running.values()].filter((e) => !e.controller.signal.aborted).reduce((sum, e) => sum + e.fraction * e.size, 0)
    return { bytes: up.batch.doneBytes + moving, fraction: up.batch.bytes ? Math.min(1, (up.batch.doneBytes + moving) / up.batch.bytes) : 0 }
  }

  function drawLine({ progress = false } = {}) {
    const sent = Boolean(data.request.sentAt)
    if (!progress) {
      renderAction()
      if (!sent) drawStage()
    }
    const goes = goesIn(data.request, app.keepDays)
    const soon = goes?.soon ? h('span', { class: 'goes-soon' }, `Deletes itself ${goes.words}`) : null
    if (up.scanning) {
      const run = up.scanning
      const doing = run.asking ? 'Claude is comparing' : run.judging ? 'Seeing which is sharpest' : 'Looking for repeats'
      return liveLine(run.asking ? 'asking' : run.judging ? 'judging' : 'scanning', `${doing}: ${run.done} of ${run.total}`, '',
        run.total ? run.done / run.total : 0, () => run.controller.abort(), run.skip ? 'Skip' : 'Stop')
    }
    if (busy()) {
      const { bytes, fraction } = sentSoFar()
      if (up.batch.stopped) {
        return liveLine('stopping', `Stopping: ${up.batch.done} of ${up.batch.total} ${up.batch.from === 'drive' ? 'brought in' : 'uploaded'}`, '', fraction, null)
      }
      return liveLine('uploading', `${up.batch.from === 'drive' ? 'Bringing in from Google Drive' : 'Uploading'}: ${up.batch.done} of ${up.batch.total}`,
        ` · ${size(bytes)} of ${size(up.batch.bytes)}`, fraction, stopAll)
    }
    if (up.batch.failed.length) {
      const names = up.batch.failed.slice(0, 2).map(jobName).join(', ') + (up.batch.failed.length > 2 ? ` and ${up.batch.failed.length - 2} more` : '')
      return fill(line,
        h('span', { class: 'line-text line-bad' }, h('b', null, `${plural(up.batch.failed.length, 'file')} didn’t ${up.batch.from === 'drive' ? 'come in' : 'upload'}`), `: ${names}. ${up.batch.failed[0].message}`),
        h('button', { type: 'button', class: 'btn btn-primary btn-small', onclick: retry }, icon('refresh', 18), 'Try again'),
        h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => {
          up.batch.failed = []
          drawLine()
        } }, 'Never mind'))
    }
    // Uploads the server still has from a page closed while they went up: say so, so nothing is quietly missing.
    if (data.stalled?.length) {
      const n = data.stalled.length
      const names = data.stalled.slice(0, 2).map((u) => u.name).join(', ') + (n > 2 ? ` and ${n - 2} more` : '')
      return fill(line,
        h('span', { class: 'line-text line-bad' }, h('b', null, `${plural(n, 'file')} didn’t finish uploading`),
          `: ${names}. The page was closed while ${n === 1 ? 'it was' : 'they were'} going up. Add ${n === 1 ? 'it' : 'them'} again.`),
        h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: clearStalled }, 'Clear this'))
    }
    if (up.fixing) {
      const fix = up.fixing
      return fill(line,
        h('span', { class: 'line-text' }, h('b', null, `Making pictures for the RAW photos: ${fix.done} of ${fix.total}`)),
        h('span', { class: 'line-bar' }, h('i', { style: { width: `${Math.round((fix.done / fix.total) * 100)}%` } })))
    }
    const failedRaw = up.lastFix?.failed || []
    if (failedRaw.length && unpictured().length) {
      return fill(line,
        h('span', { class: 'line-text line-bad' }, h('b', null, `${plural(failedRaw.length, 'RAW photo')} didn’t get a picture.`),
          ' Pastors will see “can’t be shown” for ', failedRaw.length === 1 ? 'it' : 'them', ': delete ', failedRaw.length === 1 ? 'it' : 'them', ' from the review, or send anyway.'),
        h('details', { class: 'line-why' }, h('summary', null, 'Why'), h('p', { class: 'small' }, `${failedRaw[0].name}: ${failedRaw[0].why}`)))
    }
    if (filing && data.filing.total > data.filing.saved + data.filing.failed) {
      const { saved, total } = data.filing
      return liveLine('filing', `Saving to Google Drive: ${saved} of ${total}`, '', saved / total, null)
    }
    if (data.filing.failed && app.filing?.on) {
      return fill(line,
        h('span', { class: 'line-text line-bad' }, h('b', null, `${plural(data.filing.failed, 'file')} didn’t save to Drive`), `. ${data.filing.why || ''}`),
        h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => fileThem({ again: true }) }, icon('refresh', 18), 'Try again'))
    }
    if (up.copying) {
      const run = up.copying
      const fraction = Math.min(1, (run.done + run.fraction) / run.total)
      return liveLine('copying', `Making the videos smaller for phones: ${Math.min(run.done + 1, run.total)} of ${run.total}`,
        ` · ${Math.round(run.fraction * 100)}%`, fraction, () => up.copying?.controller.abort())
    }
    if (copies.cant && uncopied(true).length && !up.copyHush) {
      return fill(line,
        h('span', { class: 'line-text line-bad' }, h('b', null, 'This browser can’t make the videos smaller for phones.'),
          ' Pastors will play the full-size videos, which can stutter on a phone. Open this review in Chrome or Edge to make them.'),
        h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => {
          up.copyHush = true
          drawLine()
        } }, 'Never mind'))
    }
    // What the last round couldn't copy, while those videos are still here without a copy.
    const notCopied = (up.lastCopy?.failed || []).filter((f) => data.items.some((i) => i.current?.id === f.id && !i.current.phone))
    if (notCopied.length) {
      return fill(line,
        h('span', { class: 'line-text line-bad' }, h('b', null, `${plural(notCopied.length, 'video')} didn’t get ${notCopied.length === 1 ? 'its' : 'their'} copy for phones.`),
          ' Pastors will play the full-size ', notCopied.length === 1 ? 'video' : 'videos', ', which can stutter on a phone.',
          notCopied.some((f) => !f.final) ? ' It’s tried again the next time this review is open.' : ''),
        h('details', { class: 'line-why' }, h('summary', null, 'Why'), h('p', { class: 'small' }, `${notCopied[0].name}: ${notCopied[0].why}`)),
        h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => {
          up.lastCopy = null
          drawLine()
        } }, 'Never mind'))
    }
    // Before it's sent the steps say where it stands.
    if (!sent) return fill(line, soon)
    // Sent: each pastor, how far they've got.
    const total = data.items.length
    return fill(line,
      h('span', { class: 'progress' }, data.reviewers.map((p) => progressChip(p, total))),
      soon)
  }

  // "Pastor Dave", "Pastor Dave and Pastor Ruth", "Pastor Dave, Pastor Ruth and Zoe", or "4 people".
  function listWords(names) {
    const short = names.map((n) => firstName(n))
    if (short.length > 3) return `${short.length} people`
    return short.length > 1 ? `${short.slice(0, -1).join(', ')} and ${short.at(-1)}` : short[0] || ''
  }

  const warn = (event) => {
    if (!busy() && !up.copying && !up.scanning && !up.choosing) return
    event.preventDefault()
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', warn)

  const picker = h('input', { type: 'file', multiple: true, accept: 'image/*,video/*,.heic,.heif,.mov,.pdf,.arw,.cr2,.cr3,.nef,.dng,.raf,.orf,.rw2', class: 'visually-hidden', id: 'pick', onchange: () => {
    add([...picker.files])
    picker.value = ''
  } })
  const folder = h('input', { type: 'file', multiple: true, class: 'visually-hidden', id: 'pick-folder', onchange: () => {
    add([...folder.files])
    folder.value = ''
  } })
  folder.setAttribute('webkitdirectory', '')
  const canFolder = 'webkitdirectory' in folder
  const drop = h('div', { class: 'drop' },
    h('h2', { class: 'drop-title' }, h('span', { class: 'by-mouse' }, 'Drop your photos and videos here'), h('span', { class: 'by-touch' }, 'Add your photos and videos')),
    h('div', { class: 'drop-ways' },
      h('button', { type: 'button', class: 'btn btn-primary btn-tall', onclick: () => picker.click() }, 'Choose files'),
      canFolder ? h('button', { type: 'button', class: 'btn btn-quiet btn-tall by-mouse', onclick: () => folder.click() }, icon('folder', 20), 'Choose a folder') : null,
      h('button', { type: 'button', class: 'btn btn-quiet btn-tall', onclick: fromDrive }, icon('cloud', 20), 'Google Drive'))
  )

  // Paste the photographer's folder link, see what's in it, bring it in.
  function fromDrive() {
    // Not connected yet: say so, rather than hide the button and leave the team wondering where it went.
    if (!app.drive) {
      return dialog('Google Drive isn’t connected yet', h('div', { class: 'stack' },
        h('p', null, 'To bring in a Drive folder by its link, the review page needs a Google key. It’s free, and whoever set up the page adds it once in Cloudflare as GOOGLE_API_KEY (the README says how).'),
        h('p', { class: 'muted' }, 'Until then, download the folder from Drive and drag the photos in here.')),
      { actions: [{ label: 'OK', primary: true }] })
    }
    const dlg = h('dialog', { 'aria-labelledby': 'drive-title' })
    const input = h('input', { class: 'input', id: 'drive-link', type: 'text', inputmode: 'url', spellcheck: 'false', autocomplete: 'off', placeholder: 'https://drive.google.com/drive/folders/…' })
    const found = h('div', { class: 'stack', role: 'status' })
    const close = () => {
      if (dlg.open) dlg.close()
      dlg.remove()
    }
    const lookButton = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Look in the folder')
    async function look(link) {
      lookButton.disabled = true
      fill(found, h('p', { class: 'muted' }, 'Looking in the folder…'))
      try {
        const got = await api.post(`/api/requests/${id}/drive/look`, { link })
        const fresh = got.files.filter((f) => !f.already)
        const photos = fresh.filter((f) => f.kind === 'photo').length
        const videos = fresh.filter((f) => f.kind === 'video').length
        const pdfs = fresh.length - photos - videos
        const what = [photos && plural(photos, 'photo'), videos && plural(videos, 'video'), pdfs && plural(pdfs, 'PDF')].filter(Boolean).join(' and ')
        const here = got.files.length - fresh.length
        fill(found,
          h('div', { class: 'tell' },
            h('b', null, got.folder.name),
            h('p', null, fresh.length ? `${what}, ${size(fresh.reduce((sum, f) => sum + f.size, 0))}.` : got.files.length ? 'Everything in it is already in this review.' : 'There are no photos or videos in it.'),
            here && fresh.length ? h('p', { class: 'hint' }, `${plural(here, 'file')} already in this review ${here === 1 ? 'is' : 'are'} left out.`) : null,
            got.skipped ? h('p', { class: 'hint' }, `${plural(got.skipped, 'other file')}, not photos or videos, ${got.skipped === 1 ? 'is' : 'are'} left out.`) : null),
          got.folders.length ? h('div', { class: 'stack', style: { gap: '8px' } },
            h('p', { class: 'hint' }, got.folders.length === 1 ? 'There’s a folder inside it. Open that one instead?' : 'There are folders inside it. Open one of those instead?'),
            h('div', { class: 'chips' }, got.folders.map((f) => h('button', { type: 'button', class: 'chip', onclick: () => look(f.id) }, icon('folder', 18), f.name)))) : null,
          fresh.length ? h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: () => {
            close()
            addFromDrive(fresh)
          } }, icon('download', 20), `Bring in ${fresh.length === 1 ? 'the 1 file' : `all ${fresh.length}`}`) : null)
      } catch (error) {
        fill(found, h('p', { class: 'error-box' }, error.message))
      } finally {
        lookButton.disabled = false
      }
    }
    const email = app.drive.email
    dlg.append(h('form', { class: 'dialog-body', onsubmit: (event) => {
      event.preventDefault()
      look(input.value)
    } },
      h('h2', { id: 'drive-title' }, 'Bring in from Google Drive'),
      h('label', { class: 'field' }, h('span', null, 'The folder’s link'), input,
        h('span', { class: 'hint' }, email
          ? ['In Google Drive, share the folder with ', h('b', { style: { 'overflow-wrap': 'anywhere' } }, email), ' as a Viewer first, or set it to Anyone with the link. Sharing the folder each Sunday’s photos go into does it once for all of them.']
          : 'In Google Drive, set the folder to Anyone with the link can view first. Copy its link from Share.')),
      email ? h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: async () => toast((await copy(email)) ? 'Address copied. Paste it into Share in Google Drive.' : 'Select the address and copy it.') }, icon('copy', 18), 'Copy that address')) : null,
      h('div', { class: 'row' }, lookButton),
      found,
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn btn-quiet', onclick: close }, 'Close'))
    ))
    dlg.addEventListener('cancel', (event) => {
      event.preventDefault()
      close()
    })
    document.body.append(dlg)
    dlg.showModal()
    input.focus()
  }
  // Files dropped anywhere on the window go into this review.
  const overlay = h('div', { class: 'drop-overlay', hidden: true, 'aria-hidden': 'true' },
    h('div', null, icon('upload', 40), h('p', null, 'Drop to add them to this review')))
  let dragDepth = 0
  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files')
  const dragging = {
    dragenter: (event) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      dragDepth += 1
      overlay.hidden = false
    },
    dragover: (event) => {
      if (hasFiles(event)) event.preventDefault()
    },
    dragleave: (event) => {
      if (!hasFiles(event)) return
      // Leaving the window altogether (no element to go to) always takes the overlay down, even if the page
      // redrew under the pointer and an element never said it was left.
      dragDepth = event.relatedTarget ? Math.max(0, dragDepth - 1) : 0
      if (!dragDepth) overlay.hidden = true
    },
    drop: (event) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      dragDepth = 0
      overlay.hidden = true
      dropped(event.dataTransfer).then(add, problem)
    }
  }
  for (const [type, run] of Object.entries(dragging)) window.addEventListener(type, run)

  // ---------- The review bar: its name, where it stands, and the one thing to do next ----------

  const heading = h('h1', { class: 'rbar-title' })
  function drawTitle(editing = !data.request.title) {
    if (editing) {
      // Ready to type in the first time it's drawn, and never again by itself: the page is drawn again every couple of
      // seconds while photos go up, and the team may be typing the note by then.
      if (title.isConnected) return
      fill(heading, title)
      requestAnimationFrame(() => title.focus({ preventScroll: true }))
    } else {
      fill(heading, h('button', { type: 'button', class: 'title-button', title: 'Rename it', onclick: () => drawTitle(true) },
        title.value.trim() || data.request.title || 'Untitled review'))
    }
  }
  title.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      title.blur()
    } else if (event.key === 'Escape') {
      title.value = data.request.title
      title.blur()
    }
  })
  title.addEventListener('blur', () => setTimeout(() => {
    if (title.value.trim() && document.activeElement !== title) drawTitle(false)
  }, 0))

  const statusSlot = h('span', { class: 'rbar-status' })
  const actionSlot = h('div', { class: 'rbar-action' })
  // On a phone the next step sits at the bottom, in reach of a thumb, as the pastors' Send does.
  const dock = h('div', { class: 'rbar-dock' })
  const back = link(data.request.archivedAt ? '/?archived=1' : '/', { class: 'btn btn-quiet btn-icon rbar-back', 'aria-label': 'All reviews', title: 'All reviews' }, icon('left', 22))
  const more = menu('More for this review', menuItems)
  const steps = stepper(['Photos', 'People', 'Send'], goStep)
  const bar = h('header', { class: 'rbar' },
    h('div', { class: 'rbar-row' }, back, heading, statusSlot, actionSlot, more),
    steps.el,
    line)

  // ---------- Before it's sent: one step at a time ----------

  // Photos, then People, then Send, each with the page to itself and one button at the foot. Photos carry on going up
  // whichever step is showing, so nobody waits for them to pick who should look.
  const hasPhotos = () => data.items.length > 0 || up.tiles.length > 0 || busy()
  const canOpen = (n) => n === 1 || (hasPhotos() && (n === 2 || data.reviewers.length > 0))
  const stepNow = () => {
    while (up.step > 1 && !canOpen(up.step)) up.step -= 1
    return up.step
  }
  let shownAt = 0
  function goStep(n) {
    if (n === up.step || !canOpen(n)) return
    up.step = n
    shownAt = performance.now()
    drawLine()
    window.scrollTo(0, 0)
    // Read out from the top of the step, and the button at the foot keeps its place.
    body.querySelector('h2')?.focus({ preventScroll: true })
  }

  // What the page is showing: a step, and for Photos how far along it is.
  function viewNow() {
    const at = stepNow()
    if (at === 2) return 'people'
    if (at === 3) return 'send'
    if (up.choosing) return 'pick'
    if (up.tiles.length) return 'wall'
    return data.items.length ? 'grid' : 'empty'
  }

  // The photos on their way in. Before there are any, it's the empty frames they'll land in.
  let wall = null
  const wallStage = h('section', { class: 'intake' })
  const pickStage = h('section', { class: 'step-page pick-page' })
  const gridHead = h('div', { class: 'grid-head' })
  const gridStage = h('section', { class: 'step-page' })
  const sendHead = h('h2', { tabindex: '-1' })
  const sendPics = h('div', { class: 'send-pics', 'aria-hidden': 'true' })
  const sendWarn = h('p', { class: 'hint' })
  let showing = ''
  function drawStage() {
    const view = viewNow()
    root.dataset.view = view
    if (view === 'empty' || view === 'wall') {
      if (!wall) {
        wall = photoWall({ frames: 40 })
        wallStage.append(wall.el)
      }
      wall.show(up.tiles)
    }
    if (view !== showing || !body.firstChild) {
      showing = view
      if (view === 'empty') fill(body, wallStage)
      if (view === 'wall') fill(body, wallStage)
      if (view === 'pick') fill(body, fill(pickStage, h('div', { class: 'pick-head' }, h('div', null, h('h2', { tabindex: '-1' }, up.choosing.title), up.choosing.sum),
        h('button', { type: 'button', class: 'btn btn-quiet', onclick: up.choosing.all }, 'Keep every photo')), up.choosing.list))
      if (view === 'grid') fill(body, fill(gridStage, gridHead, items))
      if (view === 'people') fill(body, who)
      if (view === 'send') fill(body, sendStage)
      if (view === 'empty') wallStage.append(drop)
      else drop.remove()
      // What's going up says so over the photos themselves; from any other step it's Photos' own bar that fills.
      if (view === 'wall') wallStage.prepend(line)
      else bar.append(line)
      if (view === 'grid') renderItems()
      if (view === 'people') renderWho()
    }
    if (view === 'send') drawSend()
    drawSteps()
  }

  function drawSteps() {
    const at = stepNow()
    if (at === 1 && up.tiles.length) wall?.show(up.tiles)
    const going = busy() && !up.scanning
    const { fraction } = going ? sentSoFar() : { fraction: 0 }
    const working = busy() || up.scanning || up.choosing || up.tiles.length > 0
    // Said on the other steps only: on this one the photos are there to see, and Send says it in full.
    const percent = (part) => `${Math.floor(part * 100)}%`
    const more = at !== 2 ? '' : up.scanning ? percent(up.scanning.done / (up.scanning.total || 1)) : up.choosing ? 'Pick the best' : going ? percent(fraction) : ''
    steps.draw(at, [
      { open: true, done: data.items.length > 0 && !working, part: working ? fraction : data.items.length ? 1 : 0, more, needs: at > 1 && Boolean(up.choosing) },
      { open: canOpen(2), done: at > 2 && data.reviewers.length > 0 },
      { open: canOpen(3), done: false }
    ])
    // Over the photos, and for anything that went wrong, the line shows; otherwise the steps have said it.
    line.hidden = !line.firstChild || (at !== 1 && Boolean(line.querySelector('.line-bar')) && !up.fixing && !up.copying)
    if (at === 3) sendHead.textContent = !working ? data.request.things
      : up.scanning ? `Comparing the photos: ${up.scanning.done} of ${up.scanning.total}` : up.choosing ? 'Some photos to pick from first'
        : `Uploading: ${up.batch.done} of ${up.batch.total}`
  }

  let picsShown = ''
  function drawSend() {
    // Four from across the review, as its cover will be.
    const pics = data.items.map((i) => i.current).filter((v) => v.thumb)
    const four = pics.length > 4 ? [0, 1, 2, 3].map((k) => pics[Math.floor((k * (pics.length - 1)) / 3)]) : pics
    if (picsShown !== String(four.map((v) => v.id))) {
      picsShown = String(four.map((v) => v.id))
      fill(sendPics, four.map((v) => h('img', { src: fileUrl(v.id, 'thumb'), alt: '', decoding: 'async' })))
    }
    const missing = unpictured().filter((v) => up.tried.has(v.id)).length
    const copying = up.copying ? up.copying.total - up.copying.done : 0
    sendWarn.textContent = [
      missing ? `${plural(missing, 'RAW photo')} didn’t get a picture, so pastors will see “can’t be shown” for ${missing === 1 ? 'it' : 'them'}.` : '',
      copying ? `${copying === 1 ? 'One video is' : `${copying} videos are`} still being made smaller for phones. Keep this page open till it’s done.` : ''
    ].filter(Boolean).join(' ')
    sendWarn.hidden = !sendWarn.textContent
  }

  // The same as the list's (server/app.js status()): nothing may go out, changes asked for, then anyone still looking, then ready.
  function statusOf() {
    if (!data.request.sentAt) return 'draft'
    if (!data.items.length || !data.reviewers.length) return 'waiting'
    if (data.items.every((i) => i.current.decisions.some((d) => d.verdict === 'out'))) return 'out'
    if (data.reviewers.some((p) => p.changes)) return 'changes'
    if (data.reviewers.some((p) => p.waiting > 0 || !hasSent(p))) return 'waiting'
    return 'approved'
  }

  // The one thing to do next: add photos, send it, remind whoever hasn't finished, or take the cleared ones.
  function nextStep() {
    const sent = Boolean(data.request.sentAt)
    if (!sent) {
      const view = viewNow()
      if (view === 'empty') return null
      if (view === 'pick') return { label: up.choosing.label(), icon: 'upload', run: up.choosing.go }
      if (up.step < 3) return { label: 'Next', disabled: !canOpen(up.step + 1), run: () => goStep(up.step + 1) }
      if (up.choosing) return { label: 'Pick the best photos', run: () => goStep(1) }
      const holding = Boolean(picked) || busy() || Boolean(up.fixing) || Boolean(up.scanning) || untried().length > 0 || !data.items.length
      return {
        label: `Send to ${listWords(data.reviewers.map((p) => p.name))}`,
        icon: 'send', disabled: holding || sending, run: sendReview
      }
    }
    const waiting = data.reviewers.filter((p) => p.waiting || !hasSent(p))
    if (waiting.length) {
      return { label: waiting.length === 1 ? `Remind ${firstName(waiting[0].name)}` : `Remind the ${waiting.length}`, icon: 'send', quiet: true, run: () => sendTo(waiting.map((p) => p.id), 'Reminders') }
    }
    const cleared = groupsOf().fine
    // With Drive connected they file themselves: the next step is to open the folder.
    if (cleared.length && app.filing?.on) {
      if (data.filing.url) return { label: 'Open in Drive', icon: 'folder', href: data.filing.url }
      if (!data.filing.total) return { label: `Save ${cleared.length} to Drive`, icon: 'cloud', run: () => fileThem({ include: true }) }
      return null
    }
    if (cleared.length) return { label: `Download ${cleared.length} approved`, icon: 'download', run: () => save(cleared) }
    return null
  }

  // What's approved going to Drive, a few at a time, with how far it's got in the line under the name.
  let filing = false
  let left = false
  async function fileThem(ask = {}) {
    if (filing) return
    filing = true
    let idle = 0
    try {
      while (!left && idle < 6) {
        const step = await api.post(`/api/requests/${id}/filing`, ask)
        ask = {}
        data.filing = step.filing
        drawLine()
        if (!step.more || data.filing.saved + data.filing.failed >= data.filing.total) break
        idle = step.did ? 0 : idle + 1
        if (!step.did) await new Promise((resolve) => setTimeout(resolve, 4000))
      }
    } catch (error) {
      problem(error)
    } finally {
      filing = false
      if (!left) drawLine()
    }
  }

  // Its button is changed in place while it stays the same kind of button: photos finishing one after another redraw it
  // many times a minute, and a button made again between pressing and letting go never gets the click.
  let action = { kind: '', step: null, buttons: [] }
  function renderAction() {
    const sent = Boolean(data.request.sentAt)
    if (sent) fill(statusSlot, pill(statusOf()))
    const step = nextStep()
    const kind = step ? [step.icon, step.quiet, step.href].join('|') : ''
    if (kind !== action.kind || !step) {
      const make = () => step?.href ? h('a', { class: 'btn btn-primary', href: step.href, target: '_blank', rel: 'noopener noreferrer' }, icon(step.icon, 20), h('span')) : step ? h('button', {
        type: 'button', class: `btn ${step.quiet ? 'btn-quiet' : 'btn-primary'}`, onclick: () => action.step.run()
      }, step.icon ? icon(step.icon, 20) : null, h('span')) : null
      action = { kind, step, buttons: step ? [make(), make()] : [] }
      fill(actionSlot, action.buttons[0])
      fill(dock, action.buttons[1])
    }
    action.step = step
    for (const b of action.buttons) {
      if (b.lastChild.textContent !== step.label) b.lastChild.textContent = step.label
      if (!step.href) b.disabled = Boolean(step.disabled)
    }
    dock.hidden = !step
  }

  // The Send step has said what goes and to whom, so Send sends. A second click left over from Next doesn't.
  let sending = false
  async function sendReview() {
    if (sending || performance.now() - shownAt < 700) return
    sending = true
    renderAction()
    try {
      await saving
      if (picked) return
      await sendTo(null, 'Sent for review', { anyway: unpictured().length > 0, to: data.reviewers.map((p) => p.id) })
    } finally {
      sending = false
      renderAction()
    }
  }

  // The less frequent things, behind ⋯.
  function menuItems() {
    const sent = Boolean(data.request.sentAt)
    const goes = goesIn(data.request, app.keepDays)
    const day = goes && new Date(Date.parse(data.request.sentAt || data.request.createdAt) + app.keepDays * 24 * 3600 * 1000)
      .toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
    const list = [
      { label: 'Add photos and videos', icon: 'upload', run: () => picker.click() },
      canFolder ? { label: 'Add a whole folder', icon: 'folder', run: () => folder.click() } : null,
      { label: 'From Google Drive', icon: 'cloud', run: fromDrive },
      '-',
      sent ? { label: data.request.note ? 'Your note to the pastors' : 'Add a note for the pastors', icon: 'message', run: editNote } : null,
      sent ? { label: 'Ask someone else', icon: 'people', run: askSomeoneElse } : null,
      data.reviewing ? { label: 'Review it yourself', icon: 'eye', run: () => go(`/review/${id}`) } : null,
      // With several, Download sits beside the tabs and follows them.
      sent && data.items.length === 1 ? { label: 'Download it', icon: 'download', run: () => save(data.items) } : null,
      data.items.filter((i) => i.kind === 'photo').length > 1 ? { label: 'Delete near-identical photos', icon: 'trash', run: () => removeNear().catch(problem) } : null,
      '-',
      sent ? { label: data.request.archivedAt ? 'Bring back' : 'Put away', icon: 'archive', run: putAway } : null,
      { label: 'Delete this review', icon: 'trash', danger: true, run: deleteReview },
      goes ? { note: `Deletes itself ${goes.words === 'today' || goes.words === 'tomorrow' ? goes.words : `on ${day}`}, to keep storage free.` } : null
    ].filter(Boolean)
    // No rule at the start or end, nor two together.
    return list.filter((item, k) => item !== '-' || (k > 0 && k < list.length - 1 && list[k - 1] !== '-' && !list[k + 1]?.note))
  }

  async function putAway() {
    try {
      await api.patch(`/api/requests/${id}`, { archived: !data.request.archivedAt })
      toast(data.request.archivedAt ? 'Brought back to the open reviews.' : 'Put away. Pastors won’t see it in their list any more.')
      if (data.request.archivedAt) go(`/r/${id}`, { replace: true })
      else go('/')
    } catch (error) {
      problem(error)
    }
  }

  async function deleteReview() {
    const name = data.request.title ? `“${data.request.title}”` : 'this review'
    const what = data.items.length ? `${data.request.things}, and every answer and note, go with it. ` : 'There’s nothing in it yet. '
    if (!(await confirmBox(`Delete ${name}?`, `${what}This can’t be undone.`, 'Delete it', { danger: true }))) return
    try {
      stopAll()
      await api.del(`/api/requests/${id}`)
      toast(`Deleted ${name}.`)
      go('/')
    } catch (error) {
      problem(error)
    }
  }

  // The note pastors see at the top of the review, once it's sent: changed here, in a box of its own.
  async function editNote() {
    const box = h('textarea', { class: 'textarea', rows: 4, maxlength: '2000', 'aria-label': 'The note for the pastors' })
    box.value = data.request.note
    setTimeout(() => box.focus(), 50)
    await dialog(data.request.note ? 'Your note to the pastors' : 'A note for the pastors', h('div', { class: 'stack' },
      box, h('p', { class: 'hint' }, 'They see it at the top of the review, the next time they open it.')), {
      actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, run: async () => {
        await api.patch(`/api/requests/${id}`, { note: box.value })
        data.request.note = box.value.trim()
        note.value = data.request.note
        drawBody()
      } }]
    })
  }

  async function askSomeoneElse() {
    const asked = new Set(data.reviewers.map((p) => p.id))
    const choices = people.filter((p) => !asked.has(p.id))
    if (!choices.length) return toast('Everyone in Settings is asked already.')
    const pick = await dialog('Ask someone else', h('p', { class: 'muted' }, 'They get their own link to this review.'), {
      actions: [...choices.map((p) => ({ label: p.name, value: p.id })), { label: 'Cancel' }]
    })
    const p = choices.find((x) => x.id === pick)
    if (!p) return
    try {
      await api.patch(`/api/requests/${id}`, { reviewers: [...asked, p.id] })
      await reload()
      if (await confirmBox(`Tell ${firstName(p.name)} now?`, `${p.name} is asked too. Send them their link to this review?`, 'Send it')) {
        await sendTo([p.id], `${firstName(p.name)}’s link`)
      }
    } catch (error) {
      problem(error)
    }
  }

  // ---------- What's in it ----------

  const who = h('section', { class: 'step-page step-narrow' })
  const sendStage = h('section', { class: 'step-page step-narrow' }, sendPics, sendHead, sendWarn,
    h('div', { class: 'stack send-note' }, h('label', { class: 'label', for: 'team-note' }, 'A note for the pastors'), note))
  const tabs = h('div', { class: 'tabs-row' })
  const saveStatus = h('span', { class: 'muted small', role: 'status' })
  const items = h('div', { class: 'items' })
  const body = h('div', { class: 'stack-lg review-body' })

  const groupsOf = () => {
    const groups = { all: data.items, fine: [], some: [], out: [], changes: [], waiting: [] }
    for (const item of data.items) groups[standing(item, data.reviewers)].push(item)
    return groups
  }
  const showQuery = () => (show !== 'all' ? `?show=${show}` : '')

  function card(item, compact) {
    const v = item.current
    const said = v.decisions
    const good = said.filter((d) => d.verdict === 'approved').length
    const changes = said.filter((d) => d.verdict === 'changes').length
    const out = said.filter((d) => d.verdict === 'out').length
    const open = v.notes.filter((n) => !n.done).length
    // Still to answer: the people asked now. Someone removed from the list keeps their answers but isn't waited on.
    const waiting = data.reviewers.filter((p) => !said.some((d) => d.by === p.id)).length
    const sent = Boolean(data.request.sentAt)
    // Small tiles show each answer as a count, and say who gave it when the pointer rests on it.
    const everyone = standing(item, data.reviewers) === 'fine'
    const whoSaid = (verdict) => said.filter((d) => d.verdict === verdict)
      .map((d) => firstName(data.reviewers.find((p) => p.id === d.by)?.name || '') || 'someone no longer asked').join(', ')
    const marks = !sent
      ? h('span', { class: 'muted small' }, `${kindWord(item.kind)} · ${size(v.size || 0)}`)
      : compact
        ? h('div', { class: 'marks' },
          good ? h('span', { class: 'mark-pill pill-approved', title: everyone ? 'Approved by everyone asked' : `Approved by ${whoSaid('approved')}` },
            icon('check'), everyone ? null : String(good), h('span', { class: 'visually-hidden' }, everyone ? 'Approved by everyone' : ` approved, by ${whoSaid('approved')}`)) : null,
          out ? h('span', { class: 'mark-pill pill-out', title: `Not approved by ${whoSaid('out')}` }, icon('x'), String(out), h('span', { class: 'visually-hidden' }, ` not approved, by ${whoSaid('out')}`)) : null,
          changes ? h('span', { class: 'mark-pill pill-changes', title: `Changes asked for by ${whoSaid('changes')}` }, icon('pencil'), String(changes), h('span', { class: 'visually-hidden' }, ` need changes, asked by ${whoSaid('changes')}`)) : null,
          // A change asked for always comes with a note, so the note only shows on its own.
          open && !changes ? h('span', { class: 'mark-pill pill-waiting' }, icon('message'), String(open), h('span', { class: 'visually-hidden' }, ` ${open === 1 ? 'note' : 'notes'}`)) : null)
        : h('div', { class: 'marks' },
          answeredMarks({ approved: good, changes, out }),
          waiting > 0 ? h('span', { class: 'mark-pill pill-draft' }, icon('clock'), `${waiting} to go`) : null,
          open ? h('span', { class: 'mark-pill pill-waiting' }, icon('message'), plural(open, 'note')) : null)
    return link(`/r/${id}/i/${item.id}${showQuery()}`, { class: 'item', id: `tile-${item.id}`, style: { '--shape': shape(v, item.kind) } },
      // Its screen-sized picture on a big tile; the small one is enough for a grid of hundreds.
      h('div', { class: 'item-pic' }, compact || !v.thumb ? thumb(v, item.kind, '') : whole(fileUrl(v.id, v.view ? 'view' : 'thumb'), { small: fileUrl(v.id, 'thumb') }),
        item.kind === 'video' && v.duration ? h('span', { class: 'tag' }, clock(v.duration)) : v.number > 1 ? h('span', { class: 'tag' }, `Version ${v.number}`) : null),
      h('div', { class: 'item-body' }, h('div', { class: 'item-name', title: v.name }, v.name), marks))
  }

  function renderItems() {
    const sent = Boolean(data.request.sentAt)
    const compact = data.items.length > 24
    const groups = groupsOf()
    if (show !== 'all' && !groups[show].length) {
      show = 'all'
      if (location.pathname === `/r/${id}` && location.search.includes('show=')) history.replaceState(null, '', `/r/${id}`)
    }
    const list = groups[show]
    if (!sent) {
      fill(gridHead, h('h2', { tabindex: '-1' }, data.request.things),
        h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => picker.click() }, icon('plus', 20), 'Add more'))
    }
    // Tabs by answer, once pastors have it: each says how many, and the download follows the tab.
    if (sent && data.items.length > 1) {
      tabs.hidden = false
      fill(tabs,
        h('div', { class: 'filters', role: 'group', 'aria-label': 'Show' },
          SHOWS.filter(([k]) => k === 'all' || groups[k].length).map(([k, label]) => h('button', {
            type: 'button', 'aria-pressed': String(show === k), onclick: () => {
              show = k
              history.replaceState(null, '', `/r/${id}${showQuery()}`)
              renderItems()
            }
          }, label, h('b', null, String(groups[k].length))))),
        h('div', { class: 'row tabs-save' }, saveStatus,
          h('button', {
            type: 'button', class: 'btn btn-quiet btn-small', onclick: () => save(list),
            'aria-label': show === 'all' ? `Download all ${list.length}` : `Download these ${list.length}`
          }, icon('download', 18), show === 'all' ? `Download all ${list.length}` : `Download these ${list.length}`)))
    } else {
      tabs.hidden = true
    }
    items.className = compact ? 'items compact' : 'items'
    // A handful of clips that are all one shape get tiles of that shape, so a vertical clip shows whole.
    const one = compact ? '' : sameShape(data.items)
    items.style.setProperty('--tile', one)
    items.classList.toggle('tall', Boolean(one) && one < 0.8)
    fill(items, list.map((item) => card(item, compact)))
  }

  async function save(list) {
    try {
      const how = await saveAll(list, (k, n) => fill(saveStatus, k < n ? `Saving ${k + 1} of ${n}…` : ''))
      if (how === 'folder') toast(`Saved ${plural(list.length, 'file')} in the folder you picked.`)
      if (how === 'downloads') toast(`${plural(list.length, 'download')} started. If the browser asks whether to allow several, say yes.`)
    } catch (error) {
      fill(saveStatus)
      problem(error)
    }
  }

  // Before it's sent: who should look, picked from the people in Settings, pastors first. A tap shows at once and is
  // saved behind it, one save after another, so two quick taps both count. Send waits for the last of them, and a
  // save that fails puts back who the server still has.
  let picked = null
  let kept = []
  let saving = Promise.resolve()
  function renderWho() {
    const chosen = picked || new Set(data.reviewers.map((p) => p.id))
    const order = [...people].sort((a, b) => (a.role === 'team') - (b.role === 'team'))
    const tap = (p) => {
      if (!picked) kept = data.reviewers
      picked = new Set(chosen)
      if (!picked.delete(p.id)) picked.add(p.id)
      const wanted = picked
      data.reviewers = people.filter((x) => wanted.has(x.id))
      renderWho()
      drawLine()
      saving = saving.then(async () => {
        if (wanted !== picked) return
        try {
          await api.patch(`/api/requests/${id}`, { reviewers: [...wanted] })
          kept = people.filter((x) => wanted.has(x.id))
        } catch (error) {
          problem(error)
        }
        if (wanted !== picked) return
        picked = null
        data.reviewers = kept
        renderWho()
        renderAction()
        await reload().catch(problem)
      })
    }
    const focused = document.activeElement?.dataset?.person
    fill(who,
      h('h2', { tabindex: '-1' }, 'Who should look?'),
      h('div', { class: 'who' }, order.map((p) => h('button', {
        type: 'button', class: 'who-one', 'aria-pressed': String(chosen.has(p.id)), dataset: { person: p.id }, onclick: () => tap(p)
      }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, initial(p.name)),
        h('span', { class: 'who-name' }, p.name, p.role === 'team' ? h('span', { class: 'muted small' }, 'Team') : null),
        h('span', { class: 'who-tick', 'aria-hidden': 'true' }, icon('check', 16)))),
      link('/settings', { class: 'who-one who-add' }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, icon('plus', 20)), h('span', { class: 'who-name' }, people.length > 1 ? 'Someone new' : 'Add your pastors'))))
    if (focused) who.querySelector(`[data-person="${focused}"]`)?.focus({ preventScroll: true })
  }

  // `to` is who the page says it goes to: the server sends it only if that's still who it has.
  async function sendTo(only, heading, { anyway = false, to } = {}) {
    try {
      const result = await api.post(`/api/requests/${id}/send`, { only, auto: app.can.text || app.can.email, anyway, to })
      await reload()
      await tellDialog(app, result.results, heading)
    } catch (error) {
      problem(error)
      if (error.code === 'people-changed') await reload().catch(() => {})
    }
  }

  // RAW photos still without their pictures, and those this page hasn't tried to make them for yet.
  const unpictured = () => data.items.map((i) => i.current).filter((v) => v && RAW.test(v.name) && (!v.view || !v.thumb))
  const untried = () => unpictured().filter((v) => !up.tried.has(v.id))
  // Videos still without their copy for phones (and not given up on), and of those, the ones this page hasn't tried.
  const uncopied = (all = false) => data.items.filter((i) => i.kind === 'video').map((i) => i.current)
    .filter((v) => v && !v.phone && !v.phoneWhy && (all || !up.copyTried.has(v.id)))
  const renderFooter = () => renderAction()

  // Sent: just the photos; the note and adding more are in ⋯ (and files can still be dropped anywhere).
  function drawBody() {
    showing = ''
    wall?.stop()
    wall = null
    bar.append(line)
    line.hidden = false
    fill(body, h('section', { class: 'stack photos' }, h('h2', { class: 'visually-hidden' }, 'Photos and videos'), data.items.length ? null : drop, items))
  }

  function render() {
    const sent = Boolean(data.request.sentAt)
    root.classList.toggle('draft', !sent)
    steps.el.hidden = sent
    statusSlot.hidden = !sent
    bar.querySelector('.rbar-back').setAttribute('href', data.request.archivedAt ? '/?archived=1' : '/')
    if (document.activeElement !== title) drawTitle()
    // Someone just tapped, and not saved yet, stays as tapped.
    if (picked) data.reviewers = people.filter((p) => picked.has(p.id))
    if (sent) drawBody()
    drawLine()
    if (sent || showing === 'grid') renderItems()
    if (!sent) tabs.hidden = true
    if (!sent && showing === 'people') renderWho()
  }

  root.append(bar, tabs, body, dock, overlay, picker, folder)
  render()
  // The tabs stick just under the bar, however tall it is.
  const measure = new ResizeObserver(() => {
    root.style.setProperty('--rbar-h', `${bar.offsetHeight}px`)
    root.style.setProperty('--dock-h', `${dock.offsetHeight}px`)
  })
  measure.observe(bar)
  measure.observe(dock)
  // Approved ones still on their way to Drive: this page carries on with them.
  if (app.filing?.on && data.filing.total > data.filing.saved + data.filing.failed) fileThem()
  // Back from a photo: the grid where it was.
  if (returnTo) {
    requestAnimationFrame(() => {
      const tile = document.getElementById(`tile-${returnTo}`)
      tile?.scrollIntoView({ block: 'center' })
      tile?.focus({ preventScroll: true })
      history.replaceState(null, '', `/r/${id}${showQuery()}`)
    })
  }
  const page = {
    drawRaw,
    // Catch up with what's new, without starting anything else.
    refresh: () => reload().catch(() => {}),
    drawUploading,
    drawCopies,
    drawProgress,
    inSteps: () => !data.request.sentAt,
    soon,
    renderFooter,
    // After uploads, or pictures made: catch up, make pictures for any RAW photo that came without one, and the
    // copies for phones of any video without one.
    finished: () => {
      clearTimeout(reloading)
      reloading = null
      reload().catch(problem).then(() => {
        settle()
        drawLine()
        makeCopies()
        return fixRawPictures()
      }).catch(problem)
    }
  }
  up.page = page
  drawUploading()
  drawRaw()
  fixRawPictures()
  makeCopies()

  // Copies of the videos for phones, made here one at a time (phone.js), from the file on this computer when it was
  // just uploaded and from storage otherwise. It waits for uploads to finish, carries on if the team looks elsewhere
  // in the page, and a video it couldn't copy is left for next time, or for good if this browser can't read it.
  async function makeCopies() {
    if (up.copying || busy() || copies.going || copies.cant || !mightMakeCopies()) return
    const todo = uncopied()
    if (!todo.length) return
    copies.going = true
    const run = { done: 0, total: todo.length, fraction: 0, made: 0, failed: [], controller: new AbortController() }
    up.copying = run
    keepAwake(true)
    up.page?.drawCopies()
    try {
      for (const v of todo) {
        if (run.controller.signal.aborted) break
        up.copyTried.add(v.id)
        run.fraction = 0
        try {
          await makeCopy(v, {
            file: up.files.get(v.id),
            signal: run.controller.signal,
            // Drawn again only when the percentage shown changes.
            onProgress: (fraction) => {
              const shown = Math.round(run.fraction * 100)
              run.fraction = fraction
              if (Math.round(fraction * 100) !== shown) up.page?.drawProgress()
            }
          })
          up.files.delete(v.id)
          run.made += 1
        } catch (error) {
          if (run.controller.signal.aborted) break
          if (error instanceof CantCopy && error.browser) {
            copies.cant = error.message
            break
          }
          if (error instanceof CantCopy) tellNotMade(v, error)
          run.failed.push({ id: v.id, name: v.name, why: error.message, final: Boolean(error.final) })
        }
        run.done += 1
        up.page?.drawCopies()
      }
    } finally {
      copies.going = false
      up.copying = null
      up.lastCopy = run
      if (!busy()) keepAwake(false)
      if (run.made) toast(`Made ${run.made === 1 ? 'a video' : `${run.made} videos`} smaller for phones.`)
      up.page?.drawCopies()
      up.page?.refresh()
    }
  }

  // RAW photos without pictures (sent up before the server made them): the server makes them, a few per request,
  // while this asks for the next few and shows them as they come. It carries on if the team looks elsewhere in the
  // page, and the server finishes any left over by itself.
  async function fixRawPictures() {
    if (up.fixing) return
    const todo = untried()
    if (!todo.length) return
    up.fixing = { done: 0, total: todo.length, failed: [] }
    const fix = up.fixing
    up.page?.drawRaw()
    const skip = []
    try {
      for (;;) {
        const res = await api.post(`/api/requests/${id}/raw-pictures`, { skip })
        for (const vid of res.made) {
          up.tried.add(vid)
          fix.done += 1
        }
        for (const f of res.failed) {
          up.tried.add(f.id)
          skip.push(f.id)
          fix.failed.push({ name: f.name, why: f.why })
          fix.done += 1
        }
        fix.done = Math.min(fix.done, fix.total)
        up.page?.drawRaw()
        if (res.made.length) up.page?.refresh()
        if (!res.left || (!res.made.length && !res.failed.length)) break
      }
    } catch (error) {
      fix.failed.push({ name: 'The rest', why: error.message })
    }
    for (const v of todo) up.tried.add(v.id)
    up.fixing = null
    up.lastFix = fix
    const made = fix.done - fix.failed.length
    if (made > 0) toast(`Made the pictures for ${plural(made, 'RAW photo')}.`)
    up.page?.drawRaw()
    up.page?.refresh()
  }


  return {
    el: root,
    // Leaving the page lets uploads in progress finish; the beforeunload warning covers closing the tab.
    stop: () => {
      left = true
      if (up.page === page) up.page = null
      clearTimeout(reloading)
      for (const [type, run] of Object.entries(dragging)) window.removeEventListener(type, run)
      measure.disconnect()
      wall?.stop()
      if (!busy() && !up.copying && !up.scanning && !up.choosing) window.removeEventListener('beforeunload', warn)
    }
  }
}

// ---------- One photo or video ----------

function noteCard(n, number, { seek, onChange }) {
  const done = h('button', {
    type: 'button', class: 'btn btn-quiet btn-small', 'aria-pressed': String(n.done),
    onclick: async () => {
      try {
        await api.patch(`/api/notes/${n.id}`, { done: !n.done })
        n.done = !n.done
        onChange()
      } catch (error) {
        problem(error)
      }
    }
  }, icon('check', 18), n.done ? 'Done' : 'Mark as done')
  return h('article', { class: `note${n.done ? ' done' : ''}`, dataset: { id: n.id } },
    h('span', { class: 'avatar', 'aria-hidden': 'true' }, initial(n.by.name)),
    h('div', { class: 'note-body' },
      h('div', { class: 'note-head' },
        h('b', null, n.by.name),
        h('span', { class: 'muted small' }, ago(n.at)),
        n.x !== null && n.x !== undefined ? h('span', { class: 'badge-pin', title: 'Where on the picture' }, String(number)) : null,
        n.t !== null && n.t !== undefined && seek ? h('button', { type: 'button', class: 'at', onclick: () => seek(n.t) }, icon('clock', 15), atWords(n.t)) : null
      ),
      n.text ? h('p', { class: 'said' }, n.text) : null,
      n.voice ? h('audio', { controls: true, preload: 'none', src: `/api/notes/${n.id}/voice` }) : null,
      onChange ? h('div', { class: 'note-actions' }, done) : null
    )
  )
}

export async function teamItem(app, id, itemId) {
  const data = await api.get(`/api/requests/${id}`)
  const item = data.items.find((i) => i.id === itemId)
  // The tab it was opened from: Previous and Next go through that, and Back returns to it, at this photo.
  const asked = new URLSearchParams(location.search).get('show')
  const show = SHOWS.some(([k]) => k === asked) ? asked : 'all'
  const showQuery = show !== 'all' ? `?show=${show}` : ''
  const backTo = `/r/${id}?${show !== 'all' ? `show=${show}&` : ''}at=${itemId}`
  const back = link(backTo, { class: 'back' }, icon('left', 20), data.request.title || 'This review')
  if (!item) return h('main', { class: 'page stack', id: 'main' }, link(`/r/${id}${showQuery}`, { class: 'back' }, icon('left', 20), data.request.title || 'This review'), h('h1', null, 'Not here any more'), h('p', { class: 'lead' }, 'This photo or video was taken out of the review.'))
  const v = item.current
  const set = show === 'all' ? data.items : data.items.filter((i) => i === item || standing(i, data.reviewers) === show)
  const at = set.indexOf(item)
  const before = set[at - 1]
  const after = set[at + 1]
  const which = { all: '', fine: ' approved', some: ' partly approved', out: ' not approved', changes: ' needing changes', waiting: ' not answered yet' }[show]
  // Both buttons always in the same place, so clicking Next again and again lands on Next.
  const step = (to, label, iconName, trailing) => to
    ? link(`/r/${id}/i/${to.id}${showQuery}`, { class: 'btn btn-quiet btn-small' }, trailing ? null : icon(iconName, 18), h('span', null, label), trailing ? icon(iconName, 18) : null)
    : h('button', { type: 'button', class: 'btn btn-quiet btn-small', disabled: true }, trailing ? null : icon(iconName, 18), h('span', null, label), trailing ? icon(iconName, 18) : null)
  const nav = set.length > 1 ? h('div', { class: 'item-nav' },
    step(before, 'Previous', 'left', false),
    step(after, 'Next', 'right', true),
    h('span', { class: 'muted small', style: { 'align-self': 'center' } }, `${at + 1} of ${set.length}${which}`)) : null
  const keys = (event) => {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return
    if (/^(INPUT|TEXTAREA|SELECT|VIDEO|AUDIO)$/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable) return
    if (event.target?.closest?.('video, audio')) return
    if (document.querySelector('dialog[open]')) return
    if (event.key === 'ArrowLeft' && before) go(`/r/${id}/i/${before.id}${showQuery}`)
    else if (event.key === 'ArrowRight' && after) go(`/r/${id}/i/${after.id}${showQuery}`)
    else if (event.key === 'Escape') go(backTo)
    else return
    event.preventDefault()
  }
  document.addEventListener('keydown', keys)
  const view = viewer(item, { maxHeight: 0.7, onPin: (p) => light(p.id) })
  const numbered = v.notes.map((n, k) => ({ ...n, n: k + 1 }))
  view.setPins(numbered.map((n) => ({ id: n.id, x: n.x, y: n.y, t: n.t, n: n.n })))
  const notes = h('div', { class: 'notes' })
  const drawNotes = () => fill(notes, ...(numbered.length
    ? numbered.map((n) => noteCard(n, n.n, { seek: item.kind === 'video' ? (t) => view.seek(t) : null, onChange: drawNotes }))
    : [h('p', { class: 'muted' }, data.request.sentAt ? 'No notes on this one yet.' : 'Notes will show here once you send the review.')]))
  function light(noteId) {
    view.light(noteId)
    for (const el of notes.querySelectorAll('.note')) el.classList.toggle('lit', el.dataset.id === noteId)
    notes.querySelector(`[data-id="${noteId}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
  drawNotes()

  const answers = data.reviewers.map((p) => {
    const d = v.decisions.find((x) => x.by === p.id)
    const look = d && { approved: ['approved', 'check', 'Approved'], changes: ['changes', 'pencil', 'Needs changes'], out: ['out', 'x', 'Not approved'] }[d.verdict]
    return h('div', { class: 'reviewer-row' }, h('b', null, p.name), look
      ? h('span', { class: `pill pill-${look[0]}` }, icon(look[1], 15), look[2])
      : h('span', { class: 'pill pill-draft' }, 'Hasn’t answered'))
  })

  const progress = h('div', { class: 'stack', hidden: true, style: { gap: '8px' } })
  const replace = h('input', { type: 'file', accept: 'image/*,video/*,.heic,.heif,.mov,.pdf,.arw,.cr2,.cr3,.nef,.dng,.raf,.orf,.rw2', class: 'visually-hidden', id: 'replace', onchange: async () => {
    const file = replace.files[0]
    replace.value = ''
    if (!file) return
    const bar = h('i')
    const label = h('span', { class: 'muted small' }, 'Getting it ready')
    progress.hidden = false
    fill(progress, h('b', null, file.name), h('div', { class: 'bar' }, bar), label)
    try {
      await upload(id, file, {
        itemId: item.id,
        onProgress: (fraction, word) => {
          bar.style.setProperty('width', `${Math.round(fraction * 100)}%`)
          label.textContent = word === 'Uploading' ? `${Math.round(fraction * 100)}% of ${size(file.size)}` : word
        }
      })
      toast('The fixed version is up. Everyone asked will look at it again.')
      go(location.pathname + location.search, { replace: true })
    } catch (error) {
      progress.hidden = true
      problem(error)
    }
  } })

  const earlier = item.earlier.map((old) => h('details', { class: 'earlier' },
    h('summary', null, `Version ${old.number}: ${old.name} · ${plural(old.notes.length, 'note')}`),
    h('div', { class: 'stack' },
      old.thumb ? h('img', { src: fileUrl(old.id, 'thumb'), alt: `Version ${old.number}`, style: { 'border-radius': '12px', 'max-height': '220px', width: 'auto' } }) : null,
      h('div', { class: 'marks' }, answeredMarks({
        approved: old.decisions.filter((d) => d.verdict === 'approved').length,
        changes: old.decisions.filter((d) => d.verdict === 'changes').length
      })),
      h('div', { class: 'notes' }, old.notes.map((n, k) => noteCard(n, k + 1, {}))),
      h('a', { class: 'small', href: fileUrl(old.id, 'original', true) }, `Download version ${old.number}`)
    )
  ))

  return {
    el: h('main', { class: 'page wide item-page', id: 'main' },
      h('div', { class: 'item-head' },
        h('div', { class: 'item-title' },
          back,
          h('h1', { class: 'h-small', style: { 'overflow-wrap': 'anywhere' } }, v.name),
          h('div', { class: 'row' },
            v.number > 1 ? h('span', { class: 'pill pill-waiting' }, `Version ${v.number}`) : null,
            h('span', { class: 'muted small not-phone' }, [kindWord(item.kind), v.width && v.height ? `${v.width} × ${v.height}` : null, v.duration ? clock(v.duration) : null, size(v.size || 0)].filter(Boolean).join(' · ')))),
        nav
      ),
      h('div', { class: `split${shape(v, item.kind) < 0.8 ? ' tall' : ''}` },
        h('div', { class: 'stack' },
          view.el,
          h('div', { class: 'row' },
            h('label', { class: `btn ${['changes', 'out'].includes(standing(item, data.reviewers)) ? 'btn-primary' : 'btn-quiet'}`, for: 'replace' }, icon('refresh', 20), 'Upload a fixed version'),
            replace,
            h('a', { class: 'btn btn-quiet', href: fileUrl(v.id, 'original', true) }, icon('download', 20), 'Download'),
            h('button', { type: 'button', class: 'btn btn-plain', onclick: async () => {
              if (!(await confirmBox('Take this out of the review?', 'It’s deleted, with its answers and notes.', 'Take it out', { danger: true }))) return
              try {
                await api.del(`/api/items/${item.id}`)
                go(after ? `/r/${id}/i/${after.id}${showQuery}` : `/r/${id}${showQuery}`)
              } catch (error) {
                problem(error)
              }
            } }, icon('trash', 20), 'Take it out')
          ),
          progress,
          earlier.length ? h('section', { class: 'stack' }, h('h2', null, 'Earlier versions'), earlier) : null
        ),
        h('div', { class: 'stack sticky' },
          data.reviewers.length ? h('section', { class: 'stack' }, h('h2', null, 'Answers'), h('div', { class: 'card', style: { padding: '4px 20px' } }, answers)) : null,
          h('section', { class: 'stack' }, h('h2', null, 'Notes'), notes)
        )
      )
    ),
    stop: () => {
      view.stop()
      document.removeEventListener('keydown', keys)
    }
  }
}

// ---------- People ----------

function personForm(p = {}) {
  const name = h('input', { class: 'input', id: 'p-name', autocomplete: 'off', maxlength: '80', required: true })
  const phone = h('input', { class: 'input', id: 'p-phone', type: 'tel', inputmode: 'tel', autocomplete: 'off', maxlength: '40' })
  const email = h('input', { class: 'input', id: 'p-email', type: 'email', inputmode: 'email', autocomplete: 'off', maxlength: '200' })
  name.value = p.name || ''
  phone.value = p.phone || ''
  email.value = p.email || ''
  const role = (value, title, words) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name: 'p-role', value, checked: (p.role || 'pastor') === value }),
    h('span', null, h('b', null, title), h('span', { class: 'muted small' }, words)))
  const el = h('div', { class: 'stack' },
    h('label', { class: 'field' }, h('span', null, 'Name'), name, h('span', { class: 'hint' }, 'As you’d greet them in a text, for example Pastor Dave Collins.')),
    h('label', { class: 'field' }, h('span', null, 'Email'), email, h('span', { class: 'hint' }, 'They sign in with this: a code comes to it.')),
    h('label', { class: 'field' }, h('span', null, 'Mobile number ', h('span', { class: 'muted' }, '(optional)')), phone, h('span', { class: 'hint' }, 'So you can text them when there’s something to look at.')),
    h('fieldset', { class: 'stack', style: { border: '0', padding: '0', margin: '0', gap: '10px' } },
      h('legend', { class: 'label', style: { 'margin-bottom': '10px' } }, 'They are'),
      role('pastor', 'A pastor or reviewer', 'Looks at what you send and says if it looks good.'),
      role('team', 'On the media team', 'Uploads, sends reviews and sees every answer.'))
  )
  return {
    el,
    focus: () => name.focus(),
    values: () => ({ name: name.value, phone: phone.value, email: email.value, role: el.querySelector('input[name="p-role"]:checked')?.value || 'pastor' })
  }
}

export async function sendLink(app, p) {
  try {
    const auto = Boolean((app.can.text && p.phone) || (app.can.email && p.email))
    const result = await api.post(`/api/people/${p.id}/link`, { send: auto })
    await tellDialog(app, [{ person: p, ...result }], `Invite ${firstName(p.name)}`)
  } catch (error) {
    problem(error)
  }
}

// A US number written the usual way, (256) 321-7433, however it was typed; anything else as it was typed.
function phoneWords(phone) {
  const d = String(phone || '').replace(/\D/g, '')
  const ten = d.length === 11 && d.startsWith('1') ? d.slice(1) : d
  return ten.length === 10 ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : phone
}

// Who signs in, on the Settings page.
export async function peopleSection(app) {
  const root = h('section', { class: 'stack-lg people-section', id: 'people' })
  let people = []
  const reload = async () => {
    people = (await api.get('/api/people')).people
    render()
  }

  async function addPerson() {
    const form = personForm()
    let made = null
    setTimeout(form.focus, 50)
    await dialog('Add someone', form.el, {
      actions: [{ label: 'Cancel' }, { label: 'Add them', primary: true, run: async () => {
        made = (await api.post('/api/people', form.values())).person
      } }]
    })
    if (!made) return
    await reload()
    if (await confirmBox(`Invite ${firstName(made.name)}?`, `${made.name} is on the list. Send them a message saying how to sign in?`, 'Send invite')) {
      await sendLink(app, made)
      await reload()
    }
  }

  async function edit(p) {
    const form = personForm(p)
    let changed = false
    await dialog(`Edit ${p.name}`, form.el, {
      actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, run: async () => {
        await api.patch(`/api/people/${p.id}`, form.values())
        changed = true
      } }]
    })
    if (changed) await reload()
  }

  const seen = (p) => {
    if (p.id === app.me.id) return 'Here now'
    if (!p.seen_at) return 'Hasn’t signed in yet'
    return `Last here ${ago(p.seen_at)}${p.alerts ? '' : ' · notifications off'}`
  }

  const row = (p) => h('div', { class: 'person' },
    h('span', { class: 'avatar', 'aria-hidden': 'true' }, initial(p.name)),
    h('div', { class: 'stack', style: { gap: '2px', 'min-width': '0' } },
      h('span', { class: 'person-name' }, p.name, p.id === app.me.id ? h('span', { class: 'muted' }, ' (you)') : null),
      h('span', { class: `muted small${p.email || p.phone ? ' person-mail' : ''}`, style: { 'overflow-wrap': 'anywhere' } }, p.email || phoneWords(p.phone) || 'No number or email yet'),
      h('span', { class: 'muted small person-seen' }, seen(p))
    ),
    h('div', { class: 'person-actions' },
      // Someone who hasn't signed in yet needs the invite; the rest is in ⋯.
      p.id !== app.me.id && !p.seen_at ? h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => invite(p) }, icon('send', 18), 'Invite') : null,
      menu(`More for ${p.name}`, () => [
        { label: 'Edit', icon: 'edit', run: () => edit(p) },
        p.id !== app.me.id && p.seen_at ? { label: 'Send a new sign-in link', icon: 'send', run: () => invite(p) } : null,
        p.devices ? { label: 'Sign out everywhere', icon: 'out', run: () => signOut(p) } : null,
        p.id !== app.me.id ? '-' : null,
        p.id !== app.me.id ? { label: `Remove ${firstName(p.name)}`, icon: 'trash', danger: true, run: () => remove(p) } : null
      ].filter(Boolean).filter((x, i, all) => x !== '-' || (i > 0 && i < all.length - 1)))
    )
  )

  async function invite(p) {
    await sendLink(app, p)
    await reload()
  }

  async function signOut(p) {
    if (!(await confirmBox(`Sign ${firstName(p.name)} out everywhere?`, `Every phone and computer ${firstName(p.name)} used is signed out. They can sign back in with their email.`, 'Sign them out'))) return
    try {
      await api.post(`/api/people/${p.id}/signout`)
      if (p.id === app.me.id) return location.assign('/')
      toast(`${firstName(p.name)} is signed out everywhere.`)
      await reload()
    } catch (error) {
      problem(error)
    }
  }

  async function remove(p) {
    if (!(await confirmBox(`Remove ${p.name}?`, `They can’t open the review page any more. Their past answers and notes stay.`, 'Remove them', { danger: true }))) return
    try {
      await api.del(`/api/people/${p.id}`)
      await reload()
    } catch (error) {
      problem(error)
    }
  }

  function render() {
    const pastors = people.filter((p) => p.role === 'pastor')
    const team = people.filter((p) => p.role === 'team')
    fill(root,
      h('section', { class: 'stack' },
        h('div', { class: 'row-between' }, h('h2', null, 'Pastors and reviewers'),
          h('button', { type: 'button', class: 'btn btn-quiet btn-small', 'aria-label': 'Add someone', onclick: addPerson }, icon('plus', 18), h('span', null, 'Add', h('span', { class: 'not-phone' }, ' someone')))),
        pastors.length ? h('div', { class: 'people' }, pastors.map(row)) : h('p', { class: 'muted' }, 'Nobody yet. Add the pastors who should look at photos and videos.')),
      h('section', { class: 'stack' }, h('h2', null, 'Media team'), h('div', { class: 'people' }, team.map(row)))
    )
  }

  await reload()
  return root
}
