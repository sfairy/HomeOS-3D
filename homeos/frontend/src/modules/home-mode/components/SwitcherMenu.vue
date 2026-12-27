<!-- 家庭模式切换下拉菜单内容组件（配合 HomeModeSwitcherTrigger 调用方 Teleport 渲染）。加载态展示骨架；列表渲染各 modes 项 + 图标 + 当前激活对勾；激活模式存在时展示「退出当前模式」Power 按钮；下方展示最近触发日志 4 条（modeName + 原因）；无模式时展示「暂无模式」占位；末尾 RouterLink 跳转设置页管理模式入口。 -->
<script setup>
/** SwitcherMenu - 家庭模式切换菜单组件（内部实现说明）功能特性 */
import { computed } from 'vue'
import { Home, Power, Check } from '@lucide/vue'
import { RouterLink } from 'vue-router'
import { resolveHomeModeIcon } from '@/modules/home-mode/model/mode-icon'
import { SETTINGS_ROUTES } from '@/core/registry/settings-route'
import { homeModeLogReasonLabel } from '@homeos/shared/home'

const props = defineProps({
  open: { type: Boolean, required: true },
  /** 菜单弹出方向 top/bottom */
  menuPlacement: { type: String, required: true },
  /** Teleport fixed 定位样式 */
  menuStyle: { type: Object, required: true },
  teleportTarget: { type: [String, Object], required: true },
  teleportDisabled: { type: Boolean, default: false },
  /** 是否加载中 */
  loading: { type: Boolean, required: true },
  /** 可用模式列表 */
  modes: { type: Array, required: true },
  /** 家庭状态（回家 / 离家 / 睡眠…）与叠加活动（用餐 / 影音）分组展示 */
  baseModes: { type: Array, default: () => [] },
  overlayModes: { type: Array, default: () => [] },
  /** 当前激活的模式 */
  activeMode: { type: [Object, null], default: null },
  /** 全部激活模式 id（家庭状态单选 + 叠加活动可并存；菜单必须把每一项都标为已激活） */
  activeModeIds: { type: Array, required: true },
  /** 生效中的过渡模式（settleMinutes > 0）：按后端自动回落口径展示提示 */
  activeSettleHints: { type: Array, default: () => [] },
  /** 后台 homeMode.singleActiveMode：开启时家庭状态单选，叠加活动不计入 */
  singleActiveMode: { type: Boolean, default: true },
  /** 模式上下文（含触发日志等） */
  modeContext: { type: Object, required: true },
  /** 切换请求进行中：禁用点击，避免「点了没反应」的静默丢弃 */
  acting: { type: Boolean, default: false },
  /** HA 未就绪：禁用模式切换项，但保留「退出模式」以便强制退出恢复 */
  controlBlocked: { type: Boolean, default: false },
  /** 激活态读取失败原因（非空时菜单顶部提示，避免把读失败当成「没有激活模式」） */
  stateError: { type: String, default: '' },
  /** 待恢复快照模式：[{ id, name, entities }] */
  pendingRestore: { type: Array, default: () => [] },
  /** 菜单 DOM 注册回调 */
  registerMenuRef: { type: Function, required: true },
})

/** 组件事件：select-mode（选择模式）、toggle-off（退出当前模式）、restore-pending（重试回放残留快照） */
const emit = defineEmits(['select-mode', 'toggle-off', 'restore-pending'])

/** 菜单分组：家庭状态在上（单选），叠加活动在下（可叠加）。用一份数据驱动渲染，避免两组各写一遍同样的按钮（重复代码门禁也会红）。 */
const sections = computed(() => {
  const groups = [
    { key: 'base', label: '家庭状态', modes: props.baseModes, overlay: false },
    { key: 'overlay', label: '叠加活动', modes: props.overlayModes, overlay: true },
  ]
  return groups.filter((group) => group.modes.length > 0)
})

/** 触发原因与触发日志页使用同一套中文映射，避免菜单里裸露 all_leave 等后端 key。 */
function logReason(reason) {
  return homeModeLogReasonLabel(reason || '')
}

/** 菜单内可用控件（供方向键 / Home / End 循环聚焦） */
function menuControls(root) {
  if (!root) return []
  return Array.from(root.querySelectorAll('button:not(:disabled), a[href]'))
}

/** 菜单内键盘导航：方向键 / Home / End 移到相邻控件；Esc 由全局 Esc 层级栈处理 */
function onMenuKeydown(event) {
  const controls = menuControls(event.currentTarget)
  if (!controls.length) return
  const current = controls.indexOf(document.activeElement)
  let next = -1
  switch (event.key) {
    case 'ArrowDown':
      next = (current + 1 + controls.length) % controls.length
      break
    case 'ArrowUp':
      next = (current - 1 + controls.length) % controls.length
      break
    case 'Home':
      next = 0
      break
    case 'End':
      next = controls.length - 1
      break
    default:
      return
  }
  event.preventDefault()
  controls[next]?.focus()
}
</script>

