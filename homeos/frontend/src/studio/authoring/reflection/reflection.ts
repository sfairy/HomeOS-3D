import { stableModelTextureKey } from '../app/cache'
import { addApplicationDisposeListener } from '../app/app-resources'
import {
  GROUND_REFLECTION_FADE_HEIGHT,
  groundReflectionQuality,
  normalizeGroundReflection,
} from '@/studio/bridge/scene/reflection-settings'
import { createMatrixPoseTracker } from '@/studio/shared/util/matrix-pose'
import { mergeGeometries } from '/static/vendor/three/0.188.0/BufferGeometryUtils.js'
import { PLAN2_GEOMETRY_SCOPE_DECLARATIONS as GEOMETRY_SCOPE_DECLARATIONS } from '../plan/region-lights'
import { createIdleSnapshotCache } from '../app/cache'
import { readTexturePixels, yieldToMain } from '../render/fullscreen-blit'
import { createBatchedShaderCompiler } from '../scene/shader-precompile'

/**
 * 反射场景签名：把「场景图 + 材质 + 相机 + 环境」压成一个字符串。
 * 只有签名变了才需要重渲反射；材质/几何都按引用与版本号做缓存，避免每帧重算。
 * 遇到无法稳定描述的材质（自定义 shader、动态网格等）直接返回 null，表示放弃缓存。
 */
function createReflectionSignature(three: any) {
  const geometrySignatureByGeometry = new WeakMap(),
    defaultProgramCacheKey = new three.Material().customProgramCacheKey(),
    hashBytes = (arrayBufferView: any) => {
      const bytes = new Uint8Array(arrayBufferView.buffer, arrayBufferView.byteOffset, arrayBufferView.byteLength)
      let hashA = 2166136261,
        hashB = 3339675911
      for (const byte of bytes) {
        hashA = Math.imul(hashA ^ byte, 16777619)
        hashB = Math.imul(hashB ^ byte, 2246822519)
      }
      return [arrayBufferView.constructor.name, bytes.length, hashA >>> 0, hashB >>> 0]
    },
    describeAttribute = (attribute: any) =>
      attribute
        ? [
            attribute.itemSize,
            attribute.count,
            attribute.normalized,
            attribute.offset,
            attribute.data?.stride,
            hashBytes(attribute.array || attribute.data.array),
          ]
        : null
  function describeGeometry(geometry: any) {
    if (!geometry?.attributes.position || Object.keys(geometry.morphAttributes || {}).length)
      throw Error('deformed geometry')
    const sortedAttributes = Object.entries(geometry.attributes).sort(([nameA], [nameB]) => nameA.localeCompare(nameB)),
      geometryAttributes = [geometry.index, ...sortedAttributes.map(([, attribute]) => attribute)],
      attributeVersions = geometryAttributes
        .map((attribute) => [
          attribute?.version,
          attribute?.data?.version,
          attribute?.array || attribute?.data?.array,
          attribute?.itemSize,
          attribute?.count,
          attribute?.gpuType,
          attribute?.normalized,
          attribute?.offset,
          attribute?.data?.stride,
        ])
        .flat(),
      attributeNames = sortedAttributes.map(([name]) => name).join('|'),
      cachedSignature = geometrySignatureByGeometry.get(geometry)
    if (
      cachedSignature &&
      cachedSignature.names === attributeNames &&
      cachedSignature.refs.length === geometryAttributes.length &&
      geometryAttributes.every((attribute, index) => attribute === cachedSignature.refs[index]) &&
      attributeVersions.every((version, index) => version === cachedSignature.versions[index])
    )
      return [cachedSignature.key, geometry.groups, geometry.drawRange]
    const signatureKey = [
      describeAttribute(geometry.index),
      sortedAttributes.map(([name, attribute]) => [name, describeAttribute(attribute)]),
    ]
    return (
      geometrySignatureByGeometry.set(geometry, {
        names: attributeNames,
        refs: geometryAttributes,
        versions: attributeVersions,
        key: signatureKey,
      }),
      [signatureKey, geometry.groups, geometry.drawRange]
    )
  }
  function describeTexture(texture: any) {
    if (!texture) return null
    const stableKey = stableModelTextureKey(texture)
    if (stableKey) return stableKey
    if (
      !texture.isDataTexture ||
      !ArrayBuffer.isView(texture.image?.data) ||
      texture.isRenderTargetTexture ||
      texture.mipmaps.length
    )
      throw Error('untracked texture')
    return [
      hashBytes(texture.image.data),
      texture.image.width,
      texture.image.height,
      texture.format,
      texture.type,
      texture.colorSpace,
      texture.flipY,
      texture.premultiplyAlpha,
      texture.wrapS,
      texture.wrapT,
      texture.minFilter,
      texture.magFilter,
      texture.channel,
      texture.offset.toArray(),
      texture.repeat.toArray(),
      texture.center.toArray(),
      texture.rotation,
      texture.matrixAutoUpdate,
      texture.matrix.toArray(),
    ]
  }
  const describeMaterialProperty = (propertyValue: any) =>
    propertyValue?.isTexture
      ? describeTexture(propertyValue)
      : propertyValue?.toArray
        ? propertyValue.toArray()
        : propertyValue
  function describeMaterial(material: any, materialState: any) {
    if (!material || material.isShaderMaterial || material.displacementMap || material.clippingPlanes?.length)
      throw Error('custom material: ' + material?.name + ' ' + material?.type)
    const programCacheKey = material.customProgramCacheKey(),
      normalizedProgramCacheKey = programCacheKey
        .replace(/\|hb-environment-saturation-v8:(?:ordinary|wall-top)/g, '')
        // 版本段用 `v\d+` 通配：烘焙令牌的 slug 会随版本变（v17-sloped-duvet →
        // v29-compact-lookup-…）。写死某一版的字面量会让「升版」直接变成
        // 「所有材质都被判为自定义 → 反射整体关闭」，且现场看不出根因。
        .replace(
          /\|plan2-baked-surface-v\d+-[a-z0-9-]+\|[01]\|[01]\|[01]\|[01]\|[01]\|(?:floor|wall|furniture)\|\d+\|[01]\|(?:true|false)$/,
          '',
        )
    if (
      normalizedProgramCacheKey !== defaultProgramCacheKey &&
      normalizedProgramCacheKey !== defaultProgramCacheKey + ':warm-pale-oak-v1' &&
      !/^(?:runtime-furniture-surface-v1|warm-tv-glass-v1|warm-cabinet-door-returns-v1|warm-cabinet-door-returns-v2-[0-9a-f]{6}|warm-shoe-countertop-v1-[0-9a-f]{6}|warm-bed-runner-v1-[0-9a-f]{6})$/.test(
        normalizedProgramCacheKey,
      )
    )
      throw Error('custom shader: ' + material.name + ' ' + programCacheKey)
    const materialStateSignature = programCacheKey.includes('|hb-environment-') ? materialState(material) : []
    if (materialStateSignature == null) throw Error('untracked environment')
    return [
      programCacheKey,
      materialStateSignature,
      material.defines,
      material.extensions,
      Object.entries(material as Record<string, any>)
        .filter(
          ([propertyName, propertyValue]) =>
            !['id', 'uuid', 'name', 'version', 'userData'].includes(propertyName) &&
            (propertyValue == null ||
              ['string', 'number', 'boolean'].includes(typeof propertyValue) ||
              propertyValue.isTexture ||
              propertyValue.toArray),
        )
        .map(([propertyName, propertyValue]) => [propertyName, describeMaterialProperty(propertyValue)]),
      material.userData.plan2SurfaceContact,
      material.userData.plan2SurfaceSlope,
    ]
  }
  return function reflectionSignature({
    scene,
    renderer,
    camera,
    state,
    settings,
    insideOnly = false,
    scope = null,
    materialState = () => null,
    captureGeometry = (mesh: any) => mesh.geometry,
  }: any) {
    if (state == null) return null
    const nodeEntries: any = [],
      materialIndexByMaterial = new Map(),
      materialSignatures: any = []
    function collectNode(node: any, inheritedFloorId = '') {
      const floorId = String(
        node.userData.floorId ||
          node.userData.regionFloorId ||
          node.userData.environmentFloorId ||
          node.userData.lightFloorId ||
          inheritedFloorId,
      )
      if (
        !node.visible ||
        node.name === 'interaction3d-curtain-shadow-refresh' ||
        node.userData.reflectionOverlay ||
        node.userData.environmentEffect ||
        node.userData.presenceId != null ||
        (scope !== null && floorId && floorId !== scope) ||
        ['background', 'grid', 'outline'].includes(node.userData.exportRole)
      )
        return
      if (
        (node.isLight &&
          nodeEntries.push([
            'light',
            node.type,
            node.matrixWorld.toArray(),
            node.target?.matrixWorld.toArray(),
            node.color.toArray(),
            node.intensity,
            node.distance,
            node.decay,
            node.angle,
            node.penumbra,
            node.layers.mask,
            node.castShadow,
            node.shadow?.bias,
            node.shadow?.normalBias,
            node.shadow?.radius,
            node.shadow?.mapSize.toArray(),
            node.userData.regionFullIntensity,
          ]),
        node.isMesh &&
          node.userData.regionReceiverKind !== 'floor' &&
          !(insideOnly && node.userData.reflectionRole === 'wall'))
      ) {
        if (
          node.isSkinnedMesh ||
          node.isBatchedMesh ||
          node.morphTargetInfluences?.length ||
          node.onBeforeRender !== three.Object3D.prototype.onBeforeRender
        )
          throw Error('dynamic mesh: ' + node.name)
        const meshMaterialIndices = []
          .concat(node.material)
          .map(
            (meshMaterial) => (
              materialIndexByMaterial.has(meshMaterial) ||
                (materialIndexByMaterial.set(meshMaterial, materialSignatures.length),
                materialSignatures.push(describeMaterial(meshMaterial, materialState))),
              materialIndexByMaterial.get(meshMaterial)
            ),
          )
        nodeEntries.push([
          'mesh',
          node.matrixWorld.toArray(),
          describeGeometry(captureGeometry(node)),
          meshMaterialIndices,
          node.layers.mask,
          node.renderOrder,
          node.castShadow,
          node.receiveShadow,
          node.frustumCulled,
          node.userData.floorId,
          node.userData.regionFloorId,
          node.isInstancedMesh
            ? [node.count, describeAttribute(node.instanceMatrix), describeAttribute(node.instanceColor)]
            : null,
        ])
      }
      for (const child of node.children) collectNode(child, floorId)
    }
    try {
      return (
        collectNode(scene),
        JSON.stringify([
          three.REVISION,
          renderer.capabilities.maxTextureSize,
          renderer.capabilities.maxSamples,
          renderer.capabilities.precision,
          renderer.outputColorSpace,
          renderer.toneMapping,
          renderer.toneMappingExposure,
          renderer.shadowMap.enabled,
          renderer.shadowMap.type,
          describeTexture(scene.environment),
          scene.environmentIntensity,
          scene.environmentRotation?.toArray(),
          scene.fog ? [scene.fog.color.toArray(), scene.fog.near, scene.fog.far, scene.fog.density] : null,
          camera.matrixWorld.toArray(),
          camera.projectionMatrix.toArray(),
          camera.layers.mask,
          state,
          settings,
          materialSignatures,
          nodeEntries,
        ])
      )
    } catch {
      return null
    }
  }
}

/**
 * 「本帧重捕哪几条地面反射记录」的判定。
 *
 * 相机位姿变化（或记录位姿过期 / 首次出现）时必须整批重捕：旧贴图对应旧相机位姿，继续沿用会在
 * 旋转时出现倒影「甩尾」/ 拖影；预算轮转只用于相机没动、仅场景 / 灯光变脏的帧。非位姿脏帧按
 * 可见屏幕覆盖面积（受体投影到屏幕的近似面积）与上一帧捕获耗时排序，超预算时每帧只捕优先级最高
 * 的记录，被推迟的记录保留同一相机位姿的旧贴图（肉眼看不出）。`deferredCount` 会抬高连续被推迟
 * 记录的优先级，保证小面积记录不会长期饿死。
 */

interface CaptureCandidate {
  /** 可见受体在屏幕上的近似覆盖面积（NDC 半径平方，越大越显眼）。 */
  coverage?: number
  /** 连续被预算推迟的帧数：用来抬高低优先级记录的优先级，避免饿死。 */
  deferredCount?: number
  /** 上一条记录捕获耗时（毫秒）：耗时越高的记录略微降低优先级。 */
  lastCaptureMs?: number
  /** 是否还没有任何捕获（首次出现优先出画）。 */
  hasCapture?: boolean
}

interface CaptureSelection<T> {
  /** 本帧要重捕的记录。 */
  records: T[]
  /** 本帧被推迟的记录数：>0 时收尾必须继续 requestFrame。 */
  deferred: number
}

/** 运动期被预算推迟的记录沿用旧贴图的最长宽限（毫秒）；超过后隐藏直到重捕完成，避免位姿偏差过大。 */
const REFLECTION_DEFERRED_CAPTURE_GRACE_MS = 200

function captureRecordPriority(record: CaptureCandidate): number {
  const coverage = Math.max(0, record.coverage || 0),
    deferredCount = record.deferredCount || 0
  // 极小占比的地面降低重捕频率，让大面积的室内/室外地板优先拿到预算。
  const weightedCoverage = coverage < 0.01 ? coverage * 0.35 : coverage
  // 连续被推迟 2 次后强制提升到最高优先级：保证在宽限时间内一定能轮到，不会因覆盖面积小而消失。
  const deferredBoost = deferredCount >= 2 ? 1000 + deferredCount : 1 + deferredCount * 0.5
  const costPenalty = 1 / (1 + Math.min(Math.max(0, record.lastCaptureMs || 0), 60) / 120)
  const uncapturedBoost = record.hasCapture ? 1 : 1.35
  return (weightedCoverage + 0.04) * deferredBoost * costPenalty * uncapturedBoost
}

/**
 * 从变脏的记录里挑出本帧要重捕的那一批（按优先级取前 `budget` 条）。
 *
 * @param records 本帧变脏的记录（已按 eligibility 过滤）。
 * @param budget 每帧最多重捕多少条；传 0 表示本帧全部推迟（交互期自适应降频用）。
 */
function selectFrameCaptures<T extends CaptureCandidate>(
  records: readonly T[],
  { budget, forceAll = false }: { budget: number; forceAll?: boolean },
): CaptureSelection<T> {
  if (forceAll) return { records: [...records], deferred: 0 }
  const captureLimit = Math.max(0, Math.floor(budget))
  if (captureLimit === 0) return { records: [], deferred: records.length }
  if (records.length <= captureLimit) return { records: [...records], deferred: 0 }
  const ranked = records
    .map((record, index) => ({
      record,
      index,
      priority: captureRecordPriority(record),
    }))
    .sort((left, right) => right.priority - left.priority || left.index - right.index)
  return {
    records: ranked.slice(0, captureLimit).map((entry) => entry.record),
    deferred: records.length - captureLimit,
  }
}

function createReflectionCulling(THREE: any, planeCullThreshold = 0) {
  const boundsCacheByGeometry = new WeakMap(),
    boxCacheByMesh = new WeakMap(),
    entryCacheByMesh = new WeakMap(),
    candidateEntries: any = [],
    entriesByGroupKey = new Map(),
    hiddenMeshes: any = [],
    scratchClipVector = new THREE.Vector4(),
    scratchNdcMatrix = new THREE.Matrix4(),
    scratchProjectionMatrix = new THREE.Matrix4(),
    scratchFrustum = new THREE.Frustum(),
    scratchInstanceMatrix = new THREE.Matrix4(),
    scratchInstanceBox = new THREE.Box3(),
    scratchCaptureBounds = new THREE.Box3(),
    scratchTrialMatrix = new THREE.Matrix4(),
    scratchTrialPoints = [new THREE.Vector2(), new THREE.Vector2(), new THREE.Vector2()],
    /** InstancedMesh 动态子集代理缓存：仅共享裁剪捕获下启用（见 `addInstanceSubset`）。 */
    instanceProxyByMesh = new Map(),
    activeInstanceProxies: any[] = []
  let reflectionPlane: any = null,
    activeFrustum: any = scratchFrustum,
    cropPixels: number[] | null = null
  const stats = {
      tested: 0,
      culled: 0,
      skippedCaptures: 0,
      instancesTested: 0,
      instancesSkipped: 0,
    },
    isUnsupportedMaterial = (material: any) => !material || material.isShaderMaterial || material.displacementMap
  function getGeometryBounds(geometry: any) {
    const positionAttribute = geometry.attributes.position,
      cachedBounds = boundsCacheByGeometry.get(geometry)
    return (
      (!cachedBounds ||
        cachedBounds.attribute !== positionAttribute ||
        cachedBounds.version !== positionAttribute?.version ||
        cachedBounds.dataVersion !== positionAttribute?.data?.version) &&
        (geometry.computeBoundingBox(),
        boundsCacheByGeometry.set(geometry, {
          attribute: positionAttribute,
          version: positionAttribute?.version,
          dataVersion: positionAttribute?.data?.version,
        })),
      geometry.boundingBox
    )
  }
  function getWorldBounds(mesh: any) {
    const localBounds = getGeometryBounds(mesh.geometry)
    if (!localBounds || localBounds.isEmpty()) return null
    let cachedBox = boxCacheByMesh.get(mesh)
    cachedBox ||
      ((cachedBox = {
        box: new THREE.Box3(),
        local: new THREE.Box3(),
        matrix: new THREE.Matrix4(),
        ready: false,
      }),
      boxCacheByMesh.set(mesh, cachedBox))
    const isInstanceCacheStale =
      mesh.isInstancedMesh &&
      (cachedBox.instanceAttribute !== mesh.instanceMatrix ||
        cachedBox.instanceVersion !== mesh.instanceMatrix.version ||
        cachedBox.instanceCount !== mesh.count)
    if (
      !cachedBox.ready ||
      !cachedBox.local.equals(localBounds) ||
      !cachedBox.matrix.equals(mesh.matrixWorld) ||
      isInstanceCacheStale
    ) {
      if ((cachedBox.local.copy(localBounds), cachedBox.matrix.copy(mesh.matrixWorld), mesh.isInstancedMesh)) {
        cachedBox.box.makeEmpty()
        for (let instanceIndex = 0; instanceIndex < mesh.count; instanceIndex++) {
          mesh.getMatrixAt(instanceIndex, scratchInstanceMatrix)
          cachedBox.box.union(scratchInstanceBox.copy(localBounds).applyMatrix4(scratchInstanceMatrix))
        }
        cachedBox.box.applyMatrix4(mesh.matrixWorld)
        cachedBox.instanceAttribute = mesh.instanceMatrix
        cachedBox.instanceVersion = mesh.instanceMatrix.version
        cachedBox.instanceCount = mesh.count
      } else cachedBox.box.copy(localBounds).applyMatrix4(mesh.matrixWorld)
      cachedBox.ready = true
    }
    return cachedBox.box
  }
  /** 共享裁剪捕获下把 InstancedMesh 中与裁剪视锥相交的实例拷进动态子集代理，源网格隐藏。 */
  function addInstanceSubset(candidateMesh: any) {
    const material = candidateMesh.material
    if (
      !cropPixels ||
      !candidateMesh.isInstancedMesh ||
      !candidateMesh.parent ||
      candidateMesh.count < 4 ||
      candidateMesh.count > 4096 ||
      candidateMesh.instanceColor ||
      candidateMesh.isBatchedMesh ||
      candidateMesh.geometry.isInstancedBufferGeometry ||
      Array.isArray(material) ||
      material.transparent ||
      material.displacementMap ||
      material.isShaderMaterial ||
      candidateMesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender ||
      candidateMesh.onAfterRender !== THREE.Object3D.prototype.onAfterRender
    )
      return
    const localBounds = getGeometryBounds(candidateMesh.geometry)
    if (!localBounds || localBounds.isEmpty()) return
    let proxyEntry = instanceProxyByMesh.get(candidateMesh)
    if (
      proxyEntry &&
      (proxyEntry.proxy.instanceMatrix.count < candidateMesh.count || proxyEntry.geometry !== candidateMesh.geometry)
    ) {
      proxyEntry.release()
      proxyEntry = null
    }
    if (!proxyEntry) {
      const proxy = new THREE.InstancedMesh(candidateMesh.geometry, material, candidateMesh.count)
      proxy.matrixAutoUpdate = proxy.matrixWorldAutoUpdate = false
      proxy.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      const release = () => {
        candidateMesh.removeEventListener('dispose', release)
        proxy.geometry.removeEventListener('dispose', release)
        proxy.removeFromParent()
        proxy.dispose()
        instanceProxyByMesh.delete(candidateMesh)
      }
      addApplicationDisposeListener(candidateMesh, release)
      addApplicationDisposeListener(candidateMesh.geometry, release)
      proxyEntry = {
        proxy,
        release,
        geometry: candidateMesh.geometry,
        boxes: [] as any[],
        matrix: new THREE.Matrix4(),
      }
      instanceProxyByMesh.set(candidateMesh, proxyEntry)
    }
    const { proxy, boxes } = proxyEntry
    if (
      proxyEntry.version !== candidateMesh.instanceMatrix.version ||
      proxyEntry.source !== candidateMesh.instanceMatrix ||
      proxyEntry.count !== candidateMesh.count ||
      !proxyEntry.matrix.equals(candidateMesh.matrixWorld) ||
      !proxyEntry.bounds?.equals(localBounds)
    ) {
      proxyEntry.bounds = localBounds.clone()
      proxyEntry.matrix.copy(candidateMesh.matrixWorld)
      proxyEntry.count = candidateMesh.count
      proxyEntry.version = candidateMesh.instanceMatrix.version
      proxyEntry.source = candidateMesh.instanceMatrix
      for (let instanceIndex = 0; instanceIndex < candidateMesh.count; instanceIndex++) {
        candidateMesh.getMatrixAt(instanceIndex, scratchInstanceMatrix)
        ;(boxes[instanceIndex] ??= new THREE.Box3())
          .copy(localBounds)
          .applyMatrix4(scratchInstanceMatrix.premultiply(candidateMesh.matrixWorld))
          .expandByScalar(2e-4)
      }
    }
    let keptCount = 0
    for (let instanceIndex = 0; instanceIndex < candidateMesh.count; instanceIndex++)
      if (activeFrustum.intersectsBox(boxes[instanceIndex])) {
        const sourceArray = candidateMesh.instanceMatrix.array,
          proxyArray = proxy.instanceMatrix.array
        for (let elementIndex = 0; elementIndex < 16; elementIndex++)
          proxyArray[keptCount * 16 + elementIndex] = sourceArray[instanceIndex * 16 + elementIndex]
        keptCount++
      }
    stats.instancesTested += candidateMesh.count
    stats.instancesSkipped += candidateMesh.count - keptCount
    if (keptCount !== candidateMesh.count) {
      hiddenMeshes.push(candidateMesh)
      candidateMesh.visible = false
      if (keptCount) {
        proxy.material = material
        proxy.count = keptCount
        proxy.instanceMatrix.clearUpdateRanges()
        proxy.instanceMatrix.addUpdateRange(0, keptCount * 16)
        proxy.instanceMatrix.needsUpdate = true
        proxy.matrix.copy(candidateMesh.matrix)
        proxy.matrixWorld.copy(candidateMesh.matrixWorld)
        proxy.layers.mask = candidateMesh.layers.mask
        proxy.renderOrder = candidateMesh.renderOrder
        proxy.receiveShadow = candidateMesh.receiveShadow
        proxy.userData.reflectionInstanceSubset = true
        proxy.frustumCulled = false
        candidateMesh.boundingSphere || candidateMesh.computeBoundingSphere()
        proxy.boundingSphere = candidateMesh.boundingSphere
        candidateMesh.parent.add(proxy)
        activeInstanceProxies.push(proxy)
      }
    }
  }
  /** 共享窗口裁剪时，检查是否有高差台面（trialLevel）覆盖视口中心需要整窗保留。 */
  const isOutsideTriangleEdge = (edgeStart: any, edgeEnd: any, point: any, tolerance: number) => {
    const edgeX = edgeEnd.x - edgeStart.x,
      edgeY = edgeEnd.y - edgeStart.y,
      startCross = edgeX * edgeStart.y - edgeY * edgeStart.x,
      toleranceScaled = tolerance * (Math.abs(edgeX) + Math.abs(edgeY)),
      pointCross = edgeX * point.y - edgeY * point.x
    return (
      (startCross > toleranceScaled && pointCross > toleranceScaled) ||
      (startCross < -toleranceScaled && pointCross < -toleranceScaled)
    )
  }
  function needsFullSharedCapture(capture: any, padding: number) {
    const tolerance = 0.5 + padding
    let vertexBudget = 3072
    const trialPoints = scratchTrialPoints
    for (const { source, eligible } of capture.receivers || []) {
      if (!eligible) continue
      const geometry = source.geometry,
        positionAttribute = geometry?.attributes.position,
        indexAttribute = geometry?.index,
        vertexCount = indexAttribute?.count ?? positionAttribute?.count
      if (
        !source.userData.trialLevel ||
        !positionAttribute ||
        !vertexCount ||
        vertexCount % 3 ||
        source.isInstancedMesh ||
        source.isSkinnedMesh ||
        source.morphTargetInfluences?.length ||
        (vertexBudget -= vertexCount) < 0
      )
        return true
      scratchTrialMatrix.multiplyMatrices(capture.matrix, source.matrixWorld)
      for (let vertexIndex = 0; vertexIndex < vertexCount; vertexIndex += 3) {
        for (let cornerIndex = 0; cornerIndex < 3; cornerIndex++) {
          const attributeIndex = indexAttribute
            ? indexAttribute.getX(vertexIndex + cornerIndex)
            : vertexIndex + cornerIndex
          if (
            (scratchClipVector
              .set(
                positionAttribute.getX(attributeIndex),
                positionAttribute.getY(attributeIndex),
                positionAttribute.getZ(attributeIndex),
                1,
              )
              .applyMatrix4(scratchTrialMatrix),
            !(scratchClipVector.w > 1e-5) ||
              !Number.isFinite(scratchClipVector.x + scratchClipVector.y + scratchClipVector.w))
          )
            return true
          const viewportX = scratchClipVector.x / scratchClipVector.w - 0.5,
            viewportY = scratchClipVector.y / scratchClipVector.w - 0.5
          if (Math.abs(viewportX) <= tolerance && Math.abs(viewportY) <= tolerance) return true
          trialPoints[cornerIndex].set(viewportX, viewportY)
        }
        const triangleA = trialPoints[0],
          triangleB = trialPoints[1],
          triangleC = trialPoints[2]
        if (
          !(
            Math.max(triangleA.x, triangleB.x, triangleC.x) < -tolerance ||
            Math.min(triangleA.x, triangleB.x, triangleC.x) > tolerance ||
            Math.max(triangleA.y, triangleB.y, triangleC.y) < -tolerance ||
            Math.min(triangleA.y, triangleB.y, triangleC.y) > tolerance
          ) &&
          !isOutsideTriangleEdge(triangleA, triangleB, triangleC, tolerance) &&
          !isOutsideTriangleEdge(triangleB, triangleC, triangleA, tolerance) &&
          !isOutsideTriangleEdge(triangleC, triangleA, triangleB, tolerance)
        )
          return true
      }
    }
    return false
  }
  function reset() {
    restore()
    stats.instancesTested = stats.instancesSkipped = 0
    candidateEntries.length = 0
    entriesByGroupKey.clear()
    stats.tested = stats.culled = stats.skippedCaptures = 0
  }
  function add(candidateMesh: any, skipShadowCasters = false, entryGroupKey = '') {
    if (
      !candidateMesh.isMesh ||
      !candidateMesh.visible ||
      !candidateMesh.frustumCulled ||
      (skipShadowCasters && candidateMesh.castShadow) ||
      candidateMesh.children.length ||
      candidateMesh.isSkinnedMesh ||
      candidateMesh.isBatchedMesh ||
      candidateMesh.morphTexture ||
      candidateMesh.morphTargetInfluences?.length ||
      !candidateMesh.geometry?.attributes.position ||
      (Array.isArray(candidateMesh.material)
        ? candidateMesh.material.some(isUnsupportedMaterial)
        : isUnsupportedMaterial(candidateMesh.material))
    )
      return
    const worldBounds = getWorldBounds(candidateMesh)
    if (
      worldBounds &&
      Number.isFinite(
        worldBounds.min.x +
          worldBounds.min.y +
          worldBounds.min.z +
          worldBounds.max.x +
          worldBounds.max.y +
          worldBounds.max.z,
      )
    ) {
      let entry = entryCacheByMesh.get(candidateMesh)
      entry ||
        ((entry = {
          object: candidateMesh,
          box: worldBounds,
        }),
        entryCacheByMesh.set(candidateMesh, entry))
      candidateEntries.push(entry)
      entriesByGroupKey.has(entryGroupKey) || entriesByGroupKey.set(entryGroupKey, [])
      entriesByGroupKey.get(entryGroupKey).push(entry)
    }
  }
  function prepare(capture: any, camera: any) {
    restore()
    activeFrustum =
      capture.sharedCapture && !capture.nativeCapture ? (capture.clipFrustum ??= new THREE.Frustum()) : scratchFrustum
    cropPixels = null
    reflectionPlane = capture.plane
    let sourceBounds: any
    if (capture.receivers?.length > 1) {
      scratchCaptureBounds.makeEmpty()
      for (const receiver of capture.receivers) {
        if (!receiver.eligible) continue
        const receiverBounds = getWorldBounds(receiver.source)
        receiverBounds && scratchCaptureBounds.union(receiverBounds)
      }
      sourceBounds = scratchCaptureBounds.isEmpty() ? null : scratchCaptureBounds
    } else sourceBounds = getWorldBounds(capture.source)
    let minU = Infinity,
      minV = Infinity,
      maxU = -Infinity,
      maxV = -Infinity,
      isInsideFrustum = !!sourceBounds
    if (sourceBounds)
      for (let cornerIndex = 0; cornerIndex < 8; cornerIndex++) {
        if (
          (scratchClipVector
            .set(
              cornerIndex & 1 ? sourceBounds.max.x : sourceBounds.min.x,
              cornerIndex & 2 ? sourceBounds.max.y : sourceBounds.min.y,
              cornerIndex & 4 ? sourceBounds.max.z : sourceBounds.min.z,
              1,
            )
            .applyMatrix4(capture.matrix),
          scratchClipVector.w <= 0.00001)
        ) {
          isInsideFrustum = false
          break
        }
        const projectedX = scratchClipVector.x / scratchClipVector.w,
          projectedY = scratchClipVector.y / scratchClipVector.w
        minU = Math.min(minU, projectedX)
        maxU = Math.max(maxU, projectedX)
        minV = Math.min(minV, projectedY)
        maxV = Math.max(maxV, projectedY)
      }
    if ((scratchProjectionMatrix.copy(camera.projectionMatrix), isInsideFrustum)) {
      const edgePadding = 0.013671875 + 2 / capture.map.width,
        wasClipped = minU < 0 || minV < 0 || maxU > 1 || maxV > 1
      if (
        ((minU = Math.max(0, minU - edgePadding)),
        (minV = Math.max(0, minV - edgePadding)),
        (maxU = Math.min(1, maxU + edgePadding)),
        (maxV = Math.min(1, maxV + edgePadding)),
        maxU <= minU || maxV <= minV)
      )
        return (stats.skippedCaptures++, false)
      if (capture.sharedCapture && !capture.nativeCapture) {
        if (wasClipped && capture.receivers?.length && !needsFullSharedCapture(capture, edgePadding))
          return (stats.skippedCaptures++, false)
        const mapWidth = capture.map.width,
          mapHeight = capture.map.height,
          blurMargin = Math.ceil(((BLUR_TEXEL_RADIUS * 3.230769) / BLUR_REFERENCE_RESOLUTION) * mapWidth) + 3,
          cropX = Math.max(0, Math.floor(minU * mapWidth) - blurMargin),
          cropY = Math.max(0, Math.floor(minV * mapHeight) - blurMargin)
        cropPixels = [
          cropX,
          cropY,
          Math.min(mapWidth, Math.ceil(maxU * mapWidth) + blurMargin) - cropX,
          Math.min(mapHeight, Math.ceil(maxV * mapHeight) + blurMargin) - cropY,
        ]
      }
      const uSpan = maxU - minU,
        vSpan = maxV - minV
      scratchNdcMatrix.set(
        1 / uSpan,
        0,
        0,
        -(minU + maxU - 1) / uSpan,
        0,
        1 / vSpan,
        0,
        -(minV + maxV - 1) / vSpan,
        0,
        0,
        1,
        0,
        0,
        0,
        0,
        1,
      )
      scratchProjectionMatrix.premultiply(scratchNdcMatrix)
    }
    return (activeFrustum.setFromProjectionMatrix(scratchProjectionMatrix.multiply(camera.matrixWorldInverse)), true)
  }
  function cullEntries(entries: any) {
    for (const { object: entryObject, box: entryBounds } of entries || []) {
      stats.tested++
      const planeNormal = reflectionPlane?.normal
      ;(planeCullThreshold > 0 &&
        planeNormal &&
        planeNormal.x * (planeNormal.x >= 0 ? entryBounds.min.x : entryBounds.max.x) +
          planeNormal.y * (planeNormal.y >= 0 ? entryBounds.min.y : entryBounds.max.y) +
          planeNormal.z * (planeNormal.z >= 0 ? entryBounds.min.z : entryBounds.max.z) +
          reflectionPlane.constant >
          planeCullThreshold + 0.0001) ||
      !activeFrustum.intersectsBox(entryBounds)
        ? (hiddenMeshes.push(entryObject), (entryObject.visible = false), stats.culled++)
        : entryObject.isInstancedMesh && addInstanceSubset(entryObject)
    }
  }
  function apply(applyGroupKey: any = null) {
    return (
      applyGroupKey === null
        ? cullEntries(candidateEntries)
        : (cullEntries(entriesByGroupKey.get('')),
          applyGroupKey !== '' && cullEntries(entriesByGroupKey.get(applyGroupKey))),
      true
    )
  }
  function begin(targetCapture: any, targetCamera: any, beginGroupKey: any = null) {
    return prepare(targetCapture, targetCamera) && apply(beginGroupKey)
  }
  function restore() {
    for (const proxy of activeInstanceProxies) proxy.removeFromParent()
    activeInstanceProxies.length = 0
    for (const hiddenMesh of hiddenMeshes) hiddenMesh.visible = true
    hiddenMeshes.length = 0
  }
  function dispose() {
    reset()
    for (const proxyEntry of [...instanceProxyByMesh.values()]) proxyEntry.release()
  }
  return {
    reset: reset,
    add: add,
    prepare: prepare,
    apply: apply,
    begin: begin,
    restore: restore,
    stats: stats,
    dispose: dispose,
    get cropPixels() {
      return cropPixels
    },
  }
}

