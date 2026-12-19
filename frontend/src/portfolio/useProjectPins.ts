import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'

import { parseDesk, projectChoiceUrls, type ReferenceLinkPolicy } from './projectChoices'
import { isPin, isPinPage, isRecord } from './data'
import { modeHeaders, pinUrl, projectPinsUrl, requestSignal } from './requests'
import type { PinStatus, Portfolio, PortfolioPin, PortfolioPinMarker, PortfolioPinPage } from './types'
import { ProjectModeConflict } from './useProjectSnapshot'

type Desk = ReturnType<typeof parseDesk>
type Receipt = Pick<Desk, 'revision' | 'desk_revision'> & { pin: PortfolioPin; expires: number }
type PinPatch = { text: string; status?: PinStatus } | { text?: string; status: PinStatus }
export type PinChange =
  | { kind: 'add'; id: string; itemId: string | null; text: string; status: PinStatus }
  | { kind: 'edit'; pin: PortfolioPin; patch: PinPatch }
  | { kind: 'remove'; pin: PortfolioPin }

export type PinFilter = 'all' | 'next_up'
type PinOperation = 'list' | 'focus' | 'check' | PinChange['kind']
type PinResult<T> = { ok: true; value: T } | { ok: false; status: number }
type ListRequest = { cursor: string | null; depth: number }
type PinList = {
  filter: PinFilter
  page: PortfolioPinPage | null
  depth: number
  requestedDepth: number
  failure?: ListRequest
}
type FocusedPin = { id: string } & (
  { phase: 'loading' | 'failed'; previous?: PortfolioPin } | { phase: 'missing' } | { phase: 'ready'; pin: PortfolioPin }
)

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

