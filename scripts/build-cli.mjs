// Bundles the `cutalong` command Claude Code runs (src/cli) into one file the app ships beside itself
// (electron-builder.yml: out/cli -> Resources/cli). It needs nothing but Node's own modules, and runs in the
// app's own program as Node, so it holds everything it uses. Run after electron-vite build. esbuild is called
// through its own module rather than node_modules/.bin, which on Windows is a .cmd that can't be run directly.
import { build } from 'esbuild'
import { existsSync, mkdirSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'out/cli/cutalong.cjs')
mkdirSync(dirname(out), { recursive: true })
await build({
  entryPoints: [join(root, 'src/cli/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: out,
  logLevel: 'warning'
})
if (!existsSync(out)) throw new Error('the cutalong command was not written')
console.log(`[cli] ${out}`)
