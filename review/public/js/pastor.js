// What a pastor sees: what's waiting for them, then the review.
//
// A handful of things (a sermon clip, a few graphics) come one at a time, with two big answers. A Sunday's
// photos come by the hundred, so a big review is a grid instead: the pastor taps each photo they approve and a
// check appears (or checks them all and unticks the few that shouldn't go out), a magnifier opens one full
// screen, and Send my answers counts whatever is still unchecked as not approved.

import { h, icon, api, link, toast, problem, ago, firstName, kindWord, clock, fill, fileUrl, confirmBox } from './ui.js'
import { notifyCard } from './notify.js'
import { viewer, thumb, mosaic, atWords } from './media.js'
import { recorder } from './voice.js'

// More than this many, and the review is a grid (the server's gridAfter, from /api/me).
export const BULK = 10
const gridAfter = (app) => app.gridAfter ?? BULK

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1)

export function answeredMarks({ approved = 0, changes = 0, out = 0 }) {
  return [
    approved ? h('span', { class: 'mark-pill pill-approved' }, icon('check'), `${approved} approved`) : null,
    out ? h('span', { class: 'mark-pill pill-out' }, icon('x'), `${out} not approved`) : null,
    changes ? h('span', { class: 'mark-pill pill-changes' }, icon('pencil'), changes === 1 ? '1 needs changes' : `${changes} need changes`) : null
  ]
}

export async function pastorHome(app) {
  const { requests } = await api.get('/api/requests')
  const waiting = requests.filter((r) => r.count && (r.mine.waiting > 0 || !r.mine.finished))
  const done = requests.filter((r) => r.count && r.mine.waiting === 0 && r.mine.finished)
  const card = (r, open) => {
    const started = r.mine.approved + r.mine.changes + r.mine.out > 0
    const bulk = r.count > gridAfter(app)
    return link(`/r/${r.id}`, { class: 'rq' },
      mosaic(r.thumbs),
      h('div', { class: 'rq-body' },
        h('div', null,
          h('div', { class: 'rq-title' }, r.title || 'Photos and videos'),
          h('div', { class: 'rq-meta' }, `${r.things} · sent ${ago(r.sentAt)}`)
        ),
        open
          ? h('div', { class: 'rq-go' },
            h('span', { class: 'muted small' }, bulk ? (started ? `${r.mine.approved} approved so far` : 'Check the ones you approve') : started ? `${r.mine.waiting} left to look at` : ''),
            h('span', { class: 'rq-cta' }, started ? 'Carry on' : bulk ? 'Look through them' : 'Start', icon('chevron', 20)))
          : h('div', { class: 'marks' }, answeredMarks(r.mine))
      )
    )
  }
  return h('main', { class: 'page stack-lg', id: 'main' },
    h('div', { class: 'stack' },
      h('h1', null, `Hello, ${firstName(app.me.name)}.`),
      h('p', { class: 'lead' }, waiting.length === 0
        ? 'Nothing is waiting for you right now.'
        : waiting.length === 1 ? 'One review is waiting for you.' : `${waiting.length} reviews are waiting for you.`)
    ),
    waiting.length
      ? h('div', { class: 'list' }, waiting.map((r) => card(r, true)))
      : h('div', { class: 'card' }, h('p', null,
        `When ${app.team} sends you photos or videos to look at, they’ll show here, and you’ll get an email (and a notification, if you turn them on).`)),
    // Offered, never needed: below everything, one line, and gone for a month with No thanks.
    notifyCard(app),
    done.length ? h('section', { class: 'stack' }, h('h2', null, 'Finished'), h('div', { class: 'list' }, done.map((r) => card(r, false)))) : null
  )
}

