import { createDeviceStateMemo } from './state-update-plan'
import { cameraLabelHeight } from '@/studio/shared/camera-models'
import { createAirerMotion } from '../airer/airer'
import { createAnimationVisibility } from './animation-work'
import { createCategoryTransitionDiagnostics } from '../navigation/navigation'
import { syncUnderfloorHeatingVisibility } from '../climate/underfloor-heating-state'
import { createFanMotion } from '../fan/fan'
import { createCarCharging } from '../vehicle/vehicle'
import { createCarPresence } from '../vehicle/car-presence'
import { createCarOpeningMotion } from '../vehicle/car-openings'
import { createCarTires } from '../vehicle/vehicle'
import { createSpeakerPanel } from '../speaker/speaker'
import { createSpeakerRings } from '../speaker/speaker'
import { interaction3dControlTimeout } from '@/studio/shared/util/control-timeout'
import { createMatrixPoseTracker } from '@/studio/shared/util/matrix-pose'
import { withPageAppearancePreset as applyPageAppearancePreset } from '@/studio/bridge/presets'
import { withRegionLightingPreset as applyRegionLightingPreset } from '@/studio/bridge/presets'
import { withInteractionLightEffects as applyInteractionLightEffects } from '@/studio/bridge/presets'
import { popupPlacement as computePopupPlacement } from '@/studio/bridge/presets'
import {
  buttonIconSize as resolveButtonIconSize,
  DEFAULT_BUTTON_SIZE as defaultButtonSize,
} from '@/studio/bridge/presets'
import { createPresenceScene, createPresenceWaves } from '../presence/presence'
import { createLockPanel } from '../security/security'
import { createLockMotion as createLockMotionImpl } from '../security/security'
import { createSecurityAlarmOverlay, isSecurityAlarmKind } from '../security/security'
import { doorModels } from '../security/security'
import { createWindowMotion } from '../window/window'
import { createWindowOpenerResolver, windowContacts } from '../window/window'
import { createSceneBackground } from './scene-background'
import { floorNavigationChoices } from './floor-choices'
import { createVacuumMotion, createVacuumFollowCamera, vacuumBirdCamera, vacuumFollowPose } from '../vacuum/vacuum'
import { createVacuumMaps, vacuumStatusPresentation, vacuumBindingsForMap, vacuumMapCapability } from '../vacuum/vacuum'
import type { VacuumFrame } from '../vacuum/vacuum-map-frame'
import { createRoborockPositionPoller, roborockPositionTargets } from '../vacuum/vacuum-position'
import { createTelevisionPanel } from '../television/television'
import { createTelevisionScreens } from '../television/television'
import { mediaDeviceIndicator } from '../television/television'
import { speakerIndicator } from '../speaker/speaker'
import { SPEAKER_MODEL_TYPES, speakerModelProfile } from '../speaker/speaker'
import { MEDIA_DEVICE_KINDS, isMediaDeviceKind, mediaDeviceProfile } from '@/studio/bridge/presets'
import { createDevicePanel } from '../device/device'
import { createDeviceStatusReader, gameConsoleIndicator, isGameConsoleKind } from '../device/device'
import { GENERIC_DEVICE_KINDS, genericDeviceProfile, isGenericDeviceKind } from '../device/device'
import { createNasPanel } from '../nas/nas'
import { createNasStatus } from '../nas/nas'
import { createCameraStatus } from '../camera/camera'
import { createCameraModelLookup, createCameraViews } from '../security/camera-view'
import { coverState, coverIconIsOn, coverCanAdjustBlades, doorSwitchState, doorOpenerDomain } from '../cover/cover'
import { createCoverFeedback } from '../cover/cover'
import { createCoverPanel } from '../cover/cover'
import { createCoverGroupPanel } from '../cover/cover'
import type { CurtainGroupLike } from '../cover/cover'
import { validCurtainGroups, curtainGroupEntryId } from '../cover/cover'
import { createCurtainMotion } from '../cover/cover'
import { createEnvironmentAirflow } from '../environment/environment-airflow'
import { createDeviceMist } from '../environment/device-mist'
import { createRangehoodAirflow } from '../environment/rangehood-airflow'
import { createComputerScreens } from '../device/device'
import { createScreenOutlines } from '../environment/environment-halos'
import { createClimateModeHistory } from '../climate/climate'
import { createClimatePanel } from '../climate/climate'
import { createEnvironmentScene } from '../environment/environment-scene'
import { startSceneSync } from './scene-sync'
import { createStateUpdatePlanner, lightBindingsForUpdate } from './state-update-plan'
import { createLightColorPicker, createLightModeMenu } from '../light/light'
import { createStageLightCard } from '../light/light-card'
import { createCombinationPanel, lightEntries } from '@/studio/shared/light-combinations'
import {
  createLightPreview,
  createLightStateCache,
  lightRenderState,
  lightState as computeLightState,
} from '../light/light'
import { createDampedCameraMotion } from '../camera/camera'
import { carClickAction } from '../vehicle/vehicle'
import { resolvePageBehavior, createIdleRotation, createIdleIconVisibility, createIdleFocusExit } from './idle-rotation'
import {
  lightPresetEntries,
  configuredModuleKinds,
  createStageModelIndex,
  postHostMessage,
  createStageElement,
  coverGeometryOverrides,
  expandGroupMembers,
  isSameCameraPose,
  syncPanelFit,
} from './stage/stage-shared'
import {
  clampScreenPercent,
  handleMarkerActivate as handleMarkerActivateImpl,
  isFixedPositionAlarm,
  modelBindingPosition,
  previewReferenceKey,
  previewSelectionOf,
  screenPointToFixedPercent as screenPointToFixedPercentImpl,
} from './stage/preview-markers'
export { createStageModelIndex } from './stage/stage-shared'
import { buildMetadata } from './stage/build-metadata'
import { documentIdOf, entryMatchesId, withStagePrefix } from './stage/entry-id'
import { devicePopupSettings, popupDeviceKeys } from '@/studio/shared/popup-placement'
import {
  createHandleHostMessage,
  createPickMarkerAtPoint,
  createRenderMarkerPositions,
  createRunFrame,
  createSyncMarkers,
  createUpdateDevicePanel,
  type StageHandlersHost,
} from './stage/stage-handlers'
import { buildFloorCameraConfig as buildFloorCameraConfigExternal } from './stage/floor-camera-config'
import { updateLampButtonCore, sendLightCommandCore } from './stage/lighting'
import {
  buildSliderControlCore,
  updateEditorSelectionCore,
  collectClimateBindingsCore,
  collectModuleBindingsCore,
  toggleModuleTabsCore,
  animateModuleSwitchCore,
} from './stage/controls'
import {
  syncCameraInteractionCore,
  advanceCameraMotionCore,
  exitFocusModeCore,
  focusMarkerByIdCore,
  activateMarkerCore,
  beginMarkerDragCore,
  endMarkerDragCore,
  carPortraitPanelOpen,
} from './stage/camera-motion'
import {
  syncNasOverlayCore,
  syncEnvironmentLayersCore,
  syncLayoutMetricsCore,
  invalidateFloorTabsMeasure,
  syncStageVisibilityCore,
} from './stage/layers-sync'
import { selectFloorCore, openRangeEditorCore, refreshStageUiCore, adoptSceneUpdateCore } from './stage/refresh'
import { rebuildCurtainMotionCore } from './stage/curtain-motion'
import { bindNavigationDragCore } from './stage/navigation-drag'
import { createPopupDragController, createPopupDragState } from './stage/popup-drag'
import { createStageContext } from './stage/stage-context'
import { createWeatherGroundEmitter, type WeatherGroundBounds } from './stage/weather-ground'
import { onPermanentPageHide } from './page-disposal'
import { installNativeSelectionGuard } from './native-selection'
import { createMarkerHold } from './marker-input'
import { runStageDisposeSteps } from './stage/dispose-pagehide'
import { installStageViewGestures } from './stage/view-gestures'
import { settleControlRequest, trackControlRequest } from './stage/control-requests'
import { createFocusExitListeners } from './stage/focus-exit-listeners'
import { controlErrorText } from '@/studio/shared/util/control-error'

/** 注入依赖袋的 `getComputedStyle` 必须**钉死接收者**：消费者写成 `deps.getComputedStyle(el)` 时接收者是袋对象本身，而 WebIDL 只认 Window，普通对象直接 `TypeError: Illegal invocation`（断点会在 `syncPanelChrome → refreshStageUi → toggleModuleTabsCore` 才暴露，而`stage-handlers.ts` 里的裸调用反而没事）。 */
const getComputedStyleForDeps = (measurementTarget: Element) => window.getComputedStyle(measurementTarget)
const EMPTY_STAGE_BINDINGS: any[] = []

