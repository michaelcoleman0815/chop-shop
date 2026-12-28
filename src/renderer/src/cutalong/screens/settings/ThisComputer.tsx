import { useEffect, useState } from 'react'
import type { MapStatus } from '../../../../../shared/maps'
import { SIGN_IN_LOCKED, signInBrowsers } from '../../../../../shared/platform'
import type { Settings, UpdateState } from '../../../../../shared/types'
import type { AgentToolsStatus } from '../../../../../shared/cli/skill'
import type { PremierePanelStatus } from '../../../../../shared/premiere/panel'
import type { SermonsStatus } from '../../../../../shared/sermons'
import { api, device } from '../../api'
import { Button } from '../../components/ui'
import { grow } from '../../motion'
import { SetGroup, SetRow, SetSelect, SetSwitch } from './rows'

/**
 * What belongs to this computer itself: where exports go, whose sign-in
 * video links may borrow, the sharper map pictures, and updates.
 */

const phone = device.kind === 'phone'

/** The browsers offered, of those this computer can borrow a sign-in from (shared/platform). */
const BROWSERS: { id: string; label: string }[] = [
  { id: '', label: 'Off' },
  ...[
    { id: 'chrome', label: 'Chrome' },
    { id: 'safari', label: 'Safari' },
    { id: 'firefox', label: 'Firefox' },
    { id: 'edge', label: 'Edge' },
    { id: 'brave', label: 'Brave' }
  ].filter((b) => signInBrowsers().includes(b.id))
]

/** What the sign-in row says, with why on Windows it offers Firefox alone. */
const SIGN_IN_DESC = [
  'Some sites only hand a video to someone signed in. I can borrow the sign-in from a browser here.',
  SIGN_IN_LOCKED
]
  .filter(Boolean)
  .join(' ')

function updateLine(s: UpdateState, version: string): string {
  switch (s.status) {
    case 'checking':
      return 'Checking for an update…'
    case 'available':
      return `Version ${s.version} is out. You have ${version}.`
    case 'downloading':
      return `Downloading ${s.version}: ${Math.round(s.percent)}%.`
    case 'ready':
      return `${s.version} is downloaded. Restart Cutalong to finish.`
    case 'none':
      return `You have the latest version, ${s.version}.`
    case 'error':
      return s.message
    default:
      return `Version ${version}.`
  }
}

/** The sharper satellite pictures and plate boundaries, and a download for them with its progress. */
function MapsRow(): JSX.Element {
  const [status, setStatus] = useState<MapStatus | null>(null)
  const [percent, setPercent] = useState<number | null>(null)
  const [problem, setProblem] = useState<{ message: string; detail?: string } | null>(null)

  useEffect(() => {
    void api.mapStatus().then((s) => {
      setStatus(s)
      if (s.downloading) setPercent(0)
    })
    return api.onMapProgress((p) => {
      setPercent(p.percent >= 100 ? null : p.percent)
      if (p.percent >= 100) void api.mapStatus().then(setStatus)
    })
  }, [])

  const download = async (): Promise<void> => {
    setProblem(null)
    setPercent(0)
    try {
      const r = await api.downloadMaps()
      setStatus(r.status)
      if (!r.ok) setProblem({ message: r.message, detail: r.detail })
    } finally {
      setPercent(null)
    }
  }

  const size = status ? `${status.downloadMb} MB` : 'about 120 MB'
  const stopped = problem ?? status?.problem ?? null
  const done = status?.complete && percent === null
  return (
    <SetRow
      title="Map pictures"
      tag={done ? 'Downloaded' : undefined}
      desc={
        done
          ? `Sharp satellite pictures and the plate boundaries are on ${device.here}.`
          : (stopped?.message ??
            `Sharper pictures from NASA, with the plate boundaries: a ${size} download, fetched the first time a map needs them. The same files for everyone, so it says nothing about the places you map.`)
      }
      find="maps nasa satellite download"
      control={
        done || percent !== null ? undefined : (
          <Button small disabled={!status} onClick={() => void download()}>
            {stopped ? 'Try again' : 'Download'}
          </Button>
        )
      }
    >
      {percent !== null && (
        <div className="cl-progress">
          <span>Downloading map pictures</span>
          <span className="cl-progress-bar" aria-hidden="true">
            <span style={grow(Math.max(4, Math.min(100, percent)))} />
          </span>
        </div>
      )}
      {stopped?.detail && percent === null && (
        <dl className="cl-details">
          <dt>What the servers said</dt>
          <dd>{stopped.detail}</dd>
        </dl>
      )}
    </SetRow>
  )
}

/**
 * Claude Code's skill and the `cutalong` command it runs (main/agent-skill): put in from here, written again by
 * every update, so Claude Code can edit the chats on this computer.
 */
