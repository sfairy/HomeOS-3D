/**
 * 运行时弹窗打开/焦点/生命周期切片。
 *
 * 设计要点：
 * - 栈式管理：所有运行中弹窗按打开顺序入栈，只有栈顶响应 Escape，只有栈空时才解除背景 inert 与回焦；
 * - 同步释放：`showRuntimeDialog()` 返回幂等 `dispose()`，renderer 在 replaceChildren 前可直接调用，
 *   不再依赖异步的 `close` 事件，避免旧弹窗的 close 回调误清新弹窗状态；
 * - 焦点陷阱挂在 owning document 的捕获阶段，过滤祖先 `[inert]` 与隐藏节点。
 */

const RUNTIME_DIALOG_FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

interface RuntimeDialogRecord {
  dialog: HTMLDialogElement
  ownerDocument: Document
  previouslyFocused: HTMLElement | null
  inertSiblings: HTMLElement[]
  onKeydown: (keydownEvent: KeyboardEvent) => void
  onClose: () => void
  disposed: boolean
}

const openRuntimeDialogRecords: RuntimeDialogRecord[] = []
const runtimeDialogDisposers = new WeakMap<HTMLDialogElement, () => void>()
const runtimeDialogCleanupCallbacks = new WeakMap<HTMLDialogElement, Set<() => void>>()

/** 登记弹窗级同步清理（流、监听器、定时器）；`disposeRuntimeDialog()` 时立即执行且幂等。 */
export function registerRuntimeDialogCleanup(dialog: HTMLDialogElement, callback: () => void): () => void {
  if (!dialog || typeof callback !== 'function') return () => {}
  let callbacks = runtimeDialogCleanupCallbacks.get(dialog)
  if (!callbacks) runtimeDialogCleanupCallbacks.set(dialog, (callbacks = new Set()))
  callbacks.add(callback)
  return () => callbacks?.delete(callback)
}

function runtimeDialogElementIsVisible(element: HTMLElement): boolean {
  // 祖先或自身处于 inert / hidden / aria-hidden 时不可聚焦。
  if (element.closest('[inert]')) return false
  if (element.closest('[hidden]')) return false
  if (element.getAttribute('aria-hidden') === 'true') return false
  if ((element as HTMLButtonElement).disabled) return false
  const style = element.ownerDocument.defaultView?.getComputedStyle(element)
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return false
  return element.offsetWidth > 0 || element.offsetHeight > 0 || element.getClientRects().length > 0
}

function runtimeDialogFocusableElements(dialog: HTMLDialogElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(RUNTIME_DIALOG_FOCUSABLE_SELECTOR)).filter(
    runtimeDialogElementIsVisible,
  )
}

/** 当前栈顶弹窗；没有打开的运行中弹窗时返回 null。 */
export function topRuntimeDialog(): HTMLDialogElement | null {
  return openRuntimeDialogRecords[openRuntimeDialogRecords.length - 1]?.dialog ?? null
}

/** 判断指定弹窗是否位于栈顶（只有栈顶响应 Escape / Tab 陷阱）。 */
export function isTopRuntimeDialog(dialog: HTMLDialogElement | null | undefined): boolean {
  return !!dialog && topRuntimeDialog() === dialog
}

/** 测试/诊断用：当前打开的运行中弹窗数量。 */
export function openRuntimeDialogCount(): number {
  return openRuntimeDialogRecords.length
}

function disposeRuntimeDialogRecord(record: RuntimeDialogRecord, notifyCloseListeners = false) {
  if (record.disposed) return
  record.disposed = true
  const { dialog, ownerDocument } = record
  ownerDocument.removeEventListener('keydown', record.onKeydown, true)
  dialog.removeEventListener('close', record.onClose)
  const index = openRuntimeDialogRecords.indexOf(record)
  if (index >= 0) openRuntimeDialogRecords.splice(index, 1)
  if (runtimeDialogDisposers.get(dialog)) runtimeDialogDisposers.delete(dialog)
  const cleanupCallbacks = runtimeDialogCleanupCallbacks.get(dialog)
  if (cleanupCallbacks) {
    runtimeDialogCleanupCallbacks.delete(dialog)
    for (const callback of [...cleanupCallbacks]) {
      try {
        callback()
      } catch {
        // 单个清理失败不应阻断其余清理与 inert 恢复。
      }
    }
  }
  if (notifyCloseListeners) {
    // 兼容仅登记在 `close` 监听上的清理（弹窗级定时器/Observer/overlay 移除）：
    // replaceChildren / 链式切换时同步触发一次，避免等原生异步 close 事件晚到才释放。
    try {
      dialog.dispatchEvent(new Event('close'))
    } catch {
      // 自定义事件失败不影响后续焦点恢复。
    }
  }

  // 只有最后一个弹窗关闭时才解除背景 inert，并尝试把焦点还给触发元素。
  if (openRuntimeDialogRecords.length === 0) {
    for (const sibling of record.inertSiblings) {
      if (sibling.isConnected) sibling.inert = false
    }
    const activeElement = ownerDocument.activeElement
    const focusLost =
      !activeElement ||
      activeElement === ownerDocument.body ||
      activeElement === dialog ||
      dialog.contains(activeElement) ||
      !dialog.isConnected
    const { previouslyFocused } = record
    if (
      focusLost &&
      previouslyFocused &&
      previouslyFocused.isConnected &&
      !previouslyFocused.inert &&
      typeof previouslyFocused.focus === 'function'
    ) {
      previouslyFocused.focus({ preventScroll: true })
    }
  }
}

