<template>
  <Teleport :to="teleportTarget" :disabled="teleportDisabled">
    <Transition name="hos-modal">
      <div v-if="isOpen" ref="rootRef" class="hos-modal-root">
        <div class="hos-modal-backdrop" aria-hidden="true" @click="$emit('close')" />
        <div
          ref="panelRef"
          class="hos-modal-panel hos-modal-panel--lg hos-modal-panel--asset"
          role="dialog"
          aria-modal="true"
          aria-labelledby="asset-manager-title"
        >
          <div class="hos-modal-head">
            <div class="hos-modal-head-left">
              <div class="hos-modal-head-icon hos-modal-head-icon--blue">
                <Images class="wk-w-20 wk-h-20" />
              </div>
              <div>
                <h3 id="asset-manager-title" class="hos-modal-title">{{ title }}</h3>
                <p v-if="description" class="hos-modal-subtitle">{{ description }}</p>
              </div>
            </div>
            <button type="button" class="hos-modal-close" aria-label="关闭" @click="$emit('close')">
              <X class="wk-w-20 wk-h-20" />
            </button>
          </div>

          <div
            class="hos-modal-body hos-modal-body--flush hos-modal-body--no-scroll asset-manager-modal__body"
          >
            <AssetManager v-if="isOpen" :is-picker="false" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import '../../model/asset-picker/asset-picker-style-loader'
import { defineAsyncComponent, computed, ref, watch } from 'vue'
import { X, Images } from '@lucide/vue'
import { useKeepAliveGate } from '@/core/ui/use-keep-alive-gate'
import { useShellTeleportTarget } from '@/core/ui/shell/use-shell-teleport-target'
import { useFocusTrap } from '@/core/ui/use-focus-trap'
import { useEscLayer } from '@/core/ui/use-esc-stack'
import { useBackgroundInert } from '@/core/ui/use-background-inert'
import { useBodyScrollLock } from '@/core/ui/use-body-scroll-lock'

// 异步加载 AssetManager，避免首屏打包体积过大
const AssetManager = defineAsyncComponent(() => import('@/modules/settings/components/asset-picker/AssetManager.vue'))

const props = defineProps({
  isOpen: { type: Boolean, default: false },
  title: { type: String, required: true },
  description: { type: String, default: '' },
})

const emit = defineEmits(['close'])
const { teleportDisabled: keepAliveTeleportDisabled } = useKeepAliveGate()
const { teleportTarget, shellTeleportPending } = useShellTeleportTarget()
const teleportDisabled = computed(() => keepAliveTeleportDisabled.value || shellTeleportPending.value)

// keep-alive 网关把宿主页冻结成快照时，弹窗的 Teleport 目标会失效：直接关闭，避免挂在失效节点上。
watch(keepAliveTeleportDisabled, (disabled) => {
  if (disabled && props.isOpen) emit('close')
})

/** 浮层最外层节点与面板：焦点陷阱管面板，背景隔离要的是整层（含背板）。 */
const rootRef = ref(null)
const panelRef = ref(null)
/** 浮层可见性：焦点陷阱 / Esc 层级 / 背景隔离 / 滚动锁共用同一判据。 */
const isActive = computed(() => !!props.isOpen)

useFocusTrap(panelRef, isActive)
// Esc 关掉素材管理器：它是一个独立的全屏工作区，没有 Esc 就只能点右上角关闭。
useEscLayer(isActive, () => emit('close'))
useBackgroundInert(rootRef, isActive)
useBodyScrollLock(isActive, '素材管理器')
</script>

