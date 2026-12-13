/** Title button inspector sync */
import { clampNumber, normalizedFontWeight, roundField } from '../../editor'
import { setInspectorToggle } from '../basic'

interface TitleButtonInspectorContext {
  activeProject: any
  findReplaceableComponents: any
  renderLightStatisticsIconPreview: any
  collectChangedTitleButtonStyleKeys: any
  syncPopupEntityPickerButton: any
  selectedComponentIdsSet: any
  syncComponentActionControls: any
  titleButtonActionControlsElement: any
  titleButtonApplyCountElement: any
  titleButtonApplyStyleElement: any
  titleButtonFrameColorElement: any
  titleButtonFrameOffsetXElement: any
  titleButtonFrameOffsetYElement: any
  titleButtonFrameSizeElement: any
  titleButtonFrameSpacingElement: any
  titleButtonFrameVisibleElement: any
  titleButtonFrameWidthElement: any
  titleButtonHeightElement: any
  titleButtonIconColorElement: any
  titleButtonIconLeftElement: any
  titleButtonIconSizeElement: any
  titleButtonIconTopElement: any
  titleButtonIconVisibleElement: any
  titleButtonLabelElement: any
  titleButtonLeftElement: any
  titleButtonMainColorElement: any
  titleButtonMainLeftElement: any
  titleButtonMainSizeElement: any
  titleButtonMainSpacingElement: any
  titleButtonMainTextElement: any
  titleButtonMainTopElement: any
  titleButtonMainVisibleElement: any
  titleButtonMainWeightElement: any
  titleButtonMarkerColorElement: any
  titleButtonMarkerLeftElement: any
  titleButtonMarkerSizeElement: any
  titleButtonMarkerTopElement: any
  titleButtonMarkerVisibleElement: any
  titleButtonRotationElement: any
  titleButtonScaleElement: any
  titleButtonSecondaryColorElement: any
  titleButtonSecondaryLeftElement: any
  titleButtonSecondaryLine1Element: any
  titleButtonSecondaryLine2Element: any
  titleButtonSecondaryLineGapElement: any
  titleButtonSecondarySizeElement: any
  titleButtonSecondarySpacingElement: any
  titleButtonSecondaryTopElement: any
  titleButtonSecondaryVisibleElement: any
  titleButtonSecondaryWeightElement: any
  titleButtonTopElement: any
  titleButtonWidthElement: any
}

