/** Derived 索引 Worker 主线程桥：发起 Worker 重建 / 增量 patch，并把结果回写主线程索引。 */
import { wrap, type Remote } from 'comlink'
import type {
  DerivedEntityPatch,
  DerivedEntityProjection,
  DerivedSnapshot,
  DerivedSnapshotPatch,
  DerivedSnapshotTargets,
  DerivedWorkerApi,
  EntitiesMap,
  EntityPatch,
} from '../kernel/entity'
import { projectDerivedEntity } from '../domain/entity/derived'
import { logger } from '../kernel/core/logger'

/** 主线程过滤投影：只把派生计算会消费的字段送进 Worker，避免完整 attributes 大对象跨线程克隆。 */
export function projectDerivedEntities(entities: EntitiesMap): Record<string, DerivedEntityProjection> {
  const projected: Record<string, DerivedEntityProjection> = {}
  for (const entityId of Object.keys(entities)) {
    const projectedEntity = projectDerivedEntity(entities[entityId])
    if (projectedEntity) projected[entityId] = projectedEntity
  }
  return projected
}

/** 主线程过滤投影：将 old/new 实体裁剪为派生 Worker 输入 patch。 */
export function projectDerivedPatches(patches: EntityPatch[]): DerivedEntityPatch[] {
  const projectedPatches: DerivedEntityPatch[] = new Array(patches.length)
  for (let index = 0; index < patches.length; index++) {
    const patch = patches[index]
    projectedPatches[index] = {
      entity_id: patch.entity_id,
      oldEntity: projectDerivedEntity(patch.oldEntity),
      newEntity: projectDerivedEntity(patch.newEntity),
    }
  }
  return projectedPatches
}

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

/** Worker 实例（懒加载，首次成功后复用） */
let worker: Worker | null = null
/** comlink 包装后的 Worker API（暴露 rebuildDerivedSnapshot / patchDerivedSnapshot） */
let workerApi: Remote<DerivedWorkerApi> | null = null
/** Worker 不可用标记：初始化失败或环境不支持时置 true，后续直接回退主线程 */
let workerFailed = false
/** 失败后的重试时刻；避免 dist 重建期间 404 把 derived 索引永久短路到主线程 */
let workerRetryAt = 0
/** 脚本层故障后的重试间隔：足够跨过一次 dist 重建，又不至于让用户等太久 */
const WORKER_RETRY_INTERVAL_MS = 30_000
/** Worker 脚本层故障信号：`new Worker()` 的 error 事件不抛错，靠它让在途调用立刻失败 */
let workerFaultSignal: Promise<never> = new Promise<never>(() => undefined)
let rejectWorkerFault: ((error: Error) => void) | null = null
/** 当前 Worker 事件监听的清理函数；重建 / dispose 时先移除，避免旧实例事件污染新实例 */
let workerListenersCleanup: (() => void) | null = null
/** Worker 实例世代：dispose / 失联后递增，用来丢弃旧实例的迟到结果 */
let workerGeneration = 0
/** 主线程已应用的最新 Worker 基线版本号（失步校验用） */
let appliedEpoch = 0

function clearWorkerListeners(): void {
  workerListenersCleanup?.()
  workerListenersCleanup = null
}

/** 让当前故障信号 reject 并换成新的未决信号，确保在途调用立刻失败且不影响后续重建。 */
function failPendingWorkerCalls(reason: string): void {
  const reject = rejectWorkerFault
  rejectWorkerFault = null
  workerFaultSignal = new Promise<never>(() => undefined)
  workerFaultSignal.catch(() => undefined)
  reject?.(new Error(reason))
}

/** 超时竞速；`Promise.race` 不会取消败者，必须在竞速结束后清掉 `setTimeout` 以免堆泄漏 */
async function raceWithTimeout<T>(task: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      task,
      // 脚本层故障让在途调用立刻失败，避免每批都白等超时
      workerFaultSignal,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs)
      }),
    ])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/** 标记派生 worker 不可用：终止实例、移除监听、登记退避并让在途等待立刻失败 */
function markDerivedWorkerUnusable(reason: string): void {
  workerGeneration += 1
  clearWorkerListeners()
  if (worker) {
    try {
      worker.terminate()
    } catch (terminateError) {
      logger.warn('[实体派生桥] worker 终止失败', terminateError)
    }
  }
  worker = null
  workerApi = null
  workerFailed = true
  workerRetryAt = Date.now() + WORKER_RETRY_INTERVAL_MS
  // 基线作废：新 worker 的 epoch 从 0 开始，沿用旧基线会让第一批 patch 永远 expectedEpoch 失配。
  appliedEpoch = -1
  failPendingWorkerCalls(reason)
}

/** 释放派生 worker（登出 / 断开实时连接 / 整页卸载）；拒绝在途任务、移除监听并重置单例，后续可重新创建 */
export function disposeDerivedWorker(): void {
  workerGeneration += 1
  clearWorkerListeners()
  try {
    worker?.terminate()
  } catch (terminateError) {
    logger.warn('[实体派生桥] worker 终止失败', terminateError)
  }
  worker = null
  workerApi = null
  workerFailed = false
  workerRetryAt = 0
  appliedEpoch = -1
  failPendingWorkerCalls('Derived Worker 已销毁')
}