/** 运行时弹窗统一打开：返回同步、幂等的 dispose()；焦点落在弹窗本身，Tab 在弹窗内循环，关闭后回焦触发元素。 */
export function showRuntimeDialog(dialog: HTMLDialogElement): () => void {
  if (!dialog) return () => {}
  runtimeDialogDisposers.get(dialog)?.()
  const ownerDocument = dialog.ownerDocument || document
  const previouslyFocused =
    ownerDocument.activeElement instanceof HTMLElement && ownerDocument.activeElement !== ownerDocument.body
      ? ownerDocument.activeElement
      : null
  const dialogLayer = dialog.closest('.hb-renderer-runtime-dialog-layer')
  // 3D 聚焦弹窗（扫地机/摄像头）是贴在画布上的非模态卡片：宿主同级还挂着舞台 iframe，
  // 若按模态弹窗把同级全部置为 inert，舞台收不到指针事件，点击画布空白处无法退出聚焦或关闭弹窗。
  const isNonModalInteraction3dPopup =
    dialogLayer?.classList.contains('i3d-vacuum-dialog-layer') === true ||
    dialogLayer?.closest('.hb-interaction3d-runtime') != null
  const inertSiblings: HTMLElement[] = []
  if (!isNonModalInteraction3dPopup && dialogLayer?.parentElement) {
    for (const sibling of Array.from(dialogLayer.parentElement.children)) {
      if (sibling === dialogLayer || !(sibling instanceof HTMLElement) || sibling.inert) continue
      sibling.inert = true
      inertSiblings.push(sibling)
    }
  }
  dialog.tabIndex = -1
  if (!isNonModalInteraction3dPopup) dialog.setAttribute('aria-modal', 'true')

  const handleTab = (keydownEvent: KeyboardEvent) => {
    if (keydownEvent.key !== 'Tab' || keydownEvent.defaultPrevented || !dialog.open) return
    if (!isTopRuntimeDialog(dialog)) return
    const focusableElements = runtimeDialogFocusableElements(dialog)
    if (!focusableElements.length) {
      keydownEvent.preventDefault()
      dialog.focus({ preventScroll: true })
      return
    }
    const firstElement = focusableElements[0],
      lastElement = focusableElements[focusableElements.length - 1],
      activeElement = ownerDocument.activeElement
    const focusInside = !!activeElement && dialog.contains(activeElement)
    if (keydownEvent.shiftKey) {
      if (activeElement === firstElement || activeElement === dialog || !focusInside) {
        keydownEvent.preventDefault()
        lastElement.focus({ preventScroll: true })
      }
    } else if (activeElement === lastElement || activeElement === dialog || !focusInside) {
      keydownEvent.preventDefault()
      firstElement.focus({ preventScroll: true })
    }
  }

  const record: RuntimeDialogRecord = {
    dialog,
    ownerDocument,
    previouslyFocused,
    inertSiblings,
    onKeydown: handleTab,
    onClose: () => disposeRuntimeDialogRecord(record),
    disposed: false,
  }
  ownerDocument.addEventListener('keydown', handleTab, true)
  dialog.addEventListener('close', record.onClose)
  openRuntimeDialogRecords.push(record)

  const dispose = () => {
    disposeRuntimeDialogRecord(record, true)
    if (dialog.open) {
      try {
        dialog.close()
      } catch {
        dialog.removeAttribute('open')
      }
    }
  }
  runtimeDialogDisposers.set(dialog, dispose)

  if (typeof dialog.show === 'function') dialog.show()
  else dialog.setAttribute('open', '')
  dialog.focus({ preventScroll: true })
  return dispose
}

/** 同步释放指定弹窗：清理焦点陷阱、inert 与栈记录，并关闭 <dialog>（不依赖异步 close 事件）。 */
export function disposeRuntimeDialog(dialog: HTMLDialogElement | null | undefined) {
  if (!dialog) return
  const dispose = runtimeDialogDisposers.get(dialog)
  if (dispose) {
    dispose()
    return
  }
  if (dialog.open) {
    try {
      dialog.close()
    } catch {
      dialog.removeAttribute('open')
    }
  }
}

/** 同步释放所有运行中弹窗（renderer 整体销毁 / 页面切换时调用）。 */
export function disposeAllRuntimeDialogs() {
  for (const record of [...openRuntimeDialogRecords]) {
    disposeRuntimeDialog(record.dialog)
  }
}

/**
 * 运行时弹窗统一 Escape 关闭：监听挂在 document 冒泡阶段，仅栈顶弹窗响应；
 * 子控件（下拉菜单、色盘等）已经处理过 Escape（`defaultPrevented` 或已阻止冒泡）时不再关闭整个弹窗。
 */
export function bindRuntimeDialogEscape(
  dialog: HTMLDialogElement,
  closeHandler: () => void,
  isActive: () => boolean = () => true,
) {
  const ownerDocument = dialog.ownerDocument || document
  const handleKeydown = (keydownEvent: KeyboardEvent) => {
    if (keydownEvent.key !== 'Escape' || keydownEvent.defaultPrevented) return
    if (!dialog.open || !isActive()) return
    // 弹窗在栈中时必须位于栈顶才允许 Escape 关闭，避免一次按键关掉多层弹窗。
    const managed = openRuntimeDialogRecords.some((record) => record.dialog === dialog)
    if (managed && !isTopRuntimeDialog(dialog)) return
    keydownEvent.preventDefault()
    keydownEvent.stopPropagation()
    closeHandler()
  }
  ownerDocument.addEventListener('keydown', handleKeydown)
  dialog.addEventListener('close', () => ownerDocument.removeEventListener('keydown', handleKeydown), { once: true })
}
