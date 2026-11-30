/** Derived 索引 Worker 主线程桥：发起 Worker 重建 / 增量 patch，并把结果回写主线程索引。 */
import type { Remote } from 'comlink'
import type {
  DerivedSnapshot,
  DerivedSnapshotPatch,
  DerivedSnapshotTargets,
  DerivedWorkerApi,
  EntitiesMap,
  EntityPatch,
} from '@/kernel/entity'
import { logger } from '@/kernel/core/logger'

/**
 * 将 Worker 重建快照全量写回主线程 derived 索引：
 * 覆盖在线 / 灯光 / 气候计数、电池与离线列表、传感器索引、域计数与域实体索引。
 */
export function applyDerivedSnapshot(snapshot: DerivedSnapshot, targets: DerivedSnapshotTargets): void {
  if (!snapshot || !targets) return

  targets.onlineCount.value = snapshot.online ?? 0
  targets.lightCount.value = snapshot.lightCount ?? 0
  targets.climateCount.value = snapshot.climateCount ?? 0

  targets.batteryDevices.splice(0, targets.batteryDevices.length, ...(snapshot.batteryList || []))
  targets.offlineDevices.splice(0, targets.offlineDevices.length, ...(snapshot.offlineList || []))

  targets.sensorIndex.clear()
  for (const [k, v] of Object.entries(snapshot.sensorIndex || {})) {
    targets.sensorIndex.set(k, Array.isArray(v) ? v : [])
  }

  targets.domainCounts.clear()
  for (const [k, v] of Object.entries(snapshot.domainCounts || {})) {
    targets.domainCounts.set(k, v)
  }

  targets.domainEntityIndex.clear()
  for (const [k, v] of Object.entries(snapshot.domainEntityIndex || {})) {
    targets.domainEntityIndex.set(k, new Set(Array.isArray(v) ? v : []))
  }
}

/**
 * 将 Worker 增量 patch 应用到主线程 derived 索引（仅更新受影响域/实体，其余保持不变）。
 * 与 applyDerivedSnapshot 的全量重建相对，patch 路径避免 O(n) 的 clear + 全量 set。
 */
export function applyDerivedSnapshotPatch(patch: DerivedSnapshotPatch, targets: DerivedSnapshotTargets): void {
  if (!patch || !targets) return

  targets.onlineCount.value = patch.counts.online
  targets.lightCount.value = patch.counts.lightCount
  targets.climateCount.value = patch.counts.climateCount

  // 域计数：仅更新受影响域，计数归零时移除该域
  for (const [domain, count] of Object.entries(patch.domainCounts)) {
    if (count > 0) targets.domainCounts.set(domain, count)
    else targets.domainCounts.delete(domain)
  }

  // 域实体索引：仅更新受影响域，实体清空时移除该域
  for (const [domain, ids] of Object.entries(patch.domainEntityIndex)) {
    if (ids.length) targets.domainEntityIndex.set(domain, new Set(ids))
    else targets.domainEntityIndex.delete(domain)
  }

  // 传感器索引：仅更新受影响 sensor 域
  for (const [domain, ids] of Object.entries(patch.sensorIndex)) {
    if (ids.length) targets.sensorIndex.set(domain, ids)
    else targets.sensorIndex.delete(domain)
  }

  // 电池 / 离线列表：按增量增删维护，避免整体重建
  const batteryTarget = targets.batteryDevices
  for (const id of patch.batteryRemoved) {
    const idx = batteryTarget.findIndex((x) => x.entity_id === id)
    if (idx >= 0) batteryTarget.splice(idx, 1)
  }
  batteryTarget.push(...patch.batteryAdded)

  const offlineTarget = targets.offlineDevices
  for (const id of patch.offlineRemoved) {
    const idx = offlineTarget.findIndex((x) => x.entity_id === id)
    if (idx >= 0) offlineTarget.splice(idx, 1)
  }
  offlineTarget.push(...patch.offlineAdded)
}