// The box for saying what should change on one item, and the notes already sent on it. The single view and
// the full-screen one both use it.
function changeBox(app, item, view, { onVerdict = () => {}, onNotes = () => {} } = {}) {
  const word = kindWord(item.kind)
  let spot = null
  const words = h('textarea', {
    class: 'textarea', id: `what-${item.id}`, rows: 3,
    placeholder: item.kind === 'video' ? 'For example: the music is too loud at the start' : 'For example: please crop out the person on the left'
  })
  const voice = recorder({ max: app.maxVoiceSeconds })
  const where = h('div', { class: 'where' })
  const pointer = item.kind === 'video'
    ? h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => view.point(true) }, icon('pin', 20), 'Point at the picture')
    : null
  const send = h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: () => sendNote() }, icon('send', 20), 'Send this note')
  const composer = h('section', { class: 'composer', 'aria-label': 'What should change?' },
    h('label', { class: 'label', for: words.id }, 'What should change?'),
    words,
    voice.el,
    h('p', { class: 'hint' }, item.kind === 'photo'
      ? 'You can also tap the photo to show the spot.'
      : item.kind === 'video' ? 'Pause the video where it needs changing, and your note will say the time.' : ''),
    where,
    pointer,
    send
  )
  const notes = h('div', { class: 'notes' })
  const pins = () => item.current.notes.map((n, k) => ({ id: n.id, x: n.x, y: n.y, t: n.t, n: k + 1 }))

  function mark(point) {
    spot = point
    view.setPending(point)
    fill(where, h('span', { class: 'where-chip' },
      icon('pin', 18),
      point.t !== null && point.t !== undefined ? `Spot marked at ${clock(point.t)}` : 'Spot marked',
      h('button', { type: 'button', 'aria-label': 'Take the spot away', onclick: unmark }, icon('x', 18))
    ))
    composer.hidden = false
    composer.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
  function unmark() {
    spot = null
    view.setPending(null)
    fill(where)
  }
  function light(noteId) {
    view.light(noteId)
    for (const el of notes.querySelectorAll('.note')) el.classList.toggle('lit', el.dataset.id === noteId)
    notes.querySelector(`[data-id="${noteId}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
  const draft = () => Boolean(words.value.trim() || voice.value() || voice.recording() || spot)

  async function sendNote() {
    if (voice.recording()) await voice.stop()
    const said = words.value.trim()
    const take = voice.value()
    if (!said && !take) {
      toast(spot ? 'Say what should change at that spot: type it, or record a voice note.' : 'Type what should change, or record a voice note.', { bad: true })
      return false
    }
    const form = new FormData()
    form.set('text', said)
    if (take) {
      form.set('voice', take.blob, 'voice')
      form.set('seconds', String(take.seconds))
    }
    if (spot) {
      form.set('x', String(spot.x))
      form.set('y', String(spot.y))
    }
    // A note on a video says when in it, if the pastor has played it or marked a spot.
    const t = spot?.t ?? view.time()
    if (item.kind === 'video' && t !== null && (spot || t > 0.2)) form.set('t', String(t))
    send.disabled = true
    try {
      const result = await api.form(`/api/versions/${item.current.id}/notes`, form)
      item.current.notes.push(result.note)
      if (result.verdict) {
        item.current.decisions = [{ by: app.me.id, verdict: result.verdict }]
        onVerdict(result.verdict)
      }
      words.value = ''
      voice.clear()
      unmark()
      drawNotes()
      toast(`Note sent to ${app.team}`)
      return true
    } catch (error) {
      problem(error)
      return false
    } finally {
      send.disabled = false
    }
  }

  function drawNotes() {
    const list = item.current.notes
    view.setPins(pins())
    fill(notes, list.length ? h('h2', null, `Your notes on this ${word}`) : null, list.map((n, k) => h('article', { class: 'note', dataset: { id: n.id } },
      h('span', { class: 'badge-pin', 'aria-label': `Note ${k + 1}` }, String(k + 1)),
      h('div', { class: 'note-body' },
        h('div', { class: 'note-head' },
          h('span', { class: 'muted small' }, ago(n.at)),
          n.t !== null && n.t !== undefined ? h('button', { type: 'button', class: 'at', onclick: () => view.seek(n.t) }, icon('clock', 15), atWords(n.t)) : null
        ),
        n.text ? h('p', { class: 'said' }, n.text) : null,
        n.voice ? h('audio', { controls: true, preload: 'none', src: `/api/notes/${n.id}/voice` }) : null,
        h('div', { class: 'note-actions' },
          h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => removeNote(n) }, icon('trash', 18), 'Delete this note'))
      )
    )))
    onNotes(list.length)
  }

  async function removeNote(n) {
    try {
      await api.del(`/api/notes/${n.id}`)
      item.current.notes = item.current.notes.filter((x) => x.id !== n.id)
      drawNotes()
    } catch (error) {
      problem(error)
    }
  }

  drawNotes()
  return {
    composer,
    notes,
    mark,
    light,
    draft,
    sendNote,
    show: (open) => (composer.hidden = !open),
    stop: () => voice.stop()
  }
}

// One review. Returns the page and a stop() for when the person leaves it.
export async function pastorReview(app, id, itemId) {
  const data = await api.get(`/api/requests/${id}`)
  const r = data.request
  const items = data.items
  const root = h('main', { class: 'page stack', id: 'main' })
  const verdictOf = (item) => item.current.decisions.find((d) => d.by === app.me.id)?.verdict || null
  const setVerdict = (item, verdict) => (item.current.decisions = verdict ? [{ by: app.me.id, verdict }] : [])
  let stopCurrent = () => {}
  let sent = data.finished
  const bulk = items.length > gridAfter(app)

  if (!data.reviewing || !items.length) {
    root.append(link('/', { class: 'back' }, icon('left', 20), 'All reviews'),
      h('h1', null, r.title || 'Photos and videos'),
      h('p', { class: 'lead' }, data.reviewing ? 'There’s nothing in this review yet.' : 'You weren’t asked to review this one.'))
    return { el: root }
  }

  const tally = () => {
    const out = { approved: 0, changes: 0, out: 0, waiting: 0 }
    for (const item of items) out[verdictOf(item) || 'waiting'] += 1
    return out
  }

  // ---------- A few things: one at a time ----------

  const dots = (here) => h('div', { class: 'dots', 'aria-hidden': 'true' }, items.map((item, k) => {
    const v = verdictOf(item)
    return h('span', { class: `dot${v === 'approved' ? ' good' : v === 'changes' ? ' change' : v === 'out' ? ' out' : ''}${k === here ? ' here' : ''}` })
  }))

  function showItem(i) {
    stopCurrent()
    const item = items[i]
    const word = kindWord(item.kind)
    history.replaceState(null, '', `/r/${id}/${item.id}`)
    let timer = null
    let box = null
    const view = viewer(item, { onPoint: (p) => box.mark(p), onPin: (p) => box.light(p.id) })
    const good = h('button', { type: 'button', class: 'answer answer-good', onclick: () => answer('approved') }, icon('check', 30, 'tick'), 'Approve')
    const change = h('button', { type: 'button', class: 'answer answer-change', onclick: () => answer('changes') }, icon('pencil', 30), 'Needs changes')
    const progress = h('div', { class: 'progress-line' })
    const reflect = () => {
      const v = verdictOf(item)
      good.setAttribute('aria-pressed', String(v === 'approved'))
      change.setAttribute('aria-pressed', String(v === 'changes'))
      box.show(v === 'changes' || box.draft() || item.current.notes.length > 0)
      fill(progress, h('span', { class: 'count' }, `${capital(word)} ${i + 1} of ${items.length}`), dots(i))
    }
    box = changeBox(app, item, view, { onVerdict: reflect, onNotes: () => box && reflect() })

    async function answer(next) {
      const was = verdictOf(item)
      setVerdict(item, next)
      reflect()
      clearTimeout(timer)
      try {
        await api.put(`/api/versions/${item.current.id}/decision`, { verdict: next })
        if (next === 'approved' && !box.draft()) timer = setTimeout(forward, 700)
        else if (next === 'changes') box.composer.scrollIntoView({ block: 'center', behavior: 'smooth' })
      } catch (error) {
        setVerdict(item, was)
        reflect()
        problem(error)
      }
    }

    async function forward() {
      clearTimeout(timer)
      if (box.draft() && !(await box.sendNote())) return
      if (i < items.length - 1) showItem(i + 1)
      else showDone()
    }

    const last = i === items.length - 1
    const next = h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: forward },
      last ? 'Finish' : `Next ${kindWord(items[i + 1].kind)}`, icon('right', 20))
    const back = i > 0 ? h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => showItem(i - 1) }, icon('left', 20), 'Back') : null

    fill(root,
      link('/', { class: 'back' }, icon('left', 20), 'All reviews'),
      h('div', { class: 'stack', style: { gap: '10px' } }, h('h1', { class: 'h-small' }, r.title || 'Photos and videos'), progress),
      i === 0 && r.note ? h('div', { class: 'callout' }, h('div', { class: 'callout-label' }, `From ${app.team}`), h('p', { class: 'said' }, r.note)) : null,
      view.el,
      h('p', { class: 'question' }, item.kind === 'photo' ? 'Does this photo look right?' : item.kind === 'video' ? 'Does this video look right?' : 'Does this look right?'),
      h('div', { class: 'answers' }, good, change),
      box.composer,
      box.notes,
      h('div', { class: back ? 'step-nav' : '' }, back, next)
    )
    reflect()
    window.scrollTo({ top: 0 })
    stopCurrent = () => {
      clearTimeout(timer)
      view.stop()
      box.stop()
    }
  }

  // ---------- Finished ----------

  function showDone() {
    stopCurrent()
    stopCurrent = () => {}
    history.replaceState(null, '', `/r/${id}`)
    const t = tally()
    fill(root,
      link('/', { class: 'back' }, icon('left', 20), 'All reviews'),
      h('div', { class: 'thanks' },
        t.waiting ? null : h('div', { class: 'thanks-mark' }, icon('check', 44)),
        h('h1', null, t.waiting ? 'Almost done' : `Thank you, ${firstName(app.me.name)}.`),
        h('p', { class: 'lead' }, t.waiting
          ? (t.waiting === 1 ? 'One is still waiting for an answer. It’s the one without a mark below.' : `${t.waiting} are still waiting for an answer: the ones without a mark below.`)
          : bulk
            ? `You approved ${t.approved} of ${items.length}. ${app.team} can see your answers now.`
            : `You’ve looked at ${items.length === 1 ? 'it' : `all ${items.length}`}. ${app.team} can see your answers now.`),
        h('div', { class: 'marks' }, answeredMarks(t)),
        bulk
          ? h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => showGrid() }, 'Look at them again')
          : h('div', { class: 'grid-thumbs' }, items.map((item, k) => {
            const v = verdictOf(item)
            return h('a', {
              href: `/r/${id}/${item.id}`,
              'aria-label': `${capital(kindWord(item.kind))} ${k + 1}: ${v === 'approved' ? 'looks good' : v === 'changes' ? 'needs changes' : 'not answered yet'}`,
              onclick: (event) => {
                event.preventDefault()
                showItem(k)
              }
            }, thumb(item.current, item.kind), corner(v))
          })),
        bulk ? null : h('p', { class: 'muted small' }, 'Tap any of them to look again or change your answer.'),
        link('/', { class: 'btn btn-primary' }, 'Back to the list')
      )
    )
    window.scrollTo({ top: 0 })
  }

  function corner(v) {
    if (!v) return null
    const look = { approved: ['good', 'check'], changes: ['change', 'pencil'], out: ['out', 'x'] }[v]
    return h('span', { class: `corner ${look[0]}` }, icon(look[1]))
  }

  // ---------- Many photos: check the ones you approve ----------

  const tiles = new Map()
  const bar = h('div', { class: 'finish-bar' })
  // Before the answers are sent, an unchecked photo isn't answered yet; after, it's not approved.
  const unchecked = () => (sent ? 'out' : null)

  function tile(item, k) {
    const v = verdictOf(item)
    const checked = v === 'approved'
    const word = kindWord(item.kind)
    const state = checked ? 'approved' : v === 'changes' ? 'needs changes' : v === 'out' ? 'not approved' : 'not checked'
    const el = h('div', { class: 'cull-tile', dataset: { v: v || '' } },
      h('button', {
        type: 'button', class: 'cull-check', 'aria-pressed': String(checked),
        'aria-label': `${capital(word)} ${k + 1}, ${state}`,
        onclick: () => toggle(item, k)
      },
      thumb(item.current, item.kind),
      h('span', { class: 'check-mark', 'aria-hidden': 'true' }, checked ? icon('check', 18) : v === 'changes' ? icon('pencil', 16) : null)),
      item.kind === 'video' && item.current.duration ? h('span', { class: 'tag' }, clock(item.current.duration)) : null,
      item.current.notes.length ? h('span', { class: 'tag tag-notes' }, icon('message', 12), String(item.current.notes.length)) : null,
      h('button', { type: 'button', class: 'cull-look', 'aria-label': `See ${word} ${k + 1} bigger`, onclick: () => openLarge(k) }, icon('zoom', 18)))
    const old = tiles.get(item.id)
    if (old) old.replaceWith(el)
    tiles.set(item.id, el)
    return el
  }

  async function toggle(item, k) {
    const was = verdictOf(item)
    const next = was === 'approved' ? unchecked() : 'approved'
    setVerdict(item, next)
    tile(item, k)
    drawBar()
    try {
      await api.put(`/api/versions/${item.current.id}/decision`, { verdict: next })
    } catch (error) {
      setVerdict(item, was)
      tile(item, k)
      drawBar()
      problem(error)
    }
  }

  async function all(what, button) {
    button.disabled = true
    try {
      await api.post(`/api/requests/${id}/all`, { do: what })
      for (const item of items) {
        const v = verdictOf(item)
        if (what === 'check' && !v) setVerdict(item, 'approved')
        if (what === 'uncheck' && v === 'approved') setVerdict(item, null)
        if (what === 'send' && !v) setVerdict(item, 'out')
      }
      if (what === 'send') {
        sent = true
        return showDone()
      }
      items.forEach(tile)
      drawBar()
    } catch (error) {
      problem(error)
      button.disabled = false
    }
  }

  async function send(event) {
    const button = event.currentTarget
    const t = tally()
    if (t.waiting && !(await confirmBox(
      'Send your answers?',
      `You approved ${t.approved} of ${items.length}. The ${t.waiting === 1 ? 'one' : t.waiting} you didn’t check won’t go out.`,
      'Send my answers'
    ))) return
    all('send', button)
  }

  function drawBar() {
    const t = tally()
    const everything = t.approved === items.length
    fill(bar,
      h('div', { class: 'row-between' },
        h('span', { class: 'bar-count' }, h('b', null, `${t.approved} of ${items.length}`), ' approved',
          t.changes ? h('span', { class: 'muted' }, ` · ${t.changes} need${t.changes === 1 ? 's' : ''} changes`) : null),
        h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: (event) => all(everything ? 'uncheck' : 'check', event.currentTarget) },
          icon(everything ? 'x' : 'check', 18), everything ? 'Uncheck all' : 'Check all')),
      t.waiting || !sent
        ? h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: send }, icon('send', 20), sent ? 'Send the rest' : 'Send my answers')
        : h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: showDone }, icon('check', 20), 'Done')
    )
  }

  function showGrid(focusOn) {
    stopCurrent()
    stopCurrent = () => {}
    history.replaceState(null, '', `/r/${id}`)
    tiles.clear()
    const photos = items.every((i) => i.kind === 'photo')
    fill(root,
      link('/', { class: 'back' }, icon('left', 20), 'All reviews'),
      h('div', { class: 'stack', style: { gap: '10px' } },
        h('h1', { class: 'h-small' }, r.title || 'Photos and videos'),
        h('p', { class: 'lead' }, `${r.things}. Tap each ${photos ? 'photo' : 'one'} you approve and a check appears. To see one bigger, tap the magnifier in its corner.`)),
      r.note ? h('div', { class: 'callout' }, h('div', { class: 'callout-label' }, `From ${app.team}`), h('p', { class: 'said' }, r.note)) : null,
      h('div', { class: 'cull' }, items.map(tile)),
      bar
    )
    drawBar()
    if (focusOn !== undefined) tiles.get(items[focusOn]?.id)?.scrollIntoView({ block: 'center' })
    else window.scrollTo({ top: 0 })
  }

  // Full screen: the photo as large as the phone allows, swipe or the arrows for the next, and the two answers.
  function openLarge(start) {
    let index = start
    let view = null
    let box = null
    let timer = null
    const dlg = h('dialog', { class: 'lightbox', 'aria-label': r.title || 'Photos and videos' })
    const preload = new Image()

    function answers(item) {
      const v = verdictOf(item)
      const button = (verdict, name, label) => h('button', {
        type: 'button', class: `answer answer-${verdict === 'approved' ? 'good' : 'change'}`,
        'aria-pressed': String(v === verdict), onclick: () => answer(verdict)
      }, icon(name, 28), label)
      return h('div', { class: 'answers' },
        button('approved', 'check', v === 'approved' ? 'Approved' : 'Approve'),
        button('changes', 'pencil', 'Needs changes'))
    }

    function draw() {
      view?.stop()
      box?.stop()
      clearTimeout(timer)
      const item = items[index]
      const v = verdictOf(item)
      view = viewer(item, { maxHeight: 0.56, onPoint: (p) => box.mark(p), onPin: (p) => box.light(p.id) })
      box = changeBox(app, item, view, { onVerdict: () => refresh(item) })
      const panelAnswers = answers(item)
      fill(dlg,
        h('div', { class: 'lb-top' },
          h('button', { type: 'button', class: 'btn btn-plain lb-close', onclick: close }, icon('grid', 20), 'All photos'),
          h('span', { class: 'lb-count' }, `${index + 1} of ${items.length}`)),
        h('div', { class: 'lb-stage' },
          view.el,
          index > 0 ? h('button', { type: 'button', class: 'lb-arrow lb-prev', 'aria-label': 'Previous', onclick: () => step(-1) }, icon('left', 24)) : null,
          index < items.length - 1 ? h('button', { type: 'button', class: 'lb-arrow lb-next', 'aria-label': 'Next', onclick: () => step(1) }, icon('right', 24)) : null),
        h('div', { class: 'lb-panel' }, panelAnswers, box.composer, box.notes)
      )
      box.show(v === 'changes' || item.current.notes.length > 0)
      const next = items[index + 1]
      if (next?.kind === 'photo') preload.src = fileUrl(next.current.id, next.current.view ? 'view' : 'original')
      dlg.scrollTop = 0
    }

    function refresh(item) {
      tile(item, items.indexOf(item))
      drawBar()
      const panel = dlg.querySelector('.lb-panel')
      if (panel && items[index] === item) panel.firstChild.replaceWith(answers(item))
    }

    async function answer(asked) {
      const item = items[index]
      const was = verdictOf(item)
      // Approve again on an approved photo takes the check off, as in the grid.
      const verdict = asked === 'approved' && was === 'approved' ? unchecked() : asked
      setVerdict(item, verdict)
      refresh(item)
      clearTimeout(timer)
      try {
        await api.put(`/api/versions/${item.current.id}/decision`, { verdict })
        if (verdict === 'changes') {
          box.show(true)
          box.composer.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        } else if (verdict === 'approved' && !box.draft()) {
          // On to the next, quickly: most photos get one glance.
          timer = setTimeout(() => (index < items.length - 1 ? step(1) : close()), 380)
        }
      } catch (error) {
        setVerdict(item, was)
        refresh(item)
        problem(error)
      }
    }

    async function step(by) {
      if (box.draft() && !(await box.sendNote())) return
      const to = index + by
      if (to < 0 || to >= items.length) return
      index = to
      draw()
    }

    async function close() {
      if (box?.draft() && !(await box.sendNote())) return
      clearTimeout(timer)
      view?.stop()
      box?.stop()
      if (dlg.open) dlg.close()
      dlg.remove()
      stopCurrent = () => {}
      tiles.get(items[index].id)?.scrollIntoView({ block: 'center' })
    }

    // Swipe left or right on the picture. A video's own controls, or marking a spot, take the touch instead.
    let touch = null
    dlg.addEventListener('touchstart', (event) => {
      if (!event.target.closest('.lb-stage') || event.target.closest('video, .tap-layer') || event.touches.length > 1) return (touch = null)
      touch = { x: event.touches[0].clientX, y: event.touches[0].clientY }
    }, { passive: true })
    dlg.addEventListener('touchend', (event) => {
      if (!touch) return
      const dx = event.changedTouches[0].clientX - touch.x
      const dy = event.changedTouches[0].clientY - touch.y
      touch = null
      if (Math.abs(dx) > 60 && Math.abs(dy) < 60) step(dx < 0 ? 1 : -1)
    })
    dlg.addEventListener('keydown', (event) => {
      if (event.target.closest('textarea, input')) return
      if (event.key === 'ArrowRight') step(1)
      if (event.key === 'ArrowLeft') step(-1)
    })
    dlg.addEventListener('cancel', (event) => {
      event.preventDefault()
      close()
    })

    document.body.append(dlg)
    dlg.showModal()
    draw()
    stopCurrent = () => close()
  }

  // ---------- Where to start ----------

  if (bulk) {
    const at = itemId ? items.findIndex((i) => i.id === itemId) : -1
    if (!itemId && sent && !tally().waiting) showDone()
    else showGrid()
    if (at >= 0) openLarge(at)
  } else {
    const start = itemId ? items.findIndex((i) => i.id === itemId) : items.findIndex((i) => !verdictOf(i))
    if (start >= 0) showItem(start)
    else if (itemId) showItem(0)
    else showDone()
  }
  return { el: root, stop: () => stopCurrent() }
}
