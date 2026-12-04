// Bundles the `cutalong` command Claude Code runs (src/cli) into one file the app ships beside itself
// (electron-builder.yml: out/cli -> Resources/cli). It needs nothing but Node's own modules, and runs in the
// app's own program as Node, so it holds everything it uses. Run after electron-vite build.
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'out/cli/cutalong.cjs')
mkdirSync(dirname(out), { recursive: true })
execFileSync(
  join(root, 'node_modules/.bin/esbuild'),
  [
    join(root, 'src/cli/index.ts'),
    '--bundle',
    '--platform=node',
    '--format=cjs',
    '--target=node20',
    `--outfile=${out}`,
    '--log-level=warning'
  ],
  { stdio: 'inherit' }
)
if (!existsSync(out)) throw new Error('the cutalong command was not written')
console.log(`[cli] ${out}`)
