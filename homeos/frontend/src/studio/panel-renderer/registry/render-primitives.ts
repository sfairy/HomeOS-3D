/**
 * 面板渲染器共用的轻量绘制原语。
 *
 * 从 `sync-family` 拆出后，`camera-media` 这类被 runtime 面板单独加载的子模块
 * 不必再把整个 `sync-family`（以及它注册的组件族）拖进依赖图。
 */
import { clampNumberWithFallback } from '@/kernel/format/numeric'

export { clampNumberWithFallback }

export function normalizeCssColor(colorInput: any, fallbackColor: any) {
  const trimmedColor = String(colorInput || '').trim()
  return /^(#[\da-f]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%]+\))$/i.test(trimmedColor) ? trimmedColor : fallbackColor
}

export function appendSvgElement(svgParentElement: any, svgTagName: any, svgAttributes: Record<string, any> = {}) {
  const createdSvgElement = document.createElementNS('http://www.w3.org/2000/svg', svgTagName)
  for (const [svgAttributeName, svgAttributeValue] of Object.entries(svgAttributes))
    createdSvgElement.setAttribute(svgAttributeName, String(svgAttributeValue))
  return (svgParentElement.append(createdSvgElement), createdSvgElement)
}

/**
 * 摄像机舞台的视觉状态机。
 *
 * 单一来源：状态写进 `dataset.cameraVisualState`，同时切换 `is-connecting` / `is-ready` /
 * `is-unavailable` / `is-suspended` 与 `aria-busy`，样式全在 `renderer.css` 里（增量补齐）。
 * 扫描线元素（`.hb-camera-preview-scan-line`）缺失时在这里补齐，负责创建的那一份负责移除。
 */
export function createCameraVisualState(
  cameraPreviewStageElement: HTMLElement,
  onVisualStateChange: (visualState: string) => void = () => {},
) {
  let createdScanLineElement: HTMLElement | null = null
  if (!cameraPreviewStageElement.querySelector?.('.hb-camera-preview-scan-line')) {
    createdScanLineElement = document.createElement('i')
    createdScanLineElement.className = 'hb-camera-preview-scan-line'
    createdScanLineElement.setAttribute('aria-hidden', 'true')
    cameraPreviewStageElement.appendChild(createdScanLineElement)
  }
  return {
    setState(visualState: string) {
      cameraPreviewStageElement.dataset.cameraVisualState = visualState
      for (const [visualStateClass, isStateActive] of [
        ['is-connecting', ['connecting', 'reconnecting'].includes(visualState)],
        ['is-ready', visualState === 'ready'],
        ['is-unavailable', visualState === 'unavailable'],
        ['is-suspended', visualState === 'suspended'],
      ] as Array<[string, boolean]>)
        cameraPreviewStageElement.classList?.toggle(visualStateClass, isStateActive)
      cameraPreviewStageElement.setAttribute?.(
        'aria-busy',
        String(['connecting', 'reconnecting'].includes(visualState)),
      )
      onVisualStateChange(visualState)
    },
    dispose() {
      createdScanLineElement?.remove()
      createdScanLineElement = null
    },
  }
}