/** 地面反射控制器（一个渲染器一份）：把「当前能看到的平面」当成镜子，用镜像相机把它反过来的画面渲进一张渲染目标，再用地面的 overlay 网格把它贴回地面。 */

export function createGroundReflections({
  THREE: three,
  renderer: renderer,
  scene: scene,
  getRoot: getRoot,
  syncLighting: syncLighting,

  getFloorCamera: getFloorCamera = (fallbackCamera: any, _floorId: any) => fallbackCamera,
  getStateKey: getStateKey = () => '',
  getSceneRevision: getSceneRevision = null,
  persistentCache: persistentCache = null,
  canSettle: canSettle = () => true,
  getPersistentState: getPersistentState = (_floorId: any) => null,
  getPersistentMaterialState: getPersistentMaterialState = (_material: any = null) => null,
  floorLighting: floorLighting = false,
  detail: detail = null,

  detailMaxResolution: detailMaxResolution = null,
  passes: passes = null,
  cull: cull = true,

  blur: blur = null,

  fadeHeight: fadeHeight = GROUND_REFLECTION_FADE_HEIGHT,

  maxResumeCapturesPerFrame: maxResumeCapturesPerFrame = Infinity,
  maxCapturesPerFrame: maxCapturesPerFrame = null,
  requestFrame: requestFrame = () => {},
  onTargetResize: onTargetResize = () => {},
  onTargetSize: onTargetSize = () => {},
  inactiveBudget: inactiveBudget = 32 * 1024 * 1024,
  maxInactiveRecords: maxInactiveRecords = 4,
  insideIdleMs: insideIdleMs = Infinity,
}: any) {
  let interactionQualityLevel = 0
  const settings = {
      ...normalizeGroundReflection(),
      fps: REFLECTION_IDLE_CAPTURE_FPS,
    },
    /** 非位姿脏帧每帧重新捕获的地面反射记录上限（见 `maxCapturesPerFrame` 选项）。
     *  高画质档默认每帧 1 条，256 档 2 条；相机位姿变化时始终整批重捕，不受该预算限制。 */
    resolveCaptureBudget = () =>
      Number.isFinite(maxCapturesPerFrame)
        ? Math.max(1, Math.floor(Number(maxCapturesPerFrame)))
        : interactionQualityLevel >= 1 || settings.resolution > 256
          ? 1
          : 2,
    culling = createReflectionCulling(three, fadeHeight),
    reflectionSignature = persistentCache ? createReflectionSignature(three) : null,
    stats = {
      captures: 0,
      renders: 0,
      filterPasses: 0,
      lastMs: 0,
      totalMs: 0,
      allocations: 0,
      reuses: 0,
      cachedRecords: 0,
      cachedBytes: 0,
      expiredRecords: 0,
      inCapture: false,

      candidateBuilds: 0,
      programPreparations: 0,
      lastDrawCalls: 0,
      lastTriangles: 0,
      windowPixels: 0,
      windowImages: 0,
      motionReuses: 0,
      trial: null as unknown,
      culling: null as unknown,
      /** 本帧实际捕获条数与耗时（诊断用）。 */
      frameCaptures: 0,
      frameMs: 0,
      targetWidth: 0,
      targetHeight: 0,

      persistenceRetainedBytes: 0,
      persistencePeakBytes: 0,
      persistenceKeyMs: 0,
      persistentHits: 0,
    },
    { getRefractionFreeMaterial, cloneReflectionMaterial, disposeMaterialClones } = createRefractionMaterialResolver({
      material: (sourceMaterial) => passes?.material(sourceMaterial) || sourceMaterial,
    }),
    fadeRecordByMaterial = new Map(),
    reflectionUniforms = {
      groundReflectionPlane: {
        value: new three.Vector4(0, 1, 0, 0),
      },
      groundReflectionViewToWorld: {
        value: new three.Matrix4(),
      },
      groundReflectionFadeHeight: {
        value: fadeHeight,
      },
    },
    fadeArrayByInput = new WeakMap(),
    reflectionCameraBySource = new WeakMap(),
    scratchWorldPosition = new three.Vector3(),
    scratchWorldNormal = new three.Vector3(),
    scratchLookTarget = new three.Vector3(),
    scratchPlane = new three.Plane(),
    scratchPlaneVector = new three.Vector4(),
    scratchSignVector = new three.Vector4(),
    scratchProjectionMatrix = new three.Matrix4(),
    receiverViewTest = createReceiverViewTest(three),
    _reflectionClearColor = new three.Color(),
    /** 幕帘模型 key → 节点：`movedModels` 用局部包围盒做共享捕获的增量脏区判断。 */
    curtainByModelKey = new Map<any, any>(),
    movedMotionObjects = new Set<any>(),
    scratchMovedBounds = new three.Box3()
  let sharedCaptureTarget: any = null,
    blurScratchTarget: any = null,
    movedMotionBoundsByObject = new WeakMap<object, any>()
  /** 共享裁剪/滤镜用的无深度无 MSAA 目标（与上游 `Ve(res, true)` 对齐）。 */
  function resizeTargetIfStale(target: SizedTarget, targetSize: ReflectionTargetSize) {
    if (!isReflectionTargetStale(target, targetSize)) return false
    target.setSize(targetSize.width, targetSize.height)
    onTargetResize()
    return true
  }
  function ensureCaptureScratchTarget(existing: any, targetSize: ReflectionTargetSize): any {
    if (!existing) return createPlainRenderTarget(targetSize)
    resizeTargetIfStale(existing, targetSize)
    return existing
  }
  /** 记录目标尺寸过期时 setSize；目标重建（MSAA/mipmap 配置随分辨率档位变化）单独处理。 */
  function ensureRecordTargetSize(target: SizedTarget, targetSize: ReflectionTargetSize) {
    if (!isReflectionTargetStale(target, targetSize)) return
    target.setSize(targetSize.width, targetSize.height)
    onTargetResize()
  }
  function recordTargetConfigMatches(target: any, targetSize: ReflectionTargetSize, sharedCapture: boolean) {
    const highDefinition = isHighDefinitionTarget(targetSize),
      maxSamples = renderer.capabilities?.maxSamples || 0,
      expectedSamples = resolveRecordTargetSamples(sharedCapture, maxSamples)
    return Boolean(
      target &&
        target.samples === expectedSamples &&
        !!target.texture?.generateMipmaps === highDefinition &&
        (!highDefinition || target.texture?.minFilter === three.LinearMipmapLinearFilter),
    )
  }
  function disposeCaptureScratchTargets() {
    blurScratchTarget?.dispose?.()
    blurScratchTarget = null
    sharedCaptureTarget?.dispose?.()
    sharedCaptureTarget = null
  }
  /** 取「捕获这一帧该用哪个材质」：先去掉折射，再按需要叠一层高度淡出。 */
  function resolveFadeMaterial(baseMaterial: any) {
    const refractionFreeMaterialNode = getRefractionFreeMaterial(baseMaterial)
    if (!(fadeHeight > 0) || !refractionFreeMaterialNode || refractionFreeMaterialNode.isShaderMaterial)
      return refractionFreeMaterialNode
    let fadeRecord = fadeRecordByMaterial.get(refractionFreeMaterialNode)

    if (
      (fadeRecord &&
        fadeRecord.version !== refractionFreeMaterialNode.version &&
        (fadeRecord.copy.copy(refractionFreeMaterialNode),
        (fadeRecord.copy.needsUpdate = true),
        (fadeRecord.version = refractionFreeMaterialNode.version)),
      !fadeRecord)
    ) {
      const fadedClone = cloneReflectionMaterial(refractionFreeMaterialNode)

      fadedClone.onBeforeCompile = function (shader, webglRenderer) {
        refractionFreeMaterialNode.onBeforeCompile!.call(this, shader, webglRenderer),
          Object.assign(shader.uniforms, reflectionUniforms),
          (shader.vertexShader =
            'uniform vec4 groundReflectionPlane;\nuniform mat4 groundReflectionViewToWorld;\nvarying float vGroundReflectionHeight;\n' +
            shader.vertexShader),
          (shader.vertexShader = shader.vertexShader.replace(
            '#include <project_vertex>',
            '#include <project_vertex>\n          vGroundReflectionHeight = dot(groundReflectionPlane, groundReflectionViewToWorld * mvPosition);',
          )),
          (shader.fragmentShader =
            'uniform float groundReflectionFadeHeight;\nvarying float vGroundReflectionHeight;\n' +
            shader.fragmentShader),
          (shader.fragmentShader = shader.fragmentShader.replace(
            '#include <dithering_fragment>',
            '#include <dithering_fragment>\n          float groundReflectionFade = 1.0 - smoothstep(0.0, groundReflectionFadeHeight, max(0.0, vGroundReflectionHeight));\n          if (groundReflectionFade <= 0.001) discard;\n          gl_FragColor.a *= groundReflectionFade;\n          ' +
              (!refractionFreeMaterialNode.transparent || refractionFreeMaterialNode.premultipliedAlpha
                ? 'gl_FragColor.rgb *= groundReflectionFade;'
                : ''),
          ))
      }
      fadedClone.customProgramCacheKey = () =>
        refractionFreeMaterialNode.customProgramCacheKey!() + '|reflection-root-fade-v1'
      fadeRecord = {
        copy: fadedClone,
        version: refractionFreeMaterialNode.version,
        release() {
          refractionFreeMaterialNode.removeEventListener('dispose', fadeRecord.release),
            fadeRecordByMaterial.delete(refractionFreeMaterialNode),
            fadedClone.dispose()
        },
      }
      refractionFreeMaterialNode.addEventListener('dispose', fadeRecord.release)
      fadeRecordByMaterial.set(refractionFreeMaterialNode, fadeRecord)
    }
    const resolvedMaterial = fadeRecord.copy
    for (const colorProperty of ['color', 'emissive'])
      resolvedMaterial[colorProperty] &&
        (refractionFreeMaterialNode as any)[colorProperty] &&
        resolvedMaterial[colorProperty].copy((refractionFreeMaterialNode as any)[colorProperty])
    for (const materialProperty of [
      'opacity',
      'emissiveIntensity',
      'roughness',
      'metalness',
      'map',
      'alphaMap',
      'lightMap',
      'lightMapIntensity',
      'aoMap',
      'aoMapIntensity',
      'visible',
    ])
      materialProperty in refractionFreeMaterialNode &&
        (resolvedMaterial[materialProperty] = (refractionFreeMaterialNode as any)[materialProperty])
    return (passes?.aliasMaterial?.(baseMaterial, resolvedMaterial), resolvedMaterial)
  }
  function resolveFadeMaterials(materialInput: any, materialCache: any) {
    if (materialCache.has(materialInput)) return materialCache.get(materialInput)
    if (!Array.isArray(materialInput)) {
      const resolvedMaterial = resolveFadeMaterial(materialInput)
      return (materialCache.set(materialInput, resolvedMaterial), resolvedMaterial)
    }
    let arrayRecord = fadeArrayByInput.get(materialInput)
    arrayRecord ||
      ((arrayRecord = {
        next: [] as any[],
      }),
      fadeArrayByInput.set(materialInput, arrayRecord))
    arrayRecord.next.length = materialInput.length
    let hasMaterialChanged = false
    for (let materialIndex = 0; materialIndex < materialInput.length; materialIndex++) {
      arrayRecord.next[materialIndex] = resolveFadeMaterials(materialInput[materialIndex], materialCache)
      hasMaterialChanged ||= arrayRecord.next[materialIndex] !== materialInput[materialIndex]
    }
    const resolvedInput = hasMaterialChanged ? arrayRecord.next : materialInput
    return (materialCache.set(materialInput, resolvedInput), resolvedInput)
  }
  const cameraPose = createMatrixPoseTracker()
  let activeRecords: any = [],
    currentRoot: any = null,
    rootFirstChild: any = null,
    shouldRefresh = true,
    /** 上一帧收尾时仍有记录待捕获（预算轮转 / 推迟）：只续帧，不当成「状态变了」整批重标脏。 */
    hasFollowUp = false,
    lastRenderTimeMs = -Infinity,
    lastCameraSignature = 0,
    lastLightingSignature = '',
    isDisposed = false,
    lastReceiverSignature = '',
    receiverMeshes: any = [],
    changeRevisionCount = 0,
    lastSceneRevision: any,
    isSuspended = false,
    isResumePending = false,
    resumeStartedAtMs: any = null,
    suspendStartedAtMs: any = null

  const qualityPreset = () => groundReflectionQuality(settings.resolution),
    usesReflectionBlur = () => blur ?? qualityPreset().blur,
    isDetailEnabled = () =>
      !!detail &&
      (interactionQualityLevel >= 1 ||
        settings.resolution <= (detailMaxResolution ?? qualityPreset().detailMaxResolution))
  const resumeFadeDurationMs = 160
  let presentationGain = 1,
    throttleTimer: any = null,
    outsideFloorId: any = null,
    visibleFloorId: any = null,
    usageCounter = 0,
    insideEnabled = true,
    resumeRecordSet: any = null
  /** 运动期被预算推迟的记录：记录首次被推迟的时间，用于宽限后隐藏。 */
  const deferredSinceByRecord = new Map<any, number>()
  const recordsBySource = new Map(),
    floorChangeCountByFloorId = new Map(),
    persistenceByteBudget = 64 * 1024 * 1024
  let insideExpiryTimer: any = null,
    isPersistenceSettled = false,
    persistenceStartupRequested = false,
    propagationCount = 0,
    persistenceRetainedBytes = 0
  let heightByFloorId = new Map(),
    lightsByFloorId = new Map(),
    nodeEntries: any = [],
    cachedTreeRoot: any = null,
    cachedTreeFirstChild: any = null,
    cachedTreeRevision: any
  function rebuildNodeEntries(treeRoot: any, treeRevision: any) {
    if (
      getSceneRevision &&
      cachedTreeRoot === treeRoot &&
      cachedTreeFirstChild === treeRoot.children[0] &&
      cachedTreeRevision === treeRevision
    )
      return
    nodeEntries = []
    curtainByModelKey.clear()
    movedMotionObjects.clear()
    movedMotionBoundsByObject = new WeakMap()
    cachedTreeRoot = treeRoot
    cachedTreeFirstChild = treeRoot.children[0]
    cachedTreeRevision = treeRevision
    const collectNodeEntry = (treeNode: any, parentEntryIndex = -1) => {
      if (treeNode.userData.reflectionOverlay) return
      if (treeNode.userData.environmentModelType === 'curtain') {
        const curtainKey = JSON.stringify([treeNode.userData.environmentFloorId, treeNode.userData.environmentModelId])
        curtainByModelKey.set(curtainKey, curtainByModelKey.has(curtainKey) ? null : treeNode)
      }
      const selfIndex = nodeEntries.length,
        sceneEntry = {
          object: treeNode,
          parent: parentEntryIndex,
          end: 0,
          id: '',
        }
      nodeEntries.push(sceneEntry)
      for (const traversedChild of treeNode.children) collectNodeEntry(traversedChild, selfIndex)
      sceneEntry.end = nodeEntries.length
    }
    collectNodeEntry(treeRoot)
    stats.candidateBuilds = (stats.candidateBuilds || 0) + 1
  }
  function tryPrepareProgram(programRecord: any, compileCamera: any, poseStale = false) {
    if (!renderer.compile || !renderer.extensions?.has('KHR_parallel_shader_compile')) return true
    const glInstance = renderer.getContext()
    if (glInstance.isContextLost()) return false
    // 首次出画（或目标重建后尚未拿到有效贴图）直接捕获，不再等待分帧着色器预热。
    // 否则新开启地面反射时要等整批反射材质程序异步链接完才真正渲染第一条记录，
    // 叠加恢复期的捕获预算，体感就是「开启后倒影加载很久」。
    // 相机位姿帧同理：场景版本变化会让预热重新开始，若因此推迟捕获，
    // 旋转期间倒影会停在旧相机位姿（甩尾），所以位姿帧一律立即捕获。
    if (!programRecord.captureRevision || programRecord.capturedPose == null || poseStale) {
      programRecord.programWork = {
        context: glInstance,
        revision: lastSceneRevision,
        compiler: null,
        deadline: 0,
        done: true,
      }
      return true
    }
    let programWork = programRecord.programWork
    if (!programWork || programWork.context !== glInstance || programWork.revision !== lastSceneRevision) {
      programRecord.programWork = programWork = {
        context: glInstance,
        revision: lastSceneRevision,
        compiler: createBatchedShaderCompiler(renderer, scene, compileCamera, {
          visibleOnly: true,
          respectCameraLayers: false,
        }),
        // 旧贴图仍然可见，预热最多占用 0.7s：超时直接同步捕获，不能无限推迟倒影更新。
        deadline: performance.now() + 700,
        done: false,
      }
      stats.programPreparations = (stats.programPreparations || 0) + 1
    }
    if (programWork.done) return true
    try {
      const sliceDeadline = performance.now() + 4
      for (;;) {
        if (performance.now() >= programWork.deadline) break
        const stepResult = programWork.compiler.step()
        if (stepResult === 'completed' || stepResult === 'aborted' || stepResult === 'invalid') {
          programWork.compiler = null
          return (programWork.done = true)
        }
        if (stepResult === 'waiting') return false
        if (performance.now() >= sliceDeadline) return false
      }
    } catch {
      /* 准备失败不阻塞渲染：让首帧按需编译。 */
    }
    programWork.compiler = null
    return (programWork.done = true)
  }
  const objectIdByObject = new WeakMap()
  let objectIdSequence = 0
  function getObjectId(targetObject: any) {
    return targetObject
      ? (objectIdByObject.has(targetObject) || objectIdByObject.set(targetObject, ++objectIdSequence),
        objectIdByObject.get(targetObject))
      : 0
  }

  function geometrySignature(mesh: any) {
    const meshGeometry = mesh.geometry
    return [
      meshGeometry.uuid,
      getObjectId(meshGeometry.index),
      meshGeometry.index?.version,
      ...Object.entries(meshGeometry.attributes).flatMap(([attributeName, attribute]) => {
        const signatureAttribute = attribute as {
          version?: number
          data?: { version?: number }
          count?: number
        }
        return [
          attributeName,
          getObjectId(signatureAttribute),
          signatureAttribute.version,
          signatureAttribute.data?.version,
          signatureAttribute.count,
        ]
      }),
      meshGeometry.drawRange.start,
      meshGeometry.drawRange.count,
    ].join('|')
  }
  function isEligibleReceiver(candidateObject: any) {
    for (let walkedNode = candidateObject; walkedNode; walkedNode = walkedNode.parent)
      if (walkedNode.userData.courtyardSurface || walkedNode.userData.courtyardFoundation) return false
    return (
      candidateObject.userData.backgroundThemeHidden !== true ||
      candidateObject.userData.groundReflectionReceiver === true
    )
  }
  function cancelInsideExpiry() {
    clearTimeout(insideExpiryTimer)
    insideExpiryTimer = null
  }
  function disposeRecord(recordToDispose: any) {
    if (!recordToDispose || recordToDispose.dead) return
    recordToDispose.dead = true
    const disposedReceivers = recordToDispose.receivers?.length
      ? recordToDispose.receivers
      : [
          {
            source: recordToDispose.source,
            geometry: recordToDispose.geometry,
            overlay: recordToDispose.overlay,
          },
        ]
    for (const receiver of disposedReceivers) {
      try {
        receiver.geometry?.removeEventListener?.('dispose', recordToDispose.onSourceDispose)
      } catch {
        /* geometry 可能已销毁 */
      }
      receiver.overlay?.removeFromParent?.()
      receiver.overlay?.geometry?.dispose?.()
      // 同一条记录的多块铺面共用一份 overlay 材质：只释放一次。
      receiver.overlay !== recordToDispose.overlay && (receiver.overlay.material = null)
    }
    recordToDispose.pendingSnapshot?.release()
    recordToDispose.overlay?.removeFromParent?.()
    recordToDispose.overlay?.geometry?.dispose?.()
    ;(recordToDispose.material || recordToDispose.overlay?.material)?.dispose?.()
    recordToDispose.restoredTexture?.dispose?.()
    recordToDispose.map?.dispose?.()
    recordsBySource.delete(recordToDispose.source)
  }
  function trimRecordCache(forceExpireInside = false) {
    const activeRecordSet = new Set(activeRecords),
      reclaimCandidates = [...recordsBySource.values()]
        .filter((candidateRecord) => !activeRecordSet.has(candidateRecord))
        .sort((recordA, recordB) => recordB.used - recordA.used)
    let totalBytes = 0,
      keptCount = 0
    for (const candidate of reclaimCandidates) {
      const candidateBytes =
          candidate.map.width *
          candidate.map.height *
          (12 * (1 + candidate.map.samples) + (candidate.restoredTexture ? 8 : 0)),
        shouldExpireInside = forceExpireInside && !insideEnabled && candidate.kind === 'inside'
      if (
        shouldExpireInside ||
        candidate.dead ||
        keptCount >= maxInactiveRecords ||
        totalBytes + candidateBytes > inactiveBudget
      ) {
        shouldExpireInside && stats.expiredRecords++
        disposeRecord(candidate)
        continue
      }
      totalBytes += candidateBytes
      keptCount++
    }
    stats.cachedRecords = keptCount
    stats.cachedBytes = totalBytes
    !insideEnabled &&
    [...recordsBySource.values()].some(
      (cachedRecord) => !activeRecordSet.has(cachedRecord) && cachedRecord.kind === 'inside',
    )
      ? !isDisposed &&
        insideExpiryTimer === null &&
        Number.isFinite(insideIdleMs) &&
        (insideExpiryTimer = setTimeout(
          () => {
            ;(insideExpiryTimer = null), !isDisposed && !insideEnabled && trimRecordCache(true)
          },
          Math.max(0, insideIdleMs),
        ))
      : cancelInsideExpiry()
  }
  /**
   * 把一组灯序列化成签名串。
   *
   * 逐帧调用（反射更新每帧都会重算）。旧实现每盏灯 `map` 里再建一个 40 元素数组并
   * `join`，30 盏灯就是每帧 60+ 个临时数组。这里改成直接拼字符串，**产出与旧实现逐字符一致**
   * （字段顺序、`,` 分隔、灯之间 `;` 分隔都不变），只是不再分配中间数组。
   */
  function buildLightingSignature(lights: any) {
    let signature = ''
    for (const light of lights) {
      signature +=
        light.uuid +
        ',' +
        isVisibleWithin(light) +
        ',' +
        light.intensity +
        ',' +
        light.color?.r +
        ',' +
        light.color?.g +
        ',' +
        light.color?.b +
        ',' +
        light.distance +
        ',' +
        light.decay +
        ',' +
        light.angle +
        ',' +
        light.penumbra
      const lightMatrix = light.matrixWorld.elements
      for (let elementIndex = 0; elementIndex < 16; elementIndex++) signature += ',' + lightMatrix[elementIndex]
      const targetMatrix = light.target?.matrixWorld.elements
      if (targetMatrix)
        for (let elementIndex = 0; elementIndex < 16; elementIndex++) signature += ',' + targetMatrix[elementIndex]
      signature += ';'
    }
    return signature
  }
  // 跨灯集合的扁平数组：只在 `lightsByFloorId` 整体重建后才需要重算。
  let flattenedLightsSource = null as Map<string, any[]> | null
  let flattenedLights: any[] = []
  function allFloorLights() {
    if (flattenedLightsSource === lightsByFloorId) return flattenedLights
    flattenedLightsSource = lightsByFloorId
    const nextLights: any[] = []
    for (const floorLights of lightsByFloorId.values())
      for (const floorLight of floorLights) nextLights.push(floorLight)
    flattenedLights = nextLights
    return nextLights
  }
  /** 「该楼层没有灯」的共享空数组：`|| []` 每帧都会新建一个空数组，破坏引用比较。 */
  const EMPTY_LIGHTS: any[] = []
  /** 逐楼层灯签名表（每帧复用，clear + set）。 */
  const lightingSignatureByFloor = new Map<string, string>()
  function recordStateKey(stateRecord: any) {
    return (
      visibleFloorId ??
      (stateRecord.kind === 'outside' && outsideFloorId !== null
        ? outsideFloorId
        : resolveFloorId(stateRecord.source) || null)
    )
  }
  function recordLightingSignature(targetRecord: any, signatureByFloor: any) {
    const recordFloorId = recordStateKey(targetRecord)
    return [...heightByFloorId]
      .filter(
        ([entryFloorKey]) =>
          !floorLighting || recordFloorId === null || !entryFloorKey || entryFloorKey === recordFloorId,
      )
      .map(([lookupFloorKey]) => signatureByFloor.get(lookupFloorKey))
      .join('|')
  }
  const isOnVisibleFloor = (targetNode: any) => visibleFloorId === null || resolveFloorId(targetNode) === visibleFloorId
  function isOnOutsideFloor(outsideSource: any) {
    if (outsideFloorId === null) return true
    for (let outsideNode = outsideSource; outsideNode; outsideNode = outsideNode.parent) {
      const ancestorFloorId = outsideNode.userData?.floorId || outsideNode.userData?.regionFloorId
      if (ancestorFloorId) return ancestorFloorId === outsideFloorId
    }
    return false
  }
  const drawingBufferScratch = new three.Vector2(),
    resolveTargetSize = (resolutionPx: number) =>
      resolveReflectionTargetSize(renderer, resolutionPx, drawingBufferScratch),
    createPlainRenderTarget = (targetSize: ReflectionTargetSize) =>
      new three.WebGLRenderTarget(targetSize.width, targetSize.height, {
        type: three.HalfFloatType,
        depthBuffer: false,
        samples: 0,
      }),
    /** 与上游 `Ve(res, sharedCapture)` 对齐：共享捕获用无深度无 MSAA 目标；记录目标保留 2×MSAA，
     *  否则倒影里的栏杆 / 墙角 / 细线在关闭后置模糊时会呈现明显锯齿。高画质档（短边 > 256）额外
     *  开启 mipmap + 各向异性，避免掠射角闪烁。 */
    createRecordRenderTarget = (targetSize: ReflectionTargetSize, sharedCapture: boolean) => {
      const highDefinition = isHighDefinitionTarget(targetSize),
        maxSamples = renderer.capabilities?.maxSamples || 0,
        samples = resolveRecordTargetSamples(sharedCapture, maxSamples),
        target = new three.WebGLRenderTarget(targetSize.width, targetSize.height, {
          type: three.HalfFloatType,
          depthBuffer: !sharedCapture,
          samples,
          generateMipmaps: highDefinition,
          minFilter: highDefinition ? three.LinearMipmapLinearFilter : three.LinearFilter,
          magFilter: three.LinearFilter,
        }),
        maxAnisotropy = Math.max(1, Math.floor(renderer.capabilities?.getMaxAnisotropy?.() || 1))
      if (highDefinition) {
        target.texture.generateMipmaps = true
        target.texture.minFilter = three.LinearMipmapLinearFilter
        target.texture.magFilter = three.LinearFilter
        target.texture.anisotropy = Math.min(4, maxAnisotropy)
      }
      return target
    },
    reflectionResolve = createReflectionBlur(three, renderer),
    renderTargetWithScissor = (target: any, cropPixels: number[] | null) => {
      cropPixels && (target.scissor.set(...cropPixels), (target.scissorTest = true))
      try {
        renderer.setRenderTarget(target)
      } finally {
        cropPixels && ((target.scissorTest = false), target.scissor.set(0, 0, target.width, target.height))
      }
    }
  function disposeAllRecords() {
    cancelInsideExpiry()
    resumeRecordSet = null
    for (const storedRecord of [...recordsBySource.values()]) disposeRecord(storedRecord)
    activeRecords = []
    receiverMeshes = []
    stats.cachedRecords = stats.cachedBytes = 0
  }
  function rebuildRecords(sceneRevision: any) {
    const resolvedRoot = getRoot()
    if (!resolvedRoot) {
      disposeAllRecords()
      currentRoot = rootFirstChild = cachedTreeRoot = null
      nodeEntries = []
      return
    }
    rebuildNodeEntries(resolvedRoot, sceneRevision)
    ;(!getSceneRevision ||
      lastSceneRevision !== sceneRevision ||
      currentRoot !== resolvedRoot ||
      rootFirstChild !== resolvedRoot.children[0]) &&
      ((receiverMeshes = []),
      resolvedRoot.traverse((traversedReceiver: any) => {
        traversedReceiver.isMesh &&
          !traversedReceiver.userData.floorPlanGroundShadow &&
          traversedReceiver.userData.batchedWallContactShadowCount == null &&
          (traversedReceiver.userData.regionReceiverKind === 'floor' ||
            traversedReceiver.userData.exportRole === 'background') &&
          receiverMeshes.push(traversedReceiver)
      }))
    const receiverSignature = receiverMeshes
      .map((receiverEntry: any) => receiverEntry.uuid + ':' + (isEligibleReceiver(receiverEntry) ? 1 : 0))
      .join('|')
    if (
      lastSceneRevision === sceneRevision &&
      currentRoot === resolvedRoot &&
      rootFirstChild === resolvedRoot.children[0] &&
      receiverSignature === lastReceiverSignature &&
      activeRecords.every((knownRecord: any) =>
        knownRecord.receivers?.every(
          (receiver: any) => receiver.source.parent && !knownRecord.dead && isEligibleReceiver(receiver.source),
        ),
      )
    )
      return
    for (const staleRecord of activeRecords) {
      for (const staleReceiver of staleRecord.receivers || [{ overlay: staleRecord.overlay }]) {
        staleReceiver.overlay.visible = false
        staleReceiver.overlay.removeFromParent()
      }
    }
    activeRecords = []
    lastSceneRevision = sceneRevision
    currentRoot = resolvedRoot
    rootFirstChild = resolvedRoot.children[0]
    lastReceiverSignature = receiverSignature
    currentRoot.updateWorldMatrix(true, true)
    heightByFloorId = new Map()
    lightsByFloorId = new Map()
    const heightBox = new three.Box3()
    currentRoot.traverse((traversedNode: any) => {
      if (traversedNode.userData?.reflectionOverlay || traversedNode.userData?.environmentEffect) return
      const traversedFloorId = resolveFloorId(traversedNode)
      if (
        (traversedNode.isLight &&
          (lightsByFloorId.has(traversedFloorId) || lightsByFloorId.set(traversedFloorId, []),
          lightsByFloorId.get(traversedFloorId).push(traversedNode)),
        !traversedNode.isMesh || !traversedNode.geometry)
      )
        return
      traversedNode.geometry.boundingBox || traversedNode.geometry.computeBoundingBox()
      traversedNode.isInstancedMesh && traversedNode.computeBoundingBox()
      const localBounds = traversedNode.isInstancedMesh
          ? traversedNode.boundingBox
          : traversedNode.geometry.boundingBox,
        topWorldY =
          traversedNode.isSkinnedMesh || traversedNode.morphTargetInfluences?.length
            ? Infinity
            : localBounds
              ? heightBox.copy(localBounds).applyMatrix4(traversedNode.matrixWorld).max.y
              : Infinity
      heightByFloorId.set(traversedFloorId, Math.max(heightByFloorId.get(traversedFloorId) ?? -Infinity, topWorldY))
    })
    // 同层同姿态的铺面盖板（`floorFinishKind`）合并成一条记录：共享一次捕获与材质，
    // 高差台面（trialLevel）的裁剪共享捕获依赖这个分组（对齐上游）。
    const receiverGroups = new Map<any, { sources: any[]; kind: string }>()
    for (const sourceMesh of receiverMeshes) {
      if (!isEligibleReceiver(sourceMesh)) continue
      const receiverKind = sourceMesh.userData.exportRole === 'background' ? 'outside' : 'inside'
      if (
        isFloorTransitionLeaving(sourceMesh) ||
        !isOnVisibleFloor(sourceMesh) ||
        (settings.mode !== 'all' && receiverKind !== settings.mode) ||
        (receiverKind === 'inside' && !insideEnabled) ||
        (receiverKind === 'outside' && !isOnOutsideFloor(sourceMesh))
      )
        continue
      const receiverGroupKey =
        receiverKind === 'inside' && sourceMesh.userData.floorFinishKind != null
          ? [
              sourceMesh.parent?.uuid,
              resolveFloorId(sourceMesh),
              sourceMesh.position.y,
              ...sourceMesh.quaternion.toArray(),
              ...sourceMesh.scale.toArray(),
            ].join('|')
          : sourceMesh
      receiverGroups.has(receiverGroupKey) || receiverGroups.set(receiverGroupKey, { sources: [], kind: receiverKind })
      receiverGroups.get(receiverGroupKey)!.sources.push(sourceMesh)
    }
    for (const { sources, kind: receiverKind } of receiverGroups.values()) {
      const sourceMesh = sources[0],
        sourceBounds = new three.Box3().setFromObject(sourceMesh),
        sourceHeight = sourceBounds.max.y,
        sourceKey = sources.map((groupSource: any) => geometrySignature(groupSource)).join(';')
      let record = recordsBySource.get(sourceMesh)
      if (
        (record &&
          (record.dead ||
            record.key !== sourceKey ||
            record.geometry !== sourceMesh.geometry ||
            record.receivers?.length !== sources.length ||
            record.receivers?.some(
              (receiver: any, receiverIndex: number) => receiver.source !== sources[receiverIndex],
            )) &&
          (disposeRecord(record), (record = null)),
        record)
      ) {
        const reflectionUniform = record.overlay?.material?.uniforms?.reflection
        if (reflectionUniform && record.map?.texture && reflectionUniform.value !== record.map.texture) {
          reflectionUniform.value = record.map.texture
        }
        record.height = sourceHeight
        record.used = ++usageCounter
        record.hasCapture = false
        for (const receiver of record.receivers) {
          receiver.overlay.position.copy(receiver.source.position)
          receiver.overlay.quaternion.copy(receiver.source.quaternion)
          receiver.overlay.scale.copy(receiver.source.scale)
          receiver.source.parent?.add(receiver.overlay)
        }
        activeRecords.push(record)
        stats.reuses++
        continue
      }
      const targetSize = resolveTargetSize(settings.resolution),
        sharedCapture = usesReflectionBlur() && !!sourceMesh.userData.trialLevel,
        reflectionTarget = createRecordRenderTarget(targetSize, sharedCapture),
        reflectionMatrix = new three.Matrix4(),
        reflectionMaterial = createReflectionOverlayMaterial(three, {
          texture: reflectionTarget.texture,
          matrix: reflectionMatrix,
          strength: settings.strength,
          size: reflectionTarget,
        }),
        receiverOverlays = sources.map(
          (groupSource: any) => new three.Mesh(groupSource.geometry.clone(), reflectionMaterial),
        ),
        receivers = sources.map((groupSource: any, receiverIndex: number) => {
          const overlayMesh = receiverOverlays[receiverIndex]
          return (
            overlayMesh.position.copy(groupSource.position),
            overlayMesh.quaternion.copy(groupSource.quaternion),
            overlayMesh.scale.copy(groupSource.scale),
            (overlayMesh.renderOrder = 1),
            (overlayMesh.userData.environmentEffect = true),
            (overlayMesh.userData.reflectionOverlay = true),
            (overlayMesh.userData.externalModelSharedGeometry =
              overlayMesh.userData.externalModelSharedMaterial =
              overlayMesh.userData.externalModelSharedTextures =
                true),
            {
              source: groupSource,
              geometry: groupSource.geometry,
              overlay: overlayMesh,
              eligible: false,
            }
          )
        })
      record = {
        source: sourceMesh,
        receivers: receivers,
        geometry: sourceMesh.geometry,
        kind: receiverKind,
        height: sourceHeight,
        overlay: receiverOverlays[0],
        material: reflectionMaterial,
        map: reflectionTarget,
        matrix: reflectionMatrix,
        key: sourceKey,
        used: ++usageCounter,
        state: '',
        dead: false,
        hasCapture: false,
        sharedCapture: sharedCapture,
        nativeCapture: !floorLighting,
        clipFrustum: null,
        motionDirty: false,
        offscreenPose: null,
      }
      record.onSourceDispose = () => {
        // 源几何被销毁时立刻释放整条记录，避免贴图/克隆几何悬空。
        disposeRecord(record)
      }
      for (const receiver of receivers) receiver.geometry.addEventListener('dispose', record.onSourceDispose)
      recordsBySource.set(sourceMesh, record)
      stats.allocations++
      receivers.forEach((receiver: any) => receiver.source.parent?.add(receiver.overlay))
      activeRecords.push(record)
    }
    activeRecords.length && (isDetailEnabled() && detail.prepare(currentRoot), passes?.prepare(currentRoot))
    trimRecordCache()
    shouldRefresh = true
  }
  function shouldShowRecord(recordToCheck: any) {
    return (
      isOnVisibleFloor(recordToCheck.source) &&
      (settings.mode === 'all' || settings.mode === recordToCheck.kind) &&
      (recordToCheck.kind !== 'inside' || insideEnabled) &&
      (recordToCheck.kind !== 'outside' || isOnOutsideFloor(recordToCheck.source))
    )
  }
  function configure(nextSettings: any) {
    const normalizedSettings = normalizeGroundReflection(nextSettings)
    if (
      normalizedSettings.mode === settings.mode &&
      normalizedSettings.resolution === settings.resolution &&
      normalizedSettings.strength === settings.strength
    )
      return false
    const hasResolutionChanged = settings.resolution !== normalizedSettings.resolution,
      hasModeChanged = settings.mode !== normalizedSettings.mode
    // 分辨率变化不销毁记录：render() 里按目标尺寸原地 setSize，重捕完成前沿用旧纹理，
    // 否则运动起止（256 ↔ 512）每次都会整批重建渲染目标并让倒影消失一拍。
    return (
      Object.assign(settings, normalizedSettings),
      (normalizedSettings.mode === 'off' || normalizedSettings.strength === 0) &&
        (disposeAllRecords(), (rootFirstChild = null)),
      hasModeChanged && (rootFirstChild = null),
      (shouldRefresh ||= hasResolutionChanged || hasModeChanged),
      requestFrame(),
      true
    )
  }
  function updateReflectionCamera(sourceCamera: any, mirrorPlane: any, textureMatrix: any) {
    let reflectionCamera = reflectionCameraBySource.get(sourceCamera)
    reflectionCamera ||
      ((reflectionCamera = sourceCamera.clone(false)), reflectionCameraBySource.set(sourceCamera, reflectionCamera))
    reflectionCamera.layers.mask = sourceCamera.layers.mask
    for (const cameraProperty of [
      'near',
      'far',
      'zoom',
      'fov',
      'aspect',
      'focus',
      'filmGauge',
      'filmOffset',
      'left',
      'right',
      'top',
      'bottom',
      'coordinateSystem',
    ])
      cameraProperty in sourceCamera && (reflectionCamera[cameraProperty] = sourceCamera[cameraProperty])
    const cameraWorldPosition = scratchWorldPosition.setFromMatrixPosition(sourceCamera.matrixWorld),
      cameraForward = scratchWorldNormal.setFromMatrixColumn(sourceCamera.matrixWorld, 2).negate().normalize()
    cameraWorldPosition.addScaledVector(mirrorPlane.normal, -2 * mirrorPlane.distanceToPoint(cameraWorldPosition))
    cameraForward.reflect(mirrorPlane.normal)
    reflectionCamera.position.copy(cameraWorldPosition)
    reflectionCamera.up.setFromMatrixColumn(sourceCamera.matrixWorld, 1).normalize().reflect(mirrorPlane.normal)
    reflectionCamera.lookAt(scratchLookTarget.copy(cameraWorldPosition).add(cameraForward))
    reflectionCamera.updateMatrixWorld(true)
    reflectionCamera.projectionMatrix.copy(sourceCamera.projectionMatrix)
    reflectionCamera.projectionMatrix.elements[8] *= -1
    reflectionCamera.projectionMatrix.elements[12] *= -1
    textureMatrix
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(reflectionCamera.projectionMatrix)
      .multiply(reflectionCamera.matrixWorldInverse)
    const planeInCameraSpace = scratchPlane.copy(mirrorPlane).applyMatrix4(reflectionCamera.matrixWorldInverse),
      clipPlaneVector = scratchPlaneVector.set(
        planeInCameraSpace.normal.x,
        planeInCameraSpace.normal.y,
        planeInCameraSpace.normal.z,
        planeInCameraSpace.constant,
      ),
      projectionElements = reflectionCamera.projectionMatrix.elements,
      signVector = scratchSignVector
        .set(Math.sign(clipPlaneVector.x), Math.sign(clipPlaneVector.y), 1, 1)
        .applyMatrix4(scratchProjectionMatrix.copy(reflectionCamera.projectionMatrix).invert())
    return (
      clipPlaneVector.multiplyScalar(2 / clipPlaneVector.dot(signVector)),
      (projectionElements[2] = clipPlaneVector.x - projectionElements[3]),
      (projectionElements[6] = clipPlaneVector.y - projectionElements[7]),
      (projectionElements[10] = clipPlaneVector.z - projectionElements[11]),
      (projectionElements[14] = clipPlaneVector.w - projectionElements[15]),
      reflectionCamera.projectionMatrixInverse.copy(reflectionCamera.projectionMatrix).invert(),
      reflectionCamera
    )
  }
  function buildPersistenceKey(persistenceRecord: any, persistenceCamera: any) {
    if (!reflectionSignature) return null
    try {
      const receiverGeometrySignature =
          persistenceRecord.source.userData.floorFinishKind == null
            ? []
            : [
                (persistenceRecord.receivers || [])
                  .filter((receiver: any) => receiver.eligible)
                  .map((receiver: any) => [
                    receiver.source.geometry.boundingBox?.min.toArray(),
                    receiver.source.geometry.boundingBox?.max.toArray(),
                    receiver.source.matrixWorld.toArray(),
                  ]),
              ],
        persistenceSignature = reflectionSignature({
          scene: scene,
          renderer: renderer,
          camera: persistenceCamera,
          state: getPersistentState(recordStateKey(persistenceRecord)),
          insideOnly: persistenceRecord.kind === 'inside',
          scope: recordStateKey(persistenceRecord),
          materialState: getPersistentMaterialState,
          captureGeometry: (captureSource: any) => detail?.get(captureSource) || captureSource.geometry,
          settings: [
            settings,
            passes?.options,
            passes ? [passes.stats.batches, passes.stats.bytes, passes.stats.pending] : null,
            floorLighting,
            blur,
            fadeHeight,
            cull,
            visibleFloorId,
            outsideFloorId,
            persistenceRecord.kind,
            persistenceRecord.source.matrixWorld.toArray(),
            [...persistenceRecord.plane.normal.toArray(), persistenceRecord.plane.constant],
            getFloorCamera(persistenceCamera, persistenceRecord.source).matrixWorld.toArray(),
            getFloorCamera(persistenceCamera, persistenceRecord.source).projectionMatrix.toArray(),
            ...receiverGeometrySignature,
          ],
        })
      return persistenceSignature && persistenceSignature.length <= 1024 * 1024 ? persistenceSignature : null
    } catch {
      return null
    }
  }
  const reflectionQueueKey = (queueRecord: any) =>
    resolveFloorId(queueRecord.source) + ':' + queueRecord.kind + ':' + activeRecords.indexOf(queueRecord)
  function enqueuePersistenceCapture(persistenceRecord: any, persistenceKey: any) {
    if (
      !persistenceKey ||
      !persistentCache ||
      persistenceRecord.restoredTexture ||
      !renderer.readRenderTargetPixelsAsync
    )
      return
    const persistenceTarget = persistenceRecord.map,
      persistenceMatrix = persistenceRecord.matrix.clone(),
      persistenceBytes = persistenceTarget.width * persistenceTarget.height * 12 * (1 + persistenceTarget.samples)
    if (persistenceRetainedBytes + persistenceBytes > persistenceByteBudget) return
    persistenceRetainedBytes += persistenceBytes
    stats.persistenceRetainedBytes = persistenceRetainedBytes
    stats.persistencePeakBytes = Math.max(stats.persistencePeakBytes || 0, persistenceRetainedBytes)
    const snapshotHandle = {
      map: persistenceTarget,
      released: false,
      release() {
        snapshotHandle.released ||
          ((snapshotHandle.released = true),
          (persistenceRetainedBytes -= persistenceBytes),
          (stats.persistenceRetainedBytes = persistenceRetainedBytes),
          persistenceTarget !== persistenceRecord.map && persistenceTarget.dispose(),
          persistenceRecord.pendingSnapshot === snapshotHandle && (persistenceRecord.pendingSnapshot = null))
      },
    }
    persistenceRecord.pendingSnapshot = snapshotHandle
    const isPersistenceValid = () =>
      !isDisposed &&
      !persistenceRecord.dead &&
      !snapshotHandle.released &&
      (typeof document === 'undefined' || !document.hidden)
    persistentCache.enqueue(
      reflectionQueueKey(persistenceRecord),
      persistenceKey,
      () =>
        captureReflectionSnapshot(
          three,
          renderer,
          {
            map: persistenceTarget,
            matrix: persistenceMatrix,
          },
          isPersistenceValid,
        ),
      isPersistenceValid,
      snapshotHandle.release,
    )
  }
  function canUseIncrementalMotion(floorIds: any, movedObjectSet: Set<any> | null): boolean {
    if (
      !movedObjectSet?.size ||
      !Array.isArray(floorIds) ||
      !floorIds.length ||
      !floorLighting ||
      !cull ||
      shouldRefresh ||
      isSuspended ||
      !isPersistenceSettled ||
      resumeRecordSet ||
      activeRecords.length < 2 ||
      !activeRecords.every(
        (motionRecord: any) =>
          motionRecord.sharedCapture &&
          !motionRecord.nativeCapture &&
          motionRecord.clipFrustum &&
          (motionRecord.hasCapture || motionRecord.offscreenPose === lastCameraSignature),
      )
    )
      return false
    for (const movedObject of movedObjectSet)
      if (!movedObject?.isObject3D || !movedObject.parent || !floorIds.includes(resolveFloorId(movedObject)))
        return false
    for (const movedObject of movedObjectSet) movedMotionObjects.add(movedObject)
    return true
  }
  /** 模型移动后的共享捕获增量脏区：只重捕与移动包围盒相交（或首次追踪）的裁剪视锥。 */
  function processMovedMotion(currentPose: number) {
    let allBoxesTracked = true
    for (const movedObject of movedMotionObjects) {
      let attachedAncestor = movedObject
      while (attachedAncestor && attachedAncestor !== currentRoot) attachedAncestor = attachedAncestor.parent
      if (!attachedAncestor) {
        movedMotionBoundsByObject.delete(movedObject)
        allBoxesTracked = false
        continue
      }
      movedObject.updateWorldMatrix(true, true)
      scratchMovedBounds.setFromObject(movedObject, movedObject.userData.environmentModelType === 'curtain')
      if (
        scratchMovedBounds.isEmpty() ||
        !Number.isFinite(scratchMovedBounds.min.lengthSq() + scratchMovedBounds.max.lengthSq())
      ) {
        movedMotionBoundsByObject.delete(movedObject)
        allBoxesTracked = false
        continue
      }
      const previousBounds = movedMotionBoundsByObject.get(movedObject)
      if (!previousBounds) {
        movedMotionBoundsByObject.set(movedObject, scratchMovedBounds.clone().expandByScalar(2e-3))
        allBoxesTracked = false
      } else {
        scratchMovedBounds.expandByScalar(2e-3)
        for (const activeRecord of activeRecords) {
          if (activeRecord.offscreenPose === currentPose || activeRecord.motionDirty) continue
          const clipFrustum = activeRecord.clipFrustum
          ;(!clipFrustum ||
            clipFrustum.intersectsBox(previousBounds) ||
            clipFrustum.intersectsBox(scratchMovedBounds)) &&
            (activeRecord.motionDirty = true)
        }
        previousBounds.copy(scratchMovedBounds)
      }
    }
    movedMotionObjects.clear()
    for (const activeRecord of activeRecords)
      activeRecord.offscreenPose !== currentPose &&
        (allBoxesTracked
          ? activeRecord.motionDirty || (stats.motionReuses = (stats.motionReuses || 0) + 1)
          : (activeRecord.motionDirty = true))
  }

  function render(camera: any, { worldMatricesCurrent: worldMatricesCurrent = false } = {}) {
    if (isDisposed || stats.inCapture || !camera) return
    if (isSuspended) {
      if (suspendStartedAtMs === null) return
      const fadeOutProgress = Math.min(1, Math.max(0, (performance.now() - suspendStartedAtMs) / 240))
      for (const fadingRecord of activeRecords) {
        let isUnderRoot = false
        for (let ancestorNode = fadingRecord.source; ancestorNode; ancestorNode = ancestorNode.parent)
          if (ancestorNode === getRoot()) {
            isUnderRoot = true
            break
          }
        const fadingReceivers = fadingRecord.receivers || [
          { source: fadingRecord.source, overlay: fadingRecord.overlay, fadeOutVisible: true },
        ]
        if (
          fadeOutProgress === 1 ||
          !isUnderRoot ||
          fadingRecord.dead ||
          !fadingRecord.hasCapture ||
          !fadingRecord.fadeOutStrength
        ) {
          fadingReceivers.forEach((fadingReceiver: any) => {
            fadingReceiver.overlay.visible = false
            fadingReceiver.overlay.removeFromParent()
          })
          continue
        }
        fadingRecord.source.updateWorldMatrix(true, false)
        fadingRecord.matrix
          .copy(fadingRecord.fadeOutMatrix)
          .multiply(fadingRecord.fadeOutFrame)
          .multiply(new three.Matrix4().copy(fadingRecord.source.matrixWorld).invert())
        fadingRecord.overlay.material.uniforms.strength.value = fadingRecord.fadeOutStrength * (1 - fadeOutProgress)
        for (const fadingReceiver of fadingReceivers) {
          if (fadingReceiver.fadeOutVisible === false) {
            fadingReceiver.overlay.visible = false
            continue
          }
          fadingReceiver.overlay.position.copy(fadingReceiver.source.position)
          fadingReceiver.overlay.quaternion.copy(fadingReceiver.source.quaternion)
          fadingReceiver.overlay.scale.copy(fadingReceiver.source.scale)
          fadingReceiver.overlay.parent !== fadingReceiver.source.parent &&
            fadingReceiver.source.parent.add(fadingReceiver.overlay)
          fadingReceiver.overlay.updateWorldMatrix(true, false)
          fadingReceiver.overlay.visible = isVisibleWithin(
            fadingRecord.kind === 'outside' ? fadingReceiver.source.parent : fadingReceiver.source,
          )
        }
      }
      fadeOutProgress < 1 ? requestFrame() : (suspendStartedAtMs = null)
      return
    }
    if (
      settings.mode === 'off' ||
      settings.strength === 0 ||
      (worldMatricesCurrent ||
        (scene.matrixWorldAutoUpdate && scene.updateMatrixWorld(), camera.updateWorldMatrix(true, false)),
      rebuildRecords(getSceneRevision?.()),
      !currentRoot)
    )
      return
    if (!activeRecords.length) {
      shouldRefresh = hasFollowUp = false
      isResumePending = false
      resumeRecordSet = null
      resumeStartedAtMs = null
      clearTimeout(throttleTimer)
      throttleTimer = null
      return
    }
    const resumeProgress = isResumePending
      ? 0
      : resumeStartedAtMs === null
        ? 1
        : Math.min(1, (performance.now() - resumeStartedAtMs) / resumeFadeDurationMs)
    resumeProgress < 1 ? requestFrame() : (resumeStartedAtMs = null)
    receiverViewTest.update(camera)
    for (const activeRecord of activeRecords) {
      if (!activeRecord.sourceFrame?.equals(activeRecord.source.matrixWorld)) {
        activeRecord.sourceFrame = (activeRecord.sourceFrame || new three.Matrix4()).copy(
          activeRecord.source.matrixWorld,
        )
        activeRecord.source.geometry.boundingBox || activeRecord.source.geometry.computeBoundingBox()
        const geometryBounds = activeRecord.source.geometry.boundingBox,
          geometrySize = geometryBounds.getSize(new three.Vector3()),
          thinAxis =
            geometrySize.x <= geometrySize.y && geometrySize.x <= geometrySize.z
              ? 'x'
              : geometrySize.y <= geometrySize.z
                ? 'y'
                : 'z',
          planeNormal = new three.Vector3()
        planeNormal[thinAxis] = 1
        planeNormal.applyMatrix3(new three.Matrix3().getNormalMatrix(activeRecord.sourceFrame)).normalize()
        const planeCenter = geometryBounds.getCenter(new three.Vector3())
        planeCenter[thinAxis] = planeNormal.y < 0 ? geometryBounds.min[thinAxis] : geometryBounds.max[thinAxis]
        planeNormal.y < 0 && planeNormal.negate()
        activeRecord.plane = (activeRecord.plane || new three.Plane()).setFromNormalAndCoplanarPoint(
          planeNormal,
          planeCenter.applyMatrix4(activeRecord.sourceFrame),
        )
        activeRecord.height = new three.Box3().copy(geometryBounds).applyMatrix4(activeRecord.sourceFrame).max.y
        shouldRefresh = true
      }
      const planeCaptureAllowed =
          shouldShowRecord(activeRecord) &&
          activeRecord.plane.distanceToPoint(getFloorCamera(camera, activeRecord.source).position) > 0,
        recordReceivers = activeRecord.receivers || [
          { source: activeRecord.source, overlay: activeRecord.overlay, eligible: false },
        ]
      let recordEligible = false
      for (const receiver of recordReceivers) {
        const receiverEligible =
          planeCaptureAllowed &&
          !isFloorTransitionLeaving(receiver.source) &&
          isVisibleWithin(activeRecord.kind === 'outside' ? receiver.source.parent : receiver.source)
        receiverEligible && !receiver.eligible && (shouldRefresh = true)
        receiver.eligible = receiverEligible
        receiver.overlay.visible = receiverEligible && activeRecord.hasCapture
        recordEligible ||= receiverEligible
      }
      activeRecord.eligible = recordEligible
      activeRecord.onScreen = receiverViewTest.includes(activeRecord)
      activeRecord.coverage = activeRecord.onScreen ? receiverViewTest.coverage(activeRecord) : 0
      activeRecord.presentationBaseStrength = settings.strength * resumeProgress
      activeRecord.overlay.material.uniforms.strength.value = activeRecord.presentationBaseStrength * presentationGain
      // 交互降档期关闭 5 点锐化采样（地面覆盖面积大、多 4 次各向异性采样开销明显），
      // 松手恢复后按实际贴图尺寸还原，静置清晰度不受影响。
      syncRecordOverlaySampling(activeRecord, interactionQualityLevel === 0)
    }
    if (!activeRecords.length) return
    const frameStartMs = performance.now(),
      cameraSignature = cameraPose.observe(camera.matrixWorld, camera.projectionMatrix),
      hasCameraChanged = cameraSignature !== lastCameraSignature,
      currentTargetSize = resolveTargetSize(settings.resolution)
    onTargetSize(currentTargetSize.width, currentTargetSize.height)
    stats.targetWidth = currentTargetSize.width
    stats.targetHeight = currentTargetSize.height
    // 检查清晰度档位变化（256 ↔ 512/768/1024）时的目标配置（MSAA/mipmap/各向异性）是否需要重建；
    // 配置变更无法靠 setSize 生效，这里重建并让记录在下一轮按新目标重捕。
    for (const configRecord of activeRecords) {
      if (recordTargetConfigMatches(configRecord.map, currentTargetSize, !!configRecord.sharedCapture)) continue
      const previousTarget = configRecord.map
      configRecord.map = createRecordRenderTarget(currentTargetSize, !!configRecord.sharedCapture)
      configRecord.pendingSnapshot?.release?.()
      configRecord.pendingSnapshot = null
      configRecord.restoredTexture?.dispose?.()
      configRecord.restoredTexture = null
      configRecord.overlay.material.uniforms.reflection.value = configRecord.map.texture
      previousTarget?.dispose?.()
      configRecord.hasCapture = false
      configRecord.capturedPose = null
      deferredSinceByRecord.delete(configRecord)
      shouldRefresh = true
    }
    // 只标脏、不在这里 setSize：setSize 会释放 GL 纹理，受每帧预算推迟的记录会空白一拍；
    // 真正的 setSize 推迟到该记录被捕获的那一刻。
    hasStaleOnScreenTarget(activeRecords, currentTargetSize) && (shouldRefresh = true)
    const lightingSignature =
        getStateKey() +
        '|' +
        changeRevisionCount +
        '|' +
        buildLightingSignature(lightsByFloorId.get('') || EMPTY_LIGHTS) +
        '|' +
        (floorLighting ? '' : buildLightingSignature(allFloorLights())),
      stateChanged = shouldRefresh || hasCameraChanged || lightingSignature !== lastLightingSignature
    lightingSignatureByFloor.clear()
    for (const perFloorKey of heightByFloorId.keys())
      lightingSignatureByFloor.set(
        perFloorKey,
        perFloorKey +
          ':' +
          (floorChangeCountByFloorId.get(perFloorKey) || 0) +
          ':' +
          (floorLighting ? buildLightingSignature(lightsByFloorId.get(perFloorKey) || EMPTY_LIGHTS) : ''),
      )
    const stateKeyByRecord = new Map()
    // 屏幕外的记录不进本轮捕获：capturedPose 保持旧值，回到视野时按位姿不一致补捕。
    // 整批失效时把 state 清空：被预算推迟的记录靠 state 不一致留在脏集里，捕获后才回写，
    // 轮转一圈就收敛；否则只能把「还要续帧」当成「状态变了」，每帧整批重标脏、永不静置。
    for (const offscreenRecord of activeRecords)
      offscreenRecord.eligible && !offscreenRecord.onScreen && (offscreenRecord.offscreenPose = cameraSignature)
    movedMotionObjects.size && processMovedMotion(cameraSignature)
    let dirtyRecords = activeRecords.filter((eligibleRecord: any) => {
      if (!eligibleRecord.eligible || !eligibleRecord.onScreen) return false
      const stateKey = recordLightingSignature(eligibleRecord, lightingSignatureByFloor)
      stateChanged && (eligibleRecord.state = null)
      return (
        stateKeyByRecord.set(eligibleRecord, stateKey),
        eligibleRecord.state !== stateKey ||
          (eligibleRecord.hasCapture && eligibleRecord.capturedPose !== cameraSignature) ||
          eligibleRecord.motionDirty
      )
    })
    if (resumeRecordSet) {
      const pendingResumeRecords = dirtyRecords.filter((deferredRecord: any) => !resumeRecordSet.has(deferredRecord)),
        // 相机位姿变化或记录位姿过期时不能按条限流：未轮到的记录会继续展示旧位姿贴图，
        // 旋转时就是「甩尾」。此时直接结束恢复期的错峰状态，本帧整批重捕。
        hasPoseStaleRecord =
          hasCameraChanged ||
          dirtyRecords.some(
            (resumePoseRecord: any) =>
              !resumePoseRecord.hasCapture || resumePoseRecord.capturedPose !== cameraSignature,
          )
      if (hasPoseStaleRecord) {
        resumeRecordSet = null
      } else if (!pendingResumeRecords.length) {
        resumeRecordSet = null
      } else {
        // 恢复后首次出画的记录不再按每帧条数限流：多楼层 / 室内外记录本帧一起捕获，
        // 避免倒影要等好几帧才逐条出现；已捕获过的记录仍按 maxResumeCapturesPerFrame 错峰重捕。
        const firstCaptureRecords = pendingResumeRecords.filter((firstRecord: any) => !firstRecord.captureRevision)
        dirtyRecords = firstCaptureRecords.length
          ? firstCaptureRecords
          : pendingResumeRecords.slice(0, Math.max(1, maxResumeCapturesPerFrame))
        if (!dirtyRecords.length) {
          hasFollowUp = false
          return
        }
      }
    }
    /** 本轮因每帧预算被推迟的记录数：>0 时必须在收尾处继续 requestFrame。 */
    let budgetDeferredCount = 0
    const candidateDirtyRecords = dirtyRecords
    // 相机位姿变化 / 记录位姿过期 / 首次捕获必须整批重捕：沿用旧贴图会产生旋转「甩尾」。
    // 只有相机位姿没变、仅状态或灯光变脏的帧才按覆盖面积 / 上帧耗时走预算轮转，
    // 被推迟记录靠 deferredCount 逐渐升高优先级，且贴图位姿始终与当前相机一致。
    const requiresPoseCapture = dirtyRecords.some(
      (poseStaleRecord: any) => !poseStaleRecord.hasCapture || poseStaleRecord.capturedPose !== cameraSignature,
    )
    const captureSelection = selectFrameCaptures(dirtyRecords, {
      budget: resolveCaptureBudget(),
      forceAll: hasCameraChanged || requiresPoseCapture,
    })
    budgetDeferredCount = captureSelection.deferred
    dirtyRecords = captureSelection.records
    const selectedCaptureSet = new Set<any>(dirtyRecords)
    for (const candidateRecord of candidateDirtyRecords)
      selectedCaptureSet.has(candidateRecord)
        ? (candidateRecord.deferredCount = 0)
        : (candidateRecord.deferredCount = (candidateRecord.deferredCount || 0) + 1)
    // 只有「仅动态物体变脏」（灯光/状态签名没变）的闲时更新才受 12fps 节流；显式状态、灯光或场景变化
    // 必须立即重捕，不能被节流拖到最多 83ms 后才响应。
    if (!stateChanged && !hasFollowUp && frameStartMs - lastRenderTimeMs < 1000 / settings.fps) {
      throttleTimer === null &&
        (throttleTimer = setTimeout(
          () => {
            throttleTimer = null
            requestFrame()
          },
          1000 / settings.fps - (frameStartMs - lastRenderTimeMs),
        ))
      return
    }
    // 交互降档也不能跳过位姿帧：反射倒影必须与当前相机帧同步更新，
    // 隔帧重捕会让倒影晚一帧（旋转时表现为「甩尾」）。降档只降低非位姿脏帧的捕获预算/S采样开销。
    // Q06：差分记录本轮实际改动的 renderer/scene 字段，避免每帧全量 save/restore
    // viewport/scissor（捕获路径并不改它们）与未触碰的布尔位。
    const rendererDiff = captureReflectionRendererDiff(renderer, scene, _reflectionClearColor),
      visibilityRestores: any = [],
      materialRestores: any = [],
      geometryRestores: any = [],
      wallMeshes: any = [],
      floorNodeEntries: any = [],
      allInside = dirtyRecords.every((allInsideRecord: any) => allInsideRecord.kind === 'inside')
    const persistenceKeyByRecord = new Map()
    if (persistentCache && !isPersistenceSettled && canSettle() && (persistentCache.available?.() ?? true)) {
      for (const persistenceRecord of dirtyRecords)
        if (!persistenceRecord.persistenceCaptured) {
          const persistenceStamp = buildReflectionPersistenceStamp([
            cameraPose.key(),
            lightingSignature,
            stateKeyByRecord.get(persistenceRecord),
            propagationCount,
            detail?.stats.prepared,
            passes?.stats.bytes,
            passes?.stats.pending,
            settings,
          ])
          if (persistenceStamp !== persistenceRecord.persistenceStamp) {
            const persistenceKeyStartMs = performance.now()
            persistenceRecord.persistenceKey = buildPersistenceKey(persistenceRecord, camera)
            persistenceRecord.persistenceStamp = persistenceStamp
            stats.persistenceKeyMs = (stats.persistenceKeyMs || 0) + performance.now() - persistenceKeyStartMs
          }
          persistenceKeyByRecord.set(persistenceRecord, persistenceRecord.persistenceKey)
        }
    }
    let isCaptureDeferred = false,
      hasCaptured = false,
      frameCaptureCount = 0
    culling.reset()
    const captureStartMs = performance.now()
    stats.inCapture = true
    stats.lastDrawCalls = stats.lastTriangles = 0
    stats.windowPixels = stats.windowImages = 0
    try {
      const materialCache = new Map(),
        prepareNode = (candidateNode: any, nodeId: any, ancestorId: any) => {
          if (!candidateNode.visible) return false
          if (
            (candidateNode !== currentRoot && visibleFloorId !== null && nodeId && nodeId !== visibleFloorId) ||
            candidateNode.userData.floorTransitionLeaving ||
            candidateNode.name === 'interaction3d-curtain-shadow-refresh' ||
            candidateNode.userData.reflectionOverlay ||
            ['background', 'grid', 'outline'].includes(candidateNode.userData.exportRole) ||
            candidateNode.userData.regionReceiverKind === 'floor' ||
            candidateNode.userData.environmentEffect ||
            candidateNode.userData.presenceId != null ||
            (allInside && candidateNode.userData.reflectionRole === 'wall')
          )
            return (
              visibilityRestores.push([candidateNode, candidateNode.visible]), (candidateNode.visible = false), false
            )
          candidateNode !== currentRoot &&
            nodeId &&
            nodeId !== ancestorId &&
            floorNodeEntries.push({
              object: candidateNode,
              id: nodeId,
            })
          candidateNode.userData.reflectionRole === 'wall' && wallMeshes.push(candidateNode)
          cull && culling.add(candidateNode, !floorLighting, nodeId)
          const detailGeometry = isDetailEnabled() ? detail.get(candidateNode) : null
          if (
            (detailGeometry &&
              (geometryRestores.push([candidateNode, candidateNode.geometry]),
              (candidateNode.geometry = detailGeometry)),
            candidateNode.isMesh && candidateNode.material)
          ) {
            const originalMaterial = candidateNode.material,
              materialForRender = resolveFadeMaterials(originalMaterial, materialCache)
            materialForRender !== originalMaterial &&
              (materialRestores.push([candidateNode, originalMaterial]), (candidateNode.material = materialForRender))
          }
          return true
        },
        prepareFloorNodes = (subtreeRoot: any, enclosingFloorId = '', fallbackFloorId = '') => {
          if (subtreeRoot === currentRoot) {
            for (const hideRecord of activeRecords)
              for (const hideReceiver of hideRecord.receivers || [{ overlay: hideRecord.overlay }])
                hideReceiver.overlay.visible &&
                  (visibilityRestores.push([hideReceiver.overlay, true]), (hideReceiver.overlay.visible = false))
            for (let entryIndex = 0; entryIndex < nodeEntries.length; ) {
              const nodeEntry = nodeEntries[entryIndex],
                parentEntry = nodeEntries[nodeEntry.parent]
              nodeEntry.id = String(
                readOwnFloorId(nodeEntry.object) || (parentEntry ? parentEntry.id : fallbackFloorId),
              )
              const parentFloorId = parentEntry
                ? parentEntry.object === currentRoot
                  ? ''
                  : parentEntry.id
                : enclosingFloorId
              entryIndex = prepareNode(nodeEntry.object, nodeEntry.id, parentFloorId) ? entryIndex + 1 : nodeEntry.end
            }
            return
          }
          const nodeFloorId = String(readOwnFloorId(subtreeRoot) || fallbackFloorId)
          if (prepareNode(subtreeRoot, nodeFloorId, enclosingFloorId)) {
            for (const childNode of subtreeRoot.children) prepareFloorNodes(childNode, nodeFloorId, nodeFloorId)
          }
        }
      let isScenePrepared = false
      beginReflectionCaptureState(renderer, scene, rendererDiff)
      for (const captureRecord of dirtyRecords) {
        captureRecord.hasCapture = false
        captureRecord.motionDirty = false
        captureRecord.offscreenPose = null
        const nextSharedCapture = usesReflectionBlur() && !!captureRecord.source.userData.trialLevel
        if (captureRecord.sharedCapture !== nextSharedCapture || captureRecord.nativeCapture !== !floorLighting) {
          captureRecord.sharedCapture = nextSharedCapture
          captureRecord.nativeCapture = !floorLighting
          // 从共享无深度目标切回原生捕获时，记录贴图必须带深度/MSAA；重建一次并在本轮重捕。
          if (!nextSharedCapture && (!captureRecord.map.depthBuffer || captureRecord.map.samples === 0)) {
            captureRecord.pendingSnapshot?.release()
            captureRecord.restoredTexture?.dispose()
            captureRecord.restoredTexture = null
            const previousTarget = captureRecord.map
            captureRecord.map = createRecordRenderTarget(resolveTargetSize(settings.resolution), false)
            previousTarget?.dispose?.()
            captureRecord.overlay.material.uniforms.reflection.value = captureRecord.map.texture
          }
        }
        const capturedCamera = updateReflectionCamera(
          getFloorCamera(camera, captureRecord.source),
          captureRecord.plane,
          captureRecord.matrix,
        )
        if (
          (reflectionUniforms.groundReflectionPlane.value.set(
            captureRecord.plane.normal.x,
            captureRecord.plane.normal.y,
            captureRecord.plane.normal.z,
            captureRecord.plane.constant,
          ),
          reflectionUniforms.groundReflectionViewToWorld.value.copy(capturedCamera.matrixWorld),
          cull && !culling.prepare(captureRecord, capturedCamera))
        ) {
          // 本轮没有内容可画（overlay 不显示），顺手对齐尺寸，否则尺寸过期会让每帧都判定需要刷新。
          ensureRecordTargetSize(captureRecord.map, currentTargetSize)
          captureRecord.offscreenPose = cameraSignature
          captureRecord.state = stateKeyByRecord.get(captureRecord)
          captureRecord.preparedPose = cameraSignature
          captureRecord.preparedStateKey = lightingSignature
          resumeRecordSet?.add(captureRecord)
          continue
        }
        if (persistentCache && !isPersistenceSettled && !captureRecord.persistenceChecked) {
          const queuedPersistenceKey = persistenceKeyByRecord.get(captureRecord) || null
          if (((captureRecord.persistenceChecked = true), queuedPersistenceKey)) {
            const persistenceQueueKey = reflectionQueueKey(captureRecord),
              cachedSnapshot = persistentCache.peek(persistenceQueueKey, queuedPersistenceKey)
            if (
              snapshotMatchesTarget(cachedSnapshot, currentTargetSize) &&
              cachedSnapshot.matrix.every(
                (matrixEntry: any, matrixIndex: any) => matrixEntry === captureRecord.matrix.elements[matrixIndex],
              )
            ) {
              const restoredSnapshot = restoreReflectionSnapshot(three, cachedSnapshot)
              if (restoredSnapshot) {
                captureRecord.restoredTexture?.dispose()
                captureRecord.restoredTexture = restoredSnapshot
                captureRecord.overlay.material.uniforms.reflection.value = restoredSnapshot
                captureRecord.hasCapture = true
                hasCaptured = true
                captureRecord.capturedPose = captureRecord.preparedPose = cameraSignature
                captureRecord.capturedStateKey = captureRecord.preparedStateKey = lightingSignature
                captureRecord.state = stateKeyByRecord.get(captureRecord)
                resumeRecordSet?.add(captureRecord)
                captureRecord.persistenceCaptured = true
                captureRecord.lastCaptureMs = 0
                stats.persistentHits = (stats.persistentHits || 0) + 1
                ensureRecordTargetSize(captureRecord.map, currentTargetSize)
                frameCaptureCount++
                continue
              }
            }
            cachedSnapshot && persistentCache.discard(persistenceQueueKey)
          }
        }
        ensureRecordTargetSize(captureRecord.map, currentTargetSize)
        captureRecord.pendingSnapshot?.map === captureRecord.map &&
          ((captureRecord.map = createRecordRenderTarget(currentTargetSize, captureRecord.sharedCapture)),
          (captureRecord.overlay.material.uniforms.reflection.value =
            captureRecord.restoredTexture || captureRecord.map.texture))
        captureRecord.restoredTexture &&
          captureRecord.map &&
          !captureRecord.pendingSnapshot &&
          (captureRecord.overlay.material.uniforms.reflection.value = captureRecord.restoredTexture)
        captureRecord.restoredTexture &&
          captureRecord.pendingSnapshot &&
          (captureRecord.restoredTexture.dispose(),
          (captureRecord.restoredTexture = null),
          (captureRecord.overlay.material.uniforms.reflection.value = captureRecord.map.texture))
        isScenePrepared || (prepareFloorNodes(scene), (isScenePrepared = true))
        const captureRecordStartMs = performance.now()
        const temporarilyHidden: any[] = []
        try {
          const requiredFloorId = recordStateKey(captureRecord)
          if ((cull && culling.apply(requiredFloorId), requiredFloorId !== null)) {
            for (const { object: boundaryNode, id: boundaryFloorId } of floorNodeEntries)
              boundaryNode.visible &&
                boundaryFloorId !== requiredFloorId &&
                (temporarilyHidden.push(boundaryNode), (boundaryNode.visible = false))
          }
          if (captureRecord.kind === 'inside') {
            for (const wallNode of wallMeshes)
              wallNode.visible && (temporarilyHidden.push(wallNode), (wallNode.visible = false))
          }
          const shouldBeginPasses =
              !!passes &&
              (!captureRecord.sharedCapture ||
                captureRecord.nativeCapture ||
                passes.options?.small !== false ||
                passes.stats?.batches !== 0),
            sharedCaptureTargetForRecord = captureRecord.sharedCapture
              ? (sharedCaptureTarget = ensureCaptureScratchTarget(sharedCaptureTarget, currentTargetSize))
              : null
          if (
            (ensureRecordTargetSize(captureRecord.map, currentTargetSize),
            shouldBeginPasses && passes.begin(scene, capturedCamera, currentTargetSize.height, requiredFloorId),
            syncLighting(capturedCamera),
            renderTargetWithScissor(
              sharedCaptureTargetForRecord || captureRecord.map,
              cull ? culling.cropPixels : null,
            ),
            (rendererDiff.changedTarget = true),
            !tryPrepareProgram(
              captureRecord,
              capturedCamera,
              !captureRecord.hasCapture || captureRecord.capturedPose !== cameraSignature,
            ))
          ) {
            isCaptureDeferred = true
            captureRecord.state = null
            continue
          }
          ;(!captureRecord.sharedCapture ||
            captureRecord.nativeCapture ||
            !renderer.autoClearColor ||
            !renderer.autoClearDepth) &&
            renderer.clear()
          renderer.render(scene, capturedCamera)
          stats.renders++
          const renderedCrop = cull ? culling.cropPixels : null
          stats.windowPixels =
            (stats.windowPixels || 0) +
            (renderedCrop ? renderedCrop[2] * renderedCrop[3] : currentTargetSize.width * currentTargetSize.height)
          stats.windowImages = (stats.windowImages || 0) + 1
          stats.lastDrawCalls += renderer.info?.render.calls || 0
          stats.lastTriangles += renderer.info?.render.triangles || 0
        } finally {
          passes?.restore()
          culling.restore()
          for (const restoredNode of temporarilyHidden) restoredNode.visible = true
        }
        if (usesReflectionBlur()) {
          blurScratchTarget = ensureCaptureScratchTarget(blurScratchTarget, currentTargetSize)
          const blurCrop = cull ? culling.cropPixels : null,
            blurSource = captureRecord.sharedCapture ? sharedCaptureTarget : captureRecord.map,
            shouldClearBlur = !captureRecord.sharedCapture || captureRecord.nativeCapture || !renderer.autoClearColor
          reflectionResolve.pass(blurSource, blurScratchTarget, currentTargetSize, true, blurCrop, shouldClearBlur)
          rendererDiff.changedTarget = true
          stats.filterPasses = (stats.filterPasses || 0) + 1
          reflectionResolve.pass(
            blurScratchTarget,
            captureRecord.map,
            currentTargetSize,
            false,
            blurCrop,
            shouldClearBlur,
          )
          rendererDiff.changedTarget = true
          stats.filterPasses = (stats.filterPasses || 0) + 1
        }
        adoptLiveCapture(captureRecord)
        stats.captures++
        captureRecord.hasCapture = true
        hasCaptured = true
        captureRecord.captureRevision = (captureRecord.captureRevision || 0) + 1
        !captureRecord.persistenceCaptured &&
          !isPersistenceSettled &&
          enqueuePersistenceCapture(captureRecord, persistenceKeyByRecord.get(captureRecord))
        captureRecord.persistenceCaptured = true
        captureRecord.persistenceKey = null
        captureRecord.capturedPose = captureRecord.preparedPose = cameraSignature
        captureRecord.capturedStateKey = captureRecord.preparedStateKey = lightingSignature
        resumeRecordSet?.add(captureRecord)
        captureRecord.state = stateKeyByRecord.get(captureRecord)
        captureRecord.lastCaptureMs = performance.now() - captureRecordStartMs
        frameCaptureCount++
      }
      isResumePending &&
        hasCaptured &&
        ((isResumePending = false), (resumeStartedAtMs = performance.now()), requestFrame())
      const hasPendingCaptures =
        resumeRecordSet &&
        activeRecords.some(
          (uncapturedRecord: any) =>
            uncapturedRecord.eligible && uncapturedRecord.onScreen && !resumeRecordSet.has(uncapturedRecord),
        )
      shouldRefresh = false
      hasFollowUp =
        isCaptureDeferred ||
        budgetDeferredCount > 0 ||
        !!hasPendingCaptures ||
        activeRecords.some(
          (changedPoseRecord: any) =>
            changedPoseRecord.eligible &&
            changedPoseRecord.onScreen &&
            changedPoseRecord.hasCapture &&
            (changedPoseRecord.capturedPose !== cameraSignature ||
              changedPoseRecord.capturedStateKey !== lightingSignature),
        )
      hasPendingCaptures || (resumeRecordSet = null)
      hasFollowUp && requestFrame()
      lastRenderTimeMs = frameStartMs
      lastCameraSignature = cameraSignature
      lastLightingSignature = lightingSignature
    } finally {
      passes?.restore()
      culling.restore()
      stats.culling = {
        ...culling.stats,
      }
      ;(sharedCaptureTarget || stats.trial) &&
        (stats.trial = {
          shared: activeRecords.filter((sharedRecord: any) => sharedRecord.sharedCapture).length,
          depth:
            activeRecords.filter((depthRecord: any) => depthRecord.map.depthBuffer).length +
            +(sharedCaptureTarget ? 1 : 0),
          samples: sharedCaptureTarget?.samples || 0,
        })
      for (const [geometryMesh, savedGeometry] of geometryRestores) geometryMesh.geometry = savedGeometry
      for (const [visibilityObject, previousVisible] of visibilityRestores) visibilityObject.visible = previousVisible
      for (const [materialMesh, savedMaterial] of materialRestores) materialMesh.material = savedMaterial
      // 非位姿脏帧的有限预算轮转会把单条记录的重捕间隔拉长到最多数帧；
      // 宽限按降档级别放大，避免低帧率设备在轮到时把倒影隐藏/闪烁。
      // 位姿帧已强制整批捕获，不会落入旧位姿贴图的宽限分支。
      const deferredGraceMs = REFLECTION_DEFERRED_CAPTURE_GRACE_MS * (interactionQualityLevel >= 1 ? 2.5 : 1)
      for (const restoredRecord of activeRecords) {
        const isPoseCurrent = restoredRecord.capturedPose === cameraSignature
        if (isPoseCurrent || !restoredRecord.eligible || !restoredRecord.onScreen || !restoredRecord.hasCapture)
          deferredSinceByRecord.delete(restoredRecord)
        else deferredSinceByRecord.has(restoredRecord) || deferredSinceByRecord.set(restoredRecord, frameStartMs)
        const deferredSince = deferredSinceByRecord.get(restoredRecord),
          isWithinDeferredGrace = deferredSince !== undefined && frameStartMs - deferredSince <= deferredGraceMs
        for (const restoredReceiver of restoredRecord.receivers || [
          { overlay: restoredRecord.overlay, eligible: restoredRecord.eligible },
        ])
          restoredReceiver.overlay.visible =
            restoredReceiver.eligible && restoredRecord.hasCapture && (isPoseCurrent || isWithinDeferredGrace)
        syncRecordOverlaySampling(restoredRecord, interactionQualityLevel === 0)
      }
      restoreReflectionRendererDiff(renderer, scene, rendererDiff)
      syncLighting(camera)
      stats.inCapture = false
      stats.lastMs = performance.now() - captureStartMs
      stats.totalMs += stats.lastMs
      stats.frameCaptures = frameCaptureCount
      stats.frameMs = stats.lastMs
    }
  }
  return {
    settings: settings,
    stats: stats,
    render: render,
    configure: configure,
    allowPersistence() {
      if (isDisposed || isPersistenceSettled || !canSettle()) return
      if (!persistenceStartupRequested && persistentCache?.available?.()) {
        const hasStartupReceiver = activeRecords.some(
          (startupRecord: any, startupIndex: number) =>
            startupIndex < 8 && startupRecord.eligible && !startupRecord.persistenceCaptured,
        )
        if (hasStartupReceiver) {
          persistenceStartupRequested = true
          shouldRefresh = true
          requestFrame()
          return
        }
      }
      isPersistenceSettled = true
      persistentCache?.presented?.()
    },
    setInsideEnabled(enabled: any) {
      const nextInsideEnabled = enabled !== false
      if (!(isDisposed || nextInsideEnabled === insideEnabled)) {
        if (((insideEnabled = nextInsideEnabled), cancelInsideExpiry(), !nextInsideEnabled)) {
          for (const insideRecord of recordsBySource.values()) {
            insideRecord.kind === 'inside' &&
              (insideRecord.receivers || [{ overlay: insideRecord.overlay }]).forEach((insideReceiver: any) => {
                ;(insideReceiver.overlay.visible = false), insideReceiver.overlay.removeFromParent()
              })
            insideRecord.fadeOutStrength = 0
            insideRecord.pendingSnapshot?.release()
          }
        }
        rootFirstChild = null
        shouldRefresh = true
        clearTimeout(throttleTimer)
        throttleTimer = null
        requestFrame()
      }
    },
    setVisibleFloor(nextFloorId: any) {
      const normalizedFloorId = nextFloorId == null ? null : String(nextFloorId)
      if (normalizedFloorId !== visibleFloorId) {
        visibleFloorId = normalizedFloorId
        for (const floorRecord of activeRecords)
          isOnVisibleFloor(floorRecord.source) ||
            (floorRecord.receivers || [{ overlay: floorRecord.overlay }]).forEach((floorReceiver: any) => {
              floorReceiver.overlay.visible = false
              floorReceiver.overlay.removeFromParent()
            })
        rootFirstChild = null
        shouldRefresh = true
        requestFrame()
      }
    },
    setOutsideFloor(nextOutsideFloorId: any) {
      const normalizedOutsideFloorId = nextOutsideFloorId == null ? null : String(nextOutsideFloorId)
      if (normalizedOutsideFloorId !== outsideFloorId) {
        outsideFloorId = normalizedOutsideFloorId
        for (const outsideRecord of activeRecords)
          outsideRecord.kind === 'outside' &&
            !isOnOutsideFloor(outsideRecord.source) &&
            (outsideRecord.receivers || [{ overlay: outsideRecord.overlay }]).forEach((outsideReceiver: any) => {
              outsideReceiver.overlay.visible = false
            })
        rootFirstChild = null
        shouldRefresh = true
        requestFrame()
      }
    },
    setPresentationGain(requestedGain: any) {
      const normalizedGain = Math.min(1, Math.max(0, Number.isFinite(requestedGain) ? requestedGain : 1))
      if (!(isDisposed || normalizedGain === presentationGain)) {
        presentationGain = normalizedGain
        for (const strengthRecord of activeRecords)
          strengthRecord.overlay.material.uniforms.strength.value =
            (strengthRecord.presentationBaseStrength ?? settings.strength) * normalizedGain
        requestFrame()
      }
    },
    /** 交互期自适应分级：只影响非位姿脏帧的捕获预算与 overlay 锐化采样开销；
     *  位姿帧始终整批同步重捕，避免旋转时出现倒影「甩尾」。级别变化不标脏记录。 */
    setInteractionQualityLevel(level: any) {
      const nextLevel = Math.max(0, Math.min(3, Math.floor(Number(level) || 0)))
      if (nextLevel === interactionQualityLevel) return
      interactionQualityLevel = nextLevel
      // 只唤醒一帧刷新 overlay 采样参数，不标脏记录，避免降档/恢复瞬间触发额外全量重捕。
      requestFrame()
    },
    isPrepared: () =>
      isDisposed ||
      isSuspended ||
      settings.mode === 'off' ||
      settings.strength === 0 ||
      (!shouldRefresh &&
        !hasFollowUp &&
        activeRecords.every(
          (checkedRecord: any) =>
            !checkedRecord.eligible ||
            !checkedRecord.onScreen ||
            (checkedRecord.preparedPose === lastCameraSignature &&
              checkedRecord.preparedStateKey === lastLightingSignature),
        )),
    setSuspended(suspended: any, { fade: fade = false, fadeIn: fadeIn = true } = {}) {
      const shouldSuspend = suspended === true
      if (isSuspended === shouldSuspend) {
        if (shouldSuspend) {
          for (const hiddenRecord of activeRecords)
            (hiddenRecord.receivers || [{ overlay: hiddenRecord.overlay }]).forEach((hiddenReceiver: any) => {
              hiddenReceiver.overlay.visible = false
              hiddenReceiver.overlay.removeFromParent()
            })
        }
        shouldSuspend && !fade && (suspendStartedAtMs = null)
        return
      }
      propagationCount++
      isSuspended = shouldSuspend
      resumeStartedAtMs = null
      isResumePending = !isSuspended && fadeIn
      resumeRecordSet = !isSuspended && Number.isFinite(maxResumeCapturesPerFrame) ? new Set() : null
      suspendStartedAtMs = isSuspended && fade ? performance.now() : null
      for (const suspendRecord of activeRecords) {
        const suspendReceivers = suspendRecord.receivers || [
          { overlay: suspendRecord.overlay, eligible: suspendRecord.eligible },
        ]
        if (isSuspended && fade) {
          let hasVisibleReceiver = false
          for (const suspendReceiver of suspendReceivers) {
            suspendReceiver.fadeOutVisible = suspendReceiver.overlay.visible
            hasVisibleReceiver ||= suspendReceiver.fadeOutVisible
          }
          suspendRecord.fadeOutStrength = hasVisibleReceiver
            ? suspendRecord.overlay.material.uniforms.strength.value
            : 0
          suspendRecord.fadeOutMatrix = suspendRecord.matrix.clone()
          suspendRecord.source.updateWorldMatrix(true, false)
          suspendRecord.fadeOutFrame = suspendRecord.source.matrixWorld.clone()
        }
        suspendReceivers.forEach((suspendReceiver: any) => {
          suspendReceiver.overlay.visible = false
          suspendReceiver.overlay.removeFromParent()
        })
      }
      shouldRefresh = true
      isSuspended || (rootFirstChild = null)
      requestFrame()
    },
    get records() {
      return activeRecords
    },
    invalidate() {
      shouldRefresh = true
      propagationCount++
    },
    invalidateContext() {
      if (!isDisposed) {
        propagationCount++
        isPersistenceSettled = true
        disposeCaptureScratchTargets()
        persistentCache?.presented?.()
        clearTimeout(throttleTimer)
        throttleTimer = null
        for (const cachedRecord of recordsBySource.values()) {
          cachedRecord.pendingSnapshot?.release()
          cachedRecord.hasCapture = false
          cachedRecord.state = null
          cachedRecord.programWork = null
          ;(cachedRecord.receivers || [{ overlay: cachedRecord.overlay }]).forEach((cachedReceiver: any) => {
            cachedReceiver.overlay.visible = false
          })
        }
        resumeRecordSet = !isSuspended && Number.isFinite(maxResumeCapturesPerFrame) ? new Set() : null
        suspendStartedAtMs = null
        shouldRefresh = true
        lastRenderTimeMs = -Infinity
        requestFrame()
      }
    },
    movedModels(changedFloorIds: any = null, movedModelEntries: any = []) {
      if (!floorLighting || !activeRecords.some((motionRecord: any) => motionRecord.sharedCapture))
        return this.changed(changedFloorIds)
      const movedObjectSet = new Set<any>(
        (movedModelEntries || []).map((modelEntry: any) =>
          curtainByModelKey.get(JSON.stringify([modelEntry.floorId, modelEntry.modelId])),
        ),
      )
      this.changed(changedFloorIds, movedObjectSet)
    },
    mayReflect(targetObject: any) {
      if (isDisposed || isSuspended || settings.mode === 'off') return false
      const targetFloorId = resolveFloorId(targetObject)
      return activeRecords.some(
        (reflectionRecord: any) =>
          shouldShowRecord(reflectionRecord) &&
          !isFloorTransitionLeaving(reflectionRecord.source) &&
          (recordStateKey(reflectionRecord) === null || recordStateKey(reflectionRecord) === targetFloorId),
      )
    },
    changed(changedFloorIds: any = null, movedObjectSet: Set<any> | null = null) {
      if (isDisposed) return
      propagationCount++
      if (canUseIncrementalMotion(changedFloorIds, movedObjectSet)) return
      if (movedObjectSet)
        for (const movedObject of movedObjectSet) movedObject && movedMotionBoundsByObject.delete(movedObject)
      if (changedFloorIds == null) changeRevisionCount++
      else
        for (const changedFloorId of new Set(changedFloorIds)) {
          if (!changedFloorId || !heightByFloorId.has(String(changedFloorId))) {
            changeRevisionCount++
            continue
          }
          floorChangeCountByFloorId.set(
            String(changedFloorId),
            (floorChangeCountByFloorId.get(String(changedFloorId)) || 0) + 1,
          )
        }
    },
    dispose() {
      isDisposed = true
      nodeEntries = []
      cachedTreeRoot = null
      movedMotionObjects.clear()
      curtainByModelKey.clear()
      deferredSinceByRecord.clear()
      for (const fadedRecord of [...fadeRecordByMaterial.values()]) fadedRecord.release()
      culling.dispose()
      disposeCaptureScratchTargets()
      passes?.dispose()
      detail?.dispose()
      clearTimeout(throttleTimer)
      disposeAllRecords()
      reflectionResolve.dispose()

      disposeMaterialClones()
      floorChangeCountByFloorId.clear()
      heightByFloorId.clear()
      lightsByFloorId.clear()
    },
  }
}