export function mountStage(mountOptions: any) {
  const { THREE: three, container: element, canvas: canvasElement } = mountOptions
  // 换层 / 页面卸载时解绑
  let viewGestureHandle: { dispose: () => void } | null = null
  let stageOffscreenObserver: IntersectionObserver | null = null
  const ctx = createStageContext()
  ctx.pageBehavior = resolvePageBehavior()
  // 外移到 stage/preview-markers.ts 的两个函数在这里收口宿主值：调用点保持不变，签名收敛在入口。
  const handleMarkerActivate = (markerEntry: any) => handleMarkerActivateImpl(markerEntry, ctx)
  const screenPointToFixedPercent = (pointerEvent: { clientX: number; clientY: number }) =>
    screenPointToFixedPercentImpl(pointerEvent, element)
  const hasStageRect = () => !!ctx.value,
    noopStageCallback = () => {}

  const stateUpdatePlanner = createStateUpdatePlanner(),
    stageModelIndex = createStageModelIndex(mountOptions)
  const isOverviewOrAllFloors = () =>
      ctx.activeModule === 'overview' || (!ctx.isEditing && ctx.selectedFloorId === 'all'),
    matchesSelectedFloor = (floorBinding: any) =>
      ctx.selectedFloorId === 'all' || floorBinding.floorId === ctx.selectedFloorId
  const wakeSceneBackground = () => ctx.sceneBackground?.wake(),
    wakeBackgroundAnimation = () => ctx.sceneBackground?.wakeAnimation(),
    sceneBackgroundController = createSceneBackground(mountOptions, wakeSceneBackground),
    lockMotion = createLockMotionImpl(mountOptions),
    windowMotion = createWindowMotion(mountOptions),
    windowOpenerResolver = createWindowOpenerResolver()
  // 开窗器 / 窗磁解析出来的展示位置，按 `modelId:floorId` 缓存给配置面板和标记复用。
  const windowOpenerPreviews = new Map<string, any>()
  mountOptions.setBackgroundTheme?.(sceneBackgroundController)
  const set = new Set(),
    lightSyncKeySet = new Set(),
    map = new Map(),
    lightGroupByKey = new Map(),
    sceneCacheByKey = new Map(),
    scratchVector = new three.Vector3(),
    scratchRaycaster = new three.Raycaster(),
    scratchPointerNdc = new three.Vector2()
  const vector = createLightPreview(),
    lightHistoryScope = document.body?.dataset?.i3dLightHistoryScope
  const initialHaSource = document.body?.dataset?.i3dHaSource
  let trackedHaSource: string | undefined = typeof initialHaSource === 'string' ? initialHaSource : undefined
  if (lightHistoryScope || typeof trackedHaSource === 'string')
    try {
      ctx.lightHistoryStorage = window.localStorage
    } catch {
      /* 存储写入是 best-effort：隐私模式 / 配额 / 序列化失败都不应影响本次渲染 */
    }

  let lightStateCache = createLightStateCache({
      storage: ctx.lightHistoryStorage,
      scope: lightHistoryScope,
    }),
    climateModeHistory = createClimateModeHistory({
      storage: ctx.lightHistoryStorage,
      scope: lightHistoryScope,
      source: trackedHaSource,
    }),
    historyStorageScopeReady = true,
    historyScopeAbortController: AbortController | null = null,
    stageLifecycleDisposed = false
  function matchesCurrentHaSource(receivedState: any) {
    const receivedSource = receivedState?.newState?.haSource ?? receivedState?.haSource
    return typeof trackedHaSource != 'string' || typeof receivedSource != 'string' || receivedSource === trackedHaSource
  }
  function syncAirConditionerHistory(changedAirConditionerState: any = null) {
    if (!ctx.isEditing) {
      for (const airConditionerEntry of ctx.options.environment?.airConditioners || [])
        (!changedAirConditionerState || changedAirConditionerState.changed.has(airConditionerEntry.entityId)) &&
          climateModeHistory.observe(
            airConditionerEntry.entityId,
            (ctx.deviceStates as any)[airConditionerEntry.entityId],
          )
    }
  }
  const resolveDeviceState = (resolvedEntityId: any) => {
    const receivedState = (ctx.deviceStates as any)[resolvedEntityId]
    return matchesCurrentHaSource(receivedState)
      ? lightStateCache.resolve(resolvedEntityId || '', receivedState)
      : computeLightState(resolvedEntityId || '', receivedState)
  }
  const transformFloorCamera = (
      transformedFloorCameraPose: any,
      floorSelectionId = ctx.options.floorSelection,
      isImmediateCamera = false,
    ) =>
      mountOptions.transformCamera?.(transformedFloorCameraPose, floorSelectionId, isImmediateCamera) ??
      transformedFloorCameraPose,
    applyDefaultCamera = () => transformFloorCamera(mountOptions.cameraState(true), ctx.options.floorSelection, true)
  function buildFloorCameraConfig(rawFloorConfig: any) {
    return buildFloorCameraConfigExternal(rawFloorConfig, applyPageAppearancePreset, transformFloorCamera)
  }
  ctx.startupProgress = mountOptions.onStartupEffectsProgress ? 0 : 1
  const markerLayerElement = createStageElement('div', 'i3d-markers'),
    vacuumWorkingLayerElement = createStageElement('div', 'i3d-vacuum-working-layer')
  // 逐灯长按计时：监听挂在舞台根的捕获阶段，必须早于标记自己的 click。
  const markerHold = createMarkerHold(element)
  /** 四轮胎压叠加层：标签挂在标记层里，位置跟车模包围盒走。 */
  const carTires = createCarTires({ THREE: three, container: markerLayerElement })
  const scratchQuaternion = new three.Quaternion()
  const presentationLayerElement = createStageElement('div', 'i3d-presentation')
  const popupDragState = createPopupDragState()
  const securityAlarmOverlay = createSecurityAlarmOverlay(presentationLayerElement)
  const focusVignetteElement = createStageElement('div', 'i3d-focus-vignette')
  focusVignetteElement.setAttribute('aria-hidden', 'true')
  const toolbarElement = createStageElement('nav', 'i3d-toolbar'),
    navigationLayerElement = createStageElement('div', 'i3d-navigation'),
    floorTabsElement = createStageElement('nav', 'i3d-floor-tabs')
  floorTabsElement.setAttribute('aria-label', '选择楼层')
  const moduleTabsElement = createStageElement('nav', 'i3d-module-tabs')
  moduleTabsElement.setAttribute('aria-label', '3D 控制模块')
  const moduleTabsByKind = new Map()
  ctx.configuredModuleKinds = configuredModuleKinds(ctx.options)
  for (const [moduleKind, moduleLabel] of [
    ['overview', '3D'],
    ['light', '灯光'],
    ['environment', '环境'],
    ['devices', '设备'],
    ['vacuum', '扫地机'],
    ['security', '安防'],
  ]) {
    const moduleTabButton = createStageElement('button', '', moduleLabel)
    ;(moduleTabButton.type = 'button'),
      (moduleTabButton.dataset.module = moduleKind),
      moduleTabButton.style.setProperty('--i3d-tab-index', String(moduleTabsByKind.size)),
      moduleTabButton.addEventListener('click', () => {
        if (moduleTabsElement.dataset.dragged === 'true') {
          moduleTabsElement.dataset.dragged = ''
          return
        }
        selectModule(moduleKind)
      }),
      moduleTabsElement.append(moduleTabButton),
      moduleTabsByKind.set(moduleKind, moduleTabButton)
  }
  const moduleEmptyElement = createStageElement('p', 'i3d-module-empty')
  moduleEmptyElement.setAttribute('role', 'status'), (moduleEmptyElement.hidden = true)
  const restoreViewButton = createStageElement('button', '', '恢复视角')
  ;(restoreViewButton.type = 'button'), (restoreViewButton.hidden = true), toolbarElement.append(restoreViewButton)
  const lightPanelSection = createStageElement('section', 'i3d-light-panel')
  lightPanelSection.setAttribute('aria-label', '灯光控制'), lightPanelSection.setAttribute('inert', '')
  const popupDragHandle = createStageElement('button', 'i3d-popup-drag-handle')
  popupDragHandle.type = 'button'
  popupDragHandle.hidden = true
  popupDragHandle.title = '拖动调整弹窗位置'
  popupDragHandle.setAttribute('aria-label', '拖动调整弹窗位置')
  popupDragHandle.dataset.popupDragHandle = 'true'
  const lightPanelHeader = createStageElement('header'),
    lightHeadingElement = createStageElement('div', 'i3d-light-heading-text'),
    lightTitleElement = createStageElement('strong', '', '灯光'),
    deviceStatusElement = createStageElement('p', 'i3d-device-status')
  lightHeadingElement.append(lightTitleElement, deviceStatusElement)
  const powerButton = createStageElement('button', 'i3d-power')
  powerButton.type = 'button'
  const lampDrawingElement = createStageElement('span', 'i3d-lamp-drawing')
  lampDrawingElement.setAttribute('aria-hidden', 'true')
  const lampAuraElement = createStageElement('span', 'i3d-lamp-aura'),
    lampBodyElement = createStageElement('span', 'i3d-lamp-body')
  for (const lampPartName of ['cord', 'shade', 'bulb', 'filament'])
    lampBodyElement.append(createStageElement('i', 'i3d-lamp-' + lampPartName))
  lampDrawingElement.append(lampAuraElement, lampBodyElement),
    powerButton.append(lampDrawingElement),
    lightPanelHeader.append(lightHeadingElement, powerButton)
  const lightModeMenu = createLightModeMenu((menuMode: any) => {
    const menuLightEntry = getFocusedEntry()
    if (!menuLightEntry) return
    const menuLightRenderState = resolveLightState(menuLightEntry)
    lightColorPicker.cancel(),
      sendLightCommand(
        menuMode,
        menuMode === 'color'
          ? menuLightRenderState.colorHs || [0, 0]
          : menuMode === 'temperature'
            ? menuLightRenderState.kelvin || menuLightRenderState.minimum
            : true,
      )
  })
  lightHeadingElement.append(lightModeMenu.root)
  const lightControlsElement = createStageElement('div', 'i3d-light-controls'),
    lightColorPicker = createLightColorPicker({
      onPreview(previewColor: any) {
        const previewLightEntry = getFocusedEntry()
        if (!previewLightEntry || ctx.isEditing || !resolveLightState(previewLightEntry).available) return null
        const colorValue = vector.set(previewLightEntry.entityId, 'color', previewColor)
        return (
          wakeSceneBackground(),
          applyLightStates({
            preview: true,
          }),
          updateLampButton(resolveLightState(previewLightEntry)),
          colorValue
        )
      },
      onCommit: (committedColor: any) => void sendLightCommand('color', committedColor),
      onCancel(cancelEntityId: any, cancelReason: any) {
        vector.reject(cancelEntityId, cancelReason),
          applyLightStates({
            preview: true,
          }),
          updateDevicePanel()
      },
    })
  lightControlsElement.append(lightColorPicker.root)
  function stageControlsDeps() {
    return {
      get getFocusedEntry() {
        return getFocusedEntry
      },
      get isEditing() {
        return ctx.isEditing
      },
      get resolveLightState() {
        return resolveLightState
      },
      vector,
      wakeSceneBackground,
      get updateDevicePanel() {
        return updateDevicePanel
      },
      get applyLightStates() {
        return applyLightStates
      },
      get sendLightCommand() {
        return sendLightCommand
      },
      lightControlsElement,
      get currentModuleBindings() {
        return currentModuleBindings
      },
      get text() {
        return ctx.text
      },
      get editorSelectionElement() {
        return editorSelectionElement
      },
      get activeModule() {
        return ctx.activeModule
      },
      get selectedSecurityKind() {
        return ctx.selectedSecurityKind
      },
      get mountOptions() {
        return mountOptions
      },
      get editorSelectionOutlines() {
        return editorSelectionOutlines
      },
      get options() {
        return ctx.options
      },
      get stageModelIndex() {
        return stageModelIndex
      },
      isOverviewOrAllFloors,
      get collectSecurityBindings() {
        return collectSecurityBindings
      },
      get collectVacuumShortcuts() {
        return collectVacuumShortcuts
      },
      get editingVacuumId() {
        return ctx.editingVacuumId
      },
      get showAllLabels() {
        return ctx.showAllLabels
      },
      set showAllLabels(value: any) {
        ctx.showAllLabels = value === true
      },
      get collectGenericDeviceBindings() {
        return collectGenericDeviceBindings
      },
      get collectNasBindings() {
        return collectNasBindings
      },
      get collectVacuumBindings() {
        return collectVacuumBindings
      },
      get collectSpeakerBindings() {
        return collectSpeakerBindings
      },
      get collectTelevisionBindings() {
        return collectTelevisionBindings
      },
      get collectCoverBindings() {
        return collectCoverBindings
      },
      get collectGroupedCovers() {
        return collectGroupedCovers
      },
      // 开窗器 / 开门器：让「总览」也能列出
      get collectWindowOpenerBindings() {
        return windowOpeners
      },
      get collectDoorOpenerBindings() {
        return collectDoorOpenerBindings
      },
      get isModuleTabsHidden() {
        return ctx.isModuleTabsHidden
      },
      set isModuleTabsHidden(value) {
        ctx.isModuleTabsHidden = value
      },
      moduleTabsElement,
      get getComputedStyle() {
        return getComputedStyleForDeps
      },
      get moduleTabsAnimation() {
        return ctx.moduleTabsAnimation
      },
      set moduleTabsAnimation(value) {
        ctx.moduleTabsAnimation = value
      },
      get restoreFocusWithin() {
        return restoreFocusWithin
      },
      moduleTabsByKind,
      get configuredModuleKinds() {
        return ctx.configuredModuleKinds
      },
      markerLayerElement,
      get cancelGhostAnimation() {
        return cancelGhostAnimation
      },
      get map() {
        return map
      },
      get outgoingGhostAnimation() {
        return ctx.outgoingGhostAnimation
      },
      set outgoingGhostAnimation(value) {
        ctx.outgoingGhostAnimation = value
      },
      get syncStageVisibility() {
        return syncStageVisibility
      },
    }
  }

  function buildSliderControl(sliderLabelText: any, sliderKey: any, sliderMin: any, sliderMax: any) {
    return buildSliderControlCore(stageControlsDeps(), sliderLabelText, sliderKey, sliderMin, sliderMax)
  }
  function updateEditorSelection() {
    return updateEditorSelectionCore(stageControlsDeps())
  }
  function collectClimateBindings() {
    return collectClimateBindingsCore(stageControlsDeps())
  }
  function collectModuleBindings() {
    return collectModuleBindingsCore(stageControlsDeps())
  }
  function toggleModuleTabs(shouldHideTabs: any) {
    return toggleModuleTabsCore(stageControlsDeps(), shouldHideTabs)
  }
  function animateModuleSwitch(switchContent: any) {
    return animateModuleSwitchCore(stageControlsDeps(), switchContent)
  }
  const temperatureSlider = buildSliderControl('色温', 'temperature', '2000', '6500'),
    brightnessSlider = buildSliderControl('亮度', 'brightness', '1', '100'),
    lightPresetsElement = createStageElement('div', 'i3d-light-presets')
  lightPresetsElement.setAttribute('role', 'group'), lightPresetsElement.setAttribute('aria-label', '灯光预设')
  const lightPresetRecords = lightPresetEntries.map((presetEntry) => {
    const lightPresetButton = createStageElement('button', 'i3d-light-preset')
    lightPresetButton.type = 'button'
    const presetBrightnessLabel = createStageElement('small', '', presetEntry.brightness + '%')
    return (
      lightPresetButton.append(createStageElement('strong', '', presetEntry.label), presetBrightnessLabel),
      lightPresetButton.addEventListener('click', () => void sendLightCommand('preset', presetEntry)),
      lightPresetsElement.append(lightPresetButton),
      {
        ...presetEntry,
        button: lightPresetButton,
        detail: presetBrightnessLabel,
      }
    )
  })
  lightControlsElement.append(lightPresetsElement)
  const controlErrorElement = createStageElement('p', 'i3d-control-error')
  controlErrorElement.setAttribute('role', 'status')
  /** 在途控制请求登记表：`requestId → { resolve, reject }`。与 `postHostMessage({type:'control'})` 成对使用：发出时登记，收到回执 / 超时 / 错误时结算。 */
  const pendingControlRequestsByRequestId = new Map(),
    buildBindingCommand = (commandBinding: any, commandDevice: any) => ({
      ...commandBinding,
      // 绑定身份一律发**文档裸 id**：后端 `binding.id` 逐字比对（主绑定走`_filter_environment_bindings`，媒体走 `_match_media_bindings`），舞台定位键（`television:<uuid>` / `cover:<uuid>`）一条都匹配不上 → 恒定 403。换算只有一处，见 `entry-id.ts`；`documentIdOf` 对裸 id 是恒等变换，无需分支。
      bindingId: documentIdOf(commandDevice),
      bindingFloorId: commandDevice.floorId,
      bindingModelId: commandDevice.modelId,
    }),
    climatePanel = createClimatePanel({
      modeHistory: climateModeHistory,
      onLayout: (climateLayout: any = null) => {
        ctx.isEditing &&
          ['climate', 'fan', 'purifier', 'water-heater', 'bath-heater', 'exhaust-fan', 'heating-boiler'].includes(
            ctx.activeModule,
          ) &&
          getFocusedEntry() &&
          postHostMessage({
            type: 'edit',
            action: 'purifier-layout',
            // 布局回写按文档裸 id 找条目
            id: documentIdOf(getFocusedEntry()),
            extraControls: climateLayout,
          })
      },
      onControl: (climateControl: any = null, climateDeviceState: any = null) =>
        new Promise<void>((climateResolve, climateReject) => {
          const climateBinding = collectClimateBindings().find(
              (climateCandidate) =>
                climateDeviceState &&
                (climateCandidate.id === climateDeviceState.id ||
                  'climate:' + climateCandidate.id === climateDeviceState.id) &&
                climateCandidate.floorId === climateDeviceState.floorId &&
                climateCandidate.modelId === climateDeviceState.modelId,
            ),
            extraControlKind = climateBinding?.exhaustFan
              ? 'exhaust-fan-extra'
              : climateBinding?.pedestalFan
                ? 'fan-extra'
                : climateBinding?.waterHeater
                  ? 'water-heater-extra'
                  : climateBinding?.heatingBoiler || climateBinding?.climateType === 'heating-boiler'
                    ? 'heating-boiler-extra'
                    : climateBinding?.climateType === 'bath-heater'
                      ? 'climate-extra'
                      : climateBinding?.airPurifier || climateBinding?.entityId?.startsWith('fan.')
                        ? 'purifier-extra'
                        : 'climate-extra',
            isExtraControlMatch = climateControl.deviceKind?.endsWith('-extra')
              ? climateControl.deviceKind === extraControlKind &&
                climateBinding?.extraControls?.some(
                  (matchedExtraControl: any) => matchedExtraControl.entityId === climateControl.entityId,
                )
              : climateBinding?.entityId === climateControl.entityId &&
                (climateBinding?.exhaustFan
                  ? climateControl.deviceKind === 'exhaust-fan'
                  : !!climateBinding?.pedestalFan == (climateControl.deviceKind === 'fan'))
          if (
            !ctx.isControlReady ||
            ctx.isEditing ||
            ctx.isControlBusy ||
            !isExtraControlMatch ||
            !matchesSelectedFloor(climateBinding || {}) ||
            climateBinding?.visible === false ||
            ctx.activeModule !== (climateBinding?.waterHeater ? 'devices' : 'environment') ||
            !climateBinding?.modelId ||
            !climateBinding.modelAvailable
          ) {
            // 连接没就绪与「设备不可控」是两件事：前者要说清楚命令有没有发出去。
            ctx.isControlReady
              ? climateReject(new Error('当前设备不可控制。'))
              : climateReject(refuseDisconnectedControl())
            return
          }
          const climateRequestId = 'climate-' + ++ctx.num
          trackControlRequest(
            pendingControlRequestsByRequestId,
            climateRequestId,
            { resolve: climateResolve, reject: climateReject },
            interaction3dControlTimeout(climateControl) + 2000,
            () => settleClimateRequest(climateRequestId, '请求超时，请检查设备状态。'),
          ),
            postHostMessage({
              type: 'control',
              requestId: climateRequestId,
              command:
                climateBinding.climateType === 'bath-heater'
                  ? buildBindingCommand(
                      {
                        ...climateControl,
                        deviceKind: climateControl.deviceKind?.endsWith('-extra') ? 'climate-extra' : 'bath-heater',
                      },
                      climateBinding,
                    )
                  : climateControl.deviceKind?.endsWith('-extra')
                    ? buildBindingCommand(climateControl, climateBinding)
                    : climateBinding?.heatingBoiler || climateBinding?.climateType === 'heating-boiler'
                      ? buildBindingCommand(
                          {
                            ...climateControl,
                            deviceKind: 'heating-boiler',
                          },
                          climateBinding,
                        )
                      : climateControl,
            })
        }),
    })
  function settleClimateRequest(climateSettledRequestId: any, climateSettleErrorMessage: any) {
    settleControlRequest(pendingControlRequestsByRequestId, climateSettledRequestId, climateSettleErrorMessage)
  }
  const tiltPreviewByCoverKey = new Map(),
    computeCoverKey = (coverKeyBinding: any) =>
      JSON.stringify([coverKeyBinding.entityId, coverKeyBinding.coverKind === 'dream' ? 'dream' : 'rail']),
    findCoverBinding = (coverLookupEntityId: any, coverLookupBinding: any) =>
      collectCoverBindings().find(
        (coverLookupCandidate) =>
          coverLookupCandidate.entityId === coverLookupEntityId &&
          (!coverLookupBinding?.id ||
            coverLookupCandidate.id === coverLookupBinding.id ||
            'cover:' + coverLookupCandidate.id === coverLookupBinding.id),
      )
  if (lightHistoryScope)
    try {
      ctx.coverFeedbackStorage = window.sessionStorage
    } catch {
      /* 存储写入是 best-effort：隐私模式 / 配额 / 序列化失败都不应影响本次渲染 */
    }
  const coverControlRequestsByRequestId = new Map(),
    coverFeedback = createCoverFeedback({
      commandPreview: true,
      storage: ctx.coverFeedbackStorage,
      scope: lightHistoryScope,
    }),
    dreamTiltFeedback = createCoverFeedback({
      commandPreview: true,
      travelTime: 2400,
    })
  function pruneTiltPreviews() {
    for (const [coverFeedbackKey, coverFeedbackState] of tiltPreviewByCoverKey) {
      const primaryFeedbackState = coverFeedback.read(coverFeedbackKey, undefined),
        tiltFeedbackState = dreamTiltFeedback.read(coverFeedbackKey, undefined)
      if (!primaryFeedbackState?.available || !tiltFeedbackState?.available) {
        tiltPreviewByCoverKey.delete(coverFeedbackKey)
        continue
      }
      if (
        primaryFeedbackState.positionReported &&
        primaryFeedbackState.raw.attributes.current_position !== coverFeedbackState.reported
      ) {
        tiltPreviewByCoverKey.delete(coverFeedbackKey)
        continue
      }
      Math.abs((tiltFeedbackState.position ?? -100) - 50) > 0.01 ||
        (tiltPreviewByCoverKey.delete(coverFeedbackKey),
        coverFeedback.startPreview(coverFeedbackKey, coverFeedbackState.requestId))
    }
  }
  const nextCoverFeedbackDelay = () => Math.min(coverFeedback.nextDelay(), dreamTiltFeedback.nextDelay())
  function readCoverFeedback(
    feedbackBinding: any,
    initialCoverState = coverState(
      feedbackBinding.entityId,
      (ctx.deviceStates as any)[feedbackBinding.entityId],
      feedbackBinding,
    ),
  ) {
    if (feedbackBinding.airer) return airerMotion.read(feedbackBinding, initialCoverState)
    const baseCoverFeedback = coverFeedback.read(computeCoverKey(feedbackBinding), initialCoverState)
    if (feedbackBinding.coverKind !== 'dream') return baseCoverFeedback
    const tiltCoverFeedback = dreamTiltFeedback.read(computeCoverKey(feedbackBinding), undefined),
      hasDreamTiltPreview = tiltPreviewByCoverKey.has(computeCoverKey(feedbackBinding))
    return {
      ...baseCoverFeedback,
      ...(hasDreamTiltPreview
        ? {
            state: 'opening',
            opening: true,
            closing: false,
            moving: true,
            closedConfirmed: false,
          }
        : {}),
      tiltPosition: tiltCoverFeedback?.position ?? initialCoverState.tiltPosition,
      tiltTarget: tiltCoverFeedback?.targetPosition ?? null,
      error: tiltCoverFeedback?.error || baseCoverFeedback?.error || '',
    }
  }
  const coverPanelOptions = {
      onPreview: (previewDeviceBinding: any, previewPosition: any, previewTargetBinding: any) => {
        const previewCoverBinding = findCoverBinding(previewDeviceBinding, previewTargetBinding)
        if (!previewCoverBinding) return
        if (previewCoverBinding.airer) return readCoverFeedback(previewCoverBinding)
        const previewCoverKey = computeCoverKey(previewCoverBinding)
        return (
          (previewPosition !== null &&
            previewCoverBinding?.coverKind === 'dream' &&
            !coverCanAdjustBlades(
              coverState(
                previewCoverBinding.entityId,
                (ctx.deviceStates as any)[previewCoverBinding.entityId],
                previewCoverBinding,
              ),
              readCoverFeedback(previewCoverBinding),
            )) ||
            (previewPosition === null
              ? (dreamTiltFeedback.report(previewCoverKey, null), coverFeedback.report(previewCoverKey, null))
              : (previewCoverBinding.coverKind === 'dream' ? dreamTiltFeedback : coverFeedback).report(
                  previewCoverKey,
                  previewPosition,
                ),
            syncCoverIconStates(),
            wakeSceneBackground()),
          readCoverFeedback(previewCoverBinding)
        )
      },
      onControl: (coverControlRequest: any, coverControlBinding: any) =>
        new Promise((coverResolve, coverReject) => {
          const coverActionBinding = findCoverBinding(coverControlRequest.entityId, coverControlBinding)
          if (
            !ctx.isControlReady ||
            ctx.isEditing ||
            ctx.isControlBusy ||
            ctx.activeModule !== (coverActionBinding?.airer ? 'devices' : 'environment') ||
            !coverActionBinding?.modelId ||
            !coverActionBinding.modelAvailable ||
            !matchesSelectedFloor(coverActionBinding) ||
            (coverActionBinding.doorOpener && coverActionBinding.visible === false)
          ) {
            coverReject(
              new Error(
                coverActionBinding?.doorOpener
                  ? '当前开门器不可控制。'
                  : coverActionBinding?.windowOpener
                    ? '当前开窗器不可控制。'
                    : coverActionBinding?.airer
                      ? '当前晾衣架不可控制。'
                      : '当前窗帘不可控制。',
              ),
            )
            return
          }
          // 开关型门机单独走两步态通道：不挂窗帘位置反馈，也不允许并发重复触发。
          if (coverActionBinding.doorOpener && doorOpenerDomain(coverActionBinding) === 'switch') {
            const doorSwitchStatus = doorSwitchState(
              coverActionBinding,
              (ctx.deviceStates as any)?.[coverActionBinding.entityId],
              null,
            )
            if (
              coverControlRequest.domain !== 'switch' ||
              !doorSwitchStatus.ready ||
              [...coverControlRequestsByRequestId.values()].some(
                (pendingRequestEntry: any) =>
                  pendingRequestEntry.doorSwitch && pendingRequestEntry.entityId === coverActionBinding.entityId,
              )
            ) {
              coverReject(new Error('门机开关暂不可用，请稍后重试。'))
              return
            }
            const doorSwitchRequestId = 'door-switch-' + ++ctx.num,
              doorSwitchTimeoutId = setTimeout(
                () => failCoverRequest(doorSwitchRequestId, '请求超时，请检查设备状态。'),
                interaction3dControlTimeout(coverControlRequest) + 2000,
              )
            coverControlRequestsByRequestId.set(doorSwitchRequestId, {
              resolve: coverResolve,
              reject: coverReject,
              timeout: doorSwitchTimeoutId,
              key: computeCoverKey(coverActionBinding),
              entityId: coverActionBinding.entityId,
              doorSwitch: true,
              feedback: null,
            })
            postHostMessage({
              type: 'control',
              requestId: doorSwitchRequestId,
              command: coverControlRequest,
            })
            syncMarkers()
            wakeSceneBackground()
            return
          }
          if (coverActionBinding.airer) {
            const airerRequestId = 'airer-' + ++ctx.num
            trackControlRequest(
              mediaControlRequestsByRequestId,
              airerRequestId,
              { resolve: coverResolve, reject: coverReject },
              interaction3dControlTimeout(coverControlRequest) + 2000,
              () => settleMediaRequest(airerRequestId, '请求超时，请检查设备状态。'),
            ),
              postHostMessage({
                type: 'control',
                requestId: airerRequestId,
                command: {
                  ...coverControlRequest,
                  deviceKind: 'airer',
                },
              })
            return
          }
          const coverEntryKey = computeCoverKey(coverActionBinding),
            tiltCommand = {
              ...coverControlRequest,
              entityId: coverEntryKey,
            },
            coverRequestId = 'cover-' + ++ctx.num,
            coverRequestTimeoutId = setTimeout(
              () => failCoverRequest(coverRequestId, '请求超时，请检查设备状态。'),
              interaction3dControlTimeout(coverControlRequest) + 2000,
            )
          rebuildCurtainMotion()
          const includes =
            coverActionBinding.coverKind === 'dream' &&
            ['set_cover_position', 'set_cover_tilt_position'].includes(coverControlRequest.service)
          if (
            includes &&
            !coverCanAdjustBlades(
              coverState(
                coverActionBinding.entityId,
                (ctx.deviceStates as any)[coverActionBinding.entityId],
                coverActionBinding,
              ),
              readCoverFeedback(coverActionBinding),
            )
          ) {
            clearTimeout(coverRequestTimeoutId), coverReject(new Error('只有确认整体完全关闭且停止后，才能调整叶片。'))
            return
          }
          let isDreamTiltPreview = false
          if (!includes && coverActionBinding.coverKind === 'dream') {
            tiltPreviewByCoverKey.delete(coverEntryKey)
            const coverBindingState = readCoverFeedback(coverActionBinding)
            ;(isDreamTiltPreview =
              coverControlRequest.service === 'open_cover' &&
              coverBindingState.tiltPosition !== null &&
              Math.abs(coverBindingState.tiltPosition - 50) > 0.01),
              isDreamTiltPreview &&
                tiltPreviewByCoverKey.set(coverEntryKey, {
                  requestId: coverRequestId,
                  reported: coverBindingState.raw.attributes.current_position,
                }),
              coverControlRequest.service === 'stop_cover'
                ? dreamTiltFeedback.begin(tiltCommand, coverRequestId)
                : dreamTiltFeedback.begin(
                    {
                      ...tiltCommand,
                      service: 'set_cover_position',
                      data: {
                        position: 50,
                      },
                    },
                    coverRequestId,
                  )
          }
          const activeCoverFeedback = includes ? dreamTiltFeedback : coverFeedback
          activeCoverFeedback.begin(
            includes
              ? {
                  ...tiltCommand,
                  service: 'set_cover_position',
                  data: {
                    position: coverControlRequest.data.tilt_position ?? coverControlRequest.data.position,
                  },
                }
              : tiltCommand,
            coverRequestId,
            {
              defer: isDreamTiltPreview,
            },
          ),
            syncCoverIconStates(),
            coverControlRequestsByRequestId.set(coverRequestId, {
              resolve: coverResolve,
              reject: coverReject,
              timeout: coverRequestTimeoutId,
              key: coverEntryKey,
              feedback: activeCoverFeedback,
            }),
            postHostMessage({
              type: 'control',
              requestId: coverRequestId,
              command: coverControlRequest,
            }),
            syncMarkers(),
            wakeSceneBackground()
        }),
    },
    coverPanel = createCoverPanel({
      ...coverPanelOptions,
      onLayout: (coverLayout) => {
        ctx.isEditing &&
          ctx.activeModule === 'airer' &&
          getFocusedEntry() &&
          postHostMessage({
            type: 'edit',
            action: 'purifier-layout',
            id: documentIdOf(getFocusedEntry()),
            extraControls: coverLayout,
          })
      },
      onExtraControl: (coverExtraControl) =>
        new Promise((coverExtraResolve, coverExtraReject) => {
          const extraControlEntry = getFocusedEntry()
          if (
            !ctx.isControlReady ||
            ctx.isEditing ||
            ctx.isControlBusy ||
            ctx.activeModule !== 'devices' ||
            !extraControlEntry?.airer ||
            !extraControlEntry.modelAvailable ||
            !matchesSelectedFloor(extraControlEntry) ||
            !(extraControlEntry.extraControls || []).some(
              (extraControlCandidate: any) => extraControlCandidate.entityId === coverExtraControl.entityId,
            )
          ) {
            coverExtraReject(new Error('当前晾衣架不可控制。'))
            return
          }
          const airerExtraRequestId = 'airer-extra-' + ++ctx.num
          trackControlRequest(
            mediaControlRequestsByRequestId,
            airerExtraRequestId,
            { resolve: coverExtraResolve, reject: coverExtraReject },
            interaction3dControlTimeout(coverExtraControl) + 2000,
            () => settleMediaRequest(airerExtraRequestId, '请求超时，请检查设备状态。'),
          ),
            postHostMessage({
              type: 'control',
              requestId: airerExtraRequestId,
              command: buildBindingCommand(
                {
                  ...coverExtraControl,
                  deviceKind: 'airer-extra',
                },
                extraControlEntry,
              ),
            })
        }),
    }),
    coverGroupPanel = createCoverGroupPanel(coverPanelOptions)
  function failCoverRequest(coverFailedRequestId: any, coverFailedErrorMessage: any, coverResult?: any) {
    const coverRequestEntry = coverControlRequestsByRequestId.get(coverFailedRequestId)
    if (!coverRequestEntry) return
    clearTimeout(coverRequestEntry.timeout), coverControlRequestsByRequestId.delete(coverFailedRequestId)
    if (coverRequestEntry.doorSwitch) {
      coverFailedErrorMessage
        ? coverRequestEntry.reject(new Error(coverFailedErrorMessage))
        : coverRequestEntry.resolve(coverResult)
      return
    }
    coverFailedErrorMessage
      ? (tiltPreviewByCoverKey.get(coverRequestEntry.key)?.requestId === coverFailedRequestId &&
          tiltPreviewByCoverKey.delete(coverRequestEntry.key),
        dreamTiltFeedback.fail(coverRequestEntry.key, coverFailedRequestId, coverFailedErrorMessage),
        coverRequestEntry.feedback.fail(coverRequestEntry.key, coverFailedRequestId, coverFailedErrorMessage),
        syncCoverIconStates(),
        updateDevicePanel(),
        wakeSceneBackground(),
        coverRequestEntry.reject(new Error(coverFailedErrorMessage)))
      : coverRequestEntry.resolve(coverResult)
  }
  const mediaControlRequestsByRequestId = new Map(),
    controlMediaDevice = (mediaCommand: any = null, mediaTargetEntry = getFocusedEntry()) =>
      new Promise<void>((mediaResolve, mediaReject) => {
        if (
          !ctx.isControlReady ||
          ctx.isEditing ||
          ctx.isControlBusy ||
          ctx.activeModule !== 'devices' ||
          !(isMediaDeviceKind(mediaTargetEntry?.deviceKind) || mediaTargetEntry?.deviceKind === 'speaker') ||
          mediaCommand.deviceKind !== mediaTargetEntry.deviceKind ||
          !mediaTargetEntry.modelAvailable ||
          !matchesSelectedFloor(mediaTargetEntry) ||
          ((['turn_on', 'turn_off'].includes(mediaCommand.service) && mediaTargetEntry.powerEntityId) ||
            mediaTargetEntry.entityId) !== mediaCommand.entityId
        ) {
          mediaReject(new Error('当前媒体设备不可控制。'))
          return
        }
        const mediaRequestId = 'television-' + ++ctx.num
        trackControlRequest(
          mediaControlRequestsByRequestId,
          mediaRequestId,
          { resolve: mediaResolve, reject: mediaReject, entityId: mediaCommand.entityId },
          interaction3dControlTimeout(mediaCommand) + 2000,
          () => settleMediaRequest(mediaRequestId, '请求超时，请检查设备状态。'),
        ),
          postHostMessage({
            type: 'control',
            requestId: mediaRequestId,
            // 绑定身份走 `buildBindingCommand`：它会剥掉「设备」大类的 `<deviceKind>:` 前缀。直接传 `mediaTargetEntry.id` 会把 `television:<uuid>` 当成绑定 id 发给后端，后端按裸 id 比对必然落空 → 403「此电源实体未配置到当前电视。」。
            command: buildBindingCommand(mediaCommand, mediaTargetEntry),
          })
      }),
    speakerPanel = createSpeakerPanel({
      onControl: controlMediaDevice,
    }),
    nasPanel = createNasPanel({
      // 预览里拖动排序/缩放卡片后回传布局，仅在编辑态且正在编辑 NAS 时提交。
      onLayout: (nasLayout: { id?: string; group: string; layout: unknown }) => {
        ctx.isEditing &&
          ctx.activeModule === 'nas' &&
          getFocusedEntry()?.id === nasLayout.id &&
          postHostMessage({
            type: 'edit',
            action: 'nas-layout',
            ...nasLayout,
          })
      },
    }),
    televisionPanel = createTelevisionPanel({
      onControl: controlMediaDevice,
    }),
    devicePanel = createDevicePanel({
      onLayout: (genericDeviceLayout: any = null) => {
        ctx.isEditing &&
          isGenericDeviceKind(ctx.activeModule) &&
          getFocusedEntry() &&
          postHostMessage({
            type: 'edit',
            action: 'device-layout',
            id: documentIdOf(getFocusedEntry()),
            extraControls: genericDeviceLayout,
          })
      },
      onControl: (genericDeviceControl: any) =>
        new Promise((genericDeviceResolve, genericDeviceReject) => {
          const genericDeviceEntry = getFocusedEntry()
          if (
            !ctx.isControlReady ||
            ctx.isEditing ||
            ctx.isControlBusy ||
            ctx.activeModule !== 'devices' ||
            !isGenericDeviceKind(genericDeviceEntry?.deviceKind) ||
            !genericDeviceEntry.modelAvailable ||
            !(genericDeviceEntry.extraControls || []).some(
              (genericDeviceExtraControl: any) => genericDeviceExtraControl.entityId === genericDeviceControl.entityId,
            )
          ) {
            genericDeviceReject(ctx.isControlReady ? new Error('当前设备不可控制。') : refuseDisconnectedControl())
            return
          }
          const deviceRequestId = 'device-' + ++ctx.num
          trackControlRequest(
            mediaControlRequestsByRequestId,
            deviceRequestId,
            { resolve: genericDeviceResolve, reject: genericDeviceReject },
            interaction3dControlTimeout(genericDeviceControl) + 2000,
            () => settleMediaRequest(deviceRequestId, '请求超时，请检查设备状态。'),
          ),
            postHostMessage({
              type: 'control',
              requestId: deviceRequestId,
              command: buildBindingCommand(genericDeviceControl, genericDeviceEntry),
            })
        }),
    })
  function settleMediaRequest(mediaSettledRequestId: any, mediaSettleErrorMessage: any) {
    settleControlRequest(mediaControlRequestsByRequestId, mediaSettledRequestId, mediaSettleErrorMessage)
  }
  const lockPanel = createLockPanel({
    onControl: (lockControl: any) =>
      new Promise((lockResolve, lockReject) => {
        const lockEntry = getFocusedEntry()
        if (
          !ctx.isControlReady ||
          ctx.isEditing ||
          ctx.isControlBusy ||
          ctx.activeModule !== 'security' ||
          lockEntry?.deviceKind !== 'lock' ||
          !lockEntry.modelAvailable ||
          lockControl.entityId !== lockEntry.entityId
        ) {
          lockReject(new Error('当前门锁不可控制。'))
          return
        }
        const lockRequestId = 'lock-' + ++ctx.num
        trackControlRequest(
          mediaControlRequestsByRequestId,
          lockRequestId,
          { resolve: lockResolve, reject: lockReject },
          interaction3dControlTimeout(lockControl) + 2000,
          () => settleMediaRequest(lockRequestId, '请求超时，请检查门锁状态。'),
        ),
          postHostMessage({
            type: 'control',
            requestId: lockRequestId,
            command: lockControl,
          })
      }),
  })
  lightPanelSection.append(
    lightPanelHeader,
    lightControlsElement,
    controlErrorElement,
    climatePanel.root,
    coverPanel.root,
    coverGroupPanel.root,
    nasPanel.root,
    televisionPanel.root,
    speakerPanel.root,
    devicePanel.root,
    lockPanel.root,
  )
  const lightCombinationPanel = createCombinationPanel({
    makeElement: (tagName: string, className?: string, text?: string) =>
      createStageElement(tagName, className, text) as HTMLElement,
    makeCard: (slotElement: HTMLElement, getItem: any, onControl: any) =>
      createStageLightCard({
        panel: slotElement,
        element: (tagName: string, className?: string, text?: string) =>
          createStageElement(tagName, className, text) as HTMLElement,
        current: getItem,
        control: onControl,
        syncPanel: () => updateDevicePanel(),
        lightPanelState: (lightItem: any) => resolveLightState(lightItem),
        lightPreview: vector as any,
        wakeStage: () => wakeSceneBackground(),
        syncLightStates: (previewOptions?: { preview?: boolean }) => applyLightStates(previewOptions),
        renderedState: (lightItem: any) => resolveLightState(lightItem),
        moveFocusOut: (controlsElement: HTMLElement, panelElement: HTMLElement) =>
          restoreFocusWithin(controlsElement, panelElement),
        pending: lightGroupByKey as any,
        editing: () => ctx.isEditing || !ctx.isControlReady,
        source: () => 0,
      }),
    lightPanelState: (lightItem: any) => resolveLightState(lightItem),
    control: (serviceName: any, serviceValue: any, commandItem: any) => {
      void sendLightCommand(serviceName, serviceValue, commandItem)
    },
    pending: lightGroupByKey as any,
    enabled: () =>
      !ctx.isEditing &&
      ctx.isControlReady &&
      !ctx.isControlBusy &&
      ctx.activeModule === 'light' &&
      !isOverviewOrAllFloors(),
  })
  lightPanelSection.append(lightCombinationPanel.root)
  const curtainMotion = createCurtainMotion({
    THREE: three,
    requestRender: () => wakeBackgroundAnimation(),
  })
  function syncCoverIconStates() {
    for (const trackedCoverBinding of ctx.trackedCoverBindings) {
      const trackedCoverState = readCoverFeedback(trackedCoverBinding)
      trackedCoverBinding.airer ||
        curtainMotion.setState(trackedCoverBinding.id, trackedCoverState, {
          immediate: true,
        })
      const coverIconElement = map.get('cover:' + trackedCoverBinding.id)
      coverIconElement &&
        coverIconElement.classList.toggle('is-on', coverIconIsOn(trackedCoverBinding, trackedCoverState))
    }
    for (const curtainGroupBinding of buildCurtainGroups()) {
      const coverGroupElement = map.get(
        ctx.isEditing
          ? curtainGroupBinding!.id
          : curtainGroupBinding!.isCurtainGroup
            ? 'cover:' + curtainGroupBinding!.id
            : 'cover:' + curtainGroupBinding!.id,
      )
      coverGroupElement &&
        curtainGroupBinding!.memberItems.forEach((groupMemberBinding: any, groupMemberIndex: number) => {
          const memberCoverElement = coverGroupElement.children[groupMemberIndex],
            memberCoverState = readCoverFeedback(groupMemberBinding)
          memberCoverElement?.classList.toggle(
            'is-on',
            groupMemberBinding.modelAvailable && coverIconIsOn(groupMemberBinding, memberCoverState),
          ),
            memberCoverElement?.classList.toggle(
              'is-offline',
              !ctx.isEditing &&
                (!groupMemberBinding.entityId || !groupMemberBinding.modelAvailable || !memberCoverState?.available),
            )
        })
    }
  }
  // 依赖袋全部由 getter/常量组成，单例复用即可；逐帧新建会反复创建几十个 getter 闭包。
  let stageCurtainMotionDepsCache: any = null
  function stageCurtainMotionDeps() {
    return (stageCurtainMotionDepsCache ||= {
      get mountOptions() {
        return mountOptions
      },
      get curtainSyncSnapshot() {
        return ctx.curtainSyncSnapshot
      },
      set curtainSyncSnapshot(value) {
        ctx.curtainSyncSnapshot = value
      },
      get options() {
        return ctx.options
      },
      get deviceStates() {
        return ctx.deviceStates
      },
      get editing() {
        return ctx.isEditing
      },
      syncCoverIconStates,
      get collectCoverBindings() {
        return collectCoverBindings
      },
      get collectPreviewCovers() {
        return collectPreviewCovers
      },
      get trackedCoverBindings() {
        return ctx.trackedCoverBindings
      },
      set trackedCoverBindings(value) {
        ctx.trackedCoverBindings = value
      },
      get list() {
        return ctx.list
      },
      set list(value) {
        ctx.list = value
      },
      curtainMotion,
      get coverFeedback() {
        return coverFeedback
      },
      get computeCoverKey() {
        return computeCoverKey
      },
      get dreamTiltFeedback() {
        return dreamTiltFeedback
      },
      tiltPreviewByCoverKey,
      pruneTiltPreviews,
      get startupProgress() {
        return ctx.startupProgress
      },
      nextCoverFeedbackDelay,
    })
  }

  function rebuildCurtainMotion() {
    return rebuildCurtainMotionCore(stageCurtainMotionDeps())
  }
  mountOptions.setCurtainSync?.(rebuildCurtainMotion)
  // 舞台内的状态指示灯自己算迟滞：reader 持有 memory，数值落在恢复区间时保持上一次状态。渲染路径始终读 `states`；`status-history-states` 只用历史快照**预热迟滞记忆**（`_0x71f4b0` 分支：仅调用 reader，不参与渲染），也不触发重算。
  const deviceStatusHistoryStates: Record<string, any> = {},
    deviceStatusReader = createDeviceStatusReader(),
    /** 舞台图标指示灯：游戏机走 `gameConsoleIndicator`（mode → status，steady），其余走迟滞 reader。 */
    readDeviceStatus = (device: any, entityStates: any = {}) =>
      isGameConsoleKind(device?.deviceKind)
        ? gameConsoleIndicator(device, entityStates || {})
        : deviceStatusReader(device, entityStates || {}),
    /** 历史快照覆盖的设备集合：排除计量表的通用设备集合 + 热水器。 */
    indicatorHistoryDevices = () => [
      ...GENERIC_DEVICE_KINDS.filter(
        (indicatorDeviceKind: any) => !genericDeviceProfile(indicatorDeviceKind).meter,
      ).flatMap(
        (indicatorDeviceKind: any) => ctx.options.devices?.[genericDeviceProfile(indicatorDeviceKind).collection] || [],
      ),
      ...(ctx.options.environment?.waterHeaters || []),
    ],
    switchStatusSource = (haSource: any) => {
      typeof haSource === 'string' && deviceStatusReader.switchSource(haSource)
    },
    observeStatusHistory = (entityStates: any, changedStates: any = null) => {
      deviceStatusReader.retain(indicatorHistoryDevices())
      deviceStatusReader.observe(entityStates || {}, changedStates)
    },
    /** 推进 reader 的迟滞记忆（纯副作用）。 */
    seedStatusHistory = () => {
      deviceStatusReader.retain(indicatorHistoryDevices())
      for (const indicatorDevice of indicatorHistoryDevices())
        deviceStatusReader(indicatorDevice, deviceStatusHistoryStates)
    },
    /** 让若干实体的**迟滞记忆**失效（同款：直接转给 reader，不重算、不动渲染结果）。旧记忆已经和服务器对不上，留着会让数值指示灯拿过期判断卡在「激活/恢复」某一侧；清掉后等下一帧真实状态重新判定。 */
    invalidateStatusHistory = (invalidatedEntityIds: any, scopeSource?: any) => {
      deviceStatusReader.forgetEntities(invalidatedEntityIds, scopeSource)
    },
    nasStatus = createNasStatus({
      THREE: three,
      requestFrame: () => {
        mountOptions.requestRender?.(), wakeBackgroundAnimation()
      },
    }),
    entries = Object.fromEntries(
      GENERIC_DEVICE_KINDS.map((waterHeaterKindName) => [
        waterHeaterKindName,
        createNasStatus({
          THREE: three,
          modelType: genericDeviceProfile(waterHeaterKindName).modelType,
          readState: readDeviceStatus,
          requestFrame: () => {
            mountOptions.requestRender?.(), wakeBackgroundAnimation()
          },
        }),
      ]),
    ),
    projectorStatus = createNasStatus({
      THREE: three,
      modelType: 'projector',
      readState: mediaDeviceIndicator,
      requestFrame: () => {
        mountOptions.requestRender?.(), wakeBackgroundAnimation()
      },
    }),
    speakerStatusByModelType = Object.fromEntries(
      SPEAKER_MODEL_TYPES.filter((speakerModelType) => speakerModelType !== 'speaker').map((speakerModelType) => [
        speakerModelType,
        createNasStatus({
          THREE: three,
          modelType: speakerModelType,
          readState: speakerIndicator,
          requestFrame: () => {
            mountOptions.requestRender?.(), wakeBackgroundAnimation()
          },
        }),
      ]),
    ),
    waterHeaterStatusByModelType = Object.fromEntries(
      ['storagewaterheater', 'gaswaterheater'].map((waterHeaterModelType) => [
        waterHeaterModelType,
        createNasStatus({
          THREE: three,
          modelType: waterHeaterModelType,
          readState: readDeviceStatus,
          requestFrame: () => {
            mountOptions.requestRender?.(), wakeBackgroundAnimation()
          },
        }),
      ]),
    )
  const cameraStatus = createCameraStatus({
    THREE: three,
    requestFrame: () => mountOptions.requestRender?.(),
  })
  function syncCameraOverlay() {
    if (ctx.startupProgress === 0) return
    const cameraSyncRoot = mountOptions.modelRoot,
      cameraSyncRevision = mountOptions.sceneRevision,
      isCameraOverlayEnabled = !ctx.isAwaitingFloorViewAdjust && !ctx.isRangeEditorOpen,
      cameraBrightnessScale = ctx.activeModule === 'security' && ctx.selectedFloorId !== 'all' ? 1 : 0.55
    const cameraViewTarget = ctx.focusedItemId || (ctx.isEditing ? ctx.text : '')
    if (
      ctx.cameraSyncSnapshot?.root === cameraSyncRoot &&
      ctx.cameraSyncSnapshot.revision === cameraSyncRevision &&
      ctx.cameraSyncSnapshot.config === ctx.options &&
      ctx.cameraSyncSnapshot.states === ctx.deviceStates &&
      ctx.cameraSyncSnapshot.enabled === isCameraOverlayEnabled &&
      ctx.cameraSyncSnapshot.brightness === cameraBrightnessScale &&
      ctx.cameraSyncSnapshot.activeModule === ctx.activeModule &&
      ctx.cameraSyncSnapshot.selectedFloorId === ctx.selectedFloorId &&
      ctx.cameraSyncSnapshot.selectedSecurityKind === ctx.selectedSecurityKind &&
      ctx.cameraSyncSnapshot.isEditing === ctx.isEditing &&
      ctx.cameraSyncSnapshot.target === cameraViewTarget &&
      ctx.cameraSyncSnapshot.floorTransitionActive === !!mountOptions.floorTransitionActive &&
      ctx.cameraSyncSnapshot.cameraMotionOwner === (ctx.cameraMotionSnapshot?.owner || '')
    )
      return
    ctx.cameraSyncSnapshot = {
      root: cameraSyncRoot,
      revision: cameraSyncRevision,
      config: ctx.options,
      states: ctx.deviceStates,
      enabled: isCameraOverlayEnabled,
      brightness: cameraBrightnessScale,
      activeModule: ctx.activeModule,
      selectedFloorId: ctx.selectedFloorId,
      selectedSecurityKind: ctx.selectedSecurityKind,
      isEditing: ctx.isEditing,
      target: cameraViewTarget,
      floorTransitionActive: !!mountOptions.floorTransitionActive,
      cameraMotionOwner: ctx.cameraMotionSnapshot?.owner || '',
    }
    const cameraSceneBindings = (ctx.options.security?.cameras || []).map((cameraSceneBinding: any) => {
      const cameraSceneModel = stageModelIndex.item(cameraSceneBinding.floorId, cameraSceneBinding.modelId, 'camera')
      return {
        ...cameraSceneBinding,
        width: cameraSceneModel?.width || 0.2,
        height: cameraSceneModel?.height || 0.3,
        depth: cameraSceneModel?.depth || 0.2,
      }
    })
    cameraStatus.sync({
      root: cameraSyncRoot,
      revision: cameraSyncRevision,
      bindings: cameraSceneBindings,
      states: ctx.deviceStates,
      enabled: isCameraOverlayEnabled,
      brightness: cameraBrightnessScale,
    })
    cameraViews.sync({
      bindings: ctx.options.security?.cameras || [],
      enabled:
        ctx.activeModule === 'security' &&
        ctx.selectedFloorId !== 'all' &&
        isCameraOverlayEnabled &&
        mountOptions.floorTransitionActive !== true &&
        ctx.cameraMotionSnapshot?.owner !== 'floor' &&
        (!ctx.isEditing || ctx.selectedSecurityKind === 'camera'),
      editing: ctx.isEditing,
      target: cameraViewTarget,
      floorId: ctx.selectedFloorId,
      style: ctx.options.materialThemeId ? 'custom' : ctx.options.sceneStyle,
    })
  }
  // 逐帧调用的 syncNasOverlay / syncEnvironmentLayers 共用同一依赖袋，避免每帧重建几十个访问器。
  let stageLayersSyncDepsCache: any = null
  function stageLayersSyncDeps() {
    return (stageLayersSyncDepsCache ||= {
      get startupProgress() {
        return ctx.startupProgress
      },
      get isAwaitingFloorViewAdjust() {
        return ctx.isAwaitingFloorViewAdjust
      },
      get isRangeEditorOpen() {
        return ctx.isRangeEditorOpen
      },
      get mountOptions() {
        return mountOptions
      },
      get selectedFloorId() {
        return ctx.selectedFloorId
      },
      get activeModule() {
        return ctx.activeModule
      },
      get nasSyncSnapshot() {
        return ctx.nasSyncSnapshot
      },
      set nasSyncSnapshot(value) {
        ctx.nasSyncSnapshot = value
      },
      get options() {
        return ctx.options
      },
      get deviceStates() {
        return ctx.deviceStates
      },
      get nasStatus() {
        return nasStatus
      },
      get projectorStatus() {
        return projectorStatus
      },
      get speakerStatusByModelType() {
        return speakerStatusByModelType
      },
      get collectNasBindings() {
        return collectNasBindings
      },
      get waterHeaterStatusByModelType() {
        return waterHeaterStatusByModelType
      },
      get entries() {
        return entries
      },
      get collectGenericDeviceBindings() {
        return collectGenericDeviceBindings
      },
      get environmentSyncSnapshot() {
        return ctx.environmentSyncSnapshot
      },
      set environmentSyncSnapshot(value) {
        ctx.environmentSyncSnapshot = value
      },
      get speakerRings() {
        return speakerRings
      },
      get collectSpeakerBindings() {
        return collectSpeakerBindings
      },
      get carCharging() {
        return carCharging
      },
      get airerMotion() {
        return airerMotion
      },
      get collectCoverBindings() {
        return collectCoverBindings
      },
      get fanMotion() {
        return fanMotion
      },
      get isEditing() {
        return ctx.isEditing
      },
      get popupEditing() {
        return ctx.popupEditing
      },
      get text() {
        return ctx.text
      },
      get focusedItemId() {
        return ctx.focusedItemId
      },
      get televisionSyncSnapshot() {
        return ctx.televisionSyncSnapshot
      },
      set televisionSyncSnapshot(value) {
        ctx.televisionSyncSnapshot = value
      },
      get televisionScreens() {
        return televisionScreens
      },
      get collectTelevisionBindings() {
        return collectTelevisionBindings
      },
      element,
      get mediaViewportSize() {
        return ctx.mediaViewportSize
      },
      get containerViewportSize() {
        return ctx.containerViewportSize
      },
      set containerViewportSize(value) {
        ctx.containerViewportSize = value
      },
      get mediaScale() {
        return ctx.mediaScale
      },
      set mediaScale(value) {
        ctx.mediaScale = value
      },
      get value() {
        return ctx.value
      },
      set value(value) {
        ctx.value = value
      },
      get configuredModuleKinds() {
        return ctx.configuredModuleKinds
      },
      get navigationLayerElement() {
        return navigationLayerElement
      },
      get floorTabsElement() {
        return floorTabsElement
      },
      toolbarElement,
      lightPanelSection,
      get popupDragState() {
        return popupDragState
      },
      get popupDragHandle() {
        return popupDragHandle
      },
      get combinationPanel() {
        return lightCombinationPanel
      },
      get speakerPanel() {
        return speakerPanel
      },
      get getComputedStyle() {
        return getComputedStyleForDeps
      },
      presentationLayerElement,
      computePopupPlacement,
      get presentationUiSignatureCache() {
        return ctx.presentationUiSignatureCache
      },
      set presentationUiSignatureCache(value) {
        ctx.presentationUiSignatureCache = value
      },
      get cameraMotionSnapshot() {
        return ctx.cameraMotionSnapshot
      },
      get computeFocusInset() {
        return computeFocusInset
      },
      get panelDisplayMode() {
        return ctx.panelDisplayMode
      },
      get focusInset() {
        return ctx.focusInset
      },
      set focusInset(value) {
        ctx.focusInset = value
      },
      get renderMarkerPositions() {
        return renderMarkerPositions
      },
      get currentModuleBindings() {
        return currentModuleBindings
      },
      get hasPendingStageRefresh() {
        return ctx.hasPendingStageRefresh
      },
      get hasIdleIconActivity() {
        return ctx.hasIdleIconActivity
      },
      get isIdleIconHidden() {
        return ctx.isIdleIconHidden
      },
      get isUserActive() {
        return ctx.isUserActive
      },
      get isCameraRotating() {
        return ctx.isCameraRotating
      },
      get pageBehavior() {
        return ctx.pageBehavior
      },
      get map() {
        return map
      },
      get findBindingById() {
        return findBindingById
      },
      isOverviewOrAllFloors,
      get vacuumWorkingLayerElement() {
        return vacuumWorkingLayerElement
      },
      markerLayerElement,
      get restoreFocusWithin() {
        return restoreFocusWithin
      },
      canvasElement,
      get outgoingGhostAnimation() {
        return ctx.outgoingGhostAnimation
      },
      get lastInteractionMs() {
        return ctx.lastInteractionMs
      },
      set lastInteractionMs(value) {
        ctx.lastInteractionMs = value
      },
    })
  }

  function syncNasOverlay() {
    return syncNasOverlayCore(stageLayersSyncDeps())
  }
  function syncEnvironmentLayers() {
    return syncEnvironmentLayersCore(stageLayersSyncDeps())
  }
  function syncLayoutMetrics() {
    return syncLayoutMetricsCore(stageLayersSyncDeps())
  }
  function syncStageVisibility() {
    return syncStageVisibilityCore(stageLayersSyncDeps())
  }
  // 动画可见性裁剪：包围球 + 视锥（`animation-work`）。反射通道单独放行（镜子里的设备仍要动），与上游 `mayReflect` 语义一致。
  const animationVisibility = createAnimationVisibility({
      THREE: three,
      getCamera: (visibilityTarget: any) => mountOptions.presentationCamera?.(visibilityTarget) || mountOptions.camera,
      getRevision: () => mountOptions.environmentRevision ?? mountOptions.sceneRevision,
    }),
    cameraModelLookup = createCameraModelLookup(),
    cameraViews = createCameraViews(mountOptions, {
      findCamera: cameraModelLookup,
      isVisible: (cameraModel: any, localSphere: any) => animationVisibility.visible(cameraModel, { localSphere }),
      wake: wakeBackgroundAnimation,
    }),
    // 持续动画帧：优先走宿主的"动态渲染"通道（studio 有），运行时就退回普通渲染。
    requestAnimation = () => {
      mountOptions.requestDynamicRender?.() ?? mountOptions.requestEffectRender?.() ?? mountOptions.requestRender?.(),
        wakeBackgroundAnimation()
    },
    televisionScreens = createTelevisionScreens({
      THREE: three,
      requestFrame: (televisionModelRoot) => {
        mountOptions.requestRender?.(),
          mountOptions.invalidateReflections?.(televisionModelRoot),
          wakeBackgroundAnimation()
      },
    }),
    airerMotion = createAirerMotion({
      requestFrame: () => {
        mountOptions.requestRender?.(), wakeBackgroundAnimation()
      },
      requestAnimation,
      setRenderObjects: (airerRenderObjects: unknown[]) =>
        mountOptions.setDynamicRenderObjects?.('airer', airerRenderObjects),
    }),
    fanMotion = createFanMotion({
      THREE: three,
      requestFrame: () => {
        mountOptions.requestRender?.(), wakeBackgroundAnimation()
      },
      requestAnimation: requestAnimation,
      isVisible: (fanModel: any) => animationVisibility.visible(fanModel, { reflected: true }),
      setRenderObjects: (fanRenderObjects: any[]) => mountOptions.setDynamicRenderObjects?.('fan', fanRenderObjects),
    }),
    carCharging = createCarCharging({
      requestFrame: () => {
        mountOptions.requestRender?.(), wakeBackgroundAnimation()
      },
      isVisible: (carModel: any) => animationVisibility.visible(carModel, { reflected: true }),
    }),
    /** 车辆「在家 / 离家」驶离动画。与 `carCharging` 同一套节流通道：`setDynamicRenderObjects('car-presence', …)` 把在动的车交给反射 / 阴影重算，`requestFrame` 只做唤醒。 */
    carPresence = createCarPresence({
      requestFrame: () => {
        mountOptions.requestRender?.(), wakeBackgroundAnimation()
      },
      setRenderObjects: (presenceRenderObjects: unknown[]) =>
        mountOptions.setDynamicRenderObjects?.('car-presence', presenceRenderObjects),
      // 车影修复：车影/移动标记变化时让接触阴影重烘焙（离场后不保留原车位的影子）。
      onShadowChange: () => {
        mountOptions.requestRender?.()
        // 渲染环暴露的显式入口
        mountOptions.refreshContactShadow?.()
        mountOptions.invalidateContactShadow?.()
      },
      // 车长取摆放物品的 depth：同一套车模可以按用户缩放，位移要跟着变。
      vehicleLength: (presenceBinding: any) =>
        stageModelIndex.item(presenceBinding.floorId, presenceBinding.modelId)?.depth ?? null,
    }),
    /** 车辆四门 / 前后备箱开合。开合件是独立模型，索引靠 (floorId, modelId) 配对。 */
    carOpenings = createCarOpeningMotion({
      THREE: three,
      requestFrame: () => {
        mountOptions.requestRender?.(), wakeBackgroundAnimation()
      },
      setRenderObjects: (openingRenderObjects: unknown[]) =>
        mountOptions.setDynamicRenderObjects?.('car-openings', openingRenderObjects),
    })
  const startupEffectsUnsubscribe = mountOptions.onStartupEffectsProgress?.((startupProgressValue: any) => {
    const isStartupBeforeFirstFrame = ctx.startupProgress === 0
    ;(ctx.startupProgress = startupProgressValue),
      carCharging.setPresentationGain(startupProgressValue),
      (markerLayerElement.style.opacity = vacuumWorkingLayerElement.style.opacity = String(startupProgressValue)),
      presentationLayerElement.classList.toggle('i3d-startup-effects-pending', startupProgressValue === 0),
      ctx.hasStartupProgressListener &&
        isStartupBeforeFirstFrame &&
        startupProgressValue > 0 &&
        ((ctx.lastIdleFrameMs = 0), syncLockMotion(), syncMarkers(), wakeSceneBackground())
  })
  ctx.hasStartupProgressListener = true
  const speakerRings = createSpeakerRings({
    requestFrame: () => {
      mountOptions.requestRender?.(), wakeBackgroundAnimation()
    },
    isVisible: (speakerModel: any) => animationVisibility.visible(speakerModel, { reflected: true }),
  })
  const deviceStateMemo = createDeviceStateMemo()
  function syncStartupDeviceLayers() {
    if (ctx.startupProgress > 0) return
    syncNasOverlay()
    const startupSyncRoot = mountOptions.modelRoot,
      startupSyncRevision = mountOptions.sceneRevision,
      environmentRevision = mountOptions.environmentRevision ?? startupSyncRevision,
      startupSyncDocument = mountOptions.document
    ;(ctx.startupDeviceSyncSnapshot?.root === startupSyncRoot &&
      ctx.startupDeviceSyncSnapshot.revision === startupSyncRevision &&
      ctx.startupDeviceSyncSnapshot.environmentRevision === environmentRevision &&
      ctx.startupDeviceSyncSnapshot.source === startupSyncDocument &&
      ctx.startupDeviceSyncSnapshot.config === ctx.options &&
      ctx.startupDeviceSyncSnapshot.states === ctx.deviceStates) ||
      // 启动阶段同样按壁挂炉制热状态同步地暖盘管显隐（`syncEnvironmentLayers` 在`startupProgress === 0` 时会提前返回）；编辑态保留楼层开关预览。
      (!ctx.isEditing &&
        syncUnderfloorHeatingVisibility({
          root: startupSyncRoot,
          environment: ctx.options.environment,
          states: ctx.deviceStates,
        }),
      // 逐 sync 器缓存「绑定 + 实体状态」：状态批次里只有别的实体变了不必重跑外观。context 带上根节点 / revision / 配置对象，重建后不会误用旧绑定。
      deviceStateMemo.run(
        carCharging,
        [startupSyncRoot, environmentRevision, ctx.options],
        ctx.deviceStates,
        () => ctx.options.devices?.cars || [],
        (carBindings: Parameters<typeof carCharging.sync>[0]['bindings']) =>
          carCharging.sync({
            root: startupSyncRoot,
            revision: environmentRevision,
            retainedRoots: mountOptions.retainedModelRoots || [],
            bindings: carBindings,
            states: ctx.deviceStates,
          }),
      ),
      deviceStateMemo.run(
        airerMotion,
        [startupSyncRoot, environmentRevision, ctx.options],
        ctx.deviceStates,
        () => collectCoverBindings().filter((airerSyncBinding) => airerSyncBinding.airer),
        (airerBindings: Parameters<typeof airerMotion.sync>[0]['bindings']) =>
          airerMotion.sync({
            root: startupSyncRoot,
            revision: environmentRevision,
            bindings: airerBindings,
            states: ctx.deviceStates,
            preparing: true,
          }),
      ),
      deviceStateMemo.run(
        fanMotion,
        [startupSyncRoot, environmentRevision, ctx.options],
        ctx.deviceStates,
        () => ctx.options.environment?.fans || [],
        (fanBindings: Parameters<typeof fanMotion.sync>[0]['bindings']) =>
          fanMotion.sync({
            root: startupSyncRoot,
            revision: environmentRevision,
            bindings: fanBindings,
            states: ctx.deviceStates,
          }),
      ),
      deviceStateMemo.run(
        carPresence,
        [startupSyncRoot, environmentRevision, ctx.options],
        ctx.deviceStates,
        () => ctx.options.devices?.cars || [],
        (presenceBindings: any[]) =>
          carPresence.sync({
            root: startupSyncRoot,
            retainedRoots: mountOptions.retainedModelRoots || [],
            revision: environmentRevision,
            sceneId: startupSyncDocument?.sceneId,
            bindings: presenceBindings,
            states: ctx.deviceStates,
            editing: !!ctx.isEditing,
            canAnimate: (presenceBinding: any) =>
              animationVisibility.visible(stageModelIndex.item(presenceBinding.floorId, presenceBinding.modelId), {
                reflected: true,
              }),
          }),
      ),
      deviceStateMemo.run(
        carOpenings,
        [startupSyncRoot, environmentRevision, ctx.options],
        ctx.deviceStates,
        () => ctx.options.devices?.cars || [],
        (openingBindings: any[]) =>
          carOpenings.sync({
            root: startupSyncRoot,
            retainedRoots: mountOptions.retainedModelRoots || [],
            revision: environmentRevision,
            sceneId: startupSyncDocument?.sceneId,
            bindings: openingBindings,
            states: ctx.deviceStates,
            editing: !!ctx.isEditing,
            canAnimate: (openingBinding: any) =>
              animationVisibility.visible(stageModelIndex.item(openingBinding.floorId, openingBinding.modelId), {
                reflected: true,
              }),
          }),
      ),
      (ctx.startupDeviceSyncSnapshot = {
        root: startupSyncRoot,
        revision: startupSyncRevision,
        environmentRevision: environmentRevision,
        source: startupSyncDocument,
        config: ctx.options,
        states: ctx.deviceStates,
      }))
  }
  const environmentScene = createEnvironmentScene({
    THREE: three,
    prepareMaterials: () => mountOptions.prepareEnvironmentMaterials?.(),
    requestFrame: (environmentModelRoot: any = null) => {
      mountOptions.requestRender?.(),
        mountOptions.invalidateReflections?.(environmentModelRoot),
        wakeBackgroundAnimation()
    },
  })
  mountOptions.setTelevisionSync?.(syncEnvironmentLayers),
    mountOptions.setStartupDeviceSync?.(syncStartupDeviceLayers),
    mountOptions.setEnvironmentScene?.(environmentScene)

  const environmentAirflowOptions = {
    THREE: three,
    camera: mountOptions.camera,
    requestFrame: () => {
      mountOptions.requestRender?.(), wakeBackgroundAnimation()
    },
  }
  const environmentAirflow = createEnvironmentAirflow(environmentAirflowOptions)
  mountOptions.setEnvironmentAirflow?.(environmentAirflow)
  // 设备类环境特效（喷雾 / 吸风 / 电脑屏幕）与气候气流分开：前者跟随通用设备绑定，后者只服务空调类实体；三者都在同一渲染帧循环里 tick。
  const deviceMistOptions = {
    THREE: three,
    requestFrame: () => {
      mountOptions.requestRender?.(), wakeBackgroundAnimation()
    },
    getCamera: () => mountOptions.camera,
  }
  const deviceMist = createDeviceMist(deviceMistOptions)
  mountOptions.setDeviceMist?.(deviceMist)
  const rangehoodAirflow = createRangehoodAirflow({
    THREE: three,
    requestFrame: () => {
      mountOptions.requestRender?.(), wakeBackgroundAnimation()
    },
  })
  mountOptions.setRangehoodAirflow?.(rangehoodAirflow)
  const computerScreens = createComputerScreens({
    THREE: three,
    requestFrame: () => {
      mountOptions.requestRender?.(), wakeBackgroundAnimation()
    },
  })
  mountOptions.setComputerScreens?.(computerScreens)
  const viewHelpElement = createStageElement(
    'p',
    'i3d-view-help',
    '拖动旋转 · 右键平移 · 滚轮缩放。调整完成后固定视角。',
  )
  ;(viewHelpElement.hidden = true),
    navigationLayerElement.append(moduleTabsElement),
    presentationLayerElement.append(
      markerLayerElement,
      vacuumWorkingLayerElement,
      navigationLayerElement,
      floorTabsElement,
      moduleEmptyElement,
      lightPanelSection,
      popupDragHandle,
      viewHelpElement,
    ),
    navigationLayerElement.append(toolbarElement),
    element.append(focusVignetteElement, presentationLayerElement)
  const popupDragController = createPopupDragController({
    panelElement: lightPanelSection,
    handleElement: popupDragHandle,
    presentationLayerElement,
    dragState: popupDragState,
    isEditing: () => ctx.isEditing === true && ctx.popupEditing === true,
    onPlacementChange: (placement, final, geometry) => {
      postHostMessage({
        type: 'edit',
        action: 'popup-position',
        id: geometry.documentId || geometry.focusedItemId,
        keys: geometry.keys,
        placement: placement,
        final: final,
      })
    },
  })
  /** 天气地面投影：把地板矩形投影成归一化屏幕四边形发回宿主，让雨滴溅在真实地板上。地板包围盒按 `sceneRevision` 缓存（切户型才重算），相机姿态作为指纹交给`createWeatherGroundEmitter` 自己节流，这条路径在相机滑动时每帧都会被调到。 */
  let weatherGroundBoundsCache: {
    revision: unknown
    root: unknown
    bounds: WeatherGroundBounds | null
  } | null = null
  /** 包围盒计算只需要节点上的这几个字段（`three` 本身在这里是 any，没必要为它引入类型依赖）。 */
  type WeatherGroundSceneNode = {
    isMesh?: boolean
    geometry?: unknown
    userData?: {
      regionReceiverKind?: string
      exportRole?: string
      environmentEffect?: unknown
    }
    expandByObject?: (node: WeatherGroundSceneNode) => void
    updateWorldMatrix?: (updateParents: boolean, updateChildren: boolean) => void
    traverse?: (visit: (node: WeatherGroundSceneNode) => void) => void
  }
  function collectWeatherGroundBox(sceneRoot: WeatherGroundSceneNode) {
    const box = new three.Box3()
    const floorBox = new three.Box3()
    sceneRoot.updateWorldMatrix?.(true, true)
    sceneRoot.traverse?.((traversedNode) => {
      if (traversedNode.userData?.regionReceiverKind === 'floor') floorBox.expandByObject(traversedNode)
    })
    if (!floorBox.isEmpty()) return floorBox
    // 没有楼层地板网格（庭院 / 无地板户型）时退到「整棵场景减去装饰层」。
    sceneRoot.traverse?.((sceneNode) => {
      if (!sceneNode.isMesh || !sceneNode.geometry) return
      const exportRole = sceneNode.userData?.exportRole
      if (exportRole === 'background' || exportRole === 'grid' || exportRole === 'outline') return
      if (sceneNode.userData?.environmentEffect) return
      box.expandByObject(sceneNode)
    })
    return box
  }
  function weatherGroundBounds(): WeatherGroundBounds | null {
    const sceneRoot = mountOptions.modelRoot
    const cache = weatherGroundBoundsCache
    if (cache && cache.revision === mountOptions.sceneRevision && cache.root === sceneRoot) return cache.bounds
    let bounds: WeatherGroundBounds | null = null
    if (sceneRoot) {
      const box = collectWeatherGroundBox(sceneRoot)
      if (!box.isEmpty())
        bounds = {
          minX: box.min.x,
          maxX: box.max.x,
          minZ: box.min.z,
          maxZ: box.max.z,
          y: box.min.y,
        }
    }
    weatherGroundBoundsCache = { revision: mountOptions.sceneRevision, root: sceneRoot, bounds }
    return bounds
  }
  const weatherCameraPose = createMatrixPoseTracker()
  const weatherGround = createWeatherGroundEmitter({
    getBounds: weatherGroundBounds,
    getProjector: () => {
      const camera = mountOptions.camera
      if (!camera) return null
      return (x: number, y: number, z: number) => {
        camera.updateMatrixWorld()
        return new three.Vector3(x, y, z).project(camera).toArray()
      }
    },
    getCameraKey: () =>
      mountOptions.camera
        ? String(weatherCameraPose.observe(mountOptions.camera.matrixWorld, mountOptions.camera.projectionMatrix))
        : '',
    getViewportSize: () => ({ width: element.clientWidth, height: element.clientHeight }),
    postMessage: postHostMessage,
  })
  const screenOutlines = createScreenOutlines({
      THREE: three,
      container: presentationLayerElement,

      camera: mountOptions.camera,
      getCamera: () => mountOptions.camera,
      getObjectCamera: (screenOutlineObject: any) =>
        mountOptions.presentationCamera?.(screenOutlineObject) || mountOptions.camera,
    }),
    editorSelectionOutlines = createScreenOutlines({
      THREE: three,
      container: presentationLayerElement,
      camera: mountOptions.camera,
      getCamera: () => mountOptions.camera,
      getObjectCamera: (editorOutlineObject: any) =>
        mountOptions.presentationCamera?.(editorOutlineObject) || mountOptions.camera,
      color: '#ffbb45',
      pulse: false,
      editorSelection: true,
    }),
    editorSelectionElement = createStageElement('div', 'i3d-editor-selection')
  editorSelectionElement.setAttribute('role', 'status'),
    (editorSelectionElement.hidden = true),
    presentationLayerElement.append(editorSelectionElement)
  function collectCoverBindings() {
    return [...(ctx.options.environment?.curtains || []), ...(ctx.options.environment?.airers || [])].map(
      (coverSourceEntry) => {
        const isAirer = (ctx.options.environment?.airers || []).includes(coverSourceEntry),
          coverModel = stageModelIndex.item(
            coverSourceEntry.floorId,
            coverSourceEntry.modelId,
            isAirer ? 'airer' : 'curtain',
          )
        return {
          ...coverSourceEntry,
          airer: isAirer,
          deviceKind: 'cover',
          x: Number.isFinite(coverSourceEntry.x) ? coverSourceEntry.x : (coverModel?.x ?? 0),
          y: Number.isFinite(coverSourceEntry.y) ? coverSourceEntry.y : (coverModel?.y ?? 0),
          height: Number.isFinite(coverSourceEntry.height)
            ? coverSourceEntry.height
            : coverModel
              ? (Number(coverModel.elevation) || 0) + (Number(coverModel.height) || 2.4) / 2
              : 0,
          ...coverGeometryOverrides(coverModel, coverSourceEntry),
          ...(isAirer
            ? {
                coverKind: 'airer',
                unboundPosition: coverModel?.airerPreview ?? 55,
                height:
                  coverSourceEntry.height ??
                  (Number(coverModel?.elevation) || 2.7) - (Number(coverModel?.airerExtension) || 1.2) / 2,
              }
            : {}),
          modelAvailable: !!coverModel,
          icon: coverSourceEntry.icon || (isAirer ? 'mdi:hanger' : 'mdi:curtains'),
        }
      },
    )
  }
  /** 环境「开门器」的绑定视图。 */
  function collectDoorOpenerBindings() {
    return (ctx.options.environment?.doorOpeners || []).map((doorOpenerSourceEntry: any) => {
      const doorModel = stageModelIndex.item(doorOpenerSourceEntry.floorId, doorOpenerSourceEntry.modelId, 'door')
      /** 同一扇门上的门磁（安防 `security.locks`）。面板需要门磁读数才能说出「已发送 · 等待门磁回报」，也才能发现「开门器说自己关了、门磁说还开着」这种不一致（`开门器与门磁状态不一致，请核对门或设备回报。`）。 */
      const doorContact = (ctx.options.security?.locks || []).find(
        (lockCandidate: any) =>
          lockCandidate.floorId === doorOpenerSourceEntry.floorId &&
          lockCandidate.modelId === doorOpenerSourceEntry.modelId,
      )
      return {
        ...doorOpenerSourceEntry,
        doorOpener: true,
        coverKind: 'door-opener',
        deviceKind: 'cover',
        modelAvailable: !!doorModel,
        icon: doorOpenerSourceEntry.icon || 'mdi:door-open',
        // 三选一：门磁的开关实体、门磁整体实体、事件实体。面板按顺序取第一个有读数的。
        contactEntityIds: doorContact
          ? [doorContact.doorOpenEntityId, doorContact.doorEntityId, doorContact.doorEventEntityId].filter(
              (contactEntityId: unknown) => typeof contactEntityId === 'string' && contactEntityId,
            )
          : [],
        x: Number.isFinite(doorOpenerSourceEntry.x) ? doorOpenerSourceEntry.x : (doorModel?.x ?? 0),
        y: Number.isFinite(doorOpenerSourceEntry.y) ? doorOpenerSourceEntry.y : (doorModel?.y ?? 0),
        height: Number.isFinite(doorOpenerSourceEntry.height)
          ? doorOpenerSourceEntry.height
          : (doorModel?.height ?? 2.1),
      }
    })
  }
  // 分组结果只随配置 / 场景模型变化；缓存后 syncCoverIconStates 与 collectGroupedCovers 不再反复建数组/对象。
  let curtainGroupsCache: { options: any; modelRoot: any; sceneRevision: any; groups: any[] } | null = null
  function buildCurtainGroups() {
    const modelRoot = mountOptions.modelRoot,
      sceneRevision = mountOptions.sceneRevision
    if (
      curtainGroupsCache &&
      curtainGroupsCache.options === ctx.options &&
      curtainGroupsCache.modelRoot === modelRoot &&
      curtainGroupsCache.sceneRevision === sceneRevision
    )
      return curtainGroupsCache.groups
    const sourceCoverBindings = collectCoverBindings()
    const groups = validCurtainGroups(ctx.options.environment)
      .map(
        (
          curtainGroupSource: CurtainGroupLike & {
            x?: number
            y?: number
            height?: number
            clickAction?: string
          },
        ) => {
          const filter = (curtainGroupSource.memberIds || [])
              .map((curtainGroupMemberId) =>
                sourceCoverBindings.find((curtainGroupMember) => curtainGroupMember.id === curtainGroupMemberId),
              )
              .filter(Boolean),
            representativeMember = filter.find((groupMember) => groupMember.modelAvailable) || filter[0]
          return representativeMember
            ? {
                ...curtainGroupSource,
                id: curtainGroupEntryId(curtainGroupSource),
                deviceKind: 'cover',
                entityId: '',
                modelId: representativeMember.modelId,
                memberItems: filter,
                groupId: curtainGroupSource.id,
                x: Number.isFinite(curtainGroupSource.x) ? curtainGroupSource.x : representativeMember.x,
                y: Number.isFinite(curtainGroupSource.y) ? curtainGroupSource.y : representativeMember.y,
                height: Number.isFinite(curtainGroupSource.height)
                  ? curtainGroupSource.height
                  : representativeMember.height,
                modelAvailable: true,
                isCurtainGroup: true,
                icon: '',
                clickAction: curtainGroupSource.clickAction || 'focus',
              }
            : null
        },
      )
      .filter(Boolean)
    curtainGroupsCache = { options: ctx.options, modelRoot, sceneRevision, groups }
    return groups
  }
  function collectGroupedCovers() {
    const groupMemberIdSet = new Set(
      validCurtainGroups(ctx.options.environment).flatMap((groupMemberIdList) => groupMemberIdList.memberIds),
    )
    return [
      ...buildCurtainGroups(),
      ...collectCoverBindings().filter((groupedCoverEntry) => !groupMemberIdSet.has(groupedCoverEntry.id)),
    ]
  }
  function computeGroupBounds(boundsGroup: any) {
    const memberPoseList = boundsGroup.memberItems
      .filter((poseMember: any) => poseMember.modelAvailable)
      .map((poseMemberModel: any) =>
        mountOptions.environmentModelPose?.(poseMemberModel.floorId, poseMemberModel.modelId),
      )
      .filter(Boolean)
    if (!memberPoseList.length) return null
    const boundingBox = new three.Box3()
    for (const memberPose of memberPoseList) {
      const array = new three.Vector3().fromArray(memberPose.center),
        memberSizeVector = new three.Vector3().fromArray(memberPose.size || [1, 1, 1])
      boundingBox.union(new three.Box3().setFromCenterAndSize(array, memberSizeVector))
    }
    return {
      center: boundingBox.getCenter(new three.Vector3()).toArray(),
      size: boundingBox.getSize(new three.Vector3()).toArray(),
      forward: memberPoseList[0].forward,
    }
  }
  function collectGenericDeviceBindings(collectDeviceKind: any) {
    const deviceProfile = genericDeviceProfile(collectDeviceKind)
    return deviceProfile
      ? (ctx.options.devices?.[deviceProfile.collection] || []).map((profileDeviceEntry: any) => {
          const deviceModel = stageModelIndex.item(
            profileDeviceEntry.floorId,
            profileDeviceEntry.modelId,
            deviceProfile.modelTypes || [deviceProfile.modelType],
          )
          return {
            ...profileDeviceEntry,
            // 车辆：标签与车模共用 `interactionEnabled` + `clickAction`，默认不响应点击。
            clickAction:
              collectDeviceKind === 'smallcar'
                ? carClickAction(profileDeviceEntry)
                : profileDeviceEntry.clickAction || 'focus-panel',
            deviceKind: collectDeviceKind,
            deviceLabel: deviceProfile.label,
            x:
              collectDeviceKind === 'smallcar'
                ? (deviceModel?.x ?? 0) + (profileDeviceEntry.x ?? 0)
                : Number.isFinite(profileDeviceEntry.x)
                  ? profileDeviceEntry.x
                  : (deviceModel?.x ?? 0),
            y:
              collectDeviceKind === 'smallcar'
                ? (deviceModel?.y ?? 0) + (profileDeviceEntry.y ?? 0)
                : Number.isFinite(profileDeviceEntry.y)
                  ? profileDeviceEntry.y
                  : (deviceModel?.y ?? 0),
            height: Number.isFinite(profileDeviceEntry.height)
              ? profileDeviceEntry.height
              : (Number(deviceModel?.elevation) || 0) +
                (Number(deviceModel?.height) || deviceProfile.height) * (collectDeviceKind === 'smallcar' ? 1 : 0.5) +
                (collectDeviceKind === 'smallcar' ? 0.25 : 0),
            modelAvailable: !!deviceModel,
            // 胎压叠加层按车型判断支持（smallcar/suv），绑定必须带车型
            modelType: deviceModel?.type,
            icon: profileDeviceEntry.icon || deviceProfile.icon,
          }
        })
      : []
  }
  function collectNasBindings() {
    return (ctx.options.devices?.nas || []).map((nasSourceEntry: any) => {
      const nasModel = stageModelIndex.item(nasSourceEntry.floorId, nasSourceEntry.modelId, 'nas')
      return {
        ...nasSourceEntry,
        clickAction: nasSourceEntry.clickAction || 'focus',
        deviceKind: 'nas',
        x: Number.isFinite(nasSourceEntry.x) ? nasSourceEntry.x : (nasModel?.x ?? 0),
        y: Number.isFinite(nasSourceEntry.y) ? nasSourceEntry.y : (nasModel?.y ?? 0),
        height: Number.isFinite(nasSourceEntry.height)
          ? nasSourceEntry.height
          : (Number(nasModel?.elevation) || 0) + (Number(nasModel?.height) || 0.34) / 2,
        modelAvailable: !!nasModel,
        icon: nasSourceEntry.icon || 'mdi:nas',
      }
    })
  }
  const followToggleButton = createStageElement('button', '', '跟随漫游')
  ;(followToggleButton.type = 'button'),
    (followToggleButton.hidden = true),
    (followToggleButton.title = '以鸟瞰视角跟随扫地机'),
    toolbarElement.append(followToggleButton)
  function stopVacuumFollow(shouldRestoreCamera = true) {
    if (!ctx.followVacuumId) return
    const returnCameraSnapshot = ctx.followReturnCamera
    ;(ctx.followVacuumId = ''),
      (ctx.followReturnCamera = null),
      (ctx.followCameraPose = null),
      vacuumFollowCamera.reset(),
      postHostMessage({
        type: 'vacuum-follow-state',
        active: false,
      }),
      (followToggleButton.textContent = '跟随漫游'),
      followToggleButton.setAttribute('aria-pressed', 'false'),
      mountOptions.endCameraMotion(),
      shouldRestoreCamera &&
        returnCameraSnapshot &&
        startCameraMotion(
          returnCameraSnapshot,
          false,
          false,
          () => mountOptions.restoreCamera(returnCameraSnapshot),
          'follow-return',
        ),
      syncFocusHidden(),
      syncCameraInteraction(),
      syncAvailability()
  }
  followToggleButton.addEventListener('click', () => {
    if (ctx.followVacuumId) {
      stopVacuumFollow()
      return
    }
    if (mountOptions.floorTransitionActive || ctx.cameraMotionSnapshot?.owner === 'floor') return
    const followableVacuums = (ctx.options.devices?.vacuums || []).filter(
        (followableVacuum: any) =>
          matchesSelectedFloor(followableVacuum) && vacuumMotion.hasTracking(followableVacuum.id),
      ),
      followVacuum =
        followableVacuums.find(
          (followCandidateVacuum: any) => 'vacuum:' + followCandidateVacuum.id === ctx.focusedItemId,
        ) ||
        followableVacuums.find(
          (activeFollowVacuum: any) => vacuumStatusPresentation(activeFollowVacuum, ctx.deviceStates).active,
        ) ||
        followableVacuums[0]
    if (!followVacuum) return
    const cameraStateSnapshot = structuredClone(mountOptions.cameraState(true))
    postHostMessage({
      type: 'vacuum-follow-state',
      active: true,
    }),
      postHostMessage({
        type: 'vacuum-popup-close',
      }),
      exitFocusMode({
        immediate: true,
      }),
      (ctx.cameraMotionSnapshot = null),
      mountOptions.endCameraMotion(),
      (ctx.followReturnCamera = cameraStateSnapshot),
      (ctx.followVacuumId = followVacuum.id),
      (ctx.followCameraPose = structuredClone(
        followVacuum.followCamera ||
          vacuumBirdCamera(
            ctx.options.camera || cameraStateSnapshot,
            mountOptions.environmentModelPose(followVacuum.floorId, followVacuum.modelId)?.center ||
              cameraStateSnapshot.target,
          ),
      )),
      mountOptions.setFocusViewport(0),
      mountOptions.beginCameraMotion(ctx.followCameraPose.mode),
      (followToggleButton.textContent = '退出跟随'),
      followToggleButton.setAttribute('aria-pressed', 'true'),
      syncFocusHidden(),
      syncCameraInteraction(),
      syncAvailability(),
      wakeSceneBackground()
  })
  const vacuumFollowCamera = createVacuumFollowCamera(three)
  // 跟拍 scratch 向量，每帧复用避免 GC 压力
  const followScratchCenter = new three.Vector3(),
    followScratchLift = new three.Vector3(0, 0.05, 0),
    followScratchTarget = new three.Vector3(),
    followScratchPosition: number[] = [0, 0, 0]
  function revealFollowCamera() {
    if (!ctx.followVacuumId) return
    const worldPosition = vacuumMotion.worldPosition(ctx.followVacuumId),
      followVacuumBinding = (ctx.options.devices?.vacuums || []).find(
        (followVacuumMatch: any) => followVacuumMatch.id === ctx.followVacuumId,
      )
    if (!worldPosition || !followVacuumBinding) {
      stopVacuumFollow()
      return
    }
    const vacuumCenter = mountOptions.environmentModelPose(
      followVacuumBinding.floorId,
      followVacuumBinding.modelId,
    )?.center
    // 有环境位姿时用它，否则退回实时世界坐标；都写进 scratch 向量
    if (vacuumCenter) followScratchCenter.set(vacuumCenter[0], vacuumCenter[1], vacuumCenter[2])
    else followScratchCenter.copy(worldPosition)
    const add = followScratchCenter.add(followScratchLift),
      followPose = vacuumFollowPose(ctx.followCameraPose, add.toArray(followScratchPosition)),
      followTargetVector = followScratchTarget.set(
        followPose.position[0],
        followPose.position[1],
        followPose.position[2],
      )
    vacuumFollowCamera.reveal(mountOptions, followVacuumBinding, add, followTargetVector),
      mountOptions.setFocusViewport(0),
      mountOptions.applyCameraPose(followPose)
  }
  const isPanelDeviceKind = (panelDeviceEntry: any) =>
      ['lock', 'nas', 'speaker', 'vacuum', 'presence', 'camera'].includes(panelDeviceEntry?.deviceKind) ||
      isMediaDeviceKind(panelDeviceEntry?.deviceKind) ||
      isGenericDeviceKind(panelDeviceEntry?.deviceKind),
    vacuumTraceStatusByEntity = new Map<string, string>(),
    polledRoborockPositions = new Map<string, { x: number; y: number; heading?: number | null }>()
  let vacuumHaSession = ''
  let roborockPositionScope: any = null
  let roborockPositionScopeCounter = 0
  function updateVacuumHaSession(haSource: any, haEpoch?: any) {
    if (typeof haSource !== 'string') return
    const nextSession = JSON.stringify([haSource, haEpoch ?? null])
    if (nextSession === vacuumHaSession) return
    vacuumHaSession = nextSession
    roborockPositionScope = null
    polledRoborockPositions.clear()
    vacuumTraceStatusByEntity.clear()
    roborockPoller?.sync?.(null, [])
    ctx.vacuumSyncSignature = null
    ctx.vacuumMapSignature = null
  }
  let trackedHaEpoch: number | undefined
  const HA_SOURCE_SWITCHED_MESSAGE = 'Home Assistant 来源已切换，操作结果未确认。'
  async function refreshHistoryScopeForSource(haSource: string) {
    const storage = ctx.lightHistoryStorage
    if (!storage || typeof window.fetch != 'function') return
    const controller = new AbortController()
    historyScopeAbortController = controller
    try {
      const scopeUrl = new URL('./stage-history-scope', location.href),
        searchParams = new URLSearchParams(location.search)
      for (const parameterName of ['sceneId', 'projectId'])
        searchParams.has(parameterName) &&
          scopeUrl.searchParams.set(parameterName, searchParams.get(parameterName) || '')
      const response = await fetch(scopeUrl, {
        credentials: 'same-origin',
        signal: controller.signal,
      })
      if (!response.ok) return
      const payload = await response.json().catch(() => null)
      if (
        stageLifecycleDisposed ||
        historyScopeAbortController !== controller ||
        trackedHaSource !== haSource ||
        payload?.haSource !== haSource ||
        typeof payload?.lightHistoryScope != 'string'
      )
        return
      historyStorageScopeReady = true
      climateModeHistory.attachStorage(storage, payload.lightHistoryScope)
      if (
        lightStateCache.attachStorage(storage, payload.lightHistoryScope) &&
        !document.hidden &&
        (!ctx.isEditing || ctx.isPresentedVisible)
      )
        refreshStageUi()
    } catch {
      /* 作用域拉取失败时保持延迟存储，下一轮来源广播会再次尝试 */
    } finally {
      historyScopeAbortController === controller && (historyScopeAbortController = null)
    }
  }
  function applyHaSource(nextSource: any, nextEpoch?: any, force = true): boolean {
    if (typeof nextSource !== 'string') return false
    const hasEpoch = typeof nextEpoch === 'number' && Number.isFinite(nextEpoch),
      changed =
        nextSource !== trackedHaSource || (hasEpoch && trackedHaEpoch !== undefined && nextEpoch !== trackedHaEpoch)
    trackedHaSource = nextSource
    if (hasEpoch) trackedHaEpoch = nextEpoch
    deviceStatusReader.switchSource(nextSource)
    if (changed) {
      historyScopeAbortController?.abort()
      historyScopeAbortController = null
      stateUpdatePlanner.invalidate()
      lightStateCache.flush()
      historyStorageScopeReady = !nextSource || !ctx.lightHistoryStorage
      lightStateCache = createLightStateCache({
        deferStorage: !historyStorageScopeReady,
      })
      climateModeHistory.switchSource?.(nextSource)
      coverFeedback.clear()
      dreamTiltFeedback.clear()
      tiltPreviewByCoverKey.clear()
      vector.clear()
      for (const pendingClimateId of [...pendingControlRequestsByRequestId.keys()])
        settleClimateRequest(pendingClimateId, HA_SOURCE_SWITCHED_MESSAGE)
      for (const pendingCoverId of [...coverControlRequestsByRequestId.keys()])
        failCoverRequest(pendingCoverId, HA_SOURCE_SWITCHED_MESSAGE)
      for (const pendingMediaId of [...mediaControlRequestsByRequestId.keys()])
        settleMediaRequest(pendingMediaId, HA_SOURCE_SWITCHED_MESSAGE)
      for (const pendingLightId of [...lightGroupByKey.keys()])
        settleControlCommand(pendingLightId, HA_SOURCE_SWITCHED_MESSAGE)
      for (const roomTimeoutHandleRef of vacuumOverlayByKey.values()) clearTimeout(roomTimeoutHandleRef)
      vacuumOverlayByKey.clear()
      climatePanel.cancelPending?.()
      devicePanel.switchSource?.()
      lightCombinationPanel.cancelBatch?.()
      updateVacuumHaSession(nextSource, hasEpoch ? nextEpoch : trackedHaEpoch)
      ctx.deviceStates = {}
      for (const historyEntityId of Object.keys(deviceStatusHistoryStates))
        delete deviceStatusHistoryStates[historyEntityId]
      controlErrorElement.textContent = ''
    }
    ;(changed || force) &&
      !historyStorageScopeReady &&
      !historyScopeAbortController &&
      void refreshHistoryScopeForSource(nextSource)
    return changed
  }
  const vacuumMaps = createVacuumMaps(
      mountOptions,
      () => {
        mountOptions.requestRender?.(), wakeBackgroundAnimation()
      },
      (entityId: string, frame: VacuumFrame | null) => {
        syncVacuumMotion(true)
        if (
          ctx.isEditing &&
          ctx.options.devices?.vacuums?.some(
            (vacuumBindingItem: any) =>
              vacuumBindingItem.map?.entityId === entityId && vacuumBindingItem.map.traceOnly === true,
          )
        ) {
          const available = !!frame?.trace,
            configId = stageHandlersHost?.lastAppliedConfigId || '',
            traceStatusKey = JSON.stringify([configId, vacuumHaSession, available])
          if (vacuumTraceStatusByEntity.get(entityId) !== traceStatusKey) {
            vacuumTraceStatusByEntity.set(entityId, traceStatusKey)
            postHostMessage({
              type: 'vacuum-trace-status',
              entityId,
              available,
              configId,
            })
          }
        }
      },
    ),
    vacuumMotion = createVacuumMotion(mountOptions, wakeSceneBackground, (binding: any) =>
      vacuumMaps.frameFor(binding),
    ),
    // 石头位置轮询：结果放在独立映射里，不改状态事实源。只有当前 scope / 来源会话仍有效、
    // 扫地机仍在移动时才落盘，迟到或失效响应直接丢弃。
    roborockPoller = createRoborockPositionPoller((item: any, scope: any, result: any) => {
      if (
        !result ||
        roborockPositionScope !== scope ||
        !ctx.isControlReady ||
        !isVacuumTrackingActive() ||
        !Number.isFinite(result.x) ||
        !Number.isFinite(result.y) ||
        scope.haSource !== trackedHaSource ||
        scope.haEpoch !== trackedHaEpoch
      )
        return
      const currentBinding = collectVacuumBindings().find((binding: any) => binding.id === item.id)
      if (!currentBinding || !vacuumStatusPresentation(currentBinding, ctx.deviceStates).moving) return
      polledRoborockPositions.set(item.id, { x: result.x, y: result.y })
      syncVacuumMotion(true)
    }),
    presenceScene = createPresenceScene(mountOptions, wakeSceneBackground, undefined),
    presenceWaves = createPresenceWaves(mountOptions, wakeBackgroundAnimation)
  const presenceHitLayerElement = createStageElement('div', 'i3d-presence-hit-layer')
  presenceHitLayerElement.setAttribute('aria-hidden', 'true'), presentationLayerElement.append(presenceHitLayerElement)
  const presenceHitBoxesByRectId = new Map()
  function layoutPresenceHitBoxes() {
    if ((!ctx.isEditing || !ctx.isPresenceEditing) && !presenceHitBoxesByRectId.size) return
    const hitRects =
        ctx.isEditing && ctx.isPresenceEditing
          ? presenceScene.hitRects(
              mountOptions.camera,
              canvasElement,
              ctx.selectedSecurityKind === 'presence' ? ctx.options.security?.presenceSensors || [] : [],
              ctx.mediaViewportSize,
            )
          : [],
      activeHitRectIdSet = new Set(hitRects.map((hitRectEntry) => hitRectEntry.id)),
      boundingClientRect = element.getBoundingClientRect(),
      presenceHitScaleX = ctx.mediaViewportSize ? boundingClientRect.width / ctx.mediaViewportSize.width : 1,
      presenceHitScaleY = ctx.mediaViewportSize ? boundingClientRect.height / ctx.mediaViewportSize.height : 1
    if (presenceHitScaleX > 0 && presenceHitScaleY > 0) {
      for (const [staleHitRectId, staleHitBoxElement] of presenceHitBoxesByRectId)
        activeHitRectIdSet.has(staleHitRectId) ||
          (staleHitBoxElement.remove(), presenceHitBoxesByRectId.delete(staleHitRectId))
      for (const layoutHitRect of hitRects) {
        let hitBoxElement = presenceHitBoxesByRectId.get(layoutHitRect.id)
        hitBoxElement ||
          ((hitBoxElement = createStageElement('div', 'i3d-presence-hit-box')),
          presenceHitBoxesByRectId.set(layoutHitRect.id, hitBoxElement),
          presenceHitLayerElement.append(hitBoxElement)),
          Object.assign(hitBoxElement.style, {
            left: (layoutHitRect.left - boundingClientRect.left) / presenceHitScaleX - layoutHitRect.padding + 'px',
            top: (layoutHitRect.top - boundingClientRect.top) / presenceHitScaleY - layoutHitRect.padding + 'px',
            width: layoutHitRect.width / presenceHitScaleX + layoutHitRect.padding * 2 + 'px',
            height: layoutHitRect.height / presenceHitScaleY + layoutHitRect.padding * 2 + 'px',
            borderRadius: layoutHitRect.padding + 'px',
          })
      }
    }
  }
  function syncPresenceScene() {
    if (ctx.startupProgress === 0) return
    const isPresenceVisualsEnabled =
        ctx.isStagePresented &&
        (!ctx.isNavigationVisible || (ctx.isEditing && ctx.activeModule === 'security')) &&
        (!ctx.isEditing || ctx.activeModule === 'security') &&
        !ctx.isAwaitingFloorViewAdjust &&
        !ctx.isRangeEditorOpen &&
        ctx.isPresentedVisible &&
        !document.hidden &&
        !mountOptions.floorTransitionActive &&
        ctx.cameraMotionSnapshot?.owner !== 'floor',
      presenceBindingList =
        ctx.isEditing && ctx.activeModule !== 'security' && ctx.selectedSecurityKind !== 'presence'
          ? []
          : ctx.options.security?.presenceSensors || [],
      presenceSyncSignature = ctx.presenceSyncSignature
    // 该函数每帧调用：逐项标量比较，命中时零分配直接返回。
    if (
      presenceSyncSignature &&
      presenceSyncSignature.options === ctx.options &&
      presenceSyncSignature.states === ctx.deviceStates &&
      presenceSyncSignature.revision === mountOptions.sceneRevision &&
      presenceSyncSignature.selectedFloorId === ctx.selectedFloorId &&
      presenceSyncSignature.enabled === isPresenceVisualsEnabled &&
      presenceSyncSignature.isPresencePressed === ctx.isPresencePressed &&
      presenceSyncSignature.activeModule === ctx.activeModule &&
      presenceSyncSignature.selectedSecurityKind === ctx.selectedSecurityKind
    )
      return
    ctx.presenceSyncSignature = {
      options: ctx.options,
      states: ctx.deviceStates,
      revision: mountOptions.sceneRevision,
      selectedFloorId: ctx.selectedFloorId,
      enabled: isPresenceVisualsEnabled,
      isPresencePressed: ctx.isPresencePressed,
      activeModule: ctx.activeModule,
      selectedSecurityKind: ctx.selectedSecurityKind,
    }
    presenceScene.sync(
      presenceBindingList,
      ctx.deviceStates,
      isPresenceVisualsEnabled,
      ctx.selectedFloorId,
      ctx.isEditing,
      ctx.isPresencePressed,
      ctx.activeModule,
    )
  }
  function isVacuumTrackingActive() {
    return (
      ctx.startupProgress > 0 &&
      ctx.isStagePresented &&
      !ctx.isEditing &&
      !ctx.isAwaitingFloorViewAdjust &&
      !ctx.isRangeEditorOpen &&
      ctx.isPresentedVisible &&
      !document.hidden &&
      !mountOptions.floorTransitionActive &&
      ctx.cameraMotionSnapshot?.owner !== 'floor'
    )
  }
  /** 绑定是否属于当前选中楼层（或「全部楼层」总览），对应上游 stage 的 `Le(binding)`。 */
  function isBindingOnSelectedFloor(binding: any) {
    return ctx.selectedFloorId === 'all' || binding?.floorId === ctx.selectedFloorId
  }
  function syncVacuumMotion(force = false) {
    if (ctx.startupProgress === 0) return
    const isVacuumSyncEnabled = isVacuumTrackingActive(),
      isRoborockPollingEnabled = isVacuumSyncEnabled && ctx.isControlReady,
      vacuumSyncSignature = ctx.vacuumSyncSignature
    // 每帧调用：命中标量快照时零分配返回，避免每次构造签名数组。
    if (
      !force &&
      vacuumSyncSignature &&
      vacuumSyncSignature.options === ctx.options &&
      vacuumSyncSignature.states === ctx.deviceStates &&
      vacuumSyncSignature.revision === mountOptions.sceneRevision &&
      vacuumSyncSignature.environmentRevision === mountOptions.environmentRevision &&
      vacuumSyncSignature.modelRoot === mountOptions.modelRoot &&
      vacuumSyncSignature.document === mountOptions.document &&
      vacuumSyncSignature.selectedFloorId === ctx.selectedFloorId &&
      vacuumSyncSignature.enabled === isVacuumSyncEnabled &&
      vacuumSyncSignature.controlReady === ctx.isControlReady &&
      vacuumSyncSignature.session === vacuumHaSession
    )
      return
    ctx.vacuumSyncSignature = {
      options: ctx.options,
      states: ctx.deviceStates,
      revision: mountOptions.sceneRevision,
      environmentRevision: mountOptions.environmentRevision,
      modelRoot: mountOptions.modelRoot,
      document: mountOptions.document,
      selectedFloorId: ctx.selectedFloorId,
      enabled: isVacuumSyncEnabled,
      controlReady: ctx.isControlReady,
      session: vacuumHaSession,
    }
    syncRoborockPolling(isRoborockPollingEnabled)
    const bindings = vacuumBindingsForMap(ctx.options.devices?.vacuums || [], ctx.deviceStates).filter(
      isBindingOnSelectedFloor,
    )
    for (const binding of bindings)
      vacuumStatusPresentation(binding, ctx.deviceStates).docked && polledRoborockPositions.delete(binding.id)
    vacuumMotion.sync(
      bindings,
      ctx.deviceStates,
      isVacuumSyncEnabled,
      Object.fromEntries(polledRoborockPositions),
      vacuumHaSession,
    )
  }

  /** 石头位置轮询：只对「开了轮询、没有三点标定、正在清扫/回充」的绑定取数。 */
  function syncRoborockPolling(isEnabled: boolean) {
    const haSource = typeof trackedHaSource === 'string' ? trackedHaSource : ''
    const haEpoch = typeof trackedHaEpoch === 'number' && Number.isFinite(trackedHaEpoch) ? trackedHaEpoch : undefined
    const projectId = typeof stageHandlersHost?.projectId === 'string' ? stageHandlersHost.projectId : ''
    const componentId = typeof stageHandlersHost?.componentId === 'string' ? stageHandlersHost.componentId : ''
    if (!isEnabled || !ctx.isControlReady || !haSource || haEpoch === undefined || !projectId || !componentId) {
      // 与上游一致：轮询停摆（scope 清空）时丢掉上一轮落点，避免恢复后短暂显示过期位置。
      if (roborockPositionScope) {
        roborockPositionScope = null
        polledRoborockPositions.clear()
      }
      roborockPoller.sync(null, [])
      return
    }
    // scope 候选 ID：当前楼层且模型可用（对应上游 stage `Qc` 的 `modelAvailable && Le(m)`）；
    // 绑定全集仍传入 `roborockPositionTargets`，以便 `roborockFloorAmbiguous` 能识别跨楼层的同实体绑定。
    const sourceBindings: any[] = collectVacuumBindings(),
      scopeBindingIds = new Set<string>(
        sourceBindings
          .filter((binding: any) => binding.modelAvailable !== false && isBindingOnSelectedFloor(binding))
          .map((binding: any) => String(binding.id)),
      ),
      bindings = vacuumBindingsForMap(sourceBindings, ctx.deviceStates)
    const targets = roborockPositionTargets(
      bindings as any,
      ctx.deviceStates as any,
      scopeBindingIds,
      (item, mapState) => {
        const capability = vacuumMapCapability(item, mapState)
        return {
          standard: capability.standard,
          ecovacs: capability.ecovacs,
          moving: vacuumStatusPresentation(item, ctx.deviceStates).moving,
        }
      },
    )
    const configId = String(stageHandlersHost?.lastAppliedConfigId ?? ''),
      selectedFloorId = String(ctx.selectedFloorId ?? ''),
      scopeKey = JSON.stringify([
        configId,
        selectedFloorId,
        haSource,
        haEpoch,
        projectId,
        componentId,
        targets.map((target: any) => target.id),
      ])
    if (!roborockPositionScope || roborockPositionScope.key !== scopeKey) {
      // scope 变化（换配置/楼层/来源或目标集合变化）时清空旧落点，对应上游 `dr = Object.create(null)`。
      polledRoborockPositions.clear()
      roborockPositionScope = {
        key: scopeKey,
        configId,
        scopeId: ++roborockPositionScopeCounter,
        haSource,
        haEpoch,
        projectId,
        componentId,
      }
    }
    roborockPoller.sync(roborockPositionScope, targets as any)
  }

  const vacuumOverlayByKey = new Map()
  function syncVacuumMap() {
    const isVacuumMapVisible =
        ctx.activeModule === 'vacuum' &&
        !ctx.isAwaitingFloorViewAdjust &&
        !ctx.isRangeEditorOpen &&
        !mountOptions.floorTransitionActive &&
        ctx.cameraMotionSnapshot?.owner !== 'floor' &&
        ctx.isPresentedVisible &&
        !document.hidden,
      isVacuumTrackingEnabled = isVacuumTrackingActive(),
      vacuumMapSignature = ctx.vacuumMapSignature
    // 每帧调用：命中标量快照时零分配返回，避免每次构造签名数组。
    if (
      vacuumMapSignature &&
      vacuumMapSignature.options === ctx.options &&
      vacuumMapSignature.states === ctx.deviceStates &&
      vacuumMapSignature.revision === mountOptions.sceneRevision &&
      vacuumMapSignature.environmentRevision === mountOptions.environmentRevision &&
      vacuumMapSignature.modelRoot === mountOptions.modelRoot &&
      vacuumMapSignature.document === mountOptions.document &&
      vacuumMapSignature.selectedFloorId === ctx.selectedFloorId &&
      vacuumMapSignature.visible === isVacuumMapVisible &&
      vacuumMapSignature.tracking === isVacuumTrackingEnabled &&
      vacuumMapSignature.session === vacuumHaSession
    )
      return
    ctx.vacuumMapSignature = {
      options: ctx.options,
      states: ctx.deviceStates,
      revision: mountOptions.sceneRevision,
      environmentRevision: mountOptions.environmentRevision,
      modelRoot: mountOptions.modelRoot,
      document: mountOptions.document,
      selectedFloorId: ctx.selectedFloorId,
      visible: isVacuumMapVisible,
      tracking: isVacuumTrackingEnabled,
      session: vacuumHaSession,
    }
    vacuumMaps.sync(
      vacuumBindingsForMap(collectVacuumBindings(), ctx.deviceStates),
      isVacuumMapVisible,
      ctx.selectedFloorId,
      ctx.deviceStates,
      { tracking: isVacuumTrackingEnabled, session: vacuumHaSession },
    )
    syncVacuumMotion()
  }
  document.addEventListener('visibilitychange', syncVacuumMap)
  function collectVacuumBindings() {
    return (ctx.options.devices?.vacuums || []).map((vacuumSourceEntry: any) => {
      const vacuumModel = stageModelIndex.item(vacuumSourceEntry.floorId, vacuumSourceEntry.modelId, 'robotvacuum'),
        vacuumMapOffset = (!ctx.isEditing && vacuumMotion.offset(vacuumSourceEntry.id)) || {
          x: 0,
          y: 0,
        }
      return {
        ...vacuumSourceEntry,
        deviceKind: 'vacuum',
        clickAction: vacuumSourceEntry.clickAction || 'focus-panel',
        x: (Number.isFinite(vacuumSourceEntry.x) ? vacuumSourceEntry.x : (vacuumModel?.x ?? 0)) + vacuumMapOffset.x,
        y: (Number.isFinite(vacuumSourceEntry.y) ? vacuumSourceEntry.y : (vacuumModel?.y ?? 0)) + vacuumMapOffset.y,
        height: Number.isFinite(vacuumSourceEntry.height)
          ? vacuumSourceEntry.height
          : (Number(vacuumModel?.elevation) || 0) + (Number(vacuumModel?.height) || 0.85) + 0.25,
        modelAvailable: !!vacuumModel,
        icon: vacuumSourceEntry.icon || 'mdi:robot-vacuum',
      }
    })
  }
  function collectVacuumShortcuts() {
    return collectVacuumBindings()
      .filter(
        (vacuumShortcutEntry: any) =>
          vacuumShortcutEntry.visible !== false &&
          (ctx.isEditing || vacuumShortcutEntry.entityId) &&
          (ctx.isEditing ||
            (!vacuumStatusPresentation(vacuumShortcutEntry, ctx.deviceStates).active &&
              !vacuumStatusPresentation(vacuumShortcutEntry, ctx.deviceStates).paused)),
      )
      .flatMap((vacuumShortcutSource: any) =>
        (vacuumShortcutSource.shortcuts || [])
          .filter((vacuumShortcut: any) => ctx.isEditing || vacuumShortcut.entityId)
          .map((vacuumShortcutRoom: any) => ({
            ...vacuumShortcutRoom,
            id: 'vacuum-room:' + vacuumShortcutSource.id + ':' + vacuumShortcutRoom.id,
            vacuumId: vacuumShortcutSource.id,
            shortcutId: vacuumShortcutRoom.id,
            floorId: vacuumShortcutSource.floorId,
            height: vacuumShortcutRoom.height ?? 0.08,
            deviceKind: 'vacuum-room',
            modelAvailable: vacuumShortcutSource.modelAvailable,
            icon: vacuumShortcutRoom.icon || 'mdi:broom',
            size: vacuumShortcutRoom.size ?? defaultButtonSize,
            iconSize: vacuumShortcutRoom.iconSize ?? resolveButtonIconSize(defaultButtonSize),
            hitSize: vacuumShortcutRoom.hitSize ?? defaultButtonSize,
          })),
      )
  }
  function collectSpeakerBindings() {
    return (ctx.options.devices?.speakers || []).map((speakerSourceEntry: any) => {
      const speakerModel = stageModelIndex.item(
        speakerSourceEntry.floorId,
        speakerSourceEntry.modelId,
        SPEAKER_MODEL_TYPES,
      )
      return {
        ...speakerSourceEntry,
        clickAction: speakerSourceEntry.clickAction || 'focus-panel',
        deviceKind: 'speaker',
        ...modelBindingPosition(speakerSourceEntry, speakerModel),
        height: Number.isFinite(speakerSourceEntry.height)
          ? speakerSourceEntry.height
          : (Number(speakerModel?.elevation) || 0) +
            (Number(speakerModel?.height) || speakerModelProfile(speakerModel?.type)?.height || 0.2336) / 2,
        modelAvailable: !!speakerModel,
        icon: speakerSourceEntry.icon || 'mdi:speaker',
      }
    })
  }
  function collectTelevisionBindings() {
    return MEDIA_DEVICE_KINDS.flatMap((mediaKind) => {
      const mediaProfile = mediaDeviceProfile(mediaKind)!
      return (ctx.options.devices?.[mediaProfile.collection] || []).map((mediaSourceEntry: any) => {
        const mediaModel = stageModelIndex.item(
          mediaSourceEntry.floorId,
          mediaSourceEntry.modelId,
          mediaProfile.modelType,
        )
        return {
          ...mediaSourceEntry,
          clickAction: mediaSourceEntry.clickAction || 'focus-panel',
          deviceKind: mediaKind,
          ...modelBindingPosition(mediaSourceEntry, mediaModel),
          height: Number.isFinite(mediaSourceEntry.height)
            ? mediaSourceEntry.height
            : (Number(mediaModel?.elevation) || 0) +
              (Number(mediaModel?.height) || mediaProfile.height) * mediaProfile.markerHeight,
          modelAvailable: !!mediaModel,
          icon: mediaSourceEntry.icon || mediaProfile.icon,
        }
      })
    })
  }
  function collectPreviewCovers() {
    const boundCoverKeySet = new Set(
      collectCoverBindings().map((boundCoverBinding) =>
        JSON.stringify([boundCoverBinding.floorId, boundCoverBinding.modelId]),
      ),
    )
    return mountOptions.document.floors.flatMap((previewFloor: any) =>
      (previewFloor.scene?.items || [])
        .filter(
          (previewSceneItem: any) =>
            previewSceneItem.type === 'curtain' &&
            !boundCoverKeySet.has(JSON.stringify([previewFloor.id, previewSceneItem.id])),
        )
        .map((previewCurtainItem: any) => ({
          id: 'preview-cover:' + JSON.stringify([previewFloor.id, previewCurtainItem.id]),
          floorId: previewFloor.id,
          modelId: previewCurtainItem.id,
          entityId: '',
          deviceKind: 'cover',
          ...coverGeometryOverrides(previewCurtainItem),
          modelAvailable: true,
          previewOnly: true,
        })),
    )
  }
  const currentLightEntries = () =>
    ctx.options.lightCombinations?.length
      ? (lightEntries({
          lights: ctx.options.lights || [],
          lightCombinations: ctx.options.lightCombinations || [],
        }) as any[])
      : ctx.options.lights || []
  /** 绑定表的缓存键：仅在配置对象、楼层、模块或编辑预览状态变化时重算。 */
  let bindingCacheKey: any[] | null = null,
    moduleBindingCache: any[] = [],
    markerBindingCache: any[] = [],
    markerBindingCacheKey: any[] | null = null
  const isVacuumBindingModule = () => ctx.activeModule === 'vacuum' || ctx.activeModule === 'vacuum-shortcut'
  function currentBindingKey() {
    const vacuumModule = isVacuumBindingModule()
    return [
      ctx.options,
      mountOptions.document,
      ctx.selectedFloorId,
      ctx.activeModule,
      ctx.isEditing,
      ctx.showAllLabels,
      ctx.text,
      ctx.editingVacuumId,
      isOverviewOrAllFloors(),
      ctx.activeModule === 'light' ? ctx.options.lightCombinations : null,
      // 模型索引随场景根/场景版本失效（位置与可定位性由户型模型决定）。
      mountOptions.modelRoot,
      mountOptions.sceneRevision,
      mountOptions.environmentRevision,
      ctx.selectedSecurityKind,
      // 扫地机快捷绑定按状态过滤（清扫中/暂停隐藏），位置由 offset 决定。
      vacuumModule ? ctx.deviceStates : null,
      vacuumModule ? vacuumMotion.poseRevision : 0,
    ]
  }
  function isBindingKeyMatched(cachedKey: any[] | null) {
    if (!cachedKey) return false
    const vacuumModule = isVacuumBindingModule()
    return (
      cachedKey[0] === ctx.options &&
      cachedKey[1] === mountOptions.document &&
      cachedKey[2] === ctx.selectedFloorId &&
      cachedKey[3] === ctx.activeModule &&
      cachedKey[4] === ctx.isEditing &&
      cachedKey[5] === ctx.showAllLabels &&
      cachedKey[6] === ctx.text &&
      cachedKey[7] === ctx.editingVacuumId &&
      cachedKey[8] === isOverviewOrAllFloors() &&
      cachedKey[9] === (ctx.activeModule === 'light' ? ctx.options.lightCombinations : null) &&
      cachedKey[10] === mountOptions.modelRoot &&
      cachedKey[11] === mountOptions.sceneRevision &&
      cachedKey[12] === mountOptions.environmentRevision &&
      cachedKey[13] === ctx.selectedSecurityKind &&
      cachedKey[14] === (vacuumModule ? ctx.deviceStates : null) &&
      cachedKey[15] === (vacuumModule ? vacuumMotion.poseRevision : 0)
    )
  }
  const currentModuleBindings = () => {
    if (isBindingKeyMatched(bindingCacheKey)) return moduleBindingCache
    const nextBindings = (
      ctx.activeModule === 'security'
        ? collectSecurityBindings()
        : ctx.activeModule === 'window-opener'
          ? windowOpeners()
          : ctx.activeModule === 'door-opener'
            ? collectDoorOpenerBindings()
            : ctx.activeModule === 'light'
              ? currentLightEntries()
              : [
                  ...collectModuleBindings(),
                  ...(ctx.activeModule === 'vacuum' && !ctx.isEditing ? collectVacuumShortcuts() : []),
                ]
    ).filter(matchesSelectedFloor)
    // 匹配结果在下方复用，避免 `currentBindingKey()` 连续分配两次。
    bindingCacheKey = currentBindingKey()
    moduleBindingCache = nextBindings
    markerBindingCacheKey = null
    return nextBindings
  }
  /** 「显示本类全部标签」的条目键（`showAllLabels`）。 */
  /** 当前模块所属大类里的其它设备（`_0x519d14` 分支表）。 */
  function collectPreviewReferenceBindings(): any[] {
    if (ctx.activeModule === 'security') return collectSecurityBindings(true)
    if (ctx.activeModule === 'vacuum' || ctx.activeModule === 'vacuum-shortcut')
      return [...collectVacuumShortcuts(), ...collectVacuumBindings()]
    if (
      ['water-heater', 'airer', 'nas', 'speaker', ...MEDIA_DEVICE_KINDS, ...GENERIC_DEVICE_KINDS].includes(
        ctx.activeModule,
      )
    )
      return [
        ...collectCoverBindings().filter((airerPreviewBinding: any) => airerPreviewBinding.airer),
        ...collectClimateBindings().filter((waterHeaterPreviewBinding: any) => waterHeaterPreviewBinding.waterHeater),
        ...collectNasBindings(),
        ...collectSpeakerBindings(),
        ...collectTelevisionBindings(),
        ...GENERIC_DEVICE_KINDS.flatMap((previewDeviceKind: any) => collectGenericDeviceBindings(previewDeviceKind)),
      ]
    if (
      [
        'climate',
        'fan',
        'purifier',
        'cover',
        'temperature-humidity',
        'bath-heater',
        'exhaust-fan',
        'heating-boiler',
      ].includes(ctx.activeModule)
    )
      return [
        ...collectClimateBindings().filter((climatePreviewBinding: any) => !climatePreviewBinding.waterHeater),
        ...collectGroupedCovers().filter((coverPreviewBinding: any) => !coverPreviewBinding.airer),
        ...(ctx.options.environment?.temperatureHumidity || []).map((temperatureHumidityPreviewEntry: any) => ({
          ...temperatureHumidityPreviewEntry,
          deviceKind: 'temperature-humidity',
        })),
      ]
    return []
  }
  /** 标记渲染用的条目表：编辑态打开「显示本类全部标签」时，把同一大类下的其它设备也追加成 `preview-reference:*` 条目（点击即切换编辑对象）。 */
  const markerBindings = () => {
    const baseBindings = currentModuleBindings()
    if (!ctx.isEditing || !ctx.showAllLabels || ctx.activeModule === 'light') return baseBindings
    if (markerBindingCacheKey && isBindingKeyMatched(markerBindingCacheKey)) return markerBindingCache
    const previewReferenceBindings = collectPreviewReferenceBindings()
    if (!previewReferenceBindings.length) return baseBindings
    const baseKeySet = new Set(baseBindings.map(previewReferenceKey))
    markerBindingCache = [
      ...baseBindings.map((baseMarkerItem: any) => ({
        ...baseMarkerItem,
        previewSelection: previewSelectionOf(baseMarkerItem),
        previewReference:
          baseMarkerItem.id !== ctx.text &&
          baseMarkerItem.entryId !== ctx.text &&
          baseMarkerItem.shortcutId !== ctx.text,
      })),
      ...previewReferenceBindings
        .filter(
          (previewMarkerItem: any) =>
            matchesSelectedFloor(previewMarkerItem) && !baseKeySet.has(previewReferenceKey(previewMarkerItem)),
        )
        .map((previewMarkerItem: any) => ({
          ...previewMarkerItem,
          previewSelection: previewSelectionOf(previewMarkerItem),
          id: 'preview-reference:' + previewReferenceKey(previewMarkerItem),
          previewReference: true,
        })),
    ]
    markerBindingCacheKey = bindingCacheKey
    return markerBindingCache
  }
  /** 点击「本类」预览标记：让配置编辑器切到对应设备（`_0x5ce536`）。 */
  function selectPreviewReference(previewReferenceId: any) {
    if (
      !ctx.isEditing ||
      !ctx.showAllLabels ||
      ctx.isCameraMoving ||
      ctx.isAwaitingFloorViewAdjust ||
      ctx.isRangeEditorOpen ||
      (ctx.panelDisplayMode && ctx.panelDisplayMode !== 'panel') ||
      !previewReferenceId
    )
      return
    const previewReferenceEntry = markerBindings().find(
      (previewMarkerCandidate: any) =>
        previewMarkerCandidate.id === previewReferenceId && previewMarkerCandidate.previewReference,
    )
    if (!previewReferenceEntry?.previewSelection || !matchesSelectedFloor(previewReferenceEntry)) return
    ctx.panelDisplayMode === 'panel' && exitFocusMode({ immediate: true }),
      postHostMessage({
        type: 'edit',
        action: 'select',
        ...previewReferenceEntry.previewSelection,
        previewReference: true,
      })
  }
  function syncFloorTabs() {
    ;(navigationLayerElement.hidden =
      !ctx.isNavigationVisible && (ctx.isEditing || ctx.isAwaitingFloorViewAdjust || ctx.isRangeEditorOpen)),
      (floorTabsElement.hidden =
        ctx.isEditing ||
        ctx.isAwaitingFloorViewAdjust ||
        ctx.isRangeEditorOpen ||
        mountOptions.document.floors.length < 2)
    const floorChoices = floorNavigationChoices(mountOptions.document.floors, ctx.options.floorNumbers),
      outsideFloorId =
        ctx.selectedFloorId === 'all'
          ? floorChoices.filter(([floorChoiceId]) => floorChoiceId !== 'all').at(-1)?.[0] || ''
          : null
    mountOptions.groundReflections?.setOutsideFloor?.(outsideFloorId),
      mountOptions.groundReflections?.setVisibleFloor?.(null)
    const stringify = JSON.stringify(floorChoices)
    if (stringify !== ctx.floorTabsSignature) {
      ;(ctx.floorTabsSignature = stringify), floorTabsElement.replaceChildren()
      for (const [floorChoiceKey, floorChoiceLabel, floorChoiceTitle] of floorChoices) {
        const floorTabButton = createStageElement('button', '', floorChoiceLabel)
        ;(floorTabButton.type = 'button'),
          (floorTabButton.dataset.floor = floorChoiceKey),
          (floorTabButton.title = floorChoiceTitle),
          floorTabButton.setAttribute('aria-label', floorChoiceTitle),
          floorTabButton.addEventListener('click', () => {
            if (floorTabsElement.dataset.dragged === 'true') {
              floorTabsElement.dataset.dragged = ''
              return
            }
            selectFloor(floorChoiceKey)
          }),
          floorTabsElement.append(floorTabButton)
      }
    }
    for (const floorTabElement of floorTabsElement.children)
      floorTabElement.setAttribute('aria-pressed', String(floorTabElement.dataset.floor === ctx.selectedFloorId))
  }
  let stageRefreshDepsCache: any = null
  function stageRefreshDeps() {
    return (stageRefreshDepsCache ||= {
      get isEditing() {
        return ctx.isEditing
      },
      get isAwaitingFloorViewAdjust() {
        return ctx.isAwaitingFloorViewAdjust
      },
      get isRangeEditorOpen() {
        return ctx.isRangeEditorOpen
      },
      set isRangeEditorOpen(value) {
        ctx.isRangeEditorOpen = value
      },
      get isCameraMoving() {
        return ctx.isCameraMoving
      },
      set isCameraMoving(value) {
        ctx.isCameraMoving = value
      },
      get selectedFloorId() {
        return ctx.selectedFloorId
      },
      set selectedFloorId(value) {
        ctx.selectedFloorId = value
      },
      get mountOptions() {
        return mountOptions
      },
      stopVacuumFollow,
      get exitFocusMode() {
        return exitFocusMode
      },
      get cancelMarkerDrag() {
        return cancelMarkerDrag
      },
      get pendingFloorId() {
        return ctx.pendingFloorId
      },
      set pendingFloorId(value) {
        ctx.pendingFloorId = value
      },
      get animateModuleSwitch() {
        return animateModuleSwitch
      },
      get syncLockMotion() {
        return syncLockMotion
      },
      transformFloorCamera,
      get baseStageConfig() {
        return ctx.baseStageConfig
      },
      get activeCameraPose() {
        return ctx.activeCameraPose
      },
      set activeCameraPose(value) {
        ctx.activeCameraPose = value
      },
      get options() {
        return ctx.options
      },
      set options(value) {
        ctx.options = value
      },
      buildFloorCameraConfig,
      get activeModule() {
        return ctx.activeModule
      },
      set activeModule(value) {
        ctx.activeModule = value
      },
      get pendingModule() {
        return ctx.pendingModule
      },
      set pendingModule(value) {
        ctx.pendingModule = value
      },
      syncNasOverlay,
      get startCameraMotion() {
        return startCameraMotion
      },
      get applyLightStates() {
        return applyLightStates
      },
      syncVacuumMap,
      syncStageVisibility,
      get sceneCacheByKey() {
        return sceneCacheByKey
      },
      get syncMarkers() {
        return syncMarkers
      },
      get syncPanelChrome() {
        return syncPanelChrome
      },
      get syncAvailability() {
        return syncAvailability
      },
      get canEditLightRange() {
        return ctx.canEditLightRange
      },
      get isStagePresented() {
        return ctx.isStagePresented
      },
      get isRangeEditorSuppressingClose() {
        return ctx.isRangeEditorSuppressingClose
      },
      set isRangeEditorSuppressingClose(value) {
        ctx.isRangeEditorSuppressingClose = value
      },
      get syncCameraInteraction() {
        return syncCameraInteraction
      },
      presentationLayerElement,
      focusVignetteElement,
      get rangeEditorHandle() {
        return ctx.rangeEditorHandle
      },
      set rangeEditorHandle(value) {
        ctx.rangeEditorHandle = value
      },
      get isRangeEditorOnly() {
        return ctx.isRangeEditorOnly
      },
      wakeSceneBackground,
      get renderMarkerPositions() {
        return renderMarkerPositions
      },
      updateEditorSelection,
      get configureIdleBehaviors() {
        return configureIdleBehaviors
      },
      syncPresenceScene,
      get presenceWaves() {
        return presenceWaves
      },
      get text() {
        return ctx.text
      },
      get stageModelIndex() {
        return stageModelIndex
      },
      get deviceStates() {
        return ctx.deviceStates
      },
      get startupProgress() {
        return ctx.startupProgress
      },
      get focusedItemId() {
        return ctx.focusedItemId
      },
      get panelDisplayMode() {
        return ctx.panelDisplayMode
      },
      get cameraMotionSnapshot() {
        return ctx.cameraMotionSnapshot
      },
      get carCharging() {
        return carCharging
      },
      environmentScene,
      rebuildCurtainMotion,
      syncCameraOverlay,
      syncEnvironmentLayers,
      syncVacuumMotion,
      collectModuleBindings,
      get matchesSelectedFloor() {
        return matchesSelectedFloor
      },
      collectPreviewCovers,
      collectClimateBindings,
      collectGroupedCovers,
      collectNasBindings,
      collectSpeakerBindings,
      collectTelevisionBindings,
      collectGenericDeviceBindings,
      collectVacuumBindings,
      get lockBindings() {
        return lockBindings
      },
      get securityCameraBindings() {
        return securityCameraBindings
      },
      get presenceBindings() {
        return presenceBindings
      },
      screenOutlines,
      environmentAirflow,
      deviceMist,
      rangehoodAirflow,
      computerScreens,
      syncFloorTabs,
      get navigationEditing() {
        return ctx.navigationEditing
      },
      get popupEditing() {
        return ctx.popupEditing
      },
      get isNavigationVisible() {
        return ctx.isNavigationVisible
      },
      moduleTabsElement,
      get floorTabsElement() {
        return floorTabsElement
      },
      toggleModuleTabs,
      get configuredModuleKinds() {
        return ctx.configuredModuleKinds
      },
      moduleTabsByKind,
      get restoreFocusWithin() {
        return restoreFocusWithin
      },
      moduleEmptyElement,
      get applyDefaultCamera() {
        return applyDefaultCamera
      },
      get hasIdleIconActivity() {
        return ctx.hasIdleIconActivity
      },
      set hasIdleIconActivity(value) {
        ctx.hasIdleIconActivity = value
      },
      get isCameraRotating() {
        return ctx.isCameraRotating
      },
      get pageBehavior() {
        return ctx.pageBehavior
      },
      get isUserActive() {
        return ctx.isUserActive
      },
      get idleRotationControl() {
        return idleRotationControl
      },
      get isControlBusy() {
        return ctx.isControlBusy
      },
      applyRegionLightingPreset,
      get lastRenderSignature() {
        return ctx.lastRenderSignature
      },
      set lastRenderSignature(value) {
        ctx.lastRenderSignature = value
      },
      get pendingEditorAction() {
        return ctx.pendingEditorAction
      },
      set pendingEditorAction(value) {
        ctx.pendingEditorAction = value
      },
      get handleHostMessage() {
        return handleHostMessage
      },
    })
  }

  function selectFloor(targetFloorId: any) {
    return selectFloorCore(stageRefreshDeps(), targetFloorId)
  }
  function openRangeEditor(rangeEditorRequestId: any, fixtureId = '') {
    return openRangeEditorCore(stageRefreshDeps(), rangeEditorRequestId, fixtureId)
  }
  function refreshStageUi() {
    return refreshStageUiCore(stageRefreshDeps())
  }
  function adoptSceneUpdate(sceneUpdateInput: any) {
    return adoptSceneUpdateCore(stageRefreshDeps(), sceneUpdateInput)
  }
  function syncLockMotion() {
    const lockMotionPlan = buildLockMotionInput()
    mountOptions.setLockMoving?.(lockMotion.sync(lockMotionPlan.bindings, lockMotionPlan.states))
  }
  /** 舞台里的开窗器标记：默认挂在 `window:<id>:<sash>` 上，编辑态才用裸 id 以便选中。 */
  const windowOpeners = () =>
    (ctx.options.environment?.windowOpeners || []).map((openerSourceEntry: any) => {
      const openerWindowModel = stageModelIndex.window(openerSourceEntry.floorId, openerSourceEntry.modelId)
      return {
        ...openerSourceEntry,
        id:
          ctx.isEditing && ctx.activeModule === 'window-opener'
            ? openerSourceEntry.id
            : 'window-opener:' + openerSourceEntry.id,
        savedBindingId: openerSourceEntry.id,
        windowOpener: true,
        coverKind: 'window-opener',
        deviceKind: 'cover',
        modelAvailable: !!openerWindowModel,
        x: Number.isFinite(openerSourceEntry.x) ? openerSourceEntry.x : (openerWindowModel?.x ?? 0),
        y: Number.isFinite(openerSourceEntry.y) ? openerSourceEntry.y : (openerWindowModel?.y ?? 0),
        height: Number.isFinite(openerSourceEntry.height)
          ? openerSourceEntry.height
          : (openerWindowModel?.height ?? 1.2),
      }
    })
  /** 窗扇动效的输入：窗磁（布尔）与开窗器（百分比）合并成绑定表；开窗器命中的窗磁要从表里摘掉。 */
  type WindowMotionInputPlan = {
    bindings: any[]
    states: Record<string, any>
    scope?: any
    animateInitial?: boolean
  }
  let windowMotionInputCache: {
    isEditing: boolean
    securityWindows: any[]
    configuredOpeners: any[]
    sceneId: any
    sceneRevision: any
    selectedSecurityKind: any
    selectedWindowId: string | null
    selectedWindowOpen: boolean | null
    deviceStates: any
    coverRevision: number
    plan: WindowMotionInputPlan
  } | null = null
  function buildWindowMotionInput() {
    const securityWindows = ctx.options.security?.windows || EMPTY_STAGE_BINDINGS,
      configuredOpeners = ctx.options.environment?.windowOpeners || EMPTY_STAGE_BINDINGS,
      sceneId = mountOptions.document?.sceneId,
      sceneRevision = mountOptions.sceneRevision,
      isEditing = ctx.isEditing === true,
      selectedSecurityKind = isEditing ? ctx.selectedSecurityKind : null,
      selectedWindowPreview = isEditing ? ctx.selectedLockEntry : null,
      selectedWindowId =
        isEditing && selectedSecurityKind === 'window' && selectedWindowPreview?.id
          ? String(selectedWindowPreview.id)
          : null,
      selectedWindowOpen = selectedWindowId !== null ? selectedWindowPreview?.open === true : null,
      deviceStates = ctx.deviceStates,
      usesOpeners = !isEditing && configuredOpeners.length > 0,
      coverRevision = usesOpeners ? coverFeedback.revision : 0,
      cache = windowMotionInputCache
    if (
      cache &&
      cache.isEditing === isEditing &&
      cache.securityWindows === securityWindows &&
      cache.configuredOpeners === configuredOpeners &&
      cache.sceneId === sceneId &&
      cache.sceneRevision === sceneRevision &&
      cache.selectedSecurityKind === selectedSecurityKind &&
      cache.selectedWindowId === selectedWindowId &&
      cache.selectedWindowOpen === selectedWindowOpen &&
      cache.coverRevision === coverRevision
    ) {
      if (isEditing) return cache.plan
      if (!usesOpeners) {
        if (cache.plan.states !== deviceStates) cache.plan.states = deviceStates
        cache.deviceStates = deviceStates
        return cache.plan
      }
      if (cache.deviceStates === deviceStates) return cache.plan
    }
    // 配置态只预览「当前选中的那一扇」：把它的窗磁换成临时实体，按开/关铺一帧目标值。上游 `_0x4bda73('window')` 同口径，其余窗扇保持几何默认开度。
    if (isEditing) {
      windowOpenerResolver.begin(sceneId, [])
      windowOpenerPreviews.clear()
      let plan: WindowMotionInputPlan
      if (!selectedWindowId || !selectedWindowId.startsWith('window:'))
        plan = { bindings: [] as any[], states: {} as Record<string, any> }
      else {
        const selectedWindowBinding = securityWindows.find(
          (securityWindowItem: any) => securityWindowItem.id === selectedWindowId.slice('window:'.length),
        )
        if (!selectedWindowBinding) plan = { bindings: [] as any[], states: {} as Record<string, any> }
        else {
          const previewWindowEntityId = selectedWindowBinding.doorEntityId || '__hb_window_motion_preview__'
          plan = {
            bindings: [
              {
                ...selectedWindowBinding,
                doorSource: 'sensor',
                doorEntityId: previewWindowEntityId,
              },
            ],
            states: {
              [previewWindowEntityId]: {
                state: selectedWindowOpen ? 'open' : 'closed',
                available: true,
              },
            },
            animateInitial: true,
            scope: sceneId,
          }
        }
      }
      windowMotionInputCache = {
        isEditing,
        securityWindows,
        configuredOpeners,
        sceneId,
        sceneRevision,
        selectedSecurityKind,
        selectedWindowId,
        selectedWindowOpen,
        deviceStates,
        coverRevision,
        plan,
      }
      return plan
    }
    if (!configuredOpeners.length) {
      windowOpenerResolver.begin(sceneId, [])
      windowOpenerPreviews.clear()
      const plan: WindowMotionInputPlan = {
        bindings: securityWindows,
        states: deviceStates,
        scope: sceneId,
      }
      windowMotionInputCache = {
        isEditing,
        securityWindows,
        configuredOpeners,
        sceneId,
        sceneRevision,
        selectedSecurityKind,
        selectedWindowId,
        selectedWindowOpen,
        deviceStates,
        coverRevision,
        plan,
      }
      return plan
    }
    const openers = windowOpeners().filter(
      (openerEntry: any) => openerEntry.windowOpener && openerEntry.entityId && openerEntry.modelAvailable,
    )
    windowOpenerResolver.begin(
      sceneId,
      openers.map((openerEntry: any) => openerEntry.id),
    )
    windowOpenerPreviews.clear()
    const contactBindingSet = new Set<any>(),
      windowBindings: any[] = []
    for (const opener of openers) {
      const contacts = windowContacts(opener, securityWindows, stageModelIndex.window(opener.floorId, opener.modelId)),
        openerCoverState = coverState(opener.entityId, (deviceStates as any)[opener.entityId], {
          coverKind: 'window-opener',
        }),
        openerPreviewState =
          coverFeedback.read(computeCoverKey(opener), {
            position: openerCoverState.position,
            moving: false,
            preview: false,
          }) || {},
        resolved = windowOpenerResolver.resolve(opener, contacts, deviceStates, openerCoverState, openerPreviewState)
      contacts.forEach((contact) => contactBindingSet.add(contact))
      windowOpenerPreviews.set(opener.modelId + ':' + opener.floorId, resolved)
      windowBindings.push({
        ...opener,
        doorEntityId: opener.entityId,
        openingPosition: resolved.position,
        directPosition: resolved.direct,
        poseMoving: resolved.moving,
        duration: contacts[0]?.duration ?? 0.7,
      })
    }
    const plan: WindowMotionInputPlan = {
      bindings: [
        ...securityWindows.filter((securityWindow: any) => !contactBindingSet.has(securityWindow)),
        ...windowBindings,
      ],
      states: deviceStates,
      scope: sceneId,
    }
    windowMotionInputCache = {
      isEditing,
      securityWindows,
      configuredOpeners,
      sceneId,
      sceneRevision,
      selectedSecurityKind,
      selectedWindowId,
      selectedWindowOpen,
      deviceStates,
      coverRevision,
      plan,
    }
    return plan
  }
  const lockBindings = () =>
      (ctx.options.security?.locks || [])
        .map((lockSourceEntry: any) => {
          const lockFloor = mountOptions.document.floors.find(
              (lockFloorModel: any) => lockFloorModel.id === lockSourceEntry.floorId,
            ),
            lockDoorModel =
              lockFloor && doorModels(lockFloor).find((lockDoor: any) => lockDoor.modelId === lockSourceEntry.modelId)
          return {
            ...withStagePrefix(lockSourceEntry, 'lock:'),
            hinge: lockSourceEntry.hinge || lockDoorModel?.hinge || 'left',
            deviceKind: 'lock',
            clickAction: 'focus-panel',
            icon: lockSourceEntry.icon || 'mdi:door-closed',
            modelAvailable: !!lockDoorModel,
            x: Number.isFinite(lockSourceEntry.x) ? lockSourceEntry.x : (lockDoorModel?.x ?? 0),
            y: Number.isFinite(lockSourceEntry.y) ? lockSourceEntry.y : (lockDoorModel?.y ?? 0),
            height: Number.isFinite(lockSourceEntry.height)
              ? lockSourceEntry.height
              : (lockDoorModel?.height ?? 2.2) * 0.5,
          }
        })
        .filter(
          (lockFilterEntry: any) =>
            ctx.isEditing ||
            lockFilterEntry.doorEntityId ||
            lockFilterEntry.doorEventEntityId ||
            lockFilterEntry.doorOpenEntityId ||
            lockFilterEntry.doorCloseEntityId ||
            lockFilterEntry.batteryEntityId ||
            lockFilterEntry.battery2EntityId ||
            lockFilterEntry.entityId,
        ),
    /** 安防「窗户」传感器：只有窗磁，没有开合度；点它只做高亮，控制交给开窗器/窗帘面板。 */
    securityWindowBindings = () =>
      (ctx.options.security?.windows || []).map((securityWindowSourceEntry: any) => {
        const securityWindowModel = stageModelIndex.window(
          securityWindowSourceEntry.floorId,
          securityWindowSourceEntry.modelId,
        )
        return {
          ...securityWindowSourceEntry,
          id: 'window:' + securityWindowSourceEntry.id,
          deviceKind: 'window',
          clickAction: 'none',
          icon: securityWindowSourceEntry.icon || 'mdi:window-closed',
          modelAvailable: !!securityWindowModel,
          x: Number.isFinite(securityWindowSourceEntry.x) ? securityWindowSourceEntry.x : (securityWindowModel?.x ?? 0),
          y: Number.isFinite(securityWindowSourceEntry.y) ? securityWindowSourceEntry.y : (securityWindowModel?.y ?? 0),
          height: Number.isFinite(securityWindowSourceEntry.height)
            ? securityWindowSourceEntry.height
            : (securityWindowModel?.height ?? 1.2),
        }
      }),
    labelModeOf = (labelModeEntry: any) =>
      labelModeEntry.labelMode === 'hidden' ||
      labelModeEntry.labelMode === 'open' ||
      labelModeEntry.labelMode === 'always'
        ? labelModeEntry.labelMode
        : 'always',
    isLockLabelShown = (lockLabelEntry: any, lockLabelState: any) =>
      lockLabelEntry.deviceKind !== 'lock' ||
      labelModeOf(lockLabelEntry) === 'always' ||
      (labelModeOf(lockLabelEntry) === 'open' && lockLabelState?.doorOpen === true),
    securityCameraBindings = () =>
      (ctx.options.security?.cameras || []).map((securityCameraSourceEntry: any) => {
        const securityCameraModel = stageModelIndex.item(
          securityCameraSourceEntry.floorId,
          securityCameraSourceEntry.modelId,
          'camera',
        )
        return {
          // 舞台定位键 `camera:<id>`，`documentId` 由 `withStagePrefix` 记下裸 id。
          ...withStagePrefix(securityCameraSourceEntry, 'camera:'),
          deviceKind: 'camera',
          clickAction: 'focus',
          modelAvailable: !!securityCameraModel,
          icon: securityCameraSourceEntry.icon || 'mdi:cctv',
          x: Number.isFinite(securityCameraSourceEntry.x) ? securityCameraSourceEntry.x : (securityCameraModel?.x ?? 0),
          y: Number.isFinite(securityCameraSourceEntry.y) ? securityCameraSourceEntry.y : (securityCameraModel?.y ?? 0),
          height: Number.isFinite(securityCameraSourceEntry.height)
            ? securityCameraSourceEntry.height
            : cameraLabelHeight(securityCameraModel),
        }
      }),
    alarmBindings = () =>
      (ctx.options.security?.alarms || []).map((alarmSourceEntry: any) => {
        const kind = isSecurityAlarmKind(alarmSourceEntry.kind) ? alarmSourceEntry.kind : 'smoke'
        return {
          ...withStagePrefix(alarmSourceEntry, kind + ':'),
          kind,
          deviceKind: kind,
          securityAlarm: true,
          // 浮动卡片不依赖场景模型，显式 true 避免被裁掉
          modelAvailable: true,
          clickAction: 'focus',
          x: Number.isFinite(alarmSourceEntry.x) ? alarmSourceEntry.x : 0,
          y: Number.isFinite(alarmSourceEntry.y) ? alarmSourceEntry.y : 0,
          height: Number.isFinite(alarmSourceEntry.height) ? alarmSourceEntry.height : 1.8,
          size: Number.isFinite(alarmSourceEntry.size) ? alarmSourceEntry.size : 340,
          fontSize: Number.isFinite(alarmSourceEntry.fontSize) ? alarmSourceEntry.fontSize : 21,
          opacity: Number.isFinite(alarmSourceEntry.opacity) ? alarmSourceEntry.opacity : 1,
        }
      }),
    presenceBindings = () =>
      (ctx.options.security?.presenceSensors || []).map((presenceSourceEntry: any) => {
        const presenceModel = stageModelIndex.item(presenceSourceEntry.floorId, presenceSourceEntry.modelId, 'presence')
        return {
          ...withStagePrefix(presenceSourceEntry, 'presence:'),
          modelAvailable: presenceSourceEntry.modelId ? !!presenceModel : undefined,
          deviceKind: 'presence',
          clickAction: 'focus',
          icon: 'mdi:motion-sensor',
          size: presenceSourceEntry.modelId ? 36 : presenceSourceEntry.size,
          x: presenceModel?.x ?? presenceSourceEntry.route?.[0]?.x ?? 0,
          y: presenceModel?.y ?? presenceSourceEntry.route?.[0]?.y ?? 0,
          height: presenceModel
            ? (Number(presenceModel.elevation) || 0) + (Number(presenceModel.height) || 0.2) / 2
            : (presenceSourceEntry.size ?? 1) * 0.7,
        }
      })
  function collectSecurityBindings(includeAllKinds = false) {
    const securityBindingEntries = [
      ...lockBindings(),
      ...securityWindowBindings(),
      ...securityCameraBindings(),
      ...alarmBindings(),
      ...presenceBindings().filter(
        (securityBinding: any) => (ctx.isEditing && securityBinding.modelId) || !ctx.isEditing,
      ),
    ]
    return ctx.isEditing && ctx.selectedSecurityKind && !includeAllKinds
      ? securityBindingEntries.filter(
          (filteredSecurityBinding) =>
            filteredSecurityBinding.deviceKind === ctx.selectedSecurityKind ||
            (isSecurityAlarmKind(ctx.selectedSecurityKind) &&
              filteredSecurityBinding.securityAlarm &&
              filteredSecurityBinding.kind === ctx.selectedSecurityKind),
        )
      : securityBindingEntries
  }
  let lockMotionInputCache: {
    isEditing: boolean
    hasSelectedLockEntry: boolean
    selectedSecurityKind: any
    selectedLockId: string | null
    selectedLockOpen: boolean | null
    lockBindingList: any[]
    doorOpenerList: any[]
    deviceStates: any
    plan: { bindings: any[]; states: Record<string, any> }
  } | null = null
  function buildLockMotionInput() {
    const lockBindingList = ctx.options.security?.locks || EMPTY_STAGE_BINDINGS,
      doorOpenerList = ctx.options.environment?.doorOpeners || EMPTY_STAGE_BINDINGS,
      isEditing = ctx.isEditing === true,
      hasSelectedLockEntry = !!ctx.selectedLockEntry,
      selectedSecurityKind = isEditing ? ctx.selectedSecurityKind : null,
      selectedLockEntry = isEditing && selectedSecurityKind === 'lock' ? ctx.selectedLockEntry : null,
      selectedLockId = selectedLockEntry?.id ? String(selectedLockEntry.id) : null,
      selectedLockOpen = selectedLockId !== null ? selectedLockEntry?.open === true : null,
      deviceStates = ctx.deviceStates,
      overridesStates = selectedLockId !== null,
      cache = lockMotionInputCache
    if (
      cache &&
      cache.isEditing === isEditing &&
      cache.hasSelectedLockEntry === hasSelectedLockEntry &&
      cache.selectedSecurityKind === selectedSecurityKind &&
      cache.selectedLockId === selectedLockId &&
      cache.selectedLockOpen === selectedLockOpen &&
      cache.lockBindingList === lockBindingList &&
      cache.doorOpenerList === doorOpenerList
    ) {
      if (!overridesStates) {
        if (cache.plan.states !== deviceStates) cache.plan.states = deviceStates
        cache.deviceStates = deviceStates
        return cache.plan
      }
      if (cache.deviceStates === deviceStates) return cache.plan
    }
    const doorKey = (floorId: unknown, modelId: unknown) => JSON.stringify([floorId || '', modelId || ''])
    if (isEditing && !hasSelectedLockEntry) {
      const plan = { bindings: EMPTY_STAGE_BINDINGS, states: {} as Record<string, any> }
      lockMotionInputCache = {
        isEditing,
        hasSelectedLockEntry,
        selectedSecurityKind,
        selectedLockId,
        selectedLockOpen,
        lockBindingList,
        doorOpenerList,
        deviceStates,
        plan,
      }
      return plan
    }
    const openerByDoorKey = new Map<string, any>()
    for (const doorOpenerEntry of doorOpenerList)
      openerByDoorKey.set(doorKey(doorOpenerEntry.floorId, doorOpenerEntry.modelId), doorOpenerEntry)
    /** 门锁绑定挂上同扇开门器；仅有开门器没有门磁的门也要进动画列表。 */
    const withDoorOpeners = (bindings: any[]) => {
      const coveredDoorKeys = new Set<string>(),
        enriched = bindings.map((lockBinding: any) => {
          const key = doorKey(lockBinding.floorId, lockBinding.modelId)
          coveredDoorKeys.add(key)
          return {
            ...lockBinding,
            doorOpener: openerByDoorKey.get(key) || null,
          }
        })
      for (const doorOpenerEntry of doorOpenerList) {
        const key = doorKey(doorOpenerEntry.floorId, doorOpenerEntry.modelId)
        if (coveredDoorKeys.has(key)) continue
        coveredDoorKeys.add(key)
        enriched.push({
          id: doorOpenerEntry.id,
          floorId: doorOpenerEntry.floorId,
          modelId: doorOpenerEntry.modelId,
          motionSource: doorOpenerEntry.motionSource,
          openPercent: doorOpenerEntry.openPercent,
          duration: doorOpenerEntry.travelSeconds ? Math.max(0.2, Number(doorOpenerEntry.travelSeconds) || 0.7) : 0.7,
          doorOpener: doorOpenerEntry,
        })
      }
      return enriched
    }
    let plan: { bindings: any[]; states: Record<string, any> }
    if (!isEditing || selectedSecurityKind !== 'lock' || !selectedLockId) {
      plan = {
        bindings: withDoorOpeners(lockBindingList),
        states: deviceStates,
      }
    } else {
      const replace = selectedLockId.replace(/^lock:/, ''),
        selectedLockBinding = lockBindingList.find((matchedLock: any) => matchedLock.id === replace)
      if (!selectedLockBinding)
        plan = {
          bindings: withDoorOpeners(lockBindingList),
          states: deviceStates,
        }
      else {
        const lockPreviewEntityId = selectedLockBinding.doorEntityId || '__hb_lock_motion_preview__',
          lockPreviewEntry = {
            ...selectedLockBinding,
            doorEntityId: lockPreviewEntityId,
          }
        plan = {
          bindings: withDoorOpeners(
            lockBindingList.map((lockPreviewBinding: any) =>
              lockPreviewBinding === selectedLockBinding ? lockPreviewEntry : lockPreviewBinding,
            ),
          ),
          states: {
            ...deviceStates,
            [lockPreviewEntityId]: {
              state: selectedLockOpen ? 'open' : 'closed',
              available: true,
            },
          },
        }
      }
    }
    lockMotionInputCache = {
      isEditing,
      hasSelectedLockEntry,
      selectedSecurityKind,
      selectedLockId,
      selectedLockOpen,
      lockBindingList,
      doorOpenerList,
      deviceStates,
      plan,
    }
    return plan
  }
  /** 绑定 id 口径：`entryMatchesId` 薄转发（设备大类带 `<deviceKind>:` 前缀 vs 编辑器裸 id）。 */
  const matchesBindingId = (bindingEntry: any, bindingLookupId: any) => entryMatchesId(bindingEntry, bindingLookupId)
  const findBindingById = (bindingLookupId: any) =>
    currentModuleBindings().find((moduleBinding: any) => matchesBindingId(moduleBinding, bindingLookupId)) ||
    lockBindings().find((lockLookupBinding: any) => lockLookupBinding.id === bindingLookupId) ||
    securityWindowBindings().find((windowLookupBinding: any) => windowLookupBinding.id === bindingLookupId) ||
    securityCameraBindings().find((cameraLookupBinding: any) => cameraLookupBinding.id === bindingLookupId) ||
    presenceBindings().find((presenceLookupBinding: any) => presenceLookupBinding.id === bindingLookupId) ||
    alarmBindings().find((alarmLookupBinding: any) => alarmLookupBinding.id === bindingLookupId)
  /** 配置编辑器只认文档裸 id，舞台内部只认自己的条目 id（「设备」大类带 `<deviceKind>:` 前缀）。把宿主传回的选中项换回舞台 id；找不到（换了楼层 / 分类）就原样保留，让调用方照旧处理。 */
  const stageEntryId = (documentId: any) =>
    findBindingById(documentId)?.id || (typeof documentId === 'string' ? documentId : '')
  function cancelGhostAnimation() {
    const ghostAnimation = ctx.outgoingGhostAnimation
    if (((ctx.outgoingGhostAnimation = null), !!ghostAnimation)) {
      for (const ghostAnimationEntry of ghostAnimation.animations) ghostAnimationEntry.cancel()
      ghostAnimation.ghost?.remove(), markerLayerElement.removeAttribute('inert')
    }
  }
  /** 分类过渡采样：只在 `selectModule()` 的一次切换期间开启。采样结果通过 `reportLifecycle` 上报（`category-transition-profile` / `-slow`）。 */
  const categoryTransitionDiagnostics = createCategoryTransitionDiagnostics({
      report: (diagnosticsCode: any, diagnosticsCounts: Record<string, any>) =>
        mountOptions.reportLifecycle?.(diagnosticsCode, diagnosticsCounts),
    }),
    releaseCategoryDiagnostics = () => {
      categoryTransitionDiagnostics.dispose(), mountOptions.setCategoryDiagnostics?.(null)
    }
  mountOptions.setCategoryDiagnostics?.(categoryTransitionDiagnostics)
  function reportModuleSwitch(lifecycleEventName: any, fromModuleName: any, toModuleName: any) {
    try {
      const moduleOrderEntries = ['overview', 'light', 'environment', 'devices', 'vacuum', 'security']
      // 过渡开始时开启采样，状态应用后记录 applyMs；两者都会带上 vacuum 的即时计数。
      lifecycleEventName === 'category-switch-start'
        ? categoryTransitionDiagnostics.begin(
            moduleOrderEntries.indexOf(fromModuleName),
            moduleOrderEntries.indexOf(toModuleName),
          )
        : lifecycleEventName === 'category-switch-applied' && categoryTransitionDiagnostics.applied()
      mountOptions.reportLifecycle?.(lifecycleEventName, {
        fromCategory: moduleOrderEntries.indexOf(fromModuleName),
        toCategory: moduleOrderEntries.indexOf(toModuleName),
        ...vacuumMaps.diagnostics?.(),
      })
    } catch {
      /* 上报 / 观测类调用是 best-effort：观测通道失败不应中断业务主流程 */
    }
  }
  function selectModule(targetModule: any) {
    if (
      ctx.isEditing ||
      ctx.isAwaitingFloorViewAdjust ||
      ctx.isRangeEditorOpen ||
      ctx.isCameraMoving ||
      !ctx.configuredModuleKinds.includes(targetModule) ||
      ctx.selectedFloorId === 'all'
    )
      return
    if (((ctx.pendingModule = ''), targetModule === ctx.activeModule)) {
      refreshStageUi()
      return
    }
    const previousModule = ctx.activeModule
    reportModuleSwitch('category-switch-start', previousModule, targetModule),
      ctx.followVacuumId && stopVacuumFollow(),
      exitFocusMode(),
      animateModuleSwitch(() => {
        ;(ctx.activeModule = targetModule),
          idleRotationControl.activity(),
          idleIconVisibilityControl.activity(),
          idleFocusExitControl.activity(),
          sceneCacheByKey.clear(),
          refreshStageUi(),
          syncMarkers(),
          reportModuleSwitch('category-switch-applied', previousModule, targetModule)
      })
  }
  const getFocusedEntry = () => findBindingById(ctx.focusedItemId),
    readLightState = (lightEntityId: any) => vector.state(lightEntityId, resolveDeviceState(lightEntityId))
  function resolveLightState(lightEntry: any) {
    const lightState = readLightState(lightEntry?.entityId),
      deviceState = resolveDeviceState(lightEntry?.entityId)
    if (!lightEntry?.entityId?.startsWith('light.')) return lightState
    const lightStateView =
      deviceState.capabilitiesKnown || lightState.brightnessSupported || lightState.temperatureSupported
        ? {
            ...lightState,
          }
        : {
            ...lightState,
            brightnessSupported: true,
            temperatureSupported: true,
            brightness: lightState.on ? (lightState.brightness ?? 100) : 0,
            kelvin: lightState.kelvin ?? 3500,
          }
    return (!lightStateView.on && lightStateView.brightnessSupported && (lightStateView.brightness = 0), lightStateView)
  }
  function previewEditedLight(editedLightBinding: any) {
    const editedLightState = readLightState(editedLightBinding.entityId)
    return (
      ctx.isEditing &&
        ctx.lightEditPreview?.id === editedLightBinding.id &&
        ((editedLightState.on = true),
        (editedLightState.available = true),
        ctx.lightEditPreview.kind !== 'defaults' &&
          (editedLightState.brightness = ctx.lightEditPreview.kind === 'brightnessMin' ? 1 : 100),
        ctx.lightEditPreview.kind.startsWith('brightness') && (editedLightState.brightnessSupported = true),
        ctx.lightEditPreview.kind.startsWith('temperature') &&
          ((editedLightState.temperatureSupported = true),
          (editedLightState.kelvin = ctx.lightEditPreview.kind.endsWith('Min')
            ? editedLightState.minimum
            : editedLightState.maximum))),
      editedLightState
    )
  }
  function applyLightStates(lightStateOptions: any = undefined, lightStatePatch: any = null) {
    const isEditorActive = ctx.isEditing || ctx.isAwaitingFloorViewAdjust,
      editedLightEntityId =
        isEditorActive && !ctx.isAwaitingFloorViewAdjust && ctx.panelDisplayMode !== 'edit'
          ? ctx.lightEditPreview?.id
          : null
    if (
      (mountOptions.setEditorEffects?.(isEditorActive, !!editedLightEntityId),
      (mountOptions.floorTransitionActive || ctx.cameraMotionSnapshot?.owner === 'floor') &&
        !mountOptions.floorEffectsFollow)
    )
      return
    const isPartialLightPatch = !isEditorActive && lightStatePatch && mountOptions.lightStatePatchReady === true,
      lightBindingList = (ctx.options.lights || []).filter((lightBinding: any) => lightBinding.entityId),
      targetLightBindings = isPartialLightPatch
        ? lightBindingsForUpdate(lightBindingList, lightStatePatch)
        : lightBindingList
    mountOptions.setLightStates(
      targetLightBindings.map((targetLightBinding: any) => {
        const targetLightStateView = previewEditedLight(targetLightBinding),
          // 光影参数口径由 `withInteractionLightEffects` 统一：轻量柔光 / 未开启自定义一律回落固定值，等价于 `withFixedLightEffects`。
          lightingMode = ctx.baseStageConfig?.lightingMode === 'standard' ? 'standard' : 'region'
        return {
          ...applyInteractionLightEffects(targetLightBinding, lightingMode),
          ...(ctx.isEditing && ctx.lightEditPreview?.id === targetLightBinding.id
            ? targetLightStateView
            : lightRenderState(targetLightStateView)),
          ...(isEditorActive && targetLightBinding.id !== editedLightEntityId
            ? {
                on: false,
              }
            : {}),
        }
      }),
      isEditorActive
        ? {
            ...lightStateOptions,
            editor: true,
            immediate: true,
          }
        : isPartialLightPatch
          ? {
              ...lightStateOptions,
              partial: true,
            }
          : lightStateOptions,
    )
  }
  function stageCameraMotionDeps() {
    return {
      get isRangeEditorOpen() {
        return ctx.isRangeEditorOpen
      },
      get rangeEditorHandle() {
        return ctx.rangeEditorHandle
      },
      get followVacuumId() {
        return ctx.followVacuumId
      },
      get mountOptions() {
        return mountOptions
      },
      get options() {
        return ctx.options
      },
      get activeModule() {
        return ctx.activeModule
      },
      get isAwaitingFloorViewAdjust() {
        return ctx.isAwaitingFloorViewAdjust
      },
      get panelDisplayMode() {
        return ctx.panelDisplayMode
      },
      set panelDisplayMode(value) {
        ctx.panelDisplayMode = value
      },
      get isEditing() {
        return ctx.isEditing
      },
      get cameraMotionSnapshot() {
        return ctx.cameraMotionSnapshot
      },
      set cameraMotionSnapshot(value) {
        ctx.cameraMotionSnapshot = value
      },
      getFocusedEntry,
      computeGroupBounds,
      get presenceScene() {
        return presenceScene
      },
      get activePointerDrag() {
        return ctx.activePointerDrag
      },
      set activePointerDrag(value) {
        ctx.activePointerDrag = value
      },
      get isControlReady() {
        return ctx.isControlReady
      },
      get isIdleRotationRunning() {
        return ctx.isIdleRotationRunning
      },
      get focusInset() {
        return ctx.focusInset
      },
      set focusInset(value) {
        ctx.focusInset = value
      },
      refreshStageUi,
      syncStageVisibility,
      get renderMarkerPositions() {
        return renderMarkerPositions
      },
      get exitFollowMode() {
        return exitFollowMode
      },
      get syncAvailability() {
        return syncAvailability
      },
      get climatePanel() {
        return climatePanel
      },
      lightModeMenu,
      get lightColorPicker() {
        return lightColorPicker
      },
      combinationPanel: lightCombinationPanel,
      get coverPanel() {
        return coverPanel
      },
      get coverGroupPanel() {
        return coverGroupPanel
      },
      get televisionPanel() {
        return televisionPanel
      },
      get speakerPanel() {
        return speakerPanel
      },
      get focusedItemId() {
        return ctx.focusedItemId
      },
      set focusedItemId(value) {
        ctx.focusedItemId = value
      },
      get idleReturnCamera() {
        return ctx.idleReturnCamera
      },
      set idleReturnCamera(value) {
        ctx.idleReturnCamera = value
      },
      get lightEditPreview() {
        return ctx.lightEditPreview
      },
      set lightEditPreview(value) {
        ctx.lightEditPreview = value
      },
      get hasPendingStageRefresh() {
        return ctx.hasPendingStageRefresh
      },
      set hasPendingStageRefresh(value) {
        ctx.hasPendingStageRefresh = value
      },
      get restoreFocusWithin() {
        return restoreFocusWithin
      },
      lightPanelSection,
      get syncPanelChrome() {
        return syncPanelChrome
      },
      get startCameraMotion() {
        return startCameraMotion
      },
      applyLightStates,
      findBindingById,
      isOverviewOrAllFloors,
      get idleFocusExitControl() {
        return idleFocusExitControl
      },
      controlErrorElement,
      get updateDevicePanel() {
        return updateDevicePanel
      },
      handleMarkerActivate,
      isPanelDeviceKind,
      get activeCameraPose() {
        return ctx.activeCameraPose
      },
      three,
      canvasElement,
      get text() {
        return ctx.text
      },
      set text(value) {
        ctx.text = value
      },
      get syncMarkers() {
        return syncMarkers
      },
      vacuumOverlayByKey,
      get map() {
        return map
      },
      get isControlBusy() {
        return ctx.isControlBusy
      },
      get deviceStates() {
        return ctx.deviceStates
      },
      mediaControlRequestsByRequestId,
      get controlMediaDevice() {
        return controlMediaDevice
      },
      readCoverFeedback,
      coverPanelOptions,
      get readLightState() {
        return readLightState
      },
      get sendLightCommand() {
        return sendLightCommand
      },
      get screenPointToFloor() {
        return screenPointToFloor
      },
      get stageModelIndex() {
        return stageModelIndex
      },
    }
  }

  function syncCameraInteraction() {
    return syncCameraInteractionCore(stageCameraMotionDeps())
  }
  function advanceCameraMotion(frameTimestampInput: any) {
    return advanceCameraMotionCore(stageCameraMotionDeps(), frameTimestampInput)
  }
  function exitFocusMode(exitOptions: { immediate?: boolean; preserveCamera?: boolean } = {}) {
    return exitFocusModeCore(stageCameraMotionDeps(), exitOptions)
  }
  function focusMarkerById(targetMarkerId: any, focusMode = 'runtime', isImmediate = false) {
    return focusMarkerByIdCore(stageCameraMotionDeps(), targetMarkerId, focusMode, isImmediate)
  }
  function activateMarker(activatedMarkerId: any, isShortcut = false) {
    return activateMarkerCore(stageCameraMotionDeps(), activatedMarkerId, isShortcut)
  }
  /** 长按开面板：以「panel」模式聚焦，不走按 `clickAction` 分支的 `activateMarker`。 */
  function openMarkerPanel(panelMarkerId: string) {
    return focusMarkerByIdCore(stageCameraMotionDeps(), panelMarkerId, 'panel')
  }
  function beginMarkerDrag(dragStartEvent: any, dragMarkerId: any) {
    return beginMarkerDragCore(stageCameraMotionDeps(), dragStartEvent, dragMarkerId)
  }
  function endMarkerDrag(dragEndEvent: any) {
    return endMarkerDragCore(stageCameraMotionDeps(), dragEndEvent)
  }
  const computeFocusInset = () => {
    const insetFocusedEntry = getFocusedEntry(),
      popupPlacementConfig = devicePopupSettings(
        ctx.options.popupLayout,
        insetFocusedEntry?.deviceKind === 'camera' ? 'camera' : 'general',
        popupDeviceKeys(insetFocusedEntry, ctx.focusedItemId),
      )
    if (
      carPortraitPanelOpen({ options: ctx.options, canvasElement }, insetFocusedEntry) ||
      (Number.isFinite(popupPlacementConfig?.x) && (popupPlacementConfig?.x ?? 100) < 75) ||
      (!ctx.isEditing && isPanelDeviceKind(insetFocusedEntry) && insetFocusedEntry?.clickAction === 'focus')
    )
      return 0
    const clientWidth = ctx.mediaViewportSize?.width || element.clientWidth,
      lightPanelScale = lightPanelSection.getBoundingClientRect().width / Math.max(ctx.mediaScale, 0.0001)
    return Math.min(0.7, (lightPanelScale + 24) / Math.max(clientWidth, 1))
  }

  const NAVIGATION_DRAG_THRESHOLD = 4
  function stageNavigationDragDeps() {
    return {
      get options() {
        return ctx.options
      },
      set options(value) {
        ctx.options = value
      },
      get navigationEditing() {
        return ctx.navigationEditing
      },
      element,
      NAVIGATION_DRAG_THRESHOLD,
      syncLayoutMetrics,
    }
  }

  function bindNavigationDrag(dragElement: any, navigationKey: any, fallbackPosition: any) {
    return bindNavigationDragCore(stageNavigationDragDeps(), dragElement, navigationKey, fallbackPosition)
  }

  bindNavigationDrag(moduleTabsElement, 'categories', [50, 94])
  bindNavigationDrag(floorTabsElement, 'floors', [96, 50])
  function restoreFocusWithin(focusScopeElement: any, focusTargetElement = canvasElement) {
    const activeElement = document.activeElement
    !activeElement ||
      !focusScopeElement.contains(activeElement) ||
      (focusTargetElement.setAttribute('tabindex', '-1'),
      focusTargetElement.focus({
        preventScroll: true,
      }),
      focusScopeElement.contains(document.activeElement) &&
        focusTargetElement !== canvasElement &&
        (canvasElement.setAttribute('tabindex', '-1'),
        canvasElement.focus({
          preventScroll: true,
        })),
      focusScopeElement.contains(document.activeElement) && (activeElement as HTMLElement).blur())
  }
  function syncFocusHidden() {
    moduleTabsElement.classList.toggle('is-follow-hidden', !!ctx.followVacuumId),
      (moduleTabsElement.inert = !!(ctx.followVacuumId || ctx.isModuleTabsHidden)),
      moduleTabsElement.setAttribute('aria-hidden', String(!!(ctx.followVacuumId || ctx.isModuleTabsHidden)))
    const isFocusHidden =
      ctx.hasPendingStageRefresh || !!(ctx.focusedItemId && ctx.panelDisplayMode && ctx.panelDisplayMode !== 'panel')
    for (const focusTabElement of [navigationLayerElement, floorTabsElement]) {
      const isTabFocusHidden =
        (isFocusHidden || (!!ctx.followVacuumId && focusTabElement === floorTabsElement)) &&
        !(ctx.isNavigationVisible && focusTabElement === navigationLayerElement)
      focusTabElement.classList.toggle('is-focus-hidden', isTabFocusHidden),
        (focusTabElement.inert = isTabFocusHidden),
        focusTabElement.setAttribute('aria-hidden', String(isTabFocusHidden))
    }
  }
  function exitFollowMode() {
    ctx.hasPendingStageRefresh &&
      ((ctx.hasPendingStageRefresh = false), syncStageVisibility(), renderMarkerPositions(true), syncFocusHidden())
  }
  function syncPanelChrome() {
    syncFocusHidden()
    const panelOpacityPercent = Number.isFinite(ctx.options.popupOpacity)
      ? Math.max(0, Math.min(100, ctx.options.popupOpacity))
      : 74
    lightPanelSection.style.setProperty('--i3d-panel-opacity', String(panelOpacityPercent / 100))
    const focusVignettePercent = Number.isFinite(ctx.options.focusVignetteStrength)
      ? Math.max(0, Math.min(60, ctx.options.focusVignetteStrength))
      : 14
    focusVignetteElement.style.setProperty('--i3d-vignette-opacity', String(focusVignettePercent / 100)),
      (focusVignetteElement.hidden =
        ctx.isAwaitingFloorViewAdjust || ctx.panelDisplayMode === 'edit' || ctx.panelDisplayMode === 'panel'),
      focusVignetteElement.classList.toggle(
        'is-active',
        focusVignettePercent > 0 && !!ctx.focusedItemId && !!ctx.panelDisplayMode && !focusVignetteElement.hidden,
      ),
      (viewHelpElement.hidden =
        !ctx.isAwaitingFloorViewAdjust && ctx.panelDisplayMode !== 'edit' && !(ctx.isEditing && !ctx.panelDisplayMode)),
      (viewHelpElement.textContent =
        ctx.panelDisplayMode === 'edit'
          ? '围绕当前设备旋转 · 右键拖动平移 · 滚轮缩放。调整完成后保存视角。'
          : ctx.isEditing && !ctx.isAwaitingFloorViewAdjust
            ? '拖动空白处旋转 · 右键平移 · 滚轮缩放。临时查看不改变已保存视角。'
            : '拖动旋转 · 右键平移 · 滚轮缩放。调整完成后固定视角。'),
      markerLayerElement.classList.toggle(
        'is-view-editing',
        ctx.isAwaitingFloorViewAdjust || ctx.panelDisplayMode === 'edit',
      ),
      lightPanelSection.classList.toggle('is-preview', ctx.isEditing),
      refreshStageUi(),
      syncStageVisibility()
  }
  function normalizeCameraPose(rawCameraPose: any) {
    if (!rawCameraPose) return rawCameraPose
    if (rawCameraPose.view !== 'top')
      return mountOptions.constrainCameraPose({
        ...rawCameraPose,
        up: [0, 1, 0],
      })
    const poseTargetVector = new three.Vector3(...rawCameraPose.target),
      poseCameraDistance = Math.max(new three.Vector3(...rawCameraPose.position).distanceTo(poseTargetVector), 0.001),
      degToRad = three.MathUtils.degToRad(rawCameraPose.topRotation || 0),
      poseUpVector = new three.Vector3(...(rawCameraPose.up || [Math.sin(degToRad), 0, -Math.cos(degToRad)]))
    return (
      (poseUpVector.y = 0),
      poseUpVector.lengthSq() < 1e-12 && poseUpVector.set(Math.sin(degToRad), 0, -Math.cos(degToRad)),
      mountOptions.constrainCameraPose({
        ...rawCameraPose,
        position: [poseTargetVector.x, poseTargetVector.y + poseCameraDistance, poseTargetVector.z],
        up: poseUpVector.normalize().toArray(),
      })
    )
  }
  function startCameraMotion(
    targetCameraPose: any,
    isFocused: any,
    isImmediateMotion = false,
    doneCallback: any = undefined,
    motionOwner = 'focus',
    floorFrame: any = null,
  ) {
    const normalizedCameraPose =
        motionOwner === 'follow-return' ? targetCameraPose : normalizeCameraPose(targetCameraPose),
      beginCameraMotion = mountOptions.beginCameraMotion(normalizedCameraPose.mode, normalizedCameraPose, motionOwner)
    motionOwner === 'floor' && mountOptions.setFloorSlideCameras?.(beginCameraMotion, normalizedCameraPose)
    const isReducedMotion = isImmediateMotion || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ;(ctx.cameraMotionSnapshot = {
      from: beginCameraMotion,
      to: structuredClone(normalizedCameraPose),
      inset: ctx.focusInset,
      targetInset: isFocused ? computeFocusInset() : 0,
      transition: createDampedCameraMotion(three, beginCameraMotion, normalizedCameraPose, {
        immediate: isReducedMotion,
        owner: motionOwner,
        floorFrame: floorFrame,
      }),
      focused: isFocused,
      owner: motionOwner,
      started: performance.now(),
      elapsed: 0,
      done: doneCallback,
    }),
      (motionOwner !== 'focus' || isFocused) && exitFollowMode(),
      syncAvailability(),
      syncCameraInteraction(),
      advanceCameraMotion(ctx.cameraMotionSnapshot.started),
      ctx.cameraMotionSnapshot && (ctx.cameraMotionSnapshot.firstFrame = true),
      wakeSceneBackground()
  }
  const idleRotationControl = createIdleRotation({
      returnToBase(returnCallback: any) {
        ;(ctx.isCameraRotating = true),
          (ctx.idleRotationCameraPose = structuredClone(
            ctx.pageBehavior.autoRotate.returnToDefault === true
              ? normalizeCameraPose(ctx.options.camera || ctx.activeCameraPose || mountOptions.cameraState())
              : mountOptions.cameraState(true),
          ))
        const hasActiveFocus = !!(ctx.focusedItemId || ctx.panelDisplayMode)
        ;(ctx.focusedItemId = ''),
          (ctx.panelDisplayMode = ''),
          (ctx.idleReturnCamera = null),
          (ctx.hasPendingStageRefresh = false),
          restoreFocusWithin(lightPanelSection),
          lightPanelSection.classList.remove('is-open'),
          lightPanelSection.setAttribute('inert', ''),
          syncPanelChrome(),
          hasActiveFocus &&
            postHostMessage({
              type: 'focus-state',
              active: false,
            }),
          mountOptions.setOrbitPivot(null),
          !ctx.cameraMotionSnapshot &&
          !ctx.focusInset &&
          isSameCameraPose(mountOptions.cameraState(), ctx.idleRotationCameraPose)
            ? returnCallback()
            : startCameraMotion(ctx.idleRotationCameraPose, false, false, returnCallback, 'idle')
      },
      start() {
        ;(ctx.isIdleRotationRunning = true),
          mountOptions.beginCameraMotion(ctx.idleRotationCameraPose.mode),
          syncCameraInteraction()
      },
      rotate(rotationDelta: any) {
        mountOptions.applyCameraPose(mountOptions.orbitCameraPose(ctx.idleRotationCameraPose, rotationDelta))
      },
      stop() {
        const isIdleMotionOwned = ctx.cameraMotionSnapshot?.owner === 'idle',
          isIdleRotationStopping = ctx.isIdleRotationRunning
        ;(ctx.isIdleRotationRunning = false),
          (ctx.isCameraRotating = false),
          (ctx.isIdleIconHidden = false),
          (ctx.idleIconDelayUntilMs = 0),
          (ctx.cameraQuaternionKey = mountOptions.camera.quaternion?.toArray?.().join(',') || ''),
          syncStageVisibility(),
          isIdleMotionOwned && (ctx.cameraMotionSnapshot = null),
          (isIdleMotionOwned || isIdleRotationStopping) && mountOptions.endCameraMotion(),
          syncCameraInteraction()
      },
    }),
    idleIconVisibilityControl = createIdleIconVisibility({
      onChange(isIconVisible) {
        ;(ctx.isUserActive = isIconVisible), syncStageVisibility()
      },
    }),
    idleFocusExitControl = createIdleFocusExit({
      onExit: () => exitFocusMode(),
    })
  function configureIdleBehaviors() {
    ;(ctx.pageBehavior = resolvePageBehavior(ctx.options, ctx.activeModule)),
      idleRotationControl.configure(ctx.pageBehavior.autoRotate),
      idleIconVisibilityControl.configure(ctx.pageBehavior.idleHideIcons),
      idleFocusExitControl.configure(ctx.pageBehavior.idleExitFocus),
      syncCameraInteraction(),
      ctx.pageBehavior.hideIconsWhileRotating || ((ctx.isIdleIconHidden = false), (ctx.idleIconDelayUntilMs = 0))
  }
  function syncAvailability() {
    const isIdleRotationAvailable =
      ctx.isStagePresented &&
      ctx.isStageVisible &&
      ctx.isControlReady &&
      !ctx.isEditing &&
      !ctx.isAwaitingFloorViewAdjust &&
      !ctx.isRangeEditorOpen &&
      !document.hidden &&
      !ctx.isControlBusy
    isIdleRotationAvailable || clearActivityState(),
      idleRotationControl.setAvailable(
        isIdleRotationAvailable &&
          !ctx.followVacuumId &&
          !ctx.focusedItemId &&
          !ctx.panelDisplayMode &&
          !(ctx.cameraMotionSnapshot && ctx.cameraMotionSnapshot.owner !== 'idle'),
      ),
      idleFocusExitControl.setAvailable(
        isIdleRotationAvailable &&
          !!ctx.focusedItemId &&
          ['runtime', 'panel'].includes(ctx.panelDisplayMode) &&
          !ctx.cameraMotionSnapshot,
      ),
      idleIconVisibilityControl.setAvailable(isIdleRotationAvailable)
    const isFrameLoopAvailable =
      !ctx.isControlBusy && !document.hidden && (!ctx.hasPresentedOnce || ctx.isPresentedVisible)
    isFrameLoopAvailable || categoryTransitionDiagnostics.cancel(),
      ctx.sceneBackground?.setAvailable(isFrameLoopAvailable),
      screenOutlines.setAvailable(isFrameLoopAvailable),
      editorSelectionOutlines.setAvailable(isFrameLoopAvailable),
      document.body?.classList.toggle('is-render-suspended', !isFrameLoopAvailable),
      (document.hidden || !ctx.isPresentedVisible) && sceneBackgroundController.suspend(),
      wakeSceneBackground()
  }
  function syncIdleHold() {
    const isIdleHeld = ctx.isPointerHeld || set.size > 0 || lightSyncKeySet.size > 0
    idleRotationControl.hold(isIdleHeld),
      idleIconVisibilityControl.hold(isIdleHeld),
      idleFocusExitControl.hold(isIdleHeld),
      wakeSceneBackground()
  }
  function handleActivityInput(inputEvent: any) {
    ctx.followVacuumId && inputEvent.key === 'Escape' && stopVacuumFollow(),
      (ctx.furthestFloorOrder = performance.now()),
      (ctx.hasIdleIconActivity = false),
      syncStageVisibility(),
      inputEvent.type === 'pointerdown' && set.add(inputEvent.pointerId),
      (inputEvent.type === 'pointerup' || inputEvent.type === 'pointercancel') && set.delete(inputEvent.pointerId),
      inputEvent.type === 'keydown' && lightSyncKeySet.add(inputEvent.code || inputEvent.key),
      inputEvent.type === 'keyup' && lightSyncKeySet.delete(inputEvent.code || inputEvent.key),
      syncIdleHold()
  }
  const activityEventNames = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel', 'keydown', 'keyup']
  for (const activityEventName of activityEventNames)
    window.addEventListener(activityEventName, handleActivityInput, {
      capture: true,
      passive: true,
    })
  function clearActivityState() {
    set.clear(), lightSyncKeySet.clear(), (ctx.isPointerHeld = false), syncIdleHold()
  }
  window.addEventListener('blur', clearActivityState)
  function handleVisibilityChange() {
    document.hidden &&
      ctx.focusExitPointer &&
      releaseFocusExit({
        pointerId: ctx.focusExitPointer.pointerId,
      }),
      syncAvailability()
  }
  document.addEventListener && document.addEventListener('visibilitychange', handleVisibilityChange)
  restoreViewButton.addEventListener('click', () => {
    ctx.panelDisplayMode || ctx.idleReturnCamera || ctx.cameraMotionSnapshot
      ? exitFocusMode()
      : mountOptions.restoreCamera(normalizeCameraPose(ctx.options.camera || ctx.activeCameraPose))
  }),
    powerButton.addEventListener('click', () => {
      const clickedLightItem = getFocusedEntry()
      clickedLightItem && sendLightCommand('power', !readLightState(clickedLightItem.entityId).on)
    })
  function stageLightingDeps() {
    return {
      powerButton,
      getFocusedEntry,
      get isEditing() {
        return ctx.isEditing
      },
      get isControlBusy() {
        return ctx.isControlBusy
      },
      resolveLightState,
      vector,
      applyLightStates,
      get enqueueControlCommand() {
        return enqueueControlCommand
      },
      controlErrorElement,
      get syncMarkers() {
        return syncMarkers
      },
      get updateDevicePanel() {
        return updateDevicePanel
      },
      get combinationPanel() {
        return lightCombinationPanel
      },
    }
  }

  function updateLampButton(mountOptionsLightState: any) {
    return updateLampButtonCore(stageLightingDeps(), mountOptionsLightState)
  }
  function sendLightCommand(serviceName: any, serviceValue: any, commandTargetItem = getFocusedEntry()) {
    return sendLightCommandCore(stageLightingDeps(), serviceName, serviceValue, commandTargetItem)
  }
  function dispatchControlCommand(controlCommand: any, previewToken: any) {
    const requestId = String(++ctx.num),
      commandEntityId = controlCommand.entityId
    vector.retain(commandEntityId, previewToken)
    const commandTimeoutHandle = setTimeout(
      () => settleControlCommand(requestId, '请求超时，请检查设备状态。', true),
      interaction3dControlTimeout(controlCommand) + 2000,
    )
    lightGroupByKey.set(requestId, {
      entityId: commandEntityId,
      command: controlCommand,
      previewToken: previewToken,
      timeout: commandTimeoutHandle,
      next: null as any,
    }),
      postHostMessage({
        type: 'control',
        requestId: requestId,
        command: controlCommand,
      })
  }
  function enqueueControlCommand(nextCommand: any, nextPreviewToken: any) {
    const existingCommandEntry = [...lightGroupByKey.values()].find(
      (matchedEntry) => matchedEntry.entityId === nextCommand.entityId,
    )
    if (!existingCommandEntry) return dispatchControlCommand(nextCommand, nextPreviewToken)
    const command = existingCommandEntry.next?.command || existingCommandEntry.command
    if (command.service === 'turn_on' && nextCommand.service === 'turn_on') {
      const retainedCommandFields = {
        ...command.data,
      }
      ;('brightness' in nextCommand.data || 'brightness_pct' in nextCommand.data) &&
        (delete retainedCommandFields.brightness, delete retainedCommandFields.brightness_pct),
        ['hs_color', 'rgb_color', 'color_temp_kelvin', 'white'].some(
          (colorFieldName) => colorFieldName in nextCommand.data,
        ) &&
          (delete retainedCommandFields.hs_color,
          delete retainedCommandFields.rgb_color,
          delete retainedCommandFields.color_temp_kelvin,
          delete retainedCommandFields.white),
        (nextCommand = {
          ...nextCommand,
          data: {
            ...retainedCommandFields,
            ...nextCommand.data,
          },
        })
    }
    ;(existingCommandEntry.next = {
      command: nextCommand,
      previewToken: nextPreviewToken,
    }),
      vector.hold(nextCommand.entityId, nextPreviewToken)
  }
  /** 连接未就绪时拒绝控制：写屏上提示并返回 Error；与「设备不可控」分开（前者是网络状态）。 */
  function refuseDisconnectedControl() {
    const message = controlErrorText({ controlsAvailable: false })
    controlErrorElement.textContent = message
    return new Error(message)
  }
  function settleControlCommand(settledRequestId: any, errorMessage = '', isTimedOut = false) {
    const settledEntry = lightGroupByKey.get(settledRequestId)
    if (!settledEntry) return
    clearTimeout(settledEntry.timeout), lightGroupByKey.delete(settledRequestId)
    const next = settledEntry.next,
      available =
        next &&
        !errorMessage &&
        !isTimedOut &&
        !ctx.isControlBusy &&
        !ctx.isEditing &&
        ctx.isControlReady &&
        ctx.activeModule === 'light' &&
        ctx.selectedFloorId !== 'all' &&
        (ctx.options.lights || []).some(
          (boundLightItem: any) =>
            matchesSelectedFloor(boundLightItem) && boundLightItem.entityId === settledEntry.entityId,
        ) &&
        resolveDeviceState(settledEntry.entityId).available
    errorMessage
      ? vector.reject(settledEntry.entityId, settledEntry.previewToken)
      : vector.acknowledge(settledEntry.entityId, settledEntry.previewToken),
      available
        ? dispatchControlCommand(next.command, next.previewToken)
        : next && vector.reject(settledEntry.entityId, next.previewToken),
      getFocusedEntry()?.entityId === settledEntry.entityId &&
        (controlErrorElement.textContent = available ? '' : errorMessage)
    const combinationFeedbackHandled = lightCombinationPanel.feedback(settledEntry.entityId, errorMessage || '')
    combinationFeedbackHandled && updateDevicePanel()
    ctx.isControlBusy || lightCombinationPanel.resume()
    syncMarkers()
  }
  function screenPointToFloor(floorPointerEvent: any, floorMarkerItem: any) {
    const worldPoint = mountOptions.worldPoint(floorMarkerItem.floorId, 0, 0, floorMarkerItem.height)
    if (!worldPoint) return null
    const floorCanvasRect = element.getBoundingClientRect(),
      pointerNdc = scratchPointerNdc.set(
        ((floorPointerEvent.clientX - floorCanvasRect.left) / floorCanvasRect.width) * 2 - 1,
        1 - ((floorPointerEvent.clientY - floorCanvasRect.top) / floorCanvasRect.height) * 2,
      )
    mountOptions.presentationRay
      ? mountOptions.presentationRay(floorMarkerItem.floorId, pointerNdc, scratchRaycaster)
      : scratchRaycaster.setFromCamera(pointerNdc, mountOptions.camera)
    const intersectPlane = scratchRaycaster.ray.intersectPlane(
      new three.Plane(new three.Vector3(0, 1, 0), -worldPoint.y),
      new three.Vector3(),
    )
    if (!intersectPlane) return null
    const sub = mountOptions.worldPoint(floorMarkerItem.floorId, 1, 0, floorMarkerItem.height).sub(worldPoint),
      markerOffset = mountOptions.worldPoint(floorMarkerItem.floorId, 0, 1, floorMarkerItem.height).sub(worldPoint),
      planeOffset = intersectPlane.sub(worldPoint)
    return {
      x: Math.round((planeOffset.dot(sub) / sub.lengthSq()) * 100) / 100,
      y: Math.round((planeOffset.dot(markerOffset) / markerOffset.lengthSq()) * 100) / 100,
    }
  }
  function moveMarkerDrag(dragMovePointerEvent: any) {
    if (
      !ctx.activePointerDrag ||
      ctx.activePointerDrag.pointerId !== dragMovePointerEvent.pointerId ||
      (Math.hypot(
        dragMovePointerEvent.clientX - ctx.activePointerDrag.clientX,
        dragMovePointerEvent.clientY - ctx.activePointerDrag.clientY,
      ) < 4 &&
        !ctx.activePointerDrag.moved)
    )
      return
    const dragMarkerBinding = findBindingById(ctx.activePointerDrag.id)
    if (isFixedPositionAlarm(dragMarkerBinding)) {
      const fixedPercentPoint = screenPointToFixedPercent(dragMovePointerEvent)
      fixedPercentPoint &&
        ((ctx.activePointerDrag.moved = true),
        (ctx.activePointerDrag.point = {
          x: Math.round(clampScreenPercent(fixedPercentPoint.x + ctx.activePointerDrag.offset.x) * 100) / 100,
          y: Math.round(clampScreenPercent(fixedPercentPoint.y + ctx.activePointerDrag.offset.y) * 100) / 100,
        }),
        renderMarkerPositions(true))
      return
    }
    const dragCurrentFloorPoint = screenPointToFloor(dragMovePointerEvent, findBindingById(ctx.activePointerDrag.id))
    dragCurrentFloorPoint &&
      ((ctx.activePointerDrag.moved = true),
      (ctx.activePointerDrag.point = {
        x: Math.round((dragCurrentFloorPoint.x + ctx.activePointerDrag.offset.x) * 100) / 100,
        y: Math.round((dragCurrentFloorPoint.y + ctx.activePointerDrag.offset.y) * 100) / 100,
      }),
      ctx.activeModule === 'light' &&
        Object.assign(findBindingById(ctx.activePointerDrag.id), ctx.activePointerDrag.point),
      renderMarkerPositions(true))
  }
  function cancelMarkerDrag() {
    ctx.activePointerDrag &&
      ctx.activeModule === 'light' &&
      Object.assign(findBindingById(ctx.activePointerDrag.id), ctx.activePointerDrag.original),
      (ctx.activePointerDrag = null),
      syncCameraInteraction(),
      renderMarkerPositions(true)
  }
  const getPointerSlop = (slopPointerEvent: any) => (slopPointerEvent.pointerType === 'touch' ? 8 : 5)
  canvasElement.addEventListener(
    'pointerdown',
    (stageDownEvent: any) => {
      if (
        !(
          stageDownEvent.isPrimary === false ||
          (stageDownEvent.button != null && stageDownEvent.button !== 0) ||
          ctx.isRangeEditorOpen ||
          ctx.followVacuumId ||
          ctx.activePointerDrag ||
          (!ctx.isControlReady && !ctx.isEditing && !ctx.isAwaitingFloorViewAdjust) ||
          ctx.focusedItemId ||
          ctx.panelDisplayMode
        )
      ) {
        if (ctx.cameraMotionSnapshot?.owner === 'floor') {
          if (
            !(ctx.cameraMotionSnapshot.amount >= 0.999) ||
            !ctx.cameraMotionSnapshot.presentationRevealed ||
            !ctx.cameraMotionSnapshot.markersRevealed
          )
            return
          const closingCameraMotion = ctx.cameraMotionSnapshot
          ;(ctx.cameraMotionSnapshot = null),
            mountOptions.advanceFloorTransition?.(1, mountOptions.cameraState()),
            mountOptions.endCameraMotion(),
            closingCameraMotion.done?.(),
            mountOptions.setOrbitPivot(null),
            syncCameraInteraction(),
            syncAvailability(),
            wakeSceneBackground()
          return
        }
        ctx.cameraMotionSnapshot?.owner !== 'focus' ||
          ctx.cameraMotionSnapshot.focused ||
          ((ctx.focusExitPointer = {
            motion: ctx.cameraMotionSnapshot,
            pointerId: stageDownEvent.pointerId,
            x: stageDownEvent.clientX,
            y: stageDownEvent.clientY,
            slop: getPointerSlop(stageDownEvent),
            returnCamera: ctx.idleReturnCamera,
          }),
          uninstallNativeSelectionGuard(),
          (ctx.cameraMotionSnapshot = null),
          mountOptions.endCameraMotion(),
          syncCameraInteraction(),
          wakeSceneBackground())
      }
    },
    {
      capture: true,
    },
  ),
    canvasElement.addEventListener(
      'pointermove',
      (stageMoveEvent: any) => {
        const pendingFocusExitPointer = ctx.focusExitPointer
        !pendingFocusExitPointer ||
          stageMoveEvent.pointerId !== pendingFocusExitPointer.pointerId ||
          Math.hypot(
            stageMoveEvent.clientX - pendingFocusExitPointer.x,
            stageMoveEvent.clientY - pendingFocusExitPointer.y,
          ) < pendingFocusExitPointer.slop ||
          ((ctx.focusExitPointer = null),
          !ctx.cameraMotionSnapshot &&
            !ctx.panelDisplayMode &&
            ctx.idleReturnCamera === pendingFocusExitPointer.returnCamera &&
            ((ctx.idleReturnCamera = null), mountOptions.setOrbitPivot(null), exitFollowMode(), syncAvailability()))
      },
      {
        capture: true,
      },
    )
  const releaseFocusExit = (releasePointerEvent: any) => {
    const releasedFocusExitPointer = ctx.focusExitPointer
    !releasedFocusExitPointer ||
      releasePointerEvent.pointerId !== releasedFocusExitPointer.pointerId ||
      ((ctx.focusExitPointer = null),
      !ctx.cameraMotionSnapshot &&
        !ctx.panelDisplayMode &&
        ctx.idleReturnCamera === releasedFocusExitPointer.returnCamera &&
        startCameraMotion(releasedFocusExitPointer.motion.to, false, false, releasedFocusExitPointer.motion.done))
  }
  const focusExitListeners = createFocusExitListeners({
    releaseFocusExit,
    getFocusExitPointer: () => ctx.focusExitPointer,
    syncCameraInteraction,
    setCameraView: mountOptions.setCameraView,
  })
  canvasElement.addEventListener('pointerup', releaseFocusExit, { capture: true }),
    canvasElement.addEventListener('pointercancel', releaseFocusExit, { capture: true }),
    focusExitListeners.install(),
    // 单层浏览手势：默认关闭，由控件配置 `viewGesturesEnabled` 打开。只在「非编辑态 + 无面板编辑 + 无照射范围编辑 + 非跟随扫地机」时接管指针，其余情况直接不认领（点击 / 长按路径完全不受影响）。
    canvasElement.addEventListener('pointerdown', (gestureStartEvent: any) => {
      ctx.pointerGesture =
        (gestureStartEvent.button == null || gestureStartEvent.button === 0) && gestureStartEvent.isPrimary !== false
          ? {
              x: gestureStartEvent.clientX,
              y: gestureStartEvent.clientY,
              id: gestureStartEvent.pointerId,
              slop: getPointerSlop(gestureStartEvent),
              moved: false,
            }
          : null
    }),
    canvasElement.addEventListener('pointermove', (gestureMoveEvent: any) => {
      ctx.pointerGesture &&
        (gestureMoveEvent.pointerId !== ctx.pointerGesture.id ||
          Math.hypot(
            gestureMoveEvent.clientX - ctx.pointerGesture.x,
            gestureMoveEvent.clientY - ctx.pointerGesture.y,
          ) >= ctx.pointerGesture.slop) &&
        (ctx.pointerGesture.moved = true),
        ctx.pointerGesture?.moved &&
          !ctx.isRangeEditorOpen &&
          sceneBackgroundController.interact(gestureMoveEvent, undefined)
    }),
    canvasElement.addEventListener(
      'wheel',
      (stageWheelEvent: any) => {
        ctx.isRangeEditorOpen || sceneBackgroundController.interact(stageWheelEvent, undefined)
      },
      {
        passive: true,
      },
    ),
    canvasElement.addEventListener('pointercancel', () => {
      ctx.pointerGesture = null
    }),
    canvasElement.addEventListener('pointerup', (stageUpEvent: any) => {
      const isTap =
        ctx.pointerGesture &&
        !ctx.pointerGesture.moved &&
        ctx.pointerGesture.id === stageUpEvent.pointerId &&
        Math.hypot(stageUpEvent.clientX - ctx.pointerGesture.x, stageUpEvent.clientY - ctx.pointerGesture.y) <
          ctx.pointerGesture.slop
      if (((ctx.pointerGesture = null), !isTap || ctx.followVacuumId || ctx.panelDisplayMode === 'edit')) return
      if (ctx.panelDisplayMode && ctx.panelDisplayMode !== 'panel' && !ctx.isEditing) {
        exitFocusMode()
        return
      }
      if (!ctx.isEditing && isOverviewOrAllFloors()) return
      const isScenePickable =
        !ctx.cameraMotionSnapshot ||
        (ctx.cameraMotionSnapshot.owner === 'focus' &&
          !ctx.cameraMotionSnapshot.focused &&
          !ctx.focusedItemId &&
          !ctx.panelDisplayMode)
      if (
        ctx.activeModule === 'security' &&
        !ctx.isEditing &&
        !ctx.isAwaitingFloorViewAdjust &&
        ctx.isControlReady &&
        isScenePickable
      ) {
        const pick = presenceScene.pick(
          stageUpEvent.clientX,
          stageUpEvent.clientY,
          mountOptions.camera,
          canvasElement,
          ctx.options.security?.presenceSensors || [],
          ctx.mediaViewportSize,
        )
        if (pick) {
          focusMarkerById('presence:' + pick)
          return
        }
      }
      if (
        !isOverviewOrAllFloors() &&
        ctx.activeModule !== 'light' &&
        !ctx.isAwaitingFloorViewAdjust &&
        isScenePickable &&
        (ctx.isEditing || ctx.isControlReady)
      ) {
        const pickedEnvironmentModel = mountOptions.pickEnvironmentModel?.(
            stageUpEvent.clientX,
            stageUpEvent.clientY,
            expandGroupMembers(currentModuleBindings()),
            (stageUpEvent.pointerType === 'touch' ? 10 : 5) * Math.min(ctx.value?.x || 1, ctx.value?.y || 1),
          ),
          matchedMarkerItem =
            pickedEnvironmentModel &&
            expandGroupMembers(currentModuleBindings()).find(
              (matchedMarkerFilterItem: any) =>
                matchedMarkerFilterItem.floorId === pickedEnvironmentModel.floorId &&
                matchedMarkerFilterItem.modelId === pickedEnvironmentModel.modelId,
            ),
          pickedMarkerEntry = matchedMarkerItem && findBindingById(matchedMarkerItem.entryId || matchedMarkerItem.id)
        if (pickedMarkerEntry) {
          activateMarker(pickedMarkerEntry.id)
          return
        }
      }
      exitFocusMode()
    }),
    window.addEventListener('keydown', (stageKeydownEvent) => {
      stageKeydownEvent.key === 'Escape' && exitFocusMode()
    })
  // 具名句柄：上面这条是 mountStage 里唯一没有卸载路径的 window 监听。
  const handleStageEscapeKeydown = (keydownEvent: KeyboardEvent) => {
    keydownEvent.key === 'Escape' && exitFocusMode()
  }
  window.addEventListener('keydown', handleStageEscapeKeydown)
  const stageHandlersHost: StageHandlersHost = {
    activateMarker,
    markerHold,
    openMarkerPanel,
    categoryDiagnostics: categoryTransitionDiagnostics,
    markerBindings,
    selectPreviewReference,
    get activeCameraPose() {
      return ctx.activeCameraPose
    },
    set activeCameraPose(value: any) {
      ctx.activeCameraPose = value
    },
    get activeModule() {
      return ctx.activeModule
    },
    set activeModule(value: any) {
      ctx.activeModule = value
    },
    activePointerDrag: ctx.activePointerDrag,
    advanceCameraMotion,
    airerMotion,
    carOpenings,
    carPresence,
    animationFrameRequestId: ctx.animationFrameRequestId,
    applyDefaultCamera,
    applyLightStates,
    get baseStageConfig() {
      return ctx.baseStageConfig
    },
    set baseStageConfig(value: any) {
      ctx.baseStageConfig = value
    },
    beginMarkerDrag,
    brightnessSlider,
    buildFloorCameraConfig,
    buildLockMotionInput,
    buildWindowMotionInput,
    get cachedDocumentFloorId() {
      return ctx.cachedDocumentFloorId
    },
    set cachedDocumentFloorId(value: any) {
      ctx.cachedDocumentFloorId = value
    },
    get cachedDocumentSource() {
      return ctx.cachedDocumentSource
    },
    set cachedDocumentSource(value: any) {
      ctx.cachedDocumentSource = value
    },
    cameraViews,
    get cameraMotionSnapshot() {
      return ctx.cameraMotionSnapshot
    },
    set cameraMotionSnapshot(value: any) {
      ctx.cameraMotionSnapshot = value
    },
    get cameraQuaternionKey() {
      return ctx.cameraQuaternionKey
    },
    set cameraQuaternionKey(value: any) {
      ctx.cameraQuaternionKey = value
    },
    get canEditLightRange() {
      return ctx.canEditLightRange
    },
    set canEditLightRange(value: any) {
      ctx.canEditLightRange = value
    },
    cancelGhostAnimation,
    cancelMarkerDrag,
    canvasElement,
    carCharging,
    carTires,
    climatePanel,
    configureIdleBehaviors,
    get configuredModuleKinds() {
      return ctx.configuredModuleKinds
    },
    set configuredModuleKinds(value: any) {
      ctx.configuredModuleKinds = value
    },
    containerViewportSize: ctx.containerViewportSize,
    controlErrorElement,
    coverControlRequestsByRequestId,
    coverFeedback,
    coverGroupPanel,
    coverPanel,
    currentModuleBindings,
    curtainMotion,
    devicePanel,
    get deviceStates() {
      return ctx.deviceStates
    },
    set deviceStates(value: any) {
      ctx.deviceStates = value
    },
    // HA 显示精度（`number-formats` 通道）；面板/温湿度标签按此格式化数值。
    numberFormats: {} as Record<string, number>,
    // 弹窗目录上下文（`number-formats` 通道）：当前 HA 来源、目录来源与设备名映射。
    get haSource() {
      return trackedHaSource
    },
    set haSource(value: any) {
      typeof value === 'string' && (trackedHaSource = value)
    },
    get haEpoch() {
      return trackedHaEpoch
    },
    set haEpoch(value: any) {
      typeof value === 'number' && Number.isFinite(value) && (trackedHaEpoch = value)
    },
    applyHaSource,
    popupCatalogSource: undefined as string | undefined,
    popupDeviceNames: {} as Record<string, string>,
    linkedDeviceNames: {} as Record<string, string>,
    get statusHistoryStates() {
      return deviceStatusHistoryStates
    },
    set statusHistoryStates(value: any) {
      for (const historyEntityId of Object.keys(deviceStatusHistoryStates))
        delete deviceStatusHistoryStates[historyEntityId]
      Object.assign(deviceStatusHistoryStates, value || {})
    },
    /** 用当前历史快照预热迟滞记忆（在收到历史消息后对每个指示灯设备调一次 reader）。 */
    seedStatusHistory,
    invalidateStatusHistory,
    switchStatusSource,
    observeStatusHistory,
    /** 带迟滞记忆的指示灯判定（舞台侧 reader 实例）。 */
    readDeviceStatus,
    deviceStatusElement,
    dreamTiltFeedback,
    get editingVacuumId() {
      return ctx.editingVacuumId
    },
    set editingVacuumId(value: any) {
      ctx.editingVacuumId = value
    },
    get showAllLabels() {
      return ctx.showAllLabels
    },
    set showAllLabels(value: any) {
      ctx.showAllLabels = value === true
    },
    editorSelectionOutlines,
    element,
    endMarkerDrag,
    entries,
    environmentAirflow,
    deviceMist,
    rangehoodAirflow,
    computerScreens,
    environmentScene,
    exitFocusMode,
    failCoverRequest,
    fanMotion,
    findBindingById,
    stageEntryId,
    focusExitPointer: ctx.focusExitPointer,
    focusMarkerById,
    // 必须走 getter：舞台会在聚焦 / 打开弹窗时改写 `ctx.focusedItemId`，静态快照会让 `focusMarkerById` 之后的校验永远读到初始空值。
    get focusedItemId() {
      return ctx.focusedItemId
    },
    set focusedItemId(value: any) {
      ctx.focusedItemId = value
    },
    followToggleButton,
    followVacuumId: ctx.followVacuumId,
    get furthestFloorOrder() {
      return ctx.furthestFloorOrder
    },
    set furthestFloorOrder(value: any) {
      ctx.furthestFloorOrder = value
    },
    getFocusedEntry,
    get hasAutoSelectedFloors() {
      return ctx.hasAutoSelectedFloors
    },
    set hasAutoSelectedFloors(value: any) {
      ctx.hasAutoSelectedFloors = value
    },
    get hasIdleIconActivity() {
      return ctx.hasIdleIconActivity
    },
    set hasIdleIconActivity(value: any) {
      ctx.hasIdleIconActivity = value
    },
    get hasPresentedOnce() {
      return ctx.hasPresentedOnce
    },
    set hasPresentedOnce(value: any) {
      ctx.hasPresentedOnce = value
    },
    hasStageRect,
    idleFocusExitControl,
    get idleIconDelayUntilMs() {
      return ctx.idleIconDelayUntilMs
    },
    set idleIconDelayUntilMs(value: any) {
      ctx.idleIconDelayUntilMs = value
    },
    idleIconVisibilityControl,
    idleReturnCamera: ctx.idleReturnCamera,
    idleRotationControl,
    get isAwaitingFloorViewAdjust() {
      return ctx.isAwaitingFloorViewAdjust
    },
    set isAwaitingFloorViewAdjust(value: any) {
      ctx.isAwaitingFloorViewAdjust = value
    },
    isCameraMoving: ctx.isCameraMoving,
    isControlBusy: ctx.isControlBusy,
    get isControlReady() {
      return ctx.isControlReady
    },
    set isControlReady(value: any) {
      ctx.isControlReady = value
    },
    get isEditing() {
      return ctx.isEditing
    },
    set isEditing(value: any) {
      ctx.isEditing = value
    },
    get isIdleIconHidden() {
      return ctx.isIdleIconHidden
    },
    set isIdleIconHidden(value: any) {
      ctx.isIdleIconHidden = value
    },
    isIdleRotationRunning: ctx.isIdleRotationRunning,
    isLockLabelShown,
    get isNavigationVisible() {
      return ctx.isNavigationVisible
    },
    set isNavigationVisible(value: any) {
      ctx.isNavigationVisible = value
    },
    get isPointerHeld() {
      return ctx.isPointerHeld
    },
    set isPointerHeld(value: any) {
      ctx.isPointerHeld = value
    },
    get isPresenceEditing() {
      return ctx.isPresenceEditing
    },
    set isPresenceEditing(value: any) {
      ctx.isPresenceEditing = value
    },
    get isPresencePressed() {
      return ctx.isPresencePressed
    },
    set isPresencePressed(value: any) {
      ctx.isPresencePressed = value
    },
    get isPresentedVisible() {
      return ctx.isPresentedVisible
    },
    set isPresentedVisible(value: any) {
      ctx.isPresentedVisible = value
    },
    get isRangeEditorOnly() {
      return ctx.isRangeEditorOnly
    },
    set isRangeEditorOnly(value: any) {
      ctx.isRangeEditorOnly = value
    },
    isRangeEditorOpen: ctx.isRangeEditorOpen,
    get isRangeEditorSuppressingClose() {
      return ctx.isRangeEditorSuppressingClose
    },
    set isRangeEditorSuppressingClose(value: any) {
      ctx.isRangeEditorSuppressingClose = value
    },
    get isStagePresented() {
      return ctx.isStagePresented
    },
    set isStagePresented(value: any) {
      ctx.isStagePresented = value
    },
    get isStageVisible() {
      return ctx.isStageVisible
    },
    set isStageVisible(value: any) {
      ctx.isStageVisible = value
    },
    get lastIdleFloorId() {
      return ctx.lastIdleFloorId
    },
    set lastIdleFloorId(value: any) {
      ctx.lastIdleFloorId = value
    },
    get lastIdleFrameMs() {
      return ctx.lastIdleFrameMs
    },
    set lastIdleFrameMs(value: any) {
      ctx.lastIdleFrameMs = value
    },
    lastInteractionMs: ctx.lastInteractionMs,
    get lastQuaternionMs() {
      return ctx.lastQuaternionMs
    },
    set lastQuaternionMs(value: any) {
      ctx.lastQuaternionMs = value
    },
    get lastRenderSignature() {
      return ctx.lastRenderSignature
    },
    set lastRenderSignature(value: any) {
      ctx.lastRenderSignature = value
    },
    layoutPresenceHitBoxes,
    lightColorPicker,
    combinationPanel: lightCombinationPanel,
    lightControlsElement,
    get lightEditPreview() {
      return ctx.lightEditPreview
    },
    set lightEditPreview(value: any) {
      ctx.lightEditPreview = value
    },
    lightGroupByKey,
    lightModeMenu,
    lightPanelHeader,
    lightPanelSection,
    lightPresetRecords,
    lightPresetsElement,
    lightTitleElement,
    list: ctx.list,
    lockMotion,
    lockPanel,
    map,
    markerLayerElement,
    windowMotion,
    windowOpeners,
    windowOpenerPreviews,
    matchesSelectedFloor,
    mediaControlRequestsByRequestId,
    get mediaViewportSize() {
      return ctx.mediaViewportSize
    },
    set mediaViewportSize(value: any) {
      ctx.mediaViewportSize = value
    },
    moduleEmptyElement,
    mountOptions,
    moveMarkerDrag,
    nasPanel,
    nasStatus,
    projectorStatus,
    speakerStatusByModelType,
    get navigationEditing() {
      return ctx.navigationEditing
    },
    set navigationEditing(value: any) {
      ctx.navigationEditing = value
    },
    get popupEditing() {
      return ctx.popupEditing
    },
    set popupEditing(value: any) {
      ctx.popupEditing = value
    },
    nextCoverFeedbackDelay,
    noopStageCallback,
    normalizeCameraPose,
    openRangeEditor,
    get options() {
      return ctx.options
    },
    set options(value: any) {
      ctx.options = value
    },
    outgoingGhostAnimation: ctx.outgoingGhostAnimation,
    pageBehavior: ctx.pageBehavior,
    get panelDisplayMode() {
      return ctx.panelDisplayMode
    },
    set panelDisplayMode(value: any) {
      ctx.panelDisplayMode = value
    },
    pendingControlRequestsByRequestId,
    get pendingEditorAction() {
      return ctx.pendingEditorAction
    },
    set pendingEditorAction(value: any) {
      ctx.pendingEditorAction = value
    },
    get pendingFloorId() {
      return ctx.pendingFloorId
    },
    set pendingFloorId(value: any) {
      ctx.pendingFloorId = value
    },
    get pendingModule() {
      return ctx.pendingModule
    },
    set pendingModule(value: any) {
      ctx.pendingModule = value
    },
    powerButton,
    presenceScene,
    presenceWaves,
    pruneTiltPreviews,
    rangeEditorHandle: ctx.rangeEditorHandle,
    readCoverFeedback,
    readLightState,
    rebuildCurtainMotion,
    refreshStageUi,
    releaseFocusExit,
    resolveDeviceState,
    resolveLightState,
    restoreFocusWithin,
    revealFollowCamera,
    get sceneBackground() {
      return ctx.sceneBackground
    },
    set sceneBackground(value: any) {
      ctx.sceneBackground = value
    },
    sceneBackgroundController,
    sceneCacheByKey,
    scratchQuaternion,
    scratchVector,
    screenOutlines,
    securityAlarmOverlay,
    get selectedFloorId() {
      return ctx.selectedFloorId
    },
    set selectedFloorId(value: any) {
      ctx.selectedFloorId = value
    },
    get selectedLockEntry() {
      return ctx.selectedLockEntry
    },
    set selectedLockEntry(value: any) {
      ctx.selectedLockEntry = value
    },
    get selectedSecurityKind() {
      return ctx.selectedSecurityKind
    },
    set selectedSecurityKind(value: any) {
      ctx.selectedSecurityKind = value
    },
    set,
    settleClimateRequest,
    settleControlCommand,
    settleMediaRequest,
    speakerPanel,
    speakerRings,
    stageModelIndex,
    startCameraMotion,
    get startupProgress() {
      return ctx.startupProgress
    },
    set startupProgress(value: any) {
      ctx.startupProgress = value
    },
    stateUpdatePlanner,
    stopVacuumFollow,
    syncAirConditionerHistory,
    syncAvailability,
    syncCameraInteraction,
    syncCameraOverlay,
    syncCoverIconStates,
    syncEnvironmentLayers,
    syncIdleHold,
    syncLayoutMetrics,
    syncNasOverlay,
    syncPanelChrome,
    syncPresenceScene,
    syncStageVisibility,
    syncVacuumMap,
    syncVacuumMotion,
    televisionPanel,
    temperatureSlider,
    get text() {
      return ctx.text
    },
    set text(value: any) {
      ctx.text = value
    },
    toolbarElement,
    transformFloorCamera,
    updateLampButton,
    updateVacuumHaSession,
    vacuumMaps,
    vacuumMotion,
    vacuumOverlayByKey,
    vacuumWorkingLayerElement,
    vector,
    wakeSceneBackground,
    waterHeaterStatusByModelType,
  }
  const renderDevicePanel = createUpdateDevicePanel(stageHandlersHost)
  const updateDevicePanel = () => (renderDevicePanel(), syncPanelFit(stageHandlersHost))
  stageHandlersHost.updateDevicePanel = updateDevicePanel
  const renderMarkerPositionsCore = createRenderMarkerPositions(stageHandlersHost)
  /** 包一层：切楼层 / 场景刷新后地面范围会变，这里顺手把投影补发一次。 */
  const renderMarkerPositions = (isForced = false) => {
    weatherGround.sync()
    return renderMarkerPositionsCore(isForced)
  }
  stageHandlersHost.renderMarkerPositions = renderMarkerPositions
  const pickMarkerAtPoint = createPickMarkerAtPoint(stageHandlersHost)
  stageHandlersHost.pickMarkerAtPoint = pickMarkerAtPoint
  const syncMarkers = createSyncMarkers(stageHandlersHost)
  stageHandlersHost.syncMarkers = syncMarkers
  const handleHostMessage = createHandleHostMessage(stageHandlersHost)
  stageHandlersHost.handleHostMessage = handleHostMessage
  const renderStageFrame = createRunFrame(stageHandlersHost)
  stageHandlersHost.runFrame = renderStageFrame

  window.addEventListener('message', handleHostMessage)
  const controls = mountOptions.controls,
    cameraChangeUnsubscribe = mountOptions.onCameraChange?.(() => {
      const cameraChanged = screenOutlines.cameraChanged()
      // 地面四边形跟相机走，否则水花会飘离地板
      weatherGround.sync(),
        renderMarkerPositions(),
        layoutPresenceHitBoxes(),
        (cameraChanged || ctx.pageBehavior.hideIconsWhileRotating === true) && wakeSceneBackground()
    })
  cameraChangeUnsubscribe || controls.addEventListener('change', renderMarkerPositions)
  viewGestureHandle = installStageViewGestures({
    surface: canvasElement,
    controls: controls as unknown as {
      position: { x: number; y: number; z: number }
      target: { x: number; y: number; z: number }
    },
    // 配置键 `viewGesturesEnabled`：`=== true` 才开启（缺省关闭，保持旧行为）。
    canStart: () =>
      ctx.baseStageConfig?.viewGesturesEnabled === true &&
      !ctx.isEditing &&
      !ctx.panelDisplayMode &&
      !ctx.isRangeEditorOpen &&
      !ctx.isAwaitingFloorViewAdjust &&
      !ctx.followVacuumId,
    clearPointerTap: () => {
      ctx.pointerGesture = null
    },
    onCameraChanged: () => renderMarkerPositions(),
    requestRender: () => mountOptions.requestRender?.(),
  })
  const uninstallNativeSelectionGuard = installNativeSelectionGuard(element)
  const resizeObserver = new ResizeObserver((entries) => {
    for (const resizeEntry of entries) {
      if (resizeEntry.target === floorTabsElement) invalidateFloorTabsMeasure(floorTabsElement)
    }
    weatherGround.sync()
    syncLayoutMetrics()
  })
  resizeObserver.observe(element),
    resizeObserver.observe(lightPanelSection),
    resizeObserver.observe(navigationLayerElement),
    resizeObserver.observe(floorTabsElement)
  const sceneSync = mountOptions.readSceneUpdate
    ? startSceneSync({
        eligible: () =>
          !ctx.isControlBusy &&
          ctx.isStagePresented &&
          ctx.isStageVisible &&
          !document.hidden &&
          !ctx.isEditing &&
          !ctx.isAwaitingFloorViewAdjust &&
          !ctx.isNavigationVisible &&
          !ctx.panelDisplayMode &&
          !ctx.followVacuumId &&
          !ctx.cameraMotionSnapshot &&
          !ctx.activePointerDrag &&
          !ctx.isRangeEditorOpen &&
          !ctx.isCameraMoving &&
          !lightGroupByKey.size &&
          !pendingControlRequestsByRequestId.size &&
          !coverControlRequestsByRequestId.size &&
          !mediaControlRequestsByRequestId.size &&
          !curtainMotion.isMoving() &&
          nextCoverFeedbackDelay() === Infinity &&
          !ctx.isPointerHeld &&
          !set.size &&
          !lightSyncKeySet.size &&
          performance.now() - ctx.furthestFloorOrder > 1200,
        read: (sceneReadRequest: any) => mountOptions.readSceneUpdate(sceneReadRequest),
        apply: adoptSceneUpdate,
      })
    : () => {}
  ;(ctx.sceneBackground = mountOptions.createFrameLoop({
    // 舞台帧循环按推进间隔对齐截止时间，短帧不再被 setTimeout 抖动顶到下一帧。
    alignDeadlines: true,
    step: (frameStepTimestamp: any) =>
      mountOptions.profileFrameWork
        ? mountOptions.profileFrameWork('stage-updates', () => renderStageFrame(frameStepTimestamp))
        : renderStageFrame(frameStepTimestamp),
  })),
    // 共享 IntersectionObserver：舞台离屏时给根节点挂 `data-hos-offscreen`，CSS 暂停子树内无限动画。
    (() => {
      if (typeof IntersectionObserver !== 'function') return
      const offscreenObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const targetElement = entry.target as HTMLElement
            if (entry.isIntersecting) targetElement.removeAttribute('data-hos-offscreen')
            else targetElement.setAttribute('data-hos-offscreen', '1')
          }
        },
        { threshold: 0 },
      )
      offscreenObserver.observe(element)
      if (markerLayerElement instanceof Element) offscreenObserver.observe(markerLayerElement)
      stageOffscreenObserver = offscreenObserver
    })(),
    syncAvailability()
  let stageDisposed = false
  const disposeStageResources = () => {
    if (stageDisposed) return
    stageDisposed = true
    stageLifecycleDisposed = true
    historyScopeAbortController?.abort()
    historyScopeAbortController = null
    stageOffscreenObserver?.disconnect()
    stageOffscreenObserver = null
    releaseCategoryDiagnostics(),
      stateUpdatePlanner.invalidate(),
      stageModelIndex.invalidate(),
      animationVisibility.invalidate(),
      lockMotion.dispose(),
      mountOptions.setLockMoving?.(false),
      windowMotion.dispose(),
      mountOptions.setWindowMoving?.(false),
      lockPanel.dispose(),
      securityAlarmOverlay.dispose(),
      sceneBackgroundController.dispose(),
      mountOptions.setBackgroundTheme?.(null),
      ctx.moduleTabsAnimation?.cancel(),
      (ctx.moduleTabsAnimation = null),
      cancelGhostAnimation(),
      document.removeEventListener('visibilitychange', syncVacuumMap),
      window.removeEventListener('message', handleHostMessage),
      vacuumMaps.dispose(),
      vacuumMotion.dispose(),
      roborockPoller.dispose(),
      presenceScene.dispose(),
      presenceWaves.dispose(),
      ctx.followVacuumId && stopVacuumFollow(false)
    for (const roomTimeoutHandleRef of vacuumOverlayByKey.values()) clearTimeout(roomTimeoutHandleRef)
    vacuumOverlayByKey.clear(),
      (ctx.canEditLightRange = false),
      ctx.rangeEditorHandle?.dispose(),
      mountOptions.setCurtainSync?.(null),
      mountOptions.setTelevisionSync?.(null),
      mountOptions.setStartupDeviceSync?.(null),
      coverPanel.dispose(),
      coverGroupPanel.dispose(),
      curtainMotion.dispose(),
      coverFeedback.clear(),
      dreamTiltFeedback.clear(),
      tiltPreviewByCoverKey.clear()
    for (const pendingControlRequestId of mediaControlRequestsByRequestId.keys())
      settleMediaRequest(pendingControlRequestId, '页面已关闭。')
    for (const pendingSceneRequestId of coverControlRequestsByRequestId.keys())
      failCoverRequest(pendingSceneRequestId, '页面已关闭。')
    // P5：子系统 dispose 走可门禁小块（完整 mountStage 拆分另开，避免本轮 mega-split）
    runStageDisposeSteps([
      { label: 'viewGestures', run: () => viewGestureHandle?.dispose() },
      { label: 'popupDrag', run: () => popupDragController.dispose() },
      { label: 'markerHold', run: () => markerHold.dispose() },
      { label: 'lightModeMenu', run: () => lightModeMenu.dispose() },
      { label: 'lightColorPicker', run: () => lightColorPicker.dispose() },
      { label: 'lightCombinationPanel', run: () => lightCombinationPanel.dispose() },
      { label: 'lightStateCache', run: () => lightStateCache.flush() },
      { label: 'sceneSync', run: () => sceneSync() },
      { label: 'weatherGround', run: () => weatherGround.dispose() },
      { label: 'screenOutlines', run: () => screenOutlines.dispose() },
      { label: 'editorSelectionOutlines', run: () => editorSelectionOutlines.dispose() },
      { label: 'editorSelectionElement', run: () => editorSelectionElement.remove() },
      { label: 'nasPanel', run: () => nasPanel.dispose() },
      { label: 'nasStatus', run: () => nasStatus.dispose() },
      { label: 'projectorStatus', run: () => projectorStatus.dispose() },
      {
        label: 'statusTickers',
        run: () => {
          for (const disposedTicker of [
            ...Object.values(speakerStatusByModelType),
            ...Object.values(waterHeaterStatusByModelType),
            ...Object.values(entries),
          ])
            disposedTicker.dispose()
        },
      },
      { label: 'devicePanel', run: () => devicePanel.dispose() },
      { label: 'cameraStatus', run: () => cameraStatus.dispose() },
      { label: 'cameraViews', run: () => cameraViews.dispose() },
      { label: 'speakerPanel', run: () => speakerPanel.dispose() },
      { label: 'speakerRings', run: () => speakerRings.dispose() },
      { label: 'fanMotion', run: () => fanMotion.dispose() },
      { label: 'airerMotion', run: () => airerMotion.dispose() },
      { label: 'carPresence', run: () => carPresence.dispose() },
      { label: 'carOpenings', run: () => carOpenings.dispose() },
      { label: 'televisionPanel', run: () => televisionPanel.dispose() },
      { label: 'televisionScreens', run: () => televisionScreens.dispose() },
      { label: 'environmentAirflow', run: () => environmentAirflow.dispose() },
      { label: 'deviceMist', run: () => deviceMist.dispose() },
      { label: 'rangehoodAirflow', run: () => rangehoodAirflow.dispose() },
      { label: 'computerScreens', run: () => computerScreens.dispose() },
      { label: 'environmentScene', run: () => environmentScene.dispose() },
      { label: 'startupEffects', run: () => startupEffectsUnsubscribe?.() },
      { label: 'carCharging', run: () => carCharging.dispose() },
      { label: 'carTires', run: () => carTires.dispose() },
      { label: 'climatePanel', run: () => climatePanel.dispose() },
    ])
    for (const pendingSyncRequestId of pendingControlRequestsByRequestId.keys())
      settleClimateRequest(pendingSyncRequestId, '页面已关闭。')
    mountOptions.finishFloorTransition?.(),
      (ctx.isControlBusy = true),
      idleRotationControl.dispose(),
      idleIconVisibilityControl.dispose(),
      idleFocusExitControl.dispose(),
      (ctx.cameraMotionSnapshot = null),
      postHostMessage({
        type: 'focus-state',
        active: false,
      })
    for (const activityEventNameRef of activityEventNames)
      window.removeEventListener(activityEventNameRef, handleActivityInput, true)
    window.removeEventListener('blur', clearActivityState),
      window.removeEventListener('keydown', handleStageEscapeKeydown),
      focusExitListeners.uninstall(),
      document.removeEventListener?.('visibilitychange', handleVisibilityChange),
      ctx.sceneBackground.dispose(),
      cameraChangeUnsubscribe?.(),
      cameraChangeUnsubscribe || controls.removeEventListener('change', renderMarkerPositions),
      resizeObserver.disconnect(),
      lightGroupByKey.forEach((pendingCommandEntry) => clearTimeout(pendingCommandEntry.timeout)),
      lightGroupByKey.clear()
    try {
      mountOptions.dispose?.()
    } catch {
      /* 渲染循环可能已释放 */
    }
    try {
      mountOptions.disposeRenderer?.()
    } catch {
      /* 渲染器可能已释放或上下文已丢失 */
    }
  }
  stageHandlersHost.disposeStageResources = disposeStageResources
  onPermanentPageHide(window, disposeStageResources)
  postHostMessage({
    type: 'ready',
    statePatches: true,
    metadata: buildMetadata(mountOptions, transformFloorCamera, ctx.options.floorSelection),
  })
}
