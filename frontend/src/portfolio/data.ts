import { openWorkKinds, pinStatuses } from './types'
import type { OpenWorkCoverage, OpenWorkItem, OpenWorkKind, OpenWorkPage, Portfolio, PortfolioItem, PortfolioPin, PortfolioPinMarker, PortfolioPinPage, PortfolioProject, PortfolioRepository, PortfolioResumeEntry, RepositoryLink, RepositoryLinks, TimelineMark } from './types'

const collectionStaleAge = 24 * 60 * 60 * 1000
export const feedLabels: Record<OpenWorkKind, string> = { pull_request: 'Pull requests', issue: 'Issues' }

export function pinCountLabel(count: number) {
  return `${count} ${count === 1 ? 'pin' : 'pins'}`
}

export function isStale(lastUsableAt: string, now: number) {
  return Date.parse(lastUsableAt) < now - collectionStaleAge
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function isOptionalDate(value: unknown): boolean {
  return value === null || isDate(value)
}

function isGitHubUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'github.com' && !url.port && !url.username && !url.password
  } catch {
    return false
  }
}

function isLinkRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function isRepositoryLink(value: unknown): value is RepositoryLink {
  return isRecord(value) && isLinkRevision(value.revision) && (value.url === null || isGitHubUrl(value.url))
}

function isCoverage(value: Record<string, unknown>) {
  return typeof value.status === 'string' && ['never_checked', 'complete', 'partial', 'failed'].includes(value.status) &&
    typeof value.reason_code === 'string' && isOptionalDate(value.last_attempt_at) &&
    isOptionalDate(value.last_usable_at) && isOptionalDate(value.last_complete_at) &&
    (value.retry_at === undefined || isOptionalDate(value.retry_at))
}

export function isOpenCoverage(value: unknown): value is OpenWorkCoverage {
  if (!isRecord(value) || !isCoverage(value)) return false
  const { cached_count, confirmed_count } = value
  return typeof cached_count === 'number' && Number.isSafeInteger(cached_count) && cached_count >= 0 &&
    typeof confirmed_count === 'number' && Number.isSafeInteger(confirmed_count) &&
    confirmed_count >= 0 && confirmed_count <= cached_count
}

function isOpenItem(item: unknown, kind: OpenWorkKind, repositoryIds: ReadonlySet<string>): item is OpenWorkItem {
  return isRecord(item) && typeof item.id === 'string' && typeof item.repository_id === 'string' &&
    repositoryIds.has(item.repository_id) && item.kind === kind && typeof item.number === 'number' &&
    Number.isSafeInteger(item.number) && item.number > 0 && typeof item.title === 'string' &&
    (item.url === null || isGitHubUrl(item.url)) && isDate(item.updated_at) &&
    (kind === 'pull_request' ? typeof item.draft === 'boolean' : item.draft === null) &&
    typeof item.confirmed === 'boolean'
}

function isOpenPreview(value: unknown, repositoryId: string, kind: OpenWorkKind) {
  const repositoryIds = new Set([repositoryId])
  return isRecord(value) && isOpenCoverage(value.coverage) &&
    Array.isArray(value.items) && value.items.length <= value.coverage.cached_count &&
    value.items.every((item: unknown) => isOpenItem(item, kind, repositoryIds))
}

export function isOpenWorkPage(value: unknown, kind: OpenWorkKind, repositoryIds: ReadonlySet<string>): value is OpenWorkPage {
  return isRecord(value) && (value.next_cursor === null || typeof value.next_cursor === 'string') &&
    isRecord(value.coverage) && Object.keys(value.coverage).length === repositoryIds.size &&
    Object.entries(value.coverage).every(([id, coverage]) => repositoryIds.has(id) && isOpenCoverage(coverage)) &&
    isRecord(value.repository_links) && Object.keys(value.repository_links).length === repositoryIds.size &&
    Object.entries(value.repository_links).every(([id, link]) => repositoryIds.has(id) && isRepositoryLink(link)) &&
    Array.isArray(value.items) && value.items.every((item: unknown) => isOpenItem(item, kind, repositoryIds))
}

export function repositoryLink({ url, link_revision }: PortfolioRepository): RepositoryLink {
  return { url, revision: link_revision }
}

