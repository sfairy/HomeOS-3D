/** 自动导图的「外观」与「机位」双状态（上游 `studio-auto-diagram-state.js`）。为什么外观要单独一份：机位快照每拖动一帧都可能变，混在一起会让「切主题」把视角也标脏；反过来，把主题塞进机位快照会让「恢复视角」把主题一起打回去。 */

import {
  normalizeNaturalPhase,
  normalizeSceneStyle,
  type NaturalPhaseId,
  type SceneStyleId,
} from '@/studio/shared/scene-styles'
import { normalizeMaterialThemeId } from '../materials/material-theme-source'

/** 父窗口 → 子窗口：外观变更。 */
export const AUTO_DIAGRAM_APPEARANCE_MESSAGE = 'homeos-floorplan-auto-diagram-appearance'

export interface AutoDiagramAppearance {
  sceneStyle: SceneStyleId
  naturalPhase: NaturalPhaseId
  materialThemeId?: string
}

/** 任意来源（组件属性 / postMessage / 查询串）→ 规范外观；非法值回落默认，材质主题 id 非法时省略。 */
export function normalizeAutoDiagramAppearance(input: any = {}): AutoDiagramAppearance {
  const materialThemeId = normalizeMaterialThemeId(input?.materialThemeId)
  return {
    sceneStyle: normalizeSceneStyle(input?.sceneStyle),
    naturalPhase: normalizeNaturalPhase(input?.naturalPhase),
    ...(materialThemeId ? { materialThemeId } : {}),
  }
}

/** 预嵌入查询串：首屏直接带上外观参数（材质主题沿用 3D 既有的 `material-theme` 参数名）。 */
export function setAutoDiagramPreviewParams(params: URLSearchParams, properties: any = {}): AutoDiagramAppearance {
  const appearance = normalizeAutoDiagramAppearance(properties)
  params.set('scene-style', appearance.sceneStyle)
  params.set('natural-phase', appearance.naturalPhase)
  if (appearance.materialThemeId) params.set('material-theme', appearance.materialThemeId)
  else params.delete('material-theme')
  return appearance
}

/** 嵌入页启动时从 URL 读取外观（没有参数时回落默认，不读取本机偏好）。 */
export function readAutoDiagramEmbedAppearance(): AutoDiagramAppearance {
  const params = new URLSearchParams(globalThis.location?.search || '')
  return normalizeAutoDiagramAppearance({
    sceneStyle: params.get('scene-style') ?? undefined,
    naturalPhase: params.get('natural-phase') ?? undefined,
    materialThemeId: params.get('material-theme') ?? undefined,
  })
}

const appearanceByFrame = new WeakMap<HTMLIFrameElement, AutoDiagramAppearance>()

/** 父页面 → 嵌入预览的外观同步：只在就绪且外观实际变化时发消息，避免每次重绘重复下发。 */
export function syncAutoDiagramAppearance(
  frame: HTMLIFrameElement | null | undefined,
  component: { id?: string; properties?: any } | null | undefined,
  origin: string = globalThis.location?.origin || window.location.origin,
): boolean {
  if (!frame?.contentWindow || !frame.classList.contains('is-ready')) return false
  const appearance = normalizeAutoDiagramAppearance(component?.properties)
  const previous = appearanceByFrame.get(frame)
  if (
    previous?.sceneStyle === appearance.sceneStyle &&
    previous?.naturalPhase === appearance.naturalPhase &&
    previous?.materialThemeId === appearance.materialThemeId
  )
    return false
  frame.contentWindow.postMessage(
    {
      type: AUTO_DIAGRAM_APPEARANCE_MESSAGE,
      componentId: component?.id,
      ...appearance,
    },
    origin,
  )
  appearanceByFrame.set(frame, appearance)
  return true
}

// 机位那一半保持原实现，只是从这里统一导出，避免调用方在两处之间来回找。
export {
  applyAutoDiagramCameraState,
  autoDiagramCameraSignature,
  normalizeAutoDiagramCamera,
  type AutoDiagramCameraSnapshot,
  type AutoDiagramCameraStateContext,
} from '../../dashboard-editor/lifecycle/auto-diagram-camera'
