<!-- 家庭模式总装切换器组件。 -->
<script setup>
/** 通过 useHomeModeSwitcher 组合式函数管理模式列表、当前模式、在场人员等状态； */
import { useHomeModeSwitcher } from '@/modules/home-mode/composables/use-mode-switcher'
import PresenceBadge from '@/modules/home-mode/components/PresenceBadge.vue'
import SwitcherTrigger from '@/modules/home-mode/components/SwitcherTrigger.vue'
import SwitcherMenu from '@/modules/home-mode/components/SwitcherMenu.vue'
import '@/modules/home-mode/styles/switcher.css'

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

/**
 * 注册下拉菜单 DOM 引用通过函数式 ref 将子组件内部的菜单根节点绑定到 menuRef，供外部点击外部关闭等逻辑使用
 * @param {HTMLElement|null} el
 */
function registerMenuRef(el) {
  menuRef.value = el
}
</script>

<template>
  <div ref="rootRef" class="home-mode-switcher">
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
      :label="label"
      :label-title="activeLabelTitle"
      :mode-icon="modeIcon"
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
      :state-error="activeLoadError"
      :pending-restore="pendingRestoreModes"
      :register-menu-ref="registerMenuRef"
      @select-mode="selectMode"
      @toggle-off="toggleOff"
      @restore-pending="restorePendingMode"
    />
  </div>
</template>
