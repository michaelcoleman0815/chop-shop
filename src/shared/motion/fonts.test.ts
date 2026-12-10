import { existsSync } from 'fs'
import { fileURLToPath } from 'url'
import { describe, expect, it } from 'vitest'
import { FONT_FAMILIES, fontInfo, fontString, MOTION_FONTS } from './fonts'

const FONTS = fileURLToPath(new URL('../../../resources/fonts/', import.meta.url))

describe('the bundled faces', () => {
  it('has the file of every one', () => {
    for (const f of MOTION_FONTS) expect(existsSync(FONTS + f.file), f.file).toBe(true)
  })

  it('draws a family it does not have in Sora, wherever Sora is in the list', () => {
    expect(fontInfo('Comic Sans MS').family).toBe('Sora')
    expect(fontString({ family: 'Comic Sans MS' }, 20)).toContain('"Sora"')
  })

  it('keeps a captions-only face out of what graphics choose from', () => {
    expect(fontInfo('TeXGyreHeros-Bold').family).toBe('TeXGyreHeros-Bold')
    expect(FONT_FAMILIES).not.toContain('TeXGyreHeros-Bold')
    expect(FONT_FAMILIES).toContain('Montserrat Bold')
  })
})
