import { domElement } from '@/studio/shared/util/dom'
import type { PopupPlacement, PopupPlacementSettings } from '@/studio/bridge/presets'
import { popupPlacement } from '@/studio/bridge/presets'
import { cameraPopupLayout } from '@/studio/bridge/presets'
import { createDashboardFonts, type DashboardFontDocument } from '@/studio/shared/dashboard-fonts'
import { versionedAssetUrl } from '@/studio/shared/util/asset-revision'
interface PopupPreviewOptions {
  /** 是否按「画布最大高度」收口并在标题上标出百分比；默认 `true`。 */
  showHeightLimit?: boolean
}
/** 预览设置 = 摆放设置 + 面板底色不透明度（`--i3d-panel-opacity` 的百分比来源）。 */
interface PopupPreviewSettings extends PopupPlacementSettings {
  opacity?: number
}
/** 预览摆放 = 通用摆放结果 + 面板自身的逻辑尺寸（标题要给高度上限用）。 */
interface PopupPreviewPlacement extends PopupPlacement {
  panelWidth: number
  panelHeight: number
}

/** 预览用的弹窗摆放：`showHeightLimit` 时面板高度压到画布最大高度以内，长内容在面板内部滚动；摄像头弹窗在不显示高度上限时按内容高度收口。 */
function popupPreviewPlacement(
  kind: string,
  width: number,
  height: number,
  settings: PopupPreviewSettings | null | undefined,
  { showHeightLimit = true }: PopupPreviewOptions = {},
): PopupPreviewPlacement {
  const cameraLayout = kind === 'camera' ? cameraPopupLayout(width, height) : null,
    panelWidth = cameraLayout?.panelWidth || 360,
    cameraPanelHeight = cameraLayout?.panelHeight || 232,
    defaultTop = cameraLayout?.top ?? Math.max(12, Math.min(height * 0.56 - 400, height - 812)),
    placementOptions = {
      width: width,
      height: height,
      panelWidth: panelWidth,
      panelHeight: cameraPanelHeight,
      defaultTop: defaultTop,
      defaultScale: 2,
      settings: settings,
      fitContent: kind === 'camera' && !showHeightLimit,
    },
    panelHeight = showHeightLimit
      ? popupPlacement({ ...placementOptions, panelHeight: 1 }).maxHeight
      : cameraPanelHeight
  return {
    ...popupPlacement({ ...placementOptions, panelHeight: panelHeight }),
    panelWidth: panelWidth,
    panelHeight: panelHeight,
  }
}

