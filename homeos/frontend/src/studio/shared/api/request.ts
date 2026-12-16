import { withCsrf } from '@/kernel/http/csrf'
import { navigateInShell } from '@/studio/platform/shell-navigation'
import { userMessage, validationErrorMessage } from '@/kernel/core/user-message'

/**
 * studio 侧统一 HTTP 入口。
 *
 * studio 里大量裸 `fetch` 走不了 axios 拦截器，于是「拼 `/api/v1`、补 CSRF、超时取消、204 与 JSON 解析、
 * 401/403 授权跳转、`detail` 文案」这几段在全局日志、展示页、草稿传输里各写了一遍，每份的兜底文案、
 * 跳转目标、是否挂到全局日志又略有出入。这里只保留一份实现，差异用选项表达，改一处即全站生效。
 *
 * @module studio/shared/api/request
 */

/** studio 全部接口共用前缀。 */
export const STUDIO_API_BASE = '/api/v1'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** 后端错误体里的 `detail`（字符串文案，或带 `code` / `message` 的对象）。 */
export function apiErrorDetail(payload: any): any {
  return payload && typeof payload == 'object' ? payload.detail : undefined
}

/**
 * HTTP 错误文案：`detail.message` → 字符串 `detail` → 校验数组 → 兜底文案，
 * 统一经过 `userMessage` 收敛为面向用户的中文提示。
 */
export function apiErrorMessage(
  payload: any,
  status: number,
  fallbackMessage = '请求未完成，请查看日志中的具体原因。',
): string {
  const detail = apiErrorDetail(payload)
  if (typeof detail === 'string' && detail.trim()) return userMessage(detail, fallbackMessage)
  if (Array.isArray(detail)) return validationErrorMessage(detail)
  if (detail && typeof detail === 'object') {
    for (const candidate of [detail.message, detail.reason]) {
      if (typeof candidate !== 'string' || !candidate.trim()) continue
      // 去掉后端附在文案末尾的「（HTTP 400）」后缀再交给 userMessage。
      const simplified = userMessage(candidate.replace(/\s*[（(]HTTP\s+\d{3}[）)](?=[。.!！]?$)/i, ''), '')
      if (simplified) return simplified
    }
    if (Array.isArray(detail.errors)) return validationErrorMessage(detail.errors)
  }
  if (typeof payload?.message === 'string' && payload.message.trim())
    return userMessage(payload.message, fallbackMessage)
  return status ? fallbackMessage : fallbackMessage
}

/**
 * 统一的接口错误：带 HTTP 状态、后端错误体与 `detail.code`。
 *
 * 与 `Error` 的差别只在附加字段：调用方按 `status` 分支（409 冲突 / 428 需要交互确认），按 `code`
 * 细分失败原因（`LICENSE_RESTRICTED` 等），`payload` 原样交给日志上报。
 */
export class StudioApiError extends Error {
  /** HTTP 状态码；网络失败/超时（没有响应）为 0。 */
  status: number
  /** 后端返回的错误体；解析失败时为 null。 */
  payload: any
  /** `payload.detail.code`，没有时为空串。 */
  code: string

  constructor(message: string, options: { status?: number; payload?: any; code?: string } = {}) {
    super(message)
    this.name = 'StudioApiError'
    this.status = options.status || 0
    this.payload = options.payload ?? null
    this.code = options.code || apiErrorDetail(this.payload)?.code || ''
  }
}

export interface StudioApiRequestOptions {
  /** HTTP 方法；缺省 GET。 */
  method?: string
  /** JSON 请求体（自动序列化并补 `Content-Type`）。 */
  body?: any
  headers?: Record<string, string>
  /**
   * 变更类请求的 CSRF 头。
   *
   * `true`（缺省）走全局 `withCsrf`；也可传入注入的取头函数（草稿传输的可测点）；
   * `false` 表示完全由 `headers` 自带。
   */
  csrf?: boolean | ((method: string) => Record<string, string>)
  /** 单次请求超时（毫秒）；0/缺省表示不设。 */
  timeoutMs?: number
  /** 超时文案；缺省「请求超时，请稍后重试。」 */
  timeoutMessage?: string
  /** fetch 的 cache 策略；缺省 `no-store`（studio 的实时数据不吃缓存）。 */
  cache?: RequestCache
  credentials?: RequestCredentials
  /** 在路径后追加 `_=<时间戳>`，绕开浏览器缓存。 */
  cacheBuster?: boolean
  /** 路径前缀；缺省 `/api/v1`，传空串表示 `path` 已是完整地址。 */
  baseUrl?: string
  /** 注入 fetch（测试用）。 */
  fetchImpl?: typeof fetch
  /** 外部取消信号（与内部超时叠加）。 */
  signal?: AbortSignal
}

