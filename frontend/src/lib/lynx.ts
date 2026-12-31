import { API_ENDPOINTS as api } from './api'
import type { BriefingEvidence, BriefingSessionDetail, BriefingSessionSummary } from '../types/briefings'
import type { ConversationAttachment, LynxItem, LynxSource, LynxScope, RunRecord } from '../types/runs'
import type { AgentSettingsPatch, SettingsResponse } from '../types/settings'
import type { CortexAgent } from '../types/telemetry'

export type LynxMode = 'production' | 'sandbox' | 'demo'
export type { LynxItem }

function sourceId(value: unknown, limit: number): value is string {
  return typeof value === 'string' && !!value.trim() && !value.includes('\0') && [...value].length <= limit
}

export function answerSources(value: unknown, projectId?: string, workspace?: LynxScope): LynxSource[] {
  if (!Array.isArray(value)) return []
  const sources = new Map<string, LynxSource>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const { item_kind, item_id, label } = entry
    if (workspace && item_kind === 'notion' && entry.project_id === null &&
      typeof item_id === 'string' && /^[a-f0-9]{32}$/.test(item_id)) {
      sources.set('notion:' + item_id, {project_id: '', item_kind, item_id, label: 'Notion page'})
      continue
    }
    const general = workspace?.kind === 'general'
    const project_id = general && entry.project_id === null ? '' : entry.project_id
    if (general && (project_id !== '' || item_kind !== 'thought')) continue
    if ((!general && !sourceId(project_id, 128)) || (projectId && project_id !== projectId) ||
        !sourceId(item_id, 512) || typeof label !== 'string' ||
        !(workspace && item_kind === 'thought') && !['project', 'github', 'pin', 'reference'].includes(item_kind) ||
        (item_kind === 'project' && project_id !== item_id)) continue
    const text = label.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').trim()
    const key = JSON.stringify([project_id, item_kind, item_id])
    if (text && !sources.has(key)) sources.set(key, { project_id, item_kind, item_id, label: text })
  }
  return [...sources.values()]
}

export type Conversation = { id: string; title: string }
type Message = {
  id: string
  parent_message_id: string | null
  role: 'user' | 'agent'
  content: string
  status: 'pending' | 'completed' | 'failed' | 'interrupted'
  response_metadata?: { sources?: LynxSource[] } | null
  request_metadata?: { briefing_session_id?: string; attachment?: ConversationAttachment; include_archived?: boolean } | null
}
export type Thread = Conversation & {
  continuation?: 'eligible' | 'read_only_local' | 'read_only_mixed' | 'read_only_unknown' | 'read_only_briefing'
  active_leaf_message_id: string | null
  messages: Message[]
}

export function readOnlyReason(thread?: Thread) {
  if (!thread) return
  switch (thread.continuation) {
    case 'eligible': return
    case 'read_only_local': return 'This conversation used a local model.'
    case 'read_only_mixed': return 'This conversation used both local and cloud models.'
    case 'read_only_briefing': return 'This conversation contains a saved briefing.'
    default: return 'The model history could not be verified.'
  }
}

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

export function lynxClient(mode: LynxMode, projectId: string | undefined, onConflict: () => void, workspace?: LynxScope) {
  const scope = workspace ?? (projectId ? { kind: 'project', project_id: projectId } : { kind: 'all' })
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
    const target = new URL(url)
    if (workspace && target.pathname.match(/\/cortex\/(runs|conversations)/)) target.searchParams.set('workspace', '1')
    const response = await fetch(target.href, { ...init, headers, cache: 'no-store' })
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

  const session = (id: string, signal: AbortSignal) => json<BriefingSessionDetail>(scoped(api.briefingSession(id)), signal)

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
    session,
    async threadSession(thread: Thread, signal: AbortSignal) {
      const opening = thread.messages.find(message => message.request_metadata?.briefing_session_id)
      let id = opening?.request_metadata?.briefing_session_id
      // A durable session can outlive its opening message's metadata.
      if (!id && thread.continuation === 'read_only_briefing') {
        const limit = 100
        for (let offset = 0; !id; offset += limit) {
          const rows = await json<BriefingSessionSummary[]>(scoped(api.briefingSessions({ limit, offset })), signal)
          id = rows.find(row => row.conversation_id === thread.id)?.id
          if (rows.length < limit) break
        }
      }
      if (!id) return
      const saved = await session(id, signal)
      if (saved.conversation_id !== thread.id) throw new Error('Unrelated session')
      return saved
    },
    evidence: (id: string, source: string, signal: AbortSignal) =>
      json<BriefingEvidence>(scoped(api.briefingSessionEvidence(id, source)), signal),
  }
}

export type LynxClient = ReturnType<typeof lynxClient>
