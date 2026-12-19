import { type StudioAppRuntime } from '../app-runtime/contract'
import { applySunShadowTuning } from '../scene/sun-shadow-tuning'
import * as THREE from '/static/vendor/three/0.187.0/three.module.min.js'
import { clamp, selectShadowCastingLightIds } from '../plan/geometry'
import { syncControlValue } from '../editor-ui/controls'
import {
  DEFAULT_BASE_LIGHTING,
  finite,
  normalizeBaseLighting,
  normalizeBaseLightingByTheme,
  normalizeLabelText,
} from '../loaders/normalization'
import { normalizeSceneStyle } from '@/studio/shared/scene-styles'
import {
  minTextureSize,
  maxTextureUnitLimit,
  planLabelAccentAlpha,
  normalizePlanLabelColor,
  planLabelThemeColors,
} from '../scene/payload/scene-payload'
import { buildLightDeltaPixels } from '../export/encoding'
import { type StudioAppContext } from '../app-context'
import { precompileShaderPrograms } from '../scene/shader-precompile'
import { lightSignatureOf } from '../editor-ui/lighting'
import { applyTextureQuality } from '../render-kit/texture-quality'
import { drawTrackedText } from '../plan/canvas-primitives'
import { lampItemTypeSet } from '../items/item-catalog'
import { isPlacedItemHidden } from '../items/placement/placed-item-state'
import { lightPresetCatalog } from './app-light-data'
import { addStripFixture } from './strip-light'
import { lightEffectColorHex } from '@/studio/bridge/light-motion'
import { dashboardCanvasFont } from '@/studio/shared/dashboard-fonts'

export function refreshBaseLighting(runtime: StudioAppRuntime) {
  const backgroundSettingsSnapshot = runtime.backgroundSettings(),
    baseLightingSettings = runtime.appCtx.baseLightingSettings
  if (!runtime.appCtx.threeScene || !runtime.appCtx.threeRenderer) return
  ;(runtime.appCtx.threeScene.background = null),
    runtime.appCtx.threeRenderer.setClearColor(backgroundSettingsSnapshot.background, 0),
    (runtime.appCtx.threeScene.fog = null),
    (runtime.appCtx.threeRenderer.toneMappingExposure = baseLightingSettings.exposure)

  const intensityScale = runtime.isEmbedStageMode ? 0.5 : 1
  const isStageSurface = runtime.isEmbedStageMode === true
  runtime.appCtx.hemisphereLight &&
    (runtime.appCtx.hemisphereLight.color.setHex(backgroundSettingsSnapshot.warmWood ? 16776178 : 14606046),
    runtime.appCtx.hemisphereLight.groundColor.setHex(backgroundSettingsSnapshot.warmWood ? 10524035 : 2236962),
    (runtime.appCtx.hemisphereLight.intensity = baseLightingSettings.hemisphereIntensity * intensityScale)),
    runtime.appCtx.ambientLight &&
      (runtime.appCtx.ambientLight.color.setHex(backgroundSettingsSnapshot.warmWood ? 15592162 : 10132122),
      (runtime.appCtx.ambientLight.intensity = baseLightingSettings.ambientIntensity * intensityScale)),
    runtime.appCtx.mainDirectionalLight &&
      (runtime.appCtx.mainDirectionalLight.color.setHex(backgroundSettingsSnapshot.warmWood ? 16774367 : 16053492),
      (runtime.appCtx.mainDirectionalLight.intensity = baseLightingSettings.mainIntensity * intensityScale),
      runtime.positionLightFromAngles(
        runtime.appCtx.mainDirectionalLight,
        baseLightingSettings.mainAzimuth,
        baseLightingSettings.mainElevation,
        18.4,
      ),
      applySunShadowTuning(runtime.appCtx.mainDirectionalLight, {
        isStageSurface,
        isGroundShadowEnabled: runtime.appCtx.isGroundShadowEnabled,
        mainShadowIntensity: baseLightingSettings.mainShadowIntensity,
      }),
      // 区域光补丁里的「太阳方向」必须和这盏灯同一份：方向取「指向光源」的单位向量（`positionLightFromAngles` 把灯摆在原点之外 18.4m 处、target 仍是原点），阴影参考值取刚调好的 `shadow.intensity`。墙面的朝向差、落影强度都从这里来。
      runtime.appCtx.regionLightController?.setSunDirection?.(
        Math.cos(THREE.MathUtils.degToRad(baseLightingSettings.mainAzimuth)) *
          Math.cos(THREE.MathUtils.degToRad(baseLightingSettings.mainElevation)),
        Math.sin(THREE.MathUtils.degToRad(baseLightingSettings.mainElevation)),
        Math.sin(THREE.MathUtils.degToRad(baseLightingSettings.mainAzimuth)) *
          Math.cos(THREE.MathUtils.degToRad(baseLightingSettings.mainElevation)),
      ),
      runtime.appCtx.regionLightController?.setSunShadowScale?.(runtime.appCtx.mainDirectionalLight.shadow.intensity)),
    runtime.appCtx.fillDirectionalLight &&
      (runtime.appCtx.fillDirectionalLight.color.setHex(backgroundSettingsSnapshot.warmWood ? 14346221 : 10921638),
      (runtime.appCtx.fillDirectionalLight.intensity = baseLightingSettings.fillIntensity * intensityScale),
      runtime.positionLightFromAngles(
        runtime.appCtx.fillDirectionalLight,
        baseLightingSettings.fillAzimuth,
        baseLightingSettings.fillElevation,
        15.2,
      )),
    runtime.appCtx.topDirectionalLight &&
      (runtime.appCtx.topDirectionalLight.color.setHex(backgroundSettingsSnapshot.warmWood ? 16776693 : 16250871),
      (runtime.appCtx.topDirectionalLight.intensity = baseLightingSettings.topIntensity * intensityScale),
      runtime.positionLightFromAngles(
        runtime.appCtx.topDirectionalLight,
        baseLightingSettings.topAzimuth,
        baseLightingSettings.topElevation,
        16.1,
      ))
  // 上面刚把灯光恢复到「基线」。天气系数必须以这份基线为基准重新叠回去：不补这一下的话，用户改一次基础光、或场景重建一次，天气就被冲掉（雨还在下、灯回到满亮）。
  runtime.appCtx.weatherAtmosphere?.refreshBaseline()
}

export function setShadowQualityHigh(runtime: StudioAppRuntime, isHighQuality: any) {
  const isHighQualityEnabled = isHighQuality === true
  if (isHighQualityEnabled !== runtime.appCtx.isGroundShadowEnabled) {
    if (isHighQualityEnabled && runtime.appCtx.mainDirectionalLight?.shadow?.camera) {
      const camera = runtime.appCtx.mainDirectionalLight.shadow.camera
      runtime.appCtx.savedShadowCamera = {
        left: camera.left,
        right: camera.right,
        top: camera.top,
        bottom: camera.bottom,
        near: camera.near,
        far: camera.far,
      }
    }
    if (
      ((runtime.appCtx.isGroundShadowEnabled = isHighQualityEnabled),
      runtime.refreshBaseLighting(),
      !isHighQualityEnabled && runtime.appCtx.savedShadowCamera && runtime.appCtx.mainDirectionalLight?.shadow?.camera)
    ) {
      const shadowCamera = runtime.appCtx.mainDirectionalLight.shadow.camera
      Object.assign(shadowCamera, runtime.appCtx.savedShadowCamera),
        shadowCamera.updateProjectionMatrix(),
        (runtime.appCtx.savedShadowCamera = null)
    }
    runtime.appCtx.mainDirectionalLight?.shadow && (runtime.appCtx.mainDirectionalLight.shadow.needsUpdate = true),
      runtime.appCtx.threeRenderer?.domElement &&
        (runtime.appCtx.threeRenderer.domElement.dataset.exportShadowQuality = isHighQualityEnabled
          ? 'high'
          : 'realtime')
  }
}

export function clampShadowMapSize(runtime: StudioAppRuntime, shadowMapSize: any) {
  if (!runtime.appCtx.isGroundShadowEnabled) return shadowMapSize
  const maxTextureSize = Math.max(
    1,
    Math.floor(finite(runtime.appCtx.threeRenderer?.capabilities?.maxTextureSize, minTextureSize)),
  )
  return Math.min(maxTextureSize, Math.max(shadowMapSize, minTextureSize))
}

