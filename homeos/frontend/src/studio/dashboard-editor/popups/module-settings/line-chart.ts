/** 组合弹窗中的「折线图」模块设置表单（小数位 / 阈值 / 配色）。 */
import { domElement } from '@/studio/shared/util/dom'

import { roundField } from '../../editor'
import { syncedLineChartProperties } from '../../../panel-renderer/renderer'
import { mutatePopupModule, type PopupMutatorContext } from '../popup-document'

export interface LineChartSettingsContext extends PopupMutatorContext {
  activeProject: any
  currentPage: () => any
}

const DEFAULT_THRESHOLDS = [
  { value: 0, color: '#ddffc2' },
  { value: 13, color: '#68cc3e' },
  { value: 27, color: '#ff8e52' },
  { value: 40, color: '#ff1a1a' },
]

const PRECISION_OPTIONS: Array<[string, string]> = [
  ['auto', '自动'],
  ['0', '0 位'],
  ['1', '1 位'],
  ['2', '2 位'],
  ['3', '3 位'],
  ['4', '4 位'],
]

function resolveLineChartThresholds(lineChartModule: any) {
  const configuredThresholds = Array.isArray(lineChartModule.properties?.thresholds)
    ? lineChartModule.properties.thresholds
    : []
  return DEFAULT_THRESHOLDS.map((defaultThreshold, thresholdPosition) => ({
    value: Number.isFinite(Number(configuredThresholds[thresholdPosition]?.value))
      ? Number(configuredThresholds[thresholdPosition].value)
      : defaultThreshold.value,
    color: String(configuredThresholds[thresholdPosition]?.color || defaultThreshold.color),
  }))
}

