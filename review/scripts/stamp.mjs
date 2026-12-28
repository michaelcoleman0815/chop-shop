// Puts the page's code under an address that changes whenever the code does, so nobody's phone is left on an old copy:
// index.html asks for /v/<stamp>/js/... and /v/<stamp>/app.css, and public/_redirects hands back the files themselves.
//
//   node scripts/stamp.mjs     after changing anything in public/js or app.css (npm test says if it was forgotten)

import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PUBLIC = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'public')
const INDEX = join(PUBLIC, 'index.html')

/** Ten letters that stand for everything in public/js and app.css. */
export function stampOf(dir = PUBLIC) {
  const files = readdirSync(join(dir, 'js'), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && !f.name.startsWith('.'))
    .map((f) => join(f.parentPath, f.name))
  const hash = createHash('sha256')
  for (const file of [...files, join(dir, 'app.css')].sort()) hash.update(file.slice(dir.length)).update('\0').update(readFileSync(file)).update('\0')
  return hash.digest('hex').slice(0, 10)
}

/** The page with every address of its code carrying the stamp. */
export const stamped = (html, stamp) => html.replace(/(href|src)="(?:\/v\/[^/"]+)?\/(js\/[^"]+|app\.css)"/g, `$1="/v/${stamp}/$2"`)

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const stamp = stampOf()
  writeFileSync(INDEX, stamped(readFileSync(INDEX, 'utf8'), stamp))
  console.log(`index.html asks for ${stamp}`)
}
