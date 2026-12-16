/**
 * 将底层异常 / HA 响应错误转换为面向用户的中文提示（上游 `utils/api-errors.js`）。
 *
 * 原始技术错误（英文 HTTP 状态、TypeError、URL 校验栈等）不应直接弹给终端用户；
 * 这里统一收敛为可操作的提示，同时保留服务端已经给出的中文业务文案。
 */

const FIELD_LABELS: Record<string, string> = {
  body: '',
  query: '',
  path: '',
  username: '账号',
  password: '密码',
  passwordConfirmation: '确认密码',
  adminPassword: '管理员密码',
  backupPassword: '备份密码',
  code: '配对码',
  name: '名称',
  projectId: '仪表盘',
  componentId: '控件',
  revision: '修订号',
  hours: '历史范围（小时）',
  entityId: '实体',
  baseUrl: 'HA服务地址',
  accessToken: 'HA访问令牌',
  document: '仪表盘配置',
  scene: '户型数据',
  pages: '页面',
  components: '控件',
  properties: '属性',
  data: '服务参数',
}

const VALIDATION_MESSAGES: Record<string, string> = {
  missing: '不能为空。',
  int_parsing: '需要填写整数。',
  int_type: '需要填写整数。',
  float_parsing: '需要填写有效数字。',
  float_type: '需要填写有效数字。',
  string_type: '需要填写文本。',
  string_too_short: '长度不足。',
  string_too_long: '长度超过限制。',
  literal_error: '不在允许的选项中。',
  extra_forbidden: '是不支持的字段。',
}

/** FastAPI 校验错误（`detail` 数组）转换为字段级中文提示。 */
export function validationErrorMessage(errors: unknown): string {
  if (!Array.isArray(errors)) return '请求参数未通过校验。'
  interface ValidationIssue {
    loc?: unknown
    msg?: unknown
    type?: unknown
    ctx?: Record<string, unknown>
  }
  const text = errors
    .slice(0, 4)
    .filter((item): item is ValidationIssue => !!item && typeof item === 'object')
    .map((item) => {
      const locationText =
        (Array.isArray(item.loc) ? item.loc : [])
          .filter(
            (part): part is string | number =>
              typeof part === 'string' || (typeof part === 'number' && Number.isInteger(part)),
          )
          .map((part) =>
            typeof part === 'number'
              ? `第${part + 1}项`
              : (FIELD_LABELS[part] ?? `字段（${String(part).slice(0, 48)}）`),
          )
          .filter(Boolean)
          .join(' › ') || '请求参数'
      let reason = /[\u4e00-\u9fff]/.test(String(item.msg || ''))
        ? String(item.msg)
        : VALIDATION_MESSAGES[String(item.type || '')] || '格式不正确，校验位置见日志详情。'
      for (const [key, label] of [
        ['ge', '需要大于或等于'],
        ['gt', '需要大于'],
        ['le', '需要小于或等于'],
        ['lt', '需要小于'],
        ['min_length', '长度至少为'],
        ['max_length', '长度最多为'],
      ] as const) {
        const value = item.ctx?.[key]
        if (typeof value === 'number' && Number.isFinite(value)) {
          reason = `${label} ${value}。`
          break
        }
      }
      return locationText + reason
    })
    .join('；')
  return text || '请求参数未通过校验。'
}

