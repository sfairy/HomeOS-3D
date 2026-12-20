import { reactive, ref } from 'vue'
import type { DerivedSnapshotTargets, EntityDerivedDeps, EntityPatch } from '@/kernel/entity'
import {
  bumpDomainEpochs,
  createEntityDerivedRebuilder,
  filterDerivedPatchesForRoute,
  getRouteDerivedDebounceMultiplier,
} from '@/domain/entity/derived'
import {
  applyDerivedSnapshot,
  applyDerivedSnapshotPatch,
  invalidateDerivedWorkerBaseline,
  patchDerivedSnapshotViaWorker,
  rebuildDerivedSnapshotViaWorker,
} from '@/workers/entity-derived-bridge'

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

  /** 通过 Worker 全量重建派生索引；Worker 不可用时回退主线程。 */
  async function rebuildDerivedDataViaWorker(): Promise<void> {
    try {
      const res = await rebuildDerivedSnapshotViaWorker(deps.getEntities(), {
        deferSecondary: deps.getDeferSecondaryIndexes?.() ?? false,
      })
      if (!res) {
        invalidateDerivedWorkerBaseline()
        derivedRebuilder.rebuildDerivedData()
        return
      }
      applyDerivedSnapshot(res.snapshot, snapshotTargets)
      derivedEpoch.value++
      deps.onDerivedComplete?.()
      cachedDomains.value = [...domainCounts.keys()].sort()
    } catch {
      invalidateDerivedWorkerBaseline()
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
    storeRebuildTimer = setTimeout(() => {
      storeRebuildTimer = null
      rebuildDerivedData()
    }, debounceMs)
  }

  /** 清空所有派生索引并失效 Worker 基线。 */
  function resetDerivedIndexes(): void {
    derivedResetEpoch += 1
    onlineCount.value = 0
    lightCount.value = 0
    climateCount.value = 0
    derivedEpoch.value = 0
    sensorIndex.clear()
    domainCounts.clear()
    domainEntityIndex.clear()
    cachedDomains.value = []
    workerPatchQueue.clear()
    invalidateDerivedWorkerBaseline()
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
    try {
      while (workerPatchQueue.size) {
        const batchResetEpoch = derivedResetEpoch
        const batchMap = workerPatchQueue
        workerPatchQueue = new Map()
        const batch = [...batchMap.values()]
        let patch: Awaited<ReturnType<typeof patchDerivedSnapshotViaWorker>> = null
        try {
          patch = await patchDerivedSnapshotViaWorker(batch, {
            deferSecondary: deps.getDeferSecondaryIndexes?.() ?? false,
          })
        } catch {
          patch = null
        }
        // reset 之后旧批次结果不再回写（与原有 epochAtStart 语义一致），并作废 Worker 基线
        if (batchResetEpoch !== derivedResetEpoch) {
          invalidateDerivedWorkerBaseline()
          continue
        }
        if (patch) {
          applyDerivedSnapshotPatch(patch, snapshotTargets)
          derivedEpoch.value++
          deps.onDerivedComplete?.()
          refreshCachedDomains()
        } else {
          invalidateDerivedWorkerBaseline()
          derivedRebuilder.patchDerivedChanges(batch)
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
  function patchDerivedChanges(changes: EntityPatch[]): void {
    bumpDomainEpochs(domainEpochs, changes)
    if (!isDocumentVisible()) return
    const filtered = filterDerivedPatchesForRoute(changes) as EntityPatch[]
    if (!filtered?.length) return

    if (deps.getUseWorkerDerived?.()) {
      enqueueWorkerDerivedPatches(filtered)
      return
    }
    derivedRebuilder.patchDerivedChanges(filtered)
    refreshCachedDomains()
  }

  // 隐藏期间 patchDerivedChanges 被跳过，派生索引会陈旧；恢复可见时经统一防抖调度全量重建，
  // 避免标签页频繁切换 / 浏览器冻结恢复时连续触发多次全量 Worker 克隆。
  onDocumentVisibilityChange((visible) => {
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
    getDomainEpoch: (domain: string) => domainEpochs.get(domain) || 0,
    derivedRebuilder,
    resetDerivedIndexes,
    rebuildDerivedData,
    scheduleRebuildDerived,
    patchDerivedChanges,
  }
}
