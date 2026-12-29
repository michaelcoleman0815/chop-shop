// Settings, for the media team: who can sign in (team.js), and the Claude key that picks between photos and finds a
// sermon's best moments.
// The key goes to the server and stays there (server/keys.js); this page only ever learns its last four characters.

import { h, icon, api, toast, problem, dialog, confirmBox, menu, fill, shift } from './ui.js'
import { peopleSection, storageLine } from './team.js'
import { notifyCard } from './notify.js'

const CONSOLE = 'https://platform.claude.com/settings/keys'

/** Asks for the Claude key and saves it; false when they cancel. */
export async function askForKey() {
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
      h('span', { class: 'hint' }, 'Claude bills that account.'))),
  { actions: [{ label: 'Cancel' }, { label: 'Save', primary: true, run: () => api.post('/api/settings/claude', { key: input.value }) }] })
}

export async function settingsPage(app, signOut) {
  const beside = h('div', { class: 'stack' })
  const [people, settings] = await Promise.all([peopleSection(app), api.get('/api/settings')])
  let { claude, computers } = settings

  async function changed(words) {
    claude = (await api.get('/api/settings')).claude
    app.claude = claude.on
    render()
    toast(words)
  }
  const put = async () => (await askForKey()) && changed('Claude is on.')
  async function remove() {
    if (!(await confirmBox('Take the key out?', 'Photos go back to being compared by their pixels alone, and sermons can’t be clipped. The key still works in your Claude account.', 'Take it out', { danger: true }))) return
    try {
      await api.del('/api/settings/claude')
      await changed('The key is out.')
    } catch (error) {
      problem(error)
    }
  }

  async function disconnect(c) {
    if (!(await confirmBox(`Disconnect ${c.name}?`, 'It stops making clips for this page.', 'Disconnect', { danger: true }))) return
    try {
      await api.del(`/api/computers/${c.id}`)
      computers = computers.filter((x) => x.id !== c.id)
      render()
    } catch (error) {
      problem(error)
    }
  }

  const render = () => shift(beside, redraw)
  function redraw() {
    const words = !claude.on ? 'Picks the best photos and makes the clips'
      : claude.here ? `Key ending in ${claude.end}` : 'Its key is set in Cloudflare'
    fill(beside,
      h('section', { class: 'filing', 'aria-label': 'Claude', dataset: { key: 'claude' } },
        h('span', { class: `folder-mark${claude.on ? ' is-check' : ''}`, 'aria-hidden': 'true' }, icon(claude.on ? 'check' : 'spark', 24)),
        h('div', { class: 'folder-words' }, h('b', null, claude.on ? 'Claude is on' : 'Claude'), h('span', { class: 'muted small' }, words)),
        h('div', { class: 'folder-actions' }, claude.here
          ? menu('More for Claude', () => [{ label: 'Change the key', icon: 'edit', run: put }, '-', { label: 'Take the key out', icon: 'trash', danger: true, run: remove }])
          : h('button', { type: 'button', class: 'btn btn-quiet', onclick: put }, claude.on ? 'Change' : 'Add a key'))),
      // The computers Cutalong makes the clips on. The Clips page connects them; this is where one is let go.
      ...computers.map((c) => h('section', { class: 'filing', 'aria-label': 'Cutalong', dataset: { key: c.id } },
        h('span', { class: `folder-mark${c.on ? ' is-check' : ''}`, 'aria-hidden': 'true' }, icon(c.on ? 'check' : 'scissors', 24)),
        h('div', { class: 'folder-words' }, h('b', null, 'Cutalong'), h('span', { class: 'muted small' }, c.on ? `Open on ${c.name}` : c.name)),
        h('div', { class: 'folder-actions' }, menu('More for Cutalong', () => [{ label: 'Disconnect', icon: 'out', danger: true, run: () => disconnect(c) }])))),
      notifyCard(app))
  }
  render()
  return h('main', { class: 'page wide stack-lg', id: 'main' },
    h('div', { class: 'page-head' }, h('h1', null, 'Settings')),
    h('div', { class: 'settings' }, people, beside),
    h('div', { class: 'foot-line' }, settings.storage ? storageLine(settings.storage) : null,
      // The bar down the side has the way out too; a phone hasn't got one.
      h('button', { type: 'button', class: 'foot-out', onclick: signOut }, 'Sign out')))
}
