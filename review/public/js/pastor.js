// What a pastor sees: what's waiting for them, then the review.
//
// A handful of things (a sermon clip, a few graphics) come one at a time, with two big answers. A Sunday's
// photos come by the hundred, so a big review is a grid instead: the circle in a photo's corner approves it (or
// Check all, then untick the few that shouldn't go out), and tapping the photo opens it full screen with the
// same two answers. Tapping a picture only ever makes it bigger. Needs changes always asks what should change.
//
// Either size ends the same way: what was approved, what needs changes and what hasn't been looked at, with a
// way to look at those, then Send my answers.

import { h, icon, api, link, go, toast, problem, ago, firstName, kindWord, clock, fill, fileUrl, confirmBox, backCloses, arrive, shut } from './ui.js'
import { notifyCard } from './notify.js'
import { folderList } from './folders.js'
import { keepFiling } from './filing.js'
import { viewer, thumb, cover, mosaic, shape, atWords } from './media.js'
import { recorder } from './voice.js'

// More than this many, and the review is a grid (the server's gridAfter, from /api/me).
export const BULK = 10
const gridAfter = (app) => app.gridAfter ?? BULK

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1)
const touch = () => window.matchMedia?.('(pointer: coarse)').matches

export function answeredMarks({ approved = 0, changes = 0, out = 0 }) {
  return [
    approved ? h('span', { class: 'mark-pill pill-approved' }, icon('check'), `${approved} approved`) : null,
    out ? h('span', { class: 'mark-pill pill-out' }, icon('x'), `${out} not approved`) : null,
    changes ? h('span', { class: 'mark-pill pill-changes' }, icon('pencil'), changes === 1 ? '1 needs changes' : `${changes} need changes`) : null
  ]
}

export async function pastorHome(app) {
  const [{ requests }, { folders }] = await Promise.all([api.get('/api/requests'), app.folders ? api.get('/api/folders') : { folders: [] }])
  const waiting = requests.filter((r) => r.count && (r.mine.waiting > 0 || !r.mine.finished))
  const done = requests.filter((r) => r.count && r.mine.waiting === 0 && r.mine.finished)
  // One thing to do on each, and how far along it is: Start, Continue: 15 of 60, or Finish.
  const words = (r, answered = 0) => h('div', null,
    h('div', { class: 'rq-title' }, r.title || 'Photos and videos'),
    h('div', { class: 'rq-meta' }, `${r.things} · `,
      h('span', { class: 'not-phone' }, `sent ${ago(r.sentAt)}`),
      h('span', { class: 'phone-only' }, answered ? `${answered} done` : ago(r.sentAt))))
  // On a phone only the first has its big picture and its button; the ones after it are a quiet list.
  const open = (r, k) => {
    const answered = Math.max(0, r.count - r.mine.waiting)
    return link(`/r/${r.id}`, { class: `tile${k === 0 ? ' first' : ''}` },
      cover(r.thumbs, r.tall),
      h('div', { class: 'tile-body' },
        words(r, answered),
        h('div', { class: 'rq-go' },
          h('span', { class: 'rq-bar', 'aria-hidden': 'true' }, h('span', { style: { width: `${Math.round((answered / r.count) * 100)}%` } })),
          h('span', { class: 'rq-cta' },
            answered === 0 ? 'Start' : answered < r.count ? ['Continue', h('span', { class: 'not-phone' }, `: ${answered} of ${r.count}`)] : 'Finish',
            icon('right', 18)))))
  }
  const finished = (r) => link(`/r/${r.id}`, { class: 'rq' },
    mosaic(r.thumbs),
    h('div', { class: 'rq-body' }, words(r), h('div', { class: 'marks' }, answeredMarks(r.mine))))
  return h('main', { class: 'page wide stack-lg', id: 'main' },
    h('div', { class: 'hello' },
      h('h1', null, `Hello, ${firstName(app.me.name)}.`),
      h('p', { class: 'lead' }, waiting.length === 0
        ? 'Nothing is waiting for you right now.'
        : waiting.length === 1 ? 'One review is waiting for you.' : `${waiting.length} reviews are waiting for you.`)
    ),
    waiting.length
      ? h('div', { class: `tiles${waiting.length === 1 ? ' only' : ''}` }, waiting.map(open))
      : h('div', { class: 'card' }, h('p', null,
        `When ${app.team} sends you photos or videos to look at, they’ll show here, and your phone will let you know.`)),
    folders.length ? h('section', { class: 'stack' },
      h('h2', null, 'Folders'),
      folderList(folders.slice(0, 4), { side: true }),
      folders.length > 4 ? link('/folders', { class: 'btn btn-quiet btn-small', style: { 'justify-self': 'start' } }, `All ${folders.length} folders`) : null) : null,
    done.length ? h('section', { class: 'stack' }, h('h2', null, 'Finished'), h('div', { class: 'list' }, done.map(finished))) : null,
    notifyCard(app, { offer: true })
  )
}