export interface StudioApiResult {
  response: Response
  /** 解析后的响应体；204、空体、解析失败时为 null。 */
  payload: any
  /** 原始响应文本（204 为空串）。 */
  text: string
}

/**
 * 发一次 studio 接口请求。
 *
 * 只负责「传输 + 解析」：非 2xx 不抛错（网络失败与超时仍抛 {@link StudioApiError}）。授权跳转与错误
 * 文案交给 {@link assertStudioApiResponse}；需要自己的错误契约时（例如草稿传输返回 `{ ok, error }`
 * 而不是抛错）也可以直接复用这里的结果。
 */
export async function requestStudioApi(path: string, options: StudioApiRequestOptions = {}): Promise<StudioApiResult> {
  const method = (options.method || 'GET').toUpperCase()
  const headers: Record<string, string> = {
    ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers || {}),
  }
  if (options.csrf !== false && !SAFE_METHODS.has(method))
    Object.assign(headers, typeof options.csrf == 'function' ? options.csrf(method) : withCsrf(headers, method))
  const timeoutMs = options.timeoutMs || 0
  const controller = timeoutMs > 0 ? new AbortController() : null
  const timer = controller ? globalThis.setTimeout(() => controller.abort(), timeoutMs) : null
  const forwardAbort = () => controller?.abort()
  if (controller && options.signal) {
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener('abort', forwardAbort)
  }
  const fetchImpl = options.fetchImpl || ((input: any, init?: any) => globalThis.fetch(input, init))
  const separator = path.includes('?') ? '&' : '?'
  const url = (options.baseUrl ?? STUDIO_API_BASE) + path + (options.cacheBuster ? separator + '_=' + Date.now() : '')
  try {
    const response = await fetchImpl(url, {
      method,
      cache: options.cache || 'no-store',
      credentials: options.credentials,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller ? controller.signal : options.signal,
    })
    const text = response.status === 204 ? '' : await response.text()
    let payload: any = null
    if (text)
      try {
        payload = JSON.parse(text)
      } catch {
        payload = null
      }
    return { response, payload, text }
  } catch (error) {
    if (controller?.signal.aborted) throw new StudioApiError(options.timeoutMessage || '请求超时，请稍后重试。')
    throw error
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer)
    if (controller && options.signal) options.signal.removeEventListener('abort', forwardAbort)
  }
}

export interface StudioApiErrorOptions {
  /** 401 的跳转目标（需要带上 `?next=` 的调用点可覆盖）。 */
  loginTarget?: string
  /** 401 的提示文案。 */
  credentialMessage?: string
  /** 403 `LICENSE_RESTRICTED` 且后端没给文案时的兜底。 */
  licenseRestrictedFallback?: string
  /** 非 2xx 的兜底文案；缺省「请求失败（HTTP 状态码）」。 */
  fallbackMessage?: string
  /** 把错误交给全局日志桥接（`window.HomeOSLog.linkError`）后再抛。 */
  linkError?: boolean
}

/** 需要时把错误挂到全局日志，再抛出（展示页与编辑器的既有行为）。 */
function throwMapped(error: StudioApiError, response: Response, options: StudioApiErrorOptions): never {
  if (!options.linkError) throw error
  throw window.HomeOSLog?.linkError?.(error, response) || error
}

/**
 * 断言响应成功并返回响应体；失败时抛 {@link StudioApiError}。
 *
 * 401 跳登录页、403 `LICENSE_RESTRICTED` 跳激活页、其余按 `detail` 文案抛错 —— 这三条是 studio
 * 里所有裸 fetch 的共同契约，集中在这里保证跳转目标与文案一致。
 */
export function assertStudioApiResponse(
  result: { response: Response; payload?: any },
  options: StudioApiErrorOptions = {},
): any {
  const { response } = result
  const payload = result.payload ?? null
  if (response.ok) return payload
  const detail = apiErrorDetail(payload)
  if (response.status === 401) {
    navigateInShell(options.loginTarget || '/login')
    throwMapped(
      new StudioApiError(options.credentialMessage || '登录状态已失效。', { status: 401, payload }),
      response,
      options,
    )
  }
  if (response.status === 403 && detail?.code === 'LICENSE_RESTRICTED') {
    // 授权校验失败是展示页的常态（激活过程中会反复轮询），不往全局日志里灌错误。
    navigateInShell('/activate')
    throw new StudioApiError(
      apiErrorMessage(payload, 403, options.licenseRestrictedFallback || '授权已失效，请重新激活。'),
      {
        status: 403,
        payload,
        code: 'LICENSE_RESTRICTED',
      },
    )
  }
  throwMapped(
    new StudioApiError(apiErrorMessage(payload, response.status, options.fallbackMessage), {
      status: response.status,
      payload,
    }),
    response,
    options,
  )
}
