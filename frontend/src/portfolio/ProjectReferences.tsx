import { useId, useLayoutEffect, useRef, useState, type ReactNode, type SubmitEvent } from 'react'

import { loadDesktopPlatform } from '../platform'
import type { DesktopFileSource } from '../platform/contracts'
import { isNativeDesktop } from '../platform/services'
import {
  guardReferenceLink, parseProjectReferences, projectChoiceUrls, projectWrite,
  type ProjectChoice, type ProjectReference, type ReferenceLinkPolicy, type ReferenceSource,
} from './projectChoices'
import { isPin } from './data'
import { pinUrl } from './requests'
import { LibraryCandidates } from './LibraryCandidates'
import { managementEscape } from './managementEscape'
import { ReferenceAction } from './ReferenceAction'
import { ProjectNotion } from './ProjectNotion'
import type { Portfolio, RepositoryLinks } from './types'
import { useProjectSnapshot, useRefreshReferenceLinks } from './useProjectSnapshot'

// Saved references carry the pin identity but no status. Check only visible rows.
function ActivePinActions({ id, mode, projectId, children }: {
  id: string; mode: Portfolio['mode']; projectId: string; children: ReactNode
}) {
  const pin = useProjectSnapshot(pinUrl(id), mode, value => {
    if (!isPin(value) || value.id !== id || value.project_id !== projectId) throw new Error('Invalid saved pin')
    return value.status
  })
  if (pin.problem) return <button type="button" onClick={() => pin.reload()}>Retry pin status</button>
  if (pin.pending) return null
  return pin.snapshot === 'done' ? <span>Reopen this pin in Library before placing it.</span> : children
}

const noLinks: RepositoryLinks = {}
const noReferences: ProjectReference[] = []

const pageSize = 10
const groups = ['Files', 'Links', 'Threads', 'GitHub', 'Saved pins'] as const
type Group = typeof groups[number]

function groupFor({ source, url }: ProjectReference): Group {
  switch (source.kind) {
    case 'local_file': return 'Files'
    case 'pin': return 'Saved pins'
    case 'github': return 'GitHub'
    case 'link': return url ? 'Links' : 'Threads'
  }
}

function contextFor({ available, source, url }: ProjectReference) {
  if (!available) return ''
  if (source.kind === 'link' && !url) return /^([a-z][a-z0-9+.-]*):/i.exec(source.locator)?.[1] ?? ''
  if (!url || !URL.canParse(url)) return ''
  const { hostname, pathname } = new URL(url)
  if (source.kind === 'github') {
    const item = /^\/([^/]+\/[^/]+)\/(issues|pull)\/(\d+)/.exec(pathname)
    if (item) return `${item[1]} ${item[2] === 'pull' ? 'PR' : 'issue'} #${item[3]}`
  }
  return hostname
}

export type ReferenceDraft = {
  id: string
  original?: string
  kind: Exclude<ReferenceSource['kind'], 'local_file'>
  title: string
  locator: string
  collapsed: boolean
}

function referenceIdentity(target?: ProjectReference) {
  return target && JSON.stringify([target.source, target.title, target.available])
}

type AttachmentDraft = { source: DesktopFileSource; target?: ProjectReference }

