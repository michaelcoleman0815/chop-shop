// What a pastor sees: what's waiting for them, then one photo or video at a time with two big answers.
// "Needs changes" opens a box to type or speak, and tapping the photo marks the spot. Nothing to learn.

import { h, icon, api, link, toast, problem, ago, firstName, kindWord, clock, fill } from './ui.js'
import { viewer, thumb, mosaic, atWords } from './media.js'
import { recorder } from './voice.js'

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1)

export function answeredMarks({ approved, changes }) {
  return [
    approved ? h('span', { class: 'mark-pill pill-approved' }, icon('check'), approved === 1 ? '1 looks good' : `${approved} look good`) : null,
    changes ? h('span', { class: 'mark-pill pill-changes' }, icon('pencil'), changes === 1 ? '1 needs changes' : `${changes} need changes`) : null
  ]
}

export async function pastorHome(app) {
  const { requests } = await api.get('/api/requests')
  const waiting = requests.filter((r) => r.count && r.mine.waiting > 0)
  const done = requests.filter((r) => r.count && r.mine.waiting === 0)
  const card = (r, open) => {
    const started = r.mine.approved + r.mine.changes > 0
    return link(`/r/${r.id}`, { class: 'rq' },
      mosaic(r.thumbs),
      h('div', { class: 'rq-body' },
        h('div', null,
          h('div', { class: 'rq-title' }, r.title || 'Photos and videos'),
          h('div', { class: 'rq-meta' }, `${r.things} · sent ${ago(r.sentAt)}`)
        ),
        open
          ? h('div', { class: 'rq-go' },
            h('span', { class: 'muted small' }, started ? `${r.mine.waiting} left to look at` : ''),
            h('span', { class: 'rq-cta' }, started ? 'Carry on' : 'Start', icon('chevron', 20)))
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
        `When ${app.team} sends you photos or videos to look at, you’ll get a text or email with a link, and they’ll show here too.`)),
    done.length ? h('section', { class: 'stack' }, h('h2', null, 'Finished'), h('div', { class: 'list' }, done.map((r) => card(r, false)))) : null
  )
}

