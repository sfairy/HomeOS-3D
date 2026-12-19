import { onBeforeUnmount, onMounted, ref } from 'vue'

/**
 * 窄屏抽屉状态：≤900 时编辑器/绘制器左右面板改为单层抽屉叠在画布上，
 * 默认全部收起，一次只允许打开一侧，避免两个侧栏同时遮住画布。
 * 桌面端仍沿用持久化的折叠偏好，不改写用户桌面状态。
 */
export function useMobileDrawers(breakpoint = 900) {
  const isNarrow = ref(false)
  const leftOpen = ref(false)
  const rightOpen = ref(false)
  let media: MediaQueryList | null = null

  function sync() {
    isNarrow.value = media?.matches ?? false
    if (!isNarrow.value) {
      leftOpen.value = false
      rightOpen.value = false
    }
  }

  onMounted(() => {
    media = window.matchMedia(`(max-width: ${breakpoint}px)`)
    sync()
    media.addEventListener('change', sync)
  })

  onBeforeUnmount(() => {
    media?.removeEventListener('change', sync)
  })

  function setLeftOpen(open: boolean) {
    leftOpen.value = open
    if (open) rightOpen.value = false
  }

  function setRightOpen(open: boolean) {
    rightOpen.value = open
    if (open) leftOpen.value = false
  }

  return { isNarrow, leftOpen, rightOpen, setLeftOpen, setRightOpen }
}
