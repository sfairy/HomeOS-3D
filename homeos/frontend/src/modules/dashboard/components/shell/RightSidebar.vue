<!-- 仪表板右侧（或左侧）信息面板停靠区。 -->
<template>
  <div
    class="info-panel-outer"
    :class="{ 'info-panel-outer--left': isLeft }"
    :style="panelOuterStyle"
  >
    <button
      type="button"
      class="panel-collapse-btn"
      :aria-label="collapsed ? '展开面板' : '折叠面板'"
      @click="toggleCollapse"
      :title="collapsed ? '展开面板' : '折叠面板'"
    >
      <!-- 右停靠：展开时 ▷ 指向右=折叠方向 -->
      <!-- 左停靠：展开时 ◁ 指向左=折叠方向 -->
      <ChevronLeft v-if="collapseIcon === 'left'" class="w-3.5 h-3.5" />
      <ChevronRight v-else class="w-3.5 h-3.5" />
    </button>

    <aside
      v-if="!collapsed"
      class="info-panel"
      :class="{ 'info-panel--agent': agentOpen }"
      v-scroll-region="'右侧信息栏'"
    >
      <!-- 侧边栏页面背景：与主页面共用同一份渲染实现（`page-background-layer`）。背景层是绝对定位 + pointer-events:none，不改变 `.info-panel` 的盒模型，所以不影响原有部件布局。 -->
      <div ref="backgroundHostRef" class="info-panel__background" aria-hidden="true" />
      <!-- 智能管家面板：与参考实现一致，直接替换信息栏内容（滑入 20px + 渐显），槽位由主布局注入，面板自己负责内部滚动。 -->
      <Transition name="slide-fade">
        <div v-if="agentOpen" class="sidebar-agent-container">
          <slot name="agent" />
        </div>
      </Transition>
      <template v-if="!agentOpen">
        <WidgetPanelSlot
          v-for="widget in visiblePanelWidgets"
          :key="widget.id"
          :widget-id="widget.id"
          :widget-type="widget.type"
          :wrapper-class="[
            'widget-wrapper',
            getWidgetClass(widget.type),
            { 'widget-wrapper--custom-h': hasCustomHeight(widget) },
          ]"
          :wrapper-style="getWidgetStyle(widget)"
          v-slot="{ panelVisible }"
        >
          <div v-if="widget.type === 'clock'" class="info-card info-card--widget">
            <ErrorBoundary compact fill :title="widget.type">
              <component
                :is="resolveWidgetComponent(widget.type)"
                :config="widget.config"
                v-bind="resolveWidgetProps(widget.type, widget)"
              />
            </ErrorBoundary>
          </div>
          <ErrorBoundary v-else compact fill :title="widget.type">
            <component
              :is="resolveWidgetComponent(widget.type)"
              :config="widget.config"
              :panel-visible="panelVisible"
              v-bind="resolveWidgetProps(widget.type, widget)"
              class="h-full min-h-0"
              @open-group="onOpenGroup"
            />
          </ErrorBoundary>
        </WidgetPanelSlot>
      </template>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { readLocalStorageFlag, writeLocalStorage } from '@/core/base/local-storage'
