import { addApplicationDisposeListener } from '../app/app-resources'
import { BLUR_TEXEL_RADIUS, BLUR_REFERENCE_RESOLUTION } from './reflection-blur'

export function createReflectionCulling(THREE: any, planeCullThreshold = 0) {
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
