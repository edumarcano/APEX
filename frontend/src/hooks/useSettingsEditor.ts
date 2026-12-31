import { useCallback, useEffect, useMemo, useState, useRef } from 'react'

import { API_ENDPOINTS } from '../lib/api'
import {
  cloneRuntimeSettings,
  diffSettingsPatch,
  extractSettingsErrorDetail,
  isSettingsPatchEmpty,
  parseSettingsResponse,
  settingsAreEqual,
} from '../lib/settings'
import type { RuntimeSettings, SettingsResponse, SettingsPatch } from '../types/settings'

const SETTINGS_ENDPOINT = API_ENDPOINTS.settings

export type SettingsLoadStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface UseSettingsEditorOptions {
  open: boolean
  onApplied?: (response: SettingsResponse, previousSettings: RuntimeSettings) => void
}

export interface UseSettingsEditorResult {
  loadStatus: SettingsLoadStatus
  loadError: string | null
  envelope: SettingsResponse | null
  baseline: RuntimeSettings | null
  draft: RuntimeSettings | null
  isDirty: boolean
  saving: boolean
  saveError: string | null
  setDraft: (updater: (prev: RuntimeSettings) => RuntimeSettings) => void
  save: () => Promise<boolean>
  resetDraft: () => void
}

export function useSettingsEditor({ open, onApplied }: UseSettingsEditorOptions): UseSettingsEditorResult {
  const [loadStatus, setLoadStatus] = useState<SettingsLoadStatus>('idle')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [envelope, setEnvelope] = useState<SettingsResponse | null>(null)
  const [baseline, setBaseline] = useState<RuntimeSettings | null>(null)
  const [draft, setDraftState] = useState<RuntimeSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      return undefined
    }

    const controller = new AbortController()

    const load = async () => {
      setLoadStatus('loading')
      setLoadError(null)
      setSaveError(null)
      setEnvelope(null)
      setBaseline(null)
      setDraftState(null)

      try {
        const response = await fetch(SETTINGS_ENDPOINT, { signal: controller.signal })
        if (!response.ok) {
          throw new Error(await extractSettingsErrorDetail(response))
        }

        const body: unknown = await response.json()
        const parsed = parseSettingsResponse(body)
        if (!parsed) {
          throw new Error('Settings response was malformed.')
        }

        if (controller.signal.aborted) {
          return
        }

        setEnvelope(parsed)
        setBaseline(cloneRuntimeSettings(parsed.settings))
        setDraftState(cloneRuntimeSettings(parsed.settings))
        setLoadStatus('ready')
      } catch (error) {
        if (controller.signal.aborted) {
          return
        }
        const message = error instanceof Error ? error.message : 'Failed to load settings.'
        setLoadError(message)
        setLoadStatus('error')
        setEnvelope(null)
        setBaseline(null)
        setDraftState(null)
      }
    }

    void load()

    return () => {
      controller.abort()
    }
  }, [open])

  const isDirty = useMemo(() => {
    if (!baseline || !draft) {
      return false
    }
    return !settingsAreEqual(baseline, draft)
  }, [baseline, draft])

  const setDraft = useCallback((updater: (prev: RuntimeSettings) => RuntimeSettings) => {
    setDraftState((prev) => {
      if (!prev) {
        return prev
      }
      return updater(prev)
    })
    setSaveError(null)
  }, [])

  const resetDraft = useCallback(() => {
    if (!baseline) {
      return
    }
    setDraftState(cloneRuntimeSettings(baseline))
    setSaveError(null)
  }, [baseline])

  const save = useCallback(async (): Promise<boolean> => {
    if (!baseline || !draft || saving) {
      return false
    }

    const patch = diffSettingsPatch(baseline, draft)
    if (isSettingsPatchEmpty(patch)) {
      return true
    }

    setSaving(true)
    setSaveError(null)

    try {
      const response = await fetch(SETTINGS_ENDPOINT, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })

      if (!response.ok) {
        throw new Error(await extractSettingsErrorDetail(response))
      }

      const body: unknown = await response.json()
      const parsed = parseSettingsResponse(body)
      if (!parsed) {
        throw new Error('Settings save response was malformed.')
      }

      setEnvelope(parsed)
      setBaseline(cloneRuntimeSettings(parsed.settings))
      setDraftState(cloneRuntimeSettings(parsed.settings))
      onApplied?.(parsed, baseline)
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to save settings.'
      setSaveError(message)
      return false
    } finally {
      setSaving(false)
    }
  }, [baseline, draft, saving, onApplied])

  return {
    loadStatus,
    loadError,
    envelope,
    baseline,
    draft,
    isDirty,
    saving,
    saveError,
    setDraft,
    save,
    resetDraft,
  }
}

// The review workspace commits only the field being edited. Keep the editor
// mounted with the visit so closing a dialog cannot discard a pending save.
export function useWorkspacePreferences(mode?: string, onConflict?: () => void) {
  const [rejected, setRejected] = useState(false)
  const [data, setData] = useState<SettingsResponse>()
  const [status, setStatus] = useState<'loading' | 'saving' | 'saved' | 'ready' | 'error'>('loading')
  const owner = useRef<AbortController | null>(null)
  const pending = useRef<SettingsPatch[]>([])
  const busy = useRef(false)
  const drain = useCallback(async () => {
    const signal = owner.current?.signal
    if (!signal || signal.aborted || busy.current) return
    busy.current = true
    try {
      do {
        const patch = pending.current[0]
        setStatus(patch ? 'saving' : 'loading')
        const response = await fetch(SETTINGS_ENDPOINT, {
          signal,
          cache: 'no-store',
          ...(patch
            ? {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'X-APEX-Portfolio-Mode':mode! },
                body: JSON.stringify(patch),
              }
            : {}),
        })
        if (signal.aborted) return
        if (response.status === 412) {
          pending.current = []
          onConflict?.()
          setStatus('error')
          return
        }
        if (!response.ok) {
          if (patch && response.status < 500 && ![408, 429].includes(response.status)) {
            pending.current = []
            setRejected(true)
          }
          throw Error()
        }
        setRejected(false)
        const parsed = parseSettingsResponse(await response.json())
        if (!parsed) throw Error()
        if (signal.aborted) return
        setData(parsed)
        if (patch?.desktop) window.dispatchEvent(new Event('desktop-preferences-saved'))
        if (patch) pending.current.shift()
        setStatus(patch ? 'saved' : 'ready')
      } while (pending.current.length)
    } catch {
      if (!signal.aborted) setStatus('error')
    } finally {
      if (!signal.aborted) busy.current = false
    }
  }, [mode, onConflict])
  useEffect(() => {
    if (!mode) return
    const controller = new AbortController()
    owner.current = controller
    queueMicrotask(() => {
      if (!controller.signal.aborted) void drain()
    })
    return () => {
      controller.abort()
      pending.current = []
      busy.current = false
    }
  }, [mode, drain])
  useEffect(() => {
    if (status !== 'saved') return
    const timer = setTimeout(() => setStatus('ready'), 1800)
    return () => clearTimeout(timer)
  }, [status])
  function save(patch: SettingsPatch) {
    if (!data || mode === 'demo' || data.demo_mode_active || status === 'error') return
    pending.current.push(patch)
    void drain()
  }
  return { mode, data, status, rejected, save, retry: drain, readOnly: mode === 'demo' || data?.demo_mode_active === true }
}
