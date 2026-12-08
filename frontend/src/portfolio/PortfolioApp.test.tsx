import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { portfolioFixture } from '../test/portfolioFixture'
import { parsePortfolio, projectMarks } from './data'
import PortfolioApp from './PortfolioApp'

afterEach(() => vi.unstubAllGlobals())

describe('Portfolio', () => {
  it('shows partial coverage, retains quiet rows, and expands grouped source events', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(portfolioFixture()))))
    render(<PortfolioApp />)
    const project = await screen.findByRole('article', { name: 'Example project' })
    expect(within(project).getByText('Partial coverage')).toBeInTheDocument()
    expect(screen.getByRole('article', { name: 'Quiet project' })).toHaveTextContent('No observed activity')
    const summary = project.querySelector('.portfolio-week summary')!
    fireEvent.click(summary)
    expect(summary.parentElement).toHaveAttribute('open')
    expect(within(summary.parentElement as HTMLElement).getByRole('list')).toHaveTextContent('Improve the editor')
    const releaseDetails = [...project.querySelectorAll<HTMLDetailsElement>('.portfolio-week details')].find((detail) => detail.textContent?.includes('Editor release'))!
    fireEvent.click(releaseDetails.querySelector('summary')!)
    expect(within(releaseDetails).getByRole('link', { name: 'Editor release' })).toHaveAttribute('href', 'https://github.com/example/project-a/releases/tag/v1')
    expect(within(summary.parentElement as HTMLElement).getByText('PR merged')).toBeInTheDocument()
  })

  it('distinguishes an empty production portfolio from a failed request and supports retry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...portfolioFixture(), mode: 'production', projects: [] }))))
    render(<PortfolioApp />)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('heading', { name: 'Your portfolio is empty' })).toBeInTheDocument()
    expect(screen.queryByText('Synthetic demo data')).not.toBeInTheDocument()
  })

  it('makes one terminal mark for a merged PR and filters dates outside the displayed window', () => {
    const portfolio = portfolioFixture()
    const marks = projectMarks(portfolio.projects[0], portfolio.window_start, '2026-11-11T12:00:00Z')
    expect(marks.map((mark) => mark.label)).toEqual(['PR opened', 'PR merged'])
  })

  it('rejects an unsafe source link and a broken repository anchor', () => {
    const portfolio = portfolioFixture()
    portfolio.projects[0].items[0].url = 'javascript:alert(1)'
    expect(parsePortfolio(portfolio)).toBeNull()
    portfolio.projects[0].items[0].url = 'https://github.com/example/project-a/pull/1'
    portfolio.projects[0].items[0].repository_id = 'unrelated'
    expect(parsePortfolio(portfolio)).toBeNull()
  })
})
