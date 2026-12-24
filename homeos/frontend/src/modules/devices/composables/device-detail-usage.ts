import { ref, watch } from 'vue'
import type { Ref } from 'vue'
import { fetchEvents } from '@/modules/entities/api/entities'
import { createFetchSequence } from '@/core/base/browser'
import { fetchAdvisorUsage } from '@/core/http/index'
import type { DeviceUsageReport } from '@/modules/devices/model/device'
import type { DeviceStateHistoryEvent } from '@/modules/devices/composables/device-detail-history'

/**
 * 设备概览 Composable。
 *
 * @param entityId 目标实体 ID（响应式）。
 * @param visible  可见性开关；为 false 时跳过请求与 watch 自动触发。
 * @returns usageLoading / eventsLoading / usageReport / recentEvents / recentTotal / refresh。
 */
export function useDeviceOverview(entityId: Ref<string>, visible: Ref<boolean>) {
  // 用量报告加载状态
  const usageLoading = ref(false)
  // 事件列表加载状态
  const eventsLoading = ref(false)
  // 用量报告；无 entity_id 或失败时为 null
  const usageReport = ref<DeviceUsageReport | null>(null)
  const recentEvents = ref<DeviceStateHistoryEvent[]>([])
  // 最近事件总数（用于显示「还有 N 条」）
  const recentTotal = ref(0)
  // 请求序号守卫，确保只有最新一次请求的结果会写入状态
  const seqGuard = createFetchSequence()

  /**
   * 拉取用量报告（7 天窗口）。
   *
   * @param seq 当前请求序号，过期响应会被丢弃。
   * 副作用：修改 usageLoading / usageReport。
   */
  async function fetchUsage(seq: number) {
    const id = entityId.value?.trim()
    if (!id) {
      usageReport.value = null
      return
    }
    usageLoading.value = true
    try {
      const { data } = await fetchAdvisorUsage(id, { days: 7 })
      if (!seqGuard.isCurrent(seq)) return
      usageReport.value = data as DeviceUsageReport
    } catch {
      if (!seqGuard.isCurrent(seq)) return
      usageReport.value = null
    } finally {
      if (seqGuard.isCurrent(seq)) usageLoading.value = false
    }
  }

  /**
   * 拉取最近事件（168 小时窗口内最多 8 条）。
   *
   * @param seq 当前请求序号，过期响应会被丢弃。
   * 副作用：修改 eventsLoading / recentEvents / recentTotal。
   */
  async function fetchRecentEvents(seq: number) {
    const id = entityId.value?.trim()
    if (!id) {
      recentEvents.value = []
      recentTotal.value = 0
      return
    }
    eventsLoading.value = true
    try {
      const { data } = await fetchEvents({
        entity_id: id,
        hours: 168,
        limit: 8,
        page: 1,
      })
      if (!seqGuard.isCurrent(seq)) return
      recentEvents.value = (data?.events || []) as DeviceStateHistoryEvent[]
      recentTotal.value = Number(data?.total) || recentEvents.value.length
    } catch {
      recentEvents.value = []
      recentTotal.value = 0
    } finally {
      if (seqGuard.isCurrent(seq)) eventsLoading.value = false
    }
  }

  /**
   * 同时刷新用量与最近事件。
   *
   * 副作用：发起两个并行请求，序号一致以统一过滤。
   * 调用场景：
   *   - watch 监听 entityId / visible 时自动调用。
   *   - 外部组件通过返回的 refresh 手动刷新。
   */
  async function refresh() {
    if (!visible.value) return
    const seq = seqGuard.next()
    await Promise.all([fetchUsage(seq), fetchRecentEvents(seq)])
  }

  // 监听 entityId 与 visible；仅在有 id 且可见时刷新；immediate 保证初始化即拉取一次
  watch(
    [entityId, visible],
    ([id, isVisible]) => {
      if (id && isVisible) void refresh()
    },
    { immediate: true },
  )

  return {
    usageLoading,
    eventsLoading,
    usageReport,
    recentEvents,
    recentTotal,
    refresh,
  }
}

/**
 * 设备使用统计 Composable。
 *
 * @param entityId  目标实体 ID（响应式），变化时自动重新加载。
 * @param days      统计窗口天数，默认 7。
 * @param visible   可选的可见性开关；为 false 时跳过请求（用于隐藏 Tab 时的懒加载）。
 * @returns loading / error / report / refresh（refresh 等价于内部 fetchUsage）。
 */
export function useDeviceUsageStats(entityId: Ref<string>, days: Ref<number> = ref(7), visible?: Ref<boolean>) {
  // 是否正在加载中
  const loading = ref(false)
  // 错误信息（空串表示无错误）
  const error = ref('')
  // 用量统计报告；加载失败或无 entity_id 时为 null
  const report = ref<DeviceUsageReport | null>(null)
  // 请求序号守卫，确保只有最新一次请求的结果会写入状态
  const seqGuard = createFetchSequence()

  /**
   * 拉取设备使用统计数据。
   *
   * 副作用：会修改 loading / error / report；非当前序号的响应会被丢弃。
   * 调用场景：
   *   - watch 监听 entityId / days / visible 时自动调用。
   *   - 外部组件通过返回的 refresh 手动刷新。
   */
  async function fetchUsage() {
    // 不可见时跳过请求，避免隐藏 Tab 中的浪费请求
    if (visible && !visible.value) return
    const id = entityId.value?.trim()
    const seq = seqGuard.next()
    if (!id) {
      // 无 entity_id 时清空状态
      report.value = null
      return
    }
    loading.value = true
    error.value = ''
    try {
      const { data } = await fetchAdvisorUsage(id, { days: days.value })
      // 序号过期则丢弃响应，避免旧请求覆盖新数据
      if (!seqGuard.isCurrent(seq)) return
      report.value = data as DeviceUsageReport
    } catch {
      if (!seqGuard.isCurrent(seq)) return
      // 翻译：错误提示文案
      error.value = '加载使用统计失败'
      report.value = null
    } finally {
      if (seqGuard.isCurrent(seq)) loading.value = false
    }
  }

  // 监听关键依赖：entityId、天数、可见性，任一变化即重新加载
  watch(
    [entityId, days, () => visible?.value],
    () => {
      if (visible && !visible.value) return
      void fetchUsage()
    },
    { immediate: true },
  )

  return { loading, error, report, refresh: fetchUsage }
}
