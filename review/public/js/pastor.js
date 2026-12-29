// What a pastor sees: what's waiting for them, then each photo or clip by itself, as big as the screen allows, with three
// answers under it: No, Change, Approve. No is saved as it's pressed and then asks why, for anyone who wants to say;
// Change asks what. Both on a sheet that comes up over the picture: typed words or a voice note, and the spot if it
// helps. An answer goes on to the next one by itself.
//
// Nothing is answered beforehand. After the last one the answers go to the media team; anyone who stops early finds where
// they were, and the count at the top shows all of them at once.

import { h, icon, api, link, go, toast, problem, firstName, kindWord, clock, fill, fileUrl, confirmBox, backCloses, arrive, shut, called } from './ui.js'
import { notifyCard } from './notify.js'
import { folderList } from './folders.js'
import { keepFiling } from './filing.js'
import { viewer, thumb, cover, shape, sign, swipes, atWords } from './media.js'
import { standsLine } from './side.js'
import { recorder } from './voice.js'

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1)
const touch = () => window.matchMedia?.('(pointer: coarse)').matches

// "24 approved, 3 changes, 1 no, 2 not answered", or "Approved" for all of them.
function tallyWords({ approved = 0, changes = 0, out = 0, skipped = 0 }) {
  if (approved && !changes && !out && !skipped) return 'Approved'
  return [approved ? `${approved} approved` : '', changes ? `${changes} change${changes === 1 ? '' : 's'}` : '', out ? `${out} no` : '',
    skipped ? `${skipped} not answered` : ''].filter(Boolean).join(', ')
}

export async function pastorHome(app, you) {
  const [{ requests }, { folders }] = await Promise.all([api.get('/api/requests'), app.folders ? api.get('/api/folders') : { folders: [] }])
  const waiting = requests.filter((r) => r.count && (r.mine.waiting > 0 || !r.mine.finished))
  const done = requests.filter((r) => r.count && r.mine.waiting === 0 && r.mine.finished)
  const card = (r, open) => {
    const answered = Math.max(0, r.count - r.mine.waiting)
    const only = r.mine.skipped ? '' : !r.mine.changes && !r.mine.out ? 'fine' : !r.mine.approved && !r.mine.changes ? 'out' : ''
    return link(`/r/${r.id}`, { class: 'rev' },
      cover(r.thumbs, r.tall, { shape: r.shape }),
      h('span', { class: 'rev-line' }, h('b', null, r.title || 'Photos and videos'),
        open ? h('span', { class: 'stands' }, answered ? `${answered} of ${r.count}` : r.things)
          : standsLine({ is: only, sign: { fine: 'check', out: 'x' }[only], words: r.mine.skipped ? `${r.count - r.mine.skipped} of ${r.count} answered` : tallyWords(r.mine) })),
      open ? h('span', { class: 'btn btn-primary' }, answered === 0 ? 'Start' : answered < r.count ? 'Carry on' : 'Finish') : null)
  }
  return h('main', { class: 'page wide stack-lg', id: 'main' },
    h('div', { class: 'page-head' }, h('h1', null, waiting.length ? 'For you to look at' : `Hello, ${firstName(app.me.name)}`), you),
    waiting.length
      ? h('div', { class: 'revs' }, waiting.map((r) => card(r, true)))
      : h('p', { class: 'lead' }, 'Nothing is waiting for you.'),
    folders.length ? h('section', { class: 'stack' },
      h('h2', null, 'Folders'),
      folderList(folders.slice(0, 4), { side: true }),
      folders.length > 4 ? link('/folders', { class: 'btn btn-quiet btn-small', style: { 'justify-self': 'start' } }, `All ${folders.length} folders`) : null) : null,
    done.length ? h('section', { class: 'stack' }, h('h2', null, 'Finished'), h('div', { class: 'revs revs-done' }, done.map((r) => card(r, false)))) : null,
    notifyCard(app, { offer: true })
  )
}

// ---------- Saying why ----------

// A newer version of this one went up while it was open: answers to the old one are refused.
const newerVersion = (error) => error?.code === 'old-version'

const ASKS = {
  changes: { title: 'What should change?', where: 'Type it here' },
  out: { title: 'Why not?', where: 'Optional' }
}

