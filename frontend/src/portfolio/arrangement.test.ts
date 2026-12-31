import { it, expect } from 'vitest'
import { place, toggleSpotlight } from './arrangement'
import { layoutSky, type SkyProject } from './sky'
const single = { focus: ['first'], deck: ['second', 'third', 'fourth', 'last'] }
it('requires a swap at the focus limits, preserving deck positions', () => {
  expect(place(single, 'first')).toBe(single)
  const full = place(place(place(single, 'second'), 'third'), 'fourth')
  expect(place(full, 'last')).toBe(full)
  expect(place(full, 'last', 'third')).toMatchObject({
    focus: ['first', 'second', 'last', 'fourth'],
    deck: ['third'],
  })
  expect(place(single, 'first', 'last')).toMatchObject({
    focus: ['last'],
    deck: ['second', 'third', 'fourth', 'first'],
  })
})
it('ties Spotlight to its project and clears it only on departure', () => {
  const two = place(single, 'second')
  const lit = toggleSpotlight(two, 'second')
  expect(lit.focus).toEqual(two.focus)
  expect(place(lit, 'second', 'first').spotlight).toBe('second')
  expect(place(lit, 'second', 'third').spotlight).toBeUndefined()
  expect(toggleSpotlight(lit, 'second').spotlight).toBeUndefined()
})
it('keeps a project’s phase and orbit across position, color and name changes', () => {
  const p: SkyProject = {
    id: 'fixed',
    name: 'Earlier',
    placement: 'focus',
    color: '#fffaaa',
    activity: { saved: 4, active: 2, weeks: 2, daysSinceEdit: 1 },
  }
  const before = layoutSky([p], 1200, 720).stars[0]
  const after = layoutSky(
    [
      { ...p, id: 'other' },
      { ...p, name: 'Later', color: '#aaffcc', placement: 'deck' },
    ],
    1200,
    720,
  ).stars[1]
  expect(after.orbit).toEqual(before.orbit)
  expect(after.index).toEqual(before.index)
})
