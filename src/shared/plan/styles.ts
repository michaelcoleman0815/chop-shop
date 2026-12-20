import { applyOps, currentCut, type EditDoc, type Op } from '../edit'
import { brandPreset, type Brand } from '../brand'
import { neverStrip, type NeverItem } from '../never'
import { planStyle, type Preset, type StylePlan } from '../presets'
import { styleForProfile } from '../raw'
import { profileFor } from './intake'

/**
 * The styles that go on an edit without any AI, as ops for one version: a
 * preset's (/takes, /tighten, /shorts, a saved one) and a brand's (/brand).
 * The window runs them from its slash menu and its buttons, and Claude Code
 * through `cutalong run` (main/cli-commands).
 */

/**
 * A preset's style on an edit, fitted to the kind of video it is: its own profile, then the brand's niche, then
 * what its words suggest. A /tighten made from the creator's habits keeps their pauses and room.
 */
export function planPreset(doc: EditDoc, preset: Preset, niche: string): StylePlan {
  const profile = profileFor(doc, niche)
  const style = styleForProfile(preset.command, preset.style, profile, preset.fromHabits === true)
  return planStyle(doc, style, currentCut(doc), {
    thresholds: profile.takes ?? undefined
  })
}

export interface BrandPlan {
  ops: Op[]
  open: string[]
  takes: StylePlan['takes']
  /** What the brand's never list took off. */
  stripped: NeverItem[]
  preset: Preset | null
}

/**
 * What putting a brand on the edit changes, as ops for one version: the
 * edit names the brand, gets its look (/brand) when `look` is set, and
 * loses whatever is on that brand's never list.
 */
export function planBrand(doc: EditDoc, target: Brand, never: NeverItem[], look: boolean): BrandPlan {
  const ops: Op[] = [{ op: 'brand', id: target.id }]
  const context = { words: doc.words, sources: doc.sources, assets: doc.assets }
  let cut = applyOps(currentCut(doc), ops, context).cut
  const preset = look ? brandPreset(target) : null
  let open: string[] = []
  let takes: StylePlan['takes'] = null
  if (preset) {
    const profile = profileFor(doc, target.niche)
    const plan = planStyle(doc, styleForProfile('brand', preset.style, profile), cut, {
      thresholds: profile.takes ?? undefined
    })
    ops.push(...plan.ops)
    cut = applyOps(cut, plan.ops, context).cut
    open = plan.open
    takes = plan.takes
  }
  const strip = neverStrip(cut, never, { assets: doc.assets, words: doc.words, sources: doc.sources })
  ops.push(...strip.ops)
  return { ops, open, takes, stripped: strip.items, preset }
}
