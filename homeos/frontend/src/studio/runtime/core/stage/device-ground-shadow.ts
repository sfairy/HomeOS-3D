/**
 * 轻量柔光（区域光照）下的移动设备动态地面投影：
 * 上游 `modules/interaction3d/device-ground-shadow.js` 等价移植。
 *
 * 柔光路径没有逐灯阴影贴图，运动设备（门窗、晾衣架、扫地机、车辆、帘轨等）
 * 需要自带一条贴合地面的“软影带”，运动结束后再交还给接触阴影控制器重新烘焙。
 */

type ThreeLike = any

type GroundShadowHost = {
  THREE?: ThreeLike
  regionLighting?: any
  refreshDeviceContactShadow?: (floorId: any, options?: { localHandoff?: boolean }) => any
  afterDeviceContactShadow?: (
    floorId: any,
    callback: () => void,
    options?: { entering?: boolean },
  ) => (() => void) | undefined | null
  groundAtWorld?: (floorId: any, x: number, z: number) => number
}

type ShadowTrack = {
  start?: number
  end?: number
  y?: number
  z?: number
  alongZ?: boolean
  x?: number
  track?: any
  fromHinge?: boolean
  radius?: number
  strength?: number
  [key: string]: any
}

function createDeviceShadowMesh(three: ThreeLike, parent: any, geometry: any, linear = false) {
  const pixels = new Uint8Array(16384)
  for (let row = 0; row < 64; row++)
    for (let col = 0; col < 64; col++) {
      const u = ((col + 0.5) / 64) * 2 - 1,
        v = ((row + 0.5) / 64) * 2 - 1,
        distance = linear ? u ** 12 : u * u
      pixels[(row * 64 + col) * 4 + 3] = Math.round(255 * Math.max(0, 1 - distance - v * v) ** 2)
    }
  const texture = new three.DataTexture(pixels, 64, 64)
  texture.magFilter = texture.minFilter = three.LinearFilter
  texture.needsUpdate = true
  const shadowMaterial = new three.MeshBasicMaterial({
    map: texture,
    transparent: true,
    opacity: 0.62,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    toneMapped: false,
  })
  const shadow = new three.Mesh(geometry, shadowMaterial)
  shadow.name = 'device-ground-shadow'
  shadow.renderOrder = 2
  shadow.userData.environmentEffect = true
  shadow.userData.effectControllerOwned = true
  shadow.raycast = () => {}
  parent.add(shadow)
  function dispose() {
    shadow.removeFromParent()
    shadow.geometry.dispose()
    shadowMaterial.dispose()
    texture.dispose()
  }
  return { shadow, dispose }
}

export function mountDeviceGroundShadow(three: ThreeLike, parent: any, width: number, depth: number, x = 0, z = 0) {
  const { shadow, dispose } = createDeviceShadowMesh(three, parent, new three.PlaneGeometry(width * 1.6, depth * 1.6))
  shadow.rotation.x = -Math.PI / 2
  shadow.position.set(x, 0.008, z)
  parent.add(shadow)
  return dispose
}

function createStripShadow(three: ThreeLike, parent: any, segmentCount: number) {
  const geometry = new three.PlaneGeometry(1, 1, segmentCount, 1),
    { shadow, dispose: disposeBase } = createDeviceShadowMesh(three, parent, geometry, true)
  shadow.matrixAutoUpdate = false
  shadow.material.side = three.DoubleSide
  shadow.material.forceSinglePass = true
  const position = geometry.attributes.position,
    point = new three.Vector3(),
    sample = {} as any
  position.setUsage(three.DynamicDrawUsage)

  function draw(
    inverseParent: any,
    groundY: number,
    {
      start = 0,
      end = 0,
      y = 0,
      z = 0,
      alongZ = false,
      x = 0,
      track,
      fromHinge = false,
      radius = 0.13,
      strength = 0.48,
    }: ShadowTrack,
  ) {
    shadow.matrix.copy(inverseParent).invert()
    shadow.matrixWorldNeedsUpdate = true
    const elements = inverseParent.elements,
      axisOffset = alongZ ? 8 : 0
    if (fromHinge) {
      const pivotY = elements[5] * (y as number) + elements[9] * (z as number),
        offsetX = elements[4] * (y as number) + elements[8] * (z as number) + pivotY * 0.28,
        offsetZ = elements[6] * (y as number) + elements[10] * (z as number) - pivotY * 0.22
      radius += Math.abs(offsetX * elements[2] - offsetZ * elements[0]) / (Math.hypot(elements[0], elements[2]) || 1)
    }
    let minimumHeight = 1 / 0
    for (let index = 0; index <= segmentCount; index++) {
      const progress = start + ((end - start) * index) / segmentCount,
        footSample = track?.sample?.(progress, sample)
      footSample
        ? point.set(footSample.x, y, footSample.z)
        : alongZ
          ? point.set(x, y, progress)
          : point.set(progress, y, z)
      point.applyMatrix4(inverseParent)
      const heightAboveGround = Math.max(0, point.y - groundY)
      minimumHeight = Math.min(minimumHeight, heightAboveGround)
      const shadowX = point.x + heightAboveGround * 0.28,
        shadowZ = point.z - heightAboveGround * 0.22,
        tangentX = footSample ? elements[0] * footSample.tx + elements[8] * footSample.tz : elements[axisOffset],
        tangentZ = footSample ? elements[2] * footSample.tx + elements[10] * footSample.tz : elements[axisOffset + 2],
        width = radius / (Math.hypot(tangentX, tangentZ) || 1)
      position.setXYZ(index, shadowX + tangentZ * width, groundY + 0.008, shadowZ - tangentX * width)
      position.setXYZ(index + segmentCount + 1, shadowX - tangentZ * width, groundY + 0.008, shadowZ + tangentX * width)
    }
    const heightFade = Math.min(1, Math.max(0, (minimumHeight - 1.8) / 0.7))
    shadow.material.opacity =
      strength * Math.exp(-minimumHeight / 0.92) * (1 - heightFade * heightFade * (3 - 2 * heightFade))
    position.needsUpdate = true
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
  }

  return { shadow, draw, dispose: disposeBase }
}

