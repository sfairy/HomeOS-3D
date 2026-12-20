/** mountStage handler clusters — wired via explicit host from stage.ts */
import { createMarkerStateIndex } from '../state-update-plan'
import { countMarkerWrite } from '@/kernel/perf/render-counters'
import { resolveRuntimeFloor } from './floor-resolution'
import { markerVisibilityHint } from './marker-visibility'
import { placeMarker } from './marker-placement'
import { bathHeaterState } from '../../bath-heater/bath-heater'
import { purifierState } from '../../purifier/purifier-state'
import { carState } from '../../vehicle/vehicle'
import { speakerState } from '../../speaker/speaker'
import { lockState as lockStateImpl } from '../../security/security'
import { vacuumQuip, vacuumBirdCamera } from '../../vacuum/vacuum'
import { vacuumStatusPresentation } from '../../vacuum/vacuum'
import { televisionState } from '../../television/television'
import { MEDIA_DEVICE_KINDS, isMediaDeviceKind, mediaDeviceProfile } from '@/studio/bridge/presets'
import { GENERIC_DEVICE_KINDS, genericDeviceProfile, isGenericDeviceKind } from '../../device/device'
import { nasDeviceState } from '../../nas/nas'
import { coverState as coverStateImpl, coverIconIsOn } from '../../cover/cover'
import { climateState as climateStateImpl } from '../../climate/climate'
import { floorHeatingState } from '../../climate/underfloor-heating-state'
import {
  resolveMarkerIconSize,
  configuredModuleKinds,
  createStageElement,
  lampIconSvgMarkup,
  postHostMessage,
} from './stage-shared'
import { defaultFloorCategory, defaultOpeningFloor } from '@/studio/platform/navigation/defaults'
import {
  temperatureHumidityReading as readTemperatureHumidity,
  temperatureHumidityEntities,
  DEFAULT_LABEL_SIZE as defaultLabelSize,
  DEFAULT_LABEL_ICON_SIZE as defaultLabelIconSize,
  MAX_LABEL_SIZE as maxLabelSize,
  MAX_LABEL_ICON_SIZE as maxLabelIconSize,
  MIN_LABEL_SIZE as minLabelSize,
  MIN_LABEL_ICON_SIZE as minLabelIconSize,
} from '@/studio/bridge/temperature-humidity'
import { createMarkerTouch, nearestMarkerTarget } from '../marker-input'
import { bindMarkerLongPress, type MarkerLongPressHost } from './marker-long-press'
import { buttonIconSize as resolveButtonIconSize } from '@/studio/bridge/presets'
import { CARD_TEXT_SIZE_PX as cardTextSizePx } from '@/studio/bridge/presets'
import { withRegionLightingPreset as applyRegionLightingPreset } from '@/studio/bridge/presets'
import {
  securityAlarmReadings,
  overlayEligibleAlarms,
  securityAlarmReading,
  renderSecurityAlarmCard,
} from '../../security/security'
import { updateCarCard } from '../../vehicle/vehicle'
import { cameraOnline, cameraSourceConfigured } from '../../camera/camera'
import { backgroundOpacity as labelBackgroundOpacity } from '../label-appearance'
import {
  ENVIRONMENT_METRICS as environmentMetricNames,
  layoutEnvironmentReadings,
} from '@/studio/bridge/temperature-humidity'
import { DEFAULT_BUTTON_SIZE as defaultButtonSize } from '@/studio/bridge/presets'
import { applyLabelConfigPatch, labelPatchAffects } from '../state-update-plan'
import { normalizeSceneStyle } from '@/studio/shared/scene-styles'
import { STUDIO_RANGE_SCENE_ID } from '@/studio/shared/scene/studio-light-ranges'
import { createPopupExtras } from '../../panels/popup-extras'
import { documentIdOf } from './entry-id'
import { respondToStageDispose } from './stage-dispose'

export interface StageHandlersHost {
  [key: string]: any
}

/** 舞台标记的 DOM 差分缓存：避免每次状态同步重复写入同值样式 / class / 属性。 */
interface MarkerDomCache {
  styles: Map<string, string>
  classes: Map<string, boolean>
  attrs: Map<string, string | null>
  tempMeasureKey: string
  tempMeasureHeight: number
  vacuumMeasureKey: string
  vacuumMeasureHeight: number
  securityMeasureKey: string
  securityMeasureWidth: number
  securityMeasureHeight: number
}
const markerDomCaches = new WeakMap<HTMLElement, MarkerDomCache>()
function markerDomCache(element: HTMLElement): MarkerDomCache {
  let cache = markerDomCaches.get(element)
  if (!cache) {
    cache = {
      styles: new Map(),
      classes: new Map(),
      attrs: new Map(),
      tempMeasureKey: '',
      tempMeasureHeight: 0,
      vacuumMeasureKey: '',
      vacuumMeasureHeight: 0,
      securityMeasureKey: '',
      securityMeasureWidth: 0,
      securityMeasureHeight: 0,
    }
    markerDomCaches.set(element, cache)
  }
  return cache
}
function setMarkerStyle(element: HTMLElement, property: string, value: string) {
  const cache = markerDomCache(element)
  if (cache.styles.get(property) === value) return
  cache.styles.set(property, value)
  if (property.startsWith('--')) element.style.setProperty(property, value)
  else (element.style as unknown as Record<string, string>)[property] = value
}
export function toggleMarkerClass(element: HTMLElement, className: string, active: boolean) {
  const normalized = !!active,
    cache = markerDomCache(element)
  if (cache.classes.get(className) === normalized) return
  cache.classes.set(className, normalized)
  element.classList.toggle(className, normalized)
}
export function setMarkerAttr(element: HTMLElement, name: string, value: string | null) {
  const cache = markerDomCache(element)
  if (cache.attrs.get(name) === value) return
  cache.attrs.set(name, value)
  if (value === null) element.removeAttribute(name)
  else element.setAttribute(name, value)
}

