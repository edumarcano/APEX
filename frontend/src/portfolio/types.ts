export type CoverageStatus = 'never_checked' | 'complete' | 'partial' | 'failed'
export type ProjectFocus = 'active' | 'paused'
export const openWorkKinds = ['pull_request', 'issue'] as const
export type OpenWorkKind = typeof openWorkKinds[number]

export interface CollectionCoverage {
  status: CoverageStatus
  reason_code: string
  last_attempt_at: string | null
  last_usable_at: string | null
  last_complete_at: string | null
  retry_at?: string | null
}

export interface OpenWorkCoverage extends CollectionCoverage {
  cached_count: number
  confirmed_count: number
}

export interface OpenWorkItem {
  id: string
  repository_id: string
  kind: OpenWorkKind
  number: number
  title: string
  url: string | null
  updated_at: string
  draft: boolean | null
  confirmed: boolean
}

export interface OpenWorkPreview {
  coverage: OpenWorkCoverage
  items: OpenWorkItem[]
}

export interface RepositoryLink {
  url: string | null
  revision: number
}

export type RepositoryLinks = Record<string, RepositoryLink>

export interface OpenWorkPage {
  coverage: Record<string, OpenWorkCoverage>
  repository_links: RepositoryLinks
  items: OpenWorkItem[]
  next_cursor: string | null
}

export interface PortfolioRepository extends CollectionCoverage {
  id: string
  full_name: string
  url: string | null
  link_revision: number
  latest_event_at?: string | null
  latest_event_title?: string | null
  latest_event_url?: string | null
  open_work?: Record<OpenWorkKind, OpenWorkPreview>
}

export interface PortfolioItem {
  id: string
  repository_id: string
  kind: 'release' | 'pull_request'
  title: string
  url: string | null
  created_at: string
  published_at: string | null
  merged_at: string | null
  closed_at: string | null
  acknowledged: boolean
  prerelease?: boolean
  routine?: boolean | null
}

export interface PortfolioPinMarker {
  id: string
  item_id: string | null
  created_at: string
}

export const pinStatuses = ['note', 'next_up', 'done'] as const
export type PinStatus = typeof pinStatuses[number]

export interface PortfolioPin extends PortfolioPinMarker {
  project_id: string
  anchor_title: string | null
  text: string
  updated_at: string
  revision: number
  status: PinStatus
  source_url: string | null
}

export interface PortfolioPinPage {
  pins: PortfolioPin[]
  next_cursor: string | null
}

export interface PortfolioResumeEntry {
  project_id: string
  pin: PortfolioPin
  total: number
}

export interface PortfolioProject {
  id: string
  name: string
  order: number
  tracked: boolean
  focus: ProjectFocus
  repositories: PortfolioRepository[]
  items: PortfolioItem[]
  has_caught_up: boolean
  pin_count: number
  pin_markers: PortfolioPinMarker[]
}

export interface Portfolio {
  window_start: string
  window_end: string
  mode: 'demo' | 'sandbox' | 'production'
  projects: PortfolioProject[]
}

export interface TimelineMark {
  id: string
  item: PortfolioItem
  at: string
  label: string
}
