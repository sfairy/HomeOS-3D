/**
 * 物品模型总装（`buildItemModel`）：按物品类型分派到各构件（墙体 / 家具 / 灯具 / 卫浴 /
 * 影音 / 安防 / 幕布 / 部件族），再统一做姿态、强调发光与性能诊断统计。
 *
 * 从 studio-app.ts 单体整体切出（P4）。它是宿主里最大的单块（约 7.5k 行），
 * 依赖面全部是**只读**句柄：要么是宿主里的兄弟构件函数，要么是宿主持有的可变状态
 * （`studioState` / `activeFloorId` / 诊断统计表 / 主题视图设置）。这些一律经
 * `StudioItemModelDeps` 显式传入，在本文件顶部解构成本地名，正文与迁出前逐字一致。
 */

import { addTelevisionModel } from './models'
import { addTrackCurtain } from '@/studio/shared/scene/curtain-track'
import { squareEdgeItemTypeSet } from './item-catalog'
import { exhaustFanInstallation } from './models'
import { applyItemPosture } from './item-posture'
import { batchFurnitureMeshes } from './batching'
import {
  buildingFootprints,
  fenceOpenings,
  surfaceExclusions,
} from '../plan/courtyard-geometry'
import { createAirerModel } from './models'
import { createCourtyardDrawingModel } from '../plan/courtyard-model'
import { createFanModel } from './models'
import { createFeaturewallModel } from '../materials/feature-wall'
import { createMuralModel } from '../materials/mural'
import { buildSolarPanel } from './solar-panel'
import { createSpeakerModel } from './models'
import { isCourtyardDrawing } from '../loaders/normalization'
import { mergeGeometries } from '/static/vendor/three/0.187.0/BufferGeometryUtils.js'
import * as THREE from '/static/vendor/three/0.187.0/three.module.min.js'
import type { ItemModelScope, StudioItemModelDeps } from './builders'
import { ITEM_MODEL_FAMILIES } from './builders'

/**
 * 物品模型总装需要的外部句柄（**全部只读**：体量最大的那 25 个残留依赖，实测在切片区间内
 * 无一处重新赋值）。函数成员是宿主里的兄弟构件（网格 / 灯具 / 铭牌 / 材质 / 释放 / 合批），
 * 值成员是宿主持有的可变状态（项目文档、当前楼层、诊断统计表、主题视图设置）。
 */

