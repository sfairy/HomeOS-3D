/**
 * 物件的三轴朝向（上游 `studio-item-pose.js` 的本仓库实现）。
 *
 * ## 为什么需要单独一个模块
 *
 * 本仓库原来的 `applyItemOrientation` 只处理 yaw（`rotation`），外加 camera/presence
 * 的俯仰与灯带的安装角。0.9.2 把「三轴旋转」开给普通家具 / 上传模型 / 独立庭院模型，
 * 于是「谁支持三轴」「三轴怎么合成」「倾斜后绕哪里转」必须收口到一处，否则
 * 渲染（`applyItemOrientation`）与 gizmo（`lightRingAxes`）会各算一套，
 * 出现「拖了圆环但模型绕着地面转」这种问题。
 *
 * ## 顺序
 *
 * `yaw → 安装角(绕 Z) → 滚转(绕 X)`，与 three 的 `rotation.order = 'YXZ'` 对应：
 * 先转朝向，再在自身坐标系里抬头/低头，最后沿自身长轴滚。顺序反过来会让「同一组角度、
 * 不同 yaw」摆出完全不同的姿态，用户无法预期。
 *
 * ## 枢轴
 *
 * 物件组的原点是**地面锚点**，直接绕它转会让高柜绕着地面画圆。所以倾斜时要按 * 包围盒中心重新定位（`applyItemThreeTilt`），等价于「先把盒子搬到世界原点转、再搬回」。
 */

import * as THREE from '/static/vendor/three/0.187.0/three.module.min.js'

/** 只允许 yaw 的类型：灯、安防、结构件与「本身就有专用自由度」的模型。 */
const YAW_ONLY_TYPES = new Set([
  'beam',
  'pillar',
  'flooropening',
  'exhaust-fan',
  'planlabel',
  'curtain',
  'airer',
  'robotvacuum',
])

/** 安防模型（摄像头 / 存在感应）有专用俯仰语义，不参与通用三轴。 */
const SECURITY_TYPES = new Set(['camera', 'presence', 'outdoor-camera'])

export interface ItemPoseLike {
  type?: string
  rotation?: number
  verticalRotation?: number
  rollRotation?: number
}

/** 是否允许三轴旋转（`rotation` + `verticalRotation` + `rollRotation`）。 */
export function supportsItemThreeRotation(item: ItemPoseLike | null | undefined): boolean {
  const type = item?.type
  if (!type) return false
  if (YAW_ONLY_TYPES.has(type) || SECURITY_TYPES.has(type)) return false
  // 灯类（`downlight` / `ceilinglight` / `striplight`）有专用的安装位姿，走各自的 gizmo。
  if (type === 'downlight' || type === 'ceilinglight' || type === 'striplight') return false
  // 庭院绘制对象 / 庭院门不是「实体模型」，朝向由 `drawing.points` 决定。
  if (type.startsWith('courtyard-')) return false
  return true
}

/** 是否有非零倾斜（用于「是否需要重设枢轴」的快速判断）。 */
export function hasItemThreeTilt(item: ItemPoseLike | null | undefined): boolean {
  if (!supportsItemThreeRotation(item)) return false
  return normalizeDegrees(item?.verticalRotation) !== 0 || normalizeDegrees(item?.rollRotation) !== 0
}

/** 归一到 [0, 360)；360 折回 0（存进文档的值要稳定）。 */
export function normalizeDegrees(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  const normalized = ((value % 360) + 360) % 360
  return normalized === 360 ? 0 : normalized
}

export interface ItemThreeRotationFrame {
  yaw: InstanceType<typeof THREE.Quaternion>
  installation: InstanceType<typeof THREE.Quaternion>
  orientation: InstanceType<typeof THREE.Quaternion>
}

