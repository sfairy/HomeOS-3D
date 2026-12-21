import { BoxMeshOptions, CylinderMeshOptions } from '../app/app-types'
import { RoundedBoxGeometry } from '/static/vendor/three/0.188.0/RoundedBoxGeometry.js'
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import {
  mergeGeometries,
  mergeGeometries as mergeGeometriesImpl,
} from '/static/vendor/three/0.188.0/BufferGeometryUtils.js'
import { buildStaticMaterialKey } from '../materials/static-material-key'
import { nextBatchItemTypeSet } from './item-catalog'
import { finite } from '../loaders/normalization'
import { isCourtyardGate } from '../../shared/courtyard-gates'

/** 家具 / 设备模型共用的网格原语（`addBoxMesh`）与柜体拼装（`addFurnitureAssembly`）。 */

export function addBoxMesh(
  boxParent: any,
  boxWidth: any,
  boxHeight: any,
  boxDepth: any,
  boxX: any,
  boxY: any,
  boxZ: any,
  boxColor: any,
  boxOptions: BoxMeshOptions = {},
) {
  const boxMaterial = new THREE.MeshStandardMaterial({
      color: boxColor,
      roughness: boxOptions.roughness ?? 0.8,
      metalness: boxOptions.metalness ?? 0.01,
      transparent: !!boxOptions.transparent,
      opacity: boxOptions.opacity ?? 1,
      depthWrite: boxOptions.depthWrite ?? true,
      depthFunc: boxOptions.depthFunc ?? THREE.LessEqualDepth,
      side: boxOptions.side ?? THREE.FrontSide,
      emissive: boxOptions.emissive ?? 0,
      emissiveIntensity: boxOptions.emissiveIntensity ?? 0,
    }),
    smallestBoxDimension = Math.max(Math.min(boxWidth, boxHeight, boxDepth), 0.001),
    boxCornerRadius = Math.min(boxOptions.radius ?? smallestBoxDimension * 0.14, smallestBoxDimension * 0.45, 0.08),
    boxGeometry =
      boxOptions.rounded === false || boxParent.userData.squareEdges
        ? new THREE.BoxGeometry(boxWidth, boxHeight, boxDepth)
        : new RoundedBoxGeometry(boxWidth, boxHeight, boxDepth, boxOptions.segments ?? 2, boxCornerRadius),
    boxMesh = new THREE.Mesh(boxGeometry, boxMaterial)
  boxOptions.themeSlot && (boxMaterial.userData.hbMaterialSlot = boxOptions.themeSlot)
  return (
    boxMesh.position.set(boxX, boxY, boxZ),
    (boxMesh.castShadow = boxOptions.castShadow !== false),
    (boxMesh.receiveShadow = boxOptions.receiveShadow !== false),
    (boxMesh.renderOrder = boxOptions.renderOrder ?? 0),
    boxParent.add(boxMesh),
    boxMesh
  )
}

export function addFurnitureAssembly(
  assemblyParent: any,
  assemblyWidth: any,
  assemblyHeight: any,
  assemblyDepth: any,
  assemblyX: any,
  assemblyZ: any,
  assemblyRotationY: any,
  assemblyDarkColor: any,
  assemblyLightColor: any,
) {
  const assemblyGroup = new THREE.Group(),
    assemblyOffsetFront = assemblyDepth * 0.49,
    assemblyOffsetTop = assemblyDepth * 0.12,
    assemblyOffsetBack = -assemblyHeight * 0.39
  addBoxMesh(
    assemblyGroup,
    assemblyWidth * 0.9,
    assemblyOffsetTop,
    assemblyHeight * 0.82,
    0,
    assemblyOffsetFront,
    assemblyHeight * 0.02,
    assemblyDarkColor,
    {
      radius: Math.min(assemblyWidth, assemblyHeight) * 0.06,
      roughness: 0.72,
    },
  )
  addBoxMesh(
    assemblyGroup,
    assemblyWidth * 0.78,
    assemblyDepth * 0.34,
    assemblyHeight * 0.09,
    0,
    assemblyDepth * 0.78,
    assemblyOffsetBack,
    assemblyDarkColor,
    {
      radius: Math.min(assemblyWidth, assemblyHeight) * 0.045,
      roughness: 0.72,
    },
  )
  for (const assemblySideOffset of [-0.38, 0.38]) {
    addBoxMesh(
      assemblyGroup,
      0.05,
      assemblyDepth * 0.47,
      0.05,
      assemblyWidth * assemblySideOffset,
      assemblyDepth * 0.235,
      assemblyHeight * 0.34,
      assemblyLightColor,
      {
        rounded: false,
      },
    )
    addBoxMesh(
      assemblyGroup,
      0.05,
      assemblyDepth * 0.94,
      0.05,
      assemblyWidth * assemblySideOffset,
      assemblyDepth * 0.47,
      assemblyOffsetBack,
      assemblyLightColor,
      {
        rounded: false,
      },
    )
  }
  assemblyGroup.position.set(assemblyX, 0, assemblyZ)
  assemblyGroup.rotation.y = assemblyRotationY
  assemblyParent.add(assemblyGroup)
}

