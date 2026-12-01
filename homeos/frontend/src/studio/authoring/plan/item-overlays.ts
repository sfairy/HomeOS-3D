/**
 * 平面图上的**物品叠加层**：两件互不相干、但都属于「画在物件本体之上的装饰」的小事。
 *
 * ## 为什么合成一个模块
 *
 * 两者都是「一个 2D 上下文 + 一点物件信息 → 改绘制状态 / 画几笔」，谁都不需要画布细节，
 * 也都只有几十行。分开成两个平铺文件时，`plan/` 目录里会出现
 * `studio-plan-item-ghosting.ts`（47 行）与 `strip-light-glyph.ts`（59 行）这种
 * 「名字读不出层级、行数不够独立成题」的条目。合起来后，目录里少两条噪音，
 * 「平面图的叠加层都在这里」也成了一个可以自查的边界。
 *
 * 两件事各自的语义：
 *
 * 1. {@link applySuspendedItemStyle} —— **悬空件**虚化。未选中且真实包围盒最低点 > 8cm
 *    的物件整体压到 42% 透明度并转虚线。挂画 / 壁灯 / 挂墙电视不虚化会被读成落地实心块，
 *    这是户型图与上游观感差异的主要来源。
 * 2. {@link drawStripLightPlanGlyph} —— **灯带**的平面符号。立装画外框 + 内嵌发光条，
 *    卧装画一条细长灯管；非灯带返回 `false`，由调用方继续画通用灯符号。
 */
import { stripIsStanding } from '../items/studio-item-posture'

/* ------------------------------------------------------------------ *
 * 悬空件虚化
 * ------------------------------------------------------------------ */

export interface PlanSuspendBounds {
  min: number
  max: number
  /** 是否真的取到了模型几何（拿不到时不能凭空虚化）。 */
  exact: boolean
}

export interface PlanSuspendStyleDeps {
  /** 平面画布 2D 上下文（只用到这两个属性）。 */
  planCanvasRenderer: {
    globalAlpha: number
    setLineDash: (segments: number[]) => void
  }
  /** 物件真实高度包围盒；不提供时一律按「不悬空」处理。 */
  heightBoundsOf?: (itemId: string) => PlanSuspendBounds | null
}

/** 悬空判定阈值（米）：`rc` 的 `min > 0.08`。 */
export const SUSPENDED_MIN_ELEVATION = 0.08
/** 悬空件的整体透明度（`globalAlpha *= 0.42`）。 */
export const SUSPENDED_ALPHA = 0.42
/** 悬空件的边框节奏（`setLineDash([5,3])`）。 */
export const SUSPENDED_DASH = [5, 3]

export function applySuspendedItemStyle(
  deps: PlanSuspendStyleDeps,
  planItem: { id?: unknown },
  isSelected: boolean,
): void {
  // 选中件必须画实：虚化会让「拖哪一条边」看不准。
  if (isSelected) return
  const bounds = deps.heightBoundsOf?.(String(planItem.id ?? ''))
  if (!bounds?.exact || !(bounds.min > SUSPENDED_MIN_ELEVATION)) return
  deps.planCanvasRenderer.globalAlpha *= SUSPENDED_ALPHA
  deps.planCanvasRenderer.setLineDash(SUSPENDED_DASH)
}

/* ------------------------------------------------------------------ *
 * 灯带平面符号
 * ------------------------------------------------------------------ */

/**
 * 画灯带平面符号。
 *
 * @param planCanvasRenderer 平面图画布上下文（调用方传的是宿主注入的绘制器）
 * @param planItem 平面标记条目（只有 `type` / `stripAxis` 参与判断）
 * @param itemPixelWidth 该标记在平面上的像素宽
 * @param itemPixelDepth 该标记在平面上的像素深
 * @param lampOn 灯是否点亮（决定发光色）
 * @returns 是否已按灯带画完（非灯带返回 `false`，由调用方继续画通用灯符号）
 */
export function drawStripLightPlanGlyph(
  planCanvasRenderer: CanvasRenderingContext2D,
  planItem: unknown,
  itemPixelWidth: number,
  itemPixelDepth: number,
  lampOn: boolean,
): boolean {
  if (!stripIsStanding(planItem)) {
    // 卧装的灯带也有专属画法（发光条），只有「不是灯带」才交给调用方。
    if ((planItem as { type?: string } | null | undefined)?.type !== 'striplight') return false
    const lampBodyRadius = Math.min(7, itemPixelDepth * 0.42)
    planCanvasRenderer.beginPath()
    planCanvasRenderer.roundRect(
      -itemPixelWidth / 2,
      -itemPixelDepth * 0.34,
      itemPixelWidth,
      itemPixelDepth * 0.68,
      lampBodyRadius,
    )
    planCanvasRenderer.fill()
    planCanvasRenderer.stroke()
    planCanvasRenderer.strokeStyle = lampOn ? 'rgba(255, 238, 195, .95)' : 'rgba(196, 207, 216, .42)'
    planCanvasRenderer.lineWidth = Math.max(2, itemPixelDepth * 0.12)
    planCanvasRenderer.beginPath()
    planCanvasRenderer.moveTo(-itemPixelWidth * 0.42, 0)
    planCanvasRenderer.lineTo(itemPixelWidth * 0.42, 0)
    planCanvasRenderer.stroke()
    return true
  }

  const standingStripInset = Math.min(itemPixelWidth, itemPixelDepth) * 0.3
  planCanvasRenderer.beginPath()
  planCanvasRenderer.rect(-itemPixelWidth / 2, -itemPixelDepth / 2, itemPixelWidth, itemPixelDepth)
  planCanvasRenderer.fill()
  planCanvasRenderer.stroke()
  planCanvasRenderer.strokeStyle = lampOn ? 'rgba(255, 193, 116, .95)' : 'rgba(25, 34, 43, .5)'
  planCanvasRenderer.lineWidth = 1
  planCanvasRenderer.beginPath()
  planCanvasRenderer.rect(
    -itemPixelWidth / 2 + standingStripInset,
    -itemPixelDepth / 2 + standingStripInset,
    Math.max(itemPixelWidth - standingStripInset * 2, 0.6),
    Math.max(itemPixelDepth - standingStripInset * 2, 0.6),
  )
  planCanvasRenderer.stroke()
  return true
}