/** Worker 实例（懒加载，首次成功后复用） */
let worker: Worker | null = null
/** comlink 包装后的 Worker API（暴露 rebuildDerivedSnapshot / patchDerivedSnapshot） */
let workerApi: Remote<DerivedWorkerApi> | null = null
/** Worker 不可用标记：初始化失败或环境不支持时置 true，后续直接回退主线程 */
let workerFailed = false
/**
 * 失败后的重试时刻。
 *
 * 只置 ``workerFailed`` 不加退避会把这个标记变成永久短路：dist 重建期间旧 hash 的
 * worker 脚本 404 一次，整页生命周期内派生索引就永远跑在主线程上（而主线程重建
 * 正是这个 worker 想避免的开销）。退避让「刷新页面」之外的场景也能自愈。
 */
let workerRetryAt = 0
/** 脚本层故障后的重试间隔：足够跨过一次 dist 重建，又不至于让用户等太久 */
const WORKER_RETRY_INTERVAL_MS = 30_000
/**
 * Worker 脚本层故障信号。
 *
 * ``new Worker()`` 在脚本 404 / MIME 不对时**不会抛错**，只在之后异步触发 ``error``
 * 事件。没有这个信号时，在途的 comlink 调用永远不 settle，只能靠 400–500ms 的
 * 超时兜底 —— 每批都白等一次，且 worker 再也不会恢复。
 */
let workerFaultSignal: Promise<never> = new Promise<never>(() => undefined)
let rejectWorkerFault: ((error: Error) => void) | null = null
/** 主线程已应用的最新 Worker 基线版本号（失步校验用） */
let appliedEpoch = 0

/**
 * 超时竞速：`setTimeout` 必须在竞速结束后清掉。
 *
 * `Promise.race` 不会取消败者 —— 每次重建 / 补丁都会留下一个 400–500ms 的定时器，
 * 连同闭包一起挂在宿主上。WS 突发时（派生刷新按 80ms 去抖）会同时存在几十上百个，
 * 在堆快照里表现为持续的 GC 压力，而它们永远不会做任何有用的事。
 */
async function raceWithTimeout<T>(task: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      task,
      // 脚本层故障（error / messageerror）让在途调用**立刻**失败，而不是干等超时：
      // 没有这一条时，worker 已死但 comlink 的 promise 永不 settle，每批都要白付
      // 400–500ms，用户感知为「派生数据总是慢一拍」。
      workerFaultSignal,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs)
      }),
    ])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

/**
 * 标记派生 worker 不可用：终止实例、清掉 API、登记退避并让在途等待立刻失败。
 *
 * 与兄弟实现 ``entity-ws-ingest-bridge`` 同口径 —— 那条路径早就处理了，这里漏了。
 */
function markDerivedWorkerUnusable(reason: string): void {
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
  rejectWorkerFault?.(new Error(reason))
}

/**
 * 释放派生 worker（登出 / 断开实时连接 / 整页卸载）。
 *
 * 三个模块级单例必须在这里重置：否则一次初始化失败会让 `workerFailed` 永久短路，整套
 * 派生索引退回主线程计算；成功创建的 worker 也会在登出后继续存活、持有上一份数据集。
 */
export function disposeDerivedWorker(): void {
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
}

/**
 * 使主线程侧 Worker 基线失效（-1）。
 * 主线程索引被非 Worker 路径（主线程重建器 / 重置）直接修改后调用，
 * 强制下一次增量 patch 返回 null 并回退全量重建，避免基线分叉。
 */
export function invalidateDerivedWorkerBaseline(): void {
  appliedEpoch = -1
}

/**
 * 懒加载并复用 entity-derived.worker：环境不支持或初始化失败时标记失败并返回 null，
 * 调用方据此回退主线程计算路径。
 */
