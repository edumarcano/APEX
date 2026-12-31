import { afterEach, describe, expect, it, vi } from 'vitest'

import { createTauriPlatform } from './tauri'

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }))

afterEach(() => vi.clearAllMocks())

it('passes only project scope, revision and opaque IDs to the native file commands', async () => {
  const platform = createTauriPlatform()
  const scope = { mode: 'production', projectId: 'project', referenceId: 'reference' } as const
  native.invoke.mockResolvedValue(undefined)
  await platform.pickProjectFile({ ...scope, expectedRevision: 9 })
  await platform.previewProjectFile({ ...scope, bindingId: 'binding' })
  await platform.openProjectFile({ ...scope, bindingId: 'binding' })
  expect(native.invoke.mock.calls).toEqual([
    ['desktop_pick_project_file', { ...scope, expectedRevision: 9 }],
    ['desktop_preview_project_file', { ...scope, bindingId: 'binding' }],
    ['desktop_open_project_file', { ...scope, bindingId: 'binding' }],
  ])
})

describe('Tauri setup platform contract', () => {
  it('uses the allowlisted setup commands and sends only the contracted arguments', async () => {
    native.invoke.mockResolvedValue(undefined)
    const platform = createTauriPlatform()

    await platform.getSetupStatus()
    await platform.pickImportSource()
    await platform.previewImport('C:\\APEX-source')
    await platform.importData('preview-token')
    await platform.freshStart()
    await platform.recoverImport()

    expect(native.invoke.mock.calls).toEqual([
      ['desktop_setup_status'],
      ['desktop_import_pick_source'],
      ['desktop_import_preview', { sourceDir: 'C:\\APEX-source' }],
      ['desktop_import_commit', { previewId: 'preview-token' }],
      ['desktop_fresh_start'],
      ['desktop_import_recover'],
    ])
  })

  it('subscribes to setup-state wakeups without interpreting event payloads', async () => {
    const unlisten = vi.fn()
    native.listen.mockResolvedValue(unlisten)
    const platform = createTauriPlatform()
    const wake = vi.fn()

    const unsubscribe = await platform.subscribeSetupState(wake)
    expect(native.listen).toHaveBeenCalledExactlyOnceWith('desktop-setup-state', wake)
    unsubscribe()
    expect(unlisten).toHaveBeenCalledOnce()
  })

  it('reads a revisioned native visibility snapshot and accepts only valid visibility events', async () => {
    const visibility = { revision: 4, visible: true }
    native.invoke.mockResolvedValue(visibility)
    const unlisten = vi.fn()
    let receive: ((event: { payload: unknown }) => void) | undefined
    native.listen.mockImplementation(async (_event, callback) => {
      receive = callback as (event: { payload: unknown }) => void
      return unlisten
    })
    const platform = createTauriPlatform()
    const onChange = vi.fn()

    await expect(platform.getVisibilityState()).resolves.toEqual(visibility)
    const unsubscribe = await platform.subscribeVisibilityState(onChange)
    receive?.({ payload: { revision: 5, visible: false } })
    receive?.({ payload: { revision: -1, visible: true } })
    receive?.({ payload: { revision: 6, visible: 'hidden' } })

    expect(native.invoke).toHaveBeenCalledExactlyOnceWith('desktop_visibility_state')
    expect(native.listen).toHaveBeenCalledExactlyOnceWith('desktop-visibility-state', expect.any(Function))
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ revision: 5, visible: false })
    unsubscribe()
    expect(unlisten).toHaveBeenCalledOnce()
  })
})
