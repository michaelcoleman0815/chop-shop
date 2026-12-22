// The Claude key as the media team puts it in, on the page's Settings, so nobody has to open Cloudflare for it.
//
// It's checked with Anthropic first (listing models, which costs nothing), then kept in the database, locked with the
// setup code so a copy of the database alone doesn't give it away. It's never sent back to the page, which is only
// told its last four characters. A key set in Cloudflare (ANTHROPIC_API_KEY) still works; one put in here is used
// ahead of it.

import { fail, now } from './util.js'

const NAME = 'claude_key'
const api = (env) => env.CLAUDE_API || 'https://api.anthropic.com'
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
const bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

async function lock(env) {
  if (!env.SETUP_CODE) fail(503, 'no-code', 'Add SETUP_CODE to the Cloudflare project first. The README says how.')
  const seed = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`the review page's keys\n${String(env.SETUP_CODE).trim()}`))
  return crypto.subtle.importKey('raw', seed, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

const saved = async (db) => {
  const row = await db.first('SELECT value FROM settings WHERE key = ?', NAME)
  return row ? JSON.parse(row.value) : null
}

// What Settings shows about it.
export async function claudeKeyInfo(env, db) {
  const row = await saved(db)
  if (row) return { on: true, end: row.end, at: row.at, here: true }
  return { on: Boolean(env.ANTHROPIC_API_KEY), here: false }
}

export async function saveClaudeKey(env, db, given) {
  const key = String(given || '').replace(/\s+/g, '')
  if (!/^sk-ant-[\w-]{12,300}$/.test(key)) fail(400, 'not-a-key', 'That isn’t a whole Claude key. It starts with sk-ant- and is about 100 characters long.')
  const box = await lock(env)
  let status
  try {
    status = (await fetch(`${api(env)}/v1/models?limit=1`, { headers: { 'x-api-key': key, 'anthropic-version': '2026-10-21' } })).status
  } catch {
    status = 0
  }
  if (status === 401 || status === 403) fail(400, 'claude-key', 'Anthropic didn’t accept that key. Copy it again, or make a new one in the Claude Console.')
  if (status !== 200) fail(503, 'claude-busy', 'Anthropic couldn’t be reached to check the key, so it wasn’t saved. Try again in a minute.')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, box, new TextEncoder().encode(key))
  await db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', NAME,
    JSON.stringify({ iv: b64(iv), data: b64(data), end: key.slice(-4), at: now() }))
}

export const dropClaudeKey = (db) => db.run('DELETE FROM settings WHERE key = ?', NAME)

// env with the key to use in it: the one put in on the page, or Cloudflare's.
export async function withClaudeKey(env, db) {
  const row = await saved(db)
  if (!row) return env
  try {
    const key = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(row.iv) }, await lock(env), bytes(row.data))
    return { ...env, ANTHROPIC_API_KEY: new TextDecoder().decode(key) }
  } catch {
    // The setup code has changed since, so it can't be read any more.
    fail(503, 'claude-key', 'The Claude key needs putting in again: open Settings, under your initial.')
  }
}
