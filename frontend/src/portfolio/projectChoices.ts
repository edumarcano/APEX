import { API_ENDPOINTS } from '../lib/api'
import type { DesktopFileSource } from '../platform/contracts'
import { isRecord, isRepositoryLink, mergeRepositoryLinks, sameRepositoryLink } from './data'
import { modeHeaders, requestSignal } from './requests'
import type { Portfolio, ProjectFocus, RepositoryLink, RepositoryLinks } from './types'

type CachedSource = { kind: 'github'; item_id: string } | { kind: 'pin'; pin_id: string }
export type ReferenceSource = { kind: 'link'; locator: string } | CachedSource | DesktopFileSource

export type ProjectReference = {
  pin_completed?: boolean
  id: string
  project_id: string
  title: string
  source: ReferenceSource
  available: boolean
  url: string | null
  repository: { id: string; full_name?: string; link: RepositoryLink } | null
  item_kind?: 'issue' | 'pull_request' | 'release' | null
  number?: number | null
  state?: 'open' | 'closed' | 'merged' | 'published' | null
}

export type ReferenceLinkPolicy = {
  repositoryLinksByMode: Partial<Record<Portfolio['mode'], RepositoryLinks>>
  recordRepositoryLinks: (mode: Portfolio['mode'], links: RepositoryLinks) => RepositoryLinks
}

export type WaitingChoice = { reference_id: string | null; reason: string | null }
export type ProjectChoice =
  | { action: 'enter' | 'leave' | 'move_up' | 'move_down' }
  | { action: 'exchange' | 'insert' | 'undo_insert'; target_id: string }
  | { action: 'restore'; position: number }
  | { action: 'focus'; focus: ProjectFocus }
  | { action: 'waiting'; waiting: WaitingChoice | null }
  | { action: 'start_here'; reference_id: string | null }

export type ProjectHomeEntry = {
  id: string
  name: string
  focus: ProjectFocus
  shortlist_position: number | null
  start_here: ProjectReference | null
  waiting: WaitingChoice | null
  waiting_reference: ProjectReference | null
  next_up: { id: string; text: string } | null
}

export type ProjectsHome = { mode: Portfolio['mode']; revision: number; projects: ProjectHomeEntry[] }
export type ProjectReferences = { revision: number; start_here_id: string | null; references: ProjectReference[] }
export const projectsHomeUrl = `${API_ENDPOINTS.portfolio}/home`
export const projectChoiceUrls = (projectId: string) => {
  const projectUrl = `${API_ENDPOINTS.portfolio}/projects/${encodeURIComponent(projectId)}`
  return {
    choices: `${projectUrl}/choices`,
    desk: `${projectUrl}/desk`,
    placements: `${projectUrl}/desk/placements`,
    libraryQuery: `${projectUrl}/library/query`,
    references: `${projectUrl}/references`,
    notion: `${projectUrl}/notion`,
    candidates: `${projectUrl}/reference-candidates`,
    reference: (id: string) => `${projectUrl}/references/${encodeURIComponent(id)}`,
  }
}

export class ProjectRequestError extends Error {
  readonly status: number

  constructor(status: number) {
    super('Projects request failed')
    this.status = status
  }
}

export async function projectRequest(url: string, signal: AbortSignal, mode?: Portfolio['mode'], init?: RequestInit, deadline?: number) {
  const response = await fetch(url, {
    ...init, cache: 'no-store', signal: requestSignal(signal, deadline),
    headers: { ...(mode ? modeHeaders(mode) : {}), ...init?.headers },
  })
  if (!response.ok) throw new ProjectRequestError(response.status)
  return response
}

export function projectWrite(method: 'POST' | 'PATCH' | 'PUT', payload: object): RequestInit {
  return { method, body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } }
}

export type DeskSource = { kind: 'reference' | 'pin' | 'github'; id: string }
export type DeskRole = 'start_here' | 'waiting'

type PlacementWrite = {
  revision: number
  desk_revision: number
  before_reference_id?: string
} & ({ sources: [DeskSource]; role?: DeskRole } | { sources: DeskSource[]; role?: never })

export function placementWrite(payload: PlacementWrite) {
  if (!payload.sources.length || payload.sources.length > 100) throw new RangeError('Invalid placement count')
  return projectWrite('POST', payload)
}

export function placedReference(items: ProjectReference[], source: DeskSource) {
  return items.find(item => {
    if (source.kind === 'reference') return item.id === source.id
    if (source.kind === 'github') return item.source.kind === 'github' && item.source.item_id === source.id
    return item.source.kind === 'pin' && item.source.pin_id === source.id
  })
}

