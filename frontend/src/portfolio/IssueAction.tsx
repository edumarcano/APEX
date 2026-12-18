import { useContext, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { DeferredPresentation } from '../components/DeferredPresentation'
import { ExternalAnchor } from '../components/ExternalAnchor'
import { ProjectRequestError } from './projectChoices'
import { ProjectModeConflict } from './useProjectSnapshot'
import { IssueLinkContext, IssueRepositoryChanged, issueNumber, issueProblem, readIssue, type IssueDetail, type IssueSource } from './issueDetail'

const loadContent = () => import('./ProjectFileContent')

type View = { phase: 'loading' } | { phase: 'ready'; issue: IssueDetail } | { phase: 'failed'; message: string }

export function IssueAction({ source, title, blocked, number, inline }: {
  source: IssueSource; title: string; blocked?: boolean; number?: number; inline?: boolean
}) {
  const parsed = issueNumber(source)
  if (!parsed || (!inline && typeof parsed === 'string') || (number !== undefined && number !== parsed)) return null
  // A mode, item, or link revision change retires both the request and its displayed content.
  return <IssueTrigger key={JSON.stringify(source)} inline={inline} source={source} title={title} blocked={blocked} />
}

function IssueTrigger({ source, title, blocked, inline }: { inline?: boolean; source: IssueSource; title: string; blocked?: boolean }) {
  const recordLinks = useContext(IssueLinkContext)
  const invalidate = useContext(ProjectModeConflict)
  const [view, setView] = useState<View | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<AbortController | null>(null)
  const titleId = useId()
  useLayoutEffect(() => () => request.current?.abort(), [])
  const visible = view !== null
  useLayoutEffect(() => {
    const panel = dialog.current
    if (!panel) return
    panel.showModal()
    const row = trigger.current?.closest('article, section')
    return () => {
      panel.close()
      queueMicrotask(() => {
        if (document.activeElement === document.body && row?.isConnected) {
          for (const button of row.querySelectorAll<HTMLButtonElement>('button:enabled')) {
            if (button.closest('[hidden]')) continue
            button.focus()
            if (document.activeElement === button) break
          }
        }
      })
    }
  }, [visible])

  function close() {
    request.current?.abort()
    request.current = null
    dialog.current?.close()
    setView(null)
    trigger.current?.focus()
  }

  async function open() {
    if (blocked || request.current) return
    const controller = new AbortController()
    request.current = controller
    setView({ phase: 'loading' })
    try {
      const issue = await readIssue(source, controller.signal)
      if (!controller.signal.aborted) setView({ phase: 'ready', issue })
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof ProjectRequestError && error.status === 412) invalidate?.()
      if (error instanceof ProjectRequestError && error.status === 409) {
        const { id, link } = source.repository
        const observed = error instanceof IssueRepositoryChanged ? error.link : { revision: link.revision, url: null }
        recordLinks?.(source.mode, { [id]: observed })
      }
      setView({ phase: 'failed', message: issueProblem(error) })
    }
  }

  const issue = view?.phase === 'ready' ? view.issue : null
  const content = view && <>
    {view.phase === 'loading' && <p role="status">Loading issue…</p>}
    {view.phase === 'failed' && <p role="alert">{view.message}</p>}
    {issue && <>
      <p>{issue.repository} #{issue.number} · {issue.state === 'open' ? 'Open' : 'Closed'}</p>
      {issue.labels.length > 0 && <ul className="projects-actions" aria-label="Labels">
        {issue.labels.map((label, index) => <li key={index}>{label}</li>)}
      </ul>}
      {issue.milestone && <p>Milestone: {issue.milestone}</p>}
      {issue.body ? <DeferredPresentation load={loadContent} componentProps={{ preview: { format: 'markdown', text: issue.body } }}
        fallback={<p role="status">Preparing issue…</p>}
        renderError={() => <pre>{issue.body}</pre>} /> : <p>No description.</p>}
    </>}
  </>
  if (inline) return <>
    <button type="button" ref={trigger} aria-expanded={visible} disabled={!visible && blocked}
      aria-label={`${visible ? 'Hide' : 'Read'} issue: ${title}`}
      onClick={() => visible ? close() : void open()}>{visible ? 'Hide issue' : 'Read issue'}</button>
    {view && <section className="projects-issue">
      {issue && issue.title !== title && <h4>{issue.title}</h4>}
      {content}
    </section>}
  </>
  return <>
    <button type="button" ref={trigger} aria-haspopup="dialog" aria-label={`Read issue: ${title}`}
      aria-disabled={blocked} onClick={() => void open()}>Read issue</button>
    {view && createPortal(<dialog className="portfolio-management projects-issue" aria-labelledby={titleId}
      ref={dialog} onCancel={(event) => { event.preventDefault(); close() }}>
      <div className="portfolio-management-header projects-actions">
        <button type="button" onClick={close}>Back</button>
        {issue && <ExternalAnchor href={issue.url} target="_blank" rel="noreferrer">Open in GitHub</ExternalAnchor>}
      </div>
      <div className="portfolio-management-body">
        <h2 id={titleId}>{issue?.title ?? title}</h2>
        {content}
      </div>
    </dialog>, document.querySelector('.portfolio') ?? document.body)}
  </>
}
