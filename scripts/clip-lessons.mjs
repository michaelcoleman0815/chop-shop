// What people said about clips Cutalong made (main/clip-answers), added up, to read before changing how moments are
// picked: node scripts/clip-lessons.mjs [folder]. It only reads. The answers are people's own words about their own
// recordings: what is learned from them goes in the code, and never the words themselves.

import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const data = process.platform === 'win32' ? join(process.env.APPDATA ?? '', 'chop-shop') : join(homedir(), 'Library', 'Application Support', 'chop-shop')
const dir = process.argv[2] ?? join(data, 'learn', 'clips')
let names = []
try {
  names = readdirSync(dir).filter((n) => n.endsWith('.json'))
} catch {
  // No folder until the first clip.
}
const all = names.map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')))
// Whole sermons (main/whole-pick) are kept with the clips, and say nothing about picking a moment.
const isWhole = (c) => c.profile.endsWith('-whole')
const clips = all.filter((c) => !isWhole(c))
const sermons = all.filter(isWhole)
const verdict = ({ answer: a }) => (!a ? null : a.out ? 'out' : a.changes ? 'changes' : a.approved ? 'approved' : null)
const heard = clips.filter(verdict)
console.log(`${clips.length} clips made, ${heard.length} answered; ${sermons.length} whole sermons made, ${sermons.filter(verdict).length} answered`)

function table(title, of) {
  const rows = new Map()
  for (const c of heard) {
    const key = of(c)
    if (key === null) continue
    const row = rows.get(key) ?? { approved: 0, changes: 0, out: 0 }
    row[verdict(c)]++
    rows.set(key, row)
  }
  if (!rows.size) return
  console.log(`\n${title}`)
  for (const [key, r] of [...rows].sort(([a], [b]) => String(a).localeCompare(String(b), 'en', { numeric: true }))) {
    const n = r.approved + r.changes + r.out
    console.log(`  ${String(key).padEnd(16)} ${String(Math.round((r.approved / n) * 100)).padStart(3)}% approved of ${n}  (${r.changes} to fix, ${r.out} turned down)`)
  }
}
const band = (n, step) => `${Math.floor(n / step) * step} to ${Math.floor(n / step) * step + step}`
table('By the Cutalong that picked it', (c) => c.pick?.version ?? null)
table('By length, in seconds', (c) => band(c.durationSec, 15))
table('By how sure it was', (c) => (c.pick ? band(c.pick.score, 10) : null))
table('By words in the opening line', (c) => (c.pick?.hook ? band(c.pick.hook.split(/\s+/).length, 5) : null))
const whyNot = (list) => list.flatMap((c) => c.answer.why.filter((w) => w.verdict !== 'approved').map((w) => `  ${w.verdict === 'out' ? 'turned down' : 'to fix'}: “${c.title}”: ${w.text}`))
for (const [title, why] of [['Why not', whyNot(heard)], ['Why not, of whole sermons', whyNot(sermons.filter(verdict))]]) if (why.length) console.log([`\n${title}`, ...why].join('\n'))
