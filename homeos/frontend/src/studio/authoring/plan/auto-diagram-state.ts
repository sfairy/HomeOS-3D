/**
 * 自动导图的「外观」与「机位」双状态（上游 `studio-auto-diagram-state.js`）。
 *
 * 两个状态刻意分开存：
 * - **机位**（`cameraSnapshot`）：用户拖出来的视角，进撤销栈，随草稿保存；
 * - **外观**（`materialThemeId` 等）：材质主题这类「换的是观感、不是视角」的选择，
 *   单独一份，切换时只需给预览 iframe 推一条消息，不必重绘整页。
 *
 * 为什么外观要单独一份：机位快照每拖动一帧都可能变，混在一起会让「切主题」把
 * 视角也标脏；反过来，把主题塞进机位快照会让「恢复视角」把主题一起打回去。
 *
 * 本模块只做纯函数与消息发送；真正的写入走调用方的 `mutateDocument`（进撤销栈）。
 */

import { normalizeMaterialThemeId, type MaterialThemeDocument } from '../materials/material-theme-source'

/** 导图组件上的外观属性（写进 `component.properties`）。 */
export interface AutoDiagramAppearance {
  /** 材质主题 id；`null` = 用组件自身的场景风格。 */
  materialThemeId: string | null
  /** 主题被删除/不可用时的兜底基底风格（缺省 `default`）。 */
  baseStyle: 'default' | 'warm-wood' | 'natural-wood'
}

/** 预览 iframe 的查询参数名（子窗口启动时据此首屏选中主题）。 */
export const AUTO_DIAGRAM_THEME_PARAM = 'material-theme'

/** 父窗口 → 子窗口：外观变更。 */
export const AUTO_DIAGRAM_APPEARANCE_MESSAGE = 'homeos-floorplan-auto-diagram-appearance'

const BASE_STYLES = new Set(['default', 'warm-wood', 'natural-wood'])

/** 归一化外观：非法值一律回落，不抛错（历史草稿里可能什么都没有）。 */
export function normalizeAutoDiagramAppearance(raw: unknown): AutoDiagramAppearance {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const baseStyle =
    typeof record.baseStyle === 'string' && BASE_STYLES.has(record.baseStyle)
      ? (record.baseStyle as AutoDiagramAppearance['baseStyle'])
      : 'default'
  return {
    materialThemeId: normalizeMaterialThemeId(record.materialThemeId),
    baseStyle,
  }
}

/** 从组件属性里读外观（属性是混合袋，缺字段时给出稳定默认值）。 */
export function readAutoDiagramAppearance(
  properties: Record<string, unknown> | null | undefined,
): AutoDiagramAppearance {
  return normalizeAutoDiagramAppearance({
    materialThemeId: properties?.materialThemeId,
    baseStyle: properties?.sceneStyle,
  })
}

/** 外观签名：同签名不重复写文档（避免切一次主题塞一条历史）。 */
export function autoDiagramAppearanceSignature(appearance: AutoDiagramAppearance): string {
  return JSON.stringify([appearance.materialThemeId, appearance.baseStyle])
}

/** 给定一份主题文档，推导应写进组件的外观（主题的 `baseStyle` 是兜底基底）。 */
export function appearanceFromTheme(theme: MaterialThemeDocument | null): AutoDiagramAppearance {
  return normalizeAutoDiagramAppearance({
    materialThemeId: theme?.id ?? null,
    baseStyle: theme?.baseStyle,
  })
}

/** 外观 → 预览 iframe 的查询参数（首屏就能选中主题，不用等一条消息）。 */
export function autoDiagramPreviewThemeParams(appearance: AutoDiagramAppearance): Record<string, string> {
  return appearance.materialThemeId ? { [AUTO_DIAGRAM_THEME_PARAM]: appearance.materialThemeId } : {}
}

/** 父窗口 → 预览 iframe：把外观推进去。幂等，可以在每次渲染时调用。 */
export function postAutoDiagramAppearance(
  frame: HTMLIFrameElement | null | undefined,
  componentId: string,
  appearance: AutoDiagramAppearance,
): void {
  const contentWindow = frame?.contentWindow
  if (!contentWindow || !componentId) return
  contentWindow.postMessage(
    {
      type: AUTO_DIAGRAM_APPEARANCE_MESSAGE,
      componentId,
      command: 'apply',
      materialThemeId: appearance.materialThemeId,
      baseStyle: appearance.baseStyle,
    },
    window.location.origin,
  )
}

/** 处理一条外观消息所需的上下文（显式传入，模块函数不读闭包）。 */
export interface AutoDiagramAppearanceStateContext {
  componentId: string
  source: MessageEventSource | null
  appearance: unknown
  signatureOf: (appearance: AutoDiagramAppearance) => string
  document: () => unknown
  findComponent: (document: unknown, componentId: string) => { component?: { type?: string } } | null | undefined
  mutate: (mutator: (draft: unknown) => void) => unknown
}

/**
 * 把外观写进 `component.properties`（`materialThemeId` 与兜底基底）。
 *
 * 与机位同样的受理条件：必须是该组件自己的预览 iframe 发的消息。
 */
export function applyAutoDiagramAppearanceState(
  context: AutoDiagramAppearanceStateContext,
  savedSignatures: Map<string, string>,
): void {
  if (!context.componentId || !context.source) return
  const frame = document.querySelector<HTMLIFrameElement>(
    '.hb-component[data-component-id="' + CSS.escape(context.componentId) + '"] .hb-floorplan-auto-diagram-preview',
  )
  if (!frame || frame.contentWindow !== context.source) return
  const component = context.findComponent(context.document(), context.componentId)?.component
  if (component?.type !== 'floorplan-auto-diagram') return
  const appearance = normalizeAutoDiagramAppearance(context.appearance)
  const signature = context.signatureOf(appearance)
  if (savedSignatures.get(context.componentId) === signature) return
  savedSignatures.set(context.componentId, signature)
  context.mutate((draft) => {
    const draftComponent = context.findComponent(draft, context.componentId)?.component as
      | { type?: string; properties?: Record<string, unknown> }
      | undefined
    if (draftComponent?.type !== 'floorplan-auto-diagram') return
    draftComponent.properties = {
      ...(draftComponent.properties || {}),
      materialThemeId: appearance.materialThemeId,
      sceneStyle: appearance.baseStyle,
    }
  })
}

// 机位那一半保持原实现，只是从这里统一导出，避免调用方在两处之间来回找。
export {
  applyAutoDiagramCameraState,
  autoDiagramCameraSignature,
  normalizeAutoDiagramCamera,
  type AutoDiagramCameraSnapshot,
  type AutoDiagramCameraStateContext,
} from '../../dashboard-editor/home/lifecycle-auto-diagram-camera'
