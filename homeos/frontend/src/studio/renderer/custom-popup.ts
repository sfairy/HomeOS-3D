import { createMediaPlaybackActions, mediaServiceAvailable, revisionedMediaArtwork } from './media-playback'
import { domElement } from '@/studio/shared/util/dom'
import {
  COVER_CLOSED_POSITION_EPSILON,
  createAirerVisual,
  createSwitchVisual,
  compactTargetOccupancy,
  defaultTargetOccupancy,
  entityStateText,
  maxRuntimeEntitySubscriptions,
  popupModuleDialogTitle,
  runtimeDialogLayout,
} from './renderer-primitives'
import { ClimateVisualSyncPayload, ComponentControllerElement, ComponentPayload } from './renderer-types'
import type { PanelRenderer } from './renderer-types'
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
import { paintCoverSlats } from '@/studio/runtime/devices/cover/cover-position-controls'
import { applyXiaomiDeviceProfile } from '../platform/entity-role-profiles'
import {
  bathHeaterModeUsesAirflow,
  climateIsPoweredOn,
  climateModeLabel,
  climatePowerCommand,
  lightColorRgb,
  lightSupportsColor,
  resolveClimateDeviceType,
} from '@/studio/shared/device'
import { formatLineChartValue } from '@/studio/renderer/controls/line-chart-runtime'
import { renderLineChartDetails } from '@/studio/renderer/registry/line-chart-details'
import { playFixedDeviceDropEntrance, playMediaSpeakerEntrance } from './dialog-motion'
import { popupLayoutMetrics as popupLayoutMetricsImpl, popupPages } from '../shared/popup-layout'
import { syncHtmlRangeProgress } from '../shared/util/range-progress'
import { syncedLineChartProperties } from './document'
import {
  AIR_QUALITY_ACCENTS,
  resolveAirQualityDisplay,
  resolveAirQualityGaugeProgress,
} from '../shared/air-purifier-quality'
import { electricBedAngleCssValue, formatElectricBedAngle } from '../shared/electric-bed-angle'
import { createPopupCameraStage } from './popup-camera'
import { bindRuntimeDialogEscape, showRuntimeDialog } from './runtime-dialog-focus'

const POPUP_PAGE_FOOTER_DESIGN_HEIGHT = 64

/** 多页组合弹窗：计算页脚高度并返回动态设计尺寸（上游 `Qo`）。 */
function resolvePagedPopupSizing(metrics: any, compact: boolean, layerWidth: number, layerHeight: number) {
  const targetOccupancy = compact ? compactTargetOccupancy : defaultTargetOccupancy
  const { scale, availableHeight } = runtimeDialogLayout({
    layerWidth,
    layerHeight,
    layoutWidth: metrics.popupWidth,
    layoutHeight: metrics.popupHeight + POPUP_PAGE_FOOTER_DESIGN_HEIGHT,
    fillAvailable: !compact,
    targetOccupancy,
  })
  const available = compact ? Math.min(availableHeight, layerHeight * targetOccupancy) : availableHeight
  const minimum = 44
  const rawFooterHeight = Math.max(minimum / scale, (minimum * metrics.popupHeight) / Math.max(1, available - minimum))
  const footerHeight = Math.max(POPUP_PAGE_FOOTER_DESIGN_HEIGHT, Math.min(288, Math.ceil(rawFooterHeight)))
  return { layout: 'paged', designWidth: metrics.popupWidth, designHeight: metrics.popupHeight + footerHeight }
}

/** 多页组合弹窗底部翻页栏：点击、键盘与左右滑动翻页（上游 `Zo`）。 */
function createCustomPopupFooter(pages: any[], onSelect: (index: number) => boolean, basePopupHeight: number) {
  const footer = document.createElement('footer')
  footer.className = 'hb-custom-popup-footer'
  footer.style.height = `calc(var(--hb-runtime-dialog-design-height) - ${basePopupHeight}px)`
  const readout = document.createElement('span')
  readout.className = 'hb-custom-popup-page'
  readout.setAttribute('aria-live', 'polite')
  const pageName = document.createElement('span')
  const pagePosition = document.createElement('span')
  readout.append(pageName, pagePosition)
  let activeIndex = 0
  let dragState: { id: number; x: number; y: number } | null = null
  let swiped = false
  const step = (delta: number) => {
    const nextIndex = activeIndex + delta
    pages[nextIndex] && onSelect(nextIndex) && update(nextIndex)
  }
  const makeButton = (kind: string, label: string, delta: number) => {
    const button = document.createElement('button')
    button.className = `hb-custom-popup-${kind}`
    button.type = 'button'
    button.setAttribute('aria-label', label)
    button.addEventListener('click', (clickEvent) => {
      if (!swiped || !clickEvent.detail) step(delta)
    })
    return button
  }
  const previousButton = makeButton('previous', '上一页', -1)
  const nextButton = makeButton('next', '下一页', 1)
  const update = (index: number) => {
    activeIndex = index
    previousButton.disabled = activeIndex === 0
    nextButton.disabled = activeIndex === pages.length - 1
    pageName.textContent = pages[activeIndex].name
    pagePosition.textContent = activeIndex + 1 + ' / ' + pages.length
  }
  footer.append(previousButton, readout, nextButton)
  footer.addEventListener('pointerdown', (pointerEvent) => {
    swiped = false
    dragState = null
    if (!pointerEvent.isPrimary || pointerEvent.button !== 0) return
    dragState = { id: pointerEvent.pointerId, x: pointerEvent.clientX, y: pointerEvent.clientY }
    if (pointerEvent.isTrusted && (pointerEvent.target as any)?.setPointerCapture)
      (pointerEvent.target as any).setPointerCapture(pointerEvent.pointerId)
  })
  footer.addEventListener('pointercancel', () => {
    dragState = null
  })
  footer.addEventListener('pointerup', (pointerEvent) => {
    if (dragState?.id !== pointerEvent.pointerId) return
    const deltaX = pointerEvent.clientX - dragState.x
    const deltaY = pointerEvent.clientY - dragState.y
    dragState = null
    if (Math.abs(deltaX) < 36 || Math.abs(deltaX) <= Math.abs(deltaY) * 1.5) return
    swiped = true
    step(deltaX < 0 ? 1 : -1)
  })
  update(0)
  return footer
}