// The sheet No and Change bring up. For Change, Send waits for typed words or a voice note, and closing it leaves the
// answer as it was. A No is saved before it opens, so every way out of it goes on: the button only says Send once there's
// a reason to send. A spot means nothing by itself. Showing one puts the sheet away while the picture is tapped, then
// brings it back as it was.
function whySheet(app, item, view, { onChange, onSaved, onClosed, last, track, onNewer }) {
  let spot = null
  let kind = 'changes'
  let pointing = false
  let release = () => {}
  // First in line for the focus, so the sheet opens on its question and not on its close button.
  const title = h('h2', { id: `why-${item.id}`, tabindex: '-1', autofocus: true })
  const words = h('textarea', { class: 'textarea', 'aria-labelledby': title.id, oninput: () => ready() })
  const voice = recorder({ max: app.maxVoiceSeconds, onChange: () => ready() })
  const where = h('div', { class: 'where' })
  const pointer = item.kind === 'photo' || item.kind === 'video'
    ? h('button', { type: 'button', class: 'btn btn-quiet btn-small', onclick: point }, icon('pin', 20), 'Show the spot')
    : null
  const send = h('button', { type: 'button', class: 'btn btn-primary btn-tall btn-block', onclick: () => save() })
  const sendWords = (words = plainNo() ? (last() ? 'Done' : 'Next') : 'Send') => {
    if (send.dataset.words === words) return
    send.dataset.words = words
    fill(send, words === 'Next' ? null : icon(words === 'Done' ? 'check' : 'send', 20), words)
  }
  const sheet = h('dialog', { class: 'why dark', 'aria-labelledby': title.id },
    h('div', { class: 'why-head' }, title, h('button', { type: 'button', class: 'round', 'aria-label': 'Close', onclick: () => close() }, icon('x', 22))),
    words,
    h('div', { class: 'why-tools' }, voice.el, pointer),
    where,
    send)
  const has = () => Boolean(words.value.trim() || voice.value() || voice.recording())
  const plainNo = () => kind === 'out' && !spot && !has()
  const ready = () => {
    send.disabled = !has() && !plainNo()
    if (!saving) sendWords()
  }
  let saving = false

  function show() {
    delete sheet.dataset.leaving
    if (sheet.popover) sheet.removeAttribute('popover')
    sheet.inert = false
    document.body.append(sheet)
    sheet.showModal()
    release = backCloses(() => close('back'))
    // On a computer the words go straight in; a phone's keyboard would cover the voice note button.
    if (!touch()) words.focus({ preventScroll: true })
  }
  function hide(how = 'button') {
    if (!sheet.open) return
    release(how)
    shut(sheet)
  }
  function open(what) {
    kind = what
    title.textContent = ASKS[kind].title
    words.placeholder = ASKS[kind].where
    ready()
    show()
    onChange()
  }
  function close(how) {
    hide(how)
    voice.cancel()
    words.value = ''
    unmark()
    onChange()
    onClosed(kind)
  }
  function point() {
    pointing = true
    hide()
    view.point(true)
    onChange()
  }
  function mark(p) {
    spot = p
    view.setPending(p)
    fill(where, h('span', { class: 'where-chip' }, icon('pin', 18),
      p.t !== null && p.t !== undefined ? `Spot shown at ${clock(p.t)}` : 'Spot shown',
      h('button', { type: 'button', 'aria-label': 'Take the spot away', onclick: unmark }, icon('x', 18))))
    ready()
    back()
  }
  // From showing the spot, or deciding not to.
  function back() {
    if (!pointing) return
    pointing = false
    view.point(false)
    show()
    onChange()
  }
  function unmark() {
    spot = null
    view.setPending(null)
    fill(where)
    ready()
  }

  async function save() {
    if (saving) return
    if (plainNo()) return close()
    saving = true
    if (voice.recording()) await voice.stop()
    const said = words.value.trim()
    const take = voice.value()
    if (!said && !take) {
      saving = false
      return ready()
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
    send.disabled = true
    sendWords('Sending')
    try {
      const result = await track(api.form(`/api/versions/${item.current.id}/notes`, form))
      item.current.notes.push(result.note)
      item.current.decisions = [{ by: app.me.id, verdict: result.verdict || kind }]
      close()
      onSaved()
    } catch (error) {
      if (newerVersion(error)) {
        close()
        onNewer()
      } else problem(error)
    } finally {
      saving = false
      ready()
    }
  }

  sheet.addEventListener('cancel', (event) => {
    event.preventDefault()
    close()
  })
  // A tap beside the sheet puts it away, unless there's something in it to lose.
  sheet.addEventListener('click', (event) => event.target === sheet && !has() && close())
  // Words typed and not sent yet: leaving or reloading the page asks first.
  const unsaved = (event) => {
    if (!has()) return
    event.preventDefault()
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', unsaved)
  return {
    open, mark, back,
    // The No behind it didn't save: nothing to add a reason to, unless one is being given, which sends both.
    drop: () => {
      if (has()) return
      if (pointing) view.point(pointing = false)
      close()
    },
    pointing: () => pointing,
    // What it's asking for while it's up: 'changes' or 'out'.
    asking: () => (sheet.open || pointing ? kind : null),
    stop: () => {
      window.removeEventListener('beforeunload', unsaved)
      hide('leave')
      voice.cancel()
    }
  }
}

// ---------- One review ----------

// Returns the page and a stop() for when the person leaves it.
export async function pastorReview(app, id, itemId) {
  const data = await api.get(`/api/requests/${id}`)
  const r = data.request
  const items = data.items
  const root = h('main', { class: 'review dark', id: 'main' })
  // Your answer, and whether one is still to come: anything without one when the answers were sent has neither.
  const said = (item) => item.current.decisions.find((d) => d.by === app.me.id)
  const verdictOf = (item) => (said(item)?.skipped ? null : said(item)?.verdict || null)
  const setVerdict = (item, verdict) => (item.current.decisions = verdict ? [{ by: app.me.id, verdict }] : [])
  let stopCurrent = () => {}
  let sent = data.finished
  const title = r.title || 'Photos and videos'
  const base = location.pathname.startsWith('/review/') ? `/review/${id}` : `/r/${id}`

  // The bar along the top: the way back, and where you are.
  const head = (end = null) => h('header', { class: 'one-head' },
    link('/', { class: 'one-back', 'aria-label': 'Back to your reviews' }, icon('back', 24), h('b', null, title)), end)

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
    fill(root, head(), h('div', { class: 'page' }, h('p', { class: 'lead' }, data.reviewing ? 'There’s nothing in this review yet.' : 'You weren’t asked to review this one.')))
    return { el: root }
  }

  const tally = () => {
    const out = { approved: 0, changes: 0, out: 0, skipped: 0, waiting: 0 }
    for (const item of items) out[verdictOf(item) || (said(item) ? 'skipped' : 'waiting')] += 1
    return out
  }

  // Answers and notes still on their way to the server. Sending the answers waits for them, so none of them
  // arrives after the answers are sent.
  const saving = new Set()
  const track = (promise) => {
    saving.add(promise)
    promise.then(() => saving.delete(promise), () => saving.delete(promise))
    return promise
  }

  // An answer, saved straight away; put back if it didn't save, unless another has been given since.
  async function decide(item, verdict, redraw) {
    const was = item.current.decisions
    const now = setVerdict(item, verdict)
    redraw()
    try {
      const result = await track(api.put(`/api/versions/${item.current.id}/decision`, { verdict }))
      sent = result.finished
      return true
    } catch (error) {
      if (item.current.decisions === now) item.current.decisions = was
      redraw()
      if (newerVersion(error)) newer()
      else problem(error)
      return false
    }
  }

  // The next one still without an answer, looking on from here and then from the start.
  const nextOpen = (i) => {
    const order = [...items.keys()]
    return [...order.slice(i + 1), ...order.slice(0, i)].find((k) => !said(items[k]))
  }

  const preload = new Image()

  // `by`: which way it came from, the next one (1) or the one before (-1).
  function show(i, by = 0) {
    stopCurrent()
    const item = items[i]
    const word = kindWord(item.kind)
    history.replaceState(history.state, '', `${base}/${item.id}`)
    let timer = 0
    let gone = false
    let why = null
    const view = viewer(item, { maxHeight: 'fill', onPoint: (p) => why.mark(p), onPin: (p) => light(p.id) })
    const redraw = () => {
      draw()
      notes()
    }
    // Answered: a moment to see it, then on.
    const onward = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (gone) return
        const next = nextOpen(i)
        if (next === undefined) finish()
        else show(next, next > i ? 1 : -1)
      }, 420)
    }
    // On from a No once it's saved, whichever way its sheet was closed.
    let no = Promise.resolve(false)
    why = whySheet(app, item, view, {
      onChange: redraw, onSaved: onward, track, onNewer: newer, last: () => nextOpen(i) === undefined,
      onClosed: async (kind) => kind === 'out' && (await no) && !gone && onward()
    })

    const button = (kind, verdict, shape, words, run) => h('button', { type: 'button', class: `answer answer-${kind}`, dataset: { verdict }, onclick: () => {
      clearTimeout(timer)
      run()
    } }, icon(shape, 28), h('span', null, words))
    const buttons = [
      button('out', 'out', 'x', 'No', async () => {
        no = decide(item, 'out', redraw)
        why.open('out')
        if (!(await no) && !gone) why.drop()
      }),
      button('change', 'changes', 'message', 'Change', () => why.open('changes')),
      button('good', 'approved', 'check', 'Approve', async () => (await decide(item, 'approved', redraw)) && !gone && onward())
    ]
    const answers = h('div', { class: 'answers' }, buttons)
    const tapping = h('div', { class: 'one-tap', hidden: true }, h('b', null, 'Tap the spot'), h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => why.back() }, 'Cancel'))
    const mine = h('div', { class: 'one-notes' })
    function draw() {
      const v = why.asking() || verdictOf(item)
      for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.verdict === v))
      answers.dataset.chosen = v || ''
      tapping.hidden = !why.pointing()
      answers.hidden = why.pointing()
    }
    // What they've already said about this one.
    function notes() {
      const list = item.current.notes
      view.setPins(list.map((n, k) => ({ id: n.id, x: n.x, y: n.y, t: n.t, n: k + 1 })))
      fill(mine, list.map((n) => h('div', { class: 'quote', dataset: { id: n.id } },
        n.text ? h('p', null, n.text) : null,
        n.voice ? h('audio', { controls: true, preload: 'none', src: `/api/notes/${n.id}/voice` }) : null,
        n.t !== null && n.t !== undefined ? h('button', { type: 'button', class: 'at', onclick: () => view.seek(n.t) }, icon('clock', 15), atWords(n.t)) : null,
        h('button', { type: 'button', class: 'quote-x', 'aria-label': 'Delete this note', title: 'Delete this note', onclick: () => removeNote(n) }, icon('x', 18)))))
    }
    function light(noteId) {
      view.light(noteId)
      for (const el of mine.children) el.classList.toggle('lit', el.dataset.id === noteId)
      mine.querySelector(`[data-id="${noteId}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }
    async function removeNote(n) {
      const last = item.current.notes.length === 1 && verdictOf(item) === 'changes'
      if (!(await confirmBox('Delete this note?', last ? `This ${word} goes back to having no answer.` : 'This can’t be undone.', 'Delete it', { danger: true }))) return
      try {
        const result = await api.del(`/api/notes/${n.id}`)
        item.current.notes = item.current.notes.filter((x) => x.id !== n.id)
        // Your own note can take your answer with it; someone else's says nothing about yours.
        if (n.mine && result.verdict !== undefined) setVerdict(item, result.verdict)
        redraw()
      } catch (error) {
        problem(error)
      }
    }

    function step(to) {
      if (gone || why.asking()) return
      clearTimeout(timer)
      if (i + to >= 0 && i + to < items.length) show(i + to, to)
      else if (to > 0) tally().waiting ? all() : sent ? thanks() : finish()
    }
    const keys = (event) => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || document.querySelector('dialog[open]')) return
      if (/^(INPUT|TEXTAREA|AUDIO)$/.test(document.activeElement?.tagName || '')) return
      if (event.key === 'ArrowRight') step(1)
      else if (event.key === 'ArrowLeft') step(-1)
      else return
      event.preventDefault()
    }
    document.addEventListener('keydown', keys)

    // A finger swipes; the arrows are for a mouse, and for anyone listening to the page.
    const arrow = (to, words) => h('button', { type: 'button', class: `round one-arrow ${to < 0 ? 'one-prev' : 'one-next'}`, 'aria-label': words, onclick: () => step(to) }, icon(to < 0 ? 'back' : 'chevron', 26))
    const stage = h('div', { class: 'one-stage' }, view.el, i > 0 ? arrow(-1, 'The one before') : null, i < items.length - 1 ? arrow(1, 'The next one') : null)
    swipes(stage, () => view, step)
    fill(root, h('div', { class: 'one' },
      head(items.length > 1 ? h('button', { type: 'button', class: 'one-count', 'aria-label': `${capital(word)} ${i + 1} of ${items.length}. See them all`, onclick: () => all() }, `${i + 1} of ${items.length}`) : null),
      h('h1', { class: 'visually-hidden' }, `${title}, ${word} ${i + 1} of ${items.length}`),
      i === 0 && r.note ? h('p', { class: 'one-note' }, r.note) : null,
      stage,
      h('div', { class: 'one-foot' }, mine, tapping, answers)))
    redraw()
    if (by) arrive(view.el.firstChild, { x: 24 * by, ms: 240 })
    window.scrollTo({ top: 0 })
    const next = items[nextOpen(i)]
    if (next?.kind === 'photo') preload.src = fileUrl(next.current.id, next.current.view ? 'view' : 'original')
    stopCurrent = () => {
      gone = true
      clearTimeout(timer)
      document.removeEventListener('keydown', keys)
      why.stop()
      view.stop()
    }
  }

  // ---------- All of them, and the end ----------

  // Small and whole, each with your answer on its corner. Tap one to go to it.
  const every = () => {
    const upright = items.every((i) => shape(i.current, i.kind) < 0.8)
    const words = { approved: ['fine', 'approved'], changes: ['changes', 'change asked for'], out: ['out', 'not approved'] }
    return h('div', { class: `items ${upright ? 'upright' : 'rows'}` }, items.map((item, k) => {
      const [is, says] = words[verdictOf(item)] || [said(item) ? 'skipped' : 'waiting', 'not answered']
      return h('a', { class: 'item', href: `${base}/${item.id}`, style: { '--shape': shape(item.current, item.kind) }, dataset: { is }, title: called(item.current.name),
        'aria-label': `${capital(kindWord(item.kind))} ${k + 1}: ${says}`, onclick: (event) => {
          event.preventDefault()
          show(k)
        } }, thumb(item.current, item.kind), sign(is))
    }))
  }
  const leave = () => {
    stopCurrent()
    stopCurrent = () => {}
    history.replaceState(history.state, '', base)
  }

  function all() {
    leave()
    const t = tally()
    const go = h('button', { type: 'button', class: 'btn btn-primary btn-tall', onclick: () => show(items.findIndex((i) => !said(i))) }, t.waiting === items.length ? 'Start' : `Look at the ${t.waiting === 1 ? 'last one' : `other ${t.waiting}`}`)
    // Sent before the last one: whatever hasn't been answered won't go out, so it says so first.
    const send = h('button', { type: 'button', class: 'btn btn-quiet btn-tall', onclick: async () => {
      if (await confirmBox('Send what you’ve answered?', t.waiting === 1 ? 'The one you haven’t answered won’t go out.' : `The ${t.waiting} you haven’t answered won’t go out.`, 'Send')) sendAnswers(send)
    } }, 'Send now')
    fill(root, head(), h('div', { class: 'page wide every' }, h('h1', null, t.waiting ? `${t.waiting} to go` : tallyWords(t)), every()),
      h('div', { class: 'every-foot' }, t.waiting ? [t.waiting < items.length ? send : null, go]
        : h('button', { type: 'button', class: 'btn btn-primary btn-tall', onclick: () => (sent ? thanks() : finish()) }, sent ? 'Done' : 'Send my answers')))
    window.scrollTo({ top: 0 })
  }

  function finish() {
    if (tally().waiting) all()
    else {
      leave()
      sendAnswers()
    }
  }

  async function sendAnswers(button) {
    if (button) button.disabled = true
    try {
      await Promise.allSettled([...saving])
      await api.post(`/api/requests/${id}/all`, { do: 'send' })
      for (const item of items) if (!said(item)) item.current.decisions = [{ by: app.me.id, verdict: 'out', skipped: true }]
      sent = true
      thanks()
      // If that was the last answer, what's approved goes to the team's Drive: this page helps while it's open.
      keepFiling()
    } catch (error) {
      problem(error)
      if (button) button.disabled = false
      all()
    }
  }

  function thanks() {
    leave()
    fill(root, head(),
      h('div', { class: 'page wide every thanks' },
        h('div', { class: 'thanks-head' }, h('div', { class: 'thanks-mark' }, icon('check', 40)),
          h('h1', null, `Thank you, ${firstName(app.me.name)}`), h('p', { class: 'lead' }, tallyWords(tally()))),
        every()),
      h('div', { class: 'every-foot' }, link('/', { class: 'btn btn-primary btn-tall' }, 'Done')))
    window.scrollTo({ top: 0 })
  }

  // ---------- Where to start: the first without an answer ----------

  const start = itemId ? items.findIndex((i) => i.id === itemId) : items.findIndex((i) => !said(i))
  if (start >= 0) show(start)
  else if (itemId) show(0)
  else if (sent) thanks()
  else all()
  return { el: root, stop: () => stopCurrent() }
}
