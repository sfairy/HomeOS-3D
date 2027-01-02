/**
 * 验证码重发冷却（秒级倒计时）的单一实现。
 *
 * 主前端注册 / 找回密码页与商店登录 / 注册 / 找回 / 验证 / 换绑邮箱共用：
 * 启动即倒计时，归零自动停止，组件卸载自动清理。
 */
import { onBeforeUnmount, ref, type Ref } from 'vue'

export interface CodeCooldown {
  /** 剩余秒数（0 表示无冷却）。 */
  cooldown: Ref<number>
  /** 启动冷却；`seconds` 非法时回落到创建时传入的兜底秒数。 */
  startCooldown: (seconds: number) => void
  /** 立即停止并清零（幂等）。 */
  stopCooldown: () => void
}

export function useCodeCooldown(fallbackSeconds = 60): CodeCooldown {
  const cooldown = ref(0)
  let timer: number | undefined

  function stopCooldown(): void {
    if (timer !== undefined) {
      window.clearInterval(timer)
      timer = undefined
    }
  }

  function startCooldown(seconds: number): void {
    const total = Math.floor(seconds) || fallbackSeconds
    if (!(total > 0)) return
    stopCooldown()
    cooldown.value = total
    timer = window.setInterval(() => {
      cooldown.value = Math.max(0, cooldown.value - 1)
      if (cooldown.value <= 0) stopCooldown()
    }, 1000)
  }

  onBeforeUnmount(stopCooldown)

  return { cooldown, startCooldown, stopCooldown }
}
