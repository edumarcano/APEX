import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react'

import { ExternalAnchor } from '../components/ExternalAnchor'
import { safeExternalUrl } from '../lib/externalLinks'
import { sameRepositoryLink } from './data'
import type { DeskLibrary } from './DeskLibrary'
import { IssueAction } from './IssueAction'
import { useLynx } from './lynxContext'
import { parseNotion } from './notion'
import { PinComposer } from './PinComposer'
import { LocalTime } from './PortfolioTime'
import type { DeskProps } from './ProjectDesk'
import { parseProjectReferences, projectChoiceUrls } from './projectChoices'
import type { ProjectLibraryRow } from './projectLibrary'
import { ReferenceAction } from './ReferenceAction'
import { useProjectPins } from './useProjectPins'
import { useProjectSnapshot } from './useProjectSnapshot'
import './projectInspector.css'

export type ProjectInspectorProps = Omit<DeskProps, 'workspace' | 'onCollection' | 'searchRequest'> & Pick<ComponentProps<typeof DeskLibrary>, 'busy' | 'onPlace' | 'onStart'> & {
  row: ProjectLibraryRow
  version: string
  onRefresh?: () => void
  onDenied?: () => void
  releaseUrl?: string | null
}

export function InspectorNavigation({ focusRef, onBack, onClose, onPrevious, onNext }: {
  focusRef: React.Ref<HTMLButtonElement>
  onBack?: () => void
  onClose: () => void
  onPrevious?: () => void
  onNext?: () => void
}) {
  return <nav className="inspector-navigation" aria-label="Inspection">
    {onBack
      ? <button type="button" className="hud-button hud-ghost" ref={focusRef} onClick={onBack}><span aria-hidden="true">&larr;</span> Back</button>
      : <>
        <button type="button" className="hud-button hud-ghost" aria-label="Previous" disabled={!onPrevious} onClick={onPrevious}>&larr; Prev</button>
        <button type="button" className="hud-button hud-ghost" disabled={!onNext} onClick={onNext}>Next <span aria-hidden="true">&rarr;</span></button>
      </>}
    <button type="button" className="hud-button hud-ghost" ref={onBack ? undefined : focusRef}
      aria-label="Close inspector" onClick={onClose}>&times;</button>
  </nav>
}

const kinds = { issue: 'Issue', pull_request: 'Pull request', release: 'Release' }

function currentRepository({ row, linkPolicy, mode }: ProjectInspectorProps) {
  const repo = row.repository
  if (!repo || !sameRepositoryLink(linkPolicy.repositoryLinksByMode[mode]?.[repo.id], repo.link) ||
      repo.link.url !== 'https://github.com/' + repo.full_name ||
      !/^[\w-]{1,39}\/[\w.-]{1,100}$/.test(repo.full_name) || /\/\.{1,2}$/.test(repo.full_name)) return null
  return repo
}

function FocusActions({ projectId, row, busy, onPlace, onStart }: ProjectInspectorProps) {
  const { open } = useLynx()
  const { kind, id } = row.key
  if (kind === 'notion') return null
  const ask = <button type="button" className="hud-button projects-lynx"
    onClick={() => open({ project_id: projectId, item_kind: kind, item_id: id })}>Ask Lynx</button>
  if (row.state === 'done') return <><p>Reopen this pin before adding it to focus.</p>{ask}</>
  const source = row.reference_id ? { kind: 'reference' as const, id: row.reference_id } : { kind, id }
  return <div className="projects-actions">
    <button className="hud-button hud-primary" disabled={busy} onClick={() => onPlace(source)}>{row.in_focus ? 'Locate on Desk' : 'Add to focus'}</button>
    {row.start_here
      ? <button disabled={busy} onClick={() => onStart(null)}>Clear Start here</button>
      : <button disabled={busy} onClick={() => onPlace(source, 'start_here')}>Set as Start here</button>}
    {row.waiting ? <span>Waiting</span>
      : <button disabled={busy} onClick={() => onPlace(source, 'waiting')}>Set as Waiting</button>}
    {ask}
  </div>
}

function Unavailable({ row, busy, onLibrary }: ProjectInspectorProps) {
  return <div className="projects-actions">Source unavailable
    {row.reference_id && <button disabled={busy} onClick={() => onLibrary(row.reference_id!)}>Repair source</button>}
  </div>
}

function SavedSource(props: ProjectInspectorProps) {
  const { row, mode, projectId, busy, onLibrary } = props
  const read = useProjectSnapshot(projectChoiceUrls(projectId).references, mode,
    value => parseProjectReferences(value, projectId, mode, props.linkPolicy))
  if (read.pending) return <p role="status">Loading reference…</p>
  if (read.problem) return <p role="alert">Could not confirm this reference. <button onClick={() => read.reload()}>Retry</button></p>
  const ref = read.snapshot?.references.find(item => item.id === row.key.id)
  if (!ref?.available || ref.id !== row.reference_id || (row.source === 'documents'
    ? ref.source.kind !== 'local_file'
    : ref.source.kind !== 'link' || (row.source === 'threads' ? ref.url !== null : !safeExternalUrl(ref.url)))) {
    return <Unavailable {...props} />
  }
  return <>
    <small>{row.source === 'documents' ? 'Document' : row.source === 'threads' ? 'Thread' : 'Link'} · Saved</small>
    {row.source === 'documents' && <h3>{ref.title}</h3>}
    <div className="projects-actions">
      <ReferenceAction reference={ref} mode={mode} blocked={busy} onPin={() => {}} onRelink={() => onLibrary(ref.id)} />
    </div>
    <FocusActions {...props} />
  </>
}

