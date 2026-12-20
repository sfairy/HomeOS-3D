/** 面板注册表契约：具体面板实现向此注册，低频/聚合模块只通过契约取用，避免互相回边导入。 */
export type PanelFactory = (options: any) => any

export interface PanelRegistry {
  createNativeExtraPanel?: PanelFactory
}

const panelRegistry: PanelRegistry = {}

export function registerNativeExtraPanel(factory: PanelFactory): void {
  panelRegistry.createNativeExtraPanel = factory
}

export function createNativeExtraPanel(options: any): any {
  const factory = panelRegistry.createNativeExtraPanel
  if (!factory) throw new Error('native extra panel factory is not registered')
  return factory(options)
}
