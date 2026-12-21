<template>
  <VirtualList
    :items="pickerItems"
    :item-height="itemHeight"
    :virtual-threshold="WIDGET_PICKER_VIRTUAL_THRESHOLD"
    container-class="widget-picker-virtual"
    :item-key="(w) => w.type"
  >
    <template #default="{ item: widget }">
      <button type="button" :class="rowClass(widget)" @click="emit('select', widget.type)">
        <component :is="widget.icon" class="wk-w-14 wk-h-14 wk-opacity-60 wk-shrink-0" />
        {{ widget.displayLabel }}
      </button>
    </template>
  </VirtualList>
</template>

<script setup>
/** Widget 选择列表：虚拟滚动展示可选 Widget，支持 sidebar/dashboard/floating 样式变体。 */
import { computed } from 'vue'
import VirtualList from '@/core/ui/primitives/VirtualList.vue'
import { WIDGET_PICKER_VIRTUAL_THRESHOLD } from '@/modules/dashboard/model/widget/profile-filter'
import { getWidgetName } from '@/core/registry/widget-catalog'
const props = defineProps({
  widgets: { type: Array, required: true },
  variant: { type: String, default: 'sidebar' },
  itemHeight: { type: Number, default: 40 },
})

const emit = defineEmits(['select'])

const pickerItems = computed(() =>
  props.widgets.map((w) => ({
    ...w,
    displayLabel: getWidgetName(w.type),
  })),
)

function rowClass() {
  const base =
    'wk-w-full wk-text-left wk-px-4 wk-py-2.5 wk-text-xs wk-font-medium wk-transition-colors wk-flex wk-items-center wk-gap-3'
  if (props.variant === 'dashboard') {
    return `${base} wpl-row--dashboard`
  }
  return `${base} wpl-row--floating`
}
</script>

