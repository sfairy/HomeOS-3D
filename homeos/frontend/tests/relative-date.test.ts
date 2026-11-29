/**
 * 抄表日期「几天前」的日历差回归。
 *
 * 旧实现用「两个本地午夜相差多少毫秒 ÷ 86400000」：夏令时切换那天只有 23 / 25 小时，
 * 于是「昨天」会被标成「今天」。这里直接断言**日历差**，与运行机器的时区无关。
 */
import { describe, expect, test } from 'bun:test'
import { computed } from 'vue'
import { calendarDaysAgo, useRelativeDateLabel } from '@/domain/energy/composables'

describe('calendarDaysAgo', () => {
  test('同一天为 0，昨天为 1，前天为 2', () => {
    const today = new Date(2026, 10, 29) // 2026-11-29 本地
    expect(calendarDaysAgo('2026-11-29', today)).toBe(0)
    expect(calendarDaysAgo('2026-11-28', today)).toBe(1)
    expect(calendarDaysAgo('2026-11-27', today)).toBe(2)
  })

  test('跨月与跨年边界按日历日计算', () => {
    const today = new Date(2026, 0, 1) // 2026-01-01
    expect(calendarDaysAgo('2025-12-31', today)).toBe(1)
    expect(calendarDaysAgo('2025-12-30', today)).toBe(2)
    expect(calendarDaysAgo('2026-01-01', today)).toBe(0)
  })

  test('夏令时切换日仍按日历日计算（相差 23/25 小时也算一天）', () => {
    // 2026-03-08 是美国 DST 春季切换日（当天只有 23 小时）。
    // 只要按日历日相减，结果必然是 1，而不是 0 或 2。
    const today = new Date(2026, 2, 8, 12, 0, 0)
    expect(calendarDaysAgo('2026-03-07', today)).toBe(1)
    const afterFallBack = new Date(2026, 10, 1, 12, 0, 0) // 2026-11-01 秋季回拨（25 小时）
    expect(calendarDaysAgo('2026-10-31', afterFallBack)).toBe(1)
  })

  test('非法输入返回 NaN（调用方不展示「NaN 天前」）', () => {
    expect(Number.isNaN(calendarDaysAgo('', new Date()))).toBe(true)
    expect(Number.isNaN(calendarDaysAgo('2026-11', new Date()))).toBe(true)
  })
})

describe('useRelativeDateLabel', () => {
  test('空值返回空标签', () => {
    const source = computed<unknown>(() => null)
    const spy = useRelativeDateLabel(source, 'ele')
    expect(spy.relLabel.value).toBe('')
    expect(spy.relClass.value).toBe('')
  })

  test('今天的数据给出「今天」与对应 class', () => {
    const today = new Date()
    const mm = String(today.getMonth() + 1).padStart(2, '0')
    const dd = String(today.getDate()).padStart(2, '0')
    const source = computed<unknown>(() => `${today.getFullYear()}-${mm}-${dd}`)
    const spy = useRelativeDateLabel(source, 'ele')
    expect(spy.relLabel.value).toBe('今天')
    expect(spy.relClass.value).toBe('ele-rel--today')
  })
})
