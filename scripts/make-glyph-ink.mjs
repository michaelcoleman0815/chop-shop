#!/usr/bin/env node
/**
 * Measures where each character's ink starts and stops inside its advance, and which pairs it kerns, for every face in
 * src/shared/motion/templates/glyphs.ts, and writes src/shared/motion/templates/glyph-ink.ts. A line's advance runs
 * from its first letter's origin to past its last one; the ink sits inside it, a few pixels in at each end, more for
 * some letters than others. Templates centre a line on what is drawn by taking those few pixels off (inkSpan in
 * measure.ts), and closes up the pairs a face kerns (a T over a w). Each face is measured at the weight whose advances
 * match its row in glyphs.ts.
 *
 * Usage: node scripts/make-glyph-ink.mjs
 */
import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const glyphs = readFileSync(join(ROOT, 'src/shared/motion/templates/glyphs.ts'), 'utf8')
const fonts = readFileSync(join(ROOT, 'src/shared/motion/fonts.ts'), 'utf8')

const GLYPHS = [...JSON.parse(glyphs.match(/export const GLYPHS = ("(?:[^"\\]|\\.)*")/)[1])]
const rows = [...glyphs.matchAll(/^ {2}'([^']+)': \[([\d, ]+)\]/gm)].map((m) => ({
  family: m[1],
  advance: m[2].split(',').map(Number)
}))
// Entries as objects (family: '…', file: '…') or as [family, file, label] rows mapped into them.
const files = new Map(
  [...fonts.matchAll(/family: '([^']+)',\s*file: '([^']+)'/g), ...fonts.matchAll(/\['([^']+)', '([^']+\.[ot]tf)'/g)].map((m) => [
    m[1],
    m[2]
  ])
)

// The characters kerning is read between: letters, digits, and the full stop and comma after them.
const KERNED = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,']

const ctx = createCanvas(64, 64).getContext('2d')
const out = []
const kerns = []
for (const { family, advance } of rows) {
  const file = files.get(family)
  if (!file) throw new Error(`no file for ${family} in fonts.ts`)
  GlobalFonts.registerFromPath(join(ROOT, 'resources/fonts', file), family)
  // The weight glyphs.ts measured it at: the one whose advances match.
  let best = { weight: 400, miss: Infinity }
  for (let weight = 100; weight <= 900; weight += 100) {
    ctx.font = `${weight} 100px "${family}"`
    const miss = GLYPHS.reduce((s, c, i) => s + Math.abs(ctx.measureText(c).width * 10 - advance[i]), 0)
    if (miss < best.miss) best = { weight, miss }
  }
  ctx.font = `${best.weight} 100px "${family}"`
  const left = []
  const right = []
  for (const c of GLYPHS) {
    const m = ctx.measureText(c)
    const inked = m.actualBoundingBoxRight + m.actualBoundingBoxLeft > 0.01
    left.push(inked ? Math.round(-m.actualBoundingBoxLeft * 10) : 0)
    right.push(inked ? Math.round((m.width - m.actualBoundingBoxRight) * 10) : 0)
  }
  out.push(`  '${family}': [\n    [${left.join(', ')}],\n    [${right.join(', ')}]\n  ]`)
  // Pairs the face draws closer or further apart than their advances by four hundredths of the size or more, the ones
  // that move a line enough to see.
  const widths = new Map(KERNED.map((c) => [c, ctx.measureText(c).width]))
  const pairs = []
  for (const a of KERNED) {
    for (const b of KERNED) {
      const k = Math.round((ctx.measureText(a + b).width - widths.get(a) - widths.get(b)) * 10)
      if (Math.abs(k) >= 40) pairs.push(`${a}${b}${k}`)
    }
  }
  kerns.push(`  '${family}': ${JSON.stringify(pairs.join(' '))}`)
  console.log(`${family}: weight ${best.weight}, advances off by ${(best.miss / GLYPHS.length).toFixed(1)} on average`)
}

const ts = `/**
 * Where each character's ink starts and stops inside its advance, in thousandths of the size, for every face in
 * glyphs.ts and in the order of GLYPHS: the space before the ink, then the space after it (less than nothing where
 * the ink reaches past the advance). Written by scripts/make-glyph-ink.mjs from the font files: never by hand.
 */

export const INK: Record<string, readonly [readonly number[], readonly number[]]> = {
${out.join(',\n')}
}

/**
 * Each face's kerning, in thousandths of the size: two characters and how much closer (less than nothing) or further
 * apart the face sets them than their advances (four hundredths of the size or more), space between pairs.
 */
export const KERN: Record<string, string> = {
${kerns.join(',\n')}
}
`
writeFileSync(join(ROOT, 'src/shared/motion/templates/glyph-ink.ts'), ts)
console.log(`wrote ink for ${out.length} faces, ${GLYPHS.length} characters each`)