async function ensureDerivedWorker(): Promise<Remote<DerivedWorkerApi> | null> {
  if (workerApi) return workerApi
  if (workerFailed) {
    // 退避未到：直接回退主线程，不再为「已知坏掉」的 worker 付一次初始化/超时。
    if (Date.now() < workerRetryAt) return null
    workerFailed = false
  }
  if (typeof Worker === 'undefined') {
    workerFailed = true
    return null
  }
  try {
    const { wrap } = await import('comlink')
    workerFaultSignal = new Promise<never>((_, reject) => {
      rejectWorkerFault = reject
    })
    // 无人等待时 fault 也会 reject（故障可能发生在两批之间），先兜住避免 unhandled rejection
    workerFaultSignal.catch(() => undefined)
    const created = new Worker(new URL('./entity-derived.worker', import.meta.url), {
      type: 'module',
    })
    // 先登记实例再挂监听：脚本 404 时 error 事件可能在下一 tick 就到达，
    // markDerivedWorkerUnusable 需要能 terminate 到这个实例
    worker = created
    created.addEventListener('error', (event) => {
      markDerivedWorkerUnusable(
        event.message || 'Derived Worker 脚本加载失败（多为 dist 重建后旧 hash 被删除，刷新页面即可）',
      )
    })
    created.addEventListener('messageerror', () => {
      markDerivedWorkerUnusable('Derived Worker 消息无法反序列化（回传值含不可克隆结构）')
    })
    workerApi = wrap<DerivedWorkerApi>(created)
    return workerApi
  } catch (err) {
    workerFailed = true
    workerRetryAt = Date.now() + WORKER_RETRY_INTERVAL_MS
    logger.warn('[实体派生桥] worker 初始化失败,回退主线程,稍后自动重试', err)
    return null
  }
}

/**
 * 走 Worker 全量重建 derived 索引：带超时竞速，成功后同步主线程基线版本号。
 * Worker 不可用 / 超时 / 异常时返回 null，调用方应回退主线程重建。
 */
export async function rebuildDerivedSnapshotViaWorker(
  entities: EntitiesMap,
  opts: { deferSecondary?: boolean } = {},
  timeoutMs = 500,
): Promise<{ epoch: number; snapshot: DerivedSnapshot } | null> {
  const api = await ensureDerivedWorker()
  if (!api?.rebuildDerivedSnapshot) return null
  try {
    const res = await raceWithTimeout(api.rebuildDerivedSnapshot(entities, opts), timeoutMs, 'Worker 超时')
    // 重建成功即建立新基线，主线程记录已应用版本
    appliedEpoch = res.epoch
    return res
  } catch (err) {
    logger.warn('[实体派生桥] worker 重建失败', err)
    return null
  }
}

/**
 * 走 Worker 增量 patch derived 索引：传入当前主线程基线版本号失步校验，
 * 带超时竞速；返回 null（失步 / 超时 / 异常）时调用方应回退全量重建。
 */
export async function patchDerivedSnapshotViaWorker(
  patches: EntityPatch[],
  opts: { deferSecondary?: boolean } = {},
  timeoutMs = 400,
): Promise<DerivedSnapshotPatch | null> {
  const api = await ensureDerivedWorker()
  if (!api?.patchDerivedSnapshot) return null
  // 保持同一个 Promise 引用：超时后仍要能拿到「迟到结果」里的 epoch。
  const task = api.patchDerivedSnapshot(patches, {
    deferSecondary: opts.deferSecondary ?? false,
    expectedEpoch: appliedEpoch,
  })
  try {
    const patch = await raceWithTimeout(task, timeoutMs, 'Worker 补丁超时')
    if (patch) appliedEpoch = patch.epoch
    return patch
  } catch (err) {
    logger.warn('[实体派生桥] worker 补丁失败', err)
    /*
     * 超时不能就这么算了：Worker 已经把这一批 patch 应用并递增了自己的 epoch，
     * 而主线程随后会把基线置成 -1；等下一次 patch 带着 expectedEpoch:-1 去问时，
     * Worker 永远回 null —— 从此**每一批**都要多付一次无效往返 + 一次主线程全量 patch，
     * 直到某次可见性变化触发全量重建才恢复。
     *
     * 这里在迟到结果返回时把基线补回来（只在调用方已经把它置为 -1 时才采纳，
     * 避免覆盖一次更晚启动的全量重建的基线）。
     */
    void task.then(
      (latePatch) => {
        if (latePatch && appliedEpoch === -1) appliedEpoch = latePatch.epoch
      },
      () => {
        /* 真的失败了：保持原样，调用方已经回退主线程 patch */
      },
    )
    return null
  }
}