<template>
  <Teleport :to="teleportTarget" :disabled="teleportDisabled">
    <Transition name="dropdown">
      <div
        v-if="open"
        id="home-mode-switcher-menu"
        :ref="registerMenuRef"
        role="dialog"
        aria-label="家庭模式切换"
        :class="[
          'home-mode-switcher__menu',
          menuPlacement === 'top' && 'home-mode-switcher__menu--top',
        ]"
        :style="menuStyle"
        @keydown="onMenuKeydown"
      >
        <div v-if="loading" class="home-mode-switcher__empty">{{ '加载中…' }}</div>
        <template v-else>
          <div
            v-if="stateError"
            class="home-mode-switcher__hint home-mode-switcher__hint--error"
          >
            {{ stateError }}
          </div>
          <div
            v-for="section in sections"
            :key="section.key"
            :class="[
              'home-mode-switcher__section',
              section.overlay && 'home-mode-switcher__section--overlay',
            ]"
          >
            <div class="home-mode-switcher__section-label">{{ section.label }}</div>
            <div class="home-mode-switcher__grid">
              <button
                v-for="m in section.modes"
                :key="m.id"
                type="button"
                :class="[
                  'home-mode-switcher__item',
                  section.overlay && 'home-mode-switcher__item--overlay',
                  activeModeIds.includes(String(m.id)) && 'home-mode-switcher__item--active',
                ]"
                :disabled="acting || controlBlocked"
                :aria-pressed="activeModeIds.includes(String(m.id))"
                :title="controlBlocked ? 'HA 未就绪，暂不可切换模式' : m.name"
                @click="emit('select-mode', m)"
              >
                <component
                  :is="resolveHomeModeIcon(m.icon, Home)"
                  class="home-mode-switcher__item-icon"
                />
                <span class="home-mode-switcher__item-label">{{ m.name }}</span>
                <Check
                  v-if="activeModeIds.includes(String(m.id))"
                  class="home-mode-switcher__item-check"
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
          <div v-if="controlBlocked" class="home-mode-switcher__hint home-mode-switcher__hint--error">
            {{ 'HA 未就绪，暂不可切换模式；可先退出当前模式或稍后重试。' }}
          </div>
          <div v-if="singleActiveMode && baseModes.length > 1" class="home-mode-switcher__hint">
            {{ '同一时间只生效一个家庭状态；叠加活动可同时进行' }}
          </div>
          <div v-else-if="activeModeIds.length > 1" class="home-mode-switcher__hint">
            {{ '勾选 = 已生效；再点一次退出该项。叠加活动退出后会回到家庭状态。' }}
          </div>
          <button
            v-if="activeMode"
            type="button"
            class="home-mode-switcher__item home-mode-switcher__item--off"
            :disabled="acting"
            @click="emit('toggle-off')"
          >
            <Power class="home-mode-switcher__item-icon" />
            <span class="home-mode-switcher__item-label">{{ `退出「${activeMode.name || '当前模式'}」` }}</span>
          </button>
          <div v-for="hint in activeSettleHints" :key="hint.id" class="home-mode-switcher__hint">
            {{
              hint.overlay
                ? `「${hint.name}」${hint.minutes} 分钟后自动退出，保留当前家庭状态，设备保持现状`
                : `「${hint.name}」${hint.minutes} 分钟后自动回落，设备保持现状`
            }}
          </div>
          <div v-if="pendingRestore.length" class="home-mode-switcher__logs">
            <div class="home-mode-switcher__logs-title">{{ '待恢复设备' }}</div>
            <button
              v-for="item in pendingRestore"
              :key="item.id"
              type="button"
              class="home-mode-switcher__log-item home-mode-switcher__log-item--action"
              :disabled="acting"
              @click="emit('restore-pending', item)"
            >
              <span class="home-mode-switcher__log-dot home-mode-switcher__log-dot--fail" aria-hidden="true" />
              <span class="home-mode-switcher__log-mode">{{ item.name }}</span>
              <span class="home-mode-switcher__log-reason">{{ item.entities }} 个设备</span>
            </button>
          </div>
          <div v-if="acting" class="home-mode-switcher__hint">{{ '正在切换，请稍候…' }}</div>
          <div v-if="modeContext.triggerLogs?.length" class="home-mode-switcher__logs">
            <div class="home-mode-switcher__logs-title">{{ '最近触发' }}</div>
            <div
              v-for="log in modeContext.triggerLogs.slice(0, 4)"
              :key="log.id"
              class="home-mode-switcher__log-item"
            >
              <span
                :class="[
                  'home-mode-switcher__log-dot',
                  log.success === false
                    ? 'home-mode-switcher__log-dot--fail'
                    : 'home-mode-switcher__log-dot--ok',
                ]"
                aria-hidden="true"
              />
              <span class="home-mode-switcher__log-mode">{{ log.modeName }}</span>
              <span class="home-mode-switcher__log-reason" :title="logReason(log.reason)">{{
                logReason(log.reason)
              }}</span>
            </div>
          </div>
          <div v-if="modes.length === 0" class="home-mode-switcher__empty">
            <Home class="wk-w-16 wk-h-16 wk-inline wk-opacity-50" />
            {{ '暂无模式' }}
          </div>
          <RouterLink
            :to="SETTINGS_ROUTES.homeMode()"
            class="home-mode-switcher__settings-link"
            @click.stop
          >
            {{ '管理家庭模式 →' }}
          </RouterLink>
        </template>
      </div>
    </Transition>
  </Teleport>
</template>
