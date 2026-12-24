/** 场景装配 / 渲染统计 / 渲染表面 / 灯光预览 / 渲染器 / 灯具模型两组实现绑定（原 `app-boot.ts` 引导体内的 Impl/Deps 对，纯移动）。宿主袋 `BootHosts` 由 `boot/impl-hosts.ts` 提供、`app-boot.ts` 以 getter 惰性转发，保持原「每次调用现取」语义。 */

import type { BootHosts } from './impl-hosts'
import { refreshEditor3D } from '../../editor/editor-3d'
import { buildStudioScene as buildStudioSceneImpl, type BuildStudioSceneDeps } from '../../scene/scene-assembly'
import {
  publishRenderStats as publishRenderStatsImpl,
  type PublishRenderStatsDeps,
  acquireRenderSurface as acquireRenderSurfaceImpl,
  type AcquireRenderSurfaceDeps,
  createStudioRenderer as createStudioRendererImpl,
  type CreateStudioRendererDeps,
} from '../../render/render'
import { beginLightingPreview as beginLightingPreviewImpl, type BeginLightingPreviewDeps } from '../../lights/lighting'
import { addLightModel as addLightModelImpl, type AddLightModelDeps } from '../../lights/add-light-model'

export function bindSceneRenderImpls(hosts: BootHosts) {
  /** 渲染器事件解绑句柄：`createStudioRenderer` 赋值、boot 收尾读取/清空（原引导闭包变量，纯移动）。 */
  let disposeStudioRendererEvents: (() => void) | null = null
  function buildStudioScene(...args: any[]): any {
    return (buildStudioSceneImpl as any)(buildStudioSceneDeps(), ...args)
  }

  function buildStudioSceneDeps(): BuildStudioSceneDeps {
    return {
      appCtx: hosts.appCtx,
      backgroundSettings: hosts.backgroundSettings,
      batchSharedMeshes: hosts.batchSharedMeshes,
      buildCourtyardFoundation: hosts.buildCourtyardFoundation,
      buildGroundShadow: hosts.buildGroundShadow,
      buildInteriorScene: hosts.buildInteriorScene,
      buildItemModel: hosts.buildItemModel,
      buildShapesWithHoles: hosts.buildShapesWithHoles,
      cachedWallPolygons: hosts.cachedWallPolygons,
      collectLightSourceSpecs: hosts.collectLightSourceSpecs,
      createFloorMaterial: hosts.createFloorMaterial,
      createSelectionRef: hosts.createSelectionRef,
      defaultWallRuntimeProfile: hosts.defaultWallRuntimeProfile,
      disposeFloorScene: hosts.disposeFloorScene,
      geometryCacheHandle: hosts.geometryCacheHandle,
      getActiveFloor: hosts.getActiveFloor,
      getPixelsPerMeter: hosts.getPixelsPerMeter,
      getSceneContentBounds: hosts.getSceneContentBounds,
      isEmbedStageMode: hosts.isEmbedStageMode,
      isEmbeddedStage: hosts.isEmbeddedStage,
      mergeStaticItemMeshes: hosts.mergeStaticItemMeshes,
      refreshBaseLighting: hosts.refreshBaseLighting,
      refreshSceneRender: hosts.refreshSceneRender,
      setupSceneShadows: hosts.setupSceneShadows,
    }
  }

  function publishRenderStats(...args: any[]): any {
    return (publishRenderStatsImpl as any)(publishRenderStatsDeps(), ...args)
  }

  function publishRenderStatsDeps(): PublishRenderStatsDeps {
    return {
      appCtx: hosts.appCtx,
      computeAverage: hosts.computeAverage,
      computePercentile: hosts.computePercentile,
      diagnosticsState: hosts.diagnosticsState,
      externalModelRegistry: hosts.externalModelRegistry,
      isPerformanceDiagnostics: hosts.isPerformanceDiagnostics,
      meshStatsByType: hosts.meshStatsByType,
      publishIntervalMs: hosts.publishIntervalMs,
      roundToDigits: hosts.roundToDigits,
      snapshotRenderStats: hosts.snapshotRenderStats,
    }
  }

  function acquireRenderSurface(...args: any[]): any {
    return (acquireRenderSurfaceImpl as any)(acquireRenderSurfaceDeps(), ...args)
  }

  function acquireRenderSurfaceDeps(): AcquireRenderSurfaceDeps {
    return {
      appCtx: hosts.appCtx,
      collectLampEntries: hosts.collectLampEntries,
      drawToActiveSurface: hosts.drawToActiveSurface,
      ensureLightCache: hosts.ensureLightCache,
      hasPendingSceneWork: hosts.hasPendingSceneWork,
      previewLightCacheCanvasElement: hosts.previewLightCacheCanvasElement,
      renderCacheWriter: hosts.renderCacheWriter,
      requestStudioRender: hosts.requestStudioRender,
      sceneCacheDescriptor: hosts.sceneCacheDescriptor,
      scheduleStudioRender: hosts.scheduleStudioRender,
      setFadeOverlay: hosts.setFadeOverlay,
      showCachedLights: hosts.showCachedLights,
    }
  }

  function beginLightingPreview(...args: any[]): any {
    return (beginLightingPreviewImpl as any)(beginLightingPreviewDeps(), ...args)
  }

  function beginLightingPreviewDeps(): BeginLightingPreviewDeps {
    return {
      acquireRenderSurface: hosts.acquireRenderSurface,
      appCtx: hosts.appCtx,
      areLightsEnabled: hosts.areLightsEnabled,
      awaitNextFramePair: hosts.awaitNextFramePair,
      buildLightCacheMap: hosts.buildLightCacheMap,
      captureFramePixels: hosts.captureFramePixels,
      collectLampEntries: hosts.collectLampEntries,
      ensureLightCache: hosts.ensureLightCache,
      ensureRenderReady: hosts.ensureRenderReady,
      isEmbeddedStage: hosts.isEmbeddedStage,
      previewLightCacheCanvasElement: hosts.previewLightCacheCanvasElement,
      requestStudioRender: hosts.requestStudioRender,
      rerenderScene: hosts.rerenderScene,
      restoreLightVisibility: hosts.restoreLightVisibility,
      restorePreviewAfterFade: hosts.restorePreviewAfterFade,
      scheduleStudioRender: hosts.scheduleStudioRender,
      setFadeOverlay: hosts.setFadeOverlay,
      showCachedLights: hosts.showCachedLights,
      showLightCacheFor: hosts.showLightCacheFor,
      waitForIdleFrame: hosts.waitForIdleFrame,
    }
  }

  function createStudioRenderer(...args: any[]): any {
    const studioRendererCleanup = (createStudioRendererImpl as any)(createStudioRendererDeps(), ...args)
    disposeStudioRendererEvents =
      typeof studioRendererCleanup === 'function' ? (studioRendererCleanup as () => void) : null
    return studioRendererCleanup
  }

  function createStudioRendererDeps(): CreateStudioRendererDeps {
    return {
      appCtx: hosts.appCtx,
      beginMotionMeasurement: hosts.beginMotionMeasurement,
      bindFrameDriver: hosts.bindFrameDriver,
      canBuildScene: hosts.canBuildScene,
      computeRenderPixelRatio: hosts.computeRenderPixelRatio,
      createOrbitControls: hosts.createOrbitControls,
      disposeShadowAtlas: hosts.disposeShadowAtlas,
      get effectCache() {
        return hosts.effectCache
      },
      set effectCache(value: any) {
        hosts.effectCache = value
      },
      endMotionMeasurement: hosts.endMotionMeasurement,
      ensureDiagnosticsHud: hosts.ensureDiagnosticsHud,
      getPreviewFloorMode: hosts.getPreviewFloorMode,
      hasPendingSceneWork: hosts.hasPendingSceneWork,
      isEmbedStageMode: hosts.isEmbedStageMode,
      isEmbeddedStage: hosts.isEmbeddedStage,
      isPerformanceDiagnostics: hosts.isPerformanceDiagnostics,
      isRenderStatsTest: hosts.isRenderStatsTest,
      lampsLayerIndex: hosts.lampsLayerIndex,
      needsMotionPresentation: hosts.needsMotionPresentation,
      planToWorldPoint: hosts.planToWorldPoint,
      get previewResources() {
        return hosts.previewResources
      },
      set previewResources(value: any) {
        hosts.previewResources = value
      },
      publishModelLoadState: hosts.publishModelLoadState,
      publishRenderStats: hosts.publishRenderStats,
      recordFrameTime: hosts.recordFrameTime,
      recordRenderTiming: hosts.recordRenderTiming,
      refreshBaseLighting: hosts.refreshBaseLighting,
      // 每帧绘制完重算叠层：灯位圆点跟随户型旋转 / 缩放（渲染函数末尾的 overlay.update）。
      refreshEditorOverlay: () => refreshEditor3D(hosts.appCtx),
      renderStudioFrame: hosts.renderStudioFrame,
      resizeStudioRenderer: hosts.resizeStudioRenderer,
      scheduleLightPrecompile: hosts.scheduleLightPrecompile,
      scheduleStudioRender: hosts.scheduleStudioRender,
      selectElement: hosts.selectElement,
      setShadowFreeze: hosts.setShadowFreeze,
      setupSceneShadows: hosts.setupSceneShadows,
      syncCameraModeControls: hosts.syncCameraModeControls,
      syncCameraViewControls: hosts.syncCameraViewControls,
      updateCameraView: hosts.updateCameraView,
      updateMotionStats: hosts.updateMotionStats,
      updateRenderStatsHud: hosts.updateRenderStatsHud,
    }
  }

  function addLightModel(...args: any[]): any {
    return (addLightModelImpl as any)(addLightModelDeps(), ...args)
  }

  function addLightModelDeps(): AddLightModelDeps {
    return {
      appCtx: hosts.appCtx,
      areLightsEnabled: hosts.areLightsEnabled,
      clampShadowMapSize: hosts.clampShadowMapSize,
      isEmbedStageMode: hosts.isEmbedStageMode,
      isEmbeddedStage: hosts.isEmbeddedStage,
      isLampEnabled: hosts.isLampEnabled,
      lampsLayerIndex: hosts.lampsLayerIndex,
      resolveLightGroup: hosts.resolveLightGroup,
    }
  }

  return {
    buildStudioScene,
    publishRenderStats,
    acquireRenderSurface,
    beginLightingPreview,
    createStudioRenderer,
    addLightModel,
    takeDisposeStudioRendererEvents: () => disposeStudioRendererEvents,
    clearDisposeStudioRendererEvents: () => {
      disposeStudioRendererEvents = null
    },
  }
}
