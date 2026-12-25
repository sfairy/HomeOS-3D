import { computed, inject, isRef, toRef, ref } from 'vue'
import { formatFullDateTime } from '@/core/format/text'
import { fetchConfigHealth, fetchSystemDiagnostics, fetchSystemHealth } from '@/core/http/index'
import { agentPing } from '@/modules/agent/api/agent'
import { extractErrorMessage } from '@/core/base/error-message'
import { useChromeStore } from '../../../../core/state/chrome-store'
import { useApiQuery } from '@/core/http/use-api-query'
import type { DiagnosticsConfigHealth, DiagnosticsDiag, DiagnosticsHealth } from './types'

export const DIAGNOSTICS_KEY = Symbol('diagnostics')

/** @param {string[]} keys */
export function useDiagnosticsSection(keys: string[]) {
  const ctx = inject(DIAGNOSTICS_KEY)
  if (!ctx) throw new Error('缺少诊断上下文')
  const out: Record<string, unknown> = {}
  for (const key of keys) {
    const v = (ctx as Record<string, unknown>)[key]
    // panel 是普通对象：ref/computed 与函数须直接透传，否则 toRef 会包错层
    out[key] = isRef(v) || typeof v === 'function' ? v : toRef(ctx as Record<string, unknown>, key)
  }
  return out
}

export function useDiagnosticsFetch() {
  const lastFetched = ref<string>('')
  const health = ref<DiagnosticsHealth | null>(null)
  const configHealth = ref<DiagnosticsConfigHealth | null>(null)
  const diag = ref<DiagnosticsDiag | null>(null)
  const agentStatus = ref<{ provider?: string; ready?: boolean } | null>(null)

  const chrome = useChromeStore()

  const query = useApiQuery(
    async () => {
      const partialErrors: string[] = []
      const [h, ch, d, ag] = await Promise.all([
        fetchSystemHealth().catch((e) => {
          partialErrors.push(extractErrorMessage(e))
          return { data: health.value }
        }),
        fetchConfigHealth().catch((e) => {
          partialErrors.push(extractErrorMessage(e))
          return { data: null }
        }),
        fetchSystemDiagnostics().catch((e) => {
          partialErrors.push(extractErrorMessage(e))
          return { data: diag.value }
        }),
        agentPing().catch(() => null),
      ])
      if (h?.data) health.value = h.data
      if (ch?.data != null) configHealth.value = ch.data
      if (d?.data) diag.value = d.data
      if (ag) agentStatus.value = ag
      lastFetched.value = formatFullDateTime(new Date())
      if (partialErrors.length && !health.value && !diag.value) {
        throw new Error(partialErrors[0] || '诊断数据加载失败')
      }
      if (partialErrors.length) {
        chrome.notify('诊断数据部分加载失败', 'warning')
      }
      return {
        data: { ok: true },
        meta: {
          degraded: partialErrors.length > 0,
          reason: partialErrors[0] || undefined,
        },
      }
    },
    { immediate: false },
  )

  async function fetchAll() {
    await query.execute()
  }

  /** 子 Tab（作业/运行日志）注册自己的刷新函数，页头刷新时优先调用 */
  const sectionRefreshHandler = ref<null | (() => void | Promise<void>)>(null)
  const sectionRefreshing = ref(false)

  function registerSectionRefresh(fn: null | (() => void | Promise<void>)) {
    sectionRefreshHandler.value = fn
  }

  async function refreshCurrentSection() {
    if (sectionRefreshHandler.value) {
      sectionRefreshing.value = true
      try {
        await sectionRefreshHandler.value()
      } finally {
        sectionRefreshing.value = false
      }
      return
    }
    await fetchAll()
  }

  const loading = computed(() => query.loading.value || sectionRefreshing.value)

  return {
    loadError: query.error,
    loading,
    degraded: query.degraded,
    lastFetched,
    health,
    configHealth,
    diag,
    agentStatus,
    fetchAll,
    refreshCurrentSection,
    registerSectionRefresh,
    retry: query.retry,
  }
}
