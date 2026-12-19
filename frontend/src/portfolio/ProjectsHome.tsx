import { useId, useLayoutEffect, useMemo, useRef, useState, type SubmitEvent } from 'react'

import { ApexLogo } from '../components/ApexLogo'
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

export function ProjectsHome({ onOpen, returnPosition, linkPolicy, onHomeReady }: {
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

  function open(entry: ActivityEntry, trigger: string, repairId?: string) {
    if (!snapshot || blocked) return
    onOpen(entry, snapshot.mode, {
      mode: snapshot.mode, trigger, undo: currentUndo,
      drawer: showing ? drawer : null,
      top: header.current?.closest('.projects-shell')?.scrollTop ?? 0,
      deck: deck.current?.scrollLeft ?? 0, more: more.current?.scrollLeft ?? 0, drawerTop: body.current?.scrollTop ?? 0,
    }, repairId)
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
    return <li key={project.id}
      {...(surface === 'star' || surface === 'more' ? drag.dropZone(rank) : {})} className={surface === 'star' ? 'orbit-star' : undefined}>
      <OrbitProject project={project} mode={snapshot.mode} rank={rank} shortlist={shortlist}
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
    </li>
  }

  const query = drawer?.query.trim().toLocaleLowerCase() ?? ''
  const groups = [
    { title: 'In focus', members: shortlist }, { title: 'On deck', members: onDeck }, { title: 'Paused projects', members: paused },
  ].map(({ title, members }) => ({ title, members: members.filter(({ name }) => name.toLocaleLowerCase().includes(query)) }))

  return <>
    <header ref={header} className="projects-header">
      <div>
        <h1 id="projects-heading" tabIndex={-1}>Projects</h1>
        {mode === 'sandbox' && <p>Sandbox data</p>}
        {mode === 'demo' && <p>Synthetic demo data. Changes reset when the backend restarts.</p>}
      </div>
      {snapshot && <nav className="projects-actions" aria-label="Project views">
        {!!projects.length && <button type="button" id="projects-all" aria-haspopup="dialog"
          onClick={() => setDrawer({ trigger: 'projects-all', query: '', mode: snapshot.mode })}>All projects</button>}
        {(['resume', 'timeline', 'manage'] as const).map((kind) => <button key={kind} id={`projects-${kind}`}
          type="button" aria-disabled={blocked} onClick={(event) => open({ kind }, event.currentTarget.id)}>
          {kind === 'manage' ? 'Manage projects' : kind === 'resume' ? 'Resume' : 'Timeline'}</button>)}
      </nav>}
    </header>
    {!showing && feedback}
    {drag.message && <p className="orbit-preview" data-above={drag.above} role="status">{drag.message}</p>}
    {snapshot && <>
      <section className="orbit-field" aria-labelledby="orbit-heading">
        <h2 id="orbit-heading" {...drag.dropZone('enter')}>In focus</h2>
        <span className="orbit-core" aria-hidden="true"><ApexLogo status="idle" /></span>
        {shortlist.length ? <ol className="orbit-stars">{shortlist.slice(0, 3).map((project) => item(project, 'star'))}</ol> :
          projects.length ? <button className="orbit-empty" {...drag.dropZone('enter')} type="button" id="projects-choose" aria-haspopup="dialog"
            onClick={() => setDrawer({ trigger: 'projects-choose', query: '', mode: snapshot.mode })}>Choose a project</button> :
            <button className="orbit-empty" type="button" id="projects-enroll" aria-disabled={blocked}
              onClick={() => open({ kind: 'manage' }, 'projects-enroll')}>Enroll your first project</button>}
      </section>
      {shortlist.length > 3 && <section aria-label="More in focus">
        <h2>More in focus</h2>
        <ol className="orbit-more" start={4} ref={more}>{shortlist.slice(3).map((project) => item(project, 'more'))}</ol>
      </section>}
      {(!!onDeck.length || drag.showDeck) && <section aria-label="On deck" {...drag.dropZone('deck')}>
        <h2>On deck</h2>
        <ul className="orbit-deck" ref={deck}>{onDeck.map((project) => item(project, 'deck'))}</ul>
      </section>}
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
          <label>Search projects<input type="search" value={drawer.query}
            onChange={(event) => setDrawer({ ...drawer, query: event.currentTarget.value })} /></label>
          {groups.every(({ members }) => !members.length) && <p role="status">No matching projects.</p>}
          {groups.map(({ title, members }) => members.length > 0 && <section key={title} aria-label={title} className="projects-group">
            <h3>{title}</h3>
            <ul className="projects-list">{members.map((project) => item(project, 'drawer'))}</ul>
          </section>)}
          <button type="button" id="drawer-manage" aria-disabled={blocked}
            onClick={() => open({ kind: 'manage' }, 'drawer-manage')}>Manage projects</button>
        </>}
      </div>
    </dialog>}
  </>
}

function OrbitProject({ project, mode, blocked, rank, shortlist, revision, handle, onOpen, onSave, repositoryLinks, linkPolicy, surface, onOptions, expanded }: {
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

  const title = (
    <h3><button type="button" id={headingId} className={editing ? 'projects-title' : 'orbit-open'}
      aria-disabled={blocked} {...(!editing && handle)} onClick={() => open()}>
      {surface === 'star' && <span className="orbit-light" aria-hidden="true">
        <span className="hoverHalo" data-status={waiting ? 'waiting' : start ? 'start' : 'neutral'} />
      </span>}
      <span className="orbit-name">{name}</span>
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
          onClick={() => onOptions(headingId)}>Options</button>
      </div>
      {expanded && contents}
    </> : <>{title}{contents}</>}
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
