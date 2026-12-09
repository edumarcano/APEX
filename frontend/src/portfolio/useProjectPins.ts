import { useEffect, useRef, useState } from 'react'

import { isPin, isPinPage } from './data'
import { modeHeaders, pinUrl, projectPinsUrl, requestSignal } from './requests'
import type { Portfolio, PortfolioPin, PortfolioPinMarker, PortfolioPinPage } from './types'

export type PinChange =
  | { kind: 'add'; id: string; itemId: string | null; text: string }
  | { kind: 'edit'; pin: PortfolioPin; text: string }
  | { kind: 'remove'; pin: PortfolioPin }

type PinOperation = 'list' | 'check' | PinChange['kind']
type PinResult<T> = { ok: true; value: T } | { ok: false; status: number }

class PinRequestError extends Error {
  readonly status: number

  constructor(status: number) {
    super('Portfolio pin request failed')
    this.status = status
  }
}

function mergePins(previous: PortfolioPin[], incoming: PortfolioPin[]) {
  const pins = new Map(previous.map((pin) => [pin.id, pin]))
  for (const pin of incoming) pins.set(pin.id, pin)
  return [...pins.values()]
}

export function useProjectPins(mode: Portfolio['mode'], projectId: string, onMarker: (marker: PortfolioPinMarker, change: 'add' | 'remove') => void) {
  const [page, setPage] = useState<PortfolioPinPage | null>(null)
  const [listFailure, setListFailure] = useState<{ cursor: string | null } | null>(null)
  const [pending, setPending] = useState<PinOperation | null>(null)
  const [modeChanged, setModeChanged] = useState(false)
  const operation = useRef<{ kind: PinOperation; controller: AbortController } | null>(null)

  useEffect(() => () => operation.current?.controller.abort(), [])

  async function run<T>(kind: PinOperation, request: (signal: AbortSignal) => Promise<T>, restartList = false): Promise<PinResult<T> | null> {
    const active = operation.current
    if (active && (!restartList || active.kind !== 'list')) return null
    active?.controller.abort()
    const controller = new AbortController()
    operation.current = { kind, controller }
    setPending(kind)
    try {
      const value = await request(requestSignal(controller.signal))
      if (controller.signal.aborted) return null
      return { ok: true, value }
    } catch (error) {
      if (controller.signal.aborted) return null
      const status = error instanceof PinRequestError ? error.status : 0
      if (status === 412) setModeChanged(true)
      return { ok: false, status }
    } finally {
      if (operation.current?.controller === controller) {
        operation.current = null
        if (!controller.signal.aborted) setPending(null)
      }
    }
  }

  async function readPage(cursor: string | null, signal: AbortSignal) {
    const url = projectPinsUrl(projectId) + (cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`)
    const response = await fetch(url, { headers: modeHeaders(mode), signal })
    if (!response.ok) throw new PinRequestError(response.status)
    const payload: unknown = await response.json()
    if (!isPinPage(payload, projectId) || (cursor !== null && payload.next_cursor === cursor)) throw new Error('Invalid portfolio pin page')
    return payload
  }

  async function load(cursor: string | null) {
    const result = await run('list', (signal) => readPage(cursor, signal), cursor === null)
    if (!result) return
    if (!result.ok) {
      setListFailure({ cursor })
      return
    }
    setListFailure(null)
    setModeChanged(false)
    setPage((current) => cursor === null || !current ? result.value : {
      pins: mergePins(current.pins, result.value.pins), next_cursor: result.value.next_cursor,
    })
  }

  function applySavedPin(pin: PortfolioPin, kind: PinChange['kind']) {
    setPage((current) => {
      if (!current) return current
      const pins = kind === 'add' ? [pin, ...current.pins.filter((saved) => saved.id !== pin.id)]
        .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))
        : kind === 'edit' ? current.pins.map((saved) => saved.id === pin.id ? pin : saved)
          : current.pins.filter((saved) => saved.id !== pin.id)
      return { ...current, pins }
    })
    if (kind !== 'edit') {
      const { id, item_id, created_at } = pin
      onMarker({ id, item_id, created_at }, kind)
    }
  }

  async function save(change: PinChange) {
    if (modeChanged) return null
    const result = await run(change.kind, async (signal) => {
      const headers = modeHeaders(mode)
      const url = change.kind === 'add' ? projectPinsUrl(projectId) : pinUrl(change.pin.id)
      if (change.kind === 'remove') {
        const response = await fetch(`${url}?expected_revision=${change.pin.revision}`, { method: 'DELETE', headers, signal })
        if (response.status !== 204) throw new PinRequestError(response.status)
        return change.pin
      }
      const body = change.kind === 'add' ? { id: change.id, item_id: change.itemId, text: change.text }
        : { text: change.text, expected_revision: change.pin.revision }
      const response = await fetch(url, {
        method: change.kind === 'add' ? 'POST' : 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal,
      })
      if (!response.ok) throw new PinRequestError(response.status)
      const pin: unknown = await response.json()
      const id = change.kind === 'add' ? change.id : change.pin.id
      const itemId = change.kind === 'add' ? change.itemId : change.pin.item_id
      if (!isPin(pin) || pin.id !== id || pin.project_id !== projectId || pin.item_id !== itemId) throw new Error('Invalid saved pin')
      return pin
    })
    if (result?.ok) applySavedPin(result.value, change.kind)
    return result
  }

  async function checkCurrent(pin: PortfolioPin) {
    if (modeChanged) return null
    const result = await run('check', async (signal) => {
      let cursor: string | null = null
      const seen = new Set<string>()
      do {
        const page = await readPage(cursor, signal)
        const current = page.pins.find(({ id }) => id === pin.id)
        if (current) return current
        cursor = page.next_cursor
        if (cursor === null) return null
        if (seen.has(cursor)) throw new Error('Repeated pin cursor')
        seen.add(cursor)
      } while (!signal.aborted)
      throw signal.reason
    })
    if (result?.ok) {
      if (result.value) applySavedPin(result.value, 'edit')
      else applySavedPin(pin, 'remove')
    }
    return result
  }

  return { page, listFailure, pending, modeChanged, load, save, checkCurrent }
}
