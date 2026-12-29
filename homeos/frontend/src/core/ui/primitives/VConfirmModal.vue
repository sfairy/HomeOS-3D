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
        @click.self="chrome.resolveConfirm(false, 'dismiss')"
        @cancel.prevent="chrome.resolveConfirm(false, 'dismiss')"
      >
        <div class="hos-modal-backdrop" />
        <div
          ref="panelRef"
          class="hos-modal-panel hos-modal-panel--sm hos-confirm"
          :class="panelToneClass"
        >
          <div class="hos-confirm-main">
            <div class="hos-confirm-icon" aria-hidden="true">
              <ShieldAlert v-if="confirmTone === 'danger'" class="hos-confirm-icon__svg" />
              <AlertTriangle v-else-if="confirmTone === 'warning'" class="hos-confirm-icon__svg" />
              <CircleHelp v-else class="hos-confirm-icon__svg" />
            </div>
            <div class="hos-confirm-copy">
              <h3 id="hos-confirm-title" class="hos-modal-title">{{ chrome.activeConfirm.title }}</h3>
              <p id="hos-confirm-message" class="hos-confirm-message">{{ chrome.activeConfirm.message }}</p>
            </div>
            <button
              type="button"
              class="hos-modal-close"
              :aria-label="'关闭'"
              @click="chrome.resolveConfirm(false, 'dismiss')"
            >
              <X class="hos-confirm-close__svg" />
            </button>
          </div>
          <div class="hos-modal-footer">
            <button
              type="button"
              class="hos-modal-btn hos-modal-btn--ghost"
              @click="chrome.resolveConfirm(false, 'cancel')"
            >
              {{ chrome.activeConfirm.cancelText }}
            </button>
            <button
              type="button"
              class="hos-modal-btn"
              :class="confirmBtnClass"
              @click="chrome.resolveConfirm(true, 'confirm')"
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
import { AlertTriangle, CircleHelp, ShieldAlert, X } from '@lucide/vue'
import { useChromeStore } from '../../state/chrome-store'
import { useFocusTrap } from '@/core/ui/use-focus-trap'
import { useBackgroundInert } from '@/core/ui/use-background-inert'
import { useBodyScrollLock } from '@/core/ui/use-body-scroll-lock'
import { useEscLayer } from '@/core/ui/use-esc-stack'
import { useShellTeleportTarget } from '@/core/ui/shell/use-shell-teleport-target'
const chrome = useChromeStore()
const { teleportTarget, shellTeleportPending, refreshShellTeleport } = useShellTeleportTarget()
const teleportDisabled = shellTeleportPending
const rootRef = ref<HTMLDialogElement | null>(null)
const panelRef = ref(null)
// 焦点陷阱激活条件：存在激活的确认弹窗
const trapActive = computed(() => !!chrome.activeConfirm)
useFocusTrap(panelRef, trapActive)
useBackgroundInert(panelRef, trapActive)

/** 兼容历史调用点里的 warn / warning 两种写法。 */
const confirmTone = computed(() => {
  const type = chrome.activeConfirm?.type
  if (type === 'danger') return 'danger'
  if (type === 'warning' || type === 'warn') return 'warning'
  return 'primary'
})

const panelToneClass = computed(() => {
  if (confirmTone.value === 'danger') return 'hos-modal-panel--danger hos-confirm--danger'
  if (confirmTone.value === 'warning') return 'hos-modal-panel--amber hos-confirm--warning'
  return 'hos-confirm--primary'
})

const confirmBtnClass = computed(() => {
  if (confirmTone.value === 'danger') return 'hos-modal-btn--danger'
  if (confirmTone.value === 'warning') return 'hos-modal-btn--warning'
  return 'hos-modal-btn--primary'
})

/** 把确认框推进 top layer，才能盖住其它 `showModal()` 打开的原生对话框。 */
function promoteConfirmDialog() {
  const dialog = rootRef.value
  if (!(dialog instanceof HTMLDialogElement) || !chrome.activeConfirm) return false
  if (dialog.open && dialog.matches(':modal')) return true
  try {
    // 启动阶段偶发只能 `show()`：非模态对话框不进 top layer，首屏 splash 会挡住点击。
    if (dialog.open) dialog.close()
    dialog.showModal()
    return dialog.matches(':modal')
  } catch {
    if (!dialog.open) {
      try {
        dialog.show()
      } catch {
        /* 节点尚未挂上时下一轮再试 */
      }
    }
    return false
  }
}

async function openConfirmDialog() {
  refreshShellTeleport()
  await nextTick()
  if (promoteConfirmDialog()) return
  await nextTick()
  if (promoteConfirmDialog()) return
  requestAnimationFrame(() => {
    if (promoteConfirmDialog()) return
    window.setTimeout(() => {
      promoteConfirmDialog()
    }, 50)
  })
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

watch(teleportTarget, () => {
  if (chrome.activeConfirm) void openConfirmDialog()
})

/**
 * 全局键盘事件处理：Enter 确认（Escape 走全局 Esc 层级栈，见下方 useEscLayer）。
 * @param e 键盘事件
 */
function onKeyDown(e: KeyboardEvent) {
  if (!chrome.activeConfirm) return
  if (e.key !== 'Enter') return
  // 危险 / 警告档必须点击确认：Enter 与「刚才那次回车」无法区分，
  // 误判代价不可逆，这里直接不响应键盘确认。
  if (confirmTone.value === 'danger' || confirmTone.value === 'warning') return
  if (Date.now() - openedAt < CONFIRM_GUARD_MS) return
  chrome.resolveConfirm(true, 'confirm')
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown)
})

// Esc 视为关闭（dismiss）；布局草稿恢复确认框会把用户主动关闭同样当作「不恢复」清掉草稿，
// 仅被其它确认框顶掉（replaced）时保留。
useEscLayer(trapActive, () => chrome.resolveConfirm(false, 'dismiss'))

// 弹窗打开时锁定 body 滚动（引用计数，与同一时刻的其它浮层共享锁）
useBodyScrollLock(trapActive, '全局确认框')
</script>