export function ProjectReferences({ projectId, mode, repairId, onPin, onBack, linkPolicy, library }: {
  projectId: string; mode: Portfolio['mode']; repairId?: string
  onPin: (id: string) => void; onBack: () => void
  linkPolicy: ReferenceLinkPolicy
  library?: {
    query: string
    revision?: number
    referenceDraft?: ReferenceDraft
    onDraft?: (draft?: ReferenceDraft) => void
    busy: boolean
    onRefresh: () => void
    onEditing?: (editing: boolean) => void
    onStart: (reference: ProjectReference | null) => void
    placement: (reference: ProjectReference, disabled: boolean) => ReactNode
  }
}) {
  const urls = projectChoiceUrls(projectId)
  const refs = useProjectSnapshot(urls.references, mode, (value) => parseProjectReferences(value, projectId, mode, linkPolicy))
  const [page, setPage] = useState({ query: '', index: 0 })
  const [managing, setManaging] = useState<string | null>(null)
  const [editor, setEditor] = useState<string | null>(null)
  const [repairTarget, setRepairTarget] = useState(repairId)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [fileBusy, setFileBusy] = useState(false)
  const [keeping, setKeeping] = useState(false)
  const [fileProblem, setFileProblem] = useState<string | null>(null)
  const [draft, setDraft] = useState<AttachmentDraft | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const focusRequest = useRef(false)
  const fileOperation = useRef<AbortController | null>(null)
  const relinkFocus = useRef<HTMLButtonElement>(null)
  const { snapshot, pending, problem } = refs
  const links = linkPolicy.repositoryLinksByMode[mode] ?? noLinks
  const desktop = isNativeDesktop()
  useRefreshReferenceLinks(mode, snapshot?.references ?? noReferences, links, { ...refs, pending: pending || keeping })
  const blocked = !!library?.busy || keeping || fileBusy || pending || (problem !== null && problem !== 'invalid')
  const restored = library?.referenceDraft
  const editingId = restored?.id ?? editor ?? repairTarget
  const editing = snapshot?.references.find(({ id }) => id === editingId)
  const target = editing && guardReferenceLink(editing, links)
  const initialRelink = desktop && target?.id === repairTarget && target?.source.kind === 'local_file'
  const staleDraft = !!restored && restored.original !== referenceIdentity(target)
  const differentRevision = snapshot && library?.revision !== undefined && snapshot.revision !== library.revision
  const showEditor = !!restored || editor === 'new' || (target !== undefined && !initialRelink)
  const savedDraft = draft && snapshot?.references.find(({ id }) => id === (draft.target?.id ?? draft.source.binding_id))
  const draftConfirmed = draft && savedDraft?.source.kind === 'local_file' &&
    savedDraft.source.binding_id === draft.source.binding_id
  const canRetry = draft && (draft.target
    ? savedDraft?.title === draft.target.title && savedDraft?.source.kind === 'local_file' &&
      draft.target.source.kind === 'local_file' && savedDraft.source.binding_id === draft.target.source.binding_id
    : !savedDraft)

  const query = library?.query.trim().toLowerCase() ?? ''
  const counts = new Map<string, number>()
  const rows = (snapshot?.references ?? []).map(item => {
    const guarded = guardReferenceLink(item, links)
    const reference = library && !guarded.available ? { ...guarded, title: 'Unavailable reference' } : guarded
    const name = reference.title.toLowerCase()
    const ordinal = (counts.get(name) ?? 0) + 1
    counts.set(name, ordinal)
    return { reference, group: groupFor(reference), context: contextFor(reference), name, ordinal }
  })
  const activeId = confirm ?? editingId
  const visible = groups.flatMap(group => rows.filter(row => row.group === group &&
    (!query || row.reference.id === activeId || row.name.includes(query) || row.context.toLowerCase().includes(query))))
  const activeIndex = visible.findIndex(row => row.reference.id === activeId)
  const last = Math.max(0, Math.ceil(visible.length / pageSize) - 1)
  const index = activeIndex >= 0 ? Math.floor(activeIndex / pageSize) : query === page.query ? Math.min(page.index, last) : 0
  const displayed = library ? visible.slice(index * pageSize, (index + 1) * pageSize) : visible
  if (page.query !== query) setPage({ query, index: 0 })
  if (draftConfirmed) setDraft(null)

  const onEditing = library?.onEditing
  const editingSource = showEditor || !!draft || fileBusy
  useLayoutEffect(() => {
    onEditing?.(editingSource)
    return () => onEditing?.(false)
  }, [onEditing, editingSource])
  useLayoutEffect(() => () => fileOperation.current?.abort(), [])

  useLayoutEffect(() => {
    if (initialRelink) relinkFocus.current?.focus()
  }, [initialRelink])

  useLayoutEffect(() => {
    if (!pending && focusRequest.current) {
      focusRequest.current = false
      heading.current?.focus()
    }
  }, [pending, snapshot, editor, confirm])

  function changePage(index: number) {
    setRepairTarget(undefined)
    setPage({ query, index })
    heading.current?.focus()
  }

  function closeEditor() {
    focusRequest.current = true
    library?.onDraft?.()
    setEditor(null)
    setRepairTarget(undefined)
  }

  function save(url: string, init: RequestInit) {
    // Leaving Library can cancel the response after the server committed.
    return refs.save(url, init, mode, { onWriteSettled: library?.onRefresh })
  }

  function selectStartHere(referenceId: string | null) {
    if (!snapshot || blocked || fileOperation.current) return
    const choice: ProjectChoice = { action: 'start_here', reference_id: referenceId }
    void save(urls.choices, projectWrite('PATCH', { ...choice, expected_revision: snapshot.revision }))
  }

  async function saveSource(source: ReferenceSource, title: string | undefined) {
    if (!snapshot || blocked || fileOperation.current) return
    if (staleDraft) return
    const saved = await save(target ? urls.reference(target.id) : urls.references, projectWrite(target ? 'PUT' : 'POST', {
      source, title, expected_revision: snapshot.revision,
    }))
    if (saved) closeEditor()
  }

  async function remove(id: string) {
    if (!snapshot || blocked || fileOperation.current) return
    focusRequest.current = true
    if (await save(`${urls.reference(id)}?expected_revision=${snapshot.revision}`, { method: 'DELETE' })) setConfirm(null)
  }

  async function saveAttachment(selection: AttachmentDraft, revision: number, signal: AbortSignal) {
    const { target, source } = selection
    const saved = await save(target ? urls.reference(target.id) : urls.references, projectWrite(target ? 'PUT' : 'POST', {
      source, expected_revision: revision,
    }))
    if (saved && !signal.aborted) {
      setDraft(null)
      focusRequest.current = true
    }
  }

  async function attach(target?: ProjectReference, retry?: AttachmentDraft) {
    if (!snapshot || blocked || fileOperation.current) return
    const controller = new AbortController()
    fileOperation.current = controller
    setFileBusy(true)
    setFileProblem(null)
    try {
      const source = retry?.source ?? await (await loadDesktopPlatform()).pickProjectFile({
        projectId, mode, referenceId: target?.id, expectedRevision: snapshot.revision,
      })
      if (controller.signal.aborted || !source) return
      const selection = retry ?? { source, target }
      setDraft(selection)
      await saveAttachment(selection, snapshot.revision, controller.signal)
    } catch (error) {
      if (!controller.signal.aborted) {
        setFileProblem(error === 'stale' ? 'Projects changed while choosing the file. Choose it again after reloading.' :
          error === 'oversized' ? 'Choose a file no larger than 512 KiB.' :
            error === 'unsupported' ? 'Choose a regular UTF-8 Markdown or text file on a local drive.' :
              'APEX could not prepare the file. Try choosing it again.')
        if (error === 'stale') refs.reload(true)
      }
    } finally {
      if (!controller.signal.aborted) {
        fileOperation.current = null
        setFileBusy(false)
      }
    }
  }

  return <section className="projects-card projects-reference-panel hud-glass" aria-labelledby="project-references-heading"
    onKeyDown={event => {
      if (!library || !managementEscape(event)) return
      if (confirm) setConfirm(null)
      else if (managing && !showEditor) setManaging(null)
      else return
      event.stopPropagation()
      event.preventDefault()
      heading.current?.focus()
    }}>
    <h2 ref={heading} id="project-references-heading" tabIndex={-1}>Saved references</h2>
    {pending && <p role="status">{snapshot ? 'Updating saved references…' : 'Loading saved references…'}</p>}
    {problem && <>
      <p role="alert">{problem === 'mode' ? 'The Portfolio mode changed.' : problem === 'stale'
        ? 'Project choices changed since this view was loaded.' : problem === 'missing'
          ? 'The project or selected source is no longer available.' : problem === 'invalid'
            ? draft ? 'The attachment could not be saved. Reload references to check the saved state.'
              : 'Enter a valid HTTP(S) link or supported thread locator.' : 'APEX could not confirm the current saved references.'}</p>
      {(problem !== 'invalid' || draft) && <button type="button" onClick={problem === 'mode' || (!snapshot && problem === 'missing') ? onBack : () => refs.reload()}>
        {problem === 'mode' || (!snapshot && problem === 'missing') ? 'Reload projects' : 'Reload references'}</button>}
    </>}
    {differentRevision && !pending && !library?.busy && !problem && <p role="alert">
      Project choices changed. Reload before assigning a role or placing a reference.
      <button type="button" onClick={() => {
        setConfirm(null)
        refs.reload()
        library?.onRefresh()
      }}>Reload Desk and references</button>
    </p>}
    {fileProblem && <p role="alert">{fileProblem}</p>}
    {draft && !draftConfirmed && <div className="projects-actions">
      <span role="status">{fileBusy ? 'Saving' : 'Selected file'} {draft.source.filename}</span>
      {!fileBusy && snapshot && !pending && !problem && <>
        {canRetry
          ? <button type="button" onClick={() => void attach(draft.target, draft)}>Retry attachment</button>
          : <span>The saved reference changed. Choose the file again to relink it.</span>}
        <button type="button" onClick={() => setDraft(null)}>Clear selection</button>
      </>}
    </div>}
    {snapshot && <>
      {library && !desktop && <p>Attach and relink files in the Windows desktop app.</p>}
      {snapshot.references.length === 0 && <p>No references saved.</p>}
      {snapshot.references.length > 0 && !visible.length && <p>No matching references.</p>}
      {groups.map(group => {
        const members = displayed.filter(row => row.group === group)
        if (!members.length) return null
        return <section key={group} className="projects-group" aria-label={group}>
          <h3>{group}</h3>
          <ul className="projects-list">{members.map(({ reference, name, ordinal, context }) => {
            const isStart = reference.id === snapshot.start_here_id
            const startBlocked = blocked || !!differentRevision || (!!library && (showEditor || !!draft || !!confirm || (!isStart && !reference.available)))
            const duplicate = (counts.get(name) ?? 0) > 1
            const detail = [context, duplicate && `Reference ${ordinal}`].filter(Boolean).join(' \u00b7 ')
            const expanded = managing === reference.id || confirm === reference.id
            const actions = <>
              {library?.placement(reference, blocked || !!differentRevision || showEditor || confirm !== null || !!draft)}
              <button type="button" aria-disabled={startBlocked} onClick={() => {
                if (startBlocked) return
                if (library) library.onStart(isStart ? null : reference)
                else selectStartHere(isStart ? null : reference.id)
              }}>
                {isStart ? 'Clear Start here' : 'Set as Start here'}
              </button>
            </>
            return <li key={reference.id} className="projects-reference-row" aria-label={[reference.title, detail].filter(Boolean).join(', ')}>
              <div className="projects-context">
                {isStart && <strong>Start here</strong>}
                <ReferenceAction key={JSON.stringify(reference.source)} reference={reference} mode={mode} blocked={blocked}
                  onPin={onPin} onRelink={draft || showEditor || confirm ? undefined : () => void attach(reference)} />
                {detail && <small>{detail}</small>}
              </div>
              <div className="projects-actions">
                {reference.source.kind === 'pin' && !isStart
                  ? reference.available && <ActivePinActions key={reference.source.pin_id} id={reference.source.pin_id}
                      projectId={projectId} mode={mode}>{actions}</ActivePinActions>
                  : actions}
                {desktop && reference.source.kind === 'local_file' &&
                  <button type="button" ref={reference.id === repairId ? relinkFocus : undefined}
                    disabled={blocked || draft !== null || showEditor || confirm !== null} onClick={() => void attach(reference)}>Relink file</button>}
                {library && <button type="button" aria-expanded={expanded} disabled={blocked || showEditor || confirm !== null}
                  onClick={() => setManaging(expanded ? null : reference.id)}>Manage</button>}
                {(!library || expanded || !reference.available) && <button type="button" disabled={blocked || showEditor || confirm !== null}
                  onClick={() => { setRepairTarget(undefined); setEditor(reference.id) }}>
                  {reference.available ? 'Replace source' : 'Repair source'}</button>}
                {(!library || expanded) && (confirm === reference.id ? <>
                  <button type="button" disabled={blocked} onClick={() => void remove(reference.id)}>Remove reference</button>
                  <button type="button" onClick={() => setConfirm(null)}>Keep reference</button>
                </> : <button type="button" disabled={blocked || showEditor || confirm !== null}
                  onClick={() => setConfirm(reference.id)}>Remove</button>)}
              </div>
            </li>
          })}</ul>
        </section>
      })}
      {library && last > 0 && <div className="projects-actions">
        <button type="button" disabled={!index || showEditor || confirm !== null}
          onClick={() => changePage(index - 1)}>Previous references</button>
        <span role="status">Page {index + 1} of {last + 1}</span>
        <button type="button" disabled={index === last || showEditor || confirm !== null}
          onClick={() => changePage(index + 1)}>Next references</button>
      </div>}
      {staleDraft && <p role="alert">The original reference changed. Copy your edits and cancel to review the current source.</p>}
      {snapshot && editingId && !target && editingId !== 'new' && <p role="status">That reference is no longer saved.</p>}
      {showEditor ? <ReferenceEditor key={editingId} restored={restored} onDraft={library?.onDraft} original={referenceIdentity(target)}
        mode={mode} projectId={projectId} linkPolicy={linkPolicy} target={library && target && !target.available ? { ...target, title: '' } : target} blocked={blocked || staleDraft}
        onSave={saveSource} onClose={closeEditor} /> :
        <div className="projects-actions">
          <button type="button" disabled={blocked || confirm !== null} onClick={() => setEditor('new')}>Add reference</button>
          {desktop && <button type="button" disabled={blocked || confirm !== null || draft !== null} onClick={() => void attach()}>
            {mode === 'production' ? 'Attach file' : 'Attach sample file'}
          </button>}
        </div>}
      {!library && <ProjectNotion url={urls.notion} mode={mode} onBack={onBack}
        blocked={blocked || showEditor || confirm !== null || draft !== null}
        onKeeping={setKeeping} onKept={() => refs.reload(true)} />}
    </>}
  </section>
}