// What someone has to say about one item, opened by Needs changes (what should change) or Disapprove (why it shouldn't
// go out): typed words or a voice note (Save note waits for one of them), and the spot, if it helps, through Show the
// spot. Cancel puts everything back as it was. Below it,
// the notes already saved. The single view and the full-screen one both use it.
// A newer version of this one went up while it was open: answers to the old one are refused.
const newerVersion = (error) => error?.code === 'old-version'

const ASKS = {
  changes: {
    title: 'What should change?', need: 'Type what should change, or record a voice note.', first: 'Say what should change first, or tap Cancel.',
    when: 'Pause the video where it needs changing, and your note will say the time.',
    video: 'For example: the music is too loud at the start', photo: 'For example: please crop out the person on the left'
  },
  out: {
    title: 'Why shouldn’t this go out?', need: 'Type why, or record a voice note.', first: 'Say why first, or tap Cancel.',
    when: 'Pause the video at the part you mean, and your note will say the time.',
    video: 'For example: this needs the rest of the message to make sense', photo: 'For example: the family asked us not to share this one'
  }
}

function changeBox(app, item, view, { onChange = () => {}, track = (p) => p, onNewer = null } = {}) {
  const word = kindWord(item.kind)
  let spot = null
  // Which of the two it's asking for.
  let kind = 'changes'
  // Shown only once someone tries to go on without saying anything.
  const need = h('p', { class: 'hint', id: `need-${item.id}`, hidden: true })
  const title = h('label', { class: 'label', for: `what-${item.id}` })
  const when = item.kind === 'video' ? h('p', { class: 'hint not-phone' }) : null
  const words = h('textarea', {
    class: 'textarea', id: `what-${item.id}`, rows: 3,
    oninput: () => ready()
  })
  const voice = recorder({ max: app.maxVoiceSeconds, onChange: () => ready() })
  const where = h('div', { class: 'where' })
  const pointer = item.kind === 'photo' || item.kind === 'video'
    ? h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => view.point(true) }, icon('pin', 20), 'Show the spot')
    : null
  const done = h('button', { type: 'button', class: 'btn btn-primary', 'aria-describedby': need.id, onclick: () => sendNote() }, icon('check', 20), 'Save note')
  const cancel = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => {
    close()
    onChange()
  } }, 'Cancel')
  const composer = h('section', { class: 'composer', hidden: true },
    title,
    words,
    h('div', { class: 'composer-tools' }, voice.el, pointer),
    where,
    when,
    need,
    h('div', { class: 'composer-actions' }, cancel, done)
  )
  const notes = h('div', { class: 'notes' })
  const more = h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: () => {
    open()
    onChange()
  } }, icon('pencil', 18), 'Add another note')
  const pins = () => item.current.notes.map((n, k) => ({ id: n.id, x: n.x, y: n.y, t: n.t, n: k + 1 }))
  const has = () => Boolean(words.value.trim() || voice.value() || voice.recording())

  function ready() {
    done.disabled = !has()
    if (has()) {
      need.hidden = true
      need.textContent = ASKS[kind].need
      need.classList.remove('need-now')
      need.removeAttribute('role')
    }
  }

  // Needs changes or Disapprove pressed and nothing said yet: stay here, and say what's missing and how to back out.
  function nudge() {
    need.textContent = ASKS[kind].first
    need.hidden = false
    need.classList.add('need-now')
    need.setAttribute('role', 'alert')
    composer.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  // Going from one to the other keeps what's typed.
  function ask(what) {
    kind = what
    title.textContent = ASKS[kind].title
    composer.setAttribute('aria-label', ASKS[kind].title)
    words.placeholder = ASKS[kind][item.kind === 'video' ? 'video' : 'photo']
    if (when) when.textContent = ASKS[kind].when
    need.textContent = ASKS[kind].need
    need.hidden = true
    need.classList.remove('need-now')
    need.removeAttribute('role')
  }

  function open(what = item.current.decisions[0]?.verdict === 'out' ? 'out' : 'changes') {
    ask(what)
    composer.hidden = false
    more.hidden = true
    ready()
    requestAnimationFrame(() => {
      composer.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      // On a computer the words go straight in; a phone's keyboard would cover the voice note button.
      if (!touch()) words.focus({ preventScroll: true })
    })
  }

  function close() {
    voice.cancel()
    words.value = ''
    unmark()
    view.point(false)
    composer.hidden = true
    more.hidden = !item.current.notes.length
    ready()
  }

  function mark(point) {
    spot = point
    view.setPending(point)
    fill(where, h('span', { class: 'where-chip' },
      icon('pin', 18),
      point.t !== null && point.t !== undefined ? `Spot shown at ${clock(point.t)}` : 'Spot shown',
      h('button', { type: 'button', 'aria-label': 'Take the spot away', onclick: unmark }, icon('x', 18))
    ))
    if (composer.hidden) open()
    else composer.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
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

  // One save at a time: a second tap on Save note or Next while it's saving waits for the first.
  let saving = null
  function sendNote() {
    saving ||= track(save()).finally(() => (saving = null))
    return saving
  }

  async function save() {
    if (voice.recording()) await voice.stop()
    const said = words.value.trim()
    const take = voice.value()
    if (!said && !take) {
      ready()
      return false
    }
    const form = new FormData()
    form.set('text', said)
    form.set('answer', kind)
    if (take) {
      form.set('voice', take.blob, 'voice')
      form.set('seconds', String(take.seconds))
    }
    if (spot) {
      form.set('x', String(spot.x))
      form.set('y', String(spot.y))
    }
    // A note on a video says when in it, if the pastor has played it or shown a spot.
    const t = spot?.t ?? view.time()
    if (item.kind === 'video' && t !== null && (spot || t > 0.2)) form.set('t', String(t))
    done.disabled = true
    try {
      const result = await api.form(`/api/versions/${item.current.id}/notes`, form)
      item.current.notes.push(result.note)
      item.current.decisions = [{ by: app.me.id, verdict: result.verdict || kind }]
      close()
      drawNotes()
      onChange()
      toast('Note saved')
      return true
    } catch (error) {
      if (newerVersion(error) && onNewer) onNewer()
      else problem(error)
      return false
    } finally {
      ready()
    }
  }

  function drawNotes() {
    const list = item.current.notes
    view.setPins(pins())
    more.hidden = !list.length || !composer.hidden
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
    )), more)
  }

  async function removeNote(n) {
    const last = item.current.notes.length === 1 && ['changes', 'out'].includes(item.current.decisions[0]?.verdict)
    if (!(await confirmBox('Delete this note?', last
      ? `It’s the only note on this ${word}, so it goes back to having no answer.`
      : 'This can’t be undone.', 'Delete it', { danger: true }))) return
    try {
      const result = await api.del(`/api/notes/${n.id}`)
      item.current.notes = item.current.notes.filter((x) => x.id !== n.id)
      // Your own note can take your answer with it; someone else's says nothing about yours.
      if (n.mine && result.verdict !== undefined) item.current.decisions = result.verdict ? [{ by: app.me.id, verdict: result.verdict }] : []
      drawNotes()
      onChange()
    } catch (error) {
      problem(error)
    }
  }

  drawNotes()
  ask(kind)
  ready()
  // Words typed and not saved yet: leaving or reloading the page asks first.
  const unsaved = (event) => {
    if (composer.hidden || !has()) return
    event.preventDefault()
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', unsaved)
  return {
    composer,
    notes,
    mark,
    light,
    open,
    close,
    sendNote,
    // What it's asking for while it's open: 'changes' or 'out'.
    asking: () => (composer.hidden ? null : kind),
    // Needs changes or Disapprove pressed with nothing said: moving on would quietly drop it.
    pending: () => !composer.hidden && !has(),
    nudge,
    // Something typed or recorded that hasn't gone yet. A spot on its own isn't a note.
    draft: () => !composer.hidden && has(),
    stop: () => {
      window.removeEventListener('beforeunload', unsaved)
      return voice.stop()
    }
  }
}

