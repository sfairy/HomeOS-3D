<template>
  <!-- 两个**常驻** live region（assertive / polite）。
       为什么不能只用一个 aria-live="polite" 包住全部卡片：live region 的礼貌级别由最近的
       祖先区域决定，把 role="alert" 的卡片塞进 polite 容器，错误提示会被降级为 polite
       （排在当前播报之后才念），与「立即打断」的意图相反。分区域后各档互不覆盖。
       区域常驻是硬要求：内容变化只在**已存在**的 live region 内才会被播报；
       空档零高度，不产生布局跳动。 -->
  <div
    class="notification-container"
    :class="{ 'notification-container--below-topbar': placement === 'below-topbar' }"
  >
    <div
      v-for="band in notificationBands"
      :key="band.live"
      class="notification-live"
      :aria-live="band.live"
    >
      <TransitionGroup name="toast">
        <!-- 悬停 / 聚焦暂停自动关闭（计时器由 chrome.store 的 pause/resumeNotification 管理）；
             Enter / Space / Esc 直接关闭，读屏用户不必再去找关闭按钮。
             聚焦即暂停也顺带解决了「Tab 落到 3 秒后自己消失的提示上」——焦点在时不会被移除。 -->
        <div
          v-for="notif in band.items"
          :key="notif.id"
          :role="band.live === 'assertive' ? 'alert' : 'status'"
          tabindex="0"
          :class="['notification-item', notif.type]"
          @click="chrome.removeNotification(notif.id)"
          @keydown.enter.prevent="chrome.removeNotification(notif.id)"
          @keydown.space.prevent="chrome.removeNotification(notif.id)"
          @keydown.esc.prevent="chrome.removeNotification(notif.id)"
          @mouseenter="chrome.pauseNotification(notif.id)"
          @mouseleave="chrome.resumeNotification(notif.id)"
          @focusin="chrome.pauseNotification(notif.id)"
          @focusout="chrome.resumeNotification(notif.id)"
        >
          <span class="icon" aria-hidden="true" v-html="getIcon(notif.type)" />
          <span class="message">{{ notif.message }}</span>
          <!-- 合并次数徽标：批量操作产生的同文案提示只保留一张卡片，次数在这里累加。
               aria-hidden 是必须的：message 不变才能不触发 assertive 区重复播报。 -->
          <span v-if="(notif.count ?? 1) > 1" class="notification-item__count" aria-hidden="true">
            ×{{ notif.count }}
          </span>
          <button
            v-if="notif.retry"
            type="button"
            class="notification-item__retry"
            @click.stop="runNotificationRetry(notif)"
          >
            重试
          </button>
          <button
            type="button"
            class="notification-item__close"
            :aria-label="`关闭通知：${notif.message}`"
            @click.stop="chrome.removeNotification(notif.id)"
          >
            ×
          </button>
        </div>
      </TransitionGroup>
    </div>
  </div>
</template>

<script setup lang="ts">
/** 从 chrome 读取通知列表并以 toast 渲染；点击卡片或关闭按钮移除。 */
import { computed } from 'vue'

import { useChromeStore } from '../../state/chrome-store'

defineProps({
  /**
   * 通知堆叠位置。
   * `top`：贴在所属壳层顶部（独立页/无顶栏场景）；
   * `below-topbar`：主壳顶栏下方，避免遮挡导航与全局操作。
   */
  placement: { type: String, default: 'top' },
})

const chrome = useChromeStore()

/** 点击 toast 内的「重试」：先清理通知与定时器，再执行回调。 */
function runNotificationRetry(notif: { id: string; retry?: () => void | Promise<void> }) {
  const retry = notif.retry
  chrome.removeNotification(notif.id)
  try {
    void retry?.()
  } catch {
    // 重试动作失败由回调自身提示，这里只负责触发。
  }
}

/** 需要「立刻打断」的提示类型：错误与警告走 assertive 区域。 */
const ASSERTIVE_TYPES = new Set(['error', 'warning'])

/**
 * 把通知按播报礼貌级别分成两档。
 *
 * 分组的唯一目的是让 live region 的礼貌级别可控：`aria-live` 由**最近的祖先区域**决定，
 * 单个 polite 容器里放 role="alert" 卡片是无法提升为 assertive 的。
 * 两档都常驻（见模板注释），只切 items；档内顺序仍是投放顺序（store 用 push）。
 *
 * @returns 两个固定档位：assertive（error / warning）与 polite（其余）
 */
const notificationBands = computed(() => [
  { live: 'assertive' as const, items: chrome.notifications.filter((n) => ASSERTIVE_TYPES.has(n.type)) },
  { live: 'polite' as const, items: chrome.notifications.filter((n) => !ASSERTIVE_TYPES.has(n.type)) },
])

/**
 * 根据通知类型返回对应 SVG 图标字符串（通过 v-html 注入）。
 * @param type 通知类型：success / error / warning / 其它(info)
 * @returns SVG 字符串
 */
function getIcon(type: string) {
  switch (type) {
    case 'success':
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>'
    case 'error':
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>'
    case 'warning':
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>'
    default:
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>'
  }
}
</script>

<style src="@/core/styles/ui-primitives-primitives.css"></style>