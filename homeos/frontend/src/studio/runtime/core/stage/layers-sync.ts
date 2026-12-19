/** 舞台图层与布局同步：环境光层、NAS 浮层、布局度量、可见性门控。从 `runtime/core/stage.ts` 的 `mountStage()` 闭包切出，依赖袋 `StageLayersSyncDeps`。 */

import { GENERIC_DEVICE_KINDS, isGenericDeviceKind } from '../../device/device'
import { isMediaDeviceKind } from '@/studio/bridge/presets'
import { postHostMessage } from './stage-shared'
import { vacuumStatusPresentation } from '../../vacuum/vacuum'
import { syncUnderfloorHeatingVisibility } from '../../climate/underfloor-heating-state'
import { setMarkerAttr } from './stage-handlers'
import { carPortraitPanelOpen } from './camera-motion'
import { documentIdOf } from './entry-id'
import { devicePopupSettings, popupDeviceKeys, popupSettingsCustomEnabled } from '@/studio/shared/popup-placement'
import type { PopupDragState } from './popup-drag'

/** 依赖袋（宿主 `bootEditor` 作用域）：每次调用现取，等价闭包读值。族内互调留在模块内。 */
interface StageLayersSyncDeps {
  startupProgress: any
  isAwaitingFloorViewAdjust: any
  isRangeEditorOpen: any
  mountOptions: any
  selectedFloorId: any
  activeModule: any
  nasSyncSnapshot: any
  options: any
  deviceStates: any
  nasStatus: any
  projectorStatus: { sync: (next: Record<string, unknown>) => void }
  speakerStatusByModelType: Record<string, { sync: (next: Record<string, unknown>) => void }>
  collectNasBindings: any
  waterHeaterStatusByModelType: any
  entries: any
  collectGenericDeviceBindings: any
  environmentSyncSnapshot: any
  speakerRings: any
  collectSpeakerBindings: any
  carCharging: any
  airerMotion: any
  collectCoverBindings: any
  fanMotion: any
  isEditing: any
  popupEditing: any
  text: any
  focusedItemId: any
  televisionSyncSnapshot: any
  televisionScreens: any
  collectTelevisionBindings: any
  element: any
  mediaViewportSize: any
  containerViewportSize: any
  mediaScale: any
  value: any
  configuredModuleKinds: any
  navigationLayerElement: any
  floorTabsElement: any
  toolbarElement: any
  lightPanelSection: any
  popupDragState?: PopupDragState
  popupDragHandle?: HTMLElement | null
  combinationPanel?: any
  speakerPanel: any
  /** ⚠ 必须钉死接收者的包装（裸全局转发会 Illegal invocation）。 */
  getComputedStyle: any
  presentationLayerElement: any
  computePopupPlacement: any
  presentationUiSignatureCache: any
  cameraMotionSnapshot: any
  computeFocusInset: any
  panelDisplayMode: any
  focusInset: any
  renderMarkerPositions: any
  currentModuleBindings: any
  hasPendingStageRefresh: any
  hasIdleIconActivity: any
  isIdleIconHidden: any
  isUserActive: any
  isCameraRotating: any
  pageBehavior: any
  map: any
  findBindingById: any
  isOverviewOrAllFloors: any
  vacuumWorkingLayerElement: any
  markerLayerElement: any
  restoreFocusWithin: any
  canvasElement: any
  outgoingGhostAnimation: any
  lastInteractionMs: any
}

/** 投影仪与音响的状态灯：与 NAS 浮层同一份快照，只是绑定集合不同。 */
function syncMediaStatusOverlays(
  deps: StageLayersSyncDeps,
  overlay: { root: unknown; revision: number; enabled: boolean; sizeScale: number; brightness: number },
) {
  deps.projectorStatus.sync({
    root: overlay.root,
    revision: overlay.revision,
    bindings: (deps.collectTelevisionBindings() || []).filter(
      (mediaBinding: { deviceKind?: string }) => mediaBinding.deviceKind === 'projector',
    ),
    states: deps.deviceStates,
    enabled: overlay.enabled,
    sizeScale: overlay.sizeScale,
    brightness: overlay.brightness,
  })
  for (const speakerStatus of Object.values(deps.speakerStatusByModelType))
    speakerStatus.sync({
      root: overlay.root,
      revision: overlay.revision,
      bindings: deps.collectSpeakerBindings(),
      states: deps.deviceStates,
      enabled: overlay.enabled,
      sizeScale: overlay.sizeScale,
      brightness: overlay.brightness,
    })
}

