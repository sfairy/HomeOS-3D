<template>
  <AnchoredPopupShell
    v-if="entity"
    :x-pct="xPct"
    :y-pct="yPct"
    :anchor-x="anchorX"
    :anchor-y="anchorY"
    :width="width"
    :height="height"
    :inner-class="innerClasses"
    close-class="popup-close-btn"
    inner-swipe-close
    pointer-on-inner
    :inner-style="shellStyle"
    :aria-label="entityAriaLabel"
    @close="$emit('close')"
  >
    <slot />
  </AnchoredPopupShell>
</template>

<script setup lang="ts">
/** 实体弹窗通用外壳：基于 AnchoredPopupShell 封装锚点定位、强调色与滑动关闭。 */
import { computed } from 'vue'
import AnchoredPopupShell from '@/modules/entities/components/popups/AnchoredPopupShell.vue'
import { useEntityPopupAnchor } from '@/modules/entities/model/popup/use-entity-popup-anchor'
import { getEntityDisplayName } from '@/modules/entities/model/derived'
import { hexToRgbChannels } from '@/core/ui/color'

const props = defineProps({
  entity: { type: Object, default: null },
  xPct: { type: [Number, String], default: 50 },
  yPct: { type: [Number, String], default: 50 },
  anchorX: { type: Number, default: null },
  anchorY: { type: Number, default: null },
  width: { type: Number, default: 320 },
  height: { type: Number, default: 300 },
  accent: { type: String, default: '' },
  accentRgb: { type: String, default: '' },
  shellClass: { type: String, default: '' },
})

defineEmits(['close'])

const { useAnchor, anchorStyle, popupClass } = useEntityPopupAnchor(
  props,
  () => props.width,
  () => props.height,
)

const entityAriaLabel = computed(() => {
  const entity = props.entity
  const entityId = entity?.entity_id || ''
  // 只印实体名：解析不到就用通用文案，不把实体 ID 当可访问名称。
  const name = getEntityDisplayName(entityId, entity) || '实体控制'
  return String(name)
})

const innerClasses = computed(() => {
  const classes = ['popup-shell']
  if (props.shellClass) classes.push(props.shellClass)
  return classes
})

const shellStyle = computed(() => {
  // 展示/弹层统一琥珀强调；保留显式 accent 入参供数据可视化扩展，但不再按域名回退成蓝/紫色。
  const accent = props.accent || 'var(--wk-accent, #ff9d2e)'
  const accentRgb =
    props.accentRgb || (accent.includes('var(') ? 'var(--wk-accent-rgb, 255, 157, 46)' : hexToRgbChannels(accent))
  return {
    width: `${props.width}px`,
    '--hos-color-accent': accent,
    '--hos-color-accent-rgb': accentRgb,
  }
})

defineExpose({ useAnchor, anchorStyle, popupClass })
</script>

<style src="@/core/styles/ui-popup-base.css"></style>
<style src="@/modules/entities/styles/popups-popup-entities.css"></style>
