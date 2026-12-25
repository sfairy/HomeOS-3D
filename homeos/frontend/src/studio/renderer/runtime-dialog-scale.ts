/** 运行时弹窗缩放切片：设计尺寸 → 视口自适应缩放、注册/清理缩放上下文（从 popups.ts 拆出，行为不变）。 */

import type { PanelRenderer } from './renderer-types'
import {
  compactTargetOccupancy,
  defaultTargetOccupancy,
  runtimeDialogLayout,
  runtimeDialogViewport,
} from './renderer-primitives'
import { playStableRuntimeDialogEntrance, runtimeDialogUsesStableMotion } from './dialog-motion'

export function registerRuntimeDialogScale(
  self: PanelRenderer,
  dialogLayerElement: any,
  dialogElement: any,
  dialogDesignWidth: any,
  dialogDesignHeight: any,
  resolveSizing?: any,
) {
  const hasStableMotion = runtimeDialogUsesStableMotion()
  dialogLayerElement.classList.toggle('hb-runtime-stable-motion', hasStableMotion)
  dialogLayerElement.classList.toggle(
    'hb-runtime-simplified-motion',
    hasStableMotion && dialogElement.classList.contains('hb-custom-popup-dialog'),
  )
  const dialogScaleRecord = {
    dialogLayer: dialogLayerElement,
    dialog: dialogElement,
    designWidth: Math.max(1, Number(dialogDesignWidth) || 1),
    designHeight: Math.max(1, Number(dialogDesignHeight) || 1),
    resolveSizing,
    fillAvailable:
      dialogElement.dataset.runtimeDialogLayout === 'fill' || dialogElement.classList.contains('media-player-details'),
    tightFill: dialogElement.classList.contains('media-player-details'),
    targetOccupancy:
      dialogElement.dataset.runtimeDialogLayout === 'compact' ? compactTargetOccupancy : defaultTargetOccupancy,
    measureFrame: 0,
    layoutObserver: null as any,
    entranceAnimations: [] as any[],
  }
  self.runtimeDialogScaleContext = dialogScaleRecord
  dialogElement.classList.add('hb-runtime-scaled-dialog')
  dialogElement.style.width = dialogScaleRecord.designWidth + 'px'
  dialogElement.style.minWidth = dialogScaleRecord.designWidth + 'px'
  dialogElement.style.maxWidth = 'none'
  dialogElement.style.height = 'auto'
  dialogElement.style.minHeight = '0'
  dialogElement.style.maxHeight = 'none'
  dialogElement.style.boxSizing = 'border-box'
  dialogElement.style.setProperty('--hb-runtime-dialog-design-height', dialogScaleRecord.designHeight + 'px')
  const dialogCardElement = dialogElement.querySelector(':scope > .hb-custom-popup-card')
  dialogCardElement &&
    ((dialogCardElement.style.width = dialogScaleRecord.designWidth + 'px'),
    (dialogCardElement.style.minWidth = dialogScaleRecord.designWidth + 'px'),
    (dialogCardElement.style.maxWidth = 'none'))
  self.updateRuntimeDialogScale()
  dialogScaleRecord.measureFrame = window.requestAnimationFrame(() => {
    ;(dialogScaleRecord.measureFrame = 0),
      self.runtimeDialogScaleContext === dialogScaleRecord &&
        (self.updateRuntimeDialogScale(),
        dialogElement.open &&
          (dialogScaleRecord.entranceAnimations = playStableRuntimeDialogEntrance(dialogLayerElement, dialogElement)))
  })
  dialogScaleRecord.layoutObserver = new ResizeObserver(() => {
    self.runtimeDialogScaleContext !== dialogScaleRecord ||
      dialogScaleRecord.measureFrame ||
      (dialogScaleRecord.measureFrame = window.requestAnimationFrame(() => {
        ;(dialogScaleRecord.measureFrame = 0),
          self.runtimeDialogScaleContext === dialogScaleRecord && self.updateRuntimeDialogScale()
      }))
  })
  dialogScaleRecord.layoutObserver.observe(dialogElement)
  dialogCardElement && dialogScaleRecord.layoutObserver.observe(dialogCardElement)
}
export function updateRuntimeDialogScale(self: PanelRenderer) {
  const runtimeDialogScaleContext = self.runtimeDialogScaleContext
  if (!runtimeDialogScaleContext?.dialog?.isConnected || !runtimeDialogScaleContext.dialogLayer?.isConnected) return
  const dialogLayerRect = runtimeDialogScaleContext.dialogLayer.getBoundingClientRect(),
    viewportRect = self.viewport?.getBoundingClientRect(),
    dialogViewport = runtimeDialogViewport({
      layerLeft: dialogLayerRect.left,
      layerTop: dialogLayerRect.top,
      layerWidth:
        dialogLayerRect.width ||
        runtimeDialogScaleContext.dialogLayer.clientWidth ||
        self.container?.clientWidth ||
        dialogLayerRect.width,
      layerHeight:
        dialogLayerRect.height ||
        runtimeDialogScaleContext.dialogLayer.clientHeight ||
        self.container?.clientHeight ||
        dialogLayerRect.height,
      dashboardLeft: viewportRect?.left,
      dashboardTop: viewportRect?.top,
      dashboardWidth: viewportRect?.width,
      dashboardHeight: viewportRect?.height,
    }),
    width = dialogViewport.width,
    height = dialogViewport.height,
    dialogElement = runtimeDialogScaleContext.dialog,
    sizing = runtimeDialogScaleContext.resolveSizing?.(width, height),
    designWidth = sizing?.designWidth ?? runtimeDialogScaleContext.designWidth,
    designHeight = sizing?.designHeight ?? runtimeDialogScaleContext.designHeight
  if (sizing) {
    if (dialogElement.dataset.dialogLayout !== sizing.layout) dialogElement.dataset.dialogLayout = sizing.layout
    const widthCss = designWidth + 'px',
      heightCss = designHeight + 'px'
    if (dialogElement.style.width !== widthCss) {
      dialogElement.style.width = widthCss
      dialogElement.style.minWidth = widthCss
    }
    if (dialogElement.style.getPropertyValue('--hb-runtime-dialog-design-height') !== heightCss) {
      dialogElement.style.setProperty('--hb-runtime-dialog-design-height', heightCss)
    }
  }
  const measuredDialogWidth = Math.max(Number(dialogElement.offsetWidth || 0), Number(dialogElement.scrollWidth || 0)),
    measuredDialogHeight = Math.max(Number(dialogElement.offsetHeight || 0), Number(dialogElement.scrollHeight || 0)),
    layoutWidth = measuredDialogWidth > 1 ? measuredDialogWidth : designWidth,
    layoutHeight = measuredDialogHeight > 1 ? measuredDialogHeight : designHeight,
    layoutMetrics = runtimeDialogLayout({
      layerWidth: width,
      layerHeight: height,
      layoutWidth,
      layoutHeight,
      fillAvailable: runtimeDialogScaleContext.fillAvailable,
      tightFill: runtimeDialogScaleContext.tightFill,
      targetOccupancy: runtimeDialogScaleContext.targetOccupancy,
      targetOccupancyX: sizing?.targetOccupancyX,
      targetOccupancyY: sizing?.targetOccupancyY,
      safeInsetX: sizing?.safeInsetX,
      safeInsetY: sizing?.safeInsetY,
      maxUpscale: sizing?.maxUpscale,
    }),
    dialogScale = layoutMetrics.scale
  dialogElement.style.position = 'absolute'
  dialogElement.style.inset = 'auto'
  dialogElement.style.top = dialogViewport.centerY + 'px'
  dialogElement.style.left = dialogViewport.centerX + 'px'
  dialogElement.style.margin = '0'
  dialogElement.style.transform = 'translate(-50%, -50%) scale(' + dialogScale + ')'
  dialogElement.style.transformOrigin = 'center'
  dialogElement.style.setProperty('--hb-runtime-dialog-scale', String(dialogScale))
  runtimeDialogScaleContext.dialogLayer.dataset.dialogScale = dialogScale.toFixed(4)
  runtimeDialogScaleContext.dialogLayer.dataset.dialogLayoutWidth = String(Math.round(designWidth))
  runtimeDialogScaleContext.dialogLayer.dataset.dialogLayoutHeight = String(Math.round(designHeight))
  runtimeDialogScaleContext.dialogLayer.dataset.dialogSafeInset = layoutMetrics.safeInset.toFixed(2)
  if (sizing) {
    runtimeDialogScaleContext.dialogLayer.dataset.dialogSafeInsetX = (
      sizing.safeInsetX ?? layoutMetrics.safeInset
    ).toFixed(2)
    runtimeDialogScaleContext.dialogLayer.dataset.dialogSafeInsetY = (
      sizing.safeInsetY ?? layoutMetrics.safeInset
    ).toFixed(2)
  }
  runtimeDialogScaleContext.dialogLayer.dataset.dialogViewportWidth = String(Math.round(dialogViewport.width))
  runtimeDialogScaleContext.dialogLayer.dataset.dialogViewportHeight = String(Math.round(dialogViewport.height))
}
export function clearRuntimeDialogScale(self: PanelRenderer, closingDialogElement: any) {
  if (self.runtimeDialogScaleContext?.dialog === closingDialogElement) {
    window.cancelAnimationFrame(self.runtimeDialogScaleContext.measureFrame || 0)
    self.runtimeDialogScaleContext.layoutObserver?.disconnect()
    for (const entranceAnimation of self.runtimeDialogScaleContext.entranceAnimations || []) entranceAnimation.cancel()
    closingDialogElement.classList.remove('hb-runtime-scaled-dialog')
    self.runtimeDialogScaleContext = null
  }
}
