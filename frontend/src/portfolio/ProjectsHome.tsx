import type { SkyLayout, SkyProject } from './sky'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type SubmitEvent } from 'react'

import { ApexLogo } from '../components/ApexLogo'
import { useLynx } from './lynxContext'
import type { usePortfolio } from './usePortfolio'
import { HeaderTools, type SyncState } from './HeaderTools'
import { inverseMove, type OrbitUndo } from './orbitUndo'
import type { ActivityEntry } from './PortfolioActivity'
import {
  guardReferenceLink, parseProjectReferences, parseProjectsHome, projectChoiceUrls, projectsHomeUrl, projectWrite,
  referenceRepositoryLinks, type ProjectChoice, type ProjectHomeEntry, type ProjectsHome as HomeSnapshot, type ReferenceLinkPolicy,
} from './projectChoices'
import { ReferenceAction } from './ReferenceAction'
import type { Portfolio, RepositoryLinks } from './types'
import { exchangePreview, useOrbitDrag, type OrbitHandle } from './useOrbitDrag'
import { useProjectSnapshot, useRefreshReferenceLinks } from './useProjectSnapshot'

const starLimit = 4

function starPoint(index: number, count: number) {
  // Distribute each side along an arc, keeping the central mark clear.
  const side = index % 2 ? 1 : -1
  const rows = Math.ceil((count - index % 2) / 2)
  const angle = rows === 1 ? -0.35 : (Math.floor(index / 2) / (rows - 1) - 0.5) * Math.PI / 2
  return { x: (50 + side * 27 * Math.cos(angle)) + '%', y: (50 + 34 * Math.sin(angle)) + '%', lower: angle > 0 }
}

const noLinks: RepositoryLinks = {}

type Drawer = { mode: Portfolio['mode']; trigger: string; projectId?: string; query: string; expanded?: string[] }
type Surface = 'star' | 'more' | 'deck' | 'drawer' | 'options'
export type HomePosition = {
  undo?: OrbitUndo
  mode: Portfolio['mode']
  trigger: string
  top: number
  deck: number
  more: number
  drawer: Drawer | null
  drawerTop: number
}
export type OpenProjectView = (entry: ActivityEntry, mode: Portfolio['mode'], position: HomePosition, repairId?: string) => void

