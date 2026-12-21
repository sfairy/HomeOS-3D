<!-- 浮动组件面板头部。展示组件数概览、流程概览、拖拽锁定开关、添加组件菜单，并提供跳转到生活账户/环境健康/安防场景等业务配置的链接。 -->
<script setup lang="ts">
import type { SettingsFlowStep } from '@/modules/settings/components/shared-layout/FlowBand.vue'
import { computed } from 'vue'
import { Grip, Layers, Layout, Lock, Monitor, Unlock, Plus } from '@lucide/vue'
import SectionHead from '@/modules/settings/components/shared-layout/SectionHead.vue'
import FlowBand from '@/modules/settings/components/shared-layout/FlowBand.vue'
import FlowStat from '@/modules/settings/components/shared-layout/FlowStat.vue'
import PopoutMenu from '@/modules/settings/components/shared-layout/PopoutMenu.vue'
import WidgetPickerMenu from './WidgetPickerMenu.vue'
import { SETTINGS_ROUTES } from '@/core/registry/settings-route'
const showAddFloating = defineModel('showAddFloating', { type: Boolean, required: true })

const props = defineProps({
  widgetCount: { type: Number, required: true },
  isAfhLocked: { type: Boolean, required: true },
  floatingCatalogGroups: { type: Array, required: true },
})

const emit = defineEmits(['toggle-afh-lock', 'add-widget'])

// 概述文案：组件总数为 0 时给出引导
const floorSummary = computed(() =>
  props.widgetCount > 0 ? `共 ${props.widgetCount} 个浮动组件 · 单层平面` : '尚未配置浮动组件 · 点击「添加组件」开始',
)

// 浮动流程折叠态摘要文案：组件数 · 锁定状态
const floatingFlowSummary = computed(() => {
  const lock = props.isAfhLocked ? '拖拽锁定' : '拖拽解锁'
  return `${props.widgetCount} 个组件 · ${lock}`
})

// 选中组件类型后向上抛出并关闭菜单
function onSelectWidget(type: string) {
  emit('add-widget', type)
  showAddFloating.value = false
}

// 浮动流程步骤：组件配置 → 坐标布局 → 大屏渲染
const floatingFlowSteps = computed((): SettingsFlowStep[] => [
  { label: '组件配置', meta: `${props.widgetCount} 个组件`, icon: Layers, tone: 'in' },
  { label: '坐标布局', meta: props.isAfhLocked ? '已锁定' : '可拖拽', icon: Layout, tone: 'mid' },
  { label: '大屏渲染', meta: '浮动层', icon: Monitor, tone: 'out' },
])
</script>

<template>
  <div class="fp-overview">
    <SectionHead
      :icon="Grip"
      icon-class="fp-overview-head__icon"
      orb-class="fp-overview-head__orb"
      title="浮动组件工作区"
      :description="floorSummary"
      bordered
    >
      <template #actions>
        <div class="fp-overview-actions">
          <button
            type="button"
            :class="['fp-overview-actions__lock', isAfhLocked ? 'fp-lock-btn' : 'fp-unlock-btn']"
            @click="emit('toggle-afh-lock')"
          >
            <Lock v-if="isAfhLocked" class="wk-w-14 wk-h-14" />
            <Unlock v-else class="wk-w-14 wk-h-14" />
            <span>{{ isAfhLocked ? '解锁拖拽' : '锁定拖拽' }}</span>
          </button>
          <PopoutMenu v-model="showAddFloating" :width="224" :max-height="320">
            <template #trigger>
              <button type="button" class="settings-btn-accent fp-overview-actions__add">
                <Plus class="wk-w-14 wk-h-14" />
                {{ '添加组件' }}
              </button>
            </template>
            <WidgetPickerMenu :groups="floatingCatalogGroups" @select="onSelectWidget" />
          </PopoutMenu>
        </div>
      </template>
    </SectionHead>

    <FlowBand
      :steps="floatingFlowSteps"
      class="fp-flow-band wk-mt-4"
      band-class="fp-flow-band__shell"
      collapsible
      default-collapsed
      toggle-label="浮动流程"
      :collapsed-summary="floatingFlowSummary"
    >
      <template #stats>
        <FlowStat
          :label="'组件总数'"
          :value="widgetCount"
          tone="accent"
          val-tone="accent"
        />
        <FlowStat
          :label="'户型图拖拽'"
          :value="isAfhLocked ? '锁定' : '解锁'"
          :tone="isAfhLocked ? 'amber' : 'emerald'"
          :val-tone="isAfhLocked ? 'amber' : 'emerald'"
        />
      </template>
    </FlowBand>

    <div class="fp-insight-row">
      <p class="settings-note-callout settings-note-callout--sky fp-insight">
        <span class="settings-note-callout__label">{{ '统一平面' }}</span>
        <span>{{ '解锁后可在户型图拖拽，保存布局后写入配置。' }}</span>
      </p>
    </div>

    <div class="fp-cross-links">
      <span class="fp-cross-links__label">{{ '业务配置' }}</span>
      <RouterLink :to="SETTINGS_ROUTES.lifeAccounts()" class="fp-cross-links__item">{{
        '生活账户'
      }}</RouterLink>
      <RouterLink :to="SETTINGS_ROUTES.envHealth()" class="fp-cross-links__item">{{
        '环境与健康'
      }}</RouterLink>
      <RouterLink :to="SETTINGS_ROUTES.securityModes()" class="fp-cross-links__item">{{
        '安防场景'
      }}</RouterLink>
      <RouterLink to="/security" class="fp-cross-links__item">{{ '安防区域' }}</RouterLink>
      <RouterLink :to="SETTINGS_ROUTES.family()" class="fp-cross-links__item">{{
        '儿童模式'
      }}</RouterLink>
    </div>
  </div>
</template>
