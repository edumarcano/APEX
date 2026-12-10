import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { portfolioFixture } from '../test/portfolioFixture'
import { isOpenWorkPage, mergeRepositoryLinks, projectMarks, timelineGroups, timelineWeeks } from './data'

beforeEach(() => vi.stubEnv('TZ', 'America/New_York'))
afterEach(() => vi.unstubAllEnvs())

const time = (year: number, month: number, day: number, hour = 0) => new Date(year, month - 1, day, hour).toISOString()
const hour = 60 * 60 * 1000

it('requires revisioned, safe repository links for exactly the repositories covered by an open-work page', () => {
  const [{ repositories: [repo] }] = portfolioFixture().projects
  const repositoryIds = new Set([repo.id])
  const payload = { items: [], next_cursor: null, coverage: { [repo.id]: { ...repo, cached_count: 0, confirmed_count: 0 } } }
  expect(isOpenWorkPage({ ...payload, repository_links: { [repo.id]: { url: null, revision: 0 } } }, 'issue', repositoryIds)).toBe(true)
  expect(isOpenWorkPage(payload, 'issue', repositoryIds)).toBe(false)
  expect(isOpenWorkPage({ ...payload, repository_links: { other: { url: null, revision: 0 } } }, 'issue', repositoryIds)).toBe(false)
  expect(isOpenWorkPage({ ...payload, repository_links: { [repo.id]: { url: repo.url, revision: -1 } } }, 'issue', repositoryIds)).toBe(false)
  expect(isOpenWorkPage({ ...payload, repository_links: { [repo.id]: { url: 'https://github.com.example/project', revision: 0 } } },
    'issue', repositoryIds)).toBe(false)
})

it('resolves link observations per repository and holds an equal-revision conflict until a newer observation', () => {
  const first = { url: 'https://github.com/example/first', revision: 2 }
  const second = { url: 'https://github.com/example/second', revision: 4 }
  const conflicting = { url: 'https://github.com/example/changed', revision: 2 }
  const latest = { first, second }
  const disputed = mergeRepositoryLinks(latest, { first: conflicting, second: { url: null, revision: 3 } })
  expect(disputed).toEqual({ first: { url: null, revision: 2 }, second })
  expect(mergeRepositoryLinks(disputed, { first })).toBe(disputed)
  expect(mergeRepositoryLinks(disputed, { first: { ...conflicting, revision: 3 }, second: { url: null, revision: 5 } }))
    .toEqual({ first: { ...conflicting, revision: 3 }, second: { url: null, revision: 5 } })
})

function populatedWeeks(start: string, end: string, events: string[]) {
  const project = portfolioFixture().projects[0]
  const release = project.items[1]
  project.items = events.map((at, index) => ({ ...release, id: String(index), published_at: at }))
  return timelineGroups(projectMarks(project, start, end), timelineWeeks(start, end))
}

it('keeps local calendar headings stable across visits and includes the exact API cutoffs', () => {
  const start = '2026-10-14T20:00:00.000Z'
  const end = time(2026, 12, 9, 15)
  const dec2 = time(2026, 12, 2, 10)
  const dec7 = time(2026, 12, 7, 12)
  const dec8 = time(2026, 12, 8, 12)
  const groups = populatedWeeks(start, end, [
    '2026-10-14T19:59:59.999Z', start, dec2, dec7, dec8, end, '2026-12-09T20:00:00.001Z',
  ])
  expect(groups).toHaveLength(9)
  expect(groups[0].marks.map((mark) => mark.at)).toEqual([start])
  expect(groups.slice(-2).map((week) => [week.start, week.marks.map((mark) => mark.at)])).toEqual([
    [Date.parse(time(2026, 11, 30)), [dec2]],
    [Date.parse(time(2026, 12, 7)), [dec7, dec8, end]],
  ])

  const nextVisit = timelineWeeks('2026-10-15T20:00:00.000Z', time(2026, 12, 10, 15))
  expect(nextVisit).toEqual(groups.map(({ start, end, label }) => ({ start, end, label })))
})

it.each([
  ['spring DST', '2026-03-08T12:00:00Z', '2026-03-09T04:00:00.000Z', 167],
  ['fall DST', '2026-11-01T12:00:00Z', '2026-11-02T05:00:00.000Z', 169],
  ['the year boundary', '2026-12-31T12:00:00Z', '2027-01-04T05:00:00.000Z', 168],
])('starts a new week at Monday midnight across %s', (_boundary, start, monday, hours) => {
  const sunday = new Date(Date.parse(monday) - 1).toISOString()
  const groups = populatedWeeks(start, monday, [sunday, monday])
  expect(groups.map((week) => week.marks.map((mark) => mark.at))).toEqual([[sunday], [monday]])
  expect(groups[0].end).toBe(groups[1].start)
  expect(groups[0].end - groups[0].start).toBe(hours * hour)
})