export function ProjectsHome({ portfolio, projectSettings, requestPortfolio, onHalo, onOpen, returnPosition, linkPolicy, onHomeReady, positionRef, sync = 'idle' }: {
  positionRef?: { current: ((trigger: string) => HomePosition | undefined) | null }
  portfolio?: Portfolio
  projectSettings?: ReturnType<typeof usePortfolio>
  requestPortfolio?: () => void
  onHalo?: (dot: HTMLElement | null) => void
  sync?: SyncState
  onOpen: OpenProjectView; returnPosition?: HomePosition; linkPolicy?: ReferenceLinkPolicy; onHomeReady?: (home: HomeSnapshot) => void
}) {
  const home = useProjectSnapshot(projectsHomeUrl, undefined, (value) => {
    const result = parseProjectsHome(value)
    linkPolicy?.recordRepositoryLinks(result.mode, referenceRepositoryLinks(
      result.projects.flatMap(({ start_here, waiting_reference }) => [start_here, waiting_reference]),
    ))
    return result
  })
  const { snapshot, problem, pending } = home
  const managementRevision = projectSettings?.managementRevision
  const seenRevision = useRef(managementRevision)
  useEffect(() => {
    if (!pending && seenRevision.current !== managementRevision) {
      seenRevision.current = managementRevision
      home.reload(true)
    }
  }, [home, managementRevision, pending])
  const mode = snapshot?.mode
  const links = mode ? linkPolicy?.repositoryLinksByMode[mode] ?? noLinks : noLinks
  const referenced = useMemo(() =>
    snapshot?.projects.flatMap(({ start_here, waiting_reference }) => [start_here, waiting_reference]) ?? [], [snapshot])
  useRefreshReferenceLinks(mode, referenced, links, home)
  // Establish the session mode before a project can be opened from this snapshot.
  useLayoutEffect(() => {
    if (snapshot) onHomeReady?.(snapshot)
  }, [snapshot, onHomeReady])

  const [drawer, setDrawer] = useState<Drawer | null>(returnPosition?.drawer ?? null)
  const [undo, setUndo] = useState<OrbitUndo | null>(returnPosition?.undo ?? null)
  const [conflict, setConflict] = useState(false)
  const panel = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const header = useRef<HTMLElement>(null)
  const deck = useRef<HTMLUListElement>(null)
  const more = useRef<HTMLOListElement>(null)
  const restore = useRef(returnPosition)
  const focusTarget = useRef<string | undefined>(undefined)
  const blocked = pending || (problem !== null && problem !== 'invalid')
  const projects = snapshot?.projects ?? []
  const shortlist = projects.filter((project) => project.focus === 'active' && project.shortlist_position !== null)
    .sort((left, right) => (left.shortlist_position ?? 0) - (right.shortlist_position ?? 0))
  const ranks = new Map(shortlist.map(({ id }, index) => [id, index + 1]))
  const onDeck = projects.filter((project) => project.focus === 'active' && project.shortlist_position === null)
  const paused = projects.filter((project) => project.focus === 'paused')
  const selected = projects.find(({ id }) => id === drawer?.projectId)
  const currentUndo = undo && snapshot?.mode === undo.mode && snapshot.revision === undo.revision ? undo : undefined
  const showing = !!snapshot && !!drawer && (!drawer.projectId || !!selected) && drawer.mode === mode

  useLayoutEffect(() => {
    const dialog = panel.current
    if (dialog && !dialog.open) {
      dialog.showModal()
      dialog.querySelector<HTMLElement>('input, .projects-title')?.focus()
    }
    if (pending) return
    const position = restore.current
    restore.current = undefined
    if (position && position.mode === mode) {
      const shell = header.current?.closest<HTMLElement>('.projects-shell')
      if (shell) shell.scrollTop = position.top
      if (deck.current) deck.current.scrollLeft = position.deck
      if (more.current) more.current.scrollLeft = position.more
      if (body.current) body.current.scrollTop = position.drawerTop
      focusTarget.current = position.trigger
    }
    if (focusTarget.current) {
      const target = document.getElementById(focusTarget.current) ??
        dialog?.querySelector<HTMLElement>('input, .projects-title') ?? document.getElementById('projects-heading')
      focusTarget.current = undefined
      target?.focus()
    }
  }, [pending, snapshot, showing, mode])

  function positionFor(trigger: string): HomePosition | undefined {
    if (!snapshot) return
    return {
      mode: snapshot.mode, trigger, undo: currentUndo,
      drawer: showing ? drawer : null,
      top: header.current?.closest('.projects-shell')?.scrollTop ?? 0,
      deck: deck.current?.scrollLeft ?? 0, more: more.current?.scrollLeft ?? 0, drawerTop: body.current?.scrollTop ?? 0,
    }
  }
  useLayoutEffect(() => {
    if (!positionRef) return
    positionRef.current = positionFor
    return () => { positionRef.current = null }
  })

  function open(entry: ActivityEntry, trigger: string, repairId?: string) {
    const position = positionFor(trigger)
    if (position && !blocked) onOpen(entry, position.mode, position, repairId)
  }

  function closeDrawer() {
    panel.current?.close()
    focusTarget.current = drawer?.trigger
    setDrawer(null)
  }

  async function save(id: string, choice: ProjectChoice, focusId: string, undoing = false) {
    if (!snapshot || blocked) return false
    setConflict(false)
    setUndo(null)
    const saved = await home.save(projectChoiceUrls(id).choices, projectWrite('PATCH', {
      ...choice, expected_revision: snapshot.revision,
    }), snapshot.mode, { onConflict: () => setConflict(true) })
    if (saved && !undoing) setUndo(inverseMove(snapshot, id, choice))
    if (!saved) focusTarget.current = 'projects-error'
    else focusTarget.current = focusId
    return saved
  }

  const scope = snapshot && !blocked && !showing ? `${snapshot.mode}:${snapshot.revision}` : null
  const drag = useOrbitDrag(scope, shortlist, ranks, save)

  const [hover, setHover] = useState<string>()
  const [focused, setFocused] = useState<string>()
  const stars = shortlist.slice(0, starLimit)
  const active = !showing && !drag.message ? hover ?? focused : undefined
  const activeStar = stars.find(project => project.id === active)
  useLayoutEffect(() => {
    if (!activeStar) return
    function dismiss(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return
      if (focused) document.getElementById('project-row-' + focused)?.focus()
      setHover(undefined)
      setFocused(undefined)
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [activeStar, focused])
  useLayoutEffect(() => {
    if (!activeStar || !onHalo) return
    onHalo(document.getElementById('star-' + activeStar.id))
    return () => onHalo(null)
  }, [activeStar, onHalo, snapshot])

  const feedback = <>
    {conflict && !pending && !problem && <p role="alert" id="projects-error" tabIndex={-1}>
      Projects changed elsewhere. The latest choices are shown. Your edit wasn’t applied.
    </p>}
    {currentUndo && !blocked &&
      <div className="projects-actions orbit-undo">
        <span role="status">Moved {currentUndo.name}</span>
        <button type="button" onClick={() => void save(currentUndo.id, currentUndo.choice,
          `${showing ? 'drawer' : 'project'}-row-${currentUndo.id}`, true)}>Undo</button>
      </div>}
    {pending && <p role="status">{snapshot ? 'Updating project choices…' : 'Loading projects…'}</p>}
    {problem && <div className="projects-feedback">
      <p role="alert" tabIndex={-1} id="projects-error">{problem === 'mode' ? 'The Portfolio mode changed.' : problem === 'stale' || problem === 'missing'
        ? 'Projects changed since this view was loaded.' : problem === 'invalid'
          ? 'Check the project choices and try again.' : 'APEX could not confirm the current project choices.'}</p>
      {problem !== 'invalid' && <button id="projects-reload" type="button" onClick={() => {
        setDrawer(null)
        focusTarget.current = 'projects-heading'
        home.reload()
      }}>Reload projects</button>}
    </div>}
  </>

  function item(project: ProjectHomeEntry, surface: Surface) {
    if (!snapshot) return null
    const rank = ranks.get(project.id) ?? 0
    const point = surface === 'star' ? starPoint(rank - 1, stars.length) : null
    const lit = active === project.id && !!point
    const status = project.waiting ? 'waiting' : project.start_here ? 'start' : 'idle'
    return <li key={project.id} data-status={status} className={point ? 'orbit-star' : undefined} data-lit={lit}>
      {point && <svg aria-hidden="true" className="orbit-tether">
        <line x1="50%" y1="50%" x2={point.x} y2={point.y} />
      </svg>}
      <div {...(point || surface === 'more' ? drag.dropZone(rank) : {})}
        className={point ? 'star-node' : undefined} style={point ? { left: point.x, top: point.y } : undefined}
        data-side={rank % 2 ? 'left' : 'right'} data-lower={point?.lower}
        {...(point && {
          onMouseEnter: () => setHover(project.id), onMouseLeave: () => setHover(undefined),
          onFocus: () => {
            setHover(undefined)
            setFocused(project.id)
          },
          onBlur: (event: FocusEvent<HTMLDivElement>) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined)
          },
        })}>
        <OrbitProject lit={lit} counts={lit && portfolio?.mode === snapshot.mode
          ? portfolio.projects.find(item => item.id === project.id && item.tracked) : undefined}
          project={project} mode={snapshot.mode} rank={rank} shortlist={shortlist}
          revision={snapshot.revision} handle={drag.handle(project)}
          surface={surface} expanded={drawer?.expanded?.includes(project.id) ?? false}
          blocked={blocked} onOpen={open} onSave={save} repositoryLinks={links} linkPolicy={linkPolicy}
          onOptions={(trigger) => {
            if (surface === 'drawer' && drawer) {
              const ids = drawer.expanded ?? []
              setDrawer({ ...drawer, expanded: ids.includes(project.id) ? ids.filter(id => id !== project.id) : [...ids, project.id] })
            } else {
              setDrawer({ trigger, projectId: project.id, query: '', mode: snapshot.mode })
            }
          }} />
      </div>
    </li>
  }

  const query = drawer?.query.trim().toLocaleLowerCase() ?? ''
  const groups = [
    { title: 'In focus', members: shortlist }, { title: 'On deck', members: onDeck }, { title: 'Paused projects', members: paused },
  ].map(({ title, members }) => ({ title, members: members.filter(({ name }) => name.toLocaleLowerCase().includes(query)) }))

  return <>
    <header ref={header} className="projects-header">
      <button type="button" id="projects-all" disabled={!snapshot} aria-haspopup="dialog"
        onClick={() => snapshot && setDrawer({ trigger: 'projects-all', query: '', mode: snapshot.mode })}>All projects</button>
      <HeaderTools sync={problem ? 'warning' : pending ? 'busy' : sync}
        portfolio={projectSettings} onRequest={requestPortfolio} />
    </header>
    <h1 id="projects-heading" className="sr-only" tabIndex={-1}>Home</h1>
    {mode === 'sandbox' && <p>Sandbox data</p>}
    {mode === 'demo' && <p>Synthetic demo data. Changes reset when the backend restarts.</p>}
    {!showing && feedback}
    {drag.message && <p className="orbit-preview" data-above={drag.above} role="status">{drag.message}</p>}
    {snapshot && <>
      <section className="orbit-field" aria-labelledby="orbit-heading">
        <h2 id="orbit-heading" {...drag.dropZone('enter')}>In focus</h2>
        <span className="orbit-core" aria-hidden="true"><ApexLogo status="success" /></span>
        {shortlist.length ? <ol className="orbit-stars">{stars.map((project) => item(project, 'star'))}</ol> :
          projects.length ? <button className="orbit-empty" {...drag.dropZone('enter')} type="button" id="projects-choose" aria-haspopup="dialog"
            onClick={() => setDrawer({ trigger: 'projects-choose', query: '', mode: snapshot.mode })}>Choose a project</button> :
            <button className="orbit-empty" type="button" id="projects-enroll" aria-disabled={blocked}
              onClick={() => open({ kind: 'manage' }, 'projects-enroll')}>Enroll your first project</button>}
      </section>
      <div className="orbit-dock">
        {shortlist.length > starLimit && <section aria-label="More in focus">
          <h2>More in focus</h2>
          <ol className="orbit-more" start={starLimit + 1} ref={more}>{shortlist.slice(starLimit).map((project) => item(project, 'more'))}</ol>
        </section>}
        {(!!onDeck.length || drag.showDeck) && <section aria-label="On deck" {...drag.dropZone('deck')}>
          <h2>On deck</h2>
          <ul className="orbit-deck" ref={deck}>{onDeck.map((project) => item(project, 'deck'))}</ul>
        </section>}
      </div>
    </>}
    {showing && drawer && <dialog ref={panel} className="portfolio-management orbit-drawer" aria-labelledby="orbit-drawer-title"
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        closeDrawer()
      }}>
      <div className="portfolio-management-header projects-actions">
        <h2 id="orbit-drawer-title">{selected ? 'Project options' : 'All projects'}</h2>
        <button type="button" onClick={closeDrawer}>Close</button>
      </div>
      <div className="portfolio-management-body" ref={body}>
        {feedback}
        {selected ? <ul className="projects-list">{item(selected, 'options')}</ul> : <>
          <label className="orbit-search">
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="10" cy="10" r="7" />
              <path d="m15 15 6 6" />
            </svg>
            <input aria-label="Search projects" placeholder="Search projects" type="search" value={drawer.query}
            onChange={(event) => setDrawer({ ...drawer, query: event.currentTarget.value })} /></label>
          {groups.every(({ members }) => !members.length) && <p role="status">No matching projects.</p>}
          {groups.map(({ title, members }) => members.length > 0 && <section key={title} aria-label={title} className="projects-group">
            <h3>{title}</h3>
            <ul className="projects-list">{members.map((project) => item(project, 'drawer'))}</ul>
          </section>)}
        </>}
      </div>
      {!selected && <footer><button type="button" id="drawer-manage" aria-disabled={blocked}
        onClick={() => open({ kind: 'manage' }, 'drawer-manage')}>Manage projects</button></footer>}
    </dialog>}
  </>
}

