/** 主布局导航（桌面顶栏）构建工具。 */

import { MonitorPlay } from '@lucide/vue'
import type { Component } from 'vue'
import {
  NAV_TAB_REGISTRY,
  embedIconMap,
  embedNavTabId,
  isNavTabInDropdown,
  isNavTabVisible,
  resolveEmbedNavAccent,
  resolveMoviePilotUrl,
  resolveNavTabFeature,
  resolveOrderedNavTabIds,
  type NavTabPlacement,
} from '@/modules/layout'

/** 主布局单个导航项结构（id/路径/标签/图标/强调色） */
type MainLayoutNavItem = {
  id: string
  path: string
  label: string
  icon: Component
  accent: string
}

/** 布局配置子集：导航顺序、可见性、放置、内嵌反代、MoviePilot URL */
type LayoutNavConfig = {
  navTabOrder?: string[]
  navTabVisibility?: Record<string, boolean>
  navTabPlacement?: Record<string, NavTabPlacement | undefined>
  customEmbeds?: Array<{ id: string; name?: string; icon?: string }>
  /** 媒体库里的 MoviePilot 地址（唯一真源，见 moviepilot-url.util） */
  mediaConfig?: { mpUrl?: string } | null
}

type MainLayoutNavOptions = {
  /**
   * 功能码门禁明细（来自 ``/license/status`` 的 ``featureAccess``）。
   *
   * 只做界面显隐：未授权模块的导航项不渲染，避免点进去才被后端 403。
   * 与 ``isLicenseFeatureGranted`` 同一口径：``featureAccessLoaded === false`` 时
   * 受门禁项一律收起（fail-closed），避免未授权入口闪现后再消失。
   * 未传 ``featureAccessLoaded`` 且未传 ``featureAccess`` 的调用方按全放行处理。
   */
  featureAccess?: Record<string, boolean>
  /** 功能码明细是否已加载（与 license 模块的 loaded 状态同源） */
  featureAccessLoaded?: boolean
}

/** 内置导航固定顺序候选（总览固定为首项，影视属于动态内嵌页） */
const BUILTIN_NAV_TAB_IDS = ['devices', 'security', 'events', 'notifications', 'earthquake-history'] as const

/**
 * 导航 Tab 是否被授权放行。
 * @param id 导航 Tab ID
 * @param featureAccess 功能码明细
 * @param featureAccessLoaded 功能码明细是否已加载；显式 false 时 fail-closed
 */
function isNavTabFeatureGranted(
  id: string,
  featureAccess?: Record<string, boolean>,
  featureAccessLoaded?: boolean,
): boolean {
  const code = resolveNavTabFeature(id)
  if (!code) return true
  // 明细未就绪：受门禁入口先收起，避免先闪现未授权 Tab 再消失
  if (featureAccessLoaded === false) return false
  if (!featureAccess) return featureAccessLoaded !== true
  return featureAccess[code] !== false
}

/** 注册表定义 → 顶栏渲染项（只取界面需要的字段） */
function toNavItem(id: string): MainLayoutNavItem | null {
  const def = NAV_TAB_REGISTRY[id]
  if (!def) return null
  return {
    id: def.id,
    path: def.path,
    label: def.label,
    icon: def.icon,
    accent: def.accent,
  }
}

/**
 * 构建桌面主布局导航：首项固定为总览，其余按 navTabOrder 与可见性/放置分配到顶栏或下拉。
 * @param layout 布局配置
 * @param options 选项（featureAccess / featureAccessLoaded 控制功能码门禁显隐）
 * @returns { barItems, dropdownItems }（尚未按宽度收纳，宽度切分由导航 composable 测量）
 */
export function buildMainLayoutNavMenu(layout: LayoutNavConfig, options: MainLayoutNavOptions = {}) {
  const featureAccess = options.featureAccess
  const featureAccessLoaded = options.featureAccessLoaded
  const visibility = { ...(layout.navTabVisibility || {}) }
  const placement = { ...(layout.navTabPlacement || {}) }
  const customEmbeds = layout.customEmbeds || []

  const tabDefs = new Map<string, MainLayoutNavItem>()
  for (const id of BUILTIN_NAV_TAB_IDS) {
    const item = toNavItem(id)
    if (item) tabDefs.set(id, item)
  }

  const extraIds: string[] = []
  if (customEmbeds.length > 0) {
    customEmbeds.forEach((embed, idx) => {
      const id = embedNavTabId(embed.id)
      extraIds.push(id)
      const icon = embed.icon ? embedIconMap[embed.icon] : undefined
      tabDefs.set(id, {
        id,
        path: `/embed/${embed.id}`,
        label: embed.name || embed.id,
        icon: icon || MonitorPlay,
        accent: resolveEmbedNavAccent(embed, idx),
      })
    })
  } else if (resolveMoviePilotUrl(layout)) {
    const media = toNavItem('media')
    if (media) {
      extraIds.push('media')
      tabDefs.set('media', media)
    }
  }

  const orderedIds = resolveOrderedNavTabIds(layout.navTabOrder, extraIds)
  const dashboard = toNavItem('dashboard')
  const barItems: MainLayoutNavItem[] = dashboard ? [dashboard] : []
  const dropdownItems: MainLayoutNavItem[] = []

  for (const id of orderedIds) {
    if (!isNavTabVisible(visibility, id)) continue
    if (!isNavTabFeatureGranted(id, featureAccess, featureAccessLoaded)) continue
    const def = tabDefs.get(id)
    if (!def) continue
    if (isNavTabInDropdown(placement, id)) dropdownItems.push(def)
    else barItems.push(def)
  }
  return { barItems, dropdownItems }
}
