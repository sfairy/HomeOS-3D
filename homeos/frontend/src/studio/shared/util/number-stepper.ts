/** 数字输入框 ± 步进按钮的共享长按逻辑（单击步进一次、按住 320ms 后每 55ms 连续步进）。 */

export interface StepperPressOptions {
  /** 输入框被移出 DOM 时立即停表（避免定时器对着游离节点空转）。 */
  stopWhenDisconnected?: boolean
  /** 窗口失焦时收尾（按住后切走窗口不会派发 pointerup）。 */
  releaseOnBlur?: boolean
  /** 长按期间至少成功步进过一次时，松手派发 change。 */
  emitChangeOnRelease?: boolean
}

/**
 * 把步进按钮的点击/长按手势绑定到 `performStep`，返回解绑函数。
 * 按钮只负责阻止默认聚焦/点击冒泡与手势计时，具体数值计算由调用方提供。
 */
export function bindStepperPress(
  button: HTMLElement,
  input: HTMLInputElement,
  performStep: () => boolean,
  options: StepperPressOptions = {},
): () => void {
  const { stopWhenDisconnected = true, releaseOnBlur = false, emitChangeOnRelease = true } = options

  const handleClick = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }

  let activeRelease: (() => void) | null = null

  const handlePointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || input.disabled || input.readOnly) return
    event.preventDefault()
    event.stopPropagation()
    activeRelease?.()
    input.focus({ preventScroll: true })
    let changed = performStep()
    let released = false
    let delayId = window.setTimeout(() => {
      delayId = window.setInterval(() => {
        if (stopWhenDisconnected && !input.isConnected) {
          release()
          return
        }
        changed = performStep() || changed
      }, 55)
    }, 320)
    const release = () => {
      if (released) return
      released = true
      activeRelease = null
      window.clearTimeout(delayId)
      window.clearInterval(delayId)
      window.removeEventListener('blur', release)
      button.removeEventListener('pointerup', release)
      button.removeEventListener('pointercancel', release)
      button.removeEventListener('lostpointercapture', release)
      if (emitChangeOnRelease && changed) {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      }
    }
    activeRelease = release
    button.addEventListener('pointerup', release)
    button.addEventListener('pointercancel', release)
    button.addEventListener('lostpointercapture', release)
    if (releaseOnBlur) window.addEventListener('blur', release)
    try {
      button.setPointerCapture(event.pointerId)
    } catch {
      /* 指针捕获：指针已失效（pointercancel / 元素已卸载）时规范要求抛错，忽略即可 */
    }
  }

  button.addEventListener('click', handleClick)
  button.addEventListener('pointerdown', handlePointerDown)

  return () => {
    activeRelease?.()
    button.removeEventListener('click', handleClick)
    button.removeEventListener('pointerdown', handlePointerDown)
  }
}
