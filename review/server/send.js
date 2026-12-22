// Telling people there is something to look at.
//
// With no service set up, nothing is sent from here: the media team gets the message ready to go, and a
// button that opens Messages (or Mail) on their own phone with it filled in. A text from someone the pastor
// knows is the one they trust most. Automatic sending is there for when the team wants it:
//   - email through Resend: RESEND_API_KEY, which is free for up to 3,000 emails a month. They come from
//     "TLC Media <review@tlcmedia.cutalong.io>" (the team and domain in review.config.mjs) unless MAIL_FROM says
//     otherwise, so that domain is the one to add in Resend. Sign-in codes go this way too (login.js).
//   - texts through Twilio: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM (US numbers need A2P 10DLC
//     registration with Twilio before carriers deliver them; the README says more)
// In tests and on the local server, env.OUTBOX is an array and each message is pushed onto it instead.

import config from '../review.config.mjs'
import { firstName } from './util.js'

export function channels(env) {
  return {
    email: Boolean(env.OUTBOX || env.RESEND_API_KEY),
    text: Boolean(env.OUTBOX || (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM))
  }
}

// A number as Twilio wants it: +, the country code, then the digits.
export function e164(phone) {
  const raw = String(phone || '').trim()
  const digits = raw.replace(/\D/g, '')
  if (!digits) return ''
  if (raw.startsWith('+')) return `+${digits}`
  if (digits.length === 10 && config.countryCode) return `+${config.countryCode}${digits}`
  if (digits.length === 11 && digits.startsWith(config.countryCode)) return `+${digits}`
  return `+${digits}`
}

// The words of each message. Short, plain, from the media team, and the link last so it's easy to tap.
export function wording(kind, { person, url, title, things, titles = [] }) {
  const hi = `Hi ${firstName(person.name)},`
  if (kind === 'review') {
    const what = title ? `${things} for “${title}”` : things
    return {
      subject: title ? `Please look at: ${title}` : `${config.team}: something to look at`,
      body: `${hi} ${config.team} has ${what} ready for you to look at. Tap the link to open it, no password needed:\n${url}`
    }
  }
  if (kind === 'reminders') {
    const names = titles.map((t) => `“${t || 'Photos and videos'}”`)
    const list = names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and ')
    return {
      subject: `${config.team}: ${titles.length} reviews are waiting for you`,
      body: `${hi} a reminder from ${config.team}: ${list} are still waiting for you. Tap to open them:\n${url}`
    }
  }
  if (kind === 'reminder') {
    const what = title ? `“${title}”` : 'a review'
    return {
      subject: title ? `Still waiting: ${title}` : `${config.team}: still waiting for you`,
      body: `${hi} a reminder from ${config.team}: ${what} is still waiting for you. Tap to open it:\n${url}`
    }
  }
  // An invite: how to sign in, and a link that signs them in straight away the first time.
  const signIn = person.email ? ` To sign in, go to ${config.domain} and type ${person.email}. We’ll email you a code.` : ''
  return {
    subject: `You’re on ${config.team} review`,
    body: `${hi} you’re on ${config.team} review, where you’ll look at photos and videos before they go out.${signIn} Or tap here to open it now:\n${url}`
  }
}

// What the media team can do with a message by hand: copy it, or open their own Messages or Mail with it.
export function byHand(person, message) {
  const phone = String(person.phone || '').replace(/[^\d+]/g, '')
  return {
    message: message.body,
    // "sms:number?&body=" is the form both iPhone and Android read.
    sms: phone ? `sms:${phone}?&body=${encodeURIComponent(message.body)}` : null,
    mailto: person.email
      ? `mailto:${encodeURIComponent(person.email)}?subject=${encodeURIComponent(message.subject)}&body=${encodeURIComponent(message.body)}`
      : null
  }
}

// Sends by text if the person has a phone and texts are set up, otherwise by email; says which, or null.
export async function deliver(env, person, message) {
  const can = channels(env)
  if (can.text && person.phone) {
    if (await sendText(env, e164(person.phone), message.body)) return 'text'
  }
  if (can.email && person.email) {
    if (await sendEmail(env, person.email, message.subject, message.body)) return 'email'
  }
  return null
}

async function sendText(env, to, body) {
  if (env.OUTBOX) {
    env.OUTBOX.push({ by: 'text', to, body })
    return true
  }
  try {
    const sid = env.TWILIO_ACCOUNT_SID
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${sid}:${env.TWILIO_AUTH_TOKEN}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({ To: to, From: env.TWILIO_FROM, Body: body })
    })
    if (!response.ok) console.error(`text: Twilio answered ${response.status}`)
    return response.ok
  } catch (error) {
    console.error(`text: Twilio could not be reached (${error?.message || error})`)
    return false
  }
}

const mailFrom = (env) => env.MAIL_FROM || `${config.team} <review@${config.domain}>`

export async function sendEmail(env, to, subject, body, html = null) {
  if (env.OUTBOX) {
    env.OUTBOX.push({ by: 'email', to, subject, body, html })
    return true
  }
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: mailFrom(env), to: [to], subject, text: body, ...(html ? { html } : {}) })
    })
    // Resend says why in the body (an unverified domain, a bad key, the day's limit), which shows in Cloudflare's logs.
    if (!response.ok) console.error(`email: Resend answered ${response.status}: ${(await response.text().catch(() => '')).slice(0, 300)}`)
    return response.ok
  } catch (error) {
    console.error(`email: Resend could not be reached (${error?.message || error})`)
    return false
  }
}
