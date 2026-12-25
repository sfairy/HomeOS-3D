<template>
  <!-- LockModal 设置锁弹窗：访客模式下访问受限设置时弹出 PIN 验证 -->
  <Transition name="hos-modal">
    <div v-if="isOpen" ref="rootRef" class="hos-modal-root">
      <div class="hos-modal-backdrop" />
      <div
        ref="panelRef"
        class="hos-modal-panel hos-modal-panel--pin"
        role="dialog"
        aria-modal="true"
        :aria-label="'设置锁验证'"
        :class="{ 'lock-shake': isError }"
        v-swipe-close="() => emit('close')"
      >
        <div class="hos-modal-glow hos-modal-glow--blue" />
        <div class="hos-modal-glow hos-modal-glow--purple" />

        <div class="wk-relative wk-z-1 wk-flex wk-flex-col wk-items-center">
          <div
            class="wk-w-64 wk-h-64 wk-rounded-2xl wk-flex wk-items-center wk-justify-center wk-mb-5 wk-border wk-transition-all wk-duration-500"
            :class="
              isSuccess
                ? 'slm-success-bg slm-success-border slm-success-text'
                : isError
                  ? 'slm-error-bg slm-error-border slm-error-text'
                  : 'wk-bg-white-5 wk-border-white-10 slm-default-text'
            "
          >
            <svg
              v-if="isSuccess"
              class="wk-w-32 wk-h-32"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
              <polyline points="22 4 12 14.01 9 11.01" />
            </svg>
            <svg
              v-else
              class="wk-w-32 wk-h-32"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
          </div>

          <div class="wk-text-center wk-mb-2">
            <div class="hos-modal-title">
              {{ isSuccess ? '验证成功' : '系统访问限制' }}
            </div>
            <div class="hos-modal-eyebrow">
              {{ isSuccess ? '访问已授权' : '访客模式已激活 · 需要管理员 PIN' }}
            </div>
          </div>

          <div class="hos-modal-pin-dots">
            <div
              v-for="i in pinLength"
              :key="i"
              class="hos-modal-pin-dot"
              :class="{
                'hos-modal-pin-dot--filled': pin.length >= i && !isSuccess && !isError,
                'hos-modal-pin-dot--success': pin.length >= i && isSuccess,
                'hos-modal-pin-dot--error': pin.length >= i && isError,
              }"
            />
          </div>

          <div class="hos-modal-pin-grid wk-mb-2">
            <button
              v-for="n in 9"
              :key="n"
              type="button"
              class="hos-modal-pin-key"
              @click="appendDigit(String(n))"
            >
              {{ n }}
            </button>
            <button
              type="button"
              class="hos-modal-pin-key slm-default-text"
              aria-label="清除"
              @click="clearPin"
            >
              C
            </button>
            <button type="button" class="hos-modal-pin-key" @click="appendDigit('0')">0</button>
            <button
              v-if="pin.length >= 4 && pin.length < PIN_MAX_LENGTH"
              type="button"
              class="hos-modal-pin-key slm-default-text"
              aria-label="确认"
              @click="submitPin"
            >
              确认
            </button>
            <button
              type="button"
              class="hos-modal-pin-key slm-default-text"
              :aria-label="'退格'"
              @click="deleteDigit"
            >
              <svg
                class="wk-w-20 wk-h-20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z" />
                <line x1="18" y1="9" x2="12" y2="15" />
                <line x1="12" y1="9" x2="18" y2="15" />
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<script setup>
/** LockModal - 设置锁 PIN 码验证弹窗组件访客模式下访问受限设置前，要求用户输入 PIN 验证。PIN 校验通过 inject 注入（core 不得反向依赖业务 store）。 */
import { ref, watch, computed, inject, onUnmounted } from 'vue'
import { SETTINGS_LOCK_VERIFY_KEY } from '@/core/ui/settings-lock-key'
import { useFocusTrap } from '@/core/ui/use-focus-trap'
import { useEscLayer } from '@/core/ui/use-esc-stack'
import { useBackgroundInert } from '@/core/ui/use-background-inert'
import { useBodyScrollLock } from '@/core/ui/use-body-scroll-lock'
const props = defineProps({ isOpen: { type: Boolean } })
const emit = defineEmits(['close', 'success'])

/** 由调用方 provide：`(pin) => Promise<boolean>`，校验成功后同步解锁状态。 */
const verifyPin = inject(SETTINGS_LOCK_VERIFY_KEY, null)
const panelRef = ref(null)
/** 浮层最外层节点：焦点陷阱管面板，背景隔离要的是整层（含背板）。 */
const rootRef = ref(null)
/** 浮层可见性：焦点陷阱 / Esc 层级 / 背景隔离 / 滚动锁共用同一判据。 */
const isActive = computed(() => !!props.isOpen)

useFocusTrap(panelRef, isActive)
// Esc 关掉设置锁：不接层级栈的话，访客被 PIN 弹窗挡住时连 Esc 都退不出去。
useEscLayer(isActive, () => emit('close'))
useBackgroundInert(rootRef, isActive)
useBodyScrollLock(isActive, '设置锁验证')
const pin = ref('')
const isError = ref(false)
const isSuccess = ref(false)

// 圆点数量固定：不得按 PIN 长度渲染，否则会把位数泄露给旁观者。
const PIN_MAX_LENGTH = 6
const pinLength = computed(() => PIN_MAX_LENGTH)

let pinTimer = null

function appendDigit(d) {
  // 追加数字到 PIN，达到目标长度后触发自动校验
  if (pin.value.length < PIN_MAX_LENGTH) {
    pin.value += d
    isError.value = false
  }
}

function deleteDigit() {
  // 退格删除最后一位
  pin.value = pin.value.slice(0, -1)
  isError.value = false
}
function clearPin() {
  pin.value = ''
  isError.value = false
  isSuccess.value = false
}

watch(
  () => props.isOpen,
  (isOpenValue) => {
    if (isOpenValue) clearPin()
  },
)

/** 提交一次校验。校验在后端（PIN 只存哈希）；前端不知道真实位数，所以 4–5 位由用户点「确认」提交，6 位自动提交 —— 每多猜一位就多一次限流计数。 */
async function submitPin() {
  if (isSuccess.value || pin.value.length < 4) return
  const ok = verifyPin ? await verifyPin(pin.value) : false
  if (ok) {
    isSuccess.value = true
    if (pinTimer) clearTimeout(pinTimer)
    pinTimer = setTimeout(() => {
      emit('success')
      emit('close')
      pinTimer = null
    }, 600)
    return
  }
  isError.value = true
  if (pinTimer) clearTimeout(pinTimer)
  pinTimer = setTimeout(() => {
    isError.value = false
    pin.value = ''
    pinTimer = null
  }, 500)
}

watch(pin, (pinValue) => {
  // 满 6 位自动校验；4–5 位等用户点「确认」，避免把前缀当密码反复试错。
  if (pinValue.length === PIN_MAX_LENGTH) void submitPin()
})

onUnmounted(() => {
  // 组件卸载时清理未触发的定时器，避免回调泄漏
  if (pinTimer) clearTimeout(pinTimer)
})
</script>

<style scoped src="@/modules/settings/styles/shell-lock-modal.css"></style>
