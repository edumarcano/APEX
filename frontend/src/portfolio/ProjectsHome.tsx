import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type SubmitEvent } from 'react'

import { DeferredPresentation } from '../components/DeferredPresentation'
import type { ActivityEntry } from './PortfolioActivity'
import {
  guardReferenceLink, parseProjectReferences, parseProjectsHome, projectChoiceUrls, projectsHomeUrl, projectWrite,
  referenceRepositoryLinks, type ProjectChoice, type ProjectHomeEntry, type ProjectsHome as HomeSnapshot, type ReferenceLinkPolicy,
} from './projectChoices'
import { ReferenceAction } from './ReferenceAction'
import type { Portfolio, RepositoryLinks } from './types'
import { useProjectSnapshot, useRefreshReferenceLinks } from './useProjectSnapshot'

const noLinks: RepositoryLinks = {}
const loadBriefing = () => import('./ProjectBriefing')

export type OpenProjectView = (entry: ActivityEntry, mode: Portfolio['mode'], trigger: string, repairId?: string) => void

type RowProps = {
  project: ProjectHomeEntry
  mode: Portfolio['mode']
  blocked: boolean
  isTop: boolean
  isBottom: boolean
  onOpen: OpenProjectView
  onBrief: (trigger: HTMLButtonElement) => void
  onSave: (id: string, choice: ProjectChoice, focusId?: string) => Promise<boolean>
  repositoryLinks: RepositoryLinks
  linkPolicy?: ReferenceLinkPolicy
}

export function ProjectsHome({ onOpen, returnFocus, linkPolicy, onHomeReady }: {
  onOpen: OpenProjectView; returnFocus?: string; linkPolicy?: ReferenceLinkPolicy; onHomeReady?: (home: HomeSnapshot) => void
}) {
  const home = useProjectSnapshot(projectsHomeUrl, undefined, (value) => {
    const result = parseProjectsHome(value)
    linkPolicy?.recordRepositoryLinks(result.mode, referenceRepositoryLinks(
      result.projects.flatMap(({ start_here, waiting_reference }) => [start_here, waiting_reference]),
    ))
    return result
  })
  const focusTarget = useRef(returnFocus)
  const [brief, setBrief] = useState<{ project: ProjectHomeEntry; trigger: HTMLButtonElement } | null>(null)
  function closeBrief() {
    setBrief(null)
    brief?.trigger.focus()
  }
  const { snapshot, problem, pending } = home
  const mode = snapshot?.mode
  const links = mode ? linkPolicy?.repositoryLinksByMode[mode] ?? noLinks : noLinks
  const referenced = useMemo(() =>
    snapshot?.projects.flatMap(({ start_here, waiting_reference }) => [start_here, waiting_reference]) ?? [], [snapshot])
  useRefreshReferenceLinks(mode, referenced, links, home)
  useEffect(() => {
    if (snapshot) onHomeReady?.(snapshot)
  }, [snapshot, onHomeReady])
  const blocked = pending || (problem !== null && problem !== 'invalid')
  const projects = snapshot?.projects ?? []
  const shortlist = projects.filter((project) => project.focus === 'active' && project.shortlist_position !== null)
    .sort((left, right) => (left.shortlist_position ?? 0) - (right.shortlist_position ?? 0))

  useLayoutEffect(() => {
    if (!pending && focusTarget.current) {
      const target = document.getElementById(focusTarget.current) ?? document.getElementById('projects-heading')
      focusTarget.current = undefined
      target?.focus()
    }
  }, [pending, snapshot])

  async function save(id: string, choice: ProjectChoice, focusId?: string) {
    if (!snapshot || blocked) return false
    const saved = await home.save(projectChoiceUrls(id).choices, projectWrite('PATCH', {
      ...choice, expected_revision: snapshot.revision,
    }), snapshot.mode)
    if (focusId) focusTarget.current = saved ? focusId : 'projects-reload'
    return saved
  }

  function renderGroup(title: string, members: ProjectHomeEntry[], empty?: string) {
    if (!snapshot || (!members.length && !empty)) return null
    const List = title === 'In focus' ? 'ol' : 'ul'
    return <section className="projects-group" aria-label={title}>
      <h2>{title}</h2>
      {members.length ? <List className="projects-list">{members.map((project, index) => <li key={project.id}>
        <ProjectRow project={project} mode={snapshot.mode} onOpen={onOpen} onSave={save} blocked={blocked}
          onBrief={trigger => setBrief({ project, trigger })}
          repositoryLinks={links} linkPolicy={linkPolicy} isTop={index === 0} isBottom={index === members.length - 1} />
      </li>)}</List> : <p>{empty}</p>}
    </section>
  }

  return <>
    <header className="projects-header">
      <div>
        <h1 id="projects-heading" tabIndex={-1}>Projects</h1>
        {snapshot?.mode === 'sandbox' && <p>Sandbox data</p>}
        {snapshot?.mode === 'demo' && <p>Synthetic demo data. Changes reset when the backend restarts.</p>}
      </div>
      {snapshot && <nav className="projects-actions" aria-label="Project views">
        {(['resume', 'timeline', 'manage'] as const).map((kind) => <button key={kind} id={`projects-${kind}`}
          type="button" aria-disabled={blocked} onClick={(event) => {
            if (!blocked) onOpen({ kind }, snapshot.mode, event.currentTarget.id)
          }}>{kind === 'manage' ? 'Manage projects' : kind === 'resume' ? 'Resume' : 'Timeline'}</button>)}
      </nav>}
    </header>
    {pending && <p role="status">{snapshot ? 'Updating project choices…' : 'Loading projects…'}</p>}
    {problem && <div className="projects-feedback">
      <p role="alert">{problem === 'mode' ? 'The Portfolio mode changed.' : problem === 'stale' || problem === 'missing'
        ? 'Projects changed since this view was loaded.' : problem === 'invalid'
          ? 'Check the project choices and try again.' : 'APEX could not confirm the current project choices.'}</p>
      {problem !== 'invalid' && <button id="projects-reload" type="button" onClick={() => {
        focusTarget.current = 'projects-heading'
        home.reload()
      }}>Reload projects</button>}
    </div>}
    {snapshot && (projects.length ? <>
      {renderGroup('In focus', shortlist, 'Bring a tracked project into focus to start your list.')}
      {renderGroup('Other tracked projects', projects.filter((project) => project.focus === 'active' && project.shortlist_position === null))}
      {renderGroup('Paused projects', projects.filter((project) => project.focus === 'paused'))}
    </> : <p>Enroll your first project in Manage projects.</p>)}
    {brief && mode && projects.includes(brief.project) && <DeferredPresentation load={loadBriefing}
      componentProps={{ project: brief.project, mode, close: closeBrief, reload: () => {
        setBrief(null)
        focusTarget.current = 'projects-heading'
        home.reload()
      } }}
      fallback={<p role="status">Opening briefing… <button onClick={closeBrief}>Cancel</button></p>}
      renderError={retry => <p role="alert">Could not open briefing. <button onClick={retry}>Retry</button>
        <button onClick={closeBrief}>Close</button></p>} />}
  </>
}