const batchableDeviceTypeSet = new Set([
  'camera',
  'presence',
  'speaker',
  'fan',
  'airer',
  'plant',
  'wallac',
  'floorac',
  'airpurifier',
  'nas',
  'storagewaterheater',
  'gaswaterheater',
  'fridge',
  'freezer',
  'dishwasher',
  'washer',
  'dryer',
])
export function compactStaticDeviceParts(three: any, deviceRoot: any, deviceType: any, canBatchPart: any) {
  const batchStats = {
    before: 0,
    after: 0,
  }
  if (!batchableDeviceTypeSet.has(deviceType)) return batchStats
  const candidateGroups: any = [],
    disposableGeometrySet = new Set<{ dispose: () => void }>(),
    disposableMaterialSet = new Set<{ dispose: () => void }>()
  deviceRoot.traverse((candidateNode: any) => {
    !candidateNode.isMesh &&
      (deviceType !== 'airer' || candidateNode.name === 'moving-rack') &&
      candidateGroups.push(candidateNode)
  })
  for (const containerNode of candidateGroups) {
    const meshesBySignature = new Map()
    for (const mesh of containerNode.children) {
      const meshGeometry = mesh.geometry
      if (
        !mesh.isMesh ||
        mesh.isInstancedMesh ||
        mesh.children.length ||
        !mesh.visible ||
        !meshGeometry?.attributes.position ||
        Object.keys(meshGeometry.morphAttributes).length ||
        meshGeometry.drawRange.start !== 0 ||
        meshGeometry.drawRange.count !== Infinity ||
        mesh.customDepthMaterial ||
        mesh.customDistanceMaterial ||
        mesh.onAfterRender !== three.Object3D.prototype.onAfterRender ||
        Object.keys(mesh.userData).some(
          (propertyKey) => !/^externalModelShared(Geometry|Material|Textures)$/.test(propertyKey),
        ) ||
        (mesh.updateMatrix(), mesh.matrix.determinant() <= 0)
      )
        continue
      const hasNoVertexColors = !mesh.material?.vertexColors,
        isBatchablePart = canBatchPart(mesh, true, hasNoVertexColors)
      if (!isBatchablePart) continue
      const attributeSignatures = Object.entries(meshGeometry.attributes)
          .sort(([leftAttributeName], [rightAttributeName]) => leftAttributeName.localeCompare(rightAttributeName))
          .map(([attributeName, attributeEntry]) => {
            const bufferAttribute = attributeEntry as {
              itemSize: number
              normalized: boolean
              array?: { constructor: { name: string } }
            }
            return [
              attributeName,
              bufferAttribute.itemSize,
              bufferAttribute.normalized,
              bufferAttribute.array?.constructor.name,
            ]
          }),
        batchSignature = JSON.stringify([
          isBatchablePart,
          !!meshGeometry.index,
          attributeSignatures,
          mesh.frustumCulled,
          hasNoVertexColors,
        ])
      meshesBySignature.has(batchSignature) || meshesBySignature.set(batchSignature, [])
      meshesBySignature.get(batchSignature).push(mesh)
    }
    for (const meshGroup of meshesBySignature.values()) {
      if (meshGroup.length < 2) continue
      const hasNoGroupVertexColors = !meshGroup[0].material.vertexColors,
        transformedGeometries = meshGroup.map((groupedMesh: any) => {
          const transformedGeometry = groupedMesh.geometry.clone().applyMatrix4(groupedMesh.matrix)
          if (hasNoGroupVertexColors) {
            const vertexCount = transformedGeometry.attributes.position.count,
              vertexColorArray = new Float32Array(vertexCount * 3),
              materialColor = groupedMesh.material.color
            for (let vertexIndex = 0; vertexIndex < vertexCount; vertexIndex++)
              vertexColorArray.set([materialColor.r, materialColor.g, materialColor.b], vertexIndex * 3)
            transformedGeometry.setAttribute('color', new three.BufferAttribute(vertexColorArray, 3))
          }
          return transformedGeometry
        }),
        mergedGeometry = mergeGeometries(transformedGeometries)
      if ((transformedGeometries.forEach((clonedGeometry: any) => clonedGeometry.dispose()), !mergedGeometry)) continue
      const sourceMesh = meshGroup[0],
        mergedMaterial = hasNoGroupVertexColors ? sourceMesh.material.clone() : sourceMesh.material
      hasNoGroupVertexColors && (mergedMaterial.color.setRGB(1, 1, 1), (mergedMaterial.vertexColors = true))
      const mergedMesh = new three.Mesh(mergedGeometry, mergedMaterial)
      mergedMesh.name = 'static-device-parts'
      mergedMesh.userData.reflectionSimplifiable = true
      mergedMesh.userData.runtimeDetail = true
      mergedMesh.castShadow = sourceMesh.castShadow
      mergedMesh.receiveShadow = sourceMesh.receiveShadow
      mergedMesh.renderOrder = sourceMesh.renderOrder
      mergedMesh.layers.mask = sourceMesh.layers.mask
      mergedMesh.frustumCulled = sourceMesh.frustumCulled
      mergedMesh.userData.externalModelSharedMaterial =
        !hasNoGroupVertexColors && sourceMesh.userData.externalModelSharedMaterial === true
      mergedMesh.userData.externalModelSharedTextures = sourceMesh.userData.externalModelSharedTextures === true
      for (const removedMesh of meshGroup) {
        containerNode.remove(removedMesh)
        removedMesh.userData.externalModelSharedGeometry || disposableGeometrySet.add(removedMesh.geometry)
        removedMesh.userData.externalModelSharedMaterial || disposableMaterialSet.add(removedMesh.material)
      }
      containerNode.add(mergedMesh)
      batchStats.before += meshGroup.length
      batchStats.after++
    }
  }
  deviceRoot.traverse((retainedNode: any) => {
    disposableGeometrySet.delete(retainedNode.geometry)
    for (const referencedMaterial of Array.isArray(retainedNode.material)
      ? retainedNode.material
      : [retainedNode.material])
      disposableMaterialSet.delete(referencedMaterial)
  })
  for (const disposableGeometry of disposableGeometrySet) disposableGeometry.dispose()
  for (const disposableMaterial of disposableMaterialSet) disposableMaterial.dispose()
  return (
    deviceRoot.traverse((cleanupNode: any) => {
      cleanupNode.isMesh &&
        cleanupNode.userData.externalModelSharedGeometry &&
        !cleanupNode.children.length &&
        Object.keys(cleanupNode.userData).every(
          (remainingPropertyKey) =>
            /^externalModelShared(Geometry|Material|Textures)$/.test(remainingPropertyKey) ||
            remainingPropertyKey === 'furnitureBatchCompiled',
        ) &&
        !cleanupNode.customDepthMaterial &&
        !cleanupNode.customDistanceMaterial &&
        cleanupNode.onBeforeRender === three.Object3D.prototype.onBeforeRender &&
        Object.assign(cleanupNode.userData, {
          reflectionSimplifiable: true,
          runtimeDetail: true,
        })
    }),
    (deviceRoot.userData.staticDeviceBatchStats = batchStats),
    batchStats
  )
}

