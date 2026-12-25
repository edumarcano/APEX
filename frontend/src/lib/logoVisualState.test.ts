import { describe, expect, it } from 'vitest'

import {
  resolveLogoVisualColors,
  resolveOuterShellActivity,
  type LogoVisualStateInput,
} from './logoVisualState'

const BASE: LogoVisualStateInput = {
  activity: null,
  status: 'idle',
  isCortexQuerying: false,
  isLocalModelLoading: false,
  isLocalModelLoaded: false,
  isSpeaking: false,
  isTelemetryCollecting: false,
}

describe('resolveOuterShellActivity', () => {
  it.each([
    ['speech_preparing', 'wave'],
    ['speech_playing', 'normal'],
  ] as const)('maps %s to %s shell', (activity, expected) => {
    expect(resolveOuterShellActivity({ ...BASE, activity })).toBe(expected)
  })

  it('keeps the orange local loading wave above every stage and telemetry collection', () => {
    expect(resolveOuterShellActivity({ ...BASE, activity: 'speech_preparing', isLocalModelLoading: true, isTelemetryCollecting: true })).toBe('local_loading')
    expect(resolveOuterShellActivity({ ...BASE, isTelemetryCollecting: true })).toBe('wave')
    expect(resolveOuterShellActivity({ ...BASE, activity: 'speech_playing', isTelemetryCollecting: true })).toBe('normal')
  })
})

describe('resolveLogoVisualColors', () => {
  it.each([
    ['speech_preparing', '168, 85, 247'],
    ['speech_playing', '34, 211, 238'],
  ] as const)('uses %s color for the nebula and logo', (activity, expected) => {
    expect(resolveLogoVisualColors({ ...BASE, activity })).toEqual({ atmosphere: expected, logo: expected })
  })

  it('keeps logo and nebula orange for a resident local model during speech and idle activity', () => {
    expect(resolveLogoVisualColors({ ...BASE, isLocalModelLoaded: true })).toEqual({
      atmosphere: '249, 115, 22', logo: '249, 115, 22',
    })
    expect(resolveLogoVisualColors({ ...BASE, activity: 'speech_playing', isLocalModelLoaded: true })).toEqual({
      atmosphere: '249, 115, 22', logo: '249, 115, 22',
    })
  })

  it('keeps orange glows while a resident local model is active during a Cortex query', () => {
    expect(resolveLogoVisualColors({ ...BASE, isLocalModelLoaded: true, isCortexQuerying: true })).toEqual({
      atmosphere: '249, 115, 22', logo: '249, 115, 22',
    })
  })

  it('uses orange for both glows during actual local model loading without changing the stage color', () => {
    expect(resolveLogoVisualColors({ ...BASE, activity: 'speech_preparing', isLocalModelLoading: true })).toEqual({
      atmosphere: '249, 115, 22', logo: '249, 115, 22',
    })
  })

  it('preserves the error, Cortex, telemetry, and standby colors outside semantic activities', () => {
    expect(resolveLogoVisualColors({ ...BASE, status: 'error' }).atmosphere).toBe('220, 38, 38')
    expect(resolveLogoVisualColors({ ...BASE, isCortexQuerying: true }).atmosphere).toBe('168, 85, 247')
    expect(resolveLogoVisualColors({ ...BASE, isTelemetryCollecting: true }).atmosphere).toBe('57, 255, 136')
    expect(resolveLogoVisualColors(BASE).atmosphere).toBe('15, 77, 184')
  })

  it('lets active Cortex and telemetry operations take priority over an error', () => {
    expect(resolveLogoVisualColors({ ...BASE, status: 'error', isCortexQuerying: true }).atmosphere).toBe('168, 85, 247')
    expect(resolveLogoVisualColors({ ...BASE, status: 'error', isTelemetryCollecting: true }).atmosphere).toBe('57, 255, 136')
    expect(resolveLogoVisualColors({ ...BASE, status: 'error' }).atmosphere).toBe('220, 38, 38')
  })
})
