import { appNotify } from '@/kernel/bridge/store-bridge'
import { userMessage } from '@/kernel/core/user-message'
import { assertStudioApiResponse, requestStudioApi } from '@/studio/shared/api/request'
import { canWriteClipboardItem, copyTextToClipboard } from '@homeos/shared/utils/clipboard'

async function apiFetch(
  path: string,
  options: { method?: string; body?: any; headers?: Record<string, string>; signal?: AbortSignal } = {},
) {
  const result = await requestStudioApi(path, options)
  if (result.text && result.payload === null && result.response.ok)
    throw new Error('接口返回格式异常：' + path.split('?')[0])
  return assertStudioApiResponse(result)
}

interface LogDictionary {
  phases: Record<string, string>
  context: Record<string, string>
  types: Record<string, string>
  levels: Record<string, string>
  sources: string[]
}

interface LogEntry {
  id: string
  level?: string
  source?: string
  category?: string
  message?: string
  eventType?: string
  timestamp?: string
  clientTimestamp?: string
  lastTimestamp?: string
  lastClientTimestamp?: string
  repeatCount?: number
  context?: Record<string, any>
  details?: string
}

interface LogResponse {
  items?: LogEntry[]
  categories?: string[]
  dictionary?: LogDictionary
  retentionDays?: number
  total?: number
  hasMore?: boolean
  nextOffset?: number
  storage?: Record<string, any>
  related?: boolean
}

interface QueryState {
  level: string
  category: string
  type: string
  source: string
  time: string
  search: string
  pageSessionId: string
  requestId: string
  correlationId: string
}

const EMPTY_DICTIONARY: LogDictionary = { phases: {}, context: {}, types: {}, levels: {}, sources: [] }

function formatTimestamp(timestamp: unknown): string {
  const parsed = new Date(String(timestamp || ''))
  if (Number.isNaN(parsed.getTime())) return '时间未知'
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
    hour12: false,
  })
    .format(parsed)
    .replace(/\//g, '-')
}

function formatContextEntry(dictionary: LogDictionary, key: string, value: unknown): string {
  const label = dictionary.context[key] || '其他信息'
  const phases = dictionary.phases || {}
  const display = key === 'phase' ? (Object.hasOwn(phases, String(value)) ? phases[String(value)] : '其他阶段') : value
  return `${label}：${display}`
}

/** 读取筛选结果文本（用于复制，不带格式参数，沿用导出接口的筛选口径）。 */
async function fetchFilteredLogText(query: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(`/api/v1/logs/export?${query}`, { cache: 'no-store', signal })
  if (!response.ok) throw new Error('读取筛选日志失败。')
  return response.text()
}

