import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { StudioAppRuntime } from '../app/runtime/contract'
import { finite } from '../loaders/normalization'
import { collectChildMeshes, buildMaterialSignature, collectSharedMeshRecords } from '../items/batching'
import { BATCH_FALLBACK, reportDegradation, reportDegradationRecovered } from '../../shared/degradation'
import { isCourtyardGate } from '../../shared/courtyard-gates'
import { finishWallFurniture } from './scene-wall-furniture'

/** 按类型合并网格（同几何 / 同材质签名去重共享），原 scene-assembly 直系声明搬出。 */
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
      instancedMesh.name = 'homeos-instance-' + signatureGroup[0].item.type + '-' + (descriptorIndex + 1)
      instancedMesh.castShadow = mesh.castShadow
      instancedMesh.receiveShadow = mesh.receiveShadow
      instancedMesh.renderOrder = mesh.renderOrder
      instancedMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage)
      runtime.isEmbeddedStage && (instancedMesh.matrixAutoUpdate = false)
      instancedMesh.userData.externalModelSharedGeometry = true
      instancedMesh.userData.externalModelSharedTextures = true
      instancedMesh.userData.externalModelSharedMaterial = mesh.userData.externalModelSharedMaterial === true
      instancedMesh.userData.modelLayer = 'items'
      instancedMesh.userData.exportRole = 'plan'
      instancedMesh.userData.instanceItemType = signatureGroup[0].item.type
      instancedMesh.userData.instanceItemIds = signatureGroup.map(({ item: batchItemEntry }: any) => batchItemEntry.id)
      signatureGroup.forEach(({ descriptors: batchDescriptor }: any, instanceIndex: any) => {
        const instanceMatrix = new THREE.Matrix4().multiplyMatrices(
          invertedWorldMatrix,
          batchDescriptor[descriptorIndex].mesh.matrixWorld,
        )
        instancedMesh.setMatrixAt(instanceIndex, instanceMatrix)
      })
      instancedMesh.instanceMatrix.needsUpdate = true
      instancedMesh.computeBoundingBox()
      instancedMesh.computeBoundingSphere()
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
  for (const { group: batchGroup } of signatureGroup) {
    batchSceneRoot.remove(batchGroup)
    runtime.disposeObjectTree(batchGroup)
  }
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
    signatureGroupsByKey.has(batchSignature) || signatureGroupsByKey.set(batchSignature, [])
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
  runtime.appCtx.threeRenderer.domElement.dataset.externalSharedMaterialCount = String(modelLoadSnapshot.materials)
  runtime.appCtx.threeRenderer.domElement.dataset.externalMaterialReuseCount = String(modelLoadSnapshot.materialReuses)
  runtime.appCtx.threeRenderer.domElement.dataset.externalPrecompilePassCount = String(
    runtime.appCtx.externalPrecompilePassCount,
  )
  runtime.appCtx.threeRenderer.domElement.dataset.lightPrecompilePassCount = String(
    runtime.appCtx.lightPrecompilePassCount,
  )
}