export function syncBaseLightingControls(runtime: StudioAppRuntime) {
  for (const baseLightControlInput of runtime.baseLightControlInputs) {
    const baseLightValue = (runtime.appCtx.baseLightingSettings as any)[
        baseLightControlInput.dataset.baseLightControl!
      ],
      isIntegerStep = baseLightControlInput.step === '5'
    syncControlValue(
      baseLightControlInput,
      isIntegerStep ? Math.round(baseLightValue) : Number(baseLightValue.toFixed(2)),
    )
  }
}

export function applyBaseLighting(runtime: StudioAppRuntime, baseLightingConfig: any) {
  const baseLightingSettings = runtime.appCtx.baseLightingSettings
  ;(runtime.appCtx.baseLightingSettings = normalizeBaseLighting(baseLightingConfig)),
    runtime.syncBaseLightingControls(),
    runtime.refreshBaseLighting(),
    runtime.refreshSceneRender({
      shadows: Object.keys(DEFAULT_BASE_LIGHTING).some(
        (lightingKey) =>
          (baseLightingSettings as any)[lightingKey] !== (runtime.appCtx.baseLightingSettings as any)[lightingKey],
      ),
    })
}

/** 当前风格下应该生效的基础光照。**不要**在别处直接读 `studioProject.baseLighting`，否则切到自然木语后仍然套着默认风格的光照。 */
export function baseLightingForCurrentStyle(runtime: StudioAppRuntime) {
  const project = runtime.appCtx.studioProject
  if (!project) return DEFAULT_BASE_LIGHTING
  const byTheme = normalizeBaseLightingByTheme(project.baseLightingByTheme)
  const style = normalizeSceneStyle(runtime.appCtx.sceneStyle)
  return normalizeBaseLighting(byTheme[style] ?? project.baseLighting ?? DEFAULT_BASE_LIGHTING)
}

/** 把当前编辑中的光照写回**当前风格**那一格（另一风格不受影响）。 */
function persistBaseLightingForCurrentStyle(runtime: StudioAppRuntime, lighting: unknown) {
  const project = runtime.appCtx.studioProject
  if (!project) return
  const style = normalizeSceneStyle(runtime.appCtx.sceneStyle)
  const normalized = normalizeBaseLighting(lighting)
  project.baseLightingByTheme = {
    ...normalizeBaseLightingByTheme(project.baseLightingByTheme),
    [style]: normalized,
  }
  // 文档级 `baseLighting` 只作为「默认风格」的镜像，老版本读取时才不会丢。
  if (style === 'default') project.baseLighting = normalized
}

/** 打开进阶光照面板时的本地修订（过期守卫用）。放在模块级而不是 `appCtx`：它只服务「打开 → 保存」这一对动作，进文档或进运行时上下文都会变成一份需要同步的影子状态。 */
let lightingPanelOpenedRevision: number | null = null
/** 打开面板时的场景风格：切了风格（材质/光影预设变了）就不能沿用面板里的数值。 */
let lightingPanelOpenedStyle: string | null = null

export function saveBaseLightingEdit(runtime: StudioAppRuntime) {
  if (!runtime.appCtx.studioProject || !runtime.baseLightControlsElement) return
  // 记下打开面板时的修订：保存时据此判断「面板打开期间别的页面是否写过」。
  lightingPanelOpenedRevision = runtime.appCtx.localSaveRevision
  lightingPanelOpenedStyle = String(runtime.appCtx.sceneStyle || 'default')
  const overlayRoot = runtime.exportDialogElement?.open ? runtime.exportDialogElement : document.body
  runtime.baseLightControlsElement.parentElement !== overlayRoot &&
    overlayRoot.append(runtime.baseLightControlsElement),
    runtime.baseLightControlsElement.hidden && runtime.applyBaseLighting(baseLightingForCurrentStyle(runtime)),
    (runtime.baseLightControlsElement.hidden = false)
  const panelBoundingRect = runtime.baseLightControlsElement.getBoundingClientRect()
  ;(panelBoundingRect.right > window.innerWidth - 8 ||
    panelBoundingRect.bottom > window.innerHeight - 8 ||
    panelBoundingRect.left < 8 ||
    panelBoundingRect.top < 8) &&
    ((runtime.baseLightControlsElement.style.right = 'auto'),
    (runtime.baseLightControlsElement.style.left =
      clamp(panelBoundingRect.left, 8, Math.max(8, window.innerWidth - panelBoundingRect.width - 8)) + 'px'),
    (runtime.baseLightControlsElement.style.top =
      clamp(panelBoundingRect.top, 8, Math.max(8, window.innerHeight - panelBoundingRect.height - 8)) + 'px'))
  syncBaseLightingToggleState(runtime)
}

export function openLightingDialog(runtime: StudioAppRuntime) {
  runtime.baseLightControlsElement &&
    (runtime.appCtx.studioProject && runtime.applyBaseLighting(baseLightingForCurrentStyle(runtime)),
    (runtime.baseLightControlsElement.hidden = true))
  syncBaseLightingToggleState(runtime)
}

/** 「进阶设置」按钮的开关态。三处入口（预览标题条 `#open-base-lighting`、导图弹窗 `#export-open-base-lighting`、自动导图 iframe 里的同名按钮）都调这里：面板已打开就关掉，否则沿用`saveBaseLightingEdit` 的打开逻辑（它同时负责记录修订、夹到视口内）。 */
export function toggleBaseLightingPanel(runtime: StudioAppRuntime) {
  if (!runtime.baseLightControlsElement) return
  if (!runtime.baseLightControlsElement.hidden) {
    openLightingDialog(runtime)
    return
  }
  saveBaseLightingEdit(runtime)
}

/** 把面板的开合状态写到按钮的 `aria-expanded` / `aria-pressed`。面板可能被**别处**关掉（保存、重置、取消、切风格、iframe 桥接命令），所以不能只在点击时同步。 */
const BASE_LIGHTING_TOGGLE_IDS = [
  'open-base-lighting',
  'export-open-base-lighting',
  'floorplan-auto-diagram-open-base-lighting',
]

export function syncBaseLightingToggleState(runtime: StudioAppRuntime) {
  const ownerDocument = runtime.baseLightControlsElement?.ownerDocument ?? globalThis.document
  if (!ownerDocument) return
  const isOpen = !!runtime.baseLightControlsElement && !runtime.baseLightControlsElement.hidden
  const toggleButtons = new Set<Element>([
    ...ownerDocument.querySelectorAll('[aria-controls="base-light-controls"]'),
    ...BASE_LIGHTING_TOGGLE_IDS.map((toggleId) => ownerDocument.getElementById(toggleId)).filter(
      (toggleButton): toggleButton is HTMLElement => !!toggleButton,
    ),
  ])
  for (const toggleButton of toggleButtons) {
    toggleButton.setAttribute('aria-expanded', String(isOpen))
    toggleButton.setAttribute('aria-pressed', String(isOpen))
  }
}

/** 面板过期判定：修订变了或场景风格变了都要让用户重开面板。 */
function lightingStaleMessage(runtime: StudioAppRuntime): string | null {
  if (lightingPanelOpenedRevision != null && lightingPanelOpenedRevision !== runtime.appCtx.localSaveRevision) {
    return '户型已在其他页面更新，请重新保存光照。'
  }
  const styleChanged =
    lightingPanelOpenedStyle != null && lightingPanelOpenedStyle !== String(runtime.appCtx.sceneStyle || 'default')
  // 原文：主题 / 光影模式切换后旧面板的数值已不对应当前主题，必须重开。
  return styleChanged ? '户型主题或光影模式已切换，请重新打开进阶设置。' : null
}

