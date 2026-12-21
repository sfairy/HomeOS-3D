/** 派生索引快照 / 增量 patch 写回主线程索引（纯函数，不依赖 Worker）。 */
import type { DerivedSnapshot, DerivedSnapshotPatch, DerivedSnapshotTargets } from '@/modules/entities/model/entity'

function sameStringArray(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  if (!left || !right) return left === right
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false
  return true
}

function sameShallowRecord(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord)
  const rightKeys = Object.keys(rightRecord)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!Object.hasOwn(rightRecord, key)) return false
    const leftValue = leftRecord[key]
    const rightValue = rightRecord[key]
    if (leftValue === rightValue) continue
    if (
      leftValue &&
      rightValue &&
      typeof leftValue === 'object' &&
      typeof rightValue === 'object' &&
      !Array.isArray(leftValue) &&
      !Array.isArray(rightValue)
    ) {
      if (!sameShallowRecord(leftValue, rightValue)) return false
      continue
    }
    if (Array.isArray(leftValue) && Array.isArray(rightValue)) {
      if (leftValue.length !== rightValue.length) return false
      for (let index = 0; index < leftValue.length; index += 1) {
        if (leftValue[index] !== rightValue[index]) return false
      }
      continue
    }
    return false
  }
  return true
}

function syncReactiveListByDiff<T>(target: T[], nextList: T[]): void {
  if (target.length === nextList.length && target.every((item, index) => sameShallowRecord(item, nextList[index]))) {
    return
  }
  target.splice(0, target.length, ...nextList)
}

/** 将 Worker 重建快照全量写回主线程 derived 索引：覆盖在线 / 灯光 / 气候计数、电池与离线列表、传感器索引、域计数与域实体索引。 */
export function applyDerivedSnapshot(snapshot: DerivedSnapshot, targets: DerivedSnapshotTargets): void {
  if (!snapshot || !targets) return

  const nextOnline = snapshot.online ?? 0
  const nextLightCount = snapshot.lightCount ?? 0
  const nextClimateCount = snapshot.climateCount ?? 0
  if (targets.onlineCount.value !== nextOnline) targets.onlineCount.value = nextOnline
  if (targets.lightCount.value !== nextLightCount) targets.lightCount.value = nextLightCount
  if (targets.climateCount.value !== nextClimateCount) targets.climateCount.value = nextClimateCount

  // 响应式数组仅在内容确有变化时整表替换，避免无变化重建也触发依赖更新
  syncReactiveListByDiff(targets.batteryDevices, snapshot.batteryList || [])
  syncReactiveListByDiff(targets.offlineDevices, snapshot.offlineList || [])

  // 传感器索引：按键增量增删，值数组未变化时保留原引用
  const nextSensorIndex = snapshot.sensorIndex || {}
  for (const existingDomain of [...targets.sensorIndex.keys()]) {
    if (!(existingDomain in nextSensorIndex)) targets.sensorIndex.delete(existingDomain)
  }
  for (const [domain, value] of Object.entries(nextSensorIndex)) {
    const nextSensorIds = Array.isArray(value) ? value : []
    const currentSensorIds = targets.sensorIndex.get(domain)
    if (!sameStringArray(currentSensorIds, nextSensorIds)) targets.sensorIndex.set(domain, nextSensorIds)
  }

  // 域计数：按 key 比较，仅更新变化项
  const nextDomainCounts = snapshot.domainCounts || {}
  for (const existingDomain of [...targets.domainCounts.keys()]) {
    if (!(existingDomain in nextDomainCounts)) targets.domainCounts.delete(existingDomain)
  }
  for (const [domain, count] of Object.entries(nextDomainCounts)) {
    if (targets.domainCounts.get(domain) !== count) targets.domainCounts.set(domain, count)
  }

  // 域实体索引：保留既有 Set 容器身份，按差异增删成员，避免整表 clear 导致消费者引用失效
  const nextDomainEntityIndex = snapshot.domainEntityIndex || {}
  for (const existingDomain of [...targets.domainEntityIndex.keys()]) {
    if (!(existingDomain in nextDomainEntityIndex)) targets.domainEntityIndex.delete(existingDomain)
  }
  for (const [domain, value] of Object.entries(nextDomainEntityIndex)) {
    const nextIds = new Set(Array.isArray(value) ? value : [])
    let currentSet = targets.domainEntityIndex.get(domain)
    if (!currentSet) {
      targets.domainEntityIndex.set(domain, nextIds)
      continue
    }
    if (currentSet.size === nextIds.size && [...nextIds].every((id) => currentSet!.has(id))) continue
    for (const existingId of [...currentSet]) {
      if (!nextIds.has(existingId)) currentSet.delete(existingId)
    }
    for (const id of nextIds) {
      if (!currentSet.has(id)) currentSet.add(id)
    }
  }
}

