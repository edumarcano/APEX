import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { LynxBriefing } from '../components/LynxBriefing'
import { lynxClient } from '../lib/lynx'
import { LibraryWorkspace } from './LibraryWorkspace'
import { LynxContext } from './lynxContext'
import type { ProjectReference } from './projectChoices'

afterEach(() => vi.unstubAllGlobals())

it.each([['github', true], ['pin', true], ['github', false]] as const)(
  'inspects a cited %s reference with its own placement (on Desk %s)', async (kind, placed) => {
  const selected: ProjectReference = {
    id: 'chosen', project_id: 'atlas', title: 'Saved', available: true, repository: null, url: null,
    source: kind === 'github' ? { kind, item_id: 'target' } : { kind, pin_id: 'target' },
  }
  const key = { kind, id: 'target' }
  const row = {
    key, source: kind === 'github' ? 'github' : 'pins', title: 'Target', item_kind: kind === 'github' ? 'issue' : null,
    number: null, number_label: null, draft: null, state: kind === 'github' ? 'open' : 'note', available: true,
    repository: null, updated_at: null, time_kind: null, anchor_title: null, anchor_id: null, review_version: null,
    reference_id: 'first', in_focus: true, start_here: true, waiting: true,
  }
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/references')) return Response.json({ revision: 1, start_here_id: 'first', references: [selected] })
    const query = JSON.parse(String(init?.body))
    const rows = query.key?.kind === kind && query.key.id === key.id ? [row] : []
    return Response.json({ revision: 1, desk_revision: 1, total: rows.length, rows, next_cursor: null, coverage: {}, repository_links: {} })
  }))
  const renderInspector = vi.fn(() => <p>Inspected</p>)
  const items = [{ ...selected, id: 'first' }, ...(placed ? [selected] : [])]
  render(<LynxContext value={{ open: vi.fn(), acknowledge: vi.fn(),
    citation: { project_id: 'atlas', item_kind: 'reference', item_id: selected.id, requestId: 1 } }}>
    <LibraryWorkspace projectId="atlas" mode="demo" version="1" managing={false} visit={{ session: {} }}
      items={items} startHereId="first" waiting={placed ? { reference_id: selected.id, reason: null } : null}
      searchRequest={0} busy={false}
      linkPolicy={{ repositoryLinksByMode: {}, recordRepositoryLinks: (_, links) => links }}
      layout={{ width: 35, collapsed: false, libraryWidth: 37, activityWidth: 38, presentation: 'list', save: vi.fn() }}
      onLibrary={vi.fn()} onBatch={vi.fn()} onCursorConflict={vi.fn()} renderInspector={renderInspector} />
  </LynxContext>)
  await screen.findByText('Inspected')
  expect(renderInspector).toHaveBeenCalledWith(expect.objectContaining({
    key, reference_id: selected.id, start_here: false, waiting: placed, in_focus: placed,
  }), expect.any(Function))
})

it('opens each cited source directly by keyboard and keeps inaccessible evidence in the briefing', async () => {
  const user = userEvent.setup()
  const client = lynxClient('demo', 'atlas', vi.fn())
  const onCitation = vi.fn()
  const identity = { project_id: 'atlas', item_kind: 'reference', item_id: 'chosen' }
  const evidence_ids = ['other', 'saved', 'slow']
  let finish!: (response: Response) => void
  const slow = new Promise<Response>(resolve => { finish = resolve })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => {
    if (String(url).includes('/slow?')) return slow
    if (String(url).includes('/evidence/')) return Response.json({ ...identity, source: 'desk',
      project_id: String(url).includes('/other?') ? 'elsewhere' : 'atlas' })
    return Response.json({ id: 'session', presented_at: '2026-01-01', evidence_ids,
      configuration: { profile: { id: 'daily', label: 'Daily' }, execution_kind: 'demo' },
      artifact: { created_at: '2026-01-01', coverage: [], limitations: [], sections: [{ id: 'section', title: 'Desk',
        items: [{ id: 'item', title: 'Next steps', category: 'analysis', record_references: [], evidence_ids }] }] } })
  }))
  const session = await client.session('session', new AbortController().signal)
  render(<LynxBriefing session={session} client={client} projectId="atlas" onCitation={onCitation} />)
  await user.click(screen.getByRole('button', { name: /open source 1 for Next steps/i }))
  expect(await screen.findByText(/item unavailable/i)).toBeVisible()
  expect(onCitation).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: /open source 3 for Next steps/i }))
  screen.getByRole('button', { name: /open source 2 for Next steps/i }).focus()
  await user.keyboard('{Enter}')
  expect(onCitation).toHaveBeenCalledWith(identity)
  await act(async () => finish(Response.json({ ...identity, item_id: 'late', source: 'desk' })))
  expect(onCitation).toHaveBeenCalledTimes(1)
})
