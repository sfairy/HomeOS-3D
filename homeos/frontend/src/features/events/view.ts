/**
 * 本文件由 2 个同特征族模块合并而成（判据见 STRUCTURE-DECISIONS.md §7.3，簇清单见 §8.2）。
 *
 * 合并依据：这些文件的**调用方集合完全相同**，且文件名共享同一特征前缀，
 * 属于同一职责的多个切面，而不是「主题相近」。原文件：
 *   - view-data.ts
 *   - view-filters.ts
 */
import { formatCount, hoursLabel, normalizeByDomain } from '../../domain/events/display'
import type { useChromeStore } from '../../kernel/ui/chrome-store'
import { clearEvents, fetchEntities, fetchEventMeta, fetchEventStats, fetchEvents } from '@/domain/api/entities'
import { getEntityDisplayName, hasEntityFriendlyName } from '@/domain/entity/derived'
import { formatEntitySelectOption } from '@/domain/entity/select'
import type { useEntitiesStore } from '@/domain/entity/store/entities.store'
import { configEpoch, getEventLogConfig } from '@/kernel/config/frontend-config.store'
import { getApiErrorMessage } from '@/kernel/core/error-message'
import { logger } from '@/kernel/core/logger'
import type { HaEntityState } from '@/kernel/entity'
import { notifyError } from '@/kernel/ui/toast'
import { getEntityDomain } from '@homeos/shared'
import { computed, ref, type Ref, watch } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'

/* ===== 以下来自 view-data.ts ===== */
/**
 * @file events-view-data.internals.ts
 * @module frontend/src/features/events/composables
 */

type EntitiesStore = ReturnType<typeof useEntitiesStore>
type ChromeStore = ReturnType<typeof useChromeStore>

/**
 * 每页拉取条数。
 *
 * 列表本身已虚拟化（`virtual-threshold: 40`），DOM 成本只跟可视行数有关，所以
 * 8 条/页只会白白多出 13 次往返与 13 次 spinner（100 条事件 = 13 个请求）。
 * 50 条/页把往返压到 2 次，虚拟化仍然只渲染可视窗口。
 */
const PAGE_SIZE = 50

/** 事件日志 meta / 小时窗口 */
export function createEventsViewMetaState(hours: Ref<number>) {
  const serverEventMeta = ref<Record<string, unknown> | null>(null)

  const eventLogMeta = computed(() => {
    void configEpoch.value
    const local = getEventLogConfig()
    const remote = serverEventMeta.value
    if (!remote) return local
    const retentionDays = Number(remote.retentionDays) > 0 ? Number(remote.retentionDays) : local.retentionDays
    const maxQueryHours = Number(remote.maxQueryHours) > 0 ? Number(remote.maxQueryHours) : local.maxQueryHours
    const remoteHours = Array.isArray(remote.hourOptions)
      ? remote.hourOptions.map((h) => Number(h)).filter((h) => h > 0 && h <= maxQueryHours)
      : []
    return {
      ...local,
      retentionDays,
      maxQueryHours,
      hourOptions: remoteHours.length ? remoteHours : local.hourOptions,
    }
  })

  const hourOptions = computed(() => eventLogMeta.value.hourOptions)

  const pageHint = computed(() => {
    const { retentionDays, maxQueryHours } = eventLogMeta.value
    return `浏览近 ${retentionDays} 天（最多 ${maxQueryHours} 小时）内持久化的实体状态变更（SQLite EventLog，超期自动清理）`
  })

  function syncHoursToRetention() {
    const opts = hourOptions.value
    if (!opts.length) return
    if (!opts.includes(hours.value)) {
      hours.value = opts[opts.length - 1]
    }
  }

  watch(hourOptions, syncHoursToRetention)

  async function loadEventMeta() {
    try {
      const { data } = await fetchEventMeta()
      serverEventMeta.value = data && typeof data === 'object' ? data : null
      syncHoursToRetention()
    } catch (e) {
      logger.debug('事件 meta 加载失败,使用本地配置', e)
    }
  }

  return { serverEventMeta, eventLogMeta, hourOptions, pageHint, syncHoursToRetention, loadEventMeta }
}