export function setupGlobalLog({ api: apiRequest }: { api: typeof apiFetch }) {
  const openButton = document.querySelector<HTMLButtonElement>('#global-log-open')
  const dialog = document.querySelector<HTMLDialogElement>('#global-log-dialog')
  if (!openButton || !dialog || openButton.dataset.globalLogReady === 'true') return null
  openButton.dataset.globalLogReady = 'true'
  const logDialog: HTMLDialogElement = dialog

  const closeButton = dialog.querySelector<HTMLButtonElement>('#global-log-close')!
  const closeFooterButton = dialog.querySelector<HTMLButtonElement>('#global-log-close-footer')!
  const refreshButton = dialog.querySelector<HTMLButtonElement>('#global-log-refresh')!
  const exportButton = dialog.querySelector<HTMLButtonElement>('#global-log-export')!
  const clearButton = dialog.querySelector<HTMLButtonElement>('#global-log-clear')!
  const moreButton = dialog.querySelector<HTMLButtonElement>('#global-log-more')!
  const levelSelect = dialog.querySelector<HTMLSelectElement>('#global-log-level')!
  const categorySelect = dialog.querySelector<HTMLSelectElement>('#global-log-category')!
  const searchInput = dialog.querySelector<HTMLInputElement>('#global-log-search')!
  const listElement = dialog.querySelector<HTMLElement>('#global-log-list')!
  const statusElement = dialog.querySelector<HTMLElement>('#global-log-status')!
  const typeSelect = dialog.querySelector<HTMLSelectElement>('#global-log-type')!
  const sourceSelect = dialog.querySelector<HTMLSelectElement>('#global-log-source')!
  const timeSelect = dialog.querySelector<HTMLSelectElement>('#global-log-time')!
  const faultsButton = dialog.querySelector<HTMLButtonElement>('#global-log-faults')!
  const formatSelect = dialog.querySelector<HTMLSelectElement>('#global-log-format')!
  const copyButton = dialog.querySelector<HTMLButtonElement>('#global-log-copy')!
  const copyButtonLabel = copyButton.textContent || '复制筛选结果'

  let dictionary: LogDictionary = EMPTY_DICTIONARY
  let preparedCopy: { key: string; text: string } | null = null
  let preparingCopy: { key: string; controller: AbortController } | null = null
  let pageSessionId = ''
  let lastListInteraction = 0
  let renderedListKey = ''
  let entries: LogEntry[] = []
  let refreshTimer: number | null = null
  let entryRequest: AbortController | null = null
  let searchTimer: number | null = null
  let activeQueryKey: string | null = null
  let nextOffset: number | null = null
  let pendingRefresh = false
  let requestId = ''
  let correlationId = ''
  const PAGE_SIZE = 200
  const backToAllButton = document.createElement('button')
  backToAllButton.type = 'button'
  backToAllButton.className = 'global-log-related'
  backToAllButton.textContent = '返回全部日志'
  backToAllButton.addEventListener('click', () => {
    pageSessionId = ''
    requestId = ''
    correlationId = ''
    void loadEntries()
  })

  function createRelatedButton(label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'global-log-related'
    button.textContent = label
    button.addEventListener('click', onClick)
    return button
  }

  async function copyLogText(text: string | Promise<string>): Promise<boolean> {
    try {
      const ok = await copyTextToClipboard(text)
      if (!ok) throw new Error('复制失败。')
      appNotify('日志已复制。', 'success')
      return true
    } catch (error) {
      appNotify(userMessage(error, '复制失败，请检查剪贴板权限。'), 'error')
      return false
    }
  }

  function renderEntries(entryList: LogEntry[]) {
    const scrollTop = listElement.scrollTop
    const openEventIds = new Set(
      [...listElement.querySelectorAll('details[open]')].map((element) => element.closest('article')?.dataset.eventId),
    )
    listElement.replaceChildren()
    if (!entryList.length) {
      const emptyElement = document.createElement('div')
      emptyElement.className = 'global-log-empty'
      emptyElement.textContent = '当前筛选条件下没有日志。'
      listElement.append(emptyElement)
      return
    }

    const fragment = document.createDocumentFragment()
    for (const entry of entryList) {
      const itemElement = document.createElement('article')
      itemElement.dataset.eventId = entry.id
      itemElement.className = `global-log-item ${entry.level || 'info'}`
      const levelIcon = document.createElement('i')
      levelIcon.setAttribute('aria-hidden', 'true')
      const bodyElement = document.createElement('div')
      const messageElement = document.createElement('strong')
      messageElement.textContent = entry.message || '未提供说明'
      const metaElement = document.createElement('span')
      const timeText = entry.clientTimestamp
        ? `客户端发生 ${formatTimestamp(entry.clientTimestamp)} · 接收 ${formatTimestamp(entry.timestamp)}`
        : formatTimestamp(entry.timestamp)
      const typeText = entry.eventType
        ? ` · ${dictionary.types[entry.eventType] || entry.eventType}`
        : entry.context?.eventType
          ? ` · ${entry.context.eventType}`
          : ''
      metaElement.textContent = `${timeText} · ${entry.source || '系统后台'} · ${entry.category || '系统'}${typeText}`
      bodyElement.append(messageElement, metaElement)

      const context = entry.context || {}
      if (
        context.projectName ||
        context.displayName ||
        context.entityId ||
        context.componentId ||
        context.componentIds ||
        context.modelType
      ) {
        const explanationElement = document.createElement('p')
        explanationElement.className = 'global-log-explanation'
        explanationElement.textContent = [
          context.projectName && `仪表盘：${context.projectName}`,
          context.displayName && `显示设备：${context.displayName}`,
          context.entityId &&
            `实体：${context.entityName ? context.entityName + '（' + context.entityId + '）' : context.entityId}`,
          (context.componentName || context.componentIds || context.componentId) &&
            `控件：${context.componentName || context.componentIds || context.componentId}`,
          context.modelType && `模型类型：${context.modelType}`,
        ]
          .filter(Boolean)
          .join(' · ')
        bodyElement.append(explanationElement)
      }
      for (const [key, label] of [
        ['reason', '失败原因'],
        ['hint', '建议检查'],
      ] as const) {
        if (!context[key]) continue
        const explanationElement = document.createElement('p')
        explanationElement.className = 'global-log-explanation'
        const prefix = key === 'reason' && context.eventType && context.eventType !== '运行故障' ? '说明' : label
        explanationElement.textContent = `${prefix}：${context[key]}`
        bodyElement.append(explanationElement)
      }
      if (entry.details || Object.keys(entry.context || {}).length) {
        const detailsElement = document.createElement('details')
        const summaryElement = document.createElement('summary')
        summaryElement.textContent = '查看详情'
        const detailsPreElement = document.createElement('pre')
        detailsPreElement.textContent = [
          ...Object.entries(entry.context || {})
            .filter(
              ([key, value]) =>
                key !== 'reason' && key !== 'hint' && value !== null && value !== undefined && value !== '',
            )
            .map(([key, value]) => formatContextEntry(dictionary, key, value)),
          entry.details || '',
        ]
          .filter(Boolean)
          .join('\n')
        detailsElement.open = openEventIds.has(entry.id)
        detailsElement.append(summaryElement, detailsPreElement)
        bodyElement.append(detailsElement)
      }
      const relatedRequestId = context.lastRequestId || context.requestId
      if (relatedRequestId || context.correlationId) {
        bodyElement.append(
          createRelatedButton('查看关联日志', () => {
            requestId = String(relatedRequestId || '')
            correlationId = String(context.correlationId || '')
            pageSessionId = ''
            for (const control of [levelSelect, categorySelect, typeSelect, sourceSelect, timeSelect, searchInput])
              control.value = ''
            return loadEntries()
          }),
        )
      }
      if (Number(entry.repeatCount || 1) > 1) {
        const repeatElement = document.createElement('span')
        repeatElement.textContent = `重复 ${entry.repeatCount} 次 · 最近${entry.lastClientTimestamp ? '发生' : '接收'} ${formatTimestamp(entry.lastClientTimestamp || entry.lastTimestamp || entry.timestamp)}`
        bodyElement.append(repeatElement)
      }
      const rowActions = document.createElement('div')
      rowActions.className = 'global-log-row-actions'
      rowActions.append(
        createRelatedButton('复制本条', () =>
          copyLogText(
            [
              `${formatTimestamp(entry.timestamp)} · ${entry.source}`,
              entry.message,
              ...Object.entries(context).map(([key, value]) => formatContextEntry(dictionary, key, value)),
              entry.details,
            ]
              .filter(Boolean)
              .join('\n'),
          ),
        ),
      )
      if (context.pageSessionId) {
        rowActions.append(
          createRelatedButton('查看本次页面', () => {
            pageSessionId = String(context.pageSessionId)
            requestId = ''
            correlationId = ''
            for (const control of [levelSelect, categorySelect, typeSelect, sourceSelect, timeSelect, searchInput])
              control.value = ''
            return loadEntries()
          }),
        )
      }
      bodyElement.append(rowActions)

      const levelBadge = document.createElement('b')
      levelBadge.textContent = dictionary.levels[entry.level || ''] || '信息'
      itemElement.append(levelIcon, bodyElement, levelBadge)
      fragment.append(itemElement)
    }
    listElement.append(fragment)
    listElement.scrollTop = scrollTop
  }

  function syncCategoryOptions(categories: string[]) {
    const current = categorySelect.value
    categorySelect.replaceChildren(new Option('全部分类', ''))
    for (const category of categories || []) categorySelect.add(new Option(category, category))
    categorySelect.value = [...categorySelect.options].some((option) => option.value === current) ? current : ''
  }

  function queryState(): QueryState {
    return {
      level: levelSelect.value,
      category: categorySelect.value,
      type: typeSelect.value,
      source: sourceSelect.value,
      time: timeSelect.value,
      search: searchInput.value.trim(),
      pageSessionId,
      requestId,
      correlationId,
    }
  }

  function buildQueryParams(): URLSearchParams {
    const params = new URLSearchParams()
    const state = queryState()
    if (state.level) params.set('level', state.level)
    if (state.category) params.set('category', state.category)
    if (state.search) params.set('search', state.search)
    if (state.type) params.set('eventType', state.type)
    if (state.source) params.set('source', state.source)
    if (state.time) params.set('hours', state.time)
    if (state.pageSessionId) params.set('pageSessionId', state.pageSessionId)
    if (state.requestId) params.set('requestId', state.requestId)
    if (state.correlationId) params.set('correlationId', state.correlationId)
    return params
  }

  function cancelPreparedCopy() {
    preparingCopy?.controller.abort()
    preparingCopy = null
    preparedCopy = null
    copyButton.textContent = copyButtonLabel
    copyButton.disabled = false
  }

  function invalidatePreparedCopyIfFilterChanged() {
    const active = preparingCopy ?? preparedCopy
    if (active && active.key !== buildQueryParams().toString()) cancelPreparedCopy()
  }

  async function copyFilteredLogs() {
    invalidatePreparedCopyIfFilterChanged()
    const query = buildQueryParams().toString()
    if (canWriteClipboardItem()) return copyLogText(fetchFilteredLogText(query))
    if (preparedCopy) {
      const pending = preparedCopy
      await copyLogText(pending.text)
      if (preparedCopy === pending) cancelPreparedCopy()
      return
    }
    if (preparingCopy) return
    const pending = { key: query, controller: new AbortController() }
    preparingCopy = pending
    copyButton.disabled = true
    copyButton.textContent = '正在准备筛选日志…'
    try {
      const text = await fetchFilteredLogText(query, pending.controller.signal)
      if (preparingCopy !== pending) return
      if (!logDialog.open || query !== buildQueryParams().toString()) {
        cancelPreparedCopy()
        return
      }
      preparedCopy = { key: query, text }
      preparingCopy = null
      copyButton.textContent = '复制已准备的日志'
      copyButton.disabled = false
    } catch (error) {
      if (preparingCopy !== pending) return
      cancelPreparedCopy()
      appNotify(userMessage(error, '读取筛选日志失败。'), 'error')
    }
  }

  function shouldPauseAutomaticRefresh(): boolean {
    const selection = window.getSelection?.()
    return (
      Date.now() - lastListInteraction < 1800 ||
      Boolean(listElement.querySelector('details[open]')) ||
      Boolean(
        selection &&
          !selection.isCollapsed &&
          (listElement.contains(selection.anchorNode) || listElement.contains(selection.focusNode)),
      )
    )
  }

  listElement.addEventListener(
    'scroll',
    () => {
      lastListInteraction = Date.now()
    },
    { passive: true },
  )

  function resetEntriesState(key: string | null) {
    entryRequest?.abort()
    entryRequest = null
    pendingRefresh = false
    activeQueryKey = key
    entries = []
    renderedListKey = ''
    nextOffset = null
    moreButton.hidden = true
    refreshButton.disabled = false
    listElement.replaceChildren()
    statusElement.textContent = '正在读取全局日志…'
  }

  async function loadEntries({ append = false, automatic = false }: { append?: boolean; automatic?: boolean } = {}) {
    invalidatePreparedCopyIfFilterChanged()
    const params = buildQueryParams()
    const key = params.toString()
    if (activeQueryKey !== key) resetEntriesState(key)
    if (append && nextOffset == null) return
    if (entryRequest) {
      if (!append && !automatic) pendingRefresh = true
      return
    }
    const controller = (entryRequest = new AbortController())
    refreshButton.disabled = true
    moreButton.disabled = true
    if (!automatic && !append) statusElement.textContent = '正在读取全局日志…'
    try {
      params.set('limit', String(PAGE_SIZE))
      params.set('offset', String((append && nextOffset) || 0))
      const response = (await apiRequest(`/logs?${params}`, { signal: controller.signal })) as LogResponse
      if (
        controller !== entryRequest ||
        key !== buildQueryParams().toString() ||
        (automatic && shouldPauseAutomaticRefresh())
      )
        return
      if (response?.dictionary) {
        dictionary = response.dictionary
        if (typeSelect.options.length <= 1) {
          for (const [value, label] of Object.entries(dictionary.types || {})) typeSelect.add(new Option(label, value))
          for (const value of dictionary.sources || []) sourceSelect.add(new Option(value, value))
        }
      }
      const items = response?.items || []
      entries = append ? [...new Map([...entries, ...items].map((item) => [item.id, item])).values()] : items
      nextOffset = response?.hasMore ? (response.nextOffset ?? null) : null
      const categories = response?.categories || []
      if (
        JSON.stringify([...categorySelect.options].slice(1).map((option) => option.value)) !==
        JSON.stringify(categories)
      )
        syncCategoryOptions(categories)
      const listKey = JSON.stringify([key, entries.map((item) => [item.id, item.lastTimestamp, item.repeatCount])])
      if (!automatic || renderedListKey !== listKey) renderEntries(entries)
      renderedListKey = listKey
      faultsButton.setAttribute('aria-pressed', String(typeSelect.value === 'fault'))
      const storage = response?.storage || {}
      const sizeLimitText = storage.maxBytes ? ` / ${(storage.maxBytes / 1024 / 1024).toFixed(0)} MB 上限` : ''
      const autoRefreshNote = entries.length > PAGE_SIZE ? ' · 查看历史时暂停自动刷新' : ''
      const storageErrorText =
        storage.healthy === false
          ? ` · 日志存储异常：${storage.lastError || '写入失败'}（待写 ${storage.pendingEvents || 0}，丢弃 ${storage.droppedEvents || 0}）`
          : ''
      const writeFailureText =
        storage.healthy !== false && (storage.writeFailures > 0 || storage.droppedEvents > 0)
          ? ` · 历史写入失败 ${storage.writeFailures || 0} 次，丢弃 ${storage.droppedEvents || 0} 条`
          : ''
      const scopePrefix = pageSessionId
        ? '正在查看本次页面的记录 · '
        : correlationId
          ? '正在查看同类故障及所选请求的关联日志 · '
          : requestId
            ? '正在查看同一请求的关联日志 · '
            : ''
      statusElement.textContent = `${scopePrefix}已显示 ${entries.length} / ${response?.total ?? entries.length} 条 · 自动保留最近 ${storage.retentionDays || response?.retentionDays || 7} 天${sizeLimitText}${autoRefreshNote}${storageErrorText}${writeFailureText}`
      if (pageSessionId || requestId || correlationId) statusElement.append(backToAllButton)
      moreButton.hidden = nextOffset == null
    } catch (error) {
      if (controller !== entryRequest || key !== buildQueryParams().toString()) return
      statusElement.textContent = userMessage(error, '日志读取失败。')
      if (!append && !automatic) {
        renderedListKey = ''
        entries = []
        nextOffset = null
        moreButton.hidden = true
        renderEntries([])
      }
    } finally {
      if (controller === entryRequest) {
        entryRequest = null
        refreshButton.disabled = false
        moreButton.disabled = false
        if (pendingRefresh) {
          pendingRefresh = false
          void loadEntries()
        }
      }
    }
  }

  function stopAutoRefresh() {
    if (refreshTimer !== null) window.clearInterval(refreshTimer)
    refreshTimer = null
  }

  async function openDialog() {
    if (!logDialog.open) logDialog.showModal()
    await loadEntries()
    stopAutoRefresh()
    if (logDialog.open) {
      refreshTimer = window.setInterval(() => {
        if (entries.length <= PAGE_SIZE && !shouldPauseAutomaticRefresh()) void loadEntries({ automatic: true })
      }, 10000)
    }
  }

  function closeDialog() {
    stopAutoRefresh()
    if (logDialog.open) logDialog.close()
  }

  openButton.addEventListener('click', openDialog)
  closeButton.addEventListener('click', closeDialog)
  closeFooterButton.addEventListener('click', closeDialog)
  refreshButton.addEventListener('click', () => loadEntries())
  moreButton.addEventListener('click', () => loadEntries({ append: true }))
  for (const control of [levelSelect, categorySelect, typeSelect, sourceSelect, timeSelect]) {
    control.addEventListener('change', () => {
      requestId = ''
      correlationId = ''
      pageSessionId = ''
      void loadEntries()
    })
  }
  faultsButton.addEventListener('click', () => {
    typeSelect.value = typeSelect.value === 'fault' ? '' : 'fault'
    requestId = ''
    correlationId = ''
    pageSessionId = ''
    void loadEntries()
  })
  copyButton.addEventListener('click', copyFilteredLogs)
  searchInput.addEventListener('input', () => {
    requestId = ''
    correlationId = ''
    pageSessionId = ''
    invalidatePreparedCopyIfFilterChanged()
    const nextKey = buildQueryParams().toString()
    if (activeQueryKey !== nextKey) resetEntriesState(nextKey)
    if (searchTimer !== null) window.clearTimeout(searchTimer)
    searchTimer = window.setTimeout(() => loadEntries(), 250)
  })
  logDialog.addEventListener('close', () => {
    if (logDialog.open) return
    if (searchTimer !== null) window.clearTimeout(searchTimer)
    searchTimer = null
    stopAutoRefresh()
    cancelPreparedCopy()
    resetEntriesState(null)
  })
  exportButton.addEventListener('click', async () => {
    exportButton.disabled = true
    try {
      const params = buildQueryParams()
      const format = formatSelect.value || 'txt'
      params.set('format', format)
      const response = await fetch(`/api/v1/logs/export?${params}`, { cache: 'no-store' })
      if (!response.ok) throw new Error('日志导出失败，请稍后重试。')
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = `homeos-global-log-${new Date().toISOString().slice(0, 10)}.${format}`
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
      appNotify('日志文件已生成。', 'success')
    } catch (error) {
      appNotify(userMessage(error, '日志导出失败，请稍后重试。'), 'error')
    } finally {
      exportButton.disabled = false
    }
  })
  clearButton.addEventListener('click', async () => {
    const { shellConfirm } = await import('@/studio/platform/shell-chrome')
    if (
      !(await shellConfirm({
        title: '清空全局日志',
        message: '确定清空当前全局日志吗？清空后无法恢复。',
        confirmLabel: '清空',
        cancelLabel: '取消',
        tone: 'danger',
      }))
    )
      return
    clearButton.disabled = true
    try {
      await apiRequest('/logs', { method: 'DELETE' })
      cancelPreparedCopy()
      resetEntriesState(null)
      appNotify('日志已清空。', 'success')
      if (!logDialog.open) return
      await loadEntries()
    } catch (error) {
      statusElement.textContent = userMessage(error, '日志清空失败。')
      appNotify(userMessage(error, '日志清空失败。'), 'error')
    } finally {
      clearButton.disabled = false
    }
  })

  return { open: openDialog, refresh: loadEntries }
}

const globalLog = setupGlobalLog({
  api: apiFetch,
})
if (new URLSearchParams(window.location.search).get('view') === 'global-log') globalLog?.open()
