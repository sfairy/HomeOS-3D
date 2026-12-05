import { StudioAppRuntime } from './app-runtime/contract'
import type { BackgroundViewSettings } from './app-runtime/contract'
import {
  backgroundFailure as backgroundFailure2,
  loadImportedImage as loadImportedImage2,
  prepareBackground as prepareBackground2,
} from './plan/background-import'
import type { BackgroundImportDiagnostics } from './plan/background-import'
import {
  WARM_WOOD_STYLE as WARM_WOOD_STYLE2,
  decorateWarmFloor as decorateWarmFloor2,
} from './scene/studio-scene-style'
import { NATURAL_WOOD_STYLE } from './scene/natural-wood-style'
import { withRequestTimeout as withRequestTimeout2 } from '@/studio/shared/util/request-timeout'
import { defaultViewSettings } from './scene/payload/view-settings'
import { syncControlValue as syncControlValue2 } from './ui/controls'
import {
  DEFAULT_BASE_LIGHTING as DEFAULT_BASE_LIGHTING2,
  finite as finite2,
  isCourtyardDrawing as isCourtyardDrawing2,
  normalizeBaseLighting as normalizeBaseLighting2,
} from './loaders/normalization'
import { refreshStepChecklist } from './ui/onboarding'
import * as ns from '/static/vendor/three/0.187.0/three.module.min.js'
import * as ns2 from '/static/vendor/three/0.187.0/three.module.min.js'
import { RoundedBoxGeometry as RoundedBoxGeometry2 } from '/static/vendor/three/0.187.0/RoundedBoxGeometry.js'
import {
  axisLockedPoint as axisLockedPoint2,
  clamp as clamp2,
  distance as distance2,
  polygonArea as polygonArea2,
  snapPoint as snapPoint2,
  subtractPolygonLoops as subtractPolygonLoops2,
} from './plan/geometry'
import { UpdateCameraViewOptions } from './app-types'
import type { ArchitectureMeshOptions, PlanEditPreviewFlags, SceneRebuildOptions } from './app-types'
import { collectChildMeshes } from './items/batching'
import { buildMaterialSignature, collectSharedMeshRecords } from './items/batching'
import {
  addArchitectureMesh as addArchitectureMeshCore,
  addWindowFrames as addWindowFramesCore,
} from './scene/box-mesh'
import { buildItemModel as buildItemModelCore } from './items/item-model'
import { drawCourtyardArea as drawCourtyardAreaCore, drawDoor as drawDoorCore } from './plan/item-drawing'
import {
  buildInteriorScene as buildInteriorSceneCore,
  buildShapesWithHoles as buildShapesWithHolesCore,
  createOutlinePath as createOutlinePathCore,
  createSceneWallSideMaterial as createWallSideMaterialCore,
  createWallTopMaterial as createWallTopMaterialCore,
  expandPolygonOutward as expandPolygonOutwardCore,
} from './scene/walls'
import { wallUnionFallbackCount } from './plan/wall-segments'
import { mergeStaticItemMeshesCore } from './items/batching'
import { BATCH_FALLBACK, reportDegradation, reportDegradationRecovered } from '../shared/degradation'
import { compactStaticDeviceParts as compactStaticDeviceParts2 } from './items/batching'
import { isCourtyardPlanItem as isCourtyardPlanItem2 } from './plan/courtyard-palette'
import {
  courtyardBoundaryPoints as courtyardBoundaryPoints2,
  courtyardFootprintLoops as courtyardFootprintLoops2,
  outerPerimeterLine as outerPerimeterLine2,
  sceneContentBounds as sceneContentBounds2,
  sceneModelOrigin as sceneModelOrigin2,
} from './plan/courtyard-geometry'
import { applyShadowReceiverTrial as applyShadowReceiverTrial2 } from './shadow-receiver-trial'
import { buildStaticMaterialKey } from './materials/static-material-key'
import { compactRuntimeFurniture as compactRuntimeFurniture2 } from './items/runtime-furniture'
import { cacheObjectTransforms as cacheObjectTransforms2 } from '@/studio/bridge/scene/scene-matrices'
import { mergeGeometries as mergeGeometries2 } from '/static/vendor/three/0.187.0/BufferGeometryUtils.js'
import { lampItemTypeSet, tvMountStyleSet } from './items/item-catalog'
import { isPlacedItemHidden, placedVisibilityKey, placedVisibilityKeyFor } from './items/placement/placed-item-state'
import { applyItemOrientation, buildFloorEdgeOutline, createGroundGrid } from './scene-geometry'
import { applyItemTiltPivot } from './items/item-pose'
import { isWarmSceneStyle } from '@/studio/shared/scene-styles'
import { MATERIAL_STYLE_AUTO, materialStylePaletteColors, normalizeMaterialStyle } from './materials/material'
import { userDecorationModelDefinition } from './loaders/external-models/user-decoration-models'
import {
  RENDER_CACHE_VERSION as RENDER_CACHE_VERSION2,
  cacheSceneDescriptor as cacheSceneDescriptor2,
  sha256 as sha2562,
  stableCacheJSON as stableCacheJSON2,
} from '@/studio/bridge/scene/render-cache'
import { ALL_ITEM_MODELS as ALL_ITEM_MODELS2 } from './loaders/studio-external-models'
import { normalizePillarShape as normalizePillarShape2 } from './items/item-posture'
import { STORAGE_SECTION_TYPES, storageSectionModelType } from './items/storage-sections'
import { minPointDistance, normalizeMaterialSurfaceOverrides } from './scene/payload/studio-scene-payload'
import { createFloorRecord, normalizeStudioDocument } from './scene/payload/document-payload'
import { validGeometryLoops as validGeometryLoops2 } from './cache'
import { floorOpeningPolygon as floorOpeningPolygon2, resolveFloorRegionPlates } from './plan/floor-finish'
import { createFloorBuildContext, createFloorSlabAssembler, floorSlabGeometry } from './plan/floor-slab'
import type { FloorRenderRecord } from './plan/floor-finish'
import { mergeWallBands as mergeWallBands2 } from './materials/wall'
import { tagMaterialThemeSlot } from './materials/material-theme-batches'
import { applyMaterialThemeToTree } from './materials/material-theme-batches'
import { materialThemeController } from './materials/material-theme'
import type { StudioAppContext } from './app-context'
import { createFloorCopy, reorderFloors as reorderFloors2 } from './plan/floor-actions'
import { generateId } from './ui/naming'
import { confirmFloorDeletion } from './ui/dialogs'
import { resolveHeatingPolylines, shouldRenderHeating } from './scene/underfloor-heating'
import type { HeatingPolyline } from './scene/underfloor-heating'
import {
  precompileShaderPrograms,
  scheduleIdleShaderPrecompileFill,
  visiblePrecompileBudgetMs,
} from './scene/shader-precompile'
import { scheduleNearbyModelUpgradesAfterReady } from './persistence'

export async function loadBackgroundImage(runtime: StudioAppRuntime) {
  const backgroundLoadToken = ++runtime.appCtx.backgroundLoadRequestId
  if (((runtime.appCtx.backgroundImageSource = null), !runtime.appCtx.studioState.background?.url)) return
  const url = runtime.appCtx.studioState.background.url
  await new Promise<void>((resolveLoad) => {
    let isLoadResolved = false
    const handleLoadTimeout = () => {
        isLoadResolved || ((isLoadResolved = true), resolveLoad())
      },
      image = new Image(),
      loadTimeoutId = window.setTimeout(handleLoadTimeout, 2000)
    image.addEventListener(
      'load',
      () => {
        if (
          backgroundLoadToken !== runtime.appCtx.backgroundLoadRequestId ||
          runtime.appCtx.studioState.background?.url !== url
        ) {
          handleLoadTimeout()
          return
        }
        ;(runtime.appCtx.backgroundImageSource = image),
          window.clearTimeout(loadTimeoutId),
          isLoadResolved ? runtime.refreshStudioView() : handleLoadTimeout()
      },
      {
        once: true,
      },
    ),
      image.addEventListener(
        'error',
        () => {
          window.clearTimeout(loadTimeoutId),
            backgroundLoadToken === runtime.appCtx.backgroundLoadRequestId &&
              runtime.showToast('底图加载失败，请重新导入。', 'error'),
            handleLoadTimeout()
        },
        {
          once: true,
        },
      ),
      (image.src = url)
  })
}

export async function importBackgroundFile(runtime: StudioAppRuntime, backgroundFile: any) {
  if (!backgroundFile || runtime.importPlanButton.disabled) return
  const importOptions: BackgroundImportDiagnostics = {},
    ae8 = runtime.getActiveFloor(),
    background = runtime.appCtx.studioState.background,
    backgroundImportErrorElement = runtime.selectElement('#background-import-error')
  ;(backgroundImportErrorElement.hidden = true),
    (runtime.importPlanButton.disabled = true),
    (runtime.importPlanButton.textContent = '处理中…')
  try {
    const preparedBackground = await prepareBackground2(backgroundFile, importOptions)
    ;(importOptions.stage = '上传图片'), (runtime.importPlanButton.textContent = '上传中…')
    const uploadResponse = await withRequestTimeout2(120000, (abortSignal) =>
      runtime.fetchStudioApi('/assets/user', {
        method: 'POST',
        body: preparedBackground.file,
        signal: abortSignal,
        headers: {
          'Content-Type': preparedBackground.file.type,
          'X-File-Name': encodeURIComponent(preparedBackground.file.name),
        },
      }),
    )
    ;(importOptions.stage = '加载底图'),
      (importOptions.uploadSize = uploadResponse.width + ' × ' + uploadResponse.height),
      (runtime.importPlanButton.textContent = '加载中…')
    const importedImage = await loadImportedImage2(uploadResponse.url),
      width3 = importedImage.naturalWidth || uploadResponse.width,
      height3 = importedImage.naturalHeight || uploadResponse.height
    if (runtime.getActiveFloor() !== ae8 || runtime.appCtx.studioState.background !== background) {
      runtime.showToast('当前户型已切换或底图已改变，请重新导入。', 'warning')
      return
    }
    runtime.deselectAll(),
      (runtime.appCtx.studioState.background = {
        assetId: uploadResponse.assetId,
        url: uploadResponse.url,
        name: uploadResponse.name,
        width: width3,
        height: height3,
      })
    const ae9 = runtime.getActiveFloor()
    ae9 &&
      !ae9.originInitialized &&
      ((ae9.originX = width3 / 2), (ae9.originY = height3 / 2), (ae9.originInitialized = true)),
      (runtime.appCtx.studioState.settings.backgroundVisible = true),
      ++runtime.appCtx.backgroundLoadRequestId,
      (runtime.appCtx.backgroundImageSource = importedImage),
      runtime.resetView(),
      runtime.refreshScopeItems(),
      runtime.markDocumentDirty(),
      runtime.selectStudioTool('scale')
    const join2 = preparedBackground.adjustments.join('，')
    runtime.showToast(
      (join2 ? join2 + '。' : '') + '底图已导入，请在图上画一条已知长度的参考线。',
      join2 ? 'warning' : '',
    )
  } catch (importError: any) {
    const backgroundFailure = backgroundFailure2(importError, importOptions)
    ;(runtime.selectElement('#background-import-message').textContent = backgroundFailure.message),
      (runtime.selectElement('#background-import-details').value = backgroundFailure.details),
      (backgroundImportErrorElement.hidden = false),
      runtime.showToast(backgroundFailure.message, 'error')
  } finally {
    ;(runtime.importPlanButton.disabled = false), (runtime.importPlanButton.textContent = '导入')
  }
}

export function backgroundSettings(runtime: StudioAppRuntime): BackgroundViewSettings {
  if (runtime.appCtx.sceneStyle === 'natural-wood') {
    return {
      ...defaultViewSettings,
      ...NATURAL_WOOD_STYLE,
    }
  }
  return runtime.appCtx.sceneStyle === 'warm-wood'
    ? {
        ...defaultViewSettings,
        ...WARM_WOOD_STYLE2,
      }
    : defaultViewSettings
}

export function refreshBackground(runtime: StudioAppRuntime) {
  const planTitleText = runtime.appCtx.studioState.items.some(
    (drawingItem) => isCourtyardDrawing2(drawingItem) || drawingItem.type.startsWith('garden-'),
  )
    ? runtime.appCtx.studioState.walls.length
      ? '户型与庭院绘制'
      : '庭院绘制'
    : '户型图绘制'
  ;(runtime.projectNameElement.textContent = planTitleText),
    (document.title = planTitleText),
    runtime.syncSnapControls(),
    runtime.syncGlobalControls(),
    (runtime.toggleBackgroundButton.disabled = !runtime.appCtx.studioState.background),
    (runtime.toggleBackgroundButton.textContent = runtime.appCtx.studioState.settings.backgroundVisible
      ? '隐藏'
      : '显示'),
    (runtime.removePlanButton.disabled = !runtime.appCtx.studioState.background),
    syncControlValue2(runtime.globalWallHeightInput, runtime.appCtx.studioState.settings.wallHeight.toFixed(2)),
    syncControlValue2(runtime.globalWallThicknessInput, runtime.appCtx.studioState.settings.wallThickness.toFixed(2)),
    syncControlValue2(
      runtime.globalWallOpacityInput,
      Math.round(runtime.appCtx.studioState.settings.wallOpacity * 100),
    ),
    (runtime.toggleFloorEdgeButton.textContent =
      runtime.appCtx.studioState.settings.floorEdgeVisible === false ? '隐藏' : '显示'),
    runtime.toggleFloorEdgeButton.setAttribute(
      'aria-pressed',
      String(runtime.appCtx.studioState.settings.floorEdgeVisible !== false),
    ),
    (runtime.canvasEmptyElement.hidden = !!(
      runtime.appCtx.studioState.background ||
      runtime.appCtx.studioState.walls.length ||
      runtime.appCtx.studioState.items.length
    )),
    (runtime.sceneCountsElement.textContent =
      runtime.appCtx.studioState.walls.length +
      ' 墙 · ' +
      runtime.appCtx.studioState.windows.length +
      ' 窗 · ' +
      runtime.appCtx.studioState.doors.length +
      ' 门 · ' +
      runtime.appCtx.studioState.railings.length +
      ' 栏杆 · ' +
      runtime.appCtx.studioState.items.length +
      ' 物件'),
    runtime.syncLightGroupList(),
    runtime.applyPanelRatios(),
    runtime.applyDetailsRatio(),
    runtime.setCameraMode(runtime.getCameraMode()),
    runtime.setCameraView(runtime.getCameraView()),
    runtime.refreshPreviewSync(),
    runtime.refreshFloorControls(),
    runtime.refreshBaseLighting(),
    refreshStepChecklist(runtime.appCtx)
}

/** 刷新整个属性检查器：先跑「按选中类型逐个开关字段」的逻辑，再统一收敛一次分组。 */
export function refreshStudioUi(runtime: StudioAppRuntime, shouldClearActiveElement = false) {
  runtime.refreshStudioUiInner(shouldClearActiveElement)
  runtime.syncInspectorGroups()
  // 复制按钮跟随选择：属性和选择都在这里刷新，剪贴板可用性也搭同一趟车。
  runtime.syncStudioClipboardFacade()
}

export function disposeObjectTree(runtime: StudioAppRuntime, disposedRoot: any) {
  const geometrySet = new Set(),
    materialDisposeSet = new Set(),
    textureSet = new Set()
  disposedRoot.traverse((traversedNode: any) => {
    traversedNode.userData.architectureSharedGeometry && (runtime.shouldTrimSharedGeometry = true),
      traversedNode.shadow?.dispose?.(),
      traversedNode.geometry &&
        !geometrySet.has(traversedNode.geometry) &&
        !traversedNode.userData.effectControllerOwned &&
        !traversedNode.userData.externalModelSharedGeometry &&
        !traversedNode.userData.sofaSharedGeometry &&
        !traversedNode.userData.rugSharedGeometry &&
        !traversedNode.userData.architectureSharedGeometry &&
        (geometrySet.add(traversedNode.geometry), traversedNode.geometry.dispose?.())
    const nodeMaterials = Array.isArray(traversedNode.material)
      ? traversedNode.material
      : traversedNode.material
        ? [traversedNode.material]
        : []
    for (const nodeMaterial of nodeMaterials)
      if (!materialDisposeSet.has(nodeMaterial)) {
        if (
          (materialDisposeSet.add(nodeMaterial),
          !traversedNode.userData.effectControllerOwned &&
            !traversedNode.userData.externalModelSharedTextures &&
            !traversedNode.userData.externalModelSharedMaterial &&
            !traversedNode.userData.sofaSharedMaterial &&
            !traversedNode.userData.rugSharedMaterial &&
            !traversedNode.userData.sharedCanvasTexture &&
            !traversedNode.userData.architectureSharedMaterial)
        ) {
          for (const [materialPropertyKey, materialPropertyValue] of Object.entries(nodeMaterial) as [string, any][])
            materialPropertyKey === 'envMap' ||
              !materialPropertyValue?.isTexture ||
              materialPropertyValue.isRenderTargetTexture ||
              textureSet.has(materialPropertyValue) ||
              (textureSet.add(materialPropertyValue), materialPropertyValue.dispose())
        }
        !traversedNode.userData.effectControllerOwned &&
          !traversedNode.userData.sofaSharedMaterial &&
          !traversedNode.userData.rugSharedMaterial &&
          !traversedNode.userData.architectureSharedMaterial &&
          !traversedNode.userData.externalModelSharedMaterial &&
          !runtime.previewResources?.retire(nodeMaterial) &&
          nodeMaterial.dispose?.()
      }
  })
}

export function disposeFloorScene(runtime: StudioAppRuntime) {
  if (runtime.appCtx.sceneRootNode) {
    for (const floorChildObject of [...runtime.appCtx.sceneRootNode.children])
      runtime.appCtx.sceneRootNode.remove(floorChildObject), runtime.disposeObjectTree(floorChildObject)
  }
}

/** 墙体构件（原 studio-app 直系声明，P4 搬进 `scene/studio-walls`，此处绑定外部状态）。 */
export function createOutlinePath(runtime: StudioAppRuntime, outlineShapeConstructor: any, outlinePointList: any) {
  return createOutlinePathCore(runtime.studioWallsDeps(), outlineShapeConstructor, outlinePointList)
}

/** 墙体构件（同族，转发见 `scene/studio-walls`）。 */
export function buildShapesWithHoles(runtime: StudioAppRuntime, polygonLoopList: any) {
  return buildShapesWithHolesCore(runtime.studioWallsDeps(), polygonLoopList)
}

/** 墙体构件（同族，转发见 `scene/studio-walls`）。 */
export function createWallSideMaterial(
  runtime: StudioAppRuntime,
  wallSideColor: any,
  wallSideOpacity: any,
  wallSideOptions: any = {},
) {
  return createWallSideMaterialCore(runtime.studioWallsDeps(), wallSideColor, wallSideOpacity, wallSideOptions)
}

/** 墙体构件（同族，转发见 `scene/studio-walls`）。 */
export function createWallTopMaterial(
  runtime: StudioAppRuntime,
  wallTopBaseColor: any,
  wallTopOpacity: any,
  wallTopOptions: any = {},
) {
  return createWallTopMaterialCore(runtime.studioWallsDeps(), wallTopBaseColor, wallTopOpacity, wallTopOptions)
}

/** 墙体构件（同族，转发见 `scene/studio-walls`）。 */
export function expandPolygonOutward(runtime: StudioAppRuntime, polygonPointList: any, outwardOffset: any) {
  return expandPolygonOutwardCore(runtime.studioWallsDeps(), polygonPointList, outwardOffset)
}

/** 墙体构件（同族，转发见 `scene/studio-walls`）。 */
export function buildInteriorScene(
  runtime: StudioAppRuntime,
  interiorDeps: { ppm: any; toWorld: any; floorSurfaceY: any },
) {
  const builtWalls = buildInteriorSceneCore(runtime.studioWallsDeps(), interiorDeps),
    diagnosticsElement = runtime.appCtx.threeRenderer?.domElement
  // 并集失败的次数写进 dataset，验收脚本/诊断面板不用打开控制台就能读到。
  diagnosticsElement && (diagnosticsElement.dataset.wallUnionFallbacks = String(wallUnionFallbackCount()))
  return builtWalls
}

/** 物品模型总装（原 studio-app 直系声明，P4 搬进 `items/studio-item-model`，此处只转发句柄）。 */
export function buildItemModel(runtime: StudioAppRuntime, modelItem: any, modelShadowIds: any = null) {
  return buildItemModelCore(runtime.studioItemModelDeps(), modelItem, modelShadowIds)
}

/** 门平面符号（原 studio-app 直系声明，P4 搬进 `plan/item-drawing`，此处只转发句柄）。 */
export function drawDoor(runtime: StudioAppRuntime, doorRecord: any, doorView: PlanEditPreviewFlags = {}) {
  return drawDoorCore(runtime.studioPlanItemDrawingDeps(), doorRecord, doorView)
}

/** 庭院区 / 部件的平面绘制（同上）。 */
export function drawCourtyardArea(runtime: StudioAppRuntime, planItem: any) {
  return drawCourtyardAreaCore(runtime.studioPlanItemDrawingDeps(), planItem)
}

/** 盒子网格构件（原 studio-app 直系声明，P4 搬进 `scene/studio-box-mesh`，此处绑定外部状态）。 */
export function addArchitectureMesh(
  runtime: StudioAppRuntime,
  architectureParent: any,
  architectureSpecs: any,
  architectureColor: any,
  architectureOptions: ArchitectureMeshOptions = {},
) {
  return addArchitectureMeshCore(
    runtime.studioBoxMeshDeps(),
    architectureParent,
    architectureSpecs,
    architectureColor,
    architectureOptions,
  )
}

export function addWindowFrames(
  runtime: StudioAppRuntime,
  windowParent: any,
  windowOpenings: any,
  windowFrameColor: any,
  windowGlassColor: any,
) {
  return addWindowFramesCore(
    runtime.studioBoxMeshDeps(),
    windowParent,
    windowOpenings,
    windowFrameColor,
    windowGlassColor,
  )
}

