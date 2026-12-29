/** Light statistics inspector sync */
import { lightStatistics3dSources } from '@/studio/shared/light-statistics-import'
import { clampNumber, normalizedFontWeight, roundField } from '../../editor'
import { setInspectorToggle } from '../basic'

interface LightStatisticsInspectorContext {
  activeProject: any
  activePagePath?: string
  lightStatisticsActionControlsElement: any
  lightStatisticsCountActiveColorElement: any
  lightStatisticsCountColorElement: any
  lightStatisticsCountGapElement: any
  lightStatisticsCountSizeElement: any
  lightStatisticsCountSpacingElement: any
  lightStatisticsCountVisibleElement: any
  lightStatisticsCountWeightElement: any
  lightStatisticsEntityButtonElement: any
  lightStatisticsEntityMenuElement: any
  lightStatisticsEntitySearchElement: any
  lightStatisticsHeightElement: any
  lightStatisticsIconActiveColorElement: any
  lightStatisticsIconColorElement: any
  lightStatisticsIconGapElement: any
  lightStatisticsIconSizeElement: any
  lightStatisticsIconVisibleElement: any
  lightStatisticsLabelElement: any
  lightStatisticsLeftElement: any
  lightStatisticsRotationElement: any
  lightStatisticsScaleElement: any
  lightStatisticsTitleColorElement: any
  lightStatisticsTitleElement: any
  lightStatisticsTitleSizeElement: any
  lightStatisticsTitleSpacingElement: any
  lightStatisticsTitleVisibleElement: any
  lightStatisticsTitleWeightElement: any
  lightStatisticsTopElement: any
  lightStatisticsWidthElement: any
  renderLightStatisticsEntityOptions: any
  setPickerButtonLabel: any
  syncPopupEntityPickerButton: any
  clearLightStatisticsSelection: any
  renderLightStatisticsButtonIcon: any
  renderLightStatisticsEntityList: any
  selectedComponentIdsSet: any
  statisticsComponentId: any
  statisticsReplaceIndex: any
  syncComponentActionControls: any
}