/**
 * 地面反射的「贴回地面」一侧：渲染目标尺寸、overlay 材质与采样参数、受体是否在主相机视锥内。
 *
 * 反射贴图在屏幕空间里采样（textureMatrix = 镜像相机投影），所以：
 * - 贴图应跟随画布宽高比，否则正方形贴图铺满宽屏时横向纹素密度远低于纵向（发糊）；
 * - 贴图内容是预乘色（清屏 alpha=0 + 常规混合 + MSAA resolve），overlay 必须按预乘输出，
 *   否则低 alpha 边缘的 rgb/a 会被放大成亮锯齿。
 */

type ReflectionTargetSize = { width: number; height: number }

type SizedTarget = { width: number; height: number; setSize: (width: number, height: number) => void }

type Vector2Like = { x: number; y: number; set: (x: number, y: number) => Vector2Like }

type TargetRenderer = {
  capabilities?: { maxTextureSize?: number }
  getDrawingBufferSize?: (target: Vector2Like) => Vector2Like
}

type OverlayUniforms = {
  reflection: { value: { image?: { width?: number; height?: number } } | null }
  texelSize: { value: Vector2Like }
  smoothTaps: { value: number }
}

/** 短边 > 256 的档位视为高画质反射目标：开启 mipmap / 各向异性，overlay 用轻度锐化采样。 */
const HIGH_DEFINITION_REFLECTION_MIN_SHORT_SIDE = 256

