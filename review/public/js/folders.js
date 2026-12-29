// The team's folders: links to the raw footage, the raw photos, and the approved and edited ones, wherever they're
// kept (Google Drive, mostly). Everyone signed in can open them or copy the links to send on; the media team adds,
// changes and removes them. Only the links live here: what's in the folders, and who can open them, stays in Drive.

import { h, icon, api, toast, problem, dialog, confirmBox, copy, fill, menu, shift, fold } from './ui.js'
import { filingRow, backFromGoogle } from './filing.js'

const PLACES = [[/(^|\.)google\.com$/, 'Google Drive'], [/(^|\.)dropbox\.com$/, 'Dropbox'], [/(^|\.)icloud\.com$/, 'iCloud'], [/(^|\.)(1drv\.ms|sharepoint\.com|live\.com)$/, 'OneDrive']]

export function placeOf(url) {
  try {
    const host = new URL(url).hostname
    return PLACES.find(([test]) => test.test(host))?.[1] || host.replace(/^www\./, '')
  } catch {
    return ''
  }
}

// What a folder holds, from its name: the picture beside it.
export function kindOfFolder(name) {
  if (/approv/i.test(name)) return 'check'
  if (/video|footage|film|clip|reel|sermon/i.test(name)) return 'video'
  if (/edit/i.test(name)) return 'pencil'
  if (/photo|pic|image/i.test(name)) return 'image'
  return 'folder'
}

// All of them as one message, to paste into a text when someone asks.
export const asMessage = (app, folders) => [`${app.team} folders`, ...folders.map((f) => `${f.name}\n${f.url}`)].join('\n\n')

async function copyLink(f) {
  toast((await copy(f.url)) ? `Link to ${f.name} copied.` : 'Couldn’t copy the link. Open the folder and copy it from there.', {})
}

async function sendAll(app, folders) {
  const words = asMessage(app, folders)
  // A phone's own Share sheet goes straight to Messages; a computer copies.
  if (navigator.share && window.matchMedia?.('(pointer: coarse)').matches) {
    try {
      await navigator.share({ text: words })
      return
    } catch (error) {
      if (error?.name === 'AbortError') return
    }
  }
  toast((await copy(words)) ? 'All the links are copied. Paste them into a text or an email.' : 'Couldn’t copy the links.')
}

export function folderList(folders, { edit = null, remove = null, side = false } = {}) {
  return h('ul', { class: `folders${side ? ' folders-side' : ''}` }, folders.map((f) => h('li', { class: 'folder', dataset: { key: f.id } },
    h('a', { class: 'folder-open', href: f.url, target: '_blank', rel: 'noopener noreferrer' },
      h('span', { class: `folder-mark is-${kindOfFolder(f.name)}`, 'aria-hidden': 'true' }, icon(kindOfFolder(f.name), 24)),
      h('span', { class: 'folder-words' },
        h('b', null, f.name),
        h('span', { class: 'muted small folder-where' }, placeOf(f.url), h('span', { class: 'visually-hidden' }, ', opens in a new tab')))),
    h('div', { class: 'folder-actions' },
      h('button', { type: 'button', class: 'btn btn-plain btn-icon folder-copy', 'aria-label': `Copy the link to ${f.name}`, title: 'Copy the link', onclick: () => copyLink(f) }, icon('link', 20)),
      edit ? menu(`More for ${f.name}`, () => [
        // On a phone the row is only the folder and this menu.
        window.matchMedia?.('(max-width: 47.99rem)').matches ? { label: 'Copy the link', icon: 'link', run: () => copyLink(f) } : null,
        { label: 'Change the name or link', icon: 'edit', run: () => edit(f) },
        '-',
        { label: 'Take it off this page', icon: 'trash', danger: true, run: () => remove(f) }
      ].filter(Boolean)) : null)
  )))
}

const NAMES = ['Raw footage', 'Raw photos', 'Approved photos', 'Edited photos']

