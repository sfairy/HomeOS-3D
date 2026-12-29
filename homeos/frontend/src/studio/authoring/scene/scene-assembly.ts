import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { StudioAppRuntime } from '../app/runtime/contract'
import { isCourtyardDrawing } from '../loaders/normalization'
import { RoundedBoxGeometry } from '/static/vendor/three/0.188.0/RoundedBoxGeometry.js'
import { clamp, polygonArea, subtractPolygonLoops } from '../plan/geometry'
import { ArchitectureMeshOptions, PlanEditPreviewFlags } from '../app/app-types'
import { addArchitectureMesh as addArchitectureMeshCore, addWindowFrames as addWindowFramesCore } from './box-mesh'
import { buildItemModel as buildItemModelCore } from '../items/item-model'
import { drawCourtyardArea as drawCourtyardAreaCore, drawDoor as drawDoorCore } from '../plan/item-drawing'
import {
  buildInteriorScene as buildInteriorSceneCore,
  buildShapesWithHoles as buildShapesWithHolesCore,
  createOutlinePath as createOutlinePathCore,
  createSceneWallSideMaterial as createWallSideMaterialCore,
  createWallTopMaterial as createWallTopMaterialCore,
  expandPolygonOutward as expandPolygonOutwardCore,
} from './walls'
import { wallUnionFallbackCount } from '../plan/wall-segments'
import { mergeStaticItemMeshesCore } from '../items/batching'
import { compactStaticDeviceParts } from '../items/batching'
import { isCourtyardPlanItem } from '../plan/courtyard-palette'
import { courtyardGateModelId, isCourtyardGate } from '../../shared/courtyard-gates'
import { sceneModelOrigin } from '../plan/courtyard-geometry'
import { applyShadowReceiverTrial } from '../render/shadow-receiver-trial'
import { buildStaticMaterialKey } from '../materials/static-material-key'
import { compactRuntimeFurniture } from '../items/runtime-furniture'
import { cacheObjectTransforms } from '@/studio/bridge/scene/matrix-cache'
import { mergeGeometries as mergeGeometriesImpl } from '/static/vendor/three/0.188.0/BufferGeometryUtils.js'
import { lampItemTypeSet } from '../items/item-catalog'
import { isPlacedItemHidden, placedVisibilityKey, placedVisibilityKeyFor } from '../items/placement/placed-item-state'
import { applyItemOrientation, createGroundGrid } from './scene-geometry'
import { applyItemTiltPivot } from '../items/item-pose'
import { isWarmSceneStyle } from '@/studio/shared/scene-styles'
import { MATERIAL_STYLE_AUTO, materialStylePaletteColors, normalizeMaterialStyle } from '../materials/material'
import { RENDER_CACHE_VERSION, cacheSceneDescriptor, sha256, stableCacheJSON } from '@/studio/bridge/scene/render-cache'
import { normalizeMaterialSurfaceOverrides } from './payload/scene-payload'
import { normalizeStudioDocument } from './payload/document-payload'
import { validGeometryLoops } from '../app/cache'
import { floorOpeningPolygon } from '../plan/floor-finish'
import { layoutFromRegionsInMeters, trialPlacements } from '../plan/levels-trial'
import { createFloorBuildContext, createFloorSlabAssembler, floorSlabGeometry } from '../plan/floor-slab'
import { mergeWallBands } from '../materials/wall'
import { applyMaterialThemeToTree } from '../materials/material-theme-batches'
import { materialThemeController } from '../materials/material-theme'
import { StudioAppContext } from '../app/app-context'

// 背景底图族已切到 `scene/background.ts`；这里保留再导出以维持公共面不变。
export { loadBackgroundImage, importBackgroundFile, backgroundSettings, refreshBackground } from './background'
export {
  getPreviewFloorMode,
  updateFloorPreviewButtons,
  setPreviewFloor,
  rebuildFloorLayers,
  buildFloorsAsync,
  syncFloorGroups,
  createFloorWorldMapper,
  buildFloorAtIndex,
  buildLayerForFloor,
  uniqueFloorName,
  hideFloorActionMenu,
  showFloorActionMenu,
  floorActionHandler,
  openFloorRenameDialog,
  clearDropIndicator,
  moveFloorRow,
  renderFloorList,
  selectFloor,
  copyFloor,
  addNewFloor,
} from './scene-floor-preview'
export { mountFloorFinishVisualsForScene } from './scene-floor-heating'
export {
  syncGlobalControls,
  requestSceneRebuild,
  getSceneContentBounds,
  computeCourtyardBounds,
  createFloorMaterial,
  warmVisibleSceneShaders,
  waitForSceneRevision,
  waitForSceneReady,
  postBridgeState,
  postBridgeFloors,
} from './scene-runtime-tail'
import { mountFloorFinishVisualsForScene } from './scene-floor-heating'
import { sceneFloorStructureForRuntime, syncFloorFinishCourtyards } from './scene-floor-structure'

