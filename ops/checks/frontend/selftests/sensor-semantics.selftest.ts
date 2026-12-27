/** 传感器语义：电量阈值单一来源、二进制传感器语义色、空气质量分级与人在传感器历史分桶边界。 */
import assert from 'node:assert/strict'

import {
  BATTERY_DANGER_THRESHOLD,
  BATTERY_WARNING_THRESHOLD,
  batteryLevelTone,
} from '../../../../homeos/frontend/src/studio/shared/util/battery-level'
import { resolveEntityValueSemantics } from '../../../../homeos/frontend/src/studio/runtime/devices/device/semantic-resolver'
import {
  AIR_PURIFIER_PM25_THRESHOLDS,
  AIR_QUALITY_ACCENTS,
  resolveAirQualityDisplay,
  resolveAirQualityGaugeProgress,
} from '../../../../homeos/frontend/src/studio/shared/air-purifier-quality'
import {
  presenceHistoryBuckets,
  presenceSensorPresentation,
} from '../../../../homeos/frontend/src/studio/renderer/controls/presence-runtime'

// ── 电量阈值：共享单一来源（≤20 危险 / ≤40 警告 / 其余正常 / 无法解析 unknown）
assert.equal(BATTERY_DANGER_THRESHOLD, 20)
assert.equal(BATTERY_WARNING_THRESHOLD, 40)
assert.equal(batteryLevelTone(20), 'danger')
assert.equal(batteryLevelTone(20.1), 'warn')
assert.equal(batteryLevelTone(40), 'warn')
assert.equal(batteryLevelTone(40.1), 'good')
assert.equal(batteryLevelTone('35%'), 'warn')
assert.equal(batteryLevelTone(null), 'unknown')
assert.equal(batteryLevelTone('not-a-number'), 'unknown')

// ── 语义解析：电量、传感器类别、离线与数值指标
assert.equal(resolveEntityValueSemantics({ role: 'battery', value: 10 }).tone, 'danger')
assert.equal(resolveEntityValueSemantics({ role: 'battery', value: 30 }).tone, 'warning')
assert.equal(resolveEntityValueSemantics({ role: 'battery', value: 80 }).tone, 'neutral')

assert.equal(
  resolveEntityValueSemantics({ entityId: 'binary_sensor.water', deviceClass: 'moisture', state: 'on' }).tone,
  'danger',
)
assert.equal(
  resolveEntityValueSemantics({ entityId: 'binary_sensor.smoke', deviceClass: 'smoke', state: 'on' }).tone,
  'danger',
)
assert.equal(
  resolveEntityValueSemantics({ entityId: 'binary_sensor.gas', deviceClass: 'gas', state: 'on' }).tone,
  'warning',
)
assert.equal(
  resolveEntityValueSemantics({ entityId: 'binary_sensor.motion', deviceClass: 'motion', state: 'on' }).tone,
  'info',
)
assert.equal(
  resolveEntityValueSemantics({ entityId: 'binary_sensor.water', deviceClass: 'moisture', state: 'off' }).tone,
  'muted',
)
assert.equal(
  resolveEntityValueSemantics({ entityId: 'binary_sensor.water', deviceClass: 'moisture', state: 'unavailable' }).tone,
  'muted',
  '离线传感器统一 muted，不保留告警色',
)
assert.equal(
  resolveEntityValueSemantics({ entityId: 'sensor.temp', deviceClass: 'temperature', value: 24, unit: '°C' }).tone,
  'info',
)
assert.equal(
  resolveEntityValueSemantics({ entityId: 'sensor.disk_usage', role: 'metric', value: 85, unit: '%' }).tone,
  'warning',
)
assert.equal(
  resolveEntityValueSemantics({ entityId: 'sensor.disk_usage', role: 'metric', value: 95, unit: '%' }).tone,
  'danger',
)

// ── 空气质量：优良不误判为优；PM2.5 阈值闭区间与仪表进度边界
assert.equal(resolveAirQualityDisplay({ airQualityText: '优' }).level, 'excellent')
assert.equal(resolveAirQualityDisplay({ airQualityText: '优良' }).level, 'good')
assert.equal(resolveAirQualityDisplay({ airQualityText: '良' }).level, 'good')
assert.equal(resolveAirQualityDisplay({ airQualityText: '轻度污染' }).level, 'warning')
assert.equal(resolveAirQualityDisplay({ airQualityText: '空气较差' }).level, 'poor')
assert.equal(resolveAirQualityDisplay({ airQualityText: 'unknown', pm25Value: 10 }).level, 'excellent')

