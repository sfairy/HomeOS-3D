import { StudioAppRuntime } from './app-runtime/contract'
import { decorateWarmFloor } from './scene/studio-scene-style'
import { DEFAULT_BASE_LIGHTING, finite, isCourtyardDrawing, normalizeBaseLighting } from './loaders/normalization'
import * as THREE from '/static/vendor/three/0.187.0/three.module.min.js'
import { RoundedBoxGeometry } from '/static/vendor/three/0.187.0/RoundedBoxGeometry.js'
import {
  axisLockedPoint as axisLockedPointImpl,
  clamp,
  closedWallFloorPolygons,
  closedWallRoomPolygons,
  distance as distanceImpl,
  pointInPolygon,
  polygonArea,
  snapPoint,
  subtractPolygonLoops,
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
  createWallContactShadowGeometry as createWallContactShadowGeometryCore,
  createSceneWallSideMaterial as createWallSideMaterialCore,
  createWallTopMaterial as createWallTopMaterialCore,
  expandPolygonOutward as expandPolygonOutwardCore,
} from './scene/walls'
import { wallUnionFallbackCount } from './plan/wall-segments'
import { mergeStaticItemMeshesCore } from './items/batching'
import { BATCH_FALLBACK, reportDegradation, reportDegradationRecovered } from '../shared/degradation'
import { compactStaticDeviceParts } from './items/batching'
import { isCourtyardPlanItem } from './plan/courtyard-palette'
import { courtyardGateModelId, isCourtyardGate } from '../shared/courtyard-gates'
import {
  courtyardBoundaryPoints,
  courtyardFootprintLoops as courtyardFootprintLoopsImpl,
  enclosedDrawing,
  outerPerimeterLine,
  sceneContentBounds,
  sceneModelOrigin,
} from './plan/courtyard-geometry'
import { applyShadowReceiverTrial } from './shadow-receiver-trial'
import { buildStaticMaterialKey } from './materials/static-material-key'
import { compactRuntimeFurniture } from './items/runtime-furniture'
import { cacheObjectTransforms } from '@/studio/bridge/scene/matrix-cache'
import { mergeGeometries as mergeGeometriesImpl } from '/static/vendor/three/0.187.0/BufferGeometryUtils.js'
import { lampItemTypeSet, tvMountStyleSet } from './items/item-catalog'
import { isPlacedItemHidden, placedVisibilityKey, placedVisibilityKeyFor } from './items/placement/placed-item-state'
import { applyItemOrientation, buildFloorEdgeOutline, createGroundGrid } from './scene-geometry'
import { applyItemTiltPivot } from './items/item-pose'
import { isWarmSceneStyle } from '@/studio/shared/scene-styles'
import { MATERIAL_STYLE_AUTO, materialStylePaletteColors, normalizeMaterialStyle } from './materials/material'
import { userDecorationModelDefinition } from './loaders/external-models/user-decoration-models'
import { RENDER_CACHE_VERSION, cacheSceneDescriptor, sha256, stableCacheJSON } from '@/studio/bridge/scene/render-cache'
import { ALL_ITEM_MODELS } from './loaders/studio-external-models'
import { normalizePillarShape } from './items/item-posture'
import { STORAGE_SECTION_TYPES, storageSectionModelType } from './items/storage-sections'
import { minPointDistance, normalizeMaterialSurfaceOverrides } from './scene/payload/scene-payload'
import { createFloorRecord, normalizeStudioDocument } from './scene/payload/document-payload'
import { validGeometryLoops } from './cache'
import {
  createFloorFinishMaterial,
  floorOpeningPolygon,
  floorRegionTone,
  floorRegionVoids,
  floorTopGeometry,
} from './plan/floor-finish'
import {
  layoutFromRegionsInMeters,
  levelPipes,
  sceneFloorFinishLayers,
  trialLayout,
  trialPlacements,
  trialRisers,
  type TrialLayout,
} from './plan/levels-trial'
import { createFloorBuildContext, createFloorSlabAssembler, floorSlabGeometry } from './plan/floor-slab'
import type { FloorRenderRecord } from './plan/floor-finish'
import { mergeWallBands } from './materials/wall'
import { tagMaterialThemeSlot } from './materials/material-theme-batches'
import { applyMaterialThemeToTree } from './materials/material-theme-batches'
import { materialThemeController } from './materials/material-theme'
import type { StudioAppContext } from './app-context'
import { createFloorCopy, reorderFloors } from './plan/floor-actions'
import { generateId } from './editor-ui/naming'
import { confirmFloorDeletion } from './editor-ui/dialogs'
import { resolveHeatingPolylines } from './scene/underfloor-heating'
import type { HeatingPolyline } from './scene/underfloor-heating'
import { precompileShaderPrograms, scheduleIdleShaderPrecompileFill } from './scene/shader-precompile'
import { scheduleNearbyModelUpgradesAfterReady } from './persistence'
import { beginViewportTransition, createPlanCrossfade } from '@/studio/shared/viewport-transition'

// 背景底图族已切到 `scene/background.ts`；这里保留再导出以维持公共面不变。
export { loadBackgroundImage, importBackgroundFile, backgroundSettings, refreshBackground } from './scene/background'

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
  ;(rugBaseMesh.position.y = rugGeometry.rugThickness * 0.5),
    (rugBaseMesh.castShadow = false),
    (rugBaseMesh.receiveShadow = true),
    (rugBaseMesh.userData.rugSharedGeometry = true),
    (rugBaseMesh.userData.rugSharedMaterial = !rugSelection),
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

export function mergeMeshesByType(runtime: StudioAppRuntime, mergeRoot: any, mergeItemType: any) {
  if (!runtime.optimizedItemKeySet.has(mergeItemType)) return
  const childMeshes = collectChildMeshes(mergeRoot),
    geometryByKey = new Map(),
    materialBySignature = new Map()
  for (const mergeMesh of childMeshes) {
    const geometryParameters = mergeMesh.geometry?.parameters,
      meshGeometryKey = geometryParameters ? mergeMesh.geometry.type + ':' + JSON.stringify(geometryParameters) : ''
    meshGeometryKey && geometryByKey.has(meshGeometryKey)
      ? (mergeMesh.geometry.dispose(), (mergeMesh.geometry = geometryByKey.get(meshGeometryKey)))
      : meshGeometryKey && geometryByKey.set(meshGeometryKey, mergeMesh.geometry)
    const materialSignature = buildMaterialSignature(mergeMesh)
    materialSignature && materialBySignature.has(materialSignature)
      ? (mergeMesh.material.dispose(), (mergeMesh.material = materialBySignature.get(materialSignature)))
      : materialSignature && materialBySignature.set(materialSignature, mergeMesh.material)
  }
  mergeRoot.userData.optimizationStats = {
    type: mergeItemType,
    before: childMeshes.length,
    after: childMeshes.length,
    uniqueGeometries: new Set(childMeshes.map((uniqueGeometryMesh: any) => uniqueGeometryMesh.geometry)).size,
    uniqueMaterials: new Set(childMeshes.map((uniqueMaterialMesh: any) => uniqueMaterialMesh.material)).size,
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
    countedMaterial.isMeshPhysicalMaterial && finite(countedMaterial.transmission, 0) > 0 && (textureCount += 1),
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
    Math.floor(finite(maxTextureImageUnits, runtime.appCtx.threeRenderer?.capabilities?.maxTextures || 16)),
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
  invertedWorldMatrix: any,
  signatureGroup: Array<{ item: { type: string; id: string }; group: unknown; descriptors: Array<{ mesh: any }> }>,
): { type: string; instances: number; before: number; after: number } | null {
  const descriptorCount = signatureGroup[0].descriptors.length
  const createdInstances: Array<{ geometry?: { dispose?: () => void } }> = []
  try {
    for (let descriptorIndex = 0; descriptorIndex < descriptorCount; descriptorIndex += 1) {
      const mesh = signatureGroup[0].descriptors[descriptorIndex].mesh,
        instanceMaterial = mesh.userData.externalModelSharedMaterial ? mesh.material : mesh.material.clone(),
        instancedMesh = new THREE.InstancedMesh(mesh.geometry, instanceMaterial, signatureGroup.length)
      ;(instancedMesh.name = 'homeos-instance-' + signatureGroup[0].item.type + '-' + (descriptorIndex + 1)),
        (instancedMesh.castShadow = mesh.castShadow),
        (instancedMesh.receiveShadow = mesh.receiveShadow),
        (instancedMesh.renderOrder = mesh.renderOrder),
        instancedMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage),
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
          const instanceMatrix = new THREE.Matrix4().multiplyMatrices(
            invertedWorldMatrix,
            batchDescriptor[descriptorIndex].mesh.matrixWorld,
          )
          instancedMesh.setMatrixAt(instanceIndex, instanceMatrix)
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
          'solar-panel',
          'smallcar',
          'suv',
          'scooter',
        ].includes(batchItem.type)) ||
      isCourtyardGate(batchItem) ||
      runtime.createSelectionRef('item', batchItem.id)
    )
      continue
    const sharedMeshRecords = collectSharedMeshRecords(batchItemGroup)
    if (!sharedMeshRecords) continue
    const batchSignature = JSON.stringify([
      batchItem.type,
      sharedMeshRecords.map((meshDescriptor: any) => meshDescriptor.signature),
    ])
    signatureGroupsByKey.has(batchSignature) || signatureGroupsByKey.set(batchSignature, []),
      signatureGroupsByKey.get(batchSignature).push({
        item: batchItem,
        group: batchItemGroup,
        descriptors: sharedMeshRecords,
      })
    declaredIds.push(String(batchItem.id))
  }
  batchSceneRoot.updateMatrixWorld(true)
  const invertedWorldMatrix = batchSceneRoot.matrixWorld.clone().invert(),
    instanceBatchStats: any[] = []
  for (const signatureGroup of signatureGroupsByKey.values()) {
    if (signatureGroup.length < 2) continue
    const groupStats = batchSignatureGroup(runtime, batchSceneRoot, invertedWorldMatrix, signatureGroup)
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
  const modelLoadSnapshot = runtime.externalModelRegistry.modelLoadState()
  ;(runtime.appCtx.threeRenderer.domElement.dataset.externalSharedMaterialCount = String(modelLoadSnapshot.materials)),
    (runtime.appCtx.threeRenderer.domElement.dataset.externalMaterialReuseCount = String(
      modelLoadSnapshot.materialReuses,
    )),
    (runtime.appCtx.threeRenderer.domElement.dataset.externalPrecompilePassCount = String(
      runtime.appCtx.externalPrecompilePassCount,
    )),
    (runtime.appCtx.threeRenderer.domElement.dataset.lightPrecompilePassCount = String(
      runtime.appCtx.lightPrecompilePassCount,
    ))
}