/** 异常 / 文案 → 用户可读提示。 */
export function userMessage(error: unknown, fallback = '操作未完成，请稍后重试。'): string {
  const message = String((error as { message?: unknown } | null)?.message ?? error ?? '').trim()
  if (!message) return fallback
  // 原始 HTML / 本机绝对路径（上游 `utils/api-errors.js`）不能直接展示给用户。
  if (
    /<[a-z!/][^>]*>|(?:^|[\s"'：()])(?:[a-z]:[\\/]|\/(?:Users|home|var|private|opt|tmp|data|mnt|volume\d*|app|root|srv)\/)/i.test(
      message,
    )
  ) {
    return fallback
  }
  const haHttpMatch = /^Home Assistant\b[^\n]*\bHTTP\s+(\d{3})\b/i.exec(message)
  if (haHttpMatch) {
    const status = Number(haHttpMatch[1])
    if (status === 401) return '设备连接已失效，请重新连接。'
    if (status === 403) return '没有权限执行此操作。'
    if (status === 404 || status === 410) return '设备或功能不可用，请检查绑定。'
    if (status === 408 || status === 504) return '设备响应超时，请重试。'
    if (status === 429) return '操作太频繁，请稍后重试。'
    if (status >= 500) return '设备暂时无法完成操作，请稍后重试。'
    return '操作未完成，请检查输入内容。'
  }
  if (/invalid URL|URL is not valid|not a valid URL/i.test(message)) {
    return '地址格式无效，请检查后重试。'
  }
  if (/^(?:Failed to fetch|NetworkError|Load failed|Network request failed|fetch failed)\b/i.test(message)) {
    return '连接中断，请稍后重试。'
  }
  if (/\b(?:extra keys not allowed|required key not provided)\s*@\s*data\[/i.test(message)) {
    return '设备暂时无法完成操作，请稍后重试。'
  }
  if (
    /\b(?:TypeError|ReferenceError|SyntaxError|Traceback|entity_id|service_data|invalid_format)\b|\bHTTP(?:\/\d|\s+\d{3}\b)|\b(?:GET|POST|PUT|DELETE)\s+\/|\/api\/|\bService not found\b|^\s*[\[{]/i.test(
      message,
    ) ||
    !/[\u3400-\u9fff]/.test(message)
  ) {
    return fallback
  }
  return message
}

/** 从接口错误体提取 `detail.code`。 */
export function apiErrorCode(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const detail = (payload as { detail?: unknown }).detail
  if (!detail || typeof detail !== 'object') return undefined
  const code = (detail as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

/** 响应头 / 错误体中取结构化错误码。 */
export function apiResponseErrorCode(response: unknown, payload: unknown): string | undefined {
  const responseRecord =
    response && typeof response === 'object'
      ? (response as {
          headers?: { get?: (name: string) => unknown }
          getResponseHeader?: (name: string) => unknown
        })
      : undefined
  const payloadCode = payload && typeof payload === 'object' ? (payload as { code?: unknown }).code : undefined
  const code =
    apiErrorCode(payload) ||
    responseRecord?.headers?.get?.('X-HomeOS-Error-Code') ||
    responseRecord?.headers?.get?.('X-HA-Bridge-Error-Code') ||
    responseRecord?.getResponseHeader?.('X-HA-Bridge-Error-Code') ||
    payloadCode
  return typeof code === 'string' && code.trim() ? code.trim() : undefined
}

/** 401 且不是显式访问拒绝 / HA 授权失败：展示端需要登录确认。 */
export function isUnconfirmedDisplayAuthentication(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const { status, code } = error as { status?: unknown; code?: unknown }
  return status === 401 && !isDisplayAccessDenied(error) && code !== 'HA_ACCESS_DENIED'
}

/** 展示端访问被拒（不可重试）判定。 */
export function isDisplayAccessDenied(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const { status, code } = error as { status?: unknown; code?: unknown }
  if (status === 401) {
    return (
      typeof code === 'string' &&
      [
        'VIEWER_AUTH_REQUIRED',
        'DISPLAY_SESSION_REVOKED',
        'ADMIN_AUTH_REQUIRED',
        'ADMIN_SESSION_INVALID',
        'DISPLAY_PROJECT_UNPAIRED',
      ].includes(code)
    )
  }
  return (
    status === 403 &&
    typeof code === 'string' &&
    ['DISPLAY_SESSION_REVOKED', 'DISPLAY_PROJECT_UNPAIRED', 'LICENSE_RESTRICTED', 'UI_PACK_RESTRICTED'].includes(code)
  )
}
