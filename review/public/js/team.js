// What the media team sees: every review and where it stands, a page per review to drop files in and send
// it, a page per photo or video with every answer and note, and the list of people.

import { h, icon, api, link, go, toast, problem, ago, plural, firstName, initial, kindWord, clock, size, fileUrl, dialog, confirmBox, copy, fill } from './ui.js'
import { notifyCard } from './notify.js'
import { viewer, thumb, mosaic, atWords } from './media.js'
import { upload, dropped, usable, keepAwake, patiently, RAW, fromUrl, rawPictures } from './upload.js'
import { answeredMarks } from './pastor.js'

const STATUS = { draft: 'Not sent yet', waiting: 'Waiting for answers', changes: 'Needs changes', approved: 'Ready to post' }
const pill = (status) => h('span', { class: `pill pill-${status}` }, STATUS[status])

// When a review deletes itself (config.keepDays after it was sent, or started), in words: "in 11 days".
function goesIn(r, keepDays) {
  if (!keepDays) return null
  const from = Date.parse(r.sentAt || r.createdAt)
  const days = Math.max(0, Math.ceil((from + keepDays * 24 * 3600 * 1000 - Date.now()) / (24 * 3600 * 1000)))
  return { days, words: days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`, soon: days <= 3 }
}

function personMark(p, total) {
  if (p.changes) return h('span', { class: 'mark-pill pill-changes', title: `${p.name}: ${plural(p.changes, 'needs changes', 'need changes')}` }, icon('pencil'), `${firstName(p.name)} · ${p.changes}`)
  if (total && p.waiting === 0) return h('span', { class: 'mark-pill pill-approved', title: `${p.name}: finished` }, icon('check'), firstName(p.name))
  return h('span', { class: 'mark-pill pill-draft', title: `${p.name}: ${p.waiting} to go` }, icon('clock'), firstName(p.name))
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
  const row = (r) => link(`/r/${r.id}`, { class: 'rq' },
    mosaic(r.thumbs),
    h('div', { class: 'rq-body' },
      h('div', { class: 'row-between', style: { 'align-items': 'flex-start' } },
        h('div', null,
          h('div', { class: 'rq-title' }, r.title || 'Untitled review'),
          h('div', { class: 'rq-meta' }, `${r.count ? r.things : 'Nothing added yet'} · ${r.sentAt ? `sent ${ago(r.sentAt)}` : `started ${ago(r.createdAt)}`}`,
            goes(r) ? h('span', { class: goes(r).soon ? 'goes-soon' : null }, ` · deletes ${goes(r).words}`) : null)
        ),
        pill(r.status)
      ),
      r.sentAt && r.reviewers.length ? h('div', { class: 'marks' }, r.reviewers.map((p) => personMark(p, r.count)),
        r.openNotes ? h('span', { class: 'mark-pill pill-waiting' }, icon('message'), plural(r.openNotes, 'note')) : null) : null
    )
  )
  return h('main', { class: 'page wide stack-lg', id: 'main' },
    h('div', { class: 'row-between' },
      h('h1', null, 'Reviews'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: newReview }, icon('plus', 20), 'New review')
    ),
    pastors.length ? null : h('div', { class: 'callout row-between' },
      h('p', null, 'Add your pastors first, so there’s someone to send reviews to.'),
      link('/people', { class: 'btn btn-primary btn-small' }, icon('plus', 20), 'Add pastors')),
    h('nav', { class: 'tabs', 'aria-label': 'Which reviews' },
      link('/', { 'aria-current': archived ? null : 'page' }, 'Open'),
      link('/?archived=1', { 'aria-current': archived ? 'page' : null }, 'Put away')),
    requests.length
      ? h('div', { class: 'list' }, requests.map(row))
      : h('div', { class: 'card' }, h('p', { class: 'lead' }, archived
        ? 'Nothing put away yet. When a review is finished, put it away from its page and it moves here.'
        : 'No reviews yet. Press New review, drop in the photos and videos, and send it to the pastors.')),
    storage ? storageLine(storage) : null,
    archived ? null : notifyCard(app)
  )
}

// How much of Cloudflare's free storage the photos and videos take, and that old reviews go by themselves.
function storageLine({ used, free, keepDays }) {
  const share = free ? used / free : 0
  return h('div', { class: `storage${share > 0.8 ? ' storage-full' : ''}` },
    h('div', { class: 'row-between' },
      h('span', { class: 'small' }, h('b', null, `Storage: ${size(used)} used of the free ${size(free)}`),
        keepDays ? h('span', { class: 'muted' }, ` · reviews delete themselves ${keepDays} days after they’re sent`) : null)),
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
// approved it, or someone hasn't answered yet.
export function standing(item, reviewers) {
  const said = item.current.decisions
  if (said.some((d) => d.verdict === 'out')) return 'out'
  if (said.some((d) => d.verdict === 'changes')) return 'changes'
  if (reviewers.length && reviewers.every((p) => said.some((d) => d.by === p.id && d.verdict === 'approved'))) return 'fine'
  return 'waiting'
}

const SHOWS = [['all', 'All'], ['fine', 'Approved'], ['out', 'Not approved'], ['changes', 'Needs changes'], ['waiting', 'Not answered yet']]
const SAVE_WORDS = { fine: 'approved', out: 'not approved', changes: 'needs changes', waiting: 'not answered yet' }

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
function uploadsFor(id) {
  if (!uploadsByReview.has(id)) {
    uploadsByReview.set(id, { queue: [], running: new Map(), batch: { total: 0, bytes: 0, done: 0, doneBytes: 0, failed: [] }, nextPosition: 1, page: null, tried: new Set() })
  }
  return uploadsByReview.get(id)
}

export async function teamRequest(app, id) {
  let [data, { people }] = await Promise.all([api.get(`/api/requests/${id}`), api.get('/api/people')])
  const root = h('main', { class: 'page wide stack-lg', id: 'main' })
  let show = 'all'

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
  const uploadingBar = h('i')
  const uploadingText = h('span', { class: 'small' })
  const uploadingActions = h('div', { class: 'row' })
  const rawBox = h('div', { class: 'uploading', hidden: true, role: 'status' })
  const uploadingBox = h('div', { class: 'uploading', hidden: true, role: 'status' },
    h('div', { class: 'row-between' }, uploadingText, uploadingActions),
    h('div', { class: 'bar' }, uploadingBar))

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

  function queueUp(jobs, from) {
    if (!busy()) up.batch = { total: 0, bytes: 0, done: 0, doneBytes: 0, failed: [], from }
    for (const job of jobs) {
      queue.push(job)
      up.batch.total += 1
      up.batch.bytes += jobSize(job)
    }
    drawUploading()
    renderFooter()
    while (running.size < 3 && queue.length) startNext()
  }

  function add(files) {
    files = usable(files)
    if (!files.length) return toast('Those weren’t photos or videos.', { bad: true })
    queueUp(files.map((file) => ({ file, position: up.nextPosition++ })), 'computer')
  }

  function addFromDrive(list) {
    queueUp(list.map((drive) => ({ drive, position: up.nextPosition++ })), 'drive')
  }

  function startNext() {
    const job = queue.shift()
    if (!job) return
    keepAwake(true)
    const key = Math.random().toString(36).slice(2)
    const entry = { size: jobSize(job), fraction: 0, controller: new AbortController() }
    running.set(key, entry)
    // From Drive, Google sends the file to the review's storage itself; the page only asks, three at a time.
    const going = job.file
      ? upload(id, job.file, {
        position: job.position,
        signal: entry.controller.signal,
        onProgress: (fraction) => {
          entry.fraction = fraction
          up.page?.drawUploading()
        }
      })
      : patiently(() => api.post(`/api/requests/${id}/drive`, { fileId: job.drive.id, position: job.position }), entry.controller.signal)
    // What happens next is drawn on whichever page shows this review by then, if any.
    going
      .then(() => {
        up.batch.done += 1
        up.batch.doneBytes += jobSize(job)
        up.page?.soon()
      })
      .catch((error) => {
        if (!entry.controller.signal.aborted) up.batch.failed.push({ ...job, message: error.message })
      })
      .finally(() => {
        running.delete(key)
        if (queue.length) startNext()
        up.page?.drawUploading()
        if (!busy()) {
          keepAwake(false)
          up.page?.finished()
          if (!up.batch.failed.length && up.batch.done) toast(`${plural(up.batch.done, 'file')} ${up.batch.from === 'drive' ? 'brought in from Google Drive' : 'uploaded'}.`)
        }
      })
  }

  function stopAll() {
    queue.length = 0
    for (const entry of running.values()) entry.controller.abort()
  }

  function retry() {
    const again = up.batch.failed.map(({ message, ...job }) => job)
    const from = up.batch.from
    up.batch.failed = []
    queueUp(again, from)
  }

  // How the RAW photos' pictures are coming along, or which wouldn't and why.
  function drawRaw() {
    renderFooter()
    const fix = up.fixing
    const last = up.lastFix
    if (fix) {
      rawBox.hidden = false
      fill(rawBox, h('b', null, `Making pictures for the RAW photos: ${fix.done} of ${fix.total}`),
        h('span', { class: 'muted' }, ' · keep this page open'),
        h('div', { class: 'bar' }, h('i', { style: { width: `${Math.round((fix.done / fix.total) * 100)}%` } })))
    } else if (last?.failed.length) {
      rawBox.hidden = false
      fill(rawBox,
        h('b', null, `${plural(last.failed.length, 'RAW photo')} didn’t get a picture`),
        h('p', { class: 'small' }, `${last.failed[0].name}: ${last.failed[0].why}`),
        h('p', { class: 'muted small' }, 'Send a screenshot of this to whoever set the page up.'))
    } else {
      rawBox.hidden = true
    }
  }

  function drawUploading() {
    if (!busy() && !up.batch.failed.length) {
      uploadingBox.hidden = true
      return
    }
    uploadingBox.hidden = false
    const moving = [...running.values()].reduce((sum, e) => sum + e.fraction * e.size, 0)
    const fraction = up.batch.bytes ? Math.min(1, (up.batch.doneBytes + moving) / up.batch.bytes) : 0
    uploadingBar.style.setProperty('width', `${Math.round(fraction * 100)}%`)
    if (busy()) {
      fill(uploadingText, h('b', null, `${up.batch.from === 'drive' ? 'Bringing in from Google Drive' : 'Uploading'}: ${up.batch.done} of ${up.batch.total}`), h('span', { class: 'muted' }, ` · ${size(up.batch.doneBytes + moving)} of ${size(up.batch.bytes)}`))
      fill(uploadingActions, h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: stopAll }, 'Stop'))
    } else {
      const names = up.batch.failed.slice(0, 3).map(jobName).join(', ') + (up.batch.failed.length > 3 ? ` and ${up.batch.failed.length - 3} more` : '')
      fill(uploadingText, h('b', null, `${plural(up.batch.failed.length, 'file')} didn’t ${up.batch.from === 'drive' ? 'come in' : 'upload'}`), h('span', { class: 'muted' }, `: ${names}. ${up.batch.failed[0].message}`))
      fill(uploadingActions,
        h('button', { type: 'button', class: 'btn btn-primary btn-small', onclick: retry }, icon('refresh', 18), 'Try again'),
        h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => {
          up.batch.failed = []
          drawUploading()
        } }, 'Never mind'))
    }
  }

  const warn = (event) => {
    if (!busy()) return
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
    icon('upload'),
    h('p', { class: 'drop-title' }, canFolder ? 'Drag photos and videos here, or a whole folder' : 'Drag photos and videos here'),
    h('p', { class: 'muted small' }, `Photos, videos and PDFs, up to ${app.maxUploadMB >= 1000 ? `${Math.round(app.maxUploadMB / 1000)} GB` : `${app.maxUploadMB} MB`} each. They stay in the order the camera named them.`),
    h('div', { class: 'row', style: { 'justify-content': 'center' } },
      h('label', { class: 'btn btn-quiet', for: 'pick' }, 'Choose files'),
      canFolder ? h('label', { class: 'btn btn-quiet', for: 'pick-folder' }, 'Choose a folder') : null,
      h('button', { type: 'button', class: 'btn btn-quiet', onclick: fromDrive }, icon('cloud', 20), 'From Google Drive')),
    picker,
    folder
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
  for (const type of ['dragenter', 'dragover']) drop.addEventListener(type, (event) => {
    event.preventDefault()
    drop.classList.add('over')
  })
  for (const type of ['dragleave', 'drop']) drop.addEventListener(type, () => drop.classList.remove('over'))
  drop.addEventListener('drop', (event) => {
    event.preventDefault()
    dropped(event.dataTransfer).then(add, problem)
  })

  // ---------- What's in it ----------

  const who = h('section', { class: 'stack' })
  const filters = h('div', { class: 'filters', role: 'group', 'aria-label': 'Show' })
  const saveStatus = h('span', { class: 'muted small', role: 'status' })
  const saveRow = h('div', { class: 'row' })
  const items = h('div', { class: 'items' })
  const footer = h('div', { class: 'row' })
  const head = h('div', { class: 'stack', style: { gap: '8px' } })
  const count = h('span', { class: 'muted' })

  function card(item, compact) {
    const v = item.current
    const said = v.decisions
    const good = said.filter((d) => d.verdict === 'approved').length
    const changes = said.filter((d) => d.verdict === 'changes').length
    const out = said.filter((d) => d.verdict === 'out').length
    const open = v.notes.filter((n) => !n.done).length
    const waiting = data.reviewers.length - good - changes - out
    const sent = Boolean(data.request.sentAt)
    const marks = !sent
      ? h('span', { class: 'muted small' }, `${kindWord(item.kind)} · ${size(v.size || 0)}`)
      : compact
        ? h('div', { class: 'marks' },
          out ? h('span', { class: 'mark-pill pill-out', title: 'Not approved' }, icon('x'), String(out)) : null,
          changes ? h('span', { class: 'mark-pill pill-changes', title: 'Needs changes' }, icon('pencil'), String(changes)) : null,
          open ? h('span', { class: 'mark-pill pill-waiting', title: 'Notes' }, icon('message'), String(open)) : null,
          standing(item, data.reviewers) === 'fine' ? h('span', { class: 'mark-pill pill-approved', title: 'Approved by everyone asked' }, icon('check')) : null)
        : h('div', { class: 'marks' },
          answeredMarks({ approved: good, changes, out }),
          waiting > 0 ? h('span', { class: 'mark-pill pill-draft' }, icon('clock'), `${waiting} to go`) : null,
          open ? h('span', { class: 'mark-pill pill-waiting' }, icon('message'), plural(open, 'note')) : null)
    return link(`/r/${id}/i/${item.id}`, { class: 'item' },
      h('div', { class: 'item-pic' }, thumb(v, item.kind, ''),
        item.kind === 'video' && v.duration ? h('span', { class: 'tag' }, clock(v.duration)) : v.number > 1 ? h('span', { class: 'tag' }, `Version ${v.number}`) : null),
      h('div', { class: 'item-body' }, h('div', { class: 'item-name', title: v.name }, v.name), marks))
  }

  function renderItems() {
    const sent = Boolean(data.request.sentAt)
    const compact = data.items.length > 24
    const groups = { all: data.items, fine: [], out: [], changes: [], waiting: [] }
    for (const item of data.items) groups[standing(item, data.reviewers)].push(item)
    if (show !== 'all' && !groups[show].length) show = 'all'
    const list = groups[show]
    fill(count, data.items.length ? ` (${data.request.things})` : '')
    fill(filters, sent && data.items.length > 1
      ? SHOWS.filter(([k]) => k === 'all' || groups[k].length).map(([k, label]) => h('button', {
        type: 'button', 'aria-pressed': String(show === k), onclick: () => {
          show = k
          renderItems()
        }
      }, label, h('b', null, String(groups[k].length))))
      : null)
    // Downloads by answer: everything, or just the approved (to post), or just the rest, named for what they get.
    const saveButton = (key, items, primary = false) => h('button', {
      type: 'button', class: `btn ${primary ? 'btn-primary' : 'btn-quiet'} btn-small`, onclick: () => save(items)
    }, icon('download', 18), key === 'all' ? `Download all ${items.length}` : `Download ${SAVE_WORDS[key]} (${items.length})`)
    const answered = sent && data.items.length > 1
    fill(saveRow,
      show === 'all'
        ? [
          list.length > 1 ? saveButton('all', list) : null,
          ...(answered ? SHOWS.filter(([k]) => k !== 'all' && groups[k].length && groups[k].length < list.length).map(([k]) => saveButton(k, groups[k], k === 'fine')) : [])
        ]
        : list.length ? saveButton(show, list, show === 'fine') : null,
      saveStatus)
    items.className = compact ? 'items compact' : 'items'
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

  function renderWho() {
    const chosen = new Set(data.reviewers.map((p) => p.id))
    const sent = Boolean(data.request.sentAt)
    const choices = people.filter((p) => !sent || !chosen.has(p.id))
    const chips = h('div', { class: 'chips' }, choices.map((p) => h('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(chosen.has(p.id)),
      onclick: async () => {
        const next = chosen.has(p.id) ? [...chosen].filter((x) => x !== p.id) : [...chosen, p.id]
        try {
          await api.patch(`/api/requests/${id}`, { reviewers: next })
          await reload()
          if (sent && !chosen.has(p.id)) {
            if (await confirmBox(`Send ${firstName(p.name)} the link?`, `${p.name} is asked now too. Send them their link to this review?`, 'Send the link')) {
              await sendTo([p.id], `${firstName(p.name)}’s link`)
            }
          }
        } catch (error) {
          problem(error)
        }
      }
    }, h('span', { class: 'box' }, chosen.has(p.id) ? icon('check', 14) : null), p.name, p.role === 'team' ? h('span', { class: 'muted small' }, ' (team)') : null)))

    if (!sent) {
      fill(who,
        h('h2', null, 'Who should look at this?'),
        people.length ? chips : null,
        h('p', { class: 'hint' }, people.length > 1 ? 'Tap a name to add or take someone off. ' : 'Nobody to ask yet. ', link('/people', null, people.length > 1 ? 'Add someone new' : 'Add your pastors'))
      )
      return
    }
    const total = data.items.length
    fill(who,
      h('h2', null, 'Answers'),
      h('div', { class: 'card', style: { padding: '4px 20px' } }, data.reviewers.length
        ? data.reviewers.map((p) => h('div', { class: 'reviewer-row' },
          h('div', { class: 'stack', style: { gap: '6px' } },
            h('b', null, p.name),
            h('div', { class: 'marks' },
              answeredMarks(p),
              p.waiting ? h('span', { class: 'mark-pill pill-draft' }, icon('clock'), p.waiting === total ? 'Hasn’t looked yet' : `${p.waiting} to go`) : null),
            h('span', { class: 'muted small' }, p.toldAt ? `Link sent ${ago(p.toldAt)}` : 'Not sent a link yet')
          ),
          p.waiting ? h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => sendTo([p.id], `Remind ${firstName(p.name)}`) }, icon('send', 18), p.toldAt ? 'Remind' : 'Send link') : null
        ))
        : h('p', { class: 'muted', style: { padding: '16px 0' } }, 'Nobody is asked yet.')),
      choices.length ? h('details', null, h('summary', { class: 'muted', style: { 'min-height': '44px', cursor: 'pointer' } }, 'Ask someone else too'), h('div', { style: { 'padding-top': '8px' } }, chips)) : null
    )
  }

  async function sendTo(only, heading, { anyway = false } = {}) {
    try {
      const result = await api.post(`/api/requests/${id}/send`, { only, auto: app.can.text || app.can.email, anyway })
      await reload()
      await tellDialog(app, result.results, heading)
    } catch (error) {
      problem(error)
    }
  }

  // RAW photos still without their pictures, and those this page hasn't tried to make them for yet.
  const unpictured = () => data.items.map((i) => i.current).filter((v) => v && RAW.test(v.name) && (!v.view || !v.thumb))
  const untried = () => unpictured().filter((v) => !up.tried.has(v.id))

  function renderFooter() {
    const sent = Boolean(data.request.sentAt)
    const people = data.reviewers.length
    const ready = data.items.length && people
    // Nothing goes to the pastors half done: not while files upload, nor while RAW photos get their pictures.
    const making = Boolean(up.fixing) || untried().length > 0
    const holding = busy() || making
    const send = h('button', {
      type: 'button', class: 'btn btn-primary', disabled: !ready || holding,
      onclick: async () => {
        const missing = unpictured().length
        if (missing && !(await confirmBox(`Send without ${missing === 1 ? 'a picture' : 'all the pictures'}?`,
          `${plural(missing, 'RAW photo')} didn’t get a picture, so pastors will see “can’t be shown” for ${missing === 1 ? 'it' : 'them'}. You could delete ${missing === 1 ? 'it' : 'them'} first.`, 'Send anyway'))) return
        sendTo(null, 'Sent for review', { anyway: missing > 0 })
      }
    }, icon('send', 20), people ? `Send to ${people === 1 ? data.reviewers[0].name : `${people} people`}` : 'Send')
    const waiting = data.reviewers.filter((p) => p.waiting)
    fill(footer,
      !sent ? send : null,
      !sent && busy() ? h('span', { class: 'muted small' }, 'Sending is ready once the uploads finish.') : null,
      !sent && !busy() && making ? h('span', { class: 'muted small' }, 'Sending is ready once the RAW photos have their pictures.') : null,
      !sent && !ready && !holding ? h('span', { class: 'muted small' }, !data.items.length ? 'Add photos or videos first.' : 'Choose who should look at it first.') : null,
      sent && waiting.length ? h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => sendTo(waiting.map((p) => p.id), 'Reminders') }, icon('send', 20), `Remind ${waiting.length === 1 ? firstName(waiting[0].name) : `the ${waiting.length} who haven’t finished`}`) : null,
      sent ? h('button', { type: 'button', class: 'btn btn-quiet', onclick: async () => {
        try {
          await api.patch(`/api/requests/${id}`, { archived: !data.request.archivedAt })
          toast(data.request.archivedAt ? 'Brought back to the open reviews.' : 'Put away. Pastors won’t see it in their list any more.')
          go(data.request.archivedAt ? `/r/${id}` : '/')
        } catch (error) {
          problem(error)
        }
      } }, icon('archive', 20), data.request.archivedAt ? 'Bring back' : 'Put away') : null,
      h('button', { type: 'button', class: 'btn btn-plain', onclick: async () => {
        if (!(await confirmBox('Delete this review?', 'The photos, videos and every answer and note go with it. This can’t be undone.', 'Delete it', { danger: true }))) return
        try {
          stopAll()
          await api.del(`/api/requests/${id}`)
          toast('Deleted.')
          go('/')
        } catch (error) {
          problem(error)
        }
      } }, icon('trash', 20), 'Delete')
    )
  }

  function statusOf() {
    if (data.reviewers.some((p) => p.changes)) return 'changes'
    if (data.items.length && data.reviewers.length && data.reviewers.every((p) => p.waiting === 0)) return 'approved'
    return 'waiting'
  }

  // When this review deletes itself, so nobody is caught out: plainly, and in colour in its last three days.
  function goesNote() {
    const goes = goesIn(data.request, app.keepDays)
    if (!goes) return null
    const day = new Date(Date.parse(data.request.sentAt || data.request.createdAt) + app.keepDays * 24 * 3600 * 1000)
      .toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
    return h('p', { class: `small ${goes.soon ? 'goes-soon' : 'muted'}` },
      `This review and its photos and videos delete themselves ${goes.words} (${day}), to keep storage free. Download what you need before then.`)
  }

  function render() {
    fill(head,
      link(data.request.archivedAt ? '/?archived=1' : '/', { class: 'back' }, icon('left', 20), 'Reviews'),
      title,
      h('div', { class: 'row' },
        pill(data.request.sentAt ? statusOf() : 'draft'),
        h('span', { class: 'muted small' }, data.request.sentAt ? `Sent ${ago(data.request.sentAt)}` : `Started ${ago(data.request.createdAt)}`),
        data.reviewing ? link(`/review/${id}`, { class: 'small' }, 'Review it yourself') : null),
      goesNote()
    )
    renderWho()
    renderItems()
    renderFooter()
  }

  root.append(
    head,
    h('section', { class: 'stack' },
      h('label', { class: 'label', for: 'team-note' }, 'A note for the pastors ', h('span', { class: 'muted' }, '(if they need one)')),
      note),
    who,
    h('section', { class: 'stack' }, h('h2', null, 'Photos and videos', count), filters, saveRow, rawBox, uploadingBox, items, drop),
    footer
  )
  render()
  const page = {
    drawRaw,
    drawUploading,
    soon,
    renderFooter,
    // After uploads, or pictures made: catch up, and make pictures for any RAW photo that came without one.
    finished: () => {
      clearTimeout(reloading)
      reloading = null
      reload().then(fixRawPictures).catch(problem)
    }
  }
  up.page = page
  drawUploading()
  drawRaw()
  fixRawPictures()

  // RAW photos that went up before the page could read them have no pictures: make them now, from the files in
  // storage (only the camera's JPEG inside each is fetched), three at a time while this review is open, saying
  // how far it's got, and why if one won't.
  async function fixRawPictures() {
    if (up.fixing) return
    const todo = untried()
    if (!todo.length) return
    for (const v of todo) up.tried.add(v.id)
    up.fixing = { done: 0, total: todo.length, failed: [] }
    const fix = up.fixing
    up.page?.drawRaw()
    const one = async (v) => {
      try {
        const pictures = await rawPictures(fromUrl(fileUrl(v.id, 'original'), v.size))
        for (const which of ['view', 'thumb']) {
          const r = await fetch(`/api/versions/${v.id}/${which}?w=${pictures.width}&h=${pictures.height}`, {
            method: 'PUT', body: pictures[which], headers: { 'Content-Type': 'image/jpeg', Accept: 'application/json' }
          })
          if (!r.ok) throw new Error(`The picture didn’t save (${r.status}).`)
        }
      } catch (error) {
        fix.failed.push({ name: v.name, why: error?.message || String(error) })
      }
      fix.done += 1
      up.page?.drawRaw()
    }
    const queue = [...todo]
    await Promise.all([1, 2, 3].map(async () => {
      while (queue.length && up.page) await one(queue.shift())
    }))
    up.fixing = null
    const made = fix.done - fix.failed.length
    up.lastFix = fix
    if (made) toast(`Made the pictures for ${plural(made, 'RAW photo')}.`)
    up.page?.drawRaw()
    if (made) up.page?.finished()
  }

  if (!data.request.title) requestAnimationFrame(() => title.focus())
  return {
    el: root,
    // Leaving the page lets uploads in progress finish; the beforeunload warning covers closing the tab.
    stop: () => {
      if (up.page === page) up.page = null
      clearTimeout(reloading)
      if (!busy()) window.removeEventListener('beforeunload', warn)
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
  const back = link(`/r/${id}`, { class: 'back' }, icon('left', 20), data.request.title || 'This review')
  if (!item) return h('main', { class: 'page stack', id: 'main' }, back, h('h1', null, 'Not here any more'), h('p', { class: 'lead' }, 'This photo or video was taken out of the review.'))
  const v = item.current
  // Previous and next, in the review's order, for going through a Sunday's notes one after another.
  const at = data.items.indexOf(item)
  const before = data.items[at - 1]
  const after = data.items[at + 1]
  const nav = data.items.length > 1 ? h('div', { class: 'item-nav' },
    before ? link(`/r/${id}/i/${before.id}`, { class: 'btn btn-quiet btn-small' }, icon('left', 18), 'Previous') : null,
    after ? link(`/r/${id}/i/${after.id}`, { class: 'btn btn-quiet btn-small' }, 'Next', icon('right', 18)) : null,
    h('span', { class: 'muted small', style: { 'align-self': 'center' } }, `${at + 1} of ${data.items.length}`)) : null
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
      go(location.pathname, { replace: true })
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
    el: h('main', { class: 'page wide stack-lg', id: 'main' },
      h('div', { class: 'stack', style: { gap: '8px' } },
        back,
        h('h1', { class: 'h-small', style: { 'overflow-wrap': 'anywhere' } }, v.name),
        h('div', { class: 'row' },
          v.number > 1 ? h('span', { class: 'pill pill-waiting' }, `Version ${v.number}`) : null,
          h('span', { class: 'muted small' }, [kindWord(item.kind), v.width && v.height ? `${v.width} × ${v.height}` : null, v.duration ? clock(v.duration) : null, size(v.size || 0)].filter(Boolean).join(' · '))),
        nav
      ),
      h('div', { class: 'split' },
        h('div', { class: 'stack' },
          view.el,
          h('div', { class: 'row' },
            h('label', { class: 'btn btn-primary', for: 'replace' }, icon('refresh', 20), 'Upload a fixed version'),
            replace,
            h('a', { class: 'btn btn-quiet', href: fileUrl(v.id, 'original', true) }, icon('download', 20), 'Download'),
            h('button', { type: 'button', class: 'btn btn-plain', onclick: async () => {
              if (!(await confirmBox('Take this out of the review?', 'It’s deleted, with its answers and notes.', 'Take it out', { danger: true }))) return
              try {
                await api.del(`/api/items/${item.id}`)
                go(`/r/${id}`)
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
    stop: () => view.stop()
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

export async function peoplePage(app) {
  const root = h('main', { class: 'page wide stack-lg', id: 'main' })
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
    if (p.id === app.me.id) return `On the page now${p.alerts ? ' · notifications on' : ''}`
    if (!p.seen_at) return 'Hasn’t signed in yet'
    const where = p.device_names ? ` on ${p.device_names.split(',').join(' and ')}` : ''
    return `Last on the page ${ago(p.seen_at)}${where}${p.alerts ? ' · notifications on' : ''}`
  }

  const row = (p) => h('div', { class: 'person' },
    h('span', { class: 'avatar', 'aria-hidden': 'true' }, initial(p.name)),
    h('div', { class: 'stack', style: { gap: '2px', 'min-width': '0' } },
      h('span', { class: 'person-name' }, p.name, p.id === app.me.id ? h('span', { class: 'muted' }, ' (you)') : null),
      h('span', { class: 'muted small', style: { 'overflow-wrap': 'anywhere' } }, [phoneWords(p.phone), p.email].filter(Boolean).join(' · ') || 'No number or email yet'),
      h('span', { class: 'muted small' }, seen(p))
    ),
    h('div', { class: 'person-actions' },
      p.id === app.me.id ? null : h('button', { type: 'button', class: 'btn btn-primary btn-small', onclick: async () => {
        await sendLink(app, p)
        await reload()
      } }, icon('send', 18), 'Invite'),
      h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => edit(p) }, icon('edit', 18), 'Edit'),
      p.devices ? h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: async () => {
        if (!(await confirmBox(`Sign ${firstName(p.name)} out everywhere?`, `Every phone and computer ${firstName(p.name)} used is signed out. They can sign back in with their email.`, 'Sign them out'))) return
        try {
          await api.post(`/api/people/${p.id}/signout`)
          if (p.id === app.me.id) return location.assign('/')
          toast(`${firstName(p.name)} is signed out everywhere.`)
          await reload()
        } catch (error) {
          problem(error)
        }
      } }, icon('out', 18), 'Sign out everywhere') : null,
      p.id !== app.me.id ? h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: async () => {
        if (!(await confirmBox(`Remove ${p.name}?`, `They can’t open the review page any more. Their past answers and notes stay.`, 'Remove them', { danger: true }))) return
        try {
          await api.del(`/api/people/${p.id}`)
          await reload()
        } catch (error) {
          problem(error)
        }
      } }, icon('trash', 18), 'Remove') : null
    )
  )

  function render() {
    const pastors = people.filter((p) => p.role === 'pastor')
    const team = people.filter((p) => p.role === 'team')
    fill(root,
      h('div', { class: 'row-between' },
        h('h1', null, 'People'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: addPerson }, icon('plus', 20), 'Add someone')),
      h('p', { class: 'lead' }, 'Nobody has a password. Each person signs in with their email and a code we email them, and stays signed in on that phone or computer.'),
      h('section', { class: 'stack' }, h('h2', null, 'Pastors and reviewers'),
        pastors.length ? h('div', { class: 'people' }, pastors.map(row)) : h('p', { class: 'muted' }, 'Nobody yet. Add the pastors who should look at photos and videos.')),
      h('section', { class: 'stack' }, h('h2', null, 'Media team'), h('div', { class: 'people' }, team.map(row)))
    )
  }

  await reload()
  return root
}
