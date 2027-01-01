import { useEffect, useMemo, useState } from 'react'
import type { SkyProject } from './sky'
import { orderOf, place, samePlacement, toggleSpotlight, type Order } from './arrangement'
import { WorkspaceError } from './requests'

export type ArrangementAccess = {
  revision: number
  save: (revision: number, order: Order) => Promise<number>
  reload: () => Promise<void>
}
type Snapshot = { order: Order; revision: number }
export function useArrangement(
  projects: readonly SkyProject[],
  access?: ArrangementAccess,
  mode?: string,
  remember?: boolean,
) {
  const [draft, setDraft] = useState<Snapshot>()
  const [undo, setUndo] = useState<Snapshot>()
  const [spot, setSpot] = useState<string | null>()
  const key = 'apex.spotlight.' + mode
  // Resolve the startup preference once. Disabling persistence keeps this visit's selection.
  if (spot === undefined && remember !== undefined) {
    let initial: string | null = null
    try {
      if (remember && mode && mode !== 'demo') initial = localStorage.getItem(key)
    } catch {
      /* Storage is optional. */
    }
    setSpot(initial)
  }
  const highlight = spot && projects.some((p) => p.id === spot && p.placement === 'focus') ? spot : null
  useEffect(() => {
    if (!mode || mode === 'demo' || remember === undefined || spot === undefined) return
    try {
      if (remember && highlight) localStorage.setItem(key, highlight)
      else localStorage.removeItem(key)
    } catch {
      /* Browser storage can be disabled. Keep the session selection. */
    }
  }, [key, highlight, remember, mode, spot])
  const [picked, pick] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const revision = access?.revision ?? 0
  const saved = useMemo(() => orderOf(projects, highlight ?? undefined), [projects, highlight])
  const editing = !!draft
  const order = draft?.revision === revision ? draft.order : saved
  const sky = useMemo(() => {
    if (!access) return projects
    const byId = new Map(projects.map((p) => [p.id, p]))
    return [...order.focus, ...order.deck].map((id, i) => ({
      ...byId.get(id)!,
      placement: i < order.focus.length ? ('focus' as const) : ('deck' as const),
      spotlight: order.spotlight === id,
    }))
  }, [projects, order, access])
  const selected = sky.find((p) => p.id === picked)
  function cancel() {
    if (busy) return
    setDraft(undefined)
    pick(undefined)
    setError('')
  }
  async function apply(next: Snapshot, reversing = false) {
    if (!access || busy) return
    setBusy(true)
    setError('')
    try {
      if (next.revision !== revision) throw new WorkspaceError(409)
      const moved = !samePlacement(saved, next.order)
      const version = moved ? await access.save(revision, next.order) : revision
      if (moved || saved.spotlight !== next.order.spotlight) {
        setUndo(reversing ? undefined : { order: saved, revision: version })
        setSpot(next.order.spotlight ?? null)
      }
      setDraft(undefined)
      pick(undefined)
    } catch (e) {
      if (e instanceof WorkspaceError && e.status === 409) {
        setUndo(undefined)
        setDraft(undefined)
        pick(undefined)
        try {
          await access.reload()
          setError('Projects changed. Showing the latest arrangement.')
        } catch {
          setError('Projects changed. Reload to see the latest arrangement.')
        }
      } else setError('Couldn’t confirm the arrangement. Reload to check.')
    } finally {
      setBusy(false)
    }
  }
  function stage(next: Order) {
    if (!draft || busy) return
    setDraft({ ...draft, order: next })
    pick(undefined)
  }
  function swap(source: string, target: string) {
    if (!busy && draft) stage(place(order, source, target))
  }
  function spotlight(id: string) {
    const next = toggleSpotlight(order, id)
    if (editing) stage(next)
    else void apply({ revision, order: next })
  }
  function choose(p: SkyProject) {
    if (!busy && draft) {
      if (picked && picked !== p.id) swap(picked, p.id)
      else pick(picked === p.id ? undefined : p.id)
    }
  }
  return {
    editing,
    busy,
    selected,
    sky,
    order,
    error,
    choose,
    cancel,
    drop(next: Order) {
      if (editing) stage(next)
      else void apply({ revision, order: next })
    },
    spotlight,
    begin() {
      setError('')
      setDraft({ revision, order: saved })
    },
    move() {
      if (picked) stage(place(order, picked))
    },
    finish() {
      if (draft) void apply(draft)
    },
    undo: undo && undo.revision === revision ? () => void apply(undo, true) : undefined,
  }
}