export function sameRepositoryLink(left: RepositoryLink | undefined, right: RepositoryLink) {
  return left?.revision === right.revision && left.url === right.url
}

export function matchesRepositoryLinks(observed: RepositoryLinks, latest: RepositoryLinks) {
  return Object.entries(observed).every(([id, link]) => Object.hasOwn(latest, id) && sameRepositoryLink(latest[id], link))
}

export function mergeRepositoryLinks(latest: RepositoryLinks, observed: RepositoryLinks): RepositoryLinks {
  let merged = latest
  for (const [id, link] of Object.entries(observed)) {
    const previous = Object.hasOwn(latest, id) ? latest[id] : undefined
    if (!previous || link.revision > previous.revision) {
      merged = { ...merged, [id]: link }
    } else if (link.revision === previous.revision && previous.url !== null && previous.url !== link.url) {
      // A contradiction at this revision can only be cleared by a newer observation.
      merged = { ...merged, [id]: { url: null, revision: link.revision } }
    }
  }
  return merged
}

function isOpenWork(value: unknown, repositoryId: string) {
  return isRecord(value) && openWorkKinds.every((kind) => isOpenPreview(value[kind], repositoryId, kind))
}

export function isRepository(value: unknown): value is PortfolioRepository {
  return isRecord(value) && typeof value.id === 'string' && typeof value.full_name === 'string' &&
    (value.url === null || isGitHubUrl(value.url)) && isLinkRevision(value.link_revision) && isCoverage(value) &&
    (value.latest_event_at === undefined || isOptionalDate(value.latest_event_at)) &&
    (value.latest_event_title == null || typeof value.latest_event_title === 'string') &&
    (value.latest_event_url == null || isGitHubUrl(value.latest_event_url)) &&
    (value.open_work === undefined || isOpenWork(value.open_work, value.id))
}

function isItem(value: unknown): value is PortfolioItem {
  return isRecord(value) && typeof value.id === 'string' && typeof value.repository_id === 'string' &&
    (value.kind === 'release' || value.kind === 'pull_request') && typeof value.title === 'string' &&
    (value.url === null || isGitHubUrl(value.url)) && isDate(value.created_at) && isOptionalDate(value.published_at) &&
    isOptionalDate(value.merged_at) && isOptionalDate(value.closed_at) && typeof value.acknowledged === 'boolean' &&
    (value.prerelease === undefined || typeof value.prerelease === 'boolean') &&
    (value.routine == null || (value.kind === 'pull_request' && typeof value.routine === 'boolean'))
}

function isPinMarker(value: unknown): value is PortfolioPinMarker {
  return isRecord(value) && typeof value.id === 'string' &&
    (value.item_id === null || typeof value.item_id === 'string') && isDate(value.created_at)
}

export function isPin(value: unknown): value is PortfolioPin {
  return isRecord(value) && typeof value.project_id === 'string' && typeof value.text === 'string' &&
    (value.anchor_title === null || typeof value.anchor_title === 'string') && isDate(value.updated_at) &&
    pinStatuses.some((status) => status === value.status) && (value.source_url === null || isGitHubUrl(value.source_url)) &&
    typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision > 0 && isPinMarker(value)
}

export function isResume(value: unknown): value is { projects: PortfolioResumeEntry[] } {
  if (!isRecord(value) || !Array.isArray(value.projects)) return false
  const seen = new Set<string>()
  return value.projects.every((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.project_id !== 'string' || seen.has(entry.project_id) ||
        typeof entry.total !== 'number' || !Number.isSafeInteger(entry.total) || entry.total < 1 ||
        !isPin(entry.pin) || entry.pin.project_id !== entry.project_id || entry.pin.status !== 'next_up') return false
    seen.add(entry.project_id)
    return true
  })
}

export function isPinPage(value: unknown, projectId: string): value is PortfolioPinPage {
  return isRecord(value) && (value.next_cursor === null || typeof value.next_cursor === 'string') &&
    Array.isArray(value.pins) && value.pins.every((pin: unknown) => isPin(pin) && pin.project_id === projectId)
}

