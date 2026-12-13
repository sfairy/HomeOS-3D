/** AirConditionerInspector — context 注入 */
import { clampNumber, normalizedFontWeight, roundField } from '../../editor'
import { setInspectorToggle } from '../basic'
import { airflowCanvasOffsetBounds } from '../../../panel-renderer/renderer'

export interface AirConditionerInspectorContext {
  activeProject: any
  airConditionerActionControlsElement: any
  airConditionerActionSectionElement: any
  airConditionerAirflowAngleElement: any
  airConditionerAirflowBlurElement: any
  airConditionerAirflowCoolColorElement: any
  airConditionerAirflowCurveElement: any
  airConditionerAirflowDensityElement: any
  airConditionerAirflowFadeElement: any
  airConditionerAirflowHeatColorElement: any
  airConditionerAirflowHeightElement: any
  airConditionerAirflowIrregularityElement: any
  airConditionerAirflowLengthElement: any
  airConditionerAirflowMotionElement: any
  airConditionerAirflowOffsetXElement: any
  airConditionerAirflowOffsetYElement: any
  airConditionerAirflowOtherColorElement: any
  airConditionerAirflowRotationElement: any
  airConditionerAirflowScaleElement: any
  airConditionerAirflowSectionElement: any
  airConditionerAirflowSpeedElement: any
  airConditionerAirflowSpreadElement: any
  airConditionerAirflowStrengthElement: any
  airConditionerAirflowThicknessElement: any
  airConditionerAirflowVisibleElement: any
  airConditionerAirflowWidthElement: any
  airConditionerApplyCountElement: any
  airConditionerApplyStyleElement: any
  airConditionerBadgeColorElement: any
  airConditionerBadgeOpacityElement: any
  airConditionerBadgeSizeElement: any
  airConditionerButtonSectionElement: any
  airConditionerDeviceTypeElement: any
  airConditionerHeightElement: any
  airConditionerIconLeftElement: any
  airConditionerIconOffColorElement: any
  airConditionerIconOnColorElement: any
  airConditionerIconTopElement: any
  airConditionerIconVisibleElement: any
  airConditionerLabelElement: any
  airConditionerLayerByComponentId: any
  airConditionerLayerOptionsElement: any
  airConditionerLeftElement: any
  airConditionerMainColorElement: any
  airConditionerMainLeftElement: any
  airConditionerMainSizeElement: any
  airConditionerMainSpacingElement: any
  airConditionerMainTextElement: any
  airConditionerMainTopElement: any
  airConditionerMainVisibleElement: any
  airConditionerMainWeightElement: any
  airConditionerPreviewDetailsElement: any
  airConditionerPreviewStateByComponentId: any
  airConditionerPreviewStateElement: any
  airConditionerRotationElement: any
  airConditionerScaleElement: any
  airConditionerSecondaryColorElement: any
  airConditionerSecondaryLeftElement: any
  airConditionerSecondarySizeElement: any
  airConditionerSecondarySpacingElement: any
  airConditionerSecondaryTextElement: any
  airConditionerSecondaryTopElement: any
  airConditionerSecondaryVisibleElement: any
  airConditionerSecondaryWeightElement: any
  airConditionerSymbolSizeElement: any
  airConditionerTopElement: any
  airConditionerTransformSectionElement: any
  airConditionerWidthElement: any
  editorRenderer: any
  findReplaceableComponents: any
  collectChangedAirConditionerStyleKeys: any
  syncPopupEntityPickerButton: any
  selectedComponentIdsSet: any
  syncComponentActionControls: any
}