/** 列表 / 统计加载 */
export function createEventsViewLoaders(opts: {
  hours: Ref<number>
  entityFilter: Ref<string>
  domainFilter: Ref<string>
  page: Ref<number>
  entitiesStore: EntitiesStore
}) {
  const { hours, entityFilter, domainFilter, page, entitiesStore } = opts
  const events = ref<Array<Record<string, unknown>>>([])
  const total = ref(0)
  const totalPages = ref(1)
  const stats = ref<Record<string, unknown> | null>(null)
  const domainCatalog = ref<Array<{ domain: string; count: number }>>([])
  const loading = ref(false)
  const clearing = ref(false)
  const error = ref('')
  let eventsRequestSeq = 0
  let statsRequestSeq = 0

  function entityDisplayName(entityId: string) {
    // 只印名字：解析不到给占位文案，不把实体 ID 当事件卡片标题。
    return getEntityDisplayName(entityId, entitiesStore.entities[entityId]) || '未命名实体'
  }
  function hasFriendlyName(entityId: string) {
    return hasEntityFriendlyName(entitiesStore.entities[entityId])
  }

  async function loadStats() {
    const seq = ++statsRequestSeq
    try {
      const params: Record<string, unknown> = { hours: hours.value }
      if (entityFilter.value) params.entity_id = entityFilter.value
      if (domainFilter.value) params.domain = domainFilter.value
      const scoped = Boolean(entityFilter.value || domainFilter.value)
      if (scoped) {
        const [filtered, catalog] = await Promise.all([
          fetchEventStats(params),
          fetchEventStats({ hours: hours.value }),
        ])
        if (seq !== statsRequestSeq) return
        stats.value = filtered.data
        domainCatalog.value = normalizeByDomain(catalog.data?.byDomain)
      } else {
        const { data } = await fetchEventStats(params)
        if (seq !== statsRequestSeq) return
        stats.value = data
        domainCatalog.value = normalizeByDomain(data?.byDomain)
      }
    } catch (e) {
      if (seq !== statsRequestSeq) return
      logger.debug('事件统计加载失败', e)
      stats.value = null
    }
  }

  async function loadEvents() {
    const seq = ++eventsRequestSeq
    loading.value = true
    error.value = ''
    try {
      const params: Record<string, unknown> = {
        hours: hours.value,
        limit: PAGE_SIZE,
        page: page.value,
      }
      if (entityFilter.value) params.entity_id = entityFilter.value
      if (domainFilter.value) params.domain = domainFilter.value
      const { data } = await fetchEvents(params)
      if (seq !== eventsRequestSeq) return
      events.value = data?.events || []
      total.value = data?.total ?? events.value.length
      totalPages.value = data?.totalPages ?? 1
      page.value = data?.page ?? page.value
    } catch (e) {
      if (seq !== eventsRequestSeq) return
      logger.warn('事件加载失败', e)
      error.value = getApiErrorMessage(e, '加载失败')
      events.value = []
    } finally {
      if (seq === eventsRequestSeq) loading.value = false
    }
  }

  function reload() {
    page.value = 1
    void loadEvents().then(() => loadStats())
  }

  function goPage(p: number) {
    page.value = p
    loadEvents()
  }

  return {
    events,
    total,
    totalPages,
    stats,
    domainCatalog,
    loading,
    clearing,
    error,
    entityDisplayName,
    hasFriendlyName,
    loadStats,
    loadEvents,
    reload,
    goPage,
  }
}