type SceneFloorCap = {
  kind?: string
  regionId?: string
  loops: Array<Array<{ x: number; y: number }>>
  offset?: number
}

type SceneFloorStructure = {
  caps: SceneFloorCap[]
  levels: TrialLayout | null
  base: number
  voids: { openings: Array<Array<{ x: number; y: number }>>; courtyards: Array<Array<{ x: number; y: number }>> }
}

/**
 * 场景级地面结构（对齐上游 `FD` 的 `Zc` + `floorFinishLayers` + `Bw`）：
 * 先按墙体楼板轮廓、房间、洞口、庭院裁切分区铺面，再仅在存在高差分区时推导高差布局。
 * caps 已换算到世界米制；layout 使用裁切后的 cap，而非未经裁切的原始分区轮廓。
 */
function sceneFloorStructureForRuntime(
  appCtx: StudioAppContext,
  ppm: number,
  toWorld: (point: { x: number; y: number }) => { x: number; z: number },
  floorRegions: any,
  wallPolygons?: any[],
): SceneFloorStructure {
  const regions: any[] = Array.isArray(floorRegions) ? floorRegions : [],
    wallFootprints = wallPolygons ?? closedWallFloorPolygonsForScene(appCtx, ppm),
    visibleItems = (appCtx.studioState?.items || []).filter(
      (item: any) => item && !isPlacedItemHidden(appCtx, item.id),
    ),
    finish = sceneFloorFinishLayers({
      floorPolygons: wallFootprints,
      walls: appCtx.studioState?.walls || [],
      items: visibleItems,
      floorRegions: regions,
      ppm,
      toWorld: (point) => {
        const world = toWorld(point)
        return { x: world.x, y: world.z }
      },
    }),
    hasLevels = regions.some((region: any) => region?.levelCm)
  let levels: TrialLayout | null = null
  if (finish.caps.length && hasLevels) {
    try {
      levels = trialLayout(finish.caps, regions)
    } catch {
      levels = null
    }
  }
  const caps: SceneFloorCap[] = levels
    ? levels.caps.map((cap) => ({
        kind: cap.kind || cap.finish || 'theme',
        regionId: cap.regionId,
        loops: cap.loops,
        offset: cap.offset,
      }))
    : finish.caps.map((cap) => ({
        kind: cap.kind,
        regionId: cap.regionId,
        loops: cap.loops,
        offset: 0,
      }))
  return {
    caps,
    levels,
    base: levels?.base || 0,
    voids: { openings: finish.openings, courtyards: finish.courtyards },
  }
}

/** 场景楼板轮廓（与 `cachedWallPolygons` 同源：`closedWallFloorPolygons(walls, tolerance)`）。 */
function closedWallFloorPolygonsForScene(appCtx: StudioAppContext, ppm: number): any[] {
  return closedWallFloorPolygons(appCtx.studioState?.walls || [], Math.max(1, ppm * 0.01))
}

