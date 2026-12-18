import { afterEach, expect, it, vi } from 'vitest'

import { API_ENDPOINTS } from '../lib/api'
import { portfolioFixture } from '../test/portfolioFixture'
import { repositoryLink } from './data'
import { queryProjectLibrary, type ProjectLibraryPage, type ProjectLibraryQuery, type ProjectLibraryRow } from './projectLibrary'

afterEach(() => vi.unstubAllGlobals())

const [repo] = portfolioFixture().projects[0].repositories
const repository = { id: repo.id, full_name: repo.full_name, link: repositoryLink(repo) }
const coverage = { ...repo, cached_count: 4, confirmed_count: 2 }
const row: ProjectLibraryRow = {
  key: { kind: 'github', id: 'item' }, source: 'github', title: 'Review', reference_id: 'saved',
  in_focus: true, start_here: false, waiting: true, available: true, state: 'open',
  updated_at: repo.last_usable_at, time_kind: 'updated', repository, item_kind: 'pull_request',
  number: null, number_label: '#9007199254740993', draft: true, anchor_title: null, anchor_id: null, review_version: null,
}
const page: ProjectLibraryPage = {
  revision: 3, desk_revision: 2, rows: [row], total: 26, next_cursor: 'next',
  coverage: { [repo.id]: { issue: coverage, pull_request: coverage } },
  repository_links: { [repo.id]: repository.link },
}

function request(response: Response, query: ProjectLibraryQuery = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(response)
  vi.stubGlobal('fetch', fetch)
  const controller = new AbortController()
  const recordRepositoryLinks = vi.fn((_mode, links) => links)
  const result = queryProjectLibrary('a/b', 'sandbox', query, controller.signal, { repositoryLinksByMode: {}, recordRepositoryLinks })
  return { fetch, controller, recordRepositoryLinks, result }
}

it('posts private filters and continuation only in JSON and preserves exact number labels and scoped coverage', async () => {
  const query: ProjectLibraryQuery = {
    scope: 'pull_requests', query: 'private & #1', source: 'github', state: 'draft',
    sort: 'oldest', group_by_source: true, cursor: 'opaque',
  }
  const scoped = { ...page, coverage: { [repo.id]: { pull_request: coverage } } }
  const { fetch, recordRepositoryLinks, result } = request(Response.json(scoped), query)
  await expect(result).resolves.toEqual(scoped)
  const [url, init] = fetch.mock.calls[0]
  expect(url).toBe(`${API_ENDPOINTS.portfolio}/projects/a%2Fb/library/query`)
  expect(init).toMatchObject({
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-APEX-Portfolio-Mode': 'sandbox' },
  })
  expect(JSON.parse(String(init?.body))).toEqual(query)
  expect(recordRepositoryLinks).toHaveBeenCalledWith('sandbox', page.repository_links)
})

it('accepts versioned pending notes and pins sharing a raw ID without repository data', async () => {
  const pin: ProjectLibraryRow = {
    ...row, key: { kind: 'pin', id: 'shared' }, source: 'pins', state: 'note',
    repository: null, item_kind: null, number_label: null, draft: null,
  }
  const note: ProjectLibraryRow = {
    ...pin, key: { kind: 'notion', id: 'shared' }, source: 'notion', state: 'review', review_version: 'version',
    anchor_title: null, anchor_id: null, updated_at: null, time_kind: null, reference_id: null, in_focus: false, waiting: false,
  }
  const mixed = { ...page, rows: [pin, note], total: 2, next_cursor: null, coverage: {}, repository_links: {} }
  await expect(request(Response.json(mixed)).result).resolves.toEqual(mixed)
})

it.each([
  ['unsafe numeric ID', { rows: [{ ...row, number: Number.MAX_SAFE_INTEGER + 1, number_label: '#9007199254740992' }] }],
  ['mismatched identity', { rows: [{ ...row, source: 'pins' }] }],
  ['duplicate identity', { rows: [row, row] }],
  ['conflicting link', { repository_links: { [repo.id]: { url: null, revision: 1 } } }],
  ['unscoped coverage', { coverage: { other: page.coverage[repo.id] } }],
  ['missing feed', { coverage: { [repo.id]: { issue: coverage } } }],
  ['invalid feed counts', { coverage: { [repo.id]: { issue: { ...coverage, confirmed_count: 5 }, pull_request: coverage } } }],
  ['missing revision', { desk_revision: undefined }],
  ['invalid local total', { total: 0 }],
] as const)('rejects %s before recording links', async (_label, override) => {
  const { result, recordRepositoryLinks } = request(Response.json({ ...page, ...override }))
  await expect(result).rejects.toThrow()
  expect(recordRepositoryLinks).not.toHaveBeenCalled()
})

it.each([{ scope: 'pins' }, { source: 'pins' }] as const)('checks anchor visibility for %o', async query => {
  const pin: ProjectLibraryRow = {
    ...row, key: { kind: 'pin', id: 'pin' }, source: 'pins', state: 'note', anchor_title: 'Issue', anchor_id: 'item',
    item_kind: null, number_label: null, draft: null,
  }
  const pins = { ...page, rows: [pin], total: 1, next_cursor: null, coverage: {} }
  await expect(request(Response.json(pins), query).result).resolves.toEqual(pins)
  const { recordRepositoryLinks, result } = request(Response.json(pins), query)
  recordRepositoryLinks.mockReturnValue({ [repo.id]: { url: null, revision: repository.link.revision + 1 } })
  await expect(result).rejects.toThrow()
  const missing = { ...pins, repository_links: {}, rows: [{ ...pin, repository: null }] }
  await expect(request(Response.json(missing), query).result).rejects.toThrow()
})

it('discards a late result when the shared repository policy has already blocked its link', async () => {
  const { recordRepositoryLinks, result } = request(Response.json(page))
  recordRepositoryLinks.mockReturnValue({ [repo.id]: { url: null, revision: repository.link.revision + 1 } })
  await expect(result).rejects.toThrow()
})

it('cancels the fetch and ignores a late page after the caller leaves', async () => {
  const { controller, fetch, result, recordRepositoryLinks } = request(Response.json(page))
  controller.abort()
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(recordRepositoryLinks).not.toHaveBeenCalled()
})

it.each([404, 409, 412, 422])('propagates status %i without replaying the query', async status => {
  const { fetch, result } = request(new Response(null, { status }))
  await expect(result).rejects.toMatchObject({ status })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('rejects paginated or mismatched results for an exact Library key', async () => {
  const single = { ...page, total: 1, next_cursor: null }
  await expect(request(Response.json(single), { key: row.key }).result).resolves.toEqual(single)
  await expect(request(Response.json(page), { key: row.key }).result).rejects.toThrow()
  await expect(request(Response.json(single), { key: { kind: 'pin', id: row.key.id } }).result).rejects.toThrow()
})
