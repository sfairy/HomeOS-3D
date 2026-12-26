import { normalizeGroundReflection as normalizeGroundReflection } from './reflection-settings'
import { shellConfirm } from '@/studio/platform/shell-chrome'

const finiteScale = (value: unknown, fallback: number) => {
  const numberValue = Number(value)
  return Number.isFinite(numberValue) && numberValue > 0 ? numberValue : fallback
}

/** 与舞台 `idleRenderPixelRatio` 同口径：min(min(DPR, 2) × renderScale, 2)。 */
const effectivePixelRatio = (renderScale: unknown) => {
  const devicePixelRatio =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
      ? window.devicePixelRatio
      : 1
  return Math.min(Math.min(devicePixelRatio, 2) * finiteScale(renderScale, 1), 2)
}

/** 转动档像素比（含显式 motionRenderScale 的 0.25× 地板）。 */
const effectiveMotionPixelRatio = (properties: any) => {
  const idleRatio = effectivePixelRatio(properties?.renderScale)
  const rawMotionScale = properties?.motionRenderScale
  if (rawMotionScale === null || rawMotionScale === undefined) return idleRatio
  const motionScale = Math.min(1, Math.max(0.25, finiteScale(rawMotionScale, 1)))
  return Math.max(idleRatio * motionScale, Math.min(idleRatio, 0.25))
}

export function performanceWarnings(currentProperties: any, nextProperties: any) {
  const warningMessages: any[] = [],
    currentRenderPixelRatio = effectivePixelRatio(currentProperties.renderScale),
    nextRenderPixelRatio = effectivePixelRatio(nextProperties.renderScale)
  if (
    (nextProperties.renderScale > 1 &&
      nextProperties.renderScale > (currentProperties.renderScale ?? 1) &&
      // 2× 屏上 100% → 150% 受 2× 上限限制不会增加像素，不弹无意义的「更多画面像素」提示。
      nextRenderPixelRatio > currentRenderPixelRatio + 0.000001 &&
      warningMessages.push('高清渲染需要处理更多画面像素。'),
    nextProperties.motionRenderScale != null &&
      effectiveMotionPixelRatio(nextProperties) > effectiveMotionPixelRatio(currentProperties) + 0.000001 &&
      warningMessages.push('较高的转动分辨率会增加旋转和聚焦过渡时的绘制开销。'),
    nextProperties.groundReflection)
  ) {
    const currentReflection = normalizeGroundReflection(currentProperties.groundReflection),
      nextReflection = normalizeGroundReflection(nextProperties.groundReflection),
      resolveReflectionLevel = (reflectionSettings: any) =>
        reflectionSettings.strength === 0 || reflectionSettings.mode === 'off'
          ? 0
          : reflectionSettings.mode === 'all'
            ? 2
            : 1,
      currentReflectionLevel = resolveReflectionLevel(currentReflection),
      nextReflectionLevel = resolveReflectionLevel(nextReflection)
    nextReflectionLevel > currentReflectionLevel &&
      warningMessages.push(
        nextReflectionLevel === 2 ? '室内和室外同时反射，需要额外绘制两组倒影。' : '地面反射需要额外绘制倒影。',
      ),
      nextReflectionLevel &&
        nextReflection.resolution > 512 &&
        (nextReflection.resolution > currentReflection.resolution || !currentReflectionLevel) &&
        warningMessages.push('高反射清晰度会增加倒影的绘制开销和显存占用。')
  }
  return warningMessages
}

export async function confirmPerformanceWarning(
  warningLines: string[],
  { signal: abortSignal }: { document?: Document; signal?: AbortSignal } = {},
) {
  if (!warningLines.length) return true
  if (abortSignal?.aborted) return false
  const confirmed = await shellConfirm({
    title: '画质与流畅度提示',
    message:
      warningLines.join('\n') +
      '\n\n手机、iPad 或性能较低的设备可能出现掉帧、发热或耗电增加。如果不够流畅，可以降低画质或关闭反射。',
    confirmLabel: '继续应用',
    cancelLabel: '取消',
    tone: 'warning',
  })
  return !abortSignal?.aborted && confirmed
}
