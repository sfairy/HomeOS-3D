<!--
  @file AnalyticsDashboard.vue
  @module 设备分析/总览仪表盘
  @description 设备分析总览仪表盘：通过 Tab 切换总览/活跃度/健康/告警四个子页签，
               顶部提供时间范围切换（天数）、刷新与导出 CSV。加载/错误/空状态分别处理。
               所有数据与图表绑定函数由 useDeviceAnalyticsDashboardShell 组合式函数统一管理，
               子页签点击实体/域时通过 filter-entity/filter-domain 事件冒泡至父级联动筛选。
  @dependencies vue（toRef）、@lucide/vue、VSkeleton、analytics 子目录四个 Tab 组件、
                useDeviceAnalyticsDashboardShell。
-->

<template>
  <div :ref="bindRootRef" class="device-analytics">
    <div class="device-analytics__chrome">
      <nav class="list-page__tabs device-analytics__tabs" role="tablist" :aria-label="'分析视图'">
        <button
          v-for="tab in analyticsTabs"
          :key="tab.id"
          type="button"
          role="tab"
          :id="`device-analytics-tab-${tab.id}`"
          :aria-selected="activeTab === tab.id"
          :aria-controls="`device-analytics-panel-${tab.id}`"
          :class="['list-page__tab', activeTab === tab.id && 'list-page__tab--on']"
          @click="activeTab = tab.id"
        >
          {{ tab.label }}
          <span v-if="tab.count != null" class="list-page__tab-count">{{ tab.count }}</span>
        </button>
      </nav>
      <div class="device-analytics__chrome-actions">
        <span v-if="summary.totalDevices && hasData" class="device-analytics__meta-chip">
          {{ `${summary.totalDevices} 设备有记录 · ${periodLabel}` }}
        </span>
        <div class="dev-range">
          <button
            v-for="r in rangeOptions"
            :key="r.value"
            type="button"
            :class="['dev-range__btn', days === r.value && 'dev-range__btn--active']"
            @click="days = r.value"
          >
            {{ r.label }}
          </button>
          <button
            type="button"
            class="dev-btn-refresh"
            :disabled="loading"
            :aria-label="'刷新'"
            :title="'刷新'"
            @click="reload"
          >
            <RefreshCw :class="['w-3 h-3', loading && 'animate-spin']" />
          </button>
          <button
            type="button"
            class="dev-range__btn"
            :disabled="!summary.topDevices.length"
            @click="exportCsv"
          >
            {{ '导出' }}
          </button>
          <button
            type="button"
            class="dev-range__btn"
            :disabled="!!reportBusy"
            @click="viewAdvisorReport"
          >
            {{ reportBusy === 'view' ? '加载中…' : '查看报告' }}
          </button>
          <button
            type="button"
            class="dev-range__btn dev-range__btn--danger"
            :disabled="!!reportBusy"
            @click="clearAdvisorReport"
          >
            {{ reportBusy === 'clear' ? '清除中…' : '清除报告' }}
          </button>
        </div>
      </div>
    </div>
    <p v-if="reportMessage" class="device-analytics__report-hint">{{ reportMessage }}</p>

    <div v-if="loading && !hasData" class="device-analytics__body">
      <div class="device-analytics__skeleton">
        <VSkeleton v-for="i in 4" :key="`m-${i}`" variant="text" height="48px" />
        <VSkeleton variant="text" height="240px" class="device-analytics__skeleton-chart" />
      </div>
    </div>

    <div v-else-if="error" class="device-analytics__body">
      <div class="dev-state-block dev-state-block--error">
        <AlertCircle class="w-4 h-4" />
        <span>{{ error }}</span>
        <button type="button" class="dev-range__btn" @click="reload">{{ '重试' }}</button>
      </div>
    </div>

    <div v-else-if="!hasData" class="device-analytics__body">
      <div class="dev-state-block">
        <BarChart3 class="w-5 h-5 opacity-40" />
        <span>{{ '暂无使用统计数据' }}</span>
        <p class="device-analytics__empty-hint">
          {{ '系统会在设备状态变更时自动收集，请稍后再查看' }}
        </p>
      </div>
    </div>

    <div v-else class="device-analytics__body">
      <div class="device-analytics__kpi-strip" role="group" :aria-label="'设备健康概览'">
        <div class="device-analytics__kpi">
          <Layers class="w-3.5 h-3.5 dad-ic-sky" />
          <span class="device-analytics__kpi-value">{{ healthCurrent.total }}</span>
          <span class="device-analytics__kpi-label">{{ '总数' }}</span>
        </div>
        <div class="device-analytics__kpi device-analytics__kpi--green">
          <Wifi class="w-3.5 h-3.5" />
          <span class="device-analytics__kpi-value">{{
            healthCurrent.total - healthCurrent.offline
          }}</span>
          <span class="device-analytics__kpi-label">{{ '在线' }}</span>
        </div>
        <div class="device-analytics__kpi device-analytics__kpi--red">
          <WifiOff class="w-3.5 h-3.5" />
          <span class="device-analytics__kpi-value">{{ healthCurrent.offline }}</span>
          <span class="device-analytics__kpi-label">{{ '离线' }}</span>
        </div>
        <div class="device-analytics__kpi device-analytics__kpi--amber">
          <BatteryWarning class="w-3.5 h-3.5" />
          <span class="device-analytics__kpi-value">{{ healthCurrent.lowBattery }}</span>
          <span class="device-analytics__kpi-label">{{ '低电量' }}</span>
        </div>
      </div>

      <!-- 子页签容器：四个 Tab 组件通过 v-show 切换显示，保持各 Tab 内部状态不销毁 -->
        <div class="device-analytics__tab-stack">
        <OverviewTab
          v-show="activeTab === 'overview'"
          :summary="summary"
          :usage-totals="usageTotals"
          :bind-trend-chart="bindTrendChart"
          :bind-domain-chart="bindDomainChart"
          :format-runtime="formatRuntime"
          :get-domain-label="getDomainLabel"
          @filter-domain="emit('filter-domain', $event)"
        />
        <ActivityTab
          v-show="activeTab === 'activity'"
          :summary="summary"
          :usage-totals="usageTotals"
          :top-active-device="topActiveDevice"
          :heatmap-devices="heatmapDevices"
          :bind-heatmap-chart="bindHeatmapChart"
          :entity-name="entityName"
          :format-runtime="formatRuntime"
          @filter-entity="emit('filter-entity', $event)"
        />
        <HealthTab
          v-show="activeTab === 'health'"
          :events-stats="eventsStats"
          :event-domain-entries="eventDomainEntries"
          :health-trend="healthTrend"
          :health-current="healthCurrent"
          :bind-health-trend="bindHealthTrend"
          :bind-events-chart="bindEventsChart"
          :entity-name="entityName"
          @filter-entity="emit('filter-entity', $event)"
        />
        <AlertsTab
          v-show="activeTab === 'alerts'"
          :summary="summary"
          :alert-counts="alertCounts"
          :low-activity-devices="lowActivityDevices"
          :low-activity-threshold="LOW_ACTIVITY_THRESHOLD"
          :entity-name="entityName"
          :format-runtime="formatRuntime"
          @filter-entity="emit('filter-entity', $event)"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, toRef } from 'vue'
