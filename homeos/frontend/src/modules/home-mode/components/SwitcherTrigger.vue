<script setup lang="ts">
/** 家居模式触发按钮：展示当前模式图标与标签，支持加载/操作中状态，点击派发 toggle。 */
/**
 * 导入依赖：
 * - ChevronDown：下拉箭头图标，提示用户可点击展开
 * - Loader2：操作进行中的旋转加载图标
 */
import { ChevronDown, Loader2 } from '@lucide/vue'

/**
 * 组件 props 定义
 * @property {Object|null} activeMode - 当前激活的模式对象，无激活模式时为 null（影响激活态样式）
 * @property {boolean} loading - 是否处于加载态（加载时禁用按钮）
 * @property {boolean} acting - 是否正在执行模式切换操作（展示旋转图标）
 * @property {boolean} controlBlocked - HA 未就绪时禁用切换入口
 * @property {boolean} menuOpen - 模式菜单是否展开（aria-expanded）
 * @property {string} label - 按钮展示的文案
 * @property {string} labelTitle - 悬浮提示（多互斥组同时激活时列出全部模式名）
 * @property {Object|Function} modeIcon - 当前模式图标组件或渲染函数
 */
defineProps({
  activeMode: { type: [Object, null], default: null },
  loading: { type: Boolean, required: true },
  acting: { type: Boolean, required: true },
  controlBlocked: { type: Boolean, default: false },
  menuOpen: { type: Boolean, default: false },
  label: { type: String, required: true },
  labelTitle: { type: String, default: '' },
  modeIcon: { type: [Object, Function], required: true },
})

/**
 * 组件事件定义
 * @event toggle - 点击按钮时触发，通知父组件切换菜单展开/收起
 */
const emit = defineEmits(['toggle'])
</script>

<template>
  <!--
    390px 下 CSS 会隐藏 `.home-mode-switcher__label`，按钮只剩图标 —— 可访问名
    必须由 `aria-label` 兜底，否则 axe `button-name` 直接 critical。
  -->
  <button
    type="button"
    class="home-mode-switcher__btn"
    :class="{
      'home-mode-switcher__btn--active': !!activeMode,
    }"
    :disabled="loading || controlBlocked"
    aria-haspopup="dialog"
    :aria-expanded="menuOpen"
    aria-controls="home-mode-switcher-menu"
    :title="controlBlocked ? 'HA 未就绪，暂不可切换模式' : labelTitle || undefined"
    :aria-label="label"
    @click.stop="emit('toggle')"
  >
    <component :is="modeIcon" class="home-mode-switcher__icon wk-w-14 wk-h-14 wk-shrink-0" />
    <span class="home-mode-switcher__label">{{ label }}</span>
    <Loader2 v-if="acting" class="wk-w-14 wk-h-14 wk-animate-spin wk-opacity-60" />
    <ChevronDown v-else class="wk-w-14 wk-h-14 wk-opacity-50" />
  </button>
</template>
