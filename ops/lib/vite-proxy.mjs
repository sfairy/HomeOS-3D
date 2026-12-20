/** 两个 Vite 开发服务器共享的代理错误分类与节流日志。 */

/** 开发代理 / WebSocket 断连时的可忽略错误码（重连、刷新、后端重启均属正常）。 */
export const BENIGN_PROXY_ERROR_CODES = new Set(['ECONNABORTED', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE'])

/** 默认提示文案（主应用后端）；商店可传入自己的提示。 */
const DEFAULT_HINT = '后端暂未就绪，请先运行 bun run dev:backend，稍后刷新'

export function isBenignProxyError(err) {
  const code = err && typeof err === 'object' ? err.code : undefined
  return !!code && BENIGN_PROXY_ERROR_CODES.has(code)
}

let lastBenignProxyLogAt = 0

/**
 * 良性代理失败节流日志，避免启动竞态时刷屏。
 * EPIPE 说明对端是「先关掉」的一方（页面刷新 / 后端重启），后端本身可能活得好好的，直接静默。
 */
export function logBenignProxyOnce(err, hint = DEFAULT_HINT) {
  const code = err && typeof err === 'object' ? err.code : undefined
  if (code === 'EPIPE') return
  const now = Date.now()
  if (now - lastBenignProxyLogAt < 15_000) return
  lastBenignProxyLogAt = now
  console.warn(`[vite] ${hint}${code ? `（${code}）` : ''}`)
}
