/**
 * 样式类对话框与素材尺寸调整：导航/相机/标题按钮/图标按钮/空调/底图框的「应用样式」流程。
 */
import { EditorContext } from '../canvas/editor-context'
import { FLOW_LINE_FIELDS } from '../../shared/flow-line-model'
import { clone } from '../editor'
import { componentLabel } from '../editor'
import { createNavigationStyleApplyOption } from '../editor-tools'
import { entryStateEntry } from '../metadata/editor-navigation-style-metadata'
import { navigationIconDraftDocumentConfig } from '../metadata/editor-navigation-style-metadata'
import { navigationIconOptionLabels } from '../metadata/editor-navigation-style-metadata'
import { navigationPreviewClickComponentIdState } from '../metadata/editor-navigation-style-metadata'
import { navigationVisibilityComponentValue } from '../metadata/editor-navigation-style-metadata'
import { normalizeFlowLine } from '../../shared/flow-line-model'
import { onNavigationStyleApplyConfirmButtonClickValue } from '../metadata/editor-navigation-style-metadata'
import { renderPagedPickerDialog } from '../editor-tools'
import { roundField } from '../editor'
import { renderNavigationStyleApplyTargets as runVariantLowerCore } from '../editor-tools'
import { styleSourceComponentIdState } from '../metadata/editor-navigation-style-metadata'

export interface StyleDialogsDeps {
  editorCtx: EditorContext
  appliedStylePropertyKey: any
  applyInspectorDimensionChange: (...args: any[]) => any
  entryStateRecord: any
  findReplaceableComponents: any
  handleOperationError: any
  hideAssetLargePreview: any
  imageAssetLargePreviewImageElement: any
  navigationButtonSavedSettingsByComponentId: any
  navigationIconCopyError: any
  navigationLabelTextInputElement: any
  navigationStyleApplyDialogElement: HTMLDialogElement
  navigationStyleApplyMessageElement: HTMLElement
  navigationStyleApplyPropertiesElement: HTMLElement
  navigationStyleApplySummaryElement: any
  navigationStyleApplyTargetDeps: any
  navigationStyleApplyTargetHeadingElement: any
  navigationStyleApplyTargetScopeElement: any
  navigationStyleApplyTitleElement: any
  onAssetOptionsClick: any
  onDeleteAssetCancelButtonClick: (...args: any[]) => any
  onImageAssetFolderSelectChange: (...args: any[]) => any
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
    return roundField((Number(deleteAssetDialogClickEvent || 0) / deleteAssetRequestId) * 100) + '%'
  }
  return onDeleteAssetDialogClick === 'scale'
    ? roundField(Number(deleteAssetDialogClickEvent || 0) * 100) + '%'
    : onDeleteAssetDialogClick === 'rotation'
      ? roundField(Number(deleteAssetDialogClickEvent || 0)) + '°'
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
        ? roundField(Number(deleteAssetDialogClickEvent || 0) * 100) + '%'
        : ['mainTextLeft', 'mainTextTop', 'secondaryTextLeft', 'secondaryTextTop', 'iconLeft', 'iconTop'].includes(
              onDeleteAssetDialogClick,
            )
          ? roundField(Number(deleteAssetDialogClickEvent || 0)) + '%'
          : onDeleteAssetDialogClick === 'frameAngle' || onDeleteAssetDialogClick === 'glowAngle'
            ? roundField(Number(deleteAssetDialogClickEvent || 0)) + '°'
            : String(deleteAssetDialogClickEvent ?? '')
}

export function applyNavigationStyleToTargets(deps: StyleDialogsDeps, targets: any, formatDetail: any) {
  return runVariantLowerCore(deps.navigationStyleApplyTargetDeps(), targets, formatDetail)
}