/** 写入住户户型地面元数据，供选择作用域判定（`getDefaultSelectionScope`）对比院落变更。 */
function syncFloorFinishCourtyards(appCtx: StudioAppContext, ppm: number, wallPolygons: any[], floorRegions: any) {
  const sceneRoot = appCtx.sceneRootNode
  if (!sceneRoot) return
  sceneRoot.userData.floorFinishCourtyards = '[]'
  if (!(Array.isArray(floorRegions) && floorRegions.length && wallPolygons.length)) return
  const rooms = closedWallRoomPolygons(appCtx.studioState.walls, Math.max(1, ppm * 0.01)),
    visibleItems = appCtx.studioState.items.filter((item: any) => !isPlacedItemHidden(appCtx, item.id))
  sceneRoot.userData.floorFinishCourtyards = JSON.stringify(floorRegionVoids(visibleItems, rooms, ppm).courtyards)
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
    ),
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
      compactStaticDeviceParts(THREE, layerItemModel, layerItem.type, buildStaticMaterialKey),
      runtime.isEmbeddedStage &&
        Object.assign(layerItemModel.userData, {
          editorModelId: layerModelId,
          editorFloorId: runtime.appCtx.activeFloorId,
        }),
      runtime.isEmbedStageMode &&
        ['smallcar', 'suv', 'scooter'].includes(layerItem.type) &&
        (layerItemModel.userData.preserveDetailedSurface = true),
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
          })),
      layerItemModel.position.set(
        world.x,
        (Number(layerItem.elevation) || 0) + (layerPlacements.get(layerItem.id)?.offset ?? 0),
        world.z,
      ),
      applyItemOrientation(layerItemModel, layerItem),
      applyItemTiltPivot(layerItemModel, layerItem),
      /*
       * 3D 视口编辑的拾取依据。
       * 合批时原件会被移除、只剩 InstancedMesh 的 `instanceItemIds`，所以两处都要能定位物件：
       * 未合批的 Group 靠这里的 tag，合批的靠实例表。
       */
      (layerItemModel.userData.editorItemId = layerItem.id),
      (layerItemModel.userData.modelLayer = layerKey),
      runtime.appCtx.sceneRootNode.add(layerItemModel),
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
    runtime.buildCourtyardFoundation(floorWorldMapper)),
    runtime.setupSceneShadows(layerShadowRoot, {
      rebuildAtlas: !preserveLayerLightCache,
    }),
    applyShadowReceiverTrial(runtime.appCtx.sceneRootNode),
    runtime.isEmbeddedStage && cacheObjectTransforms(runtime.appCtx.sceneRootNode, THREE.Object3D),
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
        return floorItem.type === 'pillar' && normalizePillarShape(floorItem.pillarShape) === pillarShape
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
              (ALL_ITEM_MODELS as any)[assetModelKey] || userDecorationModelDefinition(assetModelKey),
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
      (ALL_ITEM_MODELS as any)[modelTypeFilterKey] || userDecorationModelDefinition(modelTypeFilterKey),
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
  const hasPendingModels = pending > 0 || runtime.appCtx.isModelLoadPending || runtime.appCtx.replacementFrameCount > 0
  runtime.updateModelLoadIndicator(modelLoaderEntry, hasPendingModels),
    runtime.modelLoadingStatusElement &&
      (runtime.appCtx.orbitControls &&
        !runtime.appCtx.isInteractionLocked &&
        (runtime.appCtx.orbitControls.enabled = !hasPendingModels),
      (runtime.modelLoadingStatusElement.hidden = !hasPendingModels),
      runtime.modelLoadingStatusElement
        .querySelector('span:last-child')
        ?.replaceChildren(
          document.createTextNode(pending > 0 ? '正在加载模型… ' + pending : hasPendingModels ? '正在完成模型…' : ''),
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
    const presentationPending = runtime.modelPresentationState.pending
    if (
      ((runtime.modelPresentationState.pending = isPresentationPending),
      !runtime.modelPresentationState.presented || presentationPending || !isPresentationPending)
    )
      return
    const pendingModelCount = loadStateSnapshot.pending ?? loadStateSnapshot.active + loadStateSnapshot.queued
    runtime.emitRuntimeDiagnostic(pendingModelCount > 0 ? 'models-loading-resumed' : 'models-completion-resumed', {
      pending: pendingModelCount,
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
  refreshBaseLighting(),
    disposeFloorScene(),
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
  ;(groundPlane.rotation.x = -Math.PI / 2),
    (groundPlane.position.y = groundShadowPlaneY + floorLevelBase),
    (groundPlane.receiveShadow = false),
    (groundPlane.userData.exportRole = 'background'),
    (groundPlane.userData.groundReflectionReceiver = true),
    (groundPlane.userData.regionFloorId = appCtx.activeFloorId),
    appCtx.sceneRootNode.add(groundPlane),
    createGroundGrid(appCtx, groundPlaneSize, backgroundSettingsSnapshot, groundShadowPlaneY + floorLevelBase)
  const floorMaterial = createFloorMaterial(floorStructure.caps.length ? 'wallTop' : 'floorWood')
  syncFloorFinishCourtyards(appCtx, buildStudioSceneScenePixelsPerMeter, wallPolygons, buildStudioSceneFloorRegions)
  ;(appCtx.sceneRootNode.userData.floorEdgeIndoorLoops = []), delete appCtx.sceneRootNode.userData.floorEdgeKey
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
      buildGroundShadow(floorOpeningIndoorLoop, groundShadowPlaneY + floorLevelBase),
        appCtx.sceneRootNode.userData.floorEdgeIndoorLoops.push(floorOpeningIndoorLoop)
    },
    addGroundPlateMesh = (floorPlateGeometry: any, groundPlateGeometry: any, isVerticalFloorPlate: any) => {
      const groundPlateMesh = new THREE.Mesh(groundPlateGeometry, floorMaterial)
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
      buildGroundShadow(openingDifferenceWorldLoop, groundShadowPlaneY + floorLevelBase, floorOpeningLoops),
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
  }),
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
      compactStaticDeviceParts(THREE, itemModel, placedItem.type, buildStaticMaterialKey),
      isEmbeddedStage &&
        Object.assign(itemModel.userData, {
          editorModelId: placedModelId,
          editorFloorId: appCtx.activeFloorId,
        }),
      isEmbedStageMode &&
        ['smallcar', 'suv', 'scooter'].includes(placedItem.type) &&
        (itemModel.userData.preserveDetailedSurface = true),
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
          })),
      itemModel.position.set(
        placedItemWorldPoint.x,
        (placedItem.elevation || 0) + (floorPlacements?.get(placedItem.id)?.offset ?? 0),
        placedItemWorldPoint.z,
      ),
      applyItemOrientation(itemModel, placedItem),
      // 三轴倾斜：朝向量完再按包围盒中心补偿位置（否则会绕地面锚点甩出去）。
      applyItemTiltPivot(itemModel, placedItem),
      (itemModel.userData.modelLayer = lampItemTypeSet.has(placedItem.type) ? 'lights' : 'items'),
      (itemModel.userData.exportRole = placedItem.type === 'planlabel' ? 'label' : 'plan'),
      appCtx.sceneRootNode.add(itemModel),
      lampItemTypeSet.has(placedItem.type) ||
        placedItemRecords.push({
          item: placedItem,
          group: itemModel,
        })
  }
  batchSharedMeshes(appCtx.sceneRootNode, placedItemRecords),
    isEmbedStageMode &&
      (new URLSearchParams(window.location.search).get('wall-trial') ?? defaultWallRuntimeProfile)
        .split(',')
        .includes('merge') &&
      mergeWallBands(THREE, appCtx.sceneRootNode, mergeGeometriesImpl),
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
      ),
    mergeStaticItemMeshes(appCtx.sceneRootNode, placedItemRecords),
    // 材质主题：墙体（着色器 uniform）、墙顶、整块楼板与分区板是按槽位标记统一套用的。
    // 单层模式走 `buildStudioScene`（不经过 `buildArchitectureLayer`），所以这里也要调用一次，
    // 否则「改了墙面颜色，3D 里没反应」。
    applyMaterialThemeToTree(three, appCtx.sceneRootNode, materialThemeController(), backgroundSettingsSnapshot),
    appCtx.sceneRootNode.traverse((sceneNodeForFlags: any) => {
      sceneNodeForFlags !== appCtx.sceneRootNode &&
        !sceneNodeForFlags.userData.exportRole &&
        (sceneNodeForFlags.userData.exportRole = 'plan')
    }),
    setupSceneShadows(appCtx.sceneRootNode, {
      rebuildAtlas: !preserveLightCache,
    }),
    applyShadowReceiverTrial(appCtx.sceneRootNode),
    isEmbeddedStage && cacheObjectTransforms(appCtx.sceneRootNode, THREE.Object3D),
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
  const sceneBoundsBox = new THREE.Box3()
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
  const sceneBounds = runtime.computeSceneBounds()
  if (sceneBounds.isEmpty()) return false
  runtime.appCtx.sceneRootNode.updateWorldMatrix(true, true),
    runtime.appCtx.mainDirectionalLight.updateWorldMatrix(true, false),
    runtime.appCtx.mainDirectionalLight.target.updateWorldMatrix(true, false)
  const shadowCamera = runtime.appCtx.mainDirectionalLight.shadow.camera,
    setFromMatrixPosition = new THREE.Vector3().setFromMatrixPosition(runtime.appCtx.mainDirectionalLight.matrixWorld),
    shadowTarget = new THREE.Vector3().setFromMatrixPosition(runtime.appCtx.mainDirectionalLight.target.matrixWorld)
  shadowCamera.position.copy(setFromMatrixPosition),
    shadowCamera.lookAt(shadowTarget),
    shadowCamera.updateMatrixWorld(true)
  const sceneMinPoint = new THREE.Vector3(Infinity, Infinity, Infinity),
    sceneMaxPoint = new THREE.Vector3(-Infinity, -Infinity, -Infinity)
  for (const sceneBoundsX of [sceneBounds.min.x, sceneBounds.max.x])
    for (const sceneBoundsY of [sceneBounds.min.y, sceneBounds.max.y])
      for (const sceneBoundsZ of [sceneBounds.min.z, sceneBounds.max.z]) {
        const sceneCornerPoint = new THREE.Vector3(sceneBoundsX, sceneBoundsY, sceneBoundsZ).applyMatrix4(
          shadowCamera.matrixWorldInverse,
        )
        sceneMinPoint.min(sceneCornerPoint), sceneMaxPoint.max(sceneCornerPoint)
      }
  const sceneSpan = Math.max(sceneMaxPoint.x - sceneMinPoint.x, sceneMaxPoint.y - sceneMinPoint.y, 1),
    groundExtent = Math.max(minPointDistance, sceneSpan * 0.05),
    sceneMinDepth = -sceneMaxPoint.z,
    sceneMaxDepth = -sceneMinPoint.z,
    shadowExtent = Math.max(minPointDistance, (sceneMaxDepth - sceneMinDepth) * 0.08)
  return (
    (shadowCamera.left = sceneMinPoint.x - groundExtent),
    (shadowCamera.right = sceneMaxPoint.x + groundExtent),
    (shadowCamera.bottom = sceneMinPoint.y - groundExtent),
    (shadowCamera.top = sceneMaxPoint.y + groundExtent),
    (shadowCamera.near = Math.max(0.1, sceneMinDepth - shadowExtent)),
    (shadowCamera.far = Math.max(shadowCamera.near + 1, sceneMaxDepth + shadowExtent)),
    shadowCamera.updateProjectionMatrix(),
    (runtime.appCtx.mainDirectionalLight.shadow.needsUpdate = true),
    true
  )
}

