/**
 * 指针手势帧合并工具：pointermove 只保留最新事件，在下一个动画帧统一消费。
 *
 * 拖拽/缩放/旋转等手势每个 move 都可能触发一次 DOM 写入；直接在事件里写会让浏览器
 * 在 60Hz 以上指针采样率下做无效重复工作。这里把同一帧内的多次 move 合并为一次，
 * 并在 pointerup/cancel/blur 前同步冲掉最后一帧，保证落盘结果与指针最终位置一致。
 */
export interface PointerFrameEvent {
  pointerId?: number
  clientX: number
  clientY: number
}

export interface PointerFrameController<T extends PointerFrameEvent = PointerFrameEvent> {
  /** 提交最新指针事件并调度下一帧处理 */
  schedule: (event: T) => void
  /** 取消动画帧并同步处理尚未消费的最后一帧 */
  flush: () => void
  /** 丢弃尚未消费的事件（手势取消/组件销毁） */
  cancel: () => void
}

export function createPointerFrameController<T extends PointerFrameEvent = PointerFrameEvent>(
  onFrame: (event: T) => void,
): PointerFrameController<T> {
  let pending: T | null = null
  let frameId = 0

  const run = () => {
    frameId = 0
    const latest = pending
    pending = null
    if (latest) onFrame(latest)
  }

  return {
    schedule(event: T) {
      pending = event
      if (frameId) return
      if (typeof requestAnimationFrame === 'function') frameId = requestAnimationFrame(run)
      else run()
    },
    flush() {
      if (frameId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId)
      frameId = 0
      const latest = pending
      pending = null
      if (latest) onFrame(latest)
    },
    cancel() {
      if (frameId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId)
      frameId = 0
      pending = null
    },
  }
}