function isHighDefinitionTarget(size: ReflectionTargetSize): boolean {
  return Math.min(size.width, size.height) > HIGH_DEFINITION_REFLECTION_MIN_SHORT_SIDE
}

/** 反射记录目标的 MSAA 采样数：共享捕获无深度目标不用 MSAA，其余保留 2×MSAA 抗锯齿。 */
function resolveRecordTargetSamples(sharedCapture: boolean, maxSamples: number): number {
  return sharedCapture ? 0 : Math.min(2, Math.max(0, maxSamples || 0))
}

/** 短边 = 清晰度档，长边跟随画布宽高比，且不超过绘制缓冲 / 最大纹理尺寸。 */
function resolveReflectionTargetSize(
  renderer: TargetRenderer,
  resolutionPx: number,
  scratch: Vector2Like,
): ReflectionTargetSize {
  const maxTextureSize = renderer.capabilities?.maxTextureSize || 4096,
    bufferSize = renderer.getDrawingBufferSize?.(scratch),
    bufferWidth = bufferSize?.x || 0,
    bufferHeight = bufferSize?.y || 0
  if (!(bufferWidth > 0 && bufferHeight > 0)) return { width: resolutionPx, height: resolutionPx }
  const shortSide = Math.max(1, Math.min(resolutionPx, bufferWidth, bufferHeight)),
    aspect = bufferWidth / bufferHeight,
    longSide = (limit: number, ratio: number) =>
      Math.max(1, Math.min(limit, maxTextureSize, Math.round(shortSide * ratio)))
  return aspect >= 1
    ? { width: longSide(bufferWidth, aspect), height: shortSide }
    : { width: shortSide, height: longSide(bufferHeight, 1 / aspect) }
}

