import { useContext, useLayoutEffect, useRef, useState } from 'react'

import { MaintenanceMerges, MarkList, type PinActions } from './ProjectActivity'
import { acknowledgeShipping, catchUpBatchSize } from './requests'
import { ProjectModeConflict } from './useProjectSnapshot'
import type { Portfolio, PortfolioProject, TimelineMark } from './types'

type CatchUp = { total: number; remaining: ReadonlySet<string> } & (
  { phase: 'saving' } | { phase: 'finished'; rejectedAtReload: number | null }
)

function recordConfirmations(attempt: CatchUp, ids: Iterable<string>): CatchUp {
  const remaining = new Set(attempt.remaining)
  for (const id of ids) remaining.delete(id)
  return remaining.size === attempt.remaining.size ? attempt : { ...attempt, remaining }
}

function itemCount(count: number) {
  return `${count} ${count === 1 ? 'item' : 'items'}`
}

export type ShippingProps = {
  project: PortfolioProject; mode: Portfolio['mode']; marks: TimelineMark[]
  getReloadAttempt: () => number; lastSuccessfulReload: number
  onAcknowledged: (ids: ReadonlySet<string>) => boolean
  onReloadProjects: (focusManagement: boolean) => void; reloadingProjects: boolean
}

export function ShippingAction({ project, mode, onAcknowledged, getReloadAttempt, lastSuccessfulReload,
  onReloadProjects, reloadingProjects, shown, button, feed = false }: Omit<ShippingProps, 'marks'> & {
    shown: string[]; button?: React.Ref<HTMLButtonElement>; feed?: boolean
  }) {
  const invalidate = useContext(ProjectModeConflict)
  const [catchUp, setCatchUp] = useState<CatchUp | null>(null)
  const inFlight = useRef<AbortController | null>(null)
  if (catchUp?.remaining.size) {
    // Keep confirmations seen while saving, even if an item leaves the window before the receipt arrives.
    const confirmedIds = project.items.filter(({ id, acknowledged }) => acknowledged && catchUp.remaining.has(id)).map(({ id }) => id)
    if (confirmedIds.length) setCatchUp(recordConfirmations(catchUp, confirmedIds))
  }
  const result = catchUp?.phase === 'finished' ? catchUp : null
  const needsReload = result !== null && result.rejectedAtReload !== null && lastSuccessfulReload <= result.rejectedAtReload
  const retryIds = shown.filter((id) => result?.remaining.has(id))
  const itemIds = retryIds.length ? retryIds : shown
  const buttonVisible = feed || itemIds.length > 0 || catchUp !== null
  const disabled = needsReload ? reloadingProjects : catchUp?.phase === 'saving' || itemIds.length === 0
  const problem = needsReload ? 'The portfolio mode changed. Reload projects before catching up.'
    : result?.remaining.size ? retryIds.length ? 'APEX could not confirm the rest.' : 'Unconfirmed items are no longer shown.' : null

  useLayoutEffect(() => () => inFlight.current?.abort(), [])

  async function saveCatchUp(ids: string[]) {
    if (inFlight.current || ids.length === 0) return
    const controller = new AbortController()
    const { signal } = controller
    inFlight.current = controller
    // Keep failures hidden by a narrower Feed filter, but submit only the visible snapshot.
    const remaining = new Set(feed ? result?.remaining : undefined)
    for (const id of ids) remaining.add(id)
    setCatchUp({ phase: 'saving', total: remaining.size, remaining })
    let rejectedAtReload: number | null = null
    try {
      for (let start = 0; start < ids.length; start += catchUpBatchSize) {
        const receipt = await acknowledgeShipping(project.id, mode, ids.slice(start, start + catchUpBatchSize), signal)
        if (signal.aborted) return
        if (receipt.kind === 'mode-changed') {
          if (invalidate) { invalidate(); return }
          // A reload already underway can still report the old mode.
          rejectedAtReload = getReloadAttempt()
          break
        }
        if (!onAcknowledged(receipt.ids)) return
        if (receipt.ids.size) setCatchUp((attempt) => attempt?.phase === 'saving' ? recordConfirmations(attempt, receipt.ids) : attempt)
      }
    } catch {
      // Keep confirmed batches. The unresolved IDs can be submitted again explicitly.
    } finally {
      inFlight.current = null
      if (!signal.aborted) setCatchUp((attempt) => attempt?.phase === 'saving' ? { ...attempt, phase: 'finished', rejectedAtReload } : attempt)
    }
  }

  let label = feed ? 'Mark shown as read' : 'Catch up'
  if (needsReload) label = 'Reload projects'
  else if (catchUp?.phase === 'saving') label = feed ? 'Marking as read…' : 'Saving catch-up…'
  else if (feed && retryIds.length) label = `Retry marking ${itemCount(retryIds.length)} as read`
  else if (!feed && itemIds.length) label = `${retryIds.length ? 'Retry catch-up' : 'Catch up'} on ${itemCount(itemIds.length)}`

  return <>
    <button ref={button} hidden={!buttonVisible} type="button" aria-disabled={disabled} onClick={(event) => {
      if (disabled || event.currentTarget.closest('[hidden]')) return
      if (needsReload) onReloadProjects(true)
      else void saveCatchUp(itemIds)
    }}>{label}</button>
    {result && <p role={problem ? 'alert' : 'status'}>
      {result.remaining.size > 0 ? `${result.total - result.remaining.size} of ` : ''}{itemCount(result.total)} acknowledged.
      {problem && ` ${problem}`}
    </p>}
  </>
}

