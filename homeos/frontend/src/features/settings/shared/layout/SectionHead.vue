<!-- 设置区块标题栏。展示图标圆环、眉题、标题、描述与 #actions 插槽，支持边框与 iconKey 图标解析。 -->
<template>
  <div :class="['settings-section-head', bordered && 'settings-section-head--bordered']">
    <div v-if="resolvedIcon" :class="['settings-icon-orb wk-shrink-0', orbClass]">
      <component :is="resolvedIcon" :class="['wk-w-20 wk-h-20', iconClass]" />
    </div>
    <div class="wk-min-w-0 wk-flex-1">
      <p v-if="eyebrow" class="settings-section-eyebrow">{{ eyebrow }}</p>
      <h2 class="settings-section-title">{{ title }}</h2>
      <p
        v-if="description || $slots.description"
        class="settings-section-desc"
        :title="description || undefined"
      >
        <slot name="description">{{ description }}</slot>
      </p>
    </div>
    <div v-if="$slots.actions || $slots.collapse" class="settings-section-actions wk-shrink-0">
      <div v-if="$slots.collapse" class="settings-section-head__collapse">
        <slot name="collapse" />
      </div>
      <slot name="actions" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { SETTINGS_HEADER_ICONS } from '@/kernel/registry/settings-header-icons'

const props = defineProps({
  title: { type: String, required: true },
  description: { type: String, default: '' },
  eyebrow: { type: String, default: '' },
  bordered: { type: Boolean, default: false },
  icon: { type: [Object, Function], default: null },
  iconKey: { type: String, default: '' },
  iconClass: { type: String, default: '' },
  orbClass: { type: String, default: 'wk-bg-white-4 wk-border wk-border-white-6' },
})

const resolvedIcon = computed(
  () =>
    props.icon ||
    (props.iconKey ? SETTINGS_HEADER_ICONS[props.iconKey as keyof typeof SETTINGS_HEADER_ICONS] : null) ||
    null,
)
</script>
