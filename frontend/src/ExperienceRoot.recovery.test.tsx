import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import ExperienceRoot from './ExperienceRoot'

vi.mock('./portfolio/PortfolioApp', () => new Promise(() => {}))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('bounds a stalled workspace import and retries without refetching settings', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ market_enabled: false, voice_mode: 'manual' })))
  render(<ExperienceRoot />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(screen.getByRole('status')).toHaveTextContent('Opening your workspace')
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(screen.getByRole('heading', { name: 'Your workspace could not load' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Reload APEX' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry workspace' }))
  expect(screen.getByRole('status')).toHaveTextContent('Opening your workspace')
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(screen.getByRole('button', { name: 'Retry workspace' })).toBeEnabled()
  expect(fetch).toHaveBeenCalledTimes(1)
})
