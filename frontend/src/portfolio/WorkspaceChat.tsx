import { CrestContext } from './crest'
import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  Clock3,
  Compass,
  ListChecks,
  Maximize2,
  Minimize2,
  History,
  SquarePen,
  Pencil,
  Plus,
  Square,
  X,
} from 'lucide-react'
import { useLynxModel } from '../hooks/useLynxModel'
import { useLynxThread, type ChatMemory } from '../hooks/useLynxThread'
import { answerSources, lynxClient } from '../lib/lynx'
import { AnswerActions, LynxAnswer } from '../components/LynxAnswer'
import { LynxBriefing } from '../components/LynxBriefing'
import { ModelMark } from '../components/ModelMark'
import type { DraftSession } from './useThoughtDrafts'
import type { ConversationAttachment, LynxItem, LynxScope, LynxPassage } from '../types/runs'
import { Choice } from './PreferenceControls'
import { ChatHalo } from './ChatHalo'
import { ChatSources } from './ChatSources'
import type { WorkspaceClient } from './workspaceData'
import { useOwnerMessage } from './useOwnerMessage'
import type { Thought, WorkspaceProject } from './types'
import '../components/LynxDrawer.css'
import './workspaceChat.css'

type Props = {
  changed: (id: string | undefined, rows: Thought[]) => void
  api: WorkspaceClient
  projects: WorkspaceProject[]
  sessions: Map<string, ChatMemory>
  id?: string
  item?: ConversationAttachment
  editor: (origin: string | null, history: boolean, draftId:string) => DraftSession
  conflict: () => void
  close: () => void
}

export default function WorkspaceChat(props: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const [wide, expand] = useState(false)
  const [key, choose] = useState(props.id ? 'project:' + props.id : 'general')
  const [item, setItem] = useState(props.item)
  const [history, showHistory] = useState(false)
  useLayoutEffect(() => {
    const node = modal.current!
    node.showModal()
    node.querySelector('textarea')?.focus()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={modal}
      className="lynx-drawer aurora"
      aria-label="Lynx"
      data-expanded={wide}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.close()
      }}
      onCancel={(e) => {
        e.preventDefault()
        props.close()
      }}
    >
      <Conversation
        key={key}
        {...props}
        item={item}
        scopeKey={key}
        history={history}
        wide={wide}
        toggle={() => expand(!wide)}
        show={showHistory}
        change={(next) => {
          setItem(undefined)
          choose(next)
          showHistory(false)
        }}
      />
    </dialog>
  )
}

type Panel = Props & {
  scopeKey: string
  wide: boolean
  history: boolean
  toggle: () => void
  show: (value: boolean) => void
  change: (key: string) => void
}
const icons = [Clock3, Compass, ListChecks]
function Passage({ passage }: { passage: LynxPassage }) {
  return (
    <details className="chat-passage">
      <summary>
        {passage.target ? (passage.target.selected ? 'Selected text' : 'Current draft') : 'Draft text'}
      </summary>
      <div tabIndex={0}>{passage.text}</div>
    </details>
  )
}

function DraftPreview({
  passage,
  name,
  replace,
}: {
  passage: LynxPassage
  name: string
  replace?: () => void
}) {
  const ref = useRef<HTMLDetailsElement>(null)
  function dismiss() {
    const node = ref.current
    if (!node) return
    node.open = false
    node.querySelector('summary')?.focus()
  }
  return (
    <details
      ref={ref}
      className="draft-preview"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && e.currentTarget.open) {
          e.preventDefault()
          e.stopPropagation()
          dismiss()
        }
      }}
    >
      <summary>
        <Pencil />
        {passage.target?.selected ? 'Selected text' : passage.target ? 'Current draft' : 'Draft text'}
      </summary>
      <section>
        <strong>Attachment</strong>
        <button type="button" aria-label="Close preview" onClick={dismiss}>
          <X />
        </button>
        <small>{name} &middot; Draft</small>
        <div tabIndex={0}>{passage.text}</div>
        <button
          type="button"
          disabled={!replace}
          onClick={() => {
            dismiss()
            replace?.()
          }}
        >
          <Plus />
          Replace attachment
        </button>
      </section>
    </details>
  )
}

function rewriteAction(passage: LynxPassage, replacement: string, id: string, editor: Props['editor']) {
  const target = passage.target
  if (!target) return null
  const session = editor(target.origin, target.history,target.id)
  if (session.active?.rewrite?.message === id) return <button onClick={session.undoRewrite}>Undo</button>
  const apply = session.suggest(passage, replacement, id)
  return apply ? <button onClick={apply}>Apply</button> : null
}

