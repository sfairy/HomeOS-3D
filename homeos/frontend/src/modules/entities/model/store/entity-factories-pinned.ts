import { collectPinnedEntityIds } from '@/modules/entities/model/ws-subscription'
import { getActiveProjectionIds } from '@/modules/entities/model/store/projection'
import { getWsPushPublicConfig } from '@/core/config/frontend-config.store.ts'
import { logger } from '@/core/base/logger'

const MAX_ENSURE = 120

interface EntitiesEnsureStore {
  /** 批量冷补全（POST /entities/batch/get）。这里必须是**批量**而不是逐条 `ensureEntity`：断线重连后 pinned + 活跃投影最多120 个 ID，逐条发就是 120 个并行 GET，其中已被 HA 删除的还会各打一条 404。 */
  ensureEntities: (ids: string[]) => Promise<unknown>
}

type LayoutSubscriptionConfig = Parameters<typeof collectPinnedEntityIds>[0]

/** 在 WS 断线 / entities_stale 后批量补全 pinned 热点实体。合并 pinned + 活跃投影 ID，截取前 MAX_ENSURE 条并发 ensure，单条失败仅记警告。 */
export async function refreshPinnedEntitiesAfterStale(
  entitiesStore: EntitiesEnsureStore,
  layoutConfig: LayoutSubscriptionConfig,
): Promise<void> {
  const wsPush = getWsPushPublicConfig()
  if (!wsPush?.coldEntityOnDemand) return

  const ids = new Set([...collectPinnedEntityIds(layoutConfig), ...getActiveProjectionIds()])
  if (!ids.size) return

  const batch = [...ids].slice(0, MAX_ENSURE)
  try {
    await entitiesStore.ensureEntities(batch)
  } catch (err) {
    logger.warn('[实体冷刷新] ensureEntities 失败', err)
  }
}