export const isIndex = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
export const isNullableString = (value: unknown): value is string | null => value === null || typeof value === 'string'
const bindingId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const invalidFilenameCharacter = /[<>:"/\\|?*\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u

function isCachedSource(source: unknown): source is CachedSource {
  return isRecord(source) && (source.kind === 'github' && typeof source.item_id === 'string' ||
    source.kind === 'pin' && typeof source.pin_id === 'string')
}

export function isReference(value: unknown, projectId: string): value is ProjectReference {
  return isRecord(value) && value.project_id === projectId && typeof value.id === 'string' && typeof value.title === 'string' &&
    (value.pin_completed === undefined || typeof value.pin_completed === 'boolean') &&
    typeof value.available === 'boolean' && isNullableString(value.url) &&
    (value.repository === null || isRecord(value.repository) && typeof value.repository.id === 'string' &&
      (value.repository.full_name === undefined || typeof value.repository.full_name === 'string') &&
      isRepositoryLink(value.repository.link)) &&
    (value.number == null || isIndex(value.number)) &&
    (value.item_kind == null || typeof value.item_kind === 'string' && ['issue', 'pull_request', 'release'].includes(value.item_kind)) &&
    (value.state == null || typeof value.state === 'string' && ['open', 'closed', 'merged', 'published'].includes(value.state)) &&
    (isCachedSource(value.source) || isRecord(value.source) && (
      value.source.kind === 'link' && typeof value.source.locator === 'string' ||
      value.source.kind === 'local_file' && typeof value.source.binding_id === 'string' &&
      bindingId.test(value.source.binding_id) && typeof value.source.filename === 'string' &&
      [...value.source.filename].length <= 255 &&
      /\.(md|markdown|txt|png|jpe?g|pdf|docx?|xlsx?|pptx?|odt|ods|odp)$/i.test(value.source.filename) && !invalidFilenameCharacter.test(value.source.filename) &&
      value.url === null && value.repository === null
    ))
}

export function referenceRepositoryLinks(references: readonly (ProjectReference | null)[]) {
  let links: RepositoryLinks = {}
  for (const reference of references) {
    if (reference?.source.kind === 'github' && reference.repository) {
      const { id, link } = reference.repository
      links = mergeRepositoryLinks(links, { [id]: link })
    }
  }
  return links
}

export function guardReferenceLink(reference: ProjectReference, latest: RepositoryLinks): ProjectReference {
  if (reference.source.kind !== 'github') return reference
  const repository = reference.repository
  if (repository?.link.url && sameRepositoryLink(latest[repository.id], repository.link) &&
      reference.url?.startsWith(`${repository.link.url}/`)) return reference
  return { ...reference, url: null, available: false }
}

function isHomeEntry(value: unknown): value is ProjectHomeEntry {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string' &&
    (value.focus === 'active' || value.focus === 'paused') && (value.shortlist_position === null || isIndex(value.shortlist_position)) &&
    (value.start_here === null || isReference(value.start_here, value.id)) &&
    (value.waiting_reference === null || isReference(value.waiting_reference, value.id)) &&
    (value.waiting === null || isRecord(value.waiting) && isNullableString(value.waiting.reference_id) && isNullableString(value.waiting.reason)) &&
    (value.next_up === null || isRecord(value.next_up) && typeof value.next_up.id === 'string' && typeof value.next_up.text === 'string')
}

export function parseProjectsHome(value: unknown): ProjectsHome {
  if (!isRecord(value) || (value.mode !== 'production' && value.mode !== 'sandbox' && value.mode !== 'demo') ||
      !isIndex(value.revision) || !Array.isArray(value.projects) || !value.projects.every(isHomeEntry)) throw new Error('Invalid Projects response')
  return { mode: value.mode, revision: value.revision, projects: value.projects }
}

export function parseProjectReferences(
  value: unknown, projectId: string, mode: Portfolio['mode'], linkPolicy?: ReferenceLinkPolicy,
): ProjectReferences {
  if (!isRecord(value) || !isIndex(value.revision) || !isNullableString(value.start_here_id) ||
      !Array.isArray(value.references) || !value.references.every((reference: unknown) => isReference(reference, projectId))) {
    throw new Error('Invalid project references')
  }
  linkPolicy?.recordRepositoryLinks(mode, referenceRepositoryLinks(value.references))
  return { revision: value.revision, start_here_id: value.start_here_id, references: value.references }
}

export function parseDesk(value: unknown, projectId: string, mode: Portfolio['mode'], policy?: ReferenceLinkPolicy) {
  if (!isRecord(value) || !isIndex(value.desk_revision) || !isIndex(value.revision) ||
    !isNullableString(value.start_here_id) || !Array.isArray(value.items) ||
    !value.items.every((item: unknown) => isReference(item, projectId)) ||
    !(value.waiting === null || isRecord(value.waiting) && isNullableString(value.waiting.reference_id) &&
      isNullableString(value.waiting.reason))) throw new Error('Invalid Desk')
  const items: ProjectReference[] = value.items
  const ids = new Set(items.map(({ id }) => id))
  const waiting = value.waiting as WaitingChoice | null
  if (ids.size !== items.length || (value.start_here_id !== null && !ids.has(value.start_here_id)) ||
    (waiting?.reference_id && !ids.has(waiting.reference_id))) throw new Error('Invalid placements')
  policy?.recordRepositoryLinks(mode, referenceRepositoryLinks(items))
  return { revision: value.revision, desk_revision: value.desk_revision, items, start_here_id: value.start_here_id, waiting }
}