/** 右侧信息面板仪表板右侧区域，以部件（Widget）形式展示天气、时钟、快捷操作等信息。mediaMini：媒体迷你控制器卡片高度：有自定义 cardHeight 用自定义，否则用类型预设像素。 */
import { onBeforeUnmount, onMounted, ref, computed, watch, type Component, type PropType } from 'vue'
import { mountPageBackgroundLayer } from './page-background-layer'
import { staticAssetImageSource } from '@/core/assets/asset-state'
import { ChevronLeft, ChevronRight } from '@lucide/vue'
import ErrorBoundary from '@/core/ui/ErrorBoundary.vue'
import WidgetPanelSlot from '@/modules/dashboard/components/shell/WidgetPanelSlot.vue'
import { useLayoutStore } from '@/modules/dashboard/model/layout/layout.store.ts'
import { useScaling } from '@/core/ui/use-scaling'
import { useCanvasMetrics } from '@/core/ui/use-canvas-metrics'
import { isTabletCompactViewport } from '@/core/config/viewport-breakpoints'
import { filterWidgetsForProfile } from '@/modules/dashboard/model/widget/profile-filter'
import type { PanelWidget } from '@/modules/dashboard/model/layout-config'
import { getSidebarWidgetClass } from '@/core/registry/widget-registry-meta'
import { resolveSidebarWidgetHeightPx } from '@/modules/dashboard/model/widget/panel-widget-height'
import { getSharedSidebarBackground, subscribeSharedSidebarBackground } from '../../model/sidebar-background'
import type { PageBackground } from '../../model/page-background'

const layoutStore = useLayoutStore()

/** 侧边栏页面背景。 */
const backgroundHostRef = ref<HTMLElement | null>(null)
/** 共享组件的背景（`null` = 当前仪表盘没有，回退到本地布局配置）。 */
const sharedSidebarBackground = ref<PageBackground | null>(getSharedSidebarBackground().background)

/** 实际生效的背景：共享组件优先，其次本地设置。 */
const activeSidebarBackground = computed<PageBackground | null>(
  () => sharedSidebarBackground.value ?? layoutStore.layoutConfig.sidebarBackground ?? null,
)

function renderSidebarBackground() {
  const host = backgroundHostRef.value
  if (!host) return
  host.replaceChildren()
  const background = activeSidebarBackground.value
  if (!background) return
  const layer = mountPageBackgroundLayer({
    background,
    canvas: { width: host.clientWidth || undefined, height: host.clientHeight || undefined },
    resolveAssetUrl: staticAssetImageSource,
    className: 'hb-page-background--sidebar',
  })
  if (layer) host.append(layer)
}

/** 监听**指纹**而不是整对象：递归监听会在任意属性写入时触发全量比对，而这里真正消费的只有 9 个标量（来源 / 预设 / 素材 / 透明度 / 布局 / 四个位置）。指纹相同就不重绘，重绘也只发生在背景真的变了的时候。 */
const sidebarBackgroundFingerprint = computed(() => {
  const background = activeSidebarBackground.value
  if (!background) return ''
  return [
    background.backgroundSource,
    background.preset,
    background.assetId,
    background.opacity,
    background.layoutMode,
    background.legacyPosition?.x,
    background.legacyPosition?.y,
    background.legacyPosition?.width,
    background.legacyPosition?.height,
  ].join('|')
})
watch(sidebarBackgroundFingerprint, () => renderSidebarBackground())
watch(backgroundHostRef, () => renderSidebarBackground())
/** 订阅「共享组件 → 侧边栏」桥接。 */
let unsubscribeSharedSidebarBackground: (() => void) | null = null
onMounted(() => {
  sharedSidebarBackground.value = getSharedSidebarBackground().background
  unsubscribeSharedSidebarBackground = subscribeSharedSidebarBackground(() => {
    sharedSidebarBackground.value = getSharedSidebarBackground().background
  })
})
onBeforeUnmount(() => {
  unsubscribeSharedSidebarBackground?.()
  unsubscribeSharedSidebarBackground = null
  backgroundHostRef.value?.replaceChildren()
})

/** 折叠状态持久化键：刷新后保持用户偏好 */
const COLLAPSE_STORAGE_KEY = 'homeos.right-sidebar.collapsed'
const collapsed = ref(readCollapsedState())

function readCollapsedState(): boolean {
  try {
    return readLocalStorageFlag(COLLAPSE_STORAGE_KEY)
  } catch {
    return false
  }
}

function toggleCollapse() {
  collapsed.value = !collapsed.value
  try {
    writeLocalStorage(COLLAPSE_STORAGE_KEY, collapsed.value ? '1' : '0')
  } catch {
    /* 隐私模式等场景写入失败不影响交互 */
  }
}

