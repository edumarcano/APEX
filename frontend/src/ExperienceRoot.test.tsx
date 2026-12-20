import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import ExperienceRoot from './ExperienceRoot'
import { API_ENDPOINTS } from './lib/api'
import { projectsHomeUrl } from './portfolio/projectChoices'
import { portfolioFixture } from './test/portfolioFixture'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

function useBoot(body: unknown, home = portfolioFixture()) {
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    if (String(input) === API_ENDPOINTS.config) return new Response(JSON.stringify(body))
    if (String(input) === projectsHomeUrl) return Response.json({
      mode: home.mode, revision: 0,
      projects: home.projects.map(({ id, name, focus }) => ({
        id, name, focus, shortlist_position: null, start_here: null, waiting: null, waiting_reference: null, next_up: null,
      })),
    })
    throw new Error(`Unexpected request ${input}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('APEX startup', () => {
  it.each([
    { ui_experience: 'portfolio', demo_mode_active: true },
    { ui_experience: 'classic' },
    { market_enabled: false, voice_mode: 'manual' },
  ])('opens Home using only the local home read after boot with %j', async (body) => {
    const fetchMock = useBoot(body)
    render(<ExperienceRoot />)
    expect(await screen.findByRole('heading', { name: 'Example project' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Quiet project' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([API_ENDPOINTS.config, projectsHomeUrl])
  })

  it('offers first-project enrollment for an empty Classic profile', async () => {
    const fetchMock = useBoot({ ui_experience: 'classic' }, { ...portfolioFixture(), mode: 'production', projects: [] })
    render(<ExperienceRoot />)
    expect(await screen.findByRole('button', { name: /enroll.*project/i })).toBeEnabled()
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([API_ENDPOINTS.config, projectsHomeUrl])
  })

  it('retries a failed boot read before opening Home', async () => {
    const fetchMock = useBoot({ demo_mode_active: false })
    fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    render(<ExperienceRoot />)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('heading', { name: 'Example project' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      API_ENDPOINTS.config, API_ENDPOINTS.config, projectsHomeUrl,
    ])
  })

  it.each([
    ['empty object', {}],
    ['service error envelope', { detail: 'Service warming up' }],
    ['malformed legacy settings', { market_enabled: 'false', voice_mode: 'unknown' }],
  ])('keeps the workspace closed for HTTP 200 with %s', async (_label, body) => {
    const fetchMock = useBoot(body)
    render(<ExperienceRoot />)
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Open Classic' })).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries an invalid experience', async () => {
    const fetchMock = useBoot({ ui_experience: 'portfolio' })
    fetchMock.mockResolvedValueOnce(new Response('{"ui_experience":"unknown"}'))
    render(<ExperienceRoot />)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('heading', { name: 'Example project' })).toBeInTheDocument()
  })

  it('aborts a slow boot and offers retry', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    vi.stubGlobal('fetch', fetchMock)
    render(<ExperienceRoot />)
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true)
  })

  it('ignores display preferences returned by a replaced backend', async () => {
    const fetchMock = useBoot({ reduced_motion: false, show_backdrop: true })
    let resolve!: (response: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>(accept => { resolve = accept }))
    const view = render(<ExperienceRoot key="old-backend" />)
    view.rerender(<ExperienceRoot key="new-backend" />)
    await screen.findByRole('heading', { name: 'Example project' })
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true)
    await act(async () => resolve(Response.json({ reduced_motion: true, show_backdrop: false })))
    expect(document.documentElement).not.toHaveAttribute('data-reduce-motion')
    expect(document.documentElement).not.toHaveAttribute('data-hide-backdrop')
  })

  it('reloads boot configuration when a replacement backend remounts the workspace', async () => {
    const fetchMock = useBoot({ ui_experience: 'portfolio' })
    const view = render(<ExperienceRoot key="old-backend" />)
    await screen.findByRole('heading', { name: 'Example project' })
    fetchMock.mockResolvedValueOnce(new Response('{"ui_experience":"classic"}'))
    view.rerender(<ExperienceRoot key="new-backend" />)
    expect(await screen.findByRole('heading', { name: 'Example project' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      API_ENDPOINTS.config, projectsHomeUrl, API_ENDPOINTS.config, projectsHomeUrl,
    ])
  })
})