function isReflectionTargetStale(target: SizedTarget, size: ReflectionTargetSize): boolean {
  return target.width !== size.width || target.height !== size.height
}

/** 只看屏幕内的记录：屏幕外记录尺寸过期不触发刷新（它们回到视野时会随位姿变化重捕）。 */
function hasStaleOnScreenTarget(
  records: readonly { onScreen?: boolean; map: SizedTarget }[],
  size: ReflectionTargetSize,
): boolean {
  return records.some((record) => record.onScreen && isReflectionTargetStale(record.map, size))
}

function snapshotMatchesTarget(
  snapshot: { width?: number; height?: number } | null | undefined,
  size: ReflectionTargetSize,
): boolean {
  return snapshot?.width === size.width && snapshot.height === size.height
}

/** 256 档单次采样；高画质档开启 5 点轻度锐化（中心 + 四邻域），配合 mipmap 保持倒影边缘清晰。 */
function resolveSmoothTaps(shortSidePx: number): number {
  return shortSidePx > HIGH_DEFINITION_REFLECTION_MIN_SHORT_SIDE ? 1 : 0
}

/** 采样参数跟随当前实际绑定的贴图（可能是尚未重捕的旧尺寸，或持久缓存还原的快照）。 */
function syncReflectionOverlaySampling(
  uniforms: OverlayUniforms,
  fallback: ReflectionTargetSize,
  allowSmoothTaps = true,
): void {
  const boundImage = uniforms.reflection.value?.image,
    boundWidth = boundImage?.width || fallback.width,
    boundHeight = boundImage?.height || fallback.height
  uniforms.texelSize.value.set(1 / boundWidth, 1 / boundHeight)
  uniforms.smoothTaps.value = allowSmoothTaps ? resolveSmoothTaps(Math.min(boundWidth, boundHeight)) : 0
}

