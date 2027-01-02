// AUDIT 2027-01-02 监听器泄漏审计（137 处 addEventListener / 0 处 removeEventListener）
// 定性结论：137:0 属「DOM 整体替换豁免 + 显式回收兜底」，非真实泄漏。依据：
// 1) 元素级绑定（约 125 处）：宿主元素全部经 findElement（限定在 .editor-chrome-root 内，
//    见 lifecycle.ts:567-568）在 boot 时一次性 query 得到；宿主 DOM 由 EditorView.vue 模板
//    渲染，组件卸载时整体丢弃。bootEditor 仅由 EditorView.vue onMounted 经 bootController
//    调用，每次挂载前强制等待上一实例 teardown 链完成（boot-controller.ts），不存在同实例
//    重复绑定；旧实例的监听随旧 DOM 节点一并被 GC。
// 2) document/window 级绑定（约 12 处：1312-1313、1508-1510、4020、4037、4057、4208-4209、
//    4236、4345 等）：全部在 createLegacyScope('editor-home') 的 executeInLegacyScope 窗口内
//    注册（162 行），legacy-scope 临时接管 document/window 的 addEventListener 并逐条登记
//    释放函数（legacy-scope.ts:82-96），teardownEditor → scope.dispose() 时全部移除；
//    其中 5 个具名 handler（1312/1313/4020/4208/4209）另在 4532-4538 的 documentListeners
//    清单中双保险摘除。
// 3) 未用 AbortController（addEventListener 第三参 signal），回收依赖上述 scope/registry 机制。
// 4) 残余缺口（未修，仅记录）：window 级 pagehide/beforeunload（1508-1509）、resize（4236）
//    与 document 级 visibilitychange（1510）、input（4037）、change（4057）、click（4345）
//    不在 documentListeners 清单中，仅靠 legacy-scope 的 addEventListener 接管兜底 —— 该接管
//    在引导体同步执行期结束后即还原，若后续有代码在 boot 之后的异步阶段再向 document/window
//    注册监听则不会被回收（当前未发现此类调用点）。
import { createEditorFeatureBindings } from './editor-feature-bindings'
import { bindEditorDialogs } from './editor-dialogs'
import { createNavigationTransformInputBinder } from './navigation-transform-bindings'
import { DEFAULT_PERSPECTIVE_CORNERS } from '../metadata/editor-perspective-constants'
import { applyFlowLineStyle } from '../../shared/flow-line-model'
import {
  applyPercentageBarChange,
  percentageBarDefaults,
} from '../../shared/percentage-bar-model'

import { createComponentFromTemplate } from '../component-templates'
import {
  clone,
  newId,
  normalizedHexColor,
  rgbToHex,
  clampNumber,
} from '../editor'
// 3/6 位校验 + 非法回落黑（原 studio 副本不校验输入，非法值产 NaN 通道，已删）
import { savePopupModule } from '../popups/custom-popup-editor'
import {
  countComponentsOutsideCanvas,
  resizeDashboardDocument,
} from '../dashboard'
import {
  manualRelatedEntityConfig,
  relatedPopupContext,
} from '../../shared/related-entities'
import { dashboardFontChoices } from '../../shared/dashboard-fonts'
import { createDashboardFontSettings } from '../dashboard'
import { createDayNightEditor, loadDayNightMaterialThemes, startColorSelection } from '../day-night-editor'
import { appearanceItems, effectivePopupTheme } from '../../shared/day-night/appearance'
import { createUserImageUploader } from '../../shared/user-image-upload'
import type { UserImageUploadState } from '../../shared/user-image-upload'
import { prefetchRegistryComponentsIdle } from '../../renderer/registry/index'
import {
  deferHiddenEditorDialogs,
  installSettingsDialogBackdropGuard,
} from '../editor'
import { createEditorPickerElements } from '../picker'
import { createScriptActionsInspector, pickIndependentAction } from '../independent-action-editor'
import { gestureTarget, setGestureTarget, type ActionTarget } from '../../shared/independent-actions'

import { createEditorPickerQueries } from '@/studio/shared/picker/editor-picker-queries'
import { createEditorAssetMatcher } from '../picker'
import { createEditorPickerLifecycle } from '../picker'
import { createInteraction3dEditorPickers } from '../../bridge/editor-pickers'

import { createEditorAssetToolbar } from '../picker'
import { actionNeedsCurrentEntity } from '../../shared/action-rules'
import {
  findComponent,
  findComponentInItems,
  findComponentLocation,
} from '../component-tree'
import {
  applyCollectionLayerOrder,
  componentLabel as componentLabelImpl,
  nextTemplateInstanceName,
  syncSharedComponentReferenceOrder,
} from '../editor'

import {
  clonePageWithFreshIds,
  normalizedPopupClimateDeviceType,
  uniquePagePath,
} from '../editor'
import { createRecoveryWriter } from '../editor'
import {
  DEFAULT_BASE_LIGHTING,
  normalizeBaseLighting,
} from '../../authoring/loaders/normalization'
import { floorplanAutoDiagramExportResolution } from '../floorplan-auto-diagram-layout'

import { createEditorResources } from '@/studio/platform/editor-resources'
import { createLegacyScope } from '@/studio/platform/legacy-scope'
import { disposeInspectorState } from '../../bridge/editor-inspector-state'
import { runEditorTeardown } from './teardown'
import type { AssetManagementDeps } from '../assets/management'
import {
  bindAssetDialogWiring,
  bindCanvasMarquee,
  bindFloorplanAutoDiagramMessages,
  bindNavigationStyleWiring,
  bindScenePopupEditorBoot,
  bindWeatherInspectorToggles,
  createInspectorContexts,
} from './bindings'
import {
  resetStyleApplyBaselines,
} from '../shell/style-apply'

import { navigateInShell } from '@/studio/platform/shell-navigation'
import { schedulePoll } from '@/core/base/poll-scheduler'
import { patchEditorFacadeState, registerEditorCommandHandler, resetEditorFacade } from '@/studio/engine/facades'
import { setupEventLogWallInspector } from '../inspectors/widgets/event-log-wall'
import { setupPanelFrameInspector } from '../inspectors/widgets/panel-frame'

import { setupRelatedPopup } from '../popups/related-entities'

import { clientPointToCanvas, normalizeMarquee, pickComponentsInMarquee } from '../editor'
import { removeComponent } from '../editor'
import { createDateTimeWeatherLineChartInputTables } from '../metadata/input-tables'
import { createNavigationInputTables } from '../metadata/input-tables'

import { createEffectPreviewInputTables } from '../metadata/input-tables'
import { createExportSpliceTables } from '../metadata/input-tables'
import { attachLineChartInspectorInput } from '../bindings'
import { attachNavigationInspectorInput } from '../bindings'
import { attachFloorplanDiagramInspectorInput } from '../bindings'
import { attachPageshowDiagramPreviewRestore } from '../bindings'
import {
  bindBootDepsVars,
  createShellControlsDeps,
  createWorkspaceDocumentDeps,
  createComponentEditingDeps,
  createEntityLabelsDeps,
  createIconPickersDeps,
  createAssetPickerDeps,
  createPopupInspectorsDeps,
  createInspectorContextsDeps,
  createWorkspaceHistoryDeps,
  createLightingPanelDeps,
  createNavigationPreviewDeps,
  createStyleApplyDeps,
  createStyleDialogsDeps,
  createCopyBackupPickersDeps,
  createAssetManagementDeps,
  type BootDepsRefs,
} from './lifecycle-deps-factories'
import type { RecoverySaveAttempt } from '../editor'
import { createEditorContext } from '../canvas/editor-context'
import { DisposeRegistry } from '@/studio/platform/dispose-registry'

import { queryEditorElements } from '../canvas/elements'
import { bindFloorplanAutoDiagramControls } from '../canvas/floorplan-auto-diagram-bindings'
import { createBindingRepair } from '@/studio/platform/navigation/binding-repair'
import { weatherSceneStyle as weatherSceneStyleImpl } from '../../renderer/weather-forecast'
import { confirmAction } from '../../shared/ui'
import { deletePageWithConfirm as deletePageWithConfirmAction } from './page-actions'
/** 每次 bootEditor 创建一份实例级控制器：持有 dispose 与恢复快照状态，teardown 后不跨实例残留。 */
interface EditorInstanceController {
  dispose: () => void
  getRecoverySaveAttempts: () => RecoverySaveAttempt[]
  setRecoverySaveAttempts: (saveAttempts: RecoverySaveAttempt[]) => void
}
let activeEditorController: EditorInstanceController | null = null

