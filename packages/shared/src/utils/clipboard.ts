/** 跨 HTTP/HTTPS 复制文本：优先 Clipboard API，HTTP 非安全上下文降级 execCommand。 */

/**
 * 浏览器是否支持异步 ClipboardItem（允许把远端文本以 Promise 形式交给剪贴板，
 * Safari 等浏览器要求用户手势里同步调用 clipboard.write）。
 */
export function canWriteClipboardItem(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.write === 'function' &&
    typeof ClipboardItem === 'function'
  )
}

async function fallbackCopyText(value: string): Promise<boolean> {
  if (typeof document === 'undefined') return false
  let textarea: HTMLTextAreaElement | null = null
  try {
    textarea = document.createElement('textarea')
    textarea.value = value
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.left = '-9999px'
    textarea.style.top = '0'
    // 放在已打开的 dialog 内，避免 modal 使 dialog 外的 textarea 不可选中。
    ;(document.activeElement?.closest?.('dialog[open]') || document.body).appendChild(textarea)
    textarea.focus()
    textarea.select()
    const selected = textarea.selectionStart === 0 && textarea.selectionEnd === textarea.value.length
    if (!selected) return false
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea?.remove()
  }
}

/**
 * 复制文本。传入 Promise 时，若浏览器支持 ClipboardItem 则把 Promise 直接交给剪贴板
 * （保持用户手势内的同步调用）；否则等待文本后再走普通路径。
 * @param text 待复制文本或异步生成文本
 * @returns 是否复制成功
 */
export async function copyTextToClipboard(text: string | Promise<string>): Promise<boolean> {
  const isAsync = typeof (text as Promise<string>)?.then === 'function'
  if (isAsync && canWriteClipboardItem()) {
    try {
      const pending = (text as Promise<string>).then((value) => new Blob([String(value ?? '')], { type: 'text/plain' }))
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': pending })])
      return true
    } catch {
      /* 降级：先取文本，再尝试普通复制路径 */
    }
  }

  const value = String((await text) ?? '')
  if (!value) return false

  // 1) 安全上下文下优先使用原生 Clipboard API
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value)
      return true
    } catch {
      /* 失败则降级到 execCommand 路径 */
    }
  }

  // 2) 降级：隐藏 textarea + execCommand('copy')，兼容 HTTP 非安全上下文
  return fallbackCopyText(value)
}