const indexCompactionTypeSet = new Set([
    'pet-fountain-pad',
    'pet-fountain',
    'camera',
    'rectangular-pipeline-dispenser',
    'loft-bed-circle',
    'entryway-niche-cabinet',
    'arched-glass-console',
    'double-open-wardrobe',
    'drawer-chest',
    'bunk-bed',
    'wardrobe',
    'office-chair',
    'router',
    'humidifier',
    'dehumidifier',
    'heater',
    'pool-table',
    'tea-table-set',
    'bed',
    'chair',
    'coffeetable',
    'rounddiningtable',
    'rounddiningtable_turntable',
    'sofa',
    'squarecoffeetable',
    'table',
    'tvstand',
  ]),
  batchableFurnitureTypeSet = new Set([
    'pet-fountain-pad',
    'pet-fountain',
    'camera',
    'rectangular-pipeline-dispenser',
    'loft-bed-circle',
    'entryway-niche-cabinet',
    'arched-glass-console',
    'double-open-wardrobe',
    'drawer-chest',
    'steelstairs',
    'spiral-stairs',
    'module-steps',
    'tea_bar_machine',
    'pipelinewaterpurifier',
    'bunk-bed',
    'wardrobe',
    'office-chair',
    'router',
    'humidifier',
    'dehumidifier',
    'heater',
    'pool-table',
    'tea-table-set',
    'bed',
    'coffeetable',
    'rounddiningtable',
    'rounddiningtable_turntable',
    'squarecoffeetable',
    'table',
    'plant',
    'nightstand',
    'vanity',
    'desk',
    'bookcase',
    'piano',
    'bar',
    'sideboard',
    'shoecabinet',
    'cabinet',
    'glasscabinet',
    'shelf',
    'wallcabinet',
    'kitchenbase',
    'kitchensink',
    'kitchencooktop',
    'basin',
    'toilet',
    'squattoilet',
    'urinal',
    'shower',
    'bathtub',
    'floorac',
    'airpurifier',
    'fridge',
    'freezer',
    'rangehood',
    'dishwasher',
    'steamoven',
    'microwave',
    'ricecooker',
    'washer',
    'dryer',
    'desktop',
    'laptop',
    // approved external models（排除 kitchen-island，保留原 kitchenisland）
    'ceiling-fan',
    'table-lamp',
    'up-down-wall-lamp',
    'smart-display',
    'smart-display-wall',
    'ps5',
    'switch-console',
    'xbox-series-x',
    'arcade-machine',
    '3d-printer',
    'water-purifier',
    'disinfection-cabinet',
    'electric-valve',
    'electric-meter',
    'gas-meter',
    'water-meter',
    'single-rail-rack',
    'drying-rack',
    'home-network-cabinet',
    'coat-rack',
    'baby-crib',
    'child-highchair',
    'rocking-horse',
    'rocking-chair',
    'cat-tree',
    'pet-bed-bowls',
    'pet-dryer',
    'treadmill',
    'elliptical',
    'dumbbell-rack',
    'yoga-set',
    'mahjong-table',
    'ping-pong-table',
    'drum-kit',
    'keyboard-stand',
    'guitar-stand',
    'cello-stand',
    'wall-art',
    'wall-clock',
    'full-length-mirror',
    'round-rug',
    'side-table',
    'bar-stool',
    'trash-bin',
    'storage-box',
    'storage-cart',
    'laundry-basket',
    'aroma-diffuser',
    'desktop-frame',
    'easel-board',
    'bicycle-rack',
    'dartboard',
    // 柜体变体 + 排气扇（排气扇只有外壳进批，转子由 `interactionDynamicPart` 豁免）
    'wardrobe-two-section',
    'cabinet-two-section',
    'slim-recessed-cabinet',
    'exhaust-fan',
  ])
