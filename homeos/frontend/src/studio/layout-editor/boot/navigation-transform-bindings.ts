/**
 * 导航类检查器的「变换预览」输入绑定器工厂（从 `lifecycle.ts` 拆出，纯移动）。
 *
 * `bindTransformInspectorInput` 原为 `bootEditor` 闭包内的 const 箭头函数，
 * 逐行搬出后由工厂闭包注入 `editorCtx` 与 `removedComponent`，返回同签名绑定器；
 * 调用点（time / date / weather / line-chart）零改写。
 */
import { clampNumber } from '../editor'

export function createNavigationTransformInputBinder(editorCtx: any, removedComponent: (...args: any[]) => any) {
  return (
    inspectorElement: HTMLElement,
    componentType: string,
    colorPropertyByElement: Map<any, any>,
    propertyConfigByElement: Map<any, any>,
    transformInputSet: Set<any>,
    transformTargets: Record<'left' | 'top' | 'scale' | 'rotation', any>,
    resizePreview: (...args: any[]) => any,
  ) =>
    inspectorElement.addEventListener('input', (inputEvent) => {
      const inspectorComponent = removedComponent()
      if (!inspectorComponent || inspectorComponent.type !== componentType) return
      const inputElement = inputEvent.target as HTMLInputElement,
        colorPropertyKey = colorPropertyByElement.get(inputElement)
      if (colorPropertyKey) {
        editorCtx.editorRenderer?.previewComponentProperties(inspectorComponent.id, {
          [colorPropertyKey]: inputElement.value,
        })
        return
      }
      const propertyConfig = propertyConfigByElement.get(inputElement)
      if (propertyConfig) {
        if (String(inputElement.value).trim() === '' || !Number.isFinite(Number(inputElement.value))) return
        const propertyValue =
            clampNumber(Number(inputElement.value), propertyConfig.minimum, propertyConfig.maximum) /
            propertyConfig.divisor,
          nextProperties = {
            ...(inspectorComponent.properties || {}),
            [propertyConfig.property]: propertyValue,
          }
        editorCtx.editorRenderer?.previewComponentProperties(inspectorComponent.id, {
          [propertyConfig.property]: propertyValue,
        })
        propertyConfig.resizes && resizePreview(inspectorComponent, nextProperties)
        return
      }
      if (
        !transformInputSet.has(inputElement) ||
        String(inputElement.value).trim() === '' ||
        !Number.isFinite(Number(inputElement.value))
      )
        return
      const numericValue = Number(inputElement.value),
        canvasWidth = Number(editorCtx.activeProject.document.canvas.width || 2778),
        canvasHeight = Number(editorCtx.activeProject.document.canvas.height || 1940),
        positionWidth = Number(inspectorComponent.position?.width || 100),
        positionHeight = Number(inspectorComponent.position?.height || 100)
      if (inputElement === transformTargets.left) {
        const clampedLeft = clampNumber(numericValue, 0, 100)
        editorCtx.editorRenderer?.previewComponentTransform(inspectorComponent.id, {
          x: (canvasWidth * clampedLeft) / 100 - positionWidth / 2,
        })
      } else {
        if (inputElement === transformTargets.top) {
          const clampedTop = clampNumber(numericValue, 0, 100)
          editorCtx.editorRenderer?.previewComponentTransform(inspectorComponent.id, {
            y: (canvasHeight * clampedTop) / 100 - positionHeight / 2,
          })
        } else {
          if (inputElement === transformTargets.scale) {
            const clampedScale = clampNumber(numericValue, 1, 500)
            editorCtx.editorRenderer?.previewComponentTransform(inspectorComponent.id, {
              scale: clampedScale / 100,
            })
          } else {
            if (inputElement === transformTargets.rotation) {
              const clampedRotation = clampNumber(numericValue, -360, 360)
              editorCtx.editorRenderer?.previewComponentTransform(inspectorComponent.id, {
                rotation: clampedRotation,
              })
            }
          }
        }
      }
    })
}
