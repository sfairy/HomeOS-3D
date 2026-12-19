/** 3D 弹窗位置解析：全局预设（`general` / `camera`）+ 按设备条目的单设备覆盖（`devices[itemId]`）。
 *
 * 配置形状（后端 `config_sections._validate_popup_layout` 同口径）：
 * - `popupLayout.general` / `popupLayout.camera`：全局通用 / 摄像头弹窗预设；
 * - `popupLayout.devices[itemId]`：单个 3D 条目的位置覆盖（仅存用户显式自定义过的条目）。
 *
 * 单设备覆盖只写用户改过的字段，其余字段从全局预设继承。
 */

import type { PopupPlacementSettings } from '@/studio/bridge/presets'

export type DevicePopupPreset = 'general' | 'camera'

export interface DevicePopupLayoutSettings {
  general?: PopupPlacementSettings
  camera?: PopupPlacementSettings
  devices?: Record<string, PopupPlacementSettings>
}

const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** 弹窗布局是否带用户自定义参数（与 `popupPlacement` 内部的 `popupCustomEnabled` 同口径）。 */
export function popupSettingsCustomEnabled(settings: PopupPlacementSettings | null | undefined): boolean {
  if (!settings || typeof settings !== 'object') return false
  if (typeof settings.custom === 'boolean') return settings.custom
  const scale = finiteNumber(settings.scale) ? settings.scale : 1
  return (
    scale !== 1 || Number.isFinite(settings.maxHeight) || Number.isFinite(settings.x) || Number.isFinite(settings.y)
  )
}

/** 取单个条目的位置覆盖；没有或未启用时返回 null。 */
export function devicePopupOverride(
  layout: DevicePopupLayoutSettings | null | undefined,
  itemId: string | null | undefined,
): PopupPlacementSettings | null {
  if (!layout || typeof layout !== 'object' || !itemId) return null
  const devices = layout.devices
  if (!devices || typeof devices !== 'object' || Array.isArray(devices)) return null
  if (!Object.hasOwn(devices, itemId)) return null
  const override = devices[itemId]
  if (!override || typeof override !== 'object' || Array.isArray(override)) return null
  return popupSettingsCustomEnabled(override) ? override : null
}

/** 兼容单个 key、多个候选 key 的查找：返回第一个命中的覆盖。 */
export function devicePopupOverrideFor(
  layout: DevicePopupLayoutSettings | null | undefined,
  itemIds: string | null | undefined | ReadonlyArray<string | null | undefined>,
): PopupPlacementSettings | null {
  const candidates = Array.isArray(itemIds) ? itemIds : [itemIds]
  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'string' || seen.has(candidate)) continue
    seen.add(candidate)
    const override = devicePopupOverride(layout, candidate)
    if (override) return override
  }
  return null
}

/** 解析某个条目的生效弹窗设置：单设备覆盖优先，缺省字段继承对应全局预设。 */
export function devicePopupSettings(
  layout: DevicePopupLayoutSettings | null | undefined,
  preset: DevicePopupPreset,
  itemIds?: string | null | ReadonlyArray<string | null | undefined>,
): PopupPlacementSettings | undefined {
  const base = layout?.[preset]
  const override = devicePopupOverrideFor(layout, itemIds as any)
  if (!override) return base
  return {
    ...(base && typeof base === 'object' ? base : {}),
    ...override,
    custom: true,
  }
}

/** 从舞台条目推导可能的覆盖键（文档裸 id / 舞台定位键 / 已聚焦 id）。跨边界一律以文档裸 id 为准，其余仅作兼容兜底。 */
export function popupDeviceKeys(
  entry: { id?: unknown; documentId?: unknown; deviceKind?: unknown } | null | undefined,
  focusedItemId?: string | null,
): string[] {
  const keys: string[] = []
  if (focusedItemId) keys.push(focusedItemId)
  if (entry && typeof entry === 'object') {
    if (typeof entry.documentId === 'string' && entry.documentId) keys.push(entry.documentId)
    if (typeof entry.id === 'string' && entry.id) {
      keys.push(entry.id)
      if (typeof entry.deviceKind === 'string' && entry.deviceKind && entry.id.startsWith(entry.deviceKind + ':'))
        keys.push(entry.id.slice(entry.deviceKind.length + 1))
    }
  }
  return keys
}
