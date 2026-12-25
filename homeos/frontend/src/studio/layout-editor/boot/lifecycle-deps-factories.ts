/**
 * 编辑器引导期的 15 个 deps 工厂（从 `lifecycle.ts` 拆出，纯移动 + 槽袋化）。
 *
 * 原实现是 `bootEditor` 闭包内的函数声明，直接闭包引用引导局部变量；拆出后以槽袋 `refs`
 * 中转：工厂体内所有自由变量改读 `refs.X`，槽位由 `bindBootDepsVars` 在引导闭包内一次性
 * 登记（getter 现取、setter 写回原变量），求值时机与「闭包内直接引用」一致。
 * 工厂在 `createEditorFeatureBindings({...})` 的入参对象里以同名键传入，装配顺序不变。
 */
import type { IconPickersDeps } from '../assets/icons'
import type { AssetManagementDeps } from '../assets/management'
import type { AssetPickerDeps } from '../assets/picker'
import type { EntityLabelsDeps } from '../canvas/entity'
import type { NavigationPreviewDeps } from '../canvas/navigation-preview'
import type { InspectorContextsDeps } from '../inspectors/inspector-context-builders'
import type { PopupInspectorsDeps } from '../inspectors/popup-inspectors'
import type { CopyBackupPickersDeps } from '../shell/backup'
import type { ShellControlsDeps } from '../shell/controls'
import type { LightingPanelDeps } from '../shell/lighting-panel'
import type { StyleApplyDeps } from '../shell/style-apply'
import type { StyleDialogsDeps } from '../shell/style-dialogs'
import type { WorkspaceDocumentDeps } from '../workspace/document'
import type { WorkspaceHistoryDeps } from '../workspace/history'
import type { ComponentEditingDeps } from '@/studio/layout-editor/canvas/component-editing'

export interface BootDepsRefs {
  [key: string]: any
}

export function createShellControlsDeps(refs: BootDepsRefs): ShellControlsDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    get scenePopupEditor() {
      return refs.scenePopupEditor
    },
    get airConditionerInspectorContext() {
      return refs.airConditionerInspectorContext
    },
    get colorPickerBoundInputById() {
      return refs.colorPickerBoundInputById
    },
    get COMPONENT_DIALOG_DESIGN_HEIGHT() {
      return refs.COMPONENT_DIALOG_DESIGN_HEIGHT
    },
    get COMPONENT_DIALOG_DESIGN_WIDTH() {
      return refs.COMPONENT_DIALOG_DESIGN_WIDTH
    },
    get COMPONENT_DIALOG_SCALE_MULTIPLIER() {
      return refs.COMPONENT_DIALOG_SCALE_MULTIPLIER
    },
    EDITOR_DESIGN_WIDTH: refs.EDITOR_DESIGN_WIDTH,
    editorCtx: refs.editorCtx,
    get editorHeaderElement() {
      return refs.editorHeaderElement
    },
    get editorShellElement() {
      return refs.editorShellElement
    },
    get iconButtonInspectorContext() {
      return refs.iconButtonInspectorContext
    },
    get lineChartInspectorContext() {
      return refs.lineChartInspectorContext
    },
    get navigationInspectorContext() {
      return refs.navigationInspectorContext
    },
    get numberStepperDeps() {
      return refs.numberStepperDeps
    },
    get requestJsonDeps() {
      return refs.requestJsonDeps
    },
  }
}

export function createWorkspaceDocumentDeps(refs: BootDepsRefs): WorkspaceDocumentDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    get airConditionerPreviewStateByComponentId() {
      return refs.airConditionerPreviewStateByComponentId
    },
    get customPopupEditorElement() {
      return refs.customPopupEditorElement
    },
    dashboardDisplayHintElement: refs.dashboardDisplayHintElement,
    get dashboardDisplayLinkElement() {
      return refs.dashboardDisplayLinkElement
    },
    get dashboardPreviewElement() {
      return refs.dashboardPreviewElement
    },
    editorCtx: refs.editorCtx,
    historySeriesCacheById: refs.historySeriesCacheById,
    get iconButtonEffectPreviewStateByComponentId() {
      return refs.iconButtonEffectPreviewStateByComponentId
    },
    get iconButtonPreviewStateByComponentId() {
      return refs.iconButtonPreviewStateByComponentId
    },
    navigationPreviewStateByComponentId: refs.navigationPreviewStateByComponentId,
    get runtimeStateCacheById() {
      return refs.runtimeStateCacheById
    },
    get showDashboardPreviewButtonElement() {
      return refs.showDashboardPreviewButtonElement
    },
    showEditorPreviewButtonElement: refs.showEditorPreviewButtonElement,
    get virtualEntityStateCacheById() {
      return refs.virtualEntityStateCacheById
    },
  }
}

export function createComponentEditingDeps(refs: BootDepsRefs): ComponentEditingDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    editorCtx: refs.editorCtx,
  }
}

