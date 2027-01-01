import { useCrestSignal } from './crest'
import { Settings } from 'lucide-react'
import { useWorkspacePreferences } from '../hooks/useSettingsEditor'
import { applyDisplayPreferences } from '../lib/display'
import { Contour, WorkspaceSettings } from './WorkspaceSettings'
import { ProjectLogo } from './ProjectLogo'
import { ProjectCatalog, type CatalogProps } from './ProjectCatalog'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  History,
  Library,
  ArrowLeft,
  ArrowRight,
  Search,
  Shuffle,
  Pencil,
  Plus,
  Inbox,
  X,
} from 'lucide-react'
import { FlightHeader } from './PortfolioApp'
import { ProjectStars } from './ProjectsHome'
import type { Journey, SkyProject } from './sky'
import { PreviewClock, useFlight, type Frame } from './useFlight'
import { useArrangement, type ArrangementAccess } from './useArrangement'
import { useStarDrag } from './useStarDrag'
import './flight.css'
import './arrange.css'

type Props = {
  projects: readonly SkyProject[]
  study?: { overview: (project: SkyProject) => ReactNode; composer: (id: string | null) => ReactNode }
  initial?: Journey | null
  frame?: Frame
  workspace?: {
    mode?: string
    conflict?: () => void
    ask?: (id?: string) => void
    manage?: Omit<CatalogProps, 'open' | 'close' | 'create'>
    create: (formed: (star: SkyProject) => void) => ReactNode
    composer: (id: string | null) => ReactNode
    past?: string
    history?: (id: string) => ReactNode
    showPast?: (id: string) => void
    closePast?: () => void
    library: (id: string) => ReactNode
    browse: (id: string) => void
    general: ReactNode
    reminders?: ReactNode
    count: number
    overview: (project: SkyProject) => ReactNode
    visit: (id: string) => void
    arrangement: ArrangementAccess
    leave: () => boolean
    feedback?: { kind: 'saved' | 'error'; id: string | null }
  }
}

