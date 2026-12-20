import type {
  DerivedBatteryEntry,
  DerivedEntityProjection,
  DerivedOfflineEntry,
  DerivedSnapshot,
  EntitiesMap,
  HaEntityState,
  HaEntityView,
} from '../../kernel/entity'
import { getEntityDomain } from '@homeos/shared/entity'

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

/**
 * 将完整 HA 实体裁剪为派生索引实际消费的紧凑投影。
 * 派生计算只读 state / last_changed 与 attributes 中的 friendly_name / battery_level / battery，
 * 过滤掉其余大属性对象后再送进 Worker，避免每次状态推送重复克隆整份 attributes。
 */
export function projectDerivedEntity(
  entity: HaEntityState | DerivedEntityProjection | null | undefined,
): DerivedEntityProjection | null {
  if (!entity) return null
  const sourceAttributes = entity.attributes
  let projectedAttributes: Record<string, unknown> | undefined
  if (sourceAttributes) {
    const friendlyName = sourceAttributes.friendly_name,
      batteryLevel = sourceAttributes.battery_level,
      battery = sourceAttributes.battery
    if (friendlyName !== undefined || batteryLevel !== undefined || battery !== undefined) {
      projectedAttributes = {}
      if (friendlyName !== undefined) projectedAttributes.friendly_name = friendlyName
      if (batteryLevel !== undefined) projectedAttributes.battery_level = batteryLevel
      if (battery !== undefined) projectedAttributes.battery = battery
    }
  }
  return projectedAttributes
    ? { state: entity.state, last_changed: entity.last_changed, attributes: projectedAttributes }
    : { state: entity.state, last_changed: entity.last_changed }
}

/**
 * 判断实体是否配置了 HA friendly_name 属性。
 *
 * @param entity 实体状态。
 * @returns 存在 friendly_name 返回 true，否则返回 false。
 */
export function hasEntityFriendlyName(entity: HaEntityView | null | undefined): boolean {
  // check-restricted-syntax-ignore: 规范实现本身
  return Boolean(entity?.attributes?.friendly_name)
}

/**
 * 折叠「整段重复」的展示名（如 HA friendly_name 写成「HUAWEI Mate X5 HUAWEI Mate X5」）。
 * 仅处理对半完全相同的情况，避免误伤正常长短语。
 */
function collapseRepeatedDisplayName(name: string): string {
  const trimmedName = String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
  if (!trimmedName) return ''
  const parts = trimmedName.split(' ')
  if (parts.length < 2 || parts.length % 2 !== 0) return trimmedName
  const half = parts.length / 2
  const firstHalf = parts.slice(0, half).join(' ')
  const secondHalf = parts.slice(half).join(' ')
  return firstHalf && firstHalf === secondHalf ? firstHalf : trimmedName
}

/**
 * 获取实体展示名：优先 friendly_name，否则取 entity_id 的后缀（domain 之后部分）。
 *
 * @param entityId 实体 ID。
 * @param entity 实体状态。
 * @returns 展示名；entityId 为空时返回空字符串。
 */
export function getEntityDisplayName(entityId: string, entity: HaEntityView | null | undefined): string {
  if (!entityId) return ''
  // check-restricted-syntax-ignore: 规范实现本身
  const raw = entity?.attributes?.friendly_name || entityId.split('.')[1] || entityId
  return collapseRepeatedDisplayName(String(raw))
}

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

const SECURITY_DOMAINS = new Set(['binary_sensor', 'camera', 'lock', 'alarm_control_panel', 'device_tracker', 'cover'])

/**
 * Dashboard 路由下跳过派生 patch 的低优先级域。
 *
 * 这些域的变更不影响 Dashboard 热点展示，跳过可减少无效重建。
 */
const DASHBOARD_SKIP_DERIVED_DOMAINS = new Set([
  'sensor',
  'binary_sensor',
  'update',
  'device_tracker',
  'event',
  'image',
])

/** 派生 patch 引用：仅包含 entity_id。 */
interface DerivedPatchRef {
  entity_id: string
}

let activeRoutePath = '/'

/**
 * 设置当前激活的路由路径，供后续 debounce 倍率与 patch 过滤使用。
 *
 * @param path 路由路径。
 */
export function setDerivedRoutePath(path: string): void {
  activeRoutePath = path || '/'
}

/**
 * 根据路由路径返回派生 patch 的 debounce 倍率。
 *
 * - Dashboard（/）与 embed：1.0（默认）。
 * - 安全页面（/security）：1.2（略增延迟，安全事件优先级高但仍需节流）。
 * - 设置页面（/settings）：1.5（更高延迟，设置页不依赖实时派生）。
 * - 其他页面：1.3。
 *
 * @param path 路由路径，默认使用 activeRoutePath。
 * @returns debounce 倍率。
 */
