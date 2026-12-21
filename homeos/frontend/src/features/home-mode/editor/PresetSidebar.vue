<!-- 家庭模式预设包侧栏容器。包头部介绍与滚动区，内部复用 PresetCards 以单列堆叠形式展示预设卡片，安装事件向上透传。 -->
<template>
  <aside class="hm-preset-sidebar" :aria-label="'全屋场景预设包'">
    <header class="hm-preset-sidebar__head">
      <div class="hm-preset-sidebar__icon">
        <Package class="wk-w-16 wk-h-16" />
      </div>
      <div class="hm-preset-sidebar__intro">
        <h3 class="hm-preset-sidebar__title">{{ '全屋场景预设包' }}</h3>
        <p class="hm-preset-sidebar__desc">
          {{ '一键安装回家/离家/睡眠等模式，安装前可映射实体 ID' }}
        </p>
      </div>
    </header>
    <div class="hm-preset-sidebar__scroll">
      <PresetCards
        stacked
        :presets="presets"
        :installing="installing"
        @install="emit('install', $event)"
      />
    </div>
  </aside>
</template>

<script setup lang="ts">
import { Package } from '@lucide/vue'
import PresetCards from './PresetCards.vue'

defineProps({
  presets: { type: Array, default: () => [] },
  installing: { type: String, default: null },
})

const emit = defineEmits(['install'])
</script>

<style scoped src="@/styles/bundled/features/home-mode/editor/preset-sidebar.css"></style>