type CountProject = Portfolio['projects'][number]

function OpenCounts({ project }: { project?: CountProject }) {
  return <div className="orbit-counts">Confirmed open
    {(['pull_request', 'issue'] as const).map(kind => {
      const coverage = project?.repositories.map(repo => repo.open_work?.[kind].coverage) ?? []
      const complete = coverage.length > 0 && coverage.every(item => item?.status === 'complete')
      const total = coverage.reduce((sum, item) => sum + (item?.confirmed_count ?? 0), 0)
      return <span key={kind}>{kind === 'issue' ? 'Issues' : 'PRs'} {complete || total ? total : 'unknown'}
        {!complete && ' (incomplete coverage)'}</span>
    })}
  </div>
}

function OrbitProject({ lit, counts, project, mode, blocked, rank, shortlist, revision, handle, onOpen, onSave, repositoryLinks, linkPolicy, surface, onOptions, expanded }: {
  lit: boolean
  counts?: CountProject
  project: ProjectHomeEntry
  mode: Portfolio['mode']
  blocked: boolean
  rank: number
  shortlist: ProjectHomeEntry[]
  revision: number
  handle: OrbitHandle
  surface: Surface
  expanded: boolean
  onOpen: (entry: ActivityEntry, trigger: string, repairId?: string) => void
  onSave: (id: string, choice: ProjectChoice, focusId: string) => Promise<boolean>
  onOptions: (trigger: string) => void
  repositoryLinks: RepositoryLinks
  linkPolicy?: ReferenceLinkPolicy
}) {
  const [editingWait, setEditingWait] = useState(false)
  const lynx = useLynx()
  const { id, name, focus, shortlist_position: position, start_here: start, next_up: next, waiting, waiting_reference: waitRef } = project
  const editing = surface === 'drawer' || surface === 'options'
  const prefix = editing ? 'drawer' : 'project'
  const headingId = `${prefix}-row-${id}`
  const waitButton = `project-wait-${id}`
  const paused = focus === 'paused'
  const shortlisted = position !== null

  function open(pinId?: string, repairId?: string, trigger = headingId) {
    onOpen({ kind: 'project', projectId: id, name, pinRequest: pinId ? { id: pinId } : undefined }, trigger, repairId)
  }

  function referenceAction(reference: NonNullable<ProjectHomeEntry['start_here']>, context: 'start' | 'waiting') {
    const actionId = `${prefix}-${context}-source-${id}`
    const checked = guardReferenceLink(reference, repositoryLinks)
    const shortcut = !editing && checked.available && checked.source.kind === 'github' && checked.number
      ? { ...checked, title: '#' + checked.number } : checked
    return <ReferenceAction key={JSON.stringify([mode, reference.source])} reference={shortcut}
      mode={mode} blocked={blocked} actionId={actionId} onPin={(pinId) => open(pinId, undefined, actionId)}
      onRepair={() => open(undefined, reference.id, actionId)} onRelink={() => open(undefined, reference.id, actionId)} />
  }

  function choiceButton(label: string, action: ProjectChoice, disabled = false, actionId?: string) {
    return <button id={actionId} type="button" aria-disabled={blocked || disabled} onClick={() => {
      if (!blocked && !disabled) void onSave(id, action, actionId ?? headingId)
    }}>{label}</button>
  }

  const cue = waiting ? ['Waiting', waiting.reason, waitRef?.title] : start ? ['Start here', start.title]
    : next ? ['Next up', next.text] : ['No cue']
  const title = (
    <h3><button type="button" id={headingId} className={editing ? 'projects-title' : 'orbit-open'}
      aria-disabled={blocked} {...(!editing && handle)} onClick={() => open()}>
      {surface === 'star' && <span id={'star-' + id} className="orbit-light" aria-hidden="true" />}
      {surface === 'drawer' && <span className="orbit-dot" aria-hidden="true" />}
      <span className="orbit-name star-label">{name}</span>
      {rank > 0 && <span className="orbit-rank" aria-hidden="true">{rank}</span>}
    </button></h3>
  )
  const contents = <>
    {waiting && <div className="projects-context orbit-context projects-waiting"><strong className="hud-pill hud-pill-waiting">Waiting</strong>
      {editing && waiting.reason && <span>{waiting.reason}</span>}
      {waitRef ? referenceAction(waitRef, 'waiting') : !editing && <button type="button" id={`reason-${id}`}
        aria-haspopup="dialog" onClick={(event) => onOptions(event.currentTarget.id)}>{waiting.reason}</button>}
    </div>}
    {(!waiting || editing) && (start ? <div className="projects-context orbit-context"><strong className="hud-pill hud-pill-active">Start here</strong>
      {referenceAction(start, 'start')}</div> : next && <div className="projects-context orbit-context"><strong>Next up</strong>
        <button className="projects-next" type="button" aria-disabled={blocked} onClick={() => open(next.id, undefined, `${prefix}-next-${id}`)}
          id={`${prefix}-next-${id}`}>{next.text}</button>
      </div>)}
    {!editing ? <button type="button" className="orbit-options" id={`options-${id}`} aria-label={`Options for ${name}`}
      aria-haspopup="dialog" onClick={(event) => onOptions(event.currentTarget.id)}>…</button> : <>
      <div className="projects-actions">
        {!paused && choiceButton(shortlisted ? 'Leave focus' : 'Bring into focus', { action: shortlisted ? 'leave' : 'enter' })}
        {!paused && shortlisted && <>
          {choiceButton('Move up', { action: 'move_up' }, rank === 1, `project-up-${id}`)}
          {choiceButton('Move down', { action: 'move_down' }, rank === shortlist.length, `project-down-${id}`)}
        </>}
        {choiceButton(paused ? 'Resume project' : 'Pause project', { action: 'focus', focus: paused ? 'active' : 'paused' })}
        <button id={waitButton} type="button" aria-expanded={editingWait} aria-disabled={blocked}
          onClick={() => { if (!blocked) setEditingWait((open) => !open) }}>{waiting ? 'Edit waiting' : 'Set waiting'}</button>
        {waiting && choiceButton('Clear waiting', { action: 'waiting', waiting: null })}
      </div>
      {!paused && shortlist.length > (rank ? 1 : 0) && <RankOptions key={`${mode}:${revision}`}
        project={project} rank={rank} shortlist={shortlist} blocked={blocked}
        onChoose={(choice) => void onSave(id, choice, headingId)} />}
      {editingWait && <WaitEditor project={project} mode={mode} blocked={blocked} linkPolicy={linkPolicy} onClose={() => {
        setEditingWait(false)
        document.getElementById(waitButton)?.focus()
      }} onSave={async (choice) => {
        const saved = await onSave(id, choice, waitButton)
        if (saved) setEditingWait(false)
      }} />}
    </>}
  </>
  return <article className={editing ? 'orbit-entry' : 'orbit-project'} aria-labelledby={headingId}>
    {surface === 'drawer' ? <>
      <div className="orbit-entry-header">
        {title}
        <button type="button" aria-label={`Options for ${name}`} aria-expanded={expanded}
          onClick={() => onOptions(headingId)}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
            <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
          </svg>
        </button>
      </div>
      {!expanded && <p className="orbit-summary">{cue.filter(Boolean).join(' · ')}</p>}
      {expanded && contents}
    </> : <>{title}{contents}
      {lit && <div className="orbit-card">
        <p>{cue.filter(Boolean).join(' · ')}</p>
        <OpenCounts project={counts} />
        <div className="projects-actions">
          <button type="button" onClick={() => open()} aria-disabled={blocked}>Open Desk</button>
          <button type="button" className="projects-lynx" aria-haspopup="dialog" disabled={blocked}
            onClick={() => lynx.open({ project_id: id, item_kind: 'project', item_id: id })}>Ask Lynx</button>
        </div>
      </div>}
    </>}
  </article>
}