export function buildItemModel(deps: StudioItemModelDeps, modelItem: any, modelShadowIds: any = null) {
  // 解构成本地名后，正文与迁出前逐字一致；25 个句柄在切片区间内均只读。
  const {
    addCylinderMesh,
    applyAccentEmissive,
    createSelectionRef,
    createPlanLabel,
    addLightModel,
    addRugMeshes,
    addStripLightPreview,
    disposeObjectTree,
    mergeMeshesByType,
    createWallSideMaterial,
    createWallTopMaterial,
    applyItemOptimization,
    getPixelsPerMeter,
    cachedWallPolygons,
    backgroundSettings,
    studioState,
    studioTelevisionDeps,
    activeFloorId,
    isEmbeddedStage,
    isPerformanceDiagnostics,
    lampsLayerIndex,
    meshStatsByType,
    nextTenItemTypeSet,
    optimizationItemTypeSet,
    applianceOptimizationTypeSet,
  } = deps
  /** 排气扇贴着墙身：洞口命中时模型厚度取墙厚，否则保留 0.16 的机身厚。 */
  if (modelItem.type === 'exhaust-fan') {
    const exhaustInstallation = exhaustFanInstallation(
      modelItem,
      studioState.walls,
      getPixelsPerMeter(),
      studioState.settings?.wallHeight,
    )
    exhaustInstallation && (modelItem = { ...modelItem, depth: exhaustInstallation.wall.thickness || 0.16 })
  }
  if (isCourtyardDrawing(modelItem)) {
    const excludedSurfaces =
        modelItem.type === 'courtyard-area'
          ? surfaceExclusions(
              modelItem,
              studioState.items,
              buildingFootprints(studioState.walls, cachedWallPolygons(getPixelsPerMeter()), getPixelsPerMeter()),
              getPixelsPerMeter(),
            )
          : [],
      courtyardOptions =
        modelItem.type === 'courtyard-fence'
          ? {
              ...modelItem,
              drawing: {
                ...modelItem.drawing,
                openings: fenceOpenings(modelItem, studioState.items),
              },
            }
          : modelItem,
      courtyardModel = createCourtyardDrawingModel(
        THREE,
        mergeGeometries,
        courtyardOptions,
        backgroundSettings(),
        excludedSurfaces,
      )
    return (
      courtyardModel.traverse((courtyardPart: any) => {
        ;(courtyardPart.userData.exportRole = 'plan'),
          courtyardPart.isMesh && (courtyardPart.userData.regionFloorId = activeFloorId)
      }),
      applyAccentEmissive(courtyardModel, createSelectionRef('item', modelItem.id)),
      courtyardModel
    )
  }
  const itemModelNode = new THREE.Group()
  ;(itemModelNode.userData.squareEdges = squareEdgeItemTypeSet.has(modelItem.type)),
    nextTenItemTypeSet.has(modelItem.type) && (itemModelNode.userData.optimizationBatch = 'v1-next-ten')
  const itemWidth = modelItem.width,
    depth = modelItem.depth,
    itemHeight = modelItem.height,
    backgroundSettingsSnapshot = backgroundSettings(),
    furniture = backgroundSettingsSnapshot.furniture,
    appliance = backgroundSettingsSnapshot.appliance ?? furniture,
    furnitureSoft = modelItem.type === 'sofa' ? (backgroundSettingsSnapshot.sofaFabric ?? backgroundSettingsSnapshot.furnitureSoft) : backgroundSettingsSnapshot.furnitureSoft,
    furnitureLight = backgroundSettingsSnapshot.furnitureLight,
    furnitureDark = backgroundSettingsSnapshot.furnitureDark
  if (modelItem.type === 'solar-panel')
    return (
      buildSolarPanel(itemModelNode, modelItem, {
        appliance,
        furnitureLight,
        warmWood: backgroundSettingsSnapshot.warmWood === true,
        naturalWood: backgroundSettingsSnapshot.naturalWood === true,
      }),
      applyAccentEmissive(itemModelNode, createSelectionRef('item', modelItem.id)),
      itemModelNode
    )
  if (modelItem.type === 'airer')
    return (
      itemModelNode.add(createAirerModel(THREE, modelItem, backgroundSettingsSnapshot)),
      applyAccentEmissive(itemModelNode, createSelectionRef('item', modelItem.id)),
      itemModelNode
    )
  if (modelItem.type === 'fan')
    return (
      itemModelNode.add(createFanModel(THREE, mergeGeometries, modelItem, backgroundSettingsSnapshot)),
      applyAccentEmissive(itemModelNode, createSelectionRef('item', modelItem.id)),
      itemModelNode
    )
  if (modelItem.type === 'speaker')
    return (
      itemModelNode.add(createSpeakerModel(THREE, modelItem, backgroundSettingsSnapshot)),
      applyAccentEmissive(itemModelNode, createSelectionRef('item', modelItem.id)),
      itemModelNode
    )
  if (modelItem.type === 'mural')
    return (
      itemModelNode.add(createMuralModel(THREE, modelItem, backgroundSettingsSnapshot)),
      applyAccentEmissive(itemModelNode, createSelectionRef('item', modelItem.id)),
      itemModelNode
    )
  if (modelItem.type === 'featurewall')
    return (
      itemModelNode.add(createFeaturewallModel(THREE, modelItem)),
      applyAccentEmissive(itemModelNode, createSelectionRef('item', modelItem.id)),
      itemModelNode
    )
  if (modelItem.type === 'curtain' && modelItem.offlineModelExport !== true)
    return (
      addTrackCurtain(THREE, itemModelNode, modelItem, {
        dark: furnitureDark,
        light: furnitureLight,
      }),
      backgroundSettingsSnapshot.warmWood &&
        itemModelNode.traverse((curtainPart: any) => {
          curtainPart.userData.curtainPart === 'cloth' &&
            curtainPart.material &&
            (curtainPart.material.color.set(16776696),
            (curtainPart.material.emissive = new THREE.Color(16776696)),
            (curtainPart.material.emissiveIntensity = 0.38))
        }),
      applyAccentEmissive(itemModelNode, createSelectionRef('item', modelItem.id)),
      itemModelNode
    )
  const itemModelScope: ItemModelScope = {
    addCylinderMesh,
    applyAccentEmissive,
    createSelectionRef,
    createPlanLabel,
    addLightModel,
    addRugMeshes,
    addStripLightPreview,
    disposeObjectTree,
    mergeMeshesByType,
    createWallSideMaterial,
    createWallTopMaterial,
    applyItemOptimization,
    getPixelsPerMeter,
    cachedWallPolygons,
    backgroundSettings,
    studioState,
    studioTelevisionDeps,
    activeFloorId,
    isEmbeddedStage,
    isPerformanceDiagnostics,
    lampsLayerIndex,
    meshStatsByType,
    nextTenItemTypeSet,
    optimizationItemTypeSet,
    applianceOptimizationTypeSet,
    itemModelNode,
    modelItem,
    modelShadowIds,
    itemWidth,
    depth,
    itemHeight,
    backgroundSettingsSnapshot,
    furniture,
    appliance,
    furnitureSoft,
    furnitureLight,
    furnitureDark,
  }
  for (const buildFamily of ITEM_MODEL_FAMILIES) {
    if (buildFamily(itemModelScope)) break
  }
  if (
    (optimizationItemTypeSet.has(modelItem.type) || applianceOptimizationTypeSet.has(modelItem.type)) &&
    !(modelItem.type === 'fridge' && modelItem.fridgeStyle === 'double') &&
    modelItem.offlineModelExport !== true
  ) {
    const offlinePrunedChildren = [...itemModelNode.children]
    applyItemOptimization(itemModelNode, modelItem) &&
      offlinePrunedChildren.forEach((prunedChild) => {
        itemModelNode.remove(prunedChild), disposeObjectTree(prunedChild)
      })
  }
  if (
    (modelItem.type === 'tv' &&
      modelItem.offlineModelExport !== true &&
      addTelevisionModel(studioTelevisionDeps(), itemModelNode, modelItem, itemWidth, depth, itemHeight),
    mergeMeshesByType(itemModelNode, modelItem.type),
    batchFurnitureMeshes(itemModelNode, modelItem.type),
    isPerformanceDiagnostics)
  ) {
    let triangleCount = 0,
      externalMeshCount = 0
    itemModelNode.traverse((countedMesh: any) => {
      countedMesh.isMesh &&
        ((triangleCount += (countedMesh.geometry.index?.count ?? countedMesh.geometry.attributes.position.count) / 3),
        countedMesh.userData.externalModelSharedGeometry && externalMeshCount++)
    }),
      meshStatsByType.set(modelItem.type, {
        triangles: triangleCount,
        externalMeshes: externalMeshCount,
        offlineExport: modelItem.offlineModelExport === true,
      })
  }
  return (
    applyItemPosture(itemModelNode, modelItem),
    applyAccentEmissive(itemModelNode, createSelectionRef('item', modelItem.id)),
    itemModelNode
  )
}
