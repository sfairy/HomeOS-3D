/**
 * 引导期 `bind*Impls` 装配工厂（从 `app-boot.ts` 拆出）：persistence / scene-render /
 * export / pointer-tool 四组实现的绑定与解构收口。`implHosts` 由引导闭包传入（惰性宿主袋
 * 保持「现取现用」语义）；袋体逐行原样搬移，绑定与解构顺序与原实现一致。
 */
import { bindPersistenceViewImpls } from './boot/impl-persistence-view'
import { bindSceneRenderImpls } from './boot/impl-scene-render'
import { bindExportImpls } from './boot/impl-export'
import { bindPointerToolImpls } from './boot/impl-pointer-tool'
import type { BootHosts } from './boot/impl-hosts'

export function bindStudioBootImpls(implHosts: BootHosts) {
  const persistenceViewImpls = bindPersistenceViewImpls(implHosts)
  const sceneRenderImpls = bindSceneRenderImpls(implHosts)
  const exportImpls = bindExportImpls(implHosts)
  const pointerToolImpls = bindPointerToolImpls(implHosts)
  const {
    applyLoadedDraft,
    refreshStudioView,
    hitTestPlanItem,
    refreshStudioUiInner,
    createSceneItem,
    publishRenderStats,
    acquireRenderSurface,
    beginLightingPreview,
    createStudioRenderer,
    openExportPanel,
    generateExportBundle,
    addLightModel,
    buildStudioScene,
    handlePointerDown,
    handlePointerUp,
    applyToolSetting,
  } = {
    ...persistenceViewImpls,
    ...sceneRenderImpls,
    ...exportImpls,
    ...pointerToolImpls,
  }
  return {
    persistenceViewImpls,
    sceneRenderImpls,
    exportImpls,
    pointerToolImpls,
    applyLoadedDraft,
    refreshStudioView,
    hitTestPlanItem,
    refreshStudioUiInner,
    createSceneItem,
    publishRenderStats,
    acquireRenderSurface,
    beginLightingPreview,
    createStudioRenderer,
    openExportPanel,
    generateExportBundle,
    addLightModel,
    buildStudioScene,
    handlePointerDown,
    handlePointerUp,
    applyToolSetting,
  }
}