assert.equal(resolveAirQualityDisplay({ pm25Value: AIR_PURIFIER_PM25_THRESHOLDS.excellent }).level, 'excellent')
assert.equal(resolveAirQualityDisplay({ pm25Value: 35.1 }).level, 'good')
assert.equal(resolveAirQualityDisplay({ pm25Value: AIR_PURIFIER_PM25_THRESHOLDS.good }).level, 'good')
assert.equal(resolveAirQualityDisplay({ pm25Value: 75.1 }).level, 'warning')
assert.equal(resolveAirQualityDisplay({ pm25Value: AIR_PURIFIER_PM25_THRESHOLDS.warning }).level, 'warning')
assert.equal(resolveAirQualityDisplay({ pm25Value: 115.1 }).level, 'poor')
assert.deepEqual(resolveAirQualityDisplay({}), { text: '--', level: 'unknown' })
assert.deepEqual(resolveAirQualityDisplay({ pm25Value: -5 }), { text: '--', level: 'unknown' })

assert.equal(resolveAirQualityGaugeProgress('excellent', 0), 100)
assert.equal(resolveAirQualityGaugeProgress('excellent', 35), 72)
assert.equal(resolveAirQualityGaugeProgress('good', 75), 42)
assert.equal(resolveAirQualityGaugeProgress('warning', 115), 26)
assert.equal(resolveAirQualityGaugeProgress('poor', 230), 8)
assert.equal(resolveAirQualityGaugeProgress('unknown'), 0)
for (const level of ['excellent', 'good', 'warning', 'poor', 'unknown'] as const) {
  assert.match(AIR_QUALITY_ACCENTS[level].accent, /^var\(--wk-vis-air-/)
}

// ── 人在传感器展示态：离线/未知/占用/告警事件
assert.equal(presenceSensorPresentation(null).key, 'unknown')
assert.equal(presenceSensorPresentation({ state: 'unavailable' }).key, 'unavailable')
assert.equal(presenceSensorPresentation({ state: 'unknown' }).key, 'unknown')
assert.equal(presenceSensorPresentation({ state: 'on' }).key, 'occupied')
assert.equal(presenceSensorPresentation({ state: 'off' }).key, 'clear')
assert.equal(
  presenceSensorPresentation({ state: 'off', attributes: { event_type: 'no_motion' } }, 'auto', {
    motionEvent: true,
    entityId: 'event.motion',
  }).key,
  'clear',
)
assert.equal(
  presenceSensorPresentation(
    { state: 'on', attributes: { event_type: 'motion_detected' }, last_changed: '2026-01-01T23:59:30Z' },
    'auto',
    { motionEvent: true, entityId: 'event.motion', motionTimeoutSeconds: 60, now: Date.parse('2026-01-02T00:00:00Z') },
  ).key,
  'occupied',
)
assert.equal(
  presenceSensorPresentation(
    { state: 'on', attributes: { event_type: 'motion_detected' }, last_changed: '2026-01-01T23:50:00Z' },
    'auto',
    { motionEvent: true, entityId: 'event.motion', motionTimeoutSeconds: 60, now: Date.parse('2026-01-02T00:00:00Z') },
  ).key,
  'clear',
  '运动事件超过超时阈值后回落为无人',
)

// ── 历史分桶：窗口起点前不回填未来状态；命中事件继承；最后一段用当前态覆盖
const now = Date.parse('2026-01-02T00:00:00Z')
const delayedHistory = presenceHistoryBuckets([{ timestamp: '2026-01-01T23:00:00Z', value: 'on' }], null, now, 24, 4)
assert.deepEqual(delayedHistory, ['unknown', 'unknown', 'unknown', 'occupied'])

const ongoingHistory = presenceHistoryBuckets(
  [
    { timestamp: '2026-01-01T12:00:00Z', value: 'on' },
    { timestamp: '2026-01-01T18:00:00Z', value: 'off' },
  ],
  { state: 'on', last_changed: '2026-01-01T23:59:00Z' },
  now,
  24,
  4,
)
assert.deepEqual(ongoingHistory, ['unknown', 'occupied', 'clear', 'occupied'])

const eventHistory = presenceHistoryBuckets(
  [
    { timestamp: '2026-01-01T12:00:00Z', value: 'on', event_type: 'motion_detected' },
    { timestamp: '2026-01-01T21:00:00Z', value: 'off', event_type: 'no_motion' },
  ],
  null,
  now,
  24,
  4,
  { motionEvent: true, entityId: 'event.motion', motionTimeoutSeconds: 3600 },
)
assert.deepEqual(eventHistory, ['unknown', 'occupied', 'clear', 'clear'])
assert.equal(eventHistory[eventHistory.length - 1], 'clear', '最后一段携带 event_type 判定，而不是仅看原始状态')

assert.equal(presenceHistoryBuckets([], null, now, 24, 48).length, 48)
assert.equal(
  presenceHistoryBuckets([], null, now, 24, 48).every((bucket) => bucket === 'unknown'),
  true,
)
assert.equal(presenceHistoryBuckets([], null, now, 24, 0).length, 48)
assert.equal(presenceHistoryBuckets([], null, now, 24, 1000).length, 288)

console.log('sensor-semantics: 电量阈值 / 传感器语义色 / 空气质量 / 存在历史分桶通过')