export function compactFurnitureIndices(three: any, templateRoot: any, furnitureType: any) {
  indexCompactionTypeSet.has(furnitureType) &&
    templateRoot?.traverse?.((mesh: any) => {
      const meshGeometry = mesh.geometry,
        geometryIndex = meshGeometry?.index
      geometryIndex?.array instanceof Uint32Array &&
        meshGeometry.attributes.position.count <= 65536 &&
        meshGeometry.setIndex(new three.BufferAttribute(new Uint16Array(geometryIndex.array), 1))
    })
}
export function createFurnitureBatchCache(threeApi: any, { geometryCache: geometryCache = null }: any = {}) {
  let batchCacheByModel = new WeakMap(),
    geometrySignatureByGeometry = new WeakMap(),
    modelGeometrySetByModel = new WeakMap()
  const disposableResourceSet = new Set<{ dispose: () => void }>()
  /** 几何体批量缓存的签名：属性引用/版本/groups 变了就换一代，能命中才复用上次合并结果。 */
  function describeGeometrySignature(geometry: any) {
    const identityState: any[] = [],
      attributeSignatures: any[] = []
    for (const [attributeName, attribute] of [
      ['index', geometry.index],
      ...Object.entries(geometry.attributes).sort(),
    ]) {
      const attributeSignature = [
        attributeName,
        attribute?.version,
        attribute?.data?.version,
        attribute?.count,
        attribute?.itemSize,
        attribute?.normalized,
        attribute?.array?.constructor.name,
        attribute?.offset,
        attribute?.data?.stride,
      ]
      identityState.push(attribute, attribute?.array, attribute?.data, ...attributeSignature)
      attributeSignatures.push(attributeSignature)
    }
    identityState.push(geometry.drawRange.start, geometry.drawRange.count)
    for (const group of geometry.groups) identityState.push(group.start, group.count, group.materialIndex)
    const cachedSignature = geometrySignatureByGeometry.get(geometry)
    if (
      cachedSignature &&
      cachedSignature.state.length === identityState.length &&
      identityState.every((identityValue, index) => identityValue === cachedSignature.state[index])
    )
      return cachedSignature.key
    const generation = cachedSignature ? cachedSignature.generation + 1 : 0,
      signatureKey = [geometry.uuid, generation, attributeSignatures, geometry.groups, geometry.drawRange]
    return (
      geometrySignatureByGeometry.set(geometry, {
        state: identityState,
        key: signatureKey,
        generation: generation,
      }),
      signatureKey
    )
  }
  /** 把一组网格记录压成几何缓存参数（几何/材质各自去重成索引，再带上世界矩阵）。 */
  function batchGeometryCacheArgs(modelType: any, shouldTintVertices: any, meshRecords: any) {
    const geometryIndexByKey = new Map(),
      materialIndexByKey = new Map(),
      recordArgs = meshRecords.map(
        (sourceRecord: any) => (
          geometryIndexByKey.has(sourceRecord.geometryKey) ||
            geometryIndexByKey.set(sourceRecord.geometryKey, geometryIndexByKey.size),
          materialIndexByKey.has(sourceRecord.exact) ||
            materialIndexByKey.set(sourceRecord.exact, materialIndexByKey.size),
          [
            geometryIndexByKey.get(sourceRecord.geometryKey),
            materialIndexByKey.get(sourceRecord.exact),
            sourceRecord.matrix.elements,
          ]
        ),
      )
    return [modelType, shouldTintVertices, [...geometryIndexByKey.keys()], [...materialIndexByKey.keys()], recordArgs]
  }
  /** 只有当所有源几何体都还挂在这个模型上时，才敢用几何缓存（否则矩阵/几何对不上）。 */
  function canUseGeometryCache(loadedModel: any, meshRecords: any) {
    if (!geometryCache || !loadedModel.source?.traverse) return false
    let geometrySet = modelGeometrySetByModel.get(loadedModel)
    return (
      geometrySet ||
        ((geometrySet = new Set()),
        loadedModel.source.traverse((sourceNode: any) => {
          sourceNode.geometry && geometrySet.add(sourceNode.geometry)
        }),
        modelGeometrySetByModel.set(loadedModel, geometrySet)),
      meshRecords.every((sourceRecord: any) => geometrySet.has(sourceRecord.object.geometry))
    )
  }
  function prepareBatches(
    modelClone: any,
    loadedModel: any,
    modelType: any,
    staticMaterialKey: any,
    shouldTintVertices = true,
  ) {
    if (!batchableFurnitureTypeSet.has(modelType) || !staticMaterialKey) return false
    modelClone.updateMatrixWorld(true)
    const modelInverseMatrix = modelClone.matrixWorld.clone().invert(),
      meshRecords: any = [],
      seenMaterialKeySet = new Set(),
      materialKeyCache = new WeakMap()
    let hasDuplicateMaterialKey = false
    if (
      (modelClone.traverse((childMesh: any) => {
        if (!childMesh.isMesh) return
        const exactMaterialKey = staticMaterialKey(childMesh, false, false, materialKeyCache),
          tintedMaterialKey = shouldTintVertices
            ? staticMaterialKey(childMesh, false, true, materialKeyCache)
            : exactMaterialKey
        for (let ancestorNode = childMesh; ancestorNode; ancestorNode = ancestorNode.parent) {
          if (!ancestorNode.visible) return
          /** 动态部件守卫：吊扇 / 排气扇的转子子树打了 `interactionDynamicPart`，它们必须留在模型树里逐帧旋转。合批会把源网格 `removeFromParent()` 后挂到模型根上（下面的 `batchDescriptors` 落位），叶片一旦被摘走就再也不转了。 */
          if (ancestorNode.userData?.interactionDynamicPart) return
        }
        !exactMaterialKey ||
          !tintedMaterialKey ||
          !childMesh.userData.externalModelSharedGeometry ||
          !childMesh.geometry.attributes.normal ||
          childMesh.geometry.drawRange.start !== 0 ||
          childMesh.geometry.drawRange.count !== Infinity ||
          childMesh.children.length ||
          !Number.isFinite(childMesh.matrixWorld.determinant()) ||
          childMesh.matrixWorld.determinant() === 0 ||
          (childMesh.matrixWorld.determinant() < 0 && modelType !== 'steelstairs') ||
          (seenMaterialKeySet.has(exactMaterialKey) && (hasDuplicateMaterialKey = true),
          seenMaterialKeySet.add(exactMaterialKey),
          meshRecords.push({
            object: childMesh,
            exact: exactMaterialKey,
            tinted: tintedMaterialKey,
            matrix: new threeApi.Matrix4().multiplyMatrices(modelInverseMatrix, childMesh.matrixWorld),
          }))
      }),
      !hasDuplicateMaterialKey &&
        shouldTintVertices &&
        meshRecords.some((candidateRecord: any) => candidateRecord.object.material.userData?.plan2SurfaceSlope) &&
        (hasDuplicateMaterialKey =
          new Set(meshRecords.map((mappedRecord: any) => mappedRecord.tinted)).size < meshRecords.length),
      !hasDuplicateMaterialKey)
    )
      return false
    const geometryKeyByGeometry = new Map()
    for (const sourceRecord of meshRecords) {
      const sourceGeometry = sourceRecord.object.geometry
      geometryKeyByGeometry.has(sourceGeometry) ||
        geometryKeyByGeometry.set(sourceGeometry, describeGeometrySignature(sourceGeometry))
      sourceRecord.geometryKey = geometryKeyByGeometry.get(sourceGeometry)
    }
    const cacheKey = JSON.stringify([
      shouldTintVertices,
      meshRecords.map((sourceRecord: any) => [
        sourceRecord.geometryKey,
        sourceRecord.exact,
        sourceRecord.matrix.elements,
      ]),
    ])
    let batchListByCacheKey = batchCacheByModel.get(loadedModel)
    batchListByCacheKey || ((batchListByCacheKey = new Map()), batchCacheByModel.set(loadedModel, batchListByCacheKey))
    let batchDescriptors = batchListByCacheKey.get(cacheKey)
    if (!batchDescriptors) {
      const recordsByTintedKey = new Map()
      for (const groupedRecord of meshRecords) {
        recordsByTintedKey.has(groupedRecord.tinted) || recordsByTintedKey.set(groupedRecord.tinted, [])
        recordsByTintedKey.get(groupedRecord.tinted).push(groupedRecord)
      }
      batchDescriptors = []
      for (const tintedGroup of recordsByTintedKey.values()) {
        const prepareMergedGeometry = () => {
          const preparedGeometries = tintedGroup.map(({ object: sourceMesh, matrix: instanceMatrix }: any) => {
              const sourceGeometry = sourceMesh.geometry,
                bakedGeometry = new threeApi.BufferGeometry()
              for (const attributeName of ['position', 'normal']) {
                const sourceAttribute = sourceGeometry.attributes[attributeName],
                  attributeArray = new Float32Array(sourceAttribute.count * 3)
                for (let vertexIndex = 0; vertexIndex < sourceAttribute.count; vertexIndex++) {
                  attributeArray[vertexIndex * 3] = sourceAttribute.getX(vertexIndex)
                  attributeArray[vertexIndex * 3 + 1] = sourceAttribute.getY(vertexIndex)
                  attributeArray[vertexIndex * 3 + 2] = sourceAttribute.getZ(vertexIndex)
                }
                bakedGeometry.setAttribute(attributeName, new threeApi.BufferAttribute(attributeArray, 3))
              }
              const vertexCount = sourceGeometry.attributes.position.count
              if (shouldTintVertices) {
                const materialColor = sourceMesh.material.color,
                  sourceColorAttribute = sourceGeometry.attributes.color,
                  colorArray = new Float32Array(vertexCount * 3)
                for (let colorVertexIndex = 0; colorVertexIndex < vertexCount; colorVertexIndex++) {
                  colorArray[colorVertexIndex * 3] =
                    materialColor.r *
                    (sourceMesh.material.vertexColors ? sourceColorAttribute.getX(colorVertexIndex) : 1)
                  colorArray[colorVertexIndex * 3 + 1] =
                    materialColor.g *
                    (sourceMesh.material.vertexColors ? sourceColorAttribute.getY(colorVertexIndex) : 1)
                  colorArray[colorVertexIndex * 3 + 2] =
                    materialColor.b *
                    (sourceMesh.material.vertexColors ? sourceColorAttribute.getZ(colorVertexIndex) : 1)
                }
                bakedGeometry.setAttribute('color', new threeApi.BufferAttribute(colorArray, 3))
              } else
                sourceMesh.material.vertexColors &&
                  bakedGeometry.setAttribute('color', sourceGeometry.attributes.color.clone())
              const indexCount = sourceGeometry.index?.count ?? vertexCount,
                indexArray = vertexCount <= 65536 ? new Uint16Array(indexCount) : new Uint32Array(indexCount)
              for (let indexCursor = 0; indexCursor < indexCount; indexCursor++)
                indexArray[indexCursor] = sourceGeometry.index ? sourceGeometry.index.getX(indexCursor) : indexCursor
              if (instanceMatrix.determinant() < 0)
                for (let faceStartIndex = 0; faceStartIndex < indexArray.length; faceStartIndex += 3) {
                  const swappedIndex = indexArray[faceStartIndex + 1]
                  indexArray[faceStartIndex + 1] = indexArray[faceStartIndex + 2]
                  indexArray[faceStartIndex + 2] = swappedIndex
                }
              return (
                bakedGeometry.setIndex(new threeApi.BufferAttribute(indexArray, 1)),
                bakedGeometry.applyMatrix4(instanceMatrix)
              )
            }),
            mergedGeometry = mergeGeometries(preparedGeometries)
          return (preparedGeometries.forEach((preparedGeometry: any) => preparedGeometry.dispose()), mergedGeometry)
        }
        const mergedGeometry = canUseGeometryCache(loadedModel, tintedGroup)
          ? geometryCache.geometry(
              threeApi,
              'furniture-batch-v1',
              batchGeometryCacheArgs(modelType, shouldTintVertices, tintedGroup),
              prepareMergedGeometry,
            )
          : prepareMergedGeometry()
        if (!mergedGeometry) {
          for (const batchToDispose of batchDescriptors) {
            batchToDispose.geometry.dispose()
            batchToDispose.material.dispose()
          }
          return false
        }
        const groupMesh = tintedGroup[0].object,
          batchMaterial = groupMesh.material.clone()
        shouldTintVertices && (batchMaterial.color.setRGB(1, 1, 1), (batchMaterial.vertexColors = true))
        batchDescriptors.push({
          geometry: mergedGeometry,
          material: batchMaterial,
          castShadow: groupMesh.castShadow,
          receiveShadow: groupMesh.receiveShadow,
          renderOrder: groupMesh.renderOrder,
          layers: groupMesh.layers.mask,
        })
      }
      batchListByCacheKey.set(cacheKey, batchDescriptors)
      for (const batchToTrack of batchDescriptors) {
        disposableResourceSet.add(batchToTrack.geometry)
        disposableResourceSet.add(batchToTrack.material)
      }
    }
    for (const { object: removedMesh } of meshRecords) removedMesh.removeFromParent()
    for (const batchToInstantiate of batchDescriptors) {
      const batchedMesh = new threeApi.Mesh(batchToInstantiate.geometry, batchToInstantiate.material)
      batchedMesh.castShadow = batchToInstantiate.castShadow
      batchedMesh.receiveShadow = batchToInstantiate.receiveShadow
      batchedMesh.renderOrder = batchToInstantiate.renderOrder
      batchedMesh.layers.mask = batchToInstantiate.layers
      Object.assign(batchedMesh.userData, {
        furnitureBatchCompiled: true,
        externalModelSharedGeometry: true,
        externalModelSharedMaterial: true,
        externalModelSharedTextures: true,
      })
      modelClone.add(batchedMesh)
    }
    return true
  }
  return {
    prepare: prepareBatches,
    dispose() {
      for (const resource of disposableResourceSet) resource.dispose()
      disposableResourceSet.clear()
      batchCacheByModel = new WeakMap()
      geometrySignatureByGeometry = new WeakMap()
      modelGeometrySetByModel = new WeakMap()
    },
  }
}

