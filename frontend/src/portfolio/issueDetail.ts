import { API_ENDPOINTS } from '../lib/api'
import { isRecord } from './data'
import { ProjectRequestError, projectRequest } from './projectChoices'
import type { Portfolio, RepositoryLink } from './types'

export type IssueSource = {
  mode: Portfolio['mode']
  projectId: string
  itemId: string
  repository: { id: string; link: RepositoryLink }
  url: string
}

export type IssueDetail = {
  title: string
  state: 'open' | 'closed'
  repository: string
  number: number
  labels: string[]
  milestone: string | null
  body: string
  url: string
}

export function issueNumber({ repository, url }: IssueSource) {
  const match = /^https:\/\/github\.com\/([a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+)\/issues\/([1-9]\d*)$/.exec(url)
  if (!match || repository.link.url !== `https://github.com/${match[1]}` || /\/\.{1,2}$/.test(match[1])) return null
  const number = Number(match[2])
  return Number.isSafeInteger(number) ? number : null
}

export async function readIssue(source: IssueSource, signal: AbortSignal): Promise<IssueDetail> {
  const { mode, projectId, itemId, repository, url } = source
  const path = `${API_ENDPOINTS.portfolio}/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(itemId)}`
  const response = await projectRequest(path, signal, mode)
  const value: unknown = await response.json()
  if (!isRecord(value) || value.item_id !== itemId || value.repository_id !== repository.id ||
      value.link_revision !== repository.link.revision || value.url !== url ||
      typeof value.repository !== 'string' || `https://github.com/${value.repository}` !== repository.link.url ||
      typeof value.number !== 'number' || value.number !== issueNumber(source) ||
      typeof value.title !== 'string' || typeof value.body !== 'string' ||
      (value.state !== 'open' && value.state !== 'closed') ||
      !Array.isArray(value.labels) || !value.labels.every((label: unknown) => typeof label === 'string') ||
      (value.milestone !== null && typeof value.milestone !== 'string')) {
    throw new ProjectRequestError(409)
  }
  const { title, state, number, labels, milestone, body } = value
  return { title, state, repository: value.repository, number, labels, milestone, body, url }
}

export function issueProblem(error: unknown) {
  if (error instanceof ProjectRequestError) {
    switch (error.status) {
      case 403: return 'You do not have permission to read this issue.'
      case 404: return 'This issue is unavailable.'
      case 409: return 'The repository or issue changed. Reload Projects.'
      case 412: return 'Portfolio mode changed. Reload Projects.'
      case 429: return 'GitHub is limiting requests. Try again later.'
      case 503: break
      default: return 'The issue could not be loaded.'
    }
  }
  return 'You may be offline or GitHub is unreachable. Try again later.'
}
