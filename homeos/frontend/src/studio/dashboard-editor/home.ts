import { EditorContext } from './home/editor-context'
import type { UserImageUploader } from '../shared/user-image-upload'
import {
  EDITOR_PICKER_PAGE_SIZES as EDITOR_PICKER_PAGE_SIZES2,
  editorEntityPickerInitialPage as editorEntityPickerInitialPage2,
  editorEntityPickerPage as editorEntityPickerPage2,
} from '@/studio/shared/picker/editor-picker-pagination'
import {
  applyCollectionLayerOrder as applyCollectionLayerOrder2,
  applyEditorZoomCss,
  canGroupComponents as canGroupComponents2,
  clampNumber as clampNumber2,
  clone as clone2,
  componentBounds as componentBounds2,
  componentLabel as componentLabel2,
  computeAlignedPositions,
  documentSignature as documentSignature2,
  duplicateComponent,
  ensureSharedComponentReference as ensureSharedComponentReference2,
  findCustomPopup as findCustomPopup2,
  greatestCommonDivisor as greatestCommonDivisor2,
  groupNameForCollection as groupNameForCollection2,
  hsvToRgb255 as hsvToRgb2,
  newId as newId2,
  normalizedHexColor as normalizedHexColor2,
  popupModuleEntityRecommended as popupModuleEntityRecommended2,
  recordRecoverySaveAttempt as recordRecoverySaveAttempt2,
  recoveryStorageKey as recoveryStorageKey2,
  rememberEditorProject as rememberEditorProject2,
  resolveUnsavedRecovery as resolveUnsavedRecovery2,
  restoredEditorProject as restoredEditorProject2,
  rgbToHex as rgbToHex2,
  rgbToHsv as rgbToHsv2,
  roundField as roundField2,
  syncSharedComponentReferenceOrder as syncSharedComponentReferenceOrder2,
} from './editor'
import type { AlignMode } from './editor'
import {
  componentDirectLocation as componentDirectLocation2,
  findComponent as findComponent2,
  findComponentLocation as findComponentLocation2,
} from './component-tree'
import {
  applyPercentageBarChange as applyPercentageBarChange2,
  percentageBarDefaults as percentageBarDefaults2,
} from '../shared/percentage-bar-model'
import {
  createNavigationStyleApplyOption,
  renderNavigationStyleApplyTargets as runVariantLowerCore,
} from './editor-tools'
import { confirmAction } from '../shared/ui'
import { TOGGLE_ENTITY_DOMAINS as TOGGLE_ENTITY_DOMAINS2 } from '../shared/action-rules'
import { updateRelatedPopup } from './home-related-popup'
import { positionFloatingMenu } from '../shared/util/editor-floating-layout'
import { domElement } from '@/studio/shared/util/dom'
import {
  applyAutoDiagramCameraState,
  autoDiagramCameraSignature,
  normalizeAutoDiagramCamera,
} from './home/lifecycle-auto-diagram-camera'
import {
  IconButtonInspectorContext,
  syncIconButtonInspector as syncIconButtonInspectorExternal,
} from './inspectors/home/icon-button-inspector'
import {
  NavigationInspectorContext,
  syncNavigationInspector as syncNavigationInspectorExternal,
} from './inspectors/home/navigation-inspector'
import {
  LineChartInspectorContext,
  syncLineChartInspector as syncLineChartInspectorExternal,
} from './inspectors/home/line-chart-inspector'
import {
  AirConditionerInspectorContext,
  syncAirConditionerInspector as syncAirConditionerInspectorExternal,
} from './inspectors/home/air-conditioner-inspector'
import { createScenePopupEditor } from './editor-tools'
import { scenePopupEnabled } from '../panel-renderer/scene-popup-model'
import { openScenePopupEntityPicker, openScenePopupIconPicker } from './home/entity'
import { requestJson as requestJsonCore } from './editor-tools'
import { formatLastSeen as formatLastSeenCore } from './editor-tools'
import { hexToRgbOrBlack as hexToRgb2 } from '@/kernel/ui/color'
import {
  beginEditorCanvasWelcome,
  clearEditorCanvasWelcome as clearEditorCanvasWelcome2,
} from './home/editor-canvas-welcome'
import { syncProjectTemplateOptions } from './bindings'
import { navigateInShell } from '@/studio/platform/shell-navigation'
import { normalizeBaseLighting as normalizeBaseLighting2 } from '../authoring/loaders/normalization'
import {
  entryStateEntry,
  entryStateRef,
  navigationIconDraftDocumentConfig,
  navigationIconDraftDocumentValue,
  navigationIconOptionLabels,
  navigationIconOptionState,
  navigationPreviewClickComponentIdState,
  navigationVisibilityComponentValue,
  onNavigationStyleApplyConfirmButtonClickState,
  onNavigationStyleApplyConfirmButtonClickValue,
  onNavigationStyleApplyDialogCloseValue,
  styleComponentTypeConfig,
  styleComponentTypeState,
  styleComponentTypeValue,
  styleSourceComponentIdState,
} from './metadata/editor-navigation-style-metadata'
import { DEFAULT_PERSPECTIVE_CORNERS } from './metadata/editor-perspective-constants'
import {
  FLOW_LINE_FIELDS as FLOW_LINE_FIELDS2,
  normalizeFlowLine as normalizeFlowLine2,
} from '../shared/flow-line-model'
import { renderPagedPickerDialog } from './editor-tools'
import {
  iconTooltipElementValueCore,
  loadNavigationIconOptionsCore,
  positionTitleButtonIconMenuCore,
  stopHoverScrollCore,
} from './editor-tools'
import {
  applyTransformToInspectorCore,
  previewModeForIconCore,
  sharedReferenceIdCore,
  syncComponentActionControlsCore,
} from './inspectors/inspector-sync'
import { nudgeDeltaXCore } from './editor-tools'
import { lightStatisticsEntitySupport as lightStatisticsEntitySupport2 } from '@/studio/panel-renderer/controls/light-statistics-runtime'
import { PanelRenderer as PanelRenderer2 } from '../panel-renderer/panel-renderer'
import { patchEditorFacadeState } from '@/studio/engine/facades'
import { clearCoverMotorDirectionValueById } from './inspectors/home/cover-motor-inspector'
import {
  nasProfiles as nasProfiles2,
  reconcileNasDocument as reconcileNasDocument2,
} from '../bridge/catalog/nas-catalog'
import { guardInteraction3dChanges as guardInteraction3dChanges2 } from '../bridge/editor'
import { shellNotify } from '@/studio/platform/shell-chrome'
import { validateGo2rtcDocument } from '@/studio/platform/go2rtc-url'

/* 资源管理（文件夹/删除、弹窗模块、会话、颜色选择器） */

export interface AssetManagementDeps {
  editorCtx: EditorContext
  assetMatchesId: any
  canDeleteAssetFolder: any
  createAssetOptionButton: (...args: any[]) => HTMLElement
  createEditorEntityPickerOption: any
  createEditorPickerCurrentAsset: any
  createIconPickerOption: any
  deleteAssetDialogElement: any
  deleteAssetFolderCountElement: any
  deleteAssetFolderDialogElement: any
  deleteAssetFolderNameElement: any
  deleteAssetNameElement: any
  deletePopupDialogElement: any
  destroyDashboardPreview: any
  editorAssetMatcher: any
  editorAssetToolbar: any
  ensureEntitiesLoaded: any
  exportedAssetsInFolder: any
  findAssetById: any
  findReplaceableComponents: any
  formatLastSeen: any
  handleOperationError: any
  ibeAssetButtonElement: any
  ibeAssetMenuElement: any
  ibeAssetOptionsElement: any
  ibeAssetSearchElement: any
  ibeAssetUploadElement: any
  imageAssetButtonElement: any
  imageAssetLargePreviewImageElement: any
  imageAssetMenuElement: any
  imageAssetOptionsElement: any
  imageAssetSearchInputElement: any
  imageAssetUploadButtonElement: any
  leftFolderName: any
  mutateDocument: any
  mutationRecord: any
  navigationStyleApplyDialogElement: any
  navigationStyleApplyMessageElement: any
  navigationStyleApplyPropertiesElement: any
  navigationStyleApplySummaryElement: any
  navigationStyleApplyTargetHeadingElement: any
  navigationStyleApplyTargetScopeElement: any
  navigationStyleApplyTitleElement: any
  popupNameDialogElement: any
  popupNameDialogTitleElement: any
  popupNameFormElement: any
  positionEffectAssetMenu: any
  positionImageAssetMenu: any
  refreshAssetPickers: () => void
  reloadAssetCatalog: any
  removedComponent: any
  renderEffectAssetOptions: any
  renderImageAssetOptions: any
  requestJson: any
  runCopyBackup: any
  runCopyFirst: any
  runCopyLower: any
  runCopyTwin: any
  runMode: any
  runShadow: any
  runSnapshot: any
  runVariantLower: any
  saturationPointerMoveEventState: any
  scheduleAssetPreview: any
  selectableEntities: any
  selectedComponentIdsFromDom: any
  setComponentsRotation: any
  syncAssetFolderOptions: any
  userImageUploader: UserImageUploader
}

export function onPopupModuleClimateDeviceTypeClick(deps: AssetManagementDeps, climateDeviceTypeClickEvent: any) {
  const climateDeviceTypeClickEventState =
    climateDeviceTypeClickEvent === deps.imageAssetButtonElement
      ? 'image'
      : climateDeviceTypeClickEvent === deps.ibeAssetButtonElement
        ? 'ibe'
        : ''
  if (!climateDeviceTypeClickEventState) return false
  const isClimateDeviceTypeClickEvent = climateDeviceTypeClickEventState === 'image',
    climateDeviceTypeElementState = deps.removedComponent(),
    climateDeviceTypeElementValue = isClimateDeviceTypeClickEvent
      ? climateDeviceTypeElementState?.properties?.assetId || ''
      : climateDeviceTypeElementState?.properties?.effectAssetId || '',
    sn5 = deps.findAssetById(climateDeviceTypeElementValue)
  deps
    .reloadAssetCatalog({
      refreshInspector: false,
    })
    .then(() => {
      deps.editorCtx.popupBeingRenamedValue?.triggerButton === climateDeviceTypeClickEvent &&
        (deps.editorCtx.popupBeingRenamedValue.syncAssetToolbar?.(), deps.editorCtx.popupBeingRenamedValue.refresh())
    })
    .catch(deps.handleOperationError)
  const climateDeviceTypeElement = deps
    .editorAssetMatcher(climateDeviceTypeClickEventState)
    .findIndex((climateDeviceTypeElementConfig: any) =>
      deps.assetMatchesId(climateDeviceTypeElementConfig, climateDeviceTypeElementValue),
    )
  return (
    deps
      .runCopyBackup({
        kind: climateDeviceTypeClickEventState + '-asset',
        title: isClimateDeviceTypeClickEvent ? '选择控件图片' : '选择效果图片',
        subtitle: '我的图片与HomeOS素材 · 固定分页加载',
        searchPlaceholder: '搜索图片名称',
        triggerButton: climateDeviceTypeClickEvent,
        pageSize: EDITOR_PICKER_PAGE_SIZES2.asset,
        initialPage:
          climateDeviceTypeElement < 0 ? 1 : Math.floor(climateDeviceTypeElement / EDITOR_PICKER_PAGE_SIZES2.asset) + 1,
        selectedText: sn5?.name || climateDeviceTypeElementValue || '不使用图片',
        emptyText: '没有匹配的图片',
        itemClass: 'asset-grid',
        getPage({ query: onTargetChangeState, page: onTargetChange, pageSize: onPopupModuleFormSubmit }: any) {
          const vw2 = deps.editorAssetMatcher(climateDeviceTypeClickEventState, onTargetChangeState),
            popupModuleSubmitEventState = (onTargetChange - 1) * onPopupModuleFormSubmit
          return {
            items: vw2.slice(popupModuleSubmitEventState, popupModuleSubmitEventState + onPopupModuleFormSubmit),
            total: vw2.length,
          }
        },
        renderSelectedContent: () => [deps.createEditorPickerCurrentAsset(sn5)],
        renderSelectedActions: () => [
          deps.createEditorEntityPickerOption('不使用图片', !climateDeviceTypeElementValue),
        ],
        renderItem(popupModuleSubmitEvent: any) {
          const nm2 = deps.createAssetOptionButton(popupModuleSubmitEvent, climateDeviceTypeElementValue),
            popupModuleTargetPopupIdElement = nm2.matches?.('[data-asset-id]')
              ? nm2
              : nm2.querySelector<HTMLElement>('[data-asset-id]')
          return (
            popupModuleTargetPopupIdElement &&
              (popupModuleTargetPopupIdElement.dataset.editorPickerValue = popupModuleSubmitEvent.assetId),
            nm2
          )
        },
        buildToolbar: (popupModuleTargetPopupId: any) =>
          deps.editorAssetToolbar(climateDeviceTypeClickEventState, popupModuleTargetPopupId),
        onItemHover: (popupModuleTargetPopupIdState: any, popupModuleTargetPopupIdValue: any) =>
          deps.scheduleAssetPreview(
            deps.findAssetById(popupModuleTargetPopupIdState),
            popupModuleTargetPopupIdValue,
            deps.editorCtx.popupBeingRenamedValue?.dialog,
          ),
        onDelete: deps.runCopyFirst,
        onSelect: (popupModuleTypeState: any) =>
          deps.runCopyTwin(
            isClimateDeviceTypeClickEvent ? deps.imageAssetOptionsElement : deps.ibeAssetOptionsElement,
            'assetId',
            popupModuleTypeState,
          ),
      })
      ?.dialog.append(deps.imageAssetLargePreviewImageElement),
    true
  )
}

export function selectAssetFolder(deps: AssetManagementDeps, assetKind: any, folderKind: any) {
  const popupModuleType = folderKind === 'user' ? 'user' : 'builtin'
  assetKind === 'image'
    ? ((deps.editorCtx.imageAssetFolder = popupModuleType),
      (deps.imageAssetSearchInputElement.value = ''),
      deps.leftFolderName('image'),
      deps.syncAssetFolderOptions('image'),
      deps.editorCtx.popupBeingRenamedValue?.kind === 'image-asset'
        ? (deps.editorCtx.popupBeingRenamedValue.rebuildToolbar(),
          deps.editorCtx.popupBeingRenamedValue.refresh({
            resetPage: true,
          }))
        : (deps.renderImageAssetOptions(), deps.positionImageAssetMenu()))
    : ((deps.editorCtx.effectAssetFolder = popupModuleType),
      (deps.ibeAssetSearchElement.value = ''),
      deps.leftFolderName('ibe'),
      deps.syncAssetFolderOptions('ibe'),
      deps.editorCtx.popupBeingRenamedValue?.kind === 'ibe-asset'
        ? (deps.editorCtx.popupBeingRenamedValue.rebuildToolbar(),
          deps.editorCtx.popupBeingRenamedValue.refresh({
            resetPage: true,
          }))
        : (deps.renderEffectAssetOptions(), deps.positionEffectAssetMenu()))
}

export async function popupModuleTypeValue(
  deps: AssetManagementDeps,
  popupModuleTypeConfig: any,
  popupModuleTypeRef: any,
) {
  const popupModuleTypeEntry = [...(popupModuleTypeConfig || [])]
  if (!popupModuleTypeEntry.length) return
  const Rf2 = popupModuleTypeRef === 'image' ? deps.imageAssetUploadButtonElement : deps.ibeAssetUploadElement,
    uploadResult = await (async () => {
      Rf2.disabled = true
      try {
        return await deps.userImageUploader.upload(popupModuleTypeEntry, popupModuleTypeRef)
      } finally {
        Rf2.disabled = false
      }
    })()
  if (uploadResult.uploadedAssetIds.length) deps.runCopyLower(popupModuleTypeRef, 'user')
  uploadResult.errors.length && deps.handleOperationError(new Error(uploadResult.errors.join('\n')))
}

export async function requestDeleteUserAsset(deps: AssetManagementDeps, assetId: any) {
  const sn6 = deps.findAssetById(assetId)
  if (!sn6 || sn6.source !== 'user') return
  const popupModuleSubmitEntityIdHandler = (popupModuleSubmitEntityIdState: any) =>
    Array.isArray(popupModuleSubmitEntityIdState)
      ? popupModuleSubmitEntityIdState.some(popupModuleSubmitEntityIdHandler)
      : popupModuleSubmitEntityIdState && typeof popupModuleSubmitEntityIdState == 'object'
        ? Object.values(popupModuleSubmitEntityIdState).some(popupModuleSubmitEntityIdHandler)
        : popupModuleSubmitEntityIdState === sn6.assetId
  if (popupModuleSubmitEntityIdHandler(deps.editorCtx.activeProject?.document)) {
    deps.runShadow(),
      deps.handleOperationError(new Error('这张图片正在被当前仪表盘或弹窗使用，请先替换或移除后再删除。'))
    return
  }
  deps.runShadow()
  const confirmed = await confirmAction({
    title: '删除上传图片',
    message: '确认删除“' + sn6.name + '”？\n正在被仪表盘或弹窗使用的图片不能删除。',
    confirmLabel: '确认删除',
    cancelLabel: '取消',
    tone: 'danger',
  })
  if (!confirmed) return
  const replace5 = String(sn6.assetId || '').replace(/^user:/, '')
  if (!/^[0-9a-f]{32}$/.test(replace5)) return
  try {
    await deps.requestJson('/assets/user/' + replace5, { method: 'DELETE' })
    deps.editorCtx.pendingDeleteAssetId = null
    await deps.reloadAssetCatalog()
  } catch (caughtErrorIndex) {
    ;(caughtErrorIndex as { code?: string } | null)?.code === 'ASSET_IN_USE'
      ? deps.handleOperationError(new Error('这张图片仍被户型图绘制或仪表盘使用，请先移除引用后再删除。'))
      : deps.handleOperationError(caughtErrorIndex)
  }
}

export async function requestDeleteAssetFolder(deps: AssetManagementDeps, assetKind: string, folderName: string) {
  if (
    !deps.canDeleteAssetFolder(
      assetKind === 'image' ? deps.editorCtx.imageAssetFolder : deps.editorCtx.effectAssetFolder,
      folderName,
    )
  )
    return
  const hL2 = deps.exportedAssetsInFolder(folderName),
    popupModuleSubmitEntityId = 'studio3d:' + folderName + '/',
    popupModuleSubmitEntityIdCallback = (popupModuleSubmitEntityIdValue: any) =>
      Array.isArray(popupModuleSubmitEntityIdValue)
        ? popupModuleSubmitEntityIdValue.some(popupModuleSubmitEntityIdCallback)
        : popupModuleSubmitEntityIdValue && typeof popupModuleSubmitEntityIdValue == 'object'
          ? Object.values(popupModuleSubmitEntityIdValue).some(popupModuleSubmitEntityIdCallback)
          : typeof popupModuleSubmitEntityIdValue == 'string' &&
            popupModuleSubmitEntityIdValue.startsWith(popupModuleSubmitEntityId)
  if (popupModuleSubmitEntityIdCallback(deps.editorCtx.activeProject?.document)) {
    deps.handleOperationError(new Error('这个文件夹中的图片正在被当前仪表盘或弹窗使用，请先替换或移除后再删除。'))
    return
  }
  const confirmed = await confirmAction({
    title: '删除自动导图文件夹',
    message:
      '确认删除“' +
      folderName +
      '”？\n该文件夹中的 ' +
      hL2.length +
      ' 张导图会一起删除，且无法恢复。正在被仪表盘或弹窗使用时不会删除。',
    confirmLabel: '确认删除',
    cancelLabel: '取消',
    tone: 'danger',
  })
  if (!confirmed) return
  try {
    await deps.requestJson('/studio3d/exports', {
      method: 'DELETE',
      headers: { 'X-Export-Folder': encodeURIComponent(folderName) },
    })
    deps.editorCtx.pendingDeleteAssetFolder = null
    await deps.reloadAssetCatalog({ refreshInspector: false })
    deps.refreshAssetPickers()
  } catch (caughtErrorTotal) {
    ;(caughtErrorTotal as { code?: string } | null)?.code === 'STUDIO3D_EXPORT_IN_USE'
      ? deps.handleOperationError(
          new Error('这个文件夹中的图片仍被仪表盘、弹窗或户型图绘制使用，请先移除引用后再删除。'),
        )
      : deps.handleOperationError(caughtErrorTotal)
  }
}

export function refreshAssetPickers(deps: AssetManagementDeps) {
  deps.leftFolderName('image'),
    deps.leftFolderName('ibe'),
    deps.renderImageAssetOptions(deps.imageAssetSearchInputElement.value),
    deps.renderEffectAssetOptions(deps.ibeAssetSearchElement.value),
    (deps.editorCtx.popupBeingRenamedValue?.kind === 'image-asset' ||
      deps.editorCtx.popupBeingRenamedValue?.kind === 'ibe-asset') &&
      (deps.editorCtx.popupBeingRenamedValue.syncAssetToolbar?.(),
      deps.editorCtx.popupBeingRenamedValue.refresh({
        resetPage: true,
      })),
    deps.imageAssetMenuElement.hidden || deps.positionImageAssetMenu(),
    deps.ibeAssetMenuElement.hidden || deps.positionEffectAssetMenu()
}

export function scaleDraftDocument(deps: AssetManagementDeps, scaledPlacement: any) {
  deps.editorCtx.popupDialogMode = scaledPlacement
  const popupToDuplicateEntry = findCustomPopup2(deps.editorCtx.activeProject?.document, deps.editorCtx.selectedPopupId)
  ;(deps.popupNameDialogTitleElement.textContent = scaledPlacement === 'rename' ? '重命名组合弹窗' : '新建组合弹窗'),
    (deps.popupNameFormElement.elements.name.value =
      scaledPlacement === 'rename' ? popupToDuplicateEntry?.name || '' : '新建组合弹窗'),
    deps.popupNameDialogElement.showModal(),
    deps.popupNameFormElement.elements.name.select()
}

export function cancelDeletePopupDialog(deps: AssetManagementDeps) {
  deps.editorCtx.popupModuleDraft = null
  deps.deletePopupDialogElement?.close?.()
}

export async function onSessionsRevokeOthersConfirmButtonClick(
  deps: AssetManagementDeps,
  revokeOtherSessionsError: any,
  onSessionsRevokeCloseButtonClick: any,
  onSessionsRevokeCancelButtonClick: any,
  onSessionsRevokeConfirmButtonClick: any,
) {
  const Ie9 = deps.editorCtx.componentScopeState,
    onSessionsRevokeConfirmButtonClickState = deps.editorCtx.activeProject?.projectId,
    revokedSessionIdHandler = () =>
      deps.editorCtx.componentScopeState === Ie9 &&
      deps.editorCtx.activeProject?.projectId === onSessionsRevokeConfirmButtonClickState &&
      deps.editorCtx.selectedComponentId === onSessionsRevokeCloseButtonClick &&
      deps.removedComponent()?.properties?.controlMode === 'entity-sign'
  revokeOtherSessionsError.disabled = true
  try {
    if (
      (deps.editorCtx.isAreEntitiesLoaded || (await deps.ensureEntitiesLoaded()),
      !revokedSessionIdHandler() || !revokeOtherSessionsError.isConnected)
    )
      return
    const revokedSessionId = await deps.requestJson('/ha/numeric-sources')
    if (!revokedSessionIdHandler() || !revokeOtherSessionsError.isConnected) return
    const mappedItemByIdByName = new Map(
        deps.editorCtx.entities.map((revokeSessionError: any) => [revokeSessionError.entityId, revokeSessionError]),
      ),
      availableItemsValue = (revokedSessionId.items || []).map((onDisplayPairingCustomCodeTextInputInput: any) => ({
        ...(mappedItemByIdByName.get(onDisplayPairingCustomCodeTextInputInput.entityId) || {}),
        ...onDisplayPairingCustomCodeTextInputInput,
        name:
          (mappedItemByIdByName.get(onDisplayPairingCustomCodeTextInputInput.entityId) as any)?.name ||
          onDisplayPairingCustomCodeTextInputInput.name ||
          onDisplayPairingCustomCodeTextInputInput.entityId,
      }))
    deps.runCopyBackup({
      kind: 'entity',
      title: '选择流水线条数值实体',
      subtitle: '正数正向，负数反向，0 或不可用时只显示底线',
      searchPlaceholder: '搜索实体名称或 ID',
      triggerButton: revokeOtherSessionsError,
      pageSize: 20,
      selectedText: onSessionsRevokeCancelButtonClick || '未绑定',
      emptyText: '没有匹配的实体',
      itemClass: 'entity-list',
      getPage({
        query: onLogoutButtonClick,
        page: onGlobalColorPickerSaturationValuePointerdown,
        pageSize: saturationPointerDownEvent,
      }: any) {
        const split = String(onLogoutButtonClick || '')
            .toLowerCase()
            .trim()
            .split(/\s+/),
          filteredItemsText = availableItemsValue.filter((onGlobalColorPickerSaturationValuePointermove: any) =>
            split.every((saturationPointerMoveEvent) =>
              (
                deps.runMode(onGlobalColorPickerSaturationValuePointermove) +
                ' ' +
                onGlobalColorPickerSaturationValuePointermove.entityId
              )
                .toLowerCase()
                .includes(saturationPointerMoveEvent),
            ),
          )
        return {
          items: filteredItemsText.slice(
            (onGlobalColorPickerSaturationValuePointerdown - 1) * saturationPointerDownEvent,
            onGlobalColorPickerSaturationValuePointerdown * saturationPointerDownEvent,
          ),
          total: filteredItemsText.length,
        }
      },
      renderSelectedActions: () => [
        deps.createEditorEntityPickerOption('清除绑定', !onSessionsRevokeCancelButtonClick),
      ],
      renderItem: (onGlobalColorPickerSaturationValuePointerup: any) => {
        const qt2 = deps.createIconPickerOption(
          onGlobalColorPickerSaturationValuePointerup,
          onSessionsRevokeCancelButtonClick,
        )
        return (
          onGlobalColorPickerSaturationValuePointerup.unavailable &&
            qt2.querySelector('.inspector-entity-name')!.prepend('暂不可用 · '),
          qt2
        )
      },
      onSelect: (saturationPointerUpEvent: any) => {
        if (revokedSessionIdHandler()) return onSessionsRevokeConfirmButtonClick(saturationPointerUpEvent)
      },
    })
  } catch (onGlobalColorPickerHueRangeInputInput: any) {
    revokedSessionIdHandler() &&
      revokeOtherSessionsError.isConnected &&
      deps.handleOperationError(onGlobalColorPickerHueRangeInputInput)
  } finally {
    revokeOtherSessionsError.disabled = false
  }
}

export function onGlobalColorPickerHexTextInputInput(deps: AssetManagementDeps, component: any) {
  const hexColorInputValue = component?.id
  return {
    document: deps.editorCtx.activeProject?.document,
    entities: deps.editorCtx.entities,
    entityName: deps.runSnapshot,
    enhance: (onSessionsRevokeCloseButtonClickState: any) => {
      deps.selectableEntities(onSessionsRevokeCloseButtonClickState),
        deps.destroyDashboardPreview(onSessionsRevokeCloseButtonClickState),
        deps.formatLastSeen(onSessionsRevokeCloseButtonClickState)
    },
    change: (onSessionsRevokeCancelButtonClickState: any) => {
      const il4 =
        onSessionsRevokeCancelButtonClickState.geometry === 'rotation' ? deps.selectedComponentIdsFromDom() : []
      return deps.mutateDocument((onSessionsRevokeConfirmButtonClickValue: any) => {
        const revokedSessionIdState = findComponent2(
          onSessionsRevokeConfirmButtonClickValue,
          hexColorInputValue,
        )?.component
        revokedSessionIdState?.type === 'percentage-bar' &&
          (onSessionsRevokeCancelButtonClickState.geometry === 'rotation' && il4.length > 1
            ? deps.setComponentsRotation(
                onSessionsRevokeConfirmButtonClickValue,
                hexColorInputValue,
                onSessionsRevokeCancelButtonClickState.value,
                il4,
              )
            : applyPercentageBarChange2(
                revokedSessionIdState,
                onSessionsRevokeCancelButtonClickState,
                onSessionsRevokeConfirmButtonClickValue.canvas,
              ))
      })
    },
    canApplyStyle: component?.type === 'percentage-bar' && deps.findReplaceableComponents(component).length > 0,
    applyStyle: deps.mutationRecord,
    previewProperty: (onGlobalColorPickerHexTextInputChangeState: any, onGlobalColorPickerHexTextInputChange: any) => {
      const hexColorChangeInput = clone2(component)
      applyPercentageBarChange2(
        hexColorChangeInput,
        {
          property: onGlobalColorPickerHexTextInputChangeState,
          value: onGlobalColorPickerHexTextInputChange,
        },
        deps.editorCtx.activeProject.document.canvas,
      ),
        deps.editorCtx.editorRenderer?.previewComponentTransform(hexColorInputValue, hexColorChangeInput.position),
        deps.editorCtx.editorRenderer?.previewComponentProperties(hexColorInputValue, hexColorChangeInput.properties)
    },
    previewGeometry: (onDisplayPairingCustomCodeTextInputInputState: any, onLogoutButtonClickState: any) => {
      const canvas = deps.editorCtx.activeProject.document.canvas,
        position = component.position
      if (onDisplayPairingCustomCodeTextInputInputState === 'rotation' && deps.selectedComponentIdsFromDom().length > 1)
        return
      const hexColorChangeInputState =
        onDisplayPairingCustomCodeTextInputInputState === 'left'
          ? {
              x: (canvas.width * onLogoutButtonClickState) / 100 - position.width / 2,
            }
          : onDisplayPairingCustomCodeTextInputInputState === 'top'
            ? {
                y: (canvas.height * onLogoutButtonClickState) / 100 - position.height / 2,
              }
            : onDisplayPairingCustomCodeTextInputInputState === 'scale'
              ? {
                  scale: onLogoutButtonClickState / 100,
                }
              : {
                  rotation: onLogoutButtonClickState,
                }
      deps.editorCtx.editorRenderer?.previewComponentTransform(hexColorInputValue, hexColorChangeInputState)
    },
    pickEntity: (
      onGlobalColorPickerSaturationValuePointerdownState: any,
      saturationPointerDownEventState: any,
      onGlobalColorPickerSaturationValuePointermoveState: any,
    ) =>
      deps.saturationPointerMoveEventState(
        onGlobalColorPickerSaturationValuePointerdownState,
        hexColorInputValue,
        saturationPointerDownEventState,
        onGlobalColorPickerSaturationValuePointermoveState,
      ),
  }
}

export async function saturationPointerMoveEventState(
  deps: AssetManagementDeps,
  colorChannelInput: any,
  onGlobalColorPickerCopyButtonClick: any,
  copyColorError: any,
  onGlobalColorPickerPasteButtonClick: any,
) {
  const clipboardRawText = deps.editorCtx.componentScopeState,
    clipboardRawTextState = deps.editorCtx.activeProject?.projectId,
    clipboardHexColor = () =>
      deps.editorCtx.componentScopeState === clipboardRawText &&
      deps.editorCtx.activeProject?.projectId === clipboardRawTextState &&
      deps.editorCtx.selectedComponentId === onGlobalColorPickerCopyButtonClick
  colorChannelInput.disabled = true
  const textContent = colorChannelInput.textContent
  colorChannelInput.textContent = '正在筛选百分比实体…'
  try {
    if (!deps.editorCtx.isAreEntitiesLoaded) {
      if ((await deps.ensureEntitiesLoaded(), !clipboardHexColor())) return
      colorChannelInput =
        document.querySelector('#percentage-bar-inspector button[aria-label="选择百分比实体"]') || colorChannelInput
    }
    const clipboardRawTextValue = await deps.requestJson('/ha/percentage-sources')
    if (!clipboardHexColor() || !colorChannelInput.isConnected) return
    const mappedItemByIdByCode = new Map(
        deps.editorCtx.entities.map((pasteColorError: any) => [pasteColorError.entityId, pasteColorError]),
      ),
      availableItemsConfig = (clipboardRawTextValue.items || []).map((pickerGuardClickEvent: any) => ({
        ...pickerGuardClickEvent,
        name:
          // 只印名字：实体未进目录时给占位文案，不把实体 ID 当下拉标题。
          deps.runSnapshot(mappedItemByIdByCode.get(pickerGuardClickEvent.entityId)) || '未命名实体',
      }))
    deps.runCopyBackup({
      kind: 'entity',
      title: '选择百分比实体',
      subtitle: '百分比状态、窗帘开合度、风扇百分比与湿度属性',
      searchPlaceholder: '搜索实体名称或 ID',
      triggerButton: colorChannelInput,
      pageSize: 20,
      selectedText: copyColorError.entityId
        ? '' + copyColorError.entityId + (copyColorError.attribute ? ' · ' + copyColorError.attribute : '')
        : '未绑定',
      emptyText: '没有匹配的百分比实体',
      itemClass: 'entity-list',
      getPage({
        query: onGlobalColorPickerCopyButtonClickState,
        page: copyColorErrorState,
        pageSize: onGlobalColorPickerPasteButtonClickState,
      }: any) {
        const split2 = String(onGlobalColorPickerCopyButtonClickState || '')
            .toLowerCase()
            .trim()
            .split(/\s+/),
          filteredItemsCount = availableItemsConfig.filter((filteredItemsIndex: any) =>
            split2.every((pickerGuardClickEventState) =>
              (filteredItemsIndex.name + ' ' + filteredItemsIndex.entityId + ' ' + filteredItemsIndex.sourceLabel)
                .toLowerCase()
                .includes(pickerGuardClickEventState),
            ),
          )
        return {
          items: filteredItemsCount.slice(
            (copyColorErrorState - 1) * onGlobalColorPickerPasteButtonClickState,
            copyColorErrorState * onGlobalColorPickerPasteButtonClickState,
          ),
          total: filteredItemsCount.length,
        }
      },
      renderSelectedActions: () => [deps.createEditorEntityPickerOption('清除绑定', !copyColorError.entityId)],
      renderItem(documentPointerDownCaptureEvent: any) {
        const closeEventState = mappedItemByIdByCode.get(documentPointerDownCaptureEvent.entityId) || {
            entityId: documentPointerDownCaptureEvent.entityId,
            name: documentPointerDownCaptureEvent.name,
          },
          qt3 = deps.createIconPickerOption(
            closeEventState,
            copyColorError.entityId === documentPointerDownCaptureEvent.entityId &&
              copyColorError.attribute === documentPointerDownCaptureEvent.attribute
              ? documentPointerDownCaptureEvent.entityId
              : '',
          )
        return (
          (qt3.dataset.editorPickerValue = JSON.stringify([
            documentPointerDownCaptureEvent.entityId,
            documentPointerDownCaptureEvent.attribute,
          ])),
          (qt3.querySelector('.inspector-entity-name')!.textContent +=
            ' · ' + documentPointerDownCaptureEvent.sourceLabel),
          qt3
        )
      },
      onSelect(closeEvent: any) {
        if (!clipboardHexColor()) return
        const [closeEventValue, mutationRecordsState] = closeEvent ? JSON.parse(closeEvent) : ['', '']
        onGlobalColorPickerPasteButtonClick({
          entityId: closeEventValue,
          attribute: mutationRecordsState,
        })
      },
    })
  } catch (mutationRecords: any) {
    deps.handleOperationError(mutationRecords)
  } finally {
    ;(colorChannelInput.disabled = false), (colorChannelInput.textContent = textContent)
  }
}

export function mutationRecord(deps: AssetManagementDeps) {
  const createdInstanceSlot = deps.removedComponent()
  if (createdInstanceSlot?.type !== 'percentage-bar') return
  const mutationRecordState = deps.findReplaceableComponents(createdInstanceSlot)
  if (!mutationRecordState.length) return
  const addedState = {
      variant: '柱体样式',
      orientation: '显示方向',
      thickness: '统一柱宽',
      length: '柱体长度',
      gap: '柱间距',
      valueOffsetX: '数值水平偏移',
      valueOffsetY: '数值垂直偏移',
      labelOffsetX: '备注水平偏移',
      labelOffsetY: '备注垂直偏移',
      valueSize: '数值字号',
      labelSize: '备注字号',
      radius: '柱顶圆角',
      fillOpacity: '填充浓度',
      precision: '小数位数',
      valueVisible: '显示数值',
      labelVisible: '显示备注',
      valueColor: '数值颜色',
      labelColor: '备注颜色',
    },
    addedComponentLabels = {
      gradient: '渐变柱',
      cursor: '内嵌游标柱',
      glass: '玻璃液柱',
      vertical: '纵向',
      horizontal: '横向',
      true: '显示',
      false: '隐藏',
    }
  ;(deps.navigationStyleApplyTitleElement.textContent = '应用百分比柱状图样式'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到百分比柱状图'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '选择要应用的样式与目标控件，每根柱子的实体、备注和颜色分别保留。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...Object.entries(addedState).map(([addedNode, onDocumentVisibilitychange]) => {
        const onDocumentVisibilitychangeState =
          createdInstanceSlot.properties?.[addedNode] ?? (percentageBarDefaults2 as any)[addedNode]
        return createNavigationStyleApplyOption({
          value: addedNode,
          label: onDocumentVisibilitychange,
          detail:
            (addedComponentLabels as any)[onDocumentVisibilitychangeState] || String(onDocumentVisibilitychangeState),
        })
      }),
    ),
    deps.runVariantLower(mutationRecordState, '百分比柱状图'),
    (deps.navigationStyleApplyMessageElement.hidden = true),
    (deps.editorCtx.appliedStyleRecord = {
      sourceId: createdInstanceSlot.id,
      type: 'percentage-bar',
    }),
    deps.navigationStyleApplyDialogElement.showModal()
}

/* 资源选择与预览（资源 URL/尺寸/菜单/大图预览、实体选择器配置） */

export interface AssetPickerDeps {
  editorCtx: EditorContext
  airConditionerEntityButtonElement: any
  airConditionerEntityMenuElement: any
  airConditionerEntityOptionsElement: any
  airConditionerEntitySearchElement: any
  allAssets: any
  applyAssetNaturalSize: any
  assetMatchesId: any
  cameraEntityButtonElement: any
  cameraEntityMenuElement: any
  cameraEntityOptionsElement: any
  cameraEntitySearchElement: any
  customSelectsBySelectElement: any
  handleOperationError: any
  ibeAssetFolderElement: any
  ibeAssetMenuElement: any
  ibeAssetUploadHintElement: any
  ibeEntityButtonElement: any
  ibeEntityMenuElement: any
  ibeEntityOptionsElement: any
  ibeEntitySearchElement: any
  iconButtonEntityButtonElement: any
  iconButtonEntityMenuElement: any
  iconButtonEntityOptionsElement: any
  iconButtonEntitySearchElement: any
  imageAssetButtonElement: any
  imageAssetFolderSelectElement: any
  imageAssetLargePreviewImageElement: any
  imageAssetLargePreviewImageElementElement: any
  imageAssetLargePreviewNameElement: any
  imageAssetMenuElement: any
  imageAssetOptionsElement: any
  imageAssetUploadHintElement: any
  imageEntityButtonElement: any
  imageEntityMenuElement: any
  imageEntityOptionsElement: any
  imageEntitySearchElement: any
  lightStatisticsActionEntityButtonElement: any
  lightStatisticsActionEntityMenuElement: any
  lightStatisticsActionEntityOptionsElement: any
  lightStatisticsActionEntitySearchElement: any
  lightStatisticsEntityButtonElement: any
  lightStatisticsEntityMenuElement: any
  lightStatisticsEntityOptionsElement: any
  lightStatisticsIconButtonElement: any
  lightStatisticsIconMenuElement: any
  lightStatisticsIconOptionsElement: any
  lineChartEntityButtonElement: any
  lineChartEntityMenuElement: any
  lineChartEntityOptionsElement: any
  lineChartEntitySearchInputElement: any
  loadNavigationIconOptions: any
  measureAssetImageSize: any
  mutateDocument: any
  navigationEntityButtonElement: any
  navigationEntityMenuElement: any
  navigationEntityOptionsElement: any
  navigationEntitySearchElement: any
  pendingAssetProbeKeysSet: any
  positionAssetLargePreview: any
  removedComponent: any
  renderNavigationIconPreview: any
  resolveAssetPreviewUrl: any
  resolveEffectAssetUrl: any
  runAlt: any
  runExtraAlt: any
  runExtraTwin: any
  runExtraVariant: any
  runMode: any
  runPortion: any
  runQueue: any
  runSnapshot: any
  runState: any
  syncAssetFolderOptions: any
  titleButtonEntityButtonElement: any
  titleButtonEntityMenuElement: any
  titleButtonEntityOptionsElement: any
  titleButtonEntitySearchElement: any
  vacuumMapEntityButtonElement: any
  vacuumMapEntityMenuElement: any
  vacuumMapEntityOptionsElement: any
  vacuumMapEntitySearchElement: any
  weatherEntityButtonElement: any
  weatherEntityMenuElement: any
  weatherEntityOptionsElement: any
  weatherEntitySearchElement: any
}

export function positionLightStatisticsIconMenu(deps: AssetPickerDeps) {
  if (deps.lightStatisticsIconMenuElement.hidden) return
  positionFloatingMenu({
    anchor: deps.lightStatisticsIconButtonElement.parentElement || deps.lightStatisticsIconButtonElement,
    panel: deps.lightStatisticsIconMenuElement,
    optionsElement: deps.lightStatisticsIconOptionsElement,
    optionsReserve: 57,
    optionsMinHeight: 90,
    maxHeight: 390,
    gap: 5,
  })
}

export function positionLightStatisticsEntityMenu(deps: AssetPickerDeps) {
  if (deps.lightStatisticsEntityMenuElement.hidden) return
  positionFloatingMenu({
    anchor: deps.lightStatisticsEntityButtonElement,
    panel: deps.lightStatisticsEntityMenuElement,
    optionsElement: deps.lightStatisticsEntityOptionsElement,
    optionsReserve: 58,
    optionsMinHeight: 90,
    maxHeight: 430,
    maxWidth: Math.min(deps.lightStatisticsEntityButtonElement.getBoundingClientRect().width, window.innerWidth - 16),
    gap: 5,
  })
}

export function resolveEntityPickerConfig(deps: AssetPickerDeps, componentType = 'image') {
  return componentType === 'light-statistics'
    ? {
        componentType: componentType,
        button: deps.lightStatisticsActionEntityButtonElement,
        menu: deps.lightStatisticsActionEntityMenuElement,
        search: deps.lightStatisticsActionEntitySearchElement,
        options: deps.lightStatisticsActionEntityOptionsElement,
        except: 'light-statistics-action-entity',
        relatedSettings: false,
        recommended: (relatedPopupElementRef: any) =>
          TOGGLE_ENTITY_DOMAINS2.has(deps.renderNavigationIconPreview(relatedPopupElementRef)) ? 2 : 0,
      }
    : ['navigation-button', 'scene-mode'].includes(componentType)
      ? {
          componentType: componentType,
          button: deps.navigationEntityButtonElement,
          menu: deps.navigationEntityMenuElement,
          search: deps.navigationEntitySearchElement,
          options: deps.navigationEntityOptionsElement,
          except: 'navigation-entity',
          relatedSettings: componentType !== 'scene-mode',
          recommended: (relatedPopupElementEntry: any) =>
            relatedPopupElementEntry?.virtual
              ? 3
              : TOGGLE_ENTITY_DOMAINS2.has(deps.renderNavigationIconPreview(relatedPopupElementEntry))
                ? 2
                : 0,
        }
      : componentType === 'title-button'
        ? {
            componentType: componentType,
            button: deps.titleButtonEntityButtonElement,
            menu: deps.titleButtonEntityMenuElement,
            search: deps.titleButtonEntitySearchElement,
            options: deps.titleButtonEntityOptionsElement,
            except: 'title-button-entity',
            recommended: (relatedPopupElementRecord: any) =>
              relatedPopupElementRecord?.virtual
                ? 3
                : TOGGLE_ENTITY_DOMAINS2.has(deps.renderNavigationIconPreview(relatedPopupElementRecord))
                  ? 2
                  : 0,
          }
        : componentType === 'vacuum-map'
          ? {
              componentType: componentType,
              button: deps.vacuumMapEntityButtonElement,
              menu: deps.vacuumMapEntityMenuElement,
              search: deps.vacuumMapEntitySearchElement,
              options: deps.vacuumMapEntityOptionsElement,
              except: 'vacuum-map-entity',
              recommended: (relatedPopupElementName: any) =>
                ['camera', 'image'].includes(deps.renderNavigationIconPreview(relatedPopupElementName))
                  ? /(?:^|[_.\s-])map(?:$|[_.\s-])|地图/i.test(
                      (relatedPopupElementName.entityId || '') + ' ' + (relatedPopupElementName.name || ''),
                    )
                    ? 2
                    : 1
                  : 0,
            }
          : componentType === 'camera'
            ? {
                componentType: componentType,
                button: deps.cameraEntityButtonElement,
                menu: deps.cameraEntityMenuElement,
                search: deps.cameraEntitySearchElement,
                options: deps.cameraEntityOptionsElement,
                except: 'camera-entity',
                recommended: (relatedPopupElementKey: any) =>
                  deps.renderNavigationIconPreview(relatedPopupElementKey) === 'camera',
              }
            : componentType === 'air-conditioner'
              ? {
                  componentType: componentType,
                  button: deps.airConditionerEntityButtonElement,
                  menu: deps.airConditionerEntityMenuElement,
                  search: deps.airConditionerEntitySearchElement,
                  options: deps.airConditionerEntityOptionsElement,
                  except: 'air-conditioner-entity',
                  recommended: (relatedPopupElementPath: any) =>
                    deps.renderNavigationIconPreview(relatedPopupElementPath) === 'climate'
                      ? 2
                      : deps.renderNavigationIconPreview(relatedPopupElementPath) === 'fan'
                        ? 1
                        : 0,
                }
              : componentType === 'device-button'
                ? {
                    componentType: componentType,
                    button: deps.iconButtonEntityButtonElement,
                    menu: deps.iconButtonEntityMenuElement,
                    search: deps.iconButtonEntitySearchElement,
                    options: deps.iconButtonEntityOptionsElement,
                    except: 'icon-button-entity',
                    recommended: (relatedPopupElementText: any) =>
                      TOGGLE_ENTITY_DOMAINS2.has(deps.renderNavigationIconPreview(relatedPopupElementText)),
                  }
                : componentType === 'presence-sensor'
                  ? {
                      componentType: componentType,
                      button: deps.iconButtonEntityButtonElement,
                      menu: deps.iconButtonEntityMenuElement,
                      search: deps.iconButtonEntitySearchElement,
                      options: deps.iconButtonEntityOptionsElement,
                      except: 'icon-button-entity',
                      recommended: (relatedPopupElementCount: any) => {
                        const relatedPopupElementIndex =
                            (relatedPopupElementCount.entityId || '') +
                            ' ' +
                            (relatedPopupElementCount.name || '') +
                            ' ' +
                            (relatedPopupElementCount.originalName || '') +
                            ' ' +
                            (relatedPopupElementCount.translationKey || ''),
                          relatedPopupElementTotal = deps.removedComponent()?.properties?.sensorKind || 'presence',
                          be3 = deps.renderNavigationIconPreview(relatedPopupElementCount)
                        return be3 === 'event'
                          ? relatedPopupElementTotal === 'presence' &&
                            /motion|occupancy|presence|pir|moving|移动|运动|人体|有人/i.test(relatedPopupElementIndex)
                            ? 4
                            : 0
                          : be3 !== 'binary_sensor'
                            ? 0
                            : relatedPopupElementTotal === 'water-leak'
                              ? /moisture|water|leak|flood|wet|水浸|漏水|积水|湿/i.test(relatedPopupElementIndex)
                                ? 3
                                : 1
                              : relatedPopupElementTotal === 'smoke'
                                ? /smoke|fire|烟雾|烟感|火警/i.test(relatedPopupElementIndex)
                                  ? 3
                                  : 1
                                : relatedPopupElementTotal === 'natural-gas'
                                  ? /natural[_ -]?gas|combustible|gas|燃气|天然气|可燃气/i.test(
                                      relatedPopupElementIndex,
                                    )
                                    ? 3
                                    : 1
                                  : relatedPopupElementTotal === 'door-window'
                                    ? /door|window|contact|opening|门|窗|接触/i.test(relatedPopupElementIndex)
                                      ? 3
                                      : 1
                                    : /presence|occupancy|人在|有人|存在|人体/i.test(relatedPopupElementIndex)
                                      ? 3
                                      : /motion|移动|运动/i.test(relatedPopupElementIndex)
                                        ? 1
                                        : 2
                      },
                    }
                  : componentType === 'icon-button'
                    ? {
                        componentType: componentType,
                        button: deps.iconButtonEntityButtonElement,
                        menu: deps.iconButtonEntityMenuElement,
                        search: deps.iconButtonEntitySearchElement,
                        options: deps.iconButtonEntityOptionsElement,
                        except: 'icon-button-entity',
                        recommended: (relatedPopupElementFlag: any) =>
                          deps.renderNavigationIconPreview(relatedPopupElementFlag) === 'light',
                      }
                    : componentType === 'icon-button-effect'
                      ? {
                          componentType: componentType,
                          button: deps.ibeEntityButtonElement,
                          menu: deps.ibeEntityMenuElement,
                          search: deps.ibeEntitySearchElement,
                          options: deps.ibeEntityOptionsElement,
                          except: 'ibe-entity',
                          recommended: (relatedPopupElementSlot: any) =>
                            deps.renderNavigationIconPreview(relatedPopupElementSlot) === 'light',
                        }
                      : componentType === 'weather'
                        ? {
                            componentType: componentType,
                            button: deps.weatherEntityButtonElement,
                            menu: deps.weatherEntityMenuElement,
                            search: deps.weatherEntitySearchElement,
                            options: deps.weatherEntityOptionsElement,
                            except: 'weather-entity',
                            recommended: (relatedPopupElementCase: any) =>
                              deps.renderNavigationIconPreview(relatedPopupElementCase) === 'weather',
                          }
                        : componentType === 'line-chart'
                          ? {
                              componentType: componentType,
                              button: deps.lineChartEntityButtonElement,
                              menu: deps.lineChartEntityMenuElement,
                              search: deps.lineChartEntitySearchInputElement,
                              options: deps.lineChartEntityOptionsElement,
                              except: 'line-chart-entity',
                              recommended: (relatedPopupElementStep: any) =>
                                deps.renderNavigationIconPreview(relatedPopupElementStep) === 'sensor',
                            }
                          : {
                              componentType: 'image',
                              button: deps.imageEntityButtonElement,
                              menu: deps.imageEntityMenuElement,
                              search: deps.imageEntitySearchElement,
                              options: deps.imageEntityOptionsElement,
                              except: 'entity',
                              recommended: (relatedPopupElementPhase: any) =>
                                ['image', 'camera'].includes(
                                  deps.renderNavigationIconPreview(relatedPopupElementPhase),
                                ),
                            }
}

export function renderRelatedPopupEntityOptions(deps: AssetPickerDeps, description = '', componentType = 'image') {
  const ao2 = deps.runExtraAlt(componentType),
    relatedPopupElementView = deps.removedComponent()?.bindings?.entity?.entityId || '',
    relatedPopupElementStore = description.trim().toLocaleLowerCase('zh-CN'),
    relatedPopupElementCache = deps
      .runPortion(componentType)
      .map((mappedItemsFlag: any, mappedItemsSlot: any) => ({
        entity: mappedItemsFlag,
        index: mappedItemsSlot,
      }))
      .filter(
        ({ entity: relatedPopupElementQueue }: any) =>
          !relatedPopupElementStore ||
          (deps.runMode(relatedPopupElementQueue) + ' ' + deps.renderNavigationIconPreview(relatedPopupElementQueue))
            .toLocaleLowerCase('zh-CN')
            .includes(relatedPopupElementStore),
      )
      .sort((relatedPopupElementBuffer: any, relatedPopupElementCursor: any) => {
        const relatedPopupElementHandler = (relatedPopupElementPointer: any) =>
          relatedPopupElementPointer?.virtual ? 100 : Number(ao2.recommended(relatedPopupElementPointer))
        return (
          relatedPopupElementHandler(relatedPopupElementCursor.entity) -
            relatedPopupElementHandler(relatedPopupElementBuffer.entity) ||
          relatedPopupElementBuffer.index - relatedPopupElementCursor.index
        )
      })
      .map(({ entity: mappedItemsCase }: any) => mappedItemsCase),
    relatedPopupElementElement = document.createElement('button')
  ;(relatedPopupElementElement.type = 'button'),
    (relatedPopupElementElement.className =
      'inspector-entity-option inspector-entity-clear' + (relatedPopupElementView ? '' : ' selected')),
    (relatedPopupElementElement.dataset.entityId = ''),
    relatedPopupElementElement.setAttribute('role', 'option'),
    relatedPopupElementElement.setAttribute('aria-selected', String(!relatedPopupElementView)),
    (relatedPopupElementElement.textContent = '不使用实体')
  const mappedItemsStep = relatedPopupElementCache.map((mappedItemsPhase: any) => {
      const relatedPopupElementPanel = document.createElement('button')
      ;(relatedPopupElementPanel.type = 'button'),
        (relatedPopupElementPanel.className =
          'inspector-entity-option' + (mappedItemsPhase.entityId === relatedPopupElementView ? ' selected' : '')),
        (relatedPopupElementPanel.dataset.entityId = mappedItemsPhase.entityId),
        relatedPopupElementPanel.setAttribute('role', 'option'),
        relatedPopupElementPanel.setAttribute(
          'aria-selected',
          String(mappedItemsPhase.entityId === relatedPopupElementView),
        )
      const relatedPopupElementSection = document.createElement('span')
      ;(relatedPopupElementSection.className = 'inspector-entity-option-content'),
        (relatedPopupElementSection.title = deps.runMode(mappedItemsPhase))
      const relatedPopupElementCard = document.createElement('span')
      relatedPopupElementCard.className = 'inspector-entity-option-line inspector-entity-name-line'
      const relatedPopupElementBar = document.createElement('span')
      ;(relatedPopupElementBar.className = 'inspector-entity-kind'),
        (relatedPopupElementBar.textContent = '[' + deps.runQueue(mappedItemsPhase) + '] ')
      const relatedPopupElementList = document.createElement('span')
      ;(relatedPopupElementList.className = 'inspector-entity-name'),
        (relatedPopupElementList.textContent = deps.runSnapshot(mappedItemsPhase)),
        relatedPopupElementCard.append(relatedPopupElementBar, relatedPopupElementList)
      const relatedPopupElementRow = document.createElement('span')
      return (
        (relatedPopupElementRow.className = 'inspector-entity-option-line inspector-entity-id'),
        (relatedPopupElementRow.textContent = mappedItemsPhase.entityId),
        (relatedPopupElementRow.title = mappedItemsPhase.entityId),
        relatedPopupElementSection.append(relatedPopupElementCard, relatedPopupElementRow),
        deps.runAlt(relatedPopupElementPanel, relatedPopupElementCard),
        relatedPopupElementPanel.append(relatedPopupElementSection),
        relatedPopupElementPanel
      )
    }),
    relatedPopupElementBox = document.createElement('div')
  ;(relatedPopupElementBox.className = 'inspector-picker-empty'),
    relatedPopupElementCache.length || (relatedPopupElementBox.textContent = '没有匹配的实体'),
    ao2.options.replaceChildren(
      relatedPopupElementElement,
      ...mappedItemsStep,
      ...(relatedPopupElementBox.textContent ? [relatedPopupElementBox] : []),
    ),
    (ao2.options.scrollTop = 0)
}

/**
 * 实体绑定按钮的展示名：只要名字，**不要实体 ID**。
 *
 * `runSnapshot`（`formatEntityLabel`）已经按「设备名 → 实体名」解析，但它的最后一级
 * 仍是实体 ID；这里把它判掉，让调用方统一退到「已绑定实体」这类占位文案。
 */
export function pickerEntityDisplayText(deps: AssetPickerDeps, entity: any): string {
  const displayedName = String(deps.runSnapshot(entity) || '').trim()
  const entityId = String(entity?.entityId || '')
  return displayedName && displayedName !== entityId ? displayedName : ''
}

export function syncPopupEntityPickerButton(deps: AssetPickerDeps, triggerElement: any) {
  const ao3 = deps.runExtraAlt(triggerElement.type),
    relatedPopupElementTarget = triggerElement.bindings?.entity?.entityId || '',
    relatedPopupElementSource = deps
      .runPortion(triggerElement.type)
      .find((relatedPopupElementOrigin: any) => relatedPopupElementOrigin.entityId === relatedPopupElementTarget),
    // 按钮文案只要「[域] 名称」：`light.ke_ting_2` 这类实体 ID 对用户没有语义。
    // 完整摘要（名称 · ID）退到 `title`，悬停排障时仍拿得到。
    relatedPopupElementName = relatedPopupElementSource ? pickerEntityDisplayText(deps, relatedPopupElementSource) : '',
    relatedPopupElementLabel = relatedPopupElementName
      ? '[' + deps.runQueue(relatedPopupElementSource) + '] ' + relatedPopupElementName
      : relatedPopupElementTarget
        ? '已绑定实体'
        : '不使用实体',
    relatedPopupElementDetail = relatedPopupElementSource
      ? deps.runMode(relatedPopupElementSource)
      : relatedPopupElementTarget
  let relatedPopupElementDraft = ao3.button.querySelector('.inspector-picker-value')
  relatedPopupElementDraft ||
    ((relatedPopupElementDraft = document.createElement('span')),
    (relatedPopupElementDraft.className = 'inspector-picker-value'),
    ao3.button.replaceChildren(relatedPopupElementDraft),
    deps.runAlt(ao3.button, relatedPopupElementDraft)),
    (relatedPopupElementDraft.textContent = relatedPopupElementLabel),
    (relatedPopupElementDraft.title = relatedPopupElementDetail || relatedPopupElementLabel),
    (ao3.button.dataset.entityId = relatedPopupElementTarget),
    ao3.button._entityCopySync?.(),
    (ao3.search.value = ''),
    ao3.menu.hidden || deps.runExtraVariant('', triggerElement.type),
    updateRelatedPopup(triggerElement, ao3.relatedSettings === false ? null : ao3.button.closest('.inspector-picker'))
}

export function resolveAssetPreviewUrl(deps: AssetPickerDeps, asset = 'image') {
  const ao4 = deps.runExtraAlt(asset)
  if (ao4.menu.hidden) return
  const assetIdText = ao4.button.getBoundingClientRect(),
    userAssetId = 5,
    assetMenuHorizontalMarginPx = 8,
    availableSizeName = Math.min(assetIdText.width, window.innerWidth - assetMenuHorizontalMarginPx * 2),
    availableSizeKey = window.innerHeight - assetIdText.bottom - userAssetId - assetMenuHorizontalMarginPx,
    measuredBoundsName = assetIdText.top - userAssetId - assetMenuHorizontalMarginPx,
    assetRelativePathState = availableSizeKey >= 250 || availableSizeKey >= measuredBoundsName,
    assetRelativePath = Math.max(150, Math.min(430, assetRelativePathState ? availableSizeKey : measuredBoundsName)),
    left2 = assetIdText.left
  ;(ao4.menu.style.left =
    clampNumber2(
      left2,
      assetMenuHorizontalMarginPx,
      Math.max(assetMenuHorizontalMarginPx, window.innerWidth - availableSizeName - assetMenuHorizontalMarginPx),
    ) + 'px'),
    (ao4.menu.style.width = availableSizeName + 'px'),
    (ao4.menu.style.maxHeight = assetRelativePath + 'px'),
    (ao4.options.style.maxHeight = Math.max(90, assetRelativePath - 58) + 'px'),
    (ao4.menu.style.top = assetRelativePathState
      ? assetIdText.bottom + userAssetId + 'px'
      : Math.max(assetMenuHorizontalMarginPx, assetIdText.top - assetRelativePath - userAssetId) + 'px')
}

export function refreshImageAssetPickerPreview(deps: AssetPickerDeps) {
  deps.resolveAssetPreviewUrl('image')
}

export function resolveAssetFileUrl(_deps: AssetPickerDeps, asset: any) {
  if (asset?.url) return String(asset.url)
  const encodedAssetPath = String(asset?.assetId || '')
  if (encodedAssetPath.startsWith('user:')) {
    const slice2 = encodedAssetPath.slice(5)
    return /^[0-9a-f]{32}$/.test(slice2) ? '/api/v1/assets/user/' + slice2 : ''
  }
  const replace2 = String(asset?.relativePath || encodedAssetPath).replace(/^builtin:/, ''),
    join = (
      replace2.startsWith('v1/2D/') || replace2.startsWith('v1/3D/')
        ? replace2.replace(/^v1\//, 'v1/户型图示例/')
        : replace2
    )
      .split('/')
      .filter(Boolean)
      .map((pathSegment) => encodeURIComponent(pathSegment))
      .join('/')
  if (!join) return ''
  return '/assets/builtin/' + join
}

export function resolveEffectAssetUrl(deps: AssetPickerDeps, effectAsset: any) {
  const effectVariantUrl = effectAsset?.effectVariant?.url
  return typeof effectVariantUrl == 'string' && effectVariantUrl.startsWith('/api/v1/assets/effect-variant?')
    ? effectVariantUrl
    : deps.runExtraTwin(effectAsset)
}

export function assetMatchesId(_deps: AssetPickerDeps, assetRecord: any, targetAssetId: any) {
  return assetRecord?.assetId === targetAssetId
}

export function allAssets(deps: AssetPickerDeps) {
  return [...deps.editorCtx.userAssetsState, ...deps.editorCtx.userAssets]
}

export function findAssetById(deps: AssetPickerDeps, wantedAssetId: any) {
  return deps.allAssets().find((assetCandidate: any) => deps.assetMatchesId(assetCandidate, wantedAssetId))
}

export function assetDisplayName(_deps: AssetPickerDeps, namedAsset: any) {
  return String(namedAsset?.name || namedAsset?.relativePath || namedAsset?.assetId || '').replace(
    /\.(?:png|jpe?g|webp|gif|svg)$/i,
    '',
  )
}

export function exportedAssetsInFolder(deps: AssetPickerDeps, targetFolderName: any) {
  return deps.editorCtx.userAssets.filter(
    (folderAsset: any) => folderAsset.folder === targetFolderName && folderAsset.source === 'studio3d-export',
  )
}

export function canDeleteAssetFolder(deps: AssetPickerDeps, folderSource: any, assetFolderName: any) {
  if (folderSource !== 'user' || !assetFolderName) return false
  const folderAssets = deps.editorCtx.userAssets.filter(
    (folderAssetRecord: any) => folderAssetRecord.folder === assetFolderName,
  )
  return folderAssets.length > 0 && folderAssets.every((checkedAsset: any) => checkedAsset.source === 'studio3d-export')
}

export function syncAssetFolderOptions(deps: AssetPickerDeps, assetSourceKind: any) {
  const isImageKind = assetSourceKind === 'image',
    Zt3 = isImageKind ? deps.editorCtx.imageAssetFolder : deps.editorCtx.effectAssetFolder,
    et2 = isImageKind ? deps.imageAssetMenuElement : deps.ibeAssetMenuElement,
    Ao2 = isImageKind ? deps.imageAssetFolderSelectElement : deps.ibeAssetFolderElement,
    folderSelectInputElement = isImageKind ? deps.imageAssetUploadHintElement : deps.ibeAssetUploadHintElement,
    folderSelectInput = isImageKind ? '[data-image-asset-source]' : '[data-ibe-asset-source]'
  for (const folderNamesElement of et2.querySelectorAll(folderSelectInput))
    folderNamesElement.classList.toggle(
      'active',
      folderNamesElement.dataset[isImageKind ? 'imageAssetSource' : 'ibeAssetSource'] === Zt3,
    )
  const folderNames = deps.customSelectsBySelectElement.get(Ao2)
  if (folderNames) {
    const Nt2 = Zt3 === 'user' ? deps.editorCtx.userAssets : deps.editorCtx.userAssetsState
    ;(folderNames.wrapper.hidden = !Nt2.some((sourceAssetItem: any) => sourceAssetItem.folder)),
      folderNames.wrapper.hidden && deps.runState(folderNames)
  }
  folderSelectInputElement.hidden = Zt3 !== 'user'
}

export function leftFolderName(deps: AssetPickerDeps, rightFolderName: any) {
  const isCurrentFolder = rightFolderName === 'image',
    Zt4 = isCurrentFolder ? deps.editorCtx.imageAssetFolder : deps.editorCtx.effectAssetFolder,
    Ao3 = isCurrentFolder ? deps.imageAssetFolderSelectElement : deps.ibeAssetFolderElement,
    Nt3 = Zt4 === 'user' ? deps.editorCtx.userAssets : deps.editorCtx.userAssetsState,
    sort3 = [
      ...new Set<string>(Nt3.map((mappedItemsView: any) => String(mappedItemsView.folder ?? '')).filter(Boolean)),
    ].sort((leftFolderLabel: string, rightFolderLabel: string) =>
      leftFolderLabel.localeCompare(rightFolderLabel, 'zh-CN'),
    ),
    xn2 = isCurrentFolder ? deps.editorCtx.imageAssetFolderState : deps.editorCtx.effectAssetFolderState,
    nextFolder = sort3.includes(xn2) ? xn2 : sort3[0] || ''
  isCurrentFolder
    ? (deps.editorCtx.imageAssetFolderState = nextFolder)
    : (deps.editorCtx.effectAssetFolderState = nextFolder),
    Ao3.replaceChildren(
      ...sort3.map(
        (folderNameToOption) =>
          new Option(folderNameToOption === '.' ? '根目录' : String(folderNameToOption), String(folderNameToOption)),
      ),
    ),
    (Ao3.value = nextFolder),
    deps.loadNavigationIconOptions(Ao3),
    deps.syncAssetFolderOptions(rightFolderName)
}

export function measureAssetImageSize(deps: AssetPickerDeps, measuredAsset: any) {
  return Number(measuredAsset?.width) > 0 && Number(measuredAsset?.height) > 0
    ? Promise.resolve({
        width: Number(measuredAsset.width),
        height: Number(measuredAsset.height),
      })
    : new Promise<{ width: number; height: number }>((resolveImageSize, rejectImageSize) => {
        const image = new Image()
        ;(image.decoding = 'async'),
          image.addEventListener(
            'load',
            () => {
              ;(measuredAsset.width = image.naturalWidth),
                (measuredAsset.height = image.naturalHeight),
                resolveImageSize({
                  width: measuredAsset.width,
                  height: measuredAsset.height,
                })
            },
            {
              once: true,
            },
          ),
          image.addEventListener(
            'error',
            () => rejectImageSize(new Error('无法读取图片尺寸：' + (measuredAsset?.name || ''))),
            {
              once: true,
            },
          ),
          (image.src = deps.runExtraTwin(measuredAsset))
      })
}

export function applyAssetNaturalSize(
  _deps: AssetPickerDeps,
  assetComponent: any,
  appliedAssetId: any,
  naturalSize: any,
) {
  const buildAssetLayout = (layoutPosition: any, layoutScale: any) => {
    const naturalWidth = Number(layoutPosition?.width || naturalSize.width),
      naturalHeight = Number(layoutPosition?.height || naturalSize.height),
      scaleFactor = clampNumber2(Number(layoutScale || 1), 0.01, 5),
      centerY = Number(layoutPosition?.x || 0) + naturalWidth / 2,
      centerYState = Number(layoutPosition?.y || 0) + naturalHeight / 2
    return {
      position: {
        ...(layoutPosition || {}),
        x: centerY - naturalSize.width / 2,
        y: centerYState - naturalSize.height / 2,
        width: naturalSize.width,
        height: naturalSize.height,
      },
      scale: clampNumber2((naturalWidth * scaleFactor) / naturalSize.width, 0.01, 5),
    }
  }
  if (
    ((assetComponent.properties = {
      ...(assetComponent.properties || {}),
    }),
    assetComponent.properties.layoutMode === 'fill')
  ) {
    const freeLayout = assetComponent.properties.freeLayout
    if (freeLayout?.position) {
      const filledLayout = buildAssetLayout(freeLayout.position, freeLayout.scale)
      assetComponent.properties.freeLayout = filledLayout
    }
  } else {
    const computedLayout = buildAssetLayout(assetComponent.position, assetComponent.style?.scale)
    ;(assetComponent.position = computedLayout.position),
      (assetComponent.style = {
        ...(assetComponent.style || {}),
        scale: computedLayout.scale,
      })
  }
  assetComponent.properties = {
    ...(assetComponent.properties || {}),
    assetId: appliedAssetId,
    fit: 'contain',
    naturalWidth: naturalSize.width,
    naturalHeight: naturalSize.height,
  }
}

export function readEffectNaturalSize(_deps: AssetPickerDeps, effectSourceComponent: any, fallbackSize: any = null) {
  const effectNaturalWidth = Number(effectSourceComponent?.effectNaturalWidth || fallbackSize?.width || 0),
    effectNaturalHeight = Number(effectSourceComponent?.effectNaturalHeight || fallbackSize?.height || 0)
  return effectNaturalWidth > 0 && effectNaturalHeight > 0
    ? {
        width: effectNaturalWidth,
        height: effectNaturalHeight,
      }
    : null
}

export function probeAssetNaturalSize(deps: AssetPickerDeps, probedComponent: any, probedAsset: any) {
  if (!probedComponent || !probedAsset) return
  const probeKey = probedComponent.id + ':' + probedAsset.assetId
  deps.pendingAssetProbeKeysSet.has(probeKey) ||
    (deps.pendingAssetProbeKeysSet.add(probeKey),
    deps
      .measureAssetImageSize(probedAsset)
      .then((measuredSize: any) => {
        const liveComponent = findComponent2(deps.editorCtx.activeProject?.document, probedComponent.id)?.component
        !liveComponent ||
          liveComponent.properties?.assetId !== probedAsset.assetId ||
          ((liveComponent.properties?.layoutMode === 'fill' ||
            (Number(liveComponent.position?.width) === measuredSize.width &&
              Number(liveComponent.position?.height) === measuredSize.height)) &&
            Number(liveComponent.properties?.naturalWidth) === measuredSize.width &&
            Number(liveComponent.properties?.naturalHeight) === measuredSize.height) ||
          deps.mutateDocument((mutatedDocument: any) => {
            const matchedDocumentComponent = findComponent2(mutatedDocument, probedComponent.id)?.component
            !matchedDocumentComponent ||
              matchedDocumentComponent.properties?.assetId !== probedAsset.assetId ||
              deps.applyAssetNaturalSize(matchedDocumentComponent, probedAsset.assetId, measuredSize)
          })
      })
      .catch(deps.handleOperationError)
      .finally(() => deps.pendingAssetProbeKeysSet.delete(probeKey)))
}

export function positionImageAssetMenu(deps: AssetPickerDeps, anchorElement = deps.imageAssetButtonElement) {
  if (deps.imageAssetMenuElement.hidden) return
  positionFloatingMenu({
    anchor: anchorElement,
    panel: deps.imageAssetMenuElement,
    optionsElement: deps.imageAssetOptionsElement,
    optionsReserve: 150,
    optionsMinHeight: 80,
    maxHeight: 470,
    gap: 8,
  })
}

export function positionAssetLargePreview(
  deps: AssetPickerDeps,
  hoveredOptionElement: any,
  assetMenuElement = deps.imageAssetMenuElement,
) {
  if (deps.imageAssetLargePreviewImageElement.hidden || !hoveredOptionElement?.isConnected) return
  const optionRect = hoveredOptionElement.getBoundingClientRect(),
    menuRectState = assetMenuElement.getBoundingClientRect(),
    previewRect = deps.imageAssetLargePreviewImageElement.getBoundingClientRect(),
    previewGapPx = 18,
    previewLeftPx =
      menuRectState.left < window.innerWidth / 2
        ? menuRectState.right + previewGapPx
        : menuRectState.left - previewRect.width - previewGapPx
  ;(deps.imageAssetLargePreviewImageElement.style.left =
    clampNumber2(previewLeftPx, 12, Math.max(12, window.innerWidth - previewRect.width - 12)) + 'px'),
    (deps.imageAssetLargePreviewImageElement.style.top =
      clampNumber2(optionRect.top, 12, Math.max(12, window.innerHeight - previewRect.height - 12)) + 'px')
}

export function scheduleAssetPreview(
  deps: AssetPickerDeps,
  previewAsset: any,
  previewAnchorElement: any,
  previewMenuElement = deps.imageAssetMenuElement,
) {
  !previewAsset ||
    !previewAnchorElement ||
    (clearTimeout(deps.editorCtx.assetPreviewTimeoutId),
    (deps.editorCtx.assetPreviewTimeoutId = window.setTimeout(() => {
      const jp2 = deps.resolveEffectAssetUrl(previewAsset)
      !jp2 ||
        previewMenuElement.hidden ||
        !previewAnchorElement.isConnected ||
        ((deps.imageAssetLargePreviewImageElementElement.onload = () =>
          deps.positionAssetLargePreview(previewAnchorElement, previewMenuElement)),
        (deps.imageAssetLargePreviewImageElementElement.src = jp2),
        (deps.imageAssetLargePreviewNameElement.textContent = previewAsset.name || previewAsset.relativePath),
        (deps.imageAssetLargePreviewImageElement.hidden = false),
        window.requestAnimationFrame(() => deps.positionAssetLargePreview(previewAnchorElement, previewMenuElement)))
    }, 300)))
}

export function hideAssetLargePreview(deps: AssetPickerDeps) {
  clearTimeout(deps.editorCtx.assetPreviewTimeoutId),
    (deps.editorCtx.assetPreviewTimeoutId = null),
    (deps.imageAssetLargePreviewImageElement.hidden = true),
    (deps.imageAssetLargePreviewImageElementElement.onload = null)
}

/* 图标与工具提示（图标按钮/菜单、提示、剪贴板） */

export interface IconPickersDeps {
  editorCtx: EditorContext
  airConditionerEntityButtonElement: any
  airConditionerEntityMenuElement: any
  cameraEntityButtonElement: any
  cameraEntityMenuElement: any
  copyTextToClipboard: any
  customSelectsBySelectElement: any
  enhanceEntityCopyButton: any
  handleOperationError: any
  hideAssetLargePreview: any
  ibeAssetButtonElement: any
  ibeAssetFolderElement: any
  ibeAssetMenuElement: any
  ibeEntityButtonElement: any
  ibeEntityMenuElement: any
  ibeIconButtonElement: any
  ibeIconCopyElement: any
  ibeIconMenuElement: any
  ibeIconOptionsElement: any
  iconButtonEntityButtonElement: any
  iconButtonEntityMenuElement: any
  iconButtonIconButtonElement: any
  iconButtonIconCopyElement: any
  iconButtonIconMenuElement: any
  iconButtonIconOptionsElement: any
  iconListStateByElement: any
  iconTooltipElementValue: any
  imageAssetButtonElement: any
  imageAssetFolderSelectElement: any
  imageAssetMenuElement: any
  imageEntityButtonElement: any
  imageEntityMenuElement: any
  lightStatisticsActionEntityButtonElement: any
  lightStatisticsActionEntityMenuElement: any
  lightStatisticsEntityButtonElement: any
  lightStatisticsEntityMenuElement: any
  lightStatisticsIconButtonElement: any
  lightStatisticsIconCopyElement: any
  lightStatisticsIconMenuElement: any
  lightStatisticsIconOptionsElement: any
  lineChartEntityButtonElement: any
  lineChartEntityMenuElement: any
  navigationEntityButtonElement: any
  navigationEntityMenuElement: any
  navigationIconButtonElement: any
  navigationIconCopyElement: any
  navigationIconMenuElement: any
  navigationIconOptionsElement: any
  removedComponent: any
  runDual: any
  runFallback: any
  runLeft: any
  runLimit: any
  runLower: any
  runPrimary: any
  runState: any
  titleButtonEntityButtonElement: any
  titleButtonEntityMenuElement: any
  titleButtonIconButtonElement: any
  titleButtonIconCopyElement: any
  titleButtonIconMenuElement: any
  titleButtonIconOptionsElement: any
  vacuumMapEntityButtonElement: any
  vacuumMapEntityMenuElement: any
  weatherEntityButtonElement: any
  weatherEntityMenuElement: any
}

export function closePickerMenu(deps: IconPickersDeps, iconButtonFollowsEntityElement: any, triggerButton: any) {
  ;(iconButtonFollowsEntityElement.hidden = true),
    triggerButton.setAttribute('aria-expanded', 'false'),
    iconButtonFollowsEntityElement === deps.imageAssetMenuElement &&
      (deps.hideAssetLargePreview(),
      deps.runState(deps.customSelectsBySelectElement.get(deps.imageAssetFolderSelectElement))),
    iconButtonFollowsEntityElement === deps.ibeAssetMenuElement &&
      (deps.hideAssetLargePreview(), deps.runState(deps.customSelectsBySelectElement.get(deps.ibeAssetFolderElement)))
}

export function closeOtherPickerMenus(deps: IconPickersDeps, excludedKind: any = null) {
  if (
    (excludedKind !== 'entity' && deps.runPrimary(deps.imageEntityMenuElement, deps.imageEntityButtonElement),
    excludedKind !== 'weather-entity' &&
      deps.runPrimary(deps.weatherEntityMenuElement, deps.weatherEntityButtonElement),
    excludedKind !== 'line-chart-entity' &&
      deps.runPrimary(deps.lineChartEntityMenuElement, deps.lineChartEntityButtonElement),
    excludedKind !== 'ibe-entity' && deps.runPrimary(deps.ibeEntityMenuElement, deps.ibeEntityButtonElement),
    excludedKind !== 'icon-button-entity' &&
      deps.runPrimary(deps.iconButtonEntityMenuElement, deps.iconButtonEntityButtonElement),
    excludedKind !== 'vacuum-map-entity' &&
      deps.runPrimary(deps.vacuumMapEntityMenuElement, deps.vacuumMapEntityButtonElement),
    excludedKind !== 'camera-entity' && deps.runPrimary(deps.cameraEntityMenuElement, deps.cameraEntityButtonElement),
    excludedKind !== 'air-conditioner-entity' &&
      deps.runPrimary(deps.airConditionerEntityMenuElement, deps.airConditionerEntityButtonElement),
    excludedKind !== 'title-button-entity' &&
      deps.runPrimary(deps.titleButtonEntityMenuElement, deps.titleButtonEntityButtonElement),
    excludedKind !== 'light-statistics-entity')
  ) {
    const isIconButtonFollowsEntity = !deps.lightStatisticsEntityMenuElement.hidden
    deps.runPrimary(deps.lightStatisticsEntityMenuElement, deps.lightStatisticsEntityButtonElement),
      isIconButtonFollowsEntity && deps.runLimit()
  }
  excludedKind !== 'light-statistics-action-entity' &&
    deps.runPrimary(deps.lightStatisticsActionEntityMenuElement, deps.lightStatisticsActionEntityButtonElement),
    excludedKind !== 'navigation-entity' &&
      deps.runPrimary(deps.navigationEntityMenuElement, deps.navigationEntityButtonElement),
    excludedKind !== 'asset' && deps.runPrimary(deps.imageAssetMenuElement, deps.imageAssetButtonElement),
    excludedKind !== 'ibe-asset' && deps.runPrimary(deps.ibeAssetMenuElement, deps.ibeAssetButtonElement),
    excludedKind !== 'ibe-icon' && deps.runPrimary(deps.ibeIconMenuElement, deps.ibeIconButtonElement),
    excludedKind !== 'icon-button-icon' &&
      deps.runPrimary(deps.iconButtonIconMenuElement, deps.iconButtonIconButtonElement),
    excludedKind !== 'title-button-icon' &&
      deps.runPrimary(deps.titleButtonIconMenuElement, deps.titleButtonIconButtonElement),
    excludedKind !== 'light-statistics-icon' &&
      deps.runPrimary(deps.lightStatisticsIconMenuElement, deps.lightStatisticsIconButtonElement),
    excludedKind !== 'navigation-icon' &&
      deps.runPrimary(deps.navigationIconMenuElement, deps.navigationIconButtonElement)
}

export function resolveMdiIconUrl(_deps: IconPickersDeps, iconName: any) {
  const replace = String(iconName || '')
    .trim()
    .replace(/^mdi:/, '')
  return /^[a-z0-9-]+$/.test(replace) ? '/static/vendor/mdi/7.4.47/svg/' + replace + '.svg' : ''
}

export function renderNavigationIconButton(deps: IconPickersDeps, iconName: any) {
  const iconButtonIconPreviewElement = String(iconName || ''),
    iconButtonIconLabelElement = deps.navigationIconButtonElement.querySelector('i'),
    iconButtonIconUrl = deps.navigationIconButtonElement.querySelector('span'),
    zi2 = deps.runDual(iconButtonIconPreviewElement)
  ;(iconButtonIconLabelElement.hidden = !zi2),
    (iconButtonIconLabelElement.style.maskImage = zi2 ? 'url("' + zi2 + '")' : ''),
    (iconButtonIconLabelElement.style.webkitMaskImage = zi2 ? 'url("' + zi2 + '")' : ''),
    (iconButtonIconUrl.textContent = iconButtonIconPreviewElement || '不使用图标'),
    (deps.navigationIconCopyElement.disabled = !iconButtonIconPreviewElement),
    (deps.navigationIconCopyElement.title = iconButtonIconPreviewElement
      ? '复制 ' + iconButtonIconPreviewElement
      : '当前未使用图标')
}

export function renderTitleButtonIconPreview(deps: IconPickersDeps, titleButtonIconName: any) {
  const effectIconValueValue = String(titleButtonIconName || ''),
    effectIconPreviewElementBar = deps.ibeIconButtonElement.querySelector('i'),
    titleButtonIconValue = deps.ibeIconButtonElement.querySelector('span'),
    zi3 = deps.runDual(effectIconValueValue)
  ;(effectIconPreviewElementBar.hidden = !zi3),
    (effectIconPreviewElementBar.style.maskImage = zi3 ? 'url("' + zi3 + '")' : ''),
    (effectIconPreviewElementBar.style.webkitMaskImage = zi3 ? 'url("' + zi3 + '")' : ''),
    (titleButtonIconValue.textContent = effectIconValueValue || '不使用图标'),
    (deps.ibeIconCopyElement.disabled = !effectIconValueValue),
    (deps.ibeIconCopyElement.title = effectIconValueValue ? '复制 ' + effectIconValueValue : '当前未使用图标')
}

export function renderEntityIconButtonPreview(deps: IconPickersDeps, iconName: any) {
  const titleIconPreviewElement = String(iconName || ''),
    includes = ['device-button', 'presence-sensor'].includes(deps.removedComponent()?.type),
    titleIconLabelElement = deps.iconButtonIconButtonElement.querySelector('i'),
    titleIconUrl = deps.iconButtonIconButtonElement.querySelector('span'),
    zi4 = deps.runDual(titleIconPreviewElement)
  ;(titleIconLabelElement.hidden = !zi4),
    (titleIconLabelElement.style.maskImage = zi4 ? 'url("' + zi4 + '")' : ''),
    (titleIconLabelElement.style.webkitMaskImage = zi4 ? 'url("' + zi4 + '")' : ''),
    (titleIconUrl.textContent = titleIconPreviewElement || (includes ? '跟随实体图标' : '不使用图标')),
    (deps.iconButtonIconCopyElement.disabled = !titleIconPreviewElement),
    (deps.iconButtonIconCopyElement.title = titleIconPreviewElement
      ? '复制 ' + titleIconPreviewElement
      : '当前未使用图标')
}

export function renderLightStatisticsIconPreview(deps: IconPickersDeps, iconName: any) {
  const titleButtonIconValueState = String(iconName || ''),
    titleIconPreviewElementElement = deps.titleButtonIconButtonElement.querySelector('i'),
    statisticsIconValue = deps.titleButtonIconButtonElement.querySelector('span'),
    zi5 = deps.runDual(titleButtonIconValueState)
  ;(titleIconPreviewElementElement.hidden = !zi5),
    (titleIconPreviewElementElement.style.maskImage = zi5 ? 'url("' + zi5 + '")' : ''),
    (titleIconPreviewElementElement.style.webkitMaskImage = zi5 ? 'url("' + zi5 + '")' : ''),
    (statisticsIconValue.textContent = titleButtonIconValueState || '不使用图标'),
    (deps.titleButtonIconCopyElement.disabled = !titleButtonIconValueState),
    (deps.titleButtonIconCopyElement.title = titleButtonIconValueState
      ? '复制 ' + titleButtonIconValueState
      : '当前未使用图标')
}

export function renderLightStatisticsButtonIcon(deps: IconPickersDeps, iconName: any) {
  const statisticsIconPreviewElement = String(iconName ?? 'mdi:lightbulb-group-outline'),
    statisticsIconLabelElement = deps.lightStatisticsIconButtonElement.querySelector('i'),
    statisticsIconUrl = deps.lightStatisticsIconButtonElement.querySelector('span'),
    zi6 = deps.runDual(statisticsIconPreviewElement)
  ;(statisticsIconLabelElement.hidden = !zi6),
    (statisticsIconLabelElement.style.maskImage = zi6 ? 'url("' + zi6 + '")' : ''),
    (statisticsIconLabelElement.style.webkitMaskImage = zi6 ? 'url("' + zi6 + '")' : ''),
    (statisticsIconUrl.textContent = statisticsIconPreviewElement || '不使用图标'),
    (deps.lightStatisticsIconCopyElement.disabled = !statisticsIconPreviewElement),
    (deps.lightStatisticsIconCopyElement.title = statisticsIconPreviewElement
      ? '复制 ' + statisticsIconPreviewElement
      : '当前未使用图标')
}

export async function copyTextToClipboard(_deps: IconPickersDeps, clipboardText: any) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(clipboardText)
    return
  }
  const clipboardTextAreaElement = document.createElement('textarea')
  ;(clipboardTextAreaElement.value = clipboardText),
    clipboardTextAreaElement.setAttribute('readonly', ''),
    (clipboardTextAreaElement.style.position = 'fixed'),
    (clipboardTextAreaElement.style.opacity = '0'),
    document.body.append(clipboardTextAreaElement),
    clipboardTextAreaElement.select()
  const execCommand = document.execCommand('copy')
  if ((clipboardTextAreaElement.remove(), !execCommand)) throw new Error('复制失败。')
}

export function enhanceEntityCopyButton(
  deps: IconPickersDeps,
  copyButtonHostElement: any,
  entityIdGetter = () => copyButtonHostElement.dataset.entityId || '',
) {
  if (!copyButtonHostElement || copyButtonHostElement.dataset.entityCopyReady === 'true')
    return copyButtonHostElement._entityCopySync
  deps.runFallback(copyButtonHostElement)
  const entityCopyRowElement = domElement(document, 'div', 'entity-picker-field-row')
  const entityCopyButtonElement = document.createElement('button')
  ;(entityCopyButtonElement.type = 'button'),
    (entityCopyButtonElement.className = 'navigation-icon-copy entity-picker-copy'),
    (entityCopyButtonElement.title = '复制实体 ID'),
    entityCopyButtonElement.setAttribute('aria-label', '复制实体 ID'),
    (entityCopyButtonElement.disabled = true),
    (entityCopyButtonElement.innerHTML =
      '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8" height="8" rx="1.3"></rect><path d="M10.5 5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9A1.5 1.5 0 0 0 3.5 10.5H5"></path></svg><span aria-hidden="true">✓</span>')
  const syncEntityCopyButton = () => {
    const currentEntityId = String(entityIdGetter() || '')
    ;(entityCopyButtonElement.dataset.entityId = currentEntityId),
      (entityCopyButtonElement.disabled = !currentEntityId),
      (entityCopyButtonElement.title = currentEntityId ? '复制 ' + currentEntityId : '当前未选择实体')
  }
  return (
    entityCopyButtonElement.addEventListener('click', async (entityCopyClickEvent) => {
      entityCopyClickEvent.preventDefault(), entityCopyClickEvent.stopPropagation()
      const clickedEntityId = entityCopyButtonElement.dataset.entityId || ''
      if (clickedEntityId)
        try {
          await deps.copyTextToClipboard(clickedEntityId),
            entityCopyButtonElement.classList.add('copied'),
            window.setTimeout(() => entityCopyButtonElement.classList.remove('copied'), 1000)
        } catch (entityCopyError: any) {
          deps.handleOperationError(entityCopyError)
        }
    }),
    copyButtonHostElement.replaceWith(entityCopyRowElement),
    entityCopyRowElement.append(copyButtonHostElement, entityCopyButtonElement),
    (copyButtonHostElement.dataset.entityCopyReady = 'true'),
    (copyButtonHostElement._entityCopySync = syncEntityCopyButton),
    syncEntityCopyButton(),
    syncEntityCopyButton
  )
}

export function enhanceEntityCopyButtons(deps: IconPickersDeps) {
  for (const entityButtonId of [
    'image-entity-button',
    'ibe-entity-button',
    'icon-button-entity-button',
    'air-conditioner-entity-button',
    'vacuum-map-entity-button',
    'camera-entity-button',
    'weather-entity-button',
    'line-chart-entity-button',
    'navigation-entity-button',
    'popup-module-entity-button',
  ]) {
    const elementById = document.getElementById(entityButtonId)
    elementById && deps.enhanceEntityCopyButton(elementById)
  }
}

export function ensureIconListPaginationState(deps: IconPickersDeps, element: any) {
  let iconTooltipElementState = deps.iconListStateByElement.get(element)
  return (
    iconTooltipElementState ||
      ((iconTooltipElementState = {
        query: '',
        offset: 0,
        total: 0,
        loading: false,
        complete: false,
        generation: 0,
      }),
      deps.iconListStateByElement.set(element, iconTooltipElementState)),
    iconTooltipElementState
  )
}

export function hideIconNameTooltip(deps: IconPickersDeps) {
  deps.editorCtx.iconTooltipElement?.remove(), (deps.editorCtx.iconTooltipElement = null)
}

export function showIconNameTooltip(deps: IconPickersDeps, iconTooltipElementElement: any, tooltipLabel: any) {
  deps.runLower()
  const iconTooltipElementPanel = iconTooltipElementElement.closest('dialog')
  if (!iconTooltipElementPanel?.open || !tooltipLabel) return
  const iconTooltipElementSection = document.createElement('div')
  ;(iconTooltipElementSection.className = 'editor-icon-name-tooltip'),
    (iconTooltipElementSection.textContent = tooltipLabel),
    iconTooltipElementPanel.append(iconTooltipElementSection)
  const targetBounds = iconTooltipElementElement.getBoundingClientRect(),
    targetBoundsState = iconTooltipElementSection.getBoundingClientRect(),
    clampedUpper = Math.min(
      window.innerWidth - targetBoundsState.width - 8,
      Math.max(8, targetBounds.left + (targetBounds.width - targetBoundsState.width) / 2),
    )
  let measuredBounds = targetBounds.top - targetBoundsState.height - 8
  measuredBounds < 8 && (measuredBounds = targetBounds.bottom + 8),
    (iconTooltipElementSection.style.left = clampedUpper + 'px'),
    (iconTooltipElementSection.style.top = measuredBounds + 'px'),
    (deps.editorCtx.iconTooltipElement = iconTooltipElementSection)
}

export function bindIconNameTooltipEvents(deps: IconPickersDeps, hostElement: any, tooltipLabel: any) {
  hostElement.addEventListener('pointerenter', () => deps.runLeft(hostElement, tooltipLabel)),
    hostElement.addEventListener('pointerleave', deps.runLower),
    hostElement.addEventListener('focus', () => deps.runLeft(hostElement, tooltipLabel)),
    hostElement.addEventListener('blur', deps.runLower)
}

export function bindIconListInfiniteScroll(deps: IconPickersDeps, iconTooltipElementList: any, loadMore: any) {
  iconTooltipElementList.addEventListener('scroll', () => {
    iconTooltipElementList.scrollHeight - iconTooltipElementList.scrollTop - iconTooltipElementList.clientHeight >
      120 || loadMore().catch(deps.handleOperationError)
  })
}

export async function iconTooltipElementCount(
  deps: IconPickersDeps,
  iconTooltipElementIndex = '',
  { append: iconTooltipElementTotal = false } = {},
) {
  return deps.iconTooltipElementValue({
    optionsElement: deps.navigationIconOptionsElement,
    query: iconTooltipElementIndex,
    currentIcon: deps.removedComponent()?.properties?.icon || '',
    append: iconTooltipElementTotal,
  })
}

export async function iconTooltipElementFlag(
  deps: IconPickersDeps,
  iconTooltipElementSlot = '',
  { append: iconTooltipElementCase = false } = {},
) {
  return deps.iconTooltipElementValue({
    optionsElement: deps.ibeIconOptionsElement,
    query: iconTooltipElementSlot,
    currentIcon: deps.removedComponent()?.properties?.icon || '',
    append: iconTooltipElementCase,
  })
}

export async function iconTooltipElementStep(
  deps: IconPickersDeps,
  iconTooltipElementPhase = '',
  { append: iconTooltipElementView = false } = {},
) {
  const createdInstanceValue = deps.removedComponent()
  return deps.iconTooltipElementValue({
    optionsElement: deps.iconButtonIconOptionsElement,
    query: iconTooltipElementPhase,
    currentIcon: createdInstanceValue?.properties?.icon || '',
    clearLabel: createdInstanceValue?.type === 'device-button' ? '跟随实体图标' : '不使用图标',
    append: iconTooltipElementView,
  })
}

export async function iconTooltipElementStore(
  deps: IconPickersDeps,
  iconTooltipElementCache = '',
  { append: iconTooltipElementQueue = false } = {},
) {
  return deps.iconTooltipElementValue({
    optionsElement: deps.titleButtonIconOptionsElement,
    query: iconTooltipElementCache,
    currentIcon: deps.removedComponent()?.properties?.icon || '',
    append: iconTooltipElementQueue,
  })
}

export async function iconTooltipElementBuffer(
  deps: IconPickersDeps,
  iconTooltipElementCursor = '',
  { append: iconTooltipElementPointer = false } = {},
) {
  const availableProperties = deps.removedComponent()?.properties || {},
    iconTooltipElementTarget = String(
      Object.hasOwn(availableProperties, 'icon') ? availableProperties.icon || '' : 'mdi:lightbulb-group-outline',
    )
  return deps.iconTooltipElementValue({
    optionsElement: deps.lightStatisticsIconOptionsElement,
    query: iconTooltipElementCursor,
    currentIcon: iconTooltipElementTarget,
    datasetKey: 'lightStatisticsIconName',
    append: iconTooltipElementPointer,
  })
}

export function positionNavigationIconMenu(deps: IconPickersDeps) {
  if (deps.navigationIconMenuElement.hidden) return
  const parentBounds = deps.navigationIconButtonElement.parentElement.getBoundingClientRect(),
    iconTooltipMarginPx = 5,
    iconTooltipGapPx = 8,
    availableSize = window.innerHeight - parentBounds.bottom - iconTooltipMarginPx - iconTooltipGapPx,
    measuredBoundsState = parentBounds.top - iconTooltipMarginPx - iconTooltipGapPx,
    iconTooltipElementSource = availableSize >= 250 || availableSize >= measuredBoundsState,
    clampedLower = Math.max(150, Math.min(390, iconTooltipElementSource ? availableSize : measuredBoundsState))
  ;(deps.navigationIconMenuElement.style.left =
    clampNumber2(
      parentBounds.left,
      iconTooltipGapPx,
      Math.max(iconTooltipGapPx, window.innerWidth - parentBounds.width - iconTooltipGapPx),
    ) + 'px'),
    (deps.navigationIconMenuElement.style.top = iconTooltipElementSource
      ? parentBounds.bottom + iconTooltipMarginPx + 'px'
      : Math.max(iconTooltipGapPx, parentBounds.top - clampedLower - iconTooltipMarginPx) + 'px'),
    (deps.navigationIconMenuElement.style.width = parentBounds.width + 'px'),
    (deps.navigationIconMenuElement.style.maxHeight = clampedLower + 'px'),
    (deps.navigationIconOptionsElement.style.maxHeight = Math.max(90, clampedLower - 57) + 'px')
}

export function positionIbeIconMenu(deps: IconPickersDeps) {
  if (deps.ibeIconMenuElement.hidden) return
  const parentBoundsState = deps.ibeIconButtonElement.parentElement.getBoundingClientRect(),
    iconTooltipStateValue = 5,
    iconTooltipStateConfig = 8,
    availableSizeState = window.innerHeight - parentBoundsState.bottom - iconTooltipStateValue - iconTooltipStateConfig,
    measuredBoundsValue = parentBoundsState.top - iconTooltipStateValue - iconTooltipStateConfig,
    iconTooltipElementOrigin = availableSizeState >= 250 || availableSizeState >= measuredBoundsValue,
    clampedLowerState = Math.max(
      150,
      Math.min(390, iconTooltipElementOrigin ? availableSizeState : measuredBoundsValue),
    )
  ;(deps.ibeIconMenuElement.style.left =
    clampNumber2(
      parentBoundsState.left,
      iconTooltipStateConfig,
      Math.max(iconTooltipStateConfig, window.innerWidth - parentBoundsState.width - iconTooltipStateConfig),
    ) + 'px'),
    (deps.ibeIconMenuElement.style.top = iconTooltipElementOrigin
      ? parentBoundsState.bottom + iconTooltipStateValue + 'px'
      : Math.max(iconTooltipStateConfig, parentBoundsState.top - clampedLowerState - iconTooltipStateValue) + 'px'),
    (deps.ibeIconMenuElement.style.width = parentBoundsState.width + 'px'),
    (deps.ibeIconMenuElement.style.maxHeight = clampedLowerState + 'px'),
    (deps.ibeIconOptionsElement.style.maxHeight = Math.max(90, clampedLowerState - 57) + 'px')
}

export function positionIconButtonIconMenu(deps: IconPickersDeps) {
  if (deps.iconButtonIconMenuElement.hidden) return
  const parentBoundsValue = deps.iconButtonIconButtonElement.parentElement.getBoundingClientRect(),
    iconTooltipStateRef = 5,
    iconTooltipStateEntry = 8,
    availableSizeValue = window.innerHeight - parentBoundsValue.bottom - iconTooltipStateRef - iconTooltipStateEntry,
    measuredBoundsConfig = parentBoundsValue.top - iconTooltipStateRef - iconTooltipStateEntry,
    iconTooltipElementDraft = availableSizeValue >= 250 || availableSizeValue >= measuredBoundsConfig,
    clampedLowerValue = Math.max(
      150,
      Math.min(390, iconTooltipElementDraft ? availableSizeValue : measuredBoundsConfig),
    )
  ;(deps.iconButtonIconMenuElement.style.left =
    clampNumber2(
      parentBoundsValue.left,
      iconTooltipStateEntry,
      Math.max(iconTooltipStateEntry, window.innerWidth - parentBoundsValue.width - iconTooltipStateEntry),
    ) + 'px'),
    (deps.iconButtonIconMenuElement.style.top = iconTooltipElementDraft
      ? parentBoundsValue.bottom + iconTooltipStateRef + 'px'
      : Math.max(iconTooltipStateEntry, parentBoundsValue.top - clampedLowerValue - iconTooltipStateRef) + 'px'),
    (deps.iconButtonIconMenuElement.style.width = parentBoundsValue.width + 'px'),
    (deps.iconButtonIconMenuElement.style.maxHeight = clampedLowerValue + 'px'),
    (deps.iconButtonIconOptionsElement.style.maxHeight = Math.max(90, clampedLowerValue - 57) + 'px')
}

export function layoutTitleButtonIconMenu(deps: IconPickersDeps) {
  if (deps.titleButtonIconMenuElement.hidden) return
  const parentBoundsConfig = deps.titleButtonIconButtonElement.parentElement.getBoundingClientRect(),
    relatedPopupMarginPx = 5,
    relatedPopupGapPx = 8,
    availableSizeConfig = window.innerHeight - parentBoundsConfig.bottom - relatedPopupMarginPx - relatedPopupGapPx,
    measuredBoundsRef = parentBoundsConfig.top - relatedPopupMarginPx - relatedPopupGapPx,
    relatedPopupElementState = availableSizeConfig >= 250 || availableSizeConfig >= measuredBoundsRef,
    clampedLowerConfig = Math.max(
      150,
      Math.min(390, relatedPopupElementState ? availableSizeConfig : measuredBoundsRef),
    )
  ;(deps.titleButtonIconMenuElement.style.left =
    clampNumber2(
      parentBoundsConfig.left,
      relatedPopupGapPx,
      Math.max(relatedPopupGapPx, window.innerWidth - parentBoundsConfig.width - relatedPopupGapPx),
    ) + 'px'),
    (deps.titleButtonIconMenuElement.style.top = relatedPopupElementState
      ? parentBoundsConfig.bottom + relatedPopupMarginPx + 'px'
      : Math.max(relatedPopupGapPx, parentBoundsConfig.top - clampedLowerConfig - relatedPopupMarginPx) + 'px'),
    (deps.titleButtonIconMenuElement.style.width = parentBoundsConfig.width + 'px'),
    (deps.titleButtonIconMenuElement.style.maxHeight = clampedLowerConfig + 'px'),
    (deps.titleButtonIconOptionsElement.style.maxHeight = Math.max(90, clampedLowerConfig - 57) + 'px')
}

/** 把 M 里每个「deps 首参实现」映射成「去掉 deps 的同形函数」。 */
type BoundDeps<M> = {
  [K in keyof M]: M[K] extends (deps: never, ...args: infer A) => infer R ? (...args: A) => R : never
}

/** 运行期只关心「能接收 deps + 任意实参」，具体形状由 `BoundDeps` 在类型层给出。 */
type LooseImpl<D> = (deps: D, ...args: never[]) => unknown

/**
 * 生成一个「deps 域绑定器」。
 *
 * @param getDeps 每次调用时取当前 deps 快照的工厂（保持旧包装的「延迟读取」语义）
 * @returns 接受实现表、返回同形绑定函数的函数
 */
export function bindDeps<D>(getDeps: () => D) {
  return <M extends Record<string, (deps: D, ...args: never[]) => unknown>>(impls: M): BoundDeps<M> => {
    const bound: Record<string, (...args: never[]) => unknown> = {}
    for (const key of Object.keys(impls) as (keyof M & string)[]) {
      const impl = impls[key] as unknown as LooseImpl<D>
      bound[key] = (...args: never[]) => impl(getDeps(), ...args)
    }
    return bound as unknown as BoundDeps<M>
  }
}

/* 资源/项目/页面/页脚弹窗的按钮与表单装配。
 *
 * 从 `home/lifecycle/boot.ts` 整块搬出：只读 DOM 句柄与实现函数，
 * 写的是 `editorCtx` 与草稿文档，不回写闭包变量。
 */
export function bindAssetDialogWiring(deps: Record<string, any>): void {
  const {
    addComponentButtonElement,
    applyAssetNaturalSize,
    applyCollectionLayerOrder2,
    clone2,
    closeOtherPickerMenus,
    componentTemplateCloseElement,
    componentTemplateDialogElement,
    componentTemplateListElement,
    coverMotorButtonElement,
    createComponentFromTemplate2,
    discardRecoverySnapshot,
    documentSource,
    editorCtx,
    entityLoadError,
    errorDialogCloseButtonElement,
    errorDialogCloseElement,
    errorDialogConfirmElement,
    errorPhase,
    findAssetById,
    findComponent2,
    handleOperationError,
    hideAssetLargePreview,
    historyEntry,
    historyState,
    ibeAssetButtonElement,
    ibeAssetFolderElement,
    ibeAssetMenuElement,
    ibeAssetOptionsElement,
    ibeAssetSearchElement,
    imageAssetButtonElement,
    imageAssetFolderSelectElement,
    imageAssetMenuElement,
    imageAssetOptionsElement,
    imageAssetSearchInputElement,
    leftFolderName,
    loadNavigationIconOptions,
    measureAssetImageSize,
    mutateDocument,
    newId2,
    nextTemplateInstanceName2,
    pageBackgroundAssetButtonElement,
    pageSelectElement,
    positionEffectAssetMenu,
    positionImageAssetMenu,
    projectSelectElement,
    recoveryDialogElement,
    recoveryDiscardElement,
    recoveryDownloadElement,
    recoveryRestoreElement,
    setRecoverySaveAttempts,
    redoElement,
    refreshComponentDialogScale,
    reloadAssetCatalog,
    renderComponentLists,
    renderComponentTemplates,
    renderEditorWorkspace,
    renderEffectAssetOptions,
    renderImageAssetOptions,
    scheduleAssetPreview,
    selectComponent,
    setComponentScope,
    setEditorMode,
    settleAutoDiagramDialog,
    showDashboardPreviewButtonElement,
    showEditorPreviewButtonElement,
    showPageComponentsElement,
    showPageEditorElement,
    showPopupEditorElement,
    showSharedComponentsElement,
    syncAssetFolderOptions,
    syncDefaultPageAction,
    syncHistoryButtons,
    syncSharedComponentReferenceOrder2,
    undoElement,
    value,
    writeError,
  } = deps
  /**
   * 把选中的资产写进**页面背景**组件（同一份拾取器、不同落点）。
   *
   * 只写 `assetId`，不改 `backgroundSource`：来源由检查器的「内置背景 / 图片」
   * 分段按钮决定，选图入口本身只在来源为 `image` 时可见（与 `onSelect` 同口径）。
   * 页面背景不需要 `fit` / 原始尺寸，所以返回 `true` 让调用方跳过图片控件的尺寸探测。
   */
  const applyPageBackgroundAssetId = (componentId: string, nextAssetId: string): boolean => {
    const selectedComponent = findComponent2(editorCtx.activeProject?.document, componentId)?.component
    if (selectedComponent?.type !== 'page-background') return false
    if (selectedComponent.properties?.backgroundSource !== 'image') return true
    mutateDocument((assetDraftDocument: any) => {
      const backgroundComponent = findComponent2(assetDraftDocument, componentId)?.component
      if (backgroundComponent?.type !== 'page-background') return
      backgroundComponent.properties = {
        ...(backgroundComponent.properties || {}),
        assetId: nextAssetId,
      }
    })
    return true
  }
  /* 图片 / 导图文件夹删除已迁 confirmAction（requestDeleteUserAsset / requestDeleteAssetFolder） */
  /**
   * 开 / 关图片资产拾取器。
   *
   * 抽成函数是为了两个锚点共用：图片检查器（`#image-asset-button`）与页面背景检查器
   * （`#page-background-asset-button`）。里页面背景的「选择图片」用的就是同一个
   * 资产列表，只是锚点换成背景检查器那一格。
   */
  const setImageAssetMenuOpen = async (anchorElement: any, open: boolean) => {
    closeOtherPickerMenus(open ? 'asset' : null)
    imageAssetMenuElement.hidden = !open
    anchorElement.setAttribute('aria-expanded', String(open))
    if (!open) return
    try {
      await reloadAssetCatalog({ refreshInspector: false })
      leftFolderName('image')
    } catch (existingPopupModule: any) {
      handleOperationError(existingPopupModule)
    }
    renderImageAssetOptions(imageAssetSearchInputElement.value)
    positionImageAssetMenu(anchorElement)
    window.requestAnimationFrame(() => {
      positionImageAssetMenu(anchorElement)
      imageAssetSearchInputElement.focus({ preventScroll: true })
    })
  }
  imageAssetButtonElement.addEventListener('click', () => {
    void setImageAssetMenuOpen(imageAssetButtonElement, imageAssetMenuElement.hidden)
  })
  pageBackgroundAssetButtonElement?.addEventListener('click', () => {
    void setImageAssetMenuOpen(pageBackgroundAssetButtonElement, imageAssetMenuElement.hidden)
  })
  imageAssetFolderSelectElement.addEventListener('change', () => {
    ;(editorCtx.imageAssetFolderState = imageAssetFolderSelectElement.value),
      (imageAssetSearchInputElement.value = ''),
      syncAssetFolderOptions('image'),
      renderImageAssetOptions()
  }),
    imageAssetSearchInputElement.addEventListener('input', () =>
      renderImageAssetOptions(imageAssetSearchInputElement.value),
    ),
    imageAssetOptionsElement.addEventListener('pointerover', (popupModuleDraftDocument: any) => {
      const popupModuleDraftPopupElement = popupModuleDraftDocument.target.closest('[data-asset-id]')
      if (
        !popupModuleDraftPopupElement ||
        popupModuleDraftPopupElement.contains(popupModuleDraftDocument.relatedTarget)
      )
        return
      const sn7 = findAssetById(popupModuleDraftPopupElement.dataset.assetId)
      scheduleAssetPreview(sn7, popupModuleDraftPopupElement)
    }),
    imageAssetOptionsElement.addEventListener('pointerleave', hideAssetLargePreview),
    imageAssetOptionsElement.addEventListener('scroll', hideAssetLargePreview),
    imageAssetOptionsElement.addEventListener('click', async (popupModulePopupMatch: any) => {
      const popupModuleExistingElement = popupModulePopupMatch.target.closest('[data-asset-id]')
      if (!popupModuleExistingElement || !editorCtx.selectedComponentId) return
      const popupModuleMatchState = editorCtx.selectedComponentId,
        assetId = popupModuleExistingElement.dataset.assetId
      if ((hideAssetLargePreview(), closeOtherPickerMenus(), !assetId)) {
        mutateDocument((popupModuleMatch: any) => {
          const removedDeviceType = findComponent2(popupModuleMatch, popupModuleMatchState)?.component
          // 页面背景：只是清掉自己的 assetId，不动图片控件的 fit / 原始尺寸。
          removedDeviceType?.type === 'page-background' &&
            (removedDeviceType.properties = {
              ...(removedDeviceType.properties || {}),
              assetId: '',
            })
          !removedDeviceType ||
            removedDeviceType.type !== 'image' ||
            ((removedDeviceType.properties = {
              ...(removedDeviceType.properties || {}),
              fit: 'contain',
            }),
            delete removedDeviceType.properties.assetId,
            delete removedDeviceType.properties.naturalWidth,
            delete removedDeviceType.properties.naturalHeight)
        })
        return
      }
      if (applyPageBackgroundAssetId(popupModuleMatchState, assetId)) return
      const sn8 = findAssetById(assetId)
      if (sn8)
        try {
          const em2 = await measureAssetImageSize(sn8)
          mutateDocument((remainingPopupPropertiesState: any) => {
            const remainingPopupProperties = findComponent2(
              remainingPopupPropertiesState,
              popupModuleMatchState,
            )?.component
            !remainingPopupProperties ||
              remainingPopupProperties.type !== 'image' ||
              applyAssetNaturalSize(remainingPopupProperties, assetId, em2)
          })
        } catch (caughtErrorFlag: any) {
          handleOperationError(caughtErrorFlag)
        }
    }),
    ibeAssetButtonElement.addEventListener('click', async () => {
      const hidden14 = ibeAssetMenuElement.hidden
      if (
        (closeOtherPickerMenus(hidden14 ? 'ibe-asset' : null),
        (ibeAssetMenuElement.hidden = !hidden14),
        ibeAssetButtonElement.setAttribute('aria-expanded', String(hidden14)),
        !!hidden14)
      ) {
        try {
          await reloadAssetCatalog({
            refreshInspector: false,
          }),
            leftFolderName('ibe')
        } catch (caughtErrorSlot: any) {
          handleOperationError(caughtErrorSlot)
        }
        renderEffectAssetOptions(ibeAssetSearchElement.value),
          positionEffectAssetMenu(),
          window.requestAnimationFrame(() => {
            positionEffectAssetMenu(),
              ibeAssetSearchElement.focus({
                preventScroll: true,
              })
          })
      }
    }),
    ibeAssetFolderElement.addEventListener('change', () => {
      ;(editorCtx.effectAssetFolderState = ibeAssetFolderElement.value),
        (ibeAssetSearchElement.value = ''),
        syncAssetFolderOptions('ibe'),
        renderEffectAssetOptions()
    }),
    ibeAssetSearchElement.addEventListener('input', () => renderEffectAssetOptions(ibeAssetSearchElement.value)),
    ibeAssetOptionsElement.addEventListener('pointerover', (bindDocumentPointerSectionState: any) => {
      const bindDocumentPointerSectionElement = bindDocumentPointerSectionState.target.closest('[data-asset-id]')
      !bindDocumentPointerSectionElement ||
        bindDocumentPointerSectionElement.contains(bindDocumentPointerSectionState.relatedTarget) ||
        scheduleAssetPreview(
          findAssetById(bindDocumentPointerSectionElement.dataset.assetId),
          bindDocumentPointerSectionElement,
          ibeAssetMenuElement,
        )
    }),
    ibeAssetOptionsElement.addEventListener('pointerleave', hideAssetLargePreview),
    ibeAssetOptionsElement.addEventListener('scroll', hideAssetLargePreview),
    ibeAssetOptionsElement.addEventListener('click', async (bindDocumentPointerSection: any) => {
      const popupMenuRectElementElement = bindDocumentPointerSection.target.closest('[data-asset-id]'),
        entryStateKey = editorCtx.selectedComponentId
      if (!popupMenuRectElementElement || !entryStateKey) return
      const assetId2 = popupMenuRectElementElement.dataset.assetId
      hideAssetLargePreview(), closeOtherPickerMenus()
      const sn9 = assetId2 ? findAssetById(assetId2) : null
      let entryStatePath: any = null
      if (sn9)
        try {
          entryStatePath = await measureAssetImageSize(sn9)
        } catch (entryStateText: any) {
          handleOperationError(entryStateText)
          return
        }
      mutateDocument((entryStateCount: any) => {
        const onDocumentPointerdownState = findComponent2(entryStateCount, entryStateKey)?.component
        !onDocumentPointerdownState ||
          onDocumentPointerdownState.type !== 'icon-button-effect' ||
          ((onDocumentPointerdownState.properties = {
            ...(onDocumentPointerdownState.properties || {}),
          }),
          assetId2 && entryStatePath
            ? ((onDocumentPointerdownState.properties.effectAssetId = assetId2),
              (onDocumentPointerdownState.properties.effectNaturalWidth = entryStatePath.width),
              (onDocumentPointerdownState.properties.effectNaturalHeight = entryStatePath.height),
              delete onDocumentPointerdownState.properties.effectWidth,
              delete onDocumentPointerdownState.properties.effectHeight)
            : (delete onDocumentPointerdownState.properties.effectAssetId,
              delete onDocumentPointerdownState.properties.effectNaturalWidth,
              delete onDocumentPointerdownState.properties.effectNaturalHeight))
      })
    }),
    undoElement.addEventListener('click', () => entityLoadError('undo')),
    redoElement.addEventListener('click', () => entityLoadError('redo')),
    recoveryRestoreElement.addEventListener('click', () => {
      // 冲突态不允许直接恢复：服务器已有别处更新，直接盖回去会丢别人的编辑。
      if (editorCtx.recoveryConflict) return
      if (!editorCtx.recoverySnapshot || !editorCtx.activeProject) {
        recoveryDialogElement.close()
        return
      }
      const Ne2 = editorCtx.recoverySnapshot
      // 恢复时把快照里记录的保存尝试接回来，后续保存继续累积指纹。
      setRecoverySaveAttempts(Array.isArray(Ne2.saveAttempts) ? clone2(Ne2.saveAttempts) : [])
      ;(editorCtx.recoverySnapshot = null),
        (editorCtx.recoveryConflict = false),
        (editorCtx.activeProject = {
          ...editorCtx.activeProject,
          document: clone2(Ne2.document),
        }),
        (editorCtx.selectedComponentId = findComponent2(editorCtx.activeProject.document, Ne2.selectedComponentId)
          ? Ne2.selectedComponentId
          : null)
      const onDocumentPointerdownValue = Array.isArray(Ne2.selectedComponentIds)
        ? Ne2.selectedComponentIds.filter((filteredItemsKey: any) =>
            findComponent2(editorCtx.activeProject.document, filteredItemsKey),
          )
        : []
      ;(editorCtx.selectedComponentIdsSet = new Set(
        onDocumentPointerdownValue.length
          ? onDocumentPointerdownValue
          : editorCtx.selectedComponentId
            ? [editorCtx.selectedComponentId]
            : [],
      )),
        (editorCtx.selectionAnchorComponentId = editorCtx.selectedComponentId),
        (historyState.undo = Array.isArray(Ne2.undo) ? clone2(Ne2.undo) : []),
        (historyState.redo = Array.isArray(Ne2.redo) ? clone2(Ne2.redo) : []),
        recoveryDialogElement.close(),
        renderEditorWorkspace(Ne2.selectedPath || null),
        writeError(),
        syncHistoryButtons()
    }),
    recoveryDiscardElement.addEventListener('click', () => {
      discardRecoverySnapshot(editorCtx.activeProject?.projectId),
        (editorCtx.recoverySnapshot = null),
        (editorCtx.recoveryConflict = false),
        setRecoverySaveAttempts([]),
        recoveryDialogElement.close(),
        writeError(),
        syncHistoryButtons()
    }),
    recoveryDownloadElement.addEventListener('click', () => {
      // 冲突时唯一的「保底」出口：把整份未保存副本下载成 JSON，让用户自己核对。
      const downloadedRecovery = editorCtx.recoverySnapshot
      if (!downloadedRecovery || downloadedRecovery.projectId !== editorCtx.activeProject?.projectId) return
      const downloadUrl = URL.createObjectURL(
          new Blob([JSON.stringify({ format: 'ha-bridge-unsaved-recovery-v1', ...downloadedRecovery }, null, 2)], {
            type: 'application/json',
          }),
        ),
        downloadLink = document.createElement('a')
      ;(downloadLink.href = downloadUrl),
        (downloadLink.download = 'HA-Bridge-未保存副本.json'),
        document.body.append(downloadLink),
        downloadLink.click(),
        downloadLink.remove(),
        setTimeout(() => URL.revokeObjectURL(downloadUrl), 0)
    }),
    recoveryDialogElement.addEventListener('cancel', (onDocumentPointerdownConfig: any) =>
      onDocumentPointerdownConfig.preventDefault(),
    ),
    errorDialogCloseElement.addEventListener('click', () => errorDialogCloseButtonElement.close()),
    errorDialogConfirmElement.addEventListener('click', () => errorDialogCloseButtonElement.close()),
    errorDialogCloseButtonElement.addEventListener('click', (onDocumentPointerdownRef: any) => {
      onDocumentPointerdownRef.target === errorDialogCloseButtonElement && errorDialogCloseButtonElement.close()
    }),
    showSharedComponentsElement.addEventListener('click', () => setComponentScope('shared')),
    showPageComponentsElement.addEventListener('click', () => setComponentScope('page')),
    addComponentButtonElement.addEventListener('click', () => {
      addComponentButtonElement.disabled ||
        (renderComponentTemplates(), componentTemplateDialogElement.showModal(), refreshComponentDialogScale())
    }),
    componentTemplateCloseElement.addEventListener('click', () => componentTemplateDialogElement.close()),
    componentTemplateDialogElement.addEventListener('click', (onDocumentPointerdown: any) => {
      onDocumentPointerdown.target === componentTemplateDialogElement && componentTemplateDialogElement.close()
    }),
    componentTemplateListElement.addEventListener('click', (documentPointerDownEvent: any) => {
      const deleteAssetFolderClosestElement = documentPointerDownEvent.target.closest('[data-template-id]'),
        imageAssetFolderMenuElement = pageSelectElement.value
      if (!deleteAssetFolderClosestElement || deleteAssetFolderClosestElement.disabled || !imageAssetFolderMenuElement)
        return
      const Ie7 = editorCtx.componentScopeState,
        jc5 = editorCtx.componentScope,
        effectAssetFolderMenuElement = editorCtx.activeGroupId
          ? findComponent2(editorCtx.activeProject?.document, editorCtx.activeGroupId)
          : null,
        component7 =
          effectAssetFolderMenuElement?.component?.type === 'group' ? effectAssetFolderMenuElement.component : null,
        scope3 = component7 ? effectAssetFolderMenuElement!.scope : jc5,
        scaleInputElements = newId2('component')
      componentTemplateDialogElement.close(),
        (editorCtx.selectedComponentId = scaleInputElements),
        (editorCtx.selectedComponentIdsSet = new Set([scaleInputElements])),
        (editorCtx.selectionAnchorComponentId = scaleInputElements)
      const scaleInputElementsState = mutateDocument((onPopupActionsMenuClickState: any) => {
        const scaleInputCaptureEventState = onPopupActionsMenuClickState.pages.find(
          (scaleInputCaptureEvent: any) => scaleInputCaptureEvent.path === imageAssetFolderMenuElement,
        )
        if (!scaleInputCaptureEventState) throw new Error('当前页面不存在。')
        const popupActionNameState = component7 ? findComponent2(onPopupActionsMenuClickState, component7.id) : null,
          component8 = popupActionNameState?.component?.type === 'group' ? popupActionNameState.component : null,
          sharedComponents3 =
            jc5 === 'shared' ? onPopupActionsMenuClickState.sharedComponents : scaleInputCaptureEventState.components,
          children2 = component8 ? component8.children || (component8.children = []) : sharedComponents3,
          popupActionTargetIdConfig =
            deleteAssetFolderClosestElement.dataset.templateId === 'flow-line'
              ? '流水线条'
              : deleteAssetFolderClosestElement.dataset.templateId === 'scene-mode'
                ? '情景模式'
                : deleteAssetFolderClosestElement.dataset.templateId === 'navigation-button'
                  ? '导航按钮'
                  : deleteAssetFolderClosestElement.dataset.templateId === 'interaction3d'
                    ? '3D 交互'
                    : deleteAssetFolderClosestElement.dataset.templateId === 'floorplan-auto-diagram'
                      ? '户型图自动导图'
                      : deleteAssetFolderClosestElement.dataset.templateId === 'icon-button-effect'
                        ? '图标按钮（效果）'
                        : deleteAssetFolderClosestElement.dataset.templateId === 'title-button'
                          ? '标题按钮'
                          : deleteAssetFolderClosestElement.dataset.templateId === 'light-statistics'
                            ? '数量统计'
                            : deleteAssetFolderClosestElement.dataset.templateId === 'icon-button'
                              ? '图标按钮'
                              : deleteAssetFolderClosestElement.dataset.templateId === 'device-button'
                                ? '设备按钮'
                                : deleteAssetFolderClosestElement.dataset.templateId === 'presence-sensor'
                                  ? '传感器'
                                  : deleteAssetFolderClosestElement.dataset.templateId === 'air-conditioner'
                                    ? '空调 / 浴霸'
                                    : deleteAssetFolderClosestElement.dataset.templateId === 'vacuum-map'
                                      ? '扫地机器人实时地图'
                                      : deleteAssetFolderClosestElement.dataset.templateId === 'camera'
                                        ? '摄像头实时预览'
                                        : deleteAssetFolderClosestElement.dataset.templateId === 'time'
                                          ? '时间'
                                          : deleteAssetFolderClosestElement.dataset.templateId === 'date'
                                            ? '日期'
                                            : deleteAssetFolderClosestElement.dataset.templateId === 'weather'
                                              ? '天气'
                                              : deleteAssetFolderClosestElement.dataset.templateId === 'percentage-bar'
                                                ? '百分比柱状图'
                                                : deleteAssetFolderClosestElement.dataset.templateId === 'line-chart'
                                                  ? '折线图'
                                                  : deleteAssetFolderClosestElement.dataset.templateId === 'panel-frame'
                                                    ? '底图框'
                                                    : deleteAssetFolderClosestElement.dataset.templateId ===
                                                        'event-log-wall'
                                                      ? '即时消息墙'
                                                      : deleteAssetFolderClosestElement.dataset.templateId ===
                                                          'page-background'
                                                        ? '页面背景'
                                                        : '图片',
          scaleInputCaptureEventValue = nextTemplateInstanceName2(children2, popupActionTargetIdConfig),
          scaleInputValueState = createComponentFromTemplate2(deleteAssetFolderClosestElement.dataset.templateId, {
            id: scaleInputElements,
            instanceName: scaleInputCaptureEventValue,
            canvas: onPopupActionsMenuClickState.canvas,
          })
        if (component8) {
          const measuredBoundsOrigin = Number(component8.position?.width || 100),
            measuredBoundsDraft = Number(component8.position?.height || 100),
            scaleInputValue = Number(scaleInputValueState.position?.width || 100),
            scaledPlacements = Number(scaleInputValueState.position?.height || 100)
          scaleInputValueState.position = {
            ...(scaleInputValueState.position || {}),
            x: (measuredBoundsOrigin - scaleInputValue) / 2,
            y: (measuredBoundsDraft - scaledPlacements) / 2,
          }
        }
        if (
          (children2.unshift(scaleInputValueState),
          applyCollectionLayerOrder2(children2),
          scope3 === 'shared' && !component8)
        ) {
          for (const documentChangeEventState of onPopupActionsMenuClickState.pages)
            documentChangeEventState.sharedComponentIds = [
              scaleInputValueState.id,
              ...(documentChangeEventState.sharedComponentIds || []).filter(
                (documentChangeEvent: any) => documentChangeEvent !== scaleInputValueState.id,
              ),
            ]
          syncSharedComponentReferenceOrder2(onPopupActionsMenuClickState)
        }
      }, imageAssetFolderMenuElement)
      deleteAssetFolderClosestElement.dataset.templateId === 'floorplan-auto-diagram' &&
        scaleInputElementsState.then(() => {
          editorCtx.componentScopeState === Ie7 &&
            findComponent2(editorCtx.activeProject?.document, scaleInputElements) &&
            settleAutoDiagramDialog(scaleInputElements, {
              cancelRemovesComponent: true,
            })
        })
    }),
    showEditorPreviewButtonElement.addEventListener('click', () => setEditorMode('edit')),
    showDashboardPreviewButtonElement.addEventListener('click', () => setEditorMode('dashboard')),
    showPageEditorElement.addEventListener('click', () => setEditorMode('edit')),
    showPopupEditorElement.addEventListener('click', () => setEditorMode('popup')),
    projectSelectElement.addEventListener('change', () => {
      if (
        (errorPhase(),
        editorCtx.hasUnsavedChanges &&
          editorCtx.activeProject &&
          projectSelectElement.value !== editorCtx.activeProject.projectId)
      ) {
        ;(projectSelectElement.value = editorCtx.activeProject.projectId),
          loadNavigationIconOptions(projectSelectElement),
          documentSource()
        return
      }
      projectSelectElement.value && historyEntry(projectSelectElement.value).catch(handleOperationError)
    }),
    pageSelectElement.addEventListener('change', () => {
      value(),
        syncDefaultPageAction(),
        (editorCtx.activeGroupId = null),
        editorCtx.editorMode === 'popup' && setEditorMode('edit'),
        editorCtx.editorRenderer?.navigate(pageSelectElement.value),
        editorCtx.dashboardPreviewRenderer?.navigate(pageSelectElement.value)
      const changedScaledPlacements = findComponent2(editorCtx.activeProject?.document, editorCtx.selectedComponentId)
      changedScaledPlacements?.scope === 'page' &&
        changedScaledPlacements.page?.path !== pageSelectElement.value &&
        selectComponent(null),
        renderComponentLists(),
        coverMotorButtonElement()
    })
}

/* 画布框选（pointerdown/move/up）与工作区尺寸观察器。
 *
 * 从 `home/lifecycle/boot.ts` 整块搬出：只读 `editorCtx` 与画布句柄，
 * 写入都落在 `editorCtx.marqueeState` / `editorCtx.selectedComponentIdsSet` 等对象上。
 * 返回 `workspaceResizeObserver`，引导体卸载时仍由 boot 负责断连。
 */

export function bindCanvasMarquee(deps: Record<string, any>): {
  workspaceResizeObserver: ResizeObserver
} {
  const {
    clearComponentSelection,
    clientPointToCanvas,
    collectPageComponentBounds,
    coverMotorButtonElement,
    displayDeviceCountElement,
    editorCanvasElement,
    editorCtx,
    ensureMarqueeOverlay,
    normalizeMarquee,
    pickComponentsInMarquee,
    renderComponentLists,
    resizeWorkspaceCanvas,
    syncCustomPopupStage,
    syncHistoryButtons,
    syncRendererSelection,
  } = deps
  const workspaceResizeObserver = new ResizeObserver(() => {
    resizeWorkspaceCanvas(), syncCustomPopupStage(), editorCtx.dashboardPreviewRenderer?.resize()
  })
  workspaceResizeObserver.observe(displayDeviceCountElement)

  /** 空白画布框选 */
  editorCanvasElement.addEventListener('pointerdown', (marqueeDownEvent: PointerEvent) => {
    if (
      editorCtx.editorMode !== 'edit' ||
      marqueeDownEvent.button !== 0 ||
      editorCtx.editorSpacePanning ||
      (marqueeDownEvent.target as Element).closest(
        '.editable, .hb-transform-handle, .hb-multi-selection, button, input, select, a',
      )
    )
      return
    const canvasWidth = Number(editorCtx.activeProject?.document?.canvas?.width || 2778)
    const canvasHeight = Number(editorCtx.activeProject?.document?.canvas?.height || 1940)
    const start = clientPointToCanvas(
      marqueeDownEvent.clientX,
      marqueeDownEvent.clientY,
      editorCanvasElement,
      canvasWidth,
      canvasHeight,
    )
    const overlay = ensureMarqueeOverlay()
    editorCtx.marqueeState = { startX: start.x, startY: start.y, overlay }
    overlay.hidden = false
    overlay.style.cssText = 'left:0;top:0;width:0;height:0;'
    try {
      editorCanvasElement.setPointerCapture(marqueeDownEvent.pointerId)
    } catch {
      /* ignore */
    }
    marqueeDownEvent.preventDefault()
  })
  editorCanvasElement.addEventListener('pointermove', (marqueeMoveEvent: PointerEvent) => {
    if (!editorCtx.marqueeState || !editorCtx.activeProject) return
    const canvasWidth = Number(editorCtx.activeProject.document.canvas.width || 2778)
    const canvasHeight = Number(editorCtx.activeProject.document.canvas.height || 1940)
    const current = clientPointToCanvas(
      marqueeMoveEvent.clientX,
      marqueeMoveEvent.clientY,
      editorCanvasElement,
      canvasWidth,
      canvasHeight,
    )
    const box = normalizeMarquee(editorCtx.marqueeState.startX, editorCtx.marqueeState.startY, current.x, current.y)
    const scaleX = editorCanvasElement.clientWidth / canvasWidth
    const scaleY = editorCanvasElement.clientHeight / canvasHeight
    editorCtx.marqueeState.overlay.style.left = box.x * scaleX + 'px'
    editorCtx.marqueeState.overlay.style.top = box.y * scaleY + 'px'
    editorCtx.marqueeState.overlay.style.width = box.width * scaleX + 'px'
    editorCtx.marqueeState.overlay.style.height = box.height * scaleY + 'px'
  })
  editorCanvasElement.addEventListener('pointerup', (marqueeUpEvent: PointerEvent) => {
    if (!editorCtx.marqueeState || !editorCtx.activeProject) return
    const canvasWidth = Number(editorCtx.activeProject.document.canvas.width || 2778)
    const canvasHeight = Number(editorCtx.activeProject.document.canvas.height || 1940)
    const end = clientPointToCanvas(
      marqueeUpEvent.clientX,
      marqueeUpEvent.clientY,
      editorCanvasElement,
      canvasWidth,
      canvasHeight,
    )
    const box = normalizeMarquee(editorCtx.marqueeState.startX, editorCtx.marqueeState.startY, end.x, end.y)
    editorCtx.marqueeState.overlay.hidden = true
    editorCtx.marqueeState = null
    try {
      editorCanvasElement.releasePointerCapture(marqueeUpEvent.pointerId)
    } catch {
      /* ignore */
    }
    if (box.width < 4 && box.height < 4) {
      clearComponentSelection()
      syncRendererSelection()
      renderComponentLists()
      coverMotorButtonElement()
      return
    }
    const hitIds = pickComponentsInMarquee(collectPageComponentBounds(), box)
    editorCtx.selectedComponentIdsSet = new Set(hitIds)
    editorCtx.selectedComponentId = hitIds[0] || null
    editorCtx.selectionAnchorComponentId = editorCtx.selectedComponentId
    syncRendererSelection()
    renderComponentLists()
    coverMotorButtonElement()
    syncHistoryButtons()
  })
  return { workspaceResizeObserver }
}

/* 户型图自动导图的 iframe 回传消息分发（ready / floor-state / stopped / error / export）。
 *
 * 从 `home/lifecycle/boot.ts` 整块搬出：661 行 iframe postMessage 处理，只读 DOM 句柄、
 * `editorCtx` 与几个纯函数，不与引导期其余状态共享可变绑定（写入都落在对象/Map 上）。
 * 依赖以单个 deps 袋注入，避免把半个闭包导出成公共类型。
 */

/**
 * 已落盘的构图签名（按组件 id）。iframe 拖动时会持续回传，靠它压掉重复的 `mutateDocument`
 * —— 每次写入都会进撤销栈，不压的话拖一下能塞进几十条历史。
 */
const savedAutoDiagramCameraSignatures = new Map<string, string>()

/**
 * 内嵌自动导图「基础光照」面板的状态文案（原文）。
 *
 * `error` 不在这里：它的文案来自 iframe 回传的 `message`，缺省才回落到通用失败提示。
 */
const BASE_LIGHTING_STATUS_TEXT: Record<string, string> = {
  saved: '当前户型主题光照已保存并同步到导图。',
  saving: '正在保存并同步…',
  ready: '修改会实时同步到当前3D预览。',
}

export function bindFloorplanAutoDiagramMessages(deps: Record<string, any>): void {
  // 依赖名见 boot.ts 的调用点；此处解构一次，正文保持与搬出前逐字一致。
  const {
    AUTO_DIAGRAM_LAYOUT_VERSION,
    applyCollectionLayerOrder2,
    clampNumber2,
    clone2,
    coverMotorButtonElement,
    createComponentFromTemplate2,
    editorCtx,
    findComponent2,
    findComponentLocation2,
    floorplanAutoDiagramFloorSelectElement,
    floorplanAutoDiagramFolderTextInputElement,
    floorplanAutoDiagramOpenStudioButtonElement,
    floorplanAutoDiagramStateByComponentId,
    floorplanAutoDiagramStatusElement,
    floorplanAutoLightingPanelElement,
    floorplanAutoLightingStatusElement,
    handleOperationError,
    lightingPayload,
    mutateDocument,
    newId2,
    normalizeBaseLighting2,
    onWindowMessage,
    openLightingPanel,
    pageSelectElement,
    removeComponent,
    renderComponentLists,
    syncSharedComponentReferenceOrder2,
  } = deps
  /*
   * 构图回传单独一个监听器。
   *
   * 不并进上面那个按 `type` 串联的大 listener：主 listener 已经很长，
   * 再加一种消息会让它同时承担两段无关的解析。这里只认一种消息，分支极少。
   */
  window.addEventListener('message', (cameraStateMessageEvent) => {
    if (cameraStateMessageEvent.origin !== window.location.origin) return
    const cameraStateMessage = cameraStateMessageEvent.data
    if (cameraStateMessage?.type !== 'homeos-floorplan-auto-diagram-camera-state') return
    applyAutoDiagramCameraState(
      {
        componentId: String(cameraStateMessage.componentId || ''),
        source: cameraStateMessageEvent.source,
        camera: cameraStateMessage.camera,
        signatureOf: (snapshot) =>
          autoDiagramCameraSignature(String(cameraStateMessage.floorSelection || ''), snapshot),
        document: () => editorCtx.activeProject?.document,
        findComponent: findComponent2,
        mutate: mutateDocument,
      },
      savedAutoDiagramCameraSignatures,
    )
  })
  function applyBaseLightingStateMessage(data: Record<string, unknown>) {
    const status = String(data.status || '')
    if (status === 'ready' || status === 'saved') {
      editorCtx.baseLightingSettings = normalizeBaseLighting2(data.savedLighting || data.lighting)
      openLightingPanel(data.lighting || editorCtx.baseLightingSettings)
    }
    floorplanAutoLightingPanelElement.setAttribute('aria-busy', status === 'saving' ? 'true' : 'false')
    const statusText =
      status === 'error' ? String(data.message || '光照保存失败，请重试。') : BASE_LIGHTING_STATUS_TEXT[status]
    if (statusText) floorplanAutoLightingStatusElement.textContent = statusText
  }
  window.addEventListener('message', (lightingStateFrameState) => {
    if (lightingStateFrameState.origin !== window.location.origin) return
    const data = lightingStateFrameState.data
    if (data?.type === 'homeos-floorplan-auto-diagram-base-lighting-state') {
      const lightingStateFrame = String(data.componentId || ''),
        gm4 = lightingPayload(lightingStateFrame)
      if (
        !gm4 ||
        lightingStateFrameState.source !== gm4.contentWindow ||
        lightingStateFrame !== editorCtx.baseLightingComponentId
      )
        return
      applyBaseLightingStateMessage(data)
      return
    }
    if (data?.type === 'homeos-floorplan-auto-diagram-ready') {
      const readyComponentId = String(data.componentId || ''),
        readyFrame = document.querySelector<HTMLIFrameElement>(
          '.hb-component[data-component-id="' + CSS.escape(readyComponentId) + '"] .hb-floorplan-auto-diagram-preview',
        )
      if (!readyFrame || lightingStateFrameState.source !== readyFrame.contentWindow) return
      readyFrame.classList.add('is-ready'),
        readyFrame.parentElement?.querySelector('.hb-floorplan-auto-diagram-loading')?.remove()
      const readyComponent = findComponent2(editorCtx.activeProject?.document, readyComponentId)?.component
      if (readyComponent?.type === 'floorplan-auto-diagram') {
        const reportedFloors = (Array.isArray(data.floors) ? data.floors : [])
            .map((floorEntry: any) => ({
              id: String(floorEntry?.id || ''),
              name: String(floorEntry?.name || ''),
            }))
            .filter((validFloor: any) => validFloor.id),
          reportedFloorSelection = String(data.floorSelection || '')
        floorplanAutoDiagramStateByComponentId.set(readyComponentId, {
          floors: reportedFloors,
          selected: reportedFloorSelection,
        })
        const readyProperties = readyComponent.properties || {}
        Object.hasOwn(readyProperties, 'floorSelection') &&
          reportedFloorSelection &&
          readyProperties.floorSelection !== reportedFloorSelection &&
          mutateDocument((floorSyncDraftDocument: any) => {
            const floorSyncComponent = findComponent2(floorSyncDraftDocument, readyComponentId)?.component
            floorSyncComponent?.type === 'floorplan-auto-diagram' &&
              (floorSyncComponent.properties = {
                ...(floorSyncComponent.properties || {}),
                floorSelection: reportedFloorSelection,
              })
          }),
          coverMotorButtonElement(),
          readyFrame.contentWindow!.postMessage(
            {
              type: 'homeos-floorplan-auto-diagram-camera',
              componentId: readyComponentId,
              command: 'restore',
              value: {
                view: readyComponent.properties?.cameraView || 'free',
                mode: readyComponent.properties?.cameraMode || 'orthographic',
                topRotation: Number(readyComponent.properties?.cameraTopRotation || 0),
                focalLength: Number(readyComponent.properties?.cameraFocalLength || 50),
                // 把保存过的构图一并送进 iframe，重开 / 撤销后才回到原视角。
                snapshot: normalizeAutoDiagramCamera(readyComponent.properties?.cameraSnapshot),
              },
            },
            window.location.origin,
          )
      }
      return
    }
    if (data?.type === 'homeos-floorplan-auto-diagram-floor-state') {
      const floorStateComponentId = String(data.componentId || ''),
        floorStateFrame = document.querySelector<HTMLIFrameElement>(
          '.hb-component[data-component-id="' +
            CSS.escape(floorStateComponentId) +
            '"] .hb-floorplan-auto-diagram-preview',
        )
      if (!floorStateFrame || lightingStateFrameState.source !== floorStateFrame.contentWindow) return
      const floorStateFloors = (Array.isArray(data.floors) ? data.floors : [])
          .map((floorStateEntry: any) => ({
            id: String(floorStateEntry?.id || ''),
            name: String(floorStateEntry?.name || ''),
          }))
          .filter((validFloorState: any) => validFloorState.id),
        floorStateSelection = String(data.floorSelection || '')
      floorplanAutoDiagramStateByComponentId.set(floorStateComponentId, {
        floors: floorStateFloors,
        selected: floorStateSelection,
      })
      const floorStateComponent = findComponent2(editorCtx.activeProject?.document, floorStateComponentId)?.component
      floorStateComponent?.type === 'floorplan-auto-diagram' &&
        floorStateSelection &&
        floorStateComponent.properties?.floorSelection !== floorStateSelection &&
        mutateDocument((floorStateDraftDocument: any) => {
          const floorStateComponentInDraft = findComponent2(floorStateDraftDocument, floorStateComponentId)?.component
          floorStateComponentInDraft?.type === 'floorplan-auto-diagram' &&
            (floorStateComponentInDraft.properties = {
              ...(floorStateComponentInDraft.properties || {}),
              floorSelection: floorStateSelection,
            })
        }),
        floorStateComponentId === editorCtx.selectedComponentId && coverMotorButtonElement()
      return
    }
    if (data?.type === 'homeos-floorplan-auto-diagram-stopped') {
      const stoppedComponentId = String(data.componentId || ''),
        stoppedFrame = document.querySelector<HTMLIFrameElement>(
          '.hb-component[data-component-id="' +
            CSS.escape(stoppedComponentId) +
            '"] .hb-floorplan-auto-diagram-preview',
        )
      if (!stoppedFrame || lightingStateFrameState.source !== stoppedFrame.contentWindow) return
      ;(floorplanAutoDiagramOpenStudioButtonElement.disabled = false),
        stoppedComponentId === editorCtx.selectedComponentId &&
          (floorplanAutoDiagramFloorSelectElement.disabled = false),
        (floorplanAutoDiagramOpenStudioButtonElement.textContent = '确定位置大小并后台生成'),
        (floorplanAutoDiagramStatusElement.textContent = data.message || '已停止本次生成。'),
        data.reason === 'rename' && floorplanAutoDiagramFolderTextInputElement.focus()
      return
    }
    if (data?.type === 'homeos-floorplan-auto-diagram-error') {
      const errorComponentId = String(data.componentId || ''),
        errorFrame = document.querySelector<HTMLIFrameElement>(
          '.hb-component[data-component-id="' + CSS.escape(errorComponentId) + '"] .hb-floorplan-auto-diagram-preview',
        )
      if (!errorFrame || lightingStateFrameState.source !== errorFrame.contentWindow) return
      ;(floorplanAutoDiagramOpenStudioButtonElement.disabled = false),
        errorComponentId === editorCtx.selectedComponentId && (floorplanAutoDiagramFloorSelectElement.disabled = false),
        (floorplanAutoDiagramOpenStudioButtonElement.textContent = '确定位置大小并后台生成'),
        (floorplanAutoDiagramStatusElement.textContent = data.message || '后台生成失败，请重试。')
      return
    }
    if (!data || data.type !== 'homeos-floorplan-auto-diagram-export') return
    const exportComponentId = String(data.componentId || ''),
      exportFrame = document.querySelector<HTMLIFrameElement>(
        '.hb-component[data-component-id="' + CSS.escape(exportComponentId) + '"] .hb-floorplan-auto-diagram-preview',
      )
    if (!exportFrame || lightingStateFrameState.source !== exportFrame.contentWindow) return
    const manifest = data.manifest,
      exportFolderId = String(data.folderName || manifest?.exportName || '').trim(),
      exportComponentElementState = data.saved || {
        relativePath: 'exports/' + exportFolderId,
        overwritten: false,
      }
    if (!exportComponentId || !manifest || !exportFolderId) return
    ;(floorplanAutoDiagramOpenStudioButtonElement.disabled = false),
      (floorplanAutoDiagramOpenStudioButtonElement.textContent = '确定位置大小并后台生成'),
      (floorplanAutoDiagramStatusElement.textContent = '已生成，正在置换到仪表盘…')
    const exportComponentElement = exportFrame.closest<HTMLElement>('.hb-component')
    exportComponentElement && (exportComponentElement.hidden = true),
      mutateDocument(
        (exportDraftDocument: any) => {
          let componentLocation = findComponentLocation2(exportDraftDocument, exportComponentId)
          const diagramPage = componentLocation?.component
          if (!diagramPage || diagramPage.type !== 'floorplan-auto-diagram') return null
          const scope2 = componentLocation.scope,
            root = scope2 === 'shared' && componentLocation.root,
            sharedComponents2 =
              scope2 === 'shared'
                ? exportDraftDocument.sharedComponents
                : componentLocation.page?.components || componentLocation.collection,
            autoDiagramComponents: any = [],
            collectAutoDiagramComponents = (componentBranch: any) => {
              for (const branchComponent of componentBranch || [])
                branchComponent?.properties?.autoDiagramFolder === exportFolderId &&
                  autoDiagramComponents.push(branchComponent),
                  collectAutoDiagramComponents(branchComponent?.children)
            }
          collectAutoDiagramComponents(sharedComponents2)
          const baseImagesByRole = new Map<string, any>(
              autoDiagramComponents
                .filter((imageCandidate: any) => imageCandidate.type === 'image')
                .map((imageComponentEntry: any) => [
                  imageComponentEntry.properties?.autoDiagramRole === 'base'
                    ? 'background-with-plan'
                    : String(imageComponentEntry.properties?.autoDiagramRole || ''),
                  imageComponentEntry,
                ]),
            ),
            lightEffectsByKey = new Map<string, any>(
              autoDiagramComponents
                .filter((effectCandidate: any) => effectCandidate.type === 'icon-button-effect')
                .map((lightEffectComponent: any) => {
                  const effectRoleKey = String(lightEffectComponent.properties?.autoDiagramRole || 'light-group'),
                    effectLayerId = String(
                      lightEffectComponent.properties?.autoDiagramLayerId ||
                        lightEffectComponent.properties?.autoDiagramGroupId ||
                        '',
                    )
                  return [effectRoleKey + ':' + effectLayerId, lightEffectComponent]
                }),
            )
          for (const staleComponent of autoDiagramComponents) removeComponent(exportDraftDocument, staleComponent.id)
          if (
            ((componentLocation = findComponentLocation2(exportDraftDocument, exportComponentId)), !componentLocation)
          )
            return null
          const documentWidthPx = Number(exportDraftDocument.canvas?.width || 2778),
            documentHeightPx = Number(exportDraftDocument.canvas?.height || 1940),
            resolutionWidth = Math.max(1, Number(manifest.resolution?.width || diagramPage.position?.width || 1)),
            resolutionHeight = Math.max(1, Number(manifest.resolution?.height || diagramPage.position?.height || 1)),
            sourceLayoutMode = diagramPage.properties?.layoutMode === 'fill' ? 'fill' : 'free',
            diagramPositionValue = diagramPage.position || {},
            diagramScale =
              sourceLayoutMode === 'fill' ? 1 : Math.max(0.01, Math.min(5, Number(diagramPage.style?.scale || 1))),
            sourceWidth = sourceLayoutMode === 'fill' ? documentWidthPx : Number(diagramPositionValue.width || 100),
            sourceHeight = sourceLayoutMode === 'fill' ? documentHeightPx : Number(diagramPositionValue.height || 100),
            scaledWidth = sourceWidth * diagramScale,
            scaledHeight = sourceHeight * diagramScale,
            diagramX =
              sourceLayoutMode === 'fill' ? 0 : Number(diagramPositionValue.x || 0) - (scaledWidth - sourceWidth) / 2,
            diagramY =
              sourceLayoutMode === 'fill' ? 0 : Number(diagramPositionValue.y || 0) - (scaledHeight - sourceHeight) / 2,
            diagramRotation = sourceLayoutMode === 'fill' ? 0 : Number(diagramPositionValue.rotation || 0),
            imageLayerComponents = [
              {
                role: 'background',
                file: manifest.backgroundImage,
                label: '00底图',
                visible: true,
              },
              {
                role: 'floor-plan',
                file: manifest.floorPlanImage,
                label: '00户型图',
                visible: true,
              },
              {
                role: 'background-with-plan',
                file: manifest.baseImage,
                label: '00底图带户型',
                visible: false,
              },
            ]
              .filter((imageSpec) => imageSpec.file)
              .map((layerSpec) => {
                const existingLayerComponent = baseImagesByRole.get(layerSpec.role),
                  layerComponent = existingLayerComponent
                    ? clone2(existingLayerComponent)
                    : createComponentFromTemplate2('image', {
                        id: newId2('component'),
                        instanceName: layerSpec.label,
                        canvas: exportDraftDocument.canvas,
                      })
                return (
                  (layerComponent.position = {
                    ...(layerComponent.position || {}),
                    x: diagramX,
                    y: diagramY,
                    width: scaledWidth,
                    height: scaledHeight,
                    rotation: diagramRotation,
                  }),
                  (layerComponent.style = {
                    ...(layerComponent.style || {}),
                    scale: 1,
                    visible: existingLayerComponent
                      ? existingLayerComponent.style?.visible !== false
                      : layerSpec.visible,
                  }),
                  (layerComponent.bindings = {}),
                  (layerComponent.actions = {}),
                  (layerComponent.properties = {
                    ...(layerComponent.properties || {}),
                    instanceName: layerSpec.label,
                    label: layerSpec.label,
                    assetId: 'studio3d:' + exportFolderId + '/' + layerSpec.file,
                    naturalWidth: resolutionWidth,
                    naturalHeight: resolutionHeight,
                    opacity: 1,
                    fit: 'contain',
                    layoutMode: sourceLayoutMode,
                    autoDiagramFolder: exportFolderId,
                    autoDiagramRole: layerSpec.role,
                    autoDiagramCamera: manifest.camera || null,
                  }),
                  layerComponent
                )
              }),
            backgroundLayer = imageLayerComponents.find(
              (backgroundCandidate) => backgroundCandidate.properties?.autoDiagramRole === 'background',
            ),
            floorPlanLayer = imageLayerComponents.find(
              (floorPlanCandidate) => floorPlanCandidate.properties?.autoDiagramRole === 'floor-plan',
            ),
            baseWithPlanLayer = imageLayerComponents.find(
              (baseWithPlanCandidate) => baseWithPlanCandidate.properties?.autoDiagramRole === 'background-with-plan',
            ),
            preferredBaseLayer = baseWithPlanLayer || floorPlanLayer || backgroundLayer,
            lightGroupSpecs = (Array.isArray(manifest.groups) ? manifest.groups : [])
              .filter((groupEntry: any) => String(groupEntry?.id || groupEntry?.groupId || '') && groupEntry?.file)
              .map((groupSpec: any) => ({
                role: 'light-group',
                id: String(groupSpec.id || groupSpec.groupId || ''),
                name: String(groupSpec.name || groupSpec.note || '灯组'),
                note: String(groupSpec.note || groupSpec.name || '灯组'),
                file: groupSpec.file,
                icon: 'mdi:lightbulb-outline',
                anchor: groupSpec.anchor,
              })),
            screenSpecs = (Array.isArray(manifest.screens) ? manifest.screens : [])
              .filter((screenEntry: any) => String(screenEntry?.id || screenEntry?.itemId || '') && screenEntry?.file)
              .map((screenSpec: any) => ({
                role: 'television',
                id: String(screenSpec.id || screenSpec.itemId || ''),
                name: String(screenSpec.name || '电视画面'),
                note: String(screenSpec.name || '电视画面'),
                file: screenSpec.file,
                icon: 'mdi:television',
                anchor: screenSpec.anchor,
              })),
            vehicleSpecs = (Array.isArray(manifest.vehicles) ? manifest.vehicles : [])
              .filter(
                (vehicleEntry: any) => String(vehicleEntry?.id || vehicleEntry?.itemId || '') && vehicleEntry?.file,
              )
              .map((vehicleSpec: any) => ({
                role: 'vehicle',
                id: String(vehicleSpec.id || vehicleSpec.itemId || ''),
                name: String(vehicleSpec.name || '汽车充电'),
                note: String(vehicleSpec.name || '汽车充电'),
                file: vehicleSpec.file,
                icon: 'mdi:car-electric',
                anchor: vehicleSpec.anchor,
              })),
            overlaySpecs = [...screenSpecs, ...vehicleSpecs, ...lightGroupSpecs],
            diagramCenterX = diagramX + scaledWidth / 2,
            diagramCenterY = diagramY + scaledHeight / 2,
            diagramRotationRad = (diagramRotation * Math.PI) / 180,
            overlayScale = Math.min(scaledWidth / resolutionWidth, scaledHeight / resolutionHeight),
            overlaySourceWidth = resolutionWidth * overlayScale,
            overlaySourceHeight = resolutionHeight * overlayScale,
            placedOverlayAnchors: any = [],
            placeOverlayAnchor = (
              overlaySpecItem: any,
              overlayIndex: any,
              overlayWidthPx: any,
              overlayHeightPx: any,
            ) => {
              const anchorX = Number(overlaySpecItem.anchor?.x),
                anchorY = Number(overlaySpecItem.anchor?.y),
                defaultState = {
                  x: overlaySpecs.length > 1 ? (overlayIndex + 1) / (overlaySpecs.length + 1) : 0.5,
                  y: 0.9,
                },
                preferredAnchor =
                  Number.isFinite(anchorX) && Number.isFinite(anchorY)
                    ? {
                        x: anchorX,
                        y: anchorY,
                      }
                    : defaultState,
                anchorSpacingX = Math.max(0.035, (overlayWidthPx / Math.max(overlaySourceWidth, 1)) * 1.08),
                anchorSpacingY = Math.max(0.045, (overlayHeightPx / Math.max(overlaySourceHeight, 1)) * 1.08),
                anchorCandidates = [[0, 0]]
              for (let ringIndex = 1; ringIndex <= 4; ringIndex += 1)
                anchorCandidates.push(
                  [0, -anchorSpacingY * ringIndex],
                  [anchorSpacingX * ringIndex, 0],
                  [0, anchorSpacingY * ringIndex],
                  [-anchorSpacingX * ringIndex, 0],
                  [anchorSpacingX * ringIndex, -anchorSpacingY * ringIndex],
                  [anchorSpacingX * ringIndex, anchorSpacingY * ringIndex],
                  [-anchorSpacingX * ringIndex, anchorSpacingY * ringIndex],
                  [-anchorSpacingX * ringIndex, -anchorSpacingY * ringIndex],
                )
              let chosenAnchor: any = null
              for (const [offsetX, offsetY] of anchorCandidates) {
                const candidateState = {
                  x: clampNumber2(preferredAnchor.x + offsetX, anchorSpacingX / 2, 1 - anchorSpacingX / 2),
                  y: clampNumber2(preferredAnchor.y + offsetY, anchorSpacingY / 2, 1 - anchorSpacingY / 2),
                }
                if (
                  !placedOverlayAnchors.some(
                    (placedAnchor: any) =>
                      Math.abs(candidateState.x - placedAnchor.x) < (anchorSpacingX + placedAnchor.spacingX) / 2 &&
                      Math.abs(candidateState.y - placedAnchor.y) < (anchorSpacingY + placedAnchor.spacingY) / 2,
                  )
                ) {
                  chosenAnchor = candidateState
                  break
                }
              }
              return (
                (chosenAnchor ||= {
                  x: clampNumber2(defaultState.x, anchorSpacingX / 2, 1 - anchorSpacingX / 2),
                  y: clampNumber2(defaultState.y, anchorSpacingY / 2, 1 - anchorSpacingY / 2),
                }),
                placedOverlayAnchors.push({
                  ...chosenAnchor,
                  spacingX: anchorSpacingX,
                  spacingY: anchorSpacingY,
                }),
                chosenAnchor
              )
            },
            placedEffectComponents = overlaySpecs.map((overlaySpec, overlaySpecIndex) => {
              const existingEffectComponent = lightEffectsByKey.get(overlaySpec.role + ':' + overlaySpec.id),
                effectComponentToPlace = existingEffectComponent
                  ? clone2(existingEffectComponent)
                  : createComponentFromTemplate2('icon-button-effect', {
                      id: newId2('component'),
                      instanceName: overlaySpec.name,
                      canvas: exportDraftDocument.canvas,
                    }),
                savedSceneAnchor = existingEffectComponent?.properties?.autoDiagramSceneAnchor,
                sceneAnchorChanged =
                  !savedSceneAnchor ||
                  Math.abs(Number(savedSceneAnchor.x) - Number(overlaySpec.anchor?.x)) > 0.002 ||
                  Math.abs(Number(savedSceneAnchor.y) - Number(overlaySpec.anchor?.y)) > 0.002,
                layoutVersionStale =
                  !!existingEffectComponent &&
                  Number(existingEffectComponent.properties?.autoDiagramLayoutVersion || 0) <
                    AUTO_DIAGRAM_LAYOUT_VERSION,
                needsLayoutRefresh =
                  !existingEffectComponent ||
                  layoutVersionStale ||
                  (overlaySpec.role === 'light-group' && sceneAnchorChanged)
              let buttonAnchor = existingEffectComponent?.properties?.autoDiagramButtonAnchor || null
              if (needsLayoutRefresh) {
                const placedEffectWidth = Number(effectComponentToPlace.position?.width || documentWidthPx * 0.075),
                  placedEffectHeight = Number(effectComponentToPlace.position?.height || placedEffectWidth),
                  effectScale = Math.max(0.01, Math.min(5, Number(effectComponentToPlace.style?.scale || 1)))
                buttonAnchor = placeOverlayAnchor(
                  overlaySpec,
                  overlaySpecIndex,
                  placedEffectWidth * effectScale,
                  placedEffectHeight * effectScale,
                )
                const sourceAnchorX = -overlaySourceWidth / 2 + buttonAnchor.x * overlaySourceWidth,
                  sourceAnchorY = -overlaySourceHeight / 2 + buttonAnchor.y * overlaySourceHeight,
                  rotatedAnchorX =
                    sourceAnchorX * Math.cos(diagramRotationRad) - sourceAnchorY * Math.sin(diagramRotationRad),
                  rotatedAnchorY =
                    sourceAnchorX * Math.sin(diagramRotationRad) + sourceAnchorY * Math.cos(diagramRotationRad)
                effectComponentToPlace.position = {
                  ...(effectComponentToPlace.position || {}),
                  x: diagramCenterX + rotatedAnchorX - placedEffectWidth / 2,
                  y: diagramCenterY + rotatedAnchorY - placedEffectHeight / 2,
                  rotation: diagramRotation,
                }
              } else {
                if (Number.isFinite(Number(buttonAnchor?.x)) && Number.isFinite(Number(buttonAnchor?.y))) {
                  const existingEffectWidth = Number(effectComponentToPlace.position?.width || documentWidthPx * 0.075),
                    existingEffectHeight = Number(effectComponentToPlace.position?.height || existingEffectWidth),
                    existingEffectScale = Math.max(0.01, Math.min(5, Number(effectComponentToPlace.style?.scale || 1)))
                  placedOverlayAnchors.push({
                    x: Number(buttonAnchor.x),
                    y: Number(buttonAnchor.y),
                    spacingX: Math.max(
                      0.035,
                      ((existingEffectWidth * existingEffectScale) / Math.max(overlaySourceWidth, 1)) * 1.08,
                    ),
                    spacingY: Math.max(
                      0.045,
                      ((existingEffectHeight * existingEffectScale) / Math.max(overlaySourceHeight, 1)) * 1.08,
                    ),
                  })
                }
              }
              if (
                ((effectComponentToPlace.style = {
                  ...(effectComponentToPlace.style || {}),
                  visible: true,
                }),
                (effectComponentToPlace.bindings = {
                  ...(effectComponentToPlace.bindings || {}),
                }),
                !existingEffectComponent && overlaySpec.role === 'light-group')
              ) {
                const lightGroupBinding = diagramPage.bindings?.['lightGroup:' + overlaySpec.id]
                lightGroupBinding?.entityId &&
                  (effectComponentToPlace.bindings.entity = {
                    entityId: lightGroupBinding.entityId,
                  })
              }
              return (
                (effectComponentToPlace.actions = Object.keys(effectComponentToPlace.actions || {}).length
                  ? {
                      ...(effectComponentToPlace.actions || {}),
                    }
                  : {
                      tap: {
                        type: 'toggle',
                      },
                    }),
                (effectComponentToPlace.properties = {
                  ...(effectComponentToPlace.properties || {}),
                  instanceName: overlaySpec.name,
                  label: overlaySpec.name,
                  note: overlaySpec.note,
                  icon: existingEffectComponent?.properties?.icon || overlaySpec.icon,
                  effectAssetId: 'studio3d:' + exportFolderId + '/' + overlaySpec.file,
                  effectNaturalWidth: resolutionWidth,
                  effectNaturalHeight: resolutionHeight,
                  effectReferenceImageId: preferredBaseLayer?.id || '',
                  effectLayoutMode: sourceLayoutMode,
                  effectLeft: (diagramCenterX / documentWidthPx) * 100,
                  effectTop: (diagramCenterY / documentHeightPx) * 100,
                  effectScale: 1,
                  effectRotation: diagramRotation,
                  autoDiagramFolder: exportFolderId,
                  autoDiagramRole: overlaySpec.role,
                  autoDiagramLayerId: overlaySpec.id,
                  autoDiagramSceneAnchor: overlaySpec.anchor || null,
                  autoDiagramButtonAnchor: buttonAnchor,
                  autoDiagramLayoutVersion: AUTO_DIAGRAM_LAYOUT_VERSION,
                  ...(overlaySpec.role === 'light-group'
                    ? {
                        autoDiagramGroupId: overlaySpec.id,
                      }
                    : {}),
                }),
                effectComponentToPlace
              )
            }),
            filteredItemsRef = [floorPlanLayer, backgroundLayer, baseWithPlanLayer].filter(Boolean),
            baseLayerComponents = [...placedEffectComponents, ...filteredItemsRef],
            removedComponentIndex = componentLocation.index
          if (
            (componentLocation.collection.splice(removedComponentIndex, 1, ...baseLayerComponents),
            applyCollectionLayerOrder2(componentLocation.collection),
            root)
          ) {
            const mappedItemsTarget = baseLayerComponents.map((mappedItemsSource) => mappedItemsSource.id)
            for (const spliceResult of exportDraftDocument.pages || []) {
              const selectedPlacedId = spliceResult.sharedComponentIds || [],
                indexOf6 = selectedPlacedId.indexOf(exportComponentId)
              indexOf6 < 0 ||
                (selectedPlacedId.splice(indexOf6, 1, ...mappedItemsTarget),
                (spliceResult.sharedComponentIds = [...new Set(selectedPlacedId)]))
            }
            syncSharedComponentReferenceOrder2(exportDraftDocument)
          }
          return {
            removed: true,
            selectedId:
              (backgroundLayer || floorPlanLayer || baseWithPlanLayer || placedEffectComponents[0])?.id || null,
            buttonCount: placedEffectComponents.length,
            imageCount: filteredItemsRef.length,
          }
        },
        pageSelectElement.value,
        {
          throwOnError: true,
        },
      )
        .then((selectedPlacedIdState: any) => {
          if (!selectedPlacedIdState?.removed) {
            exportComponentElement?.isConnected && (exportComponentElement.hidden = false),
              (floorplanAutoDiagramStatusElement.textContent = '图片已生成，但控件置换失败，请重试。')
            return
          }
          const selectedId = selectedPlacedIdState.selectedId
          ;(editorCtx.selectedComponentId = selectedId),
            (editorCtx.selectedComponentIdsSet = selectedId ? new Set([selectedId]) : new Set()),
            (editorCtx.selectionAnchorComponentId = selectedId),
            editorCtx.editorRenderer?.setSelectedComponents(selectedId ? [selectedId] : [], selectedId),
            renderComponentLists(),
            coverMotorButtonElement(),
            onWindowMessage(exportComponentElementState, selectedPlacedIdState)
        })
        .catch((caughtErrorEntry: any) => {
          exportComponentElement?.isConnected && (exportComponentElement.hidden = false),
            (floorplanAutoDiagramStatusElement.textContent = '图片已生成，但控件置换失败，请重试。'),
            handleOperationError(caughtErrorEntry)
        })
  })
}

/* 四份检查器上下文（图标按钮 / 导航 / 折线图 / 空调）。
 *
 * deps 是引导体传入的 `{ ...homeElements, ...依赖 }`：DOM 句柄与 Map/Set 容器在引导期
 * 就已就绪且不再替换，按值拷贝即可；只有编辑器状态（当前工程、选中集、渲染器）会变，
 * 必须走 getter 实时读取 editorCtx。检查器只读上下文，四份互不共享对象。
 */

interface InspectorContextsBootResult {
  iconButtonInspectorContext: IconButtonInspectorContext
  navigationInspectorContext: NavigationInspectorContext
  lineChartInspectorContext: LineChartInspectorContext
  airConditionerInspectorContext: AirConditionerInspectorContext
}

export function createInspectorContexts(deps: Record<string, any>): InspectorContextsBootResult {
  const { editorCtx } = deps
  const withEditorState = () =>
    ({
      ...deps,
      get activeProject() {
        return editorCtx.activeProject
      },
      get selectedComponentIdsSet() {
        return editorCtx.selectedComponentIdsSet
      },
      get editorRenderer() {
        return editorCtx.editorRenderer
      },
    }) as IconButtonInspectorContext &
      NavigationInspectorContext &
      LineChartInspectorContext &
      AirConditionerInspectorContext
  return {
    iconButtonInspectorContext: withEditorState(),
    navigationInspectorContext: withEditorState(),
    lineChartInspectorContext: withEditorState(),
    airConditionerInspectorContext: withEditorState(),
  }
}

/* 导航/页框/相机/标题按钮/灯光统计的「套用样式」入口与共享引用表。
 *
 * 从 `home/lifecycle/boot.ts` 整块搬出：只读 DOM 句柄与实现函数，
 * 事件处理里写的是 `editorCtx` / 文档对象，不回写闭包变量。
 */
export function bindNavigationStyleWiring(deps: Record<string, any>): void {
  const {
    actionNeedsCurrentEntity2,
    addLightStatisticsEntity,
    airConditionerApplyStyleElement,
    airConditionerBaselineByComponentId,
    applyCameraDimensionChange,
    applyEffectAssetDimensionChange,
    applyFlowLineStyle2,
    applyLineChartDimensionChange,
    applyPercentageBarChange2,
    cameraApplyStyleElement,
    closeOtherPickerMenus,
    closePickerMenu,
    copyTextToClipboard,
    coverMotorButtonElement,
    devicesByDeviceId,
    editorCtx,
    effectIconName,
    entitiesByEntityId,
    entryStateRecord,
    findComponent2,
    findElement,
    handleOperationError,
    ibeApplyStyleElement,
    ibeIconButtonElement,
    ibeIconCopyElement,
    ibeIconMenuElement,
    ibeIconOptionsElement,
    ibeIconSearchElement,
    iconButtonApplyStyleElement,
    iconButtonBaselineByComponentId,
    iconButtonEffectBaselineByComponentId,
    iconButtonIconButtonElement,
    iconButtonIconCopyElement,
    iconButtonIconMenuElement,
    iconButtonIconOptionsElement,
    iconButtonIconSearchElement,
    iconTooltipElementBuffer,
    iconTooltipElementCount,
    iconTooltipElementFlag,
    iconTooltipElementStep,
    iconTooltipElementStore,
    imageAssetClickEvent,
    imageAssetMeasureError,
    imageEntityButtonElement,
    imageEntityMenuElement,
    imageEntityOptionsElement,
    imageEntitySearchElement,
    layoutTitleButtonIconMenu,
    lightStatisticsEntityButtonElement,
    lightStatisticsEntityConfirmElement,
    lightStatisticsEntityListElement,
    lightStatisticsEntityMenuElement,
    lightStatisticsEntityOptionsElement,
    lightStatisticsEntityPendingElement,
    lightStatisticsEntitySearchElement,
    lightStatisticsIconButtonElement,
    lightStatisticsIconCopyElement,
    lightStatisticsIconMenuElement,
    lightStatisticsIconOptionsElement,
    lightStatisticsIconSearchElement,
    lineChartApplyStyleButtonElement,
    manualRelatedEntityConfig2,
    mutateDocument,
    navigationApplyStyleElement,
    navigationButtonSavedSettingsByComponentId,
    navigationIconButtonElement,
    navigationIconCopyElement,
    navigationIconMenuElement,
    navigationIconOptionsElement,
    navigationIconSearchElement,
    navigationLabelTextInputElement,
    navigationStyleApplyCancelElement,
    navigationStyleApplyCloseElement,
    navigationStyleApplyConfirmElement,
    navigationStyleApplyDialogElement,
    navigationStyleApplyMessageElement,
    navigationStyleApplyPropertiesElement,
    navigationStyleApplyTargetsElement,
    normalizeSensorKind,
    onComponentTemplateDialogClick,
    onErrorDialogCloseButtonClick,
    onIconButtonEffectAssetFolderSelectChange,
    onImageAssetUploadButtonClick,
    onShowSharedComponentsButtonClick,
    openAirConditionerStyleApplyDialog,
    openCameraStyleApplyDialog,
    openIconButtonEffectStyleApplyDialog,
    openIconButtonStyleApplyDialog,
    openNavigationStyleApplyDialog,
    openTitleButtonStyleApplyDialog,
    panelFrameApplyStyleButtonElement,
    panelFrameBaselineByComponentId,
    percentageBarDefaults2,
    positionIbeIconMenu,
    positionIconButtonIconMenu,
    positionLightStatisticsEntityMenu,
    positionLightStatisticsIconMenu,
    positionNavigationIconMenu,
    recoveredComponentId,
    refreshImageAssetPickerPreview,
    relatedPopupContext2,
    removeLightStatisticsEntityAt,
    removedComponent,
    renderLightStatisticsEntityOptions,
    renderRelatedPopupEntityOptions,
    resetStyleApplyBaselines,
    setPickerButtonLabel,
    showLightStatisticsMessage,
    titleButtonApplyStyleElement,
    titleButtonIconButtonElement,
    titleButtonIconCopyElement,
    titleButtonIconMenuElement,
    titleButtonIconOptionsElement,
    titleButtonIconSearchElement,
  } = deps
  navigationApplyStyleElement.addEventListener('click', openNavigationStyleApplyDialog),
    panelFrameApplyStyleButtonElement.addEventListener('click', imageAssetClickEvent),
    cameraApplyStyleElement.addEventListener('click', openCameraStyleApplyDialog),
    titleButtonApplyStyleElement.addEventListener('click', openTitleButtonStyleApplyDialog),
    lineChartApplyStyleButtonElement.addEventListener('click', imageAssetMeasureError),
    ibeApplyStyleElement.addEventListener('click', openIconButtonEffectStyleApplyDialog),
    iconButtonApplyStyleElement.addEventListener('click', openIconButtonStyleApplyDialog),
    airConditionerApplyStyleElement.addEventListener('click', openAirConditionerStyleApplyDialog),
    navigationStyleApplyCloseElement.addEventListener('click', () => navigationStyleApplyDialogElement.close()),
    navigationStyleApplyCancelElement.addEventListener('click', () => navigationStyleApplyDialogElement.close()),
    navigationStyleApplyDialogElement.addEventListener('click', (onImageAssetButtonClickState: any) => {
      onImageAssetButtonClickState.target === navigationStyleApplyDialogElement &&
        navigationStyleApplyDialogElement.close()
    }),
    navigationStyleApplyDialogElement.addEventListener('close', () => {
      // 结束会话：清 5 张 baseline，避免下次打开沿用旧控件快照。
      resetStyleApplyBaselines(
        {
          editorCtx,
          airConditionerBaselineByComponentId,
          iconButtonBaselineByComponentId,
          iconButtonEffectBaselineByComponentId,
          navigationButtonSavedSettingsByComponentId,
          panelFrameBaselineByComponentId,
        },
        navigationStyleApplyDialogElement,
      )
    }),
    navigationStyleApplyConfirmElement.addEventListener('click', () => {
      // 会话守卫：异步写入回来时若已经切项目，就不能再对旧控件打脉冲/改选中态。
      const styleApplySessionProjectId = editorCtx.activeProject?.projectId,
        templateItemElementState = editorCtx.appliedStyleRecord?.sourceId,
        isImageAssetMenuHiddenState = editorCtx.appliedStyleRecord?.type,
        mappedItemsMode = [
          ...navigationStyleApplyPropertiesElement.querySelectorAll('[data-navigation-style-property]:checked'),
        ].map((imageAssetCatalogErrorElement) => imageAssetCatalogErrorElement.dataset.navigationStyleProperty),
        mappedItemsLevel = [
          ...navigationStyleApplyTargetsElement.querySelectorAll('[data-navigation-target-id]:checked'),
        ].map(
          (onImageAssetFolderSelectChangeElement) => onImageAssetFolderSelectChangeElement.dataset.navigationTargetId,
        )
      if (!templateItemElementState || !mappedItemsMode.length || !mappedItemsLevel.length) {
        const templatePagePathState =
          isImageAssetMenuHiddenState === 'percentage-bar'
            ? '百分比柱状图'
            : isImageAssetMenuHiddenState === 'flow-line'
              ? '流水线条'
              : isImageAssetMenuHiddenState === 'panel-frame'
                ? '底图框'
                : isImageAssetMenuHiddenState === 'camera'
                  ? '摄像头实时预览'
                  : isImageAssetMenuHiddenState === 'title-button'
                    ? '标题按钮'
                    : isImageAssetMenuHiddenState === 'air-conditioner'
                      ? '空调'
                      : isImageAssetMenuHiddenState === 'line-chart'
                        ? '折线图'
                        : isImageAssetMenuHiddenState === 'icon-button-effect'
                          ? '图标按钮（效果）'
                          : isImageAssetMenuHiddenState === 'icon-button'
                            ? '图标按钮'
                            : isImageAssetMenuHiddenState === 'device-button'
                              ? '设备按钮'
                              : isImageAssetMenuHiddenState === 'presence-sensor'
                                ? '传感器'
                                : isImageAssetMenuHiddenState === 'scene-mode'
                                  ? '情景模式'
                                  : '导航按钮'
        ;(navigationStyleApplyMessageElement.textContent =
          '请至少选择一项修改和一个目标' + templatePagePathState + '。'),
          (navigationStyleApplyMessageElement.hidden = false)
        return
      }
      navigationStyleApplyDialogElement.close(),
        mutateDocument((onImageAssetSearchInputInputState: any) => {
          const templatePagePath = findComponent2(
            onImageAssetSearchInputInputState,
            templateItemElementState,
          )?.component
          if (!(!templatePagePath || templatePagePath.type !== isImageAssetMenuHiddenState))
            for (const onImageAssetOptionsPointeroverState of mappedItemsLevel) {
              const currentComponentScope = findComponent2(
                onImageAssetSearchInputInputState,
                onImageAssetOptionsPointeroverState,
              )?.component
              if (
                !(!currentComponentScope || currentComponentScope.type !== isImageAssetMenuHiddenState) &&
                !(
                  isImageAssetMenuHiddenState === 'presence-sensor' &&
                  normalizeSensorKind(currentComponentScope) !== normalizeSensorKind(templatePagePath)
                )
              ) {
                for (const imageAssetPointerOverEventState of mappedItemsMode)
                  isImageAssetMenuHiddenState === 'flow-line'
                    ? applyFlowLineStyle2(templatePagePath, currentComponentScope, [imageAssetPointerOverEventState])
                    : isImageAssetMenuHiddenState === 'panel-frame'
                      ? applyEffectAssetDimensionChange(
                          templatePagePath,
                          currentComponentScope,
                          imageAssetPointerOverEventState,
                        )
                      : isImageAssetMenuHiddenState === 'camera'
                        ? applyCameraDimensionChange(
                            templatePagePath,
                            currentComponentScope,
                            imageAssetPointerOverEventState,
                          )
                        : isImageAssetMenuHiddenState === 'title-button'
                          ? onErrorDialogCloseButtonClick(
                              templatePagePath,
                              currentComponentScope,
                              imageAssetPointerOverEventState,
                            )
                          : isImageAssetMenuHiddenState === 'line-chart'
                            ? applyLineChartDimensionChange(
                                templatePagePath,
                                currentComponentScope,
                                imageAssetPointerOverEventState,
                              )
                            : isImageAssetMenuHiddenState === 'percentage-bar'
                              ? applyPercentageBarChange2(
                                  currentComponentScope,
                                  {
                                    property: imageAssetPointerOverEventState,
                                    value:
                                      templatePagePath.properties?.[imageAssetPointerOverEventState] ??
                                      (percentageBarDefaults2 as any)[imageAssetPointerOverEventState],
                                  },
                                  onImageAssetSearchInputInputState.canvas,
                                )
                              : isImageAssetMenuHiddenState === 'icon-button-effect'
                                ? recoveredComponentId(
                                    templatePagePath,
                                    currentComponentScope,
                                    imageAssetPointerOverEventState,
                                  )
                                : isImageAssetMenuHiddenState === 'air-conditioner'
                                  ? onComponentTemplateDialogClick(
                                      templatePagePath,
                                      currentComponentScope,
                                      imageAssetPointerOverEventState,
                                    )
                                  : ['icon-button', 'device-button', 'presence-sensor'].includes(
                                        isImageAssetMenuHiddenState,
                                      )
                                    ? onShowSharedComponentsButtonClick(
                                        templatePagePath,
                                        currentComponentScope,
                                        imageAssetPointerOverEventState,
                                      )
                                    : onIconButtonEffectAssetFolderSelectChange(
                                        templatePagePath,
                                        currentComponentScope,
                                        imageAssetPointerOverEventState,
                                      )
              }
            }
        }).then(() => {
          if (editorCtx.activeProject?.projectId !== styleApplySessionProjectId) return
          if (isImageAssetMenuHiddenState === 'flow-line') {
            const flowLineApplyStyleElement = findElement('#flow-line-apply-style'),
              stylePulseByButton = (editorCtx.styleApplyPulseByButton ??= new Map()),
              previousFlowPulse = flowLineApplyStyleElement
                ? stylePulseByButton.get(flowLineApplyStyleElement)
                : undefined
            previousFlowPulse && window.clearTimeout(previousFlowPulse),
              flowLineApplyStyleElement?.classList.add('applied'),
              flowLineApplyStyleElement &&
                stylePulseByButton.set(
                  flowLineApplyStyleElement,
                  window.setTimeout(() => {
                    stylePulseByButton.delete(flowLineApplyStyleElement),
                      flowLineApplyStyleElement.classList.remove('applied'),
                      editorCtx.selectedComponentId === templateItemElementState && coverMotorButtonElement()
                  }, 1800),
                )
            return
          }
          if (isImageAssetMenuHiddenState === 'percentage-bar') {
            coverMotorButtonElement()
            return
          }
          const $c2 =
            isImageAssetMenuHiddenState === 'panel-frame'
              ? panelFrameApplyStyleButtonElement
              : isImageAssetMenuHiddenState === 'camera'
                ? cameraApplyStyleElement
                : isImageAssetMenuHiddenState === 'title-button'
                  ? titleButtonApplyStyleElement
                  : isImageAssetMenuHiddenState === 'air-conditioner'
                    ? airConditionerApplyStyleElement
                    : isImageAssetMenuHiddenState === 'line-chart'
                      ? lineChartApplyStyleButtonElement
                      : isImageAssetMenuHiddenState === 'icon-button-effect'
                        ? ibeApplyStyleElement
                        : ['icon-button', 'device-button', 'presence-sensor'].includes(isImageAssetMenuHiddenState)
                          ? iconButtonApplyStyleElement
                          : navigationApplyStyleElement
          {
            const stylePulseByButton = (editorCtx.styleApplyPulseByButton ??= new Map()),
              previousPulse = stylePulseByButton.get($c2)
            previousPulse && window.clearTimeout(previousPulse), $c2.classList.add('applied')
            stylePulseByButton.set(
              $c2,
              window.setTimeout(() => {
                stylePulseByButton.delete($c2),
                  $c2.classList.remove('applied'),
                  editorCtx.selectedComponentId === templateItemElementState && coverMotorButtonElement()
              }, 1800),
            )
          }
        })
    }),
    navigationIconButtonElement.addEventListener('click', () => {
      const hidden5 = navigationIconMenuElement.hidden
      closeOtherPickerMenus(hidden5 ? 'navigation-icon' : null),
        (navigationIconMenuElement.hidden = !hidden5),
        navigationIconButtonElement.setAttribute('aria-expanded', String(hidden5)),
        hidden5 &&
          iconTooltipElementCount(navigationIconSearchElement.value)
            .then(() => {
              positionNavigationIconMenu(),
                navigationIconSearchElement.focus({
                  preventScroll: true,
                })
            })
            .catch(handleOperationError)
    }),
    navigationIconCopyElement.addEventListener('click', async () => {
      const activeGroupEntry = removedComponent()?.properties?.icon || ''
      if (activeGroupEntry)
        try {
          await copyTextToClipboard(activeGroupEntry),
            window.clearTimeout(editorCtx.navigationIconCopiedTimeoutId),
            navigationIconCopyElement.classList.add('copied'),
            (editorCtx.navigationIconCopiedTimeoutId = window.setTimeout(
              () => navigationIconCopyElement.classList.remove('copied'),
              1200,
            ))
        } catch (caughtErrorRecord: any) {
          handleOperationError(caughtErrorRecord)
        }
    }),
    navigationIconSearchElement.addEventListener('input', () => {
      window.clearTimeout(editorCtx.navigationIconSearchDebounceTimeoutId),
        (editorCtx.navigationIconSearchDebounceTimeoutId = window.setTimeout(() => {
          iconTooltipElementCount(navigationIconSearchElement.value).catch(handleOperationError)
        }, 160))
    }),
    navigationIconOptionsElement.addEventListener('click', (onImageAssetOptionsClickState: any) => {
      const activeGroupChildComponentElement = onImageAssetOptionsClickState.target.closest('[data-icon-name]'),
        activeGroupChildComponent = editorCtx.selectedComponentId
      if (!activeGroupChildComponentElement || !activeGroupChildComponent) return
      const iconName = activeGroupChildComponentElement.dataset.iconName
      closeOtherPickerMenus(),
        mutateDocument((imageAssetClickEventState: any) => {
          const templateTargetScope = findComponent2(imageAssetClickEventState, activeGroupChildComponent)?.component
          if (!templateTargetScope || !navigationLabelTextInputElement(templateTargetScope)) return
          const $e9 = entryStateRecord(templateTargetScope, 'icon'),
            newComponentId = entryStateRecord(templateTargetScope, 'iconVisible')
          ;(templateTargetScope.properties = {
            ...(templateTargetScope.properties || {}),
            icon: iconName,
            iconVisible: !!iconName,
          }),
            onImageAssetUploadButtonClick(
              activeGroupChildComponent,
              'icon',
              $e9,
              entryStateRecord(templateTargetScope, 'icon'),
            ),
            onImageAssetUploadButtonClick(
              activeGroupChildComponent,
              'iconVisible',
              newComponentId,
              entryStateRecord(templateTargetScope, 'iconVisible'),
            )
        })
    }),
    ibeIconButtonElement.addEventListener('click', () => {
      const hidden6 = ibeIconMenuElement.hidden
      closeOtherPickerMenus(hidden6 ? 'ibe-icon' : null),
        (ibeIconMenuElement.hidden = !hidden6),
        ibeIconButtonElement.setAttribute('aria-expanded', String(hidden6)),
        hidden6 &&
          iconTooltipElementFlag(ibeIconSearchElement.value)
            .then(() => {
              positionIbeIconMenu(),
                ibeIconSearchElement.focus({
                  preventScroll: true,
                })
            })
            .catch(handleOperationError)
    }),
    ibeIconCopyElement.addEventListener('click', async () => {
      const createdInstanceTotal = removedComponent()?.properties?.icon || ''
      if (createdInstanceTotal)
        try {
          await copyTextToClipboard(createdInstanceTotal),
            window.clearTimeout(editorCtx.effectIconCopiedTimeoutId),
            ibeIconCopyElement.classList.add('copied'),
            (editorCtx.effectIconCopiedTimeoutId = window.setTimeout(
              () => ibeIconCopyElement.classList.remove('copied'),
              1200,
            ))
        } catch (createComponentPromise: any) {
          handleOperationError(createComponentPromise)
        }
    }),
    ibeIconSearchElement.addEventListener('input', () => {
      window.clearTimeout(editorCtx.effectIconSearchDebounceTimeoutId),
        (editorCtx.effectIconSearchDebounceTimeoutId = window.setTimeout(
          () => iconTooltipElementFlag(ibeIconSearchElement.value).catch(handleOperationError),
          160,
        ))
    }),
    ibeIconOptionsElement.addEventListener('click', (createComponentPromiseState: any) => {
      const createComponentPromiseElement = createComponentPromiseState.target.closest('[data-icon-name]'),
        imageAssetIdState = editorCtx.selectedComponentId
      if (!createComponentPromiseElement || !imageAssetIdState) return
      const iconName2 = createComponentPromiseElement.dataset.iconName
      closeOtherPickerMenus(),
        mutateDocument((imageAssetDraftDocumentState: any) => {
          const templateDraftDocumentState = findComponent2(imageAssetDraftDocumentState, imageAssetIdState)?.component
          !templateDraftDocumentState ||
            templateDraftDocumentState.type !== 'icon-button-effect' ||
            (templateDraftDocumentState.properties = {
              ...(templateDraftDocumentState.properties || {}),
              icon: iconName2,
            })
        })
    }),
    iconButtonIconButtonElement.addEventListener('click', () => {
      const hidden7 = iconButtonIconMenuElement.hidden
      closeOtherPickerMenus(hidden7 ? 'icon-button-icon' : null),
        (iconButtonIconMenuElement.hidden = !hidden7),
        iconButtonIconButtonElement.setAttribute('aria-expanded', String(hidden7)),
        hidden7 &&
          iconTooltipElementStep(iconButtonIconSearchElement.value)
            .then(() => {
              positionIconButtonIconMenu(),
                iconButtonIconSearchElement.focus({
                  preventScroll: true,
                })
            })
            .catch(handleOperationError)
    }),
    iconButtonIconCopyElement.addEventListener('click', async () => {
      const createdInstanceFlag = removedComponent()?.properties?.icon || ''
      if (createdInstanceFlag)
        try {
          await copyTextToClipboard(createdInstanceFlag),
            window.clearTimeout(editorCtx.deviceIconCopiedTimeoutId),
            iconButtonIconCopyElement.classList.add('copied'),
            (editorCtx.deviceIconCopiedTimeoutId = window.setTimeout(
              () => iconButtonIconCopyElement.classList.remove('copied'),
              1200,
            ))
        } catch (caughtErrorName: any) {
          handleOperationError(caughtErrorName)
        }
    }),
    iconButtonIconSearchElement.addEventListener('input', () => {
      window.clearTimeout(editorCtx.deviceIconSearchDebounceTimeoutId),
        (editorCtx.deviceIconSearchDebounceTimeoutId = window.setTimeout(
          () => iconTooltipElementStep(iconButtonIconSearchElement.value).catch(handleOperationError),
          160,
        ))
    }),
    iconButtonIconOptionsElement.addEventListener('click', (templateDraftDocument: any) => {
      const templateTargetPageElement = templateDraftDocument.target.closest('[data-icon-name]'),
        templatePageMatchState = editorCtx.selectedComponentId
      if (!templateTargetPageElement || !templatePageMatchState) return
      const iconName3 = templateTargetPageElement.dataset.iconName
      closeOtherPickerMenus(),
        mutateDocument((templatePageMatch: any) => {
          const draftGroupEntry = findComponent2(templatePageMatch, templatePageMatchState)?.component
          !draftGroupEntry ||
            !['icon-button', 'device-button', 'presence-sensor'].includes(draftGroupEntry.type) ||
            (draftGroupEntry.properties = {
              ...(draftGroupEntry.properties || {}),
              icon: iconName3,
            })
        })
    }),
    titleButtonIconButtonElement.addEventListener('click', (draftGroupComponentState: any) => {
      draftGroupComponentState.preventDefault(), draftGroupComponentState.stopPropagation()
      const hidden8 = titleButtonIconMenuElement.hidden
      closeOtherPickerMenus(hidden8 ? 'title-button-icon' : null),
        hidden8 &&
          titleButtonIconMenuElement.parentElement !== document.body &&
          document.body.append(titleButtonIconMenuElement),
        (titleButtonIconMenuElement.hidden = !hidden8),
        (titleButtonIconMenuElement.style.position = 'fixed'),
        (titleButtonIconMenuElement.style.zIndex = '760'),
        titleButtonIconButtonElement.setAttribute('aria-expanded', String(hidden8)),
        hidden8 &&
          (layoutTitleButtonIconMenu(),
          iconTooltipElementStore(titleButtonIconSearchElement.value)
            .then(() => {
              layoutTitleButtonIconMenu(),
                titleButtonIconSearchElement.focus({
                  preventScroll: true,
                })
            })
            .catch(handleOperationError))
    }),
    titleButtonIconCopyElement.addEventListener('click', async () => {
      const draftGroupComponent = removedComponent()?.properties?.icon || ''
      if (draftGroupComponent)
        try {
          await copyTextToClipboard(draftGroupComponent),
            window.clearTimeout(editorCtx.titleButtonIconCopiedTimeoutId),
            titleButtonIconCopyElement.classList.add('copied'),
            (editorCtx.titleButtonIconCopiedTimeoutId = window.setTimeout(
              () => titleButtonIconCopyElement.classList.remove('copied'),
              1200,
            ))
        } catch (caughtErrorKey: any) {
          handleOperationError(caughtErrorKey)
        }
    }),
    titleButtonIconSearchElement.addEventListener('input', () => {
      window.clearTimeout(editorCtx.titleButtonIconSearchDebounceTimeoutId),
        (editorCtx.titleButtonIconSearchDebounceTimeoutId = window.setTimeout(
          () => iconTooltipElementStore(titleButtonIconSearchElement.value).catch(handleOperationError),
          160,
        ))
    }),
    titleButtonIconOptionsElement.addEventListener('click', (imageAssetSizeDraftDocumentState: any) => {
      const targetComponentCollectionElement = imageAssetSizeDraftDocumentState.target.closest('[data-icon-name]'),
        targetComponentCollection = editorCtx.selectedComponentId
      if (!targetComponentCollectionElement || !targetComponentCollection) return
      const iconName4 = targetComponentCollectionElement.dataset.iconName
      closeOtherPickerMenus(),
        mutateDocument((imageAssetMeasureErrorState: any) => {
          const insertionCollection = findComponent2(imageAssetMeasureErrorState, targetComponentCollection)?.component
          !insertionCollection ||
            insertionCollection.type !== 'title-button' ||
            (insertionCollection.properties = {
              ...(insertionCollection.properties || {}),
              icon: iconName4,
              iconVisible: !!iconName4,
            })
        })
    }),
    lightStatisticsIconButtonElement.addEventListener('click', (onIconButtonEffectAssetButtonClickState: any) => {
      onIconButtonEffectAssetButtonClickState.preventDefault(),
        onIconButtonEffectAssetButtonClickState.stopPropagation()
      const hidden9 = lightStatisticsIconMenuElement.hidden
      closeOtherPickerMenus(hidden9 ? 'light-statistics-icon' : null),
        hidden9 &&
          lightStatisticsIconMenuElement.parentElement !== document.body &&
          document.body.append(lightStatisticsIconMenuElement),
        (lightStatisticsIconMenuElement.hidden = !hidden9),
        (lightStatisticsIconMenuElement.style.position = 'fixed'),
        (lightStatisticsIconMenuElement.style.zIndex = '760'),
        lightStatisticsIconButtonElement.setAttribute('aria-expanded', String(hidden9)),
        hidden9 &&
          (positionLightStatisticsIconMenu(),
          iconTooltipElementBuffer(lightStatisticsIconSearchElement.value)
            .then(() => {
              positionLightStatisticsIconMenu(),
                lightStatisticsIconSearchElement.focus({
                  preventScroll: true,
                })
            })
            .catch(handleOperationError))
    }),
    lightStatisticsIconCopyElement.addEventListener('click', async () => {
      const templateLabel = removedComponent()?.properties?.icon || ''
      if (templateLabel)
        try {
          await copyTextToClipboard(templateLabel),
            window.clearTimeout(editorCtx.lightStatisticsIconCopiedTimeoutId),
            lightStatisticsIconCopyElement.classList.add('copied'),
            (editorCtx.lightStatisticsIconCopiedTimeoutId = window.setTimeout(
              () => lightStatisticsIconCopyElement.classList.remove('copied'),
              1200,
            ))
        } catch (caughtErrorPath: any) {
          handleOperationError(caughtErrorPath)
        }
    }),
    lightStatisticsIconSearchElement.addEventListener('input', () => {
      window.clearTimeout(editorCtx.lightStatisticsIconSearchDebounceTimeoutId),
        (editorCtx.lightStatisticsIconSearchDebounceTimeoutId = window.setTimeout(
          () => iconTooltipElementBuffer(lightStatisticsIconSearchElement.value).catch(handleOperationError),
          160,
        ))
    }),
    lightStatisticsIconOptionsElement.addEventListener(
      'click',
      (onIconButtonEffectAssetFolderSelectChangeState: any) => {
        const templateInstanceNameElement = onIconButtonEffectAssetFolderSelectChangeState.target.closest(
            '[data-light-statistics-icon-name]',
          ),
          templateInstanceName = editorCtx.selectedComponentId
        if (!templateInstanceNameElement || !templateInstanceName) return
        const lightStatisticsIconName = templateInstanceNameElement.dataset.lightStatisticsIconName
        closeOtherPickerMenus(),
          mutateDocument((onIconButtonEffectAssetSearchInputInputState: any) => {
            const createdComponent = findComponent2(
              onIconButtonEffectAssetSearchInputInputState,
              templateInstanceName,
            )?.component
            !createdComponent ||
              createdComponent.type !== 'light-statistics' ||
              (createdComponent.properties = {
                ...(createdComponent.properties || {}),
                icon: lightStatisticsIconName,
              })
          })
      },
    ),
    lightStatisticsEntityButtonElement.addEventListener(
      'click',
      (onIconButtonEffectAssetOptionsPointeroverState: any) => {
        onIconButtonEffectAssetOptionsPointeroverState.preventDefault(),
          onIconButtonEffectAssetOptionsPointeroverState.stopPropagation()
        const hidden10 = lightStatisticsEntityMenuElement.hidden
        closeOtherPickerMenus(hidden10 ? 'light-statistics-entity' : null),
          hidden10 &&
            lightStatisticsEntityMenuElement.parentElement !== document.body &&
            document.body.append(lightStatisticsEntityMenuElement),
          (lightStatisticsEntityMenuElement.hidden = !hidden10),
          (lightStatisticsEntityMenuElement.style.position = 'fixed'),
          (lightStatisticsEntityMenuElement.style.zIndex = '760'),
          lightStatisticsEntityButtonElement.setAttribute('aria-expanded', String(hidden10)),
          hidden10 &&
            (renderLightStatisticsEntityOptions(lightStatisticsEntitySearchElement.value),
            positionLightStatisticsEntityMenu(),
            window.requestAnimationFrame(() => {
              positionLightStatisticsEntityMenu(),
                lightStatisticsEntitySearchElement.focus({
                  preventScroll: true,
                })
            }))
      },
    ),
    lightStatisticsEntitySearchElement.addEventListener('input', () =>
      renderLightStatisticsEntityOptions(lightStatisticsEntitySearchElement.value),
    ),
    lightStatisticsEntityOptionsElement.addEventListener('click', (effectAssetPointerOverEventState: any) => {
      const createdComponentElement = effectAssetPointerOverEventState.target.closest(
        '[data-light-statistics-entity-id]',
      )
      createdComponentElement &&
        (closePickerMenu(lightStatisticsEntityMenuElement, lightStatisticsEntityButtonElement),
        addLightStatisticsEntity(createdComponentElement.dataset.lightStatisticsEntityId))
    }),
    lightStatisticsEntityConfirmElement.addEventListener('click', () => effectIconName()),
    lightStatisticsEntityListElement.addEventListener('click', (onIconButtonEffectAssetOptionsClickState: any) => {
      const groupWidthElement = onIconButtonEffectAssetOptionsClickState.target.closest(
          '[data-light-statistics-replace-index]',
        ),
        groupHeightElement = onIconButtonEffectAssetOptionsClickState.target.closest(
          '[data-light-statistics-remove-index]',
        )
      if (groupHeightElement) {
        removeLightStatisticsEntityAt(Number(groupHeightElement.dataset.lightStatisticsRemoveIndex))
        return
      }
      groupWidthElement &&
        ((editorCtx.statisticsEntityId = ''),
        (editorCtx.statisticsReplaceIndex = Number(groupWidthElement.dataset.lightStatisticsReplaceIndex)),
        (editorCtx.statisticsComponentId = editorCtx.selectedComponentId || ''),
        (lightStatisticsEntityPendingElement.hidden = true),
        showLightStatisticsMessage('请选择新的实体。'),
        setPickerButtonLabel(lightStatisticsEntityButtonElement, '选择替换实体'),
        lightStatisticsEntityButtonElement.click())
    }),
    imageEntityButtonElement.addEventListener('click', () => {
      const hidden11 = imageEntityMenuElement.hidden
      closeOtherPickerMenus(hidden11 ? 'entity' : null),
        (imageEntityMenuElement.hidden = !hidden11),
        imageEntityButtonElement.setAttribute('aria-expanded', String(hidden11)),
        hidden11 &&
          (renderRelatedPopupEntityOptions(imageEntitySearchElement.value),
          refreshImageAssetPickerPreview(),
          window.requestAnimationFrame(() => {
            refreshImageAssetPickerPreview(),
              imageEntitySearchElement.focus({
                preventScroll: true,
              })
          }))
    }),
    imageEntitySearchElement.addEventListener('input', () =>
      renderRelatedPopupEntityOptions(imageEntitySearchElement.value),
    ),
    imageEntityOptionsElement.addEventListener('click', (effectAssetClickEventState: any) => {
      const createdWidthElement = effectAssetClickEventState.target.closest('[data-entity-id]')
      if (!createdWidthElement || !editorCtx.selectedComponentId) return
      const createdWidth = editorCtx.selectedComponentId,
        entityId = createdWidthElement.dataset.entityId
      closeOtherPickerMenus(),
        mutateDocument((createdHeightState: any) => {
          const effectAssetComponentId = findComponent2(createdHeightState, createdWidth)?.component
          if (!effectAssetComponentId || effectAssetComponentId.type !== 'image') return
          const createdHeight = String(effectAssetComponentId.bindings?.entity?.entityId || '')
          if (
            ((effectAssetComponentId.bindings = {
              ...(effectAssetComponentId.bindings || {}),
            }),
            (effectAssetComponentId.properties = {
              ...(effectAssetComponentId.properties || {}),
              fit: 'contain',
            }),
            entityId)
          )
            effectAssetComponentId.bindings.entity = {
              entityId: entityId,
            }
          else {
            delete effectAssetComponentId.bindings.entity
            for (const sharedReferencePage of ['tap', 'doubleTap', 'hold'])
              actionNeedsCurrentEntity2(effectAssetComponentId.actions?.[sharedReferencePage]) &&
                delete effectAssetComponentId.actions[sharedReferencePage]
          }
          entityId !== createdHeight &&
            ((entityId ? relatedPopupContext2(effectAssetComponentId, entitiesByEntityId(), devicesByDeviceId()) : null)
              ? (effectAssetComponentId.properties.relatedEntities = manualRelatedEntityConfig2([]))
              : delete effectAssetComponentId.properties.relatedEntities)
        })
    })
}

/**
 * 情景弹窗编辑器接线：弹窗生命周期、控件模式切换与预览弹窗收发。
 *
 * 弹窗实例与预览 dialog 仍住在宿主 `boot.ts`：其它切片通过 deps 的
 * `getScenePopupEditor` 读它，状态必须留在宿主里才能保持一致。本模块只搬
 * 「怎么开、怎么关、和画布渲染器怎么配合」这一层编排，依赖袋由
 * `boot.ts` 的 `scenePopupEditorDeps` 提供（键名与宿主侧一一对应）。
 */

export function bindScenePopupEditorBoot(deps: any): void {
  const closeScenePopupEditor = () => {
    deps.getScenePopupEditor()?.close()
  }
  const openScenePopupEditor = () => {
    const editorCtx = deps.getEditorCtx(),
      scenePopupOwnerId = editorCtx.selectedComponentId,
      scenePopupProjectId = editorCtx.activeProject?.projectId,
      scenePopupPagePath = deps.getPageSelectElement().value,
      // 宿主就是 `document.querySelector("main")`：编辑器绝对定位铺满整个编辑器区域，
      // 左右侧栏一起被盖住。挂在工作区里会只剩画布宽度，三栏布局直接被挤变形。
      scenePopupEditorHostElement = deps.getHostElement()
    const resolveScenePopupOwner = () =>
      editorCtx.activeProject?.projectId === scenePopupProjectId &&
      editorCtx.editorMode === 'edit' &&
      deps.getPageSelectElement().value === scenePopupPagePath &&
      editorCtx.selectedComponentId === scenePopupOwnerId
        ? deps.findComponent(editorCtx.activeProject?.document, scenePopupOwnerId)?.component || null
        : null
    const scenePopupOwner = resolveScenePopupOwner()
    if (!scenePopupOwner || !scenePopupEnabled(scenePopupOwner) || !scenePopupEditorHostElement) return
    closeScenePopupEditor()
    deps.setScenePopupEditor(
      createScenePopupEditor({
        host: scenePopupEditorHostElement,
        getOwner: resolveScenePopupOwner,
        // 与一致：编辑态取编辑渲染器的实时状态（仪表盘预览渲染器此时通常还没创建）。
        states: () => editorCtx.editorRenderer?.states || editorCtx.dashboardPreviewRenderer?.states || new Map(),
        sceneStyle: () => deps.weatherSceneStyle(editorCtx.activeProject?.document, deps.currentPage()),
        entityName: (entityId: any) => {
          if (!entityId) return ''
          const matchedEntity = editorCtx.entities.find((candidateEntity: any) => candidateEntity.entityId === entityId)
          const resolvedName = matchedEntity ? deps.formatEntityLabel(matchedEntity) : ''
          // 名字解析不到（实体已删除 / 只有 ID）时给占位文案：`light.xxx` 对用户没有语义。
          return resolvedName && resolvedName !== entityId ? resolvedName : '已绑定实体'
        },
        status: () => ({
          dirty: !!editorCtx.hasUnsavedChanges,
          canSave: !!editorCtx.hasUnsavedChanges,
          canUndo: deps.historyState().undo.length > 0,
          canRedo: deps.historyState().redo.length > 0,
        }),
        change: (scenePopupMutator: (owner: any) => void) =>
          Promise.resolve(
            deps.mutateDocument(
              (workingDocument: any) => {
                const scenePopupTarget = deps.findComponent(workingDocument, scenePopupOwnerId)?.component
                scenePopupTarget && scenePopupMutator(scenePopupTarget)
              },
              undefined,
              { throwOnError: true },
            ),
          ) as Promise<any>,
        undo: () => deps.entityLoadError('undo'),
        redo: () => deps.entityLoadError('redo'),
        save: () => deps.saveDraft(),
        preview: () => {
          const previewOwner = resolveScenePopupOwner()
          if (!previewOwner) return
          // 与一致：预览弹窗必须挂在**编辑画布**的渲染器上（上游 `_i` = ensureEditorRenderer）。
          // 退回 `dashboardPreviewRenderer` 会把弹窗塞进隐藏的「仪表盘」面板，点了什么也看不到。
          const previewRenderer = deps.ensureEditorRenderer()
          if (!previewRenderer) return
          const previewDialog = previewRenderer.showScenePopup(previewOwner, { preview: true })
          if (!previewDialog) return
          deps.setPreviewDialog(previewDialog)
          deps.getScenePopupEditor()?.setPreviewing(true)
          previewDialog.addEventListener(
            'close',
            () => {
              deps.getPreviewDialog() === previewDialog && deps.setPreviewDialog(null)
              deps.getScenePopupEditor()?.setPreviewing(false)
            },
            { once: true },
          )
        },
        pickEntity: (triggerButton: HTMLElement, popupItem: any, onPick: any) =>
          openScenePopupEntityPicker(
            deps.copyBackupPickers(),
            triggerButton,
            popupItem.bindings?.entity?.entityId || '',
            onPick,
          ),
        pickIcon: (triggerButton: HTMLElement, popupItem: any, onPick: any) =>
          openScenePopupIconPicker(deps.copyBackupPickers(), triggerButton, popupItem.properties.icon || '', onPick),
        onError: deps.handleOperationError,
        onClose: () => {
          deps.setScenePopupEditor(null)
          // 预览弹窗挂在画布渲染器上，编辑器关掉时必须一起收走，否则会留下一个没人管的弹窗。
          deps.getPreviewDialog()?.open && deps.getPreviewDialog().close()
          deps.setPreviewDialog(null)
          document.getElementById('scene-popup-contents')?.focus({ preventScroll: true })
        },
      }),
    )
  }
  document.getElementById('scene-popup-mode')?.addEventListener('click', (scenePopupModeEvent: any) => {
    const popupModeButton = scenePopupModeEvent.target.closest('[data-scene-popup-enabled]')
    if (!popupModeButton) return
    const popupModeOwnerId = deps.getEditorCtx().selectedComponentId
    deps.mutateDocument((popupModeDocument: any) => {
      const popupModeComponent = deps.findComponent(popupModeDocument, popupModeOwnerId)?.component
      popupModeComponent?.type === 'scene-mode' &&
        (popupModeComponent.properties.popupEnabled = popupModeButton.dataset.scenePopupEnabled === 'true')
    })
  })
  document.getElementById('scene-popup-contents')?.addEventListener('click', () => openScenePopupEditor())
}

/**
 * 天气组件检查器的开关接线：可见性四按钮 + 预报开关。
 *
 * 两者都是「点一下改 weather 组件属性」，与 `attachLineChartInspectorInput` 那类
 * 绑处理器同一层，搬出宿主是为了让 `editor/home/lifecycle/boot.ts` 保持在拆分预算内。
 * 依赖袋由 `boot.ts` 原地提供（DOM 常量、编辑上下文与写库入口都留在宿主）。
 */
export function bindWeatherInspectorToggles(deps: any): void {
  for (const weatherVisibilityElement of deps.visibilityElements)
    weatherVisibilityElement.addEventListener('click', (weatherVisibilityEvent: any) => {
      const weatherVisibilityComponentId = deps.getSelectedComponentId(),
        weatherVisibilityButtonElement = weatherVisibilityEvent.target.closest('button')
      if (!weatherVisibilityComponentId || !weatherVisibilityButtonElement) return
      const weatherVisibilityEntry = [
        ['weatherIconVisible', 'iconVisible'],
        ['weatherTemperatureVisible', 'temperatureVisible'],
        ['weatherConditionVisible', 'conditionVisible'],
        ['weatherHumidityVisible', 'humidityVisible'],
      ].find(
        ([weatherVisibilityDatasetKey]: any) =>
          weatherVisibilityButtonElement.dataset[weatherVisibilityDatasetKey] !== undefined,
      )
      if (!weatherVisibilityEntry) return
      const [weatherVisibilityDatasetKeyName, weatherVisibilityPropertyName] = weatherVisibilityEntry
      deps.mutateDocument((weatherVisibilityDraftDocument: any) => {
        const weatherVisibilityComponent = deps.findComponent(
          weatherVisibilityDraftDocument,
          weatherVisibilityComponentId,
        )?.component
        !weatherVisibilityComponent ||
          weatherVisibilityComponent.type !== 'weather' ||
          ((weatherVisibilityComponent.properties = {
            ...(weatherVisibilityComponent.properties || {}),
            [weatherVisibilityPropertyName]:
              weatherVisibilityButtonElement.dataset[weatherVisibilityDatasetKeyName] === 'on',
          }),
          deps.fitWeatherComponent(weatherVisibilityComponent, weatherVisibilityComponent.properties))
      })
    })
  deps.forecastEnabledElement.addEventListener('click', (weatherForecastEvent: any) => {
    const weatherForecastComponentId = deps.getSelectedComponentId(),
      weatherForecastButtonElement = weatherForecastEvent.target.closest('[data-weather-forecast-enabled]')
    if (!weatherForecastComponentId || !weatherForecastButtonElement) return
    const weatherForecastEnabledValue = weatherForecastButtonElement.dataset.weatherForecastEnabled === 'on'
    deps.mutateDocument((weatherForecastDraftDocument: any) => {
      const weatherForecastComponent = deps.findComponent(
        weatherForecastDraftDocument,
        weatherForecastComponentId,
      )?.component
      weatherForecastComponent?.type === 'weather' &&
        (weatherForecastComponent.properties = {
          ...(weatherForecastComponent.properties || {}),
          forecastEnabled: weatherForecastEnabledValue,
        })
    })
  })
}

/* 编辑器壳层与弹层控制（视口、下拉、实体/颜色选择器、错误提示） */

export interface ShellControlsDeps {
  editorCtx: EditorContext
  /** 当前打开的情景弹窗编辑器（未打开时为空）。 */
  scenePopupEditor?: { refresh?: () => void } | null
  COMPONENT_DIALOG_DESIGN_HEIGHT: any
  COMPONENT_DIALOG_DESIGN_WIDTH: any
  COMPONENT_DIALOG_SCALE_MULTIPLIER: any
  EDITOR_DESIGN_WIDTH: any
  airConditionerInspectorContext: any
  closeDropdownMenu: any
  colorPickerBoundInputById: any
  coverKindDraftDocument: any
  displayDeviceCountElement: any
  editorCanvasElement: any
  editorHeaderElement: any
  editorShellElement: any
  errorDialogCloseButtonElement: any
  errorDialogMessageElement: any
  errorPhase: any
  globalColorPickerBlueInputElement: any
  globalColorPickerElement: any
  globalColorPickerGreenInputElement: any
  globalColorPickerHexTextInputElement: any
  globalColorPickerHueRangeInputElement: any
  globalColorPickerMarkerElement: any
  globalColorPickerRedInputElement: any
  globalColorPickerSwatchElement: any
  iconButtonInspectorContext: any
  lineChartInspectorContext: any
  navigationInspectorContext: any
  numberStepperDeps: any
  openEntityPicker: any
  pageActionsButtonElement: any
  pageActionsMenuElement: any
  pageNewElement: any
  popupActionsButtonElement: any
  popupActionsMenuElement: any
  popupNewElement: any
  positionTitleButtonIconMenu: any
  projectActionsButtonElement: any
  projectActionsMenuElement: any
  renderWorkspaceResolution: any
  requestJsonDeps: any
  runEntry: any
  setWorkspaceHasProject: any
  unbindDisplayDeviceError: any
  value: any
}

export function refreshEditorViewportFit(deps: ShellControlsDeps) {
  document.documentElement.classList.remove('editor-viewport-fit')
  document.documentElement.style.removeProperty('--editor-layout-height')
  document.documentElement.style.setProperty('--editor-viewport-scale', '1')
  void deps.EDITOR_DESIGN_WIDTH
  void deps.editorHeaderElement
  void deps.editorShellElement
}

export function refreshComponentDialogScale(deps: ShellControlsDeps) {
  const componentDialogElement = document.getElementById('component-template-dialog') as HTMLDialogElement | null
  if (!componentDialogElement?.open || window.innerWidth <= 1180) return
  const designedScale =
      deps.COMPONENT_DIALOG_SCALE_MULTIPLIER *
      Math.min(
        window.innerWidth / deps.COMPONENT_DIALOG_DESIGN_WIDTH,
        window.innerHeight / deps.COMPONENT_DIALOG_DESIGN_HEIGHT,
      ),
    componentDialogScale = Math.min(
      designedScale,
      (window.innerWidth * 0.9) / componentDialogElement.offsetWidth,
      (window.innerHeight * 0.9) / componentDialogElement.offsetHeight,
    )
  document.documentElement.style.setProperty('--component-template-dialog-scale', String(componentDialogScale))
}

export function syncIconButtonInspector(deps: ShellControlsDeps, iconButtonComponent: any) {
  syncIconButtonInspectorExternal(deps.iconButtonInspectorContext, iconButtonComponent)
}

export function syncNavigationInspector(deps: ShellControlsDeps, navigationComponent: any) {
  syncNavigationInspectorExternal(deps.navigationInspectorContext, navigationComponent)
  // 选中的控件变了就重画情景弹窗编辑器；控件不再开弹窗则自动关闭。
  deps.scenePopupEditor?.refresh?.()
}

export function syncLineChartInspector(deps: ShellControlsDeps, lineChartComponent: any) {
  syncLineChartInspectorExternal(deps.lineChartInspectorContext, lineChartComponent)
}

export function syncAirConditionerInspector(deps: ShellControlsDeps, airConditionerComponent: any) {
  syncAirConditionerInspectorExternal(deps.airConditionerInspectorContext, airConditionerComponent)
}

export function requestJson(deps: ShellControlsDeps, requestPath: any, requestOptions: Record<string, any> = {}) {
  return requestJsonCore(deps.requestJsonDeps(), requestPath, requestOptions)
}

export function formatLastSeen(deps: ShellControlsDeps, lastSeenTimestamp: Document | HTMLElement = document) {
  return formatLastSeenCore(deps.numberStepperDeps(), lastSeenTimestamp)
}

export function setSettingsMessage(_deps: ShellControlsDeps, messageElement: any, messageText: any, toneClass = '') {
  ;(messageElement.hidden = !messageText),
    (messageElement.textContent = messageText),
    (messageElement.className = ('settings-message ' + toneClass).trim())
}

export function handleOperationError(deps: ShellControlsDeps, operationError: any) {
  window.HomeOSLog?.error!(operationError, {
    projectId: deps.editorCtx.activeProject?.projectId || '',
    componentId: deps.editorCtx.selectedComponentId || '',
    phase: 'editor-operation',
  }),
    (deps.errorDialogMessageElement.textContent = operationError?.message || '操作失败。'),
    deps.errorDialogCloseButtonElement.open || deps.errorDialogCloseButtonElement.showModal()
}

export function errorPhase(deps: ShellControlsDeps) {
  ;(deps.projectActionsMenuElement.hidden = true),
    deps.projectActionsButtonElement.setAttribute('aria-expanded', 'false')
}

export function value(deps: ShellControlsDeps) {
  ;(deps.pageActionsMenuElement.hidden = true), deps.pageActionsButtonElement.setAttribute('aria-expanded', 'false')
}

export function hidePopupActionsMenu(deps: ShellControlsDeps) {
  ;(deps.popupActionsMenuElement.hidden = true),
    deps.popupActionsButtonElement.setAttribute('aria-expanded', 'false'),
    (deps.editorCtx.moduleDialogPopupId = null)
}

export function closeCustomSelect(deps: ShellControlsDeps, selectState = deps.editorCtx.openCustomSelect) {
  selectState &&
    ((selectState.menu.hidden = true),
    selectState.button.setAttribute('aria-expanded', 'false'),
    deps.editorCtx.openCustomSelect === selectState && (deps.editorCtx.openCustomSelect = null))
}

export function positionCustomSelectMenu(_deps: ShellControlsDeps, selectState: any) {
  if (selectState.menu.hidden) return
  const boundingClientRect = selectState.button.getBoundingClientRect(),
    hoverScrollStateByRow = Math.max(80, Math.min(320, window.innerHeight - 16))
  ;(selectState.menu.style.width = boundingClientRect.width + 'px'),
    (selectState.menu.style.maxHeight = hoverScrollStateByRow + 'px')
  const iconVisibilityVirtualEntities = Math.min(selectState.menu.scrollHeight, hoverScrollStateByRow),
    loadIconButtonEffectIconOptions = Math.max(
      8,
      Math.min(window.innerWidth - boundingClientRect.width - 8, boundingClientRect.left),
    ),
    loadIconButtonIconOptions = boundingClientRect.bottom + 4,
    loadLightStatisticsIconOptions =
      loadIconButtonIconOptions + iconVisibilityVirtualEntities <= window.innerHeight - 8
        ? loadIconButtonIconOptions
        : Math.max(8, boundingClientRect.top - iconVisibilityVirtualEntities - 4)
  ;(selectState.menu.style.left = loadIconButtonEffectIconOptions + 'px'),
    (selectState.menu.style.top = loadLightStatisticsIconOptions + 'px')
}

export function selectableEntities(
  deps: ShellControlsDeps,
  setLightStatisticsMessage: Document | HTMLElement = document,
) {
  setLightStatisticsMessage instanceof HTMLSelectElement && deps.positionTitleButtonIconMenu(setLightStatisticsMessage),
    setLightStatisticsMessage
      .querySelectorAll?.('select')
      .forEach((setPickerButtonLabel) => deps.positionTitleButtonIconMenu(setPickerButtonLabel))
}

export function openEntityPicker(
  deps: ShellControlsDeps,
  openIconPicker: any,
  openLightStatisticsEntityPicker = false,
) {
  const closeColorPicker = normalizedHexColor2(openIconPicker)
  if (!closeColorPicker || !deps.editorCtx.activeColorInputElement) return
  const commitColorPickerFromRgb = hexToRgb2(closeColorPicker),
    commitColorPickerHsv = rgbToHsv2(commitColorPickerFromRgb)
  ;(deps.editorCtx.colorPickerHue =
    commitColorPickerHsv.s > 0 ? commitColorPickerHsv.h : deps.editorCtx.colorPickerHue),
    (deps.editorCtx.colorPickerSaturation = commitColorPickerHsv.s),
    (deps.editorCtx.colorPickerBrightness = commitColorPickerHsv.v),
    deps.globalColorPickerElement.style.setProperty(
      '--picker-hue',
      'hsl(' + deps.editorCtx.colorPickerHue + ' 100% 50%)',
    ),
    deps.globalColorPickerElement.style.setProperty('--picker-color', closeColorPicker),
    (deps.globalColorPickerMarkerElement.style.left = deps.editorCtx.colorPickerSaturation * 100 + '%'),
    (deps.globalColorPickerMarkerElement.style.top = (1 - deps.editorCtx.colorPickerBrightness) * 100 + '%'),
    (deps.globalColorPickerHueRangeInputElement.value = String(Math.round(deps.editorCtx.colorPickerHue))),
    document.activeElement !== deps.globalColorPickerHexTextInputElement &&
      (deps.globalColorPickerHexTextInputElement.value = closeColorPicker.toUpperCase()),
    (deps.globalColorPickerRedInputElement.value = String(Math.round(commitColorPickerFromRgb.r))),
    (deps.globalColorPickerGreenInputElement.value = String(Math.round(commitColorPickerFromRgb.g))),
    (deps.globalColorPickerBlueInputElement.value = String(Math.round(commitColorPickerFromRgb.b))),
    (deps.globalColorPickerSwatchElement.style.background = closeColorPicker),
    deps.editorCtx.activeColorInputElement.value !== closeColorPicker &&
      ((deps.editorCtx.activeColorInputElement.value = closeColorPicker),
      openLightStatisticsEntityPicker &&
        deps.editorCtx.activeColorInputElement.dispatchEvent(
          new Event('input', {
            bubbles: true,
          }),
        ))
}

export function closeAllDropdownMenus(deps: ShellControlsDeps) {
  const enhanceColorInputsIn = hsvToRgb2(
    deps.editorCtx.colorPickerHue,
    deps.editorCtx.colorPickerSaturation,
    deps.editorCtx.colorPickerBrightness,
  )
  deps.openEntityPicker(rgbToHex2(enhanceColorInputsIn.r, enhanceColorInputsIn.g, enhanceColorInputsIn.b), true)
}

export function closeDropdownMenu(deps: ShellControlsDeps) {
  if (deps.globalColorPickerElement.hidden || !deps.editorCtx.activeColorInputElement) return
  const positionColorPicker = deps.editorCtx.activeColorInputElement.getBoundingClientRect(),
    syncColorPickerFromHex = deps.globalColorPickerElement.getBoundingClientRect(),
    num = 9,
    viewportRightMarginPx = 8,
    enhanceNativeSelectsIn = positionColorPicker.left - syncColorPickerFromHex.width - num,
    enhanceNumberInputsIn =
      enhanceNativeSelectsIn >= viewportRightMarginPx
        ? enhanceNativeSelectsIn
        : Math.min(
            window.innerWidth - syncColorPickerFromHex.width - viewportRightMarginPx,
            positionColorPicker.right + num,
          ),
    syncOpenColorPicker = clampNumber2(
      positionColorPicker.top,
      viewportRightMarginPx,
      Math.max(viewportRightMarginPx, window.innerHeight - syncColorPickerFromHex.height - viewportRightMarginPx),
    )
  ;(deps.globalColorPickerElement.style.left = Math.max(viewportRightMarginPx, enhanceNumberInputsIn) + 'px'),
    (deps.globalColorPickerElement.style.top = syncOpenColorPicker + 'px')
}

export function openColorPickerForInput(deps: ShellControlsDeps, commitColorPickerFromRgbElement: any) {
  if (!commitColorPickerFromRgbElement || commitColorPickerFromRgbElement.disabled) return
  deps.editorCtx.activeColorInputElement &&
    deps.editorCtx.activeColorInputElement !== commitColorPickerFromRgbElement &&
    deps.setWorkspaceHasProject(),
    (deps.editorCtx.activeColorInputElement = commitColorPickerFromRgbElement),
    (deps.editorCtx.activeColorHex = normalizedHexColor2(commitColorPickerFromRgbElement.value) || '#000000')
  const updateColorPickerFromPointer = rgbToHsv2(hexToRgb2(deps.editorCtx.activeColorHex))
  ;(deps.editorCtx.colorPickerHue = updateColorPickerFromPointer.h),
    (deps.editorCtx.colorPickerSaturation = updateColorPickerFromPointer.s),
    (deps.editorCtx.colorPickerBrightness = updateColorPickerFromPointer.v),
    (deps.globalColorPickerElement.hidden = false),
    deps.openEntityPicker(deps.editorCtx.activeColorHex),
    window.requestAnimationFrame(deps.closeDropdownMenu)
  // 焦点接管 + Esc 关闭。
  // 取色器是「属性面板里的弹层」，打开后键盘用户应当直接停在可输入的地方，
  // 而不是留在触发它的色板上再按若干次 Tab。Esc 绑在取色器自身：
  // 焦点已经在里面，冒泡到它自己就够了，不必再挂一个全局监听。
  bindColorPickerKeyboard(deps)
  const hexInput = deps.globalColorPickerHexTextInputElement
  if (hexInput instanceof HTMLElement) window.requestAnimationFrame(() => hexInput.focus())
}

/**
 * 给取色器挂一次性的 Esc 关闭。
 *
 * 用 `data-hb-esc-bound` 做幂等标记：`openColorPickerForInput` 每次打开都会调用，
 * 不判重就会在同一个元素上叠 N 个监听器（关一次跑 N 次提交）。
 */
function bindColorPickerKeyboard(deps: ShellControlsDeps) {
  const element = deps.globalColorPickerElement
  if (!element || element.dataset.hbEscBound === '1') return
  element.dataset.hbEscBound = '1'
  element.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    // 先拦下：编辑器顶层也有一份 Escape 处理（退出当前工具/取消选择），
    // 不拦住会「取了色又顺手退出工具」。
    event.preventDefault()
    event.stopPropagation()
    setWorkspaceHasProject(deps)
  })
}

export function setWorkspaceHasProject(deps: ShellControlsDeps) {
  if (!deps.editorCtx.activeColorInputElement) return
  const he2 = deps.editorCtx.activeColorInputElement,
    isPositionColorPicker = normalizedHexColor2(he2.value) !== deps.editorCtx.activeColorHex
  ;(deps.globalColorPickerElement.hidden = true),
    (deps.editorCtx.activeColorInputElement = null),
    (deps.editorCtx.colorPickerDragPointerId = null),
    isPositionColorPicker &&
      he2.dispatchEvent(
        new Event('change', {
          bubbles: true,
        }),
      ),
    deps.coverKindDraftDocument(he2)
  // 焦点还原：关掉取色器时键盘焦点必须回到最初触发它的输入框，
  // 否则焦点会落到 body（下一次 Tab 从页面开头重新开始）。
  if (he2 instanceof HTMLElement && he2.isConnected) he2.focus()
}

export function hasActiveProject(deps: ShellControlsDeps) {
  !deps.globalColorPickerElement.hidden &&
    deps.editorCtx.activeColorInputElement?.isConnected &&
    deps.openEntityPicker(deps.editorCtx.activeColorInputElement.value)
}

export function destroyDashboardPreview(
  deps: ShellControlsDeps,
  renderDashboardPreview: Document | HTMLElement = document,
) {
  ;(renderDashboardPreview instanceof HTMLInputElement && renderDashboardPreview.type === 'color'
    ? [renderDashboardPreview]
    : [...(renderDashboardPreview.querySelectorAll?.<HTMLElement>('input[type="color"]') || [])]
  ).forEach((previewPagePath) => {
    deps.colorPickerBoundInputById.has(previewPagePath) ||
      (deps.colorPickerBoundInputById.set(previewPagePath, true),
      (previewPagePath.title = '打开颜色选择器'),
      previewPagePath.addEventListener('pointerdown', (changedPagePath) => {
        changedPagePath.preventDefault(), deps.runEntry(previewPagePath)
      }),
      previewPagePath.addEventListener('click', (renderDashboardDisplayLink) =>
        renderDashboardDisplayLink.preventDefault(),
      ),
      previewPagePath.addEventListener('keydown', (renderDashboardPreviewState) => {
        ;['Enter', ' '].includes(renderDashboardPreviewState.key) &&
          (renderDashboardPreviewState.preventDefault(), deps.runEntry(previewPagePath))
      }))
  })
}

export function syncWorkspaceEmptyState(deps: ShellControlsDeps, hasPages: any) {
  deps.displayDeviceCountElement.classList.toggle('empty', !hasPages),
    deps.editorCanvasElement.classList.toggle('workspace-empty-state', !hasPages),
    deps.editorCanvasElement.classList.toggle('canvas-placeholder', hasPages),
    (deps.projectActionsButtonElement.disabled = !hasPages),
    (deps.pageNewElement.disabled = !hasPages),
    (deps.popupNewElement.disabled = !hasPages),
    hasPages ||
      // 没有仪表盘时立刻收掉欢迎叠层（上游 `lu()` 的 `Bl.clear()`）：
      // 否则「请从左侧新建仪表盘」会被一层「加载中…」盖住。
      (clearEditorCanvasWelcome2(),
      deps.editorCanvasElement.removeAttribute('style'),
      (deps.editorCanvasElement.innerHTML = '<div class="canvas-message"><strong>请从左侧新建仪表盘。</strong></div>'),
      deps.errorPhase(),
      deps.value()),
    deps.renderWorkspaceResolution(),
    deps.unbindDisplayDeviceError()
}

/* 灯光面板（灯光输入、自动灯光、资源删除、弹窗） */

export interface LightingPanelDeps {
  editorCtx: EditorContext
  buttonVisibilityDraftDocument: any
  currentPage: any
  floorplanAutoLightingPanelElement: any
  floorplanAutoLightingStatusElement: any
  floorplanBaseLightElements: any
  handleOperationError: any
  imageEntityDraftDocument: any
  lightFieldElement: any
  lightStatisticsEntityListClickEvent: any
  lightingPayload: any
  mutateDocument: any
  openLightingPanel: any
  pageDialogElement: any
  pageDialogKickerElement: any
  pageDialogTitleElement: any
  pageFormElement: any
  pageMessageElement: any
  pageSubmitElement: any
  popupId: any
  projectAspectLockElement: any
  projectAspectLockLabelElement: any
  projectAspectRatioElement: any
  projectCanvasFieldsElement: any
  projectCanvasHeightElement: any
  projectCanvasHintElement: any
  projectCanvasWidthElement: any
  projectContentLockElement: any
  projectContentLockFieldsElement: any
  projectDialogElement: any
  projectDialogKickerElement: any
  projectDialogTitleElement: any
  projectFormElement: any
  projectMessageElement: any
  projectPreviewCountElement: any
  projectPreviewDialogElement: any
  projectPreviewImageElement: any
  projectPreviewTitleElement: any
  projectResizeWarningDialogElement: any
  projectResizeWarningTextElement: any
  projectSubmitElement: any
  projectTemplateFieldsElement: any
  projectTemplateOptionsElement: any
  reloadAssetCatalog: any
  requestJson: any
  setSettingsMessage: any
  syncAspectLockButton: any
  targetPageCandidate: any
  titleButtonIconOptionClickEvent: any
}

export async function actionDraftDocument(deps: LightingPanelDeps) {
  return deps.syncAspectLockButton()
}

export function targetPageCandidate(deps: LightingPanelDeps) {
  deps.editorCtx.resizeWarningResolveState = ''
  const cameraCommandState = [
    {
      id: '',
      name: '空白仪表盘',
      description: '创建空白画布，不预置页面、控件或弹窗。',
      previewUrls: [] as any[],
      previewLabels: [] as any[],
      canvasWidth: null as any,
      canvasHeight: null as any,
    },
  ]
  syncProjectTemplateOptions({
    get projectTemplateOptionsElement() {
      return deps.projectTemplateOptionsElement
    },
    cameraCommandState,
    get resizeWarningResolveState() {
      return deps.editorCtx.resizeWarningResolveState
    },
    get projectCanvasFieldsElement() {
      return deps.projectCanvasFieldsElement
    },
    get projectDialogMode() {
      return deps.editorCtx.projectDialogMode
    },
    get projectFormElement() {
      return deps.projectFormElement
    },
    get projectCanvasWidthElement() {
      return deps.projectCanvasWidthElement
    },
    get projectCanvasHeightElement() {
      return deps.projectCanvasHeightElement
    },
    get isAspectLockedState() {
      return deps.editorCtx.isAspectLockedState
    },
    get isAspectLockedValue() {
      return deps.editorCtx.isAspectLockedValue
    },
    get projectCanvasHintElement() {
      return deps.projectCanvasHintElement
    },
    get lightStatisticsEntityListClickEvent() {
      return deps.lightStatisticsEntityListClickEvent
    },
    get imageEntityDraftDocument() {
      return deps.imageEntityDraftDocument
    },
  })
}

export function buttonVisibilityDraftDocument(_deps: LightingPanelDeps, iconPreviewStateClickEventElement: any) {
  try {
    return {
      urls: JSON.parse(iconPreviewStateClickEventElement.dataset.previewUrls || '[]'),
      labels: JSON.parse(iconPreviewStateClickEventElement.dataset.previewLabels || '[]'),
    }
  } catch {
    return {
      urls: [] as any[],
      labels: [] as any[],
    }
  }
}

export function titleButtonIconOptionClickEvent(deps: LightingPanelDeps) {
  deps.editorCtx.lockedCanvasWidthValue.length &&
    ((deps.editorCtx.lockedCanvasHeight =
      ((deps.editorCtx.lockedCanvasHeight % deps.editorCtx.lockedCanvasWidthValue.length) +
        deps.editorCtx.lockedCanvasWidthValue.length) %
      deps.editorCtx.lockedCanvasWidthValue.length),
    (deps.projectPreviewImageElement.src = deps.editorCtx.lockedCanvasWidthValue[deps.editorCtx.lockedCanvasHeight]),
    (deps.projectPreviewImageElement.alt =
      deps.editorCtx.lockedCanvasHeightState[deps.editorCtx.lockedCanvasHeight] ||
      'HomeOS预览 ' + (deps.editorCtx.lockedCanvasHeight + 1)),
    (deps.projectPreviewTitleElement.textContent =
      deps.editorCtx.lockedCanvasHeightState[deps.editorCtx.lockedCanvasHeight] || 'HomeOS预览'),
    (deps.projectPreviewCountElement.textContent =
      deps.editorCtx.lockedCanvasHeight + 1 + ' / ' + deps.editorCtx.lockedCanvasWidthValue.length))
}

export function titleButtonIconDraftDocument(deps: LightingPanelDeps, lightStatisticsIconClickEventElement: any) {
  const { urls: qw4, labels: qw5 } = deps.buttonVisibilityDraftDocument(lightStatisticsIconClickEventElement)
  qw4.length &&
    ((deps.editorCtx.lockedCanvasWidthValue = qw4),
    (deps.editorCtx.lockedCanvasHeightState = qw5),
    (deps.editorCtx.lockedCanvasHeight = Number(lightStatisticsIconClickEventElement.dataset.previewIndex || 0)),
    deps.titleButtonIconOptionClickEvent(),
    deps.projectPreviewDialogElement.showModal())
}

export function lightStatisticsIconCopyError(deps: LightingPanelDeps, lightStatisticsIconOptionClickEvent = 'create') {
  deps.editorCtx.projectDialogMode = lightStatisticsIconOptionClickEvent
  const isClosed = lightStatisticsIconOptionClickEvent === 'edit',
    isPreviewActiveActive = lightStatisticsIconOptionClickEvent === 'resize'
  if (
    (deps.projectFormElement.reset(),
    (deps.projectDialogKickerElement.textContent = isPreviewActiveActive
      ? 'RESIZE DASHBOARD'
      : isClosed
        ? 'EDIT PROJECT'
        : 'NEW PROJECT'),
    (deps.projectDialogTitleElement.textContent = isPreviewActiveActive
      ? '修改仪表盘分辨率'
      : isClosed
        ? '修改仪表盘'
        : '创建仪表盘项目'),
    (deps.projectSubmitElement.textContent = isPreviewActiveActive ? '应用修改' : isClosed ? '保存修改' : '创建项目'),
    (deps.projectFormElement.elements.name.value =
      isClosed || isPreviewActiveActive ? deps.editorCtx.activeProject?.document?.name || '' : '我的仪表盘'),
    (deps.projectTemplateFieldsElement.hidden = isClosed || isPreviewActiveActive),
    (deps.projectCanvasWidthElement.readOnly = false),
    (deps.projectCanvasHeightElement.readOnly = false),
    (deps.projectContentLockElement.checked = false),
    (deps.projectContentLockFieldsElement.hidden = !isPreviewActiveActive),
    deps.projectCanvasFieldsElement.classList.remove('fixed', 'name-only'),
    !isClosed && !isPreviewActiveActive)
  )
    (deps.editorCtx.isAspectLockedState = 2778),
      (deps.editorCtx.isAspectLockedValue = 1940),
      (deps.editorCtx.isAspectLocked = false),
      (deps.editorCtx.lockedCanvasWidthState = 2778),
      (deps.editorCtx.lockedCanvasWidth = 1940),
      (deps.projectCanvasWidthElement.value = '2778'),
      (deps.projectCanvasHeightElement.value = '1940'),
      deps.lightStatisticsEntityListClickEvent(),
      deps.targetPageCandidate()
  else {
    if (isClosed)
      (deps.projectCanvasFieldsElement.hidden = false), deps.projectCanvasFieldsElement.classList.add('name-only')
    else {
      deps.editorCtx.resizeWarningResolveState = ''
      const lightStatisticsIconOptionElement = Number(deps.editorCtx.activeProject?.document?.canvas?.width || 2778),
        lightStatisticsEntityOptionElement = Number(deps.editorCtx.activeProject?.document?.canvas?.height || 1940)
      ;(deps.editorCtx.isAspectLockedState = lightStatisticsIconOptionElement),
        (deps.editorCtx.isAspectLockedValue = lightStatisticsEntityOptionElement),
        (deps.editorCtx.isAspectLocked = true),
        (deps.editorCtx.lockedCanvasWidthState = lightStatisticsIconOptionElement),
        (deps.editorCtx.lockedCanvasWidth = lightStatisticsEntityOptionElement),
        (deps.projectCanvasFieldsElement.hidden = false),
        (deps.projectCanvasWidthElement.value = String(lightStatisticsIconOptionElement)),
        (deps.projectCanvasHeightElement.value = String(lightStatisticsEntityOptionElement)),
        (deps.projectCanvasHintElement.textContent =
          '默认会同步调整所有页面、控件和弹窗；勾选“锁定控件大小及位置”后保留普通控件的位置和尺寸，3D 交互外框始终跟随画布宽高。'),
        deps.lightStatisticsEntityListClickEvent(),
        deps.imageEntityDraftDocument(false)
    }
  }
  deps.setSettingsMessage(deps.projectMessageElement, ''), deps.projectDialogElement.showModal()
}

export function lightStatisticsEntityListClickEvent(deps: LightingPanelDeps) {
  const statisticsReplaceElement = Number(deps.projectCanvasWidthElement.value),
    statisticsRemoveElement = Number(deps.projectCanvasHeightElement.value)
  if (
    !Number.isInteger(statisticsReplaceElement) ||
    !Number.isInteger(statisticsRemoveElement) ||
    statisticsReplaceElement <= 0 ||
    statisticsRemoveElement <= 0
  ) {
    deps.projectAspectRatioElement.textContent = '等待输入有效分辨率'
    return
  }
  const $a2 =
      !deps.editorCtx.resizeWarningResolveState && deps.editorCtx.isAspectLocked
        ? deps.editorCtx.lockedCanvasWidthState
        : statisticsReplaceElement,
    Fa2 =
      !deps.editorCtx.resizeWarningResolveState && deps.editorCtx.isAspectLocked
        ? deps.editorCtx.lockedCanvasWidth
        : statisticsRemoveElement,
    imageEntityOptionElement = greatestCommonDivisor2($a2, Fa2)
  deps.projectAspectRatioElement.textContent = $a2 / imageEntityOptionElement + ' : ' + Fa2 / imageEntityOptionElement
}

export function imageEntityDraftDocument(
  deps: LightingPanelDeps,
  imageActionKey = !!deps.editorCtx.resizeWarningResolveState,
) {
  const Sn2 = imageActionKey || deps.editorCtx.isAspectLocked
  ;(deps.projectAspectLockElement.disabled = imageActionKey),
    deps.projectAspectLockElement.setAttribute('aria-pressed', String(Sn2)),
    deps.projectAspectLockElement.classList.toggle('locked', Sn2),
    (deps.projectAspectLockLabelElement.textContent = imageActionKey ? '固定' : Sn2 ? '已锁定' : '锁定'),
    (deps.projectAspectLockElement.title = imageActionKey
      ? 'HomeOS画布使用固定比例'
      : Sn2
        ? '点击解锁画布比例'
        : '锁定当前画布比例')
}

export function openAssetPicker(deps: LightingPanelDeps, assetTriggerButton: any) {
  if (deps.editorCtx.resizeWarningResolveState || !deps.editorCtx.isAspectLocked) return
  const assetCurrentRecord = Number(deps.editorCtx.lockedCanvasWidthState),
    assetInitialIndex = Number(deps.editorCtx.lockedCanvasWidth)
  if (!(!assetCurrentRecord || !assetInitialIndex)) {
    if (assetTriggerButton === 'width') {
      let assetMatches = Number(deps.projectCanvasWidthElement.value)
      if (!Number.isInteger(assetMatches) || assetMatches < 320 || assetMatches > 7680) return
      let round = Math.round((assetMatches * assetInitialIndex) / assetCurrentRecord)
      ;(round < 240 || round > 4320) &&
        ((round = Math.max(240, Math.min(4320, round))),
        (assetMatches = Math.max(320, Math.min(7680, Math.round((round * assetCurrentRecord) / assetInitialIndex)))),
        (deps.projectCanvasWidthElement.value = String(assetMatches))),
        (deps.projectCanvasHeightElement.value = String(round))
    } else {
      let assetOptionButtonElement = Number(deps.projectCanvasHeightElement.value)
      if (
        !Number.isInteger(assetOptionButtonElement) ||
        assetOptionButtonElement < 240 ||
        assetOptionButtonElement > 4320
      )
        return
      let round2 = Math.round((assetOptionButtonElement * assetCurrentRecord) / assetInitialIndex)
      ;(round2 < 320 || round2 > 7680) &&
        ((round2 = Math.max(320, Math.min(7680, round2))),
        (assetOptionButtonElement = Math.max(
          240,
          Math.min(4320, Math.round((round2 * assetInitialIndex) / assetCurrentRecord)),
        )),
        (deps.projectCanvasHeightElement.value = String(assetOptionButtonElement))),
        (deps.projectCanvasWidthElement.value = String(round2))
    }
  }
}

export async function assetIdToDelete(
  _deps: LightingPanelDeps,
  assetDocumentNode: any,
  requestDeleteAssetFolder: any,
  folderKind: any,
) {
  return confirmAction({
    title: '控件可能超出画布',
    message:
      '当前分辨率为 ' +
      requestDeleteAssetFolder +
      ' × ' +
      folderKind +
      '，预计有 ' +
      assetDocumentNode +
      ' 个控件会部分或全部位于画布范围之外。\n\n继续后，锁定的控件不会自动缩放或移动。你可以在编辑器中手动把它们移回画布范围内。',
    confirmLabel: '继续修改',
    cancelLabel: '返回修改',
  })
}

export function folderDocumentNode(deps: LightingPanelDeps, refreshAssetPickerViews: any) {
  const rp2 = deps.editorCtx.resizeWarningResolve
  deps.editorCtx.resizeWarningResolve = null
  deps.projectResizeWarningDialogElement?.open && deps.projectResizeWarningDialogElement.close()
  rp2?.(refreshAssetPickerViews)
}

export function closeDeletePopupDialog(deps: LightingPanelDeps, popupDeleteUsageEntries = 'create') {
  if (!deps.editorCtx.activeProject) return
  deps.editorCtx.pageDialogMode = popupDeleteUsageEntries
  const isImageAssetPicker = popupDeleteUsageEntries === 'rename'
  deps.pageFormElement.reset(),
    (deps.pageDialogKickerElement.textContent = isImageAssetPicker ? 'EDIT PAGE' : 'NEW PAGE'),
    (deps.pageDialogTitleElement.textContent = isImageAssetPicker ? '重命名页面' : '新建页面'),
    (deps.pageSubmitElement.textContent = isImageAssetPicker ? '保存修改' : '创建页面'),
    (deps.pageFormElement.elements.name.value = (isImageAssetPicker && deps.currentPage()?.name) || ''),
    deps.setSettingsMessage(deps.pageMessageElement, ''),
    deps.pageDialogElement.showModal()
}

export function documentSource(deps: LightingPanelDeps) {
  return deps.editorCtx.hasUnsavedChanges
    ? (deps.handleOperationError(new Error('当前有未保存修改，请先点击顶部的“保存”。')), true)
    : false
}

export function popupId(_deps: LightingPanelDeps, _entityLabelFor: any) {}

export async function triggerKey(deps: LightingPanelDeps) {
  const documentPages = await deps.requestJson('/license/status')
  if (documentPages?.required && !documentPages.allowed) return (navigateInShell('/activate'), documentPages)
  const sharedUsages = JSON.stringify([...(documentPages?.features || [])].sort()),
    sharedScopeText =
      deps.editorCtx.lastLicenseFeatureSignature !== null && deps.editorCtx.lastLicenseFeatureSignature !== sharedUsages
  deps.editorCtx.lastLicenseFeatureSignature = sharedUsages
  return (
    sharedScopeText && (await deps.reloadAssetCatalog({ refreshInspector: false })),
    deps.popupId(documentPages),
    documentPages
  )
}

export function findDiagramPreviewFrame(
  _deps: LightingPanelDeps,
  lightingComponentId: any,
  applyBaseLightingToPanel: any,
  baseLighting: any = null,
) {
  const normalizedLightingElement = document.querySelector<HTMLIFrameElement>(
    '.hb-component[data-component-id="' + CSS.escape(lightingComponentId) + '"] .hb-floorplan-auto-diagram-preview',
  )
  return normalizedLightingElement?.contentWindow
    ? (normalizedLightingElement.contentWindow.postMessage(
        {
          type: 'homeos-floorplan-auto-diagram-camera',
          componentId: lightingComponentId,
          command: applyBaseLightingToPanel,
          value: baseLighting,
        },
        window.location.origin,
      ),
      true)
    : false
}

export function lightInputElement(_deps: LightingPanelDeps, openAutoDiagramDialog: any, dialogComponentId: any) {
  const cancelRemovesComponentElement = document.querySelector<HTMLIFrameElement>(
    '.hb-component[data-component-id="' + CSS.escape(openAutoDiagramDialog) + '"] .hb-floorplan-auto-diagram-preview',
  )
  return cancelRemovesComponentElement?.contentWindow
    ? (cancelRemovesComponentElement.contentWindow.postMessage(
        {
          type: 'homeos-floorplan-auto-diagram-floor',
          componentId: openAutoDiagramDialog,
          command: 'set-floor',
          value: dialogComponentId,
        },
        window.location.origin,
      ),
      true)
    : false
}

export function cancelRemovesComponent(_deps: LightingPanelDeps, bindFloorplanSection: any) {
  if (!bindFloorplanSection?.isConnected) return
  const onElement = bindFloorplanSection.closest('.hb-floorplan-auto-diagram')
  if (!onElement) return
  bindFloorplanSection.classList.remove('is-ready')
  let onWindowPageshowElement = onElement.querySelector('.hb-floorplan-auto-diagram-loading')
  onWindowPageshowElement ||
    ((onWindowPageshowElement = document.createElement('div')),
    (onWindowPageshowElement.className = 'hb-floorplan-auto-diagram-loading'),
    (onWindowPageshowElement.innerHTML = '<i aria-hidden="true"></i><strong>正在重新载入3D户型…</strong>'),
    onElement.append(onWindowPageshowElement))
  const pageshowEvent = new URL(bindFloorplanSection.src, window.location.origin)
  pageshowEvent.searchParams.set('auto-diagram-refresh', String(Date.now())),
    (bindFloorplanSection.src = pageshowEvent.toString())
}

export function lightingPayload(
  deps: LightingPanelDeps,
  readBaseLightingFromPanel = deps.editorCtx.baseLightingComponentId,
) {
  return readBaseLightingFromPanel
    ? document.querySelector<HTMLIFrameElement>(
        '.hb-component[data-component-id="' +
          CSS.escape(readBaseLightingFromPanel) +
          '"] .hb-floorplan-auto-diagram-preview',
      )
    : null
}

export function lightFieldElement(deps: LightingPanelDeps, closeLightingPanel: any, cancelLightingPreview: any = null) {
  const gm2 = deps.lightingPayload()
  return gm2?.contentWindow
    ? (gm2.contentWindow.postMessage(
        {
          type: 'homeos-floorplan-auto-diagram-base-lighting',
          componentId: deps.editorCtx.baseLightingComponentId,
          command: closeLightingPanel,
          ...(cancelLightingPreview
            ? {
                lighting: cancelLightingPreview,
              }
            : {}),
        },
        window.location.origin,
      ),
      true)
    : false
}

export function openLightingPanel(deps: LightingPanelDeps, lightingHostComponentId: any) {
  const lightingPreviewFrame = normalizeBaseLighting2(lightingHostComponentId)
  for (const interactionModeDraftDocumentElement of deps.floorplanBaseLightElements) {
    const interactionModeComponent = (lightingPreviewFrame as any)[
      interactionModeDraftDocumentElement.dataset.floorplanBaseLight!
    ]
    interactionModeDraftDocumentElement.value =
      interactionModeDraftDocumentElement.step === '5'
        ? String(Math.round(interactionModeComponent))
        : String(Number(interactionModeComponent.toFixed(2)))
  }
  return lightingPreviewFrame
}

export function lightInputNode(deps: LightingPanelDeps) {
  const onLightInputNodeState: Record<string, any> = {}
  for (const onLightInputNodeInput of deps.floorplanBaseLightElements)
    onLightInputNodeState[onLightInputNodeInput.dataset.floorplanBaseLight!] = Number(onLightInputNodeInput.value)
  return normalizeBaseLighting2(onLightInputNodeState)
}

export function onFloorplanAutoLightingResetButtonClick(
  deps: LightingPanelDeps,
  { cancelPreview: onFloorplanAutoLightingSaveButtonClick = true } = {},
) {
  deps.floorplanAutoLightingPanelElement.hidden ||
    (onFloorplanAutoLightingSaveButtonClick && deps.lightFieldElement('cancel'),
    (deps.floorplanAutoLightingPanelElement.hidden = true),
    deps.floorplanAutoLightingPanelElement.setAttribute('aria-busy', 'false'),
    (deps.editorCtx.baseLightingComponentId = ''),
    (deps.editorCtx.lightingPanelDragStateState = null))
}

export function onFloorplanAutoLightingCloseButtonClick(
  deps: LightingPanelDeps,
  onFloorplanAutoLightingHandlePointerdown: any,
) {
  const gm3 = deps.lightingPayload(onFloorplanAutoLightingHandlePointerdown)
  if (!onFloorplanAutoLightingHandlePointerdown || !gm3?.contentWindow) return
  ;(deps.editorCtx.baseLightingComponentId = onFloorplanAutoLightingHandlePointerdown),
    gm3.classList.remove('is-position-mode'),
    gm3.classList.add('is-view-mode'),
    deps.mutateDocument((lightingDragEvent: any) => {
      const lightingDragEventState = findComponent2(
        lightingDragEvent,
        onFloorplanAutoLightingHandlePointerdown,
      )?.component
      lightingDragEventState?.type === 'floorplan-auto-diagram' &&
        (lightingDragEventState.properties = {
          ...(lightingDragEventState.properties || {}),
          interactionMode: 'view',
        })
    }),
    deps.openLightingPanel(deps.editorCtx.baseLightingSettings),
    (deps.floorplanAutoLightingStatusElement.textContent = '正在读取当前光照设置…'),
    (deps.floorplanAutoLightingPanelElement.hidden = false),
    deps.floorplanAutoLightingPanelElement.setAttribute('aria-busy', 'true')
  const lightingPanelBounds = deps.floorplanAutoLightingPanelElement.getBoundingClientRect()
  ;(lightingPanelBounds.right > window.innerWidth - 8 ||
    lightingPanelBounds.bottom > window.innerHeight - 8 ||
    lightingPanelBounds.left < 8 ||
    lightingPanelBounds.top < 8) &&
    ((deps.floorplanAutoLightingPanelElement.style.right = 'auto'),
    (deps.floorplanAutoLightingPanelElement.style.left =
      clampNumber2(lightingPanelBounds.left, 8, Math.max(8, window.innerWidth - lightingPanelBounds.width - 8)) + 'px'),
    (deps.floorplanAutoLightingPanelElement.style.top =
      clampNumber2(lightingPanelBounds.top, 8, Math.max(8, window.innerHeight - lightingPanelBounds.height - 8)) +
      'px')),
    deps.lightFieldElement('request-state')
}

export function applyLightingPanelDragMove(deps: LightingPanelDeps) {
  if (!deps.editorCtx.lightingPanelDragPending) return
  ;(deps.floorplanAutoLightingPanelElement.style.right = 'auto'),
    (deps.floorplanAutoLightingPanelElement.style.left = deps.editorCtx.lightingPanelDragPending.x + 'px'),
    (deps.floorplanAutoLightingPanelElement.style.top = deps.editorCtx.lightingPanelDragPending.y + 'px')
}

/* 样式应用（样式差异收集/格式化、尺寸、资源上传） */

export interface StyleApplyDeps {
  editorCtx: EditorContext
  airConditionerBaselineByComponentId: any
  iconButtonBaselineByComponentId: any
  iconButtonEffectBaselineByComponentId: any
  navigationButtonSavedSettingsByComponentId: any
  onNavigationStyleApplyConfirmButtonClick: any
  panelFrameBaselineByComponentId: any
  runAltNew: any
  runAltPeer: any
  runAuxBackup: any
  runAuxInner: any
  runAuxOld: any
  runAuxPeer: any
  runVariantFallback: any
  styleTargetCheckbox: any
}

export function collectChangedTitleButtonStyleKeys(deps: StyleApplyDeps, component: any) {
  if (!component || component.type !== 'title-button') return []
  const navigationPreviewDatasetState =
    findComponent2(deps.editorCtx.baselineDocument, component.id)?.component || component
  return Object.keys(navigationPreviewClickComponentIdState).filter(
    (onNavigationStyleApplyCloseButtonClick) =>
      JSON.stringify(deps.runAltPeer(component, onNavigationStyleApplyCloseButtonClick)) !==
      JSON.stringify(deps.runAltPeer(navigationPreviewDatasetState, onNavigationStyleApplyCloseButtonClick)),
  )
}

export function onNavigationStyleApplyCancelButtonClick(
  deps: StyleApplyDeps,
  onNavigationStyleApplyDialogClick: any,
  styleDialogClickEvent: any,
  onNavigationStyleApplyDialogClose = deps.editorCtx.activeProject?.document,
) {
  if (typeof styleDialogClickEvent == 'boolean') return styleDialogClickEvent ? '显示' : '隐藏'
  if (onNavigationStyleApplyDialogClick === 'width' || onNavigationStyleApplyDialogClick === 'height') {
    const onNavigationStyleApplyDialogCloseState = Number(
      onNavigationStyleApplyDialogClose?.canvas?.[onNavigationStyleApplyDialogClick] ||
        (onNavigationStyleApplyDialogClick === 'width' ? 2778 : 1940),
    )
    return roundField2((Number(styleDialogClickEvent || 0) / onNavigationStyleApplyDialogCloseState) * 100) + '%'
  }
  return onNavigationStyleApplyDialogClick === 'scale'
    ? roundField2(Number(styleDialogClickEvent || 0) * 100) + '%'
    : onNavigationStyleApplyDialogClick === 'rotation'
      ? roundField2(Number(styleDialogClickEvent || 0)) + '°'
      : [
            'mainSize',
            'secondarySize',
            'mainSpacing',
            'secondarySpacing',
            'secondaryLineGap',
            'mainTextLeft',
            'mainTextTop',
            'secondaryTextLeft',
            'secondaryTextTop',
            'iconSize',
            'iconLeft',
            'iconTop',
            'frameSize',
            'frameSpacing',
            'frameOffsetX',
            'frameOffsetY',
            'markerSize',
            'markerLeft',
            'markerTop',
          ].includes(onNavigationStyleApplyDialogClick)
        ? roundField2(Number(styleDialogClickEvent || 0)) + '%'
        : String(styleDialogClickEvent ?? '')
}

export function onNavigationStyleApplyConfirmButtonClick(
  _deps: StyleApplyDeps,
  styleSourceComponentId: any,
  propertyKey: any,
) {
  if (styleSourceComponentId)
    return propertyKey === 'width' || propertyKey === 'height'
      ? Number(styleSourceComponentId.position?.[propertyKey] || 100)
      : propertyKey === 'scale'
        ? Number(styleSourceComponentId.style?.scale || 1)
        : propertyKey === 'rotation'
          ? Number(styleSourceComponentId.position?.rotation || 0)
          : (styleSourceComponentId.properties?.[propertyKey] ??
            (onNavigationStyleApplyConfirmButtonClickState as any)[propertyKey])
}

export function collectChangedAirConditionerStyleKeys(deps: StyleApplyDeps, component: any) {
  if (!component || component.type !== 'air-conditioner') return []
  let selectedStylePropertyKeys = deps.airConditionerBaselineByComponentId.get(component.id)
  return (
    selectedStylePropertyKeys ||
      ((selectedStylePropertyKeys = clone2(
        findComponent2(deps.editorCtx.baselineDocument, component.id)?.component || component,
      )),
      deps.airConditionerBaselineByComponentId.set(component.id, selectedStylePropertyKeys)),
    Object.keys(onNavigationStyleApplyConfirmButtonClickValue).filter(
      (onNavigationStyleApplyConfirmButtonClickConfig) =>
        JSON.stringify(
          deps.onNavigationStyleApplyConfirmButtonClick(component, onNavigationStyleApplyConfirmButtonClickConfig),
        ) !==
        JSON.stringify(
          deps.onNavigationStyleApplyConfirmButtonClick(
            selectedStylePropertyKeys,
            onNavigationStyleApplyConfirmButtonClickConfig,
          ),
        ),
    )
  )
}

export function formatAirConditionerStyleValue(
  deps: StyleApplyDeps,
  propertyKey: any,
  value: any,
  projectDocument = deps.editorCtx.activeProject?.document,
) {
  if (typeof value == 'boolean') return value ? '显示' : '隐藏'
  if (propertyKey === 'width' || propertyKey === 'height') {
    const selectedTargetComponentIdsState = Number(
      projectDocument?.canvas?.[propertyKey] || (propertyKey === 'width' ? 2778 : 1940),
    )
    return roundField2((Number(value || 0) / selectedTargetComponentIdsState) * 100) + '%'
  }
  return ['scale', 'airflowScale', 'badgeOpacity'].includes(propertyKey)
    ? roundField2(Number(value || 0) * 100) + '%'
    : ['rotation', 'airflowRotation', 'airflowAngle'].includes(propertyKey)
      ? roundField2(Number(value || 0)) + '°'
      : propertyKey === 'airflowMotion'
        ? value === 'static'
          ? '静态'
          : '动态'
        : typeof value == 'number'
          ? roundField2(value)
          : String(value ?? '')
}

export function resolveAirConditionerStyleValue(_deps: StyleApplyDeps, styleTypeLabel: any, propertyKey: any) {
  if (styleTypeLabel)
    return propertyKey === 'width' || propertyKey === 'height'
      ? Number(styleTypeLabel.position?.[propertyKey] || 100)
      : propertyKey === 'scale'
        ? Number(styleTypeLabel.style?.scale || 1)
        : propertyKey === 'rotation'
          ? Number(styleTypeLabel.position?.rotation || 0)
          : (styleTypeLabel.properties?.[propertyKey] ?? (onNavigationStyleApplyDialogCloseValue as any)[propertyKey])
}

export function collectChangedIconButtonEffectStyleKeys(deps: StyleApplyDeps, component: any) {
  if (!component || component.type !== 'icon-button-effect') return []
  let navigationPreviousVisibilityValue = deps.iconButtonEffectBaselineByComponentId.get(component.id)
  return (
    navigationPreviousVisibilityValue ||
      ((navigationPreviousVisibilityValue = clone2(
        findComponent2(deps.editorCtx.baselineDocument, component.id)?.component || component,
      )),
      deps.iconButtonEffectBaselineByComponentId.set(component.id, navigationPreviousVisibilityValue)),
    Object.keys(styleSourceComponentIdState).filter(
      (styleSourceComponentIdValue) =>
        JSON.stringify(deps.runAltNew(component, styleSourceComponentIdValue)) !==
        JSON.stringify(deps.runAltNew(navigationPreviousVisibilityValue, styleSourceComponentIdValue)),
    )
  )
}

export function formatIconButtonEffectStyleValue(
  deps: StyleApplyDeps,
  propertyKey: any,
  value: any,
  projectDocument = deps.editorCtx.activeProject?.document,
) {
  if (typeof value == 'boolean') return value ? '显示' : '隐藏'
  if (propertyKey === 'width' || propertyKey === 'height') {
    const navigationPreviewButtonElementState = Number(
      projectDocument?.canvas?.[propertyKey] || (propertyKey === 'width' ? 2778 : 1940),
    )
    return roundField2((Number(value || 0) / navigationPreviewButtonElementState) * 100) + '%'
  }
  return [
    'buttonOpacity',
    'frameOpacity',
    'glowOffStrength',
    'glowOnStrength',
    'effectOpacity',
    'effectScale',
    'scale',
  ].includes(propertyKey)
    ? roundField2(Number(value || 0) * 100) + '%'
    : ['iconSize', 'radius', 'effectLeft', 'effectTop'].includes(propertyKey)
      ? roundField2(Number(value || 0)) + '%'
      : ['effectRotation', 'rotation'].includes(propertyKey)
        ? roundField2(Number(value || 0)) + '°'
        : ['effectFadeDuration', 'onFillFadeDuration'].includes(propertyKey)
          ? roundField2(Number(value || 0)) + ' 秒'
          : propertyKey === 'effectLayoutMode'
            ? value === 'fill'
              ? '铺满'
              : '自由'
            : String(value || '不使用')
}

export function normalizeSensorKind(_deps: StyleApplyDeps, component: any) {
  const styleComponentType = component?.properties?.sensorKind
  return ['presence', 'door-window', 'water-leak', 'smoke', 'natural-gas'].includes(styleComponentType)
    ? styleComponentType
    : 'presence'
}

export function formatSensorKindLabel(deps: StyleApplyDeps, sensorKind: any) {
  return (
    {
      presence: '人体/人在传感器',
      'door-window': '门窗传感器',
      'water-leak': '水浸传感器',
      smoke: '烟雾传感器',
      'natural-gas': '天然气传感器',
    } as any
  )[deps.runAuxBackup(sensorKind)]
}

export function resolvePresenceSensorStyleKeys(deps: StyleApplyDeps, stylePropertyCheckbox: any) {
  const selectedTargetComponentIds = ['width', 'height', 'scale', 'rotation'],
    rr3 = deps.runAuxBackup(stylePropertyCheckbox)
  return rr3 === 'presence'
    ? [
        'iconColor',
        'iconOnColor',
        'haloVisible',
        'haloScaleX',
        'haloScaleY',
        'haloRotation',
        'haloOpacity',
        'personVisible',
        'personScale',
        'personRotation',
        'personOpacity',
        'orbitDuration',
        ...selectedTargetComponentIds,
      ]
    : rr3 === 'door-window'
      ? ['iconOnColor', 'perspectiveCorners', ...selectedTargetComponentIds]
      : rr3 === 'water-leak'
        ? ['waterLeakColor', ...selectedTargetComponentIds]
        : rr3 === 'smoke'
          ? ['smokeColor', ...selectedTargetComponentIds]
          : ['naturalGasColor', ...selectedTargetComponentIds]
}

export function styleTargetCheckbox(_deps: StyleApplyDeps, styleApplyDraftDocument: any, styleTargetComponentId: any) {
  if (!styleApplyDraftDocument) return
  if (styleTargetComponentId === 'width' || styleTargetComponentId === 'height')
    return Number(styleApplyDraftDocument.position?.[styleTargetComponentId] || 100)
  if (styleTargetComponentId === 'scale') return Number(styleApplyDraftDocument.style?.scale || 1)
  if (styleTargetComponentId === 'rotation') return Number(styleApplyDraftDocument.position?.rotation || 0)
  const styleTargetComponentDraft = styleApplyDraftDocument.properties || {}
  return styleTargetComponentId === 'iconColor'
    ? (styleTargetComponentDraft.iconColor ??
        styleTargetComponentDraft.clearColor ??
        styleTargetComponentDraft.iconOffColor ??
        styleTargetComponentDraft.iconOnColor ??
        styleComponentTypeState.iconColor)
    : styleTargetComponentId === 'iconOnColor'
      ? (styleTargetComponentDraft.iconOnColor ??
        styleTargetComponentDraft.occupiedColor ??
        styleComponentTypeState.iconOnColor)
      : styleTargetComponentId === 'mainColor'
        ? (styleTargetComponentDraft.mainColor ??
          styleTargetComponentDraft.mainOffColor ??
          styleTargetComponentDraft.mainOnColor ??
          styleComponentTypeState.mainColor)
        : styleTargetComponentId === 'secondaryColor'
          ? (styleTargetComponentDraft.secondaryColor ??
            styleTargetComponentDraft.secondaryOffColor ??
            styleTargetComponentDraft.secondaryOnColor ??
            styleComponentTypeState.secondaryColor)
          : (styleTargetComponentDraft[styleTargetComponentId] ??
            (styleComponentTypeState as any)[styleTargetComponentId])
}

export function appliedStylePropertyKey(deps: StyleApplyDeps, styleApplyButton: any) {
  if (!styleApplyButton || !['icon-button', 'device-button', 'presence-sensor'].includes(styleApplyButton.type))
    return []
  let styleFeedbackTimeoutId = deps.iconButtonBaselineByComponentId.get(styleApplyButton.id)
  return (
    styleFeedbackTimeoutId ||
      ((styleFeedbackTimeoutId = clone2(
        findComponent2(deps.editorCtx.baselineDocument, styleApplyButton.id)?.component || styleApplyButton,
      )),
      deps.iconButtonBaselineByComponentId.set(styleApplyButton.id, styleFeedbackTimeoutId)),
    (styleApplyButton.type === 'presence-sensor'
      ? deps.runAuxPeer(styleApplyButton)
      : styleApplyButton.type === 'device-button'
        ? [
            'iconColor',
            'iconOnColor',
            'badgeColor',
            'badgeOpacity',
            'symbolSize',
            'badgeSize',
            'iconLeft',
            'iconTop',
            'mainColor',
            'mainSize',
            'mainWeight',
            'mainSpacing',
            'mainTextLeft',
            'mainTextTop',
            'secondaryColor',
            'secondarySize',
            'secondaryWeight',
            'secondarySpacing',
            'secondaryTextLeft',
            'secondaryTextTop',
            'width',
            'height',
            'scale',
            'rotation',
          ]
        : Object.keys(styleComponentTypeValue)
    ).filter(
      (onNavigationIconButtonClick: any) =>
        JSON.stringify(deps.styleTargetCheckbox(styleApplyButton, onNavigationIconButtonClick)) !==
        JSON.stringify(deps.styleTargetCheckbox(styleFeedbackTimeoutId, onNavigationIconButtonClick)),
    )
  )
}

export function onNavigationIconCopyButtonClick(_deps: StyleApplyDeps, navigationSelectedIconName: any, styleKey: any) {
  return navigationSelectedIconName?.type === 'presence-sensor'
    ? (styleComponentTypeConfig as any)[styleKey]
    : navigationSelectedIconName?.type !== 'device-button'
      ? (styleComponentTypeValue as any)[styleKey]
      : styleKey.startsWith('main')
        ? {
            group: '标题',
            label:
              styleKey === 'mainOnOpacity'
                ? '透明度'
                : (styleComponentTypeValue as any)[styleKey]?.label?.replace('中文', ''),
          }
        : styleKey.startsWith('secondary')
          ? {
              group: '状态',
              label:
                styleKey === 'secondaryOnOpacity'
                  ? '透明度'
                  : (styleComponentTypeValue as any)[styleKey]?.label?.replace('英文', ''),
            }
          : (styleComponentTypeValue as any)[styleKey]
}

export function navigationIconCopyError(
  deps: StyleApplyDeps,
  onNavigationIconSearchInputInput: any,
  onNavigationIconOptionsClick: any,
  navigationIconOptionClickEvent = deps.editorCtx.activeProject?.document,
) {
  if (typeof onNavigationIconOptionsClick == 'boolean') return onNavigationIconOptionsClick ? '显示' : '隐藏'
  if (onNavigationIconSearchInputInput === 'width' || onNavigationIconSearchInputInput === 'height') {
    const navigationIconOptionElement = Number(
      navigationIconOptionClickEvent?.canvas?.[onNavigationIconSearchInputInput] ||
        (onNavigationIconSearchInputInput === 'width' ? 2778 : 1940),
    )
    return roundField2((Number(onNavigationIconOptionsClick || 0) / navigationIconOptionElement) * 100) + '%'
  }
  return onNavigationIconSearchInputInput === 'scale'
    ? roundField2(Number(onNavigationIconOptionsClick || 0) * 100) + '%'
    : onNavigationIconSearchInputInput === 'perspectiveCorners'
      ? JSON.stringify(onNavigationIconOptionsClick) === JSON.stringify(DEFAULT_PERSPECTIVE_CORNERS)
        ? '默认透视'
        : '自定义透视'
      : onNavigationIconSearchInputInput === 'orbitDuration'
        ? roundField2(Number(onNavigationIconOptionsClick || 0)) + ' 秒'
        : onNavigationIconSearchInputInput === 'onFillFadeDuration'
          ? roundField2(Number(onNavigationIconOptionsClick || 0)) + ' 秒'
          : ['rotation', 'frameAngle', 'softLightAngle', 'glowAngle', 'haloRotation', 'personRotation'].includes(
                onNavigationIconSearchInputInput,
              )
            ? roundField2(Number(onNavigationIconOptionsClick || 0)) + '°'
            : [
                  'iconOffOpacity',
                  'iconOnOpacity',
                  'mainOffOpacity',
                  'mainOnOpacity',
                  'secondaryOffOpacity',
                  'secondaryOnOpacity',
                  'badgeOpacity',
                  'onFillStrength',
                  'frameOffOpacity',
                  'frameOnOpacity',
                  'softLightStrength',
                  'softLightSize',
                  'glowStrength',
                  'glowSize',
                  'haloScaleX',
                  'haloScaleY',
                  'haloOpacity',
                  'personScale',
                  'personOpacity',
                ].includes(onNavigationIconSearchInputInput)
              ? roundField2(Number(onNavigationIconOptionsClick || 0) * 100) + '%'
              : [
                    'iconSize',
                    'symbolSize',
                    'badgeSize',
                    'iconLeft',
                    'iconTop',
                    'mainTextLeft',
                    'mainTextTop',
                    'secondaryTextLeft',
                    'secondaryTextTop',
                    'cutCorner',
                  ].includes(onNavigationIconSearchInputInput)
                ? roundField2(Number(onNavigationIconOptionsClick || 0)) + '%'
                : String(onNavigationIconOptionsClick ?? '')
}

export function resolveCameraStyleValue(_deps: StyleApplyDeps, component: any, propertyKey: any) {
  if (!component) return
  if (propertyKey === 'width' || propertyKey === 'height') return Number(component.position?.[propertyKey] || 100)
  if (propertyKey === 'scale') return Number(component.style?.scale || 1)
  if (propertyKey === 'rotation') return Number(component.position?.rotation || 0)
  const navigationIconComponentId = component.properties || {}
  if (propertyKey === 'displayMode') return navigationIconComponentId.displayMode === 'snapshot' ? 'snapshot' : 'live'
  if (propertyKey === 'refreshInterval') {
    const navigationIconComponentIdState = Number(navigationIconComponentId.refreshInterval)
    return Number.isFinite(navigationIconComponentIdState)
      ? Math.max(6, Math.round(navigationIconComponentIdState))
      : 10
  }
  if (propertyKey === 'fit') return navigationIconComponentId.fit === 'contain' ? 'contain' : 'fill'
  if (propertyKey === 'radius') {
    const styleFeedbackTimeoutIdState = Number(navigationIconComponentId.radius ?? navigationIconOptionState.radius)
    return Math.max(
      0,
      Math.min(
        0.5,
        styleFeedbackTimeoutIdState > 0.5 ? styleFeedbackTimeoutIdState / 100 : styleFeedbackTimeoutIdState,
      ),
    )
  }
  return navigationIconComponentId[propertyKey] ?? (navigationIconOptionState as any)[propertyKey]
}

export function collectChangedCameraStyleKeys(deps: StyleApplyDeps, component: any) {
  if (!component || component.type !== 'camera') return []
  const navigationIconDatasetName =
    findComponent2(deps.editorCtx.baselineDocument, component.id)?.component || component
  return Object.keys(navigationIconOptionLabels).filter(
    (navigationIconDatasetNameState) =>
      JSON.stringify(deps.runAuxInner(component, navigationIconDatasetNameState)) !==
      JSON.stringify(deps.runAuxInner(navigationIconDatasetName, navigationIconDatasetNameState)),
  )
}

export function formatCameraStyleValue(
  deps: StyleApplyDeps,
  propertyKey: any,
  value: any,
  projectDocument = deps.editorCtx.activeProject?.document,
) {
  if (typeof value == 'boolean') return value ? '显示' : '隐藏'
  if (propertyKey === 'displayMode') return value === 'snapshot' ? '快照' : '实时'
  if (propertyKey === 'refreshInterval') return roundField2(Number(value || 10)) + ' 秒'
  if (propertyKey === 'fit') return value === 'contain' ? '原始比例' : '压缩 16:9'
  if (propertyKey === 'width' || propertyKey === 'height') {
    const navigationIconDraftDocumentState = Number(
      projectDocument?.canvas?.[propertyKey] || (propertyKey === 'width' ? 2778 : 1940),
    )
    return roundField2((Number(value || 0) / navigationIconDraftDocumentState) * 100) + '%'
  }
  return propertyKey === 'scale' || propertyKey === 'radius' || propertyKey === 'frameOpacity'
    ? roundField2(Number(value || 0) * 100) + '%'
    : propertyKey === 'rotation' || propertyKey === 'frameAngle'
      ? roundField2(Number(value || 0)) + '°'
      : String(value ?? '')
}

export function resolvePanelFrameStyleValue(_deps: StyleApplyDeps, component: any, navigationIconDraftDocument: any) {
  if (!component) return
  if (navigationIconDraftDocument === 'width' || navigationIconDraftDocument === 'height')
    return Number(component.position?.[navigationIconDraftDocument] || 100)
  if (navigationIconDraftDocument === 'scale') return Number(component.style?.scale || 1)
  if (navigationIconDraftDocument === 'rotation') return Number(component.position?.rotation || 0)
  const navigationIconComponent = component.properties || {}
  if (navigationIconDraftDocument === 'mainTextLeft' || navigationIconDraftDocument === 'secondaryTextLeft')
    return (
      navigationIconComponent[navigationIconDraftDocument] ??
      navigationIconComponent.textLeft ??
      (navigationIconDraftDocumentValue as any)[navigationIconDraftDocument]
    )
  if (navigationIconDraftDocument === 'mainTextTop') {
    const navigationIconPreviousValue = Math.max(1, Number(component.position?.height || 100))
    return (
      navigationIconComponent.mainTextTop ??
      Number(navigationIconComponent.textTop ?? 28) -
        (Number(navigationIconComponent.lineGap ?? 24) / navigationIconPreviousValue) * 100
    )
  }
  return navigationIconDraftDocument === 'secondaryTextTop'
    ? (navigationIconComponent.secondaryTextTop ??
        navigationIconComponent.textTop ??
        navigationIconDraftDocumentValue.secondaryTextTop)
    : (navigationIconComponent[navigationIconDraftDocument] ??
        (navigationIconDraftDocumentValue as any)[navigationIconDraftDocument])
}

export function collectChangedPanelFrameStyleKeys(deps: StyleApplyDeps, component: any) {
  if (!component || component.type !== 'panel-frame') return []
  let navigationIconVisiblePreviousValue = deps.panelFrameBaselineByComponentId.get(component.id)
  return (
    navigationIconVisiblePreviousValue ||
      ((navigationIconVisiblePreviousValue = clone2(
        findComponent2(deps.editorCtx.baselineDocument, component.id)?.component || component,
      )),
      deps.panelFrameBaselineByComponentId.set(component.id, navigationIconVisiblePreviousValue)),
    Object.keys(navigationIconDraftDocumentConfig).filter((filteredItemsEntry) =>
      !navigationIconVisiblePreviousValue || navigationIconVisiblePreviousValue.type !== 'panel-frame'
        ? true
        : JSON.stringify(deps.runAuxOld(component, filteredItemsEntry)) !==
          JSON.stringify(deps.runAuxOld(navigationIconVisiblePreviousValue, filteredItemsEntry)),
    )
  )
}

export function formatPanelFrameStyleValue(
  deps: StyleApplyDeps,
  propertyKey: any,
  value: any,
  bindAssetSection = deps.editorCtx.activeProject?.document,
) {
  if (typeof value == 'boolean') return value ? '显示' : '隐藏'
  if (propertyKey === 'width' || propertyKey === 'height') {
    const selectedTargetComponentIdsValue = Number(
      bindAssetSection?.canvas?.[propertyKey] || (propertyKey === 'width' ? 2778 : 1940),
    )
    return roundField2((Number(value || 0) / selectedTargetComponentIdsValue) * 100) + '%'
  }
  return propertyKey === 'scale'
    ? roundField2(Number(value || 0) * 100) + '%'
    : propertyKey === 'rotation' || propertyKey === 'edgeAngle' || propertyKey === 'glowAngle'
      ? roundField2(Number(value || 0)) + '°'
      : ['mainOpacity', 'secondaryOpacity', 'edgeOpacity', 'radius', 'glowStrength', 'glowSize'].includes(propertyKey)
        ? roundField2(Number(value || 0) * 100) + '%'
        : ['mainTextLeft', 'mainTextTop', 'secondaryTextLeft', 'secondaryTextTop'].includes(propertyKey)
          ? roundField2(Number(value || 0)) + '%'
          : String(value ?? '')
}

export function entryStateRecord(_deps: StyleApplyDeps, entryStateName: any, propertyKey: any) {
  if (!entryStateName) return
  if (propertyKey === 'width' || propertyKey === 'height') return Number(entryStateName.position?.[propertyKey] || 100)
  if (propertyKey === 'scale') return Number(entryStateName.style?.scale || 1)
  if (propertyKey === 'rotation') return Number(entryStateName.position?.rotation || 0)
  const availablePropertiesKey = entryStateName.properties || {},
    styleTypeLabelState = (entryStateRef as any)[propertyKey]
  return propertyKey === 'textIdleOpacity'
    ? (availablePropertiesKey[propertyKey] ?? availablePropertiesKey.idleOpacity ?? styleTypeLabelState)
    : propertyKey === 'textActiveOpacity'
      ? (availablePropertiesKey[propertyKey] ?? availablePropertiesKey.activeOpacity ?? styleTypeLabelState)
      : propertyKey === 'iconIdleOpacity'
        ? (availablePropertiesKey[propertyKey] ?? availablePropertiesKey.idleOpacity ?? styleTypeLabelState)
        : propertyKey === 'iconActiveOpacity'
          ? (availablePropertiesKey[propertyKey] ?? availablePropertiesKey.activeOpacity ?? styleTypeLabelState)
          : propertyKey === 'mainTextLeft' || propertyKey === 'secondaryTextLeft'
            ? (availablePropertiesKey[propertyKey] ?? availablePropertiesKey.textLeft ?? styleTypeLabelState)
            : propertyKey === 'mainTextTop'
              ? (availablePropertiesKey[propertyKey] ?? Number(availablePropertiesKey.textTop ?? 81.5) - 1800 / 64.36)
              : propertyKey === 'secondaryTextTop'
                ? (availablePropertiesKey[propertyKey] ?? availablePropertiesKey.textTop ?? styleTypeLabelState)
                : (availablePropertiesKey[propertyKey] ?? styleTypeLabelState)
}

export function areStyleValuesEqual(_deps: StyleApplyDeps, leftValue: any, rightValue: any) {
  return JSON.stringify(leftValue) === JSON.stringify(rightValue)
}

export function onImageAssetUploadButtonClick(
  deps: StyleApplyDeps,
  onIconButtonEffectAssetUploadButtonClick: any,
  onImageAssetUploadInputChange: any,
  onIconButtonEffectAssetUploadInputChange: any,
  assetOptionsElement: any,
) {
  if (!onIconButtonEffectAssetUploadButtonClick || !(entryStateEntry as any)[onImageAssetUploadInputChange]) return
  let navigationIconVisiblePreviousValueState = deps.navigationButtonSavedSettingsByComponentId.get(
    onIconButtonEffectAssetUploadButtonClick,
  )
  ;(!navigationIconVisiblePreviousValueState &&
    deps.runVariantFallback(onIconButtonEffectAssetUploadInputChange, assetOptionsElement)) ||
    (navigationIconVisiblePreviousValueState ||
      ((navigationIconVisiblePreviousValueState = new Map()),
      deps.navigationButtonSavedSettingsByComponentId.set(
        onIconButtonEffectAssetUploadButtonClick,
        navigationIconVisiblePreviousValueState,
      )),
    navigationIconVisiblePreviousValueState.has(onImageAssetUploadInputChange) ||
      navigationIconVisiblePreviousValueState.set(
        onImageAssetUploadInputChange,
        clone2(onIconButtonEffectAssetUploadInputChange),
      ))
}

export function onAssetOptionsClick(deps: StyleApplyDeps, assetOptionsClickEvent: any) {
  const deleteUserAssetElement = deps.navigationButtonSavedSettingsByComponentId.get(assetOptionsClickEvent?.id)
  if (deleteUserAssetElement) {
    for (const deleteUserAssetElementState of deleteUserAssetElement.keys())
      (entryStateEntry as any)[deleteUserAssetElementState] ||
        deleteUserAssetElement.delete(deleteUserAssetElementState)
    deleteUserAssetElement.size || deps.navigationButtonSavedSettingsByComponentId.delete(assetOptionsClickEvent.id)
  }
}

/** 样式应用会话需要清理的 5 张 baseline 缓存（同款集合）。 */
interface StyleApplyBaselineMaps {
  airConditionerBaselineByComponentId: Map<unknown, unknown>
  iconButtonBaselineByComponentId: Map<unknown, unknown>
  iconButtonEffectBaselineByComponentId: Map<unknown, unknown>
  navigationButtonSavedSettingsByComponentId: Map<unknown, unknown>
  panelFrameBaselineByComponentId: Map<unknown, unknown>
}

interface StyleApplyBaselineDeps extends StyleApplyBaselineMaps {
  editorCtx: EditorContext
}

/**
 * 结束一次样式应用会话：清空 baseline 缓存、关掉脉冲并关闭对话框。
 *
 * baseline 缓存按 componentId 存「上次看到的样式」；切项目/切页面后同一个 id 可能
 * 指向别的控件，不清就会把差异算错（表现为「什么都没改也显示已修改」）。
 */
export function resetStyleApplyBaselines(deps: StyleApplyBaselineDeps, dialogElement?: HTMLDialogElement | null) {
  for (const baselineMap of [
    deps.airConditionerBaselineByComponentId,
    deps.iconButtonBaselineByComponentId,
    deps.iconButtonEffectBaselineByComponentId,
    deps.navigationButtonSavedSettingsByComponentId,
    deps.panelFrameBaselineByComponentId,
  ])
    baselineMap?.clear?.()
  deps.editorCtx.appliedStyleRecord = null
  const pulseTimeouts = deps.editorCtx.styleApplyPulseByButton
  if (pulseTimeouts) {
    for (const pulseTimeout of pulseTimeouts.values()) window.clearTimeout(pulseTimeout)
    pulseTimeouts.clear()
  }
  dialogElement?.open && dialogElement.close()
}

/* 样式对话框（样式应用弹窗、资源删除、复制备份） */

export interface StyleDialogsDeps {
  editorCtx: EditorContext
  appliedStylePropertyKey: any
  applyInspectorDimensionChange: any
  entryStateRecord: any
  findReplaceableComponents: any
  handleOperationError: any
  hideAssetLargePreview: any
  imageAssetLargePreviewImageElement: any
  navigationButtonSavedSettingsByComponentId: any
  navigationIconCopyError: any
  navigationLabelTextInputElement: any
  navigationStyleApplyDialogElement: any
  navigationStyleApplyMessageElement: any
  navigationStyleApplyPropertiesElement: any
  navigationStyleApplySummaryElement: any
  navigationStyleApplyTargetDeps: any
  navigationStyleApplyTargetHeadingElement: any
  navigationStyleApplyTargetScopeElement: any
  navigationStyleApplyTitleElement: any
  onAssetOptionsClick: any
  onDeleteAssetCancelButtonClick: any
  onImageAssetFolderSelectChange: any
  onNavigationIconCopyButtonClick: any
  onNavigationStyleApplyCancelButtonClick: any
  onNavigationStyleApplyConfirmButtonClick: any
  removedComponent: any
  runAltBackup: any
  runAltCopy: any
  runAltFirst: any
  runAltLeft: any
  runAltNew: any
  runAltOuter: any
  runAltPeer: any
  runAltTwin: any
  runAuxAlt: any
  runAuxInner: any
  runAuxLower: any
  runAuxOld: any
  runAuxRight: any
  runAuxTwin: any
  runAuxVariant: any
  runCopyBackupDeps: any
  runCopyFallback: any
  runExtraLocal: any
  runShadow: any
  runVariantAux: any
  runVariantExtra: any
  runVariantFallback: any
  runVariantLower: any
  runVariantTwin: any
  styleTargetCheckbox: any
}

export function collectPendingNavigationStyleKeys(deps: StyleDialogsDeps, component: any) {
  return (
    deps.onAssetOptionsClick(component),
    [...(deps.navigationButtonSavedSettingsByComponentId.get(component?.id)?.entries() || [])]
      .filter(
        ([filteredItemsRecord, filteredItemsName]) =>
          !deps.runVariantFallback(deps.entryStateRecord(component, filteredItemsRecord), filteredItemsName),
      )
      .map(([onDeleteAssetCloseButtonClick]) => onDeleteAssetCloseButtonClick)
  )
}

export function onDeleteAssetCancelButtonClick(
  deps: StyleDialogsDeps,
  onDeleteAssetDialogClick: any,
  deleteAssetDialogClickEvent: any,
  onDeleteAssetConfirmButtonClick = deps.editorCtx.activeProject?.document,
) {
  if (typeof deleteAssetDialogClickEvent == 'boolean') return deleteAssetDialogClickEvent ? '显示' : '隐藏'
  if (onDeleteAssetDialogClick === 'width' || onDeleteAssetDialogClick === 'height') {
    const deleteAssetRequestId = Number(
      onDeleteAssetConfirmButtonClick?.canvas?.[onDeleteAssetDialogClick] ||
        (onDeleteAssetDialogClick === 'width' ? 2778 : 1940),
    )
    return roundField2((Number(deleteAssetDialogClickEvent || 0) / deleteAssetRequestId) * 100) + '%'
  }
  return onDeleteAssetDialogClick === 'scale'
    ? roundField2(Number(deleteAssetDialogClickEvent || 0) * 100) + '%'
    : onDeleteAssetDialogClick === 'rotation'
      ? roundField2(Number(deleteAssetDialogClickEvent || 0)) + '°'
      : [
            'textIdleOpacity',
            'textActiveOpacity',
            'iconIdleOpacity',
            'iconActiveOpacity',
            'frameIdleOpacity',
            'frameActiveOpacity',
            'radius',
            'glowIdleStrength',
            'glowIdleSize',
            'glowActiveStrength',
            'glowActiveSize',
          ].includes(onDeleteAssetDialogClick)
        ? roundField2(Number(deleteAssetDialogClickEvent || 0) * 100) + '%'
        : ['mainTextLeft', 'mainTextTop', 'secondaryTextLeft', 'secondaryTextTop', 'iconLeft', 'iconTop'].includes(
              onDeleteAssetDialogClick,
            )
          ? roundField2(Number(deleteAssetDialogClickEvent || 0)) + '%'
          : onDeleteAssetDialogClick === 'frameAngle' || onDeleteAssetDialogClick === 'glowAngle'
            ? roundField2(Number(deleteAssetDialogClickEvent || 0)) + '°'
            : String(deleteAssetDialogClickEvent ?? '')
}

export function applyNavigationStyleToTargets(deps: StyleDialogsDeps, targets: any, formatDetail: any) {
  return runVariantLowerCore(deps.navigationStyleApplyTargetDeps(), targets, formatDetail)
}

export function openNavigationStyleApplyDialog(deps: StyleDialogsDeps) {
  const createdInstanceName = deps.removedComponent()
  if (!deps.navigationLabelTextInputElement(createdInstanceName)) return
  const mC2 = deps.runVariantTwin(createdInstanceName),
    styleFeedbackTimeoutIdValue = deps.findReplaceableComponents(createdInstanceName)
  !mC2.length ||
    !styleFeedbackTimeoutIdValue.length ||
    ((deps.navigationStyleApplyTitleElement.textContent =
      createdInstanceName.type === 'scene-mode' ? '应用情景模式设置' : '应用导航按钮设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent =
      createdInstanceName.type === 'scene-mode' ? '应用到情景模式' : '应用到导航按钮'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel2(createdInstanceName) +
      '”中选定的修改应用到选中的' +
      (createdInstanceName.type === 'scene-mode' ? '情景模式' : '导航按钮') +
      '。图标名称、文字内容、目标页面、备注和位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...mC2.map((deleteAssetFolderError: any) => {
        const isNavigationIconMenuHidden = (entryStateEntry as any)[deleteAssetFolderError],
          $e8 = deps.entryStateRecord(createdInstanceName, deleteAssetFolderError)
        return createNavigationStyleApplyOption({
          value: deleteAssetFolderError,
          label: isNavigationIconMenuHidden.label,
          detail:
            isNavigationIconMenuHidden.group + ' · ' + deps.onDeleteAssetCancelButtonClick(deleteAssetFolderError, $e8),
        })
      }),
    ),
    deps.runVariantLower(styleFeedbackTimeoutIdValue, (onImageAssetButtonClick: any) => {
      const isImageAssetMenuHidden =
          onImageAssetButtonClick.properties?.targetPage || onImageAssetButtonClick.actions?.tap?.target || '',
        imageAssetCatalogErrorState = deps.editorCtx.activeProject.document.pages.find(
          (imageAssetCatalogError: any) => imageAssetCatalogError.path === isImageAssetMenuHidden,
        )
      return createdInstanceName.type === 'scene-mode'
        ? onImageAssetButtonClick.bindings?.entity?.entityId || '未绑定实体'
        : imageAssetCatalogErrorState
          ? '跳转到：' + imageAssetCatalogErrorState.name
          : '未设置目标页面'
    }),
    (deps.navigationStyleApplyMessageElement.hidden = true),
    (deps.navigationStyleApplyMessageElement.textContent = ''),
    (deps.editorCtx.appliedStyleRecord = {
      sourceId: createdInstanceName.id,
      type: createdInstanceName.type,
    }),
    deps.navigationStyleApplyDialogElement.showModal())
}

export function onImageAssetFolderSelectChange(
  _deps: StyleDialogsDeps,
  onImageAssetSearchInputInput: any,
  onImageAssetOptionsPointerover: any,
) {
  return typeof onImageAssetOptionsPointerover == 'boolean'
    ? onImageAssetSearchInputInput === 'animated'
      ? onImageAssetOptionsPointerover
        ? '开启'
        : '关闭'
      : onImageAssetOptionsPointerover
        ? '显示'
        : '隐藏'
    : onImageAssetSearchInputInput === 'effect'
      ? onImageAssetOptionsPointerover === 'energy'
        ? '能量'
        : '水流'
      : onImageAssetSearchInputInput === 'shape'
        ? (
            {
              straight: '折线',
              rounded: '圆角',
              curve: '曲线',
            } as any
          )[onImageAssetOptionsPointerover]
        : onImageAssetSearchInputInput === 'direction'
          ? onImageAssetOptionsPointerover === -1
            ? '反向'
            : '正向'
          : onImageAssetSearchInputInput === 'opacity' || onImageAssetSearchInputInput === 'baseOpacity'
            ? roundField2(onImageAssetOptionsPointerover * 100) + '%'
            : onImageAssetSearchInputInput === 'glow'
              ? onImageAssetOptionsPointerover + '%'
              : String(onImageAssetOptionsPointerover)
}

export function imageAssetPointerOverEvent(deps: StyleDialogsDeps) {
  const imageAssetHoverElement = deps.removedComponent()
  if (imageAssetHoverElement?.type !== 'flow-line') return
  const im2 = deps.runExtraLocal(imageAssetHoverElement),
    pe2 = deps.findReplaceableComponents(imageAssetHoverElement)
  if (!im2.length || !pe2.length) return
  const hoveredAsset = normalizeFlowLine2(imageAssetHoverElement.properties)
  ;(deps.navigationStyleApplyTitleElement.textContent = '应用流水线条设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到流水线条'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel2(imageAssetHoverElement) +
      '”的选定外观修改应用到同类控件。每条线的路径、名称和位置保持各自设置。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...im2.map((onImageAssetOptionsClick: any) =>
        createNavigationStyleApplyOption({
          value: onImageAssetOptionsClick,
          label: (FLOW_LINE_FIELDS2 as any)[onImageAssetOptionsClick],
          detail: deps.onImageAssetFolderSelectChange(
            onImageAssetOptionsClick,
            (hoveredAsset as any)[onImageAssetOptionsClick],
          ),
        }),
      ),
    ),
    deps.runVariantLower(pe2, '流水线条'),
    (deps.navigationStyleApplyMessageElement.hidden = true),
    (deps.editorCtx.appliedStyleRecord = {
      sourceId: imageAssetHoverElement.id,
      type: 'flow-line',
    }),
    deps.navigationStyleApplyDialogElement.showModal()
}

export function imageAssetClickEvent(deps: StyleDialogsDeps) {
  const imageAssetElement = deps.removedComponent()
  if (!imageAssetElement || imageAssetElement.type !== 'panel-frame') return
  const pC2 = deps.runVariantExtra(imageAssetElement),
    pe3 = deps.findReplaceableComponents(imageAssetElement)
  !pC2.length ||
    !pe3.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用底图框设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到底图框'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' + componentLabel2(imageAssetElement) + '”中选定的修改应用到选中的底图框。文字内容、备注和位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...pC2.map((mappedItemsOrigin: any) => {
        const imageAssetComponentId = (navigationIconDraftDocumentConfig as any)[mappedItemsOrigin],
          kl2 = deps.runAuxOld(imageAssetElement, mappedItemsOrigin)
        return createNavigationStyleApplyOption({
          value: mappedItemsOrigin,
          label: imageAssetComponentId.label,
          detail: imageAssetComponentId.group + ' · ' + deps.runVariantAux(mappedItemsOrigin, kl2),
        })
      }),
    ),
    deps.runVariantLower(pe3, '底图框'),
    (deps.navigationStyleApplyMessageElement.hidden = true),
    (deps.navigationStyleApplyMessageElement.textContent = ''),
    (deps.editorCtx.appliedStyleRecord = {
      sourceId: imageAssetElement.id,
      type: 'panel-frame',
    }),
    deps.navigationStyleApplyDialogElement.showModal())
}

export function openCameraStyleApplyDialog(deps: StyleDialogsDeps) {
  const createdInstanceKey = deps.removedComponent()
  if (!createdInstanceKey || createdInstanceKey.type !== 'camera') return
  const tC2 = deps.runAuxLower(createdInstanceKey),
    pe4 = deps.findReplaceableComponents(createdInstanceKey)
  !tC2.length ||
    !pe4.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用摄像头实时预览设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到摄像头实时预览'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel2(createdInstanceKey) +
      '”中选定的修改应用到选中的摄像头实时预览。实体、备注、动作和控件位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...tC2.map((mappedItemsDraft: any) => {
        const imageAssetId = (navigationIconOptionLabels as any)[mappedItemsDraft],
          pl2 = deps.runAuxInner(createdInstanceKey, mappedItemsDraft)
        return createNavigationStyleApplyOption({
          value: mappedItemsDraft,
          label: imageAssetId.label,
          detail: imageAssetId.group + ' · ' + deps.runAuxRight(mappedItemsDraft, pl2),
        })
      }),
    ),
    deps.runVariantLower(pe4, '摄像头实时预览'),
    (deps.navigationStyleApplyMessageElement.hidden = true),
    (deps.navigationStyleApplyMessageElement.textContent = ''),
    (deps.editorCtx.appliedStyleRecord = {
      sourceId: createdInstanceKey.id,
      type: 'camera',
    }),
    deps.navigationStyleApplyDialogElement.showModal())
}

export function openTitleButtonStyleApplyDialog(deps: StyleDialogsDeps) {
  const createdInstancePath = deps.removedComponent()
  if (!createdInstancePath || createdInstancePath.type !== 'title-button') return
  const wC2 = deps.runAltOuter(createdInstancePath),
    pe5 = deps.findReplaceableComponents(createdInstancePath)
  !wC2.length ||
    !pe5.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用标题按钮设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到标题按钮'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel2(createdInstancePath) +
      '”中选定的修改应用到选中的标题按钮。文字内容、图标名称、备注、动作和控件中心位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...wC2.map((imageAssetDraftDocument: any) => {
        const imageAssetComponent = (navigationPreviewClickComponentIdState as any)[imageAssetDraftDocument],
          ll2 = deps.runAltPeer(createdInstancePath, imageAssetDraftDocument)
        return createNavigationStyleApplyOption({
          value: imageAssetDraftDocument,
          label: imageAssetComponent.label,
          detail:
            imageAssetComponent.group +
            ' · ' +
            deps.onNavigationStyleApplyCancelButtonClick(imageAssetDraftDocument, ll2),
        })
      }),
    ),
    deps.runVariantLower(pe5, '标题按钮'),
    (deps.navigationStyleApplyMessageElement.hidden = true),
    (deps.navigationStyleApplyMessageElement.textContent = ''),
    (deps.editorCtx.appliedStyleRecord = {
      sourceId: createdInstancePath.id,
      type: 'title-button',
    }),
    deps.navigationStyleApplyDialogElement.showModal())
}

export function openIconButtonEffectStyleApplyDialog(deps: StyleDialogsDeps) {
  const imageAssetRecord = deps.removedComponent()
  if (!imageAssetRecord || imageAssetRecord.type !== 'icon-button-effect') return
  const nC2 = deps.runAuxAlt(imageAssetRecord),
    pe6 = deps.findReplaceableComponents(imageAssetRecord)
  !nC2.length ||
    !pe6.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用图标按钮（效果）设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到同类型控件'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel2(imageAssetRecord) +
      '”中选定的修改应用到选中的图标按钮（效果）。实体、备注、动作和按钮位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...nC2.map((mappedItemsSnapshot: any) => {
        const imageAssetSize = (styleSourceComponentIdState as any)[mappedItemsSnapshot],
          tl2 = deps.runAltNew(imageAssetRecord, mappedItemsSnapshot)
        return createNavigationStyleApplyOption({
          value: mappedItemsSnapshot,
          label: imageAssetSize.label,
          detail: imageAssetSize.group + ' · ' + deps.runAuxVariant(mappedItemsSnapshot, tl2),
        })
      }),
    ),
    deps.runVariantLower(pe6, '图标按钮（效果）'),
    (deps.navigationStyleApplyMessageElement.hidden = true),
    (deps.navigationStyleApplyMessageElement.textContent = ''),
    (deps.editorCtx.appliedStyleRecord = {
      sourceId: imageAssetRecord.id,
      type: 'icon-button-effect',
    }),
    deps.navigationStyleApplyDialogElement.showModal())
}

export function openAirConditionerStyleApplyDialog(deps: StyleDialogsDeps) {
  const createdInstanceText = deps.removedComponent()
  if (!createdInstanceText || createdInstanceText.type !== 'air-conditioner') return
  const sC2 = deps.runAltLeft(createdInstanceText),
    pe7 = deps.findReplaceableComponents(createdInstanceText)
  !sC2.length ||
    !pe7.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用空调设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到同类型控件'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel2(createdInstanceText) +
      '”中选定的修改应用到选中的空调控件。实体、备注、文字内容、动作和按钮位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...sC2.map((imageAssetSizeDraftDocument: any) => {
        const imageAssetSizeComponent = (onNavigationStyleApplyConfirmButtonClickValue as any)[
            imageAssetSizeDraftDocument
          ],
          il3 = deps.onNavigationStyleApplyConfirmButtonClick(createdInstanceText, imageAssetSizeDraftDocument)
        return createNavigationStyleApplyOption({
          value: imageAssetSizeDraftDocument,
          label: imageAssetSizeComponent.label,
          detail: imageAssetSizeComponent.group + ' · ' + deps.runAltFirst(imageAssetSizeDraftDocument, il3),
        })
      }),
    ),
    deps.runVariantLower(pe7, '空调'),
    (deps.navigationStyleApplyMessageElement.hidden = true),
    (deps.navigationStyleApplyMessageElement.textContent = ''),
    (deps.editorCtx.appliedStyleRecord = {
      sourceId: createdInstanceText.id,
      type: 'air-conditioner',
    }),
    deps.navigationStyleApplyDialogElement.showModal())
}

export function openIconButtonStyleApplyDialog(deps: StyleDialogsDeps) {
  const createdInstanceCount = deps.removedComponent()
  if (!createdInstanceCount || !['icon-button', 'device-button', 'presence-sensor'].includes(createdInstanceCount.type))
    return
  const fI2 =
      createdInstanceCount.type === 'presence-sensor'
        ? deps.runAuxTwin(createdInstanceCount)
        : createdInstanceCount.type === 'device-button'
          ? '设备按钮'
          : '图标按钮',
    eC2 = deps.appliedStylePropertyKey(createdInstanceCount),
    pe8 = deps.findReplaceableComponents(createdInstanceCount)
  !eC2.length ||
    !pe8.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用' + fI2 + '设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到同类型控件'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel2(createdInstanceCount) +
      '”中选定的修改应用到选中的' +
      fI2 +
      '。实体、备注、图标名称、文字内容和位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...eC2.map((mappedItemsSample: any) => {
        const zI2 = deps.onNavigationIconCopyButtonClick(createdInstanceCount, mappedItemsSample),
          al2 = deps.styleTargetCheckbox(createdInstanceCount, mappedItemsSample)
        return createNavigationStyleApplyOption({
          value: mappedItemsSample,
          label: zI2.label,
          detail: zI2.group + ' · ' + deps.navigationIconCopyError(mappedItemsSample, al2),
        })
      }),
    ),
    deps.runVariantLower(pe8, fI2),
    (deps.navigationStyleApplyMessageElement.hidden = true),
    (deps.navigationStyleApplyMessageElement.textContent = ''),
    (deps.editorCtx.appliedStyleRecord = {
      sourceId: createdInstanceCount.id,
      type: createdInstanceCount.type,
    }),
    deps.navigationStyleApplyDialogElement.showModal())
}

export function imageAssetMeasureError(deps: StyleDialogsDeps) {
  const createdInstanceIndex = deps.removedComponent()
  if (!createdInstanceIndex || createdInstanceIndex.type !== 'line-chart') return
  const yC2 = deps.runAltBackup(createdInstanceIndex),
    pe9 = deps.findReplaceableComponents(createdInstanceIndex)
  !yC2.length ||
    !pe9.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用折线图设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到折线图'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel2(createdInstanceIndex) +
      '”中选定的修改应用到选中的折线图。数值实体、备注、动作和位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...yC2.map((onIconButtonEffectAssetButtonClick: any) => {
        const isEffectAssetMenuHidden = (navigationVisibilityComponentValue as any)[onIconButtonEffectAssetButtonClick],
          el2 = deps.runAltCopy(createdInstanceIndex, onIconButtonEffectAssetButtonClick)
        return createNavigationStyleApplyOption({
          value: onIconButtonEffectAssetButtonClick,
          label: isEffectAssetMenuHidden.label,
          detail: isEffectAssetMenuHidden.group + ' · ' + deps.runAltTwin(onIconButtonEffectAssetButtonClick, el2),
        })
      }),
    ),
    deps.runVariantLower(
      pe9,
      (effectAssetCatalogError: any) => effectAssetCatalogError.bindings?.entity?.entityId || '未设置数值实体',
    ),
    (deps.navigationStyleApplyMessageElement.hidden = true),
    (deps.navigationStyleApplyMessageElement.textContent = ''),
    (deps.editorCtx.appliedStyleRecord = {
      sourceId: createdInstanceIndex.id,
      type: 'line-chart',
    }),
    deps.navigationStyleApplyDialogElement.showModal())
}

export function applyInspectorDimensionChange(_deps: StyleDialogsDeps, nextValue: any, target: any, dimension: string) {
  const next = clone2(nextValue)
  if (dimension === 'width') {
    const centerX = Number(target.position?.x || 0) + Number(target.position?.width || 100) / 2
    target.position = {
      ...(target.position || {}),
      x: centerX - Number(next) / 2,
      width: Number(next),
    }
    return
  }
  if (dimension === 'height') {
    const centerY = Number(target.position?.y || 0) + Number(target.position?.height || 100) / 2
    target.position = {
      ...(target.position || {}),
      y: centerY - Number(next) / 2,
      height: Number(next),
    }
    return
  }
  if (dimension === 'scale') {
    target.style = {
      ...(target.style || {}),
      scale: Number(next),
    }
    return
  }
  if (dimension === 'rotation') {
    target.position = {
      ...(target.position || {}),
      rotation: Number(next),
    }
    return
  }
  target.properties = {
    ...(target.properties || {}),
    [dimension]: next,
  }
}

export function onIconButtonEffectAssetFolderSelectChange(
  deps: StyleDialogsDeps,
  onIconButtonEffectAssetSearchInputInput: any,
  onIconButtonEffectAssetOptionsPointerover: any,
  effectAssetPointerOverEvent: any,
) {
  deps.applyInspectorDimensionChange(
    deps.entryStateRecord(onIconButtonEffectAssetSearchInputInput, effectAssetPointerOverEvent),
    onIconButtonEffectAssetOptionsPointerover,
    effectAssetPointerOverEvent,
  )
}

export function applyEffectAssetDimensionChange(
  deps: StyleDialogsDeps,
  component: any,
  onIconButtonEffectAssetOptionsClick: any,
  effectAssetClickEvent: any,
) {
  deps.applyInspectorDimensionChange(
    deps.runAuxOld(component, effectAssetClickEvent),
    onIconButtonEffectAssetOptionsClick,
    effectAssetClickEvent,
  )
}

export function applyCameraDimensionChange(
  deps: StyleDialogsDeps,
  component: any,
  effectAssetMeasureError: any,
  effectAssetDraftDocument: any,
) {
  deps.applyInspectorDimensionChange(
    deps.runAuxInner(component, effectAssetDraftDocument),
    effectAssetMeasureError,
    effectAssetDraftDocument,
  )
}

export function applyLineChartDimensionChange(
  deps: StyleDialogsDeps,
  onUndoButtonClick: any,
  onRedoButtonClick: any,
  onRecoveryRestoreButtonClick: any,
) {
  deps.applyInspectorDimensionChange(
    deps.runAltCopy(onUndoButtonClick, onRecoveryRestoreButtonClick),
    onRedoButtonClick,
    onRecoveryRestoreButtonClick,
  )
}

export function recoveredComponentId(
  deps: StyleDialogsDeps,
  onRecoveryDiscardButtonClick: any,
  onRecoveryDialogCancel: any,
  recoveryCancelEvent: any,
) {
  deps.applyInspectorDimensionChange(
    deps.runAltNew(onRecoveryDiscardButtonClick, recoveryCancelEvent),
    onRecoveryDialogCancel,
    recoveryCancelEvent,
  )
}

export function onErrorDialogCloseButtonClick(
  deps: StyleDialogsDeps,
  onErrorDialogConfirmButtonClick: any,
  onErrorDialogClick: any,
  errorDialogClickEvent: any,
) {
  deps.applyInspectorDimensionChange(
    deps.runAltPeer(onErrorDialogConfirmButtonClick, errorDialogClickEvent),
    onErrorDialogClick,
    errorDialogClickEvent,
  )
}

export function onShowSharedComponentsButtonClick(
  deps: StyleDialogsDeps,
  onShowPageComponentsButtonClick: any,
  onAddComponentButtonClick: any,
  onComponentTemplateCloseButtonClick: any,
) {
  deps.applyInspectorDimensionChange(
    deps.styleTargetCheckbox(onShowPageComponentsButtonClick, onComponentTemplateCloseButtonClick),
    onAddComponentButtonClick,
    onComponentTemplateCloseButtonClick,
  )
}

export function onComponentTemplateDialogClick(
  deps: StyleDialogsDeps,
  templateDialogClickEvent: any,
  onComponentTemplateListClick: any,
  templateListClickEvent: any,
) {
  deps.applyInspectorDimensionChange(
    deps.onNavigationStyleApplyConfirmButtonClick(templateDialogClickEvent, templateListClickEvent),
    onComponentTemplateListClick,
    templateListClickEvent,
  )
}

export function closePopupRenameDialog(deps: StyleDialogsDeps) {
  deps.editorCtx.popupBeingRenamedValue?.close()
}

export function createCopyBackupDeps(deps: StyleDialogsDeps) {
  return {
    get runCopyFallback() {
      return deps.runCopyFallback
    },
    get runShadow() {
      return deps.runShadow
    },
    get imageAssetLargePreviewImageElement() {
      return deps.imageAssetLargePreviewImageElement
    },
    get popupBeingRenamedValue() {
      return deps.editorCtx.popupBeingRenamedValue
    },
    set popupBeingRenamedValue(value) {
      deps.editorCtx.popupBeingRenamedValue = value
    },
    get hideAssetLargePreview() {
      return deps.hideAssetLargePreview
    },
    get handleOperationError() {
      return deps.handleOperationError
    },
  }
}

export function renderCopyBackupDialog(
  deps: StyleDialogsDeps,
  {
    kind: popupBeingRenamedConfig,
    title: popupBeingRenamedRef,
    subtitle: popupBeingRenamedEntry = '',
    searchPlaceholder: popupBeingRenamedRecord,
    triggerButton: popupBeingRenamedName,
    pageSize: recoveredComponentIdState,
    initialPage: initialPageNumber = 1,
    selectedText: selectedTextValue = '',
    emptyText: recoveryCancelEventState,
    itemClass: itemClassName = '',
    getPage: onErrorDialogConfirmButtonClickState,
    renderItem: onErrorDialogClickState,
    renderLeadingItems: errorDialogClickEventValue = null,
    renderTrailingItems: onShowSharedComponentsButtonClickState = null,
    buildToolbar: onShowPageComponentsButtonClickState = null,
    onSelect: onAddComponentButtonClickState,
    onDelete: onPopupNewButtonClick = null,
    onItemHover: onPopupNameCloseButtonClick = null,
    closeLegacyPickers: onPopupNameCancelButtonClick = true,
    renderSelectedActions: onPopupNameFormSubmit = null,
    renderSelectedContent: popupNameSubmitEvent = null,
  }: any,
) {
  return renderPagedPickerDialog(deps.runCopyBackupDeps(), {
    kind: popupBeingRenamedConfig,
    title: popupBeingRenamedRef,
    subtitle: popupBeingRenamedEntry,
    searchPlaceholder: popupBeingRenamedRecord,
    triggerButton: popupBeingRenamedName,
    pageSize: recoveredComponentIdState,
    initialPage: initialPageNumber,
    selectedText: selectedTextValue,
    emptyText: recoveryCancelEventState,
    itemClass: itemClassName,
    getPage: onErrorDialogConfirmButtonClickState,
    renderItem: onErrorDialogClickState,
    renderLeadingItems: errorDialogClickEventValue,
    renderTrailingItems: onShowSharedComponentsButtonClickState,
    buildToolbar: onShowPageComponentsButtonClickState,
    onSelect: onAddComponentButtonClickState,
    onDelete: onPopupNewButtonClick,
    onItemHover: onPopupNameCloseButtonClick,
    closeLegacyPickers: onPopupNameCancelButtonClick,
    renderSelectedActions: onPopupNameFormSubmit,
    renderSelectedContent: popupNameSubmitEvent,
  })
}

/* 复制备份选择器（实体/灯光/弹窗选择器、检查器同步） */

export interface CopyBackupPickersDeps {
  editorCtx: EditorContext
  ICON_PAGE_SIZE: any
  airConditionerHeightElement: any
  airConditionerLayerByComponentId: any
  airConditionerLeftElement: any
  airConditionerRotationElement: any
  airConditionerScaleElement: any
  airConditionerTopElement: any
  airConditionerWidthElement: any
  cameraHeightElement: any
  cameraLeftElement: any
  cameraRotationElement: any
  cameraScaleElement: any
  cameraTopElement: any
  cameraWidthElement: any
  canDeleteAssetFolder: any
  coverMotorButtonElement: any
  createEditorEntityPickerOption: any
  createEditorPickerCurrentEntity: any
  createIconPickerClearOption: any
  createIconPickerClearOptionState: any
  createIconPickerOption: any
  customSelectsBySelectElement: any
  dateLeftElement: any
  dateRotationElement: any
  dateScaleElement: any
  dateTopElement: any
  devicesByDeviceId: any
  editorEntityMatches: any
  editorPickerComponentTypeLabel: any
  effectVariantUrlState: any
  entitiesByEntityId: any
  errorPhase: any
  ibeAssetFolderElement: any
  ibeHeightElement: any
  ibeIconButtonElement: any
  ibeIconOptionsElement: any
  ibeLeftElement: any
  ibeRotationElement: any
  ibeScaleElement: any
  ibeTopElement: any
  ibeWidthElement: any
  iconButtonEntityButtonElement: any
  iconButtonHeightElement: any
  iconButtonIconButtonElement: any
  iconButtonIconOptionsElement: any
  iconButtonLeftElement: any
  iconButtonRotationElement: any
  iconButtonScaleElement: any
  iconButtonTopElement: any
  iconButtonWidthElement: any
  imageAssetFolderSelectElement: any
  imageEntityButtonElement: any
  imageLeftInputElement: any
  imageRotationInputElement: any
  imageScaleInputElement: any
  imageTopInputElement: any
  initActionPopupConfig: any
  inspectorSyncDeps: any
  lightStatisticsActionNoteElement: any
  lightStatisticsEntityButtonElement: any
  lightStatisticsEntityOptionsElement: any
  lightStatisticsHeightElement: any
  lightStatisticsIconButtonElement: any
  lightStatisticsIconOptionsElement: any
  lightStatisticsLeftElement: any
  lightStatisticsRotationElement: any
  lightStatisticsScaleElement: any
  lightStatisticsTopElement: any
  lightStatisticsWidthElement: any
  lineChartHeightInputElement: any
  lineChartLeftInputElement: any
  lineChartRotationInputElement: any
  lineChartScaleInputElement: any
  lineChartTopInputElement: any
  lineChartWidthInputElement: any
  loadNavigationIconOptions: any
  mutateDocument: any
  navigationEntityButtonElement: any
  navigationHeightElement: any
  navigationIconButtonElement: any
  navigationIconOptionsElement: any
  navigationLabelTextInputElement: any
  navigationLeftElement: any
  navigationRotationElement: any
  navigationScaleElement: any
  navigationTopElement: any
  navigationWidthElement: any
  navigatorElement: any
  nudgeDeps: any
  pageSelectElement: any
  panelFrameHeightInputElement: any
  panelFrameLeftInputElement: any
  panelFrameRotationInputElement: any
  panelFrameScaleInputElement: any
  panelFrameTopInputElement: any
  panelFrameWidthInputElement: any
  popupBeingRenamed: any
  entityPickerHintText: any
  popupModuleDialogElement: any
  popupModuleEntityButtonElement: any
  popupModuleEntityOptionsElement: any
  popupModuleFormElement: any
  positionPopupEntityMenu: any
  removalPageEntry: any
  removedComponent: any
  renderNavigationIconPreview: any
  renderPopupEntityOptions: any
  requestJson: any
  resolveAssetPreviewUrl: any
  runConfig: any
  runCopyBackup: any
  runCopyLast: any
  runCopyTwin: any
  runExtraAlt: any
  runExtraVariant: any
  runMode: any
  runOuter: any
  runPortion: any
  runSegment: any
  runShadow: any
  runState: any
  selectedComponentIdsFromDom: any
  setComponentsRotation: any
  syncPopupEntityButton: any
  timeLeftElement: any
  timeRotationElement: any
  timeScaleElement: any
  timeTopElement: any
  titleButtonHeightElement: any
  titleButtonIconButtonElement: any
  titleButtonIconOptionsElement: any
  titleButtonLeftElement: any
  titleButtonMenuDeps: any
  titleButtonRotationElement: any
  titleButtonScaleElement: any
  titleButtonTopElement: any
  titleButtonWidthElement: any
  vacuumMapLeftElement: any
  vacuumMapRotationElement: any
  vacuumMapScaleElement: any
  vacuumMapTopElement: any
  value: any
  weatherLeftElement: any
  weatherRotationElement: any
  weatherScaleElement: any
  weatherTopElement: any
}

export function titleButtonMenuDeps(deps: CopyBackupPickersDeps) {
  return {
    get customSelectsBySelectElement() {
      return deps.customSelectsBySelectElement
    },
    get imageAssetFolderSelectElement() {
      return deps.imageAssetFolderSelectElement
    },
    get ibeAssetFolderElement() {
      return deps.ibeAssetFolderElement
    },
    get imageAssetFolder() {
      return deps.editorCtx.imageAssetFolder
    },
    get effectAssetFolder() {
      return deps.editorCtx.effectAssetFolder
    },
    get canDeleteAssetFolder() {
      return deps.canDeleteAssetFolder
    },
    get runState() {
      return deps.runState
    },
    get runConfig() {
      return deps.runConfig
    },
    get errorPhase() {
      return deps.errorPhase
    },
    get value() {
      return deps.value
    },
    get openCustomSelect() {
      return deps.editorCtx.openCustomSelect
    },
    set openCustomSelect(value) {
      deps.editorCtx.openCustomSelect = value
    },
    get runCopyLast() {
      return deps.runCopyLast
    },
    get runOuter() {
      return deps.runOuter
    },
    get effectVariantUrlState() {
      return deps.effectVariantUrlState
    },
    get requestJson() {
      return deps.requestJson
    },
    get ICON_PAGE_SIZE() {
      return deps.ICON_PAGE_SIZE
    },
    get createIconPickerClearOptionState() {
      return deps.createIconPickerClearOptionState
    },
  }
}

export function loadNavigationIconOptions(deps: CopyBackupPickersDeps, loadTitleButtonIconOptionsElement: any) {
  return loadNavigationIconOptionsCore(deps.titleButtonMenuDeps(), loadTitleButtonIconOptionsElement)
}

export function positionTitleButtonIconMenu(deps: CopyBackupPickersDeps, registerOverflowPreviewRow: any) {
  return positionTitleButtonIconMenuCore(deps.titleButtonMenuDeps(), registerOverflowPreviewRow)
}

export function stopHoverScroll(deps: CopyBackupPickersDeps, syncEntityPickerValue: any) {
  return stopHoverScrollCore(deps.titleButtonMenuDeps(), syncEntityPickerValue)
}

export function iconTooltipElementValue(
  deps: CopyBackupPickersDeps,
  {
    optionsElement: iconTooltipElementCard,
    query: iconTooltipElementConfig = '',
    currentIcon: iconTooltipElementRef = '',
    clearLabel: iconTooltipElementEntry = '不使用图标',
    datasetKey: iconTooltipElementRecord = 'iconName',
    append: iconTooltipElementName = false,
  }: any,
) {
  return iconTooltipElementValueCore(deps.titleButtonMenuDeps(), {
    optionsElement: iconTooltipElementCard,
    query: iconTooltipElementConfig,
    currentIcon: iconTooltipElementRef,
    clearLabel: iconTooltipElementEntry,
    datasetKey: iconTooltipElementRecord,
    append: iconTooltipElementName,
  })
}

export function inspectorSyncDeps(deps: CopyBackupPickersDeps) {
  return {
    get initActionPopupConfig() {
      return deps.initActionPopupConfig
    },
    get lightStatisticsActionNoteElement() {
      return deps.lightStatisticsActionNoteElement
    },
    get activeProject() {
      return deps.editorCtx.activeProject
    },
    get Option() {
      return Option
    },
    get pageSelectElement() {
      return deps.pageSelectElement
    },
    get loadNavigationIconOptions() {
      return deps.loadNavigationIconOptions
    },
    get entities() {
      return deps.editorCtx.entities
    },
    get syncPopupEntityButton() {
      return deps.syncPopupEntityButton
    },
    get renderPopupEntityOptions() {
      return deps.renderPopupEntityOptions
    },
    get positionPopupEntityMenu() {
      return deps.positionPopupEntityMenu
    },
    get selectedComponentId() {
      return deps.editorCtx.selectedComponentId
    },
    get navigatorElement() {
      return deps.navigatorElement
    },
    get titleButtonLeftElement() {
      return deps.titleButtonLeftElement
    },
    get lightStatisticsLeftElement() {
      return deps.lightStatisticsLeftElement
    },
    get iconButtonLeftElement() {
      return deps.iconButtonLeftElement
    },
    get airConditionerLeftElement() {
      return deps.airConditionerLeftElement
    },
    get vacuumMapLeftElement() {
      return deps.vacuumMapLeftElement
    },
    get cameraLeftElement() {
      return deps.cameraLeftElement
    },
    get ibeLeftElement() {
      return deps.ibeLeftElement
    },
    get navigationLabelTextInputElement() {
      return deps.navigationLabelTextInputElement
    },
    get navigationLeftElement() {
      return deps.navigationLeftElement
    },
    get timeLeftElement() {
      return deps.timeLeftElement
    },
    get dateLeftElement() {
      return deps.dateLeftElement
    },
    get weatherLeftElement() {
      return deps.weatherLeftElement
    },
    get lineChartLeftInputElement() {
      return deps.lineChartLeftInputElement
    },
    get panelFrameLeftInputElement() {
      return deps.panelFrameLeftInputElement
    },
    get imageLeftInputElement() {
      return deps.imageLeftInputElement
    },
    get titleButtonTopElement() {
      return deps.titleButtonTopElement
    },
    get lightStatisticsTopElement() {
      return deps.lightStatisticsTopElement
    },
    get iconButtonTopElement() {
      return deps.iconButtonTopElement
    },
    get airConditionerTopElement() {
      return deps.airConditionerTopElement
    },
    get vacuumMapTopElement() {
      return deps.vacuumMapTopElement
    },
    get cameraTopElement() {
      return deps.cameraTopElement
    },
    get ibeTopElement() {
      return deps.ibeTopElement
    },
    get navigationTopElement() {
      return deps.navigationTopElement
    },
    get timeTopElement() {
      return deps.timeTopElement
    },
    get dateTopElement() {
      return deps.dateTopElement
    },
    get weatherTopElement() {
      return deps.weatherTopElement
    },
    get lineChartTopInputElement() {
      return deps.lineChartTopInputElement
    },
    get panelFrameTopInputElement() {
      return deps.panelFrameTopInputElement
    },
    get imageTopInputElement() {
      return deps.imageTopInputElement
    },
    get titleButtonScaleElement() {
      return deps.titleButtonScaleElement
    },
    get lightStatisticsScaleElement() {
      return deps.lightStatisticsScaleElement
    },
    get iconButtonScaleElement() {
      return deps.iconButtonScaleElement
    },
    get airConditionerScaleElement() {
      return deps.airConditionerScaleElement
    },
    get vacuumMapScaleElement() {
      return deps.vacuumMapScaleElement
    },
    get cameraScaleElement() {
      return deps.cameraScaleElement
    },
    get ibeScaleElement() {
      return deps.ibeScaleElement
    },
    get navigationScaleElement() {
      return deps.navigationScaleElement
    },
    get timeScaleElement() {
      return deps.timeScaleElement
    },
    get dateScaleElement() {
      return deps.dateScaleElement
    },
    get weatherScaleElement() {
      return deps.weatherScaleElement
    },
    get lineChartScaleInputElement() {
      return deps.lineChartScaleInputElement
    },
    get panelFrameScaleInputElement() {
      return deps.panelFrameScaleInputElement
    },
    get imageScaleInputElement() {
      return deps.imageScaleInputElement
    },
    get titleButtonRotationElement() {
      return deps.titleButtonRotationElement
    },
    get lightStatisticsRotationElement() {
      return deps.lightStatisticsRotationElement
    },
    get iconButtonRotationElement() {
      return deps.iconButtonRotationElement
    },
    get airConditionerRotationElement() {
      return deps.airConditionerRotationElement
    },
    get vacuumMapRotationElement() {
      return deps.vacuumMapRotationElement
    },
    get cameraRotationElement() {
      return deps.cameraRotationElement
    },
    get ibeRotationElement() {
      return deps.ibeRotationElement
    },
    get navigationRotationElement() {
      return deps.navigationRotationElement
    },
    get timeRotationElement() {
      return deps.timeRotationElement
    },
    get dateRotationElement() {
      return deps.dateRotationElement
    },
    get weatherRotationElement() {
      return deps.weatherRotationElement
    },
    get lineChartRotationInputElement() {
      return deps.lineChartRotationInputElement
    },
    get panelFrameRotationInputElement() {
      return deps.panelFrameRotationInputElement
    },
    get imageRotationInputElement() {
      return deps.imageRotationInputElement
    },
    get navigationWidthElement() {
      return deps.navigationWidthElement
    },
    get navigationHeightElement() {
      return deps.navigationHeightElement
    },
    get ibeWidthElement() {
      return deps.ibeWidthElement
    },
    get ibeHeightElement() {
      return deps.ibeHeightElement
    },
    get titleButtonWidthElement() {
      return deps.titleButtonWidthElement
    },
    get titleButtonHeightElement() {
      return deps.titleButtonHeightElement
    },
    get lightStatisticsWidthElement() {
      return deps.lightStatisticsWidthElement
    },
    get lightStatisticsHeightElement() {
      return deps.lightStatisticsHeightElement
    },
    get iconButtonWidthElement() {
      return deps.iconButtonWidthElement
    },
    get iconButtonHeightElement() {
      return deps.iconButtonHeightElement
    },
    get cameraWidthElement() {
      return deps.cameraWidthElement
    },
    get cameraHeightElement() {
      return deps.cameraHeightElement
    },
    get airConditionerWidthElement() {
      return deps.airConditionerWidthElement
    },
    get airConditionerHeightElement() {
      return deps.airConditionerHeightElement
    },
    get lineChartWidthInputElement() {
      return deps.lineChartWidthInputElement
    },
    get lineChartHeightInputElement() {
      return deps.lineChartHeightInputElement
    },
    get panelFrameWidthInputElement() {
      return deps.panelFrameWidthInputElement
    },
    get panelFrameHeightInputElement() {
      return deps.panelFrameHeightInputElement
    },
    get removedComponent() {
      return deps.removedComponent
    },
    get editorRenderer() {
      return deps.editorCtx.editorRenderer
    },
    get selectedComponentIdsFromDom() {
      return deps.selectedComponentIdsFromDom
    },
    get coverMotorButtonElement() {
      return deps.coverMotorButtonElement
    },
    get mutateDocument() {
      return deps.mutateDocument
    },
    get setComponentsRotation() {
      return deps.setComponentsRotation
    },
    get runExtraAlt() {
      return deps.runExtraAlt
    },
    get runShadow() {
      return deps.runShadow
    },
    get runExtraVariant() {
      return deps.runExtraVariant
    },
    get resolveAssetPreviewUrl() {
      return deps.resolveAssetPreviewUrl
    },
    get entitiesByEntityId() {
      return deps.entitiesByEntityId
    },
    get devicesByDeviceId() {
      return deps.devicesByDeviceId
    },
  }
}

export function syncComponentActionControls(
  deps: CopyBackupPickersDeps,
  editedActionComponent: any,
  actionControlsRoot: any,
) {
  return syncComponentActionControlsCore(deps.inspectorSyncDeps(), editedActionComponent, actionControlsRoot)
}

export function applyTransformToInspector(deps: CopyBackupPickersDeps, syncedComponentId: any, transform: any) {
  return applyTransformToInspectorCore(deps.inspectorSyncDeps(), syncedComponentId, transform)
}

export function previewModeForIcon(
  deps: CopyBackupPickersDeps,
  resetPreviewForInput: any,
  resetInputElement: any,
  bindDeviceSection: any,
  onDeviceButtonStatePrecisionSelectChange: any,
) {
  return previewModeForIconCore(
    deps.inspectorSyncDeps(),
    resetPreviewForInput,
    resetInputElement,
    bindDeviceSection,
    onDeviceButtonStatePrecisionSelectChange,
  )
}

export function sharedReferenceId(
  deps: CopyBackupPickersDeps,
  onShowEditorPreviewButtonClick: any,
  onShowDashboardPreviewButtonClick = [onShowEditorPreviewButtonClick],
) {
  return sharedReferenceIdCore(
    deps.inspectorSyncDeps(),
    onShowEditorPreviewButtonClick,
    onShowDashboardPreviewButtonClick,
  )
}

export function nudgeDeps(deps: CopyBackupPickersDeps) {
  return {
    get removalPageEntry() {
      return deps.removalPageEntry
    },
    get selectedComponentIdsSet() {
      return deps.editorCtx.selectedComponentIdsSet
    },
    get mutateDocument() {
      return deps.mutateDocument
    },
    get airConditionerLayerByComponentId() {
      return deps.airConditionerLayerByComponentId
    },
  }
}

export function nudgeDeltaX(deps: CopyBackupPickersDeps, nudgeDeltaY: any, nudgedComponentIds: any) {
  return nudgeDeltaXCore(deps.nudgeDeps(), nudgeDeltaY, nudgedComponentIds)
}

export function clickPopupListOption(
  _deps: CopyBackupPickersDeps,
  popupListItemElementPanel: any,
  dataKey: any,
  dataValue: any,
) {
  const popupMenuRectElement = document.createElement('button')
  ;(popupMenuRectElement.type = 'button'),
    (popupMenuRectElement.dataset[dataKey] = dataValue),
    popupListItemElementPanel.replaceChildren(popupMenuRectElement),
    popupMenuRectElement.click(),
    popupListItemElementPanel.replaceChildren()
}

export function onPopupListContextmenu(deps: CopyBackupPickersDeps, popupListMenuEvent: any) {
  const popupItemElement = deps.removedComponent(),
    popupMenuRect = [
      {
        button: deps.navigationIconButtonElement,
        title: popupItemElement?.type === 'scene-mode' ? '选择情景图标' : '选择导航图标',
        options: deps.navigationIconOptionsElement,
        datasetKey: 'iconName',
        current: popupItemElement?.properties?.icon || '',
        clear: '不使用图标',
      },
      {
        button: deps.ibeIconButtonElement,
        title: '选择效果按钮图标',
        options: deps.ibeIconOptionsElement,
        datasetKey: 'iconName',
        current: popupItemElement?.properties?.icon || '',
        clear: '不使用图标',
      },
      {
        button: deps.iconButtonIconButtonElement,
        title: '选择按钮图标',
        options: deps.iconButtonIconOptionsElement,
        datasetKey: 'iconName',
        current: popupItemElement?.properties?.icon || '',
        clear: popupItemElement?.type === 'device-button' ? '跟随实体图标' : '不使用图标',
      },
      {
        button: deps.titleButtonIconButtonElement,
        title: '选择标题图标',
        options: deps.titleButtonIconOptionsElement,
        datasetKey: 'iconName',
        current: popupItemElement?.properties?.icon || '',
        clear: '不使用图标',
      },
      {
        button: deps.lightStatisticsIconButtonElement,
        title: '选择统计图标',
        options: deps.lightStatisticsIconOptionsElement,
        datasetKey: 'lightStatisticsIconName',
        current: String(
          Object.hasOwn(popupItemElement?.properties || {}, 'icon')
            ? popupItemElement?.properties?.icon || ''
            : 'mdi:lightbulb-group-outline',
        ),
        clear: '不使用图标',
      },
    ].find((onPopupActionsButtonClick) => onPopupActionsButtonClick.button === popupListMenuEvent)
  if (!popupMenuRect) return false
  deps.runCopyBackup({
    kind: 'icon',
    title: popupMenuRect.title,
    searchPlaceholder: '搜索图标名称',
    triggerButton: popupListMenuEvent,
    pageSize: EDITOR_PICKER_PAGE_SIZES2.icon,
    selectedText: '',
    emptyText: '没有匹配的图标',
    itemClass: 'icon-grid',
    async getPage({
      query: isPopupActionsMenuHidden,
      page: onPopupActionsMenuClick,
      pageSize: popupActionsClickEvent,
    }: any) {
      const popupActionName = (onPopupActionsMenuClick - 1) * popupActionsClickEvent,
        popupActionTargetId = await deps.requestJson(
          '/icons?query=' +
            encodeURIComponent(isPopupActionsMenuHidden) +
            '&limit=' +
            popupActionsClickEvent +
            '&offset=' +
            popupActionName,
        )
      return {
        items: popupActionTargetId.items || [],
        total: Number(popupActionTargetId.total) || 0,
      }
    },
    renderLeadingItems: () => [],
    renderSelectedActions: () => [
      Object.assign(document.createElement('span'), {
        className: 'editor-paged-picker-current-label',
        textContent: '当前选择',
      }),
      deps.createIconPickerClearOption(popupMenuRect.current, popupMenuRect.clear),
      deps.createEditorEntityPickerOption(popupMenuRect.clear, !popupMenuRect.current),
    ],
    renderItem(popupActionTargetIdState: any) {
      const qp2 = deps.createIconPickerClearOptionState(
        popupActionTargetIdState,
        popupMenuRect.current,
        'editorPickerValue',
      )
      return ((qp2.dataset.editorPickerValue = popupActionTargetIdState.name), qp2)
    },
    onSelect: (popupActionTargetIdValue: any) =>
      deps.runCopyTwin(popupMenuRect.options, popupMenuRect.datasetKey, popupActionTargetIdValue),
  })
  return true
}

export function openEntityCopyBackupPicker(deps: CopyBackupPickersDeps, triggerElement: any) {
  const duplicatedPopupId = deps.removedComponent(),
    duplicatedPopupIdState = ['icon-button', 'device-button', 'presence-sensor'],
    duplicatedPopupIdValue =
      triggerElement === deps.imageEntityButtonElement
        ? 'image'
        : triggerElement === deps.navigationEntityButtonElement && duplicatedPopupId?.type === 'scene-mode'
          ? 'scene-mode'
          : triggerElement === deps.iconButtonEntityButtonElement &&
              duplicatedPopupIdState.includes(duplicatedPopupId?.type)
            ? duplicatedPopupId.type
            : [
                'weather',
                'line-chart',
                'title-button',
                'light-statistics',
                'icon-button-effect',
                'vacuum-map',
                'camera',
                'air-conditioner',
                'navigation-button',
              ].find((templatePageMatchValue) => deps.runExtraAlt(templatePageMatchValue).button === triggerElement)
  if (!duplicatedPopupIdValue) return false
  const draftGroupEntryState = deps.editorCtx.selectedComponentId
  if (
    deps.popupBeingRenamed(
      triggerElement,
      () => openEntityCopyBackupPicker(deps, triggerElement),
      () => deps.editorCtx.selectedComponentId === draftGroupEntryState,
    )
  )
    return true
  const ao7 = deps.runExtraAlt(duplicatedPopupIdValue),
    draftGroupComponentValue = duplicatedPopupId?.bindings?.entity?.entityId || '',
    targetComponentCollectionState =
      deps
        .runPortion(duplicatedPopupIdValue)
        .find(
          (popupDuplicateDraftDocument: any) => popupDuplicateDraftDocument.entityId === draftGroupComponentValue,
        ) || null,
    insertionCollectionState = duplicatedPopupIdValue === 'scene-mode' ? null : deps.runSegment()[0] || null,
    popupToDuplicate = deps
      .editorEntityMatches(duplicatedPopupIdValue, '')
      .findIndex((popupToDuplicateState: any) => popupToDuplicateState.entityId === draftGroupComponentValue)
  return (
    deps.runCopyBackup({
      kind: 'entity',
      title: '选择实体',
      subtitle: deps.editorPickerComponentTypeLabel(duplicatedPopupIdValue) + ' · ' + deps.entityPickerHintText,
      searchPlaceholder: '搜索实体名称或 ID',
      triggerButton: triggerElement,
      pageSize: EDITOR_PICKER_PAGE_SIZES2.entity,
      initialPage: editorEntityPickerInitialPage2(popupToDuplicate, insertionCollectionState),
      selectedText: draftGroupComponentValue || '不使用实体',
      emptyText: '没有匹配的实体',
      itemClass: 'entity-list',
      getPage({ query: popupToDuplicateValue, page: popupToDuplicateConfig }: any) {
        const yw2 = deps.editorEntityMatches(duplicatedPopupIdValue, popupToDuplicateValue)
        return editorEntityPickerPage2(yw2, popupToDuplicateConfig, insertionCollectionState)
      },
      renderLeadingItems: (popupToDuplicateRef: any) =>
        popupToDuplicateRef.page === 1 && insertionCollectionState
          ? [deps.createIconPickerOption(insertionCollectionState, draftGroupComponentValue)]
          : [],
      renderSelectedContent: () => [deps.createEditorPickerCurrentEntity(targetComponentCollectionState)],
      renderSelectedActions: () => [deps.createEditorEntityPickerOption('不使用实体', !draftGroupComponentValue)],
      renderItem: (popupDuplicateMatchState: any) =>
        deps.createIconPickerOption(popupDuplicateMatchState, draftGroupComponentValue),
      onSelect: (popupDuplicateMatchValue: any) => deps.runCopyTwin(ao7.options, 'entityId', popupDuplicateMatchValue),
    }),
    true
  )
}

export function openLightStatisticsCopyBackupPicker(deps: CopyBackupPickersDeps) {
  if (deps.removedComponent()?.type !== 'light-statistics') return false
  const templateLabelState = deps.editorCtx.selectedComponentId
  if (
    deps.popupBeingRenamed(
      deps.lightStatisticsEntityButtonElement,
      (...selfArgs: any[]) => (openLightStatisticsCopyBackupPicker as any)(deps, ...selfArgs),
      () =>
        deps.editorCtx.selectedComponentId === templateLabelState &&
        deps.removedComponent()?.type === 'light-statistics',
    )
  )
    return true
  const popupDuplicateMatchHandler = (popupDuplicateMatch: any) => {
      const duplicatedPopup = String(popupDuplicateMatch || '')
        .trim()
        .toLocaleLowerCase('zh-CN')
      return deps
        .runPortion('light-statistics')
        .map((mappedItemsOrder: any, mappedItemsScope: any) => ({
          entity: mappedItemsOrder,
          index: mappedItemsScope,
          support: lightStatisticsEntitySupport2(mappedItemsOrder),
        }))
        .filter(
          ({ entity: popupModuleCopyState }: any) =>
            !duplicatedPopup ||
            (deps.runMode(popupModuleCopyState) + ' ' + deps.renderNavigationIconPreview(popupModuleCopyState))
              .toLocaleLowerCase('zh-CN')
              .includes(duplicatedPopup),
        )
        .sort(
          (popupModuleCopyValue: any, popupModuleCopyConfig: any) =>
            Number(popupModuleCopyConfig.support.supported) - Number(popupModuleCopyValue.support.supported) ||
            +(deps.renderNavigationIconPreview(popupModuleCopyConfig.entity) === 'light') -
              +(deps.renderNavigationIconPreview(popupModuleCopyValue.entity) === 'light') ||
            popupModuleCopyValue.index - popupModuleCopyConfig.index,
        )
        .map(({ entity: popupModuleCopy }: any) => popupModuleCopy)
    },
    popupToDelete = popupDuplicateMatchHandler('').findIndex(
      (popupToDeleteState: any) => popupToDeleteState.entityId === deps.editorCtx.statisticsEntityId,
    ),
    popupDeleteCandidateState = deps.runSegment()[0] || null
  deps.runCopyBackup({
    kind: 'entity',
    title: deps.editorCtx.statisticsReplaceIndex >= 0 ? '选择替换实体' : '添加统计实体',
    subtitle: deps.entityPickerHintText,
    searchPlaceholder: '搜索实体名称或 ID',
    triggerButton: deps.lightStatisticsEntityButtonElement,
    pageSize: EDITOR_PICKER_PAGE_SIZES2.entity,
    initialPage: editorEntityPickerInitialPage2(popupToDelete, popupDeleteCandidateState),
    selectedText: deps.editorCtx.statisticsEntityId || '不使用实体',
    emptyText: '没有匹配的实体',
    itemClass: 'entity-list',
    closeLegacyPickers: false,
    getPage({ query: popupDeleteCandidate, page: bindPopupModuleSection }: any) {
      const createdComponentState = popupDuplicateMatchHandler(popupDeleteCandidate)
      return editorEntityPickerPage2(createdComponentState, bindPopupModuleSection, popupDeleteCandidateState)
    },
    renderLeadingItems: (onDeletePopupDialogClose: any) =>
      onDeletePopupDialogClose.page === 1 && popupDeleteCandidateState
        ? [deps.createIconPickerOption(popupDeleteCandidateState, deps.editorCtx.statisticsEntityId)]
        : [],
    renderItem: (onDeletePopupConfirmButtonClick: any) =>
      deps.createIconPickerOption(onDeletePopupConfirmButtonClick, deps.editorCtx.statisticsEntityId),
    onSelect: (popupIdToDelete: any) =>
      deps.runCopyTwin(deps.lightStatisticsEntityOptionsElement, 'lightStatisticsEntityId', popupIdToDelete),
  })
  return true
}

export function openPopupEntityCopyBackupPicker(deps: CopyBackupPickersDeps, popupDeleteDraftDocumentElement: any) {
  const groupWidth = popupDeleteDraftDocumentElement.closest('[data-action-trigger]'),
    popupDeleteDraftDocument = groupWidth?.querySelector('[data-popup-entity]'),
    popupEntityOptionsElement = groupWidth?.querySelector('[data-popup-entity-options]')
  if (!groupWidth || !popupDeleteDraftDocument || !popupEntityOptionsElement) return false
  if (
    deps.popupBeingRenamed(
      popupDeleteDraftDocumentElement,
      () => openPopupEntityCopyBackupPicker(deps, popupDeleteDraftDocumentElement),
      () => groupWidth.isConnected,
    )
  )
    return true
  const popupIdMatchValue = popupDeleteDraftDocument.value || '',
    popupIdMatchConfig =
      deps.editorCtx.entities.find((popupIdMatch: any) => popupIdMatch.entityId === popupIdMatchValue) || null,
    clearPopupModuleReferencesState = deps.runSegment()[0] || null,
    clearPopupModuleReferences = (clearPopupModuleReferencesValue: any) => {
      const groupHeight = String(clearPopupModuleReferencesValue || '')
        .trim()
        .toLocaleLowerCase('zh-CN')
      return deps.editorCtx.entities.filter(
        (componentNodesState: any) =>
          !componentNodesState.virtual &&
          (!groupHeight ||
            (deps.runMode(componentNodesState) + ' ' + componentNodesState.entityId)
              .toLocaleLowerCase('zh-CN')
              .includes(groupHeight)),
      )
    },
    createdWidthState = clearPopupModuleReferences('').findIndex(
      (componentNodes: any) => componentNodes.entityId === popupIdMatchValue,
    )
  return (
    deps.runCopyBackup({
      kind: 'entity',
      title: '选择弹窗实体',
      subtitle: deps.entityPickerHintText,
      searchPlaceholder: '搜索实体名称或 ID',
      triggerButton: popupDeleteDraftDocumentElement,
      pageSize: EDITOR_PICKER_PAGE_SIZES2.entity,
      initialPage: editorEntityPickerInitialPage2(createdWidthState, clearPopupModuleReferencesState),
      selectedText: popupIdMatchValue || '不使用实体',
      emptyText: '没有匹配的实体',
      itemClass: 'entity-list',
      getPage({ query: componentNode, page: componentActionKey }: any) {
        const createdHeightValue = clearPopupModuleReferences(componentNode)
        return editorEntityPickerPage2(createdHeightValue, componentActionKey, clearPopupModuleReferencesState)
      },
      renderItem: (componentActionValue: any) => deps.createIconPickerOption(componentActionValue, popupIdMatchValue),
      renderLeadingItems: (popupPage: any) =>
        popupPage.page === 1 && clearPopupModuleReferencesState
          ? [deps.createIconPickerOption(clearPopupModuleReferencesState, popupIdMatchValue)]
          : [],
      renderSelectedContent: () => [deps.createEditorPickerCurrentEntity(popupIdMatchConfig)],
      renderSelectedActions: () => [deps.createEditorEntityPickerOption('不使用实体', !popupIdMatchValue)],
      onSelect: (onPopupModuleCloseButtonClick: any) =>
        deps.runCopyTwin(popupEntityOptionsElement, 'popupActionEntityId', onPopupModuleCloseButtonClick),
    }),
    true
  )
}

export function onPopupModuleCancelButtonClick(deps: CopyBackupPickersDeps) {
  if (!deps.popupModuleDialogElement.open) return false
  if (
    deps.popupBeingRenamed(
      deps.popupModuleEntityButtonElement,
      (...selfArgs: any[]) => (onPopupModuleCancelButtonClick as any)(deps, ...selfArgs),
      () => deps.popupModuleDialogElement.open,
    )
  )
    return true
  const onPopupModuleCancelButtonClickState = deps.popupModuleFormElement.elements.entityId.value || '',
    onPopupModuleEntityButtonClickState =
      deps.editorCtx.entities.find(
        (onPopupModuleEntityButtonClick: any) =>
          onPopupModuleEntityButtonClick.entityId === onPopupModuleCancelButtonClickState,
      ) || null,
    isPopupModuleEntityMenuHidden = deps.runSegment()[0] || null,
    isPopupModuleEntityMenuHiddenHandler = (onSoundToggleButtonClickState: any) => {
      const soundToggleDocument = String(onSoundToggleButtonClickState || '')
        .trim()
        .toLocaleLowerCase('zh-CN')
      return deps.editorCtx.entities
        .map((mappedItemsRange: any, mappedItemsSpan: any) => ({
          entity: mappedItemsRange,
          index: mappedItemsSpan,
        }))
        .filter(
          ({ entity: onShowPageEditorButtonClickValue }: any) =>
            !onShowPageEditorButtonClickValue.virtual &&
            (!soundToggleDocument ||
              (deps.runMode(onShowPageEditorButtonClickValue) + ' ' + onShowPageEditorButtonClickValue.entityId)
                .toLocaleLowerCase('zh-CN')
                .includes(soundToggleDocument)),
        )
        .sort(
          (onShowPopupEditorButtonClickState: any, onProjectSelectChangeState: any) =>
            Number(
              popupModuleEntityRecommended2(
                onProjectSelectChangeState.entity,
                deps.popupModuleFormElement.elements.type.value,
              ),
            ) -
              Number(
                popupModuleEntityRecommended2(
                  onShowPopupEditorButtonClickState.entity,
                  deps.popupModuleFormElement.elements.type.value,
                ),
              ) || onShowPopupEditorButtonClickState.index - onProjectSelectChangeState.index,
        )
        .map(({ entity: mappedItemsOffset }: any) => mappedItemsOffset)
    },
    selectedPageComponentState = isPopupModuleEntityMenuHiddenHandler('').findIndex(
      (onPopupModuleEntitySearchInputInput: any) =>
        onPopupModuleEntitySearchInputInput.entityId === onPopupModuleCancelButtonClickState,
    )
  return (
    deps.runCopyBackup({
      kind: 'entity',
      title: '选择模块实体',
      subtitle: deps.entityPickerHintText,
      searchPlaceholder: '搜索实体名称或 ID',
      triggerButton: deps.popupModuleEntityButtonElement,
      pageSize: EDITOR_PICKER_PAGE_SIZES2.entity,
      initialPage: editorEntityPickerInitialPage2(selectedPageComponentState, isPopupModuleEntityMenuHidden),
      selectedText: onPopupModuleCancelButtonClickState || '不使用实体',
      emptyText: '没有匹配的实体',
      itemClass: 'entity-list',
      getPage({ query: onPopupModuleEntityOptionsClick, page: popupModuleEntityClickEvent }: any) {
        const popupModuleEntityElement = isPopupModuleEntityMenuHiddenHandler(onPopupModuleEntityOptionsClick)
        return editorEntityPickerPage2(
          popupModuleEntityElement,
          popupModuleEntityClickEvent,
          isPopupModuleEntityMenuHidden,
        )
      },
      renderItem: (onPopupNewButtonClickState: any) =>
        deps.createIconPickerOption(onPopupNewButtonClickState, onPopupModuleCancelButtonClickState),
      renderLeadingItems: (onPopupNameCloseButtonClickState: any) =>
        onPopupNameCloseButtonClickState.page === 1 && isPopupModuleEntityMenuHidden
          ? [deps.createIconPickerOption(isPopupModuleEntityMenuHidden, onPopupModuleCancelButtonClickState)]
          : [],
      renderSelectedContent: () => [deps.createEditorPickerCurrentEntity(onPopupModuleEntityButtonClickState)],
      renderSelectedActions: () => [
        deps.createEditorEntityPickerOption('不使用实体', !onPopupModuleCancelButtonClickState),
      ],
      onSelect: (onPopupNameCancelButtonClickState: any) =>
        deps.runCopyTwin(
          deps.popupModuleEntityOptionsElement,
          'popupModuleEntityId',
          onPopupNameCancelButtonClickState,
        ),
    }),
    true
  )
}

/* 工作区与文档（仪表盘预览、页面/组件树、分组、选择与文档变更） */

export interface WorkspaceDocumentDeps {
  editorCtx: EditorContext
  airConditionerPreviewStateByComponentId: any
  clearComponentSelection: any
  collectComponentsByType: (...args: any[]) => any[]
  componentGroupRenameDialogElement: any
  componentGroupRenameInputElement: any
  componentGroupRenameMessageElement: any
  componentListForScope: any
  coverMotorButtonElement: any
  currentPage: any
  customPopupEditorElement: any
  dashboardDisplayHintElement: any
  dashboardDisplayLinkElement: any
  dashboardPreviewElement: any
  defaultPageActionElement: any
  displayDeviceCountElement: any
  editorCanvasElement: any
  ensureEditorRenderer: any
  findPageComponentsByType: any
  handleOperationError: any
  historySeriesCacheById: any
  iconButtonEffectPreviewStateByComponentId: any
  iconButtonPreviewStateByComponentId: any
  loadNavigationIconOptions: any
  mutateDocument: any
  navigationPreviewStateByComponentId: any
  navigatorContentElement: any
  pageActionsButtonElement: any
  pageNewButtonElement: any
  pageSelectElement: any
  projectSummary: any
  renderComponentLists: any
  renderCustomPopupEditor: any
  renderWorkspaceResolution: any
  resetPreviewStates: any
  resizeWorkspaceCanvas: any
  runAuxBackup: any
  runCase: any
  runSlot: any
  runtimeStateCacheById: any
  setComponentScope: any
  setSettingsMessage: any
  showDashboardPreviewButtonElement: any
  showEditorPreviewButtonElement: any
  showPageEditorElement: any
  showPopupEditorButtonElement: any
  showPopupEditorElement: any
  syncAddComponentButton: any
  syncDefaultPageAction: any
  syncRendererSelection: any
  unbindDisplayDeviceError: any
  value: any
  virtualEntityStateCacheById: any
  workspaceResolutionElement: any
  workspaceTitleElement: any
}

export function destroyDashboardPreviewRenderer(deps: WorkspaceDocumentDeps) {
  deps.editorCtx.dashboardPreviewRenderer?.destroy(), (deps.editorCtx.dashboardPreviewRenderer = null)
}

export function renderDashboardPreview(
  deps: WorkspaceDocumentDeps,
  displayDeviceUnbindButtonElement = deps.pageSelectElement.value,
) {
  if (deps.editorCtx.editorMode !== 'dashboard') {
    deps.runSlot()
    return
  }
  if (!deps.editorCtx.activeProject?.document?.pages?.length) {
    deps.runSlot(),
      (deps.dashboardPreviewElement.innerHTML =
        '<div class="canvas-message"><strong>' +
        (deps.editorCtx.activeProject ? '请从左侧新建页面。' : '请从左侧新建仪表盘。') +
        '</strong></div>')
    return
  }
  deps.editorCtx.dashboardPreviewRenderer ||
    ((deps.editorCtx.dashboardPreviewRenderer = new PanelRenderer2(deps.dashboardPreviewElement, {
      editable: false,
      editorWorkspace: true,
      historySeriesCache: deps.historySeriesCacheById,
      runtimeStateCache: deps.runtimeStateCacheById,
      virtualEntityStateCache: deps.virtualEntityStateCacheById,
      onError: deps.handleOperationError,
      onPageChange(confirmedUnbind: any) {
        ;(deps.pageSelectElement.value = confirmedUnbind.path), deps.loadNavigationIconOptions(deps.pageSelectElement)
      },
    })),
    deps.editorCtx.dashboardPreviewRenderer.setEntityCatalog(
      deps.editorCtx.entities,
      deps.editorCtx.entityResourcesByDeviceId,
      deps.editorCtx.devices,
    )),
    deps.editorCtx.dashboardPreviewRenderer.setDocument(
      deps.editorCtx.activeProject.document,
      displayDeviceUnbindButtonElement,
    )
}

export function unbindDisplayDeviceError(deps: WorkspaceDocumentDeps) {
  const trim = String(deps.editorCtx.activeProject?.document?.name || '').trim(),
    openDisplayDevicesDialogState = deps.editorCtx.editorMode === 'dashboard' && !!trim
  if (((deps.dashboardDisplayHintElement.hidden = !openDisplayDevicesDialogState), !openDisplayDevicesDialogState)) {
    deps.dashboardDisplayLinkElement.removeAttribute('href'), (deps.dashboardDisplayLinkElement.textContent = '')
    return
  }
  // 用仪表盘名称寻址（/homeos/{name}）：地址简洁、可手抄/做书签；后端 named_display_page 与
  // /display/{project_id} 同一套鉴权。projectId 形态留给展示页内部按主键定位。
  const uRL = new URL('/homeos/' + encodeURIComponent(trim), window.location.origin)
  ;(deps.dashboardDisplayLinkElement.href = uRL.href),
    (deps.dashboardDisplayLinkElement.textContent = decodeURI(uRL.href)),
    (deps.dashboardDisplayLinkElement.title = uRL.href)
}

export function renderWorkspaceResolution(deps: WorkspaceDocumentDeps) {
  deps.editorCtx.dashboardFontSettings?.sync()
  const documentCanvas = deps.editorCtx.activeProject?.document?.canvas,
    canvasWidthValue = Number(documentCanvas?.width),
    canvasHeightValue = Number(documentCanvas?.height),
    finite =
      deps.editorCtx.editorMode !== 'popup' &&
      Number.isFinite(canvasWidthValue) &&
      canvasWidthValue > 0 &&
      Number.isFinite(canvasHeightValue) &&
      canvasHeightValue > 0
  ;(deps.workspaceResolutionElement.hidden = !finite),
    (deps.workspaceResolutionElement.textContent = finite
      ? Math.round(canvasWidthValue) + ' × ' + Math.round(canvasHeightValue)
      : '')
}

export function setEditorMode(deps: WorkspaceDocumentDeps, editorModeValue: any) {
  deps.editorCtx.editorMode = ['edit', 'dashboard', 'popup'].includes(editorModeValue) ? editorModeValue : 'edit'
  const isEditingPage = deps.editorCtx.editorMode === 'edit',
    isDashboardMode = deps.editorCtx.editorMode === 'dashboard',
    isPopupMode = deps.editorCtx.editorMode === 'popup'
  ;(deps.showPopupEditorButtonElement.hidden = isPopupMode),
    (deps.pageNewButtonElement.hidden = !isPopupMode),
    // 离开仪表盘预览必须销毁预览渲染器：它自带 30s 历史轮询、一条 `/ws/runtime`
    // 连接和一份独立 DOM（还持有实体表）。不销毁的话，切回页面画布后这份实例会一直
    // 活着，同时再开第二个渲染器时就会出现两条重复订阅。
    isDashboardMode || destroyDashboardPreviewRenderer(deps),
    deps.navigatorContentElement.classList.toggle('popup-mode', isPopupMode),
    deps.showPageEditorElement.classList.toggle('active', !isPopupMode),
    deps.showPageEditorElement.setAttribute('aria-selected', String(!isPopupMode)),
    deps.showPopupEditorElement.classList.toggle('active', isPopupMode),
    deps.showPopupEditorElement.setAttribute('aria-selected', String(isPopupMode)),
    isEditingPage || deps.resetPreviewStates(),
    (deps.editorCanvasElement.hidden = !isEditingPage),
    (deps.dashboardPreviewElement.hidden = !isDashboardMode),
    (deps.customPopupEditorElement.hidden = !isPopupMode),
    deps.displayDeviceCountElement.classList.toggle('empty', !deps.editorCtx.activeProject),
    (deps.workspaceTitleElement.textContent = isDashboardMode ? '仪表盘' : isPopupMode ? '组合弹窗' : '页面画布'),
    deps.renderWorkspaceResolution(),
    deps.unbindDisplayDeviceError()
  for (const [modeToggleButton, modeToggleActive] of [
    [deps.showEditorPreviewButtonElement, isEditingPage],
    [deps.showDashboardPreviewButtonElement, isDashboardMode],
  ])
    modeToggleButton.classList.toggle('active', modeToggleActive),
      modeToggleButton.setAttribute('aria-selected', String(modeToggleActive))
  isEditingPage
    ? (deps.runSlot(),
      deps.editorCtx.activeProject?.document?.pages?.length &&
        (deps.ensureEditorRenderer().setDocument(deps.editorCtx.activeProject.document, deps.pageSelectElement.value),
        deps.editorCtx.editorRenderer.setSelectedComponents(
          [...deps.editorCtx.selectedComponentIdsSet],
          deps.editorCtx.selectedComponentId,
        )),
      window.requestAnimationFrame(deps.resizeWorkspaceCanvas))
    : isDashboardMode
      ? (deps.editorCtx.editorRenderer?.destroy(),
        (deps.editorCtx.editorRenderer = null),
        deps.runCase(),
        window.requestAnimationFrame(() => deps.editorCtx.dashboardPreviewRenderer?.resize()))
      : isPopupMode &&
        (deps.clearComponentSelection(),
        deps.renderComponentLists(),
        deps.coverMotorButtonElement(),
        deps.editorCtx.editorRenderer?.destroy(),
        (deps.editorCtx.editorRenderer = null),
        deps.runSlot(),
        deps.renderCustomPopupEditor())
}

export function syncDefaultPageAction(
  deps: WorkspaceDocumentDeps,
  hasPages = !!deps.editorCtx.activeProject?.document?.pages?.length,
) {
  if (deps.defaultPageActionElement) {
    const ct2 = deps.currentPage(),
      isCurrentDefaultPage = !!(ct2 && deps.editorCtx.activeProject?.document?.defaultPagePath === ct2.path)
    ;(deps.defaultPageActionElement.textContent = isCurrentDefaultPage ? '已是默认首屏' : '设为默认首屏'),
      (deps.defaultPageActionElement.disabled = !hasPages || isCurrentDefaultPage)
  }
}

export function setPageControlsEnabled(deps: WorkspaceDocumentDeps, controlsEnabled: any) {
  ;(deps.pageSelectElement.disabled = !controlsEnabled),
    (deps.pageActionsButtonElement.disabled = !controlsEnabled),
    deps.syncDefaultPageAction(controlsEnabled),
    deps.syncAddComponentButton(),
    deps.loadNavigationIconOptions(deps.pageSelectElement),
    controlsEnabled || deps.value()
}

export function resizeWorkspaceCanvas(deps: WorkspaceDocumentDeps) {
  if (!deps.editorCtx.activeProject) return
  const computedStyle = window.getComputedStyle(deps.displayDeviceCountElement),
    availableWidthPx =
      deps.displayDeviceCountElement.clientWidth -
      Number.parseFloat(computedStyle.paddingLeft) -
      Number.parseFloat(computedStyle.paddingRight),
    availableHeightPx =
      deps.displayDeviceCountElement.clientHeight -
      Number.parseFloat(computedStyle.paddingTop) -
      Number.parseFloat(computedStyle.paddingBottom),
    canvasWidthPx = deps.editorCtx.activeProject.document.canvas.width || 2778,
    canvasHeightPx = deps.editorCtx.activeProject.document.canvas.height || 1940,
    canvasAspectRatio = canvasWidthPx / canvasHeightPx,
    isHeightLimited = availableWidthPx / availableHeightPx > canvasAspectRatio,
    renderWidthPx = isHeightLimited ? availableHeightPx * canvasAspectRatio : availableWidthPx,
    renderHeightPx = isHeightLimited ? availableHeightPx : availableWidthPx / canvasAspectRatio
  ;(deps.editorCanvasElement.style.width = Math.max(1, renderWidthPx) + 'px'),
    (deps.editorCanvasElement.style.height = Math.max(1, renderHeightPx) + 'px'),
    (deps.dashboardPreviewElement.style.width = Math.max(1, renderWidthPx) + 'px'),
    (deps.dashboardPreviewElement.style.height = Math.max(1, renderHeightPx) + 'px'),
    window.requestAnimationFrame(() => {
      deps.editorCtx.editorRenderer?.resize(), deps.editorCtx.dashboardPreviewRenderer?.resize()
    })
}

export function ensureMarqueeOverlay(deps: WorkspaceDocumentDeps) {
  let overlay = deps.editorCanvasElement.querySelector('.sc-marquee') as HTMLDivElement | null
  if (!overlay) {
    overlay = document.createElement('div')
    overlay.className = 'sc-marquee'
    overlay.hidden = true
    deps.editorCanvasElement.appendChild(overlay)
  }
  return overlay
}

export function currentPage(deps: WorkspaceDocumentDeps) {
  return (
    deps.editorCtx.activeProject?.document?.pages?.find(
      (pageEntryCandidate: any) => pageEntryCandidate.path === deps.pageSelectElement.value,
    ) ||
    deps.editorCtx.activeProject?.document?.pages?.[0] ||
    null
  )
}

export function groupSelectedComponents(deps: WorkspaceDocumentDeps, requestedComponentIds: any) {
  const groupedComponentIds = [...new Set(requestedComponentIds || [])]
  if (!canGroupComponents2(groupedComponentIds, deps.editorCtx.activeProject?.document)) {
    deps.handleOperationError(new Error('请选择同一页面或同一侧边栏中的两个或更多控件后再成组。'))
    return
  }
  const newGroupId = newId2('group')
  return (
    (deps.editorCtx.selectedComponentId = newGroupId),
    (deps.editorCtx.selectedComponentIdsSet = new Set([newGroupId])),
    (deps.editorCtx.selectionAnchorComponentId = newGroupId),
    (deps.editorCtx.activeGroupId = null),
    deps.mutateDocument((groupDocument: any) => {
      const groupComponentLocations = groupedComponentIds.map((groupIdItem) =>
        componentDirectLocation2(groupDocument, groupIdItem),
      )
      if (groupComponentLocations.some((resolvedLocation) => !resolvedLocation)) return
      const collection = groupComponentLocations[0].collection,
        sort = groupComponentLocations
          .map((componentLocationItem) => componentLocationItem.component)
          .sort((componentA, componentB) => collection.indexOf(componentA) - collection.indexOf(componentB)),
        memberBounds = sort.map((boundsMemberComponent) => componentBounds2(boundsMemberComponent)),
        groupMinLeft = Math.min(...memberBounds.map((minLeftBounds) => minLeftBounds.left)),
        groupMinTop = Math.min(...memberBounds.map((minTopBounds) => minTopBounds.top)),
        groupMaxRight = Math.max(...memberBounds.map((maxRightBounds) => maxRightBounds.right)),
        groupMaxBottom = Math.max(...memberBounds.map((maxBottomBounds) => maxBottomBounds.bottom)),
        groupInsertIndex = Math.min(...sort.map((insertMemberComponent) => collection.indexOf(insertMemberComponent))),
        groupChildComponents = sort.map((childSourceComponent) => ({
          ...childSourceComponent,
          position: {
            ...(childSourceComponent.position || {}),
            x: Number(childSourceComponent.position?.x || 0) - groupMinLeft,
            y: Number(childSourceComponent.position?.y || 0) - groupMinTop,
          },
        })),
        groupComponent = {
          id: newGroupId,
          type: 'group',
          componentVersion: 1,
          position: {
            x: groupMinLeft,
            y: groupMinTop,
            width: Math.max(1, groupMaxRight - groupMinLeft),
            height: Math.max(1, groupMaxBottom - groupMinTop),
            rotation: 0,
            zIndex: 1,
          },
          properties: {
            label: groupNameForCollection2(collection),
          },
          bindings: {} as Record<string, any>,
          actions: {} as Record<string, any>,
          style: {} as Record<string, any>,
          children: groupChildComponents,
        },
        set = new Set(groupedComponentIds),
        filter = collection.filter((collectionComponent: any) => !set.has(collectionComponent.id))
      if (
        (filter.splice(Math.min(groupInsertIndex, filter.length), 0, groupComponent),
        collection.splice(0, collection.length, ...filter),
        applyCollectionLayerOrder2(collection),
        groupComponentLocations[0].scope === 'shared')
      ) {
        for (const sharedSyncPageEntry of groupDocument.pages || []) {
          const pageSharedIds = sharedSyncPageEntry.sharedComponentIds || [],
            matchedSharedIndexes = pageSharedIds
              .map((sharedIdEntry: any, sharedIdIndex: any) => (set.has(sharedIdEntry) ? sharedIdIndex : -1))
              .filter((sharedIndex: any) => sharedIndex >= 0)
          if (!matchedSharedIndexes.length) continue
          const firstSharedIndex = Math.min(...matchedSharedIndexes),
            remainingSharedIds = pageSharedIds.filter((remainingSharedIdEntry: any) => !set.has(remainingSharedIdEntry))
          remainingSharedIds.splice(Math.min(firstSharedIndex, remainingSharedIds.length), 0, newGroupId),
            (sharedSyncPageEntry.sharedComponentIds = [...new Set(remainingSharedIds)])
        }
        syncSharedComponentReferenceOrder2(groupDocument)
      }
    })
  )
}

export function ungroupComponent(deps: WorkspaceDocumentDeps, groupIdToUngroup: any) {
  const groupLocationEntry = findComponentLocation2(deps.editorCtx.activeProject?.document, groupIdToUngroup)
  if (!groupLocationEntry || groupLocationEntry.component.type !== 'group') return
  const groupChildIds = (groupLocationEntry.component.children || []).map(
    (groupChildComponent: any) => groupChildComponent.id,
  )
  ;(deps.editorCtx.selectedComponentId = groupChildIds[0] || null),
    (deps.editorCtx.selectedComponentIdsSet = new Set(groupChildIds)),
    (deps.editorCtx.selectionAnchorComponentId = deps.editorCtx.selectedComponentId),
    (deps.editorCtx.activeGroupId = null),
    deps.mutateDocument((ungroupDocument: any) => {
      const ungroupLocation = findComponentLocation2(ungroupDocument, groupIdToUngroup)
      if (!ungroupLocation || ungroupLocation.component.type !== 'group') return
      const groupPosition = ungroupLocation.component.position || {},
        groupStyle = ungroupLocation.component.style || {},
        groupRotationDeg = Number(groupPosition.rotation || 0),
        groupScale = Math.max(0.01, Math.min(5, Number(groupStyle.scale || 1))),
        groupRotationRad = (groupRotationDeg * Math.PI) / 180,
        cos = Math.cos(groupRotationRad),
        sin = Math.sin(groupRotationRad),
        groupWidthPx = Number(groupPosition.width || 100),
        groupHeightPx = Number(groupPosition.height || 100),
        groupCenterX = Number(groupPosition.x || 0) + groupWidthPx / 2,
        groupCenterY = Number(groupPosition.y || 0) + groupHeightPx / 2,
        ungroupedChildren = (ungroupLocation.component.children || []).map((ungroupChildComponent: any) => {
          const childPosition = ungroupChildComponent.position || {},
            childWidthPx = Number(childPosition.width || 100),
            childHeightPx = Number(childPosition.height || 100),
            childOffsetX = Number(childPosition.x || 0) + childWidthPx / 2 - groupWidthPx / 2,
            childOffsetY = Number(childPosition.y || 0) + childHeightPx / 2 - groupHeightPx / 2,
            childScaledOffsetX = childOffsetX * groupScale,
            childScaledOffsetY = childOffsetY * groupScale,
            childRotatedX = groupCenterX + childScaledOffsetX * cos - childScaledOffsetY * sin,
            childRotatedY = groupCenterY + childScaledOffsetX * sin + childScaledOffsetY * cos,
            childStyle = {
              ...(ungroupChildComponent.style || {}),
            },
            childNextScale = Math.max(0.01, Math.min(5, Number(childStyle.scale || 1) * groupScale))
          return (
            groupStyle.visible === false && (childStyle.visible = false),
            (childStyle.scale = childNextScale),
            {
              ...ungroupChildComponent,
              position: {
                ...childPosition,
                x: childRotatedX - childWidthPx / 2,
                y: childRotatedY - childHeightPx / 2,
                rotation: Number(childPosition.rotation || 0) + groupRotationDeg,
              },
              style: childStyle,
            }
          )
        })
      if (
        (ungroupLocation.collection.splice(ungroupLocation.index, 1, ...ungroupedChildren),
        applyCollectionLayerOrder2(ungroupLocation.collection),
        ungroupLocation.scope === 'shared' && ungroupLocation.root)
      ) {
        for (const ungroupPageEntry of ungroupDocument.pages || []) {
          const ungroupPageSharedIds = ungroupPageEntry.sharedComponentIds || [],
            indexOf2 = ungroupPageSharedIds.indexOf(groupIdToUngroup)
          indexOf2 < 0 ||
            (ungroupPageSharedIds.splice(
              indexOf2,
              1,
              ...ungroupedChildren.map((ungroupedChild: any) => ungroupedChild.id),
            ),
            (ungroupPageEntry.sharedComponentIds = [...new Set(ungroupPageSharedIds)]))
        }
        syncSharedComponentReferenceOrder2(ungroupDocument)
      }
    })
}

export function openGroupRenameDialog(deps: WorkspaceDocumentDeps, renameGroupId: any) {
  const groupComponentForRename = findComponent2(deps.editorCtx.activeProject?.document, renameGroupId)?.component
  !groupComponentForRename ||
    groupComponentForRename.type !== 'group' ||
    ((deps.componentGroupRenameDialogElement.dataset.groupId = renameGroupId),
    (deps.componentGroupRenameInputElement.value = componentLabel2(groupComponentForRename)),
    deps.setSettingsMessage(deps.componentGroupRenameMessageElement, ''),
    deps.componentGroupRenameDialogElement.showModal(),
    window.setTimeout(() => deps.componentGroupRenameInputElement.focus(), 0))
}

export function normalizeHexColor(_deps: WorkspaceDocumentDeps, colorValue: any) {
  const lowerCase = String(colorValue || '')
    .trim()
    .toLowerCase()
  return /^#[\da-f]{6}$/.test(lowerCase) ? lowerCase : ''
}

export function removedComponent(deps: WorkspaceDocumentDeps) {
  return findComponent2(deps.editorCtx.activeProject?.document, deps.editorCtx.selectedComponentId)?.component || null
}

export function removalPageEntry(deps: WorkspaceDocumentDeps, remainingSharedId: any) {
  return [...new Set(remainingSharedId || [])].filter(
    (selectedComponent) => !!findComponent2(deps.editorCtx.activeProject?.document, selectedComponent)?.component,
  )
}

export function componentListForScope(deps: WorkspaceDocumentDeps, groupListScope: any) {
  if (deps.editorCtx.activeGroupId) {
    const groupScopeComponent = findComponent2(
      deps.editorCtx.activeProject?.document,
      deps.editorCtx.activeGroupId,
    )?.component
    if (groupScopeComponent?.type === 'group') return groupScopeComponent.children || []
  }
  return groupListScope === 'shared'
    ? deps.editorCtx.activeProject?.document?.sharedComponents || []
    : deps.currentPage()?.components || []
}

export function collectComponentsByType(
  deps: WorkspaceDocumentDeps,
  componentTreeNode: any,
  componentTypeFilter: any,
  collectedComponents: any[] = [],
) {
  for (const treeComponent of componentTreeNode || [])
    treeComponent?.type === componentTypeFilter && collectedComponents.push(treeComponent),
      collectComponentsByType(deps, treeComponent?.children, componentTypeFilter, collectedComponents)
  return collectedComponents
}

export function findPageComponentsByType(deps: WorkspaceDocumentDeps, typeFilter: any) {
  return (deps.editorCtx.activeProject?.document?.pages || []).flatMap((typeMatchPage: any) =>
    deps.collectComponentsByType(typeMatchPage.components, typeFilter).map((matchedComponent) => ({
      component: matchedComponent,
      page: typeMatchPage,
    })),
  )
}

export function findReplaceableComponents(deps: WorkspaceDocumentDeps, sourceComponent: any) {
  if (!sourceComponent) return []
  const rr2 = deps.runAuxBackup(sourceComponent)
  return [
    ...deps
      .collectComponentsByType(deps.editorCtx.activeProject?.document?.sharedComponents, sourceComponent.type)
      .map((sharedComponent) => ({
        component: sharedComponent,
        scope: 'shared',
      })),
    ...deps.findPageComponentsByType(sourceComponent.type).map((pageMatch: any) => ({
      ...pageMatch,
      scope: 'page',
    })),
  ].filter(
    ({ component: filterMatch }) =>
      filterMatch.id !== sourceComponent.id &&
      (sourceComponent.type !== 'presence-sensor' || deps.runAuxBackup(filterMatch) === rr2),
  )
}

export function syncRendererSelection(deps: WorkspaceDocumentDeps) {
  deps.editorCtx.editorRenderer?.setActiveGroup(deps.editorCtx.activeGroupId),
    deps.editorCtx.editorRenderer?.setSelectedComponents(
      [...deps.editorCtx.selectedComponentIdsSet],
      deps.editorCtx.selectedComponentId,
    )
}

export function clearComponentSelection(deps: WorkspaceDocumentDeps) {
  deps.resetPreviewStates(),
    (deps.editorCtx.selectedComponentId = null),
    (deps.editorCtx.selectedComponentIdsSet = new Set()),
    (deps.editorCtx.selectionAnchorComponentId = null)
}

export function resetPreviewStates(deps: WorkspaceDocumentDeps) {
  for (const previewStateMap of [
    deps.navigationPreviewStateByComponentId,
    deps.iconButtonEffectPreviewStateByComponentId,
    deps.iconButtonPreviewStateByComponentId,
    deps.airConditionerPreviewStateByComponentId,
  ]) {
    for (const previewStateComponentId of previewStateMap.keys())
      deps.editorCtx.editorRenderer?.setComponentPreviewState(previewStateComponentId, 'auto')
    previewStateMap.clear()
  }
}

export function selectComponent(
  deps: WorkspaceDocumentDeps,
  clickedComponentId: any,
  {
    toggle: toggleSelection = false,
    range: rangeSelection = false,
    preserveGroup: preserveGroupSelection = false,
  } = {},
) {
  const clickedLocation = findComponent2(deps.editorCtx.activeProject?.document, clickedComponentId)
  if (!clickedLocation) {
    deps.clearComponentSelection(),
      deps.syncRendererSelection(),
      deps.renderComponentLists(),
      deps.coverMotorButtonElement()
    return
  }
  const anchorComponentLocation = findComponent2(
      deps.editorCtx.activeProject?.document,
      deps.editorCtx.selectedComponentId,
    ),
    isSameComponentScope =
      anchorComponentLocation?.scope === clickedLocation.scope &&
      (clickedLocation.scope !== 'page' || anchorComponentLocation.page?.path === clickedLocation.page?.path)
  if (preserveGroupSelection && deps.editorCtx.selectedComponentIdsSet.has(clickedComponentId))
    deps.editorCtx.selectedComponentId = clickedComponentId
  else {
    if (rangeSelection && isSameComponentScope && deps.editorCtx.selectionAnchorComponentId) {
      const bE2 = deps.componentListForScope(clickedLocation.scope),
        index = bE2.findIndex(
          (anchorListComponent: any) => anchorListComponent.id === deps.editorCtx.selectionAnchorComponentId,
        ),
        clickedIndexInList = bE2.findIndex(
          (clickedListComponent: any) => clickedListComponent.id === clickedComponentId,
        )
      if (index >= 0 && clickedIndexInList >= 0) {
        const [rangeStartIndex, rangeEndIndex] =
          index <= clickedIndexInList ? [index, clickedIndexInList] : [clickedIndexInList, index]
        ;(deps.editorCtx.selectedComponentIdsSet = new Set(
          bE2.slice(rangeStartIndex, rangeEndIndex + 1).map((rangedComponent: any) => rangedComponent.id),
        )),
          (deps.editorCtx.selectedComponentId = clickedComponentId)
      } else
        (deps.editorCtx.selectedComponentIdsSet = new Set([clickedComponentId])),
          (deps.editorCtx.selectedComponentId = clickedComponentId),
          (deps.editorCtx.selectionAnchorComponentId = clickedComponentId)
    } else {
      if (toggleSelection && isSameComponentScope) {
        const toggledSelectionSet = new Set(deps.editorCtx.selectedComponentIdsSet)
        toggledSelectionSet.has(clickedComponentId)
          ? toggledSelectionSet.delete(clickedComponentId)
          : toggledSelectionSet.add(clickedComponentId),
          (deps.editorCtx.selectedComponentIdsSet = toggledSelectionSet),
          (deps.editorCtx.selectedComponentId = toggledSelectionSet.has(clickedComponentId)
            ? clickedComponentId
            : toggledSelectionSet.values().next().value || null),
          (deps.editorCtx.selectionAnchorComponentId = clickedComponentId)
      } else
        !toggleSelection &&
        !rangeSelection &&
        deps.editorCtx.selectedComponentIdsSet.size === 1 &&
        deps.editorCtx.selectedComponentIdsSet.has(clickedComponentId)
          ? deps.clearComponentSelection()
          : ((deps.editorCtx.selectedComponentIdsSet = new Set([clickedComponentId])),
            (deps.editorCtx.selectedComponentId = clickedComponentId),
            (deps.editorCtx.selectionAnchorComponentId = clickedComponentId))
    }
  }
  if (clickedLocation.scope === 'shared' && deps.currentPage()?.path) {
    const pendingDocument = clone2(deps.editorCtx.activeProject.document)
    ensureSharedComponentReference2(pendingDocument, clickedComponentId, deps.currentPage().path) &&
      deps.projectSummary(pendingDocument, deps.currentPage().path).catch(deps.handleOperationError)
  }
  deps.editorCtx.selectedComponentId && deps.setComponentScope(clickedLocation.scope),
    deps.syncRendererSelection(),
    deps.renderComponentLists(),
    deps.coverMotorButtonElement()
}

export function mutateDocument(
  deps: WorkspaceDocumentDeps,
  documentMutator: any,
  writePagePath = deps.pageSelectElement.value,
  { throwOnError: throwOnWriteError = false } = {},
) {
  const throwOnWriteErrorState = deps.editorCtx.activeProject?.projectId,
    Ie2 = deps.editorCtx.componentScopeState,
    queuedWriteHandler = () =>
      deps.editorCtx.componentScopeState === Ie2 && deps.editorCtx.activeProject?.projectId === throwOnWriteErrorState,
    caughtError = deps.editorCtx.writeQueuePromise
      .catch(() => {})
      .then(async () => {
        if (!queuedWriteHandler()) return
        if (!deps.editorCtx.activeProject) throw new Error('请先选择仪表盘。')
        const queuedWrite = documentSignature2(deps.editorCtx.activeProject.document),
          workingDocument = clone2(deps.editorCtx.activeProject.document),
          mutatorResult = await documentMutator(workingDocument)
        if (
          !(
            !queuedWriteHandler() ||
            !(await deps.projectSummary(workingDocument, writePagePath, {
              expectedSignature: queuedWrite,
            }))
          )
        )
          return mutatorResult
      })
      .catch((nudgeSelectedComponents: any) => {
        if (queuedWriteHandler()) throw nudgeSelectedComponents
      })
  return (
    (deps.editorCtx.writeQueuePromise = caughtError.catch(deps.handleOperationError)),
    throwOnWriteError ? caughtError : deps.editorCtx.writeQueuePromise
  )
}

/* 工作区与历史（渲染器、画布缩放、撤销历史、恢复快照、草稿） */

export interface WorkspaceHistoryDeps {
  editorCtx: EditorContext
  MAX_HISTORY_ENTRIES: any
  RECOVERY_STORAGE_PREFIX: any
  airConditionerAirflowOffsetXElement: any
  airConditionerAirflowOffsetYElement: any
  airConditionerAirflowRotationElement: any
  airConditionerAirflowScaleElement: any
  airConditionerBaselineByComponentId: any
  applyTransformToInspector: any
  clearComponentSelection: any
  collectChangedComponents: any
  collectPageComponentBounds: (...args: any[]) => any[]
  coverMotorButtonElement: any
  currentPage: any
  dashboardPreviewElement: any
  discardRecoverySnapshot: any
  editorCanvasElement: any
  ensureEditorRenderer: any
  ensureEntitiesLoaded: any
  entryStateRecord: any
  handleOperationError: any
  historyEntries: any
  historyEntry: any
  historySeriesCacheById: any
  historyState: any
  iconButtonBaselineByComponentId: any
  iconButtonEffectBaselineByComponentId: any
  interaction3dEntryActive: any
  lineChartBaselineByComponentId: any
  loadHaConnection: any
  loadNavigationIconOptions: any
  mutateDocument: any
  navigationButtonSavedSettingsByComponentId: any
  navigationLabelTextInputElement: any
  onImageAssetUploadButtonClick: any
  pageSelectElement: any
  panelFrameBaselineByComponentId: any
  popupActionsButtonElement: any
  popupListElement: any
  popupSelectElement: any
  projectSelectElement: any
  projectSummary: any
  readRecoverySnapshot: any
  recoverDraftConflict: any
  recoveryDialogElement: any
  recoveryMessageTitleElement: any
  recoveryMessageDetailElement: any
  recoveryDownloadElement: any
  recoveryRestoreElement: any
  recoveryWriter: any
  /** 本会话的「保存尝试」记录（revision + 文档指纹），随恢复快照一起落盘。 */
  recoverySaveAttempts: any[]
  setRecoverySaveAttempts: (saveAttempts: any[]) => void
  redoElement: any
  refreshDirtyState: any
  removedComponent: any
  renderComponentLists: any
  renderCustomPopupEditor: any
  renderEditorWorkspace: any
  renderPageSelect: any
  renderWorkspaceResolution: any
  requestJson: any
  /** 失效配置检查（`binding-repair`）；缺省时跳过检查。 */
  bindingRepair?: any
  resizeWorkspaceCanvas: any
  retainExistingSelection: any
  runCase: any
  runExtraLower: any
  runExtraOld: any
  runExtraOuter: any
  runKey: any
  runSlot: any
  runZone: any
  runtimeStateCacheById: any
  saveButtonElement: any
  saveDraft: any
  scheduleRecoverySnapshot: any
  setPageControlsEnabled: any
  syncHistoryButtons: any
  undoElement: any
  virtualEntityStateCacheById: any
  writeError: any
}

export function collectPageComponentBounds(deps: WorkspaceHistoryDeps): Array<{
  id: string
  x: number
  y: number
  width: number
  height: number
}> {
  const page = deps.currentPage()
  return (page?.components || [])
    .map((componentEntry: any) => ({
      id: componentEntry.id,
      x: Number(componentEntry.position?.x || 0),
      y: Number(componentEntry.position?.y || 0),
      width: Number(componentEntry.position?.width || 100),
      height: Number(componentEntry.position?.height || 100),
    }))
    .filter((bounds: any) => bounds.id)
}

export function alignSelectedComponents(deps: WorkspaceHistoryDeps, mode: AlignMode) {
  const selectedBounds = deps
    .collectPageComponentBounds()
    .filter((bounds) => deps.editorCtx.selectedComponentIdsSet.has(bounds.id))
  const nextPositions = computeAlignedPositions(selectedBounds, mode)
  if (!nextPositions.length) return
  deps.mutateDocument((alignDocument: any) => {
    for (const position of nextPositions) {
      const component = findComponent2(alignDocument, position.id)?.component
      if (!component) continue
      component.position = {
        ...(component.position || {}),
        x: position.x,
        y: position.y,
      }
    }
  })
}

export function ensureEditorRenderer(deps: WorkspaceHistoryDeps) {
  return (
    deps.editorCtx.editorRenderer ||
    ((deps.editorCtx.editorRenderer = new PanelRenderer2(deps.editorCanvasElement, {
      editable: true,
      editorWorkspace: true,
      historySeriesCache: deps.historySeriesCacheById,
      runtimeStateCache: deps.runtimeStateCacheById,
      virtualEntityStateCache: deps.virtualEntityStateCacheById,
      onSelectionChange(nextIds: string[], primaryId: string | null) {
        deps.editorCtx.selectedComponentIdsSet = new Set(nextIds || [])
        deps.editorCtx.selectedComponentId = primaryId || null
        deps.editorCtx.selectionAnchorComponentId = deps.editorCtx.selectedComponentId
        deps.renderComponentLists()
        deps.coverMotorButtonElement()
        deps.syncHistoryButtons()
      },
      onComponentTransform(transformedComponentId: any, componentTransform: any) {
        ;(deps.editorCtx.selectedComponentId = transformedComponentId),
          (deps.editorCtx.selectedComponentIdsSet = new Set([transformedComponentId])),
          deps.mutateDocument((transformDocument: any) => {
            const draftComponent = findComponent2(transformDocument, transformedComponentId)?.component
            if (!draftComponent) return
            const $e2 = deps.entryStateRecord(draftComponent, 'width'),
              $e3 = deps.entryStateRecord(draftComponent, 'height'),
              $e4 = deps.entryStateRecord(draftComponent, 'scale'),
              $e5 = deps.entryStateRecord(draftComponent, 'rotation'),
              {
                scale: nextScale,
                airflowOffsetX: nextAirflowOffsetX,
                airflowOffsetY: nextAirflowOffsetY,
                ...positionPatch
              } = componentTransform
            ;(draftComponent.position = {
              ...(draftComponent.position || {}),
              ...positionPatch,
            }),
              Number.isFinite(nextScale) &&
                (draftComponent.style = {
                  ...(draftComponent.style || {}),
                  scale: nextScale,
                }),
              draftComponent.type === 'air-conditioner' &&
                (Number.isFinite(nextAirflowOffsetX) || Number.isFinite(nextAirflowOffsetY)) &&
                (draftComponent.properties = {
                  ...(draftComponent.properties || {}),
                  ...(Number.isFinite(nextAirflowOffsetX)
                    ? {
                        airflowOffsetX: nextAirflowOffsetX,
                      }
                    : {}),
                  ...(Number.isFinite(nextAirflowOffsetY)
                    ? {
                        airflowOffsetY: nextAirflowOffsetY,
                      }
                    : {}),
                }),
              deps.navigationLabelTextInputElement(draftComponent) &&
                Number.isFinite(componentTransform.width) &&
                deps.onImageAssetUploadButtonClick(
                  transformedComponentId,
                  'width',
                  $e2,
                  deps.entryStateRecord(draftComponent, 'width'),
                ),
              deps.navigationLabelTextInputElement(draftComponent) &&
                Number.isFinite(componentTransform.height) &&
                deps.onImageAssetUploadButtonClick(
                  transformedComponentId,
                  'height',
                  $e3,
                  deps.entryStateRecord(draftComponent, 'height'),
                ),
              deps.navigationLabelTextInputElement(draftComponent) &&
                Number.isFinite(componentTransform.scale) &&
                deps.onImageAssetUploadButtonClick(
                  transformedComponentId,
                  'scale',
                  $e4,
                  deps.entryStateRecord(draftComponent, 'scale'),
                ),
              deps.navigationLabelTextInputElement(draftComponent) &&
                Number.isFinite(componentTransform.rotation) &&
                deps.onImageAssetUploadButtonClick(
                  transformedComponentId,
                  'rotation',
                  $e5,
                  deps.entryStateRecord(draftComponent, 'rotation'),
                )
          })
      },
      onComponentsTransform(leadComponentId: any, transformDraftDocument: any) {
        ;(deps.editorCtx.selectedComponentId = transformDraftDocument),
          deps.mutateDocument((transformEntry: any) => {
            for (const vector of leadComponentId) {
              const entryComponent = findComponent2(transformEntry, vector.componentId)?.component
              entryComponent &&
                ((entryComponent.position = {
                  ...(entryComponent.position || {}),
                  ...(Number.isFinite(vector.x)
                    ? {
                        x: vector.x,
                      }
                    : {}),
                  ...(Number.isFinite(vector.y)
                    ? {
                        y: vector.y,
                      }
                    : {}),
                  ...(Number.isFinite(vector.rotation)
                    ? {
                        rotation: vector.rotation,
                      }
                    : {}),
                }),
                Number.isFinite(vector.scale) &&
                  (entryComponent.style = {
                    ...(entryComponent.style || {}),
                    scale: vector.scale,
                  }))
            }
          })
      },
      onComponentDuplicate(sourceComponentIdState: any, sourceComponentId: any) {
        ;(deps.editorCtx.selectedComponentId = sourceComponentId.id),
          (deps.editorCtx.selectedComponentIdsSet = new Set([sourceComponentId.id])),
          (deps.editorCtx.selectionAnchorComponentId = sourceComponentId.id),
          deps.mutateDocument((copiedComponent: any) => {
            duplicateComponent(copiedComponent, sourceComponentIdState, sourceComponentId, false)
          })
      },
      onComponentsDuplicate(duplicateDraftDocument: any, _copiedComponentEntries: any, draggedCopyId: any) {
        const copiedComponentIds = duplicateDraftDocument.map(
          (copiedComponentEntry: any) => copiedComponentEntry.copiedComponent.id,
        )
        ;(deps.editorCtx.selectedComponentId = draggedCopyId || copiedComponentIds[0] || null),
          (deps.editorCtx.selectedComponentIdsSet = new Set(copiedComponentIds)),
          (deps.editorCtx.selectionAnchorComponentId = deps.editorCtx.selectedComponentId),
          deps.mutateDocument((duplicateApplyDocument: any) => {
            for (const duplicateEntry of duplicateDraftDocument)
              duplicateComponent(
                duplicateApplyDocument,
                duplicateEntry.sourceComponentId,
                duplicateEntry.copiedComponent,
                false,
              )
          })
      },
      onComponentTransformPreview(previewedComponentId: any, previewedTransformPatch: any) {
        deps.applyTransformToInspector(previewedComponentId, previewedTransformPatch)
      },
      onComponentProperties(propertyComponentId: any, propertyPatch: any) {
        deps.mutateDocument((propertyDraftDocument: any) => {
          const propertyComponent = findComponent2(propertyDraftDocument, propertyComponentId)?.component
          !propertyComponent ||
            !['air-conditioner', 'presence-sensor'].includes(propertyComponent.type) ||
            (propertyComponent.type === 'presence-sensor' &&
              propertyComponent.properties?.sensorKind !== 'door-window') ||
            (propertyComponent.properties = {
              ...(propertyComponent.properties || {}),
              ...propertyPatch,
            })
        })
      },
      onComponentPropertiesPreview(previewPropertyComponentId: any, previewPropertyPatch: any) {
        previewPropertyComponentId === deps.editorCtx.selectedComponentId &&
          (Number.isFinite(previewPropertyPatch.airflowScale) &&
            (deps.airConditionerAirflowScaleElement.value = roundField2(previewPropertyPatch.airflowScale * 100)),
          Number.isFinite(previewPropertyPatch.airflowRotation) &&
            (deps.airConditionerAirflowRotationElement.value = roundField2(previewPropertyPatch.airflowRotation)),
          Number.isFinite(previewPropertyPatch.airflowOffsetX) &&
            (deps.airConditionerAirflowOffsetXElement.value = roundField2(previewPropertyPatch.airflowOffsetX)),
          Number.isFinite(previewPropertyPatch.airflowOffsetY) &&
            (deps.airConditionerAirflowOffsetYElement.value = roundField2(previewPropertyPatch.airflowOffsetY)))
      },
      onComponentsTransformPreview(previewTransformList: any, previewLeadComponentId: any) {
        deps.editorCtx.selectedComponentId = previewLeadComponentId
        const matchedTransformPreview = previewTransformList.find(
          (candidateTransformEntry: any) => candidateTransformEntry.componentId === previewLeadComponentId,
        )
        matchedTransformPreview && deps.applyTransformToInspector(previewLeadComponentId, matchedTransformPreview)
      },
      onError: deps.handleOperationError,
      onRuntimeStateChange() {
        // 情景弹窗编辑器开着时，把新状态推给它的弹窗预览，否则阶段预览里的
        // 「已开启 / 已关闭 / 不可用」会一直停在打开那一刻。
        ;(deps as any).scenePopupEditor?.syncStates?.()
        const runtimeSelectedComponent = deps.removedComponent()
        runtimeSelectedComponent?.type === 'light-statistics' && deps.runZone(runtimeSelectedComponent)
      },
      onPageChange(pageSelection: any) {
        ;(deps.pageSelectElement.value = pageSelection.path),
          deps.loadNavigationIconOptions(deps.pageSelectElement),
          deps.retainExistingSelection(deps.editorCtx.activeProject?.document, pageSelection.path),
          deps.editorCtx.editorRenderer?.setSelectedComponents(
            [...deps.editorCtx.selectedComponentIdsSet],
            deps.editorCtx.selectedComponentId,
          ),
          deps.renderComponentLists(),
          deps.coverMotorButtonElement()
      },
    })),
    deps.editorCtx.editorRenderer.setEntityCatalog(
      deps.editorCtx.entities,
      deps.editorCtx.entityResourcesByDeviceId,
      deps.editorCtx.devices,
    ),
    deps.editorCtx.editorRenderer)
  )
}

export function renderEditorWorkspace(deps: WorkspaceHistoryDeps, activePagePath: any = null) {
  deps.renderWorkspaceResolution(),
    deps.runExtraOuter(deps.editorCtx.activeProject.document, deps.editorCtx.selectedPopupId)
  const dL2 = deps.renderPageSelect(deps.editorCtx.activeProject.document, activePagePath)
  if ((deps.setPageControlsEnabled(dL2), deps.resizeWorkspaceCanvas(), !dL2)) {
    deps.clearComponentSelection(),
      deps.editorCtx.editorRenderer?.destroy(),
      (deps.editorCtx.editorRenderer = null),
      (deps.editorCanvasElement.innerHTML = '<div class="canvas-message"><strong>请从左侧新建页面。</strong></div>'),
      deps.renderComponentLists(),
      deps.coverMotorButtonElement(),
      deps.runCase(activePagePath),
      deps.editorCtx.editorMode === 'popup' && deps.renderCustomPopupEditor()
    return
  }
  deps.retainExistingSelection(deps.editorCtx.activeProject.document, deps.pageSelectElement.value),
    deps.editorCtx.editorMode === 'edit'
      ? (deps.ensureEditorRenderer().setDocument(deps.editorCtx.activeProject.document, deps.pageSelectElement.value),
        deps.editorCtx.editorRenderer.setActiveGroup(deps.editorCtx.activeGroupId),
        deps.editorCtx.editorRenderer.setSelectedComponents(
          [...deps.editorCtx.selectedComponentIdsSet],
          deps.editorCtx.selectedComponentId,
        ))
      : (deps.editorCtx.editorRenderer?.destroy(), (deps.editorCtx.editorRenderer = null)),
    deps.renderComponentLists(),
    deps.coverMotorButtonElement(),
    deps.editorCtx.editorMode === 'dashboard'
      ? deps.runCase(deps.pageSelectElement.value)
      : deps.editorCtx.editorMode === 'popup'
        ? deps.renderCustomPopupEditor()
        : deps.runSlot()
}

export function syncHistoryButtons(deps: WorkspaceHistoryDeps) {
  ;(deps.undoElement.disabled =
    deps.editorCtx.isSaving ||
    deps.historyState.busy ||
    !deps.historyState.undo.length ||
    !deps.editorCtx.activeProject),
    (deps.redoElement.disabled =
      deps.editorCtx.isSaving ||
      deps.historyState.busy ||
      !deps.historyState.redo.length ||
      !deps.editorCtx.activeProject)
  patchEditorFacadeState({
    dirty: deps.editorCtx.hasUnsavedChanges,
    saveState: deps.editorCtx.isSaving ? 'saving' : deps.editorCtx.hasUnsavedChanges ? 'dirty' : 'idle',
    projectId: deps.editorCtx.activeProject?.projectId || null,
    projectName: deps.editorCtx.activeProject?.name || deps.editorCtx.activeProject?.title || '',
    pagePath: deps.pageSelectElement?.value || null,
    canvasZoom: deps.editorCtx.editorCanvasZoom,
    history: {
      canUndo: !deps.undoElement.disabled,
      canRedo: !deps.redoElement.disabled,
      undoDepth: deps.historyState.undo.length,
      redoDepth: deps.historyState.redo.length,
    },
    selection: {
      ids: [...deps.editorCtx.selectedComponentIdsSet],
      primaryId: deps.editorCtx.selectedComponentId || null,
    },
  })
}

export function applyEditorCanvasZoom(deps: WorkspaceHistoryDeps, nextZoom: number) {
  deps.editorCtx.editorCanvasZoom = applyEditorZoomCss(nextZoom, [
    deps.editorCanvasElement,
    deps.dashboardPreviewElement,
  ])
  patchEditorFacadeState({ canvasZoom: deps.editorCtx.editorCanvasZoom })
  deps.resizeWorkspaceCanvas()
}

export function selectAllPageComponents(deps: WorkspaceHistoryDeps) {
  const page = deps.currentPage()
  const ids = (page?.components || []).map((componentEntry: any) => componentEntry.id).filter(Boolean)
  if (!ids.length) return
  deps.editorCtx.selectedComponentIdsSet = new Set(ids)
  deps.editorCtx.selectedComponentId = ids[0]
  deps.editorCtx.selectionAnchorComponentId = deps.editorCtx.selectedComponentId
  deps.coverMotorButtonElement()
  deps.syncHistoryButtons()
}

export function discardRecoverySnapshot(
  deps: WorkspaceHistoryDeps,
  recoveryProjectId = deps.editorCtx.activeProject?.projectId,
) {
  if (recoveryProjectId) {
    deps.recoveryWriter.cancel(recoveryProjectId)
    try {
      sessionStorage.removeItem(recoveryStorageKey2(deps.RECOVERY_STORAGE_PREFIX, recoveryProjectId))
    } catch {
      /* 存储写入是 best-effort：隐私模式 / 配额 / 序列化失败都不应影响本次渲染 */
    }
  }
}

export function readRecoverySnapshot(deps: WorkspaceHistoryDeps, snapshotProjectId: any) {
  try {
    const item = sessionStorage.getItem(recoveryStorageKey2(deps.RECOVERY_STORAGE_PREFIX, snapshotProjectId))
    if (!item) return null
    const parsedRecoverySnapshot = JSON.parse(item)
    return !parsedRecoverySnapshot?.document || parsedRecoverySnapshot.projectId !== snapshotProjectId
      ? null
      : parsedRecoverySnapshot
  } catch {
    return null
  }
}

/**
 * 恢复快照里保留的历史条数。
 *
 * 完整历史是最多 50+50 **整份文档**：44KB 的仪表盘实测序列化 2.19MB / 4.5ms，
 * 150KB 就冲到 7–10MB 并触发配额失败（代码里原本就有降级分支，说明这是预期内的）。
 * 恢复快照的用途是「刷新后能接着改」，只需要最近几步，取最近 5 条即可把体积降一个数量级。
 */
const RECOVERY_HISTORY_KEEP = 5

export function scheduleRecoverySnapshot(deps: WorkspaceHistoryDeps) {
  if (!deps.editorCtx.activeProject || !deps.editorCtx.hasUnsavedChanges) return
  const recoveryFailureNotifiedProjectId = {
    projectId: deps.editorCtx.activeProject.projectId,
    revision: deps.editorCtx.activeProject.revision,
    globalPopupRevision: deps.editorCtx.activeProject.globalPopupRevision,
    // 保存尝试必须一起落盘：刷新后靠它区分「这份快照其实已经保存过」与真冲突。
    saveAttempts: deps.recoverySaveAttempts.map((saveAttempt: any) => ({ ...saveAttempt })),
    document: deps.editorCtx.activeProject.document,
    selectedPath: deps.pageSelectElement.value,
    selectedComponentId: deps.editorCtx.selectedComponentId,
    selectedComponentIds: [...deps.editorCtx.selectedComponentIdsSet],
    undo: deps.historyState.undo.slice(-RECOVERY_HISTORY_KEEP),
    redo: deps.historyState.redo.slice(-RECOVERY_HISTORY_KEEP),
    savedAt: new Date().toISOString(),
  }
  deps.recoveryWriter.schedule(recoveryFailureNotifiedProjectId)
}

export function persistRecoverySnapshot(deps: WorkspaceHistoryDeps, recoveryState: any): boolean {
  const storageKey = recoveryStorageKey2(deps.RECOVERY_STORAGE_PREFIX, recoveryState.projectId)
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(recoveryState))
    return true
  } catch {
    try {
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          projectId: recoveryState.projectId,
          revision: recoveryState.revision,
          globalPopupRevision: recoveryState.globalPopupRevision,
          saveAttempts: recoveryState.saveAttempts,
          document: recoveryState.document,
          selectedPath: recoveryState.selectedPath,
          selectedComponentId: recoveryState.selectedComponentId,
          selectedComponentIds: recoveryState.selectedComponentIds,
          undo: [] as any[],
          redo: [] as any[],
          savedAt: recoveryState.savedAt,
        }),
      )
      // 降级版丢掉了 undo/redo，但文档本身还在，仍算「能恢复」。
      return true
    } catch {
      // 两次都失败（隐私模式 / 配额 / 序列化）：**必须让调用方知道**，
      // 它负责提示用户立即手动保存。
      return false
    }
  }
}

export function writeError(
  deps: WorkspaceHistoryDeps,
  { preserveRecovery: notifyRecoveryWriteFailure = false, signature: signatureOverride = null }: any = {},
) {
  ;(deps.editorCtx.hasUnsavedChanges =
    !!deps.editorCtx.activeProject &&
    (signatureOverride ?? documentSignature2(deps.editorCtx.activeProject.document)) !==
      deps.editorCtx.savedDocumentSignature),
    (deps.saveButtonElement.disabled =
      !deps.editorCtx.activeProject || !deps.editorCtx.hasUnsavedChanges || deps.editorCtx.isSaving),
    deps.editorCtx.hasUnsavedChanges
      ? deps.scheduleRecoverySnapshot()
      : notifyRecoveryWriteFailure || deps.discardRecoverySnapshot()
}

export function resetHistoryState(deps: WorkspaceHistoryDeps) {
  ;(deps.historyState.undo = []),
    (deps.historyState.redo = []),
    (deps.historyState.busy = false),
    deps.syncHistoryButtons()
}

export function refreshDirtyState(deps: WorkspaceHistoryDeps, keepRecovery: any, signatureOverride: any) {
  for (
    keepRecovery.push(signatureOverride);
    keepRecovery.filter((resetHistoryState: any) => resetHistoryState.kind !== 'save').length >
    deps.MAX_HISTORY_ENTRIES;
  ) {
    const pushHistoryEntryState = keepRecovery.findIndex((pushHistoryEntry: any) => pushHistoryEntry.kind !== 'save')
    if (pushHistoryEntryState < 0) break
    keepRecovery.splice(pushHistoryEntryState, 1)
  }
  keepRecovery.length > deps.MAX_HISTORY_ENTRIES * 2 &&
    keepRecovery.splice(0, keepRecovery.length - deps.MAX_HISTORY_ENTRIES * 2)
}

export function historyEntries(deps: WorkspaceHistoryDeps) {
  return {
    kind: 'edit',
    // 条目必须带归属项目：否则 A→B 切项目后按 Ctrl-Z 会把 A 的文档写进 B。
    projectId: deps.editorCtx.activeProject?.projectId ?? null,
    document: clone2(deps.editorCtx.activeProject.document),
    selectedPath: deps.pageSelectElement.value,
    selectedComponentId: deps.editorCtx.selectedComponentId,
    selectedComponentIds: [...deps.editorCtx.selectedComponentIdsSet],
  }
}

export async function historyEntry(deps: WorkspaceHistoryDeps, prunedEntry: any, pruneCandidate: any = null) {
  const createEditHistoryEntryState = ++deps.editorCtx.activeProjectState
  deps.recoveryWriter.flush()
  let createEditHistoryEntry
  try {
    if (
      ((createEditHistoryEntry = await deps.requestJson('/projects/' + prunedEntry + '/draft')),
      createEditHistoryEntryState !== deps.editorCtx.activeProjectState)
    )
      return
  } catch (openProjectDraft: any) {
    if (createEditHistoryEntryState !== deps.editorCtx.activeProjectState) return
    throw openProjectDraft
  }
  deps.recoveryWriter.flush(),
    (deps.editorCtx.activeProject = createEditHistoryEntry),
    (deps.editorCtx.componentScopeState += 1),
    window.HomeOSLog?.setContext!({
      projectId: prunedEntry,
    })!,
    deps.navigationButtonSavedSettingsByComponentId.clear(),
    clearCoverMotorDirectionValueById(),
    deps.panelFrameBaselineByComponentId.clear(),
    deps.lineChartBaselineByComponentId.clear(),
    deps.iconButtonEffectBaselineByComponentId.clear(),
    deps.iconButtonBaselineByComponentId.clear(),
    deps.airConditionerBaselineByComponentId.clear()
  const mappedItemByIdByKey = new Map(
    nasProfiles2(deps.editorCtx.entities, deps.editorCtx.devices).map((requestedProjectId) => [
      requestedProjectId.deviceId,
      requestedProjectId,
    ]),
  )
  reconcileNasDocument2(deps.editorCtx.activeProject.document, mappedItemByIdByKey),
    (deps.editorCtx.baselineDocument = clone2(deps.editorCtx.activeProject.document)),
    (deps.editorCtx.savedDocumentSignature = documentSignature2(deps.editorCtx.activeProject.document)),
    // 加载项目时清空本机会话的保存尝试；只有点「恢复修改」才从快照接回来。
    deps.setRecoverySaveAttempts([]),
    (deps.editorCtx.recoverySnapshot = deps.readRecoverySnapshot(prunedEntry)),
    deps.editorCtx.recoverySnapshot &&
      reconcileNasDocument2(deps.editorCtx.recoverySnapshot.document, mappedItemByIdByKey),
    (() => {
      // 四态：discard（无价值）/ restore（可直接恢复）/ restored（已保存但快照没清）/
      // conflict（服务器已被别处改过，只能下载副本或丢弃）。
      const recoveryResolution = deps.editorCtx.recoverySnapshot
        ? resolveUnsavedRecovery2(deps.editorCtx.recoverySnapshot, deps.editorCtx.activeProject)
        : { status: 'discard' as const, recovery: null }
      ;(deps.editorCtx.recoverySnapshot = recoveryResolution.recovery),
        (deps.editorCtx.recoveryConflict = recoveryResolution.status === 'conflict'),
        deps.editorCtx.recoverySnapshot || deps.discardRecoverySnapshot(prunedEntry)
    })(),
    deps.clearComponentSelection(),
    deps.runExtraOld(),
    deps.writeError({
      preserveRecovery: !!deps.editorCtx.recoverySnapshot,
    }),
    deps.runKey(true),
    (deps.projectSelectElement.value = prunedEntry),
    deps.loadNavigationIconOptions(deps.projectSelectElement),
    deps.renderEditorWorkspace(pruneCandidate),
    rememberEditorProject2(prunedEntry),
    // 换项目必须换历史：条目里的 document 属于上一个项目，留着就是跨项目撤销。
    // 同项目重载（如「加载远端」丢弃本地修改）也一并清空 —— 那份历史指向的是被丢弃的版本。
    resetHistoryState(deps),
    deps.editorCtx.recoverySnapshot &&
      !deps.editorCtx.isAreEntitiesLoaded &&
      (await deps.ensureEntitiesLoaded().catch(() => {})),
    createEditHistoryEntryState === deps.editorCtx.activeProjectState &&
      deps.editorCtx.recoverySnapshot &&
      deps.editorCtx.activeProject?.projectId === prunedEntry &&
      !deps.recoveryDialogElement.open &&
      ((deps.recoveryRestoreElement.hidden = deps.editorCtx.recoveryConflict),
      (deps.recoveryDownloadElement.hidden = !deps.editorCtx.recoveryConflict),
      (deps.recoveryMessageTitleElement.textContent = deps.editorCtx.recoveryConflict
        ? '已保存的内容有更新，本机修改仍已保留'
        : '检测到刷新前的编辑内容'),
      (deps.recoveryMessageDetailElement.textContent = deps.editorCtx.recoveryConflict
        ? '仪表盘或共享弹窗已有其他更新，无法安全地直接恢复。请先下载未保存副本以便核对；丢弃修改后将使用当前已保存的内容。'
        : '这些修改尚未保存到仪表盘。可以继续编辑，或丢弃并使用上次已保存的内容。'),
      deps.recoveryDialogElement.showModal())
}

export async function initialPagePath(deps: WorkspaceHistoryDeps, loadProjects: unknown = null) {
  // 欢迎叠层：载入期间铺在画布上，收尾时若还有「已挂载但未呈现」的 3D 宿主，
  // `finish` 会等画面就绪再淡出（含可见 3D 户型的仪表盘不再先白屏再跳一下）。
  const finishWelcome = beginEditorCanvasWelcome()
  try {
    await initialPagePathInner(deps, loadProjects)
  } finally {
    finishWelcome(deps.editorCanvasElement ?? null)
  }
}

async function initialPagePathInner(deps: WorkspaceHistoryDeps, loadProjects: unknown = null) {
  if (
    ((deps.editorCtx.projects = (await deps.requestJson('/projects')).items || []),
    deps.projectSelectElement.replaceChildren(),
    !deps.editorCtx.projects.length)
  ) {
    ;(deps.editorCtx.activeProjectState += 1),
      (deps.editorCtx.componentScopeState += 1),
      deps.editorCtx.editorRenderer?.destroy(),
      (deps.editorCtx.editorRenderer = null),
      deps.runSlot(),
      (deps.editorCtx.activeProject = null),
      deps.navigationButtonSavedSettingsByComponentId.clear(),
      clearCoverMotorDirectionValueById(),
      deps.panelFrameBaselineByComponentId.clear(),
      deps.lineChartBaselineByComponentId.clear(),
      deps.iconButtonEffectBaselineByComponentId.clear(),
      deps.iconButtonBaselineByComponentId.clear(),
      deps.airConditionerBaselineByComponentId.clear(),
      deps.clearComponentSelection(),
      (deps.editorCtx.baselineDocument = null),
      (deps.editorCtx.savedDocumentSignature = ''),
      (deps.editorCtx.recoverySnapshot = null),
      deps.runExtraOld(),
      deps.writeError(),
      deps.runKey(false),
      deps.setPageControlsEnabled(false),
      deps.projectSelectElement.append(new Option('暂无仪表盘', '')),
      deps.pageSelectElement.replaceChildren(new Option('暂无页面', '')),
      deps.popupSelectElement.replaceChildren(new Option('暂无组合弹窗', '')),
      (deps.popupListElement.innerHTML = '<div class="popup-list-empty">还没有组合弹窗</div>'),
      (deps.projectSelectElement.disabled = true),
      (deps.pageSelectElement.disabled = true),
      (deps.popupSelectElement.disabled = true),
      (deps.popupActionsButtonElement.disabled = true),
      deps.loadNavigationIconOptions(deps.projectSelectElement),
      deps.loadNavigationIconOptions(deps.pageSelectElement),
      deps.loadNavigationIconOptions(deps.popupSelectElement),
      deps.renderComponentLists(),
      deps.runCase()
    return
  }
  for (const preferredProjectId of deps.editorCtx.projects)
    deps.projectSelectElement.append(new Option(preferredProjectId.name, preferredProjectId.id))
  ;(deps.projectSelectElement.disabled = false), deps.loadNavigationIconOptions(deps.projectSelectElement)
  const projectSummaryState = restoredEditorProject2(deps.editorCtx.projects, loadProjects)
  await deps.historyEntry(projectSummaryState)
}

export async function projectSummary(
  deps: WorkspaceHistoryDeps,
  applyDocumentChange: any,
  updatedDocument = deps.pageSelectElement.value,
  { recordHistory = true, expectedSignature = null }: any = {},
) {
  // 旧解构把 boolean 命名成「目标页路径」、签名命名成「是否记历史」：调用方传 `{ expectedSignature: "…" }` 时被当成布尔用，单调校验失效。
  if (!deps.editorCtx.activeProject) throw new Error('请先选择仪表盘。')
  const projectId = deps.editorCtx.activeProject.projectId,
    Ie3 = deps.editorCtx.componentScopeState,
    document2 = deps.editorCtx.activeProject.document,
    currentDocument = expectedSignature ?? documentSignature2(document2),
    updatedSignature = () => {
      if (documentSignature2(deps.editorCtx.activeProject.document) !== currentDocument)
        throw new Error('等待期间产生了新编辑，已保留最新内容，请重试刚才的操作。')
    }
  updatedSignature()
  const editHistoryEntry = documentSignature2(applyDocumentChange)
  if (currentDocument === editHistoryEntry) return deps.editorCtx.activeProject
  try {
    await guardInteraction3dChanges2(document2, applyDocumentChange)
  } catch (caughtErrorValue: any) {
    if (deps.editorCtx.componentScopeState !== Ie3 || deps.editorCtx.activeProject?.projectId !== projectId) return null
    throw caughtErrorValue
  }
  if (deps.editorCtx.componentScopeState !== Ie3 || deps.editorCtx.activeProject?.projectId !== projectId) return null
  updatedSignature()
  const vL2 = deps.collectChangedComponents(document2, applyDocumentChange, updatedDocument),
    hl2 = deps.historyEntries()
  ;(deps.editorCtx.activeProject = {
    ...deps.editorCtx.activeProject,
    document: clone2(applyDocumentChange),
  }),
    recordHistory && (deps.refreshDirtyState(deps.historyState.undo, hl2), (deps.historyState.redo = []))
  const matchingProject = deps.editorCtx.projects.find(
    (candidateProject: any) => candidateProject.id === deps.editorCtx.activeProject.projectId,
  )
  matchingProject && (matchingProject.name = deps.editorCtx.activeProject.document.name)
  const selectedProjectOption = deps.projectSelectElement.selectedOptions[0]
  return (
    selectedProjectOption && (selectedProjectOption.textContent = deps.editorCtx.activeProject.document.name),
    deps.loadNavigationIconOptions(deps.projectSelectElement),
    vL2 &&
    deps.editorCtx.editorRenderer?.applyEditorComponentUpdates(
      deps.editorCtx.activeProject.document,
      updatedDocument,
      vL2,
    )
      ? (deps.renderComponentLists(), deps.coverMotorButtonElement())
      : deps.interaction3dEntryActive() || deps.renderEditorWorkspace(updatedDocument),
    deps.writeError({
      signature: editHistoryEntry,
    }),
    deps.syncHistoryButtons(),
    deps.editorCtx.activeProject
  )
}

export async function recoverDraftConflict(
  deps: WorkspaceHistoryDeps,
  projectId2: any,
  kind: 'project' | 'popup' = 'project',
) {
  let latestDraft
  try {
    latestDraft = await deps.requestJson('/projects/' + projectId2 + '/draft')
  } catch (refreshLatestError: any) {
    deps.handleOperationError(refreshLatestError)
    return
  }
  if (!deps.editorCtx.activeProject || deps.editorCtx.activeProject.projectId !== projectId2) return
  const popupConflict = kind === 'popup'
  const useRemote = await confirmAction({
    kicker: 'REVISION CONFLICT',
    title: popupConflict ? '全局组合弹窗已在其它仪表盘更新' : '草稿已在其它页面被更新',
    message: popupConflict
      ? '其它仪表盘修改了共享的组合弹窗，当前会话拿着的弹窗版本号已无法直接保存。'
      : '服务器上的这份草稿比你打开的更新，当前版本号已无法直接保存。',
    detail: popupConflict
      ? '「加载远端」丢弃本页未保存的修改并采用最新弹窗；「保留本地并重试」保留当前编辑，但会用本页的组合弹窗覆盖对方的修改。'
      : '「加载远端」丢弃本页未保存的修改；「保留本地并重试」保留当前编辑，改用最新版本号重新保存。',
    confirmLabel: '加载远端',
    cancelLabel: '保留本地并重试',
    tone: 'warning',
  })
  if (!deps.editorCtx.activeProject || deps.editorCtx.activeProject.projectId !== projectId2) return
  if (useRemote) {
    // 用户已经明确选择丢弃本地修改：先清掉 sessionStorage 的恢复快照，
    // 否则 `historyEntry` 读回来的还是同一份旧快照，会再弹一次「检测到刷新前的编辑内容」。
    deps.discardRecoverySnapshot(projectId2)
    await deps.historyEntry(projectId2)
    return
  }

  deps.editorCtx.activeProject = {
    ...deps.editorCtx.activeProject,
    revision: latestDraft.revision,
    globalPopupRevision: latestDraft.globalPopupRevision,
  }
  ;(deps.editorCtx.isSaving = false), deps.writeError(), deps.syncHistoryButtons()
  await deps.saveDraft()
}

export async function saveDraft(deps: WorkspaceHistoryDeps) {
  if (
    !deps.editorCtx.activeProject ||
    !deps.editorCtx.hasUnsavedChanges ||
    deps.editorCtx.isSaving ||
    deps.historyState.busy
  )
    return
  const projectId2 = deps.editorCtx.activeProject.projectId,
    Ie4 = deps.editorCtx.componentScopeState,
    baselineBeforeSave = clone2(deps.editorCtx.baselineDocument)
  let draftBeforeSave = clone2(deps.editorCtx.activeProject.document)
  let draftSignatureBeforeSave = documentSignature2(draftBeforeSave),
    isPopupsDirty =
      documentSignature2(draftBeforeSave.customPopups || []) !==
      documentSignature2(deps.editorCtx.baselineDocument.customPopups || [])
  ;(deps.editorCtx.isSaving = true), deps.writeError(), deps.syncHistoryButtons()
  try {
    // 地址框不必先失焦：保存前先本地校验，非法地址不把整份草稿发上去。
    validateGo2rtcDocument(draftBeforeSave)
    // 保存前先查失效配置（模型被删/复制后残留的绑定），确认后连同清理结果一起保存。
    if (deps.bindingRepair) {
      const repairedDraft = await deps.bindingRepair.prepare({
        panelDocument: draftBeforeSave,
        mode: 'repair',
        isCurrent: () =>
          deps.editorCtx.componentScopeState === Ie4 && deps.editorCtx.activeProject?.projectId === projectId2,
      })
      if (!repairedDraft) return
      draftBeforeSave = repairedDraft.document || draftBeforeSave
      draftSignatureBeforeSave = documentSignature2(draftBeforeSave)
      isPopupsDirty =
        documentSignature2(draftBeforeSave.customPopups || []) !==
        documentSignature2(deps.editorCtx.baselineDocument.customPopups || [])
      validateGo2rtcDocument(draftBeforeSave)
    }
    // 把这次「保存尝试」记进恢复快照（revision + 文档指纹）。
    // 刷新后若服务器 revision 正好推进一格，指纹能证明本地这份内容其实已保存成功，
    // 从而判定为 `restored` 而不是误报冲突。
    deps.setRecoverySaveAttempts(
      recordRecoverySaveAttempt2(deps.recoverySaveAttempts, deps.editorCtx.activeProject.revision, draftBeforeSave),
    )
    deps.scheduleRecoverySnapshot()
    deps.recoveryWriter.flush()
    const saveResponse = await deps.requestJson('/projects/' + projectId2 + '/draft', {
      method: 'PUT',
      hbLogContext: { projectId: projectId2, phase: 'save-draft' },
      body: JSON.stringify({
        revision: deps.editorCtx.activeProject.revision,
        globalPopupRevision: deps.editorCtx.activeProject.globalPopupRevision,
        globalPopupsDirty: isPopupsDirty,
        document: draftBeforeSave,
        // 声明「这份文档里的实体 id 是按哪台 HA 的目录选的」。切换 HA 后旧标签页
        // 再保存会被服务端 409（HA_SOURCE_CHANGED）拒绝，而不是把旧来源的绑定写进新机器。
        // 空串表示未声明（旧后端 / 单源部署），服务端一律放行。
        ...(deps.editorCtx.haSource ? { expectedHaSource: deps.editorCtx.haSource } : {}),
      }),
    })
    if (deps.editorCtx.componentScopeState !== Ie4 || deps.editorCtx.activeProject?.projectId !== projectId2) return
    const savedProjectSummary = documentSignature2(deps.editorCtx.activeProject.document),
      /**
       * 相对**发出去的那份**（`draftBeforeSave`）有没有再改过。
       *
       * PUT 用的是发起时快照；这段时间的编辑（含组合弹窗）不在服务器上。为 true 时必须
       * 保留本地 document3、不能按响应回填，并按「仍未保存」提示 —— 否则界面跳回保存前
       * 或谎报全部已存，用户关页就丢。
       */
      changedDuringSave = savedProjectSummary !== draftSignatureBeforeSave,
      isPopupsChanged = changedDuringSave,
      document3 = changedDuringSave ? clone2(deps.editorCtx.activeProject.document) : saveResponse.document
    isPopupsChanged &&
      documentSignature2(document3.customPopups || []) === documentSignature2(draftBeforeSave.customPopups || []) &&
      (document3.customPopups = clone2(saveResponse.document.customPopups || [])),
      (deps.editorCtx.activeProject = {
        ...saveResponse,
        document: document3,
      }),
      (deps.editorCtx.baselineDocument = clone2(saveResponse.document)),
      (deps.editorCtx.savedDocumentSignature = documentSignature2(saveResponse.document)),
      isPopupsChanged ||
        (deps.panelFrameBaselineByComponentId.clear(),
        deps.lineChartBaselineByComponentId.clear(),
        deps.iconButtonEffectBaselineByComponentId.clear(),
        deps.iconButtonBaselineByComponentId.clear(),
        deps.airConditionerBaselineByComponentId.clear()),
      deps.refreshDirtyState(deps.historyState.undo, {
        kind: 'save',
        beforeSavedDocument: baselineBeforeSave,
        afterSavedDocument: clone2(saveResponse.document),
      }),
      (deps.historyState.redo = [])
    const currentDraftDocument = deps.editorCtx.projects.find(
      (historyStepDirection: any) => historyStepDirection.id === deps.editorCtx.activeProject.projectId,
    )
    currentDraftDocument && (currentDraftDocument.name = deps.editorCtx.activeProject.document.name)
    const validComponentIds = deps.projectSelectElement.selectedOptions[0]
    validComponentIds && (validComponentIds.textContent = deps.editorCtx.activeProject.document.name),
      deps.loadNavigationIconOptions(deps.projectSelectElement),
      documentSignature2(deps.editorCtx.activeProject.document) !== savedProjectSummary &&
        deps.renderEditorWorkspace(deps.pageSelectElement.value)
    // 保存期间的新编辑仍留在本地（document3 与回显不同）：明确告诉用户这批改动**还没存**，
    // 否则「看到『已保存』提示 + 内容也是新的」会让人以为全部落库，关掉页面就丢。
    changedDuringSave && shellNotify('已保存到点击保存时的内容；保存期间的新修改尚未保存，请再保存一次。', 'warning')
  } catch (refreshAuthSession: any) {
    if (refreshAuthSession?.code === 'PROJECT_REVISION_CONFLICT') {
      await deps.recoverDraftConflict(projectId2, 'project')
      return
    }
    if (refreshAuthSession?.code === 'GLOBAL_POPUP_REVISION_CONFLICT') {
      await deps.recoverDraftConflict(projectId2, 'popup')
      return
    }
    // 切换 HA 之后旧标签页再保存。服务端 409 拒绝是**正确**行为（不能把旧来源的
    // 实体绑定写进新机器）；这里要做的是把原因说清并刷新实体目录，让用户重新映射失效项，
    // 而不是丢进通用「保存失败」里让人反复点保存。
    if (refreshAuthSession?.code === 'HA_SOURCE_CHANGED') {
      deps.handleOperationError(
        new Error(
          'HA 来源已变化：本页的实体目录来自切换前的连接，这次保存已被拒绝。' +
            '正在刷新实体目录，请重新选择受影响控件绑定的实体后再保存。',
        ),
      )
      void deps.ensureEntitiesLoaded({ afterCurrent: true }).catch(() => {})
      return
    }
    deps.handleOperationError(refreshAuthSession)
  } finally {
    ;(deps.editorCtx.isSaving = false), deps.writeError(), deps.syncHistoryButtons()
  }
}

export function interaction3dEntryActive(_deps: WorkspaceHistoryDeps) {
  return (
    !!document.querySelector('[data-interaction3d-entry-pending="true"]') ||
    !!document.activeElement?.closest?.(
      '.inspector-form, .i3d-editor, .i3d-floor-entry-dialog, [data-i3d-preview-scope]',
    ) ||
    !!document.querySelector(
      'dialog.i3d-editor[open], dialog.i3d-floor-entry-dialog[open], dialog[data-i3d-preview-scope][open]',
    )
  )
}

export async function loadHaConnection(deps: WorkspaceHistoryDeps, keepHaForm: any, refreshHaSyncStatus: any) {
  const projectId3 = deps.editorCtx.activeProject.projectId,
    Ie5 = deps.editorCtx.componentScopeState,
    beforeSavedDocument =
      refreshHaSyncStatus === 'undo' ? keepHaForm.beforeSavedDocument : keepHaForm.afterSavedDocument,
    isPopupsChangedActive =
      documentSignature2(beforeSavedDocument.customPopups || []) !==
      documentSignature2(deps.editorCtx.baselineDocument.customPopups || []),
    connectedSignature = documentSignature2(deps.editorCtx.activeProject.document.customPopups || []),
    previousConnectedSignature = await deps.requestJson('/projects/' + projectId3 + '/draft', {
      method: 'PUT',
      body: JSON.stringify({
        revision: deps.editorCtx.activeProject.revision,
        globalPopupRevision: deps.editorCtx.activeProject.globalPopupRevision,
        globalPopupsDirty: isPopupsChangedActive,
        document: beforeSavedDocument,
      }),
    })
  if (deps.editorCtx.componentScopeState !== Ie5 || deps.editorCtx.activeProject?.projectId !== projectId3) return false
  const entityLoadErrorState = clone2(deps.editorCtx.activeProject.document)
  return (
    (deps.editorCtx.baselineDocument = clone2(previousConnectedSignature.document)),
    (deps.editorCtx.savedDocumentSignature = documentSignature2(previousConnectedSignature.document)),
    !isPopupsChangedActive &&
      documentSignature2(entityLoadErrorState.customPopups || []) === connectedSignature &&
      (entityLoadErrorState.customPopups = clone2(previousConnectedSignature.document.customPopups || [])),
    (deps.editorCtx.activeProject = {
      ...previousConnectedSignature,
      document: entityLoadErrorState,
    }),
    deps.interaction3dEntryActive() || deps.renderEditorWorkspace(deps.pageSelectElement.value),
    deps.writeError(),
    true
  )
}

export async function entityLoadError(deps: WorkspaceHistoryDeps, syncHaConnectionUi: any) {
  const haActiveUrl = deps.editorCtx.activeProject?.projectId,
    Ie6 = deps.editorCtx.componentScopeState,
    haDetailWarningHandler = () =>
      deps.editorCtx.componentScopeState === Ie6 && deps.editorCtx.activeProject?.projectId === haActiveUrl
  if (
    (await deps.editorCtx.writeQueuePromise.catch(() => {}),
    !haDetailWarningHandler() || deps.editorCtx.isSaving || deps.historyState.busy || !deps.editorCtx.activeProject)
  )
    return
  // 本次操作对应的栈 / 反向栈。每次重新取而不能缓存：切项目 / 切页面会
  // `resetHistoryState` 换掉数组，缓存的引用会指向已经被丢弃的那一份历史。
  const stackNow = () => (syncHaConnectionUi === 'undo' ? deps.historyState.undo : deps.historyState.redo)
  const oppositeNow = () => (syncHaConnectionUi === 'undo' ? deps.historyState.redo : deps.historyState.undo)
  const stack = stackNow(),
    pop = stack.pop()
  const restorePopped = () => {
    if (stackNow() !== stack) return
    oppositeNow().push(pop)
  }
  if (pop) {
    // 归属校验：历史条目只在它自己的项目里有效。之前 undo/redo 数组在切项目时
    // 从不重置（`resetHistoryState` 没有调用点），A 项目的历史会被应用进 B 项目，
    // 表现为「撤销一下，页面变成另一个项目的」—— 数据损坏，不只是性能问题。
    const poppedProjectId = pop.projectId ?? null
    if (poppedProjectId && poppedProjectId !== deps.editorCtx.activeProject?.projectId) {
      // 丢弃不属于当前项目的条目，并清掉整份历史，避免后面的条目继续串项目。
      resetHistoryState(deps)
      return
    }
    ;(deps.historyState.busy = true),
      deps.syncHistoryButtons(),
      deps.panelFrameBaselineByComponentId.clear(),
      deps.lineChartBaselineByComponentId.clear(),
      deps.iconButtonEffectBaselineByComponentId.clear(),
      deps.iconButtonBaselineByComponentId.clear(),
      deps.airConditionerBaselineByComponentId.clear()
    try {
      if (pop.kind === 'save') {
        if (!(await deps.loadHaConnection(pop, syncHaConnectionUi))) {
          restorePopped()
          return
        }
        deps.refreshDirtyState(oppositeNow(), pop)
      } else {
        const hl3 = deps.historyEntries(),
          deadlineTime = Array.isArray(pop.selectedComponentIds)
            ? pop.selectedComponentIds.filter((collectHaConnectionInput: any) =>
                findComponent2(pop.document, collectHaConnectionInput),
              )
            : []
        if (
          ((deps.editorCtx.selectedComponentId = findComponent2(pop.document, pop.selectedComponentId)
            ? pop.selectedComponentId
            : deadlineTime[0] || null),
          (deps.editorCtx.selectedComponentIdsSet = new Set(
            deadlineTime.length
              ? deadlineTime
              : deps.editorCtx.selectedComponentId
                ? [deps.editorCtx.selectedComponentId]
                : [],
          )),
          (deps.editorCtx.selectionAnchorComponentId = deps.editorCtx.selectedComponentId),
          !(await deps.projectSummary(pop.document, pop.selectedPath, {
            recordHistory: false,
          })))
        ) {
          restorePopped()
          return
        }
        deps.refreshDirtyState(oppositeNow(), hl3)
      }
    } catch (requireToken: any) {
      haDetailWarningHandler() && (deps.refreshDirtyState(stackNow(), pop), deps.handleOperationError(requireToken))
    } finally {
      deps.historyState.busy = false
      deps.syncHistoryButtons()
      haDetailWarningHandler() && deps.editorCtx.hasUnsavedChanges && deps.scheduleRecoverySnapshot()
    }
  }
}

export async function reuseTokenForNewUrl(deps: WorkspaceHistoryDeps) {
  await deps.requestJson('/auth/me')
}

export async function syncAspectLockButton(deps: WorkspaceHistoryDeps) {
  const isAspectLockActive = await deps.requestJson('/ha/sync/status')
  const pendingResizeResolve = isAspectLockActive.counts || {
    entities: 0,
    devices: 0,
    areas: 0,
  }
  if (!isAspectLockActive.configured) {
    ;(deps.editorCtx.lastConnectedSignature = null),
      (deps.editorCtx.isAreEntitiesLoaded = false),
      (deps.editorCtx.entities.length ||
        deps.editorCtx.devices.length ||
        Object.keys(deps.editorCtx.entityResourcesByDeviceId).length) &&
        ((deps.editorCtx.entities = []),
        (deps.editorCtx.devices = []),
        (deps.editorCtx.deviceNamesByDeviceId = new Map()),
        (deps.editorCtx.entityResourcesByDeviceId = {}),
        deps.editorCtx.editorRenderer?.setEntityCatalog([], {}, []),
        deps.editorCtx.dashboardPreviewRenderer?.setEntityCatalog([], {}, []),
        deps.runExtraLower(),
        deps.interaction3dEntryActive() ||
          document.activeElement?.closest?.('.inspector-form') ||
          deps.coverMotorButtonElement())
    return
  }
  const stringify = JSON.stringify([
    Number.isFinite(Number(isAspectLockActive.catalogRevision))
      ? Number(isAspectLockActive.catalogRevision)
      : isAspectLockActive.lastFullSyncAt || '',
    Number(pendingResizeResolve.entities || 0),
    Number(pendingResizeResolve.devices || 0),
    Number(pendingResizeResolve.areas || 0),
  ])
  if (
    (isAspectLockActive.connected || isAspectLockActive.status === 'connected') &&
    stringify !== deps.editorCtx.lastConnectedSignature
  ) {
    const Gi2 = deps.editorCtx.lastConnectedSignature
    deps.editorCtx.lastConnectedSignature = stringify
    try {
      await deps.ensureEntitiesLoaded({
        afterCurrent: true,
      })
    } catch (openPageDialog: any) {
      throw (
        deps.editorCtx.lastConnectedSignature === stringify && (deps.editorCtx.lastConnectedSignature = Gi2),
        openPageDialog
      )
    }
  }
}
