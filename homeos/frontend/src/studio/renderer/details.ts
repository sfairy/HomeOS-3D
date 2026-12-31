import { bindRuntimeDialogEscape, showRuntimeDialog } from './popups'
import { registerRuntimeDialogCleanup } from './runtime-dialog-focus'
import type { PanelRenderer } from './renderer-types'
import {
  COVER_CLOSED_POSITION_EPSILON,
  componentDialogTitle,
  createAirerVisual,
  createSwitchVisual,
  entityStateText,
  entityStateOrUnknown,
  unwrappedEntityState,
} from './renderer-primitives'
import {
  bathHeaterModeUsesAirflow,
  climateControlStructureKey,
  climateDeviceLabel as climateDeviceLabelImpl,
  climateIsPoweredOn,
  climateModeLabel,
  climatePowerCommand as climatePowerCommandImpl,
  entityMetadataIsAvailable,
  lightColorRgb,
  lightSupportsColor,
  normalizeClimateCapabilities,
  relatedVacuumBatteryEntity,
  relatedVacuumStatusEntities,
  resolveClimateDeviceType,
  vacuumActionService,
  vacuumBatteryPercent,
  vacuumStatus as vacuumStatusImpl,
  vacuumSupportedActions,
  waterHeaterStatusLabel,
} from '@/studio/shared/device'
import { selectedRelatedEntityIds as selectedRelatedEntityIdsImpl } from '../shared/related-entities'
import { domElement } from '@/studio/shared/util/dom'
import {
  ClimateVisualSyncPayload,
  ComponentControllerElement,
  ComponentDialogElement,
  ComponentPayload,
  EntityStateControlElement,
} from './renderer-types'
import {
  airerPositionCalibration as airerPositionCalibrationImpl,
  airerVisualDrop,
  coverComponentIsAirer,
  coverMotorIsReversedForComponent,
  coverPresentationState as coverPresentationStateImpl,
  dreamCurtainStatusFromRetraction,
  dreamCurtainStatusText,
  dreamCurtainToggleService,
  physicalCoverState as physicalCoverStateImpl,
  relatedAirerCurrentPositionSensor,
  relatedAirerLightEntity,
  relatedAirerMotorActionEntities,
  relatedAirerMotorSpeedSensor,
  relatedAirerPositionNumberEntity,
  relatedDeviceDomainEntity,
  relatedDeviceEntity,
} from './controls/cover-runtime'
import { paintCoverSlats } from '@/studio/runtime/devices/cover/cover-position-controls'
import { applyXiaomiDeviceProfile } from '../platform/entity-role-profiles'
import { formatLineChartValue } from '@/studio/renderer/controls/line-chart-runtime'
import { renderLineChartDetails } from '@/studio/renderer/registry/line-chart-details'
import {
  formatPresenceDuration,
  presenceHistoryBuckets,
  presenceMotionEventConfig as presenceMotionEventConfigImpl,
  presenceSensorPresentation,
  presenceSensorStateClassNames,
  presenceStateTimestamp,
  renderRegisteredComponent,
} from './registry/index'
import { createUiIcon } from '../shared/ui'
import {
  createPresenceFloorElement,
  createPresencePersonElement,
  createPresenceSpaceElement,
} from './registry/contracts'
import {
  AIR_QUALITY_ACCENTS,
  resolveAirQualityDisplay,
  resolveAirQualityGaugeProgress,
} from '../shared/air-purifier-quality'
import { popupPlacement as popupPlacementImpl } from '../bridge/presets'
import { attachPopupLayoutDrag, type PopupLayoutDragMetrics } from './popup-drag'

const PRESENCE_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
const PRESENCE_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

export function showAirPurifierDetails(
  this: PanelRenderer,
  airPurifierComponent: any,
  { preview: isAirPurifierPreview = false, title: airPurifierTitle = '' } = {},
) {
  const airPurifierEntityId = airPurifierComponent.bindings?.entity?.entityId
  if (!airPurifierEntityId) throw new Error('该控件没有关联实体。')
  this.closeRuntimeDialog()
  const airPurifierDeviceProfile = this.deviceProfile(airPurifierEntityId),
    relatedEntityIds = selectedRelatedEntityIdsImpl(airPurifierComponent)
  let airPurifierStateSnapshot = entityStateOrUnknown(this.states, airPurifierEntityId)
  const airPurifierDialog = document.createElement('dialog')
  airPurifierDialog.className = 'hb-entity-details-dialog air-purifier-details capability-details'
  const airPurifierDialogCard = domElement(document, 'div', 'hb-entity-details-card')
  const airPurifierDialogHeading = domElement(document, 'div', 'hb-entity-details-heading')
  const airPurifierDialogTitleBox = document.createElement('div'),
    airPurifierDialogTitle = document.createElement('strong')
  airPurifierDialogTitle.id = 'hb-air-purifier-details-title'
  airPurifierDialogTitle.textContent =
    airPurifierTitle ||
    componentDialogTitle(airPurifierComponent, airPurifierStateSnapshot.attributes?.friendly_name || '空气净化器')
  airPurifierDialog.setAttribute('aria-labelledby', airPurifierDialogTitle.id)
  const airPurifierDialogStatus = document.createElement('span')
  airPurifierDialogTitleBox.append(airPurifierDialogTitle, airPurifierDialogStatus)
  const airPurifierPowerButton = document.createElement('button')
  airPurifierPowerButton.type = 'button'
  airPurifierPowerButton.className = 'hb-air-purifier-visual'
  airPurifierPowerButton.inert = isAirPurifierPreview
  airPurifierPowerButton.setAttribute('aria-label', '切换空气净化器电源')
  const airPurifierAuraIcon = domElement(document, 'i', 'hb-air-purifier-visual-aura')
  const airPurifierAirflowIcon = domElement(document, 'span', 'hb-air-purifier-visual-airflow')
  for (let purifierAirflowUnitIndex = 0; purifierAirflowUnitIndex < 4; purifierAirflowUnitIndex += 1)
    airPurifierAirflowIcon.append(document.createElement('i'))
  const airPurifierBodyIcon = domElement(document, 'span', 'hb-air-purifier-visual-body')
  const airPurifierTopIcon = domElement(document, 'i', 'hb-air-purifier-visual-top')
  const airPurifierVentIcon = domElement(document, 'i', 'hb-air-purifier-visual-vent')
  const airPurifierDisplayIcon = domElement(document, 'span', 'hb-air-purifier-visual-display')
  const airPurifierDisplayLabel = document.createElement('strong')
  airPurifierDisplayIcon.append(airPurifierDisplayLabel)
  airPurifierBodyIcon.append(airPurifierTopIcon, airPurifierVentIcon, airPurifierDisplayIcon)
  airPurifierPowerButton.append(airPurifierAuraIcon, airPurifierAirflowIcon, airPurifierBodyIcon)
  const airPurifierDialogCloseButton = document.createElement('button')
  airPurifierDialogCloseButton.type = 'button'
  airPurifierDialogCloseButton.textContent = '×'
  airPurifierDialogCloseButton.setAttribute('aria-label', '关闭弹窗')
  airPurifierDialogHeading.append(airPurifierDialogTitleBox, airPurifierPowerButton, airPurifierDialogCloseButton)
  const airPurifierLayoutBox = domElement(document, 'div', 'hb-air-purifier-layout')
  const airPurifierSummarySection = domElement(document, 'section', 'hb-air-purifier-summary')
  const airPurifierGaugeWrapElement = domElement(document, 'div', 'hb-air-purifier-gauge-wrap')
  const airPurifierGaugeBox = domElement(document, 'div', 'hb-air-purifier-gauge is-quality')
  const airPurifierGaugeOrbitIcon = domElement(document, 'i', 'hb-air-purifier-gauge-orbit')
  const airPurifierArcStartIcon = domElement(document, 'i', 'hb-air-purifier-arc-cap start')
  const airPurifierArcEndIcon = domElement(document, 'i', 'hb-air-purifier-arc-cap end')
  const airPurifierGaugeContentElement = domElement(document, 'div', 'hb-air-purifier-gauge-content')
  const airPurifierQualityCaption = domElement(document, 'small', null, '室内空气质量')
  const airPurifierQualityValueElement = document.createElement('strong'),
    airPurifierQualityNumberElement = document.createElement('span'),
    airPurifierQualityUnitElement = document.createElement('small')
  airPurifierQualityUnitElement.textContent = ''
  const airPurifierDeviceStatus = document.createElement('span')
  airPurifierDeviceStatus.textContent = '设备状态 --'
  airPurifierQualityValueElement.append(airPurifierQualityNumberElement, airPurifierQualityUnitElement)
  airPurifierGaugeContentElement.append(
    airPurifierQualityCaption,
    airPurifierQualityValueElement,
    airPurifierDeviceStatus,
  )
  airPurifierGaugeBox.append(airPurifierArcStartIcon, airPurifierArcEndIcon, airPurifierGaugeContentElement)
  airPurifierGaugeWrapElement.append(airPurifierGaugeOrbitIcon, airPurifierGaugeBox)
  const airPurifierSecondaryMetricsElement = document.createElement('div')
  airPurifierSecondaryMetricsElement.className = 'hb-air-purifier-secondary-metrics'
  airPurifierSummarySection.append(airPurifierGaugeWrapElement, airPurifierSecondaryMetricsElement)
  const capabilityDetailsControls2 = this.createCapabilityDetailsControls(
      airPurifierEntityId,
      airPurifierStateSnapshot,
      {
        interactive: !isAirPurifierPreview,
        variant: 'air-purifier',
      },
    ),
    airPurifierControlsSection = document.createElement('section')
  airPurifierControlsSection.className = 'hb-air-purifier-controls-pane'
  airPurifierControlsSection.append(capabilityDetailsControls2)
  airPurifierLayoutBox.append(airPurifierSummarySection, airPurifierControlsSection)
  airPurifierDialogCard.append(airPurifierDialogHeading, airPurifierLayoutBox)
  airPurifierDialog.append(airPurifierDialogCard)
  const airPurifierMetricGroups = [
      {
        key: 'pm25',
        label: 'PM2.5',
        roles: ['pm25'],
      },
      {
        key: 'pm10',
        label: 'PM10',
        roles: ['pm10'],
      },
      {
        key: 'hcho',
        label: '甲醛',
        roles: ['hcho'],
      },
      {
        key: 'filter',
        label: '滤芯寿命',
        roles: ['filterLife', 'filterLeftTime'],
      },
      {
        key: 'temperature',
        label: '温度',
        roles: ['temperature'],
      },
      {
        key: 'humidity',
        label: '湿度',
        roles: ['humidity'],
      },
    ]
      .map((metricGroupSource) => ({
        ...metricGroupSource,
        candidates: metricGroupSource.roles
          .map((metricRoleName) => ({
            role: metricRoleName,
            id: airPurifierDeviceProfile?.roles?.[metricRoleName],
          }))
          .filter(
            ({ id: matchedEntityId }, candidateIndex, candidateList) =>
              matchedEntityId &&
              candidateList.findIndex((candidateEntry) => candidateEntry.id === matchedEntityId) === candidateIndex,
          )
          .map((candidateSource) => ({
            ...candidateSource,
            item: this.entityMetadata.get(candidateSource.id),
          }))
          .filter(
            ({ item: metricSensorMetadata }) =>
              metricSensorMetadata?.domain === 'sensor' && entityMetadataIsAvailable(metricSensorMetadata),
          ),
      }))
      .filter(({ candidates: groupCandidates }) => groupCandidates.length),
    isMetricValueValid = (metricStateArg: any) => {
      const numericMetricValue = Number(metricStateArg?.state)
      return ['unknown', 'unavailable'].includes(String(metricStateArg?.state || '').toLowerCase()) ||
        !Number.isFinite(numericMetricValue)
        ? null
        : numericMetricValue
    },
    lookupEntityState = (stateLookupEntity: any) => unwrappedEntityState(this.states, stateLookupEntity?.id),
    resolveSelectedCandidate = (metricGroupItem: any) =>
      metricGroupItem.candidates.find(
        (candidateItem: any) => isMetricValueValid(lookupEntityState(candidateItem)) != null,
      ) ||
      metricGroupItem.candidates[0] ||
      null,
    visibleMetricRows = Array.from(
      {
        length: 3,
      },
      () => {
        const secondaryMetricRow = domElement(document, 'div', 'hb-air-purifier-secondary-metric')
        const secondaryMetricLabel = document.createElement('small'),
          secondaryMetricValueElement = document.createElement('strong')
        return (
          secondaryMetricRow.append(secondaryMetricLabel, secondaryMetricValueElement),
          airPurifierSecondaryMetricsElement.append(secondaryMetricRow),
          {
            item: secondaryMetricRow,
            label: secondaryMetricLabel,
            value: secondaryMetricValueElement,
          }
        )
      },
    )
  airPurifierSecondaryMetricsElement.hidden = true
  const unitSuffixLabels = {
      pm25: 'μg/m³',
      pm10: 'μg/m³',
      hcho: 'mg/m³',
      filterLife: '%',
      filterLeftTime: 'h',
      temperature: '°C',
      humidity: '%',
    },
    formatMetricValue = (metricStateValue: any, metricKey: any) => {
      if (['unknown', 'unavailable'].includes(String(metricStateValue?.state || '').toLowerCase())) return '--'
      const unitSuffixAliases = {
          hours: '小时',
          hour: '小时',
          days: '天',
          day: '天',
        },
        unitSuffix = metricStateValue?.attributes?.unit_of_measurement || (unitSuffixLabels as any)[metricKey] || '',
        displayUnit = (unitSuffixAliases as any)[String(unitSuffix).toLowerCase()] || unitSuffix
      return '' + (metricStateValue?.state ?? '--') + (displayUnit ? ' ' + displayUnit : '')
    },
    stateHandlerByEntityId = new Map(),
    registerEntityStateHandler = (registeredStateEntityId: any, handlerCallback: any) => {
      registeredStateEntityId &&
        (stateHandlerByEntityId.has(registeredStateEntityId) || stateHandlerByEntityId.set(registeredStateEntityId, []),
        stateHandlerByEntityId.get(registeredStateEntityId).push(handlerCallback))
    },
    flatMap = airPurifierMetricGroups.flatMap((metricGroupEntry) =>
      metricGroupEntry.candidates.map((candidateRef) => candidateRef.id),
    ),
    airQualityIndexEntityId = airPurifierDeviceProfile?.roles?.airQuality || '',
    waterHeaterExtensionControls =
      relatedEntityIds !== null
        ? this.createWaterHeaterExtensionControls(airPurifierEntityId, {
            component: airPurifierComponent,
            interactive: !isAirPurifierPreview,
            excludedEntityIds: [...flatMap, ...(airQualityIndexEntityId ? [airQualityIndexEntityId] : [])],
          })
        : null
  if (waterHeaterExtensionControls) {
    airPurifierDialogCard.append(waterHeaterExtensionControls)
    airPurifierDialog.classList.add('has-related-extensions')
    for (const [handlerKey, handlerValue] of waterHeaterExtensionControls.stateHandlers || [])
      stateHandlerByEntityId.set(handlerKey, handlerValue)
  }
  let airQualityState = airQualityIndexEntityId ? unwrappedEntityState(this.states, airQualityIndexEntityId) : null
  const particulateMetricGroup = airPurifierMetricGroups.find(
      (particulateGroupItem) => particulateGroupItem.key === 'pm25',
    ),
    refreshParticulate = () => {
      const particulateSelectedCandidate = particulateMetricGroup
          ? resolveSelectedCandidate(particulateMetricGroup)
          : null,
        particulateValue = isMetricValueValid(lookupEntityState(particulateSelectedCandidate)),
        { text: qualityDisplayValue, level: qualityLevel } = resolveAirQualityDisplay({
          airQualityText: airQualityState?.state,
          pm25Value: particulateValue,
        })
      airPurifierQualityNumberElement.textContent = qualityDisplayValue || '--'
      airPurifierQualityUnitElement.textContent = ''
      airPurifierGaugeBox.style.setProperty(
        '--hb-air-purifier-progress',
        resolveAirQualityGaugeProgress(qualityLevel, particulateValue) + '%',
      )
      airPurifierGaugeBox.classList.toggle('is-warning', qualityLevel === 'warning')
      airPurifierGaugeBox.classList.toggle('is-poor', qualityLevel === 'poor')
      const { accent: accentColor, soft: accentSoftColor } = AIR_QUALITY_ACCENTS[qualityLevel]
      airPurifierDialog.style.setProperty('--hb-air-purifier-accent', accentColor)
      airPurifierDialog.style.setProperty('--hb-air-purifier-accent-soft', accentSoftColor)
    },
    syncAirQualityState = (airQualityStateArg: any) => {
      airQualityState = airQualityStateArg
      refreshParticulate()
    },
    syncAirPurifierState = (nextAirPurifierState: any) => {
      airPurifierStateSnapshot = nextAirPurifierState || airPurifierStateSnapshot
      const lowerCase3 = String(airPurifierStateSnapshot?.state || '').toLowerCase(),
        isPurifierUnavailable = ['unknown', 'unavailable'].includes(lowerCase3),
        isAirPurifierOn = !isPurifierUnavailable && lowerCase3 !== 'off'
      airPurifierDisplayLabel.textContent = isAirPurifierOn ? 'ON' : 'OFF'
      airPurifierDialogStatus.textContent = isPurifierUnavailable ? '当前不可用' : isAirPurifierOn ? '已开启' : '已关闭'
      airPurifierDeviceStatus.textContent = isPurifierUnavailable ? '设备不可用' : isAirPurifierOn ? '净化中' : '已关闭'
      airPurifierDialogStatus.classList.toggle('is-on', isAirPurifierOn)
      airPurifierPowerButton.classList.toggle('is-on', isAirPurifierOn)
      airPurifierPowerButton.classList.toggle('is-unavailable', isPurifierUnavailable)
      airPurifierGaugeBox.classList.toggle('is-running', isAirPurifierOn)
      airPurifierGaugeOrbitIcon.classList.toggle('is-running', isAirPurifierOn)
      airPurifierPowerButton.setAttribute('aria-pressed', String(isAirPurifierOn))
      capabilityDetailsControls2.syncCapabilityState?.(airPurifierStateSnapshot)
    },
    refreshQualityGauge = () => {
      const metricGroup = airPurifierMetricGroups
        .map((metricCandidate) => ({
          metric: metricCandidate,
          selected: resolveSelectedCandidate(metricCandidate),
        }))
        .filter(
          ({ selected: selectedMetricCandidate }) =>
            isMetricValueValid(lookupEntityState(selectedMetricCandidate)) != null,
        )
        .slice(0, visibleMetricRows.length)
      visibleMetricRows.forEach((metricRow, metricRowIndex) => {
        const metricEntry = metricGroup[metricRowIndex]
        if (
          ((metricRow.item.hidden = !metricEntry),
          (metricRow.item.className =
            'hb-air-purifier-secondary-metric' +
            (metricEntry ? ' hb-air-purifier-secondary-metric--' + metricEntry.metric.key : '')),
          !metricEntry)
        ) {
          ;(metricRow.label.textContent = ''), (metricRow.value.textContent = '')
          return
        }
        const metricLabelKey = metricEntry.selected?.role || metricEntry.metric.key
        ;(metricRow.label.textContent =
          metricEntry.metric.key === 'filter' && metricLabelKey === 'filterLeftTime'
            ? '滤芯剩余时间'
            : metricEntry.metric.label),
          (metricRow.value.textContent = formatMetricValue(lookupEntityState(metricEntry.selected), metricLabelKey))
      })
      airPurifierSecondaryMetricsElement.hidden = metricGroup.length === 0
    }
  syncAirPurifierState(airPurifierStateSnapshot)
  registerEntityStateHandler(airPurifierEntityId, syncAirPurifierState)
  for (const metricGroup of airPurifierMetricGroups) {
    const syncMetricGroup = () => {
      refreshQualityGauge()
      metricGroup.key === 'pm25' && refreshParticulate()
    }
    syncMetricGroup()
    for (const metricCandidateRef of metricGroup.candidates)
      registerEntityStateHandler(metricCandidateRef.id, syncMetricGroup)
  }
  syncAirQualityState(airQualityState)
  registerEntityStateHandler(airQualityIndexEntityId, syncAirQualityState)
  airPurifierPowerButton.addEventListener('click', () =>
    (capabilityDetailsControls2 as HTMLElement).querySelector<HTMLElement>('.hb-capability-power')?.click(),
  )
  const airPurifierDialogOverlay = document.createElement('div')
  airPurifierDialogOverlay.className =
    'hb-renderer-runtime-dialog-layer' + (this.options.editable ? '' : ' hb-runtime-no-select')
  airPurifierDialogOverlay.tabIndex = -1
  airPurifierDialogOverlay.dataset.runtimeDialogTheme = this.runtimeDialogTheme()
  airPurifierDialogOverlay.append(airPurifierDialog)
  this.container.append(airPurifierDialogOverlay)
  this.detailsDialog = airPurifierDialog
  this.detailsStateSync = {
    dialog: airPurifierDialog,
    handlers: stateHandlerByEntityId,
  }
  this.registerRuntimeDialogScale(
    airPurifierDialogOverlay,
    airPurifierDialog,
    920,
    waterHeaterExtensionControls ? 620 : 540,
  )
  airPurifierDialogCloseButton.addEventListener('click', () => airPurifierDialog.close())
  this.bindRuntimeDialogOutsideDismiss(airPurifierDialogOverlay, airPurifierDialog, airPurifierDialogCard)
  bindRuntimeDialogEscape(airPurifierDialog, () => airPurifierDialog.close())
  airPurifierDialog.addEventListener(
    'close',
    () => {
      capabilityDetailsControls2.cleanupCapabilityDetails?.(),
        this.clearRuntimeDialogScale(airPurifierDialog),
        this.detailsDialog === airPurifierDialog && (this.detailsDialog = null),
        this.detailsStateSync?.dialog === airPurifierDialog && (this.detailsStateSync = null),
        airPurifierDialogOverlay.remove()
    },
    {
      once: true,
    },
  )
  showRuntimeDialog(airPurifierDialog)
}

