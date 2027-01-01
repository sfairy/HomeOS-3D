/** 邮箱验证码倒计时：注册 / 找回密码两个视图共用同一份计时与卸载清理逻辑。 */
import { onBeforeUnmount, ref, type Ref } from 'vue'

export interface CodeCooldown {
  cooldown: Ref<number>
  startCooldown: (seconds: number, fallbackSeconds?: number) => void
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

  function startCooldown(seconds: number, fallback = fallbackSeconds): void {
    cooldown.value = Math.max(1, Math.floor(seconds) || fallback)
    stopCooldown()
    timer = window.setInterval(() => {
      cooldown.value -= 1
      if (cooldown.value <= 0) stopCooldown()
    }, 1000)
  }

  onBeforeUnmount(stopCooldown)

  return { cooldown, startCooldown, stopCooldown }
}