export function syncLightStatisticsInspector(ctx: LightStatisticsInspectorContext, lightStatisticsComponent: any) {
  const statisticsProperties = lightStatisticsComponent.properties || {},
    statisticsPosition = lightStatisticsComponent.position || {},
    statisticsCanvasWidthPx = Number(ctx.activeProject.document.canvas.width || 2778),
    statisticsCanvasHeightPx = Number(ctx.activeProject.document.canvas.height || 1940),
    statisticsWidthPx = Number(statisticsPosition.width || 100),
    statisticsHeightPx = Number(statisticsPosition.height || 100)
  ctx.statisticsComponentId &&
    ctx.statisticsComponentId !== lightStatisticsComponent.id &&
    ctx.clearLightStatisticsSelection()
  ctx.lightStatisticsLabelElement.value = statisticsProperties.label || ''
  ctx.lightStatisticsTitleElement.value = statisticsProperties.title || '数量'
  ctx.syncPopupEntityPickerButton(lightStatisticsComponent)
  setInspectorToggle(ctx.lightStatisticsIconVisibleElement, statisticsProperties.iconVisible !== false)
  setInspectorToggle(ctx.lightStatisticsTitleVisibleElement, statisticsProperties.titleVisible !== false)
  setInspectorToggle(ctx.lightStatisticsCountVisibleElement, statisticsProperties.countVisible !== false)
  ctx.renderLightStatisticsButtonIcon(statisticsProperties.icon ?? 'mdi:lightbulb-group-outline')
  ctx.lightStatisticsIconColorElement.value = statisticsProperties.iconColor || '#8b9298'
  ctx.lightStatisticsIconActiveColorElement.value = statisticsProperties.iconActiveColor || '#f2a20d'
  ctx.lightStatisticsIconSizeElement.value = roundField(Number(statisticsProperties.iconSize ?? 42))
  ctx.lightStatisticsTitleColorElement.value = statisticsProperties.titleColor || '#b9bbc0'
  ctx.lightStatisticsTitleSizeElement.value = roundField(Number(statisticsProperties.titleSize ?? 32))
  ctx.lightStatisticsTitleWeightElement.value = roundField(normalizedFontWeight(statisticsProperties.titleWeight, 0.3))
  ctx.lightStatisticsTitleSpacingElement.value = roundField(Number(statisticsProperties.titleSpacing ?? 1.2))
  ctx.lightStatisticsCountColorElement.value = statisticsProperties.countColor || '#b9bbc0'
  ctx.lightStatisticsCountActiveColorElement.value = statisticsProperties.countActiveColor || '#f2a20d'
  ctx.lightStatisticsCountSizeElement.value = roundField(Number(statisticsProperties.countSize ?? 34))
  ctx.lightStatisticsCountWeightElement.value = roundField(normalizedFontWeight(statisticsProperties.countWeight, 0.35))
  ctx.lightStatisticsCountSpacingElement.value = roundField(Number(statisticsProperties.countSpacing ?? 0))
  ctx.lightStatisticsIconGapElement.value = roundField(Number(statisticsProperties.iconGap ?? 4.5))
  ctx.lightStatisticsCountGapElement.value = roundField(Number(statisticsProperties.countGap ?? 4.5))
  ctx.lightStatisticsLeftElement.value = roundField(
    clampNumber(((Number(statisticsPosition.x || 0) + statisticsWidthPx / 2) / statisticsCanvasWidthPx) * 100, 0, 100),
  )
  ctx.lightStatisticsTopElement.value = roundField(
    clampNumber(
      ((Number(statisticsPosition.y || 0) + statisticsHeightPx / 2) / statisticsCanvasHeightPx) * 100,
      0,
      100,
    ),
  )
  ctx.lightStatisticsWidthElement.value = roundField((statisticsWidthPx / statisticsCanvasWidthPx) * 100)
  ctx.lightStatisticsHeightElement.value = roundField((statisticsHeightPx / statisticsCanvasHeightPx) * 100)
  ctx.lightStatisticsScaleElement.value = roundField(Number(lightStatisticsComponent.style?.scale || 1) * 100)
  ctx.lightStatisticsRotationElement.value = roundField(Number(statisticsPosition.rotation || 0))
  const isStatisticsMultiSelection = ctx.selectedComponentIdsSet.size > 1
  ctx.lightStatisticsWidthElement.disabled = isStatisticsMultiSelection
  ctx.lightStatisticsHeightElement.disabled = isStatisticsMultiSelection
  ctx.lightStatisticsScaleElement.disabled = false
  ctx.lightStatisticsRotationElement.disabled = false
  ctx.setPickerButtonLabel(
    ctx.lightStatisticsEntityButtonElement,
    ctx.statisticsReplaceIndex >= 0 ? '选择替换实体' : '选择一个实体',
  )
  ctx.renderLightStatisticsEntityList(lightStatisticsComponent)
  ctx.lightStatisticsEntityMenuElement.hidden ||
    ctx.renderLightStatisticsEntityOptions(ctx.lightStatisticsEntitySearchElement.value)
  const inspectorForm = ctx.lightStatisticsEntityButtonElement?.closest?.('#light-statistics-inspector') || null
  const sourceField = inspectorForm?.querySelector('#light-statistics-source-field') as HTMLElement | null
  const sourceSelect = inspectorForm?.querySelector('#light-statistics-source') as HTMLSelectElement | null
  if (sourceSelect && sourceField) {
    const activePagePath =
      ctx.activePagePath || ctx.activeProject?.pagePath || ctx.activeProject?.document?.activePagePath
    const { sources, defaultId } = lightStatistics3dSources(ctx.activeProject?.document, activePagePath)
    sourceField.hidden = sources.length < 2
    const owner = JSON.stringify([ctx.activeProject, activePagePath, lightStatisticsComponent.id])
    const previous = sourceSelect.dataset.owner === owner ? sourceSelect.value : ''
    sourceSelect.dataset.owner = owner
    const options = sources.map((source, index) => new Option(`${index + 1}. ${source.label}`, source.id))
    if (!defaultId && options.length) options.unshift(new Option('请选择 3D 交互来源', ''))
    sourceSelect.replaceChildren(...options)
    sourceSelect.value = sources.some((source) => source.id === previous) ? previous : defaultId
  }
  ctx.syncComponentActionControls(lightStatisticsComponent, ctx.lightStatisticsActionControlsElement)
}
