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

  return h('main', { class: 'welcome', id: 'main' }, h('div', { class: 'card' },
    h('h1', null, `${app.team} review`),
    old ? h('p', { class: 'error-box' }, 'That link has stopped working. Links last a couple of months, and a new one opens it again.') : null,
    h('p', { class: 'lead' }, `This page is where the ${app.church} pastors look at photos and videos before they go out.`),
    h('p', null, `To open it, tap the link ${app.team} sent you by text or email. There’s no password.`),
    form || h('p', { class: 'muted' }, `Lost the link? Ask ${app.team} to send you a new one.`),
    h('details', { class: 'recover' },
      h('summary', null, `On the media team? Sign in with the setup code`),
      recover)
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
  h('label', { class: 'field' }, h('span', null, 'Your email ', h('span', { class: 'muted' }, '(optional)')), email),
  h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Set it up'))

  card.append(
    h('h1', null, `Set up ${app.team} review`),
    h('p', { class: 'lead' }, 'You’re the first one here, so you’ll be on the media team. Next you’ll add the pastors.'),
    form
  )
  return h('main', { class: 'welcome', id: 'main' }, card)
}