function ReferenceEditor({ restored, original, onDraft, mode, projectId, linkPolicy, target, blocked, onSave, onClose }: {
  restored?: ReferenceDraft
  original?: string
  onDraft?: (draft: ReferenceDraft) => void
  mode: Portfolio['mode']; projectId: string; linkPolicy: ReferenceLinkPolicy; target?: ProjectReference; blocked: boolean
  onSave: (source: ReferenceSource, title: string | undefined) => Promise<void>
  onClose: () => void
}) {
  const [local, setLocal] = useState<ReferenceDraft>(() => restored ?? {
    id: target?.id ?? 'new', original,
    kind: target?.available && target.source.kind !== 'local_file' ? target.source.kind : 'link',
    title: target?.title ?? '',
    locator: target?.source.kind === 'link' ? target.source.locator : '',
    collapsed: false,
  })
  const { kind, title, locator, collapsed } = local
  function change(fields: Partial<ReferenceDraft>) {
    const next = { ...local, ...fields }
    setLocal(next)
    onDraft?.(next)
  }
  const kindSelect = useRef<HTMLSelectElement>(null)
  const kindId = useId()
  const resume = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (collapsed) resume.current?.focus()
    else kindSelect.current?.focus()
  }, [collapsed])

  function submitLink(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!blocked && locator.trim()) void onSave({ kind: 'link', locator: locator.trim() }, title.trim() || undefined)
  }

  return <>
    {collapsed && <button type="button" ref={resume} onClick={() => change({ collapsed: false })}>Resume editing</button>}
    <div hidden={collapsed} onKeyDown={event => {
      if (!managementEscape(event)) return
      event.stopPropagation()
      event.preventDefault()
      change({ collapsed: true })
    }}>
      <div className="projects-form" aria-label={target ? 'Replace reference source' : 'Add reference'}>
        <div className="projects-field">
          <label htmlFor={kindId}>Source</label>
          <select ref={kindSelect} id={kindId} value={kind} onChange={(event) => {
            const next = event.currentTarget.value
            if (next === 'link' || next === 'github' || next === 'pin') change({ kind: next })
          }}>
            <option value="link">Link or thread locator</option>
            <option value="github">Cached GitHub item</option>
            <option value="pin">Private pin</option>
          </select>
        </div>
        <label>Title (optional)<input maxLength={512} value={title} onChange={(event) => change({ title: event.currentTarget.value })} /></label>
        {kind === 'link' ? <form className="projects-form" onSubmit={submitLink}>
          <label>Address<input value={locator} maxLength={2048} required spellCheck={false} autoCapitalize="none"
            onChange={(event) => change({ locator: event.currentTarget.value })} /></label>
          <div className="projects-actions"><button type="submit" disabled={blocked || !locator.trim()}>Save reference</button></div>
        </form> : <CandidatePicker key={kind} mode={mode} projectId={projectId} linkPolicy={linkPolicy} kind={kind} blocked={blocked}
          onSelect={(source) => void onSave(source, title.trim() || undefined)} />}
        <div className="projects-actions">
          <button type="button" onClick={() => change({ collapsed: true })}>Minimize editor</button>
          <button type="button" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  </>
}

function CandidatePicker({ mode, projectId, linkPolicy, kind, blocked, onSelect }: {
  mode: Portfolio['mode']; projectId: string; linkPolicy: ReferenceLinkPolicy; kind: 'pin' | 'github'; blocked: boolean
  onSelect: (source: ReferenceSource) => void
}) {
  const [search, setSearch] = useState({ query: '', offset: 0 })
  const searchInput = useId()
  return <>
    <form className="projects-actions" onSubmit={(event) => {
      event.preventDefault()
      const query = String(new FormData(event.currentTarget).get('query') ?? '').trim()
      setSearch({ query, offset: 0 })
    }}>
      <label htmlFor={searchInput}>Search titles</label>
      <input id={searchInput} name="query" maxLength={200} />
      <button type="submit">Search</button>
    </form>
    <LibraryCandidates key={JSON.stringify(search)} projectId={projectId} mode={mode} linkPolicy={linkPolicy}
      kind={kind} {...search} onPage={offset => setSearch({ ...search, offset })}
      action={(source, disabled) => <button type="button" disabled={blocked || disabled}
        onClick={() => onSelect(source)}>Use this source</button>} />
  </>
}