function buildGeometryKey(geometryMesh: any) {
  const geometryAttributeEntries = Object.entries(geometryMesh.geometry?.attributes || {})
    .sort(([attributeKeyLeft], [attributeKeyRight]) => attributeKeyLeft.localeCompare(attributeKeyRight))
    .map(([attributeName, geometryAttribute]: [string, any]) => [
      attributeName,
      geometryAttribute.itemSize,
      geometryAttribute.normalized,
      geometryAttribute.array?.constructor?.name,
    ])
  return JSON.stringify([
    !!geometryMesh.geometry?.index,
    geometryAttributeEntries,
    Object.keys(geometryMesh.geometry?.morphAttributes || {}).sort(),
  ])
}

export function collectChildMeshes(meshRoot: any) {
  const childMeshes: any = []
  return (
    meshRoot.traverse((childObject: any) => {
      childObject !== meshRoot && childObject.isMesh && childMeshes.push(childObject)
    }),
    childMeshes
  )
}

export function batchFurnitureMeshes(batchRoot: any, batchItemType: any) {
  if (!nextBatchItemTypeSet.has(batchItemType)) return
  const batchChildMeshes = collectChildMeshes(batchRoot)
  if (batchChildMeshes.some((batchedMeshEntry: any) => batchedMeshEntry.userData.furnitureBatchCompiled)) return
  const meshCountBefore = batchChildMeshes.length,
    meshesByBatchKey = new Map()
  for (const batchSourceMesh of batchChildMeshes) {
    if (batchSourceMesh.userData.televisionScreen || batchSourceMesh.userData.televisionGlow) continue
    const sourceMeshKey = buildStaticMaterialKey(batchSourceMesh)
    if (!sourceMeshKey) continue
    const batchKey = sourceMeshKey + ':' + buildGeometryKey(batchSourceMesh)
    meshesByBatchKey.has(batchKey) || meshesByBatchKey.set(batchKey, [])
    meshesByBatchKey.get(batchKey).push(batchSourceMesh)
  }
  batchRoot.updateMatrixWorld(true)
  const invert = batchRoot.matrixWorld.clone().invert()
  for (const batchMeshGroup of meshesByBatchKey.values()) {
    if (batchMeshGroup.length < 2) continue
    const batchGeometries = batchMeshGroup.map((batchGeometryMesh: any) => {
        const multiplyMatrices = new THREE.Matrix4().multiplyMatrices(invert, batchGeometryMesh.matrixWorld)
        return batchGeometryMesh.geometry.clone().applyMatrix4(multiplyMatrices)
      }),
      mergedBatchGeometry = mergeGeometries(batchGeometries)
    if ((batchGeometries.forEach((batchGeometry: any) => batchGeometry.dispose()), !mergedBatchGeometry)) continue
    const batchTemplateMesh = batchMeshGroup[0],
      mergedBatchMesh = new THREE.Mesh(mergedBatchGeometry, batchTemplateMesh.material)
    mergedBatchMesh.castShadow = batchTemplateMesh.castShadow
    mergedBatchMesh.receiveShadow = batchTemplateMesh.receiveShadow
    mergedBatchMesh.renderOrder = batchTemplateMesh.renderOrder
    mergedBatchMesh.userData = {
      externalModelSharedMaterial: batchTemplateMesh.userData.externalModelSharedMaterial === true,
    }
    batchMeshGroup.forEach((removedMesh: any, removedMeshIndex: any) => {
      removedMesh.parent?.remove(removedMesh),
        removedMesh.userData.externalModelSharedGeometry || removedMesh.geometry.dispose(),
        removedMeshIndex > 0 &&
          !removedMesh.userData.externalModelSharedMaterial &&
          removedMesh.material !== batchTemplateMesh.material &&
          removedMesh.material.dispose()
    })
    batchRoot.add(mergedBatchMesh)
  }
  batchRoot.userData.optimizationStats = {
    type: batchItemType,
    before: meshCountBefore,
    after: collectChildMeshes(batchRoot).length,
  }
}

