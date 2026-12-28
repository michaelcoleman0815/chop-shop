import { promises as fs } from 'fs'
import { join } from 'path'
import { MadeClipSchema, WHOLE, type Answer, type MadeClip } from '../shared/clipping/answers'

/**
 * Clips made for somebody and what they said about them (shared/clipping/answers), one small file each in the
 * learning folder in userData. Written beside and renamed over, as the learned videos are (main/learn-store); a file
 * that does not read is skipped and left.
 */

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/
/** Old ones say less about now, and a folder of thousands would be slow to read before every pick. */
const MOST_KEPT = 600

export async function readMadeClips(dir: string): Promise<MadeClip[]> {
  const names = await fs.readdir(dir).catch(() => [] as string[])
  const clips = await Promise.all(
    names
      .filter((n) => n.endsWith('.json'))
      .map(async (n) => {
        try {
          return MadeClipSchema.parse(JSON.parse(await fs.readFile(join(dir, n), 'utf8')))
        } catch {
          return null
        }
      })
  )
  return clips.filter((c): c is MadeClip => c !== null).sort((a, b) => b.madeAt.localeCompare(a.madeAt))
}

export async function saveMadeClip(dir: string, clip: MadeClip): Promise<void> {
  if (!SAFE_ID.test(clip.item)) return
  await fs.mkdir(dir, { recursive: true })
  const file = join(dir, `${clip.item}.json`)
  await fs.writeFile(`${file}.tmp`, JSON.stringify(MadeClipSchema.parse(clip)))
  await fs.rename(`${file}.tmp`, file)
}

/** What somebody wanted different about a clip, kept with it. */
export async function saveAsked(dir: string, item: string, asked: string): Promise<void> {
  const clip = (await readMadeClips(dir)).find((c) => c.item === item)
  if (clip) await saveMadeClip(dir, { ...clip, asked: [...(clip.asked ?? []), asked].slice(-12) })
}

/** What came back about a clip, as the page it was looked over on tells it. */
export interface Heard extends Answer {
  item: string
  /** The whole sermon rather than a clip from it. */
  full?: boolean
  sermon: string
  name: string
  duration: number | null
}

/** Puts each answer with its clip; one made on another computer is kept too, without why it was picked. */
export async function saveAnswers(dir: string, heard: Heard[], profile: string): Promise<number> {
  const had = new Map((await readMadeClips(dir)).map((c) => [c.item, c]))
  let changed = 0
  for (const { item, sermon, name, duration, full, ...answer } of heard) {
    const clip = had.get(item)
    if (clip?.answer && JSON.stringify(clip.answer) === JSON.stringify(answer)) continue
    await saveMadeClip(dir, {
      ...(clip ?? { v: 1, item, profile: full ? `${profile}${WHOLE}` : profile, recording: sermon, title: name.replace(/\.[^.]+$/, ''), durationSec: duration ?? 0, pick: null, madeAt: answer.at }),
      answer
    })
    changed++
  }
  const old = (await readMadeClips(dir)).slice(MOST_KEPT)
  for (const c of old) await fs.rm(join(dir, `${c.item}.json`), { force: true })
  return changed
}
