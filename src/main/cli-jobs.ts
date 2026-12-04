import { randomBytes } from 'crypto'
import type { CliAnswer } from '../shared/cli/protocol'

/**
 * Work Claude Code starts that outlasts one command (main/cli-verbs): an
 * export runs on in the app while the command that started it waits a while,
 * goes, and a later `cutalong wait` picks up where it is or what it came to.
 * Kept while the app runs; the last few finished ones stay to be asked about.
 */

export interface Job {
  id: string
  /** What it is ("export"), and the chat it is for. */
  what: string
  chat: string
  startedAt: number
  stage: string
  percent: number | null
  /** What it came to, once it has. */
  answer: CliAnswer | null
}

type Report = (stage: string, percent: number | null) => void

const KEEP_FINISHED = 20

export interface Jobs {
  start(what: string, chat: string, work: (report: Report) => Promise<CliAnswer>): Job
  get(id: string): Job | undefined
  /** Newest first. */
  list(): Job[]
  /** One of this kind still running. */
  running(what: string): Job | undefined
  /** What the job came to, if it comes to it within `ms`; null while it is still going. Progress meanwhile goes to `progress`. */
  wait(id: string, ms: number, progress: Report): Promise<CliAnswer | null>
}

export function cliJobs(now: () => number = Date.now): Jobs {
  const jobs = new Map<string, { job: Job; done: Promise<CliAnswer>; listeners: Set<Report> }>()

  const prune = (): void => {
    const finished = [...jobs.values()].filter((j) => j.job.answer).sort((a, b) => a.job.startedAt - b.job.startedAt)
    for (const j of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) jobs.delete(j.job.id)
  }

  return {
    start(what, chat, work) {
      const job: Job = { id: `${what}-${randomBytes(3).toString('hex')}`, what, chat, startedAt: now(), stage: 'Starting', percent: null, answer: null }
      const listeners = new Set<Report>()
      const report: Report = (stage, percent) => {
        job.stage = stage
        job.percent = percent
        for (const l of listeners) l(stage, percent)
      }
      const done = work(report)
        .catch((err: unknown): CliAnswer => ({ ok: false, message: err instanceof Error ? err.message : String(err) }))
        .then((answer) => {
          job.answer = answer
          prune()
          return answer
        })
      jobs.set(job.id, { job, done, listeners })
      return job
    },
    get: (id) => jobs.get(id)?.job,
    list: () => [...jobs.values()].map((j) => j.job).sort((a, b) => b.startedAt - a.startedAt),
    running: (what) => [...jobs.values()].find((j) => j.job.what === what && !j.job.answer)?.job,
    async wait(id, ms, progress) {
      const j = jobs.get(id)
      if (!j) return null
      if (j.job.answer) return j.job.answer
      // Progress as it moves: each new stage, and every few percent, not every frame.
      let said = { stage: '', percent: -10 }
      const listen: Report = (stage, percent) => {
        if (stage === said.stage && (percent === null || percent - said.percent < 5)) return
        said = { stage, percent: percent ?? said.percent }
        progress(stage, percent)
      }
      listen(j.job.stage, j.job.percent)
      j.listeners.add(listen)
      let timer: NodeJS.Timeout | undefined
      try {
        return await Promise.race([j.done, new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)))])
      } finally {
        clearTimeout(timer)
        j.listeners.delete(listen)
      }
    }
  }
}
