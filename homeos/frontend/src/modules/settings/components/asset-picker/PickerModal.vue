<template>
  <Teleport :to="teleportTarget" :disabled="teleportDisabled">
    <Transition name="hos-modal">
      <div v-if="isOpen" ref="rootRef" class="hos-modal-root">
        <div class="hos-modal-backdrop" aria-hidden="true" @click="$emit('close')" />
        <div
          ref="panelRef"
          class="hos-modal-panel hos-modal-panel--lg"
          role="dialog"
          aria-modal="true"
          aria-labelledby="asset-picker-title"
        >
          <div class="hos-modal-head">
            <div class="hos-modal-head-left">
              <div class="hos-modal-head-icon hos-modal-head-icon--blue">
                <Images class="wk-w-20 wk-h-20" />
              </div>
              <div>
                <h3 id="asset-picker-title" class="hos-modal-title">背景图拾取器</h3>
                <p class="hos-modal-subtitle">浏览并点选仪表盘背景图素材</p>
              </div>
            </div>
            <div class="wk-flex wk-items-center wk-gap-2">
              <span v-if="selectedCount > 0" class="selected-badge">
                {{ `已选 ${selectedCount} 项` }}
              </span>
              <button
                type="button"
                class="hos-modal-close"
                :aria-label="'关闭'"
                @click="$emit('close')"
              >
                <X class="wk-w-20 wk-h-20" />
              </button>
            </div>
          </div>

          <div class="hos-modal-body hos-modal-body--flush hos-modal-body--no-scroll picker-body">
            <AssetManager
              v-if="isOpen"
              :is-picker="true"
              @select="onSelect"
            />
          </div>

          <div class="hos-modal-footer picker-footer">
            <div class="picker-footer-hint">
              <MousePointer2 class="wk-w-16 wk-h-16" />
              <span>选择图片自动填充路径</span>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import '../../model/asset-picker/asset-picker-style-loader'
/** 以模态形式承载 AssetManager（拾取器模式）。 */
import { ref, computed, defineAsyncComponent, watch } from 'vue'
import { X, Images, MousePointer2 } from '@lucide/vue'
import { useKeepAliveGate } from '@/core/ui/use-keep-alive-gate'
import { useShellTeleportTarget } from '@/core/ui/shell/use-shell-teleport-target'
import { useFocusTrap } from '@/core/ui/use-focus-trap'
import { useEscLayer } from '@/core/ui/use-esc-stack'
import { useBackgroundInert } from '@/core/ui/use-background-inert'
import { useBodyScrollLock } from '@/core/ui/use-body-scroll-lock'

// 异步加载 AssetManager，避免首屏打包体积过大
const AssetManager = defineAsyncComponent(() => import('@/modules/settings/components/asset-picker/AssetManager.vue'))
const props = defineProps({
  /** 是否打开 */
  isOpen: { type: Boolean },
})

const emit = defineEmits(['close', 'select'])
const { teleportDisabled: keepAliveTeleportDisabled } = useKeepAliveGate()
const { teleportTarget, shellTeleportPending } = useShellTeleportTarget()
const teleportDisabled = computed(() => keepAliveTeleportDisabled.value || shellTeleportPending.value)

watch(keepAliveTeleportDisabled, (disabled) => {
  if (disabled && props.isOpen) emit('close')
})

/** 浮层最外层节点与面板：焦点陷阱管面板，背景隔离要的是整层（含背板）。 */
const rootRef = ref(null)
const panelRef = ref(null)
/** 浮层可见性：焦点陷阱 / Esc 层级 / 背景隔离 / 滚动锁共用同一判据。 */
const isActive = computed(() => !!props.isOpen)

useFocusTrap(panelRef, isActive)
// Esc 关掉拾取器：它是「选素材」的中途步骤，取消入口只有右上角那个关闭按钮。
useEscLayer(isActive, () => emit('close'))
useBackgroundInert(rootRef, isActive)
useBodyScrollLock(isActive, '素材拾取器')

/** 已选项目数量（每次 AssetManager 触发 select 时累加） */
const selectedCount = ref(0)

/**
 * 拾取回调：累加已选计数并向上 emit select 事件
 * @param {*} value 选中的资源值（路径或对象）
 */
function onSelect(value: unknown) {
  selectedCount.value++
  emit('select', value)
}
</script>

