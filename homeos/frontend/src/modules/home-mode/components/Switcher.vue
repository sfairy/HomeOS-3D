<!-- 家庭模式总装切换器组件。 -->
<script setup>
/** 通过 useHomeModeSwitcher 组合式函数管理模式列表、当前模式、在场人员等状态； */
import { computed, nextTick, watch } from 'vue'
import { useHomeModeSwitcher } from '@/modules/home-mode/composables/use-mode-switcher'
import { useEscLayer } from '@/core/ui/use-esc-stack'
import PresenceBadge from '@/modules/home-mode/components/PresenceBadge.vue'
import SwitcherTrigger from '@/modules/home-mode/components/SwitcherTrigger.vue'
import SwitcherMenu from '@/modules/home-mode/components/SwitcherMenu.vue'
import '@/modules/home-mode/styles/switcher.css'

const props = defineProps({
  /** HA 断线 / 陈旧 / 重连中：禁止切换模式，但保留「退出模式」以便强制退出恢复 */
  controlBlocked: { type: Boolean, default: false },
})

// 模式切换核心状态与方法，由组合式函数统一管理
const {
  rootRef,
  menuRef,
  open,
  showAwayButton,
  showHomeMode,
  singleActiveMode,
  menuPlacement,
  menuStyle,
  menuTeleportTarget,
  menuTeleportDisabled,
  modes,
  baseModes,
  overlayModes,
  activeMode,
  primaryActiveMode,
  activeModeIds,
  activeSettleHints,
  loading,
  acting,
  activeLoadError,
  label,
  activeLabelTitle,
  modeIcon,
  presenceHome,
  modeContext,
  presenceMembers,
  showPresenceBadge,
  showPresenceEmpty,
  presenceSummary,
  presenceAtHomeCount,
  presenceTipOpen,
  pendingRestoreModes,
  selectMode,
  toggleOff,
  restorePendingMode,
  togglePresenceTip,
  toggleMenuOpen,
} = useHomeModeSwitcher()

/** 两项配置都关闭时不渲染空胶囊，避免顶栏留下无内容的玻璃壳 */
const hasContent = computed(() => showAwayButton.value || showHomeMode.value)

function triggerEl() {
  return rootRef.value?.querySelector('.home-mode-switcher__btn') ?? null
}
function presenceEl() {
  return rootRef.value?.querySelector('.home-mode-switcher__presence') ?? null
}

/** 打开下拉后把焦点送入菜单，键盘用户可直接操作 */
function focusFirstMenuControl() {
  nextTick(() => {
    if (!open.value) return
    const first = menuRef.value?.querySelector('button:not(:disabled), a[href]')
    first?.focus()
  })
}

watch(open, (isOpen) => {
  if (isOpen) focusFirstMenuControl()
})

useEscLayer(open, () => {
  open.value = false
  nextTick(() => triggerEl()?.focus())
})

useEscLayer(presenceTipOpen, () => {
  presenceTipOpen.value = false
  nextTick(() => presenceEl()?.focus())
})

/**
 * 注册下拉菜单 DOM 引用通过函数式 ref 将子组件内部的菜单根节点绑定到 menuRef，供外部点击外部关闭等逻辑使用
 * @param {HTMLElement|null} el
 */
function registerMenuRef(el) {
  menuRef.value = el
}
</script>

<template>
  <div v-if="hasContent" ref="rootRef" class="home-mode-switcher">
    <span
      v-if="showAwayButton && modeContext.calendarAway"
      class="home-mode-switcher__away"
      :title="'日历标记外出中'"
    >
      {{ '外出' }}
    </span>
    <PresenceBadge
      v-if="showAwayButton"
      :show-presence-badge="showPresenceBadge"
      :show-presence-empty="showPresenceEmpty"
      :presence-home="presenceHome"
      :presence-summary="presenceSummary"
      :presence-tip-open="presenceTipOpen"
      :presence-members="presenceMembers"
      :presence-at-home-count="presenceAtHomeCount"
      :mode-menu-open="open"
      @toggle="togglePresenceTip"
    />
    <SwitcherTrigger
      v-if="showHomeMode"
      :active-mode="primaryActiveMode"
      :loading="loading"
      :acting="acting"
      :control-blocked="props.controlBlocked"
      :label="label"
      :label-title="activeLabelTitle"
      :mode-icon="modeIcon"
      :menu-open="open"
      @toggle="toggleMenuOpen"
    />
    <SwitcherMenu
      v-if="showHomeMode"
      :open="open"
      :menu-placement="menuPlacement"
      :menu-style="menuStyle"
      :teleport-target="menuTeleportTarget"
      :teleport-disabled="menuTeleportDisabled"
      :loading="loading"
      :modes="modes"
      :base-modes="baseModes"
      :overlay-modes="overlayModes"
      :active-mode="primaryActiveMode"
      :active-mode-ids="activeModeIds"
      :active-settle-hints="activeSettleHints"
      :single-active-mode="singleActiveMode"
      :mode-context="modeContext"
      :acting="acting"
      :control-blocked="props.controlBlocked"
      :state-error="activeLoadError"
      :pending-restore="pendingRestoreModes"
      :register-menu-ref="registerMenuRef"
      @select-mode="selectMode"
      @toggle-off="toggleOff"
      @restore-pending="restorePendingMode"
    />
  </div>
</template>
