export function createStartupPresentation({
  env: windowHost = globalThis,
  coverWindow: coverWindow = null,

  onProgress: onProgress = (_progress: any) => {},
  onWakeProgress: onWakeProgress = null,
  onComplete: onComplete = () => {},
  onMotionComplete: onMotionComplete = () => {},

  onPreparationFrame: onPreparationFrame = (_shouldPrepareThisFrame: any) => {},
  duration: durationMs = 480,
  onShadowsProgress: onShadowsProgress = null,
  onEffectsProgress: onEffectsProgress = null,
  waitForEffects: shouldWaitForEffects = false,
  shadowDuration: shadowDurationMs = 180,
  effectsDuration: effectsDurationMs = 240,
}: any = {}) {
  let presentationPhase = 'idle',
    wakeFrameId: any = null,
    animationFrameId: any = null,
    progressStartMs: any = null,
    shadowsStartMs: any = null,
    effectsStartMs: any = null,
    fallbackTimeoutId: any = null,
    hasCompletedMotion = false,
    hasStartedShadows = !shouldWaitForEffects,
    hasStartedEffects = !shouldWaitForEffects,
    lastPreparationTimeMs: any = null
  const interruptEventNames = ['pointerdown', 'wheel', 'keydown']
  function detachEventListeners() {
    animationFrameId !== null && windowHost.cancelAnimationFrame(animationFrameId)
    fallbackTimeoutId !== null && windowHost.clearTimeout?.(fallbackTimeoutId)
    animationFrameId = fallbackTimeoutId = null
    coverWindow?.removeEventListener('hb-display-reveal', handleDisplayReveal)
    for (const removedEventName of interruptEventNames)
      windowHost.removeEventListener(removedEventName, finishPresentation, true)
    windowHost.removeEventListener('pagehide', disposePresentation)
    windowHost.document?.removeEventListener('visibilitychange', handleVisibilityChange)
  }
  function completeMotion() {
    hasCompletedMotion || ((hasCompletedMotion = true), onProgress(1), onMotionComplete())
  }
  function finishPresentation() {
    presentationPhase === 'done' ||
      presentationPhase === 'disposed' ||
      ((presentationPhase = 'done'),
      detachEventListeners(),
      completeMotion(),
      onShadowsProgress?.(1),
      onEffectsProgress?.(1),
      onComplete())
  }
  function handleVisibilityChange() {
    windowHost.document?.hidden && finishPresentation()
  }
  function scheduleAnimationFrame() {
    presentationPhase === 'running' &&
      hasCompletedMotion &&
      animationFrameId === null &&
      (animationFrameId = windowHost.requestAnimationFrame(advancePresentationFrame))
  }
  function handleShadowsReady() {
    presentationPhase === 'done' ||
      presentationPhase === 'disposed' ||
      hasStartedShadows ||
      ((hasStartedShadows = true), scheduleAnimationFrame())
  }
  function handleEffectsReady() {
    presentationPhase === 'done' ||
      presentationPhase === 'disposed' ||
      hasStartedEffects ||
      ((hasStartedEffects = true), scheduleAnimationFrame())
  }
  function advancePresentationFrame(frameTimeMs: any) {
    if (((animationFrameId = null), presentationPhase !== 'running')) return
    if (windowHost.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      finishPresentation()
      return
    }
    progressStartMs ??= frameTimeMs
    const progressRatio = Math.min(1, Math.max(0, (frameTimeMs - progressStartMs) / durationMs))
    if (
      !hasCompletedMotion &&
      (progressRatio < 1 && onProgress(1 - (1 - progressRatio) ** 3),
      onPreparationFrame(
        progressRatio >= 0.5 &&
          progressRatio < 1 &&
          lastPreparationTimeMs !== null &&
          frameTimeMs - lastPreparationTimeMs <= 24,
      ),
      (lastPreparationTimeMs = frameTimeMs),
      progressRatio === 1)
    ) {
      if ((completeMotion(), !onShadowsProgress && !onEffectsProgress)) {
        finishPresentation()
        return
      }
      fallbackTimeoutId ??=
        windowHost.setTimeout?.(() => {
          handleShadowsReady()
          handleEffectsReady()
        }, 3000) ?? null
    }
    const smoothstep = (progress: number) => progress * progress * (3 - 2 * progress)
    let isMotionIncomplete = !hasCompletedMotion
    if (progressRatio >= 0.58 && hasStartedShadows) {
      shadowsStartMs ??= frameTimeMs
      const shadowsProgressRatio = onShadowsProgress
        ? Math.min(1, (frameTimeMs - shadowsStartMs) / shadowDurationMs)
        : 1
      onShadowsProgress?.(smoothstep(shadowsProgressRatio))
      isMotionIncomplete ||= shadowsProgressRatio < 1
      if (shadowsProgressRatio >= 0.5 && (hasStartedEffects || !onEffectsProgress)) {
        effectsStartMs ??= frameTimeMs
        const effectsProgressRatio = onEffectsProgress
          ? Math.min(1, (frameTimeMs - effectsStartMs) / effectsDurationMs)
          : 1
        onEffectsProgress?.(smoothstep(effectsProgressRatio))
        isMotionIncomplete ||= effectsProgressRatio < 1
        if (!isMotionIncomplete) {
          finishPresentation()
          return
        }
      }
    }
    isMotionIncomplete &&
      presentationPhase === 'running' &&
      animationFrameId === null &&
      (animationFrameId = windowHost.requestAnimationFrame(advancePresentationFrame))
  }
  function handleDisplayReveal() {
    presentationPhase === 'waiting' &&
      (coverWindow?.removeEventListener('hb-display-reveal', handleDisplayReveal),
      (presentationPhase = 'running'),
      (animationFrameId = windowHost.requestAnimationFrame(advancePresentationFrame)))
  }
  function cancelWake() {
    if (wakeFrameId !== null) {
      windowHost.cancelAnimationFrame(wakeFrameId)
      wakeFrameId = null
      for (const name of interruptEventNames) windowHost.removeEventListener(name, cancelWake, true)
      windowHost.document?.removeEventListener('visibilitychange', cancelWake)
      windowHost.removeEventListener('pagehide', cancelWake)
      onWakeProgress?.(1)
    }
  }
  function revealAfterScreensaver() {
    if (
      presentationPhase !== 'done' ||
      !onWakeProgress ||
      wakeFrameId !== null ||
      windowHost.document?.hidden ||
      windowHost.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    )
      return
    let wakeStartMs: any = null
    function step(frameMs: number) {
      wakeStartMs ??= frameMs
      const progress = Math.min(1, Math.max(0, (frameMs - wakeStartMs) / 420))
      if (progress === 1 || windowHost.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        cancelWake()
        return
      }
      onWakeProgress?.(1 - 0.55 * (1 - progress) ** 3)
      wakeFrameId = windowHost.requestAnimationFrame(step)
    }
    for (const name of interruptEventNames) windowHost.addEventListener(name, cancelWake, true)
    windowHost.document?.addEventListener('visibilitychange', cancelWake)
    windowHost.addEventListener('pagehide', cancelWake)
    wakeFrameId = windowHost.requestAnimationFrame(step)
  }
  function startPresentation() {
    if (presentationPhase !== 'idle') return
    const displaySplashElement = coverWindow?.document?.getElementById('display-splash')
    if (
      !displaySplashElement ||
      windowHost.document?.hidden ||
      windowHost.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      finishPresentation()
      return
    }
    presentationPhase = 'waiting'
    onProgress(0)
    onShadowsProgress?.(0)
    onEffectsProgress?.(0)
    for (const addedEventName of interruptEventNames)
      windowHost.addEventListener(addedEventName, finishPresentation, true)
    windowHost.addEventListener('pagehide', disposePresentation)
    windowHost.document?.addEventListener('visibilitychange', handleVisibilityChange)
    coverWindow.addEventListener('hb-display-reveal', handleDisplayReveal)
    displaySplashElement.classList.contains('is-leaving') && handleDisplayReveal()
  }
  function disposePresentation() {
    if (presentationPhase === 'disposed') return
    cancelWake()
    presentationPhase = 'disposed'
    detachEventListeners()
    onProgress(1)
    onShadowsProgress?.(1)
    onEffectsProgress?.(1)
  }
  return {
    start: startPresentation,
    finish: finishPresentation,
    shadowsReady: handleShadowsReady,
    effectsReady: handleEffectsReady,
    revealAfterScreensaver,
    cancelWake,
    dispose: disposePresentation,
    get phase() {
      return presentationPhase
    },
  }
}
