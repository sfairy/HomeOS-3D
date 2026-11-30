/** 设计要点： */
/** 单个轮询任务定义 */
interface PollJob {
  fn: () => void | Promise<unknown>
  intervalMs: number
  lastRun: number
  /** 是否感知页面可见性：true 时页面隐藏暂停；false 时后台常驻运行 */
  visibilityAware: boolean
  /** 上一次调用还没结束时为 true：避免慢请求下个刻度再发一轮（请求叠加）。 */
  inFlight: boolean
  /** 连续失败次数：用于指数退避，成功后清零。 */
  failures: number
}

/** 失败退避阶梯（毫秒）。超过末项后固定用末项。 */
const FAILURE_BACKOFF_MS = [2_000, 5_000, 15_000, 30_000, 60_000]

/** sharedFetch 缓存条目 */
interface SharedCacheEntry {
  at: number
  data: unknown
}

/** 已注册的轮询任务表（key -> job） */
const jobs = new Map<string, PollJob>()
/** 全局刻度定时器句柄 */
let tickTimer: ReturnType<typeof setInterval> | null = null
/** 任务序号，用于错峰分配 */
let jobSeq = 0
/** 刻度间隔（毫秒），最小 1000 */
let tickMs = 1000

/**
 * 调整刻度间隔（最小 1000ms）。已在运行时重启定时器以应用新间隔。
 * @param ms 新的刻度间隔
 */
export function setPollTickMs(ms: number): void {
  const next = Math.max(1000, Number(ms) || 1000)
  if (next === tickMs) return
  tickMs = next
  if (tickTimer) {
    stopTick()
    ensureTick()
  }
}

/** 当前页面是否隐藏（隐藏时暂停轮询以节省资源） */
function pageHidden() {
  return typeof document !== 'undefined' && document.hidden
}

/** 执行所有到期任务；页面隐藏时跳过 visibilityAware 任务（后台常驻任务不受影响） */
function runDue() {
  const hidden = pageHidden()
  const now = Date.now()
  for (const job of jobs.values()) {
    // 页面隐藏时仅暂停感知可见性的任务；后台常驻任务（如会话刷新）继续按周期运行
    if (hidden && job.visibilityAware) continue
    // 上一次调用还没结束：跳过本轮。没有这一条时，一个慢于 interval 的请求会不断叠加
    // （后端越慢、请求越多），而调用方通常只用一个「序号守卫」丢弃结果 —— 带宽和连接被白白吃掉。
    if (job.inFlight) continue
    if (now - job.lastRun < job.intervalMs) continue
    // 失败退避：上一次失败后按阶梯推迟，避免后端故障时每个刻度都打一遍。
    if (job.failures > 0) {
      const backoff = FAILURE_BACKOFF_MS[Math.min(job.failures, FAILURE_BACKOFF_MS.length) - 1]
      if (now - job.lastRun < Math.max(job.intervalMs, backoff)) continue
    }
    job.lastRun = now
    job.inFlight = true
    const settle = (failed: boolean) => {
      job.inFlight = false
      if (failed) job.failures += 1
      else job.failures = 0
    }
    try {
      const result = job.fn()
      // 回调可以是同步的（返回 undefined）—— 那就不必等，直接按成功收尾。
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        ;(result as Promise<unknown>).then(
          () => settle(false),
          () => settle(true),
        )
      } else {
        settle(false)
      }
    } catch {
      /* 单任务失败不影响调度器，避免拖垮其他任务 */
      settle(true)
    }
  }
}

/** 确保刻度定时器运行（无任务时不启动） */
function ensureTick() {
  if (tickTimer || jobs.size === 0) return
  tickTimer = setInterval(runDue, tickMs)
}

/** 停止刻度定时器 */
function stopTick() {
  if (!tickTimer) return
  clearInterval(tickTimer)
  tickTimer = null
}

// 页面从隐藏恢复可见时立即跑一次，保证数据及时刷新
// 模块顶层一次性注册（模块本体只求值一次）：调度器是模块级单例，不配对移除。
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!pageHidden()) runDue()
  })
}

/**
 * 注册一个轮询任务。
 * @param key 任务唯一标识（同 key 会覆盖旧任务）
 * @param fn 任务回调
 * @param intervalMs 轮询间隔（最小 1000ms）
 * @param opts.visibilityAware 是否感知页面可见性，默认 true：
 *   - true：页面隐藏时该任务暂停（UI 时钟、倒计时等）；
 *   - false：页面隐藏时仍按周期运行（会话刷新、上报心跳等后台常驻服务）。
 * @param opts.runImmediately 是否错峰后立即执行一次，默认 true；
 *   设为 false 时跳过首跑（调用方已显式触发时避免双发）。
 * @returns 取消订阅函数（调用后移除该任务）
 */
