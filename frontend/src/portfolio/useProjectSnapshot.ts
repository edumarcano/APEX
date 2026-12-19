import { createContext, useContext, useEffect, useEffectEvent, useRef, useState } from 'react'

import { ProjectRequestError, projectRequest, type ProjectReference } from './projectChoices'
import type { Portfolio, RepositoryLinks } from './types'

type Problem = 'mode' | 'stale' | 'missing' | 'invalid' | 'unavailable'

export const ProjectModeConflict = createContext<(() => void) | null>(null)

function projectProblem(error: unknown): Problem {
  if (error instanceof ProjectRequestError) {
    if (error.status === 412) return 'mode'
    if (error.status === 409) return 'stale'
    if (error.status === 404) return 'missing'
    if (error.status === 422) return 'invalid'
  }
  return 'unavailable'
}

export function useProjectSnapshot<T>(
  url: string, mode: Portfolio['mode'] | undefined, parse: (value: unknown) => T, readOptions?: RequestInit,
  isOlder?: (candidate: T, current: T) => boolean,
) {
  const [snapshot, setSnapshot] = useState<T | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const invalidate = useContext(ProjectModeConflict)

  function reportProblem(failure: Problem) {
    // Retire the session before a local reload button can accept a click.
    if (failure === 'mode' && invalidate) invalidate()
    else setProblem(failure)
  }

  const reportReadProblem = useEffectEvent(reportProblem)
  const [pending, setPending] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const operation = useRef<AbortController | null>(null)

  async function read(controller: AbortController, expectedMode = mode) {
    const response = await projectRequest(url, controller.signal, expectedMode, readOptions)
    const value: unknown = await response.json()
    controller.signal.throwIfAborted()
    return parse(value)
  }

  // A lifecycle write can finish on either side of a background read. Keep the
  // read alive for mode conflicts and compare against the latest committed state.
  function accept(value: T) {
    setSnapshot(current => current !== null && isOlder?.(value, current) ? current : value)
  }

  const load = useEffectEvent((controller: AbortController) => read(controller))

  const acceptRead = useEffectEvent(accept)
  useEffect(() => {
    const controller = new AbortController()
    operation.current = controller
    void load(controller).then((value) => {
      if (!controller.signal.aborted) acceptRead(value)
    }, (error: unknown) => {
      if (!controller.signal.aborted) reportReadProblem(projectProblem(error))
    }).finally(() => {
      if (!controller.signal.aborted) {
        operation.current = null
        setPending(false)
      }
    })
    return () => operation.current?.abort()
  }, [url, mode, attempt])

  function reload(retainSnapshot = false) {
    if (operation.current) return
    if (!retainSnapshot) setSnapshot(null)
    setPending(true)
    setProblem(null)
    setAttempt((value) => value + 1)
  }

  async function save(destination: string, init: RequestInit, expectedMode: Portfolio['mode'],
    options?: { returnsSnapshot?: true; deadline?: number; onConflict?: () => void; onWriteSettled?: () => void; onSaved?: (value: T) => void }) {
    if (operation.current || (problem && problem !== 'invalid')) return false
    const controller = new AbortController()
    operation.current = controller
    setPending(true)
    setProblem(null)
    let wrote = false
    try {
      const response = await projectRequest(destination, controller.signal, expectedMode, init, options?.deadline)
        .finally(options?.onWriteSettled)
      wrote = true
      const value = options?.returnsSnapshot ? parse(await response.json()) : await read(controller, expectedMode)
      if (controller.signal.aborted) return false
      setSnapshot(value)
      options?.onSaved?.(value)
      return true
    } catch (error) {
      let failure = projectProblem(error)
      if (!wrote && !controller.signal.aborted && options?.onConflict && failure === 'stale') {
        options.onConflict()
        try {
          const latest = await read(controller, expectedMode)
          if (!controller.signal.aborted) setSnapshot(latest)
          return false
        } catch (reloadError) {
          failure = projectProblem(reloadError)
        }
      }
      if (!controller.signal.aborted) {
        reportProblem(wrote && failure === 'invalid' ? 'unavailable' : failure)
        if (failure === 'mode') setSnapshot(null)
      }
      return false
    } finally {
      if (!controller.signal.aborted) {
        operation.current = null
        setPending(false)
      }
    }
  }

  function adopt(value: T) {
    if (!problem) accept(value)
  }

  return { snapshot, problem, pending, reload, save, adopt }
}

export function useRefreshReferenceLinks(
  mode: Portfolio['mode'] | undefined, references: readonly (ProjectReference | null)[], latest: RepositoryLinks,
  snapshot: Pick<ReturnType<typeof useProjectSnapshot>, 'reload' | 'pending' | 'problem'>, projectionRevision?: number,
) {
  const lastProjection = useRef(projectionRevision)
  const observed = useRef<Record<string, number>>({})
  const checkRecovery = useEffectEvent(() => {
    if (snapshot.pending || snapshot.problem) return
    // A refresh can change open membership without changing the repository URL.
    let needsRead = lastProjection.current !== projectionRevision && references.some(ref => ref?.source.kind === 'github')
    lastProjection.current = projectionRevision
    for (const reference of references) {
      if (reference?.source.kind !== 'github' || !reference.repository) continue
      const { id, link } = reference.repository
      const newer = latest[id]
      const key = `${mode}:${id}`
      if (newer?.url && newer.revision > Math.max(link.revision, observed.current[key] ?? -1)) {
        observed.current[key] = newer.revision
        needsRead = true
      }
    }
    if (needsRead) snapshot.reload(true)
  })
  useEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) checkRecovery()
    })
    return () => { cancelled = true }
  }, [mode, references, latest, snapshot.pending, snapshot.problem, projectionRevision])
}