export function syncTitleButtonInspector(ctx: TitleButtonInspectorContext, titleButtonComponent: any) {
  const titleProperties = titleButtonComponent.properties || {},
    titlePosition = titleButtonComponent.position || {},
    titleCanvasWidthPx = Number(ctx.activeProject.document.canvas.width || 2778),
    titleCanvasHeightPx = Number(ctx.activeProject.document.canvas.height || 1940),
    titleWidthPx = Number(titlePosition.width || 100),
    titleHeightPx = Number(titlePosition.height || 100)
  ;(ctx.titleButtonLabelElement.value = titleProperties.label || ''),
    ctx.syncPopupEntityPickerButton(titleButtonComponent),
    setInspectorToggle(ctx.titleButtonMainVisibleElement, titleProperties.mainTextVisible !== false),
    setInspectorToggle(ctx.titleButtonSecondaryVisibleElement, titleProperties.secondaryTextVisible !== false),
    setInspectorToggle(ctx.titleButtonFrameVisibleElement, titleProperties.frameVisible !== false),
    setInspectorToggle(ctx.titleButtonIconVisibleElement, titleProperties.iconVisible !== false),
    (ctx.titleButtonMainTextElement.value = titleProperties.mainText || '')
  const secondaryLines = String(titleProperties.secondaryText || '')
    .split(/\r?\n/)
    .slice(0, 2)
  ;(ctx.titleButtonSecondaryLine1Element.value = secondaryLines[0] || ''),
    (ctx.titleButtonSecondaryLine2Element.value = secondaryLines[1] || ''),
    (ctx.titleButtonMainColorElement.value = titleProperties.mainColor || '#b9bbc0'),
    (ctx.titleButtonSecondaryColorElement.value = titleProperties.secondaryColor || '#70737b'),
    (ctx.titleButtonMainSizeElement.value = roundField(Number(titleProperties.mainSize ?? 34))),
    (ctx.titleButtonSecondarySizeElement.value = roundField(Number(titleProperties.secondarySize ?? 12))),
    (ctx.titleButtonMainWeightElement.value = roundField(normalizedFontWeight(titleProperties.mainWeight, 0.3))),
    (ctx.titleButtonSecondaryWeightElement.value = roundField(
      normalizedFontWeight(titleProperties.secondaryWeight, 0.2),
    )),
    (ctx.titleButtonMainSpacingElement.value = roundField(Number(titleProperties.mainSpacing ?? 1))),
    (ctx.titleButtonSecondarySpacingElement.value = roundField(Number(titleProperties.secondarySpacing ?? 2))),
    (ctx.titleButtonSecondaryLineGapElement.value = roundField(Number(titleProperties.secondaryLineGap ?? 2))),
    (ctx.titleButtonMainLeftElement.value = roundField(Number(titleProperties.mainTextLeft ?? 5.5))),
    (ctx.titleButtonMainTopElement.value = roundField(Number(titleProperties.mainTextTop ?? 45))),
    (ctx.titleButtonSecondaryLeftElement.value = roundField(Number(titleProperties.secondaryTextLeft ?? 54))),
    (ctx.titleButtonSecondaryTopElement.value = roundField(Number(titleProperties.secondaryTextTop ?? 43))),
    ctx.renderLightStatisticsIconPreview(titleProperties.icon || ''),
    (ctx.titleButtonIconColorElement.value = titleProperties.iconColor || '#b9bbc0'),
    (ctx.titleButtonIconSizeElement.value = roundField(Number(titleProperties.iconSize ?? 30))),
    (ctx.titleButtonIconLeftElement.value = roundField(Number(titleProperties.iconLeft ?? 50))),
    (ctx.titleButtonIconTopElement.value = roundField(Number(titleProperties.iconTop ?? 45))),
    (ctx.titleButtonFrameColorElement.value = titleProperties.frameColor || '#60636a'),
    (ctx.titleButtonFrameWidthElement.value = roundField(Number(titleProperties.frameWidth ?? 1.5))),
    (ctx.titleButtonFrameSizeElement.value = roundField(Number(titleProperties.frameSize ?? 100))),
    (ctx.titleButtonFrameSpacingElement.value = roundField(Number(titleProperties.frameSpacing ?? 100))),
    (ctx.titleButtonFrameOffsetXElement.value = roundField(Number(titleProperties.frameOffsetX ?? 0))),
    (ctx.titleButtonFrameOffsetYElement.value = roundField(Number(titleProperties.frameOffsetY ?? 0))),
    (ctx.titleButtonMarkerColorElement.value = titleProperties.markerColor || '#f2a20d'),
    (ctx.titleButtonMarkerSizeElement.value = roundField(Number(titleProperties.markerSize ?? 10))),
    (ctx.titleButtonMarkerLeftElement.value = roundField(Number(titleProperties.markerLeft ?? 1.8))),
    (ctx.titleButtonMarkerTopElement.value = roundField(Number(titleProperties.markerTop ?? 84)))
  const isMarkerVisible = titleProperties.markerVisible !== false
  setInspectorToggle(ctx.titleButtonMarkerVisibleElement, isMarkerVisible),
    (ctx.titleButtonLeftElement.value = roundField(
      clampNumber(((Number(titlePosition.x || 0) + titleWidthPx / 2) / titleCanvasWidthPx) * 100, 0, 100),
    )),
    (ctx.titleButtonTopElement.value = roundField(
      clampNumber(((Number(titlePosition.y || 0) + titleHeightPx / 2) / titleCanvasHeightPx) * 100, 0, 100),
    )),
    (ctx.titleButtonWidthElement.value = roundField((titleWidthPx / titleCanvasWidthPx) * 100)),
    (ctx.titleButtonHeightElement.value = roundField((titleHeightPx / titleCanvasHeightPx) * 100)),
    (ctx.titleButtonScaleElement.value = roundField(Number(titleButtonComponent.style?.scale || 1) * 100)),
    (ctx.titleButtonRotationElement.value = roundField(Number(titlePosition.rotation || 0)))
  const isTitleMultiSelection = ctx.selectedComponentIdsSet.size > 1
  for (const titleSizeInputElement of [ctx.titleButtonWidthElement, ctx.titleButtonHeightElement])
    titleSizeInputElement.disabled = isTitleMultiSelection
  ;(ctx.titleButtonRotationElement.disabled = false), (ctx.titleButtonScaleElement.disabled = false)
  const titleReplaceableCount = ctx.findReplaceableComponents(titleButtonComponent).length,
    titleApplyTargetCount = ctx.collectChangedTitleButtonStyleKeys(titleButtonComponent).length
  ;(ctx.titleButtonApplyStyleElement.disabled = !titleReplaceableCount || !titleApplyTargetCount),
    (ctx.titleButtonApplyCountElement.textContent = titleApplyTargetCount + ' 项修改'),
    (ctx.titleButtonApplyStyleElement.textContent = '一键应用到同类型控件'),
    ctx.syncComponentActionControls(titleButtonComponent, ctx.titleButtonActionControlsElement)
}
