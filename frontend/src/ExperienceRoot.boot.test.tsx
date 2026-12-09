import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import ExperienceRoot from './ExperienceRoot'
import { API_ENDPOINTS } from './lib/api'

vi.mock('./components/CelestialBackground', () => ({ CelestialBackground: () => null }))

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['empty object', {}],
  ['service error envelope', { detail: 'Service warming up' }],
  ['malformed legacy settings', { market_enabled: 'false', voice_mode: 'unknown' }],
])('waits for explicit fallback before starting Classic requests for a 200 with %s', async (_label, body) => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === API_ENDPOINTS.config) return Response.json(body)
    if (url === API_ENDPOINTS.cortexConversations || url === `${API_ENDPOINTS.cortexConversations}?archived=true`) return Response.json([])
    return new Response(null, { status: 503 })
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<ExperienceRoot />)

  const fallback = await screen.findByRole('button', { name: 'Open Classic' })
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Launch' })).not.toBeInTheDocument()
  expect(fetchMock.mock.calls).toEqual([[API_ENDPOINTS.config, expect.anything()]])

  fireEvent.click(fallback)
  expect(await screen.findByRole('region', { name: 'Launch' }, { timeout: 5_000 })).toBeInTheDocument()
  await waitFor(() => expect(fetchMock.mock.calls.map(([input]) => String(input))).toContain(API_ENDPOINTS.reminders))
}, 10_000)
