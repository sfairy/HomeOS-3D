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
  diagnosisVersion?: number
  abnormalIds?: string[]
}

interface ScopeQuery {
  pageSessionId?: string
  requestId?: string
  correlationId?: string
}

interface LogScope {
  label: string
  query: ScopeQuery
  anchor?: string
}

interface CopyOperation {
  cancel: () => void
  current: () => boolean
  run: <T>(task: (signal: AbortSignal) => Promise<T>) => Promise<T>
}

interface RenderRestore {
  top?: number
  open?: Set<string>
  anchor?: string
  count?: number
}

const EMPTY_DICTIONARY: LogDictionary = { phases: {}, context: {}, types: {}, levels: {}, sources: [] }

const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
  hour12: false,
  timeZoneName: 'short',
} as Intl.DateTimeFormatOptions)

function formatTimestamp(timestamp: unknown): string {
  const parsed = new Date(String(timestamp || ''))
  if (Number.isNaN(parsed.getTime())) return '时间未知'
  return timeFormatter.format(parsed).replace(/\//g, '-')
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = '',
  className = '',
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text) element.textContent = text
  return element
}

function createButton(label: string, onClick: () => void, className = '') {
  const button = createElement('button', label, className)
  button.type = 'button'
  button.addEventListener('click', onClick)
  return button
}

/** 15 秒超时的操作上下文；新操作开始会取消旧操作。 */
function beginOperation(): CopyOperation & { cancel: () => void } {
  const controller = new AbortController()
  let timedOut = false
  const timer = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, 15000)
  const aborted = new Promise<never>((_, reject) =>
    controller.signal.addEventListener(
      'abort',
      () => {
        reject(new Error(timedOut ? '读取日志超时，请重试。' : '已取消。'))
      },
      { once: true },
    ),
  )
  return {
    cancel: () => controller.abort(),
    current: () => !controller.signal.aborted,
    run: (task) => Promise.race([aborted, task(controller.signal)]).finally(() => window.clearTimeout(timer)),
  }
}

function eventTimeText(entry: LogEntry): string {
  if (entry.context?.requestTimestamp) return '所选请求 ' + formatTimestamp(entry.context.requestTimestamp)
  const last = entry.lastClientTimestamp || entry.clientTimestamp || entry.lastTimestamp || entry.timestamp
  return (Number(entry.repeatCount || 1) > 1 ? '最近发生 ' : '') + formatTimestamp(last)
}

function eventTimestamps(entry: LogEntry): string[] {
  return (
    [
      ['首次接收', entry.timestamp],
      ['最近接收', entry.lastTimestamp],
      ['客户端发生', entry.clientTimestamp],
      ['客户端最近发生', entry.lastClientTimestamp],
    ] as const
  )
    .filter(([, value]) => value)
    .map(([label, value]) => label + '：' + formatTimestamp(value))
}

function formatContextEntry(dictionary: LogDictionary, key: string, value: unknown): string {
  const label = dictionary.context[key] || '其他信息'
  const phases = dictionary.phases || {}
  const display = key === 'phase' ? (Object.hasOwn(phases, String(value)) ? phases[String(value)] : '其他阶段') : value
  return `${label}：${display}`
}

/** 读取筛选结果文本（用于复制，不带格式参数，沿用导出接口的筛选口径）。 */
async function fetchLogExport(
  query: URLSearchParams,
  signal: AbortSignal | undefined,
  asBlob = false,
): Promise<string | Blob> {
  const response = await fetch(`/api/v1/logs/export?${query}`, { cache: 'no-store', signal })
  if (response.status === 401) throw new Error('登录状态已失效，请重新登录。')
  if (!response.ok) throw new Error('读取筛选日志失败，请重试。')
  const contentType = response.headers?.get('content-type') || ''
  const jsonl = query.get('format') === 'jsonl'
  if (contentType && !(jsonl ? contentType.includes('application/x-ndjson') : contentType.includes('text/plain')))
    throw new Error('导出内容格式异常，请重试。')
  if (asBlob) return response.blob()
  const text = await response.text()
  if (!text.trim()) throw new Error('筛选结果为空。')
  return text
}