export function isProject(value: unknown): value is PortfolioProject {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string' ||
      (value.focus !== 'active' && value.focus !== 'paused') ||
      typeof value.tracked !== 'boolean' || typeof value.has_caught_up !== 'boolean' ||
      !Array.isArray(value.pin_markers) || !value.pin_markers.every(isPinMarker) ||
      !Number.isInteger(value.order) || !Number.isInteger(value.pin_count) || Number(value.pin_count) < 0 ||
      !Array.isArray(value.repositories) || !value.repositories.every(isRepository) ||
      !Array.isArray(value.items) || !value.items.every(isItem)) return false
  const repositoryIds = new Set(value.repositories.map((repository) => repository.id))
  return value.items.every((item) => repositoryIds.has(item.repository_id))
}

export function parsePortfolio(value: unknown): Portfolio | null {
  if (!isRecord(value) || !isDate(value.window_start) || !isDate(value.window_end) ||
      Date.parse(value.window_start) >= Date.parse(value.window_end) ||
      (value.mode !== 'demo' && value.mode !== 'sandbox' && value.mode !== 'production') ||
      !Array.isArray(value.projects) || !value.projects.every(isProject)) return null
  return {
    window_start: value.window_start,
    window_end: value.window_end,
    mode: value.mode,
    projects: [...value.projects].sort((left, right) => left.order - right.order),
  }
}

export function projectMarks(project: PortfolioProject, start: string, end: string): TimelineMark[] {
  const windowStart = Date.parse(start)
  const windowEnd = Date.parse(end)
  const marks: TimelineMark[] = []
  for (const item of project.items) {
    if (item.kind === 'release') {
      if (item.published_at) marks.push({ id: `${item.id}:release`, item, at: item.published_at, label: item.prerelease ? 'Prerelease' : 'Release' })
    } else {
      marks.push({ id: `${item.id}:opened`, item, at: item.created_at, label: 'PR opened' })
      const terminal = item.merged_at ?? item.closed_at
      if (terminal) marks.push({ id: `${item.id}:terminal`, item, at: terminal, label: item.merged_at ? 'PR merged' : 'PR closed' })
    }
  }
  return marks.filter((mark) => {
    const time = Date.parse(mark.at)
    return time >= windowStart && time <= windowEnd
  })
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at) || left.id.localeCompare(right.id))
}

// Distinguish matching titles without rendering raw provider IDs or URL fragments.
export function activityLabels(project: PortfolioProject, marks: TimelineMark[]) {
  const groups = new Map<string, Map<string, TimelineMark['item']>>()
  for (const { item } of marks) {
    const title = item.title.trim().toLowerCase()
    const group = groups.get(title) ?? new Map<string, TimelineMark['item']>()
    group.set(item.id, item)
    groups.set(title, group)
  }
  const labels = new Map<string, string>()
  for (const group of groups.values()) {
    if (group.size < 2) continue
    let ordinal = 0
    for (const item of group.values()) {
      const repo = project.repositories.find(repo => repo.id === item.repository_id)
      labels.set(item.id, [repo?.full_name, ++ordinal].filter(Boolean).join(' \u00b7 '))
    }
  }
  return labels
}

export type TimelineWeek = { start: number; end: number; label: string }

function localMidnight(date: Date, days: number) {
  const boundary = new Date(date)
  boundary.setDate(boundary.getDate() + days)
  boundary.setHours(0, 0, 0, 0)
  return boundary
}

export function timelineWeeks(start: string, end: string): TimelineWeek[] {
  const firstDay = new Date(start)
  const lastInstant = Date.parse(end)
  const monday = localMidnight(firstDay, -((firstDay.getDay() + 6) % 7))
  const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
  const fullDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  const weeks: TimelineWeek[] = []
  for (let week = monday; week.getTime() <= lastInstant;) {
    const sunday = localMidnight(week, 6)
    const next = localMidnight(week, 7)
    const formatter = week.getFullYear() === sunday.getFullYear() ? shortDate : fullDate
    weeks.push({ start: week.getTime(), end: next.getTime(), label: formatter.formatRange(week, sunday) })
    week = next
  }
  return weeks
}

export function timelineGroups(marks: TimelineMark[], weeks: TimelineWeek[]) {
  const groups = weeks.map((week) => ({ ...week, marks: [] as TimelineMark[] }))
  for (const mark of marks) {
    const time = Date.parse(mark.at)
    groups.find((week) => time >= week.start && time < week.end)?.marks.push(mark)
  }
  return groups
}
