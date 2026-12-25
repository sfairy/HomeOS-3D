;(function (bridgeWindow) {
  'use strict'

  if (bridgeWindow.HomeOSLog || typeof bridgeWindow.fetch != 'function') return
  const originalFetch = bridgeWindow.fetch.bind(bridgeWindow),
    LEGACY_LOG_STORAGE_KEY = 'homeos-client-log-v1',
    LOG_STORAGE_KEY = `${LEGACY_LOG_STORAGE_KEY}:${String(bridgeWindow.location?.pathname || '/')}`,
    RATE_STORAGE_KEY = 'homeos-client-log-rate-v1',
    BACKOFF_STORAGE_KEY = 'homeos-client-log-backoff-v1',
    MAX_QUEUED_EVENT_COUNT = 50,
    MAX_QUEUE_BYTES = 120000,
    MAX_EVENT_AGE_MS = 900 * 1000,
    CLIENT_LOG_WINDOW_MS = 60 * 1000,
    // 服务端已登录 120 条/分钟、匿名 30 条/分钟；客户端预算留出余量，避免仪表盘 + 3D iframe 把同一 IP 桶打满后控制台刷 429。
    LOGGED_IN_CLIENT_LOG_BUDGET = 100,
    PUBLIC_CLIENT_LOG_BUDGET = 24,
    reportedErrorSet = new WeakSet(),
    linkedResponseSet = new WeakSet(),
    allowedPayloadKeySet = new Set([
      'page',
      'projectId',
      'componentId',
      'componentIds',
      'entityId',
      'service',
      'requestId',
      'method',
      'path',
      'status',
      'durationMs',
      'code',
      'line',
      'column',
      'userAgent',
      'phase',
      'reason',
      'hint',
      'hours',
      'operation',
      'appVersion',
      'clientFrontendRevision',
      'pageSessionId',
      'droppedEvents',
      'projectName',
      'componentName',
      'entityName',
      'modelType',
      'eventType',
      'correlationId',
    ]),
    isPublicPage = /^\/(?:login|setup|pair)(?:\/|$)/.test(bridgeWindow.location.pathname),
    skippedLogRequestPaths = new Set([
      '/api/v1/modules/interaction3d/cover-memory',
      '/api/v1/ha/history',
      '/api/v1/ha/entities',
      '/api/v1/ha/devices',
      '/api/v1/ha/translations',
    ]),
    /** 丢失计数：队满丢弃 / 等待过期 / 上报被永久拒绝。`ha-bridge-client-log-loss-v1`。 */
    lossCounters = { count: 0, capacity: 0, expired: 0, invalid: 0 },
    /** 本次页面编号：同一页面刷新前后的日志能串起来。 */
    pageSessionId =
      bridgeWindow.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    /** 浏览器前端修订：取当前脚本的 `?v=`，与服务端日志里的 frontendRevision 对照。 */
    clientFrontendRevision =
      /[?&]v=([0-9a-f]{8,32})/.exec(
        String((bridgeWindow.document?.currentScript as HTMLScriptElement | null)?.src || ''),
      )?.[1] || ''
  let publicMode = isPublicPage,
    eventQueue: any = [],
    flushTimer: any = null,
    persistTimer: any = null,
    queueBytesEstimate = 0,
    isFlushing = false,
    retryDelayMs = 1000,
    nextRetryAt = 0,
    logPayload: Record<string, any> = {}

  // CSRF 头自补：homeos 后端的 CsrfMiddleware 对 /api/v1/logs/events（已登录上报）校验 X-CSRF-Token 与 csrf_token Cookie 双提交，缺失即 403。
  function readCsrfToken() {
    try {
      const matchedCsrf = String(bridgeWindow.document?.cookie || '').match(/(?:^|;\s*)csrf_token=([^;]+)/)
      return matchedCsrf ? decodeURIComponent(matchedCsrf[1]) : ''
    } catch {
      return ''
    }
  }
  function isDebugModeEnabled() {
    try {
      return new Set(['1', 'true']).has(
        new URLSearchParams(String(bridgeWindow.location?.search || '')).get('debug') || '',
      )
    } catch {
      return false
    }
  }

  // 已知第三方扩展（图片助手 ImageAssistant）会在 document_start 往页面注入脚本并 patch window.fetch：给每次请求挂 .catch，失败时 console.error("Fetch request failed:", error) 再原样抛出。
  function isAbortLikeConsoleCause(consoleCause: any) {
    return consoleCause == null || typeof consoleCause == 'string' || consoleCause?.name === 'AbortError'
  }
  function isIgnorableThirdPartyConsoleError(consoleArguments: any) {
    const [consoleMessage, consoleCause] = consoleArguments
    if (typeof consoleMessage != 'string') return false
    if (consoleMessage.startsWith('Error processing XMLHttpRequest response:')) return true
    if (consoleMessage.startsWith('Error processing response text:'))
      return consoleArguments.length < 2 ? /AbortError/.test(consoleMessage) : isAbortLikeConsoleCause(consoleCause)
    if (consoleMessage !== 'Fetch request failed:') return false
    return isAbortLikeConsoleCause(consoleCause)
  }
  function suppressThirdPartyConsoleNoise() {
    const consoleObject = bridgeWindow.console
    if (!consoleObject || typeof consoleObject.error != 'function') return
    const originalConsoleError = consoleObject.error
    consoleObject.error = function (...consoleArguments) {
      if (isIgnorableThirdPartyConsoleError(consoleArguments)) return
      return originalConsoleError.apply(consoleObject, consoleArguments)
    }
  }
  isDebugModeEnabled() || suppressThirdPartyConsoleNoise()
  function sanitizePath(rawPath: any) {
    try {
      const parsedUrl = new URL(String(rawPath || ''), bridgeWindow.location.href)
      if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsedUrl.protocol))
        return `[${parsedUrl.protocol.replace(':', '')}]`
      let normalizedPath = parsedUrl.pathname
      try {
        normalizedPath = decodeURIComponent(normalizedPath)
      } catch {
        /* 非法 URL / 编码：按原值继续（不因脏输入中断流程） */
      }
      return (
        normalizedPath
          .split(/[?#]/, 1)[0]
          // 嵌入会话令牌是 43 位 base64url（与后端 embed session 长度一致），它本身就是凭证：落进日志等于把别人家的看板入口写进自己的日志库，必须先抹掉再走其它规则。
          .replace(/\/embed\/[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, '/embed/[session]')
          .replace(/(\/api\/hls\/)[^/]+(?:\/.*)?/gi, '$1[stream]')
          .replace(/(\/api\/v1\/backups\/jobs\/)[A-Za-z0-9_-]+/g, '$1[inspection]')
          .replace(/[A-Z0-9.!#$%&'*+=^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi, '[email redacted]')
          .replace(/\b(?:eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, '[redacted]')
          .slice(0, 512)
      )
    } catch {
      return '[invalid path]'
    }
  }
  function redactSensitive(rawText: any, maxLength = 1000) {
    let text = String(rawText ?? '')
      .replace(/\/embed\/[A-Za-z0-9_-]{43}(?=\/|$)/g, '/embed/[session]')
      .replace(
        /(\b(?:set-cookie|cookie)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\r\n]+)/gi,
        '$1[redacted]',
      )
      .replace(/-----BEGIN[\s\S]*?PRIVATE KEY-----[\s\S]*?-----END[\s\S]*?PRIVATE KEY-----/g, '[private key redacted]')
      .replace(/[A-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi, '[email redacted]')
      .replace(/(?:https?|wss?|rtsps?):\/\/[^\s<>"']+/gi, (matchedUrl) => sanitizePath(matchedUrl))
      .replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [redacted]')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
      .replace(
        /((?:password[_-]?confirmation|password|passwd|token|authorization|cookie|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|pairing[_-]?code|activation[_-]?code|recovery[_-]?token|session[_-]?token|private[_-]?key|配对码|确认密码|密码|激活码)\s*["']?\s*[:：=＝]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
        '$1[redacted]',
      )
      .replace(/\/api\/hls\/[^\s<>"'?#)]+(?:\?[^\s<>"')]+)?/gi, '/api/hls/[stream]')
      .replace(/(\/api\/v1\/backups\/jobs\/)[A-Za-z0-9_-]+/g, '$1[inspection]')
      .replace(/([/\\]backup-work[/\\])[0-9a-f]{32}/g, '$1[inspection]')
      .replace(/(\/[^\s?"'<>]*)\?[^\s"'<>]*/g, '$1')
      .replace(
        /(?:file:\/\/)?(?:[a-z]:[\\/]|\/(?:Users|home|private|var|tmp|opt|app|data|mnt|volume\d*|srv|root|usr|workspace)[\\/])[^\r\n"'<>(),;，；]*/gi,
        (matchedPath) => {
          const normalized = matchedPath.trim().replace(/\\/g, '/')
          const projectFile = normalized.match(
            /\/((?:frontend\/(?:static|modules)|backend\/app)\/[\w./-]+\.(?:m?js|py)(?::\d+){0,2})$/,
          )
          if (projectFile && !projectFile[1].includes('..')) return projectFile[1]
          if (/\/backup-work(?:\/|$)/.test(normalized)) return '[data]/backup-work'
          return '[本机路径]'
        },
      )
    if (text.length > maxLength && maxLength >= 512 && text.includes('\n')) {
      const marker = '\n…【堆栈已截断，保留首尾】…\n'
      const headLength = Math.floor((maxLength - marker.length) / 3)
      return text.slice(0, headLength) + marker + text.slice(-(maxLength - marker.length - headLength))
    }
    return text.slice(0, maxLength)
  }
  function pickPayload(sourceFields: any) {
    const pickedPayload: Record<string, any> = {}
    for (const [detailKey, detailValue] of Object.entries(sourceFields || {}))
      !allowedPayloadKeySet.has(detailKey) ||
        detailValue == null ||
        !['string', 'number', 'boolean'].includes(typeof detailValue) ||
        (pickedPayload[detailKey] = ['path', 'page'].includes(detailKey)
          ? sanitizePath(detailValue)
          : typeof detailValue == 'number' && Number.isFinite(detailValue)
            ? detailValue
            : redactSensitive(detailValue, 512))
    return pickedPayload
  }
  function currentSourceName() {
    const embedPath = (bridgeWindow as any).HABridgeEmbed?.path
    const effectivePath =
      typeof embedPath == 'string' && embedPath
        ? embedPath
        : sanitizePath(bridgeWindow.location.pathname).replace(/^\/embed\/\[session\]/, '')
    if (effectivePath === '/api/v1/modules/interaction3d/stage.html') return '3D 展示舞台'
    if (effectivePath.startsWith('/3d-studio')) return '3D 户型编辑器'
    if (/^\/(?:display|habridge)\//.test(effectivePath)) return '展示设备'
    return isPublicPage ? '未登录页面' : '仪表盘编辑器'
  }
  /** 事件目标 / 传播路径上的节点名：window 与 document 会退化成 `[object Window]`，元素则优先用 tagName —— 日志里要看的是「img 还是 link 挂了」，不是构造函数名。 */
  function resolveEventTargetName(eventTarget: EventTarget | null | undefined) {
    const namedTarget = eventTarget as (EventTarget & { tagName?: string }) | null | undefined
    return eventTarget === bridgeWindow
      ? 'window'
      : eventTarget && eventTarget === bridgeWindow.document
        ? 'document'
        : namedTarget
          ? String(namedTarget.tagName || Object.prototype.toString.call(namedTarget).slice(8, -1)).toLowerCase()
          : 'unknown'
  }
  function buildEventDetails(errorEvent: ErrorEvent, eventTarget = 'window') {
    const detailLines = [
      `\u4E8B\u4EF6\u7C7B\u578B\uFF1A${errorEvent.type || 'error'}`,
      `\u4E8B\u4EF6\u76EE\u6807\uFF1A${eventTarget}`,
    ]
    /** 这一批字段是 `error` 事件在**没有 message / filename** 时（CSP 拦下的行内 style、被扩展改写的资源节点等）日志只剩一句「未提供异常信息」，事后无法判断事件到底从哪来。接口名 / 是否浏览器生成 / 传播阶段 / 是否冒泡 / 传播路径 / message 与error 字段的有无，这几条组合起来足以把「谁发的、发到谁身上」定下来。 */
    detailLines.push(`\u4E8B\u4EF6\u63A5\u53E3\uFF1A${Object.prototype.toString.call(errorEvent).slice(8, -1)}`)
    typeof errorEvent.isTrusted == 'boolean' &&
      detailLines.push(`\u6D4F\u89C8\u5668\u751F\u6210\u4E8B\u4EF6\uFF1A${errorEvent.isTrusted ? '\u662F' : '\u5426'}`)
    const eventPhaseLabelMap: Record<number, string> = {
      1: '\u6355\u83B7',
      2: '\u76EE\u6807',
      3: '\u5192\u6CE1',
    }
    eventPhaseLabelMap[errorEvent.eventPhase] &&
      detailLines.push(`\u4E8B\u4EF6\u4F20\u64AD\u9636\u6BB5\uFF1A${eventPhaseLabelMap[errorEvent.eventPhase]}`)
    typeof errorEvent.bubbles == 'boolean' &&
      detailLines.push(`\u4E8B\u4EF6\u53EF\u5192\u6CE1\uFF1A${errorEvent.bubbles ? '\u662F' : '\u5426'}`)
    if (typeof errorEvent.composedPath == 'function')
      try {
        const composedPath = errorEvent.composedPath().slice(0, 6).map(resolveEventTargetName)
        composedPath.length &&
          detailLines.push(`\u4E8B\u4EF6\u4F20\u64AD\u8DEF\u5F84\uFF1A${composedPath.join(' \u2192 ')}`)
      } catch {
        /* composedPath 可被宿主环境拒绝（跨源 / 已销毁文档）：拿不到路径就跳过这一条 */
      }
    detailLines.push(
      `\u9519\u8BEF\u6D88\u606F\u5B57\u6BB5\uFF1A${
        typeof errorEvent.message == 'string'
          ? errorEvent.message
            ? '\u6709\u5185\u5BB9'
            : '\u7A7A'
          : '\u672A\u63D0\u4F9B'
      }`,
      `\u539F\u59CB\u5F02\u5E38\u5B57\u6BB5\uFF1A${errorEvent.error == null ? '\u672A\u63D0\u4F9B' : '\u6709\u5185\u5BB9'}`,
    )
    bridgeWindow.document?.readyState &&
      detailLines.push(`\u9875\u9762\u72B6\u6001\uFF1A${bridgeWindow.document.readyState}`)
    bridgeWindow.document?.visibilityState &&
      detailLines.push(`\u9875\u9762\u53EF\u89C1\u6027\uFF1A${bridgeWindow.document.visibilityState}`)
    const performanceNow = bridgeWindow.performance?.now?.()
    return (
      Number.isFinite(performanceNow) &&
        detailLines.push(`\u9875\u9762\u542F\u52A8\u540E\u6BEB\u79D2\uFF1A${Math.round(performanceNow)}`),
      detailLines
    )
  }
  function estimateQueueEntryBytes(queuedEntry: any) {
    const queuedEvent = queuedEntry?.event || {}
    return (
      192 +
      String(queuedEvent.message || '').length +
      String(queuedEvent.details || '').length +
      String(queuedEvent.category || '').length +
      String(queuedEvent.context?.page || '').length
    )
  }
  function pruneQueue() {
    const cutoffTime = Date.now() - MAX_EVENT_AGE_MS
    const beforePrune = eventQueue.length
    const keptEntries = eventQueue.filter((prunedEntry: any) => prunedEntry.queuedAt >= cutoffTime)
    // 过期丢弃要计数，否则用户只会看到「日志缺了几条」而不知道为什么。
    lossCounters.expired += beforePrune - keptEntries.length
    lossCounters.count += beforePrune - keptEntries.length
    eventQueue = keptEntries.slice(-MAX_QUEUED_EVENT_COUNT)
    const overflow = keptEntries.length - eventQueue.length
    if (overflow > 0) {
      lossCounters.capacity += overflow
      lossCounters.count += overflow
    }
    // 用内存字节估算替代整队列 JSON.stringify，避免错误风暴下每次上报都序列化全队列。
    let estimatedBytes = 0
    for (const queuedEntry of eventQueue) estimatedBytes += estimateQueueEntryBytes(queuedEntry)
    while (eventQueue.length && estimatedBytes > MAX_QUEUE_BYTES) {
      const removedEntry = eventQueue.shift()
      estimatedBytes -= estimateQueueEntryBytes(removedEntry)
      lossCounters.capacity += 1
      lossCounters.count += 1
    }
    queueBytesEstimate = Math.max(0, estimatedBytes)
  }
  function persistQueue() {
    if (persistTimer) {
      bridgeWindow.clearTimeout(persistTimer)
      persistTimer = null
    }
    pruneQueue()
    try {
      eventQueue.length
        ? bridgeWindow.sessionStorage.setItem(LOG_STORAGE_KEY, JSON.stringify(eventQueue))
        : bridgeWindow.sessionStorage.removeItem(LOG_STORAGE_KEY)
    } catch {
      /* 存储写入是 best-effort：隐私模式 / 配额 / 序列化失败都不应影响本次渲染 */
    }
    try {
      if (isTopLevelWindow() && bridgeWindow.sessionStorage.getItem(LEGACY_LOG_STORAGE_KEY) != null)
        bridgeWindow.sessionStorage.removeItem(LEGACY_LOG_STORAGE_KEY)
    } catch {
      /* 旧队列键清理失败不影响本次渲染 */
    }
  }
  function isTopLevelWindow() {
    try {
      return bridgeWindow === bridgeWindow.top
    } catch {
      return true
    }
  }
  function readSharedNumber(storageKey: string) {
    try {
      const value = Number(bridgeWindow.sessionStorage.getItem(storageKey) || 0)
      return Number.isFinite(value) ? value : 0
    } catch {
      return 0
    }
  }
  function writeSharedBackoff(untilMs: number) {
    try {
      const current = readSharedNumber(BACKOFF_STORAGE_KEY)
      if (untilMs > current) bridgeWindow.sessionStorage.setItem(BACKOFF_STORAGE_KEY, String(untilMs))
    } catch {
      /* 共享退避是 best-effort：写失败时仍按本帧 nextRetryAt 等待 */
    }
  }
  function retryAfterDelayMs(response: { headers?: { get?: (name: string) => string | null } }) {
    const raw = String(response?.headers?.get?.('Retry-After') || '').trim()
    const now = Date.now()
    if (/^\d+$/.test(raw)) return Math.max(1000, Number(raw) * 1000)
    const parsed = Date.parse(raw)
    return Number.isFinite(parsed) && parsed > now ? parsed - now : 0
  }
  function reserveClientLogSlot() {
    const budget = publicMode ? PUBLIC_CLIENT_LOG_BUDGET : LOGGED_IN_CLIENT_LOG_BUDGET
    const now = Date.now()
    let stamps: number[] = []
    try {
      const parsed = JSON.parse(bridgeWindow.sessionStorage.getItem(RATE_STORAGE_KEY) || '[]')
      if (Array.isArray(parsed))
        stamps = parsed.filter((stamp) => Number.isFinite(stamp) && now - Number(stamp) < CLIENT_LOG_WINDOW_MS)
    } catch {
      stamps = []
    }
    if (stamps.length >= budget) {
      const waitUntil = Number(stamps[0]) + CLIENT_LOG_WINDOW_MS
      nextRetryAt = waitUntil
      writeSharedBackoff(waitUntil)
      return false
    }
    stamps.push(now)
    try {
      bridgeWindow.sessionStorage.setItem(RATE_STORAGE_KEY, JSON.stringify(stamps))
    } catch {
      /* 计数失败时仍允许本次上报，由服务端限流兜底 */
    }
    return true
  }
  /** 300–500ms 防抖落盘：错误风暴时不再每条日志同步序列化 + 写 sessionStorage。 */
  function schedulePersistQueue() {
    if (persistTimer) return
    persistTimer = bridgeWindow.setTimeout(() => {
      persistTimer = null
      persistQueue()
    }, 400)
  }
  function scheduleFlush(delayMs = 100) {
    flushTimer ||
      !eventQueue.length ||
      (flushTimer = bridgeWindow.setTimeout(() => {
        flushTimer = null
        flushQueue()
      }, delayMs))
  }
  function reportEvent(
    reportLevel: any,
    reportCategory: any,
    reportMessage: any,
    reportFields: any = {},
    reportDetails = '',
  ) {
    const eventPayload = {
      level: ['info', 'success', 'warning', 'error'].includes(reportLevel) ? reportLevel : 'error',
      source: currentSourceName(),
      category: redactSensitive(reportCategory || '界面', 64),
      message: redactSensitive(reportMessage || '未知异常', 1000),
      details: redactSensitive(reportDetails, 8000),
      context: pickPayload({
        page: bridgeWindow.location.pathname,
        userAgent: bridgeWindow.navigator?.userAgent || '',
        pageSessionId,
        ...(clientFrontendRevision ? { clientFrontendRevision } : {}),
        ...logPayload,
        ...reportFields,
      }),
      clientTimestamp: new Date().toISOString(),
    }
    ;(publicMode && !['warning', 'error'].includes(eventPayload.level)) ||
      (eventQueue.push({
        event: eventPayload,
        queuedAt: Date.now(),
      }),
      (queueBytesEstimate += estimateQueueEntryBytes({ event: eventPayload })),
      schedulePersistQueue(),
      scheduleFlush())
  }
  // 主动 abort 产生的拒绝值不该被当成错误上报：可能是 AbortError，也可能是本仓库约定的字符串 reason（render-cache 的 "stale"、renderer 的 "lifecycle"）。它们会经 unhandledrejection 触发这里。
  const ignorableAbortReasonSet = new Set(['stale', 'lifecycle'])
  function isAbortRejection(thrownValue: any) {
    return (
      thrownValue?.name === 'AbortError' || (typeof thrownValue == 'string' && ignorableAbortReasonSet.has(thrownValue))
    )
  }
  function reportError(thrownValue: any = undefined, errorFields: any = {}, fallbackMessage: any = '') {
    if (isAbortRejection(thrownValue)) return
    if (thrownValue && typeof thrownValue == 'object') {
      if (reportedErrorSet.has(thrownValue)) return
      reportedErrorSet.add(thrownValue)
    }
    reportEvent(
      'error',
      '界面',
      fallbackMessage || thrownValue?.message || String(thrownValue || '未知异常'),
      errorFields,
      thrownValue?.stack || '',
    )
  }
  /** 分级上报（`warn` / `info` / `debug`）。为什么必须有：`HomeOSLog` 的类型声明里一直写着 `warn/info/debug`，全站十余处`HomeOSLog?.warn?.(...)` 都在调用它们 —— 但运行时对象里只挂了 `report/error/...`。 */
  function reportLeveled(level: 'warning' | 'info' | 'debug', value: unknown, fields: unknown = {}) {
    // `debug` 落到 info：后端的级别集合是 info / success / warning / error，没有 debug。
    const normalizedLevel = level === 'debug' ? 'info' : level
    const errorValue = toErrorLike(value)
    reportEvent(
      normalizedLevel,
      '界面',
      errorValue ? errorValue.message : String(value || ''),
      fields,
      errorValue?.stack || '',
    )
  }
  /** 把「字符串 / Error / {message}」统一成可取 `message` / `stack` 的形状。 */
  function toErrorLike(value: unknown): { message: string; stack: string } | null {
    if (value instanceof Error) return { message: value.message, stack: value.stack || '' }
    if (value && typeof value == 'object' && 'message' in value) {
      const messageLike = value as { message?: unknown; stack?: unknown }
      return {
        message: String(messageLike.message ?? ''),
        stack: typeof messageLike.stack == 'string' ? messageLike.stack : '',
      }
    }
    return null
  }
  function linkErrorToResponse(errorObject: any, response: any) {
    return (
      errorObject &&
        typeof errorObject == 'object' &&
        linkedResponseSet.has(response) &&
        reportedErrorSet.add(errorObject),
      errorObject
    )
  }
  /** 丢失计数的告警事件（`CLIENT_LOG_DROPPED`）。只有在队列里没有同类告警时才插一条，避免「丢了 1 条 → 告警 → 又丢 1 条 → 再告警」刷屏。 */
  function queueLossWarning() {
    if (!lossCounters.count) return
    const hasPendingWarning = eventQueue.some((queuedEntry: { lossSnapshot?: unknown }) => queuedEntry.lossSnapshot)
    if (hasPendingWarning) return
    const snapshot = { ...lossCounters }
    eventQueue.unshift({
      event: {
        level: 'warning',
        source: currentSourceName(),
        category: '日志采集',
        message: `有 ${lossCounters.count} 条浏览器日志未能保留，排查信息可能不完整。`,
        details: `队列容量丢弃：${lossCounters.capacity} 条；等待过期：${lossCounters.expired} 条；上报被永久拒绝：${lossCounters.invalid} 条。`,
        context: pickPayload({
          page: bridgeWindow.location.pathname,
          pageSessionId,
          ...(clientFrontendRevision ? { clientFrontendRevision } : {}),
          code: 'CLIENT_LOG_DROPPED',
          droppedEvents: lossCounters.count,
          hint: '请在问题出现后及时导出日志，并一并说明当时的操作和时间。',
        }),
        clientTimestamp: new Date().toISOString(),
      },
      queuedAt: Date.now(),
      lossSnapshot: snapshot,
    })
  }

  async function flushQueue() {
    if (isFlushing || bridgeWindow.navigator?.onLine === false) return
    const retryAt = Math.max(nextRetryAt, readSharedNumber(BACKOFF_STORAGE_KEY))
    if (Date.now() < retryAt) {
      scheduleFlush(retryAt - Date.now())
      return
    }
    pruneQueue()
    queueLossWarning()
    if (!eventQueue.length) {
      schedulePersistQueue()
      return
    }
    const removeQueuedEntry = (queuedEntry: any) => {
      const queueIndex = eventQueue.indexOf(queuedEntry)
      if (queueIndex >= 0) {
        eventQueue.splice(queueIndex, 1)
        queueBytesEstimate = Math.max(0, queueBytesEstimate - estimateQueueEntryBytes(queuedEntry))
      }
    }
    isFlushing = true
    try {
      for (let attemptIndex = 0; eventQueue.length && attemptIndex < 5; attemptIndex += 1) {
        const batchEntry = eventQueue[0]
        if (publicMode && !['warning', 'error'].includes(batchEntry.event.level)) {
          removeQueuedEntry(batchEntry)
          continue
        }
        if (!reserveClientLogSlot()) break
        const abortController = typeof AbortController == 'function' ? new AbortController() : null,
          timeoutId = bridgeWindow.setTimeout(() => abortController?.abort(), 8000),
          // 匿名端点（public-events）不需要 CSRF（后端已豁免）；登录态上报必须带。
          csrfHeaderValue = publicMode ? '' : readCsrfToken()
        let sendResponse
        try {
          sendResponse = await originalFetch(`/api/v1/logs/${publicMode ? 'public-events' : 'events'}`, {
            method: 'POST',
            cache: 'no-store',
            keepalive: true,
            headers: {
              'Content-Type': 'application/json',
              ...(csrfHeaderValue ? { 'X-CSRF-Token': csrfHeaderValue } : {}),
            },
            body: JSON.stringify(batchEntry.event),
            ...(abortController
              ? {
                  signal: abortController.signal,
                }
              : {}),
          })
        } finally {
          bridgeWindow.clearTimeout(timeoutId)
        }
        if (sendResponse.ok) {
          // 丢失告警投递成功：把这条报过的那批计数减掉（保留之后新增的）。
          if (batchEntry.lossSnapshot) {
            for (const lossKey of ['count', 'capacity', 'expired', 'invalid'] as const) {
              lossCounters[lossKey] = Math.max(0, lossCounters[lossKey] - Number(batchEntry.lossSnapshot[lossKey] || 0))
            }
          }
          removeQueuedEntry(batchEntry)
          retryDelayMs = 1000
          continue
        }
        if (sendResponse.status === 401 && !publicMode) {
          publicMode = true
          nextRetryAt = Date.now() + 1000
          break
        }
        if (sendResponse.status === 429 || sendResponse.status >= 500) {
          const retryAfterMs = retryAfterDelayMs(sendResponse)
          nextRetryAt = Date.now() + Math.min(60000, Math.max(retryDelayMs, retryAfterMs || retryDelayMs))
          retryDelayMs = Math.min(60000, retryDelayMs * 2)
          writeSharedBackoff(nextRetryAt)
          break
        }
        // 其余 4xx 属于永久拒绝：条目被丢弃，计入「上报被永久拒绝」。
        lossCounters.invalid += 1
        lossCounters.count += 1
        removeQueuedEntry(batchEntry)
      }
    } catch {
      nextRetryAt = Date.now() + retryDelayMs
      retryDelayMs = Math.min(60000, retryDelayMs * 2)
      writeSharedBackoff(nextRetryAt)
    } finally {
      isFlushing = false
      schedulePersistQueue()
      const retryAt = Math.max(nextRetryAt, readSharedNumber(BACKOFF_STORAGE_KEY))
      scheduleFlush(Math.max(100, retryAt - Date.now()))
    }
  }
  /** fetch 包装器认可的额外字段：调用方通过它附带日志上下文。 */
  type FetchInitWithLogContext = RequestInit & {
    /** 日志上下文（会随请求一起上报）。 */
    hbLogContext?: any
  }

  /** 资源加载失败事件里被指向的元素：src / href / tagName 三选若干。 */
  type ResourceErrorTarget = EventTarget & {
    src?: string
    currentSrc?: string
    href?: string
    tagName?: string
    error?: {
      code?: number
      message?: string
    }
  }

  bridgeWindow.fetch = async function (requestInput, requestInit: FetchInitWithLogContext = {}) {
    const { hbLogContext: hbLogPayload, ...fetchOptions } = requestInit || {},
      requestPath = sanitizePath(
        typeof requestInput == 'string' || requestInput instanceof URL ? requestInput : requestInput?.url,
      )
    if (/^\/api\/v1\/logs(?:\/|$)/.test(requestPath)) return originalFetch(requestInput, fetchOptions)
    if (
      skippedLogRequestPaths.has(requestPath) ||
      requestPath.startsWith('/api/v1/modules/interaction3d/cover-memory/') ||
      requestPath.startsWith('/api/v1/ha/history/') ||
      requestPath.startsWith('/api/v1/ha/entities/') ||
      requestPath.startsWith('/api/v1/ha/devices/') ||
      requestPath.startsWith('/api/v1/ha/translations/')
    )
      return originalFetch(requestInput, fetchOptions)
    const startedAt = Date.now(),
      requestRecord = {
        method: fetchOptions.method || (requestInput as Request)?.method || 'GET',
        path: requestPath,
        ...pickPayload(hbLogPayload),
      }
    try {
      const fetchResponse = await originalFetch(requestInput, fetchOptions),
        durationMs = Date.now() - startedAt
      return (
        (!fetchResponse.ok || durationMs >= 5000) &&
          (reportEvent(
            fetchResponse.ok ? 'warning' : 'error',
            '网络请求',
            `${fetchResponse.ok ? '请求耗时较长' : '请求失败'}\uFF1A${requestRecord.method} ${requestPath}${fetchResponse.ok ? '' : `\uFF08HTTP ${fetchResponse.status}\uFF09`}`,
            {
              ...requestRecord,
              status: fetchResponse.status,
              durationMs: durationMs,
              requestId: fetchResponse.headers?.get('X-Request-ID') || '',
            },
          ),
          fetchResponse.ok || linkedResponseSet.add(fetchResponse)),
        fetchResponse
      )
    } catch (caughtError: any) {
      const abortSignal = fetchOptions.signal === undefined ? (requestInput as Request)?.signal : fetchOptions.signal,
        isAbortError =
          caughtError?.name === 'AbortError' || (abortSignal?.aborted && caughtError === abortSignal.reason),
        isTimeoutError =
          caughtError?.name === 'TimeoutError' || (abortSignal?.aborted && abortSignal.reason?.name === 'TimeoutError')
      throw (
        (isTimeoutError || !isAbortError) &&
          (reportEvent(
            isTimeoutError ? 'warning' : 'error',
            '网络请求',
            `${
              isTimeoutError ? '请求超时，未能在限定时间内完成' : '网络连接失败'
            }\uFF1A${requestRecord.method} ${requestPath}`,
            {
              ...requestRecord,
              durationMs: Date.now() - startedAt,
              ...(isTimeoutError
                ? {
                    code: 'REQUEST_TIMEOUT',
                  }
                : {}),
            },
            caughtError?.stack || caughtError?.message || '',
          ),
          caughtError && typeof caughtError == 'object' && reportedErrorSet.add(caughtError),
          isTimeoutError &&
            abortSignal?.reason &&
            typeof abortSignal.reason == 'object' &&
            reportedErrorSet.add(abortSignal.reason)),
        caughtError
      )
    }
  }
  bridgeWindow.HomeOSLog = {
    report: reportEvent,
    error: reportError,
    // 与 `vite-env.d.ts` 的声明对齐：缺了这三个，`HomeOSLog?.warn?.()` 会静默丢弃。
    warn: (value: unknown, fields?: unknown) => reportLeveled('warning', value, fields),
    info: (value: unknown, fields?: unknown) => reportLeveled('info', value, fields),
    debug: (value: unknown, fields?: unknown) => reportLeveled('debug', value, fields),
    linkError: linkErrorToResponse,
    flush: flushQueue,
    setContext: (payloadInput) => {
      logPayload = pickPayload(payloadInput)
    },
  }
  bridgeWindow.addEventListener(
    'error',
    (errorEvent) => {
      const failedTarget = errorEvent.target as ResourceErrorTarget,
        failedTagName = String(failedTarget?.tagName || '').toLowerCase(),
        failedSource = failedTarget?.currentSrc || failedTarget?.src || failedTarget?.href
      /** CSP 拦下页面里的行内 <style> 时，浏览器除了派发 securitypolicyviolation，还会给这个 <style> 元素发一个 error 事件，但**不带 message / filename / src**。这类事件交给下面的 securitypolicyviolation 监听器上报（那里能拿到violatedDirective 与 blockedURI），这里直接跳过，避免同一次拦截记两条。 */
      if (failedTagName === 'style' && !failedSource && !errorEvent.message && !errorEvent.filename) return
      if (
        failedTarget &&
        failedTarget !== bridgeWindow &&
        (failedSource ||
          ['img', 'script', 'link', 'video', 'audio', 'source', 'iframe', 'object', 'embed'].includes(failedTagName))
      ) {
        const resourceDetails = buildEventDetails(errorEvent, failedTagName || 'resource')
        failedTarget.error?.code != null &&
          resourceDetails.push(`\u5A92\u4F53\u9519\u8BEF\u4EE3\u7801\uFF1A${failedTarget.error.code}`),
          failedTarget.error?.message &&
            resourceDetails.push(`\u5A92\u4F53\u9519\u8BEF\u4FE1\u606F\uFF1A${failedTarget.error.message}`),
          reportEvent(
            'error',
            '资源加载',
            `\u8D44\u6E90\u52A0\u8F7D\u5931\u8D25\uFF1A${
              failedSource
                ? sanitizePath(failedSource)
                : `${failedTagName}\uFF08\u6D4F\u89C8\u5668\u672A\u63D0\u4F9B\u8D44\u6E90\u5730\u5740\uFF09`
            }`,
            {
              ...(failedSource
                ? {
                    path: failedSource,
                  }
                : {
                    code: 'RESOURCE_ERROR_NO_PATH',
                  }),
              phase: failedTagName || 'resource',
            },
            resourceDetails.join('\n'),
          )
        return
      }
      const scriptErrorFields: Record<string, string | number> = {
        path: errorEvent.filename || bridgeWindow.location.pathname,
        line: errorEvent.lineno,
        column: errorEvent.colno,
      }
      if (errorEvent.error) {
        reportError(errorEvent.error, scriptErrorFields, errorEvent.message)
        return
      }
      const errorMessage = errorEvent.message || '浏览器错误事件（未提供异常信息）',
        errorDetails = buildEventDetails(errorEvent)
      errorDetails.push('浏览器未提供原始异常堆栈；未生成日志收集器堆栈。'),
        errorEvent.filename || errorDetails.push('浏览器未提供出错脚本的位置；请求路径为当前页面地址。'),
        errorEvent.message
          ? errorEvent.message === 'Script error.' &&
            !errorEvent.filename &&
            !errorEvent.lineno &&
            !errorEvent.colno &&
            ((scriptErrorFields.code = 'SCRIPT_ERROR_OPAQUE'),
            errorDetails.push('浏览器仅返回 Script error.，可能限制了异常详情；不能据此确定具体脚本或原因。'))
          : (scriptErrorFields.code = 'BROWSER_ERROR_NO_DETAILS')
      const isResizeObserverLoop =
        [
          'ResizeObserver loop completed with undelivered notifications.',
          'ResizeObserver loop limit exceeded',
        ].includes(errorEvent.message) &&
        !errorEvent.lineno &&
        !errorEvent.colno
      isResizeObserverLoop &&
        ((scriptErrorFields.code = 'RESIZE_OBSERVER_LOOP'),
        errorDetails.push('浏览器推迟了本轮部分尺寸通知；若反复出现或伴随卡顿，需检查布局与尺寸监听回调。')),
        reportEvent(
          isResizeObserverLoop ? 'warning' : 'error',
          '界面',
          errorMessage,
          scriptErrorFields,
          errorDetails.join('\n'),
        )
    },
    true,
  )
  /** 内容安全策略（CSP）拦截上报。没有这个监听器时，CSP 拦截要么只留一行控制台警告、要么被降级成BROWSER_ERROR_NO_DETAILS（见上面 error 监听器里的说明），排查时只能靠猜。 */
  bridgeWindow.addEventListener(
    'securitypolicyviolation',
    (violationEvent) => {
      const violatedDirective = violationEvent.violatedDirective || '',
        effectiveDirective = violationEvent.effectiveDirective || violatedDirective,
        blockedURI = violationEvent.blockedURI || '',
        disposition = violationEvent.disposition || 'enforce',
        sourceFile = violationEvent.sourceFile ? sanitizePath(violationEvent.sourceFile) : '',
        blockedKind =
          blockedURI === 'inline'
            ? '行内资源'
            : blockedURI === 'eval'
              ? 'eval'
              : blockedURI || '（浏览器未提供被拦截地址）',
        /** 行内 <style> / style="..." 是最容易踩到的一条：外壳页是 `style-src 'self'`，样式只能外链到 /static/** 或用 <link> 引入。这里把修复方向直接写进日志，免得再出现「改了样式却毫无效果、控制台也只说 blocked」的情况。 */
        guidance = /^style-src/.test(effectiveDirective)
          ? "样式需外链（/static/** 或 <link rel=stylesheet>）：当前策略是 style-src 'self'，" +
            '行内 <style> 与 style="..." 都会被拦下。'
          : /^script-src/.test(effectiveDirective)
            ? "脚本需来自同源文件：当前策略是 script-src 'self'，行内 <script> 与 eval 都会被拦下。"
            : ''
      reportEvent(
        'error',
        '内容安全策略',
        `内容安全策略拦截（${disposition === 'report' ? '仅上报' : '已阻止'}）：${
          effectiveDirective || '未知指令'
        } → ${blockedKind}`,
        {
          code: 'CSP_VIOLATION',
          phase: effectiveDirective || 'csp',
          path: sourceFile || bridgeWindow.location.pathname,
          line: Number.isFinite(violationEvent.lineNumber) ? violationEvent.lineNumber : 0,
          column: Number.isFinite(violationEvent.columnNumber) ? violationEvent.columnNumber : 0,
        },
        [
          `违反的指令：${violatedDirective || '（未提供）'}`,
          `生效指令：${effectiveDirective || '（未提供）'}`,
          `被拦截地址：${blockedURI || '（未提供）'}`,
          `来源文件：${sourceFile || '当前文档内联'}`,
          `来源位置：第 ${violationEvent.lineNumber || 0} 行第 ${violationEvent.columnNumber || 0} 列`,
          `处置方式：${disposition}`,
          guidance,
        ]
          .filter(Boolean)
          .join('\n'),
      )
    },
    true,
  )
  // 第三方 fetch 拦截器（扩展 / 内嵌浏览器抓包）会在自己挂的分支 promise 上把主动 abort 的reason 原样抛出，业务侧 try/catch 接不到；控制台把它记在调用 abort() 的那一行（render-cache）。
  bridgeWindow.addEventListener('unhandledrejection', (rejectionEvent) => {
    isAbortRejection(rejectionEvent.reason) ? rejectionEvent.preventDefault() : reportError(rejectionEvent.reason)
  })
  bridgeWindow.addEventListener('online', () => {
    ;(nextRetryAt = 0), flushQueue()
  })
  bridgeWindow.addEventListener('pagehide', () => {
    persistQueue(), flushQueue()
  })
  bridgeWindow.document?.addEventListener?.('visibilitychange', () => {
    if (bridgeWindow.document.visibilityState === 'hidden') persistQueue()
  })
  try {
    const storedEntries = JSON.parse(
      bridgeWindow.sessionStorage.getItem(LOG_STORAGE_KEY) ||
        (isTopLevelWindow() ? bridgeWindow.sessionStorage.getItem(LEGACY_LOG_STORAGE_KEY) : '') ||
        '[]',
    )
    if (Array.isArray(storedEntries))
      for (const storedEntry of storedEntries.slice(-MAX_QUEUED_EVENT_COUNT)) {
        if (
          !storedEntry?.event ||
          !Number.isFinite(storedEntry.queuedAt) ||
          Date.now() - storedEntry.queuedAt > MAX_EVENT_AGE_MS
        )
          continue
        const storedEvent = storedEntry.event

        try {
          eventQueue.push({
            queuedAt: storedEntry.queuedAt,
            event: {
              level: ['warning', 'error', 'info', 'success'].includes(storedEvent.level) ? storedEvent.level : 'error',
              source: redactSensitive(storedEvent.source || currentSourceName(), 64),
              category: redactSensitive(storedEvent.category || '界面', 64),
              message: redactSensitive(storedEvent.message || '未知异常', 1000),
              details: redactSensitive(storedEvent.details, 8000),
              context: pickPayload(storedEvent.context),
              clientTimestamp: new Date(storedEntry.queuedAt).toISOString(),
            },
          })
        } catch {
          continue
        }
      }
  } catch {
    /* 日志持久化是 best-effort：存储不可用时只丢日志，不影响页面 */
  }
  persistQueue()
  scheduleFlush()
})(window)
