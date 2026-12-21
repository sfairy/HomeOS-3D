/** 微件注册表：Vue 组件挂载入口 */
import { lazyComponent } from '@/core/base/lazy-component'
import type { Component } from 'vue'
import { canonicalizeWidgetType, WIDGET_REGISTRY_META } from '@/core/registry/widget-registry-meta'

const ClockWidget = lazyComponent(() => import('@/modules/notifications/components/widgets/ClockWidget.vue'))
const WeatherHubPanel = lazyComponent(() => import('@/modules/weather/components/HubPanel.vue'))
const QuickActionsCard = lazyComponent(() => import('@/modules/entities/components/QuickActionsCard.vue'))
const MediaMiniWidget = lazyComponent(() => import('@/modules/media/components/MiniWidget.vue'))
const HomeClimateChartWidget = lazyComponent(
  () => import('@/modules/energy/components/climate/HomeClimateChartWidget.vue'),
)
const SecurityPanelWidget = lazyComponent(() => import('@/modules/security/components/widgets/PanelWidget.vue'))

const WIDGET_COMPONENTS: Record<string, Component> = {
  clock: ClockWidget,
  weather: WeatherHubPanel,
  homeClimateChart: HomeClimateChartWidget,
  quickActions: QuickActionsCard,
  mediaMini: MediaMiniWidget,
  securityPanel: SecurityPanelWidget,
}

const WIDGET_REGISTRY: Record<string, { component?: Component; [key: string]: unknown }> = Object.fromEntries(
  Object.entries(WIDGET_REGISTRY_META).map(([type, meta]) => [type, { ...meta, component: WIDGET_COMPONENTS[type] }]),
)

/** 侧栏 / 仪表板动态组件 */
export function getWidgetComponent(type: string) {
  return WIDGET_REGISTRY[canonicalizeWidgetType(type)]?.component ?? null
}

/** 浮动组件 面板型组件（支持 async 覆盖） */
export function getFloatingPanelComponent(type: string) {
  const def = WIDGET_REGISTRY[canonicalizeWidgetType(type)]
  if (def?.floatingMode === 'panel') {
    return def.floatingComponent || def.component || null
  }
  return null
}

export function getFloatingPanelProps(widget: { type?: string; config?: Record<string, unknown> }) {
  const type = canonicalizeWidgetType(widget?.type ?? '')
  const fn = WIDGET_REGISTRY[type]?.floatingProps as ((w: typeof widget) => Record<string, unknown>) | undefined
  if (fn) return fn(widget)
  const config = widget?.config
  if (config) {
    const out: Record<string, unknown> = { config }
    if (config.defaultTab) out.defaultTab = config.defaultTab
    return out
  }
  return {}
}

/** 仪表板 / 侧栏 widget 默认 props */
export function getWidgetProps(type: string, widget: { config?: Record<string, unknown> }) {
  const fn = WIDGET_REGISTRY[canonicalizeWidgetType(type)]?.widgetProps as
    | ((w: typeof widget) => Record<string, unknown>)
    | undefined
  if (fn) return fn(widget)
  const config = widget?.config
  if (config) {
    const out: Record<string, unknown> = { config }
    if (config.defaultTab) out.defaultTab = config.defaultTab
    return out
  }
  return {}
}
