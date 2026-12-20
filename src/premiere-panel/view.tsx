import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import {
  clockOf,
  PANEL_COMMANDS,
  PANEL_ROWS,
  type PanelButton,
  type PanelEvent,
  type PanelItem,
  type PanelLine,
  type PanelPicked,
  type PanelSaid,
  type PanelState,
  type PanelView
} from '../shared/premiere/panel'

/**
 * What the Cutalong panel in Premiere shows. It draws the view Cutalong
 * sends (main/premiere-panel) and says what the person did; the panel's
 * script beside it (panel.ts) carries both and works Premiere.
 */

type Say = (m: PanelSaid) => void

const host = (window as { uxpHost?: { postMessage: (m: unknown) => void } }).uxpHost
const tell: Say = (m) => (host ? host.postMessage(m) : window.parent.postMessage(m, '*'))

const START: PanelState = { app: 'trying', view: null, picked: null, theme: 'dark', stuck: false }

function Panel(): ReactElement | null {
  const [state, setState] = useState(START)
  useEffect(() => {
    const hear = (e: MessageEvent): void => {
      let m: unknown = e.data
      if (typeof m === 'string') {
        try {
          m = JSON.parse(m)
        } catch {
          return
        }
      }
      if (m && typeof m === 'object' && 'app' in m) setState(m as PanelState)
    }
    window.addEventListener('message', hear)
    tell({ kind: 'ready' })
    return () => window.removeEventListener('message', hear)
  }, [])
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = state.theme
  }, [state.theme])

  if (state.app === 'trying') return null
  if (state.app === 'closed' || !state.view) return <Closed stuck={state.stuck} />
  return <Open view={state.view} picked={state.picked} />
}

function Closed({ stuck }: { stuck: boolean }): ReactElement {
  return (
    <main className="cp">
      <div className="cp-closed">
        <svg width="38" height="31" viewBox="0 0 64 52" aria-hidden="true">
          <rect x="2" y="4" width="44" height="18" rx="9" fill="var(--ink)" />
          <rect x="18" y="30" width="42" height="16" rx="8" fill="none" stroke="var(--coral)" strokeWidth="5" strokeDasharray="7 6" />
        </svg>
        <h1>Cutalong isn’t open</h1>
        <p>This panel works through the Cutalong app on this computer. Open it and leave it running; you can stay here in Premiere.</p>
        {stuck ? (
          <p role="status">Premiere couldn’t open it from here. Open Cutalong yourself, and this panel will notice.</p>
        ) : (
          <button className="cp-pri" onClick={() => tell({ kind: 'open' })}>
            Open Cutalong
          </button>
        )}
      </div>
    </main>
  )
}

const did = (event: PanelEvent): void => tell({ kind: 'event', event })
const pickKey = (p: PanelPicked | null): string => (p ? `${p.clips} ${p.from} ${p.to}` : '')

function Open({ view, picked }: { view: PanelView; picked: PanelPicked | null }): ReactElement {
  const field = useRef<HTMLInputElement>(null)
  const [typed, setTyped] = useState('')
  // A pick let go of here stays let go of until another is made on the timeline.
  const [letGo, setLetGo] = useState('')
  const pick = picked && pickKey(picked) !== letGo ? picked : null
  // A command is for the whole sequence, so what is picked stops being shown once one is typed.
  const whole = typed.trimStart().startsWith('/')
  const start = view.items.length === 0 && !view.work

  const ask = (text: string): void => {
    // A command that wants something said after it goes into the field to be finished.
    if (text.endsWith(' ')) {
      setTyped(text)
      field.current?.focus()
      return
    }
    if (!text.trim()) return
    did({ type: 'ask', text: text.trim(), picked: pick })
    setTyped('')
  }

  return (
    <main className="cp">
      <header className="cp-head">
        <span className="cp-name">{view.sequence?.name ?? 'No sequence open'}</span>
        <span className="cp-length mono">{view.sequence?.length ?? ''}</span>
        {!start && !view.work && (
          <button className="cp-over" onClick={() => did({ type: 'reset' })}>
            Start over
          </button>
        )}
      </header>
      {start ? <Start open={!!view.sequence} ask={ask} /> : <Thread view={view} ask={ask} />}
      {!view.work && view.sequence && (
        <footer className="cp-foot">
          {view.foot && (
            <div className="cp-make">
              <button className="cp-pri" onClick={() => view.foot && did(view.foot.event)}>
                {view.foot.label}
              </button>
              <p>{view.foot.note}</p>
            </div>
          )}
          <Ask
            field={field}
            typed={typed}
            setTyped={setTyped}
            ask={ask}
            pick={whole ? null : pick}
            letGo={() => setLetGo(pickKey(picked))}
            placeholder={pick ? 'What should change here?' : view.placeholder}
          />
        </footer>
      )}
    </main>
  )
}

