import { renderFlowLine } from './flow-line'
import { renderInteraction3d } from '../../bridge/bridge'
import type {
  PageBackgroundPosition,
  PAGE_BACKGROUND_TYPE as PageBackgroundTypeName,
} from '@/studio/shared/page-background'
/** 复用 dashboard 侧现成的背景图层实现（DOM 版），避免 3D 侧再写一份像素盒口径。 */
import { mountPageBackgroundLayer } from '@/modules/dashboard/components/shell/page-background-layer'
import { staticAssetImageSource } from '@/core/assets/asset-state'
import { prewarmCameraMedia, cameraRecordNeedsHlsPrewarm } from './camera-media'
export { prewarmCameraMedia, cameraRecordNeedsHlsPrewarm }
export { renderLineChartDetails } from './line-chart-details'

export { setBuiltinAssetVersions, staticAssetImageSource } from '@/core/assets/asset-state'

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
  presenceSensorStateClassNames,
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

import { installRegistryComponents, loadComponentFamilies, prefetchComponentFamiliesIdle } from './sync-family'
import { componentFamilyByType as lazyComponentFamilyByType } from './component-families'

import { domElement } from '@/studio/shared/util/dom'
export {
  componentFamilyByType,
  componentFamiliesForDocument,
  componentFamiliesForTypes,
} from './sync-family'
const rendererByComponentType = new Map<string, any>()
/** 每个已渲染元素在首次渲染时记录的静态签名，用于原地 patch 前判断结构/静态样式是否变化。 */
const staticSignatureByElement = new WeakMap<object, string>()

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
      backgroundReady: renderEnvironment?.backgroundReady,
      cleanup: renderEnvironment?.cleanup,
    })
  },
})

installRegistryComponents(registerComponent)

/** 组件族按 chunk 懒加载，由调用方决定要哪些：这里**不能**在模块顶层启动全量加载：`registry/index.ts` 同时被展示端引入，模块顶层`import()` 会让展示端无条件下载全部 8 个族。 */
export function ensureRegistryComponents(families?: Iterable<string>): Promise<string[]> {
  return loadComponentFamilies(registerComponent, families)
}

let idlePrefetchCancel: (() => void) | null = null

/** 空闲分批补齐未加载的组件族；重复调用复用同一轮预取，避免每份文档 setDocument 都起一批调度器。 */
export function prefetchRegistryComponentsIdle(families?: Iterable<string>): () => void {
  if (idlePrefetchCancel) return idlePrefetchCancel
  let wrapped: () => void
  const cancel = prefetchComponentFamiliesIdle(registerComponent, families, () => {
    if (idlePrefetchCancel === wrapped) idlePrefetchCancel = null
  })
  wrapped = () => {
    if (idlePrefetchCancel === wrapped) idlePrefetchCancel = null
    cancel()
  }
  idlePrefetchCancel = wrapped
  return wrapped
}

export function renderRegisteredComponent(componentProps: any, renderEnvironment: any) {
  const registeredRenderer = rendererByComponentType.get(componentProps.type)
  if (registeredRenderer) {
    const renderedElement = registeredRenderer.render(componentProps, renderEnvironment)
    if (renderedElement && typeof registeredRenderer.staticSignature == 'function') {
      const staticSignature = registeredRenderer.staticSignature(componentProps, renderEnvironment)
      if (staticSignature !== undefined) staticSignatureByElement.set(renderedElement, staticSignature)
    }
    return renderedElement
  }
  const pendingFamily = lazyComponentFamilyByType[componentProps.type]
  const unknownComponentBox = domElement(
    document,
    'div',
    pendingFamily ? 'hb-unknown-component hb-unknown-component--loading' : 'hb-unknown-component',
  )
  const unknownComponentTitle = domElement(document, 'strong', null, pendingFamily ? '控件加载中' : '控件尚未实现')
  const unknownComponentTypeElement = document.createElement('span')
  return (
    (unknownComponentTypeElement.textContent = componentProps.type),
    unknownComponentBox.append(unknownComponentTitle, unknownComponentTypeElement),
    unknownComponentBox
  )
}

/**
 * 尝试原地增量更新已有组件 DOM。
 * 返回 true 表示已完成 patch（调用方不应再 cleanup/replace）；false 表示需要回退整树重建。
 */
export function patchRegisteredComponent(
  componentProps: any,
  renderEnvironment: any,
  existingElement: HTMLElement | null | undefined,
): boolean {
  const registeredRenderer = rendererByComponentType.get(componentProps?.type)
  if (!existingElement || !registeredRenderer || typeof registeredRenderer.patch != 'function') return false
  if (typeof registeredRenderer.staticSignature == 'function') {
    const nextSignature = registeredRenderer.staticSignature(componentProps, renderEnvironment)
    if (nextSignature === undefined || staticSignatureByElement.get(existingElement) !== nextSignature) return false
  }
  try {
    return registeredRenderer.patch(existingElement, componentProps, renderEnvironment) === true
  } catch {
    return false
  }
}
