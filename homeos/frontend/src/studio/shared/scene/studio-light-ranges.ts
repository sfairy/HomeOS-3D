/** 绘制页与 3D 控件共享的柔光范围会话原语（对齐上游 `studio-light-ranges.js`）。
 *
 * - 草稿场景的保留 sceneId 是 `studio-draft`；
 * - `resolveLightRanges` 用增量 changes 合并 base（值为 null 表示恢复模型默认 / 删除）；
 * - 跨窗口广播通道固定为 `ha-bridge-studio-light-ranges`，PATCH 成功后由打开方广播
 *   最新 `{ revision, overrides }`，其它窗口按单调 revision 采纳，避免旧消息覆盖新状态。
 */

export const STUDIO_RANGE_SCENE_ID = 'studio-draft'

/** 跨窗口共享柔光范围的广播通道名。 */
export const STUDIO_LIGHT_RANGE_CHANNEL = 'ha-bridge-studio-light-ranges'

/** 一个柔光范围描述符（与后端 `valid_light_region_overrides` 同口径）。 */
export type LightRangeDescriptor = {
  shape: 'circle' | 'square' | 'ellipse' | 'strip'
  width: number
  depth: number
  rotation: number
  softness?: number
  offsetX?: number
  offsetZ?: number
  heightAbove?: number
  heightBelow?: number
  heightMin?: number
  heightMax?: number
  moveCenterEnabled?: boolean
}

export type LightRangeOverrides = Record<string, LightRangeDescriptor | null>

export type SharedLightRangePayload = {
  revision: number
  overrides: LightRangeOverrides
}

/** 按 `changes` 合并 `base`：`null` 删除该键，其余覆盖写入。 */
export function resolveLightRanges(
  changes: Record<string, LightRangeDescriptor | null | undefined> | null | undefined,
  base: Record<string, LightRangeDescriptor | null> | null | undefined = {},
): LightRangeOverrides {
  const resolved: Record<string, LightRangeDescriptor | null> = { ...(base || {}) }
  for (const [key, value] of Object.entries(changes || {})) {
    if (value === null) {
      delete resolved[key]
    } else if (value !== undefined) {
      resolved[key] = value
    }
  }
  return resolved as LightRangeOverrides
}

/** 创建跨窗口共享通道；不支持 BroadcastChannel 的环境返回 null。 */
export function studioLightRangeChannel(): BroadcastChannel | null {
  return typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function'
    ? new window.BroadcastChannel(STUDIO_LIGHT_RANGE_CHANNEL)
    : null
}

/** 校验一条共享 PATCH 回执的形状（revision 为正安全整数、overrides 为普通对象）。 */
export function isSharedLightRangePayload(value: unknown): value is SharedLightRangePayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const payload = value as Record<string, unknown>
  return (
    Number.isSafeInteger(payload.revision) &&
    Number(payload.revision) >= 0 &&
    !!payload.overrides &&
    typeof payload.overrides === 'object' &&
    !Array.isArray(payload.overrides)
  )
}

/** 判断一条广播是否比当前已知版本更新（同版本重复消息忽略）。 */
export function acceptSharedLightRangePayload(
  currentRevision: number,
  incoming: unknown,
): SharedLightRangePayload | null {
  if (!isSharedLightRangePayload(incoming)) return null
  if (incoming.revision < Math.max(0, Number(currentRevision) || 0)) return null
  return {
    revision: incoming.revision,
    overrides: structuredClone(incoming.overrides),
  }
}

/** 计算改动过的灯具键以及 PATCH 所需的 changes / base 两份最小载荷。 */
export function buildLightRangePatch(
  baseSnapshot: Record<string, LightRangeDescriptor | null> | null | undefined,
  currentOverrides: Record<string, LightRangeDescriptor | null> | null | undefined,
  modifiedKeys: Iterable<string>,
) {
  const base = baseSnapshot && typeof baseSnapshot === 'object' ? baseSnapshot : {}
  const current = currentOverrides && typeof currentOverrides === 'object' ? currentOverrides : {}
  const keys = [...new Set(modifiedKeys)]
  const changes: Record<string, LightRangeDescriptor | null> = {}
  const expectedBase: Record<string, LightRangeDescriptor | null> = {}
  for (const key of keys) {
    changes[key] = (current[key] ?? null) as LightRangeDescriptor | null
    if (Object.hasOwn(base, key)) expectedBase[key] = base[key]
  }
  return { changes, base: expectedBase }
}
