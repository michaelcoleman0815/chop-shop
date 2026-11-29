// The two pages for someone who isn't signed in: the very first setup, and "open the link you were sent".

import { h, icon, api, toast, problem, copy, fill } from './ui.js'

export function signedOut(app) {
  const old = new URLSearchParams(location.search).get('link') === 'old'
  const canSend = app.can.text || app.can.email
  const contact = h('input', { class: 'input', id: 'contact', type: 'text', autocomplete: app.can.text ? 'tel' : 'email', placeholder: canSend && app.can.text ? 'For example 615 555 0142' : 'name@example.com' })
  const reply = h('p', { class: 'lead', role: 'status' })
  const form = canSend ? h('form', { class: 'stack', onsubmit: async (event) => {
    event.preventDefault()
    const button = form.querySelector('button')
    button.disabled = true
    try {
      const result = await api.post('/api/link', { contact: contact.value })
      reply.textContent = result.message
      form.replaceWith(reply)
    } catch (error) {
      problem(error)
    } finally {
      button.disabled = false
    }
  } },
  h('label', { class: 'field' },
    h('span', null, 'Lost the link? Get a new one.'),
    contact,
    h('span', { class: 'hint' }, `Your ${app.can.text ? 'mobile number' : ''}${app.can.text && app.can.email ? ' or ' : ''}${app.can.email ? 'email address' : ''}, as ${app.team} has it.`)),
  h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, icon('send', 20), 'Send me a new link')) : null

  // The media team can always get back in with the setup code, even with no link and nobody to send one.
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
    h('summary', null, 'On the media team? Sign in with the setup code'),
    recover)

  // Signing in with a code, when email is set up: an email address, then the 6-digit code sent to it. The code
  // is in the email's subject, so it can be read from the notification, and six digits sign in by themselves.
  if (app.can.login) {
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
      h('label', { class: 'field' }, h('span', null, 'Your email'), email,
        h('span', { class: 'hint' }, `The email ${app.team} has for you. A code comes to it.`)),
      send)
      fill(area, form)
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
      } }, 'Send another code')
      const wait = () => setTimeout(() => (again.disabled = false), 30000)
      let busy = false
      const submit = async () => {
        if (busy) return
        busy = true
        go.disabled = true
        try {
          await api.post('/api/login/check', { email: address, code: code.value })
          location.assign(location.pathname === '/' ? '/' : location.pathname)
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
      h('p', { class: 'lead', role: 'status' }, `We emailed a code to ${address}. It can take a minute. If it isn’t there, look in Junk or Spam.`),
      h('label', { class: 'field' }, h('span', null, 'The code from the email'), code),
      go,
      h('div', { class: 'row', style: { 'justify-content': 'space-between' } },
        again,
        h('button', { type: 'button', class: 'btn btn-plain btn-small', onclick: () => askEmail(address) }, 'Use a different email'))))
      wait()
      code.focus()
    }
    askEmail()
    return h('main', { class: 'welcome', id: 'main' }, h('div', { class: 'card' },
      h('h1', null, 'Sign in'),
      old ? h('p', { class: 'error-box' }, 'That link has stopped working. Sign in with your email instead.') : null,
      h('p', { class: 'lead' }, `${app.team} review: where the ${app.church} pastors look at photos and videos before they go out.`),
      area,
      h('p', { class: 'muted small' }, `Or tap the link ${app.team} sent you.`),
      media
    ))
  }

  return h('main', { class: 'welcome', id: 'main' }, h('div', { class: 'card' },
    h('h1', null, `${app.team} review`),
    old ? h('p', { class: 'error-box' }, 'That link has stopped working. Links last a couple of months, and a new one opens it again.') : null,
    h('p', { class: 'lead' }, `This page is where the ${app.church} pastors look at photos and videos before they go out.`),
    h('p', null, `To open it, tap the link ${app.team} sent you by text or email. There’s no password.`),
    form || h('p', { class: 'muted' }, `Lost the link? Ask ${app.team} to send you a new one.`),
    media
  ))
}

export function setup(app, done) {
  const code = h('input', { class: 'input', id: 's-code', autocomplete: 'off', required: true })
  const name = h('input', { class: 'input', id: 's-name', autocomplete: 'name', required: true, maxlength: '80' })
  const phone = h('input', { class: 'input', id: 's-phone', type: 'tel', autocomplete: 'tel', maxlength: '40' })
  const email = h('input', { class: 'input', id: 's-email', type: 'email', autocomplete: 'email', maxlength: '200' })
  const card = h('div', { class: 'card' })
  const form = h('form', { class: 'stack', onsubmit: async (event) => {
    event.preventDefault()
    const button = form.querySelector('button[type=submit]')
    button.disabled = true
    try {
      const result = await api.post('/api/setup', { code: code.value, name: name.value, phone: phone.value, email: email.value })
      fill(card,
        h('h1', null, 'You’re in.'),
        h('p', { class: 'lead' }, 'This computer stays signed in. To sign in on your phone too, open this link on it. Keep it somewhere safe: anyone with it can sign in as you.'),
        h('textarea', { class: 'copy-box', readonly: true, value: result.link, 'aria-label': 'Your sign-in link' }),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn btn-quiet', onclick: async () => toast((await copy(result.link)) ? 'Copied.' : 'Select the link and copy it.') }, icon('copy', 20), 'Copy my link'),
          h('button', { type: 'button', class: 'btn btn-primary', onclick: () => done('/people') }, 'Add the pastors', icon('right', 20)))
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
