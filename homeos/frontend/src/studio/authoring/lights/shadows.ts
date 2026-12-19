import { type StudioAppRuntime } from '../app-runtime/contract'
import { selectShadowCastingLightIds, spotShadowTextureUnitLimit } from '../plan/geometry'
import { finite } from '../loaders/normalization'
import { maxTextureUnitLimit, shadowTextureUnits, reservedTextureUnits } from '../scene/payload/scene-payload'
import { trimSharedGeometryCache, trimSharedMaterialCache } from '../shared-geometry-cache'
import { activeNaturalWoodLibrary } from '../materials/natural-wood/model-theme'
import { hasPendingVisibleShaderWarmup, whenVisibleShaderWarmupSettled } from '../scene/shader-precompile'

export function collectShadowCandidates(runtime: StudioAppRuntime, shadowSearchRoot = runtime.appCtx.sceneRootNode) {
  const shadowCandidates: any = []
  return (
    shadowSearchRoot?.traverse((shadowCandidateLight: any) => {
      if (!shadowCandidateLight.isSpotLight || shadowCandidateLight.userData?.shadowCandidate !== true) return
      const candidateFloorId = String(shadowCandidateLight.userData?.lightFloorId || ''),
        candidateItemId = String(shadowCandidateLight.userData?.lightItemId || '')
      candidateItemId &&
        shadowCandidates.push({
          id: candidateFloorId + ':' + candidateItemId,
          groupId: candidateFloorId + ':' + String(shadowCandidateLight.userData?.lightGroupId || ''),
          type: String(shadowCandidateLight.userData?.lightType || 'downlight'),
          brightness: finite(shadowCandidateLight.userData?.lightBrightness, 0),
          enabled: shadowCandidateLight.visible !== false,
        })
    }),
    shadowCandidates
  )
}

