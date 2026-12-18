import { createContext } from 'react'

import { API_ENDPOINTS } from '../lib/api'
import { isRecord } from './data'
import { ProjectRequestError, projectRequest, type ReferenceLinkPolicy } from './projectChoices'
import { githubRequestDeadline } from './requests'
import type { Portfolio, RepositoryLink } from './types'

export const IssueLinkContext = createContext<ReferenceLinkPolicy['recordRepositoryLinks'] | null>(null)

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
  number: number | string
  labels: string[]
  milestone: string | null
  body: string
  url: string
}

export function issueNumber({ repository, url }: IssueSource) {
  const match = /^https:\/\/github\.com\/([a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+)\/issues\/([1-9]\d*)$/.exec(url)
  if (!match || repository.link.url !== `https://github.com/${match[1]}` || /\/\.{1,2}$/.test(match[1])) return null
  const number = Number(match[2])
  if (Number.isSafeInteger(number)) return number
  return match[2].length <= 19 && BigInt(match[2]) < 2n ** 63n ? match[2] : null
}

export class IssueRepositoryChanged extends ProjectRequestError {
  readonly link: RepositoryLink

  constructor(link: RepositoryLink) {
    super(409)
    this.link = link
  }
}

export async function readIssue(source: IssueSource, signal: AbortSignal): Promise<IssueDetail> {
  const { mode, projectId, itemId, repository, url } = source
  const path = `${API_ENDPOINTS.portfolio}/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(itemId)}`
  const response = await projectRequest(path, signal, mode, undefined, githubRequestDeadline)
  const expected = issueNumber(source)
  // Preserve the exact JSON integer token for historical numbers beyond Number.MAX_SAFE_INTEGER.
  const value: unknown = typeof expected === 'string'
    ? JSON.parse(await response.text(), (key, token: unknown, context?: { source?: string }) =>
      key === 'number' ? typeof token === 'number' && context?.source === expected ? expected : null : token)
    : await response.json()
  if (!isRecord(value) || value.item_id !== itemId || value.repository_id !== repository.id ||
      expected === null || value.number !== expected ||
      typeof value.repository !== 'string' || typeof value.url !== 'string' ||
      typeof value.link_revision !== 'number' || !Number.isSafeInteger(value.link_revision)) {
    throw new ProjectRequestError(409)
  }
  const link = { revision: value.link_revision, url: `https://github.com/${value.repository}` }
  if (link.revision > repository.link.revision &&
      issueNumber({ ...source, repository: { id: repository.id, link }, url: value.url }) === value.number) {
    throw new IssueRepositoryChanged(link)
  }
  if (link.revision !== repository.link.revision || link.url !== repository.link.url || value.url !== url) {
    throw new ProjectRequestError(409)
  }
  if (typeof value.title !== 'string' || typeof value.body !== 'string' ||
      (value.state !== 'open' && value.state !== 'closed') ||
      !Array.isArray(value.labels) || !value.labels.every((label: unknown) => typeof label === 'string') ||
      (value.milestone !== null && typeof value.milestone !== 'string')) {
    throw new Error('Invalid issue detail')
  }
  const { title, state, labels, milestone, body } = value
  return { title, state, repository: value.repository, number: expected, labels, milestone, body, url }
}

export function issueProblem(error: unknown) {
  if (error instanceof ProjectRequestError) {
    switch (error.status) {
      case 403: return 'You do not have permission to read this issue.'
      case 404: return 'This issue is unavailable.'
      case 409: return 'The repository or issue changed. Reload Projects.'
      case 412: return 'Portfolio mode changed. Reload Projects.'
      case 423: return 'The repository is busy. Try again shortly.'
      case 429: return 'GitHub is limiting requests. Try again later.'
      case 503: break
      default: return 'The issue could not be loaded.'
    }
  }
  return 'You may be offline or GitHub is unreachable. Try again later.'
}
