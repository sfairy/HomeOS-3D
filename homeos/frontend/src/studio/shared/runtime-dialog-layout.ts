/** 运行时弹窗尺寸计算（上游 `runtime-dialog-layout.js`）。 */
export const RUNTIME_DIALOG_TARGET_OCCUPANCY = 0.76
export const RUNTIME_DIALOG_COMPACT_OCCUPANCY = 0.7

export const WEATHER_CALENDAR_LANDSCAPE = Object.freeze({
  layout: 'landscape' as const,
  designWidth: 760,
  designHeight: 540,
})

export type RuntimeDialogSizing = {
  layout: string
  designWidth: number
  designHeight: number
  targetOccupancyX?: number
  targetOccupancyY?: number
  safeInsetX?: number
  safeInsetY?: number
  maxUpscale?: number
}

export function weatherCalendarDialogSizing(viewportWidth: number, viewportHeight: number): RuntimeDialogSizing {
  const width = Math.max(1, Number(viewportWidth) || 1)
  const height = Math.max(1, Number(viewportHeight) || 1)
  if (height > width) {
    return width >= 600
      ? {
          layout: 'portrait',
          designWidth: 360,
          designHeight: 474,
          targetOccupancyX: 0.81,
          targetOccupancyY: 0.74,
          safeInsetX: 48,
          safeInsetY: 64,
          maxUpscale: 1.9,
        }
      : {
          layout: 'portrait',
          designWidth: 360,
          designHeight: 620,
          targetOccupancyX: 0.94,
          targetOccupancyY: 0.76,
          safeInsetX: 12,
          safeInsetY: 64,
        }
  }
  if (height < 500) {
    return {
      layout: 'compact-landscape',
      designWidth: 680,
      designHeight: 340,
      targetOccupancyX: 0.94,
      targetOccupancyY: 0.94,
      safeInsetX: Math.min(56, Math.max(48, width * 0.065)),
      safeInsetY: 12,
    }
  }
  return WEATHER_CALENDAR_LANDSCAPE
}

export function runtimeDialogLayout({
  layerWidth,
  layerHeight,
  layoutWidth,
  layoutHeight,
  fillAvailable: fill = false,
  tightFill: tight = false,
  targetOccupancy = RUNTIME_DIALOG_TARGET_OCCUPANCY,
  targetOccupancyX,
  targetOccupancyY,
  safeInsetX,
  safeInsetY,
  maxUpscale: maxScale = 1.6,
}: {
  layerWidth: number
  layerHeight: number
  layoutWidth: number
  layoutHeight: number
  fillAvailable?: boolean
  tightFill?: boolean
  targetOccupancy?: number
  targetOccupancyX?: number
  targetOccupancyY?: number
  safeInsetX?: number
  safeInsetY?: number
  maxUpscale?: number
}) {
  const width = Math.max(1, Number(layerWidth) || 1)
  const height = Math.max(1, Number(layerHeight) || 1)
  const designWidth = Math.max(1, Number(layoutWidth) || 1)
  const designHeight = Math.max(1, Number(layoutHeight) || 1)
  const safeInset = tight
    ? Math.min(40, Math.max(24, Math.min(width, height) * 0.03))
    : fill
      ? Math.min(80, Math.max(32, Math.min(width, height) * 0.075))
      : Math.min(64, Math.max(24, Math.min(width, height) * 0.05))
  const availableWidth = Math.max(1, width - (safeInsetX ?? safeInset) * 2)
  const availableHeight = Math.max(1, height - (safeInsetY ?? safeInset) * 2)
  const fitScale = Math.min(availableWidth / designWidth, availableHeight / designHeight)
  const clampOccupancy = (value: number) => Math.max(0.2, Math.min(1, Number(value) || RUNTIME_DIALOG_TARGET_OCCUPANCY))
  const occupancyX = clampOccupancy(targetOccupancyX ?? targetOccupancy)
  const occupancyY = clampOccupancy(targetOccupancyY ?? targetOccupancy)
  const preferredScale = Math.min((width * occupancyX) / designWidth, (height * occupancyY) / designHeight)
  const cappedPreferredScale = Math.min(maxScale, preferredScale)
  const scale = Math.min(fill ? (tight ? 2.12 : 2) : cappedPreferredScale, fitScale)
  return {
    availableWidth,
    availableHeight,
    fitScale,
    preferredScale: cappedPreferredScale,
    safeInset,
    scale: Math.max(0.08, scale),
  }
}

export function runtimeDialogViewport({
  layerLeft = 0,
  layerTop = 0,
  layerWidth,
  layerHeight,
  dashboardLeft,
  dashboardTop,
  dashboardWidth,
  dashboardHeight,
}: {
  layerLeft?: number
  layerTop?: number
  layerWidth: number
  layerHeight: number
  dashboardLeft?: number
  dashboardTop?: number
  dashboardWidth?: number
  dashboardHeight?: number
}) {
  const left = Number(layerLeft) || 0
  const top = Number(layerTop) || 0
  const width = Math.max(1, Number(layerWidth) || 1)
  const height = Math.max(1, Number(layerHeight) || 1)
  const right = left + width
  const bottom = top + height
  const viewLeft = Number.isFinite(Number(dashboardLeft)) ? Number(dashboardLeft) : left
  const viewTop = Number.isFinite(Number(dashboardTop)) ? Number(dashboardTop) : top
  const viewWidth = Math.max(1, Number(dashboardWidth) || width)
  const viewHeight = Math.max(1, Number(dashboardHeight) || height)
  const clipLeft = Math.max(left, viewLeft)
  const clipTop = Math.max(top, viewTop)
  const clipRight = Math.min(right, viewLeft + viewWidth)
  const clipBottom = Math.min(bottom, viewTop + viewHeight)
  const visibleWidth = Math.max(1, clipRight - clipLeft)
  const visibleHeight = Math.max(1, clipBottom - clipTop)
  return {
    width: visibleWidth,
    height: visibleHeight,
    centerX: clipLeft - left + visibleWidth / 2,
    centerY: clipTop - top + visibleHeight / 2,
  }
}