/** 共享网格批处理记录采集 —— 从 studio-app.ts 单体切出。 */

export function buildMaterialSignature(signatureMesh: any) {
  const signatureMaterial = signatureMesh.material
  return Array.isArray(signatureMaterial) || !signatureMaterial?.isMeshStandardMaterial
    ? ''
    : JSON.stringify([
        signatureMaterial.color?.getHex(),
        signatureMaterial.roughness,
        signatureMaterial.metalness,
        signatureMaterial.emissive?.getHex(),
        signatureMaterial.emissiveIntensity,
        signatureMaterial.side,
        signatureMaterial.transparent,
        signatureMaterial.opacity,
        signatureMaterial.depthWrite,
        signatureMaterial.depthTest,
        signatureMaterial.depthFunc,
        signatureMaterial.blending,
        signatureMaterial.polygonOffset,
        signatureMaterial.polygonOffsetFactor,
        signatureMaterial.polygonOffsetUnits,
        signatureMaterial.map?.uuid || '',
        signatureMaterial.userData?.plan2SurfaceContact !== false,
        signatureMaterial.userData?.plan2SurfaceSlope === true,
        signatureMaterial.userData?.hbMaterialSlot || '',
        signatureMaterial.userData?.naturalWoodKind || '',
        signatureMaterial.userData?.naturalWoodSourceRole || '',
      ])
}

export function collectSharedMeshRecords(modelRootGroup: any) {
  if ((modelRootGroup.updateMatrixWorld(true), modelRootGroup.updateMatrix(), modelRootGroup.matrix.determinant() < 0))
    return null
  const modelRootInverse = modelRootGroup.matrixWorld.clone().invert(),
    sharedMeshRecords: any = []
  let isBatchable = true
  return (
    modelRootGroup.traverseVisible((candidateMesh: any) => {
      if (!isBatchable || !candidateMesh.isMesh) return
      const candidateMaterial = candidateMesh.material
      if (
        !candidateMesh.userData.externalModelSharedGeometry ||
        Array.isArray(candidateMaterial) ||
        !candidateMaterial ||
        candidateMaterial.transparent === true ||
        finite(candidateMaterial.opacity, 1) < 0.999 ||
        candidateMesh.isSkinnedMesh ||
        candidateMesh.morphTargetInfluences
      ) {
        isBatchable = false
        return
      }
      const relativeMeshMatrix = new THREE.Matrix4().multiplyMatrices(modelRootInverse, candidateMesh.matrixWorld),
        materialSignature = buildMaterialSignature(candidateMesh)
      if (!materialSignature) {
        isBatchable = false
        return
      }
      sharedMeshRecords.push({
        mesh: candidateMesh,
        relativeMatrix: relativeMeshMatrix,
        signature: JSON.stringify([
          candidateMesh.geometry.uuid,
          materialSignature,
          relativeMeshMatrix.elements.map(
            (roundedCoordinate: any) => Math.round(roundedCoordinate * 1000000) / 1000000,
          ),
          candidateMesh.castShadow,
          candidateMesh.receiveShadow,
          candidateMesh.renderOrder,
        ]),
      })
    }),
    isBatchable && sharedMeshRecords.length ? sharedMeshRecords : null
  )
}

/** 静态物品网格合批（`mergeStaticItemMeshes`）—— 从 studio-app.ts 单体整体切出（P4）。依赖面只有 4 项、且全是**只读**读取（切片区间内无一处重新赋值）。 */

