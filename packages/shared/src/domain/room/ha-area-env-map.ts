/** 提供 HA area 相关的房间传感器映射工具与房间列表条目。 */
import { type EnvSensorMap, type EnvSensorMapEntry, isRoomHiddenInMap } from './catalog'

export type HaAreaRef = { id: string; name: string }

/**
 * 合并两个 env 条目（patch 优先，base 兜底）。
 * - label / 各 sensor 字段：trim 后非空优先 patch；
 * - _hidden：patch 显式提供时优先，否则沿用 base。
 */
function mergeEnvEntries(base?: EnvSensorMapEntry, patch?: EnvSensorMapEntry): EnvSensorMapEntry {
  if (!base) return { ...(patch || {}) }
  if (!patch) return { ...base }
  return {
    label: patch.label?.trim() || base.label,
    haAreaId: patch.haAreaId || base.haAreaId,
    temperature: patch.temperature?.trim() || base.temperature,
    humidity: patch.humidity?.trim() || base.humidity,
    pm25: patch.pm25?.trim() || base.pm25,
    co2: patch.co2?.trim() || base.co2,
    tvoc: patch.tvoc?.trim() || base.tvoc,
    motion: patch.motion?.trim() || base.motion,
    light: patch.light?.trim() || base.light,
    climate: patch.climate?.trim() || base.climate,
    _hidden: patch._hidden ?? base._hidden,
  }
}

/** 仅保留 HA area_id 主键的 envSensorMap 条目 */
export function filterEnvSensorMapToKnownAreas(map: EnvSensorMap = {}, areas: readonly HaAreaRef[]): EnvSensorMap {
  if (!areas.length || !map || typeof map !== 'object') return map || {}
  const areaIds = new Set(areas.map((area) => area.id))
  const next: EnvSensorMap = {}
  for (const [key, entry] of Object.entries(map)) {
    if (!entry || !areaIds.has(key)) continue
    next[key] = mergeEnvEntries(next[key], { ...entry, haAreaId: key })
  }
  return next
}

/**
 * 以 HA area_registry 为源构建的房间列表条目（前端竖屏房间目录渲染用）。
 * fixed 字段标记该房间由 HA 真实 area 提供（不可从目录移除）。
 */
export type HaEnvRoomListItem = {
  id: string /** HA area_id（主键） */
  defaultLabel: string /** HA area 原生名称（兜底展示） */
  fixed: boolean /** 是否为 HA 真实绑定的固定房间 */
  displayLabel: string /** 最终展示名（envSensorMap.label 优先） */
}

/** 以 HA area_registry 为房间目录 */
export function buildRoomListFromHaAreas(areas: readonly HaAreaRef[], map: EnvSensorMap = {}): HaEnvRoomListItem[] {
  // 顺序沿用传入顺序（后端 `/entities/areas/list` 已按本地 `sortOrder` 排好）。
  // 这里不再按 displayLabel 重排：那会把用户设置的房间顺序抹掉，让「上移/下移」看起来无效。
  return [...areas]
    .filter((area) => !isRoomHiddenInMap(map, area.id))
    .map((area) => ({
      id: area.id,
      defaultLabel: area.name,
      fixed: true,
      displayLabel: map[area.id]?.label?.trim() || area.name,
    }))
}