/** 摘要卡片派生 */
export function createEventsViewSummaries(opts: {
  hours: Ref<number>
  entityFilter: Ref<string>
  domainFilter: Ref<string>
  events: Ref<Array<Record<string, unknown>>>
  total: Ref<number>
  stats: Ref<Record<string, unknown> | null>
  domainCatalog: Ref<Array<{ domain: string; count: number }>>
  entitiesStore: EntitiesStore
  entityDisplayName: (entityId: string) => string
}) {
  const { hours, entityFilter, domainFilter, events, total, stats, domainCatalog, entitiesStore, entityDisplayName } =
    opts

  const domainStatsPreview = computed(() => normalizeByDomain(stats.value?.byDomain).slice(0, 8))

  const domainFilterOptions = computed(() => {
    if (domainCatalog.value.length) return domainCatalog.value
    if (!domainFilter.value && !entityFilter.value) {
      const fromStats = normalizeByDomain(stats.value?.byDomain)
      if (fromStats.length) return fromStats
    }
    const rows = [...entitiesStore.domainCounts.entries()]
      .map(([domain, count]) => ({ domain, count: Number(count) || 0 }))
      .filter((row) => row.domain)
      .sort((a, b) => b.count - a.count)
    return rows.slice(0, 24)
  })

  const activeDomainCount = computed(() => normalizeByDomain(stats.value?.byDomain).length)

  const topEntitiesPreview = computed(() => {
    const rows = stats.value?.topEntities
    if (!Array.isArray(rows)) return []
    return rows.slice(0, 6)
  })

  const summaryMetrics = computed(() => {
    if (!stats.value) return []
    const domains = normalizeByDomain(stats.value?.byDomain)
    const topDomain = domains[0]
    return [
      { key: 'total', label: '总记录', value: formatCount(stats.value.total), tone: 'sky' },
      { key: 'domains', label: '活跃域', value: String(activeDomainCount.value), tone: 'pink' },
      {
        key: 'top',
        label: '最热域',
        value: topDomain?.domain || '—',
        tone: topDomain ? 'green' : 'muted',
      },
      { key: 'hours', label: '回溯窗口', value: hoursLabel(hours.value), tone: 'muted' },
    ]
  })

  const resultSummary = computed(() => {
    const parts = []
    if (domainFilter.value) parts.push(`域 ${domainFilter.value}`)
    if (entityFilter.value) {
      const name = entityDisplayName(entityFilter.value)
      const label = name !== entityFilter.value ? `${name}` : entityFilter.value
      parts.push(label)
    }
    if (parts.length) {
      return `筛选 ${parts.join(' · ')} · 本页 ${events.value.length} 条`
    }
    return `本页 ${events.value.length} 条 · 共 ${formatCount(total.value)} 条`
  })

  const ensuredEntityIds = computed(() => {
    const ids = new Set(events.value.map((evt) => evt.entityId as string).filter(Boolean))
    for (const row of topEntitiesPreview.value) {
      if (row?.entityId) ids.add(row.entityId)
    }
    return [...ids]
  })

  return {
    domainStatsPreview,
    domainFilterOptions,
    topEntitiesPreview,
    summaryMetrics,
    resultSummary,
    ensuredEntityIds,
  }
}

/** 服务端每次请求有一条 20 秒时间预算（防止反代超时），触顶就返回 `complete=false`。
 *  这里自动续删，把「点 30 次」变成「点 1 次」；每轮都把累计条数报给用户。 */
const CLEAR_ALL_MAX_ROUNDS = 40

export async function clearAllEventRecords(opts: {
  chrome: ChromeStore
  clearing: Ref<boolean>
  page: Ref<number>
  loadEvents: () => Promise<void>
  loadStats: () => Promise<void>
}) {
  const { chrome, clearing, page, loadEvents, loadStats } = opts
  const ok = await chrome.confirm(
    '将永久删除数据库中全部事件变更日志条目（含时间线缓存），此操作不可恢复。确定继续？',
    '清除全部记录',
    { type: 'danger', confirmText: '清除' },
  )
  if (!ok) return
  clearing.value = true
  try {
    let totalDeleted = 0
    let finished = false
    for (let round = 0; round < CLEAR_ALL_MAX_ROUNDS; round += 1) {
      const { data } = await clearEvents()
      const deletedThisRound = Number(data?.deleted ?? 0)
      totalDeleted += deletedThisRound
      // 这一轮一条都没删且仍未完成：继续请求只会空转（表被外部锁住 / 权限问题），
      // 停下来如实报告，比循环 40 次更清楚。
      if (data?.complete !== false || deletedThisRound <= 0) {
        finished = data?.complete !== false
        break
      }
      chrome.notify(`已清除 ${formatCount(totalDeleted)} 条记录，继续清理中（第 ${round + 2} 轮）…`, 'info')
    }
    if (finished) {
      chrome.notify(totalDeleted > 0 ? `已清除 ${formatCount(totalDeleted)} 条记录` : '记录已清空', 'success')
    } else {
      chrome.notify(
        `已清除 ${formatCount(totalDeleted)} 条记录，仍有剩余未删完：请检查是否有其他进程占用数据库后重试`,
        'warning',
      )
    }
    page.value = 1
    await Promise.all([loadEvents(), loadStats()])
  } catch (e) {
    notifyError(e, '清除失败')
  } finally {
    clearing.value = false
  }
}

