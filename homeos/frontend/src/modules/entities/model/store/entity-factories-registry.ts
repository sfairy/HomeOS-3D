type ModeEventHandler = (payload: unknown) => void

export function createEntityModeEventRegistry() {
  const homeModeListeners: ModeEventHandler[] = []

  function onHomeModeEvent(fn: ModeEventHandler): () => void {
    if (typeof fn !== 'function') return () => {}
    homeModeListeners.push(fn)
    return () => {
      const idx = homeModeListeners.indexOf(fn)
      if (idx >= 0) homeModeListeners.splice(idx, 1)
    }
  }

  return {
    listeners: { homeModeListeners },
    onHomeModeEvent,
  }
}
