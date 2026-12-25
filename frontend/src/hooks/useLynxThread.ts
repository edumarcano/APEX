import { useCallback, useEffect, useRef, useState } from 'react'

import { streamRunEvents } from '../lib/cortexStream'
import { activeMessages, type Conversation, type LynxClient, type LynxItem, type Thread } from '../lib/lynx'
import type { BriefingSessionDetail } from '../types/briefings'

type Phase = 'ready' | 'loading' | 'sending' | 'running' | 'cancelling' | 'unavailable'

export function useLynxThread(client: LynxClient, item?: LynxItem, onRunFailed?: () => void) {
  const [history, setHistory] = useState<Conversation[] | null>()
  const [thread, setThread] = useState<Thread>()
  const [session, setSession] = useState<BriefingSessionDetail>()
  const [phase, setPhase] = useState<Phase>('ready')
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [answer, setAnswer] = useState('')
  const [runId, setRunId] = useState('')
  const [selected, setSelected] = useState('')
  const [context, setContext] = useState(item)
  const owner = useRef(new AbortController())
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
    return () => {
      owner.current.abort()
      listing.current?.abort()
    }
  }, [refresh])

  async function display(detail: Thread, signal: AbortSignal) {
    const opening = detail.messages.find(message => message.request_metadata?.briefing_session_id)
    const sessionId = opening?.request_metadata?.briefing_session_id
    const saved = sessionId ? await client.session(sessionId, signal) : undefined
    signal.throwIfAborted()
    setThread(detail)
    setSession(saved)
  }

  async function follow(id: string, run: string, signal: AbortSignal, messageId?: string) {
    setRunId(run)
    setPhase('running')
    let completed = false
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
        completed = !['queued', 'running', 'cancelling'].includes(record.status)
      }
      if (completed) {
        const detail = await client.thread(id, signal)
        const last = detail.messages.at(-1)
        if (!last || (messageId && last.id !== messageId)) throw new Error('Conversation changed')
        if (last.status !== 'pending') {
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

  async function open(id = '') {
    owner.current.abort()
    const controller = new AbortController()
    owner.current = controller
    const { signal } = controller
    setSelected(id)
    setContext(undefined)
    setSession(undefined)
    setThread(undefined)
    setDraft('')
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

  async function send(model: object, request: { prompt: string } | { profile: 'daily' | 'catch_up' }) {
    if (phase !== 'ready') return
    if (owner.current.signal.aborted) owner.current = new AbortController()
    const { signal } = owner.current
    setPhase('sending')
    setError('')
    let accepted = false
    try {
      let id = selected
      let run: string
      let messageId: string | undefined
      if ('profile' in request) {
        const result = await client.brief({ ...model, profile_id: request.profile, idempotency_key: crypto.randomUUID() }, signal)
        id = result.conversation_id
        run = result.run_id
        setThread(undefined)
        setSession(undefined)
      } else {
        if (!id) {
          id = (await client.create(signal)).id
          setSelected(id)
        }
        const prompt = context
          ? request.prompt + '\n\nProject item ' + JSON.stringify({ project_id: context.project_id, item_kind: context.item_kind, item_id: context.item_id })
          : request.prompt
        const parent = thread && activeMessages(thread).findLast(
          message => message.role === 'agent' && message.status === 'completed',
        )
        const userId = crypto.randomUUID()
        const result = await client.submit(id, {
          ...model, prompt, parent_message_id: parent?.id,
          user_message_id: userId, agent_message_id: crypto.randomUUID(),
        }, signal)
        run = result.id
        messageId = result.agent_message_id
        // The POST supplies both identities. No detail request is needed to
        // render the pending branch or to start following its event stream.
        const previous = thread && parent ? thread.messages.slice(0, thread.messages.indexOf(parent) + 1) : []
        setThread({ id, title: thread?.title ?? '', active_leaf_message_id: messageId, messages: [
          ...previous,
          { id: userId, parent_message_id: parent?.id ?? null, role: 'user', content: request.prompt, status: 'completed' },
          { id: messageId, parent_message_id: userId, role: 'agent', content: '', status: 'pending' },
        ] })
        setDraft('')
      }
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

  return { history, thread, session, phase, error, draft, answer, selected, context,
    setDraft, setContext, refresh, send, open, cancel }
}
