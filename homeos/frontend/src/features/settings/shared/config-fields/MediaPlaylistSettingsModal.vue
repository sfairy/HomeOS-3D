<!--
  媒体播放列表设置弹窗。在高级参数中配置媒体播放列表部件的播放项，内嵌 PlaylistWidget 编辑器，
  支持焦点陷阱与 teleport 到 shell。
-->
<template>
  <Teleport :to="teleportTarget" :disabled="teleportDisabled">
    <div
      v-if="open"
      class="media-pl-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="media-pl-modal-title"
      aria-describedby="media-pl-modal-desc"
    >
      <div class="media-pl-modal__backdrop" aria-hidden="true" @click="emit('close')" />
      <div
        ref="panelRef"
        class="media-pl-modal__panel"
        tabindex="-1"
        @keydown.escape.prevent="emit('close')"
      >
        <header class="media-pl-modal__head">
          <div>
            <p class="media-pl-modal__eyebrow">{{ '专用设置页' }}</p>
            <h3 id="media-pl-modal-title" class="media-pl-modal__title">{{ '媒体播放列表' }}</h3>
            <p id="media-pl-modal-desc" class="media-pl-modal__desc">
              {{
                '选择 media_player 并查看/启动播放列表；变更会持久化到系统配置。也可在「微件管理」中将「播放列表」微件添加到侧栏。'
              }}
            </p>
          </div>
          <button
            type="button"
            class="media-pl-modal__close"
            :aria-label="'关闭'"
            @click="emit('close')"
          >
            <X class="w-4 h-4" />
          </button>
        </header>
        <div class="media-pl-modal__body">
          <MediaPlaylistWidget variant="settings" />
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { X } from '@lucide/vue'
import { PlaylistWidget as MediaPlaylistWidget } from '@/features/media'
import { useFocusTrap } from '@/kernel/ui/use-focus-trap'
import { useBackgroundInert } from '@/kernel/ui/use-background-inert'
import { useBodyScrollLock } from '@/kernel/ui/use-body-scroll-lock'
import { useShellTeleportTarget } from '@/kernel/ui/shell/use-shell-teleport-target'

const props = defineProps({
  open: { type: Boolean, default: false },
})

const emit = defineEmits(['close'])
const { teleportTarget, shellTeleportPending } = useShellTeleportTarget()
const teleportDisabled = shellTeleportPending
const panelRef = ref(null)

useFocusTrap(
  panelRef,
  computed(() => props.open),
)
useBackgroundInert(
  panelRef,
  computed(() => props.open),
)
useBodyScrollLock(
  computed(() => props.open),
  'MediaPlaylistSettingsModal',
)
</script>

<style src="./config-fields.css"></style>
