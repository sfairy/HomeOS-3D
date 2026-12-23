<!-- DashboardStep：3D 户型图绘制 / 仪表盘编辑 / 常用设备（可跳过） -->
<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { Boxes, LayoutTemplate, Star, ArrowRight, CheckCircle2, Circle } from '@lucide/vue'
import { SETTINGS_ROUTES } from '@/core/registry/settings-route'

const props = defineProps({
  status: { type: Object, default: null },
})

const done = computed(() => Boolean(props.status?.steps?.dashboard?.done))
const hint = computed(() => props.status?.steps?.dashboard?.hint || '')

const links = [
  {
    id: 'studio-3d',
    icon: Boxes,
    title: '绘制 3D 户型图',
    desc: '在 3D 编辑器中绘制墙体、房间与设备模型',
    to: '/3d-studio',
  },
  {
    id: 'layout',
    icon: LayoutTemplate,
    title: '配置仪表盘布局',
    desc: '在仪表盘编辑器中摆放面板部件与浮动组件',
    to: '/studio/editor',
  },
  {
    id: 'favorites',
    icon: Star,
    title: '配置常用设备',
    desc: '至少收藏若干设备，供总览快捷入口',
    to: SETTINGS_ROUTES.favorites(),
  },
]
</script>

<template>
  <div class="sw-step sw-dashboard-step">
    <p class="sw-dashboard-step__lead">
      {{ '墙屏体验依赖户型与常用入口。本步可选，稍后也可在设置里补齐；完成后清单会提示剩余项。' }}
    </p>

    <div class="sw-dashboard-step__status" :class="done ? 'is-done' : 'is-pending'">
      <component :is="done ? CheckCircle2 : Circle" class="wk-w-16 wk-h-16 wk-shrink-0" />
      <span>{{ done ? '仪表板基础已就绪' : hint || '建议绘制 3D 户型或收藏至少 1 个常用设备' }}</span>
    </div>

    <ul class="sw-dashboard-step__links">
      <li v-for="item in links" :key="item.id">
        <RouterLink :to="item.to" class="sw-dashboard-step__link">
          <span class="sw-dashboard-step__orb">
            <component :is="item.icon" class="wk-w-16 wk-h-16" />
          </span>
          <span class="wk-min-w-0 wk-flex-1">
            <span class="sw-dashboard-step__title">{{ item.title }}</span>
            <span class="sw-dashboard-step__desc">{{ item.desc }}</span>
          </span>
          <ArrowRight class="wk-w-16 wk-h-16 wk-shrink-0 wk-opacity-50" />
        </RouterLink>
      </li>
    </ul>
  </div>
</template>

<style scoped src="@/modules/onboarding/styles/setup-wizard-dashboard-step.css"></style>