const { scalingEnabled } = useScaling(computed(() => layoutStore.layoutConfig.pageMaxWidth))
const { canvasWidth } = useCanvasMetrics()

const panelOuterStyle = computed(() => {
  if (collapsed.value) return { width: '0px' }
  let w = layoutStore.layoutConfig.rightPanelWidth || 260
  // 平板未开缩放：侧栏上限为画布 30%，避免在窄画布挤压户型图。基准用画布宽度而不是 window.innerWidth：流式模式下二者一致，缩放模式下窗口宽度会把宽敞的画布误判成紧凑档，把侧栏压窄。
  if (!scalingEnabled.value && isTabletCompactViewport(canvasWidth.value)) {
    w = Math.min(w, Math.round(canvasWidth.value * 0.3))
  }
  return { width: `${w}px` }
})

const props = defineProps({
  panelPosition: { type: String, default: 'right' },
  /** 智能管家面板是否占位：为 true 时用面板替换部件内容（参考实现同形态） */
  agentOpen: { type: Boolean, default: false },
  /** 微件类型 → 组件 / 默认 props 的解析器，由 app 装配层注入。为什么不直接 import `@/app/widget-registry`：那张表把 features 下的组件聚成注册表，属于装配层职责；features 反向依赖 app 会破坏分层 DAG（app → features → domain → kernel）。 */
  resolveWidgetComponent: {
    type: Function as PropType<(type: string) => Component | null>,
    required: true,
  },
  resolveWidgetProps: {
    type: Function as PropType<(type: string, widget: { config?: Record<string, unknown> }) => Record<string, unknown>>,
    required: true,
  },
})

const visiblePanelWidgets = computed(() =>
  filterWidgetsForProfile(layoutStore.activeProfileId, layoutStore.layoutConfig.rightPanelWidgets || []).filter(
    (w) => w.visible !== false && props.resolveWidgetComponent(w.type),
  ),
)

const emit = defineEmits<{
  (e: 'open-group', domain: string, sensors: unknown): void
}>()

/** 面板要占位时先展开：否则 aside 不渲染，用户点了「智能管家」什么也看不到 */
watch(
  () => props.agentOpen,
  (open) => {
    if (open) collapsed.value = false
  },
  { immediate: true },
)

function onOpenGroup(domain: string, sensors: unknown) {
  emit('open-group', domain, sensors)
}

const isLeft = computed(() => props.panelPosition === 'left')

/** 折叠按钮图标方向：右停靠：展开 → ▷(right=折叠方向) | 折叠 → ◁(left=展开方向) 左停靠：展开 → ◁(left=折叠方向) | 折叠 → ▷(right=展开方向) 规则：isLeft ^ collapsed → show left arrow */
const collapseIcon = computed(() => {
  return isLeft.value !== collapsed.value ? 'left' : 'right'
})

function getWidgetClass(type: string) {
  return getSidebarWidgetClass(type)
}

/** 已解析出明确像素高度（自定义或类型预设）；时钟无自定义时为 false */
function hasCustomHeight(widget: PanelWidget) {
  return resolveSidebarWidgetHeightPx(widget.type, widget?.config?.cardHeight) > 0
}

/** 恢复预设与自定义使用同一套高度：有 cardHeight 用自定义，否则用类型预设。解析结果为 0（内容自适应，如时钟）时不锁定像素高度，仅保留.info-card--widget 的全局下限，由面板整体 overflow:auto 兜底滚动。 */
function getWidgetStyle(widget: PanelWidget) {
  const h = resolveSidebarWidgetHeightPx(widget.type, widget?.config?.cardHeight)
  if (!(h > 0)) return { flex: 'none' }
  const px = `${h}px`
  return { flex: 'none', height: px, minHeight: px, maxHeight: px }
}
</script>

<style scoped src="@/modules/dashboard/styles/shell-dashboard.css"></style>