export function schedulePoll(
  key: string,
  fn: () => void | Promise<unknown>,
  intervalMs: number,
  opts?: { visibilityAware?: boolean; runImmediately?: boolean },
): () => void {
  const ms = Math.max(1000, Number(intervalMs) || 60_000)
  // 是否感知页面可见性（默认 true：页面隐藏时暂停该任务）
  const visibilityAware = opts?.visibilityAware !== false
  const runImmediately = opts?.runImmediately !== false
  // 错峰：按序号取模 8 槽，每槽错开 350ms，避免集中触发
  const stagger = (jobSeq++ % 8) * 350
  // 跳过首跑时把 lastRun 设为「刚跑过」，等满一个 interval 再触发；
  // 需要首跑时把 lastRun 设为「在错峰点刚跑过」——不能设成 `now + stagger - ms`
  // （那等于宣布任务「现在就到期」），否则错峰点晚于 1s 的任务会先被刻度跑一次、
  // 再被错峰回调跑一次：每个任务在启动阶段多发一次请求。
  const startedAt = Date.now()
  jobs.set(key, {
    fn,
    intervalMs: ms,
    lastRun: runImmediately ? startedAt + stagger : startedAt,
    visibilityAware,
    inFlight: false,
    failures: 0,
  })
  ensureTick()
  // 首次触发：可见时（或后台常驻任务不受隐藏限制）按错峰时间立即执行一次
  if (runImmediately && (!pageHidden() || !visibilityAware)) {
    setTimeout(() => {
      // 必须比对回调身份：同 key 在这段错峰窗口内被重新注册时，`jobs.has(key)` 仍为 true，
      // 只查 has 会把**旧**任务的 fn 再跑一遍（旧任务已经被覆盖，等于双发 + 重复请求）。
      const job = jobs.get(key)
      if (job?.fn !== fn || (pageHidden() && visibilityAware) || job.inFlight) return
      job.lastRun = Date.now()
      job.inFlight = true
      try {
        const result = fn()
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          ;(result as Promise<unknown>).then(
            () => {
              job.inFlight = false
              job.failures = 0
            },
            () => {
              job.inFlight = false
              job.failures += 1
            },
          )
        } else {
          job.inFlight = false
        }
      } catch {
        job.inFlight = false
        job.failures += 1
      }
    }, stagger)
  }
  return () => {
    // 必须比对回调身份：同 key 在这之后被重新注册（例如挂载了第二个使用同一显式 key
    // 的小组件）时，旧订阅的取消只能移除自己那一份，不能把新任务的 job 一起删掉，
    // 否则新任务会在无人察觉的情况下永久停止轮询。
    if (jobs.get(key)?.fn !== fn) return
    jobs.delete(key)
    if (jobs.size === 0) stopTick()
  }
}

/** 获取调度器运行状态（用于调试 / 监控） */
export function getPollSchedulerStats() {
  return { activeJobs: jobs.size, ticking: !!tickTimer, hidden: pageHidden(), tickMs }
}

/** sharedFetch 进行中的 Promise 表（同 key 去重） */
const sharedInflight = new Map<string, Promise<unknown>>()
/** sharedFetch 内存缓存表 */
const sharedCache = new Map<string, SharedCacheEntry>()
/** 每个 key 的失效令牌：请求飞行期间被 invalidate 时自增，结果不再写回缓存。 */
const invalidateTokens = new Map<string, number>()
/** 缓存最大条目数，超出后清理旧条目 */
const MAX_CACHE_ENTRIES = 100
/** 缓存清理定时器句柄 */
let cacheCleanupTimer: ReturnType<typeof setTimeout> | null = null