// 本模块只按需引用 three 成员，用窄接口收敛（与 scene-floor-heating 同口径）。
type ThreeColor = { clone: () => ThreeColor; multiplyScalar: (scale: number) => ThreeColor }
type ThreeObject = {
  position: {
    set: (x: number, y: number, z: number) => void
    copy: (vec: { x: number; y: number; z: number }) => void
    z?: number
  }
  rotation: { x: number; z: number }
  geometry: { dispose: () => void; setAttribute: (name: string, attribute: unknown) => void }
  userData: Record<string, unknown>
  material: unknown
  castShadow?: boolean
  receiveShadow?: boolean
  layers: { set: (layer: number) => void; enable: (layer: number) => void }
}
type ThreeGeometry = { dispose: () => void; setAttribute: (name: string, attribute: unknown) => void }
type ThreeNamespace = {
  MeshStandardMaterial: new (options: Record<string, unknown>) => unknown
  Mesh: new (geometry: ThreeGeometry, material: unknown) => ThreeObject
  Color: new (color: unknown) => ThreeColor
}
const three = THREE as unknown as ThreeNamespace

// 网格合批 / 外部模型加载两族已拆到同目录兄弟文件；这里 re-export 保持既有 import 方零改动。
export {
  mergeMeshesByType,
  configureLightSourcePreview,
  countMaterialTextures,
  findMaxMaterialTextures,
  getMaxTextureUnits,
  batchSharedMeshes,
  collectSharedMaterials,
  updateExternalModelDataset,
} from './scene-mesh-batching'
export {
  checkModelInUse,
  collectScenePayload,
  collectSelectedFloors,
  scheduleModelLoadFlush,
  loadModelsForTypes,
  preloadDefaultModels,
  requestSceneRender,
  finishModelLoad,
  publishModelLoadState,
  emitRuntimeDiagnostic,
  updateModelLoadIndicator,
} from './scene-model-loading'
// 相机取景 / 测量 / 庭院地基 / 地面投影已拆到 `scene-camera-measure`，同上 re-export。
export {
  isDescendantOfRoot,
  computeSceneBounds,
  computeSceneExtent,
  updateCameraView,
  axisLockedDistance,
  formatMeasurement,
  buildCourtyardFoundation,
  buildGroundShadow,
} from './scene-camera-measure'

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
    traversedNode.userData.architectureSharedGeometry && (runtime.shouldTrimSharedGeometry = true)
    traversedNode.shadow?.dispose?.()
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
    for (const floorChildObject of [...runtime.appCtx.sceneRootNode.children]) {
      runtime.appCtx.sceneRootNode.remove(floorChildObject)
      runtime.disposeObjectTree(floorChildObject)
    }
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
  const clampedRugThickness = clamp(rugThickness, 0.004, 0.018),
    rugGeometryKey = rugWidth + ':' + clampedRugThickness + ':' + rugDepth
  if (!runtime.floorGroupCacheByKey.has(rugGeometryKey)) {
    const rugMinDimension = Math.max(Math.min(rugWidth, clampedRugThickness, rugDepth), 0.001),
      rugCornerRadius = Math.min(Math.min(rugWidth, rugDepth) * 0.018, rugMinDimension * 0.45, 0.08),
      rugBaseGeometry = new RoundedBoxGeometry(rugWidth, clampedRugThickness, rugDepth, 2, rugCornerRadius),
      rugInsetGeometry = new THREE.PlaneGeometry(rugWidth * 0.88, rugDepth * 0.84)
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
        new THREE.MeshStandardMaterial({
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
  const rugGeometry = runtime.buildRugGeometry(rugItem.width, rugItem.height, rugItem.depth)
  if (!rugGeometry) return false
  const rugSelection = runtime.createSelectionRef('item', rugItem.id),
    rugBaseMaterial = rugSelection
      ? runtime.createRugMaterial(rugBaseColor).clone()
      : runtime.createRugMaterial(rugBaseColor),
    rugBaseMesh = new THREE.Mesh(rugGeometry.base, rugBaseMaterial)
  rugBaseMesh.position.y = rugGeometry.rugThickness * 0.5
  rugBaseMesh.castShadow = false
  rugBaseMesh.receiveShadow = true
  rugBaseMesh.userData.rugSharedGeometry = true
  rugBaseMesh.userData.rugSharedMaterial = !rugSelection
  rugParent.add(rugBaseMesh)
  const rugInsetMaterial = rugSelection
      ? runtime.createRugMaterial(rugInsetColor, true).clone()
      : runtime.createRugMaterial(rugInsetColor, true),
    rugInsetMesh = new THREE.Mesh(rugGeometry.inset, rugInsetMaterial)
  return (
    (rugInsetMesh.rotation.x = -Math.PI / 2),
    (rugInsetMesh.position.y = rugGeometry.rugThickness + 0.001),
    (rugInsetMesh.castShadow = false),
    (rugInsetMesh.receiveShadow = true),
    (rugInsetMesh.renderOrder = 1),
    (rugInsetMesh.userData.rugSharedGeometry = true),
    (rugInsetMesh.userData.rugSharedMaterial = !rugSelection),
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

export function mergeStaticItemMeshes(runtime: StudioAppRuntime, mergeSceneRoot: any, mergeItemEntries: any) {
  return mergeStaticItemMeshesCore(runtime.studioStaticItemMeshesDeps(), mergeSceneRoot, mergeItemEntries)
}

export function previewTransformContext(runtime: StudioAppRuntime) {
  const previewTransformOrigin =
    runtime.appCtx.sceneModelOrigin || sceneModelOrigin(runtime.appCtx.studioState, runtime.getActiveFloor())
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
      runtime.getActiveFloor()?.floorRegions || [],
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
      !isCourtyardPlanItem(previewCandidate),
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
  const previewLayout =
      worldMapper.levels ??
      sceneFloorStructureForRuntime(
        runtime.appCtx,
        worldMapper.ppm,
        worldMapper.toWorld,
        runtime.getActiveFloor()?.floorRegions,
        worldMapper.floorPolygons,
      ).levels ??
      layoutFromRegionsInMeters([], 100),
    previewPlacements = trialPlacements(previewLayout, runtime.appCtx.studioState.items, (item) => {
      const worldPoint = worldMapper.toWorld({
        x: Number(item.x) || 0,
        y: Number(item.y) || 0,
      })
      return { x: worldPoint.x, z: worldPoint.z }
    })
  for (const { item: movedItem, group: movedGroup } of movedTransforms) {
    const world = worldMapper.toWorld(movedItem)
    movedGroup.position.set(
      world.x,
      (Number(movedItem.elevation) || 0) + (previewPlacements.get(movedItem.id)?.offset ?? 0),
      world.z,
    )
    applyItemOrientation(movedGroup, movedItem)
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
  const floorWorldMapper = runtime.createFloorWorldMapper()
  if (!floorWorldMapper) return
  if (
    layerKey === 'items' &&
    allowLayerTransforms &&
    runtime.applyPreviewTransforms(floorWorldMapper, {
      preserveLightCache: preserveLayerLightCache,
      shadowRoot: layerShadowRoot,
    })
  )
    return
  runtime.buildSceneLayers(layerKey)
  const isLightsLayer = layerKey === 'lights',
    lightsLayerSpecs = isLightsLayer ? runtime.collectLightSourceSpecs() : null,
    layerItemRecords: any[] = [],
    layerLayout =
      floorWorldMapper.levels ??
      sceneFloorStructureForRuntime(
        runtime.appCtx,
        floorWorldMapper.ppm,
        floorWorldMapper.toWorld,
        runtime.getActiveFloor()?.floorRegions,
        floorWorldMapper.floorPolygons,
      ).levels ??
      layoutFromRegionsInMeters([], 100),
    layerPlacements = trialPlacements(layerLayout, runtime.appCtx.studioState.items, (item) => {
      const worldPoint = floorWorldMapper.toWorld({
        x: Number(item.x) || 0,
        y: Number(item.y) || 0,
      })
      return { x: worldPoint.x, z: worldPoint.z }
    })
  for (const layerItem of runtime.appCtx.studioState.items) {
    if (lampItemTypeSet.has(layerItem.type) !== isLightsLayer) continue
    const world = floorWorldMapper.toWorld(layerItem)
    if (layerItem.type === 'flooropening') continue
    const layerItemModel = runtime.buildItemModel(layerItem, lightsLayerSpecs),
      layerModelId = isCourtyardGate(layerItem) ? courtyardGateModelId(layerItem.id) : layerItem.id
    runtime.isEmbeddedStage &&
      !runtime.createSelectionRef('item', layerItem.id) &&
      compactStaticDeviceParts(THREE, layerItemModel, layerItem.type, buildStaticMaterialKey)
    runtime.isEmbeddedStage &&
      Object.assign(layerItemModel.userData, {
        editorModelId: layerModelId,
        editorFloorId: runtime.appCtx.activeFloorId,
      })
    runtime.isEmbedStageMode &&
      ['smallcar', 'suv', 'scooter'].includes(layerItem.type) &&
      (layerItemModel.userData.preserveDetailedSurface = true)
    runtime.isEmbeddedStage &&
      (isCourtyardGate(layerItem) ||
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
          'solar-panel',
          'smallcar',
          'suv',
          'scooter',
        ].includes(layerItem.type)) &&
      ((layerItemModel.userData.environmentModelId = layerModelId),
      (layerItemModel.userData.environmentModelType = isCourtyardGate(layerItem)
        ? 'door'
        : ['smallcar', 'suv', 'scooter'].includes(layerItem.type)
          ? 'smallcar'
          : layerItem.type),
      (layerItemModel.userData.environmentFloorId = runtime.appCtx.activeFloorId),
      /*
       * 开合件是车身的**子节点**（`mountCarOpeningParts` 挂进来的），
       * 它们也要带同一个 (floorId, modelId) —— 运行时控制器靠这个键把「车」和「门」配成对。
       * 不在这里同步的话，门会带着模板里那份空身份，永远匹配不上任何车辆绑定。
       */
      layerItemModel.userData.hbCarOpeningParts &&
        layerItemModel.traverse((openingPartNode: any) => {
          openingPartNode.userData?.vehicleOpening &&
            ((openingPartNode.userData.environmentModelType = layerItemModel.userData.environmentModelType),
            (openingPartNode.userData.environmentModelId = layerItemModel.userData.environmentModelId),
            (openingPartNode.userData.environmentFloorId = layerItemModel.userData.environmentFloorId))
        }))
    layerItemModel.position.set(
      world.x,
      (Number(layerItem.elevation) || 0) + (layerPlacements.get(layerItem.id)?.offset ?? 0),
      world.z,
    )
    applyItemOrientation(layerItemModel, layerItem)
    applyItemTiltPivot(layerItemModel, layerItem)
    /*
     * 3D 视口编辑的拾取依据。
     * 合批时原件会被移除、只剩 InstancedMesh 的 `instanceItemIds`，所以两处都要能定位物件：
     * 未合批的 Group 靠这里的 tag，合批的靠实例表。
     */
    layerItemModel.userData.editorItemId = layerItem.id
    layerItemModel.userData.modelLayer = layerKey
    runtime.appCtx.sceneRootNode.add(layerItemModel)
    isLightsLayer ||
      layerItemRecords.push({
        item: layerItem,
        group: layerItemModel,
      })
  }
  isLightsLayer ||
    (runtime.batchSharedMeshes(runtime.appCtx.sceneRootNode, layerItemRecords),
    runtime.isEmbeddedStage &&
      new URLSearchParams(window.location.search).get('furniture-runtime') !== 'baseline' &&
      compactRuntimeFurniture(
        runtime.appCtx.sceneRootNode,
        layerItemRecords.filter(({ item: layerItemRef }) => !runtime.createSelectionRef('item', layerItemRef.id)),
        {
          THREE,
          mergeGeometries: mergeGeometriesImpl,
          materialKey: buildStaticMaterialKey,
        },
      ),
    runtime.mergeStaticItemMeshes(runtime.appCtx.sceneRootNode, layerItemRecords),
    runtime.buildCourtyardFoundation(floorWorldMapper))
  runtime.setupSceneShadows(layerShadowRoot, {
    rebuildAtlas: !preserveLayerLightCache,
  })
  applyShadowReceiverTrial(runtime.appCtx.sceneRootNode)
  runtime.isEmbeddedStage && cacheObjectTransforms(runtime.appCtx.sceneRootNode, THREE.Object3D)
  isLightsLayer && runtime.requestStudioRender()
  runtime.refreshSceneRender({
    shadows: !isLightsLayer && !preserveLayerLightCache,
    preserveLightCache: preserveLayerLightCache,
  })
  isLightsLayer || runtime.capturePreviewTransforms(layerItemRecords)
}

export function buildArchitectureLayer(
  runtime: StudioAppRuntime,
  {
    preserveLightCache: preserveArchitectureLightCache = false,
    shadowRoot: architectureShadowRoot = runtime.appCtx.sceneRootNode,
  } = {},
) {
  const floorMergeMapper = runtime.createFloorWorldMapper()
  if (!runtime.appCtx.sceneRootNode || !floorMergeMapper) return
  const architectureFloorRegions = runtime.getActiveFloor()?.floorRegions || [],
    architectureFloorStructure = floorMergeMapper.floorStructure
  syncFloorFinishCourtyards(
    runtime.appCtx,
    floorMergeMapper.ppm,
    floorMergeMapper.floorPolygons,
    architectureFloorRegions,
  )
  runtime.buildSceneLayers('architecture')
  runtime.buildInteriorScene({
    ...floorMergeMapper,
    levels: architectureFloorStructure.levels,
  })
  // 铺面盖板 / 高差立板 / 地暖盘管：轮廓统一走 `floorFinishLayers` 裁切后的 cap。
  mountFloorFinishVisualsForScene({
    appCtx: runtime.appCtx,
    toWorld: floorMergeMapper.toWorld,
    floorSurfaceY: floorMergeMapper.floorSurfaceY,
    sceneStyle: String(runtime.appCtx.sceneStyle || runtime.backgroundSettings().sceneStyle || 'default'),
    naturalWood: runtime.backgroundSettings().naturalWood === true,
    floorRegions: architectureFloorRegions,
    caps: architectureFloorStructure.caps,
    layout: architectureFloorStructure.levels,
    createSlabMaterial: (slot) => runtime.createFloorMaterial(slot),
    floorRecord: runtime.appCtx.studioProject?.floors?.find(
      (floorCandidate: { id?: string }) => floorCandidate.id === runtime.appCtx.activeFloorId,
    ),
    slabStripped: false,
  })
  // 材质主题：墙体 / 墙顶 / 地面分区是按「槽位标记 + 统一套用」上色的，
  // 模型材质在 `resolveSharedMaterial` 里已经逐材质套过，这里只补建筑层。
  applyMaterialThemeToTree(three, runtime.appCtx.sceneRootNode, materialThemeController(), runtime.backgroundSettings())
  preserveArchitectureLightCache || runtime.appCtx.contactShadowController?.invalidate()
  runtime.setupSceneShadows(architectureShadowRoot, {
    rebuildAtlas: !preserveArchitectureLightCache,
  })
  runtime.refreshSceneRender({
    shadows: !preserveArchitectureLightCache,
    scene: true,
    preserveLightCache: preserveArchitectureLightCache,
  })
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
    sha256(
      stableCacheJSON({
        ...(floors.some((floorRecord: any) => floorRecord.scene.items.some(isCourtyardDrawing))
          ? {
              courtyardGeometry: 'v6-courtyard-cutouts-and-gates',
            }
          : {}),
        ...(floors.some((floorRecord: any) => floorRecord.scene.floorRegions?.length)
          ? {
              floorFinishGeometry: 'v5-region-owned-cap',
            }
          : {}),
        version: RENDER_CACHE_VERSION,
        doorGeometry: 'v5-default-opening',
        windowGeometry: 'v2-opening-clearance',
        regionFalloff: 'v2-broad',
        regionLightGain: 'v3-default80',
        wallUnion: 'v5-joined-corner-openings',
        standardLighting: 'v5-shadow-frame-recovery',
        scene: cacheSceneDescriptor(
          floors,
          runtime.getActiveFloor()?.id ?? null,
          materialThemeController().contentSignature() || null,
        ),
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
      articulateCourtyardGate: runtime.isEmbeddedStage,
    },
  )
  return (runtime.publishModelLoadState(), addExternalItemModel)
}

export function getActiveFloor(runtime: StudioAppRuntime) {
  const pendingFloorId = runtime.appCtx.pendingRuntimeSettings?.selectedFloorId || runtime.appCtx.activeFloorId
  return (
    runtime.appCtx.studioProject?.floors.find((floorMatch: any) => floorMatch.id === pendingFloorId) ||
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
  refreshBaseLighting()
  disposeFloorScene()
  refreshSceneRender({
    shadows: true,
    scene: true,
    preserveLightCache: preserveLightCache,
  })
  const buildStudioSceneScenePixelsPerMeter = getPixelsPerMeter()
  if (!buildStudioSceneScenePixelsPerMeter) return
  const backgroundSettingsSnapshot = backgroundSettings(),
    sceneContentBounds = getSceneContentBounds(),
    sceneOrigin = appCtx.sceneModelOrigin || sceneModelOrigin(appCtx.studioState, getActiveFloor()),
    planOriginX = sceneOrigin.x,
    planOriginY = sceneOrigin.y,
    planPointToWorld = (buildStudioScenePlanPoint: any) => ({
      x: (buildStudioScenePlanPoint.x - planOriginX) / buildStudioSceneScenePixelsPerMeter,
      z: (buildStudioScenePlanPoint.y - planOriginY) / buildStudioSceneScenePixelsPerMeter,
    }),
    buildStudioSceneFloorRegions = getActiveFloor()?.floorRegions || [],
    wallPolygons = cachedWallPolygons(buildStudioSceneScenePixelsPerMeter),
    floorStructure = sceneFloorStructureForRuntime(
      appCtx,
      buildStudioSceneScenePixelsPerMeter,
      planPointToWorld,
      buildStudioSceneFloorRegions,
      wallPolygons,
    ),
    floorLevels = floorStructure.levels,
    floorLevelBase = floorStructure.base,
    floorPlacements = floorLevels
      ? trialPlacements(floorLevels, appCtx.studioState.items, (floorPlacementItem: any) => {
          const floorPlacementWorldPoint = planPointToWorld({
            x: Number(floorPlacementItem.x) || 0,
            y: Number(floorPlacementItem.y) || 0,
          })
          return { x: floorPlacementWorldPoint.x, z: floorPlacementWorldPoint.z }
        })
      : null,
    planWidth = Math.max(sceneContentBounds.width / buildStudioSceneScenePixelsPerMeter + 1, 3),
    planHeight = Math.max(sceneContentBounds.height / buildStudioSceneScenePixelsPerMeter + 1, 3),
    groundPlaneY = -0.008,
    groundPlaneGap = 0.16,
    // 楼板构建上下文：把「当前层 / 构建原点 / 代数」收在一处，装配器据此丢弃过期结果。
    floorBuildContext = createFloorBuildContext(null, getActiveFloor(), {
      origin: { x: planOriginX, y: planOriginY },
    }),
    buildFloorSlab = createFloorSlabAssembler(floorBuildContext, (shapes, loops, depth) =>
      floorSlabGeometry(THREE, shapes, loops, depth, geometryCacheHandle),
    ),
    groundShadowPlaneY = groundPlaneY - groundPlaneGap - 0.035,
    groundPlaneSize = Math.max(Math.max(planWidth, planHeight) * 16, 260),
    groundPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(groundPlaneSize, groundPlaneSize),
      new THREE.MeshBasicMaterial({
        color: backgroundSettingsSnapshot.ground,
        toneMapped: false,
      }),
    )
  appCtx.floorGroundLayout = {
    floorId: appCtx.activeFloorId,
    levels: floorLevels,
    origin: { x: planOriginX, y: planOriginY },
    ppm: buildStudioSceneScenePixelsPerMeter,
  }
  groundPlane.rotation.x = -Math.PI / 2
  groundPlane.position.y = groundShadowPlaneY + floorLevelBase
  groundPlane.receiveShadow = false
  groundPlane.userData.exportRole = 'background'
  groundPlane.userData.groundReflectionReceiver = true
  groundPlane.userData.regionFloorId = appCtx.activeFloorId
  appCtx.sceneRootNode.add(groundPlane)
  createGroundGrid(appCtx, groundPlaneSize, backgroundSettingsSnapshot, groundShadowPlaneY + floorLevelBase)
  const floorMaterial = createFloorMaterial(floorStructure.caps.length ? 'wallTop' : 'floorWood')
  syncFloorFinishCourtyards(appCtx, buildStudioSceneScenePixelsPerMeter, wallPolygons, buildStudioSceneFloorRegions)
  appCtx.sceneRootNode.userData.floorEdgeIndoorLoops = []
  delete appCtx.sceneRootNode.userData.floorEdgeKey
  const floorOpeningLoops = appCtx.studioState.items
    .filter(
      (buildStudioSceneFloorOpeningItem) =>
        buildStudioSceneFloorOpeningItem.type === 'flooropening' &&
        !isPlacedItemHidden(appCtx, buildStudioSceneFloorOpeningItem.id),
    )
    .map((floorOpeningDrawing) =>
      floorOpeningPolygon(floorOpeningDrawing, buildStudioSceneScenePixelsPerMeter).map((floorOpeningPoint) => {
        const floorOpeningWorldPoint = planPointToWorld(floorOpeningPoint)
        return {
          x: floorOpeningWorldPoint.x,
          y: floorOpeningWorldPoint.z,
        }
      }),
    )
  appCtx.sceneRootNode.userData.floorEdgeOpenings = floorOpeningLoops
  const addFloorIndoorLoop = (floorOpeningIndoorLoop: any) => {
      buildGroundShadow(floorOpeningIndoorLoop, groundShadowPlaneY + floorLevelBase)
      appCtx.sceneRootNode.userData.floorEdgeIndoorLoops.push(floorOpeningIndoorLoop)
    },
    addGroundPlateMesh = (floorPlateGeometry: any, groundPlateGeometry: any, isVerticalFloorPlate: any) => {
      const groundPlateMesh = new THREE.Mesh(groundPlateGeometry, floorMaterial)
      groundPlateMesh.rotation.x = isVerticalFloorPlate ? Math.PI / 2 : 0
      groundPlateMesh.position.y = isVerticalFloorPlate ? groundPlaneY : groundPlaneY - groundPlaneGap / 2
      groundPlateMesh.castShadow = false
      groundPlateMesh.receiveShadow = true
      groundPlateMesh.userData.exportRole = 'plan'
      groundPlateMesh.userData.regionReceiverKind = 'floor'
      groundPlateMesh.userData.regionFloorId = appCtx.activeFloorId
      appCtx.sceneRootNode.add(groundPlateMesh)
      floorOpeningLoops.length || addFloorIndoorLoop(floorPlateGeometry)
    }
  if (floorOpeningLoops.length) {
    const floorOpeningWorldLoops = wallPolygons.length
        ? wallPolygons.map((floorOpeningWorldMap: any) =>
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
            () => subtractPolygonLoops(floorOpeningWorldLoops, floorOpeningLoops),
            validGeometryLoops,
          )
        : subtractPolygonLoops(floorOpeningWorldLoops, floorOpeningLoops),
      floorOpeningShapes = buildShapesWithHoles(floorOpeningSubtractLoops)
    floorOpeningShapes.length
      ? addGroundPlateMesh(
          [],
          // 楼板几何按「轮廓规范键 + 深度」复用：全楼预览下同户型楼层不再重复挤出。
          floorStructure.caps.length
            ? floorSlabGeometry(
                THREE,
                floorOpeningShapes,
                floorOpeningSubtractLoops,
                groundPlaneGap,
                geometryCacheHandle,
                { stripTop: true },
              )
            : (buildFloorSlab(floorOpeningShapes, floorOpeningSubtractLoops, groundPlaneGap) ??
                floorSlabGeometry(
                  THREE,
                  floorOpeningShapes,
                  floorOpeningSubtractLoops,
                  groundPlaneGap,
                  geometryCacheHandle,
                )),
          true,
        )
      : floorMaterial.dispose()
    for (const openingDifferenceOuterLoop of floorOpeningSubtractLoops.filter(
      (openingDifferenceLoop: any) => polygonArea(openingDifferenceLoop) > 0,
    )) {
      const openingDifferenceWorldLoop = openingDifferenceOuterLoop.map((differenceLoopPoint: any) => ({
        x: differenceLoopPoint.x,
        z: differenceLoopPoint.y,
      }))
      buildGroundShadow(openingDifferenceWorldLoop, groundShadowPlaneY + floorLevelBase, floorOpeningLoops)
      appCtx.sceneRootNode.userData.floorEdgeIndoorLoops.push(openingDifferenceWorldLoop)
    }
  } else {
    if (wallPolygons.length) {
      const modelWorldLoops = wallPolygons.map((modelLoopGroup: any) => modelLoopGroup.map(planPointToWorld)),
        modelShapeList = modelWorldLoops.map((modelWorldLoop: any) => {
          const modelShape = new THREE.Shape()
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
        floorStructure.caps.length
          ? floorSlabGeometry(THREE, modelShapeList, modelWorldLoops.flat(), groundPlaneGap, geometryCacheHandle, {
              stripTop: true,
            })
          : (buildFloorSlab(modelShapeList, modelWorldLoops.flat(), groundPlaneGap) ??
              floorSlabGeometry(THREE, modelShapeList, modelWorldLoops.flat(), groundPlaneGap, geometryCacheHandle)),
        true,
      )
      for (const extraModelLoop of modelWorldLoops.slice(1)) addFloorIndoorLoop(extraModelLoop)
    } else {
      if (
        appCtx.studioState.items.some(
          (gardenOrCourtyardItem) =>
            isCourtyardDrawing(gardenOrCourtyardItem) || gardenOrCourtyardItem.type.startsWith('garden-'),
        )
      )
        floorMaterial.dispose()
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
        addGroundPlateMesh(groundCornerPoints, new THREE.BoxGeometry(planWidth, groundPlaneGap, planHeight), false)
      }
    }
  }
  buildCourtyardFoundation({
    ppm: buildStudioSceneScenePixelsPerMeter,
    toWorld: planPointToWorld,
    levels: floorLevels,
  })
  buildInteriorScene({
    ppm: buildStudioSceneScenePixelsPerMeter,
    toWorld: planPointToWorld,
    floorSurfaceY: groundPlaneY,
    levels: floorLevels,
  })
  // 铺面盖板 / 高差立板 / 地暖盘管：轮廓来自裁切后的 cap，与上游 0.9.8 一致。
  mountFloorFinishVisualsForScene({
    appCtx,
    toWorld: planPointToWorld,
    floorSurfaceY: groundPlaneY,
    sceneStyle: String(appCtx.sceneStyle || backgroundSettingsSnapshot.sceneStyle || 'default'),
    naturalWood: backgroundSettingsSnapshot.naturalWood === true,
    floorRegions: buildStudioSceneFloorRegions,
    caps: floorStructure.caps,
    layout: floorLevels,
    createSlabMaterial: (slot) => createFloorMaterial(slot),
    slabMaterial: floorMaterial,
    floorRecord: getActiveFloor(),
    slabStripped: floorStructure.caps.length > 0,
  })
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('render-stats-test')) {
    const diagnosticsElement = appCtx.threeRenderer?.domElement
    if (diagnosticsElement?.dataset && floorStructure.caps.length) {
      diagnosticsElement.dataset.levelsTrial = JSON.stringify({
        floor: appCtx.activeFloorId,
        base: floorLevelBase,
        edges: floorLevels?.sides.length || 0,
        caps: floorStructure.caps.map((cap) => Number(cap.offset) || 0),
        placements: Object.fromEntries(floorPlacements || new Map()),
      })
    }
  }
  const lightSourceSpecs = collectLightSourceSpecs(),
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
    const itemModel = buildItemModel(
        placedItem.type === 'beam' && sceneStructurePillars.length
          ? {
              ...placedItem,
              structurePillars: sceneStructurePillars,
              pixelsPerMeter: buildStudioSceneScenePixelsPerMeter,
            }
          : placedItem,
        lightSourceSpecs,
      ),
      placedModelId = isCourtyardGate(placedItem) ? courtyardGateModelId(placedItem.id) : placedItem.id
    isEmbeddedStage &&
      !createSelectionRef('item', placedItem.id) &&
      compactStaticDeviceParts(THREE, itemModel, placedItem.type, buildStaticMaterialKey)
    isEmbeddedStage &&
      Object.assign(itemModel.userData, {
        editorModelId: placedModelId,
        editorFloorId: appCtx.activeFloorId,
      })
    isEmbedStageMode &&
      ['smallcar', 'suv', 'scooter'].includes(placedItem.type) &&
      (itemModel.userData.preserveDetailedSurface = true)
    isEmbeddedStage &&
      (isCourtyardGate(placedItem) ||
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
          'solar-panel',
          'smallcar',
          'suv',
          'scooter',
        ].includes(placedItem.type)) &&
      ((itemModel.userData.environmentModelId = placedModelId),
      (itemModel.userData.environmentModelType = isCourtyardGate(placedItem)
        ? 'door'
        : ['smallcar', 'suv', 'scooter'].includes(placedItem.type)
          ? 'smallcar'
          : placedItem.type),
      (itemModel.userData.environmentFloorId = appCtx.activeFloorId),
      // 开合件子节点同步同一身份（见上一处同名注释）。
      itemModel.userData.hbCarOpeningParts &&
        itemModel.traverse((openingPartNode: any) => {
          openingPartNode.userData?.vehicleOpening &&
            ((openingPartNode.userData.environmentModelType = itemModel.userData.environmentModelType),
            (openingPartNode.userData.environmentModelId = itemModel.userData.environmentModelId),
            (openingPartNode.userData.environmentFloorId = itemModel.userData.environmentFloorId))
        }))
    itemModel.position.set(
      placedItemWorldPoint.x,
      (placedItem.elevation || 0) + (floorPlacements?.get(placedItem.id)?.offset ?? 0),
      placedItemWorldPoint.z,
    )
    applyItemOrientation(itemModel, placedItem)
    // 三轴倾斜：朝向量完再按包围盒中心补偿位置（否则会绕地面锚点甩出去）。
    applyItemTiltPivot(itemModel, placedItem)
    itemModel.userData.modelLayer = lampItemTypeSet.has(placedItem.type) ? 'lights' : 'items'
    itemModel.userData.exportRole = placedItem.type === 'planlabel' ? 'label' : 'plan'
    appCtx.sceneRootNode.add(itemModel)
    lampItemTypeSet.has(placedItem.type) ||
      placedItemRecords.push({
        item: placedItem,
        group: itemModel,
      })
  }
  batchSharedMeshes(appCtx.sceneRootNode, placedItemRecords)
  isEmbedStageMode &&
    (new URLSearchParams(window.location.search).get('wall-trial') ?? defaultWallRuntimeProfile)
      .split(',')
      .includes('merge') &&
    mergeWallBands(THREE, appCtx.sceneRootNode, mergeGeometriesImpl)
  isEmbeddedStage &&
    new URLSearchParams(window.location.search).get('furniture-runtime') !== 'baseline' &&
    compactRuntimeFurniture(
      appCtx.sceneRootNode,
      placedItemRecords.filter(({ item: locatedItemRef }) => !createSelectionRef('item', locatedItemRef.id)),
      {
        THREE,
        mergeGeometries: mergeGeometriesImpl,
        materialKey: buildStaticMaterialKey,
      },
    )
  mergeStaticItemMeshes(appCtx.sceneRootNode, placedItemRecords)
  // 材质主题：墙体（着色器 uniform）、墙顶、整块楼板与分区板是按槽位标记统一套用的。
  // 单层模式走 `buildStudioScene`（不经过 `buildArchitectureLayer`），所以这里也要调用一次，
  // 否则「改了墙面颜色，3D 里没反应」。
  applyMaterialThemeToTree(three, appCtx.sceneRootNode, materialThemeController(), backgroundSettingsSnapshot)
  appCtx.sceneRootNode.traverse((sceneNodeForFlags: any) => {
    sceneNodeForFlags !== appCtx.sceneRootNode &&
      !sceneNodeForFlags.userData.exportRole &&
      (sceneNodeForFlags.userData.exportRole = 'plan')
  })
  setupSceneShadows(appCtx.sceneRootNode, {
    rebuildAtlas: !preserveLightCache,
  })
  applyShadowReceiverTrial(appCtx.sceneRootNode)
  isEmbeddedStage && cacheObjectTransforms(appCtx.sceneRootNode, THREE.Object3D)
  isWarmSceneStyle(appCtx.sceneStyle) &&
    appCtx.sceneRootNode.traverse((sceneNodeVisibility: any) => {
      ;(['background', 'grid'].includes(sceneNodeVisibility.userData?.exportRole) ||
        sceneNodeVisibility.userData?.floorPlanGroundShadow === true ||
        sceneNodeVisibility.userData?.batchedWallContactShadowCount != null) &&
        ((sceneNodeVisibility.userData.backgroundThemeHidden = true), (sceneNodeVisibility.visible = false))
    })
}
