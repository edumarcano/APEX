export function applyDisplayPreferences(preferences: { reduced_motion?: boolean; show_backdrop?: boolean }) {
  document.documentElement.toggleAttribute('data-reduce-motion', preferences.reduced_motion === true)
  document.documentElement.toggleAttribute('data-hide-backdrop', preferences.show_backdrop === false)
  window.dispatchEvent(new Event('apex-display-changed'))
}
