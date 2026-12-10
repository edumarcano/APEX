import type { Portfolio, PortfolioItem, PortfolioPin, PortfolioPinMarker, PortfolioPinPage, PortfolioProject, PortfolioRepository, TimelineMark } from './types'

function isRecord(value: unknown): value is Record<string, unknown> {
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

export function isRepository(value: unknown): value is PortfolioRepository {
  return isRecord(value) && typeof value.id === 'string' && typeof value.full_name === 'string' &&
    (value.url === null || isGitHubUrl(value.url)) && typeof value.status === 'string' && ['never_checked', 'complete', 'partial', 'failed'].includes(value.status) &&
    typeof value.reason_code === 'string' && isOptionalDate(value.last_attempt_at) &&
    isOptionalDate(value.last_usable_at) && isOptionalDate(value.last_complete_at) &&
    (value.retry_at === undefined || isOptionalDate(value.retry_at)) &&
    (value.latest_event_at === undefined || isOptionalDate(value.latest_event_at)) &&
    (value.latest_event_title == null || typeof value.latest_event_title === 'string') &&
    (value.latest_event_url == null || isGitHubUrl(value.latest_event_url))
}

function isItem(value: unknown): value is PortfolioItem {
  return isRecord(value) && typeof value.id === 'string' && typeof value.repository_id === 'string' &&
    (value.kind === 'release' || value.kind === 'pull_request') && typeof value.title === 'string' &&
    (value.url === null || isGitHubUrl(value.url)) && isDate(value.created_at) && isOptionalDate(value.published_at) &&
    isOptionalDate(value.merged_at) && isOptionalDate(value.closed_at) &&
    (value.prerelease === undefined || typeof value.prerelease === 'boolean')
}

function isPinMarker(value: unknown): value is PortfolioPinMarker {
  return isRecord(value) && typeof value.id === 'string' &&
    (value.item_id === null || typeof value.item_id === 'string') && isDate(value.created_at)
}

export function isPin(value: unknown): value is PortfolioPin {
  return isRecord(value) && typeof value.project_id === 'string' && typeof value.text === 'string' &&
    (value.anchor_title === null || typeof value.anchor_title === 'string') && isDate(value.updated_at) &&
    typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision > 0 && isPinMarker(value)
}

export function isPinPage(value: unknown, projectId: string): value is PortfolioPinPage {
  return isRecord(value) && (value.next_cursor === null || typeof value.next_cursor === 'string') &&
    Array.isArray(value.pins) && value.pins.every((pin: unknown) => isPin(pin) && pin.project_id === projectId)
}

export function isProject(value: unknown): value is PortfolioProject {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string' ||
      typeof value.tracked !== 'boolean' || !Array.isArray(value.pin_markers) || !value.pin_markers.every(isPinMarker) ||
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
  return marks.filter((mark) => Date.parse(mark.at) >= Date.parse(start) && Date.parse(mark.at) <= Date.parse(end))
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at) || left.id.localeCompare(right.id))
}

export function timelineGroups(marks: TimelineMark[], start: string, end: string): TimelineMark[][] {
  const buckets: TimelineMark[][] = Array.from({ length: 8 }, () => [])
  const duration = Date.parse(end) - Date.parse(start)
  for (const mark of marks) {
    const index = Math.min(7, Math.floor((Date.parse(mark.at) - Date.parse(start)) / duration * 8))
    buckets[index].push(mark)
  }
  return buckets
}
