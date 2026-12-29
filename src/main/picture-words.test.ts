import { describe, expect, it } from 'vitest'
import { pageFrom, type PictureLine } from './picture-words'

const line = (text: string, x: number, y: number, w: number, h = 0.05): PictureLine => ({ text, x, y, w, h })
// As the helper read them off a service: the verse on the stage's screen, cut off by the speaker, and the bar of it below.
const wall = line('rd and to do what He had pro', 0.04, 0.01, 0.53, 0.083)
const bar = [line('‘And being fully persuaded that, what he', 0.05, 0.78, 0.65), line('Romans 4:21', 0.64, 0.88, 0.11, 0.035)]

describe('the words already on a clip’s picture', () => {
  it('finds a verse on the screen behind them, and the bar of it across the foot while it is up', () => {
    const page = pageFrom([
      { t: 100, lines: [wall, ...bar] },
      { t: 102, lines: [wall, ...bar] },
      { t: 104, lines: [wall] },
      { t: 106, lines: [] },
      { t: 110, lines: bar }
    ])
    expect(page).toMatchObject({ busy: true, under: 0.6 })
    expect(page.bars.map((b) => [b.from, b.to])).toEqual([[98, 104], [108, 112]])
    expect(page.bars[0].top).toBeCloseTo(0.73)
  })

  it('finds one whose words run off the top of the picture, from the wall alone', () => {
    const half = [line('dU UlfU UUfldUyg UVUAAllUFPAA UVV•g', 0.03, 0.2, 0.91, 0.2)]
    expect(pageFrom([{ t: 1, lines: [], wall: half }, { t: 3, lines: [], wall: half }, { t: 5, lines: [], wall: [] }])).toEqual({ busy: true, under: 0.67, bars: [] })
    const nothing = [line('k', 0.4, 0.5, 0.19), line('vvi', 0.1, 0.3, 0.15)]
    expect(pageFrom([{ t: 1, lines: [], wall: nothing }, { t: 3, lines: [], wall: nothing }]).busy).toBe(false)
  })

  it('takes no notice of what the reader makes of cables, a shirt or a face', () => {
    const noise = [line('.tii.', 0.51, 0.37, 0.03), line('J/c. I', 0.7, 0.2, 0.2), line('I', 0.4, 0.28, 0.08, 0.444), line('TNIILI', 0.1, 0.7, 0.1)]
    expect(pageFrom([{ t: 1, lines: noise }, { t: 3, lines: noise }])).toEqual({ busy: false, bars: [] })
    // A line seen once is a misreading, not a verse.
    expect(pageFrom([{ t: 1, lines: [wall] }, { t: 3, lines: [] }]).busy).toBe(false)
    expect(pageFrom([])).toEqual({ busy: false, bars: [] })
  })
})