export function confirmLightingDialog(runtime: StudioAppRuntime) {
  if (!runtime.appCtx.studioProject) return
  /** 过期守卫：面板打开期间别的页面可能保存过新修订。此时继续写会把对方的光照盖掉，所以要求重新打开面板再保存。 */
  if (lightingStaleMessage(runtime)) {
    runtime.showToast(lightingStaleMessage(runtime)!, 'warning')
    return
  }
  const normalizedBaseLighting = normalizeBaseLighting(runtime.appCtx.baseLightingSettings)
  try {
    persistBaseLightingForCurrentStyle(runtime, normalizedBaseLighting)
  } catch (error) {
    // 保存失败要给可执行的提示，而不是静默停在旧值。
    runtime.showToast('光照保存失败，请重试。', 'error')
    globalThis.window?.HomeOSLog?.error?.('光照保存失败', { phase: 'studio-base-lighting', reason: String(error) })
    return
  }
  ;(runtime.appCtx.studioProject.baseLighting = runtime.appCtx.studioProject.baseLighting ?? normalizedBaseLighting),
    runtime.applyBaseLighting(normalizedBaseLighting),
    runtime.markDocumentDirty(),
    runtime.appCtx.lightPreviewWorker?.postMessage({
      type: 'base-lighting-saved',
      lighting: normalizedBaseLighting,
    }),
    runtime.flushAutosave(),
    runtime.showToast('当前主题光照已保存。', 'success')
}

export function updateBaseLightingFromInput(runtime: StudioAppRuntime, lightingInput: any) {
  const baseLightControl = lightingInput.dataset.baseLightControl
  baseLightControl in runtime.appCtx.baseLightingSettings &&
    ((runtime.appCtx.baseLightingSettings = normalizeBaseLighting({
      ...runtime.appCtx.baseLightingSettings,
      [baseLightControl]: finite(lightingInput.value, (runtime.appCtx.baseLightingSettings as any)[baseLightControl]),
    })),
    runtime.refreshBaseLighting(),
    runtime.refreshSceneRender({
      shadows: true,
    }))
}

let activeLightEntriesKey = ''
let activeLightEntriesCache: any[] = []

export function collectActiveLightEntries(runtime: StudioAppRuntime) {
  const lampEntries = runtime.collectLampEntries()
  // 单趟指纹：不分配任何对象，只做整数运算。
  let brightnessHash = lampEntries.length * 2654435761
  for (const lampEntry of lampEntries) {
    const isGroupOn = lampEntry.group?.enabled === false ? 0 : 1,
      brightnessTenths = Math.round(finite(lampEntry.item?.lightBrightness, 0) * 10)
    brightnessHash = (brightnessHash * 31 + isGroupOn * (brightnessTenths + 1)) | 0
  }
  const nextKey = runtime.appCtx.sceneRevisionCount + ':' + brightnessHash
  if (nextKey === activeLightEntriesKey) return activeLightEntriesCache
  const activeEntries: any[] = []
  for (const lampEntry of lampEntries)
    lampEntry.group?.enabled !== false &&
      finite(lampEntry.item?.lightBrightness, 0) > 0 &&
      activeEntries.push(lampEntry.item)
  activeLightEntriesKey = nextKey
  activeLightEntriesCache = activeEntries
  return activeEntries
}

export function areLightsEnabled(runtime: StudioAppRuntime) {
  return runtime.isEmbedStageMode
    ? false
    : (runtime.canRenderScene(),
      runtime.appCtx.isAdaptiveRenderActive &&
        !runtime.appCtx.isEnvironmentActive &&
        !runtime.appCtx.isCurtainMoving &&
        !runtime.appCtx.isVacuumMoving &&
        !runtime.appCtx.isLockMoving &&
        !runtime.appCtx.isBackgroundMoving)
}

export interface BeginLightingPreviewDeps {
  acquireRenderSurface: any
  appCtx: StudioAppContext
  areLightsEnabled: any
  awaitNextFramePair: any
  buildLightCacheMap: any
  captureFramePixels: any
  collectLampEntries: any
  ensureLightCache: any
  ensureRenderReady: any
  isEmbeddedStage: any
  previewLightCacheCanvasElement: HTMLCanvasElement
  requestStudioRender: any
  rerenderScene: any
  restoreLightVisibility: any
  restorePreviewAfterFade: any
  scheduleStudioRender: any
  setFadeOverlay: any
  showCachedLights: any
  showLightCacheFor: any
  waitForIdleFrame: any
}

export async function beginLightingPreview(deps: BeginLightingPreviewDeps) {
  const {
    acquireRenderSurface,
    appCtx,
    areLightsEnabled,
    awaitNextFramePair,
    buildLightCacheMap,
    captureFramePixels,
    collectLampEntries,
    ensureLightCache,
    ensureRenderReady,
    isEmbeddedStage,
    previewLightCacheCanvasElement,
    requestStudioRender,
    rerenderScene,
    restoreLightVisibility,
    restorePreviewAfterFade,
    scheduleStudioRender,
    setFadeOverlay,
    showCachedLights,
    showLightCacheFor,
    waitForIdleFrame,
  } = deps

  if (isEmbeddedStage) return acquireRenderSurface()
  if (
    ((appCtx.renderCommitTimeoutId = null),
    !appCtx.threeRenderer ||
      appCtx.pendingRuntimeSettings ||
      appCtx.isRenderSuppressed ||
      appCtx.isWindowHidden ||
      appCtx.isCapturingLights ||
      appCtx.prewarmState ||
      appCtx.isPrewarming ||
      !areLightsEnabled())
  )
    return
  const modelRevision = appCtx.modelRevisionCounter,
    previewLightEntries = collectLampEntries().filter(
      ({ item: previewLightItem, group: _previewLightGroup }: any) => finite(previewLightItem.lightBrightness, 0) > 0,
    ),
    canvasElement = appCtx.threeRenderer.domElement
  let canvasWidth = canvasElement.width,
    canvasHeight = canvasElement.height
  if (!canvasWidth || !canvasHeight || !previewLightEntries.length) return
  ;(appCtx.isCapturingLights = true), (appCtx.isFrameDirty = true)
  const enabled = appCtx.orbitControls.enabled,
    previewVisibilityByObject = new Map()
  let isPreviewLocked = false
  requestStudioRender()
  try {
    const previewSurfacePainter = previewLightCacheCanvasElement.getContext('2d')
    if (!previewSurfacePainter) throw new Error('当前浏览器无法显示多灯缓存。')
    ;(previewLightCacheCanvasElement.hidden ||
      !appCtx.isCacheReady ||
      previewLightCacheCanvasElement.width !== canvasWidth ||
      previewLightCacheCanvasElement.height !== canvasHeight) &&
      ((previewLightCacheCanvasElement.width = canvasWidth),
      (previewLightCacheCanvasElement.height = canvasHeight),
      previewSurfacePainter.clearRect(0, 0, canvasWidth, canvasHeight))
    const compositeCanvas = document.createElement('canvas')
    ;(compositeCanvas.width = canvasWidth), (compositeCanvas.height = canvasHeight)
    const compositePainter = compositeCanvas.getContext('2d'),
      lightDeltaCanvas = document.createElement('canvas')
    ;(lightDeltaCanvas.width = canvasWidth), (lightDeltaCanvas.height = canvasHeight)
    const lightDeltaPainter = lightDeltaCanvas.getContext('2d')
    if (!compositePainter || !lightDeltaPainter) throw new Error('当前浏览器无法合成多灯缓存。')
    const lightLayerCanvasByKey = new Map(),
      lightCache = ensureLightCache(previewLightEntries)
    if (
      (await awaitNextFramePair(),
      modelRevision !== appCtx.modelRevisionCounter ||
        appCtx.pendingRuntimeSettings ||
        appCtx.isRenderSuppressed ||
        appCtx.isWindowHidden ||
        !areLightsEnabled())
    )
      return
    showLightCacheFor(lightCache),
      compositePainter.clearRect(0, 0, canvasWidth, canvasHeight),
      appCtx.sceneRootNode.traverse((gridObject: any) => {
        gridObject.userData?.exportRole === 'grid' &&
          (previewVisibilityByObject.set(gridObject, gridObject.visible), (gridObject.visible = false))
      })
    let cachedLightPixels
    for (const previewEntry of previewLightEntries) {
      if (
        (await waitForIdleFrame(),
        modelRevision !== appCtx.modelRevisionCounter ||
          appCtx.pendingRuntimeSettings ||
          appCtx.isRenderSuppressed ||
          appCtx.isWindowHidden ||
          !areLightsEnabled())
      )
        break
      const { group: previewGroup, itemKey: previewItemKey, groupKey: previewGroupKey } = previewEntry
      lightDeltaPainter.clearRect(0, 0, canvasWidth, canvasHeight)
      {
        cachedLightPixels ||
          (showLightCacheFor(lightCache),
          rerenderScene(),
          (cachedLightPixels = captureFramePixels(canvasWidth, canvasHeight))),
          showLightCacheFor(lightCache, previewItemKey),
          rerenderScene()
        const framePixels = captureFramePixels(canvasWidth, canvasHeight),
          lightDeltaPixels = buildLightDeltaPixels(cachedLightPixels.data, framePixels.data)
        lightDeltaPainter.putImageData(new ImageData(lightDeltaPixels, canvasWidth, canvasHeight), 0, 0)
      }
      compositePainter.drawImage(lightDeltaCanvas, 0, 0)
      let lightLayerCanvas = lightLayerCanvasByKey.get(previewGroupKey)
      if (
        (lightLayerCanvas ||
          ((lightLayerCanvas = document.createElement('canvas')),
          (lightLayerCanvas.width = canvasWidth),
          (lightLayerCanvas.height = canvasHeight),
          (lightLayerCanvas.userData = {
            enabled: previewGroup?.enabled !== false,
          }),
          lightLayerCanvasByKey.set(previewGroupKey, lightLayerCanvas)),
        lightLayerCanvas.getContext('2d')?.drawImage(lightDeltaCanvas, 0, 0),
        await ensureRenderReady(),
        modelRevision !== appCtx.modelRevisionCounter ||
          appCtx.pendingRuntimeSettings ||
          appCtx.isRenderSuppressed ||
          appCtx.isWindowHidden ||
          !areLightsEnabled())
      )
        break
    }
    if (modelRevision === appCtx.modelRevisionCounter && !appCtx.pendingRuntimeSettings && areLightsEnabled()) {
      appCtx.lightGroupCacheByFloor = lightLayerCanvasByKey
      for (const [lightLayerKey, lightLayerTarget] of lightLayerCanvasByKey)
        appCtx.lightGainByFloor.set(lightLayerKey, lightLayerTarget.userData?.enabled === false ? 0 : 1)
      ;(appCtx.isCacheReady = true),
        (appCtx.isFrameDirty = false),
        setFadeOverlay(true),
        restoreLightVisibility(),
        (isPreviewLocked = true)
    }
  } catch (previewCaptureError: any) {
    window.HomeOSLog?.error!(previewCaptureError, {
      phase: 'studio-light-cache',
    }),
      console.error(previewCaptureError),
      (appCtx.isCacheReady = !previewLightCacheCanvasElement.hidden)
  } finally {
    for (const [restoreObject, restoreVisibility] of previewVisibilityByObject)
      restoreObject.visible = restoreVisibility
    const restoredLightCache = buildLightCacheMap()
    appCtx.prewarmState
      ? appCtx.prewarmState.restore()
      : appCtx.isRenderSuppressed
        ? showCachedLights(restoredLightCache)
        : showLightCacheFor(restoredLightCache),
      rerenderScene(),
      isPreviewLocked ? requestAnimationFrame(() => restorePreviewAfterFade()) : restorePreviewAfterFade(),
      (appCtx.orbitControls.enabled = enabled),
      (appCtx.isCapturingLights = false),
      requestStudioRender(),
      appCtx.isFrameDirty && areLightsEnabled() && !appCtx.pendingRuntimeSettings && scheduleStudioRender()
  }
}