import { BarChart3, RefreshCw, AlertCircle, Layers, Wifi, WifiOff, BatteryWarning } from '@lucide/vue'
import VSkeleton from '@/kernel/ui/primitives/VSkeleton.vue'
import OverviewTab from './analytics/OverviewTab.vue'
import ActivityTab from './analytics/ActivityTab.vue'
import HealthTab from './analytics/HealthTab.vue'
import AlertsTab from './analytics/AlertsTab.vue'
import { useDeviceAnalyticsDashboardShell } from '@/features/device/analytics-dashboard'
import { clearAdvisorUsageReport, fetchAdvisorUsageReport } from '@/kernel/http/index'
import { getApiErrorMessage } from '@/kernel/core/error-message'
import { useChromeStore } from '@/kernel/ui/chrome-store'

// 组件属性：visible 控制是否加载数据与初始化图表。
const props = withDefaults(
  defineProps<{
    visible?: boolean
  }>(),
  {
    visible: true,
  },
)

/**
 * 事件定义：
 * - filter-domain：子页签点击域时冒泡 domain 字符串；
 * - filter-entity：子页签点击实体时冒泡 entity_id。
 */
const emit = defineEmits<{
  'filter-domain': [domain: string]
  'filter-entity': [entityId: string]
}>()

const chrome = useChromeStore()
const reportBusy = ref<'' | 'view' | 'clear'>('')
const reportMessage = ref('')

