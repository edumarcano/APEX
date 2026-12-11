import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { installDialogStub } from '../test/portfolioFixture'
import { ReferenceAction } from './ReferenceAction'
import type { ProjectReference } from './projectChoices'

const repository = 'example/atlas'
const url = `https://github.com/${repository}`
const reference: ProjectReference = {
  id: 'ref', title: 'Saved title', available: true, project_id: 'atlas', source: { kind: 'github', item_id: 'local' },
  repository: { id: 'repo', link: { url, revision: 2 } }, url: `${url}/issues/8`,
}
const issue = {
  repository, number: 8, item_id: 'local', repository_id: 'repo', link_revision: 2, url: reference.url,
  title: 'New title', body: 'Private body', state: 'open', labels: [], milestone: null,
}

beforeEach(installDialogStub)
afterEach(() => vi.unstubAllGlobals())

function renderReference(saved = reference) {
  return render(<ReferenceAction mode="sandbox" reference={saved} onPin={vi.fn()} />)
}

it.each(['/pull/8', '/issues/08', '/issues/8#comment', '/issues/8?x', '/issues/8/', '/issues/0', '/issues/8/comments'])(
  'does not infer issue identity from %s', (suffix) => {
    renderReference({ ...reference, url: url + suffix })
    expect(screen.queryByRole('button')).toBeNull()
  },
)

it.each([
  [403, /permission/i], [404, /unavailable/i], [409, /repository/i],
  [412, /mode/i], [429, /limiting/i], [503, /offline/i],
] as const)('keeps the saved title and explains HTTP %s', async (status, message) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })))
  renderReference()
  fireEvent.click(screen.getByRole('button'))
  const dialog = screen.getByRole('dialog', { name: reference.title })
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(message)
  expect(within(dialog).queryByRole('link')).toBeNull()
  expect(screen.getByRole('link', { name: reference.title })).toBeVisible()
})

it.each([{ item_id: 'other' }, { repository_id: 'other' }, { link_revision: 1 }, { number: 42 },
  { url: 'https://wrong.invalid/issues/8' }, { labels: [{}] }])('rejects mismatched or malformed detail %j', async (patch) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...issue, ...patch })))
  renderReference()
  fireEvent.click(screen.getByRole('button'))
  const dialog = screen.getByRole('dialog')
  expect(await within(dialog).findByRole('alert')).toBeVisible()
  expect(dialog).not.toHaveTextContent(issue.body)
  expect(within(dialog).queryByRole('link')).toBeNull()
})

it('ignores an earlier response after closing and reopening the same issue', async () => {
  let resolve!: (response: Response) => void
  const pending = new Promise<Response>((done) => { resolve = done })
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(pending)
    .mockResolvedValueOnce(Response.json({ ...issue, body: '' }))
  vi.stubGlobal('fetch', fetch)
  renderReference()
  const trigger = screen.getByRole('button')
  fireEvent.click(trigger)
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
  expect(trigger).toHaveFocus()
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true)
  fireEvent.click(trigger)
  const dialog = await screen.findByRole('dialog', { name: issue.title })
  await act(async () => resolve(Response.json({ ...issue, title: 'Old response' })))
  expect(dialog).toHaveAccessibleName(issue.title)
})