/** 拖动「最大高度」滑条时的高度草稿：高度变化后保持面板中心不动，换算成 `y` 百分比写回设置，避免滑条一拖面板就跳到别处。 */
export function popupHeightDraft(
  kind: string,
  width: number,
  height: number,
  settings: PopupPreviewSettings | null | undefined,
  maxHeight: unknown,
): PopupPreviewSettings {
  const basePlacement = popupPreviewPlacement(kind, width, height, settings, {
      showHeightLimit: true,
    }),
    draftSettings: PopupPreviewSettings = {
      ...settings,
      maxHeight: typeof maxHeight === 'number' ? maxHeight : (settings?.maxHeight ?? 75),
    },
    nextPlacement = popupPreviewPlacement(kind, width, height, draftSettings, {
      showHeightLimit: true,
    }),
    availableHeight = height - nextPlacement.margin * 2 - nextPlacement.height,
    centeredTop = basePlacement.top + basePlacement.height / 2 - nextPlacement.height / 2
  return {
    ...draftSettings,
    y:
      availableHeight > 0
        ? Math.round(Math.max(0, Math.min(100, ((centeredTop - nextPlacement.margin) / availableHeight) * 100)) * 100) /
          100
        : 50,
  }
}
export function createPopupLayoutPreview(hostElement: any, getLayout: any, onClose: any) {
  const ownerDocument = hostElement.ownerDocument || document,
    createElement = (tag: any, className: any, text = '') => domElement(ownerDocument, tag, className, text),
    layerElement = createElement('div', 'i3d-popup-preview-layer'),
    previewElement = createElement('section', 'i3d-popup-preview')
  previewElement.setAttribute('aria-label', '弹窗布局预览')
  const headingElement = createElement('header', 'i3d-popup-preview-heading'),
    headingTextElement = createElement('strong', '', ''),
    closeButton = createElement('button', '', '×')
  ;(closeButton.type = 'button'),
    closeButton.setAttribute('aria-label', '关闭弹窗布局预览'),
    closeButton.addEventListener('pointerdown', (pointerEvent: any) => pointerEvent.stopPropagation()),
    closeButton.addEventListener('click', onClose),
    headingElement.append(headingTextElement, closeButton)
  const bodyElement = createElement('div', 'i3d-popup-preview-body')
  previewElement.append(headingElement, bodyElement),
    layerElement.append(previewElement),
    hostElement.append(layerElement)
  let currentKind = 'general',
    currentSettings: PopupPreviewSettings = {},
    currentOptions: PopupPreviewOptions = { showHeightLimit: true },
    isEditing = false,
    onEditingPlacementChange: ((placement: { x: number; y: number }, final: boolean) => void) | null = null
  let activeDrag: {
    pointerId: number | undefined
    startClientX: number
    startClientY: number
    startLeft: number
    startTop: number
    scaleX: number
    scaleY: number
    logicalWidth: number
    logicalHeight: number
    placement: PopupPreviewPlacement
    lastLeft: number
    lastTop: number
    moved: boolean
    captureElement: Element | null
  } | null = null
  /** 布局预览的面板底色按 `--i3d-panel-opacity` 画（runtime.css 的 `.i3d-popup-preview` 与stage.css 的真面板同一枚变量）。 */
  const applyPopupOpacity = () => {
    const opacityPercent = Number.isFinite(currentSettings?.opacity)
      ? Math.max(0, Math.min(100, Number(currentSettings.opacity)))
      : 74
    previewElement.style.setProperty('--i3d-panel-opacity', String(opacityPercent / 100))
  }
  /** 把弹窗画在给定的逻辑左上角（拖动途中用未取整的 left / top，松手后回到设置值）。 */
  const applyPreviewGeometry = (
    placement: PopupPreviewPlacement,
    logicalWidth: number,
    logicalHeight: number,
    left: number,
    top: number,
  ) => {
    const scaleX = hostElement.clientWidth / logicalWidth,
      scaleY = hostElement.clientHeight / logicalHeight
    Object.assign(previewElement.style, {
      width: placement.panelWidth + 'px',
      height: Math.min(placement.panelHeight, placement.maxHeight) + 'px',
      left: left * scaleX + 'px',
      top: top * scaleY + 'px',
      transform: 'scale(' + placement.scale * scaleX + ',' + placement.scale * scaleY + ')',
    })
  }
  const resize = () => {
    if (!currentKind) return
    const layout = getLayout() || {},
      logicalWidth = layout.width || hostElement.clientWidth,
      logicalHeight = layout.height || hostElement.clientHeight
    if (!(logicalWidth > 0 && logicalHeight > 0)) return
    const placement = popupPreviewPlacement(currentKind, logicalWidth, logicalHeight, currentSettings, currentOptions)
    applyPreviewGeometry(placement, logicalWidth, logicalHeight, placement.left, placement.top)
    // 显示高度上限时，标题直接写出百分比，滑条调到哪一眼可见。
    headingTextElement.textContent =
      currentOptions.showHeightLimit !== false
        ? '最大高度 ' + (currentSettings?.custom === false ? 75 : (currentSettings?.maxHeight ?? 75)) + '%'
        : currentKind === 'camera'
          ? '摄像头弹窗'
          : '通用弹窗'
  }
  const stopDragListeners = () => {
    ownerDocument.removeEventListener('pointermove', handlePointerMove, true)
    ownerDocument.removeEventListener('pointerup', handlePointerUp, true)
    ownerDocument.removeEventListener('pointercancel', handlePointerCancel, true)
  }
  const finishDrag = (cancelled: boolean) => {
    const drag = activeDrag
    if (!drag) return
    activeDrag = null
    stopDragListeners()
    previewElement.classList.remove('is-dragging')
    if (drag.captureElement?.releasePointerCapture && drag.pointerId !== undefined) {
      try {
        drag.captureElement.releasePointerCapture(drag.pointerId)
      } catch {
        // 指针捕获可能已由浏览器自动释放。
      }
    }
    if (!drag.moved || cancelled) {
      resize()
      return
    }
    const availableWidth = Math.max(0, drag.logicalWidth - drag.placement.margin * 2 - drag.placement.width),
      availableHeight = Math.max(0, drag.logicalHeight - drag.placement.margin * 2 - drag.placement.height),
      nextX =
        availableWidth > 0
          ? Math.round(Math.max(0, Math.min(100, ((drag.lastLeft - drag.placement.margin) / availableWidth) * 100)))
          : 0,
      nextY =
        availableHeight > 0
          ? Math.round(Math.max(0, Math.min(100, ((drag.lastTop - drag.placement.margin) / availableHeight) * 100)))
          : 0
    currentSettings = {
      ...currentSettings,
      x: nextX,
      y: nextY,
      custom: true,
    }
    resize()
    onEditingPlacementChange?.({ x: nextX, y: nextY }, true)
  }
  function handlePointerMove(pointerEvent: PointerEvent) {
    const drag = activeDrag
    if (!drag || (drag.pointerId !== undefined && pointerEvent.pointerId !== drag.pointerId)) return
    const deltaX = (pointerEvent.clientX - drag.startClientX) / drag.scaleX,
      deltaY = (pointerEvent.clientY - drag.startClientY) / drag.scaleY
    if (!drag.moved && Math.abs(deltaX) < 1.5 && Math.abs(deltaY) < 1.5) return
    pointerEvent.preventDefault()
    drag.moved = true
    const maxLeft = Math.max(drag.placement.margin, drag.logicalWidth - drag.placement.margin - drag.placement.width),
      maxTop = Math.max(drag.placement.margin, drag.logicalHeight - drag.placement.margin - drag.placement.height)
    drag.lastLeft = Math.max(drag.placement.margin, Math.min(maxLeft, drag.startLeft + deltaX))
    drag.lastTop = Math.max(drag.placement.margin, Math.min(maxTop, drag.startTop + deltaY))
    applyPreviewGeometry(drag.placement, drag.logicalWidth, drag.logicalHeight, drag.lastLeft, drag.lastTop)
  }
  function handlePointerUp(pointerEvent: PointerEvent) {
    const drag = activeDrag
    if (!drag || (drag.pointerId !== undefined && pointerEvent.pointerId !== drag.pointerId)) return
    finishDrag(false)
  }
  function handlePointerCancel(pointerEvent: PointerEvent) {
    const drag = activeDrag
    if (!drag || (drag.pointerId !== undefined && pointerEvent.pointerId !== drag.pointerId)) return
    finishDrag(true)
  }
  const onPreviewPointerDown = (pointerEvent: PointerEvent) => {
    if (!isEditing) return
    if (pointerEvent.pointerType === 'mouse' && pointerEvent.button !== 0) return
    const eventTarget = pointerEvent.target as Element | null
    if (eventTarget?.closest?.('button')) return
    const layout = getLayout() || {},
      logicalWidth = layout.width || hostElement.clientWidth,
      logicalHeight = layout.height || hostElement.clientHeight
    if (!(logicalWidth > 0 && logicalHeight > 0)) return
    const placement = popupPreviewPlacement(currentKind, logicalWidth, logicalHeight, currentSettings, currentOptions),
      scaleX = hostElement.clientWidth / logicalWidth,
      scaleY = hostElement.clientHeight / logicalHeight
    if (!(scaleX > 0 && scaleY > 0)) return
    pointerEvent.preventDefault()
    pointerEvent.stopPropagation()
    activeDrag = {
      pointerId: pointerEvent.pointerId,
      startClientX: pointerEvent.clientX,
      startClientY: pointerEvent.clientY,
      startLeft: placement.left,
      startTop: placement.top,
      scaleX: scaleX,
      scaleY: scaleY,
      logicalWidth: logicalWidth,
      logicalHeight: logicalHeight,
      placement: placement,
      lastLeft: placement.left,
      lastTop: placement.top,
      moved: false,
      captureElement: previewElement,
    }
    previewElement.classList.add('is-dragging')
    if (previewElement.setPointerCapture && pointerEvent.pointerId !== undefined) {
      try {
        previewElement.setPointerCapture(pointerEvent.pointerId)
      } catch {
        // 某些环境不支持指针捕获；document 上的捕获监听仍能收到移动。
      }
    }
    ownerDocument.addEventListener('pointermove', handlePointerMove, true)
    ownerDocument.addEventListener('pointerup', handlePointerUp, true)
    ownerDocument.addEventListener('pointercancel', handlePointerCancel, true)
  }
  previewElement.addEventListener('pointerdown', onPreviewPointerDown)
  return {
    /** 进入 / 退出「在画布上拖拽调整」：开启时预览面板可直接拖动，松手回调新百分比。 */
    setEditing(
      nextEditing: boolean,
      onPlacementChange?: (placement: { x: number; y: number }, final: boolean) => void,
    ) {
      isEditing = nextEditing === true
      onEditingPlacementChange = typeof onPlacementChange === 'function' ? onPlacementChange : null
      previewElement.classList.toggle('is-editing', isEditing)
      if (!isEditing) finishDrag(true)
    },
    update(nextKind: string, nextSettings: PopupPreviewSettings, nextOptions: PopupPreviewOptions = currentOptions) {
      if (nextKind !== currentKind) {
        if (
          ((headingTextElement.textContent = nextKind === 'camera' ? '摄像头 · 布局预览' : '通用弹窗 · 布局预览'),
          (previewElement.dataset.kind = nextKind),
          bodyElement.replaceChildren(),
          nextKind === 'camera')
        )
          bodyElement.append(createElement('div', 'i3d-popup-preview-video', '16:9 画面示例'))
        else {
          const actionsElement = createElement('div', 'i3d-popup-preview-actions')
          actionsElement.append(
            ...['关闭', '暂停', '打开'].map((actionLabel) => createElement('span', '', actionLabel)),
          ),
            bodyElement.append(
              createElement('p', 'i3d-popup-preview-name', '窗帘控制示例 · 50%'),
              createElement('div', 'i3d-popup-preview-track'),
              actionsElement,
            )
        }
      }
      ;(currentKind = nextKind),
        (currentSettings = {
          ...nextSettings,
        }),
        (currentOptions = {
          ...nextOptions,
        }),
        applyPopupOpacity(),
        resize()
    },
    /** 只刷新不透明度（滑条拖动时用）：不动布局，也不需要调用方知道当前预览的是哪个预设。 */
    setOpacity(nextOpacity: number) {
      ;(currentSettings = {
        ...(currentSettings || {}),
        opacity: nextOpacity,
      }),
        applyPopupOpacity()
    },
    resize: resize,
    dispose() {
      finishDrag(true)
      previewElement.removeEventListener('pointerdown', onPreviewPointerDown)
      layerElement.remove()
    },
  }
}
function mountFocusPopupPreview(
  popupHostElement: HTMLElement,
  panelDocument: DashboardFontDocument,
  isLayoutEditing = false,
) {
  const popupOwnerDocument = popupHostElement.ownerDocument || document,
    previewRootElement = popupOwnerDocument.createElement('div')
  ;(previewRootElement.className = 'i3d-focus-popup-preview'),
    (previewRootElement.inert = !isLayoutEditing),
    isLayoutEditing && previewRootElement.classList.add('is-card-editor')
  // 预览渲染器不走 render，仪表盘字体在外层容器上单独挂。
  const previewFonts = createDashboardFonts(previewRootElement)
  previewFonts.apply(panelDocument?.theme?.fonts)
  const stylesheetLink = popupOwnerDocument.createElement('link')
  ;(stylesheetLink.rel = 'stylesheet'), (stylesheetLink.href = versionedAssetUrl('/static/renderer/renderer.css'))
  const rendererHostElement = popupOwnerDocument.createElement('div')
  ;(rendererHostElement.className = 'i3d-focus-popup-host'),
    previewRootElement.append(stylesheetLink, rendererHostElement),
    popupHostElement.append(previewRootElement)
  return { previewRootElement, rendererHostElement, previewFonts }
}

