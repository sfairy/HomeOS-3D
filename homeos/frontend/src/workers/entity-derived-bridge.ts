/** Derived 索引 Worker 主线程桥：发起 Worker 重建 / 增量 patch，并把结果回写主线程索引。 */
import { wrap, type Remote } from 'comlink'
import type {
  DerivedEntityPatch,
  DerivedEntityProjection,
  DerivedSnapshot,
  DerivedSnapshotPatch,
  DerivedWorkerApi,
  EntitiesMap,
  EntityPatch,
} from '../kernel/entity'
import { projectDerivedEntity } from '../domain/entity/derived'
import { logger } from '../kernel/core/logger'

export { applyDerivedSnapshot, applyDerivedSnapshotPatch } from '../domain/entity/derived-snapshot-apply'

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
