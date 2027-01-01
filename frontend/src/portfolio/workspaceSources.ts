import { readPortfolio, repositoryDue } from './usePortfolio'
import { API_ENDPOINTS } from '../lib/api'
import { githubRequestDeadline } from './requests'
import { isRecord, isRepository, mergeRepositoryLinks, repositoryLink } from './data'
import { readIssue, type IssueSource } from './issueDetail'
import {
  guardReferenceLink,
  parseDesk,
  parseProjectReferences,
  placementWrite,
  projectChoiceUrls,
  projectRequest,
  ProjectRequestError,
  projectWrite,
  type ProjectReference,
  type ReferenceLinkPolicy,
  type ReferenceSource,
} from './projectChoices'
import { queryProjectLibrary, type ProjectLibraryQuery, type ProjectLibraryRow } from './projectLibrary'
import type { Portfolio, ThoughtLink } from './types'

export type LibraryPageText = { title: string; blocks: [string, string][]; excerpt: boolean }
function parsePageText(value: unknown): LibraryPageText {
  if (
    !isRecord(value) ||
    typeof value.title !== 'string' ||
    typeof value.excerpt !== 'boolean' ||
    !Array.isArray(value.blocks) ||
    value.blocks.length > 100 ||
    !value.blocks.every((b) => Array.isArray(b) && b.length === 2 && b.every((v) => typeof v === 'string'))
  ) {
    throw new Error('Invalid Notion page')
  }
  return { title: value.title, blocks: value.blocks, excerpt: value.excerpt }
}

type Desk = ReturnType<typeof parseDesk>
export type Source = {
  link: ThoughtLink
  title: string
  label: string
  url?: string | null
  available: boolean
  saved?: ProjectReference
  issue?: IssueSource
  updated?: string | null
}
export function sameLink(a: ThoughtLink, b: ThoughtLink) {
  return a.kind === b.kind && a.target === b.target
}

export function fromReference(ref: ProjectReference): Source {
  const { source, url } = ref
  const host = url && URL.canParse(url) ? new URL(url).hostname : ''
  const number =
    source.kind === 'github' && url && ref.item_kind !== 'release' ? url.split('/').at(-1) : undefined
  const label =
    source.kind === 'local_file'
      ? 'Document'
      : source.kind === 'github'
        ? ['GitHub ' + (ref.item_kind?.replace('_', ' ') ?? ''), ref.state, ref.repository?.full_name]
            .filter(Boolean)
            .join(' · ')
        : source.kind === 'pin'
          ? 'Pin'
          : /(^|\.)notion\.(so|site)$/i.test(host)
            ? 'Notion'
            : url
              ? 'Link'
              : 'Thread'
  return {
    link:
      source.kind === 'github'
        ? { kind: 'item', target: source.item_id }
        : { kind: 'reference', target: ref.id },
    title: number && !ref.title.startsWith('#' + number) ? '#' + number + ' · ' + ref.title : ref.title,
    label,
    url,
    available: ref.available,
    saved: ref,
  }
}

function github(row: ProjectLibraryRow, projectId: string, mode: Portfolio['mode']): Source {
  const { repository, number_label: number, item_kind: kind } = row
  const base = repository?.link.url
  const url =
    base && number && (kind === 'issue' || kind === 'pull_request')
      ? base + (kind === 'issue' ? '/issues/' : '/pull/') + number.slice(1)
      : null
  return {
    link: { kind: 'item', target: row.key.id },
    title: (number && !row.title.startsWith(number) ? number + ' · ' : '') + row.title,
    label: ['GitHub ' + (kind?.replace('_', ' ') ?? ''), row.state, repository?.full_name]
      .filter(Boolean)
      .join(' · '),
    url,
    available: row.available,
    updated: row.updated_at,
    issue:
      kind === 'issue' && url && repository && row.available
        ? { projectId, mode, itemId: row.key.id, repository, url }
        : undefined,
  }
}

