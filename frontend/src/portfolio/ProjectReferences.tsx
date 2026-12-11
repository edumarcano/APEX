import { useId, useLayoutEffect, useRef, useState, type SubmitEvent } from 'react'

import {
  guardReferenceLink, parseProjectReferences, parseReferenceCandidates, projectChoiceUrls, projectWrite,
  type ProjectChoice, type ProjectReference, type ReferenceLinkPolicy, type ReferenceSource,
} from './projectChoices'
import { ReferenceAction } from './ReferenceAction'
import type { Portfolio, RepositoryLinks } from './types'
import { useProjectSnapshot, useRefreshReferenceLinks } from './useProjectSnapshot'

const noLinks: RepositoryLinks = {}
const noReferences: ProjectReference[] = []

export function ProjectReferences({ projectId, mode, repairId, onPin, onBack, linkPolicy }: {
  projectId: string; mode: Portfolio['mode']; repairId?: string
  onPin: (id: string) => void; onBack: () => void
  linkPolicy: ReferenceLinkPolicy
}) {
  const urls = projectChoiceUrls(projectId)
  const refs = useProjectSnapshot(urls.references, mode, (value) => parseProjectReferences(value, projectId, mode, linkPolicy))
  const [editor, setEditor] = useState<string | 'new' | null>(repairId ?? null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const focusRequest = useRef(false)
  const { snapshot, pending, problem } = refs
  const links = linkPolicy.repositoryLinksByMode[mode] ?? noLinks
  useRefreshReferenceLinks(mode, snapshot?.references ?? noReferences, links, refs)
  const blocked = pending || (problem !== null && problem !== 'invalid')
  const editing = snapshot?.references.find(({ id }) => id === editor)
  const target = editing && guardReferenceLink(editing, links)
  const showEditor = editor === 'new' || target !== undefined

  useLayoutEffect(() => {
    if (!pending && focusRequest.current) {
      focusRequest.current = false
      heading.current?.focus()
    }
  }, [pending, snapshot, editor, confirm])

  function closeEditor() {
    focusRequest.current = true
    setEditor(null)
  }

  function selectStartHere(referenceId: string | null) {
    if (!snapshot || blocked) return
    const choice: ProjectChoice = { action: 'start_here', reference_id: referenceId }
    void refs.save(urls.choices, projectWrite('PATCH', { ...choice, expected_revision: snapshot.revision }), mode)
  }

  async function saveSource(source: ReferenceSource, title: string | undefined) {
    if (!snapshot || blocked) return
    const saved = await refs.save(target ? urls.reference(target.id) : urls.references, projectWrite(target ? 'PUT' : 'POST', {
      source, title, expected_revision: snapshot.revision,
    }), mode)
    if (saved) closeEditor()
  }

  async function remove(id: string) {
    if (!snapshot || blocked) return
    focusRequest.current = true
    if (await refs.save(`${urls.reference(id)}?expected_revision=${snapshot.revision}`, { method: 'DELETE' }, mode)) setConfirm(null)
  }

  return <section className="projects-card projects-reference-panel hud-glass" aria-labelledby="project-references-heading">
    <h2 ref={heading} id="project-references-heading" tabIndex={-1}>Saved references</h2>
    {pending && <p role="status">{snapshot ? 'Updating saved references…' : 'Loading saved references…'}</p>}
    {problem && <>
      <p role="alert">{problem === 'mode' ? 'The Portfolio mode changed.' : problem === 'stale'
        ? 'Project choices changed since this view was loaded.' : problem === 'missing'
          ? 'The project or selected source is no longer available.' : problem === 'invalid'
            ? 'Enter a valid HTTP(S) link or supported thread locator.' : 'APEX could not confirm the current saved references.'}</p>
      {problem !== 'invalid' && <button type="button" onClick={problem === 'mode' || (!snapshot && problem === 'missing') ? onBack : () => refs.reload()}>
        {problem === 'mode' || (!snapshot && problem === 'missing') ? 'Reload projects' : 'Reload references'}</button>}
    </>}
    {snapshot && <>
      {snapshot.references.length === 0 && <p>No references saved.</p>}
      <ul className="projects-list">{snapshot.references.map((savedReference) => {
        const reference = guardReferenceLink(savedReference, links)
        const isStart = reference.id === snapshot.start_here_id
        return <li key={reference.id} className="projects-reference-row">
          <div className="projects-context">
            {isStart && <strong>Start here</strong>}
            <ReferenceAction key={JSON.stringify(reference.source)} reference={reference} onPin={onPin} />
          </div>
          <div className="projects-actions">
            <button type="button" aria-disabled={blocked} onClick={() => selectStartHere(isStart ? null : reference.id)}>
              {isStart ? 'Clear Start here' : 'Set as Start here'}
            </button>
            <button type="button" disabled={blocked || showEditor || confirm !== null}
              onClick={() => setEditor(reference.id)}>{reference.available ? 'Replace source' : 'Repair source'}</button>
            {confirm === reference.id ? <>
              <button type="button" disabled={blocked} onClick={() => void remove(reference.id)}>Remove reference</button>
              <button type="button" onClick={() => setConfirm(null)}>Keep reference</button>
            </> : <button type="button" disabled={blocked || showEditor || confirm !== null}
              onClick={() => setConfirm(reference.id)}>Remove</button>}
          </div>
        </li>
      })}</ul>
      {editor && !showEditor && <p role="status">That reference is no longer saved.</p>}
      {showEditor ? <ReferenceEditor key={editor} mode={mode} candidateUrl={urls.candidates} target={target} blocked={blocked}
        onSave={saveSource} onClose={closeEditor} /> :
        <button type="button" disabled={blocked || confirm !== null} onClick={() => setEditor('new')}>Add reference</button>}
    </>}
  </section>
}

function ReferenceEditor({ mode, candidateUrl, target, blocked, onSave, onClose }: {
  mode: Portfolio['mode']; candidateUrl: string; target?: ProjectReference; blocked: boolean
  onSave: (source: ReferenceSource, title: string | undefined) => Promise<void>
  onClose: () => void
}) {
  const [kind, setKind] = useState<ReferenceSource['kind']>(target?.available ? target.source.kind : 'link')
  const [title, setTitle] = useState(target?.title ?? '')
  const [locator, setLocator] = useState(target?.source.kind === 'link' ? target.source.locator : '')
  const kindSelect = useRef<HTMLSelectElement>(null)
  const kindId = useId()
  useLayoutEffect(() => kindSelect.current?.focus(), [])

  function submitLink(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!blocked && locator.trim()) void onSave({ kind: 'link', locator: locator.trim() }, title.trim() || undefined)
  }

  return <div className="projects-form" aria-label={target ? 'Replace reference source' : 'Add reference'}>
    <div className="projects-field">
      <label htmlFor={kindId}>Source</label>
      <select ref={kindSelect} id={kindId} value={kind} onChange={(event) => {
        const next = event.currentTarget.value
        if (next === 'link' || next === 'github' || next === 'pin') setKind(next)
      }}>
        <option value="link">Link or thread locator</option>
        <option value="github">Cached GitHub item</option>
        <option value="pin">Private pin</option>
      </select>
    </div>
    <label>Title (optional)<input maxLength={512} value={title} onChange={(event) => setTitle(event.currentTarget.value)} /></label>
    {kind === 'link' ? <form className="projects-form" onSubmit={submitLink}>
      <label>Address<input value={locator} maxLength={2048} required spellCheck={false} autoCapitalize="none"
        onChange={(event) => setLocator(event.currentTarget.value)} /></label>
      <div className="projects-actions"><button type="submit" disabled={blocked || !locator.trim()}>Save reference</button></div>
    </form> : <CandidatePicker key={kind} mode={mode} candidateUrl={candidateUrl} kind={kind} blocked={blocked}
      onSelect={(source) => void onSave(source, title.trim() || undefined)} />}
    <div className="projects-actions"><button type="button" onClick={onClose}>Cancel</button></div>
  </div>
}