export function buildRugGeometry(runtime: StudioAppRuntime, rugWidth: any, rugThickness: any, rugDepth: any) {
  const clampedRugThickness = clamp2(rugThickness, 0.004, 0.018),
    rugGeometryKey = rugWidth + ':' + clampedRugThickness + ':' + rugDepth
  if (!runtime.floorGroupCacheByKey.has(rugGeometryKey)) {
    const rugMinDimension = Math.max(Math.min(rugWidth, clampedRugThickness, rugDepth), 0.001),
      rugCornerRadius = Math.min(Math.min(rugWidth, rugDepth) * 0.018, rugMinDimension * 0.45, 0.08),
      rugBaseGeometry = new RoundedBoxGeometry2(rugWidth, clampedRugThickness, rugDepth, 2, rugCornerRadius),
      rugInsetGeometry = new ns2.PlaneGeometry(rugWidth * 0.88, rugDepth * 0.84)
    runtime.floorGroupCacheByKey.set(rugGeometryKey, {
      base: rugBaseGeometry,
      inset: rugInsetGeometry,
      rugThickness: clampedRugThickness,
    })
  }
  return runtime.floorGroupCacheByKey.get(rugGeometryKey)
}

export function createRugMaterial(runtime: StudioAppRuntime, rugColor: any, isInsetMaterial = false) {
  const rugMaterialKey = (isInsetMaterial ? 'inset' : 'base') + ':' + rugColor
  return (
    runtime.materialCacheByKey.has(rugMaterialKey) ||
      runtime.materialCacheByKey.set(
        rugMaterialKey,
        new ns2.MeshStandardMaterial({
          color: rugColor,
          roughness: 1,
          metalness: 0,
          ...(isInsetMaterial
            ? {
                polygonOffset: true,
                polygonOffsetFactor: -2,
                polygonOffsetUnits: -4,
              }
            : {}),
        }),
      ),
    runtime.materialCacheByKey.get(rugMaterialKey)
  )
}

export function addRugMeshes(
  runtime: StudioAppRuntime,
  rugParent: any,
  rugItem: any,
  rugBaseColor: any,
  rugInsetColor: any,
) {
  const bv2 = runtime.buildRugGeometry(rugItem.width, rugItem.height, rugItem.depth)
  if (!bv2) return false
  const ne7 = runtime.createSelectionRef('item', rugItem.id),
    clone3 = ne7 ? runtime.createRugMaterial(rugBaseColor).clone() : runtime.createRugMaterial(rugBaseColor),
    rugBaseMesh = new ns2.Mesh(bv2.base, clone3)
  ;(rugBaseMesh.position.y = bv2.rugThickness * 0.5),
    (rugBaseMesh.castShadow = false),
    (rugBaseMesh.receiveShadow = true),
    (rugBaseMesh.userData.rugSharedGeometry = true),
    (rugBaseMesh.userData.rugSharedMaterial = !ne7),
    rugParent.add(rugBaseMesh)
  const clone4 = ne7
      ? runtime.createRugMaterial(rugInsetColor, true).clone()
      : runtime.createRugMaterial(rugInsetColor, true),
    rugInsetMesh = new ns2.Mesh(bv2.inset, clone4)
  return (
    (rugInsetMesh.rotation.x = -Math.PI / 2),
    (rugInsetMesh.position.y = bv2.rugThickness + 0.001),
    (rugInsetMesh.castShadow = false),
    (rugInsetMesh.receiveShadow = true),
    (rugInsetMesh.renderOrder = 1),
    (rugInsetMesh.userData.rugSharedGeometry = true),
    (rugInsetMesh.userData.rugSharedMaterial = !ne7),
    rugParent.add(rugInsetMesh),
    (rugParent.userData.optimizationStats = {
      type: 'rug',
      before: 2,
      after: 2,
      sharedResources: true,
    }),
    true
  )
}

export function mergeMeshesByType(runtime: StudioAppRuntime, mergeRoot: any, mergeItemType: any) {
  if (!runtime.optimizedItemKeySet.has(mergeItemType)) return
  const gu4 = collectChildMeshes(mergeRoot),
    geometryByKey = new Map(),
    materialBySignature = new Map()
  for (const mergeMesh of gu4) {
    const geometryParameters = mergeMesh.geometry?.parameters,
      meshGeometryKey = geometryParameters ? mergeMesh.geometry.type + ':' + JSON.stringify(geometryParameters) : ''
    meshGeometryKey && geometryByKey.has(meshGeometryKey)
      ? (mergeMesh.geometry.dispose(), (mergeMesh.geometry = geometryByKey.get(meshGeometryKey)))
      : meshGeometryKey && geometryByKey.set(meshGeometryKey, mergeMesh.geometry)
    const tg2 = buildMaterialSignature(mergeMesh)
    tg2 && materialBySignature.has(tg2)
      ? (mergeMesh.material.dispose(), (mergeMesh.material = materialBySignature.get(tg2)))
      : tg2 && materialBySignature.set(tg2, mergeMesh.material)
  }
  mergeRoot.userData.optimizationStats = {
    type: mergeItemType,
    before: gu4.length,
    after: gu4.length,
    uniqueGeometries: new Set(gu4.map((uniqueGeometryMesh: any) => uniqueGeometryMesh.geometry)).size,
    uniqueMaterials: new Set(gu4.map((uniqueMaterialMesh: any) => uniqueMaterialMesh.material)).size,
  }
}

export function configureLightSourcePreview(_runtime: StudioAppRuntime, previewSourceMesh: any) {
  return (
    (previewSourceMesh.userData.exportRole = 'light-source-preview'),
    (previewSourceMesh.castShadow = false),
    (previewSourceMesh.receiveShadow = false),
    (previewSourceMesh.renderOrder = 20),
    previewSourceMesh
  )
}

export function countMaterialTextures(_runtime: StudioAppRuntime, countedMaterial: any) {
  if (!countedMaterial || countedMaterial.isMeshBasicMaterial || countedMaterial.isShadowMaterial) return 0
  let textureCount = Object.values(countedMaterial).filter(
    (materialValue: any) => materialValue?.isTexture === true,
  ).length
  return (
    countedMaterial.isMeshPhysicalMaterial && finite2(countedMaterial.transmission, 0) > 0 && (textureCount += 1),
    textureCount
  )
}

export function findMaxMaterialTextures(runtime: StudioAppRuntime, textureSearchRoot = runtime.appCtx.sceneRootNode) {
  let maxTextureUnits = 0
  return (
    textureSearchRoot?.traverse((textureSearchMesh: any) => {
      if (!textureSearchMesh.isMesh) return
      const searchMaterials = Array.isArray(textureSearchMesh.material)
        ? textureSearchMesh.material
        : textureSearchMesh.material
          ? [textureSearchMesh.material]
          : []
      for (const searchMaterial of searchMaterials)
        maxTextureUnits = Math.max(maxTextureUnits, runtime.countMaterialTextures(searchMaterial))
    }),
    runtime.appCtx.threeScene?.environment?.isTexture && (maxTextureUnits += 1),
    maxTextureUnits
  )
}

export function getMaxTextureUnits(runtime: StudioAppRuntime) {
  const glHandle = runtime.appCtx.threeRenderer?.getContext?.(),
    maxTextureImageUnits = glHandle?.getParameter?.(glHandle.MAX_TEXTURE_IMAGE_UNITS)
  return Math.max(
    1,
    Math.floor(finite2(maxTextureImageUnits, runtime.appCtx.threeRenderer?.capabilities?.maxTextures || 16)),
  )
}

/**
 * 构建一组同款物件的 InstancedMesh。
 *
 * 语义：**失败不销毁原件** —— 合批只是优化，构建抛错时原件必须继续由原对象绘制，
 * 否则整组物件会从画面消失（比性能回退严重得多）。因此这里把「建实例 + 移除原件」
 * 都放在 try 里，任一步抛错就整体放弃该组并上报一次降级。
 *
 * @returns 该组的合批统计；失败时返回 `null`（原件保持不动）
 */
function batchSignatureGroup(
  runtime: StudioAppRuntime,
  batchSceneRoot: any,
  invert3: any,
  signatureGroup: Array<{ item: { type: string; id: string }; group: unknown; descriptors: Array<{ mesh: any }> }>,
): { type: string; instances: number; before: number; after: number } | null {
  const descriptorCount = signatureGroup[0].descriptors.length
  const createdInstances: Array<{ geometry?: { dispose?: () => void } }> = []
  try {
    for (let descriptorIndex = 0; descriptorIndex < descriptorCount; descriptorIndex += 1) {
      const mesh = signatureGroup[0].descriptors[descriptorIndex].mesh,
        instanceMaterial = mesh.userData.externalModelSharedMaterial ? mesh.material : mesh.material.clone(),
        instancedMesh = new ns2.InstancedMesh(mesh.geometry, instanceMaterial, signatureGroup.length)
      ;(instancedMesh.name = 'homeos-instance-' + signatureGroup[0].item.type + '-' + (descriptorIndex + 1)),
        (instancedMesh.castShadow = mesh.castShadow),
        (instancedMesh.receiveShadow = mesh.receiveShadow),
        (instancedMesh.renderOrder = mesh.renderOrder),
        instancedMesh.instanceMatrix.setUsage(ns2.StaticDrawUsage),
        runtime.isEmbeddedStage && (instancedMesh.matrixAutoUpdate = false),
        (instancedMesh.userData.externalModelSharedGeometry = true),
        (instancedMesh.userData.externalModelSharedTextures = true),
        (instancedMesh.userData.externalModelSharedMaterial = mesh.userData.externalModelSharedMaterial === true),
        (instancedMesh.userData.modelLayer = 'items'),
        (instancedMesh.userData.exportRole = 'plan'),
        (instancedMesh.userData.instanceItemType = signatureGroup[0].item.type),
        (instancedMesh.userData.instanceItemIds = signatureGroup.map(
          ({ item: batchItemEntry }: any) => batchItemEntry.id,
        )),
        signatureGroup.forEach(({ descriptors: batchDescriptor }: any, instanceIndex: any) => {
          const multiplyMatrices3 = new ns2.Matrix4().multiplyMatrices(
            invert3,
            batchDescriptor[descriptorIndex].mesh.matrixWorld,
          )
          instancedMesh.setMatrixAt(instanceIndex, multiplyMatrices3)
        }),
        (instancedMesh.instanceMatrix.needsUpdate = true),
        instancedMesh.computeBoundingBox(),
        instancedMesh.computeBoundingSphere(),
        batchSceneRoot.add(instancedMesh)
      createdInstances.push(instancedMesh)
    }
  } catch (batchError) {
    // 已建出的实例要退回：留着会与原件重复绘制（同一物件画两遍）。
    for (const createdInstance of createdInstances) {
      batchSceneRoot.remove(createdInstance)
      runtime.disposeObjectTree(createdInstance)
    }
    reportDegradation(BATCH_FALLBACK, batchError)
    return null
  }
  for (const { group: batchGroup } of signatureGroup)
    batchSceneRoot.remove(batchGroup), runtime.disposeObjectTree(batchGroup)
  // 本组成功了：如果之前有失败批次，报一次恢复（`STUDIO_BATCH_PROGRESS_RESUMED`）。
  reportDegradationRecovered(BATCH_FALLBACK)
  return {
    type: signatureGroup[0].item.type,
    instances: signatureGroup.length,
    before: signatureGroup.length * descriptorCount,
    after: descriptorCount,
  }
}

export function batchSharedMeshes(runtime: StudioAppRuntime, batchSceneRoot: any, batchItemEntries: any) {
  const signatureGroupsByKey = new Map()
  // 本次**声明参与合批**的物品 id：用来校验「批次没有漏件」。被跳过的类型
  // （需要交互/嵌入舞台独占的类型）不算在内，否则任何场景都会因它们而放弃收尾。
  const declaredIds: string[] = []
  for (const { item: batchItem, group: batchItemGroup } of batchItemEntries) {
    if (
      runtime.instanceTestTypeSet.has(batchItem.type) ||
      (runtime.isEmbeddedStage &&
        [
          'airer',
          'fan',
          'storagewaterheater',
          'gaswaterheater',
          'airpurifier',
          'wallac',
          'floorac',
          'airoutlet',
          'curtain',
          'nas',
          'fridge',
          'freezer',
          'dishwasher',
          'washer',
          'dryer',
          'plant',
          'camera',
          'presence',
          'speaker',
          'tv',
          'robotvacuum',
          'smallcar',
          'suv',
          'scooter',
        ].includes(batchItem.type)) ||
      runtime.createSelectionRef('item', batchItem.id)
    )
      continue
    const kv2 = collectSharedMeshRecords(batchItemGroup)
    if (!kv2) continue
    const batchSignature = JSON.stringify([batchItem.type, kv2.map((meshDescriptor: any) => meshDescriptor.signature)])
    signatureGroupsByKey.has(batchSignature) || signatureGroupsByKey.set(batchSignature, []),
      signatureGroupsByKey.get(batchSignature).push({
        item: batchItem,
        group: batchItemGroup,
        descriptors: kv2,
      })
    declaredIds.push(String(batchItem.id))
  }
  batchSceneRoot.updateMatrixWorld(true)
  const invert3 = batchSceneRoot.matrixWorld.clone().invert(),
    instanceBatchStats: any[] = []
  for (const signatureGroup of signatureGroupsByKey.values()) {
    if (signatureGroup.length < 2) continue
    const groupStats = batchSignatureGroup(runtime, batchSceneRoot, invert3, signatureGroup)
    // 失败时返回 null：原件保持不动（由原对象继续绘制），继续处理下一组。
    groupStats && instanceBatchStats.push(groupStats)
  }
  // 合批后的收尾：给透明/透射件写稳定排序键（`finishWallFurniture`）。
  // 覆盖不完整时返回 0，宁可不优化也不会让家具消失。
  finishWallFurniture(batchSceneRoot, declaredIds)
  return (
    (batchSceneRoot.userData.instanceBatchStats = instanceBatchStats),
    runtime.appCtx.threeRenderer?.domElement &&
      ((runtime.appCtx.threeRenderer.domElement.dataset.instanceBatchCount = String(instanceBatchStats.length)),
      (runtime.appCtx.threeRenderer.domElement.dataset.instanceCount = String(
        instanceBatchStats.reduce(
          (instanceCountAccumulator, batchStat) => instanceCountAccumulator + batchStat.instances,
          0,
        ),
      )),
      (runtime.appCtx.threeRenderer.domElement.dataset.instanceDrawCallsSaved = String(
        instanceBatchStats.reduce(
          (savedCountAccumulator, savedStat) => savedCountAccumulator + savedStat.before - savedStat.after,
          0,
        ),
      ))),
    instanceBatchStats
  )
}

/** 静态物品网格合批（原 studio-app 直系声明，P4 搬进 `items/batch/static-item-meshes`，此处只转发句柄）。 */
export function mergeStaticItemMeshes(runtime: StudioAppRuntime, mergeSceneRoot: any, mergeItemEntries: any) {
  return mergeStaticItemMeshesCore(runtime.studioStaticItemMeshesDeps(), mergeSceneRoot, mergeItemEntries)
}

export function collectSharedMaterials(runtime: StudioAppRuntime) {
  const sharedMaterialSet = new Set()
  return (
    runtime.appCtx.sceneRootNode?.traverse((sharedMesh: any) => {
      if (!sharedMesh.isMesh || !sharedMesh.userData.externalModelSharedGeometry) return
      const meshMaterials = Array.isArray(sharedMesh.material)
        ? sharedMesh.material
        : sharedMesh.material
          ? [sharedMesh.material]
          : []
      for (const sharedMaterial of meshMaterials)
        sharedMaterial && !runtime.disposedMaterialSet.has(sharedMaterial) && sharedMaterialSet.add(sharedMaterial)
    }),
    [...sharedMaterialSet]
  )
}

export function updateExternalModelDataset(runtime: StudioAppRuntime) {
  if (!runtime.appCtx.threeRenderer?.domElement) return
  const modelLoadState3 = runtime.externalModelRegistry.modelLoadState()
  ;(runtime.appCtx.threeRenderer.domElement.dataset.externalSharedMaterialCount = String(modelLoadState3.materials)),
    (runtime.appCtx.threeRenderer.domElement.dataset.externalMaterialReuseCount = String(
      modelLoadState3.materialReuses,
    )),
    (runtime.appCtx.threeRenderer.domElement.dataset.externalPrecompilePassCount = String(
      runtime.appCtx.externalPrecompilePassCount,
    )),
    (runtime.appCtx.threeRenderer.domElement.dataset.lightPrecompilePassCount = String(
      runtime.appCtx.lightPrecompilePassCount,
    ))
}

export function previewTransformContext(runtime: StudioAppRuntime) {
  const previewTransformOrigin =
    runtime.appCtx.sceneModelOrigin || sceneModelOrigin2(runtime.appCtx.studioState, runtime.getActiveFloor())
  return {
    items: runtime.appCtx.studioState.items,
    contextKey: JSON.stringify([
      runtime.appCtx.activeFloorId,
      runtime.getPreviewFloorMode(),
      previewTransformOrigin,
      // `vy` 的键里带着 `visibilityKey`：隐藏 / 显示后位姿缓存必须失效，
      // 否则「隐藏再显示」会把隐藏前缓存的位移当成新位姿套回去。
      placedVisibilityKey(runtime.appCtx),
      runtime.backgroundSettings(),
      runtime.appCtx.baseLightingSettings,
      runtime.appCtx.studioState.settings,
      runtime.appCtx.studioState.background,
      runtime.appCtx.studioState.walls,
      runtime.appCtx.studioState.windows,
      runtime.appCtx.studioState.doors,
      runtime.appCtx.studioState.railings,
    ]),
    isEligible: (previewCandidate: any) =>
      !lampItemTypeSet.has(previewCandidate.type) &&
      previewCandidate.type !== 'flooropening' &&
      !isPlacedItemHidden(runtime.appCtx, previewCandidate.id) &&
      !isCourtyardPlanItem2(previewCandidate),
    isSelected: (previewCandidate: any) => runtime.createSelectionRef('item', previewCandidate.id),
  }
}

export function capturePreviewTransforms(runtime: StudioAppRuntime, layerItemRecords: any) {
  runtime.isEmbeddedStage ||
    runtime.isEmbedStageMode ||
    !runtime.appCtx.sceneRootNode ||
    runtime.previewTransformCache.capture(runtime.appCtx.sceneRootNode, {
      ...runtime.previewTransformContext(),
      groups: layerItemRecords,
    })
}

export function applyPreviewTransforms(
  runtime: StudioAppRuntime,
  worldMapper: any,
  { preserveLightCache: shouldPreservePreviewLightCache, shadowRoot: previewShadowRoot }: any,
) {
  if (runtime.isEmbeddedStage || runtime.isEmbedStageMode || !runtime.appCtx.sceneRootNode) return false
  const movedTransforms = runtime.previewTransformCache.planReplacements(
    runtime.appCtx.sceneRootNode,
    runtime.previewTransformContext(),
  )
  if (!movedTransforms) return false
  for (const { item: movedItem, group: movedGroup } of movedTransforms) {
    const world = worldMapper.toWorld(movedItem)
    movedGroup.position.set(world.x, movedItem.elevation || 0, world.z),
      applyItemOrientation(movedGroup, movedItem),
      applyItemTiltPivot(movedGroup, movedItem)
  }
  return (
    runtime.previewTransformCache.commitReplacements(runtime.appCtx.sceneRootNode, movedTransforms),
    movedTransforms.length &&
      (runtime.setupSceneShadows(previewShadowRoot, {
        rebuildAtlas: !shouldPreservePreviewLightCache,
      }),
      runtime.refreshSceneRender({
        shadows: !shouldPreservePreviewLightCache,
        preserveLightCache: shouldPreservePreviewLightCache,
      })),
    true
  )
}

export function buildSceneLayers(runtime: StudioAppRuntime, layerKeyList: any) {
  if (runtime.appCtx.sceneRootNode) {
    for (const layerChildObject of [...runtime.appCtx.sceneRootNode.children])
      layerChildObject.userData.modelLayer === layerKeyList &&
        (runtime.appCtx.sceneRootNode.remove(layerChildObject), runtime.disposeObjectTree(layerChildObject))
  }
}