/** 灯光注入版 shader 的编译兜底。`checkShaderErrors` 只在首帧附近需要（程序首次使用时会同步读一次 program log），舞台原本为了省这点开销关掉了它，所以这里临时打开，等分层路径就绪或看门狗超时后还原。 */

/** 只声明本模块真正用到的 GL 查询接口。 */
type GlLike = {
  getShaderSource?: (shader: unknown) => string | null
  getProgramInfoLog?: (program: unknown) => string | null
  getShaderInfoLog?: (shader: unknown) => string | null
}

/** 从 shader 诊断里抠出出错行号。 */
function shaderErrorLines(shaderInfoLog: string) {
  const errorLines = new Set<number>()
  for (const logMatch of shaderInfoLog.matchAll(/ERROR:\s*\d+:(\d+)/g)) errorLines.add(Number(logMatch[1]))
  return [...errorLines].sort((leftLine, rightLine) => leftLine - rightLine)
}

/** 按出错行号截取源码上下文（最多 3 处、每处 ±3 行），避免把整份 shader 打进日志。 */
function excerptShaderAroundErrors(shaderSource: string, shaderInfoLog: string) {
  const errorLines = shaderErrorLines(shaderInfoLog)
  if (!shaderSource || !errorLines.length) return ''
  const shaderSourceLines = shaderSource.split('\n'),
    excerptLines: string[] = []
  for (const errorLine of errorLines.slice(0, 3)) {
    const excerptStart = Math.max(0, errorLine - 4),
      excerptEnd = Math.min(shaderSourceLines.length, errorLine + 3)
    excerptLines.push(`--- 第 ${errorLine} 行 ---`)
    for (let sourceLineIndex = excerptStart; sourceLineIndex < excerptEnd; sourceLineIndex += 1)
      excerptLines.push(`${sourceLineIndex + 1}: ${shaderSourceLines[sourceLineIndex]}`)
  }
  return excerptLines.join('\n')
}

/** 组装「哪一支 shader、哪一行、那一行长什么样」，同时写进 dataset 供现场核对。 */
function describeShaderFailure(gl: GlLike, vertexShader: unknown, fragmentShader: unknown) {
  const vertexInfoLog = gl?.getShaderInfoLog?.(vertexShader) || '',
    fragmentInfoLog = gl?.getShaderInfoLog?.(fragmentShader) || '',
    failedStage = fragmentInfoLog.trim() ? 'fragment' : vertexInfoLog.trim() ? 'vertex' : 'unknown',
    failedSource = gl?.getShaderSource?.(failedStage === 'vertex' ? vertexShader : fragmentShader) || '',
    failedInfoLog = failedStage === 'vertex' ? vertexInfoLog : fragmentInfoLog,
    excerpt = excerptShaderAroundErrors(failedSource, failedInfoLog)
  return {
    failedStage,
    detail: [failedInfoLog.trim(), excerpt].filter(Boolean).join('\n').slice(0, 4000),
  }
}

type ShaderErrorReporter = (gl: GlLike, program: unknown, vertexShader: unknown, fragmentShader: unknown) => void

type ShaderDebugLike = {
  checkShaderErrors: boolean
  onShaderError: ShaderErrorReporter | null
}

/** 兜底逻辑需要的运行期上下文（只取用得到的字段）。 */
type FailsafeAppCtx = {
  threeRenderer?: {
    debug?: ShaderDebugLike
    domElement: { dataset: Record<string, string | undefined> }
  }
  sceneRootNode?: unknown
  lightPrecompileController?: {
    setEnabled: (enabled: boolean) => void
    prepareRoot: (root: unknown) => void
    isPending: () => boolean
    isBuilding: () => boolean
    activeCount: () => number
  }
}

/** 只出现在我们注入的 chunk 里；命中说明失败的确实是补丁过的材质。 */
const LIGHTING_PATCH_MARKERS = [
  'HB_FLOOR_LIGHTS',
  'UserFloorLights',
  'USE_USER_SPOT_SHADOW_ATLAS',
  'getUserSpotAtlasShadow',
  'userFloorDirectionalShadow',
]

export interface LightingShaderFailsafe {
  /** 卸载：撤销 handler、还原 `checkShaderErrors`。 */
  dispose: () => void
  /** 首轮编译结束后调用，把 `checkShaderErrors` 还原成各模式原本的取值。 */
  restoreChecks: () => void
}