export function syncAirConditionerInspector(ctx: AirConditionerInspectorContext, componentArg: any) {
  const {
    activeProject,
    airConditionerActionControlsElement,
    airConditionerActionSectionElement,
    airConditionerAirflowAngleElement,
    airConditionerAirflowBlurElement,
    airConditionerAirflowCoolColorElement,
    airConditionerAirflowCurveElement,
    airConditionerAirflowDensityElement,
    airConditionerAirflowFadeElement,
    airConditionerAirflowHeatColorElement,
    airConditionerAirflowHeightElement,
    airConditionerAirflowIrregularityElement,
    airConditionerAirflowLengthElement,
    airConditionerAirflowMotionElement,
    airConditionerAirflowOffsetXElement,
    airConditionerAirflowOffsetYElement,
    airConditionerAirflowOtherColorElement,
    airConditionerAirflowRotationElement,
    airConditionerAirflowScaleElement,
    airConditionerAirflowSectionElement,
    airConditionerAirflowSpeedElement,
    airConditionerAirflowSpreadElement,
    airConditionerAirflowStrengthElement,
    airConditionerAirflowThicknessElement,
    airConditionerAirflowVisibleElement,
    airConditionerAirflowWidthElement,
    airConditionerApplyCountElement,
    airConditionerApplyStyleElement,
    airConditionerBadgeColorElement,
    airConditionerBadgeOpacityElement,
    airConditionerBadgeSizeElement,
    airConditionerButtonSectionElement,
    airConditionerDeviceTypeElement,
    airConditionerHeightElement,
    airConditionerIconLeftElement,
    airConditionerIconOffColorElement,
    airConditionerIconOnColorElement,
    airConditionerIconTopElement,
    airConditionerIconVisibleElement,
    airConditionerLabelElement,
    airConditionerLayerByComponentId,
    airConditionerLayerOptionsElement,
    airConditionerLeftElement,
    airConditionerMainColorElement,
    airConditionerMainLeftElement,
    airConditionerMainSizeElement,
    airConditionerMainSpacingElement,
    airConditionerMainTextElement,
    airConditionerMainTopElement,
    airConditionerMainVisibleElement,
    airConditionerMainWeightElement,
    airConditionerPreviewDetailsElement,
    airConditionerPreviewStateByComponentId,
    airConditionerPreviewStateElement,
    airConditionerRotationElement,
    airConditionerScaleElement,
    airConditionerSecondaryColorElement,
    airConditionerSecondaryLeftElement,
    airConditionerSecondarySizeElement,
    airConditionerSecondarySpacingElement,
    airConditionerSecondaryTextElement,
    airConditionerSecondaryTopElement,
    airConditionerSecondaryVisibleElement,
    airConditionerSecondaryWeightElement,
    airConditionerSymbolSizeElement,
    airConditionerTopElement,
    airConditionerTransformSectionElement,
    airConditionerWidthElement,
    editorRenderer,
    findReplaceableComponents,
    collectChangedAirConditionerStyleKeys,
    syncPopupEntityPickerButton,
    selectedComponentIdsSet,
    syncComponentActionControls,
  } = ctx
  const airConditionerProperties = componentArg.properties || {},
    airConditionerPosition = componentArg.position || {},
    airConditionerCanvasWidthPx = Number(activeProject.document.canvas.width || 2778),
    airConditionerCanvasHeightPx = Number(activeProject.document.canvas.height || 1940),
    airConditionerWidthPx = Number(airConditionerPosition.width || 100),
    airConditionerHeightPx = Number(airConditionerPosition.height || 100)
  airConditionerLabelElement.value = airConditionerProperties.label || ''
  const resolvedDeviceType = ['air-conditioner', 'bath-heater'].includes(airConditionerProperties.deviceType)
    ? airConditionerProperties.deviceType
    : 'auto'
  for (const deviceTypeButtonElement of airConditionerDeviceTypeElement.querySelectorAll(
    '[data-air-conditioner-device-type]',
  )) {
    const isDeviceTypeActive = deviceTypeButtonElement.dataset.airConditionerDeviceType === resolvedDeviceType
    deviceTypeButtonElement.classList.toggle('active', isDeviceTypeActive),
      deviceTypeButtonElement.setAttribute('aria-pressed', String(isDeviceTypeActive))
  }
  ;(airConditionerPreviewDetailsElement.textContent =
    resolvedDeviceType === 'bath-heater' ? '预览浴霸详情' : '预览空调 / 浴霸详情'),
    syncPopupEntityPickerButton(componentArg),
    (airConditionerPreviewDetailsElement.disabled = !componentArg.bindings?.entity?.entityId),
    (airConditionerIconOffColorElement.value = airConditionerProperties.iconOffColor || '#9aa5ad'),
    (airConditionerIconOnColorElement.value = airConditionerProperties.iconOnColor || '#73c8ff'),
    (airConditionerBadgeColorElement.value = airConditionerProperties.badgeColor || '#5b5e66'),
    (airConditionerBadgeOpacityElement.value = roundField(Number(airConditionerProperties.badgeOpacity ?? 0.58) * 100)),
    (airConditionerSymbolSizeElement.value = roundField(Number(airConditionerProperties.symbolSize ?? 14))),
    (airConditionerBadgeSizeElement.value = roundField(Number(airConditionerProperties.badgeSize ?? 28))),
    (airConditionerIconLeftElement.value = roundField(Number(airConditionerProperties.iconLeft ?? 20))),
    (airConditionerIconTopElement.value = roundField(Number(airConditionerProperties.iconTop ?? 50))),
    setInspectorToggle(airConditionerIconVisibleElement, airConditionerProperties.iconVisible !== false),
    (airConditionerMainTextElement.value = airConditionerProperties.mainText || ''),
    (airConditionerMainColorElement.value = airConditionerProperties.mainColor || '#c7c8cb'),
    (airConditionerMainSizeElement.value = roundField(Number(airConditionerProperties.mainSize ?? 21))),
    (airConditionerMainWeightElement.value = roundField(
      normalizedFontWeight(airConditionerProperties.mainWeight, 0.24),
    )),
    (airConditionerMainSpacingElement.value = roundField(Number(airConditionerProperties.mainSpacing ?? 0.5))),
    (airConditionerMainLeftElement.value = roundField(Number(airConditionerProperties.mainTextLeft ?? 39))),
    (airConditionerMainTopElement.value = roundField(Number(airConditionerProperties.mainTextTop ?? 40))),
    setInspectorToggle(airConditionerMainVisibleElement, airConditionerProperties.mainTextVisible !== false),
    (airConditionerSecondaryTextElement.value = airConditionerProperties.secondaryText || ''),
    (airConditionerSecondaryColorElement.value = airConditionerProperties.secondaryColor || '#75777d'),
    (airConditionerSecondarySizeElement.value = roundField(Number(airConditionerProperties.secondarySize ?? 12))),
    (airConditionerSecondaryWeightElement.value = roundField(
      normalizedFontWeight(airConditionerProperties.secondaryWeight, 0.12),
    )),
    (airConditionerSecondarySpacingElement.value = roundField(
      Number(airConditionerProperties.secondarySpacing ?? 0.3),
    )),
    (airConditionerSecondaryLeftElement.value = roundField(Number(airConditionerProperties.secondaryTextLeft ?? 39))),
    (airConditionerSecondaryTopElement.value = roundField(Number(airConditionerProperties.secondaryTextTop ?? 67))),
    setInspectorToggle(airConditionerSecondaryVisibleElement, airConditionerProperties.secondaryTextVisible !== false),
    setInspectorToggle(airConditionerAirflowVisibleElement, airConditionerProperties.airflowVisible !== false)
  const airflowMotionMode = airConditionerProperties.airflowMotion === 'static' ? 'static' : 'dynamic'
  for (const airflowMotionButtonElement of airConditionerAirflowMotionElement.querySelectorAll(
    '[data-airflow-motion]',
  )) {
    const isAirflowMotionActive = airflowMotionButtonElement.dataset.airflowMotion === airflowMotionMode
    airflowMotionButtonElement.classList.toggle('active', isAirflowMotionActive),
      airflowMotionButtonElement.setAttribute('aria-pressed', String(isAirflowMotionActive))
  }
  ;(airConditionerAirflowCoolColorElement.value = airConditionerProperties.airflowCoolColor || '#73c8ff'),
    (airConditionerAirflowHeatColorElement.value = airConditionerProperties.airflowHeatColor || '#ff8a65'),
    (airConditionerAirflowOtherColorElement.value = airConditionerProperties.airflowOtherColor || '#dce2e6'),
    (airConditionerAirflowAngleElement.value = roundField(Number(airConditionerProperties.airflowAngle ?? 7))),
    (airConditionerAirflowCurveElement.value = roundField(Number(airConditionerProperties.airflowCurve ?? 20))),
    (airConditionerAirflowLengthElement.value = roundField(Number(airConditionerProperties.airflowLength ?? 200))),
    (airConditionerAirflowFadeElement.value = roundField(Number(airConditionerProperties.airflowFadePosition ?? 50))),
    (airConditionerAirflowSpreadElement.value = roundField(Number(airConditionerProperties.airflowSpread ?? 100))),
    (airConditionerAirflowDensityElement.value = roundField(Number(airConditionerProperties.airflowDensity ?? 60))),
    (airConditionerAirflowIrregularityElement.value = roundField(
      Number(airConditionerProperties.airflowIrregularity ?? 50),
    )),
    (airConditionerAirflowThicknessElement.value = roundField(Number(airConditionerProperties.airflowThickness ?? 40))),
    (airConditionerAirflowStrengthElement.value = roundField(Number(airConditionerProperties.airflowStrength ?? 200))),
    (airConditionerAirflowBlurElement.value = roundField(Number(airConditionerProperties.airflowBlur ?? 6))),
    (airConditionerAirflowSpeedElement.value = roundField(Number(airConditionerProperties.airflowSpeed ?? 1))),
    (airConditionerAirflowSpeedElement.disabled = airflowMotionMode === 'static')
  const airflowOffsetLimits = airflowCanvasOffsetBounds(componentArg, activeProject.document.canvas)
  ;(airConditionerAirflowOffsetXElement.min = String(roundField(airflowOffsetLimits.minX))),
    (airConditionerAirflowOffsetXElement.max = String(roundField(airflowOffsetLimits.maxX))),
    (airConditionerAirflowOffsetYElement.min = String(roundField(airflowOffsetLimits.minY))),
    (airConditionerAirflowOffsetYElement.max = String(roundField(airflowOffsetLimits.maxY))),
    (airConditionerAirflowOffsetXElement.value = roundField(Number(airConditionerProperties.airflowOffsetX ?? -75))),
    (airConditionerAirflowOffsetYElement.value = roundField(Number(airConditionerProperties.airflowOffsetY ?? 34))),
    (airConditionerAirflowWidthElement.value = roundField(Number(airConditionerProperties.airflowWidth ?? 64))),
    (airConditionerAirflowHeightElement.value = roundField(Number(airConditionerProperties.airflowHeight ?? 125))),
    (airConditionerAirflowScaleElement.value = roundField(Number(airConditionerProperties.airflowScale ?? 1) * 100)),
    (airConditionerAirflowRotationElement.value = roundField(Number(airConditionerProperties.airflowRotation ?? -3))),
    (airConditionerLeftElement.value = roundField(
      clampNumber(
        ((Number(airConditionerPosition.x || 0) + airConditionerWidthPx / 2) / airConditionerCanvasWidthPx) * 100,
        0,
        100,
      ),
    )),
    (airConditionerTopElement.value = roundField(
      clampNumber(
        ((Number(airConditionerPosition.y || 0) + airConditionerHeightPx / 2) / airConditionerCanvasHeightPx) * 100,
        0,
        100,
      ),
    )),
    (airConditionerWidthElement.value = roundField((airConditionerWidthPx / airConditionerCanvasWidthPx) * 100)),
    (airConditionerHeightElement.value = roundField((airConditionerHeightPx / airConditionerCanvasHeightPx) * 100)),
    (airConditionerScaleElement.value = roundField(Number(componentArg.style?.scale || 1) * 100)),
    (airConditionerRotationElement.value = roundField(Number(airConditionerPosition.rotation || 0)))
  const activeLayerName = airConditionerLayerByComponentId.get(componentArg.id) === 'airflow' ? 'airflow' : 'button'
  if (!airConditionerPreviewStateByComponentId.has(componentArg.id)) {
    const layerPreviewState = activeLayerName === 'airflow' ? 'on' : 'off'
    airConditionerPreviewStateByComponentId.set(componentArg.id, layerPreviewState),
      editorRenderer?.setComponentPreviewState(componentArg.id, layerPreviewState)
  }
  const airConditionerPreviewState = airConditionerPreviewStateByComponentId.get(componentArg.id) || 'auto'
  for (const acPreviewStateButtonElement of airConditionerPreviewStateElement.querySelectorAll(
    '[data-air-conditioner-preview]',
  )) {
    const isAcPreviewStateActive =
      acPreviewStateButtonElement.dataset.airConditionerPreview === airConditionerPreviewState
    acPreviewStateButtonElement.classList.toggle('active', isAcPreviewStateActive),
      acPreviewStateButtonElement.setAttribute('aria-pressed', String(isAcPreviewStateActive))
  }
  editorRenderer?.setComponentSelectionLayer(componentArg.id, activeLayerName)
  for (const layerOptionElement of airConditionerLayerOptionsElement.querySelectorAll('[data-air-conditioner-layer]')) {
    const isLayerSelected = layerOptionElement.dataset.airConditionerLayer === activeLayerName
    layerOptionElement.classList.toggle('active', isLayerSelected),
      layerOptionElement.setAttribute('aria-pressed', String(isLayerSelected))
  }
  const isAirflowLayer = activeLayerName === 'airflow'
  ;(airConditionerButtonSectionElement.hidden = isAirflowLayer),
    (airConditionerTransformSectionElement.hidden = isAirflowLayer),
    (airConditionerActionSectionElement.hidden = isAirflowLayer),
    (airConditionerAirflowSectionElement.hidden = !isAirflowLayer)
  const isAirConditionerMultiSelection = selectedComponentIdsSet.size > 1
  for (const acSizeInputElement of [airConditionerWidthElement, airConditionerHeightElement])
    acSizeInputElement.disabled = isAirConditionerMultiSelection
  ;(airConditionerRotationElement.disabled = false), (airConditionerScaleElement.disabled = false)
  const airConditionerReplaceableCount = findReplaceableComponents(componentArg).length,
    airConditionerApplyTargetCount = collectChangedAirConditionerStyleKeys(componentArg).length
  ;(airConditionerApplyStyleElement.disabled = !airConditionerReplaceableCount || !airConditionerApplyTargetCount),
    (airConditionerApplyCountElement.textContent = airConditionerApplyTargetCount + ' 项修改'),
    syncComponentActionControls(componentArg, airConditionerActionControlsElement)
}