function RankOptions({ project, rank, shortlist, blocked, onChoose }: {
  project: ProjectHomeEntry; rank: number; shortlist: ProjectHomeEntry[]; blocked: boolean
  onChoose: (choice: ProjectChoice) => void
}) {
  const [destination, setDestination] = useState(0)
  const target = shortlist[destination - 1]
  return <div className="projects-form">
    <label>Destination rank
      <select disabled={blocked} value={destination} onChange={(event) => setDestination(Number(event.currentTarget.value))}>
        <option value={0}>Choose a rank</option>
        {shortlist.map(({ id, name }, index) => id !== project.id &&
          <option key={id} value={index + 1}>#{index + 1} · {name}</option>)}
      </select>
    </label>
    {target && <>
      <div role="status">
        <p>{rank ? '' : 'Replace: '}{exchangePreview(project, rank, target, destination)}</p>
        {!rank && <p>Insert: {project.name} → #{destination} · {target.name} → #{destination + 1}</p>}
      </div>
      <div className="projects-actions">
        <button type="button" disabled={blocked} onClick={() => onChoose({ action: 'exchange', target_id: target.id })}>
          {rank ? 'Swap ranks' : `Replace ${target.name}`}
        </button>
        {!rank && <button type="button" disabled={blocked} onClick={() => onChoose({ action: 'insert', target_id: target.id })}>
          Insert before {target.name}
        </button>}
      </div>
    </>}
  </div>
}

function WaitEditor({ project, mode, blocked, onClose, onSave, linkPolicy }: {
  project: ProjectHomeEntry; mode: Portfolio['mode']; blocked: boolean
  onClose: () => void; onSave: (choice: ProjectChoice) => Promise<void>
  linkPolicy?: ReferenceLinkPolicy
}) {
  const refs = useProjectSnapshot(projectChoiceUrls(project.id).references, mode, (value) =>
    parseProjectReferences(value, project.id, mode, linkPolicy))
  const reasonInput = useRef<HTMLInputElement>(null)
  const referenceSelect = useId()
  const [referenceId, setReferenceId] = useState(project.waiting?.reference_id ?? '')
  const [reason, setReason] = useState(project.waiting?.reason ?? '')
  useLayoutEffect(() => reasonInput.current?.focus(), [])

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!blocked && (reason.trim() || referenceId)) {
      void onSave({ action: 'waiting', waiting: { reason: reason.trim() || null, reference_id: referenceId || null } })
    }
  }

  return <form className="projects-form" onSubmit={submit}>
    <label>Reason<input ref={reasonInput} maxLength={200} value={reason} onChange={(event) => setReason(event.currentTarget.value)} /></label>
    <div className="projects-field">
      <label htmlFor={referenceSelect}>Saved reference</label>
      <select id={referenceSelect} value={referenceId} onChange={(event) => setReferenceId(event.currentTarget.value)} disabled={!refs.snapshot}>
        <option value="">No reference</option>
        {refs.snapshot?.references.map(({ id, title, source }) =>
          <option key={id} value={id}>{source.kind === 'local_file' ? source.filename : title}</option>)}
      </select>
    </div>
    {refs.problem && <p role="alert">Saved references could not be loaded.</p>}
    <div className="projects-actions">
      <button type="submit" disabled={blocked || (!reason.trim() && !referenceId)}>Save waiting</button>
      <button type="button" onClick={onClose}>Cancel</button>
    </div>
  </form>
}

export function ProjectStars({ stars, open, hover, arranging, selected, swap, spotlight }: {
  stars: SkyLayout['stars']
  arranging?:boolean
  selected?:string
  swap?:(from:string,to:string)=>void
  spotlight?:(id:string)=>void
  open: (project: SkyProject) => void
  hover: (id: string | null) => void
}) {
  return stars.map(({ project, x, y, d, focused }) => (
    <button
      className="flight-star"
      data-focus={focused}
      data-project={project.id}
      key={project.id}
      style={{ left: x, top: y, width: d }}
      title={project.name}
      aria-label={arranging ? project.name + (focused ? ', in focus' : ', on deck') : undefined}
      draggable={!!arranging}
      aria-pressed={arranging ? selected===project.id : undefined}
      data-spotlight={project.spotlight || undefined}
      onDragStart={e=>{e.dataTransfer.setData('application/x-apex-project',project.id);e.dataTransfer.effectAllowed='move'}}
      onDragOver={e=>{if(arranging&&e.dataTransfer.types.includes('application/x-apex-project'))e.preventDefault()}}
      onDrop={e=>{if(arranging){e.preventDefault();swap?.(e.dataTransfer.getData('application/x-apex-project'),project.id)}}}
      onClick={e => e.shiftKey&&focused&&spotlight?spotlight(project.id):open(project)}
      onPointerEnter={() => {
        hover(project.id)
      }}
      onPointerLeave={() => {
        hover(null)
      }}
    >
      <span>
        <strong>{project.name}</strong>
        {focused && project.cue && <small>{project.cue.split('\n')[0]}</small>}
      </span>
    </button>
  ))
}
