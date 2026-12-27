// The two pages for someone who isn't signed in: the very first setup, and signing in with an email and a code.

import { h, icon, api, toast, problem, fill } from './ui.js'

export function signedOut(app) {
  // The media team can always get back in with the setup code, even before email is set up.
  const code = h('input', { class: 'input', id: 'recover-code', type: 'password', autocomplete: 'current-password', required: true })
  const who = h('input', { class: 'input', id: 'recover-who', type: 'text', autocomplete: 'email' })
  const recover = h('form', { class: 'stack', onsubmit: async (event) => {
    event.preventDefault()
    const button = recover.querySelector('button')
    button.disabled = true
    try {
      await api.post('/api/recover', { code: code.value, contact: who.value })
      location.assign('/')
    } catch (error) {
      problem(error)
      button.disabled = false
    }
  } },
  h('label', { class: 'field' }, h('span', null, 'Setup code'), code,
    h('span', { class: 'hint' }, 'The SETUP_CODE you put in the Cloudflare project.')),
  h('label', { class: 'field' }, h('span', null, 'Your mobile number or email ', h('span', { class: 'muted' }, '(if more than one person is on the media team)')), who),
  h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Sign in'))

  const media = h('details', { class: 'recover' },
    h('summary', null, 'Media team? Use the setup code'),
    recover)

  // Signing in: an email address, then the 6-digit code sent to it. The code is in the email's subject, so it
  // can be read from the notification, and six digits sign in by themselves.
  const area = h('div', { class: 'stack' })
  const askEmail = (typed = '') => {
    const email = h('input', { class: 'input input-big', id: 'login-email', type: 'email', inputmode: 'email', autocomplete: 'email', autocapitalize: 'off', spellcheck: 'false', placeholder: 'name@example.com' })
    email.value = typed
    const send = h('button', { type: 'submit', class: 'btn btn-primary btn-block btn-tall' }, icon('send', 20), 'Email me a code')
    const form = h('form', { class: 'stack', onsubmit: async (event) => {
      event.preventDefault()
      send.disabled = true
      try {
        await api.post('/api/login/start', { email: email.value })
        askCode(email.value.trim())
      } catch (error) {
        problem(error)
        send.disabled = false
      }
    } },
    h('label', { class: 'field' }, h('span', null, 'Your email'), email),
    send)
    fill(area, form)
    media.hidden = false
    email.focus()
  }
  const askCode = (address) => {
    const code = h('input', { class: 'input input-code', id: 'login-code', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '8', placeholder: '••••••' })
    const go = h('button', { type: 'submit', class: 'btn btn-primary btn-block btn-tall' }, 'Sign in')
    const again = h('button', { type: 'button', class: 'btn btn-plain btn-small', disabled: true, onclick: async () => {
      again.disabled = true
      try {
        await api.post('/api/login/start', { email: address })
        toast('Another code is on its way.')
        wait()
      } catch (error) {
        problem(error)
        again.disabled = false
      }
    } }, 'Send again')
    const wait = () => setTimeout(() => (again.disabled = false), 30000)
    let busy = false
    const submit = async () => {
      if (busy) return
      busy = true
      go.disabled = true
      try {
        await api.post('/api/login/check', { email: address, code: code.value })
        // Back to the page they were opening, as long as it's a page here (never //another-site).
        const here = location.pathname + location.search
        location.assign(/^\/(?![\/\\])/.test(here) && !/[\x00-\x20]/.test(here) ? here : '/')
      } catch (error) {
        problem(error)
        go.disabled = false
        busy = false
        code.select()
      }
    }
    code.addEventListener('input', () => {
      if (code.value.replace(/\D/g, '').length === 6) submit()
    })
    fill(area, h('form', { class: 'stack', onsubmit: (event) => {
      event.preventDefault()
      submit()
    } },
    h('p', { role: 'status', style: { 'overflow-wrap': 'anywhere' } }, 'We emailed a code to ', h('b', null, address), '.'),
    h('label', { class: 'field' }, h('span', null, 'The code from the email'), code,
      h('span', { class: 'hint' }, 'Not there in a minute? Look in Junk or Spam.')),
    go,
    h('div', { class: 'row', style: { 'justify-content': 'space-between' } },
      again,
      h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => askEmail(address) }, 'Wrong email?'))))
    // Typing a code is no time for the setup code.
    media.hidden = true
    wait()
    code.focus()
  }

  if (app.can.login) askEmail()
  else fill(area, h('p', null, `Signing in isn’t switched on yet. ${app.team} is setting it up.`))

  return h('main', { class: 'welcome', id: 'main' }, h('div', { class: 'card' },
    h('h1', null, 'Sign in'),
    area,
    media
  ))
}

export function setup(app, done) {
  const code = h('input', { class: 'input', id: 's-code', autocomplete: 'off', required: true })
  const name = h('input', { class: 'input', id: 's-name', autocomplete: 'name', required: true, maxlength: '80' })
  const phone = h('input', { class: 'input', id: 's-phone', type: 'tel', autocomplete: 'tel', maxlength: '40' })
  const email = h('input', { class: 'input', id: 's-email', type: 'email', autocomplete: 'email', maxlength: '200', required: true })
  const card = h('div', { class: 'card' })
  const form = h('form', { class: 'stack', onsubmit: async (event) => {
    event.preventDefault()
    const button = form.querySelector('button[type=submit]')
    button.disabled = true
    try {
      const result = await api.post('/api/setup', { code: code.value, name: name.value, phone: phone.value, email: email.value })
      fill(card,
        h('h1', null, 'You’re in.'),
        h('p', { class: 'lead' }, app.can.login
          ? `This stays signed in. On another phone or computer, go to ${location.host} and sign in with ${result.me.email}.`
          : `This stays signed in. On another phone or computer, go to ${location.host} and sign in with the setup code.`),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => done('/settings') }, 'Add the pastors', icon('right', 20))
      )
    } catch (error) {
      problem(error)
      button.disabled = false
    }
  } },
  h('label', { class: 'field' }, h('span', null, 'Setup code'), code, h('span', { class: 'hint' }, 'The SETUP_CODE in the Cloudflare project’s settings.')),
  h('label', { class: 'field' }, h('span', null, 'Your name'), name),
  h('label', { class: 'field' }, h('span', null, 'Your mobile number ', h('span', { class: 'muted' }, '(optional)')), phone),
  h('label', { class: 'field' }, h('span', null, 'Your email'), email, h('span', { class: 'hint' }, 'So you can sign in with a code on any phone or computer.')),
  h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Set it up'))

  card.append(
    h('h1', null, `Set up ${app.team} review`),
    h('p', { class: 'lead' }, 'You’re the first one here, so you’ll be on the media team. Next you’ll add the pastors.'),
    form
  )
  return h('main', { class: 'welcome', id: 'main' }, card)
}
