/**
 * 顶栏导航 Tab 的单一元数据注册表。
 *
 * 顶栏构建（app/shell）、设置页导航编辑器（settings/appearance）与功能码门禁都从这里取
 * 标签 / 路径 / 图标 / 强调色 / 所需功能码，避免多处手写元数据后漂移。
 */
import { Activity, Bell, Home, MonitorPlay, ScrollText, ShieldCheck, Smartphone } from '@lucide/vue'
import type { Component } from 'vue'

/** 可见标签在顶栏的展示位置 */
export type NavTabPlacement = 'bar' | 'dropdown'

/** 单个内置导航 Tab 的定义 */
export interface NavTabDefinition {
  id: string
  label: string
  path: string
  icon: Component
  /** 主题强调色（仅 UI 强调，不可翻译） */
  accent: string
  /** 所需功能码；未登记表示不参与门禁 */
  feature?: string
  /** 是否可在设置页编辑（总览固定不可移除） */
  editable: boolean
}

/** 内嵌页列表序号 → Tab 主题色（按序循环） */
export const EMBED_TAB_ACCENTS = [
  '#22d3ee', // 0 青
  '#c084fc', // 1 紫
  '#4ade80', // 2 绿
  '#fbbf24', // 3 琥珀
  '#fb7185', // 4 玫红
  '#60a5fa', // 5 蓝
  '#fb923c', // 6 橙
  '#2dd4bf', // 7 蓝绿
]

/** 内置导航 Tab 注册表（顺序无关；展示顺序由 navTabOrder / 默认顺序决定） */
export const NAV_TAB_REGISTRY: Record<string, NavTabDefinition> = {
  dashboard: {
    id: 'dashboard',
    label: '总览',
    path: '/',
    icon: Home,
    accent: '#0A84FF',
    editable: false,
  },
  devices: {
    id: 'devices',
    label: '设备',
    path: '/devices',
    icon: Smartphone,
    accent: '#64D2FF',
    editable: true,
  },
  security: {
    id: 'security',
    label: '安防',
    path: '/security',
    icon: ShieldCheck,
    accent: '#FF375F',
    feature: 'module.security',
    editable: true,
  },
  events: {
    id: 'events',
    label: '事件',
    path: '/events',
    icon: ScrollText,
    accent: '#38bdf8',
    editable: true,
  },
  notifications: {
    id: 'notifications',
    label: '通知',
    path: '/notifications',
    icon: Bell,
    accent: '#7eb8ff',
    feature: 'module.notifications',
    editable: true,
  },
  'earthquake-history': {
    id: 'earthquake-history',
    label: '地震',
    path: '/earthquake-history',
    icon: Activity,
    accent: '#f0c48a',
    feature: 'module.earthquake',
    editable: true,
  },
  media: {
    id: 'media',
    label: '影视',
    path: '/embed/movie-pilot',
    icon: MonitorPlay,
    accent: EMBED_TAB_ACCENTS[0],
    feature: 'module.media',
    editable: true,
  },
}

/** 顶栏核心 Tab 默认顺序（不含总览/设置） */
export const NAV_TAB_ORDER_DEFAULT = ['devices', 'security']

/** 可选 Tab：默认隐藏，可在设置→基础设置中启用并排序 */
export const NAV_OPTIONAL_TAB_IDS = ['events', 'notifications', 'earthquake-history'] as const

/** Tab id → 路由路径映射 */
export const NAV_TAB_PATHS: Record<string, string> = Object.fromEntries(
  Object.values(NAV_TAB_REGISTRY).map((tab) => [tab.id, tab.path]),
)

/** 内置 Tab 所需功能码；未登记返回 undefined（不参与门禁） */
export function resolveNavTabFeature(id: string): string | undefined {
  return NAV_TAB_REGISTRY[id]?.feature
}
