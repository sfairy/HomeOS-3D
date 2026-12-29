/** 舞台浏览手势的**装配**。 */

import { applyViewGestureIntent, type OrbitLike } from './view-camera'
import { installIntentViewGestures } from '../view-gestures'

/** 舞台手势装配的可注入依赖。 */
type StageViewGesturesOptions = {
  /** 手势监听的画布。 */
  surface: Element
  /** 是否允许开始手势（编辑态 / 面板编辑 / 照射范围编辑 / 跟随扫地机时返回 false）。 */
  canStart: () => boolean
  /** 相机控制（`OrbitControls` 满足 `{ position, target }`）。 */
  controls: OrbitLike
  /** 相机变化后同步标记位置（标签不能留在旧投影上）；附带本次意图供缩放倍率跟踪。 */
  onCameraChanged: (intent?: { kind: 'rotate' | 'pan' | 'zoom'; dx: number; dy: number; scale: number }) => void
  /** 请求一次重绘。 */
  requestRender: () => void
  /** 手势应用前记录基准相机（缩放倍率对比基准）。 */
  onBeforeCameraChange?: (intent: { kind: 'rotate' | 'pan' | 'zoom'; dx: number; dy: number; scale: number }) => void
  /** 手势认领时清空点击候选（让 tap 判定直接失败）。 */
  clearPointerTap: () => void
}

/** 装上手势，返回句柄。`claim` 恒为 true：能否开始已经由 `canStart` 判定过；这里再拒绝一次只会让「拖到一半发现不认」这种半途状态出现。 */
export function installStageViewGestures(options: StageViewGesturesOptions) {
  return installIntentViewGestures({
    surface: options.surface,
    minIntervalMs: 16,
    canStart: options.canStart,
    claim: () => true,
    begin: (intent) => {
      // 手势一旦认领就结束点击路径：清空候选让 tap 判定直接失败。
      options.clearPointerTap()
      options.onBeforeCameraChange?.(intent)
      if (!applyViewGestureIntent(options.controls, intent)) return // 相机变了必须让轨道控制器与标记位置同步。
      ;(options.controls as OrbitLike & { update?: () => void }).update?.()
      options.onCameraChanged(intent)
      options.requestRender()
    },
  })
}