export function installLightingShaderFailsafe({
  appCtx,
  setupSceneShadows,
  scheduleStudioRender,
}: {
  appCtx: FailsafeAppCtx
  setupSceneShadows: (root: unknown, options?: { rebuildAtlas?: boolean }) => number
  scheduleStudioRender: () => void
}): LightingShaderFailsafe {
  const shaderRenderer = appCtx.threeRenderer
  if (!shaderRenderer?.debug) return { dispose: () => {}, restoreChecks: () => {} }
  // 闭包里用独立常量，避免可选链收窄在嵌套函数中失效。
  const shaderDebug: ShaderDebugLike = shaderRenderer.debug
  const previousCheckShaderErrors = shaderDebug.checkShaderErrors,
    previousOnShaderError = shaderDebug.onShaderError
  shaderDebug.checkShaderErrors = true
  let hasFallenBack = false,
    isShaderFailsafeActive = true
  const shaderFailsafeWatchdog = window.setTimeout(restoreShaderChecks, 10000)

  function restoreShaderChecks() {
    if (!isShaderFailsafeActive) return
    ;(isShaderFailsafeActive = false),
      window.clearTimeout(shaderFailsafeWatchdog),
      (shaderDebug.checkShaderErrors = previousCheckShaderErrors)
  }

  shaderDebug.onShaderError = (gl: GlLike, program: unknown, vertexShader: unknown, fragmentShader: unknown) => {
    let shaderSource = ''
    try {
      shaderSource = `${gl?.getShaderSource?.(vertexShader) || ''}\n${gl?.getShaderSource?.(fragmentShader) || ''}`
    } catch {
      /* 上下文丢失时 getShaderSource 会抛：当作「不是我们的补丁」，原始诊断照常输出 */
    }
    if (!LIGHTING_PATCH_MARKERS.some((marker) => shaderSource.includes(marker))) {
      // 与灯光无关的编译失败：保持 three 的诊断信息，不能被兜底逻辑静默掉。
      reportUnrelatedShaderError(previousOnShaderError, gl, program, vertexShader, fragmentShader)
      return
    }
    // 同一批材质会连着失败多次（每套 program 一次），只处理第一次。
    if (hasFallenBack) return
    hasFallenBack = true
    restoreShaderChecks()
    fallBackToNativeLights(appCtx, setupSceneShadows, scheduleStudioRender, shaderRenderer)
    const programLog = gl?.getProgramInfoLog?.(program) || '',
      shaderFailure = describeShaderFailure(gl, vertexShader, fragmentShader),
      failureMessage = `分层灯光着色器编译失败，已退回原生逐灯：${programLog.trim().slice(0, 200)}${
        shaderFailure.detail ? `\n[${shaderFailure.failedStage}]\n${shaderFailure.detail}` : ''
      }`
    // 现场核对入口：整段失败原因（含出错行源码）留在 dataset 上，控制台被刷掉也能查。
    document.documentElement.dataset.lightingShaderError = failureMessage.slice(0, 8000)
    console.error(`[studio-lighting] ${failureMessage}`),
      window.HomeOSLog?.error?.(failureMessage, {
        phase: 'studio-lighting-shader',
        code: 'STUDIO_LIGHTING_SHADER_FAILED',
      })!
  }

  return {
    restoreChecks: restoreShaderChecks,
    dispose() {
      window.clearTimeout(shaderFailsafeWatchdog), restoreShaderChecks()
      // 只还原成「注册前的值」：three 默认是 null，置回 undefined 会让它走不到默认报错分支。
      shaderDebug.onShaderError = previousOnShaderError ?? null
    },
  }
}

function reportUnrelatedShaderError(
  previousOnShaderError: ShaderErrorReporter | null,
  gl: GlLike,
  program: unknown,
  vertexShader: unknown,
  fragmentShader: unknown,
) {
  if (typeof previousOnShaderError === 'function') {
    previousOnShaderError(gl, program, vertexShader, fragmentShader)
    return
  }
  console.error(
    `[studio-lighting] WebGL 程序链接失败：${gl?.getProgramInfoLog?.(program) || '(无 program log)'}`,
    gl?.getShaderInfoLog?.(vertexShader),
    gl?.getShaderInfoLog?.(fragmentShader),
  )
}

function fallBackToNativeLights(
  appCtx: FailsafeAppCtx,
  setupSceneShadows: (root: unknown, options?: { rebuildAtlas?: boolean }) => number,
  scheduleStudioRender: () => void,
  shaderRenderer: NonNullable<FailsafeAppCtx['threeRenderer']>,
) {
  const fallbackRoot = appCtx.sceneRootNode
  try {
    // 顺序要紧：先把分层关掉（还原 layers.mask + defines 重编），再交给原生阴影重排。
    appCtx.lightPrecompileController?.setEnabled(false),
      appCtx.lightPrecompileController?.prepareRoot(fallbackRoot),
      setupSceneShadows(fallbackRoot, {
        rebuildAtlas: false,
      }),
      (shaderRenderer.domElement.dataset.lightingFallback = 'shader-compile'),
      (document.documentElement.dataset.lightingFallback = 'shader-compile'),
      scheduleStudioRender()
  } catch (lightingFallbackError) {
    console.error(lightingFallbackError)
  }
}

/** 分层灯光/图集已经建好（或已判定不可用）就说明补丁材质的首轮编译都跑完了，可以把为了兜底临时打开的 `checkShaderErrors` 还原。 */
export function restoreLightingShaderChecksIfReady(appCtx: FailsafeAppCtx, failsafe: LightingShaderFailsafe | null) {
  const precompile = appCtx.lightPrecompileController
  if (!precompile || precompile.isPending() || precompile.isBuilding()) return
  if (precompile.activeCount() <= 0) return
  failsafe?.restoreChecks()
}

export function planLightPrecompileBatches(runtime: StudioAppRuntime) {
  if (!runtime.appCtx.sceneRootNode) return []
  const visibleLights: any = [],
    lightsByGroupId = new Map()
  runtime.appCtx.sceneRootNode.traverse((sceneLight: any) => {
    if (
      !sceneLight.isLight ||
      !sceneLight.userData?.lightItemId ||
      (!runtime.isEmbeddedStage && finite(sceneLight.userData.lightOnIntensity, 0) <= 0)
    )
      return
    sceneLight.visible !== false && visibleLights.push(sceneLight)
    const planLightPrecompileBatchesLightGroupId = String(sceneLight.userData.lightGroupId || '')
    planLightPrecompileBatchesLightGroupId &&
      (lightsByGroupId.has(planLightPrecompileBatchesLightGroupId) ||
        lightsByGroupId.set(planLightPrecompileBatchesLightGroupId, []),
      lightsByGroupId.get(planLightPrecompileBatchesLightGroupId).push(sceneLight))
  })
  const flat = [...lightsByGroupId.values()].flat(),
    processedSignatureSet = new Set(),
    lightBatches: any = [],
    currentLightSignature = lightSignatureOf(visibleLights),
    lightCacheKey = runtime.appCtx.sceneRootNode.uuid + ':' + runtime.appCtx.externalPrecompilePassCount
  runtime.appCtx.currentPrecompileSignature !== lightCacheKey &&
    ((runtime.appCtx.currentPrecompileSignature = lightCacheKey), runtime.precompiledMaterialKeySet.clear())
  const addLightBatch = (planLightPrecompileBatchesLightEntries: any, lightChanges: any, isForcedBatch = false) => {
    const batchLightSignature = lightSignatureOf(planLightPrecompileBatchesLightEntries)
    processedSignatureSet.has(batchLightSignature) ||
      (processedSignatureSet.add(batchLightSignature),
      !runtime.precompiledMaterialKeySet.has(batchLightSignature) &&
        ((!isForcedBatch &&
          batchLightSignature !== currentLightSignature &&
          runtime.precompiledMaterialKeySet.size + lightBatches.length >= runtime.maxPrecompileBatchSize) ||
          lightBatches.push({
            signature: batchLightSignature,
            lights: lightChanges
              .filter((batchLightEntry: any) => batchLightEntry.visible)
              .map((lightChangeRecord: any) => lightChangeRecord.light),
            changes: lightChanges,
          })))
  }
  addLightBatch(visibleLights, [], true),
    addLightBatch(
      [],
      flat.map((groupLightEntry) => ({
        light: groupLightEntry,
        visible: false,
      })),
      true,
    )
  for (const groupLights of lightsByGroupId.values()) {
    const hiddenLights = groupLights.filter((hiddenLightEntry: any) => hiddenLightEntry.visible === false)
    hiddenLights.length &&
      addLightBatch(
        [...visibleLights, ...hiddenLights],
        hiddenLights.map((revealLightChange: any) => ({
          light: revealLightChange,
          visible: true,
        })),
      )
    const visibleGroupLights = groupLights.filter((visibleGroupLight: any) => visibleGroupLight.visible !== false)
    visibleGroupLights.length &&
      addLightBatch(
        visibleLights.filter((retainedLight: any) => !visibleGroupLights.includes(retainedLight)),
        visibleGroupLights.map((hideLightChange: any) => ({
          light: hideLightChange,
          visible: false,
        })),
      )
  }
  return (
    runtime.isEmbeddedStage &&
      addLightBatch(
        flat,
        flat.map((flatLightEntry) => ({
          light: flatLightEntry,
          visible: true,
        })),
        true,
      ),
    lightBatches
  )
}