export function workspaceSources(
  mode: Portfolio['mode'],
  invalidate: () => void,
  stamp = (url: string) => url,
  beginSync?: import('./crest').BeginSync,
) {
  const policy: ReferenceLinkPolicy = {
    repositoryLinksByMode: {},
    recordRepositoryLinks(scope, links) {
      return (policy.repositoryLinksByMode[scope] = mergeRepositoryLinks(
        policy.repositoryLinksByMode[scope] ?? {},
        links,
      ))
    },
  }
  const current = (init: RequestInit) => ({
    ...init, headers: { ...init.headers, 'X-APEX-Workspace': '1' },
  })
  async function checked<T>(fn: () => Promise<T>) {
    try {
      return await fn()
    } catch (error) {
      if (error instanceof ProjectRequestError && error.status === 412) invalidate()
      throw error
    }
  }
  const repositories = (id: string) =>
    API_ENDPOINTS.portfolio + '/workspace/projects/' + encodeURIComponent(id) + '/repositories'
  async function refreshRepository(id: string, signal = new AbortController().signal) {
    return checked(async () => {
      const url = API_ENDPOINTS.portfolio + '/repositories/' + encodeURIComponent(id) + '/refresh'
      const finish = beginSync?.()
      let failed = true
      try {
        const res = await projectRequest(url, signal, mode, { method: 'POST' }, githubRequestDeadline)
        const row: unknown = await res.json()
        if (!isRepository(row) || row.id !== id) throw new Error('Invalid repository')
        policy.recordRepositoryLinks(mode, { [id]: repositoryLink(row) })
        failed = row.status === 'failed' || row.status === 'partial'
      } finally {
        finish?.(failed && !signal.aborted)
      }
    })
  }
  return {
    mode,
    refreshRepository,
    async refreshDue(active: Set<string>, signal: AbortSignal) {
      if (mode !== 'production' || !active.size) return
      const portfolio = await readPortfolio(signal)
      if (portfolio.mode !== mode) return invalidate()
      for (const project of portfolio.projects) {
        if (!project.tracked || !active.has(project.id)) continue
        for (const repo of project.repositories) {
          signal.throwIfAborted()
          const now = Date.now()
          if (Date.parse(repo.retry_at ?? '') > now || !repositoryDue(repo, now)) continue
          try {
            await refreshRepository(repo.id, signal)
          } catch (error) {
            if (error instanceof ProjectRequestError && [412, 429].includes(error.status)) return
          }
        }
      }
    },
    inventory(id: string, signal: AbortSignal) {
      return checked(async () => {
        const [rows, list] = await Promise.all(
          [repositories(id), projectChoiceUrls(id).references].map(
            async (url) => (await projectRequest(url, signal, mode)).json() as Promise<unknown>,
          ),
        )
        signal.throwIfAborted()
        if (!Array.isArray(rows) || !rows.every(isRepository)) throw new Error('Invalid repository list')
        policy.recordRepositoryLinks(mode, Object.fromEntries(rows.map((r) => [r.id, repositoryLink(r)])))
        const { references, revision } = parseProjectReferences(list, id, mode, policy)
        return {
          repositories: rows,
          revision,
          files: references.filter(
            (r) => r.source.kind === 'local_file' || (r.source.kind === 'link' && r.url),
          ),
        }
      })
    },
    attach(id: string, repository: string) {
      return checked(async () => {
        const response = await projectRequest(
          repositories(id), new AbortController().signal, mode, projectWrite('POST', { repository }),
        )
        if (mode !== 'production') return
        const row: unknown = await response.json()
        if (isRecord(row) && typeof row.repository_id === 'string') {
          // The link has committed even if the first check is offline.
          await refreshRepository(row.repository_id).catch(() => {})
        }
      })
    },
    revise(id: string, revision: number, ref: string, change?: { source: ReferenceSource; title?: string }) {
      return checked(async () => {
        const url = projectChoiceUrls(id).reference(ref)
        const request = change
          ? projectWrite('PUT', { expected_revision: revision, ...change })
          : { method: 'DELETE' }
        await projectRequest(
          stamp(change ? url : url + '?expected_revision=' + revision),
          new AbortController().signal,
          mode,
          current(request),
        )
      })
    },
    snapshot(id: string, signal: AbortSignal) {
      return checked(async () => {
        const urls = projectChoiceUrls(id)
        const [list, view] = await Promise.all(
          [urls.references, urls.desk].map(async (url) => (await projectRequest(url, signal, mode)).json()),
        )
        signal.throwIfAborted()
        const { references, revision } = parseProjectReferences(list, id, mode, policy)
        const desk = parseDesk(view, id, mode, policy)
        if (desk.revision !== revision) throw new ProjectRequestError(409)
        const latest = policy.repositoryLinksByMode[mode] ?? {}
        return { references: references.map((r) => guardReferenceLink(r, latest)), desk }
      })
    },
    page(id: string, query: string, cursor: string | null, signal: AbortSignal, item?: string,
      filters?: ProjectLibraryQuery) {
      return checked(async () => {
        const result = await queryProjectLibrary(
          id,
          mode,
          { ...filters, source: 'github', query, cursor, key: item ? { kind: 'github', id: item } : undefined },
          signal,
          policy,
        )
        return {
          rows: result.rows.map((row) => github(row, id, mode)),
          next: result.next_cursor,
          total: result.total,
          coverage: result.coverage,
          repositories: result.repository_links,
          revision: result.revision,
          deskRevision: result.desk_revision,
        }
      })
    },
    notion(id: string, ref: string, revision: number, signal: AbortSignal) {
      return checked(async () => {
        const url =
          projectChoiceUrls(id).notion +
          '/preview/' +
          encodeURIComponent(ref) +
          '?expected_revision=' +
          revision
        const response = await projectRequest(url, signal, mode, { method: 'POST' }, 30000)
        const value: unknown = await response.json()
        signal.throwIfAborted()
        return parsePageText(value)
      })
    },
    detail(source: IssueSource, signal: AbortSignal) {
      return checked(() => readIssue(source, signal))
    },
    place(id: string, desk: Desk, source: Source, removeId?: string) {
      return checked(async () => {
        const urls = projectChoiceUrls(id)
        const revision = { revision: desk.revision, desk_revision: desk.desk_revision }
        const keep = (ref: string | null) => (ref === removeId ? null : ref)
        // An explicit saved alias has its own display identity. The placement endpoint
        // deduplicates GitHub items and would silently reuse a different visible alias.
        const append = !removeId && source.saved?.source.kind === 'github' ? source.saved.id : undefined
        const write =
          removeId || append
            ? projectWrite('PUT', {
                ...revision,
                items: [
                  ...desk.items.filter((r) => r.id !== removeId).map((r) => r.id),
                  ...(append ? [append] : []),
                ],
                start_here_id: keep(desk.start_here_id),
                waiting_id: keep(desk.waiting?.reference_id ?? null),
              })
            : placementWrite({
                ...revision,
                sources: [
                  source.saved
                    ? { kind: 'reference', id: source.saved.id }
                    : { kind: 'github', id: source.link.target },
                ],
              })
        const res = await projectRequest(
          stamp(removeId || append ? urls.desk : urls.placements),
          new AbortController().signal,
          mode,
          current(write),
        )
        return parseDesk(await res.json(), id, mode, policy)
      })
    },
    add(id: string, revision: number, source: ReferenceSource, title?: string) {
      return checked(async () => {
        await projectRequest(
          stamp(projectChoiceUrls(id).references),
          new AbortController().signal,
          mode,
          current(projectWrite('POST', { expected_revision: revision, source, title })),
        )
      })
    },
  }
}
export type SourceClient = ReturnType<typeof workspaceSources>
