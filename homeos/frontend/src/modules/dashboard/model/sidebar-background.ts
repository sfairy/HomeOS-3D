/** 「共享组件 → Vue 侧边栏」的桥接。 */
import {
  normalizePageBackground,
  type PageBackground,
  type PageBackgroundLegacyPosition,
} from '@/modules/layout/page-background'

/** 文档里的页面背景组件类型（与 `PAGE_BACKGROUND_TYPE` 同值，这里不反向依赖 studio）。 */
const PAGE_BACKGROUND_COMPONENT_TYPE = 'page-background'

/** 侧边栏背景快照：`background` 为 `null` 表示当前仪表盘没有共享背景。 */
type SharedSidebarBackgroundSnapshot = {
  /** 已折算成「侧边栏坐标系」的背景配置；`null` = 没有共享背景。 */
  background: PageBackground | null
  /** 来源仪表盘 id（切项目时用于指纹去重，也方便排查）。 */
  projectId: string
}

const EMPTY_SNAPSHOT: SharedSidebarBackgroundSnapshot = Object.freeze({
  background: null,
  projectId: '',
})

let snapshot: SharedSidebarBackgroundSnapshot = EMPTY_SNAPSHOT
const listeners = new Set<() => void>()

function clampPercent(value: unknown, min: number, fallback: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(100, Math.max(min, parsed))
}

/** 画布尺寸（缺省与渲染器一致）。 */
function canvasSize(canvas?: { width?: number; height?: number }) {
  return {
    width: Math.max(1, Number(canvas?.width || 2778)),
    height: Math.max(1, Number(canvas?.height || 1940)),
  }
}

/** 组件 `position`（画布 px）→ 百分比盒。 */
function sharedSidebarPositionPercentages(
  position: { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null | undefined,
  canvas?: { width?: number; height?: number },
): PageBackgroundLegacyPosition | undefined {
  if (!position || typeof position !== 'object') return undefined
  const { width: canvasWidth, height: canvasHeight } = canvasSize(canvas)
  const width = Number(position.width)
  const height = Number(position.height)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined
  const x = Number(position.x)
  const y = Number(position.y)
  return {
    x: clampPercent((Number.isFinite(x) ? x : 0) / (canvasWidth / 100), 0, 0),
    y: clampPercent((Number.isFinite(y) ? y : 0) / (canvasHeight / 100), 0, 0),
    width: clampPercent(width / (canvasWidth / 100), 0.1, 100),
    height: clampPercent(height / (canvasHeight / 100), 0.1, 100),
  }
}

/** 从仪表盘文档里取「共享组件顶层的页面背景」，折算成侧边栏用的配置。只认 `sharedComponents` 顶层：后端也只允许共享组件顶层与页面顶层，嵌套的那一份会被保存期校验拒绝，前端没必要替它兜底。 */
function sidebarBackgroundFromSharedComponent(
  documentPayload: unknown,
  canvas?: { width?: number; height?: number },
): PageBackground | null {
  const documentRecord = documentPayload as { sharedComponents?: unknown } | null | undefined
  const sharedComponents: unknown[] = Array.isArray(documentRecord?.sharedComponents)
    ? documentRecord.sharedComponents
    : []
  const component = sharedComponents.find(
    (candidate) => (candidate as { type?: unknown } | null)?.type === PAGE_BACKGROUND_COMPONENT_TYPE,
  ) as { properties?: unknown; position?: unknown } | undefined
  if (!component) return null

  const background = normalizePageBackground(component.properties)
  if (background.layoutMode !== 'free') return background
  const percentages = sharedSidebarPositionPercentages(
    component.position as Record<string, unknown> | undefined,
    canvas ?? (documentRecord as { canvas?: { width?: number; height?: number } } | null | undefined)?.canvas,
  )
  // 自由布局但组件盒本身不可用（缺 width/height）时退回铺满：在侧边栏里画一块「尺寸未知」的图，用户只会以为背景坏了。
  return percentages ? normalizePageBackground({ ...background, legacyPosition: percentages }) : background
}

/** 当前快照（供首帧读取与外部排查）。 */
export function getSharedSidebarBackground(): SharedSidebarBackgroundSnapshot {
  return snapshot
}

/** 订阅快照变化；返回取消订阅函数。 */
export function subscribeSharedSidebarBackground(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function publish(next: SharedSidebarBackgroundSnapshot) {
  const previous = snapshot
  const unchanged =
    previous.projectId === next.projectId && JSON.stringify(previous.background) === JSON.stringify(next.background)
  if (unchanged) return
  snapshot = next
  for (const listener of listeners) listener()
}

/** 发布「当前仪表盘」的共享背景（展示端每次拿到草稿后调用）。不传 `document` 时视为「这个项目没有共享背景」，会清空快照并让侧边栏回退到`layoutConfig.sidebarBackground`。 */
export function publishSharedSidebarBackground(
  projectId: string,
  documentPayload?: unknown,
  canvas?: { width?: number; height?: number },
): void {
  publish({
    projectId: String(projectId || ''),
    background: sidebarBackgroundFromSharedComponent(documentPayload, canvas),
  })
}

/** 离开展示页（或加载失败）时清空：侧边栏立刻回退到本地设置。 */
export function clearSharedSidebarBackground(): void {
  publish(EMPTY_SNAPSHOT)
}
