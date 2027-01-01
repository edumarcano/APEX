import { isOpenCoverage, isRecord, isRepositoryLink, matchesRepositoryLinks, sameRepositoryLink } from './data'
import { isIndex, isNullableString, projectChoiceUrls, projectRequest, projectWrite, type ReferenceLinkPolicy } from './projectChoices'
import { openWorkKinds, pinStatuses, type OpenWorkCoverage, type OpenWorkKind, type Portfolio, type RepositoryLink, type RepositoryLinks } from './types'

const identityKinds = {
  github: 'github', pins: 'pin', documents: 'reference', links: 'reference', threads: 'reference', notion: 'notion',
} as const
const states = ['open', 'closed', 'merged', 'published', 'unknown', ...pinStatuses, 'saved', 'review', 'unavailable'] as const
const timeKinds = ['updated', 'closed', 'merged', 'published'] as const
type LibrarySource = keyof typeof identityKinds
type LibraryState = typeof states[number]

export type ProjectLibraryQuery = {
  drawer?: 'browse' | 'issues' | 'linked' | 'activity'
  repository_id?: string
  pending_items?: string[]
  key?: ProjectLibraryRow['key']
  scope?: 'all' | 'issues' | 'pull_requests' | 'pins' | 'saved'
  query?: string
  source?: LibrarySource | null
  state?: LibraryState | OpenWorkKind | 'release' | 'draft' | 'history' | 'in_focus' | 'active' | null
  sort?: 'recent' | 'oldest' | 'title'
  group_by_source?: boolean
  cursor?: string | null
}

export type ProjectLibraryRow = {
  key: { kind: typeof identityKinds[LibrarySource]; id: string }
  source: LibrarySource
  title: string
  reference_id: string | null
  in_focus: boolean
  start_here: boolean
  waiting: boolean
  available: boolean
  state: LibraryState
  updated_at: string | null
  time_kind: typeof timeKinds[number] | null
  repository: { id: string; full_name: string; link: RepositoryLink } | null
  item_kind: OpenWorkKind | 'release' | null
  number: number | null
  number_label: string | null
  draft: boolean | null
  anchor_title: string | null
  anchor_id: string | null
  review_version: string | null
}

export const libraryLabels = { github: 'GitHub', pins: 'Pin', documents: 'Document', links: 'Link', threads: 'Thread', notion: 'Notion' }

export function duplicateLabels(rows: ProjectLibraryRow[]) {
  const counts = new Map<string, number>()
  const result = new Map<ProjectLibraryRow, string>()
  for (const row of rows) {
    const title = row.title.trim().toLowerCase()
    counts.set(title, (counts.get(title) ?? 0) + 1)
  }
  const seen = new Map<string, number>()
  for (const row of rows) {
    const title = row.title.trim().toLowerCase()
    if (counts.get(title) === 1) continue
    const ordinal = (seen.get(title) ?? 0) + 1
    seen.set(title, ordinal)
    result.set(row, libraryLabels[row.source] + ' ' + ordinal)
  }
  return result
}

export type ProjectLibraryPage = {
  revision: number
  desk_revision: number
  rows: ProjectLibraryRow[]
  next_cursor: string | null
  total: number
  coverage: Record<string, Partial<Record<OpenWorkKind, OpenWorkCoverage>>>
  repository_links: RepositoryLinks
}

function isRow(value: unknown, links: RepositoryLinks): value is ProjectLibraryRow {
  if (!isRecord(value) || !isRecord(value.key) || typeof value.key.id !== 'string' || !value.key.id ||
      value.key.id.includes('\0') || typeof value.source !== 'string' || !Object.hasOwn(identityKinds, value.source) ||
      value.key.kind !== identityKinds[value.source as LibrarySource]) return false
  const { repository, updated_at, time_kind, state } = value
  return typeof value.title === 'string' && isNullableString(value.reference_id) &&
    typeof value.in_focus === 'boolean' && typeof value.start_here === 'boolean' && typeof value.waiting === 'boolean' &&
    typeof value.available === 'boolean' && states.some(item => item === state) &&
    (updated_at === null ? time_kind === null : typeof updated_at === 'string' &&
      Number.isFinite(Date.parse(updated_at)) && timeKinds.some(kind => kind === time_kind)) &&
    (repository === null || isRecord(repository) && typeof repository.id === 'string' && typeof repository.full_name === 'string' &&
      isRepositoryLink(repository.link) && sameRepositoryLink(links[repository.id], repository.link)) &&
    (value.item_kind === null || value.item_kind === 'release' || openWorkKinds.some(kind => kind === value.item_kind)) &&
    (value.number_label === null || typeof value.number_label === 'string' && /^#[0-9]+$/.test(value.number_label)) &&
    (value.number === null || isIndex(value.number) && value.number > 0 && value.number_label === '#' + value.number) &&
    (value.draft === null || typeof value.draft === 'boolean') &&
    (value.anchor_title === null && value.anchor_id === null ||
      value.source === 'pins' && typeof value.anchor_title === 'string' && typeof value.anchor_id === 'string' &&
      repository !== null && isRepositoryLink(repository.link) && repository.link.url !== null) &&
    (value.source === 'notion' ? typeof value.review_version === 'string' && value.review_version.trim() !== '' : value.review_version === null)
}

function isLinks(value: unknown): value is RepositoryLinks {
  return isRecord(value) && Object.values(value).every(isRepositoryLink)
}

function isPage(value: unknown, query: ProjectLibraryQuery): value is ProjectLibraryPage {
  if (!isRecord(value) || !isIndex(value.revision) || !isIndex(value.desk_revision) || !isIndex(value.total) ||
      !isNullableString(value.next_cursor) || value.next_cursor === '' || !Array.isArray(value.rows) ||
      value.rows.length > 25 || value.rows.length > value.total) return false
  const { repository_links: links, coverage, rows } = value
  const exact = query.key
  const kinds = query.scope === 'issues' ? ['issue'] : query.scope === 'pull_requests' ? ['pull_request'] : openWorkKinds
  const pinsOnly = query.scope === 'pins' || query.source === 'pins'
  if (!isLinks(links) || !isRecord(coverage) || Object.keys(coverage).length !== (pinsOnly ? 0 : Object.keys(links).length) ||
      !Object.entries(coverage).every(([id, feeds]) => Object.hasOwn(links, id) && isRecord(feeds) &&
        Object.keys(feeds).length === kinds.length && kinds.every(kind => isOpenCoverage(feeds[kind])))) return false
  return rows.every((row: unknown) => isRow(row, links)) &&
    (!exact || value.next_cursor === null && value.total === rows.length && rows.length <= 1 &&
      rows.every(({ key }) => key.kind === exact.kind && key.id === exact.id)) &&
    new Set(rows.map(({ key }) => key.kind + ':' + key.id)).size === rows.length
}

export async function queryProjectLibrary(
  projectId: string, mode: Portfolio['mode'], query: ProjectLibraryQuery, signal: AbortSignal, policy: ReferenceLinkPolicy,
): Promise<ProjectLibraryPage> {
  const response = await projectRequest(projectChoiceUrls(projectId).libraryQuery, signal, mode, projectWrite('POST', query))
  const page: unknown = await response.json()
  signal.throwIfAborted()
  if (!isPage(page, query)) throw new Error('Invalid Library page')
  const latest = policy.recordRepositoryLinks(mode, page.repository_links)
  if (!matchesRepositoryLinks(page.repository_links, latest)) throw new Error('Library repository links changed')
  return page
}