const OVERLAY_VERTEX_SHADER = `uniform mat4 reflectionMatrix; varying vec4 reflected; varying float up;
void main(){vec4 world=modelMatrix*vec4(position,1.);reflected=reflectionMatrix*world;
up=normalize(mat3(modelMatrix)*normal).y;vec4 mvPosition=modelViewMatrix*vec4(position,1.);
gl_Position=projectionMatrix*mvPosition;}`

const OVERLAY_FRAGMENT_SHADER = `uniform sampler2D reflection; uniform float strength; uniform vec2 texelSize; uniform float smoothTaps;
varying vec4 reflected; varying float up;
void main(){if(up<.9||reflected.w<=0.)discard;vec2 uv=reflected.xy/reflected.w;
if(uv.x<0.||uv.y<0.||uv.x>1.||uv.y>1.)discard;
vec4 value=texture2D(reflection,uv);
if(smoothTaps>.5){
  // 5 点轻度锐化（中心 + 四邻域），修正高画质档被 mipmap 略微柔化的掠射角倒影；
  // alpha 保持中心采样，避免边缘出现锐化振铃。保持预乘色与后续 tonemapping/colorspace 链不变。
  vec4 north=texture2D(reflection,uv+vec2(0.,texelSize.y));
  vec4 south=texture2D(reflection,uv-vec2(0.,texelSize.y));
  vec4 east=texture2D(reflection,uv+vec2(texelSize.x,0.));
  vec4 west=texture2D(reflection,uv-vec2(texelSize.x,0.));
  value.rgb=max(value.rgb+(value.rgb*4.-north.rgb-south.rgb-east.rgb-west.rgb)*.04,vec3(0.));
}
float alphaOut=clamp(value.a*strength,0.,.7);
gl_FragColor=vec4(value.rgb/max(value.a,.02),alphaOut);
#include <tonemapping_fragment>
#include <colorspace_fragment>
gl_FragColor.rgb*=gl_FragColor.a;
}`

type OverlayNamespace = {
  ShaderMaterial: new (parameters: Record<string, unknown>) => unknown
  Vector2: new (x: number, y: number) => Vector2Like
}

/** 地面上那层把反射贴图按屏幕空间投影贴回去的透明网格材质。 */
function createReflectionOverlayMaterial(
  three: OverlayNamespace,
  {
    texture,
    matrix,
    strength,
    size,
  }: { texture: unknown; matrix: unknown; strength: number; size: ReflectionTargetSize },
) {
  return new three.ShaderMaterial({
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    uniforms: {
      reflection: { value: texture },
      reflectionMatrix: { value: matrix },
      strength: { value: strength },
      texelSize: { value: new three.Vector2(1 / size.width, 1 / size.height) },
      smoothTaps: { value: resolveSmoothTaps(Math.min(size.width, size.height)) },
    },
    vertexShader: OVERLAY_VERTEX_SHADER,
    fragmentShader: OVERLAY_FRAGMENT_SHADER,
  })
}

/** 反射记录里与「贴回地面」相关的那部分字段。 */
type OverlayRecord = {
  map: SizedTarget & { texture: unknown }
  overlay: { material: { uniforms: OverlayUniforms } }
  restoredTexture?: { dispose: () => void } | null
  pendingSnapshot?: unknown
}

function syncRecordOverlaySampling(record: OverlayRecord, allowSmoothTaps = true): void {
  syncReflectionOverlaySampling(record.overlay.material.uniforms, record.map, allowSmoothTaps)
}

/** 记录刚完成一次真实捕获：丢掉持久缓存还原的旧快照，改显示实时贴图（否则倒影停在冷启动位姿）。 */
function adoptLiveCapture(record: OverlayRecord): void {
  if (!record.restoredTexture || record.pendingSnapshot) return
  record.restoredTexture.dispose()
  record.restoredTexture = null
  record.overlay.material.uniforms.reflection.value = record.map.texture as OverlayUniforms['reflection']['value']
}

type SphereLike = {
  center: { x: number; y: number; z: number }
  radius: number
  applyMatrix4: (matrix: unknown) => SphereLike
  copy: (sphere: unknown) => SphereLike
}

type ProjectedPointLike = {
  x: number
  y: number
  w: number
  set: (x: number, y: number, z: number, w: number) => ProjectedPointLike
  applyMatrix4: (matrix: unknown) => ProjectedPointLike
}

type FrustumNamespace = {
  Frustum: new () => {
    setFromProjectionMatrix: (matrix: unknown, coordinateSystem?: unknown) => unknown
    intersectsSphere: (sphere: SphereLike) => boolean
  }
  Matrix4: new () => { elements: number[]; multiplyMatrices: (a: unknown, b: unknown) => unknown }
  Sphere: new () => SphereLike
  Vector4: new () => ProjectedPointLike
}

type ReceiverMesh = {
  matrixWorld: unknown
  geometry: { boundingSphere: unknown | null; computeBoundingSphere: () => void }
}

/** 受体地面是否落在主相机视锥内：屏幕外的倒影画了也看不到，不必整场景重捕。 */
function createReceiverViewTest(three: FrustumNamespace) {
  const frustum = new three.Frustum(),
    viewProjection = new three.Matrix4(),
    sphere = new three.Sphere(),
    projectedCenter = new three.Vector4()
  return {
    update(camera: { projectionMatrix: unknown; matrixWorldInverse: unknown; coordinateSystem?: unknown }) {
      frustum.setFromProjectionMatrix(
        viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
        camera.coordinateSystem,
      )
    },
    /** 记录可显示且受体在视锥内。 */
    includes(record: { eligible?: boolean; source: ReceiverMesh }) {
      return !!record.eligible && this.contains(record.source)
    },
    contains(receiver: ReceiverMesh) {
      const receiverGeometry = receiver.geometry
      receiverGeometry.boundingSphere || receiverGeometry.computeBoundingSphere()
      return (
        !receiverGeometry.boundingSphere ||
        frustum.intersectsSphere(sphere.copy(receiverGeometry.boundingSphere).applyMatrix4(receiver.matrixWorld))
      )
    },
    /** 受体包围球投影到 NDC 后的近似屏幕覆盖比例（0~1），用于捕获预算排序与极小占比降频。 */
    coverage(record: { eligible?: boolean; source: ReceiverMesh }) {
      if (!record.eligible) return 0
      const receiverGeometry = record.source.geometry
      receiverGeometry.boundingSphere || receiverGeometry.computeBoundingSphere()
      if (!receiverGeometry.boundingSphere) return 1
      sphere.copy(receiverGeometry.boundingSphere).applyMatrix4(record.source.matrixWorld)
      projectedCenter.set(sphere.center.x, sphere.center.y, sphere.center.z, 1).applyMatrix4(viewProjection)
      const w = projectedCenter.w
      if (!(w > 1e-6)) return 0
      const ndcX = projectedCenter.x / w,
        ndcY = projectedCenter.y / w,
        projectionScale = Math.abs(viewProjection.elements[0] || 1),
        radiusNdc = Math.min(2, (sphere.radius * projectionScale) / w),
        left = Math.max(-1, ndcX - radiusNdc),
        right = Math.min(1, ndcX + radiusNdc),
        bottom = Math.max(-1, ndcY - radiusNdc),
        top = Math.min(1, ndcY + radiusNdc),
        width = Math.max(0, right - left),
        height = Math.max(0, top - bottom)
      return (width * height) / 4
    },
  }
}

/** 做几何签名 / 合批时读到的最小 Attribute 结构。 */
type GeometryAttributeLike = {
  version: number
  count: number
  itemSize: number
  /** 只有交错缓冲有； */
  data?: { version?: number }
}

/** 反射合批通道的外部依赖。 */
type ReflectionPassesOptions = {
  THREE: any
  /** 一批建完后请求下一帧。 */
  requestFrame?: () => void
  /** 把建批任务挪到空闲时段； */
  scheduleWork?: (task: () => void) => () => void
  /** 合批代理几何的总字节上限。 */
  maxBytes?: number
  /** 小物件代理的最大直径（米）。 */
  maxDetailDiameter?: number
  /** 小物件代理的最大屏幕像素尺寸。 */
  maxDetailPixels?: number
}

