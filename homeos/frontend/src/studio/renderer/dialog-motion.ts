export function runtimeDialogUsesStableMotion({ matchesReducedMotion }: { matchesReducedMotion?: boolean } = {}) {
  // 由 prefers-reduced-motion 控制入场动效，而不是嗅探 UA；测试可显式注入结果。
  const prefersReducedMotion =
    typeof matchesReducedMotion === 'boolean'
      ? matchesReducedMotion
      : typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false
  return !prefersReducedMotion
}
export function playStableRuntimeDialogEntrance(rootElement: any, containerElement: any) {
  if (!runtimeDialogUsesStableMotion()) return []
  const animatedRoots = rootElement.classList.contains('hb-runtime-simplified-motion')
    ? [rootElement, containerElement, ...containerElement.querySelectorAll('*')]
    : [rootElement, containerElement]
  for (const animatedRoot of animatedRoots)
    for (const animation of animatedRoot.getAnimations?.() || [])
      animation.effect?.getTiming?.().iterations === 1 && animation.cancel()
  const firstChildElement = containerElement.firstElementChild,
    entranceAnimations: any[] = []
  if (firstChildElement?.animate) {
    firstChildElement.style.willChange = 'opacity'
    const entranceAnimation = firstChildElement.animate(
      [
        {
          opacity: 0,
        },
        {
          opacity: 1,
        },
      ],
      {
        duration: 240,
        easing: 'cubic-bezier(.22,.61,.36,1)',
        fill: 'both',
      },
    )
    entranceAnimations.push(entranceAnimation)
    entranceAnimation.onfinish = () => {
      ;(firstChildElement.style.opacity = '1'),
        (firstChildElement.style.willChange = 'auto'),
        (entranceAnimation.onfinish = entranceAnimation.oncancel = null),
        entranceAnimation.cancel(),
        (entranceAnimations.length = 0)
    }
    entranceAnimation.oncancel = () => {
      ;(firstChildElement.style.opacity = '1'),
        (firstChildElement.style.willChange = 'auto'),
        (entranceAnimation.onfinish = entranceAnimation.oncancel = null),
        (entranceAnimations.length = 0)
    }
  } else firstChildElement && ((firstChildElement.style.opacity = '1'), (firstChildElement.style.willChange = 'auto'))
  return entranceAnimations
}
export function playMediaSpeakerEntrance(speakerElement: any) {
  return !speakerElement || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ? null
    : speakerElement.animate(
        [
          {
            opacity: 0,
            transform: 'translate3d(148px,0,0) scale(.78) rotate(10deg)',
            offset: 0,
          },
          {
            opacity: 1,
            transform: 'translate3d(-8px,0,0) scale(1.035) rotate(-1deg)',
            offset: 0.68,
          },
          {
            opacity: 0.96,
            transform: 'translate3d(3px,0,0) scale(.992) rotate(0)',
            offset: 0.84,
          },
          {
            opacity: 0.94,
            transform: 'translate3d(0,0,0) scale(1) rotate(0)',
            offset: 1,
          },
        ],
        {
          duration: 720,
          delay: 140,
          easing: 'cubic-bezier(.18,.78,.24,1)',
          fill: 'both',
        },
      )
}
export function playFixedDeviceDropEntrance(deviceElement: any, { distance: distance = 150, delay: delay = 90 } = {}) {
  return !deviceElement || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ? null
    : deviceElement.animate(
        [
          {
            filter: 'blur(2px)',
            translate: '0 -' + distance + 'px',
            offset: 0,
          },
          {
            filter: 'blur(0)',
            translate: '0 7px',
            offset: 0.7,
          },
          {
            filter: 'blur(0)',
            translate: '0 -3px',
            offset: 0.86,
          },
          {
            filter: 'blur(0)',
            translate: '0 0',
            offset: 1,
          },
        ],
        {
          duration: 660,
          delay: delay,
          easing: 'cubic-bezier(.2,.78,.28,1)',
          fill: 'both',
        },
      )
}
