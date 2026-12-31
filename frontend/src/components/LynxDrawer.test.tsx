import { ProjectRequestError } from '../portfolio/projectChoices'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { installDialogStub } from '../test/portfolioFixture'
import LynxDrawer from './LynxDrawer'

const props = {
  mode: 'production' as const,
  project: { id: 'p1', name: 'Alpha' },
  checkSource: vi.fn(async () => true), onClose: vi.fn(), onCitation: vi.fn(), onModeConflict: vi.fn(),
}
const identity = { project_id: 'p1', item_id: 'r1', item_kind: 'reference' as const }
const saved = { selected_model: 'cloud', enabled: true, allow_project_cloud: true,
  cloud: { effort: 'low' } }
const agent = { selected_model: 'cloud', display_name: 'Lynx', model_catalog: [{ model_id: 'cloud', display_name: 'Cloud A',
  runtime: 'cloud', provider: 'openrouter', reasoning_options: ['low', 'high'] }] }
const history = [{ id: 'c1', title: 'Old thread' }]
const message = { id: 'm1', role: 'agent', content: 'Saved answer', status: 'completed', parent_message_id: null }
const detail = { continuation: 'eligible', id: 'c1', active_leaf_message_id: 'm1', messages: [message] }
const settings = (values = saved) => Response.json({ settings: { ask_apex: values } })
const completed = () => new Response('event: run.completed\ndata: {}\n\n')

