// Signing in with an email address and a 6-digit code sent to it. The code is made here and kept only as a hash.
// It works for 15 minutes and for five tries, and it's used up once it works. Codes only go to emails on the
// People page, at most five to one person an hour. Sending uses Resend (RESEND_API_KEY; see send.js), which
// is free for up to 3,000 emails a month.

import config from '../review.config.mjs'
import { fail, sha256, firstName } from './util.js'
import { channels, sendEmail } from './send.js'

const MINUTES = 15
const TRIES = 5
const SENDS_AN_HOUR = 5
const USED = '1970-01-01T00:00:00.000Z'

export const loginReady = (env) => channels(env).email

const codeHash = (personId, code) => sha256(`${personId}:${code}`)

function makeCode() {
  return String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0')
}

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

function message(person, code) {
  const hi = `Hi ${firstName(person.name)},`
  const lines = [
    `Your code to sign in to ${config.team} review is:`,
    code,
    `Type it on the sign-in page. It works for ${MINUTES} minutes.`,
    'If you didn’t ask for it, you can ignore this email.'
  ]
  return {
    // The code first, so it can be read from the notification without opening the email.
    subject: `${code} is your ${config.team} sign-in code`,
    body: `${hi}\n\n${lines.join('\n\n')}`,
    html: `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:17px;line-height:1.5;color:#1d1b19">
<p>${escape(hi)}</p>
<p>${escape(lines[0])}</p>
<p style="font-size:36px;font-weight:700;letter-spacing:6px;margin:18px 0">${code}</p>
<p>${escape(lines[2])}</p>
<p style="color:#6b6560;font-size:15px">${escape(lines[3])}</p>
</div>`
  }
}

// Emails a new code, which replaces any earlier one.
export async function sendCode(env, db, person) {
  const row = await db.first('SELECT sends, window_at FROM login_codes WHERE person_id = ?', person.id)
  const freshHour = !row || Date.parse(row.window_at) < Date.now() - 3600 * 1000
  if (!freshHour && row.sends >= SENDS_AN_HOUR) {
    fail(429, 'too-many', 'That’s a lot of codes for one hour. Use the newest email, or try again later.')
  }
  const code = makeCode()
  await db.run(
    'INSERT OR REPLACE INTO login_codes (person_id, hash, expires_at, tries, sends, window_at) VALUES (?, ?, ?, 0, ?, ?)',
    person.id, await codeHash(person.id, code), new Date(Date.now() + MINUTES * 60 * 1000).toISOString(),
    freshHour ? 1 : row.sends + 1, freshHour ? new Date().toISOString() : row.window_at
  )
  const m = message(person, code)
  if (!(await sendEmail(env, person.email, m.subject, m.body, m.html))) {
    fail(502, 'email-failed', 'The email couldn’t be sent just now. Try again in a minute.')
  }
}

// Fails with what's wrong, or returns once the code is right (and uses it up).
export async function checkCode(db, person, code) {
  const row = await db.first('SELECT hash, expires_at, tries FROM login_codes WHERE person_id = ?', person.id)
  if (!row || Date.parse(row.expires_at) < Date.now()) fail(410, 'code-old', 'That code has run out. Ask for a new one.')
  // Each try is counted before the code is compared, in one statement, so tries sent all at once can't get
  // past the five.
  const counted = await db.run('UPDATE login_codes SET tries = tries + 1 WHERE person_id = ? AND hash = ? AND tries < ?', person.id, row.hash, TRIES)
  if (!counted?.meta?.changes) fail(429, 'too-many', 'That code was tried too many times. Ask for a new one.')
  if ((await codeHash(person.id, code)) !== row.hash) {
    fail(400, 'wrong-code', row.tries + 1 >= TRIES
      ? 'That code isn’t right, and it’s been tried too many times. Ask for a new one.'
      : 'That code isn’t right. Check the email and try again.')
  }
  // Used up, once: two right answers at once can't both sign in.
  const used = await db.run("UPDATE login_codes SET hash = '', expires_at = ? WHERE person_id = ? AND hash = ?", USED, person.id, row.hash)
  if (!used?.meta?.changes) fail(410, 'code-old', 'That code has run out. Ask for a new one.')
}
