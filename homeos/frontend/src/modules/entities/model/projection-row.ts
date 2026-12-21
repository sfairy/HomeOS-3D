/** 列表行展示：优先 EntityProjection */
import { getProjection } from '@/modules/entities/model/store/projection'
import type { HaEntityView } from '@/modules/entities/model/entity'

export function resolveListRowEntity(entityId: string, fallbackEntity?: HaEntityView): HaEntityView | null {
  const proj = getProjection(entityId)
  if (proj) {
    return {
      entity_id: entityId,
      state: proj.state,
      attributes: proj.attributes,
    }
  }
  return fallbackEntity ?? null
}