export function ProjectShipping({ project, marks, pinCounts, blocked, onPin, ...receipt }: ShippingProps & PinActions) {
  const actions = { pinCounts, blocked, onPin }
  const section = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const lastFocus = useRef<HTMLElement | null>(null)

  const shipped = marks.filter((mark) => mark.item.kind === 'release' || mark.label === 'PR merged').reverse()
  const latestRelease = shipped.find((mark) => mark.item.kind === 'release')
  const isRoutine = (mark: TimelineMark) => mark.item.routine === true && !actions.pinCounts.has(mark.item.id)
  const unseen = shipped.filter((mark) => mark !== latestRelease && !mark.item.acknowledged)
  const merges = unseen.filter((mark) => mark.label === 'PR merged' && !isRoutine(mark))
  const named = [...(latestRelease ? [latestRelease] : []), ...merges.slice(0, 2)]
  const more = [...unseen.filter((mark) => mark.item.kind === 'release'), ...merges.slice(2)]
  const maintenance = unseen.filter(isRoutine)
  const earlier = shipped.filter((mark) => mark !== latestRelease && mark.item.acknowledged)
  // The named entries and the two visible count summaries represent this entire set.
  const shown = [...new Set([...named, ...more, ...maintenance].filter((mark) => !mark.item.acknowledged).map(({ item }) => item.id))]
  useLayoutEffect(() => {
    // A refresh or receipt can move a focused entry into a closed history group.
    if (lastFocus.current && !lastFocus.current.isConnected && document.activeElement === document.body &&
        !section.current?.closest('[hidden]')) {
      (button.current?.hidden ? heading.current : button.current)?.focus()
    }
  })

  return <section ref={section} aria-label="Shipped" className="portfolio-workspace-column portfolio-shipping"
    onFocusCapture={(event) => { lastFocus.current = event.target }}
    onBlurCapture={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) lastFocus.current = null }}>
    <h3 ref={heading} tabIndex={-1}>Shipped</h3>
    {!project.has_caught_up && shipped.length > 0 && <p className="portfolio-workspace-muted">Recent shipping</p>}
    {shipped.length === 0 && <p className="portfolio-workspace-muted">No observed releases or merges in this window.</p>}
    <MarkList marks={named} compact highlightUnseen={project.has_caught_up} {...actions} />
    {more.length > 0 && <details>
      <summary>{project.has_caught_up ? <span className="portfolio-unseen">More new releases and merges ({more.length})</span>
        : `More releases and merges (${more.length})`}</summary>
      <MarkList marks={more} compact highlightUnseen={project.has_caught_up} {...actions} />
    </details>}
    <MaintenanceMerges marks={maintenance} compact highlightUnseen={project.has_caught_up} {...actions} />
    {earlier.length > 0 && <details>
      <summary>Acknowledged shipping ({earlier.length})</summary>
      <MarkList marks={earlier.filter((mark) => !isRoutine(mark))} compact {...actions} />
      <MaintenanceMerges marks={earlier.filter(isRoutine)} compact {...actions} />
    </details>}
    <ShippingAction {...receipt} project={project} shown={shown} button={button} />
  </section>
}
