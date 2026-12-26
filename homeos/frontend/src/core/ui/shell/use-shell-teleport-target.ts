import { computed, nextTick, onActivated, onMounted, onUnmounted, ref } from 'vue'

function probeShellTeleport() {
  return typeof document !== 'undefined' && !!document.getElementById('teleport-target')
}

/** teleportTarget - 就绪为 `#teleport-target`，否则暂用 `body` */
export function useShellTeleportTarget() {
  const ready = ref(probeShellTeleport())
  let observer: MutationObserver | null = null

  function stopWatchingTeleportTarget() {
    observer?.disconnect()
    observer = null
  }

  function refreshShellTeleport() {
    ready.value = probeShellTeleport()
    if (ready.value) stopWatchingTeleportTarget()
  }

  /** 壳层可能晚于确认框挂载；目标节点出现前持续探测，避免确认框落在 body 上丢掉展示主题令牌。 */
  function watchForTeleportTarget() {
    if (ready.value || observer || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
    observer = new MutationObserver(() => refreshShellTeleport())
    observer.observe(document.documentElement, { childList: true, subtree: true })
  }

  onMounted(() => {
    refreshShellTeleport()
    nextTick(() => {
      refreshShellTeleport()
      watchForTeleportTarget()
    })
  })

  onActivated(() => {
    refreshShellTeleport()
    nextTick(() => {
      refreshShellTeleport()
      watchForTeleportTarget()
    })
  })

  onUnmounted(stopWatchingTeleportTarget)

  const teleportTarget = computed(() => (ready.value ? '#teleport-target' : 'body'))
  const shellTeleportPending = computed(() => !ready.value)

  return { teleportTarget, shellTeleportPending, refreshShellTeleport }
}
