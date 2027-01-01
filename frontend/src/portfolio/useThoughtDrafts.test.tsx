import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useThoughtDrafts } from './useThoughtDrafts'
import { ThoughtComposer } from './ThoughtComposer'
import { useOwnerMessage } from './useOwnerMessage'
import { workspaceClient } from './workspaceData'
import type { ThoughtDraft } from './types'

afterEach(() => vi.unstubAllGlobals())

it('keeps ordinary questions in chat and recognizes complete local commands', () => {
  const client = workspaceClient('production', vi.fn())
  const { result, rerender } = renderHook((message: string) =>
    useOwnerMessage(client, { kind: 'general' }, message, undefined, vi.fn(), vi.fn()),
    { initialProps: 'Remind me what we decided?' })
  expect(result.current.command).toBe(false)
  rerender('Move all my files?')
  expect(result.current.command).toBe(false)
  rerender('Remind me in 2 weeks')
  expect(result.current.command).toBe(true)
  rerender('Save note: What should we build?')
  expect(result.current.command).toBe(true)
})

it('keeps quick draft writes quiet and reports a slow write until it completes', async () => {
  vi.useFakeTimers()
  try {
    const client = workspaceClient('production', vi.fn())
    let finish!: () => void
    vi.spyOn(client, 'preserve')
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve
        }),
      )
    function Editor() {
      const session = useThoughtDrafts(client, [], vi.fn())(null)
      return <ThoughtComposer home session={session} projects={[]} thoughts={[]} />
    }
    render(<Editor />)
    const field = screen.getByRole('textbox')
    await act(async () => {
      fireEvent.change(field, { target: { value: 'a' } })
    })
    fireEvent.change(field, { target: { value: 'ab' } })
    expect(screen.queryByRole('status')).toBeNull()
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(screen.getByRole('status')).toBeVisible()
    await act(async () => finish())
    expect(screen.queryByRole('status')).toBeNull()
    expect(field).toHaveValue('ab')
  } finally {
    vi.useRealTimers()
  }
})

it('shares only the selected range and undoes a rewrite without saving a thought', async () => {
  const client = workspaceClient('production', vi.fn())
  const preserve = vi.spyOn(client, 'preserve').mockResolvedValue(undefined)
  const commit = vi.spyOn(client, 'commit')
  const { result } = renderHook(() => useThoughtDrafts(client, [], vi.fn()))
  const text = 'one\n\n two \n\nthree'
  await act(async () => result.current(null).start(text))
  const ask = vi.fn()
  render(<ThoughtComposer home ask={ask} session={result.current(null)} projects={[]} thoughts={[]} />)
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')
  field.setSelectionRange(5, 10)
  fireEvent.click(screen.getByRole('button', { name: 'Ask Lynx' }))
  const [passage] = ask.mock.calls[0]
  expect(passage.text).toBe(' two ')
  field.setSelectionRange(5, 5)
  fireEvent.click(screen.getByRole('button', { name: 'Ask Lynx' }))
  expect(ask.mock.calls[1][0].text).toBe(text)
  await act(async () => result.current(null).suggest(passage, 'second', 'answer')!())
  expect(result.current(null).active?.draft.text).toBe('one\n\nsecond\n\nthree')
  expect(result.current(null).suggest(passage, 'late edit', 'later')).toBeUndefined()
  await act(async () => result.current(null).undoRewrite!())
  expect(preserve.mock.calls.at(-1)?.[0].text).toBe(text)
  expect(result.current(null).undoRewrite).toBeUndefined()
  expect(commit).not.toHaveBeenCalled()
})

it('coalesces pending edits and keeps the newest failure visible when the first write succeeds', async () => {
  const client = workspaceClient('production', vi.fn())
  let finish!: () => void
  const early = new Promise<void>((resolve) => {
    finish = resolve
  })
  const preserve = vi.spyOn(client, 'preserve').mockReturnValueOnce(early).mockRejectedValueOnce(new Error())
  const { result } = renderHook(() => useThoughtDrafts(client, [], vi.fn()))
  act(() => result.current(null).start('a'))
  const draft = result.current(null).active!.draft
  act(() => result.current(null).change(draft, { text: 'ab' }))
  act(() => result.current(null).change(result.current(null).active!.draft, { text: 'abc' }))
  expect(preserve).toHaveBeenCalledTimes(1)
  await act(async () => finish())
  expect(preserve).toHaveBeenCalledTimes(2)
  expect(preserve.mock.calls[1][0].text).toBe('abc')
  expect(result.current(null).active?.status).toBe('failed')
  expect(result.current(null).active?.draft.text).toBe('abc')
  expect(result.current('project').active).toBeUndefined()
})

it('offers recovery from an empty field and does not file a missing group silently', () => {
  const draft: ThoughtDraft = {
    id: crypto.randomUUID(),
    operation_id: null,
    revision: 1,
    project_id: 'p',
    origin: 'p',
    context: 'project',
    text: 'unfinished',
    thought_id: null,
    expected_revision: null,
    group_id: 'removed',
    links: [],
    scheduled_at: null,
    intent: 'note',
  }
  const client = workspaceClient('production', vi.fn())
  const { result } = renderHook(() => useThoughtDrafts(client, [draft], vi.fn()))
  const view = () => (
    <ThoughtComposer
      session={result.current('p')}
      projects={[
        {
          id: 'p',
          placement: 'focus',
          name: 'test',
          color: null,
          position: 0,
          completed_at: null,
          revision: 1,
        },
      ]}
      thoughts={[]}
    />
  )
  const { rerender } = render(view())
  expect(screen.getByRole('textbox')).toHaveValue('')
  fireEvent.click(screen.getByRole('button', { name: /Resume draft/ }))
  rerender(view())
  expect(screen.getByRole('textbox')).toHaveValue('unfinished')
  expect(screen.getByRole('button', { name: 'Save thought' })).toBeDisabled()
})