export function syncNasOverlayCore(deps: StageLayersSyncDeps) {
  const isNasOverlayEnabled = deps.startupProgress > 0 && !deps.isAwaitingFloorViewAdjust && !deps.isRangeEditorOpen,
    nasModelRoot = deps.mountOptions.modelRoot,
    nasSceneRevision = deps.mountOptions.sceneRevision,
    nasSizeScale = deps.selectedFloorId === 'all' ? 0.75 : 1,
    nasBrightnessScale =
      deps.selectedFloorId !== 'all' &&
      (['devices', 'nas', 'speaker', 'water-heater'].includes(deps.activeModule) ||
        isMediaDeviceKind(deps.activeModule) ||
        isGenericDeviceKind(deps.activeModule))
        ? 1
        : 0.6
  if (
    !(
      deps.nasSyncSnapshot?.root === nasModelRoot &&
      deps.nasSyncSnapshot.revision === nasSceneRevision &&
      deps.nasSyncSnapshot.config === deps.options &&
      deps.nasSyncSnapshot.states === deps.deviceStates &&
      deps.nasSyncSnapshot.enabled === isNasOverlayEnabled &&
      deps.nasSyncSnapshot.sizeScale === nasSizeScale &&
      deps.nasSyncSnapshot.brightness === nasBrightnessScale
    )
  ) {
    ;(deps.nasSyncSnapshot = {
      root: nasModelRoot,
      revision: nasSceneRevision,
      config: deps.options,
      states: deps.deviceStates,
      enabled: isNasOverlayEnabled,
      sizeScale: nasSizeScale,
      brightness: nasBrightnessScale,
    }),
      deps.nasStatus.sync({
        root: nasModelRoot,
        revision: nasSceneRevision,
        bindings: deps.collectNasBindings(),
        states: deps.deviceStates,
        enabled: isNasOverlayEnabled,
        sizeScale: nasSizeScale,
        brightness: nasBrightnessScale,
      }),
      syncMediaStatusOverlays(deps, {
        root: nasModelRoot,
        revision: nasSceneRevision,
        enabled: isNasOverlayEnabled,
        sizeScale: nasSizeScale,
        brightness: nasBrightnessScale,
      })
    // deps 化后 `Object.values(...)` 的元素类型退化成 unknown（宿主侧靠推断拿到的类型没了），显式收窄回「带 sync 的模型助手」——这是本轮 deps 化唯一暴露出的类型洞（6j/7a 同款）。
    for (const waterHeaterStatus of Object.values(deps.waterHeaterStatusByModelType) as Array<{
      sync: (next: any) => void
    }>)
      waterHeaterStatus.sync({
        root: nasModelRoot,
        revision: nasSceneRevision,
        bindings: deps.options.environment?.waterHeaters || [],
        states: deps.deviceStates,
        enabled: isNasOverlayEnabled,
        sizeScale: nasSizeScale,
        brightness: nasBrightnessScale,
      })
    for (const statusGenericDeviceKind of GENERIC_DEVICE_KINDS)
      deps.entries[statusGenericDeviceKind].sync({
        root: nasModelRoot,
        revision: nasSceneRevision,
        bindings: deps.collectGenericDeviceBindings(statusGenericDeviceKind),
        states: deps.deviceStates,
        enabled: isNasOverlayEnabled,
        sizeScale: nasSizeScale,
        brightness: nasBrightnessScale,
      })
  }
}

