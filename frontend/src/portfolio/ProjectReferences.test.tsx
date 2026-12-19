import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { ProjectReferences } from './ProjectReferences'
import type { ProjectReference } from './projectChoices'

function link(id: string, host: string): ProjectReference {
  const url = 'https://' + host + '/documents?secret=token-' + id + '#fragment'
  return { id, project_id: 'sample', title: 'Plan', source: { kind: 'link', locator: url }, url, available: true, repository: null }
}

function open(references: ProjectReference[]) {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ revision: 1, start_here_id: null, references }))
  vi.stubGlobal('fetch', fetch)
  const onStart = vi.fn()
  const view = (query: string) => <ProjectReferences mode="demo" projectId="sample" onPin={vi.fn()} onBack={vi.fn()}
    linkPolicy={{ repositoryLinksByMode: {}, recordRepositoryLinks: () => ({}) }}
    library={{ query, onStart, onRefresh: vi.fn(), busy: false, placement: () => null }} />
  const { rerender } = render(view(''))
  return { fetch, onStart, search: (query: string) => rerender(view(query)) }
}

afterEach(() => vi.unstubAllGlobals())

it('checks saved pin status before offering a role', async () => {
  open([{ ...link('ref', 'example.org'), source: { kind: 'pin', pin_id: 'p' }, url: null, pin_completed: true }])
  expect(await screen.findByText(/Reopen this pin/)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Set as Start here' })).toBeNull()
})

it('prevents replacing a saved source with a blocked GitHub candidate', async () => {
  const { fetch } = open([link('a', 'example.org')])
  fetch.mockResolvedValueOnce(Response.json({
    candidates: [{ title: 'Restricted title', source: { kind: 'github', item_id: 'blocked' },
      available: false, repository: null, url: null }], has_more: false, coverage: {},
  }))
  fireEvent.click(await screen.findByRole('button', { name: 'Manage' }))
  fireEvent.click(screen.getByRole('button', { name: 'Replace source' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Source' }), { target: { value: 'github' } })
  expect(await screen.findByText('Source unavailable')).toBeVisible()
  expect(screen.queryByText('Restricted title')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Use this source' })).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('groups sources, distinguishes same-host links and discloses management for the selected row', async () => {
  const first = link('a', 'example.org')
  const second = link('b', 'example.org')
  const { onStart, search } = open([first, second, { ...first, id: 'c', url: null,
    source: { kind: 'link', locator: 'codex://private-thread?secret=token' } }])
  const links = await screen.findByRole('region', { name: 'Links' })
  const rows = within(links).getAllByRole('listitem', { name: /example.org/ })
  expect(rows[0].getAttribute('aria-label')).not.toEqual(rows[1].getAttribute('aria-label'))
  expect(screen.getByRole('region', { name: 'Threads' })).toHaveTextContent('codex')
  expect(document.body).not.toHaveTextContent(/secret|fragment|private-thread/)
  expect(screen.queryByText('Notion notes')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
  fireEvent.click(within(rows[1]).getByRole('button', { name: 'Manage' }))
  fireEvent.click(within(rows[1]).getByRole('button', { name: 'Set as Start here' }))
  expect(onStart).toHaveBeenCalledWith(second)
  fireEvent.keyDown(within(rows[1]).getByRole('button', { name: 'Remove' }), { key: 'Escape' })
  expect(screen.getByRole('heading', { name: 'Saved references' })).toHaveFocus()
  expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
  fireEvent.click(within(rows[1]).getByRole('button', { name: 'Manage' }))
  fireEvent.click(within(rows[1]).getByRole('button', { name: 'Remove' }))
  search('secret')
  expect(screen.getAllByRole('listitem')).toEqual([rows[1]])
  fireEvent.click(screen.getByRole('button', { name: 'Keep reference' }))
  expect(screen.queryByRole('listitem')).toBeNull()
})

it('searches all saved pages locally and resets paging when the query changes', async () => {
  const { search, fetch } = open(Array.from({ length: 15 }, (_, i) => link(String(i), 'source' + i + '.org')))
  const next = await screen.findByRole('button', { name: 'Next references' })
  expect(screen.queryByText(/source14.org/)).toBeNull()
  fireEvent.click(next)
  expect(screen.getByText(/source14.org/)).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Saved references' })).toHaveFocus()
  search(' SOURCE0.ORG ')
  expect(screen.getByText(/source0.org/)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Next references' })).toBeNull()
  search('')
  expect(screen.getByText(/source0.org/)).toBeVisible()
  expect(fetch).toHaveBeenCalledOnce()
})
