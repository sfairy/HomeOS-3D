<script setup>
/** 家居模式人员在场徽章：展示在家/离家摘要，点击展开人员详情气泡。 */
/** 导入依赖 */
import { Home, MapPin, Users } from '@lucide/vue'
import { memberInitial, memberTone } from '@/modules/home-mode/composables/use-mode-switcher'

/**
 * 组件 props 定义
 * @property {boolean} showPresenceBadge - 是否展示人员在场徽标（已配置人员时为 true）
 * @property {boolean} showPresenceEmpty - 是否展示「人员未配置」空态徽标
 * @property {Object|null} presenceHome - 在家状态聚合对象，含 anyoneHome 等字段
 * @property {string} presenceSummary - 徽标上展示的概要文案（如「2 人在家」）
 * @property {boolean} presenceTipOpen - 人员详情气泡是否展开
 * @property {Array} presenceMembers - 人员列表，每项含 id/name/atHome 字段
 * @property {number} presenceAtHomeCount - 当前在家人数
 * @property {boolean} modeMenuOpen - 模式下拉菜单是否打开（用于避免与气泡浮层叠加）
 */
defineProps({
  showPresenceBadge: { type: Boolean, required: true },
  showPresenceEmpty: { type: Boolean, required: true },
  presenceHome: { type: [Object, null], default: null },
  presenceSummary: { type: String, required: true },
  presenceTipOpen: { type: Boolean, required: true },
  presenceMembers: { type: Array, required: true },
  presenceAtHomeCount: { type: Number, required: true },
  modeMenuOpen: { type: Boolean, required: true },
})

/**
 * 组件事件定义
 * @event toggle - 切换人员详情气泡的展开/收起状态
 */
const emit = defineEmits(['toggle'])
</script>

<template>
  <div v-if="showPresenceBadge || showPresenceEmpty" class="home-mode-switcher__presence-wrap">
    <!-- 有人员配置：展示在家/离家状态徽标，支持键盘 enter/space 触发以保证可访问性 -->
    <span
      v-if="showPresenceBadge"
      class="home-mode-switcher__presence"
      :class="{
        'home-mode-switcher__presence--away': !presenceHome?.anyoneHome,
        'home-mode-switcher__presence--tip-open': presenceTipOpen,
      }"
      role="button"
      tabindex="0"
      :aria-expanded="presenceTipOpen"
      :aria-describedby="presenceTipOpen ? 'home-mode-presence-tip' : undefined"
      @click.stop="emit('toggle')"
      @keydown.enter.prevent="emit('toggle')"
      @keydown.space.prevent="emit('toggle')"
    >
      <Users class="wk-w-12 wk-h-12 wk-shrink-0" />
      <span class="home-mode-switcher__presence-text">{{ presenceSummary }}</span>
    </span>
    <!-- 无人员配置：展示「人员未配置」空态徽标，交互行为与上方一致 -->
    <span
      v-else
      class="home-mode-switcher__presence home-mode-switcher__presence--away"
      role="button"
      tabindex="0"
      :aria-expanded="presenceTipOpen"
      :aria-describedby="presenceTipOpen ? 'home-mode-presence-tip' : undefined"
      @click.stop="emit('toggle')"
      @keydown.enter.prevent="emit('toggle')"
      @keydown.space.prevent="emit('toggle')"
    >
      <Users class="wk-w-12 wk-h-12 wk-shrink-0" />
      <span class="home-mode-switcher__presence-text">{{ '人员未配置' }}</span>
    </span>
    <!-- 人员详情气泡：仅当气泡展开且模式下拉菜单未打开时显示，避免两层浮层重叠 -->
    <Transition name="presence-pop">
      <div
        v-if="presenceTipOpen && !modeMenuOpen"
        id="home-mode-presence-tip"
        :class="[
          'home-mode-switcher__presence-pop',
          showPresenceBadge && presenceHome?.anyoneHome && 'home-mode-switcher__presence-pop--home',
          showPresenceBadge &&
            !presenceHome?.anyoneHome &&
            'home-mode-switcher__presence-pop--away',
        ]"
        role="tooltip"
        @click.stop
      >
        <template v-if="showPresenceBadge && presenceMembers.length">
          <div class="presence-pop-head">
            <div
              :class="[
                'presence-pop-head__orb',
                presenceHome?.anyoneHome
                  ? 'presence-pop-head__orb--home'
                  : 'presence-pop-head__orb--away',
              ]"
            >
              <Home v-if="presenceHome?.anyoneHome" class="wk-w-14 wk-h-14" />
              <MapPin v-else class="wk-w-14 wk-h-14" />
            </div>
            <div class="presence-pop-head__meta">
              <span class="presence-pop-head__title">{{ presenceSummary }}</span>
              <span class="presence-pop-head__sub">
                {{ presenceAtHomeCount }}/{{ presenceMembers.length }} {{ '在家' }}
              </span>
            </div>
          </div>
          <ul class="presence-pop-list">
            <li
              v-for="(member, idx) in presenceMembers"
              :key="member.id"
              :class="[
                'presence-pop-row',
                `presence-pop-row--tone-${memberTone(idx)}`,
                member.atHome && 'presence-pop-row--at-home',
              ]"
            >
              <span
                class="presence-pop-row__avatar"
                :class="
                  member.atHome
                    ? 'presence-pop-row__avatar--home'
                    : 'presence-pop-row__avatar--away'
                "
              >
                {{ memberInitial(member.name) }}
              </span>
              <span class="presence-pop-row__name">{{ member.name }}</span>
              <span
                class="presence-pop-row__st"
                :class="member.atHome ? 'presence-pop-row__st--home' : 'presence-pop-row__st--away'"
              >
                <span class="presence-pop-row__dot" />
                {{ member.atHome ? '在家' : '离家' }}
              </span>
            </li>
          </ul>
        </template>
        <div v-else class="home-mode-switcher__presence-pop-empty">
          <Users class="wk-w-16 wk-h-16 wk-shrink-0 wk-opacity-50" />
          <span>{{ '请在设置→全屋联动配置人员' }}</span>
        </div>
      </div>
    </Transition>
  </div>
</template>