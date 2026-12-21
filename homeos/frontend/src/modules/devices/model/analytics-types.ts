/** 设备分析仪表盘组合式函数共享返回类型（叶子类型模块，避免 dashboard ↔ composable 类型环）。 */
import type { Ref } from 'vue'
import type { DeviceAnalyticsSummary, EventLogStats } from '@/modules/devices/model/device'

export type DeviceAnalyticsSummaryRef = Ref<DeviceAnalyticsSummary>
export type DeviceAnalyticsEventsStats = Ref<EventLogStats>
