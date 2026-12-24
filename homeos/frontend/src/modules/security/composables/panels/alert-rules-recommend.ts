import { computed, onMounted } from 'vue'
import { getEntityDisplayName } from '@/modules/entities/model/derived'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { useEventLogStats } from '@/modules/dashboard/model/recommend/use-event-log-stats'
import { buildAlertRulesRecommendations } from '@/modules/dashboard/model/recommend/alert-rules-recommend'
import type { RecommendChip } from '@/modules/dashboard/model/recommend/types'

export function useAlertRulesRecommend(
  existingEntityIds: () => Set<string>,
  addEntityTtsAlert: (entityId: string) => boolean,
) {
  const { statsLoading, eventStats, loadStats } = useEventLogStats()
  const entitiesStore = useEntitiesStore()

  const recommendations = computed(() =>
    buildAlertRulesRecommendations({
      stats: eventStats.value,
      existingEntityIds: existingEntityIds(),
      // chip 只印实体名；`getEntityLeaf` 那种技术串对用户没有语义。
      entityName: (entityId) => getEntityDisplayName(entityId, entitiesStore.entities[entityId]),
    }),
  )

  function applyChip(chip: RecommendChip) {
    const entityId = String(chip.payload?.entityId || '').trim()
    if (!entityId) return
    addEntityTtsAlert(entityId)
  }

  function applyAll() {
    const chips = (recommendations.value.groups || []).flatMap((group) => group.chips)
    for (const chip of chips) applyChip(chip)
  }

  onMounted(() => {
    void loadStats()
  })

  return {
    statsLoading,
    recommendations,
    applyChip,
    applyAll,
    refresh: loadStats,
  }
}

// useAlertRulesRecommend 已是 export function