export function createEntityLabelsDeps(refs: BootDepsRefs): EntityLabelsDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    editorCtx: refs.editorCtx,
    get effectIconLabelElementById() {
      return refs.effectIconLabelElementById
    },
    get scrollPreviewLabelsByRow() {
      return refs.scrollPreviewLabelsByRow
    },
    get effectIconLabelSelector() {
      return refs.effectIconLabelSelector
    },
    get ENTITY_DOMAIN_LABELS() {
      return refs.ENTITY_DOMAIN_LABELS
    },
    helperEntityDomainSet: refs.helperEntityDomainSet,
    get MAX_LIGHT_STATISTICS_ENTITIES() {
      return refs.MAX_LIGHT_STATISTICS_ENTITIES
    },
  }
}

export function createIconPickersDeps(refs: BootDepsRefs): IconPickersDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    get customSelectsBySelectElement() {
      return refs.customSelectsBySelectElement
    },
    editorCtx: refs.editorCtx,
    get iconListStateByElement() {
      return refs.iconListStateByElement
    },
  }
}

export function createAssetPickerDeps(refs: BootDepsRefs): AssetPickerDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    get customSelectsBySelectElement() {
      return refs.customSelectsBySelectElement
    },
    editorCtx: refs.editorCtx,
    pendingAssetProbeKeysSet: refs.pendingAssetProbeKeysSet,
  }
}

export function createPopupInspectorsDeps(refs: BootDepsRefs): PopupInspectorsDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    get customPopupEditorElement() {
      return refs.customPopupEditorElement
    },
    editorCtx: refs.editorCtx,
  }
}

export function createInspectorContextsDeps(refs: BootDepsRefs): InspectorContextsDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    get airConditionerPreviewStateByComponentId() {
      return refs.airConditionerPreviewStateByComponentId
    },
    get bindingRepair() {
      // 原实现转发 workspaceHistoryDeps().bindingRepair（惰性创建 + 缓存）；工厂化后等价调用同袋工厂。
      return createWorkspaceHistoryDeps(refs).bindingRepair
    },
    editorCtx: refs.editorCtx,
    get editorPickers() {
      return refs.editorPickers
    },
    get floorplanAutoDiagramStateByComponentId() {
      return refs.floorplanAutoDiagramStateByComponentId
    },
    historyState: refs.historyState,
    get iconButtonEffectLayerByComponentId() {
      return refs.iconButtonEffectLayerByComponentId
    },
    get iconButtonEffectPreviewStateByComponentId() {
      return refs.iconButtonEffectPreviewStateByComponentId
    },
    get iconButtonPreviewStateByComponentId() {
      return refs.iconButtonPreviewStateByComponentId
    },
    navigationPreviewStateByComponentId: refs.navigationPreviewStateByComponentId,
    get structureVolatileTypesSet() {
      return refs.structureVolatileTypesSet
    },
    syncEventLogWallInspector: refs.syncEventLogWallInspector,
    syncPanelFrameInspector: refs.syncPanelFrameInspector,
  }
}

export function createWorkspaceHistoryDeps(refs: BootDepsRefs): WorkspaceHistoryDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    get bindingRepair() {
      return (refs.bindingRepairInstance ||= refs.createBindingRepair({
        api: (bindingRepairPath: string, bindingRepairOptions?: any) =>
          refs.requestJson(bindingRepairPath, bindingRepairOptions),
      }))
    },
    get airConditionerBaselineByComponentId() {
      return refs.airConditionerBaselineByComponentId
    },
    get dashboardPreviewElement() {
      return refs.dashboardPreviewElement
    },
    editorCtx: refs.editorCtx,
    get scenePopupEditor() {
      return refs.scenePopupEditor
    },
    historySeriesCacheById: refs.historySeriesCacheById,
    historyState: refs.historyState,
    get iconButtonBaselineByComponentId() {
      return refs.iconButtonBaselineByComponentId
    },
    get iconButtonEffectBaselineByComponentId() {
      return refs.iconButtonEffectBaselineByComponentId
    },
    get lineChartBaselineByComponentId() {
      return refs.lineChartBaselineByComponentId
    },
    get MAX_HISTORY_ENTRIES() {
      return refs.MAX_HISTORY_ENTRIES
    },
    get navigationButtonSavedSettingsByComponentId() {
      return refs.navigationButtonSavedSettingsByComponentId
    },
    get panelFrameBaselineByComponentId() {
      return refs.panelFrameBaselineByComponentId
    },
    get RECOVERY_STORAGE_PREFIX() {
      return refs.RECOVERY_STORAGE_PREFIX
    },
    get recoveryWriter() {
      return refs.recoveryWriter
    },
    get recoverySaveAttempts() {
      return refs.recoverySaveAttempts
    },
    setRecoverySaveAttempts: refs.setRecoverySaveAttempts,
    get runtimeStateCacheById() {
      return refs.runtimeStateCacheById
    },
    get virtualEntityStateCacheById() {
      return refs.virtualEntityStateCacheById
    },
  }
}