export function useProjectPins({ mode, projectId, readVersion, visible, onMarker, onResumeChanged, onPinObserved, onSaved, desk }: {
  desk?: { revision: number; desk_revision: number; policy: ReferenceLinkPolicy; reconcile: (value?: Desk) => void }
  mode: Portfolio['mode']
  projectId: string
  readVersion: string
  visible: boolean
  onMarker: (marker: PortfolioPinMarker, change: 'add' | 'remove') => void
  onResumeChanged: () => void
  onSaved?: (pin: PortfolioPin) => void
  onPinObserved: (pinId: string, pin: PortfolioPin | null, previous?: PortfolioPin) => void
}) {
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [undoFailed, setUndoFailed] = useState(false)
  useEffect(() => {
    if (!receipt) return
    const timer = window.setTimeout(() => setReceipt(null), Math.max(0, receipt.expires - Date.now()))
    return () => window.clearTimeout(timer)
  }, [receipt])
  const invalidate = useContext(ProjectModeConflict)
  const [list, setList] = useState<PinList>({ filter: 'all', page: null, depth: 0, requestedDepth: 1 })
  const [focused, setFocused] = useState<FocusedPin | null>(null)
  const [pending, setPending] = useState<PinOperation | null>(null)
  const [modeChanged, setModeChanged] = useState(false)
  const operation = useRef<{ kind: PinOperation; controller: AbortController } | null>(null)
  const observedVersion = useRef(readVersion)

  useLayoutEffect(() => () => operation.current?.controller.abort(), [])

  async function run<T>(kind: PinOperation, request: (signal: AbortSignal) => Promise<T>, replaceRead = false): Promise<PinResult<T> | null> {
    const active = operation.current
    if (active && !(replaceRead && (active.kind === 'list' || active.kind === 'focus'))) return null
    active?.controller.abort()
    const controller = new AbortController()
    operation.current = { kind, controller }
    const signal = requestSignal(controller.signal)
    setPending(kind)
    try {
      const value = await request(signal)
      signal.throwIfAborted()
      setModeChanged(false)
      return { ok: true, value }
    } catch (error) {
      if (controller.signal.aborted) return null
      const status = error instanceof PinRequestError ? error.status : 0
      if (status === 412) {
        invalidate?.()
        setModeChanged(true)
        onResumeChanged()
      }
      return { ok: false, status }
    } finally {
      if (operation.current?.controller === controller) {
        operation.current = null
        if (!controller.signal.aborted) setPending(null)
      }
    }
  }

  async function readPages(filter: PinFilter, cursor: string | null, depth: number, signal: AbortSignal) {
    const seen = new Set<string>()
    const pins = new Map<string, PortfolioPin>()
    let loaded = 0
    do {
      signal.throwIfAborted()
      if (cursor !== null) seen.add(cursor)
      const params = new URLSearchParams()
      if (filter === 'next_up') params.set('status', filter)
      if (cursor !== null) params.set('cursor', cursor)
      const url = projectPinsUrl(projectId) + (params.size ? `?${params}` : '')
      const response = await fetch(url, { headers: modeHeaders(mode), signal })
      if (!response.ok) throw new PinRequestError(response.status)
      const payload: unknown = await response.json()
      if (!isPinPage(payload, projectId) || (payload.next_cursor !== null && seen.has(payload.next_cursor)) ||
          (filter === 'next_up' && payload.pins.some((pin) => pin.status !== filter))) throw new Error('Invalid portfolio pin page')
      for (const pin of payload.pins) pins.set(pin.id, pin)
      cursor = payload.next_cursor
      loaded += 1
    } while (cursor !== null && loaded < depth)
    return { page: { pins: [...pins.values()], next_cursor: cursor }, depth: loaded }
  }

  async function load(filter: PinFilter, cursor: string | null = null, depth = 1) {
    const replaceRead = cursor === null
    const active = operation.current
    if (active && !(replaceRead && (active.kind === 'list' || active.kind === 'focus'))) return
    observedVersion.current = readVersion
    setFocused(null)
    setList((current) => current.filter === filter
      ? { ...current, requestedDepth: replaceRead ? depth : current.depth + depth, failure: undefined }
      : { filter, page: null, depth: 0, requestedDepth: depth })
    const result = await run('list', (signal) => readPages(filter, cursor, depth, signal), replaceRead)
    if (!result) return
    if (!result.ok) {
      setList((current) => ({ ...current, failure: { cursor, depth } }))
      return
    }
    setList((current) => {
      const read = result.value
      return replaceRead || !current.page ? { ...current, ...read } : {
        ...current, depth: current.depth + read.depth,
        page: { pins: mergePins(current.page.pins, read.page.pins), next_cursor: read.page.next_cursor },
      }
    })
  }

  async function readExact(pinId: string, signal: AbortSignal) {
    const response = await fetch(pinUrl(pinId), { headers: modeHeaders(mode), signal })
    if (response.status === 404) return null
    if (!response.ok) throw new PinRequestError(response.status)
    const pin: unknown = await response.json()
    if (!isPin(pin) || pin.id !== pinId || pin.project_id !== projectId) throw new Error('Invalid focused pin')
    return pin
  }

  async function focusPin(pinId: string, preview?: PortfolioPin) {
    if (operation.current && operation.current.kind !== 'list' && operation.current.kind !== 'focus') return
    const selection = focused?.id === pinId && focused.phase !== 'missing' ? focused : null
    const known = selection?.phase === 'ready' ? selection.pin : selection?.previous
    const previous = known && known.revision >= (preview?.revision ?? 0) ? known : preview
    observedVersion.current = readVersion
    setFocused(selection?.phase === 'ready' ? selection : { id: pinId, phase: 'loading', previous })
    const result = await run('focus', (signal) => readExact(pinId, signal), true)
    if (!result) return
    setFocused(result.ok
      ? result.value ? { id: pinId, phase: 'ready', pin: result.value } : { id: pinId, phase: 'missing' }
      : { id: pinId, phase: 'failed', previous })
    if (result.ok) onPinObserved(pinId, result.value, previous)
    return result
  }

  const refreshVisible = useEffectEvent(() => {
    if (!visible || modeChanged || observedVersion.current === readVersion) return
    if (pending && pending !== 'list' && pending !== 'focus') return
    if (focused) void focusPin(focused.id)
    else void load(list.filter, null, list.requestedDepth)
  })

  useEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) refreshVisible()
    })
    return () => { cancelled = true }
  }, [visible, readVersion, pending])

  function applySavedPin(pin: PortfolioPin, kind: PinChange['kind']) {
    setList((current) => {
      if (!current.page) return current
      const pins = kind === 'add' && current.filter === 'all' ? [pin, ...current.page.pins.filter((saved) => saved.id !== pin.id)]
        .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))
        : kind === 'remove' || (current.filter === 'next_up' && pin.status !== 'next_up')
          ? current.page.pins.filter((saved) => saved.id !== pin.id)
          : current.page.pins.map((saved) => saved.id === pin.id ? pin : saved)
      return { ...current, page: { ...current.page, pins } }
    })
    setFocused((current) => current?.id !== pin.id ? current : kind === 'remove'
      ? { id: pin.id, phase: 'missing' } : { id: pin.id, phase: 'ready', pin })
    if (kind !== 'edit') {
      const { id, item_id, created_at } = pin
      onMarker({ id, item_id, created_at }, kind)
    }
  }

  async function lifecycle(pin: PortfolioPin, undo?: Receipt) {
    if (modeChanged || operation.current || (undo && Date.now() >= undo.expires)) return null
    setReceipt(null)
    setUndoFailed(false)
    const result = await run('edit', async signal => {
      const headers = modeHeaders(mode)
      async function readDesk() {
        const response = await fetch(projectChoiceUrls(projectId).desk, { headers, signal })
        if (!response.ok) throw new PinRequestError(response.status)
        return parseDesk(await response.json(), projectId, mode)
      }
      const { revision, desk_revision } = undo ?? desk ?? await readDesk()
      signal.throwIfAborted()
      const response = await fetch(`${projectPinsUrl(projectId)}/${encodeURIComponent(pin.id)}/lifecycle`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ action: undo ? 'undo' : 'complete', expected_revision: pin.revision, revision, desk_revision }),
      })
      if (!response.ok) throw new PinRequestError(response.status)
      const value: unknown = await response.json()
      signal.throwIfAborted()
      if (!isRecord(value) || !isPin(value.pin) || value.pin.id !== pin.id || value.pin.project_id !== projectId ||
          value.pin.item_id !== pin.item_id || value.pin.revision !== pin.revision + 1 ||
          (value.pin.status === 'done') === !!undo) throw new Error('Invalid pin lifecycle response')
      return { pin: value.pin, desk: parseDesk(value.desk, projectId, mode, desk?.policy) }
    })
    if (!result || (!result.ok && result.status === 412)) return result
    if (result.ok) {
      const { pin: saved, desk: updated } = result.value
      applySavedPin(saved, 'edit')
      if (!undo) setReceipt({ pin: saved, revision: updated.revision, desk_revision: updated.desk_revision, expires: Date.now() + 5000 })
      desk?.reconcile(updated)
      if (!focused && list.filter === 'next_up') void load(list.filter, null, list.requestedDepth)
    } else {
      desk?.reconcile()
      if (undo) setUndoFailed(true)
      if (visible) {
        if (focused) void focusPin(focused.id)
        else void load(list.filter, null, list.requestedDepth)
      }
    }
    onResumeChanged()
    return result
  }

  async function save(change: PinChange) {
    if (change.kind === 'edit' && change.patch.status === 'done') return lifecycle(change.pin)
    if (modeChanged) return null
    const result = await run(change.kind, async (signal) => {
      const headers = modeHeaders(mode)
      const url = change.kind === 'add' ? projectPinsUrl(projectId) : pinUrl(change.pin.id)
      if (change.kind === 'remove') {
        const response = await fetch(`${url}?expected_revision=${change.pin.revision}`, { method: 'DELETE', headers, signal })
        if (response.status !== 204) throw new PinRequestError(response.status)
        return change.pin
      }
      const body = change.kind === 'add' ? {
        id: change.id, item_id: change.itemId, text: change.text, ...(change.status === 'note' ? {} : { status: change.status }),
      } : { ...change.patch, expected_revision: change.pin.revision }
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
    if (result?.ok) {
      if (receipt?.pin.id === result.value.id) setReceipt(null)
      applySavedPin(result.value, change.kind)
      onSaved?.(result.value)
      const wasNextUp = change.kind === 'add' ? change.status === 'next_up' : change.pin.status === 'next_up'
      if (wasNextUp || result.value.status === 'next_up') {
        onResumeChanged()
        if (!focused && list.filter === 'next_up') void load(list.filter, null, list.requestedDepth)
      }
    } else if (result && (result.status === 409 || result.status === 404)) {
      onResumeChanged()
    }
    return result
  }

  async function checkCurrent(pin: PortfolioPin) {
    if (modeChanged) return null
    const result = await run('check', (signal) => readExact(pin.id, signal))
    if (result?.ok) {
      if (result.value) applySavedPin(result.value, 'edit')
      else applySavedPin(pin, 'remove')
      onPinObserved(pin.id, result.value, pin)
    }
    return result
  }

  const undo = receipt && !modeChanged && (!desk || (receipt.revision === desk.revision && receipt.desk_revision === desk.desk_revision))
    ? () => lifecycle(receipt.pin, receipt) : null
  return { list, focused, pending, modeChanged, load, focusPin, save, checkCurrent, undo, undoFailed }
}