function ClaudeCodeRow(): JSX.Element {
  const [status, setStatus] = useState<AgentToolsStatus | null>(null)
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    void api.agentStatus().then(setStatus, () => undefined)
  }, [])

  const change = async (to: 'install' | 'remove'): Promise<void> => {
    setProblem(null)
    setWorking(true)
    try {
      setStatus(await (to === 'install' ? api.agentInstall() : api.agentRemove()))
    } catch (err) {
      setProblem(`That didn’t work: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setWorking(false)
    }
  }

  const installed = !!status?.installed
  const desc = problem ?? status?.blocked ?? (installed ? (
    <>
      Claude Code edits your chats here with this command, and it updates with Cutalong:{' '}
      <span className="cl-path mono" title={status?.command ?? ''}>
        {status?.command}
      </span>
    </>
  ) : (
    `Lets Claude Code edit your chats here: a skill, and a command it runs, kept up to date with Cutalong.${
      status && !status.claudeCode ? ` Claude Code isn’t on ${device.here} yet.` : ''
    }`
  ))
  return (
    <SetRow
      title="Claude Code"
      tag={installed ? 'Installed' : undefined}
      desc={desc}
      find="claude code skill command terminal agent cutalong"
      control={
        <Button small disabled={!status || working || (!installed && !!status.blocked)} onClick={() => void change(installed ? 'remove' : 'install')}>
          {installed ? 'Remove' : 'Install'}
        </Button>
      }
    />
  )
}

/** Sermons from a church's page (main/background), once one has connected: whether they're made with Cutalong closed. */
function SermonsRow(): JSX.Element | null {
  const [status, setStatus] = useState<SermonsStatus | null>(null)

  useEffect(() => {
    void api.sermonsStatus().then(setStatus, () => undefined)
  }, [])

  if (!status?.page) return null
  return (
    <SetRow
      title="Sermons"
      tag="Connected"
      desc={`Sermons added on ${status.page} are made on ${device.here}, ${status.background ? 'with Cutalong closed too' : 'while Cutalong is open'}.`}
      find="sermon clips church page background closed start login menu bar"
      control={<SetSwitch checked={status.background} onChange={(on) => void api.sermonsInBackground(on).then(setStatus, () => undefined)} />}
    />
  )
}

/** Cutalong's panel inside Premiere Pro (main/panel-install): put in and taken out here, and put in again by an update. */
function PremiereRow(): JSX.Element {
  const [status, setStatus] = useState<PremierePanelStatus | null>(null)
  const [working, setWorking] = useState<'install' | 'remove' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  // Just put in while Premiere was open: it shows at once, unless one was taken out since Premiere opened.
  const [wasOpen, setWasOpen] = useState(false)

  useEffect(() => {
    void api.panelStatus().then(setStatus, () => undefined)
  }, [])

  const change = async (to: 'install' | 'remove'): Promise<void> => {
    setProblem(null)
    setWorking(to)
    try {
      const next = await (to === 'install' ? api.panelInstall() : api.panelRemove())
      setStatus(next)
      setProblem(next.failed ?? null)
      setWasOpen(to === 'install' && next.installed && next.open)
    } catch (err) {
      setProblem(`That didn’t work: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setWorking(null)
    }
  }

  const installed = !!status?.installed
  return (
    <SetRow
      title="Premiere Pro"
      tag={installed ? 'Installed' : undefined}
      desc={
        problem ??
        (installed
          ? `In Premiere, open Window, then UXP Plugins, then Cutalong. ${wasOpen ? 'If it isn’t there, close Premiere and open it again.' : 'The panel updates with Cutalong.'}`
          : (status?.blocked ?? 'Adds a Cutalong panel to Premiere, kept up to date with Cutalong.'))
      }
      find="adobe premiere pro panel plugin extension uxp"
      control={
        <Button small disabled={!status || !!working || (!installed && !!status.blocked)} onClick={() => void change(installed ? 'remove' : 'install')}>
          {working === 'install' ? 'Installing…' : working === 'remove' ? 'Removing…' : installed ? 'Remove' : 'Install'}
        </Button>
      }
    />
  )
}

export function ThisComputerSection({
  settings,
  onSettings
}: {
  settings: Settings | null
  onSettings: (next: Settings) => void
}): JSX.Element {
  const [version, setVersion] = useState('')
  const [update, setUpdate] = useState<UpdateState>({ status: 'idle' })

  useEffect(() => {
    void api.getVersion().then(setVersion)
    void api.updateState().then(setUpdate)
    return api.onUpdateState(setUpdate)
  }, [])

  return (
    <SetGroup>
      <SetRow
        title="Exports"
        desc={
          device.savesTo ? (
            `Each export goes to ${device.savesTo}, and stays in Cutalong too.`
          ) : (
            <span className="cl-path mono" title={settings?.outputDir}>
              {settings?.outputDir ?? ''}
            </span>
          )
        }
        find="export folder output save where"
        control={
          device.savesTo ? undefined : (
            <Button
              small
              onClick={() =>
                void api.chooseOutputDir().then((dir) => dir && settings && onSettings({ ...settings, outputDir: dir }))
              }
            >
              Change…
            </Button>
          )
        }
      />
      {!device.away['feature:link'] && (
        <SetRow
          title="Sign-in for videos from links"
          desc={SIGN_IN_DESC}
          find="browser cookies chrome safari firefox link youtube"
          control={
            <SetSelect
              value={settings?.videoSignIn ?? ''}
              options={BROWSERS}
              disabled={!settings}
              onChange={(id) =>
                void api
                  .setVideoSignIn(id || null)
                  .then((videoSignIn) => settings && onSettings({ ...settings, videoSignIn }))
              }
            />
          }
        />
      )}
      {!device.away['feature:maps'] && <MapsRow />}
      {!phone && <ClaudeCodeRow />}
      {!phone && <PremiereRow />}
      {!phone && <SermonsRow />}
      {!phone && (
        <SetRow
          title="Updates"
          desc={updateLine(update, version)}
          find="version update download restart"
          control={
            update.status === 'available' ? (
              <Button small onClick={() => void api.downloadUpdate()}>
                Download {update.version}
              </Button>
            ) : update.status === 'ready' ? (
              <Button small onClick={() => void api.installUpdate()}>
                Restart to update
              </Button>
            ) : update.status === 'idle' || update.status === 'none' || update.status === 'error' ? (
              <Button small onClick={() => void api.checkForUpdates().then(setUpdate)}>
                Check
              </Button>
            ) : undefined
          }
        />
      )}
    </SetGroup>
  )
}
