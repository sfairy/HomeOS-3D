/**
 * 设备详情 Composables 门面。
 *
 * 按职责分布在四个模块：
 * - ``device-detail-core``：详情主视图（实体投影 / Tab / 属性 / 同设备实体）与实体引用管理；
 * - ``device-detail-history``：状态历史（时间范围预设、事件拉取）；
 * - ``device-detail-usage``：概览（用量 + 最近事件）与使用统计；
 * - ``device-detail-insights``：事件统计分桶与全局健康趋势（localStorage 快照）。
 *
 * 既有 import 方全部走本门面，保持零改动。
 */

export { useDeviceDetailView, useDeviceEntityReferences } from './device-detail-core'
export type {
  DeviceStateHistoryEvent,
  DeviceHistoryRange,
  DeviceHistoryRangeOption,
} from './device-detail-history'
export {
  DEVICE_HISTORY_RANGES,
  DEVICE_HISTORY_SAMPLE_LIMIT,
  availableDeviceHistoryRanges,
  clampDeviceHistoryRange,
  hoursForRange,
  useDeviceStateHistory,
} from './device-detail-history'
export { useDeviceOverview, useDeviceUsageStats } from './device-detail-usage'
export { useDeviceEventStats, useDeviceHealthTrend } from './device-detail-insights'