function CandidatePicker({ mode, candidateUrl, kind, blocked, onSelect }: {
  mode: Portfolio['mode']; candidateUrl: string; kind: 'pin' | 'github'; blocked: boolean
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
    <CandidatePage key={JSON.stringify(search)} url={candidateUrl} sourceQuery={{ kind, ...search }} mode={mode} blocked={blocked}
      onSelect={onSelect} onNext={() => setSearch({ ...search, offset: search.offset + 25 })}
      onPrevious={search.offset > 0 ? () => setSearch({ ...search, offset: search.offset - 25 }) : undefined} />
  </>
}

function CandidatePage({ url, sourceQuery, mode, blocked, onSelect, onNext, onPrevious }: {
  url: string; mode: Portfolio['mode']; blocked: boolean; onSelect: (source: ReferenceSource) => void
  sourceQuery: { kind: 'github' | 'pin'; query: string; offset: number }
  onNext: () => void; onPrevious?: () => void
}) {
  const page = useProjectSnapshot(url, mode, parseReferenceCandidates, projectWrite('POST', sourceQuery))
  if (page.pending) return <p role="status">Loading sources…</p>
  if (!page.snapshot) return <p role="alert">{page.problem === 'mode' ? 'The Portfolio mode changed. Return to Projects to reload.'
    : 'Saved sources could not be loaded.'}</p>
  return <>
    {page.snapshot.candidates.length ? <ul className="projects-list">{page.snapshot.candidates.map(({ source, title }) =>
      <li key={source.kind === 'pin' ? source.pin_id : source.item_id}>
        <button type="button" disabled={blocked} onClick={() => onSelect(source)}>{title}</button>
      </li>)}</ul> : <p>No matching sources.</p>}
    <div className="projects-actions">
      {onPrevious && <button type="button" onClick={onPrevious}>Previous sources</button>}
      {page.snapshot.has_more && <button type="button" onClick={onNext}>More sources</button>}
    </div>
  </>
}
