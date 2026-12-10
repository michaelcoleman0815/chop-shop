import { describe, expect, it } from 'vitest'
import { frameFor } from '..'
import type { Layer } from '../types'
import { heldRows, rowsOf } from './layers'

const frame = frameFor({ width: 1080, height: 1920 })
const key = (from: number, to: number) => ({ keys: [{ t: 0, v: from }, { t: 0.6, v: to }] })

describe('a hand-built graphic’s band', () => {
  it('is the rows its layers come to rest on, through their groups, leaving out the wash under them', () => {
    // The planner's secure-screen panel on the Netflix Short (2 December 2026): a wash up the lower half, a panel
    // in a group anchored a little above where it sits, and a phone screen rising in under it with its label.
    const layers: Layer[] = [
      { kind: 'shape', start: 0, end: 5, shape: { type: 'rect', w: 1080, h: 1056 }, fill: 'rgba(8,8,10,0.8)', transform: { x: 540, y: 1392 } },
      {
        kind: 'group',
        start: 0,
        end: 5,
        transform: { x: 540, y: 1490, anchorX: 540, anchorY: 1520 },
        children: [
          {
            kind: 'group',
            start: 0,
            end: 5,
            transform: { x: 540, y: key(1310, 1235) },
            children: [{ kind: 'shape', start: 0, end: 5, shape: { type: 'rect', w: 900, h: 136, radius: 30 }, fill: '#202024' }]
          },
          {
            kind: 'group',
            start: 0,
            end: 5,
            transform: { x: 400, y: key(1680, 1600), opacity: { keys: [{ t: 2.84, v: 0 }, { t: 3.24, v: 1 }] } },
            children: [
              { kind: 'shape', start: 0, end: 5, shape: { type: 'rect', w: 200, h: 404, radius: 30 }, fill: '#111' },
              { kind: 'text', start: 0, end: 5, text: 'Live', font: { family: 'Inter SemiBold', size: 40 }, fill: '#fff', valign: 'middle', transform: { y: 250 } }
            ]
          }
        ]
      }
    ]
    const rows = rowsOf(layers, frame)!
    // The panel's top, 1235 - 68 lifted 30 by its group; the label's foot, 1600 + 250 + 24, lifted 30 too.
    expect(rows.top).toBeCloseTo(1235 - 68 - 30, 0)
    expect(rows.bottom).toBeCloseTo(1600 + 250 + 24 - 30, 0)
    // The wash alone holds nothing: the captions go over it.
    expect(rowsOf(layers.slice(0, 1), frame)).toBeNull()
    // Part by part: the panel from the start, the phone only once it fades in, 2.84 s on, so the captions keep
    // their place under the panel until then.
    const held = heldRows(layers, frame)
    expect(held).toHaveLength(2)
    expect(held[0]).toMatchObject({ start: 0, end: 5 })
    expect(held[0].bottom).toBeCloseTo(1235 + 68 - 30, 0)
    expect(held[1].start).toBeCloseTo(2.84)
    expect(held[1].top).toBeCloseTo(1600 - 202 - 30, 0)
  })
})