export function updateCameraView(runtime: StudioAppRuntime, cameraViewOptions: UpdateCameraViewOptions = {}) {
  if (!runtime.appCtx.threeCamera || !runtime.appCtx.orbitControls) return
  const viewMode =
      cameraViewOptions.view === 'top' ? 'top' : cameraViewOptions.view === 'free' ? 'free' : runtime.getCameraView(),
    cameraTopRotation = runtime.getCameraTopRotation(),
    isShowingAllFloors = runtime.getPreviewFloorMode() === 'all',
    cameraViewPpm = runtime.getPixelsPerMeter() || 100,
    contentBounds = runtime.getSceneContentBounds(),
    courtyardBounds = runtime.computeCourtyardBounds(),
    sceneBounds =
      courtyardBounds ||
      runtime.computeSceneBounds({
        excludeModelLayers: new Set(['items', 'lights']),
      }),
    sceneSize =
      (isShowingAllFloors || courtyardBounds) && !sceneBounds.isEmpty()
        ? sceneBounds.getSize(new THREE.Vector3())
        : null,
    sceneCenterVector = sceneBounds.isEmpty() ? null : sceneBounds.getCenter(new THREE.Vector3()),
    cameraTargetRadius = sceneSize
      ? clamp(Math.max(sceneSize.x, sceneSize.z), 5, 100)
      : clamp(Math.max(contentBounds.width, contentBounds.height) / cameraViewPpm, 5, 35),
    sceneHeight = sceneSize
      ? sceneSize.y
      : Math.max(0, ...runtime.appCtx.studioState.walls.map((viewWall) => viewWall.height || 0)),
    cameraViewOptionsCameraDistance = Math.max(cameraTargetRadius * 1.18, cameraTargetRadius + sceneHeight * 0.32)
  ;(runtime.appCtx.threeCamera.userData.frameSize = cameraViewOptionsCameraDistance),
    (runtime.appCtx.threeCamera.userData.cameraView = viewMode),
    (runtime.appCtx.threeCamera.userData.topRotation = cameraTopRotation)
  const cameraTarget = sceneCenterVector
    ? new THREE.Vector3(sceneCenterVector.x, sceneCenterVector.y, sceneCenterVector.z)
    : new THREE.Vector3(0, Math.min(0.78, cameraTargetRadius * 0.055), 0)
  let cameraDistanceResult
  if (runtime.appCtx.threeCamera.isPerspectiveCamera) {
    ;(runtime.appCtx.threeCamera.aspect = runtime.appCtx.threeCamera.userData.viewportAspect || 1),
      runtime.applyCameraFocalLength()
    const cameraFovDistance =
      cameraViewOptionsCameraDistance /
      (2 * Math.tan(THREE.MathUtils.degToRad(runtime.appCtx.threeCamera.getEffectiveFOV()) / 2))
    cameraDistanceResult = Math.max(cameraFovDistance * 1.04, cameraTargetRadius * 1.65, 8)
  } else
    runtime.applyOrthoFrame(cameraViewOptionsCameraDistance, runtime.appCtx.threeCamera.userData.viewportAspect || 1),
      (cameraDistanceResult = Math.max(cameraTargetRadius * 3.2, 18))
  if (viewMode === 'top')
    runtime.appCtx.threeCamera.up.copy(runtime.buildCameraUpVector(cameraTopRotation)),
      runtime.appCtx.threeCamera.position.set(cameraTarget.x, cameraTarget.y + cameraDistanceResult, cameraTarget.z)
  else {
    runtime.appCtx.threeCamera.up.set(0, 1, 0)
    const cameraDirectionUnit = new THREE.Vector3(1.08, 1.7, 1.12).normalize()
    runtime.appCtx.threeCamera.position.copy(cameraTarget).addScaledVector(cameraDirectionUnit, cameraDistanceResult)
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
      const axisLockedPoint = axisLockedPointImpl(dragStartPoint, dragEndPoint)
      return {
        ...axisLockedPoint,
        kind: 'axis',
        distance: distanceImpl(dragStartPoint, axisLockedPoint.point),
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
  return snapPoint(dragStartPoint, runtime.appCtx.studioState.walls, {
    zoom: runtime.appCtx.planView.zoom,
    screenTolerance: clamp(Math.round(finite(settings.snapTolerance, 13)), 6, 24),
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
    distanceImpl(measurementRecord.point, runtime.appCtx.snapEndpointPoint) <= measurementTolerance
  )
}

export function buildCourtyardFoundation(
  runtime: StudioAppRuntime,
  { ppm: courtyardPixelsPerMeter, toWorld: courtyardToWorld, levels: courtyardLevels }: any,
) {
  const floorEdgeIndoorLoops = runtime.appCtx.sceneRootNode.userData.floorEdgeIndoorLoops
  if (!floorEdgeIndoorLoops) return
  const resolvedLevels =
      courtyardLevels === undefined
        ? sceneFloorStructureForRuntime(
            runtime.appCtx,
            courtyardPixelsPerMeter,
            courtyardToWorld,
            runtime.getActiveFloor()?.floorRegions,
          ).levels
        : courtyardLevels,
    roomLoops = closedWallRoomPolygons(runtime.appCtx.studioState.walls, Math.max(1, courtyardPixelsPerMeter * 0.01)),
    courtyardDrawingList = runtime.appCtx.studioState.items.filter(
      (courtyardDrawingItem) =>
        (courtyardDrawingItem.type === 'courtyard-area' || courtyardDrawingItem.type === 'courtyard-fence') &&
        !enclosedDrawing(courtyardDrawingItem, roomLoops, courtyardPixelsPerMeter),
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
      resolvedLevels?.base,
    ])
  if (runtime.appCtx.sceneRootNode.userData.floorEdgeKey === courtyardSignature) return
  for (const foundationChildObject of [...runtime.appCtx.sceneRootNode.children])
    (foundationChildObject.userData.exportRole === 'outline' || foundationChildObject.userData.courtyardFoundation) &&
      (runtime.appCtx.sceneRootNode.remove(foundationChildObject), runtime.disposeObjectTree(foundationChildObject))
  runtime.appCtx.sceneRootNode.userData.floorEdgeKey = courtyardSignature
  const courtyardFootprintLoops = courtyardDrawingList.length
      ? courtyardFootprintLoopsImpl(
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
    outerFootprintLoops = courtyardFootprintLoops.filter((footprintLoop: any) => polygonArea(footprintLoop) > 0)
  runtime.appCtx.sceneRootNode.userData.courtyardBaseLoops = []
  if (courtyardDrawingList.length && outerFootprintLoops.length) {
    const cutoutLoops = [
        ...floorEdgeIndoorLoops.map((cutoutIndoorLoopGroup: any) =>
          cutoutIndoorLoopGroup.map((cutoutIndoorPoint: any) => ({
            x: cutoutIndoorPoint.x,
            y: cutoutIndoorPoint.z,
          })),
        ),
        ...courtyardFootprintLoops.filter((holeFootprintLoop: any) => polygonArea(holeFootprintLoop) < 0),
        ...(runtime.appCtx.sceneRootNode.userData.floorEdgeOpenings || []),
      ],
      holedFootprintLoops = subtractPolygonLoops(outerFootprintLoops, cutoutLoops, 0.00001),
      holedFootprintShapes = runtime.buildShapesWithHoles(holedFootprintLoops)
    if (holedFootprintShapes.length) {
      const foundationMesh = new THREE.Mesh(
        new THREE.ExtrudeGeometry(holedFootprintShapes, {
          depth: 0.16,
          bevelEnabled: false,
          steps: 1,
        }),
        runtime.createFloorMaterial('wallTop'),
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
        runtime.backgroundSettings().naturalWood && (foundationMesh.userData.architectureSharedMaterial = true),
        (runtime.appCtx.sceneRootNode.userData.courtyardBaseLoops = holedFootprintLoops),
        runtime.appCtx.sceneRootNode.add(foundationMesh)
    }
  }
  if (resolvedLevels) {
    const contactShadowMesh = runtime.appCtx.sceneRootNode.children.find(
      (childObject: any) => childObject.userData?.levelContactPolygons,
    )
    if (contactShadowMesh) {
      const previousContactGeometry = contactShadowMesh.geometry
      ;(contactShadowMesh.geometry = createWallContactShadowGeometryCore(
        runtime.studioWallsDeps(),
        contactShadowMesh.userData.levelContactPolygons,
        contactShadowMesh.userData.contactY,
        resolvedLevels,
      )),
        previousContactGeometry?.dispose?.()
    }
  }
  if (runtime.appCtx.studioState.settings.floorEdgeVisible !== false) {
    if (!courtyardDrawingList.length && resolvedLevels?.base) {
      for (const closedFootprintLoop of outerFootprintLoops)
        buildFloorEdgeOutline(
          runtime.appCtx,
          closedFootprintLoop.map((perimeterPoint: any) => ({
            x: perimeterPoint.x,
            z: perimeterPoint.y,
          })),
          floorEdge,
          resolvedLevels.base - 0.168,
        )
      return
    }
    for (const closedFootprintLoop of outerFootprintLoops)
      buildFloorEdgeOutline(
        runtime.appCtx,
        courtyardDrawingList.length
          ? outerPerimeterLine(closedFootprintLoop)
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
      groundShadowHoleCount = groundShadowHoles.length
        ? runtime.buildShapesWithHoles(subtractPolygonLoops([shadowLayerPoints], groundShadowHoles))
        : runtime.createOutlinePath(THREE.Shape, shadowLayerPoints),
      groundShadowMesh = new THREE.Mesh(
        new THREE.ShapeGeometry(groundShadowHoleCount, 1),
        new THREE.MeshBasicMaterial({
          color: 329482,
          transparent: true,
          opacity: shadowLayerConfig.opacity,
          depthWrite: false,
          toneMapped: false,
          side: THREE.DoubleSide,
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
  const previewFloorMode = runtime.getPreviewFloorMode(),
    shouldEnableFloorPreview = (runtime.appCtx.studioProject?.floors.length || 0) > 1
  for (const floorPreviewButton of runtime.previewFloorControls) {
    const isActiveFloorPreviewButton = floorPreviewButton.dataset.previewFloor === previewFloorMode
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
  const transitionEnd = beginViewportTransition(
    runtime.selectElement?.('#preview-3d') as HTMLElement | null,
    previewFloorId === 'all' ? '正在切换到全楼叠层预览…' : '正在切换楼层预览…',
    { minVisibleMs: 260 },
  )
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
  transitionEnd()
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
    activeFloorId = runtime.appCtx.activeFloorId,
    sceneOrigin = runtime.appCtx.sceneModelOrigin
  runtime.refreshBaseLighting(),
    runtime.disposeFloorScene(),
    runtime.refreshSceneRender({
      shadows: true,
      scene: true,
      preserveLightCache: preserveLightCacheSnapshot,
    })
  const floorsByElevation = [...runtime.appCtx.studioProject.floors].sort(
      (firstFloor, secondFloor) => firstFloor.elevation - secondFloor.elevation,
    ),
    floorGap = runtime.appCtx.pendingRuntimeSettings
      ? finite(runtime.appCtx.studioProject.exportFloorGap, 3)
      : finite(runtime.appCtx.studioProject.previewFloorGap, 3)
  for (const [floorSortIndex, preserveLightCacheSnapshotFloorRecord] of floorsByElevation.entries()) {
    const floorGroupContainer = new THREE.Group()
    ;(floorGroupContainer.name = 'floor-' + preserveLightCacheSnapshotFloorRecord.id),
      (floorGroupContainer.userData.floorId = preserveLightCacheSnapshotFloorRecord.id),
      (floorGroupContainer.userData.floorUnderfloorHeating =
        preserveLightCacheSnapshotFloorRecord.underfloorHeating === true)
    try {
      ;(runtime.appCtx.sceneRootNode = floorGroupContainer),
        (runtime.appCtx.studioState = preserveLightCacheSnapshotFloorRecord.scene),
        (runtime.appCtx.activeFloorId = preserveLightCacheSnapshotFloorRecord.id),
        (runtime.appCtx.sceneModelOrigin = {
          x: finite(preserveLightCacheSnapshotFloorRecord.originX, 0),
          y: finite(preserveLightCacheSnapshotFloorRecord.originY, 0),
        }),
        runtime.buildStudioScene({
          preserveLightCache: preserveLightCacheSnapshot,
        })
    } catch (floorBuildError: any) {
      throw (runtime.disposeObjectTree(floorGroupContainer), floorBuildError)
    } finally {
      ;(runtime.appCtx.sceneRootNode = rootForFloors),
        (runtime.appCtx.studioState = viewModelForFloors),
        (runtime.appCtx.activeFloorId = activeFloorId),
        (runtime.appCtx.sceneModelOrigin = sceneOrigin)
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
      finite(preserveLightCacheSnapshotFloorRecord.offsetX, 0),
      floorSortIndex * floorGap,
      finite(preserveLightCacheSnapshotFloorRecord.offsetZ, 0),
    ),
      (floorGroupContainer.rotation.y = -THREE.MathUtils.degToRad(
        finite(preserveLightCacheSnapshotFloorRecord.rotation, 0),
      )),
      rootForFloors.add(floorGroupContainer),
      floorSortIndex < floorsByElevation.length - 1 && (yield)
  }
  ;(runtime.appCtx.sceneRootNode = rootForFloors),
    (runtime.appCtx.studioState = viewModelForFloors),
    (runtime.appCtx.activeFloorId = activeFloorId),
    (runtime.appCtx.sceneModelOrigin = sceneOrigin),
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
    activeFloorId = runtime.appCtx.activeFloorId,
    sceneOrigin = runtime.appCtx.sceneModelOrigin,
    floorsForSync = [...runtime.appCtx.studioProject.floors].sort(
      (firstSortFloor, secondSortFloor) => firstSortFloor.elevation - secondSortFloor.elevation,
    )
  if (
    floorsForSync.some(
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
    for (const [floorSyncIndex, syncFloorRecord] of floorsForSync.entries())
      if (
        layerKeySet.has(syncFloorRecord.id) &&
        ((runtime.appCtx.sceneRootNode = rootForFloorSync.children.find(
          (matchingFloorChild: any) => matchingFloorChild.userData?.floorId === syncFloorRecord.id,
        )),
        (runtime.appCtx.studioState = syncFloorRecord.scene),
        (runtime.appCtx.activeFloorId = syncFloorRecord.id),
        (runtime.appCtx.sceneModelOrigin = {
          x: finite(syncFloorRecord.originX, 0),
          y: finite(syncFloorRecord.originY, 0),
        }),
        runtime.appCtx.sceneRootNode.position.set(
          finite(syncFloorRecord.offsetX, 0),
          floorSyncIndex * runtime.appCtx.studioProject.previewFloorGap,
          finite(syncFloorRecord.offsetZ, 0),
        ),
        runtime.appCtx.sceneRootNode.rotation.set(0, -THREE.MathUtils.degToRad(finite(syncFloorRecord.rotation, 0)), 0),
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
      (runtime.appCtx.activeFloorId = activeFloorId),
      (runtime.appCtx.sceneModelOrigin = sceneOrigin)
  }
  runtime.setupSceneShadows(rootForFloorSync), runtime.computeSceneExtent()
}

export function createFloorWorldMapper(runtime: StudioAppRuntime) {
  const floorMapperPpm = runtime.getPixelsPerMeter()
  if (!floorMapperPpm) return null
  const sceneOrigin =
      runtime.appCtx.sceneModelOrigin || sceneModelOrigin(runtime.appCtx.studioState, runtime.getActiveFloor()),
    floorMapperOriginX = sceneOrigin.x,
    floorMapperOriginY = sceneOrigin.y
  const floorMapper = {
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
    },
    floorRegions = runtime.getActiveFloor()?.floorRegions || [],
    floorStructure = sceneFloorStructureForRuntime(
      runtime.appCtx,
      floorMapperPpm,
      floorMapper.toWorld,
      floorRegions,
      floorMapper.floorPolygons,
    ),
    levels = floorStructure.levels,
    placements = levels
      ? trialPlacements(levels, runtime.appCtx.studioState.items, (placementItem: any) => {
          const placementWorldPoint = floorMapper.toWorld({
            x: Number(placementItem.x) || 0,
            y: Number(placementItem.y) || 0,
          })
          return { x: placementWorldPoint.x, z: placementWorldPoint.z }
        })
      : null
  return {
    ...floorMapper,
    floorRegions,
    floorStructure,
    levels,
    levelState: levels
      ? {
          levels,
          placements,
          toWorld: floorMapper.toWorld,
          origin: floorMapper.origin,
        }
      : undefined,
  }
}

export function buildFloorAtIndex(runtime: StudioAppRuntime, requestedLayerSet: any, sceneLayerOptions: any) {
  const floorBuildRoot = runtime.appCtx.sceneRootNode,
    sceneOrigin = runtime.appCtx.sceneModelOrigin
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
        x: finite(floorRecordAtId.originX, 0),
        y: finite(floorRecordAtId.originY, 0),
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
    ;(runtime.appCtx.sceneRootNode = floorBuildRoot), (runtime.appCtx.sceneModelOrigin = sceneOrigin)
  }
}

export function buildLayerForFloor(
  runtime: StudioAppRuntime,
  floorLayerKey: any,
  layerFloorOptions: Record<string, any> = {},
) {
  const layerFloorRoot = runtime.appCtx.sceneRootNode,
    viewModelForLayer = runtime.appCtx.studioState,
    activeFloorId = runtime.appCtx.activeFloorId,
    sceneOrigin = runtime.appCtx.sceneModelOrigin,
    floorsForLayers = [...(runtime.appCtx.studioProject?.floors || [])].sort(
      (firstLayerFloor, secondLayerFloor) => firstLayerFloor.elevation - secondLayerFloor.elevation,
    )
  if (!layerFloorRoot || !floorsForLayers.length) return false
  try {
    for (const layerFloorRecord of floorsForLayers) {
      const layerFloorGroup = layerFloorRoot.children.find(
        (layerFloorChild: any) => layerFloorChild.userData?.floorId === layerFloorRecord.id,
      )
      if (!layerFloorGroup) return false
      ;(runtime.appCtx.sceneRootNode = layerFloorGroup),
        (runtime.appCtx.studioState = layerFloorRecord.scene),
        (runtime.appCtx.activeFloorId = layerFloorRecord.id),
        (runtime.appCtx.sceneModelOrigin = {
          x: finite(layerFloorRecord.originX, 0),
          y: finite(layerFloorRecord.originY, 0),
        }),
        runtime.buildLayerGroup(floorLayerKey, {
          ...layerFloorOptions,
          shadowRoot: layerFloorRoot,
        })
    }
  } finally {
    ;(runtime.appCtx.sceneRootNode = layerFloorRoot),
      (runtime.appCtx.studioState = viewModelForLayer),
      (runtime.appCtx.activeFloorId = activeFloorId),
      (runtime.appCtx.sceneModelOrigin = sceneOrigin)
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
  const reorderedFloors = reorderFloors(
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
  const activeFloor = runtime.getActiveFloor(),
    activeFloorIndex = activeFloor
      ? runtime.appCtx.studioProject.floors.findIndex((activeFloorMatch: any) => activeFloorMatch.id === activeFloor.id)
      : -1,
    canAlignFloor = runtime.appCtx.studioProject.floors.length > 1 && activeFloorIndex > 0
  ;(runtime.alignFloorButton.hidden = !canAlignFloor),
    (runtime.alignFloorButton.disabled = !canAlignFloor || !activeFloor?.scene?.calibration),
    (runtime.alignFloorButton.textContent = activeFloor?.aligned ? '重新对齐' : '对齐楼层'),
    runtime.appCtx.alignmentState?.stage === 'reference'
      ? ((runtime.activeToolLabel.textContent = '楼层对齐 · 参照层'),
        (runtime.toolHelpElement.textContent =
          '点击' + runtime.appCtx.alignmentState.referenceFloor.name + '上的楼梯角、墙角或柱点；Esc 取消'))
      : runtime.appCtx.alignmentState?.stage === 'current' &&
        ((runtime.activeToolLabel.textContent = '楼层对齐 · 当前层'),
        (runtime.toolHelpElement.textContent = '点击' + activeFloor.name + '上的相同位置；系统会自动重合上下楼层'))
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
  const planCanvas = (globalThis.document.getElementById('plan-canvas') as HTMLCanvasElement | null) ?? null
  const planCrossfadeEnd = createPlanCrossfade(planCanvas)
  const transitionEnd = beginViewportTransition(
    runtime.selectElement?.('#preview-3d') as HTMLElement | null,
    `正在切换到「${String(targetFloor.name || '楼层')}」…`,
    { minVisibleMs: 240 },
  )
  const selectionRequestId = ++runtime.appCtx.floorSelectionRequestId,
    overviewCamera = runtime.getPreviewFloorMode() === 'all' ? runtime.captureOverviewCamera() : null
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
  const backgroundImage = runtime.loadBackgroundImage()
  runtime.isEmbeddedStage || (await backgroundImage),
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
            overviewCamera && runtime.applyCameraState(overviewCamera, overviewCamera.viewportAspect),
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
  planCrossfadeEnd()
  transitionEnd()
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

const three = THREE as unknown as ThreeNamespace

/** 分区板材质参数（由 `plan/floor-finish.ts` 产出）。 */
type FloorFinishCapVisual = SceneFloorCap

/** 环列表 → `THREE.Shape`（正面积外环，负面积洞口挂到包含它的外环上；对齐上游 `shapesFromUnionLoops`）。 */
function floorShapesFromLoops(loops: ReadonlyArray<ReadonlyArray<PlanPt>>): any[] {
  const outerEntries: Array<{ loop: readonly PlanPt[]; area: number; holes: PlanPt[][] }> = [],
    holeQueue: PlanPt[][] = []
  for (const loop of loops || []) {
    const area = polygonArea(loop as any) as number
    if (area > 0) outerEntries.push({ loop, area, holes: [] })
    else if (area < 0) holeQueue.push([...loop])
  }
  if (!outerEntries.length)
    for (const holeLoop of holeQueue.splice(0)) {
      const reversed = [...holeLoop].reverse()
      outerEntries.push({ loop: reversed, area: Math.abs(polygonArea(reversed as any) as number), holes: [] })
    }
  for (const holeLoop of holeQueue) {
    const host = outerEntries
      .filter((entry) => pointInPolygon(holeLoop[0]!, entry.loop as any, 1e-6))
      .sort((left, right) => left.area - right.area)[0]
    host?.holes.push(holeLoop)
  }
  return outerEntries.map((entry) => {
    const shape = new THREE.Shape()
    entry.loop.forEach((point, pointIndex) => {
      pointIndex === 0 ? shape.moveTo(point.x, point.y) : shape.lineTo(point.x, point.y)
    })
    shape.closePath()
    for (const holeLoop of entry.holes) {
      const holePath = new THREE.Path()
      holeLoop.forEach((holePoint, holePointIndex) => {
        holePointIndex === 0 ? holePath.moveTo(holePoint.x, holePoint.y) : holePath.lineTo(holePoint.x, holePoint.y)
      })
      holePath.closePath()
      shape.holes.push(holePath)
    }
    return shape
  })
}

/** 释放本模块挂载的地面盖板 / 立板 / 盘管节点（几何与材质均为本模块新建）。 */
function disposeFloorFinishVisual(node: any): void {
  node.traverse?.((child: any) => {
    child.geometry?.dispose?.()
    const material = child.material
    if (Array.isArray(material)) material.forEach((entry: any) => entry?.dispose?.())
    else material?.dispose?.()
  })
}

function disposePreviousFloorFinishVisuals(root: any): void {
  for (const staleNode of [...root.children]) {
    if (
      staleNode.userData?.floorFinishCap !== true &&
      staleNode.userData?.floorRegionRiser !== true &&
      staleNode.userData?.underfloorHeating !== true &&
      staleNode.userData?.floorRegionPlates !== true
    )
      continue
    root.remove(staleNode)
    disposeFloorFinishVisual(staleNode)
  }
}

type SceneFloorVisualMountOptions = {
  appCtx: StudioAppContext
  toWorld: (point: PlanPt) => { x: number; z: number }
  floorSurfaceY: number
  sceneStyle: string
  naturalWood: boolean
  floorRegions: ReadonlyArray<any>
  caps: ReadonlyArray<FloorFinishCapVisual>
  layout: TrialLayout | null
  createSlabMaterial: (slot?: 'floorWood' | 'wallTop') => any
  slabMaterial?: any
  floorRecord?: any
  /** 整层重建时主楼板已按 cap 去顶，不需要旧式「隐藏整板」兜底。 */
  slabStripped?: boolean
}

/**
 * 挂载 0.9.8 地面铺面盖板 / 高差立板 / 地暖盘管（对齐上游 `FD` + `z7`）：
 * - 盖板轮廓来自 `floorFinishLayers` 裁切后的 cap（不是原始分区轮廓）；
 * - `theme` 盖板用独立 `floorWood` 材质，`wood`/`tile` 用 `createFloorFinishMaterial`（色档走分区 tones）；
 * - 有高差时盖板加 `trialLevel`，相邻高差立板用 `wallTop` 材质并挂 `regionReceiverKind = 'wall'`。
 */
function mountFloorFinishVisualsForScene(options: SceneFloorVisualMountOptions): void {
  const {
      appCtx,
      toWorld,
      floorSurfaceY,
      sceneStyle,
      naturalWood,
      floorRegions,
      caps,
      layout,
      createSlabMaterial,
      floorRecord,
    } = options,
    root = appCtx.sceneRootNode
  if (!root) return
  disposePreviousFloorFinishVisuals(root)
  const activeFloorId = appCtx.activeFloorId,
    hasOffset = caps.some((cap) => Boolean(cap.offset)),
    regionsList = Array.isArray(floorRegions) ? floorRegions : [],
    baseMaterial = options.slabMaterial || createSlabMaterial('wallTop')
  for (const cap of caps) {
    const kind = (cap.kind || 'theme') as 'theme' | 'wood' | 'tile',
      region = cap.regionId ? regionsList.find((entry: any) => entry?.id === cap.regionId) : undefined
    let material: any
    if (kind === 'theme') {
      material = createSlabMaterial('floorWood')
    } else {
      const toneKind = kind === 'tile' ? 'tile' : 'wood',
        tone = floorRegionTone(floorRecord, sceneStyle, toneKind, region?.tones)
      material = createFloorFinishMaterial(THREE, toneKind, sceneStyle, baseMaterial, tone)
    }
    tagMaterialThemeSlot(material, kind === 'tile' ? 'floorTile' : 'floorWood')
    const shapes = floorShapesFromLoops(cap.loops)
    if (!shapes.length) {
      material?.dispose?.()
      continue
    }
    const geometry = floorTopGeometry(THREE, shapes),
      mesh = new THREE.Mesh(geometry, material)
    ;(mesh.rotation.x = Math.PI / 2),
      (mesh.position.y = floorSurfaceY + (Number(cap.offset) || 0)),
      (mesh.castShadow = false),
      (mesh.receiveShadow = true)
    Object.assign(mesh.userData, {
      exportRole: 'plan',
      regionReceiverKind: 'floor',
      regionFloorId: activeFloorId,
      floorFinishKind: kind,
      floorRegionId: cap.regionId,
      floorFinishCap: true,
      ...(hasOffset ? { trialLevel: true } : {}),
      ...(material.userData?.naturalWoodKind ? { preserveDetailedSurface: true } : {}),
      ...(kind === 'theme' && naturalWood ? { architectureSharedMaterial: true } : {}),
    })
    root.add(mesh)
  }
  if (layout?.sides.length) {
    const riserMaterial = createSlabMaterial('wallTop'),
      risers = new THREE.Mesh(trialRisers(THREE, layout.sides), riserMaterial)
    ;(risers.position.y = floorSurfaceY), (risers.receiveShadow = true)
    Object.assign(risers.userData, {
      exportRole: 'plan',
      regionReceiverKind: 'wall',
      regionFloorId: activeFloorId,
      floorRegionRiser: true,
      ...(naturalWood ? { architectureSharedMaterial: true } : {}),
    })
    root.add(risers)
  }
  const heating = buildHeatingGroup(
    floorRecord ?? { underfloorHeating: activeFloorId ? false : undefined },
    toWorld,
    floorSurfaceY,
    layout ?? layoutFromRegionsInMeters([], 100),
  )
  if (heating) root.add(heating)
  // 旧式增量路径（未重建主楼板）在出现 cap 时仍需隐藏未去顶的整板，避免共面闪烁。
  if (!options.slabStripped) {
    for (const child of root.children) {
      if (
        child.userData?.regionReceiverKind !== 'floor' ||
        child.userData?.floorFinishCap === true ||
        child.userData?.courtyardFoundation === true ||
        child.userData?.floorSlabStripped === true
      )
        continue
      child.visible = caps.length ? false : true
    }
  }
  root.userData.floorRegionPlatesActive = caps.length > 0
}

/** 盘管分组（没有可画的段时返回 `null`）。 */
function buildHeatingGroup(
  floorRecord: FloorRenderRecord | null | undefined,
  toWorld: (point: PlanPt) => { x: number; z: number },
  floorSurfaceY: number,
  layout: TrialLayout,
): ThreeObject | null {
  const polylines = resolveHeatingPolylines(floorRecord, toWorld)
  if (polylines.length === 0) return null
  const positions = heatingPositions(polylines, floorSurfaceY, layout)
  if (positions.length === 0) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  const lines = new THREE.LineSegments(
    geometry,
    new THREE.LineBasicMaterial({ color: HEATING_COLOR, transparent: true, opacity: 0.72 }),
  )
  lines.userData.underfloorHeating = true
  lines.userData.exportRole = 'plan'
  lines.name = 'underfloor-heating'
  lines.visible = floorRecord?.underfloorHeating === true
  return lines as unknown as ThreeObject
}

/** 折线 → 顶点数组（按分区高差分段并抬升；高差边界补一段竖直立管）。 */
function heatingPositions(polylines: readonly HeatingPolyline[], floorSurfaceY: number, layout: TrialLayout): number[] {
  const positions: number[] = []
  const planPolylines = polylines.map((polyline) => ({
    points: polyline.points.map((point) => ({ x: point.x, y: point.z })),
  }))
  if (!layout.caps.length) {
    for (const polyline of polylines) {
      for (let pointIndex = 1; pointIndex < polyline.points.length; pointIndex += 1) {
        const start = polyline.points[pointIndex - 1]!,
          end = polyline.points[pointIndex]!
        positions.push(start.x, floorSurfaceY + HEATING_LIFT, start.z, end.x, floorSurfaceY + HEATING_LIFT, end.z)
      }
    }
    return positions
  }
  for (const run of levelPipes(
    planPolylines.map((polyline) => polyline.points),
    layout,
    0.019,
  )) {
    for (let pointIndex = 1; pointIndex < run.length; pointIndex += 1) {
      const start = run[pointIndex - 1]!,
        end = run[pointIndex]!
      positions.push(
        start.x,
        floorSurfaceY + HEATING_LIFT + start.offset,
        start.y,
        end.x,
        floorSurfaceY + HEATING_LIFT + end.offset,
        end.y,
      )
    }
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
type SceneNodeLike = {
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

type WallFurniturePlan = {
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
function planWallFurniture(root: unknown, visibleIds: Iterable<string>): WallFurniturePlan | null {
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
function finishWallFurniture(root: unknown, visibleIds: Iterable<string>): number {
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
          const movingFloorId = runtime.appCtx.movingFloorId,
            isDropPositionAfter = element.dataset.dropPosition === 'after'
          ;(runtime.appCtx.movingFloorId = ''),
            runtime.clearDropIndicator(),
            runtime.moveFloorRow(movingFloorId, floorRowRecord.id, isDropPositionAfter)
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
        const previewSyncMode = runtime.getPreviewSyncMode() || runtime.appCtx.isMaterialPrecompilePending
        if (((runtime.appCtx.isMaterialPrecompilePending = false), !previewSyncMode)) {
          ;(runtime.appCtx.isSceneDirty = true), runtime.refreshPreviewSync()
          return
        }
        const rebuildScopeSet = new Set(runtime.dirtyFloorIdSet)
        runtime.dirtyFloorIdSet.clear()
        const hasAllFloorsSelected = runtime.appCtx.hasAllFloorsSelected || rebuildScopeSet.has('all')
        runtime.appCtx.hasAllFloorsSelected = false
        const shouldPreserveLightCacheOnRebuild = !runtime.appCtx.isLightCachePreserved
        runtime.appCtx.isLightCachePreserved = false
        const isWarmupDone = typeof runtime.appCtx.isRuntimeWarmupDone < 'u' && runtime.appCtx.isRuntimeWarmupDone
        typeof runtime.appCtx.isRuntimeWarmupDone < 'u' && (runtime.appCtx.isRuntimeWarmupDone = false),
          typeof runtime.stageLoadTiming == 'function' && runtime.stageLoadTiming('rebuild-start'),
          isWarmupDone &&
          !hasAllFloorsSelected &&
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
            : hasAllFloorsSelected || !runtime.appCtx.studioState.walls.length
              ? runtime.rebuildFloorLayers({
                  preserveLightCache: shouldPreserveLightCacheOnRebuild,
                })
              : runtime.buildFloorAtIndex(rebuildScopeSet, {
                  preserveLightCache: shouldPreserveLightCacheOnRebuild,
                  allowTransforms: !isWarmupDone && rebuildScopeSet.size === 1 && rebuildScopeSet.has('items'),
                }),
          typeof runtime.stageLoadTiming == 'function' && runtime.stageLoadTiming('rebuild-end')
        const rendererLost = runtime.appCtx.isRendererLost
        ;(runtime.appCtx.isRendererLost = false),
          runtime.updateExternalModelDataset(),
          (rendererLost || runtime.collectSharedMaterials().length) && runtime.scheduleExternalPrecompile(),
          (runtime.appCtx.isSceneDirty = false),
          runtime.refreshPreviewSync(),
          runtime.appCtx.threeRenderer &&
            runtime.appCtx.threeScene &&
            runtime.appCtx.threeCamera &&
            !runtime.appCtx.isWindowHidden &&
            void warmVisibleSceneShaders(runtime)
      }))
}

export function getSceneContentBounds(runtime: StudioAppRuntime) {
  return sceneContentBounds(runtime.appCtx.studioState)
}

export function computeCourtyardBounds(runtime: StudioAppRuntime, { physicalStack: isPhysicalStack = false } = {}) {
  if (!runtime.appCtx.studioProject?.floors?.length) return null
  const isAllFloors = runtime.getPreviewFloorMode() === 'all',
    candidateFloors = isAllFloors
      ? [...runtime.appCtx.studioProject.floors].sort((floorA, floorB) => floorA.elevation - floorB.elevation)
      : runtime.appCtx.studioProject.floors.filter(
          (isPhysicalStackFloorMatch: any) => isPhysicalStackFloorMatch.id === runtime.appCtx.activeFloorId,
        )
  if (
    !candidateFloors.some((isPhysicalStackFloorCandidate: any) =>
      isPhysicalStackFloorCandidate.scene.items.some(isCourtyardDrawing),
    )
  )
    return null
  const courtyardBoundsBox = new THREE.Box3(),
    floorGapMeters = runtime.appCtx.pendingRuntimeSettings
      ? finite(runtime.appCtx.studioProject.exportFloorGap, 3)
      : finite(runtime.appCtx.studioProject.previewFloorGap, 3)
  return (
    candidateFloors.forEach((isPhysicalStackFloorEntry: any, isPhysicalStackFloorIndex: any) => {
      const isPhysicalStackPixelsPerMeter = isPhysicalStackFloorEntry.scene.calibration?.pixelsPerMeter || 100,
        isPhysicalStackFloorModelOrigin = sceneModelOrigin(isPhysicalStackFloorEntry.scene, isPhysicalStackFloorEntry),
        floorElevationOffset = isAllFloors
          ? isPhysicalStack
            ? isPhysicalStackFloorEntry.elevation - candidateFloors[0].elevation
            : isPhysicalStackFloorIndex * floorGapMeters
          : 0,
        maxCourtyardHeight = Math.max(
          0,
          ...isPhysicalStackFloorEntry.scene.walls.map((isPhysicalStackWallEntry: any) =>
            finite(isPhysicalStackWallEntry.height, isPhysicalStackFloorEntry.scene.settings?.wallHeight || 2.8),
          ),
          ...isPhysicalStackFloorEntry.scene.items
            .filter(isCourtyardDrawing)
            .map(
              (courtyardLevelDrawing: any) =>
                finite(courtyardLevelDrawing.elevation, 0) + finite(courtyardLevelDrawing.height, 0),
            ),
        )
      for (const courtyardBoundaryPoint of courtyardBoundaryPoints(
        isPhysicalStackFloorEntry.scene,
        isPhysicalStackPixelsPerMeter,
      )) {
        const courtyardWorldPoint = isAllFloors
          ? runtime.planToWorldPoint(isPhysicalStackFloorEntry, courtyardBoundaryPoint)
          : {
              x: (courtyardBoundaryPoint.x - isPhysicalStackFloorModelOrigin.x) / isPhysicalStackPixelsPerMeter,
              z: (courtyardBoundaryPoint.y - isPhysicalStackFloorModelOrigin.y) / isPhysicalStackPixelsPerMeter,
            }
        courtyardBoundsBox.expandByPoint(
          new THREE.Vector3(courtyardWorldPoint.x, floorElevationOffset, courtyardWorldPoint.z),
        ),
          courtyardBoundsBox.expandByPoint(
            new THREE.Vector3(courtyardWorldPoint.x, floorElevationOffset + maxCourtyardHeight, courtyardWorldPoint.z),
          )
      }
    }),
    courtyardBoundsBox.isEmpty() ? null : courtyardBoundsBox
  )
}

export function createFloorMaterial(runtime: StudioAppRuntime, slot: 'floorWood' | 'wallTop' = 'floorWood') {
  const backgroundSettingsSnapshot = runtime.backgroundSettings(),
    floorMaterial = new THREE.MeshStandardMaterial({
      color: backgroundSettingsSnapshot.floor,
      roughness: 0.96,
      metalness: 0,
      emissive: backgroundSettingsSnapshot.floor,
      emissiveIntensity: 0.025,
    })
  // 材质主题：整块楼板同时对应「室内木地板 / 瓷砖石材」两个槽。
  // 没有手工分区的户型只有这一块整板，而文档里并不存在「整层铺面类型」这个字段，
  // 所以按「主槽 floorWood + 备选 floorTile」标记，由主题里实际改过的那个槽决定
  // （见 `material-theme-batches` 的备选槽选择）。只标 floorWood 会让选瓷砖地面完全没反应。
  tagMaterialThemeSlot(floorMaterial, slot)
  slot === 'floorWood' && (floorMaterial.userData.hbMaterialSlotAlternatives = ['floorTile'])
  return (decorateWarmFloor(floorMaterial, backgroundSettingsSnapshot), floorMaterial)
}

/**
 * Q01/Q03：场景就绪后的着色器 idle fill + 近场 lite→full 调度。
 *
 * 从 `waitForSceneReady` 拆出，压 `scene-layers-and-floor-build` 行数。
 */

type WarmupRuntime = Parameters<typeof scheduleNearbyModelUpgradesAfterReady>[0]['runtime']

/** 首屏可见预热的时间上限：不卡死异常驱动，但给足逐批链接的完成窗口，避免剩余 program 退回首帧一次性按需编译。 */
const sceneVisibleWarmupBudgetMs = 6000
const visibleSceneWarmupGenerations = new WeakMap<object, number>()

/**
 * 首屏 / 场景重建后的可见优先预热（带渲染闸门）：
 * 逐批提交并在批间等待 program 链接，主渲染在预热完成前主动让出，
 * 避免首次 `renderer.render` 把整场景着色器一次性压进 GPU 进程。
 */
export function warmVisibleSceneShaders(runtime: StudioAppRuntime) {
  const renderer = runtime.appCtx.threeRenderer,
    scene = runtime.appCtx.threeScene,
    camera = runtime.appCtx.threeCamera
  if (!renderer || !scene || !camera) return Promise.resolve(false)
  const generation = (visibleSceneWarmupGenerations.get(runtime) ?? 0) + 1
  visibleSceneWarmupGenerations.set(runtime, generation)
  const isWarmupCurrent = () =>
    visibleSceneWarmupGenerations.get(runtime) === generation &&
    !runtime.appCtx.isDisposed &&
    !runtime.assetLoaderState.disposed
  return precompileShaderPrograms(renderer, scene, camera, isWarmupCurrent, {
    visibleOnly: true,
    gateRender: true,
    pollInterval: 16,
    budgetMs: sceneVisibleWarmupBudgetMs,
  }).catch(() => false)
}

/** 可见优先预编译 → idle fill → 近场模型升级。 */
async function completeSceneReadyWarmup(params: {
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
      gateRender: true,
      pollInterval: 16,
      budgetMs: sceneVisibleWarmupBudgetMs,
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
      floorsBuildTask = runtime.buildFloorsAsync()
    try {
      let shouldWaitForScene = false
      for (; isSceneRevisionCurrent() && revision === runtime.assetLoaderState.revision; ) {
        if (floorsBuildTask.next().done) {
          shouldWaitForScene = true
          break
        }
        await new Promise(requestAnimationFrame)
      }
      if (shouldWaitForScene) {
        runtime.appCtx.isSceneStillLoading = false
        runtime.updateExternalModelDataset()
        runtime.scheduleExternalPrecompile()
        runtime.appCtx.isSceneDirty = false
        runtime.refreshPreviewSync()
        // 首屏先逐批完成可见着色器预热（渲染帧让出），再交给 whenPresented 做首次整帧渲染。
        await warmVisibleSceneShaders(runtime)
        return true
      }
    } finally {
      floorsBuildTask.return()
    }
  }
  return false
}

export async function waitForSceneReady(runtime: StudioAppRuntime, sceneWaitTimeout: any = null) {
  if (!runtime.isEmbedStageMode || !runtime.appCtx.regionLightController || !runtime.appCtx.threeRenderer) return
  const sceneSnapshotRef = runtime.appCtx.sceneRootNode,
    floorsSnapshotRef = runtime.appCtx.threeRenderer,
    threeScene = runtime.appCtx.threeScene,
    cameraSnapshotRef = runtime.appCtx.threeCamera,
    sceneRevision = runtime.appCtx.sceneRevisionCount,
    isSceneStable = () =>
      !runtime.assetLoaderState.disposed &&
      !runtime.appCtx.isDisposed &&
      !document.hidden &&
      runtime.appCtx.isHighDetailQuality &&
      runtime.appCtx.sceneRootNode === sceneSnapshotRef &&
      runtime.appCtx.threeRenderer === floorsSnapshotRef &&
      runtime.appCtx.threeScene === threeScene &&
      runtime.appCtx.threeCamera === cameraSnapshotRef &&
      runtime.appCtx.sceneRevisionCount === sceneRevision
  threeScene.updateMatrixWorld(true),
    runtime.appCtx.regionLightController.sync(cameraSnapshotRef),
    sceneWaitTimeout?.preparePresentationMaterials?.(
      sceneSnapshotRef,
      sceneRevision + ':' + runtime.appCtx.curtainFrameKey,
    )
  await completeSceneReadyWarmup({
    runtime,
    floors: floorsSnapshotRef,
    scene: threeScene,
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
        lighting: normalizeBaseLighting(runtime.appCtx.baseLightingSettings),
        savedLighting: normalizeBaseLighting(runtime.appCtx.studioProject.baseLighting),
        defaults: normalizeBaseLighting(DEFAULT_BASE_LIGHTING),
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
