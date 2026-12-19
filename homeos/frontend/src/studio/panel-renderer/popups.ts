import { createCameraAudio, mountCameraAudioButton } from '@/studio/shared/camera'
import type { CameraAudioHandle } from '@/studio/shared/camera'
import { mountCameraMedia } from '@/studio/panel-renderer/registry/camera-media'
import { createMediaPlaybackActions, mediaServiceAvailable, revisionedMediaArtwork } from './media-playback'
import { domElement } from '@/studio/shared/util/dom'
import {
  COVER_CLOSED_POSITION_EPSILON,
  compactTargetOccupancy,
  componentDialogTitle,
  createAirerVisual,
  createSwitchVisual,
  defaultTargetOccupancy,
  entityStateText,
  popupModuleDialogTitle,
  runtimeDialogLayout,
  runtimeDialogViewport,
  weatherCalendarDialogSizing,
  entityStateOrUnknown,
  unwrappedEntityState,
} from './renderer-primitives'
import { ClimateVisualSyncPayload, ComponentControllerElement, ComponentPayload } from './renderer-types'
import { PanelRenderer } from './renderer'
import {
  airerPositionCalibration,
  airerVisualDrop,
  coverComponentIsAirer,
  coverMotorIsReversedForComponent,
  coverPresentationState,
  dreamCurtainStatusFromRetraction,
  dreamCurtainStatusText,
  dreamCurtainToggleService,
  physicalCoverState,
  relatedAirerCurrentPositionSensor,
  relatedAirerLightEntity,
  relatedAirerMotorActionEntities,
  relatedAirerMotorSpeedSensor,
  relatedAirerPositionNumberEntity,
  relatedDeviceDomainEntity,
} from './controls/cover-runtime'
import { paintCoverSlats } from '@/studio/runtime/cover/cover-position-controls'
import { applyXiaomiDeviceProfile } from '../platform/entity-role-profiles'
import {
  bathHeaterModeUsesAirflow,
  climateIsPoweredOn,
  climateModeLabel,
  climatePowerCommand,
  entityMetadataIsAvailable,
  lightColorRgb,
  lightSupportsColor,
  resolveClimateDeviceType,
} from '@/studio/shared/device'
import { formatLineChartValue } from '@/studio/panel-renderer/controls/line-chart-runtime'
import { renderLineChartDetails } from '@/studio/panel-renderer/registry/line-chart-details'
import {
  playFixedDeviceDropEntrance,
  playMediaSpeakerEntrance,
  playStableRuntimeDialogEntrance,
  runtimeDialogUsesStableMotion,
} from './dialog-motion'
import { popupLayoutMetrics as popupLayoutMetricsImpl } from '../shared/popup-layout'
import { syncHtmlRangeProgress } from '../shared/util/range-progress'
import { syncedLineChartProperties } from './document'
import { createUiIconSlot } from '../shared/ui'
import { shellOpenMediaPlayer } from '@/studio/platform/shell-chrome'
import { createSceneActionRequests } from './scene-mode'
import { componentCalendarEnabled } from '../shared/action-rules'
import { WEATHER_CALENDAR_LANDSCAPE } from '../shared/runtime-dialog-layout'
import { createTimeCalendar } from './controls/time-calendar'
import { createScenePopupView } from './scene-popup'
import { SCENE_POPUP_LAYOUT, scenePopupEnabled, scenePopupItems, scenePopupTitle } from './scene-popup-model'
import { createWeatherForecast, requestWeatherForecast, weatherSceneStyle } from './weather-forecast'
import {
  AIR_QUALITY_ACCENTS,
  AIR_QUALITY_GAUGE_PROGRESS,
  resolveAirQualityDisplay,
} from '../shared/air-purifier-quality'
import { electricBedAngleCssValue, formatElectricBedAngle } from '../shared/electric-bed-angle'

/** 组合弹窗摄像头模块的声音开关。 */

interface PopupCameraAudioOptions {
  /** 视频挂载容器：用来判断弹窗是否还活着。 */
  stage: HTMLElement
  /** 声音按钮的宿主（模块标题行）。 */
  heading: HTMLElement
  /** 状态文案元素：开启失败时给出中文提示。 */
  status: HTMLElement
  /** 弹窗级清理回调收集器。 */
  cleanups: Array<() => void>
}

interface PopupCameraAudioHandlers {
  onVideoReady: (video: HTMLVideoElement) => void
  onAudioAvailability: (supported: boolean, hasAudio: boolean | null) => void
  setReady: (ready: boolean) => void
}

function createPopupCameraAudioHandlers({
  stage,
  heading,
  status,
  cleanups,
}: PopupCameraAudioOptions): PopupCameraAudioHandlers {
  let audio: CameraAudioHandle | null = null
  return {
    onVideoReady: (video) => {
      audio = createCameraAudio({
        video,
        isCurrent: () => stage.isConnected,
        onError: () => {
          if (stage.isConnected) status.textContent = '声音开启失败'
        },
      })
      mountCameraAudioButton({
        host: heading,
        audio,
        cleanup: (cleanup: () => void) => cleanups.push(cleanup),
      })
    },
    onAudioAvailability: (supported, hasAudio) => audio?.setMedia(supported, hasAudio),
    setReady: (ready) => audio?.setReady(ready),
  }
}

/** 组合弹窗里的摄像头模块（含声音开关）。 */

interface PopupCameraStageOptions {
  /** 是否处于「预览模式」：此时不请求实时流，只显示提示。 */
  preview: boolean
  entityId: string
  /** HA 设备档案（`cameraSource` / `go2rtcUrl` 从这里取）。 */
  profile: { properties?: Record<string, unknown> }
  title: HTMLElement
  status: HTMLElement
  /** 声音按钮宿主（模块标题行）。 */
  heading: HTMLElement
  /** 设备示意图：就绪/不可用时同步它的状态类。 */
  visual: HTMLElement
  cleanups: Array<() => void>
  projectId: string
  componentId: string
}

/** 构建摄像头舞台并挂载媒体；返回舞台元素，由调用方 append 到模块容器。 */
function createPopupCameraStage(options: PopupCameraStageOptions): HTMLElement {
  const { status, preview } = options
  const stage = document.createElement('div')
  stage.className = 'hb-custom-popup-camera-stage is-connecting'
  status.textContent = preview ? '预览模式' : '正在连接'
  status.classList.add('is-connecting')
  stage.append(domElement(document, 'i', 'hb-camera-preview-reveal-veil'))
  const scanLine = document.createElement('i')
  scanLine.className = 'hb-camera-preview-scan-line'
  stage.append(scanLine)

  const placeholder = document.createElement('span')
  placeholder.textContent = preview ? '预览模式不获取实时画面' : '正在载入摄像头实时预览'
  stage.append(placeholder)
  if (preview) {
    status.classList.remove('is-connecting')
    stage.classList.remove('is-connecting')
    stage.classList.add('is-ready')
    return stage
  }

  const audio = createPopupCameraAudioHandlers({
    stage,
    heading: options.heading,
    status,
    cleanups: options.cleanups,
  })
  mountCameraMedia({
    container: stage,
    entityId: options.entityId,
    label: options.title.textContent,
    objectFit: 'fill',
    placeholder,
    // 弹窗模块按 HA 设备档案（实体）驱动，默认走 HLS；只有显式配了 go2rtc 才透传地址。
    go2rtcUrl:
      options.profile.properties?.cameraSource === 'go2rtc' ? String(options.profile.properties?.go2rtcUrl || '') : '',
    projectId: options.projectId,
    componentId: options.componentId,
    onVideoReady: audio.onVideoReady,
    onAudioAvailability: audio.onAudioAvailability,
    ...readyHandlers(options, stage, audio.setReady),
    cleanup: (cleanup: () => void) => options.cleanups.push(cleanup),
  })
  return stage
}

/** 重连 / 就绪 / 不可用：同步状态文案、舞台类与设备示意图类。 */
function readyHandlers(
  options: PopupCameraStageOptions,
  stage: HTMLElement,
  setAudioReady: (ready: boolean) => void,
): Record<string, unknown> {
  const { status, visual } = options
  return {
    onStateChange: (state: string) => {
      if (state === 'reconnecting') status.textContent = '正在重连'
      else if (state === 'suspended') status.textContent = '后台已暂停'
    },
    onReady: () => {
      setAudioReady(true)
      status.textContent = '实时画面'
      status.classList.remove('is-connecting', 'is-unavailable')
      status.classList.add('is-live')
      visual.classList.remove('is-unavailable')
      visual.classList.add('is-live')
      stage.classList.remove('is-connecting', 'is-unavailable', 'is-revealing')
      stage.classList.add('is-ready')
    },
    onUnavailable: () => {
      setAudioReady(false)
      status.textContent = '画面不可用'
      status.classList.remove('is-connecting', 'is-live')
      status.classList.add('is-unavailable')
      visual.classList.remove('is-live')
      visual.classList.add('is-unavailable')
      stage.classList.remove('is-connecting', 'is-revealing')
      stage.classList.add('is-unavailable')
    },
  }
}

