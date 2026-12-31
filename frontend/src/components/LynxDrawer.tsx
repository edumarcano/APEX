import { ProjectRequestError } from '../portfolio/projectChoices'
import { ArrowUp, Maximize2, Minimize2, PanelLeft, Plus, Sparkles, Square, X } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useLynxModel } from '../hooks/useLynxModel'
import { useLynxThread } from '../hooks/useLynxThread'
import { answerSources, lynxClient, type LynxItem, type LynxMode } from '../lib/lynx'
import { CompactModelSelector } from './CompactModelSelector'
import { LynxAnswer, AnswerActions } from './LynxAnswer'
import { LynxBriefing } from './LynxBriefing'
import './LynxDrawer.css'

export type LynxDrawerProps = {
  mode: LynxMode
  project?: { id: string; name: string }
  item?: LynxItem
  onClose: () => void
  checkSource: (item: LynxItem, signal: AbortSignal) => Promise<boolean>
  onCitation: (item: LynxItem) => void
  onModeConflict: () => void
}

export default function LynxDrawer(props: LynxDrawerProps) {
  return <Drawer key={JSON.stringify([props.mode, props.project?.id, props.item?.project_id, props.item?.item_kind, props.item?.item_id])} {...props} />
}

function Drawer(props: LynxDrawerProps) {
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [rail, setRail] = useState(false)
  // Home stars offer their project as a scope without selecting it on entry.
  const [all, setAll] = useState(!props.project || props.item?.item_kind === 'project')
  const [item, setItem] = useState(props.item)
  const [conflict, setConflict] = useState(false)
  const projectId = all ? undefined : props.project?.id
  const client = useMemo(() => lynxClient(props.mode, projectId, () => setConflict(true)), [props.mode, projectId])
  const { onModeConflict } = props
  useLayoutEffect(() => {
    if (conflict) onModeConflict()
  }, [conflict, onModeConflict])

  useLayoutEffect(() => {
    if (!dialog) return
    dialog.showModal()
    dialog.querySelector('textarea')?.focus()
    return () => dialog.close()
  }, [dialog])

  if (conflict) return null
  return <dialog ref={setDialog} aria-label="Lynx" className="lynx-drawer" data-expanded={expanded}
    onCancel={event => { event.preventDefault(); props.onClose() }}
    onClick={event => { if (event.target === event.currentTarget) props.onClose() }}>
    <Workspace key={projectId ?? ''} {...props} item={item} projectId={projectId} client={client} dialog={dialog}
      expanded={expanded} rail={rail} setRail={setRail} onModeConflict={() => setConflict(true)}
      toggleSize={() => { setExpanded(!expanded); setRail(!expanded) }}
      chooseAll={next => {
        if (next) setItem(undefined)
        setAll(next)
      }} />
  </dialog>
}

type WorkspaceProps = LynxDrawerProps & {
  projectId?: string
  dialog: HTMLDialogElement | null
  client: ReturnType<typeof lynxClient>
  expanded: boolean
  rail: boolean
  setRail: (open: boolean) => void
  toggleSize: () => void
  chooseAll: (all: boolean) => void
}

