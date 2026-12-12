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
/**
 * 设置页的「空 / 错误 / 未配置」占位块。
 *
 * 此前这一块在 15 个面板里逐字复制：同样的 `settings-premium-empty` 类名、同样的
 * 图标/标题/描述/操作四段结构，只有文案、色调与按钮不同。抽成组件后模板回到一行，
 * 且空态的可访问性（`role="group"`、图标 `aria-hidden`）只有一处实现。
 *
 * 与 `kernel/ui/primitives/VEmptyState` 的分工：那个用 `v-empty` 类族，是通用组件；
 * 设置页这套 `settings-premium-empty` 有自己的尺寸与配色令牌（theme.css 22 条规则），
 * 合并会改变外观，所以两者并存、各自服务自己的视觉体系。
 */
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
