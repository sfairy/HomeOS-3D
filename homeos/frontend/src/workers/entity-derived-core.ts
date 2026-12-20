/** Derived 索引核心算法（不依赖 Worker 全局，便于主线程单测与 Worker 复用）。 */
import {
  applyEntityDerivedKey,
  replaceEntityDerivedKey,
  accFromDerivedSnapshot,
  snapshotFromDerivedAcc,
  type EntityDerivedAccumulator,
} from '../domain/entity/derived'
import { getEntityDomain } from '@homeos/shared/entity'
import type {
  DerivedBatteryEntry,
  DerivedEntityPatch,
  DerivedEntityProjection,
  DerivedOfflineEntry,
  DerivedSnapshot,
  DerivedSnapshotPatch,
} from '../kernel/entity'

export type DerivedOpts = { deferSecondary?: boolean }

export interface DerivedIndexEngine {
  rebuildDerivedSnapshot: (
    entities: Record<string, DerivedEntityProjection>,
    opts?: DerivedOpts,
  ) => { epoch: number; snapshot: DerivedSnapshot }
  patchDerivedSnapshot: (
    patches: DerivedEntityPatch[],
    opts?: { deferSecondary?: boolean; expectedEpoch: number },
  ) => DerivedSnapshotPatch | null
}

