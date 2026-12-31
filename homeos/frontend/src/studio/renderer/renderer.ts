import type { PanelRenderer as PanelRendererContract } from './renderer-types'
import {
  cameraRecordNeedsHlsPrewarm,
  componentFamiliesForDocument,
  ensureRegistryComponents,
  prefetchRegistryComponentsIdle,
  iconButtonEffectLightVisualAwaiting,
  iconButtonEffectLightVisualState,
  prewarmCameraMedia,
  renderRegisteredComponent,
  setBuiltinAssetVersions,
  staticAssetImageSource,
} from './registry/index'
import { onPageCacheResume, onPageCacheSuspend } from '../../core/page-cache-lifecycle'
import { createDashboardFonts, reportDashboardFontError } from '../shared/dashboard-fonts'
import { randomUUID } from '@/core/base/random-uuid'
import { readLocalStorageJson, writeLocalStorageJson } from '@/core/base/local-storage'
import { attachDayNightRuntime } from './day-night-runtime'
import { dashboardColor, effectivePopupTheme } from '@/studio/shared/day-night/appearance'
import { includeSun } from '@/studio/shared/day-night/phase'

import { applyXiaomiDeviceProfile, resolveXiaomiDeviceProfile } from '../platform/entity-role-profiles'
import { relatedPopupContext } from '../shared/related-entities'
import { entityPowerTarget } from './entity-power'
import { ICON_VISIBILITY_VIRTUAL_KIND, parseVirtualEntityId } from '../shared/virtual-entities'
import {
  airflowCanvasOffsetBounds,
  airflowLayerGeometry,
  groupedComponentLocalDelta,
  rotateMultiSelectionTransforms,
} from './geometry/transform-geometry'
import {
  componentHostZIndex,
  effectCroppedLayerGeometry,
  effectLayerDimensions,
  effectReferenceImageTransform,
  normalizeIconButtonEffectComponent,
} from './geometry/effect-geometry'
import {
  LIGHT_DETAIL_PRESET_DEFINITIONS,
  LIGHT_PRESET_MAXIMUM_HOLD_MS,
  LIGHT_PRESET_MINIMUM_HOLD_MS,
  LIGHT_PRESET_STABLE_CONFIRMATION_MS,
  UNSUPPORTED_LIGHT_VISUAL_BRIGHTNESS_PERCENT,
  UNSUPPORTED_LIGHT_VISUAL_TEMPERATURE_KELVIN,
  hsToRgbColor,
  lightColorRgb,
  lightColorHs,
  lightControlModes,
  lightControlMode,
  lightColorPickerHsFromPoint,
  lightColorPickerPointFromHs,
  lightColorServiceData,
  lightPresetBrightnessServiceData,
  lightPresetPendingDecision,
  lightRealtimeCapabilities,
  lightSupportsColor,
  lightVisualValueForCapability,
  relativeLightColorTemperature,
  rgbToHsColor,
} from '@/studio/shared/device'
import { entityMetadataIsAvailable, waterHeaterCapabilities } from '@/studio/shared/device'
import {
  relatedVacuumBatteryEntity,
  vacuumActionService,
  vacuumBatteryPercent,
  vacuumSupportedActions,
} from '@/studio/shared/device'
import {
  airerDevicePosition,
  airerPositionCalibration,
  airerPresentationPosition,
  airerPresentationPositionForState,
  airerReportedPosition,
  airerVisualDrop,
  coverComponentIsAirer,
  coverMotorIsReversedForComponent,
  coverPendingDisplayPosition,
  coverPositionReachedTarget,
  coverToggleServiceForComponent,
  dreamCurtainBladeLabel,
  dreamCurtainIsRetracted,
  dreamCurtainStatusText,
  dreamCurtainToggleService,
  learnAirerPositionCalibration,
  relatedAirerCurrentPositionSensor,
  relatedAirerLightEntity,
  relatedAirerMotorActionEntities,
  relatedAirerMotorSpeedSensor,
  relatedAirerPositionNumberEntity,
  relatedWaterHeaterEntities,
  waterHeaterRelatedEntityLabel,
} from './controls/cover-runtime'
import { runtimeDialogUsesStableMotion } from './dialog-motion'
import {
  EntityRequestPolicy,
  HistoryRefreshCoordinator,
  RuntimeEffectImageLoader,
  RuntimeStaticImageCache,
  RuntimeVacuumMapImagePreloader,
  historyRequestStillRelevant,
} from './caches'
import { collectComponents, lineChartRuntimeStateNeedsHydration, syncedLineChartProperties } from './document'
import {
  type PanelRendererOptions,
  type RendererDetailsStateSync,
  type ComponentControllerElement,
  type ComponentPayload,
} from './renderer-types'
import { componentDialogTitle, entityHydrationMessage } from './renderer-primitives'
import { displaySuspended, observeDisplayVisibility, saverActive } from './display-visibility'
import * as geometryMethods from './renderer-geometry'
// 面板 mixin 方法按功能域拆分（panel-controls / panel-details / panel-popups / panel-runtime / panel-selection 五个接缝，各自只被本文件引用）。
import { createCapabilityDetailsControls } from './control-renderers'
import { createClimateDetailsControls } from './control-renderers'
import { createCoverDetailsControls } from './control-renderers'
import { createLightDetailsControls } from './control-renderers'
import { createWaterHeaterExtensionControls } from './control-renderers'
import { connectRuntime, resumeRuntime, suspendRuntime, updateRuntimeChartHints } from './runtime-panels'
import { renderComponent } from './render-component'
import { showAirPurifierDetails } from './details'
import { showCustomPopup } from './popups'
import { showEntityDetails } from './details'
import { showWeatherForecast } from './popups'
import { showTimeCalendar } from './popups'
import { showScenePopup } from './popups'
import { showPresenceDetails } from './details'
import { showVacuumDetails } from './details'
import { domElement } from '@/studio/shared/util/dom'
import {
  startComponentsScale,
  startComponentsRotate,
  startComponentMove,
  startDoorWindowPerspective,
  startAirflowMove,
  startAirflowScale,
  startAirflowRotate,
  startComponentScale,
  startComponentRotate,
} from './selection'
import {
  createComponentSelectionOverlay,
  createAirflowSelectionOverlay,
  syncAirflowLayerGeometry,
  appendEffectSelectionBounds,
  syncComponentSelectionOverlay,
  appendTransformHandles,
  withSelectionMeasurementHost,
  selectionElementIsVisible,
  selectionElementBox,
  applyDoorWindowPerspective,
  updateDoorWindowPerspectiveHandles,
  appendDoorWindowPerspectiveHandles,
  updateAirflowHandleScale,
  updateSelectionBoundsGeometry,
  updateTransformHandleScale,
} from './selection'
import {
  updateAirConditionerButtonSelectionBounds,
  updateDeviceButtonSelectionBounds,
  updateTitleButtonSelectionBounds,
  updateLightStatisticsSelectionBounds,
  updateTextSelectionBounds,
  updateImageSelectionBounds,
} from './selection'
import {
  scheduleInteraction3dPrewarm,
  cancelInteraction3dPrewarm,
  releaseRetainedInteraction3d,
  INTERACTION3D_RETAIN_TTL_MS,
  cleanupRenderedComponent,
  pruneComponentVisibility,
  registerRuntimeStateHandler,
  registerHistoryChartRefresher,
  applyRuntimeStateHandlers,
  pushEventLogWallEntries,
  runtimeEntityIdsForComponent,
  indexRuntimeComponent,
  unindexRuntimeComponent,
  runtimeComponentContent,
  refreshRuntimeComponent,
  refreshEditorComponent,
  refreshRuntimeComponents,
  applyEditorComponentUpdates,
  scheduleRuntimeRender,
  refreshVacuumMapEntity,
  disconnectRuntime,
  scheduleRuntimeHydrationRetry,
  refreshHistorySeries,
  scheduleHistoryRetry,
  refreshHistorySeriesPass,
} from './runtime-panels'
import {
  popupComponentForEntity,
  showActionPopup,
  showCapabilityDetails,
  showMediaPlayerDetails,
  createBathHeaterLightControl,
  showElectricBedLoadingDetails,
  showElectricBedDetails,
  openInteraction3dVacuumDetails,
} from './popups'
import {
  browseMedia,
  createMediaBrowserControl,
  openInteraction3dCameraPreview,
  showCameraPreview,
} from './control-renderers'
import {
  registerRuntimeDialogScale,
  updateRuntimeDialogScale,
  clearRuntimeDialogScale,
  closeRuntimeDialog,
  bindRuntimeDialogOutsideDismiss,
} from './popups'
import { disposeAllRuntimeDialogs } from './runtime-dialog-focus'
import {
  bindRuntimeActions,
  triggerRuntimeAction,
  previewAction,
  dispatchAction,
  callEntityService,
  guardTouchNavigationClick,
} from './runtime-panels'
import { optimisticStateIsConfirmed, updateOptimisticToggleVisuals, applyOptimisticToggle } from './runtime-panels'
export { setBuiltinAssetVersions }
export { airflowCanvasOffsetBounds, airflowLayerGeometry, groupedComponentLocalDelta, rotateMultiSelectionTransforms }
export {
  componentHostZIndex,
  effectCroppedLayerGeometry,
  effectLayerDimensions,
  effectReferenceImageTransform,
  normalizeIconButtonEffectComponent,
}
export {
  LIGHT_DETAIL_PRESET_DEFINITIONS,
  LIGHT_PRESET_MAXIMUM_HOLD_MS,
  LIGHT_PRESET_MINIMUM_HOLD_MS,
  LIGHT_PRESET_STABLE_CONFIRMATION_MS,
  UNSUPPORTED_LIGHT_VISUAL_BRIGHTNESS_PERCENT,
  UNSUPPORTED_LIGHT_VISUAL_TEMPERATURE_KELVIN,
  hsToRgbColor,
  lightColorRgb,
  lightColorHs,
  lightControlModes,
  lightControlMode,
  lightColorPickerHsFromPoint,
  lightColorPickerPointFromHs,
  lightColorServiceData,
  lightPresetBrightnessServiceData,
  lightPresetPendingDecision,
  lightRealtimeCapabilities,
  lightSupportsColor,
  lightVisualValueForCapability,
  relativeLightColorTemperature,
  rgbToHsColor,
}
export { relatedVacuumBatteryEntity, vacuumActionService, vacuumBatteryPercent, vacuumSupportedActions }
export {
  airerDevicePosition,
  airerPositionCalibration,
  airerPresentationPosition,
  airerPresentationPositionForState,
  airerReportedPosition,
  airerVisualDrop,
  coverComponentIsAirer,
  coverMotorIsReversedForComponent,
  coverPendingDisplayPosition,
  coverPositionReachedTarget,
  coverToggleServiceForComponent,
  dreamCurtainBladeLabel,
  dreamCurtainIsRetracted,
  dreamCurtainStatusText,
  dreamCurtainToggleService,
  learnAirerPositionCalibration,
  relatedAirerCurrentPositionSensor,
  relatedAirerLightEntity,
  relatedAirerMotorActionEntities,
  relatedAirerMotorSpeedSensor,
  relatedAirerPositionNumberEntity,
  relatedWaterHeaterEntities,
  waterHeaterRelatedEntityLabel,
}
export { runtimeDialogUsesStableMotion }
export {
  HistoryRefreshCoordinator,
  RuntimeEffectImageLoader,
  RuntimeStaticImageCache,
  RuntimeVacuumMapImagePreloader,
  historyRequestStillRelevant,
}
export { lineChartRuntimeStateNeedsHydration, syncedLineChartProperties }
export interface PanelRenderer extends PanelRendererContract {}
export class PanelRenderer {
  declare container: HTMLElement
  declare viewport: HTMLElement
  declare canvas: HTMLElement
  declare options: PanelRendererOptions
  declare renderNamespace: string
  /** 仪表盘文档（页面集合的业务对象），不是 window.document。 */
  declare document: any
  declare page: any
  declare states: Map<any, any>
  declare virtualEntityStates: Map<any, any>
  declare entityMetadata: Map<any, any>
  declare deviceMetadata: Map<any, any>
  declare entityCatalogReady: boolean
  /** 设备目录的来源标识（与 `runtime_source_identity` 同口径）。 */
  declare entityCatalogSource: string
  declare entityTranslations: Record<string, any>
  declare historySeries: Map<any, any>
  declare historySeriesCache: Map<any, any>
  declare historyFetches: Set<any>
  declare historyRefreshCoordinator: HistoryRefreshCoordinator
  declare historyRequestPolicy: EntityRequestPolicy
  declare historyAbortControllers: Set<AbortController>
  declare historyRetryTimer: number
  declare historyRetryAttempt: number
  declare historyDocumentGeneration: number
  declare historySourceGeneration: number
  declare historyPopupGeneration: number
  declare historyChartRefreshers: Set<any>
  declare historyPollTimer: number
  declare runtimeStateHandlers: Map<any, any>
  declare runtimeRenderEntityIds: Set<string>
  declare runtimeRenderTimer: number
  declare eventLogWallComponentIds: Set<any>
  declare runtimeStaticImageCache: RuntimeStaticImageCache
  declare runtimeEffectImageLoader: RuntimeEffectImageLoader
  declare runtimeVacuumMapImagePreloader: RuntimeVacuumMapImagePreloader
  declare vacuumMapEntityIds: Set<string>
  declare cleanups: (() => void)[]
  declare componentCleanups: Map<any, any>
  declare cameraCleanups: Map<any, any>
  declare runtimeEntityComponentIndex: Map<any, any>
  declare componentParentIds: Map<any, any>
  declare componentHosts: Map<any, any>
  declare componentRecords: Map<any, any>
  declare componentAirflowLayers: Map<any, any>
  declare componentEffectLayers: Map<any, any>
  declare componentSelectionOverlays: Map<any, any>
  declare componentSelectionLayers: Map<any, any>
  declare componentPreviewStates: Map<any, any>
  declare themeVariableNames: Set<string>
  /** 仪表盘全局字体：首次 render 时创建，destroy 时释放。 */
  declare dashboardFonts: ReturnType<typeof createDashboardFonts> | null
  declare detailsStateSync: RendererDetailsStateSync | null
  declare sceneActionRequests: any
  declare detailsDialog: any
  declare activePopupId: string | null
  declare activeGroupId: string | null
  declare selectedComponentId: string | null
  declare selectedComponentIds: Set<string>
  declare replacingDocument: boolean
  declare pendingEntityDetails: any
  declare runtimeDialogScaleContext: any
  declare socket: WebSocket | null
  declare runtimeSubscription: any
  declare socketGeneration: number
  declare reconnectTimer: number | null
  declare reconnectAttempt: number
  /** 实时通道「静默看门狗」：超过阈值没有任何数据帧就主动重连（见 runtime-connect）。 */
  declare runtimeWatchdogTimer: number | null
  declare runtimeHydrationRetryTimer: number | null
  declare runtimeHydrationRetryAttempt: number
  declare lastRuntimeResumeAt: number
  declare runtimeEntityLimitSignature: string
  declare removedRuntimeEntityIds: Set<string>
  declare clearTouchNavigationClick: (() => void) | null
  declare pendingOptimisticStates: Map<any, any>
  declare confirmedLightVisualStates: Map<any, any>
  declare destroyed: boolean
  declare runtimeSnapshotReady: boolean
  /** HA 中枢是否在线（由 `/ws/runtime` 的 ha_status 帧驱动；连接建立不等于 HA 在线）。 */
  declare runtimeHaConnected: boolean
  declare resizeObserver: ResizeObserver
  declare boundResize: () => void
  declare boundReconnect: () => void
  declare boundVisibilityChange: (changeEvent?: Event) => void
  declare boundScreensaverChange: () => void
  declare boundPageCacheSuspend: () => void
  declare boundPageCacheResume: () => void
  declare unbindPageCacheSuspend: () => void
  declare unbindPageCacheResume: () => void
  declare unwatchDisplay: (() => void) | null
  declare runtimeSuspended: boolean
  declare appliedScaleX: number
  declare appliedScaleY: number
  declare stagePrewarmTimer: ReturnType<typeof setTimeout> | null
  declare stagePrewarmIdleCancel: (() => void) | null
  declare retainedInteraction3d: any
  declare prewarmingStageId: string | null
  constructor(rootContainerElement: HTMLElement, rendererOptions: PanelRendererOptions = {}) {
    this.container = rootContainerElement
    this.options = {
      ...rendererOptions,
      onError: (errorObject) => {
        window.HomeOSLog?.error!(errorObject, {
          phase: 'runtime-operation',
        }),
          rendererOptions.onError?.(errorObject)!
      },
    }
    this.renderNamespace = 'renderer-' + randomUUID().replace(/[^a-z0-9]/gi, '')
    this.document = null
    this.page = null
    this.states = rendererOptions.runtimeStateCache instanceof Map ? rendererOptions.runtimeStateCache : new Map()
    this.virtualEntityStates =
      rendererOptions.virtualEntityStateCache instanceof Map ? rendererOptions.virtualEntityStateCache : new Map()
    this.entityMetadata = new Map()
    this.deviceMetadata = new Map()
    this.entityCatalogReady = false
    this.entityTranslations = {}
    this.historySeries = new Map()
    this.historySeriesCache =
      rendererOptions.historySeriesCache instanceof Map ? rendererOptions.historySeriesCache : new Map()
    this.historyFetches = new Set()
    this.historyRefreshCoordinator = new HistoryRefreshCoordinator()
    this.historyRequestPolicy = new EntityRequestPolicy()
    this.historyAbortControllers = new Set()
    this.historyRetryTimer = 0
    this.historyRetryAttempt = 0
    this.historyDocumentGeneration = 0
    this.historySourceGeneration = 0
    this.historyPopupGeneration = 0
    this.historyChartRefreshers = new Set()
    this.runtimeStateHandlers = new Map()
    this.runtimeRenderEntityIds = new Set()
    this.runtimeRenderTimer = 0
    this.eventLogWallComponentIds = new Set()
    this.runtimeStaticImageCache = new RuntimeStaticImageCache({
      maxConcurrent: 2,
      maxDecoded: 32,
      idleDelay: 120,
    })
    this.runtimeEffectImageLoader = new RuntimeEffectImageLoader({
      maxConcurrent: 4,
      idleDelay: 160,
    })
    this.runtimeVacuumMapImagePreloader = new RuntimeVacuumMapImagePreloader({
      maxConcurrent: 1,
    })
    this.vacuumMapEntityIds = new Set()
    this.cleanups = []
    this.componentCleanups = new Map()
    this.cameraCleanups = new Map()
    this.runtimeEntityComponentIndex = new Map()
    this.componentParentIds = new Map()
    this.componentHosts = new Map()
    this.componentRecords = new Map()
    this.componentAirflowLayers = new Map()
    this.componentEffectLayers = new Map()
    this.componentSelectionOverlays = new Map()
    this.componentSelectionLayers = new Map()
    this.componentPreviewStates = new Map()
    this.themeVariableNames = new Set()
    this.detailsStateSync = null
    this.activePopupId = null
    this.replacingDocument = false
    this.pendingEntityDetails = null
    this.runtimeDialogScaleContext = null
    this.selectedComponentId = null
    this.selectedComponentIds = new Set()
    this.activeGroupId = null
    this.socket = null
    this.runtimeSubscription = null
    this.socketGeneration = 0
    this.reconnectTimer = null
    this.reconnectAttempt = 0
    this.runtimeWatchdogTimer = null
    this.runtimeSuspended = false
    this.runtimeHaConnected = false
    this.runtimeHydrationRetryTimer = null
    this.runtimeHydrationRetryAttempt = 0
    this.lastRuntimeResumeAt = 0
    this.runtimeEntityLimitSignature = ''
    this.removedRuntimeEntityIds = new Set()
    this.clearTouchNavigationClick = null
    this.stagePrewarmTimer = null
    this.stagePrewarmIdleCancel = null
    this.pendingOptimisticStates = new Map()
    this.confirmedLightVisualStates = new Map()
    this.destroyed = false
    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(rootContainerElement)
    this.boundResize = () => this.resize()
    this.boundReconnect = () => {
      this.historyRequestPolicy.resume(),
        this.refreshHistorySeries(),
        !this.destroyed && (!this.socket || this.socket.readyState >= WebSocket.CLOSING) && this.connectRuntime()
    }
    this.boundVisibilityChange = (changeEvent?: Event) => {
      if (displaySuspended()) {
        for (const runtimeAbortController of this.historyAbortControllers) runtimeAbortController.abort('lifecycle')
        window.clearTimeout(this.historyRetryTimer), (this.historyRetryTimer = 0)
      }
      if (document.visibilityState === 'hidden') {
        this.suspendCameraMedia()
        cancelInteraction3dPrewarm(this)
        this.releaseRetainedInteraction3d()
      }
      if (document.visibilityState === 'visible' && !saverActive()) {
        this.resumeCameraMedia()
        this.document && this.scheduleInteraction3dPrewarm()
        const now = Date.now()
        this.document &&
          now - this.lastRuntimeResumeAt >= 1500 &&
          !this.options.displayConnection &&
          changeEvent?.type !== 'hb-screensaver-change' &&
          ((this.lastRuntimeResumeAt = now),
          this.connectRuntime({
            force: true,
          })),
          this.refreshHistorySeries()
      }
    }
    this.boundScreensaverChange = () => {
      if (saverActive() || this.destroyed || !this.runtimeRenderEntityIds.size) return
      const pendingEntityIds = [...this.runtimeRenderEntityIds]
      this.runtimeRenderEntityIds.clear()
      this.refreshRuntimeComponents(pendingEntityIds)
    }
    this.boundPageCacheSuspend = () => this.suspendRuntime()
    this.boundPageCacheResume = () => this.resumeRuntime()
    this.unbindPageCacheSuspend = onPageCacheSuspend(this.boundPageCacheSuspend)
    this.unbindPageCacheResume = onPageCacheResume(this.boundPageCacheResume)
    // 历史轮询仅在页面可见且当前存在历史曲线控件时触发，隐藏或无关页面不空转/不发请求。
    this.historyPollTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden' || saverActive() || !this.document || !this.historyChartRefreshers.size)
        return
      this.refreshHistorySeries()
    }, 30000)
    window.visualViewport?.addEventListener('resize', this.boundResize)
    window.addEventListener('orientationchange', this.boundResize)
    window.addEventListener('online', this.boundReconnect)
    this.unwatchDisplay = observeDisplayVisibility(document, this.boundVisibilityChange)
    document.addEventListener('hb-screensaver-change', this.boundScreensaverChange)
  }
  ['setDocument'](documentPayload: any, requestedPagePath: any = null, setDocumentOptions: any = {}) {
    this.destroyed = false
    const map = this.options.editable
        ? new Map(
            [...this.componentHosts].filter(
              ([componentIdKey, componentHostNode]) =>
                (this.componentRecords.get(componentIdKey)?.type === 'floorplan-auto-diagram' &&
                  componentHostNode.querySelector('.hb-floorplan-auto-diagram-preview')) ||
                (this.document?.projectId === documentPayload.projectId &&
                  this.componentRecords.get(componentIdKey)?.type === 'interaction3d' &&
                  componentHostNode.parentElement === this.canvas),
            ),
          )
        : null,
      replacingDocument = this.replacingDocument
    this.replacingDocument = true
    try {
      window.clearTimeout(this.historyRetryTimer)
      this.historyRetryTimer = 0
      this.historyRetryAttempt = 0
      window.clearTimeout(this.runtimeHydrationRetryTimer!)
      this.runtimeHydrationRetryTimer = null
      this.runtimeHydrationRetryAttempt = 0
      this.closeRuntimeDialog()
      this.runtimeStaticImageCache.stopped && this.runtimeStaticImageCache.reset()
      this.runtimeEffectImageLoader.stopped && this.runtimeEffectImageLoader.reset()
      this.runtimeVacuumMapImagePreloader.stopped && this.runtimeVacuumMapImagePreloader.reset()
      this.activePopupId = null
      for (const historyAbortController of this.historyAbortControllers) historyAbortController.abort('lifecycle')
      this.historyRequestPolicy.resume()
      this.historySeries.clear()
      this.historyFetches.clear()
      this.historyDocumentGeneration += 1
      this.historyPopupGeneration += 1
      this.removedRuntimeEntityIds.clear()
      // 渲染器把文档当只读输入（编辑变更由外部克隆后整份替换）；直接持有引用，省掉每次 setDocument 的整树 structuredClone。
      this.document = documentPayload
      const dayNightHint = setDocumentOptions?.dayNightHint || documentPayload?.dayNightHint
      const sunAvailable = includeSun(new Set(), documentPayload?.dayNight)
      attachDayNightRuntime(
        this,
        this.states?.get?.('sun.sun')?.state || (sunAvailable ? dayNightHint?.sunState : null) || null,
      )
      this.vacuumMapEntityIds = new Set(
        collectComponents(
          [
            ...(this.document.sharedComponents || []),
            ...this.document.pages.flatMap((documentPageRecord: any) => documentPageRecord.components || []),
          ],
          (vacuumMapComponent) => vacuumMapComponent.type === 'vacuum-map',
        )
          .map((imageEntityComponent) => String(imageEntityComponent.bindings?.entity?.entityId || ''))
          .filter((entityIdText) => entityIdText.startsWith('image.')),
      )
      const matchedPageRecord = this.document.pages.find(
          (searchedPageRecord: any) => searchedPageRecord.path === requestedPagePath,
        ),
        defaultPageRecord = this.document.pages.find(
          (defaultPathPageRecord: any) => defaultPathPageRecord.path === this.document.defaultPagePath,
        )
      if (
        ((this.page = matchedPageRecord || defaultPageRecord || this.document.pages[0]),
        this.render(map),
        this.preloadStaticImages(),
        !this.options.editable)
      ) {
        const filter = collectComponents(
          [
            ...(this.document.sharedComponents || []),
            ...this.document.pages.flatMap((cameraPageRecord: any) => cameraPageRecord.components || []),
          ],
          (cameraComponentRecord) => cameraRecordNeedsHlsPrewarm(cameraComponentRecord),
        )
          .map((cameraImageComponent) => String(cameraImageComponent.bindings?.entity?.entityId || ''))
          .filter(Boolean)
        prewarmCameraMedia(filter)
      }
      this.connectRuntime()
      this.refreshHistorySeries()
      // 组件族按草稿裁剪懒加载：展示端只要文档里出现的族；编辑器先加载当前文档所需族，
      // 其余族由空闲分片补齐（用户随时可插入任意类型），少数后到的类型靠这次补渲染兜住。
      const loadedDocument = this.document,
        pendingComponentFamilies = ensureRegistryComponents(componentFamiliesForDocument(loadedDocument))
      if (this.options.editable === true) prefetchRegistryComponentsIdle()
      pendingComponentFamilies.then(
        (newlyLoadedFamilies: string[]) => {
          // 只有「这次真的补到了新族」才重渲染：首帧已经画成占位框的控件需要被替换，已经就绪时重复重渲染只是白白多一次布局。
          this.destroyed ||
            this.document !== loadedDocument ||
            !newlyLoadedFamilies.length ||
            this.renderComponents(true)
        },
        (error: unknown) => {
          console.error('[panel-renderer] 组件族 chunk 加载失败', error)
        },
      )
    } finally {
      this.replacingDocument = replacingDocument
    }
  }
  ['refreshBuiltinAssets'](assetVersions: any[] = []) {
    const assetsChanged = setBuiltinAssetVersions(assetVersions)
    return (assetsChanged && this.document && (this.renderComponents(true), this.preloadStaticImages()), assetsChanged)
  }
  ['preloadStaticImages']() {
    if (!this.document || !this.page) return
    const collectPageImageSources = (pageRecord: any) =>
        collectComponents(
          pageRecord,
          (assetImageComponent) => assetImageComponent.type === 'image' && assetImageComponent.properties?.assetId,
        )
          .map((assetImageRecord) => staticAssetImageSource(assetImageRecord.properties.assetId))
          .filter(Boolean),
      sharedComponentById = new Map(
        (this.document.sharedComponents || []).map((sharedComponentRecord: any) => [
          sharedComponentRecord.id,
          sharedComponentRecord,
        ]),
      ),
      pageSharedComponents = (this.page.sharedComponentIds || [])
        .map((sharedComponentId: any) => sharedComponentById.get(sharedComponentId))
        .filter(Boolean),
      pageImageSources = collectPageImageSources([...(this.page.components || []), ...pageSharedComponents]),
      sharedImageSources = collectPageImageSources([
        ...(this.document.sharedComponents || []),
        ...this.document.pages.flatMap((documentPageEntry: any) => documentPageEntry.components || []),
      ])
    this.runtimeStaticImageCache.setSources(sharedImageSources, pageImageSources)
  }
  ['setEntityCatalog'](
    entityCatalogEntries: any[] = [],
    entityTranslations: Record<string, any> = {},
    deviceCatalogEntries: any[] = [],
    /** 设备目录的**来源标识**。切换 HA 时旧目录会先到一拍，记下来源就能在渲染前判断「这份目录是不是当前连接的」，避免混用两个来源。 */
    entityCatalogSource = '',
  ) {
    this.entityMetadata = new Map(
      (entityCatalogEntries || [])
        .map((entityCatalogEntry): [string, any] => [String(entityCatalogEntry.entityId || ''), entityCatalogEntry])
        .filter(([entityCatalogId]) => entityCatalogId),
    )
    this.deviceMetadata = new Map(
      (deviceCatalogEntries || [])
        .map((deviceCatalogEntry): [string, any] => [String(deviceCatalogEntry.deviceId || ''), deviceCatalogEntry])
        .filter(([deviceCatalogId]) => deviceCatalogId),
    )
    this.entityTranslations = entityTranslations && typeof entityTranslations == 'object' ? entityTranslations : {}
    this.entityCatalogSource = String(entityCatalogSource || '')
    this.entityCatalogReady = true
    this.tryOpenPendingEntityDetails()
    this.document &&
      (this.detailsStateSync?.refreshEntityCatalog?.(), this.renderComponents(true), this.connectRuntime())
  }
  ['deviceProfile'](runtimeEntityKey: any) {
    return resolveXiaomiDeviceProfile(runtimeEntityKey, this.entityMetadata, this.deviceMetadata, this.states)
  }
  ['runtimeEntityId'](entityIdValue: any) {
    return String(entityIdValue || '')
  }
  ['iconVisibilityPageKey']() {
    return String(this.page?.path || this.page?.id || 'current-page')
  }
  /** 图标可视化是否可见； */
  ['iconVisibilityState'](_iconVisibilityComponent: any = null) {
    return this.virtualEntityStates.get(this.iconVisibilityPageKey()) !== false
  }
  ['toggleVirtualEntity'](virtualEntityId: any) {
    const parsedVirtualEntity = parseVirtualEntityId(virtualEntityId)
    if (!parsedVirtualEntity || parsedVirtualEntity.kind !== ICON_VISIBILITY_VIRTUAL_KIND)
      throw new Error('虚拟实体不存在。')
    if (
      ![...this.componentRecords.values()].some(
        (iconEffectComponent) => iconEffectComponent.type === 'icon-button-effect',
      )
    )
      throw new Error('当前页面没有图标按钮（效果）。')
    const iconVisibilityPageKey = this.iconVisibilityPageKey(),
      isNextIconVisible = !this.iconVisibilityState()
    this.virtualEntityStates.set(iconVisibilityPageKey, isNextIconVisible)
    this.states.set(virtualEntityId, {
      entityId: virtualEntityId,
      state: isNextIconVisible ? 'on' : 'off',
      attributes: {} as Record<string, any>,
    })
    this.renderComponents(true)
  }
  ['waterHeaterDetailsReady'](waterHeaterEntityId: any) {
    const waterHeaterState = this.states.get(waterHeaterEntityId)
    return waterHeaterCapabilities(waterHeaterState?.newState || waterHeaterState).available
  }
  ['reportHydrationFailure'](entityIds: any, message?: string) {
    const hydrationSocketGeneration = this.socketGeneration,
      retryHydration = () => {
        hydrationSocketGeneration === this.socketGeneration &&
          !this.destroyed &&
          entityIds.some((entityId: any) => this.states.get(entityId)?.hydration === 'failed') &&
          this.connectRuntime({ force: true })
      }
    this.options.onHydrationFailure
      ? this.options.onHydrationFailure(retryHydration, message)
      : this.options.onError?.(new Error(message || '状态读取失败，请重试。'))
  }
  ['reportTerminalState'](terminalEntityId: any) {
    const terminalState = this.states?.get(terminalEntityId)
    if (terminalState?.hydration === 'failed') {
      this.reportHydrationFailure([terminalEntityId], entityHydrationMessage(terminalState))
      return true
    }
    if (terminalState?.hydration === 'missing') {
      this.options.onError?.(new Error(entityHydrationMessage(terminalState)))
      return true
    }
    return false
  }
  ['cancelPendingEntityDetails']() {
    this.pendingEntityDetails?.onEscape && window.removeEventListener('keydown', this.pendingEntityDetails.onEscape)
    window.clearTimeout(this.pendingEntityDetails?.timer)
    window.clearTimeout(this.pendingEntityDetails?.retryTimer)
    this.pendingEntityDetails = null
  }
  ['deferEntityDetailsUntilReady'](
    detailsComponentRecord: any,
    detailsPreviewEntry: any,
    deferReasonText = 'water-heater',
    popupActionRecord: any = null,
  ) {
    this.cancelPendingEntityDetails()
    const pendingDetailsRequest = {
        component: structuredClone(detailsComponentRecord),
        preview: detailsPreviewEntry,
        reason: deferReasonText,
        popupAction: popupActionRecord,
        retryTimer: null as any,
        timer: null as any,
        onEscape: null as any,
      },
      isCatalogDeferReason = deferReasonText === 'catalog' || deferReasonText === 'electric-bed-catalog'
    if (popupActionRecord && window.addEventListener) {
      pendingDetailsRequest.onEscape = (escapeEvent: KeyboardEvent) => {
        escapeEvent.key === 'Escape' &&
          this.pendingEntityDetails === pendingDetailsRequest &&
          this.cancelPendingEntityDetails()
      }
      window.addEventListener('keydown', pendingDetailsRequest.onEscape)
    } else if (isCatalogDeferReason && !popupActionRecord) {
      const retryPendingDetails = () => {
        if (this.pendingEntityDetails !== pendingDetailsRequest) return
        const runtimeEntityId = this.runtimeEntityId(pendingDetailsRequest.component?.bindings?.entity?.entityId)
        if (
          !this.entityCatalogReady ||
          (deferReasonText === 'electric-bed-catalog' &&
            this.deviceProfile(runtimeEntityId)?.deviceType !== 'electric-bed')
        ) {
          pendingDetailsRequest.retryTimer = window.setTimeout(retryPendingDetails, 260)
          return
        }
        this.cancelPendingEntityDetails()
        this.showEntityDetails(pendingDetailsRequest.component, {
          preview: pendingDetailsRequest.preview,
        })
      }
      pendingDetailsRequest.retryTimer = window.setTimeout(retryPendingDetails, 260)
    }
    pendingDetailsRequest.timer = window.setTimeout(
      () => {
        this.pendingEntityDetails === pendingDetailsRequest &&
          (this.cancelPendingEntityDetails(),
          isCatalogDeferReason &&
            this.detailsDialog?.classList.contains('electric-bed-loading-details') &&
            this.detailsDialog.close(),
          isCatalogDeferReason
            ? this.options.onError?.(new Error('设备信息正在加载，请稍后重试。'))
            : this.options.onError?.(new Error('热水器状态正在加载，请稍后重试。')))
      },
      isCatalogDeferReason ? 10000 : 3000,
    )
    this.pendingEntityDetails = pendingDetailsRequest
  }
  ['tryOpenPendingEntityDetails']() {
    const pendingEntityDetails = this.pendingEntityDetails
    if (!pendingEntityDetails) return false
    const pendingEntityRuntimeId = this.runtimeEntityId(pendingEntityDetails.component?.bindings?.entity?.entityId)
    if (!this.entityCatalogReady && pendingEntityDetails.reason !== 'water-heater') return false
    if (pendingEntityDetails.reason === 'water-heater') {
      if (this.reportTerminalState(pendingEntityRuntimeId)) {
        this.cancelPendingEntityDetails()
        return true
      }
      if (!this.waterHeaterDetailsReady(pendingEntityRuntimeId)) return false
    }
    if (
      pendingEntityDetails.reason === 'electric-bed-catalog' &&
      this.deviceProfile(pendingEntityRuntimeId)?.deviceType !== 'electric-bed'
    )
      return false
    this.cancelPendingEntityDetails()
    if (pendingEntityDetails.popupAction) {
      try {
        this.showActionPopup(pendingEntityDetails.component, pendingEntityDetails.popupAction, {
          preview: pendingEntityDetails.preview,
        })
      } catch (actionPopupError) {
        this.options.onError?.(actionPopupError)
      }
    } else
      this.showEntityDetails(pendingEntityDetails.component, {
        preview: pendingEntityDetails.preview,
      })
    return true
  }
  ['profiledComponent'](
    profiledEntityComponent: any,
    profiledEntityId = profiledEntityComponent?.bindings?.entity?.entityId || '',
  ) {
    return applyXiaomiDeviceProfile(
      profiledEntityComponent,
      this.deviceProfile(this.runtimeEntityId(profiledEntityId)) || this.deviceProfile(profiledEntityId),
    )
  }
  ['powerEntityId'](
    powerTargetComponent: any,
    powerTargetEntityId = powerTargetComponent?.bindings?.entity?.entityId || '',
  ) {
    const powerTargetRuntimeId = this.runtimeEntityId(powerTargetEntityId),
      deviceProfile = this.deviceProfile(powerTargetRuntimeId) || this.deviceProfile(powerTargetEntityId),
      resolvedPowerEntityId = entityPowerTarget(powerTargetRuntimeId, powerTargetComponent, deviceProfile)
    if (resolvedPowerEntityId !== powerTargetRuntimeId) return this.runtimeEntityId(resolvedPowerEntityId)
    const relatedPopupRelation = relatedPopupContext(
      powerTargetComponent,
      this.entityMetadata,
      this.deviceMetadata,
      this.states,
    )
    if (powerTargetComponent?.type !== 'air-conditioner' && relatedPopupRelation?.deviceType === 'bath-heater') {
      const siblingEntityRecord = relatedPopupRelation.siblings?.find(
        (lightEntityRecord) => lightEntityRecord.domain === 'light' && entityMetadataIsAvailable(lightEntityRecord),
      )
      if (siblingEntityRecord?.entityId) return this.runtimeEntityId(siblingEntityRecord.entityId)
    }
    return powerTargetRuntimeId
  }
  ['runtimePowerComponent'](
    runtimePowerSourceComponent: any,
    runtimePowerEntityId = runtimePowerSourceComponent?.bindings?.entity?.entityId || '',
  ) {
    const profiledComponent = this.profiledComponent(runtimePowerSourceComponent, runtimePowerEntityId),
      powerEntityRuntimeId = this.runtimeEntityId(runtimePowerEntityId),
      powerEntityId = this.powerEntityId(profiledComponent, runtimePowerEntityId)
    const runtimeComponent =
      !powerEntityId || (powerEntityId === powerEntityRuntimeId && powerEntityRuntimeId === runtimePowerEntityId)
        ? profiledComponent
        : {
            ...profiledComponent,
            bindings: {
              ...(profiledComponent.bindings || {}),
              entity: {
                entityId: powerEntityId,
              },
            },
            properties: {
              ...(profiledComponent.properties || {}),
              runtimePowerEntityId: powerEntityId,
            },
          }
    return this.dayNightRuntime?.component?.(runtimeComponent) || runtimeComponent
  }
  ['previewDashboardPhase'](phase: string) {
    this.options.editorWorkspace && this.dayNightRuntime?.request(phase)
  }
  ['updateDashboardColor']() {
    const phase = this.dayNightRuntime?.phase
    const color = dashboardColor(this.document, this.page, phase, this.dayNightRuntime?.painted)
    this.canvas.style.background = color
    if (phase) {
      this.viewport.dataset.dashboardPhase = phase
      this.viewport.style.setProperty('--hb-dashboard-background', color || '#10151a')
    } else if (this.viewport.dataset?.dashboardPhase) {
      delete this.viewport.dataset.dashboardPhase
      this.viewport.style.removeProperty('--hb-dashboard-background')
    }
  }
  ['runtimeDialogTheme']() {
    return effectivePopupTheme(
      this.document,
      this.page,
      this.dayNightRuntime?.phase ?? null,
      this.dayNightRuntime?.painted,
    )
  }
  ['navigate'](targetPagePath: any) {
    const targetPageRecord = this.document?.pages.find((pageCandidate: any) => pageCandidate.path === targetPagePath)
    targetPageRecord &&
      (targetPageRecord !== this.page && this.closeRuntimeDialog(),
      (this.page = targetPageRecord),
      window.clearTimeout(this.runtimeHydrationRetryTimer!),
      (this.runtimeHydrationRetryTimer = null),
      (this.runtimeHydrationRetryAttempt = 0),
      this.preloadStaticImages(),
      this.renderComponents(),
      this.connectRuntime(),
      this.refreshHistorySeries(),
      this.options.onPageChange?.(targetPageRecord))
  }
  ['setSelectedComponent'](selectedComponentIdValue: any) {
    this.setSelectedComponents(selectedComponentIdValue ? [selectedComponentIdValue] : [], selectedComponentIdValue)
  }
  ['setSelectedComponents'](nextSelectedIds: any, primarySelectedId: any = null) {
    this.selectedComponentIds = new Set(
      (nextSelectedIds || []).filter((existingSelectedId: any) => !!this.componentRecords.get(existingSelectedId)),
    )
    this.selectedComponentId = this.selectedComponentIds.has(primarySelectedId)
      ? primarySelectedId
      : this.selectedComponentIds.values().next().value || null
    this.syncSelection()
  }
  /** 运行时切换编辑态（`renderer.setEditable`）。不重建组件：已挂载的 3D 交互直接收到开关（bridge 退出视角/范围编辑并清掉弹窗预览），其余组件只更新编辑标记，避免切回浏览态后仍残留可拖拽把手。 */
  ['setEditable'](nextEditable: any) {
    const editableEnabled = nextEditable === true
    if (this.options.editable === editableEnabled) return
    this.options.editable = editableEnabled
    editableEnabled || (this.cancelPendingEntityDetails(), this.closeRuntimeDialog())
    this.releaseRetainedInteraction3d()
    for (const [hostedComponentId, hostedComponentElement] of this.componentHosts) {
      this.componentRecords.get(hostedComponentId)?.type === 'interaction3d' &&
        (hostedComponentElement.classList.toggle('editable', editableEnabled),
        hostedComponentElement.querySelector('.hb-interaction3d-host')?.setInteraction3dEditable?.(editableEnabled))
    }
  }
  ['setActiveGroup'](activeGroupIdValue: any = null) {
    this.activeGroupId =
      activeGroupIdValue && this.componentRecords.get(activeGroupIdValue)?.type === 'group' ? activeGroupIdValue : null
    this.syncActiveGroup()
  }
  ['syncActiveGroup']() {
    if (this.canvas) {
      this.canvas.classList.toggle('hb-editing-group', !!this.activeGroupId)
      for (const [groupComponentId, groupHostElement] of this.componentHosts)
        groupHostElement.classList.toggle(
          'hb-active-edit-group',
          groupComponentId === this.activeGroupId && groupHostElement.parentElement === this.canvas,
        )
    }
  }
  ['setComponentSelectionLayer'](layerComponentId: any, selectionLayerName = 'button') {
    layerComponentId &&
      (selectionLayerName === 'airflow'
        ? this.componentSelectionLayers.set(layerComponentId, 'airflow')
        : selectionLayerName === 'effect'
          ? this.componentSelectionLayers.set(layerComponentId, 'effect')
          : selectionLayerName === 'perspective'
            ? this.componentSelectionLayers.set(layerComponentId, 'perspective')
            : this.componentSelectionLayers.delete(layerComponentId),
      this.syncSelection())
  }
  ['setComponentPreviewState'](previewComponentId: any, previewStateValue = 'auto') {
    previewStateValue === 'on' || previewStateValue === 'off'
      ? this.componentPreviewStates.set(previewComponentId, previewStateValue)
      : this.componentPreviewStates.delete(previewComponentId)
    this.previewComponentProperties(previewComponentId)
  }
  ['previewComponentTransform'](transformComponentId: any, transformInput: Record<string, number> = {}) {
    const transformComponentRecord = this.componentRecords.get(transformComponentId),
      transformHostElement = this.componentHosts.get(transformComponentId)
    !transformComponentRecord ||
      !transformHostElement ||
      ((transformComponentRecord.position = {
        ...(transformComponentRecord.position || {}),
      }),
      (transformComponentRecord.style = {
        ...(transformComponentRecord.style || {}),
      }),
      Number.isFinite(transformInput.x) &&
        ((transformComponentRecord.position.x = transformInput.x),
        (transformHostElement.style.left = transformInput.x + 'px')),
      Number.isFinite(transformInput.y) &&
        ((transformComponentRecord.position.y = transformInput.y),
        (transformHostElement.style.top = transformInput.y + 'px')),
      Number.isFinite(transformInput.width) &&
        ((transformComponentRecord.position.width = transformInput.width),
        (transformHostElement.style.width = transformInput.width + 'px')),
      Number.isFinite(transformInput.height) &&
        ((transformComponentRecord.position.height = transformInput.height),
        (transformHostElement.style.height = transformInput.height + 'px')),
      Number.isFinite(transformInput.rotation) &&
        (transformComponentRecord.position.rotation = transformInput.rotation),
      Number.isFinite(transformInput.scale) && (transformComponentRecord.style.scale = transformInput.scale),
      (Number.isFinite(transformInput.rotation) || Number.isFinite(transformInput.scale)) &&
        (transformHostElement.style.transform =
          'rotate(' +
          Number(transformComponentRecord.position.rotation || 0) +
          'deg) scale(' +
          Number(transformComponentRecord.style.scale || 1) +
          ')'),
      this.syncComponentSelectionOverlay(transformComponentId),
      this.updateTransformHandleScale(transformHostElement, transformComponentRecord))
  }
  ['previewComponentProperties'](propertyComponentId: any, propertyOverrides: ComponentPayload = {}) {
    const propertyComponentRecord = this.componentRecords.get(propertyComponentId),
      propertyHostElement = this.componentHosts.get(propertyComponentId)
    if (!propertyComponentRecord || !propertyHostElement) return
    if (
      ((propertyComponentRecord.properties = {
        ...(propertyComponentRecord.properties || {}),
        ...propertyOverrides,
      }),
      propertyComponentRecord.type === 'camera' &&
        Object.hasOwn(propertyOverrides, 'label') &&
        this.detailsDialog?.dataset?.componentId === propertyComponentId)
    ) {
      const selector = this.detailsDialog.querySelector('.hb-camera-preview-heading strong')
      selector && (selector.textContent = componentDialogTitle(propertyComponentRecord, '摄像头实时预览'))
    }
    if (Number.isFinite(propertyOverrides.opacity)) {
      const imageComponentElement = propertyHostElement.querySelector('.hb-image-component')
      imageComponentElement &&
        (imageComponentElement.style.opacity = String(Math.max(0, Math.min(1, propertyOverrides.opacity))))
      const vacuumMapComponentElement = propertyHostElement.querySelector('.hb-vacuum-map-component')
      vacuumMapComponentElement &&
        (vacuumMapComponentElement.style.opacity = String(Math.max(0, Math.min(1, propertyOverrides.opacity))))
    }
    if (propertyComponentRecord.type === 'light-statistics') {
      this.refreshRuntimeComponent(propertyComponentId)
      return
    }
    const list = [
      'flow-line',
      'time',
      'date',
      'weather',
      'panel-frame',
      'icon-button-effect',
      'title-button',
      'icon-button',
      'device-button',
      'presence-sensor',
      'air-conditioner',
      'camera',
      'vacuum-map',
      'floorplan-auto-diagram',
      'line-chart',
      'percentage-bar',
      'scene-mode',
    ]
    if (this.options.editable && list.includes(propertyComponentRecord.type)) {
      this.refreshEditorComponent(propertyComponentId)
      return
    }
    if (
      [
        'flow-line',
        'time',
        'date',
        'weather',
        'line-chart',
        'percentage-bar',
        'panel-frame',
        'icon-button-effect',
        'title-button',
        'icon-button',
        'device-button',
        'presence-sensor',
        'air-conditioner',
        'camera',
        'vacuum-map',
      ].includes(propertyComponentRecord.type)
    ) {
      this.renderComponents()
      return
    }
    if (propertyComponentRecord.type === 'navigation-button') {
      const existingHostElement = [...propertyHostElement.children].find(
          (canvasChildElement) => !canvasChildElement.classList.contains('hb-selection-bounds'),
        ),
        componentRenderOptions = {
          document: this.document,
          page: this.page,
          states: this.states,
          history: this.historySeries,
          entityMetadata: this.entityMetadata,
          deviceMetadata: this.deviceMetadata,
          entityTranslations: this.entityTranslations,
          renderNamespace: this.renderNamespace,
          editable: !!this.options.editable,
          editorWorkspace: this.options.editorWorkspace === true,
          liveMedia: this.options.liveMedia !== false,
          previewState: this.componentPreviewStates.get(propertyComponentId) || 'auto',
          isIconVisible: (iconVisibilityComponent: any) => this.iconVisibilityState(iconVisibilityComponent),
          navigate: (navigationPath: any) => this.navigate(navigationPath),
          cleanup: (cleanupCallback: any) => this.cleanups.push(cleanupCallback),
        },
        renderedComponentElement = renderRegisteredComponent(
          this.profiledComponent(propertyComponentRecord),
          componentRenderOptions,
        ),
        canvasComponentScale = Number(this.document.canvas.componentScale || 1)
      canvasComponentScale !== 1 &&
        ((renderedComponentElement.style.width = 100 / canvasComponentScale + '%'),
        (renderedComponentElement.style.height = 100 / canvasComponentScale + '%'),
        (renderedComponentElement.style.transform = 'scale(' + canvasComponentScale + ')'),
        (renderedComponentElement.style.transformOrigin = 'top left'))
      existingHostElement
        ? existingHostElement.replaceWith(renderedComponentElement)
        : propertyHostElement.prepend(renderedComponentElement)
    }
  }
  ['syncSelection']() {
    this.canvas
      ?.querySelectorAll('.hb-multi-selection-bounds')
      .forEach((multiBoundsElement) => multiBoundsElement.remove())
    this.canvas
      ?.querySelectorAll('.hb-component-selection-overlay')
      .forEach((multiBoundsLayerElement) => multiBoundsLayerElement.remove())
    this.componentSelectionOverlays.clear()
    for (const groupedAirflowLayerElement of this.componentAirflowLayers.values())
      groupedAirflowLayerElement
        .querySelectorAll(':scope > .hb-selection-bounds')
        .forEach((staleAirflowElement: any) => staleAirflowElement.remove())
    for (const [hostedComponentId, hostedComponentElement] of this.componentHosts) {
      const hostedComponentRecord = this.componentRecords.get(hostedComponentId),
        editable = this.options.editable && this.selectedComponentIds.has(hostedComponentId),
        isGeneratedFloorplan =
          hostedComponentRecord?.type === 'floorplan-auto-diagram' &&
          hostedComponentRecord.properties?.generated !== true
      if (
        ((hostedComponentElement.hidden = isGeneratedFloorplan
          ? !editable
          : hostedComponentRecord?.style?.visible === false),
        hostedComponentElement.classList.toggle('selected', editable),
        hostedComponentElement.classList.toggle(
          'selection-primary',
          editable && hostedComponentId === this.selectedComponentId,
        ),
        hostedComponentElement.classList.toggle(
          'hb-light-statistics-selection-host',
          editable && this.selectedComponentIds.size === 1 && hostedComponentRecord?.type === 'light-statistics',
        ),
        hostedComponentElement
          .querySelectorAll(':scope > .hb-selection-bounds, :scope > .hb-transform-handle')
          .forEach((staleOverlayElement: any) => staleOverlayElement.remove()),
        !editable)
      )
        continue
      const isAirflowSelectionActive =
          this.selectedComponentIds.size === 1 &&
          hostedComponentId === this.selectedComponentId &&
          hostedComponentRecord?.type === 'air-conditioner' &&
          this.componentSelectionLayers.get(hostedComponentId) === 'airflow',
        isEffectSelectionActive =
          this.selectedComponentIds.size === 1 &&
          hostedComponentId === this.selectedComponentId &&
          hostedComponentRecord?.type === 'icon-button-effect' &&
          this.componentSelectionLayers.get(hostedComponentId) === 'effect',
        isDoorWindowSelectionActive =
          this.selectedComponentIds.size === 1 &&
          hostedComponentId === this.selectedComponentId &&
          hostedComponentRecord?.type === 'presence-sensor' &&
          hostedComponentRecord?.properties?.sensorKind === 'door-window' &&
          this.componentSelectionLayers.get(hostedComponentId) === 'perspective'
      if (isAirflowSelectionActive)
        this.appendAirflowTransformHandles(this.componentAirflowLayers.get(hostedComponentId), hostedComponentRecord)
      else {
        if (
          isEffectSelectionActive &&
          this.componentEffectLayers.get(hostedComponentId) &&
          !this.componentEffectLayers.get(hostedComponentId).hidden
        )
          this.appendEffectSelectionBounds(this.componentEffectLayers.get(hostedComponentId), hostedComponentRecord)
        else {
          if (isDoorWindowSelectionActive) {
            const componentSelectionOverlay =
              this.createComponentSelectionOverlay(hostedComponentElement, hostedComponentRecord) ||
              hostedComponentElement
            this.appendDoorWindowPerspectiveHandles(
              hostedComponentElement,
              hostedComponentRecord,
              componentSelectionOverlay,
            )
          } else {
            const hasSingleSelection = this.selectedComponentIds.size === 1,
              selectionOverlayElement = hasSingleSelection
                ? this.createComponentSelectionOverlay(hostedComponentElement, hostedComponentRecord)
                : hostedComponentElement
            this.appendTransformHandles(
              hostedComponentElement,
              hostedComponentRecord,
              hasSingleSelection,
              selectionOverlayElement || hostedComponentElement,
            )
          }
        }
      }
    }
    this.selectedComponentIds.size > 1 && this.appendMultiSelectionBounds()
  }
  ['syncSelectionGeometry']() {
    if (!this.canvas) return
    // 特殊层（气流/特效/透视/多选）仍走完整同步，普通控件只更新已有 overlay 与边框几何。
    const needsFullSync = [...this.selectedComponentIds].some((selectedId) => {
      const record = this.componentRecords.get(selectedId)
      return (
        !record ||
        record.type === 'air-conditioner' ||
        record.type === 'icon-button-effect' ||
        record.type === 'floorplan-auto-diagram' ||
        (record.type === 'presence-sensor' &&
          record.properties?.sensorKind === 'door-window' &&
          this.componentSelectionLayers.get(selectedId) === 'perspective') ||
        (record.type === 'air-conditioner' && this.componentSelectionLayers.get(selectedId) === 'airflow') ||
        (record.type === 'icon-button-effect' && this.componentSelectionLayers.get(selectedId) === 'effect')
      )
    })
    if (needsFullSync || this.selectedComponentIds.size > 1) {
      this.syncSelection()
      return
    }
    for (const selectedId of this.selectedComponentIds) {
      const hostElement = this.componentHosts.get(selectedId)
      const componentRecord = this.componentRecords.get(selectedId)
      if (!hostElement || !componentRecord) continue
      syncComponentSelectionOverlay(this, selectedId)
      const boundsElement =
        this.componentSelectionOverlays.get(selectedId)?.querySelector(':scope > .hb-selection-bounds') ||
        hostElement.querySelector(':scope > .hb-selection-bounds')
      if (boundsElement) updateSelectionBoundsGeometry(this, hostElement, componentRecord, boundsElement)
    }
  }
  ['selectedScaleRecords']() {
    const selectionEntries = [...this.selectedComponentIds].map((selectionComponentId) => ({
        component: this.componentRecords.get(selectionComponentId),
        host: this.componentHosts.get(selectionComponentId),
      })),
      sharedParentElement = selectionEntries[0]?.host?.parentElement || null
    return selectionEntries.length < 2 ||
      selectionEntries.some(
        (selectionEntry) =>
          !selectionEntry.component ||
          !selectionEntry.host ||
          selectionEntry.host.parentElement !== sharedParentElement ||
          selectionEntry.component.properties?.layoutMode === 'fill',
      )
      ? []
      : selectionEntries
  }
  ['previewComponentsTransform'](componentTransforms: any, primaryComponentId = this.selectedComponentId) {
    for (const vector of componentTransforms || []) {
      const previewComponentRecord = this.componentRecords.get(vector.componentId),
        previewHostElement = this.componentHosts.get(vector.componentId)
      !previewComponentRecord ||
        !previewHostElement ||
        ((previewComponentRecord.position = {
          ...(previewComponentRecord.position || {}),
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
        }),
        Number.isFinite(vector.scale) &&
          (previewComponentRecord.style = {
            ...(previewComponentRecord.style || {}),
            scale: vector.scale,
          }),
        Number.isFinite(vector.rotation) && (previewComponentRecord.position.rotation = vector.rotation),
        Number.isFinite(vector.x) && (previewHostElement.style.left = vector.x + 'px'),
        Number.isFinite(vector.y) && (previewHostElement.style.top = vector.y + 'px'),
        (Number.isFinite(vector.scale) || Number.isFinite(vector.rotation)) &&
          (previewHostElement.style.transform =
            'rotate(' +
            Number(previewComponentRecord.position?.rotation || 0) +
            'deg) scale(' +
            Number(previewComponentRecord.style?.scale || 1) +
            ')'))
    }
    this.syncSelectionGeometry()
    this.options.onComponentsTransformPreview?.(componentTransforms, primaryComponentId)
  }
  ['startComponentsScale'](
    scalePointerEvent: any,
    scaleEntries: any,
    selectionBounds: any,
    measurementHostElement: any,
  ) {
    return startComponentsScale(this, scalePointerEvent, scaleEntries, selectionBounds, measurementHostElement)
  }
  ['startComponentsRotate'](
    airflowComponentRotateEvent: any,
    rotateEntries: any,
    rotationBounds: any,
    rotationHostElement: any,
  ) {
    return startComponentsRotate(this, airflowComponentRotateEvent, rotateEntries, rotationBounds, rotationHostElement)
  }
  ['suspendCameraMedia']() {
    if (this.destroyed) return
    for (const cameraCleanupList of this.cameraCleanups.values())
      for (const cameraCleanupCallback of cameraCleanupList.splice(0)) cameraCleanupCallback()
    this.cameraCleanups.clear()
  }
  ['resumeCameraMedia']() {
    if (this.destroyed || !this.document || document.visibilityState === 'hidden') return
    this.renderComponents(true)
  }
  ['cleanupComponents'](shouldPreserveSelection = false, retainedComponentIds = new Set()) {
    cancelInteraction3dPrewarm(this)
    this.retainedInteraction3d &&
      !retainedComponentIds.has(this.retainedInteraction3d.component.id) &&
      this.releaseRetainedInteraction3d()
    for (const pendingCleanupCallback of this.cleanups.splice(0)) pendingCleanupCallback()
    for (const registeredComponentId of [...this.componentCleanups.keys()])
      retainedComponentIds.has(registeredComponentId) || this.cleanupRenderedComponent(registeredComponentId)
    if (!shouldPreserveSelection) {
      for (const cameraCleanupList of this.cameraCleanups.values())
        for (const cameraCleanupCallback of cameraCleanupList.splice(0)) cameraCleanupCallback()
      this.cameraCleanups.clear()
    }
  }
  ['registerComponentCleanup'](cleanupComponentId: any, componentCleanupFunction: any) {
    !cleanupComponentId ||
      typeof componentCleanupFunction != 'function' ||
      (this.componentCleanups.has(cleanupComponentId) || this.componentCleanups.set(cleanupComponentId, []),
      this.componentCleanups.get(cleanupComponentId).push(componentCleanupFunction))
  }
  ['scheduleInteraction3dPrewarm']() {
    return scheduleInteraction3dPrewarm(this)
  }
  ['releaseRetainedInteraction3d']() {
    return releaseRetainedInteraction3d(this)
  }
  ['cleanupRenderedComponent'](cleanupTargetComponentId: any) {
    return cleanupRenderedComponent(this, cleanupTargetComponentId)
  }
  ['render'](dirtyComponentIds: any = null) {
    const shouldFullRender = !!(
      dirtyComponentIds?.size &&
      this.canvas?.isConnected &&
      this.viewport?.isConnected &&
      [...dirtyComponentIds.values()].some((orphanHostElement) => orphanHostElement.parentElement === this.canvas)
    )
    if (!shouldFullRender) {
      // 全量重渲染会直接拆掉 DOM，先同步释放打开中的弹窗（焦点陷阱 / Observer / 定时器 / 栈记录）。
      disposeAllRuntimeDialogs()
      this.cleanupComponents()
      this.container.replaceChildren()
    }
    this.container.dataset.uiTheme = this.document?.theme?.name || ''
    this.dashboardFonts ||= createDashboardFonts(this.container, {
      // 字体换好后文字宽高会变：重新适配缩放与选中框。
      onReady: () => this.destroyed || this.resize(),
      onError: reportDashboardFontError('dashboard-fonts'),
    })
    this.dashboardFonts.apply(this.document?.theme?.fonts)
    for (const themeVariableName of this.themeVariableNames) this.container.style.removeProperty(themeVariableName)
    this.themeVariableNames.clear()
    for (const [variableName, variableValue] of Object.entries(this.document?.theme?.variables || {})) {
      const normalizedVariableName = String(variableName).startsWith('--') ? String(variableName) : '--' + variableName
      ;/^--[a-zA-Z0-9_-]+$/.test(normalizedVariableName) &&
        (this.container.style.setProperty(normalizedVariableName, String(variableValue)),
        this.themeVariableNames.add(normalizedVariableName))
    }
    if (!shouldFullRender) {
      const rendererRootElement = document.createElement('div')
      rendererRootElement.className = 'hb-renderer-viewport' + (this.options.editable ? '' : ' hb-runtime-no-select')
      const rendererCanvasElement = document.createElement('div')
      rendererCanvasElement.className = 'hb-renderer-canvas'
      rendererRootElement.append(rendererCanvasElement)
      this.container.append(rendererRootElement)
      this.viewport = rendererRootElement
      this.canvas = rendererCanvasElement
    }
    this.viewport.className = 'hb-renderer-viewport' + (this.options.editable ? '' : ' hb-runtime-no-select')
    this.canvas.style.width = this.document.canvas.width + 'px'
    this.canvas.style.height = this.document.canvas.height + 'px'
    this.dayNightRuntime || this.updateDashboardColor()
    this.renderComponents(shouldFullRender, dirtyComponentIds)
    this.resize()
  }
  ['renderComponents'](isForcedRender = false, retainedInteractionIds: any = null) {
    if (!this.canvas || !this.page) return
    const sharedComponentLookupMap = new Map(
        (this.document.sharedComponents || []).map((sharedComponentEntry: any) => [
          sharedComponentEntry.id,
          sharedComponentEntry,
        ]),
      ),
      sharedComponentList = (this.page.sharedComponentIds || [])
        .map((sharedComponentKeyId: any) => sharedComponentLookupMap.get(sharedComponentKeyId))
        .filter(Boolean),
      renderedComponentIdSet = new Set(
        collectComponents([...(this.page.components || []), ...sharedComponentList], () => true).map(
          (renderedComponentRecord) => renderedComponentRecord.id,
        ),
      )
    this.states.set('virtual.icon_visibility.current', {
      entityId: 'virtual.icon_visibility.current',
      state: this.iconVisibilityState() ? 'on' : 'off',
      attributes: {} as Record<string, any>,
    })
    const hostByComponentId = new Map<string, HTMLElement>([
        ...(isForcedRender
          ? [...this.componentHosts].filter(([hostedComponentKey]) =>
              ['camera', 'vacuum-map', 'floorplan-auto-diagram'].includes(
                this.componentRecords.get(hostedComponentKey)?.type,
              ),
            )
          : []),
        ...(retainedInteractionIds && typeof retainedInteractionIds[Symbol.iterator] == 'function'
          ? retainedInteractionIds
          : []),
      ]),
      componentRecordById = new Map(
        collectComponents([...(this.page.components || []), ...sharedComponentList], () => true).map(
          (componentDefinitionRecord) => [componentDefinitionRecord.id, componentDefinitionRecord],
        ),
      )
    this.dayNightRuntime?.mountPage(componentRecordById.values())
    const interaction3dComponents = [...componentRecordById.values()].filter(
        (interaction3dEntry) => interaction3dEntry.type === 'interaction3d',
      ),
      array = !this.options?.editable && !this.replacingDocument && Array.isArray(this.document.pages),
      interaction3dComponentMap = array
        ? new Map(
            collectComponents(
              [
                ...(this.document.sharedComponents || []),
                ...this.document.pages.flatMap((documentPageComponent: any) => documentPageComponent.components || []),
              ],
              (interaction3dPageEntry) => interaction3dPageEntry.type === 'interaction3d',
            ).map((interaction3dPageDefinition) => [interaction3dPageDefinition.id, interaction3dPageDefinition]),
          )
        : new Map(),
      interaction3dMatches = (expectedInteractionComponent: any, actualInteractionComponent: any) =>
        actualInteractionComponent?.type === 'interaction3d' &&
        expectedInteractionComponent.properties?.sceneId === actualInteractionComponent.properties?.sceneId &&
        expectedInteractionComponent.properties?.lightingMode === actualInteractionComponent.properties?.lightingMode &&
        // 版本位必须一起比：只切 `lightingMode` 而版本位不同时，渲染宿主也要重挂载，否则会继续用旧管线画同一个舞台。
        expectedInteractionComponent.properties?.lightingModeVersion ===
          actualInteractionComponent.properties?.lightingModeVersion
    let retainedInteraction = this.retainedInteraction3d
    if (
      (retainedInteraction &&
        (!array ||
          retainedInteraction.host.parentElement !== this.canvas ||
          !interaction3dMatches(
            retainedInteraction.component,
            interaction3dComponentMap.get(retainedInteraction.component.id),
          ) ||
          interaction3dComponents.some(
            (remainingInteractionComponent) => remainingInteractionComponent.id !== retainedInteraction.component.id,
          )) &&
        (this.releaseRetainedInteraction3d(), (retainedInteraction = null)),
      array && !retainedInteraction && !interaction3dComponents.length)
    )
      for (const [staleComponentId, staleHostElement] of this.componentHosts) {
        const staleComponentRecord = this.componentRecords.get(staleComponentId)
        if (
          !(
            staleComponentRecord?.type !== 'interaction3d' ||
            staleHostElement.parentElement !== this.canvas ||
            !interaction3dMatches(staleComponentRecord, interaction3dComponentMap.get(staleComponentId))
          )
        ) {
          retainedInteraction = {
            component: {
              id: staleComponentRecord.id,
              type: staleComponentRecord.type,
              properties: {
                sceneId: staleComponentRecord.properties?.sceneId,
                lightingMode: staleComponentRecord.properties?.lightingMode,
                lightingModeVersion: staleComponentRecord.properties?.lightingModeVersion,
              },
            },
            host: staleHostElement,
            timer: null as any,
          }
          this.retainedInteraction3d = retainedInteraction
          staleHostElement.hidden = true
          staleHostElement.inert = true
          staleHostElement.querySelector('.hb-interaction3d-host')?.setInteraction3dPageVisible?.(false)
          retainedInteraction.timer = setTimeout(() => {
            this.retainedInteraction3d === retainedInteraction && this.releaseRetainedInteraction3d()
          }, INTERACTION3D_RETAIN_TTL_MS)
          break
        }
      }
    retainedInteraction && hostByComponentId.set(retainedInteraction.component.id, retainedInteraction.host)
    for (const [existingInteractionId, existingInteractionHostElement] of this.componentHosts)
      (isForcedRender || array) &&
        this.componentRecords.get(existingInteractionId)?.type === 'interaction3d' &&
        existingInteractionHostElement.parentElement === this.canvas &&
        renderedComponentIdSet.has(existingInteractionId) &&
        hostByComponentId.set(existingInteractionId, existingInteractionHostElement)
    const retainedHostIdSet = new Set()
    for (const [hostComponentId] of hostByComponentId) {
      if (retainedInteraction?.component.id === hostComponentId) {
        retainedHostIdSet.add(hostComponentId)
        continue
      }
      this.componentRecords.get(hostComponentId)?.type === 'interaction3d' &&
        (componentRecordById.get(hostComponentId)?.type === 'interaction3d'
          ? retainedHostIdSet.add(hostComponentId)
          : hostByComponentId.delete(hostComponentId))
    }
    const effectLayerByComponentId = new Map(
      [...this.canvas.querySelectorAll<HTMLElement>('.hb-icon-button-effect-layer[data-effect-for]')].map(
        (effectLayerHostElement) => [effectLayerHostElement.dataset.effectFor, effectLayerHostElement],
      ),
    )
    this.cleanupComponents(isForcedRender, retainedHostIdSet)
    const activeEffectForIdSet = new Set(
      [...hostByComponentId.values()].filter(
        (canvasHostElement) =>
          canvasHostElement.parentElement === this.canvas &&
          (renderedComponentIdSet.has(canvasHostElement.dataset.componentId) ||
            canvasHostElement === retainedInteraction?.host) &&
          (canvasHostElement.querySelector('.hb-floorplan-auto-diagram-preview') ||
            retainedHostIdSet.has(canvasHostElement.dataset.componentId)),
      ),
    )
    if (activeEffectForIdSet.size) {
      for (const canvasChildNode of [...this.canvas.children] as HTMLElement[])
        activeEffectForIdSet.has(canvasChildNode) || canvasChildNode.remove()
    } else this.canvas.replaceChildren()
    this.componentHosts.clear()
    this.componentRecords.clear()
    this.componentAirflowLayers.clear()
    this.componentEffectLayers.clear()
    this.componentSelectionOverlays.clear()
    this.runtimeEntityComponentIndex.clear()
    this.componentParentIds.clear()
    for (const pageComponentRecord of this.page.components || [])
      this.renderComponent(pageComponentRecord, this.canvas, 0, hostByComponentId, effectLayerByComponentId)
    for (const pageSharedComponentRecord of sharedComponentList)
      this.renderComponent(pageSharedComponentRecord, this.canvas, 100000, hostByComponentId, effectLayerByComponentId)
    retainedInteraction &&
      componentRecordById.has(retainedInteraction.component.id) &&
      ((retainedInteraction.host.inert = false),
      retainedInteraction.prewarmed &&
        ((retainedInteraction.host.style.opacity = ''),
        (retainedInteraction.host.style.pointerEvents = ''),
        retainedInteraction.host.removeAttribute('aria-hidden')),
      clearTimeout(retainedInteraction.timer),
      (this.retainedInteraction3d = null),
      retainedInteraction.host.querySelector('.hb-interaction3d-host')?.setInteraction3dPageVisible?.(true))
    this.syncActiveGroup()
    this.syncSelection()
    this.runtimeEffectImageLoader.pruneDisconnected()
    pruneComponentVisibility(this)
    this.scheduleInteraction3dPrewarm()
  }
  ['registerRuntimeStateHandler'](
    stateHandlerEntityId: any,
    stateHandlerFunction: any,
    stateHandlerComponentId: any = null,
  ) {
    return registerRuntimeStateHandler(this, stateHandlerEntityId, stateHandlerFunction, stateHandlerComponentId)
  }
  ['registerHistoryChartRefresher'](historyRefresherFunction: any, historyRefresherComponentId: any = null) {
    return registerHistoryChartRefresher(this, historyRefresherFunction, historyRefresherComponentId)
  }
  ['applyRuntimeStateHandlers'](handledEntityId: any, entityStateSnapshot: any) {
    return applyRuntimeStateHandlers(this, handledEntityId, entityStateSnapshot)
  }
  ['pushEventLogWallEntries'](handledEntityId: any, previousStateEntry: any, nextStateEntry: any) {
    return pushEventLogWallEntries(this, handledEntityId, previousStateEntry, nextStateEntry)
  }
  ['runtimeEntityIdsForComponent'](runtimeEntityComponent: any) {
    return runtimeEntityIdsForComponent(this, runtimeEntityComponent)
  }
  ['indexRuntimeComponent'](indexedComponent: any) {
    return indexRuntimeComponent(this, indexedComponent)
  }
  ['unindexRuntimeComponent'](unindexedComponent: any) {
    return unindexRuntimeComponent(this, unindexedComponent)
  }
  ['runtimeComponentContent'](renderHostElement: any) {
    return runtimeComponentContent(this, renderHostElement)
  }
  ['refreshRuntimeComponent'](refreshComponentId: any) {
    return refreshRuntimeComponent(this, refreshComponentId)
  }
  ['refreshEditorComponent'](editorComponentId: any) {
    return refreshEditorComponent(this, editorComponentId)
  }
  ['refreshRuntimeComponents'](dirtyEntityIds: any) {
    return refreshRuntimeComponents(this, dirtyEntityIds)
  }
  ['applyEditorComponentUpdates'](updatedDocument: any, updatedPagePath: any, componentUpdates: any[] = []) {
    return applyEditorComponentUpdates(this, updatedDocument, updatedPagePath, componentUpdates)
  }
  ['scheduleRuntimeRender'](scheduledEntityId: any, renderDelayMs = 120) {
    return scheduleRuntimeRender(this, scheduledEntityId, renderDelayMs)
  }
  ['setEffectLayerActive'](effectLayerElement: any, isEffectLayerActive: any, effectFadeDurationSec = 0) {
    if (!effectLayerElement) return
    isEffectLayerActive &&
      this.runtimeEffectImageLoader.promote(effectLayerElement.querySelector(':scope > img[data-effect-source]'))
    const hasActiveStateChanged = effectLayerElement.classList.contains('active') !== isEffectLayerActive
    window.clearTimeout(effectLayerElement.hbTransitionTimer)
    effectLayerElement.classList.remove('is-transitioning')
    hasActiveStateChanged &&
      effectFadeDurationSec > 0 &&
      (effectLayerElement.classList.add('is-transitioning'), effectLayerElement.offsetWidth)
    effectLayerElement.classList.toggle('active', isEffectLayerActive)
    hasActiveStateChanged &&
      effectFadeDurationSec > 0 &&
      (effectLayerElement.hbTransitionTimer = window.setTimeout(
        () => {
          effectLayerElement.classList.remove('is-transitioning'), (effectLayerElement.hbTransitionTimer = null)
        },
        effectFadeDurationSec * 1000 + 80,
      ))
  }
  ['syncEffectLayerLightVisual'](lightEffectComponent: any, lightEffectLayerElement: any) {
    if (!lightEffectLayerElement || lightEffectComponent?.type !== 'icon-button-effect') return
    const lightEffectProperties = lightEffectComponent.properties || {},
      lightEffectEntityId = String(lightEffectComponent?.bindings?.entity?.entityId || '')
    lightEffectLayerElement.classList.toggle(
      'awaiting-light-visual',
      iconButtonEffectLightVisualAwaiting(lightEffectComponent, {
        editable: this.options.editable,
        editorWorkspace: this.options.editorWorkspace === true,
        states: this.states,
        pendingOptimisticState: this.pendingOptimisticStates.get(lightEffectEntityId),
      }),
    )
    const lightVisualState = iconButtonEffectLightVisualState(lightEffectComponent, {
        states: this.states,
      }),
      effectOpacityValue = Number(lightEffectProperties.effectOpacity ?? 1),
      clampedEffectOpacity = Number.isFinite(effectOpacityValue) ? Math.max(0, Math.min(1, effectOpacityValue)) : 1
    lightEffectLayerElement.style.setProperty(
      '--hb-effect-image-opacity',
      String(clampedEffectOpacity * lightVisualState.opacity),
    )
    const effectImageElement = lightEffectLayerElement.querySelector(':scope > img')
    effectImageElement && (effectImageElement.style.filter = lightVisualState.filter)
  }
  ['cachedLightVisualState'](cachedLightEntityId: any) {
    const lightEntityIdText = String(cachedLightEntityId || '')
    if (!lightEntityIdText.startsWith('light.')) return null
    const cachedLightVisual = this.confirmedLightVisualStates.get(lightEntityIdText)
    if (cachedLightVisual) return cachedLightVisual
    const storedLightVisual = readLocalStorageJson<{ attributes?: any; at?: number } | null>(
      'homeos:light-visual:' + lightEntityIdText,
      null,
    )
    if (!storedLightVisual?.attributes || Date.now() - Number(storedLightVisual.at || 0) > 720 * 60 * 60 * 1000)
      return null
    const lightVisualRecord = {
      entityId: lightEntityIdText,
      state: 'on',
      attributes: storedLightVisual.attributes,
    }
    return (this.confirmedLightVisualStates.set(lightEntityIdText, lightVisualRecord), lightVisualRecord)
  }
  ['rememberLightVisualState'](rememberedLightEntityId: any, rememberedLightState: any) {
    const lightEntityIdKey = String(rememberedLightEntityId || ''),
      lightStatePayload = rememberedLightState?.newState || rememberedLightState
    if (!lightEntityIdKey.startsWith('light.') || !lightStatePayload?.attributes) return
    const attributes = lightStatePayload.attributes,
      hasAttributeValue = (attributeName: any) =>
        attributes[attributeName] !== null &&
        attributes[attributeName] !== undefined &&
        attributes[attributeName] !== '' &&
        Number.isFinite(Number(attributes[attributeName]))
    if (!hasAttributeValue('brightness') && !hasAttributeValue('color_temp_kelvin') && !hasAttributeValue('color_temp'))
      return
    const lightAttributesRecord = {
      ...(this.cachedLightVisualState(lightEntityIdKey)?.attributes || {}),
    }
    for (const lightAttributeName of [
      'brightness',
      'color_temp_kelvin',
      'color_temp',
      'color_mode',
      'supported_color_modes',
    ])
      attributes[lightAttributeName] !== null &&
        attributes[lightAttributeName] !== undefined &&
        attributes[lightAttributeName] !== '' &&
        (lightAttributesRecord[lightAttributeName] = Array.isArray(attributes[lightAttributeName])
          ? [...attributes[lightAttributeName]]
          : attributes[lightAttributeName])
    const confirmedLightRecord = {
      entityId: lightEntityIdKey,
      state: 'on',
      attributes: lightAttributesRecord,
    }
    this.confirmedLightVisualStates.set(lightEntityIdKey, confirmedLightRecord)
    writeLocalStorageJson('homeos:light-visual:' + lightEntityIdKey, {
      at: Date.now(),
      attributes: lightAttributesRecord,
    })
  }
  ['optimisticStateIsConfirmed'](optimisticEntityId: any, optimisticInputPayload: any) {
    return optimisticStateIsConfirmed(this, optimisticEntityId, optimisticInputPayload)
  }
  ['updateOptimisticToggleVisuals'](optimisticToggleEntityId: any, componentIdFilterSet: any = null) {
    return updateOptimisticToggleVisuals(this, optimisticToggleEntityId, componentIdFilterSet)
  }
  ['refreshVacuumMapEntity'](vacuumImageEntityId: any) {
    return refreshVacuumMapEntity(this, vacuumImageEntityId)
  }
  ['applyOptimisticToggle'](optimisticToggleTarget: any, optimisticComponent: any = null) {
    return applyOptimisticToggle(this, optimisticToggleTarget, optimisticComponent)
  }
  ['startComponentMove'](
    movePointerEvent: any,
    moveComponentRecord: any,
    moveHostElement: any,
    pointerTargetElement = moveHostElement,
  ) {
    return startComponentMove(this, movePointerEvent, moveComponentRecord, moveHostElement, pointerTargetElement)
  }
  ['createComponentSelectionOverlay'](overlayHostElement: any, overlayComponentRecord: any) {
    return createComponentSelectionOverlay(this, overlayHostElement, overlayComponentRecord)
  }
  ['createAirflowSelectionOverlay'](airflowLayerHostElement: any, airflowComponentRecord: any) {
    return createAirflowSelectionOverlay(this, airflowLayerHostElement, airflowComponentRecord)
  }
  ['syncAirflowLayerGeometry'](
    airflowLayerTargetElement: any,
    geometryComponentRecord: any,
    geometryOverlayElement: any = null,
  ) {
    return syncAirflowLayerGeometry(this, airflowLayerTargetElement, geometryComponentRecord, geometryOverlayElement)
  }
  ['appendEffectSelectionBounds'](effectBoundsHostElement: any, effectBoundsComponent: any) {
    return appendEffectSelectionBounds(this, effectBoundsHostElement, effectBoundsComponent)
  }
  ['syncComponentSelectionOverlay'](overlayComponentId: any) {
    return syncComponentSelectionOverlay(this, overlayComponentId)
  }
  ['appendTransformHandles'](
    handleHostElement: any,
    handleComponentRecord: any,
    shouldAddResizeHandle = true,
    handleTargetElement = handleHostElement,
  ) {
    return appendTransformHandles(
      this,
      handleHostElement,
      handleComponentRecord,
      shouldAddResizeHandle,
      handleTargetElement,
    )
  }
  ['withSelectionMeasurementHost'](measurementRootElement: any, measurementTask: any) {
    return withSelectionMeasurementHost(this, measurementRootElement, measurementTask)
  }
  ['selectionElementIsVisible'](measuredElement: any) {
    return selectionElementIsVisible(this, measuredElement)
  }
  ['selectionElementBox'](boxElement: any, boxStopElement: any) {
    return selectionElementBox(this, boxElement, boxStopElement)
  }
  ['applyDoorWindowPerspective'](
    doorWindowHostElement: any,
    doorWindowComponentRecord: any,
    perspectiveCornersArray: any,
  ) {
    return applyDoorWindowPerspective(this, doorWindowHostElement, doorWindowComponentRecord, perspectiveCornersArray)
  }
  ['updateDoorWindowPerspectiveHandles'](perspectiveBoundsElement: any, perspectiveCornerValues: any) {
    return updateDoorWindowPerspectiveHandles(this, perspectiveBoundsElement, perspectiveCornerValues)
  }
  ['appendDoorWindowPerspectiveHandles'](
    doorWindowHandleHost: any,
    doorWindowHandleComponent: any,
    doorWindowHandleTargetElement = doorWindowHandleHost,
  ) {
    return appendDoorWindowPerspectiveHandles(
      this,
      doorWindowHandleHost,
      doorWindowHandleComponent,
      doorWindowHandleTargetElement,
    )
  }
  ['startDoorWindowPerspective'](
    perspectivePointerEvent: any,
    perspectiveComponentRecord: any,
    perspectiveLayerElement: any,
    perspectiveHandleBoundsElement: any,
    perspectiveCornerIndex: any,
  ) {
    return startDoorWindowPerspective(
      this,
      perspectivePointerEvent,
      perspectiveComponentRecord,
      perspectiveLayerElement,
      perspectiveHandleBoundsElement,
      perspectiveCornerIndex,
    )
  }
  ['appendAirflowTransformHandles'](airflowHandleLayerElement: any, airflowHandleComponent: any) {
    if (!airflowHandleLayerElement || !airflowHandleComponent) return
    const airflowSelectionOverlay = this.createAirflowSelectionOverlay(
      airflowHandleLayerElement,
      airflowHandleComponent,
    )
    if (!airflowSelectionOverlay) return
    const airflowBoundsElement = domElement(document, 'div', 'hb-selection-bounds hb-airflow-selection-bounds')
    for (const airflowCornerName of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
      const airflowCornerElement = document.createElement('i')
      airflowCornerElement.className = 'hb-corner-marker hb-corner-' + airflowCornerName
      airflowCornerElement.setAttribute('aria-hidden', 'true')
      airflowBoundsElement.append(airflowCornerElement)
    }
    const airflowResizeHandleElement = document.createElement('button')
    airflowResizeHandleElement.type = 'button'
    airflowResizeHandleElement.className = 'hb-transform-handle hb-resize-handle'
    airflowResizeHandleElement.title = '拖动缩放出风效果'
    airflowResizeHandleElement.addEventListener('pointerdown', (airflowResizeEvent) =>
      this.startAirflowScale(
        airflowResizeEvent,
        airflowHandleComponent,
        airflowHandleLayerElement,
        airflowBoundsElement,
        airflowSelectionOverlay,
      ),
    )
    const airflowRotateHandleElement = document.createElement('button')
    airflowRotateHandleElement.type = 'button'
    airflowRotateHandleElement.className = 'hb-transform-handle hb-rotate-handle'
    airflowRotateHandleElement.title = '拖动旋转出风效果'
    airflowRotateHandleElement.addEventListener('pointerdown', (airflowRotateEvent) =>
      this.startAirflowRotate(
        airflowRotateEvent,
        airflowHandleComponent,
        airflowHandleLayerElement,
        airflowBoundsElement,
        airflowSelectionOverlay,
      ),
    )
    airflowBoundsElement.append(airflowResizeHandleElement, airflowRotateHandleElement)
    airflowBoundsElement.addEventListener('pointerdown', (airflowBoundsEvent) =>
      this.startAirflowMove(
        airflowBoundsEvent,
        airflowHandleComponent,
        airflowHandleLayerElement,
        airflowBoundsElement,
        airflowSelectionOverlay,
      ),
    )
    airflowSelectionOverlay.append(airflowBoundsElement)
    this.updateAirflowHandleScale(airflowHandleComponent, airflowBoundsElement)
  }
  ['startAirflowMove'](
    airflowMovePointerEvent: any,
    airflowMoveComponent: any,
    airflowMoveLayerElement: any,
    airflowMoveCaptureElement: any,
    airflowMoveOverlayElement: any,
  ) {
    return startAirflowMove(
      this,
      airflowMovePointerEvent,
      airflowMoveComponent,
      airflowMoveLayerElement,
      airflowMoveCaptureElement,
      airflowMoveOverlayElement,
    )
  }
  ['updateAirflowHandleScale'](airflowScaleComponent: any, airflowScaleLayerElement: any) {
    return updateAirflowHandleScale(this, airflowScaleComponent, airflowScaleLayerElement)
  }
  ['startAirflowScale'](
    airflowScalePointerEvent: any,
    airflowScaleComponentRecord: any,
    airflowScaleLayerTarget: any,
    airflowScaleHandleElement: any,
    airflowScaleOverlayElement: any,
  ) {
    return startAirflowScale(
      this,
      airflowScalePointerEvent,
      airflowScaleComponentRecord,
      airflowScaleLayerTarget,
      airflowScaleHandleElement,
      airflowScaleOverlayElement,
    )
  }
  ['startAirflowRotate'](
    airflowRotatePointerEvent: any,
    airflowRotateComponent: any,
    airflowRotateLayerElement: any,
    airflowRotateTargetElement: any,
    airflowRotateOverlayElement: any,
  ) {
    return startAirflowRotate(
      this,
      airflowRotatePointerEvent,
      airflowRotateComponent,
      airflowRotateLayerElement,
      airflowRotateTargetElement,
      airflowRotateOverlayElement,
    )
  }
  ['updateAirConditionerButtonSelectionBounds'](
    acBoundsHostElement: any,
    acBoundsComponent: any,
    acBoundsElement: any,
  ) {
    return updateAirConditionerButtonSelectionBounds(this, acBoundsHostElement, acBoundsComponent, acBoundsElement)
  }
  ['updateDeviceButtonSelectionBounds'](
    deviceBoundsHostElement: any,
    deviceBoundsComponent: any,
    deviceBoundsElement: any,
  ) {
    return updateDeviceButtonSelectionBounds(this, deviceBoundsHostElement, deviceBoundsComponent, deviceBoundsElement)
  }
  ['updateTitleButtonSelectionBounds'](
    titleBoundsHostElement: any,
    titleBoundsComponent: any,
    titleBoundsElement: any,
  ) {
    return updateTitleButtonSelectionBounds(this, titleBoundsHostElement, titleBoundsComponent, titleBoundsElement)
  }
  ['updateLightStatisticsSelectionBounds'](
    statsBoundsHostElement: any,
    statsBoundsComponent: any,
    statsBoundsElement: any,
  ) {
    return updateLightStatisticsSelectionBounds(this, statsBoundsHostElement, statsBoundsComponent, statsBoundsElement)
  }
  ['updateTextSelectionBounds'](textBoundsHostElement: any, textBoundsComponent: any, textBoundsElement: any) {
    return updateTextSelectionBounds(this, textBoundsHostElement, textBoundsComponent, textBoundsElement)
  }
  async ['updateImageSelectionBounds'](
    imageBoundsHostElement: any,
    imageBoundsComponent: any,
    imageBoundsElement: any,
  ) {
    return updateImageSelectionBounds(this, imageBoundsHostElement, imageBoundsComponent, imageBoundsElement)
  }
  ['updateTransformHandleScale'](
    transformHandleHostElement: any,
    transformHandleComponent: any,
    transformHandleBoundsElement: any = null,
  ) {
    return updateTransformHandleScale(
      this,
      transformHandleHostElement,
      transformHandleComponent,
      transformHandleBoundsElement,
    )
  }
  ['startComponentScale'](
    scaleComponentPointerEvent: any,
    scalingComponentRecord: any,
    scalingHostElement: any,
    scalingBoundsElement: any,
  ) {
    return startComponentScale(
      this,
      scaleComponentPointerEvent,
      scalingComponentRecord,
      scalingHostElement,
      scalingBoundsElement,
    )
  }
  ['startComponentRotate'](
    rotateComponentPointerEvent: any,
    rotatingComponentRecord: any,
    rotatingHostElement: any,
    rotatingBoundsElement: any,
  ) {
    return startComponentRotate(
      this,
      rotateComponentPointerEvent,
      rotatingComponentRecord,
      rotatingHostElement,
      rotatingBoundsElement,
    )
  }
  ['bindRuntimeActions'](actionHostElement: any, actionOptions: any, sceneDefaultHandler: (() => any) | null = null) {
    return bindRuntimeActions(this, actionHostElement, actionOptions, sceneDefaultHandler)
  }
  ['guardTouchNavigationClick'](navigationPointerEvent: any) {
    return guardTouchNavigationClick(this, navigationPointerEvent)
  }
  ['runAction'](runtimeActionComponent: any, actionPayload: any, actionRuntimeOptions: Record<string, any> = {}) {
    return triggerRuntimeAction(this, runtimeActionComponent, actionPayload, actionRuntimeOptions)
  }
  ['previewAction'](actionPreviewComponent: any, previewActionPayload: any) {
    return previewAction(this, actionPreviewComponent, previewActionPayload)
  }
  ['popupComponentForEntity'](popupEntityId: any, popupLabel = '') {
    return popupComponentForEntity(this, popupEntityId, popupLabel)
  }
  ['showActionPopup'](
    popupComponent: any,
    popupActionRecord: any,
    arg?: {
      preview?: boolean | undefined
      calendarTrigger?: HTMLElement | null | undefined
      calendarActivation?: 'keyboard' | 'pointer' | undefined
    },
  ) {
    return showActionPopup(this, popupComponent, popupActionRecord, arg)
  }
  async ['dispatchAction'](
    toggleComponentRecord: any,
    toggleActionRecord: any,
    arg?: {
      optimisticAlreadyApplied?: boolean
      optimisticRollback?: any
      optimisticPreviousState?: any
      calendarTrigger?: HTMLElement | undefined
      calendarActivation?: 'keyboard' | 'pointer' | undefined
    },
  ) {
    return dispatchAction(this, toggleComponentRecord, toggleActionRecord, arg)
  }
  async ['callEntityService'](
    serviceDomain: any,
    serviceName: any,
    serviceEntityId: any,
    servicePayload: Record<string, any> = {},
    serviceOptions: Record<string, any> = {},
  ) {
    return callEntityService(this, serviceDomain, serviceName, serviceEntityId, servicePayload, serviceOptions)
  }
  ['captureDeviceFeedback'](targetDialogElement: any = this.detailsDialog) {
    const sourceGeneration = this.historySourceGeneration,
      displayConnection = this.options?.displayConnection,
      controlEpoch = displayConnection?.epoch
    return () =>
      (!displayConnection || (displayConnection.controlsAvailable && controlEpoch === displayConnection.epoch)) &&
      !this.destroyed &&
      this.detailsDialog === targetDialogElement &&
      (!targetDialogElement || targetDialogElement.open) &&
      this.historySourceGeneration === sourceGeneration
  }
  async ['browseMedia'](mediaEntityId: any, mediaContentId = 'media-source://', mediaContentType = '') {
    return browseMedia(this, mediaEntityId, mediaContentId, mediaContentType)
  }
  ['createMediaBrowserControl'](mediaBrowserEntityId: any, arg?: { preview?: boolean | undefined }) {
    return createMediaBrowserControl(this, mediaBrowserEntityId, arg)
  }
  ['registerRuntimeDialogScale'](
    dialogLayerElement: any,
    dialogElement: any,
    dialogDesignWidth: any,
    dialogDesignHeight: any,
    resolveSizing?: any,
  ) {
    return registerRuntimeDialogScale(
      this,
      dialogLayerElement,
      dialogElement,
      dialogDesignWidth,
      dialogDesignHeight,
      resolveSizing,
    )
  }
  ['updateRuntimeDialogScale']() {
    return updateRuntimeDialogScale(this)
  }
  ['clearRuntimeDialogScale'](closingDialogElement: any) {
    return clearRuntimeDialogScale(this, closingDialogElement)
  }
  ['closeRuntimeDialog'](targetDialogElement = this.detailsDialog, arg?: { preservePending?: boolean | undefined }) {
    return closeRuntimeDialog(this, targetDialogElement, arg)
  }
  ['bindRuntimeDialogOutsideDismiss'](
    outsideDismissLayer: any,
    outsideClickDialog: any,
    outsideDismissCardElement: any,
    outsideDismissHandler?: () => void,
  ) {
    return bindRuntimeDialogOutsideDismiss(
      this,
      outsideDismissLayer,
      outsideClickDialog,
      outsideDismissCardElement,
      outsideDismissHandler,
    )
  }
  ['openInteraction3dCameraPreview'](
    cameraControlComponent: any,
    cameraPreviewCloseHandler: any,
    cameraPreviewOptions: Record<string, any> = {},
  ) {
    return openInteraction3dCameraPreview(this, cameraControlComponent, cameraPreviewCloseHandler, cameraPreviewOptions)
  }
  ['showCameraPreview'](cameraComponent: any, arg?: any) {
    return showCameraPreview(this, cameraComponent, arg)
  }
  ['showCapabilityDetails'](
    capabilityComponent: any,
    arg?: { preview?: boolean | undefined; title?: string | undefined },
  ) {
    return showCapabilityDetails(this, capabilityComponent, arg)
  }
  ['showMediaPlayerDetails'](mediaComponent: any, arg?: { preview?: boolean | undefined }) {
    return showMediaPlayerDetails(this, mediaComponent, arg)
  }
  ['createBathHeaterLightControl'](
    createBathHeaterLightControlToggleEntityId: any,
    bathLightState: any,
    arg?: any,
  ): ComponentControllerElement {
    return createBathHeaterLightControl(this, createBathHeaterLightControlToggleEntityId, bathLightState, arg)
  }
  ['showElectricBedLoadingDetails'](electricBedComponent: any, arg?: { preview?: boolean | undefined }) {
    return showElectricBedLoadingDetails(this, electricBedComponent, arg)
  }
  ['showElectricBedDetails'](electricBedDetailsComponent: any, arg?: { preview?: boolean | undefined }) {
    return showElectricBedDetails(this, electricBedDetailsComponent, arg)
  }
  ['openInteraction3dVacuumDetails'](
    vacuumDetailsOptions: any,
    onDialogClose: any,
    arg?: {
      states?: ComponentPayload
      extrasHost?: HTMLElement
      root?: any
      frame?: any
      popupOpacity?: number
      getPresentationLayout?: any
      getPopupLayout?: any
      popupLayoutEditing?: boolean
      onPopupPositionChange?: (placement: { x: number; y: number }, final: boolean) => void
    },
  ): any {
    return openInteraction3dVacuumDetails(this, vacuumDetailsOptions, onDialogClose, arg)
  }
  ['resize']() {
    if (!this.viewport || !this.document) return
    const containerWidth = this.container.clientWidth,
      containerHeight = this.container.clientHeight
    if (!containerWidth || !containerHeight) return
    const canvasScaleX = containerWidth / this.document.canvas.width,
      canvasScaleY = containerHeight / this.document.canvas.height,
      scaleMode = this.options.scaleMode || this.document.canvas.scaleMode || 'contain',
      fitScale = scaleMode === 'cover' ? Math.max(canvasScaleX, canvasScaleY) : Math.min(canvasScaleX, canvasScaleY),
      appliedScaleXValue = scaleMode === 'stretch' ? canvasScaleX : fitScale,
      appliedScaleYValue = scaleMode === 'stretch' ? canvasScaleY : fitScale
    this.appliedScaleX = appliedScaleXValue
    this.appliedScaleY = appliedScaleYValue
    this.canvas.style.transform = 'scale(' + appliedScaleXValue + ', ' + appliedScaleYValue + ')'
    this.viewport.style.width = this.document.canvas.width * appliedScaleXValue + 'px'
    this.viewport.style.height = this.document.canvas.height * appliedScaleYValue + 'px'
    this.container.dataset.viewportAspect = (containerWidth / containerHeight).toFixed(3)
    this.container.dataset.renderScale = Math.min(appliedScaleXValue, appliedScaleYValue).toFixed(4)
    for (const [componentHostKey, componentHost] of this.componentHosts)
      this.updateTransformHandleScale(componentHost, this.componentRecords.get(componentHostKey))
    this.updateMultiSelectionHandleScale(this.canvas.querySelector(':scope > .hb-multi-selection-bounds'))
    this.updateRuntimeDialogScale()
  }
  ['pauseRuntimeFlowLines']() {
    this.runtimeSnapshotReady = false
    for (const [componentRecordKey, componentRecordEntry] of this.componentRecords || [])
      componentRecordEntry.type === 'flow-line' &&
        componentRecordEntry.properties?.controlMode === 'entity-sign' &&
        this.componentHosts?.get(componentRecordKey)?.querySelector('.hb-flow-line')?.syncFlowLineState?.(undefined)
  }
  ['disconnectRuntime']() {
    return disconnectRuntime(this)
  }
  ['scheduleRuntimeHydrationRetry'](subscription: any, socketGenerationValue: any) {
    return scheduleRuntimeHydrationRetry(this, subscription, socketGenerationValue)
  }
  ['refreshHistorySeries']() {
    return refreshHistorySeries(this)
  }
  ['scheduleHistoryRetry']() {
    return scheduleHistoryRetry(this)
  }
  async ['refreshHistorySeriesPass']() {
    return refreshHistorySeriesPass(this)
  }
  ['destroy']() {
    this.dayNightRuntime?.destroy?.()
    this.dayNightRuntime = null
    this.destroyed = true
    this.clearTouchNavigationClick?.()
    this.clearTouchNavigationClick = null
    this.dashboardFonts?.dispose()
    this.dashboardFonts = null
    for (const destroyHistoryAbortController of this.historyAbortControllers)
      destroyHistoryAbortController.abort('lifecycle')
    this.activePopupId = null
    this.historyDocumentGeneration += 1
    this.historyPopupGeneration += 1
    this.disconnectRuntime()
    window.clearTimeout(this.reconnectTimer!)
    window.clearTimeout(this.runtimeRenderTimer)
    window.clearTimeout(this.historyRetryTimer)
    window.clearTimeout(this.runtimeHydrationRetryTimer!)
    this.cancelPendingEntityDetails()
    window.clearInterval(this.historyPollTimer)
    this.runtimeStaticImageCache.stop()
    this.runtimeEffectImageLoader.stop()
    this.runtimeVacuumMapImagePreloader.stop()
    this.reconnectTimer = null
    this.historyRetryTimer = 0
    this.runtimeHydrationRetryTimer = null
    this.runtimeHydrationRetryAttempt = 0
    disposeAllRuntimeDialogs()
    this.cleanupComponents()
    this.closeRuntimeDialog()
    this.pendingEntityDetails = null
    this.runtimeDialogScaleContext = null
    this.resizeObserver.disconnect()
    window.visualViewport?.removeEventListener('resize', this.boundResize)
    window.removeEventListener('orientationchange', this.boundResize)
    window.removeEventListener('online', this.boundReconnect)
    this.unwatchDisplay?.()
    this.unwatchDisplay = null
    document.removeEventListener('hb-screensaver-change', this.boundScreensaverChange)
    this.unbindPageCacheSuspend?.()
    this.unbindPageCacheResume?.()
    this.container.replaceChildren()
  }
}

Object.assign(PanelRenderer.prototype, geometryMethods as any)
Object.assign(PanelRenderer.prototype, {
  renderComponent,
  connectRuntime,
  updateChartHints: updateRuntimeChartHints,
  suspendRuntime,
  resumeRuntime,
  showCustomPopup,
  showEntityDetails,
  showWeatherForecast,
  showTimeCalendar,
  showScenePopup,
  showPresenceDetails,
  showVacuumDetails,
  showAirPurifierDetails,
  createClimateDetailsControls,
  createWaterHeaterExtensionControls,
  createLightDetailsControls,
  createCoverDetailsControls,
  createCapabilityDetailsControls,
} as any)