/** 合成三轴朝向：yaw（Y）→ 安装角（Z）→ 滚转（X）。 */
export function itemThreeRotationFrame(item: ItemPoseLike): ItemThreeRotationFrame {
  const yaw = new THREE.Quaternion().setFromAxisAngle(
    { x: 0, y: 1, z: 0 } as InstanceType<typeof THREE.Vector3>,
    -THREE.MathUtils.degToRad(Number(item.rotation) || 0),
  )
  const installationAngle = new THREE.Quaternion().setFromAxisAngle(
    { x: 0, y: 0, z: 1 } as InstanceType<typeof THREE.Vector3>,
    THREE.MathUtils.degToRad(normalizeDegrees(item.verticalRotation)),
  )
  const roll = new THREE.Quaternion().setFromAxisAngle(
    { x: 1, y: 0, z: 0 } as InstanceType<typeof THREE.Vector3>,
    THREE.MathUtils.degToRad(normalizeDegrees(item.rollRotation)),
  )
  const installation = yaw.clone().multiply(installationAngle)
  return { yaw, installation, orientation: installation.clone().multiply(roll) }
}

/**
 * 按包围盒中心取「倾斜枢轴」：返回物件组局部坐标下的中心点。
 *
 * 忽略环境特效/屏幕等附加网格（它们不参与轮廓，算进去会把枢轴拉偏）。
 */
export function captureItemThreePivot(group: any): InstanceType<typeof THREE.Vector3> {
  const bounds = new THREE.Box3()
  const scratch = new THREE.Box3()
  const matrix = new THREE.Matrix4()
  group?.updateWorldMatrix?.(true, true)
  const inverseWorld = group?.matrixWorld?.clone?.().invert?.() ?? new THREE.Matrix4()
  group?.traverseVisible?.((node: any) => {
    if (!node?.isMesh || node.userData?.studioPivotIgnored || node.userData?.environmentEffect) return
    if (node.userData?.televisionScreen || node.userData?.televisionGlow) return
    matrix.multiplyMatrices(inverseWorld, node.matrixWorld)
    const geometry = node.geometry
    if (!geometry) return
    if (node.isInstancedMesh) {
      node.computeBoundingBox?.()
      if (node.boundingBox) bounds.union(scratch.copy(node.boundingBox).applyMatrix4(matrix))
      return
    }
    geometry.computeBoundingBox?.()
    if (geometry.boundingBox) bounds.union(scratch.copy(geometry.boundingBox).applyMatrix4(matrix))
  })
  if (bounds.isEmpty()) return new THREE.Vector3()
  return bounds.getCenter(new THREE.Vector3())
}

/**
 * 把「yaw + 两个倾斜角」写到物件组上，并按枢轴补偿位置。
 *
 * `pivot` 若是空向量（没有网格 / 还没挂模型），退化为绕原点旋转。
 */
export function applyItemThreeTilt(group: any, item: ItemPoseLike, pivot: InstanceType<typeof THREE.Vector3>): void {
  const { yaw, orientation } = itemThreeRotationFrame(item)
  const scaledPivot = pivot.clone().multiply(group.scale ?? { x: 1, y: 1, z: 1 })
  group.position.add(scaledPivot.clone().applyQuaternion(yaw)).sub(scaledPivot.applyQuaternion(orientation))
  group.quaternion.copy(orientation)
}

/**
 * 有倾斜时按包围盒中心补偿位置（`applyItemOrientation` 之后调用）。
 *
 * 为什么必须单独一步：物件组的原点是**地面锚点**，只写欧拉角会让高柜绕地面画圆、
 * 矮凳翻进地板。这里量一次包围盒中心，把「抬起来转」等价成「绕自身中心转」。
 *
 * 只在真的非零倾斜时才量包围盒：`traverse` + `Box3` 在几百个物件上不是免费操作，
 * 而绝大多数物件只有 yaw。
 */
export function applyItemTiltPivot(group: any, item: ItemPoseLike): boolean {
  if (!hasItemThreeTilt(item)) return false
  const pivot = captureItemThreePivot(group)
  applyItemThreeTilt(group, item, pivot)
  return true
}