export function showCustomPopup(
  this: PanelRenderer,
  customPopupModule: any,
  { preview: isCustomPopupPreview = false } = {},
) {
  this.closeRuntimeDialog(),
    (this.historyPopupGeneration += 1),
    (this.activePopupId = String(customPopupModule?.id || '')),
    this.connectRuntime()
  const customPopupDialog = domElement(document, 'dialog', 'hb-custom-popup-dialog')
  const customPopupCard = domElement(document, 'div', 'hb-custom-popup-card')
  const popupModules = customPopupModule.modules || [],
    popupLayoutMetrics = popupLayoutMetricsImpl(popupModules, customPopupModule.layout),
    popupWidth = popupLayoutMetrics.popupWidth,
    popupHeight = popupLayoutMetrics.popupHeight
  ;(customPopupDialog.dataset.runtimeDialogLayout =
    popupLayoutMetrics.rows === 1 && popupLayoutMetrics.columns === 2 ? 'compact' : 'fill'),
    (customPopupCard.style.width = popupWidth + 'px'),
    (customPopupCard.style.height = popupHeight + 'px'),
    (customPopupCard.style.maxHeight = 'none')
  const customPopupHeading = domElement(document, 'div', 'hb-custom-popup-heading')
  const customPopupTitleBox = document.createElement('div'),
    customPopupTitle = document.createElement('strong')
  ;(customPopupTitle.textContent = customPopupModule.name || '组合弹窗'),
    customPopupTitleBox.append(customPopupTitle),
    customPopupDialog.setAttribute('aria-label', customPopupTitle.textContent)
  const customPopupCloseButton = document.createElement('button')
  ;(customPopupCloseButton.type = 'button'),
    (customPopupCloseButton.textContent = '×'),
    customPopupCloseButton.setAttribute('aria-label', '关闭组合弹窗'),
    customPopupHeading.append(customPopupTitleBox, customPopupCloseButton)
  const customPopupGrid = document.createElement('div')
  ;(customPopupGrid.className = 'hb-custom-popup-grid'),
    (customPopupGrid.style.gridTemplateColumns = 'repeat(' + popupLayoutMetrics.columns + ', minmax(0, 1fr))'),
    (customPopupGrid.style.gridTemplateRows = 'repeat(' + popupLayoutMetrics.rows + ', minmax(0, 1fr))')
  const popupCleanupCallbacks: any = [],
    popupMediaSpeakerVisuals: any[] = [],
    popupControlPanels: any[] = [],
    popupEntranceTargets: any[] = [],
    popupRefreshCallbacks: any = [],
    stateHandlerByPopupEntityId = new Map(),
    registerPopupStateHandler = (popupHandlerEntityId: any, popupHandlerCallback: any) => {
      stateHandlerByPopupEntityId.has(popupHandlerEntityId) ||
        stateHandlerByPopupEntityId.set(popupHandlerEntityId, []),
        stateHandlerByPopupEntityId.get(popupHandlerEntityId).push(popupHandlerCallback)
    }
  for (const [moduleIndex, popupModuleEntry] of popupModules.entries()) {
    const popupModuleOptions =
        popupModuleEntry.type === 'capability-device'
          ? {
              ...popupModuleEntry,
              type: 'generic',
            }
          : popupModuleEntry,
      moduleEntityId = String(popupModuleOptions.entityId || ''),
      popupDeviceProfile = this.deviceProfile(moduleEntityId),
      xiaomiDeviceProfile = applyXiaomiDeviceProfile(
        {
          bindings: {
            entity: {
              entityId: popupModuleOptions.entityId,
            },
          },
          properties: {
            ...(popupModuleOptions.properties || {}),
            deviceType: popupModuleOptions.deviceType || popupModuleOptions.properties?.deviceType || 'auto',
          },
        },
        popupDeviceProfile,
      ),
      moduleDeviceProfile = popupDeviceProfile
        ? {
            ...popupModuleOptions,
            properties: xiaomiDeviceProfile.properties,
            deviceType: xiaomiDeviceProfile.properties?.deviceType || popupModuleOptions.deviceType,
          }
        : popupModuleOptions,
      modulePlacement = popupLayoutMetrics.placements[moduleIndex] || {
        x: 0,
        y: moduleIndex,
        width: 1,
        height: 1,
      },
      moduleColumnSpan = ['climate', 'air-purifier', 'water-heater', 'media-player', 'camera', 'line-chart'].includes(
        moduleDeviceProfile.type,
      )
        ? 2
        : modulePlacement.width,
      entityId = moduleEntityId || moduleDeviceProfile.entityId,
      moduleEntityState = this.states.get(entityId),
      popupEntityState = moduleEntityState?.newState || moduleEntityState,
      popupModuleSection = document.createElement('section')
    ;(popupModuleSection.className =
      'hb-custom-popup-module hb-custom-popup-module--' + (moduleDeviceProfile.type || 'generic')),
      (popupModuleSection.style.gridColumn = modulePlacement.x + 1 + ' / span ' + moduleColumnSpan),
      (popupModuleSection.style.gridRow = modulePlacement.y + 1 + ' / span ' + modulePlacement.height)
    const popupModuleHeading = domElement(document, 'div', 'hb-custom-popup-module-heading')
    const popupModuleTitle = document.createElement('strong')
    popupModuleTitle.textContent = popupModuleDialogTitle(moduleDeviceProfile, popupEntityState)
    const popupModuleStatus = document.createElement('span')
    popupModuleStatus.className = 'hb-custom-popup-module-status type-' + (moduleDeviceProfile.type || 'generic')
    const moduleStatusLabels = {
      light: '灯光',
      climate: '空调 / 浴霸',
      'air-purifier': '空气净化器',
      'water-heater': '热水器',
      'media-player': '媒体',
      'electric-bed': '电动床',
      switch: '开关',
      cover: '窗帘',
      camera: '摄像头',
      'line-chart': '实时数据',
      generic: '设备',
    }
    if (
      ((popupModuleStatus.textContent =
        (moduleStatusLabels as any)[moduleDeviceProfile.type] || moduleStatusLabels.generic),
      popupModuleHeading.append(popupModuleTitle, popupModuleStatus),
      popupModuleSection.append(popupModuleHeading),
      moduleDeviceProfile.type === 'electric-bed' && popupDeviceProfile?.deviceType !== 'electric-bed')
    ) {
      popupModuleSection.classList.add('hb-custom-popup-module--electric-bed')
      const bedPositionSection = document.createElement('section')
      bedPositionSection.className = 'hb-custom-electric-bed-loading hb-climate-details-loading is-loading'
      const bedPositionIcon = document.createElement('i')
      bedPositionIcon.setAttribute('aria-hidden', 'true')
      const bedPositionValueElement = document.createElement('strong')
      ;(bedPositionValueElement.textContent = '—'),
        bedPositionSection.append(bedPositionIcon, bedPositionValueElement),
        popupModuleSection.append(bedPositionSection)
    } else {
      if (moduleDeviceProfile.type === 'electric-bed') {
        popupModuleSection.classList.add('hb-custom-popup-module--electric-bed')
        const bedRoles = (popupDeviceProfile || this.deviceProfile(entityId))?.roles || {},
          resolveBedEntityState = (bedEntityId: any) => {
            const bedEntityState = this.states.get(bedEntityId)
            return (
              bedEntityState?.newState ||
              bedEntityState || {
                entityId: bedEntityId,
                state: 'unknown',
                attributes: {} as Record<string, any>,
              }
            )
          },
          electricBedBodyElement = document.createElement('div')
        electricBedBodyElement.className = 'hb-custom-electric-bed-body'
        const electricBedVisualElement = domElement(document, 'section', 'hb-electric-bed-visual')
        const electricBedModelArea = domElement(document, 'div', 'hb-electric-bed-model')
        for (const bedModelPart of ['mattress', 'back', 'waist', 'legs', 'base']) {
          const bedModelPartIcon = document.createElement('i')
          ;(bedModelPartIcon.className = 'hb-electric-bed-' + bedModelPart),
            electricBedModelArea.append(bedModelPartIcon)
        }
        const createBedAngleReadout = (anglePartName: any, anglePartLabel: any) => {
            const bedAngleReadoutElement = document.createElement('span')
            bedAngleReadoutElement.className = 'hb-electric-bed-angle-readout ' + anglePartName
            const bedAngleValueElement = document.createElement('strong'),
              bedAngleCaption = document.createElement('small')
            return (
              (bedAngleCaption.textContent = anglePartLabel),
              bedAngleReadoutElement.append(bedAngleValueElement, bedAngleCaption),
              {
                item: bedAngleReadoutElement,
                value: bedAngleValueElement,
              }
            )
          },
          backrestReadoutElement = createBedAngleReadout('back', '靠背'),
          waistReadoutElement = createBedAngleReadout('waist', '腰部'),
          legsReadoutElement = createBedAngleReadout('legs', '腿部')
        electricBedVisualElement.append(
          electricBedModelArea,
          backrestReadoutElement.item,
          waistReadoutElement.item,
          legsReadoutElement.item,
        )
        const bedModeControl = domElement(document, 'section', 'hb-electric-bed-control hb-electric-bed-mode')
        const bedMemorySection = domElement(document, 'section', 'hb-electric-bed-memory')
        const bedAngleControlsSection = domElement(document, 'section', 'hb-electric-bed-angle-controls')
        const bedModeValue = String(bedRoles.mode || ''),
          memorySlotEntityIds = [bedRoles.memory1, bedRoles.memory2].filter(Boolean).slice(0, 2),
          bedAngleControlEntries = [
            ['backrest', '靠背角度', 'back'],
            ['leg', '腿部角度', 'legs'],
            ['waist', '腰部角度', 'waist'],
          ]
            .map(([angleRole, angleLabel, angleVisualClass]) => ({
              role: angleRole,
              label: angleLabel,
              visualClass: angleVisualClass,
              entityId: String(bedRoles[angleRole] || ''),
            }))
            .filter((angleControlItem) => angleControlItem.entityId),
          createBedControlBlock = (
            controlParentElement: any,
            controlLabelText: any,
            blockEntityId: any,
            controlVariantName = '',
          ) => {
            const bedControlSection = domElement(document, 'section', 'hb-electric-bed-control')
            const bedControlTitle = domElement(document, 'strong', null, controlLabelText)
            const bedControls = this.createCapabilityDetailsControls(
              blockEntityId,
              resolveBedEntityState(blockEntityId),
              {
                interactive: !isCustomPopupPreview,
                variant: controlVariantName,
              },
            )
            bedControls.classList.add('hb-electric-bed-capability'),
              bedControlSection.append(bedControlTitle, bedControls),
              controlParentElement.append(bedControlSection),
              popupCleanupCallbacks.push(() => bedControls.cleanupCapabilityDetails?.()),
              registerPopupStateHandler(blockEntityId, (capabilityStateArg: any) =>
                bedControls.syncCapabilityState?.(capabilityStateArg),
              )
          }
        if (bedModeValue) createBedControlBlock(bedModeControl, '模式', bedModeValue, 'electric-bed')
        else {
          const bedModeTitle = domElement(document, 'strong', null, '模式')
          const bedModeSelect = document.createElement('select')
          ;(bedModeSelect.className = 'hb-capability-select'),
            (bedModeSelect.disabled = true),
            bedModeSelect.append(new Option('未识别到模式实体')),
            bedModeControl.append(bedModeTitle, bedModeSelect)
        }
        const bedMemoryTitle = domElement(document, 'strong', null, '记忆姿势')
        const bedMemoryList = domElement(document, 'div', 'hb-electric-bed-memory-list')
        for (let memoryIndex = 0; memoryIndex < 2; memoryIndex += 1) {
          const memorySlotEntityId = String(memorySlotEntityIds[memoryIndex] || ''),
            memoryMetadata = memorySlotEntityId ? this.entityMetadata.get(memorySlotEntityId) : null
          if (memorySlotEntityId.split('.', 1)[0] === 'select') {
            createBedControlBlock(
              bedMemoryList,
              '记忆姿势 ' + (memoryIndex + 1),
              memorySlotEntityId,
              'electric-bed-memory',
            )
            continue
          }
          const bedMemoryButton = document.createElement('button')
          ;(bedMemoryButton.type = 'button'),
            (bedMemoryButton.className = 'hb-electric-bed-memory-button'),
            (bedMemoryButton.textContent =
              memoryMetadata?.name || memoryMetadata?.originalName || '记忆姿势 ' + (memoryIndex + 1)),
            (bedMemoryButton.disabled = isCustomPopupPreview || !memorySlotEntityId),
            bedMemoryButton.addEventListener('click', async () => {
              if (!(isCustomPopupPreview || !memorySlotEntityId || bedMemoryButton.disabled)) {
                bedMemoryButton.disabled = true
                try {
                  await this.callEntityService('button', 'press', memorySlotEntityId),
                    bedMemoryButton.classList.add('is-success'),
                    window.setTimeout(() => bedMemoryButton.classList.remove('is-success'), 900)
                } catch (memoryPressError: any) {
                  this.options.onError?.(memoryPressError)
                } finally {
                  bedMemoryButton.disabled = isCustomPopupPreview || !memorySlotEntityId
                }
              }
            }),
            bedMemoryList.append(bedMemoryButton)
        }
        bedMemorySection.append(bedMemoryTitle, bedMemoryList)
        for (const bedAngleEntry of bedAngleControlEntries)
          createBedControlBlock(bedAngleControlsSection, bedAngleEntry.label, bedAngleEntry.entityId)
        const syncBedAngle = () => {
          const bedAngleEntityIds = {
              backrest: resolveBedEntityState(bedRoles.backrest),
              leg: resolveBedEntityState(bedRoles.leg),
              waist: resolveBedEntityState(bedRoles.waist),
            },
            applyBedAngle = (
              angleRoleName: 'backrest' | 'leg' | 'waist',
              _angleElement: any,
              angleReadoutValue: any,
            ) => {
              const bedAngleState = bedAngleEntityIds[angleRoleName],
                angleCssValue = electricBedAngleCssValue(angleRoleName, bedAngleState)
              ;(angleReadoutValue.textContent = formatElectricBedAngle(bedAngleState)),
                angleCssValue !== null &&
                  electricBedModelArea.style.setProperty('--hb-bed-' + angleRoleName + '-angle', angleCssValue)
            }
          applyBedAngle('backrest', electricBedModelArea, backrestReadoutElement.value),
            applyBedAngle('waist', electricBedModelArea, waistReadoutElement.value),
            applyBedAngle('leg', electricBedModelArea, legsReadoutElement.value),
            (popupModuleStatus.textContent = '已连接')
        }
        for (const bedAngleEntityId of [bedRoles.backrest, bedRoles.leg, bedRoles.waist].filter(Boolean))
          registerPopupStateHandler(bedAngleEntityId, syncBedAngle)
        syncBedAngle(),
          electricBedBodyElement.append(
            bedModeControl,
            electricBedVisualElement,
            bedMemorySection,
            bedAngleControlsSection,
          ),
          popupModuleSection.append(electricBedBodyElement)
      } else {
        if (moduleDeviceProfile.type === 'camera') {
          const popupCameraVisualElement = document.createElement('section')
          ;(popupCameraVisualElement.className = 'hb-camera-device-visual hb-custom-camera-device-visual'),
            popupCameraVisualElement.setAttribute('aria-hidden', 'true')
          const popupCameraMountIcon = domElement(document, 'i', 'hb-camera-device-mount')
          const popupCameraArmIcon = domElement(document, 'i', 'hb-camera-device-arm')
          const popupCameraBody = domElement(document, 'div', 'hb-camera-device-body')
          const popupCameraLensIcon = domElement(document, 'i', 'hb-camera-device-lens')
          const popupCameraLedIcon = document.createElement('i')
          ;(popupCameraLedIcon.className = 'hb-camera-device-led'),
            popupCameraBody.append(popupCameraLensIcon, popupCameraLedIcon),
            popupCameraVisualElement.append(popupCameraMountIcon, popupCameraArmIcon, popupCameraBody),
            popupModuleHeading.append(popupCameraVisualElement)
          let popupCameraMotionTimeoutId = 0,
            popupCameraMotionAnimation: any = null,
            popupCameraPreviousAngle = 0
          const formatPopupCameraTilt = (popupTiltAngleDeg: any, popupTiltScaleFactor = 0) =>
              'translateX(-50%) perspective(260px) rotateY(' +
              popupTiltAngleDeg +
              'deg) rotateZ(' +
              popupTiltAngleDeg * 0.035 +
              'deg) translateY(' +
              popupTiltScaleFactor +
              'px)',
            popupCameraTiltTick = () => {
              if (!popupCameraBody.isConnected) return
              const popupCameraTiltAngles = [-22, -16, -9, -4, 0, 6, 12, 18, 23].filter(
                  (filteredPopupAngle) => Math.abs(filteredPopupAngle - popupCameraPreviousAngle) >= 7,
                ),
                popupCameraTargetAngle =
                  popupCameraTiltAngles[Math.floor(Math.random() * popupCameraTiltAngles.length)] ?? 0,
                popupCameraTiltDirection = Math.sign(popupCameraTargetAngle - popupCameraPreviousAngle) || 1,
                angleDelta = Math.abs(popupCameraTargetAngle - popupCameraPreviousAngle),
                jitterDuration = Math.round(430 + angleDelta * 18 + Math.random() * 320),
                popupCameraOvershootAngle =
                  popupCameraTargetAngle + popupCameraTiltDirection * (1.4 + Math.random() * 2.2),
                popupCameraJitterAmount = Math.random() * 1.4 - 0.7
              popupCameraLensIcon.style.setProperty(
                '--hb-camera-lens-shift',
                (popupCameraTargetAngle / 23) * 2.5 + 'px',
              ),
                popupCameraMotionAnimation?.cancel(),
                (popupCameraMotionAnimation = popupCameraBody.animate(
                  [
                    {
                      transform: formatPopupCameraTilt(popupCameraPreviousAngle, 0),
                      offset: 0,
                    },
                    {
                      transform: formatPopupCameraTilt(popupCameraOvershootAngle, popupCameraJitterAmount),
                      offset: 0.78,
                    },
                    {
                      transform: formatPopupCameraTilt(popupCameraTargetAngle, popupCameraJitterAmount * 0.35),
                      offset: 1,
                    },
                  ],
                  {
                    duration: jitterDuration,
                    easing: 'cubic-bezier(.2,.72,.22,1)',
                    fill: 'forwards',
                  },
                )),
                popupCameraMotionAnimation.addEventListener(
                  'finish',
                  () => {
                    ;(popupCameraPreviousAngle = popupCameraTargetAngle),
                      (popupCameraBody.style.transform = formatPopupCameraTilt(
                        popupCameraPreviousAngle,
                        popupCameraJitterAmount * 0.35,
                      )),
                      popupCameraMotionAnimation?.cancel(),
                      (popupCameraMotionAnimation = null)
                    const popupCameraReturnDelayMs =
                      Math.random() < 0.22 ? 180 + Math.random() * 260 : 680 + Math.random() * 1500
                    popupCameraMotionTimeoutId = window.setTimeout(popupCameraTiltTick, popupCameraReturnDelayMs)
                  },
                  {
                    once: true,
                  },
                )
            }
          window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
            (popupCameraMotionTimeoutId = window.setTimeout(popupCameraTiltTick, 620)),
            popupCleanupCallbacks.push(() => {
              window.clearTimeout(popupCameraMotionTimeoutId), popupCameraMotionAnimation?.cancel()
            })
          const popupCameraStage = createPopupCameraStage({
            preview: isCustomPopupPreview,
            entityId,
            profile: moduleDeviceProfile,
            title: popupModuleTitle,
            status: popupModuleStatus,
            heading: popupModuleHeading,
            visual: popupCameraVisualElement,
            cleanups: popupCleanupCallbacks,
            projectId: this.document?.projectId || '',
            componentId: this.activePopupId || '',
          })
          popupModuleSection.append(popupCameraStage)
        } else {
          if (moduleDeviceProfile.type === 'line-chart') {
            const lineChartModuleOptions = {
                type: 'line-chart',
                bindings: {
                  entity: {
                    entityId: entityId,
                  },
                },
                properties: {
                  ...syncedLineChartProperties(this.document, this.page, entityId, moduleDeviceProfile.properties),
                  compactDetailsHorizontal: true,
                },
              },
              lineChartCurrentOutputElement = document.createElement('output')
            lineChartCurrentOutputElement.className = 'hb-custom-line-chart-current'
            const lineChartCurrentLabel = document.createElement('strong'),
              lineChartCurrentUnitElement = document.createElement('small'),
              chartValueColor = String(lineChartModuleOptions.properties?.valueColor || '#dce1e5')
            ;(lineChartCurrentLabel.style.color = chartValueColor),
              (lineChartCurrentUnitElement.style.color = chartValueColor),
              lineChartCurrentOutputElement.append(lineChartCurrentLabel, lineChartCurrentUnitElement),
              popupModuleHeading.append(lineChartCurrentOutputElement)
            const syncLineChart = (chartStateArg: any) => {
                const float = Number.parseFloat(chartStateArg?.state)
                ;(lineChartCurrentLabel.textContent = Number.isFinite(float)
                  ? formatLineChartValue(float, lineChartModuleOptions.properties?.statePrecision)
                  : chartStateArg?.state || '--'),
                  (lineChartCurrentUnitElement.textContent = String(
                    chartStateArg?.attributes?.unit_of_measurement || '',
                  )),
                  lineChartCurrentOutputElement.setAttribute(
                    'aria-label',
                    '当前数值 ' + lineChartCurrentLabel.textContent + lineChartCurrentUnitElement.textContent,
                  )
              },
              lineChartStateOptions = {
                states: this.states,
                history: this.historySeries,
                renderNamespace: this.renderNamespace + '-' + moduleDeviceProfile.id,
                interactive: true,
                animate: false,
              }
            let lineChartPanel: ComponentControllerElement = renderLineChartDetails(
                lineChartModuleOptions,
                lineChartStateOptions,
              ),
              chartRefreshTimer = 0
            const rerenderLineChart = () => {
                if (
                  ((chartRefreshTimer = 0),
                  !lineChartPanel?.isConnected || this.detailsStateSync?.dialog !== customPopupDialog)
                )
                  return
                const nextLineChartDetails = renderLineChartDetails(lineChartModuleOptions, lineChartStateOptions)
                lineChartPanel.cleanupLineChartHover?.(),
                  lineChartPanel.replaceWith(nextLineChartDetails),
                  (lineChartPanel = nextLineChartDetails),
                  syncLineChartState()
              },
              scheduleChartRefresh = (chartRefreshDelayMs = 700) => {
                chartRefreshTimer ||
                  (chartRefreshTimer = window.setTimeout(
                    rerenderLineChart,
                    Math.max(0, Number(chartRefreshDelayMs) || 0),
                  ))
              }
            popupRefreshCallbacks.push(() => scheduleChartRefresh(0))
            const syncLineChartState = () => {
              lineChartCurrentOutputElement.style.setProperty(
                '--hb-custom-chart-accent',
                lineChartPanel.style.getPropertyValue('--hb-chart-current-color') || '#68cc3e',
              )
            }
            syncLineChart(popupEntityState),
              syncLineChartState(),
              registerPopupStateHandler(entityId, (lineChartStateArg: any) => {
                syncLineChart(lineChartStateArg),
                  lineChartPanel.syncLineChartState?.(lineChartStateArg),
                  syncLineChartState()
              }),
              popupCleanupCallbacks.push(() => {
                window.clearTimeout(chartRefreshTimer), lineChartPanel.cleanupLineChartHover?.()
              }),
              popupModuleSection.append(lineChartPanel)
          } else {
            if (moduleDeviceProfile.type === 'switch') {
              let currentModuleState = popupEntityState,
                isModuleTogglePending = false,
                toggleStatusValue = 'idle',
                togglePressHandler: any = null
              const isMomentaryButton = entityId.split('.')[0] === 'button',
                switchVisual = createSwitchVisual({
                  label: popupModuleTitle.textContent,
                  interactive: !isCustomPopupPreview,
                  momentary: isMomentaryButton,
                  onToggle: () => togglePressHandler?.(),
                })
              switchVisual.visual.classList.add('hb-custom-switch-visual')
              const syncPopupModuleState = (moduleState: any) => {
                currentModuleState = moduleState
                const isModuleUnavailable =
                    !moduleState?.state || ['unknown', 'unavailable'].includes(moduleState.state),
                  isModuleOn = !isMomentaryButton && moduleState?.state === 'on'
                switchVisual.sync(isModuleOn, {
                  unavailable: isModuleUnavailable,
                  pending: isModuleTogglePending && toggleStatusValue !== 'success',
                  success: toggleStatusValue === 'success',
                }),
                  (popupModuleStatus.textContent = isModuleUnavailable
                    ? '当前不可用'
                    : isMomentaryButton
                      ? toggleStatusValue === 'success'
                        ? '执行成功'
                        : isModuleTogglePending
                          ? '正在执行'
                          : '按下执行'
                      : isModuleOn
                        ? '已开启'
                        : '已关闭'),
                  popupModuleStatus.classList.toggle(
                    'is-live',
                    (isMomentaryButton ? isModuleTogglePending || toggleStatusValue === 'success' : isModuleOn) &&
                      !isModuleUnavailable,
                  )
              }
              ;(togglePressHandler = async () => {
                if (
                  isCustomPopupPreview ||
                  isModuleTogglePending ||
                  ['unknown', 'unavailable'].includes(currentModuleState?.state)
                )
                  return
                const previousModuleState = currentModuleState
                ;(isModuleTogglePending = true),
                  (toggleStatusValue = 'idle'),
                  syncPopupModuleState(
                    isMomentaryButton
                      ? previousModuleState
                      : {
                          ...previousModuleState,
                          state: previousModuleState?.state === 'on' ? 'off' : 'on',
                        },
                  )
                try {
                  isMomentaryButton
                    ? (await this.callEntityService('button', 'press', entityId),
                      (toggleStatusValue = 'success'),
                      syncPopupModuleState(currentModuleState),
                      await new Promise((timeoutResolve) => window.setTimeout(timeoutResolve, 900)))
                    : await this.callEntityService('homeassistant', 'toggle', entityId)
                } catch (moduleToggleError: any) {
                  ;(toggleStatusValue = 'idle'),
                    syncPopupModuleState(previousModuleState),
                    this.options.onError?.(moduleToggleError)
                } finally {
                  ;(isModuleTogglePending = false),
                    (toggleStatusValue = 'idle'),
                    syncPopupModuleState(currentModuleState)
                }
              }),
                syncPopupModuleState(popupEntityState),
                registerPopupStateHandler(entityId, syncPopupModuleState),
                popupModuleSection.append(switchVisual.visual)
            } else {
              if (moduleDeviceProfile.type === 'light') {
                let popupBathLightControl: any = null
                popupModuleHeading.classList.add('has-light-visual')
                const popupLightVisualElement = document.createElement('button')
                ;(popupLightVisualElement.type = 'button'),
                  (popupLightVisualElement.className = 'hb-light-visual hb-custom-light-visual'),
                  (popupLightVisualElement.style.animationDelay = 0.08 + moduleIndex * 0.07 + 's'),
                  (popupLightVisualElement.inert = isCustomPopupPreview),
                  popupLightVisualElement.setAttribute('aria-disabled', String(isCustomPopupPreview))
                const lightVisualAuraElement = domElement(document, 'div', 'hb-light-visual-aura')
                const lightVisualLampElement = domElement(document, 'div', 'hb-light-visual-lamp')
                for (const lightVisualPart of ['cord', 'shade', 'bulb', 'filament']) {
                  const lightVisualPartIcon = document.createElement('i')
                  ;(lightVisualPartIcon.className = 'hb-light-visual-' + lightVisualPart),
                    lightVisualLampElement.append(lightVisualPartIcon)
                }
                popupLightVisualElement.append(lightVisualAuraElement, lightVisualLampElement),
                  popupModuleHeading.append(popupLightVisualElement)
                const popupLightAttributes = popupEntityState?.attributes || {},
                  supportsLightColor = lightSupportsColor(popupLightAttributes),
                  minMiredColorKelvin =
                    Number(popupLightAttributes.min_color_temp_kelvin) ||
                    (Number.isFinite(Number(popupLightAttributes.max_mireds))
                      ? 1000000 / Number(popupLightAttributes.max_mireds)
                      : 2000),
                  maxMiredColorKelvin =
                    Number(popupLightAttributes.max_color_temp_kelvin) ||
                    (Number.isFinite(Number(popupLightAttributes.min_mireds))
                      ? 1000000 / Number(popupLightAttributes.min_mireds)
                      : 6500),
                  reportedColorTemperature =
                    Number(popupLightAttributes.color_temp_kelvin) ||
                    (Number.isFinite(Number(popupLightAttributes.color_temp))
                      ? 1000000 / Number(popupLightAttributes.color_temp)
                      : NaN),
                  lightVisualValue = {
                    isOn: popupEntityState?.state === 'on',
                    brightnessPercent: Number.isFinite(Number(popupLightAttributes.brightness))
                      ? (Number(popupLightAttributes.brightness) / 255) * 100
                      : 100,
                    colorTemperatureKelvin: Number.isFinite(reportedColorTemperature)
                      ? reportedColorTemperature
                      : (minMiredColorKelvin + maxMiredColorKelvin) / 2,
                    colorRgb: supportsLightColor ? lightColorRgb(popupLightAttributes) : null,
                  },
                  syncLightVisual = (lightValueInput: ComponentPayload = {}) => {
                    const lightVisualAttributes = lightValueInput.attributes || {}
                    typeof lightValueInput.isOn == 'boolean'
                      ? (lightVisualValue.isOn = lightValueInput.isOn)
                      : typeof lightValueInput.state == 'string' &&
                        (lightVisualValue.isOn = lightValueInput.state === 'on'),
                      Number.isFinite(Number(lightValueInput.brightnessPercent))
                        ? (lightVisualValue.brightnessPercent = Number(lightValueInput.brightnessPercent))
                        : Number.isFinite(Number(lightVisualAttributes.brightness)) &&
                          (lightVisualValue.brightnessPercent = (Number(lightVisualAttributes.brightness) / 255) * 100),
                      Number.isFinite(Number(lightValueInput.colorTemperatureKelvin))
                        ? (lightVisualValue.colorTemperatureKelvin = Number(lightValueInput.colorTemperatureKelvin))
                        : Number.isFinite(Number(lightVisualAttributes.color_temp_kelvin))
                          ? (lightVisualValue.colorTemperatureKelvin = Number(lightVisualAttributes.color_temp_kelvin))
                          : Number.isFinite(Number(lightVisualAttributes.color_temp)) &&
                            (lightVisualValue.colorTemperatureKelvin =
                              1000000 / Number(lightVisualAttributes.color_temp)),
                      Object.hasOwn(lightValueInput, 'colorRgb')
                        ? (lightVisualValue.colorRgb = lightValueInput.colorRgb)
                        : lightValueInput.attributes &&
                          supportsLightColor &&
                          (lightVisualValue.colorRgb = lightColorRgb(lightVisualAttributes))
                    const brightnessLevel = Math.max(1, Math.min(100, Number(lightVisualValue.brightnessPercent) || 1)),
                      colorBlendRatio =
                        (Math.max(2000, Math.min(6500, Number(lightVisualValue.colorTemperatureKelvin) || 4250)) -
                          2000) /
                        4500,
                      coldColorRgb = [255, 132, 42],
                      warmRgbChannel = [172, 225, 255],
                      blendedRgbChannels =
                        lightVisualValue.colorRgb ||
                        coldColorRgb.map((channelValue, rgbChannelIndex) =>
                          Math.round(channelValue + (warmRgbChannel[rgbChannelIndex] - channelValue) * colorBlendRatio),
                        )
                    popupLightVisualElement.classList.toggle('is-on', lightVisualValue.isOn),
                      popupLightVisualElement.style.setProperty(
                        '--hb-light-visual-color',
                        'rgb(' + blendedRgbChannels.join(',') + ')',
                      ),
                      popupLightVisualElement.style.setProperty(
                        '--hb-light-visual-opacity',
                        lightVisualValue.isOn ? String(0.08 + (brightnessLevel / 100) * 0.92) : '0',
                      ),
                      popupLightVisualElement.style.setProperty(
                        '--hb-light-visual-blur',
                        Math.round(15 + brightnessLevel * 1.14) + 'px',
                      ),
                      popupLightVisualElement.style.setProperty(
                        '--hb-light-visual-scale',
                        String(0.62 + (brightnessLevel / 100) * 1.05),
                      ),
                      popupLightVisualElement.setAttribute('aria-pressed', String(lightVisualValue.isOn)),
                      popupLightVisualElement.setAttribute(
                        'aria-label',
                        '' +
                          popupModuleTitle.textContent +
                          (lightVisualValue.isOn ? '已开启，点击关闭' : '已关闭，点击开启'),
                      ),
                      (popupModuleStatus.textContent = lightVisualValue.isOn ? '已开启' : '已关闭'),
                      popupModuleStatus.classList.toggle('is-live', lightVisualValue.isOn)
                  }
                syncLightVisual()
                let isLightTogglePending = false
                popupLightVisualElement.addEventListener('click', async () => {
                  if (isCustomPopupPreview || isLightTogglePending) return
                  ;(isLightTogglePending = true), popupLightVisualElement.setAttribute('aria-busy', 'true')
                  const previousIsOn = lightVisualValue.isOn
                  syncLightVisual({
                    isOn: !previousIsOn,
                  })
                  try {
                    await this.callEntityService('homeassistant', 'toggle', entityId)
                  } catch (lightToggleError: any) {
                    syncLightVisual({
                      isOn: previousIsOn,
                    }),
                      this.options.onError?.(lightToggleError)
                  } finally {
                    ;(isLightTogglePending = false), popupLightVisualElement.removeAttribute('aria-busy')
                  }
                }),
                  (popupBathLightControl = this.createLightDetailsControls(entityId, popupEntityState, {
                    interactive: !isCustomPopupPreview,
                    onTurnOn: () => {
                      syncLightVisual({
                        isOn: true,
                      })
                    },
                    onVisualChange: syncLightVisual,
                  })),
                  popupCleanupCallbacks.push(() => popupBathLightControl?.cleanupLightDetails?.()),
                  registerPopupStateHandler(entityId, (popupLightStateArg: any) => {
                    syncLightVisual(popupLightStateArg), popupBathLightControl?.syncLightState?.(popupLightStateArg)
                  }),
                  popupModuleSection.append(popupBathLightControl)
              } else {
                if (moduleDeviceProfile.type === 'climate' || moduleDeviceProfile.type === 'water-heater') {
                  popupModuleSection.classList.add('hb-custom-popup-module--climate')
                  const heaterType =
                    moduleDeviceProfile.type === 'water-heater'
                      ? 'water-heater'
                      : resolveClimateDeviceType(
                          {
                            properties: {
                              deviceType:
                                moduleDeviceProfile.deviceType || moduleDeviceProfile.properties?.deviceType || 'auto',
                              label: moduleDeviceProfile.title || '',
                            },
                          },
                          popupEntityState,
                          entityId,
                        )
                  let currentClimateState = popupEntityState
                  const climateModeLabelOptions = {
                      entityId: entityId,
                      entityMetadata: this.entityMetadata,
                      entityTranslations: this.entityTranslations,
                    },
                    climateVisualElement = document.createElement('button')
                  ;(climateVisualElement.type = 'button'),
                    (climateVisualElement.className = 'hb-climate-visual hb-custom-climate-visual'),
                    climateVisualElement.classList.toggle('is-bath-heater', heaterType === 'bath-heater'),
                    climateVisualElement.classList.toggle('is-water-heater', heaterType === 'water-heater'),
                    heaterType === 'water-heater' &&
                      popupEntranceTargets.push({
                        visual: climateVisualElement,
                        distance: 168,
                        delay: 100 + moduleIndex * 45,
                      }),
                    (climateVisualElement.inert = isCustomPopupPreview),
                    climateVisualElement.setAttribute('aria-disabled', String(isCustomPopupPreview))
                  const climateVisualUnitBox = domElement(document, 'div', 'hb-climate-visual-unit')
                  const climateVisualBrandElement = document.createElement('span')
                  ;(climateVisualBrandElement.className = 'hb-climate-visual-brand'),
                    (climateVisualBrandElement.textContent =
                      heaterType === 'bath-heater'
                        ? 'BATH HEATER'
                        : heaterType === 'water-heater'
                          ? 'SMART WATER'
                          : 'SMART AIR')
                  const climateVisualDisplayElement = domElement(document, 'strong', 'hb-climate-visual-display')
                  const climateVisualVentBox = domElement(document, 'div', 'hb-climate-visual-vent')
                  for (let climateVentUnitIndex = 0; climateVentUnitIndex < 5; climateVentUnitIndex += 1)
                    climateVisualVentBox.append(document.createElement('i'))
                  climateVisualUnitBox.append(
                    climateVisualBrandElement,
                    climateVisualDisplayElement,
                    climateVisualVentBox,
                  )
                  const climateVisualAirflowBox = domElement(document, 'div', 'hb-climate-visual-airflow')
                  for (let climateAirflowUnitIndex = 0; climateAirflowUnitIndex < 3; climateAirflowUnitIndex += 1)
                    climateVisualAirflowBox.append(document.createElement('i'))
                  climateVisualElement.append(climateVisualUnitBox, climateVisualAirflowBox)
                  const syncClimateVisual = ({
                      mode: climateMode = 'off',
                      visualMode: visualMode = 'off',
                      running: isClimateRunning = false,
                      accentColor: climateVisualAccentColor = '#65717a',
                      targetTemperature: targetTemperature,
                    }: ClimateVisualSyncPayload = {}) => {
                      const isClimateOn = visualMode !== 'off'
                      climateVisualElement.classList.toggle('is-on', isClimateOn),
                        climateVisualElement.classList.toggle('is-running', isClimateRunning),
                        climateVisualElement.classList.toggle(
                          'is-airflow-mode',
                          heaterType === 'bath-heater' && isClimateOn && bathHeaterModeUsesAirflow(climateMode),
                        ),
                        (climateVisualElement.dataset.visualMode = visualMode),
                        climateVisualElement.style.setProperty('--hb-climate-visual-accent', climateVisualAccentColor)
                      const finite =
                        targetTemperature != null &&
                        targetTemperature !== '' &&
                        Number.isFinite(Number(targetTemperature))
                      ;(climateVisualDisplayElement.textContent = isClimateOn
                        ? finite
                          ? Number(targetTemperature) + '°'
                          : climateModeLabel(climateMode, heaterType, climateModeLabelOptions)
                        : 'OFF'),
                        heaterType === 'bath-heater'
                          ? climateVisualElement.setAttribute(
                              'aria-label',
                              popupModuleTitle.textContent + '，点击切换浴霸灯',
                            )
                          : (climateVisualElement.setAttribute('aria-pressed', String(isClimateOn)),
                            climateVisualElement.setAttribute(
                              'aria-label',
                              '' +
                                popupModuleTitle.textContent +
                                (isClimateOn ? '已开启，点击关闭' : '已关闭，点击开启'),
                            ))
                    },
                    climateDetailsControls = this.createClimateDetailsControls(entityId, popupEntityState, {
                      interactive: !isCustomPopupPreview,
                      deviceType: heaterType,
                      onVisualChange: ({
                        mode: climateStateMode,
                        visualMode: climateStateVisualMode,
                        running: isClimateStateRunning,
                        accentColor: climateStateAccent,
                        accentSoft: climateStateAccentSoft,
                        targetTemperature: climateStateTargetTemperature,
                      }: any) => {
                        ;(popupModuleStatus.textContent = climateModeLabel(
                          climateStateMode,
                          heaterType,
                          climateModeLabelOptions,
                        )),
                          popupModuleStatus.classList.toggle('is-live', climateStateVisualMode !== 'off'),
                          popupModuleStatus.classList.toggle('is-running', isClimateStateRunning),
                          popupModuleStatus.style.setProperty('--hb-climate-accent', climateStateAccent),
                          popupModuleStatus.style.setProperty('--hb-climate-accent-soft', climateStateAccentSoft),
                          syncClimateVisual({
                            mode: climateStateMode,
                            visualMode: climateStateVisualMode,
                            running: isClimateStateRunning,
                            accentColor: climateStateAccent,
                            targetTemperature: climateStateTargetTemperature,
                          })
                      },
                    })
                  popupCleanupCallbacks.push(() => climateDetailsControls.cleanupClimateDetails?.())
                  const bathLightEntityId = heaterType === 'bath-heater' ? popupDeviceProfile?.roles?.light : '',
                    bathLightMetadata = bathLightEntityId
                      ? this.entityMetadata.get(bathLightEntityId)
                      : heaterType === 'bath-heater'
                        ? relatedDeviceDomainEntity(this.entityMetadata, entityId, 'light')
                        : null
                  let moduleBathLightControl: any = null
                  if (bathLightMetadata?.entityId) {
                    const moduleBathLightState = this.states.get(bathLightMetadata.entityId),
                      bathLightStateSnapshot = moduleBathLightState?.newState ||
                        moduleBathLightState || {
                          state: 'unknown',
                          attributes: {} as Record<string, any>,
                        }
                    ;(moduleBathLightControl = this.createBathHeaterLightControl(
                      bathLightMetadata.entityId,
                      bathLightStateSnapshot,
                      {
                        interactive: !isCustomPopupPreview,
                        onStateChange: ({
                          isOn: isModuleBathLightOn,
                          unavailable: isModuleBathLightUnavailable,
                        }: any) => {
                          climateVisualElement.classList.toggle(
                            'is-light-on',
                            isModuleBathLightOn && !isModuleBathLightUnavailable,
                          ),
                            climateVisualElement.setAttribute(
                              'aria-pressed',
                              String(isModuleBathLightOn && !isModuleBathLightUnavailable),
                            )
                        },
                      },
                    )),
                      climateDetailsControls.append(moduleBathLightControl),
                      registerPopupStateHandler(bathLightMetadata.entityId, (moduleBathLightStateArg: any) =>
                        moduleBathLightControl.syncBathLightState?.(moduleBathLightStateArg),
                      )
                  }
                  const climateChildElements = Array.from(climateDetailsControls.children) as HTMLElement[],
                    climateThermostatElement = climateChildElements.find((childElement) =>
                      childElement.classList.contains('hb-climate-thermostat'),
                    ),
                    fanSliderElement = climateChildElements.find((fanSliderChildElement) =>
                      fanSliderChildElement.classList.contains('hb-climate-fan-slider'),
                    ),
                    climateLeftColumn = document.createElement('div')
                  climateLeftColumn.className = 'hb-custom-climate-left'
                  const climateRightColumn = document.createElement('div')
                  ;(climateRightColumn.className = 'hb-custom-climate-right'),
                    climateThermostatElement && climateLeftColumn.append(climateThermostatElement),
                    fanSliderElement && climateLeftColumn.append(fanSliderElement),
                    climateRightColumn.append(
                      climateVisualElement,
                      ...climateChildElements.filter(
                        (remainingChild) =>
                          remainingChild !== climateThermostatElement && remainingChild !== fanSliderElement,
                      ),
                    )
                  const hasPrimaryControls = !!(climateThermostatElement || fanSliderElement)
                  climateDetailsControls.classList.toggle('without-primary-controls', !hasPrimaryControls),
                    climateDetailsControls.replaceChildren(
                      ...(hasPrimaryControls ? [climateLeftColumn, climateRightColumn] : [climateRightColumn]),
                    )
                  let isClimateTogglePending = false
                  climateVisualElement.addEventListener('click', async () => {
                    if (heaterType === 'bath-heater') {
                      moduleBathLightControl?.toggleBathLight
                        ? await moduleBathLightControl.toggleBathLight()
                        : this.options.onError?.(new Error('未找到与浴霸同设备的灯光实体。'))
                      return
                    }
                    if (isCustomPopupPreview || isClimateTogglePending) return
                    ;(isClimateTogglePending = true), climateVisualElement.setAttribute('aria-busy', 'true')
                    const previousClimateState = currentClimateState,
                      isClimatePoweredOn = climateIsPoweredOn(previousClimateState, heaterType),
                      climateModeString =
                        climateDetailsControls.dataset.lastClimateMode ||
                        (isClimatePoweredOn ? previousClimateState.state : 'auto'),
                      currentClimateSnapshot = {
                        state: isClimatePoweredOn ? 'off' : climateModeString,
                        attributes: {
                          ...(previousClimateState?.attributes || {}),
                          hvac_action: isClimatePoweredOn ? 'off' : climateModeString,
                        },
                      }
                    ;(currentClimateState = currentClimateSnapshot),
                      climateDetailsControls.syncClimateState?.(currentClimateSnapshot)
                    try {
                      const climatePowerServicePayload = climatePowerCommand(
                        entityId,
                        previousClimateState,
                        !isClimatePoweredOn,
                        heaterType,
                        climateDetailsControls.dataset.lastClimateMode || '',
                      )
                      await this.callEntityService(
                        climatePowerServicePayload.domain,
                        climatePowerServicePayload.service,
                        entityId,
                        climatePowerServicePayload.data,
                      )
                    } catch (climatePowerError: any) {
                      ;(currentClimateState = previousClimateState),
                        climateDetailsControls.syncClimateState?.(previousClimateState),
                        this.options.onError?.(climatePowerError)
                    } finally {
                      ;(isClimateTogglePending = false), climateVisualElement.removeAttribute('aria-busy')
                    }
                  }),
                    registerPopupStateHandler(entityId, (popupClimateStateArg: any) => {
                      ;(currentClimateState = popupClimateStateArg),
                        climateDetailsControls.syncClimateState?.(popupClimateStateArg)
                    }),
                    popupModuleSection.append(climateDetailsControls)
                } else {
                  if (moduleDeviceProfile.type === 'cover') {
                    let currentCoverState = popupEntityState
                    const coverAttributes = popupEntityState?.attributes || {},
                      isCoverAirer = coverComponentIsAirer(
                        moduleDeviceProfile,
                        entityId,
                        popupEntityState,
                        this.entityMetadata,
                        this.deviceMetadata,
                      ),
                      coverSupportedFeatures = Number(coverAttributes.supported_features || 0),
                      coverIdentityText =
                        entityId +
                        ' ' +
                        (coverAttributes.friendly_name || '') +
                        ' ' +
                        (moduleDeviceProfile.title || ''),
                      supportsTiltPosition =
                        Number.isFinite(Number(coverAttributes.current_tilt_position)) ||
                        !!(coverSupportedFeatures & 240),
                      nameLooksDreamCover = /梦幻|竖帘|垂直帘|百叶|(^|[._-])novo([._-]|$)/i.test(coverIdentityText),
                      coverKind = ['standard', 'dream', 'airer'].includes(moduleDeviceProfile.properties?.coverKind)
                        ? moduleDeviceProfile.properties.coverKind
                        : 'auto',
                      isDreamCurtain =
                        !isCoverAirer &&
                        (coverKind === 'dream' ||
                          (coverKind === 'auto' && (supportsTiltPosition || nameLooksDreamCover))),
                      coverAirerLightEntityId =
                        (isCoverAirer ? relatedAirerLightEntity(this.entityMetadata, entityId) : null)?.entityId || '',
                      airerLightMetadata = coverAirerLightEntityId ? this.states.get(coverAirerLightEntityId) : null
                    let coverAirerLightState = airerLightMetadata?.newState || airerLightMetadata || null
                    const coverPositionEntityId =
                        (isCoverAirer ? relatedAirerPositionNumberEntity(this.entityMetadata, entityId) : null)
                          ?.entityId || '',
                      coverPositionState = this.states.get(coverPositionEntityId),
                      coverCommandStateValue = coverPositionState?.newState || coverPositionState || null,
                      coverPositionCommandEntityId =
                        (isCoverAirer ? relatedAirerCurrentPositionSensor(this.entityMetadata, entityId) : null)
                          ?.entityId || '',
                      airerMotorEntityId =
                        (isCoverAirer ? relatedAirerMotorSpeedSensor(this.entityMetadata, entityId) : null)?.entityId ||
                        '',
                      airerMotorState = this.states.get(airerMotorEntityId),
                      airerMotorStateValue = airerMotorState?.newState || airerMotorState || null,
                      airerRoles = isCoverAirer ? relatedAirerMotorActionEntities(this.entityMetadata, entityId) : {},
                      entries = Object.fromEntries(
                        Object.entries(airerRoles).map(([airerRoleKey, airerRoleMeta]) => [
                          airerRoleKey,
                          airerRoleMeta?.entityId || '',
                        ]),
                      ),
                      coverPositionCommandStateValue = this.states.get(
                        coverPositionCommandEntityId || coverPositionEntityId,
                      ),
                      coverPositionStateValue =
                        coverPositionCommandStateValue?.newState || coverPositionCommandStateValue || null,
                      isTiltSupported = isDreamCurtain && supportsTiltPosition,
                      isCoverMotorReversed = coverMotorIsReversedForComponent(
                        moduleDeviceProfile,
                        this.entityMetadata,
                        this.states,
                        entityId,
                      ),
                      openServiceByDirection = isCoverMotorReversed ? 'open_cover' : 'close_cover',
                      closeServiceByDirection = isCoverMotorReversed ? 'close_cover' : 'open_cover',
                      coverDirection = ['left', 'right'].includes(moduleDeviceProfile.properties?.coverDirection)
                        ? moduleDeviceProfile.properties.coverDirection
                        : 'split',
                      coverLayoutBox = document.createElement('div')
                    coverLayoutBox.className = 'hb-custom-cover-layout'
                    const coverVisualElement = document.createElement('button')
                    ;(coverVisualElement.type = 'button'),
                      (coverVisualElement.className = 'hb-cover-visual hb-custom-cover-visual'),
                      (coverVisualElement.inert = isCustomPopupPreview),
                      coverVisualElement.setAttribute('aria-disabled', String(isCustomPopupPreview))
                    const coverRailIcon = domElement(document, 'i', 'hb-cover-visual-rail')
                    const coverLeftPanelIcon = domElement(document, 'i', 'hb-cover-visual-panel left')
                    const coverRightPanelIcon = domElement(document, 'i', 'hb-cover-visual-panel right')
                    const coverSlatsBox = domElement(document, 'span', 'hb-cover-visual-slats')
                    const coverSlatTotal = 13
                    for (let coverSlatPosition = 0; coverSlatPosition < coverSlatTotal; coverSlatPosition += 1) {
                      const coverSlatIcon = domElement(document, 'span', 'hb-cover-visual-slat')
                      const coverSlatDetailIcon = document.createElement('i')
                      coverSlatIcon.style.setProperty('--hb-cover-slat-index', String(coverSlatPosition))
                      const slatIndex =
                        coverDirection === 'right'
                          ? coverSlatTotal - 1 - coverSlatPosition
                          : coverDirection === 'split'
                            ? Math.abs((coverSlatTotal - 1) / 2 - coverSlatPosition)
                            : coverSlatPosition
                      coverSlatIcon.style.setProperty('--hb-cover-slat-delay-index', String(slatIndex))
                      const retractedShiftPx =
                        coverDirection === 'left'
                          ? -coverSlatPosition * 14.5
                          : coverDirection === 'right'
                            ? (coverSlatTotal - 1 - coverSlatPosition) * 14.5
                            : coverSlatPosition <= (coverSlatTotal - 1) / 2
                              ? -coverSlatPosition * 14.5
                              : (coverSlatTotal - 1 - coverSlatPosition) * 14.5
                      coverSlatIcon.style.setProperty('--hb-cover-retracted-shift', retractedShiftPx + 'px'),
                        coverSlatIcon.append(coverSlatDetailIcon),
                        coverSlatsBox.append(coverSlatIcon)
                    }
                    const coverWindowIcon = document.createElement('i')
                    ;(coverWindowIcon.className = 'hb-cover-visual-window'),
                      coverVisualElement.classList.toggle('is-dream', isDreamCurtain),
                      coverVisualElement.classList.toggle('is-airer', isCoverAirer),
                      coverVisualElement.classList.add('direction-' + coverDirection),
                      coverVisualElement.append(
                        coverWindowIcon,
                        coverRailIcon,
                        coverLeftPanelIcon,
                        coverRightPanelIcon,
                        coverSlatsBox,
                      ),
                      isCoverAirer && createAirerVisual(coverVisualElement)
                    const syncAirerLight = (nextAirerLightState = coverAirerLightState) => {
                      if (!isCoverAirer) return
                      coverAirerLightState = nextAirerLightState || coverAirerLightState
                      const isCoverAirerLightUnavailable =
                          !coverAirerLightEntityId ||
                          ['unknown', 'unavailable'].includes(String(coverAirerLightState?.state || 'unknown')),
                        isCoverAirerLightOn = coverAirerLightState?.state === 'on'
                      coverVisualElement.classList.toggle(
                        'is-light-on',
                        isCoverAirerLightOn && !isCoverAirerLightUnavailable,
                      ),
                        coverVisualElement.classList.toggle('is-light-unavailable', isCoverAirerLightUnavailable),
                        (coverVisualElement.disabled = isCustomPopupPreview || isCoverAirerLightUnavailable),
                        coverVisualElement.setAttribute(
                          'aria-pressed',
                          String(isCoverAirerLightOn && !isCoverAirerLightUnavailable),
                        ),
                        coverVisualElement.setAttribute(
                          'aria-label',
                          isCoverAirerLightUnavailable
                            ? '晾衣机灯光实体不可用'
                            : '晾衣机灯光' + (isCoverAirerLightOn ? '已开启，点击关闭' : '已关闭，点击开启'),
                        )
                    }
                    syncAirerLight()
                    let airerCurrentPosition = 0
                    const coverAirerPositionCalibration = airerPositionCalibration(
                        this.entityMetadata,
                        this.deviceMetadata,
                        entityId,
                      ),
                      syncAirerVisual = ({
                        position: airerVisualPosition = 0,
                        state: airerEntityState = '',
                        tiltEndpoints: coverTiltEndpointsValue = undefined,
                      }: any = {}) => {
                        const clampedAirerPosition = Math.max(0, Math.min(100, Number(airerVisualPosition) || 0)),
                          coverDisplayState = coverPresentationState(
                            {
                              state: airerEntityState,
                              attributes: {
                                current_position: clampedAirerPosition,
                              },
                            },
                            isCoverMotorReversed,
                          ),
                          coverPhysicalState = physicalCoverState(
                            airerEntityState || currentCoverState?.state,
                            isCoverMotorReversed,
                          ),
                          isCoverFullyOpen = coverPhysicalState === 'open' || coverPhysicalState === 'opening'
                        ;(airerCurrentPosition = clampedAirerPosition),
                          coverVisualElement.style.setProperty('--hb-cover-open-position', clampedAirerPosition + '%'),
                          coverVisualElement.style.setProperty(
                            '--hb-airer-drop',
                            airerVisualDrop(clampedAirerPosition) + 'px',
                          ),
                          coverVisualElement.style.setProperty(
                            '--hb-cover-panel-width',
                            45.9 - clampedAirerPosition * 0.331 + '%',
                          ),
                          coverVisualElement.style.setProperty(
                            '--hb-cover-single-panel-width',
                            91.8 - clampedAirerPosition * 0.79 + '%',
                          ),
                          paintCoverSlats(coverVisualElement, clampedAirerPosition, coverTiltEndpointsValue),
                          coverVisualElement.classList.toggle(
                            'is-open',
                            isDreamCurtain
                              ? isCoverFullyOpen
                              : coverDisplayState === 'open' || coverDisplayState === 'opening',
                          ),
                          coverVisualElement.classList.toggle(
                            'is-moving',
                            airerEntityState === 'opening' || airerEntityState === 'closing',
                          ),
                          coverVisualElement.setAttribute(
                            'aria-pressed',
                            String(
                              isDreamCurtain
                                ? isCoverFullyOpen
                                : coverDisplayState === 'open' || coverDisplayState === 'opening',
                            ),
                          ),
                          isCoverAirer
                            ? (popupModuleStatus.textContent =
                                entityStateText(coverDisplayState) || Math.round(clampedAirerPosition) + '%')
                            : isDreamCurtain
                              ? (popupModuleStatus.textContent = dreamCurtainStatusText(
                                  airerEntityState || currentCoverState?.state,
                                  clampedAirerPosition,
                                  isCoverMotorReversed,
                                ))
                              : (popupModuleStatus.textContent =
                                  {
                                    open: '已打开',
                                    closed: '已关闭',
                                    opening: '正在打开',
                                    closing: '正在关闭',
                                  }[coverDisplayState] || Math.round(clampedAirerPosition) + '%'),
                          popupModuleStatus.classList.toggle(
                            'is-live',
                            isDreamCurtain
                              ? isCoverFullyOpen
                              : coverDisplayState === 'open' || coverDisplayState === 'opening',
                          ),
                          isCoverAirer ||
                            coverVisualElement.setAttribute(
                              'aria-label',
                              isDreamCurtain
                                ? '' +
                                    popupModuleTitle.textContent +
                                    dreamCurtainStatusText(
                                      airerEntityState || currentCoverState?.state,
                                      clampedAirerPosition,
                                      isCoverMotorReversed,
                                    )
                                : '' +
                                    popupModuleTitle.textContent +
                                    (coverDisplayState === 'open' || coverDisplayState === 'opening'
                                      ? '已打开，点击关闭'
                                      : '已关闭，点击打开'),
                            )
                      },
                      coverDetailsControls = this.createCoverDetailsControls(entityId, popupEntityState, {
                        interactive: !isCustomPopupPreview,
                        dream: isDreamCurtain,
                        airer: isCoverAirer,
                        tilt: isTiltSupported,
                        motorReversed: isCoverMotorReversed,
                        positionState: coverPositionStateValue,
                        positionCommandEntityId: coverPositionEntityId,
                        positionCommandState: coverCommandStateValue,
                        motorState: airerMotorStateValue,
                        airerActionEntityIds: entries,
                        positionCalibration: coverAirerPositionCalibration,
                        onVisualChange: syncAirerVisual,
                        onCurtainPositionChange: ({
                          retracted: isCurtainFolded,
                          moving: isAirerCurtainMoving,
                        }: any) => {
                          coverVisualElement.classList.toggle('is-curtain-retracted', isCurtainFolded),
                            coverVisualElement.classList.toggle('is-curtain-moving', isAirerCurtainMoving),
                            (coverVisualElement.dataset.curtainRetracted = String(isCurtainFolded)),
                            isDreamCurtain &&
                              ((popupModuleStatus.textContent = dreamCurtainStatusFromRetraction(
                                isCurtainFolded,
                                isAirerCurtainMoving,
                                airerCurrentPosition,
                              )),
                              popupModuleStatus.classList.toggle('is-live', isCurtainFolded))
                        },
                      })
                    let isCoverTogglePending = false
                    coverVisualElement.addEventListener('click', async () => {
                      if (isCustomPopupPreview || isCoverTogglePending) return
                      if (
                        ((isCoverTogglePending = true),
                        coverVisualElement.setAttribute('aria-busy', 'true'),
                        isCoverAirer)
                      ) {
                        const previousAirerLightState = coverAirerLightState
                        syncAirerLight({
                          ...(coverAirerLightState || {}),
                          state: coverAirerLightState?.state === 'on' ? 'off' : 'on',
                        })
                        try {
                          await this.callEntityService('homeassistant', 'toggle', coverAirerLightEntityId)
                        } catch (coverToggleError: any) {
                          syncAirerLight(previousAirerLightState), this.options.onError?.(coverToggleError)
                        } finally {
                          ;(isCoverTogglePending = false), coverVisualElement.removeAttribute('aria-busy')
                        }
                        return
                      }
                      const initialCoverPosition = airerCurrentPosition,
                        nextCurtainRetracted =
                          coverDetailsControls.isDreamCurtainRetracted?.() ??
                          coverVisualElement.dataset.curtainRetracted === 'true',
                        isCoverClosed = initialCoverPosition > COVER_CLOSED_POSITION_EPSILON
                      isDreamCurtain
                        ? coverDetailsControls.beginDreamCurtainMotion?.(!nextCurtainRetracted)
                        : coverDetailsControls.beginCoverMotion?.(
                            isCoverClosed ? 0 : 100,
                            isCoverClosed ? 'closing' : 'opening',
                          )
                      try {
                        await this.callEntityService(
                          'cover',
                          isDreamCurtain
                            ? dreamCurtainToggleService(
                                nextCurtainRetracted,
                                closeServiceByDirection,
                                openServiceByDirection,
                              )
                            : isCoverClosed
                              ? openServiceByDirection
                              : closeServiceByDirection,
                          entityId,
                        )
                      } catch (coverPositionError: any) {
                        isDreamCurtain
                          ? (coverDetailsControls.cancelDreamCurtainMotion?.(),
                            coverDetailsControls.setDreamCurtainRetracted?.(nextCurtainRetracted, false))
                          : coverDetailsControls.cancelCoverMotion?.(),
                          coverDetailsControls.syncCoverState?.(currentCoverState),
                          this.options.onError?.(coverPositionError)
                      } finally {
                        ;(isCoverTogglePending = false), coverVisualElement.removeAttribute('aria-busy')
                      }
                    }),
                      registerPopupStateHandler(entityId, (coverSyncStateArg: any) => {
                        ;(currentCoverState = coverSyncStateArg),
                          coverDetailsControls.syncCoverState?.(coverSyncStateArg)
                      }),
                      coverAirerLightEntityId && registerPopupStateHandler(coverAirerLightEntityId, syncAirerLight),
                      coverPositionCommandEntityId &&
                        registerPopupStateHandler(coverPositionCommandEntityId, (popupCoverCommandArg: any) =>
                          coverDetailsControls.syncCoverPositionState?.(popupCoverCommandArg),
                        ),
                      coverPositionEntityId &&
                        registerPopupStateHandler(coverPositionEntityId, (popupCoverPositionStateArg: any) => {
                          coverDetailsControls.syncCoverPositionCommandState?.(popupCoverPositionStateArg),
                            coverPositionCommandEntityId ||
                              coverDetailsControls.syncCoverPositionState?.(popupCoverPositionStateArg)
                        }),
                      airerMotorEntityId &&
                        registerPopupStateHandler(airerMotorEntityId, (airerMotorStateArg: any) =>
                          coverDetailsControls.syncAirerMotorState?.(airerMotorStateArg),
                        ),
                      popupCleanupCallbacks.push(() => coverDetailsControls.cleanupCoverDetails?.()),
                      coverLayoutBox.append(coverVisualElement, coverDetailsControls),
                      popupModuleSection.append(coverLayoutBox)
                  } else {
                    if (moduleDeviceProfile.type === 'air-purifier') {
                      let airPurifierSnapshot = popupEntityState || {
                        entityId: entityId,
                        state: 'unknown',
                        attributes: {} as Record<string, any>,
                      }
                      const popupAirPurifierVisualElement = document.createElement('button')
                      ;(popupAirPurifierVisualElement.type = 'button'),
                        (popupAirPurifierVisualElement.className =
                          'hb-air-purifier-visual hb-custom-air-purifier-visual'),
                        (popupAirPurifierVisualElement.inert = isCustomPopupPreview),
                        popupAirPurifierVisualElement.setAttribute('aria-disabled', String(isCustomPopupPreview))
                      const popupPurifierAuraIcon = domElement(document, 'i', 'hb-air-purifier-visual-aura')
                      const popupPurifierAirflowIcon = domElement(document, 'span', 'hb-air-purifier-visual-airflow')
                      for (
                        let popupPurifierAirflowIndex = 0;
                        popupPurifierAirflowIndex < 4;
                        popupPurifierAirflowIndex += 1
                      )
                        popupPurifierAirflowIcon.append(document.createElement('i'))
                      const popupPurifierBodyIcon = domElement(document, 'span', 'hb-air-purifier-visual-body')
                      const popupPurifierTopIcon = domElement(document, 'i', 'hb-air-purifier-visual-top')
                      const popupPurifierVentIcon = domElement(document, 'i', 'hb-air-purifier-visual-vent')
                      const popupPurifierDisplayIcon = domElement(document, 'span', 'hb-air-purifier-visual-display')
                      const popupPurifierDisplayLabel = document.createElement('strong')
                      popupPurifierDisplayIcon.append(popupPurifierDisplayLabel),
                        popupPurifierBodyIcon.append(
                          popupPurifierTopIcon,
                          popupPurifierVentIcon,
                          popupPurifierDisplayIcon,
                        ),
                        popupAirPurifierVisualElement.append(
                          popupPurifierAuraIcon,
                          popupPurifierAirflowIcon,
                          popupPurifierBodyIcon,
                        )
                      const purifierControls = this.createCapabilityDetailsControls(entityId, airPurifierSnapshot, {
                          interactive: !isCustomPopupPreview,
                          variant: 'air-purifier',
                        }),
                        popupPurifierLayoutBox = document.createElement('div')
                      popupPurifierLayoutBox.className = 'hb-air-purifier-layout hb-custom-air-purifier-layout'
                      const popupPurifierSummarySection = domElement(document, 'section', 'hb-air-purifier-summary')
                      const popupPurifierGaugeWrapElement = domElement(document, 'div', 'hb-air-purifier-gauge-wrap')
                      const popupPurifierGaugeBox = domElement(document, 'div', 'hb-air-purifier-gauge is-quality')
                      const popupPurifierGaugeOrbitIcon = domElement(document, 'i', 'hb-air-purifier-gauge-orbit')
                      const popupPurifierArcStartIcon = domElement(document, 'i', 'hb-air-purifier-arc-cap start')
                      const popupPurifierArcEndIcon = domElement(document, 'i', 'hb-air-purifier-arc-cap end')
                      const popupPurifierGaugeContentElement = document.createElement('div')
                      popupPurifierGaugeContentElement.className = 'hb-air-purifier-gauge-content'
                      const popupPurifierQualityCaption = domElement(document, 'small', null, '室内空气质量')
                      const popupPurifierQualityValueElement = document.createElement('strong'),
                        popupPurifierQualityNumberElement = document.createElement('span'),
                        popupPurifierDeviceStatus = document.createElement('span')
                      ;(popupPurifierDeviceStatus.textContent = '设备状态 --'),
                        popupPurifierQualityValueElement.append(popupPurifierQualityNumberElement),
                        popupPurifierGaugeContentElement.append(
                          popupPurifierQualityCaption,
                          popupPurifierQualityValueElement,
                          popupPurifierDeviceStatus,
                        ),
                        popupPurifierGaugeBox.append(
                          popupPurifierArcStartIcon,
                          popupPurifierArcEndIcon,
                          popupPurifierGaugeContentElement,
                        ),
                        popupPurifierGaugeWrapElement.append(popupPurifierGaugeOrbitIcon, popupPurifierGaugeBox)
                      const popupPurifierControlsSection = document.createElement('section')
                      ;(popupPurifierControlsSection.className = 'hb-air-purifier-controls-pane'),
                        popupPurifierControlsSection.append(purifierControls)
                      const popupMetricLabels = {
                          pm25: 'PM2.5',
                          pm10: 'PM10',
                          filterLife: '滤芯寿命',
                          filterLeftTime: '滤芯剩余时间',
                          hcho: '甲醛',
                          temperature: '温度',
                          humidity: '湿度',
                        },
                        airPurifierMetricCandidates = [
                          {
                            role: 'pm25',
                            ids: [popupDeviceProfile?.roles?.pm25],
                          },
                          {
                            role: 'pm10',
                            ids: [popupDeviceProfile?.roles?.pm10],
                          },
                          {
                            role: 'filterLife',
                            ids: [popupDeviceProfile?.roles?.filterLife, popupDeviceProfile?.roles?.filterLeftTime],
                          },
                          {
                            role: 'hcho',
                            ids: [popupDeviceProfile?.roles?.hcho],
                          },
                          {
                            role: 'temperature',
                            ids: [popupDeviceProfile?.roles?.temperature],
                          },
                          {
                            role: 'humidity',
                            ids: [popupDeviceProfile?.roles?.humidity],
                          },
                        ].map((metricCandidateEntry) => ({
                          ...metricCandidateEntry,
                          ids: metricCandidateEntry.ids.filter(Boolean),
                        })),
                        resolveEntityStateById = (resolveStateEntityId: any) => {
                          const stateForEntity = this.states.get(resolveStateEntityId)
                          return stateForEntity?.newState || stateForEntity || null
                        },
                        hasStateForEntity = (candidateEntityId: any) => {
                          const resolvedStateValue = resolveEntityStateById(candidateEntityId)
                          return (
                            resolvedStateValue &&
                            !['unknown', 'unavailable'].includes(
                              String(resolvedStateValue.state || '').toLowerCase(),
                            ) &&
                            Number.isFinite(Number(resolvedStateValue.state))
                          )
                        },
                        metricCandidates = airPurifierMetricCandidates
                          .map((metricCandidateGroup) => ({
                            ...metricCandidateGroup,
                            id:
                              metricCandidateGroup.ids.find((candidateId) => hasStateForEntity(candidateId)) ||
                              metricCandidateGroup.ids.find((knownEntityId) => this.entityMetadata.has(knownEntityId)),
                          }))
                          .filter((metricCandidateFilter) => metricCandidateFilter.id)
                          .slice(0, 3),
                        popupSecondaryMetricsElement = document.createElement('div')
                      popupSecondaryMetricsElement.className =
                        'hb-air-purifier-secondary-metrics hb-custom-air-purifier-metrics'
                      for (const popupMetricEntry of metricCandidates) {
                        const popupMetricMetadata = this.entityMetadata.get(popupMetricEntry.id),
                          popupMetricRow = document.createElement('div')
                        popupMetricRow.className =
                          'hb-air-purifier-secondary-metric hb-air-purifier-secondary-metric--' + popupMetricEntry.role
                        const popupMetricLabel = document.createElement('small')
                        popupMetricLabel.textContent =
                          (popupMetricLabels as any)[popupMetricEntry.role] || popupMetricEntry.role
                        const popupMetricValueElement = document.createElement('strong')
                        popupMetricRow.append(popupMetricLabel, popupMetricValueElement),
                          popupSecondaryMetricsElement.append(popupMetricRow)
                        const syncPopupMetric = (popupMetricState: any) => {
                          popupMetricValueElement.textContent = ['unknown', 'unavailable'].includes(
                            String(popupMetricState?.state || '').toLowerCase(),
                          )
                            ? '--'
                            : (
                                (popupMetricState?.state ?? '--') +
                                ' ' +
                                (popupMetricState?.attributes?.unit_of_measurement ||
                                  popupMetricMetadata?.unitOfMeasurement ||
                                  '')
                              ).trim()
                        }
                        syncPopupMetric(resolveEntityStateById(popupMetricEntry.id)),
                          registerPopupStateHandler(popupMetricEntry.id, syncPopupMetric)
                      }
                      const airQualityRoleEntityId = popupDeviceProfile?.roles?.airQuality,
                        particulateRoleEntityId = popupDeviceProfile?.roles?.pm25,
                        syncPopupAirQuality = () => {
                          const airQualityStateValue = resolveEntityStateById(airQualityRoleEntityId),
                            particulateStateValue = resolveEntityStateById(particulateRoleEntityId),
                            { text: airQualityDisplayText, level: popupQualityLevel } = resolveAirQualityDisplay({
                              airQualityText: airQualityStateValue?.state,
                              pm25Value: particulateStateValue?.state,
                            }),
                            { accent: popupPurifierAccent, soft: popupPurifierAccentSoft } =
                              AIR_QUALITY_ACCENTS[popupQualityLevel]
                          ;(popupPurifierQualityNumberElement.textContent = airQualityDisplayText || '--'),
                            popupPurifierGaugeBox.style.setProperty(
                              '--hb-air-purifier-progress',
                              AIR_QUALITY_GAUGE_PROGRESS[popupQualityLevel] + '%',
                            ),
                            popupPurifierGaugeBox.classList.toggle('is-warning', popupQualityLevel === 'warning'),
                            popupPurifierGaugeBox.classList.toggle('is-poor', popupQualityLevel === 'poor'),
                            popupModuleSection.style.setProperty('--hb-air-purifier-accent', popupPurifierAccent),
                            popupModuleSection.style.setProperty(
                              '--hb-air-purifier-accent-soft',
                              popupPurifierAccentSoft,
                            )
                        }
                      airQualityRoleEntityId && registerPopupStateHandler(airQualityRoleEntityId, syncPopupAirQuality),
                        particulateRoleEntityId &&
                          particulateRoleEntityId !== airQualityRoleEntityId &&
                          registerPopupStateHandler(particulateRoleEntityId, syncPopupAirQuality),
                        syncPopupAirQuality()
                      const syncPopupPurifierState = (nextPopupPurifierState = airPurifierSnapshot) => {
                        airPurifierSnapshot = nextPopupPurifierState || airPurifierSnapshot
                        const lowerCase6 = String(airPurifierSnapshot?.state || '').toLowerCase(),
                          isPopupPurifierUnavailable = ['unknown', 'unavailable'].includes(lowerCase6),
                          isPopupPurifierOn = !isPopupPurifierUnavailable && lowerCase6 !== 'off'
                        ;(popupPurifierDisplayLabel.textContent = isPopupPurifierOn ? 'ON' : 'OFF'),
                          popupAirPurifierVisualElement.classList.toggle('is-on', isPopupPurifierOn),
                          popupAirPurifierVisualElement.classList.toggle('is-unavailable', isPopupPurifierUnavailable),
                          popupAirPurifierVisualElement.setAttribute('aria-pressed', String(isPopupPurifierOn)),
                          popupAirPurifierVisualElement.setAttribute(
                            'aria-label',
                            '' +
                              popupModuleTitle.textContent +
                              (isPopupPurifierOn ? '已开启，点击关闭' : '已关闭，点击开启'),
                          ),
                          (popupModuleStatus.textContent = isPopupPurifierUnavailable
                            ? '当前不可用'
                            : isPopupPurifierOn
                              ? '已开启'
                              : '已关闭'),
                          popupModuleStatus.classList.toggle('is-live', isPopupPurifierOn),
                          (popupPurifierDeviceStatus.textContent = isPopupPurifierUnavailable
                            ? '设备不可用'
                            : isPopupPurifierOn
                              ? '净化中'
                              : '已关闭'),
                          popupPurifierGaugeBox.classList.toggle('is-running', isPopupPurifierOn),
                          popupPurifierGaugeOrbitIcon.classList.toggle('is-running', isPopupPurifierOn),
                          purifierControls.syncCapabilityState?.(airPurifierSnapshot)
                      }
                      syncPopupPurifierState()
                      let isPopupPurifierPending = false
                      popupAirPurifierVisualElement.addEventListener('click', async () => {
                        if (
                          isCustomPopupPreview ||
                          isPopupPurifierPending ||
                          ['unknown', 'unavailable'].includes(String(airPurifierSnapshot?.state || '').toLowerCase())
                        )
                          return
                        ;(isPopupPurifierPending = true),
                          popupAirPurifierVisualElement.setAttribute('aria-busy', 'true')
                        const previousPopupPurifierState = airPurifierSnapshot,
                          isPopupPurifierOff = String(previousPopupPurifierState?.state || '').toLowerCase() === 'off'
                        syncPopupPurifierState({
                          ...previousPopupPurifierState,
                          state: isPopupPurifierOff ? 'on' : 'off',
                        })
                        try {
                          await this.callEntityService('fan', isPopupPurifierOff ? 'turn_on' : 'turn_off', entityId)
                        } catch (popupPurifierError: any) {
                          syncPopupPurifierState(previousPopupPurifierState), this.options.onError?.(popupPurifierError)
                        } finally {
                          ;(isPopupPurifierPending = false), popupAirPurifierVisualElement.removeAttribute('aria-busy')
                        }
                      }),
                        registerPopupStateHandler(entityId, syncPopupPurifierState),
                        popupModuleHeading.append(popupAirPurifierVisualElement),
                        popupPurifierSummarySection.append(popupPurifierGaugeWrapElement, popupSecondaryMetricsElement),
                        popupPurifierLayoutBox.append(popupPurifierSummarySection, popupPurifierControlsSection),
                        popupModuleSection.append(popupPurifierLayoutBox)
                    } else {
                      if (moduleDeviceProfile.type === 'media-player') {
                        ;(popupModuleTitle.textContent = popupModuleDialogTitle(
                          moduleDeviceProfile,
                          popupEntityState,
                          '媒体',
                        )),
                          popupModuleSection.classList.add('hb-media-player-details')
                        const popupMediaSpeakerVisualElement = document.createElement('div')
                        ;(popupMediaSpeakerVisualElement.className = 'hb-media-speaker-visual'),
                          popupMediaSpeakerVisualElement.setAttribute('aria-hidden', 'true'),
                          popupMediaSpeakerVisuals.push(popupMediaSpeakerVisualElement)
                        const popupSpeakerBodyIcon = domElement(document, 'i', 'hb-media-speaker-body')
                        const popupSpeakerArtworkImage = document.createElement('img')
                        ;(popupSpeakerArtworkImage.className = 'hb-media-speaker-artwork'),
                          (popupSpeakerArtworkImage.alt = ''),
                          (popupSpeakerArtworkImage.hidden = true)
                        const popupSpeakerLightIcon = document.createElement('i')
                        ;(popupSpeakerLightIcon.className = 'hb-media-speaker-light'),
                          popupMediaSpeakerVisualElement.append(
                            popupSpeakerBodyIcon,
                            popupSpeakerArtworkImage,
                            popupSpeakerLightIcon,
                          ),
                          popupModuleHeading.append(popupMediaSpeakerVisualElement)
                        const popupMediaBody: any = document.createElement('div')
                        popupMediaBody.className = 'hb-media-player-details-body hb-custom-media-player-body'
                        const popupNowPlayingSection: any = document.createElement('section')
                        popupNowPlayingSection.className = 'hb-media-player-now-playing'
                        const popupMediaArtworkImage = document.createElement('img')
                        ;(popupMediaArtworkImage.className = 'hb-media-player-artwork'),
                          (popupMediaArtworkImage.alt = ''),
                          (popupMediaArtworkImage.hidden = true)
                        const popupMediaCopyBox = domElement(document, 'div', 'hb-media-player-copy')
                        const popupMediaTitleLabel = document.createElement('strong'),
                          popupMediaSubtitleLabel = document.createElement('span'),
                          popupMediaProgressRow = document.createElement('div')
                        ;(popupMediaProgressRow.className = 'hb-media-player-progress'),
                          (popupMediaProgressRow.hidden = true)
                        const popupMediaProgressBar = document.createElement('progress')
                        ;(popupMediaProgressBar.max = 1), (popupMediaProgressBar.value = 0)
                        const popupMediaTimeRow = document.createElement('span'),
                          popupMediaElapsedLabel = document.createElement('time'),
                          popupMediaDurationLabel = document.createElement('time')
                        popupMediaTimeRow.append(popupMediaElapsedLabel, popupMediaDurationLabel),
                          popupMediaProgressRow.append(popupMediaProgressBar, popupMediaTimeRow),
                          popupMediaCopyBox.append(
                            popupMediaTitleLabel,
                            popupMediaSubtitleLabel,
                            popupMediaProgressRow,
                          ),
                          popupNowPlayingSection.append(popupMediaArtworkImage, popupMediaCopyBox)
                        const popupMediaActionsRow = domElement(document, 'div', 'hb-media-player-actions')
                        const syncPopupPlaybackActions = createMediaPlaybackActions(popupMediaActionsRow, {
                            preview: isCustomPopupPreview,
                            send: (service: string) => this.callEntityService('media_player', service, entityId),
                            onError: (error: unknown) => this.options.onError?.(error),
                          }),
                          mediaBrowserControl2 = this.createMediaBrowserControl(entityId, {
                            preview: isCustomPopupPreview,
                          })
                        popupCleanupCallbacks.push(() => mediaBrowserControl2.cleanup?.())
                        const popupMediaVolumeSection = domElement(document, 'section', 'hb-capability-range-group')
                        const popupMediaVolumeHeading = domElement(document, 'div', 'hb-capability-range-heading')
                        const popupMediaVolumeTitle = domElement(document, 'strong', null, '音量')
                        const popupMediaVolumeOutputElement = document.createElement('output')
                        popupMediaVolumeHeading.append(popupMediaVolumeTitle, popupMediaVolumeOutputElement)
                        const popupMediaVolumeSlider = document.createElement('input')
                        ;(popupMediaVolumeSlider.type = 'range'),
                          /* 统一滑条观感由 main.css 的 `hos-range-ui` 提供。 */
                          popupMediaVolumeSlider.classList.add('hos-range-ui'),
                          (popupMediaVolumeSlider.min = '0'),
                          (popupMediaVolumeSlider.max = '1'),
                          (popupMediaVolumeSlider.step = '.01'),
                          (popupMediaVolumeSlider.disabled = isCustomPopupPreview),
                          popupMediaVolumeSection.append(popupMediaVolumeHeading, popupMediaVolumeSlider)
                        let popupArtworkUrl = '',
                          popupMediaDuration: any = null,
                          popupInitialPosition = 0,
                          popupPlaybackUpdatedAtMs: any = null,
                          isPopupVolumeDragging = false,
                          popupVolumeLevel: any = null,
                          popupDraggingValue: any = null,
                          popupLastCommittedVolume: any = null,
                          popupPendingVolume: any = null,
                          isPopupVolumeSyncing = false,
                          popupVolumeCommitTimer: any = null,
                          popupVolumeSyncTimer: any = null
                        const formatPopupMediaTime = (popupSecondsValue: any) => {
                            const popupWholeSeconds = Math.max(0, Math.floor(Number(popupSecondsValue) || 0))
                            return (
                              Math.floor(popupWholeSeconds / 60) + ':' + String(popupWholeSeconds % 60).padStart(2, '0')
                            )
                          },
                          popupMediaPositionTick = () => {
                            if (!Number.isFinite(popupMediaDuration) || popupMediaDuration <= 0) {
                              popupMediaProgressRow.hidden = true
                              return
                            }
                            let popupMediaPositionSeconds = Number.isFinite(popupInitialPosition)
                              ? popupInitialPosition
                              : 0
                            isPopupVolumeDragging &&
                              Number.isFinite(popupPlaybackUpdatedAtMs) &&
                              (popupMediaPositionSeconds += Math.max(
                                0,
                                (Date.now() - popupPlaybackUpdatedAtMs) / 1000,
                              )),
                              (popupMediaPositionSeconds = Math.max(
                                0,
                                Math.min(popupMediaDuration, popupMediaPositionSeconds),
                              )),
                              (popupMediaProgressRow.hidden = false),
                              (popupMediaProgressBar.max = popupMediaDuration),
                              (popupMediaProgressBar.value = popupMediaPositionSeconds),
                              (popupMediaElapsedLabel.textContent = formatPopupMediaTime(popupMediaPositionSeconds)),
                              (popupMediaDurationLabel.textContent = formatPopupMediaTime(popupMediaDuration))
                          },
                          mediaPositionTimer = window.setInterval(popupMediaPositionTick, 1000)
                        popupCleanupCallbacks.push(() => {
                          window.clearInterval(mediaPositionTimer),
                            window.clearTimeout(popupVolumeCommitTimer),
                            window.clearTimeout(popupVolumeSyncTimer)
                        }),
                          popupMediaArtworkImage.addEventListener('error', () => {
                            ;(popupMediaArtworkImage.hidden = true),
                              popupNowPlayingSection.classList.remove('has-artwork')
                          }),
                          popupMediaArtworkImage.addEventListener('load', () => {
                            ;(popupMediaArtworkImage.hidden = false),
                              popupNowPlayingSection.classList.add('has-artwork')
                          }),
                          popupSpeakerArtworkImage.addEventListener('error', () => {
                            ;(popupSpeakerArtworkImage.hidden = true),
                              popupMediaSpeakerVisualElement.classList.remove('has-artwork')
                          }),
                          popupSpeakerArtworkImage.addEventListener('load', () => {
                            ;(popupSpeakerArtworkImage.hidden = false),
                              popupMediaSpeakerVisualElement.classList.add('has-artwork')
                          })
                        const isPopupVolumeClose = (popupLeftVolume: any, popupRightVolume: any) =>
                            Number.isFinite(popupLeftVolume) &&
                            Number.isFinite(popupRightVolume) &&
                            Math.abs(popupLeftVolume - popupRightVolume) <= 0.005,
                          applyPopupVolume = (popupRawVolume: any) => {
                            ;(popupVolumeLevel = Math.max(0, Math.min(1, Number(popupRawVolume) || 0))),
                              (popupMediaVolumeSlider.value = String(popupVolumeLevel)),
                              syncHtmlRangeProgress(popupMediaVolumeSlider),
                              (popupMediaVolumeOutputElement.textContent = Math.round(popupVolumeLevel * 100) + '%')
                          },
                          commitPopupVolume = async () => {
                            if (
                              (window.clearTimeout(popupVolumeCommitTimer),
                              (popupVolumeCommitTimer = null),
                              isPopupVolumeSyncing || popupPendingVolume === null)
                            )
                              return
                            const popupCommittedVolume = popupPendingVolume
                            ;(popupPendingVolume = null), (isPopupVolumeSyncing = true)
                            try {
                              await this.callEntityService('media_player', 'volume_set', entityId, {
                                volume_level: popupCommittedVolume,
                              })
                            } catch (popupVolumeError: any) {
                              ;(popupPendingVolume = null),
                                (popupLastCommittedVolume = null),
                                window.clearTimeout(popupVolumeSyncTimer),
                                popupDraggingValue !== null && applyPopupVolume(popupDraggingValue),
                                this.options.onError?.(popupVolumeError)
                            } finally {
                              ;(isPopupVolumeSyncing = false),
                                popupPendingVolume !== null &&
                                  !isPopupVolumeClose(popupPendingVolume, popupCommittedVolume) &&
                                  (popupVolumeCommitTimer = window.setTimeout(commitPopupVolume, 140))
                            }
                          },
                          handlePopupVolumeChange = () => {
                            const popupNewVolumeLevel = Math.max(
                              0,
                              Math.min(1, Number(popupMediaVolumeSlider.value) || 0),
                            )
                            ;(popupLastCommittedVolume = popupNewVolumeLevel),
                              (popupPendingVolume = popupNewVolumeLevel),
                              window.clearTimeout(popupVolumeSyncTimer),
                              isPopupVolumeSyncing ||
                                (window.clearTimeout(popupVolumeCommitTimer),
                                (popupVolumeCommitTimer = window.setTimeout(commitPopupVolume, 120)))
                          }
                        popupMediaVolumeSlider.addEventListener('input', () =>
                          applyPopupVolume(popupMediaVolumeSlider.value),
                        ),
                          popupMediaVolumeSlider.addEventListener('change', handlePopupVolumeChange)
                        const syncPopupMediaState = (nextPopupMediaState: any) => {
                          const popupMediaAttributes = nextPopupMediaState?.attributes || {},
                            lowerCase7 = String(nextPopupMediaState?.state || 'unknown').toLowerCase()
                          mediaBrowserControl2.sync(nextPopupMediaState)
                          const popupMediaStateLabels = {
                            off: '已关闭',
                            on: '已开启',
                            idle: '空闲',
                            playing: '播放中',
                            paused: '已暂停',
                            buffering: '缓冲中',
                            standby: '待机',
                            unavailable: '不可用',
                            unknown: '未知状态',
                          }
                          ;(popupModuleStatus.textContent =
                            (popupMediaStateLabels as any)[lowerCase7] || nextPopupMediaState?.state || '未知状态'),
                            popupModuleStatus.classList.toggle('is-live', ['playing', 'paused'].includes(lowerCase7)),
                            (popupMediaTitleLabel.textContent =
                              popupMediaAttributes.media_title ||
                              popupMediaAttributes.media_series_title ||
                              popupMediaAttributes.app_name ||
                              popupMediaAttributes.source ||
                              '暂无播放内容'),
                            (popupMediaSubtitleLabel.textContent =
                              [popupMediaAttributes.media_artist, popupMediaAttributes.media_album_name]
                                .filter(Boolean)
                                .join(' · ') ||
                              popupMediaAttributes.media_content_type ||
                              '媒体播放器'),
                            syncPopupPlaybackActions(nextPopupMediaState),
                            popupMediaSpeakerVisualElement.classList.toggle('is-playing', lowerCase7 === 'playing'),
                            popupMediaSpeakerVisualElement.classList.toggle('is-paused', lowerCase7 === 'paused'),
                            popupMediaSpeakerVisualElement.classList.toggle(
                              'is-off',
                              ['off', 'unavailable', 'unknown'].includes(lowerCase7),
                            ),
                            (popupMediaDuration = Number.isFinite(Number(popupMediaAttributes.media_duration))
                              ? Number(popupMediaAttributes.media_duration)
                              : null),
                            (popupInitialPosition = Number.isFinite(Number(popupMediaAttributes.media_position))
                              ? Number(popupMediaAttributes.media_position)
                              : 0)
                          const popupPositionUpdatedAtMs = Date.parse(
                            String(popupMediaAttributes.media_position_updated_at || ''),
                          )
                          ;(popupPlaybackUpdatedAtMs = Number.isFinite(popupPositionUpdatedAtMs)
                            ? popupPositionUpdatedAtMs
                            : null),
                            (isPopupVolumeDragging = lowerCase7 === 'playing'),
                            popupMediaPositionTick()
                          const popupReportVolumeLevel = Number(popupMediaAttributes.volume_level)
                          popupMediaVolumeSlider.disabled =
                            isCustomPopupPreview || !mediaServiceAvailable(nextPopupMediaState, 'volume_set')
                          ;(popupMediaVolumeSection.hidden = !Number.isFinite(popupReportVolumeLevel)),
                            Number.isFinite(popupReportVolumeLevel) &&
                              (popupLastCommittedVolume === null
                                ? ((popupDraggingValue = popupReportVolumeLevel),
                                  applyPopupVolume(popupReportVolumeLevel))
                                : isPopupVolumeClose(popupReportVolumeLevel, popupLastCommittedVolume)
                                  ? ((popupDraggingValue = popupReportVolumeLevel),
                                    applyPopupVolume(popupLastCommittedVolume),
                                    window.clearTimeout(popupVolumeSyncTimer),
                                    (popupVolumeSyncTimer = window.setTimeout(() => {
                                      popupLastCommittedVolume = null
                                    }, 1800)))
                                  : window.clearTimeout(popupVolumeSyncTimer))
                          const popupCandidateArtworkUrl = revisionedMediaArtwork(
                            [
                              popupMediaAttributes.entity_picture_local,
                              popupMediaAttributes.entity_picture,
                              popupMediaAttributes.media_image_url,
                            ]
                              .map((popupRawArtworkUrl) => String(popupRawArtworkUrl || '').trim())
                              .find(
                                (popupArtworkPath) =>
                                  popupArtworkPath.startsWith('/api/media_player_proxy/') ||
                                  popupArtworkPath.startsWith('/api/image_proxy/'),
                              ) || '',
                            popupMediaAttributes,
                          )
                          popupCandidateArtworkUrl !== popupArtworkUrl &&
                            ((popupArtworkUrl = popupCandidateArtworkUrl),
                            (popupMediaArtworkImage.hidden = !popupArtworkUrl),
                            (popupSpeakerArtworkImage.hidden = !popupArtworkUrl),
                            popupNowPlayingSection.classList.toggle('has-artwork', !!popupArtworkUrl),
                            popupMediaSpeakerVisualElement.classList.toggle('has-artwork', !!popupArtworkUrl),
                            popupArtworkUrl
                              ? ((popupMediaArtworkImage.src = popupArtworkUrl),
                                (popupSpeakerArtworkImage.src = popupArtworkUrl))
                              : (popupMediaArtworkImage.removeAttribute('src'),
                                popupSpeakerArtworkImage.removeAttribute('src')))
                        }
                        popupNowPlayingSection.append(mediaBrowserControl2.root),
                          syncPopupMediaState(popupEntityState),
                          registerPopupStateHandler(entityId, syncPopupMediaState),
                          popupMediaBody.append(popupNowPlayingSection, popupMediaActionsRow, popupMediaVolumeSection),
                          popupControlPanels.push(mediaBrowserControl2.panel),
                          popupModuleSection.append(popupMediaBody)
                      } else {
                        const popupModuleStatusNote = domElement(document, 'p', 'hb-custom-popup-generic')
                        const syncPopupModuleStatus = (popupModuleStateArg: any) => {
                          popupModuleStatusNote.textContent = '当前状态：' + (popupModuleStateArg?.state ?? '暂无状态')
                        }
                        syncPopupModuleStatus(popupEntityState),
                          registerPopupStateHandler(entityId, syncPopupModuleStatus),
                          popupModuleSection.append(popupModuleStatusNote)
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    customPopupGrid.append(popupModuleSection)
  }
  if (!(customPopupModule.modules || []).length) {
    const popupEmptyNote = document.createElement('p')
    ;(popupEmptyNote.className = 'hb-custom-popup-generic'),
      (popupEmptyNote.textContent = '这个组合弹窗还没有添加模块。'),
      customPopupGrid.append(popupEmptyNote)
  }
  customPopupCard.append(customPopupHeading, customPopupGrid, ...popupControlPanels),
    customPopupDialog.append(customPopupCard)
  const customPopupOverlay = document.createElement('div')
  ;(customPopupOverlay.className =
    'hb-renderer-runtime-dialog-layer' + (this.options.editable ? '' : ' hb-runtime-no-select')),
    (customPopupOverlay.tabIndex = -1),
    (customPopupOverlay.dataset.runtimeDialogTheme = weatherSceneStyle(this.document, this.page)),
    customPopupOverlay.append(customPopupDialog),
    this.container.append(customPopupOverlay),
    (this.detailsDialog = customPopupDialog)
  const popupStructureKey = (popupStructureEntry: any) =>
      popupStructureEntry
        .map((popupStructureModule: any) => {
          const popupStructureProfile =
              popupStructureModule.type === 'electric-bed'
                ? this.deviceProfile(this.runtimeEntityId(popupStructureModule.entityId))
                : null,
            popupRoleIdAliases =
              popupStructureProfile?.deviceType === 'electric-bed' ? popupStructureProfile.roles || {} : {}
          return [
            popupStructureModule.id,
            popupStructureProfile?.deviceType || popupStructureModule.type || 'generic',
            'backrest',
            'leg',
            'waist',
            'mode',
            'memory1',
            'memory2',
          ]
            .map((popupRoleId) =>
              String(
                popupRoleId === popupStructureModule.id
                  ? popupStructureModule.id
                  : popupRoleIdAliases[popupRoleId] || '',
              ),
            )
            .join(':')
        })
        .join('|'),
    previousStructureKey = popupStructureKey(popupModules)
  ;(this.detailsStateSync = {
    dialog: customPopupDialog,
    handlers: stateHandlerByPopupEntityId,
    refreshHistory: () => popupRefreshCallbacks.forEach((popupRefreshCallback: any) => popupRefreshCallback()),
    refreshEntityCatalog: () => {
      this.detailsDialog !== customPopupDialog ||
        !customPopupDialog.open ||
        (popupStructureKey(popupModules) !== previousStructureKey &&
          this.showCustomPopup(customPopupModule, {
            preview: isCustomPopupPreview,
          }))
    },
  }),
    this.registerRuntimeDialogScale(customPopupOverlay, customPopupDialog, popupWidth, popupHeight),
    customPopupCloseButton.addEventListener('click', () => customPopupDialog.close()),
    this.bindRuntimeDialogOutsideDismiss(customPopupOverlay, customPopupDialog, customPopupCard),
    bindRuntimeDialogEscape(customPopupDialog, () => customPopupDialog.close()),
    customPopupDialog.addEventListener(
      'close',
      () => {
        for (const popupCleanupFn of popupCleanupCallbacks.splice(0)) popupCleanupFn()
        this.clearRuntimeDialogScale(customPopupDialog),
          this.detailsDialog === customPopupDialog && (this.detailsDialog = null),
          this.detailsStateSync?.dialog === customPopupDialog && (this.detailsStateSync = null),
          !this.replacingDocument &&
            this.activePopupId === String(customPopupModule?.id || '') &&
            ((this.activePopupId = null),
            (this.historyPopupGeneration += 1),
            this.connectRuntime(),
            this.refreshHistorySeries()),
          customPopupOverlay.remove()
      },
      { once: true },
    ),
    showRuntimeDialog(customPopupDialog),
    this.refreshHistorySeries()
  for (const popupSpeakerVisualElement of popupMediaSpeakerVisuals) {
    const mediaSpeakerAnimation = playMediaSpeakerEntrance(popupSpeakerVisualElement)
    mediaSpeakerAnimation && popupCleanupCallbacks.push(() => mediaSpeakerAnimation.cancel())
  }
  for (const popupEntranceTarget of popupEntranceTargets) {
    const popupEntranceAnimation = playFixedDeviceDropEntrance(popupEntranceTarget.visual, popupEntranceTarget)
    popupEntranceAnimation && popupCleanupCallbacks.push(() => popupEntranceAnimation.cancel())
  }
}

export function popupComponentForEntity(self: PanelRenderer, popupEntityId: any, popupLabel = '') {
  let resolvedEntityId = String(popupEntityId || ''),
    entityDomain = resolvedEntityId.split('.')[0]
  const targetDeviceProfile = self.deviceProfile(resolvedEntityId)
  targetDeviceProfile?.deviceType === 'air-purifier' &&
    targetDeviceProfile.roles?.fan &&
    entityDomain !== 'fan' &&
    ((resolvedEntityId = targetDeviceProfile.roles.fan), (entityDomain = 'fan'))
  const roleEntityId = targetDeviceProfile?.roles?.climate || targetDeviceProfile?.roles?.fan || ''
  ;['air-conditioner', 'bath-heater'].includes(targetDeviceProfile?.deviceType!) &&
    roleEntityId &&
    !['climate', 'light'].includes(entityDomain) &&
    ((resolvedEntityId = roleEntityId), (entityDomain = resolvedEntityId.split('.')[0]))
  const entityMetadataEntry = self.entityMetadata.get(resolvedEntityId)
  if (
    entityDomain === 'sensor' &&
    entityMetadataEntry?.deviceId &&
    ['state', 'status', 'task_status'].includes(entityMetadataEntry.translationKey)
  ) {
    const vacuumMetadataEntry = [...self.entityMetadata.values()].find(
      (metadataCandidate) =>
        metadataCandidate.deviceId === entityMetadataEntry.deviceId &&
        metadataCandidate.domain === 'vacuum' &&
        entityMetadataIsAvailable(metadataCandidate),
    )
    vacuumMetadataEntry?.entityId && ((resolvedEntityId = vacuumMetadataEntry.entityId), (entityDomain = 'vacuum'))
  }
  const popupComponentPayload =
    targetDeviceProfile?.deviceType === 'electric-bed'
      ? 'electric-bed'
      : targetDeviceProfile?.deviceType === 'air-purifier' && entityDomain === 'fan'
        ? 'air-purifier'
        : (['air-conditioner', 'bath-heater'].includes(targetDeviceProfile?.deviceType!) &&
              ['climate', 'fan'].includes(entityDomain)) ||
            entityDomain === 'climate'
          ? 'air-conditioner'
          : entityDomain === 'water_heater'
            ? 'water-heater'
            : entityDomain === 'camera'
              ? 'camera'
              : entityDomain === 'media_player'
                ? 'media-player'
                : ['fan', 'select', 'number', 'input_number'].includes(entityDomain)
                  ? 'device-button'
                  : ['light', 'switch', 'input_boolean'].includes(entityDomain)
                    ? 'icon-button'
                    : entityDomain === 'sensor'
                      ? 'line-chart'
                      : entityDomain === 'vacuum'
                        ? 'vacuum-control'
                        : 'device-button'
  return {
    id: 'popup-' + resolvedEntityId,
    type: popupComponentPayload,
    bindings: {
      entity: {
        entityId: resolvedEntityId,
      },
    },
    properties: {
      label: popupLabel || '',
      ...(['air-conditioner', 'bath-heater'].includes(targetDeviceProfile?.deviceType!)
        ? {
            deviceType: targetDeviceProfile!.deviceType,
          }
        : {}),
      ...(targetDeviceProfile?.deviceType === 'air-purifier'
        ? {
            deviceType: 'air-purifier',
          }
        : {}),
      ...(targetDeviceProfile?.deviceType === 'electric-bed'
        ? {
            deviceType: 'electric-bed',
          }
        : {}),
      ...(targetDeviceProfile?.coverKind
        ? {
            coverKind: targetDeviceProfile.coverKind,
          }
        : {}),
    },
    actions: {} as Record<string, any>,
  }
}
export function showActionPopup(
  self: PanelRenderer,
  popupComponent: any,
  popupActionRecord: any,
  {
    preview: isPopupPreview = false,
    calendarTrigger: popupCalendarTrigger,
    calendarActivation: popupCalendarActivation,
  }: {
    preview?: boolean
    calendarTrigger?: HTMLElement | null
    calendarActivation?: 'keyboard' | 'pointer'
  } = {},
) {
  const popupSourceMode = popupActionRecord?.data?.popupSource || 'current'
  // 万年历优先于天气/实体弹窗：开启 calendarEnabled 的时间/日期控件点开就是日历。
  if (popupSourceMode === 'current' && componentCalendarEnabled(popupComponent)) {
    self.showTimeCalendar(popupComponent, popupCalendarTrigger, popupCalendarActivation)
    return
  }
  // 天气控件必须在这里就分流：否则会继续走「按实体构造弹窗」，weather 域被映射成device-button，最终弹出的是普通实体详情而不是天气预报（同一分支）。
  if (
    popupSourceMode === 'current' &&
    popupComponent?.type === 'weather' &&
    popupComponent?.properties?.forecastEnabled === true
  ) {
    self.showWeatherForecast(popupComponent)
    return
  }
  if (popupSourceMode === 'custom') {
    const customPopupRecord = (self.document?.customPopups || []).find(
      (customPopupCandidate: any) => customPopupCandidate.id === popupActionRecord.data?.popupId,
    )
    if (!customPopupRecord) throw new Error('选择的组合弹窗不存在。')
    self.showCustomPopup(customPopupRecord, {
      preview: isPopupPreview,
    })
    return
  }
  const popupEntityIdValue = popupComponent?.bindings?.entity?.entityId,
    isPopupTypeSupported =
      String(popupEntityIdValue || '').split('.', 1)[0] === 'cover' ||
      ['camera', 'line-chart', 'air-conditioner', 'icon-button'].includes(popupComponent?.type)
  let popupComponentForEntity =
    popupSourceMode === 'entity'
      ? self.popupComponentForEntity(
          popupActionRecord.data?.entityId,
          // 卡片标题只用设备名：`sensor.xxx` 这类实体 ID 不进弹窗标题。
          componentDialogTitle(popupComponent, popupActionRecord.data?.title || ''),
        )
      : isPopupTypeSupported
        ? popupComponent
        : self.popupComponentForEntity(popupEntityIdValue, componentDialogTitle(popupComponent, ''))
  if (
    (popupSourceMode !== 'entity' &&
      popupComponentForEntity !== popupComponent &&
      popupComponent?.properties?.relatedEntities &&
      (popupComponentForEntity = {
        ...popupComponentForEntity,
        properties: {
          ...(popupComponentForEntity.properties || {}),
          relatedEntities: structuredClone(popupComponent.properties.relatedEntities),
        },
      }),
    !popupComponentForEntity?.bindings?.entity?.entityId)
  )
    throw new Error('该弹窗没有可用实体。')
  popupComponentForEntity.type === 'camera'
    ? self.showCameraPreview(popupComponentForEntity, {
        preview: isPopupPreview,
      })
    : self.showEntityDetails(popupComponentForEntity, {
        preview: isPopupPreview,
      })
}
export function showCapabilityDetails(
  self: PanelRenderer,
  capabilityComponent: any,
  { preview: isPreviewMode = false, title: dialogTitle = '' } = {},
) {
  const detailsEntityId = capabilityComponent.bindings?.entity?.entityId
  if (!detailsEntityId) throw new Error('该控件没有关联实体。')
  self.closeRuntimeDialog()
  const capabilityStateSnapshot = entityStateOrUnknown(self.states, detailsEntityId),
    capabilityDeviceProfile = self.deviceProfile(detailsEntityId),
    isAirPurifier = capabilityDeviceProfile?.deviceType === 'air-purifier',
    capabilityDialog = document.createElement('dialog')
  capabilityDialog.className =
    'hb-entity-details-dialog capability-details' + (isAirPurifier ? ' air-purifier-details' : '')
  const capabilityDialogCard = domElement(document, 'div', 'hb-entity-details-card')
  const capabilityDialogHeading = domElement(document, 'div', 'hb-entity-details-heading')
  const capabilityDialogTitleBox = document.createElement('div'),
    capabilityDialogTitle = document.createElement('strong')
  capabilityDialogTitle.textContent =
    dialogTitle ||
    capabilityComponent.properties?.label ||
    capabilityStateSnapshot.attributes?.friendly_name ||
    detailsEntityId
  capabilityDialog.setAttribute('aria-label', capabilityDialogTitle.textContent)
  capabilityDialog.setAttribute('aria-label', capabilityDialogTitle.textContent)
  const capabilityDialogStatus = document.createElement('span')
  ;(capabilityDialogStatus.textContent = capabilityStateSnapshot.state === 'unavailable' ? '当前不可用' : '设备控制'),
    capabilityDialogTitleBox.append(capabilityDialogTitle, capabilityDialogStatus)
  const capabilityDialogCloseButton = document.createElement('button')
  ;(capabilityDialogCloseButton.type = 'button'),
    (capabilityDialogCloseButton.textContent = '×'),
    capabilityDialogCloseButton.setAttribute('aria-label', '关闭弹窗'),
    capabilityDialogHeading.append(capabilityDialogTitleBox, capabilityDialogCloseButton)
  const capabilityDetailsBody = domElement(document, 'div', 'hb-capability-details-body')
  const capabilityDetailsControls = self.createCapabilityDetailsControls(detailsEntityId, capabilityStateSnapshot, {
    interactive: !isPreviewMode,
    variant: isAirPurifier ? 'air-purifier' : '',
  })
  capabilityDetailsBody.append(capabilityDetailsControls),
    capabilityDialogCard.append(capabilityDialogHeading, capabilityDetailsBody),
    capabilityDialog.append(capabilityDialogCard)
  const metricRoleLabels = {
      pm25: 'PM2.5',
      airQuality: '空气质量',
      temperature: '温度',
      humidity: '湿度',
      filterLife: '滤芯寿命',
    },
    metricEntries = isAirPurifier
      ? ['pm25', 'airQuality', 'temperature', 'humidity', 'filterLife']
          .map((deviceRoleName) => ({
            role: deviceRoleName,
            id: capabilityDeviceProfile.roles?.[deviceRoleName],
          }))
          .filter(({ id: metricEntityId }) => metricEntityId)
          .map(({ role: metricRole, id: metricId }) => ({
            role: metricRole,
            item: self.entityMetadata.get(metricId),
          }))
          .filter(
            ({ item: metricItem }) =>
              ['sensor', 'binary_sensor'].includes(metricItem?.domain) && entityMetadataIsAvailable(metricItem),
          )
          .slice(0, 5)
      : [],
    metricValueByEntityId = new Map()
  if (metricEntries.length) {
    const capabilityMetricsBox = domElement(document, 'div', 'hb-capability-metrics')
    for (const { role: metricRoleKey, item: metricEntity } of metricEntries) {
      const capabilityMetricRow = document.createElement('div')
      capabilityMetricRow.className = 'hb-capability-metric hb-capability-metric--' + metricRoleKey
      const metricRoleLabel = document.createElement('small')
      metricRoleLabel.textContent =
        (metricRoleLabels as any)[metricRoleKey] ||
        metricEntity.name ||
        metricEntity.originalName ||
        metricEntity.entityId
      const metricValueLabel = document.createElement('strong')
      capabilityMetricRow.append(metricRoleLabel, metricValueLabel),
        capabilityMetricsBox.append(capabilityMetricRow),
        metricValueByEntityId.set(metricEntity.entityId, metricValueLabel)
    }
    capabilityDetailsBody.prepend(capabilityMetricsBox)
  }
  const capabilityDialogOverlay = document.createElement('div')
  ;(capabilityDialogOverlay.className =
    'hb-renderer-runtime-dialog-layer' + (self.options.editable ? '' : ' hb-runtime-no-select')),
    (capabilityDialogOverlay.tabIndex = -1),
    (capabilityDialogOverlay.dataset.runtimeDialogTheme = weatherSceneStyle(self.document, self.page)),
    capabilityDialogOverlay.append(capabilityDialog),
    self.container.append(capabilityDialogOverlay),
    (self.detailsDialog = capabilityDialog)
  const syncCapabilityHandler = (capabilitySyncStateArg: any) => {
      capabilityDetailsControls.syncCapabilityState?.(capabilitySyncStateArg),
        (capabilityDialogStatus.textContent = ['unknown', 'unavailable'].includes(
          String(capabilitySyncStateArg?.state || '').toLowerCase(),
        )
          ? '当前不可用'
          : '设备控制')
    },
    capabilityHandlerByEntityId = new Map([[detailsEntityId, [syncCapabilityHandler]]])
  for (const { item: metricEntityItem } of metricEntries) {
    const syncMetricHandler = (metricState: any) => {
      const metricValueText = metricValueByEntityId.get(metricEntityItem.entityId)
      metricValueText &&
        (metricValueText.textContent =
          metricState?.state === 'unknown' || metricState?.state === 'unavailable'
            ? '--'
            : ((metricState?.state ?? '--') + ' ' + (metricState?.attributes?.unit_of_measurement || '')).trim())
    }
    syncMetricHandler(unwrappedEntityState(self.states, metricEntityItem.entityId)),
      capabilityHandlerByEntityId.set(metricEntityItem.entityId, [syncMetricHandler])
  }
  ;(self.detailsStateSync = {
    dialog: capabilityDialog,
    handlers: capabilityHandlerByEntityId,
  }),
    self.registerRuntimeDialogScale(
      capabilityDialogOverlay,
      capabilityDialog,
      isAirPurifier ? 620 : 560,
      isAirPurifier ? 560 : 500,
    ),
    capabilityDialogCloseButton.addEventListener('click', () => capabilityDialog.close()),
    self.bindRuntimeDialogOutsideDismiss(capabilityDialogOverlay, capabilityDialog, capabilityDialogCard),
    bindRuntimeDialogEscape(capabilityDialog, () => capabilityDialog.close()),
    capabilityDialog.addEventListener(
      'close',
      () => {
        capabilityDetailsControls.cleanupCapabilityDetails?.(),
          self.clearRuntimeDialogScale(capabilityDialog),
          self.detailsDialog === capabilityDialog && (self.detailsDialog = null),
          self.detailsStateSync?.dialog === capabilityDialog && (self.detailsStateSync = null),
          capabilityDialogOverlay.remove()
      },
      {
        once: true,
      },
    ),
    showRuntimeDialog(capabilityDialog)
}
export function showMediaPlayerDetails(
  self: PanelRenderer,
  mediaComponent: any,
  { preview: _isMediaDetailsPreview = false } = {},
) {
  const mediaPlayerEntityId = mediaComponent.bindings?.entity?.entityId
  if (!mediaPlayerEntityId) throw new Error('该控件没有关联实体。')
  // 栈 C more-info → 栈 B PlayerModal（与 MiniWidget / 紧凑弹窗展开共用），不再维护手写 DOM dialog。
  self.closeRuntimeDialog()
  shellOpenMediaPlayer(String(mediaPlayerEntityId))
}
export function createBathHeaterLightControl(
  self: PanelRenderer,
  createBathHeaterLightControlToggleEntityId: any,
  bathLightState: any,
  { interactive: isBathLightInteractive = true, onStateChange: onBathLightStateChange = null }: any = {},
): ComponentControllerElement {
  const bathHeaterLightSection: ComponentControllerElement = document.createElement('section')
  bathHeaterLightSection.className = 'hb-bath-heater-light-control'
  const bathLightHeading = document.createElement('span'),
    bathLightIcon = createUiIconSlot(document, 'lightbulb-outline')
  const bathLightLabel = document.createElement('strong')
  bathLightLabel.textContent = String(bathLightState?.attributes?.friendly_name || '浴霸灯')
  const bathLightBadge = document.createElement('output')
  bathLightHeading.append(bathLightIcon, bathLightLabel, bathLightBadge)
  const bathLightToggleButton = document.createElement('button')
  ;(bathLightToggleButton.type = 'button'), (bathLightToggleButton.disabled = !isBathLightInteractive)
  let currentBathLightState = bathLightState,
    isBathLightBusy = false
  const syncBathLightState = (nextBathLightState = currentBathLightState) => {
      currentBathLightState = nextBathLightState || currentBathLightState
      const isBathLightUnavailable = ['unknown', 'unavailable'].includes(String(currentBathLightState?.state || '')),
        isBathLightOn = currentBathLightState?.state === 'on'
      bathHeaterLightSection.classList.toggle('is-on', isBathLightOn && !isBathLightUnavailable),
        bathHeaterLightSection.classList.toggle('is-unavailable', isBathLightUnavailable),
        (bathLightBadge.textContent = isBathLightUnavailable ? '不可用' : isBathLightOn ? '已开启' : '已关闭'),
        (bathLightToggleButton.textContent = isBathLightOn ? '关闭灯光' : '开启灯光'),
        (bathLightToggleButton.disabled = !isBathLightInteractive || isBathLightBusy || isBathLightUnavailable),
        bathLightToggleButton.setAttribute('aria-pressed', String(isBathLightOn)),
        onBathLightStateChange?.({
          isOn: isBathLightOn,
          unavailable: isBathLightUnavailable,
        })
    },
    toggleBathLight = async () => {
      if (!isBathLightInteractive || isBathLightBusy) return
      isBathLightBusy = true
      const previousBathLightState = currentBathLightState
      syncBathLightState({
        ...(currentBathLightState || {}),
        state: currentBathLightState?.state === 'on' ? 'off' : 'on',
      })
      try {
        await self.callEntityService('homeassistant', 'toggle', createBathHeaterLightControlToggleEntityId)
      } catch (bathLightUpdateError: any) {
        syncBathLightState(previousBathLightState), self.options.onError?.(bathLightUpdateError)
      } finally {
        ;(isBathLightBusy = false), syncBathLightState(currentBathLightState)
      }
    }
  return (
    bathLightToggleButton.addEventListener('click', toggleBathLight),
    bathHeaterLightSection.append(bathLightHeading, bathLightToggleButton),
    (bathHeaterLightSection.syncBathLightState = syncBathLightState),
    (bathHeaterLightSection.toggleBathLight = toggleBathLight),
    syncBathLightState(bathLightState),
    bathHeaterLightSection
  )
}
export function showElectricBedLoadingDetails(
  self: PanelRenderer,
  electricBedComponent: any,
  { preview: _isElectricBedPreview = false } = {},
) {
  if (!electricBedComponent.bindings?.entity?.entityId) return
  const detailsSnapshot = self.pendingEntityDetails,
    detailsDialogElement = self.detailsDialog
  ;(self.detailsDialog = null),
    self.closeRuntimeDialog(detailsDialogElement, {
      preservePending: true,
    })
  const electricBedLoadingDialog = document.createElement('dialog')
  ;(electricBedLoadingDialog.className = 'hb-entity-details-dialog electric-bed-details electric-bed-loading-details'),
    (electricBedLoadingDialog.tabIndex = -1)
  const electricBedLoadingCard = domElement(document, 'div', 'hb-entity-details-card')
  const electricBedLoadingHeading = domElement(document, 'div', 'hb-entity-details-heading')
  const electricBedLoadingTitle = document.createElement('strong')
  electricBedLoadingTitle.id = 'hb-electric-bed-loading-title'
  electricBedLoadingDialog.setAttribute('aria-labelledby', 'hb-electric-bed-loading-title')
  ;(electricBedLoadingTitle.textContent = componentDialogTitle(electricBedComponent, '电动床')),
    electricBedLoadingHeading.append(electricBedLoadingTitle)
  const electricBedLoadingBody = domElement(document, 'section', 'hb-electric-bed-loading-body')
  const electricBedLoadingStateSection = domElement(document, 'section', 'hb-climate-details-loading is-loading')
  const electricBedLoadingIcon = document.createElement('i')
  electricBedLoadingIcon.setAttribute('aria-hidden', 'true')
  const electricBedLoadingLabel = domElement(document, 'strong', null, '—')
  const electricBedLoadingHint = document.createElement('span')
  ;(electricBedLoadingHint.textContent = ''),
    electricBedLoadingStateSection.append(electricBedLoadingIcon, electricBedLoadingLabel, electricBedLoadingHint),
    electricBedLoadingBody.append(electricBedLoadingStateSection),
    electricBedLoadingCard.append(electricBedLoadingHeading, electricBedLoadingBody),
    electricBedLoadingDialog.append(electricBedLoadingCard)
  const electricBedLoadingOverlay = document.createElement('div')
  ;(electricBedLoadingOverlay.className =
    'hb-renderer-runtime-dialog-layer' + (self.options.editable ? '' : ' hb-runtime-no-select')),
    (electricBedLoadingOverlay.tabIndex = -1),
    (electricBedLoadingOverlay.dataset.runtimeDialogTheme = weatherSceneStyle(self.document, self.page)),
    electricBedLoadingOverlay.append(electricBedLoadingDialog),
    self.container.append(electricBedLoadingOverlay),
    (self.detailsDialog = electricBedLoadingDialog),
    self.registerRuntimeDialogScale(electricBedLoadingOverlay, electricBedLoadingDialog, 760, 420),
    self.bindRuntimeDialogOutsideDismiss(electricBedLoadingOverlay, electricBedLoadingDialog, electricBedLoadingCard),
    bindRuntimeDialogEscape(electricBedLoadingDialog, () => electricBedLoadingDialog.close()),
    electricBedLoadingDialog.addEventListener(
      'close',
      () => {
        self.detailsDialog === electricBedLoadingDialog &&
          self.pendingEntityDetails === detailsSnapshot &&
          self.cancelPendingEntityDetails(),
          self.clearRuntimeDialogScale(electricBedLoadingDialog),
          self.detailsDialog === electricBedLoadingDialog && (self.detailsDialog = null),
          electricBedLoadingOverlay.remove()
      },
      {
        once: true,
      },
    ),
    showRuntimeDialog(electricBedLoadingDialog)
}
export function showElectricBedDetails(
  self: PanelRenderer,
  electricBedDetailsComponent: any,
  { preview: isElectricBedDetailsPreview = false } = {},
) {
  const electricBedEntityId = electricBedDetailsComponent.bindings?.entity?.entityId
  if (!electricBedEntityId) throw new Error('该电动床控件没有关联实体。')
  const electricBedProfile = self.deviceProfile(electricBedEntityId),
    electricBedRoles = electricBedProfile?.roles || {},
    angleControls = [
      ['backrest', '靠背角度'],
      ['leg', '腿部角度'],
      ['waist', '腰部角度'],
    ]
      .map(([roleName, roleLabel]) => ({
        role: roleName,
        label: roleLabel,
        entityId: String(electricBedRoles[roleName] || ''),
      }))
      .filter((roleEntry) => roleEntry.entityId),
    modeEntityId = String(electricBedRoles.mode || ''),
    electricBedMetadata = self.entityMetadata.get(electricBedEntityId),
    siblingEntityIds = electricBedMetadata?.deviceId
      ? [...self.entityMetadata.values()]
          .filter(
            (siblingMetadata) =>
              siblingMetadata.deviceId === electricBedMetadata.deviceId &&
              ['button', 'select'].includes(
                String(siblingMetadata.domain || siblingMetadata.entityId || '').split('.', 1)[0],
              ) &&
              siblingMetadata.entityId !== electricBedRoles.mode &&
              entityMetadataIsAvailable(siblingMetadata),
          )
          .sort((metadataA, metadataB) =>
            String(metadataA.entityId || '').localeCompare(String(metadataB.entityId || '')),
          )
          .map((siblingEntityId) => siblingEntityId.entityId)
      : [],
    bedMemoryEntityIds = [
      ...new Set(
        [String(electricBedRoles.memory1 || ''), String(electricBedRoles.memory2 || ''), ...siblingEntityIds].filter(
          Boolean,
        ),
      ),
    ].slice(0, 2)
  self.closeRuntimeDialog()
  const electricBedDialog = domElement(document, 'dialog', 'hb-entity-details-dialog electric-bed-details')
  const electricBedCard = domElement(document, 'div', 'hb-entity-details-card')
  const electricBedHeading = domElement(document, 'div', 'hb-entity-details-heading')
  const electricBedTitleRow = document.createElement('div'),
    electricBedTitle = document.createElement('strong')
  electricBedTitle.textContent = componentDialogTitle(
    electricBedDetailsComponent,
    electricBedProfile?.deviceName || '电动床',
  )
  electricBedDialog.setAttribute('aria-label', electricBedTitle.textContent)
  electricBedDialog.setAttribute('aria-label', electricBedTitle.textContent)
  const electricBedUnavailableHint = document.createElement('span')
  electricBedTitleRow.append(electricBedTitle, electricBedUnavailableHint)
  const electricBedCloseButton = document.createElement('button')
  ;(electricBedCloseButton.type = 'button'),
    (electricBedCloseButton.textContent = '×'),
    electricBedCloseButton.setAttribute('aria-label', '关闭电动床详情'),
    electricBedHeading.append(electricBedTitleRow, electricBedCloseButton)
  const electricBedBody = domElement(document, 'div', 'hb-electric-bed-details-body')
  const electricBedVisualSection = domElement(document, 'section', 'hb-electric-bed-visual')
  const electricBedModelElement = domElement(document, 'div', 'hb-electric-bed-model')
  const bedMattressElement = domElement(document, 'i', 'hb-electric-bed-mattress')
  const bedBackElement = domElement(document, 'i', 'hb-electric-bed-back')
  const bedWaistElement = domElement(document, 'i', 'hb-electric-bed-waist')
  const bedLegsElement = domElement(document, 'i', 'hb-electric-bed-legs')
  const bedBaseElement = document.createElement('i')
  ;(bedBaseElement.className = 'hb-electric-bed-base'),
    electricBedModelElement.append(bedMattressElement, bedBackElement, bedWaistElement, bedLegsElement, bedBaseElement)
  const createAngleReadout = (readoutClassName: any, readoutLabel: any) => {
      const angleReadoutElement = domElement(document, 'span', 'hb-electric-bed-angle-readout ' + readoutClassName)
      const angleReadoutValueLabel = document.createElement('strong'),
        angleReadoutLabel = document.createElement('small')
      return (
        (angleReadoutLabel.textContent = readoutLabel),
        angleReadoutElement.append(angleReadoutValueLabel, angleReadoutLabel),
        {
          readout: angleReadoutElement,
          value: angleReadoutValueLabel,
        }
      )
    },
    backAngleReadoutElement = createAngleReadout('back', '靠背'),
    waistAngleReadoutElement = createAngleReadout('waist', '腰部'),
    legsAngleReadoutElement = createAngleReadout('legs', '腿部'),
    deviceStatusLabel = document.createElement('strong'),
    deviceStatusHint = document.createElement('small')
  electricBedVisualSection.append(
    electricBedModelElement,
    backAngleReadoutElement.readout,
    waistAngleReadoutElement.readout,
    legsAngleReadoutElement.readout,
    deviceStatusLabel,
    deviceStatusHint,
  )
  const electricBedUtilitiesSection = domElement(document, 'section', 'hb-electric-bed-utilities')
  const electricBedMainSection = domElement(document, 'section', 'hb-electric-bed-main')
  const angleControlsSection = domElement(document, 'section', 'hb-electric-bed-angle-controls')
  const syncHandlersByEntityId = new Map(),
    controlCleanups: any = [],
    resolveAngleState = (angleEntityId: any) => {
      const resolvedAngleState = self.states.get(angleEntityId)
      return (
        resolvedAngleState?.newState ||
        resolvedAngleState || {
          entityId: angleEntityId,
          state: 'unknown',
          attributes: {} as Record<string, any>,
        }
      )
    },
    createAngleControl = (
      controlLabel: any,
      controlEntityId: any,
      controlVariant = '',
      controlContainer = angleControlsSection,
    ) => {
      const controlAngleState = resolveAngleState(controlEntityId),
        angleControlSection = document.createElement('section')
      ;(angleControlSection.className = 'hb-electric-bed-control'),
        controlLabel === '模式' && angleControlSection.classList.add('hb-electric-bed-mode')
      const angleControlLabel = domElement(document, 'strong', null, controlLabel)
      const angleControls = self.createCapabilityDetailsControls(controlEntityId, controlAngleState, {
        interactive: !isElectricBedDetailsPreview,
        variant: controlVariant,
      })
      angleControls.classList.add('hb-electric-bed-capability'),
        angleControlSection.append(angleControlLabel, angleControls),
        controlContainer.append(angleControlSection)
      const syncAngleControl = (angleState: any) => angleControls.syncCapabilityState?.(angleState)
      syncHandlersByEntityId.set(controlEntityId, [syncAngleControl]),
        controlCleanups.push({
          role: controlLabel,
          entityId: controlEntityId,
          sync: syncAngleControl,
          cleanup: () => angleControls.cleanupCapabilityDetails?.(),
        })
    }
  for (const angleControlEntry of angleControls) createAngleControl(angleControlEntry.label, angleControlEntry.entityId)
  if (modeEntityId) createAngleControl('模式', modeEntityId, 'electric-bed', electricBedUtilitiesSection)
  else {
    const modeControlSection = document.createElement('section')
    modeControlSection.className = 'hb-electric-bed-control hb-electric-bed-mode is-unavailable'
    const modeControlLabel = domElement(document, 'strong', null, '模式')
    const modeSelect = document.createElement('select')
    ;(modeSelect.className = 'hb-capability-select'),
      (modeSelect.disabled = true),
      modeSelect.setAttribute('aria-label', '模式')
    const modePlaceholderOptionElement = document.createElement('option')
    ;(modePlaceholderOptionElement.textContent = '未识别到模式实体'),
      modeSelect.append(modePlaceholderOptionElement),
      modeControlSection.append(modeControlLabel, modeSelect),
      electricBedUtilitiesSection.append(modeControlSection)
  }
  const memoryControlSection = domElement(document, 'section', 'hb-electric-bed-memory')
  const memoryControlLabel = domElement(document, 'strong', null, '记忆姿势')
  const memoryControlList = domElement(document, 'div', 'hb-electric-bed-memory-list')
  for (let memorySlotIndex = 0; memorySlotIndex < 2; memorySlotIndex += 1) {
    const memoryEntityId = bedMemoryEntityIds[memorySlotIndex] || '',
      memoryEntityMetadata = memoryEntityId ? self.entityMetadata.get(memoryEntityId) : null
    if (String(memoryEntityId).split('.', 1)[0] === 'select') {
      const memorySlotSection = document.createElement('section')
      memorySlotSection.className = 'hb-electric-bed-memory-control hb-electric-bed-control'
      const memorySlotLabel = domElement(document, 'strong', null, '记忆姿势 ' + (memorySlotIndex + 1))
      const memorySlotControls = self.createCapabilityDetailsControls(
        memoryEntityId,
        resolveAngleState(memoryEntityId),
        {
          interactive: !isElectricBedDetailsPreview,
          variant: 'electric-bed-memory',
          selectLabel: '姿势',
        },
      )
      memorySlotControls.classList.add('hb-electric-bed-capability'),
        memorySlotSection.append(memorySlotLabel, memorySlotControls),
        memoryControlList.append(memorySlotSection)
      const syncMemorySlot = (memoryState: any) => memorySlotControls.syncCapabilityState?.(memoryState)
      syncHandlersByEntityId.set(memoryEntityId, [syncMemorySlot]),
        controlCleanups.push({
          role: 'memory' + (memorySlotIndex + 1),
          entityId: memoryEntityId,
          sync: syncMemorySlot,
          cleanup: () => memorySlotControls.cleanupCapabilityDetails?.(),
        })
      continue
    }
    const memorySlotButton = document.createElement('button')
    ;(memorySlotButton.type = 'button'),
      (memorySlotButton.className = 'hb-electric-bed-memory-button'),
      (memorySlotButton.textContent =
        memoryEntityMetadata?.name || memoryEntityMetadata?.originalName || '记忆姿势 ' + (memorySlotIndex + 1)),
      (memorySlotButton.disabled = isElectricBedDetailsPreview || !memoryEntityId),
      memorySlotButton.classList.toggle('is-unavailable', !memoryEntityId),
      memorySlotButton.addEventListener('click', async () => {
        if (!(isElectricBedDetailsPreview || !memoryEntityId || memorySlotButton.disabled)) {
          ;(memorySlotButton.disabled = true), memorySlotButton.classList.add('is-pending')
          try {
            await self.callEntityService('button', 'press', memoryEntityId),
              memorySlotButton.classList.add('is-success'),
              window.setTimeout(() => memorySlotButton.classList.remove('is-success'), 900)
          } catch (memoryUpdateError: any) {
            self.options.onError?.(memoryUpdateError)
          } finally {
            memorySlotButton.classList.remove('is-pending'),
              (memorySlotButton.disabled = isElectricBedDetailsPreview || !memoryEntityId)
          }
        }
      }),
      memoryControlList.append(memorySlotButton)
  }
  if (
    (memoryControlSection.append(memoryControlLabel, memoryControlList),
    electricBedUtilitiesSection.append(memoryControlSection),
    !angleControls.length)
  ) {
    const angleEmptyHint = document.createElement('p')
    ;(angleEmptyHint.className = 'hb-electric-bed-empty'),
      (angleEmptyHint.textContent = '暂未识别到角度实体'),
      angleControlsSection.append(angleEmptyHint)
  }
  electricBedMainSection.append(electricBedVisualSection, angleControlsSection),
    electricBedBody.append(electricBedUtilitiesSection, electricBedMainSection),
    electricBedCard.append(electricBedHeading, electricBedBody),
    electricBedDialog.append(electricBedCard)
  const syncAngleVisuals = () => {
    const backAngleState = resolveAngleState(electricBedRoles.backrest),
      legAngleState = resolveAngleState(electricBedRoles.leg),
      waistAngleState = resolveAngleState(electricBedRoles.waist)
    ;(backAngleReadoutElement.value.textContent = formatElectricBedAngle(backAngleState)),
      (waistAngleReadoutElement.value.textContent = formatElectricBedAngle(waistAngleState)),
      (legsAngleReadoutElement.value.textContent = formatElectricBedAngle(legAngleState)),
      electricBedVisualSection.style.setProperty(
        '--hb-bed-backrest-angle',
        electricBedAngleCssValue('backrest', backAngleState) || '0deg',
      ),
      electricBedVisualSection.style.setProperty(
        '--hb-bed-leg-angle',
        electricBedAngleCssValue('leg', legAngleState) || '0deg',
      ),
      electricBedVisualSection.style.setProperty(
        '--hb-bed-waist-angle',
        electricBedAngleCssValue('waist', waistAngleState) || '0deg',
      )
    const angleStateStrings = [backAngleState, legAngleState, waistAngleState].map((angleStateString) =>
        String(angleStateString?.state || '').toLowerCase(),
      ),
      some = angleStateStrings.some((unavailableAngleState) => unavailableAngleState === 'unavailable'),
      noEntitiesConfigured =
        !some && angleStateStrings.some((unknownAngleState) => unknownAngleState === 'unknown' || !unknownAngleState)
    ;(deviceStatusLabel.textContent = some ? '部分实体不可用' : noEntitiesConfigured ? '—' : '设备在线'),
      (deviceStatusHint.textContent = angleControls.length === 3 ? '三个角度独立控制' : ''),
      (electricBedUnavailableHint.textContent = some ? '部分功能不可用' : '')
  }
  syncAngleVisuals()
  for (const entityControlEntry of angleControls)
    syncHandlersByEntityId.get(entityControlEntry.entityId)?.push(() => {
      syncAngleVisuals()
    })
  modeEntityId && syncHandlersByEntityId.get(modeEntityId)?.push(() => syncAngleVisuals()),
    (self.detailsStateSync = {
      dialog: electricBedDialog,
      handlers: syncHandlersByEntityId,
    })
  const electricBedOverlay = document.createElement('div')
  ;(electricBedOverlay.className =
    'hb-renderer-runtime-dialog-layer' + (self.options.editable ? '' : ' hb-runtime-no-select')),
    (electricBedOverlay.tabIndex = -1),
    (electricBedOverlay.dataset.runtimeDialogTheme = weatherSceneStyle(self.document, self.page)),
    electricBedOverlay.append(electricBedDialog),
    self.container.append(electricBedOverlay),
    (self.detailsDialog = electricBedDialog),
    self.registerRuntimeDialogScale(electricBedOverlay, electricBedDialog, 760, 560),
    electricBedCloseButton.addEventListener('click', () => electricBedDialog.close()),
    self.bindRuntimeDialogOutsideDismiss(electricBedOverlay, electricBedDialog, electricBedCard),
    bindRuntimeDialogEscape(electricBedDialog, () => electricBedDialog.close()),
    electricBedDialog.addEventListener(
      'close',
      () => {
        for (const controlCleanup of controlCleanups) controlCleanup.cleanup?.()
        self.clearRuntimeDialogScale(electricBedDialog),
          self.detailsDialog === electricBedDialog && (self.detailsDialog = null),
          self.detailsStateSync?.dialog === electricBedDialog && (self.detailsStateSync = null),
          electricBedOverlay.remove()
      },
      {
        once: true,
      },
    ),
    showRuntimeDialog(electricBedDialog)
}
export function openInteraction3dVacuumDetails(
  self: PanelRenderer,
  vacuumDetailsOptions: any,
  onDialogClose: any,
  {
    states: stateSnapshot = {},
    extrasHost: extrasHostElement,
    root: rootHost,
    frame: frameHost,
    popupOpacity: popupOpacity = 74,
    getPresentationLayout: getPresentationLayout,
    getPopupLayout: getPopupLayout,
    popupLayoutEditing: popupLayoutEditing = false,
    onPopupPositionChange: onPopupPositionChange,
  }: {
    states?: ComponentPayload
    extrasHost?: HTMLElement
    root?: any
    frame?: any
    popupOpacity?: number
    getPresentationLayout?: any
    getPopupLayout?: any
    popupLayoutEditing?: boolean
    onPopupPositionChange?: (placement: { x: number; y: number }, final: boolean) => void
  } = {},
): any {
  const statusEntityIdSet = new Set([vacuumDetailsOptions.entityId, ...(vacuumDetailsOptions.relatedEntityIds || [])])
  let vacuumDialogElement: any = null
  const updateVacuumStates = (stateMap: any) => {
    for (const statusEntityId of statusEntityIdSet) {
      const entityState = stateMap[statusEntityId] || {
        entityId: statusEntityId,
        state: 'unavailable',
        attributes: {} as Record<string, any>,
      }
      if ((self.states.set(statusEntityId, entityState), self.detailsStateSync?.dialog === vacuumDialogElement)) {
        for (const stateHandler of self.detailsStateSync!.handlers.get(statusEntityId) || []) stateHandler(entityState)
      }
    }
  }
  updateVacuumStates(stateSnapshot)
  const findVacuumComponent = (componentList: any) => {
      for (const componentRecordCandidate of componentList || []) {
        if (
          componentRecordCandidate.type === 'vacuum-control' &&
          componentRecordCandidate.bindings?.entity?.entityId === vacuumDetailsOptions.entityId
        )
          return componentRecordCandidate
        const nestedComponent: any = findVacuumComponent(componentRecordCandidate.children)
        if (nestedComponent) return nestedComponent
      }
      return null
    },
    pageComponent = (self.document?.pages || [])
      .map((documentPage: any) => findVacuumComponent(documentPage.components))
      .find(Boolean),
    selectedStatusEntityIds =
      pageComponent?.properties?.relatedEntities?.mode === 'selected'
        ? (pageComponent.properties.relatedEntities.entityIds || []).filter((selectedEntityId: any) =>
            statusEntityIdSet.has(selectedEntityId),
          )
        : [],
    vacuumSnapshotOptions = {
      id: 'vacuum:' + vacuumDetailsOptions.id,
      type: 'vacuum-control',
      properties: {
        label: vacuumDetailsOptions.label,
        relatedEntities: {
          mode: 'selected',
          entityIds: selectedStatusEntityIds,
        },
      },
      bindings: {
        entity: {
          entityId: vacuumDetailsOptions.entityId,
        },
      },
    }
  return (
    (() => {
      vacuumDialogElement?.removeEventListener('close', onDialogClose),
        self.showVacuumDetails(vacuumSnapshotOptions, {
          preview: !!self.options.editable,
          interaction3d: {
            extrasHost: extrasHostElement,
            root: rootHost,
            frame: frameHost,
            popupOpacity: popupOpacity,
            getPresentationLayout: getPresentationLayout,
            getPopupLayout: getPopupLayout,
            popupLayoutEditing: popupLayoutEditing,
            onPopupPositionChange: onPopupPositionChange,
            statusEntities: [...statusEntityIdSet]
              .filter((sensorEntityId) => sensorEntityId.startsWith('sensor.'))
              .map((statusSensorEntityId) => ({
                entityId: statusSensorEntityId,
                role: vacuumDetailsOptions.statusEntityRoles
                  ? vacuumDetailsOptions.statusEntityRoles[statusSensorEntityId] || ''
                  : undefined,
              })),
          },
        }),
        (vacuumDialogElement = self.detailsDialog),
        vacuumDialogElement?.addEventListener('close', onDialogClose, {
          once: true,
        })
    })(),
    {
      updateStates: updateVacuumStates,
      updateLayout: () => vacuumDialogElement?.resizeInteraction3d?.(),
      close: () => {
        vacuumDialogElement?.removeEventListener('close', onDialogClose), vacuumDialogElement?.close()
      },
      contains: (containedEntityId: any) => vacuumDialogElement?.contains(containedEntityId),
    }
  )
}

const RUNTIME_DIALOG_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function runtimeDialogFocusableElements(dialog: HTMLDialogElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(RUNTIME_DIALOG_FOCUSABLE_SELECTOR)).filter(
    (element) =>
      !element.inert &&
      element.getAttribute('aria-hidden') !== 'true' &&
      (element.offsetWidth > 0 || element.offsetHeight > 0 || element.getClientRects().length > 0),
  )
}

/** 运行时弹窗统一打开：焦点落在弹窗本身，限制 Tab 循环，关闭后回焦触发元素。 */
export function showRuntimeDialog(dialog: HTMLDialogElement) {
  const ownerDocument = dialog.ownerDocument || document
  const previouslyFocused =
    ownerDocument.activeElement instanceof HTMLElement && ownerDocument.activeElement !== ownerDocument.body
      ? ownerDocument.activeElement
      : null
  const dialogLayer = dialog.closest('.hb-renderer-runtime-dialog-layer')
  // 3D 聚焦弹窗（扫地机/摄像头）是贴在画布上的非模态卡片：宿主同级还挂着舞台 iframe，
  // 若按模态弹窗把同级全部置为 inert，舞台收不到指针事件，点击画布空白处无法退出聚焦或关闭弹窗。
  const isNonModalInteraction3dPopup =
    dialogLayer?.classList.contains('i3d-vacuum-dialog-layer') === true ||
    dialogLayer?.closest('.hb-interaction3d-runtime') != null
  const inertSiblings: HTMLElement[] = []
  if (!isNonModalInteraction3dPopup && dialogLayer?.parentElement) {
    for (const sibling of Array.from(dialogLayer.parentElement.children)) {
      if (sibling === dialogLayer || !(sibling instanceof HTMLElement) || sibling.inert) continue
      sibling.inert = true
      inertSiblings.push(sibling)
    }
  }
  dialog.tabIndex = -1
  if (!isNonModalInteraction3dPopup) dialog.setAttribute('aria-modal', 'true')
  const handleTabKey = (keydownEvent: KeyboardEvent) => {
    if (keydownEvent.key !== 'Tab' || keydownEvent.defaultPrevented || !dialog.open) return
    const focusableElements = runtimeDialogFocusableElements(dialog)
    if (!focusableElements.length) {
      keydownEvent.preventDefault()
      dialog.focus({ preventScroll: true })
      return
    }
    const firstElement = focusableElements[0],
      lastElement = focusableElements[focusableElements.length - 1],
      activeElement = ownerDocument.activeElement
    if (keydownEvent.shiftKey) {
      if (activeElement === firstElement || activeElement === dialog || !dialog.contains(activeElement)) {
        keydownEvent.preventDefault()
        lastElement.focus({ preventScroll: true })
      }
    } else if (activeElement === lastElement || !dialog.contains(activeElement)) {
      keydownEvent.preventDefault()
      firstElement.focus({ preventScroll: true })
    }
  }
  dialog.addEventListener('keydown', handleTabKey)
  dialog.addEventListener(
    'close',
    () => {
      dialog.removeEventListener('keydown', handleTabKey)
      for (const sibling of inertSiblings) {
        if (sibling.isConnected) sibling.inert = false
      }
      if (ownerDocument.querySelector('.hb-renderer-runtime-dialog-layer dialog[open]')) return
      const activeElement = ownerDocument.activeElement
      const focusLost =
        !activeElement ||
        activeElement === ownerDocument.body ||
        activeElement === dialog ||
        dialog.contains(activeElement)
      if (
        focusLost &&
        previouslyFocused &&
        previouslyFocused.isConnected &&
        !previouslyFocused.inert &&
        typeof previouslyFocused.focus === 'function'
      ) {
        previouslyFocused.focus({ preventScroll: true })
      }
    },
    { once: true },
  )
  dialog.show()
  dialog.focus({ preventScroll: true })
}

/**
 * 运行时弹窗统一 Escape 关闭：监听挂在 document 冒泡阶段，子控件（下拉菜单、色盘等）
 * 已经处理过 Escape（`defaultPrevented` 或已阻止冒泡）时不再关闭整个弹窗。
 */
export function bindRuntimeDialogEscape(
  dialog: HTMLDialogElement,
  closeHandler: () => void,
  isActive: () => boolean = () => true,
) {
  const ownerDocument = dialog.ownerDocument || document
  const handleKeydown = (keydownEvent: KeyboardEvent) => {
    if (keydownEvent.key !== 'Escape' || keydownEvent.defaultPrevented) return
    if (!dialog.open || !isActive()) return
    keydownEvent.preventDefault()
    keydownEvent.stopPropagation()
    closeHandler()
  }
  ownerDocument.addEventListener('keydown', handleKeydown)
  dialog.addEventListener('close', () => ownerDocument.removeEventListener('keydown', handleKeydown), { once: true })
}

export function registerRuntimeDialogScale(
  self: PanelRenderer,
  dialogLayerElement: any,
  dialogElement: any,
  dialogDesignWidth: any,
  dialogDesignHeight: any,
  resolveSizing?: any,
) {
  const hasStableMotion = runtimeDialogUsesStableMotion()
  dialogLayerElement.classList.toggle('hb-runtime-stable-motion', hasStableMotion),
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
  ;(self.runtimeDialogScaleContext = dialogScaleRecord),
    dialogElement.classList.add('hb-runtime-scaled-dialog'),
    (dialogElement.style.width = dialogScaleRecord.designWidth + 'px'),
    (dialogElement.style.minWidth = dialogScaleRecord.designWidth + 'px'),
    (dialogElement.style.maxWidth = 'none'),
    (dialogElement.style.height = 'auto'),
    (dialogElement.style.minHeight = '0'),
    (dialogElement.style.maxHeight = 'none'),
    (dialogElement.style.boxSizing = 'border-box'),
    dialogElement.style.setProperty('--hb-runtime-dialog-design-height', dialogScaleRecord.designHeight + 'px')
  const dialogCardElement = dialogElement.querySelector(':scope > .hb-custom-popup-card')
  dialogCardElement &&
    ((dialogCardElement.style.width = dialogScaleRecord.designWidth + 'px'),
    (dialogCardElement.style.minWidth = dialogScaleRecord.designWidth + 'px'),
    (dialogCardElement.style.maxWidth = 'none')),
    self.updateRuntimeDialogScale(),
    (dialogScaleRecord.measureFrame = window.requestAnimationFrame(() => {
      ;(dialogScaleRecord.measureFrame = 0),
        self.runtimeDialogScaleContext === dialogScaleRecord &&
          (self.updateRuntimeDialogScale(),
          dialogElement.open &&
            (dialogScaleRecord.entranceAnimations = playStableRuntimeDialogEntrance(dialogLayerElement, dialogElement)))
    })),
    (dialogScaleRecord.layoutObserver = new ResizeObserver(() => {
      self.runtimeDialogScaleContext !== dialogScaleRecord ||
        dialogScaleRecord.measureFrame ||
        (dialogScaleRecord.measureFrame = window.requestAnimationFrame(() => {
          ;(dialogScaleRecord.measureFrame = 0),
            self.runtimeDialogScaleContext === dialogScaleRecord && self.updateRuntimeDialogScale()
        }))
    })),
    dialogScaleRecord.layoutObserver.observe(dialogElement),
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
  ;(dialogElement.style.position = 'absolute'),
    (dialogElement.style.inset = 'auto'),
    (dialogElement.style.top = dialogViewport.centerY + 'px'),
    (dialogElement.style.left = dialogViewport.centerX + 'px'),
    (dialogElement.style.margin = '0'),
    (dialogElement.style.transform = 'translate(-50%, -50%) scale(' + dialogScale + ')'),
    (dialogElement.style.transformOrigin = 'center'),
    dialogElement.style.setProperty('--hb-runtime-dialog-scale', String(dialogScale)),
    (runtimeDialogScaleContext.dialogLayer.dataset.dialogScale = dialogScale.toFixed(4)),
    (runtimeDialogScaleContext.dialogLayer.dataset.dialogLayoutWidth = String(Math.round(designWidth))),
    (runtimeDialogScaleContext.dialogLayer.dataset.dialogLayoutHeight = String(Math.round(designHeight))),
    (runtimeDialogScaleContext.dialogLayer.dataset.dialogSafeInset = layoutMetrics.safeInset.toFixed(2))
  if (sizing) {
    runtimeDialogScaleContext.dialogLayer.dataset.dialogSafeInsetX = (
      sizing.safeInsetX ?? layoutMetrics.safeInset
    ).toFixed(2)
    runtimeDialogScaleContext.dialogLayer.dataset.dialogSafeInsetY = (
      sizing.safeInsetY ?? layoutMetrics.safeInset
    ).toFixed(2)
  }
  ;(runtimeDialogScaleContext.dialogLayer.dataset.dialogViewportWidth = String(Math.round(dialogViewport.width))),
    (runtimeDialogScaleContext.dialogLayer.dataset.dialogViewportHeight = String(Math.round(dialogViewport.height)))
}
export function clearRuntimeDialogScale(self: PanelRenderer, closingDialogElement: any) {
  if (self.runtimeDialogScaleContext?.dialog === closingDialogElement) {
    window.cancelAnimationFrame(self.runtimeDialogScaleContext.measureFrame || 0),
      self.runtimeDialogScaleContext.layoutObserver?.disconnect()
    for (const entranceAnimation of self.runtimeDialogScaleContext.entranceAnimations || []) entranceAnimation.cancel()
    closingDialogElement.classList.remove('hb-runtime-scaled-dialog'), (self.runtimeDialogScaleContext = null)
  }
}
export function closeRuntimeDialog(
  self: PanelRenderer,
  targetDialogElement = self.detailsDialog,
  { preservePending: shouldPreservePending = false } = {},
) {
  shouldPreservePending || self.cancelPendingEntityDetails(),
    targetDialogElement &&
      (targetDialogElement.open ? targetDialogElement.close() : targetDialogElement.dispatchEvent(new Event('close')),
      targetDialogElement.isConnected && targetDialogElement.remove(),
      self.detailsDialog === targetDialogElement && (self.detailsDialog = null),
      self.detailsStateSync?.dialog === targetDialogElement && (self.detailsStateSync = null))
}
export function bindRuntimeDialogOutsideDismiss(
  _self: PanelRenderer,
  outsideDismissLayer: any,
  outsideClickDialog: any,
  outsideDismissCardElement: any,
  outsideDismissHandler: () => void = () => outsideClickDialog.close(),
) {
  const outsideClickGraceUntilMs = performance.now() + 320,
    ownerDocument: Document = outsideDismissLayer.ownerDocument || document
  // 以 pointerdown 起点判定：滑块/色盘从卡片内拖到卡片外松开时，click 目标会落到遮罩上，不能因此关闭弹窗。
  let pointerDownInsideCard = false
  const handlePointerDown = (pointerDownEvent: Event) => {
      pointerDownInsideCard = outsideDismissCardElement.contains(pointerDownEvent.target)
    },
    resetPointerTracking = () => {
      pointerDownInsideCard = false
    },
    cleanupPointerTracking = () => {
      ownerDocument.removeEventListener('pointerdown', handlePointerDown, true)
      ownerDocument.removeEventListener('pointercancel', resetPointerTracking, true)
    }
  ownerDocument.addEventListener('pointerdown', handlePointerDown, true)
  ownerDocument.addEventListener('pointercancel', resetPointerTracking, true)
  outsideClickDialog.addEventListener?.('close', cleanupPointerTracking, { once: true })
  outsideDismissLayer.addEventListener('click', (outsideClickEvent: any) => {
    const clickInsideCard = outsideDismissCardElement.contains(outsideClickEvent.target),
      pointerStartedInsideCard = pointerDownInsideCard
    resetPointerTracking()
    if (clickInsideCard || pointerStartedInsideCard) return
    outsideClickEvent.preventDefault(), outsideClickEvent.stopPropagation()
    performance.now() < outsideClickGraceUntilMs || outsideDismissHandler()
  })
}

function scenePopupStateHandlerMap(
  scenePopupComponent: unknown,
  scenePopupView: { syncState: (entityId: string, nextState: unknown) => void },
) {
  const stateHandlers = new Map<string, ((nextState: any) => void)[]>()
  for (const popupItem of scenePopupItems(scenePopupComponent)) {
    const popupEntityId = popupItem.bindings?.entity?.entityId
    popupEntityId &&
      !stateHandlers.has(popupEntityId) &&
      stateHandlers.set(popupEntityId, [(nextState: any) => scenePopupView.syncState(popupEntityId, nextState)])
  }
  return stateHandlers
}

export function showScenePopup(
  this: PanelRenderer,
  scenePopupComponent: any,
  { preview: isScenePreview = this.options.editable === true } = {},
): HTMLDialogElement | null {
  if (!scenePopupEnabled(scenePopupComponent)) return null
  this.closeRuntimeDialog()
  this.sceneActionRequests ||= createSceneActionRequests()
  const scenePopupDialog = document.createElement('dialog')
  ;(scenePopupDialog.className = 'hb-scene-popup-dialog'),
    (scenePopupDialog.dataset.componentId = String(scenePopupComponent.id || '')),
    scenePopupDialog.setAttribute('aria-label', scenePopupTitle(scenePopupComponent))
  const sceneStyle = weatherSceneStyle(this.document, this.page)
  const scenePopupView = createScenePopupView({
      component: scenePopupComponent,
      sceneStyle,
      editable: isScenePreview,
      onClose: () => scenePopupDialog.close(),
      context: {
        states: this.states,
        callEntityService: (...serviceCallArgs: [any, any, any, any?]) => this.callEntityService(...serviceCallArgs),
        sceneActionRequests: this.sceneActionRequests,
        sceneActionScope: this.document?.projectId,
        onError: (sceneError: any) => this.options.onError?.(sceneError),
      },
    }),
    scenePopupOverlay = document.createElement('div')
  ;(scenePopupOverlay.className = 'hb-renderer-runtime-dialog-layer hb-runtime-no-select'),
    (scenePopupOverlay.tabIndex = -1),
    (scenePopupOverlay.dataset.runtimeDialogTheme = sceneStyle),
    scenePopupDialog.append(scenePopupView.card),
    scenePopupOverlay.append(scenePopupDialog),
    this.container.append(scenePopupOverlay),
    (this.detailsDialog = scenePopupDialog)
  // 每条情景的实体都要登记状态回调，否则弹窗里的「已开启 / 已关闭 / 不可用」永远停在打开时的快照。
  const scenePopupStateHandlers = scenePopupStateHandlerMap(scenePopupComponent, scenePopupView)
  this.detailsStateSync = {
    dialog: scenePopupDialog,
    handlers: scenePopupStateHandlers,
    reconcileSnapshot: () => {
      for (const snapshotEntityId of scenePopupStateHandlers.keys())
        scenePopupView.syncState(snapshotEntityId, this.states.get(snapshotEntityId) || { state: 'unavailable' })
    },
  }
  this.registerRuntimeDialogScale(
    scenePopupOverlay,
    scenePopupDialog,
    SCENE_POPUP_LAYOUT.width,
    SCENE_POPUP_LAYOUT.height,
  )
  this.bindRuntimeDialogOutsideDismiss(scenePopupOverlay, scenePopupDialog, scenePopupView.card)
  bindRuntimeDialogEscape(
    scenePopupDialog,
    () => scenePopupDialog.close(),
    () => this.detailsDialog === scenePopupDialog,
  )
  scenePopupDialog.addEventListener(
    'close',
    () => {
      scenePopupView.dispose(),
        this.clearRuntimeDialogScale(scenePopupDialog),
        this.detailsDialog === scenePopupDialog && (this.detailsDialog = null),
        this.detailsStateSync?.dialog === scenePopupDialog && (this.detailsStateSync = null),
        scenePopupOverlay.remove()
    },
    { once: true },
  ),
    showRuntimeDialog(scenePopupDialog)
  return scenePopupDialog
}

/** 天气预报 / 万年历弹窗接缝：共用同一套 760×540（及竖屏/矮横屏）缩放与弹窗生命周期。 */
export function showWeatherForecast(
  this: PanelRenderer,
  weatherDetailsComponent: any,
  // `preview` 只为调用方签名兼容保留：上游天气弹窗没有预览分支，一律挂在渲染器容器里。
  _options: { preview?: boolean } = {},
) {
  this.closeRuntimeDialog()
  const weatherEntityId = weatherDetailsComponent?.bindings?.entity?.entityId
  if (!/^weather\.[a-z0-9_]+$/.test(weatherEntityId || '')) throw new Error('请先为天气控件选择天气实体。')
  const weatherSceneTheme = weatherSceneStyle(this.document, this.page),
    weatherForecast = createWeatherForecast({
      component: weatherDetailsComponent,
      state: this.states.get(weatherEntityId),
      sceneStyle: weatherSceneTheme,
      fetchForecast: requestWeatherForecast,
    })
  showWeatherSizedDialog(
    this,
    weatherForecast,
    weatherSceneTheme,
    new Map([[weatherEntityId, [weatherForecast.syncState]]]),
  )
  void weatherForecast.load()
}

export function showTimeCalendar(
  this: PanelRenderer,
  _timeCalendarComponent: any,
  calendarTrigger?: HTMLElement | null,
  calendarActivation: 'keyboard' | 'pointer' = 'keyboard',
) {
  this.closeRuntimeDialog()
  const calendarSceneTheme = weatherSceneStyle(this.document, this.page),
    timeCalendar = createTimeCalendar({
      sceneStyle: calendarSceneTheme,
    })
  showWeatherSizedDialog(
    this,
    timeCalendar,
    calendarSceneTheme,
    undefined,
    calendarTrigger || undefined,
    calendarActivation,
  )
}

export function showWeatherSizedDialog(
  self: PanelRenderer,
  weatherSizedHandle: {
    dialog: HTMLDialogElement
    card: HTMLElement
    setDismiss?: (handler: ((activation?: 'keyboard' | 'pointer') => void) | null) => void
    dispose: () => void
  },
  sceneStyle: string,
  stateHandlers?: Map<string, any>,
  calendarTrigger?: HTMLElement,
  calendarActivation?: 'keyboard' | 'pointer',
) {
  const { dialog: weatherDialog } = weatherSizedHandle,
    weatherOverlay = document.createElement('div')
  weatherOverlay.className = 'hb-renderer-runtime-dialog-layer hb-runtime-no-select'
  weatherOverlay.dataset.runtimeDialogTheme = sceneStyle
  if (!calendarTrigger) weatherOverlay.tabIndex = -1
  weatherOverlay.append(weatherDialog)
  self.container.append(weatherOverlay)
  self.detailsDialog = weatherDialog
  if (stateHandlers) {
    self.detailsStateSync = {
      dialog: weatherDialog,
      handlers: stateHandlers,
    }
  }
  self.registerRuntimeDialogScale(
    weatherOverlay,
    weatherDialog,
    WEATHER_CALENDAR_LANDSCAPE.designWidth,
    WEATHER_CALENDAR_LANDSCAPE.designHeight,
    weatherCalendarDialogSizing,
  )
  let closedByDismiss = false
  const blurPointerTrigger = () => {
      calendarTrigger &&
        calendarActivation === 'pointer' &&
        document.activeElement === calendarTrigger &&
        calendarTrigger.blur()
    },
    dismissDialog = () => {
      if (self.detailsDialog !== weatherDialog || !weatherDialog.open) return
      closedByDismiss = true
      weatherDialog.close()
      blurPointerTrigger()
    }
  weatherSizedHandle.setDismiss?.(dismissDialog)
  self.bindRuntimeDialogOutsideDismiss(weatherOverlay, weatherDialog, weatherDialog, dismissDialog)
  bindRuntimeDialogEscape(weatherDialog, dismissDialog, () => self.detailsDialog === weatherDialog)
  weatherDialog.addEventListener(
    'close',
    () => {
      weatherSizedHandle.dispose()
      self.clearRuntimeDialogScale(weatherDialog)
      const wasCurrentDialog = self.detailsDialog === weatherDialog
      if (wasCurrentDialog) self.detailsDialog = null
      if (self.detailsStateSync?.dialog === weatherDialog) self.detailsStateSync = null
      weatherOverlay.remove()
      if (
        wasCurrentDialog &&
        closedByDismiss &&
        calendarActivation === 'keyboard' &&
        !self.destroyed &&
        calendarTrigger?.isConnected &&
        self.container.contains(calendarTrigger)
      ) {
        calendarTrigger.focus({ preventScroll: true })
      }
      if (!self.detailsDialog) blurPointerTrigger()
    },
    { once: true },
  )
  blurPointerTrigger()
  showRuntimeDialog(weatherDialog)
}