export function buildLayerGroup(
  runtime: StudioAppRuntime,
  layerKey: any,
  {
    preserveLightCache: preserveLayerLightCache = false,
    shadowRoot: layerShadowRoot = runtime.appCtx.sceneRootNode,
    allowTransforms: allowLayerTransforms = false,
  } = {},
) {
  if (!runtime.appCtx.sceneRootNode) return
  const mg3 = runtime.createFloorWorldMapper()
  if (!mg3) return
  if (
    layerKey === 'items' &&
    allowLayerTransforms &&
    runtime.applyPreviewTransforms(mg3, {
      preserveLightCache: preserveLayerLightCache,
      shadowRoot: layerShadowRoot,
    })
  )
    return
  runtime.buildSceneLayers(layerKey)
  const isLightsLayer = layerKey === 'lights',
    $u3 = isLightsLayer ? runtime.collectLightSourceSpecs() : null,
    layerItemRecords: any[] = []
  for (const layerItem of runtime.appCtx.studioState.items) {
    if (lampItemTypeSet.has(layerItem.type) !== isLightsLayer) continue
    const world = mg3.toWorld(layerItem)
    if (layerItem.type === 'flooropening') continue
    const vu3 = runtime.buildItemModel(layerItem, $u3)
    runtime.isEmbeddedStage &&
      !runtime.createSelectionRef('item', layerItem.id) &&
      compactStaticDeviceParts2(ns2, vu3, layerItem.type, buildStaticMaterialKey),
      runtime.isEmbeddedStage &&
        Object.assign(vu3.userData, {
          editorModelId: layerItem.id,
          editorFloorId: runtime.appCtx.activeFloorId,
        }),
      runtime.isEmbedStageMode &&
        ['smallcar', 'suv', 'scooter'].includes(layerItem.type) &&
        (vu3.userData.preserveDetailedSurface = true),
      runtime.isEmbeddedStage &&
        [
          'airer',
          'fan',
          'ceiling-fan',
          'exhaust-fan',
          'storagewaterheater',
          'gaswaterheater',
          'airpurifier',
          'wallac',
          'floorac',
          'airoutlet',
          'curtain',
          'nas',
          'fridge',
          'freezer',
          'dishwasher',
          'washer',
          'dryer',
          'plant',
          'camera',
          'presence',
          'speaker',
          'tv',
          'robotvacuum',
          'smallcar',
          'suv',
          'scooter',
        ].includes(layerItem.type) &&
        ((vu3.userData.environmentModelId = layerItem.id),
        (vu3.userData.environmentModelType = ['smallcar', 'suv', 'scooter'].includes(layerItem.type)
          ? 'smallcar'
          : layerItem.type),
        (vu3.userData.environmentFloorId = runtime.appCtx.activeFloorId),
        /*
         * 开合件是车身的**子节点**（`mountCarOpeningParts` 挂进来的），
         * 它们也要带同一个 (floorId, modelId) —— 运行时控制器靠这个键把「车」和「门」配成对。
         * 不在这里同步的话，门会带着模板里那份空身份，永远匹配不上任何车辆绑定。
         */
        vu3.userData.hbCarOpeningParts &&
          vu3.traverse((openingPartNode: any) => {
            openingPartNode.userData?.vehicleOpening &&
              ((openingPartNode.userData.environmentModelType = vu3.userData.environmentModelType),
              (openingPartNode.userData.environmentModelId = vu3.userData.environmentModelId),
              (openingPartNode.userData.environmentFloorId = vu3.userData.environmentFloorId))
          })),
      vu3.position.set(world.x, layerItem.elevation || 0, world.z),
      applyItemOrientation(vu3, layerItem),
      applyItemTiltPivot(vu3, layerItem),
      /*
       * 3D 视口编辑的拾取依据。
       * 合批时原件会被移除、只剩 InstancedMesh 的 `instanceItemIds`，所以两处都要能定位物件：
       * 未合批的 Group 靠这里的 tag，合批的靠实例表。
       */
      (vu3.userData.editorItemId = layerItem.id),
      (vu3.userData.modelLayer = layerKey),
      runtime.appCtx.sceneRootNode.add(vu3),
      isLightsLayer ||
        layerItemRecords.push({
          item: layerItem,
          group: vu3,
        })
  }
  isLightsLayer ||
    (runtime.batchSharedMeshes(runtime.appCtx.sceneRootNode, layerItemRecords),
    runtime.isEmbeddedStage &&
      new URLSearchParams(window.location.search).get('furniture-runtime') !== 'baseline' &&
      compactRuntimeFurniture2(
        runtime.appCtx.sceneRootNode,
        layerItemRecords.filter(({ item: layerItemRef }) => !runtime.createSelectionRef('item', layerItemRef.id)),
        {
          THREE: ns2,
          mergeGeometries: mergeGeometries2,
          materialKey: buildStaticMaterialKey,
        },
      ),
    runtime.mergeStaticItemMeshes(runtime.appCtx.sceneRootNode, layerItemRecords),
    runtime.buildCourtyardFoundation(mg3)),
    runtime.setupSceneShadows(layerShadowRoot, {
      rebuildAtlas: !preserveLayerLightCache,
    }),
    applyShadowReceiverTrial2(runtime.appCtx.sceneRootNode),
    runtime.isEmbeddedStage && cacheObjectTransforms2(runtime.appCtx.sceneRootNode, ns2.Object3D),
    isLightsLayer && runtime.requestStudioRender(),
    runtime.refreshSceneRender({
      shadows: !isLightsLayer && !preserveLayerLightCache,
      preserveLightCache: preserveLayerLightCache,
    }),
    isLightsLayer || runtime.capturePreviewTransforms(layerItemRecords)
}

export function buildArchitectureLayer(
  runtime: StudioAppRuntime,
  {
    preserveLightCache: preserveArchitectureLightCache = false,
    shadowRoot: architectureShadowRoot = runtime.appCtx.sceneRootNode,
  } = {},
) {
  const mg4 = runtime.createFloorWorldMapper()
  !runtime.appCtx.sceneRootNode ||
    !mg4 ||
    (runtime.buildSceneLayers('architecture'),
    runtime.buildInteriorScene(mg4),
    // 地面分区 / 铺面色档 / 地暖盘管：在整板建好之后覆盖，幂等（自己会清上一轮）。
    mountFloorRegionVisualsForScene({
      appCtx: runtime.appCtx,
      toWorld: mg4.toWorld,
      floorSurfaceY: mg4.floorSurfaceY,
      floorColor: runtime.backgroundSettings().floor,
    }),
    // 材质主题：墙体 / 墙顶 / 地面分区是按「槽位标记 + 统一套用」上色的，
    // 模型材质在 `resolveSharedMaterial` 里已经逐材质套过，这里只补建筑层。
    applyMaterialThemeToTree(
      three,
      runtime.appCtx.sceneRootNode,
      materialThemeController(),
      runtime.backgroundSettings(),
    ),
    preserveArchitectureLightCache || runtime.appCtx.contactShadowController?.invalidate(),
    runtime.setupSceneShadows(architectureShadowRoot, {
      rebuildAtlas: !preserveArchitectureLightCache,
    }),
    runtime.refreshSceneRender({
      shadows: !preserveArchitectureLightCache,
      scene: true,
      preserveLightCache: preserveArchitectureLightCache,
    }))
}

export function buildItemsLayer(runtime: StudioAppRuntime, itemsLayerOptions: Record<string, any> = {}) {
  runtime.buildLayerGroup('items', itemsLayerOptions)
}

export function buildLightsLayer(runtime: StudioAppRuntime, lightsLayerOptions: Record<string, any> = {}) {
  runtime.buildLayerGroup('lights', lightsLayerOptions)
}

export function sceneCacheDescriptor(runtime: StudioAppRuntime, descriptorWidth: any, descriptorHeight: any) {
  const floors =
    runtime.getPreviewFloorMode() === 'all' ? runtime.appCtx.studioProject.floors : [runtime.getActiveFloor()]
  runtime.appCtx.threeCamera.updateMatrixWorld()
  const roundMatrixNumbers = (matrixElements: any) =>
      matrixElements.map((matrixElementValue: any) => Math.round(matrixElementValue * 100000000) / 100000000),
    list: any = []
  return (
    runtime.appCtx.sceneRootNode.traverse((sceneObject: any) => {
      ;['background', 'grid'].includes(sceneObject.userData?.exportRole) &&
        list.push([sceneObject.userData.exportRole, sceneObject.visible])
    }),
    sha2562(
      stableCacheJSON2({
        ...(floors.some((floorRecord: any) => floorRecord.scene.items.some(isCourtyardDrawing2))
          ? {
              courtyardGeometry: 'v5-foundation-finish-perimeter',
            }
          : {}),
        version: RENDER_CACHE_VERSION2,
        doorGeometry: 'v5-default-opening',
        windowGeometry: 'v2-opening-clearance',
        regionFalloff: 'v2-broad',
        regionLightGain: 'v3-default80',
        wallUnion: 'v3-near-collinear',
        scene: cacheSceneDescriptor2(floors),
        // `Pc.contextKey` 的第一项：隐藏 / 显示会改变这一层该画什么，
        // 缓存描述里不带它就会复用隐藏前的渲染结果。**逐层**取指纹 ——
        // 全楼视图下在第 2 层隐藏物件，第 1 层是当前层，只取当前层会漏。
        placedVisibility: floors
          .map((floorRecord: { id: string }) => placedVisibilityKeyFor(runtime.appCtx, floorRecord.id))
          .join('|'),
        mode: runtime.getPreviewFloorMode(),
        gap: runtime.appCtx.studioProject.previewFloorGap,
        uniformOverviewStack: runtime.appCtx.studioProject.uniformOverviewStack === true,
        ...(runtime.appCtx.studioProject.uniformOverviewStack === true
          ? {
              overviewProjection: 'saved-camera-v1',
            }
          : {}),
        ...(runtime.isEmbedStageMode && isWarmSceneStyle(runtime.appCtx.sceneStyle)
          ? {
              warmRegionLighting: 'v13-balanced-wash',
            }
          : {}),
        lighting: runtime.appCtx.baseLightingSettings,
        style: runtime.backgroundSettings(),
        wallOpacity: runtime.appCtx.wallOpacityValue,
        visibility: list,
        reflections: runtime.appCtx.reflectionSettingsJson,
        curtains: runtime.appCtx.curtainStructureJson,
        ...(runtime.appCtx.backgroundThemeName !== 'grid'
          ? {
              backgroundTheme: 'v6:' + runtime.appCtx.backgroundThemeName,
            }
          : {}),
        models: runtime.externalModelRegistry.cacheRepresentation(
          floors.flatMap((sceneItem: any) => sceneItem.scene.items),
        ),
        camera: {
          world: roundMatrixNumbers(runtime.appCtx.threeCamera.matrixWorld.elements),
          projection: roundMatrixNumbers(runtime.appCtx.threeCamera.projectionMatrix.elements),
        },
        width: descriptorWidth,
        height: descriptorHeight,
        toneMapping: runtime.appCtx.threeRenderer.toneMapping,
        exposure: runtime.appCtx.threeRenderer.toneMappingExposure,
        colorSpace: runtime.appCtx.threeRenderer.outputColorSpace,
        shadows: runtime.appCtx.threeRenderer.shadowMap.type,
      }),
    )
  )
}

export function checkModelInUse(runtime: StudioAppRuntime, modelKey: any) {
  return !!runtime.appCtx.studioProject?.floors?.some((floorSelection: any) =>
    floorSelection.scene?.items?.some((floorItem: any) => {
      /** 两节柜是同一 `type` 的变体模型：按实际解析出的模型类型反查“已放置”。 */
      if (STORAGE_SECTION_TYPES.has(floorItem.type) && storageSectionModelType(floorItem) === modelKey) return true
      if (modelKey.startsWith('tv_')) {
        const tvMountStyle = tvMountStyleSet.has(floorItem.tvMountStyle) ? floorItem.tvMountStyle : 'standard'
        return floorItem.type === 'tv' && modelKey === 'tv_' + tvMountStyle
      }
      if (modelKey.startsWith('pillar_')) {
        const pillarShape = modelKey.slice('pillar_'.length)
        return floorItem.type === 'pillar' && normalizePillarShape2(floorItem.pillarShape) === pillarShape
      }
      return floorItem.type === modelKey
    }),
  )
}

export function collectScenePayload(
  runtime: StudioAppRuntime,
  floorRecords: any[] = [],
  { includeCurtains: includeCurtainFlag = false } = {},
) {
  return [
    ...new Set(
      floorRecords.flatMap((floorEntry) =>
        (floorEntry?.scene?.items || [])
          .filter((itemEntry: any) => includeCurtainFlag || itemEntry.type !== 'curtain')
          .map((itemRecord: any) => runtime.modelTypeForItem(itemRecord))
          // 用户装饰的键是 `model:<assetId>`，不在静态清单里。只按静态清单过滤会让
          // 装饰模型**永远进不了预加载列表** —— 舞台（仪表盘 3D 控件）里于是什么都看不到。
          .filter(
            (assetModelKey: any) =>
              (ALL_ITEM_MODELS2 as any)[assetModelKey] || userDecorationModelDefinition(assetModelKey),
          ),
      ),
    ),
  ]
}

export function collectSelectedFloors(runtime: StudioAppRuntime) {
  const activeFloorRecords =
    runtime.getPreviewFloorMode() === 'all'
      ? runtime.appCtx.studioProject?.floors || []
      : [runtime.getActiveFloor()].filter(Boolean)
  return runtime.collectScenePayload(activeFloorRecords)
}

export function scheduleModelLoadFlush(runtime: StudioAppRuntime, flushDelayMs = 900) {
  window.clearTimeout(runtime.appCtx.modelLoadDebounceId),
    (runtime.appCtx.modelLoadDebounceId = window.setTimeout(
      () => {
        if (
          ((runtime.appCtx.modelLoadDebounceId = null),
          !runtime.appCtx.isExternalModelLoadDeferred ||
            document.hidden ||
            runtime.appCtx.isWindowHidden ||
            runtime.appCtx.isRenderSuppressed)
        ) {
          runtime.appCtx.isExternalModelLoadDeferred && runtime.scheduleModelLoadFlush(300)
          return
        }
        const uniqueModelTypes = [...new Set(runtime.appCtx.deferredModelTypes)]
        ;(runtime.appCtx.deferredModelTypes = []), Promise.allSettled(runtime.loadModelsForTypes(uniqueModelTypes))
      },
      Math.max(0, flushDelayMs),
    ))
}

export function loadModelsForTypes(runtime: StudioAppRuntime, requestedModelTypes: any[] = []) {
  window.clearTimeout(runtime.appCtx.modelLoadDebounceId),
    (runtime.appCtx.modelLoadDebounceId = null),
    (runtime.appCtx.isExternalModelLoadDeferred = false),
    (window.externalModelLoadsDeferred = false)
  const filter = [...new Set(requestedModelTypes)].filter(
    (modelTypeFilterKey) =>
      (ALL_ITEM_MODELS2 as any)[modelTypeFilterKey] || userDecorationModelDefinition(modelTypeFilterKey),
  )
  if (!filter.length) return []
  window.__homeosReleasingDeferredModels = true
  const map = filter.map((modelTypeEntry) => runtime.ensureExternalModelLoaded(modelTypeEntry))
  return ((window.__homeosReleasingDeferredModels = false), map)
}

export function preloadDefaultModels(runtime: StudioAppRuntime) {
  return runtime.loadModelsForTypes(runtime.collectSelectedFloors())
}

export function requestSceneRender(runtime: StudioAppRuntime) {
  if (typeof runtime.appCtx.isExternalModelPending < 'u' && runtime.appCtx.isExternalModelPending) {
    runtime.appCtx.isModelLoadPending = true
    return
  }
  if (runtime.isAutoDiagramEmbed || runtime.appCtx.isModelLoadDeferred) {
    runtime.publishModelLoadState()
    return
  }
  ;(runtime.appCtx.isModelLoadPending = true),
    runtime.publishModelLoadState(),
    runtime.appCtx.isModelLoadPending &&
      (runtime.appCtx.isWindowHidden ||
        runtime.appCtx.isRenderSuppressed ||
        (runtime.appCtx.modelLoadTimeoutId === null &&
          (runtime.appCtx.modelLoadTimeoutId = window.setTimeout(() => {
            ;(runtime.appCtx.modelLoadTimeoutId = null),
              !(runtime.appCtx.isWindowHidden || runtime.appCtx.isRenderSuppressed) && runtime.finishModelLoad()
          }, 500))))
}

export function finishModelLoad(runtime: StudioAppRuntime) {
  ;(!runtime.appCtx.isModelLoadPending && !runtime.isAutoDiagramEmbed && !runtime.appCtx.isModelLoadDeferred) ||
    ((runtime.appCtx.isModelLoadPending = false),
    window.clearTimeout(runtime.appCtx.modelLoadTimeoutId),
    (runtime.appCtx.modelLoadTimeoutId = null),
    (runtime.appCtx.replacementFrameCount += 1),
    runtime.publishModelLoadState(),
    typeof runtime.appCtx.isRuntimeWarmupDone < 'u' &&
      runtime.isEmbeddedStage &&
      runtime.appCtx.sceneRootNode?.children?.length &&
      (runtime.appCtx.isRuntimeWarmupDone = true),
    // 每个模型落地都会调一次这里。40 个类型在 ~10s 内陆续到达时，过去会各自触发一次
    // 「整层 items 重建」（每次 8–20ms，合计 150–400ms 抖动）。这里合并成一次尾随重建：
    // 静默 800ms 后执行，并给一个 2s 的总上限，避免持续有模型到达时永远不重建。
    scheduleCoalescedExternalModelRebuild(runtime),
    window.requestAnimationFrame(() => {
      ;(runtime.appCtx.replacementFrameCount -= 1), runtime.publishModelLoadState()
    }))
}

/** 合并窗口：静默这么久没有新模型落地才真正重建。 */
const EXTERNAL_MODEL_REBUILD_QUIET_MS = 800
/** 总上限：避免模型持续到达时始终不重建。 */
const EXTERNAL_MODEL_REBUILD_MAX_WAIT_MS = 2000
let externalModelRebuildTimer: ReturnType<typeof setTimeout> | number | null = null
let externalModelRebuildFirstAtMs = 0

function scheduleCoalescedExternalModelRebuild(runtime: StudioAppRuntime) {
  const nowMs = performance.now()
  externalModelRebuildFirstAtMs ||= nowMs
  if (externalModelRebuildTimer !== null) clearTimeout(externalModelRebuildTimer as any)
  const remainingMaxWaitMs = EXTERNAL_MODEL_REBUILD_MAX_WAIT_MS - (nowMs - externalModelRebuildFirstAtMs)
  externalModelRebuildTimer = setTimeout(
    () => {
      externalModelRebuildTimer = null
      externalModelRebuildFirstAtMs = 0
      runtime.requestSceneRebuild({
        force: true,
        precompile: true,
        externalModelsOnly: true,
      })
    },
    Math.max(0, Math.min(EXTERNAL_MODEL_REBUILD_QUIET_MS, remainingMaxWaitMs)),
  )
}

export function publishModelLoadState(
  runtime: StudioAppRuntime,
  modelLoaderEntry = runtime.externalModelRegistry.modelLoadState(),
) {
  const pending = modelLoaderEntry.pending ?? modelLoaderEntry.active + modelLoaderEntry.queued,
    isModelLoadSettled = runtime.appCtx.isModelLoadActive && pending === 0
  if (
    ((runtime.appCtx.isModelLoadActive = pending > 0),
    !pending &&
      runtime.appCtx.isModelLoadPending &&
      !runtime.isAutoDiagramEmbed &&
      !runtime.appCtx.isModelLoadDeferred &&
      !runtime.appCtx.isWindowHidden &&
      !runtime.appCtx.isRenderSuppressed &&
      (typeof runtime.appCtx.isExternalModelPending > 'u' || !runtime.appCtx.isExternalModelPending))
  ) {
    runtime.finishModelLoad()
    return
  }
  isModelLoadSettled &&
    !runtime.appCtx.isModelLoadPending &&
    runtime.appCtx.replacementFrameCount === 0 &&
    runtime.renderStudioFrame()
  const hn2 = pending > 0 || runtime.appCtx.isModelLoadPending || runtime.appCtx.replacementFrameCount > 0
  runtime.updateModelLoadIndicator(modelLoaderEntry, hn2),
    runtime.modelLoadingStatusElement &&
      (runtime.appCtx.orbitControls &&
        !runtime.appCtx.isInteractionLocked &&
        (runtime.appCtx.orbitControls.enabled = !hn2),
      (runtime.modelLoadingStatusElement.hidden = !hn2),
      runtime.modelLoadingStatusElement
        .querySelector('span:last-child')
        ?.replaceChildren(
          document.createTextNode(pending > 0 ? '正在加载模型… ' + pending : hn2 ? '正在完成模型…' : ''),
        ))

  runtime.appCtx.isMaterialSlotPanelPending &&
    runtime.appCtx.selectedItem?.kind === 'item' &&
    runtime.renderMaterialSlotPanel(runtime.getSelectedObject())
}

export function emitRuntimeDiagnostic(
  runtime: StudioAppRuntime,
  eventName: any,
  timingRecord: Record<string, any> = {},
) {
  try {
    if (!runtime.isEmbeddedStage && ['gpu-lost', 'gpu-restored'].includes(eventName)) {
      const isContextRestored = eventName === 'gpu-restored',
        contextCanvas = runtime.appCtx.threeRenderer?.domElement
      ;(window.HomeOSLog?.report as any)?.(
        isContextRestored ? 'success' : 'warning',
        '3D 图形',
        isContextRestored
          ? '3D 图形上下文已恢复，正在重建画面与阴影缓存'
          : '3D 图形上下文已丢失，预览暂时停止，等待浏览器恢复',
        {
          phase: 'studio-webgl-context',
          code: eventName,
        },
        '画布像素：' +
          (contextCanvas?.width || 0) +
          ' × ' +
          (contextCanvas?.height || 0) +
          '\n像素比：' +
          (runtime.appCtx.threeRenderer?.getPixelRatio?.() || 1),
      )
      return
    }
    if (
      !runtime.isEmbeddedStage ||
      window.parent === window ||
      ![
        'category-switch-start',
        'category-switch-applied',
        'source-adopt-start',
        'source-adopt-complete',
        'source-adopt-failed',
        'gpu-lost',
        'gpu-restored',
        'models-loading-resumed',
        'models-completion-resumed',
        'material-warning',
      ].includes(eventName)
    )
      return
    const options: Record<string, any> = {}
    for (const timingKey of [
      'sourceRevision',
      'floorCount',
      'durationMs',
      'pending',
      'active',
      'queued',
      'replacementFrames',
      'fromCategory',
      'toCategory',
      'mapPixels',
      'mapTextures',
    ])
      typeof timingRecord?.[timingKey] == 'number' &&
        Number.isFinite(timingRecord[timingKey]) &&
        (options[timingKey] = Math.max(0, Math.min(1000000000, timingRecord[timingKey])))
    if (
      (eventName.startsWith('gpu-') || eventName.startsWith('category-switch-')) &&
      typeof runtime.appCtx.threeRenderer < 'u'
    ) {
      if (eventName.startsWith('category-switch-')) {
        const rendererSnapshot = runtime.appCtx.threeRenderer?.info
        for (const [metricKey, metricValue] of Object.entries({
          geometries: rendererSnapshot?.memory?.geometries,
          textures: rendererSnapshot?.memory?.textures,
          programs: rendererSnapshot?.programs?.length,
        }))
          typeof metricValue == 'number' &&
            Number.isFinite(metricValue) &&
            (options[metricKey] = Math.max(0, Math.min(1000000000, metricValue)))
      }
      const runtimeStatsReport = {
        width: runtime.appCtx.threeRenderer?.domElement?.width,
        height: runtime.appCtx.threeRenderer?.domElement?.height,
        dpr: runtime.appCtx.threeRenderer?.getPixelRatio?.(),
      }
      for (const [statKey, statValue] of Object.entries(runtimeStatsReport))
        typeof statValue == 'number' &&
          Number.isFinite(statValue) &&
          (options[statKey] = Math.max(0, Math.min(1000000000, statValue)))
    }
    typeof timingRecord?.replacementPending == 'boolean' &&
      (options.replacementPending = timingRecord.replacementPending),
      window.parent.postMessage(
        {
          channel: 'hb-i3d-v1',
          type: 'runtime-diagnostic',
          code: eventName,
          counts: options,
        },
        window.location.origin,
      )
  } catch {
    /* Worker / 广播通道不可用（环境不支持或扩展未加载）：功能降级为单通道，不影响主流程 */
  }
}