export function createLightingPanelDeps(refs: BootDepsRefs): LightingPanelDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    editorCtx: refs.editorCtx,
  }
}

export function createNavigationPreviewDeps(refs: BootDepsRefs): NavigationPreviewDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    get airConditionerPreviewStateByComponentId() {
      return refs.airConditionerPreviewStateByComponentId
    },
    get airflowSectionEventById() {
      return refs.airflowSectionEventById
    },
    editorCtx: refs.editorCtx,
    get iconEffectStateByInput() {
      return refs.iconEffectStateByInput
    },
    get iconButtonEffectPreviewStateByComponentId() {
      return refs.iconButtonEffectPreviewStateByComponentId
    },
    get iconButtonPreviewStateByComponentId() {
      return refs.iconButtonPreviewStateByComponentId
    },
    get lineChartBaselineByComponentId() {
      return refs.lineChartBaselineByComponentId
    },
    get navigationColorPropertiesByElement() {
      return refs.navigationColorPropertiesByElement
    },
    navigationPreviewStateByComponentId: refs.navigationPreviewStateByComponentId,
    get navigationPropertyConfigsByElement() {
      return refs.navigationPropertyConfigsByElement
    },
    get navigationToggleStateByElement() {
      return refs.navigationToggleStateByElement
    },
  }
}

export function createStyleApplyDeps(refs: BootDepsRefs): StyleApplyDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    get airConditionerBaselineByComponentId() {
      return refs.airConditionerBaselineByComponentId
    },
    editorCtx: refs.editorCtx,
    get iconButtonBaselineByComponentId() {
      return refs.iconButtonBaselineByComponentId
    },
    get iconButtonEffectBaselineByComponentId() {
      return refs.iconButtonEffectBaselineByComponentId
    },
    get navigationButtonSavedSettingsByComponentId() {
      return refs.navigationButtonSavedSettingsByComponentId
    },
    get panelFrameBaselineByComponentId() {
      return refs.panelFrameBaselineByComponentId
    },
  }
}

export function createStyleDialogsDeps(refs: BootDepsRefs): StyleDialogsDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    editorCtx: refs.editorCtx,
    get navigationButtonSavedSettingsByComponentId() {
      return refs.navigationButtonSavedSettingsByComponentId
    },
    get navigationStyleApplyTargetDeps() {
      return refs.navigationStyleApplyTargetDeps
    },
  }
}

export function createCopyBackupPickersDeps(refs: BootDepsRefs): CopyBackupPickersDeps {
  return {
    ...refs.homeElements,
    ...refs.fn,
    get airConditionerLayerByComponentId() {
      return refs.airConditionerLayerByComponentId
    },
    createEditorEntityPickerOption: refs.createEditorEntityPickerOption,
    createEditorPickerCurrentEntity: refs.createEditorPickerCurrentEntity,
    createIconPickerClearOption: refs.createIconPickerClearOption,
    createIconPickerClearOptionState: refs.createIconPickerClearOptionState,
    createIconPickerOption: refs.createIconPickerOption,
    get customSelectsBySelectElement() {
      return refs.customSelectsBySelectElement
    },
    editorCtx: refs.editorCtx,
    get editorEntityMatches() {
      return refs.editorEntityMatches
    },
    get editorPickerComponentTypeLabel() {
      return refs.editorPickerComponentTypeLabel
    },
    effectVariantUrlState: refs.effectVariantUrlState,
    ICON_PAGE_SIZE: refs.ICON_PAGE_SIZE,
    popupBeingRenamed: refs.popupBeingRenamed,
    entityPickerHintText: refs.entityPickerHintText,
  }
}

export function createAssetManagementDeps(refs: BootDepsRefs): AssetManagementDeps {
  return (refs.assetManagementDepsCache ??= {
    ...refs.homeElements,
    ...refs.fn,
    createEditorEntityPickerOption: refs.createEditorEntityPickerOption,
    createEditorPickerCurrentAsset: refs.createEditorPickerCurrentAsset,
    createIconPickerOption: refs.createIconPickerOption,
    get editorAssetMatcher() {
      return refs.editorAssetMatcher
    },
    get editorAssetToolbar() {
      return refs.editorAssetToolbar
    },
    editorCtx: refs.editorCtx,
    get userImageUploader() {
      return refs.userImageUploader
    },
  })
}

/** 把引导闭包局部变量登记为槽袋访问器（getter 现取、setter 写回原变量）。 */
export function bindBootDepsVars(
  refs: BootDepsRefs,
  slots: Record<string, { get(): any; set?(value: any): void }>,
): void {
  for (const [name, slot] of Object.entries(slots)) {
    Object.defineProperty(refs, name, { get: slot.get, set: slot.set, enumerable: true, configurable: true })
  }
}
