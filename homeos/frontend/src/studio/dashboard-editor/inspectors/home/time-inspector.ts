/** Date (date) inspector sync */
import { clampNumber, normalizedFontWeight, roundField } from '../../editor'
import { inspectorComponentMetrics } from '../basic'

interface TimeInspectorContext {
  activeProject: any
  dateLabelElement: any
  dateCalendarEnabledElement: any
  dateLeftElement: any
  dateLineGapElement: any
  dateLunarColorElement: any
  dateLunarElement: any
  dateLunarSizeElement: any
  dateLunarSpacingElement: any
  dateLunarWeightElement: any
  dateOpacityElement: any
  datePrimaryColorElement: any
  datePrimarySizeElement: any
  datePrimarySpacingElement: any
  datePrimaryWeightElement: any
  dateRotationElement: any
  dateScaleElement: any
  dateTopElement: any
  dateTypeElement: any
  dateWeekdayElement: any
}

export function syncTimeInspector(ctx: TimeInspectorContext, timeComponent: any) {
  const availablePropertiesRef = timeComponent.properties || {},
    {
      left: fitDateComponentToDimensions,
      top: fitDateComponentToDimensionsState,
      scale: dateFitComponent,
      rotation: dateFitProperties,
    }: any = inspectorComponentMetrics(timeComponent, ctx.activeProject.document)
  ;(ctx.dateTypeElement.value = '日期'), (ctx.dateLabelElement.value = availablePropertiesRef.label || '')
  for (const dateCalendarElement of ctx.dateCalendarEnabledElement.querySelectorAll('[data-date-calendar-enabled]')) {
    const active =
      dateCalendarElement.dataset.dateCalendarEnabled ===
      (availablePropertiesRef.calendarEnabled === true ? 'on' : 'off')
    dateCalendarElement.classList.toggle('active', active)
    dateCalendarElement.setAttribute('aria-pressed', String(active))
  }
  for (const syncDateInspectorElement of ctx.dateWeekdayElement.querySelectorAll('[data-date-weekday]'))
    syncDateInspectorElement.classList.toggle(
      'active',
      syncDateInspectorElement.dataset.dateWeekday === (availablePropertiesRef.showWeekday === false ? 'off' : 'on'),
    )
  for (const dateComponentElement of ctx.dateLunarElement.querySelectorAll('[data-date-lunar]'))
    dateComponentElement.classList.toggle(
      'active',
      dateComponentElement.dataset.dateLunar === (availablePropertiesRef.showLunar === true ? 'on' : 'off'),
    )
  ;(ctx.datePrimaryColorElement.value = availablePropertiesRef.primaryColor || '#8d9296'),
    (ctx.datePrimarySizeElement.value = roundField(
      clampNumber(Number(availablePropertiesRef.primarySize ?? 36), 12, 500),
    )),
    (ctx.datePrimaryWeightElement.value = roundField(normalizedFontWeight(availablePropertiesRef.primaryWeight))),
    (ctx.datePrimarySpacingElement.value = roundField(
      clampNumber(Number(availablePropertiesRef.primarySpacing ?? 1), -20, 100),
    )),
    (ctx.dateLunarColorElement.value = availablePropertiesRef.lunarColor || '#7f878c'),
    (ctx.dateLunarSizeElement.value = roundField(clampNumber(Number(availablePropertiesRef.lunarSize ?? 24), 10, 500))),
    (ctx.dateLunarWeightElement.value = roundField(normalizedFontWeight(availablePropertiesRef.lunarWeight))),
    (ctx.dateLunarSpacingElement.value = roundField(
      clampNumber(Number(availablePropertiesRef.lunarSpacing ?? 1), -20, 100),
    )),
    (ctx.dateLineGapElement.value = roundField(clampNumber(Number(availablePropertiesRef.lineGap ?? 8), 0, 200))),
    (ctx.dateOpacityElement.value = roundField(clampNumber(Number(availablePropertiesRef.opacity ?? 1) * 100, 0, 100))),
    (ctx.dateLeftElement.value = fitDateComponentToDimensions),
    (ctx.dateTopElement.value = fitDateComponentToDimensionsState),
    (ctx.dateScaleElement.value = dateFitComponent),
    (ctx.dateRotationElement.value = dateFitProperties),
    (ctx.dateScaleElement.disabled = false),
    (ctx.dateRotationElement.disabled = false)
}