export function updateModelLoadIndicator(
  runtime: StudioAppRuntime,
  loadStateSnapshot: any,
  isPresentationPending: any,
) {
  try {
    const pending2 = runtime.modelPresentationState.pending
    if (
      ((runtime.modelPresentationState.pending = isPresentationPending),
      !runtime.modelPresentationState.presented || pending2 || !isPresentationPending)
    )
      return
    const pending3 = loadStateSnapshot.pending ?? loadStateSnapshot.active + loadStateSnapshot.queued
    runtime.emitRuntimeDiagnostic(pending3 > 0 ? 'models-loading-resumed' : 'models-completion-resumed', {
      pending: pending3,
      active: loadStateSnapshot.active,
      queued: loadStateSnapshot.queued,
      replacementPending: runtime.appCtx.isModelLoadPending,
      replacementFrames: runtime.appCtx.replacementFrameCount,
    })
  } catch {
    /* 诊断上报 best-effort：加载状态快照上报失败不应中断加载流程 */
  }
}

/** 某物件的模型加载选项 = 当前主题调色板 + 该物件自己的材质档位 + 该物件自己的覆盖色+ 该物件自己的逐槽表面参数。 */
export function materialLoadOptionsForItem(runtime: StudioAppRuntime, itemRecordRef: any) {
  const itemModelType = runtime.externalModelRegistry.modelTypeForItem(itemRecordRef),
    itemMaterialStyle = normalizeMaterialStyle(itemModelType, itemRecordRef?.materialStyle),
    itemMaterialOverrides =
      itemRecordRef?.materialOverrides &&
      typeof itemRecordRef.materialOverrides == 'object' &&
      !Array.isArray(itemRecordRef.materialOverrides)
        ? itemRecordRef.materialOverrides
        : null,
    itemMaterialSurfaceOverrides = normalizeMaterialSurfaceOverrides(itemRecordRef?.materialSurfaceOverrides),
    materialOverrideEntries = itemMaterialOverrides ? Object.keys(itemMaterialOverrides) : [],
    materialSurfaceOverrideEntries = Object.keys(itemMaterialSurfaceOverrides)
  const itemLoadOptions = {
    ...runtime.backgroundSettings(),
    ...materialStylePaletteColors(itemModelType, itemMaterialStyle),
    /**
     * 墙体**实际**的透过率（用户可能拖过滑条 / 单面墙有自定义 opacity）。
     * `backgroundSettings().wallOpacity` 只是主题默认值，配墙的柱体只能读这里的实时值，
     * 否则调完墙体透明度，柱子还停在 0.36。
     */
    wallOpacity: runtime.appCtx.wallOpacityValue ?? runtime.appCtx.studioState.settings.wallOpacity,
  }
  itemMaterialStyle !== MATERIAL_STYLE_AUTO && (itemLoadOptions.materialStyle = itemMaterialStyle)
  materialOverrideEntries.length && (itemLoadOptions.materialOverrides = itemMaterialOverrides)
  materialSurfaceOverrideEntries.length && (itemLoadOptions.materialSurfaceOverrides = itemMaterialSurfaceOverrides)
  return itemLoadOptions
}

export function applyItemOptimization(
  runtime: StudioAppRuntime,
  modelSource: any,
  itemRecordRef: any,
  modelLoadOptions = runtime.materialLoadOptionsForItem(itemRecordRef),
) {
  const addExternalItemModel = runtime.externalModelRegistry.addExternalItemModel(
    modelSource,
    itemRecordRef,
    modelLoadOptions,
    {
      selected: runtime.createSelectionRef('item', itemRecordRef.id),
      staticMaterialKey: buildStaticMaterialKey,
      staticVertexTint: runtime.isEmbeddedStage,
    },
  )
  return (runtime.publishModelLoadState(), addExternalItemModel)
}

export function getActiveFloor(runtime: StudioAppRuntime) {
  const oe2 = runtime.appCtx.pendingRuntimeSettings?.selectedFloorId || runtime.appCtx.activeFloorId
  return (
    runtime.appCtx.studioProject?.floors.find((floorMatch: any) => floorMatch.id === oe2) ||
    runtime.appCtx.studioProject?.floors[0] ||
    null
  )
}

export function captureStudioSnapshot(runtime: StudioAppRuntime) {
  return structuredClone(
    runtime.appCtx.studioProject || normalizeStudioDocument(runtime.appCtx.studioState, runtime.studioDocumentDeps()),
  )
}

export function getLocalSaveRevision(runtime: StudioAppRuntime) {
  const runtimeSnapshot = runtime.captureStudioSnapshot()
  if (!runtime.appCtx.pendingRuntimeSettings) return runtimeSnapshot
  runtimeSnapshot.previewFloorMode = runtime.appCtx.pendingRuntimeSettings.floorMode
  for (const snapshotFloor of runtimeSnapshot.floors || []) {
    const floorCameraSetting = runtime.appCtx.pendingRuntimeSettings.floorCameraSettings.get(snapshotFloor.id)
    floorCameraSetting &&
      ((snapshotFloor.scene.settings.cameraMode = floorCameraSetting.mode),
      (snapshotFloor.scene.settings.cameraView = floorCameraSetting.view),
      (snapshotFloor.scene.settings.cameraTopRotation = floorCameraSetting.topRotation),
      (snapshotFloor.scene.settings.cameraFocalLength = floorCameraSetting.focalLength))
  }
  return (
    (runtimeSnapshot.combinedCameraSettings = {
      ...runtime.appCtx.pendingRuntimeSettings.combinedCameraSettings,
    }),
    runtimeSnapshot
  )
}

export interface BuildStudioSceneDeps {
  appCtx: StudioAppContext
  backgroundSettings: any
  batchSharedMeshes: any
  buildCourtyardFoundation: any
  buildGroundShadow: any
  buildInteriorScene: any
  buildItemModel: any
  buildShapesWithHoles: any
  cachedWallPolygons: any
  collectLightSourceSpecs: any
  createFloorMaterial: any
  createSelectionRef: any
  defaultWallRuntimeProfile: any
  disposeFloorScene: any
  geometryCacheHandle: any
  getActiveFloor: any
  getPixelsPerMeter: any
  getSceneContentBounds: any
  isEmbedStageMode: any
  isEmbeddedStage: any
  mergeStaticItemMeshes: any
  refreshBaseLighting: any
  refreshSceneRender: any
  setupSceneShadows: any
}

/**
 * 给场景根挂当前楼层号（`I.userData.regionFloorId = j`，且是无条件挂）。
 *
 * 分层灯光 `bind` 用 `objectFloorId(object)` 选 UBO：墙带 / 门窗这些构件自己没有楼层
 * 字段，只能从根上继承。不挂就等于把它们绑到空的根缓冲，射灯一盏也读不到 —— 地面亮、
 * 墙面一片死平。必须无条件挂：只在区域光照那一档挂，会让编辑器与标准舞台整段落空。
 */
function bindSceneRootFloor(
  sceneRoot: { userData: Record<string, unknown> } | null | undefined,
  activeFloorId: unknown,
) {
  if (!sceneRoot || typeof activeFloorId != 'string' || !activeFloorId) return
  sceneRoot.userData.regionFloorId = activeFloorId
}

export function buildStudioScene(deps: BuildStudioSceneDeps, { preserveLightCache: preserveLightCache = false } = {}) {
  const {
    appCtx,
    backgroundSettings,
    batchSharedMeshes,
    buildCourtyardFoundation,
    buildGroundShadow,
    buildInteriorScene,
    buildItemModel,
    buildShapesWithHoles,
    cachedWallPolygons,
    collectLightSourceSpecs,
    createFloorMaterial,
    createSelectionRef,
    defaultWallRuntimeProfile,
    disposeFloorScene,
    geometryCacheHandle,
    getActiveFloor,
    getPixelsPerMeter,
    getSceneContentBounds,
    isEmbedStageMode,
    isEmbeddedStage,
    mergeStaticItemMeshes,
    refreshBaseLighting,
    refreshSceneRender,
    setupSceneShadows,
  } = deps

  if (
    (appCtx.contactShadowController?.invalidate(),
    bindSceneRootFloor(appCtx.sceneRootNode, appCtx.activeFloorId),
    !appCtx.sceneRootNode)
  )
    return
  refreshBaseLighting(),
    disposeFloorScene(),
    refreshSceneRender({
      shadows: true,
      scene: true,
      preserveLightCache: preserveLightCache,
    })
  const buildStudioSceneScenePixelsPerMeter = getPixelsPerMeter()
  if (!buildStudioSceneScenePixelsPerMeter) return
  const yt7 = backgroundSettings(),
    qu2 = getSceneContentBounds(),
    nn2 = appCtx.sceneModelOrigin || sceneModelOrigin2(appCtx.studioState, getActiveFloor()),
    planOriginX = nn2.x,
    planOriginY = nn2.y,
    planPointToWorld = (buildStudioScenePlanPoint: any) => ({
      x: (buildStudioScenePlanPoint.x - planOriginX) / buildStudioSceneScenePixelsPerMeter,
      z: (buildStudioScenePlanPoint.y - planOriginY) / buildStudioSceneScenePixelsPerMeter,
    }),
    planWidth = Math.max(qu2.width / buildStudioSceneScenePixelsPerMeter + 1, 3),
    planHeight = Math.max(qu2.height / buildStudioSceneScenePixelsPerMeter + 1, 3),
    groundPlaneY = -0.008,
    groundPlaneGap = 0.16,
    // 楼板构建上下文：把「当前层 / 构建原点 / 代数」收在一处，装配器据此丢弃过期结果。
    floorBuildContext = createFloorBuildContext(null, getActiveFloor(), {
      origin: { x: planOriginX, y: planOriginY },
    }),
    buildFloorSlab = createFloorSlabAssembler(floorBuildContext, (shapes, loops, depth) =>
      floorSlabGeometry(ns2, shapes, loops, depth, geometryCacheHandle),
    ),
    groundShadowPlaneY = groundPlaneY - groundPlaneGap - 0.035,
    groundPlaneSize = Math.max(Math.max(planWidth, planHeight) * 16, 260),
    groundPlane = new ns2.Mesh(
      new ns2.PlaneGeometry(groundPlaneSize, groundPlaneSize),
      new ns2.MeshBasicMaterial({
        color: yt7.ground,
        toneMapped: false,
      }),
    )
  ;(groundPlane.rotation.x = -Math.PI / 2),
    (groundPlane.position.y = groundShadowPlaneY),
    (groundPlane.receiveShadow = false),
    (groundPlane.userData.exportRole = 'background'),
    (groundPlane.userData.groundReflectionReceiver = true),
    (groundPlane.userData.regionFloorId = appCtx.activeFloorId),
    appCtx.sceneRootNode.add(groundPlane),
    createGroundGrid(appCtx, groundPlaneSize, yt7, groundShadowPlaneY)
  const mg2 = createFloorMaterial(),
    mr2 = cachedWallPolygons(buildStudioSceneScenePixelsPerMeter)
  ;(appCtx.sceneRootNode.userData.floorEdgeIndoorLoops = []), delete appCtx.sceneRootNode.userData.floorEdgeKey
  const floorOpeningLoops = appCtx.studioState.items
    .filter(
      (buildStudioSceneFloorOpeningItem) =>
        buildStudioSceneFloorOpeningItem.type === 'flooropening' &&
        !isPlacedItemHidden(appCtx, buildStudioSceneFloorOpeningItem.id),
    )
    .map((floorOpeningDrawing) =>
      floorOpeningPolygon2(floorOpeningDrawing, buildStudioSceneScenePixelsPerMeter).map((floorOpeningPoint) => {
        const floorOpeningWorldPoint = planPointToWorld(floorOpeningPoint)
        return {
          x: floorOpeningWorldPoint.x,
          y: floorOpeningWorldPoint.z,
        }
      }),
    )
  appCtx.sceneRootNode.userData.floorEdgeOpenings = floorOpeningLoops
  const addFloorIndoorLoop = (floorOpeningIndoorLoop: any) => {
      buildGroundShadow(floorOpeningIndoorLoop, groundShadowPlaneY),
        appCtx.sceneRootNode.userData.floorEdgeIndoorLoops.push(floorOpeningIndoorLoop)
    },
    addGroundPlateMesh = (floorPlateGeometry: any, groundPlateGeometry: any, isVerticalFloorPlate: any) => {
      const groundPlateMesh = new ns2.Mesh(groundPlateGeometry, mg2)
      ;(groundPlateMesh.rotation.x = isVerticalFloorPlate ? Math.PI / 2 : 0),
        (groundPlateMesh.position.y = isVerticalFloorPlate ? groundPlaneY : groundPlaneY - groundPlaneGap / 2),
        (groundPlateMesh.castShadow = false),
        (groundPlateMesh.receiveShadow = true),
        (groundPlateMesh.userData.exportRole = 'plan'),
        (groundPlateMesh.userData.regionReceiverKind = 'floor'),
        (groundPlateMesh.userData.regionFloorId = appCtx.activeFloorId),
        appCtx.sceneRootNode.add(groundPlateMesh),
        floorOpeningLoops.length || addFloorIndoorLoop(floorPlateGeometry)
    }
  if (floorOpeningLoops.length) {
    const floorOpeningWorldLoops = mr2.length
        ? mr2.map((floorOpeningWorldMap: any) =>
            floorOpeningWorldMap.map((floorOpeningPlanPoint: any) => {
              const floorOpeningPlanWorldPoint = planPointToWorld(floorOpeningPlanPoint)
              return {
                x: floorOpeningPlanWorldPoint.x,
                y: floorOpeningPlanWorldPoint.z,
              }
            }),
          )
        : [
            [
              {
                x: -planWidth / 2,
                y: -planHeight / 2,
              },
              {
                x: planWidth / 2,
                y: -planHeight / 2,
              },
              {
                x: planWidth / 2,
                y: planHeight / 2,
              },
              {
                x: -planWidth / 2,
                y: planHeight / 2,
              },
            ],
          ],
      floorOpeningSubtractLoops = geometryCacheHandle
        ? geometryCacheHandle.value(
            'floor-openings',
            [floorOpeningWorldLoops, floorOpeningLoops],
            () => subtractPolygonLoops2(floorOpeningWorldLoops, floorOpeningLoops),
            validGeometryLoops2,
          )
        : subtractPolygonLoops2(floorOpeningWorldLoops, floorOpeningLoops),
      ms6 = buildShapesWithHoles(floorOpeningSubtractLoops)
    ms6.length
      ? addGroundPlateMesh(
          [],
          // 楼板几何按「轮廓规范键 + 深度」复用（0.9.2）：全楼预览下同户型楼层不再重复挤出。
          buildFloorSlab(ms6, floorOpeningSubtractLoops, groundPlaneGap) ??
            floorSlabGeometry(ns2, ms6, floorOpeningSubtractLoops, groundPlaneGap, geometryCacheHandle),
          true,
        )
      : mg2.dispose()
    for (const openingDifferenceOuterLoop of floorOpeningSubtractLoops.filter(
      (openingDifferenceLoop: any) => polygonArea2(openingDifferenceLoop) > 0,
    )) {
      const openingDifferenceWorldLoop = openingDifferenceOuterLoop.map((differenceLoopPoint: any) => ({
        x: differenceLoopPoint.x,
        z: differenceLoopPoint.y,
      }))
      buildGroundShadow(openingDifferenceWorldLoop, groundShadowPlaneY, floorOpeningLoops),
        appCtx.sceneRootNode.userData.floorEdgeIndoorLoops.push(openingDifferenceWorldLoop)
    }
  } else {
    if (mr2.length) {
      const modelWorldLoops = mr2.map((modelLoopGroup: any) => modelLoopGroup.map(planPointToWorld)),
        modelShapeList = modelWorldLoops.map((modelWorldLoop: any) => {
          const modelShape = new ns2.Shape()
          return (
            modelWorldLoop.forEach((modelShapePoint: any, modelShapePointIndex: any) => {
              modelShapePointIndex === 0
                ? modelShape.moveTo(modelShapePoint.x, modelShapePoint.z)
                : modelShape.lineTo(modelShapePoint.x, modelShapePoint.z)
            }),
            modelShape.closePath(),
            modelShape
          )
        })
      addGroundPlateMesh(
        modelWorldLoops[0],
        // 同上：多环楼板也走「规范键 + 深度」缓存。
        buildFloorSlab(modelShapeList, modelWorldLoops.flat(), groundPlaneGap) ??
          floorSlabGeometry(ns2, modelShapeList, modelWorldLoops.flat(), groundPlaneGap, geometryCacheHandle),
        true,
      )
      for (const extraModelLoop of modelWorldLoops.slice(1)) addFloorIndoorLoop(extraModelLoop)
    } else {
      if (
        appCtx.studioState.items.some(
          (gardenOrCourtyardItem) =>
            isCourtyardDrawing2(gardenOrCourtyardItem) || gardenOrCourtyardItem.type.startsWith('garden-'),
        )
      )
        mg2.dispose()
      else {
        const groundCornerPoints = [
          {
            x: -planWidth / 2,
            z: -planHeight / 2,
          },
          {
            x: planWidth / 2,
            z: -planHeight / 2,
          },
          {
            x: planWidth / 2,
            z: planHeight / 2,
          },
          {
            x: -planWidth / 2,
            z: planHeight / 2,
          },
        ]
        addGroundPlateMesh(groundCornerPoints, new ns2.BoxGeometry(planWidth, groundPlaneGap, planHeight), false)
      }
    }
  }
  buildCourtyardFoundation({
    ppm: buildStudioSceneScenePixelsPerMeter,
    toWorld: planPointToWorld,
  }),
    buildInteriorScene({
      ppm: buildStudioSceneScenePixelsPerMeter,
      toWorld: planPointToWorld,
      floorSurfaceY: groundPlaneY,
    })
  // 地面分区 / 铺面色档 / 地暖盘管：单层模式下整板刚建好，这里覆盖成按分区的板。
  // 只是一行调用、不带分支（`buildStudioScene` 的复杂度是 80+，不能加条件）。
  mountFloorRegionVisualsForScene({
    appCtx,
    toWorld: planPointToWorld,
    floorSurfaceY: groundPlaneY,
    floorColor: yt7.floor,
  })
  const $u2 = collectLightSourceSpecs(),
    placedItemRecords: Array<{ item: { id: string }; group: unknown }> = [],
    // 建场景时逐个跳过 `!En(item)`（`if (type==='flooropening' ||!En(item)) continue`）：
    // 「已放置」里的隐藏是**本次编辑内真的不画**，不只是 2D 少一笔 —— 灯具因此也不再发光。
    // 用 filter 而不是循环里的 continue：回调是独立函数，不把过滤判断混进建场景那一段。
    drawableItemRecords = appCtx.studioState.items.filter(
      (sceneItemCandidate: { type?: string; id: string }) =>
        sceneItemCandidate.type !== 'flooropening' && !isPlacedItemHidden(appCtx, sceneItemCandidate.id),
    )
  // 梁的柱体交并需要「同层全部柱子」：在建场景循环外收一次，梁构建时按需注入。
  const sceneStructurePillars = drawableItemRecords
    .filter((scenePillarCandidate: any) => scenePillarCandidate.type === 'pillar')
    .map((scenePillar: any) => ({
      x: scenePillar.x,
      y: scenePillar.y,
      width: scenePillar.width,
      depth: scenePillar.depth,
      height: scenePillar.height,
      elevation: scenePillar.elevation,
      rotation: scenePillar.rotation,
    }))
  for (const placedItem of drawableItemRecords) {
    const placedItemWorldPoint = planPointToWorld(placedItem)
    const vu2 = buildItemModel(
      placedItem.type === 'beam' && sceneStructurePillars.length
        ? {
            ...placedItem,
            structurePillars: sceneStructurePillars,
            pixelsPerMeter: buildStudioSceneScenePixelsPerMeter,
          }
        : placedItem,
      $u2,
    )
    isEmbeddedStage &&
      !createSelectionRef('item', placedItem.id) &&
      compactStaticDeviceParts2(ns2, vu2, placedItem.type, buildStaticMaterialKey),
      isEmbeddedStage &&
        Object.assign(vu2.userData, {
          editorModelId: placedItem.id,
          editorFloorId: appCtx.activeFloorId,
        }),
      isEmbedStageMode &&
        ['smallcar', 'suv', 'scooter'].includes(placedItem.type) &&
        (vu2.userData.preserveDetailedSurface = true),
      isEmbeddedStage &&
        [
          'airer',
          'fan',
          'ceiling-fan',
          'exhaust-fan',
          'storagewaterheater',
          'gaswaterheater',
          'airpurifier',
          'wallac',
          'floorac',
          'airoutlet',
          'curtain',
          'nas',
          'fridge',
          'freezer',
          'dishwasher',
          'washer',
          'dryer',
          'plant',
          'camera',
          'presence',
          'speaker',
          'tv',
          'robotvacuum',
          'smallcar',
          'suv',
          'scooter',
        ].includes(placedItem.type) &&
        ((vu2.userData.environmentModelId = placedItem.id),
        (vu2.userData.environmentModelType = ['smallcar', 'suv', 'scooter'].includes(placedItem.type)
          ? 'smallcar'
          : placedItem.type),
        (vu2.userData.environmentFloorId = appCtx.activeFloorId),
        // 开合件子节点同步同一身份（见上一处同名注释）。
        vu2.userData.hbCarOpeningParts &&
          vu2.traverse((openingPartNode: any) => {
            openingPartNode.userData?.vehicleOpening &&
              ((openingPartNode.userData.environmentModelType = vu2.userData.environmentModelType),
              (openingPartNode.userData.environmentModelId = vu2.userData.environmentModelId),
              (openingPartNode.userData.environmentFloorId = vu2.userData.environmentFloorId))
          })),
      vu2.position.set(placedItemWorldPoint.x, placedItem.elevation || 0, placedItemWorldPoint.z),
      applyItemOrientation(vu2, placedItem),
      // 三轴倾斜：朝向量完再按包围盒中心补偿位置（否则会绕地面锚点甩出去）。
      applyItemTiltPivot(vu2, placedItem),
      (vu2.userData.modelLayer = lampItemTypeSet.has(placedItem.type) ? 'lights' : 'items'),
      (vu2.userData.exportRole = placedItem.type === 'planlabel' ? 'label' : 'plan'),
      appCtx.sceneRootNode.add(vu2),
      lampItemTypeSet.has(placedItem.type) ||
        placedItemRecords.push({
          item: placedItem,
          group: vu2,
        })
  }
  batchSharedMeshes(appCtx.sceneRootNode, placedItemRecords),
    isEmbedStageMode &&
      (new URLSearchParams(window.location.search).get('wall-trial') ?? defaultWallRuntimeProfile)
        .split(',')
        .includes('merge') &&
      mergeWallBands2(ns2, appCtx.sceneRootNode, mergeGeometries2),
    isEmbeddedStage &&
      new URLSearchParams(window.location.search).get('furniture-runtime') !== 'baseline' &&
      compactRuntimeFurniture2(
        appCtx.sceneRootNode,
        placedItemRecords.filter(({ item: locatedItemRef }) => !createSelectionRef('item', locatedItemRef.id)),
        {
          THREE: ns2,
          mergeGeometries: mergeGeometries2,
          materialKey: buildStaticMaterialKey,
        },
      ),
    mergeStaticItemMeshes(appCtx.sceneRootNode, placedItemRecords),
    // 材质主题：墙体（着色器 uniform）、墙顶、整块楼板与分区板是按槽位标记统一套用的。
    // 单层模式走 `buildStudioScene`（不经过 `buildArchitectureLayer`），所以这里也要调用一次，
    // 否则「改了墙面颜色，3D 里没反应」。
    applyMaterialThemeToTree(three, appCtx.sceneRootNode, materialThemeController(), yt7),
    appCtx.sceneRootNode.traverse((sceneNodeForFlags: any) => {
      sceneNodeForFlags !== appCtx.sceneRootNode &&
        !sceneNodeForFlags.userData.exportRole &&
        (sceneNodeForFlags.userData.exportRole = 'plan')
    }),
    setupSceneShadows(appCtx.sceneRootNode, {
      rebuildAtlas: !preserveLightCache,
    }),
    applyShadowReceiverTrial2(appCtx.sceneRootNode),
    isEmbeddedStage && cacheObjectTransforms2(appCtx.sceneRootNode, ns2.Object3D),
    isWarmSceneStyle(appCtx.sceneStyle) &&
      appCtx.sceneRootNode.traverse((sceneNodeVisibility: any) => {
        ;(['background', 'grid'].includes(sceneNodeVisibility.userData?.exportRole) ||
          sceneNodeVisibility.userData?.floorPlanGroundShadow === true ||
          sceneNodeVisibility.userData?.batchedWallContactShadowCount != null) &&
          ((sceneNodeVisibility.userData.backgroundThemeHidden = true), (sceneNodeVisibility.visible = false))
      })
}