export function showCustomPopup(
  this: PanelRenderer,
  customPopupModule: any,
  { preview: isCustomPopupPreview = false } = {},
) {
  const popupPagesList = popupPages(customPopupModule)
  if (popupPagesList.length > 1) {
    const subscribedEntityIds = new Set<string>(this.runtimeSubscription?.entityIds || [])
    for (const popupPage of popupPagesList)
      for (const popupPageModule of popupPage.modules || [])
        popupPageModule.entityId && subscribedEntityIds.add(String(popupPageModule.entityId))
    if (subscribedEntityIds.size > maxRuntimeEntitySubscriptions) {
      this.options.onError?.(
        new Error(`打开此组合弹窗后实时订阅将超过 ${maxRuntimeEntitySubscriptions} 个实体，请减少关联设备。`),
      )
      return
    }
  }
  this.closeRuntimeDialog()
  let popupHistoryGeneration = ++this.historyPopupGeneration
  this.activePopupId = String(customPopupModule?.id || '')
  this.connectRuntime()
  const customPopupDialog = domElement(document, 'dialog', 'hb-custom-popup-dialog')
  const customPopupCard = domElement(document, 'div', 'hb-custom-popup-card')
  const popupPageMetrics = popupPagesList.map((popupPage: any) =>
    popupLayoutMetricsImpl(popupPage.modules || [], customPopupModule.layout),
  )
  const popupLayoutMetrics = popupPageMetrics.reduce(
    (largestMetrics: any, pageMetrics: any) => (pageMetrics.rows > largestMetrics.rows ? pageMetrics : largestMetrics),
    popupPageMetrics[0],
  )
  const popupWidth = popupLayoutMetrics.popupWidth
  const popupBaseHeight = popupLayoutMetrics.popupHeight
  const popupIsPaged = popupPagesList.length > 1
  const popupHeight = popupBaseHeight + (popupIsPaged ? POPUP_PAGE_FOOTER_DESIGN_HEIGHT : 0)
  customPopupDialog.dataset.runtimeDialogLayout =
    popupLayoutMetrics.rows === 1 && popupLayoutMetrics.columns === 2 ? 'compact' : 'fill'
  customPopupCard.style.width = popupWidth + 'px'
  customPopupCard.style.height = popupIsPaged ? 'var(--hb-runtime-dialog-design-height)' : popupHeight + 'px'
  customPopupCard.style.maxHeight = 'none'
  const customPopupHeading = domElement(document, 'div', 'hb-custom-popup-heading')
  const customPopupTitleBox = document.createElement('div'),
    customPopupTitle = document.createElement('strong')
  customPopupTitle.id = 'hb-custom-popup-title'
  customPopupTitle.textContent = customPopupModule.name || '组合弹窗'
  customPopupTitleBox.append(customPopupTitle)
  customPopupDialog.setAttribute('aria-labelledby', customPopupTitle.id)
  const customPopupCloseButton = document.createElement('button')
  customPopupCloseButton.type = 'button'
  customPopupCloseButton.textContent = '×'
  customPopupCloseButton.setAttribute('aria-label', '关闭组合弹窗')
  customPopupHeading.append(customPopupTitleBox, customPopupCloseButton)
  const customPopupGrid = document.createElement('div')
  customPopupGrid.className = 'hb-custom-popup-grid'
  customPopupGrid.style.gridTemplateColumns = 'repeat(' + popupLayoutMetrics.columns + ', minmax(0, 1fr))'
  customPopupGrid.style.gridTemplateRows = 'repeat(' + popupLayoutMetrics.rows + ', minmax(0, 1fr))'
  const popupCleanupCallbacks: any[] = []
  const mountCustomPopupPage = ({
    page: popupPage,
    metrics: popupLayoutMetrics,
    paged: popupIsPaged,
    rebuild: rebuildPopupPage,
  }: any) => {
    const popupModules = popupPage.modules || []
    customPopupGrid.dataset.popupPageId = popupPage.id
    const popupTimedCallbacks = new Set<number>(),
      schedulePopupTimeout = (callback: () => void, delayMs: number) => {
        const timerId = window.setTimeout(() => {
          popupTimedCallbacks.delete(timerId)
          callback()
        }, delayMs)
        popupTimedCallbacks.add(timerId)
        return timerId
      },
      popupMediaSpeakerVisuals: any[] = [],
      popupControlPanels: any[] = [],
      popupEntranceTargets: any[] = [],
      popupRefreshCallbacks: any = [],
      stateHandlerByPopupEntityId = new Map(),
      registerPopupStateHandler = (popupHandlerEntityId: any, popupHandlerCallback: any) => {
        stateHandlerByPopupEntityId.has(popupHandlerEntityId) ||
          stateHandlerByPopupEntityId.set(popupHandlerEntityId, [])
        stateHandlerByPopupEntityId.get(popupHandlerEntityId).push(popupHandlerCallback)
      }
    popupCleanupCallbacks.push(() => {
      for (const timerId of popupTimedCallbacks) window.clearTimeout(timerId)
      popupTimedCallbacks.clear()
    })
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
      popupModuleSection.className =
        'hb-custom-popup-module hb-custom-popup-module--' + (moduleDeviceProfile.type || 'generic')
      popupModuleSection.style.gridColumn = modulePlacement.x + 1 + ' / span ' + moduleColumnSpan
      popupModuleSection.style.gridRow = modulePlacement.y + 1 + ' / span ' + modulePlacement.height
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
        bedPositionValueElement.textContent = '—'
        bedPositionSection.append(bedPositionIcon, bedPositionValueElement)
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
            bedModelPartIcon.className = 'hb-electric-bed-' + bedModelPart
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
              bedControls.classList.add('hb-electric-bed-capability')
              bedControlSection.append(bedControlTitle, bedControls)
              controlParentElement.append(bedControlSection)
              popupCleanupCallbacks.push(() => bedControls.cleanupCapabilityDetails?.())
              registerPopupStateHandler(blockEntityId, (capabilityStateArg: any) =>
                bedControls.syncCapabilityState?.(capabilityStateArg),
              )
            }
          if (bedModeValue) createBedControlBlock(bedModeControl, '模式', bedModeValue, 'electric-bed')
          else {
            const bedModeTitle = domElement(document, 'strong', null, '模式')
            const bedModeSelect = document.createElement('select')
            bedModeSelect.className = 'hb-capability-select'
            bedModeSelect.disabled = true
            bedModeSelect.append(new Option('未识别到模式实体'))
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
            bedMemoryButton.type = 'button'
            bedMemoryButton.className = 'hb-electric-bed-memory-button'
            bedMemoryButton.textContent =
              memoryMetadata?.name || memoryMetadata?.originalName || '记忆姿势 ' + (memoryIndex + 1)
            bedMemoryButton.disabled = isCustomPopupPreview || !memorySlotEntityId
            bedMemoryButton.addEventListener('click', async () => {
              if (!(isCustomPopupPreview || !memorySlotEntityId || bedMemoryButton.disabled)) {
                bedMemoryButton.disabled = true
                try {
                  await this.callEntityService('button', 'press', memorySlotEntityId),
                    bedMemoryButton.classList.add('is-success'),
                    schedulePopupTimeout(() => bedMemoryButton.classList.remove('is-success'), 900)
                } catch (memoryPressError: any) {
                  this.options.onError?.(memoryPressError)
                } finally {
                  bedMemoryButton.disabled = isCustomPopupPreview || !memorySlotEntityId
                }
              }
            })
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
                angleReadoutValue.textContent = formatElectricBedAngle(bedAngleState)
                angleCssValue !== null &&
                  electricBedModelArea.style.setProperty('--hb-bed-' + angleRoleName + '-angle', angleCssValue)
              }
            applyBedAngle('backrest', electricBedModelArea, backrestReadoutElement.value)
            applyBedAngle('waist', electricBedModelArea, waistReadoutElement.value)
            applyBedAngle('leg', electricBedModelArea, legsReadoutElement.value)
            popupModuleStatus.textContent = '已连接'
          }
          for (const bedAngleEntityId of [bedRoles.backrest, bedRoles.leg, bedRoles.waist].filter(Boolean))
            registerPopupStateHandler(bedAngleEntityId, syncBedAngle)
          syncBedAngle()
          electricBedBodyElement.append(
            bedModeControl,
            electricBedVisualElement,
            bedMemorySection,
            bedAngleControlsSection,
          )
          popupModuleSection.append(electricBedBodyElement)
        } else {
          if (moduleDeviceProfile.type === 'camera') {
            const popupCameraVisualElement = document.createElement('section')
            popupCameraVisualElement.className = 'hb-camera-device-visual hb-custom-camera-device-visual'
            popupCameraVisualElement.setAttribute('aria-hidden', 'true')
            const popupCameraMountIcon = domElement(document, 'i', 'hb-camera-device-mount')
            const popupCameraArmIcon = domElement(document, 'i', 'hb-camera-device-arm')
            const popupCameraBody = domElement(document, 'div', 'hb-camera-device-body')
            const popupCameraLensIcon = domElement(document, 'i', 'hb-camera-device-lens')
            const popupCameraLedIcon = document.createElement('i')
            popupCameraLedIcon.className = 'hb-camera-device-led'
            popupCameraBody.append(popupCameraLensIcon, popupCameraLedIcon)
            popupCameraVisualElement.append(popupCameraMountIcon, popupCameraArmIcon, popupCameraBody)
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
                )
                popupCameraMotionAnimation?.cancel()
                popupCameraMotionAnimation = popupCameraBody.animate(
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
                )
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
              (popupCameraMotionTimeoutId = window.setTimeout(popupCameraTiltTick, 620))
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
              lineChartCurrentLabel.style.color = chartValueColor
              lineChartCurrentUnitElement.style.color = chartValueColor
              lineChartCurrentOutputElement.append(lineChartCurrentLabel, lineChartCurrentUnitElement)
              popupModuleHeading.append(lineChartCurrentOutputElement)
              const syncLineChart = (chartStateArg: any) => {
                  const float = Number.parseFloat(chartStateArg?.state)
                  lineChartCurrentLabel.textContent = Number.isFinite(float)
                    ? formatLineChartValue(float, lineChartModuleOptions.properties?.statePrecision)
                    : chartStateArg?.state || '--'
                  lineChartCurrentUnitElement.textContent = String(chartStateArg?.attributes?.unit_of_measurement || '')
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
                  lineChartPanel.cleanupLineChartHover?.()
                  lineChartPanel.replaceWith(nextLineChartDetails)
                  lineChartPanel = nextLineChartDetails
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
              syncLineChart(popupEntityState)
              syncLineChartState()
              registerPopupStateHandler(entityId, (lineChartStateArg: any) => {
                syncLineChart(lineChartStateArg),
                  lineChartPanel.syncLineChartState?.(lineChartStateArg),
                  syncLineChartState()
              })
              popupCleanupCallbacks.push(() => {
                window.clearTimeout(chartRefreshTimer), lineChartPanel.cleanupLineChartHover?.()
              })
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
                  })
                  popupModuleStatus.textContent = isModuleUnavailable
                    ? '当前不可用'
                    : isMomentaryButton
                      ? toggleStatusValue === 'success'
                        ? '执行成功'
                        : isModuleTogglePending
                          ? '正在执行'
                          : '按下执行'
                      : isModuleOn
                        ? '已开启'
                        : '已关闭'
                  popupModuleStatus.classList.toggle(
                    'is-live',
                    (isMomentaryButton ? isModuleTogglePending || toggleStatusValue === 'success' : isModuleOn) &&
                      !isModuleUnavailable,
                  )
                }
                togglePressHandler = async () => {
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
                        await new Promise<void>((timeoutResolve) => {
                          schedulePopupTimeout(() => timeoutResolve(), 900)
                        }))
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
                }
                syncPopupModuleState(popupEntityState)
                registerPopupStateHandler(entityId, syncPopupModuleState)
                popupModuleSection.append(switchVisual.visual)
              } else {
                if (moduleDeviceProfile.type === 'light') {
                  let popupBathLightControl: any = null
                  popupModuleHeading.classList.add('has-light-visual')
                  const popupLightVisualElement = document.createElement('button')
                  popupLightVisualElement.type = 'button'
                  popupLightVisualElement.className = 'hb-light-visual hb-custom-light-visual'
                  popupLightVisualElement.style.animationDelay = 0.08 + moduleIndex * 0.07 + 's'
                  popupLightVisualElement.inert = isCustomPopupPreview
                  popupLightVisualElement.setAttribute('aria-disabled', String(isCustomPopupPreview))
                  const lightVisualAuraElement = domElement(document, 'div', 'hb-light-visual-aura')
                  const lightVisualLampElement = domElement(document, 'div', 'hb-light-visual-lamp')
                  for (const lightVisualPart of ['cord', 'shade', 'bulb', 'filament']) {
                    const lightVisualPartIcon = document.createElement('i')
                    lightVisualPartIcon.className = 'hb-light-visual-' + lightVisualPart
                    lightVisualLampElement.append(lightVisualPartIcon)
                  }
                  popupLightVisualElement.append(lightVisualAuraElement, lightVisualLampElement)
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
                          (lightVisualValue.isOn = lightValueInput.state === 'on')
                      Number.isFinite(Number(lightValueInput.brightnessPercent))
                        ? (lightVisualValue.brightnessPercent = Number(lightValueInput.brightnessPercent))
                        : Number.isFinite(Number(lightVisualAttributes.brightness)) &&
                          (lightVisualValue.brightnessPercent = (Number(lightVisualAttributes.brightness) / 255) * 100)
                      Number.isFinite(Number(lightValueInput.colorTemperatureKelvin))
                        ? (lightVisualValue.colorTemperatureKelvin = Number(lightValueInput.colorTemperatureKelvin))
                        : Number.isFinite(Number(lightVisualAttributes.color_temp_kelvin))
                          ? (lightVisualValue.colorTemperatureKelvin = Number(lightVisualAttributes.color_temp_kelvin))
                          : Number.isFinite(Number(lightVisualAttributes.color_temp)) &&
                            (lightVisualValue.colorTemperatureKelvin =
                              1000000 / Number(lightVisualAttributes.color_temp))
                      Object.hasOwn(lightValueInput, 'colorRgb')
                        ? (lightVisualValue.colorRgb = lightValueInput.colorRgb)
                        : lightValueInput.attributes &&
                          supportsLightColor &&
                          (lightVisualValue.colorRgb = lightColorRgb(lightVisualAttributes))
                      const brightnessLevel = Math.max(
                          1,
                          Math.min(100, Number(lightVisualValue.brightnessPercent) || 1),
                        ),
                        colorBlendRatio =
                          (Math.max(2000, Math.min(6500, Number(lightVisualValue.colorTemperatureKelvin) || 4250)) -
                            2000) /
                          4500,
                        coldColorRgb = [255, 132, 42],
                        warmRgbChannel = [172, 225, 255],
                        blendedRgbChannels =
                          lightVisualValue.colorRgb ||
                          coldColorRgb.map((channelValue, rgbChannelIndex) =>
                            Math.round(
                              channelValue + (warmRgbChannel[rgbChannelIndex] - channelValue) * colorBlendRatio,
                            ),
                          )
                      popupLightVisualElement.classList.toggle('is-on', lightVisualValue.isOn)
                      popupLightVisualElement.style.setProperty(
                        '--hb-light-visual-color',
                        'rgb(' + blendedRgbChannels.join(',') + ')',
                      )
                      popupLightVisualElement.style.setProperty(
                        '--hb-light-visual-opacity',
                        lightVisualValue.isOn ? String(0.08 + (brightnessLevel / 100) * 0.92) : '0',
                      )
                      popupLightVisualElement.style.setProperty(
                        '--hb-light-visual-blur',
                        Math.round(15 + brightnessLevel * 1.14) + 'px',
                      )
                      popupLightVisualElement.style.setProperty(
                        '--hb-light-visual-scale',
                        String(0.62 + (brightnessLevel / 100) * 1.05),
                      )
                      popupLightVisualElement.setAttribute('aria-pressed', String(lightVisualValue.isOn))
                      popupLightVisualElement.setAttribute(
                        'aria-label',
                        '' +
                          popupModuleTitle.textContent +
                          (lightVisualValue.isOn ? '已开启，点击关闭' : '已关闭，点击开启'),
                      )
                      popupModuleStatus.textContent = lightVisualValue.isOn ? '已开启' : '已关闭'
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
                  })
                  popupBathLightControl = this.createLightDetailsControls(entityId, popupEntityState, {
                    interactive: !isCustomPopupPreview,
                    onTurnOn: () => {
                      syncLightVisual({
                        isOn: true,
                      })
                    },
                    onVisualChange: syncLightVisual,
                  })
                  popupCleanupCallbacks.push(() => popupBathLightControl?.cleanupLightDetails?.())
                  registerPopupStateHandler(entityId, (popupLightStateArg: any) => {
                    syncLightVisual(popupLightStateArg), popupBathLightControl?.syncLightState?.(popupLightStateArg)
                  })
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
                                  moduleDeviceProfile.deviceType ||
                                  moduleDeviceProfile.properties?.deviceType ||
                                  'auto',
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
                    climateVisualElement.type = 'button'
                    climateVisualElement.className = 'hb-climate-visual hb-custom-climate-visual'
                    climateVisualElement.classList.toggle('is-bath-heater', heaterType === 'bath-heater')
                    climateVisualElement.classList.toggle('is-water-heater', heaterType === 'water-heater')
                    heaterType === 'water-heater' &&
                      popupEntranceTargets.push({
                        visual: climateVisualElement,
                        distance: 168,
                        delay: 100 + moduleIndex * 45,
                      })
                    climateVisualElement.inert = isCustomPopupPreview
                    climateVisualElement.setAttribute('aria-disabled', String(isCustomPopupPreview))
                    const climateVisualUnitBox = domElement(document, 'div', 'hb-climate-visual-unit')
                    const climateVisualBrandElement = document.createElement('span')
                    climateVisualBrandElement.className = 'hb-climate-visual-brand'
                    climateVisualBrandElement.textContent =
                      heaterType === 'bath-heater'
                        ? 'BATH HEATER'
                        : heaterType === 'water-heater'
                          ? 'SMART WATER'
                          : 'SMART AIR'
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
                        climateVisualElement.classList.toggle('is-on', isClimateOn)
                        climateVisualElement.classList.toggle('is-running', isClimateRunning)
                        climateVisualElement.classList.toggle(
                          'is-airflow-mode',
                          heaterType === 'bath-heater' && isClimateOn && bathHeaterModeUsesAirflow(climateMode),
                        )
                        climateVisualElement.dataset.visualMode = visualMode
                        climateVisualElement.style.setProperty('--hb-climate-visual-accent', climateVisualAccentColor)
                        const finite =
                          targetTemperature != null &&
                          targetTemperature !== '' &&
                          Number.isFinite(Number(targetTemperature))
                        climateVisualDisplayElement.textContent = isClimateOn
                          ? finite
                            ? Number(targetTemperature) + '°'
                            : climateModeLabel(climateMode, heaterType, climateModeLabelOptions)
                          : 'OFF'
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
                          popupModuleStatus.textContent = climateModeLabel(
                            climateStateMode,
                            heaterType,
                            climateModeLabelOptions,
                          )
                          popupModuleStatus.classList.toggle('is-live', climateStateVisualMode !== 'off')
                          popupModuleStatus.classList.toggle('is-running', isClimateStateRunning)
                          popupModuleStatus.style.setProperty('--hb-climate-accent', climateStateAccent)
                          popupModuleStatus.style.setProperty('--hb-climate-accent-soft', climateStateAccentSoft)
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
                      moduleBathLightControl = this.createBathHeaterLightControl(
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
                      )
                      climateDetailsControls.append(moduleBathLightControl)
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
                    climateRightColumn.className = 'hb-custom-climate-right'
                    climateThermostatElement && climateLeftColumn.append(climateThermostatElement)
                    fanSliderElement && climateLeftColumn.append(fanSliderElement)
                    climateRightColumn.append(
                      climateVisualElement,
                      ...climateChildElements.filter(
                        (remainingChild) =>
                          remainingChild !== climateThermostatElement && remainingChild !== fanSliderElement,
                      ),
                    )
                    const hasPrimaryControls = !!(climateThermostatElement || fanSliderElement)
                    climateDetailsControls.classList.toggle('without-primary-controls', !hasPrimaryControls)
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
                    })
                    registerPopupStateHandler(entityId, (popupClimateStateArg: any) => {
                      ;(currentClimateState = popupClimateStateArg),
                        climateDetailsControls.syncClimateState?.(popupClimateStateArg)
                    })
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
                          (isCoverAirer ? relatedAirerLightEntity(this.entityMetadata, entityId) : null)?.entityId ||
                          '',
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
                          (isCoverAirer ? relatedAirerMotorSpeedSensor(this.entityMetadata, entityId) : null)
                            ?.entityId || '',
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
                      coverVisualElement.type = 'button'
                      coverVisualElement.className = 'hb-cover-visual hb-custom-cover-visual'
                      coverVisualElement.inert = isCustomPopupPreview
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
                        coverSlatIcon.style.setProperty('--hb-cover-retracted-shift', retractedShiftPx + 'px')
                        coverSlatIcon.append(coverSlatDetailIcon)
                        coverSlatsBox.append(coverSlatIcon)
                      }
                      const coverWindowIcon = document.createElement('i')
                      coverWindowIcon.className = 'hb-cover-visual-window'
                      coverVisualElement.classList.toggle('is-dream', isDreamCurtain)
                      coverVisualElement.classList.toggle('is-airer', isCoverAirer)
                      coverVisualElement.classList.add('direction-' + coverDirection)
                      coverVisualElement.append(
                        coverWindowIcon,
                        coverRailIcon,
                        coverLeftPanelIcon,
                        coverRightPanelIcon,
                        coverSlatsBox,
                      )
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
                        )
                        coverVisualElement.classList.toggle('is-light-unavailable', isCoverAirerLightUnavailable)
                        coverVisualElement.disabled = isCustomPopupPreview || isCoverAirerLightUnavailable
                        coverVisualElement.setAttribute(
                          'aria-pressed',
                          String(isCoverAirerLightOn && !isCoverAirerLightUnavailable),
                        )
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
                          airerCurrentPosition = clampedAirerPosition
                          coverVisualElement.style.setProperty('--hb-cover-open-position', clampedAirerPosition + '%')
                          coverVisualElement.style.setProperty(
                            '--hb-airer-drop',
                            airerVisualDrop(clampedAirerPosition) + 'px',
                          )
                          coverVisualElement.style.setProperty(
                            '--hb-cover-panel-width',
                            45.9 - clampedAirerPosition * 0.331 + '%',
                          )
                          coverVisualElement.style.setProperty(
                            '--hb-cover-single-panel-width',
                            91.8 - clampedAirerPosition * 0.79 + '%',
                          )
                          paintCoverSlats(coverVisualElement, clampedAirerPosition, coverTiltEndpointsValue)
                          coverVisualElement.classList.toggle(
                            'is-open',
                            isDreamCurtain
                              ? isCoverFullyOpen
                              : coverDisplayState === 'open' || coverDisplayState === 'opening',
                          )
                          coverVisualElement.classList.toggle(
                            'is-moving',
                            airerEntityState === 'opening' || airerEntityState === 'closing',
                          )
                          coverVisualElement.setAttribute(
                            'aria-pressed',
                            String(
                              isDreamCurtain
                                ? isCoverFullyOpen
                                : coverDisplayState === 'open' || coverDisplayState === 'opening',
                            ),
                          )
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
                                  }[coverDisplayState] || Math.round(clampedAirerPosition) + '%')
                          popupModuleStatus.classList.toggle(
                            'is-live',
                            isDreamCurtain
                              ? isCoverFullyOpen
                              : coverDisplayState === 'open' || coverDisplayState === 'opening',
                          )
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
                            coverVisualElement.classList.toggle('is-curtain-retracted', isCurtainFolded)
                            coverVisualElement.classList.toggle('is-curtain-moving', isAirerCurtainMoving)
                            coverVisualElement.dataset.curtainRetracted = String(isCurtainFolded)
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
                      })
                      registerPopupStateHandler(entityId, (coverSyncStateArg: any) => {
                        ;(currentCoverState = coverSyncStateArg),
                          coverDetailsControls.syncCoverState?.(coverSyncStateArg)
                      })
                      coverAirerLightEntityId && registerPopupStateHandler(coverAirerLightEntityId, syncAirerLight)
                      coverPositionCommandEntityId &&
                        registerPopupStateHandler(coverPositionCommandEntityId, (popupCoverCommandArg: any) =>
                          coverDetailsControls.syncCoverPositionState?.(popupCoverCommandArg),
                        )
                      coverPositionEntityId &&
                        registerPopupStateHandler(coverPositionEntityId, (popupCoverPositionStateArg: any) => {
                          coverDetailsControls.syncCoverPositionCommandState?.(popupCoverPositionStateArg),
                            coverPositionCommandEntityId ||
                              coverDetailsControls.syncCoverPositionState?.(popupCoverPositionStateArg)
                        })
                      airerMotorEntityId &&
                        registerPopupStateHandler(airerMotorEntityId, (airerMotorStateArg: any) =>
                          coverDetailsControls.syncAirerMotorState?.(airerMotorStateArg),
                        )
                      popupCleanupCallbacks.push(() => coverDetailsControls.cleanupCoverDetails?.())
                      coverLayoutBox.append(coverVisualElement, coverDetailsControls)
                      popupModuleSection.append(coverLayoutBox)
                    } else {
                      if (moduleDeviceProfile.type === 'air-purifier') {
                        let airPurifierSnapshot = popupEntityState || {
                          entityId: entityId,
                          state: 'unknown',
                          attributes: {} as Record<string, any>,
                        }
                        const popupAirPurifierVisualElement = document.createElement('button')
                        popupAirPurifierVisualElement.type = 'button'
                        popupAirPurifierVisualElement.className = 'hb-air-purifier-visual hb-custom-air-purifier-visual'
                        popupAirPurifierVisualElement.inert = isCustomPopupPreview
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
                        popupPurifierDisplayIcon.append(popupPurifierDisplayLabel)
                        popupPurifierBodyIcon.append(
                          popupPurifierTopIcon,
                          popupPurifierVentIcon,
                          popupPurifierDisplayIcon,
                        )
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
                        popupPurifierDeviceStatus.textContent = '设备状态 --'
                        popupPurifierQualityValueElement.append(popupPurifierQualityNumberElement)
                        popupPurifierGaugeContentElement.append(
                          popupPurifierQualityCaption,
                          popupPurifierQualityValueElement,
                          popupPurifierDeviceStatus,
                        )
                        popupPurifierGaugeBox.append(
                          popupPurifierArcStartIcon,
                          popupPurifierArcEndIcon,
                          popupPurifierGaugeContentElement,
                        )
                        popupPurifierGaugeWrapElement.append(popupPurifierGaugeOrbitIcon, popupPurifierGaugeBox)
                        const popupPurifierControlsSection = document.createElement('section')
                        popupPurifierControlsSection.className = 'hb-air-purifier-controls-pane'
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
                                metricCandidateGroup.ids.find((knownEntityId) =>
                                  this.entityMetadata.has(knownEntityId),
                                ),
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
                            'hb-air-purifier-secondary-metric hb-air-purifier-secondary-metric--' +
                            popupMetricEntry.role
                          const popupMetricLabel = document.createElement('small')
                          popupMetricLabel.textContent =
                            (popupMetricLabels as any)[popupMetricEntry.role] || popupMetricEntry.role
                          const popupMetricValueElement = document.createElement('strong')
                          popupMetricRow.append(popupMetricLabel, popupMetricValueElement)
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
                          syncPopupMetric(resolveEntityStateById(popupMetricEntry.id))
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
                            popupPurifierQualityNumberElement.textContent = airQualityDisplayText || '--'
                            popupPurifierGaugeBox.style.setProperty(
                              '--hb-air-purifier-progress',
                              resolveAirQualityGaugeProgress(popupQualityLevel, particulateStateValue?.state) + '%',
                            )
                            popupPurifierGaugeBox.classList.toggle('is-warning', popupQualityLevel === 'warning')
                            popupPurifierGaugeBox.classList.toggle('is-poor', popupQualityLevel === 'poor')
                            popupModuleSection.style.setProperty('--hb-air-purifier-accent', popupPurifierAccent)
                            popupModuleSection.style.setProperty(
                              '--hb-air-purifier-accent-soft',
                              popupPurifierAccentSoft,
                            )
                          }
                        airQualityRoleEntityId && registerPopupStateHandler(airQualityRoleEntityId, syncPopupAirQuality)
                        particulateRoleEntityId &&
                          particulateRoleEntityId !== airQualityRoleEntityId &&
                          registerPopupStateHandler(particulateRoleEntityId, syncPopupAirQuality)
                        syncPopupAirQuality()
                        const syncPopupPurifierState = (nextPopupPurifierState = airPurifierSnapshot) => {
                          airPurifierSnapshot = nextPopupPurifierState || airPurifierSnapshot
                          const lowerCase6 = String(airPurifierSnapshot?.state || '').toLowerCase(),
                            isPopupPurifierUnavailable = ['unknown', 'unavailable'].includes(lowerCase6),
                            isPopupPurifierOn = !isPopupPurifierUnavailable && lowerCase6 !== 'off'
                          popupPurifierDisplayLabel.textContent = isPopupPurifierOn ? 'ON' : 'OFF'
                          popupAirPurifierVisualElement.classList.toggle('is-on', isPopupPurifierOn)
                          popupAirPurifierVisualElement.classList.toggle('is-unavailable', isPopupPurifierUnavailable)
                          popupAirPurifierVisualElement.setAttribute('aria-pressed', String(isPopupPurifierOn))
                          popupAirPurifierVisualElement.setAttribute(
                            'aria-label',
                            '' +
                              popupModuleTitle.textContent +
                              (isPopupPurifierOn ? '已开启，点击关闭' : '已关闭，点击开启'),
                          )
                          popupModuleStatus.textContent = isPopupPurifierUnavailable
                            ? '当前不可用'
                            : isPopupPurifierOn
                              ? '已开启'
                              : '已关闭'
                          popupModuleStatus.classList.toggle('is-live', isPopupPurifierOn)
                          popupPurifierDeviceStatus.textContent = isPopupPurifierUnavailable
                            ? '设备不可用'
                            : isPopupPurifierOn
                              ? '净化中'
                              : '已关闭'
                          popupPurifierGaugeBox.classList.toggle('is-running', isPopupPurifierOn)
                          popupPurifierGaugeOrbitIcon.classList.toggle('is-running', isPopupPurifierOn)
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
                            syncPopupPurifierState(previousPopupPurifierState),
                              this.options.onError?.(popupPurifierError)
                          } finally {
                            ;(isPopupPurifierPending = false),
                              popupAirPurifierVisualElement.removeAttribute('aria-busy')
                          }
                        })
                        registerPopupStateHandler(entityId, syncPopupPurifierState)
                        popupModuleHeading.append(popupAirPurifierVisualElement)
                        popupPurifierSummarySection.append(popupPurifierGaugeWrapElement, popupSecondaryMetricsElement)
                        popupPurifierLayoutBox.append(popupPurifierSummarySection, popupPurifierControlsSection)
                        popupModuleSection.append(popupPurifierLayoutBox)
                      } else {
                        if (moduleDeviceProfile.type === 'media-player') {
                          popupModuleTitle.textContent = popupModuleDialogTitle(
                            moduleDeviceProfile,
                            popupEntityState,
                            '媒体',
                          )
                          popupModuleSection.classList.add('hb-media-player-details')
                          const popupMediaSpeakerVisualElement = document.createElement('div')
                          popupMediaSpeakerVisualElement.className = 'hb-media-speaker-visual'
                          popupMediaSpeakerVisualElement.setAttribute('aria-hidden', 'true')
                          popupMediaSpeakerVisuals.push(popupMediaSpeakerVisualElement)
                          const popupSpeakerBodyIcon = domElement(document, 'i', 'hb-media-speaker-body')
                          const popupSpeakerArtworkImage = document.createElement('img')
                          popupSpeakerArtworkImage.className = 'hb-media-speaker-artwork'
                          popupSpeakerArtworkImage.alt = ''
                          popupSpeakerArtworkImage.hidden = true
                          const popupSpeakerLightIcon = document.createElement('i')
                          popupSpeakerLightIcon.className = 'hb-media-speaker-light'
                          popupMediaSpeakerVisualElement.append(
                            popupSpeakerBodyIcon,
                            popupSpeakerArtworkImage,
                            popupSpeakerLightIcon,
                          )
                          popupModuleHeading.append(popupMediaSpeakerVisualElement)
                          const popupMediaBody: any = document.createElement('div')
                          popupMediaBody.className = 'hb-media-player-details-body hb-custom-media-player-body'
                          const popupNowPlayingSection: any = document.createElement('section')
                          popupNowPlayingSection.className = 'hb-media-player-now-playing'
                          const popupMediaArtworkImage = document.createElement('img')
                          popupMediaArtworkImage.className = 'hb-media-player-artwork'
                          popupMediaArtworkImage.alt = ''
                          popupMediaArtworkImage.hidden = true
                          const popupMediaCopyBox = domElement(document, 'div', 'hb-media-player-copy')
                          const popupMediaTitleLabel = document.createElement('strong'),
                            popupMediaSubtitleLabel = document.createElement('span'),
                            popupMediaProgressRow = document.createElement('div')
                          popupMediaProgressRow.className = 'hb-media-player-progress'
                          popupMediaProgressRow.hidden = true
                          const popupMediaProgressBar = document.createElement('progress')
                          popupMediaProgressBar.max = 1
                          popupMediaProgressBar.value = 0
                          const popupMediaTimeRow = document.createElement('span'),
                            popupMediaElapsedLabel = document.createElement('time'),
                            popupMediaDurationLabel = document.createElement('time')
                          popupMediaTimeRow.append(popupMediaElapsedLabel, popupMediaDurationLabel)
                          popupMediaProgressRow.append(popupMediaProgressBar, popupMediaTimeRow)
                          popupMediaCopyBox.append(popupMediaTitleLabel, popupMediaSubtitleLabel, popupMediaProgressRow)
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
                          popupMediaVolumeSlider.type = 'range'
                          /* 统一滑条观感由 main.css 的 `hos-range-ui` 提供。 */
                          popupMediaVolumeSlider.classList.add('hos-range-ui')
                          popupMediaVolumeSlider.min = '0'
                          popupMediaVolumeSlider.max = '1'
                          popupMediaVolumeSlider.step = '.01'
                          popupMediaVolumeSlider.disabled = isCustomPopupPreview
                          popupMediaVolumeSection.append(popupMediaVolumeHeading, popupMediaVolumeSlider)
                          let popupArtworkUrl = '',
                            popupMediaDuration: any = null,
                            popupInitialPosition = 0,
                            popupPlaybackUpdatedAtMs: any = null,
                            isPopupVolumeDragging = false,
                            popupMediaPlaying = false,
                            mediaPositionTimer: any = null,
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
                                Math.floor(popupWholeSeconds / 60) +
                                ':' +
                                String(popupWholeSeconds % 60).padStart(2, '0')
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
                                ))
                              popupMediaPositionSeconds = Math.max(
                                0,
                                Math.min(popupMediaDuration, popupMediaPositionSeconds),
                              )
                              popupMediaProgressRow.hidden = false
                              popupMediaProgressBar.max = popupMediaDuration
                              popupMediaProgressBar.value = popupMediaPositionSeconds
                              popupMediaElapsedLabel.textContent = formatPopupMediaTime(popupMediaPositionSeconds)
                              popupMediaDurationLabel.textContent = formatPopupMediaTime(popupMediaDuration)
                            },
                            syncMediaPositionTimer = () => {
                              if (popupMediaPlaying) {
                                mediaPositionTimer === null &&
                                  (mediaPositionTimer = window.setInterval(popupMediaPositionTick, 1000))
                              } else if (mediaPositionTimer !== null) {
                                window.clearInterval(mediaPositionTimer)
                                mediaPositionTimer = null
                              }
                            }
                          popupCleanupCallbacks.push(() => {
                            mediaPositionTimer !== null && window.clearInterval(mediaPositionTimer)
                            mediaPositionTimer = null
                            window.clearTimeout(popupVolumeCommitTimer)
                            window.clearTimeout(popupVolumeSyncTimer)
                          })
                          popupMediaArtworkImage.addEventListener('error', () => {
                            ;(popupMediaArtworkImage.hidden = true),
                              popupNowPlayingSection.classList.remove('has-artwork')
                          })
                          popupMediaArtworkImage.addEventListener('load', () => {
                            ;(popupMediaArtworkImage.hidden = false),
                              popupNowPlayingSection.classList.add('has-artwork')
                          })
                          popupSpeakerArtworkImage.addEventListener('error', () => {
                            ;(popupSpeakerArtworkImage.hidden = true),
                              popupMediaSpeakerVisualElement.classList.remove('has-artwork')
                          })
                          popupSpeakerArtworkImage.addEventListener('load', () => {
                            ;(popupSpeakerArtworkImage.hidden = false),
                              popupMediaSpeakerVisualElement.classList.add('has-artwork')
                          })
                          const isPopupVolumeClose = (popupLeftVolume: any, popupRightVolume: any) =>
                              Number.isFinite(popupLeftVolume) &&
                              Number.isFinite(popupRightVolume) &&
                              Math.abs(popupLeftVolume - popupRightVolume) <= 0.005,
                            applyPopupVolume = (popupRawVolume: any) => {
                              popupVolumeLevel = Math.max(0, Math.min(1, Number(popupRawVolume) || 0))
                              popupMediaVolumeSlider.value = String(popupVolumeLevel)
                              syncHtmlRangeProgress(popupMediaVolumeSlider)
                              popupMediaVolumeOutputElement.textContent = Math.round(popupVolumeLevel * 100) + '%'
                            },
                            commitPopupVolume = async () => {
                              if (
                                (window.clearTimeout(popupVolumeCommitTimer),
                                (popupVolumeCommitTimer = null),
                                isPopupVolumeSyncing || popupPendingVolume === null)
                              )
                                return
                              const popupCommittedVolume = popupPendingVolume
                              popupPendingVolume = null
                              isPopupVolumeSyncing = true
                              try {
                                await this.callEntityService('media_player', 'volume_set', entityId, {
                                  volume_level: popupCommittedVolume,
                                })
                              } catch (popupVolumeError: any) {
                                popupPendingVolume = null
                                popupLastCommittedVolume = null
                                window.clearTimeout(popupVolumeSyncTimer)
                                popupDraggingValue !== null && applyPopupVolume(popupDraggingValue)
                                this.options.onError?.(popupVolumeError)
                              } finally {
                                isPopupVolumeSyncing = false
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
                              popupLastCommittedVolume = popupNewVolumeLevel
                              popupPendingVolume = popupNewVolumeLevel
                              window.clearTimeout(popupVolumeSyncTimer)
                              isPopupVolumeSyncing ||
                                (window.clearTimeout(popupVolumeCommitTimer),
                                (popupVolumeCommitTimer = window.setTimeout(commitPopupVolume, 120)))
                            }
                          popupMediaVolumeSlider.addEventListener('input', () =>
                            applyPopupVolume(popupMediaVolumeSlider.value),
                          )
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
                            popupModuleStatus.textContent =
                              (popupMediaStateLabels as any)[lowerCase7] || nextPopupMediaState?.state || '未知状态'
                            popupModuleStatus.classList.toggle('is-live', ['playing', 'paused'].includes(lowerCase7))
                            popupMediaTitleLabel.textContent =
                              popupMediaAttributes.media_title ||
                              popupMediaAttributes.media_series_title ||
                              popupMediaAttributes.app_name ||
                              popupMediaAttributes.source ||
                              '暂无播放内容'
                            popupMediaSubtitleLabel.textContent =
                              [popupMediaAttributes.media_artist, popupMediaAttributes.media_album_name]
                                .filter(Boolean)
                                .join(' · ') ||
                              popupMediaAttributes.media_content_type ||
                              '媒体播放器'
                            syncPopupPlaybackActions(nextPopupMediaState)
                            popupMediaSpeakerVisualElement.classList.toggle('is-playing', lowerCase7 === 'playing')
                            popupMediaSpeakerVisualElement.classList.toggle('is-paused', lowerCase7 === 'paused')
                            popupMediaSpeakerVisualElement.classList.toggle(
                              'is-off',
                              ['off', 'unavailable', 'unknown'].includes(lowerCase7),
                            )
                            popupMediaDuration = Number.isFinite(Number(popupMediaAttributes.media_duration))
                              ? Number(popupMediaAttributes.media_duration)
                              : null
                            popupInitialPosition = Number.isFinite(Number(popupMediaAttributes.media_position))
                              ? Number(popupMediaAttributes.media_position)
                              : 0
                            const popupPositionUpdatedAtMs = Date.parse(
                              String(popupMediaAttributes.media_position_updated_at || ''),
                            )
                            popupPlaybackUpdatedAtMs = Number.isFinite(popupPositionUpdatedAtMs)
                              ? popupPositionUpdatedAtMs
                              : null
                            isPopupVolumeDragging = lowerCase7 === 'playing'
                            popupMediaPlaying = lowerCase7 === 'playing'
                            popupMediaPositionTick()
                            syncMediaPositionTimer()
                            const popupReportVolumeLevel = Number(popupMediaAttributes.volume_level)
                            popupMediaVolumeSlider.disabled =
                              isCustomPopupPreview || !mediaServiceAvailable(nextPopupMediaState, 'volume_set')
                            popupMediaVolumeSection.hidden = !Number.isFinite(popupReportVolumeLevel)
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
                          popupNowPlayingSection.append(mediaBrowserControl2.root)
                          syncPopupMediaState(popupEntityState)
                          registerPopupStateHandler(entityId, syncPopupMediaState)
                          popupMediaBody.append(popupNowPlayingSection, popupMediaActionsRow, popupMediaVolumeSection)
                          popupControlPanels.push(mediaBrowserControl2.panel)
                          popupModuleSection.append(popupMediaBody)
                        } else {
                          const popupModuleStatusNote = domElement(document, 'p', 'hb-custom-popup-generic')
                          const syncPopupModuleStatus = (popupModuleStateArg: any) => {
                            popupModuleStatusNote.textContent =
                              '当前状态：' + (popupModuleStateArg?.state ?? '暂无状态')
                          }
                          syncPopupModuleStatus(popupEntityState)
                          registerPopupStateHandler(entityId, syncPopupModuleStatus)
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
    if (!popupModules.length) {
      const popupEmptyNote = document.createElement('p')
      popupEmptyNote.className = 'hb-custom-popup-generic'
      popupEmptyNote.textContent = '这个组合弹窗还没有添加模块。'
      customPopupGrid.append(popupEmptyNote)
    }
    customPopupCard.append(...popupControlPanels)
    popupCleanupCallbacks.push(() => {
      for (const popupControlPanel of popupControlPanels) popupControlPanel.remove()
    })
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
    this.detailsStateSync = {
      dialog: customPopupDialog,
      popupPage: popupPage,
      handlers: stateHandlerByPopupEntityId,
      refreshHistory: () => popupRefreshCallbacks.forEach((popupRefreshCallback: any) => popupRefreshCallback()),
      refreshEntityCatalog: () => {
        this.detailsDialog !== customPopupDialog ||
          !customPopupDialog.open ||
          this.detailsStateSync?.handlers !== stateHandlerByPopupEntityId ||
          (popupStructureKey(popupModules) !== previousStructureKey &&
            (popupIsPaged
              ? rebuildPopupPage(currentPopupPageIndex)
              : this.showCustomPopup(customPopupModule, {
                  preview: isCustomPopupPreview,
                })))
      },
    }
    return () => {
      for (const popupSpeakerVisualElement of popupMediaSpeakerVisuals) {
        const mediaSpeakerAnimation = playMediaSpeakerEntrance(popupSpeakerVisualElement)
        mediaSpeakerAnimation && popupCleanupCallbacks.push(() => mediaSpeakerAnimation.cancel())
      }
      for (const popupEntranceTarget of popupEntranceTargets) {
        const popupEntranceAnimation = playFixedDeviceDropEntrance(popupEntranceTarget.visual, popupEntranceTarget)
        popupEntranceAnimation && popupCleanupCallbacks.push(() => popupEntranceAnimation.cancel())
      }
    }
  }
  let currentPopupPageIndex = 0
  const rebuildPopupPage = (pageIndex: number) => {
    if (
      !customPopupDialog.open ||
      this.detailsDialog !== customPopupDialog ||
      this.historyPopupGeneration !== popupHistoryGeneration
    )
      return false
    currentPopupPageIndex = pageIndex
    popupHistoryGeneration = ++this.historyPopupGeneration
    this.detailsStateSync = null
    for (const popupCleanupFn of popupCleanupCallbacks.splice(0)) popupCleanupFn()
    customPopupGrid.replaceChildren()
    customPopupGrid.scrollTop = 0
    const finishPopupPage = mountCustomPopupPage({
      page: popupPagesList[pageIndex],
      metrics: popupPageMetrics[pageIndex],
      paged: popupIsPaged,
      rebuild: () => rebuildPopupPage(pageIndex),
    })
    this.runtimeSubscription && (this as any).updateChartHints?.(this.runtimeSubscription)
    this.refreshHistorySeries()
    finishPopupPage()
    return true
  }
  customPopupCard.append(customPopupHeading, customPopupGrid)
  popupIsPaged && customPopupCard.append(createCustomPopupFooter(popupPagesList, rebuildPopupPage, popupBaseHeight))
  customPopupDialog.append(customPopupCard)
  const customPopupOverlay = document.createElement('div')
  customPopupOverlay.className =
    'hb-renderer-runtime-dialog-layer' + (this.options.editable ? '' : ' hb-runtime-no-select')
  customPopupOverlay.tabIndex = -1
  customPopupOverlay.dataset.runtimeDialogTheme = this.runtimeDialogTheme()
  customPopupOverlay.append(customPopupDialog)
  this.container.append(customPopupOverlay)
  this.detailsDialog = customPopupDialog
  const finishInitialPopupPage = mountCustomPopupPage({
    page: popupPagesList[0],
    metrics: popupPageMetrics[0],
    paged: popupIsPaged,
    rebuild: () => rebuildPopupPage(0),
  })
  const resolvePopupSizing = popupIsPaged
    ? (layerWidth: number, layerHeight: number) =>
        resolvePagedPopupSizing(
          popupLayoutMetrics,
          customPopupDialog.dataset.runtimeDialogLayout === 'compact',
          layerWidth,
          layerHeight,
        )
    : undefined
  this.registerRuntimeDialogScale(
    customPopupOverlay,
    customPopupDialog,
    popupWidth,
    popupBaseHeight + (popupIsPaged ? POPUP_PAGE_FOOTER_DESIGN_HEIGHT : 0),
    resolvePopupSizing,
  )
  customPopupCloseButton.addEventListener('click', () => customPopupDialog.close())
  this.bindRuntimeDialogOutsideDismiss(customPopupOverlay, customPopupDialog, customPopupCard)
  bindRuntimeDialogEscape(customPopupDialog, () => customPopupDialog.close())
  customPopupDialog.addEventListener(
    'close',
    () => {
      for (const popupCleanupFn of popupCleanupCallbacks.splice(0)) popupCleanupFn()
      this.clearRuntimeDialogScale(customPopupDialog),
        this.detailsDialog === customPopupDialog && (this.detailsDialog = null),
        this.detailsStateSync?.dialog === customPopupDialog && (this.detailsStateSync = null),
        !this.replacingDocument &&
          this.historyPopupGeneration === popupHistoryGeneration &&
          this.activePopupId === String(customPopupModule?.id || '') &&
          ((this.activePopupId = null),
          (this.historyPopupGeneration += 1),
          this.connectRuntime(),
          this.refreshHistorySeries()),
        customPopupOverlay.remove()
    },
    { once: true },
  )
  showRuntimeDialog(customPopupDialog)
  this.refreshHistorySeries()
  finishInitialPopupPage()
}
