<template>
  <Teleport :to="teleportTarget" :disabled="teleportDisabled">
    <Transition name="hos-modal">
      <!-- 用原生 <dialog>.showModal()：工作室里大量业务弹窗也是 modal dialog，
           普通 fixed 浮层进不了 top layer，会被挡在后面，看起来像按钮没反应。 -->
      <dialog
        v-if="chrome.activeConfirm"
        ref="rootRef"
        class="hos-modal-root"
        aria-labelledby="hos-confirm-title"
        aria-describedby="hos-confirm-message"
        @click.self="chrome.resolveConfirm(false)"
        @cancel.prevent="chrome.resolveConfirm(false)"
      >
        <div class="hos-modal-backdrop" />
        <div
          ref="panelRef"
          class="hos-modal-panel hos-modal-panel--sm"
          :class="chrome.activeConfirm.type === 'danger' ? 'hos-modal-panel--danger' : ''"
        >
          <div class="hos-modal-head">
            <h3 id="hos-confirm-title" class="hos-modal-title">{{ chrome.activeConfirm.title }}</h3>
            <button
              type="button"
              class="hos-modal-close"
              :aria-label="'关闭'"
              @click="chrome.resolveConfirm(false)"
            >
              &times;
            </button>
          </div>
          <div class="hos-modal-body">
            <p id="hos-confirm-message">{{ chrome.activeConfirm.message }}</p>
          </div>
          <div class="hos-modal-footer">
            <button
              type="button"
              class="hos-modal-btn hos-modal-btn--ghost"
              @click="chrome.resolveConfirm(false)"
            >
              {{ chrome.activeConfirm.cancelText }}
            </button>
            <button
              type="button"
              class="hos-modal-btn"
              :class="
                chrome.activeConfirm.type === 'danger'
                  ? 'hos-modal-btn--danger'
                  : 'hos-modal-btn--primary'
              "
              @click="chrome.resolveConfirm(true)"
            >
              {{ chrome.activeConfirm.confirmText }}
            </button>
          </div>
        </div>
      </dialog>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
/** 与 VNotification 配合使用：Enter 确认、Escape 取消，打开时锁定 body 滚动。 */
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useChromeStore } from '../../state/chrome-store'
import { useFocusTrap } from '@/core/ui/use-focus-trap'
import { useBackgroundInert } from '@/core/ui/use-background-inert'
import { useBodyScrollLock } from '@/core/ui/use-body-scroll-lock'
import { useEscLayer } from '@/core/ui/use-esc-stack'
import { useShellTeleportTarget } from '@/core/ui/shell/use-shell-teleport-target'
const chrome = useChromeStore()
const { teleportTarget, shellTeleportPending } = useShellTeleportTarget()
const teleportDisabled = shellTeleportPending
const rootRef = ref<HTMLDialogElement | null>(null)
const panelRef = ref(null)
// 焦点陷阱激活条件：存在激活的确认弹窗
const trapActive = computed(() => !!chrome.activeConfirm)
useFocusTrap(panelRef, trapActive)
useBackgroundInert(panelRef, trapActive)

/** 把确认框推进 top layer，才能盖住其它 `showModal()` 打开的原生对话框。 */
async function openConfirmDialog() {
  await nextTick()
  const dialog = rootRef.value
  if (!(dialog instanceof HTMLDialogElement) || dialog.open) return
  try {
    dialog.showModal()
  } catch {
    dialog.show()
  }
}

/**
 * 防误确认窗口（毫秒）。
 * 弹窗常由「刚刚按下 Enter/Space 的那次交互」间接触发（如按钮激活后异步弹确认），
 * 键盘事件仍可能在同一帧落到 window 上；再加上长按 Enter 的自动重复，
 * 会直接把「确定」按掉。打开后的这段时间内忽略确认键，只接受 Escape。
 */
const CONFIRM_GUARD_MS = 350
/** 弹窗打开的时间戳；0 表示当前没有弹窗。 */
let openedAt = 0

watch(
  trapActive,
  (isActive) => {
    openedAt = isActive ? Date.now() : 0
    if (isActive) void openConfirmDialog()
  },
  { immediate: true },
)

/**
 * 全局键盘事件处理：Enter 确认（Escape 走全局 Esc 层级栈，见下方 useEscLayer）。
 * @param e 键盘事件
 */
function onKeyDown(e: KeyboardEvent) {
  if (!chrome.activeConfirm) return
  if (e.key !== 'Enter') return
  // 危险档（删除 / 撤销授权等）必须点击确认：Enter 与「刚才那次回车」无法区分，
  // 误判代价不可逆，这里直接不响应键盘确认。
  if (chrome.activeConfirm.type === 'danger') return
  if (Date.now() - openedAt < CONFIRM_GUARD_MS) return
  chrome.resolveConfirm(true)
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown)
})

// Esc 取消：入全局 Esc 层级栈，只关栈顶那一层。
// 确认框可以叠在查看器/抽屉/下拉之上，若各自都响应 window 上的 Esc，一次按键会关掉多层。
useEscLayer(trapActive, () => chrome.resolveConfirm(false))

// 弹窗打开时锁定 body 滚动（引用计数，与同一时刻的其它浮层共享锁）
useBodyScrollLock(trapActive, '全局确认框')
</script>