function serve(route: (path: string, init: RequestInit, url: URL) => Response | Promise<Response> | undefined) {
  const fetch = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const path = url.pathname.replace(/^\/api\/v1\/(cortex\/)?/, '')
    const result = route(path, init, url)
    if (result) return result
    if (path === 'settings') return settings()
    if (path === 'agent') return Response.json(agent)
    if (path === 'conversations') return Response.json(init.method === 'POST' ? history[0] : history)
    if (path === 'conversations/c1') return Response.json(detail)
    if (path === 'runs/run/events') return completed()
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

beforeEach(installDialogStub)
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

it('starts a Home star in All projects and attaches its project only after selection', async () => {
  const user = userEvent.setup()
  const fetch = serve(() => undefined)
  render(<LynxDrawer {...props} item={{ project_id: 'p1', item_kind: 'project', item_id: 'p1' }} />)
  expect(await screen.findByText('Ask about All projects')).toBeVisible()
  expect(screen.queryByRole('button', { name: /Catch me up|Portfolio brief|Open PRs|What's blocked/ })).toBeNull()
  expect(screen.queryByText(/attached/)).toBeNull()
  expect(fetch.mock.calls.some(([url]) => url.includes('project_scope=all'))).toBe(true)
  expect(fetch.mock.calls.some(([url]) => url.includes('project_id='))).toBe(false)
  await user.selectOptions(screen.getByRole('combobox', { name: 'Project scope' }), 'project')
  expect(await screen.findByText(/project attached/)).toBeVisible()
  expect(screen.queryByText('Portfolio brief')).toBeNull()
})

it('discards stale history and item context on scope changes and closes on a mode conflict', async () => {
  const user = userEvent.setup()
  let finish!: (response: Response) => void
  const late = new Promise<Response>(resolve => { finish = resolve })
  const fetch = serve((path, _init, url) => {
    if (path === 'conversations' && url.searchParams.has('project_id')) return late
    if (path === 'conversations' && _init.method === 'POST') return new Response('private detail', { status: 412 })
  })
  render(<LynxDrawer {...props} item={identity} />)
  expect(screen.getByRole('textbox')).toHaveFocus()
  expect(screen.queryByText('Portfolio brief')).toBeNull()
  await user.type(screen.getByRole('textbox'), 'secret draft')
  await user.selectOptions(screen.getByRole('combobox'), 'all')
  await user.click(screen.getByRole('button', { name: 'Conversations' }))
  await screen.findByText('Old thread')
  await act(async () => finish(Response.json([{ id: 'c2', title: 'Private thread' }])))
  expect(screen.queryByText('Private thread')).toBeNull()
  expect(screen.getByRole('textbox')).toHaveValue('')
  expect(screen.queryByText(/attached/)).toBeNull()
  await user.type(screen.getByRole('textbox'), 'Hello{Enter}')
  await waitFor(() => expect(props.onModeConflict).toHaveBeenCalledOnce())
  expect(screen.queryByRole('dialog')).toBeNull()
  const request = fetch.mock.calls.find(([, init]) => init.method === 'POST')!
  expect(JSON.parse(String(request[1].body))).toMatchObject({ project_scope: { kind: 'all' } })
  expect(request[1].body).not.toContain('p1')
})

it('explains a saved Ember selection and a blocked route before the first request', async () => {
  const model = { ...agent.model_catalog[0], model_id: 'meta/muse-ember-1.1', display_name: 'Muse Ember 1.1',
    status: 'model_unavailable', reason: 'Check workspace routing.', default_reasoning: 'low' }
  serve(path => path === 'agent' ? Response.json({ ...agent, selected_model: model.model_id, model_catalog: [model] })
    : path === 'settings' ? settings({ ...saved, selected_model: model.model_id, cloud: { effort: 'none' } })
    : undefined)
  render(<LynxDrawer {...props} />)
  expect(await screen.findByRole('button', { name: /Muse Ember.*Low.*Unavailable/i })).toBeVisible()
  expect(screen.getByRole('textbox')).not.toHaveAccessibleDescription(/Safety Retention|BYOK/i)
  expect(screen.getByText(/Safety Retention/)).toBeVisible()
  expect(screen.getByText(/Check workspace routing/)).toBeVisible()
})

it.each(['unauthorized', 'model_unavailable'])('refreshes the route after a failed turn (%s)', async status => {
  let failed = false
  serve(path => {
    if (path === 'conversations/c1/runs') return Response.json({ id: 'run', agent_message_id: 'm1' })
    if (path === 'runs/run/events') {
      failed = true
      return completed()
    }
    if (path === 'conversations/c1') return Response.json({ ...detail, messages: [
      { ...message, status: failed ? 'failed' : 'pending', content: 'private detail' },
    ] })
    if (path === 'agent' && failed) return Response.json({ ...agent, model_catalog: [
      { ...agent.model_catalog[0], status, reason: 'Check route access.' },
    ] })
  })
  render(<LynxDrawer {...props} />)
  await screen.findByRole('button', { name: /Model: Cloud A/ })
  await userEvent.type(screen.getByRole('textbox'), 'Open PRs{Enter}')
  await screen.findByText(/Request failed/)
  expect(await screen.findByText('Check route access.')).toBeVisible()
  expect(screen.queryByText('private detail')).toBeNull()
})

it('keeps a chat effort change local when a fixed default is selected', async () => {
  const user = userEvent.setup()
  const requests = serve(path => path === 'settings'
    ? Response.json({ settings: { ask_apex: saved, ui: { use_last_model: false } } }) : undefined)
  render(<LynxDrawer {...props} />)
  await user.click(await screen.findByRole('button', { name: /Model: Cloud A/ }))
  await user.click(screen.getByRole('button', { name: /Reasoning, currently/ }))
  await user.click(screen.getByRole('button', { name: 'High' }))
  expect(requests.mock.calls.some(([, init]) => init.method === 'PATCH')).toBe(false)
  await user.click(screen.getByRole('button', { name: 'New conversation' }))
  await user.click(await screen.findByRole('button', { name: /Model: Cloud A/ }))
  expect(screen.getByRole('button', { name: /Reasoning, currently low/i })).toBeInTheDocument()
})

it('saves reasoning before sending a scoped question with only the selected item identity', async () => {
  const user = userEvent.setup()
  const fetch = serve((path, init) => {
    if (path === 'settings' && init.method === 'PATCH') return settings({ ...saved, cloud: { effort: 'high' } })
    if (path === 'conversations/c1/runs') return Response.json({ id: 'run', agent_message_id: 'm1' })
  })
  const item = { ...identity, locator: 'file:///private' }
  render(<LynxDrawer {...props} item={item} />)
  await user.click(await screen.findByRole('button', { name: /Model: Cloud A/ }))
  await user.click(screen.getByRole('button', { name: /Reasoning, currently/ }))
  await user.click(screen.getByRole('button', { name: 'High' }))
  await user.type(screen.getByRole('textbox'), 'Open PRs{Enter}')
  await screen.findByText('Saved answer')
  await waitFor(() => expect(screen.getByRole('textbox')).not.toHaveAttribute('readonly'))
  const { calls } = fetch.mock
  expect(JSON.parse(String(calls.find(([, init]) => init.method === 'PATCH')![1].body))).toEqual({ ask_apex: { cloud: { effort: 'high' } } })
  const turn = JSON.parse(String(calls.find(([url]) => url.endsWith('/runs'))![1].body))
  expect(turn).toMatchObject({ model_id: 'cloud', effort: 'high', project_scope: { kind: 'project', project_id: 'p1' } })
  expect(turn.prompt).toBe('Open PRs')
  expect(turn.attachment).toEqual(identity)
  expect(JSON.stringify(turn)).not.toContain('private')
  expect(screen.queryByText(/attached/)).toBeNull()
  for (const [url, init] of calls) {
    expect(new Headers(init.headers).get('X-APEX-Portfolio-Mode')).toBe('production')
    if (url.includes('/cortex/') && !url.endsWith('/agent') && !init.body) {
      expect(new URL(url).searchParams.get('project_id')).toBe('p1')
    }
  }
})

it('requires a new choice when the Agent reports null despite a saved cloud model', async () => {
  const fetch = serve(path => path === 'agent' ? Response.json({ ...agent, selected_model: null }) : undefined)
  render(<LynxDrawer {...props} />)
  await screen.findByRole('button', { name: /Model: Select model/ })
  await userEvent.type(screen.getByRole('textbox'), 'draft{Enter}')
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true)
})

it('keeps history readable with no selection and never sends a draft on model choice', async () => {
  const user = userEvent.setup()
  const fetch = serve((path, init) => {
    if (path === 'settings' && init.method !== 'PATCH') {
      return Response.json({ settings: { ask_apex: { ...saved, selected_model: null,
        cloud: { ...saved.cloud, last_model: 'cloud' } } } })
    }
  })
  render(<LynxDrawer {...props} />)
  await screen.findByText(/Choose a cloud model/)
  await user.click(screen.getByRole('button', { name: 'Conversations' }))
  await user.click(await screen.findByText('Old thread'))
  await screen.findByText('Saved answer')
  await user.type(screen.getByRole('textbox'), 'draft{Enter}')
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true)
  await user.click(screen.getByRole('button', { name: /Model: Select model/ }))
  await user.click(screen.getByRole('option', { name: /Cloud A/ }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
  const writes = fetch.mock.calls.filter(([, init]) => init.method !== 'GET')
  expect(writes).toHaveLength(1)
  expect(writes[0][1].method).toBe('PATCH')
  expect(JSON.parse(String(writes[0][1].body))).toEqual({
    ask_apex: { selected_model: 'cloud', cloud: { last_model: 'cloud', effort: 'low' } },
  })
})

it.each(['offline', 'missing key'])('blocks submission when %s without writing a turn', async cause => {
  const user = userEvent.setup()
  const fetch = serve(path => path === 'agent' ? Response.json({ ...agent, model_catalog: [
    { ...agent.model_catalog[0], credentials_configured: cause !== 'missing key' },
  ] }) : undefined)
  if (cause === 'offline') vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  try {
    render(<LynxDrawer {...props} />)
    await screen.findByText(cause === 'offline' ? /You are offline/ : /API key/)
    await user.type(screen.getByRole('textbox'), 'draft{Enter}')
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true)
  } finally {
    vi.restoreAllMocks()
  }
})

it('locks cloud submissions when permission is off and does not echo server errors', async () => {
  const user = userEvent.setup()
  serve(path => path === 'settings' ? settings({ ...saved, allow_project_cloud: false })
    : path === 'conversations' ? new Response('hidden failure', { status: 403 }) : undefined)
  render(<LynxDrawer {...props} />)
  await screen.findByText(/Cloud access to project data/)
  await user.click(screen.getByRole('button', { name: 'Conversations' }))
  expect(screen.getByRole('alert')).not.toHaveTextContent('hidden failure')
  await user.type(screen.getByRole('textbox'), 'question')
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
})

it.each(['interrupted', 'failed'])('resumes the last completed exchange after a %s run', async status => {
  const user = userEvent.setup()
  let retry: { user_message_id: string, agent_message_id: string } | undefined
  const fetch = serve((path, init) => {
    if (path === 'conversations/c1/runs') {
      retry = JSON.parse(String(init.body))
      return Response.json({ id: 'run', agent_message_id: retry?.agent_message_id })
    }
    if (path === 'conversations/c1') return Response.json({
      ...detail, active_leaf_message_id: retry?.agent_message_id ?? 'stopped', messages: [
        message,
        { ...message, id: 'question', parent_message_id: 'm1', role: 'user', content: 'Previous question' },
        { ...message, id: 'stopped', parent_message_id: 'question', status, content: '' },
        { ...message, id: 'other', content: 'Unrelated branch' },
        ...retry ? [
          { ...message, id: retry.user_message_id, parent_message_id: 'm1', role: 'user', content: 'Continue' },
          { ...message, id: retry.agent_message_id, parent_message_id: retry.user_message_id, content: 'Recovered answer' },
        ] : [],
      ],
    })
  })
  render(<LynxDrawer {...props} />)
  await user.click(screen.getByRole('button', { name: 'Conversations' }))
  await user.click(await screen.findByText('Old thread'))
  await screen.findByText('Previous question')
  await user.type(screen.getByRole('textbox'), 'Continue')
  await user.click(screen.getByRole('button', { name: 'Send' }))
  const submit = fetch.mock.calls.find(([url]) => url.endsWith('/runs'))
  expect(JSON.parse(String(submit?.[1].body)).parent_message_id).toBe('m1')
  expect(await screen.findByText('Recovered answer')).toBeVisible()
  expect(screen.queryByText('Previous question')).toBeNull()
  expect(screen.getByRole('textbox')).not.toHaveAttribute('readonly')
})

it('replays the pending branch, cancels in scope and restores the durable result', async () => {
  const user = userEvent.setup()
  const stream = new TransformStream()
  const writer = stream.writable.getWriter()
  let pending = true
  const fetch = serve(path => {
    if (path === 'conversations/c1' && pending) return Response.json({ ...detail, messages: [{ ...message, status: 'pending' }] })
    if (path === 'runs') return Response.json([{ id: 'run', conversation_id: 'c1', agent_message_id: 'm1' }])
    if (path === 'runs/run/events') return new Response(stream.readable)
    if (path === 'runs/run/cancel') {
      pending = false
      return Response.json({ status: 'cancelling' })
    }
  })
  render(<LynxDrawer {...props} />)
  await user.click(screen.getByRole('button', { name: 'Conversations' }))
  await user.click(await screen.findByText('Old thread'))
  await act(async () => writer.write(new TextEncoder().encode('event: run.snapshot\ndata: {"answer":"Partial"}\n\n')))
  await screen.findByText('Partial')
  await user.click(screen.getByRole('button', { name: 'Cancel run' }))
  expect(fetch.mock.calls.some(([url]) => url.includes('/cancel?project_scope=project&project_id=p1'))).toBe(true)
  await act(async () => writer.write(new TextEncoder().encode('event: run.completed\ndata: {}\n\n')))
  await screen.findByText('Saved answer')
  expect(screen.queryByText('Partial')).toBeNull()
})

it.each([true, false])('opens saved catch-up evidence and navigates with the server identity (marker %s)', async marker => {
  const user = userEvent.setup()
  const fetch = serve(path => {
    if (path === 'conversations/c1') return Response.json({
      ...detail, continuation: 'read_only_briefing',
      messages: [{ ...message, request_metadata: marker ? { briefing_session_id: 's' } : null }],
    })
    if (path === 'briefing-sessions') return Response.json([{ id: 's', conversation_id: 'c1' }])
    if (path === 'briefing-sessions/s') return Response.json({ id: 's', conversation_id: 'c1', opening_message_id: 'm1', evidence_ids: ['source'],
      configuration: { profile: { id: 'catch_up', label: 'Catch Up' }, execution_kind: 'demo' },
      artifact: { created_at: '2026-01-01', sections: [], coverage: [], limitations: ['Partial coverage'] } })
    if (path === 'briefing-sessions/s/evidence/source') return Response.json({ ...identity, source: 'desk', content: 'Reference text' })
  })
  render(<LynxDrawer {...props} mode="demo" />)
  await user.click(screen.getByRole('button', { name: 'Conversations' }))
  await user.click(await screen.findByText('Old thread'))
  await screen.findByText(/Source coverage and limits/)
  fireEvent.click(screen.getByText(/Other captured evidence/))
  fireEvent.click(screen.getByText(/Inspect source record/))
  await user.click(await screen.findByRole('button', { name: 'Open reference' }))
  expect(props.onCitation).toHaveBeenCalledWith(identity)
  expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
  for (const [url, init] of fetch.mock.calls) {
    expect(init.method).toBe('GET')
    if (url.includes('/briefing-sessions') || url.includes('/conversations')) {
      expect(new URL(url).searchParams.get('project_id')).toBe('p1')
    }
  }
})

it.each(['read_only_local', 'read_only_mixed', 'read_only_unknown', 'read_only_briefing', undefined, 'future'])(
  'keeps history readable and starts a clean chat for continuation %s', async continuation => {
    const user = userEvent.setup()
    const fetch = serve(path => {
      if (path === 'briefing-sessions') return Response.json([])
      if (path === 'conversations/c1') return Response.json({ ...detail, continuation })
    })
    render(<LynxDrawer {...props} item={identity} />)
    await user.click(screen.getByRole('button', { name: 'Conversations' }))
    await user.click(await screen.findByText('Old thread'))
    expect(await screen.findByText('Saved answer')).toBeVisible()
    expect(screen.getByText(/Read-only/)).toBeVisible()
    await user.type(screen.getByRole('textbox'), 'Follow up{Enter}')
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'New conversation' }))
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.queryByText(/attached/)).toBeNull()
    await user.type(screen.getByRole('textbox'), 'Fresh')
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    expect(fetch.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true)
  },
)

