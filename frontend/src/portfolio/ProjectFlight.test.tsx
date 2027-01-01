import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installDialogStub } from '../test/portfolioFixture'
import { ProjectFlight } from './ProjectFlight'
import { WorkspaceError } from './requests'
import type { SkyProject } from './sky'

beforeEach(() => {
  installDialogStub()
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function mount(focus: string[], deck: string[]) {
  const save = vi.fn().mockResolvedValue(8)
  const reload = vi.fn()
  const visit = vi.fn()
  const workspace = {
    create: () => null, composer: () => null, overview: () => null, library: () => null,
    leave: () => false, general: null, count: 0, browse: vi.fn(), visit,
  }
  function view(focused: string[], waiting: string[], revision: number) {
    const projects: SkyProject[] = [...focused, ...waiting].map(id => ({
      id, name: id, color: '#55aaff', placement: focused.includes(id) ? 'focus' : 'deck',
      activity: { active: 0, saved: 0, weeks: 0, daysSinceEdit: 0 },
    }))
    return <ProjectFlight projects={projects} workspace={{ ...workspace, arrangement: { revision, save, reload } }} />
  }
  const { rerender } = render(view(focus, deck, 7))
  return { save, reload, visit, update: (focus: string[], deck: string[]) => rerender(view(focus, deck, 8)) }
}

const star = (id: string) => screen.getByTitle(id)
const point = (x: number, y: number) => ({
  pointerId: 1, isPrimary: true, button: 0, clientX: Math.round(x * innerWidth), clientY: Math.round(y * innerHeight),
})
function center(id: string) {
  const { left, top } = star(id).style
  return point(parseFloat(left) / innerWidth, parseFloat(top) / innerHeight)
}

it('previews a direct swap, suppresses the pointer click and reloads on a competing Undo', async () => {
  const { save, reload, visit, update } = mount(['North'], ['East'])
  const source = star('North')
  fireEvent.click(source, { shiftKey: true })
  fireEvent.pointerDown(source, center('North'))
  fireEvent.pointerMove(source, center('East'))
  expect(screen.getByText(/North.*East/)).toHaveAttribute('role', 'status')
  expect(save).not.toHaveBeenCalled()
  await act(async () => fireEvent.pointerUp(source, center('East')))
  fireEvent.click(source, { detail: 1 })
  expect(visit).not.toHaveBeenCalled()
  expect(save).toHaveBeenCalledWith(7, { focus: ['East'], deck: ['North'], spotlight: undefined })
  update(['East'], ['North'])
  save.mockRejectedValueOnce(new WorkspaceError(409))
  const undo = screen.getByRole('button', { name: /Undo/ })
  undo.focus()
  await act(async () => fireEvent.click(undo))
  expect(screen.getByRole('button', { name: 'Arrange' })).toHaveFocus()
  expect(save).toHaveBeenLastCalledWith(8, { focus: ['North'], deck: ['East'], spotlight: 'North' })
  expect(reload).toHaveBeenCalledOnce()
  expect(screen.getByRole('alert')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull()
})

it('keeps the last focus star, cancels on Escape, and still opens on a short click', () => {
  const { save, visit } = mount(['North'], ['East'])
  const source = star('North')
  fireEvent.pointerDown(source, center('North'))
  fireEvent.pointerMove(source, point(.25, .7))
  expect(screen.getByText(/swap/i)).toHaveAttribute('role', 'status')
  fireEvent.pointerUp(source, point(.25, .7))
  fireEvent.pointerDown(source, center('North'))
  fireEvent.pointerMove(source, center('East'))
  fireEvent.keyDown(source, { key: 'Escape' })
  fireEvent.pointerUp(source, center('East'))
  fireEvent.click(source, { detail: 1 })
  expect(save).not.toHaveBeenCalled()
  expect(visit).not.toHaveBeenCalled()
  fireEvent.pointerDown(source, center('North'))
  fireEvent.pointerMove(source, { ...center('North'), clientX: center('North').clientX + 3 })
  fireEvent.pointerUp(source, center('North'))
  fireEvent.click(source, { detail: 1 })
  expect(visit).toHaveBeenCalledWith('North')
})

it('stages open-space drops in Arrange and retains keyboard selection and focus', async () => {
  const { save } = mount(['A', 'B', 'C', 'D'], ['E'])
  fireEvent.click(screen.getByRole('button', { name: 'Arrange' }))
  fireEvent.pointerDown(star('E'), center('E'))
  fireEvent.pointerMove(star('E'), point(.5, .28))
  expect(screen.getByText(/replace/i)).toBeInTheDocument()
  fireEvent.pointerUp(star('E'), point(.5, .28))
  fireEvent.pointerDown(star('A'), center('A'))
  fireEvent.pointerMove(star('A'), point(.25, .7))
  fireEvent.pointerUp(star('A'), point(.25, .7))
  expect(star('A')).toHaveFocus()
  fireEvent.click(star('E'))
  fireEvent.click(screen.getByRole('button', { name: 'Bring into focus' }))
  expect(save).not.toHaveBeenCalled()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Done' })))
  expect(save).toHaveBeenCalledWith(7, { focus: ['B', 'C', 'D', 'E'], deck: ['A'] })
})

it('keeps dragging across pages and swaps deck stars even after the source unmounts', async () => {
  vi.useFakeTimers()
  const { save } = mount(['A'], ['B', 'C', 'D', 'E', 'F', 'G'])
  fireEvent.pointerDown(star('B'), center('B'))
  fireEvent.pointerMove(star('B'), point(.95, .69))
  act(() => vi.advanceTimersByTime(700))
  expect(screen.queryByTitle('B')).toBeNull()
  fireEvent.pointerMove(star('G'), center('G'))
  await act(async () => fireEvent.pointerUp(star('G'), center('G')))
  expect(save).toHaveBeenCalledWith(7, { focus: ['A'], deck: ['G', 'C', 'D', 'E', 'F', 'B'] })
})

it('restores the original page on cancellation and discards a drag across a revision change', () => {
  vi.useFakeTimers()
  const deck = ['B', 'C', 'D', 'E', 'F', 'G']
  const { save, update } = mount(['A'], deck)
  fireEvent.pointerDown(star('B'), center('B'))
  fireEvent.pointerMove(star('B'), point(.95, .69))
  act(() => vi.advanceTimersByTime(700))
  fireEvent.pointerCancel(star('G'), point(.95, .69))
  expect(star('B')).toHaveFocus()
  fireEvent.pointerDown(star('B'), center('B'))
  fireEvent.pointerMove(star('B'), point(.25, .28))
  expect(screen.getByText(/Add B/)).toBeInTheDocument()
  update(['A'], deck)
  fireEvent.pointerUp(star('B'), point(.25, .28))
  expect(save).not.toHaveBeenCalled()
  expect(screen.queryByText(/Add B/)).toBeNull()
})