export function createUpdateDevicePanel(host: StageHandlersHost) {
  let panelExtras: ReturnType<typeof createPopupExtras> | null = null,
    panelExtrasBody: HTMLElement | null = null
  /** 弹窗目录上下文：设备目录名 + HA 来源 + 精度，随面板 update 传入给附加功能、窗帘、温控与通用设备面板。 */
  const catalogContext = () => ({
    haSource: host.haSource,
    popupCatalogSource: host.popupCatalogSource,
    popupDeviceNames: host.popupDeviceNames || {},
    linkedDeviceNames: host.linkedDeviceNames || {},
    numberFormats: host.numberFormats,
  })
  function syncPanelExtras(panelItem: any, bodyElement: HTMLElement | null) {
    if (panelExtrasBody !== bodyElement || !panelItem?.extraControls?.length) {
      panelExtras?.dispose?.()
      ;(panelExtras = null), (panelExtrasBody = null)
    }
    if (!bodyElement || !panelItem?.extraControls?.length) return
    panelExtrasBody = bodyElement
    panelExtras ||= createPopupExtras({
      host: bodyElement,
      onLayout(layoutItem: any, layout: unknown) {
        host.isEditing &&
          host.getFocusedEntry()?.id === layoutItem.id &&
          host.activeModule === layoutItem.deviceKind &&
          postHostMessage({
            type: 'edit',
            action: 'device-layout',
            id: documentIdOf(layoutItem),
            extraControls: layout,
          })
      },
      onControl: (command: any, controlItem: any) =>
        new Promise((resolve, reject) => {
          const focusedItem = host.getFocusedEntry()
          if (
            !host.isControlReady ||
            host.isEditing ||
            host.isControlBusy ||
            focusedItem?.id !== controlItem.id ||
            !focusedItem.modelAvailable ||
            !host.lightPanelSection.classList.contains('is-open') ||
            !focusedItem.extraControls?.some((entry: any) => entry.entityId === command.entityId)
          ) {
            reject(new Error('当前附加功能不可控制。'))
            return
          }
          Promise.resolve(host.controlMediaDevice(command, focusedItem)).then(resolve, reject)
        }),
    })
    panelExtras.update({
      item: panelItem,
      states: host.deviceStates,
      haSource: host.haSource,
      catalogContext: catalogContext(),
      numberFormats: host.numberFormats,
      editing: host.isEditing || !host.isControlReady,
    })
  }
  return function updateDevicePanel() {
    host.lightPanelSection.classList.toggle('is-airer-panel', !!host.getFocusedEntry()?.airer)
    const panelItem = host.getFocusedEntry(),
      isLightCombinationPanel = !!panelItem?.isLightCombination
    host.lightPanelSection.classList.toggle('is-light-combination', isLightCombinationPanel)
    if (!isLightCombinationPanel) host.combinationPanel?.clear?.()
    if (!(panelItem?.deviceKind === 'lock')) host.lockPanel.hide()
    else {
      syncPanelExtras(null, null)
      host.lockPanel.root.hidden = false
      for (const panelRootElement of [
        host.lightPanelHeader,
        host.lightControlsElement,
        host.controlErrorElement,
        host.climatePanel.root,
        host.coverPanel.root,
        host.coverGroupPanel.root,
        host.nasPanel.root,
        host.televisionPanel.root,
        host.speakerPanel.root,
        host.devicePanel.root,
      ])
        panelRootElement.hidden = true
      host.lightPanelSection.classList.remove(
        'is-cover-panel',
        'is-climate-panel',
        'is-nas-panel',
        'is-television-panel',
        'has-light-controls',
      ),
        host.lightPanelSection.setAttribute('aria-label', '门'),
        host.lockPanel.update({
          item: panelItem,
          states: host.deviceStates,
          editing: host.isEditing || !host.isControlReady || !panelItem.modelAvailable,
          numberFormats: host.numberFormats,
          catalogContext: catalogContext(),
        })
      return
    }
    const isCurtainGroupKind = panelItem?.isCurtainGroup === true
    if (
      (typeof host.coverGroupPanel < 'u' && (host.coverGroupPanel.root.hidden = !isCurtainGroupKind),
      host.lightPanelSection.classList.toggle('is-cover-group-panel', isCurtainGroupKind),
      host.lightPanelSection.classList.toggle(
        'is-cover-group-vertical',
        isCurtainGroupKind && panelItem.panelLayout === 'vertical',
      ),
      !isCurtainGroupKind && typeof host.coverGroupPanel < 'u' && host.coverGroupPanel.deactivate(),
      ['vacuum', 'presence', 'camera'].includes(panelItem?.deviceKind))
    ) {
      host.lightPanelSection.classList.remove('is-open'), host.lightPanelSection.setAttribute('inert', '')
      return
    }
    const isGenericDevice = isGenericDeviceKind(panelItem?.deviceKind)
    typeof host.devicePanel < 'u' && (host.devicePanel.root.hidden = !isGenericDevice)
    const isSpeakerDevice = panelItem?.deviceKind === 'speaker'
    !isSpeakerDevice || !host.lightPanelSection.classList.contains('is-open')
      ? host.speakerPanel.hide()
      : (host.speakerPanel.root.hidden = false)
    const isNasDevice = panelItem?.deviceKind === 'nas',
      isTelevisionDevice = isMediaDeviceKind(panelItem?.deviceKind),
      mediaLabel = mediaDeviceProfile(panelItem?.deviceKind)?.label || '电视'
    isSpeakerDevice || isTelevisionDevice
      ? host.lightPanelSection.classList.contains('is-open')
        ? syncPanelExtras(panelItem, isSpeakerDevice ? host.speakerPanel.body : host.televisionPanel.body)
        : syncPanelExtras(null, null)
      : syncPanelExtras(null, null)
    if (
      (!isTelevisionDevice || !host.lightPanelSection.classList.contains('is-open')
        ? host.televisionPanel.hide()
        : (host.televisionPanel.root.hidden = false),
      (host.nasPanel.root.hidden = !isNasDevice),
      host.lightPanelSection.classList.toggle('is-nas-panel', isNasDevice),
      host.lightPanelSection.classList.toggle('is-television-panel', isTelevisionDevice || isSpeakerDevice),
      isNasDevice || isTelevisionDevice || isSpeakerDevice || isGenericDevice)
    ) {
      host.lightPanelSection.classList.remove('is-cover-panel', 'is-climate-panel', 'has-light-controls', 'has-error'),
        host.lightPanelSection.classList.toggle('is-climate-panel', isGenericDevice),
        host.lightPanelSection.setAttribute(
          'aria-label',
          isGenericDevice
            ? (panelItem.deviceLabel || genericDeviceProfile(panelItem.deviceKind)?.label || '设备') + '控制'
            : isSpeakerDevice
              ? '智能音响控制'
              : isTelevisionDevice
                ? mediaLabel + '状态'
                : 'NAS 状态',
        ),
        panelItem.clickAction === 'focus' &&
          !host.isEditing &&
          (host.lightPanelSection.classList.remove('is-open'), host.lightPanelSection.setAttribute('inert', '')),
        (host.climatePanel.root.hidden =
          host.coverPanel.root.hidden =
          host.lightPanelHeader.hidden =
          host.lightControlsElement.hidden =
          host.controlErrorElement.hidden =
            true),
        isSpeakerDevice
          ? (host.isEditing || panelItem.clickAction !== 'focus') &&
            host.lightPanelSection.classList.contains('is-open') &&
            host.speakerPanel.update({
              item: panelItem,
              states: host.deviceStates,
              editing: host.isEditing || !host.isControlReady || !panelItem.modelAvailable,
              numberFormats: host.numberFormats,
              catalogContext: catalogContext(),
            })
          : isTelevisionDevice
            ? (host.isEditing || panelItem.clickAction !== 'focus') &&
              host.lightPanelSection.classList.contains('is-open') &&
              host.televisionPanel.update({
                item: panelItem,
                states: host.deviceStates,
                editing: host.isEditing || !host.isControlReady,
                numberFormats: host.numberFormats,
                catalogContext: catalogContext(),
              })
            : isGenericDevice && typeof host.devicePanel < 'u'
              ? host.devicePanel.update({
                  item: panelItem,
                  states: host.deviceStates,
                  // 详情面板与 3D 指示灯共用同一份迟滞记忆，数值规则落在恢复区间时不会一边亮一边未知。
                  statusResult: host.readDeviceStatus?.(panelItem, host.deviceStates),
                  editing: host.isEditing || !host.isControlReady || !panelItem.modelAvailable,
                  numberFormats: host.numberFormats,
                  catalogContext: catalogContext(),
                })
              : host.nasPanel.update({
                  item: panelItem,
                  states: host.deviceStates,
                  numberFormats: host.numberFormats,
                  catalogContext: catalogContext(),
                })
      return
    }
    const isCoverDevice = panelItem?.deviceKind === 'cover',
      isClimateDevice = !!panelItem?.modelId && !isCoverDevice
    if (
      ((host.climatePanel.root.hidden = !isClimateDevice),
      (host.coverPanel.root.hidden = !isCoverDevice || isCurtainGroupKind),
      typeof host.coverGroupPanel < 'u' && (host.coverGroupPanel.root.hidden = !isCurtainGroupKind),
      (host.lightPanelHeader.hidden =
        host.lightControlsElement.hidden =
        host.controlErrorElement.hidden =
          isClimateDevice || isCoverDevice),
      host.lightPanelSection.classList.toggle('is-cover-panel', isCoverDevice),
      host.lightPanelSection.classList.toggle('is-climate-panel', isClimateDevice),
      host.lightPanelSection.setAttribute(
        'aria-label',
        isCoverDevice
          ? panelItem.airer
            ? '晾衣架控制'
            : '窗帘控制'
          : isClimateDevice
            ? panelItem.waterHeater
              ? '热水器控制'
              : panelItem.pedestalFan
                ? panelItem.ceilingFan
                  ? '吊扇控制'
                  : '电风扇控制'
                : panelItem.airPurifier
                  ? '空气净化器控制'
                  : '空调控制'
            : '灯光控制',
      ),
      !panelItem)
    )
      return host.exitFocusMode()
    if (isCoverDevice) {
      if ((host.lightPanelSection.classList.remove('has-light-controls', 'has-error'), isCurtainGroupKind)) {
        const coverStatesById = Object.fromEntries(
            panelItem.memberItems.map((coverMemberEntry: any) => [
              coverMemberEntry.id,
              coverStateImpl(
                coverMemberEntry.entityId,
                (host.deviceStates as any)[coverMemberEntry.entityId],
                coverMemberEntry,
              ),
            ]),
          ),
          coverPresentationsById = Object.fromEntries(
            panelItem.memberItems.map((presentationMemberEntry: any) => [
              presentationMemberEntry.id,
              host.readCoverFeedback(presentationMemberEntry, coverStatesById[presentationMemberEntry.id]),
            ]),
          )
        typeof host.coverGroupPanel < 'u' &&
          host.coverGroupPanel.update({
            item: panelItem,
            states: coverStatesById,
            presentations: coverPresentationsById,
            editing: host.isEditing || !host.isControlReady,
            errors: Object.fromEntries(
              panelItem.memberItems.map((errorMemberEntry: any) => [
                errorMemberEntry.id,
                errorMemberEntry.modelAvailable
                  ? coverPresentationsById[errorMemberEntry.id]?.error || ''
                  : '窗帘模型已移除，请重新配置。',
              ]),
            ),
          })
      } else if (panelItem.doorOpener && String(panelItem.entityId || '').startsWith('switch.')) {
        host.coverPanel.update({
          item: panelItem,
          state: (host.deviceStates as any)[panelItem.entityId] ?? null,
          states: host.deviceStates,
          presentation: null,
          editing: host.isEditing || !host.isControlReady,
          error: panelItem.modelAvailable ? '' : '关联门模型已移除，请重新配置。',
          windowNotice: '',
          numberFormats: host.numberFormats,
          catalogContext: catalogContext(),
        })
      } else {
        const coverState = coverStateImpl(panelItem.entityId, (host.deviceStates as any)[panelItem.entityId], panelItem)
        panelItem.modelAvailable || (coverState.available = false)
        const coverPresentation = host.readCoverFeedback(panelItem, coverState)
        host.coverPanel.update({
          item: panelItem,
          state: coverState,
          states: host.deviceStates,
          presentation: coverPresentation,
          editing: host.isEditing || !host.isControlReady,
          error: panelItem.modelAvailable
            ? coverPresentation.error || ''
            : panelItem.doorOpener
              ? '关联门模型已移除，请重新配置。'
              : panelItem.windowOpener
                ? '关联窗扇已移除，请重新配置。'
                : '窗帘模型已移除，请重新配置。',
          // 开窗器的提示单独一行：模型还在但窗扇/行程信息不全时也要说清楚。
          windowNotice: panelItem.windowOpener ? (panelItem.modelAvailable ? '' : '关联窗扇已移除，请重新配置。') : '',
          numberFormats: host.numberFormats,
          catalogContext: catalogContext(),
        })
      }
      return
    }
    if (isClimateDevice) {
      host.lightPanelSection.classList.remove('has-light-controls', 'has-error')
      const climateState = climateStateImpl(panelItem.entityId, (host.deviceStates as any)[panelItem.entityId])
      panelItem.modelAvailable || (climateState.available = false),
        host.climatePanel.update({
          item: panelItem,
          state: climateState,
          states: host.deviceStates,
          editing: host.isEditing || !host.isControlReady || !panelItem.modelAvailable,
          error: panelItem.modelAvailable ? '' : '设备模型已移除，请重新配置。',
          numberFormats: host.numberFormats,
          catalogContext: catalogContext(),
        })
      return
    }
    if (isLightCombinationPanel) {
      host.lightPanelHeader.hidden = host.lightControlsElement.hidden = host.controlErrorElement.hidden = true
      host.lightPanelSection.classList.remove('has-error', 'is-command-pending')
      host.lightPanelSection.classList.add('has-light-controls')
      host.lightPanelSection.setAttribute('aria-label', panelItem.label || '灯光组合')
      host.lightPanelSection.setAttribute('aria-busy', 'false')
      host.combinationPanel.update(panelItem)
      return
    }
    const panelLightState = host.resolveLightState(panelItem)
    ;(host.lightTitleElement.textContent = panelItem.label || panelLightState.name),
      (host.deviceStatusElement.textContent = panelItem.entityId
        ? panelLightState.available
          ? panelLightState.on
            ? '已开启'
            : '已关闭'
          : '设备不可用'
        : '尚未绑定设备'),
      (host.lightTitleElement.title = host.lightTitleElement.textContent),
      (host.controlErrorElement.title = host.controlErrorElement.textContent),
      host.updateLampButton(panelLightState),
      host.deviceStatusElement.classList.toggle('is-on', panelLightState.available && panelLightState.on)
    const anyLightGroupBusy = [...host.lightGroupByKey.values()].some(
      (pendingLightCommand) => pendingLightCommand.entityId === panelItem.entityId,
    )
    host.lightPanelSection.classList.toggle(
      'is-command-pending',
      anyLightGroupBusy && panelLightState.available && !host.isEditing,
    ),
      host.lightPanelSection.setAttribute('aria-busy', String(anyLightGroupBusy))
    const colorSupported =
        panelLightState.brightnessSupported || panelLightState.temperatureSupported || panelLightState.colorSupported,
      colorModeName =
        panelLightState.colorMode === 'white'
          ? 'white'
          : panelLightState.colorMode === 'color_temp' && panelLightState.temperatureSupported
            ? 'temperature'
            : panelLightState.colorSupported
              ? 'color'
              : 'temperature',
      lightModeOptions = {
        color: panelLightState.colorSupported,
        temperature: panelLightState.temperatureSupported,
        white: panelLightState.colorModes?.includes('white'),
      }
    host.lightModeMenu.update({
      modes: lightModeOptions,
      value: colorModeName,
      disabled: host.isEditing || !panelLightState.available,
      entity: panelItem.entityId,
    }),
      host.lightColorPicker.update({
        entityId: panelItem.entityId,
        hs: panelLightState.colorHs,
        visible: panelLightState.colorSupported && colorModeName === 'color',
        enabled: !host.isEditing && panelLightState.available,
      }),
      host.lightPanelSection.classList.toggle('has-light-controls', colorSupported),
      host.lightPanelSection.classList.toggle(
        'has-color-controls',
        panelLightState.colorSupported && colorModeName === 'color',
      ),
      host.lightPanelSection.classList.toggle('has-error', !!host.controlErrorElement.textContent),
      (host.isEditing || !panelLightState.available || !panelLightState.on) &&
        host.restoreFocusWithin(host.lightControlsElement, host.lightPanelSection),
      colorSupported
        ? host.lightControlsElement.removeAttribute('inert')
        : (host.restoreFocusWithin(host.lightControlsElement, host.lightPanelSection),
          host.lightControlsElement.setAttribute('inert', '')),
      host.lightControlsElement.removeAttribute('aria-hidden'),
      (host.powerButton.disabled = host.isEditing || !panelLightState.available),
      (host.brightnessSlider.input.min = 0),
      (host.brightnessSlider.input.max = 100),
      (host.temperatureSlider.input.min = panelLightState.minimum),
      (host.temperatureSlider.input.max = panelLightState.maximum)
    for (const [lightSliderControl, isSliderEnabled, sliderValue, sliderUnitSuffix] of [
      [host.brightnessSlider, panelLightState.brightnessSupported, panelLightState.brightness, '%'],
      [
        host.temperatureSlider,
        panelLightState.temperatureSupported && colorModeName === 'temperature',
        panelLightState.kelvin,
        ' K',
      ],
    ])
      (lightSliderControl.root.hidden = !isSliderEnabled),
        (lightSliderControl.input.disabled = host.isEditing || !panelLightState.available),
        lightSliderControl === host.brightnessSlider &&
          !panelLightState.on &&
          isSliderEnabled &&
          (lightSliderControl.input.value = '0'),
        document.activeElement !== lightSliderControl.input &&
          ((lightSliderControl.input.value =
            sliderValue ?? (lightSliderControl === host.brightnessSlider ? 100 : panelLightState.minimum)),
          (lightSliderControl.value.value = sliderValue === null ? '—' : '' + sliderValue + sliderUnitSuffix)),
        lightSliderControl.syncProgress?.()
    host.lightPresetsElement.hidden =
      panelLightState.colorSupported || (!panelLightState.brightnessSupported && !panelLightState.temperatureSupported)
    for (const lightPreset of host.lightPresetRecords) {
      const round = Math.round(
          panelLightState.minimum +
            ((panelLightState.maximum - panelLightState.minimum) * lightPreset.temperaturePercent) / 100,
        ),
        isPresetActive =
          panelLightState.on &&
          (!panelLightState.brightnessSupported ||
            Math.abs(panelLightState.brightness - lightPreset.brightness) <= 4) &&
          (!panelLightState.temperatureSupported ||
            Math.abs(panelLightState.kelvin - round) <=
              Math.max(50, (panelLightState.maximum - panelLightState.minimum) * 0.06))
      ;(lightPreset.button.disabled = host.isEditing || !panelLightState.available || host.lightPresetsElement.hidden),
        lightPreset.button.classList.toggle('is-active', isPresetActive),
        lightPreset.button.setAttribute('aria-pressed', String(isPresetActive)),
        (lightPreset.detail.textContent = panelLightState.brightnessSupported ? lightPreset.brightness + '%' : '开启')
    }
  }
}
export function createRenderMarkerPositions(host: StageHandlersHost) {
  // 相机矩阵逐 float 比对缓存，避免每帧把 32 个矩阵元素拼接成字符串。
  const lastCameraElements = new Float32Array(32)
  let lastMarkerWidth = 0,
    lastMarkerHeight = 0,
    lastUniformOverviewStack = false,
    hasCameraMatrixSignature = false,
    lastMarkerMotionActive = false
  let markerMotionIdleTimer: ReturnType<typeof setTimeout> | null = null
  function setMarkerMotionActive(active: boolean) {
    if (markerMotionIdleTimer !== null) {
      clearTimeout(markerMotionIdleTimer)
      markerMotionIdleTimer = null
    }
    if (!active) {
      if (lastMarkerMotionActive) {
        lastMarkerMotionActive = false
        host.markerLayerElement.classList.remove('has-marker-motion')
      }
      return
    }
    if (!lastMarkerMotionActive) {
      lastMarkerMotionActive = true
      host.markerLayerElement.classList.add('has-marker-motion')
    }
    // 惯性/跟拍等运动结束不一定会再回调一帧：用短尾定时器兜底移除 will-change，避免常驻合成层。
    markerMotionIdleTimer = setTimeout(() => {
      markerMotionIdleTimer = null
      if (!lastMarkerMotionActive) return
      lastMarkerMotionActive = false
      host.markerLayerElement.classList.remove('has-marker-motion')
    }, 180)
  }
  return function renderMarkerPositions(isForced = false) {
    if (host.isRangeEditorOpen || host.isCameraMoving || host.isControlBusy) return
    ;(host.mountOptions.floorTransitionActive || host.cameraMotionSnapshot) && host.screenOutlines.pause(),
      host.screenOutlines.update(),
      host.editorSelectionOutlines.update()
    const isConcealGraceElapsed = host.lastInteractionMs !== null && performance.now() - host.lastInteractionMs >= 240
    if (isConcealGraceElapsed && !host.vacuumWorkingLayerElement.childElementCount) {
      host.lastRenderSignature = ''
      setMarkerMotionActive(false)
      return
    }
    host.mountOptions.camera.updateMatrixWorld(),
      (host.cachedDocumentSource !== host.mountOptions.document ||
        host.cachedDocumentFloorId !== host.selectedFloorId) &&
        (host.sceneCacheByKey.clear(),
        (host.cachedDocumentSource = host.mountOptions.document),
        (host.cachedDocumentFloorId = host.selectedFloorId))
    const renderCanvasRect = host.containerViewportSize || host.element.getBoundingClientRect(),
      markerViewportWidth = (host.hasStageRect() && host.mediaViewportSize?.width) || renderCanvasRect.width,
      markerViewportHeight = (host.hasStageRect() && host.mediaViewportSize?.height) || renderCanvasRect.height
    if (host.outgoingGhostAnimation && host.mountOptions.presentationPoint)
      for (const outgoingMarker of host.outgoingGhostAnimation.outgoing) {
        if (!outgoingMarker.node) continue
        const presentationPoint = host.mountOptions.presentationPoint(
          outgoingMarker.floorId,
          outgoingMarker.x,
          outgoingMarker.y,
          outgoingMarker.height,
        )
        if (!presentationPoint) {
          outgoingMarker.node.hidden = true
          continue
        }
        const project = presentationPoint.project(host.mountOptions.camera)
        ;(outgoingMarker.node.hidden =
          project.z < -1 || project.z > 1 || Math.abs(project.x) > 1.05 || Math.abs(project.y) > 1.05),
          placeMarker(
            outgoingMarker.node,
            ((project.x + 1) * markerViewportWidth) / 2,
            ((1 - project.y) * markerViewportHeight) / 2,
          )
      }
    const isUniformOverviewStack =
      host.selectedFloorId === 'all' && host.mountOptions.document.uniformOverviewStack === true
    const worldElements = host.mountOptions.camera.matrixWorld.elements,
      projectionElements = host.mountOptions.camera.projectionMatrix.elements
    let isMatrixChanged = !hasCameraMatrixSignature
    if (!isMatrixChanged) {
      for (let matrixIndex = 0; matrixIndex < 16; matrixIndex++) {
        if (lastCameraElements[matrixIndex] !== worldElements[matrixIndex]) {
          isMatrixChanged = true
          break
        }
      }
      if (!isMatrixChanged)
        for (let matrixIndex = 0; matrixIndex < 16; matrixIndex++) {
          if (lastCameraElements[16 + matrixIndex] !== projectionElements[matrixIndex]) {
            isMatrixChanged = true
            break
          }
        }
    }
    const renderSignatureChanged =
      host.lastRenderSignature === '' ||
      markerViewportWidth !== lastMarkerWidth ||
      markerViewportHeight !== lastMarkerHeight ||
      isUniformOverviewStack !== lastUniformOverviewStack ||
      isMatrixChanged
    if (isForced === true || host.mountOptions.floorTransitionActive || renderSignatureChanged) {
      host.lastRenderSignature = 'rendered'
      setMarkerMotionActive(!!host.mountOptions.floorTransitionActive || !!host.cameraMotionSnapshot || isMatrixChanged)
      lastMarkerWidth = markerViewportWidth
      lastMarkerHeight = markerViewportHeight
      lastUniformOverviewStack = isUniformOverviewStack
      if (isMatrixChanged) {
        for (let matrixIndex = 0; matrixIndex < 16; matrixIndex++) {
          lastCameraElements[matrixIndex] = worldElements[matrixIndex]
          lastCameraElements[16 + matrixIndex] = projectionElements[matrixIndex]
        }
        hasCameraMatrixSignature = true
      }
      for (const layoutMarkerItem of host.markerBindings()) {
        const layoutMarkerSnapshot =
            host.activePointerDrag?.id === layoutMarkerItem.id
              ? {
                  ...layoutMarkerItem,
                  ...host.activePointerDrag.point,
                  ...(layoutMarkerItem.securityAlarm === true && layoutMarkerItem.positionMode === 'fixed'
                    ? {
                        fixedX: host.activePointerDrag.point.x,
                        fixedY: host.activePointerDrag.point.y,
                      }
                    : {}),
                }
              : layoutMarkerItem,
          layoutMarkerId = layoutMarkerSnapshot.id,
          layoutMarkerElement = host.map.get(layoutMarkerId)
        if (
          !layoutMarkerElement ||
          (isConcealGraceElapsed && layoutMarkerElement.parentElement === host.markerLayerElement)
        )
          continue
        // 告警标签：`hidden` 永不显示，`alarm` 只在报警态出现；编辑态照常显示。
        const alarmLabelVisible =
            !layoutMarkerSnapshot.securityAlarm ||
            (layoutMarkerSnapshot.labelMode !== 'hidden' &&
              (layoutMarkerSnapshot.labelMode !== 'alarm' ||
                securityAlarmReading(layoutMarkerSnapshot, host.deviceStates).on)),
          isMarkerVisible =
            (host.isEditing || alarmLabelVisible) &&
            (host.isEditing || layoutMarkerSnapshot.deviceKind !== 'presence') &&
            (host.isEditing || layoutMarkerSnapshot.visible !== false) &&
            (host.isEditing || layoutMarkerSnapshot.buttonHidden !== true) &&
            layoutMarkerSnapshot.modelAvailable !== false &&
            (host.selectedFloorId === 'all' || layoutMarkerSnapshot.floorId === host.selectedFloorId)
        // 固定位置告警标签：不跟随户型，直接按画面百分比（fixedX/fixedY 0–100）落点。
        if (layoutMarkerSnapshot.securityAlarm === true && layoutMarkerSnapshot.positionMode === 'fixed') {
          layoutMarkerElement.hidden = !isMarkerVisible
          if (isMarkerVisible) {
            const at = (percent: unknown, size: number) =>
              ((Number.isFinite(Number(percent)) ? Math.max(0, Math.min(100, Number(percent))) : 50) / 100) * size
            placeMarker(
              layoutMarkerElement,
              at(layoutMarkerSnapshot.fixedX, markerViewportWidth),
              at(layoutMarkerSnapshot.fixedY, markerViewportHeight),
            )
          }
          continue
        }
        let cachedWorldPoint = host.sceneCacheByKey.get(layoutMarkerId)
        isMarkerVisible &&
          (!cachedWorldPoint ||
            cachedWorldPoint.floorId !== layoutMarkerSnapshot.floorId ||
            cachedWorldPoint.x !== layoutMarkerSnapshot.x ||
            cachedWorldPoint.y !== layoutMarkerSnapshot.y ||
            cachedWorldPoint.height !== layoutMarkerSnapshot.height) &&
          ((cachedWorldPoint = {
            floorId: layoutMarkerSnapshot.floorId,
            x: layoutMarkerSnapshot.x,
            y: layoutMarkerSnapshot.y,
            height: layoutMarkerSnapshot.height,
            point: host.mountOptions.worldPoint(
              layoutMarkerSnapshot.floorId,
              layoutMarkerSnapshot.x,
              layoutMarkerSnapshot.y,
              layoutMarkerSnapshot.height,
            ),
          }),
          host.sceneCacheByKey.set(layoutMarkerId, cachedWorldPoint))
        const markerPresentationPoint =
          isMarkerVisible &&
          ((host.mountOptions.floorTransitionActive || isUniformOverviewStack) && host.mountOptions.presentationPoint
            ? host.mountOptions.presentationPoint(
                layoutMarkerSnapshot.floorId,
                layoutMarkerSnapshot.x,
                layoutMarkerSnapshot.y,
                layoutMarkerSnapshot.height,
              )
            : cachedWorldPoint?.point)
        if (!markerPresentationPoint) {
          layoutMarkerElement.hidden = true
          continue
        }
        const projectedPoint = host.scratchVector.copy(markerPresentationPoint).project(host.mountOptions.camera)
        ;(layoutMarkerElement.hidden =
          projectedPoint.z < -1 ||
          projectedPoint.z > 1 ||
          Math.abs(projectedPoint.x) > 1.05 ||
          Math.abs(projectedPoint.y) > 1.05),
          placeMarker(
            layoutMarkerElement,
            ((projectedPoint.x + 1) * markerViewportWidth) / 2,
            ((1 - projectedPoint.y) * markerViewportHeight) / 2,
          )
      }
    }
    // 胎压标签自己算投影（锚点来自车模包围盒），每帧都要走，不受上方签名缓存影响。
    host.carTires.project({
      width: markerViewportWidth,
      height: markerViewportHeight,
      camera: host.mountOptions.camera,
    })
  }
}