/** 将 Worker 增量 patch 应用到主线程 derived 索引（仅更新受影响域/实体，其余保持不变）。 */
export function applyDerivedSnapshotPatch(patch: DerivedSnapshotPatch, targets: DerivedSnapshotTargets): void {
  if (!patch || !targets) return

  targets.onlineCount.value = patch.counts.online
  targets.lightCount.value = patch.counts.lightCount
  targets.climateCount.value = patch.counts.climateCount

  // 域计数：仅更新受影响域，计数归零时移除该域
  for (const [domain, count] of Object.entries(patch.domainCounts || {})) {
    if (count > 0) targets.domainCounts.set(domain, count)
    else targets.domainCounts.delete(domain)
  }

  // 域实体索引：原地增删成员，保留既有 Set 容器身份（避免消费者引用失效与整域重建）
  for (const [domain, ids] of Object.entries(patch.domainEntityAdded || {})) {
    if (!ids?.length) continue
    let entitySet = targets.domainEntityIndex.get(domain)
    if (!entitySet) {
      entitySet = new Set<string>()
      targets.domainEntityIndex.set(domain, entitySet)
    }
    for (const id of ids) entitySet.add(id)
  }
  for (const [domain, ids] of Object.entries(patch.domainEntityRemoved || {})) {
    if (!ids?.length) continue
    const entitySet = targets.domainEntityIndex.get(domain)
    if (!entitySet) continue
    for (const id of ids) entitySet.delete(id)
    if (!entitySet.size) targets.domainEntityIndex.delete(domain)
  }

  // 传感器索引：原地增删 ID，避免整域数组回传与主线程重建
  for (const [domain, ids] of Object.entries(patch.sensorAdded || {})) {
    if (!ids?.length) continue
    let sensorIds = targets.sensorIndex.get(domain)
    if (!sensorIds) {
      sensorIds = []
      targets.sensorIndex.set(domain, sensorIds)
    }
    for (const id of ids) sensorIds.push(id)
  }
  for (const [domain, ids] of Object.entries(patch.sensorRemoved || {})) {
    if (!ids?.length) continue
    const sensorIds = targets.sensorIndex.get(domain)
    if (!sensorIds) continue
    for (const id of ids) {
      const index = sensorIds.indexOf(id)
      if (index >= 0) sensorIds.splice(index, 1)
    }
    if (!sensorIds.length) targets.sensorIndex.delete(domain)
  }

  // 电池 / 离线列表：按增量增删维护，避免重建
  const batteryTarget = targets.batteryDevices
  for (const id of patch.batteryRemoved) {
    const idx = batteryTarget.findIndex((x) => x.entity_id === id)
    if (idx >= 0) batteryTarget.splice(idx, 1)
  }
  for (const entry of patch.batteryAdded) batteryTarget.push(entry)

  const offlineTarget = targets.offlineDevices
  for (const id of patch.offlineRemoved) {
    const idx = offlineTarget.findIndex((x) => x.entity_id === id)
    if (idx >= 0) offlineTarget.splice(idx, 1)
  }
  for (const entry of patch.offlineAdded) offlineTarget.push(entry)
}