export function shouldSuspendSceneWork(runtime: StudioAppRuntime) {
  return (
    runtime.appCtx.isPageHidden ||
    runtime.appCtx.isDisposed ||
    document.hidden ||
    (runtime.isEmbeddedStage && (!runtime.appCtx.isHighDetailQuality || runtime.renderCacheWriter?.closed))
  )
}

export function shouldDeferSceneWork(runtime: StudioAppRuntime) {
  return (
    runtime.appCtx.pendingRuntimeSettings ||
    runtime.appCtx.isRenderSuppressed ||
    runtime.appCtx.isWindowHidden ||
    runtime.appCtx.isCapturingLights ||
    runtime.appCtx.isRendererUnavailable ||
    (runtime.isEmbeddedStage && (runtime.appCtx.isPrewarming || runtime.appCtx.prewarmState)) ||
    (!runtime.isEmbeddedStage && runtime.areLightsEnabled())
  )
}

export function scheduleLightPrecompile(runtime: StudioAppRuntime, delayMs = 360) {
  runtime.isEmbedStageMode ||
    runtime.isAutoDiagramEmbed ||
    runtime.appCtx.isPageHidden ||
    ((runtime.appCtx.isEnvironmentLoading = true),
    window.clearTimeout(runtime.appCtx.precompileDebounceId),
    !(runtime.appCtx.isLightPrecompileRunning || runtime.shouldSuspendSceneWork()) &&
      (runtime.appCtx.precompileDebounceId = window.setTimeout(async () => {
        if (((runtime.appCtx.precompileDebounceId = null), runtime.shouldSuspendSceneWork())) return
        const modelLoadSnapshot = runtime.externalModelRegistry.modelLoadState()
        if (
          !runtime.appCtx.threeRenderer ||
          !runtime.appCtx.threeScene ||
          !runtime.appCtx.threeCamera ||
          !runtime.appCtx.sceneRootNode ||
          runtime.shouldDeferSceneWork() ||
          runtime.appCtx.isExternalModelLoadDeferred ||
          runtime.appCtx.modelLoadDebounceId ||
          (modelLoadSnapshot.pending ?? modelLoadSnapshot.active + modelLoadSnapshot.queued) > 0
        ) {
          runtime.scheduleLightPrecompile(240)
          return
        }
        const precompileBatches = runtime.planLightPrecompileBatches(),
          lightSceneRoot = runtime.appCtx.sceneRootNode,
          threeScene = runtime.appCtx.threeScene,
          activeRenderer = runtime.appCtx.threeRenderer
        if (!precompileBatches.length) {
          ;(runtime.appCtx.isEnvironmentLoading = false),
            (activeRenderer.domElement.dataset.lightPrecompileState = 'ready'),
            runtime.updateExternalModelDataset()
          return
        }
        ;(runtime.appCtx.isLightPrecompileRunning = true),
          (runtime.appCtx.isEnvironmentLoading = false),
          (activeRenderer.domElement.dataset.lightPrecompileState = 'working'),
          (activeRenderer.domElement.dataset.lightPrecompilePlanCount = String(precompileBatches.length))
        const shouldAbortPrecompile = () =>
          runtime.appCtx.sceneRootNode === lightSceneRoot &&
          runtime.appCtx.threeScene === threeScene &&
          runtime.appCtx.threeRenderer === activeRenderer &&
          !runtime.appCtx.isEnvironmentLoading &&
          !runtime.shouldSuspendSceneWork() &&
          !runtime.shouldDeferSceneWork()
        let isPrecompileComplete = true
        try {
          for (const pendingLightBatch of precompileBatches) {
            if ((await runtime.waitForIdleFrame(), !shouldAbortPrecompile())) {
              ;(isPrecompileComplete = false), (runtime.appCtx.isEnvironmentLoading = true)
              break
            }
            // 灯光切换只在「每个材质批次的同步 compile 调用」期间生效，批次间等待 program 链接时恢复现场，
            // 既保留分组切灯的预编译覆盖，又不会让渲染在等待期间拿到被临时关灯的场景。
            const compilePromise = precompileShaderPrograms(
              activeRenderer,
              threeScene,
              runtime.appCtx.threeCamera,
              shouldAbortPrecompile,
              {
                withBatchScope: () => {
                  // 每批现取当前灯光值再恢复：预编译跨越多个任务，期间外部（如用户切灯）改了灯光时不能回滚成旧值。
                  const lightChangeRecords = pendingLightBatch.changes.map(
                    ({ light: pendingLightEntry, visible: nextVisibleState }: any) => ({
                      light: pendingLightEntry,
                      nextVisible: nextVisibleState,
                      visible: pendingLightEntry.visible,
                      intensity: pendingLightEntry.intensity,
                    }),
                  )
                  for (const lightChangeEntry of lightChangeRecords)
                    (lightChangeEntry.light.intensity = 0),
                      (lightChangeEntry.light.visible = lightChangeEntry.nextVisible)
                  const restoreLights = () => {
                      for (const restoreLightEntry of lightChangeRecords)
                        (restoreLightEntry.light.visible = restoreLightEntry.visible),
                          (restoreLightEntry.light.intensity = restoreLightEntry.intensity)
                    },
                    restoreShadows = () =>
                      runtime.setupSceneShadows(lightSceneRoot, {
                        rebuildAtlas: false,
                      })
                  try {
                    restoreShadows()
                  } catch (shadowSetupError) {
                    restoreLights()
                    throw shadowSetupError
                  }
                  return () => {
                    restoreLights(), restoreShadows()
                  }
                },
              },
            )
            if (!(await compilePromise) || !shouldAbortPrecompile()) {
              ;(isPrecompileComplete = false),
                (activeRenderer.domElement.dataset.lightPrecompileDeferred = 'true'),
                (runtime.appCtx.isEnvironmentLoading ||= !shouldAbortPrecompile())
              break
            }
            ;(runtime.appCtx.lightPrecompilePassCount += 1),
              runtime.precompiledMaterialKeySet.add(pendingLightBatch.signature)
          }
          isPrecompileComplete
            ? (delete activeRenderer.domElement.dataset.lightPrecompileDeferred,
              (activeRenderer.domElement.dataset.lightPrecompileState = 'ready'))
            : (activeRenderer.domElement.dataset.lightPrecompileState = 'deferred')
        } catch {
          activeRenderer.domElement.dataset.lightPrecompileState = 'fallback'
        } finally {
          ;(runtime.appCtx.isLightPrecompileRunning = false),
            runtime.updateExternalModelDataset(),
            runtime.appCtx.isEnvironmentLoading && runtime.scheduleLightPrecompile(240)
        }
      }, delayMs)))
}