function folderForm(f = {}, taken = []) {
  const name = h('input', { class: 'input', id: 'f-name', autocomplete: 'off', maxlength: '80', placeholder: 'For example: Raw photos', required: true })
  const url = h('input', { class: 'input', id: 'f-url', type: 'text', inputmode: 'url', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: '2000', placeholder: 'https://drive.google.com/drive/folders/…', required: true })
  name.value = f.name || ''
  url.value = f.url || ''
  const left = f.id ? [] : NAMES.filter((n) => !taken.some((t) => t.toLowerCase() === n.toLowerCase()))
  const chips = left.length ? h('div', { class: 'chips', role: 'group', 'aria-label': 'Names to pick from' }, left.map((n) => h('button', {
    type: 'button', class: 'chip chip-plain', onclick: () => {
      name.value = n
      url.focus()
    }
  }, n))) : null
  return {
    el: h('div', { class: 'stack' },
      h('div', { class: 'stack', style: { gap: '10px' } }, h('label', { class: 'field' }, h('span', null, 'What’s in it'), name), chips),
      h('label', { class: 'field' }, h('span', null, 'The folder’s link'), url,
        h('span', { class: 'hint' }, 'In Google Drive: Share, then Copy link. Set it to “Anyone with the link” there, so it opens for everyone.'))),
    focus: () => name.focus(),
    values: () => ({ name: name.value, url: url.value })
  }
}

export async function foldersPage(app) {
  const team = app.me.role === 'team'
  const root = h('main', { class: 'page wide stack-lg', id: 'main' })
  let folders = (await api.get('/api/folders')).folders
  // Back from connecting Drive: say how it went, once.
  const word = new URLSearchParams(location.search).get('drive')
  if (word && team) {
    history.replaceState(null, '', '/folders')
    setTimeout(() => backFromGoogle(app, word), 0)
  }

  async function reload() {
    folders = (await api.get('/api/folders')).folders
    app.folders = folders.length
    render()
  }

  async function ask(title, f, ok, save) {
    const form = folderForm(f, folders.map((x) => x.name))
    let saved = false
    setTimeout(form.focus, 50)
    await dialog(title, form.el, { actions: [{ label: 'Cancel' }, { label: ok, primary: true, run: async () => {
      await save(form.values())
      saved = true
    } }] })
    if (saved) await reload()
  }
  const add = () => ask('Add a folder', {}, 'Add it', (values) => api.post('/api/folders', values))
  const edit = (f) => ask(`Change ${f.name}`, f, 'Save', (values) => api.patch(`/api/folders/${f.id}`, values))
  async function remove(f) {
    if (!(await confirmBox(`Take ${f.name} off this page?`, 'Only the link goes. The folder and everything in it stay where they are.', 'Take it off', { danger: true }))) return
    try {
      await api.del(`/api/folders/${f.id}`)
      if (window.matchMedia?.('(max-width: 47.99rem)').matches) await fold(root.querySelector(`[data-key="${f.id}"]`))
      await reload()
    } catch (error) {
      problem(error)
    }
  }

  const keyed = (el, key) => {
    if (el) el.dataset.key = key
    return el
  }
  const render = () => shift(root, redraw)
  function redraw() {
    fill(root,
      h('div', { class: 'page-head' },
        h('h1', null, 'Folders'),
        team && folders.length ? h('button', { type: 'button', class: 'btn btn-primary btn-new', onclick: add }, icon('plus', 20), h('span', null, 'Add a folder')) : null),
      folders.length
        ? folderList(folders, { side: true, ...(team ? { edit, remove } : {}) })
        : h('div', { class: 'empty' },
          h('span', { class: 'empty-mark', 'aria-hidden': 'true' }, icon('folder', 34)),
          h('h2', null, team ? 'Put your folders in one place' : 'No folders yet'),
          h('p', { class: 'lead' }, team
            ? 'Add the links to your raw footage, raw photos, and the approved and edited ones. Everyone who can sign in finds them here.'
            : `When ${app.team} adds a folder, it shows here.`),
          team ? h('button', { type: 'button', class: 'btn btn-primary', onclick: add }, icon('plus', 20), 'Add a folder') : null),
      // When someone asks for them: every link in one message.
      folders.length > 1 ? h('button', { type: 'button', class: 'btn btn-quiet folders-send', dataset: { key: 'send' }, onclick: () => sendAll(app, folders) }, icon('share', 20), 'Send all the links') : null,
      team ? keyed(filingRow(app, async () => {
        app.filing = (await api.get('/api/me')).filing
        render()
      }), 'filing') : null)
  }
  render()
  return root
}
