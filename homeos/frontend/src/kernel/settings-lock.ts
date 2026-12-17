/** 设置锁状态缓存（服务端权威 + 短 TTL）。访问控制面板（开关切换后必须让缓存失效，否则 15 秒内旧值会把刚开启的锁覆盖回「关闭」—— 用户会觉得「开了但没用」）； */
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

/** 读取设置锁状态；失败返回 `null`（调用方据此**保持原状**，不要 fail-open 也不要 fail-closed）。失败不抛错是刻意的：路由守卫拿不到状态时把用户挡在门外，会让一次网络抖动变成「设置进不去」；反之立刻放行则是把锁当摆设。 */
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
