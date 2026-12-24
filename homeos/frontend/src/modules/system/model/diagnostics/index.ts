/**
 * 系统诊断面板模块。
 *
 * 按职责分布在五个文件：
 * - ``types``：诊断 API 负载共享类型与后端内存告警阈值；
 * - ``fetch``：诊断数据拉取（健康 / 配置健康 / 诊断 / 管家心跳）与 section 上下文注入；
 * - ``summary``：健康总览派生（KPI / 服务卡 / 问题提示 / 配置健康分）；
 * - ``perf``：前端性能监控（FPS / 基线采样 / 监听统计）；
 * - ``export``：诊断文本复制 / TXT 下载与导出字段。
 *
 * 本文件只做面板组装（tab 路由 + 组合 + 生命周期），既有 importer 零改动。
 */

import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useSettingsHubRouteSection } from '@/modules/settings/model/shared/hub'
import { BACKEND_MEM_WARN_PCT } from './types'
import { useDiagnosticsFetch } from './fetch'
import { useDiagnosticsSummary } from './summary'
import { useDiagnosticsPerf } from './perf'
import { useDiagnosticsExport } from './export'

export const DIAGNOSTICS_KEY = Symbol('diagnostics')
export { useDiagnosticsSection } from './fetch'
export { BACKEND_MEM_WARN_PCT } from './types'
export type { DiagnosticsConfigHealth, DiagnosticsDiag, DiagnosticsHealth } from './types'

function useDiagnosticsData() {
  const fetch = useDiagnosticsFetch()
  const summary = useDiagnosticsSummary(fetch)
  const exportApi = useDiagnosticsExport({
    diag: fetch.diag,
    health: fetch.health,
    lastFetched: fetch.lastFetched,
    haOk: summary.haOk,
    entityCount: summary.entityCount,
    wsClients: summary.wsClients,
    cpuPct: summary.cpuPct,
    memPct: summary.memPct,
    memLabel: summary.memLabel,
    pageTraceId: summary.pageTraceId,
    retentionDays: summary.retentionDays,
  })

  return {
    ...fetch,
    ...summary,
    ...exportApi,
  }
}

export function useDiagnosticsPanel() {
  const section = ref('overview')
  const overviewTab = ref('summary')

  const data = useDiagnosticsData()
  const perf = useDiagnosticsPerf()

  const subnavSections = computed(() => [
    { id: 'overview', label: '系统概览', emoji: '📊', accent: 'var(--wk-accent)' },
    { id: 'runtime', label: '运行日志', emoji: '🖥️', accent: 'var(--hos-color-accent)' },
    { id: 'jobs', label: '调度作业', emoji: '⏱️', accent: 'var(--hos-color-accent)' },
    { id: 'log', label: '诊断导出', emoji: '📄', accent: 'var(--hos-color-accent)' },
  ])

  useSettingsHubRouteSection(section, subnavSections, { tabId: 'diagnostics' })

  const overviewTabs = computed(() => [
    {
      id: 'summary',
      label: '健康总览',
      emoji: '💚',
      accent:
        data.overallStatus.value.tone === 'bad'
          ? 'var(--wk-danger-text)'
          : data.overallStatus.value.tone === 'warn'
            ? 'var(--wk-warning-text)'
            : 'var(--wk-accent)',
    },
    {
      id: 'connect',
      label: '连接同步',
      emoji: '🔌',
      accent: data.haOk.value ? 'var(--wk-accent)' : 'var(--wk-danger-text)',
    },
    {
      id: 'runtime',
      label: '后端进程',
      emoji: '🗄️',
      accent: 'var(--hos-color-accent)',
      count: data.cpuPct.value >= 85 || data.memPct.value >= BACKEND_MEM_WARN_PCT ? '!' : undefined,
      countClass: 'settings-orch-count--alert',
    },
    {
      id: 'perf',
      label: '前端性能',
      emoji: '⚡',
      accent: 'var(--hos-color-accent)',
    },
  ])

  onMounted(() => {
    perf.startPerfMonitoring()
    data.fetchAll()
  })

  onUnmounted(() => {
    perf.stopPerfMonitoring()
  })

  return {
    section,
    overviewTab,
    subnavSections,
    overviewTabs,
    ...data,
    ...perf,
  }
}

export { useRuntimeLogs } from '../../composables/diagnostics/use-runtime-logs'