export function setupSceneShadows(
  runtime: StudioAppRuntime,
  shadowSetupRoot = runtime.appCtx.sceneRootNode,
  { rebuildAtlas: shouldRebuildAtlas = true } = {},
) {
  if (runtime.isEmbedStageMode)
    return (
      shadowSetupRoot?.traverse((atlasLightObject: any) => {
        atlasLightObject.isLight &&
          atlasLightObject.userData?.lightItemId &&
          ((atlasLightObject.castShadow = false), atlasLightObject.layers.set(30))
        // 舞台没有射灯图集，但主方向光保留一张静态阴影图（见 studio-resource-policy 的 stageSunShadow）。场景重建后必须显式打一次 needsUpdate，否则这张图会永远停在上一版户型上。
        atlasLightObject.isDirectionalLight && atlasLightObject.shadow && (atlasLightObject.shadow.needsUpdate = true)
      }),
      runtime.appCtx.threeRenderer &&
        ((runtime.appCtx.threeRenderer.domElement.dataset.spotShadowMode = 'region'),
        (runtime.appCtx.threeRenderer.domElement.dataset.activeSpotShadows = '0'),
        (runtime.appCtx.threeRenderer.shadowMap.needsUpdate = true)),
      0
    )
  if (!shadowSetupRoot || !runtime.appCtx.threeRenderer) return 0
  const maxTextureUnits = runtime.getMaxTextureUnits(),
    maxMaterialTextures = runtime.findMaxMaterialTextures(shadowSetupRoot)
  let nonSpotShadowUnitCount = 0
  runtime.appCtx.threeScene?.traverse((nonSpotLightObject: any) => {
    nonSpotLightObject.visible !== false &&
      nonSpotLightObject.isLight &&
      !nonSpotLightObject.isSpotLight &&
      nonSpotLightObject.castShadow &&
      (nonSpotShadowUnitCount += 1)
  })
  let hasRectAreaLight = false
  shadowSetupRoot.traverse((rectAreaLightObject: any) => {
    rectAreaLightObject.visible !== false && rectAreaLightObject.isRectAreaLight && (hasRectAreaLight = true)
  })
  const rectAreaShadowUnits = hasRectAreaLight ? shadowTextureUnits : 0,
    // 分层灯光接管后，面光与方向光阴影都不再走 three 的「每盏灯一个纹理单元」，而是固定的「面光 2 个 LTC + 方向光 1 层数组纹理」。两者取大值，不能相加：图集路径与分层路径是互斥的，相加会把预算算得比实际紧张，提前把分层路径关掉。
    controllerAreaUnits = runtime.appCtx.lightPrecompileController?.areaTextureUnits?.() || 0,
    controllerDirectionalUnits = runtime.appCtx.lightPrecompileController?.directionalTextureUnits?.() || 0,
    areaShadowUnits = Math.max(rectAreaShadowUnits, controllerAreaUnits),
    availableShadowUnits =
      maxTextureUnits -
      maxMaterialTextures -
      Math.max(nonSpotShadowUnitCount, controllerDirectionalUnits) -
      areaShadowUnits -
      reservedTextureUnits,
    shadowAtlasUnits =
      runtime.appCtx.lightPrecompileController?.textureUnitsFor?.(
        runtime
          .collectShadowCandidates(shadowSetupRoot)
          .filter((shadowCandidateLight: any) => shadowCandidateLight.enabled).length,
      ) || 1,
    shadowBudgetChanged = runtime.appCtx.lightPrecompileController?.setBudgetAvailable?.(
      availableShadowUnits >= shadowAtlasUnits,
    ),
    isAtlasFallback = runtime.appCtx.lightPrecompileController?.isFallback?.() === true
  if (
    !isAtlasFallback &&
    !runtime.appCtx.pendingRuntimeSettings &&
    runtime.appCtx.lightPrecompileController &&
    availableShadowUnits >= shadowAtlasUnits
  ) {
    const schedule =
        shouldRebuildAtlas || shadowBudgetChanged
          ? runtime.appCtx.lightPrecompileController.schedule(shadowSetupRoot)
          : runtime.collectShadowCandidates(shadowSetupRoot).length,
      sync = runtime.appCtx.lightPrecompileController.sync(shadowSetupRoot),
      atlasStatsElement = runtime.appCtx.threeRenderer.domElement
    ;(atlasStatsElement.dataset.fragmentTextureUnits = String(maxTextureUnits)),
      (atlasStatsElement.dataset.materialTextureUnits = String(maxMaterialTextures)),
      (atlasStatsElement.dataset.spotShadowLimit = String(schedule)),
      (atlasStatsElement.dataset.activeSpotShadows = String(sync))
    let activeUserLightCount = 0
    return (
      shadowSetupRoot.traverse((countedUserLight: any) => {
        countedUserLight.isLight &&
          countedUserLight.userData?.lightItemId &&
          countedUserLight.visible !== false &&
          (activeUserLightCount += 1)
      }),
      (atlasStatsElement.dataset.activeUserLights = String(activeUserLightCount)),
      sync
    )
  }
  const spotShadowLimit = spotShadowTextureUnitLimit({
    maxTextureUnits: maxTextureUnits,
    materialTextureUnits: maxMaterialTextures,
    nonSpotShadowTextureUnits: nonSpotShadowUnitCount,
    rectAreaLightTextureUnits: areaShadowUnits,
    reservedTextureUnits: runtime.appCtx.lightPrecompileController
      ? Math.max(reservedTextureUnits, shadowAtlasUnits)
      : reservedTextureUnits,
    hardLimit: maxTextureUnitLimit,
  })
  runtime.appCtx.lightPrecompileController &&
    (runtime.appCtx.pendingRuntimeSettings && runtime.appCtx.lightPrecompileController.setEnabled(false),
    runtime.appCtx.lightPrecompileController.sync(shadowSetupRoot))
  const castShadowLightIdSet = new Set(
    selectShadowCastingLightIds(runtime.collectShadowCandidates(shadowSetupRoot), spotShadowLimit),
  )
  let appliedSpotShadowCount = 0
  shadowSetupRoot.traverse((spotShadowLight: any) => {
    if (!spotShadowLight.isSpotLight || !spotShadowLight.userData?.lightItemId) return
    const spotLightKey =
        String(spotShadowLight.userData?.lightFloorId || '') + ':' + String(spotShadowLight.userData.lightItemId),
      isSpotShadowEnabled = castShadowLightIdSet.has(spotLightKey)
    ;(spotShadowLight.castShadow = isSpotShadowEnabled),
      isSpotShadowEnabled &&
        ((appliedSpotShadowCount += 1),
        spotShadowLight.shadow && !spotShadowLight.shadow.map && (spotShadowLight.shadow.needsUpdate = true))
  })
  const spotStatsElement = runtime.appCtx.threeRenderer.domElement
  ;(spotStatsElement.dataset.spotShadowMode = 'individual'),
    (spotStatsElement.dataset.fragmentTextureUnits = String(maxTextureUnits)),
    (spotStatsElement.dataset.materialTextureUnits = String(maxMaterialTextures)),
    (spotStatsElement.dataset.spotShadowLimit = String(spotShadowLimit)),
    (spotStatsElement.dataset.activeSpotShadows = String(appliedSpotShadowCount))
  let visibleUserLightCount = 0
  return (
    shadowSetupRoot.traverse((visibleUserLight: any) => {
      visibleUserLight.isLight &&
        visibleUserLight.userData?.lightItemId &&
        visibleUserLight.visible !== false &&
        (visibleUserLightCount += 1)
    }),
    (spotStatsElement.dataset.activeUserLights = String(visibleUserLightCount)),
    appliedSpotShadowCount
  )
}

