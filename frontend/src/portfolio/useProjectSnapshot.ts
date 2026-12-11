import { useEffect, useEffectEvent, useRef, useState } from 'react'

import { ProjectRequestError, projectRequest } from './projectChoices'
import type { Portfolio } from './types'

type Problem = 'mode' | 'stale' | 'missing' | 'invalid' | 'unavailable'

function projectProblem(error: unknown): Problem {
  if (error instanceof ProjectRequestError) {
    if (error.status === 412) return 'mode'
    if (error.status === 409) return 'stale'
    if (error.status === 404) return 'missing'
    if (error.status === 422) return 'invalid'
  }
  return 'unavailable'
}

export function useProjectSnapshot<T>(url: string, mode: Portfolio['mode'] | undefined, parse: (value: unknown) => T) {
  const [snapshot, setSnapshot] = useState<T | null>(null)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [pending, setPending] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const operation = useRef<AbortController | null>(null)

  async function read(controller: AbortController, expectedMode = mode) {
    const response = await projectRequest(url, controller.signal, expectedMode)
    const value: unknown = await response.json()
    controller.signal.throwIfAborted()
    return parse(value)
  }

  const load = useEffectEvent((controller: AbortController) => read(controller))

  useEffect(() => {
    const controller = new AbortController()
    operation.current = controller
    void load(controller).then((value) => {
      if (!controller.signal.aborted) setSnapshot(value)
    }, (error: unknown) => {
      if (!controller.signal.aborted) setProblem(projectProblem(error))
    }).finally(() => {
      if (!controller.signal.aborted) {
        operation.current = null
        setPending(false)
      }
    })
    return () => operation.current?.abort()
  }, [url, mode, attempt])

  function reload() {
    if (operation.current) return
    setSnapshot(null)
    setPending(true)
    setProblem(null)
    setAttempt((value) => value + 1)
  }

  async function save(destination: string, init: RequestInit, expectedMode: Portfolio['mode']) {
    if (operation.current || (problem && problem !== 'invalid')) return false
    const controller = new AbortController()
    operation.current = controller
    setPending(true)
    setProblem(null)
    let wrote = false
    try {
      await projectRequest(destination, controller.signal, expectedMode, init)
      wrote = true
      const value = await read(controller, expectedMode)
      if (controller.signal.aborted) return false
      setSnapshot(value)
      return true
    } catch (error) {
      if (!controller.signal.aborted) {
        const failure = projectProblem(error)
        setProblem(wrote && failure === 'invalid' ? 'unavailable' : failure)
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

  return { snapshot, problem, pending, reload, save }
}
