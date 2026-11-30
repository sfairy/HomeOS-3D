/**
 * 设置锁状态缓存（服务端权威 + 短 TTL）。
 *
 * ## 为什么需要独立模块
 *
 * 设置锁的开关有两个存放点：服务端 `runtime_kv`（权威）与布局里的
 * `settingsLock.enabled`（副本，供路由守卫同步读取）。副本可被任意写接口改写
 * （`/config/project/*` 不受设置锁约束），所以每次进入设置必须先问服务端。
 *
 * 但问服务端有三处要缓存，否则「每次导航一发请求」既慢又容易被竞态咬到：
 *
 * 1. 路由守卫（进设置 / 编辑器）；
 * 2. 访问控制面板（开关切换后必须让缓存失效，否则 15 秒内旧值会把刚开启的锁
 *    覆盖回「关闭」—— 用户会觉得「开了但没用」）；
 * 3. 解锁弹窗（校验成功后顺带刷新）。
 *
 * 抽出来后「失效」只需调用 `invalidateSettingsLockStatus()`，不必让这些模块互相 import。
 */
import { fetchSettingsLockStatus, type SettingsLockStatus } from '@/kernel/http/system-api'

/** 缓存有效期：够挡住导航抖动，又不至于让跨标签页的解锁状态长期不一致。 */
const TTL_MS = 15_000

let cached: SettingsLockStatus | null = null
let cachedAt = 0
let inflight: Promise<SettingsLockStatus | null> | null = null

/** 让下次读取一定回源。切换开关 / 改 PIN / 解锁后都该调用。 */
export function invalidateSettingsLockStatus(): void {
  cached = null
  cachedAt = 0
  inflight = null
}

/**
 * 读取设置锁状态；失败返回 `null`（调用方据此**保持原状**，不要 fail-open 也不要 fail-closed）。
 *
 * 失败不抛错是刻意的：路由守卫拿不到状态时把用户挡在门外，会让一次网络抖动变成
 * 「设置进不去」；反之立刻放行则是把锁当摆设。真正写操作仍由后端 401 拦截，
 * 安全边界不依赖这次探测。
 */
export async function readSettingsLockStatus(options: { force?: boolean } = {}): Promise<SettingsLockStatus | null> {
  if (!options.force && cached && Date.now() - cachedAt < TTL_MS) return cached
  if (!inflight) {
    inflight = fetchSettingsLockStatus()
      .then(({ data }) => {
        const status = (data || null) as SettingsLockStatus | null
        if (status) {
          cached = status
          cachedAt = Date.now()
        }
        return status
      })
      .catch(() => {
        // 失败不写缓存：下一次导航会重试，而不是把「读失败」记成 15 秒的结论。
        return null
      })
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

/** 直接写入已知状态（例如 `PUT /settings-lock/enabled` 刚返回的结果）。 */
export function rememberSettingsLockStatus(patch: Partial<SettingsLockStatus>): void {
  const next: SettingsLockStatus = {
    enabled: patch.enabled ?? cached?.enabled ?? false,
    hasPin: patch.hasPin ?? cached?.hasPin ?? false,
    unlocked: patch.unlocked ?? cached?.unlocked ?? false,
  }
  cached = next
  cachedAt = Date.now()
}
