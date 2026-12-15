import type { ReactNode } from 'react'

import { isOpenCoverage, isRecord } from './data'
import { guardReferenceLink, isReference, projectChoiceUrls, projectWrite, referenceRepositoryLinks,
  type ProjectReference, type ReferenceLinkPolicy, type ReferenceSource } from './projectChoices'
import { ReferenceAction } from './ReferenceAction'
import type { Portfolio } from './types'
import { useProjectSnapshot, useRefreshReferenceLinks } from './useProjectSnapshot'

type Props = {
  projectId: string
  mode: Portfolio['mode']
  linkPolicy: ReferenceLinkPolicy
  kind: 'github' | 'pin'
  query: string
  offset: number
  nextUp: boolean
  onCapture?: (item: ProjectReference) => void
  onPage: (offset: number) => void
  action: (source: Extract<ReferenceSource, { kind: 'github' | 'pin' }>, disabled: boolean) => ReactNode
}

function readPage(value: unknown, { projectId, mode, linkPolicy, kind }: Props) {
  if (!isRecord(value) || !Array.isArray(value.candidates) || typeof value.has_more !== 'boolean' ||
      !isRecord(value.coverage)) throw new Error('Invalid Library page')
  const coverage = Object.values(value.coverage)
  const limited = !coverage.length || coverage.some(pair => !isRecord(pair) ||
    !isOpenCoverage(pair.issue) || !isOpenCoverage(pair.pull_request) ||
    pair.issue.status !== 'complete' || pair.pull_request.status !== 'complete')
  const rows = value.candidates.map((item: unknown) => {
    if (!isRecord(item)) throw new Error('Invalid Library item')
    const reference = { ...item, project_id: projectId, id: item.reference_id ?? '' }
    if (!isReference(reference, projectId) || reference.source.kind !== kind) throw new Error('Invalid Library source')
    const anchor = typeof item.anchor_title === 'string' ? item.anchor_title : ''
    const status = item.pin_status === 'next_up' ? 'Next up' : item.pin_status === 'done' ? 'Done' : 'Note'
    return { reference, pinLabel: anchor ? status + ' · ' + anchor : status }
  })
  const references = rows.map(row => row.reference)
  if (kind === 'github') linkPolicy.recordRepositoryLinks(mode, referenceRepositoryLinks(references))
  return { rows, references, limited, more: value.has_more }
}

export function LibraryCandidates(props: Props) {
  const { projectId, mode, linkPolicy, kind, query, nextUp, offset, onPage, action } = props
  const page = useProjectSnapshot(projectChoiceUrls(projectId).candidates, mode, value => readPage(value, props),
    projectWrite('POST', { kind, query, offset, next_up_only: kind === 'pin' ? nextUp : undefined }))
  const { snapshot, pending, problem } = page
  const links = linkPolicy.repositoryLinksByMode[mode] ?? {}
  useRefreshReferenceLinks(mode, snapshot?.references ?? [], links, page)
  if (problem) return <div role="alert">Could not load this collection.
    <button onClick={() => page.reload()}>Retry</button></div>
  if (!snapshot) return <p role="status">Searching…</p>
  return <>
    {kind === 'github' && <p className="library-coverage">{snapshot.limited
      ? 'Limited coverage · Some open issues or pull requests may be missing.'
      : 'Cached items · Open issues and pull requests were fully checked.'}</p>}
    {!snapshot.rows.length && <p role="status">No matches in this collection.</p>}
    <ul className="projects-list">{snapshot.rows.map(({ reference, pinLabel }) => {
      const { source } = reference
      if (source.kind === 'pin') return <li key={source.pin_id}>
        <small>{pinLabel}</small>
        <p className="portfolio-pin-text">{reference.title}</p>
        {action(source, pending || !reference.available)}
      </li>
      if (source.kind !== 'github') return null
      const checked = guardReferenceLink(reference, links)
      const label = checked.item_kind === 'issue' ? 'Issue' : checked.item_kind === 'pull_request' ? 'PR' : 'Release'
      const number = checked.number ?? checked.url?.match(/\/(?:issues|pull)\/([1-9]\d*)$/)?.[1]
      return <li key={source.item_id}>
        {checked.available ? <>
          <small>{checked.repository?.full_name} · {label}{number && ' #' + number} · {checked.state ?? 'State unknown'}</small>
          <ReferenceAction reference={checked} mode={mode} onPin={() => {}} />
          {action(source, pending)}
          {props.onCapture && <button disabled={pending} onClick={() => props.onCapture?.(checked)}>Add private pin</button>}
        </> : <span>Source unavailable</span>}
      </li>
    })}</ul>
    <div className="projects-actions">
      {offset > 0 && <button onClick={() => onPage(offset - 25)}>Previous page</button>}
      {snapshot.more && <button onClick={() => onPage(offset + 25)}>Next page</button>}
    </div>
  </>
}
