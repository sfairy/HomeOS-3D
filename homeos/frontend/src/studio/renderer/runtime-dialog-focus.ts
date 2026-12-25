/** 运行时弹窗打开/焦点切片：统一 show() + Tab 循环 + Escape 关闭（从 popups.ts 拆出，行为不变）。 */

const RUNTIME_DIALOG_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function runtimeDialogFocusableElements(dialog: HTMLDialogElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(RUNTIME_DIALOG_FOCUSABLE_SELECTOR)).filter(
    (element) =>
      !element.inert &&
      element.getAttribute('aria-hidden') !== 'true' &&
      (element.offsetWidth > 0 || element.offsetHeight > 0 || element.getClientRects().length > 0),
  )
}

/** 运行时弹窗统一打开：焦点落在弹窗本身，限制 Tab 循环，关闭后回焦触发元素。 */
export function showRuntimeDialog(dialog: HTMLDialogElement) {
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
  const handleTabKey = (keydownEvent: KeyboardEvent) => {
    if (keydownEvent.key !== 'Tab' || keydownEvent.defaultPrevented || !dialog.open) return
    const focusableElements = runtimeDialogFocusableElements(dialog)
    if (!focusableElements.length) {
      keydownEvent.preventDefault()
      dialog.focus({ preventScroll: true })
      return
    }
    const firstElement = focusableElements[0],
      lastElement = focusableElements[focusableElements.length - 1],
      activeElement = ownerDocument.activeElement
    if (keydownEvent.shiftKey) {
      if (activeElement === firstElement || activeElement === dialog || !dialog.contains(activeElement)) {
        keydownEvent.preventDefault()
        lastElement.focus({ preventScroll: true })
      }
    } else if (activeElement === lastElement || !dialog.contains(activeElement)) {
      keydownEvent.preventDefault()
      firstElement.focus({ preventScroll: true })
    }
  }
  dialog.addEventListener('keydown', handleTabKey)
  dialog.addEventListener(
    'close',
    () => {
      dialog.removeEventListener('keydown', handleTabKey)
      for (const sibling of inertSiblings) {
        if (sibling.isConnected) sibling.inert = false
      }
      if (ownerDocument.querySelector('.hb-renderer-runtime-dialog-layer dialog[open]')) return
      const activeElement = ownerDocument.activeElement
      const focusLost =
        !activeElement ||
        activeElement === ownerDocument.body ||
        activeElement === dialog ||
        dialog.contains(activeElement)
      if (
        focusLost &&
        previouslyFocused &&
        previouslyFocused.isConnected &&
        !previouslyFocused.inert &&
        typeof previouslyFocused.focus === 'function'
      ) {
        previouslyFocused.focus({ preventScroll: true })
      }
    },
    { once: true },
  )
  dialog.show()
  dialog.focus({ preventScroll: true })
}

/**
 * 运行时弹窗统一 Escape 关闭：监听挂在 document 冒泡阶段，子控件（下拉菜单、色盘等）
 * 已经处理过 Escape（`defaultPrevented` 或已阻止冒泡）时不再关闭整个弹窗。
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
    keydownEvent.preventDefault()
    keydownEvent.stopPropagation()
    closeHandler()
  }
  ownerDocument.addEventListener('keydown', handleKeydown)
  dialog.addEventListener('close', () => ownerDocument.removeEventListener('keydown', handleKeydown), { once: true })
}
