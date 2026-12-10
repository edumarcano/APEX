export type CoverageStatus = 'never_checked' | 'complete' | 'partial' | 'failed'

export interface PortfolioRepository {
  id: string
  full_name: string
  url: string | null
  status: CoverageStatus
  reason_code: string
  last_attempt_at: string | null
  last_usable_at: string | null
  last_complete_at: string | null
  retry_at?: string | null
  latest_event_at?: string | null
  latest_event_title?: string | null
  latest_event_url?: string | null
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
  prerelease?: boolean
}

export interface PortfolioPinMarker {
  id: string
  item_id: string | null
  created_at: string
}

export interface PortfolioPin extends PortfolioPinMarker {
  project_id: string
  anchor_title: string | null
  text: string
  updated_at: string
  revision: number
}

export interface PortfolioPinPage {
  pins: PortfolioPin[]
  next_cursor: string | null
}

export interface PortfolioProject {
  id: string
  name: string
  order: number
  tracked: boolean
  repositories: PortfolioRepository[]
  items: PortfolioItem[]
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
