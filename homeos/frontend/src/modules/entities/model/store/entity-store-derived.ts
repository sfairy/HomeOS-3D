import { reactive, ref } from 'vue'
import { getEntityDomain } from '@homeos/shared/entity'
import type { DerivedSnapshotTargets, EntityDerivedDeps, EntityPatch } from '@/modules/entities/model/entity'
import {
  bumpDomainEpochs,
  createEntityDerivedRebuilder,
  filterDerivedPatchesForRoute,
  getRouteDerivedDebounceMultiplier,
} from '@/modules/entities/model/derived'
import { isEntityMembershipChange } from '@/modules/entities/model/derived-route'
import { applyDerivedSnapshot, applyDerivedSnapshotPatch } from '@/modules/entities/model/derived-snapshot-apply'
import { getDerivedWorkerPort } from '@/modules/entities/model/worker-ports'

export interface EntityCachePersistBridge {
  cancelPersistCacheTimer: () => void
  persistEntityCacheNow: () => Promise<void>
  /**
   * 删除上一个账号写下的实体缓存分片（登出 / 账号切换）。
   *
   * 必须由 cacheHelpers 提供「最近一次真写过的那份 key」：走到登出回调时 auth 已被清空，
   * 用当前 key 算出来的是 ``anonymous|…``，等于什么都没清。
   */
  clearPersistedEntityCacheForLogout: () => Promise<boolean>
}

export interface EntityInitLoadReadyBridge {
  markEntityLoadReady: () => void
}

/* ------------------------------------------------------------------
 * createStoreDerivedState
 * ------------------------------------------------------------------ */

function isDocumentVisible(): boolean {
  if (typeof document === 'undefined') return true
  return document.visibilityState !== 'hidden'
}

function onDocumentVisibilityChange(handler: (visible: boolean) => void): () => void {
  if (typeof document === 'undefined') return () => {}
  const fn = () => handler(isDocumentVisible())
  document.addEventListener('visibilitychange', fn)
  return () => document.removeEventListener('visibilitychange', fn)
}

