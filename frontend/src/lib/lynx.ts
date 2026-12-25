import { API_ENDPOINTS as api } from './api'
import type { BriefingEvidence, BriefingSessionDetail, BriefingSessionSummary } from '../types/briefings'
import type { RunRecord } from '../types/runs'
import type { AgentSettingsPatch, SettingsResponse } from '../types/settings'
import type { CortexAgent } from '../types/telemetry'

export type LynxMode = 'production' | 'sandbox' | 'demo'
export type LynxItem = {
  project_id: string
  item_kind: NonNullable<BriefingEvidence['item_kind']>
  item_id: string
}
export type Conversation = { id: string; title: string }
type Message = {
  id: string
  parent_message_id: string | null
  role: 'user' | 'agent'
  content: string
  status: 'pending' | 'completed' | 'failed' | 'interrupted'
  request_metadata?: { briefing_session_id?: string } | null
}
export type Thread = Conversation & { active_leaf_message_id: string | null; messages: Message[] }

export function activeMessages(thread: Thread) {
  const messages = new Map(thread.messages.map(message => [message.id, message]))
  const branch: Message[] = []
  let id = thread.active_leaf_message_id
  while (id) {
    const message = messages.get(id)
    if (!message) throw new Error('Invalid conversation branch')
    messages.delete(id)
    branch.unshift(message)
    id = message.parent_message_id
  }
  return branch
}

export function lynxClient(mode: LynxMode, projectId: string | undefined, onConflict: () => void) {
  const scope = projectId ? { kind: 'project', project_id: projectId } : { kind: 'all' }
  function scoped(url: string) {
    const address = new URL(url)
    address.searchParams.set('project_scope', scope.kind)
    if (projectId) address.searchParams.set('project_id', projectId)
    return address.href
  }

  async function request(url: string, init: RequestInit) {
    const headers = new Headers(init.headers)
    headers.set('X-APEX-Portfolio-Mode', mode)
    if (init.body) headers.set('Content-Type', 'application/json')
    const response = await fetch(url, { ...init, headers, cache: 'no-store' })
    init.signal?.throwIfAborted()
    if (response.status === 412) onConflict()
    if (!response.ok) throw new Error('Lynx request failed')
    return response
  }

  async function json<T>(url: string, signal: AbortSignal, body?: object, method = body ? 'POST' : 'GET'): Promise<T> {
    const response = await request(url, { method, signal, body: JSON.stringify(body) })
    const value = await response.json()
    signal.throwIfAborted()
    return value
  }

  return {
    agent: (signal: AbortSignal) => json<CortexAgent>(api.cortexAgent, signal),
    settings: (signal: AbortSignal, patch?: AgentSettingsPatch) =>
      json<SettingsResponse>(api.settings, signal, patch && { ask_apex: patch }, patch ? 'PATCH' : 'GET'),
    history: (signal: AbortSignal) => json<Conversation[]>(scoped(api.cortexConversations), signal),
    thread: async (id: string, signal: AbortSignal) => {
      const detail = await json<Thread>(scoped(api.cortexConversation(id)), signal)
      return { ...detail, messages: activeMessages(detail) }
    },
    create: (signal: AbortSignal) => json<Conversation>(api.cortexConversations, signal, { project_scope: scope }),
    submit: (id: string, body: object, signal: AbortSignal) =>
      json<RunRecord>(api.cortexConversationRuns(id), signal, { ...body, project_scope: scope }),
    run: (id: string, signal: AbortSignal) => json<RunRecord>(scoped(api.cortexRuns() + '/' + encodeURIComponent(id)), signal),
    runs: (signal: AbortSignal) => json<RunRecord[]>(scoped(api.cortexRuns({ limit: 100 })), signal),
    events: (url: string, init: RequestInit) => request(scoped(url), init),
    cancel: (id: string, signal: AbortSignal) => json<RunRecord>(scoped(api.cortexRunCancel(id)), signal, undefined, 'POST'),
    brief: (body: object, signal: AbortSignal) =>
      json<BriefingSessionSummary>(api.briefingSessions(), signal, { ...body, project_scope: scope }),
    session: (id: string, signal: AbortSignal) => json<BriefingSessionDetail>(scoped(api.briefingSession(id)), signal),
    presented: (id: string, signal: AbortSignal) =>
      json<BriefingSessionDetail>(scoped(api.briefingSessionPresented(id)), signal, undefined, 'POST'),
    evidence: (id: string, source: string, signal: AbortSignal) =>
      json<BriefingEvidence>(scoped(api.briefingSessionEvidence(id, source)), signal),
  }
}

export type LynxClient = ReturnType<typeof lynxClient>
