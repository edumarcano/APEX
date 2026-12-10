import { vi } from 'vitest'

import { portfolioResumeUrl } from '../portfolio/requests'
import type { Portfolio } from '../portfolio/types'

export function stubPortfolioFetch(
  fetchMock: (url: string, init?: RequestInit) => Promise<Response>,
  resume: (url: string, init?: RequestInit) => Promise<Response> = async () => Response.json({ projects: [] }),
) {
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    url === portfolioResumeUrl ? resume(url, init) : fetchMock(url, init))
}

export function installDialogStub() {
  // jsdom exposes the dialog element without its native open and close methods.
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
  HTMLDialogElement.prototype.close ??= function () { this.open = false }
}

export function portfolioFixture(): Portfolio {
  return {
    mode: 'demo',
    window_start: '2026-10-01T00:00:00Z',
    window_end: '2026-11-26T00:00:00Z',
    projects: [{
      id: 'project-a', name: 'Example project', order: 0, tracked: true, focus: 'active',
      has_caught_up: false, pin_count: 1, pin_markers: [{ id: 'pin-a', item_id: 'pr-a', created_at: '2026-11-12T00:00:00Z' }],
      repositories: [{
        id: 'repo-a', full_name: 'example/project-a', url: 'https://github.com/example/project-a', link_revision: 0,
        status: 'partial', reason_code: 'page_limit',
        last_attempt_at: '2026-11-26T00:00:00Z', last_usable_at: '2026-11-25T00:00:00Z',
        last_complete_at: null,
      }],
      items: [{
        id: 'pr-a', repository_id: 'repo-a', kind: 'pull_request', title: 'Improve the editor',
        url: 'https://github.com/example/project-a/pull/1', created_at: '2026-11-10T00:00:00Z',
        merged_at: '2026-11-11T00:00:00Z', closed_at: '2026-11-11T00:00:00Z', published_at: null, acknowledged: false,
      }, {
        id: 'release-a', repository_id: 'repo-a', kind: 'release', title: 'Editor release',
        url: 'https://github.com/example/project-a/releases/tag/v1', created_at: '2026-11-11T00:00:00Z',
        published_at: '2026-11-12T00:00:00Z', merged_at: null, closed_at: null, acknowledged: false,
      }],
    }, {
      id: 'project-b', name: 'Quiet project', order: 1, tracked: true, focus: 'active',
      has_caught_up: false, pin_count: 0, pin_markers: [], repositories: [], items: [],
    }],
  }
}
