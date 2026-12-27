/** 弹窗「附加功能」宿主（上游 `popup-extras.js`）。把 `createPurifierExtras` 装进弹窗里的 `.i3d-popup-extras.i3d-climate-panel`，负责按实体跟踪在途请求（`press` 服务 / `scene` 域），避免连点重复下发；其余排序、缩放、渲染仍由 `createPurifierExtras` 完成。 */
import { createPurifierExtras, popupCatalogContext, type ExtraPendingEntry } from '../devices/climate/climate-extras'
import './panels'
import { normalizeSceneStyle } from '@/studio/shared/scene-styles'
import { createPopupFeedback } from '@/studio/shared/util/popup-feedback'

export { popupCatalogContext }

export interface PopupExtrasOptions {
  host: HTMLElement
  /** `true` 时把宿主标成舞台容器（摄像头/扫地机的附加卡片宿主）。 */
  parentStage?: boolean
  onControl: (command: Record<string, any>, item: Record<string, any>) => Promise<any>
  onLayout?: (item: Record<string, any>, layout: unknown) => void
  /** 配置预览编辑态下右键删除附加卡片。 */
  onRemove?: (item: Record<string, any>, entityId: string) => unknown
  scrollContainer?: HTMLElement | null
  /** 附加卡片在途状态变化回调（电视/音箱宿主据此驱动角标 busy）。 */
  onPendingChange?: (snapshot: Record<string, ExtraPendingEntry>) => void
}

export interface PopupExtrasViewModel {
  item: Record<string, any> | null
  states?: unknown
  editing?: boolean
  theme?: string
  numberFormats?: Record<string, number>
  [key: string]: unknown
}

export function createPopupExtras({
  host: hostElement,
  parentStage = false,
  onControl,
  onLayout,
  onRemove,
  scrollContainer = null,
  onPendingChange,
}: PopupExtrasOptions) {
  const doc = hostElement.ownerDocument || globalThis.document,
    rootElement = doc.createElement('div'),
    groupsElement = doc.createElement('div')
  rootElement.className = 'i3d-popup-extras i3d-climate-panel'
  if (parentStage) hostElement.classList.add('interaction3d-stage')
  groupsElement.className = 'i3d-climate-groups i3d-extra-grid'
  rootElement.append(groupsElement)
  hostElement.append(rootElement)
  const feedbackSlot = createPopupFeedback({ element: rootElement })
  let viewModel: PopupExtrasViewModel | null = null,
    isDisposed = false
  const busyEntityIds = new Set<string>()
  const extras = createPurifierExtras({
    element: groupsElement,
    feedbackSlot,
    scrollContainer,
    onPendingChange: (snapshot: Record<string, ExtraPendingEntry>) => onPendingChange?.(snapshot),
    actionBusy: (control: { entityId?: string }) => busyEntityIds.has(String(control.entityId || '')),
    onLayout(layoutItem: Record<string, any>, layout: unknown) {
      if (!isDisposed && viewModel?.editing) onLayout?.(layoutItem, layout)
    },
    onRemove(entityId: string) {
      if (isDisposed || !viewModel?.editing || !viewModel.item) return
      onRemove?.(viewModel.item, entityId)
    },
    async onControl(control: Record<string, any>) {
      const { item, editing } = viewModel || {}
      if (
        isDisposed ||
        editing ||
        !item ||
        !item.extraControls?.some((entry: any) => entry.entityId === control.entityId)
      )
        throw new Error('附加功能不可用，请重新打开弹窗。')
      const tracksBusy = control.service === 'press' || control.domain === 'scene'
      if (tracksBusy && busyEntityIds.has(control.entityId)) return undefined
      if (tracksBusy) busyEntityIds.add(control.entityId)
      try {
        return await onControl({ ...control, deviceKind: `${item.deviceKind}-extra` }, item)
      } finally {
        if (tracksBusy) {
          busyEntityIds.delete(control.entityId)
          if (!isDisposed) extras.refreshActions()
        }
      }
    },
  })
  return {
    root: rootElement,
    getPendingSnapshot: () => extras.getPendingSnapshot(),
    update(nextViewModel: PopupExtrasViewModel) {
      if (isDisposed) return
      const catalogViewModel = {
        ...nextViewModel,
        catalogContext: popupCatalogContext(nextViewModel),
      }
      viewModel = catalogViewModel
      if (parentStage) hostElement.dataset.sceneStyle = normalizeSceneStyle(nextViewModel.theme)
      extras.update(catalogViewModel)
    },
    dispose() {
      if (isDisposed) return
      isDisposed = true
      extras.dispose()
      feedbackSlot.dispose()
      rootElement.remove()
    },
  }
}