/** 拉取近 7 天 Top10 使用报告并展示摘要 */
async function viewAdvisorReport() {
  reportBusy.value = 'view'
  reportMessage.value = ''
  try {
    const { data } = await fetchAdvisorUsageReport()
    const top = Array.isArray(data?.topDevices) ? data.topDevices : []
    const total = data?.totalDevices ?? top.length
    const daysN = data?.days ?? 7
    const preview = top
      .slice(0, 3)
      .map((d: { entityId?: string; name?: string }) => d.name || d.entityId || '—')
      .join('、')
    reportMessage.value = preview
      ? `近 ${daysN} 天 · ${total} 台有记录 · Top：${preview}${top.length > 3 ? '…' : ''}`
      : `近 ${daysN} 天暂无设备使用报告`
  } catch (e) {
    reportMessage.value = getApiErrorMessage(e, '加载使用报告失败')
    chrome.notify(reportMessage.value, 'error')
  } finally {
    reportBusy.value = ''
  }
}

/** 清除全部使用统计（需确认） */
async function clearAdvisorReport() {
  const ok = await chrome.confirm('清除全部设备使用统计？此操作不可撤销。', '清除报告', {
    type: 'danger',
    confirmText: '清除',
  })
  if (!ok) return
  reportBusy.value = 'clear'
  reportMessage.value = ''
  try {
    const { data } = await clearAdvisorUsageReport()
    const deleted = data?.deleted ?? 0
    reportMessage.value = `已清除 ${deleted} 条统计`
    chrome.notify(reportMessage.value, 'success')
    await reload()
  } catch (e) {
    reportMessage.value = getApiErrorMessage(e, '清除使用报告失败')
    chrome.notify(reportMessage.value, 'error')
  } finally {
    reportBusy.value = ''
  }
}

const {
  days,
  activeTab,
  rangeOptions,
  loading,
  error,
  summary,
  eventsStats,
  healthTrend,
  healthCurrent,
  LOW_ACTIVITY_THRESHOLD,
  hasData,
  periodLabel,
  usageTotals,
  topActiveDevice,
  lowActivityDevices,
  alertCounts,
  heatmapDevices,
  eventDomainEntries,
  analyticsTabs,
  bindTrendChart,
  bindDomainChart,
  bindRootRef,
  bindHeatmapChart,
  bindEventsChart,
  bindHealthTrend,
  reload,
  exportCsv,
  entityName,
  getDomainLabel,
  formatRuntime,
  // 分析仪表盘核心组合式函数：统一管理天数、Tab、加载/错误状态、汇总数据、各图表 ref 绑定与刷新/导出。
  // onFilterDomain/onFilterEntity 回调将子页签的筛选事件桥接为本组件的 emit。
} = useDeviceAnalyticsDashboardShell({
  visible: toRef(props, 'visible'),
  onFilterDomain: (domain) => emit('filter-domain', domain),
  onFilterEntity: (entityId) => emit('filter-entity', entityId),
})
</script>

<style>
@import './panels.css';
</style>
