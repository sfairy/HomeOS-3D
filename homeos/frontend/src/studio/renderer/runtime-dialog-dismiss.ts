/** 运行时弹窗关闭 / 外部点击关闭切片（从 popups.ts 拆出，行为不变）。 */

import type { PanelRenderer } from './renderer-types'

export function closeRuntimeDialog(
  self: PanelRenderer,
  targetDialogElement = self.detailsDialog,
  { preservePending: shouldPreservePending = false } = {},
) {
  shouldPreservePending || self.cancelPendingEntityDetails()
  targetDialogElement &&
    (targetDialogElement.open ? targetDialogElement.close() : targetDialogElement.dispatchEvent(new Event('close')),
    targetDialogElement.isConnected && targetDialogElement.remove(),
    self.detailsDialog === targetDialogElement && (self.detailsDialog = null),
    self.detailsStateSync?.dialog === targetDialogElement && (self.detailsStateSync = null))
}
export function bindRuntimeDialogOutsideDismiss(
  _self: PanelRenderer,
  outsideDismissLayer: any,
  outsideClickDialog: any,
  outsideDismissCardElement: any,
  outsideDismissHandler: () => void = () => outsideClickDialog.close(),
) {
  const outsideClickGraceUntilMs = performance.now() + 320,
    ownerDocument: Document = outsideDismissLayer.ownerDocument || document
  // 以 pointerdown 起点判定：滑块/色盘从卡片内拖到卡片外松开时，click 目标会落到遮罩上，不能因此关闭弹窗。
  let pointerDownInsideCard = false
  const handlePointerDown = (pointerDownEvent: Event) => {
      pointerDownInsideCard = outsideDismissCardElement.contains(pointerDownEvent.target)
    },
    resetPointerTracking = () => {
      pointerDownInsideCard = false
    },
    cleanupPointerTracking = () => {
      ownerDocument.removeEventListener('pointerdown', handlePointerDown, true)
      ownerDocument.removeEventListener('pointercancel', resetPointerTracking, true)
    }
  ownerDocument.addEventListener('pointerdown', handlePointerDown, true)
  ownerDocument.addEventListener('pointercancel', resetPointerTracking, true)
  outsideClickDialog.addEventListener?.('close', cleanupPointerTracking, { once: true })
  outsideDismissLayer.addEventListener('click', (outsideClickEvent: any) => {
    const clickInsideCard = outsideDismissCardElement.contains(outsideClickEvent.target),
      pointerStartedInsideCard = pointerDownInsideCard
    resetPointerTracking()
    if (clickInsideCard || pointerStartedInsideCard) return
    outsideClickEvent.preventDefault()
    outsideClickEvent.stopPropagation()
    performance.now() < outsideClickGraceUntilMs || outsideDismissHandler()
  })
}
