<!-- LogsAnalyticsRail.vue / features/home-mode/components 模式日志分析轨道：ModeTriggerLogsPage 的内嵌分析区（非独立路由页面），横向 3 联 ECharts 图表：触发源分布饼图 + 按日柱状时间线 + 触发时段 24h 热力柱状，下方触发模式 Top 列表与平均耗时卡片。归属：日志页的私有子件，随页面走本域相对导入，不进域根 barrel。 -->
<template>
  <section v-if="analytics.total" class="mode-logs-analytics" aria-label="触发日志分析">
    <!-- 窄屏（≤1100px）默认折叠。 -->
    <details class="mode-logs-analytics__disclosure" :open="open" @toggle="onToggle">
      <summary class="mode-logs-analytics__summary">
        <span class="mode-logs-analytics__summary-title">分析图表</span>
        <span class="mode-logs-analytics__summary-hint">{{ open ? '收起' : '展开来源 / 按日 / 成败三张图' }}</span>
      </summary>
      <div class="mode-logs-analytics__grid">
        <article class="mode-logs-analytics__card premium-glass-surface--panel">
          <header class="mode-logs-analytics__card-head">
            <span>{{ '来源分布' }}</span>
          </header>
          <div ref="sourceRef" class="mode-logs-analytics__chart" />
        </article>
        <article class="mode-logs-analytics__card premium-glass-surface--panel">
          <header class="mode-logs-analytics__card-head">
            <span>{{ '按日触发量' }}</span>
          </header>
          <div ref="timelineRef" class="mode-logs-analytics__chart" />
        </article>
        <article class="mode-logs-analytics__card premium-glass-surface--panel">
          <header class="mode-logs-analytics__card-head">
            <span>{{ '成功 / 失败' }}</span>
          </header>
          <div ref="resultRef" class="mode-logs-analytics__chart" />
        </article>
      </div>
    </details>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useHubChart } from '@/core/ui/use-hub-chart'
import { useCanvasMetrics } from '@/core/ui/use-canvas-metrics'
// 域内相对导入：引用自己的域根 barrel 会被 feature-self-barrel 门禁判违规。
import {
  buildModeResultBarOption,
  buildModeSourcePieOption,
  buildModeTimelineOption,
  EMPTY_MODE_LOG_ANALYTICS,
  type ModeLogAnalytics,
} from '../composables/use-mode-logs-analytics'

const props = defineProps<{
  analytics?: ModeLogAnalytics | null
}>()

const sourceRef = ref<HTMLElement | null>(null)
const timelineRef = ref<HTMLElement | null>(null)
const resultRef = ref<HTMLElement | null>(null)

const analytics = computed<ModeLogAnalytics>(() => props.analytics || EMPTY_MODE_LOG_ANALYTICS)

/* 图表指纹：只取三张图**各自真正消费**的字段拼成字符串。 */
const sourceSignature = computed(() =>
  analytics.value.sourceBuckets.map((bucket) => `${bucket.key}\u0000${bucket.count}`).join('\u0001'),
)
const timelineSignature = computed(() =>
  analytics.value.dayBuckets.map((bucket) => `${bucket.date}\u0000${bucket.count}`).join('\u0001'),
)
const resultSignature = computed(() => `${analytics.value.ok}\u0000${analytics.value.fail}`)

useHubChart(sourceRef, () => buildModeSourcePieOption(analytics.value.sourceBuckets), [sourceSignature])
useHubChart(timelineRef, () => buildModeTimelineOption(analytics.value.dayBuckets), [timelineSignature])
useHubChart(resultRef, () => buildModeResultBarOption(analytics.value.ok, analytics.value.fail), [resultSignature])

/** 折叠状态：宽屏常开、窄屏默认收起。之所以用 JS 而不是纯 CSS：`<details>` 的展开/收起是 DOM 状态（`open` 属性），CSS 只能控制 summary 的显隐，无法把已收起的 `<details>` 重新摊开 —— 从窄屏拉到宽屏时图表会「消失」，用户只能手动点开。 */
const { isNarrow } = useCanvasMetrics()
const open = ref(true)

/** 用户手动点 summary 时同步进 `open`，否则 `:open` 绑定会把用户的点击「改回去」。 */
function onToggle(event: Event): void {
  open.value = (event.target as HTMLDetailsElement).open
}

watch(isNarrow, (narrow) => {
  open.value = !narrow
})
</script>

<style scoped src="@/modules/home-mode/styles/logs-analytics-rail.css"></style>