const warmupDeferredRuntimes = new WeakSet<object>()

export function setShadowFreeze(runtime: StudioAppRuntime, isFrozen = true) {
  if (hasPendingVisibleShaderWarmup(runtime.appCtx.threeRenderer)) {
    // 可见着色器预热还在逐批进行：本帧先不画，避免按需链接整场景 program 把 GPU 进程压垮。
    if (!warmupDeferredRuntimes.has(runtime)) {
      warmupDeferredRuntimes.add(runtime)
      whenVisibleShaderWarmupSettled(runtime.appCtx.threeRenderer).then(() => {
        warmupDeferredRuntimes.delete(runtime)
        !runtime.appCtx.isDisposed && runtime.renderStudioFrame()
      })
    }
    return
  }
  runtime.appCtx.isShadowFrozen &&
    (!runtime.isEmbedStageMode ||
      Math.abs(runtime.appCtx.threeRenderer.getPixelRatio() - runtime.computeRenderPixelRatio(false)) > 0.000001 ||
      !runtime.appCtx.shadowAtlasCanvas?.matches(runtime.computeRenderPixelRatio(true))) &&
    runtime.updateShadowState(true, {
      preserveLightCache: true,
    }),
    runtime.appCtx.isShadowFrozen
      ? // 冻结/交互帧：只作废快照（保留画布与 DOM），别再每帧销毁重建 <canvas>。
        (runtime.appCtx.compiledShaderCache?.invalidate?.(),
        runtime.appCtx.shadowAtlasCanvas.render(runtime.appCtx.threeScene, runtime.appCtx.threeCamera))
      : runtime.isEffectCacheReady() &&
          (runtime.shouldForceEffectFrame || (runtime.appCtx.isBackgroundMoving && !!runtime.effectCache.stats.bytes))
        ? (runtime.appCtx.compiledShaderCache?.invalidate?.(),
          runtime.effectCache.render(runtime.appCtx.threeScene, runtime.appCtx.threeCamera, {
            enabled:
              runtime.appCtx.isBackgroundMoving &&
              !runtime.appCtx.isRenderSuppressed &&
              !runtime.appCtx.pendingRuntimeSettings,
            background: runtime.appCtx.backgroundController?.cacheBackground,
          }),
          runtime.isRenderStatsTest &&
            (runtime.appCtx.threeRenderer.domElement.dataset.effectCacheStats = JSON.stringify(
              runtime.effectCache.stats,
            )))
        : runtime.appCtx.compiledShaderCache
          ? runtime.appCtx.compiledShaderCache.render(runtime.appCtx.threeScene, runtime.appCtx.threeCamera, {
              background: runtime.appCtx.backgroundController?.cacheBackground,
              changed: isFrozen,
              enabled:
                runtime.appCtx.isBackgroundMoving &&
                !runtime.appCtx.isRenderSuppressed &&
                !runtime.appCtx.pendingRuntimeSettings,
            })
          : runtime.appCtx.threeRenderer.render(runtime.appCtx.threeScene, runtime.appCtx.threeCamera),
    (runtime.shouldForceEffectFrame = false),
    // 背景缓存接管了整帧时，效果缓存没有复用价值，及时释放显存。
    !runtime.appCtx.isShadowFrozen &&
      runtime.appCtx.compiledShaderCache?.active &&
      runtime.effectCache?.stats.bytes &&
      runtime.effectCache.clear(),
    runtime.previewResources?.release(),
    runtime.shouldTrimSharedGeometry &&
      ((runtime.shouldTrimSharedGeometry = false),
      trimSharedGeometryCache(runtime.geometryCacheByKey, [runtime.appCtx.threeScene, runtime.appCtx.sceneRootNode], {
        derived: activeNaturalWoodLibrary()?.geometryCopy,
      }),
      trimSharedGeometryCache(runtime.floorGroupCacheByKey, [runtime.appCtx.threeScene, runtime.appCtx.sceneRootNode], {
        members: (rugRecord: any) => [rugRecord?.base, rugRecord?.inset],
      }),
      // 材质缓存同批修剪：这两张表的 key 是完整材质签名，长编辑里只增不减，而 `disposeObjectTree` 会跳过所有「共享」标记的资源。
      trimSharedMaterialCache(runtime.textureCacheByKey, [runtime.appCtx.threeScene, runtime.appCtx.sceneRootNode]),
      trimSharedMaterialCache(runtime.materialCacheByKey, [runtime.appCtx.threeScene, runtime.appCtx.sceneRootNode])),
    runtime.prepareShadowAtlas()
}

