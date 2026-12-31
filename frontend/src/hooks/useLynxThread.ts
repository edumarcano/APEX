import { useLayoutEffect, useCallback, useEffect, useRef, useState } from 'react'

import { streamRunEvents } from '../lib/cortexStream'
import { activeMessages, readOnlyReason, type Conversation, type LynxClient, type Thread } from '../lib/lynx'
import type { ConversationAttachment, PassageTarget, LynxSource } from '../types/runs'
import type { BriefingSessionDetail } from '../types/briefings'

type Phase = 'ready' | 'loading' | 'sending' | 'running' | 'cancelling' | 'unavailable'

export type ChatMemory = { selected: string; draft: string; context?: ConversationAttachment; targets: Map<string, PassageTarget>; archived: boolean }
export function useLynxThread(client: LynxClient, item?: ConversationAttachment, onRunFailed?: () => void,
  memory?: { sessions: Map<string, ChatMemory>; key: string }) {
  const [initial] = useState(() => memory?.sessions.get(memory.key))
  const [targets] = useState(() => initial?.targets ?? new Map<string, PassageTarget>())
  const [history, setHistory] = useState<Conversation[] | null>()
  const [thread, setThread] = useState<Thread>()
  const [session, setSession] = useState<BriefingSessionDetail>()
  const [phase, setPhase] = useState<Phase>('ready')
  const [error, setError] = useState('')
  const [draft, setDraft] = useState(initial?.draft ?? '')
  const [archived, setArchived] = useState(initial?.archived ?? false)
  const [answer, setAnswer] = useState('')
  const [runId, setRunId] = useState('')
  const [selected, setSelected] = useState(initial?.selected ?? '')
  const [context, setContext] = useState(item ?? initial?.context)
  useLayoutEffect(() => {
    memory?.sessions.set(memory.key, { selected, draft, context, archived, targets })
  }, [memory, selected, draft, context, archived, targets])
  const readOnly = phase === 'ready' ? readOnlyReason(thread) : undefined
  const titles = useRef(new Map<string, string>())
  const owner = useRef(new AbortController())
  const submitting = useRef<AbortSignal | null>(null)
  const listing = useRef<AbortController | null>(null)

  const refresh = useCallback(() => {
    listing.current?.abort()
    const controller = new AbortController()
    listing.current = controller
    void client.history(controller.signal).then(setHistory).catch(() => {
      if (!controller.signal.aborted) setHistory(null)
    })
  }, [client])

  useEffect(() => {
    owner.current = new AbortController()
    refresh()
    if (initial?.selected) void open(initial.selected, true)
    return () => {
      owner.current.abort()
      listing.current?.abort()
    }
  // Restore once per mounted scope. Later changes are deliberate conversation choices.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh, initial])

  async function display(detail: Thread, signal: AbortSignal) {
    let saved: BriefingSessionDetail | undefined
    try {
      saved = await client.threadSession(detail, signal)
    } catch {
      signal.throwIfAborted()
      setError('Saved briefing details are unavailable.')
    }
    signal.throwIfAborted()
    for (const message of detail.messages) {
      const attachment = message.request_metadata?.attachment
      const title = titles.current.get(message.id)
      if (attachment?.item_kind === 'text') attachment.target = targets.get(message.id)
      else if (attachment && title) attachment.title = title
    }
    setThread(detail)
    setSession(saved)
  }

  async function follow(id: string, run: string, signal: AbortSignal, messageId?: string) {
    setRunId(run)
    setPhase('running')
    let completed = false
    let recoveredSources: LynxSource[] | undefined
    for await (const event of streamRunEvents(run, { signal, fetchEvents: client.events })) {
      if (signal.aborted) return
      if (event.type === 'run.completed') completed = true
      const { text, answer } = event.payload
      if (event.type === 'run.snapshot') setAnswer(typeof answer === 'string' ? answer : '')
      if (event.type === 'response.completed' && typeof answer === 'string' && answer) setAnswer(answer)
      if (event.type === 'response.reset') setAnswer('')
      if (event.type === 'response.delta' && typeof text === 'string') setAnswer(value => value + text)
    }
    signal.throwIfAborted()
    // A closed stream alone says nothing about persistence. Recover this exact
    // run before unlocking the composer, even if the active branch has changed.
    while (true) {
      if (!completed) {
        const record = await client.run(run, signal)
        if (record.id !== run || record.conversation_id !== id ||
          (messageId && record.agent_message_id !== messageId)) throw new Error('Run changed')
        messageId = record.agent_message_id
        if (record.status === 'completed') recoveredSources = record.sources
        completed = !['queued', 'running', 'cancelling'].includes(record.status)
      }
      if (completed) {
        const detail = await client.thread(id, signal)
        const last = detail.messages.at(-1)
        if (!last || (messageId && last.id !== messageId)) throw new Error('Conversation changed')
        if (last.status !== 'pending') {
          if (last.status === 'completed' && last.response_metadata?.sources === undefined && recoveredSources) {
            last.response_metadata = { ...last.response_metadata, sources: recoveredSources }
          }
          await display(detail, signal)
          signal.throwIfAborted()
          if (last.status === 'failed') onRunFailed?.()
          break
        }
      }
      await new Promise(resolve => window.setTimeout(resolve, 1500))
      signal.throwIfAborted()
    }
    // Retire any outstanding cancellation request with the completed run.
    owner.current.abort()
    setAnswer('')
    setRunId('')
    setError('')
    setPhase('ready')
    refresh()
  }

  function unavailable() {
    owner.current.abort()
    setPhase('unavailable')
    setError('Could not load this conversation. Reopen it to check the latest response.')
    refresh()
  }

  async function open(id = '', restoring = false) {
    owner.current.abort()
    const controller = new AbortController()
    owner.current = controller
    const { signal } = controller
    setSelected(id)
    if (!restoring) { setContext(undefined); setDraft(''); setArchived(false) }
    setSession(undefined)
    setThread(undefined)
    setError('')
    setRunId('')
    setAnswer('')
    setPhase(id ? 'loading' : 'ready')
    if (!id) return
    try {
      const detail = await client.thread(id, signal)
      await display(detail, signal)
      signal.throwIfAborted()
      const last = activeMessages(detail).at(-1)
      if (last?.status === 'pending') {
        const runs = await client.runs(signal)
        const active = runs.find(run => run.conversation_id === id && run.agent_message_id === last.id)
        if (!active) throw new Error('Run unavailable')
        await follow(id, active.id, signal, last.id)
      } else setPhase('ready')
    } catch {
      if (!signal.aborted) unavailable()
    }
  }

  async function send(model: object, question: string, shortcutId?: string) {
    if (phase !== 'ready' || readOnly || submitting.current === owner.current.signal) return
    if (owner.current.signal.aborted) owner.current = new AbortController()
    const { signal } = owner.current
    submitting.current = signal
    setPhase('sending')
    setError('')
    let accepted = false
    try {
      let id = selected
      if (!id) {
        id = (await client.create(signal)).id
        signal.throwIfAborted()
        setSelected(id)
      }
      const attachment = context?.item_kind === 'text' ? { item_kind: 'text', text: context.text } : context && {
        project_id: context.project_id || null, item_kind: context.item_kind, item_id: context.item_id,
      }
      const parent = thread && activeMessages(thread).findLast(
        message => message.role === 'agent' && message.status === 'completed',
      )
      const userId = crypto.randomUUID()
      const result = await client.submit(id, {
        ...model, include_archived: archived || undefined, prompt: question, shortcut_id: shortcutId, attachment, parent_message_id: parent?.id,
        user_message_id: userId, agent_message_id: crypto.randomUUID(),
      }, signal)
      signal.throwIfAborted()
      if (context?.item_kind === 'text') {
        if (context.target) targets.set(userId, context.target)
      } else if (context?.title) titles.current.set(userId, context.title)
      const run = result.id
      const messageId = result.agent_message_id
      // The POST supplies both identities. No detail request is needed to
      // render the pending branch or to start following its event stream.
      const previous = thread && parent ? thread.messages.slice(0, thread.messages.indexOf(parent) + 1) : []
      setThread({ id, title: thread?.title ?? '', active_leaf_message_id: messageId, messages: [
        ...previous,
        { id: userId, parent_message_id: parent?.id ?? null, role: 'user', content: question, status: 'completed', request_metadata: { attachment: context, include_archived: archived } },
        { id: messageId, parent_message_id: userId, role: 'agent', content: '', status: 'pending' },
      ] })
      setDraft('')
      setArchived(false)
      accepted = true
      setContext(undefined)
      setSelected(id)
      const following = follow(id, run, signal, messageId)
      refresh()
      await following
    } catch {
      if (signal.aborted) return
      if (accepted) unavailable()
      else {
        setError('Request could not be confirmed. Check model access and conversation history before retrying.')
        setPhase('ready')
        refresh()
      }
    } finally {
      if (submitting.current === signal) submitting.current = null
    }
  }

  async function cancel() {
    const { signal } = owner.current
    setPhase('cancelling')
    try {
      await client.cancel(runId, signal)
    } catch {
      if (signal.aborted) return
      setPhase('running')
      setError('Could not confirm cancellation. Check the latest response.')
    }
  }

  return { history, thread, session, readOnly, phase, error, draft, answer, selected, context,
    archived, setArchived, setDraft, setContext, refresh, send, open, cancel }
}