// One review, one item at a time. Returns the page and a stop() for when the person leaves it.
export async function pastorReview(app, id, itemId) {
  const data = await api.get(`/api/requests/${id}`)
  const r = data.request
  const items = data.items
  const root = h('main', { class: 'page stack', id: 'main' })
  const verdictOf = (item) => item.current.decisions.find((d) => d.by === app.me.id)?.verdict || null
  let stopCurrent = () => {}

  if (!data.reviewing) {
    root.append(link('/', { class: 'back' }, icon('left', 20), 'All reviews'),
      h('h1', null, r.title || 'Photos and videos'),
      h('p', { class: 'lead' }, 'You weren’t asked to review this one.'))
    return { el: root }
  }
  if (!items.length) {
    root.append(link('/', { class: 'back' }, icon('left', 20), 'All reviews'),
      h('h1', null, r.title || 'Photos and videos'),
      h('p', { class: 'lead' }, 'There’s nothing in this review yet.'))
    return { el: root }
  }

  const dots = (here) => h('div', { class: 'dots', 'aria-hidden': 'true' }, items.map((item, k) => {
    const v = verdictOf(item)
    return h('span', { class: `dot${v === 'approved' ? ' good' : v === 'changes' ? ' change' : ''}${k === here ? ' here' : ''}` })
  }))

  function showItem(i) {
    stopCurrent()
    const item = items[i]
    const word = kindWord(item.kind)
    history.replaceState(null, '', `/r/${id}/${item.id}`)
    let verdict = verdictOf(item)
    let spot = null
    let timer = null

    const view = viewer(item, { onPoint: mark, onPin: (p) => light(p.id) })
    const pins = () => item.current.notes.map((n, k) => ({ id: n.id, x: n.x, y: n.y, t: n.t, n: k + 1 }))
    view.setPins(pins())

    const good = h('button', { type: 'button', class: 'answer answer-good', onclick: () => answer('approved') }, icon('check', 30, 'tick'), 'Looks good')
    const change = h('button', { type: 'button', class: 'answer answer-change', onclick: () => answer('changes') }, icon('pencil', 30), 'Needs changes')

    const words = h('textarea', {
      class: 'textarea', id: 'what', rows: 3,
      placeholder: item.kind === 'video' ? 'For example: the music is too loud at the start' : 'For example: please crop out the person on the left'
    })
    const voice = recorder({ max: app.maxVoiceSeconds })
    const where = h('div', { class: 'where' })
    const pointer = item.kind === 'video'
      ? h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => view.point(true) }, icon('pin', 20), 'Point at the picture')
      : null
    const send = h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: () => sendNote() }, icon('send', 20), 'Send this note')
    const composer = h('section', { class: 'composer', 'aria-labelledby': 'what-label' },
      h('label', { class: 'label', for: 'what', id: 'what-label' }, 'What should change?'),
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
    const reflect = () => {
      good.setAttribute('aria-pressed', String(verdict === 'approved'))
      change.setAttribute('aria-pressed', String(verdict === 'changes'))
      composer.hidden = !(verdict === 'changes' || spot || draft() || item.current.notes.length)
    }
    const draft = () => Boolean(words.value.trim() || voice.value() || voice.recording())
    const progress = h('div', { class: 'progress-line' }, h('span', { class: 'count' }, `${capital(word)} ${i + 1} of ${items.length}`), dots(i))
    const redraw = () => fill(progress, h('span', { class: 'count' }, `${capital(word)} ${i + 1} of ${items.length}`), dots(i))

    function mark(point) {
      spot = point
      view.setPending(point)
      fill(where, h('span', { class: 'where-chip' },
        icon('pin', 18),
        point.t !== null && point.t !== undefined ? `Spot marked at ${clock(point.t)}` : 'Spot marked',
        h('button', { type: 'button', 'aria-label': 'Take the spot away', onclick: unmark }, icon('x', 18))
      ))
      reflect()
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

    async function answer(next) {
      const was = verdict
      verdict = next
      reflect()
      clearTimeout(timer)
      try {
        await api.put(`/api/versions/${item.current.id}/decision`, { verdict: next })
        item.current.decisions = [{ by: app.me.id, verdict: next }]
        redraw()
        if (next === 'approved' && !draft()) {
          // A moment to see the answer took, then on to the next one.
          timer = setTimeout(() => forward(), 700)
        } else if (next === 'changes') {
          composer.scrollIntoView({ block: 'center', behavior: 'smooth' })
        }
      } catch (error) {
        verdict = was
        reflect()
        problem(error)
      }
    }

    async function sendNote() {
      if (voice.recording()) await voice.stop()
      const said = words.value.trim()
      const take = voice.value()
      if (!said && !take) {
        toast('Type what should change, or record a voice note.', { bad: true })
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
          verdict = result.verdict
          item.current.decisions = [{ by: app.me.id, verdict }]
          redraw()
        }
        words.value = ''
        voice.clear()
        unmark()
        drawNotes()
        view.setPins(pins())
        reflect()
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
      fill(notes, ...(list.length ? [h('h2', null, `Your notes on this ${word}`)] : []), ...list.map((n, k) => h('article', { class: 'note', dataset: { id: n.id } },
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
    }

    async function removeNote(n) {
      try {
        await api.del(`/api/notes/${n.id}`)
        item.current.notes = item.current.notes.filter((x) => x.id !== n.id)
        drawNotes()
        view.setPins(pins())
        reflect()
      } catch (error) {
        problem(error)
      }
    }

    async function forward() {
      clearTimeout(timer)
      if (draft() && !(await sendNote())) return
      if (i < items.length - 1) showItem(i + 1)
      else showDone()
    }

    const last = i === items.length - 1
    const next = h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: forward },
      last ? 'Finish' : `Next ${kindWord(items[i + 1].kind)}`, icon('right', 20))
    const back = i > 0
      ? h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => showItem(i - 1) }, icon('left', 20), 'Back')
      : null

    fill(root,
      link('/', { class: 'back' }, icon('left', 20), 'All reviews'),
      h('div', { class: 'stack', style: { gap: '10px' } },
        h('h1', { class: 'h-small' }, r.title || 'Photos and videos'),
        progress
      ),
      i === 0 && r.note ? h('div', { class: 'callout' }, h('div', { class: 'callout-label' }, `From ${app.team}`), h('p', { class: 'said' }, r.note)) : null,
      view.el,
      h('p', { class: 'question' }, item.kind === 'photo' ? 'Does this photo look right?' : item.kind === 'video' ? 'Does this video look right?' : 'Does this look right?'),
      h('div', { class: 'answers' }, good, change),
      composer,
      notes,
      h('div', { class: back ? 'step-nav' : '' }, back, next)
    )
    drawNotes()
    reflect()
    window.scrollTo({ top: 0 })
    stopCurrent = () => {
      clearTimeout(timer)
      view.stop()
      voice.stop()
    }
  }

  function showDone() {
    stopCurrent()
    stopCurrent = () => {}
    history.replaceState(null, '', `/r/${id}`)
    const said = items.map(verdictOf)
    const approved = said.filter((v) => v === 'approved').length
    const changes = said.filter((v) => v === 'changes').length
    const waiting = items.length - approved - changes
    fill(root,
      link('/', { class: 'back' }, icon('left', 20), 'All reviews'),
      h('div', { class: 'thanks' },
        waiting ? null : h('div', { class: 'thanks-mark' }, icon('check', 44)),
        h('h1', null, waiting ? 'Almost done' : `Thank you, ${firstName(app.me.name)}.`),
        h('p', { class: 'lead' }, waiting
          ? (waiting === 1 ? 'One is still waiting for an answer. It’s the one without a mark below.' : `${waiting} are still waiting for an answer: the ones without a mark below.`)
          : `You’ve looked at ${items.length === 1 ? 'it' : `all ${items.length}`}. ${app.team} can see your answers now.`),
        h('div', { class: 'marks' }, answeredMarks({ approved, changes })),
        h('div', { class: 'grid-thumbs' }, items.map((item, k) => {
          const v = said[k]
          return h('a', {
            href: `/r/${id}/${item.id}`,
            'aria-label': `${capital(kindWord(item.kind))} ${k + 1}: ${v === 'approved' ? 'looks good' : v === 'changes' ? 'needs changes' : 'not answered yet'}`,
            onclick: (event) => {
              event.preventDefault()
              showItem(k)
            }
          }, thumb(item.current, item.kind), v ? h('span', { class: `corner ${v === 'approved' ? 'good' : 'change'}` }, icon(v === 'approved' ? 'check' : 'pencil')) : null)
        })),
        h('p', { class: 'muted small' }, 'Tap any of them to look again or change your answer.'),
        link('/', { class: 'btn btn-primary' }, 'Back to the list')
      )
    )
    window.scrollTo({ top: 0 })
  }

  const start = itemId ? items.findIndex((i) => i.id === itemId) : items.findIndex((i) => !verdictOf(i))
  if (start >= 0) showItem(start)
  else if (itemId) showItem(0)
  else showDone()
  return { el: root, stop: () => stopCurrent() }
}
