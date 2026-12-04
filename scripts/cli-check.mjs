#!/usr/bin/env node
// The `cutalong` command end to end against the built app (tests/cli-check.ts): build first with
// `npx electron-vite build && node scripts/build-cli.mjs`, then `node scripts/cli-check.mjs [--keep]`.
// It opens a Cutalong window of its own on folders of its own, and closes it when done.
import { execFileSync, spawnSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { dependencies = {}, devDependencies = {} } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const externals = Object.keys({ ...dependencies, ...devDependencies }).map((name) => `--external:${name}`)
const dir = mkdtempSync(join(tmpdir(), 'cutalong-cli-check-build-'))
const bundle = join(dir, 'cli-check.cjs')
try {
  execFileSync(
    join(root, 'node_modules/.bin/esbuild'),
    [join(root, 'tests/cli-check.ts'), '--bundle', '--platform=node', '--target=node20', ...externals, `--outfile=${bundle}`, '--log-level=warning'],
    { stdio: 'inherit' }
  )
  const r = spawnSync(process.execPath, [bundle, ...process.argv.slice(2)], {
    stdio: 'inherit',
    cwd: root,
    env: { ...process.env, NODE_PATH: join(root, 'node_modules') }
  })
  process.exitCode = r.status ?? 1
} finally {
  rmSync(dir, { recursive: true, force: true })
}
