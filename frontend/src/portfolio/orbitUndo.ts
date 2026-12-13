import type { ProjectChoice, ProjectsHome } from './projectChoices'

export type OrbitUndo = {
  mode: ProjectsHome['mode']
  revision: number
  id: string
  choice: ProjectChoice
  name: string
}

export function inverseMove(home: ProjectsHome, id: string, change: ProjectChoice): OrbitUndo | null {
  const project = home.projects.find(entry => entry.id === id)
  if (!project || project.focus !== 'active') return null
  // A later read can include another client's write. Only our own successor revision is undoable.
  const inverse = (choice: ProjectChoice, source = id): OrbitUndo => ({
    mode: home.mode, revision: home.revision + 1, id: source, choice, name: project.name,
  })
  switch (change.action) {
    case 'exchange':
      return project.shortlist_position === null
        ? inverse({ action: 'exchange', target_id: id }, change.target_id)
        : inverse(change)
    case 'move_up': return inverse({ action: 'move_down' })
    case 'move_down': return inverse({ action: 'move_up' })
    case 'enter': return inverse({ action: 'leave' })
    case 'insert': return inverse({ action: 'undo_insert', target_id: change.target_id })
    case 'leave': return project.shortlist_position === null
      ? null : inverse({ action: 'restore', position: project.shortlist_position })
    default: return null
  }
}
