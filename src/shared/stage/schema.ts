import { z } from 'zod'
import { STAGE_IDS } from './styles'

export const StageSchema = z.object({
  style: z.enum(STAGE_IDS),
  floor: z.number().min(0.4).max(1).optional(),
  light: z.number().min(0).max(1).optional(),
  /** While a bar of words is on the recording itself, a verse across its foot: from and to in its seconds, and where it starts, as a share of its height. */
  bars: z.array(z.object({ from: z.number().min(0), to: z.number(), top: z.number().min(0.4).max(1) })).max(20).optional()
})
export type StageSpec = z.infer<typeof StageSchema>

/** The caption look a page's words go by: the graphics draw them (motion/captions), laid out for the page (stage/words). */
export const STAGE_CAPTIONS = 'stage'
