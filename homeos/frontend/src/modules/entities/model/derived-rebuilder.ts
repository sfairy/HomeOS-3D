import type { DerivedBatteryEntry, DerivedOfflineEntry, EntitiesMap, HaEntityState } from './entity'
import { getEntityDomain } from '@homeos/shared/entity'
import type { EntityDerivedAccumulator } from './derived-accumulator'
import { applyEntityDerivedKey, replaceEntityDerivedKey } from './derived-apply'
import { getEntityDisplayName } from './derived-names'

interface IdleDeadline {
  timeRemaining(): number
}

/** 单实体的派生变更 patch：包含旧状态与新状态。 */
interface EntityDerivedPatch {
  oldEntity: HaEntityState | null
  newEntity: HaEntityState | null
}

/**
 * 实体派生重建器的依赖集合。
 *
 * 提供实体数据源、分片大小、各项派生指标的容器、回调钩子，
 * 以及 requestIdleCallback / requestAnimationFrame 的可注入实现（便于测试）。
 */
interface EntityDerivedRebuilderDeps {
  getEntities: () => EntitiesMap
  getChunkSize: () => number
  batteryDevices: DerivedBatteryEntry[]
  offlineDevices: DerivedOfflineEntry[]
  onlineCount: { value: number }
  lightCount: { value: number }
  climateCount: { value: number }
  sensorIndex: Map<string, string[]>
  domainCounts?: Map<string, number>
  domainEntityIndex?: Map<string, Set<string>>
  onProgress?: () => void
  onComplete?: () => void
  onSecondaryComplete?: () => void
  getDeferSecondaryIndexes?: () => boolean
  getRebuildDebounceMs?: () => number
  getPatchDebounceMs?: () => number
  requestIdleCallback?: (fn: (deadline: IdleDeadline) => void) => void
  requestAnimationFrame?: (fn: () => void) => number
}

/**
 * 创建实体派生数据重建器。
 *
 * 内部维护全量重建与增量 patch 两套机制：
 * - 全量重建：分片遍历所有实体，基于 requestIdleCallback 避免阻塞主线程；
 *   支持延迟二级索引（先完成主计数，再 idle 时补全电池 / 离线 / 传感器索引）。
 * - 增量 patch：收集单实体变更，合并 debounce 后批量应用，
 *   使用 batteryById / offlineById Map 加速查找删除。
 *
 * 返回的方法：
 * - rebuildDerivedData：立即触发全量重建（清除 pending patch）。
 * - scheduleRebuildDerived：debounce 触发全量重建。
 * - patchDerivedChanges：提交增量变更（合并 debounce）。
 * - schedulePatchDerived：触发增量 patch 刷新。
 * - getRebuildProgress：获取当前重建进度。
 *
 * @param deps 依赖对象，提供实体数据、配置、回调等。
 * @returns 重建器方法集合。
 */