function Conversation({
  editor,
  changed,
  api,
  projects,
  sessions,
  scopeKey,
  item,
  conflict,
  close,
  wide,
  history,
  toggle,
  show,
  change,
}: Panel) {
  const scope = useMemo<LynxScope>(
    () =>
      scopeKey === 'general' || scopeKey === 'all'
        ? { kind: scopeKey }
        : { kind: 'project', project_id: scopeKey.slice(8) },
    [scopeKey],
  )
  const pid = scope.kind === 'project' ? scope.project_id : undefined
  const client = useMemo(() => lynxClient(api.mode, pid, conflict, scope), [api.mode, pid, conflict, scope])
  const demo = api.mode === 'demo'
  const model = useLynxModel(client, demo)
  const { setLynx, fail } = useContext(CrestContext) ?? {}
  const chat = useLynxThread(client, item, () => {
    fail?.('lynxError')
    if (!demo) model.retry()
  }, { sessions, key: scopeKey })
  const [source, inspect] = useState<{ target?: LynxItem; archived: boolean }>()
  const shortcut = useRef<{ id: string; label: string } | null>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const { thread, phase, draft, session, answer, context } = chat
  const busy = ['running', 'sending', 'cancelling'].includes(phase)
  useLayoutEffect(() => {
    if (!busy) return
    setLynx?.(phase === 'cancelling' ? 'stopping' : 'lynx')
    return () => setLynx?.(undefined)
  }, [busy, phase, setLynx])
  useLayoutEffect(() => {
    if (chat.error) fail?.('lynxError')
  }, [chat.error, fail])
  const local = useOwnerMessage(api, scope, draft, context, changed, () => {
    chat.setDraft('')
    chat.setContext(undefined)
  })
  const locked = local.pending || !!chat.readOnly || phase !== 'ready'
  const disabled = locked || (!local.command && (model.status !== 'ready' || !!model.warning))
  const compact = !!local.receipt || !!thread || busy || phase === 'loading' || !!source
  const entry = model.agent?.model_catalog.find((m) => m.model_id === model.settings?.selected_model)
  const effort = model.effort
  useLayoutEffect(() => {
    if (!source && !history) composer.current?.focus()
  }, [source, history])
  useLayoutEffect(() => {
    const node = log.current
    if (node && follow.current && !session?.artifact && window.getSelection()?.isCollapsed !== false)
      node.scrollTop = node.scrollHeight
  }, [thread, answer, session, local.receipt])
  function open(id?: string) {
    shortcut.current = null
    follow.current = true
    show(false)
    inspect(undefined)
    if (!id) model.resetDefault()
    local.clear()
    void chat.open(id)
  }
  function send() {
    if (disabled || !draft.trim()) return
    follow.current = true
    if (local.command) return void local.send()
    local.clear()
    const selected = shortcut.current
    shortcut.current = null
    void chat.send(model.inputs(), draft, selected?.label === draft ? selected.id : undefined)
  }
  function back() {
    inspect(undefined)
  }
  return (
    <div
      className="lynx-panel"
      data-compact={compact}
      data-busy={busy}
      onKeyDown={(e) => {
        if (!e.defaultPrevented && e.key === 'Escape' && (source || history)) {
          e.preventDefault()
          if (source) back()
          else show(false)
        }
      }}
    >
      <header className="lynx-head">
        <button aria-label="Conversations" aria-expanded={history} onClick={() => show(!history)}>
          <History />
        </button>
        <button disabled={local.pending || phase === 'sending'} aria-label="New conversation" onClick={() => open()}>
          <SquarePen />
        </button>
        <button aria-label={wide ? 'Collapse Lynx' : 'Expand Lynx'} onClick={toggle}>
          {wide ? <Minimize2 /> : <Maximize2 />}
        </button>
        <button aria-label="Close Lynx" onClick={close}>
          <X />
        </button>
      </header>
      <div className="chat-identity">
        <ChatHalo />
        <h2>Lynx</h2>
      </div>
      <div className="lynx-body">
        {history && (
          <nav className="lynx-history" aria-label="Conversations">
            <h3>Conversations</h3>
            {chat.history === null ? (
              <button onClick={chat.refresh}>Retry loading</button>
            ) : chat.history === undefined ? (
              'Loading…'
            ) : !chat.history.length ? (
              'No saved chats here.'
            ) : (
              chat.history.map((row) => (
                <button key={row.id} aria-current={row.id === chat.selected} onClick={() => open(row.id)}>
                  {row.title}
                </button>
              ))
            )}
          </nav>
        )}
        <div className="lynx-main">
          {source && (
            <ChatSources
              key={String(source.archived)}
              api={api}
              projects={projects}
              scope={scope}
              target={source.target}
              archived={source.archived}
              close={back}
              attach={
                source.target
                  ? undefined
                  : (next) => {
                      chat.setContext(next)
                      back()
                    }
              }
            />
          )}
          <div
            className="lynx-log"
            role="log"
            aria-label="Conversation"
            tabIndex={0}
            ref={log}
            hidden={!!source}
            onScroll={(e) => {
              const n = e.currentTarget
              follow.current = n.scrollHeight - n.scrollTop - n.clientHeight < 64
            }}
          >
            {!compact && phase === 'ready' && (
              <div className="lynx-shortcuts">
                {model.agent?.shortcuts?.[scope.kind]?.map(({ id, label }, i) => {
                  const Icon = icons[i % icons.length]
                  return (
                    <button
                      key={id}
                      disabled={!!draft.trim()}
                      onClick={() => {
                        shortcut.current = { id, label }
                        chat.setDraft(label)
                        composer.current?.focus()
                      }}
                    >
                      <Icon />
                      {label}
                      <ArrowUpRight />
                    </button>
                  )
                })}
              </div>
            )}
            {thread?.messages.map((m, i) => {
              const attached = m.request_metadata?.attachment
              const parent = thread.messages[i - 1]
              const passage =
                parent?.id === m.parent_message_id && parent?.role === 'user'
                  ? parent.request_metadata?.attachment
                  : undefined
              const rewrite =
                passage?.item_kind === 'text' && m.status === 'completed'
                  ? /^\s*<rewrite>([\s\S]+)<\/rewrite>\s*$/.exec(m.content)?.[1]
                  : undefined
              const archived = !!m.request_metadata?.include_archived
              if (m.status === 'pending' && !answer) return null
              if (session?.artifact && m.id === session.opening_message_id)
                return (
                  <LynxBriefing
                    key={m.id}
                    client={client}
                    session={session}
                    projectId={pid}
                    onCitation={(target) => inspect({ target, archived: false })}
                  />
                )
              return (
                <article className="lynx-message" key={m.id} data-role={m.role}>
                  {m.role === 'user' ? (
                    <>
                      {attached?.item_kind === 'text' ? (
                        <Passage passage={attached} />
                      ) : (
                        attached && (
                          <button
                            className="chat-tag"
                            onClick={() => inspect({ target: attached, archived })}
                          >
                            {attached.title ??
                              (attached.item_kind === 'github'
                                ? 'GitHub item'
                                : 'Attached ' + attached.item_kind)}
                          </button>
                        )
                      )}
                      {archived && <small>Includes archived thoughts</small>}
                      <p>{m.content}</p>
                    </>
                  ) : m.status === 'completed' || m.status === 'pending' ? (
                    <>
                      {rewrite ? (
                        <div className="chat-rewrite">{rewrite}</div>
                      ) : (
                        <LynxAnswer
                          text={
                            m.status === 'pending'
                              ? passage?.item_kind === 'text'
                                ? answer.replace(/^\s*<rewrite>/, '').replace(/<\/rewrite>\s*$/, '')
                                : answer
                              : m.content
                          }
                        />
                      )}
                      {m.status === 'completed' && (
                        <AnswerActions
                          text={rewrite ?? m.content}
                          action={
                            rewrite && passage?.item_kind === 'text'
                              ? rewriteAction(passage, rewrite, m.id, editor)
                              : null
                          }
                          sources={answerSources(m.response_metadata?.sources, pid, scope)}
                          inspect={(target) =>
                            inspect({
                              target,
                              archived: !!thread.messages[i - 1]?.request_metadata?.include_archived,
                            })
                          }
                        />
                      )}
                    </>
                  ) : (
                    <p>
                      Reply interrupted.{' '}
                      <button
                        disabled={locked || !!draft}
                        onClick={() => {
                          const previous = thread.messages[i - 1]
                          if (previous?.role === 'user') {
                            chat.setDraft(previous.content)
                            chat.setContext(previous.request_metadata?.attachment)
                            chat.setArchived(!!previous.request_metadata?.include_archived)
                            composer.current?.focus()
                          }
                        }}
                      >
                        Prepare retry
                      </button>
                    </p>
                  )}
                </article>
              )
            })}
            {local.receipt && <>
              <article className="lynx-message" data-role="user"><p>{local.receipt.message}</p></article>
              <article className="lynx-message" data-role="agent">
                <p>{local.receipt.summary}</p>
                <div className="lynx-answer-actions">
                  {!!local.receipt.rows.length && <details>
                    <summary>View changes</summary>
                    <ul>{local.receipt.rows.map(t => <li key={t.id}>{t.text.slice(0,120)}</li>)}</ul>
                  </details>}
                  {local.receipt.id && <button disabled={locked} onClick={() => void local.undo()}>Undo</button>}
                </div>
              </article>
            </>}
            {busy && !answer && <p role="status">{phase === 'cancelling' ? 'Stopping…' : 'Thinking…'}</p>}
          </div>
          <footer className="lynx-footer">
            {local.error && <p role="alert">{local.error}</p>}
            {local.command && <p role="status">{local.pending ? 'Checking selection...' : 'Local change on Send'}</p>}
            {chat.readOnly && <p>{chat.readOnly} Start a new chat to continue.</p>}
            {chat.error && <p role="alert">{chat.error}</p>}
            {model.warning && !chat.readOnly && <p role="status">{model.warning}</p>}
            {model.status === 'failed' && <button onClick={model.retry}>Reload model settings</button>}
            <Choice
              label="Project scope"
              value={scopeKey}
              select={change}
              locked={local.pending || model.status === 'saving' || phase === 'sending'}
              options={[
                { id: 'general', name: 'General' },
                ...projects.map((p) => ({ id: 'project:' + p.id, name: p.name })),
                { id: 'all', name: 'All projects' },
              ]}
            />
            <form
              onSubmit={(e) => {
                e.preventDefault()
                send()
              }}
            >
              {context && (
                <div className="chat-chip">
                  {context.item_kind === 'text' ? (
                    <DraftPreview
                      passage={context}
                      name={projects.find((p) => p.id === pid)?.name ?? 'General'}
                      replace={locked ? undefined : () => inspect({ archived: chat.archived })}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => inspect({ target: context, archived: chat.archived })}
                    >
                      {context.title ??
                        (context.item_kind === 'github' ? 'GitHub item' : 'Attached ' + context.item_kind)}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={locked}
                    aria-label="Remove attachment"
                    onClick={() => chat.setContext(undefined)}
                  >
                    <X />
                  </button>
                </div>
              )}
              {chat.archived && (
                <button type="button" disabled={locked} onClick={() => chat.setArchived(false)}>
                  Include archived thoughts <X />
                </button>
              )}
              <textarea
                ref={composer}
                placeholder="Ask Lynx…"
                aria-label="Ask Lynx"
                rows={1}
                value={draft}
                maxLength={10000}
                readOnly={locked}
                onChange={(e) => {
                  shortcut.current = null
                  chat.setDraft(e.target.value)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    send()
                  }
                }}
              />
              <div className="lynx-controls">
                <button
                  type="button"
                  aria-label={context ? 'Replace attachment' : 'Attach'}
                  disabled={locked}
                  onClick={() => inspect({ archived: chat.archived })}
                >
                  <Plus />
                </button>
                {demo
                  ? 'Demo'
                  : model.agent && (
                      <Choice
                        label="Model"
                        value={entry?.model_id ?? ''}
                        locked={locked || model.status !== 'ready'}
                        select={model.select}
                        summary={effort && effort[0].toUpperCase() + effort.slice(1)}
                        options={model.agent.model_catalog
                          .filter((m) => m.runtime === 'cloud')
                          .map((m) => ({
                            id: m.model_id,
                            name: m.display_name,
                            icon: <ModelMark modelId={m.model_id} provider={m.provider} />,
                            disabled: m.credentials_configured === false || m.status === 'disabled',
                          }))}
                        submenu={
                          effort && entry?.reasoning_options?.length ? (
                            <Choice
                              hover
                              label="Reasoning effort"
                              value={effort}
                              options={entry.reasoning_options.map((id) => ({
                                id,
                                name: id[0].toUpperCase() + id.slice(1),
                              }))}
                              select={(effort) => void model.save({ cloud: { effort } })}
                            />
                          ) : undefined
                        }
                      />
                    )}
                {phase === 'running' || phase === 'cancelling' ? (
                  <button
                    type="button"
                    className="lynx-send"
                    aria-label="Cancel run"
                    disabled={phase === 'cancelling'}
                    onClick={() => void chat.cancel()}
                  >
                    <Square />
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="lynx-send"
                    aria-label="Send"
                    disabled={disabled || !draft.trim()}
                  >
                    <ArrowUp />
                  </button>
                )}
              </div>
            </form>
          </footer>
        </div>
      </div>
      {source && !source.target && pid && (
        <label className="chat-archive">
          <input
            type="checkbox"
            checked={chat.archived}
            onChange={(e) => {
              chat.setArchived(e.target.checked)
              inspect({ archived: e.target.checked })
            }}
          />{' '}
          Include archived thoughts in this question
        </label>
      )}
    </div>
  )
}