export function createFocusDevicePopup(
  popupHostElement: any,
  {
    kind: popupKind,
    item: item,
    extras: extrasController,
    layoutEditing: initialLayoutEditing,
    getLayout: getPresentationLayout,
    getSettings: getSettings,
    getStates: getStates,
    panelDocument: panelDocument,
    onPopupPositionChange: onPopupPositionChange,
  }: any,
) {
  let isLayoutEditing = initialLayoutEditing === true && typeof onPopupPositionChange === 'function'
  const { previewRootElement, rendererHostElement, previewFonts } = mountFocusPopupPreview(
    popupHostElement,
    panelDocument,
    isLayoutEditing,
  )
  let isDisposed = false,
    renderer: any,
    panelHandle: any
  const getPopupLayout = () => getSettings()?.[popupKind === 'camera' ? 'camera' : 'general'],
    resizePreview = () => panelHandle?.updateLayout?.()
  return {
    /** 配置预览里的「在画布上拖拽调整」：只切换聚焦弹窗的拖拽态，不重建弹窗。 */
    setLayoutEditing(nextEditing: boolean) {
      const enabled = nextEditing === true
      if (enabled === isLayoutEditing) return
      isLayoutEditing = enabled
      previewRootElement.classList.toggle('is-card-editor', enabled)
      previewRootElement.inert = !enabled
      if (enabled)
        renderer?.detailsDialog
          ?.querySelectorAll?.(
            '.hb-camera-preview-stage,.hb-camera-preview-heading,.hb-entity-details-heading,.hb-vacuum-details-layout,.hb-related-entity-extensions',
          )
          ?.forEach?.((inertNode: HTMLElement) => {
            inertNode.inert = true
          })
      resizePreview()
    },
    ready: import('@/studio/panel-renderer/renderer').then(({ PanelRenderer: PanelRenderer }) => {
      if (isDisposed) return
      ;(renderer = new PanelRenderer(rendererHostElement, {
        editable: true,
      })),
        (renderer.document = panelDocument)
      const createInteraction3dOptions = (extraOptions: Record<string, any> = {}) => ({
          extrasHost: extrasController?.host,
          root: rendererHostElement,
          getPresentationLayout: getPresentationLayout,
          getPopupLayout: getPopupLayout,
          popupOpacity: getSettings()?.opacity ?? 74,
          get popupLayoutEditing() {
            return isLayoutEditing === true && typeof onPopupPositionChange === 'function'
          },
          onPopupPositionChange: onPopupPositionChange,
          ...extraOptions,
        }),
        previewItem = {
          ...item,
          entityId: item.entityId || popupKind + '.layout_preview',
        }
      popupKind === 'camera'
        ? (renderer.showCameraPreview(
            {
              id: previewItem.id,
              properties: {
                label: previewItem.label,
              },
              bindings: {
                entity: {
                  entityId: previewItem.entityId,
                },
              },
            },
            {
              preview: true,
              interaction3d: createInteraction3dOptions(),
            },
          ),
          (panelHandle = {
            updateLayout: () => renderer.detailsDialog?.resizeInteraction3d?.(),
            close: () => renderer.detailsDialog?.close(),
          }))
        : (panelHandle = renderer.openInteraction3dVacuumDetails(
            previewItem,
            () => {},
            createInteraction3dOptions({
              states: getStates(),
            }),
          )),
        isLayoutEditing &&
          (
            renderer.detailsDialog?.querySelectorAll?.(
              '.hb-camera-preview-stage,.hb-camera-preview-heading,.hb-entity-details-heading,.hb-vacuum-details-layout,.hb-related-entity-extensions',
            ) || []
          ).forEach((inertNode: HTMLElement) => {
            inertNode.inert = true
          }),
        resizePreview()
    }),
    resize: resizePreview,
    refreshExtras: () => {
      extrasController?.update?.()
      resizePreview()
    },
    updateStates: () => {
      extrasController?.update?.()
      panelHandle?.updateStates?.(getStates())
    },
    dispose() {
      ;(isDisposed = true),
        extrasController?.dispose?.(),
        panelHandle?.close(),
        renderer?.destroy(),
        previewFonts.dispose(),
        previewRootElement.remove()
    },
  }
}