/** 清理过期（>60s）与超量缓存条目；若仍有残留则继续调度下一轮清理 */
function cleanupExpiredCache() {
  // 先把句柄置空再干活：定时器已经触发，句柄仍留着会让下面的 scheduleCacheCleanup()
  // 与后续所有调用都在 `if (cacheCleanupTimer) return` 处提前返回 ——
  // 清理链在第一次成功清扫后就永久死掉，>60s 的条目从此常驻。
  cacheCleanupTimer = null
  const now = Date.now()
  for (const [key, entry] of sharedCache) {
    if (now - entry.at > 60_000) sharedCache.delete(key)
  }
  // 超量淘汰：按插入顺序（Map 保序）丢最旧的，直到回到上限。
  // 旧实现在删除过程中用 `sharedCache.size` 做比较基数，尺寸一边删一边变，
  // 最终会停在 `MAX_CACHE_ENTRIES + 1` 条（差一），且一旦删到空就永不复排。
  let excess = sharedCache.size - MAX_CACHE_ENTRIES
  if (excess > 0) {
    for (const key of sharedCache.keys()) {
      if (excess <= 0) break
      sharedCache.delete(key)
      excess--
    }
  }
  // 只要有条目就可能继续过期：无条件续排（旧实现要求本轮删过东西，删空后链就断了）。
  if (sharedCache.size > 0) scheduleCacheCleanup()
}

/** 安排一次缓存清理（30s 后执行，已存在则跳过） */
function scheduleCacheCleanup() {
  if (cacheCleanupTimer) return
  cacheCleanupTimer = setTimeout(cleanupExpiredCache, 30_000)
}

/**
 * 清除 sharedFetch 内存缓存（配置保存后避免读到旧快照）。
 * @param key 指定 key 时只清该条；不传则清空全部
 */
export function invalidateSharedFetch(key?: string): void {
  if (key) {
    sharedCache.delete(key)
    sharedInflight.delete(key)
    bumpInvalidateToken(key)
    return
  }
  sharedCache.clear()
  sharedInflight.clear()
  // 清空全部：所有在途请求的结果都不能再写回缓存。
  for (const existing of [...invalidateTokens.keys()]) bumpInvalidateToken(existing)
}

/** 按前缀清除 sharedFetch 缓存（如 IAQ map 变更后失效全部 iaq key） */
export function invalidateSharedFetchPrefix(prefix: string): void {
  if (!prefix) return
  for (const key of [...sharedCache.keys()]) {
    if (key.startsWith(prefix)) sharedCache.delete(key)
  }
  for (const key of [...sharedInflight.keys()]) {
    if (key.startsWith(prefix)) sharedInflight.delete(key)
  }
  for (const key of [...invalidateTokens.keys()]) {
    if (key.startsWith(prefix)) bumpInvalidateToken(key)
  }
}

/** 让该 key 的在途请求结果作废（令牌表本身也要限长，避免随历史 key 无界增长）。 */
function bumpInvalidateToken(key: string): void {
  invalidateTokens.set(key, (invalidateTokens.get(key) ?? 0) + 1)
  if (invalidateTokens.size > MAX_CACHE_ENTRIES * 2) {
    for (const stale of invalidateTokens.keys()) {
      if (!sharedInflight.has(stale)) invalidateTokens.delete(stale)
      if (invalidateTokens.size <= MAX_CACHE_ENTRIES) break
    }
  }
}

/**
 * 共享 fetch：同 key 请求去重 + TTL 内存缓存。
 * @param key 缓存键
 * @param fetcher 实际请求函数
 * @param ttlMs 缓存存活时间，默认 5000ms
 * @returns 命中缓存则直接返回；否则等待 fetcher 结果并缓存
 */
export async function sharedFetch<T>(key: string, fetcher: () => Promise<T>, ttlMs = 5000): Promise<T> {
  const now = Date.now()
  const cached = sharedCache.get(key)
  if (cached && now - cached.at < ttlMs) return cached.data as T

  // 同 key 并发请求复用同一 inflight Promise，避免重复打接口
  let inflight = sharedInflight.get(key)
  if (!inflight) {
    // 失效令牌：请求飞行期间若被 invalidate（例如保存配置后），结果不能写回缓存，
    // 否则旧快照会带着新的 at 被当作有效，用户看到刚改的配置又变回去。
    const token = (invalidateTokens.get(key) ?? 0) + 1
    invalidateTokens.set(key, token)
    inflight = Promise.resolve()
      .then(fetcher)
      .then((data) => {
        if (invalidateTokens.get(key) === token) {
          sharedCache.set(key, { at: Date.now(), data })
          scheduleCacheCleanup()
        }
        sharedInflight.delete(key)
        return data
      })
      .catch((err) => {
        sharedInflight.delete(key)
        throw err
      })
    sharedInflight.set(key, inflight)
  }
  return inflight as Promise<T>
}