it('renders a live answer before completion and restores the same Markdown from history', async () => {
  const stream = new TransformStream()
  const writer = stream.writable.getWriter()
  const content = '## Résumé\n\n- **Check** this\n\n```ts\nconst n = 1'
  let savedAnswer = false
  let subscribed = false
  let release!: (response: Response) => void
  const held = new Promise<Response>(resolve => { release = resolve })
  const fetch = serve(path => {
    if (path === 'conversations/c1/runs') return Response.json({ id: 'run', agent_message_id: 'm1' })
    if (path === 'runs/run/events') {
      subscribed = true
      return new Response(stream.readable)
    }
    if (path === 'conversations' && subscribed) return Response.json([{ id: 'c1', title: 'New thread' }])
    if (path === 'conversations/c1') return savedAnswer
      ? Response.json({ ...detail, messages: [{ ...message, content }] }) : held
  })
  render(<LynxDrawer {...props} />)
  await screen.findByRole('button', { name: /Model: Cloud A/ })
  const composer = screen.getByRole('textbox')
  await userEvent.type(composer, '# Literal{Enter}')
  await screen.findByRole('button', { name: 'Cancel run' })
  const emit = (event: string, data: object) => act(async () => {
    await writer.write(new TextEncoder().encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'))
  })
  await emit('response.delta', { text: 'Discard' })
  await emit('response.reset', {})
  await emit('response.delta', { text: content })
  const verify = async () => {
    expect(await screen.findByRole('heading', { name: 'Résumé' })).toBeVisible()
    expect(screen.getByRole('listitem').querySelector('strong')).toHaveTextContent('Check')
    expect(screen.getByRole('code')).toHaveTextContent('const n = 1')
    expect(screen.queryByText(/Discard/)).toBeNull()
  }
  await verify()
  expect(screen.getByText('# Literal')).toBeVisible()
  expect(composer).toHaveFocus()
  expect(screen.queryByRole('status')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Conversations' }))
  expect(await screen.findByText('New thread')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Conversations' }))
  await emit('run.completed', { status: 'completed' })
  await verify()
  savedAnswer = true
  await act(async () => release(Response.json({ ...detail, messages: [{ ...message, content }] })))
  await waitFor(() => expect(composer).not.toHaveAttribute('readonly'))
  await verify()
  await userEvent.click(screen.getByRole('button', { name: 'New conversation' }))
  await userEvent.click(screen.getByRole('button', { name: 'Conversations' }))
  await userEvent.click(await screen.findByText('New thread'))
  await verify()
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('/runs'))).toHaveLength(1)
})

it('preserves selected text and scroll as a paragraph grows and becomes durable', async () => {
  const stream = new TransformStream()
  const writer = stream.writable.getWriter()
  let done = false
  serve(path => {
    if (path === 'conversations/c1') return Response.json({ ...detail, messages: [
      done ? { ...message, content: 'Alpha beta gamma saved' } : { ...message, status: 'pending' },
    ] })
    if (path === 'runs') return Response.json([{ id: 'run', conversation_id: 'c1', agent_message_id: 'm1' }])
    if (path === 'runs/run/events') return new Response(stream.readable)
  })
  render(<LynxDrawer {...props} />)
  await userEvent.click(screen.getByRole('button', { name: 'Conversations' }))
  await userEvent.click(await screen.findByText('Old thread'))
  const emit = (event: string, text = '') => act(async () => {
    await writer.write(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify({ text })}\n\n`))
  })
  await emit('response.delta', 'Alpha beta')
  const log = screen.getByRole('log')
  Object.defineProperties(log, { scrollHeight: { value: 500 }, clientHeight: { value: 200 } })
  log.scrollTop = 275
  fireEvent.scroll(log)
  const selection = window.getSelection()!
  const node = screen.getByText('Alpha beta').firstChild!
  selection.setBaseAndExtent(node, 5, node, 0)
  await emit('response.delta', ' gamma')
  expect(screen.getByText('Alpha beta gamma')).toBeVisible()
  expect(selection.toString()).toBe('Alpha')
  expect(log.scrollTop).toBe(275)
  selection.removeAllRanges()
  await emit('response.delta', ' live')
  expect(screen.getByText('Alpha beta gamma live')).toBeVisible()
  expect(selection.isCollapsed).toBe(true)
  expect(log.scrollTop).toBe(500)
  log.scrollTop = 275
  fireEvent.scroll(log)
  const live = screen.getByText('Alpha beta gamma live').firstChild!
  selection.setBaseAndExtent(live, 5, live, 0)
  done = true
  await emit('run.completed')
  expect(await screen.findByText('Alpha beta gamma saved')).toBeVisible()
  expect(selection.toString()).toBe('Alpha')
  expect(selection.anchorOffset).toBe(5)
  expect(log.scrollTop).toBe(275)
  selection.removeAllRanges()
  await userEvent.click(screen.getByRole('button', { name: 'New conversation' }))
  expect(screen.queryByText(/Alpha beta/)).toBeNull()
  expect(selection.isCollapsed).toBe(true)
})

it('replaces a snapshot with safe structured Markdown and ignores late thread events', async () => {
  const stream = new TransformStream()
  const writer = stream.writable.getWriter()
  serve(path => {
    if (path === 'conversations/c1') return Response.json({ ...detail, messages: [{ ...message, status: 'pending' }] })
    if (path === 'runs') return Response.json([{ id: 'run', conversation_id: 'c1', agent_message_id: 'm1' }])
    if (path === 'runs/run/events') return new Response(stream.readable)
  })
  render(<LynxDrawer {...props} />)
  await userEvent.click(screen.getByRole('button', { name: 'Conversations' }))
  await userEvent.click(await screen.findByText('Old thread'))
  const answer = [
    '> *Ready*', '', '- [x] Done', '  - nested', '', '| A | B |', '|---|---|', '| 1 | 2 |', '',
    '[safe](https://example.com) [bad](javascript:alert) [file](file:///secret) [relative](/settings)',
    '[app](t3-thread://secret) [local](http://127.1:8000/) [private](http://192.168.0.1)',
    '![image](https://example.com/pixel) <img src="https://example.com/raw"> <iframe src="/"></iframe>',
  ].join('\n')
  await act(async () => writer.write(new TextEncoder().encode(
    'id: 1\nevent: response.delta\ndata: {"text":"old"}\n\nid: 4\nevent: run.snapshot\ndata: ' + JSON.stringify({ answer }) + '\n\n',
  )))
  expect(await screen.findByRole('table')).toBeVisible()
  expect(screen.getByRole('checkbox')).toBeDisabled()
  expect(screen.getByRole('checkbox')).toBeChecked()
  expect(screen.getAllByRole('list')).toHaveLength(2)
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://example.com/')
  expect(screen.getByRole('log').querySelector('img,iframe')).toBeNull()
  expect(screen.getByRole('log')).toHaveTextContent('image')
  expect(screen.getByRole('log')).not.toHaveTextContent('old')
  await userEvent.click(screen.getByRole('button', { name: 'New conversation' }))
  await act(async () => writer.write(new TextEncoder().encode('event: run.completed\ndata: {}\n\n')))
  expect(screen.queryByRole('table')).toBeNull()
  expect(screen.getByRole('textbox')).not.toHaveAttribute('readonly')
})

it('keeps the draft during a terminal cache miss and recovers the submitted run without resending', async () => {
  let release!: (response: Response) => void
  const held = new Promise<Response>(resolve => { release = resolve })
  let first = true
  const fetch = serve(path => {
    if (path === 'conversations/c1/runs') return Response.json({ id: 'run', agent_message_id: 'm1' })
    if (path === 'runs/run/events') {
      if (!first) return new Response('id: 0\nevent: run.snapshot\ndata: {"run":{"status":"completed"},"answer":""}\n\n')
      first = false
      return new Response('id: 8\nevent: response.delta\ndata: {"text":"In progress"}\n\n')
    }
    if (path === 'runs/run') return Response.json({ id: 'run', conversation_id: 'c1', agent_message_id: 'm1', status: 'completed',
      sources: [{ ...identity, label: 'Recovered reference' }] })
    if (path === 'conversations/c1') return held
  })
  render(<LynxDrawer {...props} />)
  await screen.findByRole('button', { name: /Model: Cloud A/ })
  await userEvent.type(screen.getByRole('textbox'), 'Open PRs{Enter}')
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => new URL(url).pathname.endsWith('/runs/run'))).toBe(true))
  expect(screen.getByText('In progress')).toBeVisible()
  await act(async () => release(Response.json(detail)))
  expect(await screen.findByText('Saved answer')).toBeVisible()
  await userEvent.click(screen.getByText('Sources consulted'))
  expect(screen.getByRole('button', { name: 'Recovered reference' })).toBeVisible()
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('/runs'))).toHaveLength(1)
})

it('ignores a late cancellation error once the same run has finished', async () => {
  const stream = new TransformStream()
  const writer = stream.writable.getWriter()
  let release!: (response: Response) => void
  const held = new Promise<Response>(resolve => { release = resolve })
  serve(path => {
    if (path === 'conversations/c1/runs') return Response.json({ id: 'run', agent_message_id: 'm1' })
    if (path === 'runs/run/events') return new Response(stream.readable)
    if (path === 'runs/run/cancel') return held
  })
  render(<LynxDrawer {...props} />)
  await screen.findByRole('button', { name: /Model: Cloud A/ })
  await userEvent.type(screen.getByRole('textbox'), 'Open PRs{Enter}')
  await userEvent.click(await screen.findByRole('button', { name: 'Cancel run' }))
  await act(async () => writer.write(new TextEncoder().encode('event: run.completed\ndata: {}\n\n')))
  await screen.findByText('Saved answer')
  await act(async () => release(new Response(null, { status: 409 })))
  expect(screen.queryByRole('alert')).toBeNull()
})

it('shows a buffered response once when the provider emits no earlier text', async () => {
  const stream = new TransformStream()
  const writer = stream.writable.getWriter()
  serve(path => {
    if (path === 'conversations/c1/runs') return Response.json({ id: 'run', agent_message_id: 'm1' })
    if (path === 'runs/run/events') return new Response(stream.readable)
  })
  render(<LynxDrawer {...props} />)
  await screen.findByRole('button', { name: /Model: Cloud A/ })
  await userEvent.type(screen.getByRole('textbox'), 'Open PRs{Enter}')
  await screen.findByRole('button', { name: 'Cancel run' })
  expect(screen.getByRole('status')).toBeVisible()
  await act(async () => writer.write(new TextEncoder().encode('event: response.completed\ndata: {"answer":"**Buffered**"}\n\n')))
  expect(screen.getByText('Buffered', { selector: 'strong' })).toBeVisible()
  await act(async () => writer.write(new TextEncoder().encode('event: run.completed\ndata: {}\n\n')))
  await screen.findByText('Saved answer')
})

const shortcuts = {
  all: [{ id: 'catch_me_up', label: 'Catch me up' }, { id: 'choose_project', label: 'Choose' },
    { id: 'waiting_on_me', label: 'Waiting' }],
  project: [{ id: 'catch_me_up', label: 'Catch me up' }, { id: 'where_left_off', label: 'Resume' },
    { id: 'next_steps', label: 'Next' }],
}

it.each([
  ...shortcuts.all.map(shortcut => ({ ...shortcut, project: undefined })),
  ...shortcuts.project.map(shortcut => ({ ...shortcut, project: props.project })),
])('submits one catalog action $id in scope $project', async ({ id, label, project }) => {
  const fetch = serve(path => {
    if (path === 'agent') return Response.json({ ...agent, shortcuts })
    if (path === 'conversations/c1/runs') return Response.json({ id: 'run', agent_message_id: 'm1' })
  })
  render(<LynxDrawer {...props} project={project} item={project && identity} />)
  const button = await screen.findByRole('button', { name: label })
  expect(screen.queryByRole('button', { name: project ? 'Choose' : 'Next' })).toBeNull()
  act(() => { button.click(); button.click() })
  await screen.findByText('Saved answer')
  const runs = fetch.mock.calls.filter(([url]) => url.endsWith('/runs'))
  expect(runs).toHaveLength(1)
  const body = JSON.parse(String(runs[0][1].body))
  expect(body).toMatchObject({ prompt: label, shortcut_id: id,
    project_scope: project ? { kind: 'project', project_id: project.id } : { kind: 'all' } })
  expect(body.attachment).toEqual(project && identity)
  expect(screen.queryByRole('button', { name: label })).toBeNull()
})

it('keeps a typed catalog label literal after removing an attachment', async () => {
  const fetch = serve(path => path === 'agent' ? Response.json({ ...agent, shortcuts }) : undefined)
  render(<LynxDrawer {...props} item={identity} />)
  await userEvent.click(await screen.findByRole('button', { name: /reference attached/ }))
  await userEvent.type(screen.getByRole('textbox'), 'Catch me up{Enter}')
  await screen.findByRole('alert')
  const body = JSON.parse(String(fetch.mock.calls.find(([url]) => url.endsWith('/runs'))![1].body))
  expect(body.prompt).toBe('Catch me up')
  expect(body).not.toHaveProperty('shortcut_id')
  expect(body).not.toHaveProperty('attachment')
})

it('abandons a pending creation on scope change and never restores the old attachment', async () => {
  let finish!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  const fetch = serve((path, init) => {
    if (path === 'agent') return Response.json({ ...agent, shortcuts })
    if (path === 'conversations' && init.method === 'POST') return pending
  })
  render(<LynxDrawer {...props} item={identity} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Next' }))
  const creation = fetch.mock.calls.find(([, init]) => init.method === 'POST')!
  await userEvent.selectOptions(screen.getByRole('combobox'), 'all')
  expect(creation[1].signal?.aborted).toBe(true)
  await act(async () => finish(Response.json(history[0])))
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/runs'))).toBe(false)
  await userEvent.selectOptions(screen.getByRole('combobox'), 'project')
  await screen.findByRole('button', { name: 'Next' })
  expect(screen.queryByText(/attached/)).toBeNull()
})

it('reports a mode conflict when checking a saved source', async () => {
  const sources = [{ ...identity, label: 'Saved pin' }]
  serve(path => path === 'conversations/c1' ? Response.json({ ...detail, messages: [
    { ...message, response_metadata: { sources } },
  ] }) : undefined)
  render(<LynxDrawer {...props} checkSource={async () => { throw new ProjectRequestError(412) }} />)
  await userEvent.click(screen.getByRole('button', { name: 'Conversations' }))
  await userEvent.click(await screen.findByText('Old thread'))
  await userEvent.click(await screen.findByText('Sources consulted'))
  await userEvent.click(screen.getByRole('button', { name: 'Saved pin' }))
  await waitFor(() => expect(props.onModeConflict).toHaveBeenCalledOnce())
  expect(props.onCitation).not.toHaveBeenCalled()
})

it('shows only active, scoped source metadata on saved answers and checks identity on demand', async () => {
  const user = userEvent.setup()
  const label = '<img src=x> [Desk](https://example.org)'
  const sources = [{ ...identity, label, url: 'https://example.org' }, { ...identity, label: 'Duplicate' },
    { ...identity, project_id: 'other', label: 'Foreign' }, { ...identity, item_kind: 'project', label: 'Mismatched' },
    { ...identity, item_kind: 'link', label: 'Unknown' }, { ...identity, item_id: 'bad\0id', label: 'Invalid' }, null]
  serve(path => path === 'conversations/c1' ? Response.json({ ...detail, messages: [
    { ...message, response_metadata: { sources } },
    { ...message, id: 'sibling', response_metadata: { sources: [{ ...identity, label: 'Hidden branch' }] } },
  ] }) : undefined)
  const checkSource = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  render(<LynxDrawer {...props} checkSource={checkSource} />)
  await user.click(screen.getByRole('button', { name: 'Conversations' }))
  await user.click(await screen.findByText('Old thread'))
  const summary = await screen.findByText('Sources consulted')
  expect(summary.closest('details')).not.toHaveAttribute('open')
  await user.click(summary)
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  const disclosure = within(summary.closest('details')!)
  expect(disclosure.queryByRole('img')).toBeNull()
  expect(disclosure.queryByRole('link')).toBeNull()
  expect(checkSource).not.toHaveBeenCalled()
  const source = screen.getByRole('button', { name: label })
  await user.click(source)
  expect(await screen.findByText('Item unavailable')).toBeVisible()
  expect(props.onCitation).not.toHaveBeenCalled()
  expect(checkSource).toHaveBeenCalledWith(identity, expect.any(AbortSignal))
  source.focus()
  await user.keyboard('{Enter}')
  expect(props.onCitation).toHaveBeenCalledWith(identity)
  expect(props.onCitation).toHaveBeenCalledTimes(1)
})

it('ignores model links and legacy tool previews, and cancels a source check on thread change', async () => {
  const user = userEvent.setup()
  let finish!: (available: boolean) => void
  const pending = new Promise<boolean>(resolve => { finish = resolve })
  const project = { project_id: 'p1', item_id: 'p1', item_kind: 'project', label: 'Alpha summary' }
  serve(path => {
    if (path === 'conversations/c1/runs') return Response.json({ id: 'run', agent_message_id: 'm1' })
    if (path === 'conversations/c1') return Response.json({ ...detail, messages: [
      { ...message, id: 'old', content: '[Fabricated](apex://pin/42)',
        response_metadata: { tool_outputs: [{ output: { sources: [{ ...identity, label: 'Private preview' }] } }] } },
      { ...message, parent_message_id: 'old', response_metadata: { sources: [project] } },
    ] })
  })
  render(<LynxDrawer {...props} checkSource={() => pending} />)
  await screen.findByRole('button', { name: /Model: Cloud A/ })
  await user.type(screen.getByRole('textbox'), 'Review{Enter}')
  await user.click(await screen.findByText('Sources consulted'))
  expect(screen.queryByText('Private preview')).toBeNull()
  expect(screen.getByText('Fabricated').closest('a')).toBeNull()
  const answer = within(screen.getByText('Saved answer').closest('article')!)
  await user.click(answer.getByRole('button', { name: 'Copy answer' }))
  expect(await navigator.clipboard.readText()).toBe('Saved answer')
  await user.click(screen.getByRole('button', { name: 'Alpha summary' }))
  await user.click(screen.getByRole('button', { name: 'New conversation' }))
  await act(async () => finish(true))
  expect(props.onCitation).not.toHaveBeenCalled()
})