export function syncEnvironmentLayersCore(deps: StageLayersSyncDeps) {
  if (deps.startupProgress === 0) return
  const environmentModelRoot = deps.mountOptions.modelRoot,
    environmentSceneRevision = deps.mountOptions.sceneRevision,
    environmentRevision = deps.mountOptions.environmentRevision ?? environmentSceneRevision,
    environmentDocument = deps.mountOptions.document
  ;(!deps.environmentSyncSnapshot ||
    deps.environmentSyncSnapshot.root !== environmentModelRoot ||
    deps.environmentSyncSnapshot.revision !== environmentSceneRevision ||
    deps.environmentSyncSnapshot.environmentRevision !== environmentRevision ||
    deps.environmentSyncSnapshot.source !== environmentDocument ||
    deps.environmentSyncSnapshot.config !== deps.options ||
    deps.environmentSyncSnapshot.states !== deps.deviceStates) &&
    (deps.speakerRings.sync({
      root: environmentModelRoot,
      revision: environmentSceneRevision,
      bindings: deps.collectSpeakerBindings(),
      states: deps.deviceStates,
    }),
    deps.carCharging.sync({
      root: environmentModelRoot,
      revision: environmentRevision,
      retainedRoots: deps.mountOptions.retainedModelRoots || [],
      bindings: deps.options.devices?.cars || [],
      states: deps.deviceStates,
    }),
    deps.airerMotion.sync({
      root: environmentModelRoot,
      revision: environmentRevision,
      bindings: deps.collectCoverBindings().filter((airerSyncBinding: any) => airerSyncBinding.airer),
      states: deps.deviceStates,
    }),
    deps.fanMotion.sync({
      root: environmentModelRoot,
      revision: environmentRevision,
      bindings: deps.options.environment?.fans || [],
      states: deps.deviceStates,
    }),
    // 地暖盘管：只在壁挂炉制热且楼层开关允许时显示；配置编辑预览保持楼层开关直出。
    !deps.isEditing &&
      syncUnderfloorHeatingVisibility({
        root: environmentModelRoot,
        environment: deps.options.environment,
        states: deps.deviceStates,
      }),
    (deps.environmentSyncSnapshot = {
      root: environmentModelRoot,
      revision: environmentSceneRevision,
      environmentRevision: environmentRevision,
      source: environmentDocument,
      config: deps.options,
      states: deps.deviceStates,
    }))
  const focusedModelKey =
    deps.activeModule !== 'light' && !deps.isAwaitingFloorViewAdjust && !deps.isRangeEditorOpen
      ? deps.isEditing
        ? deps.text
        : deps.focusedItemId
      : ''
  ;(deps.televisionSyncSnapshot?.root === environmentModelRoot &&
    deps.televisionSyncSnapshot.revision === environmentSceneRevision &&
    deps.televisionSyncSnapshot.config === deps.options &&
    deps.televisionSyncSnapshot.states === deps.deviceStates &&
    deps.televisionSyncSnapshot.focused === focusedModelKey &&
    deps.televisionSyncSnapshot.module === deps.activeModule) ||
    ((deps.televisionSyncSnapshot = {
      root: environmentModelRoot,
      revision: environmentSceneRevision,
      config: deps.options,
      states: deps.deviceStates,
      focused: focusedModelKey,
      module: deps.activeModule,
    }),
    deps.televisionScreens.sync({
      root: environmentModelRoot,
      revision: environmentSceneRevision,
      bindings: deps.collectTelevisionBindings(),
      states: deps.deviceStates,
      focusedModel: '',
      dimStrength: 0,
    }))
}

/** 布局同步的写入差分缓存：避免同一值反复写 CSS 变量 / 行内样式触发样式重算。 */
const layoutStyleCache = new WeakMap<HTMLElement, Map<string, string>>()
function writeLayoutStyle(element: HTMLElement, property: string, value: string) {
  let cache = layoutStyleCache.get(element)
  if (!cache) {
    cache = new Map()
    layoutStyleCache.set(element, cache)
  }
  if (cache.get(property) === value) return
  cache.set(property, value)
  if (property.startsWith('--')) element.style.setProperty(property, value)
  else (element.style as unknown as Record<string, string>)[property] = value
}
/**
 * 楼层栏尺寸缓存：以「字号 + 缩放 + 子项文本 + 字体加载状态」作为失效键，
 * 避免每次布局同步都强制回流，同时在楼层增删改名或字体落地后仍能重新测量。
 */
const floorTabsMeasures = new WeakMap<HTMLElement, { key: string; width: number; height: number }>()
/** 供 ResizeObserver 在楼层栏实际尺寸变化时主动失效缓存。 */
export function invalidateFloorTabsMeasure(element: HTMLElement | null | undefined) {
  if (element) floorTabsMeasures.delete(element)
}