it('keeps edited text and adopts current metadata only for the same text version', async () => {
  const client = workspaceClient('production', vi.fn())
  vi.spyOn(client, 'preserve').mockResolvedValue(undefined)
  const note = { id: 'n', project_id: null, group_id: null, intent: 'note' as const, text: 'saved',
    revision: 2, text_version: 1, archived: false, bookmarked: false, links: [], scheduled_at: null,
    decision_version: null, edited_at: null, created_at: null }
  const { result } = renderHook(() => useThoughtDrafts(client, [], vi.fn()))
  await act(async () => result.current(null).start('my edit', note))
  const latest = { ...note, revision: 3, scheduled_at: '2027-01-15T12:00:00Z' }
  const view = (text_version: number) => <ThoughtComposer home session={result.current(null)}
    projects={[]} thoughts={[{ ...latest, text_version }]} />
  const { rerender } = render(view(2))
  expect(screen.queryByRole('button', { name: 'Use latest details' })).toBeNull()
  rerender(view(1))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Use latest details' })))
  expect(result.current(null).active?.draft).toMatchObject({
    text: 'my edit', expected_revision: 3, scheduled_at: latest.scheduled_at,
  })
})

it('invalidates the session on a partition mismatch and never retries in another mode', async () => {
  const invalidate = vi.fn()
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 412 }))
  vi.stubGlobal('fetch', fetch)
  await expect(
    workspaceClient('sandbox', invalidate).commit('file', { operation_id: 'key' }),
  ).rejects.toMatchObject({ status: 412 })
  expect(invalidate).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledOnce()
})

it('checks an uncertain commit before retrying the same operation', async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
  vi.stubGlobal('fetch', fetch)
  await expect(
    workspaceClient('production', vi.fn()).commit('file', { operation_id: 'key' }),
  ).rejects.toMatchObject({ status: 409 })
  expect(fetch.mock.calls[1][0]).toMatch(/operations\/key$/)
  expect(fetch.mock.calls[0][1].body).toEqual(fetch.mock.calls[2][1].body)
})

it('moves an edit through filing and Undo without displacing other writing or rebasing a stale draft', async () => {
  const client = workspaceClient('production', vi.fn())
  vi.spyOn(client, 'preserve').mockResolvedValue(undefined)
  const { result } = renderHook(() => useThoughtDrafts(client, [], vi.fn()))
  const note = {
    id: 'a',
    group_id: null,
    bookmarked: false,
    decision_version: null,
    revision: 2,
    text: 'saved',
    project_id: null,
    intent: 'note' as const,
    links: [],
    archived: false,
    scheduled_at: null,
    created_at: null,
    edited_at: null,
    text_version: 2,
  }
  await act(async () => {
    result.current('p').start('different idea')
    result.current(null).start('older', { ...note, revision: 1 })
    result.current(null).start('unfinished', note)
  })
  act(() => result.current('p').followMove({ ...note, project_id: 'p', revision: 3 }))
  expect(result.current(null).active).toBeUndefined()
  expect(result.current('p').active?.draft.text).toBe('different idea')
  expect(result.current('p').others.map((e) => e.draft.expected_revision)).toEqual([3, 1])
  act(() => result.current(null).followMove({ ...note, revision: 4 }))
  expect(result.current(null).active?.draft).toMatchObject({
    text: 'unfinished',
    expected_revision: 4,
    project_id: null,
  })
  expect(result.current('p').others).toHaveLength(0)
})

it('keeps capture selected independently and only persists an inline edit after typing', async () => {
  const client = workspaceClient('production', vi.fn())
  const preserve = vi.spyOn(client, 'preserve').mockResolvedValue(undefined)
  const note = { id: 'n', project_id: null, group_id: null, intent: 'note' as const, text: 'saved',
    revision: 2, text_version: 1, archived: false, bookmarked: false, links: [], scheduled_at: null,
    decision_version: null, edited_at: null, created_at: null }
  function Editors() {
    const session = useThoughtDrafts(client, [], vi.fn())
    return <>
      <ThoughtComposer home session={session(null, false, null)} projects={[]} thoughts={[note]} />
      <ThoughtComposer home inline={note} session={session(null, false, note.id)} projects={[]} thoughts={[note]} />
    </>
  }
  render(<Editors />)
  const capture = screen.getByLabelText('Write a thought')
  const edit = screen.getByLabelText('Edit thought')
  expect(edit).toHaveValue(note.text)
  expect(preserve).not.toHaveBeenCalled()
  await act(async () => { fireEvent.change(capture, { target: { value: 'new idea' } }) })
  await act(async () => { fireEvent.change(edit, { target: { value: 'unfinished edit' } }) })
  expect(capture).toHaveValue('new idea')
  expect(edit).toHaveValue('unfinished edit')
  expect(preserve.mock.calls.map(([d]) => d.thought_id)).toEqual([null, note.id])
})
