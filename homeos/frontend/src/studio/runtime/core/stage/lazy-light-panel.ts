/** 灯光组合面板与单灯卡按需加载：入口先占位根节点，面板模块异步就绪后接管同一节点并回放最近一次更新。 */

export const lightCombinationBulbIcon =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M8 15c0-2-3-3-3-7a7 7 0 0 1 14 0c0 4-3 5-3 7l-1 3H9l-1-3Z"/><path d="M9 21h6M9 15h6"/></svg>'

export function createLazyLightCombinationPanel(options: any) {
  const { buildCard, element, ...panelOptions } = options
  const root = (
    element ||
    ((tagName: string, className?: string) => {
      const elementNode = document.createElement(tagName)
      if (className) elementNode.className = className
      return elementNode
    })
  )('div', 'i3d-combination') as HTMLElement
  root.hidden = true
  let impl: any = null,
    disposed = false,
    pendingUpdate: any = null,
    hasPendingUpdate = false
  void import('../../devices/light/light-combination-panel')
    .then((panelModule) => {
      if (disposed) return
      impl = panelModule.createCombinationPanel({
        ...panelOptions,
        root,
        bulb: lightCombinationBulbIcon,
        makeCard: buildCard(panelModule.createStageLightCard),
      })
      if (hasPendingUpdate) {
        impl.update(pendingUpdate)
        hasPendingUpdate = false
        pendingUpdate = null
      }
    })
    .catch(() => {})
  return {
    root,
    clear() {
      impl?.clear()
    },
    resume() {
      impl?.resume()
    },
    measure() {
      impl?.measure()
    },
    update(combination: any) {
      if (impl) impl.update(combination)
      else {
        pendingUpdate = combination
        hasPendingUpdate = true
      }
    },
    cancelBatch() {
      impl?.cancelBatch()
    },
    cancelInput() {
      impl?.cancelInput()
    },
    restore() {
      impl?.restore()
    },
    draft(entityId: string) {
      return impl?.draft(entityId)
    },
    feedback(entityId: string, errorText: string, clearQueued = false) {
      return impl?.feedback(entityId, errorText, clearQueued) ?? false
    },
    dispose() {
      disposed = true
      if (impl) {
        impl.dispose()
        impl = null
      }
    },
  }
}
