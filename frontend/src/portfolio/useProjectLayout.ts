import { useCallback, useEffect, useReducer } from 'react'

import { API_ENDPOINTS } from '../lib/api'
import { isPanelWidth, parseProjectLayout } from '../lib/settings'
import type { ProjectLayout, SettingsPatch } from '../types/settings'

export const deskBrowseWidth = 35

export type ProjectLayoutSession = { width?: number, collapsed?: boolean, libraryWidth?: number, activityWidth?: number, presentation?: ProjectLayout['library_view'] }

// A new project should read the defaults after earlier desktop gestures commit.
let pending = Promise.resolve()

function persist(layout: Partial<ProjectLayout>) {
  const patch: SettingsPatch = { ui: { project_layout: layout } }
  pending = pending.then(async () => {
    await fetch(API_ENDPOINTS.settings, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
      signal: AbortSignal.timeout(5000),
    })
  }).catch(() => {
    // Preferences are best effort. Keep the session choice and allow later saves.
  })
}

export function useProjectLayout(session: ProjectLayoutSession) {
  const [, refresh] = useReducer(n => n + 1, 0)

  useEffect(() => {
    if (session.width !== undefined && session.collapsed !== undefined &&
        session.libraryWidth !== undefined && session.activityWidth !== undefined && session.presentation !== undefined) return
    const controller = new AbortController()
    const { signal } = controller
    void pending.then(async () => {
      if (signal.aborted) return
      const response = await fetch(API_ENDPOINTS.settings, { signal })
      if (!response.ok) return
      const layout = parseProjectLayout((await response.json())?.settings?.ui?.project_layout)
      if (signal.aborted || !layout) return
      // A gesture during the read wins independently for each field.
      Object.assign(session, {
        width: session.width ?? layout.desk_width,
        collapsed: session.collapsed ?? layout.desk_collapsed,
        libraryWidth: session.libraryWidth ?? layout.library_width,
        activityWidth: session.activityWidth ?? layout.activity_width,
        presentation: session.presentation ?? layout.library_view,
      })
      refresh()
    }).catch(() => {
      // Older or unavailable settings leave the built-in defaults usable.
    })
    return () => controller.abort()
  }, [session])

  const save = useCallback(({ width, collapsed, libraryWidth, activityWidth, presentation }: ProjectLayoutSession) => {
    const layout: Partial<ProjectLayout> = {}
    if (isPanelWidth(width)) layout.desk_width = width
    if (typeof collapsed === 'boolean') layout.desk_collapsed = collapsed
    if (isPanelWidth(libraryWidth)) layout.library_width = libraryWidth
    if (isPanelWidth(activityWidth)) layout.activity_width = activityWidth
    if (presentation) layout.library_view = presentation
    if (!Object.keys(layout).length) return
    Object.assign(session, {
      width: layout.desk_width ?? session.width,
      collapsed: layout.desk_collapsed ?? session.collapsed,
      libraryWidth: layout.library_width ?? session.libraryWidth,
      activityWidth: layout.activity_width ?? session.activityWidth,
      presentation: layout.library_view ?? session.presentation,
    })
    refresh()
    persist(layout)
  }, [session])

  return { width: session.width ?? deskBrowseWidth, collapsed: session.collapsed ?? true,
    activityWidth: session.activityWidth ?? 38, libraryWidth: session.libraryWidth ?? 37, presentation: session.presentation ?? 'list', save }
}
