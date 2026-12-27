/**
 * 命令式运行时 → 外壳 chrome（toast / confirm / media modal）的桥。
 *
 * 编辑器 / 户型图绘制 / 展示页统一走 Pinia ``chrome.store``，由 App 根挂载的
 * ``VNotification`` / ``VConfirmModal`` / ``PlayerModal`` 渲染，
 * 和设备页等 shell 路由同一套原语。
 *
 * ``modules/runtime/*`` 是独立构建，自带一份 Pinia 却从未 ``app.use(createPinia())``，
 * 直接 ``useChromeStore()`` 会因 activePinia 为空抛 ``Cannot read properties of
 * undefined (reading '_s')``。主应用启动时把真实 store 通道挂到 globalThis，
 * runtime 构建通过同一份协议回调主应用渲染外壳。
 */

import { getActivePinia } from 'pinia'
import { useChromeStore } from '../../core/state/chrome-store'

type NotifyType = 'info' | 'success' | 'warning' | 'error'

/** 主应用 chrome store 暴露给独立构建的三条通道。 */
export interface ShellChromeBridge {
  notify: (message: string, type: NotifyType, duration: number) => void
  confirm: (
    message: string,
    title: string,
    options: { confirmText: string; cancelText: string; type: string },
  ) => Promise<boolean>
  openMediaPlayer: (entityId: string) => void
}

const SHELL_CHROME_BRIDGE_KEY = Symbol.for('homeos.shell-chrome-bridge')

type ShellChromeGlobal = typeof globalThis & Record<symbol, unknown>

/** 主应用启动后注册真实 chrome 通道（重复注册只替换实现）。 */
export function registerShellChromeBridge(bridge: ShellChromeBridge): void {
  ;(globalThis as ShellChromeGlobal)[SHELL_CHROME_BRIDGE_KEY] = bridge
}

function readShellChromeBridge(): ShellChromeBridge | null {
  const bridge = (globalThis as ShellChromeGlobal)[SHELL_CHROME_BRIDGE_KEY]
  return bridge && typeof bridge === 'object' ? (bridge as ShellChromeBridge) : null
}

/** 当前构建里是否已有生效的 Pinia（runtime 独立构建里始终为空）。 */
function activeChromeStore(): ReturnType<typeof useChromeStore> | null {
  return getActivePinia() ? useChromeStore() : null
}

/** studio toast 种类 → chrome NotifyType；未知种类按 info。 */
function toNotifyType(kind: string): NotifyType {
  if (kind === 'success' || kind === 'warning' || kind === 'error') return kind
  return 'info'
}

/**
 * 推一条 toast（对齐旧 ``showToast(message, kind)`` 签名）。
 * @param message 正文
 * @param kind ``success`` / ``warning`` / ``error`` / 其它（按 info）
 */
export function shellNotify(message: string, kind = ''): void {
  const text = String(message || '').trim()
  if (!text) return
  const type = toNotifyType(String(kind || '').trim())
  // 对齐旧 toast 时长：warning 稍长，其余约 2.6s
  const duration = type === 'warning' ? 4400 : 2600
  const bridge = readShellChromeBridge()
  if (bridge) {
    bridge.notify(text, type, duration)
    return
  }
  const chrome = activeChromeStore()
  if (chrome) {
    chrome.notify(text, type, duration)
    return
  }
  // 脱离主应用外壳（单测 / 独立预览）时降级到控制台，避免再抛 Pinia 空引用。
  console.info('[shellNotify]', text)
}

/**
 * 弹出确认框（对齐旧 ``confirmAction({ title, message, ... })``）。
 * @returns 用户是否点了确认
 */
export async function shellConfirm(
  options: {
    title?: string
    message?: string
    detail?: string
    confirmLabel?: string
    cancelLabel?: string
    tone?: string
  } = {},
): Promise<boolean> {
  const title = String(options.title || '确认操作')
  const message = [options.message, options.detail].filter(Boolean).join('\n')
  const tone =
    options.tone === 'danger' ? 'danger' : options.tone === 'warning' || options.tone === 'warn' ? 'warning' : 'primary'
  const confirmOptions = {
    confirmText: options.confirmLabel || '确定',
    cancelText: options.cancelLabel || '取消',
    type: tone,
  }
  const bridge = readShellChromeBridge()
  if (bridge) return bridge.confirm(message || title, title, confirmOptions)
  const chrome = activeChromeStore()
  if (chrome) return chrome.confirm(message || title, title, confirmOptions)
  // 无外壳可挂载确认框时退回浏览器原生确认（runtime 单测 / 独立页面）。
  return typeof window !== 'undefined' && typeof window.confirm === 'function'
    ? window.confirm(message || title)
    : false
}

/**
 * 打开全局媒体全屏弹窗（栈 B PlayerModal）。
 * 画布 more-info / MiniWidget / 紧凑弹窗「展开」共用此入口，避免 renderer 手写第三套 UI。
 */
export function shellOpenMediaPlayer(entityId: string): void {
  const id = String(entityId || '').trim()
  if (!id.includes('.')) return
  const bridge = readShellChromeBridge()
  if (bridge) {
    bridge.openMediaPlayer(id)
    return
  }
  activeChromeStore()?.openMediaPlayer(id)
}