function PendingNote({ projectId, mode, row, onSearch, search, onLibrary, busy, onDenied }: ProjectInspectorProps) {
  const read = useProjectSnapshot(projectChoiceUrls(projectId).notion, mode, parseNotion)
  const note = read.snapshot?.notes.find(note => note.id === row.key.id && note.version === row.review_version)
  const missing = !!read.snapshot && !note
  useLayoutEffect(() => {
    if (missing) onDenied?.()
  }, [missing, onDenied])
  if (read.pending) return <p role="status">Checking saved note…</p>
  if (read.problem) return <p role="alert">Could not confirm this note. <button onClick={() => read.reload()}>Retry</button></p>
  if (!note) return <p role="status">Note unavailable</p>
  return <>
    <small>Notion · Review</small>
    <h3>{note.title}</h3>
    <p>{note.preview}</p>
    <div className="projects-actions">
      <ExternalAnchor href={note.url} target="_blank" rel="noreferrer">Open in Notion</ExternalAnchor>
      <button disabled={busy} onClick={() => {
        onSearch({ ...search, section: 'notion', queries: { saved: '', ...search?.queries, notion: '' } })
        onLibrary()
      }}>Review in Library</button>
    </div>
  </>
}

function AnchorCapture({ projectId, mode, row, drafts, version, onMarker, onRefresh }: ProjectInspectorProps) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [editing, setEditing] = useState(false)
  const pins = useProjectPins({
    projectId, mode, visible: false, readVersion: version, onMarker,
    onSaved: () => onRefresh?.(), onPinObserved: () => {}, onResumeChanged: () => {},
  })
  return <>
    <button ref={trigger} aria-expanded={editing} onClick={() => setEditing(!editing)}>Add private pin</button>
    {editing && <PinComposer itemId={row.key.id} drafts={drafts} pins={pins} focusRequest={1}
      onCancel={() => { setEditing(false); trigger.current?.focus() }} />}
  </>
}

function GithubSource(props: ProjectInspectorProps) {
  const { row, projectId, mode, busy } = props
  const repository = currentRepository(props)
  const { item_kind: kind, number_label: label } = row
  if (!repository || !kind || (kind !== 'release' && (!label || !/^#[1-9]\d{0,18}$/.test(label) ||
      BigInt(label.slice(1)) >= 2n ** 63n || (row.number !== null && label !== '#' + row.number)))) {
    return <Unavailable {...props} />
  }
  const path = kind === 'release' ? 'releases' : (kind === 'issue' ? 'issues/' : 'pull/') + label?.slice(1)
  const exactRelease = kind === 'release' && props.releaseUrl?.startsWith(repository.link.url + '/releases/tag/') &&
    safeExternalUrl(props.releaseUrl)
  const url = exactRelease ? props.releaseUrl! : repository.link.url + '/' + path
  return <>
    <small>GitHub · {repository.full_name} · {kinds[kind]} {label} · {row.draft && 'Draft · '}{row.state}</small>
    <h3>{row.title}</h3>
    {row.updated_at && <small>{row.time_kind} <LocalTime value={row.updated_at} /></small>}
    <div className="projects-actions">
      <ExternalAnchor className="inspector-github" href={url} target="_blank" rel="noreferrer">
        {kind === 'release' && !exactRelease ? 'Browse repository releases' : 'Open in GitHub'} <span aria-hidden="true">&nearr;</span>
      </ExternalAnchor>
      {kind === 'issue' && <IssueAction inline blocked={busy} title={row.title}
        source={{ projectId, mode, itemId: row.key.id, repository, url }} />}
    </div>
    <FocusActions {...props} />
    <AnchorCapture {...props} />
  </>
}

export function ProjectInspector(props: ProjectInspectorProps) {
  const { projectId, mode, row, version } = props
  const identity = JSON.stringify([mode, projectId, row.key])
  return <article className="project-inspector" key={identity}>
    {!row.available ? <Unavailable {...props} />
      : row.source === 'github' ? <GithubSource {...props} />
      : row.source === 'notion' ? <PendingNote key={JSON.stringify([version, row.review_version])} {...props} />
      : row.source === 'pins' ? <>
        <small>Private pin · {row.state === 'next_up' ? 'Next up' : row.state === 'done' ? 'Done' : 'Note'}</small>
        <p className="portfolio-pin-text">{row.title}</p>
        {row.anchor_title && currentRepository(props) && <small>{row.anchor_title}</small>}
        <FocusActions {...props} />
      </> : <SavedSource key={version} {...props} />}
  </article>
}
