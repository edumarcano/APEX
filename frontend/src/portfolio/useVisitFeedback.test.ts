import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useVisitFeedback } from './useVisitFeedback'

it('coalesces several successful changes into one echo on the direct return', () => {
  const { result } = renderHook(useVisitFeedback)
  act(() => {
    const token = result.current.enter('a')
    result.current.startCommit().saved('a', token)
    result.current.startCommit().saved('a', token)
    expect(result.current.leave()).toBe(true)
    expect(result.current.leave()).toBe(false)
  })
})

it('does not carry a change across a switch or a late acknowledgement into another visit', () => {
  const { result } = renderHook(useVisitFeedback)
  act(() => {
    const token = result.current.enter('a')
    const pending = result.current.startCommit()
    result.current.startCommit().saved('a', token)
    result.current.enter('b')
    expect(result.current.leave()).toBe(false)
    result.current.enter('a')
    pending.saved('a', token)
    result.current.startCommit().saved('a', token)
    result.current.startCommit().failed()
    expect(result.current.leave()).toBe(false)
  })
})
it('acknowledges a Home save without queuing an echo for the project', () => {
  const { result } = renderHook(useVisitFeedback)
  act(() => result.current.startCommit().saved('a'))
  expect(result.current.feedback).toEqual({ id: 'a', kind: 'saved' })
  act(() => {
    result.current.enter('a')
    expect(result.current.leave()).toBe(false)
  })
})