export function syncLayoutMetricsCore(deps: StageLayersSyncDeps) {
  // ── 读阶段：批量收集所有布局度量，随后统一写入，避免 write→read 强制同步布局 ──
  const stageBoundingRect = deps.element.getBoundingClientRect(),
    sourceWidth = deps.mediaViewportSize?.width || stageBoundingRect.width,
    height = deps.mediaViewportSize?.height || stageBoundingRect.height
  if (!(sourceWidth > 0 && height > 0 && stageBoundingRect.width > 0 && stageBoundingRect.height > 0)) return
  ;(deps.containerViewportSize = {
    width: stageBoundingRect.width,
    height: stageBoundingRect.height,
  }),
    (deps.mediaScale = stageBoundingRect.width / sourceWidth)
  const stageScaleY = stageBoundingRect.height / height,
    // 触控缩放用等比 fit。
    uniformMediaScale = Math.min(deps.mediaScale, stageScaleY),
    hasMediaViewport = !!deps.mediaViewportSize,
    isTouchScalingEnabled = typeof deps.mountOptions < 'u' && hasMediaViewport,
    presentationWidth = isTouchScalingEnabled ? sourceWidth : stageBoundingRect.width,
    presentationHeight = isTouchScalingEnabled ? height : stageBoundingRect.height,
    uiScaleX = hasMediaViewport ? uniformMediaScale : 1,
    uiScaleY = hasMediaViewport ? uniformMediaScale : 1
  deps.value = hasMediaViewport
    ? {
        x: uiScaleX,
        y: uiScaleY,
        width: sourceWidth,
        height: height,
      }
    : null
  // 分类栏的 CSS 宽度（未乘缩放）：Tab 槽位 50px × 个数 + 容器左右内边距 6px。
  // 必须以 DOM 里实际可见的页签数量为准：`configuredModuleKinds` 只反映配置里启用的模块，
  // 而嵌入预览在 `refreshStageUi` 首次运行前会把 6 个页签全量渲染出来；按配置数量（常为 2）
  // 估算缩放上限会得到 2×，导致 6 个页签在 520px 宽度下溢出并被左右裁掉。
  const renderedModuleTabCount = deps.navigationLayerElement.querySelectorAll(
    '.i3d-module-tabs button:not([hidden])',
  ).length
  const categoryCount = renderedModuleTabCount || deps.configuredModuleKinds.length || 6
  const categoryBarWidth = categoryCount * 50 + 6
  /** 分类栏装得下的缩放上限（按舞台宽度收敛，两侧各留 12px，下限 1×）。 */
  const categoryFitScale = Math.max(1, (presentationWidth - 24) / categoryBarWidth)
  const navigationConfig = deps.options.navigation || {},
    normalizeNavigationScale = (navigationScaleConfig: any) =>
      Number.isFinite(navigationScaleConfig?.scale) ? Math.max(0.5, Math.min(10, navigationScaleConfig.scale)) : 1,
    normalizeNavigationFontSize = (navigationFontConfig: any) =>
      Number.isFinite(navigationFontConfig?.fontSize) ? Math.max(8, Math.min(48, navigationFontConfig.fontSize)) : 12,
    categoryScaleFactor = Math.min(2 * normalizeNavigationScale(navigationConfig.categories), categoryFitScale),
    floorScaleFactor = 2 * normalizeNavigationScale(navigationConfig.floors),
    floorFontSize = normalizeNavigationFontSize(navigationConfig.floors),
    navigationLayerHeight = deps.navigationLayerElement.offsetHeight || 36,
    toolbarHeight = deps.toolbarElement.offsetHeight || 30,
    lightPanelWidth = deps.lightPanelSection.offsetWidth || 360,
    lightPanelHeight = deps.lightPanelSection.scrollHeight || 400,
    lightPanelContentHeight =
      !deps.lightPanelSection.classList.contains('is-light-combination') &&
      deps.lightPanelSection.classList.contains('has-light-controls')
        ? lightPanelHeight
        : 0,
    speakerPanelReservedHeight = deps.speakerPanel.root.hidden
      ? lightPanelHeight
      : lightPanelHeight +
        Math.max(
          0,
          parseFloat(deps.getComputedStyle(deps.speakerPanel.root).maxHeight) - deps.speakerPanel.root.offsetHeight,
        )
  // 楼层栏宽度/高度只在字号、缩放、楼层项文本或字体加载状态变化时才可能变化。
  const floorTabsMeasureKey =
    floorFontSize +
    '|' +
    floorScaleFactor +
    '|' +
    deps.floorTabsElement.childElementCount +
    '|' +
    (deps.floorTabsElement.textContent || '') +
    '|' +
    (typeof document !== 'undefined' && document.fonts ? document.fonts.status : '')
  let floorTabsMeasure = floorTabsMeasures.get(deps.floorTabsElement)
  if (!floorTabsMeasure || floorTabsMeasure.key !== floorTabsMeasureKey) {
    floorTabsMeasure = { key: floorTabsMeasureKey, width: 0, height: 0 }
    floorTabsMeasures.set(deps.floorTabsElement, floorTabsMeasure)
  }
  // ── 写阶段：CSS 变量差分写入 ──
  writeLayoutStyle(deps.presentationLayerElement, '--i3d-presentation-width', presentationWidth + 'px')
  writeLayoutStyle(deps.presentationLayerElement, '--i3d-presentation-height', presentationHeight + 'px')
  writeLayoutStyle(deps.presentationLayerElement, '--i3d-touch-hit-width', 44 / uiScaleX + 'px')
  writeLayoutStyle(deps.presentationLayerElement, '--i3d-touch-hit-height', 44 / uiScaleY + 'px')
  writeLayoutStyle(deps.presentationLayerElement, '--i3d-media-canvas-width', sourceWidth + 'px')
  writeLayoutStyle(deps.presentationLayerElement, '--i3d-media-canvas-height', height + 'px')
  writeLayoutStyle(deps.presentationLayerElement, '--i3d-media-scale-x', String(uiScaleX))
  writeLayoutStyle(deps.presentationLayerElement, '--i3d-media-scale-y', String(uiScaleY))
  writeLayoutStyle(deps.presentationLayerElement, '--i3d-navigation-scale', String(categoryScaleFactor))
  writeLayoutStyle(deps.presentationLayerElement, '--i3d-floor-scale', String(floorScaleFactor))
  writeLayoutStyle(deps.presentationLayerElement, '--i3d-floor-font-size', floorFontSize + 'px')
  writeLayoutStyle(
    deps.presentationLayerElement,
    '--i3d-help-scale',
    String(Math.min(4, Math.max(1, 1 / Math.max(deps.mediaScale, 0.01)))),
  )
  // 楼层栏尺寸依赖字号变量：仅在缓存未命中时测量一次，且只此一次读布局。
  if (!floorTabsMeasure.width) {
    floorTabsMeasure.width = deps.floorTabsElement.offsetWidth || 80
    floorTabsMeasure.height = deps.floorTabsElement.offsetHeight || 120
  }
  const floorTabsWidth = floorTabsMeasure.width,
    floorTabsHeight = floorTabsMeasure.height
  const placeNavigationGroup = (
      navigationTargetElement: any,
      placementConfig: any,
      placementPercentPair: any,
      placementCenterScale: any,
      placementSpanPx: any,
      placementItemPx: any,
    ) => {
      const groupSpanX = placementSpanPx * placementCenterScale,
        groupSpanY = placementItemPx * placementCenterScale,
        clampPercent = (percentCoordinateKey: any, percentFallback: any) =>
          Number.isFinite(placementConfig?.[percentCoordinateKey])
            ? Math.max(0, Math.min(100, placementConfig[percentCoordinateKey]))
            : percentFallback,
        max = Math.max(
          12 + groupSpanX / 2,
          Math.min(
            presentationWidth - 12 - groupSpanX / 2,
            (presentationWidth * clampPercent('x', placementPercentPair[0])) / 100,
          ),
        ),
        navigationTopPosition = Math.max(
          12 + groupSpanY / 2,
          Math.min(
            presentationHeight - 12 - groupSpanY / 2,
            (presentationHeight * clampPercent('y', placementPercentPair[1])) / 100,
          ),
        )
      writeLayoutStyle(navigationTargetElement, 'left', max + 'px')
      writeLayoutStyle(navigationTargetElement, 'top', navigationTopPosition + 'px')
      return navigationTopPosition - groupSpanY / 2
    },
    navigationBottomOffset = placeNavigationGroup(
      deps.navigationLayerElement,
      navigationConfig.categories,
      [50, 94],
      categoryScaleFactor,
      categoryBarWidth,
      navigationLayerHeight,
    ),
    followOffsetClamp = Number.isFinite(navigationConfig.followOffset)
      ? Math.max(0, Math.min(300, navigationConfig.followOffset))
      : 16,
    toolbarThreshold = toolbarHeight * categoryScaleFactor,
    isToolbarAboveNavigation = navigationBottomOffset >= toolbarThreshold + 12
  writeLayoutStyle(
    deps.toolbarElement,
    'bottom',
    isToolbarAboveNavigation
      ? 'calc(100% + ' +
          Math.min(followOffsetClamp, navigationBottomOffset - toolbarThreshold - 12) / categoryScaleFactor +
          'px)'
      : 'auto',
  )
  writeLayoutStyle(deps.toolbarElement, 'top', isToolbarAboveNavigation ? 'auto' : 'calc(100% + 8px)')
  placeNavigationGroup(
    deps.floorTabsElement,
    navigationConfig.floors,
    [96, 50],
    floorScaleFactor,
    floorTabsWidth,
    floorTabsHeight,
  )
  const popupDefaultTop = Math.max(12, Math.min(height * 0.56 - 400, height - 812))
  writeLayoutStyle(
    deps.presentationLayerElement,
    '--i3d-navigation-bottom',
    Math.max(12, navigationBottomOffset - 50 * categoryScaleFactor) + 'px',
  )
  const focusedPopupEntry = deps.findBindingById(deps.focusedItemId),
    focusedPopupKeys = popupDeviceKeys(focusedPopupEntry, deps.focusedItemId),
    focusedPopupPreset: 'general' | 'camera' = focusedPopupEntry?.deviceKind === 'camera' ? 'camera' : 'general',
    baseGeneralPopupSettings = devicePopupSettings(deps.options.popupLayout, focusedPopupPreset, focusedPopupKeys)
  // 画布直接拖动期间先按本地草稿坐标定位；等编辑器回传的 popupLayout 已包含同一坐标后自动释放覆盖。
  const popupDragOverride = deps.popupDragState?.override
  let generalPopupSettings = baseGeneralPopupSettings
  if (popupDragOverride) {
    const matchesFocusedPopup = popupDragOverride.keys.some((dragKey) => focusedPopupKeys.includes(dragKey))
    if (!matchesFocusedPopup) {
      deps.popupDragState && (deps.popupDragState.override = null)
    } else {
      const baseMatchesDraggedPosition =
        baseGeneralPopupSettings &&
        popupSettingsCustomEnabled(baseGeneralPopupSettings) &&
        Math.round(Number(baseGeneralPopupSettings.x)) === popupDragOverride.placement.x &&
        Math.round(Number(baseGeneralPopupSettings.y)) === popupDragOverride.placement.y
      if (baseMatchesDraggedPosition) {
        deps.popupDragState && (deps.popupDragState.override = null)
      } else {
        generalPopupSettings = {
          ...(baseGeneralPopupSettings ?? {}),
          ...popupDragOverride.placement,
          custom: true,
        }
      }
    }
  }
  const isCarPortraitPopup = carPortraitPanelOpen(
      { options: deps.options, canvasElement: deps.canvasElement },
      focusedPopupEntry,
    ),
    customGeneralPopupSettings = popupSettingsCustomEnabled(generalPopupSettings) ? (generalPopupSettings ?? {}) : {},
    popupSettings = isCarPortraitPopup
      ? {
          ...customGeneralPopupSettings,
          custom: true,
          x: 50,
          y: 90,
          // 保留用户显式设定的最大高度，仅缺省时退到竖屏小车的紧凑弹窗高度。
          maxHeight: Number.isFinite(customGeneralPopupSettings.maxHeight) ? customGeneralPopupSettings.maxHeight : 40,
        }
      : generalPopupSettings,
    isLightCombinationPanel = deps.lightPanelSection.classList.contains('is-light-combination'),
    isDefaultLightCombination = isLightCombinationPanel && !popupSettingsCustomEnabled(popupSettings),
    combinationPanelHeight = 506
  const popupPlacement = deps.computePopupPlacement({
    width: presentationWidth,
    height: presentationHeight,
    panelWidth: lightPanelWidth,
    panelHeight: isDefaultLightCombination ? combinationPanelHeight : speakerPanelReservedHeight,
    defaultTop: popupDefaultTop,
    defaultScale: 2,
    settings: isDefaultLightCombination ? { custom: true, maxHeight: 92 } : popupSettings,
    fitContent: isDefaultLightCombination,
    fitHeight: isDefaultLightCombination ? combinationPanelHeight : undefined,
    minContentHeight: lightPanelContentHeight,
  })
  writeLayoutStyle(deps.lightPanelSection, '--i3d-control-max-height', popupPlacement.maxHeight + 'px')
  if (isLightCombinationPanel)
    deps.combinationPanel?.measure?.(isDefaultLightCombination ? combinationPanelHeight : popupPlacement.maxHeight)
  writeLayoutStyle(deps.lightPanelSection, '--i3d-control-top', popupPlacement.top + 'px')
  writeLayoutStyle(deps.lightPanelSection, '--i3d-control-scale', String(popupPlacement.scale))
  writeLayoutStyle(deps.lightPanelSection, 'right', popupPlacement.right + 'px')
  const isPopupDragEnabled =
    deps.isEditing === true &&
    deps.popupEditing === true &&
    !!focusedPopupEntry &&
    focusedPopupKeys.length > 0 &&
    !isCarPortraitPopup &&
    deps.lightPanelSection.classList.contains('is-open')
  deps.lightPanelSection.classList.toggle('is-popup-draggable', isPopupDragEnabled)
  if (deps.popupDragState) {
    deps.popupDragState.geometry = isPopupDragEnabled
      ? {
          focusedItemId: deps.focusedItemId,
          documentId: documentIdOf(focusedPopupEntry) || deps.focusedItemId,
          keys: focusedPopupKeys,
          preset: focusedPopupPreset,
          width: presentationWidth,
          height: presentationHeight,
          margin: popupPlacement.margin,
          scaledWidth: popupPlacement.width,
          scaledHeight: popupPlacement.height,
          left: popupPlacement.left,
          top: popupPlacement.top,
          scale: popupPlacement.scale,
        }
      : null
  }
  const popupDragHandle = deps.popupDragHandle
  if (popupDragHandle) {
    if (isPopupDragEnabled) {
      popupDragHandle.hidden = false
      popupDragHandle.style.left = popupPlacement.left + popupPlacement.width / 2 - 19 * popupPlacement.scale + 'px'
      popupDragHandle.style.top = popupPlacement.top + 5 * popupPlacement.scale + 'px'
      popupDragHandle.style.transform = 'scale(' + popupPlacement.scale + ')'
      popupDragHandle.style.transformOrigin = 'top left'
    } else {
      popupDragHandle.hidden = true
    }
  }
  writeLayoutStyle(deps.presentationLayerElement, 'width', presentationWidth + 'px')
  writeLayoutStyle(deps.presentationLayerElement, 'height', presentationHeight + 'px')
  writeLayoutStyle(
    deps.presentationLayerElement,
    'transform',
    isTouchScalingEnabled ? 'scale(' + uniformMediaScale + ',' + uniformMediaScale + ')' : 'none',
  )
  // 直接比对 5 个数值字段，取代每次 JSON.stringify 分配。
  const presentationUiSignature = {
    fixedUi: hasMediaViewport,
    width: presentationWidth,
    height: presentationHeight,
    uiScaleX: uiScaleX,
    uiScaleY: uiScaleY,
  }
  const cachedPresentationUi = deps.presentationUiSignatureCache
  const isPresentationUiChanged =
    typeof deps.presentationUiSignatureCache < 'u' &&
    (typeof cachedPresentationUi !== 'object' ||
      cachedPresentationUi === null ||
      cachedPresentationUi.fixedUi !== presentationUiSignature.fixedUi ||
      cachedPresentationUi.width !== presentationUiSignature.width ||
      cachedPresentationUi.height !== presentationUiSignature.height ||
      cachedPresentationUi.uiScaleX !== presentationUiSignature.uiScaleX ||
      cachedPresentationUi.uiScaleY !== presentationUiSignature.uiScaleY)
  isPresentationUiChanged &&
    ((deps.presentationUiSignatureCache = presentationUiSignature),
    postHostMessage({
      type: 'presentation-ui',
      fixedUi: hasMediaViewport,
      width: presentationWidth,
      height: presentationHeight,
      uiScaleX: uiScaleX,
      uiScaleY: uiScaleY,
      sourceWidth: sourceWidth,
      sourceHeight: height,
    }))
  deps.cameraMotionSnapshot?.focused && (deps.cameraMotionSnapshot.targetInset = deps.computeFocusInset())
  deps.panelDisplayMode &&
    deps.panelDisplayMode !== 'panel' &&
    !deps.cameraMotionSnapshot &&
    ((deps.focusInset = deps.computeFocusInset()), deps.mountOptions.setFocusViewport(deps.focusInset))
  deps.renderMarkerPositions(true)
}

