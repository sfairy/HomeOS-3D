import { clamp, planLabelProjectionMetrics } from './geometry'
import { drawTrackedText } from './canvas-primitives'
import { finite, normalizeLabelText } from '../loaders/normalization'
import { dashboardCanvasFont } from '@/studio/shared/dashboard-fonts'

export type PlanLabelPainterSpec = {
  title?: string
  subtitle?: string
  titleSpacing?: number
  subtitleSpacing?: number
  lineLength?: number
}

export type PlanLabelPainterColors = {
  text: string
  line?: string | null
}

/**
 * 在「以铭牌中心为原点」的坐标系里绘画铭牌（标题 / 图标 / 副标题 / 底线）。
 * 平面画布与 3D 贴图共用这一份排版：字体大小只随高度缩放、水平位置按宽度比例摆放，
 * 3D 贴图只需按实际宽高比等比建画布并平移到中心，字形比例就与平面图完全一致。
 */
export function paintPlanLabel(
  painter: CanvasRenderingContext2D,
  widthPx: number,
  heightPx: number,
  labelSpec: PlanLabelPainterSpec,
  colors: PlanLabelPainterColors,
  deriveLineColor: (textColor: string) => string,
): void {
  const metrics = planLabelProjectionMetrics(widthPx, heightPx, labelSpec.lineLength)
  painter.fillStyle = colors.text
  const titleFontSize = metrics.titleFontSize
  painter.font = dashboardCanvasFont('700 ' + titleFontSize + 'px', 'sans-serif')
  drawTrackedText(
    painter,
    normalizeLabelText(labelSpec.title, '家庭总览', 24),
    metrics.titleStartX,
    metrics.titleY,
    titleFontSize * clamp(finite(labelSpec.titleSpacing, 1.05), 0, 1.8),
    metrics.titleMaxWidth,
  )
  const iconX = metrics.iconX,
    iconY = metrics.iconY,
    iconSize = metrics.iconSize
  painter.fillStyle = colors.text
  painter.beginPath()
  painter.moveTo(iconX, iconY - iconSize * 0.58)
  painter.lineTo(iconX + iconSize * 0.56, iconY - iconSize * 0.02)
  painter.lineTo(iconX + iconSize * 0.38, iconY - iconSize * 0.02)
  painter.lineTo(iconX + iconSize * 0.38, iconY + iconSize * 0.5)
  painter.lineTo(iconX - iconSize * 0.38, iconY + iconSize * 0.5)
  painter.lineTo(iconX - iconSize * 0.38, iconY - iconSize * 0.02)
  painter.lineTo(iconX - iconSize * 0.56, iconY - iconSize * 0.02)
  painter.closePath()
  painter.fill()
  painter.fillStyle = colors.text
  painter.textAlign = 'left'
  const subtitleFontSize = metrics.subtitleFontSize
  painter.font = dashboardCanvasFont('400 ' + subtitleFontSize + 'px', '"Arial Narrow", Arial, sans-serif')
  drawTrackedText(
    painter,
    normalizeLabelText(labelSpec.subtitle, 'HOME PLAN', 36),
    metrics.subtitleStartX,
    metrics.subtitleY,
    subtitleFontSize * clamp(finite(labelSpec.subtitleSpacing, 0.08), 0, 0.6),
    metrics.subtitleMaxWidth,
  )
  painter.strokeStyle = colors.line || deriveLineColor(colors.text)
  painter.lineWidth = metrics.baselineLineWidth
  const baselineY = metrics.baselineY,
    baselineStartX = metrics.baselineStartX,
    baselineEndX = baselineStartX + metrics.baselineLength
  painter.beginPath()
  painter.moveTo(baselineStartX, baselineY)
  painter.lineTo(baselineEndX, baselineY)
  painter.moveTo(baselineStartX, baselineY - metrics.baselineCapHalfHeight)
  painter.lineTo(baselineStartX, baselineY + metrics.baselineCapHalfHeight)
  painter.moveTo(baselineEndX, baselineY - metrics.baselineCapHalfHeight)
  painter.lineTo(baselineEndX, baselineY + metrics.baselineCapHalfHeight)
  painter.stroke()
}

/** 3D 铭牌贴图尺寸：按物件实际宽高比等比出图（同一像素 / 米），短边至少 640、长边最多 2048，避免极端比例画布过大。 */
export function planLabelTextureSize(width: number, depth: number): { width: number; height: number } {
  const safeWidth = Math.max(0.001, finite(width, 4.5))
  const safeDepth = Math.max(0.001, finite(depth, 1.35))
  const scale = Math.min(2048 / Math.max(safeWidth, safeDepth), 640 / Math.min(safeWidth, safeDepth))
  return {
    width: Math.max(64, Math.round(safeWidth * scale)),
    height: Math.max(64, Math.round(safeDepth * scale)),
  }
}