export function isDescendantOfRoot(runtime: StudioAppRuntime, ancestorStartNode: any, ancestorStopSet: any) {
  for (
    let isDescendantOfRootAncestorNode = ancestorStartNode;
    isDescendantOfRootAncestorNode && isDescendantOfRootAncestorNode !== runtime.appCtx.sceneRootNode;
    isDescendantOfRootAncestorNode = isDescendantOfRootAncestorNode.parent
  )
    if (ancestorStopSet.has(isDescendantOfRootAncestorNode.userData?.modelLayer)) return true
  return false
}

export function computeSceneBounds(
  runtime: StudioAppRuntime,
  { excludeModelLayers: excludeModelLayers = null }: any = {},
) {
  const sceneBoundsBox = new ns2.Box3()
  return (
    runtime.appCtx.sceneRootNode.updateWorldMatrix(true, true),
    runtime.appCtx.sceneRootNode.traverse((boundsMeshNode: any) => {
      if (
        !(
          !boundsMeshNode.isMesh ||
          ['background', 'grid', 'light-source-preview'].includes(boundsMeshNode.userData?.exportRole)
        ) &&
        !(excludeModelLayers && runtime.isDescendantOfRoot(boundsMeshNode, excludeModelLayers))
      ) {
        if (boundsMeshNode.isInstancedMesh) {
          boundsMeshNode.computeBoundingBox(),
            boundsMeshNode.boundingBox &&
              sceneBoundsBox.union(boundsMeshNode.boundingBox.clone().applyMatrix4(boundsMeshNode.matrixWorld))
          return
        }
        boundsMeshNode.geometry.computeBoundingBox(),
          boundsMeshNode.geometry.boundingBox &&
            sceneBoundsBox.union(boundsMeshNode.geometry.boundingBox.clone().applyMatrix4(boundsMeshNode.matrixWorld))
      }
    }),
    sceneBoundsBox
  )
}

export function computeSceneExtent(runtime: StudioAppRuntime) {
  if (
    !runtime.appCtx.isGroundShadowEnabled ||
    !runtime.appCtx.mainDirectionalLight?.shadow?.camera ||
    !runtime.appCtx.sceneRootNode
  )
    return false
  const qu4 = runtime.computeSceneBounds()
  if (qu4.isEmpty()) return false
  runtime.appCtx.sceneRootNode.updateWorldMatrix(true, true),
    runtime.appCtx.mainDirectionalLight.updateWorldMatrix(true, false),
    runtime.appCtx.mainDirectionalLight.target.updateWorldMatrix(true, false)
  const camera3 = runtime.appCtx.mainDirectionalLight.shadow.camera,
    setFromMatrixPosition = new ns2.Vector3().setFromMatrixPosition(runtime.appCtx.mainDirectionalLight.matrixWorld),
    setFromMatrixPosition2 = new ns2.Vector3().setFromMatrixPosition(
      runtime.appCtx.mainDirectionalLight.target.matrixWorld,
    )
  camera3.position.copy(setFromMatrixPosition), camera3.lookAt(setFromMatrixPosition2), camera3.updateMatrixWorld(true)
  const sceneMinPoint = new ns2.Vector3(Infinity, Infinity, Infinity),
    sceneMaxPoint = new ns2.Vector3(-Infinity, -Infinity, -Infinity)
  for (const sceneBoundsX of [qu4.min.x, qu4.max.x])
    for (const sceneBoundsY of [qu4.min.y, qu4.max.y])
      for (const sceneBoundsZ of [qu4.min.z, qu4.max.z]) {
        const matrix4 = new ns2.Vector3(sceneBoundsX, sceneBoundsY, sceneBoundsZ).applyMatrix4(
          camera3.matrixWorldInverse,
        )
        sceneMinPoint.min(matrix4), sceneMaxPoint.max(matrix4)
      }
  const sceneSpan = Math.max(sceneMaxPoint.x - sceneMinPoint.x, sceneMaxPoint.y - sceneMinPoint.y, 1),
    groundExtent = Math.max(minPointDistance, sceneSpan * 0.05),
    sceneMinDepth = -sceneMaxPoint.z,
    sceneMaxDepth = -sceneMinPoint.z,
    shadowExtent = Math.max(minPointDistance, (sceneMaxDepth - sceneMinDepth) * 0.08)
  return (
    (camera3.left = sceneMinPoint.x - groundExtent),
    (camera3.right = sceneMaxPoint.x + groundExtent),
    (camera3.bottom = sceneMinPoint.y - groundExtent),
    (camera3.top = sceneMaxPoint.y + groundExtent),
    (camera3.near = Math.max(0.1, sceneMinDepth - shadowExtent)),
    (camera3.far = Math.max(camera3.near + 1, sceneMaxDepth + shadowExtent)),
    camera3.updateProjectionMatrix(),
    (runtime.appCtx.mainDirectionalLight.shadow.needsUpdate = true),
    true
  )
}

export function updateCameraView(runtime: StudioAppRuntime, cameraViewOptions: UpdateCameraViewOptions = {}) {
  if (!runtime.appCtx.threeCamera || !runtime.appCtx.orbitControls) return
  const viewMode =
      cameraViewOptions.view === 'top' ? 'top' : cameraViewOptions.view === 'free' ? 'free' : runtime.getCameraView(),
    qn3 = runtime.getCameraTopRotation(),
    isShowingAllFloors = runtime.getPreviewFloorMode() === 'all',
    cameraViewPpm = runtime.getPixelsPerMeter() || 100,
    qu5 = runtime.getSceneContentBounds(),
    ug2 = runtime.computeCourtyardBounds(),
    qu6 =
      ug2 ||
      runtime.computeSceneBounds({
        excludeModelLayers: new Set(['items', 'lights']),
      }),
    size2 = (isShowingAllFloors || ug2) && !qu6.isEmpty() ? qu6.getSize(new ns2.Vector3()) : null,
    sceneCenterVector = qu6.isEmpty() ? null : qu6.getCenter(new ns2.Vector3()),
    cameraTargetRadius = size2
      ? clamp2(Math.max(size2.x, size2.z), 5, 100)
      : clamp2(Math.max(qu5.width, qu5.height) / cameraViewPpm, 5, 35),
    sceneHeight = size2
      ? size2.y
      : Math.max(0, ...runtime.appCtx.studioState.walls.map((viewWall) => viewWall.height || 0)),
    cameraViewOptionsCameraDistance = Math.max(cameraTargetRadius * 1.18, cameraTargetRadius + sceneHeight * 0.32)
  ;(runtime.appCtx.threeCamera.userData.frameSize = cameraViewOptionsCameraDistance),
    (runtime.appCtx.threeCamera.userData.cameraView = viewMode),
    (runtime.appCtx.threeCamera.userData.topRotation = qn3)
  const cameraTarget = sceneCenterVector
    ? new ns2.Vector3(sceneCenterVector.x, sceneCenterVector.y, sceneCenterVector.z)
    : new ns2.Vector3(0, Math.min(0.78, cameraTargetRadius * 0.055), 0)
  let cameraDistanceResult
  if (runtime.appCtx.threeCamera.isPerspectiveCamera) {
    ;(runtime.appCtx.threeCamera.aspect = runtime.appCtx.threeCamera.userData.viewportAspect || 1),
      runtime.applyCameraFocalLength()
    const cameraFovDistance =
      cameraViewOptionsCameraDistance /
      (2 * Math.tan(ns2.MathUtils.degToRad(runtime.appCtx.threeCamera.getEffectiveFOV()) / 2))
    cameraDistanceResult = Math.max(cameraFovDistance * 1.04, cameraTargetRadius * 1.65, 8)
  } else
    runtime.applyOrthoFrame(cameraViewOptionsCameraDistance, runtime.appCtx.threeCamera.userData.viewportAspect || 1),
      (cameraDistanceResult = Math.max(cameraTargetRadius * 3.2, 18))
  if (viewMode === 'top')
    runtime.appCtx.threeCamera.up.copy(runtime.buildCameraUpVector(qn3)),
      runtime.appCtx.threeCamera.position.set(cameraTarget.x, cameraTarget.y + cameraDistanceResult, cameraTarget.z)
  else {
    runtime.appCtx.threeCamera.up.set(0, 1, 0)
    const normalize2 = new ns2.Vector3(1.08, 1.7, 1.12).normalize()
    runtime.appCtx.threeCamera.position.copy(cameraTarget).addScaledVector(normalize2, cameraDistanceResult)
  }
  runtime.updateCameraPlanes(runtime.appCtx.threeCamera, cameraTarget),
    (runtime.appCtx.threeCamera.zoom = 1),
    runtime.appCtx.threeCamera.lookAt(cameraTarget),
    runtime.appCtx.threeCamera.updateProjectionMatrix(),
    runtime.appCtx.orbitControls.target.copy(cameraTarget),
    runtime.requestStudioRender(),
    runtime.appCtx.orbitControls.update()
}

export function axisLockedDistance(
  runtime: StudioAppRuntime,
  dragStartPoint: any,
  dragEndPoint: any,
  isShiftPressed = false,
) {
  const measurePpm = runtime.getPixelsPerMeter() || 100
  if (!runtime.isSnapEnabled()) {
    if (isShiftPressed && dragEndPoint) {
      const axisLockedPoint = axisLockedPoint2(dragStartPoint, dragEndPoint)
      return {
        ...axisLockedPoint,
        kind: 'axis',
        distance: distance2(dragStartPoint, axisLockedPoint.point),
      }
    }
    return {
      point: {
        ...dragStartPoint,
      },
      kind: null as any,
      label: '',
      distance: 0,
    }
  }
  const settings = runtime.appCtx.studioState.settings
  return snapPoint2(dragStartPoint, runtime.appCtx.studioState.walls, {
    zoom: runtime.appCtx.planView.zoom,
    screenTolerance: clamp2(Math.round(finite2(settings.snapTolerance, 13)), 6, 24),
    anchor: dragEndPoint,
    forceOrthogonalAxis: isShiftPressed,
    preferVerticalAxis: settings.snapOrthogonal !== false,
    angleStepDegrees: 15,
    gridSize: measurePpm * 0.1,
    intersections: settings.snapIntersections === false ? [] : runtime.cachedWallIntersections(measurePpm),
    snapEndpoints: settings.snapEndpoints !== false,
    snapIntersections: settings.snapIntersections !== false,
    snapSegments: settings.snapSegments !== false,
    snapOrthogonal: settings.snapOrthogonal !== false,
    snapAngles: settings.snapAngles !== false,
    snapGrid: settings.snapGrid !== false,
  })
}

export function formatMeasurement(runtime: StudioAppRuntime, measurementRecord = runtime.appCtx.snapHit) {
  if (!runtime.appCtx.snapEndpointPoint || runtime.appCtx.wallSegmentCount < 2 || !measurementRecord?.point)
    return false
  const measurementTolerance = Math.max(1, (runtime.getPixelsPerMeter() || 100) * 0.01)
  return (
    measurementRecord.kind === 'endpoint' &&
    distance2(measurementRecord.point, runtime.appCtx.snapEndpointPoint) <= measurementTolerance
  )
}

export function buildCourtyardFoundation(
  runtime: StudioAppRuntime,
  { ppm: courtyardPixelsPerMeter, toWorld: courtyardToWorld }: any,
) {
  const floorEdgeIndoorLoops = runtime.appCtx.sceneRootNode.userData.floorEdgeIndoorLoops
  if (!floorEdgeIndoorLoops) return
  const courtyardDrawingList = runtime.appCtx.studioState.items.filter(
      (courtyardDrawingItem) =>
        courtyardDrawingItem.type === 'courtyard-area' || courtyardDrawingItem.type === 'courtyard-fence',
    ),
    floorEdge = runtime.backgroundSettings().floorEdge,
    courtyardSignature = JSON.stringify([
      floorEdgeIndoorLoops,
      courtyardDrawingList.map((courtyardDrawingEntry) => [
        courtyardDrawingEntry.type,
        courtyardDrawingEntry.x,
        courtyardDrawingEntry.y,
        courtyardDrawingEntry.width,
        courtyardDrawingEntry.depth,
        courtyardDrawingEntry.rotation,
        courtyardDrawingEntry.drawing.points,
        courtyardDrawingEntry.drawing.holes,
        courtyardDrawingEntry.drawing.closed,
        courtyardDrawingEntry.drawing.thickness,
        courtyardDrawingEntry.drawing.style,
      ]),
      courtyardPixelsPerMeter,
      floorEdge,
      runtime.appCtx.studioState.settings.floorEdgeVisible,
    ])
  if (runtime.appCtx.sceneRootNode.userData.floorEdgeKey === courtyardSignature) return
  for (const foundationChildObject of [...runtime.appCtx.sceneRootNode.children])
    (foundationChildObject.userData.exportRole === 'outline' || foundationChildObject.userData.courtyardFoundation) &&
      (runtime.appCtx.sceneRootNode.remove(foundationChildObject), runtime.disposeObjectTree(foundationChildObject))
  runtime.appCtx.sceneRootNode.userData.floorEdgeKey = courtyardSignature
  const courtyardFootprintLoops = courtyardDrawingList.length
      ? courtyardFootprintLoops2(
          floorEdgeIndoorLoops,
          courtyardDrawingList,
          courtyardPixelsPerMeter,
          courtyardToWorld,
          runtime.appCtx.studioState.walls,
        )
      : floorEdgeIndoorLoops.map((indoorLoopGroup: any) =>
          indoorLoopGroup.map((indoorLoopPoint: any) => ({
            x: indoorLoopPoint.x,
            y: indoorLoopPoint.z,
          })),
        ),
    outerFootprintLoops = courtyardFootprintLoops.filter((footprintLoop: any) => polygonArea2(footprintLoop) > 0)
  if (courtyardDrawingList.length && outerFootprintLoops.length) {
    const cutoutLoops = [
        ...floorEdgeIndoorLoops.map((cutoutIndoorLoopGroup: any) =>
          cutoutIndoorLoopGroup.map((cutoutIndoorPoint: any) => ({
            x: cutoutIndoorPoint.x,
            y: cutoutIndoorPoint.z,
          })),
        ),
        ...courtyardFootprintLoops.filter((holeFootprintLoop: any) => polygonArea2(holeFootprintLoop) < 0),
        ...(runtime.appCtx.sceneRootNode.userData.floorEdgeOpenings || []),
      ],
      holedFootprintLoops = subtractPolygonLoops2(outerFootprintLoops, cutoutLoops, 0.00001),
      ms4 = runtime.buildShapesWithHoles(holedFootprintLoops)
    if (ms4.length) {
      const foundationMesh = new ns2.Mesh(
        new ns2.ExtrudeGeometry(ms4, {
          depth: 0.16,
          bevelEnabled: false,
          steps: 1,
        }),
        runtime.createFloorMaterial(),
      )
      ;(foundationMesh.rotation.x = Math.PI / 2),
        (foundationMesh.position.y = -0.008),
        (foundationMesh.receiveShadow = true),
        Object.assign(foundationMesh.userData, {
          courtyardFoundation: true,
          exportRole: 'plan',
          regionReceiverKind: 'floor',
          regionFloorId: runtime.appCtx.activeFloorId,
        }),
        runtime.appCtx.sceneRootNode.add(foundationMesh)
    }
  }
  if (runtime.appCtx.studioState.settings.floorEdgeVisible !== false) {
    for (const closedFootprintLoop of outerFootprintLoops)
      buildFloorEdgeOutline(
        runtime.appCtx,
        courtyardDrawingList.length
          ? outerPerimeterLine2(closedFootprintLoop)
          : closedFootprintLoop.map((perimeterPoint: any) => ({
              x: perimeterPoint.x,
              z: perimeterPoint.y,
            })),
        floorEdge,
        -0.168,
      )
  }
}

export function buildGroundShadow(
  runtime: StudioAppRuntime,
  groundShadowLoopList: any,
  groundShadowHeight: any,
  groundShadowHoles: any[] = [],
) {
  if (!Array.isArray(groundShadowLoopList) || groundShadowLoopList.length < 3) return
  const groundShadowPoints = groundShadowLoopList.map((groundShadowLoopPoint) => ({
    x: groundShadowLoopPoint.x,
    y: groundShadowLoopPoint.z,
  }))
  ;[
    {
      spread: 0.035,
      offsetX: 0.13,
      offsetY: -0.1,
      opacity: 0.12,
    },
    {
      spread: 0.13,
      offsetX: 0.18,
      offsetY: -0.14,
      opacity: 0.055,
    },
    {
      spread: 0.3,
      offsetX: 0.24,
      offsetY: -0.19,
      opacity: 0.018,
    },
  ].forEach((shadowLayerConfig, shadowLayerIndex) => {
    const shadowLayerPoints = runtime
        .expandPolygonOutward(groundShadowPoints, shadowLayerConfig.spread)
        .map((shadowLayerPoint: any) => ({
          x: shadowLayerPoint.x + shadowLayerConfig.offsetX,
          y: shadowLayerPoint.y + shadowLayerConfig.offsetY,
        })),
      ms5 = groundShadowHoles.length
        ? runtime.buildShapesWithHoles(subtractPolygonLoops2([shadowLayerPoints], groundShadowHoles))
        : runtime.createOutlinePath(ns2.Shape, shadowLayerPoints),
      groundShadowMesh = new ns2.Mesh(
        new ns2.ShapeGeometry(ms5, 1),
        new ns2.MeshBasicMaterial({
          color: 329482,
          transparent: true,
          opacity: shadowLayerConfig.opacity,
          depthWrite: false,
          toneMapped: false,
          side: ns2.DoubleSide,
          forceSinglePass: runtime.isEmbeddedStage,
        }),
      )
    ;(groundShadowMesh.rotation.x = Math.PI / 2),
      (groundShadowMesh.position.y = groundShadowHeight + 0.001 + shadowLayerIndex * 0.00015),
      (groundShadowMesh.userData.floorPlanGroundShadow = true),
      (groundShadowMesh.userData.exportRole = 'background'),
      (groundShadowMesh.visible = !isWarmSceneStyle(runtime.appCtx.sceneStyle)),
      (groundShadowMesh.renderOrder = 1 + shadowLayerIndex),
      runtime.appCtx.sceneRootNode.add(groundShadowMesh)
  })
}

export function getPreviewFloorMode(runtime: StudioAppRuntime) {
  return runtime.appCtx.studioProject?.previewFloorMode === 'all' && runtime.appCtx.studioProject.floors.length > 1
    ? 'all'
    : 'active'
}