/** 创建派生索引状态与重建/patch API。 */
export function createStoreDerivedState(deps: EntityDerivedDeps) {
  const derivedEpoch = ref(0)
  let derivedResetEpoch = 0
  const cachedDomains = ref<string[]>([])
  const onlineCount = ref(0)
  const lightCount = ref(0)
  const climateCount = ref(0)
  const sensorIndex = new Map<string, string[]>()
  const domainCounts = new Map<string, number>()
  const domainEntityIndex = new Map<string, Set<string>>()
  const domainEpochs = reactive(new Map<string, number>())
  const domainMembershipEpochs = reactive(new Map<string, number>())
  /** 任意域发生实体增删时递增；全量重建/重置后也会递增，供跨域视图兜底刷新。 */
  const membershipEpoch = ref(0)

  function bumpMembershipForDomains(domains: Iterable<string>): void {
    let changed = false
    for (const domain of domains) {
      domainMembershipEpochs.set(domain, (domainMembershipEpochs.get(domain) || 0) + 1)
      changed = true
    }
    if (changed) membershipEpoch.value++
  }

  /**
   * 全量重建完成后同步域纪元。
   * 重建会批量替换/补齐 domainEntityIndex，必须让按域/按成员订阅的视图重新读取；
   * 但只递增一次，不会让每个实体都触发一遍。
   */
  function bumpEpochsAfterDerivedRebuild(): void {
    for (const domain of domainCounts.keys()) {
      domainEpochs.set(domain, (domainEpochs.get(domain) || 0) + 1)
      domainMembershipEpochs.set(domain, (domainMembershipEpochs.get(domain) || 0) + 1)
    }
    if (domainCounts.size) membershipEpoch.value++
  }

  const derivedRebuilder = createEntityDerivedRebuilder({
    getEntities: deps.getEntities,
    getChunkSize: deps.getChunkSize,
    getRebuildDebounceMs: () => {
      const base = deps.getRebuildDebounceMs?.() ?? 80
      return Math.round(base * getRouteDerivedDebounceMultiplier())
    },
    getPatchDebounceMs: () => {
      const base = deps.getPatchDebounceMs?.() ?? deps.getRebuildDebounceMs?.() ?? 50
      return Math.round(base * getRouteDerivedDebounceMultiplier())
    },
    getDeferSecondaryIndexes: deps.getDeferSecondaryIndexes,
    batteryDevices: deps.batteryDevices,
    offlineDevices: deps.offlineDevices,
    onlineCount,
    lightCount,
    climateCount,
    sensorIndex,
    domainCounts,
    domainEntityIndex,
    onProgress: deps.onProgress,
    onComplete: () => {
      derivedEpoch.value++
      bumpEpochsAfterDerivedRebuild()
      deps.onDerivedComplete?.()
      cachedDomains.value = [...domainCounts.keys()].sort()
    },
    onSecondaryComplete: () => {
      derivedEpoch.value++
      deps.onSecondaryComplete?.()
    },
  })

  const snapshotTargets: DerivedSnapshotTargets = {
    onlineCount,
    lightCount,
    climateCount,
    sensorIndex,
    domainCounts,
    domainEntityIndex,
    batteryDevices: deps.batteryDevices,
    offlineDevices: deps.offlineDevices,
  }

  // Worker patch 主线程串行队列：同一时刻只允许一个 patch 在途，期间新到的 patches 合并到下一批。
  let workerPatchQueue = new Map<string, EntityPatch>()
  let workerPatchDrainScheduled = false
  let workerPatchInFlight = false

  /** 通过 Worker 全量重建派生索引；Worker 不可用 / 未注册时回退主线程。 */
  async function rebuildDerivedDataViaWorker(): Promise<void> {
    const port = getDerivedWorkerPort()
    if (!port) {
      derivedRebuilder.rebuildDerivedData()
      return
    }
    const epoch = derivedResetEpoch
    try {
      const res = await port.rebuildDerivedSnapshot(deps.getEntities(), {
        deferSecondary: deps.getDeferSecondaryIndexes?.() ?? false,
      })
      if (epoch !== derivedResetEpoch) {
        port.invalidateBaseline()
        return
      }
      if (!res) {
        port.invalidateBaseline()
        derivedRebuilder.rebuildDerivedData()
        return
      }
      applyDerivedSnapshot(res.snapshot, snapshotTargets)
      derivedEpoch.value++
      bumpEpochsAfterDerivedRebuild()
      deps.onDerivedComplete?.()
      cachedDomains.value = [...domainCounts.keys()].sort()
    } catch {
      port.invalidateBaseline()
      if (epoch !== derivedResetEpoch) return
      derivedRebuilder.rebuildDerivedData()
    }
  }

  /** 全量重建派生索引（自动选择 Worker / 主线程路径）。 */
  function rebuildDerivedData(): void {
    if (deps.getUseWorkerDerived?.()) {
      void rebuildDerivedDataViaWorker()
      return
    }
    derivedRebuilder.rebuildDerivedData()
  }

  let storeRebuildTimer: ReturnType<typeof setTimeout> | null = null
  function scheduleRebuildDerived(): void {
    const debounceMs = Math.round((deps.getRebuildDebounceMs?.() ?? 80) * getRouteDerivedDebounceMultiplier())
    if (storeRebuildTimer) clearTimeout(storeRebuildTimer)
    const epoch = derivedResetEpoch
    storeRebuildTimer = setTimeout(() => {
      storeRebuildTimer = null
      if (epoch !== derivedResetEpoch) return
      rebuildDerivedData()
    }, debounceMs)
  }

  /** 清空所有派生索引并失效 Worker 基线。 */
  function resetDerivedIndexes(): void {
    derivedResetEpoch += 1
    if (storeRebuildTimer) {
      clearTimeout(storeRebuildTimer)
      storeRebuildTimer = null
    }
    // 取消派生重建器内所有待执行的定时器 / idle 分块 / pending patch；旧回调按 epoch 失效。
    derivedRebuilder.cancelDerivedRebuild()
    onlineCount.value = 0
    lightCount.value = 0
    climateCount.value = 0
    derivedEpoch.value = 0
    membershipEpoch.value = 0
    sensorIndex.clear()
    domainCounts.clear()
    domainEntityIndex.clear()
    domainEpochs.clear()
    domainMembershipEpochs.clear()
    cachedDomains.value = []
    workerPatchQueue.clear()
    getDerivedWorkerPort()?.invalidateBaseline()
  }

  function sameDomainList(left: readonly string[], right: readonly string[]): boolean {
    if (left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false
    return true
  }

  function refreshCachedDomains(): void {
    const nextDomains = [...domainCounts.keys()].sort()
    // 域集合远小于实体数，但它是「每个 WS 批次都会写一次」的响应式值：
    // 内容没变还赋一个新数组，会让所有读 domains 的页面（设置页 / 事件筛选）整块重算。
    if (sameDomainList(nextDomains, cachedDomains.value)) return
    cachedDomains.value = nextDomains
  }

  function scheduleWorkerPatchDrain(): void {
    if (workerPatchInFlight || workerPatchDrainScheduled || !workerPatchQueue.size) return
    workerPatchDrainScheduled = true
    Promise.resolve().then(() => {
      workerPatchDrainScheduled = false
      void drainWorkerDerivedPatches()
    })
  }

  function enqueueWorkerDerivedPatches(patches: EntityPatch[]): void {
    for (let index = 0; index < patches.length; index++) {
      const patch = patches[index]
      if (!patch?.entity_id) continue
      const previous = workerPatchQueue.get(patch.entity_id)
      workerPatchQueue.set(patch.entity_id, {
        entity_id: patch.entity_id,
        // 同批合并保留最早旧值与最新新值；oldEntity === null 是有效信息（首次出现），不能用 ??
        oldEntity: previous ? previous.oldEntity : patch.oldEntity,
        newEntity: patch.newEntity,
      })
    }
    scheduleWorkerPatchDrain()
  }

  async function drainWorkerDerivedPatches(): Promise<void> {
    if (workerPatchInFlight) return
    workerPatchInFlight = true
    const port = getDerivedWorkerPort()
    try {
      while (workerPatchQueue.size) {
        const batchResetEpoch = derivedResetEpoch
        const batchMap = workerPatchQueue
        workerPatchQueue = new Map()
        const batch = [...batchMap.values()]
        let patch: Awaited<
          ReturnType<NonNullable<ReturnType<typeof getDerivedWorkerPort>>['patchDerivedSnapshot']>
        > | null = null
        try {
          patch = port
            ? await port.patchDerivedSnapshot(batch, {
                deferSecondary: deps.getDeferSecondaryIndexes?.() ?? false,
              })
            : null
        } catch {
          patch = null
        }
        // reset 之后旧批次结果不再回写（与原有 epochAtStart 语义一致），并作废 Worker 基线
        if (batchResetEpoch !== derivedResetEpoch) {
          port?.invalidateBaseline()
          continue
        }
        if (patch) {
          applyDerivedSnapshotPatch(patch, snapshotTargets)
          derivedEpoch.value++
          bumpMembershipForDomains(membershipDomainsOf(batch))
          deps.onDerivedComplete?.()
          refreshCachedDomains()
        } else {
          port?.invalidateBaseline()
          derivedRebuilder.patchDerivedChanges(batch)
          bumpMembershipForDomains(membershipDomainsOf(batch))
          refreshCachedDomains()
        }
      }
    } finally {
      workerPatchInFlight = false
      if (workerPatchQueue.size && !workerPatchDrainScheduled) scheduleWorkerPatchDrain()
    }
  }

  /**
   * 增量应用 WS 推送的状态变更到派生索引。
   * - 域 epoch 始终递增（含被跳过派生重建的 sensor 等），供 UI 按域订阅
   * - 离屏时跳过 patch（恢复可见时由 visibility 监听触发全量重建）
   * - 经路由级过滤后调用 Worker patch（首选）或主线程 patch
   */
  function membershipDomainsOf(changes: EntityPatch[]): string[] {
    const domains = new Set<string>()
    for (const change of changes) {
      const id = change?.entity_id
      if (!id) continue
      if (isEntityMembershipChange(change)) domains.add(getEntityDomain(id))
    }
    return [...domains]
  }

  function patchDerivedChanges(changes: EntityPatch[]): void {
    const membershipChanged = bumpDomainEpochs(domainEpochs, changes, domainMembershipEpochs)
    if (membershipChanged) membershipEpoch.value++
    if (!isDocumentVisible()) return
    const filtered = filterDerivedPatchesForRoute(changes) as EntityPatch[]
    if (!filtered?.length) return

    if (deps.getUseWorkerDerived?.() && getDerivedWorkerPort()) {
      enqueueWorkerDerivedPatches(filtered)
      return
    }
    derivedRebuilder.patchDerivedChanges(filtered)
    refreshCachedDomains()
  }

  // 隐藏期间 patchDerivedChanges 被跳过，派生索引会陈旧；恢复可见时经统一防抖调度全量重建，
  // 避免标签页频繁切换 / 浏览器冻结恢复时连续触发多次全量 Worker 克隆。
  // store 为应用级单例：监听器与 store 同寿命（仅在 SSR / 测试无 document 时为空函数），
  // reset 时通过 derivedResetEpoch + storeRebuildTimer 清理使旧调度失效；若未来 store 可销毁，
  // 可调用返回的 disposeDerivedVisibility 显式解绑。
  const disposeDerivedVisibility = onDocumentVisibilityChange((visible) => {
    if (visible) scheduleRebuildDerived()
  })

  return {
    derivedEpoch,
    cachedDomains,
    onlineCount,
    lightCount,
    climateCount,
    sensorIndex,
    domainCounts,
    domainEntityIndex,
    domainEpochs,
    domainMembershipEpochs,
    membershipEpoch,
    getDomainEpoch: (domain: string) => domainEpochs.get(domain) || 0,
    getDomainMembershipEpoch: (domain: string) => domainMembershipEpochs.get(domain) || 0,
    derivedRebuilder,
    resetDerivedIndexes,
    disposeDerivedVisibility,
    rebuildDerivedData,
    scheduleRebuildDerived,
    patchDerivedChanges,
  }
}