function scheduleIdleTask(task: any) {
  if (typeof globalThis.requestIdleCallback === 'function') {
    const idleCallbackId = requestIdleCallback(task, {
      timeout: 250,
    })
    return () => cancelIdleCallback(idleCallbackId)
  }
  const timeoutId = setTimeout(task, 0)
  return () => clearTimeout(timeoutId)
}
export function createReflectionPasses({
  THREE: three,
  requestFrame: requestFrame = () => {},
  scheduleWork: scheduleWork = scheduleIdleTask,
  maxBytes: maxBytes = 8 * 1024 * 1024,
  maxDetailDiameter: maxDetailDiameter = 0.14,
  maxDetailPixels: maxDetailPixels = 2.5,
}: ReflectionPassesOptions) {
  const options = {
      batch: true,
      small: true,
      material: true,
    },
    stats = {
      batches: 0,
      bytes: 0,
      pending: 0,
      savedDraws: 0,
      omitted: 0,
      materials: 0,
    },
    materialCopyMap = new Map(),
    batchRecords: any = [],
    smallEntries: any = [],
    smallEntriesByFloorId = new Map(),
    hiddenObjects: any = [],
    proxyMeshes: any = [],
    materialAliasMap = new WeakMap(),
    inverseOwnerMatrix = new three.Matrix4(),
    expectedLocalMatrix = new three.Matrix4(),
    worldScaleVector = new three.Vector3(),
    projectedCenter = new three.Vector4(),
    viewProjectionMatrix = new three.Matrix4()
  let screenScaleFactor = 0,
    geometryMatchMap: any = null,
    pendingBatches: any = [],
    cancelScheduledWork: any = null,
    isDisposed = false
  const defaultMaterialCacheKey = three.Material.prototype.customProgramCacheKey.call(new three.Material()),
    createGeometryKey = (geometry: any) => ({
      index: geometry.index,
      version: geometry.index?.version,
      start: geometry.drawRange.start,
      count: geometry.drawRange.count,
      attributes: Object.entries(geometry.attributes as Record<string, GeometryAttributeLike>).map(
        ([attributeName, sourceAttribute]) => ({
          name: attributeName,
          attribute: sourceAttribute,
          version: sourceAttribute.version,
          dataVersion: sourceAttribute.data?.version,
          count: sourceAttribute.count,
        }),
      ),
    }),
    isGeometryKeyCurrent = (entry: any) => {
      const objectGeometry = entry.object.geometry,
        geometryKey = entry.key
      if (objectGeometry !== entry.geometry) return false
      if (geometryMatchMap?.has(geometryKey)) return geometryMatchMap.get(geometryKey)
      const isKeyMatch =
        geometryKey.index === objectGeometry.index &&
        geometryKey.version === objectGeometry.index?.version &&
        geometryKey.start === objectGeometry.drawRange.start &&
        geometryKey.count === objectGeometry.drawRange.count &&
        Object.keys(objectGeometry.attributes).length === geometryKey.attributes.length &&
        geometryKey.attributes.every((attributeKey: any) => {
          const liveAttribute = objectGeometry.attributes[attributeKey.name]
          return (
            liveAttribute === attributeKey.attribute &&
            liveAttribute.version === attributeKey.version &&
            liveAttribute.data?.version === attributeKey.dataVersion &&
            liveAttribute.count === attributeKey.count
          )
        })
      return (geometryMatchMap?.set(geometryKey, isKeyMatch), isKeyMatch)
    },
    isVisibleInHierarchy = (sceneObject: any) => {
      for (let node = sceneObject; node; node = node.parent) if (!node.visible) return false
      return true
    }
  function findFloorOwner(startObject: any) {
    for (let ancestor = startObject.parent; ancestor; ancestor = ancestor.parent) {
      const floorId = ancestor.userData.floorId || ancestor.userData.regionFloorId
      if (floorId)
        return {
          object: ancestor,
          id: String(floorId),
        }
    }
    return null
  }
  function isSimpleMesh(candidateMesh: any) {
    const candidateGeometry = candidateMesh.geometry,
      candidateMaterial = candidateMesh.material
    return (
      candidateMesh.isMesh &&
      !candidateMesh.children.length &&
      !candidateMesh.isInstancedMesh &&
      !candidateMesh.isBatchedMesh &&
      !candidateMesh.isSkinnedMesh &&
      !candidateMesh.morphTargetInfluences?.length &&
      !Object.keys(candidateGeometry?.morphAttributes || {}).length &&
      candidateMesh.onBeforeRender === three.Object3D.prototype.onBeforeRender &&
      candidateGeometry?.attributes.position &&
      candidateGeometry.drawRange.start === 0 &&
      candidateGeometry.drawRange.count === Infinity &&
      candidateMaterial?.isMeshStandardMaterial &&
      !candidateMaterial.transparent &&
      !candidateMaterial.alphaTest &&
      !candidateMaterial.alphaHash &&
      !candidateMaterial.displacementMap &&
      !(candidateMaterial.transmission > 0) &&
      !candidateMaterial.clippingPlanes?.length &&
      !candidateMesh.userData.reflectionOverlay &&
      !candidateMesh.userData.regionReceiverKind &&
      !['background', 'grid', 'outline'].includes(candidateMesh.userData.exportRole)
    )
  }
  function isPlainMaterial(checkedMaterial: any) {
    return (
      checkedMaterial.onBeforeCompile === three.Material.prototype.onBeforeCompile ||
      (checkedMaterial.userData.plan2RegionMaterial &&
        !checkedMaterial.userData.plan2DetailedSurface &&
        checkedMaterial.customProgramCacheKey().split('|plan2-')[0] === defaultMaterialCacheKey)
    )
  }
  function getReflectionMaterial(sourceMaterialNode: any) {
    if (
      !options.material ||
      !sourceMaterialNode?.isMeshStandardMaterial ||
      sourceMaterialNode.transparent ||
      sourceMaterialNode.transmission > 0 ||
      sourceMaterialNode.userData.alphaWallBand ||
      sourceMaterialNode.displacementMap ||
      sourceMaterialNode.clippingPlanes?.length ||
      (sourceMaterialNode.userData.plan2RegionMaterial &&
        !sourceMaterialNode.userData.plan2DetailedSurface &&
        !sourceMaterialNode.normalMap &&
        !sourceMaterialNode.bumpMap &&
        !sourceMaterialNode.roughnessMap &&
        !sourceMaterialNode.metalnessMap) ||
      (!sourceMaterialNode.userData.plan2RegionMaterial && !isPlainMaterial(sourceMaterialNode))
    )
      return sourceMaterialNode
    let materialCacheEntry = materialCopyMap.get(sourceMaterialNode)
    if (
      (materialCacheEntry &&
        materialCacheEntry.version !== sourceMaterialNode.version &&
        (materialCacheEntry.release(), (materialCacheEntry = null)),
      !materialCacheEntry)
    ) {
      const newReflectionMaterial = sourceMaterialNode.clone()
      newReflectionMaterial.roughness = 1
      newReflectionMaterial.metalness = 0
      newReflectionMaterial.envMap = null
      newReflectionMaterial.normalMap =
        newReflectionMaterial.bumpMap =
        newReflectionMaterial.roughnessMap =
        newReflectionMaterial.metalnessMap =
          null
      newReflectionMaterial.isMeshPhysicalMaterial &&
        ((newReflectionMaterial.clearcoat = 0),
        (newReflectionMaterial.sheen = 0),
        (newReflectionMaterial.iridescence = 0),
        (newReflectionMaterial.anisotropy = 0))
      newReflectionMaterial.onBeforeCompile = function (shader: any, renderer: any) {
        sourceMaterialNode.onBeforeCompile.call(this, shader, renderer),
          sourceMaterialNode.userData.plan2DetailedSurface &&
            ((shader.fragmentShader = 'uniform mat4 plan2ViewToWorld;\n' + shader.fragmentShader),
            (shader.fragmentShader = shader.fragmentShader
              .replace(
                '#include <lights_fragment_begin>',
                GEOMETRY_SCOPE_DECLARATIONS +
                  '\n            vec3 reflectionNormal = normalize(mat3(plan2MotionToLayout) * mat3(plan2ViewToWorld) * normal);\n            float reflectionUp = reflectionNormal.y * 0.5 + 0.5;\n            float reflectionKey = max(dot(reflectionNormal, normalize(vec3(-0.4, 0.85, 0.32))), 0.0);\n            vec3 reflectionTint = mix(vec3(0.82, 0.85, 0.91), vec3(1.0), reflectionUp);\n            reflectedLight.indirectDiffuse = diffuseColor.rgb * reflectionTint * (0.30 + 0.40 * reflectionUp + 0.18 * reflectionKey);\n          ',
              )
              .replace('#include <lights_fragment_maps>', '')
              .replace('#include <lights_fragment_end>', '')))
      }
      // 未改写片元着色器的普通材质沿用源材质的程序缓存键：克隆体只改 uniform / 贴图槽位，
      // 参数一致时可直接复用主场景已编译好的 program，避免首次开启反射时为每个材质重新编译。
      const rewritesReflectionShader =
        sourceMaterialNode.userData.plan2DetailedSurface === true ||
        sourceMaterialNode.onBeforeCompile !== three.Material.prototype.onBeforeCompile
      newReflectionMaterial.customProgramCacheKey = () =>
        sourceMaterialNode.customProgramCacheKey() +
        (rewritesReflectionShader ? '|reflection-light-v2-clearcoat-scope' : '')
      materialCacheEntry = {
        copy: newReflectionMaterial,
        version: sourceMaterialNode.version,
        release() {
          sourceMaterialNode.removeEventListener('dispose', materialCacheEntry.release),
            newReflectionMaterial.dispose(),
            materialCopyMap.delete(sourceMaterialNode),
            (stats.materials = materialCopyMap.size)
        },
      }
      sourceMaterialNode.addEventListener('dispose', materialCacheEntry.release)
      materialCopyMap.set(sourceMaterialNode, materialCacheEntry)
      stats.materials = materialCopyMap.size
    }
    const reflectionMaterial = materialCacheEntry.copy
    return (
      reflectionMaterial.color.copy(sourceMaterialNode.color),
      reflectionMaterial.emissive.copy(sourceMaterialNode.emissive),
      (reflectionMaterial.emissiveIntensity = sourceMaterialNode.emissiveIntensity),
      (reflectionMaterial.opacity = sourceMaterialNode.opacity),
      (reflectionMaterial.map = sourceMaterialNode.map),
      (reflectionMaterial.alphaMap = sourceMaterialNode.alphaMap),
      (reflectionMaterial.lightMap = sourceMaterialNode.lightMap),
      (reflectionMaterial.lightMapIntensity = sourceMaterialNode.lightMapIntensity),
      (reflectionMaterial.aoMap = sourceMaterialNode.aoMap),
      (reflectionMaterial.aoMapIntensity = sourceMaterialNode.aoMapIntensity),
      reflectionMaterial
    )
  }
  function clearPreparedBatches() {
    cancelScheduledWork?.()
    cancelScheduledWork = null
    pendingBatches = []
    stats.pending = 0
    for (const staleBatch of batchRecords) staleBatch.dispose()
    batchRecords.length = 0
    smallEntries.length = 0
    smallEntriesByFloorId.clear()
    stats.batches = stats.bytes = 0
  }
  function scheduleQueuedBatches() {
    stats.pending = pendingBatches.length
    !(isDisposed || cancelScheduledWork || !pendingBatches.length) &&
      (cancelScheduledWork = scheduleWork(() => {
        cancelScheduledWork = null
        const nextBatch = pendingBatches.shift()
        stats.pending = pendingBatches.length
        try {
          buildBatchProxy(nextBatch)
        } catch {
          nextBatch.dispose()
        } finally {
          pendingBatches.length ? scheduleQueuedBatches() : requestFrame()
        }
      }))
  }
  function buildBatchProxy(buildingBatch: any) {
    if (isDisposed || buildingBatch.dead || !buildingBatch.entries.every(isGeometryKeyCurrent)) return
    const batchBytes = buildingBatch.entries.reduce(
      (accumulatedBytes: any, sourceEntry: any) =>
        accumulatedBytes +
        Object.values(sourceEntry.geometry.attributes as Record<string, GeometryAttributeLike>).reduce(
          (attributeBytes, countedAttribute) => attributeBytes + countedAttribute.count * countedAttribute.itemSize * 4,
          0,
        ) +
        (sourceEntry.geometry.index?.count ?? sourceEntry.geometry.attributes.position.count) * 8,
      0,
    )
    if (stats.bytes + batchBytes > maxBytes) return
    const geometryParts: any[] = []
    try {
      for (const buildEntry of buildingBatch.entries) {
        const partGeometry = new three.BufferGeometry()
        geometryParts.push(partGeometry)
        for (const [mergedAttributeName, mergedAttribute] of Object.entries(
          buildEntry.geometry.attributes as Record<string, GeometryAttributeLike>,
        )) {
          const attributeFloatArray = new Float32Array(mergedAttribute.count * mergedAttribute.itemSize),
            componentGetters = ['getX', 'getY', 'getZ', 'getW']
          for (let vertexIndex = 0; vertexIndex < mergedAttribute.count; vertexIndex++)
            for (let componentIndex = 0; componentIndex < mergedAttribute.itemSize; componentIndex++)
              attributeFloatArray[vertexIndex * mergedAttribute.itemSize + componentIndex] = (mergedAttribute as any)[
                componentGetters[componentIndex]
              ](vertexIndex)
          partGeometry.setAttribute(
            mergedAttributeName,
            new three.BufferAttribute(attributeFloatArray, mergedAttribute.itemSize),
          )
        }
        const vertexCount = buildEntry.geometry.index?.count ?? buildEntry.geometry.attributes.position.count,
          vertexIndexArray = new Uint32Array(vertexCount)
        for (let sourceVertexIndex = 0; sourceVertexIndex < vertexCount; sourceVertexIndex++)
          vertexIndexArray[sourceVertexIndex] = buildEntry.geometry.index
            ? buildEntry.geometry.index.getX(sourceVertexIndex)
            : sourceVertexIndex
        partGeometry.setIndex(new three.BufferAttribute(vertexIndexArray, 1))
        partGeometry.applyMatrix4(buildEntry.matrix)
      }
      const mergedGeometry = mergeGeometries(geometryParts)
      if (!mergedGeometry) return
      buildingBatch.geometry = mergedGeometry
      buildingBatch.partialGeometry = new three.BufferGeometry()
      for (const [partialAttributeName, partialAttribute] of Object.entries(mergedGeometry.attributes))
        buildingBatch.partialGeometry.setAttribute(partialAttributeName, partialAttribute)
      buildingBatch.partialGeometry.setIndex(
        new three.BufferAttribute(new Uint32Array(mergedGeometry.index!.count), 1).setUsage(three.DynamicDrawUsage),
      )
      buildingBatch.selected = []
      buildingBatch.selection = new Uint8Array(buildingBatch.entries.length)
      let vertexOffset = 0
      for (const builtEntry of buildingBatch.entries) {
        builtEntry.offset = vertexOffset
        builtEntry.count = builtEntry.geometry.index?.count ?? builtEntry.geometry.attributes.position.count
        vertexOffset += builtEntry.count
      }
      buildingBatch.proxy = new three.Mesh(mergedGeometry, buildingBatch.material)
      buildingBatch.proxy.matrixAutoUpdate = false
      buildingBatch.proxy.frustumCulled = false
      buildingBatch.proxy.receiveShadow = buildingBatch.entries[0].object.receiveShadow
      buildingBatch.proxy.layers.mask = buildingBatch.entries[0].object.layers.mask
      buildingBatch.proxy.renderOrder = buildingBatch.entries[0].object.renderOrder
      buildingBatch.proxy.userData.floorId = buildingBatch.owner.id
      buildingBatch.proxy.userData.reflectionBatch = true
      buildingBatch.bytes = batchBytes
      stats.bytes += buildingBatch.bytes
      stats.batches++
    } finally {
      for (const disposableGeometry of geometryParts) disposableGeometry.dispose()
    }
  }
  function prepareBatches(rootObject: any) {
    if (isDisposed) return
    restoreSceneObjects()
    clearPreparedBatches()
    const batchBySignature = new Map(),
      geometryKeyByGeometry = new Map(),
      resolveGeometryKey = (queryGeometry: any) => (
        geometryKeyByGeometry.has(queryGeometry) ||
          geometryKeyByGeometry.set(queryGeometry, createGeometryKey(queryGeometry)),
        geometryKeyByGeometry.get(queryGeometry)
      )
    rootObject.traverse((traversedObject: any) => {
      if (!isSimpleMesh(traversedObject) || !isPlainMaterial(traversedObject.material)) return
      const meshGeometry = traversedObject.geometry,
        floorOwner = findFloorOwner(traversedObject)
      if (!floorOwner) return
      meshGeometry.boundingSphere || meshGeometry.computeBoundingSphere()
      const smallCandidate =
        !traversedObject.userData.reflectionRole && !traversedObject.material.emissive.getHex()
          ? {
              object: traversedObject,
              geometry: meshGeometry,
              key: resolveGeometryKey(meshGeometry),
              radius: meshGeometry.boundingSphere.radius,
              center: meshGeometry.boundingSphere.center.clone(),
            }
          : null
      if (
        (smallCandidate &&
          (smallEntries.push(smallCandidate),
          smallEntriesByFloorId.has(floorOwner.id) || smallEntriesByFloorId.set(floorOwner.id, []),
          smallEntriesByFloorId.get(floorOwner.id).push(smallCandidate)),
        traversedObject.userData.reflectionSimplifiable ||
          traversedObject.userData.reflectionRole ||
          !isVisibleInHierarchy(traversedObject))
      )
        return
      const attributeSignature = Object.entries(meshGeometry.attributes as Record<string, GeometryAttributeLike>)
        .map(([surfaceAttributeName, surfaceAttribute]) => [surfaceAttributeName, surfaceAttribute.itemSize])
        .sort()
      if (
        Object.values(meshGeometry.attributes as Record<string, GeometryAttributeLike>).some(
          (checkedAttribute) => checkedAttribute.itemSize > 4,
        )
      )
        return
      const batchSignature = JSON.stringify([
        floorOwner.object.id,
        traversedObject.material.uuid,
        traversedObject.receiveShadow,
        traversedObject.renderOrder,
        traversedObject.layers.mask,
        attributeSignature,
      ])
      batchBySignature.has(batchSignature) ||
        batchBySignature.set(batchSignature, {
          owner: floorOwner,
          material: traversedObject.material,
          entries: [] as any[],
        })
      batchBySignature.get(batchSignature).entries.push({
        object: traversedObject,
        geometry: meshGeometry,
        key: resolveGeometryKey(meshGeometry),
        small: smallCandidate,
        matrix: new three.Matrix4().copy(floorOwner.object.matrixWorld).invert().multiply(traversedObject.matrixWorld),
      })
    })
    for (const batchRecord of batchBySignature.values())
      if (!(batchRecord.entries.length < 2)) {
        batchRecord.dispose = () => {
          if (!batchRecord.dead) {
            batchRecord.dead = true
            for (const batchEntry of batchRecord.entries)
              batchEntry.geometry.removeEventListener('dispose', batchRecord.dispose)
            batchRecord.material.removeEventListener('dispose', batchRecord.dispose)
            batchRecord.proxy &&
              (batchRecord.proxy.removeFromParent(),
              batchRecord.geometry.dispose(),
              batchRecord.partialGeometry?.dispose(),
              (stats.bytes -= batchRecord.bytes),
              stats.batches--)
          }
        }
        for (const disposeEntry of batchRecord.entries)
          disposeEntry.geometry.addEventListener('dispose', batchRecord.dispose)
        batchRecord.material.addEventListener('dispose', batchRecord.dispose)
        batchRecords.push(batchRecord)
        pendingBatches.push(batchRecord)
      }
    scheduleQueuedBatches()
  }
  function measureWorldDiameter(measuredEntry: any) {
    return (
      worldScaleVector.setFromMatrixScale(measuredEntry.object.matrixWorld),
      measuredEntry.radius *
        2 *
        Math.max(Math.abs(worldScaleVector.x), Math.abs(worldScaleVector.y), Math.abs(worldScaleVector.z))
    )
  }
  function shouldOmitDetail(detailCandidate: any, _cullingCamera: any, _viewportHeightPx: any) {
    const measuredObject = detailCandidate.object,
      worldDiameter = measureWorldDiameter(detailCandidate)
    if (
      worldDiameter > maxDetailDiameter ||
      !isGeometryKeyCurrent(detailCandidate) ||
      !isSimpleMesh(measuredObject) ||
      measuredObject.material.emissive?.getHex()
    )
      return false
    projectedCenter
      .set(detailCandidate.center.x, detailCandidate.center.y, detailCandidate.center.z, 1)
      .applyMatrix4(measuredObject.matrixWorld)
      .applyMatrix4(viewProjectionMatrix)
    const projectedPixels = (worldDiameter * screenScaleFactor) / projectedCenter.w
    return projectedCenter.w > 0 && projectedPixels <= maxDetailPixels
  }
  function beginReflection(targetScene: any, renderCamera: any, renderHeight: any, floorFilter: any) {
    if (
      (restoreSceneObjects(),
      (geometryMatchMap = new Map()),
      viewProjectionMatrix.multiplyMatrices(renderCamera.projectionMatrix, renderCamera.matrixWorldInverse),
      (screenScaleFactor =
        (Math.max(
          Math.abs(renderCamera.projectionMatrix.elements[0]),
          Math.abs(renderCamera.projectionMatrix.elements[5]),
        ) *
          renderHeight) /
        2),
      options.batch)
    )
      for (const activeBatch of batchRecords) {
        if (
          activeBatch.dead ||
          !activeBatch.proxy ||
          (floorFilter != null && activeBatch.owner.id !== floorFilter) ||
          !isVisibleInHierarchy(activeBatch.owner.object)
        )
          continue
        inverseOwnerMatrix.copy(activeBatch.owner.object.matrixWorld).invert()
        activeBatch.selected.length = 0
        let isBatchDirty = false,
          visibleVertexCount = 0
        for (let entryIndex = 0; entryIndex < activeBatch.entries.length; entryIndex++) {
          const frameEntry = activeBatch.entries[entryIndex],
            isEntryUsable =
              isVisibleInHierarchy(frameEntry.object) &&
              isGeometryKeyCurrent(frameEntry) &&
              (frameEntry.object.material === activeBatch.material ||
                frameEntry.object.material === materialCopyMap.get(activeBatch.material)?.copy ||
                materialAliasMap.get(frameEntry.object.material) === activeBatch.material) &&
              frameEntry.object.receiveShadow === activeBatch.proxy.receiveShadow &&
              frameEntry.object.layers.mask === activeBatch.proxy.layers.mask &&
              frameEntry.object.renderOrder === activeBatch.proxy.renderOrder &&
              expectedLocalMatrix
                .copy(inverseOwnerMatrix)
                .multiply(frameEntry.object.matrixWorld)
                .equals(frameEntry.matrix),
            isEntryOmitted =
              isEntryUsable &&
              options.small &&
              frameEntry.small &&
              shouldOmitDetail(frameEntry.small, renderCamera, renderHeight),
            selectionState = isEntryUsable ? (isEntryOmitted ? 2 : 1) : 0
          frameEntry.omitted = isEntryOmitted
          isBatchDirty ||= activeBatch.selection[entryIndex] !== selectionState
          activeBatch.selection[entryIndex] = selectionState
          selectionState &&
            (activeBatch.selected.push(frameEntry), isEntryOmitted || (visibleVertexCount += frameEntry.count))
        }
        if (activeBatch.selected.length < 2) {
          activeBatch.partialValid = false
          continue
        }
        if (
          ((activeBatch.proxy.geometry =
            visibleVertexCount === activeBatch.geometry.index.count
              ? activeBatch.geometry
              : activeBatch.partialGeometry),
          activeBatch.proxy.geometry === activeBatch.partialGeometry && (isBatchDirty || !activeBatch.partialValid))
        ) {
          const partialIndex = activeBatch.partialGeometry.index
          let writeOffset = 0
          for (const selectedEntry of activeBatch.selected)
            selectedEntry.omitted ||
              (partialIndex.array.set(
                activeBatch.geometry.index.array.subarray(
                  selectedEntry.offset,
                  selectedEntry.offset + selectedEntry.count,
                ),
                writeOffset,
              ),
              (writeOffset += selectedEntry.count))
          partialIndex.needsUpdate = true
          activeBatch.partialGeometry.setDrawRange(0, visibleVertexCount)
          activeBatch.partialValid = true
        }
        for (const hiddenEntry of activeBatch.selected) {
          hiddenObjects.push(hiddenEntry.object)
          hiddenEntry.object.visible = false
          hiddenEntry.omitted && stats.omitted++
        }
        visibleVertexCount !== 0 &&
          ((activeBatch.proxy.material = activeBatch.selected[0].object.material),
          activeBatch.proxy.matrix.copy(activeBatch.owner.object.matrixWorld),
          activeBatch.proxy.matrixWorld.copy(activeBatch.owner.object.matrixWorld),
          targetScene.add(activeBatch.proxy),
          proxyMeshes.push(activeBatch.proxy),
          (stats.savedDraws += activeBatch.selected.length - 1))
      }
    if (options.small)
      for (const candidateEntry of floorFilter == null
        ? smallEntries
        : smallEntriesByFloorId.get(String(floorFilter)) || []) {
        const candidateObject = candidateEntry.object
        candidateObject.geometry !== candidateEntry.geometry ||
          !isVisibleInHierarchy(candidateObject) ||
          candidateObject.material.emissive?.getHex() ||
          (shouldOmitDetail(candidateEntry, renderCamera, renderHeight) &&
            (hiddenObjects.push(candidateObject), (candidateObject.visible = false), stats.omitted++))
      }
  }
  function restoreSceneObjects() {
    geometryMatchMap = null
    for (const proxyMesh of proxyMeshes) proxyMesh.removeFromParent()
    proxyMeshes.length = 0
    for (const hiddenObject of hiddenObjects) hiddenObject.visible = true
    hiddenObjects.length = 0
  }
  return {
    options: options,
    stats: stats,
    prepare: prepareBatches,
    material: getReflectionMaterial,
    begin: beginReflection,
    restore: restoreSceneObjects,
    aliasMaterial(aliasMaterial: any, materialToAlias: any) {
      materialAliasMap.set(materialToAlias, aliasMaterial)
    },
    dispose() {
      isDisposed = true
      restoreSceneObjects()
      clearPreparedBatches()
      for (const cachedEntry of [...materialCopyMap.values()]) cachedEntry.release()
    },
  }
}

/** 地面反射的持久缓存：把第一帧反射的浮点贴图（半精度）落盘，热启动时先还原再逐帧校正。 */
const REFLECTION_CACHE_VERSION = '20261110-v2'
/** float → half 转换每处理 2^18 个分量让出一次主线程。 */
const HALF_FLOAT_SLICE_MASK = (1 << 18) - 1
const MIN_SNAPSHOT_SIDE = 128,
  MAX_SNAPSHOT_SIDE = 2048
const isSnapshotSide = (side: unknown) =>
  Number.isInteger(side) && (side as number) >= MIN_SNAPSHOT_SIDE && (side as number) <= MAX_SNAPSHOT_SIDE
/** 反射快照：宽高各 128..2048（贴图按画布宽高比分配），像素为 width*height*4 的半精度 RGBA，矩阵 16 个有限数。 */
function validReflectionSnapshot(snapshot: any) {
  return (
    !!snapshot &&
    isSnapshotSide(snapshot.width) &&
    isSnapshotSide(snapshot.height) &&
    snapshot.pixels instanceof Uint16Array &&
    snapshot.pixels.length === snapshot.width * snapshot.height * 4 &&
    Array.isArray(snapshot.matrix) &&
    snapshot.matrix.length === 16 &&
    snapshot.matrix.every(Number.isFinite)
  )
}
const snapshotBytes = (snapshot: any) => snapshot.pixels.byteLength + 128
export function createReflectionPersistentCache({ env = globalThis, key = '' } = {}) {
  return createIdleSnapshotCache({
    env,
    key,
    version: REFLECTION_CACHE_VERSION,
    databaseName: 'homeos-first-reflections',
    logPrefix: '[3D-reflection-cache]',
    validate: validReflectionSnapshot,
    snapshotBytes,
    maxPersistedBytes: 67108864,
    maxPersistedEntries: 4,
    sizeStatKey: 'receivers',
  })
}
/** 抓取当前反射贴图为半精度快照（要求 EXT_color_buffer_float，宽高各 128..2048）。 */
async function captureReflectionSnapshot(three: any, renderer: any, source: any, canCapture: any) {
  if (
    !renderer.readRenderTargetPixelsAsync ||
    !canCapture() ||
    (renderer.extensions?.has && !renderer.extensions.has('EXT_color_buffer_float'))
  )
    return null
  const width = source.map.width,
    height = source.map.height
  if (!isSnapshotSide(width) || !isSnapshotSide(height)) return null
  const matrixArray = source.matrix.toArray(),
    floatPixels = new Float32Array(width * height * 4)
  await readTexturePixels(three, renderer, source.map.texture, {
    width,
    height,
    channel: 'rgba',
    type: three.FloatType,
    pixels: floatPixels,
  })
  if (!canCapture()) return null
  const halfFloatPixels = new Uint16Array(floatPixels.length)
  for (let pixelIndex = 0; pixelIndex < floatPixels.length; pixelIndex++) {
    if (!Number.isFinite(floatPixels[pixelIndex]) || Math.abs(floatPixels[pixelIndex]) > 65504) return null
    halfFloatPixels[pixelIndex] = three.DataUtils.toHalfFloat(floatPixels[pixelIndex])
    // 2048² 的快照有 1600 万个分量：分片让出主线程，避免一次几百毫秒的长任务。
    if ((pixelIndex & HALF_FLOAT_SLICE_MASK) === HALF_FLOAT_SLICE_MASK) {
      await yieldToMain()
      if (!canCapture()) return null
    }
  }
  return {
    width: width,
    height: height,
    pixels: halfFloatPixels,
    matrix: matrixArray,
  }
}
/** 用快照重建可贴回地面的半精度 DataTexture。 */
function restoreReflectionSnapshot(three: any, snapshot: any) {
  if (!validReflectionSnapshot(snapshot)) return null
  const dataTexture = new three.DataTexture(
    snapshot.pixels.slice(),
    snapshot.width,
    snapshot.height,
    three.RGBAFormat,
    three.HalfFloatType,
  )
  return (
    (dataTexture.minFilter = dataTexture.magFilter = three.LinearFilter),
    (dataTexture.generateMipmaps = false),
    (dataTexture.needsUpdate = true),
    dataTexture
  )
}

/** 折射材质的「无折射克隆」：反射通道专用的材质克隆、缓存与生命周期。 */

type RenderTargetUniform = {
  value: { isTexture?: boolean; isRenderTargetTexture?: boolean } | null
}

/** onBeforeCompile 拿到的着色器对象：只需要读写 uniform 与两段源码。 */
type ShaderLike = {
  uniforms: Record<string, { value: unknown }>
  vertexShader: string
  fragmentShader: string
}

type MaterialLike = {
  uniforms?: Record<string, RenderTargetUniform>
  transmission?: number
  forceSinglePass?: boolean
  transparent?: boolean
  premultipliedAlpha?: boolean
  /** 材质版本号：three 在任意参数变更时自增，用来判断缓存克隆体是否要跟着刷新。 */
  version?: number
  /** 反射通道跳过着色器材质（它们自带渲染逻辑，替换反而会画错）。 */
  isShaderMaterial?: boolean
  userData?: { alphaWallBand?: unknown }
  onBeforeCompile?: (shader: ShaderLike, renderer: unknown) => void
  customProgramCacheKey?: () => string
  clone: () => MaterialLike
  dispose: () => void
  addEventListener: (type: string, listener: () => void) => void
  removeEventListener: (type: string, listener: () => void) => void
}

function createRefractionMaterialResolver({
  material: resolveMaterial = (sourceMaterial: MaterialLike) => sourceMaterial,
}: {
  material?: (sourceMaterial: MaterialLike) => MaterialLike
} = {}) {
  const refractionFreeMaterialBySource = new WeakMap<MaterialLike, MaterialLike>()

  const disposeHandlerByClone = new Map<MaterialLike, () => void>()

  /** 克隆材质，但让「渲染目标纹理」类 uniform 继续指向源贴图。 */
  function cloneReflectionMaterial(sourceMaterial: MaterialLike): MaterialLike {
    const renderTargetUniforms: Array<[string, RenderTargetUniform['value']]> = [],
      sourceUniforms = sourceMaterial.uniforms
    if (sourceUniforms)
      for (const uniformName of Object.keys(sourceUniforms)) {
        const uniformValue = sourceUniforms[uniformName]?.value
        if (uniformValue?.isTexture && uniformValue.isRenderTargetTexture) {
          renderTargetUniforms.push([uniformName, uniformValue])
          sourceUniforms[uniformName].value = null
        }
      }
    let clonedMaterial: MaterialLike | undefined
    try {
      clonedMaterial = sourceMaterial.clone()
    } finally {
      for (const [uniformName, renderTargetTexture] of renderTargetUniforms) {
        sourceUniforms![uniformName].value = renderTargetTexture
        clonedMaterial?.uniforms?.[uniformName] && (clonedMaterial.uniforms[uniformName].value = renderTargetTexture)
      }
    }
    return clonedMaterial!
  }

  /** 取某个材质的「无折射版本」。 */
  function getRefractionFreeMaterial(sourceMaterial: MaterialLike | null | undefined): MaterialLike | null | undefined {
    if (!sourceMaterial || (!(sourceMaterial.transmission! > 0) && !sourceMaterial.userData?.alphaWallBand))
      return resolveMaterial(sourceMaterial!) || sourceMaterial
    if (!refractionFreeMaterialBySource.has(sourceMaterial)) {
      const refractionFreeClone = cloneReflectionMaterial(sourceMaterial)

      refractionFreeClone.transmission = 0
      refractionFreeClone.forceSinglePass = true
      refractionFreeClone.onBeforeCompile = sourceMaterial.onBeforeCompile
      // 仅当源材质真的带透射（程序参数会随 transmission → 0 变化）时才加独立缓存后缀；
      // 透明度墙带（alphaWallBand）等只是避免折射克隆的参数差异，复用主场景程序即可。
      refractionFreeClone.customProgramCacheKey = () =>
        sourceMaterial.customProgramCacheKey!() +
        ((sourceMaterial.transmission ?? 0) > 0 ? '|reflection-no-refraction' : '')
      const handleCloneDispose = () => {
        sourceMaterial.removeEventListener('dispose', handleCloneDispose)
        refractionFreeMaterialBySource.delete(sourceMaterial)
        disposeHandlerByClone.delete(refractionFreeClone)
        refractionFreeClone.dispose()
      }
      sourceMaterial.addEventListener('dispose', handleCloneDispose)
      refractionFreeMaterialBySource.set(sourceMaterial, refractionFreeClone)
      disposeHandlerByClone.set(refractionFreeClone, handleCloneDispose)
    }
    return refractionFreeMaterialBySource.get(sourceMaterial)
  }

  /** 释放全部克隆材质（控制器 dispose 时调用）：逐个走一次它们的释放处理器。 */
  function disposeMaterialClones() {
    for (const releaseClone of [...disposeHandlerByClone.values()]) releaseClone()
  }

  return { getRefractionFreeMaterial, cloneReflectionMaterial, disposeMaterialClones }
}

/**
 * Q06：地面反射捕获路径的 renderer/scene 差分 save/restore。
 *
 * 只记录本轮实际改动的字段，避免每帧全量 save/restore viewport/scissor。
 */

type ReflectionRendererDiff = {
  target: unknown
  cubeFace: number
  mipmap: number
  xr: boolean
  shadow: boolean
  alpha: number
  color: unknown
  background: unknown
  scissorTest: boolean
  autoClear: boolean
  matrixWorldAutoUpdate: boolean
  changedXr: boolean
  changedShadow: boolean
  changedClear: boolean
  changedBackground: boolean
  changedScissorTest: boolean
  changedAutoClear: boolean
  changedMatrixWorld: boolean
  changedTarget: boolean
}

type ReflectionRenderer = {
  getRenderTarget: () => unknown
  getActiveCubeFace: () => number
  getActiveMipmapLevel: () => number
  xr: { enabled: boolean }
  shadowMap: { autoUpdate: boolean }
  getClearAlpha: () => number
  getClearColor: (scratch: unknown) => unknown
  getScissorTest: () => boolean
  autoClear: boolean
  setClearColor: (color: unknown, alpha?: number) => void
  setScissorTest: (enabled: boolean) => void
  setRenderTarget: (target: unknown, cubeFace?: number, mipmap?: number) => void
}

type ReflectionScene = {
  background: unknown
  matrixWorldAutoUpdate: boolean
}