export function showEntityDetails(
  this: PanelRenderer,
  entityDetailsComponent: any,
  { preview: isEntityDetailsPreview = false } = {},
) {
  const detailEntityId = entityDetailsComponent.bindings?.entity?.entityId
  if (!detailEntityId) throw new Error('该控件没有关联实体。')
  if (entityDetailsComponent.type === 'weather' && entityDetailsComponent.properties?.forecastEnabled === true) {
    this.showWeatherForecast(entityDetailsComponent, { preview: isEntityDetailsPreview })
    return
  }
  const detailEntityIdText = String(detailEntityId),
    detailDeviceProfile = this.deviceProfile(detailEntityIdText)
  entityDetailsComponent = applyXiaomiDeviceProfile(entityDetailsComponent, detailDeviceProfile)
  const isEntityDetailsPreviewEntityDomain = detailEntityIdText.split('.', 1)[0],
    isCatalogRetry =
      entityDetailsComponent.properties?.deviceType === 'electric-bed' ||
      detailDeviceProfile?.deviceType === 'electric-bed'
  if (!this.entityCatalogReady) {
    this.deferEntityDetailsUntilReady(
      {
        ...entityDetailsComponent,
        properties: {
          ...(entityDetailsComponent.properties || {}),
          __catalogRetry: true,
        },
      },
      isEntityDetailsPreview,
      isCatalogRetry ? 'electric-bed-catalog' : 'catalog',
    )
    isCatalogRetry &&
      this.showElectricBedLoadingDetails(entityDetailsComponent, {
        preview: isEntityDetailsPreview,
      })
    return
  }
  if (
    !detailDeviceProfile &&
    isEntityDetailsPreviewEntityDomain === 'number' &&
    !entityDetailsComponent.properties?.__catalogRetry
  ) {
    this.deferEntityDetailsUntilReady(
      {
        ...entityDetailsComponent,
        properties: {
          ...(entityDetailsComponent.properties || {}),
          __catalogRetry: true,
        },
      },
      isEntityDetailsPreview,
      isCatalogRetry ? 'electric-bed-catalog' : 'catalog',
    )
    isCatalogRetry &&
      this.showElectricBedLoadingDetails(entityDetailsComponent, {
        preview: isEntityDetailsPreview,
      })
    return
  }
  if (isEntityDetailsPreviewEntityDomain === 'water_heater' && !this.waterHeaterDetailsReady(detailEntityIdText)) {
    this.deferEntityDetailsUntilReady(entityDetailsComponent, isEntityDetailsPreview)
    return
  }
  if ((this.cancelPendingEntityDetails(), entityDetailsComponent.type === 'presence-sensor')) {
    this.showPresenceDetails(entityDetailsComponent, {
      preview: isEntityDetailsPreview,
    })
    return
  }
  if (detailDeviceProfile?.deviceType === 'electric-bed') {
    this.showElectricBedDetails(entityDetailsComponent, {
      preview: isEntityDetailsPreview,
    })
    return
  }
  detailDeviceProfile?.deviceType === 'air-purifier' &&
    isEntityDetailsPreviewEntityDomain === 'fan' &&
    ['icon-button', 'device-button', 'icon-button-effect'].includes(entityDetailsComponent.type) &&
    (entityDetailsComponent = {
      ...entityDetailsComponent,
      type: 'air-purifier',
      properties: {
        ...(entityDetailsComponent.properties || {}),
        deviceType: 'air-purifier',
      },
    })
  const coveredDomainSet = new Set([
    'line-chart',
    'media-player',
    'air-purifier',
    'air-conditioner',
    'water-heater',
    'vacuum-control',
    'electric-bed',
  ]).has(entityDetailsComponent.type)
  if (
    entityDetailsComponent.type === 'media-player' ||
    (!coveredDomainSet && isEntityDetailsPreviewEntityDomain === 'media_player')
  ) {
    this.showMediaPlayerDetails(entityDetailsComponent, {
      preview: isEntityDetailsPreview,
    })
    return
  }
  if (entityDetailsComponent.type === 'air-purifier') {
    this.showAirPurifierDetails(entityDetailsComponent, {
      preview: isEntityDetailsPreview,
    })
    return
  }
  if (
    (['air-conditioner', 'bath-heater'].includes(detailDeviceProfile?.deviceType!) &&
      ['climate', 'fan'].includes(isEntityDetailsPreviewEntityDomain) &&
      !coveredDomainSet &&
      entityDetailsComponent.type !== 'air-conditioner' &&
      (entityDetailsComponent = {
        ...entityDetailsComponent,
        type: 'air-conditioner',
      }),
    entityDetailsComponent.type === 'vacuum-control' || (!coveredDomainSet && detailEntityIdText.startsWith('vacuum.')))
  ) {
    this.showVacuumDetails(entityDetailsComponent, {
      preview: isEntityDetailsPreview,
    })
    return
  }
  const detailEntityState = this.states.get(detailEntityIdText),
    entityStateValue = detailEntityState?.newState || detailEntityState,
    entityAttributes = entityStateValue?.attributes || {},
    isLineChart = entityDetailsComponent.type === 'line-chart',
    isCoverEntity = !isLineChart && isEntityDetailsPreviewEntityDomain === 'cover',
    declaredCoverKind = ['standard', 'dream', 'airer'].includes(entityDetailsComponent.properties?.coverKind)
      ? entityDetailsComponent.properties.coverKind
      : 'auto',
    isAirerEntity =
      isCoverEntity &&
      coverComponentIsAirer(
        entityDetailsComponent,
        detailEntityIdText,
        entityStateValue,
        this.entityMetadata,
        this.deviceMetadata,
      ),
    supportedFeatures = Number(entityAttributes.supported_features || 0),
    deviceNameHaystack =
      detailEntityIdText +
      ' ' +
      (entityAttributes.friendly_name || '') +
      ' ' +
      (entityDetailsComponent.properties?.label || ''),
    finite8 = Number.isFinite(Number(entityAttributes.current_tilt_position)) || !!(supportedFeatures & 240),
    nameLooksDreamCurtain = /梦幻|竖帘|垂直帘|百叶|(^|[._-])novo([._-]|$)/i.test(deviceNameHaystack),
    isEntityDetailsPreviewIsDreamCover =
      isCoverEntity &&
      !isAirerEntity &&
      (declaredCoverKind === 'dream' || (declaredCoverKind === 'auto' && (finite8 || nameLooksDreamCurtain))),
    hasTiltPosition = isEntityDetailsPreviewIsDreamCover && finite8,
    airerLightEntityId =
      (isAirerEntity ? relatedAirerLightEntity(this.entityMetadata, detailEntityIdText) : null)?.entityId || '',
    airerLightState = airerLightEntityId ? this.states.get(airerLightEntityId) : null
  let airerLightStateValue = airerLightState?.newState || airerLightState || null
  const positionCommandEntityId =
      (isAirerEntity ? relatedAirerPositionNumberEntity(this.entityMetadata, detailEntityIdText) : null)?.entityId ||
      '',
    positionCommandState = this.states.get(positionCommandEntityId),
    positionCommandStateValue = positionCommandState?.newState || positionCommandState || null,
    positionEntityId =
      (isAirerEntity ? relatedAirerCurrentPositionSensor(this.entityMetadata, detailEntityIdText) : null)?.entityId ||
      '',
    motorEntityId =
      (isAirerEntity ? relatedAirerMotorSpeedSensor(this.entityMetadata, detailEntityIdText) : null)?.entityId || '',
    motorState = this.states.get(motorEntityId),
    motorStateValue = motorState?.newState || motorState || null,
    motorActionEntities = isAirerEntity ? relatedAirerMotorActionEntities(this.entityMetadata, detailEntityIdText) : {},
    motorActionEntityIds = Object.fromEntries(
      Object.entries(motorActionEntities).map(([motorActionKey, motorActionEntityValue]) => [
        motorActionKey,
        motorActionEntityValue?.entityId || '',
      ]),
    ),
    positionState = this.states.get(positionEntityId || positionCommandEntityId),
    positionStateValue = positionState?.newState || positionState || null,
    isOpenDirection =
      isCoverEntity &&
      coverMotorIsReversedForComponent(entityDetailsComponent, this.entityMetadata, this.states, detailEntityIdText),
    openServiceName = isOpenDirection ? 'open_cover' : 'close_cover',
    closeServiceName = isOpenDirection ? 'close_cover' : 'open_cover',
    declaredCoverDirection = ['left', 'right'].includes(entityDetailsComponent.properties?.coverDirection)
      ? entityDetailsComponent.properties.coverDirection
      : 'split',
    isButtonEntity = !isLineChart && isEntityDetailsPreviewEntityDomain === 'button',
    isSwitchEntity =
      !isLineChart && (isButtonEntity || ['switch', 'input_boolean'].includes(isEntityDetailsPreviewEntityDomain)),
    isLightEntity = entityDetailsComponent.type === 'icon-button' && isEntityDetailsPreviewEntityDomain === 'light',
    isClimateEntity =
      !isLineChart &&
      (entityDetailsComponent.type === 'air-conditioner' ||
        entityDetailsComponent.type === 'water-heater' ||
        ['climate', 'water_heater'].includes(isEntityDetailsPreviewEntityDomain)),
    climateDeviceType = isClimateEntity
      ? isEntityDetailsPreviewEntityDomain === 'water_heater' || entityDetailsComponent.type === 'water-heater'
        ? 'water-heater'
        : resolveClimateDeviceType(entityDetailsComponent, entityStateValue, detailEntityIdText)
      : 'air-conditioner',
    climateDeviceLabel = climateDeviceLabelImpl(climateDeviceType),
    replace = componentDialogTitle(
      entityDetailsComponent,
      String(entityAttributes.friendly_name || '').trim() || climateDeviceLabel,
    ).replace(/(浴霸)(?:\s+浴霸)+$/i, '$1'),
    dialogTitle = componentDialogTitle(
      entityDetailsComponent,
      String(entityAttributes.friendly_name || '').trim() || (isButtonEntity ? '按钮' : '开关'),
    ),
    isToggleable = isLightEntity || isClimateEntity || isSwitchEntity
  this.closeRuntimeDialog()
  const resolveEntityStateLabel = (stateValueText: any, stateAttributes = entityAttributes) =>
      isButtonEntity
        ? false
        : isLightEntity || isSwitchEntity
          ? stateValueText === 'on'
          : climateIsPoweredOn(
              {
                state: stateValueText,
                attributes: stateAttributes,
              },
              climateDeviceType,
            ),
    entityDetailsDialog = document.createElement('dialog')
  entityDetailsDialog.className = 'hb-entity-details-dialog'
  entityDetailsDialog.tabIndex = -1
  entityDetailsDialog.classList.toggle('line-chart-details', isLineChart)
  entityDetailsDialog.classList.toggle('light-details', isLightEntity)
  entityDetailsDialog.classList.toggle('cover-details', isCoverEntity)
  entityDetailsDialog.classList.toggle('dream-cover-details', isEntityDetailsPreviewIsDreamCover)
  entityDetailsDialog.classList.toggle('airer-cover-details', isAirerEntity)
  entityDetailsDialog.classList.toggle('climate-details', isClimateEntity)
  entityDetailsDialog.classList.toggle('bath-heater-details', climateDeviceType === 'bath-heater')
  entityDetailsDialog.classList.toggle('water-heater-details', climateDeviceType === 'water-heater')
  entityDetailsDialog.classList.toggle('switch-details', isSwitchEntity)
  entityDetailsDialog.classList.toggle('momentary-button-details', isButtonEntity)
  const entityDetailsCard = domElement(document, 'div', 'hb-entity-details-card')
  const entityDetailsHeading = domElement(document, 'div', 'hb-entity-details-heading')
  const entityDetailsHeadingRow = document.createElement('div'),
    entityDetailsTitle = document.createElement('strong')
  entityDetailsTitle.id = 'hb-entity-details-dialog-title'
  entityDetailsDialog.setAttribute('aria-labelledby', 'hb-entity-details-dialog-title')
  entityDetailsTitle.textContent = isLightEntity
    ? componentDialogTitle(entityDetailsComponent, '灯光')
    : isCoverEntity
      ? componentDialogTitle(entityDetailsComponent, isAirerEntity ? '晾衣机' : '窗帘')
      : isClimateEntity
        ? replace
        : isSwitchEntity
          ? dialogTitle
          : componentDialogTitle(entityDetailsComponent, '设备详情')
  entityDetailsHeadingRow.append(entityDetailsTitle)
  let entityStateLabelElement: any = null,
    coverStateLabelElement: any = null,
    isEntityDetailsPreviewEntityStateText = String(entityStateValue?.state || ''),
    climateStateLabelElement: any = null,
    buttonStateLabelElement: any = null,
    lineChartStateLabelElement: any = null
  if (isLightEntity) {
    const switchStateLabel = document.createElement('span')
    switchStateLabel.textContent = entityStateValue?.state === 'on' ? '已开启' : '已关闭'
    switchStateLabel.classList.toggle('is-on', entityStateValue?.state === 'on')
    entityStateLabelElement = switchStateLabel
    entityDetailsHeadingRow.append(switchStateLabel)
  } else {
    if (isCoverEntity) {
      const coverStateLabel = document.createElement('span'),
        physicalCoverState = physicalCoverStateImpl(entityStateValue?.state, isOpenDirection),
        coverPositionPercent = Number(entityAttributes[hasTiltPosition ? 'current_tilt_position' : 'current_position']),
        coverStateLabels = {
          open: '已打开',
          closed: '已关闭',
          opening: '正在打开',
          closing: '正在关闭',
        }
      coverStateLabel.textContent = isAirerEntity
        ? entityStateText(physicalCoverState) || physicalCoverState || '状态未知'
        : isEntityDetailsPreviewIsDreamCover
          ? dreamCurtainStatusText(entityStateValue?.state, coverPositionPercent, isOpenDirection)
          : (coverStateLabels as any)[physicalCoverState] || physicalCoverState || '状态未知'
      coverStateLabel.classList.toggle('is-on', physicalCoverState === 'open' || physicalCoverState === 'opening')
      coverStateLabelElement = coverStateLabel
      entityDetailsHeadingRow.append(coverStateLabel)
    } else {
      if (isClimateEntity || isSwitchEntity) {
        const toggleStateLabel = document.createElement('span'),
          toggleStateValue = resolveEntityStateLabel(entityStateValue?.state)
        toggleStateLabel.textContent = isButtonEntity
          ? ['unknown', 'unavailable'].includes(entityStateValue?.state)
            ? '当前不可用'
            : '按下执行'
          : climateDeviceType === 'water-heater'
            ? waterHeaterStatusLabel(entityStateValue)
            : ['unknown', 'unavailable'].includes(entityStateValue?.state)
              ? '当前不可用'
              : toggleStateValue
                ? '已开启'
                : '已关闭'
        toggleStateLabel.classList.toggle('is-on', toggleStateValue)
        isClimateEntity ? (climateStateLabelElement = toggleStateLabel) : (buttonStateLabelElement = toggleStateLabel)
        entityDetailsHeadingRow.append(toggleStateLabel)
      } else {
        if (entityDetailsComponent.type === 'line-chart') {
          const lineChartStateLabel = document.createElement('span')
          lineChartStateLabel.textContent =
            entityStateValue?.state == null || ['unknown', 'unavailable'].includes(entityStateValue.state)
              ? '暂无数据'
              : '实时数据'
          lineChartStateLabelElement = lineChartStateLabel
          entityDetailsHeadingRow.append(lineChartStateLabel)
        }
      }
    }
  }
  const entityDetailsCloseButton = document.createElement('button')
  entityDetailsCloseButton.type = 'button'
  entityDetailsCloseButton.setAttribute('aria-label', '关闭实体详情')
  entityDetailsCloseButton.textContent = '×'
  entityDetailsHeading.append(entityDetailsHeadingRow, entityDetailsCloseButton)
  let currentEntityState = entityStateValue,
    coverVisualControllerElement: ComponentControllerElement | null = null,
    stateController: any = null,
    lightVisualButton: any = null,
    lightVisualSync: any = null,
    coverVisualButton: any = null,
    coverVisualSync: any = null,
    airerLightSync: any = null,
    curtainPosition = 0
  const airerPositionCalibration = airerPositionCalibrationImpl(
    this.entityMetadata,
    this.deviceMetadata,
    detailEntityIdText,
  )
  let isEntityPending = false,
    climateVisualButton: any = null,
    climateVisualSync: any = null,
    switchVisualButton: any = null,
    toggleController: any = null,
    isEntityDetailsPreviewToggleHandler: any = null,
    isTogglePending = false,
    toggleResetTimerId: any = null,
    toggleResetResolve: any = null,
    climateLoadingObserver: MutationObserver | null = null,
    climateLoadingTimeoutId: any = null,
    toggleStatusText = 'idle',
    bathHeaterLightEntityId = '',
    bathLightControl: any = null,
    waterHeaterExtensionControl: any = null,
    registeredEntityIdSet = new Set()
  const selectedRelatedIds = selectedRelatedEntityIdsImpl(entityDetailsComponent)
  if (isLightEntity) {
    lightVisualButton = document.createElement('button')
    lightVisualButton.type = 'button'
    lightVisualButton.className = 'hb-light-visual'
    lightVisualButton.inert = isEntityDetailsPreview
    lightVisualButton.setAttribute('aria-disabled', String(isEntityDetailsPreview))
    const lightAuraElement = domElement(document, 'div', 'hb-light-visual-aura')
    const lightLampElement = domElement(document, 'div', 'hb-light-visual-lamp')
    for (const lampPartName of ['cord', 'shade', 'bulb', 'filament']) {
      const lampPartElement = document.createElement('i')
      lampPartElement.className = 'hb-light-visual-' + lampPartName
      lampPartElement.setAttribute('aria-hidden', 'true')
      lightLampElement.append(lampPartElement)
    }
    const lightVisualStatusLabel = document.createElement('span')
    lightVisualStatusLabel.className = 'hb-light-visual-status'
    lightVisualButton.append(lightAuraElement, lightLampElement, lightVisualStatusLabel)
    const warmColorStop =
        Number(entityAttributes.min_color_temp_kelvin) ||
        (Number.isFinite(Number(entityAttributes.max_mireds)) ? 1000000 / Number(entityAttributes.max_mireds) : 2000),
      coolColorStop =
        Number(entityAttributes.max_color_temp_kelvin) ||
        (Number.isFinite(Number(entityAttributes.min_mireds)) ? 1000000 / Number(entityAttributes.min_mireds) : 6500),
      reportedColorTemperature =
        Number(entityAttributes.color_temp_kelvin) ||
        (Number.isFinite(Number(entityAttributes.color_temp)) ? 1000000 / Number(entityAttributes.color_temp) : NaN),
      colorTemperatureKelvin = Number.isFinite(reportedColorTemperature)
        ? reportedColorTemperature
        : (warmColorStop + coolColorStop) / 2,
      supportsColor = lightSupportsColor(entityAttributes),
      lightVisualOptions = {
        isOn: entityStateValue?.state === 'on',
        brightnessPercent: Number.isFinite(Number(entityAttributes.brightness))
          ? (Number(entityAttributes.brightness) / 255) * 100
          : 100,
        colorTemperatureKelvin: colorTemperatureKelvin,
        colorRgb: supportsColor ? lightColorRgb(entityAttributes) : null,
      },
      applyLightVisual = () => {
        const brightnessPercent = Math.max(1, Math.min(100, Number(lightVisualOptions.brightnessPercent) || 1)),
          clampedKelvin = Math.max(2000, Math.min(6500, Number(lightVisualOptions.colorTemperatureKelvin) || 3000)),
          kelvinRatio = (clampedKelvin - 2000) / 4500,
          warmColorRgb = [255, 132, 42],
          coolColorRgb = [172, 225, 255],
          lightVisualColorCss =
            'rgb(' +
            (
              lightVisualOptions.colorRgb ||
              warmColorRgb.map((warmChannel, channelIndex) =>
                Math.round(warmChannel + (coolColorRgb[channelIndex] - warmChannel) * kelvinRatio),
              )
            ).join(',') +
            ')'
        lightVisualButton.classList.toggle('is-on', lightVisualOptions.isOn)
        lightVisualButton.style.setProperty('--hb-light-visual-color', lightVisualColorCss)
        lightVisualButton.style.setProperty(
          '--hb-light-visual-opacity',
          lightVisualOptions.isOn ? String(0.08 + (brightnessPercent / 100) * 0.92) : '0',
        )
        lightVisualButton.style.setProperty('--hb-light-visual-blur', Math.round(15 + brightnessPercent * 1.14) + 'px')
        lightVisualButton.style.setProperty('--hb-light-visual-scale', String(0.62 + (brightnessPercent / 100) * 1.05))
        lightVisualStatusLabel.textContent = lightVisualOptions.isOn
          ? Math.round(brightnessPercent) + '%  ·  ' + Math.round(clampedKelvin) + 'K'
          : '灯光已关闭'
        lightVisualButton.setAttribute('aria-label', lightVisualStatusLabel.textContent)
      }
    lightVisualSync = (updateLightState: ComponentPayload = {}) => {
      const lightAttributes = updateLightState.attributes || {}
      typeof updateLightState.isOn == 'boolean'
        ? (lightVisualOptions.isOn = updateLightState.isOn)
        : typeof updateLightState.state == 'string' && (lightVisualOptions.isOn = updateLightState.state === 'on'),
        Number.isFinite(Number(updateLightState.brightnessPercent))
          ? (lightVisualOptions.brightnessPercent = Number(updateLightState.brightnessPercent))
          : Number.isFinite(Number(lightAttributes.brightness)) &&
            (lightVisualOptions.brightnessPercent = (Number(lightAttributes.brightness) / 255) * 100),
        Number.isFinite(Number(updateLightState.colorTemperatureKelvin))
          ? (lightVisualOptions.colorTemperatureKelvin = Number(updateLightState.colorTemperatureKelvin))
          : Number.isFinite(Number(lightAttributes.color_temp_kelvin))
            ? (lightVisualOptions.colorTemperatureKelvin = Number(lightAttributes.color_temp_kelvin))
            : Number.isFinite(Number(lightAttributes.color_temp)) &&
              (lightVisualOptions.colorTemperatureKelvin = 1000000 / Number(lightAttributes.color_temp)),
        Object.hasOwn(updateLightState, 'colorRgb')
          ? (lightVisualOptions.colorRgb = updateLightState.colorRgb)
          : updateLightState.attributes &&
            supportsColor &&
            (lightVisualOptions.colorRgb = lightColorRgb(lightAttributes)),
        applyLightVisual()
    }
    applyLightVisual()
  }
  if (isCoverEntity) {
    coverVisualButton = document.createElement('button')
    coverVisualButton.type = 'button'
    coverVisualButton.className = 'hb-cover-visual'
    coverVisualButton.inert = isEntityDetailsPreview
    coverVisualButton.setAttribute('aria-disabled', String(isEntityDetailsPreview))
    const coverRailElement = domElement(document, 'i', 'hb-cover-visual-rail')
    const coverPanelLeftElement = domElement(document, 'i', 'hb-cover-visual-panel left')
    const coverPanelRightElement = domElement(document, 'i', 'hb-cover-visual-panel right')
    const coverSlatsElement = domElement(document, 'span', 'hb-cover-visual-slats')
    const coverSlatCount = 13
    for (let coverSlatIndex = 0; coverSlatIndex < coverSlatCount; coverSlatIndex += 1) {
      const coverSlatElement = domElement(document, 'span', 'hb-cover-visual-slat')
      const coverSlatDetailElement = document.createElement('i')
      coverSlatElement.style.setProperty('--hb-cover-slat-index', String(coverSlatIndex))
      const slatDelayIndex =
        declaredCoverDirection === 'right'
          ? coverSlatCount - 1 - coverSlatIndex
          : declaredCoverDirection === 'split'
            ? Math.abs((coverSlatCount - 1) / 2 - coverSlatIndex)
            : coverSlatIndex
      coverSlatElement.style.setProperty('--hb-cover-slat-delay-index', String(slatDelayIndex))
      const coverSlatShift =
        declaredCoverDirection === 'left'
          ? -coverSlatIndex * 14.5
          : declaredCoverDirection === 'right'
            ? (coverSlatCount - 1 - coverSlatIndex) * 14.5
            : coverSlatIndex <= (coverSlatCount - 1) / 2
              ? -coverSlatIndex * 14.5
              : (coverSlatCount - 1 - coverSlatIndex) * 14.5
      coverSlatElement.style.setProperty('--hb-cover-retracted-shift', coverSlatShift + 'px')
      coverSlatElement.append(coverSlatDetailElement)
      coverSlatsElement.append(coverSlatElement)
    }
    const coverWindowElement = document.createElement('i')
    coverWindowElement.className = 'hb-cover-visual-window'
    coverVisualButton.classList.toggle('is-dream', isEntityDetailsPreviewIsDreamCover)
    coverVisualButton.classList.toggle('is-airer', isAirerEntity)
    coverVisualButton.classList.add('direction-' + declaredCoverDirection)
    coverVisualButton.append(
      coverWindowElement,
      coverRailElement,
      coverPanelLeftElement,
      coverPanelRightElement,
      coverSlatsElement,
    )
    isAirerEntity && createAirerVisual(coverVisualButton)
    airerLightSync = (nextLightState = airerLightStateValue) => {
      if (!isAirerEntity) return
      airerLightStateValue = nextLightState || airerLightStateValue
      const isAirerLightUnavailable =
          !airerLightEntityId || ['unknown', 'unavailable'].includes(String(airerLightStateValue?.state || 'unknown')),
        isAirerLightOn = airerLightStateValue?.state === 'on'
      coverVisualButton.classList.toggle('is-light-on', isAirerLightOn && !isAirerLightUnavailable),
        coverVisualButton.classList.toggle('is-light-unavailable', isAirerLightUnavailable),
        (coverVisualButton.disabled = isEntityDetailsPreview || isAirerLightUnavailable),
        coverVisualButton.setAttribute('aria-pressed', String(isAirerLightOn && !isAirerLightUnavailable)),
        coverVisualButton.setAttribute(
          'aria-label',
          isAirerLightUnavailable
            ? '晾衣机灯光实体不可用'
            : '晾衣机灯光' + (isAirerLightOn ? '已开启，点击关闭' : '已关闭，点击开启'),
        )
    }
    airerLightSync()
    coverVisualSync = ({
      position: coverPosition = 0,
      state: coverEntityState = '',
      tiltEndpoints: coverTiltEndpointsValue = undefined,
    }: any = {}) => {
      const clampedCoverPosition = Math.max(0, Math.min(100, Number(coverPosition) || 0)),
        coverPresentationState = coverPresentationStateImpl(
          {
            state: coverEntityState,
            attributes: {
              current_position: clampedCoverPosition,
            },
          },
          isOpenDirection,
        ),
        physicalCoverStateValue = physicalCoverStateImpl(
          coverEntityState || isEntityDetailsPreviewEntityStateText,
          isOpenDirection,
        ),
        isEntityDetailsPreviewIsCoverOpen = physicalCoverStateValue === 'open' || physicalCoverStateValue === 'opening'
      ;(curtainPosition = clampedCoverPosition),
        coverVisualButton.style.setProperty('--hb-cover-open-position', clampedCoverPosition + '%'),
        coverVisualButton.style.setProperty('--hb-airer-drop', airerVisualDrop(clampedCoverPosition) + 'px'),
        coverVisualButton.style.setProperty('--hb-cover-panel-width', 45.9 - clampedCoverPosition * 0.331 + '%'),
        coverVisualButton.style.setProperty('--hb-cover-single-panel-width', 91.8 - clampedCoverPosition * 0.79 + '%'),
        paintCoverSlats(coverVisualButton, clampedCoverPosition, coverTiltEndpointsValue),
        coverVisualButton.classList.toggle(
          'is-open',
          isEntityDetailsPreviewIsDreamCover
            ? isEntityDetailsPreviewIsCoverOpen
            : coverPresentationState === 'open' || coverPresentationState === 'opening',
        ),
        coverVisualButton.classList.toggle(
          'is-moving',
          coverEntityState === 'opening' || coverEntityState === 'closing',
        ),
        coverVisualButton.setAttribute(
          'aria-pressed',
          String(
            isEntityDetailsPreviewIsDreamCover
              ? isEntityDetailsPreviewIsCoverOpen
              : coverPresentationState === 'open' || coverPresentationState === 'opening',
          ),
        ),
        isAirerEntity ||
          coverVisualButton.setAttribute(
            'aria-label',
            isEntityDetailsPreviewIsDreamCover
              ? '' +
                  componentDialogTitle(entityDetailsComponent, '梦幻帘') +
                  dreamCurtainStatusText(
                    coverEntityState || isEntityDetailsPreviewEntityStateText,
                    clampedCoverPosition,
                    isOpenDirection,
                  )
              : '' +
                  componentDialogTitle(entityDetailsComponent, '窗帘') +
                  (coverPresentationState === 'open' || coverPresentationState === 'opening'
                    ? '已打开，点击关闭'
                    : '已关闭，点击打开'),
          )
    }
    coverVisualSync({
      position: Number.isFinite(
        Number(entityAttributes[hasTiltPosition ? 'current_tilt_position' : 'current_position']),
      )
        ? Number(entityAttributes[hasTiltPosition ? 'current_tilt_position' : 'current_position'])
        : entityStateValue?.state === 'open'
          ? 100
          : 0,
      state: entityStateValue?.state,
    })
    coverVisualButton.addEventListener('click', async () => {
      if (isEntityDetailsPreview || isEntityPending) return
      if (((isEntityPending = true), coverVisualButton.setAttribute('aria-busy', 'true'), isAirerEntity)) {
        const finalAirerState = airerLightStateValue
        airerLightSync({
          ...(airerLightStateValue || {}),
          state: airerLightStateValue?.state === 'on' ? 'off' : 'on',
        })
        try {
          await this.callEntityService('homeassistant', 'toggle', airerLightEntityId)
        } catch (coverUpdateError: any) {
          airerLightSync(finalAirerState), this.options.onError?.(coverUpdateError)
        } finally {
          ;(isEntityPending = false), coverVisualButton.removeAttribute('aria-busy')
        }
        return
      }
      const currentCoverPosition = curtainPosition,
        isCurtainRetracted =
          coverVisualControllerElement?.isDreamCurtainRetracted?.() ??
          coverVisualButton.dataset.curtainRetracted === 'true',
        isCoverPositionOpen = currentCoverPosition > COVER_CLOSED_POSITION_EPSILON
      isEntityDetailsPreviewIsDreamCover &&
        coverVisualControllerElement?.beginDreamCurtainMotion?.(!isCurtainRetracted),
        isEntityDetailsPreviewIsDreamCover ||
          coverVisualControllerElement?.beginCoverMotion?.(
            isCoverPositionOpen ? 0 : 100,
            isCoverPositionOpen ? 'closing' : 'opening',
          )
      try {
        await this.callEntityService(
          'cover',
          isEntityDetailsPreviewIsDreamCover
            ? dreamCurtainToggleService(isCurtainRetracted, closeServiceName, openServiceName)
            : isCoverPositionOpen
              ? openServiceName
              : closeServiceName,
          detailEntityIdText,
        )
      } catch (coverCommandError: any) {
        isEntityDetailsPreviewIsDreamCover
          ? (coverVisualControllerElement?.cancelDreamCurtainMotion?.(),
            coverVisualControllerElement?.setDreamCurtainRetracted?.(isCurtainRetracted, false))
          : coverVisualControllerElement?.cancelCoverMotion?.(),
          coverVisualControllerElement?.syncCoverState?.(entityStateValue),
          coverVisualSync({
            position: currentCoverPosition,
            state: entityStateValue?.state,
          }),
          this.options.onError?.(coverCommandError)
      } finally {
        ;(isEntityPending = false), coverVisualButton.removeAttribute('aria-busy')
      }
    })
  }
  if (isClimateEntity) {
    const climateModeLabels = {
      entityId: detailEntityIdText,
      entityMetadata: this.entityMetadata,
      entityTranslations: this.entityTranslations,
    }
    climateVisualButton = document.createElement('button')
    climateVisualButton.type = 'button'
    climateVisualButton.className = 'hb-climate-visual'
    climateVisualButton.classList.toggle('is-bath-heater', climateDeviceType === 'bath-heater')
    climateVisualButton.classList.toggle('is-water-heater', climateDeviceType === 'water-heater')
    climateVisualButton.inert = isEntityDetailsPreview
    climateVisualButton.setAttribute('aria-disabled', String(isEntityDetailsPreview))
    const climateVisualUnitElement = domElement(document, 'div', 'hb-climate-visual-unit')
    const climateVisualBrandLabel = document.createElement('span')
    climateVisualBrandLabel.className = 'hb-climate-visual-brand'
    climateVisualBrandLabel.textContent =
      climateDeviceType === 'bath-heater'
        ? 'BATH HEATER'
        : climateDeviceType === 'water-heater'
          ? 'SMART WATER'
          : 'SMART AIR'
    const climateVisualDisplayLabel = domElement(document, 'strong', 'hb-climate-visual-display')
    const climateVisualVentElement = domElement(document, 'div', 'hb-climate-visual-vent')
    for (let ventIndex = 0; ventIndex < 5; ventIndex += 1) climateVisualVentElement.append(document.createElement('i'))
    climateVisualUnitElement.append(climateVisualBrandLabel, climateVisualDisplayLabel, climateVisualVentElement)
    const climateVisualAirflowElement = domElement(document, 'div', 'hb-climate-visual-airflow')
    for (let airflowIndex = 0; airflowIndex < 3; airflowIndex += 1)
      climateVisualAirflowElement.append(document.createElement('i'))
    climateVisualButton.append(climateVisualUnitElement, climateVisualAirflowElement)
    climateVisualSync = ({
      mode: climateVisualMode = 'off',
      visualMode: climateVisualModeKey = 'off',
      running: isClimateVisualRunning = false,
      accentColor: climateAccentColor = '#65717a',
      targetTemperature: climateTargetTemperature,
    }: ClimateVisualSyncPayload = {}) => {
      const isClimateVisualOn = climateVisualModeKey !== 'off'
      climateVisualButton.classList.toggle('is-on', isClimateVisualOn),
        climateVisualButton.classList.toggle('is-running', isClimateVisualRunning),
        climateVisualButton.classList.toggle(
          'is-airflow-mode',
          climateDeviceType === 'bath-heater' && isClimateVisualOn && bathHeaterModeUsesAirflow(climateVisualMode),
        ),
        (climateVisualButton.dataset.visualMode = climateVisualModeKey),
        climateVisualButton.style.setProperty('--hb-climate-visual-accent', climateAccentColor)
      const finite9 =
        climateTargetTemperature != null &&
        climateTargetTemperature !== '' &&
        Number.isFinite(Number(climateTargetTemperature))
      climateVisualDisplayLabel.textContent = isClimateVisualOn
        ? finite9
          ? Number(climateTargetTemperature) + '°'
          : climateModeLabel(climateVisualMode, climateDeviceType, climateModeLabels)
        : 'OFF'
    }
  }
  if (isSwitchEntity) {
    const switchVisual = createSwitchVisual({
      label: dialogTitle,
      interactive: !isEntityDetailsPreview,
      momentary: isButtonEntity,
      onToggle: () => isEntityDetailsPreviewToggleHandler?.(),
    })
    switchVisualButton = switchVisual.visual
    toggleController = switchVisual.sync
    toggleController(resolveEntityStateLabel(entityStateValue?.state), {
      unavailable: ['unknown', 'unavailable'].includes(entityStateValue?.state),
    })
  }
  const entityStateControl = document.createElement(isToggleable ? 'button' : 'div') as EntityStateControlElement
  entityStateControl.className = 'hb-entity-details-state'
  isToggleable && (entityStateControl.type = 'button')
  const stateControlIcon = domElement(document, 'span', null, isToggleable ? '⏻' : '当前状态')
  const stateControlValueLabel = document.createElement('strong'),
    entityStateLabels = {
      off: '关闭',
      auto: '自动',
      cool: '制冷',
      dry: '除湿',
      heat: '制热',
      fan_only: '送风',
      heat_cool: '冷暖自动',
    }
  stateControlValueLabel.textContent = isToggleable
    ? entityStateValue?.state
      ? resolveEntityStateLabel(entityStateValue.state)
        ? '已开启'
        : '已关闭'
      : '状态未知'
    : isEntityDetailsPreviewEntityDomain === 'climate'
      ? (entityStateLabels as any)[entityStateValue?.state] || entityStateValue?.state || '暂无状态'
      : (entityStateValue?.state ?? '暂无状态')
  entityStateControl.classList.toggle('hb-light-details-power', isLightEntity)
  entityStateControl.classList.toggle('hb-climate-details-power', isClimateEntity)
  entityStateControl.classList.toggle('hb-switch-details-power', isSwitchEntity)
  entityStateControl.classList.toggle('is-on', isToggleable && resolveEntityStateLabel(entityStateValue?.state))
  entityStateControl.append(stateControlIcon, stateControlValueLabel)
  isToggleable &&
    ((entityStateControl.inert = isEntityDetailsPreview),
    entityStateControl.setAttribute('aria-disabled', String(isEntityDetailsPreview)),
    (stateController = (
      isOnState: any,
      { unavailable: isStateUnavailable = false, syncClimate: shouldSyncClimate = true } = {},
    ) => {
      if (
        (entityStateControl.classList.toggle('is-on', isOnState),
        entityStateControl.classList.toggle('is-unavailable', isStateUnavailable),
        entityStateControl.setAttribute('aria-pressed', String(isOnState)),
        (entityStateControl.disabled = isStateUnavailable || isEntityDetailsPreview),
        (stateControlValueLabel.textContent = isStateUnavailable
          ? '当前不可用'
          : isButtonEntity
            ? toggleStatusText === 'success'
              ? '执行成功'
              : isTogglePending
                ? '执行中'
                : '等待执行'
            : isOnState
              ? '已开启'
              : '已关闭'),
        entityStateControl.setAttribute(
          'aria-label',
          isStateUnavailable
            ? (isLightEntity
                ? componentDialogTitle(entityDetailsComponent, '灯光')
                : isClimateEntity
                  ? replace
                  : dialogTitle) + '当前不可用'
            : isButtonEntity
              ? '' +
                dialogTitle +
                (toggleStatusText === 'success' ? '执行成功' : isTogglePending ? '正在执行' : '，点击执行')
              : '' +
                componentDialogTitle(
                  entityDetailsComponent,
                  isLightEntity ? '灯光' : isClimateEntity ? climateDeviceLabel : '开关',
                ) +
                (isOnState ? '已开启，点击关闭' : '已关闭，点击开启'),
        ),
        isLightEntity &&
          (lightVisualSync?.({
            isOn: isOnState,
          }),
          (entityStateLabelElement.textContent = isOnState ? '已开启' : '已关闭'),
          entityStateLabelElement.classList.toggle('is-on', isOnState),
          lightVisualButton.setAttribute('aria-pressed', String(isOnState)),
          lightVisualButton.setAttribute(
            'aria-label',
            '' +
              componentDialogTitle(entityDetailsComponent, '灯光') +
              (isOnState ? '已开启，点击关闭' : '已关闭，点击开启'),
          )),
        isClimateEntity && coverVisualControllerElement?.syncClimateState && shouldSyncClimate)
      ) {
        const climateCapabilities = normalizeClimateCapabilities(currentEntityState || entityStateValue),
          fallbackClimateState =
            climateDeviceType === 'water-heater'
              ? climateCapabilities.operationModes.find(
                  (modeCandidate) => !['off', '空'].includes(String(modeCandidate).trim().toLowerCase()),
                ) || '普通'
              : climateCapabilities.hvacModes.find((hvacModeCandidateValue) => hvacModeCandidateValue !== 'off') ||
                (climateDeviceType === 'bath-heater' ? 'heat' : 'auto'),
          resolvedClimateState =
            coverVisualControllerElement!.dataset.lastClimateMode ||
            (entityStateValue?.state && entityStateValue.state !== 'off'
              ? entityStateValue.state
              : fallbackClimateState)
        coverVisualControllerElement!.syncClimateState!({
          state: isOnState ? (climateDeviceType === 'water-heater' ? 'on' : resolvedClimateState) : 'off',
          attributes: {
            ...(currentEntityState?.attributes || entityStateValue?.attributes || {}),
            operation_mode:
              climateDeviceType === 'water-heater'
                ? isOnState
                  ? currentEntityState?.attributes?.operation_mode || fallbackClimateState
                  : 'off'
                : undefined,
            hvac_action:
              climateDeviceType === 'water-heater'
                ? undefined
                : isOnState
                  ? entityStateValue?.attributes?.hvac_action || resolvedClimateState
                  : 'off',
          },
        })
      }
      isClimateEntity &&
        ((climateStateLabelElement.textContent =
          climateDeviceType === 'water-heater'
            ? waterHeaterStatusLabel({
                ...(currentEntityState || entityStateValue || {}),
                state: isOnState ? 'on' : 'off',
              })
            : isOnState
              ? '已开启'
              : '已关闭'),
        climateStateLabelElement.classList.toggle('is-on', isOnState),
        climateDeviceType === 'bath-heater'
          ? (bathLightControl || climateVisualButton.setAttribute('aria-pressed', 'false'),
            climateVisualButton.setAttribute('aria-label', replace + '，点击切换浴霸灯'))
          : (climateVisualButton.setAttribute('aria-pressed', String(isOnState)),
            climateVisualButton.setAttribute(
              'aria-label',
              '' + replace + (isOnState ? '已开启，点击关闭' : '已关闭，点击开启'),
            ))),
        isSwitchEntity &&
          (toggleController?.(isOnState, {
            pending: isTogglePending && toggleStatusText !== 'success',
            success: toggleStatusText === 'success',
            unavailable: isStateUnavailable,
          }),
          (buttonStateLabelElement.textContent = isStateUnavailable
            ? '当前不可用'
            : isButtonEntity
              ? toggleStatusText === 'success'
                ? '执行成功'
                : isTogglePending
                  ? '正在执行'
                  : '按下执行'
              : isOnState
                ? '已开启'
                : '已关闭'),
          buttonStateLabelElement.classList.toggle(
            'is-on',
            (isButtonEntity ? isTogglePending || toggleStatusText === 'success' : isOnState) && !isStateUnavailable,
          ))
    }),
    entityStateValue?.state &&
      stateController(resolveEntityStateLabel(entityStateValue.state), {
        unavailable: ['unknown', 'unavailable'].includes(entityStateValue.state),
      }),
    (isEntityDetailsPreviewToggleHandler = async () => {
      if (isEntityDetailsPreview || isTogglePending || !currentEntityState?.state) return
      isTogglePending = true
      const activeVisualButton = isLightEntity
        ? lightVisualButton
        : isClimateEntity
          ? climateVisualButton
          : switchVisualButton
      activeVisualButton?.setAttribute('aria-busy', 'true')
      const wasOnBeforeToggle = entityStateControl.classList.contains('is-on'),
        isToggleComplete = isButtonEntity || !wasOnBeforeToggle
      stateController(isToggleComplete)
      try {
        if (isButtonEntity)
          await this.callEntityService('button', 'press', detailEntityIdText),
            (toggleStatusText = 'success'),
            stateController(false),
            await new Promise<void>((resolvePromise) => {
              toggleResetResolve = resolvePromise
              toggleResetTimerId = window.setTimeout(() => {
                toggleResetTimerId = null
                toggleResetResolve = null
                resolvePromise()
              }, 900)
            })
        else {
          if (isClimateEntity) {
            if (!isToggleComplete && climateDeviceType === 'bath-heater') {
              const presetModeName = normalizeClimateCapabilities(currentEntityState).presetModes.find(
                (presetCandidate) =>
                  ['idle', 'standby', '待机', '关闭'].includes(String(presetCandidate).trim().toLowerCase()),
              )
              presetModeName &&
                (await this.callEntityService(
                  isEntityDetailsPreviewEntityDomain === 'fan' ? 'fan' : 'climate',
                  'set_preset_mode',
                  detailEntityIdText,
                  {
                    preset_mode: presetModeName,
                  },
                ))
            }
            const climatePowerCommand = climatePowerCommandImpl(
              detailEntityIdText,
              currentEntityState,
              isToggleComplete,
              climateDeviceType,
              coverVisualControllerElement?.dataset.lastClimateMode || '',
            )
            await this.callEntityService(
              climatePowerCommand.domain,
              climatePowerCommand.service,
              detailEntityIdText,
              climatePowerCommand.data,
            )
          } else await this.callEntityService('homeassistant', 'toggle', detailEntityIdText)
        }
      } catch (powerCommandError: any) {
        ;(toggleStatusText = 'idle'), stateController(wasOnBeforeToggle), this.options.onError?.(powerCommandError)
      } finally {
        ;(isTogglePending = false),
          isButtonEntity
            ? ((toggleStatusText = 'idle'), stateController(false))
            : isSwitchEntity && toggleController?.(entityStateControl.classList.contains('is-on')),
          activeVisualButton?.removeAttribute('aria-busy')
      }
    }),
    entityStateControl.addEventListener('click', isEntityDetailsPreviewToggleHandler),
    isLightEntity && lightVisualButton.addEventListener('click', isEntityDetailsPreviewToggleHandler),
    isClimateEntity &&
      climateVisualButton.addEventListener('click', () => {
        if (climateDeviceType === 'bath-heater') {
          bathLightControl?.toggleBathLight
            ? bathLightControl.toggleBathLight()
            : this.options.onError?.(new Error('未找到与浴霸同设备的灯光实体。'))
          return
        }
        isEntityDetailsPreviewToggleHandler()
      }))
  const createClimateControls = isClimateEntity
    ? (climateStateInput: any) =>
        this.createClimateDetailsControls(detailEntityIdText, climateStateInput, {
          interactive: !isEntityDetailsPreview,
          deviceType: climateDeviceType,
          onPowerChange: (powerState: any) =>
            stateController?.(powerState, {
              syncClimate: false,
            }),
          onVisualChange: ({
            mode: climateDetailMode,
            visualMode: climateDetailVisualMode,
            running: isClimateDetailRunning,
            accentColor: climateDetailAccent,
            accentSoft: climateDetailAccentSoft,
            targetTemperature: climateDetailTargetTemperature,
          }: any) => {
            entityStateControl.classList.toggle('is-running', isClimateDetailRunning)
            entityStateControl.style.setProperty('--hb-climate-accent', climateDetailAccent)
            entityStateControl.style.setProperty('--hb-climate-accent-soft', climateDetailAccentSoft)
            climateStateLabelElement.style.setProperty('--hb-climate-accent', climateDetailAccent)
            climateDeviceType === 'water-heater' &&
              (climateStateLabelElement.textContent =
                climateDetailVisualMode === 'off' ? '已关闭' : isClimateDetailRunning ? '正在加热' : '保温中')
            climateVisualSync?.({
              mode: climateDetailMode,
              visualMode: climateDetailVisualMode,
              running: isClimateDetailRunning,
              accentColor: climateDetailAccent,
              targetTemperature: climateDetailTargetTemperature,
            })
          },
          modeColors: {
            cool: entityDetailsComponent.properties?.airflowCoolColor || 'var(--wk-vis-climate-cool, #73c8ff)',
            heat: entityDetailsComponent.properties?.airflowHeatColor || 'var(--wk-vis-climate-heat, #ff8a65)',
            // 除湿 / 送风没有独立配置项，用与 3D 羽流、舞台面板一致的一套语义色令牌。
            dry: 'var(--wk-vis-climate-dry, #63d2c3)',
            fan: 'var(--wk-vis-climate-fan, #dfeaf2)',
            other: entityDetailsComponent.properties?.airflowOtherColor || 'var(--wk-vis-climate-other, #c9a26d)',
          },
        })
    : null
  coverVisualControllerElement = isLightEntity
    ? this.createLightDetailsControls(detailEntityIdText, entityStateValue, {
        interactive: !isEntityDetailsPreview,
        onTurnOn: () => stateController?.(true),
        onVisualChange: (visualChangePayload: any) => lightVisualSync?.(visualChangePayload),
      })
    : isClimateEntity
      ? createClimateControls!(entityStateValue)
      : isCoverEntity
        ? this.createCoverDetailsControls(detailEntityIdText, entityStateValue, {
            interactive: !isEntityDetailsPreview,
            dream: isEntityDetailsPreviewIsDreamCover,
            airer: isAirerEntity,
            tilt: hasTiltPosition,
            motorReversed: isOpenDirection,
            positionState: positionStateValue,
            positionCommandEntityId: positionCommandEntityId,
            positionCommandState: positionCommandStateValue,
            motorState: motorStateValue,
            airerActionEntityIds: motorActionEntityIds,
            positionCalibration: airerPositionCalibration,
            onVisualChange: ({ position: visualPosition, state: visualState, tiltEndpoints }: any) => {
              visualState && (isEntityDetailsPreviewEntityStateText = visualState),
                coverVisualSync?.({
                  position: visualPosition,
                  state: visualState,
                  tiltEndpoints,
                })
              const coverVisualPresentationState = coverPresentationStateImpl(
                  {
                    state: visualState,
                    attributes: {
                      current_position: visualPosition,
                    },
                  },
                  isOpenDirection,
                ),
                coverPositionLabels = {
                  open: '已打开',
                  closed: '已关闭',
                  opening: '正在打开',
                  closing: '正在关闭',
                },
                resolvedCoverState = physicalCoverStateImpl(isEntityDetailsPreviewEntityStateText, isOpenDirection)
              ;(coverStateLabelElement.textContent = isAirerEntity
                ? entityStateText(coverVisualPresentationState) || Math.round(visualPosition) + '%'
                : isEntityDetailsPreviewIsDreamCover
                  ? dreamCurtainStatusText(isEntityDetailsPreviewEntityStateText, visualPosition, isOpenDirection)
                  : (coverPositionLabels as any)[coverVisualPresentationState] || Math.round(visualPosition) + '%'),
                coverStateLabelElement.classList.toggle(
                  'is-on',
                  isEntityDetailsPreviewIsDreamCover
                    ? resolvedCoverState === 'open' || resolvedCoverState === 'opening'
                    : coverVisualPresentationState === 'open' || coverVisualPresentationState === 'opening',
                )
            },
            onCurtainPositionChange: ({ retracted: isCurtainRetractedValue, moving: isCurtainMoving }: any) => {
              coverVisualButton.classList.toggle('is-curtain-retracted', isCurtainRetractedValue),
                coverVisualButton.classList.toggle('is-curtain-moving', isCurtainMoving),
                (coverVisualButton.dataset.curtainRetracted = String(isCurtainRetractedValue)),
                isEntityDetailsPreviewIsDreamCover &&
                  ((coverStateLabelElement.textContent = dreamCurtainStatusFromRetraction(
                    isCurtainRetractedValue,
                    isCurtainMoving,
                    curtainPosition,
                  )),
                  coverStateLabelElement.classList.toggle('is-on', isCurtainRetractedValue))
            },
          })
        : null
  isLightEntity &&
    coverVisualControllerElement?.classList.contains('has-color-picker') &&
    entityDetailsDialog.classList.add('color-picker-details')
  isClimateEntity &&
    climateDeviceType === 'water-heater' &&
    coverVisualControllerElement &&
    climateVisualButton &&
    (coverVisualControllerElement.prepend(climateVisualButton), coverVisualControllerElement.syncClimateGrid?.())
  const profileLightEntityId =
    (isClimateEntity && climateDeviceType === 'bath-heater' && detailDeviceProfile?.roles?.light) || ''
  if (
    ((bathHeaterLightEntityId =
      (profileLightEntityId
        ? this.entityMetadata.get(profileLightEntityId)
        : isClimateEntity && climateDeviceType === 'bath-heater'
          ? relatedDeviceDomainEntity(this.entityMetadata, detailEntityIdText, 'light')
          : null
      )?.entityId || ''),
    bathHeaterLightEntityId && coverVisualControllerElement)
  ) {
    const bathLightStateValue = this.states.get(bathHeaterLightEntityId),
      bathLightOptions = bathLightStateValue?.newState ||
        bathLightStateValue || {
          state: 'unknown',
          attributes: {} as Record<string, any>,
        }
    bathLightControl = this.createBathHeaterLightControl(bathHeaterLightEntityId, bathLightOptions, {
      interactive: !isEntityDetailsPreview,
      onStateChange: ({ isOn: isBathLightOnValue, unavailable: isBathLightUnavailableValue }: any) => {
        climateVisualButton?.classList.toggle('is-light-on', isBathLightOnValue && !isBathLightUnavailableValue),
          climateVisualButton?.setAttribute('aria-pressed', String(isBathLightOnValue && !isBathLightUnavailableValue))
      },
    })
    coverVisualControllerElement!.append(bathLightControl)
    coverVisualControllerElement!.syncClimateGrid?.()
  }
  const refreshCatalogFn =
    isClimateEntity && (climateDeviceType === 'water-heater' || selectedRelatedIds !== null)
      ? () => {
          const registeredEntityIds = registeredEntityIdSet,
            climateExtensionControls = this.createWaterHeaterExtensionControls(detailEntityIdText, {
              component: entityDetailsComponent,
              interactive: !isEntityDetailsPreview,
              excludedEntityIds: bathHeaterLightEntityId ? [bathHeaterLightEntityId] : [],
            })
          waterHeaterExtensionControl?.remove()
          waterHeaterExtensionControl = climateExtensionControls
          registeredEntityIdSet = new Set(climateExtensionControls?.relatedEntityIds || [])
          coverVisualControllerElement?.classList.toggle(
            'has-multiline-water-heater-extensions',
            climateDeviceType === 'water-heater' && Number(climateExtensionControls?.dataset?.controlCount || 0) > 2,
          )
          climateDeviceType !== 'water-heater' &&
            entityDetailsCard.isConnected &&
            entityDetailsDialog.classList.toggle('has-related-extensions', !!climateExtensionControls)
          climateExtensionControls &&
            coverVisualControllerElement &&
            (climateDeviceType === 'water-heater'
              ? ((coverVisualControllerElement.waterHeaterControlPanel || coverVisualControllerElement).append(
                  climateExtensionControls,
                ),
                coverVisualControllerElement.syncClimateGrid?.())
              : entityDetailsCard.isConnected &&
                (entityDetailsCard.append(climateExtensionControls),
                entityDetailsDialog.classList.add('has-related-extensions')))
          const stateHandlerMap = this.detailsStateSync?.handlers
          if (stateHandlerMap) {
            for (const registeredHandlerEntity of registeredEntityIds) stateHandlerMap.delete(registeredHandlerEntity)
            for (const [extensionEntityId, extensionHandlers] of climateExtensionControls?.stateHandlers || []) {
              stateHandlerMap.set(extensionEntityId, extensionHandlers)
              const extensionEntityState = this.states.get(extensionEntityId)
              if (extensionEntityState) {
                for (const extensionHandler of extensionHandlers)
                  extensionHandler(extensionEntityState.newState || extensionEntityState)
              }
            }
          }
        }
      : null
  refreshCatalogFn?.()
  let lineChartContainer: ComponentControllerElement | null =
      entityDetailsComponent.type === 'line-chart'
        ? renderLineChartDetails(entityDetailsComponent, {
            states: this.states,
            history: this.historySeries,
            renderNamespace: this.renderNamespace,
          })
        : null,
    lineChartCurrentVisualElement: any = null,
    lineChartCurrentValue: any = null,
    lineChartUnitLabel: any = null
  const attributeList = domElement(document, 'dl', 'hb-entity-details-attributes')
  for (const [isEntityDetailsPreviewAttributeName, attributeValue] of Object.entries(entityAttributes).filter(
    ([attributeKey]) => attributeKey !== 'friendly_name',
  )) {
    const attributeRow = document.createElement('div'),
      attributeTermElement = document.createElement('dt')
    attributeTermElement.textContent = isEntityDetailsPreviewAttributeName
    const attributeDescriptionElement = document.createElement('dd')
    attributeDescriptionElement.textContent =
      typeof attributeValue == 'string' ? attributeValue : JSON.stringify(attributeValue)
    attributeRow.append(attributeTermElement, attributeDescriptionElement)
    attributeList.append(attributeRow)
  }
  if (lineChartContainer) {
    lineChartCurrentVisualElement = document.createElement('section')
    lineChartCurrentVisualElement.className = 'hb-line-chart-current-visual'
    lineChartCurrentVisualElement.style.setProperty(
      '--hb-chart-current-color',
      lineChartContainer.style.getPropertyValue('--hb-chart-current-color') || '#68cc3e',
    )
    lineChartCurrentValue = document.createElement('strong')
    const float2 = Number.parseFloat(entityStateValue?.state)
    lineChartCurrentValue.textContent = Number.isFinite(float2)
      ? formatLineChartValue(float2, entityDetailsComponent.properties?.statePrecision)
      : entityStateValue?.state || '--'
    lineChartUnitLabel = document.createElement('small')
    lineChartUnitLabel.textContent = String(entityAttributes.unit_of_measurement || '实时数值')
    lineChartCurrentVisualElement.append(lineChartCurrentValue, lineChartUnitLabel)
    entityStateControl.style.setProperty(
      '--hb-chart-current-color',
      lineChartContainer.style.getPropertyValue('--hb-chart-current-color') || '#68cc3e',
    )
    stateControlIcon.textContent = '●'
    stateControlValueLabel.textContent = '实时数据'
    entityDetailsCard.append(entityDetailsHeading, lineChartCurrentVisualElement, lineChartContainer)
  } else {
    if (isClimateEntity) {
      entityDetailsCard.append(
        entityDetailsHeading,
        ...(climateDeviceType === 'water-heater'
          ? [coverVisualControllerElement]
          : [climateVisualButton, coverVisualControllerElement]),
        ...(climateDeviceType !== 'water-heater' && waterHeaterExtensionControl ? [waterHeaterExtensionControl] : []),
      )
      entityDetailsDialog.classList.toggle(
        'has-related-extensions',
        climateDeviceType !== 'water-heater' && !!waterHeaterExtensionControl,
      )
    } else {
      if (isLightEntity) {
        const lightDetailsLayout = domElement(document, 'div', 'hb-light-details-layout')
        const lightDetailsPanel = document.createElement('section')
        lightDetailsPanel.className = 'hb-light-details-panel'
        lightDetailsPanel.append(...(coverVisualControllerElement ? [coverVisualControllerElement] : []))
        lightDetailsLayout.append(lightDetailsPanel, lightVisualButton)
        entityDetailsCard.append(entityDetailsHeading, lightDetailsLayout)
      } else {
        if (isSwitchEntity) {
          const switchDetailsLayout = document.createElement('div')
          switchDetailsLayout.className = 'hb-switch-details-layout'
          switchDetailsLayout.append(switchVisualButton)
          entityDetailsCard.append(entityDetailsHeading, switchDetailsLayout)
        } else {
          if (isCoverEntity) {
            const coverDetailsLayout = domElement(document, 'div', 'hb-cover-details-layout')
            const coverDetailsPanel = document.createElement('section')
            coverDetailsPanel.className = 'hb-cover-details-panel'
            coverDetailsPanel.append(...(coverVisualControllerElement ? [coverVisualControllerElement] : []))
            coverDetailsLayout.append(coverDetailsPanel, coverVisualButton)
            entityDetailsCard.append(entityDetailsHeading, coverDetailsLayout)
          } else {
            if (attributeList.childElementCount)
              entityDetailsCard.append(
                entityDetailsHeading,
                entityStateControl,
                ...(coverVisualControllerElement ? [coverVisualControllerElement] : []),
                attributeList,
              )
            else {
              const attributeEmptyHint = document.createElement('p')
              attributeEmptyHint.className = 'hb-entity-details-empty'
              attributeEmptyHint.textContent = '该实体暂无附加属性。'
              attributeList.replaceWith(attributeEmptyHint)
              entityDetailsCard.append(
                entityDetailsHeading,
                entityStateControl,
                ...(coverVisualControllerElement ? [coverVisualControllerElement] : []),
                attributeEmptyHint,
              )
            }
          }
        }
      }
    }
  }
  entityDetailsDialog.append(entityDetailsCard)
  const entityDetailsOverlay = document.createElement('div')
  entityDetailsOverlay.className =
    'hb-renderer-runtime-dialog-layer' + (this.options.editable ? '' : ' hb-runtime-no-select')
  entityDetailsOverlay.tabIndex = -1
  entityDetailsOverlay.dataset.runtimeDialogTheme = this.runtimeDialogTheme()
  entityDetailsOverlay.append(entityDetailsDialog)
  this.container.append(entityDetailsOverlay)
  this.detailsDialog = entityDetailsDialog
  const dialogScaleX = isClimateEntity
      ? 840
      : entityDetailsComponent.type === 'line-chart'
        ? 780
        : isLightEntity || isCoverEntity
          ? 760
          : isSwitchEntity
            ? 620
            : 460,
    dialogScaleY = isClimateEntity
      ? climateDeviceType !== 'water-heater' && waterHeaterExtensionControl
        ? 620
        : 540
      : isLightEntity || isCoverEntity
        ? 620
        : isSwitchEntity
          ? 500
          : 680
  this.registerRuntimeDialogScale(entityDetailsOverlay, entityDetailsDialog, dialogScaleX, dialogScaleY)
  let historyRefreshTimerId = 0
  if (entityDetailsComponent.type === 'line-chart' && lineChartContainer) {
    const refreshLineChart = () => {
        if (
          ((historyRefreshTimerId = 0),
          !lineChartContainer?.isConnected || this.detailsStateSync?.dialog !== entityDetailsDialog)
        )
          return
        const lineChartDetails = renderLineChartDetails(entityDetailsComponent, {
          states: this.states,
          history: this.historySeries,
          renderNamespace: this.renderNamespace,
        })
        lineChartContainer!.cleanupLineChartHover?.()
        lineChartContainer!.replaceWith(lineChartDetails)
        lineChartContainer = lineChartDetails
        lineChartCurrentVisualElement.style.setProperty(
          '--hb-chart-current-color',
          lineChartContainer.style.getPropertyValue('--hb-chart-current-color') || '#68cc3e',
        )
      },
      scheduleHistoryRefresh = (refreshDelayMs = 700) => {
        historyRefreshTimerId ||
          (historyRefreshTimerId = window.setTimeout(refreshLineChart, Math.max(0, Number(refreshDelayMs) || 0)))
      }
    this.detailsStateSync = {
      dialog: entityDetailsDialog,
      entityId: detailEntityIdText,
      refreshHistory: () => scheduleHistoryRefresh(0),
      apply: (chartState: any) => {
        const float3 = Number.parseFloat(chartState?.state)
        lineChartCurrentValue.textContent = Number.isFinite(float3)
          ? formatLineChartValue(float3, entityDetailsComponent.properties?.statePrecision)
          : chartState?.state || '--'
        lineChartUnitLabel.textContent = String(chartState?.attributes?.unit_of_measurement || '实时数值')
        lineChartStateLabelElement.textContent =
          chartState?.state == null || ['unknown', 'unavailable'].includes(chartState.state) ? '暂无数据' : '实时数据'
        lineChartContainer!.syncLineChartState?.(chartState)
        lineChartCurrentVisualElement.style.setProperty(
          '--hb-chart-current-color',
          lineChartContainer!.style.getPropertyValue('--hb-chart-current-color') || '#68cc3e',
        )
      },
    }
  } else {
    if (isToggleable && stateController) {
      const applyEntityState = (nextEntityState: any) => {
          if (
            ((currentEntityState = nextEntityState),
            isClimateEntity && createClimateControls && coverVisualControllerElement)
          ) {
            const climateStructureKey = climateControlStructureKey(
              detailEntityIdText,
              nextEntityState,
              climateDeviceType,
            )
            if (coverVisualControllerElement!.dataset.climateStructureKey !== climateStructureKey) {
              const climateControlsElement = createClimateControls!(nextEntityState)
              climateControlsElement.classList.toggle(
                'has-multiline-water-heater-extensions',
                coverVisualControllerElement!.classList.contains('has-multiline-water-heater-extensions'),
              )
              climateControlsElement.classList.add('is-runtime-hydrated')
              climateDeviceType === 'water-heater' &&
                climateVisualButton &&
                climateControlsElement.prepend(climateVisualButton)
              bathLightControl &&
                (climateControlsElement.append(bathLightControl), climateControlsElement.syncClimateGrid?.())
              waterHeaterExtensionControl &&
                climateDeviceType === 'water-heater' &&
                ((climateControlsElement.waterHeaterControlPanel || climateControlsElement).append(
                  waterHeaterExtensionControl,
                ),
                climateControlsElement.syncClimateGrid?.())
              coverVisualControllerElement!.replaceWith(climateControlsElement)
              coverVisualControllerElement = climateControlsElement
            }
          }
          nextEntityState?.state &&
            stateController(resolveEntityStateLabel(nextEntityState.state, nextEntityState.attributes), {
              unavailable: ['unknown', 'unavailable'].includes(nextEntityState.state),
            })
          coverVisualControllerElement?.syncLightState?.(nextEntityState)
          coverVisualControllerElement?.syncClimateState?.(nextEntityState)
        },
        entityHandlersByEntityId = new Map([[detailEntityIdText, [applyEntityState]]])
      if (
        (bathHeaterLightEntityId &&
          bathLightControl &&
          entityHandlersByEntityId.set(bathHeaterLightEntityId, [
            (bathLightStateArg) => bathLightControl.syncBathLightState?.(bathLightStateArg),
          ]),
        waterHeaterExtensionControl?.stateHandlers)
      ) {
        for (const [handlerEntityIdValue, handlerFn] of waterHeaterExtensionControl.stateHandlers)
          entityHandlersByEntityId.set(handlerEntityIdValue, handlerFn)
      }
      if (
        ((this.detailsStateSync = {
          dialog: entityDetailsDialog,
          handlers: entityHandlersByEntityId,
          refreshEntityCatalog: refreshCatalogFn,
        }),
        isClimateEntity && coverVisualControllerElement?.querySelector('.hb-climate-details-loading'))
      ) {
        const stopClimateLoadingWatch = () => {
          climateLoadingObserver?.disconnect()
          climateLoadingObserver = null
          window.clearTimeout(climateLoadingTimeoutId)
          climateLoadingTimeoutId = null
        }
        const syncClimateLoadingState = () => {
          const latestEntityState = this.states.get(detailEntityIdText),
            currentEntityStateValue = latestEntityState?.newState || latestEntityState
          currentEntityStateValue && applyEntityState(currentEntityStateValue)
          !coverVisualControllerElement?.querySelector('.hb-climate-details-loading') && stopClimateLoadingWatch()
        }
        climateLoadingObserver = new MutationObserver(syncClimateLoadingState)
        coverVisualControllerElement &&
          climateLoadingObserver.observe(coverVisualControllerElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class'],
          })
        climateLoadingTimeoutId = window.setTimeout(stopClimateLoadingWatch, 30000)
      }
    } else {
      if (isCoverEntity) {
        const coverHandlersByEntityId = new Map([
          [detailEntityIdText, [(coverStateArg: any) => coverVisualControllerElement?.syncCoverState?.(coverStateArg)]],
        ])
        airerLightEntityId && coverHandlersByEntityId.set(airerLightEntityId, [airerLightSync])
        positionEntityId &&
          coverHandlersByEntityId.set(positionEntityId, [
            (coverPositionArg) => coverVisualControllerElement?.syncCoverPositionState?.(coverPositionArg),
          ])
        positionCommandEntityId &&
          coverHandlersByEntityId.set(positionCommandEntityId, [
            (coverPositionCommandState) => {
              coverVisualControllerElement?.syncCoverPositionCommandState?.(coverPositionCommandState),
                positionEntityId || coverVisualControllerElement?.syncCoverPositionState?.(coverPositionCommandState)
            },
          ])
        motorEntityId &&
          coverHandlersByEntityId.set(motorEntityId, [
            (motorStateArg) => coverVisualControllerElement?.syncAirerMotorState?.(motorStateArg),
          ])
        this.detailsStateSync = {
          dialog: entityDetailsDialog,
          handlers: coverHandlersByEntityId,
        }
      }
    }
  }
  entityDetailsCloseButton.addEventListener('click', () => entityDetailsDialog.close())
  this.bindRuntimeDialogOutsideDismiss(entityDetailsOverlay, entityDetailsDialog, entityDetailsCard)
  bindRuntimeDialogEscape(entityDetailsDialog, () => entityDetailsDialog.close())
  entityDetailsDialog.addEventListener(
    'close',
    () => {
      window.clearTimeout(historyRefreshTimerId),
        window.clearInterval(toggleResetTimerId),
        (toggleResetTimerId = null),
        toggleResetResolve && toggleResetResolve(),
        (toggleResetResolve = null),
        climateLoadingObserver?.disconnect(),
        (climateLoadingObserver = null),
        window.clearTimeout(climateLoadingTimeoutId),
        (climateLoadingTimeoutId = null),
        coverVisualControllerElement?.cleanupLightDetails?.(),
        coverVisualControllerElement?.cleanupClimateDetails?.(),
        coverVisualControllerElement?.cleanupCoverDetails?.(),
        lineChartContainer?.cleanupLineChartHover?.(),
        this.clearRuntimeDialogScale(entityDetailsDialog),
        this.detailsDialog === entityDetailsDialog && (this.detailsDialog = null),
        this.detailsStateSync?.dialog === entityDetailsDialog && (this.detailsStateSync = null),
        entityDetailsOverlay.remove()
    },
    {
      once: true,
    },
  )
  showRuntimeDialog(entityDetailsDialog)
}

