import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildHistorySeries, formatTimestamp } from '@/studio/panel-renderer/registry/contracts'
import {
  finiteNumber,
  finiteNumberOrNull,
  isFiniteNumber,
} from '@/studio/shared/util/number'

describe('studio shared numeric helpers', () => {
  it('distinguishes strict finite numbers from coercible input', () => {
    expect(isFiniteNumber(1)).toBe(true)
    expect(isFiniteNumber(Number.NaN)).toBe(false)
    expect(isFiniteNumber('1')).toBe(false)

    expect(finiteNumber('0.5', 9)).toBe(0.5)
    expect(finiteNumber('bad', 9)).toBe(9)
    expect(finiteNumberOrNull('2')).toBe(2)
    expect(finiteNumberOrNull(undefined)).toBeNull()
  })
})

describe('buildHistorySeries', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('terminates on points before the sample window and emits one sample per hour', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'))
    const now = Date.now()
    const history = new Map([
      [
        'sensor.temp',
        {
          points: [
            { timestamp: new Date(now - 3 * 3600_000).toISOString(), value: 20 },
            { timestamp: new Date(now - 3600_000).toISOString(), value: 22 },
          ],
        },
      ],
    ])
    const series = buildHistorySeries({ history }, 'sensor.temp', 23, 2)
    expect(series).toHaveLength(3)
    expect(series.at(-1)).toEqual({ timestamp: now, value: 23 })
    expect(series.every((point) => Number.isFinite(point.timestamp) && Number.isFinite(point.value))).toBe(true)
  })

  it('formats timestamps with and without a date component', () => {
    const timestamp = new Date('2026-12-20T08:05:00Z').getTime()
    expect(formatTimestamp(timestamp, false)).toMatch(/^\d{2}:\d{2}$/)
    expect(formatTimestamp(timestamp, true)).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/)
  })
})
