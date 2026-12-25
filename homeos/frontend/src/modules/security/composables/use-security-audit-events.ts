/**
 * 安防页的**数据组合式函数**：审计事件 / 事件日历 / 面板状态 / 传感器。
 *
 * 文件名用 `use-security-data` 而不是 `security-state`：这里没有任何状态定义，
 * 全是 `useXxx()` —— 按本仓库惯例，组合式函数文件以 `use-` 开头。
 */
import { formatSecurityTime, formatLocaleDate } from '@/core/format/text'
import { ref, computed, type Ref, type Component, watch, type ComputedRef } from 'vue'
import { fetchSecurityPanelEvents, fetchSecurityEvents, validateSecurityEvents } from '@/modules/security/api/security'
import { logger } from '@/core/base/logger'
import { getApiErrorMessage } from '@/core/base/error-message'
import { useChromeStore } from '../../../core/state/chrome-store'
import { getMaxRemoteNotifications } from '@/core/config/frontend-config.store.ts'
import {
  mapSecurityEventRow,
  filterSecurityEvents,
  recentLinkageFailures,
  type SecurityEventDisplayItem,
} from '@/modules/security/model/event-display'
import { Shield, ShieldOff, ShieldCheck, AlertTriangle, Siren, Bell, WifiOff, Activity } from '@lucide/vue'
import { useYamlValidation } from '@/modules/security/composables/use-yaml-validation'
import {
  buildSecurityCalendarDays,
  isSameCalendarDay,
  resolveSecurityEventVideo,
  type SecurityDoorEvent,
} from '@/modules/security/model/security-view-model'

/* 原 useSecurityAuditEvents.ts 的实现 */

/**
 * 会话内即时事件结构
 */
interface SecSessionEvent {
  /** 事件唯一 ID（基于时间戳与自增序列） */
  id: string
  /** 图标组件 */
  icon: Component
  /** 事件文案 */
  label: string
  /** 本地化时间字符串 */
  time: string
  /** CSS 类名 */
  css: string
  /** 时间戳（毫秒） */
  ts: number
  /** 关联区域 ID 列表 */
  zoneIds?: string[]
}

/**
 * 安防审计事件日志：会话内即时事件 + 后端审计事件的合并、过滤与拉取。
 * 从 SecurityOverview.vue 抽出，便于复用与单测。
 * @param liveZones 实时区域列表，用于生成区域过滤项
 * @returns 响应式状态与操作方法
 */
export function useSecurityAuditEvents(liveZones: Ref<Array<{ id: string; name: string }>> = ref([])) {
  const chrome = useChromeStore()
  // 会话内即时事件队列，最多保留 30 条
  const secSessionEvents = ref<SecSessionEvent[]>([])
  const secDbEvents = ref<SecurityEventDisplayItem[]>([])
  // 当前过滤项：all / hazard / linkage / false_alarm_feedback / zone:{id}
  const secEventFilter = ref('all')
  // 审计事件加载中标记
  const secAuditLoading = ref(false)
  const secAuditError = ref('')
  // 事件类型到图标组件的映射
  const secEventIconMap: Record<string, Component> = {
    shield: Shield,
    shieldOff: ShieldOff,
    shieldCheck: ShieldCheck,
    alert: AlertTriangle,
    siren: Siren,
    bell: Bell,
    wifiOff: WifiOff,
    activity: Activity,
  }
  // 过滤选项列表：基础类型 + 最多 8 个区域过滤项
  const secEventFilters = computed(() => {
    const base = [
      { key: 'all', label: '全部' },
      { key: 'hazard', label: '危险传感器' },
      { key: 'linkage', label: '联动失败' },
      { key: 'false_alarm_feedback', label: '误报' },
    ]
    // 仅保留有 id 与 name 的区域，最多取前 8 个，避免过滤栏过长
    const zoneFilters = (liveZones.value || [])
      .filter((z) => z.id && z.name)
      .slice(0, 8)
      .map((z) => ({ key: `zone:${z.id}`, label: z.name }))
    return zoneFilters.length ? [...base, ...zoneFilters] : base
  })
  // 合并会话事件与后端事件，按时间戳倒序后裁剪到上限
  const secEvents = computed(() => {
    const cap = getMaxRemoteNotifications()
    return [...secSessionEvents.value, ...secDbEvents.value].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, cap)
  })
  // 按当前过滤项过滤后的事件列表
  const displayedSecEvents = computed(() =>
    filterSecurityEvents(secEvents.value as SecurityEventDisplayItem[], secEventFilter.value),
  )
  // 最近的联动失败事件，用于提示用户
  const linkageFailureRecent = computed(() => recentLinkageFailures(secDbEvents.value))
  // 会话事件自增序列，配合时间戳生成唯一 ID
  let secSessionEventSeq = 0

  /**
   * 推送一条会话内即时事件
   * @param icon 图标组件
   * @param label 事件文案
   * @param css CSS 类名
   * @param meta.zoneIds 关联区域 ID 列表
   * @sideEffects 在队列头部插入新事件，超过 30 条时裁剪
   */
  function addSecEvent(icon: Component, label: string, css: string, meta?: { zoneIds?: string[] }) {
    const ts = Date.now()
    const time = formatSecurityTime(ts)
    secSessionEvents.value.unshift({
      id: `session-${ts}-${++secSessionEventSeq}`,
      icon,
      label,
      time,
      css,
      ts,
      zoneIds: meta?.zoneIds,
    })
    // 会话事件最多保留 30 条，超出部分截断
    if (secSessionEvents.value.length > 30) secSessionEvents.value.length = 30
  }

  /**
   * 拉取后端审计事件
   * @sideEffects 更新 secDbEvents/secAuditLoading
   * @exceptions 捕获异常后 toast 并记录 error 日志，不向上抛出
   */
  async function fetchSecAuditEvents() {
    secAuditLoading.value = true
    secAuditError.value = ''
    try {
      const { data } = await fetchSecurityPanelEvents({ limit: getMaxRemoteNotifications() })
      // 后端返回非数组时回退为空数组
      secDbEvents.value = (Array.isArray(data) ? data : []).map(mapSecurityEventRow)
    } catch (e) {
      logger.error('加载安防审计日志失败', e)
      secAuditError.value = getApiErrorMessage(e, '加载安防审计日志失败')
      chrome.notify(secAuditError.value, 'error')
    } finally {
      secAuditLoading.value = false
    }
  }

  return {
    secSessionEvents,
    secDbEvents,
    secEventFilter,
    secAuditLoading,
    secAuditError,
    secEventIconMap,
    secEventFilters,
    secEvents,
    displayedSecEvents,
    linkageFailureRecent,
    addSecEvent,
    fetchSecAuditEvents,
  }
}