export function ProjectFlight({ projects, study, initial = null, frame, workspace }: Props) {
  const preferences = useWorkspacePreferences(workspace?.mode, workspace?.conflict)
  const ui = preferences.data?.settings.ui
  useEffect(() => {
    if (ui) applyDisplayPreferences(ui)
  }, [ui])
  const [settings, setSettings] = useState(false)
  const ask = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    function invoke(e: KeyboardEvent) {
      if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.repeat || e.isComposing ||
          e.defaultPrevented || e.key.toLowerCase() !== 'k' || !ask.current || document.querySelector('dialog[open]')) return
      e.preventDefault()
      ask.current.click()
    }
    document.addEventListener('keydown', invoke)
    return () => document.removeEventListener('keydown', invoke)
  }, [])
  const arrange = useArrangement(
    projects,
    workspace?.arrangement,
    workspace?.mode,
    ui && !!ui.remember_spotlight,
  )
  const feedback = workspace?.feedback
  const signal = useCrestSignal(feedback)
  const [trip, setTrip] = useState(initial)
  const [anchor, setAnchor] = useState(initial?.star.id)
  const priorPage = useRef<string | undefined>(undefined)
  function cancelArrangement() {
    if (arrange.busy) return
    setAnchor(priorPage.current)
    arrange.cancel()
  }
  const [paused, setPaused] = useState(false)
  const [query, setQuery] = useState('')
  const [deckOnly, setDeckOnly] = useState(false)
  const createDialog = useRef<HTMLDialogElement>(null)
  function cancelCreation() {
    if (!createDialog.current?.querySelector('form[aria-busy="true"]')) createDialog.current?.close()
  }
  function showCreation() {
    createDialog.current?.showModal()
    createDialog.current?.querySelector('input')?.focus()
  }
  const [managing, setManaging] = useState(false)
  const picker = useRef<HTMLDialogElement>(null)
  const general = useRef<HTMLDialogElement>(null)
  function captureThought() {
    general.current?.close()
    capture.current?.showModal()
    capture.current?.querySelector('textarea')?.focus()
  }
  const capture = useRef<HTMLDialogElement>(null)
  const {
    stage,
    canvas,
    nebula,
    home,
    reading,
    hover,
    layout,
    still,
    reduce,
    traveling,
    skip,
    current,
    subscribePreview,
  } = useFlight(arrange.sky, anchor, trip, paused, frame, feedback)
  const inside = trip?.route === 'enter' || trip?.route === 'switch'
  const viewing = !!current && workspace?.past === current.id && inside
  const choices = arrange.sky.filter((p) => p.placement !== 'archived')
  const identities = new Map(workspace?.manage?.projects.map((p) => [p.id, p]))
  function logo(id: string) {
    const project = identities.get(id)
    return project?.has_logo && workspace?.manage && <ProjectLogo project={project} client={workspace.manage.client} />
  }
  const { deck, start, limit, stars } = layout
  const { drag, preview, events } = useStarDrag(
    home, layout, arrange.order,
    workspace && !inside && !traveling && !arrange.busy && !settings && !managing
      ? `${workspace.mode}:${workspace.arrangement.revision}:${arrange.editing}` : undefined,
    anchor, setAnchor, arrange.drop,
  )
  useLayoutEffect(() => {
    if (!trip && !frame) stage.current?.focus({ preventScroll: true })
  }, [trip, frame, stage])
  const lastPick = useRef<string | undefined>(undefined)
  const arrangeButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    // Done, Cancel and Undo can disappear while they own keyboard focus.
    if (!arrange.busy && document.activeElement === document.body && !inside && !traveling) {
      arrangeButton.current?.focus({ preventScroll: true })
    }
  }, [arrange.busy, arrange.editing, inside, traveling])
  useLayoutEffect(() => {
    const prior = lastPick.current
    lastPick.current = arrange.selected?.id
    if (!prior || arrange.selected || !arrange.editing || document.activeElement !== document.body) return
    // Moving a star removes its action button. Keep keyboard commands inside Home.
    const moved = Array.from(home.current?.querySelectorAll('button') ?? []).find(
      (button) => button.dataset.project === prior,
    )
    ;(moved ?? arrangeButton.current)?.focus({ preventScroll: true })
  }, [arrange.editing, arrange.selected, home])
  function browse(onlyDeck = false) {
    setQuery('')
    setDeckOnly(onlyDeck)
    picker.current?.showModal()
  }
  function open(star: SkyProject, direction = 1) {
    picker.current?.close()
    if (arrange.editing) {
      if (star.placement === 'deck') setAnchor(star.id)
      arrange.choose(star)
      return
    }
    if (inside && current?.id === star.id) return
    workspace?.visit(star.id)
    if (star.placement === 'deck') setAnchor(star.id)
    hover(null)
    setTrip(
      inside && current
        ? { route: 'switch', from: current, star, direction, speed: ui?.switch_speed }
        : { route: 'enter', star, speed: star.placement === 'deck' ? ui?.deck_speed : ui?.focus_speed },
    )
  }
  function adjacent(direction: number) {
    open(
      choices[(choices.findIndex((p) => p.id === current?.id) + choices.length + direction) % choices.length],
      direction,
    )
  }
  useLayoutEffect(() => {
    if (!trip || frame) return
    if (trip.route === 'form') createDialog.current?.close()
    if (traveling) {
      stage.current?.focus({ preventScroll: true })
      return
    }
    const target = inside
      ? reading.current?.querySelector('h1')
      : Array.from(home.current?.querySelectorAll('button') ?? []).find(
          (el) => el.dataset.project === trip.star.id,
        )
    target?.focus({ preventScroll: true })
  }, [trip, traveling, inside, home, reading, frame, stage])
  return (
    <main
      className="projects-shell flight-stage"
      data-inside={inside}
      data-settings={settings || undefined}
      data-arranging={arrange.editing || undefined}
      data-still={still || !!frame}
      ref={stage}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (
          general.current?.open ||
          picker.current?.open ||
          createDialog.current?.open ||
          capture.current?.open
        )
          return
        if ((e.target as HTMLElement).closest('input,textarea,select,dialog,[contenteditable=true]')) return
        if (viewing && !traveling) {
          if (e.key === 'Escape') {
            e.preventDefault()
            const back = reading.current?.querySelector<HTMLButtonElement>('.history-all')
            if (back) back.click()
            else workspace?.closePast?.()
          } else if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.altKey && !e.metaKey) {
            e.preventDefault()
            reading.current?.querySelector<HTMLButtonElement>('.history-new')?.click()
          }
          return
        }
        if (
          current &&
          inside &&
          !traveling &&
          workspace &&
          e.key.toLowerCase() === 'l' &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey
        ) {
          e.preventDefault()
          workspace.browse(current.id)
          return
        }
        if (arrange.editing && e.key === 'Escape') {
          cancelArrangement()
          return
        }
        if (inside && !traveling && e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault()
          reading.current?.querySelector('textarea')?.focus()
        }
        if (!inside && !traveling && e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault()
          captureThought()
        }
        if (e.key !== 'Escape') return
        if (traveling) skip()
        else if (inside && current && !(e.target instanceof HTMLTextAreaElement))
          setTrip({ route: 'return', star: current, speed: ui?.return_speed, echo: workspace?.leave() })
      }}
    >
      <div className="flight-nebula" ref={nebula} />
      <div className="flight-veil" />
      <canvas ref={canvas} aria-hidden="true" />
      {settings && (
        <WorkspaceSettings editor={preferences} reduced={reduce} close={() => setSettings(false)} />
      )}
      {!inside && <div className="home-due">{workspace?.reminders}</div>}
      <FlightHeader
        controls={workspace && (
          <>
            <button className="open-general" onClick={() => general.current?.showModal()}>
              <Inbox />
              General{workspace.count > 0 ? ' \u00b7 ' + workspace.count : ''}
            </button>
            {workspace.ask && (
              <button
                ref={ask}
                aria-label="Open Lynx"
                title="Lynx (Ctrl+K)"
                className="open-preferences open-lynx"
                disabled={traveling}
                onClick={() => workspace.ask?.(inside ? current?.id : undefined)}
              >
                <Contour />
                <span>Lynx</span>
              </button>
            )}
            {workspace.mode && (
              <button
                aria-label="Settings"
                className="open-preferences"
                disabled={traveling}
                onClick={() => setSettings(true)}
              >
                <Settings />
              </button>
            )}
          </>
        )}
        signal={signal}
        inside={inside}
        still={still}
        locked={reduce || !!frame}
        navigate={() => {
          if (inside && current)
            setTrip({ route: 'return', star: current, speed: ui?.return_speed, echo: workspace?.leave() })
          else {
            if (traveling) skip()
            if (workspace?.manage && !arrange.editing) setManaging(true)
            else browse()
          }
        }}
        toggle={() => setPaused(!paused)}
      />
      {workspace && trip?.route === 'form' && traveling && (
        <button className="skip-formation" onClick={skip}>
          Skip
        </button>
      )}
      <div className="flight-home" inert={inside || traveling} ref={home} {...events} data-dragging={drag ? true : undefined}>
        {workspace && !choices.length && (
          <div className="first-star">
            <h1>What’s on your mind?</h1>
            <p>Save a thought in General or give a project its own star.</p>
            <div>
              <button onClick={captureThought}>
                <Pencil />
                Capture a thought
              </button>
              <button onClick={() => showCreation()}>
                <Plus />
                New project
              </button>
            </div>
          </div>
        )}
        <ProjectStars
          stars={stars}
          open={open}
          hover={hover}
          arranging={arrange.editing}
          selected={arrange.selected?.id}
          target={preview?.target}
          spotlight={workspace ? arrange.spotlight : undefined}
        />
        {drag && preview && (
          <>
            <span className="star-ghost" aria-hidden="true"
              style={{ left: drag.x, top: drag.y, color: drag.source.color }}>{drag.source.name}</span>
            <span className="star-outcome" role="status">{preview.label}</span>
          </>
        )}
        {workspace && choices.length > 0 && (
          <>
            {arrange.editing && !arrange.selected && (
              <span role="status" className="sr-only">
                Select a star to move it, or drag it onto another to swap.
              </span>
            )}
            <div className="arrange-start">
              {arrange.editing ? (
                <>
                  <button ref={arrangeButton} disabled={arrange.busy} onClick={arrange.finish}>
                    Done
                  </button>
                  <button disabled={arrange.busy} onClick={cancelArrangement}>
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  ref={arrangeButton}
                  disabled={arrange.busy}
                  onClick={() => {
                    priorPage.current = anchor
                    arrange.begin()
                  }}
                >
                  <Shuffle />
                  Arrange
                </button>
              )}
            </div>
            {!arrange.editing && (
              <div className="arrange-end">
                {arrange.order.spotlight && (
                  <button disabled={arrange.busy} onClick={() => arrange.spotlight(arrange.order.spotlight!)}>
                    Clear Spotlight
                  </button>
                )}
                {arrange.undo && (
                  <button aria-label="Undo arrangement" disabled={arrange.busy} onClick={arrange.undo}>
                    Undo
                  </button>
                )}
              </div>
            )}
            {((arrange.editing && arrange.selected) || arrange.error) && (
              <div className="arrange-actions" role={arrange.error ? 'alert' : 'status'}>
                {arrange.error ||
                  (arrange.selected && (
                    <>
                      <span>{arrange.selected.name}</span>
                      {arrange.selected.placement === 'focus' ? (
                        <>
                          <button onClick={() => arrange.spotlight(arrange.selected!.id)}>
                            {arrange.selected.spotlight ? 'Clear Spotlight' : 'Spotlight'}
                          </button>
                          {arrange.order.focus.length > 1 && (
                            <button onClick={arrange.move}>Send to deck</button>
                          )}
                        </>
                      ) : arrange.order.focus.length < 4 ? (
                        <button onClick={arrange.move}>Bring into focus</button>
                      ) : (
                        <span>Choose a star to replace</span>
                      )}
                    </>
                  ))}
              </div>
            )}
          </>
        )}
        {deck.length > 0 && (
          <>
            <button className="flight-deck" onClick={() => browse(true)}>
              On deck · {deck.length}
              <Search />
            </button>
            {deck.length > limit && (
              <>
                <button
                  className="flight-prev"
                  aria-label="Previous page"
                  onClick={() => setAnchor(deck[start - limit]?.id ?? deck.at(-1)?.id)}
                >
                  ‹
                </button>
                <button
                  className="flight-next"
                  aria-label="Next page"
                  onClick={() => setAnchor(deck[start + limit]?.id ?? deck[0].id)}
                >
                  ›
                </button>
                <span className="flight-range" aria-live="polite">
                  {start + 1}–{Math.min(start + limit, deck.length)} of {deck.length}
                </span>
              </>
            )}
          </>
        )}
        {!arrange.selected && (!workspace || choices.length > 0) && (
          <button className="flight-capture" aria-label="Capture" onClick={captureThought}>
            <Pencil />
            Capture <kbd aria-hidden="true">N</kbd>
          </button>
        )}
      </div>
      <div className="flight-reading" data-history={viewing} ref={reading} inert={!inside || traveling}>
        {current && (inside || (trip?.route === 'return' && traveling)) && (
          <>
            <div className="flight-page">
              <div className="flight-title">
                <h1 tabIndex={-1}>{logo(current.id)}{current.name}</h1>
                <span className="bookmark-action" />
                {viewing ? (
                  <button className="library-launch" onClick={workspace?.closePast}>
                    <ArrowLeft />
                    Project
                  </button>
                ) : (
                  workspace && (
                    <>
                      <button
                        className="library-launch"
                        aria-label="Library"
                        title="Library (L)"
                        onClick={() => workspace.browse(current.id)}
                      >
                        <Library />
                        <span>Library</span>
                      </button>
                      {workspace.history && (
                        <button
                          className="history-launch"
                          aria-label="History"
                          title="History"
                          onClick={() => workspace.showPast?.(current.id)}
                        >
                          <History />
                        </button>
                      )}
                    </>
                  )
                )}
                {!viewing && choices.length > 1 && (
                  <>
                    <button aria-label="Previous project" onClick={() => adjacent(-1)}>
                      <ArrowLeft />
                    </button>
                    <button aria-label="Switch project" onClick={() => browse()}>
                      <Shuffle />
                    </button>
                    <button aria-label="Next project" onClick={() => adjacent(1)}>
                      <ArrowRight />
                    </button>
                  </>
                )}
              </div>
              {(workspace ?? study)?.overview(current)}
              {viewing && workspace?.history?.(current.id)}
            </div>
            {(workspace ?? study)?.composer(current.id)}
          </>
        )}
      </div>
      {inside && current && workspace?.library(current.id)}
      <PreviewClock.Provider value={subscribePreview}>
        {managing && workspace?.manage && (
          <ProjectCatalog
            {...workspace.manage}
            create={showCreation}
            close={() => setManaging(false)}
            open={(project) => {
              const star = choices.find((p) => p.id === project.id)
              if (star) open(star)
            }}
          />
        )}
        <dialog
          ref={createDialog}
          aria-label="Create project"
          onCancel={(event) => {
            event.preventDefault()
            cancelCreation()
          }}
        >
          <button aria-label="Close" onClick={cancelCreation}>
            <X />
          </button>
          {workspace?.create((star) => {
            setManaging(false)
            setAnchor(star.id)
            setTrip({ route: 'form', star })
          })}
        </dialog>
      </PreviewClock.Provider>
      <dialog ref={picker} aria-label="Choose project">
        <button aria-label="Close" onClick={() => picker.current?.close()}>
          <X />
        </button>
        <input
          type="search"
          placeholder="Find a project"
          aria-label="Find a project"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {workspace && !inside && !deckOnly && !arrange.editing && (
          <button
            onClick={() => {
              picker.current?.close()
              showCreation()
            }}
          >
            Create project
          </button>
        )}
        {(deckOnly ? deck : choices)
          .filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()))
          .map((p) => (
            <button key={p.id} onClick={() => open(p)}>
              {logo(p.id)}{p.name}
            </button>
          ))}
      </dialog>
      <dialog ref={general} aria-label="General">
        <button aria-label="Close" onClick={() => general.current?.close()}>
          <X />
        </button>
        <h2>General</h2>
        {!workspace?.count && <p>Save a thought here and choose a project later.</p>}
        <div
          onClick={(e) => {
            if ((e.target as Element).closest('button')) captureThought()
          }}
        >
          {workspace?.general}
        </div>
        <button className="gold-action" onClick={captureThought}>
          New thought
        </button>
      </dialog>
      <dialog ref={capture} className={workspace ? 'live-capture' : undefined} aria-label="New thought">
        <button aria-label="Close" onClick={() => capture.current?.close()}>
          <X />
        </button>
        <h2>{workspace ? 'New thought' : 'General'}</h2>
        {(workspace ?? study)?.composer(null)}
      </dialog>
    </main>
  )
}