export function setupGlobalLog({ api: apiRequest }: { api: typeof apiFetch }) {
  const openButton = document.querySelector<HTMLButtonElement>('#global-log-open')
  const dialog = document.querySelector<HTMLDialogElement>('#global-log-dialog')
  if (!openButton || !dialog || openButton.dataset.globalLogReady === 'true') return null
  openButton.dataset.globalLogReady = 'true'
  const logDialog: HTMLDialogElement = dialog
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => dialog.querySelector<T>(`#global-log-${id}`) as T

  const listElement = byId('list')
  const scrollElement = byId('scroll')
  const statusElement = byId('status')
  const searchInput = byId<HTMLInputElement>('search')
  const toggleButton = byId<HTMLButtonElement>('toggle')
  const filtersElement = byId('filters')
  const allButton = byId<HTMLButtonElement>('all')
  const faultsButton = byId<HTMLButtonElement>('faults')
  const filters = {
    level: byId<HTMLSelectElement>('level'),
    category: byId<HTMLSelectElement>('category'),
    eventType: byId<HTMLSelectElement>('type'),
    source: byId<HTMLSelectElement>('source'),
    hours: byId<HTMLSelectElement>('time'),
  }
  const bannerElement = byId('banner')
  const scopeElement = byId('scope')
  const autoElement = byId('auto')
  const moreButton = byId<HTMLButtonElement>('more')
  const refreshButton = byId<HTMLButtonElement>('refresh')
  const copyButton = byId<HTMLButtonElement>('copy')
  const exportButton = byId<HTMLButtonElement>('export')
  const formatSelect = byId<HTMLSelectElement>('format')
  const clearButton = byId<HTMLButtonElement>('clear')
  const manualElement = byId('manual')
  const manualText = byId<HTMLTextAreaElement>('text')
  const closeButton = byId<HTMLButtonElement>('close')
  const returnButton = byId<HTMLButtonElement>('return')
  const dismissButton = byId<HTMLButtonElement>('dismiss')
  const PAGE_SIZE = 200

  let dictionary: LogDictionary = EMPTY_DICTIONARY
  let scope: LogScope | null = null
  let previousSnapshot: {
    query: URLSearchParams
    expanded: boolean
    top: number
    anchor?: string
    open: Set<string>
    count: number
  } | null = null
  let abnormalOnly = false
  let diagnosisSupported = false
  let entryOperation: (CopyOperation & { cancel: () => void }) | null = null
  let dataKey = ''
  let entries: LogEntry[] = []
  let abnormalIds: Set<string> | null = null
  let lastScrollInteraction = 0
  let lastRefreshTime = ''
  let activeQueryKey: string | null = null
  let nextOffset: number | null = null
  let copyOperation: (CopyOperation & { cancel: () => void }) | null = null
  let preparedCopy: { text: string; key: string; version: string } | null = null
  let searchTimer: number | null = null
  let autoRefreshTimer: number | null = null
  let pauseHintTimer: number | null = null
  let clearOperation: object | null = null
  let restoringControls = false
  const viewportMeta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
  let previousViewportContent: string | null = null

  function buildQueryParams(): URLSearchParams {
    const params = new URLSearchParams()
    for (const [key, control] of Object.entries(filters)) {
      if (control.value) params.set(key, control.value)
    }
    if (searchInput.value.trim()) params.set('search', searchInput.value.trim())
    if (abnormalOnly) params.set('abnormalOnly', 'true')
    if (scope) {
      for (const [key, value] of Object.entries(scope.query)) {
        if (value) params.set(key, value)
      }
    }
    return params
  }

  function updateFilterButtons() {
    const activeCount = Object.values(filters).filter((control) => control.value).length
    toggleButton.textContent = activeCount ? `更多筛选 (${activeCount})` : '更多筛选'
    toggleButton.classList.toggle('has-filters', activeCount > 0)
    toggleButton.setAttribute('aria-expanded', String(!filtersElement.hidden))
    allButton.setAttribute('aria-pressed', String(!abnormalOnly))
    faultsButton.setAttribute('aria-pressed', String(abnormalOnly))
  }

  function restoreControls(state: { query: URLSearchParams; expanded: boolean } | null) {
    restoringControls = true
    try {
      for (const [key, control] of Object.entries(filters)) {
        const next = state?.query.get(key) || ''
        if (next !== control.value) control.value = next
      }
    } finally {
      restoringControls = false
    }
    searchInput.value = state?.query.get('search') || ''
    abnormalOnly = state?.query.has('abnormalOnly') || false
    filtersElement.hidden = !state?.expanded
    updateFilterButtons()
  }

  function updateBanner(countText: string) {
    bannerElement.hidden = !scope
    scopeElement.textContent = scope ? `${scope.label} · ${countText}` : ''
  }

  function clearSearchTimer() {
    if (searchTimer !== null) window.clearTimeout(searchTimer)
    searchTimer = null
  }

  function openScope(entry: LogEntry, pageSession = false) {
    const context = entry.context || {}
    previousSnapshot ??= {
      query: buildQueryParams(),
      expanded: !filtersElement.hidden,
      top: scrollElement.scrollTop,
      anchor: entry.id,
      open: currentOpenIds(),
      count: entries.length,
    }
    scope = pageSession
      ? { label: '本次页面', query: { pageSessionId: context.pageSessionId } }
      : {
          label: context.correlationId ? '关联日志 · 故障组与所选请求' : '关联日志 · 同一请求',
          query: { requestId: context.requestId, correlationId: context.correlationId },
        }
    scope.anchor = entry.id
    restoreControls(null)
    clearSearchTimer()
    updateBanner('正在读取…')
    scrollElement.scrollTop = 0
    const bodyElement = dialog?.querySelector<HTMLElement>('.global-log-body')
    if (bodyElement) bodyElement.scrollTop = 0
    bannerElement.focus({ preventScroll: true })
    void loadEntries()
  }

  function returnToAll() {
    const snapshot = previousSnapshot
    previousSnapshot = null
    scope = null
    updateBanner('')
    if (snapshot) restoreControls({ query: snapshot.query, expanded: snapshot.expanded })
    clearSearchTimer()
    void loadEntries({ restore: snapshot })
  }

  function currentOpenIds(): Set<string> {
    return new Set(
      [...listElement.querySelectorAll('details[open]')].map(
        (element) => (element.closest('article') as HTMLElement | null)?.dataset.eventId || '',
      ),
    )
  }

  function isAbnormal(entry: LogEntry): boolean {
    if (abnormalIds) return abnormalIds.has(entry.id)
    return (
      entry.level === 'error' ||
      (entry.level !== 'success' && (entry.eventType === 'fault' || entry.context?.eventType === '运行故障'))
    )
  }

  function entryCopyText(entry: LogEntry): string {
    return [
      eventTimeText(entry) + ' · ' + entry.source,
      entry.message,
      '事件编号：' + entry.id,
      ...eventTimestamps(entry),
      '次数：' + (entry.repeatCount || 1),
      ...Object.entries(entry.context || {}).map(([key, value]) => formatContextEntry(dictionary, key, value)),
      entry.details,
    ]
      .filter(Boolean)
      .join('\n')
  }

  function renderEntries(entryList: LogEntry[], restore?: RenderRestore) {
    const nextTop = restore?.top ?? scrollElement.scrollTop
    const openIds = restore?.open ?? currentOpenIds()
    const fragment = document.createDocumentFragment()
    if (!entryList.length) fragment.append(createElement('div', '当前筛选条件下没有日志。', 'global-log-empty'))
    let anchorButton: HTMLButtonElement | null = null
    for (const entry of entryList) {
      const context = entry.context || {}
      const abnormal = isAbnormal(entry)
      const itemElement = createElement('article', '', `global-log-item ${entry.level || 'info'}`)
      itemElement.dataset.eventId = entry.id
      itemElement.dataset.abnormal = String(abnormal)

      const titleElement = createElement('div', '', 'global-log-title')
      const strongElement = createElement('strong')
      const operationMessage = abnormal && context.operation && /^接口(?:运行异常|返回错误)：/.test(entry.message || '')
      strongElement.textContent = operationMessage ? `${context.operation}失败` : entry.message || '未提供说明'
      titleElement.append(createElement('b', dictionary.levels[entry.level || ''] || '信息'), strongElement)
      if (Number(entry.repeatCount || 1) > 1) titleElement.append(createElement('span', `重复 ${entry.repeatCount} 次`))

      const bodyElement = createElement('div')
      const originText = [
        eventTimeText(entry),
        entry.source,
        entry.category,
        dictionary.types[entry.eventType || ''],
      ].filter(Boolean)
      if (operationMessage && context.status) originText.push('HTTP ' + context.status)
      if (scope?.query.requestId)
        originText.push(context.requestId === scope.query.requestId ? '本次请求' : '仅同组线索')
      bodyElement.append(createElement('div', originText.join(' · '), 'global-log-origin'))

      const targets = [
        context.projectName,
        context.displayName,
        context.entityName || context.entityId,
        context.componentName || context.componentIds || context.componentId,
        context.modelType,
      ].filter(Boolean)
      if (targets.length) bodyElement.append(createElement('p', targets.join(' · '), 'global-log-target'))

      const causeText = context.causeReason || context.reason
      for (const [key, label, value] of [
        ['reason', abnormal ? '失败原因' : '说明', causeText],
        ['hint', '建议检查', context.hint],
      ] as const) {
        if (!value) continue
        const explanation = createElement('div', '', 'global-log-explanation ' + key)
        explanation.append(createElement('span', label + '：'), createElement('div', String(value)))
        bodyElement.append(explanation)
      }

      const detailsElement = document.createElement('details')
      detailsElement.open = openIds.has(entry.id)
      const detailLines = ['事件编号：' + entry.id, ...eventTimestamps(entry)]
      if (operationMessage) detailLines.push(entry.message || '')
      for (const [key, value] of Object.entries(context)) {
        if (key === 'hint') continue
        if ((key === 'reason' || key === 'causeReason') && value === causeText) continue
        detailLines.push(formatContextEntry(dictionary, key, value))
      }
      if (entry.details) detailLines.push(entry.details)
      detailsElement.append(createElement('summary', '技术详情'), createElement('pre', detailLines.join('\n')))

      const rowActions = createElement('div', '', 'global-log-row-actions')
      if (abnormal) {
        const diagnosisButton = createButton(
          '复制故障诊断',
          async () => {
            diagnosisButton.disabled = true
            diagnosisButton.textContent = '正在生成…'
            try {
              await copyDiagnosis(entry)
            } finally {
              diagnosisButton.disabled = false
              diagnosisButton.textContent = '复制故障诊断'
            }
          },
          'primary',
        )
        rowActions.append(diagnosisButton)
      }
      if (abnormal && (context.requestId || context.correlationId)) {
        const relatedButton = createButton('查看关联日志', () => openScope(entry))
        if (restore?.anchor === entry.id) anchorButton = relatedButton
        rowActions.append(relatedButton)
      }
      rowActions.append(createButton('复制本条', () => copyWithFallback(() => entryCopyText(entry))))
      if (abnormal && context.pageSessionId) {
        const pageButton = createButton('查看本次页面', () => openScope(entry, true))
        if (!anchorButton && restore?.anchor === entry.id) anchorButton = pageButton
        rowActions.append(pageButton)
      }
      bodyElement.append(detailsElement, rowActions)
      itemElement.append(titleElement, bodyElement)
      fragment.append(itemElement)
    }
    listElement.replaceChildren(fragment)
    scrollElement.scrollTop = nextTop
    if (restore) (anchorButton || searchInput).focus({ preventScroll: true })
  }

  function resetCopyState() {
    copyOperation?.cancel()
    copyOperation = preparedCopy = null
    copyButton.textContent = '复制筛选结果'
    copyButton.disabled = exportButton.disabled = false
    manualElement.hidden = true
    manualText.value = ''
    updateAutoRefreshHint()
  }

  function showManualCopy(text: string) {
    manualElement.hidden = false
    manualText.value = text
    manualText.focus()
    manualText.select()
    manualElement.scrollIntoView({ block: 'nearest' })
  }

  function beginCopyOperation() {
    resetCopyState()
    const base = beginOperation()
    const queryKey = buildQueryParams().toString()
    const operation: CopyOperation & { cancel: () => void } = {
      cancel: () => base.cancel(),
      current: () => operation === copyOperation && logDialog.open && queryKey === buildQueryParams().toString(),
      run: (task) => base.run(task),
    }
    copyOperation = operation
    updateAutoRefreshHint()
    return operation
  }

  function finishCopyOperation(operation: CopyOperation & { cancel: () => void }) {
    if (copyOperation === operation) {
      copyOperation = null
      copyButton.disabled = false
      if (!preparedCopy) copyButton.textContent = '复制筛选结果'
      updateAutoRefreshHint()
    }
  }

  async function copyWithFallback<T extends string | Promise<string>>(
    producer: (signal: AbortSignal) => T,
    { filtered = false }: { filtered?: boolean } = {},
  ) {
    const operation = beginCopyOperation()
    const taskResult = operation.run(async (signal) => {
      const value = producer(signal)
      if (!operation.current()) throw new Error('复制已取消。')
      return value
    })
    if (filtered) {
      copyButton.disabled = true
      copyButton.textContent = '正在准备…'
    }
    try {
      if (filtered && !canWriteClipboardItem()) {
        const text = await taskResult
        if (!operation.current()) return
        preparedCopy = { text, key: buildQueryParams().toString(), version: dataKey }
        copyButton.textContent = '复制已准备的日志'
        return
      }
      const result = await taskResult
      const ok = await copyTextToClipboard(canWriteClipboardItem() ? result : await result)
      if (!ok) throw new Error('复制失败。')
      if (operation.current()) appNotify('日志已复制。', 'success')
    } catch {
      if (!operation.current()) return
      try {
        const text = await taskResult
        if (operation.current()) showManualCopy(String(text))
      } catch (error) {
        if (operation.current()) appNotify(userMessage(error, '日志读取失败，请重试。'), 'error')
      }
    } finally {
      finishCopyOperation(operation)
    }
  }

  function copyDiagnosis(entry: LogEntry) {
    const context = entry.context || {}
    return copyWithFallback(async (signal) => {
      if (!diagnosisSupported || !entry.id) {
        const code = /^[A-Z][A-Z0-9_]{1,80}$/.test(context.code || '') ? context.code : '未记录'
        return [
          'HomeOS · 仅有本条记录，当前服务不支持关联诊断。',
          eventTimeText(entry),
          '诊断代码：' + code,
          '未取得后台详情，请核对服务版本。',
        ].join('\n')
      }
      const params = new URLSearchParams({ eventId: entry.id })
      if (context.requestId) params.set('requestId', context.requestId)
      const result = (await apiRequest(`/logs/diagnosis?${params}`, { signal })) as any
      if (result?.eventId !== entry.id || typeof result.text !== 'string' || !result.text.trim())
        throw new Error('未取得当前故障诊断，请刷新后重试。')
      return result.text
    })
  }

  async function copyFilteredLogs() {
    const params = buildQueryParams()
    if (preparedCopy && preparedCopy.key === params.toString() && preparedCopy.version === dataKey) {
      const cached = preparedCopy.text
      const base = beginOperation()
      copyOperation = {
        cancel: () => base.cancel(),
        current: () => copyOperation !== null && logDialog.open,
        run: (task) => base.run(task),
      }
      const operation = copyOperation
      try {
        const ok = await operation.run(async () => copyTextToClipboard(cached))
        if (!ok) throw new Error('复制失败。')
        if (operation.current()) appNotify('日志已复制。', 'success')
      } catch {
        if (operation.current()) showManualCopy(cached)
      } finally {
        finishCopyOperation(operation)
      }
      return
    }
    return copyWithFallback((signal) => fetchLogExport(params, signal) as Promise<string>, { filtered: true })
  }

  async function exportLogs() {
    const operation = beginCopyOperation()
    const params = buildQueryParams()
    const format = formatSelect.value || 'txt'
    params.set('format', format)
    exportButton.disabled = true
    try {
      const blob = (await operation.run((signal) => fetchLogExport(params, signal, true))) as Blob
      if (!operation.current()) return
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = `homeos-global-log-${new Date().toISOString().slice(0, 10)}.${format}`
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 60000)
      appNotify('日志文件已生成。', 'success')
    } catch (error) {
      if (operation.current()) appNotify(userMessage(error, '日志导出失败，请重试。'), 'error')
    } finally {
      if (copyOperation === operation) {
        copyOperation = null
        exportButton.disabled = false
        updateAutoRefreshHint()
      }
    }
  }

  function pauseReason(): string {
    if (entries.length > PAGE_SIZE) return '查看历史'
    if (copyOperation || !manualElement.hidden) return '正在复制或导出'
    if (listElement.querySelector('details[open]')) return '详情已展开'
    const selection = window.getSelection?.()
    if (
      selection &&
      !selection.isCollapsed &&
      (listElement.contains(selection.anchorNode) || listElement.contains(selection.focusNode))
    )
      return '正在选文'
    if (Date.now() - lastScrollInteraction < 1800) return '正在滚动'
    return ''
  }

  function updateAutoRefreshHint(): boolean {
    const reason = pauseReason()
    autoElement.textContent = [
      lastRefreshTime && '最近刷新 ' + lastRefreshTime,
      reason ? reason + '，暂停自动刷新' : '每 10 秒刷新',
    ]
      .filter(Boolean)
      .join(' · ')
    return Boolean(reason)
  }

  function resetEntriesState(key: string | null) {
    entryOperation?.cancel()
    entryOperation = null
    resetCopyState()
    activeQueryKey = key
    entries = []
    dataKey = lastRefreshTime = ''
    nextOffset = null
    moreButton.hidden = true
    refreshButton.disabled = false
    listElement.replaceChildren()
    scrollElement.scrollTop = 0
    statusElement.textContent = '正在读取全局日志…'
    statusElement.dataset.alert = 'false'
    updateBanner('正在读取…')
    updateAutoRefreshHint()
  }

  function syncDictionaryAndOptions(response: LogResponse) {
    if (response.dictionary && response.dictionary !== dictionary) dictionary = response.dictionary
    if (!response.dictionary && !dictionary.types) return
    if (filters.eventType.options.length <= 1) {
      for (const [value, label] of Object.entries(dictionary.types || {}))
        filters.eventType.add(new Option(label, value))
      for (const source of dictionary.sources || []) filters.source.add(new Option(source, source))
    }
    const current = filters.category.value
    const categories = [...new Set([...(response.categories || []), ...(current ? [current] : [])])]
    if (
      JSON.stringify([...filters.category.options].slice(1).map((option) => option.value)) !==
      JSON.stringify(categories)
    ) {
      filters.category.replaceChildren(new Option('全部分类', ''))
      for (const category of categories) filters.category.add(new Option(category, category))
      filters.category.value = current
    }
  }

  function updateStatus(response: LogResponse) {
    const storage = response.storage || {}
    const sizeLimitText = storage.maxBytes ? ` / ${(storage.maxBytes / 1024 / 1024).toFixed(0)} MB 上限` : ''
    const storageIssue =
      storage.healthy === false
        ? ` · 日志存储异常：${storage.lastError || '写入失败'}（待写 ${storage.pendingEvents || 0}，丢弃 ${storage.droppedEvents || 0}）`
        : storage.writeFailures || storage.droppedEvents
          ? ` · 历史写入失败 ${storage.writeFailures || 0} 次，丢弃 ${storage.droppedEvents || 0} 条`
          : ''
    const total = response.total ?? entries.length
    statusElement.dataset.alert = String(Boolean(storageIssue))
    statusElement.textContent = `已显示 ${entries.length} / ${total} 条 · 保留 ${storage.retentionDays || response.retentionDays || 7} 天${sizeLimitText}${storageIssue}`
    const singleRelated = total === 1 && entries[0]?.id === scope?.anchor
    updateBanner(total + ' 条' + (singleRelated ? ' · 未找到其他关联记录' : ''))
    lastRefreshTime = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  }

  async function loadEntries({
    append = false,
    automatic = false,
    restore,
  }: {
    append?: boolean
    automatic?: boolean
    restore?: RenderRestore | null
  } = {}) {
    if (!logDialog.open) return
    if (!automatic && !append) clearSearchTimer()
    const params = buildQueryParams()
    const queryKey = params.toString()
    updateFilterButtons()
    if (activeQueryKey !== queryKey) resetEntriesState(queryKey)
    if ((append && nextOffset == null) || (entryOperation && (automatic || append))) return
    entryOperation?.cancel()

    const operation = beginOperation()
    entryOperation = operation
    if (abnormalOnly && !diagnosisSupported) copyButton.disabled = exportButton.disabled = true
    refreshButton.disabled = moreButton.disabled = true
    if (!automatic && !append) statusElement.textContent = '正在读取全局日志…'
    const isCurrent = () => entryOperation === operation && logDialog.open && queryKey === buildQueryParams().toString()
    try {
      params.set('limit', String(restore ? Math.min(2000, Math.max(PAGE_SIZE, restore.count || 0)) : PAGE_SIZE))
      params.set('offset', String(append ? nextOffset : 0))
      const response = (await operation.run((signal) => apiRequest(`/logs?${params}`, { signal }))) as LogResponse
      if (!isCurrent() || (automatic && updateAutoRefreshHint())) return
      if (!Array.isArray(response?.items)) throw new Error('日志内容格式异常，请刷新重试。')
      syncDictionaryAndOptions(response)
      diagnosisSupported = Number(response.diagnosisVersion || 0) >= 1
      if (abnormalOnly && !diagnosisSupported) throw new Error('当前服务不支持异常筛选，请切回全部。')
      abnormalIds = Array.isArray(response.abnormalIds)
        ? new Set([...(append && abnormalIds ? abnormalIds : []), ...response.abnormalIds])
        : null
      entries = append
        ? [...new Map([...entries, ...response.items!].map((item) => [item.id, item])).values()]
        : response.items
      nextOffset = response.hasMore ? (response.nextOffset ?? null) : null
      if (scope && !scope.query.pageSessionId) {
        const rank = (entry: LogEntry) => {
          if (!scope?.query.requestId || entry.context?.requestId === scope.query.requestId) {
            if (entry.id === scope?.query.correlationId || (!entry.clientTimestamp && isAbnormal(entry))) return 0
            return isAbnormal(entry) ? 1 : 2
          }
          return 3
        }
        entries.sort((a, b) => rank(a) - rank(b))
      }
      const nextDataKey = JSON.stringify([
        queryKey,
        response.total,
        response.storage,
        entries,
        [...(abnormalIds || [])],
      ])
      if (dataKey !== nextDataKey) resetCopyState()
      if (!automatic || dataKey !== nextDataKey) renderEntries(entries, restore || undefined)
      dataKey = nextDataKey
      moreButton.hidden = nextOffset == null
      updateStatus(response)
    } catch (error) {
      if (!isCurrent()) return
      if (!append && !automatic) {
        resetEntriesState(queryKey)
        renderEntries([])
        if (abnormalOnly && !diagnosisSupported) copyButton.disabled = exportButton.disabled = true
      }
      statusElement.dataset.alert = 'true'
      statusElement.textContent = userMessage(error, '日志读取失败，请重试。')
      updateBanner('读取失败，可刷新重试')
    } finally {
      if (entryOperation === operation) {
        entryOperation = null
        refreshButton.disabled = moreButton.disabled = false
        updateAutoRefreshHint()
      }
    }
  }

  function closeDialog() {
    if (logDialog.open) logDialog.close()
  }

  function teardownDialog() {
    clearOperation = null
    clearButton.disabled = false
    if (autoRefreshTimer !== null) window.clearInterval(autoRefreshTimer)
    autoRefreshTimer = null
    clearSearchTimer()
    if (pauseHintTimer !== null) window.clearTimeout(pauseHintTimer)
    pauseHintTimer = null
    previousSnapshot = scope = null
    lastScrollInteraction = 0
    restoreControls(null)
    resetEntriesState(null)
    if (previousViewportContent !== null && viewportMeta) {
      viewportMeta.setAttribute('content', previousViewportContent)
      previousViewportContent = null
    }
  }

  async function openDialog() {
    if (!logDialog.open) {
      if (autoRefreshTimer !== null) teardownDialog()
      if (viewportMeta && window.screen?.width < 740) {
        previousViewportContent = viewportMeta.getAttribute('content')
        viewportMeta.setAttribute('content', 'width=device-width, initial-scale=1, user-scalable=yes')
      }
      logDialog.showModal()
      autoRefreshTimer = window.setInterval(() => {
        if (!updateAutoRefreshHint() && searchTimer === null) void loadEntries({ automatic: true })
      }, 10000)
    }
    await loadEntries()
  }

  function setAbnormalOnly(value: boolean) {
    abnormalOnly = value
    updateFilterButtons()
    return loadEntries()
  }

  openButton.addEventListener('click', openDialog)
  closeButton.addEventListener('click', closeDialog)
  logDialog.addEventListener('close', () => {
    if (!logDialog.open && autoRefreshTimer !== null) teardownDialog()
  })
  returnButton.addEventListener('click', returnToAll)
  toggleButton.addEventListener('click', () => {
    filtersElement.hidden = !filtersElement.hidden
    updateFilterButtons()
  })
  allButton.addEventListener('click', () => void setAbnormalOnly(false))
  faultsButton.addEventListener('click', () => void setAbnormalOnly(true))
  refreshButton.addEventListener('click', () => void loadEntries())
  moreButton.addEventListener('click', () => void loadEntries({ append: true }))
  for (const control of Object.values(filters)) {
    control.addEventListener('change', () => {
      if (!restoringControls) void loadEntries()
    })
  }
  searchInput.addEventListener('input', () => {
    clearSearchTimer()
    const queryKey = buildQueryParams().toString()
    if (activeQueryKey !== queryKey) resetEntriesState(queryKey)
    searchTimer = window.setTimeout(() => {
      searchTimer = null
      void loadEntries()
    }, 250)
  })
  scrollElement.addEventListener(
    'scroll',
    () => {
      lastScrollInteraction = Date.now()
      updateAutoRefreshHint()
      if (pauseHintTimer !== null) window.clearTimeout(pauseHintTimer)
      pauseHintTimer = window.setTimeout(updateAutoRefreshHint, 1850)
    },
    { passive: true },
  )
  listElement.addEventListener('toggle', updateAutoRefreshHint, true)
  document.addEventListener('selectionchange', () => {
    if (logDialog.open) updateAutoRefreshHint()
  })
  dismissButton.addEventListener('click', resetCopyState)
  copyButton.addEventListener('click', () => void copyFilteredLogs())
  formatSelect.addEventListener('change', resetCopyState)
  exportButton.addEventListener('click', () => void exportLogs())
  clearButton.addEventListener('click', async () => {
    const { shellConfirm } = await import('@/studio/platform/shell-chrome')
    if (
      !(await shellConfirm({
        title: '清空全局日志',
        message: '确定清空全部日志吗？包括未显示的记录，清空后无法恢复。',
        confirmLabel: '清空全部',
        cancelLabel: '取消',
        tone: 'danger',
      }))
    )
      return
    clearButton.disabled = true
    const operation = (clearOperation = {})
    resetCopyState()
    try {
      await apiRequest('/logs', { method: 'DELETE' })
      if (!logDialog.open || clearOperation !== operation) return
      previousSnapshot = scope = null
      resetEntriesState(null)
      appNotify('日志已清空。', 'success')
      await loadEntries()
    } catch (error) {
      if (!logDialog.open || clearOperation !== operation) return
      statusElement.dataset.alert = 'true'
      statusElement.textContent = userMessage(error, '日志清空失败。')
      appNotify(userMessage(error, '日志清空失败。'), 'error')
    } finally {
      if (clearOperation === operation) {
        clearOperation = null
        clearButton.disabled = false
      }
    }
  })

  return { open: openDialog, refresh: loadEntries }
}

const globalLog = setupGlobalLog({
  api: apiFetch,
})
if (new URLSearchParams(window.location.search).get('view') === 'global-log') globalLog?.open()
