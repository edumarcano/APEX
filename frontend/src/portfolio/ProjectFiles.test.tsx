import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { installDialogStub } from '../test/portfolioFixture'
import { DeskLibrary } from './DeskLibrary'
import { ProjectCatalog } from './ProjectCatalog'
import { workspaceClient } from './workspaceData'
import { LibraryReader } from './LibraryReader'
import { workspaceSources } from './workspaceSources'
import { ProjectFileAction } from './ProjectFileAction'
import { ProjectReferences } from './ProjectReferences'
import { projectChoiceUrls, type ProjectReference } from './projectChoices'

const desktop = vi.hoisted(() => ({ pickProjectFile: vi.fn(), previewProjectFile: vi.fn(), openProjectFile: vi.fn() }))
vi.mock('../platform', () => ({ loadDesktopPlatform: async () => desktop }))
const source = { kind: 'local_file', binding_id: 'afddaac1-1c38-486f-ae29-997643aab9d1', filename: 'Plan 👩‍💻.md' } as const
const scope = { mode: 'production', projectId: 'sample' } as const
const saved: ProjectReference = {
  id: source.binding_id, project_id: scope.projectId, title: source.filename, source, available: true, url: null, repository: null,
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

function references(revision: number, included = false) {
  return Response.json({ revision, start_here_id: null, references: included ? [saved] : [] })
}

function renderReferences() {
  return render(<ProjectReferences {...scope} onPin={vi.fn()} onBack={vi.fn()}
    linkPolicy={{ repositoryLinksByMode: {}, recordRepositoryLinks: () => ({}) }} />)
}

it('reconciles a confirmed write after the following read fails', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  desktop.pickProjectFile.mockResolvedValueOnce(source)
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(references(3))
    .mockResolvedValueOnce(Response.json(saved, { status: 201 }))
    .mockRejectedValueOnce(new Error('Read unavailable'))
    .mockResolvedValueOnce(references(4, true))
  vi.stubGlobal('fetch', fetch)

  renderReferences()
  fireEvent.click(await screen.findByRole('button', { name: 'Attach file' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Reload references' }))
  expect(await screen.findByRole('button', { name: `Preview ${source.filename}` })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Set as Start here' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Retry attachment' })).toBeNull()
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
})

it('reuses the picker binding and the refreshed revision after a failed write', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  desktop.pickProjectFile.mockResolvedValueOnce(source)
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(references(3))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(references(4))
    .mockResolvedValueOnce(Response.json(saved, { status: 201 }))
    .mockResolvedValueOnce(references(5, true))
  vi.stubGlobal('fetch', fetch)

  renderReferences()
  fireEvent.click(await screen.findByRole('button', { name: 'Attach file' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Reload references' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Retry attachment' }))
  expect(await screen.findByRole('button', { name: `Preview ${source.filename}` })).toBeInTheDocument()
  expect(desktop.pickProjectFile).toHaveBeenCalledExactlyOnceWith({ ...scope, expectedRevision: 3, referenceId: undefined })
  const writes = fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
  expect(writes.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { source, expected_revision: 3 },
    { source, expected_revision: 4 },
  ])
})

it('discards a selection that arrives after leaving the project', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  let finishSelection!: (value: typeof source) => void
  const selection = new Promise<typeof source>((resolve) => { finishSelection = resolve })
  desktop.pickProjectFile.mockReturnValueOnce(selection)
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(references(3))
  vi.stubGlobal('fetch', fetch)
  const view = renderReferences()
  fireEvent.click(await screen.findByRole('button', { name: 'Attach file' }))
  await waitFor(() => expect(desktop.pickProjectFile).toHaveBeenCalled())
  view.unmount()
  await act(async () => { finishSelection(source) })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('previews fresh Markdown in desktop without clickable links, images, or raw HTML', async ({ onTestFinished }) => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  const dialogMethods = Object.getOwnPropertyDescriptors(HTMLDialogElement.prototype)
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false } },
  })
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    Object.defineProperties(HTMLDialogElement.prototype, dialogMethods)
  })
  desktop.previewProjectFile
    .mockResolvedValueOnce({ format: 'markdown', text: '# Original\n\n[link](https://fixture.invalid) ![image](https://fixture.invalid/1)\n\n<img src="https://fixture.invalid/2">' })
    .mockResolvedValueOnce({ format: 'text', text: 'Edited original' })
  render(<ProjectFileAction source={source} scope={scope} referenceId={saved.id} />)
  const button = screen.getByRole('button', { name: `Preview ${source.filename}` })
  await act(async () => { fireEvent.click(button) })
  await act(async () => vi.dynamicImportSettled())
  const modal = screen.getByRole('dialog')
  expect(await within(modal).findByRole('heading', { name: 'Original' })).toBeInTheDocument()
  expect(within(modal).getByText('link')).toBeInTheDocument()
  expect(modal.querySelector('a, img')).toBeNull()
  fireEvent.click(within(modal).getByRole('button', { name: 'Close preview' }))
  expect(button).toHaveFocus()
  fireEvent.click(button)
  expect(await within(modal).findByText('Edited original')).toBeInTheDocument()
  expect(desktop.previewProjectFile).toHaveBeenCalledTimes(2)
})

