import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import ExperienceRoot from './ExperienceRoot'

vi.mock('./portfolio/PortfolioApp', () => new Promise(() => {}))
vi.mock('./App', () => ({ default: () => <p>Classic recovered</p> }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('bounds a stalled Portfolio import and mounts Classic on explicit fallback', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ui_experience":"portfolio"}')))
  render(<ExperienceRoot />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(screen.getByRole('status')).toHaveTextContent('Opening your workspace')
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(screen.getByRole('heading', { name: 'Your workspace could not load' })).toBeInTheDocument()
  vi.useRealTimers()
  fireEvent.click(screen.getByRole('button', { name: 'Open Classic' }))
  expect(await screen.findByText('Classic recovered')).toBeInTheDocument()
  expect(fetch).toHaveBeenCalledTimes(1)
})
