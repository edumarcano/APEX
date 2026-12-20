// Older backends can return an experience preference. It never selects a workspace.
export function isBootConfig(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const body = value as Record<string, unknown>
  if (body.ui_experience !== undefined) {
    return body.ui_experience === 'classic' || body.ui_experience === 'portfolio'
  }
  return ['demo_mode_active', 'dev_mode_active', 'ask_apex_enabled', 'market_enabled', 'reduced_motion', 'show_backdrop']
    .some(key => typeof body[key] === 'boolean')
}