export function createDerivedIndexEngine(): DerivedIndexEngine {
  /** 基线累加器（全量重建后建立，增量 patch 基于它原地计算） */
  let lastAcc: EntityDerivedAccumulator | null = null
  /** 基线版本号：每次 rebuild / patch 成功后自增，主线程据此校验失步 */
  let epoch = 0

  function rebuildDerivedSnapshot(
    entities: Record<string, DerivedEntityProjection>,
    opts: DerivedOpts = {},
  ): { epoch: number; snapshot: DerivedSnapshot } {
    // 以空快照构造累加器，遍历全部实体逐个累加，建立 Worker 端基线
    const acc = accFromDerivedSnapshot({
      online: 0,
      lightCount: 0,
      climateCount: 0,
      batteryList: [],
      offlineList: [],
      sensorIndex: {},
      domainCounts: {},
      domainEntityIndex: {},
    })
    acc.skipSecondary = opts.deferSecondary ?? false

    for (const key of Object.keys(entities)) {
      applyEntityDerivedKey(key, entities[key], acc)
    }

    // 建立基线，供后续增量 patch 使用
    lastAcc = acc
    epoch++
    return { epoch, snapshot: snapshotFromDerivedAcc(acc) }
  }

  /** 基于现有基线对实体补丁进行增量更新，仅产出受影响域/实体的增量片段。失步（无基线或 expectedEpoch 不匹配）时返回 null，触发主线程回退全量重建。 */
  function patchDerivedSnapshot(
    patches: DerivedEntityPatch[],
    opts: { deferSecondary?: boolean; expectedEpoch: number } = {
      deferSecondary: false,
      expectedEpoch: -1,
    },
  ): DerivedSnapshotPatch | null {
    // 无基线（worker 刚启动未全量重建）或主线程基线失步：返回 null，主线程回退全量重建
    if (!lastAcc || epoch !== opts.expectedEpoch) return null

    const acc = lastAcc
    const deferSecondary = opts.deferSecondary ?? false
    acc.skipSecondary = deferSecondary

    // 同一批内同一实体多条 patch 合并为「最早旧值 → 最新新值」，避免重复增删成员
    let effectivePatches: DerivedEntityPatch[] = patches
    if (patches.length > 1) {
      const mergedById = new Map<string, DerivedEntityPatch>()
      for (let i = 0; i < patches.length; i++) {
        const patch = patches[i],
          entityId = patch?.entity_id
        if (!entityId) continue
        const previous = mergedById.get(entityId)
        mergedById.set(entityId, {
          entity_id: entityId,
          oldEntity: previous ? previous.oldEntity : patch.oldEntity,
          newEntity: patch.newEntity,
        })
      }
      effectivePatches = [...mergedById.values()]
    }

    // 记录受影响域（域由 entity_id 前缀决定，状态变化不改变域）
    const affectedDomains = new Set<string>()
    // 成员关系只在新增 / 删除实体时变化，状态更新走 replace 保留索引容器
    const domainEntityAdded: Record<string, string[]> = {}
    const domainEntityRemoved: Record<string, string[]> = {}
    const sensorAdded: Record<string, string[]> = {}
    const sensorRemoved: Record<string, string[]> = {}
    // 二级索引（电池 / 离线）patch 前后快照，用于产出增量增删
    const trackSecondary = !deferSecondary
    const batteryBefore = trackSecondary ? new Set(acc.batteryList.map((b) => b.entity_id)) : null
    const offlineBefore = trackSecondary ? new Set(acc.offlineList.map((o) => o.entity_id)) : null

    for (let i = 0; i < effectivePatches.length; i++) {
      const { entity_id: entityId, oldEntity, newEntity } = effectivePatches[i]
      if (!entityId) continue
      const domain = getEntityDomain(entityId)
      affectedDomains.add(domain)
      replaceEntityDerivedKey(entityId, oldEntity, newEntity, acc)
      if (!oldEntity && newEntity) {
        let addedIds = domainEntityAdded[domain]
        if (!addedIds) domainEntityAdded[domain] = addedIds = []
        addedIds.push(entityId)
        // deferSecondary 时基线累积器跳过 sensorIndex 更新，成员集合保持不变（与旧协议回传旧列表一致）
        if (!deferSecondary && (domain === 'sensor' || domain === 'binary_sensor')) {
          let sensorIds = sensorAdded[domain]
          if (!sensorIds) sensorAdded[domain] = sensorIds = []
          sensorIds.push(entityId)
        }
      } else if (oldEntity && !newEntity) {
        let removedIds = domainEntityRemoved[domain]
        if (!removedIds) domainEntityRemoved[domain] = removedIds = []
        removedIds.push(entityId)
        if (!deferSecondary && (domain === 'sensor' || domain === 'binary_sensor')) {
          let sensorIds = sensorRemoved[domain]
          if (!sensorIds) sensorRemoved[domain] = sensorIds = []
          sensorIds.push(entityId)
        }
      }
    }

    // 仅携带受影响域的计数与成员增删，其余域保持不变
    const domainCounts: Record<string, number> = {}
    for (const domain of affectedDomains) {
      domainCounts[domain] = acc.domainCounts?.get(domain) ?? 0
    }

    let batteryAdded: DerivedBatteryEntry[] = []
    let batteryRemoved: string[] = []
    let offlineAdded: DerivedOfflineEntry[] = []
    let offlineRemoved: string[] = []
    if (trackSecondary && batteryBefore && offlineBefore) {
      const batteryAfter = new Set(acc.batteryList.map((b) => b.entity_id))
      const offlineAfter = new Set(acc.offlineList.map((o) => o.entity_id))
      batteryAdded = acc.batteryList.filter((b) => !batteryBefore.has(b.entity_id))
      batteryRemoved = [...batteryBefore].filter((id) => !batteryAfter.has(id))
      offlineAdded = acc.offlineList.filter((o) => !offlineBefore.has(o.entity_id))
      offlineRemoved = [...offlineBefore].filter((id) => !offlineAfter.has(id))
    }

    epoch++
    return {
      epoch,
      counts: { online: acc.online, lightCount: acc.lightCount, climateCount: acc.climateCount },
      domainCounts,
      domainEntityAdded,
      domainEntityRemoved,
      sensorAdded,
      sensorRemoved,
      batteryAdded,
      batteryRemoved,
      offlineAdded,
      offlineRemoved,
    }
  }

  return {
    rebuildDerivedSnapshot,
    patchDerivedSnapshot,
  }
}
