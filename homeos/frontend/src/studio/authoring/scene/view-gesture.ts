import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'

/** 判断射线命中的对象是否真的可见（材质不可见或全透明时跳过，防止“点到看不见的墙”）。 */
export function isViewGestureRaycastHit({ object, face }: { object: any; face?: any }): boolean {
  const material = Array.isArray(object.material) ? object.material[face?.materialIndex || 0] : object.material
  if (!material || material.visible === false || material.opacity <= 0.02) return false
  for (let ancestor = object; ancestor; ancestor = ancestor.parent) if (!ancestor.visible) return false
  return true
}

/**
 * 透视相机平移时的碰撞限制器：沿位移方向在相机周围取 5 条偏移射线，
 * 遇到可见网格就缩短位移，同时始终不穿过地面。返回 0..1 的位移缩放系数。
 */
export function createViewGestureLimit(meshes: any[]) {
  const raycaster = new THREE.Raycaster()
  const rayDirection = new THREE.Vector3()
  const clearanceOffset = new THREE.Vector3()
  const upOffset = new THREE.Vector3()
  const worldUp = new THREE.Vector3(0, 1, 0)
  const offsetVectors = [null, clearanceOffset, upOffset]
  const intersects: any[] = []
  return (cameraPosition: any, displacement: any, near: number, layersMask = 1) => {
    const distance = displacement.length()
    if (distance < 1e-8) return 1
    const clearance = Math.max(0.16, near * 1.3)
    const minHeight = Math.min(cameraPosition.y, clearance)
    let maxDistance =
      displacement.y < 0 ? Math.min(distance, ((cameraPosition.y - minHeight) * distance) / -displacement.y) : distance
    if (maxDistance <= 1e-8 || !meshes.length) return maxDistance / distance
    rayDirection.copy(displacement).divideScalar(distance)
    clearanceOffset.crossVectors(rayDirection, worldUp)
    if (clearanceOffset.lengthSq() < 1e-8) clearanceOffset.set(1, 0, 0)
    clearanceOffset.normalize().multiplyScalar(clearance * 0.55)
    upOffset.crossVectors(rayDirection, clearanceOffset)
    raycaster.layers.mask = layersMask
    for (const offsetVector of offsetVectors) {
      for (let sign = offsetVector ? -1 : 0; sign <= (offsetVector ? 1 : 0); sign += 2) {
        raycaster.ray.origin.copy(cameraPosition)
        offsetVector && raycaster.ray.origin.addScaledVector(offsetVector, sign)
        raycaster.ray.direction.copy(rayDirection)
        raycaster.far = maxDistance + clearance
        intersects.length = 0
        const hit = raycaster.intersectObjects(meshes, false, intersects).find(isViewGestureRaycastHit)
        if (hit) maxDistance = Math.min(maxDistance, Math.max(0, hit.distance - clearance))
        if (maxDistance <= 1e-8) return 0
      }
    }
    return maxDistance / distance
  }
}