export function createPopupLineChartSettings(ctx: LineChartSettingsContext, popupId: any, lineChartModule: any) {
  const chartSettingsElement = domElement(document, 'div', 'popup-line-chart-settings')

  // ── 数值小数位 ────────────────────────────────────────────────
  const precisionRowElement = domElement(document, 'div', 'popup-line-chart-setting-row')
  const precisionLabelElement = domElement(document, 'span', null, '数值小数位')
  const precisionSelectElement = document.createElement('select')
  precisionSelectElement.setAttribute('aria-label', '组合弹窗折线图数值小数位')
  for (const [precisionOptionValue, precisionOptionLabel] of PRECISION_OPTIONS) {
    precisionSelectElement.append(new Option(precisionOptionLabel, precisionOptionValue))
  }
  const syncedProperties = syncedLineChartProperties(
    ctx.activeProject?.document,
    ctx.currentPage(),
    lineChartModule.entityId,
    lineChartModule.properties,
  )
  precisionSelectElement.value = ['0', '1', '2', '3', '4'].includes(String(syncedProperties.statePrecision))
    ? String(syncedProperties.statePrecision)
    : 'auto'
  precisionSelectElement.addEventListener('pointerdown', (pointerEvent) => pointerEvent.stopPropagation())
  precisionSelectElement.addEventListener('click', (selectClickEvent) => selectClickEvent.stopPropagation())
  precisionSelectElement.addEventListener('change', (precisionChangeEvent) => {
    precisionChangeEvent.stopPropagation()
    const precisionValue = ['0', '1', '2', '3', '4'].includes(precisionSelectElement.value)
      ? precisionSelectElement.value
      : 'auto'
    mutatePopupModule(ctx, popupId, lineChartModule.id, 'line-chart', (updatedChartModule) => {
      updatedChartModule.properties = { ...(updatedChartModule.properties || {}), statePrecision: precisionValue }
    })
  })
  precisionRowElement.append(precisionLabelElement, precisionSelectElement)
  chartSettingsElement.append(precisionRowElement)

  const addColorRow = (
    rowTitle: string,
    colorValues: string[],
    onColorChange: (color: string, index: number) => void,
    isDisabled = false,
  ) => {
    const colorRowElement = domElement(document, 'div', 'popup-line-chart-setting-row')
    const rowTitleElement = domElement(document, 'span', null, rowTitle)
    const colorInputsElement = document.createElement('div')
    colorInputsElement.className = 'popup-line-chart-colors'
    colorValues.forEach((colorValue, colorIndex) => {
      const colorPickerInput = document.createElement('input')
      colorPickerInput.type = 'color'
      colorPickerInput.value = colorValue
      colorPickerInput.disabled = isDisabled
      colorPickerInput.setAttribute('aria-label', `${rowTitle}${colorValues.length > 1 ? ` ${colorIndex + 1}` : ''}`)
      colorPickerInput.addEventListener('pointerdown', (inputPointerEvent) => inputPointerEvent.stopPropagation())
      colorPickerInput.addEventListener('click', (inputClickEvent) => inputClickEvent.stopPropagation())
      colorPickerInput.addEventListener('change', (colorChangeEvent) => {
        colorChangeEvent.stopPropagation()
        onColorChange(colorPickerInput.value, colorIndex)
      })
      colorInputsElement.append(colorPickerInput)
    })
    colorRowElement.append(rowTitleElement, colorInputsElement)
    chartSettingsElement.append(colorRowElement)
  }

  addColorRow('数值颜色', [String(lineChartModule.properties?.valueColor || '#dce1e5')], (nextColor) => {
    mutatePopupModule(ctx, popupId, lineChartModule.id, 'line-chart', (updatedColorRowModule) => {
      updatedColorRowModule.properties = { ...(updatedColorRowModule.properties || {}), valueColor: nextColor }
    })
  })

  // ── 阈值模式 ──────────────────────────────────────────────────
  const thresholdModeRowElement = domElement(document, 'div', 'popup-line-chart-setting-row')
  const thresholdModeLabelElement = domElement(document, 'span', null, '阈值模式')
  const thresholdModeSelectElement = document.createElement('select')
  thresholdModeSelectElement.setAttribute('aria-label', '组合弹窗折线图阈值模式')
  thresholdModeSelectElement.append(new Option('自动（按历史范围）', 'auto'), new Option('手动设置', 'manual'))
  const hasConfiguredThresholds =
    Array.isArray(lineChartModule.properties?.thresholds) &&
    lineChartModule.properties.thresholds.some((thresholdEntry: any) => Number.isFinite(Number(thresholdEntry?.value)))
  thresholdModeSelectElement.value =
    lineChartModule.properties?.thresholdMode === 'auto' ||
    (!hasConfiguredThresholds && lineChartModule.properties?.thresholdMode !== 'manual')
      ? 'auto'
      : 'manual'
  thresholdModeSelectElement.addEventListener('pointerdown', (selectPointerEvent) =>
    selectPointerEvent.stopPropagation(),
  )
  thresholdModeSelectElement.addEventListener('click', (modeClickEvent) => modeClickEvent.stopPropagation())
  thresholdModeSelectElement.addEventListener('change', (modeChangeEvent) => {
    modeChangeEvent.stopPropagation()
    const nextThresholdMode = thresholdModeSelectElement.value === 'manual' ? 'manual' : 'auto'
    mutatePopupModule(ctx, popupId, lineChartModule.id, 'line-chart', (updatedModeModule) => {
      const nextProperties = { ...(updatedModeModule.properties || {}), thresholdMode: nextThresholdMode }
      if (nextThresholdMode === 'manual' && !Array.isArray(nextProperties.thresholds)) {
        nextProperties.thresholds = resolveLineChartThresholds(updatedModeModule)
      }
      updatedModeModule.properties = nextProperties
    })
  })
  thresholdModeRowElement.append(thresholdModeLabelElement, thresholdModeSelectElement)
  chartSettingsElement.append(thresholdModeRowElement)

  // ── 阈值数值 ──────────────────────────────────────────────────
  const resolvedThresholds = resolveLineChartThresholds(lineChartModule)
  const thresholdRowElement = domElement(document, 'div', 'popup-line-chart-setting-row')
  const thresholdLabelElement = domElement(document, 'span', null, '阈值')
  const thresholdValuesElement = document.createElement('div')
  thresholdValuesElement.className = 'popup-line-chart-threshold-values'
  resolvedThresholds.forEach((thresholdRow, thresholdSlot) => {
    const thresholdInputElement = document.createElement('input')
    thresholdInputElement.type = 'number'
    thresholdInputElement.step = 'any'
    thresholdInputElement.value = String(roundField(thresholdRow.value))
    thresholdInputElement.disabled = thresholdModeSelectElement.value === 'auto'
    thresholdInputElement.setAttribute('aria-label', `折线阈值 ${thresholdSlot + 1}`)
    thresholdInputElement.addEventListener('pointerdown', (valuePointerEvent) => valuePointerEvent.stopPropagation())
    thresholdInputElement.addEventListener('click', (valueClickEvent) => valueClickEvent.stopPropagation())
    thresholdInputElement.addEventListener('change', (valueChangeEvent) => {
      valueChangeEvent.stopPropagation()
      const nextThresholdValue = Number(thresholdInputElement.value)
      if (!Number.isFinite(nextThresholdValue)) return
      thresholdInputElement.value = String(roundField(nextThresholdValue))
      mutatePopupModule(ctx, popupId, lineChartModule.id, 'line-chart', (updatedThresholdModule) => {
        const nextThresholds = resolveLineChartThresholds(updatedThresholdModule)
        nextThresholds[thresholdSlot] = { ...nextThresholds[thresholdSlot], value: nextThresholdValue }
        updatedThresholdModule.properties = {
          ...(updatedThresholdModule.properties || {}),
          thresholdMode: 'manual',
          thresholds: nextThresholds,
        }
      })
    })
    thresholdValuesElement.append(thresholdInputElement)
  })
  thresholdRowElement.append(thresholdLabelElement, thresholdValuesElement)
  chartSettingsElement.append(thresholdRowElement)

  // ── 折线配色 ──────────────────────────────────────────────────
  addColorRow(
    '折线颜色',
    resolvedThresholds.map((colorThresholdRow) => colorThresholdRow.color),
    (nextColorValue, colorSlot) => {
      mutatePopupModule(ctx, popupId, lineChartModule.id, 'line-chart', (updatedColorThresholdModule) => {
        const nextThresholds = resolveLineChartThresholds(updatedColorThresholdModule)
        nextThresholds[colorSlot] = { ...nextThresholds[colorSlot], color: nextColorValue }
        updatedColorThresholdModule.properties = {
          ...(updatedColorThresholdModule.properties || {}),
          thresholdMode: 'manual',
          thresholds: nextThresholds,
        }
      })
    },
    thresholdModeSelectElement.value === 'auto',
  )

  return chartSettingsElement
}