export function createPickMarkerAtPoint(host: StageHandlersHost) {
  return function pickMarkerAtPoint(pickPointerEvent: any, fallbackMarkerId: any) {
    if (host.isEditing) return fallbackMarkerId
    const pointerX = pickPointerEvent.clientX,
      pointerY = pickPointerEvent.clientY
    // 读阶段：一次性收集候选矩形，先按包含关系裁剪，避免对全部标记逐个 getComputedStyle。
    const rectCandidates: Array<{
      id: any
      element: any
      rect: DOMRect
      offsetWidth: number
      offsetHeight: number
    }> = []
    for (const [candidateMarkerId, candidateMarkerElement] of host.map) {
      if (candidateMarkerElement.hidden || candidateMarkerElement.disabled || candidateMarkerElement.closest('[inert]'))
        continue
      const candidateMarkerRect = candidateMarkerElement.getBoundingClientRect()
      if (candidateMarkerRect.width <= 0 || candidateMarkerRect.height <= 0) continue
      if (
        pointerX < candidateMarkerRect.left ||
        pointerX > candidateMarkerRect.right ||
        pointerY < candidateMarkerRect.top ||
        pointerY > candidateMarkerRect.bottom
      )
        continue
      rectCandidates.push({
        id: candidateMarkerId,
        element: candidateMarkerElement,
        rect: candidateMarkerRect,
        offsetWidth: candidateMarkerElement.offsetWidth,
        offsetHeight: candidateMarkerElement.offsetHeight,
      })
    }
    if (!rectCandidates.length) return fallbackMarkerId
    const hitCandidates: any[] = []
    for (const candidate of rectCandidates) {
      const computedStyle2 = window.getComputedStyle(candidate.element)
      if (computedStyle2.pointerEvents === 'none' || computedStyle2.visibility === 'hidden') continue
      if (!(candidate.offsetWidth > 0 && candidate.offsetHeight > 0)) continue
      const candidateMarkerRect = candidate.rect
      hitCandidates.push({
        id: candidate.id,
        rect: candidateMarkerRect,
        width:
          ((parseFloat(candidate.element.style.width) || candidate.offsetWidth) * candidateMarkerRect.width) /
          candidate.offsetWidth,
        height:
          ((parseFloat(candidate.element.style.height) || candidate.offsetHeight) * candidateMarkerRect.height) /
          candidate.offsetHeight,
      })
    }
    return nearestMarkerTarget(hitCandidates, pointerX, pointerY) || fallbackMarkerId
  }
}

