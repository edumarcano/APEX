import { useLayoutEffect, useRef, useState } from 'react'

import { MaintenanceMerges, MarkList, type PinActions } from './ProjectActivity'
import { acknowledgeShipping, catchUpBatchSize } from './requests'
import type { Portfolio, PortfolioProject, TimelineMark } from './types'

type CatchUp = { phase: 'saving' } | {
  phase: 'finished'; total: number; remaining: ReadonlySet<string>; rejectedAtReload: number | null
}

function itemCount(count: number) {
  return `${count} ${count === 1 ? 'item' : 'items'}`
}

export function ProjectShipping({ project, mode, marks, onAcknowledged, getReloadAttempt, lastSuccessfulReload,
  onReloadProjects, reloadingProjects, ...actions }: {
    project: PortfolioProject; mode: Portfolio['mode']; marks: TimelineMark[]
    getReloadAttempt: () => number; lastSuccessfulReload: number
    onAcknowledged: (ids: ReadonlySet<string>) => boolean
    onReloadProjects: (focusManagement: boolean) => void; reloadingProjects: boolean
  } & PinActions) {
  const [catchUp, setCatchUp] = useState<CatchUp | null>(null)
  const inFlight = useRef<AbortController | null>(null)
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
  const result = catchUp?.phase === 'finished' ? catchUp : null
  if (result?.remaining.size) {
    // Keep positive evidence even after an acknowledged item leaves the projection.
    const confirmed = project.items.filter(({ id, acknowledged }) => acknowledged && result.remaining.has(id))
    if (confirmed.length) {
      const remaining = new Set(result.remaining)
      for (const { id } of confirmed) remaining.delete(id)
      setCatchUp({ ...result, remaining })
    }
  }
  const needsReload = result !== null && result.rejectedAtReload !== null && lastSuccessfulReload <= result.rejectedAtReload
  const retryIds = shown.filter((id) => result?.remaining.has(id))
  const itemIds = retryIds.length ? retryIds : shown
  const buttonVisible = itemIds.length > 0 || catchUp !== null
  const disabled = needsReload ? reloadingProjects : catchUp?.phase === 'saving' || itemIds.length === 0
  const problem = needsReload ? 'The portfolio mode changed. Reload projects before catching up.'
    : result?.remaining.size ? retryIds.length ? 'APEX could not confirm the rest.' : 'Unconfirmed items are no longer shown.' : null

  useLayoutEffect(() => () => inFlight.current?.abort(), [])
  useLayoutEffect(() => {
    // A refresh or receipt can move a focused entry into a closed history group.
    if (lastFocus.current && !lastFocus.current.isConnected && document.activeElement === document.body &&
        !section.current?.closest('[hidden]')) {
      (buttonVisible ? button.current : heading.current)?.focus()
    }
  })

  async function saveCatchUp(ids: string[]) {
    if (inFlight.current || ids.length === 0) return
    const controller = new AbortController()
    const { signal } = controller
    inFlight.current = controller
    setCatchUp({ phase: 'saving' })
    const remaining = new Set(ids)
    let rejectedAtReload: number | null = null
    try {
      for (let start = 0; start < ids.length; start += catchUpBatchSize) {
        const receipt = await acknowledgeShipping(project.id, mode, ids.slice(start, start + catchUpBatchSize), signal)
        if (signal.aborted) return
        if (receipt.kind === 'mode-changed') {
          // A reload already underway can still report the old mode.
          rejectedAtReload = getReloadAttempt()
          break
        }
        if (!onAcknowledged(receipt.ids)) return
        for (const id of receipt.ids) remaining.delete(id)
      }
    } catch {
      // Keep confirmed batches. The unresolved IDs can be submitted again explicitly.
    } finally {
      inFlight.current = null
      if (!signal.aborted) setCatchUp({ phase: 'finished', total: ids.length, remaining, rejectedAtReload })
    }
  }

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
    <button ref={button} hidden={!buttonVisible} type="button" aria-disabled={disabled} onClick={() => {
      if (disabled || section.current?.closest('[hidden]')) return
      if (needsReload) onReloadProjects(true)
      else void saveCatchUp(itemIds)
    }}>{needsReload ? 'Reload projects' : catchUp?.phase === 'saving' ? 'Saving catch-up…' : itemIds.length > 0
      ? `${retryIds.length ? 'Retry catch-up' : 'Catch up'} on ${itemCount(itemIds.length)}` : 'Catch up'}</button>
    {result && <p role={problem ? 'alert' : 'status'}>
      {result.remaining.size > 0 ? `${result.total - result.remaining.size} of ` : ''}{itemCount(result.total)} acknowledged.
      {problem && ` ${problem}`}
    </p>}
  </section>
}
