/** Sermons from a church's page (main/sermons), as Settings shows them. */
export interface SermonsStatus {
  /** The page this computer makes clips for, as its address reads; null until one connects. */
  page: string | null
  /** Whether it goes on with Cutalong closed, and starts with the computer (main/background). */
  background: boolean
}