export function createSyncMarkers(host: StageHandlersHost) {
  return function syncMarkers(markerChange: any = null) {
    if (host.isCameraMoving) return
    markerChange || (host.stateUpdatePlanner.invalidate(), host.stageModelIndex.invalidate()),
      host.wakeSceneBackground(),
      host.markerLayerElement.classList.toggle('is-editing', host.isEditing)
    const syncMarkerItems = host
        .markerBindings()
        .filter((filteredMarkerItem: any) => host.isEditing || filteredMarkerItem.deviceKind !== 'presence'),
      visibleMarkerIdSet = new Set(syncMarkerItems.map((visibleMarkerItem: any) => visibleMarkerItem.id))
    let hasMarkerChange = false
    for (const [existingMarkerId, existingMarkerElement] of host.map)
      visibleMarkerIdSet.has(existingMarkerId) ||
        (existingMarkerElement.remove(),
        host.map.delete(existingMarkerId),
        host.sceneCacheByKey.delete(existingMarkerId),
        (hasMarkerChange = true))
    const changedEntityIds =
      markerChange && markerChange.changed instanceof Set ? (markerChange.changed as Set<string>) : null
    const affectedMarkerIds = changedEntityIds?.size
      ? new Set(createMarkerStateIndex(syncMarkerItems).affectedBy(changedEntityIds))
      : null
    // 常驻计数：本帧真正进入写块的 marker 数量。有了它，「批量帧退化成全量重写」这种回退才能被 perf-baseline 断言，而不是只能靠肉眼看卡顿。
    let writtenMarkerCount = 0
    for (const syncMarkerItem of syncMarkerItems) {
      let syncMarkerElement = host.map.get(syncMarkerItem.id)
      if (syncMarkerElement && markerChange) {
        const isDirectlyAffected = affectedMarkerIds?.has(syncMarkerItem.id) === true
        if (!isDirectlyAffected && !markerChange.affects(syncMarkerItem)) continue
      }
      writtenMarkerCount += 1
      if (((hasMarkerChange = true), !syncMarkerElement)) {
        ;(syncMarkerElement = createStageElement(
          syncMarkerItem.passiveSensor ||
            syncMarkerItem.securityAlarm ||
            ['temperature-humidity', 'smallcar', 'lock'].includes(syncMarkerItem.deviceKind)
            ? 'div'
            : 'button',
          'i3d-marker',
        )),
          (syncMarkerElement.type = 'button')
        const markerTouch = createMarkerTouch((markerHitEvent: any) =>
          host.pickMarkerAtPoint(markerHitEvent, syncMarkerItem.id),
        )
        syncMarkerElement.addEventListener('pointerdown', (dragDownEvent: any) => {
          host.isEditing || markerTouch.down(dragDownEvent)
        }),
          // 逐灯「长按打开弹窗」（判定与计时见 `marker-long-press.ts`）。
          bindMarkerLongPress(host as unknown as MarkerLongPressHost, syncMarkerElement, syncMarkerItem.id),
          syncMarkerElement.addEventListener('pointermove', (dragMoveEvent: any) => markerTouch.move(dragMoveEvent)),
          syncMarkerElement.addEventListener('pointerup', (dragUpEvent: any) => markerTouch.up(dragUpEvent)),
          syncMarkerElement.addEventListener('pointercancel', () => markerTouch.cancel()),
          syncMarkerElement.addEventListener('click', (markerClickEvent: any) => {
            if ((markerClickEvent.stopPropagation(), syncMarkerElement.dataset.previewReference === 'true')) {
              host.selectPreviewReference(syncMarkerItem.id)
              return
            }
            if (
              host.findBindingById(syncMarkerItem.id)?.passiveSensor ||
              host.isCameraMoving ||
              host.isAwaitingFloorViewAdjust ||
              host.panelDisplayMode === 'edit' ||
              (!host.isEditing && host.findBindingById(syncMarkerItem.id)?.buttonHidden === true)
            )
              return
            if (syncMarkerElement.dataset.dragged === 'true') {
              syncMarkerElement.dataset.dragged = ''
              return
            }
            const clickedMarkerId =
                !host.isEditing && markerClickEvent.detail > 0
                  ? host.pickMarkerAtPoint(markerClickEvent, syncMarkerItem.id)
                  : syncMarkerItem.id,
              target = host.isEditing ? syncMarkerItem.id : markerTouch.target(markerClickEvent, clickedMarkerId)
            target && host.activateMarker(target, true)
          }),
          syncMarkerElement.addEventListener('keydown', (markerKeyEvent: any) => {
            syncMarkerElement.tagName !== 'BUTTON' &&
              host.isEditing &&
              ['Enter', ' '].includes(markerKeyEvent.key) &&
              (markerKeyEvent.preventDefault(),
              syncMarkerElement.dataset.previewReference === 'true'
                ? host.selectPreviewReference(syncMarkerItem.id)
                : host.activateMarker(syncMarkerItem.id, true))
          }),
          syncMarkerElement.addEventListener('pointerdown', (markerDragEvent: any) => {
            syncMarkerElement.dataset.previewReference === 'true' ||
              host.beginMarkerDrag(markerDragEvent, syncMarkerItem.id)
          }),
          syncMarkerElement.addEventListener('pointermove', host.moveMarkerDrag),
          syncMarkerElement.addEventListener('pointerup', host.endMarkerDrag),
          syncMarkerElement.addEventListener('pointercancel', host.cancelMarkerDrag),
          host.markerLayerElement.append(syncMarkerElement),
          host.map.set(syncMarkerItem.id, syncMarkerElement)
      }
      const markerIcon = /^mdi:[a-z0-9-]+$/.test(syncMarkerItem.icon || '') ? syncMarkerItem.icon : '',
        isVacuumDevice = syncMarkerItem.deviceKind === 'vacuum',
        isVacuumRoomDevice = syncMarkerItem.deviceKind === 'vacuum-room'
      if (syncMarkerItem.isCurtainGroup) {
        const memberIconList = syncMarkerItem.memberItems.map((memberIconItem: any) =>
            /^mdi:[a-z0-9-]+$/.test(memberIconItem.icon || '') ? memberIconItem.icon : 'mdi:curtains',
          ),
          join = memberIconList.join('|')
        syncMarkerElement.dataset.groupIcons !== join &&
          ((syncMarkerElement.dataset.groupIcons = join),
          syncMarkerElement.replaceChildren(
            ...memberIconList.map((memberIconName: any) => {
              const groupIconElement = createStageElement('span', 'i3d-marker-icon i3d-curtain-group-icon'),
                groupIconMaskUrl = 'url("/static/vendor/mdi/7.4.47/svg/' + memberIconName.slice(4) + '.svg")'
              return (
                groupIconElement.style.setProperty('mask-image', groupIconMaskUrl),
                groupIconElement.style.setProperty('-webkit-mask-image', groupIconMaskUrl),
                groupIconElement
              )
            }),
          ))
      } else {
        if (
          !isVacuumDevice &&
          !syncMarkerItem.securityAlarm &&
          syncMarkerItem.deviceKind !== 'smallcar' &&
          syncMarkerItem.deviceKind !== 'temperature-humidity' &&
          syncMarkerElement.dataset.icon !== markerIcon
        ) {
          if (((syncMarkerElement.dataset.icon = markerIcon), markerIcon)) {
            const markerIconElement = createStageElement('span', 'i3d-marker-icon')
            markerIconElement.setAttribute('aria-hidden', 'true')
            const markerIconMaskUrl = 'url("/static/vendor/mdi/7.4.47/svg/' + markerIcon.slice(4) + '.svg")'
            markerIconElement.style.setProperty('mask-image', markerIconMaskUrl),
              markerIconElement.style.setProperty('-webkit-mask-image', markerIconMaskUrl),
              syncMarkerElement.replaceChildren(markerIconElement)
          } else syncMarkerElement.innerHTML = lampIconSvgMarkup
        }
      }
      const markerPresentationState = syncMarkerItem.isLightCombination
          ? {
              available: syncMarkerItem.memberItems.some(
                (member: any) => host.readLightState(member.entityId).available,
              ),
              on: syncMarkerItem.memberItems.some((member: any) => host.readLightState(member.entityId).on),
            }
          : syncMarkerItem.isCurtainGroup
            ? {
                available: syncMarkerItem.memberItems.some(
                  (coverAvailabilityMember: any) =>
                    coverStateImpl(
                      coverAvailabilityMember.entityId,
                      (host.deviceStates as any)[coverAvailabilityMember.entityId],
                      coverAvailabilityMember,
                    ).available,
                ),
                on: syncMarkerItem.memberItems.some((coverIconMember: any) =>
                  coverIconIsOn(
                    coverIconMember,
                    coverStateImpl(
                      coverIconMember.entityId,
                      (host.deviceStates as any)[coverIconMember.entityId],
                      coverIconMember,
                    ),
                  ),
                ),
              }
            : syncMarkerItem.deviceKind === 'temperature-humidity'
              ? {
                  available: temperatureHumidityEntities([syncMarkerItem]).some(
                    ({ entityId: humidityEntityId }) =>
                      readTemperatureHumidity(host.deviceStates[humidityEntityId]).available,
                  ),
                  on: false,
                }
              : syncMarkerItem.deviceKind?.startsWith('vacuum')
                ? {
                    available: !!(
                      (host.deviceStates as any)[syncMarkerItem.entityId] &&
                      !['unknown', 'unavailable'].includes((host.deviceStates as any)[syncMarkerItem.entityId].state)
                    ),
                    on: (host.deviceStates as any)[syncMarkerItem.entityId]?.state === 'cleaning',
                  }
                : syncMarkerItem.deviceKind === 'lock'
                  ? (() => {
                      const lockState = lockStateImpl(syncMarkerItem, host.deviceStates)
                      return {
                        available: lockState.available,
                        on: lockState.state === 'unlocked' || lockState.state === 'open',
                        name: syncMarkerItem.label || '门',
                        lock: lockState,
                      }
                    })()
                  : syncMarkerItem.deviceKind === 'speaker'
                    ? speakerState(syncMarkerItem, host.deviceStates)
                    : isMediaDeviceKind(syncMarkerItem.deviceKind)
                      ? televisionState(syncMarkerItem, host.deviceStates)
                      : syncMarkerItem.deviceKind === 'smallcar'
                        ? carState(syncMarkerItem, host.deviceStates)
                        : isGenericDeviceKind(syncMarkerItem.deviceKind)
                          ? host.readDeviceStatus(syncMarkerItem, host.deviceStates)
                          : syncMarkerItem.deviceKind === 'nas'
                            ? nasDeviceState(syncMarkerItem, host.deviceStates)
                            : syncMarkerItem.deviceKind === 'cover'
                              ? coverStateImpl(
                                  syncMarkerItem.entityId,
                                  (host.deviceStates as any)[syncMarkerItem.entityId],
                                  syncMarkerItem,
                                )
                              : syncMarkerItem.modelId
                                ? syncMarkerItem.heatingBoiler &&
                                  !syncMarkerItem.entityId &&
                                  syncMarkerItem.floorHeating
                                  ? floorHeatingState(syncMarkerItem, host.deviceStates)
                                  : (syncMarkerItem.waterHeater || syncMarkerItem.heatingBoiler) &&
                                      !syncMarkerItem.entityId
                                    ? host.readDeviceStatus(syncMarkerItem, host.deviceStates)
                                    : syncMarkerItem.airPurifier
                                      ? purifierState(syncMarkerItem, host.deviceStates)
                                      : syncMarkerItem.climateType === 'bath-heater'
                                        ? bathHeaterState(syncMarkerItem, host.deviceStates)
                                        : climateStateImpl(
                                            syncMarkerItem.entityId,
                                            (host.deviceStates as any)[syncMarkerItem.entityId],
                                          )
                                : host.readLightState(syncMarkerItem.entityId),
        size =
          Number.isFinite(syncMarkerItem.size) && syncMarkerItem.size > 0 ? syncMarkerItem.size : defaultButtonSize,
        iconSize = resolveMarkerIconSize(syncMarkerItem, size, isVacuumDevice, resolveButtonIconSize),
        hitSize =
          Number.isFinite(syncMarkerItem.hitSize) && syncMarkerItem.hitSize > 0
            ? syncMarkerItem.hitSize
            : Math.max(defaultButtonSize, size),
        scaleXFactor = 1,
        scaleYFactor = 1,
        baseScaleFactor = scaleXFactor,
        scaledSizeX = size * scaleXFactor,
        scaledSizeY = size * scaleYFactor,
        scaledIconSizeX = iconSize * scaleXFactor,
        scaledIconSizeY = iconSize * scaleYFactor,
        scaledHitSizeX = hitSize * scaleXFactor,
        scaledHitSizeY = hitSize * scaleYFactor
      let finalMarkerWidth = scaledHitSizeX,
        finalMarkerHeight = scaledHitSizeY
      if (syncMarkerItem.isCurtainGroup) {
        finalMarkerWidth = Math.max(
          scaledHitSizeX,
          scaledSizeX * 2 + 4 * scaleXFactor,
          scaledIconSizeX * 2 + 12 * scaleXFactor,
        )
        finalMarkerHeight = Math.max(scaledHitSizeY, scaledSizeY, scaledIconSizeY + 8 * scaleYFactor)
      }
      toggleMarkerClass(syncMarkerElement, 'is-vacuum-status', isVacuumDevice)
      toggleMarkerClass(syncMarkerElement, 'is-curtain-group', syncMarkerItem.isCurtainGroup === true)
      toggleMarkerClass(syncMarkerElement, 'is-overview-quip', syncMarkerItem.overviewQuip === true)
      setMarkerStyle(
        syncMarkerElement,
        'pointerEvents',
        syncMarkerItem.overviewQuip ||
          (syncMarkerItem.passiveSensor && syncMarkerItem.deviceKind !== 'temperature-humidity')
          ? 'none'
          : '',
      )
      toggleMarkerClass(
        syncMarkerElement,
        'is-presence-wave',
        syncMarkerItem.passiveSensor === true && syncMarkerItem.deviceKind !== 'temperature-humidity',
      )
      toggleMarkerClass(
        syncMarkerElement,
        'is-security-label',
        syncMarkerItem.deviceKind === 'lock' ||
          syncMarkerItem.deviceKind === 'camera' ||
          syncMarkerItem.deviceKind === 'presence',
      )
      toggleMarkerClass(syncMarkerElement, 'is-lock-label', syncMarkerItem.deviceKind === 'lock')
      toggleMarkerClass(
        syncMarkerElement,
        'is-temperature-humidity',
        syncMarkerItem.deviceKind === 'temperature-humidity',
      )
      toggleMarkerClass(
        syncMarkerElement,
        'is-editable-temperature-humidity',
        syncMarkerItem.deviceKind === 'temperature-humidity' && host.isEditing,
      )
      if (syncMarkerItem.deviceKind === 'temperature-humidity') {
        let selector = syncMarkerElement.querySelector('.i3d-temperature-humidity-card')
        if (!selector) {
          selector = createStageElement('span', 'i3d-temperature-humidity-card')
          const environmentHeaderElement = createStageElement('span', 'i3d-environment-header'),
            batteryRowElement = createStageElement('span', 'i3d-environment-battery'),
            batteryIconElement = createStageElement('i', 'i3d-meter-icon')
          batteryIconElement.setAttribute('aria-hidden', 'true')
          const batteryIconMaskUrl = "url('/static/vendor/mdi/7.4.47/svg/battery.svg')"
          batteryIconElement.style.setProperty('mask-image', batteryIconMaskUrl),
            batteryIconElement.style.setProperty('-webkit-mask-image', batteryIconMaskUrl),
            batteryRowElement.append(
              batteryIconElement,
              createStageElement('span', 'i3d-meter-label', '电量'),
              createStageElement('span', 'i3d-meter-number'),
            ),
            environmentHeaderElement.append(
              createStageElement('strong', 'i3d-temperature-humidity-title'),
              batteryRowElement,
            ),
            selector.append(environmentHeaderElement, createStageElement('span', 'i3d-temperature-humidity-values'))
          for (const { key: metricKey, label: metricLabelText, icon: metricIconName } of environmentMetricNames) {
            const metricReadingElement = createStageElement('span', 'i3d-meter-reading is-' + metricKey),
              metricReadingIconElement = createStageElement('i', 'i3d-meter-icon')
            metricReadingIconElement.setAttribute('aria-hidden', 'true')
            const metricIconMaskUrl = "url('/static/vendor/mdi/7.4.47/svg/" + metricIconName + ".svg')"
            metricReadingIconElement.style.setProperty('mask-image', metricIconMaskUrl),
              metricReadingIconElement.style.setProperty('-webkit-mask-image', metricIconMaskUrl),
              metricReadingElement.setAttribute('aria-label', metricLabelText),
              (metricReadingElement.title = metricLabelText),
              metricReadingElement.append(
                metricReadingIconElement,
                createStageElement('span', 'i3d-meter-label', metricLabelText),
                createStageElement('span', 'i3d-meter-number'),
                createStageElement('span', 'i3d-meter-unit'),
              ),
              selector.lastElementChild.append(metricReadingElement)
          }
          syncMarkerElement.replaceChildren(selector)
        }
        const humidityTitleElement = selector.querySelector('.i3d-temperature-humidity-title')
        ;(humidityTitleElement.textContent = syncMarkerItem.label ?? '环境标签'),
          (humidityTitleElement.hidden = !humidityTitleElement.textContent)
        const isMetricNamesVisible = syncMarkerItem.showMetricNames !== false
        selector.classList.toggle('is-metric-names-hidden', !isMetricNamesVisible)
        const batteryPanelElement = selector.querySelector('.i3d-environment-battery'),
          temperatureHumidity = readTemperatureHumidity(
            (host.deviceStates as any)[syncMarkerItem.batteryEntityId],
            (host.numberFormats || {})[syncMarkerItem.batteryEntityId],
          )
        ;(batteryPanelElement.hidden = !syncMarkerItem.batteryEntityId),
          (batteryPanelElement.querySelector('.i3d-meter-label').hidden = !isMetricNamesVisible),
          batteryPanelElement.classList.toggle('is-unavailable', !temperatureHumidity.available)
        const batteryValueText =
          '' + temperatureHumidity.value + (temperatureHumidity.available ? temperatureHumidity.unit || '%' : '')
        ;(batteryPanelElement.querySelector('.i3d-meter-number').textContent = batteryValueText),
          batteryPanelElement.setAttribute('aria-label', '电量 ' + batteryValueText),
          (selector.querySelector('.i3d-environment-header').hidden =
            humidityTitleElement.hidden && batteryPanelElement.hidden)
        const hasEnvironmentMetricEntities = environmentMetricNames.some(
          ({ key: metricEntitySuffix }) => syncMarkerItem[metricEntitySuffix + 'EntityId'],
        )
        selector.querySelector('.i3d-temperature-humidity-values').hidden = !hasEnvironmentMetricEntities
        for (const { key: metricLoopKey } of environmentMetricNames) {
          const metricEntityId = syncMarkerItem[metricLoopKey + 'EntityId'],
            temperatureHumidity = readTemperatureHumidity(
              (host.deviceStates as any)[metricEntityId],
              (host.numberFormats || {})[metricEntityId],
            ),
            metricRowElement = selector.querySelector('.is-' + metricLoopKey)
          ;(metricRowElement.hidden = !metricEntityId),
            (metricRowElement.querySelector('.i3d-meter-label').hidden = !isMetricNamesVisible),
            metricRowElement.classList.toggle('is-unavailable', !temperatureHumidity.available),
            (metricRowElement.querySelector('.i3d-meter-number').textContent = temperatureHumidity.value)
          const metricUnitElement = metricRowElement.querySelector('.i3d-meter-unit')
          ;(metricUnitElement.textContent = temperatureHumidity.unit),
            (metricUnitElement.hidden = !temperatureHumidity.unit)
        }

        const min = Math.min(maxLabelSize, Math.max(minLabelSize, Number(syncMarkerItem.size) || defaultLabelSize))
        setMarkerStyle(
          selector as HTMLElement,
          'fontSize',
          Math.min(
            maxLabelIconSize,
            Math.max(minLabelIconSize, Number(syncMarkerItem.iconSize) || defaultLabelIconSize),
          ) + 'px',
        )
        setMarkerStyle(
          selector as HTMLElement,
          '--meter-background-opacity',
          String(Number.isFinite(syncMarkerItem.opacity) ? Math.min(1, Math.max(0, syncMarkerItem.opacity)) : 1),
        )
        setMarkerStyle(selector as HTMLElement, 'width', min + 'px')
        layoutEnvironmentReadings(selector, syncMarkerItem.columns)
        setMarkerStyle(selector as HTMLElement, 'transformOrigin', 'top left')
        setMarkerStyle(selector as HTMLElement, 'transform', 'scale(' + scaleXFactor + ', ' + scaleYFactor + ')')
        finalMarkerWidth = min * scaleXFactor
        const tempMeasureKey =
            min +
            '|' +
            iconSize +
            '|' +
            scaleYFactor +
            '|' +
            (syncMarkerItem.showMetricNames !== false) +
            '|' +
            syncMarkerItem.columns +
            '|' +
            (selector.textContent || ''),
          markerCache = markerDomCache(syncMarkerElement)
        if (markerCache.tempMeasureKey !== tempMeasureKey) {
          markerCache.tempMeasureKey = tempMeasureKey
          markerCache.tempMeasureHeight = Math.max(44, selector.offsetHeight || 48)
        }
        finalMarkerHeight = markerCache.tempMeasureHeight * scaleYFactor
        setMarkerAttr(syncMarkerElement, 'role', host.isEditing ? 'button' : 'group')
        setMarkerAttr(syncMarkerElement, 'tabindex', host.isEditing ? '0' : null)
      }
      toggleMarkerClass(syncMarkerElement, 'is-car-status', syncMarkerItem.deviceKind === 'smallcar')
      /** 车辆：标签与车模共用 `clickAction`；未开启交互时保持穿透，别抢 3D 拾取。 */
      if (syncMarkerItem.deviceKind === 'smallcar') {
        updateCarCard(syncMarkerElement, syncMarkerItem, host.deviceStates)
        const isCarInteractive = host.isEditing || (host.isControlReady && syncMarkerItem.clickAction !== 'none')
        setMarkerStyle(syncMarkerElement, 'pointerEvents', isCarInteractive ? '' : 'none')
        setMarkerStyle(syncMarkerElement, 'cursor', isCarInteractive ? 'pointer' : '')
        setMarkerAttr(syncMarkerElement, 'role', isCarInteractive ? 'button' : 'group')
        setMarkerAttr(syncMarkerElement, 'tabindex', isCarInteractive ? '0' : null)
      }
      if (isVacuumDevice) {
        setMarkerStyle(
          syncMarkerElement,
          '--label-background-opacity',
          String(labelBackgroundOpacity(syncMarkerItem.backgroundOpacity)),
        )
        let vacuumStatusElement = syncMarkerElement.querySelector('.i3d-vacuum-status')
        ;(!vacuumStatusElement ||
          vacuumStatusElement.dataset.compact !== String(syncMarkerItem.overviewQuip === true)) &&
          ((vacuumStatusElement = createStageElement('span', 'i3d-vacuum-status')),
          (vacuumStatusElement.dataset.compact = String(syncMarkerItem.overviewQuip === true)),
          syncMarkerItem.overviewQuip ||
            (vacuumStatusElement.append(
              createStageElement('strong', 'i3d-vacuum-status-name'),
              createStageElement('span', 'i3d-vacuum-status-detail'),
            ),
            vacuumStatusElement.lastElementChild.append(
              createStageElement('span', 'i3d-vacuum-status-text'),
              createStageElement('span', 'i3d-vacuum-status-battery'),
            )),
          vacuumStatusElement.append(createStageElement('span', 'i3d-vacuum-quip')),
          syncMarkerItem.overviewQuip &&
            (Object.assign(vacuumStatusElement.style, {
              opacity: '.55',
              pointerEvents: 'none',
              background: 'none',
              border: 'none',
              boxShadow: 'none',
              backdropFilter: 'none',
              webkitBackdropFilter: 'none',
            }),
            (vacuumStatusElement.lastElementChild.style.pointerEvents = 'none')),
          syncMarkerElement.replaceChildren(vacuumStatusElement))
        const vacuumPresentation = vacuumStatusPresentation(syncMarkerItem, host.deviceStates),
          vacuumScaleX = scaledSizeX / 44,
          vacuumScaleY = scaledSizeY / 44
        syncMarkerItem.overviewQuip ||
          ((vacuumStatusElement.querySelector('.i3d-vacuum-status-name').textContent =
            syncMarkerItem.label || '扫地机器人'),
          (vacuumStatusElement.querySelector('.i3d-vacuum-status-text').textContent = vacuumPresentation.status),
          (vacuumStatusElement.querySelector('.i3d-vacuum-status-battery').textContent = vacuumPresentation.battery))
        const vacuumQuipElement = vacuumStatusElement.querySelector('.i3d-vacuum-quip')
        ;(vacuumQuipElement.textContent = vacuumPresentation.active
          ? vacuumQuip(syncMarkerItem, host.deviceStates, performance.now())
          : ''),
          (vacuumQuipElement.hidden = !vacuumQuipElement.textContent)
        setMarkerStyle(
          vacuumStatusElement as HTMLElement,
          'transform',
          'translate(-50%,-50%) scale(' + vacuumScaleX + ',' + vacuumScaleY + ')',
        )
        // 字号不再夹到 8px 以上：图标放多大，标签就跟着多大。
        // 缩放中心必须保持 center：卡片先 translate(-50%,-50%) 再 scale，改成 top left 会让卡片整体偏离锚点。
        setMarkerStyle(vacuumStatusElement as HTMLElement, 'fontSize', iconSize / 2 + 'px')
        const vacuumMeasureKey =
            (syncMarkerItem.overviewQuip ? '1' : '0') +
            '|' +
            iconSize +
            '|' +
            (syncMarkerItem.label || '扫地机器人') +
            '|' +
            vacuumPresentation.status +
            '|' +
            vacuumPresentation.battery,
          markerCache = markerDomCache(syncMarkerElement)
        if (markerCache.vacuumMeasureKey !== vacuumMeasureKey) {
          markerCache.vacuumMeasureKey = vacuumMeasureKey
          markerCache.vacuumMeasureHeight = Math.max(
            syncMarkerItem.overviewQuip ? 28 : 50,
            vacuumStatusElement.offsetHeight,
          )
        }
        const vacuumCardHeight = markerCache.vacuumMeasureHeight
        finalMarkerWidth = Math.max(scaledHitSizeX, 140 * vacuumScaleX)
        finalMarkerHeight = Math.max(scaledHitSizeY, vacuumCardHeight * vacuumScaleY)
        setMarkerAttr(syncMarkerElement, 'data-status', vacuumPresentation.status)
        setMarkerAttr(
          syncMarkerElement,
          'title',
          (syncMarkerItem.label || '扫地机器人') +
            ' · ' +
            vacuumPresentation.status +
            ' · ' +
            vacuumPresentation.battery,
        )
        markerPresentationState.on = vacuumPresentation.active
        markerPresentationState.available = vacuumPresentation.available
      }
      if (syncMarkerItem.securityAlarm) {
        const alarmReading = securityAlarmReading(syncMarkerItem, host.deviceStates)
        toggleMarkerClass(syncMarkerElement, 'is-alarm-card', true)
        toggleMarkerClass(syncMarkerElement, 'is-editable-alarm-card', host.isEditing)
        setMarkerStyle(syncMarkerElement, 'pointerEvents', host.isEditing ? 'auto' : 'none')
        renderSecurityAlarmCard(syncMarkerElement, syncMarkerItem, host.deviceStates)
        markerPresentationState.available = alarmReading.available || alarmReading.status === 'unbound'
        markerPresentationState.on = alarmReading.on
        setMarkerAttr(syncMarkerElement, 'title', alarmReading.label + ' · ' + alarmReading.detail)
      }
      if (
        syncMarkerItem.deviceKind === 'lock' ||
        syncMarkerItem.deviceKind === 'camera' ||
        syncMarkerItem.deviceKind === 'presence'
      ) {
        const securityDeviceState =
            (host.deviceStates as any)[syncMarkerItem.entityId]?.newState ||
            (host.deviceStates as any)[syncMarkerItem.entityId],
          lock = syncMarkerItem.deviceKind === 'lock' ? markerPresentationState.lock : null,
          markerAvailable =
            syncMarkerItem.deviceKind === 'lock'
              ? lock.available
              : syncMarkerItem.deviceKind === 'camera'
                ? // go2rtc 来源没有 HA 实体状态可查，判据换成「地址填了没」。
                  syncMarkerItem.cameraSource === 'go2rtc'
                  ? cameraSourceConfigured(syncMarkerItem)
                  : cameraOnline(securityDeviceState)
                : securityDeviceState?.available !== false &&
                  !!securityDeviceState?.state &&
                  !['unknown', 'unavailable'].includes(securityDeviceState.state)
        if (
          ((markerPresentationState.available = markerAvailable),
          (markerPresentationState.on =
            syncMarkerItem.deviceKind === 'lock'
              ? lock.state === 'unlocked' || lock.state === 'open'
              : syncMarkerItem.deviceKind === 'camera'
                ? securityDeviceState?.state === 'recording'
                : securityDeviceState?.state === 'on'),
          syncMarkerItem.passiveSensor)
        )
          syncMarkerElement.querySelector('.i3d-sensor-wave') ||
            syncMarkerElement.replaceChildren(...[0, 1, 2].map(() => createStageElement('span', 'i3d-sensor-wave'))),
            (syncMarkerElement.hidden = !markerAvailable),
            setMarkerAttr(syncMarkerElement, 'aria-hidden', 'true'),
            toggleMarkerClass(syncMarkerElement, 'is-inactive', !markerAvailable)
        else {
          const isPresenceChoice = syncMarkerItem.deviceKind === 'presence' && host.isEditing
          toggleMarkerClass(syncMarkerElement, 'is-sensor-choice', isPresenceChoice)
          let securityLabelElement = syncMarkerElement.querySelector('.i3d-security-label')
          securityLabelElement ||
            ((securityLabelElement = createStageElement('span', 'i3d-security-label')),
            securityLabelElement.append(createStageElement('strong'), createStageElement('span')),
            syncMarkerElement.append(securityLabelElement)),
            (securityLabelElement.children[0].textContent =
              syncMarkerItem.label ||
              (syncMarkerItem.deviceKind === 'lock'
                ? '门'
                : syncMarkerItem.deviceKind === 'camera'
                  ? '摄像头'
                  : '人体传感器'))
          const lockBoundEntityId =
            syncMarkerItem.deviceKind === 'lock' &&
            (syncMarkerItem.doorEntityId ||
              syncMarkerItem.doorEventEntityId ||
              syncMarkerItem.doorOpenEntityId ||
              syncMarkerItem.doorCloseEntityId ||
              syncMarkerItem.batteryEntityId ||
              syncMarkerItem.battery2EntityId ||
              syncMarkerItem.entityId)
          if (
            ((securityLabelElement.children[1].textContent =
              host.isEditing &&
              // go2rtc 来源没有实体可绑，编辑态也不该提示「未绑定实体」。
              syncMarkerItem.cameraSource !== 'go2rtc' &&
              !(syncMarkerItem.deviceKind === 'lock' ? lockBoundEntityId : syncMarkerItem.entityId)
                ? '未绑定实体'
                : markerAvailable
                  ? syncMarkerItem.deviceKind === 'lock'
                    ? '' +
                      (lock.doorOpenLabel ||
                        (lock.doorOpen === true ? '门已打开' : lock.doorOpen === false ? '门已关闭' : '门状态未知')) +
                      (syncMarkerItem.batteryEntityId && lock.battery !== '—' ? '\n锂电池: ' + lock.battery : '') +
                      (syncMarkerItem.battery2EntityId && lock.battery2 !== '—' ? '\n干电池: ' + lock.battery2 : '')
                    : syncMarkerItem.deviceKind === 'presence'
                      ? securityDeviceState.state === 'on'
                        ? '有人'
                        : '检测中'
                      : syncMarkerItem.deviceKind === 'camera' && syncMarkerItem.cameraSource === 'go2rtc'
                        ? '点击查看'
                        : '在线'
                  : syncMarkerItem.deviceKind === 'camera' && syncMarkerItem.cameraSource === 'go2rtc'
                    ? '未填写地址'
                    : '离线'),
            (securityLabelElement.children[1].hidden = isPresenceChoice),
            // 门锁：门磁 / 锂电池 / 干电池 各占一行（"\n" 分行）；用 pre 而不是 pre-line，因为 pre-line 在分行之外还允许按空格折行，会把「锂电池 94%」拆成两行。其余设备仍是单行状态，所以这里按类型切换空白处理方式。
            setMarkerStyle(
              securityLabelElement.children[1] as HTMLElement,
              'whiteSpace',
              syncMarkerItem.deviceKind === 'lock' ? 'pre' : '',
            ),
            toggleMarkerClass(securityLabelElement, 'is-camera-status', syncMarkerItem.deviceKind === 'camera'),
            toggleMarkerClass(securityLabelElement, 'is-lock-status', syncMarkerItem.deviceKind === 'lock'),
            toggleMarkerClass(securityLabelElement, 'is-camera-offline', !markerAvailable),
            (securityLabelElement.hidden = !host.isLockLabelShown(syncMarkerItem, lock)),
            setMarkerStyle(
              securityLabelElement as HTMLElement,
              'fontSize',
              (syncMarkerItem.fontSize || cardTextSizePx) + 'px',
            ),
            setMarkerStyle(
              securityLabelElement as HTMLElement,
              '--label-background-opacity',
              String(labelBackgroundOpacity(syncMarkerItem.backgroundOpacity)),
            ),
            syncMarkerItem.deviceKind === 'camera' || syncMarkerItem.deviceKind === 'lock')
          ) {
            const securityMarkerIconElement = syncMarkerElement.querySelector('.i3d-marker-icon')
            securityMarkerIconElement &&
              securityMarkerIconElement.parentNode !== securityLabelElement &&
              securityLabelElement.append(securityMarkerIconElement),
              setMarkerStyle(securityLabelElement as HTMLElement, '--i3d-marker-icon-size', iconSize + 'px')
          }
          let securityBaseWidth = 180,
            securityBaseHeight = 58
          if (isPresenceChoice) {
            securityBaseWidth = 120
            securityBaseHeight = 32
          } else if (syncMarkerItem.deviceKind === 'camera') {
            const markerCache = markerDomCache(syncMarkerElement),
              securityMeasureKey =
                (securityLabelElement.textContent || '') +
                '|' +
                (host.isLockLabelShown(syncMarkerItem, lock) ? '1' : '0') +
                '|' +
                (syncMarkerItem.fontSize || cardTextSizePx) +
                '|' +
                iconSize +
                '|' +
                (markerAvailable ? '1' : '0')
            if (markerCache.securityMeasureKey !== securityMeasureKey) {
              markerCache.securityMeasureKey = securityMeasureKey
              markerCache.securityMeasureWidth = securityLabelElement.offsetWidth || 0
              markerCache.securityMeasureHeight = securityLabelElement.offsetHeight || 0
            }
            securityBaseWidth = markerCache.securityMeasureWidth
            securityBaseHeight = markerCache.securityMeasureHeight
          }
          setMarkerStyle(syncMarkerElement, '--i3d-security-scale', String(scaledSizeX / 44))
          setMarkerStyle(syncMarkerElement, '--i3d-security-scale-y', String(scaledSizeY / 44))
          finalMarkerWidth = Math.max(scaledHitSizeX, (securityBaseWidth * scaledSizeX) / 44)
          finalMarkerHeight = Math.max(scaledHitSizeY, (securityBaseHeight * scaledSizeY) / 44)
        }
      }
      toggleMarkerClass(syncMarkerElement, 'i3d-vacuum-room', isVacuumRoomDevice)
      toggleMarkerClass(syncMarkerElement, 'is-icon-hidden', isVacuumRoomDevice && syncMarkerItem.iconHidden === true)
      if (isVacuumRoomDevice) {
        let vacuumRoomLabelElement = syncMarkerElement.querySelector('.i3d-room-label')
        vacuumRoomLabelElement ||
          ((vacuumRoomLabelElement = createStageElement('span', 'i3d-room-label')),
          syncMarkerElement.append(vacuumRoomLabelElement)),
          (vacuumRoomLabelElement.textContent = syncMarkerItem.label || '清扫'),
          (vacuumRoomLabelElement.hidden = syncMarkerItem.labelHidden === true),
          setMarkerStyle(
            vacuumRoomLabelElement as HTMLElement,
            'fontSize',
            (syncMarkerItem.fontSize || cardTextSizePx) * baseScaleFactor + 'px',
          )
      }
      setMarkerStyle(syncMarkerElement, 'width', finalMarkerWidth + 'px')
      setMarkerStyle(syncMarkerElement, 'height', finalMarkerHeight + 'px')
      setMarkerStyle(syncMarkerElement, '--i3d-marker-size', scaledSizeX + 'px')
      setMarkerStyle(syncMarkerElement, '--i3d-marker-size-y', scaledSizeY + 'px')
      setMarkerStyle(syncMarkerElement, '--i3d-marker-icon-size', scaledIconSizeX + 'px')
      setMarkerStyle(syncMarkerElement, '--i3d-marker-icon-size-y', scaledIconSizeY + 'px')
      syncMarkerItem.deviceKind !== 'smallcar' &&
        setMarkerAttr(
          syncMarkerElement,
          'aria-label',
          syncMarkerItem.overviewQuip
            ? vacuumQuip(syncMarkerItem, host.deviceStates, performance.now())
            : syncMarkerItem.label || markerPresentationState.name || '灯光',
        )
      !isVacuumDevice &&
        syncMarkerItem.deviceKind !== 'smallcar' &&
        setMarkerAttr(syncMarkerElement, 'title', syncMarkerItem.label || markerPresentationState.name)
      const playing =
        syncMarkerItem.deviceKind === 'speaker'
          ? markerPresentationState.available && markerPresentationState.playing
          : syncMarkerItem.deviceKind === 'cover'
            ? coverIconIsOn(syncMarkerItem, markerPresentationState)
            : markerPresentationState.on
      toggleMarkerClass(
        syncMarkerElement,
        'is-on',
        !isVacuumDevice && syncMarkerItem.deviceKind !== 'smallcar' && playing,
      )
      toggleMarkerClass(syncMarkerElement, 'is-offline', !host.isEditing && !markerPresentationState.available)
      toggleMarkerClass(syncMarkerElement, 'is-nas', syncMarkerItem.deviceKind === 'nas')
      const isMarkerSelected = host.isEditing && host.text === syncMarkerItem.id
      toggleMarkerClass(syncMarkerElement, 'is-selected', isMarkerSelected)
      // 「显示本类全部标签」追加的条目：只当"可点击的预览引用"，不参与拖动。
      setMarkerAttr(syncMarkerElement, 'data-preview-reference', String(syncMarkerItem.previewReference === true))
      syncMarkerElement.tagName !== 'BUTTON' &&
        !['temperature-humidity', 'smallcar'].includes(syncMarkerItem.deviceKind) &&
        (syncMarkerItem.previewSelection
          ? (setMarkerAttr(syncMarkerElement, 'role', 'button'), setMarkerAttr(syncMarkerElement, 'tabindex', '0'))
          : (setMarkerAttr(syncMarkerElement, 'role', null), setMarkerAttr(syncMarkerElement, 'tabindex', null)))
      // 编辑态给"当前正在编辑"的标记挂一个角标（`i3d-marker-editing-badge`）。
      let editingBadge = syncMarkerElement.querySelector('.i3d-marker-editing-badge')
      if (
        isMarkerSelected &&
        syncMarkerElement.tagName !== 'BUTTON' &&
        !['temperature-humidity', 'smallcar'].includes(syncMarkerItem.deviceKind)
      ) {
        if (!editingBadge) {
          editingBadge = createStageElement('span', 'i3d-marker-editing-badge')
          editingBadge.setAttribute('aria-hidden', 'true')
          syncMarkerElement.append(editingBadge)
        }
        editingBadge.textContent = '当前'
      } else editingBadge?.remove()
      // 选中标记时挂一个运行时可见性摘要（`i3d-marker-visibility-hint`）。
      let visibilityHint = syncMarkerElement.querySelector('.i3d-marker-visibility-hint')
      const markerVisibilityText = isMarkerSelected ? markerVisibilityHint(syncMarkerItem) : ''
      if (markerVisibilityText) {
        visibilityHint ||
          ((visibilityHint = createStageElement('span', 'i3d-marker-visibility-hint')),
          syncMarkerElement.append(visibilityHint)),
          (visibilityHint.textContent = markerVisibilityText),
          syncMarkerElement.setAttribute('aria-description', markerVisibilityText)
      } else visibilityHint?.remove(), syncMarkerElement.removeAttribute('aria-description')
    }
    writtenMarkerCount && countMarkerWrite(writtenMarkerCount)
    // 四轮胎压：标签跟车模包围盒走，独立于 `i3d-marker` 的坐标点表。
    host.carTires.sync({
      root: host.mountOptions.modelRoot,
      revision: host.mountOptions.environmentRevision ?? host.mountOptions.sceneRevision,
      bindings: host.options.devices?.cars || [],
      states: host.deviceStates,
      formats: host.numberFormats,
    }) && (hasMarkerChange = true)
    // 全屏报警由父页 runtime 挂到 document.body；iframe 内仅保留卡片，避免只盖住 3D 区域。
    host.securityAlarmOverlay.update(
      securityAlarmReadings(overlayEligibleAlarms(host.options.security?.alarms || []), host.deviceStates),
      false,
      normalizeSceneStyle(host.options.sceneStyle),
    )
    ;(!markerChange || markerChange.lighting) && host.applyLightStates(undefined, markerChange),
      (!markerChange || markerChange.environment) && host.refreshStageUi()
    const isPanelAffected = !markerChange || !!(host.focusedItemId && markerChange.affects(host.getFocusedEntry()))
    // 相机在动（自动旋转 / 拖拽 / 楼层过渡 / 跟随扫地机）时，帧循环每帧自己会重算一遍标记位置；这里再同步强制算一次，等于在消息任务里多做一遍投影 + 样式写入 + 强制布局，正好插在旋转的两帧之间，表现就是「状态一变卡一下」。
    const isCameraMotionActive =
      !!host.cameraMotionSnapshot ||
      host.isIdleRotationRunning === true ||
      host.isCameraMoving === true ||
      host.set?.size > 0 ||
      host.isPointerHeld === true ||
      !!host.followVacuumId
    isPanelAffected && (host.updateDevicePanel(), host.syncLayoutMetrics()),
      (!markerChange || hasMarkerChange || isPanelAffected) &&
        (host.syncStageVisibility(),
        isCameraMotionActive
          ? ((host.lastRenderSignature = ''), host.wakeSceneBackground())
          : host.renderMarkerPositions(true))
  }
}