/** 静态合批需要的外部句柄（全部只读；`appCtx` 只用到 `threeRenderer`）。 */
export interface StudioStaticItemMeshesDeps {
  /** 宿主的应用上下文对象（按引用传入，只读 `threeRenderer`）。 */
  appCtx: any
  /** 内嵌舞台模式：属性集裁剪与顶点色模拟只在这一模式下生效。 */
  isEmbeddedStage: boolean
  /** 走实例化渲染的物品类型集合：命中的组不进合批（实例化那份更省）。 */
  instanceTestTypeSet: Set<string>
  /** 选中态判定（由选中种类 + id 生成 `userData` 引用）：有选中引用的一律不参与合批。 */
  createSelectionRef: (selectionKind: any, selectionId: any) => any
}

export function mergeStaticItemMeshesCore(
  deps: StudioStaticItemMeshesDeps,
  mergeSceneRoot: any,
  mergeItemEntries: any,
) {
  const { appCtx, isEmbeddedStage, instanceTestTypeSet, createSelectionRef } = deps,
    staticGroupsBySignature = new Map(),
    attributeNamesOf = (mergeItemEntriesSourceMesh: any) => {
      const geometryAttributeNames = Object.keys(mergeItemEntriesSourceMesh.geometry.attributes)
        .filter(
          (mergeItemEntriesSourceMeshAttributeName) =>
            mergeItemEntriesSourceMeshAttributeName !== 'color' || mergeItemEntriesSourceMesh.material.vertexColors,
        )
        .sort()
      return !isEmbeddedStage ||
        Object.values(mergeItemEntriesSourceMesh.material).some(
          (mergeItemEntriesSourceMeshMaterialValue: any) => mergeItemEntriesSourceMeshMaterialValue?.isTexture,
        )
        ? geometryAttributeNames
        : geometryAttributeNames.filter(
            (textureAttributeName) =>
              textureAttributeName === 'position' ||
              textureAttributeName === 'normal' ||
              (textureAttributeName === 'color' && mergeItemEntriesSourceMesh.material.vertexColors),
          )
    }
  mergeSceneRoot.updateMatrixWorld(true)
  for (const { item: staticItem, group: staticItemGroup } of mergeItemEntries)
    staticItemGroup.parent !== mergeSceneRoot ||
      staticItemGroup.userData?.courtyardSurface === true ||
      instanceTestTypeSet.has(staticItem.type) ||
      (isEmbeddedStage &&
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
        ].includes(staticItem.type)) ||
      isCourtyardGate(staticItem) ||
      createSelectionRef('item', staticItem.id) ||
      staticItemGroup.traverse((staticMesh: any) => {
        if (
          !staticMesh.isMesh ||
          staticMesh.isInstancedMesh ||
          staticMesh.geometry.drawRange.start !== 0 ||
          staticMesh.geometry.drawRange.count !== Infinity
        )
          return
        for (
          let ancestorNode = staticMesh;
          ancestorNode && ancestorNode !== mergeSceneRoot;
          ancestorNode = ancestorNode.parent
        )
          if (!ancestorNode.visible) return
        const isEmulatedVertexColor = isEmbeddedStage && !staticMesh.material?.vertexColors,
          candidateMeshKey = buildStaticMaterialKey(staticMesh, isEmbeddedStage, isEmulatedVertexColor)
        if (!candidateMeshKey || staticMesh.matrixWorld.determinant() < 0) return
        const attributeSizePairs = attributeNamesOf(staticMesh).map((signatureAttributeName) => [
          signatureAttributeName,
          staticMesh.geometry.attributes[signatureAttributeName].itemSize,
        ])
        isEmulatedVertexColor && attributeSizePairs.push(['color', 3])
        const attributeSignatureJson = isEmbeddedStage
            ? JSON.stringify(attributeSizePairs)
            : buildGeometryKey(staticMesh),
          staticBatchKey = candidateMeshKey + ':' + attributeSignatureJson + ':' + isEmulatedVertexColor
        staticGroupsBySignature.has(staticBatchKey) || staticGroupsBySignature.set(staticBatchKey, [])
        staticGroupsBySignature.get(staticBatchKey).push(staticMesh)
      })
  const mergeRootInverse = mergeSceneRoot.matrixWorld.clone().invert(),
    staticBatchStats: any[] = [],
    /** 只用来 `dispose()` 的被吃掉材质；显式写清「只需要 dispose」比 `Set<unknown>` + 使用点强转更准。 */
    disposableMaterialSet = new Set<{ dispose?: () => void }>()
  for (const staticGroup of staticGroupsBySignature.values()) {
    if (staticGroup.length < 2) continue
    const clonedGeometries = staticGroup.map((mergedSourceMesh: any) => {
        const relativeSourceMatrix = new THREE.Matrix4().multiplyMatrices(
            mergeRootInverse,
            mergedSourceMesh.matrixWorld,
          ),
          mergedGeometryClone = mergedSourceMesh.geometry.clone()
        if (isEmbeddedStage) {
          const keptAttributeNames = attributeNamesOf(mergedSourceMesh)
          for (const mergedAttributeName of Object.keys(mergedGeometryClone.attributes))
            keptAttributeNames.includes(mergedAttributeName) || mergedGeometryClone.deleteAttribute(mergedAttributeName)
          for (const keptAttribute of keptAttributeNames) {
            const sourceAttribute = mergedSourceMesh.geometry.attributes[keptAttribute]
            if (
              !sourceAttribute.isInterleavedBufferAttribute &&
              !sourceAttribute.normalized &&
              sourceAttribute.array instanceof Float32Array
            )
              continue
            const float32Array = new Float32Array(sourceAttribute.count * sourceAttribute.itemSize),
              componentAccessors = ['getX', 'getY', 'getZ', 'getW']
            for (let vertexIndex = 0; vertexIndex < sourceAttribute.count; vertexIndex++)
              for (let componentIndex = 0; componentIndex < sourceAttribute.itemSize; componentIndex++)
                float32Array[vertexIndex * sourceAttribute.itemSize + componentIndex] =
                  componentIndex < 4
                    ? sourceAttribute[componentAccessors[componentIndex]](vertexIndex)
                    : sourceAttribute.getComponent(vertexIndex, componentIndex)
            mergedGeometryClone.setAttribute(
              keptAttribute,
              new THREE.BufferAttribute(float32Array, sourceAttribute.itemSize),
            )
          }
          if (!mergedSourceMesh.material.vertexColors) {
            const positionVertexCount = mergedGeometryClone.attributes.position.count,
              componentArray = new Float32Array(positionVertexCount * 3),
              sourceMaterialColor = mergedSourceMesh.material.color
            for (let colorVertexIndex = 0; colorVertexIndex < positionVertexCount; colorVertexIndex++) {
              componentArray[colorVertexIndex * 3] = sourceMaterialColor.r
              componentArray[colorVertexIndex * 3 + 1] = sourceMaterialColor.g
              componentArray[colorVertexIndex * 3 + 2] = sourceMaterialColor.b
            }
            mergedGeometryClone.setAttribute('color', new THREE.BufferAttribute(componentArray, 3))
          }
          if (!mergedGeometryClone.index) {
            const indexVertexCount = mergedGeometryClone.attributes.position.count,
              uint16Array =
                indexVertexCount <= 65536 ? new Uint16Array(indexVertexCount) : new Uint32Array(indexVertexCount)
            for (let indexVertex = 0; indexVertex < indexVertexCount; indexVertex++)
              uint16Array[indexVertex] = indexVertex
            mergedGeometryClone.setIndex(new THREE.BufferAttribute(uint16Array, 1))
          }
        }
        return mergedGeometryClone.applyMatrix4(relativeSourceMatrix)
      }),
      mergedGeometry = mergeGeometriesImpl(clonedGeometries)
    if ((clonedGeometries.forEach((clonedGeometry: any) => clonedGeometry.dispose()), !mergedGeometry)) continue
    const representativeMesh = staticGroup[0],
      isVertexColorInjected = isEmbeddedStage && !representativeMesh.material.vertexColors,
      mergedMaterial = isVertexColorInjected ? representativeMesh.material.clone() : representativeMesh.material
    isVertexColorInjected && (mergedMaterial.color.setRGB(1, 1, 1), (mergedMaterial.vertexColors = true))
    const mergedMesh = new THREE.Mesh(mergedGeometry, mergedMaterial)
    isEmbeddedStage && (mergedMesh.matrixAutoUpdate = false)
    mergedMesh.castShadow = representativeMesh.castShadow
    mergedMesh.receiveShadow = representativeMesh.receiveShadow
    mergedMesh.renderOrder = representativeMesh.renderOrder
    mergedMesh.layers.mask = representativeMesh.layers.mask
    mergedMesh.userData.externalModelSharedTextures = representativeMesh.userData.externalModelSharedTextures === true
    mergedMesh.userData.externalModelSharedMaterial =
      !isVertexColorInjected && representativeMesh.userData.externalModelSharedMaterial === true
    mergedMesh.userData.reflectionSimplifiable = isEmbeddedStage
    mergedMesh.userData.modelLayer = 'items'
    mergedMesh.userData.exportRole = 'plan'
    for (const consumedMesh of staticGroup) {
      consumedMesh.parent?.remove(consumedMesh)
      consumedMesh.userData.externalModelSharedGeometry || consumedMesh.geometry.dispose()
      consumedMesh.userData.externalModelSharedMaterial || disposableMaterialSet.add(consumedMesh.material)
    }
    mergeSceneRoot.add(mergedMesh)
    staticBatchStats.push({
      before: staticGroup.length,
      after: 1,
    })
  }
  for (const { group: leftoverGroup } of mergeItemEntries) {
    let hasRenderableChild = false
    leftoverGroup.traverse((leftoverChild: any) => {
      ;(leftoverChild.isMesh || leftoverChild.isLine || leftoverChild.isPoints || leftoverChild.isSprite) &&
        (hasRenderableChild = true)
    })
    leftoverGroup.parent === mergeSceneRoot && !hasRenderableChild && mergeSceneRoot.remove(leftoverGroup)
  }
  const retainedMaterialSet = new Set()
  mergeSceneRoot.traverse((materialHolder: any) => {
    for (const retainedMaterial of Array.isArray(materialHolder.material)
      ? materialHolder.material
      : materialHolder.material
        ? [materialHolder.material]
        : [])
      retainedMaterialSet.add(retainedMaterial)
  })
  for (const disposableMaterial of disposableMaterialSet)
    retainedMaterialSet.has(disposableMaterial) || disposableMaterial.dispose?.()
  return (
    (mergeSceneRoot.userData.staticItemBatchStats = staticBatchStats),
    appCtx.threeRenderer?.domElement &&
      ((appCtx.threeRenderer.domElement.dataset.staticItemBatchCount = String(staticBatchStats.length)),
      (appCtx.threeRenderer.domElement.dataset.staticItemDrawCallsSaved = String(
        staticBatchStats.reduce(
          (savedAccumulator, staticBatchStat) => savedAccumulator + staticBatchStat.before - staticBatchStat.after,
          0,
        ),
      ))),
    staticBatchStats
  )
}