/* 原 useSecurityEventsCalendar.ts 的实现 */
/** 安防页门禁事件日历：按月网格、按日筛选、视频预览、缩略图滚动 */

export function useSecurityEventsCalendar(eventsPath: Ref<string> | ComputedRef<string>) {
  const weekdayLabels = computed(() => '日,一,二,三,四,五,六'.split(','))
  const hasEvents = computed(() => !!eventsPath.value.trim())
  const loadingEvents = ref(false)
  const eventsValidation = useYamlValidation({
    method: 'get',
    endpoint: '/security/events/validate',
    request: async () => {
      const { data } = await validateSecurityEvents()
      return (data || {}) as Record<string, unknown>
    },
    mapMessage: (data: { message?: string } | undefined, ok: boolean) =>
      data?.message || (ok ? '连通正常' : '校验失败'),
  })
  const validatingEvents = eventsValidation.validating
  const eventsValidateMsg = eventsValidation.message
  const eventsValidateOk = eventsValidation.valid

  async function validateEventsPath() {
    await eventsValidation.validate('')
  }

  const events = ref<SecurityDoorEvent[]>([])
  const selectedDate = ref(new Date())
  const selectedEventIdx = ref(0)
  const isFullscreenViewer = ref(false)
  const eventShowVideo = ref(false)
  const videoError = ref(false)
  const thumbnailsContainerRef = ref<HTMLElement | null>(null)

  const currentYear = computed(() => selectedDate.value.getFullYear())
  const currentMonth = computed(() => selectedDate.value.getMonth())
  const calendarDays = computed(() => buildSecurityCalendarDays(currentYear.value, currentMonth.value))
  const isSameDay = isSameCalendarDay

  const selectedDateStr = computed(() =>
    formatLocaleDate(selectedDate.value, { year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA'),
  )
  const dayEvents = computed(() => events.value.filter((event) => event.date === selectedDateStr.value))
  const currentEventVideo = computed(() => resolveSecurityEventVideo(dayEvents.value[selectedEventIdx.value]))

  function clampSelectedEventIdx() {
    const max = Math.max(0, dayEvents.value.length - 1)
    if (selectedEventIdx.value > max) selectedEventIdx.value = max
  }

  function prevMonth() {
    selectedDate.value = new Date(currentYear.value, currentMonth.value - 1, 1)
  }

  function nextMonth() {
    selectedDate.value = new Date(currentYear.value, currentMonth.value + 1, 1)
  }

  function selectDate(date: Date) {
    selectedDate.value = date
    selectedEventIdx.value = 0
  }

  function onEventClick(idx: number) {
    selectedEventIdx.value = idx
    eventShowVideo.value = !!resolveSecurityEventVideo(dayEvents.value[idx])
    videoError.value = false
  }

  watch(
    () => [selectedEventIdx.value, currentEventVideo.value, selectedDateStr.value],
    () => {
      videoError.value = false
    },
  )

  watch(selectedEventIdx, () => {
    if (thumbnailsContainerRef.value) {
      const imgs = thumbnailsContainerRef.value.querySelectorAll('img')
      const target = imgs[selectedEventIdx.value] as HTMLElement | undefined
      if (target) {
        thumbnailsContainerRef.value.scrollTo({
          left: target.offsetLeft - thumbnailsContainerRef.value.offsetWidth / 2 + target.offsetWidth / 2,
          behavior: 'smooth',
        })
      }
    }
  })

  watch(dayEvents, () => {
    clampSelectedEventIdx()
  })

  async function fetchEvents() {
    const path = eventsPath.value.trim()
    if (!path) {
      events.value = []
      return
    }
    loadingEvents.value = true
    try {
      const res = await fetchSecurityEvents()
      events.value = res.data || []
      if (!events.value.length) {
        eventsValidateOk.value = false
        eventsValidateMsg.value = '路径可读但暂无事件记录'
      }
    } catch (error) {
      logger.error('获取安全事件失败', error)
      events.value = []
      eventsValidateOk.value = false
      eventsValidateMsg.value = '拉取事件失败，请点击「测试连通」检查 eventsPath'
    } finally {
      loadingEvents.value = false
      clampSelectedEventIdx()
    }
  }

  return {
    hasEvents,
    loadingEvents,
    validatingEvents,
    eventsValidateMsg,
    eventsValidateOk,
    validateEventsPath,
    weekdayLabels,
    currentYear,
    currentMonth,
    calendarDays,
    isSameDay,
    selectedDate,
    selectedEventIdx,
    dayEvents,
    currentEventVideo,
    isFullscreenViewer,
    eventShowVideo,
    videoError,
    thumbnailsContainerRef,
    prevMonth,
    nextMonth,
    selectDate,
    onEventClick,
    fetchEvents,
  }
}
