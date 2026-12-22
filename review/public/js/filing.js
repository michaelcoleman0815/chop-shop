// Saving the approved photos to the media team's Google Drive: the server does the copying (server/filing.js), a few
// files at a time, and a page that's open asks it to carry on. The Folders page is where Drive is connected.

import { h, icon, api, toast, problem, dialog, confirmBox, menu } from './ui.js'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Keeps it going while this page is open, for whoever has it open. Quiet: nothing here shows, and a problem just ends
// it (the next page opened, or the reminder clock, takes it up).
let helping = false
export async function keepFiling() {
  if (helping) return
  helping = true
  let idle = 0
  try {
    while (idle < 6) {
      const { did, more } = await api.post('/api/filing/more')
      if (!more) break
      idle = did ? 0 : idle + 1
      if (!did) await wait(5000)
    }
  } catch {
    // Offline, or signed out: leave it.
  } finally {
    helping = false
  }
}

const steps = () => dialog('Save approved photos to Drive', h('div', { class: 'stack' },
  h('p', null, 'Once every pastor has answered, the page can make a folder in Google Drive and put everything they approved in it.'),
  h('p', null, 'It needs a free Google sign-in for the page first, made once by whoever set the page up. The README’s “Saving approved photos to Drive” has the steps.')),
{ actions: [{ label: 'OK', primary: true }] })

async function connect() {
  const ok = await confirmBox('Connect Google Drive?',
    'Google asks which account to use and shows what the page may do: only see and change the files it makes itself. Pick the account the church’s photos are kept in.', 'Go to Google')
  if (!ok) return
  try {
    location.assign((await api.post('/api/filing/connect')).url)
  } catch (error) {
    problem(error)
  }
}

// On the Folders page, for the media team: whether approved photos go to Drive by themselves, and the one thing to do
// about it.
export function filingRow(app, changed) {
  const f = app.filing
  if (!f) return null
  const row = (mark, title, words, ...end) => h('section', { class: 'filing', 'aria-label': 'Saving to Drive' },
    h('span', { class: `folder-mark${mark === 'check' ? ' is-check' : ''}`, 'aria-hidden': 'true' }, icon(mark, 24)),
    h('div', { class: 'folder-words' }, h('b', null, title), h('span', { class: 'muted small' }, words)),
    h('div', { class: 'folder-actions' }, end))
  const go = (label) => h('button', { type: 'button', class: 'btn btn-quiet', onclick: connect }, label)
  if (!f.ready) return row('cloud', 'Approved photos can file themselves', 'Into a Drive folder for each review', h('button', { type: 'button', class: 'btn btn-quiet', onclick: steps }, 'How'))
  if (f.broken) return row('cloud', 'Google signed this page out', 'Approved photos wait until it’s connected again', go('Connect'))
  if (!f.on) return row('cloud', 'Save approved photos to Drive', 'A folder for each review, made by itself', go('Connect'))
  return row(f.full ? 'cloud' : 'check', f.full ? 'Google Drive is full' : 'Approved photos save to Drive', f.full ? 'Make some room and saving carries on by itself' : f.email || 'Google Drive',
    f.url ? h('a', { class: 'btn btn-quiet', href: f.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open') : null,
    menu('More for saving to Drive', () => [
      { label: 'Use another account', icon: 'refresh', run: connect },
      '-',
      { label: 'Stop saving to Drive', icon: 'x', danger: true, run: async () => {
        if (!(await confirmBox('Stop saving to Drive?', 'Everything already in Drive stays there.', 'Stop', { danger: true }))) return
        try {
          await api.del('/api/filing')
          await changed()
        } catch (error) {
          problem(error)
        }
      } }
    ]))
}

// Back from Google: `word` is what the server made of the answer.
export async function backFromGoogle(app, word) {
  if (word === 'on') {
    // Asked afresh: what this page knew a moment ago is from before it was connected.
    app.filing = (await api.get('/api/me').catch(() => app)).filing
    await dialog('Drive is connected', h('div', { class: 'stack' },
      h('p', null, 'There’s a new folder in ', h('b', null, app.filing?.email || 'your Drive'), ' called ', h('b', null, `${app.team} approved`), '. Each review gets its own folder inside it.'),
      h('p', { class: 'muted' }, 'To share it with everyone, move it into the folder you already share. The page still finds it there.')),
    { actions: [{ label: 'Done', primary: true }] })
    return
  }
  toast({
    declined: 'Drive wasn’t connected.',
    unticked: 'Drive wasn’t connected: Google’s page has a box to tick that lets this page add files. Try again and tick it.',
    refused: 'Google didn’t accept it. Check the Google keys in Cloudflare, then try again.'
  }[word] || 'That took too long, so it was stopped to be safe. Try again.', { bad: true, ms: 6000 })
}
