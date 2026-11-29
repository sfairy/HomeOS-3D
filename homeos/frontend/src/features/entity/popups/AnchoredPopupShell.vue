/** 锚定弹窗外壳（底层承载组件） */
<template>
  <!-- centered 模式：内联渲染，不经过 Teleport -->
  <div
    v-if="centered"
    ref="shellRef"
    role="dialog"
    :aria-modal="trapActive ? 'true' : undefined"
    :aria-label="ariaLabel || undefined"
    :class="innerClasses"
    :style="innerStyle"
    @click.stop
    @mousedown.stop
    @mouseup.stop
    @touchstart.stop.passive
    @touchend.stop
    v-swipe-close="innerSwipeClose ? () => $emit('close') : undefined"
  >
    <button
      v-if="closeClass"
      type="button"
      :class="closeClass"
      :aria-label="'关闭'"
      @click="$emit('close')"
    >
      <X class="w-4 h-4" />
    </button>
    <slot />
  </div>
  <!-- 默认模式：Teleport 到全局挂载点，按锚点定位 -->
  <Teleport v-else :to="teleportTarget" :disabled="teleportDisabled">
    <div
      ref="shellRef"
      role="dialog"
      :aria-modal="trapActive ? 'true' : undefined"
      :aria-label="ariaLabel || undefined"
      :class="wrapperClasses"
      v-bind="passthroughAttrs"
      :style="wrapperStyle"
      @click.stop
      @mousedown.stop
      @mouseup.stop
      @touchstart.stop.passive
      @touchend.stop
      v-swipe-close="() => $emit('close')"
    >
      <div v-if="useAnchor" class="popup-arrow" :style="arrowStyle" />
      <div
        :class="innerClasses"
        :style="innerStyle"
        v-swipe-close="innerSwipeClose ? () => $emit('close') : undefined"
      >
        <button
          v-if="closeClass"
          type="button"
          :class="closeClass"
          :aria-label="'关闭'"
          @click="$emit('close')"
        >
          <X class="w-4 h-4" />
        </button>
        <slot />
      </div>
    </div>
  </Teleport>
</template>
<script setup>
import { computed, inject, onBeforeUnmount, onMounted, ref, useAttrs } from 'vue'
import { X } from '@lucide/vue'
import { useEntityPopupAnchor } from '@/domain/entity/popup/use-entity-popup-anchor'
import { useKeepAliveGate } from '@/kernel/ui/use-keep-alive-gate'
import { installPopupHistoryGuard } from '@/kernel/ui/use-popup-history-guard'
import { useShellTeleportTarget } from '@/kernel/ui/shell/use-shell-teleport-target'
import { useBackgroundInert } from '@/kernel/ui/use-background-inert'
import { useBodyScrollLock } from '@/kernel/ui/use-body-scroll-lock'
import { useEscLayer } from '@/kernel/ui/use-esc-stack'

// 关闭 inheritAttrs，attrs 由 passthroughAttrs 手动透传到 wrapper
defineOptions({ inheritAttrs: false })

const attrs = useAttrs()
const { teleportDisabled: keepAliveTeleportDisabled } = useKeepAliveGate()
const { teleportTarget, shellTeleportPending } = useShellTeleportTarget()
const teleportDisabled = computed(() => keepAliveTeleportDisabled.value || shellTeleportPending.value)

const props = defineProps({
  // 锚点百分比横坐标（0-100），用于百分比定位模式
  xPct: { type: [Number, String], default: 50 },
  // 锚点百分比纵坐标（0-100），用于百分比定位模式
  yPct: { type: [Number, String], default: 50 },
  // 固定像素锚点横坐标，非 null 时启用 fixed 锚点模式
  anchorX: { type: Number, default: null },
  // 固定像素锚点纵坐标，非 null 时启用 fixed 锚点模式
  anchorY: { type: Number, default: null },
  // 弹窗宽度（像素），用于边界翻转计算
  width: { type: Number, required: true },
  // 弹窗高度（像素），用于边界翻转计算
  height: { type: Number, required: true },
  // 弹窗与视口边缘的最小间距
  margin: { type: Number, default: 16 },
  // inner 容器的自定义类名
  innerClass: { type: [String, Array], default: '' },
  // 关闭按钮类名，为空则不渲染关闭按钮
  closeClass: { type: String, default: '' },
  // inner 区域是否独立启用滑动关闭（媒体弹窗内部滚动时为 false）
  innerSwipeClose: { type: Boolean, default: false },
  /** 百分比锚点时箭头挂在 inner（媒体弹窗）；fixed 锚点始终用 wrapper 上的 .popup-arrow */
  pointerOnInner: { type: Boolean, default: false },
  // inner 容器的内联样式
  innerStyle: { type: Object, default: () => ({}) },
  /** 可访问性：弹窗语义标签（读屏播报） */
  ariaLabel: { type: String, default: '' },
  /** 可访问性：启用焦点陷阱与 Escape 关闭（默认开启） */
  trapFocus: { type: Boolean, default: true },
  /**
   * 是否以「模态」方式呈现。
   *
   * 不传时跟随 `centered`：居中渲染是列表/详情页里的真弹窗（背景该被隔离），
   * 锚定在设备磁贴旁的是**弹层（popover）**——它从磁贴长出来，背景仍是用户
   * 正在操作的内容，声明 `aria-modal` 会让读屏谎称「背景不可用」。
   * 因此只有模态态才取滚动锁、隔离背景、并且对读屏声明 aria-modal。
   */
  modal: { type: Boolean, default: undefined },
})

const emit = defineEmits(['close'])

