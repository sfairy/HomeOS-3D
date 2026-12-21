<template>
  <div :class="['settings-premium-empty', `settings-premium-empty--${tone}`]" role="group">
    <component :is="icon" class="settings-premium-empty__icon" aria-hidden="true" />
    <p class="settings-premium-empty__title">{{ title }}</p>
    <p v-if="description" class="settings-premium-empty__desc">{{ description }}</p>
    <div v-if="$slots.actions" class="settings-premium-empty__actions">
      <slot name="actions" />
    </div>
  </div>
</template>

<script setup lang="ts">
/** 设置页的「空 / 错误 / 未配置」占位块。 */
import type { Component } from 'vue'

withDefaults(
  defineProps<{
    /** 图标组件（Lucide 等）。 */
    icon: Component
    /** 主标题。 */
    title: string
    /** 补充说明；为空时不渲染该行。 */
    description?: string
    /** 色调，对应 `.settings-premium-empty--<tone>`。 */
    tone?: 'violet' | 'sky' | 'emerald' | 'amber' | 'rose' | 'indigo'
  }>(),
  { description: '', tone: 'violet' },
)
</script>
