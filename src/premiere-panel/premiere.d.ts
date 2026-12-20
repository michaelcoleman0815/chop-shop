/** What the panel uses of Premiere Pro's own API and UXP's, as Adobe documents them (@adobe/premierepro, @adobe/cc-ext-uxp-types). */
interface PremiereTime {
  seconds: number
}
interface PremiereClip {
  getStartTime(): Promise<PremiereTime>
  getEndTime(): Promise<PremiereTime>
}
interface PremiereSequence {
  guid: { toString(): string }
  name: string
  getEndTime(): Promise<PremiereTime>
  getSelection(): Promise<{ getTrackItems(): Promise<PremiereClip[]> } | null>
  setPlayerPosition(at: PremiereTime): Promise<boolean>
}
interface PremiereProject {
  getActiveSequence(): Promise<PremiereSequence | null>
  getSequences(): Promise<PremiereSequence[]>
  getRootItem(): Promise<unknown>
  importFiles(paths: string[], suppressUI: boolean, bin: unknown, asStills: boolean): Promise<boolean>
  openSequence(s: PremiereSequence): Promise<boolean>
  setActiveSequence(s: PremiereSequence): Promise<boolean>
}
interface PremiereApi {
  Project: { getActiveProject(): Promise<PremiereProject | null> }
  ProjectConverter: { exportAsFinalCutProXML(s: PremiereSequence, path: string, suppressUI: boolean): Promise<boolean> }
  TickTime: { createWithSeconds(s: number): PremiereTime }
}
interface UxpApi {
  shell: { openExternal(url: string, why?: string): Promise<string> }
}
/** A web page inside the panel. */
interface WebviewElement extends HTMLElement {
  postMessage(m: unknown, origin?: string): void
}

declare function require(name: 'premierepro'): PremiereApi
declare function require(name: 'uxp'): UxpApi

interface Window {
  /** Written into the panel as it is installed (main/panel-install). */
  CUTALONG?: { token: string; ports: number[]; version: string }
}