// 上层可通过 provide('entityPopupCentered', true) 切换为居中内联模式
const centered = inject('entityPopupCentered', false)

/** 模态判定：显式 `modal` 优先，否则居中模式即模态。 */
const isModal = computed(() => (props.modal === undefined ? Boolean(centered) : props.modal))
/** 当前是否需要接管焦点（模态 + trapFocus）。 */
const trapActive = computed(() => isModal.value && props.trapFocus)

// 计算锚点定位：useAnchor 标识是否使用 fixed 锚点；anchorStyle 为 wrapper 定位样式；
// popupClass 为根据方位/翻转结果附加的类名集合；arrowStyle 为箭头位置样式
const { useAnchor, anchorStyle, popupClass, arrowStyle } = useEntityPopupAnchor(
  props,
  () => props.width,
  () => props.height,
  props.margin,
)

/**
 * wrapper 容器类名集合
 * 合并：基础类 + 透传 class + 指针目标类 + fixed 锚点类 + 方位类
 * @returns {string[]}
 */
const wrapperClasses = computed(() => {
  const classes = ['popup-anchored', 'popup-wrapper']
  if (attrs.class) classes.push(attrs.class)
  // 非媒体弹窗（pointerOnInner=false）时，wrapper 承载指针/箭头目标
  if (!props.pointerOnInner) classes.push('popup-pointer-target')
  if (useAnchor.value) classes.push('popup-wrapper--fixed')
  classes.push(...popupClass.value)
  return classes
})

/**
 * inner 容器类名集合
 * 媒体弹窗在百分比模式下将指针目标挂到 inner
 * @returns {string[]}
 */
const innerClasses = computed(() => {
  const classes = [props.innerClass]
  if (props.pointerOnInner && !useAnchor.value) classes.push('popup-pointer-target')
  return classes
})

/**
 * 透传给 wrapper 的属性集合
 * 剔除 class 与 style（class 已并入 wrapperClasses，style 由 wrapperStyle 接管）
 * @returns {Object}
 */
const passthroughAttrs = computed(() => {
  const { class: _class, style: _style, ...rest } = attrs
  return rest
})

// wrapper 定位样式直接取锚点计算结果
const wrapperStyle = computed(() => anchorStyle.value)

// 弹窗可访问性：焦点陷阱 + Escape 关闭
const shellRef = ref(null)
/** 弹窗打开前的活动元素，关闭时恢复焦点 */
let previousFocus = null
/** 历史哨兵的卸载函数（返回键关闭弹层用） */
let releasePopupHistory = null

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])'
/** 初始焦点优先落在这类元素上：用户打开弹窗首先想操作的就是它们。 */
const PREFERRED_FOCUS_SELECTOR = 'input:not([type="hidden"]), textarea, select, [autofocus]'

/**
 * 模态态的生命周期接线。
 *
 * 三件事必须一起做，缺一个就只是「看起来像模态」：
 * - 背景 `inert`：读屏不再念到背后内容、指针也点不到；
 * - 滚动锁：长弹窗打开时背景不会跟着滚；
 * - Esc 走全局层级栈：嵌套浮层时只关最上面那层。
 */
const inertState = computed(() => trapActive.value)
useBackgroundInert(shellRef, inertState)
useBodyScrollLock(inertState, 'AnchoredPopupShell')
// Esc 只跟 trapFocus 走，不跟模态走：锚定弹层（非模态）同样应能按 Esc 关闭，
// 这是它此前的行为，不能因为改成「模态才接管」而退化。
useEscLayer(
  computed(() => props.trapFocus),
  () => emit('close'),
)

function handleShellKeydown(e) {
  if (e.key !== 'Tab' || !props.trapFocus) return
  const root = shellRef.value
  if (!root) return
  const focusables = Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  )
  if (focusables.length === 0) {
    e.preventDefault()
    return
  }
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  if (e.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
}

onMounted(() => {
  // 返回键/侧滑关闭弹层而不是离开页面（见 usePopupHistoryGuard 的注释）。
  releasePopupHistory = installPopupHistoryGuard(() => emit('close'))
  const root = shellRef.value
  if (!root || !props.trapFocus) return
  previousFocus = document.activeElement
  // 允许整体接收焦点（focus()），但不进入 Tab 序列
  root.setAttribute('tabindex', '-1')
  root.addEventListener('keydown', handleShellKeydown)
  // 延迟聚焦，避免打断上层渲染动画/自动聚焦逻辑。
  // 顺序：优先可输入控件 → 容器内首个可聚焦元素 → 容器自身。
  // 直接 focus 容器会让键盘用户多按一次 Tab 才进内容，这是本组件此前的实际表现。
  requestAnimationFrame(() => {
    if (!root.isConnected || root.contains(document.activeElement)) return
    const preferred = root.querySelector(PREFERRED_FOCUS_SELECTOR)
    if (preferred instanceof HTMLElement && preferred.offsetParent !== null) {
      preferred.focus({ preventScroll: true })
      return
    }
    const firstFocusable = Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).find((el) => el.offsetParent !== null)
    if (firstFocusable) {
      firstFocusable.focus({ preventScroll: true })
      return
    }
    root.focus({ preventScroll: true })
  })
})

onBeforeUnmount(() => {
  releasePopupHistory?.()
  releasePopupHistory = null
  const root = shellRef.value
  root?.removeEventListener('keydown', handleShellKeydown)
  if (previousFocus && document.contains(previousFocus)) {
    previousFocus.focus({ preventScroll: true })
  }
  previousFocus = null
})
</script>

<style scoped>
@import '@/app/anchored-popup-shells.css';
</style>