export function scheduleExternalPrecompile(runtime: StudioAppRuntime, initialDelayMs = 0) {
  runtime.isEmbedStageMode ||
    ((runtime.appCtx.isRecoveryRender = true),
    window.clearTimeout(runtime.appCtx.precompileTimeoutId),
    !(runtime.appCtx.isRendererUnavailable || runtime.appCtx.isDisposed) &&
      (runtime.appCtx.precompileTimeoutId = window.setTimeout(async () => {
        if (
          ((runtime.appCtx.precompileTimeoutId = null),
          !runtime.appCtx.threeRenderer ||
            !runtime.appCtx.threeScene ||
            !runtime.appCtx.threeCamera ||
            !runtime.appCtx.sceneRootNode ||
            runtime.appCtx.pendingRuntimeSettings ||
            document.hidden ||
            runtime.appCtx.isRenderSuppressed ||
            runtime.appCtx.isWindowHidden ||
            runtime.appCtx.isCapturingLights)
        ) {
          runtime.scheduleExternalPrecompile(240)
          return
        }
        const sharedMaterials = runtime.collectSharedMaterials()
        if (!sharedMaterials.length) {
          ;(runtime.appCtx.isRecoveryRender = false),
            runtime.updateExternalModelDataset(),
            runtime.scheduleLightPrecompile()
          return
        }
        const activeRenderer = runtime.appCtx.threeRenderer,
          activeScene = runtime.appCtx.threeScene,
          activeCamera = runtime.appCtx.threeCamera,
          activeSceneRoot = runtime.appCtx.sceneRootNode
        ;(runtime.appCtx.isRendererUnavailable = true),
          (runtime.appCtx.isRecoveryRender = false),
          (activeRenderer.domElement.dataset.externalPrecompileState = 'working')
        let isPrecompileComplete = false
        try {
          runtime.setupSceneShadows(activeSceneRoot, {
            rebuildAtlas: false,
          })
          // 只编译外部模型共享材质，并按批提交；不再整场景 compile 一遍 —— 整场景一次性 link 是首屏 GPU 阻塞的主要来源。
          isPrecompileComplete = await precompileShaderPrograms(
            activeRenderer,
            activeScene,
            activeCamera,
            () =>
              !runtime.appCtx.isDisposed &&
              runtime.appCtx.threeRenderer === activeRenderer &&
              runtime.appCtx.threeScene === activeScene &&
              runtime.appCtx.sceneRootNode === activeSceneRoot,
            { materials: new Set(sharedMaterials), pollInterval: 16 },
          )
          if (isPrecompileComplete) {
            sharedMaterials.forEach((materialToCache: any) =>
              runtime.disposedMaterialSet.add(materialToCache as object),
            )
            runtime.appCtx.externalPrecompilePassCount += 1
            activeRenderer.domElement.dataset.externalPrecompileState = 'ready'
          } else activeRenderer.domElement.dataset.externalPrecompileState = 'deferred'
        } catch (precompileError) {
          // 静默回退会让「模型发黑/首帧卡顿」无从排查：上游这里会向 HABridge 报一条 warning。
          activeRenderer.domElement.dataset.externalPrecompileState = 'fallback'
          console.warn('外部模型预编译失败，已回退到逐帧编译。', precompileError)
        } finally {
          ;(runtime.appCtx.isRendererUnavailable = false), runtime.updateExternalModelDataset()
          if (
            !runtime.appCtx.isDisposed &&
            runtime.appCtx.threeRenderer === activeRenderer &&
            (runtime.appCtx.sceneRootNode !== activeSceneRoot ||
              (isPrecompileComplete && runtime.collectSharedMaterials().length > 0))
          )
            runtime.scheduleExternalPrecompile(120)
          else if (!runtime.appCtx.isDisposed) runtime.scheduleLightPrecompile()
        }
      }, initialDelayMs)))
}

/** 灯带的发光本体与朝向箭头：户型总览里不画；选中且「显示光源」开着才显示。 */
export function addStripLightPreview(runtime: StudioAppRuntime, stripPreviewParent: any, stripLightItem: any) {
  if (stripLightItem.type !== 'striplight') return
  // 否则墙面上会挂一条黑灰细条。
  const showSource =
    stripLightItem.lightSourceVisible !== false &&
    !runtime.appCtx.pendingRuntimeSettings &&
    !!runtime.createSelectionRef('item', stripLightItem.id)
  addStripFixture(stripPreviewParent, stripLightItem, {
    colorHex: lightEffectColorHex(stripLightItem.lightTemperature, stripLightItem.lightColorRgb),
    showFixture: showSource,
    showArrow: showSource,
    configurePreview: (mesh) => runtime.configureLightSourcePreview(mesh),
  })
}

export function applyAccentEmissive(runtime: StudioAppRuntime, accentRoot: any, isAccentActive: any) {
  if (!isAccentActive) return
  const backgroundSettingsSnapshot = runtime.backgroundSettings()
  accentRoot.traverse((accentObject: any) => {
    const accentMaterials = Array.isArray(accentObject.material)
      ? accentObject.material
      : accentObject.material
        ? [accentObject.material]
        : []
    for (const accentMaterial of accentMaterials)
      accentMaterial?.isMeshStandardMaterial &&
        ((accentMaterial.emissive = new THREE.Color(backgroundSettingsSnapshot.accent)),
        (accentMaterial.emissiveIntensity = 0.32))
  })
}

/** 由铭牌颜色派生底线 / 描边的半透明色，保证描边永远跟字色同源。 */
export function planLabelAccentColor(_runtime: StudioAppRuntime, candidateColor: any, alpha = planLabelAccentAlpha) {
  const labelColorHex = normalizePlanLabelColor(candidateColor)
  return (
    'rgba(' +
    Number.parseInt(labelColorHex.slice(1, 3), 16) +
    ', ' +
    Number.parseInt(labelColorHex.slice(3, 5), 16) +
    ', ' +
    Number.parseInt(labelColorHex.slice(5, 7), 16) +
    ', ' +
    alpha +
    ')'
  )
}