export function updateShadowState(
  runtime: StudioAppRuntime,
  isShadowsEnabled: any,
  { preserveLightCache: shouldPreserveLightCache = false } = {},
) {
  if (!runtime.appCtx.threeRenderer || (runtime.appCtx.pendingRuntimeSettings && !runtime.isAutoDiagramEmbed)) return
  const renderPixelRatio = runtime.computeRenderPixelRatio(false),
    isPixelRatioStable = Math.abs(runtime.appCtx.threeRenderer.getPixelRatio() - renderPixelRatio) < 0.000001
  if (
    (!runtime.appCtx.isShadowPreparing &&
      isShadowsEnabled &&
      runtime.appCtx.isRenderSuppressed &&
      runtime.isEmbeddedStage &&
      runtime.isEmbedStageMode &&
      isPixelRatioStable &&
      runtime.computeRenderPixelRatio(true) < renderPixelRatio &&
      runtime.appCtx.shadowAtlasCanvas?.matches(runtime.computeRenderPixelRatio(true)) &&
      (runtime.appCtx.isShadowPreparing = true),
    runtime.appCtx.isShadowPreparing)
  ) {
    if (
      runtime.isEmbedStageMode &&
      isPixelRatioStable &&
      (!isShadowsEnabled || runtime.appCtx.shadowAtlasCanvas?.matches(runtime.computeRenderPixelRatio(true)))
    ) {
      ;(runtime.appCtx.isShadowFrozen = isShadowsEnabled),
        isShadowsEnabled || (runtime.appCtx.isShadowPreparing = false),
        runtime.refreshSceneRender({
          preserveLightCache: shouldPreserveLightCache,
        })
      return
    }
    runtime.appCtx.isShadowPreparing = runtime.appCtx.isShadowFrozen = false
  }
  const targetPixelRatio = runtime.appCtx.pendingRuntimeSettings
    ? runtime.resolvePixelRatio(isShadowsEnabled)
    : runtime.computeRenderPixelRatio(isShadowsEnabled)
  Math.abs(runtime.appCtx.threeRenderer.getPixelRatio() - targetPixelRatio) > 0.000001 &&
    runtime.appCtx.threeRenderer.setPixelRatio(targetPixelRatio),
    runtime.refreshSceneRender({
      preserveLightCache: shouldPreserveLightCache,
    })
}