export function addCylinderMesh(
  cylinderParent: any,
  cylinderRadiusTop: any,
  cylinderRadiusBottom: any,
  cylinderHeight: any,
  cylinderX: any,
  cylinderY: any,
  cylinderZ: any,
  cylinderColor: any,
  cylinderOptions: CylinderMeshOptions = {},
) {
  const cylinderMaterial = new THREE.MeshStandardMaterial({
      color: cylinderColor,
      roughness: cylinderOptions.roughness ?? 0.62,
      metalness: cylinderOptions.metalness ?? 0.03,
      transparent: !!cylinderOptions.transparent,
      opacity: cylinderOptions.opacity ?? 1,
      depthWrite: cylinderOptions.depthWrite ?? true,
    }),
    cylinderMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(
        cylinderRadiusTop,
        cylinderRadiusBottom,
        cylinderHeight,
        cylinderOptions.segments ?? 24,
      ),
      cylinderMaterial,
    )
  cylinderOptions.themeSlot && (cylinderMaterial.userData.hbMaterialSlot = cylinderOptions.themeSlot)
  return (
    cylinderMesh.position.set(cylinderX, cylinderY, cylinderZ),
    cylinderOptions.rotationX && (cylinderMesh.rotation.x = cylinderOptions.rotationX),
    cylinderOptions.rotationZ && (cylinderMesh.rotation.z = cylinderOptions.rotationZ),
    (cylinderMesh.castShadow = cylinderOptions.castShadow !== false),
    (cylinderMesh.receiveShadow = cylinderOptions.receiveShadow !== false),
    cylinderParent.add(cylinderMesh),
    cylinderMesh
  )
}
