import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { installDialogStub } from '../test/portfolioFixture'
import { ProjectRequestError } from './projectChoices'
import { CreateLocalProject } from './ProjectManagement'
import { ProjectCatalog } from './ProjectCatalog'
import { workspaceClient } from './workspaceData'
import type { WorkspaceProject } from './types'

function catalog(initial: Awaited<ReturnType<ReturnType<typeof workspaceClient>['sources']['inventory']>> =
  { revision: 8, repositories: [], files: [] }) {
  installDialogStub()
  const client = workspaceClient('production', vi.fn())
  const manage = vi.spyOn(client, 'manage').mockResolvedValue(9)
  const inventory = vi
    .spyOn(client.sources, 'inventory')
    .mockResolvedValue(initial)
  vi.spyOn(client, 'logo').mockResolvedValue(null)
  const focus: WorkspaceProject = {
    id: 'a',
    name: 'Alpha',
    color: null,
    placement: 'focus',
    position: 0,
    revision: 3,
    completed_at: null,
  }
  const deck: WorkspaceProject = { ...focus, id: 'b', name: 'Beta', placement: 'deck' }
  const refresh = vi.fn().mockResolvedValue(undefined)
  render(
    <ProjectCatalog
      projects={[focus, deck]}
      revision={8}
      client={client}
      preview={() => null}
      create={vi.fn()}
      open={vi.fn()}
      close={vi.fn()}
      refresh={refresh}
    />,
  )
  return { manage, refresh, inventory, client }
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

it('keeps a pending rename bound to its original project when navigation is declined', async () => {
  const { manage, refresh } = catalog()
  click('Rename project')
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Night sky' } })
  click('Beta')
  click('Keep editing')
  click('Save changes')
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
  expect(manage).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'a', revision: 3 }),
    8,
    expect.objectContaining({ action: 'edit', name: 'Night sky' }),
    expect.any(String),
  )
})

it('requires an explicit choice before replacing the last focus and lets the owner cancel', async () => {
  const { manage, refresh } = catalog()
  click('Archive')
  expect(screen.getByRole('button', { name: 'Confirm archive' })).toBeDisabled()
  click('Cancel')
  expect(manage).not.toHaveBeenCalled()
  click('Archive')
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b' } })
  click('Confirm archive')
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
  expect(manage).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'a' }),
    8,
    { action: 'archive', replacement: 'b' },
    expect.any(String),
  )
})

it('keeps a stale source edit available to copy and never retargets it to a different project', async () => {
  const url = 'https://notion.so/first'
  const { inventory, client } = catalog({
    revision: 12,
    repositories: [],
    files: [
      {
        id: 'page',
        project_id: 'a',
        title: 'Outline',
        source: { kind: 'link', locator: url },
        url,
        available: true,
        repository: null,
      },
    ],
  })
  const revise = vi.spyOn(client.sources, 'revise').mockRejectedValue(new ProjectRequestError(409))
  fireEvent.click(screen.getByRole('button', { name: /Links & files/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Outline' }))
  fireEvent.change(screen.getByDisplayValue(url), { target: { value: 'https://notion.so/repaired' } })
  expect(inventory).toHaveBeenCalledOnce()
  click('Beta')
  click('Keep editing')
  click('Save changes')
  await screen.findByRole('alert')
  expect(screen.getByDisplayValue('https://notion.so/repaired')).toBeVisible()
  expect(revise).toHaveBeenCalledWith('a', 12, 'page', {
    source: { kind: 'link', locator: 'https://notion.so/repaired' },
    title: 'Outline',
  })
})

it('removes a saved link only after confirming the selected reference', async () => {
  const url = 'https://example.com/plan'
  const { client } = catalog({ revision: 8, repositories: [], files: [
    { id: 'plan', project_id: 'a', title: 'Plan', source: { kind: 'link', locator: url },
      url, available: true, repository: null },
  ] })
  const revise = vi.spyOn(client.sources, 'revise').mockResolvedValue(undefined)
  fireEvent.click(screen.getByRole('button', { name: /Links & files/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Plan' }))
  expect(revise).not.toHaveBeenCalled()
  click('Remove reference')
  await waitFor(() => expect(revise).toHaveBeenCalledWith('a', 8, 'plan'))
})

it('checks only due production repositories and keeps links when the initial refresh fails', async () => {
  const { portfolioFixture } = await import('../test/portfolioFixture')
  const data = portfolioFixture()
  data.mode = 'production'
  const repo = data.projects[0].repositories[0]
  repo.last_usable_at = null
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json(data))
    .mockResolvedValueOnce(Response.json({ ...repo, status: 'complete', reason_code: 'ok' }))
    .mockResolvedValueOnce(Response.json({ repository_id: 'new-repo' }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', fetch)
  try {
    const signal = new AbortController().signal
    for (const mode of ['demo', 'sandbox'] as const)
      await workspaceClient(mode, vi.fn()).sources.refreshDue(new Set(['project-a']), signal)
    expect(fetch).not.toHaveBeenCalled()
    const finish = vi.fn()
    const source = workspaceClient('production', vi.fn(), () => finish).sources
    await source.refreshDue(new Set(['project-a']), signal)
    expect(finish).toHaveBeenCalledWith(false)
    expect(fetch.mock.calls[1][0]).toContain('/repositories/repo-a/refresh')
    await source.attach('project-a', 'sample/example')
    expect(finish).toHaveBeenLastCalledWith(true)
    expect(fetch.mock.calls[3][0]).toContain('/repositories/new-repo/refresh')
  } finally {
    vi.unstubAllGlobals()
  }
})

it('rejects a renamed file before decoding and keeps creation available without a logo', async () => {
  const create = vi.fn().mockResolvedValue(undefined)
  const decode = vi.fn()
  vi.stubGlobal('createImageBitmap', decode)
  try {
    render(<CreateLocalProject create={create} first preview={() => null} />)
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Light' } })
    fireEvent.change(screen.getByLabelText('Project logo PNG'), {
      target: { files: [new File(['<svg></svg>'], 'picture.png', { type: 'image/png' })] },
    })
    await screen.findByRole('alert')
    expect(decode).not.toHaveBeenCalled()
    click('Create project')
    await waitFor(() => expect(create).toHaveBeenCalledWith('Light', expect.any(String), expect.any(String), undefined))
  } finally {
    vi.unstubAllGlobals()
  }
})