/** 捕获开始前快照当前 renderer/scene 相关字段。 */
function captureReflectionRendererDiff(
  renderer: ReflectionRenderer,
  scene: ReflectionScene,
  clearColorScratch: unknown,
): ReflectionRendererDiff {
  return {
    target: renderer.getRenderTarget(),
    cubeFace: renderer.getActiveCubeFace(),
    mipmap: renderer.getActiveMipmapLevel(),
    xr: renderer.xr.enabled,
    shadow: renderer.shadowMap.autoUpdate,
    alpha: renderer.getClearAlpha(),
    color: renderer.getClearColor(clearColorScratch),
    background: scene.background,
    scissorTest: renderer.getScissorTest(),
    autoClear: renderer.autoClear,
    matrixWorldAutoUpdate: scene.matrixWorldAutoUpdate,
    changedXr: false,
    changedShadow: false,
    changedClear: false,
    changedBackground: false,
    changedScissorTest: false,
    changedAutoClear: false,
    changedMatrixWorld: false,
    changedTarget: false,
  }
}

/** 进入捕获态：关 XR/阴影/背景，开 autoClear，关 scissor。 */
function beginReflectionCaptureState(
  renderer: ReflectionRenderer,
  scene: ReflectionScene,
  diff: ReflectionRendererDiff,
): void {
  scene.matrixWorldAutoUpdate = false
  diff.changedMatrixWorld = true
  renderer.xr.enabled = false
  diff.changedXr = true
  renderer.shadowMap.autoUpdate = false
  diff.changedShadow = true
  renderer.autoClear = true
  diff.changedAutoClear = true
  scene.background = null
  diff.changedBackground = true
  renderer.setClearColor(0, 0)
  diff.changedClear = true
  renderer.setScissorTest(false)
  diff.changedScissorTest = true
}

/** 按差分位恢复 renderer/scene（未改动的字段跳过）。 */
function restoreReflectionRendererDiff(
  renderer: ReflectionRenderer,
  scene: ReflectionScene,
  diff: ReflectionRendererDiff,
): void {
  diff.changedMatrixWorld && (scene.matrixWorldAutoUpdate = diff.matrixWorldAutoUpdate)
  diff.changedBackground && (scene.background = diff.background)
  diff.changedClear && renderer.setClearColor(diff.color, diff.alpha)
  diff.changedScissorTest && renderer.setScissorTest(diff.scissorTest)
  diff.changedTarget && renderer.setRenderTarget(diff.target, diff.cubeFace, diff.mipmap)
  diff.changedXr && (renderer.xr.enabled = diff.xr)
  diff.changedShadow && (renderer.shadowMap.autoUpdate = diff.shadow)
  diff.changedAutoClear && (renderer.autoClear = diff.autoClear)
}

/**
 * 地面反射的捕获目标与解析：所有记录共用一张带深度的 MSAA 捕获目标，捕获完再拷贝
 * （或双向高斯模糊）进各记录自己的无 MSAA、无深度贴图。
 *
 * 捕获是串行的（一次只渲染一条记录），每条记录各持一张 MSAA + 深度目标纯属浪费：
 * 按画布比例分配、4× MSAA 时单条约 26MB（512 档）/ 57MB（768 档），十几个房间的地面
 * 就能把 GPU 显存顶到上下文丢失，浏览器随后会拒绝再创建 WebGL 上下文。
 */

/**
 * 步长写在 UV 空间，实际模糊半径 = step × 贴图边长，因此「固定 /512」等价于
 * 「视觉模糊半径与捕获分辨率无关」（256/512/768 档看到的是同一档模糊）。
 * 非正方形贴图按短边换算两个方向的步长，保持横纵半径一致。
 */
const BLUR_REFERENCE_RESOLUTION = 512,
  BLUR_TEXEL_RADIUS = 2

const QUAD_VERTEX_SHADER = 'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}'
const BLUR_FRAGMENT_SHADER = `uniform sampler2D source; uniform vec2 step; varying vec2 vUv;
void main(){ gl_FragColor=texture2D(source,vUv)*.227027;
gl_FragColor+=(texture2D(source,vUv+step*1.384615)+texture2D(source,vUv-step*1.384615))*.316216;
gl_FragColor+=(texture2D(source,vUv+step*3.230769)+texture2D(source,vUv-step*3.230769))*.070270; }`

type ResolveTarget = {
  width: number
  height: number
  texture: unknown
  depthBuffer?: boolean
  samples?: number
  scissorTest?: boolean
  scissor?: { set: (...values: number[]) => unknown }
  setSize: (width: number, height: number) => void
  dispose: () => void
}

type QuadMaterial = {
  uniforms: { source: { value: unknown }; step?: { value: { set: (x: number, y: number) => unknown } } }
  dispose: () => void
}

type ResolveNamespace = {
  Scene: new () => { add: (object: unknown) => unknown }
  OrthographicCamera: new (...bounds: number[]) => unknown
  ShaderMaterial: new (parameters: Record<string, unknown>) => QuadMaterial
  Vector2: new () => unknown
  Mesh: new (geometry: unknown, material: unknown) => { geometry: { dispose: () => void }; material: unknown }
  PlaneGeometry: new (width: number, height: number) => unknown
}

type ResolveRenderer = {
  setRenderTarget: (target: unknown) => void
  clear: () => void
  render: (scene: unknown, camera: unknown) => void
}

/**
 * 双向高斯模糊 pass（与上游 0.9.8 捕获后处理一致）：先横后纵，支持共享捕获的窗口
 * scissor 与「共享非 native 时依赖 renderer.autoClear」的跳过清屏条件。
 */
function createReflectionBlur(three: ResolveNamespace, renderer: ResolveRenderer) {
  const scene = new three.Scene(),
    camera = new three.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    blurMaterial = new three.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: { source: { value: null }, step: { value: new three.Vector2() } },
      vertexShader: QUAD_VERTEX_SHADER,
      fragmentShader: BLUR_FRAGMENT_SHADER,
    }),
    mesh = new three.Mesh(new three.PlaneGeometry(2, 2), blurMaterial)
  scene.add(mesh)
  return {
    pass(
      source: ResolveTarget,
      destination: ResolveTarget,
      size: ReflectionTargetSize,
      horizontal: boolean,
      cropPixels: number[] | null,
      clearBefore: boolean,
    ) {
      const shortSide = Math.min(size.width, size.height),
        baseStep = BLUR_TEXEL_RADIUS / BLUR_REFERENCE_RESOLUTION
      blurMaterial.uniforms.source.value = source.texture
      blurMaterial.uniforms.step?.value.set(
        horizontal ? baseStep * (shortSide / size.width) : 0,
        horizontal ? 0 : baseStep * (shortSide / size.height),
      )
      cropPixels && (destination.scissor?.set(...cropPixels), (destination.scissorTest = true))
      try {
        renderer.setRenderTarget(destination)
        clearBefore && renderer.clear()
        renderer.render(scene, camera)
      } finally {
        cropPixels &&
          ((destination.scissorTest = false), destination.scissor?.set(0, 0, destination.width, destination.height))
      }
    },
    dispose() {
      mesh.geometry.dispose()
      blurMaterial.dispose()
    },
  }
}

/**
 * 地面反射热路径的小工具（B10）：自适应捕获帧率、持久化缓存戳。
 *
 * 背景：`studio-ground-reflections.ts` 的 capture 路径每记录一次都要构造
 * `JSON.stringify([...settings, ...stats])` 缓存戳，在 presented 相位产生可观的分配与 GC
 * （其中 `settings` 是大对象、key 顺序还可能抖动）。这里换成按 key 排序的扁平字符串，
 * 主流程只调用函数；另外把相机静止时的重捕频率从 30fps 降到 12fps。
 */

/**
 * 相机/场景静止时的反射捕获帧率：此时只有灯光渐变、状态收敛等「非相机」变化在推动
 * 重捕，不需要 30fps 全速重绘。
 */
const REFLECTION_IDLE_CAPTURE_FPS = 12

/**
 * 持久化缓存戳：替代每记录一次的 `JSON.stringify([...])`。对对象按 key 排序展开成
 * 扁平字符串（深度上限 2），浮点用 String() 保持与 JSON 一致的精度，避免对象 key
 * 顺序抖动导致缓存键失效。
 */
function buildReflectionPersistenceStamp(parts: unknown[]): string {
  const stampEntries: string[] = []
  const flattenStampValue = (value: unknown, path: string, depth: number): void => {
    if (value === null || typeof value !== 'object') {
      stampEntries.push(path + '=' + String(value))
      return
    }
    if (depth >= 2) {
      stampEntries.push(path + '=?')
      return
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => flattenStampValue(item, path + '[' + index + ']', depth + 1))
      return
    }
    const record = value as Record<string, unknown>
    for (const key of Object.keys(record).sort())
      flattenStampValue(record[key], path ? path + '.' + key : key, depth + 1)
  }
  parts.forEach((part, index) => flattenStampValue(part, 'p' + index, 0))
  return stampEntries.join('|')
}

/** 场景树查询原语：沿父链回答「这个节点属于哪一层」「是否在离场的旧楼层里」「祖先链上可见吗」。
 *
 * 反射通道要在遍历场景时反复问这三个问题（每块地面、每盏灯、每次捕获都要问），因此单独成模块，
 * 让「楼层 ID 的四种字段名」这类口径只在一处维护。
 */

type SceneNodeLike = {
  parent?: SceneNodeLike | null

  visible: boolean
  userData?: {
    floorId?: unknown
    regionFloorId?: unknown
    environmentFloorId?: unknown
    lightFloorId?: unknown
    floorTransitionLeaving?: unknown
  }
}

/** 只读节点「自身」挂的楼层 ID，不爬父链（兼容四种字段名：文档楼层、区域、环境层、灯光层）。
 *
 * 找不到时返回空串而不是 null：调用方普遍拿它当 Map 的 key 与字符串比较。
 * 反射通道遍历场景时会自顶向下缓存父节点的楼层 ID，所以那里必须只读自身 ——
 * 逐节点爬父链会让整趟遍历从 O(节点数) 退化成 O(节点数 × 深度)。
 */
function readOwnFloorId(ownNode: SceneNodeLike | null | undefined): string {
  return String(
    ownNode?.userData?.floorId ||
      ownNode?.userData?.regionFloorId ||
      ownNode?.userData?.environmentFloorId ||
      ownNode?.userData?.lightFloorId ||
      '',
  )
}

/** 沿父链向上找最近的楼层 ID；找不到时返回空串（口径同 ``readOwnFloorId``）。 */
function resolveFloorId(startObject: SceneNodeLike | null | undefined): string {
  for (let currentObject = startObject; currentObject; currentObject = currentObject.parent) {
    const userDataFloorId = readOwnFloorId(currentObject)
    if (userDataFloorId) return userDataFloorId
  }
  return ''
}

/** 判断节点是否处于「正在离场的旧楼层」下（楼层过渡动画）。
 *
 * 过渡中的旧楼层整体在往下掉，此时把它拍进倒影会得到一层残影。
 */
function isFloorTransitionLeaving(transitionSource: SceneNodeLike | null | undefined): boolean {
  for (let transitionNode = transitionSource; transitionNode; transitionNode = transitionNode.parent)
    if (transitionNode.userData?.floorTransitionLeaving) return true
  return false
}

/** 判断节点自身及全部祖先是否可见。
 *
 * 室外背景面挂在父节点下、由父节点开关可见性，所以调用方对「室外」要传父节点
 * （见 studio-ground-reflections）。
 */
function isVisibleWithin(startNode: SceneNodeLike | null | undefined): boolean {
  for (let checkedNode = startNode; checkedNode; checkedNode = checkedNode.parent)
    if (!checkedNode.visible) return false
  return true
}

function scheduleIdleWork(workCallback: any) {
  if (typeof globalThis.requestIdleCallback === 'function') {
    const idleCallbackHandle = requestIdleCallback(workCallback, {
      timeout: 250,
    })
    return () => cancelIdleCallback(idleCallbackHandle)
  }
  const timeoutId = setTimeout(workCallback, 0)
  return () => clearTimeout(timeoutId)
}
export function createReflectionDetail({
  THREE: three,
  requestFrame: requestFrame = () => {},
  makeWorker: makeWorker = () =>
    // 字面量 URL 必须与 `reflection/detail-worker.ts` 的文件名同步：Vite 用这条
    // `new URL(...)` 找 worker 入口，写错时**构建才报错**（运行期是 404 静默失败）。
    new Worker(new URL('./detail-worker', import.meta.url), {
      type: 'module',
    }),
  scheduleWork: scheduleWork = scheduleIdleWork,
  maxBytes: maxBytes = 16 * 1024 * 1024,
  worldError: worldError = 0.02,
  ratio: targetRatio = 0.35,
  includeRuntime: shouldIncludeRuntime = true,
  runtimeWorldError: runtimeWorldError = worldError,
}: any) {
  const recordsByGeometry = new Map(),
    prepareQueue: any = [],
    scaleVector = new three.Vector3()
  let worker: any,
    inFlightRecord: any = null,
    cancelScheduledWork: any = null,
    nextRecordId = 0,
    isDisposed = false,
    hasFailed = false,
    hasNewDetail = false
  const stats = {
      prepared: 0,
      pending: 0,
      failed: 0,
      sourceTriangles: 0,
      detailTriangles: 0,
      bytes: 0,
    },
    buildGeometrySignature = (signatureGeometry: any) =>
      [['index', signatureGeometry.index], ...Object.entries(signatureGeometry.attributes)].map(
        ([attributeKey, signatureAttribute]) => ({
          name: attributeKey,
          attribute: signatureAttribute,
          version: signatureAttribute.version,
          dataVersion: signatureAttribute.data?.version,
          count: signatureAttribute.count,
        }),
      ),
    isSignatureCurrent = (record: any) =>
      Object.keys(record.source.attributes).length + 1 === record.signature.length &&
      record.signature.every((signatureEntry: any) => {
        const liveAttribute =
          signatureEntry.name === 'index' ? record.source.index : record.source.attributes[signatureEntry.name]
        return (
          liveAttribute === signatureEntry.attribute &&
          liveAttribute.version === signatureEntry.version &&
          liveAttribute.data?.version === signatureEntry.dataVersion &&
          liveAttribute.count === signatureEntry.count
        )
      }),
    isReflectionSimplifiable = (mesh: any) => {
      const meshMaterial = mesh.material,
        meshGeometry = mesh.geometry
      return (
        mesh.isMesh &&
        mesh.userData?.reflectionSimplifiable &&
        (shouldIncludeRuntime || !mesh.userData.runtimeDetail) &&
        !mesh.isSkinnedMesh &&
        !mesh.isInstancedMesh &&
        !mesh.isBatchedMesh &&
        !mesh.morphTargetInfluences?.length &&
        !Object.keys(meshGeometry?.morphAttributes || {}).length &&
        meshMaterial?.isMeshStandardMaterial &&
        !meshMaterial.transparent &&
        !meshMaterial.alphaTest &&
        !meshMaterial.displacementMap &&
        !(meshMaterial.transmission > 0) &&
        !mesh.customDepthMaterial &&
        !mesh.customDistanceMaterial &&
        meshGeometry?.drawRange.start === 0 &&
        meshGeometry.drawRange.count === Infinity
      )
    },
    computeGeometryBytes = (measuredGeometry: { attributes: Record<string, { array: { byteLength: number } }> }) =>
      [
        ...new Set(Object.values(measuredGeometry.attributes).map((geometryAttribute) => geometryAttribute.array)),
      ].reduce((byteSum, attributeArray) => byteSum + attributeArray.byteLength, 0),
    updatePendingCount = () => {
      stats.pending =
        prepareQueue.length +
        (inFlightRecord && recordsByGeometry.get(inFlightRecord.source) === inFlightRecord ? 1 : 0)
    }
  function releaseRecord(sourceGeometry: any) {
    const releasedRecord = recordsByGeometry.get(sourceGeometry)
    if (!releasedRecord) return
    sourceGeometry.removeEventListener('dispose', releasedRecord.release)
    recordsByGeometry.delete(sourceGeometry)
    const queueIndex = prepareQueue.indexOf(releasedRecord)
    queueIndex !== -1 && prepareQueue.splice(queueIndex, 1)
    releasedRecord.geometry &&
      (releasedRecord.geometry.dispose(),
      (stats.bytes -= releasedRecord.bytes),
      stats.prepared--,
      (stats.sourceTriangles -= releasedRecord.sourceTriangles),
      (stats.detailTriangles -= releasedRecord.detailTriangles))
    updatePendingCount()
  }
  function handleWorkerError() {
    hasFailed = true
    stats.failed += prepareQueue.length + (inFlightRecord ? 1 : 0)
    prepareQueue.length = 0
    inFlightRecord = null
    updatePendingCount()
    worker?.terminate()
    worker = null
    hasNewDetail && !isDisposed && ((hasNewDetail = false), requestFrame())
  }
  function scheduleNextPrepare() {
    if ((updatePendingCount(), !(isDisposed || hasFailed || inFlightRecord || cancelScheduledWork))) {
      if (!prepareQueue.length) {
        hasNewDetail && ((hasNewDetail = false), requestFrame())
        return
      }
      cancelScheduledWork = scheduleWork(() => {
        cancelScheduledWork = null
        processNextRecord()
      })
    }
  }
  function ensureWorker() {
    if (!(worker || hasFailed))
      try {
        worker = makeWorker()
        worker.onerror = handleWorkerError
        worker.onmessage = ({ data: workerMessage }: any) => {
          if (isDisposed || !inFlightRecord || workerMessage.id !== inFlightRecord.id) return
          const processingRecord = inFlightRecord
          ;(inFlightRecord = null), updatePendingCount()
          try {
            if (recordsByGeometry.get(processingRecord.source) !== processingRecord) return
            if (!isSignatureCurrent(processingRecord)) {
              releaseRecord(processingRecord.source)
              return
            }
            if (workerMessage.failed) {
              stats.failed++
              return
            }
            if (
              !workerMessage.indices?.length ||
              workerMessage.indices.length >= processingRecord.source.index.count * 0.9
            )
              return
            const totalBytes = computeGeometryBytes(processingRecord.source) + workerMessage.indices.byteLength
            if (stats.bytes + totalBytes > maxBytes) return
            const simplifiedGeometry = processingRecord.source.clone()
            simplifiedGeometry.setIndex(new three.BufferAttribute(workerMessage.indices, 1)),
              (processingRecord.geometry = simplifiedGeometry),
              (processingRecord.bytes = totalBytes),
              (stats.bytes += totalBytes),
              stats.prepared++,
              (processingRecord.sourceTriangles = processingRecord.source.index.count / 3),
              (processingRecord.detailTriangles = workerMessage.indices.length / 3),
              (stats.sourceTriangles += processingRecord.sourceTriangles),
              (stats.detailTriangles += processingRecord.detailTriangles),
              (hasNewDetail = true)
          } finally {
            scheduleNextPrepare()
          }
        }
      } catch {
        handleWorkerError()
      }
  }
  function processNextRecord() {
    if (isDisposed || hasFailed || inFlightRecord) return
    const queuedRecord = prepareQueue.shift()
    if ((updatePendingCount(), !queuedRecord)) {
      scheduleNextPrepare()
      return
    }
    const recordGeometry = queuedRecord.source
    if (!isSignatureCurrent(queuedRecord)) {
      releaseRecord(recordGeometry)
      scheduleNextPrepare()
      return
    }
    if (stats.bytes + computeGeometryBytes(recordGeometry) + recordGeometry.index.count * 4 > maxBytes) {
      scheduleNextPrepare()
      return
    }
    if (((inFlightRecord = queuedRecord), updatePendingCount(), ensureWorker(), !!worker))
      try {
        const packedAttributeNames = ['position', 'normal', 'color', 'uv', 'runtimeSurface'].filter(
            (attributeName) => recordGeometry.attributes[attributeName],
          ),
          attributeCopies = Object.fromEntries(
            packedAttributeNames.map((packedAttributeName) => {
              const sourceAttribute = recordGeometry.attributes[packedAttributeName],
                attributeCopy = new Float32Array(sourceAttribute.count * sourceAttribute.itemSize),
                componentGetterNames = ['getX', 'getY', 'getZ', 'getW']
              for (let sourceVertexIndex = 0; sourceVertexIndex < sourceAttribute.count; sourceVertexIndex++)
                for (let componentIndex = 0; componentIndex < sourceAttribute.itemSize; componentIndex++)
                  attributeCopy[sourceVertexIndex * sourceAttribute.itemSize + componentIndex] =
                    sourceAttribute[componentGetterNames[componentIndex]](sourceVertexIndex)
              return [packedAttributeName, attributeCopy]
            }),
          ),
          interleavedAttributeNames = packedAttributeNames.filter(
            (remainingAttributeName) => remainingAttributeName !== 'position',
          ),
          vertexStride = interleavedAttributeNames.reduce(
            (strideSum, strideAttributeName) => strideSum + recordGeometry.attributes[strideAttributeName].itemSize,
            0,
          ),
          interleavedAttributes = new Float32Array(recordGeometry.attributes.position.count * vertexStride),
          attributeWeights: any[] = []
        let attributeOffset = 0
        for (const interleavedName of interleavedAttributeNames) {
          const attributeItemSize = recordGeometry.attributes[interleavedName].itemSize
          for (let weightIndex = 0; weightIndex < attributeItemSize; weightIndex++)
            attributeWeights.push(interleavedName === 'normal' ? 0.2 : interleavedName === 'color' ? 1 : 2)
          for (
            let targetVertexIndex = 0;
            targetVertexIndex < recordGeometry.attributes.position.count;
            targetVertexIndex++
          )
            interleavedAttributes.set(
              attributeCopies[interleavedName].subarray(
                targetVertexIndex * attributeItemSize,
                (targetVertexIndex + 1) * attributeItemSize,
              ),
              targetVertexIndex * vertexStride + attributeOffset,
            )
          attributeOffset += attributeItemSize
        }
        const sourceIndices = new Uint32Array(recordGeometry.index.array),
          sourcePositions = attributeCopies.position
        worker.postMessage(
          {
            id: queuedRecord.id,
            indices: sourceIndices,
            positions: sourcePositions,
            attributes: interleavedAttributes,
            stride: vertexStride,
            weights: attributeWeights,
            error: queuedRecord.error,
            ratio: targetRatio,
          },
          [sourceIndices.buffer, sourcePositions.buffer, interleavedAttributes.buffer],
        )
      } catch {
        stats.failed++
        inFlightRecord = null
        scheduleNextPrepare()
      }
  }
  function prepareRecords(sceneRoot: any) {
    if (isDisposed || hasFailed) return
    const sceneGeometrySet = new Set()
    sceneRoot.traverse((existingMesh: any) => {
      isReflectionSimplifiable(existingMesh) && sceneGeometrySet.add(existingMesh.geometry)
    })
    for (const staleGeometry of recordsByGeometry.keys())
      sceneGeometrySet.has(staleGeometry) || releaseRecord(staleGeometry)
    sceneRoot.traverse((traversedMesh: any) => {
      const geometry = traversedMesh.geometry
      if (
        !isReflectionSimplifiable(traversedMesh) ||
        !geometry.index ||
        !geometry.attributes.position ||
        geometry.index.count < 900
      )
        return
      const existingRecord = recordsByGeometry.get(geometry)
      existingRecord && !isSignatureCurrent(existingRecord) && releaseRecord(geometry)
      const worldScaleVector = new three.Vector3()
      traversedMesh.getWorldScale(worldScaleVector)
      const maxWorldScale = Math.max(
          Math.abs(worldScaleVector.x),
          Math.abs(worldScaleVector.y),
          Math.abs(worldScaleVector.z),
          0.001,
        ),
        scaledErrorTolerance = (traversedMesh.userData.runtimeDetail ? runtimeWorldError : worldError) / maxWorldScale
      if (
        (recordsByGeometry.has(geometry) &&
          recordsByGeometry.get(geometry).error > scaledErrorTolerance * 1.000001 &&
          releaseRecord(geometry),
        recordsByGeometry.has(geometry))
      )
        return
      const createdRecord = {
        id: ++nextRecordId,
        source: geometry,
        signature: buildGeometrySignature(geometry),
        geometry: null as any,
        bytes: 0,
        maxScale: maxWorldScale,
        error: scaledErrorTolerance,
        release: () => releaseRecord(geometry),
      }
      geometry.addEventListener('dispose', createdRecord.release),
        recordsByGeometry.set(geometry, createdRecord),
        prepareQueue.push(createdRecord)
    })
    scheduleNextPrepare()
  }
  return {
    stats: stats,
    prepare: prepareRecords,
    get(queryMesh: any) {
      if (!isReflectionSimplifiable(queryMesh)) return null
      const cachedRecord = recordsByGeometry.get(queryMesh.geometry)
      if (!cachedRecord || !isSignatureCurrent(cachedRecord)) return null
      const meshScaleVector = scaleVector.setFromMatrixScale(queryMesh.matrixWorld)
      return Math.max(Math.abs(meshScaleVector.x), Math.abs(meshScaleVector.y), Math.abs(meshScaleVector.z)) *
        cachedRecord.error <=
        (queryMesh.userData.runtimeDetail ? runtimeWorldError : worldError) * 1.000001
        ? cachedRecord.geometry
        : null
    },
    dispose() {
      isDisposed = true
      cancelScheduledWork?.()
      cancelScheduledWork = null
      worker?.terminate()
      inFlightRecord = null
      for (const disposedGeometry of [...recordsByGeometry.keys()]) releaseRecord(disposedGeometry)
      prepareQueue.length = 0
      updatePendingCount()
    },
  }
}