it('shows the saved filename and the normal reference actions in the browser', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(references(4, true)))
  renderReferences()
  expect(await screen.findByText(source.filename)).toBeInTheDocument()
  expect(screen.getByText('Preview in the Windows desktop app.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Set as Start here' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Replace source' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Attach file' })).toBeNull()
  expect(desktop.previewProjectFile).not.toHaveBeenCalled()
})

it('opens native repair on the saved binding and replaces it without changing the reference ID', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  const replacement = { ...source, binding_id: '9efa37cf-3232-4ef9-8e7a-8cb53a85e777', filename: 'Moved.md' }
  desktop.pickProjectFile.mockResolvedValueOnce(replacement)
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(references(3, true))
    .mockResolvedValueOnce(new Response())
    .mockResolvedValueOnce(Response.json({ revision: 4, start_here_id: saved.id,
      references: [{ ...saved, source: replacement, title: replacement.filename }] }))
  vi.stubGlobal('fetch', fetch)
  const refresh = vi.fn()
  installDialogStub()
  render(<DeskLibrary {...scope} open repairId={saved.id} items={[saved]} busy={false}
    onRefresh={refresh} onClose={vi.fn()} onStart={vi.fn()} onPlace={vi.fn()}
    linkPolicy={{ repositoryLinksByMode: {}, recordRepositoryLinks: () => ({}) }} />)
  const relink = await screen.findByRole('button', { name: 'Relink file' })
  expect(relink).toHaveFocus()
  fireEvent.click(relink)
  await screen.findByRole('button', { name: 'Preview Moved.md' })
  expect(desktop.pickProjectFile).toHaveBeenCalledExactlyOnceWith({ ...scope, expectedRevision: 3, referenceId: saved.id })
  expect(fetch.mock.calls[1][0]).toBe(projectChoiceUrls(scope.projectId).reference(saved.id))
  expect(fetch.mock.calls[1][1]?.method).toBe('PUT')
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ source: replacement, expected_revision: 3 })
  expect(refresh).toHaveBeenCalledOnce()
})

it('opens the Library document through its existing binding and reloads a stale selection', async () => {
  installDialogStub()
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  const reload = vi.fn()
  const reference = { ...saved, id: 'saved-reference' }
  desktop.previewProjectFile.mockRejectedValueOnce('stale')
    .mockResolvedValueOnce({ format: 'markdown', text: '# Field observations' })
  render(<LibraryReader api={workspaceSources(scope.mode, vi.fn())} reference={reference} revision={8} reload={reload} />)
  const trigger = screen.getByRole('button', { name: 'Read document' })
  fireEvent.click(trigger)
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(desktop.previewProjectFile).toHaveBeenCalledWith({
    ...scope, referenceId: reference.id, bindingId: source.binding_id,
  })
  fireEvent.click(trigger)
  expect(await screen.findByRole('heading', { name: 'Field observations' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Library' }))
  expect(screen.queryByText('Field observations')).toBeNull()
})

it('relinks the existing file without submitting the display title as attachment metadata', async () => {
  installDialogStub()
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  const client = workspaceClient('production', vi.fn())
  vi.spyOn(client, 'logo').mockResolvedValue(null)
  vi.spyOn(client.sources, 'inventory').mockResolvedValue({ revision: 8, files: [saved], repositories: [] })
  const replacement = { ...source, filename: 'Diagram.png', binding_id: crypto.randomUUID() }
  desktop.pickProjectFile.mockResolvedValueOnce(replacement)
  const fetch = vi.fn().mockResolvedValue(Response.json({ ...saved, source: replacement }))
  vi.stubGlobal('fetch', fetch)
  const refresh = vi.fn().mockResolvedValue(undefined)
  render(<ProjectCatalog client={client} projects={[{
    id: scope.projectId, name: 'Sample', color: null, placement: 'focus', position: 0, revision: 3, completed_at: null,
  }]} revision={8} refresh={refresh} preview={() => null} close={vi.fn()} create={vi.fn()} open={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /Links & files/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Relink' }))
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
  expect(desktop.pickProjectFile).toHaveBeenCalledWith({ ...scope, expectedRevision: 8, referenceId: saved.id })
  const [url, init] = fetch.mock.calls[0]
  expect(url).toBe(projectChoiceUrls(scope.projectId).reference(saved.id))
  expect(init.method).toBe('PUT')
  expect(JSON.parse(init.body)).toEqual({ expected_revision: 8, source: replacement })
})

it('launches a PDF only after an explicit production action and sends no path', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  const ref = { ...saved, id: 'reference', source: { ...source, filename: 'Paper.pdf' } }
  const reader = (mode: 'production' | 'demo') =>
    <LibraryReader api={workspaceSources(mode, vi.fn())} reference={ref} revision={3} reload={vi.fn()} />
  const view = render(reader('demo'))
  expect(screen.queryByRole('button')).toBeNull()
  view.rerender(reader('production'))
  expect(desktop.openProjectFile).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /Open/ }))
  await waitFor(() => expect(desktop.openProjectFile).toHaveBeenCalledExactlyOnceWith({
    ...scope, referenceId: ref.id, bindingId: source.binding_id,
  }))
  expect(desktop.previewProjectFile).not.toHaveBeenCalled()
})
