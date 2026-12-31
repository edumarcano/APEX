import type { SkyProject } from './sky'

export type Order = { focus: string[]; deck: string[]; spotlight?: string }
export function orderOf(projects: readonly SkyProject[], spotlight?: string): Order {
  const focus = projects.filter((p) => p.placement === 'focus').map((p) => p.id)
  return {
    focus,
    deck: projects.filter((p) => p.placement === 'deck').map((p) => p.id),
    spotlight: spotlight && focus.includes(spotlight) ? spotlight : undefined,
  }
}
export function place(order: Order, source: string, target?: string): Order {
  const { focus, deck, spotlight } = order
  const live = [...focus, ...deck]
  if (!live.includes(source) || source === target) return order
  if (target) {
    if (!live.includes(target)) return order
    const swap = (id: string) => (id === source ? target : id === target ? source : id)
    const next = focus.map(swap)
    return {
      focus: next,
      deck: deck.map(swap),
      spotlight: spotlight && next.includes(spotlight) ? spotlight : undefined,
    }
  }
  if (focus.includes(source)) {
    if (focus.length === 1) return order
    return {
      focus: focus.filter((id) => id !== source),
      deck: [source, ...deck],
      spotlight: spotlight === source ? undefined : spotlight,
    }
  }
  if (focus.length === 4) return order
  return { focus: [...focus, source], deck: deck.filter((id) => id !== source), spotlight }
}
export function toggleSpotlight(order: Order, id: string): Order {
  return order.focus.includes(id) ? { ...order, spotlight: order.spotlight === id ? undefined : id } : order
}
export function samePlacement(a: Order, b: Order) {
  return (['focus', 'deck'] as const).every(
    (key) => a[key].length === b[key].length && a[key].every((id, i) => b[key][i] === id),
  )
}
