import { AsyncLocalStorage } from 'async_hooks'

/**
 * Claude asked through somewhere else, for a stretch of work: a church's own page passes Cutalong's questions on
 * with the key saved in its Settings (main/sermons), so that key never reaches this computer and the one saved
 * here is not used. It holds for everything started inside `withClaudeVia`, and nothing else running meanwhile.
 */
export interface ClaudeVia {
  /** What this computer is known by there, sent where a key would be. */
  apiKey: string
  baseURL: string
}

const via = new AsyncLocalStorage<ClaudeVia>()

export const claudeVia = (): ClaudeVia | null => via.getStore() ?? null

export const withClaudeVia = <T>(through: ClaudeVia, work: () => Promise<T>): Promise<T> => via.run(through, work)

/** Where a client for Claude is pointed: nowhere special unless this work goes through somewhere. */
export const claudeAt = (): { baseURL?: string; authToken?: null } => {
  const through = claudeVia()
  return through ? { baseURL: through.baseURL, authToken: null } : {}
}
