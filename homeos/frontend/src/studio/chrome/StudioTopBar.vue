<!-- Studio / Editor 共用顶栏：返回、标题、保存态、主操作槽位。消费 hos token（via chrome.css）。 -->
<script setup lang="ts">
import { computed } from 'vue'
import { ArrowLeft, Keyboard, PanelLeft, PanelRight } from '@lucide/vue'
import { versionedAssetUrl } from '@/studio/shared/util/asset-revision'

const logoSrc = versionedAssetUrl('/static/assets/icons/homeos-mark-white-orange.svg')

const props = defineProps<{
  title: string
  eyebrow?: string
  backLabel?: string
  dirty?: boolean
  saveState?: string
  showLeftToggle?: boolean
  showRightToggle?: boolean
  leftCollapsed?: boolean
  rightCollapsed?: boolean
}>()

const emit = defineEmits<{
  back: []
  toggleLeft: []
  toggleRight: []
  shortcuts: []
}>()

const saveLabel = computed(() => {
  if (props.saveState === 'saving') return '保存中…'
  if (props.dirty || props.saveState === 'dirty') return '未保存'
  if (props.saveState === 'saved') return '已保存'
  if (props.saveState === 'error') return '保存失败'
  return '就绪'
})

const saveClass = computed(() => {
  if (props.saveState === 'saving') return 'sc-save-badge--saving'
  if (props.dirty || props.saveState === 'dirty') return 'sc-save-badge--dirty'
  return ''
})
</script>

<template>
  <header class="sc-topbar">
    <div class="sc-topbar__brand">
      <img
        :src="logoSrc"
        alt=""
        width="36"
        height="28"
      />
      <div class="sc-topbar__brand-text">
        <p v-if="eyebrow" class="sc-topbar__eyebrow">{{ eyebrow }}</p>
        <h1 class="sc-topbar__title">{{ title }}</h1>
      </div>
    </div>

    <div class="sc-topbar__nav">
      <button
        type="button"
        class="sc-btn sc-btn--ghost"
        :aria-label="backLabel || '返回'"
        :title="backLabel || '返回'"
        @click="emit('back')"
      >
        <ArrowLeft class="sc-icon" aria-hidden="true" />
        {{ backLabel || '返回' }}
      </button>
      <button
        v-if="showLeftToggle"
        type="button"
        class="sc-btn sc-btn--icon"
        :class="{ 'sc-btn--active': !leftCollapsed }"
        :aria-label="leftCollapsed ? '展开左侧面板' : '收起左侧面板'"
        :aria-pressed="!leftCollapsed"
        :title="leftCollapsed ? '展开左侧面板' : '收起左侧面板'"
        @click="emit('toggleLeft')"
      >
        <PanelLeft class="sc-icon" aria-hidden="true" />
      </button>
      <button
        v-if="showRightToggle"
        type="button"
        class="sc-btn sc-btn--icon"
        :class="{ 'sc-btn--active': !rightCollapsed }"
        :aria-label="rightCollapsed ? '展开右侧面板' : '收起右侧面板'"
        :aria-pressed="!rightCollapsed"
        :title="rightCollapsed ? '展开右侧面板' : '收起右侧面板'"
        @click="emit('toggleRight')"
      >
        <PanelRight class="sc-icon" aria-hidden="true" />
      </button>
    </div>

    <div class="sc-topbar__center">
      <slot name="center" />
    </div>

    <div class="sc-topbar__actions">
      <span class="sc-save-badge" :class="saveClass">
        <i class="sc-save-badge__dot" aria-hidden="true" />
        {{ saveLabel }}
      </span>
      <button
        type="button"
        class="sc-btn sc-btn--icon"
        aria-label="快捷键"
        title="快捷键"
        @click="emit('shortcuts')"
      >
        <Keyboard class="sc-icon" aria-hidden="true" />
      </button>
      <slot name="actions" />
    </div>
  </header>
</template>
