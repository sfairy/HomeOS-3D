import { renderFlowLine } from './flow-line'
import { renderInteraction3d } from '../../bridge/bridge'
import type {
  PageBackgroundPosition,
  PAGE_BACKGROUND_TYPE as PageBackgroundTypeName,
} from '@/studio/shared/page-background'
import { mountPageBackgroundLayer } from '@/kernel/ui/page-background-layer'
import { staticAssetImageSource } from '@/kernel/assets/asset-state'
import { prewarmCameraMedia, cameraRecordNeedsHlsPrewarm } from './camera-media'
export { prewarmCameraMedia, cameraRecordNeedsHlsPrewarm }
export { renderLineChartDetails } from './line-chart-details'

export { setBuiltinAssetVersions, staticAssetImageSource } from '@/kernel/assets/asset-state'

export {
  lightStatisticsEntityStateStatus,
  lightStatisticsEntitySupport,
} from '../controls/light-statistics-runtime'
export { formatLineChartValue } from '../controls/line-chart-runtime'
export {
  doorWindowPerspectiveCorners,
  doorWindowPerspectiveMatrix,
} from '../controls/door-window-runtime'
export { formatPresenceDuration } from '../controls/presence-runtime'
export {
  presenceHistoryBuckets,
  presenceMotionEventConfig,
  presenceSensorPresentation,
  presenceStateTimestamp,
} from '../controls/presence-runtime'

export {
  coverComponentIsDream,
  iconButtonEffectLightVisualAwaiting,
  iconButtonEffectLightVisualState,
  vacuumMapImageSource,
} from './cover-climate-state'
export { renderAirConditionerAirflowLayer } from './sync-family'
export { renderIconButtonEffectLayer } from './sync-family'

import { installRegistryComponents, loadComponentFamilies } from './sync-family'

import { domElement } from '@/studio/shared/util/dom'
export {
  componentFamilyByType,
  componentFamiliesForDocument,
  componentFamiliesForTypes,
} from './sync-family'
const rendererByComponentType = new Map<string, any>()

function registerComponent(componentType: any, componentDefinition: any) {
  rendererByComponentType.set(componentType, componentDefinition)
}

registerComponent('interaction3d', {
  render: renderInteraction3d,
})
registerComponent('flow-line', {
  render: renderFlowLine,
})
// 页面背景：主页面宿主。
const PAGE_BACKGROUND_COMPONENT_TYPE: typeof PageBackgroundTypeName = 'page-background'
registerComponent(PAGE_BACKGROUND_COMPONENT_TYPE, {
  render(
    pageBackgroundComponent: { properties?: unknown; position?: PageBackgroundPosition } | undefined,
    renderEnvironment: any,
  ) {
    return mountPageBackgroundLayer({
      background: pageBackgroundComponent?.properties ?? pageBackgroundComponent,
      component: pageBackgroundComponent,
      canvas: renderEnvironment?.document?.canvas,
      resolveAssetUrl: staticAssetImageSource,
      editable: renderEnvironment?.editable === true,
    })
  },
})

installRegistryComponents(registerComponent)

/** 组件族按 chunk 懒加载，由调用方决定要哪些：这里**不能**在模块顶层启动全量加载：`registry/index.ts` 同时被展示端引入，模块顶层`import()` 会让展示端无条件下载全部 8 个族。 */
export function ensureRegistryComponents(families?: Iterable<string>): Promise<string[]> {
  return loadComponentFamilies(registerComponent, families)
}

export function renderRegisteredComponent(componentProps: any, renderEnvironment: any) {
  const registeredRenderer = rendererByComponentType.get(componentProps.type)
  if (registeredRenderer) return registeredRenderer.render(componentProps, renderEnvironment)
  const unknownComponentBox = domElement(document, 'div', 'hb-unknown-component')
  const unknownComponentTitle = domElement(document, 'strong', null, '控件尚未实现')
  const unknownComponentTypeElement = document.createElement('span')
  return (
    (unknownComponentTypeElement.textContent = componentProps.type),
    unknownComponentBox.append(unknownComponentTitle, unknownComponentTypeElement),
    unknownComponentBox
  )
}
