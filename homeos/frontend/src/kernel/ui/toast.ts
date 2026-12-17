import { logger } from '@/kernel/core/logger'
import { extractErrorMessage } from '@/kernel/core/error-message'
import { extractTraceIdFromError } from '../trace'
import { appNotify } from '@/kernel/bridge/store-bridge'
import { copyTextToClipboard } from '@homeos/shared/utils/clipboard'
import type { NotifyOptions, NotifyType } from '@/kernel/notify-types'

/** 统一错误反馈：将异常转换为用户可见 toast，并记录日志。 */
export function notifyError(error: unknown, context?: string, options: NotifyOptions = {}): string {
  const { silent = false, log = true, type = 'error', duration } = options
  const message = extractErrorMessage(error)
  const traceId = extractTraceIdFromError(error as Parameters<typeof extractTraceIdFromError>[0])
  const traceSuffix = traceId ? `（Trace: ${traceId.slice(0, 8)}）` : ''
  const display = context === '' ? `${message}${traceSuffix}` : `${context || '操作'}失败：${message}${traceSuffix}`

  if (log) {
    logger.error(context || '操作', error)
  }
  if (!silent) {
    const ms = duration ?? (type === 'error' ? 5000 : undefined)
    appNotify(display, type as NotifyType, ms)
  }
  return display
}

/** 复制文本并在顶部居中 toast 反馈（与 saveConfig 的 notify 一致）。 */
export async function copyTextWithNotify(
  text: string,
  options: {
    successMessage?: string
    errorMessage?: string
    emptyMessage?: string | null
  } = {},
) {
  const {
    successMessage = '已复制到剪贴板',
    errorMessage = '复制失败，请检查浏览器剪贴板权限',
    emptyMessage = null,
  } = options

  if (!text) {
    if (emptyMessage) appNotify(emptyMessage, 'warning')
    return false
  }

  const ok = await copyTextToClipboard(String(text))
  if (ok) {
    appNotify(successMessage, 'success')
    return true
  }
  appNotify(errorMessage, 'error')
  return false
}