export function getRouteDerivedDebounceMultiplier(path: string = activeRoutePath): number {
  if (!path || path === '/' || path.startsWith('/embed')) return 1
  if (path.startsWith('/security')) return 1.2
  if (path.startsWith('/settings')) return 1.5
  return 1.3
}

/**
 * 判断单个实体的派生 patch 在当前路由下是否相关。
 *
 * - Dashboard / 设置 / embed：全部相关。
 * - 安全页面：仅安全相关域相关。
 * - 其他：全部相关。
 *
 * @param entityId 实体 ID。
 * @param path 路由路径，默认使用 activeRoutePath。
 * @returns 相关返回 true，否则返回 false。
 */
function isDerivedPatchRelevant(entityId: string, path: string = activeRoutePath): boolean {
  if (!path || path === '/' || path.startsWith('/settings') || path.startsWith('/embed')) {
    return true
  }
  if (path.startsWith('/security')) {
    const domain = getEntityDomain(entityId)
    return SECURITY_DOMAINS.has(domain)
  }
  return true
}

/**
 * 按路由过滤派生 patch 列表。
 *
 * - Dashboard / embed：跳过低优先级域。
 * - 设置：保留全部。
 * - 安全：仅保留安全相关域。
 * - 其他：保留全部。
 *
 * @param changes 派生 patch 引用数组。
 * @param path 路由路径，默认使用 activeRoutePath。
 * @returns 过滤后的数组；输入为空时原样返回。
 */
export function filterDerivedPatchesForRoute(
  changes: DerivedPatchRef[],
  path: string = activeRoutePath,
): DerivedPatchRef[] {
  if (!changes?.length) return changes
  if (path === '/' || path.startsWith('/embed')) {
    return changes.filter((c) => {
      if (!c?.entity_id) return false
      const domain = getEntityDomain(c.entity_id)
      return !DASHBOARD_SKIP_DERIVED_DOMAINS.has(domain)
    })
  }
  if (!path || path.startsWith('/settings')) return changes
  if (path.startsWith('/security')) {
    return changes.filter((c) => c?.entity_id && isDerivedPatchRelevant(c.entity_id, path))
  }
  return changes
}

/**
 * 递增变更涉及域的纪元值。
 *
 * 用于派生分片的失效判定：纪元变化时说明该域有增量变更，
 * 依赖该域派生数据的视图需要重新计算。
 *
 * @param domainEpochs 域纪元 Map（会被原地修改）。
 * @param changes 派生 patch 引用数组。
 */
export function bumpDomainEpochs(domainEpochs: Map<string, number>, changes: DerivedPatchRef[]): void {
  if (!changes?.length) return
  for (let i = 0; i < changes.length; i++) {
    const id = changes[i]?.entity_id
    if (!id) continue
    const domain = getEntityDomain(id)
    domainEpochs.set(domain, (domainEpochs.get(domain) || 0) + 1)
  }
}

/** collectIndexedEntityIds 的选项。 */
interface CollectIndexedEntityIdsOptions {
  domain?: string
  groupDomainSet?: Set<string> | null
}

/**
 * 将 domainEntityIndex 中的值（string[] 或 Set<string>）统一转为数组。
 *
 * @param value 域索引中的值。
 * @returns 实体 ID 数组；value 为空时返回空数组。
 */
export function domainIndexToArray(value: string[] | Set<string> | null | undefined): string[] {
  if (!value) return []
  return Array.isArray(value) ? value : [...value]
}

/**
 * 按域 / 分组从 domainEntityIndex 收集候选 entity_id（避免全表扫描）。
 *
 * - 指定 domain：返回该域的实体 ID 数组。
 * - 指定 groupDomainSet：返回集合中所有域的实体 ID 合并数组。
 * - 未指定：返回全部域的实体 ID 合并数组。
 *
 * @param domainEntityIndex 域到实体 ID 集合的映射表。
 * @param options 收集选项。
 * @returns 实体 ID 数组；索引为空时返回 null。
 */
export function collectIndexedEntityIds(
  domainEntityIndex: Map<string, string[] | Set<string>> | null | undefined,
  { domain = 'all', groupDomainSet = null }: CollectIndexedEntityIdsOptions = {},
): string[] | null {
  if (!domainEntityIndex?.size) return null
  if (domain !== 'all') {
    return domainIndexToArray(domainEntityIndex.get(domain))
  }
  if (groupDomainSet?.size) {
    const ids: string[] = []
    for (const d of groupDomainSet) {
      const list = domainIndexToArray(domainEntityIndex.get(d))
      if (list.length) ids.push(...list)
    }
    return ids
  }
  const ids: string[] = []
  for (const list of domainEntityIndex.values()) {
    const arr = domainIndexToArray(list)
    if (arr.length) ids.push(...arr)
  }
  return ids
}
