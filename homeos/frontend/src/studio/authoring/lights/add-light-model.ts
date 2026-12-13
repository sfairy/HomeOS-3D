import * as THREE from '/static/vendor/three/0.187.0/three.module.min.js'
import { lightEffectColorHex } from '@/studio/bridge/light-motion'
import { clamp, localSpotShadowSettings } from '../plan/geometry'

import { finite } from '../loaders/normalization'

import {
  lightPresetCatalog,
  lightIntensityFactor,
  lightAngleLimitForType,
  lightBrightnessResponse,
  lightFluxLumens,
  renderCandelaFromFlux,
} from './app-light-data'
import { createStripRectAreaLight } from './strip-light'

import type { StudioAppContext } from '../app-context'
export interface AddLightModelDeps {
  appCtx: StudioAppContext
  areLightsEnabled: any
  clampShadowMapSize: any
  isEmbedStageMode: any
  isEmbeddedStage: any
  isLampEnabled: any
  lampsLayerIndex: any
  resolveLightGroup: any
}

export function addLightModel(
  deps: AddLightModelDeps,
  lightModelParent: any,
  lightModelItem: any,
  shadowLightIdSet: any,
) {
  const {
    appCtx,
    areLightsEnabled,
    clampShadowMapSize,
    isEmbedStageMode,
    isEmbeddedStage,
    isLampEnabled,
    lampsLayerIndex,
    resolveLightGroup,
  } = deps

  const usesRegionLighting = () => isEmbedStageMode || appCtx.previewLightingMode === 'region'

  // 建灯与渲染循环的淡入淡出用同一个取色函数，否则开灯第一帧颜色会跳一下。
  const lightColorHex = lightEffectColorHex(lightModelItem.lightTemperature, lightModelItem.lightColorRgb),
    lampEnabled = isLampEnabled(lightModelItem) && finite(lightModelItem.lightBrightness, 0) > 0,
    isLightPreviewEnabled =
      !appCtx.pendingRuntimeSettings && appCtx.overriddenFloorIds === null && (isEmbeddedStage || !areLightsEnabled()),
    canUseResidentCache = !appCtx.pendingRuntimeSettings && appCtx.isResidentCacheMode
  if (!lampEnabled && !isLightPreviewEnabled && !canUseResidentCache) return
  const lightPreset = (lightPresetCatalog as any)[lightModelItem.type] || lightPresetCatalog.downlight,
    lightBrightnessRatio =
      clamp(finite(lightModelItem.lightBrightness, lightPreset.brightness), 0, isEmbeddedStage ? 150 : 100) / 100,
    lightTypeIntensityFactor = (lightIntensityFactor as any)[lightModelItem.type] || 1.1,
    lightGroup = resolveLightGroup(lightModelItem)
  if (lightModelItem.type === 'striplight') {
    // 位姿 / 尺寸 / 亮度都在 `strip-light-spec.ts`；发光本体在物件模型阶段另建（不进灯光缓存）。
    const rectAreaLight = createStripRectAreaLight(lightModelItem, {
      colorHex: lightColorHex,
      isOn: lampEnabled,
      isEmbedStage: isEmbedStageMode,
      floorId: appCtx.activeFloorId,
      groupId: lightGroup?.id || '',
    })
    usesRegionLighting() && appCtx.regionLightController?.register(rectAreaLight, lightModelItem)
    lightModelParent.add(rectAreaLight)
    return
  }
  const isInShadowSet = shadowLightIdSet?.has(lightModelItem.id) === true,
    spotLightRange = clamp(finite(lightModelItem.lightRange, lightPreset.range), 0.5, 10),
    spotLightAngle = clamp(
      finite(lightModelItem.lightAngle, lightPreset.angle),
      15,
      lightAngleLimitForType(lightModelItem.type),
    ),
    spotLightCount = 1,
    // 轴向光强 = 光通量 / 光束立体角：同一只灯收窄光束会变亮，这是现实里换反光杯的行为。
    // 不要写死常量：否则改光束角（换反光杯）对亮度毫无影响。
    // `renderCandelaFromFlux` 里含「渲染白点」标定与窄光束上限：出厂 48° 仍是 520 cd。
    spotLightCandela = renderCandelaFromFlux(
      lightModelItem.type,
      lightFluxLumens[lightModelItem.type] ?? lightFluxLumens.downlight,
      spotLightAngle,
    ),
    spotLightIntensity =
      spotLightCandela *
      lightBrightnessResponse(lightModelItem.type, lightBrightnessRatio, isEmbedStageMode) *
      lightTypeIntensityFactor
  for (let spotLightIndex = 0; spotLightIndex < spotLightCount; spotLightIndex += 1) {
    const spotLightX =
        spotLightCount === 1
          ? 0
          : -lightModelItem.width * 0.47 + (lightModelItem.width * 0.94 * spotLightIndex) / (spotLightCount - 1),
      spotLight = new THREE.SpotLight(
        lightColorHex,
        lampEnabled ? spotLightIntensity / spotLightCount : 0,
        spotLightRange,
        THREE.MathUtils.degToRad(spotLightAngle / 2),
        0.86,
        2,
      )
    ;(spotLight.visible = lampEnabled),
      spotLight.position.set(spotLightX, -0.025, 0),
      (spotLight.castShadow = false),
      spotLight.layers.enable(lampsLayerIndex)
    // 阴影相机必须对每盏灯都配好：图集会给所有候选射灯渲染阴影，不只是前 8 盏。
    // 没配的灯 `shadow.camera.layers` 停在默认图层 0，而墙体遮挡体只挂在灯光图层上，
    // 深度图里没有墙，整片光斑直接穿墙照进隔壁房间。
    const spotShadowSettings = localSpotShadowSettings(lightModelItem.type, spotLightRange, spotLightAngle),
      shadowMapSize = clampShadowMapSize(spotShadowSettings.mapSize)
    spotLight.shadow.mapSize.set(shadowMapSize, shadowMapSize),
      (spotLight.shadow.camera.near = clamp(spotLightRange * 0.05, 0.12, 0.24)),
      (spotLight.shadow.camera.far = spotLightRange),
      spotLight.shadow.camera.layers.set(lampsLayerIndex),
      (spotLight.shadow.bias = -0.00005),
      (spotLight.shadow.normalBias = spotShadowSettings.normalBias),
      (spotLight.shadow.radius = spotShadowSettings.radius),
      (spotLight.shadow.blurSamples = appCtx.isGroundShadowEnabled
        ? Math.max(8, spotShadowSettings.blurSamples)
        : spotShadowSettings.blurSamples),
      (spotLight.shadow.autoUpdate = false),
      (spotLight.shadow.needsUpdate = isInShadowSet)
    ;(spotLight.userData.lightItemId = lightModelItem.id),
      (spotLight.userData.lightGroupId = lightGroup?.id || ''),
      (spotLight.userData.lightFloorId = appCtx.activeFloorId),
      (spotLight.userData.lightType = lightModelItem.type),
      (spotLight.userData.lightBrightness = finite(lightModelItem.lightBrightness, lightPreset.brightness)),
      (spotLight.userData.shadowCandidate = true),
      (spotLight.userData.prewarmShadow = isEmbeddedStage),
      (spotLight.userData.lightOnIntensity = spotLightIntensity / spotLightCount),
      usesRegionLighting() &&
        ((spotLight.userData.regionFullIntensity = spotLightCandela * lightTypeIntensityFactor),
        appCtx.regionLightController?.register(spotLight, lightModelItem))
    const spotLightTarget = new THREE.Object3D()
    spotLightTarget.position.set(spotLightX, -Math.max(finite(lightModelItem.elevation, 2.68), 0.8), 0),
      lightModelParent.add(spotLightTarget),
      (spotLight.target = spotLightTarget),
      lightModelParent.add(spotLight)
  }
}
