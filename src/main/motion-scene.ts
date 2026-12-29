import type { Asset, Cut, Resolved, Source, Word } from '../shared/edit'
import {
  buildScene,
  drawsCaptions,
  themeFrom,
  type BrandLook,
  type FaceSample,
  type IconNode,
  type LogoMark,
  type MotionScene
} from '../shared/motion'
import { captionSits, subtitleWords } from '../shared/subtitles'
import { frameRate, frameSize } from './cut-render'
import type { StagePlate } from './stage'
import { plainCut } from '../shared/stage/plain'

/**
 * The scene a cut's graphics make, and what the subtitle pass leaves to them:
 * pure, so every host renders the same cut the same way. Drawing the
 * graphics (motion-render.ts) needs a canvas the Mac has; these do not.
 */

export interface CutMotionInput {
  cut: Cut
  resolved: Resolved
  words: Word[]
  sources: Source[]
  assets: Asset[]
  brand: BrandLook | null
  quality: 'preview' | 'final'
  ffmpeg: string
  workDir: string
  fontsDir: string | null
  /** Loads icon shapes, only when a graphic draws one. */
  icons?: () => Promise<(name: string) => IconNode[] | undefined>
  /** Loads brand marks, only when a graphic draws one. */
  logos?: () => Promise<(slug: string) => LogoMark | undefined>
  /** Faces through the cut, from face tracking, for drawn captions to keep off. */
  faces?: FaceSample[]
  /** The page the speaker stands on (main/stage), for the words that go behind them. */
  stage?: StagePlate | null
  /** How strongly each word is stressed, 0 to 1, by word id. */
  emphasis?: Record<string, number>
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

/** The scene a cut's graphics make, laid out in the full-size frame. */
export function sceneForCut(
  input: Pick<CutMotionInput, 'cut' | 'resolved' | 'words' | 'sources' | 'brand' | 'faces' | 'emphasis' | 'stage'> & {
    assets?: CutMotionInput['assets']
  }
): MotionScene {
  const first = input.sources.find((s) => s.id === input.resolved.pieces[0]?.source) ?? input.sources[0]
  return buildScene({
    // A page's words are for the page: without it, over the recording, the plain ones.
    cut: input.stage ? input.cut : plainCut(input.cut),
    resolved: input.resolved,
    words: input.words,
    size: frameSize(input.cut.aspect, first),
    theme: themeFrom(input.brand),
    faces: input.faces,
    emphasis: input.emphasis,
    assets: input.assets,
    pictures: input.sources,
    fps: frameRate(first.fps)
  })
}

/**
 * The cut the picture and subtitle pass renders: when the graphics draw the
 * captions, the subtitle pass leaves them out, so they are not drawn twice.
 */
export function subtitleCut(cut: Cut): Cut {
  return drawsCaptions(cut.captions) ? { ...cut, captions: { ...cut.captions, on: false } } : cut
}

/**
 * What the picture and subtitle pass renders: subtitleCut's cut, and the
 * words said while a card holds the screen (an end card, a title quoting the
 * speech) left out of the subtitles, as drawn captions wait for them too.
 * Only the subtitles read the words, so the picture is unchanged.
 */
export function subtitlePass(
  cut: Cut,
  resolved: Resolved,
  scene: MotionScene
): { cut: Cut; resolved: Resolved; sits: Record<string, number> } {
  // Which words those are, and where their captions sit, is shared with the editor's preview (shared/subtitles).
  return {
    cut: subtitleCut(cut),
    resolved: subtitleWords(cut, resolved, scene),
    sits: Object.fromEntries(captionSits(cut, resolved.words, scene))
  }
}
