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

<style scoped>
.mode-logs-analytics {
  margin: 0 0 var(--wk-space-3-5);
}
.mode-logs-analytics__disclosure {
  margin: 0;
}
/* 宽屏不需要折叠入口：summary 隐藏，`<details>` 由 JS 保常在展开态。 */
.mode-logs-analytics__summary {
  display: none;
}
.mode-logs-analytics__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--wk-space-3);
}
.mode-logs-analytics__card {
  min-height: 200px;
  padding: var(--wk-space-3) var(--wk-space-3-5);
  border-radius: var(--hos-r-3);
  border: var(--hos-hairline, 1px) solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
  display: flex;
  flex-direction: column;
}
.mode-logs-analytics__card-head {
  font-size: var(--hos-fs-2);
  font-weight: 700;
  color: rgba(255, 255, 255, 0.78);
  margin-bottom: var(--wk-space-1-5);
}
.mode-logs-analytics__chart {
  flex: 1;
  min-height: 150px;
  width: 100%;
}
@container hos-canvas (max-width: 1100px) {
  .mode-logs-analytics__grid {
    grid-template-columns: 1fr;
  }
  /* 折叠入口只在小屏出现：宽屏常开，多一个入口只是噪音。 */
  .mode-logs-analytics__summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--wk-space-2-5);
    padding: var(--wk-space-2-5) var(--wk-space-3-5);
    border-radius: var(--hos-r-3);
    border: var(--hos-hairline, 1px) solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.03);
    color: rgba(255, 255, 255, 0.78);
    font-size: var(--hos-fs-2);
    cursor: pointer;
    list-style: none;
    /* 触控目标下限（WCAG 2.5.5）：纯文字行高容易压到 32px 以下。 */
    min-height: 44px;
  }
  .mode-logs-analytics__summary::-webkit-details-marker {
    display: none;
  }
  .mode-logs-analytics__summary-title {
    font-weight: 700;
  }
  .mode-logs-analytics__summary-hint {
    font-size: var(--hos-fs-1);
    color: rgba(255, 255, 255, 0.5);
  }
  /* 展开后图表与折叠条之间留一口气，避免贴死。 */
  .mode-logs-analytics__disclosure[open] .mode-logs-analytics__grid {
    margin-top: var(--wk-space-2-5);
  }
}
</style>
