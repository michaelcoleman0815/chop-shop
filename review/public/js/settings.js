// Settings, for the media team: the Claude key that tells near-identical photos apart. The key goes to the server and
// stays there (server/keys.js); this page only ever learns its last four characters.

import { h, icon, api, toast, problem, dialog, confirmBox, menu, fill } from './ui.js'

const CONSOLE = 'https://platform.claude.com/settings/keys'

async function askForKey() {
  const input = h('input', {
    class: 'input', id: 's-key', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'sk-ant-…',
    onkeydown: (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      event.target.closest('dialog').querySelector('.btn-primary').click()
    }
  })
  setTimeout(() => input.focus(), 50)
  return dialog('Your Claude key', h('div', { class: 'stack' },
    h('p', null, 'Make one in the ', h('a', { href: CONSOLE, target: '_blank', rel: 'noopener noreferrer' }, 'Claude Console', h('span', { class: 'visually-hidden' }, ', opens in a new tab')), ', under API keys, then paste it here.'),
    h('label', { class: 'field' }, h('span', null, 'Key'), input,
      h('span', { class: 'hint' }, 'Claude bills that account: roughly $1 to $4 for a Sunday of 500 to 800 photos.'))),
  { actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, run: () => api.post('/api/settings/claude', { key: input.value }) }] })
}

export async function settingsPage(app) {
  const root = h('main', { class: 'page stack-lg', id: 'main' })
  let claude = (await api.get('/api/settings')).claude

  async function changed(words) {
    claude = (await api.get('/api/settings')).claude
    app.claude = claude.on
    render()
    toast(words)
  }
  const put = async () => (await askForKey()) && changed('Claude is on.')
  async function remove() {
    if (!(await confirmBox('Take the key out?', 'Near-identical photos go back to being compared by their pixels alone. The key still works in your Claude account.', 'Take it out', { danger: true }))) return
    try {
      await api.del('/api/settings/claude')
      await changed('The key is out.')
    } catch (error) {
      problem(error)
    }
  }

  function render() {
    const words = !claude.on ? 'Tells near-identical photos apart and picks the best one'
      : claude.here ? `Key ending in ${claude.end}` : 'Its key is set in Cloudflare'
    fill(root,
      h('div', { class: 'page-head' }, h('h1', null, 'Settings')),
      h('section', { class: 'filing', 'aria-label': 'Claude' },
        h('span', { class: `folder-mark${claude.on ? ' is-check' : ''}`, 'aria-hidden': 'true' }, icon(claude.on ? 'check' : 'spark', 24)),
        h('div', { class: 'folder-words' }, h('b', null, claude.on ? 'Claude is on' : 'Claude'), h('span', { class: 'muted small' }, words)),
        h('div', { class: 'folder-actions' }, claude.here
          ? menu('More for Claude', () => [{ label: 'Change the key', icon: 'edit', run: put }, '-', { label: 'Take the key out', icon: 'trash', danger: true, run: remove }])
          : h('button', { type: 'button', class: 'btn btn-quiet', onclick: put }, claude.on ? 'Change' : 'Add a key'))))
  }
  render()
  return root
}
