<!-- DashboardStep：3D 户型图绘制 / 仪表盘编辑 / 常用设备（可跳过） -->
<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { Boxes, LayoutTemplate, Star, ArrowRight, CheckCircle2, Circle } from '@lucide/vue'
import { SETTINGS_ROUTES } from '@/kernel/registry/settings-route'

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

<style scoped>
.sw-dashboard-step__lead {
  margin: 0 0 var(--wk-space-3-5);
  font-size: var(--premium-fs-caption);
  line-height: 1.55;
  color: rgba(255, 255, 255, 0.62);
}

.sw-dashboard-step__status {
  display: flex;
  align-items: center;
  gap: var(--wk-space-2);
  margin-bottom: var(--wk-space-4);
  padding: var(--wk-space-2-5) var(--wk-space-3);
  border-radius: var(--hos-radius-card);
  font-size: var(--set-fs-micro, 12px);
  font-weight: 600;
}

.sw-dashboard-step__status.is-done {
  background: rgba(var(--wk-success-rgb), 0.1);
  color: var(--wk-success-text);
  border: 1px solid rgba(var(--wk-success-rgb), 0.25);
}

.sw-dashboard-step__status.is-pending {
  background: rgba(var(--wk-accent-rgb), 0.08);
  color: var(--wk-warning-text);
  border: 1px solid rgba(var(--wk-accent-rgb), 0.22);
}

.sw-dashboard-step__links {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--wk-space-2);
}

.sw-dashboard-step__link {
  display: flex;
  align-items: center;
  gap: var(--wk-space-3);
  min-height: 56px;
  padding: var(--wk-space-3) var(--wk-space-3-5);
  border-radius: var(--hos-radius-card);
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
  color: inherit;
  text-decoration: none;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.sw-dashboard-step__link:hover {
  background: rgba(var(--wk-accent-rgb), 0.1);
  border-color: rgba(var(--wk-accent-rgb), 0.28);
}

.sw-dashboard-step__orb {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--hos-radius-card);
  background: rgba(var(--wk-accent-rgb), 0.14);
  color: var(--wk-accent-text);
}

.sw-dashboard-step__title {
  display: block;
  font-size: var(--premium-fs-caption);
  font-weight: 700;
  color: var(--wk-ink);
}

.sw-dashboard-step__desc {
  display: block;
  margin-top: var(--wk-space-0-5);
  font-size: var(--set-fs-micro, 12px);
  color: var(--hos-text-secondary);
  line-height: 1.4;
}
</style>
