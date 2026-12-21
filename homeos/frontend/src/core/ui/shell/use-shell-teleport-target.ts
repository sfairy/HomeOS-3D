import { computed, nextTick, onActivated, onMounted, ref } from 'vue'

function probeShellTeleport() {
  return typeof document !== 'undefined' && !!document.getElementById('teleport-target')
}

/** teleportTarget - 就绪为 `#teleport-target`，否则暂用 `body` */
export function useShellTeleportTarget() {
  const ready = ref(probeShellTeleport())

  function refreshShellTeleport() {
    ready.value = probeShellTeleport()
  }

  onMounted(() => {
    refreshShellTeleport()
    nextTick(refreshShellTeleport)
  })

  onActivated(() => {
    refreshShellTeleport()
    nextTick(refreshShellTeleport)
  })

  const teleportTarget = computed(() => (ready.value ? '#teleport-target' : 'body'))
  const shellTeleportPending = computed(() => !ready.value)

  return { teleportTarget, shellTeleportPending, refreshShellTeleport }
}
