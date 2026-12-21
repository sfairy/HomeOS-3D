<template>
  <div :class="['settings-card-intro', bordered && 'settings-card-intro--bordered', extraClass]">
    <div :class="['settings-icon-orb wk-shrink-0', orbClass]">
      <component :is="icon" :class="['wk-w-24 wk-h-24', iconClass]" />
    </div>
    <div class="settings-card-intro__body wk-min-w-0">
      <p v-if="eyebrow" class="settings-card-intro__eyebrow">{{ eyebrow }}</p>
      <h3 v-if="title" class="settings-card-intro__title">{{ title }}</h3>
      <p v-if="description" class="settings-card-intro__desc" :title="description">
        {{ description }}
      </p>
      <slot name="desc" />
    </div>
    <div v-if="$slots.actions" class="settings-card-intro__actions wk-shrink-0">
      <slot name="actions" />
    </div>
  </div>
</template>

<script setup lang="ts">
/** 统一渲染图标球、眉标、标题、描述。 */
defineProps({
  /** 头部图标组件或渲染函数 */
  icon: { type: [Object, Function], required: true },
  /** 标题文案 */
  title: { type: String, default: '' },
  /** 描述文案 */
  description: { type: String, default: '' },
  /** 眉标文案（标题上方小字） */
  eyebrow: { type: String, default: '' },
  /** 图标自定义 class */
  iconClass: { type: String, default: '' },
  /** 图标球自定义 class */
  orbClass: { type: String, default: 'wk-bg-white-4 wk-border wk-border-white-6' },
  /** 容器自定义 class */
  extraClass: { type: String, default: '' },
  /** 是否带底部分隔线 */
  bordered: { type: Boolean, default: false },
})
</script>