// One review. Returns the page and a stop() for when the person leaves it.
export async function pastorReview(app, id, itemId) {
  const data = await api.get(`/api/requests/${id}`)
  const r = data.request
  const items = data.items
  // Its own bar, then the page under it: `lay(bar, ...what's on it)`.
  const root = h('main', { class: 'review', id: 'main' })
  const lay = (bar, ...kids) => fill(root, bar, h('div', { class: `page stack${bulk && bar.dataset.wide ? ' wide' : ''}${bar.dataset.duo ? ` duo ${bar.dataset.duo}` : ''}` }, kids))
  const verdictOf = (item) => item.current.decisions.find((d) => d.by === app.me.id)?.verdict || null
  const setVerdict = (item, verdict) => (item.current.decisions = verdict ? [{ by: app.me.id, verdict }] : [])
  let stopCurrent = () => {}
  let sent = data.finished
  const bulk = items.length > gridAfter(app)
  const title = r.title || 'Photos and videos'
  const everyIndex = () => items.map((_, k) => k)
  // Once the answers are sent, one without a check is not approved; before, it just hasn't been looked at.
  const unanswered = () => (sent ? 'out' : null)
  const notYet = 'not answered'
  const base = location.pathname.startsWith('/review/') ? `/review/${id}` : `/r/${id}`

  // The bar along the top of a review: the way back, its name, and where you are in it.
  function topBar(name, under = null, end = null, { wide = false, duo = '' } = {}) {
    return h('header', { class: 'pbar', dataset: { ...(wide ? { wide: '1' } : {}), ...(duo ? { duo } : {}) } },
      h('div', { class: 'pbar-row' },
        link('/', { class: 'btn btn-plain btn-icon', 'aria-label': 'All reviews', title: 'All reviews' }, icon('left', 24)),
        h('div', { class: 'pbar-words' }, h('h1', null, name), under),
        end))
  }

  // A newer version went up while this was open: show the review again as it is now.
  let reloading = false
  function newer() {
    if (reloading) return
    reloading = true
    toast('There’s a newer version of this one. Here it is.')
    stopCurrent()
    stopCurrent = () => {}
    go(location.pathname, { replace: true })
  }

  if (!data.reviewing || !items.length) {
    lay(topBar(title), h('p', { class: 'lead' }, data.reviewing ? 'There’s nothing in this review yet.' : 'You weren’t asked to review this one.'))
    return { el: root }
  }

  const tally = () => {
    const out = { approved: 0, changes: 0, out: 0, waiting: 0 }
    for (const item of items) out[verdictOf(item) || 'waiting'] += 1
    return out
  }
  const fromTeam = () => r.note ? h('div', { class: 'from-team' }, h('b', null, `From ${app.team}`), h('p', null, r.note)) : null

  // Answers and notes still on their way to the server. Sending the answers waits for them, so none of them
  // arrives after the answers are sent.
  const saving = new Set()
  const track = (promise) => {
    saving.add(promise)
    promise.then(() => saving.delete(promise), () => saving.delete(promise))
    return promise
  }

  // An answer, saved straight away; put back if it didn't save.
  async function decide(item, verdict, redraw) {
    const was = verdictOf(item)
    setVerdict(item, verdict)
    redraw()
    try {
      const result = await track(api.put(`/api/versions/${item.current.id}/decision`, { verdict }))
      sent = result.finished
      return true
    } catch (error) {
      setVerdict(item, was)
      redraw()
      if (newerVersion(error)) newer()
      else problem(error)
      return false
    }
  }

  // The three answers. Needs changes and Disapprove show pressed while their note is being written.
  function answerButtons(item, box, { approve, say, size = 28 }) {
    const v = box.asking() || verdictOf(item)
    return h('div', { class: 'answers' },
      h('button', { type: 'button', class: 'answer answer-good', 'aria-pressed': String(v === 'approved'), onclick: approve },
        icon('check', size, 'tick'), v === 'approved' ? 'Approved' : 'Approve'),
      h('button', { type: 'button', class: 'answer answer-change', 'aria-pressed': String(v === 'changes'), onclick: () => say('changes') },
        icon('pencil', size), 'Needs changes'),
      h('button', { type: 'button', class: 'answer answer-out', 'aria-pressed': String(v === 'out'), onclick: () => say('out') },
        icon('x', size), v === 'out' && !box.asking() ? 'Not approved' : 'Disapprove'))
  }

  // ---------- A few things: one at a time ----------

  const roomy = window.matchMedia('(min-width: 62rem)')

  const dots = (here) => h('div', { class: 'dots', 'aria-hidden': 'true' }, items.map((item, k) => {
    const v = verdictOf(item)
    return h('span', { class: `dot${v === 'approved' ? ' good' : v === 'changes' ? ' change' : v === 'out' ? ' out' : ''}${k === here ? ' here' : ''}` })
  }))

  // `order` is the items to step through: all of them, or the ones still without an answer.
  // `by`: which way it came from, the next one (1) or the one before (-1).
  function showItem(i, order = everyIndex(), by = 0) {
    stopCurrent()
    const item = items[i]
    const word = kindWord(item.kind)
    const at = Math.max(0, order.indexOf(i))
    history.replaceState(null, '', `${base}/${item.id}`)
    let timer = null
    let box = null
    const view = viewer(item, { maxHeight: () => (roomy.matches ? 0.82 : 0.54), onPoint: (p) => box.mark(p), onPin: (p) => box.light(p.id) })
    const answers = h('div')
    const progress = h('span', { class: 'count' })
    const steps = h('div', { class: 'pbar-end' })
    const reflect = () => {
      fill(answers, answerButtons(item, box, { approve, say }))
      fill(progress, `${capital(word)} ${i + 1} of ${items.length}`)
      fill(steps, dots(i))
    }
    box = changeBox(app, item, view, { onChange: reflect, track, onNewer: newer })
    // Set when this item is no longer on screen: a save that comes back late doesn't move anything on.
    let gone = false
    let moving = false

    async function approve() {
      clearTimeout(timer)
      box.close()
      if ((await decide(item, 'approved', reflect)) && !gone) timer = setTimeout(forward, 700)
    }
    function say(what) {
      clearTimeout(timer)
      box.open(what)
      reflect()
    }
    async function forward() {
      clearTimeout(timer)
      if (gone || moving) return
      if (box.pending()) return box.nudge()
      moving = true
      try {
        if (box.draft() && !(await box.sendNote())) return
        if (gone) return
        const next = order[at + 1]
        if (next !== undefined) showItem(next, order, 1)
        else finish()
      } finally {
        moving = false
      }
    }

    const following = order[at + 1]
    const next = h('button', { type: 'button', class: `btn ${following === undefined ? 'btn-primary' : 'btn-quiet'} btn-block`, onclick: forward },
      following === undefined ? 'Finish' : `Next ${kindWord(items[following].kind)}`, icon('right', 20))
    const back = at > 0 ? h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => showItem(order[at - 1], order, -1) }, icon('left', 20), 'Back') : null

    // On a computer the answers sit beside it, so it can be as tall as the window; on a phone they're underneath.
    lay(topBar(title, progress, steps, { duo: shape(item.current, item.kind) < 0.8 ? 'duo-tall' : 'duo-wide' }),
      view.el,
      h('div', { class: 'duo-side' },
        at === 0 ? fromTeam() : null,
        h('p', { class: 'question' }, item.kind === 'photo' ? 'Does this photo look right?' : item.kind === 'video' ? 'Does this video look right?' : 'Does this look right?'),
        answers,
        box.composer,
        box.notes,
        h('div', { class: `step-nav${back ? '' : ' one'}` }, back, next))
    )
    reflect()
    if (by) arrive(view.el.firstChild, { x: 24 * by, ms: 240 })
    window.scrollTo({ top: 0 })
    stopCurrent = () => {
      gone = true
      clearTimeout(timer)
      view.stop()
      box.stop()
    }
  }

  // ---------- The end: what's answered, what isn't, and Send my answers ----------

  function finish() {
    stopCurrent()
    stopCurrent = () => {}
    if (tally().waiting) summary()
    else sendAnswers()
  }

  function tallyLine(t) {
    return h('p', { class: 'tally-line' },
      h('span', { class: 't-approved' }, `${t.approved} approved`),
      t.changes ? h('span', { class: 't-changes' }, `${t.changes} need${t.changes === 1 ? 's' : ''} changes`) : null,
      t.out ? h('span', { class: 't-out' }, `${t.out} not approved`) : null,
      t.waiting ? h('span', { class: 't-waiting' }, `${t.waiting} ${notYet}`) : null)
  }

  function summary() {
    history.replaceState(null, '', base)
    const t = tally()
    const left = everyIndex().filter((k) => !verdictOf(items[k]))
    const send = h('button', { type: 'button', class: 'btn btn-primary btn-tall', onclick: () => sendAnswers(send) }, icon('send', 20), 'Send my answers')
    const look = h('button', { type: 'button', class: 'btn btn-quiet btn-tall', onclick: () => lookAt(left) },
      t.waiting === 1 ? 'Look at it' : `Look at the ${t.waiting}`)
    const thing = items.every((i) => i.kind === 'photo') ? 'photo' : 'one'
    lay(topBar(title),
      h('div', { class: 'summary' },
        h('h2', { class: 'h-large' }, 'Almost done'),
        tallyLine(t),
        h('p', { class: 'lead' }, t.waiting === 1
          ? `${thing === 'photo' ? 'One photo is' : 'One is'} ${notYet}. If you send now, it won’t go out.`
          : `${t.waiting} ${thing === 'photo' ? 'photos are' : 'are'} ${notYet}. If you send now, they won’t go out.`),
        h('div', { class: 'summary-actions' }, look, send)
      )
    )
    window.scrollTo({ top: 0 })
    send.focus({ preventScroll: true })
  }

  function lookAt(left) {
    if (!left.length) return finish()
    if (bulk) {
      showGrid()
      openLarge(left[0], left)
    } else {
      showItem(left[0], left)
    }
  }

  async function sendAnswers(button) {
    if (button) button.disabled = true
    try {
      await Promise.allSettled([...saving])
      await api.post(`/api/requests/${id}/all`, { do: 'send' })
      for (const item of items) if (!verdictOf(item)) setVerdict(item, 'out')
      sent = true
      thanks()
      // If that was the last answer, what's approved goes to the team's Drive: this page helps while it's open.
      keepFiling()
    } catch (error) {
      problem(error)
      if (button) button.disabled = false
      else summary()
    }
  }

  function thanks() {
    stopCurrent()
    stopCurrent = () => {}
    history.replaceState(null, '', base)
    const t = tally()
    lay(topBar(title),
      h('div', { class: 'thanks' },
        h('div', { class: 'thanks-mark' }, icon('check', 44)),
        h('h2', { class: 'h-large' }, `Thank you, ${firstName(app.me.name)}.`),
        h('p', { class: 'lead' }, `${app.team} can see your answers now.`),
        h('div', { class: 'marks' }, answeredMarks(t)),
        bulk
          ? h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => showGrid() }, 'Look at them again')
          : h('div', { class: 'grid-thumbs' }, items.map((item, k) => {
            const v = verdictOf(item)
            return h('a', {
              href: `${base}/${item.id}`,
              'aria-label': `${capital(kindWord(item.kind))} ${k + 1}: ${v === 'approved' ? 'approved' : v === 'changes' ? 'needs changes' : 'not approved'}`,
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

  // ---------- Many photos: the circle approves, the photo opens ----------

  const tiles = new Map()
  const bar = h('div', { class: 'finish-bar' })

  function tile(item, k) {
    const v = verdictOf(item)
    const checked = v === 'approved'
    const word = kindWord(item.kind)
    const state = checked ? 'approved' : v === 'changes' ? 'needs changes' : v === 'out' ? 'not approved' : 'not answered'
    const says = `${capital(word)} ${k + 1}, ${state}. See it bigger`
    const drawn = checked ? icon('check', 18) : v === 'changes' ? icon('pencil', 15) : v === 'out' ? icon('x', 15) : null
    const said = item.current.notes.length ? h('span', { class: 'tag tag-notes' }, icon('message', 12), String(item.current.notes.length)) : null
    const old = tiles.get(item.id)
    // Answered where it is, so the circle fills and the picture draws in rather than blinking to another one.
    if (old && old.dataset.version === item.current.id) {
      const [open, check, mark] = ['.cull-open', '.cull-check', '.check-mark'].map((part) => old.querySelector(part))
      open.setAttribute('aria-label', says)
      check.setAttribute('aria-pressed', String(checked))
      old.querySelector('.tag-notes')?.remove()
      if (said) check.before(said)
      if (old.dataset.v !== (v || '')) {
        old.dataset.v = v || ''
        fill(mark, drawn)
        arrive(drawn, { scale: 0.6 })
      }
      return old
    }
    const el = h('div', { class: 'cull-tile', dataset: { v: v || '', version: item.current.id }, style: { '--shape': shape(item.current, item.kind) } },
      h('button', { type: 'button', class: 'cull-open', 'aria-label': says, onclick: () => openLarge(k) },
        thumb(item.current, item.kind)),
      item.kind === 'video' && item.current.duration ? h('span', { class: 'tag' }, clock(item.current.duration)) : null,
      said,
      h('button', { type: 'button', class: 'cull-check', 'aria-pressed': String(checked), 'aria-label': `Approve ${word} ${k + 1}`, onclick: () => toggle(item, k) },
        h('span', { class: 'check-mark', 'aria-hidden': 'true' }, drawn)))
    if (old) old.replaceWith(el)
    tiles.set(item.id, el)
    return el
  }

  async function toggle(item, k) {
    const next = verdictOf(item) === 'approved' ? unanswered() : 'approved'
    await decide(item, next, () => {
      tile(item, k)
      drawBar()
    })
    tiles.get(item.id)?.querySelector('.cull-check')?.focus({ preventScroll: true })
  }

  async function all(what, button) {
    button.disabled = true
    try {
      await Promise.allSettled([...saving])
      // Unchecking everything after sending opens the review again: the server says where it stands.
      sent = (await api.post(`/api/requests/${id}/all`, { do: what })).finished
      for (const item of items) {
        const v = verdictOf(item)
        if (what === 'check' && !v) setVerdict(item, 'approved')
        if (what === 'uncheck' && v === 'approved') setVerdict(item, null)
      }
      items.forEach(tile)
      drawBar()
    } catch (error) {
      problem(error)
      button.disabled = false
    }
  }

  function drawBar() {
    const t = tally()
    // Check all while any has no answer; once none is left, Uncheck all takes the checks back off.
    const everything = !t.waiting && t.approved > 0
    // On a phone the button just says Send; its full words are there for anyone listening to the page.
    fill(bar,
      h('span', { class: 'bar-count' }, h('b', null, `${t.approved} of ${items.length}`), h('span', null, ' approved'),
        t.changes ? h('span', { class: 'bar-changes' }, ` · ${t.changes} need${t.changes === 1 ? 's' : ''} changes`) : null),
      h('button', { type: 'button', class: 'btn btn-quiet', onclick: (event) => all(everything ? 'uncheck' : 'check', event.currentTarget) },
        everything ? 'Uncheck all' : 'Check all'),
      sent && !t.waiting
        ? h('button', { type: 'button', class: 'btn btn-primary', onclick: thanks }, icon('check', 20), 'Done')
        : h('button', { type: 'button', class: 'btn btn-primary', onclick: finish }, icon('send', 20), h('span', null, 'Send', h('span', { class: 'on-wide' }, sent ? ' the rest' : ' my answers')))
    )
  }

  function showGrid() {
    stopCurrent()
    stopCurrent = () => {}
    history.replaceState(null, '', base)
    tiles.clear()
    const photos = items.every((i) => i.kind === 'photo')
    lay(topBar(title, h('span', null, r.things), null, { wide: true }),
      h('div', { class: 'cull-intro' },
        fromTeam(),
        // How it works, until they've done one.
        tally().waiting < items.length ? null : h('p', { class: 'muted' }, `Tap the circle on each ${photos ? 'photo' : 'one'} you approve. Tap a ${photos ? 'photo' : 'picture'} to see it bigger.`)),
      h('div', { class: 'cull' }, items.map(tile)),
      bar
    )
    drawBar()
    window.scrollTo({ top: 0 })
  }

  // Full screen: the photo as large as the phone allows, swipe or the arrows for the next, and the three answers.
  // `order` steps through just those (the ones not checked yet), and finishing them goes on to Send my answers.
  function openLarge(start, order = null) {
    const list = order || everyIndex()
    let pos = Math.max(0, list.indexOf(start))
    let view = null
    let box = null
    let timer = null
    let release = () => {}
    let closed = false
    const dlg = h('dialog', { class: 'lightbox dark', 'aria-label': title })
    const preload = new Image()
    const current = () => items[list[pos]]
    const answers = h('div')

    function draw(by = 0) {
      view?.stop()
      box?.stop()
      clearTimeout(timer)
      const item = current()
      view = viewer(item, { maxHeight: 'fill', onPoint: (p) => box.mark(p), onPin: (p) => box.light(p.id) })
      box = changeBox(app, item, view, { onChange: () => refresh(item), track, onNewer: newer })
      fill(dlg,
        h('div', { class: 'lb-top' },
          h('button', { type: 'button', class: 'btn btn-plain lb-close', onclick: () => close() }, icon('x', 22), 'All photos'),
          h('span', { class: 'lb-count' }, order ? `${pos + 1} of ${list.length} to look at` : `${pos + 1} of ${list.length}`)),
        h('div', { class: 'lb-stage' },
          view.el,
          pos > 0 ? h('button', { type: 'button', class: 'lb-arrow lb-prev', 'aria-label': 'Previous', onclick: () => step(-1) }, icon('left', 24)) : null,
          pos < list.length - 1 ? h('button', { type: 'button', class: 'lb-arrow lb-next', 'aria-label': 'Next', onclick: () => step(1) }, icon('right', 24)) : null),
        strip(),
        h('div', { class: 'lb-panel' }, answers, box.composer, box.notes)
      )
      refresh(item)
      // The one on screen in the middle of the row of small ones, without moving anything else.
      const row = dlg.querySelector('.lb-strip')
      const here = row?.querySelector('[data-here]')
      if (here) row.scrollLeft = here.offsetLeft - (row.clientWidth - here.offsetWidth) / 2
      const next = items[list[pos + 1]]
      if (next?.kind === 'photo') preload.src = fileUrl(next.current.id, next.current.view ? 'view' : 'original')
      dlg.scrollTop = 0
      if (by) arrive(view.el.firstChild, { x: 24 * Math.sign(by), ms: 220 })
    }

    // The ones around this one, small, to jump to with a finger or the mouse. The arrows, and Previous and Next, do
    // the same for everyone else, so it's left out of what's read aloud.
    function strip() {
      if (list.length < 2) return null
      const from = Math.max(0, pos - 14)
      return h('div', { class: 'lb-strip', 'aria-hidden': 'true' }, list.slice(from, pos + 15).map((k, n) => h('button', {
        type: 'button', tabindex: '-1', dataset: { v: verdictOf(items[k]) || '', k: String(k), ...(from + n === pos ? { here: '1' } : {}) },
        onclick: () => step(from + n - pos)
      }, thumb(items[k].current, items[k].kind))))
    }

    function refresh(item) {
      tile(item, items.indexOf(item))
      drawBar()
      const small = dlg.querySelector(`.lb-strip [data-k="${items.indexOf(item)}"]`)
      if (small) small.dataset.v = verdictOf(item) || ''
      if (current() === item) fill(answers, answerButtons(item, box, { approve, say, size: 26 }))
    }

    async function approve() {
      const item = current()
      clearTimeout(timer)
      box.close()
      // Approve again on an approved photo takes the check off, as the circle in the grid does.
      const verdict = verdictOf(item) === 'approved' ? unanswered() : 'approved'
      if ((await decide(item, verdict, () => refresh(item))) && verdict === 'approved' && !closed && current() === item) {
        // On to the next, quickly: most photos get one glance.
        timer = setTimeout(() => (pos < list.length - 1 ? step(1) : end()), 380)
      }
    }

    function say(what) {
      clearTimeout(timer)
      box.open(what)
      refresh(current())
    }

    // One step at a time: a second swipe while a note saves is ignored, not counted twice.
    let moving = false
    async function step(by, { still = false } = {}) {
      if (moving || closed) return
      if (box.pending()) return box.nudge()
      moving = true
      try {
        if (box.draft() && !(await box.sendNote())) return
        const to = pos + by
        if (closed || !by || to < 0 || to >= list.length) return
        pos = to
        draw(still ? 0 : by)
      } finally {
        moving = false
      }
    }

    // The last one: back to the grid, or, when looking at the ones not checked, on to sending.
    async function end() {
      if ((await close()) && order) finish()
    }

    // `how`: its own button or Escape ('button'), the phone's Back ('back'), or leaving the page ('leave').
    async function close(how = 'button') {
      if (closed) return true
      if (box?.draft() && !(await box.sendNote())) {
        if (how === 'back') release = backCloses(() => close('back'))
        return false
      }
      closed = true
      release(how)
      clearTimeout(timer)
      view?.stop()
      box?.stop()
      shut(dlg)
      stopCurrent = () => {}
      tiles.get(current().id)?.scrollIntoView({ block: 'center' })
      tiles.get(current().id)?.querySelector('.cull-open')?.focus({ preventScroll: true })
      return true
    }

    // Swipe left or right on the picture. A video's own controls, a zoomed photo, or showing a spot take the
    // touch instead.
    let swipe = null
    dlg.addEventListener('touchstart', (event) => {
      if (!event.target.closest('.lb-stage') || event.target.closest('video, .tap-layer, .zoomed') || event.touches.length > 1) return (swipe = null)
      swipe = { x: event.touches[0].clientX, y: event.touches[0].clientY }
    }, { passive: true })
    dlg.addEventListener('touchend', (event) => {
      if (!swipe || view?.zoomed?.()) return (swipe = null)
      const dx = event.changedTouches[0].clientX - swipe.x
      const dy = event.changedTouches[0].clientY - swipe.y
      swipe = null
      if (Math.abs(dx) > 60 && Math.abs(dy) < 60) step(dx < 0 ? 1 : -1)
    })
    dlg.addEventListener('keydown', (event) => {
      if (event.target.closest('textarea, input')) return
      // As fast as they're pressed, so nothing slides.
      if (event.key === 'ArrowRight') step(1, { still: true })
      if (event.key === 'ArrowLeft') step(-1, { still: true })
    })
    dlg.addEventListener('cancel', (event) => {
      event.preventDefault()
      close()
    })

    document.body.append(dlg)
    dlg.showModal()
    draw()
    arrive(view.el.firstChild, { scale: 0.97, ms: 220 })
    release = backCloses(() => close('back'))
    stopCurrent = () => close('leave')
  }

  // ---------- Where to start ----------

  if (bulk) {
    const at = itemId ? items.findIndex((i) => i.id === itemId) : -1
    if (!itemId && sent && !tally().waiting) thanks()
    else showGrid()
    if (at >= 0) openLarge(at)
  } else {
    const start = itemId ? items.findIndex((i) => i.id === itemId) : items.findIndex((i) => !verdictOf(i))
    if (start >= 0) showItem(start)
    else if (itemId) showItem(0)
    else if (sent) thanks()
    else finish()
  }
  return { el: root, stop: () => stopCurrent() }
}
