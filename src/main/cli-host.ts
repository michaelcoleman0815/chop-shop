import { app, ipcMain, type BrowserWindow } from 'electron'
import { homedir } from 'os'
import { basename } from 'path'
import { changeInFile, createProject, peekProject, recentProjects, saveProject } from './projects'
import { brandOfDoc, readBrands } from './brand-store'
import { savedPresets } from './preset-store'
import { neverForBrand, preferencesForPlanner } from './memory'
import { habitLines } from '../shared/channel-habits'
import { withHabits } from '../shared/learn/habits'
import { BUILT_IN_PRESETS, CAPTION_STYLE_PRESETS, SKILL_PRESETS } from '../shared/presets'
import { getSettings } from './store'
import { canCutOut } from './fx-ipc'
import { withRealIcons } from './planner-prompt'
import { dryRun } from './planner'
import { editStills } from './plan-look'
import { getUpdateState } from './updater'
import { bringIn, findSubjects, lineUpCamera, listenToViews, macWork, soundsInTime } from './cutalong'
import { extendCut, prepareCut, renderEdit, sortFootage } from './cut-work'
import { analyzeTrack, findTracks } from './music'
import { FFMPEG_PATH } from './ffmpeg'
import { cliBridge } from './cli-bridge'
import { cliVerbs, type VerbDeps } from './cli-verbs'
import { cliJobs } from './cli-jobs'
import { startPremierePanel } from './panel-host'
import { startControl } from './control'
import { installSkill, refreshSkillOnLaunch, removeSkill, skillStatus, type SkillPlace } from './agent-skill'
import type { WindowReply } from '../shared/cli/window'

/**
 * Claude Code in Cutalong: the `cutalong` command's way in (main/control),
 * its verbs (main/cli-verbs) with the window's side (main/cli-bridge), and
 * the skill that tells Claude Code about it (main/agent-skill), kept up to
 * date at every launch.
 */

/** This copy of Cutalong, as the skill is written for it. */
export function skillPlace(): SkillPlace {
  return {
    home: homedir(),
    userData: app.getPath('userData'),
    exe: app.getPath('exe'),
    resources: process.resourcesPath,
    version: app.getVersion(),
    packaged: app.isPackaged,
    platform: process.platform
  }
}

/** The skill's switch in Settings: whether it is in, and putting it in or taking it away. */
export function registerAgentSkillIpc(): void {
  ipcMain.handle('agent:status', () => skillStatus(skillPlace()))
  ipcMain.handle('agent:install', () => installSkill(skillPlace()))
  ipcMain.handle('agent:remove', () => removeSkill(skillPlace()))
}

export interface Cli {
  /** A window to ask, each time one is made. */
  watch: (window: BrowserWindow) => void
  /** Whether something the command started is still being made. */
  busy: () => boolean
}

/**
 * Starts listening for the command once the window is made, and writes the skill again if this launch follows an
 * update. Neither keeps the app from opening: each failing only says so in the log.
 */
export function startCli(window: () => BrowserWindow | null, openWindow: () => void): Cli {
  const bridge = cliBridge(() => window()?.webContents ?? null, openWindow)
  ipcMain.handle('cli:answer', (_e, reply: WindowReply) => bridge.answered(reply))
  ipcMain.handle('cli:ready', () => bridge.ready())
  const watch = (made: BrowserWindow): void => {
    made.webContents.on('render-process-gone', () => bridge.gone())
    // The page itself loaded again (a reload): it says it is ready once more when its chat is in.
    made.webContents.on('did-navigate', () => bridge.gone())
    made.on('closed', () => bridge.gone())
  }

  const jobs = cliJobs()
  const deps: VerbDeps = {
    version: app.getVersion(),
    updateWaiting: () => getUpdateState().status === 'ready',
    recent: recentProjects,
    peek: peekProject,
    change: changeInFile,
    window: bridge,
    brandOf: (doc) => brandOfDoc(doc),
    learned: async (brand) => ({
      preferences: await preferencesForPlanner(brand.id).catch(() => []),
      never: await neverForBrand(brand.id).catch(() => []),
      habits: habitLines(brand.videos)
    }),
    sounds: soundsInTime,
    hideJumps: () => getSettings().hideJumpCuts !== false,
    cutouts: () => canCutOut().catch(() => ({ person: false, objects: false })),
    realIcons: withRealIcons,
    dryRun,
    stills: (doc, looks, brand) => editStills(doc, looks, undefined, undefined, brand),
    // Export as the window's Export does, on the same host; Claude writes the upload kit only when asked to here.
    exportEdit: async (doc, opts, report) => {
      const host = { ...macWork, claudeWritesUpload: () => opts.uploadKit && macWork.claudeWritesUpload() }
      const r = await renderEdit(host, { doc, quality: opts.quality }, report, (path) => path)
      return r.ok
        ? {
            ok: true,
            outputPath: r.outputPath,
            width: r.width,
            height: r.height,
            durationSec: r.durationSec,
            creditsPath: r.creditsPath,
            chaptersPath: r.chaptersPath,
            upload: !!r.upload
          }
        : { ok: false, message: r.message }
    },
    // Footage as the window takes it in, sorted by measuring alone: Claude Code is the one reading, so no key is used.
    footage: {
      brands: () => readBrands(),
      sort: ({ session, ...req }, progress) => sortFootage(req, null, progress, session ? macWork : undefined),
      prepare: ({ paths, soundPaths, brand }, progress) => prepareCut(macWork, { paths, soundPaths, brand }, progress, (path) => path),
      extend: (req, progress) => extendCut(macWork, req, progress),
      bringIn,
      listen: listenToViews,
      lineUp: lineUpCamera,
      create: (name) => createProject(name, 'cut'),
      save: saveProject
    },
    commands: {
      brands: () => readBrands(),
      presets: async (brand) => [
        ...withHabits(BUILT_IN_PRESETS, brand.habits),
        ...CAPTION_STYLE_PRESETS,
        ...SKILL_PRESETS,
        ...(await savedPresets())
      ],
      readTrack: async (path) => {
        try {
          return { ok: true, facts: await analyzeTrack(FFMPEG_PATH, path) }
        } catch (err) {
          console.error('[cli] reading a track failed:', err)
          return { ok: false, message: `${basename(path)} could not be read as music.` }
        }
      },
      findTracks: (query) => findTracks(query, [app.getPath('music')]),
      findSubjects
    },
    jobs
  }
  // The panel in Premiere edits the same chats, by the same commands (main/panel-host).
  startPremierePanel(deps, jobs)

  void startControl({ dir: app.getPath('userData'), version: app.getVersion(), answer: cliVerbs(deps) })
    .then((control) => app.on('will-quit', () => void control.close()))
    .catch((err) => console.error('[cli] the cutalong command cannot reach this app:', err))

  void refreshSkillOnLaunch(skillPlace())
    .then((done) => done === 'rewritten' && console.log('[cli] wrote the Claude Code skill again for', app.getVersion()))
    .catch((err) => console.error('[cli] could not write the Claude Code skill again:', err))
  return { watch, busy: jobs.busy }
}