export function createMotionGroundShadow(
  host: GroundShadowHost,
  parent: any,
  floorId: any,
  floorRoot: any,
  trackedRoots: any[] = [parent],
) {
  const three = host?.THREE,
    strips: Array<{ shadow: any; dispose: () => void; draw?: (...args: any[]) => void }> = [],
    inverseParent = new three.Matrix4()
  let wasActive = false,
    pendingCleanup: (() => void) | null | undefined = null,
    groundY: number | null = null

  function disposeStrips() {
    for (const strip of strips) strip.dispose()
    strips.length = 0
    pendingCleanup = null
  }

  function sync(active: any, immediate: any, tracksFn: () => ShadowTrack[]) {
    const isActive = !!active,
      isImmediate = !!immediate
    if (!isActive && !wasActive) {
      if (isImmediate) host.refreshDeviceContactShadow?.(floorId, { localHandoff: true })
      if (!pendingCleanup || !isImmediate) return
    }
    const toggled = wasActive !== isActive,
      wasAlreadyVisible = toggled && isActive && strips[0]?.shadow.visible
    if (toggled || isImmediate || !strips.length) {
      parent.updateWorldMatrix(true, false)
      const rootParent = floorRoot?.parent || floorRoot || parent.parent || parent
      inverseParent.copy(rootParent.matrixWorld).invert().multiply(parent.matrixWorld)
      if (groundY == null || (toggled && isActive)) {
        const worldElements = parent.matrixWorld.elements
        groundY =
          floorRoot?.userData?.environmentModelType === 'door'
            ? floorRoot.position.y
            : (host.groundAtWorld?.(floorId, worldElements[12], worldElements[14]) ?? 0)
      }
      tracksFn().forEach((track, index) => {
        const segmentCount = track.track ? Math.ceil(track.track.length / 0.04) : 1
        const existing = strips[index] ?? (strips[index] = createStripShadow(three, parent, segmentCount))
        existing.draw?.(inverseParent, groundY ?? 0, track)
      })
    }
    if (toggled) {
      pendingCleanup?.()
      pendingCleanup = null
      wasActive = isActive
      for (const trackedRoot of trackedRoots) {
        if (isActive) trackedRoot.userData.movingGroundShadow = true
        else delete trackedRoot.userData.movingGroundShadow
      }
      host.refreshDeviceContactShadow?.(floorId, { localHandoff: true })
      if (isActive && !wasAlreadyVisible) {
        pendingCleanup = host.afterDeviceContactShadow?.(
          floorId,
          () => {
            pendingCleanup = null
            for (const strip of strips) strip.shadow.visible = true
          },
          { entering: true },
        )
        for (const strip of strips) strip.shadow.visible = !pendingCleanup
      } else if (!isActive) {
        pendingCleanup = host.afterDeviceContactShadow?.(floorId, disposeStrips)
        if (!pendingCleanup) disposeStrips()
      }
    }
  }

  function dispose() {
    pendingCleanup?.()
    for (const trackedRoot of trackedRoots) delete trackedRoot.userData.movingGroundShadow
    disposeStrips()
    host.refreshDeviceContactShadow?.(floorId)
  }

  return { sync, dispose }
}

export function opaquePivotBounds(three: ThreeLike, pivot: any, castOnly = false) {
  const bounds = new three.Box3(),
    scratch = new three.Box3()
  pivot.updateWorldMatrix(true, true)
  const inversePivot = pivot.matrixWorld.clone().invert(),
    matrix = new three.Matrix4()
  pivot.traverseVisible((mesh: any) => {
    if (!mesh.isMesh || mesh.userData.environmentEffect || mesh.userData.disableContactShadow) return
    if (castOnly && !mesh.castShadow) return
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    if (
      !materials.some(
        (material: any) =>
          material?.visible && !material.transparent && material.opacity >= 0.98 && !material.transmission,
      )
    )
      return
    mesh.geometry.boundingBox || mesh.geometry.computeBoundingBox()
    bounds.union(
      scratch.copy(mesh.geometry.boundingBox).applyMatrix4(matrix.multiplyMatrices(inversePivot, mesh.matrixWorld)),
    )
  })
  return bounds
}

export function createLeafGroundShadow(host: GroundShadowHost, pivot: any, floorId: any) {
  if (!host?.regionLighting || !host.THREE) return null
  let modelRoot = pivot.parent
  while (modelRoot && !modelRoot.userData.modelLayer) modelRoot = modelRoot.parent
  if (modelRoot?.userData.modelLayer !== 'architecture') return null
  const bounds = opaquePivotBounds(host.THREE, pivot)
  if (bounds.isEmpty()) return null
  const { min, max } = bounds,
    baseTrack: ShadowTrack = { start: min.x, end: max.x, y: min.y, z: (min.z + max.z) / 2 },
    tracks = [baseTrack]
  if (pivot.userData.windowMotion?.axis === 'x' && pivot.userData.windowMotion.property === 'rotation')
    tracks.push({ ...baseTrack, y: max.y })
  const motion = createMotionGroundShadow(host, pivot, floorId, modelRoot)
  return {
    sync: (active: any, immediate: any) => motion.sync(active, immediate, () => tracks),
    dispose: motion.dispose,
  }
}