export function createHandleHostMessage(host: StageHandlersHost) {
  return function handleHostMessage(hostMessageEvent: any) {
    if (
      hostMessageEvent.origin !== location.origin ||
      hostMessageEvent.source !== window.parent ||
      hostMessageEvent.data?.channel !== 'hb-i3d-v1'
    )
      return
    const data = hostMessageEvent.data
    if (data.type === 'dispose') {
      // 宿主显式回收握手：先跑完整的舞台 dispose（含 WebGL forceContextLoss），再回 ACK 让宿主摘 iframe。
      respondToStageDispose(host)
      return
    }
    if ((data.type !== 'states' && host.wakeSceneBackground(), data.type === 'presentation-layout'))
      Number.isFinite(data.width) &&
        data.width > 0 &&
        Number.isFinite(data.height) &&
        data.height > 0 &&
        ((host.mediaViewportSize = {
          width: data.width,
          height: data.height,
        }),
        host.syncLayoutMetrics())
    else {
      if (data.type === 'render-quality') {
        // 宿主改了会影响像素比的开关（兼容模式 / 渲染分辨率）。像素比只在建渲染器与外观设置变化时重算，光靠 `storage` 事件在实测中不够可靠，所以由宿主显式要求一次。
        host.mountOptions.refreshRenderQuality?.()
        host.mountOptions.requestRender?.()
        return
      }
      if (data.type === 'label-config') {
        // 只改了标签类字段：把补丁应用回两份配置，然后只重排受影响的标签，避免整份 config 分支走一遍（那是整屏重建，编辑一次标签会明显掉帧）。
        if (
          host.isCameraMoving ||
          data.configId !== host.lastAppliedConfigId ||
          !Array.isArray(data.patches) ||
          !data.patches.length
        )
          return
        const nextBaseStageConfig = applyLabelConfigPatch(host.baseStageConfig, data.patches),
          nextOptions = applyLabelConfigPatch(host.options, data.patches)
        if (!nextBaseStageConfig || !nextOptions) return
        const patchedEntries = data.patches as Array<{ id?: string; floorId?: string }>
        ;(host.baseStageConfig = nextBaseStageConfig as typeof host.baseStageConfig),
          (host.options = nextOptions as typeof host.options),
          host.syncMarkers({
            // `syncMarkers` 的回调入参就是当前的标签条目，形状与补丁条目一致。
            affects: (markerItem: { id?: string; floorId?: string }) => labelPatchAffects(patchedEntries, markerItem),
          }),
          host.mountOptions.requestRender?.()
        return
      }
      if (data.type === 'config') {
        if (host.isCameraMoving) {
          host.pendingEditorAction = hostMessageEvent
          return
        }
        host.lastAppliedConfigId = data.configId
        if (typeof data.projectId === 'string') host.projectId = data.projectId
        if (typeof data.componentId === 'string') host.componentId = data.componentId
        host.applyHaSource?.(data.haSource, data.haEpoch)
        // 「默认显示」必须在首次配置时落成实际的楼层 / 分类：这两项只是写进组件属性的配置值，舞台不读就等于没有 —— 改完刷新回来还是上次停的地方。只在挂载后的第一份 config（且非编辑态）生效，之后交给用户的手动切换，否则每条状态推送都会把页签拽回默认分类。
        const openingDefaults =
          !host.hasAutoSelectedFloors && !data.editing && !data.viewEditing
            ? (() => {
                const openingFloorId = defaultOpeningFloor(host.mountOptions.document.floors, data.properties)
                return {
                  floorId: openingFloorId,
                  category: defaultFloorCategory(data.properties, openingFloorId || ''),
                }
              })()
            : null
        ;(host.isRangeEditorOnly = data.rangeEditorOnly === true),
          (host.canEditLightRange = data.allowRangeEditing === true || data.editing === true),
          host.isRangeEditorOpen &&
            (!host.canEditLightRange ||
              data.viewEditing === true ||
              data.properties?.lightingMode !== 'region' ||
              data.properties?.floorSelection !== host.baseStageConfig.floorSelection ||
              JSON.stringify(data.properties?.camera) !== JSON.stringify(host.baseStageConfig.camera) ||
              JSON.stringify(data.properties?.lightRegionOverrides || {}) !==
                JSON.stringify(host.baseStageConfig.lightRegionOverrides || {})) &&
            host.rangeEditorHandle?.close(),
          (host.hasIdleIconActivity = false),
          host.focusedItemId.startsWith('vacuum:') &&
            JSON.stringify(
              (host.baseStageConfig.devices?.vacuums || []).find(
                (currentVacuumEntry: any) => 'vacuum:' + currentVacuumEntry.id === host.focusedItemId,
              ),
            ) !==
              JSON.stringify(
                (data.properties.devices?.vacuums || []).find(
                  (nextVacuumEntry: any) => 'vacuum:' + nextVacuumEntry.id === host.focusedItemId,
                ),
              ) &&
            host.exitFocusMode({
              immediate: true,
            }),
          (data.editing ||
            data.viewEditing ||
            host.baseStageConfig.floorSelection !== data.properties.floorSelection ||
            JSON.stringify(host.baseStageConfig.floorCameras) !== JSON.stringify(data.properties.floorCameras)) &&
            ((host.pendingFloorId = ''), (host.pendingModule = '')),
          (host.baseStageConfig = structuredClone(data.properties)),
          String(data.properties?.sceneId || '') === STUDIO_RANGE_SCENE_ID &&
            host.mountOptions.document?.lightRegionOverrides &&
            typeof host.mountOptions.document.lightRegionOverrides === 'object' &&
            !Array.isArray(host.mountOptions.document.lightRegionOverrides) &&
            ((host.baseStageConfig.lightRegionOverrides = structuredClone(
              host.mountOptions.document.lightRegionOverrides,
            )),
            (data.properties.lightRegionOverrides = structuredClone(host.mountOptions.document.lightRegionOverrides))),
          openingDefaults &&
            ((host.hasAutoSelectedFloors = true),
            host.mountOptions.document.floors.length > 1 &&
              openingDefaults.floorId &&
              (host.pendingFloorId = openingDefaults.floorId)),
          host.pendingFloorId &&
            host.pendingFloorId !== 'all' &&
            !host.mountOptions.document.floors.some(
              (knownFloorEntry: any) => knownFloorEntry.id === host.pendingFloorId,
            ) &&
            (host.pendingFloorId = ''),
          (data?.editing ||
            data?.viewEditing ||
            (host.baseStageConfig.floorSelection !== host.options.floorSelection && !host.pendingFloorId)) &&
            host.mountOptions.finishFloorTransition?.(),
          host.mountOptions.setFloorGap?.(host.baseStageConfig.floorGap),
          host.mountOptions.setUniformOverviewStack?.(host.baseStageConfig.uniformOverviewStack),
          (data.properties = host.buildFloorCameraConfig({
            ...host.baseStageConfig,
            ...(host.pendingFloorId
              ? {
                  floorSelection: host.pendingFloorId,
                }
              : {}),
          })),
          host.pendingFloorId && host.activeCameraPose
            ? (data.properties.camera = host.activeCameraPose)
            : host.pendingFloorId &&
              host.pendingFloorId !== host.baseStageConfig.floorSelection &&
              (data.properties.camera = host.transformFloorCamera(
                host.baseStageConfig.floorCameras?.[host.pendingFloorId] || null,
                host.pendingFloorId,
              )),
          host.idleRotationControl.activity(),
          host.idleIconVisibilityControl.activity(),
          host.idleFocusExitControl.activity()
        // 配置编辑器只认文档裸 id，而舞台内部条目 id 在「设备」大类里带 `<deviceKind>:` 前缀（见 `collectModuleBindingsCore`）。回填前先换回舞台 id，否则「选中的是不是同一台设备」判定恒为否：面板刚点开就被下一次配置关掉，标签选中态也永远点不亮。
        const nextSelectedId = host.stageEntryId?.(data.selectedId || '') || data.selectedId || ''
        const isCameraChanged =
          // 配置窗口关过一次：舞台要丢掉上次编辑留下的取景，按新属性重新摆一次镜头。
          data.resetPreviewSession === true ||
          (host.isAwaitingFloorViewAdjust && data.viewEditing !== true) ||
          JSON.stringify(host.options.camera) !== JSON.stringify(data.properties.camera)
        ;(host.panelDisplayMode || host.idleReturnCamera || host.cameraMotionSnapshot) &&
          (isCameraChanged ||
            host.options.sceneStyle !== data.properties.sceneStyle ||
            host.options.wallOpacity !== data.properties.wallOpacity ||
            host.options.floorSelection !== data.properties.floorSelection ||
            host.isEditing !== (data.editing === true) ||
            data.viewEditing === true ||
            (host.isEditing && host.text !== nextSelectedId)) &&
          (host.exitFocusMode({
            immediate: true,
          }),
          host.cameraMotionSnapshot &&
            ((host.cameraMotionSnapshot = null),
            host.mountOptions.finishFloorTransition?.(),
            host.mountOptions.endCameraMotion()))
        const editingSecurityKind =
          data.editing === true &&
          ['camera', 'presence', 'lock', 'window', 'moisture', 'smoke', 'gas'].includes(data.editingSecurityKind)
            ? data.editingSecurityKind
            : ''
        ;(data.resetPreviewSession === true ||
          data.editing !== true ||
          (editingSecurityKind !== 'lock' && editingSecurityKind !== 'window') ||
          (host.text && host.text !== nextSelectedId)) &&
          (host.selectedLockEntry = null),
          (host.options = structuredClone(data.properties)),
          (host.isEditing = data.editing === true),
          (host.selectedSecurityKind = editingSecurityKind),
          (host.isAwaitingFloorViewAdjust = data.viewEditing === true),
          (host.text = nextSelectedId),
          (host.deviceStates = data.states || {}),
          host.syncAirConditionerHistory(),
          (host.isNavigationVisible = data.editorCanvas === true && !host.isEditing),
          (host.navigationEditing = data.navigationEditing === true && host.isNavigationVisible),
          (host.popupEditing = data.popupEditing === true && host.isEditing),
          document.body?.dataset && (document.body.dataset.sceneStyle = normalizeSceneStyle(host.options.sceneStyle)),
          host.sceneBackgroundController.configure(host.options.backgroundTheme, host.options),
          (host.isControlReady = !host.isEditing && data.interactive === true),
          (host.editingVacuumId = data.editingVacuumId || ''),
          (host.showAllLabels = data.showAllLabels === true),
          (host.configuredModuleKinds = configuredModuleKinds(host.options))
        let editingModule = host.isEditing
          ? [
              'security',
              'climate',
              'fan',
              'purifier',
              'water-heater',
              'airer',
              'cover',
              'window-opener',
              'window',
              'nas',
              ...MEDIA_DEVICE_KINDS,
              'speaker',
              'vacuum',
              'vacuum-shortcut',
              'temperature-humidity',
              ...GENERIC_DEVICE_KINDS,
            ].includes(data.editingModule)
            ? data.editingModule
            : 'light'
          : ['overview', 'security', 'light', 'devices', 'vacuum'].includes(host.activeModule)
            ? host.activeModule
            : ['nas', 'speaker', 'water-heater', 'airer', ...MEDIA_DEVICE_KINDS, ...GENERIC_DEVICE_KINDS].includes(
                  host.activeModule,
                )
              ? 'devices'
              : 'environment'
        !host.isEditing &&
          editingModule !== 'overview' &&
          !host.configuredModuleKinds.includes(editingModule) &&
          (editingModule = 'light'),
          host.pendingModule && !host.configuredModuleKinds.includes(host.pendingModule) && (host.pendingModule = ''),
          host.activeModule !== editingModule &&
            (host.stopVacuumFollow(),
            host.exitFocusMode({
              immediate: true,
            }),
            host.cancelGhostAnimation(),
            (host.activeModule = editingModule),
            host.sceneCacheByKey.clear()),
          // 首次打开落到配置的默认分类（「3D（总览）」也在其中，所以不能用`editingModule !== "overview"` 那套回落规则把它过滤掉）。
          openingDefaults &&
            host.configuredModuleKinds.includes(openingDefaults.category) &&
            (host.sceneCacheByKey.clear(), (host.activeModule = openingDefaults.category))
        for (const queuedCommandEntry of host.lightGroupByKey.values())
          queuedCommandEntry.next &&
            (!host.isControlReady ||
              !(host.options.lights || []).some(
                (configuredLightItem: any) => configuredLightItem.entityId === queuedCommandEntry.entityId,
              )) &&
            (host.vector.reject(queuedCommandEntry.entityId, queuedCommandEntry.next.previewToken),
            (queuedCommandEntry.next = null))
        host.configureIdleBehaviors(),
          host.syncAvailability(),
          host.mountOptions.appearance(
            applyRegionLightingPreset(
              host.isRangeEditorOpen
                ? {
                    ...host.options,
                    lightRegionOverrides: host.mountOptions.regionLighting.getOverrides(),
                  }
                : host.options,
            ),
          )
        const floorSelection =
          resolveRuntimeFloor(host.mountOptions.document.floors, host.options.floorSelection) ||
          host.mountOptions.document.floors[0].id
        host.isEditing || (floorSelection === 'all' && (host.activeModule = 'overview')),
          host.selectedFloorId !== floorSelection
            ? (host.stopVacuumFollow(false),
              (host.selectedFloorId = floorSelection),
              host.mountOptions.setFloor(floorSelection),
              host.mountOptions.restoreCamera(
                host.normalizeCameraPose(host.options.camera || host.mountOptions.floorDefaultCamera?.(floorSelection)),
              ),
              (host.activeCameraPose = host.mountOptions.cameraState()))
            : isCameraChanged &&
              (host.mountOptions.restoreCamera(host.normalizeCameraPose(host.options.camera || host.activeCameraPose)),
              (host.activeCameraPose = host.mountOptions.cameraState())),
          host.syncCameraInteraction(),
          (host.toolbarElement.hidden = true),
          host.syncPanelChrome(),
          host.syncLayoutMetrics(),
          (host.isAwaitingFloorViewAdjust || (!host.isEditing && !host.isControlReady)) &&
            host.exitFocusMode({
              immediate: true,
            }),
          host.syncMarkers()
        const adoptGeneration = ++host.animationFrameRequestId
        ;(host.isStagePresented ? Promise.resolve() : host.mountOptions.whenPresented())
          .then(() => {
            host.isControlBusy ||
              adoptGeneration !== host.animationFrameRequestId ||
              (host.isStagePresented || (host.activeCameraPose = host.mountOptions.cameraState()),
              (host.isStagePresented = true),
              host.syncAvailability(),
              host.renderMarkerPositions(true),
              host.noopStageCallback(),
              postHostMessage({
                type: 'presented',
                configId: data.configId,
                camera: host.transformFloorCamera(host.mountOptions.cameraState(), host.options.floorSelection, true),
              }))
          })
          .catch((adoptError: any) => {
            !host.isControlBusy &&
              adoptGeneration === host.animationFrameRequestId &&
              postHostMessage({
                type: 'error',
                message: adoptError.message || '户型画面准备失败，请重新载入。',
              })
          })
      } else {
        if (data.type === 'vacuum-room-result') {
          clearTimeout(host.vacuumOverlayByKey.get(data.id)), host.vacuumOverlayByKey.delete(data.id)
          const roomResultMarkerElement = host.map.get(data.id)
          roomResultMarkerElement &&
            ((roomResultMarkerElement.disabled = false), (roomResultMarkerElement.title = data.error || '')),
            data.error && ((host.moduleEmptyElement.hidden = false), (host.moduleEmptyElement.textContent = data.error))
        } else {
          if (data.type === 'range-editor') {
            if (data.flush === true) {
              const rangeEditorFlushError =
                !host.canEditLightRange || !host.isRangeEditorOpen ? '请先打开照射范围编辑。' : ''
              rangeEditorFlushError || host.rangeEditorHandle.flush(),
                postHostMessage({
                  type: 'range-editor-state',
                  active: host.isRangeEditorOpen,
                  requestId: data.requestId,
                  ...(rangeEditorFlushError
                    ? {
                        error: rangeEditorFlushError,
                      }
                    : {}),
                })
            } else {
              if (data.open === false) {
                host.isRangeEditorSuppressingClose = !!data.requestId
                try {
                  host.rangeEditorHandle?.close()
                } finally {
                  host.isRangeEditorSuppressingClose = false
                }
                data.requestId &&
                  postHostMessage({
                    type: 'range-editor-state',
                    active: false,
                    requestId: data.requestId,
                  })
              } else host.openRangeEditor(data.requestId, data.fixtureId)
            }
          } else {
            if (data.type === 'range-save-result') host.rangeEditorHandle?.setSaveStatus?.(data.error || '')
            else {
              if (data.type === 'activity-state')
                (host.hasPresentedOnce = true),
                  (host.isStageVisible = data.visible === true),
                  (host.isPresentedVisible =
                    data.presentedVisible === undefined ? host.isStageVisible : data.presentedVisible === true),
                  (!host.isStageVisible || !host.isPresentedVisible) &&
                    host.focusExitPointer &&
                    host.releaseFocusExit({
                      pointerId: host.focusExitPointer.pointerId,
                    }),
                  host.mountOptions.setPresentedVisible?.(host.isPresentedVisible),
                  host.syncVacuumMap(),
                  host.isStageVisible || (host.hasIdleIconActivity = false),
                  host.syncAvailability()
              else {
                if (data.type === 'user-activity')
                  (host.hasIdleIconActivity = false),
                    (host.furthestFloorOrder = performance.now()),
                    host.syncStageVisibility(),
                    (host.isPointerHeld = data.held === true),
                    host.syncIdleHold()
                else {
                  if (data.type === 'dismiss-focus')
                    host.idleRotationControl.activity(),
                      host.idleIconVisibilityControl.activity(),
                      host.stopVacuumFollow(data.immediate !== true),
                      host.exitFocusMode({
                        immediate: data.immediate === true,
                      })
                  else {
                    if (data.type === 'states') {
                      const haSourceChanged =
                        host.applyHaSource?.(data.haSource, data.haEpoch, data.patch !== true) === true
                      host.switchStatusSource?.(data.haSource)
                      host.updateVacuumHaSession?.(data.haSource, data.haEpoch)
                      const statesArePatch = data.patch === true && !haSourceChanged,
                        stateUpdatePlan = statesArePatch
                          ? host.stateUpdatePlanner.plan(host.options, data.states)
                          : null,
                        snapshotLightState = (patchedEntityId: any) =>
                          JSON.stringify([
                            host.resolveDeviceState(patchedEntityId),
                            host.readLightState(patchedEntityId),
                          ]),
                        lightOnlySnapshotMap = new Map(
                          (stateUpdatePlan?.lightOnlyIds || []).map((lightOnlyId: any) => [
                            lightOnlyId,
                            snapshotLightState(lightOnlyId),
                          ]),
                        )
                      ;(host.deviceStates = statesArePatch
                        ? {
                            ...host.deviceStates,
                            ...(data.states || {}),
                          }
                        : data.states || {}),
                        host.syncAirConditionerHistory(stateUpdatePlan)
                      host.observeStatusHistory?.(host.deviceStates, statesArePatch ? data.states || {} : null)
                      for (const patchedLightItem of host.options.lights || [])
                        (!statesArePatch || Object.hasOwn(data.states || {}, patchedLightItem.entityId)) &&
                          host.vector.reconcile(
                            patchedLightItem.entityId,
                            host.resolveDeviceState(patchedLightItem.entityId),
                          )
                      for (const [trackedLightId, previousLightSnapshot] of lightOnlySnapshotMap)
                        snapshotLightState(trackedLightId) === previousLightSnapshot &&
                          stateUpdatePlan!.changed.delete(trackedLightId)
                      ;(!stateUpdatePlan || stateUpdatePlan.changed.size) && host.syncMarkers(stateUpdatePlan)
                    } else {
                      if (data.type === 'number-formats') {
                        // HA 显示精度与弹窗目录上下文变化：只重算温湿度标签与当前聚焦项，避免整场重绘。
                        host.numberFormats = data.formats && typeof data.formats == 'object' ? data.formats : {}
                        host.popupCatalogSource = data.popupCatalogSource
                        host.popupDeviceNames =
                          data.popupDeviceNames && typeof data.popupDeviceNames == 'object' ? data.popupDeviceNames : {}
                        host.linkedDeviceNames =
                          data.linkedDeviceNames && typeof data.linkedDeviceNames == 'object'
                            ? data.linkedDeviceNames
                            : {}
                        host.syncMarkers()
                        host.updateDevicePanel?.()
                      } else if (data.type === 'status-history-states') {
                        // 同款：只把整份历史快照存下来并预热迟滞记忆，不改渲染结果、不主动重算（渲染仍读 `states`）。
                        const historySourceChanged =
                          host.applyHaSource?.(data.haSource, data.haEpoch, data.patch !== true) === true
                        host.switchStatusSource?.(data.haSource)
                        host.updateVacuumHaSession?.(data.haSource, data.haEpoch)
                        host.statusHistoryStates =
                          data.patch === true && !historySourceChanged
                            ? { ...(host.statusHistoryStates || host.deviceStates), ...(data.states || {}) }
                            : data.states || {}
                        host.seedStatusHistory()
                      } else if (data.type === 'status-history-invalidated') {
                        // 同款：直接转给 reader 清记忆，不立刻重算。
                        host.invalidateStatusHistory(data.entityIds, data.haSource)
                      } else if (data.type === 'control-result') {
                        const controlResultError =
                          data.cancelled === true ? '当前页面不可操作，指令已取消。' : data.error
                        host.mediaControlRequestsByRequestId.has(data.requestId)
                          ? host.settleMediaRequest(data.requestId, controlResultError)
                          : host.coverControlRequestsByRequestId.has(data.requestId)
                            ? host.failCoverRequest(
                                data.requestId,
                                controlResultError,
                                data.momentarySwitchId ?? data.result,
                              )
                            : host.pendingControlRequestsByRequestId.has(data.requestId)
                              ? host.settleClimateRequest(data.requestId, controlResultError)
                              : host.settleControlCommand(
                                  data.requestId,
                                  controlResultError || '',
                                  data.timedOut === true,
                                )
                      } else if (data.type === 'control-dispatched') {
                        const coverDispatchEntry = host.coverControlRequestsByRequestId.get(data.requestId),
                          coverDispatchCallback = coverDispatchEntry?.onDispatch
                        coverDispatchCallback &&
                          ((coverDispatchEntry.onDispatch = null),
                          (coverDispatchEntry.dispatched = true),
                          coverDispatchCallback())
                      } else {
                        if (data.type === 'editor-command' && host.isEditing)
                          try {
                            if (data.command === 'preview-lock-motion' || data.command === 'preview-window-motion') {
                              // 门与窗共用同一条「选中项预览」通道：`id` 自带 `lock:` / `window:` 前缀，命令只决定要校验哪一类。开窗器分支在编辑态由 `window-opener` 类别驱动。
                              const previewKind = data.command === 'preview-window-motion' ? 'window' : 'lock',
                                isWindowOpenerPreview =
                                  previewKind === 'window' && host.selectedSecurityKind === 'window-opener'
                              if (!isWindowOpenerPreview && host.selectedSecurityKind !== previewKind)
                                throw new Error('请先选择对应的门或窗扇。')
                              const previewMotionBindingItem = host.findBindingById(data.id)
                              if (
                                (isWindowOpenerPreview
                                  ? !previewMotionBindingItem?.windowOpener || previewMotionBindingItem.id !== data.id
                                  : previewMotionBindingItem?.deviceKind !== previewKind) ||
                                !previewMotionBindingItem.modelAvailable
                              )
                                throw new Error('请选择可用的门或窗扇模型。')
                              ;(host.selectedLockEntry = {
                                id: data.id,
                                open: data.value !== 'closed',
                              }),
                                host.wakeSceneBackground(),
                                host.syncCameraInteraction()
                              return
                            } else {
                              if (data.command === 'presence-top-view') {
                                const { floorId: presenceFloorId, box: presenceViewBox } = data.value || {}
                                if (
                                  !presenceViewBox ||
                                  ![presenceViewBox.x, presenceViewBox.y, presenceViewBox.w, presenceViewBox.h].every(
                                    Number.isFinite,
                                  ) ||
                                  presenceViewBox.w <= 0 ||
                                  presenceViewBox.h <= 0
                                )
                                  throw new Error('顶视图范围无效。')
                                const presenceCenterPoint = host.mountOptions.worldPoint(
                                    presenceFloorId,
                                    presenceViewBox.x + presenceViewBox.w / 2,
                                    presenceViewBox.y + presenceViewBox.h / 2,
                                    0,
                                  ),
                                  presenceTopLeftPoint = host.mountOptions.worldPoint(
                                    presenceFloorId,
                                    presenceViewBox.x,
                                    presenceViewBox.y,
                                    0,
                                  ),
                                  presenceBottomRightPoint = host.mountOptions.worldPoint(
                                    presenceFloorId,
                                    presenceViewBox.x + presenceViewBox.w,
                                    presenceViewBox.y + presenceViewBox.h,
                                    0,
                                  )
                                if (!presenceCenterPoint || !presenceTopLeftPoint || !presenceBottomRightPoint)
                                  throw new Error('请选择有效楼层。')
                                const presenceFrameSize = Math.max(
                                  Math.abs(presenceBottomRightPoint.z - presenceTopLeftPoint.z),
                                  Math.abs(presenceBottomRightPoint.x - presenceTopLeftPoint.x) /
                                    (host.canvasElement.clientWidth / Math.max(1, host.canvasElement.clientHeight)),
                                )
                                host.exitFocusMode({
                                  immediate: true,
                                }),
                                  host.mountOptions.restoreCamera({
                                    mode: 'orthographic',
                                    view: 'top',
                                    topRotation: 0,
                                    position: [
                                      presenceCenterPoint.x,
                                      presenceCenterPoint.y + Math.max(20, presenceFrameSize * 2),
                                      presenceCenterPoint.z,
                                    ],
                                    target: presenceCenterPoint.toArray(),
                                    up: [0, 0, -1],
                                    zoom: 1,
                                    frameSize: presenceFrameSize,
                                  })
                              } else {
                                if (data.command === 'presence-3d-view')
                                  host.mountOptions.setCameraView?.('free'),
                                    host.mountOptions.restoreCamera(
                                      host.options.camera ||
                                        host.mountOptions.floorDefaultCamera?.(host.selectedFloorId) ||
                                        host.activeCameraPose,
                                    )
                                else {
                                  if (data.command === 'presence-preview-walk')
                                    (host.isPresencePressed = data.value === true), host.syncPresenceScene()
                                  else {
                                    if (data.command === 'presence-show-hit-range')
                                      (host.isPresenceEditing = data.value === true), host.layoutPresenceHitBoxes()
                                    else {
                                      if (data.command === 'edit-follow-camera') {
                                        const followMarkerItem = host.findBindingById(data.id)
                                        if (followMarkerItem?.deviceKind !== 'vacuum') throw new Error('请选择扫地机。')
                                        host.focusMarkerById(data.id, 'edit', true)
                                        // 与 `edit-light-camera` 同一条规则：会话没开成就不许把面板切到调整态。
                                        if (host.panelDisplayMode !== 'edit' || host.focusedItemId !== data.id)
                                          throw new Error('该设备还没同步到 3D 场景，请刷新预览后再调整视角。')
                                        const followCameraTarget =
                                          host.mountOptions.environmentModelPose(
                                            followMarkerItem.floorId,
                                            followMarkerItem.modelId,
                                          )?.center || host.mountOptions.cameraState().target
                                        host.startCameraMotion(
                                          followMarkerItem.followCamera ||
                                            vacuumBirdCamera(
                                              host.options.camera || host.mountOptions.cameraState(),
                                              followCameraTarget,
                                            ),
                                          false,
                                          true,
                                        )
                                      } else {
                                        if (data.command === 'edit-light-camera') {
                                          host.focusMarkerById(data.id, 'edit', true)
                                          // 聚焦没开成会话（条目还没同步进舞台 / 标记缺失）时不能静默成功：宿主会据此把面板切到「调整视角」，随后投影、焦段都会被编辑会话闸门拒绝，表现为「明明在调整，却提示请先进入视角调整」。这里直接报错，面板就会留在未调整态，错误也指向真正的下一步。
                                          if (host.panelDisplayMode !== 'edit' || host.focusedItemId !== data.id)
                                            throw new Error('该设备还没同步到 3D 场景，请刷新预览后再调整视角。')
                                        } else {
                                          if (data.command === 'preview-light-camera')
                                            host.focusMarkerById(data.id, 'preview')
                                          else {
                                            if (data.command === 'preview-device-panel') {
                                              host.focusMarkerById(data.id, 'panel')
                                              // 弹窗没落到面板态（条目未同步 / 模型缺失）时不能静默成功，否则点「在画布上拖拽调整」看起来毫无反应。
                                              if (host.panelDisplayMode !== 'panel' || host.focusedItemId !== data.id)
                                                throw new Error(
                                                  '该设备还没同步到 3D 场景，请刷新预览后再调整弹窗位置。',
                                                )
                                            } else {
                                              if (data.command === 'preview-light-effect') {
                                                if (
                                                  ![
                                                    'brightnessMin',
                                                    'brightnessMax',
                                                    'temperatureMin',
                                                    'temperatureMax',
                                                    'defaults',
                                                  ].includes(data.value)
                                                )
                                                  throw new Error('请选择要预览的效果。')
                                                if (!host.findBindingById(data.id)) throw new Error('灯光按钮已移除。')
                                                if (!host.findBindingById(data.id).entityId)
                                                  throw new Error('请先绑定实体，再预览灯光效果。')
                                                host.focusMarkerById(data.id, 'preview'),
                                                  (host.lightEditPreview = {
                                                    id: data.id,
                                                    kind: data.value,
                                                  }),
                                                  host.applyLightStates({
                                                    preview: true,
                                                  }),
                                                  host.updateDevicePanel()
                                              } else {
                                                if (data.command === 'cancel-light-camera')
                                                  host.exitFocusMode({
                                                    immediate: true,
                                                  })
                                                else {
                                                  // 保存视角以「当前相机」为准，只要条目还在就允许落盘：聚焦可能因模型缺失/标记未命中等原因没能开启编辑会话，此时仍要保存，否则面板会停在「保存视角/取消调整」且毫无反馈。
                                                  if (!host.findBindingById(data.id))
                                                    throw new Error('找不到要保存视角的设备，请重新选择后再调整视角。')
                                                  // 投影 / 焦段只重投影当前相机，不依赖编辑会话：面板已经在调整态时（预览刚刷新、舞台会话丢失）也必须能生效，否则会和面板状态自相矛盾（「请先进入视角调整」）。
                                                  data.command === 'focus-projection' &&
                                                    host.mountOptions.setCameraProjection(data.value),
                                                    data.command === 'focus-focal-length' &&
                                                      host.mountOptions.setCameraFocalLength(data.value)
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
                            }
                            host.syncCameraInteraction()
                            const editCameraSnapshot = host.applyDefaultCamera()
                            postHostMessage({
                              type: 'edit',
                              action: 'focus-camera',
                              requestId: data.requestId,
                              id: data.id,
                              camera: editCameraSnapshot,
                            }),
                              data.command === 'save-light-camera' &&
                                host.exitFocusMode({
                                  immediate: true,
                                })
                          } catch (editorCommandError: any) {
                            postHostMessage({
                              type: 'edit',
                              action: 'focus-camera',
                              requestId: data.requestId,
                              error: editorCommandError.message,
                            })
                          }
                        else
                          data.type === 'editor-command' &&
                            host.isAwaitingFloorViewAdjust &&
                            (data.command === 'projection' && host.mountOptions.setCameraProjection(data.value),
                            data.command === 'focal-length' && host.mountOptions.setCameraFocalLength(data.value),
                            host.syncCameraInteraction(),
                            (data.command === 'save-camera' || data.requestId) &&
                              postHostMessage({
                                type: 'edit',
                                action: 'camera',
                                requestId: data.requestId,
                                camera: host.applyDefaultCamera(),
                              }))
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
  }
}

export function createRunFrame(host: StageHandlersHost) {
  const speakerTickers = Object.values<{
      tick: (nowMs: number) => unknown
      nextDelay: (nowMs?: number) => number
    }>(host.speakerStatusByModelType),
    waterHeaterTickers = Object.values(host.waterHeaterStatusByModelType) as any[],
    genericTickers = Object.values(host.entries) as any[]
  let vacuumActiveCache: {
      options: any
      vacuumList: any
      deviceStates: any
      active: boolean
    } | null = null,
    trackedVacuumCache: {
      options: any
      vacuumList: any
      selectedFloorId: any
      trackingRevision: any
      tracked: boolean
    } | null = null,
    lastStageFrameChecks = -1
  function resolveAnyVacuumActive(vacuumList: any) {
    const options = host.options,
      deviceStates = host.deviceStates
    if (
      vacuumActiveCache &&
      vacuumActiveCache.options === options &&
      vacuumActiveCache.vacuumList === vacuumList &&
      vacuumActiveCache.deviceStates === deviceStates
    )
      return vacuumActiveCache.active
    let isActive = false
    if (vacuumList)
      for (let vacuumIndex = 0; vacuumIndex < vacuumList.length; vacuumIndex++) {
        if (vacuumStatusPresentation(vacuumList[vacuumIndex], deviceStates).active) {
          isActive = true
          break
        }
      }
    vacuumActiveCache = { options, vacuumList, deviceStates, active: isActive }
    return isActive
  }
  function resolveAnyTrackedVacuumOnFloor(vacuumList: any) {
    const options = host.options,
      selectedFloorId = host.selectedFloorId,
      trackingRevision = host.vacuumMotion?.trackingRevision
    if (
      trackedVacuumCache &&
      trackedVacuumCache.options === options &&
      trackedVacuumCache.vacuumList === vacuumList &&
      trackedVacuumCache.selectedFloorId === selectedFloorId &&
      trackedVacuumCache.trackingRevision === trackingRevision
    )
      return trackedVacuumCache.tracked
    let isTracked = false
    if (vacuumList)
      for (let vacuumIndex = 0; vacuumIndex < vacuumList.length; vacuumIndex++) {
        const trackedVacuumItem = vacuumList[vacuumIndex]
        if (host.matchesSelectedFloor(trackedVacuumItem) && host.vacuumMotion.hasTracking(trackedVacuumItem.id)) {
          isTracked = true
          break
        }
      }
    trackedVacuumCache = { options, vacuumList, selectedFloorId, trackingRevision, tracked: isTracked }
    return isTracked
  }
  return function runFrame(frameTimestamp: any) {
    if (host.isControlBusy || document.hidden || host.isCameraMoving || host.startupProgress === 0) return Infinity
    // 分类过渡采样：没有采样会话时返回 null，`stage()` 会直接忽略。
    const categoryFrameStartedAt = host.categoryDiagnostics?.startFrame?.() ?? null
    host.syncPresenceScene()
    const floorTransitionRunning =
      host.mountOptions.floorTransitionActive || host.cameraMotionSnapshot?.owner === 'floor'
    if ((host.mountOptions.recordFloorFrame?.(frameTimestamp, !!floorTransitionRunning), !floorTransitionRunning)) {
      host.rebuildCurtainMotion(),
        host.syncNasOverlay(),
        host.syncCameraOverlay(),
        host.syncEnvironmentLayers(),
        host.syncVacuumMotion(),
        host.speakerRings.tick(frameTimestamp),
        host.carCharging.tick(frameTimestamp),
        host.fanMotion.tick(frameTimestamp),
        host.airerMotion.tick(frameTimestamp),
        host.carPresence.tick(frameTimestamp),
        host.carOpenings.tick(frameTimestamp),
        host.nasStatus.tick(frameTimestamp),
        host.projectorStatus.tick(frameTimestamp)
      for (let tickerIndex = 0; tickerIndex < speakerTickers.length; tickerIndex++)
        speakerTickers[tickerIndex].tick(frameTimestamp)
      for (let tickerIndex = 0; tickerIndex < waterHeaterTickers.length; tickerIndex++)
        waterHeaterTickers[tickerIndex].tick(frameTimestamp)
      for (let tickerIndex = 0; tickerIndex < genericTickers.length; tickerIndex++)
        genericTickers[tickerIndex].tick(frameTimestamp)
      const coverFeedbackChanged = host.coverFeedback.tick(frameTimestamp),
        dreamTiltFeedbackChanged = host.dreamTiltFeedback.tick(frameTimestamp)
      ;(coverFeedbackChanged || dreamTiltFeedbackChanged) &&
        (host.pruneTiltPreviews(),
        host.syncCoverIconStates(),
        host.getFocusedEntry()?.deviceKind === 'cover' && host.updateDevicePanel()),
        host.curtainMotion.update(frameTimestamp)
    }
    host.syncVacuumMap(),
      host.mountOptions.curtainFrame?.({
        key: host.curtainMotion.poseKey(),
        structure: host.curtainMotion.structureKey(),
        floorIds: host.list,
        moving:
          host.startupProgress > 0 && (host.curtainMotion.isMoving() || host.nextCoverFeedbackDelay() <= 1000 / 30),
      })
    host.cameraViews.tick(frameTimestamp)
    const tick = host.presenceWaves.tick(frameTimestamp),
      environmentAnimating = host.environmentScene.tick(frameTimestamp),
      tickDeviceMist = host.deviceMist?.tick(frameTimestamp),
      tickRangehoodAirflow = host.rangehoodAirflow?.tick(frameTimestamp)
    floorTransitionRunning || host.environmentAirflow.tick(frameTimestamp),
      host.mountOptions.setEnvironmentActive?.(host.environmentScene.isActive),
      host.advanceCameraMotion(frameTimestamp)
    const backgroundAnimating = host.sceneBackgroundController.tick(frameTimestamp),
      vacuumMapsAnimating = host.vacuumMaps.tick(frameTimestamp)
    host.idleFocusExitControl.tick(frameTimestamp),
      host.idleRotationControl.tick(frameTimestamp),
      host.idleIconVisibilityControl.tick(frameTimestamp),
      host.vector.expire() && host.syncMarkers()
    const deltaSeconds = host.lastIdleFrameMs ? Math.min(0.1, (frameTimestamp - host.lastIdleFrameMs) / 1000) : 0
    host.lastIdleFrameMs = frameTimestamp
    const lightBindingFrame = host.buildLockMotionInput(),
      lockMotionMoving =
        !floorTransitionRunning &&
        host.lockMotion.tick(frameTimestamp, lightBindingFrame.bindings, lightBindingFrame.states)
    host.mountOptions.setLockMoving?.(lockMotionMoving)
    // 窗扇和门一样是「状态驱动 + 本地补间」：先解出每扇的开合目标，再让动画追上去。
    const windowBindingFrame = host.buildWindowMotionInput()
    !floorTransitionRunning &&
      host.windowMotion.tick(frameTimestamp, windowBindingFrame.bindings, windowBindingFrame.states, {
        scope: windowBindingFrame.scope,
        animateInitial: windowBindingFrame.animateInitial === true,
      })
    const presenceAnimating = !floorTransitionRunning && host.presenceScene.tick(deltaSeconds)
    host.layoutPresenceHitBoxes()
    const vacuumAnimating = !floorTransitionRunning && host.vacuumMotion.tick(deltaSeconds)
    vacuumAnimating && ((host.lastRenderSignature = ''), host.renderMarkerPositions(true))
    const vacuumList = host.options.devices?.vacuums,
      anyVacuumActive = resolveAnyVacuumActive(vacuumList),
      floor = Math.floor(frameTimestamp / 7000)
    anyVacuumActive && floor !== host.lastIdleFloorId && ((host.lastIdleFloorId = floor), host.syncMarkers()),
      host.revealFollowCamera()
    const cameraQuaternion = host.mountOptions.camera.quaternion
    if (cameraQuaternion && (!host.cameraQuaternionKey || !host.scratchQuaternion.equals(cameraQuaternion))) {
      const frameDeltaSeconds =
          Math.min(100, Math.max(1, frameTimestamp - (host.lastQuaternionMs ?? frameTimestamp - 16.7))) / 1000,
        cameraAngularSpeed = host.scratchQuaternion.angleTo(host.mountOptions.camera.quaternion) / frameDeltaSeconds
      host.cameraQuaternionKey &&
        !host.cameraMotionSnapshot &&
        !host.followVacuumId &&
        (host.set.size || host.isPointerHeld || cameraAngularSpeed > 0.035) &&
        (host.idleIconDelayUntilMs = frameTimestamp + 60),
        (host.cameraQuaternionKey = 'tracked')
    }
    host.scratchQuaternion.copy(host.mountOptions.camera.quaternion), (host.lastQuaternionMs = frameTimestamp)
    const isRotatingByPointer =
        host.isIdleIconHidden &&
        !host.cameraMotionSnapshot &&
        !host.followVacuumId &&
        (host.set.size > 0 || host.isPointerHeld),
      shouldHideIconsWhileRotating =
        host.pageBehavior.hideIconsWhileRotating === true &&
        !host.isEditing &&
        !host.isAwaitingFloorViewAdjust &&
        (host.isIdleRotationRunning || isRotatingByPointer || frameTimestamp < host.idleIconDelayUntilMs)
    shouldHideIconsWhileRotating !== host.isIdleIconHidden &&
      ((host.isIdleIconHidden = shouldHideIconsWhileRotating), host.syncStageVisibility())
    const anyTrackedVacuumOnFloor = resolveAnyTrackedVacuumOnFloor(vacuumList)
    host.categoryDiagnostics?.stage?.(categoryFrameStartedAt, !!floorTransitionRunning)
    const followHidden =
        host.isEditing || (!host.followVacuumId && (host.activeModule !== 'vacuum' || !anyTrackedVacuumOnFloor)),
      followDisabled = !host.followVacuumId && !anyTrackedVacuumOnFloor
    host.followToggleButton.hidden !== followHidden && (host.followToggleButton.hidden = followHidden),
      host.toolbarElement.hidden !== followHidden && (host.toolbarElement.hidden = followHidden),
      host.followToggleButton.disabled !== followDisabled && (host.followToggleButton.disabled = followDisabled),
      host.renderMarkerPositions()
    const stageFrameCheckCount = host.sceneBackground?.stats?.frames ?? 0
    stageFrameCheckCount !== lastStageFrameChecks &&
      ((lastStageFrameChecks = stageFrameCheckCount),
      (host.canvasElement.dataset.stageFrameChecks = String(stageFrameCheckCount)))
    let nextFrameDelay = Math.min(
      host.carCharging.nextDelay(),
      host.airerMotion.nextDelay(),
      host.fanMotion.nextDelay(),
      host.carPresence.nextDelay(),
      host.carOpenings.nextDelay(),
      host.speakerRings.nextDelay(),
      lockMotionMoving ? 1000 / 30 : Infinity,
      backgroundAnimating,
      tick ? 1000 / 30 : Infinity,
      host.screenOutlines.nextDelay(),
      presenceAnimating ? 0 : Infinity,
      vacuumAnimating || host.followVacuumId ? 1000 / 30 : Infinity,
      host.isIdleIconHidden ? 60 : Infinity,
      anyVacuumActive ? 7000 - (frameTimestamp % 7000) : Infinity,
      host.cameraMotionSnapshot || environmentAnimating || vacuumMapsAnimating || tickDeviceMist || tickRangehoodAirflow
        ? 0
        : Infinity,
      host.curtainMotion.isMoving() ? 1000 / 30 : Infinity,
      Math.min(host.coverFeedback.nextDelay(frameTimestamp), host.dreamTiltFeedback.nextDelay(frameTimestamp)),
      host.environmentAirflow.nextDelay(),
      host.deviceMist?.nextDelay() ?? Infinity,
      host.rangehoodAirflow?.nextDelay() ?? Infinity,
      host.nasStatus.nextDelay(frameTimestamp),
      host.projectorStatus.nextDelay(frameTimestamp),
      host.cameraViews.nextDelay(frameTimestamp),
      host.idleFocusExitControl.nextDelay(frameTimestamp),
      host.idleRotationControl.nextDelay(frameTimestamp),
      host.idleIconVisibilityControl.nextDelay(frameTimestamp),
      host.vector.nextDelay(frameTimestamp),
    )
    for (let tickerIndex = 0; tickerIndex < speakerTickers.length; tickerIndex++)
      nextFrameDelay = Math.min(nextFrameDelay, speakerTickers[tickerIndex].nextDelay(frameTimestamp))
    for (let tickerIndex = 0; tickerIndex < waterHeaterTickers.length; tickerIndex++)
      nextFrameDelay = Math.min(nextFrameDelay, waterHeaterTickers[tickerIndex].nextDelay(frameTimestamp))
    for (let tickerIndex = 0; tickerIndex < genericTickers.length; tickerIndex++)
      nextFrameDelay = Math.min(nextFrameDelay, genericTickers[tickerIndex].nextDelay(frameTimestamp))
    return nextFrameDelay
  }
}
