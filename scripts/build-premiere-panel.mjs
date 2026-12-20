// Builds the Cutalong panel for Premiere Pro (src/premiere-panel) into the files the app carries and puts into
// Premiere when asked (main/panel-install, electron-builder.yml: out/premiere-panel-app -> Resources/premiere-panel).
// The page is one file with its style, script and fonts in it: the panel may load nothing from anywhere else.
import { build } from 'esbuild'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const from = join(root, 'src/premiere-panel')
const out = join(root, 'out/premiere-panel-app')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

const bundle = async (entry, more) => {
  const r = await build({
    entryPoints: [join(from, entry)],
    bundle: true,
    write: false,
    minify: true,
    format: 'iife',
    target: 'safari15',
    legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'warning',
    ...more
  })
  return r.outputFiles[0].text
}

writeFileSync(join(out, 'index.js'), await bundle('index.ts', { external: ['premierepro', 'uxp'], minify: false, target: 'es2021' }))

const cutalong = join(root, 'src/renderer/src/cutalong/fonts')
const modules = join(root, 'node_modules')
const fonts = [
  ['Figtree Variable', 'normal', '300 900', join(modules, '@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2')],
  ['JetBrains Mono', 'normal', '400', join(modules, '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2')],
  ['Source Serif 4 Variable', 'normal', '200 900', join(cutalong, 'source-serif-4-latin-opsz-normal.woff2')],
  ['Source Serif 4 Variable', 'italic', '200 900', join(cutalong, 'source-serif-4-latin-opsz-italic.woff2')]
]
const faces = fonts
  .map(
    ([family, style, weight, file]) =>
      `@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};src:url(data:font/woff2;base64,${readFileSync(file).toString('base64')}) format('woff2')}`
  )
  .join('\n')
// A closing tag inside the script would end it early.
const script = (await bundle('view.tsx', { jsx: 'automatic' })).replace(/<\/(script)/gi, '<\\/$1')
const csp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; img-src data:"
writeFileSync(
  join(out, 'view.html'),
  `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>Cutalong</title><style>${faces}\n${readFileSync(join(from, 'view.css'), 'utf8')}</style></head><body><div id="root"></div><script>${script}</script></body></html>\n`
)
for (const name of ['index.html', 'icon-dark.png', 'icon-dark@2x.png', 'icon-light.png', 'icon-light@2x.png']) copyFileSync(join(from, name), join(out, name))
console.log(`[premiere] ${out}`)
