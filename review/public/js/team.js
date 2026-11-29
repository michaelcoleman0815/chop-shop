// What the media team sees: every review and where it stands, a page per review to drop files in and send
// it, a page per photo or video with every answer and note, and the list of people.

import { h, icon, api, link, go, toast, problem, ago, plural, firstName, initial, kindWord, clock, size, fileUrl, dialog, confirmBox, copy, fill } from './ui.js'
import { viewer, thumb, mosaic, atWords } from './media.js'
import { upload } from './upload.js'
import { answeredMarks } from './pastor.js'

const STATUS = { draft: 'Not sent yet', waiting: 'Waiting for answers', changes: 'Needs changes', approved: 'All approved' }
const pill = (status) => h('span', { class: `pill pill-${status}` }, STATUS[status])

function personMark(p, total) {
  if (p.changes) return h('span', { class: 'mark-pill pill-changes', title: `${p.name}: ${plural(p.changes, 'needs changes', 'need changes')}` }, icon('pencil'), `${firstName(p.name)} · ${p.changes}`)
  if (total && p.approved === total) return h('span', { class: 'mark-pill pill-approved', title: `${p.name}: all look good` }, icon('check'), firstName(p.name))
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
  const [{ requests }, { people }] = await Promise.all([api.get(`/api/requests${archived ? '?archived=1' : ''}`), api.get('/api/people')])
  const pastors = people.filter((p) => p.role === 'pastor')
  const row = (r) => link(`/r/${r.id}`, { class: 'rq' },
    mosaic(r.thumbs),
    h('div', { class: 'rq-body' },
      h('div', { class: 'row-between', style: { 'align-items': 'flex-start' } },
        h('div', null,
          h('div', { class: 'rq-title' }, r.title || 'Untitled review'),
          h('div', { class: 'rq-meta' }, `${r.count ? r.things : 'Nothing added yet'} · ${r.sentAt ? `sent ${ago(r.sentAt)}` : `started ${ago(r.createdAt)}`}`)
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
        : 'No reviews yet. Press New review, drop in the photos and videos, and send it to the pastors.'))
  )
}

// ---------- Telling people ----------

export async function tellDialog(app, results, title) {
  const rows = results.map((x) => {
    const p = x.person
    if (x.sent) {
      return h('div', { class: 'tell' }, h('div', { class: 'row-between' },
        h('b', null, p.name),
        h('span', { class: 'tell-done' }, icon('check', 18), x.sent === 'text' ? 'Texted' : 'Emailed')))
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
  const lead = results.every((x) => x.sent)
    ? 'Everyone has their link.'
    : 'Each person has their own link, so their answers come back with their name. On your phone, Text from my phone opens Messages with it written.'
  await dialog(title, h('div', { class: 'stack' }, h('p', { class: 'muted' }, lead), ...rows), { actions: [{ label: 'Done', primary: true }] })
}

// ---------- One review ----------

export async function teamRequest(app, id) {
  let [data, { people }] = await Promise.all([api.get(`/api/requests/${id}`), api.get('/api/people')])
  const root = h('main', { class: 'page wide stack-lg', id: 'main' })
  const uploading = new Map()
  let queue = Promise.resolve()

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

  const picker = h('input', { type: 'file', multiple: true, accept: 'image/*,video/*,.heic,.heif,.mov,.pdf', class: 'visually-hidden', id: 'pick', onchange: () => {
    add([...picker.files])
    picker.value = ''
  } })
  const drop = h('div', { class: 'drop' },
    icon('upload'),
    h('p', { class: 'drop-title' }, 'Drag photos and videos here'),
    h('p', { class: 'muted small' }, `Photos, videos and PDFs, up to ${app.maxUploadMB >= 1000 ? `${Math.round(app.maxUploadMB / 1000)} GB` : `${app.maxUploadMB} MB`} each.`),
    h('label', { class: 'btn btn-quiet', for: 'pick' }, 'Or choose files'),
    picker
  )
  for (const type of ['dragenter', 'dragover']) drop.addEventListener(type, (event) => {
    event.preventDefault()
    drop.classList.add('over')
  })
  for (const type of ['dragleave', 'drop']) drop.addEventListener(type, () => drop.classList.remove('over'))
  drop.addEventListener('drop', (event) => {
    event.preventDefault()
    add([...(event.dataTransfer?.files || [])])
  })

  const warn = (event) => {
    if (!uploading.size) return
    event.preventDefault()
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', warn)

  function add(files) {
    for (const file of files) {
      const key = Math.random().toString(36).slice(2)
      const bar = h('i')
      const label = h('span', { class: 'muted small' }, 'Waiting to upload')
      const controller = new AbortController()
      const pic = h('div', { class: 'item-pic' }, icon(file.type.startsWith('video') ? 'video' : 'image', 32))
      const card = h('div', { class: 'item' }, pic, h('div', { class: 'item-body' },
        h('div', { class: 'item-name', title: file.name }, file.name),
        h('div', { class: 'bar', role: 'progressbar', 'aria-label': `Uploading ${file.name}` }, bar),
        h('div', { class: 'row-between' }, label,
          h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => controller.abort() }, 'Stop'))
      ))
      uploading.set(key, card)
      renderItems()
      queue = queue.then(async () => {
        if (controller.signal.aborted) return
        try {
          await upload(id, file, {
            signal: controller.signal,
            onPrepared: (info) => {
              if (info.thumb) fill(pic, h('img', { src: URL.createObjectURL(info.thumb), alt: '' }))
            },
            onProgress: (fraction, word) => {
              bar.style.setProperty('width', `${Math.round(fraction * 100)}%`)
              label.textContent = word === 'Uploading' ? `${Math.round(fraction * 100)}% of ${size(file.size)}` : word
            }
          })
          uploading.delete(key)
          await reload()
        } catch (error) {
          uploading.delete(key)
          renderItems()
          if (!controller.signal.aborted) problem({ message: `“${file.name}” didn’t upload. ${error.message}` })
        }
      })
    }
  }

  const who = h('section', { class: 'stack' })
  const items = h('div', { class: 'items' })
  const footer = h('div', { class: 'row' })
  const head = h('div', { class: 'stack', style: { gap: '8px' } })

  function renderItems() {
    const total = data.reviewers.length
    fill(items,
      ...data.items.map((item) => {
        const v = item.current
        const good = v.decisions.filter((d) => d.verdict === 'approved').length
        const changes = v.decisions.filter((d) => d.verdict === 'changes').length
        const open = v.notes.filter((n) => !n.done).length
        return link(`/r/${id}/i/${item.id}`, { class: 'item' },
          h('div', { class: 'item-pic' }, thumb(v, item.kind, ''),
            item.kind === 'video' && v.duration ? h('span', { class: 'tag' }, clock(v.duration)) : v.number > 1 ? h('span', { class: 'tag' }, `Version ${v.number}`) : null),
          h('div', { class: 'item-body' },
            h('div', { class: 'item-name', title: v.name }, v.name),
            data.request.sentAt
              ? h('div', { class: 'marks' },
                answeredMarks({ approved: good, changes }),
                total - good - changes > 0 ? h('span', { class: 'mark-pill pill-draft' }, icon('clock'), `${total - good - changes} to go`) : null,
                open ? h('span', { class: 'mark-pill pill-waiting' }, icon('message'), plural(open, 'note')) : null)
              : h('span', { class: 'muted small' }, `${kindWord(item.kind)} · ${size(v.size || 0)}`)
          )
        )
      }),
      ...uploading.values()
    )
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
        h('p', { class: 'hint' }, people.length > 1 ? 'Tap a name to add or take someone off.' : 'Nobody to ask yet. ', link('/people', null, people.length > 1 ? 'Add someone new' : 'Add your pastors'))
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

  async function sendTo(only, heading) {
    try {
      const result = await api.post(`/api/requests/${id}/send`, { only, auto: app.can.text || app.can.email })
      await reload()
      await tellDialog(app, result.results, heading)
    } catch (error) {
      problem(error)
    }
  }

  function renderFooter() {
    const sent = Boolean(data.request.sentAt)
    const count = data.reviewers.length
    const ready = data.items.length && count
    const send = h('button', {
      type: 'button', class: 'btn btn-primary', disabled: !ready || uploading.size > 0,
      onclick: () => sendTo(null, 'Sent for review')
    }, icon('send', 20), count ? `Send to ${count === 1 ? data.reviewers[0].name : `${count} people`}` : 'Send')
    const waiting = data.reviewers.filter((p) => p.waiting)
    fill(footer,
      !sent ? send : null,
      !sent && !ready ? h('span', { class: 'muted small' }, !data.items.length ? 'Add a photo or video first.' : 'Choose who should look at it first.') : null,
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
          await api.del(`/api/requests/${id}`)
          toast('Deleted.')
          go('/')
        } catch (error) {
          problem(error)
        }
      } }, icon('trash', 20), 'Delete')
    )
  }

  function render() {
    fill(head,
      link(data.request.archivedAt ? '/?archived=1' : '/', { class: 'back' }, icon('left', 20), 'Reviews'),
      title,
      h('div', { class: 'row' },
        pill(data.request.sentAt ? statusOf() : 'draft'),
        h('span', { class: 'muted small' }, data.request.sentAt ? `Sent ${ago(data.request.sentAt)}` : `Started ${ago(data.request.createdAt)}`),
        data.reviewing ? link(`/review/${id}`, { class: 'small' }, 'Review it yourself') : null)
    )
    renderWho()
    renderItems()
    renderFooter()
  }

  function statusOf() {
    if (data.reviewers.some((p) => p.changes)) return 'changes'
    if (data.items.length && data.reviewers.length && data.reviewers.every((p) => p.approved === data.items.length)) return 'approved'
    return 'waiting'
  }

  root.append(
    head,
    h('section', { class: 'stack' },
      h('label', { class: 'label', for: 'team-note' }, 'A note for the pastors ', h('span', { class: 'muted' }, '(if they need one)')),
      note),
    who,
    h('section', { class: 'stack' }, h('h2', null, 'Photos and videos'), items, drop),
    footer
  )
  render()
  if (!data.request.title) requestAnimationFrame(() => title.focus())
  return { el: root, stop: () => window.removeEventListener('beforeunload', warn) }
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
    return h('div', { class: 'reviewer-row' }, h('b', null, p.name), d
      ? h('span', { class: `pill pill-${d.verdict === 'approved' ? 'approved' : 'changes'}` }, icon(d.verdict === 'approved' ? 'check' : 'pencil', 15), d.verdict === 'approved' ? 'Looks good' : 'Needs changes')
      : h('span', { class: 'pill pill-draft' }, 'Hasn’t answered'))
  })

  const progress = h('div', { class: 'stack', hidden: true, style: { gap: '8px' } })
  const replace = h('input', { type: 'file', accept: 'image/*,video/*,.heic,.heif,.mov,.pdf', class: 'visually-hidden', id: 'replace', onchange: async () => {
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
          h('span', { class: 'muted small' }, [kindWord(item.kind), v.width && v.height ? `${v.width} × ${v.height}` : null, v.duration ? clock(v.duration) : null, size(v.size || 0)].filter(Boolean).join(' · ')))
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
    h('label', { class: 'field' }, h('span', null, 'Mobile number'), phone),
    h('label', { class: 'field' }, h('span', null, 'Email ', h('span', { class: 'muted' }, '(if they’d rather)')), email),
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
    await tellDialog(app, [{ person: p, ...result }], `${firstName(p.name)}’s link`)
  } catch (error) {
    problem(error)
  }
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
    if (await confirmBox(`Send ${firstName(made.name)} their link?`, `${made.name} is on the list. Send them the link they’ll use to open reviews?`, 'Send the link')) {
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
    if (!p.seen_at) return 'Hasn’t opened a link yet'
    const where = p.device_names ? ` on ${p.device_names.split(',').join(' and ')}` : ''
    return `Last on the page ${ago(p.seen_at)}${where}`
  }

  const row = (p) => h('div', { class: 'person' },
    h('span', { class: 'avatar', 'aria-hidden': 'true' }, initial(p.name)),
    h('div', { class: 'stack', style: { gap: '2px', 'min-width': '0' } },
      h('span', { class: 'person-name' }, p.name, p.id === app.me.id ? h('span', { class: 'muted' }, ' (you)') : null),
      h('span', { class: 'muted small', style: { 'overflow-wrap': 'anywhere' } }, [p.phone, p.email].filter(Boolean).join(' · ') || 'No number or email yet'),
      h('span', { class: 'muted small' }, seen(p))
    ),
    h('div', { class: 'person-actions' },
      h('button', { type: 'button', class: 'btn btn-primary btn-small', onclick: async () => {
        await sendLink(app, p)
        await reload()
      } }, icon('link', 18), 'Send link'),
      h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => edit(p) }, icon('edit', 18), 'Edit'),
      p.devices ? h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: async () => {
        if (!(await confirmBox(`Sign ${firstName(p.name)} out everywhere?`, `Every phone and computer ${firstName(p.name)} used is signed out, and the links they were sent stop working. Send a new link to let them back in.`, 'Sign them out'))) return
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
      h('p', { class: 'lead' }, 'Nobody has a password. Each person gets a link by text or email, and the phone they open it on stays signed in.'),
      h('section', { class: 'stack' }, h('h2', null, 'Pastors and reviewers'),
        pastors.length ? h('div', { class: 'people' }, pastors.map(row)) : h('p', { class: 'muted' }, 'Nobody yet. Add the pastors who should look at photos and videos.')),
      h('section', { class: 'stack' }, h('h2', null, 'Media team'), h('div', { class: 'people' }, team.map(row)))
    )
  }

  await reload()
  return root
}