function Workspace({ project, projectId, item, dialog, client, expanded, rail, setRail, toggleSize,
  chooseAll, onClose, onCitation, checkSource, onModeConflict, mode }: WorkspaceProps) {
  const demo = mode === 'demo'
  const model = useLynxModel(client, demo)
  const chat = useLynxThread(client, projectId && item?.project_id === projectId ? item : undefined,
    demo ? undefined : model.retry)
  const { phase, thread, session, draft, answer } = chat
  const disabled = !!chat.readOnly || phase !== 'ready' || model.status !== 'ready' || !!model.warning
  // Tracking and the active destination can change while an exact read is pending.
  const navigate = useRef(onCitation)
  useLayoutEffect(() => { navigate.current = onCitation }, [onCitation])
  const sourceRequest = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => sourceRequest.current?.abort(), [thread?.id])

  const [sourceStatus, setSourceStatus] = useState<{ messageId: string; text: string }>()
  async function inspectSource(messageId: string, target: LynxItem) {
    sourceRequest.current?.abort()
    const controller = new AbortController()
    sourceRequest.current = controller
    setSourceStatus({ messageId, text: 'Checking source...' })
    const available = await checkSource(target, controller.signal).catch((error: unknown) => {
      if (error instanceof ProjectRequestError && error.status === 412) {
        if (!controller.signal.aborted) onModeConflict()
        return
      }
      return false
    })
    if (controller.signal.aborted || available === undefined) return
    if (available) navigate.current(target)
    else setSourceStatus({ messageId, text: 'Item unavailable' })
  }

  const name = model.agent?.display_name || 'Lynx'
  const scope = projectId ? project?.name : 'All projects'
  const composer = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const nearEnd = useRef(true)
  useLayoutEffect(() => { composer.current?.focus() }, [])
  useLayoutEffect(() => {
    const node = log.current
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && node?.contains(selection.anchorNode)) return
    if (node && nearEnd.current && (!session?.artifact || thread?.messages.at(-1)?.id !== session.opening_message_id)) {
      node.scrollTop = node.scrollHeight
    }
  }, [thread, session, answer])

  function open(id?: string) {
    sourceRequest.current?.abort()
    setSourceStatus(undefined)
    nearEnd.current = true
    void chat.open(id)
    if (!expanded || window.innerWidth <= 720) setRail(false)
    composer.current?.focus()
  }

  function send(prompt: string, shortcutId?: string) {
    if (disabled || !prompt.trim()) return
    nearEnd.current = true
    void chat.send(model.inputs(), prompt, shortcutId)
  }

  return <div className="lynx-panel">
    <header className="lynx-head">
      <button type="button" aria-label="Conversations" aria-expanded={rail} onClick={() => setRail(!rail)}><PanelLeft /></button>
      <h2><Sparkles aria-hidden />{name}</h2>
      <button type="button" aria-label="New conversation" onClick={() => { model.resetDefault(); open() }}><Plus /></button>
      <button type="button" aria-label={expanded ? 'Collapse focus view' : 'Expand to focus view'} onClick={toggleSize}>
        {expanded ? <Minimize2 /> : <Maximize2 />}
      </button>
      <button type="button" aria-label="Close Lynx" onClick={onClose}><X /></button>
    </header>
    <div className="lynx-scope">
      <span>Scope</span>
      {project ? <select aria-label="Project scope" value={projectId ? 'project' : 'all'}
        disabled={model.status === 'saving'} onChange={event => chooseAll(event.target.value === 'all')}>
        <option value="project">{project.name}</option><option value="all">All projects</option>
      </select> : <strong>All projects</strong>}
      {mode !== 'production' && <span>{mode}</span>}
    </div>
    <div className="lynx-body">
      {rail && <nav aria-label="Conversations" className="lynx-history">
        <h3>Conversations</h3>
        {chat.history === undefined && <p role="status">Loading conversations…</p>}
        {chat.history === null && <p role="alert">History unavailable. <button onClick={chat.refresh}>Retry</button></p>}
        {chat.history?.length === 0 && <p>No conversations in this scope.</p>}
        {chat.history?.map(row => <button key={row.id} aria-current={row.id === chat.selected}
          onClick={() => open(row.id)}>{row.title}</button>)}
      </nav>}
      <div className="lynx-main">
        <div className="lynx-log" ref={log} role="log" aria-label="Conversation" tabIndex={0}
          onScroll={event => {
            const node = event.currentTarget
            nearEnd.current = node.scrollHeight - node.clientHeight - node.scrollTop < 64
          }}>
          {!thread && phase === 'ready' && <div className="lynx-welcome">
            <Sparkles aria-hidden /><h3>Ask about {scope}</h3>
            <p>Explore your Desk, Library and recent activity.</p>
            <div className="lynx-shortcuts">
              {model.agent?.shortcuts?.[projectId ? 'project' : 'all']?.map(({ id, label }) =>
                <button type="button" key={id} disabled={disabled || !!draft.trim()}
                  onClick={() => send(label, id)}>{label}</button>)}
            </div>
          </div>}
          {thread?.messages.map(message => {
            if (message.status === 'pending' && !answer) return null
            if (message.id === session?.opening_message_id && session.artifact) {
              return <LynxBriefing key={message.id} client={client} projectId={projectId} session={session} onCitation={onCitation} />
            }
            return <article key={message.id} className="lynx-message" data-role={message.role}>
              <strong>{message.role === 'user' ? 'You' : name}</strong>
              {message.role === 'user' ? <p>{message.content}</p>
                : message.status === 'completed' || message.status === 'pending'
                  ? <LynxAnswer text={message.status === 'pending' ? answer : message.content} />
                  : <p>{message.status === 'failed'
                    ? 'Request failed. Check the model and project permissions.' : 'Response interrupted.'}</p>}
              {message.role === 'agent' && message.status === 'completed' &&
                <AnswerActions text={message.content} sources={answerSources(message.response_metadata?.sources, projectId)}
                  status={sourceStatus?.messageId === message.id ? sourceStatus.text : undefined}
                  inspect={target => void inspectSource(message.id, target)} />}
            </article>
          })}
          {!answer && phase !== 'ready' && phase !== 'unavailable' && <p role="status">{{
            loading: 'Loading conversation…', sending: 'Sending…', running: 'Working…', cancelling: 'Cancelling…',
          }[phase]}</p>}
        </div>
        <footer className="lynx-footer">
          {chat.readOnly && <p role="status">Read-only. {chat.readOnly} Select New conversation to ask a question.</p>}
          {chat.error && <p role="alert">{chat.error}</p>}
          {!chat.readOnly && model.warning && <p role="status">{model.warning}</p>}
          {model.status === 'failed' && <p role="alert">Could not verify saved settings. <button onClick={model.retry}>Retry</button></p>}
          {chat.context && <button className="lynx-item" disabled={phase !== 'ready'} onClick={() => chat.setContext(undefined)}>
            {chat.context.item_kind === 'github' ? 'GitHub item' : chat.context.item_kind} attached <X aria-label="Remove" />
          </button>}
          <form onSubmit={event => { event.preventDefault(); send(draft) }}>
            <textarea aria-label={'Ask ' + name} placeholder={'Ask ' + name + '…'} ref={composer} rows={2}
              maxLength={10000} value={draft} readOnly={!!chat.readOnly || phase !== 'ready'}
              onChange={event => chat.setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  send(draft)
                }
              }} />
            <div className="lynx-controls">
              {demo ? <span>Demo responses</span> : model.agent && model.settings ?
                <CompactModelSelector portalTarget={dialog} presentation="composer" catalog={model.agent.model_catalog}
                  disabled={!!chat.readOnly || model.status !== 'ready' || phase !== 'ready'} selectedModelId={model.settings.selected_model}
                  cloudEffort={model.effort} onModelChange={model.select}
                  onEffortChange={effort => void model.save({ cloud: { effort } })} />
                : model.status === 'loading' && <span role="status">Loading models…</span>}
              {phase === 'running' || phase === 'cancelling'
                ? <button type="button" aria-label="Cancel run" className="lynx-send" disabled={phase === 'cancelling'}
                  onClick={() => void chat.cancel()}><Square /></button>
                : <button type="submit" aria-label="Send" className="lynx-send" disabled={disabled || !draft.trim()}><ArrowUp /></button>}
            </div>
          </form>
          {!demo && !chat.readOnly && model.settings?.selected_model === 'meta/muse-ember-1.1' &&
            <p className="lynx-privacy">OpenRouter Safety Retention may allow storage for abuse prevention.</p>}
          {!demo && model.settings && <p className="lynx-privacy">{model.status === 'saving' ? 'Saving model settings…' :
            'Project cloud access ' + (model.settings.allow_project_cloud ? 'on' : 'off')}</p>}
        </footer>
      </div>
    </div>
  </div>
}