function Start({ open, ask }: { open: boolean; ask: (text: string) => void }): ReactElement {
  return (
    <div className="cp-scroll cp-start">
      <h1>
        What are we <span className="serif">making</span>?
      </h1>
      <p>
        {open
          ? 'I’ll work from the sequence you have open. It stays exactly as it is.'
          : 'Open the sequence you want to work on, and I’ll take it from there. It stays exactly as it is.'}
      </p>
      {open && (
        <div className="cp-rows">
          {PANEL_ROWS.map((r) => (
            <button key={r.command} className="cp-row" onClick={() => ask(r.command.endsWith(' ') ? r.command : r.title)}>
              <b>{r.title}</b>
              <span className="mono">{r.command.trim()}</span>
              <small>{r.what}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Thread({ view, ask }: { view: PanelView; ask: (text: string) => void }): ReactElement {
  const scroll = useRef<HTMLDivElement>(null)
  const { items, work, script } = view
  const asked = items.filter((i) => i.kind === 'you').length
  const said = items.length
  // What was asked last goes to the top, with what came of it under it. In a panel too small for both, the newest
  // thing said is what stays in view: all of it, or else its start.
  useLayoutEffect(() => {
    const box = scroll.current
    const all = box?.querySelectorAll<HTMLElement>('.cp-you')
    const last = all?.[all.length - 1]
    if (!box || !last) return
    const top = (el: HTMLElement): number => el.offsetTop - box.offsetTop - 16
    const newest = (box.firstElementChild?.lastElementChild as HTMLElement | null) ?? last
    const whole = top(newest) + newest.offsetHeight + 32 - box.clientHeight
    box.scrollTop = Math.max(top(last), Math.min(whole, top(newest)))
  }, [asked, said, !!work])

  return (
    <div className="cp-scroll cp-thread" ref={scroll}>
      <div aria-live="polite">
        {items.map((item, i) => (
          <Item key={i} item={item} last={i === items.length - 1} quiet={!!view.foot} />
        ))}
        {work && <Work work={work} />}
      </div>
      {!work && view.next.length > 0 && (
        <div className="cp-next">
          {view.next.map((n) => (
            <button key={n} className="cp-sec mono" onClick={() => ask(n)}>
              {n.trim()}
            </button>
          ))}
        </div>
      )}
      {!work && script && <Script lines={script.lines} runs={script.runs} />}
    </div>
  )
}

function Item({ item, last, quiet }: { item: PanelItem; last: boolean; quiet: boolean }): ReactElement {
  if (item.kind === 'you')
    return (
      <div className="cp-you cp-new">
        {item.picked && <small>{item.picked}</small>}
        <div>{item.text}</div>
      </div>
    )
  return (
    <>
      <div className={`cp-reply serif cp-new${item.error ? ' wrong' : ''}`}>
        {item.error && (
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-label="It went wrong">
            <circle cx="8" cy="8" r="6.2" />
            <path d="M8 4.8v3.8M8 11.1v.1" />
          </svg>
        )}
        <span>
          {item.text}
          {item.aside && <span className="cp-aside">{item.aside}</span>}
        </span>
      </div>
      {last && item.actions && (
        <div className="cp-actions">
          {item.actions.map((a: PanelButton, i) => (
            <button key={a.label} className={`${i === 0 && !quiet ? 'cp-pri' : 'cp-sec'} small`} onClick={() => did(a.event)}>
              {a.label}
            </button>
          ))}
        </div>
      )}
    </>
  )
}

function Work({ work }: { work: NonNullable<PanelView['work']> }): ReactElement {
  return (
    <div className="cp-work">
      {work.steps.map((s, i) => (
        <div key={i} className={`cp-step${s.done ? ' done' : ''}`}>
          {s.done ? (
            <svg width="14" height="19" viewBox="0 0 14 19" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2.5 10l3 3 6-7" />
            </svg>
          ) : (
            <span className="cp-live" aria-hidden="true" />
          )}
          <span>{s.text}</span>
        </div>
      ))}
      {work.percent !== null && (
        <div className="cp-bar" role="progressbar" aria-valuenow={Math.round(work.percent)} aria-valuemin={0} aria-valuemax={100}>
          <i style={{ transform: `scaleX(${Math.min(1, Math.max(0, work.percent / 100))})` }} />
        </div>
      )}
      <div className="cp-note serif">{work.note}</div>
    </div>
  )
}

function Script({ lines, runs }: { lines: Omit<PanelLine, 'words'>[]; runs: string }): ReactElement {
  const [now, setNow] = useState<string | null>(null)
  return (
    <section aria-label="The script">
      <div className="cp-hint">
        <span>Click a line to see it in Premiere</span>
        <span className="mono">{runs}</span>
      </div>
      {lines.map((line, i) => {
        const text = line.parts.map((p) => p.text).join(' ')
        return (
          <div key={line.id} className={`cp-line${line.cut ? ' cut' : ''}${now === line.id ? ' now' : ''}`}>
            <span className="n mono" aria-hidden="true">
              {i + 1}
            </span>
            <button
              className="cp-say"
              aria-label={`Show in Premiere: ${text}${line.cut ? ' (left out)' : ''}`}
              onClick={() => {
                setNow(line.id)
                did({ type: 'line', id: line.id })
              }}
            >
              <i aria-hidden="true" />
              <span className="serif">
                {line.parts.map((p, k) => (
                  <span key={k}>
                    {k > 0 && ' '}
                    {p.cut ? <s>{p.text}</s> : p.text}
                  </span>
                ))}
              </span>
            </button>
            <button className="cp-act cp-sec" onClick={() => did({ type: 'flip', id: line.id })} aria-label={`${line.cut ? 'Keep' : 'Cut'}: ${text}`}>
              {line.cut ? 'Keep' : 'Cut'}
            </button>
          </div>
        )
      })}
    </section>
  )
}

function Ask(p: {
  field: React.RefObject<HTMLInputElement>
  typed: string
  setTyped: (text: string) => void
  ask: (text: string) => void
  pick: PanelPicked | null
  letGo: () => void
  placeholder: string
}): ReactElement {
  const [at, setAt] = useState(0)
  const [shut, setShut] = useState(false)
  const query = /^\/[\w-]*$/.test(p.typed) && !shut ? p.typed.toLowerCase() : null
  const found = query === null ? [] : PANEL_COMMANDS.filter((c) => c.command.startsWith(query))
  const chosen = found[Math.min(at, found.length - 1)]

  const keys = (e: KeyboardEvent): void => {
    if (found.length === 0) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setAt((Math.min(at, found.length - 1) + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length)
    } else if (e.key === 'Escape') setShut(true)
    else if (e.key === 'Tab' && chosen) {
      e.preventDefault()
      p.setTyped(chosen.command)
    }
  }
  const send = (e: FormEvent): void => {
    e.preventDefault()
    p.ask(chosen ? chosen.command : p.typed.trim())
    setAt(0)
  }
  return (
    <form className="cp-ask" onSubmit={send}>
      {found.length > 0 && (
        <ul className="cp-menu" role="listbox" id="cp-commands" aria-label="Commands">
          {found.map((c) => (
            <li
              key={c.command}
              id={`cp-${c.command.trim().replace(/\W+/g, '-')}`}
              role="option"
              aria-selected={c === chosen}
              onMouseEnter={() => setAt(found.indexOf(c))}
              // The field keeps its place: a press here would take it.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => p.ask(c.command)}
            >
              <span className="mono">{c.command.trim()}</span>
              <small>{c.what}</small>
            </li>
          ))}
        </ul>
      )}
      {p.pick && (
        <span className="cp-picked">
          <span>
            {p.pick.clips} {p.pick.clips === 1 ? 'clip' : 'clips'} picked, {clockOf(p.pick.from)} to {clockOf(p.pick.to)}
            <button type="button" aria-label="Ask about the whole sequence instead" onClick={p.letGo}>
              <svg width="9" height="9" viewBox="0 0 9 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <path d="M1 1l7 7M8 1L1 8" />
              </svg>
            </button>
          </span>
        </span>
      )}
      <input
        ref={p.field}
        value={p.typed}
        onChange={(e) => {
          p.setTyped(e.target.value)
          setShut(false)
          setAt(0)
        }}
        onKeyDown={keys}
        aria-label={p.placeholder}
        placeholder={p.placeholder}
        autoComplete="off"
        spellCheck={false}
        role="combobox"
        aria-expanded={found.length > 0}
        aria-controls="cp-commands"
        aria-activedescendant={chosen ? `cp-${chosen.command.trim().replace(/\W+/g, '-')}` : undefined}
      />
      <button className="cp-send" type="submit" aria-label="Send">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 12V2.5M3 6.3L7 2.3l4 4" />
        </svg>
      </button>
    </form>
  )
}

createRoot(document.getElementById('root') as HTMLElement).render(<Panel />)