export function openNavigationStyleApplyDialog(deps: StyleDialogsDeps) {
  const createdInstanceName = deps.removedComponent()
  if (!deps.navigationLabelTextInputElement(createdInstanceName)) return
  const navigationStyleKeys = deps.runVariantTwin(createdInstanceName),
    styleFeedbackTimeoutIdValue = deps.findReplaceableComponents(createdInstanceName)
  !navigationStyleKeys.length ||
    !styleFeedbackTimeoutIdValue.length ||
    ((deps.navigationStyleApplyTitleElement.textContent =
      createdInstanceName.type === 'scene-mode' ? '应用情景模式设置' : '应用导航按钮设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent =
      createdInstanceName.type === 'scene-mode' ? '应用到情景模式' : '应用到导航按钮'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel(createdInstanceName) +
      '”中选定的修改应用到选中的' +
      (createdInstanceName.type === 'scene-mode' ? '情景模式' : '导航按钮') +
      '。图标名称、文字内容、目标页面、备注和位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...navigationStyleKeys.map((deleteAssetFolderError: any) => {
        const isNavigationIconMenuHidden = (entryStateEntry as any)[deleteAssetFolderError],
          previousEntryValue = deps.entryStateRecord(createdInstanceName, deleteAssetFolderError)
        return createNavigationStyleApplyOption({
          value: deleteAssetFolderError,
          label: isNavigationIconMenuHidden.label,
          detail:
            isNavigationIconMenuHidden.group +
            ' · ' +
            deps.onDeleteAssetCancelButtonClick(deleteAssetFolderError, previousEntryValue),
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
            ? roundField(onImageAssetOptionsPointerover * 100) + '%'
            : onImageAssetSearchInputInput === 'glow'
              ? onImageAssetOptionsPointerover + '%'
              : String(onImageAssetOptionsPointerover)
}

export function imageAssetPointerOverEvent(deps: StyleDialogsDeps) {
  const imageAssetHoverElement = deps.removedComponent()
  if (imageAssetHoverElement?.type !== 'flow-line') return
  const hoverMapping = deps.runExtraLocal(imageAssetHoverElement),
    replaceableComponents = deps.findReplaceableComponents(imageAssetHoverElement)
  if (!hoverMapping.length || !replaceableComponents.length) return
  const hoveredAsset = normalizeFlowLine(imageAssetHoverElement.properties)
  ;(deps.navigationStyleApplyTitleElement.textContent = '应用流水线条设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到流水线条'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel(imageAssetHoverElement) +
      '”的选定外观修改应用到同类控件。每条线的路径、名称和位置保持各自设置。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...hoverMapping.map((onImageAssetOptionsClick: any) =>
        createNavigationStyleApplyOption({
          value: onImageAssetOptionsClick,
          label: (FLOW_LINE_FIELDS as any)[onImageAssetOptionsClick],
          detail: deps.onImageAssetFolderSelectChange(
            onImageAssetOptionsClick,
            (hoveredAsset as any)[onImageAssetOptionsClick],
          ),
        }),
      ),
    ),
    deps.runVariantLower(replaceableComponents, '流水线条'),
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
  const panelFrameStyleKeys = deps.runVariantExtra(imageAssetElement),
    replaceableComponents = deps.findReplaceableComponents(imageAssetElement)
  !panelFrameStyleKeys.length ||
    !replaceableComponents.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用底图框设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到底图框'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' + componentLabel(imageAssetElement) + '”中选定的修改应用到选中的底图框。文字内容、备注和位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...panelFrameStyleKeys.map((mappedItemsOrigin: any) => {
        const imageAssetComponentId = (navigationIconDraftDocumentConfig as any)[mappedItemsOrigin],
          optionDetail = deps.runAuxOld(imageAssetElement, mappedItemsOrigin)
        return createNavigationStyleApplyOption({
          value: mappedItemsOrigin,
          label: imageAssetComponentId.label,
          detail: imageAssetComponentId.group + ' · ' + deps.runVariantAux(mappedItemsOrigin, optionDetail),
        })
      }),
    ),
    deps.runVariantLower(replaceableComponents, '底图框'),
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
  const cameraStyleKeys = deps.runAuxLower(createdInstanceKey),
    replaceableComponents = deps.findReplaceableComponents(createdInstanceKey)
  !cameraStyleKeys.length ||
    !replaceableComponents.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用摄像头实时预览设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到摄像头实时预览'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel(createdInstanceKey) +
      '”中选定的修改应用到选中的摄像头实时预览。实体、备注、动作和控件位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...cameraStyleKeys.map((mappedItemsDraft: any) => {
        const imageAssetId = (navigationIconOptionLabels as any)[mappedItemsDraft],
          optionDetail = deps.runAuxInner(createdInstanceKey, mappedItemsDraft)
        return createNavigationStyleApplyOption({
          value: mappedItemsDraft,
          label: imageAssetId.label,
          detail: imageAssetId.group + ' · ' + deps.runAuxRight(mappedItemsDraft, optionDetail),
        })
      }),
    ),
    deps.runVariantLower(replaceableComponents, '摄像头实时预览'),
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
  const titleButtonStyleKeys = deps.runAltOuter(createdInstancePath),
    replaceableComponents = deps.findReplaceableComponents(createdInstancePath)
  !titleButtonStyleKeys.length ||
    !replaceableComponents.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用标题按钮设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到标题按钮'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel(createdInstancePath) +
      '”中选定的修改应用到选中的标题按钮。文字内容、图标名称、备注、动作和控件中心位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...titleButtonStyleKeys.map((imageAssetDraftDocument: any) => {
        const imageAssetComponent = (navigationPreviewClickComponentIdState as any)[imageAssetDraftDocument],
          optionDetail = deps.runAltPeer(createdInstancePath, imageAssetDraftDocument)
        return createNavigationStyleApplyOption({
          value: imageAssetDraftDocument,
          label: imageAssetComponent.label,
          detail:
            imageAssetComponent.group +
            ' · ' +
            deps.onNavigationStyleApplyCancelButtonClick(imageAssetDraftDocument, optionDetail),
        })
      }),
    ),
    deps.runVariantLower(replaceableComponents, '标题按钮'),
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
  const iconEffectStyleKeys = deps.runAuxAlt(imageAssetRecord),
    replaceableComponents = deps.findReplaceableComponents(imageAssetRecord)
  !iconEffectStyleKeys.length ||
    !replaceableComponents.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用图标按钮（效果）设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到同类型控件'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel(imageAssetRecord) +
      '”中选定的修改应用到选中的图标按钮（效果）。实体、备注、动作和按钮位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...iconEffectStyleKeys.map((mappedItemsSnapshot: any) => {
        const imageAssetSize = (styleSourceComponentIdState as any)[mappedItemsSnapshot],
          optionDetail = deps.runAltNew(imageAssetRecord, mappedItemsSnapshot)
        return createNavigationStyleApplyOption({
          value: mappedItemsSnapshot,
          label: imageAssetSize.label,
          detail: imageAssetSize.group + ' · ' + deps.runAuxVariant(mappedItemsSnapshot, optionDetail),
        })
      }),
    ),
    deps.runVariantLower(replaceableComponents, '图标按钮（效果）'),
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
  const airConditionerStyleKeys = deps.runAltLeft(createdInstanceText),
    replaceableComponents = deps.findReplaceableComponents(createdInstanceText)
  !airConditionerStyleKeys.length ||
    !replaceableComponents.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用空调设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到同类型控件'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel(createdInstanceText) +
      '”中选定的修改应用到选中的空调控件。实体、备注、文字内容、动作和按钮位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...airConditionerStyleKeys.map((imageAssetSizeDraftDocument: any) => {
        const imageAssetSizeComponent = (onNavigationStyleApplyConfirmButtonClickValue as any)[
            imageAssetSizeDraftDocument
          ],
          optionDetail = deps.onNavigationStyleApplyConfirmButtonClick(createdInstanceText, imageAssetSizeDraftDocument)
        return createNavigationStyleApplyOption({
          value: imageAssetSizeDraftDocument,
          label: imageAssetSizeComponent.label,
          detail: imageAssetSizeComponent.group + ' · ' + deps.runAltFirst(imageAssetSizeDraftDocument, optionDetail),
        })
      }),
    ),
    deps.runVariantLower(replaceableComponents, '空调'),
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
  const componentKindLabel =
      createdInstanceCount.type === 'presence-sensor'
        ? deps.runAuxTwin(createdInstanceCount)
        : createdInstanceCount.type === 'device-button'
          ? '设备按钮'
          : '图标按钮',
    iconButtonStyleKeys = deps.appliedStylePropertyKey(createdInstanceCount),
    replaceableComponents = deps.findReplaceableComponents(createdInstanceCount)
  !iconButtonStyleKeys.length ||
    !replaceableComponents.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用' + componentKindLabel + '设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到同类型控件'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel(createdInstanceCount) +
      '”中选定的修改应用到选中的' +
      componentKindLabel +
      '。实体、备注、图标名称、文字内容和位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...iconButtonStyleKeys.map((mappedItemsSample: any) => {
        const styleOptionDescriptor = deps.onNavigationIconCopyButtonClick(createdInstanceCount, mappedItemsSample),
          optionDetail = deps.styleTargetCheckbox(createdInstanceCount, mappedItemsSample)
        return createNavigationStyleApplyOption({
          value: mappedItemsSample,
          label: styleOptionDescriptor.label,
          detail: styleOptionDescriptor.group + ' · ' + deps.navigationIconCopyError(mappedItemsSample, optionDetail),
        })
      }),
    ),
    deps.runVariantLower(replaceableComponents, componentKindLabel),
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
  const lineChartStyleKeys = deps.runAltBackup(createdInstanceIndex),
    replaceableComponents = deps.findReplaceableComponents(createdInstanceIndex)
  !lineChartStyleKeys.length ||
    !replaceableComponents.length ||
    ((deps.navigationStyleApplyTitleElement.textContent = '应用折线图设置'),
    (deps.navigationStyleApplyTargetHeadingElement.textContent = '应用到折线图'),
    (deps.navigationStyleApplyTargetScopeElement.textContent = '按区域与页面区分'),
    (deps.navigationStyleApplySummaryElement.textContent =
      '将“' +
      componentLabel(createdInstanceIndex) +
      '”中选定的修改应用到选中的折线图。数值实体、备注、动作和位置不会改变。'),
    deps.navigationStyleApplyPropertiesElement.replaceChildren(
      ...lineChartStyleKeys.map((onIconButtonEffectAssetButtonClick: any) => {
        const isEffectAssetMenuHidden = (navigationVisibilityComponentValue as any)[onIconButtonEffectAssetButtonClick],
          optionDetail = deps.runAltCopy(createdInstanceIndex, onIconButtonEffectAssetButtonClick)
        return createNavigationStyleApplyOption({
          value: onIconButtonEffectAssetButtonClick,
          label: isEffectAssetMenuHidden.label,
          detail:
            isEffectAssetMenuHidden.group + ' · ' + deps.runAltTwin(onIconButtonEffectAssetButtonClick, optionDetail),
        })
      }),
    ),
    deps.runVariantLower(
      replaceableComponents,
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
  const next = clone(nextValue)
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
