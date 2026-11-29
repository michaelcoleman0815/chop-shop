// Signing in with a mobile number and a code by text, through Twilio Verify: Twilio makes the code, texts it
// from its own registered numbers (so no A2P 10DLC registration is needed, unlike ordinary texts) and checks
// it. Set in Cloudflare: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_VERIFY_SID (the Verify service's SID,
// which starts VA). Codes only ever go to numbers on the People page, so nobody can run up a bill with this.

import { Fail } from './util.js'
import { e164 } from './send.js'

const api = (env) => env.TWILIO_VERIFY_API || 'https://verify.twilio.com'

export function loginReady(env) {
  return Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_VERIFY_SID)
}

async function post(env, path, fields) {
  const sid = env.TWILIO_ACCOUNT_SID
  try {
    return await fetch(`${api(env)}/v2/Services/${encodeURIComponent(env.TWILIO_VERIFY_SID)}/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${sid}:${env.TWILIO_AUTH_TOKEN}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams(fields)
    })
  } catch (error) {
    console.error(`login: Twilio could not be reached (${error?.message || error})`)
    throw new Fail(502, 'twilio-down', 'The text couldn’t be sent just now. Try again in a minute.')
  }
}

// Texts a code. Twilio allows five codes to a number in ten minutes.
export async function sendCode(env, phone) {
  const response = await post(env, 'Verifications', { To: e164(phone), Channel: 'sms' })
  if (response.ok) return
  if (response.status === 429) throw new Fail(429, 'too-many', 'That’s a lot of codes. Wait ten minutes, then ask for another.')
  console.error(`login: Twilio refused to send a code (${response.status})`)
  throw new Fail(502, 'twilio-refused', 'The text couldn’t be sent. Ask TLC Media to check the number on the People page.')
}

// True for the right code; false for a wrong one. A code that has run out, or been tried too often, says so.
export async function checkCode(env, phone, code) {
  const response = await post(env, 'VerificationCheck', { To: e164(phone), Code: code })
  if (response.status === 404) throw new Fail(410, 'code-old', 'That code has run out. Ask for a new one.')
  if (response.status === 429) throw new Fail(429, 'too-many', 'That code was tried too many times. Ask for a new one.')
  if (!response.ok) {
    console.error(`login: Twilio couldn’t check a code (${response.status})`)
    throw new Fail(502, 'twilio-refused', 'The code couldn’t be checked just now. Try again in a minute.')
  }
  const data = await response.json()
  return data.status === 'approved'
}
