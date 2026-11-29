/**
 * 前端纯逻辑回归测试（`bun test`）。
 *
 * 这一层刻意只测**不依赖 DOM / 网络 / Pinia 实例**的纯函数：它们承载着最容易静默出错的
 * 规则（陈旧帧判定、跨时区日历差、乐观态期望比对）。组件级交互仍靠浏览器冒烟与人工验收。
 */
import { describe, expect, test } from 'bun:test'
import { isStaleState } from '@/domain/entity/entity-state'
import { optimisticExpectationSatisfied } from '@/domain/entity/store/optimistic-expectation'

function entity(state: string, stamp: string) {
  return { entity_id: 'light.a', state, attributes: {}, last_updated: stamp, last_changed: stamp } as never
}

describe('isStaleState', () => {
  test('更旧的帧被判为陈旧', () => {
    expect(isStaleState('2026-01-01T10:00:00Z', entity('on', '2026-01-01T10:00:05Z'))).toBe(true)
  })

  test('更新的帧不算陈旧', () => {
    expect(isStaleState('2026-01-01T10:00:09Z', entity('on', '2026-01-01T10:00:05Z'))).toBe(false)
  })

  test('没有既有实体时一律不算陈旧（首次写入）', () => {
    expect(isStaleState('2000-01-01T00:00:00Z', null)).toBe(false)
    expect(isStaleState(undefined, entity('on', '2026-01-01T10:00:05Z'))).toBe(false)
  })
})

describe('optimisticExpectationSatisfied', () => {
  test('state 与属性都命中才算达成', () => {
    const expected = { state: 'on', attributes: { brightness: 128 } }
    expect(optimisticExpectationSatisfied(expected, entity('on', '2026-01-01T10:00:00Z'))).toBe(false)
    const matched = {
      entity_id: 'light.a',
      state: 'on',
      attributes: { brightness: 128 },
      last_updated: '2026-01-01T10:00:00Z',
    } as never
    expect(optimisticExpectationSatisfied(expected, matched)).toBe(true)
  })

  test('state 不命中即失败（即使属性命中）', () => {
    const expected = { state: 'on', attributes: { brightness: 128 } }
    const wrongState = {
      entity_id: 'light.a',
      state: 'off',
      attributes: { brightness: 128 },
      last_updated: '2026-01-01T10:00:00Z',
    } as never
    expect(optimisticExpectationSatisfied(expected, wrongState)).toBe(false)
  })

  test('没有期望时视为达成', () => {
    expect(optimisticExpectationSatisfied(undefined, entity('on', '2026-01-01T10:00:00Z'))).toBe(true)
  })
})
