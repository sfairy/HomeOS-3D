import type { DerivedBatteryEntry, DerivedEntityProjection, DerivedOfflineEntry } from './entity'
import { getEntityDomain } from '@homeos/shared/entity'
import type { EntityDerivedAccumulator } from './derived-accumulator'
import { getEntityDisplayName } from './derived-names'

/**
 * 将单个实体应用到派生累加器（增量新增 / 全量重建共用）。
 *
 * 处理内容：
 * - 更新域计数与域实体索引。
 * - skipSecondary 为 true 时仅更新在线数 / 灯数 / 空调数，跳过电池 / 离线 / 传感器索引。
 * - 否则：在线实体更新计数并收集低电量设备；离线实体加入离线列表；
 *   sensor / binary_sensor 加入传感器索引。
 *
 * @param key 实体 ID。
 * @param entity 实体状态。
 * @param acc 派生累加器（会被原地修改）。
 */
export function applyEntityDerivedKey(
  key: string,
  entity: DerivedEntityProjection | null | undefined,
  acc: EntityDerivedAccumulator,
  preserveMembership = false,
): void {
  if (!entity) return

  const domain = getEntityDomain(key)
  if (!preserveMembership) {
    if (acc.domainCounts) {
      acc.domainCounts.set(domain, (acc.domainCounts.get(domain) || 0) + 1)
    }
    if (acc.domainEntityIndex) {
      let set = acc.domainEntityIndex.get(domain)
      if (!set) {
        set = new Set<string>()
        acc.domainEntityIndex.set(domain, set)
      }
      set.add(key)
    }
  }

  if (acc.skipSecondary) {
    if (entity.state !== 'unavailable') {
      acc.online++
      if (key.startsWith('light.') && entity.state === 'on') acc.lightCount++
      if (key.startsWith('climate.') && entity.state !== 'off') acc.climateCount++
    }
    return
  }

  if (entity.state !== 'unavailable') {
    acc.online++
    const bat = entity.attributes?.battery_level ?? entity.attributes?.battery
    if (bat !== undefined && bat !== null) {
      const lvl = typeof bat === 'number' ? bat : parseInt(String(bat), 10)
      if (!isNaN(lvl) && lvl <= 30) {
        const item: DerivedBatteryEntry = {
          entity_id: key,
          name: getEntityDisplayName(key, entity),
          level: lvl,
          domain,
        }
        if (acc.batteryById) acc.batteryById.set(key, item)
        else acc.batteryList.push(item)
      }
    }
    if (key.startsWith('light.') && entity.state === 'on') acc.lightCount++
    if (key.startsWith('climate.') && entity.state !== 'off') acc.climateCount++
  } else {
    const item: DerivedOfflineEntry = {
      entity_id: key,
      name: getEntityDisplayName(key, entity),
      domain,
      last_changed: entity.last_changed || '',
    }
    if (acc.offlineById) acc.offlineById.set(key, item)
    else acc.offlineList.push(item)
  }

  if (!preserveMembership && (domain === 'sensor' || domain === 'binary_sensor')) {
    const existingIds = acc.sensorIndex.get(domain) || []
    existingIds.push(key)
    acc.sensorIndex.set(domain, existingIds)
  }
}

/**
 * 从派生累加器中移除单个实体（增量 patch 用）。
 *
 * 与 applyEntityDerivedKey 对称，反向撤销各项计数与索引。
 * 计数使用 Math.max(0, ...) 保护，避免负数。
 *
 * @param key 实体 ID。
 * @param entity 实体状态（旧状态）。
 * @param acc 派生累加器（会被原地修改）。
 */
export function removeEntityDerivedKey(
  key: string,
  entity: DerivedEntityProjection | null | undefined,
  acc: EntityDerivedAccumulator,
  preserveMembership = false,
): void {
  if (!entity) return

  const domain = getEntityDomain(key)
  if (!preserveMembership) {
    if (acc.domainCounts) {
      const next = (acc.domainCounts.get(domain) || 0) - 1
      if (next <= 0) acc.domainCounts.delete(domain)
      else acc.domainCounts.set(domain, next)
    }
    if (acc.domainEntityIndex) {
      const set = acc.domainEntityIndex.get(domain)
      if (set) {
        set.delete(key)
        if (!set.size) acc.domainEntityIndex.delete(domain)
      }
    }
  }

  if (acc.skipSecondary) {
    if (entity.state !== 'unavailable') {
      acc.online = Math.max(0, acc.online - 1)
      if (key.startsWith('light.') && entity.state === 'on') acc.lightCount = Math.max(0, acc.lightCount - 1)
      if (key.startsWith('climate.') && entity.state !== 'off') acc.climateCount = Math.max(0, acc.climateCount - 1)
    }
    return
  }

  if (entity.state !== 'unavailable') {
    acc.online = Math.max(0, acc.online - 1)
    const bat = entity.attributes?.battery_level ?? entity.attributes?.battery
    if (bat !== undefined && bat !== null) {
      const lvl = typeof bat === 'number' ? bat : parseInt(String(bat), 10)
      if (!isNaN(lvl) && lvl <= 30) {
        if (acc.batteryById) {
          acc.batteryById.delete(key)
        } else {
          const idx = acc.batteryList.findIndex((x) => x.entity_id === key)
          if (idx >= 0) acc.batteryList.splice(idx, 1)
        }
      }
    }
    if (key.startsWith('light.') && entity.state === 'on') acc.lightCount = Math.max(0, acc.lightCount - 1)
    if (key.startsWith('climate.') && entity.state !== 'off') acc.climateCount = Math.max(0, acc.climateCount - 1)
  } else {
    if (acc.offlineById) {
      acc.offlineById.delete(key)
    } else {
      const idx = acc.offlineList.findIndex((x) => x.entity_id === key)
      if (idx >= 0) acc.offlineList.splice(idx, 1)
    }
  }

  if (!preserveMembership && (domain === 'sensor' || domain === 'binary_sensor')) {
    const list = acc.sensorIndex.get(domain)
    if (list) {
      const idx = list.indexOf(key)
      if (idx >= 0) list.splice(idx, 1)
      if (!list.length) acc.sensorIndex.delete(domain)
    }
  }
}

/**
 * 增量替换同一实体的旧/新状态：状态变化不改变实体所属域与索引成员关系，
 * 因此保留域计数、domainEntityIndex 与 sensorIndex 的成员，只更新计数与二级索引。
 */
export function replaceEntityDerivedKey(
  key: string,
  oldEntity: DerivedEntityProjection | null | undefined,
  newEntity: DerivedEntityProjection | null | undefined,
  acc: EntityDerivedAccumulator,
): void {
  if (!oldEntity) {
    applyEntityDerivedKey(key, newEntity, acc)
    return
  }
  if (!newEntity) {
    removeEntityDerivedKey(key, oldEntity, acc)
    return
  }
  removeEntityDerivedKey(key, oldEntity, acc, true)
  applyEntityDerivedKey(key, newEntity, acc, true)
}