export function syncStageVisibilityCore(deps: StageLayersSyncDeps) {
  const isFloorMotionUnrevealed =
      deps.cameraMotionSnapshot?.owner === 'floor' && !deps.cameraMotionSnapshot.markersRevealed,
    stageMarkerItems = deps.currentModuleBindings(),
    stageMarkersByIdMap = new Map(
      stageMarkerItems.map((stageMarkerEntry: any) => [stageMarkerEntry.id, stageMarkerEntry]),
    ),
    some =
      !deps.isEditing &&
      !deps.isAwaitingFloorViewAdjust &&
      stageMarkerItems.some(
        (visibilityMarker: any) =>
          visibilityMarker.visible !== false &&
          visibilityMarker.buttonHidden !== true &&
          visibilityMarker.hiddenClickable === true,
      ),
    isStageConcealed =
      isFloorMotionUnrevealed ||
      deps.hasPendingStageRefresh ||
      deps.hasIdleIconActivity ||
      deps.isIdleIconHidden ||
      (deps.isUserActive && !some) ||
      (deps.isCameraRotating && deps.pageBehavior.hideIconsWhileRotating === true) ||
      !!(deps.panelDisplayMode && !['edit', 'panel'].includes(deps.panelDisplayMode))
  for (const [stageMarkerId, stageMarkerElement] of deps.map) {
    const stageMarkerItem = stageMarkersByIdMap.get(stageMarkerId) || deps.findBindingById(stageMarkerId),
      isStageButtonHidden = !deps.isEditing && stageMarkerItem?.buttonHidden === true,
      isStageHiddenClickable =
        !deps.isEditing &&
        !deps.isAwaitingFloorViewAdjust &&
        !isStageButtonHidden &&
        stageMarkerItem?.hiddenClickable === true
    stageMarkerElement.disabled =
      deps.cameraMotionSnapshot?.owner === 'floor' ||
      isStageButtonHidden ||
      (!deps.isEditing && (deps.isOverviewOrAllFloors() || stageMarkerItem?.overviewQuip === true))
    const active =
        !deps.isEditing &&
        (stageMarkerItem?.passiveSensor ||
          (stageMarkerItem?.deviceKind === 'vacuum' &&
            vacuumStatusPresentation(stageMarkerItem, deps.deviceStates).active)),
      stageMarkerHostElement = active ? deps.vacuumWorkingLayerElement : deps.markerLayerElement
    stageMarkerElement.parentElement !== stageMarkerHostElement && stageMarkerHostElement.append(stageMarkerElement)
    const isStageMarkerIdleHidden =
      (isFloorMotionUnrevealed && active) ||
      (!active &&
        (deps.isUserActive || deps.isIdleIconHidden) &&
        !isStageHiddenClickable &&
        !deps.isEditing &&
        !deps.isAwaitingFloorViewAdjust)
    stageMarkerElement.classList.toggle('is-hidden-clickable', isStageHiddenClickable),
      stageMarkerElement.classList.toggle('is-idle-hidden', isStageMarkerIdleHidden),
      isStageMarkerIdleHidden ||
      isStageButtonHidden ||
      (!deps.isEditing && (deps.isOverviewOrAllFloors() || stageMarkerItem?.overviewQuip === true))
        ? (deps.restoreFocusWithin(stageMarkerElement), stageMarkerElement.setAttribute('inert', ''))
        : stageMarkerElement.removeAttribute('inert'),
      setMarkerAttr(
        stageMarkerElement,
        'title',
        isStageHiddenClickable ? '' : stageMarkerElement.getAttribute('aria-label') || '',
      )
  }
  isStageConcealed
    ? (deps.restoreFocusWithin(
        deps.markerLayerElement,
        deps.lightPanelSection.classList.contains('is-open') ? deps.lightPanelSection : deps.canvasElement,
      ),
      deps.markerLayerElement.setAttribute('inert', ''))
    : deps.outgoingGhostAnimation
      ? deps.markerLayerElement.setAttribute('inert', '')
      : deps.markerLayerElement.removeAttribute('inert'),
    deps.markerLayerElement.removeAttribute('aria-hidden'),
    isStageConcealed && deps.lastInteractionMs === null
      ? (deps.lastInteractionMs = performance.now())
      : isStageConcealed || (deps.lastInteractionMs = null),
    deps.markerLayerElement.classList.toggle('is-floor-concealed', isFloorMotionUnrevealed),
    deps.markerLayerElement.classList.toggle('is-concealed', isStageConcealed)
}