export function updateFloorPreviewButtons(runtime: StudioAppRuntime) {
  const le2 = runtime.getPreviewFloorMode(),
    shouldEnableFloorPreview = (runtime.appCtx.studioProject?.floors.length || 0) > 1
  for (const floorPreviewButton of runtime.previewFloorControls) {
    const isActiveFloorPreviewButton = floorPreviewButton.dataset.previewFloor === le2
    floorPreviewButton.classList.toggle('active', isActiveFloorPreviewButton),
      floorPreviewButton.setAttribute('aria-pressed', String(isActiveFloorPreviewButton)),
      (floorPreviewButton.disabled = floorPreviewButton.dataset.previewFloor === 'all' && !shouldEnableFloorPreview)
  }
}

export function setPreviewFloor(
  runtime: StudioAppRuntime,
  previewFloorId: any,
  { persist: shouldPersistPreview = true } = {},
) {
  runtime.appCtx.studioProject &&
    ((runtime.appCtx.studioProject.previewFloorMode =
      previewFloorId === 'all' && runtime.appCtx.studioProject.floors.length > 1 ? 'all' : 'active'),
    runtime.updateFloorPreviewButtons(),
    runtime.refreshFloorControls(),
    runtime.setCameraMode(runtime.getCameraMode(), {
      preserveView: false,
    }),
    Promise.allSettled(runtime.preloadDefaultModels()),
    runtime.rebuildFloorLayers(),
    runtime.updateCameraView(),
    // 切层 / 切「全楼」后刷新工作区提示（「全楼视图仅编辑当前楼层」）。
    runtime.refreshWorkspaceView?.(),
    shouldPersistPreview && runtime.markDocumentDirty())
}

export function rebuildFloorLayers(runtime: StudioAppRuntime, floorRebuildOptions: Record<string, any> = {}) {
  if (runtime.appCtx.isSceneStillLoading) {
    runtime.assetLoaderState.revision++
    return
  }
  // 预览重建期间先不销毁旧材质/几何，交给交接队列在渲染帧结束后统一回收。
  const rebuildFloors = () => {
    for (const _floorLayerEntry of runtime.buildFloorsAsync(floorRebuildOptions));
  }
  runtime.previewResources
    ? runtime.previewResources.run(
        rebuildFloors,
        !runtime.isEmbeddedStage && !runtime.appCtx.isRenderSuppressed && !document.hidden,
      )
    : rebuildFloors()
}

export function* buildFloorsAsync(
  runtime: StudioAppRuntime,
  { preserveLightCache: preserveLightCacheSnapshot = false } = {},
): Generator<any, void, unknown> {
  if (!runtime.appCtx.sceneRootNode) return
  if ((runtime.stageLoadTiming('model-build'), runtime.getPreviewFloorMode() !== 'all')) {
    runtime.buildStudioScene({
      preserveLightCache: preserveLightCacheSnapshot,
    }),
      runtime.computeSceneExtent()
    return
  }
  const rootForFloors = runtime.appCtx.sceneRootNode,
    viewModelForFloors = runtime.appCtx.studioState,
    oe5 = runtime.appCtx.activeFloorId,
    nn3 = runtime.appCtx.sceneModelOrigin
  runtime.refreshBaseLighting(),
    runtime.disposeFloorScene(),
    runtime.refreshSceneRender({
      shadows: true,
      scene: true,
      preserveLightCache: preserveLightCacheSnapshot,
    })
  const sort6 = [...runtime.appCtx.studioProject.floors].sort(
      (firstFloor, secondFloor) => firstFloor.elevation - secondFloor.elevation,
    ),
    floorGap = runtime.appCtx.pendingRuntimeSettings
      ? finite2(runtime.appCtx.studioProject.exportFloorGap, 3)
      : finite2(runtime.appCtx.studioProject.previewFloorGap, 3)
  for (const [floorSortIndex, preserveLightCacheSnapshotFloorRecord] of sort6.entries()) {
    const floorGroupContainer = new ns2.Group()
    ;(floorGroupContainer.name = 'floor-' + preserveLightCacheSnapshotFloorRecord.id),
      (floorGroupContainer.userData.floorId = preserveLightCacheSnapshotFloorRecord.id)
    try {
      ;(runtime.appCtx.sceneRootNode = floorGroupContainer),
        (runtime.appCtx.studioState = preserveLightCacheSnapshotFloorRecord.scene),
        (runtime.appCtx.activeFloorId = preserveLightCacheSnapshotFloorRecord.id),
        (runtime.appCtx.sceneModelOrigin = {
          x: finite2(preserveLightCacheSnapshotFloorRecord.originX, 0),
          y: finite2(preserveLightCacheSnapshotFloorRecord.originY, 0),
        }),
        runtime.buildStudioScene({
          preserveLightCache: preserveLightCacheSnapshot,
        })
    } catch (floorBuildError: any) {
      throw (runtime.disposeObjectTree(floorGroupContainer), floorBuildError)
    } finally {
      ;(runtime.appCtx.sceneRootNode = rootForFloors),
        (runtime.appCtx.studioState = viewModelForFloors),
        (runtime.appCtx.activeFloorId = oe5),
        (runtime.appCtx.sceneModelOrigin = nn3)
    }
    if (floorSortIndex > 0) {
      for (const preserveLightCacheSnapshotFloorChildObject of [...floorGroupContainer.children])
        if (['background', 'grid'].includes(preserveLightCacheSnapshotFloorChildObject.userData?.exportRole)) {
          if (runtime.isEmbeddedStage) {
            ;(preserveLightCacheSnapshotFloorChildObject.userData.floorBackgroundHidden = true),
              (preserveLightCacheSnapshotFloorChildObject.visible = false)
            continue
          }
          floorGroupContainer.remove(preserveLightCacheSnapshotFloorChildObject),
            runtime.disposeObjectTree(preserveLightCacheSnapshotFloorChildObject)
        }
    }
    floorGroupContainer.position.set(
      finite2(preserveLightCacheSnapshotFloorRecord.offsetX, 0),
      floorSortIndex * floorGap,
      finite2(preserveLightCacheSnapshotFloorRecord.offsetZ, 0),
    ),
      (floorGroupContainer.rotation.y = -ns2.MathUtils.degToRad(
        finite2(preserveLightCacheSnapshotFloorRecord.rotation, 0),
      )),
      rootForFloors.add(floorGroupContainer),
      floorSortIndex < sort6.length - 1 && (yield)
  }
  ;(runtime.appCtx.sceneRootNode = rootForFloors),
    (runtime.appCtx.studioState = viewModelForFloors),
    (runtime.appCtx.activeFloorId = oe5),
    (runtime.appCtx.sceneModelOrigin = nn3),
    runtime.setupSceneShadows(runtime.appCtx.sceneRootNode, {
      rebuildAtlas: !preserveLightCacheSnapshot,
    }),
    runtime.computeSceneExtent(),
    runtime.refreshSceneRender({
      shadows: true,
      scene: true,
      preserveLightCache: preserveLightCacheSnapshot,
    })
}

export function syncFloorGroups(runtime: StudioAppRuntime, layerKeySet: any) {
  if (!layerKeySet.size || !runtime.appCtx.sceneRootNode) return
  if (runtime.getPreviewFloorMode() !== 'all') {
    layerKeySet.has(runtime.appCtx.activeFloorId) && runtime.rebuildFloorLayers()
    return
  }
  const rootForFloorSync = runtime.appCtx.sceneRootNode,
    viewModelForFloorSync = runtime.appCtx.studioState,
    oe6 = runtime.appCtx.activeFloorId,
    nn4 = runtime.appCtx.sceneModelOrigin,
    sort7 = [...runtime.appCtx.studioProject.floors].sort(
      (firstSortFloor, secondSortFloor) => firstSortFloor.elevation - secondSortFloor.elevation,
    )
  if (
    sort7.some(
      (syncFloor) =>
        !rootForFloorSync.children.some(
          (existingFloorChild: any) => existingFloorChild.userData?.floorId === syncFloor.id,
        ),
    )
  ) {
    runtime.rebuildFloorLayers()
    return
  }
  try {
    for (const [floorSyncIndex, syncFloorRecord] of sort7.entries())
      if (
        layerKeySet.has(syncFloorRecord.id) &&
        ((runtime.appCtx.sceneRootNode = rootForFloorSync.children.find(
          (matchingFloorChild: any) => matchingFloorChild.userData?.floorId === syncFloorRecord.id,
        )),
        (runtime.appCtx.studioState = syncFloorRecord.scene),
        (runtime.appCtx.activeFloorId = syncFloorRecord.id),
        (runtime.appCtx.sceneModelOrigin = {
          x: finite2(syncFloorRecord.originX, 0),
          y: finite2(syncFloorRecord.originY, 0),
        }),
        runtime.appCtx.sceneRootNode.position.set(
          finite2(syncFloorRecord.offsetX, 0),
          floorSyncIndex * runtime.appCtx.studioProject.previewFloorGap,
          finite2(syncFloorRecord.offsetZ, 0),
        ),
        runtime.appCtx.sceneRootNode.rotation.set(0, -ns2.MathUtils.degToRad(finite2(syncFloorRecord.rotation, 0)), 0),
        runtime.appCtx.sceneRootNode.scale.set(1, 1, 1),
        runtime.buildStudioScene(),
        floorSyncIndex > 0)
      ) {
        for (const staleFloorChild of [...runtime.appCtx.sceneRootNode.children])
          if (['background', 'grid'].includes(staleFloorChild.userData?.exportRole)) {
            if (runtime.isEmbeddedStage) {
              ;(staleFloorChild.userData.floorBackgroundHidden = true), (staleFloorChild.visible = false)
              continue
            }
            runtime.appCtx.sceneRootNode.remove(staleFloorChild), runtime.disposeObjectTree(staleFloorChild)
          }
      }
  } finally {
    ;(runtime.appCtx.sceneRootNode = rootForFloorSync),
      (runtime.appCtx.studioState = viewModelForFloorSync),
      (runtime.appCtx.activeFloorId = oe6),
      (runtime.appCtx.sceneModelOrigin = nn4)
  }
  runtime.setupSceneShadows(rootForFloorSync), runtime.computeSceneExtent()
}

export function createFloorWorldMapper(runtime: StudioAppRuntime) {
  const floorMapperPpm = runtime.getPixelsPerMeter()
  if (!floorMapperPpm) return null
  const nn5 =
      runtime.appCtx.sceneModelOrigin || sceneModelOrigin2(runtime.appCtx.studioState, runtime.getActiveFloor()),
    floorMapperOriginX = nn5.x,
    floorMapperOriginY = nn5.y
  return {
    ppm: floorMapperPpm,
    // 3D 视口编辑要在地图像素与世界米之间来回换算，原点必须一起返回，
    // 否则调用方只能再推导一遍（两处推导迟早会漂移）。
    origin: { x: floorMapperOriginX, y: floorMapperOriginY },
    floorSurfaceY: -0.008,
    floorPolygons: runtime.cachedWallPolygons(floorMapperPpm),
    toWorld: (mapperPoint: any) => ({
      x: (mapperPoint.x - floorMapperOriginX) / floorMapperPpm,
      z: (mapperPoint.y - floorMapperOriginY) / floorMapperPpm,
    }),
  }
}

export function buildFloorAtIndex(runtime: StudioAppRuntime, requestedLayerSet: any, sceneLayerOptions: any) {
  const floorBuildRoot = runtime.appCtx.sceneRootNode,
    nn6 = runtime.appCtx.sceneModelOrigin
  if (runtime.getPreviewFloorMode() === 'all') {
    const floorRecordAtId = runtime.appCtx.studioProject.floors.find(
        (candidateFloor: any) => candidateFloor.id === runtime.appCtx.activeFloorId,
      ),
      floorGroupAtId = floorBuildRoot?.children.find(
        (floorGroupChild: any) => floorGroupChild.userData?.floorId === runtime.appCtx.activeFloorId,
      )
    if (!floorRecordAtId || !floorGroupAtId) {
      runtime.rebuildFloorLayers(sceneLayerOptions)
      return
    }
    ;(runtime.appCtx.sceneRootNode = floorGroupAtId),
      (runtime.appCtx.sceneModelOrigin = {
        x: finite2(floorRecordAtId.originX, 0),
        y: finite2(floorRecordAtId.originY, 0),
      })
  }
  try {
    const floorBuildOptions = {
      ...sceneLayerOptions,
      shadowRoot: floorBuildRoot,
    }
    requestedLayerSet.has('architecture') && runtime.buildArchitectureLayer(floorBuildOptions),
      requestedLayerSet.has('items') && runtime.buildItemsLayer(floorBuildOptions),
      requestedLayerSet.has('lights') && runtime.buildLightsLayer(floorBuildOptions)
  } finally {
    ;(runtime.appCtx.sceneRootNode = floorBuildRoot), (runtime.appCtx.sceneModelOrigin = nn6)
  }
}

export function buildLayerForFloor(
  runtime: StudioAppRuntime,
  floorLayerKey: any,
  layerFloorOptions: Record<string, any> = {},
) {
  const layerFloorRoot = runtime.appCtx.sceneRootNode,
    viewModelForLayer = runtime.appCtx.studioState,
    oe7 = runtime.appCtx.activeFloorId,
    nn7 = runtime.appCtx.sceneModelOrigin,
    sort8 = [...(runtime.appCtx.studioProject?.floors || [])].sort(
      (firstLayerFloor, secondLayerFloor) => firstLayerFloor.elevation - secondLayerFloor.elevation,
    )
  if (!layerFloorRoot || !sort8.length) return false
  try {
    for (const layerFloorRecord of sort8) {
      const layerFloorGroup = layerFloorRoot.children.find(
        (layerFloorChild: any) => layerFloorChild.userData?.floorId === layerFloorRecord.id,
      )
      if (!layerFloorGroup) return false
      ;(runtime.appCtx.sceneRootNode = layerFloorGroup),
        (runtime.appCtx.studioState = layerFloorRecord.scene),
        (runtime.appCtx.activeFloorId = layerFloorRecord.id),
        (runtime.appCtx.sceneModelOrigin = {
          x: finite2(layerFloorRecord.originX, 0),
          y: finite2(layerFloorRecord.originY, 0),
        }),
        runtime.buildLayerGroup(floorLayerKey, {
          ...layerFloorOptions,
          shadowRoot: layerFloorRoot,
        })
    }
  } finally {
    ;(runtime.appCtx.sceneRootNode = layerFloorRoot),
      (runtime.appCtx.studioState = viewModelForLayer),
      (runtime.appCtx.activeFloorId = oe7),
      (runtime.appCtx.sceneModelOrigin = nn7)
  }
  return (runtime.computeSceneExtent(), true)
}

export function uniqueFloorName(runtime: StudioAppRuntime, baseName: any, currentFloorId = '') {
  const set = new Set(
    (runtime.appCtx.studioProject?.floors || [])
      .filter((otherFloor: any) => otherFloor.id !== currentFloorId)
      .map((otherFloorName: any) => otherFloorName.name),
  )
  if (!set.has(baseName)) return baseName
  let num = 2
  for (; set.has(baseName + ' ' + num); ) num += 1
  return baseName + ' ' + num
}

export function hideFloorActionMenu(runtime: StudioAppRuntime) {
  ;(runtime.floorActionMenuElement.hidden = true), (runtime.appCtx.pendingFloorMenuId = '')
}

export function showFloorActionMenu(runtime: StudioAppRuntime, floorRow: any, menuOpenEvent: any) {
  runtime.appCtx.pendingFloorMenuId = floorRow.id
  const selector = runtime.floorActionMenuElement.querySelector('[data-floor-action="delete"]')
  ;(selector.disabled = runtime.appCtx.studioProject.floors.length <= 1),
    (runtime.floorActionMenuElement.hidden = false),
    (runtime.floorActionMenuElement.style.left = Math.min(menuOpenEvent.clientX, window.innerWidth - 116) + 'px'),
    (runtime.floorActionMenuElement.style.top = Math.min(menuOpenEvent.clientY, window.innerHeight - 118) + 'px')
}

export async function floorActionHandler(runtime: StudioAppRuntime, floorToDelete: any) {
  if (!floorToDelete || runtime.appCtx.studioProject.floors.length <= 1) return
  if (await confirmFloorDeletion(floorToDelete.name)) await confirmFloorDelete(runtime, floorToDelete)
}

async function confirmFloorDelete(runtime: StudioAppRuntime, floorToDelete?: any) {
  const deletedFloor =
    floorToDelete ||
    runtime.appCtx.studioProject.floors.find(
      (floorEntryMatch: { id?: string }) => floorEntryMatch.id === runtime.appCtx.pendingFloorDeleteId,
    )
  runtime.appCtx.pendingFloorDeleteId = ''
  if (!deletedFloor || runtime.appCtx.studioProject.floors.length <= 1) return
  const deletedFloorIndex = runtime.appCtx.studioProject.floors.findIndex(
    (floorIndexMatch: any) => floorIndexMatch.id === deletedFloor.id,
  )
  if (deletedFloorIndex < 0) return
  runtime.appCtx.studioProject.floors.splice(deletedFloorIndex, 1),
    runtime.appCtx.studioProject.floors.forEach((elevationFloor: any, floorOrderIndex: any) => {
      elevationFloor.elevation = floorOrderIndex * runtime.appCtx.studioProject.defaultFloorHeight
    })
  const nextActiveFloor =
    runtime.appCtx.studioProject.floors[Math.max(0, deletedFloorIndex - 1)] || runtime.appCtx.studioProject.floors[0]
  await runtime.selectFloor(nextActiveFloor.id, {
    persist: false,
  }),
    runtime.updateFloorPreviewButtons(),
    runtime.markDocumentDirty(),
    runtime.showToast('已删除“' + deletedFloor.name + '”。', 'success')
}

export function openFloorRenameDialog(runtime: StudioAppRuntime, floorToRename: any) {
  floorToRename &&
    ((runtime.appCtx.pendingFloorMenuId = floorToRename.id),
    (runtime.floorRenameInputElement.value = floorToRename.name),
    runtime.floorRenameDialogElement.showModal(),
    requestAnimationFrame(() => runtime.floorRenameInputElement.select()))
}

export function clearDropIndicator(runtime: StudioAppRuntime) {
  for (const dropIndicatorElement of runtime.floorListElement.querySelectorAll('.floor-row'))
    dropIndicatorElement.classList.remove('drop-before', 'drop-after'), delete dropIndicatorElement.dataset.dropPosition
}

export function moveFloorRow(runtime: StudioAppRuntime, draggedFloorId: any, targetFloorId: any, dropAfterFlag: any) {
  const reorderedFloors = reorderFloors2(
    runtime.appCtx.studioProject.floors,
    draggedFloorId,
    targetFloorId,
    dropAfterFlag,
    runtime.appCtx.studioProject.defaultFloorHeight,
  )
  if (reorderedFloors === runtime.appCtx.studioProject.floors) return
  const movedFloor = runtime.appCtx.studioProject.floors.find(
    (movedFloorMatch: any) => movedFloorMatch.id === draggedFloorId,
  )
  ;(runtime.appCtx.studioProject.floors = reorderedFloors),
    runtime.syncGlobalControls(),
    runtime.updateFloorPreviewButtons(),
    runtime.renderFloorList(),
    runtime.requestSceneRebuild({
      force: true,
    }),
    runtime.markDocumentDirty(),
    movedFloor && runtime.showToast('已调整“' + movedFloor.name + '”的楼层顺序。', 'success')
}

export function renderFloorList(runtime: StudioAppRuntime) {
  const ae2 = runtime.getActiveFloor(),
    activeFloorIndex = ae2
      ? runtime.appCtx.studioProject.floors.findIndex((activeFloorMatch: any) => activeFloorMatch.id === ae2.id)
      : -1,
    canAlignFloor = runtime.appCtx.studioProject.floors.length > 1 && activeFloorIndex > 0
  ;(runtime.alignFloorButton.hidden = !canAlignFloor),
    (runtime.alignFloorButton.disabled = !canAlignFloor || !ae2?.scene?.calibration),
    (runtime.alignFloorButton.textContent = ae2?.aligned ? '重新对齐' : '对齐楼层'),
    runtime.appCtx.alignmentState?.stage === 'reference'
      ? ((runtime.activeToolLabel.textContent = '楼层对齐 · 参照层'),
        (runtime.toolHelpElement.textContent =
          '点击' + runtime.appCtx.alignmentState.referenceFloor.name + '上的楼梯角、墙角或柱点；Esc 取消'))
      : runtime.appCtx.alignmentState?.stage === 'current' &&
        ((runtime.activeToolLabel.textContent = '楼层对齐 · 当前层'),
        (runtime.toolHelpElement.textContent = '点击' + ae2.name + '上的相同位置；系统会自动重合上下楼层'))
  /*
   * 楼层对齐状态挂到画布宿主上，供 CSS 决定「工具徽标要不要出现」。
   *
   * 3D 为主的布局里平面退成右栏副视图，那颗常驻的「选择工具」胶囊只是占地方
   * （副视图里工具组本来就隐藏，切过来时也强制回到选择工具），所以默认整块隐藏；
   * 但**对齐流程必须露出来**：那两个阶段除了这颗胶囊没有任何屏幕上的步骤提示。
   * 这里只写一个 data 属性，可见性完全交给 `studio-plan-secondary.css`，不在 JS 里改 style。
   *
   * 必须用 `delete` / 赋值 `'true'`：写成 `= ''` 会留下一个**空属性**，
   * CSS 的 `[data-floor-align]` 只判断「属性在不在」，空串照样命中 ——
   * 结果是徽标永远显示（实测这一版就是这样，display 一直是 flex）。
   */
  if (runtime.appCtx.alignmentState) runtime.planStageElement.dataset.floorAlign = 'true'
  else delete runtime.planStageElement.dataset.floorAlign
}