/** 引导仪表盘编辑器（重复调用会先回收上一次）。 */
export function bootEditor(): void {
  teardownEditor()
  /** 未保存副本恢复用的「保存尝试」记录（revision + 文档指纹）：随本次编辑器实例创建与销毁。 */
  let recoverySaveAttempts: RecoverySaveAttempt[] = []
  const setRecoverySaveAttempts = (saveAttempts: RecoverySaveAttempt[]): void => {
    recoverySaveAttempts = Array.isArray(saveAttempts) ? saveAttempts : []
  }
  const scope = createLegacyScope('editor-home')
  /** 资产面板依赖袋的惰性缓存：`coverMotorButtonElement()` 等检查器重绘在依赖袋首次构造前就会触发，必须在绑定时已初始化。 */
  let assetManagementDepsCache: AssetManagementDeps | null = null
  let innerCleanup: (() => void) | undefined
  try {
  innerCleanup = scope.executeInLegacyScope(() => {
    const editorCtx = createEditorContext()
    const deletePageWithConfirm = (activePage: any) =>
      deletePageWithConfirmAction(activePage, { editorCtx, handleOperationError, projectSummary })

    // 依赖域绑定（原 355 条手写转发包装）：deps 容器构造一次，对外函数同形
  // 引导闭包局部变量 → 槽袋：拆出的 15 个 deps 工厂（lifecycle-deps-factories.ts）经 refs 现取现写，
  // 求值时机与原「闭包内直接引用」一致。bindingRepairInstance / assetManagementDepsCache 是惰性缓存 let，必须可写。
  const refs: BootDepsRefs = {}
  bindBootDepsVars(refs, {
    fn: { get: () => fn },
    homeElements: { get: () => homeElements },
    scenePopupEditor: { get: () => scenePopupEditor, set: (value: any) => { scenePopupEditor = value } },
    airConditionerInspectorContext: { get: () => airConditionerInspectorContext },
    colorPickerBoundInputById: { get: () => colorPickerBoundInputById },
    COMPONENT_DIALOG_DESIGN_HEIGHT: { get: () => COMPONENT_DIALOG_DESIGN_HEIGHT },
    COMPONENT_DIALOG_DESIGN_WIDTH: { get: () => COMPONENT_DIALOG_DESIGN_WIDTH },
    COMPONENT_DIALOG_SCALE_MULTIPLIER: { get: () => COMPONENT_DIALOG_SCALE_MULTIPLIER },
    EDITOR_DESIGN_WIDTH: { get: () => EDITOR_DESIGN_WIDTH },
    editorCtx: { get: () => editorCtx },
    editorHeaderElement: { get: () => editorHeaderElement },
    editorShellElement: { get: () => editorShellElement },
    iconButtonInspectorContext: { get: () => iconButtonInspectorContext },
    lineChartInspectorContext: { get: () => lineChartInspectorContext },
    navigationInspectorContext: { get: () => navigationInspectorContext },
    numberStepperDeps: { get: () => numberStepperDeps },
    requestJsonDeps: { get: () => requestJsonDeps },
    airConditionerPreviewStateByComponentId: { get: () => airConditionerPreviewStateByComponentId },
    customPopupEditorElement: { get: () => customPopupEditorElement },
    dashboardDisplayHintElement: { get: () => dashboardDisplayHintElement },
    dashboardDisplayLinkElement: { get: () => dashboardDisplayLinkElement },
    dashboardPreviewElement: { get: () => dashboardPreviewElement },
    historySeriesCacheById: { get: () => historySeriesCacheById },
    iconButtonEffectPreviewStateByComponentId: { get: () => iconButtonEffectPreviewStateByComponentId },
    iconButtonPreviewStateByComponentId: { get: () => iconButtonPreviewStateByComponentId },
    navigationPreviewStateByComponentId: { get: () => navigationPreviewStateByComponentId },
    runtimeStateCacheById: { get: () => runtimeStateCacheById },
    showDashboardPreviewButtonElement: { get: () => showDashboardPreviewButtonElement },
    showEditorPreviewButtonElement: { get: () => showEditorPreviewButtonElement },
    virtualEntityStateCacheById: { get: () => virtualEntityStateCacheById },
    effectIconLabelElementById: { get: () => effectIconLabelElementById },
    scrollPreviewLabelsByRow: { get: () => scrollPreviewLabelsByRow },
    effectIconLabelSelector: { get: () => effectIconLabelSelector },
    ENTITY_DOMAIN_LABELS: { get: () => ENTITY_DOMAIN_LABELS },
    helperEntityDomainSet: { get: () => helperEntityDomainSet },
    MAX_LIGHT_STATISTICS_ENTITIES: { get: () => MAX_LIGHT_STATISTICS_ENTITIES },
    customSelectsBySelectElement: { get: () => customSelectsBySelectElement },
    iconListStateByElement: { get: () => iconListStateByElement },
    pendingAssetProbeKeysSet: { get: () => pendingAssetProbeKeysSet },
    editorPickers: { get: () => editorPickers },
    floorplanAutoDiagramStateByComponentId: { get: () => floorplanAutoDiagramStateByComponentId },
    historyState: { get: () => historyState },
    iconButtonEffectLayerByComponentId: { get: () => iconButtonEffectLayerByComponentId },
    structureVolatileTypesSet: { get: () => structureVolatileTypesSet },
    syncEventLogWallInspector: { get: () => syncEventLogWallInspector },
    syncPanelFrameInspector: { get: () => syncPanelFrameInspector },
    bindingRepairInstance: { get: () => bindingRepairInstance, set: (value: any) => { bindingRepairInstance = value } },
    createBindingRepair: { get: () => createBindingRepair },
    requestJson: { get: () => requestJson },
    airConditionerBaselineByComponentId: { get: () => airConditionerBaselineByComponentId },
    iconButtonBaselineByComponentId: { get: () => iconButtonBaselineByComponentId },
    iconButtonEffectBaselineByComponentId: { get: () => iconButtonEffectBaselineByComponentId },
    lineChartBaselineByComponentId: { get: () => lineChartBaselineByComponentId },
    MAX_HISTORY_ENTRIES: { get: () => MAX_HISTORY_ENTRIES },
    navigationButtonSavedSettingsByComponentId: { get: () => navigationButtonSavedSettingsByComponentId },
    panelFrameBaselineByComponentId: { get: () => panelFrameBaselineByComponentId },
    RECOVERY_STORAGE_PREFIX: { get: () => RECOVERY_STORAGE_PREFIX },
    recoveryWriter: { get: () => recoveryWriter },
    recoverySaveAttempts: { get: () => recoverySaveAttempts, set: (value: any) => { recoverySaveAttempts = value } },
    setRecoverySaveAttempts: { get: () => setRecoverySaveAttempts },
    airflowSectionEventById: { get: () => airflowSectionEventById },
    iconEffectStateByInput: { get: () => iconEffectStateByInput },
    navigationColorPropertiesByElement: { get: () => navigationColorPropertiesByElement },
    navigationPropertyConfigsByElement: { get: () => navigationPropertyConfigsByElement },
    navigationToggleStateByElement: { get: () => navigationToggleStateByElement },
    navigationStyleApplyTargetDeps: { get: () => navigationStyleApplyTargetDeps },
    airConditionerLayerByComponentId: { get: () => airConditionerLayerByComponentId },
    createEditorEntityPickerOption: { get: () => createEditorEntityPickerOption },
    createEditorPickerCurrentEntity: { get: () => createEditorPickerCurrentEntity },
    createIconPickerClearOption: { get: () => createIconPickerClearOption },
    createIconPickerClearOptionState: { get: () => createIconPickerClearOptionState },
    createIconPickerOption: { get: () => createIconPickerOption },
    editorEntityMatches: { get: () => editorEntityMatches },
    editorPickerComponentTypeLabel: { get: () => editorPickerComponentTypeLabel },
    effectVariantUrlState: { get: () => effectVariantUrlState },
    ICON_PAGE_SIZE: { get: () => ICON_PAGE_SIZE },
    popupBeingRenamed: { get: () => popupBeingRenamed },
    entityPickerHintText: { get: () => entityPickerHintText },
    assetManagementDepsCache: { get: () => assetManagementDepsCache, set: (value: any) => { assetManagementDepsCache = value } },
    createEditorPickerCurrentAsset: { get: () => createEditorPickerCurrentAsset },
    editorAssetMatcher: { get: () => editorAssetMatcher },
    editorAssetToolbar: { get: () => editorAssetToolbar },
    userImageUploader: { get: () => userImageUploader },
  })
    const editorFeatureBindings = createEditorFeatureBindings({
      shellControlsDeps: () => createShellControlsDeps(refs),
      workspaceDocumentDeps: () => createWorkspaceDocumentDeps(refs),
      componentEditingDeps: () => createComponentEditingDeps(refs),
      entityLabelsDeps: () => createEntityLabelsDeps(refs),
      iconPickersDeps: () => createIconPickersDeps(refs),
      assetPickerDeps: () => createAssetPickerDeps(refs),
      popupInspectorsDeps: () => createPopupInspectorsDeps(refs),
      inspectorContextsDeps: () => createInspectorContextsDeps(refs),
      workspaceHistoryDeps: () => createWorkspaceHistoryDeps(refs),
      lightingPanelDeps: () => createLightingPanelDeps(refs),
      navigationPreviewDeps: () => createNavigationPreviewDeps(refs),
      styleApplyDeps: () => createStyleApplyDeps(refs),
      styleDialogsDeps: () => createStyleDialogsDeps(refs),
      copyBackupPickersDeps: () => createCopyBackupPickersDeps(refs),
      assetManagementDeps: () => createAssetManagementDeps(refs),
    })
    const shellControls = editorFeatureBindings.shellControls
    const {
      refreshEditorViewportFit,
      refreshComponentDialogScale,
      requestJson,
      formatLastSeen,
      setSettingsMessage,
      handleOperationError,
      closeProjectMenu,
      value,
      hidePopupActionsMenu,
      closeCustomSelect,
      selectableEntities,
      openEntityPicker,
      closeAllDropdownMenus,
      closeDropdownMenu,
      setWorkspaceHasProject,
      destroyDashboardPreview,
    } = shellControls
    const workspaceDocument = editorFeatureBindings.workspaceDocument
    const {
      setEditorMode,
      syncDefaultPageAction,
      resizeWorkspaceCanvas,
      ensureMarqueeOverlay,
      currentPage,
      groupSelectedComponents,
      ungroupComponent,
      openGroupRenameDialog,
      removedComponent,
      findReplaceableComponents,
      syncRendererSelection,
      clearComponentSelection,
      selectComponent,
      mutateDocument,
    } = workspaceDocument
    const componentEditing = editorFeatureBindings.componentEditing
    const {
      scaledSelectionPlacements,
      setComponentsRotation,
      setComponentsVisibility,
      closeComponentMenu,
      showCopySuccessDialog,
      handleCopySuccessConfirm,
      duplicateComponents,
      renderCopyComponentDialog,
      openCopyComponentDialog,
      deleteComponentIds,
      setComponentsLabelColor,
      renderComponentLists,
      setComponentScope,
      renderComponentTemplates,
      renderNavigationIconPreview,
    } = componentEditing
    const entityLabels = editorFeatureBindings.entityLabels
    const {
      describeEntityDomain,
      formatEntityLabel,
      formatEntityPrimaryName,
      formatEntitySummary,
      showLightStatisticsMessage,
      clearLightStatisticsSelection,
      renderLightStatisticsEntityOptions,
      addLightStatisticsEntity,
      effectIconName,
      removeLightStatisticsEntityAt,
      resolveEntityCatalog,
      registerOverflowScrollPreviewRow,
      resolveOverflowScrollPreviewContainer,
      findEnclosingScrollPreviewRow,
      stopOverflowScrollAnimation,
      setPickerButtonLabel,
    } = entityLabels
    const iconPickers = editorFeatureBindings.iconPickers
    const {
      closePickerMenu,
      closeOtherPickerMenus,
      resolveMdiIconUrl,
      renderNavigationIconButton,
      renderEntityIconButtonPreview,
      copyTextToClipboard,
      enhanceEntityCopyButtons,
      bindIconNameTooltipEvents,
      bindIconListInfiniteScroll,
      iconTooltipElementCount,
      iconTooltipElementFlag,
      iconTooltipElementStep,
      iconTooltipElementStore,
      iconTooltipElementBuffer,
      positionNavigationIconMenu,
      positionIbeIconMenu,
      positionIconButtonIconMenu,
      layoutTitleButtonIconMenu,
    } = iconPickers
    const assetPicker = editorFeatureBindings.assetPicker
    const {
      positionLightStatisticsIconMenu,
      positionLightStatisticsEntityMenu,
      resolveEntityPickerConfig,
      renderRelatedPopupEntityOptions,
      syncPopupEntityPickerButton,
      resolveAssetPreviewUrl,
      refreshImageAssetPickerPreview,
      resolveEffectAssetUrl,
      findAssetById,
      assetDisplayName,
      canDeleteAssetFolder,
      syncAssetFolderOptions,
      leftFolderName,
      measureAssetImageSize,
      applyAssetNaturalSize,
      positionImageAssetMenu,
      scheduleAssetPreview,
      hideAssetLargePreview,
    } = assetPicker
    const popupInspectors = editorFeatureBindings.popupInspectors
    const {
      renderImageAssetOptions,
      positionEffectAssetMenu,
      renderEffectAssetOptions,
      initActionPopupConfig,
      closePopupEntityMenus,
      syncPopupEntityButton,
      renderPopupEntityOptions,
      positionPopupEntityMenu,
      timeFitComponent,
      weatherProperties,
      fitWeatherComponentToDimensions,
      entitiesByEntityId,
      devicesByDeviceId,
      buildCustomPopupEditorContext,
      syncCustomPopupStage,
    } = popupInspectors
    const inspectorContexts = editorFeatureBindings.inspectorContexts
    const {
      coverMotorButtonElement,
      reloadAssetCatalog,
      pollAssetCatalogVersion,
      ensureEntitiesLoaded,
      renderCustomPopupSelector,
      syncPopupModuleClimateDeviceType,
      initialPopupId,
      renderPopupModuleEntityOptions,
      closePopupModuleEntityMenu,
    } = inspectorContexts
    const workspaceHistory = editorFeatureBindings.workspaceHistory
    const {
      collectPageComponentBounds,
      alignSelectedComponents,
      ensureEditorRenderer,
      renderEditorWorkspace,
      syncHistoryButtons,
      applyEditorCanvasZoom,
      selectAllPageComponents,
      discardRecoverySnapshot,
      persistRecoverySnapshot,
      writeError,
      refreshDirtyState,
      historyEntries,
      historyEntry,
      initialPagePath,
      projectSummary,
      saveDraft,
      entityLoadError,
      reuseTokenForNewUrl,
    } = workspaceHistory
    const lightingPanel = editorFeatureBindings.lightingPanel
    const {
      actionDraftDocument,
      targetPageCandidate,
      titleButtonIconOptionClickEvent,
      titleButtonIconDraftDocument,
      lightStatisticsIconCopyError,
      lightStatisticsEntityListClickEvent,
      imageEntityDraftDocument,
      openAssetPicker,
      assetIdToDelete,
      closeDeletePopupDialog,
      documentSource,
      triggerKey,
      findDiagramPreviewFrame,
      lightInputElement,
      cancelRemovesComponent,
      lightingPayload,
      lightFieldElement,
      openLightingPanel,
      lightInputNode,
      onFloorplanAutoLightingResetButtonClick,
      onFloorplanAutoLightingCloseButtonClick,
      applyLightingPanelDragMove,
    } = lightingPanel
    const navigationPreview = editorFeatureBindings.navigationPreview
    const {
      closeAutoDiagramDialog,
      settleAutoDiagramDialog,
      cancelRemoveDraftDocument,
      onWindowMessage,
      exportSpliceError,
      openImageAlignDialog,
      applyAirConditionerPreviewState,
      previewSyncEventName,
      onCoverSettingsKindClick,
      coverKindDraftDocument,
      navigationSavedPropertyKey,
      previewDateResize,
      previewWeatherComponentResize,
      applyNavigationPreviewState,
      syncNavigationPreviewFromElement,
      navigationPropertyNameFromElement,
      collectChangedLineChartStyleKeys,
    } = navigationPreview
    const styleApply = editorFeatureBindings.styleApply
    const {
      collectChangedAirConditionerStyleKeys,
      normalizeSensorKind,
      appliedStylePropertyKey,
      collectChangedPanelFrameStyleKeys,
      entryStateRecord,
      onImageAssetUploadButtonClick,
    } = styleApply
    const styleDialogs = editorFeatureBindings.styleDialogs
    const {
      collectPendingNavigationStyleKeys,
      openNavigationStyleApplyDialog,
      imageAssetClickEvent,
      openCameraStyleApplyDialog,
      openTitleButtonStyleApplyDialog,
      openIconButtonEffectStyleApplyDialog,
      openAirConditionerStyleApplyDialog,
      openIconButtonStyleApplyDialog,
      imageAssetMeasureError,
      onIconButtonEffectAssetFolderSelectChange,
      applyEffectAssetDimensionChange,
      applyCameraDimensionChange,
      applyLineChartDimensionChange,
      recoveredComponentId,
      onErrorDialogCloseButtonClick,
      onShowSharedComponentsButtonClick,
      onComponentTemplateDialogClick,
      renderCopyBackupDialog,
    } = styleDialogs
    const copyBackupPickers = editorFeatureBindings.copyBackupPickers
    const {
      loadNavigationIconOptions,
      syncComponentActionControls,
      previewModeForIcon,
      sharedReferenceId,
      nudgeDeltaX,
      onPopupListContextmenu,
      openEntityCopyBackupPicker,
      openLightStatisticsCopyBackupPicker,
      openPopupEntityCopyBackupPicker,
      onPopupModuleCancelButtonClick,
    } = copyBackupPickers
    // `createCopyBackupPickersDeps(refs)` 是声明在 5xxx 的函数声明（会被提升），但它读的这两个值是 const，不会提升：引导期第一次调用转发器（下面的 `previewModeForIcon(...)` / `sharedReferenceId(...)`）就发生在 5xxx 之前，所以要在这里先初始化，否则依赖袋求值时撞进 TDZ。
    const entityPickerHintText = '推荐去 HA 复制实体 ID，粘贴搜索。可精准选择。'
    const { deferUntilEntitiesLoaded: popupBeingRenamed }: any = createEditorPickerLifecycle({
      getEntitiesLoaded: () => editorCtx.isAreEntitiesLoaded,
      getEntityLoadPromise: () => editorCtx.entitiesLoadPromise,
      loadEntities: ensureEntitiesLoaded,
      reportError: handleOperationError,
    })
    const assetManagement = editorFeatureBindings.assetManagement
    const {
      onPopupModuleClimateDeviceTypeClick,
      selectAssetFolder,
      popupModuleTypeValue,
      requestDeleteUserAsset,
      requestDeleteAssetFolder,
      scaleDraftDocument,
    } = assetManagement
    // 独立动作检查器控制器在引导末尾创建；先以空实现占位，避免 deps spread 求值时撞进 TDZ。
    let syncScriptActionsInspectorImpl: ((owner: any) => void) | null = null
    // 全部绑定函数的合集：deps 工厂用 spread 一次性获得，不再为每个函数写一个「延迟读取」的 getter。
    const fn = {
      ...shellControls,
      ...workspaceDocument,
      ...componentEditing,
      ...entityLabels,
      ...iconPickers,
      ...assetPicker,
      ...popupInspectors,
      ...inspectorContexts,
      ...workspaceHistory,
      ...lightingPanel,
      ...navigationPreview,
      ...styleApply,
      ...styleDialogs,
      ...copyBackupPickers,
      ...assetManagement,
      syncScriptActionsInspector: (owner: any) => syncScriptActionsInspectorImpl?.(owner),
    }

    // 路由 fade 过渡期间户型页与编辑器会短暂共存；限定在本页根节点内查询，避免撞 id。
    const editorRootElement = document.querySelector('.editor-chrome-root') || document
    const findElement = (selectorState: any) => editorRootElement.querySelector(selectorState)
    // 拆分后 deps 工厂会用 ...homeElements 展开；先放稳定空对象，查询完成后原地填充。
    const homeElements: any = {}
    // 引导期注册的全局副作用句柄：卸载时必须显式释放（此前两个定时器与 body 级MutationObserver 都是「一次性注册、永不解绑」，切走编辑器后仍在后台唤醒主线程）。引导体自己创建的资源统一登记到托管实例：释放逻辑只有一份（editor-resources.ts），回收清单也从「散落的 let / 数组」变成这一个句柄。
    const editorResources = createEditorResources('editor-home')
    installSettingsDialogBackdropGuard()
    // 组件族不全量阻塞启动：当前文档所需族由 `PanelRenderer.setDocument` 精确加载，其余族按空闲逐族预取（首屏更轻、失败也会在首次插入时按需补载）。
    editorResources.track(prefetchRegistryComponentsIdle())
    const EDITOR_DESIGN_WIDTH = 1020,
      AUTO_DIAGRAM_LAYOUT_VERSION = 2,
      COMPONENT_DIALOG_DESIGN_WIDTH = 1920,
      COMPONENT_DIALOG_DESIGN_HEIGHT = 1080,
      COMPONENT_DIALOG_SCALE_MULTIPLIER = 1,
      editorHeaderElement = findElement('.editor-header'),
      editorShellElement = findElement('.editor-shell')
    refreshEditorViewportFit()
    refreshComponentDialogScale()
    Object.assign(homeElements, queryEditorElements(findElement))
    const {
      saveButtonElement,
      projectNewElement,
      projectSelectElement,
      projectActionsButtonElement,
      projectActionsMenuElement,
      projectFloorplanOpenElement,
      showPageEditorElement,
      showPopupEditorElement,
      pageNewElement,
      pageSelectElement,
      pageActionsButtonElement,
      pageActionsMenuElement,
      popupNewElement,
      popupSelectElement,
      popupListElement,
      popupActionsButtonElement,
      popupActionsMenuElement,
      showSharedComponentsElement,
      showPageComponentsElement,
      addComponentButtonElement,
      componentTemplateDialogElement,
      componentTemplateCloseElement,
      componentTemplateListElement,
      componentMenuElement,
      projectDialogElement,
      projectCloseElement,
      projectCancelElement,
      projectFormElement,
      projectSubmitElement,
      projectMessageElement,
      projectTemplateOptionsElement,
      projectPreviewDialogElement,
      projectPreviewPreviousElement,
      projectPreviewNextElement,
      projectPreviewCloseElement,
      projectCanvasWidthElement,
      projectCanvasHeightElement,
      projectAspectLockElement,
      projectContentLockElement,
      pageDialogElement,
      pageCloseElement,
      pageCancelElement,
      pageFormElement,
      pageSubmitElement,
      pageMessageElement,
      componentGroupRenameDialogElement,
      componentGroupRenameCloseElement,
      componentGroupRenameCancelElement,
      componentGroupRenameFormElement,
      componentGroupRenameMessageElement,
      editorCanvasElement,
      displayDeviceCountElement,
      deleteProjectDialogElement,
      deleteProjectCloseButtonElement,
      deleteProjectCancelButtonElement,
      deleteProjectFormElement,
      deleteProjectNameElement,
      deleteProjectMessageElement,
      copyComponentPageDialogElement,
      copyComponentPageCloseButtonElement,
      copyComponentPageCancelButtonElement,
      copyComponentPageFormElement,
      copyComponentPageScopeSelectElement,
      copyComponentPageProjectSelectElement,
      copyComponentPageTargetElement,
      copyComponentScaleOptionsElement,
      copyComponentPageMessageElement,
      copyComponentPageSubmitElement,
      copyComponentSuccessDialogElement,
      copyComponentSuccessStayElement,
      copyComponentSuccessGoElement,
      errorDialogCloseButtonElement,
      errorDialogCloseElement,
      errorDialogConfirmElement,
      recoveryDialogElement,
      recoveryMessageTitleElement,
      recoveryMessageDetailElement,
      recoveryDownloadElement,
      recoveryDiscardElement,
      recoveryRestoreElement,
      undoElement,
      redoElement,
      navigatorElement,
      imageInspectorElement,
      imageLabelElement,
      imageEntityButtonElement,
      imageEntityMenuElement,
      imageEntitySearchElement,
      imageEntityOptionsElement,
      imageAssetButtonElement,
      imageAssetMenuElement,
      imageAssetFolderSelectElement,
      imageAssetSearchInputElement,
      imageAssetOptionsElement,
      imageAssetUploadButtonElement,
      imageAssetUploadInputElement,
      pageBackgroundAssetButtonElement,
      globalColorPickerElement,
      globalColorPickerSvElement,
      globalColorPickerHueRangeInputElement,
      globalColorPickerHexTextInputElement,
      globalColorPickerCopyButtonElement,
      globalColorPickerPasteButtonElement,
      globalColorPickerRedInputElement,
      globalColorPickerGreenInputElement,
      globalColorPickerBlueInputElement,
      imageOpacityInputElement,
      imageLayoutOptionsElement,
      imageLeftInputElement,
      imageTopInputElement,
      imageScaleInputElement,
      imageRotationInputElement,
      floorplanAutoDiagramInspectorFormElement,
      floorplanAutoDiagramStatusElement,
      floorplanAutoDiagramOpenStudioButtonElement,
      floorplanAutoDiagramViewToggleButtonElement,
      floorplanAutoDiagramLabelTextInputElement,
      floorplanAutoDiagramFolderTextInputElement,
      floorplanAutoDiagramLayoutElement,
      floorplanAutoDiagramLeftInputElement,
      floorplanAutoDiagramTopInputElement,
      floorplanAutoDiagramWidthInputElement,
      floorplanAutoDiagramHeightInputElement,
      floorplanAutoDiagramScaleInputElement,
      floorplanAutoDiagramRotationInputElement,
      floorplanAutoDiagramFloorSelectElement,
      floorplanAutoDiagramCameraViewElement,
      floorplanAutoDiagramCameraModeElement,
      floorplanAutoDiagramFocalLengthInputElement,
      floorplanAutoDiagramRotateTopButtonElement,
      floorplanAutoDiagramOpenBaseLightingButtonElement,
      floorplanAutoDiagramBindingListElement,
      floorplanAutoLightingPanelElement,
      floorplanAutoLightingHandleElement,
      floorplanAutoLightingCloseButtonElement,
      floorplanAutoLightingResetButtonElement,
      floorplanAutoLightingSaveButtonElement,
      floorplanAutoLightingStatusElement,
      floorplanBaseLightElements,
      floorplanAutoDiagramDialogElement,
      floorplanAutoDiagramCloseButtonElement,
      floorplanAutoDiagramLaterButtonElement,
      floorplanAutoDiagramContinueElement,
      iconButtonEffectInspectorElement,
      ibeEntityButtonElement,
      ibeEntityMenuElement,
      ibePreviewStateElement,
      ibeLayerOptionsElement,
      ibeButtonVisibleElement,
      ibeEffectVisibleElement,
      ibeIconButtonElement,
      ibeIconCopyElement,
      ibeIconMenuElement,
      ibeIconSearchElement,
      ibeIconOptionsElement,
      ibeAssetButtonElement,
      ibeAssetMenuElement,
      ibeAssetFolderElement,
      ibeAssetSearchElement,
      ibeAssetOptionsElement,
      ibeAssetUploadElement,
      ibeAssetUploadInputElement,
      ibeEffectLayoutOptionsElement,
      ibeEffectAlignImageElement,
      effectImageAlignDialogElement,
      effectImageAlignCloseElement,
      effectImageAlignCancelElement,
      effectImageAlignConfirmElement,
      effectImageAlignOptionsElement,
      effectImageAlignMessageElement,
      ibeLeftElement,
      ibeTopElement,
      ibeWidthElement,
      ibeHeightElement,
      ibeScaleElement,
      ibeRotationElement,
      ibeApplyStyleElement,
      titleButtonInspectorElement,
      titleButtonEntityButtonElement,
      titleButtonEntityMenuElement,
      titleButtonMainVisibleElement,
      titleButtonSecondaryVisibleElement,
      titleButtonIconVisibleElement,
      titleButtonIconButtonElement,
      titleButtonIconCopyElement,
      titleButtonIconMenuElement,
      titleButtonIconSearchElement,
      titleButtonIconOptionsElement,
      titleButtonFrameVisibleElement,
      titleButtonMarkerVisibleElement,
      titleButtonScaleElement,
      titleButtonApplyStyleElement,
      lightStatisticsInspectorElement,
      lightStatisticsEntityButtonElement,
      lightStatisticsEntityMenuElement,
      lightStatisticsEntitySearchElement,
      lightStatisticsEntityOptionsElement,
      lightStatisticsEntityPendingElement,
      lightStatisticsEntityConfirmElement,
      lightStatisticsEntityListElement,
      lightStatisticsActionEntityButtonElement,
      lightStatisticsActionEntityMenuElement,
      lightStatisticsIconButtonElement,
      lightStatisticsIconCopyElement,
      lightStatisticsIconMenuElement,
      lightStatisticsIconSearchElement,
      lightStatisticsIconOptionsElement,
      lightStatisticsIconVisibleElement,
      lightStatisticsTitleVisibleElement,
      lightStatisticsCountVisibleElement,
      lightStatisticsScaleElement,
      iconButtonInspectorElement,
      presenceSensorKindElement,
      iconButtonEntityButtonElement,
      iconButtonEntityMenuElement,
      coverSettingsKindElement,
      coverSettingsDirectionElement,
      coverSettingsMotorDirectionElement,
      iconButtonPreviewStateElement,
      iconButtonIconButtonElement,
      iconButtonIconCopyElement,
      iconButtonIconMenuElement,
      iconButtonIconSearchElement,
      iconButtonIconOptionsElement,
      iconButtonIconColorElement,
      deviceButtonIconVisibleElement,
      deviceButtonIconOnColorElement,
      deviceButtonStatePrecisionElement,
      iconButtonIconOffOpacityElement,
      iconButtonIconOnOpacityElement,
      deviceButtonMainVisibleElement,
      deviceButtonSecondaryVisibleElement,
      iconButtonMainOffOpacityElement,
      iconButtonMainOnOpacityElement,
      iconButtonSecondaryOffOpacityElement,
      iconButtonSecondaryOnOpacityElement,
      iconButtonOnFillVisibleElement,
      iconButtonOnFillColorElement,
      iconButtonOnFillStrengthElement,
      iconButtonFrameVisibleElement,
      iconButtonFrameOffOpacityElement,
      iconButtonFrameOnOpacityElement,
      iconButtonSoftLightVisibleElement,
      iconButtonGlowVisibleElement,
      iconButtonScaleElement,
      iconButtonPreviewDetailsElement,
      iconButtonApplyStyleElement,
      doorWindowPerspectiveEditElement,
      doorWindowPerspectiveResetElement,
      doorWindowPerspectiveSaveElement,
      presenceHaloVisibleElement,
      presencePersonVisibleElement,
      airConditionerInspectorElement,
      airConditionerDeviceTypeElement,
      airConditionerEntityButtonElement,
      airConditionerEntityMenuElement,
      airConditionerPreviewStateElement,
      airConditionerLayerOptionsElement,
      airConditionerAirflowSectionElement,
      airConditionerIconVisibleElement,
      airConditionerMainVisibleElement,
      airConditionerSecondaryVisibleElement,
      airConditionerAirflowVisibleElement,
      airConditionerAirflowMotionElement,
      airConditionerScaleElement,
      airConditionerPreviewDetailsElement,
      airConditionerApplyStyleElement,
      vacuumMapInspectorElement,
      vacuumMapEntityButtonElement,
      vacuumMapEntityMenuElement,
      vacuumMapScaleElement,
      cameraInspectorElement,
      cameraEntityButtonElement,
      cameraEntityMenuElement,
      cameraScaleElement,
      cameraApplyStyleElement,
      timeInspectorElement,
      timeCalendarEnabledElement,
      timeHourFormatElement,
      timeSecondsElement,
      timeColorElement,
      timeFontSizeElement,
      timeFontWeightElement,
      timeLetterSpacingElement,
      timeOpacityElement,
      timeLeftElement,
      timeTopElement,
      timeScaleElement,
      timeRotationElement,
      dateInspectorElement,
      dateCalendarEnabledElement,
      dateWeekdayElement,
      dateLunarElement,
      dateLeftElement,
      dateTopElement,
      dateScaleElement,
      dateRotationElement,
      weatherInspectorElement,
      weatherEntityButtonElement,
      weatherEntityMenuElement,
      weatherIconVisibleElement,
      weatherTemperatureVisibleElement,
      weatherConditionVisibleElement,
      weatherHumidityVisibleElement,
      weatherForecastEnabledElement,
      weatherLeftElement,
      weatherTopElement,
      weatherScaleElement,
      weatherRotationElement,
      lineChartInspectorElement,
      eventLogWallInspectorElement,
      eventLogWallTypeElement,
      eventLogWallLabelElement,
      eventLogWallEnabledElement,
      eventLogWallTitleElement,
      eventLogWallTitleVisibleElement,
      eventLogWallTitleSizeElement,
      eventLogWallTitleColorElement,
      eventLogWallTitleAlignElement,
      eventLogWallMaxEntriesElement,
      eventLogWallDisplayDurationElement,
      eventLogWallWatchScopeElement,
      eventLogWallEntityIdsElement,
      eventLogWallFontSizeElement,
      eventLogWallRadiusElement,
      eventLogWallBgOpacityElement,
      eventLogWallBlurElement,
      eventLogWallClickModeElement,
      eventLogWallShowFooterElement,
      eventLogWallFooterTextElement,
      eventLogWallOnColorElement,
      eventLogWallOffColorElement,
      eventLogWallAttrColorElement,
      eventLogWallClimateColorElement,
      eventLogWallAlertColorElement,
      eventLogWallMutedColorElement,
      lineChartEntityButtonElement,
      lineChartEntityMenuElement,
      lineChartValueVisibleElement,
      lineChartThresholdModeSelectElement,
      lineChartThresholdInputs,
      lineChartLeftInputElement,
      lineChartTopInputElement,
      lineChartWidthInputElement,
      lineChartHeightInputElement,
      lineChartScaleInputElement,
      lineChartRotationInputElement,
      lineChartApplyStyleButtonElement,
      panelFrameInspectorFormElement,
      panelFrameTypeTextInputElement,
      panelFrameLabelTextInputElement,
      panelFrameMainVisibleButtonElement,
      panelFrameMainTextInputElement,
      panelFrameMainColorInputElement,
      panelFrameMainSizeInputElement,
      panelFrameMainWeightInputElement,
      panelFrameMainOpacityInputElement,
      panelFrameMainSpacingInputElement,
      panelFrameMainLeftInputElement,
      panelFrameMainTopInputElement,
      panelFrameSecondaryVisibleButtonElement,
      panelFrameSecondaryTextInputElement,
      panelFrameSecondaryColorInputElement,
      panelFrameSecondarySizeInputElement,
      panelFrameSecondaryWeightInputElement,
      panelFrameSecondaryOpacityInputElement,
      panelFrameSecondarySpacingInputElement,
      panelFrameSecondaryLeftInputElement,
      panelFrameSecondaryTopInputElement,
      panelFrameEdgeVisibleButtonElement,
      panelFrameEdgeColorInputElement,
      panelFrameEdgeWidthInputElement,
      panelFrameEdgeOpacityInputElement,
      panelFrameRadiusInputElement,
      panelFrameEdgeAngleInputElement,
      panelFrameGlowVisibleButtonElement,
      panelFrameGlowColorInputElement,
      panelFrameGlowStrengthInputElement,
      panelFrameGlowSizeInputElement,
      panelFrameGlowAngleInputElement,
      panelFrameLeftInputElement,
      panelFrameTopInputElement,
      panelFrameWidthInputElement,
      panelFrameHeightInputElement,
      panelFrameScaleInputElement,
      panelFrameRotationInputElement,
      panelFrameApplyStyleButtonElement,
      panelFrameApplyCountElement,
      navigationInspectorFormElement,
      sceneModeControlElement,
      navigationLabelTextInputElement,
      navigationLabelElement,
      navigationPreviewStateElement,
      navigationEntityButtonElement,
      navigationEntityMenuElement,
      navigationIconButtonElement,
      navigationIconCopyElement,
      navigationIconMenuElement,
      navigationIconSearchElement,
      navigationIconOptionsElement,
      navigationLeftElement,
      navigationTopElement,
      navigationWidthElement,
      navigationHeightElement,
      navigationScaleElement,
      navigationRotationElement,
      navigationApplyStyleElement,
      navigationStyleApplyDialogElement,
      navigationStyleApplyCloseElement,
      navigationStyleApplyPropertiesElement,
      navigationStyleApplyTargetsElement,
      navigationStyleApplyMessageElement,
      navigationStyleApplyCancelElement,
      navigationStyleApplyConfirmElement,
      popupNameDialogElement,
      popupNameFormElement,
      popupNameCloseElement,
      popupNameCancelElement,
      popupModuleDialogElement,
      popupModuleFormElement,
      popupModuleCloseElement,
      popupModuleCancelElement,
      popupModuleEntityButtonElement,
      popupModuleEntityMenuElement,
      popupModuleEntitySearchElement,
      popupModuleEntityOptionsElement,
      popupModuleClimateDeviceTypeElement,
    } = homeElements
    editorCtx.dashboardFontSettings = createDashboardFontSettings({
      root: findElement('#dashboard-font-settings'),
      getDocument: () => editorCtx.activeProject?.document,
      isVisible: () => editorCtx.editorMode !== 'popup',
      change: (role, value) =>
        mutateDocument((draft: any) => {
          draft.theme ||= {}
          draft.theme.fonts = { chinese: 'device', latin: 'device', ...draft.theme.fonts, [role]: value }
        }),
      api: (path, init) => requestJson(path, init),
      onError: handleOperationError,
      renderSelect: (select) => loadNavigationIconOptions(select),
    })
    const dashboardDisplayHintElement = findElement('#dashboard-display-hint'),
      dashboardDisplayLinkElement = findElement('#dashboard-display-link')
    const showEditorPreviewButtonElement = findElement('#show-editor-preview'),
      showDashboardPreviewButtonElement = findElement('#show-dashboard-preview'),
      dashboardPreviewElement = findElement('#dashboard-preview'),
      customPopupEditorElement = findElement('#custom-popup-editor')

    editorCtx.baseLightingSettings = normalizeBaseLighting(DEFAULT_BASE_LIGHTING)

    const historySeriesCacheById = new Map(),
      runtimeStateCacheById = new Map(),
      virtualEntityStateCacheById = new Map()
    editorCtx.lastComponentClick = { componentId: null as any, at: 0 }
    editorCtx.deviceNamesByDeviceId = new Map()
    editorCtx.writeQueuePromise = Promise.resolve()
    const pendingAssetProbeKeysSet = new Set()
    editorCtx.selectedComponentIdsSet = new Set<string>()
    const { syncEventLogWallInspector } = setupEventLogWallInspector({
      eventLogWallInspectorElement,
      eventLogWallTypeElement,
      eventLogWallLabelElement,
      eventLogWallEnabledElement,
      eventLogWallTitleElement,
      eventLogWallTitleVisibleElement,
      eventLogWallTitleSizeElement,
      eventLogWallTitleColorElement,
      eventLogWallTitleAlignElement,
      eventLogWallMaxEntriesElement,
      eventLogWallDisplayDurationElement,
      eventLogWallWatchScopeElement,
      eventLogWallEntityIdsElement,
      eventLogWallFontSizeElement,
      eventLogWallRadiusElement,
      eventLogWallBgOpacityElement,
      eventLogWallBlurElement,
      eventLogWallClickModeElement,
      eventLogWallFooterTextElement,
      eventLogWallShowFooterElement,
      eventLogWallOnColorElement,
      eventLogWallOffColorElement,
      eventLogWallAttrColorElement,
      eventLogWallClimateColorElement,
      eventLogWallAlertColorElement,
      eventLogWallMutedColorElement,
      getSelectedComponentId: () => editorCtx.selectedComponentId,
      getEditorRenderer: () => editorCtx.editorRenderer,
      mutateDocument,
      removedComponent,
    })
    const { syncPanelFrameInspector } = setupPanelFrameInspector({
      panelFrameInspectorFormElement,
      panelFrameTypeTextInputElement,
      panelFrameLabelTextInputElement,
      panelFrameMainVisibleButtonElement,
      panelFrameMainTextInputElement,
      panelFrameMainColorInputElement,
      panelFrameMainSizeInputElement,
      panelFrameMainWeightInputElement,
      panelFrameMainOpacityInputElement,
      panelFrameMainSpacingInputElement,
      panelFrameMainLeftInputElement,
      panelFrameMainTopInputElement,
      panelFrameSecondaryVisibleButtonElement,
      panelFrameSecondaryTextInputElement,
      panelFrameSecondaryColorInputElement,
      panelFrameSecondarySizeInputElement,
      panelFrameSecondaryWeightInputElement,
      panelFrameSecondaryOpacityInputElement,
      panelFrameSecondarySpacingInputElement,
      panelFrameSecondaryLeftInputElement,
      panelFrameSecondaryTopInputElement,
      panelFrameEdgeVisibleButtonElement,
      panelFrameEdgeColorInputElement,
      panelFrameEdgeWidthInputElement,
      panelFrameEdgeOpacityInputElement,
      panelFrameRadiusInputElement,
      panelFrameEdgeAngleInputElement,
      panelFrameGlowVisibleButtonElement,
      panelFrameGlowColorInputElement,
      panelFrameGlowStrengthInputElement,
      panelFrameGlowSizeInputElement,
      panelFrameGlowAngleInputElement,
      panelFrameLeftInputElement,
      panelFrameTopInputElement,
      panelFrameWidthInputElement,
      panelFrameHeightInputElement,
      panelFrameScaleInputElement,
      panelFrameRotationInputElement,
      panelFrameApplyStyleButtonElement,
      panelFrameApplyCountElement,
      getSelectedComponentId: () => editorCtx.selectedComponentId,
      getSelectedComponentIdsSet: () => editorCtx.selectedComponentIdsSet,
      getActiveProject: () => editorCtx.activeProject,
      getEditorRenderer: () => editorCtx.editorRenderer,
      removedComponent,
      mutateDocument,
      findReplaceableComponents,
      collectChangedPanelFrameStyleKeys,
      coverMotorButtonElement,
      setComponentsRotation,
    })
    const historyState = {
        undo: [] as any[],
        redo: [] as any[],
        busy: false,
      },
      MAX_HISTORY_ENTRIES = 50,
      RECOVERY_STORAGE_PREFIX = 'homeos:unsaved:'
    const navigationPreviewStateByComponentId = new Map(),
      iconButtonEffectPreviewStateByComponentId = new Map(),
      iconButtonPreviewStateByComponentId = new Map(),
      doorWindowPerspectiveEditIdsSet = new Set(),
      iconButtonEffectLayerByComponentId = new Map(),
      airConditionerPreviewStateByComponentId = new Map(),
      floorplanAutoDiagramStateByComponentId = new Map(),
      airConditionerLayerByComponentId = new Map(),
      navigationButtonSavedSettingsByComponentId = new Map(),
      panelFrameBaselineByComponentId = new Map(),
      lineChartBaselineByComponentId = new Map(),
      iconButtonEffectBaselineByComponentId = new Map(),
      iconButtonBaselineByComponentId = new Map(),
      airConditionerBaselineByComponentId = new Map(),
      customSelectsBySelectElement = new Map(),
      colorPickerBoundInputById = new Map(),
      enhancedNumberInputsSet = new WeakSet()
    const {
      iconButtonInspectorContext,
      navigationInspectorContext,
      lineChartInspectorContext,
      airConditionerInspectorContext,
    } = createInspectorContexts({
      ...homeElements,
      airConditionerLayerByComponentId,
      airConditionerPreviewStateByComponentId,
      appliedStylePropertyKey,
      collectChangedAirConditionerStyleKeys,
      collectChangedLineChartStyleKeys,
      collectPendingNavigationStyleKeys,
      doorWindowPerspectiveEditIdsSet,
      editorCtx,
      findReplaceableComponents,
      iconButtonPreviewStateByComponentId,
      loadNavigationIconOptions,
      navigationPreviewStateByComponentId,
      renderEntityIconButtonPreview,
      renderNavigationIconButton,
      syncComponentActionControls,
      syncPopupEntityPickerButton,
    })

    /** 认证跳转闩（原 `let authRedirectStarted`）：每实例一份，交给 `net/request-json` 读写。 */
    const authRedirectState = { started: false }
    const requestJsonDeps = () => ({ authRedirectState })
    /** 情景弹窗编辑器实例：只在打开时存在，关闭后置空。 */
    let scenePopupEditor: any = null
    /** 情景弹窗编辑器「预览弹窗」当前挂着的那张 dialog，用于关闭编辑器时一并收走。 */
    let scenePopupPreviewDialog: any = null
    /** 失效配置检查器：延迟创建，依赖 `requestJson` 的活绑定。 */
    let bindingRepairInstance: any = null
    /** 请求封装（P4 搬进 `net/request-json`）：超时 / 中止 / CSRF / 401-403 跳转。本身是 `async`，薄绑定只返回 Promise（不写 `async`，免得撞 `require-await`）。 */

    /** 数字步进器去重集合（P4 搬进 `controls/number-stepper`，按引用注入）。 */
    const numberStepperDeps = () => ({ enhancedNumberInputsSet })
    /** 检查器数字输入增强（P4 搬进 `controls/number-stepper`）：**保留原签名** —— 本函数在 6xxx 行被当作裸函数值交给外部 ctx（`formatLastSeen,`），多一个 `deps` 首参会把调用方的实参顶掉。 */
    const { workspaceResizeObserver } = bindCanvasMarquee({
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
    })
    setupRelatedPopup({
      get entities() {
        return editorCtx.entities
      },
      get devices() {
        return editorCtx.devices
      },
      getSelectedComponentId: () => editorCtx.selectedComponentId,
      removedComponent,
      mutateDocument,
      registerOverflowScrollPreviewRow,
      formatEntityLabel,
    })
    const helperEntityDomainSet = new Set([
        'input_boolean',
        'input_button',
        'input_datetime',
        'input_number',
        'input_select',
        'input_text',
        'counter',
        'timer',
        'schedule',
      ]),
      ENTITY_DOMAIN_LABELS = {
        alarm_control_panel: '安防',
        automation: '自动化',
        binary_sensor: '二元传感器',
        button: '按钮',
        calendar: '日历',
        camera: '摄像头',
        climate: '空调/浴霸',
        cover: '窗帘',
        device_tracker: '设备追踪',
        event: '事件',
        fan: '风扇',
        image: '图像',
        light: '灯光',
        lock: '门锁',
        media_player: '媒体播放器',
        number: '数值',
        person: '人员',
        remote: '遥控器',
        scene: '场景',
        script: '脚本',
        select: '选择器',
        sensor: '传感器',
        sun: '太阳',
        switch: '开关',
        text: '文本',
        update: '更新',
        vacuum: '扫地机',
        weather: '天气',
        zone: '区域',
      }
    const MAX_LIGHT_STATISTICS_ENTITIES = 500
    // 滚动预览动画的活动容器登记表：WeakMap 无法遍历，teardown 时靠它批量停掉仍活动的动画任务。
    const overflowScrollPreviewContainers = new Set<HTMLElement>()
    const stopAllOverflowScrollPreviews = () => {
      for (const hoverScrollContainer of overflowScrollPreviewContainers) stopOverflowScrollAnimation(hoverScrollContainer)
      overflowScrollPreviewContainers.clear()
    }
    const effectIconLabelElementById = new WeakMap(),
      scrollPreviewLabelsByRow = new WeakMap(),
      effectIconLabelSelector = '[data-overflow-scroll-preview], .inspector-picker-value, .inspector-entity-name-line'
    const onEditorPointerOverScrollPreview = (iconButtonIconName: PointerEvent) => {
      const hoverScrollContainer = resolveOverflowScrollPreviewContainer(iconButtonIconName.target),
        hoverScrollRow = findEnclosingScrollPreviewRow(hoverScrollContainer),
        iconButtonIconValueState =
          iconButtonIconName.relatedTarget instanceof Node && hoverScrollRow?.contains(iconButtonIconName.relatedTarget)
      if (!hoverScrollContainer || iconButtonIconValueState || effectIconLabelElementById.has(hoverScrollContainer)) return
      const iconButtonIconValue = Math.max(0, hoverScrollContainer.scrollWidth - hoverScrollContainer.clientWidth)
      if (iconButtonIconValue <= 2) return
      const iconButtonIconValueValue = {
        timer: null as any,
        frame: null as any,
      }
      effectIconLabelElementById.set(hoverScrollContainer, iconButtonIconValueValue);
      overflowScrollPreviewContainers.add(hoverScrollContainer);
      iconButtonIconValueValue.timer = window.setTimeout(() => {
          if (!hoverScrollContainer.isConnected) {
            stopOverflowScrollAnimation(hoverScrollContainer)
            return
          }
          hoverScrollContainer.classList.add('hover-scrolling')
          const now = performance.now(),
            iconButtonIconValueHandler = (iconButtonIconValueConfig: any) => {
              const iconButtonIconValueRef = (iconButtonIconValueConfig - now) * 0.04
              ;(hoverScrollContainer.scrollLeft = Math.min(iconButtonIconValue, iconButtonIconValueRef)),
                iconButtonIconValueRef < iconButtonIconValue &&
                  (iconButtonIconValueValue.frame = window.requestAnimationFrame(iconButtonIconValueHandler))
            }
          iconButtonIconValueValue.frame = window.requestAnimationFrame(iconButtonIconValueHandler)
        }, 350);
    }
    const onEditorPointerOutScrollPreview = (iconButtonIconValueEntry: PointerEvent) => {
      const leaveScrollContainer = resolveOverflowScrollPreviewContainer(iconButtonIconValueEntry.target),
        leaveScrollRow = findEnclosingScrollPreviewRow(leaveScrollContainer),
        iconButtonFollowsEntityState =
          iconButtonIconValueEntry.relatedTarget instanceof Node &&
          leaveScrollRow?.contains(iconButtonIconValueEntry.relatedTarget)
      !leaveScrollContainer || iconButtonFollowsEntityState || stopOverflowScrollAnimation(leaveScrollContainer)
    }
    document.addEventListener('pointerover', onEditorPointerOverScrollPreview)
    document.addEventListener('pointerout', onEditorPointerOutScrollPreview)
    enhanceEntityCopyButtons()
    const ICON_PAGE_SIZE = 160,
      iconListStateByElement = new WeakMap()
    bindIconListInfiniteScroll(navigationIconOptionsElement, () =>
      iconTooltipElementCount(navigationIconSearchElement.value, {
        append: true,
      }),
    )
    bindIconListInfiniteScroll(ibeIconOptionsElement, () =>
      iconTooltipElementFlag(ibeIconSearchElement.value, {
        append: true,
      }),
    )
    bindIconListInfiniteScroll(iconButtonIconOptionsElement, () =>
      iconTooltipElementStep(iconButtonIconSearchElement.value, {
        append: true,
      }),
    )
    bindIconListInfiniteScroll(titleButtonIconOptionsElement, () =>
      iconTooltipElementStore(titleButtonIconSearchElement.value, {
        append: true,
      }),
    )
    bindIconListInfiniteScroll(lightStatisticsIconOptionsElement, () =>
      iconTooltipElementBuffer(lightStatisticsIconSearchElement.value, {
        append: true,
      }),
    )
    const {
        createIconPickerClearOption: effectVariantUrlState,
        createIconPickerOption: createIconPickerClearOptionState,
        createEditorPickerCurrentIcon: createIconPickerClearOption,
        createEditorEntityPickerOption: createIconPickerOption,
        editorPickerClearAction: createEditorEntityPickerOption,
        createEditorPickerCurrentEntity: createEditorPickerCurrentEntity,
        createEditorPickerCurrentAsset: createEditorPickerCurrentAsset,
      } = createEditorPickerElements({
        entityKindLabel: describeEntityDomain,
        entityPickerPrimaryName: formatEntityLabel,
        entityPickerText: formatEntitySummary,
        enableEntityTextHoverScroll: registerOverflowScrollPreviewRow,
        assetDisplayName: assetDisplayName,
        assetPreviewUrl: resolveEffectAssetUrl,
        bindEditorIconNameTooltip: bindIconNameTooltipEvents,
        mdiIconUrl: resolveMdiIconUrl,
      }),
      { editorEntityMatches: editorEntityMatches, editorPickerComponentTypeLabel: editorPickerComponentTypeLabel } =
        createEditorPickerQueries({
          entityPickerConfig: resolveEntityPickerConfig,
          pickerEntitiesForComponentType: resolveEntityCatalog,
          entityPickerText: formatEntitySummary,
          entityDomain: renderNavigationIconPreview,
        }),
      editorPickers = createInteraction3dEditorPickers({
        getState: (stateEntityId) => editorCtx.editorRenderer?.states?.get(stateEntityId),
        openPicker: (pickerPayload) => renderCopyBackupDialog(pickerPayload),
        fetchIcons: (iconQuery, iconLimit, iconOffset) =>
          requestJson(
            '/icons?query=' + encodeURIComponent(iconQuery) + '&limit=' + iconLimit + '&offset=' + iconOffset,
          ),
        getEntities: () => editorCtx.entities,
        getCatalogSource: () => editorCtx.haSource || '',
        getPopupCatalog: () => ({
          entityMetadata: editorCtx.editorRenderer?.entityMetadata,
          deviceMetadata: editorCtx.editorRenderer?.deviceMetadata,
          entityTranslationSource: editorCtx.editorRenderer?.entityCatalogSource,
        }),
        ensureEntities: () =>
          editorCtx.isAreEntitiesLoaded ? Promise.resolve() : editorCtx.entitiesLoadPromise || ensureEntitiesLoaded(),
        entityPickerText: formatEntitySummary,
        entityPickerLabel: formatEntityPrimaryName,
        elements: {
          createEditorPickerCurrentIcon: createIconPickerClearOption,
          createIconPickerOption: createIconPickerClearOptionState,
          createEditorPickerCurrentEntity: createEditorPickerCurrentEntity,
          createEditorEntityPickerOption: createIconPickerOption,
          editorPickerClearAction: createEditorEntityPickerOption,
        },
      }),
      userImageUploader = createUserImageUploader({
        request: (uploadPath, uploadOptions) => requestJson(uploadPath, uploadOptions),
        onCatalogUpdated: () => reloadAssetCatalog({ refreshInspector: false }),
      }),
      editorAssetMatcher = createEditorAssetMatcher({
        getImageSource: () => editorCtx.imageAssetFolder,
        getImageFolder: () => editorCtx.imageAssetFolderState,
        getIbeSource: () => editorCtx.effectAssetFolder,
        getIbeFolder: () => editorCtx.effectAssetFolderState,
        getUserAssets: () => editorCtx.userAssets,
        getBuiltinAssets: () => editorCtx.userAssetsState,
      }),
      editorAssetToolbar = createEditorAssetToolbar({
        documentObject: document,
        getSource: (editorAssetToolbarState: any) =>
          editorAssetToolbarState === 'image' ? editorCtx.imageAssetFolder : editorCtx.effectAssetFolder,
        setSource: (editorAssetToolbarValue: any, folderKeyState: any) => {
          editorAssetToolbarValue === 'image'
            ? (editorCtx.imageAssetFolder = folderKeyState)
            : (editorCtx.effectAssetFolder = folderKeyState)
        },
        getFolder: (folderKeyValue: any) =>
          folderKeyValue === 'image' ? editorCtx.imageAssetFolderState : editorCtx.effectAssetFolderState,
        setFolder: (folderKey: any, nextFolderKey: any) => {
          folderKey === 'image'
            ? (editorCtx.imageAssetFolderState = nextFolderKey)
            : (editorCtx.effectAssetFolderState = nextFolderKey)
        },
        getAssets: (folderValue: any) => (folderValue === 'user' ? editorCtx.userAssets : editorCtx.userAssetsState),
        getUploadInput: (uploadSourceKey: any) =>
          uploadSourceKey === 'image' ? imageAssetUploadInputElement : ibeAssetUploadInputElement,
        canDeleteFolder: (deleteSourceKey: any, folderToDelete: any) =>
          canDeleteAssetFolder(deleteSourceKey, folderToDelete),
        onDeleteFolder: (removedSourceKey: any, removedFolderName: any) =>
          requestDeleteAssetFolder(removedSourceKey, removedFolderName),
        getUploaderState: () => userImageUploader.state,
        subscribeUploader: (uploadListener: (uploadState: UserImageUploadState) => void) =>
          userImageUploader.subscribe(uploadListener),
        retryUploadRefresh: () => userImageUploader.retryRefresh(),
      })
    editorCtx.dayNightEditor = createDayNightEditor({
      current: () => editorCtx.activeProject?.document,
      selection: () => (editorCtx.editorMode === 'popup' ? [] : [...editorCtx.selectedComponentIdsSet]),
      mutate: (mutator) => mutateDocument(mutator),
      preview: (phase) => {
        if (editorCtx.editorMode === 'popup') {
          const stage = customPopupEditorElement.querySelector('.custom-popup-stage') as HTMLElement | null
          if (stage)
            stage.dataset.runtimeDialogTheme = effectivePopupTheme(
              editorCtx.activeProject?.document,
              currentPage(),
              phase,
            )
          return
        }
        ;(editorCtx.editorRenderer || editorCtx.dashboardPreviewRenderer)?.previewDashboardPhase?.(phase)
      },
      images: () => editorCtx.userAssets || [],
      loadThemes: () => loadDayNightMaterialThemes(),
      upload: async (files) => {
        const result = await userImageUploader.upload(files, 'day-night')
        if (!result.uploadedAssetIds.length || userImageUploader.state.refreshFailed)
          throw new Error(result.errors[0] || userImageUploader.state.error || '请等待当前上传完成。')
        const assetId = result.uploadedAssetIds[0]
        return (editorCtx.userAssets || []).find((item: any) => item.assetId === assetId) || { assetId }
      },
      apply: (original, draft) =>
        mutateDocument(
          (next: any) => {
            if (original !== editorCtx.activeProject?.document) throw new Error('仪表盘已更新，请重新打开设置。')
            if (!draft) {
              if (next.dayNight) next.dayNight.enabled = false
              return
            }
            next.dayNight = draft.dayNight
            const copies = new Map(appearanceItems(draft).map(({ item }: any) => [item.id, item.properties]))
            for (const { item } of appearanceItems(next)) {
              const source = copies.get(item.id)
              if (!source) continue
              for (const key of ['alternateAppearance', 'alternateBackground', 'backgroundTone'])
                Object.hasOwn(source, key) && (item.properties[key] = source[key])
            }
          },
          pageSelectElement.value,
          { throwOnError: true },
        ),
    })
    editorCanvasElement.addEventListener('pointerdown', (event: PointerEvent) => {
      if (editorCtx.editorMode !== 'edit' || !editorCtx.editorRenderer?.dayNightRuntime) return
      const scope =
        editorCtx.componentScope === 'shared' && !editorCtx.activeGroupId && !currentPage()?.sharedComponentIds?.length
          ? 'page'
          : editorCtx.componentScope
      const components =
        scope === 'shared' ? editorCtx.activeProject?.document?.sharedComponents || [] : currentPage()?.components || []
      startColorSelection(event, editorCtx.editorRenderer, components, (ids) => {
        editorCtx.selectedComponentIdsSet = new Set(ids)
        editorCtx.selectedComponentId = ids[0] || null
        editorCtx.selectionAnchorComponentId = editorCtx.selectedComponentId
        setComponentScope(scope)
        syncRendererSelection()
        renderComponentLists()
        coverMotorButtonElement()
      })
    })
    const structureVolatileTypesSet = new Set()

    const recoveryWriter = createRecoveryWriter(persistRecoverySnapshot, {
      onWriteFailed: () =>
        setSettingsMessage(
          projectMessageElement,
          '本机恢复快照写入失败（浏览器存储已满或不可用），请立即手动保存，否则关闭页面会丢失未保存修改。',
          'error',
        ),
    })
    window.addEventListener('pagehide', recoveryWriter.flush)
    window.addEventListener('beforeunload', recoveryWriter.flush)
    document.addEventListener('visibilitychange', () => {
      document.hidden && recoveryWriter.flush()
    })
    /** 3D 配置入口 / 弹窗是否正开着。自动重载（HA 目录变化、撤销重做）时不要重置 2D 画布：否则会把正在编辑的3D 入口、楼层弹窗或借用中的预览一起关掉。 */
    // 保留空实现以维持上方授权门禁函数的调用契约（门禁逻辑本身不在此处）。
    projectNewElement.addEventListener('click', async () => {
      if (!documentSource())
        try {
          lightStatisticsIconCopyError('create')
        } catch (caughtErrorConfig: any) {
          handleOperationError(caughtErrorConfig)
        }
    });
    projectCloseElement.addEventListener('click', () => projectDialogElement.close());
    projectCancelElement.addEventListener('click', () => projectDialogElement.close());
    projectDialogElement.addEventListener('click', (onProjectDialogClick: any) => {
        onProjectDialogClick.target === projectDialogElement && projectDialogElement.close()
      });
    projectTemplateOptionsElement.addEventListener('click', (projectBackdropEvent: any) => {
        const deleteHaSubmitButtonElement = projectBackdropEvent.target.closest('[data-project-template-id]')
        if (!deleteHaSubmitButtonElement || editorCtx.projectDialogMode !== 'create') return
        const projectPreviewAction = projectBackdropEvent.target.closest('[data-project-preview-action]')?.dataset
          .projectPreviewAction
        if (projectPreviewAction) {
          projectBackdropEvent.stopPropagation(), titleButtonIconDraftDocument(deleteHaSubmitButtonElement)
          return
        }
        targetPageCandidate()
      });
    projectPreviewCloseElement.addEventListener('click', () => projectPreviewDialogElement.close());
    projectPreviewPreviousElement.addEventListener('click', () => {
        ;(editorCtx.lockedCanvasHeight -= 1), titleButtonIconOptionClickEvent()
      });
    projectPreviewNextElement.addEventListener('click', () => {
        ;(editorCtx.lockedCanvasHeight += 1), titleButtonIconOptionClickEvent()
      });
    projectPreviewDialogElement.addEventListener('click', (onProjectCanvasHeightInputInput: any) => {
        onProjectCanvasHeightInputInput.target === projectPreviewDialogElement && projectPreviewDialogElement.close()
      });
    projectPreviewDialogElement.addEventListener('keydown', (onProjectAspectLockButtonClick: any) => {
        onProjectAspectLockButtonClick.key === 'ArrowLeft' &&
          ((editorCtx.lockedCanvasHeight -= 1), titleButtonIconOptionClickEvent()),
          onProjectAspectLockButtonClick.key === 'ArrowRight' &&
            ((editorCtx.lockedCanvasHeight += 1), titleButtonIconOptionClickEvent())
      });
    projectCanvasWidthElement.addEventListener('input', () => {
        openAssetPicker('width'),
          editorCtx.resizeWarningResolveState ||
            ((editorCtx.isAspectLockedState = Number(projectCanvasWidthElement.value) || 2778),
            (editorCtx.isAspectLockedValue = Number(projectCanvasHeightElement.value) || 1940)),
          lightStatisticsEntityListClickEvent()
      });
    projectCanvasHeightElement.addEventListener('input', () => {
        openAssetPicker('height'),
          editorCtx.resizeWarningResolveState ||
            ((editorCtx.isAspectLockedState = Number(projectCanvasWidthElement.value) || 2778),
            (editorCtx.isAspectLockedValue = Number(projectCanvasHeightElement.value) || 1940)),
          lightStatisticsEntityListClickEvent()
      });
    projectAspectLockElement.addEventListener('click', () => {
        if (editorCtx.resizeWarningResolveState || !['create', 'resize'].includes(editorCtx.projectDialogMode)) return
        const inputWidthValue = Number(projectCanvasWidthElement.value),
          inputHeightValue = Number(projectCanvasHeightElement.value)
        if (
          !Number.isInteger(inputWidthValue) ||
          !Number.isInteger(inputHeightValue) ||
          inputWidthValue < 320 ||
          inputWidthValue > 7680 ||
          inputHeightValue < 240 ||
          inputHeightValue > 4320
        ) {
          setSettingsMessage(projectMessageElement, '请先输入有效的宽度和高度后再锁定比例。', 'error')
          return
        }
        ;(editorCtx.isAspectLocked = !editorCtx.isAspectLocked),
          editorCtx.isAspectLocked &&
            ((editorCtx.lockedCanvasWidthState = inputWidthValue), (editorCtx.lockedCanvasWidth = inputHeightValue)),
          setSettingsMessage(projectMessageElement, ''),
          imageEntityDraftDocument(false)
      });
    /* 分辨率警告已迁 confirmAction */
    projectFormElement.addEventListener('submit', async (projectSubmitEvent: any) => {
        projectSubmitEvent.preventDefault()
        const projectForm = new FormData(projectFormElement),
          projectNameInput = String(projectForm.get('name') || '').trim(),
          formCanvasWidth = Number(projectForm.get('canvasWidth')),
          formCanvasHeight = Number(projectForm.get('canvasHeight')),
          checked = editorCtx.projectDialogMode === 'resize' && projectContentLockElement.checked
        if (editorCtx.projectDialogMode === 'resize' && checked) {
          const currentCanvasWidth = Number(editorCtx.activeProject?.document?.canvas?.width || 2778),
            currentCanvasHeight = Number(editorCtx.activeProject?.document?.canvas?.height || 1940),
            outsideComponentCount =
              formCanvasWidth !== currentCanvasWidth || formCanvasHeight !== currentCanvasHeight
                ? countComponentsOutsideCanvas(
                    resizeDashboardDocument(editorCtx.activeProject.document, formCanvasWidth, formCanvasHeight, {
                      lockContent: true,
                    }),
                    formCanvasWidth,
                    formCanvasHeight,
                  )
                : 0
          if (
            outsideComponentCount > 0 &&
            !(await assetIdToDelete(outsideComponentCount, formCanvasWidth, formCanvasHeight))
          )
            return
        }
        ;(projectSubmitElement.disabled = true),
          setSettingsMessage(
            projectMessageElement,
            editorCtx.projectDialogMode === 'resize'
              ? '正在调整整个仪表盘…'
              : editorCtx.projectDialogMode === 'edit'
                ? '正在保存仪表盘名称…'
                : editorCtx.resizeWarningResolveState
                  ? '正在套用HomeOS整套模板…'
                  : '正在创建空白仪表盘…',
          )
        try {
          if (editorCtx.projectDialogMode === 'resize') {
            const resizedDocument = resizeDashboardDocument(
              editorCtx.activeProject.document,
              formCanvasWidth,
              formCanvasHeight,
              {
                lockContent: checked,
              },
            )
            if (((resizedDocument.name = projectNameInput), !(await projectSummary(resizedDocument)))) return
            projectDialogElement.close()
          } else {
            if (editorCtx.projectDialogMode === 'edit') {
              const renamedDocument = clone(editorCtx.activeProject.document)
              if (((renamedDocument.name = projectNameInput), !(await projectSummary(renamedDocument)))) return
              projectDialogElement.close()
            } else {
              const createProjectPayload = {
                name: projectNameInput,
                canvasWidth: formCanvasWidth,
                canvasHeight: formCanvasHeight,
              }
              const menuWasHidden = await requestJson('/projects', {
                method: 'POST',
                body: JSON.stringify(createProjectPayload),
              })
              projectDialogElement.close(), await initialPagePath(menuWasHidden.id)
            }
          }
        } catch (onProjectActionsMenuClick: any) {
          setSettingsMessage(projectMessageElement, onProjectActionsMenuClick.message, 'error')
        } finally {
          projectSubmitElement.disabled = false
        }
      });
    projectActionsButtonElement.addEventListener('click', () => {
        const projectActionsMenuWasHidden = projectActionsMenuElement.hidden
        closeCustomSelect(),
          closeProjectMenu(),
          value(),
          (projectActionsMenuElement.hidden = !projectActionsMenuWasHidden),
          projectActionsButtonElement.setAttribute('aria-expanded', String(projectActionsMenuWasHidden))
      });
    projectFloorplanOpenElement.addEventListener('click', () => {
        if (documentSource()) return
        const activeDocument = editorCtx.activeProject?.document
        const fonts = dashboardFontChoices(activeDocument)
        // 户型图里的名牌 / 标注随当前仪表盘字体走；未设置字体时不带参数。
        const fontQuery = activeDocument?.theme?.fonts
          ? '?' + new URLSearchParams({ fontChinese: fonts.chinese, fontLatin: fonts.latin })
          : ''
        navigateInShell('/3d-studio' + fontQuery)
      });
    projectActionsMenuElement.addEventListener('click', async (projectActionsClickEvent: any) => {
        const projectAction = projectActionsClickEvent.target.closest('[data-project-action]')?.dataset.projectAction
        if (!(!projectAction || !editorCtx.activeProject) && (closeProjectMenu(), !documentSource())) {
          if (projectAction === 'edit') {
            lightStatisticsIconCopyError('edit')
            return
          }
          if (projectAction === 'resize') {
            lightStatisticsIconCopyError('resize')
            return
          }
          if (projectAction === 'duplicate') {
            const sourceProjectName = editorCtx.activeProject.document.name,
              existingProjectNamesSet = new Set(
                editorCtx.projects.map((projectNameCandidate: any) => projectNameCandidate.name),
              )
            let copyName = sourceProjectName + ' 副本',
              copyIndex = 2
            for (; existingProjectNamesSet.has(copyName); ) copyName = sourceProjectName + ' 副本 ' + copyIndex++
            try {
              const duplicatedProject = await requestJson(
                '/projects/' + editorCtx.activeProject.projectId + '/duplicate',
                {
                  method: 'POST',
                  body: JSON.stringify({
                    name: copyName,
                  }),
                },
              )
              await initialPagePath(duplicatedProject.id)
            } catch (duplicateProjectError: any) {
              handleOperationError(duplicateProjectError)
            }
            return
          }
          if (projectAction === 'delete') {
            const projectToDelete = editorCtx.projects.find(
              (deleteProjectBackdropEvent: any) => deleteProjectBackdropEvent.id === editorCtx.activeProject.projectId,
            )
            if (!projectToDelete) return
            deleteProjectFormElement.reset(),
              (deleteProjectNameElement.textContent = '“' + projectToDelete.name + '”'),
              (deleteProjectDialogElement.dataset.projectId = projectToDelete.id),
              (deleteProjectDialogElement.dataset.projectName = projectToDelete.name),
              setSettingsMessage(deleteProjectMessageElement, ''),
              deleteProjectDialogElement.showModal()
          }
        }
      });
    deleteProjectCloseButtonElement.addEventListener('click', () => deleteProjectDialogElement.close());
    deleteProjectCancelButtonElement.addEventListener('click', () => deleteProjectDialogElement.close());
    deleteProjectDialogElement.addEventListener('click', (onDeleteProjectFormSubmit: any) => {
        onDeleteProjectFormSubmit.target === deleteProjectDialogElement && deleteProjectDialogElement.close()
      });
    deleteProjectFormElement.addEventListener('submit', async (deleteProjectSubmitEvent: any) => {
        deleteProjectSubmitEvent.preventDefault()
        const deleteProjectSubmitButton = deleteProjectFormElement.querySelector('button[type="submit"]'),
          deleteProjectConfirmText = String(new FormData(deleteProjectFormElement).get('confirmation') || ''),
          deletingProjectId = deleteProjectDialogElement.dataset.projectId,
          projectName = deleteProjectDialogElement.dataset.projectName
        if (deleteProjectConfirmText !== projectName) {
          setSettingsMessage(deleteProjectMessageElement, '请输入与项目名称完全一致的确认文字。', 'error')
          return
        }
        ;(deleteProjectSubmitButton.disabled = true),
          setSettingsMessage(deleteProjectMessageElement, '正在删除项目和草稿…')
        try {
          await requestJson('/projects/' + deletingProjectId, {
            method: 'DELETE',
            body: JSON.stringify({
              confirmation: deleteProjectConfirmText,
            }),
          }),
            discardRecoverySnapshot(deletingProjectId),
            deleteProjectDialogElement.close(),
            editorCtx.editorRenderer?.destroy(),
            (editorCtx.editorRenderer = null),
            (editorCtx.activeProject = null),
            clearComponentSelection(),
            await initialPagePath()
        } catch (pageBackdropEvent: any) {
          setSettingsMessage(deleteProjectMessageElement, pageBackdropEvent.message, 'error')
        } finally {
          deleteProjectSubmitButton.disabled = false
        }
      });
    pageNewElement.addEventListener('click', () => closeDeletePopupDialog('create'));
    pageCloseElement.addEventListener('click', () => pageDialogElement.close());
    pageCancelElement.addEventListener('click', () => pageDialogElement.close());
    pageDialogElement.addEventListener('click', (onPageFormSubmit: any) => {
        onPageFormSubmit.target === pageDialogElement && pageDialogElement.close()
      });
    pageFormElement.addEventListener('submit', async (pageSubmitEvent: any) => {
        pageSubmitEvent.preventDefault()
        const pageNameInput = String(new FormData(pageFormElement).get('name') || '').trim(),
          pageDraftDocument = clone(editorCtx.activeProject.document),
          pageSelectPath = pageSelectElement.value
        ;(pageSubmitElement.disabled = true),
          setSettingsMessage(
            pageMessageElement,
            editorCtx.pageDialogMode === 'rename' ? '正在保存页面名称…' : '正在创建页面…',
          )
        try {
          if (editorCtx.pageDialogMode === 'rename') {
            const renamedPage = pageDraftDocument.pages.find(
              (pageCandidate: any) => pageCandidate.path === pageSelectPath,
            )
            if (((renamedPage.name = pageNameInput), !(await projectSummary(pageDraftDocument, pageSelectPath)))) return
          } else {
            const newPageObject = {
                id: newId('page'),
                name: pageNameInput,
                path: uniquePagePath(editorCtx.activeProject?.document?.pages, pageNameInput),
                sharedComponentIds: pageDraftDocument.sharedComponents.map(
                  (bindDialogSection: any) => bindDialogSection.id,
                ),
                components: [] as any[],
              },
              insertIndex = Math.max(
                0,
                pageDraftDocument.pages.findIndex(
                  (onComponentGroupRenameDialogClick: any) => onComponentGroupRenameDialogClick.path === pageSelectPath,
                ),
              )
            if (
              (pageDraftDocument.pages.splice(insertIndex + 1, 0, newPageObject),
              !(await projectSummary(pageDraftDocument, newPageObject.path)))
            )
              return
          }
          pageDialogElement.close()
        } catch (groupRenameBackdropEvent: any) {
          setSettingsMessage(pageMessageElement, groupRenameBackdropEvent.message, 'error')
        } finally {
          pageSubmitElement.disabled = false
        }
      });
    componentGroupRenameCloseElement.addEventListener('click', () => componentGroupRenameDialogElement.close());
    componentGroupRenameCancelElement.addEventListener('click', () => componentGroupRenameDialogElement.close());
    componentGroupRenameDialogElement.addEventListener('click', (onComponentGroupRenameFormSubmit: any) => {
        onComponentGroupRenameFormSubmit.target === componentGroupRenameDialogElement &&
          componentGroupRenameDialogElement.close()
      });
    componentGroupRenameFormElement.addEventListener('submit', (groupRenameSubmitEvent: any) => {
        groupRenameSubmitEvent.preventDefault()
        const groupComponentId = componentGroupRenameDialogElement.dataset.groupId || '',
          renamedGroupComponent = findComponent(editorCtx.activeProject?.document, groupComponentId)?.component
        if (!renamedGroupComponent || renamedGroupComponent.type !== 'group') {
          componentGroupRenameDialogElement.close()
          return
        }
        const currentGroupLabel = componentLabelImpl(renamedGroupComponent),
          renamedGroupName = String(new FormData(componentGroupRenameFormElement).get('name') || '')
            .trim()
            .slice(0, 128)
        if (!renamedGroupName) {
          setSettingsMessage(componentGroupRenameMessageElement, '请输入组合名称。', 'error')
          return
        }
        if (renamedGroupName === currentGroupLabel) {
          componentGroupRenameDialogElement.close()
          return
        }
        mutateDocument((onPageActionsButtonClick: any) => {
          const pageMenuWasHidden = findComponent(onPageActionsButtonClick, groupComponentId)?.component
          pageMenuWasHidden?.type === 'group' &&
            (pageMenuWasHidden.properties = {
              ...(pageMenuWasHidden.properties || {}),
              label: renamedGroupName,
            })
        }),
          componentGroupRenameDialogElement.close()
      });
    pageActionsButtonElement.addEventListener('click', () => {
        const pageActionsMenuWasHidden = pageActionsMenuElement.hidden
        closeCustomSelect(),
          closeProjectMenu(),
          value(),
          (pageActionsMenuElement.hidden = !pageActionsMenuWasHidden),
          pageActionsButtonElement.setAttribute('aria-expanded', String(pageActionsMenuWasHidden))
      });
    pageActionsMenuElement.addEventListener('click', async (pageActionsClickEvent: any) => {
        const pageAction = pageActionsClickEvent.target.closest('[data-page-action]')?.dataset.pageAction,
          activePage = currentPage()
        if (!pageAction || !activePage || !editorCtx.activeProject) return
        if ((value(), pageAction === 'rename')) {
          closeDeletePopupDialog('rename')
          return
        }
        const pageActionDocument = clone(editorCtx.activeProject.document),
          pageIndex = pageActionDocument.pages.findIndex(
            (pageIndexCandidate: any) => pageIndexCandidate.path === activePage.path,
          )
        if (pageAction === 'default') {
          if (pageActionDocument.defaultPagePath === activePage.path) return
          pageActionDocument.defaultPagePath = activePage.path
          try {
            if (!(await projectSummary(pageActionDocument, activePage.path))) return
            await saveDraft()
          } catch (defaultPageError: any) {
            handleOperationError(defaultPageError)
          }
          return
        }
        if (pageAction === 'duplicate') {
          const duplicatedPage = clonePageWithFreshIds(activePage, activePage.name + ' 副本', editorCtx.activeProject.document.pages)
          pageActionDocument.pages.splice(pageIndex + 1, 0, duplicatedPage)
          try {
            await projectSummary(pageActionDocument, duplicatedPage.path)
          } catch (deletePageBackdropEvent: any) {
            handleOperationError(deletePageBackdropEvent)
          }
          return
        }
        if (pageAction === 'delete') await deletePageWithConfirm(activePage)
      });
    const dialogTables = bindEditorDialogs({
      componentMenuElement,
      editorCtx,
      handleOperationError,
      closeComponentMenu,
      duplicateComponents,
      groupSelectedComponents,
      ungroupComponent,
      openGroupRenameDialog,
      openCopyComponentDialog,
      setComponentsVisibility,
      deleteComponentIds,
      setComponentsLabelColor,
      copyComponentPageCloseButtonElement,
      copyComponentPageDialogElement,
      copyComponentPageCancelButtonElement,
      copyComponentSuccessStayElement,
      copyComponentSuccessDialogElement,
      copyComponentSuccessGoElement,
      handleCopySuccessConfirm,
      copyComponentPageScopeSelectElement,
      renderCopyComponentDialog,
      copyComponentPageProjectSelectElement,
      copyComponentPageFormElement,
      copyComponentPageTargetElement,
      copyComponentPageSubmitElement,
      setSettingsMessage,
      copyComponentPageMessageElement,
      copyComponentScaleOptionsElement,
      workspaceHistoryDeps: () => createWorkspaceHistoryDeps(refs),
      requestJson,
      showCopySuccessDialog,
      pageSelectElement,
      projectSummary,
      imageInspectorElement,
      iconButtonEffectInspectorElement,
      titleButtonInspectorElement,
      lightStatisticsInspectorElement,
      iconButtonInspectorElement,
      vacuumMapInspectorElement,
      cameraInspectorElement,
      airConditionerInspectorElement,
      timeInspectorElement,
      dateInspectorElement,
      weatherInspectorElement,
      lineChartInspectorElement,
      panelFrameInspectorFormElement,
      navigationInspectorFormElement,
      homeElements,
      historyEntries,
      refreshDirtyState,
      historyState,
      renderComponentLists,
      writeError,
      syncHistoryButtons,
      initActionPopupConfig,
      mutateDocument,
      entitiesByEntityId,
      devicesByDeviceId,
      removedComponent,
      ensureEditorRenderer,
      closePopupEntityMenus,
      renderPopupEntityOptions,
      positionPopupEntityMenu,
      syncPopupEntityButton,
      iconButtonPreviewDetailsElement,
      airConditionerPreviewDetailsElement,
      imageLayoutOptionsElement,
      imageOpacityInputElement,
      imageLeftInputElement,
      imageTopInputElement,
      imageScaleInputElement,
      imageRotationInputElement,
      imageLabelElement,
      coverMotorButtonElement,
    })

    const floorplanDiagramInputSet = new Set([
      floorplanAutoDiagramLeftInputElement,
      floorplanAutoDiagramTopInputElement,
      floorplanAutoDiagramWidthInputElement,
      floorplanAutoDiagramHeightInputElement,
      floorplanAutoDiagramScaleInputElement,
      floorplanAutoDiagramRotationInputElement,
    ])
    attachFloorplanDiagramInspectorInput({
      floorplanAutoDiagramInspectorFormElement,
      removedComponent,
      floorplanDiagramInputSet,
      get activeProject() {
        return editorCtx.activeProject
      },
      floorplanAutoDiagramLeftInputElement,
      get editorRenderer() {
        return editorCtx.editorRenderer
      },
      floorplanAutoDiagramTopInputElement,
      floorplanAutoDiagramWidthInputElement,
      floorplanAutoDiagramHeightInputElement,
      floorplanAutoDiagramScaleInputElement,
      floorplanAutoDiagramRotationInputElement,
      get selectedComponentId() {
        return editorCtx.selectedComponentId
      },
      floorplanAutoDiagramLabelTextInputElement,
      floorplanAutoDiagramFolderTextInputElement,
      coverMotorButtonElement,
      mutateDocument,
      setComponentsRotation,
      floorplanAutoDiagramLayoutElement,
    })

    attachPageshowDiagramPreviewRestore({
      cancelRemovesComponent,
      floorplanAutoDiagramCameraViewElement,
      get selectedComponentId() {
        return editorCtx.selectedComponentId
      },
      mutateDocument,
      findDiagramPreviewFrame,
      floorplanAutoDiagramFloorSelectElement,
      removedComponent,
      lightInputElement,
      floorplanAutoDiagramCameraModeElement,
      floorplanAutoDiagramFocalLengthInputElement,
      coverMotorButtonElement,
      floorplanAutoDiagramRotateTopButtonElement,
    })

    floorplanAutoDiagramOpenBaseLightingButtonElement.addEventListener('click', () => {
      onFloorplanAutoLightingCloseButtonClick(editorCtx.selectedComponentId)
    })
    for (const onFloorplanAutoLightingHandlePointermoveState of floorplanBaseLightElements)
      onFloorplanAutoLightingHandlePointermoveState.addEventListener('input', () => {
        floorplanAutoLightingPanelElement.hidden ||
          ((floorplanAutoLightingStatusElement.textContent = '修改已实时预览，保存后同步到全部3D入口。'),
          lightFieldElement('preview', lightInputNode()))
      })
    floorplanAutoLightingResetButtonElement.addEventListener('click', () => {
      openLightingPanel(DEFAULT_BASE_LIGHTING);
      floorplanAutoLightingStatusElement.textContent = '已预览默认光照，点击保存后生效。';
      lightFieldElement('reset');
    })
    floorplanAutoLightingSaveButtonElement.addEventListener('click', () => {
      ;floorplanAutoLightingStatusElement.textContent = '正在保存并同步…';
      floorplanAutoLightingPanelElement.setAttribute('aria-busy', 'true');
      lightFieldElement('save', lightInputNode());
    })
    floorplanAutoLightingCloseButtonElement.addEventListener('click', () => onFloorplanAutoLightingResetButtonClick())
    floorplanAutoLightingHandleElement.addEventListener(
      'pointerdown',
      (onFloorplanAutoLightingHandlePointermove: any) => {
        if (
          onFloorplanAutoLightingHandlePointermove.button !== 0 ||
          onFloorplanAutoLightingHandlePointermove.target.closest('button')
        )
          return
        const targetBoundsEntry = floorplanAutoLightingPanelElement.getBoundingClientRect()
        editorCtx.lightingPanelDragStateState = {
          pointerId: onFloorplanAutoLightingHandlePointermove.pointerId,
          startX: onFloorplanAutoLightingHandlePointermove.clientX,
          startY: onFloorplanAutoLightingHandlePointermove.clientY,
          startLeft: targetBoundsEntry.left,
          startTop: targetBoundsEntry.top,
          // 尺寸与「不越出视口」的上限只在按下时量一次：pointermove 里再读getBoundingClientRect 会因刚写过样式而强制同步布局。
          maxLeft: Math.max(8, window.innerWidth - targetBoundsEntry.width - 8),
          maxTop: Math.max(8, window.innerHeight - targetBoundsEntry.height - 8),
        }
        try {
          floorplanAutoLightingHandleElement.setPointerCapture(onFloorplanAutoLightingHandlePointermove.pointerId)
        } catch {
          /* 指针捕获：指针已失效（pointercancel / 元素已卸载）时规范要求抛错，忽略即可 */
        }
      },
    )
    floorplanAutoLightingHandleElement.addEventListener('pointermove', (lightingDragMoveEvent: any) => {
      if (
        !editorCtx.lightingPanelDragStateState ||
        lightingDragMoveEvent.pointerId !== editorCtx.lightingPanelDragStateState.pointerId
      )
        return
      lightingDragMoveEvent.preventDefault()
      // 只登记目标坐标；实际写样式在下一帧统一执行 —— pointermove 一帧可触发多次，每次都写样式+读布局会让拖拽跟随变卡（每次两趟布局）。
      editorCtx.lightingPanelDragPending = {
        x: clampNumber(
          editorCtx.lightingPanelDragStateState.startLeft +
            lightingDragMoveEvent.clientX -
            editorCtx.lightingPanelDragStateState.startX,
          8,
          editorCtx.lightingPanelDragStateState.maxLeft,
        ),
        y: clampNumber(
          editorCtx.lightingPanelDragStateState.startTop +
            lightingDragMoveEvent.clientY -
            editorCtx.lightingPanelDragStateState.startY,
          8,
          editorCtx.lightingPanelDragStateState.maxTop,
        ),
      }
      if (editorCtx.lightingPanelDragFrame !== null) return
      editorCtx.lightingPanelDragFrame = requestAnimationFrame(() => {
        editorCtx.lightingPanelDragFrame = null
        applyLightingPanelDragMove()
      })
    })
    const endLightingPanelDrag = (dragEndEvent: any) => {
      if (
        !editorCtx.lightingPanelDragStateState ||
        dragEndEvent.pointerId !== editorCtx.lightingPanelDragStateState.pointerId
      )
        return
      // 收尾：把还没落地的那一帧补上，否则松手位置与视觉位置会差一帧。
      if (editorCtx.lightingPanelDragFrame !== null) {
        cancelAnimationFrame(editorCtx.lightingPanelDragFrame)
        editorCtx.lightingPanelDragFrame = null
      }
      applyLightingPanelDragMove()
      editorCtx.lightingPanelDragPending = null
      editorCtx.lightingPanelDragStateState = null
    }
    floorplanAutoLightingHandleElement.addEventListener('pointerup', endLightingPanelDrag)
    floorplanAutoLightingHandleElement.addEventListener('pointercancel', endLightingPanelDrag)
    bindFloorplanAutoDiagramControls({
      openStudioButton: floorplanAutoDiagramOpenStudioButtonElement,
      viewToggleButton: floorplanAutoDiagramViewToggleButtonElement,
      closeButton: floorplanAutoDiagramCloseButtonElement,
      laterButton: floorplanAutoDiagramLaterButtonElement,
      dialog: floorplanAutoDiagramDialogElement,
      continueButton: floorplanAutoDiagramContinueElement,
      bindingList: floorplanAutoDiagramBindingListElement,
      status: floorplanAutoDiagramStatusElement,
      folderInput: floorplanAutoDiagramFolderTextInputElement,
      floorSelect: floorplanAutoDiagramFloorSelectElement,
      // 选中组件 / 画布必须惰性读取：事件触发时以「当前」选中项为准。
      selectedComponent: removedComponent,
      projectCanvas: () => editorCtx.activeProject?.document?.canvas || {},
      mutateDocument,
      findComponent,
      settleDialog: settleAutoDiagramDialog,
      closeDialog: closeAutoDiagramDialog,
      cancelRemoveDraftDocument,
      exportResolution: floorplanAutoDiagramExportResolution,
      projectId: () => String(editorCtx.activeProject?.projectId || ''),
    })
    bindFloorplanAutoDiagramMessages({
      AUTO_DIAGRAM_LAYOUT_VERSION,
      applyCollectionLayerOrder,
      clampNumber,
      clone,
      coverMotorButtonElement,
      createComponentFromTemplate,
      editorCtx,
      findComponent,
      findComponentLocation,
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
      newId,
      normalizeBaseLighting,
      onWindowMessage,
      openLightingPanel,
      pageSelectElement,
      removeComponent,
      renderComponentLists,
      syncSharedComponentReferenceOrder,
    })
    const { exportSpliceErrorById, iconEffectStateByInput, exportSpliceErrorSet } =
      createExportSpliceTables(homeElements)
    for (const onIconButtonEffectInspectorFormInputState of ['focusin', 'pointerdown'])
      iconButtonEffectInspectorElement.addEventListener(
        onIconButtonEffectInspectorFormInputState,
        (onIconButtonEffectInspectorFormInput: any) => exportSpliceError(onIconButtonEffectInspectorFormInput.target),
      )
    iconButtonEffectInspectorElement.addEventListener('input', (effectInputEvent: any) => {
      const inspectedEffectComponent = removedComponent()
      if (!inspectedEffectComponent || inspectedEffectComponent.type !== 'icon-button-effect') return
      exportSpliceError(effectInputEvent.target)
      const propertyConfig = exportSpliceErrorById.get(effectInputEvent.target)
      if (propertyConfig) {
        let numericValue =
          propertyConfig.type === 'boolean'
            ? effectInputEvent.target.checked
            : effectInputEvent.target.type === 'color'
              ? effectInputEvent.target.value
              : Number(effectInputEvent.target.value)
        if (propertyConfig.type !== 'boolean' && effectInputEvent.target.type !== 'color') {
          if (!Number.isFinite(numericValue)) return
          numericValue = clampNumber(numericValue, propertyConfig.min!, propertyConfig.max!) / (propertyConfig.divisor || 1)
        }
        editorCtx.editorRenderer?.previewComponentProperties(inspectedEffectComponent.id, {
          [propertyConfig.property]: numericValue,
        })
        return
      }
      if (!exportSpliceErrorSet.has(effectInputEvent.target) || !Number.isFinite(Number(effectInputEvent.target.value)))
        return
      const transformInputValue = Number(effectInputEvent.target.value),
        effectCanvasWidth = Number(editorCtx.activeProject.document.canvas.width || 2778),
        effectCanvasHeight = Number(editorCtx.activeProject.document.canvas.height || 1940),
        effectPositionWidth = Number(inspectedEffectComponent.position?.width || 100),
        effectPositionHeight = Number(inspectedEffectComponent.position?.height || 100)
      effectInputEvent.target === ibeLeftElement
        ? editorCtx.editorRenderer?.previewComponentTransform(inspectedEffectComponent.id, {
            x: (effectCanvasWidth * clampNumber(transformInputValue, 0, 100)) / 100 - effectPositionWidth / 2,
          })
        : effectInputEvent.target === ibeTopElement
          ? editorCtx.editorRenderer?.previewComponentTransform(inspectedEffectComponent.id, {
              y: (effectCanvasHeight * clampNumber(transformInputValue, 0, 100)) / 100 - effectPositionHeight / 2,
            })
          : effectInputEvent.target === ibeWidthElement
            ? editorCtx.editorRenderer?.previewComponentTransform(inspectedEffectComponent.id, {
                width: (effectCanvasWidth * clampNumber(transformInputValue, 0.1, 100)) / 100,
              })
            : effectInputEvent.target === ibeHeightElement
              ? editorCtx.editorRenderer?.previewComponentTransform(inspectedEffectComponent.id, {
                  height: (effectCanvasHeight * clampNumber(transformInputValue, 0.1, 100)) / 100,
                })
              : effectInputEvent.target === ibeScaleElement
                ? editorCtx.editorRenderer?.previewComponentTransform(inspectedEffectComponent.id, {
                    scale: clampNumber(transformInputValue, 1, 500) / 100,
                  })
                : effectInputEvent.target === ibeRotationElement &&
                  editorCtx.editorRenderer?.previewComponentTransform(inspectedEffectComponent.id, {
                    rotation: clampNumber(transformInputValue, -360, 360),
                  })
    })
    iconButtonEffectInspectorElement.addEventListener('change', (effectChangeEvent: any) => {
      const changedEffectInput = effectChangeEvent.target,
        changedPropertyConfig = exportSpliceErrorById.get(changedEffectInput)
      if (!changedPropertyConfig && !exportSpliceErrorSet.has(changedEffectInput)) return
      if (changedEffectInput.type === 'number' && !Number.isFinite(Number(changedEffectInput.value))) {
        coverMotorButtonElement()
        return
      }
      const effectComponentId = editorCtx.selectedComponentId
      mutateDocument((effectChangeDraftDocument: any) => {
        const effectComponentInDraft = findComponent(effectChangeDraftDocument, effectComponentId)?.component
        if (!effectComponentInDraft || effectComponentInDraft.type !== 'icon-button-effect') return
        if (
          ((effectComponentInDraft.properties = {
            ...(effectComponentInDraft.properties || {}),
          }),
          (effectComponentInDraft.position = {
            ...(effectComponentInDraft.position || {}),
          }),
          (effectComponentInDraft.style = {
            ...(effectComponentInDraft.style || {}),
          }),
          changedPropertyConfig)
        ) {
          effectComponentInDraft.properties[changedPropertyConfig.property] =
            changedPropertyConfig.type === 'boolean'
              ? changedEffectInput.checked
              : changedEffectInput.type === 'color'
                ? changedEffectInput.value
                : clampNumber(
                    Number(changedEffectInput.value),
                    changedPropertyConfig.min!,
                    changedPropertyConfig.max!,
                  ) / (changedPropertyConfig.divisor || 1)
          return
        }
        const effectDocCanvasWidth = Number(effectChangeDraftDocument.canvas.width || 2778),
          effectDocCanvasHeight = Number(effectChangeDraftDocument.canvas.height || 1940),
          effectNumericValue = Number(changedEffectInput.value)
        changedEffectInput === ibeLeftElement
          ? (effectComponentInDraft.position.x =
              (effectDocCanvasWidth * clampNumber(effectNumericValue, 0, 100)) / 100 -
              Number(effectComponentInDraft.position.width || 100) / 2)
          : changedEffectInput === ibeTopElement
            ? (effectComponentInDraft.position.y =
                (effectDocCanvasHeight * clampNumber(effectNumericValue, 0, 100)) / 100 -
                Number(effectComponentInDraft.position.height || 100) / 2)
            : changedEffectInput === ibeWidthElement
              ? (effectComponentInDraft.position.width =
                  (effectDocCanvasWidth * clampNumber(effectNumericValue, 0.1, 100)) / 100)
              : changedEffectInput === ibeHeightElement
                ? (effectComponentInDraft.position.height =
                    (effectDocCanvasHeight * clampNumber(effectNumericValue, 0.1, 100)) / 100)
                : changedEffectInput === ibeScaleElement
                  ? (effectComponentInDraft.style.scale = clampNumber(effectNumericValue, 1, 500) / 100)
                  : changedEffectInput === ibeRotationElement &&
                    setComponentsRotation(
                      effectChangeDraftDocument,
                      effectComponentId,
                      clampNumber(effectNumericValue, -360, 360),
                    )
      })
    })
    ibeEffectLayoutOptionsElement.addEventListener('click', (effectLayoutClickEvent: any) => {
      const effectLayoutOptionElementElement = effectLayoutClickEvent.target.closest('[data-ibe-layout]'),
        effectLayoutComponentId = editorCtx.selectedComponentId
      !effectLayoutOptionElementElement ||
        !effectLayoutComponentId ||
        mutateDocument((effectLayoutDraftDocument: any) => {
          const effectLayoutComponent = findComponent(effectLayoutDraftDocument, effectLayoutComponentId)?.component
          !effectLayoutComponent ||
            effectLayoutComponent.type !== 'icon-button-effect' ||
            (effectLayoutComponent.properties = {
              ...(effectLayoutComponent.properties || {}),
              effectLayoutMode: effectLayoutOptionElementElement.dataset.ibeLayout === 'fill' ? 'fill' : 'free',
            })
        })
    })
    ibeEffectAlignImageElement.addEventListener('click', openImageAlignDialog)
    effectImageAlignCloseElement.addEventListener('click', () => effectImageAlignDialogElement.close())
    effectImageAlignCancelElement.addEventListener('click', () => effectImageAlignDialogElement.close())
    effectImageAlignDialogElement.addEventListener('click', (onEffectImageAlignConfirmButtonClick: any) => {
      onEffectImageAlignConfirmButtonClick.target === effectImageAlignDialogElement &&
        effectImageAlignDialogElement.close()
    })
    effectImageAlignDialogElement.addEventListener('close', () => {
      editorCtx.imageAlignSourceComponentId = null
    })
    effectImageAlignConfirmElement.addEventListener('click', () => {
      const pendingAlignComponentId = effectImageAlignOptionsElement.querySelector(
          'input[name="effect-image-align-target"]:checked',
        )?.value,
        alignSourceComponentId = editorCtx.imageAlignSourceComponentId
      if (!alignSourceComponentId || !pendingAlignComponentId) {
        ;effectImageAlignMessageElement.textContent = '请选择一张本页面图片。';
        effectImageAlignMessageElement.hidden = false;
        return
      }
      effectImageAlignDialogElement.close();
      mutateDocument((alignDraftDocument: any) => {
          const alignComponent = findComponent(alignDraftDocument, alignSourceComponentId)?.component,
            currentAlignPage =
              alignDraftDocument.pages?.find(
                (alignPageCandidate: any) => alignPageCandidate.path === pageSelectElement.value,
              ) || alignDraftDocument.pages?.[0],
            referenceImageComponent = findComponentInItems(currentAlignPage?.components, pendingAlignComponentId)
          if (
            !alignComponent ||
            alignComponent.type !== 'icon-button-effect' ||
            !referenceImageComponent ||
            referenceImageComponent.type !== 'image'
          )
            return
          const alignCanvasWidth = Number(alignDraftDocument.canvas?.width || 2778),
            alignCanvasHeight = Number(alignDraftDocument.canvas?.height || 1940),
            referencePosition = referenceImageComponent.position || {},
            referenceWidth = Number(referencePosition.width || 100),
            referenceHeight = Number(referencePosition.height || 100),
            isReferenceIsFill = referenceImageComponent.properties?.layoutMode === 'fill'
          alignComponent.properties = {
            ...(alignComponent.properties || {}),
            effectReferenceImageId: referenceImageComponent.id,
            effectLayoutMode: isReferenceIsFill ? 'fill' : 'free',
            ...(isReferenceIsFill
              ? {}
              : {
                  effectLeft: ((Number(referencePosition.x || 0) + referenceWidth / 2) / alignCanvasWidth) * 100,
                  effectTop: ((Number(referencePosition.y || 0) + referenceHeight / 2) / alignCanvasHeight) * 100,
                  effectScale: clampNumber(Number(referenceImageComponent.style?.scale || 1), 0.01, 5),
                  effectRotation: Number(referencePosition.rotation || 0),
                }),
          }
        });
    })
    ibePreviewStateElement.addEventListener('click', (previewStateClickEvent: any) => {
      const previewStateOptionElement = previewStateClickEvent.target.closest('[data-ibe-preview]'),
        requestedPreviewState = editorCtx.selectedComponentId
      if (!previewStateOptionElement || !requestedPreviewState) return
      const ibePreview = ['on', 'off'].includes(previewStateOptionElement.dataset.ibePreview)
        ? previewStateOptionElement.dataset.ibePreview
        : 'auto'
      iconButtonEffectPreviewStateByComponentId.set(requestedPreviewState, ibePreview);
      editorCtx.editorRenderer?.setComponentPreviewState(requestedPreviewState, ibePreview);
      coverMotorButtonElement();
    })
    ibeLayerOptionsElement.addEventListener('click', (layerOptionsClickEvent: any) => {
      const effectLayerOptionElementElement = layerOptionsClickEvent.target.closest('[data-ibe-layer]'),
        layerComponentId = editorCtx.selectedComponentId
      if (!effectLayerOptionElementElement || !layerComponentId) return
      const requestedLayer = effectLayerOptionElementElement.dataset.ibeLayer === 'effect' ? 'effect' : 'button',
        layerPreviewStatus = requestedLayer === 'effect' ? 'on' : 'off'
      iconButtonEffectLayerByComponentId.set(layerComponentId, requestedLayer);
      iconButtonEffectPreviewStateByComponentId.set(layerComponentId, layerPreviewStatus);
      editorCtx.editorRenderer?.setComponentPreviewState(layerComponentId, layerPreviewStatus);
      editorCtx.editorRenderer?.setComponentSelectionLayer(layerComponentId, requestedLayer);
      closeOtherPickerMenus();
      coverMotorButtonElement();
    })
    ibeButtonVisibleElement.addEventListener('click', () => {
      const buttonVisibleComponentId = editorCtx.selectedComponentId
      buttonVisibleComponentId &&
        mutateDocument((buttonVisibleDraftDocument: any) => {
          const buttonVisibleComponent = findComponent(buttonVisibleDraftDocument, buttonVisibleComponentId)?.component
          !buttonVisibleComponent ||
            buttonVisibleComponent.type !== 'icon-button-effect' ||
            (buttonVisibleComponent.properties = {
              ...(buttonVisibleComponent.properties || {}),
              buttonVisible: buttonVisibleComponent.properties?.buttonVisible === false,
            })
        })
    })
    ibeEffectVisibleElement.addEventListener('click', () => {
      const effectVisibleComponentId = editorCtx.selectedComponentId
      effectVisibleComponentId &&
        mutateDocument((effectVisibleDraftDocument: any) => {
          const effectVisibleComponent = findComponent(effectVisibleDraftDocument, effectVisibleComponentId)?.component
          !effectVisibleComponent ||
            effectVisibleComponent.type !== 'icon-button-effect' ||
            (effectVisibleComponent.properties = {
              ...(effectVisibleComponent.properties || {}),
              effectVisible: effectVisibleComponent.properties?.effectVisible === false,
            })
        })
    })
    const {
      effectVisibleComponentById,
      titleButtonLayoutFieldByInput,
      previewStateByInputElementById,
      previewStateByInputElementByKey,
      previewStateByInputElement,
      effectVisibleComponentByIdByKey,
      previewStateByInputElementByName,
      previewComponentIdForIconById,
      cameraFrameStyleByInput,
      previewModeForIconById,
      vacuumMapLayoutFieldByInput,
      previewModeForIconByIdByKey,
    } = createEffectPreviewInputTables(homeElements)
    previewModeForIcon(
      titleButtonInspectorElement,
      'title-button',
      effectVisibleComponentById,
      titleButtonLayoutFieldByInput,
    )
    previewModeForIcon(
      lightStatisticsInspectorElement,
      'light-statistics',
      previewStateByInputElementById,
      previewStateByInputElementByKey,
    )
    previewModeForIcon(
      iconButtonInspectorElement,
      ['icon-button', 'device-button', 'presence-sensor'],
      previewStateByInputElement,
      effectVisibleComponentByIdByKey,
    )
    previewModeForIcon(
      airConditionerInspectorElement,
      'air-conditioner',
      previewStateByInputElementByName,
      previewComponentIdForIconById,
    )
    previewModeForIcon(vacuumMapInspectorElement, 'vacuum-map', previewModeForIconById, vacuumMapLayoutFieldByInput)
    previewModeForIcon(cameraInspectorElement, 'camera', cameraFrameStyleByInput, previewModeForIconByIdByKey)
    deviceButtonStatePrecisionElement.addEventListener('change', () => {
      const statePrecisionComponentIdState = editorCtx.selectedComponentId
      statePrecisionComponentIdState &&
        mutateDocument((onDoorWindowPerspectiveResetButtonClick: any) => {
          const statePrecisionComponentValue = findComponent(
            onDoorWindowPerspectiveResetButtonClick,
            statePrecisionComponentIdState,
          )?.component
          if (!statePrecisionComponentValue || statePrecisionComponentValue.type !== 'device-button') return
          const statePrecisionValueConfig = ['0', '1', '2', '3', '4'].includes(deviceButtonStatePrecisionElement.value)
            ? Number(deviceButtonStatePrecisionElement.value)
            : 'auto'
          statePrecisionComponentValue.properties = {
            ...(statePrecisionComponentValue.properties || {}),
            statePrecision: statePrecisionValueConfig,
          }
        })
    })
    presenceSensorKindElement.addEventListener('change', () => {
      const perspectiveResetComponentId = editorCtx.selectedComponentId
      perspectiveResetComponentId &&
        mutateDocument((perspectiveResetDraftDocument: any) => {
          const sensorKindComponentState = findComponent(
            perspectiveResetDraftDocument,
            perspectiveResetComponentId,
          )?.component
          if (!sensorKindComponentState || sensorKindComponentState.type !== 'presence-sensor') return
          const requestedSensorKindState = ['presence', 'door-window', 'water-leak', 'smoke', 'natural-gas'].includes(
            presenceSensorKindElement.value,
          )
            ? presenceSensorKindElement.value
            : 'presence'
          ;sensorKindComponentState.properties = {
            ...(sensorKindComponentState.properties || {}),
            sensorKind: requestedSensorKindState,
          };
          requestedSensorKindState !== 'door-window' &&
              (doorWindowPerspectiveEditIdsSet.delete(perspectiveResetComponentId),
              editorCtx.editorRenderer?.setComponentSelectionLayer(perspectiveResetComponentId, 'button'));
        })
    })
    doorWindowPerspectiveEditElement.addEventListener('click', () => {
      const createdInstanceEntry = removedComponent()
      !createdInstanceEntry ||
        createdInstanceEntry.type !== 'presence-sensor' ||
        createdInstanceEntry.properties?.sensorKind !== 'door-window' ||
        (doorWindowPerspectiveEditIdsSet.add(createdInstanceEntry.id),
        doorWindowPerspectiveEditElement.classList.add('active'),
        doorWindowPerspectiveEditElement.setAttribute('aria-pressed', 'true'),
        (doorWindowPerspectiveSaveElement.disabled = false),
        editorCtx.editorRenderer?.setComponentSelectionLayer(createdInstanceEntry.id, 'perspective'))
    })
    doorWindowPerspectiveSaveElement.addEventListener('click', () => {
      const createdInstanceRecord = removedComponent()
      !createdInstanceRecord ||
        createdInstanceRecord.type !== 'presence-sensor' ||
        createdInstanceRecord.properties?.sensorKind !== 'door-window' ||
        (doorWindowPerspectiveEditIdsSet.delete(createdInstanceRecord.id),
        doorWindowPerspectiveEditElement.classList.remove('active'),
        doorWindowPerspectiveEditElement.setAttribute('aria-pressed', 'false'),
        (doorWindowPerspectiveSaveElement.disabled = true),
        editorCtx.editorRenderer?.setComponentSelectionLayer(createdInstanceRecord.id, 'button'))
    })
    doorWindowPerspectiveResetElement.addEventListener('click', () => {
      const perspectiveResetComponent = editorCtx.selectedComponentId
      perspectiveResetComponent &&
        mutateDocument((onCameraFitOptionsClick: any) => {
          const perspectiveResetComponentState = findComponent(
            onCameraFitOptionsClick,
            perspectiveResetComponent,
          )?.component
          !perspectiveResetComponentState ||
            perspectiveResetComponentState.type !== 'presence-sensor' ||
            perspectiveResetComponentState.properties?.sensorKind !== 'door-window' ||
            (perspectiveResetComponentState.properties = {
              ...(perspectiveResetComponentState.properties || {}),
              perspectiveCorners: [...DEFAULT_PERSPECTIVE_CORNERS],
            })
        })
    })
    airConditionerPreviewStateElement.addEventListener('click', (acPreviewStateClickEvent: any) => {
      const acPreviewStateOptionElement = acPreviewStateClickEvent.target.closest('[data-air-conditioner-preview]')
      !acPreviewStateOptionElement ||
        !editorCtx.selectedComponentId ||
        (applyAirConditionerPreviewState(
          editorCtx.selectedComponentId,
          acPreviewStateOptionElement.dataset.airConditionerPreview,
        ),
        coverMotorButtonElement())
    })
    airConditionerDeviceTypeElement.addEventListener('click', (acDeviceTypeClickEvent: any) => {
      const acDeviceTypeOptionElement = acDeviceTypeClickEvent.target.closest('[data-air-conditioner-device-type]'),
        requestedAcDeviceType = editorCtx.selectedComponentId
      if (!acDeviceTypeOptionElement || !requestedAcDeviceType) return
      const airConditionerDeviceType = ['air-conditioner', 'bath-heater'].includes(
        acDeviceTypeOptionElement.dataset.airConditionerDeviceType,
      )
        ? acDeviceTypeOptionElement.dataset.airConditionerDeviceType
        : 'auto'
      mutateDocument((acDeviceTypeDraftDocument: any) => {
        const acDeviceTypeComponent = findComponent(acDeviceTypeDraftDocument, requestedAcDeviceType)?.component
        !acDeviceTypeComponent ||
          acDeviceTypeComponent.type !== 'air-conditioner' ||
          (acDeviceTypeComponent.properties = {
            ...(acDeviceTypeComponent.properties || {}),
            deviceType: airConditionerDeviceType,
          })
      })
    })
    airConditionerLayerOptionsElement.addEventListener('click', (acLayerClickEvent: any) => {
      const acLayerOptionElement = acLayerClickEvent.target.closest('[data-air-conditioner-layer]')
      if (!acLayerOptionElement || !editorCtx.selectedComponentId) return
      const requestedAcLayer = acLayerOptionElement.dataset.airConditionerLayer === 'airflow' ? 'airflow' : 'button'
      airConditionerLayerByComponentId.set(editorCtx.selectedComponentId, requestedAcLayer);
      applyAirConditionerPreviewState(editorCtx.selectedComponentId, requestedAcLayer === 'airflow' ? 'on' : 'off');
      editorCtx.editorRenderer?.setComponentSelectionLayer(editorCtx.selectedComponentId, requestedAcLayer);
      closeOtherPickerMenus();
      coverMotorButtonElement();
    })
    airConditionerAirflowVisibleElement.addEventListener('click', () => {
      const airflowVisibleComponentId = editorCtx.selectedComponentId
      airflowVisibleComponentId &&
        (applyAirConditionerPreviewState(airflowVisibleComponentId, 'on'),
        mutateDocument((airflowVisibleDraftDocument: any) => {
          const airflowVisibleComponent = findComponent(
            airflowVisibleDraftDocument,
            airflowVisibleComponentId,
          )?.component
          !airflowVisibleComponent ||
            airflowVisibleComponent.type !== 'air-conditioner' ||
            (airflowVisibleComponent.properties = {
              ...(airflowVisibleComponent.properties || {}),
              airflowVisible: airflowVisibleComponent.properties?.airflowVisible === false,
            })
        }))
    })
    for (const [visibilityPropertyKey, onVisibilityToggleClick] of [
      [airConditionerIconVisibleElement, 'iconVisible'],
      [airConditionerMainVisibleElement, 'mainTextVisible'],
      [airConditionerSecondaryVisibleElement, 'secondaryTextVisible'],
    ])
      visibilityPropertyKey.addEventListener('click', () => {
        const visibilityToggleComponentId = editorCtx.selectedComponentId
        visibilityToggleComponentId &&
          mutateDocument((acVisibilityDraftDocument: any) => {
            const acVisibilityComponent = findComponent(
              acVisibilityDraftDocument,
              visibilityToggleComponentId,
            )?.component
            !acVisibilityComponent ||
              acVisibilityComponent.type !== 'air-conditioner' ||
              (acVisibilityComponent.properties = {
                ...(acVisibilityComponent.properties || {}),
                [onVisibilityToggleClick]: acVisibilityComponent.properties?.[onVisibilityToggleClick] === false,
              })
          })
      })
    airConditionerAirflowMotionElement.addEventListener('click', (airflowMotionClickEvent: any) => {
      const airflowMotionOptionElement = airflowMotionClickEvent.target.closest('[data-airflow-motion]'),
        airflowMotionComponentId = editorCtx.selectedComponentId
      !airflowMotionOptionElement ||
        !airflowMotionComponentId ||
        (applyAirConditionerPreviewState(airflowMotionComponentId, 'on'),
        mutateDocument((airflowMotionDraftDocument: any) => {
          const airflowMotionComponent = findComponent(airflowMotionDraftDocument, airflowMotionComponentId)?.component
          !airflowMotionComponent ||
            airflowMotionComponent.type !== 'air-conditioner' ||
            (airflowMotionComponent.properties = {
              ...(airflowMotionComponent.properties || {}),
              airflowMotion: airflowMotionOptionElement.dataset.airflowMotion === 'static' ? 'static' : 'dynamic',
            })
        }))
    })
    for (const airflowSectionEventName of ['focusin', 'pointerdown', 'input'])
      airConditionerAirflowSectionElement.addEventListener(
        airflowSectionEventName,
        (onAirConditionerAirflowSection: any) => {
          previewStateByInputElementByName.has(onAirConditionerAirflowSection.target) &&
            removedComponent()?.type === 'air-conditioner' &&
            applyAirConditionerPreviewState(editorCtx.selectedComponentId, 'on')
        },
      )
    const airflowSectionEventById = new Map([
      [iconButtonIconOffOpacityElement, 'off'],
      [iconButtonMainOffOpacityElement, 'off'],
      [iconButtonSecondaryOffOpacityElement, 'off'],
      [iconButtonFrameOffOpacityElement, 'off'],
      [iconButtonOnFillVisibleElement, 'on'],
      [iconButtonIconOnOpacityElement, 'on'],
      [iconButtonMainOnOpacityElement, 'on'],
      [iconButtonSecondaryOnOpacityElement, 'on'],
      [iconButtonOnFillColorElement, 'on'],
      [iconButtonOnFillStrengthElement, 'on'],
      [iconButtonFrameOnOpacityElement, 'on'],
      [deviceButtonIconOnColorElement, 'on'],
    ])
    for (const previewSyncEventState of ['focusin', 'pointerdown', 'input'])
      iconButtonInspectorElement.addEventListener(previewSyncEventState, (onCoverSettingsDirectionClick: any) =>
        onCoverSettingsKindClick(onCoverSettingsDirectionClick.target),
      )
    coverSettingsKindElement.addEventListener('click', (coverDirectionClickEvent: any) => {
      const coverDirectionOptionElement = coverDirectionClickEvent.target.closest('[data-cover-kind]'),
        requestedCoverDirection = editorCtx.selectedComponentId
      if (!coverDirectionOptionElement || !requestedCoverDirection) return
      const declaredCoverKind = ['standard', 'dream', 'airer'].includes(coverDirectionOptionElement.dataset.coverKind)
        ? coverDirectionOptionElement.dataset.coverKind
        : 'auto'
      mutateDocument((coverDirectionDraftDocument: any) => {
        const coverDirectionComponent = findComponent(coverDirectionDraftDocument, requestedCoverDirection)?.component
        coverDirectionComponent &&
          String(coverDirectionComponent.bindings?.entity?.entityId || '').startsWith('cover.') &&
          (coverDirectionComponent.properties = {
            ...(coverDirectionComponent.properties || {}),
            coverKind: declaredCoverKind,
          })
      })
    })
    coverSettingsDirectionElement.addEventListener('click', (motorDirectionClickEvent: any) => {
      const motorDirectionOptionElement = motorDirectionClickEvent.target.closest('[data-cover-direction]'),
        motorDirectionComponentId = editorCtx.selectedComponentId
      if (!motorDirectionOptionElement || !motorDirectionComponentId) return
      const declaredCoverDirection = ['left', 'right'].includes(motorDirectionOptionElement.dataset.coverDirection)
        ? motorDirectionOptionElement.dataset.coverDirection
        : 'split'
      mutateDocument((coverDirectionDraftDocumentState: any) => {
        const requestedMotorDirection = findComponent(
          coverDirectionDraftDocumentState,
          motorDirectionComponentId,
        )?.component
        requestedMotorDirection &&
          String(requestedMotorDirection.bindings?.entity?.entityId || '').startsWith('cover.') &&
          (requestedMotorDirection.properties = {
            ...(requestedMotorDirection.properties || {}),
            coverDirection: declaredCoverDirection,
          })
      })
    })
    coverSettingsMotorDirectionElement.addEventListener('click', (motorDirectionDraftDocument: any) => {
      const motorDirectionOptionElementElement =
          motorDirectionDraftDocument.target.closest('[data-cover-motor-direction]'),
        motorDirectionComponent = editorCtx.selectedComponentId
      if (!motorDirectionOptionElementElement || !motorDirectionComponent) return
      const declaredCoverMotorDirection = ['normal', 'reversed'].includes(
        motorDirectionOptionElementElement.dataset.coverMotorDirection,
      )
        ? motorDirectionOptionElementElement.dataset.coverMotorDirection
        : 'auto'
      mutateDocument((onIconButtonInspectorFormFocusout: any) => {
        const motorDirectionComponentState = findComponent(
          onIconButtonInspectorFormFocusout,
          motorDirectionComponent,
        )?.component
        motorDirectionComponentState &&
          String(motorDirectionComponentState.bindings?.entity?.entityId || '').startsWith('cover.') &&
          (motorDirectionComponentState.properties = {
            ...(motorDirectionComponentState.properties || {}),
            coverMotorDirection: declaredCoverMotorDirection,
          })
      })
    })
    iconButtonInspectorElement.addEventListener('focusout', (previewFocusOutEvent: any) => {
      const focusOutComponent = removedComponent()
      ;(!airflowSectionEventById.has(previewFocusOutEvent.target) &&
        !(focusOutComponent?.type === 'device-button' && previewFocusOutEvent.target === iconButtonIconColorElement)) ||
        (previewFocusOutEvent.relatedTarget instanceof Node &&
          iconButtonPreviewStateElement.contains(previewFocusOutEvent.relatedTarget)) ||
        window.requestAnimationFrame(() => {
          if (editorCtx.activeColorInputElement === previewFocusOutEvent.target && !globalColorPickerElement.hidden)
            return
          airflowSectionEventById.get(document.activeElement) ||
          (removedComponent()?.type === 'device-button' && document.activeElement === iconButtonIconColorElement
            ? 'off'
            : null)
            ? onCoverSettingsKindClick(document.activeElement)
            : coverKindDraftDocument(previewFocusOutEvent.target)
        })
    })
    for (const [areComponentValuesEqual, firstComponentValue] of [
      [titleButtonMainVisibleElement, 'mainTextVisible'],
      [titleButtonSecondaryVisibleElement, 'secondaryTextVisible'],
      [titleButtonIconVisibleElement, 'iconVisible'],
      [titleButtonFrameVisibleElement, 'frameVisible'],
      [titleButtonMarkerVisibleElement, 'markerVisible'],
    ])
      areComponentValuesEqual.addEventListener('click', () => {
        const secondComponentValueState = editorCtx.selectedComponentId
        mutateDocument((secondComponentValue: any) => {
          const rememberNavigationStyleChangeState = findComponent(
            secondComponentValue,
            secondComponentValueState,
          )?.component
          !rememberNavigationStyleChangeState ||
            rememberNavigationStyleChangeState.type !== 'title-button' ||
            (rememberNavigationStyleChangeState.properties = {
              ...(rememberNavigationStyleChangeState.properties || {}),
              [firstComponentValue]: rememberNavigationStyleChangeState.properties?.[firstComponentValue] === false,
            })
        })
      })
    for (const [rememberNavigationStyleChange, navigationComponentId] of [
      [lightStatisticsIconVisibleElement, 'iconVisible'],
      [lightStatisticsTitleVisibleElement, 'titleVisible'],
      [lightStatisticsCountVisibleElement, 'countVisible'],
    ])
      rememberNavigationStyleChange.addEventListener('click', () => {
        const navigationPropertyKeyState = editorCtx.selectedComponentId
        navigationPropertyKeyState &&
          mutateDocument((navigationPropertyKey: any) => {
            const previousPropertyValueState = findComponent(
              navigationPropertyKey,
              navigationPropertyKeyState,
            )?.component
            !previousPropertyValueState ||
              previousPropertyValueState.type !== 'light-statistics' ||
              (previousPropertyValueState.properties = {
                ...(previousPropertyValueState.properties || {}),
                [navigationComponentId]: previousPropertyValueState.properties?.[navigationComponentId] === false,
              })
          })
      })
    for (const [previousPropertyValue, updatedPropertyValue] of [
      [deviceButtonIconVisibleElement, 'iconVisible'],
      [deviceButtonMainVisibleElement, 'mainTextVisible'],
      [deviceButtonSecondaryVisibleElement, 'secondaryTextVisible'],
      [iconButtonOnFillVisibleElement, 'onFillVisible'],
      [iconButtonFrameVisibleElement, 'frameVisible'],
      [iconButtonSoftLightVisibleElement, 'softLightVisible'],
      [iconButtonGlowVisibleElement, 'glowVisible'],
      [presenceHaloVisibleElement, 'haloVisible'],
      [presencePersonVisibleElement, 'personVisible'],
    ])
      previousPropertyValue.addEventListener('click', () => {
        const navigationSavedPropertyValues = editorCtx.selectedComponentId
        mutateDocument((pruneNavigationSavedSettings: any) => {
          const navigationSettingsComponentState = findComponent(
            pruneNavigationSavedSettings,
            navigationSavedPropertyValues,
          )?.component
          !navigationSettingsComponentState ||
            !['icon-button', 'device-button', 'presence-sensor'].includes(navigationSettingsComponentState.type) ||
            (updatedPropertyValue.endsWith('Visible') &&
              ['iconVisible', 'mainTextVisible', 'secondaryTextVisible'].includes(updatedPropertyValue) &&
              navigationSettingsComponentState.type !== 'device-button') ||
            (['haloVisible', 'personVisible'].includes(updatedPropertyValue) &&
              navigationSettingsComponentState.type !== 'presence-sensor') ||
            (navigationSettingsComponentState.properties = {
              ...(navigationSettingsComponentState.properties || {}),
              [updatedPropertyValue]: navigationSettingsComponentState.properties?.[updatedPropertyValue] === false,
            })
        })
      })
    iconButtonPreviewStateElement.addEventListener('click', (navigationSettingsComponent: any) => {
      const navigationSavedSettingsElement = navigationSettingsComponent.target.closest('[data-icon-button-preview]'),
        navigationSavedSettings = editorCtx.selectedComponentId
      if (!navigationSavedSettingsElement || !navigationSavedSettings) return
      const iconButtonPreview = ['on', 'off'].includes(navigationSavedSettingsElement.dataset.iconButtonPreview)
        ? navigationSavedSettingsElement.dataset.iconButtonPreview
        : 'auto'
      previewSyncEventName(navigationSavedSettings, iconButtonPreview)
    })
    const navigationSavedSettingById = new Map([[timeColorElement, 'color']]),
      navigationSavedPropertyKeyById = new Map([
        [
          timeFontSizeElement,
          {
            property: 'fontSize',
            minimum: 12,
            maximum: 500,
            divisor: 1,
            resizes: true,
          },
        ],
        [
          timeFontWeightElement,
          {
            property: 'fontWeight',
            minimum: 0,
            maximum: 1,
            divisor: 1,
            resizes: true,
          },
        ],
        [
          timeLetterSpacingElement,
          {
            property: 'letterSpacing',
            minimum: -20,
            maximum: 100,
            divisor: 1,
            resizes: true,
          },
        ],
        [
          timeOpacityElement,
          {
            property: 'opacity',
            minimum: 0,
            maximum: 100,
            divisor: 100,
            resizes: false,
          },
        ],
      ]),
      navigationSavedPropertyKeySet = new Set([timeLeftElement, timeTopElement, timeScaleElement, timeRotationElement])
    const bindTransformInspectorInput = createNavigationTransformInputBinder(editorCtx, removedComponent)
    bindTransformInspectorInput(
      timeInspectorElement,
      'time',
      navigationSavedSettingById,
      navigationSavedPropertyKeyById,
      navigationSavedPropertyKeySet,
      {
        left: timeLeftElement,
        top: timeTopElement,
        scale: timeScaleElement,
        rotation: timeRotationElement,
      },
      navigationSavedPropertyKey,
    )
    timeInspectorElement.addEventListener('change', (timeChangeEvent: any) => {
      const changedTimeInput = timeChangeEvent.target,
        timeChangeComponentId = editorCtx.selectedComponentId
      if (!timeChangeComponentId) return
      const timeColorKey = navigationSavedSettingById.get(changedTimeInput),
        timeChangeConfig = navigationSavedPropertyKeyById.get(changedTimeInput)
      if (!(!timeColorKey && !timeChangeConfig && !navigationSavedPropertyKeySet.has(changedTimeInput))) {
        if (
          (timeChangeConfig || navigationSavedPropertyKeySet.has(changedTimeInput)) &&
          (String(changedTimeInput.value).trim() === '' || !Number.isFinite(Number(changedTimeInput.value)))
        ) {
          coverMotorButtonElement()
          return
        }
        mutateDocument((timeChangeDraftDocument: any) => {
          const timeChangeComponent = findComponent(timeChangeDraftDocument, timeChangeComponentId)?.component
          if (!timeChangeComponent || timeChangeComponent.type !== 'time') return
          ;timeChangeComponent.properties = {
            ...(timeChangeComponent.properties || {}),
          };
          timeChangeComponent.position = {
              ...(timeChangeComponent.position || {}),
            };
          timeChangeComponent.style = {
              ...(timeChangeComponent.style || {}),
            };
          const timeDocCanvasWidth = Number(timeChangeDraftDocument.canvas.width || 2778),
            timeDocCanvasHeight = Number(timeChangeDraftDocument.canvas.height || 1940),
            timeChangeValue = Number(changedTimeInput.value)
          timeColorKey
            ? (timeChangeComponent.properties[timeColorKey] = changedTimeInput.value)
            : timeChangeConfig
              ? ((timeChangeComponent.properties[timeChangeConfig.property] =
                  clampNumber(timeChangeValue, timeChangeConfig.minimum, timeChangeConfig.maximum) /
                  timeChangeConfig.divisor),
                timeChangeConfig.resizes && timeFitComponent(timeChangeComponent, timeChangeComponent.properties))
              : changedTimeInput === timeLeftElement
                ? (timeChangeComponent.position.x =
                    (timeDocCanvasWidth * clampNumber(timeChangeValue, 0, 100)) / 100 -
                    Number(timeChangeComponent.position.width || 100) / 2)
                : changedTimeInput === timeTopElement
                  ? (timeChangeComponent.position.y =
                      (timeDocCanvasHeight * clampNumber(timeChangeValue, 0, 100)) / 100 -
                      Number(timeChangeComponent.position.height || 100) / 2)
                  : changedTimeInput === timeScaleElement
                    ? (timeChangeComponent.style.scale = clampNumber(timeChangeValue, 1, 500) / 100)
                    : changedTimeInput === timeRotationElement &&
                      setComponentsRotation(
                        timeChangeDraftDocument,
                        timeChangeComponentId,
                        clampNumber(timeChangeValue, -360, 360),
                      )
        })
      }
    })
    for (const [timeCalendarTarget, timeCalendarType] of [
      [timeCalendarEnabledElement, 'time'],
      [dateCalendarEnabledElement, 'date'],
    ] as const) {
      timeCalendarTarget?.addEventListener('click', (calendarEvent: any) => {
        const calendarButton = calendarEvent.target.closest(`[data-${timeCalendarType}-calendar-enabled]`),
          calendarComponentId = editorCtx.selectedComponentId
        if (!calendarButton || !calendarComponentId) return
        const calendarEnabled = calendarButton.dataset[`${timeCalendarType}CalendarEnabled`] === 'on'
        mutateDocument((calendarDraftDocument: any) => {
          const calendarComponent = findComponent(calendarDraftDocument, calendarComponentId)?.component
          if (!calendarComponent || calendarComponent.type !== timeCalendarType) return
          calendarComponent.properties = { ...(calendarComponent.properties || {}), calendarEnabled }
        })
      })
    }
    for (const onTimeToggleClick of [timeHourFormatElement, timeSecondsElement])
      onTimeToggleClick.addEventListener('click', (timeToggleClickEvent: any) => {
        const timeToggleComponentId = editorCtx.selectedComponentId,
          hourFormatOptionElement = timeToggleClickEvent.target.closest('[data-time-hour-format]'),
          secondsOptionElement = timeToggleClickEvent.target.closest('[data-time-seconds]')
        !timeToggleComponentId ||
          (!hourFormatOptionElement && !secondsOptionElement) ||
          mutateDocument((timeToggleDraftDocument: any) => {
            const timeToggleComponent = findComponent(timeToggleDraftDocument, timeToggleComponentId)?.component
            !timeToggleComponent ||
              timeToggleComponent.type !== 'time' ||
              ((timeToggleComponent.properties = {
                ...(timeToggleComponent.properties || {}),
              }),
              hourFormatOptionElement &&
                (timeToggleComponent.properties.hour12 = hourFormatOptionElement.dataset.timeHourFormat === '12'),
              secondsOptionElement &&
                (timeToggleComponent.properties.showSeconds = secondsOptionElement.dataset.timeSeconds === 'on'),
              timeFitComponent(timeToggleComponent, timeToggleComponent.properties))
          })
      })
    const {
      dateColorPropertyByElement,
      datePropertyConfigsByElement,
      dateTransformInputSet,
      weatherColorPropertiesByElement,
      weatherPropertyConfigsByElement,
      weatherTransformInputSet,
      lineChartColorPropertiesByElement,
      lineChartPropertyConfigsByElement,
      lineChartTransformInputSet,
    } = createDateTimeWeatherLineChartInputTables(homeElements)
    bindTransformInspectorInput(
      dateInspectorElement,
      'date',
      dateColorPropertyByElement,
      datePropertyConfigsByElement,
      dateTransformInputSet,
      {
        left: dateLeftElement,
        top: dateTopElement,
        scale: dateScaleElement,
        rotation: dateRotationElement,
      },
      previewDateResize,
    )
    dateInspectorElement.addEventListener('change', (dateChangeEvent: any) => {
      const dateChangeInputElement = dateChangeEvent.target,
        dateChangeComponentId = editorCtx.selectedComponentId
      if (!dateChangeComponentId) return
      const dateChangeColorProperty = dateColorPropertyByElement.get(dateChangeInputElement),
        dateChangePropertyConfig = datePropertyConfigsByElement.get(dateChangeInputElement)
      if (
        !(!dateChangeColorProperty && !dateChangePropertyConfig && !dateTransformInputSet.has(dateChangeInputElement))
      ) {
        if (
          (dateChangePropertyConfig || dateTransformInputSet.has(dateChangeInputElement)) &&
          (String(dateChangeInputElement.value).trim() === '' || !Number.isFinite(Number(dateChangeInputElement.value)))
        ) {
          coverMotorButtonElement()
          return
        }
        mutateDocument((dateChangeDraftDocument: any) => {
          const dateChangeComponent = findComponent(dateChangeDraftDocument, dateChangeComponentId)?.component
          if (!dateChangeComponent || dateChangeComponent.type !== 'date') return
          ;dateChangeComponent.properties = {
            ...(dateChangeComponent.properties || {}),
          };
          dateChangeComponent.position = {
              ...(dateChangeComponent.position || {}),
            };
          dateChangeComponent.style = {
              ...(dateChangeComponent.style || {}),
            };
          const dateChangeCanvasWidth = Number(dateChangeDraftDocument.canvas.width || 2778),
            dateChangeCanvasHeight = Number(dateChangeDraftDocument.canvas.height || 1940),
            dateChangeInputNumber = Number(dateChangeInputElement.value)
          dateChangeColorProperty
            ? (dateChangeComponent.properties[dateChangeColorProperty] = dateChangeInputElement.value)
            : dateChangePropertyConfig
              ? ((dateChangeComponent.properties[dateChangePropertyConfig.property] =
                  clampNumber(
                    dateChangeInputNumber,
                    dateChangePropertyConfig.minimum,
                    dateChangePropertyConfig.maximum,
                  ) / dateChangePropertyConfig.divisor),
                dateChangePropertyConfig.resizes &&
                  weatherProperties(dateChangeComponent, dateChangeComponent.properties))
              : dateChangeInputElement === dateLeftElement
                ? (dateChangeComponent.position.x =
                    (dateChangeCanvasWidth * clampNumber(dateChangeInputNumber, 0, 100)) / 100 -
                    Number(dateChangeComponent.position.width || 100) / 2)
                : dateChangeInputElement === dateTopElement
                  ? (dateChangeComponent.position.y =
                      (dateChangeCanvasHeight * clampNumber(dateChangeInputNumber, 0, 100)) / 100 -
                      Number(dateChangeComponent.position.height || 100) / 2)
                  : dateChangeInputElement === dateScaleElement
                    ? (dateChangeComponent.style.scale = clampNumber(dateChangeInputNumber, 1, 500) / 100)
                    : dateChangeInputElement === dateRotationElement &&
                      setComponentsRotation(
                        dateChangeDraftDocument,
                        dateChangeComponentId,
                        clampNumber(dateChangeInputNumber, -360, 360),
                      )
        })
      }
    })
    for (const onDateVisibilityClick of [dateWeekdayElement, dateLunarElement])
      onDateVisibilityClick.addEventListener('click', (dateVisibilityEvent: any) => {
        const dateVisibilityComponentId = editorCtx.selectedComponentId,
          weekdayToggleElement = dateVisibilityEvent.target.closest('[data-date-weekday]'),
          dateLunarToggleElement = dateVisibilityEvent.target.closest('[data-date-lunar]')
        !dateVisibilityComponentId ||
          (!weekdayToggleElement && !dateLunarToggleElement) ||
          mutateDocument((dateVisibilityDraftDocument: any) => {
            const dateVisibilityComponent = findComponent(
              dateVisibilityDraftDocument,
              dateVisibilityComponentId,
            )?.component
            !dateVisibilityComponent ||
              dateVisibilityComponent.type !== 'date' ||
              ((dateVisibilityComponent.properties = {
                ...(dateVisibilityComponent.properties || {}),
              }),
              weekdayToggleElement &&
                (dateVisibilityComponent.properties.showWeekday = weekdayToggleElement.dataset.dateWeekday === 'on'),
              dateLunarToggleElement &&
                (dateVisibilityComponent.properties.showLunar = dateLunarToggleElement.dataset.dateLunar === 'on'),
              weatherProperties(dateVisibilityComponent, dateVisibilityComponent.properties))
          })
      })
    weatherInspectorElement.addEventListener('input', (weatherInputEvent: any) => {
      const weatherInputComponent = removedComponent()
      if (!weatherInputComponent || weatherInputComponent.type !== 'weather') return
      const weatherInputElement = weatherInputEvent.target,
        weatherInputColorProperty = weatherColorPropertiesByElement.get(weatherInputElement)
      if (weatherInputColorProperty) {
        editorCtx.editorRenderer?.previewComponentProperties(weatherInputComponent.id, {
          [weatherInputColorProperty]: weatherInputElement.value,
        })
        return
      }
      const weatherInputPropertyConfig = weatherPropertyConfigsByElement.get(weatherInputElement)
      if (weatherInputPropertyConfig) {
        if (String(weatherInputElement.value).trim() === '' || !Number.isFinite(Number(weatherInputElement.value)))
          return
        const weatherInputPropertyValue =
            clampNumber(
              Number(weatherInputElement.value),
              weatherInputPropertyConfig.minimum,
              weatherInputPropertyConfig.maximum,
            ) / weatherInputPropertyConfig.divisor,
          weatherResizePropertiesPatch = {
            ...(weatherInputComponent.properties || {}),
            [weatherInputPropertyConfig.property]: weatherInputPropertyValue,
          }
        editorCtx.editorRenderer?.previewComponentProperties(weatherInputComponent.id, {
          [weatherInputPropertyConfig.property]: weatherInputPropertyValue,
        });
        weatherInputPropertyConfig.resizes &&
            previewWeatherComponentResize(weatherInputComponent, weatherResizePropertiesPatch);
        return
      }
      if (
        !weatherTransformInputSet.has(weatherInputElement) ||
        String(weatherInputElement.value).trim() === '' ||
        !Number.isFinite(Number(weatherInputElement.value))
      )
        return
      const weatherTransformInputNumber = Number(weatherInputElement.value),
        weatherTransformCanvasWidth = Number(editorCtx.activeProject.document.canvas.width || 2778),
        weatherTransformCanvasHeight = Number(editorCtx.activeProject.document.canvas.height || 1940),
        weatherTransformComponentWidth = Number(weatherInputComponent.position?.width || 100),
        weatherTransformComponentHeight = Number(weatherInputComponent.position?.height || 100)
      if (weatherInputElement === weatherLeftElement) {
        const weatherLeftPercent = clampNumber(weatherTransformInputNumber, 0, 100)
        editorCtx.editorRenderer?.previewComponentTransform(weatherInputComponent.id, {
          x: (weatherTransformCanvasWidth * weatherLeftPercent) / 100 - weatherTransformComponentWidth / 2,
        })
      } else {
        if (weatherInputElement === weatherTopElement) {
          const weatherTopPercent = clampNumber(weatherTransformInputNumber, 0, 100)
          editorCtx.editorRenderer?.previewComponentTransform(weatherInputComponent.id, {
            y: (weatherTransformCanvasHeight * weatherTopPercent) / 100 - weatherTransformComponentHeight / 2,
          })
        } else {
          if (weatherInputElement === weatherScaleElement) {
            const weatherScalePercent = clampNumber(weatherTransformInputNumber, 1, 500)
            editorCtx.editorRenderer?.previewComponentTransform(weatherInputComponent.id, {
              scale: weatherScalePercent / 100,
            })
          } else {
            if (weatherInputElement === weatherRotationElement) {
              const weatherRotationDegrees = clampNumber(weatherTransformInputNumber, -360, 360)
              editorCtx.editorRenderer?.previewComponentTransform(weatherInputComponent.id, {
                rotation: weatherRotationDegrees,
              })
            }
          }
        }
      }
    })
    weatherInspectorElement.addEventListener('change', (weatherChangeEvent: any) => {
      const weatherChangeInputElement = weatherChangeEvent.target,
        weatherChangeComponentId = editorCtx.selectedComponentId
      if (!weatherChangeComponentId) return
      const weatherChangeColorProperty = weatherColorPropertiesByElement.get(weatherChangeInputElement),
        weatherChangePropertyConfig = weatherPropertyConfigsByElement.get(weatherChangeInputElement)
      if (
        !(
          !weatherChangeColorProperty &&
          !weatherChangePropertyConfig &&
          !weatherTransformInputSet.has(weatherChangeInputElement)
        )
      ) {
        if (
          (weatherChangePropertyConfig || weatherTransformInputSet.has(weatherChangeInputElement)) &&
          (String(weatherChangeInputElement.value).trim() === '' ||
            !Number.isFinite(Number(weatherChangeInputElement.value)))
        ) {
          coverMotorButtonElement()
          return
        }
        mutateDocument((weatherChangeDraftDocument: any) => {
          const weatherChangeComponent = findComponent(weatherChangeDraftDocument, weatherChangeComponentId)?.component
          if (!weatherChangeComponent || weatherChangeComponent.type !== 'weather') return
          ;weatherChangeComponent.properties = {
            ...(weatherChangeComponent.properties || {}),
          };
          weatherChangeComponent.position = {
              ...(weatherChangeComponent.position || {}),
            };
          weatherChangeComponent.style = {
              ...(weatherChangeComponent.style || {}),
            };
          const weatherChangeCanvasWidth = Number(weatherChangeDraftDocument.canvas.width || 2778),
            weatherChangeCanvasHeight = Number(weatherChangeDraftDocument.canvas.height || 1940),
            weatherChangeInputNumber = Number(weatherChangeInputElement.value)
          weatherChangeColorProperty
            ? (weatherChangeComponent.properties[weatherChangeColorProperty] = weatherChangeInputElement.value)
            : weatherChangePropertyConfig
              ? ((weatherChangeComponent.properties[weatherChangePropertyConfig.property] =
                  clampNumber(
                    weatherChangeInputNumber,
                    weatherChangePropertyConfig.minimum,
                    weatherChangePropertyConfig.maximum,
                  ) / weatherChangePropertyConfig.divisor),
                weatherChangePropertyConfig.resizes &&
                  fitWeatherComponentToDimensions(weatherChangeComponent, weatherChangeComponent.properties))
              : weatherChangeInputElement === weatherLeftElement
                ? (weatherChangeComponent.position.x =
                    (weatherChangeCanvasWidth * clampNumber(weatherChangeInputNumber, 0, 100)) / 100 -
                    Number(weatherChangeComponent.position.width || 100) / 2)
                : weatherChangeInputElement === weatherTopElement
                  ? (weatherChangeComponent.position.y =
                      (weatherChangeCanvasHeight * clampNumber(weatherChangeInputNumber, 0, 100)) / 100 -
                      Number(weatherChangeComponent.position.height || 100) / 2)
                  : weatherChangeInputElement === weatherScaleElement
                    ? (weatherChangeComponent.style.scale = clampNumber(weatherChangeInputNumber, 1, 500) / 100)
                    : weatherChangeInputElement === weatherRotationElement &&
                      setComponentsRotation(
                        weatherChangeDraftDocument,
                        weatherChangeComponentId,
                        clampNumber(weatherChangeInputNumber, -360, 360),
                      )
        })
      }
    })
    bindWeatherInspectorToggles({
      visibilityElements: [
        weatherIconVisibleElement,
        weatherTemperatureVisibleElement,
        weatherConditionVisibleElement,
        weatherHumidityVisibleElement,
      ],
      forecastEnabledElement: weatherForecastEnabledElement,
      getSelectedComponentId: () => editorCtx.selectedComponentId,
      mutateDocument,
      findComponent,
      fitWeatherComponent: fitWeatherComponentToDimensions,
    })
    attachLineChartInspectorInput({
      lineChartInspectorElement,
      removedComponent,
      lineChartColorPropertiesByElement,
      lineChartPropertyConfigsByElement,
      get editorRenderer() {
        return editorCtx.editorRenderer
      },
      lineChartThresholdInputs,
      lineChartTransformInputSet,
      get activeProject() {
        return editorCtx.activeProject
      },
      lineChartLeftInputElement,
      lineChartTopInputElement,
      lineChartWidthInputElement,
      lineChartHeightInputElement,
      lineChartScaleInputElement,
      lineChartRotationInputElement,
      get selectedComponentId() {
        return editorCtx.selectedComponentId
      },
      coverMotorButtonElement,
      mutateDocument,
      lineChartThresholdModeSelectElement,
      setComponentsRotation,
      lineChartValueVisibleElement,
    })

    const {
      navigationColorPropertiesByElement,
      navigationPropertyConfigsByElement,
      navigationToggleStateByElement,
      navigationVisibilityPropertiesByButton,
    } = createNavigationInputTables(homeElements)
    const navigationTransformInputSet = new Set([
      navigationLeftElement,
      navigationTopElement,
      navigationWidthElement,
      navigationHeightElement,
      navigationScaleElement,
      navigationRotationElement,
    ])
    attachNavigationInspectorInput({
      airConditionerInspectorSubmitEventById: dialogTables.airConditionerInspectorSubmitEventById,
      navigationInspectorFormElement,
      removedComponent,
      navigationLabelTextInputElement,
      navigationColorPropertiesByElement,
      get editorRenderer() {
        return editorCtx.editorRenderer
      },
      navigationPropertyConfigsByElement,
      syncNavigationPreviewFromElement,
      navigationTransformInputSet,
      get activeProject() {
        return editorCtx.activeProject
      },
      navigationLeftElement,
      navigationTopElement,
      navigationWidthElement,
      navigationHeightElement,
      navigationScaleElement,
      navigationRotationElement,
      get selectedComponentId() {
        return editorCtx.selectedComponentId
      },
      navigationToggleStateByElement,
      navigationPropertyNameFromElement,
      navigationLabelElement,
      coverMotorButtonElement,
      mutateDocument,
      entryStateRecord,
      setComponentsRotation,
      onImageAssetUploadButtonClick,
    })

    for (const [navigationVisibilityButton, navigationVisibilityProperty] of navigationVisibilityPropertiesByButton)
      navigationVisibilityButton.addEventListener('click', () => {
        const onNavigationVisibilityButtonClickState = editorCtx.selectedComponentId
        onNavigationVisibilityButtonClickState &&
          mutateDocument((onNavigationVisibilityButtonClick: any) => {
            const navigationVisibilityComponentId = findComponent(
              onNavigationVisibilityButtonClick,
              onNavigationVisibilityButtonClickState,
            )?.component
            if (!navigationVisibilityComponentId || !navigationLabelTextInputElement(navigationVisibilityComponentId))
              return
            const previousVisibilityEntry = entryStateRecord(navigationVisibilityComponentId, navigationVisibilityProperty)
            ;navigationVisibilityComponentId.properties = {
              ...(navigationVisibilityComponentId.properties || {}),
              [navigationVisibilityProperty]:
                navigationVisibilityComponentId.properties?.[navigationVisibilityProperty] === false,
            };
            onImageAssetUploadButtonClick(
                onNavigationVisibilityButtonClickState,
                navigationVisibilityProperty,
                previousVisibilityEntry,
                entryStateRecord(navigationVisibilityComponentId, navigationVisibilityProperty),
              );
          })
      })
    navigationPreviewStateElement.addEventListener('click', (navigationVisibilityDraftDocument: any) => {
      const navigationVisibilityComponentElement =
          navigationVisibilityDraftDocument.target.closest('[data-navigation-preview]'),
        navigationVisibilityComponent = editorCtx.selectedComponentId
      if (!navigationVisibilityComponentElement || !navigationVisibilityComponent) return
      const navigationPreview = ['off', 'on'].includes(navigationVisibilityComponentElement.dataset.navigationPreview)
        ? navigationVisibilityComponentElement.dataset.navigationPreview
        : 'auto'
      applyNavigationPreviewState(navigationVisibilityComponent, navigationPreview)
    })
    /** 导航「套用到其它控件」目标列表（P4 搬进 `navigation-style-apply/target-options`，此处只转发句柄）。 */
    const navigationStyleApplyTargetDeps = () => ({ navigationStyleApplyTargetsElement })
    bindNavigationStyleWiring({
      actionNeedsCurrentEntity,
      addLightStatisticsEntity,
      airConditionerApplyStyleElement,
      airConditionerBaselineByComponentId,
      applyCameraDimensionChange,
      applyEffectAssetDimensionChange,
      applyFlowLineStyle,
      applyLineChartDimensionChange,
      applyPercentageBarChange,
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
      findComponent,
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
      manualRelatedEntityConfig,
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
      percentageBarDefaults,
      positionIbeIconMenu,
      positionIconButtonIconMenu,
      positionLightStatisticsEntityMenu,
      positionLightStatisticsIconMenu,
      positionNavigationIconMenu,
      recoveredComponentId,
      refreshImageAssetPickerPreview,
      relatedPopupContext,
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
    })
    sharedReferenceId('weather')
    sharedReferenceId('line-chart')
    sharedReferenceId('title-button')
    sharedReferenceId('light-statistics')
    sharedReferenceId('icon-button-effect')
    sharedReferenceId('icon-button', ['icon-button', 'device-button', 'presence-sensor'])
    sharedReferenceId('vacuum-map')
    sharedReferenceId('camera')
    sharedReferenceId('air-conditioner')
    sharedReferenceId('navigation-button', ['navigation-button', 'scene-mode'])
    sceneModeControlElement.addEventListener('click', (openPopupNameDialog: any) => {
      const openPopupNameDialogElement = openPopupNameDialog.target.closest('[data-scene-control-mode]')
      if (!openPopupNameDialogElement) return
      const recoveredSnapshotValue = editorCtx.selectedComponentId,
        sceneControlMode = openPopupNameDialogElement.dataset.sceneControlMode
      ;['switch', 'scene'].includes(sceneControlMode) &&
        mutateDocument((popupNameMode: any) => {
          const recoveredComponentIdsState = findComponent(popupNameMode, recoveredSnapshotValue)?.component
          recoveredComponentIdsState?.type === 'scene-mode' &&
            (recoveredComponentIdsState.properties.controlMode = sceneControlMode)
        })
    })
    const independentActionEditorDeps = {
      renderCopyBackupDialog,
      requestJson,
      getEntities: () => editorCtx.entities || [],
      entityName: (entity: any) =>
        (formatEntityLabel(entity) || entity?.entityId || '') as string,
      createEntityOption: createIconPickerOption,
      createClearAction: createEditorEntityPickerOption,
      onError: handleOperationError,
    }
    const inspectorPanelElement =
      (editorRootElement.querySelector('.panel.inspector') as HTMLElement | null) ||
      (document.querySelector('.editor-chrome-root .panel.inspector') as HTMLElement | null) ||
      (document.querySelector('.panel.inspector') as HTMLElement | null)
    if (inspectorPanelElement) {
      const scriptActionsInspectorController = createScriptActionsInspector(inspectorPanelElement, {
        nameOf: (entityId: string) => {
          const matchedEntity = editorCtx.entities?.find(
            (candidateEntity: any) =>
              candidateEntity.entityId === entityId || candidateEntity.entity_id === entityId,
          )
          const resolvedName = matchedEntity ? formatEntityLabel(matchedEntity) : ''
          return resolvedName && resolvedName !== entityId ? resolvedName : entityId
        },
        pick: (triggerButton: HTMLButtonElement, trigger: string) => {
          const pickerComponentId = editorCtx.selectedComponentId
          if (!pickerComponentId) return
          const pickerComponent = findComponent(editorCtx.activeProject?.document, pickerComponentId)?.component
          if (!pickerComponent) return
          pickIndependentAction(independentActionEditorDeps, {
            button: triggerButton,
            trigger,
            current: gestureTarget(pickerComponent, trigger),
            isCurrent: () =>
              editorCtx.selectedComponentId === pickerComponentId &&
              !!findComponent(editorCtx.activeProject?.document, pickerComponentId)?.component,
            save: (nextTarget: ActionTarget | null) => {
              const mutation = mutateDocument(
                (draftDocument: any) => {
                  const draftComponent = findComponent(draftDocument, pickerComponentId)?.component
                  if (!draftComponent) throw new Error('控件已不存在。')
                  setGestureTarget(draftComponent, trigger, nextTarget)
                },
                pageSelectElement.value,
                { throwOnError: true },
              )
              void Promise.resolve(mutation)
                .then(() => {
                  coverMotorButtonElement()
                  return saveDraft()
                })
                .catch(handleOperationError)
            },
          })
        },
      })
      syncScriptActionsInspectorImpl = scriptActionsInspectorController
      coverMotorButtonElement()
    }
    bindScenePopupEditorBoot({
      pickGesture: (
        triggerButton: HTMLButtonElement,
        trigger: string,
        popupItem: any,
        onPick: (target: ActionTarget | null) => void,
      ) => {
        if (!scenePopupEditor?.root?.isConnected) return
        pickIndependentAction(independentActionEditorDeps, {
          button: triggerButton,
          trigger,
          current: gestureTarget(popupItem, trigger),
          isCurrent: () => !!scenePopupEditor?.root?.isConnected,
          save: (nextTarget: ActionTarget | null) => {
            if (!scenePopupEditor?.root?.isConnected) return
            onPick(nextTarget)
          },
        })
      },
      getEditorCtx: () => editorCtx,
      getPageSelectElement: () => pageSelectElement,
      getHostElement: () => editorShellElement,
      getScenePopupEditor: () => scenePopupEditor,
      setScenePopupEditor: (nextScenePopupEditor: any) => (scenePopupEditor = nextScenePopupEditor),
      getPreviewDialog: () => scenePopupPreviewDialog,
      setPreviewDialog: (nextPreviewDialog: any) => (scenePopupPreviewDialog = nextPreviewDialog),
      findComponent,
      mutateDocument,
      weatherSceneStyle: weatherSceneStyleImpl,
      currentPage,
      formatEntityLabel,
      historyState: () => historyState,
      saveDraft,
      entityLoadError,
      ensureEditorRenderer,
      handleOperationError,
      copyBackupPickers: () => createCopyBackupPickersDeps(refs),
    })
    // P4 切片转发器（声明级切片：宿主侧薄转发器 + 依赖袋，都是函数声明 → 提升，位置无关）

    imageAssetMenuElement.addEventListener('click', (popupModuleTitleState: any) => {
      const popupModuleTitle = popupModuleTitleState.target.closest('[data-image-asset-source]')
      popupModuleTitle && selectAssetFolder('image', popupModuleTitle.dataset.imageAssetSource)
    })
    ibeAssetMenuElement.addEventListener('click', (popupModuleDeviceType: any) => {
      const popupModuleDeviceTypeElement = popupModuleDeviceType.target.closest('[data-ibe-asset-source]')
      popupModuleDeviceTypeElement && selectAssetFolder('ibe', popupModuleDeviceTypeElement.dataset.ibeAssetSource)
    })
    imageAssetUploadButtonElement.addEventListener('click', () => imageAssetUploadInputElement.click())
    ibeAssetUploadElement.addEventListener('click', () => ibeAssetUploadInputElement.click())
    imageAssetUploadInputElement.addEventListener('change', async () => {
      await popupModuleTypeValue(imageAssetUploadInputElement.files, 'image');
      imageAssetUploadInputElement.value = '';
    })
    ibeAssetUploadInputElement.addEventListener('change', async () => {
      await popupModuleTypeValue(ibeAssetUploadInputElement.files, 'ibe');
      ibeAssetUploadInputElement.value = '';
    })
    for (const popupModuleDeviceTypeState of [imageAssetOptionsElement, ibeAssetOptionsElement])
      popupModuleDeviceTypeState.addEventListener('click', (popupNameDraftDocumentState: any) => {
        const popupModulePopupElement = popupNameDraftDocumentState.target.closest('[data-delete-user-asset]')
        popupModulePopupElement &&
          (popupNameDraftDocumentState.preventDefault(),
          popupNameDraftDocumentState.stopPropagation(),
          requestDeleteUserAsset(popupModulePopupElement.dataset.deleteUserAsset))
      })
    bindAssetDialogWiring({
      addComponentButtonElement,
      applyAssetNaturalSize,
      applyCollectionLayerOrder,
      clone,
      closeOtherPickerMenus,
      componentTemplateCloseElement,
      componentTemplateDialogElement,
      componentTemplateListElement,
      coverMotorButtonElement,
      createComponentFromTemplate,
      discardRecoverySnapshot,
      documentSource,
      editorCtx,
      entityLoadError,
      errorDialogCloseButtonElement,
      errorDialogCloseElement,
      errorDialogConfirmElement,
      closeProjectMenu,
      findAssetById,
      findComponent,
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
      newId,
      nextTemplateInstanceName,
      pageBackgroundAssetButtonElement,
      pageSelectElement,
      positionEffectAssetMenu,
      positionImageAssetMenu,
      projectSelectElement,
      projectSummary,
      recoveryDialogElement,
      recoveryDiscardElement,
      recoveryMessageTitleElement,
      recoveryMessageDetailElement,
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
      saveDraft,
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
      syncSharedComponentReferenceOrder,
      undoElement,
      value,
      writeError,
    })
    popupNewElement.addEventListener('click', () => scaleDraftDocument('create'))
    popupNameCloseElement.addEventListener('click', () => popupNameDialogElement.close())
    popupNameCancelElement.addEventListener('click', () => popupNameDialogElement.close())
    popupNameFormElement.addEventListener('submit', (onDocumentKeydown: any) => {
      onDocumentKeydown.preventDefault()
      const duplicatedPopupState = popupNameFormElement.elements.name.value.trim()
      if (!duplicatedPopupState) return
      const targetPopupId = editorCtx.popupDialogMode === 'create' ? newId('custom-popup') : editorCtx.selectedPopupId
      popupNameDialogElement.close();
      mutateDocument((documentKeydownEvent: any) => {
          if (
            ((documentKeydownEvent.customPopups = documentKeydownEvent.customPopups || []),
            editorCtx.popupDialogMode === 'rename')
          ) {
            const keyboardTargetElement = documentKeydownEvent.customPopups.find(
              (popupDeleteCandidateValue: any) => popupDeleteCandidateValue.id === editorCtx.selectedPopupId,
            )
            keyboardTargetElement && (keyboardTargetElement.name = duplicatedPopupState)
            return
          }
          documentKeydownEvent.customPopups.push({
            id: targetPopupId,
            name: duplicatedPopupState,
            templateRef: {
              templateId: 'custom-popup',
              version: 1,
            },
            layout: {
              columns: 3,
            },
            modules: [] as any[],
          }),
            (editorCtx.selectedPopupId = targetPopupId),
            setEditorMode('popup')
        });
    })
    popupSelectElement.addEventListener('change', () => {
      hidePopupActionsMenu();
      editorCtx.selectedPopupId = popupSelectElement.value || null;
      setEditorMode('popup');
    })
    const selectCustomPopupFromList = (popupId: string, focusSelected = false) => {
      if (!popupId || !editorCtx.activeProject?.document) return
      hidePopupActionsMenu()
      editorCtx.selectedPopupId = popupId
      popupSelectElement.value = popupId
      renderCustomPopupSelector(editorCtx.activeProject.document, popupId)
      setEditorMode('popup')
      if (focusSelected)
        popupListElement.querySelector(`[data-popup-id="${CSS.escape(popupId)}"]`)?.focus()
    }
    const positionPopupActionsMenu = (anchor?: { clientX: number; clientY: number } | null) => {
      popupActionsMenuElement.hidden = false
      popupActionsMenuElement.style.left = '0px'
      popupActionsMenuElement.style.top = '0px'
      const menuBounds = popupActionsMenuElement.getBoundingClientRect()
      let left = 8
      let top = 8
      if (anchor) {
        left = anchor.clientX
        top = anchor.clientY
      } else {
        const buttonBounds = popupActionsButtonElement.getBoundingClientRect()
        const navigatorBounds = popupActionsButtonElement.closest('.navigator')?.getBoundingClientRect()
        const sideLeft = (navigatorBounds?.right || buttonBounds.right) + 6
        if (sideLeft + menuBounds.width <= window.innerWidth - 8) {
          left = sideLeft
          top = buttonBounds.top
        } else {
          left = buttonBounds.right - menuBounds.width
          top = buttonBounds.bottom + 5
        }
      }
      popupActionsMenuElement.style.left =
        clampNumber(left, 8, window.innerWidth - menuBounds.width - 8) + 'px'
      popupActionsMenuElement.style.top =
        clampNumber(top, 8, window.innerHeight - menuBounds.height - 8) + 'px'
      popupActionsButtonElement.setAttribute('aria-expanded', 'true')
    }
    popupListElement.addEventListener('click', (bindPopupModuleSectionState: any) => {
      const enterTargetElement = bindPopupModuleSectionState.target.closest('[data-popup-id]')
      enterTargetElement && selectCustomPopupFromList(enterTargetElement.dataset.popupId, true)
    })
    popupListElement.addEventListener('dblclick', (popupListDoubleClickEvent: any) => {
      const popupItemElement = popupListDoubleClickEvent.target.closest('[data-popup-id]')
      if (!popupItemElement) return
      selectCustomPopupFromList(popupItemElement.dataset.popupId, true)
      scaleDraftDocument('rename')
    })
    popupListElement.addEventListener('keydown', (popupListKeydownEvent: KeyboardEvent) => {
      const popupItems = Array.from(popupListElement.querySelectorAll('[data-popup-id]')) as HTMLElement[]
      if (!popupItems.length) return
      const currentIndex = Math.max(
        0,
        popupItems.findIndex((popupItem) => popupItem.dataset.popupId === editorCtx.selectedPopupId),
      )
      let nextIndex = currentIndex
      if (popupListKeydownEvent.key === 'ArrowDown') nextIndex = Math.min(popupItems.length - 1, currentIndex + 1)
      else if (popupListKeydownEvent.key === 'ArrowUp') nextIndex = Math.max(0, currentIndex - 1)
      else if (popupListKeydownEvent.key === 'Home') nextIndex = 0
      else if (popupListKeydownEvent.key === 'End') nextIndex = popupItems.length - 1
      else if (popupListKeydownEvent.key === 'F2') {
        popupListKeydownEvent.preventDefault()
        scaleDraftDocument('rename')
        return
      } else return
      popupListKeydownEvent.preventDefault()
      const nextPopupId = popupItems[nextIndex]?.dataset.popupId
      nextPopupId && selectCustomPopupFromList(nextPopupId, true)
    })
    popupListElement.addEventListener('contextmenu', (invalidateEditorLayoutMetrics: any) => {
      const invalidateEditorLayoutMetricsElement = invalidateEditorLayoutMetrics.target.closest('[data-popup-id]')
      if (!invalidateEditorLayoutMetricsElement) return
      invalidateEditorLayoutMetrics.preventDefault()
      selectCustomPopupFromList(invalidateEditorLayoutMetricsElement.dataset.popupId)
      editorCtx.moduleDialogPopupId = editorCtx.selectedPopupId
      positionPopupActionsMenu(invalidateEditorLayoutMetrics)
    })
    popupActionsButtonElement.addEventListener('click', () => {
      if (popupActionsButtonElement.disabled) return
      const popupActionsMenuWasHidden = popupActionsMenuElement.hidden
      closeProjectMenu()
      value()
      if (!popupActionsMenuWasHidden) {
        hidePopupActionsMenu()
        return
      }
      editorCtx.moduleDialogPopupId = editorCtx.selectedPopupId
      positionPopupActionsMenu()
    })
    popupActionsMenuElement.addEventListener('click', async (readEditorLayoutPx: any) => {
      const requestedPopupAction = readEditorLayoutPx.target.closest('[data-popup-action]')?.dataset.popupAction,
        actionPopupId = editorCtx.moduleDialogPopupId || editorCtx.selectedPopupId
      if ((hidePopupActionsMenu(), !(!requestedPopupAction || !actionPopupId))) {
        if (requestedPopupAction === 'rename') {
          editorCtx.selectedPopupId = actionPopupId
          popupSelectElement.value = actionPopupId
          scaleDraftDocument('rename')
          return
        }
        if (requestedPopupAction === 'duplicate') {
          const cssVarNameState = newId('custom-popup')
          ;editorCtx.selectedPopupId = cssVarNameState;
          mutateDocument((cssVarName: any) => {
              const fallbackPxState = (cssVarName.customPopups || []).find((fallbackPx: any) => fallbackPx.id === actionPopupId)
              if (!fallbackPxState) return
              const rawValue = clone(fallbackPxState)
              ;(rawValue.id = cssVarNameState),
                (rawValue.name = fallbackPxState.name + '_副本'),
                (rawValue.modules = (rawValue.modules || []).map((mappedItemsDelta: any) => ({
                  ...mappedItemsDelta,
                  id: newId('popup-module'),
                }))),
                cssVarName.customPopups.push(rawValue)
            });
          return
        }
        if (requestedPopupAction === 'delete') {
          const numericValue = (editorCtx.activeProject?.document?.customPopups || []).find(
            (componentNodeState: any) => componentNodeState.id === actionPopupId,
          )
          if (!numericValue) return
          const confirmed = await confirmAction({
            title: '删除组合弹窗',
            message:
              '确认删除“' +
              numericValue.name +
              '”？\n删除后，所有仪表盘中打开该弹窗的单击、双击和长按动作都会自动改为“无动作”。',
            confirmLabel: '确认删除',
            cancelLabel: '取消',
            tone: 'danger',
          })
          if (!confirmed) return
          const editedPopupId = actionPopupId
          await mutateDocument((componentActionValueState: any) => {
            componentActionValueState.customPopups = (componentActionValueState.customPopups || []).filter(
              (filteredItemsPath: any) => filteredItemsPath.id !== editedPopupId,
            )
            const numericValueHandler = (onPopupModuleCloseButtonClickState: any) => {
              for (const onPopupModuleCancelButtonClickValue of onPopupModuleCloseButtonClickState || []) {
                for (const [
                  onPopupModuleEntityButtonClickValue,
                  onPopupModuleEntitySearchInputInputState,
                ] of Object.entries<{
                  type?: string
                  data?: { popupSource?: string; popupId?: string }
                }>(onPopupModuleCancelButtonClickValue.actions || {}))
                  onPopupModuleEntitySearchInputInputState.type === 'more-info' &&
                    onPopupModuleEntitySearchInputInputState.data?.popupSource === 'custom' &&
                    onPopupModuleEntitySearchInputInputState.data?.popupId === editedPopupId &&
                    (onPopupModuleCancelButtonClickValue.actions[onPopupModuleEntityButtonClickValue] = {
                      type: 'none',
                      data: {} as Record<string, any>,
                    })
                numericValueHandler(onPopupModuleCancelButtonClickValue.children)
              }
            }
            numericValueHandler(componentActionValueState.sharedComponents)
            for (const onPopupModuleEntityOptionsClickState of componentActionValueState.pages || [])
              numericValueHandler(onPopupModuleEntityOptionsClickState.components)
            editorCtx.selectedPopupId = componentActionValueState.customPopups[0]?.id || null
            editorCtx.selectedPopupId || setEditorMode('edit')
          })
        }
      }
    })
    popupModuleCloseElement.addEventListener('click', () => {
      closePopupModuleEntityMenu();
      popupModuleDialogElement.close();
    })
    popupModuleCancelElement.addEventListener('click', () => {
      closePopupModuleEntityMenu();
      popupModuleDialogElement.close();
    })
    popupModuleEntityButtonElement.addEventListener('click', () => {
      const popupModuleEntityMenuWasHidden = popupModuleEntityMenuElement.hidden
      ;popupModuleEntityMenuElement.hidden = !popupModuleEntityMenuWasHidden;
      popupModuleEntityButtonElement.setAttribute('aria-expanded', String(popupModuleEntityMenuWasHidden));
      popupModuleEntityMenuWasHidden &&
          (renderPopupModuleEntityOptions(),
          window.requestAnimationFrame(() =>
            popupModuleEntitySearchElement.focus({
              preventScroll: true,
            }),
          ));
    })
    popupModuleEntitySearchElement.addEventListener('input', () => renderPopupModuleEntityOptions())
    popupModuleEntityOptionsElement.addEventListener('click', (readEditorViewportScale: any) => {
      const popupModuleEntityElementElement = readEditorViewportScale.target.closest('[data-popup-module-entity-id]')
      popupModuleEntityElementElement &&
        ((popupModuleFormElement.elements.entityId.value = popupModuleEntityElementElement.dataset.popupModuleEntityId),
        initialPopupId(),
        closePopupModuleEntityMenu())
    })
    popupModuleClimateDeviceTypeElement.addEventListener('click', (climateDeviceTypeClickEventValue: any) => {
      const climateDeviceTypeElementElement = climateDeviceTypeClickEventValue.target.closest(
        '[data-popup-module-device-type]',
      )
      !climateDeviceTypeElementElement ||
        popupModuleFormElement.elements.type.value !== 'climate' ||
        syncPopupModuleClimateDeviceType(climateDeviceTypeElementElement.dataset.popupModuleDeviceType)
    })
    popupModuleFormElement.elements.type.addEventListener('change', () => {
      syncPopupModuleClimateDeviceType();
      popupModuleEntityOptionsElement.replaceChildren();
    })
    popupModuleFormElement.addEventListener('submit', (submitEvent: any) => {
      submitEvent.preventDefault()
      const modulePopupId = editorCtx.selectedPopupId,
        moduleTypeKey = popupModuleFormElement.elements.type.value,
        moduleEntityId = popupModuleFormElement.elements.entityId.value,
        moduleTitleValue = popupModuleFormElement.elements.title.value.trim(),
        moduleDeviceTypeValue = normalizedPopupClimateDeviceType(popupModuleFormElement.elements.deviceType.value)
      if (!modulePopupId || !moduleEntityId) return
      const saved = savePopupModule(
        buildCustomPopupEditorContext(),
        modulePopupId,
        editorCtx.selectedPopupModuleId,
        {
          type: moduleTypeKey,
          entityId: moduleEntityId,
          title: moduleTitleValue,
          deviceType: moduleDeviceTypeValue,
        },
        popupModuleFormElement.elements.modulePage?.value || '',
      )
      if (!saved) return
      closePopupModuleEntityMenu()
      popupModuleDialogElement.close()
    })
    const onEditorDocumentPointerDownDismissMenus = (panelId: PointerEvent) => {
      componentMenuElement.contains(panelId.target) || closeComponentMenu();
      editorCtx.openCustomSelect &&
          !editorCtx.openCustomSelect.button.contains(panelId.target) &&
          !editorCtx.openCustomSelect.menu.contains(panelId.target) &&
          closeCustomSelect();
      (panelId.target as Element).closest('.dashboard-select-row') || closeProjectMenu();
      (panelId.target as Element).closest('.page-control .page-select-row') || value();
      !(panelId.target as Element).closest('#popup-list') &&
          !(panelId.target as Element).closest('#popup-actions-menu') &&
          !(panelId.target as Element).closest('#popup-actions-button') &&
          hidePopupActionsMenu();
      (panelId.target as Element).closest('#popup-module-entity-picker') || closePopupModuleEntityMenu();
      (panelId.target as Element).closest('.component-popup-entity-picker') || closePopupEntityMenus();
      (panelId.target as Element).closest('#image-entity-picker') ||
          closePickerMenu(imageEntityMenuElement, imageEntityButtonElement);
      (panelId.target as Element).closest('#weather-entity-picker') ||
          closePickerMenu(weatherEntityMenuElement, weatherEntityButtonElement);
      (panelId.target as Element).closest('#line-chart-entity-picker') ||
          closePickerMenu(lineChartEntityMenuElement, lineChartEntityButtonElement);
      (panelId.target as Element).closest('#ibe-entity-picker') ||
          closePickerMenu(ibeEntityMenuElement, ibeEntityButtonElement);
      (panelId.target as Element).closest('#icon-button-entity-picker') ||
          closePickerMenu(iconButtonEntityMenuElement, iconButtonEntityButtonElement);
      (panelId.target as Element).closest('#vacuum-map-entity-picker') ||
          closePickerMenu(vacuumMapEntityMenuElement, vacuumMapEntityButtonElement);
      (panelId.target as Element).closest('#camera-entity-picker') ||
          closePickerMenu(cameraEntityMenuElement, cameraEntityButtonElement);
      (panelId.target as Element).closest('#air-conditioner-entity-picker') ||
          closePickerMenu(airConditionerEntityMenuElement, airConditionerEntityButtonElement);
      (panelId.target as Element).closest('#title-button-entity-picker') ||
          closePickerMenu(titleButtonEntityMenuElement, titleButtonEntityButtonElement);
      !lightStatisticsEntityMenuElement.hidden &&
          !(panelId.target as Element).closest('#light-statistics-entity-picker') &&
          !lightStatisticsEntityMenuElement.contains(panelId.target) &&
          (closePickerMenu(lightStatisticsEntityMenuElement, lightStatisticsEntityButtonElement),
          clearLightStatisticsSelection());
      (panelId.target as Element).closest('#light-statistics-action-entity-picker') ||
          closePickerMenu(lightStatisticsActionEntityMenuElement, lightStatisticsActionEntityButtonElement);
      (panelId.target as Element).closest('#navigation-entity-picker') ||
          closePickerMenu(navigationEntityMenuElement, navigationEntityButtonElement);
      const panelElement = customSelectsBySelectElement.get(imageAssetFolderSelectElement)?.menu
      !(panelId.target as Element).closest('#image-asset-picker') &&
        !panelElement?.contains(panelId.target) &&
        closePickerMenu(imageAssetMenuElement, imageAssetButtonElement)
      const panelWidth = customSelectsBySelectElement.get(ibeAssetFolderElement)?.menu
      !(panelId.target as Element).closest('#ibe-asset-picker') &&
        !panelWidth?.contains(panelId.target) &&
        closePickerMenu(ibeAssetMenuElement, ibeAssetButtonElement);
      !(panelId.target as Element).closest('#ibe-icon-picker') &&
          !ibeIconMenuElement.contains(panelId.target) &&
          closePickerMenu(ibeIconMenuElement, ibeIconButtonElement);
      !(panelId.target as Element).closest('#icon-button-icon-picker') &&
          !iconButtonIconMenuElement.contains(panelId.target) &&
          closePickerMenu(iconButtonIconMenuElement, iconButtonIconButtonElement);
      !(panelId.target as Element).closest('#title-button-icon-picker') &&
          !titleButtonIconMenuElement.contains(panelId.target) &&
          closePickerMenu(titleButtonIconMenuElement, titleButtonIconButtonElement);
      !(panelId.target as Element).closest('#light-statistics-icon-picker') &&
          !lightStatisticsIconMenuElement.contains(panelId.target) &&
          closePickerMenu(lightStatisticsIconMenuElement, lightStatisticsIconButtonElement);
      !(panelId.target as Element).closest('#navigation-icon-picker') &&
          !navigationIconMenuElement.contains(panelId.target) &&
          closePickerMenu(navigationIconMenuElement, navigationIconButtonElement);
    }
    document.addEventListener('pointerdown', onEditorDocumentPointerDownDismissMenus)
    const scaleInputElementsSet = new Set([
      imageScaleInputElement,
      ibeScaleElement,
      titleButtonScaleElement,
      lightStatisticsScaleElement,
      iconButtonScaleElement,
      airConditionerScaleElement,
      vacuumMapScaleElement,
      cameraScaleElement,
      timeScaleElement,
      dateScaleElement,
      weatherScaleElement,
      lineChartScaleInputElement,
      panelFrameScaleInputElement,
      navigationScaleElement,
    ])
    document.addEventListener(
      'input',
      (editorPanelLimits) => {
        if (
          editorCtx.selectedComponentIdsSet.size < 2 ||
          !(
            scaleInputElementsSet.has(editorPanelLimits.target) ||
            (editorPanelLimits.target as Element).id === 'flow-line-scale'
          )
        )
          return
        editorPanelLimits.stopPropagation()
        const scaleInputValueValue = Number((editorPanelLimits.target as HTMLInputElement).value)
        if (!Number.isFinite(scaleInputValueValue)) return
        const scaledPlacementsState = scaledSelectionPlacements(clampNumber(scaleInputValueValue, 1, 500) / 100)
        scaledPlacementsState.length &&
          editorCtx.editorRenderer?.previewComponentsTransform(scaledPlacementsState, editorCtx.selectedComponentId)
      },
      true,
    )
    document.addEventListener(
      'change',
      (documentChangeEventValue) => {
        if (
          editorCtx.selectedComponentIdsSet.size < 2 ||
          !(
            scaleInputElementsSet.has(documentChangeEventValue.target) ||
            (documentChangeEventValue.target as Element).id === 'flow-line-scale'
          )
        )
          return
        documentChangeEventValue.stopPropagation()
        const changeInputValueState = Number((documentChangeEventValue.target as HTMLInputElement).value)
        if (!Number.isFinite(changeInputValueState)) {
          coverMotorButtonElement()
          return
        }
        const selectedComponentIdIndexSet = new Set(editorCtx.selectedComponentIdsSet),
          changedScaledPlacementsState = scaledSelectionPlacements(clampNumber(changeInputValueState, 1, 500) / 100)
        changedScaledPlacementsState.length &&
          mutateDocument((scaleDraftDocumentState: any) => {
            for (const scaledPlacementState of changedScaledPlacementsState) {
              if (!selectedComponentIdIndexSet.has(scaledPlacementState.componentId)) continue
              const otherPanelId = findComponent(scaleDraftDocumentState, scaledPlacementState.componentId)?.component
              otherPanelId &&
                ((otherPanelId.position = {
                  ...(otherPanelId.position || {}),
                  x: scaledPlacementState.x,
                  y: scaledPlacementState.y,
                }),
                (otherPanelId.style = {
                  ...(otherPanelId.style || {}),
                  scale: scaledPlacementState.scale,
                }))
            }
          })
      },
      true,
    )
    const onEditorDocumentKeydown = (documentKeydownEventState: KeyboardEvent) => {
      const keyboardTarget = documentKeydownEventState.target
      const keyboardInteractionTargetElement =
        keyboardTarget instanceof Element
          ? keyboardTarget.closest('input, textarea, select, button, [contenteditable="true"], dialog')
          : null
      const modKey = documentKeydownEventState.metaKey || documentKeydownEventState.ctrlKey
      // 部分合成事件 / 输入法过程里 `key` 可能缺失，直接 toLowerCase 会把整段快捷键监听打断。
      const keyLower = String(documentKeydownEventState.key || '').toLowerCase()

      if (
        documentKeydownEventState.key === 'Escape' &&
        !popupActionsMenuElement.hidden &&
        !document.querySelector('dialog[open]')
      ) {
        hidePopupActionsMenu()
        popupActionsButtonElement.focus()
        return
      }

      if (!keyboardInteractionTargetElement && modKey && !documentKeydownEventState.altKey) {
        if (keyLower === 'z') {
          documentKeydownEventState.preventDefault()
          void entityLoadError(documentKeydownEventState.shiftKey ? 'redo' : 'undo')
          return
        }
        if (keyLower === 'y' && !documentKeydownEventState.shiftKey) {
          documentKeydownEventState.preventDefault()
          void entityLoadError('redo')
          return
        }
        if (keyLower === 's') {
          documentKeydownEventState.preventDefault()
          void saveDraft()
          return
        }
        if (keyLower === 'a' && editorCtx.editorMode === 'edit') {
          documentKeydownEventState.preventDefault()
          selectAllPageComponents()
          return
        }
        if (keyLower === 'c' && editorCtx.editorMode === 'edit' && editorCtx.selectedComponentIdsSet.size) {
          documentKeydownEventState.preventDefault()
          editorCtx.editorClipboardComponentIds = [...editorCtx.selectedComponentIdsSet]
          return
        }
        if (keyLower === 'v' && editorCtx.editorMode === 'edit' && editorCtx.editorClipboardComponentIds.length) {
          documentKeydownEventState.preventDefault()
          duplicateComponents(editorCtx.editorClipboardComponentIds, editorCtx.editorClipboardComponentIds[0])
          return
        }
      }

      if (documentKeydownEventState.code === 'Space' && !keyboardInteractionTargetElement && !modKey) {
        editorCtx.editorSpacePanning = true
        documentKeydownEventState.preventDefault()
        return
      }

      if (
        editorCtx.editorMode === 'edit' &&
        editorCtx.selectedComponentIdsSet.size &&
        !keyboardInteractionTargetElement
      ) {
        if (modKey && !documentKeydownEventState.altKey && !documentKeydownEventState.shiftKey && keyLower === 'd') {
          documentKeydownEventState.preventDefault();
          duplicateComponents([...editorCtx.selectedComponentIdsSet], editorCtx.selectedComponentId);
          return
        }
        if (
          !modKey &&
          !documentKeydownEventState.altKey &&
          (documentKeydownEventState.key === 'Delete' || documentKeydownEventState.key === 'Backspace')
        ) {
          documentKeydownEventState.preventDefault();
          deleteComponentIds([...editorCtx.selectedComponentIdsSet]);
          return
        }
      }
      const arrowKeyDeltas = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      }
      if (
        (arrowKeyDeltas as any)[documentKeydownEventState.key] &&
        editorCtx.editorMode === 'edit' &&
        editorCtx.selectedComponentIdsSet.size &&
        !documentKeydownEventState.metaKey &&
        !documentKeydownEventState.ctrlKey &&
        !documentKeydownEventState.altKey &&
        !keyboardInteractionTargetElement
      ) {
        documentKeydownEventState.preventDefault()
        const cssMinWidth = documentKeydownEventState.shiftKey ? 10 : 1,
          [cssMaxWidth, otherMinWidth] = (arrowKeyDeltas as any)[documentKeydownEventState.key]
        nudgeDeltaX(cssMaxWidth * cssMinWidth, otherMinWidth * cssMinWidth)
        return
      }
      if (documentKeydownEventState.key !== 'Enter' || documentKeydownEventState.isComposing) return
      const enterTargetElementElement =
        keyboardTarget instanceof Element
          ? keyboardTarget.closest<HTMLElement>(
              'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"])',
            )
          : null
      enterTargetElementElement && (documentKeydownEventState.preventDefault(), enterTargetElementElement.blur())
    }
    const onEditorDocumentKeyup = (keyupEvent: KeyboardEvent) => {
      if (keyupEvent.code === 'Space') editorCtx.editorSpacePanning = false
    }
    document.addEventListener('keydown', onEditorDocumentKeydown)
    document.addEventListener('keyup', onEditorDocumentKeyup)
    navigatorElement.addEventListener('scroll', () => {
      hideAssetLargePreview();
      refreshImageAssetPickerPreview();
      resolveAssetPreviewUrl('weather');
      resolveAssetPreviewUrl('line-chart');
      resolveAssetPreviewUrl('icon-button-effect');
      resolveAssetPreviewUrl('icon-button');
      resolveAssetPreviewUrl('vacuum-map');
      resolveAssetPreviewUrl('camera');
      resolveAssetPreviewUrl('air-conditioner');
      resolveAssetPreviewUrl('title-button');
      resolveAssetPreviewUrl('light-statistics');
      positionLightStatisticsEntityMenu();
      positionImageAssetMenu();
      positionEffectAssetMenu();
      positionIbeIconMenu();
      positionIconButtonIconMenu();
      layoutTitleButtonIconMenu();
      positionLightStatisticsIconMenu();
      positionNavigationIconMenu();
      closeDropdownMenu();
      for (const invalidateEditorLayoutMetricsElementElement of document.querySelectorAll(
        '[data-popup-entity-menu]:not([hidden])',
      ))
        positionPopupEntityMenu(invalidateEditorLayoutMetricsElementElement.closest('[data-action-trigger]'))
    })
    window.addEventListener('resize', () => {
      refreshEditorViewportFit();
      refreshComponentDialogScale();
      closeComponentMenu();
      closeCustomSelect();
      closeOtherPickerMenus();
      closePopupEntityMenus();
      closeDropdownMenu();
    })
    saveButtonElement.addEventListener('click', async () => {
      const otherWidth = editorCtx.activeProject?.projectId,
        componentScopeBeforeWrite = editorCtx.componentScopeState
      await editorCtx.writeQueuePromise.catch(() => {});
      !(editorCtx.componentScopeState !== componentScopeBeforeWrite || editorCtx.activeProject?.projectId !== otherWidth) &&
          (await saveDraft());
    })
    selectableEntities()
    destroyDashboardPreview(document)
    formatLastSeen(document)
    const entryStateHandler = (pointerEvent: any) => {
      const targetBoundsName = globalColorPickerSvElement.getBoundingClientRect()
      ;editorCtx.colorPickerSaturation = clampNumber(
        (pointerEvent.clientX - targetBoundsName.left) / Math.max(1, targetBoundsName.width),
        0,
        1,
      );
      editorCtx.colorPickerBrightness =
          1 - clampNumber((pointerEvent.clientY - targetBoundsName.top) / Math.max(1, targetBoundsName.height), 0, 1);
      closeAllDropdownMenus();
    }
    globalColorPickerSvElement.addEventListener('pointerdown', (layoutAction: any) => {
      editorCtx.activeColorInputElement &&
        (layoutAction.preventDefault(),
        (editorCtx.colorPickerDragPointerId = layoutAction.pointerId),
        globalColorPickerSvElement.setPointerCapture(layoutAction.pointerId),
        entryStateHandler(layoutAction))
    })
    globalColorPickerSvElement.addEventListener('pointermove', (onEditorLayoutWindowResize: any) => {
      onEditorLayoutWindowResize.pointerId === editorCtx.colorPickerDragPointerId &&
        entryStateHandler(onEditorLayoutWindowResize)
    })
    globalColorPickerSvElement.addEventListener('pointerup', (bindInspectorScrollSection: any) => {
      bindInspectorScrollSection.pointerId === editorCtx.colorPickerDragPointerId &&
        ((editorCtx.colorPickerDragPointerId = null),
        globalColorPickerSvElement.releasePointerCapture(bindInspectorScrollSection.pointerId))
    })
    globalColorPickerHueRangeInputElement.addEventListener('input', () => {
      editorCtx.activeColorInputElement &&
        ((editorCtx.colorPickerHue = clampNumber(Number(globalColorPickerHueRangeInputElement.value), 0, 360)),
        closeAllDropdownMenus())
    })
    globalColorPickerHexTextInputElement.addEventListener('input', () => {
      const rawValueState = normalizedHexColor(globalColorPickerHexTextInputElement.value)
      rawValueState && openEntityPicker(rawValueState, true)
    })
    globalColorPickerHexTextInputElement.addEventListener('change', () => {
      const numericValueState = normalizedHexColor(globalColorPickerHexTextInputElement.value)
      numericValueState
        ? openEntityPicker(numericValueState, true)
        : editorCtx.activeColorInputElement &&
          (globalColorPickerHexTextInputElement.value = String(
            editorCtx.activeColorInputElement.value || '',
          ).toUpperCase())
    })
    const readEditorLayoutMetricsHandler = () => {
      if (!editorCtx.activeColorInputElement) return
      const shellWidthState = clampNumber(Number(globalColorPickerRedInputElement.value), 0, 255),
        columnGapWidthState = clampNumber(Number(globalColorPickerGreenInputElement.value), 0, 255),
        overheadWidthState = clampNumber(Number(globalColorPickerBlueInputElement.value), 0, 255)
      ;[shellWidthState, columnGapWidthState, overheadWidthState].every(Number.isFinite) &&
        openEntityPicker(rgbToHex(shellWidthState, columnGapWidthState, overheadWidthState), true)
    }
    for (const onInspectorScroll of [
      globalColorPickerRedInputElement,
      globalColorPickerGreenInputElement,
      globalColorPickerBlueInputElement,
    ])
      {
        onInspectorScroll.addEventListener('input', readEditorLayoutMetricsHandler);
        onInspectorScroll.addEventListener('change', readEditorLayoutMetricsHandler);
      }
    globalColorPickerCopyButtonElement.addEventListener('click', async () => {
      if (editorCtx.activeColorInputElement)
        try {
          await copyTextToClipboard(String(editorCtx.activeColorInputElement.value || '').toUpperCase());
          window.clearTimeout(editorCtx.colorPickerCopyResetTimer);
          globalColorPickerCopyButtonElement.classList.add('copied');
          editorCtx.colorPickerCopyResetTimer = window.setTimeout(
              () => globalColorPickerCopyButtonElement.classList.remove('copied'),
              1200,
            );
        } catch (popupEntityScrollMenuElement: any) {
          handleOperationError(popupEntityScrollMenuElement)
        }
    })
    globalColorPickerPasteButtonElement.addEventListener('click', async () => {
      if (editorCtx.activeColorInputElement)
        try {
          const panelElementState = await navigator.clipboard.readText(),
            panelWidthState = normalizedHexColor(panelElementState)
          if (!panelWidthState) throw new Error('剪贴板中没有可用的十六进制颜色值。')
          ;globalColorPickerHexTextInputElement.value = panelWidthState.toUpperCase();
          openEntityPicker(panelWidthState, true);
          globalColorPickerPasteButtonElement.classList.add('copied');
          window.setTimeout(() => globalColorPickerPasteButtonElement.classList.remove('copied'), 1200);
        } catch (onWindowResize: any) {
          handleOperationError(onWindowResize)
        }
    })
    document.addEventListener(
      'click',
      (onSaveButtonClick) => {
        const metricsElement = (onSaveButtonClick.target as Element).closest('button')
        if (!metricsElement) return
        let isNavigator = false
        ;[
          navigationIconButtonElement,
          ibeIconButtonElement,
          iconButtonIconButtonElement,
          titleButtonIconButtonElement,
          lightStatisticsIconButtonElement,
        ].includes(metricsElement)
          ? (isNavigator = onPopupListContextmenu(metricsElement))
          : metricsElement === lightStatisticsEntityButtonElement
            ? (isNavigator = openLightStatisticsCopyBackupPicker())
            : metricsElement.matches('[data-popup-entity-button]')
              ? (isNavigator = openPopupEntityCopyBackupPicker(metricsElement))
              : metricsElement === popupModuleEntityButtonElement
                ? (isNavigator = onPopupModuleCancelButtonClick())
                : [imageAssetButtonElement, ibeAssetButtonElement].includes(metricsElement)
                  ? (isNavigator = onPopupModuleClimateDeviceTypeClick(metricsElement))
                  : (isNavigator = openEntityCopyBackupPicker(metricsElement));
        isNavigator && (onSaveButtonClick.preventDefault(), onSaveButtonClick.stopImmediatePropagation());
      },
      true,
    )
    editorResources.on(document, 'pointerdown', (onDisplayDevicesCloseButtonClick) => {
      globalColorPickerElement.hidden ||
        globalColorPickerElement.contains(onDisplayDevicesCloseButtonClick.target) ||
        onDisplayDevicesCloseButtonClick.target === editorCtx.activeColorInputElement ||
        setWorkspaceHasProject()
    })
    const editorBodyObserver = new MutationObserver((records) => {
      // 离开编辑器时 `teardownEditor` 是异步的（先 flush 未保存改动再释放资源）：这段时间
      // 观察器还挂在 body 上，新建的 `/3d-studio` DOM 会被误当作编辑器节点增强，出现重复
      // 步进箭头 / 重复下拉框。编辑器根已卸载就直接退出；新旧页面并存的瞬间只处理仍在
      // 编辑器根或编辑器自有 body 弹窗里的节点，跳过 `.studio-chrome-root`。
      const editorRootElement = document.querySelector('.editor-chrome-root')
      if (!editorRootElement?.isConnected) return
      const studioRootElement = document.querySelector('.studio-chrome-root')
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement)) continue
          if (
            node.closest('.studio-chrome-root') ||
            (!editorRootElement.contains(node) &&
              studioRootElement &&
              !node.closest(
                '.i3d-editor, dialog.settings-dialog, .popup-related-entity-dialog, .editor-paged-picker, .editor-paged-picker-dialog',
              ))
          )
            continue
          // 先按选择器筛一遍，避免给无关节点（文本/布局壳层）反复跑三条 querySelectorAll 链。
          // `.i3d-editor` / i3d 子弹窗里的 select 由 runtime 的 select-controls 统一接管；
          // 这里再装饰会套出两层 `.custom-select`（界面上出现两个重复下拉框）。
          if (
            (node.matches('select') || node.querySelector('select')) &&
            !node.closest(".i3d-editor, dialog[class*='i3d-'], .studio-select, hb-choice, .i3d-climate-picker")
          ) {
            selectableEntities(node)
          }
          if (node.matches('input[type="color"]') || node.querySelector('input[type="color"]')) {
            destroyDashboardPreview(node)
          }
          if (
            node.matches(
              'input[type="number"], input[type="range"], .inspector-form, .i3d-editor, .i3d-vacuum-map-editor',
            ) ||
            node.querySelector('input[type="number"], input[type="range"]')
          ) {
            formatLastSeen(node)
          }
        }
      }
    })
    // 设备配置 / 外观 / 安防 / 人物路线 / 扫地机底图等弹窗由各配置模块直接挂到 document.body，
    // 只观察 editorRootElement 会漏掉这些弹窗里的数字输入；统一观察 body 才能把步进器补齐。
    editorBodyObserver.observe(document.body, {
      childList: true,
      subtree: true,
    })
    editorResources.observe(editorBodyObserver)
    deferHiddenEditorDialogs()
    setEditorMode('edit')
    for (const disposePoll of [
      schedulePoll(
        'studio-editor-refresh',
        () => {
          actionDraftDocument().catch(() => {})
          triggerKey().catch(() => {})
        },
        15000,
      ),
      schedulePoll(
        'studio-asset-catalog',
        () => {
          pollAssetCatalogVersion().catch(() => {})
        },
        30000,
      ),
    ])
      editorResources.track(disposePoll, 'timers')
    // 页面恢复可见时的补跑已由 poll-scheduler 统一处理（可见即刻执行到期任务），这里不再重复注册，
    // 否则同一次切回标签页会把 draft / asset-catalog / key 三组请求各打两遍。
    Promise.all([
      reuseTokenForNewUrl(),
      triggerKey(),
      actionDraftDocument(),
      initialPagePath(),
      reloadAssetCatalog(),
      ensureEntitiesLoaded(),
    ])
      .then(() => renderComponentLists())
      .catch(handleOperationError)

    registerEditorCommandHandler((command) => {
      switch (command.type) {
        case 'undo':
          void entityLoadError('undo')
          break
        case 'redo':
          void entityLoadError('redo')
          break
        case 'save':
          void saveDraft()
          break
        case 'selectAll':
          selectAllPageComponents()
          break
        case 'copy':
          editorCtx.editorClipboardComponentIds = [...editorCtx.selectedComponentIdsSet]
          break
        case 'paste':
          if (editorCtx.editorClipboardComponentIds.length) {
            duplicateComponents(editorCtx.editorClipboardComponentIds, editorCtx.editorClipboardComponentIds[0])
          }
          break
        case 'delete':
          if (editorCtx.selectedComponentIdsSet.size) {
            deleteComponentIds([...editorCtx.selectedComponentIdsSet])
          }
          break
        case 'setZoom':
          applyEditorCanvasZoom(command.zoom)
          break
        case 'fitZoom':
          applyEditorCanvasZoom(1)
          break
        case 'setLeftCollapsed':
          document
            .querySelector('.editor-chrome-root')
            ?.classList.toggle('sc-shell--left-collapsed', !!command.collapsed)
          patchEditorFacadeState({ leftCollapsed: !!command.collapsed })
          window.dispatchEvent(new Event('resize'))
          break
        case 'setRightCollapsed':
          document
            .querySelector('.editor-chrome-root')
            ?.classList.toggle('sc-shell--right-collapsed', !!command.collapsed)
          patchEditorFacadeState({ rightCollapsed: !!command.collapsed })
          window.dispatchEvent(new Event('resize'))
          break
        case 'openFloorplan':
          navigateInShell('/3d-studio')
          break
        case 'align':
          alignSelectedComponents(command.mode)
          break
        default:
          break
      }
    })
    syncHistoryButtons()

    // ── 显式回收：引导体自己持有的句柄（全局注册由 legacy-scope 负责）
    return () => {
      stopAllOverflowScrollPreviews()
      runEditorTeardown({
        registerEditorCommandHandler: (handler) => registerEditorCommandHandler(handler),
        resources: editorResources,
        renderer: editorCtx.editorRenderer,
        clearRenderer: () => {
          editorCtx.editorRenderer = null
        },
        workspaceResizeObserver,
        documentElement: document.documentElement,
        documentListeners: [
          { type: 'pointerover', handler: onEditorPointerOverScrollPreview as EventListener },
          { type: 'pointerout', handler: onEditorPointerOutScrollPreview as EventListener },
          { type: 'pointerdown', handler: onEditorDocumentPointerDownDismissMenus as EventListener },
          { type: 'keydown', handler: onEditorDocumentKeydown as EventListener },
          { type: 'keyup', handler: onEditorDocumentKeyup as EventListener },
        ],
      })
    }
  })

  const disposeActiveEditor = () => {
    const disposables = new DisposeRegistry('editor-instance')
    disposables.register('innerCleanup', () => innerCleanup?.())
    // 无论显式回收是否成功，登记过的全局监听/定时器/观察器都必须释放
    disposables.register('scope', () => scope.dispose())
    disposables.register('facade', () => resetEditorFacade())
    disposables.register('recoverySaveAttempts', () => {
      recoverySaveAttempts = []
    })
    disposables.register('inspectorState', () => disposeInspectorState())
    disposables.dispose()
  }
  activeEditorController = {
    dispose: disposeActiveEditor,
    getRecoverySaveAttempts: () => recoverySaveAttempts,
    setRecoverySaveAttempts,
  }
  } catch (error) {
    try {
      innerCleanup?.()
    } catch {
      /* 引导中途失败：清理阶段自身的异常不遮蔽原始错误 */
    }
    try {
      scope.dispose()
    } finally {
      activeEditorController = null
      resetEditorFacade()
      recoverySaveAttempts = []
    }
    throw error
  }
}

/** 回收仪表盘编辑器（`/studio/editor`）：释放渲染器、观察者与引导期登记的全局副作用。 */
export function teardownEditor(): void {
  const controller = activeEditorController
  activeEditorController = null
  controller?.dispose()
}
