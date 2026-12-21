/** 面板组件原地 patch 的轻量 DOM 写入原语：只在值真正变化时写 DOM，避免触发无谓的样式/布局失效。 */

const inlineStyleCache = new WeakMap<object, Map<string, string>>()

export function componentStaticKey(parts: unknown): string {
  try {
    return JSON.stringify(parts)
  } catch {
    return ''
  }
}

export function setTextIfChanged(element: Element | null | undefined, nextText: string) {
  if (element && element.textContent !== nextText) element.textContent = nextText
}

export function toggleClassIfChanged(element: Element | null | undefined, className: string, active: boolean) {
  if (!element) return
  const hasClass = element.classList.contains(className)
  if (hasClass !== active) element.classList.toggle(className, active)
}

export function setHiddenIfChanged(element: HTMLElement | null | undefined, hidden: boolean) {
  if (element && element.hidden !== hidden) element.hidden = hidden
}

export function setAttributeIfChanged(element: Element | null | undefined, name: string, value: string) {
  if (element && element.getAttribute(name) !== value) element.setAttribute(name, value)
}

export function setPropertyIfChanged(element: Element | null | undefined, name: string, value: string) {
  if (element && (element as any)[name] !== value) (element as any)[name] = value
}

export function setInlineStyleIfChanged(element: HTMLElement | null | undefined, prop: string, value: string) {
  if (!element) return
  let styleCache = inlineStyleCache.get(element)
  if (!styleCache) {
    styleCache = new Map()
    inlineStyleCache.set(element, styleCache)
  }
  if (styleCache.get(prop) === value) return
  styleCache.set(prop, value)
  if (prop.includes('-')) element.style.setProperty(prop, value)
  else (element.style as any)[prop] = value
}

export function setCssVariableIfChanged(element: HTMLElement | null | undefined, name: string, value: string) {
  if (!element) return
  let styleCache = inlineStyleCache.get(element)
  if (!styleCache) {
    styleCache = new Map()
    inlineStyleCache.set(element, styleCache)
  }
  const cacheKey = 'var:' + name
  if (styleCache.get(cacheKey) === value) return
  styleCache.set(cacheKey, value)
  element.style.setProperty(name, value)
}
