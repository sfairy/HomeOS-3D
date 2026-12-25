/** 渲染循环切片：灯光过渡状态机（从 render.ts 拆出，行为不变）。 */

import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { clamp } from '../plan/geometry'
import { finite } from '../loaders/normalization'
import {
  createLightTransition,
  lightEffectColorHex as lightEffectColorHexImpl,
  lightTransitionDurationMs as lightTransitionDurationMsImpl,
  mapLightEffectState as mapLightEffectStateImpl,
  sampleLightTransition,
} from '@/studio/bridge/light-motion'
import { lightBrightnessResponse } from '../lights/app-light-data'
import { syncStripFixture } from '../lights/strip-light'
import { lampItemTypeSet } from '../items/item-catalog'
import { composeItemKey } from '../editor/naming'
import { computeDownlightRange } from '../scene/scene-geometry'
import type { LightEffectOptions } from '../app/app-types'
import type { StudioAppContext } from '../app/app-context'
import type { StudioRenderContext } from '../app/app-resources'

export function createLightTransitionSlice(params: {
  appCtx: StudioAppContext
  ctx: StudioRenderContext
  isEmbedStageMode: boolean
  areLightsEnabled: () => boolean
  buildLightCacheMap: () => any
  collectLampEntries: () => any
  previewLightCacheCanvasElement: HTMLCanvasElement
  ensureLightCache: (records: any) => any
  setupSceneShadows: (sceneRoot: any, options?: any) => void
  scheduleLightPrecompile: () => void
  scheduleStudioRender: (timeoutMs?: any) => void
  renderStudioFrame: () => void
  updateShadowState: (isShadowsEnabled?: any, preserveLightCache?: any) => any
  resetFrameSamples: () => any
  restoreLightVisibility: () => any
  restorePreviewAfterFade: () => any
  composeLightGroupKey: (groupKeyFloor?: any, groupKeyGroup?: any) => any
  setFadeOverlay: (fadeVisible?: any) => void
  getPreviewFloorMode: () => any
  bindNamedPageHideOnce: (bindings: any, handler: () => void) => void
  pageHideBindings: any
}) {
  const {
    appCtx,
    ctx,
    isEmbedStageMode,
    areLightsEnabled,
    buildLightCacheMap,
    collectLampEntries,
    previewLightCacheCanvasElement,
    ensureLightCache,
    setupSceneShadows,
    scheduleLightPrecompile,
    scheduleStudioRender,
    renderStudioFrame,
    updateShadowState,
    resetFrameSamples,
    restoreLightVisibility,
    restorePreviewAfterFade,
    composeLightGroupKey,
    setFadeOverlay,
    getPreviewFloorMode,
    bindNamedPageHideOnce,
    pageHideBindings,
  } = params
  const lightTransitionsByLight = new Map(),
    lightTransitionsByKey = new Map()
  ctx.runStudioRenderLoopLightsByItemKey = new Map()
  ctx.lightRecordsByItemKey = new Map()
  const controlsRestoreOptions = {
    restore: () => sampleLightTransitions(performance.now(), true),
  }
  function applyLightTransitionFrame(runStudioRenderLoopFrameTimestamp: any) {
    if (
      (ctx.presentationHandle !== null && window.clearTimeout(ctx.presentationHandle),
      (ctx.presentationHandle = null),
      runStudioRenderLoopFrameTimestamp)
    ) {
      if (appCtx.isPrewarming) return
      appCtx.isPrewarming = true
      appCtx.samplingWindowStartMs = 0
      updateShadowState(true, {
        preserveLightCache: true,
      })
    } else
      appCtx.isPrewarming &&
        (ctx.presentationHandle = window.setTimeout(() => {
          ctx.presentationHandle = null
          appCtx.isPrewarming = false
          resetFrameSamples()
          appCtx.samplingWindowStartMs = 0
          updateShadowState(appCtx.isRenderSuppressed, {
            preserveLightCache: true,
          })
        }, 140))
  }
  function normalizeLightBrightness(runStudioRenderLoopLightObject: any, brightnessPercent: any) {
    const normalizeLightBrightnessLightBrightnessRatio = clamp(finite(brightnessPercent, 0), 0, 150) / 100
    return lightBrightnessResponse(
      runStudioRenderLoopLightObject.type,
      normalizeLightBrightnessLightBrightnessRatio,
      isEmbedStageMode,
    )
  }
  function applySpotLightState(spotLightUpdater: any, spotLightState: any) {
    spotLightUpdater.intensity = spotLightState.intensity
    spotLightUpdater.color.fromArray(spotLightState.color)
    spotLightUpdater.visible = spotLightState.intensity > 0.000001 || !spotLightState.complete
    syncStripFixture(spotLightUpdater)
  }
  function sampleLightTransitions(transitionTimestamp: any, immediateTransition = false) {
    if (appCtx.prewarmState === controlsRestoreOptions) {
      if (
        ((ctx.pendingCameraState !== appCtx.sceneRootNode ||
          ctx.pendingTransitionSpec !== appCtx.sceneRootNode?.children[0]) &&
          ((ctx.pendingCameraState = appCtx.sceneRootNode),
          (ctx.pendingTransitionSpec = appCtx.sceneRootNode?.children[0]),
          (ctx.runStudioRenderLoopLightsByItemKey = buildLightCacheMap()),
          (ctx.lightRecordsByItemKey = new Map(
            collectLampEntries().map((lightRecordEntry: any) => [lightRecordEntry.itemKey, lightRecordEntry]),
          )),
          (ctx.shouldResetCamera = true)),
        immediateTransition || ctx.shouldResetCamera)
      )
        for (const [lightItemKey, groupedLights] of ctx.runStudioRenderLoopLightsByItemKey) {
          const lightRecord = ctx.lightRecordsByItemKey.get(lightItemKey)
          if (!lightRecord) continue
          const shouldLightBeOn = lightRecord.group?.enabled !== false && lightRecord.item.lightBrightness > 0
          for (const managedLight of groupedLights) {
            managedLight.intensity = shouldLightBeOn ? finite(managedLight.userData.lightOnIntensity, 0) : 0
            managedLight.visible = shouldLightBeOn
            managedLight.color.setHex(
              lightEffectColorHexImpl(lightRecord.item.lightTemperature, lightRecord.item.lightColorRgb),
            )
            syncStripFixture(managedLight)
          }
        }
      ctx.shouldResetCamera = false
    }
    for (const [transitionLight, lightTransition] of lightTransitionsByLight)
      applySpotLightState(transitionLight, sampleLightTransition(lightTransition, transitionTimestamp))
  }
  function sampleTransitionProgress(sampledTransition: any, sampleTimestamp: any) {
    const transitionProgress = sampledTransition.duration
      ? clamp((sampleTimestamp - sampledTransition.started) / sampledTransition.duration, 0, 1)
      : 1
    return (
      sampledTransition.from +
      (sampledTransition.to - sampledTransition.from) *
        transitionProgress *
        transitionProgress *
        (3 - 2 * transitionProgress)
    )
  }
  function onLightsChanged() {
    ctx.renderTickCounter && cancelAnimationFrame(ctx.renderTickCounter)
    ctx.renderTickCounter = 0
    lightTransitionsByKey.clear()
    appCtx.isPrecompilePending = false
  }
  function resetLightTransitions(changedTimestamp: any) {
    if (
      ((ctx.renderTickCounter = 0),
      !appCtx.isCacheReady || appCtx.isFrameDirty || previewLightCacheCanvasElement.hidden || appCtx.prewarmState)
    ) {
      onLightsChanged()
      return
    }
    for (const [resetLight, resetTransition] of lightTransitionsByKey) {
      appCtx.lightGainByFloor.set(resetLight, sampleTransitionProgress(resetTransition, changedTimestamp))
      changedTimestamp >= resetTransition.started + resetTransition.duration && lightTransitionsByKey.delete(resetLight)
    }
    appCtx.isPrecompilePending = lightTransitionsByKey.size > 0
    restoreLightVisibility()
    lightTransitionsByKey.size && (ctx.renderTickCounter = requestAnimationFrame(resetLightTransitions))
  }
  function applyLightStates(lightStateMap: any, applyTimestamp: any, lightApplyOptions: any) {
    if (
      !appCtx.isCacheReady ||
      appCtx.isFrameDirty ||
      appCtx.isCapturingLights ||
      previewLightCacheCanvasElement.hidden ||
      appCtx.prewarmState ||
      ctx.isSnapshotMode ||
      ctx.isViewTransitioning
    )
      return false
    const visibleLightEntries = [...lightStateMap.values()].filter(
      (floorLightEntry) => getPreviewFloorMode() === 'all' || floorLightEntry.floorId === appCtx.activeFloorId,
    )
    if (
      !visibleLightEntries.every(
        (lightStateEntry) =>
          !lightStateEntry.colorChanged &&
          lightStateEntry.previousBrightness === lightStateEntry.item.lightBrightness &&
          lightStateEntry.previousKelvin === lightStateEntry.item.lightTemperature &&
          appCtx.lightGroupCacheByFloor.has(
            composeLightGroupKey(lightStateEntry.floorId, lightStateEntry.item.lightGroupId),
          ),
      )
    )
      return false
    const applyNow = performance.now()
    for (const appliedLightState of visibleLightEntries) {
      const lightGroupKey = composeLightGroupKey(appliedLightState.floorId, appliedLightState.item.lightGroupId),
        existingLightTransition = lightTransitionsByKey.get(lightGroupKey),
        lightOnProgress = existingLightTransition
          ? sampleTransitionProgress(existingLightTransition, applyNow)
          : finite(appCtx.lightGainByFloor.get(lightGroupKey), appliedLightState.wasOn ? 1 : 0)
      lightTransitionsByKey.set(lightGroupKey, {
        from: lightOnProgress,
        to: appliedLightState.isOn ? 1 : 0,
        started: applyNow,
        duration: lightTransitionDurationMsImpl(
          appliedLightState.wasOn,
          appliedLightState.isOn,
          appliedLightState.fadeDuration,
          {
            ...lightApplyOptions,
            immediate: applyTimestamp,
          },
        ),
      })
    }
    return (ctx.renderTickCounter && cancelAnimationFrame(ctx.renderTickCounter), resetLightTransitions(applyNow), true)
  }
  function resetLightEffectStates() {
    const previousTransitionsByKey = new Map(lightTransitionsByKey)
    onLightsChanged()
    appCtx.prewarmState = controlsRestoreOptions
    ctx.overviewTimeoutHandle !== null && window.clearTimeout(ctx.overviewTimeoutHandle)
    ctx.overviewTimeoutHandle = null
    window.clearTimeout(appCtx.renderCommitTimeoutId)
    appCtx.renderCommitTimeoutId = null
    appCtx.modelRevisionCounter += 1
    appCtx.isFrameDirty = true
    appCtx.isCapturingLights || restorePreviewAfterFade()
    setFadeOverlay(false)
    const lampEntries = collectLampEntries()
    ctx.runStudioRenderLoopLightsByItemKey = ensureLightCache(lampEntries)
    ctx.lightRecordsByItemKey = new Map(
      lampEntries.map((resetRecordEntry: any) => [resetRecordEntry.itemKey, resetRecordEntry]),
    )
    ctx.pendingCameraState = appCtx.sceneRootNode
    ctx.pendingTransitionSpec = appCtx.sceneRootNode?.children[0]
    ctx.shouldResetCamera = true
    const resetNow = performance.now()
    for (const resetRecord of lampEntries) {
      const previousTransition = previousTransitionsByKey.get(resetRecord.groupKey)
      if (!previousTransition) continue
      const resetProgress = sampleTransitionProgress(previousTransition, resetNow)
      for (const restoredLight of ctx.runStudioRenderLoopLightsByItemKey.get(resetRecord.itemKey) || []) {
        const resetLightEffectStatesLightOnIntensity = finite(restoredLight.userData.lightOnIntensity, 0),
          array = restoredLight.color.toArray()
        lightTransitionsByLight.set(
          restoredLight,
          createLightTransition(
            {
              intensity: resetLightEffectStatesLightOnIntensity * resetProgress,
              color: array,
            },
            {
              intensity: resetLightEffectStatesLightOnIntensity * previousTransition.to,
              color: array,
            },
            resetNow,
            Math.max(0, previousTransition.started + previousTransition.duration - resetNow),
          ),
        )
      }
    }
    return (
      lightTransitionsByLight.size &&
        !ctx.reflectionPassCounter &&
        (ctx.reflectionPassCounter = requestAnimationFrame(checkTransitionsSettled)),
      scheduleStudioRender(),
      ctx.runStudioRenderLoopLightsByItemKey
    )
  }
  function scheduleControlsRestore() {
    if (
      ((ctx.overviewTimeoutHandle = null),
      !(
        appCtx.isEnvironmentActive ||
        appCtx.isCurtainMoving ||
        appCtx.isVacuumMoving ||
        appCtx.isBackgroundMoving ||
        ctx.isSnapshotMode ||
        ctx.isViewTransitioning ||
        lightTransitionsByLight.size ||
        appCtx.prewarmState !== controlsRestoreOptions
      ))
    ) {
      if (appCtx.isCapturingLights || appCtx.isPrewarming) {
        ctx.overviewTimeoutHandle = window.setTimeout(scheduleControlsRestore, 60)
        return
      }
      appCtx.prewarmState = null
      areLightsEnabled() && ((appCtx.isFrameDirty = true), scheduleStudioRender(0))
    }
  }
  function checkTransitionsSettled(controlsTimestamp: any) {
    ctx.reflectionPassCounter = 0
    sampleLightTransitions(controlsTimestamp)
    let hasPendingTransition = false
    for (const [pendingLight, pendingTransition] of lightTransitionsByLight)
      controlsTimestamp - pendingTransition.started < pendingTransition.duration ||
        (lightTransitionsByLight.delete(pendingLight), pendingLight.visible || (hasPendingTransition = true))
    hasPendingTransition &&
      (setupSceneShadows(appCtx.sceneRootNode, {
        rebuildAtlas: false,
      }),
      scheduleLightPrecompile())
    renderStudioFrame()
    lightTransitionsByLight.size
      ? (ctx.reflectionPassCounter = requestAnimationFrame(checkTransitionsSettled))
      : (applyLightTransitionFrame(false),
        appCtx.prewarmState === controlsRestoreOptions &&
          (ctx.overviewTimeoutHandle = window.setTimeout(scheduleControlsRestore, 180)))
  }
  function hasActiveLightTransition() {
    if (!appCtx.sceneRootNode || !appCtx.threeScene) {
      // 回收顺序里 renderer/scene 可能已被置空：此时绝不能继续 setupSceneShadows，只把定时器与过渡表收干净，避免 SPA 内离开 /3d-studio 时读空 sceneRootNode。
      ctx.reflectionPassCounter && cancelAnimationFrame(ctx.reflectionPassCounter)
      ctx.overviewTimeoutHandle !== null && window.clearTimeout(ctx.overviewTimeoutHandle)
      ctx.presentationHandle !== null && window.clearTimeout(ctx.presentationHandle)
      ctx.reflectionPassCounter = 0
      ctx.overviewTimeoutHandle = null
      ctx.presentationHandle = null
      lightTransitionsByLight.clear()
      ctx.isViewTransitioning = false
      return
    }
    onLightsChanged()
    ctx.reflectionPassCounter && cancelAnimationFrame(ctx.reflectionPassCounter)
    ctx.overviewTimeoutHandle !== null && window.clearTimeout(ctx.overviewTimeoutHandle)
    ctx.presentationHandle !== null && window.clearTimeout(ctx.presentationHandle)
    ctx.reflectionPassCounter = 0
    ctx.overviewTimeoutHandle = null
    ctx.presentationHandle = null
    appCtx.isPrewarming = false
    for (const [activeLight, activeTransition] of lightTransitionsByLight)
      applySpotLightState(activeLight, {
        ...activeTransition.to,
        complete: true,
      })
    lightTransitionsByLight.clear()
    ctx.isViewTransitioning = false
    ctx.runStudioRenderLoopLightsByItemKey.clear()
    ctx.lightRecordsByItemKey.clear()
    appCtx.prewarmState === controlsRestoreOptions && (appCtx.prewarmState = null)
  }
  // 暴露给 bootStudio 的 innerCleanup：SPA 内卸载时先结算灯光过渡，再释放 renderer。
  ;(appCtx as { settleLightTransitions?: () => void }).settleLightTransitions = hasActiveLightTransition
  const weakMap = new WeakMap()
  function applyLightEffects(lightEffectEntries: any, lightEffectOptions: LightEffectOptions = {}) {
    const lightEffectsByKey = new Map(
        lightEffectEntries.map((lightEffectEntry: any) => [
          composeItemKey(lightEffectEntry.floorId, lightEffectEntry.groupId),
          lightEffectEntry,
        ]),
      ),
      isPartialUpdate = lightEffectOptions.partial === true
    lightEffectEntries = isPartialUpdate
      ? [...lightEffectsByKey.values()]
      : appCtx.studioProject.floors.flatMap((effectFloor: any) =>
          (effectFloor.scene.lightGroups || []).map(
            (effectGroup: any) =>
              lightEffectsByKey.get(composeItemKey(effectFloor.id, effectGroup.id)) || {
                floorId: effectFloor.id,
                groupId: effectGroup.id,
                on: false,
                brightnessSupported: false,
                temperatureSupported: false,
              },
          ),
        )
    ctx.isPresentationRunning ||
      ((ctx.isPresentationRunning = true), bindNamedPageHideOnce(pageHideBindings, hasActiveLightTransition))
    const isImmediateTransition =
        lightEffectOptions.immediate === true ||
        !ctx.isEntranceComplete ||
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
      pendingEffectsByKey = new Map(),
      floorsByFloorId = new Map(
        appCtx.studioProject.floors.map((lightEffectOptionsFloorEntry: any) => [
          lightEffectOptionsFloorEntry.id,
          lightEffectOptionsFloorEntry,
        ]),
      ),
      lightEffectBucketsByFloor = new Map()
    for (const lightEffect of lightEffectEntries) {
      const lightEffectState = mapLightEffectStateImpl(lightEffect),
        effectFloorRecord = floorsByFloorId.get(lightEffect.floorId) as any
      if (!effectFloorRecord) continue
      let lightEffectBucket = lightEffectBucketsByFloor.get(effectFloorRecord)
      if (!lightEffectBucket) {
        lightEffectBucket = {
          groups: new Map(
            (effectFloorRecord.scene.lightGroups || []).map((bucketGroup: any) => [bucketGroup.id, bucketGroup]),
          ),
          items: new Map(),
        }
        for (const effectSceneItem of effectFloorRecord.scene.items)
          if (lampItemTypeSet.has(effectSceneItem.type)) {
            const bucketItems = lightEffectBucket.items.get(effectSceneItem.lightGroupId) || []
            bucketItems.push(effectSceneItem)
            lightEffectBucket.items.set(effectSceneItem.lightGroupId, bucketItems)
          }
        lightEffectBucketsByFloor.set(effectFloorRecord, lightEffectBucket)
      }
      const effectLightGroup = lightEffectBucket.groups.get(lightEffect.groupId)
      if (!effectLightGroup) continue
      const isLightGroupEnabled = effectLightGroup.enabled !== false,
        isLightOn = lightEffect.on === true
      effectLightGroup.enabled = isLightOn
      for (const effectLightItem of lightEffectBucket.items.get(effectLightGroup.id) || []) {
        const lightBrightness = effectLightItem.lightBrightness,
          lightTemperature = effectLightItem.lightTemperature,
          lightColorRgb = effectLightItem.lightColorRgb
        weakMap.has(effectLightItem) ||
          weakMap.set(effectLightItem, {
            brightness: lightBrightness,
            kelvin: lightTemperature,
          })
        const previousLightValue = weakMap.get(effectLightItem)
        Number.isFinite(lightEffectState.brightness)
          ? (effectLightItem.lightBrightness = lightEffectState.brightness)
          : lightEffect.brightnessSupported === false &&
            (effectLightItem.lightBrightness = previousLightValue.brightness)
        Number.isFinite(lightEffectState.kelvin)
          ? (effectLightItem.lightTemperature = lightEffectState.kelvin)
          : lightEffect.temperatureSupported === false && (effectLightItem.lightTemperature = previousLightValue.kelvin)
        effectLightItem.lightColorRgb = lightEffectState.colorRgb || null
        const hasLightColorChanged = String(lightColorRgb || []) !== String(effectLightItem.lightColorRgb || [])
        ;(!ctx.hasControlsRestored &&
          !hasLightColorChanged &&
          isLightGroupEnabled === isLightOn &&
          lightBrightness === effectLightItem.lightBrightness &&
          lightTemperature === effectLightItem.lightTemperature) ||
          pendingEffectsByKey.set(composeItemKey(effectFloorRecord.id, effectLightItem.id), {
            item: effectLightItem,
            floorId: effectFloorRecord.id,
            wasOn: isLightGroupEnabled,
            isOn: isLightOn,
            previousBrightness: lightBrightness,
            previousKelvin: lightTemperature,
            previousColorRgb: lightColorRgb,
            colorChanged: hasLightColorChanged,
            fadeDuration: lightEffect.fadeDuration,
          })
      }
    }
    if (
      (isPartialUpdate || ((ctx.isEntranceComplete = true), (ctx.hasControlsRestored = false)),
      !pendingEffectsByKey.size)
    )
      return
    const lightsEnabled = areLightsEnabled()
    if (lightsEnabled && applyLightStates(pendingEffectsByKey, isImmediateTransition, lightEffectOptions)) return
    let lightsByKey = buildLightCacheMap()
    const previousLightsByKey = lightsByKey
    const isSettledSurfaceShown = previewLightCacheCanvasElement.hidden !== true
    lightsEnabled && isSettledSurfaceShown
      ? (lightsByKey = resetLightEffectStates())
      : [...pendingEffectsByKey.keys()].some((pendingLightKey) => !lightsByKey.has(pendingLightKey)) &&
        (lightsByKey = ensureLightCache(
          collectLampEntries().filter((trackedLightRecord: any) => pendingEffectsByKey.has(trackedLightRecord.itemKey)),
        ))
    let shouldRefreshLights = false
    const effectNow = performance.now()
    for (const [effectKey, effectState] of pendingEffectsByKey) {
      if (getPreviewFloorMode() !== 'all' && effectState.floorId !== appCtx.activeFloorId) continue
      const affectedLights = lightsByKey.get(effectKey)
      if (affectedLights?.length)
        for (const affectedLight of affectedLights) {
          const existingEffectTransition = lightTransitionsByLight.get(affectedLight),
            previousBrightnessRatio = normalizeLightBrightness(effectState.item, effectState.previousBrightness),
            baseLightIntensity =
              previousLightsByKey.get(effectKey)?.includes(affectedLight) &&
              previousBrightnessRatio > 1e-7 &&
              affectedLight.userData.lightOnIntensity > 0
                ? affectedLight.userData.lightOnIntensity / previousBrightnessRatio
                : computeDownlightRange(effectState.item),
            lightEffectOptionsTargetLightIntensity =
              baseLightIntensity * normalizeLightBrightness(effectState.item, effectState.item.lightBrightness),
            lightTargetState = {
              intensity: effectState.isOn ? lightEffectOptionsTargetLightIntensity : 0,
              color: new THREE.Color(
                lightEffectColorHexImpl(effectState.item.lightTemperature, effectState.item.lightColorRgb),
              ).toArray(),
            },
            currentTransitionSample = existingEffectTransition
              ? sampleLightTransition(existingEffectTransition, effectNow)
              : null,
            lightStartState =
              !effectState.wasOn &&
              effectState.isOn &&
              (!currentTransitionSample || currentTransitionSample.intensity <= 0.000001)
                ? {
                    intensity: 0,
                    color: lightTargetState.color,
                  }
                : currentTransitionSample || {
                    intensity: lightsEnabled
                      ? effectState.wasOn
                        ? baseLightIntensity * previousBrightnessRatio
                        : 0
                      : affectedLight.intensity,
                    color: lightsEnabled
                      ? new THREE.Color(
                          lightEffectColorHexImpl(effectState.previousKelvin, effectState.previousColorRgb),
                        ).toArray()
                      : affectedLight.color.toArray(),
                  }
          affectedLight.userData.lightOnIntensity = lightEffectOptionsTargetLightIntensity
          affectedLight.userData.lightBrightness = effectState.item.lightBrightness
          const lightTransitionDurationMs = lightTransitionDurationMsImpl(
              effectState.wasOn,
              effectState.isOn,
              effectState.fadeDuration,
              {
                ...lightEffectOptions,
                immediate: isImmediateTransition,
                temperatureChanged:
                  effectState.colorChanged || effectState.previousKelvin !== effectState.item.lightTemperature,
              },
            ),
            newLightTransition = createLightTransition(
              lightStartState,
              lightTargetState,
              effectNow,
              lightTransitionDurationMs,
            ),
            previousVisible = affectedLight.visible
          applySpotLightState(affectedLight, sampleLightTransition(newLightTransition, effectNow))
          shouldRefreshLights ||= previousVisible !== affectedLight.visible
          lightTransitionDurationMs
            ? lightTransitionsByLight.set(affectedLight, newLightTransition)
            : lightTransitionsByLight.delete(affectedLight)
        }
    }
    lightsEnabled && sampleLightTransitions(effectNow)
    ;(shouldRefreshLights || lightsEnabled) &&
      setupSceneShadows(appCtx.sceneRootNode, {
        rebuildAtlas: false,
      })
    shouldRefreshLights && scheduleLightPrecompile()
    applyLightTransitionFrame(lightTransitionsByLight.size > 0)
    renderStudioFrame()
    ctx.reflectionPassCounter ||
      (lightTransitionsByLight.size
        ? (ctx.reflectionPassCounter = requestAnimationFrame(checkTransitionsSettled))
        : lightsEnabled && (ctx.overviewTimeoutHandle = window.setTimeout(scheduleControlsRestore, 100)))
  }
  return {
    lightTransitionsByLight,
    controlsRestoreOptions,
    applySpotLightState,
    sampleLightTransitions,
    scheduleControlsRestore,
    hasActiveLightTransition,
    resetLightEffectStates,
    applyLightEffects,
  }
}