export async function selectFloor(
  runtime: StudioAppRuntime,
  targetFloorIdSelection: any,
  { persist: didFloorChange = false } = {},
) {
  const targetFloor = runtime.appCtx.studioProject?.floors.find(
    (floorLookup: any) => floorLookup.id === targetFloorIdSelection,
  )
  if (!targetFloor) return
  const selectionRequestId = ++runtime.appCtx.floorSelectionRequestId,
    tu2 = runtime.getPreviewFloorMode() === 'all' ? runtime.captureOverviewCamera() : null
  runtime.appCtx.alignmentState?.floorId !== targetFloor.id && (runtime.appCtx.alignmentState = null),
    (runtime.appCtx.activeFloorId = targetFloor.id),
    (runtime.appCtx.studioProject.activeFloorId = targetFloor.id),
    (runtime.appCtx.studioState = targetFloor.scene),
    (runtime.appCtx.activeLightGroupId = ''),
    runtime.refreshSelection(),
    runtime.refreshPreviewScene(),
    runtime.planPainter?.setTool(runtime.appCtx.activeToolName),
    (runtime.appCtx.previewEndPoint = null),
    // C5：切楼层不再清空撤销 / 重做栈（历史是跨楼层的文档补丁）。
    (runtime.appCtx.planView.rotation = runtime.appCtx.studioState.settings.planViewRotation),
    Promise.allSettled(runtime.preloadDefaultModels())
  const gu2 = runtime.loadBackgroundImage()
  runtime.isEmbeddedStage || (await gu2),
    !(
      selectionRequestId !== runtime.appCtx.floorSelectionRequestId || runtime.appCtx.activeFloorId !== targetFloor.id
    ) &&
      (runtime.refreshScopeItems(),
      runtime.renderFloorList(),
      runtime.resetView(),
      requestAnimationFrame(() => {
        if (
          !(
            selectionRequestId !== runtime.appCtx.floorSelectionRequestId ||
            runtime.appCtx.activeFloorId !== targetFloor.id
          )
        ) {
          if (runtime.getPreviewFloorMode() === 'all') {
            tu2 && runtime.applyCameraState(tu2, tu2.viewportAspect),
              runtime.syncCameraModeControls(runtime.getCameraMode()),
              runtime.syncCameraViewControls(runtime.getCameraView())
            return
          }
          if (runtime.appCtx.studioState.settings.fixedCameraView) {
            runtime.applyCameraSnapshot({
              recordChange: false,
              silent: true,
            })
            return
          }
          runtime.setCameraMode(runtime.getCameraMode(), {
            preserveView: false,
          }),
            runtime.updateCameraView()
        }
      }),
      didFloorChange && runtime.markDocumentDirty())
}

export async function copyFloor(runtime: StudioAppRuntime, sourceFloor: { id: string } | undefined) {
  if (!sourceFloor || runtime.isEmbeddedStage) return
  let copiedFloor: ReturnType<typeof createFloorCopy> | undefined
  try {
    copiedFloor = createFloorCopy(runtime.appCtx.studioProject.floors, sourceFloor.id, {
      newId: generateId,
      floorHeight: runtime.appCtx.studioProject.defaultFloorHeight,
    })
  } catch (copyError) {
    runtime.showToast(copyError instanceof Error ? copyError.message : '楼层复制失败。', 'error')
    return
  }
  if (!copiedFloor) return
  runtime.appCtx.studioProject.floors.push(copiedFloor)
  const floorSelection = runtime.selectFloor(copiedFloor.id, { persist: false })
  runtime.markDocumentDirty()
  runtime.updateFloorPreviewButtons()
  await floorSelection
  runtime.appCtx.activeFloorId === copiedFloor.id &&
    runtime.showToast(`已复制为“${copiedFloor.name}”，绘图位置保持一致，设备关联需重新配置。`, 'success')
  runtime.selectStudioTool('select')
}

export async function addNewFloor(runtime: StudioAppRuntime) {
  const newFloorRecord = createFloorRecord(runtime.studioDocumentDeps(), runtime.appCtx.studioProject.floors.length)
  ;(newFloorRecord.name = runtime.uniqueFloorName(newFloorRecord.name)),
    runtime.appCtx.studioProject.floors.push(newFloorRecord),
    runtime.updateFloorPreviewButtons(),
    await runtime.selectFloor(newFloorRecord.id, {
      persist: false,
    }),
    runtime.markDocumentDirty(),
    runtime.showToast('已新增“' + newFloorRecord.name + '”，导入并校准后会设置上下层参照点。', 'success'),
    runtime.selectStudioTool('select')
}

/**
 * 地面分区板与地暖盘管的**挂载器**。
 *
 * 与 `plan/floor-finish.ts` 的分工：那边只算规格（纯函数、可断言），
 * 这边唯一职责是把规格变成 three 对象并挂进场景根。
 *
 * ## 必须保持的三件事
 *
 * 1. **先隐藏整板再挂分区板**：两张面共面会 z-fighting，表现为地面持续闪烁；
 * 找不到整板时仍然挂分区板（宁可少一层阴影，也不要地面不出现）。
 * 2. **分区板带 `regionReceiverKind = 'floor'`**：与整板同标记，才不会被
 * 「导出 / 阴影」两条链路当成外来物体。
 * 3. **盘管用 `LineSegments` 而不是管子**：几十米管径做 TubeGeometry 会给每层增加
 * 数万三角面；一根 1.5px 的线在俯视里已经够辨识。
 *
 * ## 为什么用窄类型而不是宽类型转换
 *
 * three 由 `/static/vendor/...` 以原始 ES 模块导入，没有类型声明。用 `as` 直转宽类型
 * 会把「拼错类名」也放过去（运行期才炸），而本仓的宽类型棘轮只降不升。
 * 这里声明一个**只含用到成员**的接口，拼错会当场编译失败。
 */

/** 盘管离地高度（米）：略高于地面板，避免与板共面闪烁。 */
const HEATING_LIFT = 0.004

/** 盘管颜色（橙红，与「供热」语义一致）。 */
const HEATING_COLOR = 0xd4622a

/** 平面点（`{x, y}`，与 `FloorPoint` 同形）。 */
type PlanPt = { x: number; y: number }
type ThreeColor = { clone: () => ThreeColor; multiplyScalar: (scale: number) => ThreeColor }
/** three 对象里本模块用到的成员。 */
type ThreeObject = {
  visible: boolean
  name: string
  position: { set: (x: number, y: number, z: number) => void }
  rotation: { x: number; y: number; z: number }
  userData: Record<string, unknown>
  children: ThreeObject[]
  traverse: (visitor: (child: ThreeObject) => void) => void
  add: (...children: ThreeObject[]) => void
  remove: (...children: ThreeObject[]) => void
}
type ThreeShape = {
  moveTo: (x: number, y: number) => void
  lineTo: (x: number, y: number) => void
  closePath: () => void
  holes: ThreeShape[]
}
type ThreeGeometry = { dispose: () => void; setAttribute: (name: string, attribute: unknown) => void }

type ThreeNamespace = {
  Group: new () => ThreeObject
  Mesh: new (geometry: ThreeGeometry, material: unknown) => ThreeObject
  LineSegments: new (geometry: ThreeGeometry, material: unknown) => ThreeObject
  Shape: new () => ThreeShape
  ShapeGeometry: new (shape: ThreeShape, curveSegments?: number) => ThreeGeometry
  BufferGeometry: new () => ThreeGeometry
  Float32BufferAttribute: new (array: number[], itemSize: number) => unknown
  LineBasicMaterial: new (options: { color: number; transparent?: boolean; opacity?: number }) => unknown
  MeshStandardMaterial: new (options: { color: ThreeColor | number; roughness: number; metalness: number }) => unknown
  Color: new (color: unknown) => ThreeColor
}

const three = ns as unknown as ThreeNamespace

/** 分区板材质参数（由 `plan/floor-finish.ts` 产出）。 */
export type FloorRegionMaterialParams = { brightness: number; roughness: number }

/**
 * 分区板材质工厂。
 *
 * 用整板同款基础色乘上分区的明度系数 —— 换贴图会在相邻分区之间错位（木纹对不上），
 * 只调明度在视觉上等价于「同一批木料的不同深浅」。
 *
 * 明度当**比值**用并逐通道夹到 1。纯 `multiplyScalar` 在亮基色（瓷砖）上会把
 * 砖缝一起推成白色、纹理消失；夹取后亮基色在 +20 档只是「不再更亮」，砖缝保留。
 * 贴图仍然参与（`color` 与 `map` 相乘），所以木纹/砖缝不会丢。
 */
export function createFloorRegionMaterialFactory(baseColor: unknown) {
  const color = new three.Color(baseColor)
  return (params: FloorRegionMaterialParams) => {
    // three 的 shim 只声明了 Color 的构造，取通道要放宽到结构类型；这里不引入 any。
    const tonedColor = color.clone().multiplyScalar(params.brightness) as unknown as {
      r: number
      g: number
      b: number
    }
    tonedColor.r = Math.min(1, tonedColor.r)
    tonedColor.g = Math.min(1, tonedColor.g)
    tonedColor.b = Math.min(1, tonedColor.b)
    return new three.MeshStandardMaterial({
      color: tonedColor as unknown as ThreeColor,
      roughness: params.roughness,
      metalness: 0,
    })
  }
}

export type MountFloorRegionOptions = {
  /** 场景根（通常 `appCtx.sceneRootNode`）。 */
  root: ThreeObject | null | undefined
  /** 当前楼层记录（含 `floorRegions` / `floorFinishTones` / `underfloorHeating`）。 */
  floorRecord: FloorRenderRecord | null | undefined
  /** 场景风格（只影响 `theme` 铺面的明度）。 */
  sceneStyle?: string
  /** 平面点 → 世界坐标。 */
  toWorld: (point: PlanPt) => { x: number; z: number }
  /** 地面板顶面的世界高度（米）。 */
  floorSurfaceY: number
  /** 材质工厂：给参数、出 MeshStandardMaterial（由宿主注入，复用其基础色）。 */
  createMaterial: (params: FloorRegionMaterialParams) => unknown
}

/** 宿主上下文里本模块用到的部分。 */
type FloorSceneAppCtx = {
  sceneRootNode?: ThreeObject | null
  activeFloorId?: string
  sceneStyle?: unknown
  studioProject?: { floors?: ReadonlyArray<{ id?: string } & FloorRenderRecord> }
}

/**
 * 宿主适配：从编辑器上下文取「当前楼层记录 + 场景根 + 风格」。
 *
 * 两个调用点（`buildStudioScene` 单层 / `buildArchitectureLayer` 多层）都用它，
 * 避免各自推导一遍楼层记录 —— 推导写两遍必然会在某次重构后不一致。
 */
export function mountFloorRegionVisualsForScene(options: {
  appCtx: FloorSceneAppCtx
  toWorld: (point: PlanPt) => { x: number; z: number }
  floorSurfaceY: number
  floorColor: unknown
}): ThreeObject | null {
  const { appCtx, toWorld, floorSurfaceY, floorColor } = options
  const floorRecord = (appCtx.studioProject?.floors || []).find(
    (floorCandidate) => floorCandidate.id === appCtx.activeFloorId,
  )
  return mountFloorRegionVisuals({
    root: appCtx.sceneRootNode,
    floorRecord,
    sceneStyle: String(appCtx.sceneStyle || 'default'),
    toWorld,
    floorSurfaceY,
    createMaterial: createFloorRegionMaterialFactory(floorColor),
  })
}

/**
 * 挂载分区板与盘管。
 *
 * 返回挂上的分组（没有手工分区时返回 `null`，调用方什么都不要做）。
 * 挂之前会清掉上一轮的同类节点 —— 重建楼层时不能叠加。
 */
export function mountFloorRegionVisuals(options: MountFloorRegionOptions): ThreeObject | null {
  const { root, floorRecord, sceneStyle = 'default', toWorld, floorSurfaceY, createMaterial } = options
  if (!root) return null

  disposePreviousVisuals(root)

  const plates = resolveFloorRegionPlates(floorRecord, sceneStyle)
  if (!plates) {
    // 关键：没有手工分区时把整板**显回来**。只藏不显会让「删掉全部分区」变成地面消失。
    setWholeFloorPlateVisible(root, true)
    return null
  }

  // 整板退场：分区板会覆盖同一块地面，留着就是闪烁。
  setWholeFloorPlateVisible(root, false)

  const group = new three.Group()
  group.userData.floorRegionPlates = true
  group.name = 'floor-region-plates'
  for (const plate of plates) {
    const mesh = buildPlateMesh(plate, toWorld, floorSurfaceY, createMaterial)
    if (mesh) {
      // 地面分区按铺面类型挂主题槽：木地板 / 瓷砖石材各一槽。
      // 单块板一份材质（`createMaterial` 每板新建），所以按板打标记不会串色。
      tagMaterialThemeSlot(
        (mesh as unknown as { material?: object }).material,
        plate.finish === 'tile' ? 'floorTile' : 'floorWood',
      )
      group.add(mesh)
    }
  }
  const coils = buildHeatingGroup(floorRecord, toWorld, floorSurfaceY)
  if (coils) group.add(coils)
  root.add(group)
  return group
}

/** 拆掉上一轮挂的节点（分层重建 / 切楼层都会走到这里）。 */
function disposePreviousVisuals(root: ThreeObject): void {
  for (const staleNode of [...root.children]) {
    const isOurs = staleNode.userData?.floorRegionPlates === true || staleNode.userData?.underfloorHeating === true
    if (!isOurs) continue
    root.remove(staleNode)
    disposeOwnedResources(staleNode)
  }
}

/** 只释放本模块自己 new 的几何 / 材质（分区板材质可能共享贴图）。 */
function disposeOwnedResources(node: ThreeObject): void {
  node.traverse((child) => {
    ;(child as unknown as { geometry?: ThreeGeometry }).geometry?.dispose?.()
    if (child.userData?.floorRegionPlate !== true && child.userData?.underfloorHeating !== true) return
    ;(child as unknown as { material?: { dispose?: () => void } }).material?.dispose?.()
  })
}

/** 整板显隐（保留节点：关掉分区后要能原样显回来）。 */
function setWholeFloorPlateVisible(root: ThreeObject, visible: boolean): void {
  for (const node of root.children) {
    if (node.userData?.regionReceiverKind === 'floor') node.visible = visible
  }
  root.userData.floorRegionPlatesActive = !visible
}

function buildPlateMesh(
  plate: { outline: PlanPt[]; holes: PlanPt[][]; params: FloorRegionMaterialParams },
  toWorld: (point: PlanPt) => { x: number; z: number },
  floorSurfaceY: number,
  createMaterial: (params: FloorRegionMaterialParams) => unknown,
): ThreeObject | null {
  const shape = ringToShape(plate.outline, toWorld)
  if (!shape) return null
  for (const hole of plate.holes) {
    const holePath = ringToShape(hole, toWorld)
    if (holePath) shape.holes.push(holePath)
  }
  const mesh = new three.Mesh(new three.ShapeGeometry(shape, 1), createMaterial(plate.params))
  // 与整板同姿态：XZ 平面、顶面抬到地面高度。
  mesh.rotation.x = Math.PI / 2
  mesh.position.set(0, floorSurfaceY, 0)
  mesh.userData.regionReceiverKind = 'floor'
  mesh.userData.exportRole = 'plan'
  mesh.userData.floorRegionPlate = true
  return mesh
}

/** 平面环 → three.Shape（`Shape` 用 xy，映射到世界 xz）。 */
function ringToShape(ring: readonly PlanPt[], toWorld: (point: PlanPt) => { x: number; z: number }): ThreeShape | null {
  if (!Array.isArray(ring) || ring.length < 3) return null
  const shape = new three.Shape()
  ring.forEach((point, index) => {
    const world = toWorld(point)
    if (index === 0) shape.moveTo(world.x, world.z)
    else shape.lineTo(world.x, world.z)
  })
  shape.closePath()
  return shape
}

/** 盘管分组（没有可画的段时返回 `null`）。 */
function buildHeatingGroup(
  floorRecord: FloorRenderRecord | null | undefined,
  toWorld: (point: PlanPt) => { x: number; z: number },
  floorSurfaceY: number,
): ThreeObject | null {
  const polylines = resolveHeatingPolylines(floorRecord, toWorld)
  if (!shouldRenderHeating(floorRecord, polylines.length)) return null
  const positions = heatingPositions(polylines, floorSurfaceY)
  if (positions.length === 0) return null
  const geometry = new three.BufferGeometry()
  geometry.setAttribute('position', new three.Float32BufferAttribute(positions, 3))
  const lines = new three.LineSegments(
    geometry,
    new three.LineBasicMaterial({ color: HEATING_COLOR, transparent: true, opacity: 0.72 }),
  )
  lines.userData.underfloorHeating = true
  lines.userData.exportRole = 'plan'
  lines.name = 'underfloor-heating'
  return lines
}

/** 折线 → 顶点数组（每两段一条线段）。 */
function heatingPositions(polylines: readonly HeatingPolyline[], floorSurfaceY: number): number[] {
  const positions: number[] = []
  for (const polyline of polylines) {
    const [start, end] = polyline.points
    if (!start || !end) continue
    positions.push(start.x, floorSurfaceY + HEATING_LIFT, start.z, end.x, floorSurfaceY + HEATING_LIFT, end.z)
  }
  return positions
}

/**
 * 墙面家具预览的**批处理收尾**（`studio-wall-preview.js`）。
 *
 * ## 这个模块解决什么
 *
 * 挂墙家具（电视、壁挂空调、装饰画、壁灯…）在同一次装配里会被合批成 InstancedMesh。
 * 合批后同一批内所有实例共享一个 draw call，但它带来两个副作用：
 *
 * 1. **透明件失去稳定顺序**：合批把「先画不透明、后画透明」的绘制顺序抹平了，
 * 相邻两帧可能换上不同的顺序 —— 表现为玻璃面板闪烁（z-fighting 的邻居）。
 * three 对透明物体按 `renderOrder` / `id` 排序，我们给每件透明/透射网格写一个
 * **小数排序键**（`userData.studioEditorSortId`），键落在「本批最大 id 之上」，
 * 既不打乱不透明件，又让透明件在批内顺序确定。
 * 2. **批次可能漏件**：合批是按签名分组的，签名算错或可见性判断不一致时会静默漏掉
 * 一件。`planWallFurniture` 先做一次「声明参与合批的每一件都被覆盖」的校验，
 * 不满足就返回 `null`，调用方保持原状（宁可少一次优化，也不能让家具消失）。
 *
 * ## 与上游的两处有意差异
 *
 * - 上游还会重排 `root.children`（把批次与单品按固定顺序重挂）。本项目的图层顺序
 * 由 `scene-layers.ts` 统一管理（灯光/地面/墙体/物品各有固定层），在此重排会把
 * 层序打乱，因此只写排序键、不动 children。
 * - 上游的 `rebaseWallBatches`（墙体平移后按缓存原点重定位实例）在本项目**不需要**：
 * 墙体变动走整层重建（`scene-rebuild.ts`），批处理不复用，没有跨编辑累积漂移。
 *
 * ## 为什么类型这么窄
 *
 * 本模块只碰 three 的三样东西：`userData`、`material`、`traverse`。用窄接口而不是
 * 宽泛类型，既是门禁要求（宽类型棘轮只许下降），也顺手把「读哪个字段」写清楚了。
 */

/** 参与合批的节点标记（`scene-layers.ts` 写入）。 */
const ITEM_MODEL_LAYER = 'items'

/** three 的 Object3D 在本模块里被用到的部分。 */
export type SceneNodeLike = {
  id?: unknown
  userData?: Record<string, unknown> | null
  material?: unknown
  traverse?: (visit: (node: SceneNodeLike) => void) => void
}

/** 材质里只关心「是否透明 / 是否有透射」。 */
type MaterialLike = { transparent?: unknown; transmission?: unknown }

function isTransparentMesh(node: SceneNodeLike): boolean {
  const material = node.material
  if (!material) return false
  const list: unknown[] = Array.isArray(material) ? material : [material]
  return list.some((entry) => {
    const candidate = entry as MaterialLike | null | undefined
    return candidate?.transparent === true || Number(candidate?.transmission) > 0
  })
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : []
}

/** 节点覆盖的物品 id（合批节点用 `instanceItemIds`，单品用 `studioEditorItemId`）。 */
function coveredItemIds(node: SceneNodeLike): string[] {
  const userData = node.userData
  if (!userData) return []
  const instanceIds = stringList(userData.instanceItemIds)
  if (instanceIds.length) return instanceIds
  const ranges = userData.studioEditorItemRanges
  if (Array.isArray(ranges) && ranges.length) {
    return ranges
      .map((range) => (range && typeof range === 'object' ? String((range as { id?: unknown }).id ?? '') : ''))
      .filter(Boolean)
  }
  const single = userData.studioEditorItemId
  return typeof single === 'string' && single ? [single] : []
}

export type WallFurniturePlan = {
  /** 被节点覆盖的物品 id。 */
  ids: Set<string>
  /** 参与收尾的节点（物品层）。 */
  nodes: Set<SceneNodeLike>
  /** 合批节点本身。 */
  batches: SceneNodeLike[]
}

/**
 * 校验「声明参与合批的每一件都被某个节点覆盖」。
 *
 * @param root 场景根（内部按 `modelLayer === 'items'` 收集节点；合批节点可能在更深
 *   的层级，所以用 `traverse` 而不是只看 children）
 * @param visibleIds 本次声明要参与合批的物品 id
 * @returns 覆盖完整时返回计划；缺件/无可见件时返回 `null`（调用方保持原状）
 */
export function planWallFurniture(root: unknown, visibleIds: Iterable<string>): WallFurniturePlan | null {
  const wanted = new Set(Array.from(visibleIds, String).filter(Boolean))
  const sceneRoot = root as SceneNodeLike | null | undefined
  if (!wanted.size || typeof sceneRoot?.traverse !== 'function') return null
  const ids = new Set<string>()
  const covered = new Set<SceneNodeLike>()
  const batches: SceneNodeLike[] = []
  let hasProxy = false
  sceneRoot.traverse((node) => {
    const userData = node?.userData
    if (!userData) return
    // 选择代理不是真实家具：一旦混进来就不能按批次算顺序。
    if (userData.studioEditorSelectionProxy) hasProxy = true
    if (userData.modelLayer !== ITEM_MODEL_LAYER) return
    const nodeIds = coveredItemIds(node)
    if (!nodeIds.length) return
    for (const id of nodeIds) ids.add(id)
    covered.add(node)
    if (userData.instanceItemIds || userData.studioEditorItemRanges) batches.push(node)
  })
  if (hasProxy) return null
  for (const id of wanted) if (!ids.has(id)) return null
  return { ids, nodes: covered, batches }
}

