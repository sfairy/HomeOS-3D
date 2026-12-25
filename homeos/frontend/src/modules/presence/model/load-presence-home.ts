/**
 * 一次性拉取在家状态（非轮询场景用；轮询请用 usePresenceHome）
 */
import { fetchPresenceHome } from '@/modules/security/api/security'
import { sharedFetch } from '@/core/base/poll-scheduler'
import type { PresenceHomeMember } from '@/modules/presence/model/types'

type PresenceHomeData = {
  members?: PresenceHomeMember[]
  autoMode?: boolean
  entityIds?: string[]
  persons?: Array<{ id?: string; name?: string }>
  atHomeCount?: number
  totalPersons?: number
  [key: string]: unknown
}

/**
 * @returns 后端 data；请求失败时返回 `null`（不抛错）
 *
 * 注意：`null` 表示「这次没读到」，与「读到了但没人」(`{ members: [] }`) 是两件事。
 * 调用方必须区分 —— 把失败当成空列表会让墙屏上的在家卡片在单次网络抖动后显示
 * 「无人在家」，那是安全敏感信息，不能用一次失败去改写。
 */
export async function loadPresenceHome(): Promise<PresenceHomeData | null> {
  try {
    // 同 key 30s 窗口内合并重复请求：usePresenceHome 与 home-mode 切换器各自轮询同一接口，
    // 网络层只发一份（轮询 key 不能共用 —— 调度器同 key 是覆盖语义，会顶掉对方的周期刷新）。
    const data = await sharedFetch(
      'presence:home',
      async () => {
        const response = await fetchPresenceHome()
        return response.data as PresenceHomeData | null | undefined
      },
      30_000,
    )
    if (data && typeof data === 'object' && Array.isArray((data as PresenceHomeData).members)) {
      return data as PresenceHomeData
    }
    return null
  } catch {
    return null
  }
}
