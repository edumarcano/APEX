import { fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { installDialogStub } from '../test/portfolioFixture'
import { GeneralThoughts } from './GeneralThoughts'
import { ProjectBoard } from './ProjectBoard'
import { workspaceClient } from './workspaceData'
import type { Thought } from './types'

const earlier: Thought = {
  id: 'a',
  text: 'Original',
  project_id: 'p',
  group_id: null,
  bookmarked: false,
  decision_version: null,
  revision: 9,
  text_version: 1,
  archived: false,
  intent: 'note',
  links: [],
  scheduled_at: null,
  created_at: '2026-12-01T00:00:00Z',
  edited_at: null,
}
const later: Thought = {
  ...earlier,
  id: 'b',
  text: 'Changed text',
  revision: 2,
  text_version: 2,
  edited_at: '2026-12-13T00:00:00Z',
  group_id: 'g',
}
function screenFor(notes: Thought[], filter = '', develop = vi.fn()) {
  return (
    <ProjectBoard
      id="p"
      board={{ groups: [{ id: 'g', name: 'Reef' }], references: [], thoughts: notes }}
      client={workspaceClient('production', vi.fn())}
      refresh={vi.fn()}
      notes={notes}
      filter={filter}
      setFilter={vi.fn()}
      develop={develop}
      inbox={null}
    />
  )
}
it('uses text recency until an explicit bookmark wins and never resumes archived text', () => {
  const { rerender } = render(screenFor([earlier, later]))
  expect(screen.getByRole('heading', { name: later.text })).toBeVisible()
  rerender(screenFor([{ ...earlier, bookmarked: true }, later]))
  expect(screen.getByRole('heading', { name: earlier.text })).toBeVisible()
  rerender(screenFor([earlier, { ...later, completed: true }]))
  expect(screen.getByRole('heading', { name: earlier.text })).toBeVisible()
  rerender(screenFor([earlier, { ...later, archived: true }]))
  expect(screen.getByRole('heading', { name: earlier.text })).toBeVisible()
})
it('retains selected sources across group changes and passes the latest revisions to the composer', () => {
  const develop = vi.fn()
  const view = (filter: string) => screenFor([earlier, later], filter, develop)
  const { rerender } = render(view('unsorted'))
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  click('Select')
  click('Select Original')
  rerender(view('g'))
  click('Select Changed text')
  const updated = { ...earlier, revision: 10, text: 'Edited after selection' }
  rerender(screenFor([updated, later], 'g', develop))
  click('Develop idea')
  expect(develop).toHaveBeenCalledWith([updated, later])
})

it('requires a fresh impact preview and explicit confirmation before erasure', async () => {
  installDialogStub()
  const proof = 'a'.repeat(64)
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({
    name: 'Project', thoughts: 1, versions: 1, references: 0, drafts: 0, proof,
  })).mockResolvedValueOnce(Response.json({ deleted: true }))
  vi.stubGlobal('fetch', fetch)
  try {
    render(screenFor([{ ...earlier, archived: true }]))
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))
    const dialog = await screen.findByRole('dialog', { name: 'Confirm permanent deletion' })
    expect(fetch).toHaveBeenCalledTimes(1)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(fetch.mock.calls[1][0]).toContain('thought=a&confirm=' + proof)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('drops the General Undo affordance after a completed thought is filed', async () => {
  const client = workspaceClient('production', vi.fn())
  const note = { ...earlier, project_id: null }
  const completed = { ...note, completed: true, revision: note.revision + 1 }
  const commit = vi.spyOn(client, 'commit').mockResolvedValue([completed])
  const merge = vi.fn()
  const view = (notes: Thought[]) => (
    <GeneralThoughts
      client={client}
      inspection={{ editor: vi.fn(), update: vi.fn(), hasDraft: () => false, ask: vi.fn() }}
      notes={notes}
      projects={[]}
      merge={merge}
      file={vi.fn()}
      moving={false}
      fileError=""
      refresh={vi.fn()}
    />
  )
  const { rerender } = render(view([note]))
  fireEvent.click(screen.getByRole('button', { name: note.text }))
  fireEvent.click(screen.getByRole('button', { name: 'Complete' }))
  await waitFor(() => expect(merge.mock.calls[0]?.[0]).toEqual(completed))
  expect(commit).toHaveBeenCalledWith('organize', expect.objectContaining({
    action: 'complete', project_id: null, thoughts: [{ id: note.id, revision: note.revision }],
  }))
  rerender(view([completed]))
  expect(screen.getByRole('button', { name: 'Undo change' })).toBeEnabled()
  rerender(view([]))
  expect(screen.queryByRole('button', { name: 'Undo change' })).toBeNull()
})