/**
 * 给透明/透射网格写稳定排序键。
 *
 * 排序键取「本批最大对象 id + 名次比例」，因此：
 * - 一定大于该批内任何不透明件（不改变不透明件的先后）；
 * - 相邻透明件之间保持 1/(n+1) 的间距，后续插入还有空间。
 *
 * @returns 写入了多少个排序键（0 表示没有透明件或覆盖不完整）
 */
export function finishWallFurniture(root: unknown, visibleIds: Iterable<string>): number {
  const plan = planWallFurniture(root, visibleIds)
  if (!plan) return 0
  const transparent: SceneNodeLike[] = []
  let maxId = 0
  for (const node of plan.nodes) {
    node.traverse?.((mesh) => {
      maxId = Math.max(maxId, Number(mesh?.id ?? 0))
      if (mesh?.material && isTransparentMesh(mesh)) transparent.push(mesh)
    })
  }
  if (!transparent.length) return 0
  transparent.sort((left, right) => Number(left.id ?? 0) - Number(right.id ?? 0))
  const count = transparent.length
  transparent.forEach((mesh, index) => {
    const userData = (mesh.userData ??= {})
    userData.studioEditorSortId = maxId + (index + 1) / (count + 1)
  })
  return count
}

export function syncGlobalControls(runtime: StudioAppRuntime) {
  if (runtime.appCtx.studioProject) {
    runtime.floorListElement.replaceChildren()
    for (const floorRowRecord of runtime.appCtx.studioProject.floors) {
      const element = document.createElement('div')
      ;(element.className =
        'floor-row' +
        (floorRowRecord.id === runtime.appCtx.activeFloorId ? ' active' : '') +
        (floorRowRecord.aligned ? '' : ' unaligned')),
        (element.dataset.floorId = floorRowRecord.id),
        (element.draggable = true),
        element.setAttribute(
          'aria-label',
          floorRowRecord.name +
            '，' +
            (floorRowRecord.id === runtime.appCtx.activeFloorId ? '当前楼层，' : '') +
            '长按拖动排序，右键可复制、重命名或删除',
        )
      let isFloorDropAfter = false,
        longPressTimeoutId: any = null
      const cancelLongPress = () => {
        longPressTimeoutId && clearTimeout(longPressTimeoutId),
          (longPressTimeoutId = null),
          (isFloorDropAfter = false),
          element.classList.remove('drag-ready')
      }
      element.addEventListener('pointerdown', (pointerDownEvent) => {
        pointerDownEvent.button !== 0 ||
          (pointerDownEvent.target instanceof Element && pointerDownEvent.target.closest('button')) ||
          (cancelLongPress(),
          (longPressTimeoutId = setTimeout(() => {
            ;(longPressTimeoutId = null), (isFloorDropAfter = true), element.classList.add('drag-ready')
          }, 280)))
      }),
        element.addEventListener('pointerup', cancelLongPress),
        element.addEventListener('pointercancel', cancelLongPress),
        element.addEventListener('dragstart', (dragStartEvent) => {
          if (!isFloorDropAfter) {
            dragStartEvent.preventDefault(), cancelLongPress()
            return
          }
          ;(runtime.appCtx.movingFloorId = floorRowRecord.id),
            element.classList.remove('drag-ready'),
            element.classList.add('dragging'),
            (dragStartEvent.dataTransfer!.effectAllowed = 'move'),
            dragStartEvent.dataTransfer!.setData('application/x-homeos-floor', floorRowRecord.id)
        }),
        element.addEventListener('dragend', () => {
          ;(runtime.appCtx.movingFloorId = ''),
            element.classList.remove('dragging'),
            cancelLongPress(),
            runtime.clearDropIndicator()
        }),
        element.addEventListener('dragover', (dragOverEvent) => {
          if (!runtime.appCtx.movingFloorId || runtime.appCtx.movingFloorId === floorRowRecord.id) return
          dragOverEvent.preventDefault(), runtime.clearDropIndicator()
          const isDropAfterPointer =
            dragOverEvent.clientY >= element.getBoundingClientRect().top + element.getBoundingClientRect().height / 2
          ;(element.dataset.dropPosition = isDropAfterPointer ? 'after' : 'before'),
            element.classList.add(isDropAfterPointer ? 'drop-after' : 'drop-before'),
            dragOverEvent.dataTransfer && (dragOverEvent.dataTransfer.dropEffect = 'move')
        }),
        element.addEventListener('drop', (dropEvent) => {
          if (!runtime.appCtx.movingFloorId || runtime.appCtx.movingFloorId === floorRowRecord.id) return
          dropEvent.preventDefault()
          const rr2 = runtime.appCtx.movingFloorId,
            isDropPositionAfter = element.dataset.dropPosition === 'after'
          ;(runtime.appCtx.movingFloorId = ''),
            runtime.clearDropIndicator(),
            runtime.moveFloorRow(rr2, floorRowRecord.id, isDropPositionAfter)
        })
      const floorSwitchButton = document.createElement('button')
      ;(floorSwitchButton.type = 'button'),
        (floorSwitchButton.textContent = floorRowRecord.id === runtime.appCtx.activeFloorId ? '●' : '○'),
        (floorSwitchButton.title = '切换到' + floorRowRecord.name),
        floorSwitchButton.addEventListener('click', (switchClickEvent) => {
          switchClickEvent.stopPropagation(),
            runtime.selectFloor(floorRowRecord.id, {
              persist: true,
            })
        })
      const floorNameLabel = document.createElement('span')
      ;(floorNameLabel.textContent = floorRowRecord.name),
        (floorNameLabel.title = '长按后拖动可调整楼层顺序，右键可复制、重命名或删除楼层')
      const floorStatusNote = document.createElement('small'),
        floorRowIndex = runtime.appCtx.studioProject.floors.findIndex(
          (floorIndexEntry: any) => floorIndexEntry.id === floorRowRecord.id,
        )
      ;(floorStatusNote.textContent = floorRowIndex === 0 ? '基准' : floorRowRecord.aligned ? '已对齐' : '待对齐'),
        element.addEventListener('click', () => {
          runtime.selectFloor(floorRowRecord.id, {
            persist: true,
          })
        }),
        element.addEventListener('contextmenu', (rowActionMenuEvent) => {
          rowActionMenuEvent.preventDefault(), runtime.showFloorActionMenu(floorRowRecord, rowActionMenuEvent)
        }),
        element.append(floorSwitchButton, floorNameLabel, floorStatusNote),
        runtime.floorListElement.append(element)
    }
    runtime.renderFloorList()
  }
}

export function requestSceneRebuild(runtime: StudioAppRuntime, rebuildOptions: SceneRebuildOptions = {}) {
  if (typeof runtime.appCtx.isSceneStillLoading < 'u' && runtime.appCtx.isSceneStillLoading) {
    runtime.assetLoaderState.revision++
    return
  }
  const isForcedRebuild = rebuildOptions.force === true,
    isExternalOnlyRebuild = rebuildOptions.externalModelsOnly === true,
    scope =
      typeof rebuildOptions.scope === 'string' && ['items', 'lights', 'architecture'].includes(rebuildOptions.scope)
        ? rebuildOptions.scope
        : 'all'
  if (!runtime.getPreviewSyncMode() && !isForcedRebuild) {
    rebuildOptions.transient !== true && (runtime.appCtx.isSceneDirty = true), runtime.refreshPreviewSync()
    return
  }
  isForcedRebuild
    ? ((runtime.appCtx.isMaterialPrecompilePending = true),
      isExternalOnlyRebuild || (runtime.dirtyFloorIdSet.add('all'), (runtime.appCtx.hasAllFloorsSelected = true)))
    : (runtime.dirtyFloorIdSet.add(scope), scope === 'all' && (runtime.appCtx.hasAllFloorsSelected = true)),
    isExternalOnlyRebuild && (runtime.appCtx.isRuntimeWarmupDone = true),
    rebuildOptions.precompile === true && (runtime.appCtx.isRendererLost = true),
    rebuildOptions.preserveLightCache !== true && (runtime.appCtx.isLightCachePreserved = true),
    !runtime.appCtx.isPrecompileBlocked &&
      ((runtime.appCtx.isPrecompileBlocked = true),
      requestAnimationFrame(() => {
        if (
          ((runtime.appCtx.isPrecompileBlocked = false),
          runtime.appCtx.isWindowHidden && !runtime.appCtx.isMaterialPrecompilePending)
        )
          return
        const wl4 = runtime.getPreviewSyncMode() || runtime.appCtx.isMaterialPrecompilePending
        if (((runtime.appCtx.isMaterialPrecompilePending = false), !wl4)) {
          ;(runtime.appCtx.isSceneDirty = true), runtime.refreshPreviewSync()
          return
        }
        const rebuildScopeSet = new Set(runtime.dirtyFloorIdSet)
        runtime.dirtyFloorIdSet.clear()
        const yl5 = runtime.appCtx.hasAllFloorsSelected || rebuildScopeSet.has('all')
        runtime.appCtx.hasAllFloorsSelected = false
        const shouldPreserveLightCacheOnRebuild = !runtime.appCtx.isLightCachePreserved
        runtime.appCtx.isLightCachePreserved = false
        const Hr2 = typeof runtime.appCtx.isRuntimeWarmupDone < 'u' && runtime.appCtx.isRuntimeWarmupDone
        typeof runtime.appCtx.isRuntimeWarmupDone < 'u' && (runtime.appCtx.isRuntimeWarmupDone = false),
          typeof runtime.stageLoadTiming == 'function' && runtime.stageLoadTiming('rebuild-start'),
          Hr2 &&
          !yl5 &&
          !rebuildScopeSet.has('architecture') &&
          !rebuildScopeSet.has('lights') &&
          runtime.appCtx.sceneRootNode?.children?.length
            ? (runtime.getPreviewFloorMode() === 'all'
                ? runtime.buildLayerForFloor('items', {
                    preserveLightCache: false,
                  })
                : (runtime.buildFloorAtIndex(new Set(['items']), {
                    preserveLightCache: false,
                  }),
                  true)) ||
              runtime.rebuildFloorLayers({
                preserveLightCache: shouldPreserveLightCacheOnRebuild,
              })
            : yl5 || !runtime.appCtx.studioState.walls.length
              ? runtime.rebuildFloorLayers({
                  preserveLightCache: shouldPreserveLightCacheOnRebuild,
                })
              : runtime.buildFloorAtIndex(rebuildScopeSet, {
                  preserveLightCache: shouldPreserveLightCacheOnRebuild,
                  allowTransforms: !Hr2 && rebuildScopeSet.size === 1 && rebuildScopeSet.has('items'),
                }),
          typeof runtime.stageLoadTiming == 'function' && runtime.stageLoadTiming('rebuild-end')
        const zd2 = runtime.appCtx.isRendererLost
        ;(runtime.appCtx.isRendererLost = false),
          runtime.updateExternalModelDataset(),
          (zd2 || runtime.collectSharedMaterials().length) && runtime.scheduleExternalPrecompile(),
          (runtime.appCtx.isSceneDirty = false),
          runtime.refreshPreviewSync()
      }))
}

export function getSceneContentBounds(runtime: StudioAppRuntime) {
  return sceneContentBounds2(runtime.appCtx.studioState)
}

export function computeCourtyardBounds(runtime: StudioAppRuntime, { physicalStack: isPhysicalStack = false } = {}) {
  if (!runtime.appCtx.studioProject?.floors?.length) return null
  const isAllFloors = runtime.getPreviewFloorMode() === 'all',
    sort4 = isAllFloors
      ? [...runtime.appCtx.studioProject.floors].sort((floorA, floorB) => floorA.elevation - floorB.elevation)
      : runtime.appCtx.studioProject.floors.filter(
          (isPhysicalStackFloorMatch: any) => isPhysicalStackFloorMatch.id === runtime.appCtx.activeFloorId,
        )
  if (
    !sort4.some((isPhysicalStackFloorCandidate: any) =>
      isPhysicalStackFloorCandidate.scene.items.some(isCourtyardDrawing2),
    )
  )
    return null
  const courtyardBoundsBox = new ns2.Box3(),
    floorGapMeters = runtime.appCtx.pendingRuntimeSettings
      ? finite2(runtime.appCtx.studioProject.exportFloorGap, 3)
      : finite2(runtime.appCtx.studioProject.previewFloorGap, 3)
  return (
    sort4.forEach((isPhysicalStackFloorEntry: any, isPhysicalStackFloorIndex: any) => {
      const isPhysicalStackPixelsPerMeter = isPhysicalStackFloorEntry.scene.calibration?.pixelsPerMeter || 100,
        isPhysicalStackFloorModelOrigin = sceneModelOrigin2(isPhysicalStackFloorEntry.scene, isPhysicalStackFloorEntry),
        floorElevationOffset = isAllFloors
          ? isPhysicalStack
            ? isPhysicalStackFloorEntry.elevation - sort4[0].elevation
            : isPhysicalStackFloorIndex * floorGapMeters
          : 0,
        maxCourtyardHeight = Math.max(
          0,
          ...isPhysicalStackFloorEntry.scene.walls.map((isPhysicalStackWallEntry: any) =>
            finite2(isPhysicalStackWallEntry.height, isPhysicalStackFloorEntry.scene.settings?.wallHeight || 2.8),
          ),
          ...isPhysicalStackFloorEntry.scene.items
            .filter(isCourtyardDrawing2)
            .map(
              (courtyardLevelDrawing: any) =>
                finite2(courtyardLevelDrawing.elevation, 0) + finite2(courtyardLevelDrawing.height, 0),
            ),
        )
      for (const courtyardBoundaryPoint of courtyardBoundaryPoints2(
        isPhysicalStackFloorEntry.scene,
        isPhysicalStackPixelsPerMeter,
      )) {
        const $a4 = isAllFloors
          ? runtime.planToWorldPoint(isPhysicalStackFloorEntry, courtyardBoundaryPoint)
          : {
              x: (courtyardBoundaryPoint.x - isPhysicalStackFloorModelOrigin.x) / isPhysicalStackPixelsPerMeter,
              z: (courtyardBoundaryPoint.y - isPhysicalStackFloorModelOrigin.y) / isPhysicalStackPixelsPerMeter,
            }
        courtyardBoundsBox.expandByPoint(new ns2.Vector3($a4.x, floorElevationOffset, $a4.z)),
          courtyardBoundsBox.expandByPoint(new ns2.Vector3($a4.x, floorElevationOffset + maxCourtyardHeight, $a4.z))
      }
    }),
    courtyardBoundsBox.isEmpty() ? null : courtyardBoundsBox
  )
}

export function createFloorMaterial(runtime: StudioAppRuntime) {
  const yt5 = runtime.backgroundSettings(),
    floorMaterial = new ns2.MeshStandardMaterial({
      color: yt5.floor,
      roughness: 0.96,
      metalness: 0,
      emissive: yt5.floor,
      emissiveIntensity: 0.025,
    })
  // 材质主题：整块楼板同时对应「室内木地板 / 瓷砖石材」两个槽。
  // 没有手工分区的户型只有这一块整板，而文档里并不存在「整层铺面类型」这个字段，
  // 所以按「主槽 floorWood + 备选 floorTile」标记，由主题里实际改过的那个槽决定
  // （见 `material-theme-batches` 的备选槽选择）。只标 floorWood 会让选瓷砖地面完全没反应。
  tagMaterialThemeSlot(floorMaterial, 'floorWood')
  floorMaterial.userData.hbMaterialSlotAlternatives = ['floorTile']
  return (decorateWarmFloor2(floorMaterial, yt5), floorMaterial)
}

/**
 * Q01/Q03：场景就绪后的着色器 idle fill + 近场 lite→full 调度。
 *
 * 从 `waitForSceneReady` 拆出，压 `scene-layers-and-floor-build` 行数。
 */

type WarmupRuntime = Parameters<typeof scheduleNearbyModelUpgradesAfterReady>[0]['runtime']

/** 可见优先预编译 → idle fill → 近场模型升级。 */
export async function completeSceneReadyWarmup(params: {
  runtime: WarmupRuntime
  floors: Parameters<typeof precompileShaderPrograms>[0]
  scene: Parameters<typeof precompileShaderPrograms>[1]
  camera: Parameters<typeof precompileShaderPrograms>[2]
  sceneRoot: unknown
  isSceneStable: () => boolean
}): Promise<void> {
  const { runtime, floors, scene, camera, sceneRoot, isSceneStable } = params
  try {
    // Q01：可见优先 → 尽快让出首帧；非可见 program 交给 idle fill。
    await precompileShaderPrograms(floors, scene, camera, isSceneStable, {
      visibleOnly: true,
      pollInterval: 16,
      budgetMs: visiblePrecompileBudgetMs,
    })
  } catch {
    /* 着色器预编译是预热优化：失败时退回按需编译，不影响渲染正确性 */
  }
  scheduleIdleShaderPrecompileFill(floors, scene, camera, isSceneStable)
  // Q03：首帧后闲时对近场 lite→full（聚焦类型若有则优先）
  scheduleNearbyModelUpgradesAfterReady({
    runtime,
    isSceneStable,
    camera,
    sceneRoot,
  })
}

export async function waitForSceneRevision(runtime: StudioAppRuntime) {
  const sceneAtStart = runtime.appCtx.studioProject,
    rootAtStart = runtime.appCtx.sceneRootNode,
    isSceneRevisionCurrent = () =>
      !runtime.assetLoaderState.disposed &&
      sceneAtStart === runtime.appCtx.studioProject &&
      rootAtStart === runtime.appCtx.sceneRootNode
  for (; isSceneRevisionCurrent(); ) {
    const revision = runtime.assetLoaderState.revision,
      bg2 = runtime.buildFloorsAsync()
    try {
      let shouldWaitForScene = false
      for (; isSceneRevisionCurrent() && revision === runtime.assetLoaderState.revision; ) {
        if (bg2.next().done) {
          shouldWaitForScene = true
          break
        }
        await new Promise(requestAnimationFrame)
      }
      if (shouldWaitForScene)
        return (
          (runtime.appCtx.isSceneStillLoading = false),
          runtime.updateExternalModelDataset(),
          runtime.scheduleExternalPrecompile(),
          (runtime.appCtx.isSceneDirty = false),
          runtime.refreshPreviewSync(),
          true
        )
    } finally {
      bg2.return()
    }
  }
  return false
}

export async function waitForSceneReady(runtime: StudioAppRuntime, sceneWaitTimeout: any = null) {
  if (!runtime.isEmbedStageMode || !runtime.appCtx.regionLightController || !runtime.appCtx.threeRenderer) return
  const sceneSnapshotRef = runtime.appCtx.sceneRootNode,
    floorsSnapshotRef = runtime.appCtx.threeRenderer,
    ue3 = runtime.appCtx.threeScene,
    cameraSnapshotRef = runtime.appCtx.threeCamera,
    Gt2 = runtime.appCtx.sceneRevisionCount,
    isSceneStable = () =>
      !runtime.assetLoaderState.disposed &&
      !runtime.appCtx.isDisposed &&
      !document.hidden &&
      runtime.appCtx.isHighDetailQuality &&
      runtime.appCtx.sceneRootNode === sceneSnapshotRef &&
      runtime.appCtx.threeRenderer === floorsSnapshotRef &&
      runtime.appCtx.threeScene === ue3 &&
      runtime.appCtx.threeCamera === cameraSnapshotRef &&
      runtime.appCtx.sceneRevisionCount === Gt2
  ue3.updateMatrixWorld(true),
    runtime.appCtx.regionLightController.sync(cameraSnapshotRef),
    sceneWaitTimeout?.preparePresentationMaterials?.(sceneSnapshotRef, Gt2 + ':' + runtime.appCtx.curtainFrameKey)
  await completeSceneReadyWarmup({
    runtime,
    floors: floorsSnapshotRef,
    scene: ue3,
    camera: cameraSnapshotRef,
    sceneRoot: sceneSnapshotRef,
    isSceneStable,
  })
}

export function postBridgeState(runtime: StudioAppRuntime, bridgeStateName = 'ready', bridgeMessage = '') {
  !runtime.isAutoDiagramEmbed ||
    !runtime.autoDiagramComponentId ||
    window.parent === window ||
    !runtime.appCtx.studioProject ||
    window.parent.postMessage(
      {
        type: 'homeos-floorplan-auto-diagram-base-lighting-state',
        componentId: runtime.autoDiagramComponentId,
        status: bridgeStateName,
        // 失败原因由父页面直接显示在面板状态行（`data.message`）。
        ...(bridgeMessage ? { message: bridgeMessage } : {}),
        lighting: normalizeBaseLighting2(runtime.appCtx.baseLightingSettings),
        savedLighting: normalizeBaseLighting2(runtime.appCtx.studioProject.baseLighting),
        defaults: normalizeBaseLighting2(DEFAULT_BASE_LIGHTING2),
      },
      window.location.origin,
    )
}

export function postBridgeFloors(runtime: StudioAppRuntime) {
  !runtime.isAutoDiagramEmbed ||
    !runtime.autoDiagramComponentId ||
    window.parent === window ||
    !runtime.appCtx.studioProject ||
    window.parent.postMessage(
      {
        type: 'homeos-floorplan-auto-diagram-floor-state',
        componentId: runtime.autoDiagramComponentId,
        floors: runtime.appCtx.studioProject.floors.map((bridgeFloorEntry: any) => ({
          id: bridgeFloorEntry.id,
          name: bridgeFloorEntry.name,
        })),
        floorSelection:
          runtime.getPreviewFloorMode() === 'all'
            ? 'all'
            : runtime.getActiveFloor()?.id || runtime.appCtx.activeFloorId,
      },
      window.location.origin,
    )
}
