/**
 * @file http-messages.ts
 * @module @homeos/shared/errors
 * @brief HTTP 错误「英文文案/状态码 → 中文用户提示」的共享映射表。
 *
 * 生成物 —— 不要手改。真源：ops/contracts/http-messages.json
 * 生成：node ops/scripts/sync-http-messages.mjs（--check 用于门禁）
 *
 * 后端等价模块见 packages/shared-py/homeos_shared/http_messages.py。
 * 正则均不带 g 标志，可安全跨模块复用（无 lastIndex 状态）。
 */

/** 共享文案常量（关键词命中与状态码兜底共用） */
export const HTTP_MESSAGE_TEXTS = {
  badRequest: '请求无效',
  forbidden: '没有权限执行此操作',
  notFound: '请求的资源不存在',
  conflict: '操作冲突，请刷新后重试',
  timeout: '请求超时，请稍后重试',
  rateLimited: '操作过于频繁，请约 1 分钟后再试',
  internalServerError: '服务器内部错误',
  csrf: '安全校验失败，请刷新页面后重试',
  tokenExpired: '登录已过期，请重新登录',
} as const

/**
 * HTTP 状态码 → 中文文案（仅两侧一致的条目）。
 * 401 故意缺席：两端口径不同，由各端自行处理。
 */
export const HTTP_STATUS_MESSAGES: Readonly<Record<number, string>> = {
  400: HTTP_MESSAGE_TEXTS.badRequest,
  403: HTTP_MESSAGE_TEXTS.forbidden,
  404: HTTP_MESSAGE_TEXTS.notFound,
  408: HTTP_MESSAGE_TEXTS.timeout,
  409: HTTP_MESSAGE_TEXTS.conflict,
  429: HTTP_MESSAGE_TEXTS.rateLimited,
  500: HTTP_MESSAGE_TEXTS.internalServerError,
}

/** 共享关键词匹配正则（两侧 source 完全一致的条目） */
export const HTTP_MESSAGE_PATTERNS = {
  throttler: /throttler|too many requests/i,
  badRequest: /^bad request$/i,
  forbidden: /^forbidden$/i,
  forbiddenResource: /forbidden resource/i,
  notFound: /^not found$/i,
  conflict: /^conflict$/i,
  timeout: /timeout|timed?\s*out/i,
  internalServerError: /internal server error/i,
  csrf: /csrf/i,
  tokenExpired: /jwt expired|token expired|invalid token|jwt malformed/i,
} as const