export function showPresenceDetails(
  this: PanelRenderer,
  presenceComponent: any,
  { preview: _isPresencePreview = false } = {},
) {
  const presenceEntityId = presenceComponent.bindings?.entity?.entityId
  if (!presenceEntityId) throw new Error('该控件没有关联实体。')
  this.closeRuntimeDialog()
  const sensorKind = ['presence', 'door-window', 'water-leak', 'smoke', 'natural-gas'].includes(
      presenceComponent.properties?.sensorKind,
    )
      ? presenceComponent.properties.sensorKind
      : 'presence',
    presencePresentationConfig = (
      {
        presence: {
          title: '人在检测',
          occupied: '有人',
          clear: '无人',
          unavailable: '传感器离线',
          unknown: '—',
          hintOccupied: '空间内检测到人',
          hintClear: '当前空间无人',
        },
        'door-window': {
          title: '门窗状态',
          occupied: '打开',
          clear: '关闭',
          unavailable: '传感器离线',
          unknown: '—',
          hintOccupied: '门窗当前已打开',
          hintClear: '门窗当前已关闭',
        },
        'water-leak': {
          title: '水浸检测',
          occupied: '检测到水浸',
          clear: '正常',
          unavailable: '传感器离线',
          unknown: '—',
          hintOccupied: '传感器检测到水浸',
          hintClear: '当前未检测到水浸',
        },
        smoke: {
          title: '烟雾检测',
          occupied: '检测到烟雾',
          alert: '烟雾告警',
          clear: '监测正常',
          warming: '预热中',
          testing: '自检中',
          fault: '设备故障',
          expired: '传感器寿命到期',
          dirty: '烟室积灰',
          unavailable: '传感器离线',
          unknown: '—',
          hintOccupied: '传感器检测到烟雾',
          hintAlert: '传感器检测到烟雾，请立即排查并通风',
          hintClear: '当前未检测到烟雾',
          hintWarming: '传感器正在预热，请稍候',
          hintTesting: '传感器正在自检，请稍候',
          hintFault: '传感器报告故障，请检查设备',
          hintExpired: '传感器寿命到期，请及时更换设备',
          hintDirty: '烟室积灰，请清洁传感器',
        },
        'natural-gas': {
          title: '天然气检测',
          occupied: '检测到天然气',
          alert: '天然气泄漏报警',
          clear: '监测正常',
          warming: '预热中',
          testing: '自检中',
          fault: '设备故障',
          expired: '传感器寿命到期',
          dirty: '烟室积灰',
          unavailable: '传感器离线',
          unknown: '—',
          hintOccupied: '传感器检测到天然气',
          hintAlert: '检测到天然气泄漏，请立即关闭气源并开窗通风',
          hintClear: '当前未检测到天然气泄漏',
          hintWarming: '传感器正在预热，请稍候',
          hintTesting: '传感器正在自检，请稍候',
          hintFault: '传感器报告故障，请检查设备',
          hintExpired: '传感器寿命到期，请及时更换设备',
          hintDirty: '传感器积灰，请清洁传感器',
        },
      } as any
    )[sensorKind]
  let presenceState = entityStateOrUnknown(this.states, presenceEntityId),
    historyPoints = this.historySeries.get(presenceEntityId)?.points || []
  const historyHours = Math.max(1, Math.min(168, Number(presenceComponent.properties?.historyHours || 24))),
    occupiedColor = String(
      presenceComponent.properties?.iconOnColor || presenceComponent.properties?.occupiedColor || '',
    ).toLowerCase(),
    clearColor = String(
      presenceComponent.properties?.iconColor || presenceComponent.properties?.clearColor || '',
    ).toLowerCase(),
    resolvePresencePresentation = (presenceStateInput: any, nowTimestamp = Date.now()) =>
      presenceSensorPresentation(presenceStateInput, 'auto', {
        ...presenceMotionEventConfigImpl(
          presenceEntityId,
          presenceStateInput,
          this.entityMetadata,
          this.states,
          presenceComponent.properties,
        ),
        sensorKind,
        now: nowTimestamp,
      }),
    resolvePresenceStateLabel = (presencePresentation: any) =>
      sensorKind === 'smoke' || sensorKind === 'natural-gas'
        ? String(presencePresentation?.label || presencePresentationConfig.unknown || '未知')
        : presencePresentationConfig[presencePresentation.key] || presencePresentationConfig.unknown,
    resolvePresenceStateHint = (presencePresentation: any) => {
      const presenceKey = String(presencePresentation?.key || 'unknown')
      if (presenceKey === 'unavailable') return '设备当前不可用'
      if (presenceKey === 'unknown') return ''
      if (presenceKey === 'occupied')
        return sensorKind === 'presence'
          ? presencePresentationConfig.hintOccupied
          : presencePresentationConfig.hintOccupied ||
              (sensorKind === 'natural-gas' || sensorKind === 'smoke' ? '传感器检测到异常' : '')
      if (presenceKey === 'clear')
        return (
          presencePresentationConfig.hintClear ||
          (sensorKind === 'presence'
            ? '当前空间无人'
            : sensorKind === 'door-window'
              ? '门窗当前已关闭'
              : sensorKind === 'water-leak'
                ? '当前未检测到水浸'
                : sensorKind === 'smoke'
                  ? '当前未检测到烟雾'
                  : '当前未检测到天然气泄漏')
        )
      const hintKey = 'hint' + presenceKey.charAt(0).toUpperCase() + presenceKey.slice(1)
      return presencePresentationConfig[hintKey] || ''
    },
    presenceDialog = document.createElement('dialog')
  presenceDialog.className = 'hb-entity-details-dialog presence-details'
  presenceDialog.dataset.sensorKind = sensorKind
  if (occupiedColor && !['#ffffff', '#fff'].includes(occupiedColor))
    presenceDialog.style.setProperty('--hb-presence-occupied', occupiedColor)
  if (clearColor && !['#758189'].includes(clearColor))
    presenceDialog.style.setProperty('--hb-presence-clear', clearColor)
  const presenceCard = domElement(document, 'div', 'hb-entity-details-card')
  const presenceHeading = domElement(document, 'div', 'hb-entity-details-heading')
  const presenceTitleRow = document.createElement('div'),
    presenceTitle = document.createElement('strong')
  presenceTitle.id = 'hb-presence-details-title'
  presenceTitle.textContent = componentDialogTitle(
    presenceComponent,
    presenceState.attributes?.friendly_name || presencePresentationConfig.title,
  )
  presenceDialog.setAttribute('aria-labelledby', presenceTitle.id)
  const presenceStateLabel = document.createElement('span')
  presenceTitleRow.append(presenceTitle, presenceStateLabel)
  const presenceCloseButton = document.createElement('button')
  presenceCloseButton.type = 'button'
  presenceCloseButton.textContent = '×'
  presenceCloseButton.setAttribute('aria-label', '关闭弹窗')
  presenceHeading.append(presenceTitleRow, presenceCloseButton)
  const presenceBody = domElement(document, 'div', 'hb-presence-details-body')
  const presenceVisualElement = domElement(document, 'section', 'hb-presence-details-visual')
  let presenceSensorElement: any = null
  if (sensorKind === 'presence') {
    const presenceSpaceElement = createPresenceSpaceElement(document)
    const presenceFloorElement = createPresenceFloorElement(document)
    const presencePersonElement = createPresencePersonElement(document)
    presenceVisualElement.append(presenceSpaceElement, presenceFloorElement, presencePersonElement)
  } else {
    presenceSensorElement = renderRegisteredComponent(
      {
        ...presenceComponent,
        position: {
          ...(presenceComponent.position || {}),
          width: 100,
          height: 100,
        },
      },
      {
        states: new Map([[presenceEntityId, presenceState]]),
        entityMetadata: this.entityMetadata,
        editable: false,
        previewState: 'auto',
        document: this.document,
      },
    )
    presenceSensorElement.classList.add('hb-presence-details-sensor')
    presenceVisualElement.append(presenceSensorElement)
  }
  const presenceStateLabelElement = document.createElement('strong'),
    presenceStateHint = document.createElement('small')
  presenceVisualElement.append(presenceStateLabelElement, presenceStateHint)
  const presenceMetricsSection = domElement(document, 'section', 'hb-presence-details-metrics')
  const createPresenceMetric = (metricLabel: any) => {
      const presenceMetricElement = document.createElement('div'),
        presenceMetricLabel = document.createElement('small')
      presenceMetricLabel.textContent = metricLabel
      const presenceMetricValueLabel = document.createElement('strong')
      return (
        presenceMetricElement.append(presenceMetricLabel, presenceMetricValueLabel),
        presenceMetricsSection.append(presenceMetricElement),
        presenceMetricValueLabel
      )
    },
    presenceDurationMetricElement = createPresenceMetric('当前状态持续'),
    presenceLastDetectedMetricElement = createPresenceMetric(
      sensorKind === 'presence'
        ? '最近检测到人'
        : sensorKind === 'natural-gas'
          ? '最近燃气告警'
          : sensorKind === 'smoke'
            ? '最近烟雾告警'
            : '最近触发',
    ),
    presenceAlertDurationVerb =
      sensorKind === 'presence'
        ? '有人'
        : sensorKind === 'natural-gas'
          ? '燃气告警'
          : sensorKind === 'smoke'
            ? '烟雾告警'
            : sensorKind === 'water-leak'
              ? '水浸'
              : sensorKind === 'door-window'
                ? '开启'
                : '异常',
    presenceOccupiedDurationMetricElement = createPresenceMetric(
      historyHours + ' 小时' + presenceAlertDurationVerb + '时长',
    ),
    presenceTimelineSection = document.createElement('section')
  presenceTimelineSection.className = 'hb-presence-details-timeline'
  const presenceTimelineHeading = document.createElement('div'),
    presenceTimelineTitle = document.createElement('strong')
  presenceTimelineTitle.textContent =
    sensorKind === 'presence' ? historyHours + ' 小时在家时间轴' : historyHours + ' 小时状态时间轴'
  const presenceTimelineHint = document.createElement('span')
  presenceTimelineHint.textContent = sensorKind === 'presence' ? '亮色为有人' : '高亮为触发状态'
  presenceTimelineHeading.append(presenceTimelineTitle, presenceTimelineHint)
  const presenceTimelineTrack = document.createElement('div'),
    presenceTimelineLabelsRow = document.createElement('div')
  presenceTimelineLabelsRow.innerHTML = '<span>' + historyHours + ' 小时前</span><span>现在</span>'
  presenceTimelineSection.append(presenceTimelineHeading, presenceTimelineTrack, presenceTimelineLabelsRow)
  presenceBody.append(presenceVisualElement, presenceMetricsSection, presenceTimelineSection)
  presenceCard.append(presenceHeading, presenceBody)
  presenceDialog.append(presenceCard)
  const formatPresenceTime = (timestamp: any) => {
      if (!Number.isFinite(timestamp)) return '--'
      const date = new Date(timestamp),
        todayDate = new Date(),
        sameDay =
          date.getFullYear() === todayDate.getFullYear() &&
          date.getMonth() === todayDate.getMonth() &&
          date.getDate() === todayDate.getDate(),
        formattedTime = sameDay ? PRESENCE_TIME_FORMATTER.format(date) : PRESENCE_DATE_TIME_FORMATTER.format(date)
      return sameDay ? '今天 ' + formattedTime : formattedTime.replace(/\//g, '-')
    },
    refreshPresence = () => {
      const historyBuckets = presenceHistoryBuckets(historyPoints, presenceState, Date.now(), historyHours, 48, {
        ...presenceMotionEventConfigImpl(
          presenceEntityId,
          presenceState,
          this.entityMetadata,
          this.states,
          presenceComponent.properties,
        ),
        sensorKind,
      })
      const presenceBucketLabels: Record<string, string> = {
        occupied: sensorKind === 'presence' ? '有人' : '触发',
        alert: sensorKind === 'natural-gas' ? '燃气泄漏' : sensorKind === 'smoke' ? '烟雾告警' : '告警',
        clear: sensorKind === 'presence' ? '无人' : '正常',
        warming: '预热中',
        testing: '自检中',
        fault: '设备故障',
        expired: '寿命到期',
        dirty: '烟室积灰',
        unavailable: '离线',
        unknown: '未知',
      }
      presenceTimelineTrack.replaceChildren(
        ...historyBuckets.map((bucketState, bucketIndex) => {
          const timelineBucketElement = domElement(document, 'i', 'is-' + bucketState)
          const minutesSince = Math.round(
            (historyHours * 60 * (historyBuckets.length - bucketIndex - 1)) / historyBuckets.length,
          )
          return (
            (timelineBucketElement.title =
              (minutesSince ? minutesSince + ' 分钟前' : '现在') +
              '：' +
              (presenceBucketLabels[bucketState] || bucketState)),
            timelineBucketElement
          )
        }),
      )
      const occupiedBucketCount = historyBuckets.filter(
          (bucketValue) => bucketValue === 'occupied' || bucketValue === 'alert',
        ).length,
        averageMinutes = Math.round((historyHours * 60 * occupiedBucketCount) / Math.max(1, historyBuckets.length))
      presenceOccupiedDurationMetricElement.textContent =
        averageMinutes >= 60
          ? Math.floor(averageMinutes / 60) + ' 小时 ' + (averageMinutes % 60) + ' 分钟'
          : averageMinutes + ' 分钟'
    },
    resolveLastDetected = () => {
      const presenceMotionEventConfig = presenceMotionEventConfigImpl(
          presenceEntityId,
          presenceState,
          this.entityMetadata,
          this.states,
          presenceComponent.properties,
        ),
        presencePoints = historyPoints
          .map((rawHistoryPoint: any) => {
            const historyEventType =
              rawHistoryPoint?.event_type ?? rawHistoryPoint?.eventType ?? rawHistoryPoint?.attributes?.event_type
            return {
              timestamp: Date.parse(rawHistoryPoint?.timestamp),
              state: {
                state: rawHistoryPoint?.value,
                attributes: {
                  ...(rawHistoryPoint?.attributes && typeof rawHistoryPoint.attributes === 'object'
                    ? rawHistoryPoint.attributes
                    : {}),
                  ...(historyEventType != null && String(historyEventType).trim()
                    ? { event_type: String(historyEventType) }
                    : {}),
                },
              },
            }
          })
          .filter(
            (historyPoint: any) =>
              Number.isFinite(historyPoint.timestamp) &&
              ['occupied', 'alert'].includes(
                presenceSensorPresentation(
                  {
                    state: historyPoint?.state?.state,
                    lastChanged: new Date(historyPoint.timestamp).toISOString(),
                  },
                  'auto',
                  {
                    ...presenceMotionEventConfig,
                    sensorKind,
                    now: historyPoint.timestamp,
                    noMotionSeconds: null as any,
                    noMotionStateTimestamp: null as any,
                  },
                ).key,
              ),
          ),
        lastDetectedTimestamp = presenceStateTimestamp(presenceState)
      return (
        ['occupied', 'alert'].includes(resolvePresencePresentation(presenceState).key) &&
          Number.isFinite(lastDetectedTimestamp) &&
          presencePoints.push({
            timestamp: lastDetectedTimestamp,
          }),
        presencePoints.length ? Math.max(...presencePoints.map((presencePoint: any) => presencePoint.timestamp)) : null
      )
    },
    applyPresenceState = (presenceStateValue: any) => {
      presenceState = presenceStateValue || presenceState
      const presencePresentation = resolvePresencePresentation(presenceState),
        stateTimestamp = presenceStateTimestamp(presenceState),
        stateLabel = resolvePresenceStateLabel(presencePresentation),
        stateHint = resolvePresenceStateHint(presencePresentation),
        presenceTone = String(presencePresentation.tone || 'muted')
      presenceDialog.dataset.presenceState = presencePresentation.key
      presenceDialog.dataset.sensorState = presencePresentation.key
      presenceDialog.dataset.tone = presenceTone
      presenceVisualElement.className = [
        'hb-presence-details-visual',
        ...presenceSensorStateClassNames(sensorKind, presencePresentation),
      ].join(' ')
      presenceVisualElement.dataset.tone = presenceTone
      presenceVisualElement.classList.toggle('is-halo-hidden', presenceComponent.properties?.haloVisible === false)
      presenceStateLabel.textContent = stateLabel
      presenceStateLabel.dataset.tone = presenceTone
      presenceStateLabel.classList.toggle('is-on', presencePresentation.key === 'occupied')
      presenceStateLabelElement.textContent = stateLabel
      presenceStateLabelElement.dataset.tone = presenceTone
      presenceStateHint.textContent = stateHint
      presenceSensorElement?.setAttribute(
        'aria-label',
        (
          {
            'door-window': '门窗传感器',
            'water-leak': '水浸传感器',
            smoke: '烟雾传感器',
            'natural-gas': '天然气传感器',
          } as any
        )[sensorKind] +
          '：' +
          stateLabel,
      )
      if (presenceSensorElement) {
        const presenceSensorBaseClass = (
          {
            'door-window': 'hb-door-window-sensor',
            'water-leak': 'hb-water-leak-sensor',
            smoke: 'hb-smoke-sensor',
            'natural-gas': 'hb-natural-gas-sensor',
          } as any
        )[sensorKind]
        presenceSensorElement.className = [
          presenceSensorBaseClass,
          ...presenceSensorStateClassNames(sensorKind, presencePresentation),
          'hb-presence-details-sensor',
        ].join(' ')
        presenceSensorElement.dataset.sensorState = presencePresentation.key
        presenceSensorElement.dataset.sensorTone = presenceTone
      }
      presenceDurationMetricElement.textContent = ['unknown', 'unavailable'].includes(presencePresentation.key)
        ? '--'
        : formatPresenceDuration(stateTimestamp)
      presenceLastDetectedMetricElement.textContent = formatPresenceTime(resolveLastDetected())
      refreshPresence()
    },
    refreshPresenceFromStore = () => applyPresenceState(entityStateOrUnknown(this.states, presenceEntityId))
  applyPresenceState(presenceState)
  const motionEventConfig = presenceMotionEventConfigImpl(
      presenceEntityId,
      presenceState,
      this.entityMetadata,
      this.states,
      presenceComponent.properties,
    ),
    presenceHandlersByEntityId = new Map([[presenceEntityId, [applyPresenceState]]])
  for (const companionEntityId of motionEventConfig.companionEntityIds)
    presenceHandlersByEntityId.set(companionEntityId, [refreshPresenceFromStore])
  const motionPollTimer = motionEventConfig.motionEvent ? window.setInterval(refreshPresenceFromStore, 1000) : null,
    presenceOverlay = document.createElement('div')
  presenceOverlay.className =
    'hb-renderer-runtime-dialog-layer' + (this.options.editable ? '' : ' hb-runtime-no-select')
  presenceOverlay.tabIndex = -1
  presenceOverlay.dataset.runtimeDialogTheme = this.runtimeDialogTheme()
  presenceOverlay.append(presenceDialog)
  this.container.append(presenceOverlay)
  this.detailsDialog = presenceDialog
  this.detailsStateSync = {
    dialog: presenceDialog,
    entityId: presenceEntityId,
    // 历史数据异步刷新后重算时间轴与占用时长，避免弹窗停留在打开时的快照。
    refreshHistory: () => {
      historyPoints = this.historySeries.get(presenceEntityId)?.points || []
      refreshPresenceFromStore()
    },
    handlers: presenceHandlersByEntityId,
  }
  this.registerRuntimeDialogScale(presenceOverlay, presenceDialog, 760, 560)
  presenceCloseButton.addEventListener('click', () => presenceDialog.close())
  this.bindRuntimeDialogOutsideDismiss(presenceOverlay, presenceDialog, presenceCard)
  bindRuntimeDialogEscape(presenceDialog, () => presenceDialog.close())
  presenceDialog.addEventListener(
    'close',
    () => {
      motionPollTimer && window.clearInterval(motionPollTimer),
        this.clearRuntimeDialogScale(presenceDialog),
        this.detailsDialog === presenceDialog && (this.detailsDialog = null),
        this.detailsStateSync?.dialog === presenceDialog && (this.detailsStateSync = null),
        presenceOverlay.remove()
    },
    {
      once: true,
    },
  )
  showRuntimeDialog(presenceDialog)
}

export function showVacuumDetails(
  this: PanelRenderer,
  vacuumComponent: any,
  { preview: isVacuumPreview = false, interaction3d: interaction3dInstance = null }: any = {},
) {
  const vacuumEntityId = vacuumComponent.bindings?.entity?.entityId
  if (!vacuumEntityId) throw new Error('该扫地机器人控件没有关联实体。')
  const selectedRelatedEntityIds = selectedRelatedEntityIdsImpl(vacuumComponent)
  this.closeRuntimeDialog()
  const vacuumState = this.states.get(vacuumEntityId)
  let vacuumStateOptions = vacuumState?.newState ||
    vacuumState || {
      state: 'unknown',
      attributes: {} as Record<string, any>,
    }
  const vacuumDialog: ComponentDialogElement = document.createElement('dialog')
  vacuumDialog.className = 'hb-entity-details-dialog vacuum-details'
  interaction3dInstance && vacuumDialog.classList.add('i3d-vacuum-details')
  const vacuumCard = document.createElement('div')
  vacuumCard.className = 'hb-entity-details-card'
  vacuumCard.classList.add('hb-vacuum-details-card')
  const vacuumHeading = domElement(document, 'div', 'hb-entity-details-heading')
  const vacuumTitleRow = document.createElement('div'),
    vacuumTitle = document.createElement('strong'),
    vacuumTitleText =
      String(vacuumStateOptions.attributes?.friendly_name || '扫地机器人').replace(/^\d+/, '') || '扫地机器人'
  vacuumTitle.id = 'hb-vacuum-details-title'
  vacuumTitle.textContent = componentDialogTitle(vacuumComponent, vacuumTitleText)
  vacuumDialog.setAttribute('aria-labelledby', vacuumTitle.id)
  const vacuumSubtitleLabel = domElement(document, 'span', 'hb-vacuum-details-subtitle')
  const vacuumCloseButton = document.createElement('button')
  vacuumCloseButton.type = 'button'
  vacuumCloseButton.setAttribute('aria-label', '关闭扫地机器人详情')
  vacuumCloseButton.textContent = '×'
  vacuumTitleRow.append(vacuumTitle, vacuumSubtitleLabel)
  vacuumHeading.append(vacuumTitleRow)
  // 3D 聚焦弹窗靠点外部 / Esc 关闭，标题栏不放关闭按钮（否则会挤在标题与机身缩略图中间）。
  interaction3dInstance || vacuumHeading.append(vacuumCloseButton)
  const vacuumLayout = domElement(document, 'div', 'hb-vacuum-details-layout')
  // 内容滚动体：矮视口/多扩展控制时只滚内容，标题栏保持可见（见 renderer.css）。
  const vacuumPopupBody = domElement(document, 'div', 'i3d-vacuum-popup-body')
  const vacuumOverviewSection = domElement(document, 'section', 'hb-vacuum-details-overview')
  const vacuumVisualElement = domElement(document, 'div', 'hb-vacuum-visual')
  const vacuumBatteryRingElement = domElement(document, 'div', 'hb-vacuum-battery-ring')
  const vacuumRobotElement = domElement(document, 'div', 'hb-vacuum-robot')
  const vacuumLidarElement = domElement(document, 'i', 'hb-vacuum-robot-lidar')
  const vacuumSensorElement = domElement(document, 'i', 'hb-vacuum-robot-sensor')
  const vacuumBumperElement = domElement(document, 'i', 'hb-vacuum-robot-bumper')
  const vacuumBrushElement = domElement(document, 'i', 'hb-vacuum-robot-brush')
  const vacuumMopLeftElement = domElement(document, 'i', 'hb-vacuum-robot-mop left')
  const vacuumMopRightElement = document.createElement('i')
  vacuumMopRightElement.className = 'hb-vacuum-robot-mop right'
  vacuumRobotElement.append(
    vacuumLidarElement,
    vacuumSensorElement,
    vacuumBumperElement,
    vacuumBrushElement,
    vacuumMopLeftElement,
    vacuumMopRightElement,
  )
  const vacuumBatteryElement = domElement(document, 'div', 'hb-vacuum-battery')
  const vacuumBatteryPercentLabel = document.createElement('strong'),
    vacuumBatteryCaption = document.createElement('small')
  vacuumBatteryCaption.textContent = '电量'
  vacuumBatteryElement.append(vacuumBatteryPercentLabel, vacuumBatteryCaption)
  vacuumBatteryRingElement.append(vacuumRobotElement)
  const vacuumStatusLabel = domElement(document, 'span', 'hb-vacuum-visual-status')
  // 栈 D（3D）：标题右上角只挂机器人+电量角标；加专用 class，避免标题 > div 样式误套。
  if (interaction3dInstance) {
    vacuumVisualElement.classList.add('i3d-vacuum-visual')
    vacuumVisualElement.append(vacuumBatteryRingElement, vacuumBatteryElement)
    vacuumHeading.append(vacuumVisualElement)
  } else {
    vacuumVisualElement.append(vacuumBatteryRingElement, vacuumStatusLabel)
    vacuumHeading.append(vacuumBatteryElement)
    vacuumOverviewSection.append(vacuumVisualElement)
  }
  const vacuumStatsElement = domElement(document, 'div', 'hb-vacuum-details-stats')
  const createVacuumStat = (statLabel: any, statIcon: any) => {
      const vacuumStatElement = document.createElement('div'),
        vacuumStatValueLabel = document.createElement('span')
      vacuumStatValueLabel.className = 'hb-vacuum-details-stat-value'
      const vacuumStatIcon = document.createElement('i')
      vacuumStatIcon.append(createUiIcon(document, statIcon))
      vacuumStatIcon.setAttribute('aria-hidden', 'true')
      const vacuumStatNumberLabel = document.createElement('strong'),
        vacuumStatLabel = document.createElement('small')
      return (
        (vacuumStatLabel.textContent = statLabel),
        vacuumStatValueLabel.append(vacuumStatIcon, vacuumStatNumberLabel),
        vacuumStatElement.append(vacuumStatValueLabel, vacuumStatLabel),
        vacuumStatsElement.append(vacuumStatElement),
        vacuumStatNumberLabel
      )
    },
    vacuumAreaStatElement = createVacuumStat('本次面积', 'ruler-square'),
    vacuumTimeStatElement = createVacuumStat('清扫时长', 'timer-outline')
  vacuumOverviewSection.append(vacuumStatsElement)
  const vacuumControlsSection = domElement(document, 'section', 'hb-vacuum-details-controls')
  const vacuumActions = domElement(document, 'div', 'hb-vacuum-details-actions')
  const createVacuumAction = (actionTitle: any, descriptionText: any, actionIconValue: any, actionServiceName: any) => {
      const vacuumActionButton = document.createElement('button')
      vacuumActionButton.type = 'button'
      vacuumActionButton.dataset.service = actionServiceName
      vacuumActionButton.disabled = isVacuumPreview
      const vacuumActionIcon = document.createElement('i')
      vacuumActionIcon.append(createUiIcon(document, actionIconValue))
      vacuumActionIcon.setAttribute('aria-hidden', 'true')
      const vacuumActionContentWrapper = document.createElement('span'),
        vacuumActionNameLabel = document.createElement('strong')
      vacuumActionNameLabel.textContent = actionTitle
      const vacuumActionDescriptionLabel = document.createElement('small')
      return (
        (vacuumActionDescriptionLabel.textContent = descriptionText),
        vacuumActionContentWrapper.append(vacuumActionNameLabel, vacuumActionDescriptionLabel),
        vacuumActionButton.append(vacuumActionIcon, vacuumActionContentWrapper),
        vacuumActions.append(vacuumActionButton),
        {
          button: vacuumActionButton,
          name: vacuumActionNameLabel,
          description: vacuumActionDescriptionLabel,
        }
      )
    },
    vacuumActionDefs = [
      ['start', '开始清扫', '启动全屋任务', 'play'],
      ['pause', '暂停', '保留当前进度', 'pause'],
      ['stop', '停止', '结束当前任务', 'stop'],
      ['return_to_base', '回充', '返回充电座', 'home-import-outline'],
      ['locate', '定位', '让设备发出声音', 'crosshairs-gps'],
      ['clean_spot', '局部清扫', '清扫当前位置', 'target'],
    ],
    vacuumActionsByService = new Map(
      vacuumActionDefs.map(([actionKey, actionLabel, actionGlyph, actionDescription]) => [
        actionKey,
        createVacuumAction(actionLabel, actionGlyph, actionDescription, actionKey),
      ]),
    ),
    startAction = vacuumActionsByService.get('start'),
    pauseAction = vacuumActionsByService.get('pause'),
    stopAction = vacuumActionsByService.get('stop'),
    returnToBaseAction = vacuumActionsByService.get('return_to_base'),
    locateAction = vacuumActionsByService.get('locate'),
    cleanSpotAction = vacuumActionsByService.get('clean_spot')
  vacuumControlsSection.append(vacuumActions)
  const normalizeActionKey = (rawActionValue: any) =>
      String(rawActionValue || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, ''),
    // 清洁模式：前四键是「机器人形态」的老值，后五键是石头机型才补齐的`cleaning_mode` 选项（vacuum / vac_and_mop / mop / smart_mode / custom）。两套并存：不同机型上报的词表不一样，缺哪套就回落成原始值。
    cleaningModeLabels = {
      sweeping: '扫地',
      mopping: '拖地',
      sweeping_and_mopping: '扫拖同步',
      mopping_after_sweeping: '先扫后拖',
      vacuum: '仅吸尘',
      vac_and_mop: '吸尘和拖地',
      mop: '仅拖地',
      smart_mode: '智能清洁',
      custom: '自定义',
    },
    suctionLevelLabels = {
      silent: '静音',
      quiet: '静音',
      standard: '标准',
      strong: '强力',
      turbo: '超强',
      // 石头机型吸力档：`balanced/max/max_plus` 是三档，`smart_mode` 是「智能计划」而不是「智能清洁」—— 两个表里同名词的中文不同，别合并。
      balanced: '均衡',
      max: '最大',
      max_plus: '超速',
      off: '关闭',
      smart_mode: '智能计划',
      custom: '自定义',
    },
    createVacuumOption = ({
      label: optionLabelText,
      detail: optionDetailText,
      labels: optionLabelMap,
      onSelect: onOptionSelect,
    }: any) => {
      const vacuumOptionGroupSection = domElement(document, 'section', 'hb-vacuum-details-option-group')
      const vacuumOptionHeading = document.createElement('div'),
        vacuumOptionTitle = document.createElement('strong')
      vacuumOptionTitle.textContent = optionLabelText
      const vacuumOptionDetailLabel = document.createElement('small')
      vacuumOptionDetailLabel.textContent = optionDetailText
      vacuumOptionHeading.append(vacuumOptionTitle, vacuumOptionDetailLabel)
      const vacuumOptionsContainer = domElement(document, 'div', 'hb-vacuum-details-options')
      let vacuumOptionEntries: any = [],
        cachedOptionSignature = ''
      const syncVacuumOptions = (currentValueText: any, optionItems: any, isOptionSupported = true) => {
        const optionSignature = JSON.stringify(optionItems)
        cachedOptionSignature !== optionSignature &&
          ((cachedOptionSignature = optionSignature),
          (vacuumOptionEntries = optionItems.map((optionItem: any) => {
            const optionKey = normalizeActionKey(optionItem),
              vacuumOptionButton = document.createElement('button')
            return (
              (vacuumOptionButton.type = 'button'),
              (vacuumOptionButton.textContent = optionLabelMap[optionKey] || String(optionItem)),
              vacuumOptionButton.addEventListener('click', () => onOptionSelect(optionItem)),
              {
                button: vacuumOptionButton,
                key: optionKey,
              }
            )
          })),
          vacuumOptionsContainer.replaceChildren(
            ...vacuumOptionEntries.map((optionEntryItem: any) => optionEntryItem.button),
          ))
        vacuumOptionGroupSection.hidden = !vacuumOptionEntries.length
        const currentOptionKey = normalizeActionKey(currentValueText)
        for (const { button: optionButtonElement, key: optionButtonKey } of vacuumOptionEntries) {
          optionButtonElement.classList.toggle('active', optionButtonKey === currentOptionKey)
          optionButtonElement.dataset.unsupported = String(!isOptionSupported)
          optionButtonElement.disabled =
            isVacuumPreview || isVacuumBusy || !vacuumStatusImpl(vacuumStateOptions).available || !isOptionSupported
        }
      }
      return (
        vacuumOptionGroupSection.append(vacuumOptionHeading, vacuumOptionsContainer),
        vacuumControlsSection.append(vacuumOptionGroupSection),
        {
          group: vacuumOptionGroupSection,
          sync: syncVacuumOptions,
        }
      )
    },
    candidateCleaningModeEntityId =
      'select.' + vacuumEntityId.slice(vacuumEntityId.indexOf('.') + 1) + '_cleaning_mode',
    cleaningModeEntityRecord = relatedDeviceEntity(
      this.entityMetadata,
      vacuumEntityId,
      'select',
      'cleaning_mode',
      candidateCleaningModeEntityId,
    ),
    cleaningModeEntityId = String(cleaningModeEntityRecord?.entityId || ''),
    cleaningModeState = cleaningModeEntityId ? this.states.get(cleaningModeEntityId) : null
  let cleaningModeStateValue = cleaningModeState?.newState || cleaningModeState || null
  const vacuumBatteryEntity = relatedVacuumBatteryEntity(this.entityMetadata, this.states, vacuumEntityId),
    batteryEntityId = String(vacuumBatteryEntity?.entityId || ''),
    batteryState = batteryEntityId ? this.states.get(batteryEntityId) : null
  let batteryStateValue = batteryState?.newState || batteryState || null,
    modeOptionSync: any = null
  const syncCleaningMode = (cleaningModeStateArg: any) => {
    cleaningModeStateArg &&
      ((cleaningModeStateValue = cleaningModeStateArg.newState || cleaningModeStateArg), syncCleaningModeOptions())
  }
  let isVacuumBusy = false,
    vacuumActionGeneration = 0
  const setVacuumPending = (interaction3dInstanceIsPending: any) => {
      isVacuumBusy = interaction3dInstanceIsPending
      vacuumControlsSection.classList.toggle('is-pending', interaction3dInstanceIsPending)
      for (const controlButton of vacuumControlsSection.querySelectorAll<HTMLButtonElement>(
        ':scope > .hb-vacuum-details-actions button, :scope > .hb-vacuum-details-option-group button',
      ))
        controlButton.disabled =
          isVacuumPreview ||
          interaction3dInstanceIsPending ||
          !vacuumStatusImpl(vacuumStateOptions).available ||
          controlButton.dataset.unsupported === 'true'
    },
    callVacuumService = async (
      targetDomain: any,
      targetService: any,
      targetEntityId: any,
      callVacuumServiceServicePayload: any,
      pendingError: any = null,
      stateApplier = applyVacuumState,
      appliedState = vacuumStateOptions,
    ) => {
      // 关闭弹窗时递增代际令牌：在途指令回来后不再回滚/报错到已卸载的 DOM，pending 也由关闭流程统一归位。
      const actionGeneration = vacuumActionGeneration
      if (
        actionGeneration !== vacuumActionGeneration ||
        isVacuumPreview ||
        isVacuumBusy ||
        !vacuumStatusImpl(vacuumStateOptions).available
      )
        return false
      pendingError && stateApplier(pendingError)
      setVacuumPending(true)
      try {
        await this.callEntityService(targetDomain, targetService, targetEntityId, callVacuumServiceServicePayload)
        return true
      } catch (vacuumServiceError: any) {
        if (actionGeneration === vacuumActionGeneration) {
          pendingError && stateApplier(appliedState)
          this.options.onError?.(vacuumServiceError)
        }
        return false
      } finally {
        actionGeneration === vacuumActionGeneration && setVacuumPending(false)
      }
    },
    hasCleaningModeEntity = !!cleaningModeEntityId
  modeOptionSync = createVacuumOption({
    label: '清洁模式',
    detail: hasCleaningModeEntity ? '选择本次任务方式' : '当前设备未提供模式切换实体',
    labels: cleaningModeLabels,
    onSelect: async (selectedModeValue: any) => {
      const confirmedCleaningMode = cleaningModeStateValue
      if (
        !hasCleaningModeEntity ||
        !confirmedCleaningMode ||
        ['unknown', 'unavailable'].includes(confirmedCleaningMode.state)
      )
        return
      const cleaningModeOptions = {
        ...confirmedCleaningMode,
        state: selectedModeValue,
      }
      await callVacuumService(
        'select',
        'select_option',
        cleaningModeEntityId,
        {
          option: selectedModeValue,
        },
        cleaningModeOptions,
        syncCleaningMode,
        confirmedCleaningMode,
      )
    },
  })
  const fanSpeedOptionElement = createVacuumOption({
      label: '吸力',
      detail: '按地面情况调节',
      labels: suctionLevelLabels,
      onSelect: async (selectedFanSpeed: any) => {
        const vacuumAttributesSource = vacuumStateOptions,
          suctionLevelOptions = {
            ...vacuumAttributesSource,
            attributes: {
              ...(vacuumAttributesSource.attributes || {}),
              fan_speed: selectedFanSpeed,
              suction_level: selectedFanSpeed,
            },
          }
        await callVacuumService(
          'vacuum',
          'set_fan_speed',
          vacuumEntityId,
          {
            fan_speed: selectedFanSpeed,
          },
          suctionLevelOptions,
        )
      },
    }),
    syncCleaningModeOptions = () => {
      const vacuumAttributes = vacuumStateOptions.attributes || {},
        cleaningModeList = cleaningModeStateValue?.attributes?.options ?? vacuumAttributes.cleaning_mode_list
      modeOptionSync.sync(
        cleaningModeStateValue?.state || vacuumAttributes.cleaning_mode,
        Array.isArray(cleaningModeList) ? cleaningModeList : [],
        hasCleaningModeEntity &&
          !!cleaningModeStateValue &&
          !['unknown', 'unavailable'].includes(cleaningModeStateValue.state),
      )
      const fanSpeedList = vacuumAttributes.fan_speed_list?.length
        ? vacuumAttributes.fan_speed_list
        : vacuumAttributes.suction_level_list
      fanSpeedOptionElement.sync(
        vacuumAttributes.fan_speed || vacuumAttributes.suction_level,
        Array.isArray(fanSpeedList) ? fanSpeedList : [],
      )
    },
    vacuumExtensionControls =
      selectedRelatedEntityIds !== null
        ? this.createWaterHeaterExtensionControls(vacuumEntityId, {
            component: vacuumComponent,
            interactive: !isVacuumPreview,
            excludedEntityIds: [cleaningModeEntityId, batteryEntityId].filter(Boolean),
          })
        : null,
    vacuumWarningNote = document.createElement('p')
  vacuumWarningNote.className = 'hb-vacuum-details-warning'
  vacuumControlsSection.append(vacuumWarningNote)
  vacuumPopupBody.append(vacuumOverviewSection, vacuumControlsSection)
  interaction3dInstance?.extrasHost && vacuumPopupBody.append(interaction3dInstance.extrasHost)
  vacuumLayout.append(vacuumPopupBody)
  vacuumCard.append(vacuumHeading, vacuumLayout)
  vacuumExtensionControls &&
    (vacuumCard.append(vacuumExtensionControls), vacuumDialog.classList.add('has-related-extensions'))
  vacuumDialog.append(vacuumCard)
  const statusEntities =
      interaction3dInstance?.statusEntities || relatedVacuumStatusEntities(this.entityMetadata, vacuumEntityId),
    statesByEntityId = new Map(
      statusEntities.map((statusEntity: any) => [statusEntity.entityId, this.states.get(statusEntity.entityId)]),
    ),
    resolveVacuumStatus = (vacuumStateInput: any) =>
      vacuumStatusImpl(
        vacuumStateInput,
        statusEntities.map((statusEntityEntry: any) => ({
          ...statusEntityEntry,
          state: statesByEntityId.get(statusEntityEntry.entityId),
        })),
      ),
    formatVacuumNumber = (numericValue: any, fallbackValue = '--') =>
      numericValue != null && String(numericValue).trim() !== '' && Number.isFinite(Number(numericValue))
        ? Number(numericValue)
        : fallbackValue,
    markVacuumValue = (element: any, tone: string, kind = 'number') => {
      element.classList.add('i3d-value')
      element.dataset.tone = tone
      element.dataset.kind = kind
    },
    syncBatteryValue = () => {
      const batteryPercent = resolveVacuumStatus(vacuumStateOptions).available
        ? vacuumBatteryPercent(vacuumStateOptions, batteryStateValue)
        : null
      vacuumBatteryPercentLabel.textContent = batteryPercent === null ? '--' : Math.round(batteryPercent) + '%'
      const batteryTone =
        batteryPercent === null
          ? 'muted'
          : batteryPercent <= 20
            ? 'danger'
            : batteryPercent <= 40
              ? 'warning'
              : 'positive'
      vacuumBatteryElement.dataset.tone = batteryTone
      markVacuumValue(vacuumBatteryPercentLabel, batteryTone)
    },
    syncBatteryState = (batteryStateArg: any) => {
      batteryStateValue = batteryStateArg || batteryStateValue
      syncBatteryValue()
    }
  function applyVacuumState(nextVacuumState: any) {
    if (!nextVacuumState) return
    nextVacuumState = nextVacuumState.newState || nextVacuumState
    vacuumStateOptions = nextVacuumState
    setVacuumPending(isVacuumBusy)
    const vacuumStateAttributes = nextVacuumState.attributes || {},
      vacuumStatus = resolveVacuumStatus(nextVacuumState),
      vacuumStatusText = vacuumStatus.status === '等待状态' ? '—' : vacuumStatus.status,
      active = vacuumStatus.active,
      paused = vacuumStatus.paused,
      returning = vacuumStatus.returning,
      cleaningModeKey = normalizeActionKey(vacuumStateAttributes.cleaning_mode),
      isSweepingMode = ['sweeping', 'sweeping_and_mopping', 'mopping_after_sweeping'].includes(cleaningModeKey),
      isMoppingMode = ['mopping', 'sweeping_and_mopping', 'mopping_after_sweeping'].includes(cleaningModeKey),
      supportedActionSet = new Set(vacuumSupportedActions(nextVacuumState))
    for (const [actionKeyName, actionRecord] of vacuumActionsByService)
      actionRecord.button.hidden =
        !supportedActionSet.has(actionKeyName) || !!(interaction3dInstance && actionKeyName === 'clean_spot')
    const visibleActions = [...vacuumActionsByService.values()].filter(
        (filteredAction) => !filteredAction.button.hidden,
      ),
      visibleActionCount = visibleActions.length
    vacuumActions.hidden = visibleActionCount === 0
    vacuumActions.classList.toggle('has-many-actions', visibleActionCount > 3)
    for (const actionItem of vacuumActionsByService.values())
      actionItem.button.classList.remove('is-last-row-pair', 'is-last-row-single')
    const lastRowActionCount = visibleActionCount % 3 || Math.min(visibleActionCount, 3)
    if (lastRowActionCount === 2) {
      for (const lastRowAction of visibleActions.slice(-2)) lastRowAction.button.classList.add('is-last-row-pair')
    } else lastRowActionCount === 1 && visibleActions.at(-1)?.button.classList.add('is-last-row-single')
    vacuumSubtitleLabel.textContent = vacuumStatusText
    vacuumSubtitleLabel.classList.toggle('is-active', active && !paused)
    markVacuumValue(
      vacuumSubtitleLabel,
      !vacuumStatus.available
        ? 'muted'
        : /error|failed|fault|故障/.test(
              String(vacuumStateAttributes.state || nextVacuumState.state || vacuumStatus.status || '').toLowerCase(),
            )
          ? 'danger'
          : paused
            ? 'warning'
            : active
              ? 'positive'
              : returning
                ? 'info'
                : 'muted',
      'state',
    )
    vacuumStatusLabel.textContent = vacuumStatusText
    syncBatteryValue()
    vacuumVisualElement.classList.toggle('is-working', vacuumStatus.moving)
    vacuumVisualElement.classList.toggle('is-paused', paused)
    vacuumVisualElement.classList.toggle('is-returning', returning)
    vacuumVisualElement.classList.toggle('is-sweeping', isSweepingMode)
    vacuumVisualElement.classList.toggle('is-mopping', isMoppingMode)
    const vacuumAreaValue = formatVacuumNumber(vacuumStateAttributes.cleaned_area),
      vacuumTimeValue = formatVacuumNumber(vacuumStateAttributes.cleaning_time)
    vacuumAreaStatElement.textContent = vacuumAreaValue + ' m²'
    vacuumTimeStatElement.textContent = vacuumTimeValue + ' min'
    markVacuumValue(
      vacuumAreaStatElement,
      typeof vacuumAreaValue === 'number' && vacuumAreaValue > 0 ? 'active' : 'muted',
    )
    markVacuumValue(
      vacuumTimeStatElement,
      typeof vacuumTimeValue === 'number' && vacuumTimeValue > 0 ? 'active' : 'muted',
    )
    startAction!.button.classList.toggle('active', vacuumStatus.moving && !returning)
    pauseAction!.button.classList.toggle('active', paused)
    stopAction!.button.classList.toggle('active', false)
    returnToBaseAction!.button.classList.toggle('active', returning)
    locateAction!.button.classList.toggle('active', false)
    cleanSpotAction!.button.classList.toggle(
      'active',
      active && !paused && !returning && nextVacuumState.state === 'cleaning',
    )
    startAction!.name.textContent = paused ? '继续清扫' : '开始清扫'
    syncCleaningModeOptions()
    const errorText = String(vacuumStateAttributes.error || '').trim(),
      warningText = String(vacuumStateAttributes.low_water_warning || '').trim(),
      vacuumWarnings: any[] = []
    errorText && !/^no error$/i.test(errorText) && vacuumWarnings.push(errorText)
    warningText && !/^no warning$/i.test(warningText) && vacuumWarnings.push(warningText)
    vacuumWarningNote.textContent = vacuumWarnings.length ? '注意：' + vacuumWarnings.join(' · ') : ''
    vacuumWarningNote.hidden = !vacuumWarnings.length
  }
  startAction!.button.addEventListener('click', () =>
    callVacuumService(
      'vacuum',
      vacuumActionService(vacuumStateOptions, 'start'),
      vacuumEntityId,
      {},
      {
        ...vacuumStateOptions,
        state: 'cleaning',
        attributes: {
          ...(vacuumStateOptions.attributes || {}),
          status: 'cleaning',
          vacuum_state: 'cleaning',
          paused: false,
          returning: false,
        },
      },
    ),
  )
  pauseAction!.button.addEventListener('click', () =>
    callVacuumService(
      'vacuum',
      'pause',
      vacuumEntityId,
      {},
      {
        ...vacuumStateOptions,
        state: 'paused',
        attributes: {
          ...(vacuumStateOptions.attributes || {}),
          status: 'paused',
          vacuum_state: 'paused',
          paused: true,
          returning: false,
        },
      },
    ),
  )
  returnToBaseAction!.button.addEventListener('click', () =>
    callVacuumService(
      'vacuum',
      'return_to_base',
      vacuumEntityId,
      {},
      {
        ...vacuumStateOptions,
        state: 'returning',
        attributes: {
          ...(vacuumStateOptions.attributes || {}),
          status: 'returning',
          vacuum_state: 'returning',
          paused: false,
          returning: true,
        },
      },
    ),
  )
  stopAction!.button.addEventListener('click', () =>
    callVacuumService(
      'vacuum',
      vacuumActionService(vacuumStateOptions, 'stop'),
      vacuumEntityId,
      {},
      {
        ...vacuumStateOptions,
        state: 'idle',
        attributes: {
          ...(vacuumStateOptions.attributes || {}),
          status: 'idle',
          vacuum_state: 'idle',
          paused: false,
          returning: false,
        },
      },
    ),
  )
  locateAction!.button.addEventListener('click', () => callVacuumService('vacuum', 'locate', vacuumEntityId, {}))
  cleanSpotAction!.button.addEventListener('click', () =>
    callVacuumService(
      'vacuum',
      'clean_spot',
      vacuumEntityId,
      {},
      {
        ...vacuumStateOptions,
        state: 'cleaning',
        attributes: {
          ...(vacuumStateOptions.attributes || {}),
          status: 'cleaning',
          vacuum_state: 'cleaning',
          paused: false,
          returning: false,
        },
      },
    ),
  )
  applyVacuumState(vacuumStateOptions)
  const vacuumOverlay = document.createElement('div')
  vacuumOverlay.className = 'hb-renderer-runtime-dialog-layer' + (this.options.editable ? '' : ' hb-runtime-no-select')
  vacuumOverlay.tabIndex = -1
  vacuumOverlay.dataset.runtimeDialogTheme = this.runtimeDialogTheme()
  vacuumOverlay.append(vacuumDialog)
  this.container.append(vacuumOverlay)
  this.detailsDialog = vacuumDialog
  const vacuumHandlersByEntityId = new Map([[vacuumEntityId, [applyVacuumState]]])
  cleaningModeEntityId && vacuumHandlersByEntityId.set(cleaningModeEntityId, [syncCleaningMode])
  batteryEntityId && vacuumHandlersByEntityId.set(batteryEntityId, [syncBatteryState])
  for (const [handlerEntityId, handler] of vacuumExtensionControls?.stateHandlers || [])
    vacuumHandlersByEntityId.set(handlerEntityId, handler)
  for (const vacuumStatusEntity of statusEntities) {
    const entityHandlers = vacuumHandlersByEntityId.get(vacuumStatusEntity.entityId) || []
    entityHandlers.push((interaction3dInstanceStateHandlerFunction) => {
      statesByEntityId.set(vacuumStatusEntity.entityId, interaction3dInstanceStateHandlerFunction),
        applyVacuumState(vacuumStateOptions)
    })
    vacuumHandlersByEntityId.set(vacuumStatusEntity.entityId, entityHandlers)
  }
  this.detailsStateSync = {
    dialog: vacuumDialog,
    handlers: vacuumHandlersByEntityId,
  }
  let vacuumResizeObserver: any = null,
    detachVacuumDrag: (() => void) | null = null
  if (interaction3dInstance) {
    vacuumOverlay.classList.add('i3d-vacuum-dialog-layer')
    ;(interaction3dInstance.root || this.container).append(vacuumOverlay)
    vacuumDialog.style.setProperty(
      '--i3d-panel-opacity',
      String(
        Math.max(
          0,
          Math.min(100, Number.isFinite(interaction3dInstance.popupOpacity) ? interaction3dInstance.popupOpacity : 74),
        ) / 100,
      ),
    )
    let vacuumDragOverride: { x: number; y: number } | null = null,
      vacuumDragMetrics: PopupLayoutDragMetrics | null = null
    const resizeVacuumDialog = () => {
      const interactionRoot = interaction3dInstance.root || this.container,
        presentationLayout = interaction3dInstance.getPresentationLayout?.(),
        isFixedUiLayout =
          presentationLayout?.fixedUi === true &&
          presentationLayout?.sourceWidth > 0 &&
          presentationLayout?.sourceHeight > 0,
        clientWidth = interactionRoot.clientWidth,
        clientHeight = interactionRoot.clientHeight,
        logicalWidth = isFixedUiLayout
          ? presentationLayout.sourceWidth
          : presentationLayout?.width > 0
            ? presentationLayout.width
            : clientWidth,
        logicalHeight = isFixedUiLayout
          ? presentationLayout.sourceHeight
          : presentationLayout?.height > 0
            ? presentationLayout.height
            : clientHeight,
        scaleX = clientWidth / Math.max(1, logicalWidth),
        scaleY = clientHeight / Math.max(1, logicalHeight),
        interactionRootRect = interactionRoot.getBoundingClientRect?.(),
        runtimeScaleRatio =
          interactionRootRect?.width > 0 && clientWidth > 0 ? interactionRootRect.width / clientWidth : 1,
        dialogMaxHeight = Math.max(12, Math.min(logicalHeight * 0.56 - 400, logicalHeight - 812)),
        basePopupLayout = interaction3dInstance.getPopupLayout?.()
      if (
        vacuumDragOverride &&
        basePopupLayout &&
        basePopupLayout.custom !== false &&
        Math.round(Number(basePopupLayout.x)) === vacuumDragOverride.x &&
        Math.round(Number(basePopupLayout.y)) === vacuumDragOverride.y
      )
        vacuumDragOverride = null
      const vacuumPopupSettings = vacuumDragOverride
          ? {
              ...(basePopupLayout || {}),
              custom: true,
              x: vacuumDragOverride.x,
              y: vacuumDragOverride.y,
            }
          : basePopupLayout,
        vacuumPanelHeight =
          Math.max(vacuumDialog.scrollHeight ? vacuumDialog.scrollHeight + 2 : 0, vacuumDialog.offsetHeight || 0) ||
          400,
        popupPlacement = popupPlacementImpl({
          width: logicalWidth,
          height: logicalHeight,
          panelWidth: 360,
          panelHeight: vacuumPanelHeight,
          defaultScale: 2,
          defaultTop: dialogMaxHeight,
          settings: vacuumPopupSettings,
          fitContent: true,
          fitHeight: vacuumPanelHeight,
          minContentHeight: vacuumPanelHeight,
        }),
        renderedScaleX = popupPlacement.scale * scaleX,
        renderedScaleY = popupPlacement.scale * scaleY,
        renderedTop = popupPlacement.top * scaleY
      vacuumDialog.style.top = renderedTop + 'px'
      vacuumDialog.style.right = popupPlacement.right * scaleX + 'px'
      vacuumDialog.style.transform = 'scale(' + renderedScaleX + ',' + renderedScaleY + ')'
      vacuumDialog.style.maxHeight = 'none'
      vacuumDialog.style.removeProperty('--i3d-popup-content-height')
      vacuumDragMetrics = {
        width: logicalWidth,
        height: logicalHeight,
        margin: popupPlacement.margin,
        scaledWidth: popupPlacement.width,
        scaledHeight: popupPlacement.height,
        left: popupPlacement.left,
        top: popupPlacement.top,
        cssScaleX: scaleX,
        cssScaleY: scaleY,
        clientScaleX: scaleX * runtimeScaleRatio,
        clientScaleY: scaleY * runtimeScaleRatio,
      }
      if (interaction3dInstance.onLayout && clientWidth && clientHeight && vacuumDialog.offsetHeight) {
        const rightNormalized = 1 - popupPlacement.right / logicalWidth
        interaction3dInstance.onLayout({
          left: Math.max(0, rightNormalized - (vacuumDialog.offsetWidth * renderedScaleX) / clientWidth),
          right: rightNormalized,
          top: renderedTop / clientHeight,
          bottom: Math.min(1, (renderedTop + Math.ceil(vacuumDialog.offsetHeight + 1) * renderedScaleY) / clientHeight),
        })
      }
    }
    vacuumDialog.resizeInteraction3d = resizeVacuumDialog
    vacuumResizeObserver = new ResizeObserver(resizeVacuumDialog)
    vacuumResizeObserver.observe(interaction3dInstance.root || this.container)
    vacuumResizeObserver.observe(vacuumDialog)
    interaction3dInstance.frame && vacuumResizeObserver.observe(interaction3dInstance.frame)
    if (
      interaction3dInstance.popupLayoutEditing === true &&
      typeof interaction3dInstance.onPopupPositionChange === 'function'
    ) {
      vacuumDialog.classList.add('is-popup-draggable')
      detachVacuumDrag = attachPopupLayoutDrag({
        surfaces: [vacuumDialog, vacuumCard, vacuumHeading],
        isEnabled: () =>
          interaction3dInstance.popupLayoutEditing === true &&
          typeof interaction3dInstance.onPopupPositionChange === 'function',
        getMetrics: () => vacuumDragMetrics,
        applyPosition: (left, top, metrics) => {
          vacuumDialog.style.top = top * metrics.cssScaleY + 'px'
          vacuumDialog.style.right = (metrics.width - left - metrics.scaledWidth) * metrics.cssScaleX + 'px'
        },
        onPreview: (x, y) => {
          vacuumDragOverride = { x, y }
        },
        onChange: (x, y, final) => {
          vacuumDragOverride = { x, y }
          interaction3dInstance.onPopupPositionChange({ x, y }, final)
        },
        onDraggingChange: (dragging, moved) => {
          vacuumDialog.classList.toggle('is-popup-dragging', dragging)
          if (!dragging && !moved && vacuumDragOverride) {
            vacuumDragOverride = null
            resizeVacuumDialog()
          }
        },
      })
    }
    resizeVacuumDialog()
  } else this.registerRuntimeDialogScale(vacuumOverlay, vacuumDialog, 840, vacuumExtensionControls ? 560 : 458)
  interaction3dInstance || vacuumCloseButton.addEventListener('click', () => vacuumDialog.close())
  this.bindRuntimeDialogOutsideDismiss(vacuumOverlay, vacuumDialog, vacuumCard)
  bindRuntimeDialogEscape(vacuumDialog, () => vacuumDialog.close())
  let isVacuumDialogDisposed = false
  const disposeVacuumDialog = () => {
    if (isVacuumDialogDisposed) return
    isVacuumDialogDisposed = true
    // 关闭即让在途指令失效并归位 pending，避免下一次打开沿用挂起态。
    vacuumActionGeneration += 1
    setVacuumPending(false)
    detachVacuumDrag?.()
    vacuumResizeObserver?.disconnect()
    vacuumResizeObserver = null
    this.clearRuntimeDialogScale(vacuumDialog)
    if (this.detailsDialog === vacuumDialog) this.detailsDialog = null
    if (this.detailsStateSync?.dialog === vacuumDialog) this.detailsStateSync = null
    vacuumOverlay.remove()
  }
  registerRuntimeDialogCleanup(vacuumDialog, disposeVacuumDialog)
  vacuumDialog.addEventListener('close', disposeVacuumDialog, { once: true })
  showRuntimeDialog(vacuumDialog)
  vacuumDialog.resizeInteraction3d?.()
}