export function createPlanLabel(runtime: StudioAppRuntime, labelSpec: any) {
  const labelCanvas = document.createElement('canvas')
  ;(labelCanvas.width = 2048), (labelCanvas.height = 640)
  const labelCanvasPainter = labelCanvas.getContext('2d'),
    labelColors = planLabelThemeColors(labelSpec.labelColor, runtime.backgroundSettings()),
    labelPaintColor = labelColors.text
  labelCanvasPainter!.clearRect(0, 0, labelCanvas.width, labelCanvas.height),
    (labelCanvasPainter!.fillStyle = labelPaintColor),
    (labelCanvasPainter!.textAlign = 'left'),
    (labelCanvasPainter!.textBaseline = 'middle')
  const labelTitleText = normalizeLabelText(labelSpec.title, '家庭总览', 24),
    labelSubtitleText = normalizeLabelText(labelSpec.subtitle, 'HOME PLAN', 36),
    labelTitleX = 115,
    labelTitleFontSize = 184
  ;(labelCanvasPainter!.font = dashboardCanvasFont('700 ' + labelTitleFontSize + 'px', 'sans-serif')),
    drawTrackedText(
      labelCanvasPainter,
      labelTitleText,
      labelTitleX,
      130,
      labelTitleFontSize * clamp(finite(labelSpec.titleSpacing, 1.05), 0, 1.8),
      1340,
    )
  const labelGlyphX = 1580,
    labelGlyphY = 130,
    labelGlyphSize = 170
  ;(labelCanvasPainter!.fillStyle = labelPaintColor),
    labelCanvasPainter!.beginPath(),
    labelCanvasPainter!.moveTo(labelGlyphX, labelGlyphY - labelGlyphSize * 0.58),
    labelCanvasPainter!.lineTo(labelGlyphX + labelGlyphSize * 0.56, labelGlyphY - labelGlyphSize * 0.02),
    labelCanvasPainter!.lineTo(labelGlyphX + labelGlyphSize * 0.38, labelGlyphY - labelGlyphSize * 0.02),
    labelCanvasPainter!.lineTo(labelGlyphX + labelGlyphSize * 0.38, labelGlyphY + labelGlyphSize * 0.5),
    labelCanvasPainter!.lineTo(labelGlyphX - labelGlyphSize * 0.38, labelGlyphY + labelGlyphSize * 0.5),
    labelCanvasPainter!.lineTo(labelGlyphX - labelGlyphSize * 0.38, labelGlyphY - labelGlyphSize * 0.02),
    labelCanvasPainter!.lineTo(labelGlyphX - labelGlyphSize * 0.56, labelGlyphY - labelGlyphSize * 0.02),
    labelCanvasPainter!.closePath(),
    labelCanvasPainter!.fill(),
    labelCanvasPainter!.save(),
    (labelCanvasPainter!.globalCompositeOperation = 'destination-out'),
    labelCanvasPainter!.fillRect(
      labelGlyphX - labelGlyphSize * 0.09,
      labelGlyphY + labelGlyphSize * 0.2,
      labelGlyphSize * 0.18,
      labelGlyphSize * 0.3,
    ),
    labelCanvasPainter!.restore(),
    (labelCanvasPainter!.fillStyle = labelPaintColor),
    (labelCanvasPainter!.textAlign = 'left')
  const labelSubtitleFontSize = 310
  ;(labelCanvasPainter!.font = dashboardCanvasFont(
    '400 ' + labelSubtitleFontSize + 'px',
    '"Arial Narrow", Arial, sans-serif',
  )),
    drawTrackedText(
      labelCanvasPainter,
      labelSubtitleText,
      72,
      410,
      labelSubtitleFontSize * clamp(finite(labelSpec.subtitleSpacing, 0.08), 0, 0.6),
      1880,
    )
  const labelLineStartX = 74,
    labelLineEndX = labelLineStartX + 1880 * clamp(finite(labelSpec.lineLength, 0.86), 0.3, 1)
  ;(labelCanvasPainter!.strokeStyle = labelColors.line || runtime.planLabelAccentColor(labelPaintColor)),
    (labelCanvasPainter!.lineWidth = 16),
    labelCanvasPainter!.beginPath(),
    labelCanvasPainter!.moveTo(labelLineStartX, 590),
    labelCanvasPainter!.lineTo(labelLineEndX, 590),
    labelCanvasPainter!.moveTo(labelLineStartX, 566),
    labelCanvasPainter!.lineTo(labelLineStartX, 614),
    labelCanvasPainter!.moveTo(labelLineEndX, 566),
    labelCanvasPainter!.lineTo(labelLineEndX, 614),
    labelCanvasPainter!.stroke()
  const labelTexture = new THREE.CanvasTexture(labelCanvas)
  applyTextureQuality(labelTexture, runtime.appCtx.threeRenderer, THREE.SRGBColorSpace)
  labelTexture.needsUpdate = true
  const labelPlaneMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(labelSpec.width, labelSpec.depth),
    new THREE.MeshBasicMaterial({
      map: labelTexture,
      transparent: true,
      alphaTest: 0.02,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
      forceSinglePass: runtime.isEmbeddedStage,
    }),
  )
  return (
    (labelPlaneMesh.rotation.x = -Math.PI / 2),
    (labelPlaneMesh.position.y = 0.008),
    (labelPlaneMesh.castShadow = false),
    (labelPlaneMesh.receiveShadow = false),
    (labelPlaneMesh.renderOrder = 8),
    labelPlaneMesh
  )
}

export function collectLightSourceSpecs(runtime: StudioAppRuntime) {
  const lightItems = runtime.appCtx.studioState.items
    // `Fr`：灯源清单只收 `En(item)` 的灯。隐藏的灯不建对象，也就不该占「投射阴影的灯」名额 —— 否则隐藏几盏之后真实灯具的阴影会被挤掉。
    .filter((lightSourceItem) => !isPlacedItemHidden(runtime.appCtx, lightSourceItem.id))
  return new Set(
    selectShadowCastingLightIds(
      lightItems.map((lightSourceItem) => ({
        id: lightSourceItem.id,
        groupId: lightSourceItem.lightGroupId,
        type: lightSourceItem.type,
        brightness: finite(
          lightSourceItem.lightBrightness,
          (lightPresetCatalog as any)[lightSourceItem.type]?.brightness || 0,
        ),
        enabled: lampItemTypeSet.has(lightSourceItem.type) && runtime.isLampEnabled(lightSourceItem),
      })),
      maxTextureUnitLimit,
    ),
  )
}

/** 内嵌自动导图里「保存光照」的**定向下发**（`saveAutoDiagramLighting`）。为什么不能复用整份自动保存：iframe 打开期间父页面可能改过户型。 */

/** 草稿响应里本模块真正用到的字段（其余原样透传，不在这里建模）。 */
interface StudioDraftResponse {
  revision?: number
  scene?: {
    baseLightingByTheme?: Record<string, Record<string, unknown>>
    [key: string]: unknown
  }
  [key: string]: unknown
}

/** 提交函数形状：与宿主注入的 `fetchStudioApi(path, options)` 一致。 */
export type StudioApiFetch = (path: string, options?: Record<string, unknown>) => Promise<StudioDraftResponse>

/** 两份光照是否逐键相同（键集合也要一致，少一个键不等于「没变」）。 */
function sameBaseLighting(left: unknown, right: unknown): boolean {
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord)
  if (leftKeys.length !== Object.keys(rightRecord).length) return false
  return leftKeys.every((key) => leftRecord[key] === rightRecord[key])
}

/** 只把当前主题的基础光照写回草稿。返回服务器响应（未改动时返回读到的草稿）；中途被取消（`signal` 中止 / `isCurrent` 变 false）返回 `null`，调用方据此不提示成功。 */
async function saveAutoDiagramLighting(
  fetchStudioApi: StudioApiFetch,
  theme: string,
  lighting: Record<string, unknown>,
  options: { signal?: AbortSignal; isCurrent?: () => boolean } = {},
): Promise<StudioDraftResponse | null> {
  const isCancelled = () => options.signal?.aborted === true || options.isCurrent?.() === false
  const draft = await fetchStudioApi('/studio3d', options.signal ? { signal: options.signal } : {})
  if (isCancelled()) return null
  const byTheme = draft?.scene?.baseLightingByTheme
  if (sameBaseLighting(byTheme?.[theme], lighting)) return draft
  const scene = structuredClone(draft?.scene)
  if (!scene || typeof scene !== 'object') throw new Error('无法读取服务器户型，请稍后重试。')
  scene.baseLightingByTheme = { ...byTheme, [theme]: structuredClone(lighting) }
  const saved = await fetchStudioApi('/studio3d', {
    method: 'PUT',
    ...(options.signal ? { signal: options.signal } : {}),
    body: JSON.stringify({ revision: draft.revision, scene }),
  })
  if (isCancelled()) return null
  return saved
}

/** 宿主提供的「保存完当前主题光照」所需的薄上下文。 */
export interface EmbeddedBaseLightingTarget {
  fetchStudioApi: StudioApiFetch
  /** 当前场景风格（`appCtx.sceneStyle`）。 */
  sceneStyle: unknown
  /** 内存文档；保存成功后就地更新它，避免父页面同步前用户看到旧值。 */
  project?: {
    baseLightingByTheme?: Record<string, Record<string, unknown>>
    baseLighting?: Record<string, unknown>
  } | null
  /** 服务器 revision 已前进：调用方负责推进本地版本（否则下一次自动保存会 409）。 */
  advanceRevision?: (revision: number) => void
  /** 成功：父页面据此关闭光照面板。 */
  onSaved: () => void
  /** 失败：文案要可执行；调用方**不能**当作成功。 */
  onError: (message: string) => void
}

/** 内嵌自动导图「保存光照」的完整落地：定向下发 → 推进 revision → 就地更新内存 → 回报。与 `confirmLightingDialog`（编辑器内保存）的差别只有两点：不发整场景 PUT、不标记文档脏 —— iframe 里没有「整份文档」的所有权，父页面才是。 */
export async function saveEmbeddedBaseLighting(
  target: EmbeddedBaseLightingTarget,
  theme: string,
  lighting: Record<string, unknown>,
): Promise<void> {
  try {
    const saved = await saveAutoDiagramLighting(target.fetchStudioApi, theme, lighting)
    if (!saved) return
    const savedRevision = Number(saved.revision)
    if (Number.isFinite(savedRevision)) target.advanceRevision?.(savedRevision)
    if (target.project) {
      target.project.baseLightingByTheme = { ...(target.project.baseLightingByTheme || {}), [theme]: { ...lighting } }
      if (theme === 'default') target.project.baseLighting = { ...lighting }
    }
    target.onSaved()
  } catch (error) {
    target.onError(error instanceof Error ? error.message : '光照保存失败，请重试。')
  }
}
