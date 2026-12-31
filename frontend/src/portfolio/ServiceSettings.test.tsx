import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ResourceStrip } from './ResourceStrip'
import { PrivacySettings } from './SettingsSections'
import { buildSettingsResponse, BASE_SETTINGS } from '../test/settingsFixtures'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('keeps cloud access off until consent and patches only the requested grant', () => {
  const save = vi.fn()
  const data = buildSettingsResponse({
    ...BASE_SETTINGS,
    ask_apex: { ...BASE_SETTINGS.ask_apex, allow_project_cloud: false },
  })
  render(
    <PrivacySettings
      editor={{ mode: 'production', status: 'ready', rejected: false, save, data, retry: vi.fn(), readOnly: false }}
      open={vi.fn()}
      detail=""
    />,
  )
  const toggle = screen.getByRole('switch')
  fireEvent.click(toggle)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(toggle)
  fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
  expect(save).toHaveBeenCalledWith({ ask_apex: { allow_project_cloud: true } })
})

it('shows genuine zero separately from missing readings and cancels sampling when hidden or closed', async () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ cpu: 0, ram: null, disk: null }))
    .mockImplementation(() => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', fetcher)
  const { unmount } = render(<ResourceStrip expanded={false} open={vi.fn()} />)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(screen.getByRole('button', { name: 'Resources' })).toHaveAccessibleDescription(
    /CPU 0%, RAM unavailable/,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  const active = fetcher.mock.calls.at(-1)![1]!.signal!
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(active.aborted).toBe(true)
  const count = fetcher.mock.calls.length
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000)
  })
  expect(fetcher).toHaveBeenCalledTimes(count)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  const resumed = fetcher.mock.calls.at(-1)![1]!.signal!
  expect(resumed.aborted).toBe(false)
  unmount()
  expect(resumed.aborted).toBe(true)
})