/* ===== 以下来自 view-filters.ts ===== */
/**
 * @file events-view-filters.internals.ts
 * @module frontend/src/features/events/composables
 */

type EntityOption = { value: string; label: string; hint: string }

/** 实体下拉选项与域/实体筛选 */
export function createEventsViewFilters(opts: {
  entityFilter: Ref<string>
  domainFilter: Ref<string>
  entitiesStore: EntitiesStore
  stats: Ref<Record<string, unknown> | null>
  reload: () => void
  syncHoursToRetention: () => void
  hours: Ref<number>
}) {
  const { entityFilter, domainFilter, entitiesStore, stats, reload, syncHoursToRetention, hours } = opts

  const entitySelectOptions = ref<EntityOption[]>([])
  const entityOptionsLoading = ref(false)
  let entityOptionsRequestSeq = 0
  let entitySearchTimer: ReturnType<typeof setTimeout> | null = null

  function mapEntityOption(entityId: string, entity: HaEntityState | Record<string, unknown> | null | undefined) {
    return formatEntitySelectOption(entityId, entity)
  }

  function optionMatchesDomain(entityId: string, domain: string) {
    if (!domain) return true
    return entityId.startsWith(`${domain}.`)
  }

  function sortEntityOptions(rows: EntityOption[]) {
    return rows.sort((a, b) => a.label.localeCompare(b.label, 'zh'))
  }

  function ensureCurrentEntityOption(rows: EntityOption[], seen: Set<string>) {
    const id = entityFilter.value
    if (!id || seen.has(id)) return
    if (!optionMatchesDomain(id, domainFilter.value)) return
    seen.add(id)
    rows.unshift(mapEntityOption(id, entitiesStore.entities[id]))
  }

  function mergeEntityOptions(incoming: EntityOption[]) {
    const domain = domainFilter.value
    const seen = new Set(
      entitySelectOptions.value
        .filter((option) => optionMatchesDomain(option.value, domain))
        .map((option) => option.value),
    )
    const merged = entitySelectOptions.value.filter((option) => optionMatchesDomain(option.value, domain))
    for (const opt of incoming) {
      if (!opt?.value || seen.has(opt.value)) continue
      if (!optionMatchesDomain(opt.value, domain)) continue
      seen.add(opt.value)
      merged.push(opt)
    }
    ensureCurrentEntityOption(merged, seen)
    entitySelectOptions.value = sortEntityOptions(merged)
  }

  function replaceEntityOptions(incoming: EntityOption[]) {
    const domain = domainFilter.value
    const seen = new Set<string>()
    const next: EntityOption[] = []
    for (const opt of incoming) {
      if (!opt?.value || seen.has(opt.value)) continue
      if (!optionMatchesDomain(opt.value, domain)) continue
      seen.add(opt.value)
      next.push(opt)
    }
    ensureCurrentEntityOption(next, seen)
    entitySelectOptions.value = sortEntityOptions(next)
  }

  function syncOptionsFromStats() {
    const rows = stats.value?.topEntities
    if (!Array.isArray(rows) || !rows.length) return
    const domain = domainFilter.value
    const scoped = domain ? rows.filter((row) => optionMatchesDomain(String(row?.entityId || ''), domain)) : rows
    if (!scoped.length) return
    mergeEntityOptions(scoped.map((row) => mapEntityOption(row.entityId, entitiesStore.entities[row.entityId])))
  }

  async function fetchEntitySelectOptions(search = '') {
    const seq = ++entityOptionsRequestSeq
    entityOptionsLoading.value = true
    try {
      const searchTerm = search.trim()
      const domain = domainFilter.value
      if (domain) {
        entitySelectOptions.value = entitySelectOptions.value.filter((option) =>
          optionMatchesDomain(option.value, domain),
        )
      }
      if (!searchTerm) syncOptionsFromStats()
      const params: Record<string, unknown> = { limit: 80, page: 1 }
      if (searchTerm) params.search = searchTerm
      if (domain) params.domain = domain
      const { data } = await fetchEntities(params, { timeout: 30_000 })
      if (seq !== entityOptionsRequestSeq) return
      const rows = (data?.entities || []).map((entity: { entity_id: string }) =>
        mapEntityOption(entity.entity_id, entity),
      )
      if (searchTerm || domain) {
        replaceEntityOptions(rows)
      } else {
        mergeEntityOptions(rows)
      }
    } catch (error) {
      if (seq !== entityOptionsRequestSeq) return
      logger.debug('事件实体选项加载失败', error)
      if (search.trim()) entitySelectOptions.value = []
    } finally {
      if (seq === entityOptionsRequestSeq) entityOptionsLoading.value = false
    }
  }

  async function onEntitySelectOpen() {
    await fetchEntitySelectOptions('')
  }

  function onEntitySelectSearch(query: string) {
    if (entitySearchTimer) clearTimeout(entitySearchTimer)
    entitySearchTimer = setTimeout(() => {
      void fetchEntitySelectOptions(query)
    }, 250)
  }

  function syncDomainFromEntityId(entityId: string) {
    const dom = getEntityDomain(entityId).trim()
    if (dom && domainFilter.value !== dom) {
      domainFilter.value = dom
    }
  }

  function onEntitySelect(value: string) {
    entityFilter.value = value || ''
    if (value) syncDomainFromEntityId(value)
    reload()
  }

  function filterByEntity(entityId: string) {
    entityFilter.value = entityId
    syncDomainFromEntityId(entityId)
    mergeEntityOptions([mapEntityOption(entityId, entitiesStore.entities[entityId])])
    reload()
  }

  function applyDomainFilter(domain: string) {
    domainFilter.value = domain
    if (entityFilter.value && domain && !entityFilter.value.startsWith(`${domain}.`)) {
      entityFilter.value = ''
    }
    entitySelectOptions.value = domain
      ? entitySelectOptions.value.filter((option) => optionMatchesDomain(option.value, domain))
      : entitySelectOptions.value
    reload()
  }

  function onDomainFilterChange(domain: string) {
    const next = String(domain || '').trim()
    if (!next) {
      clearDomainFilter()
      return
    }
    applyDomainFilter(next)
  }

  function filterByDomain(domain: string) {
    if (domainFilter.value === domain) {
      clearDomainFilter()
      return
    }
    applyDomainFilter(domain)
  }

  function clearDomainFilter() {
    domainFilter.value = ''
    reload()
  }

  function clearAllFilters() {
    entityFilter.value = ''
    domainFilter.value = ''
    reload()
  }

  function applyHoursFromRoute(route: RouteLocationNormalizedLoaded) {
    const hoursQuery = route.query.hours
    const raw =
      typeof hoursQuery === 'string'
        ? hoursQuery.trim()
        : Array.isArray(hoursQuery)
          ? String(hoursQuery[0] || '').trim()
          : ''
    if (!raw) return
    const hoursValue = Number.parseInt(raw, 10)
    if (!Number.isFinite(hoursValue) || hoursValue <= 0) return
    hours.value = hoursValue
    syncHoursToRetention()
  }

  function applyEntityFilterFromRoute(route: RouteLocationNormalizedLoaded) {
    const entityQuery = route.query.entity_id
    const id = typeof entityQuery === 'string' ? entityQuery.trim() : ''
    entityFilter.value = id
    if (id) {
      mergeEntityOptions([mapEntityOption(id, entitiesStore.entities[id])])
    }
    applyHoursFromRoute(route)
  }

  watch(domainFilter, () => {
    void fetchEntitySelectOptions('')
  })

  function clearEntitySearchTimer() {
    if (entitySearchTimer) clearTimeout(entitySearchTimer)
    entitySearchTimer = null
  }

  return {
    entitySelectOptions,
    entityOptionsLoading,
    onEntitySelectOpen,
    onEntitySelectSearch,
    onEntitySelect,
    filterByEntity,
    filterByDomain,
    onDomainFilterChange,
    clearAllFilters,
    applyEntityFilterFromRoute,
    clearEntitySearchTimer,
  }
}
