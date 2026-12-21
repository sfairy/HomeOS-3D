/** 设备弹窗栈：实体类型 → 控制弹窗组件映射。 */
import type { Component } from 'vue'
import { lazyComponent } from '@/core/base/lazy-component'
import { resolveEntityPopupKind, type EntityPopupKind } from '@/modules/entities/model/popup-registry'

const LightControlPopup = lazyComponent(() => import('@/modules/entities/components/popups/LightControlPopup.vue'))
const ClimateControlPopup = lazyComponent(() => import('@/modules/entities/components/popups/ClimateControlPopup.vue'))
const CoverControlPopup = lazyComponent(() => import('@/modules/entities/components/popups/CoverControlPopup.vue'))
const AsyncMediaPlayerPopup = lazyComponent(() => import('@/modules/entities/components/popups/MediaPlayerPopup.vue'))
const AsyncUtilityMeterInfoPopup = lazyComponent(
  () => import('@/modules/entities/components/popups/UtilityMeterInfoPopup.vue'),
)
const AsyncCommInfoPopup = lazyComponent(() => import('@/modules/entities/components/popups/CommInfoPopup.vue'))

const popupComponentMap: Record<EntityPopupKind, Component> = {
  climate: ClimateControlPopup,
  light: LightControlPopup,
  cover: CoverControlPopup,
  media_player: AsyncMediaPlayerPopup,
  'utility-meter': AsyncUtilityMeterInfoPopup,
  comm: AsyncCommInfoPopup,
}

/** 根据 entity_id 解析控制弹窗组件；种类判定见 `@/shared/entity/utils/popup-registry.util`，无匹配时返回 null。 */
export function resolveEntityPopupComponent(entityId: string): Component | null {
  const kind = resolveEntityPopupKind(entityId)
  return kind ? popupComponentMap[kind] : null
}