/** 使主线程侧 Worker 基线失效（-1），下次增量 patch 回退全量重建以免基线分叉 */
export function invalidateDerivedWorkerBaseline(): void {
  appliedEpoch = -1
}

/** 懒加载并复用 entity-derived.worker：环境不支持或初始化失败时标记失败并返回 null，调用方据此回退主线程计算路径。 */
async function ensureDerivedWorker(): Promise<Remote<DerivedWorkerApi> | null> {
  if (workerApi) return workerApi
  if (workerFailed) {
    // 退避未到：直接回退主线程，不再为已知坏掉的 worker 付初始化开销
    if (Date.now() < workerRetryAt) return null
    workerFailed = false
  }
  if (typeof Worker === 'undefined') {
    workerFailed = true
    return null
  }
  try {
    clearWorkerListeners()
    workerFaultSignal = new Promise<never>((_, reject) => {
      rejectWorkerFault = reject
    })
    // 无人等待时 fault 也会 reject，先兜住避免 unhandled rejection
    workerFaultSignal.catch(() => undefined)
    workerGeneration += 1
    const generation = workerGeneration
    const created = new Worker(new URL('./entity-derived.worker', import.meta.url), {
      type: 'module',
    })
    // 先登记实例再挂监听：脚本 404 时 error 事件可能在下一 tick 就到达，markDerivedWorkerUnusable 需要能 terminate 到这个实例
    worker = created
    const onError = (event: Event) => {
      if (generation !== workerGeneration) return
      markDerivedWorkerUnusable(
        (event as ErrorEvent).message || 'Derived Worker 脚本加载失败（多为 dist 重建后旧 hash 被删除，刷新页面即可）',
      )
    }
    const onMessageError = () => {
      if (generation !== workerGeneration) return
      markDerivedWorkerUnusable('Derived Worker 消息无法反序列化（回传值含不可克隆结构）')
    }
    created.addEventListener('error', onError)
    created.addEventListener('messageerror', onMessageError)
    workerListenersCleanup = () => {
      created.removeEventListener('error', onError)
      created.removeEventListener('messageerror', onMessageError)
    }
    workerApi = wrap<DerivedWorkerApi>(created)
    return workerApi
  } catch (err) {
    workerFailed = true
    workerRetryAt = Date.now() + WORKER_RETRY_INTERVAL_MS
    logger.warn('[实体派生桥] worker 初始化失败,回退主线程,稍后自动重试', err)
    return null
  }
}

/** 走 Worker 全量重建 derived 索引：带超时竞速，成功后同步主线程基线版本号。Worker 不可用 / 超时 / 异常时返回 null，调用方应回退主线程重建。 */
export async function rebuildDerivedSnapshotViaWorker(
  entities: EntitiesMap,
  opts: { deferSecondary?: boolean } = {},
  timeoutMs = 500,
): Promise<{ epoch: number; snapshot: DerivedSnapshot } | null> {
  const api = await ensureDerivedWorker()
  if (!api?.rebuildDerivedSnapshot) return null
  const generation = workerGeneration
  try {
    const res = await raceWithTimeout(
      api.rebuildDerivedSnapshot(projectDerivedEntities(entities), opts),
      timeoutMs,
      'Worker 超时',
    )
    if (generation !== workerGeneration) return null
    // 重建成功即建立新基线，主线程记录已应用版本
    appliedEpoch = res.epoch
    return res
  } catch (err) {
    logger.warn('[实体派生桥] worker 重建失败', err)
    return null
  }
}

/** 走 Worker 增量 patch derived 索引：传入当前主线程基线版本号失步校验，带超时竞速；返回 null（失步 / 超时 / 异常）时调用方应回退全量重建。 */
export async function patchDerivedSnapshotViaWorker(
  patches: EntityPatch[],
  opts: { deferSecondary?: boolean } = {},
  timeoutMs = 400,
): Promise<DerivedSnapshotPatch | null> {
  const api = await ensureDerivedWorker()
  if (!api?.patchDerivedSnapshot) return null
  const generation = workerGeneration
  // 保持同一个 Promise 引用：超时后仍要能拿到「迟到结果」里的 epoch。
  let task: Promise<DerivedSnapshotPatch | null> | null = null
  try {
    // 投影与 RPC 调用都放进 try：同步抛错（如异常实体字段）也必须回退主线程，而不是把异常抛给调用方。
    task = api.patchDerivedSnapshot(projectDerivedPatches(patches), {
      deferSecondary: opts.deferSecondary ?? false,
      expectedEpoch: appliedEpoch,
    })
    const patch = await raceWithTimeout(task, timeoutMs, 'Worker 补丁超时')
    if (generation !== workerGeneration) return null
    if (patch) appliedEpoch = patch.epoch
    return patch
  } catch (err) {
    logger.warn('[实体派生桥] worker 补丁失败', err)
    // 迟到结果返回时把基线补回来：否则 Worker 递增了 epoch 而主线程置 -1，后续永远失配。只在 appliedEpoch === -1 时采纳，避免覆盖更晚的全量重建。
    if (task) {
      const pendingTask = task
      void pendingTask.then(
        (latePatch) => {
          if (generation !== workerGeneration) return
          if (latePatch && appliedEpoch === -1) appliedEpoch = latePatch.epoch
        },
        () => {
          /* 真的失败了：保持原样，调用方已经回退主线程 patch */
        },
      )
    }
    return null
  }
}
