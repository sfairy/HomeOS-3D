<template>
  <div ref="rootRef" class="afh-root">
    <WidgetShell v-for="widget in enabledWidgets" :key="widget.id" :widget="widget" />

    <!-- `:key` 不能省。 -->
    <component
      :is="activePopupComponent"
      v-if="activePopupId"
      :key="activePopupEntityId"
      :entity-id="activePopupEntityId"
      :x-pct="activePopupX"
      :y-pct="activePopupY"
      :anchor-x="activePopupAnchor?.anchorX"
      :anchor-y="activePopupAnchor?.anchorY"
      @close="activePopupId = null"
    />
  </div>
</template>

<script setup lang="ts">
/** 浮动控制中心（AFH - Always Floating Hub） */
import { provide, ref } from 'vue'
import { FloatingHubContextKey } from '@/modules/dashboard/model/floating-hub'
import { useFloatingHub } from '@/app/shell/floating-hub/use-floating-hub'
import WidgetShell from '@/app/shell/floating-hub/WidgetShell.vue'
import '@/app/styles/shell-floating-hub-index.css'

// 根容器引用，传入组合式函数用于事件绑定与定位
const rootRef = ref<HTMLElement | null>(null)
// 解构浮动中心核心状态：上下文、启用部件、活跃弹窗相关字段
const {
  context,
  enabledWidgets,
  activePopupId,
  activePopupEntityId,
  activePopupX,
  activePopupY,
  activePopupAnchor,
  activePopupComponent,
} = useFloatingHub(rootRef)

// 向子部件提供上下文
provide(FloatingHubContextKey, context)
</script>