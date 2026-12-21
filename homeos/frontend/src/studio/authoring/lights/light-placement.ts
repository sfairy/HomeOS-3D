/** 基础光（主光 / 侧面补光 / 顶部补光）的方位-高度角定位。 */
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import type { StudioAppRuntime } from '../app/runtime/contract'

export function positionLightFromAngles(
  _runtime: StudioAppRuntime,
  lightObject: any,
  azimuthDegrees: any,
  elevationDegrees: any,
  lightDistance: any,
) {
  if (!lightObject) return
  const degToRad = THREE.MathUtils.degToRad(azimuthDegrees),
    elevationRadians = THREE.MathUtils.degToRad(elevationDegrees),
    horizontalDistance = Math.cos(elevationRadians) * lightDistance
  lightObject.position.set(
    Math.cos(degToRad) * horizontalDistance,
    Math.sin(elevationRadians) * lightDistance,
    Math.sin(degToRad) * horizontalDistance,
  )
}