function ProjectRow({ project, mode, blocked, isTop, isBottom, onOpen, onBrief, onSave, repositoryLinks, linkPolicy }: RowProps) {
  const [editingWait, setEditingWait] = useState(false)
  const { id, name, focus, shortlist_position: position, start_here: start, next_up: next, waiting, waiting_reference: waitRef } = project
  const headingId = `project-row-${id}`
  const waitButton = `project-wait-${id}`
  const paused = focus === 'paused'
  const shortlisted = position !== null

  function open(pinId?: string, repairId?: string, trigger = headingId) {
    if (!blocked) onOpen({ kind: 'project', projectId: id, name, pinRequest: pinId ? { id: pinId } : undefined }, mode, trigger, repairId)
  }

  function referenceAction(reference: NonNullable<ProjectHomeEntry['start_here']>, context: 'start' | 'waiting') {
    const actionId = `project-${context}-source-${id}`
    return <ReferenceAction key={JSON.stringify([mode, reference.source])} reference={guardReferenceLink(reference, repositoryLinks)}
      mode={mode} blocked={blocked} actionId={actionId} onPin={(pinId) => open(pinId, undefined, actionId)}
      onRepair={() => open(undefined, reference.id, actionId)} onRelink={() => open(undefined, reference.id, actionId)} />
  }

  function choiceButton(label: string, action: ProjectChoice, disabled = false, actionId?: string) {
    return <button id={actionId} type="button" aria-disabled={blocked || disabled} onClick={() => {
      if (!blocked && !disabled) void onSave(id, action, actionId ?? headingId)
    }}>{label}</button>
  }

  return <article className="projects-card hud-glass" aria-labelledby={headingId}>
    <div className="projects-row-heading">
      <h3><button type="button" id={headingId} className="projects-title" aria-disabled={blocked} onClick={() => open()}>{name}</button></h3>
    </div>
    {start ? <div className="projects-context"><strong>Start here</strong>{referenceAction(start, 'start')}</div> :
      next && <div className="projects-context"><strong>Next up</strong>
        <button className="projects-next" type="button" aria-disabled={blocked} onClick={() => open(next.id, undefined, `project-next-${id}`)}
          id={`project-next-${id}`}>{next.text}</button>
      </div>}
    {waiting && <div className="projects-context projects-waiting"><strong>Waiting</strong>
      {waiting.reason && <span>{waiting.reason}</span>}
      {waitRef && referenceAction(waitRef, 'waiting')}
    </div>}
    <div className="projects-actions">
      <button type="button" aria-haspopup="dialog" disabled={blocked} onClick={event => onBrief(event.currentTarget)}>Brief me</button>
      {choiceButton(shortlisted ? 'Leave focus' : 'Bring into focus', { action: shortlisted ? 'leave' : 'enter' })}
      {!paused && shortlisted && <>
        {choiceButton('Move up', { action: 'move_up' }, isTop, `project-up-${id}`)}
        {choiceButton('Move down', { action: 'move_down' }, isBottom, `project-down-${id}`)}
      </>}
      {choiceButton(paused ? 'Resume project' : 'Pause project', { action: 'focus', focus: paused ? 'active' : 'paused' })}
      <button id={waitButton} type="button" aria-expanded={editingWait} aria-disabled={blocked}
        onClick={() => { if (!blocked) setEditingWait((open) => !open) }}>{waiting ? 'Edit waiting' : 'Set waiting'}</button>
      {waiting && choiceButton('Clear waiting', { action: 'waiting', waiting: null })}
    </div>
    {editingWait && <WaitEditor project={project} mode={mode} blocked={blocked} linkPolicy={linkPolicy} onClose={() => {
      setEditingWait(false)
      document.getElementById(waitButton)?.focus()
    }} onSave={async (choice) => {
      const saved = await onSave(id, choice, waitButton)
      if (saved) setEditingWait(false)
    }} />}
  </article>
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
