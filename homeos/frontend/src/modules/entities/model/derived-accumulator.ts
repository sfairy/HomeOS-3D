import type { DerivedBatteryEntry, DerivedOfflineEntry, DerivedSnapshot } from './entity'

/**
 * 实体派生累加器。用于全量重建与增量 patch 的可变中间状态。
 * - batteryList / offlineList 元素类型统一为共享类型（此前各自重复声明、要靠 as unknown as 互转）。
 * - batteryById / offlineById：存在时以 Map 维护，便于增量 patch 快速查找删除；不存在时直接操作列表。
 * - skipSecondary：为 true 时跳过电池 / 离线 / 传感器二级索引，仅更新主计数。
 */
export interface EntityDerivedAccumulator {
  online: number
  lightCount: number
  climateCount: number
  batteryList: DerivedBatteryEntry[]
  offlineList: DerivedOfflineEntry[]
  sensorIndex: Map<string, string[]>
  domainCounts?: Map<string, number>
  domainEntityIndex?: Map<string, Set<string>>
  batteryById?: Map<string, DerivedBatteryEntry>
  offlineById?: Map<string, DerivedOfflineEntry>
  skipSecondary?: boolean
}

/**
 * Worker / 主线程共用：从可序列化快照恢复累加器。
 *
 * 将 DerivedSnapshot 中的普通对象还原为 Map 结构，便于后续增量操作。
 *
 * @param snap 可序列化的派生快照。
 * @returns 恢复后的累加器。
 */
export function accFromDerivedSnapshot(snap: DerivedSnapshot): EntityDerivedAccumulator {
  const sensorIndex = new Map<string, string[]>()
  for (const [k, entityIds] of Object.entries(snap.sensorIndex || {})) {
    sensorIndex.set(k, Array.isArray(entityIds) ? [...entityIds] : [])
  }
  const domainCounts = new Map<string, number>()
  for (const [k, count] of Object.entries(snap.domainCounts || {})) {
    domainCounts.set(k, typeof count === 'number' ? count : 0)
  }
  const domainEntityIndex = new Map<string, Set<string>>()
  for (const [k, entityIds] of Object.entries(snap.domainEntityIndex || {})) {
    domainEntityIndex.set(k, new Set(Array.isArray(entityIds) ? entityIds : []))
  }
  return {
    online: snap.online ?? 0,
    lightCount: snap.lightCount ?? 0,
    climateCount: snap.climateCount ?? 0,
    batteryList: [...(snap.batteryList || [])],
    offlineList: [...(snap.offlineList || [])],
    sensorIndex,
    domainCounts,
    domainEntityIndex,
    skipSecondary: false,
  }
}

/**
 * Worker / 主线程共用：累加器转可序列化快照。
 *
 * 将 Map 结构序列化为普通对象，便于跨线程传递（structured clone）。
 *
 * @param acc 累加器。
 * @returns 可序列化的派生快照。
 */
export function snapshotFromDerivedAcc(acc: EntityDerivedAccumulator): DerivedSnapshot {
  return {
    online: acc.online,
    lightCount: acc.lightCount,
    climateCount: acc.climateCount,
    batteryList: acc.batteryList,
    offlineList: acc.offlineList,
    domainCounts: Object.fromEntries(acc.domainCounts || []),
    domainEntityIndex: Object.fromEntries(
      [...(acc.domainEntityIndex || new Map()).entries()].map(([k, entityIds]) => [k, [...entityIds]]),
    ),
    sensorIndex: Object.fromEntries([...acc.sensorIndex.entries()].map(([k, entityIds]) => [k, [...entityIds]])),
  }
}