export function createEntityDerivedRebuilder(deps: EntityDerivedRebuilderDeps) {
  const ric =
    deps.requestIdleCallback ??
    ((fn: (deadline: IdleDeadline) => void) => {
      fn({ timeRemaining: () => 50 })
    })
  const raf =
    deps.requestAnimationFrame ??
    ((fn: () => void) => {
      fn()
      return 0
    })

  let rebuildChunkIndex = 0
  let rebuildKeys: string[] = []
  let rebuildBatteryList: DerivedBatteryEntry[] = []
  let rebuildOfflineList: DerivedOfflineEntry[] = []
  let rebuildOnline = 0
  let rebuildLightCount = 0
  let rebuildClimateCount = 0
  let rebuildDerivedScheduled = false
  let rebuildDerivedTimer: ReturnType<typeof setTimeout> | null = null
  let patchDerivedTimer: ReturnType<typeof setTimeout> | null = null
  let secondaryRebuildScheduled = false
  let secondaryChunkIndex = 0
  let secondaryKeys: string[] = []
  let pendingPatches = new Map<string, EntityDerivedPatch>()
  /**
   * 重建世代：仅在 cancelDerivedRebuild() 时递增；正常重建不递增。
   * 已调度的 idle / 定时器 / rAF 回调捕获 epoch，取消后直接退出，不再写入派生索引。
   */
  let rebuildEpoch = 0

  function scheduleRic(task: (deadline: IdleDeadline) => void) {
    const epoch = rebuildEpoch
    ric((deadline) => {
      if (epoch !== rebuildEpoch) return
      task(deadline)
    })
  }

  /** 取消所有待执行的重建 / patch / 分块任务并清空中间状态；调用后旧的异步回调全部失效。 */
  function cancelDerivedRebuild() {
    rebuildEpoch += 1
    if (patchDerivedTimer) {
      clearTimeout(patchDerivedTimer)
      patchDerivedTimer = null
    }
    if (rebuildDerivedTimer) {
      clearTimeout(rebuildDerivedTimer)
      rebuildDerivedTimer = null
    }
    pendingPatches.clear()
    rebuildDerivedScheduled = false
    rebuildChunkIndex = 0
    rebuildKeys = []
    rebuildBatteryList = []
    rebuildOfflineList = []
    rebuildOnline = 0
    rebuildLightCount = 0
    rebuildClimateCount = 0
    secondaryRebuildScheduled = false
    secondaryChunkIndex = 0
    secondaryKeys = []
  }

  /**
   * 提交重建结果到依赖容器。
   *
   * 将本轮重建的在线数 / 灯数 / 空调数 / 电池列表 / 离线列表写回 deps，
   * 并触发 onComplete 或 onSecondaryComplete 回调。
   *
   * @param options.secondaryOnly 是否仅提交二级索引结果（主计数已提前提交）。
   */
  function commitResults({ secondaryOnly = false }: { secondaryOnly?: boolean } = {}) {
    if (!secondaryOnly) {
      deps.onlineCount.value = rebuildOnline
      deps.lightCount.value = rebuildLightCount
      deps.climateCount.value = rebuildClimateCount
    }
    deps.batteryDevices.splice(0, deps.batteryDevices.length, ...rebuildBatteryList)
    deps.offlineDevices.splice(0, deps.offlineDevices.length, ...rebuildOfflineList)
    rebuildDerivedScheduled = false
    if (secondaryOnly) deps.onSecondaryComplete?.()
    else deps.onComplete?.()
  }

  /**
   * 调度二级索引重建（电池 / 离线 / 传感器）。
   *
   * 在主计数就绪后通过 requestIdleCallback 延迟执行，避免阻塞用户交互。
   */
  function scheduleSecondaryRebuild() {
    if (secondaryRebuildScheduled) return
    secondaryRebuildScheduled = true
    rebuildBatteryList = []
    rebuildOfflineList = []
    deps.sensorIndex.clear()
    secondaryChunkIndex = 0
    secondaryKeys = []
    scheduleRic((deadline) => {
      secondaryRebuildScheduled = false
      rebuildSecondaryIndexes(deadline)
    })
  }

  /**
   * 分片重建二级索引。
   *
   * 遍历实体列表，在 idle deadline 允许的范围内处理一个分片；
   * 未完成时继续调度下一片，完成后提交二级索引结果。
   *
   * @param deadline idle 回调截止时间。
   */
  function rebuildSecondaryIndexes(deadline: IdleDeadline) {
    if (!secondaryKeys.length) secondaryKeys = Object.keys(deps.getEntities())
    const rawEntities = deps.getEntities()
    const chunkSize = deps.getChunkSize()
    const endIdx = Math.min(secondaryChunkIndex + chunkSize, secondaryKeys.length)

    while (secondaryChunkIndex < endIdx && deadline.timeRemaining() > 1) {
      const key = secondaryKeys[secondaryChunkIndex]
      secondaryChunkIndex++
      const entityState = rawEntities[key]
      if (!entityState) continue
      const domain = getEntityDomain(key)
      if (entityState.state !== 'unavailable') {
        const bat = entityState.attributes?.battery_level ?? entityState.attributes?.battery
        if (bat !== undefined && bat !== null) {
          const lvl = typeof bat === 'number' ? bat : parseInt(String(bat), 10)
          if (!isNaN(lvl) && lvl <= 30) {
            rebuildBatteryList.push({
              entity_id: key,
              name: getEntityDisplayName(key, entityState),
              level: lvl,
              domain,
            })
          }
        }
      } else {
        rebuildOfflineList.push({
          entity_id: key,
          name: getEntityDisplayName(key, entityState),
          domain,
          last_changed: entityState.last_changed || '',
        })
      }
      if (domain === 'sensor' || domain === 'binary_sensor') {
        const existingIds = deps.sensorIndex.get(domain) || []
        existingIds.push(key)
        deps.sensorIndex.set(domain, existingIds)
      }
    }

    if (secondaryChunkIndex < secondaryKeys.length) {
      scheduleRic(rebuildSecondaryIndexes)
      return
    }
    secondaryChunkIndex = 0
    secondaryKeys = []
    commitResults({ secondaryOnly: true })
  }

  /**
   * 分片处理全量重建。
   *
   * 在 idle deadline 允许的范围内处理一个分片，应用 applyEntityDerivedKey；
   * 未完成时继续调度下一片，完成后提交结果并按需触发二级索引重建。
   *
   * @param deadline idle 回调截止时间。
   */
  function processRebuildChunk(deadline: IdleDeadline) {
    const rawEntities = deps.getEntities()
    const chunkSize = deps.getChunkSize()
    const endIdx = Math.min(rebuildChunkIndex + chunkSize, rebuildKeys.length)
    const deferSecondary = deps.getDeferSecondaryIndexes?.() ?? false
    const acc: EntityDerivedAccumulator = {
      online: rebuildOnline,
      lightCount: rebuildLightCount,
      climateCount: rebuildClimateCount,
      batteryList: rebuildBatteryList,
      offlineList: rebuildOfflineList,
      sensorIndex: deps.sensorIndex,
      domainCounts: deps.domainCounts,
      domainEntityIndex: deps.domainEntityIndex,
      skipSecondary: deferSecondary,
    }

    while (rebuildChunkIndex < endIdx && deadline.timeRemaining() > 1) {
      const key = rebuildKeys[rebuildChunkIndex]
      applyEntityDerivedKey(key, rawEntities[key], acc)
      rebuildChunkIndex++
    }

    rebuildOnline = acc.online
    rebuildLightCount = acc.lightCount
    rebuildClimateCount = acc.climateCount

    if (rebuildChunkIndex < rebuildKeys.length) {
      deps.onProgress?.()
      scheduleRic(processRebuildChunk)
    } else {
      commitResults()
      if (deferSecondary) scheduleSecondaryRebuild()
    }
  }

  /**
   * 立即执行全量重建。
   *
   * 清除 pending patch，重置各项累加器，按实体数量决定同步处理或分片调度。
   */
  function rebuildDerivedData() {
    if (patchDerivedTimer) {
      clearTimeout(patchDerivedTimer)
      patchDerivedTimer = null
    }
    pendingPatches.clear()

    rebuildKeys = Object.keys(deps.getEntities())
    rebuildChunkIndex = 0
    rebuildBatteryList = []
    rebuildOfflineList = []
    rebuildOnline = 0
    rebuildLightCount = 0
    rebuildClimateCount = 0
    if (!(deps.getDeferSecondaryIndexes?.() ?? false)) {
      deps.sensorIndex.clear()
    }
    deps.domainCounts?.clear()
    deps.domainEntityIndex?.clear()

    if (rebuildKeys.length <= deps.getChunkSize()) {
      processRebuildChunk({ timeRemaining: () => 50 })
    } else {
      scheduleRic(processRebuildChunk)
    }
  }

  /**
   * 刷新待处理的增量 patch。
   *
   * 取出 pendingPatches，构建带 batteryById / offlineById Map 的累加器，
   * 逐个应用 remove + apply，最后将列表回写并触发 onComplete。
   */
  function flushPendingPatches() {
    patchDerivedTimer = null
    if (!pendingPatches.size) return

    const patches = pendingPatches
    pendingPatches = new Map<string, EntityDerivedPatch>()

    const acc: EntityDerivedAccumulator = {
      online: deps.onlineCount.value,
      lightCount: deps.lightCount.value,
      climateCount: deps.climateCount.value,
      batteryList: deps.batteryDevices,
      offlineList: deps.offlineDevices,
      batteryById: new Map(deps.batteryDevices.map((batteryDevice) => [batteryDevice.entity_id, batteryDevice])),
      offlineById: new Map(deps.offlineDevices.map((offlineDevice) => [offlineDevice.entity_id, offlineDevice])),
      sensorIndex: deps.sensorIndex,
      domainCounts: deps.domainCounts,
      domainEntityIndex: deps.domainEntityIndex,
    }

    for (const [entityId, { oldEntity, newEntity }] of patches) {
      replaceEntityDerivedKey(entityId, oldEntity, newEntity, acc)
    }

    if (acc.batteryById) {
      deps.batteryDevices.splice(0, deps.batteryDevices.length, ...acc.batteryById.values())
    }
    if (acc.offlineById) {
      deps.offlineDevices.splice(0, deps.offlineDevices.length, ...acc.offlineById.values())
    }

    deps.onlineCount.value = acc.online
    deps.lightCount.value = acc.lightCount
    deps.climateCount.value = acc.climateCount
    deps.onComplete?.()
  }

  /**
   * 批量增量更新派生索引 / 计数（合并 debounce）。
   *
   * 将变更合并到 pendingPatches（同一实体取最早的 oldEntity 与最新的 newEntity），
   * 然后调度 debounce 刷新。避免短时间内大量 WS 事件触发重复重建。
   *
   * @param changes 实体变更数组。
   */
  function patchDerivedChanges(
    changes: Array<{
      entity_id: string
      oldEntity: HaEntityState | null
      newEntity: HaEntityState | null
    }>,
  ) {
    if (!changes?.length) return
    for (let i = 0; i < changes.length; i++) {
      const { entity_id: entityId, oldEntity, newEntity } = changes[i]
      if (!entityId) continue
      const prev = pendingPatches.get(entityId)
      // ``oldEntity === null`` 是**有效**信息（该实体在这一批里首次出现），不能被
      // ``??`` 当成「没有前值」。旧写法在同一个 debounce 窗口内收到
      // ``null→E1``、``E1→E2`` 两条补丁时合并成 ``E1→E2``，于是删了一次从未计入的
      // 旧键、加了一次新键，净增 0 —— 在线数 / 域计数每个这样的实体永久少 1，
      // 而且只在整页重建时才自愈。
      pendingPatches.set(entityId, {
        oldEntity: prev ? prev.oldEntity : oldEntity,
        newEntity,
      })
    }
    schedulePatchDerived()
  }

  /**
   * 调度增量 patch 刷新（debounce）。
   *
   * 根据 getPatchDebounceMs 决定延迟时长；<= 0 时立即刷新。
   */
  function schedulePatchDerived() {
    const debounceMs = deps.getPatchDebounceMs?.() ?? deps.getRebuildDebounceMs?.() ?? 50
    if (debounceMs <= 0) {
      if (patchDerivedTimer) {
        clearTimeout(patchDerivedTimer)
        patchDerivedTimer = null
      }
      flushPendingPatches()
      return
    }
    if (patchDerivedTimer) clearTimeout(patchDerivedTimer)
    const epoch = rebuildEpoch
    patchDerivedTimer = setTimeout(() => {
      if (epoch !== rebuildEpoch) return
      flushPendingPatches()
    }, debounceMs)
  }

  /**
   * 调度全量重建（debounce）。
   *
   * 根据 getRebuildDebounceMs 决定延迟时长；<= 0 时通过 requestAnimationFrame 触发。
   */
  function scheduleRebuildDerived() {
    const debounceMs = deps.getRebuildDebounceMs?.() ?? 80
    if (debounceMs <= 0) {
      if (rebuildDerivedTimer) {
        clearTimeout(rebuildDerivedTimer)
        rebuildDerivedTimer = null
      }
      if (!rebuildDerivedScheduled) {
        rebuildDerivedScheduled = true
        const epoch = rebuildEpoch
        raf(() => {
          if (epoch !== rebuildEpoch) return
          rebuildDerivedScheduled = false
          rebuildDerivedData()
        })
      }
      return
    }
    if (rebuildDerivedTimer) clearTimeout(rebuildDerivedTimer)
    const epoch = rebuildEpoch
    rebuildDerivedTimer = setTimeout(() => {
      if (epoch !== rebuildEpoch) return
      rebuildDerivedTimer = null
      rebuildDerivedScheduled = false
      rebuildDerivedData()
    }, debounceMs)
  }

  /**
   * 获取当前全量重建进度。
   *
   * @returns 包含 index / total / ratio 的进度对象。
   */
  function getRebuildProgress() {
    if (!rebuildKeys.length) return { index: 0, total: 0, ratio: 1 }
    return {
      index: rebuildChunkIndex,
      total: rebuildKeys.length,
      ratio: rebuildChunkIndex / rebuildKeys.length,
    }
  }

  return {
    rebuildDerivedData,
    scheduleRebuildDerived,
    patchDerivedChanges,
    schedulePatchDerived,
    cancelDerivedRebuild,
    getRebuildProgress,
  }
}
