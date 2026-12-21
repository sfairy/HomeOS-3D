import { box, cyl } from '../mesh-shorthand'
import { buildPressProfile } from '../models'
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { itemTypeCatalog } from '../item-catalog'
import { createNativeDeviceMaterial } from '../../materials/natural-wood/native-materials'

import type { ItemModelScope } from './_types'

const BATH_HEATER_SIZE = Object.freeze({ width: 0.6, depth: 0.3, height: 0.1 })

export function buildBath(scope: ItemModelScope): boolean {
  const {
    itemModelNode,
    modelItem,
    itemWidth,
    depth,
    itemHeight,
    backgroundSettingsSnapshot,
    furnitureSoft,
    furnitureLight,
    furnitureDark,
  } = scope

  if (modelItem.type === 'toilet') {
    const toiletBaseMesh = new THREE.Mesh(
      buildPressProfile(itemWidth, depth, itemHeight),
      new THREE.MeshStandardMaterial({
        color: furnitureLight,
        roughness: 0.4,
        metalness: 0.02,
      }),
    )
    toiletBaseMesh.castShadow = true
    toiletBaseMesh.receiveShadow = true
    itemModelNode.add(toiletBaseMesh)
    const toiletSeatShape = new THREE.Shape()
    toiletSeatShape.moveTo(-itemWidth * 0.46, -depth * 0.44)
    toiletSeatShape.lineTo(itemWidth * 0.46, -depth * 0.44)
    toiletSeatShape.bezierCurveTo(itemWidth * 0.49, -depth * 0.05, itemWidth * 0.49, depth * 0.29, 0, depth * 0.47)
    toiletSeatShape.bezierCurveTo(
      -itemWidth * 0.49,
      depth * 0.29,
      -itemWidth * 0.49,
      -depth * 0.05,
      -itemWidth * 0.46,
      -depth * 0.44,
    )
    toiletSeatShape.closePath()
    const toiletSeatMesh = new THREE.Mesh(
      new THREE.ExtrudeGeometry(toiletSeatShape, {
        depth: itemHeight * 0.085,
        bevelEnabled: true,
        bevelSegments: 2,
        bevelSize: 0.012,
        bevelThickness: 0.01,
        steps: 1,
      }),
      new THREE.MeshStandardMaterial({
        color: furnitureSoft,
        roughness: 0.34,
        metalness: 0.01,
      }),
    )
    toiletSeatMesh.rotation.x = Math.PI / 2
    toiletSeatMesh.position.set(0, itemHeight * 0.82, 0)
    toiletSeatMesh.castShadow = true
    toiletSeatMesh.receiveShadow = true
    itemModelNode.add(toiletSeatMesh)
    box(
      itemModelNode,
      [itemWidth * 0.9, itemHeight * 0.095, depth * 0.2],
      [0, itemHeight * 0.775, -depth * 0.34],
      furnitureLight,
      {
        radius: Math.min(itemWidth, depth) * 0.035,
        roughness: 0.36,
      },
    )
    box(
      itemModelNode,
      [0.016, itemHeight * 0.38, 0.024],
      [-itemWidth * 0.42, itemHeight * 0.38, -depth * 0.18],
      furnitureDark,
      {
        rounded: false,
        roughness: 0.46,
      },
    )
    cyl(
      itemModelNode,
      [itemWidth * 0.035, itemWidth * 0.035, 0.018],
      [-itemWidth * 0.46, itemHeight * 0.66, depth * 0.12],
      furnitureSoft,
      {
        segments: 24,
        rotationZ: Math.PI / 2,
        metalness: 0.08,
        roughness: 0.3,
      },
    )
    return true
  } else if (modelItem.type === 'squattoilet') {
    box(itemModelNode, [itemWidth, itemHeight * 0.58, depth], [0, itemHeight * 0.29, 0], furnitureLight, {
      radius: Math.min(itemWidth, depth) * 0.08,
      roughness: 0.38,
    })
    box(
      itemModelNode,
      [itemWidth * 0.28, itemHeight * 0.12, depth * 0.58],
      [-itemWidth * 0.34, itemHeight * 0.66, 0],
      furnitureSoft,
      {
        radius: Math.min(itemWidth, depth) * 0.035,
        roughness: 0.4,
      },
    )
    box(
      itemModelNode,
      [itemWidth * 0.28, itemHeight * 0.12, depth * 0.58],
      [itemWidth * 0.34, itemHeight * 0.66, 0],
      furnitureSoft,
      {
        radius: Math.min(itemWidth, depth) * 0.035,
        roughness: 0.4,
      },
    )
    const squattoiletTrapMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(itemWidth * 0.16, itemWidth * 0.2, itemHeight * 0.18, 28),
      new THREE.MeshStandardMaterial({
        color: furnitureDark,
        roughness: 0.34,
        metalness: 0.02,
      }),
    )
    squattoiletTrapMesh.scale.z = 1.75
    squattoiletTrapMesh.position.y = itemHeight * 0.67
    itemModelNode.add(squattoiletTrapMesh)
    return true
  } else if (modelItem.type === 'urinal') {
    box(
      itemModelNode,
      [itemWidth * 0.78, itemHeight * 0.88, depth * 0.72],
      [0, itemHeight * 0.5, -depth * 0.06],
      furnitureLight,
      {
        radius: Math.min(itemWidth, depth) * 0.16,
        roughness: 0.32,
      },
    )
    const urinalBowlMesh = new THREE.Mesh(
      new THREE.SphereGeometry(Math.min(itemWidth, depth) * 0.3, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.58),
      new THREE.MeshStandardMaterial({
        color: furnitureSoft,
        roughness: 0.28,
        metalness: 0.02,
        side: THREE.DoubleSide,
      }),
    )
    urinalBowlMesh.scale.set(0.9, 1.1, 0.62)
    urinalBowlMesh.rotation.x = Math.PI
    urinalBowlMesh.position.set(0, itemHeight * 0.53, depth * 0.17)
    itemModelNode.add(urinalBowlMesh)
    cyl(itemModelNode, [0.018, 0.018, itemHeight * 0.22], [0, itemHeight * 0.95, -depth * 0.18], furnitureDark, {
      segments: 16,
      metalness: 0.72,
      roughness: 0.22,
    })
    return true
  } else if (modelItem.type === 'bathtub') {
    const bathtubOuterHeight = itemHeight * 0.84,
      bathtubWallThickness = Math.min(itemWidth, depth) * 0.11,
      bathtubInnerHeight = bathtubOuterHeight * 0.8,
      bathtubInnerWidth = Math.max(itemWidth - bathtubWallThickness * 2, itemWidth * 0.48),
      bathtubInnerDepth = Math.max(depth - bathtubWallThickness * 2, depth * 0.42)
    box(
      itemModelNode,
      [bathtubInnerWidth, bathtubOuterHeight * 0.16, bathtubInnerDepth],
      [0, bathtubOuterHeight * 0.14, 0],
      furnitureSoft,
      {
        radius: Math.min(itemWidth, depth) * 0.16,
        roughness: 0.33,
      },
    )
    box(
      itemModelNode,
      [itemWidth, bathtubInnerHeight, bathtubWallThickness],
      [0, bathtubInnerHeight * 0.5, -depth * 0.5 + bathtubWallThickness * 0.5],
      furnitureLight,
      {
        radius: bathtubWallThickness * 0.5,
        roughness: 0.34,
      },
    )
    box(
      itemModelNode,
      [itemWidth, bathtubInnerHeight, bathtubWallThickness],
      [0, bathtubInnerHeight * 0.5, depth * 0.5 - bathtubWallThickness * 0.5],
      furnitureLight,
      {
        radius: bathtubWallThickness * 0.5,
        roughness: 0.34,
      },
    )
    box(
      itemModelNode,
      [bathtubWallThickness, bathtubInnerHeight, bathtubInnerDepth],
      [-itemWidth * 0.5 + bathtubWallThickness * 0.5, bathtubInnerHeight * 0.5, 0],
      furnitureLight,
      {
        radius: bathtubWallThickness * 0.5,
        roughness: 0.34,
      },
    )
    box(
      itemModelNode,
      [bathtubWallThickness, bathtubInnerHeight, bathtubInnerDepth],
      [itemWidth * 0.5 - bathtubWallThickness * 0.5, bathtubInnerHeight * 0.5, 0],
      furnitureLight,
      {
        radius: bathtubWallThickness * 0.5,
        roughness: 0.34,
      },
    )
    const bathtubRimHeight = bathtubOuterHeight * 0.075,
      bathtubRimY = bathtubInnerHeight + bathtubRimHeight * 0.5
    box(
      itemModelNode,
      [itemWidth, bathtubRimHeight, bathtubWallThickness],
      [0, bathtubRimY, -depth * 0.5 + bathtubWallThickness * 0.5],
      furnitureLight,
      {
        radius: bathtubWallThickness * 0.45,
        roughness: 0.29,
      },
    )
    box(
      itemModelNode,
      [itemWidth, bathtubRimHeight, bathtubWallThickness],
      [0, bathtubRimY, depth * 0.5 - bathtubWallThickness * 0.5],
      furnitureLight,
      {
        radius: bathtubWallThickness * 0.45,
        roughness: 0.29,
      },
    )
    box(
      itemModelNode,
      [bathtubWallThickness, bathtubRimHeight, bathtubInnerDepth],
      [-itemWidth * 0.5 + bathtubWallThickness * 0.5, bathtubRimY, 0],
      furnitureLight,
      {
        radius: bathtubWallThickness * 0.45,
        roughness: 0.29,
      },
    )
    box(
      itemModelNode,
      [bathtubWallThickness, bathtubRimHeight, bathtubInnerDepth],
      [itemWidth * 0.5 - bathtubWallThickness * 0.5, bathtubRimY, 0],
      furnitureLight,
      {
        radius: bathtubWallThickness * 0.45,
        roughness: 0.29,
      },
    )
    for (const bathtubFootX of [-itemWidth * 0.38, itemWidth * 0.38])
      for (const bathtubFootZ of [-depth * 0.3, depth * 0.3])
        cyl(
          itemModelNode,
          [0.026, 0.026, itemHeight * 0.16],
          [bathtubFootX, itemHeight * 0.08, bathtubFootZ],
          backgroundSettingsSnapshot.furnitureDark,
          {
            segments: 12,
            metalness: 0.42,
            roughness: 0.3,
          },
        )
    cyl(
      itemModelNode,
      [0.016, 0.016, itemHeight * 0.25],
      [itemWidth * 0.34, itemHeight * 0.96, -depth * 0.22],
      furnitureDark,
      {
        segments: 16,
        metalness: 0.72,
        roughness: 0.2,
      },
    )
    cyl(
      itemModelNode,
      [0.016, 0.016, depth * 0.28],
      [itemWidth * 0.34, itemHeight * 1.08, -depth * 0.08],
      furnitureDark,
      {
        segments: 16,
        rotationX: Math.PI / 2,
        metalness: 0.72,
        roughness: 0.2,
      },
    )
    return true
  }
  return false
}

/** 物品模型分派族：boiler（取暖壁挂炉，）。尺寸口径**只认模型库目录**（`item-catalog.ts` 的 `heating-boiler`）：卡片文案、悬停预览、放置默认值与这里的几何读同一份，避免「卡片写一套、模型是另一套」。 */

export function buildBoiler(scope: ItemModelScope): boolean {
  const { itemModelNode, modelItem, backgroundSettingsSnapshot, furnitureSoft, furnitureLight, furnitureDark } = scope
  if (modelItem.type !== 'heating-boiler') return false

  const catalogSize = (itemTypeCatalog as Record<string, { width: number; depth: number; height: number }>)[
    'heating-boiler'
  ]
  const width = Number(modelItem.width) || catalogSize.width
  const depth = Number(modelItem.depth) || catalogSize.depth
  const height = Number(modelItem.height) || catalogSize.height
  const centerY = height * 0.5
  const withNativeMaterial = (partMesh: any, role: string, params: Record<string, unknown>) => {
    const previousMaterial = partMesh.material
    partMesh.material = createNativeDeviceMaterial(THREE, 'heating-boiler', role, backgroundSettingsSnapshot, params)
    previousMaterial?.dispose?.()
    return partMesh
  }

  // 机身：圆角方箱。
  withNativeMaterial(
    box(itemModelNode, [width, height, depth], [0, centerY, 0], furnitureLight, {
      rounded: true,
      roughness: 0.34,
      metalness: 0.08,
    }),
    'body',
    { color: furnitureLight, roughness: 0.34, metalness: 0.08 },
  )
  // 前面板：稍小一圈的浅色块，制造「外壳 + 面板」的层次。
  withNativeMaterial(
    box(
      itemModelNode,
      [width * 0.82, height * 0.72, depth * 0.06],
      [0, centerY + height * 0.04, depth * 0.5],
      furnitureSoft,
      { rounded: true, roughness: 0.28 },
    ),
    'front',
    { color: furnitureSoft, roughness: 0.28, metalness: 0.01 },
  )
  // 显示屏：偏右上，带微弱自发光（运行时靠它表现「正在制热」）。
  withNativeMaterial(
    box(
      itemModelNode,
      [width * 0.26, height * 0.12, depth * 0.04],
      [width * 0.26, centerY + height * 0.26, depth * 0.53],
      furnitureDark,
      { rounded: false, roughness: 0.2, emissive: furnitureSoft, emissiveIntensity: 0.22 },
    ),
    'display',
    {
      color: furnitureDark,
      roughness: 0.2,
      metalness: 0.01,
      emissive: furnitureSoft,
      emissiveIntensity: 0.22,
    },
  )
  // 顶部烟管：偏心（真实壁挂炉的烟道不居中）。
  withNativeMaterial(
    cyl(
      itemModelNode,
      [width * 0.14, height * 0.5, width * 0.14],
      [width * 0.2, height * 0.98, -depth * 0.1],
      furnitureDark,
      { roughness: 0.5 },
    ),
    'trim',
    { color: furnitureDark, roughness: 0.5, metalness: 0.03 },
  )
  // 底部两根水管：采暖出/回水，间距按机身宽的 1/3。
  for (const [offset, pipeRole] of [
    [-width / 3, 'supply'],
    [width / 3, 'return'],
  ] as const) {
    withNativeMaterial(
      cyl(
        itemModelNode,
        [width * 0.056, height * 0.12, width * 0.056],
        [offset, -height * 0.05, -depth * 0.24],
        furnitureDark,
        { roughness: 0.45 },
      ),
      pipeRole,
      { color: furnitureDark, roughness: 0.45, metalness: 0.03 },
    )
  }
  return true
}

/** 浴霸的默认尺寸（米）：宽 × 深 × 机身厚。卡片文案与几何都读这一份，避免「卡片写一套、模型是另一套」。 */

/** 物品模型分派族：bath-heater（`pb` 移植）。 */
export function buildBathHeater(scope: ItemModelScope): boolean {
  const { itemModelNode, modelItem, backgroundSettingsSnapshot } = scope
  if (modelItem.type !== 'bath-heater') return false

  const width = Number(modelItem.width) || BATH_HEATER_SIZE.width
  const depth = Number(modelItem.depth) || BATH_HEATER_SIZE.depth
  const height = Number(modelItem.height) || BATH_HEATER_SIZE.height
  const warmWood = Boolean(backgroundSettingsSnapshot.warmWood)

  // 暖木色下灯面偏暖、风口偏棕，冷色主题保持中性灰绿；与上游 `pb()` 同口径。
  const diffuserColor = warmWood ? 0xffefe8 : 0xe8f0e2
  const diffuserEmissive = warmWood ? 0xfff2e0 : 0xdff0e6
  const recessColor = backgroundSettingsSnapshot.applianceDark
  const louverColor = warmWood ? 0x94897a : 0x83909a
  const withNativeMaterial = (partMesh: any, role: string, params: Record<string, unknown>) => {
    const previousMaterial = partMesh.material
    partMesh.material = createNativeDeviceMaterial(THREE, 'bath-heater', role, backgroundSettingsSnapshot, params)
    previousMaterial?.dispose?.()
    return partMesh
  }

  // 外壳：主机身，略小于安装尺寸，留出面板边框。
  withNativeMaterial(
    box(
      itemModelNode,
      [width * 0.91, height * 0.76, depth * 0.83],
      [0, -height * 0.38, 0],
      backgroundSettingsSnapshot.appliance,
      {
        radius: Math.min(width * 0.91, height * 0.76, depth * 0.83) * 0.2,
        roughness: 0.57,
      },
    ),
    'casing',
    { color: backgroundSettingsSnapshot.appliance, roughness: 0.57, metalness: 0.01 },
  )
  // 接缝：机身与面板之间的深色分模线。
  withNativeMaterial(
    box(
      itemModelNode,
      [width * 0.98, height * 0.075, depth * 0.96],
      [0, -height * 0.735, 0],
      backgroundSettingsSnapshot.applianceDark,
      {
        rounded: false,
        roughness: 0.64,
      },
    ),
    'seam',
    { color: backgroundSettingsSnapshot.applianceDark, roughness: 0.64, metalness: 0.01 },
  )
  // 面板边框：与吊顶贴合的外圈。
  withNativeMaterial(
    box(
      itemModelNode,
      [width, height * 0.175, depth],
      [0, -height * 0.82, 0],
      backgroundSettingsSnapshot.applianceSoft,
      {
        radius: Math.min(width, height * 0.175, depth) * 0.2,
        roughness: 0.35,
      },
    ),
    'bezel',
    { color: backgroundSettingsSnapshot.applianceSoft, roughness: 0.35, metalness: 0.01 },
  )
  // 灯面：偏前（-Z 方向），自带微弱自发光，运行时靠它表现「正在照明」。
  withNativeMaterial(
    box(
      itemModelNode,
      [width * 0.94, height * 0.0925, depth * 0.46],
      [0, -height * 0.95375, -depth * 0.082],
      diffuserColor,
      {
        radius: Math.min(width * 0.94, height * 0.0925, depth * 0.46) * 0.2,
        roughness: 0.52,
        emissive: diffuserEmissive,
        emissiveIntensity: 0.35,
      },
    ),
    'diffuser',
    {
      color: diffuserColor,
      roughness: 0.52,
      metalness: 0.01,
      emissive: diffuserEmissive,
      emissiveIntensity: 0.35,
    },
  )
  // 送风口 / 回风口：两块凹槽，夹在灯面两侧。
  withNativeMaterial(
    box(itemModelNode, [width * 0.94, height * 0.044, depth * 0.29], [0, -height * 0.91, depth * 0.315], recessColor, {
      radius: Math.min(width * 0.94, height * 0.044, depth * 0.29) * 0.2,
      roughness: 0.76,
      metalness: 0.1,
    }),
    'recess',
    { color: recessColor, roughness: 0.76, metalness: 0.1 },
  )
  withNativeMaterial(
    box(itemModelNode, [width * 0.94, height * 0.044, depth * 0.13], [0, -height * 0.91, -depth * 0.4], recessColor, {
      radius: Math.min(width * 0.94, height * 0.044, depth * 0.13) * 0.2,
      roughness: 0.76,
      metalness: 0.1,
    }),
    'recess',
    { color: recessColor, roughness: 0.76, metalness: 0.1 },
  )
  // 百叶：每个风口 5 片薄板，间隔取风口进深的 1/5。
  for (const [zoneCenterZ, zoneDepth] of [
    [depth * 0.315, depth * 0.29],
    [-depth * 0.4, depth * 0.13],
  ]) {
    for (const louverOffset of [-0.34, -0.17, 0, 0.17, 0.34]) {
      withNativeMaterial(
        box(
          itemModelNode,
          [width * 0.94, height * 0.045, zoneDepth * 0.077],
          [0, -height * 0.962, zoneCenterZ + zoneDepth * louverOffset],
          louverColor,
          { rounded: false, roughness: 0.43, metalness: 0.24 },
        ),
        'louver',
        { color: louverColor, roughness: 0.43, metalness: 0.24 },
      )
    }
  }

  // 出风 / 散流位置按顶部安装面换算，供气流特效绑定（与上游字段名一致）。
  const outletY = -height - 0.005
  itemModelNode.userData.bathHeaterOutlet = {
    position: [0, outletY, depth * 0.315],
    width: width * 0.94,
  }
  itemModelNode.userData.bathHeaterDiffuser = {
    position: [0, outletY, -depth * 0.082],
    width: width * 0.94,
  }
  return true
}

/** 物品模型分派族：climate-security。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

export function buildLightingGlass(scope: ItemModelScope): boolean {
  const {
    itemModelNode,
    modelItem,
    itemWidth,
    depth,
    itemHeight,
    backgroundSettingsSnapshot,
    furnitureSoft,
    furnitureLight,
  } = scope

  if (modelItem.type === 'walllamp') {
    const walllampMountZ = -depth * 0.5 + 0.018,
      walllampBracketOptions = {
        rounded: false,
        metalness: 0.64,
        roughness: 0.22,
      }
    box(
      itemModelNode,
      [itemWidth * 0.68, itemHeight * 0.5, 0.035],
      [0, itemHeight * 0.52, walllampMountZ],
      backgroundSettingsSnapshot.furniture,
      {
        radius: 0.02,
        metalness: 0.18,
        roughness: 0.46,
      },
    )
    cyl(
      itemModelNode,
      [itemWidth * 0.11, itemWidth * 0.11, 0.035],
      [0, itemHeight * 0.57, walllampMountZ - 0.012],
      backgroundSettingsSnapshot.furnitureSoft,
      {
        segments: 24,
        rotationX: Math.PI / 2,
        metalness: 0.3,
        roughness: 0.34,
      },
    )
    box(
      itemModelNode,
      [0.04, itemHeight * 0.2, depth * 0.28],
      [0, itemHeight * 0.57, -depth * 0.3],
      backgroundSettingsSnapshot.furniture,
      {
        ...walllampBracketOptions,
        metalness: 0.18,
        roughness: 0.46,
      },
    )
    const walllampShadeMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(itemWidth * 0.3, itemWidth * 0.19, itemHeight * 0.38, 24, 1, true),
      new THREE.MeshStandardMaterial({
        color: furnitureLight,
        roughness: 0.3,
        metalness: 0.04,
        emissive: 16767386,
        emissiveIntensity: 0.24,
        side: THREE.DoubleSide,
      }),
    )
    walllampShadeMesh.position.set(0, itemHeight * 0.4, -depth * 0.16)
    walllampShadeMesh.castShadow = true
    walllampShadeMesh.receiveShadow = true
    itemModelNode.add(walllampShadeMesh)
    cyl(itemModelNode, [itemWidth * 0.15, itemWidth * 0.15, 0.025], [0, itemHeight * 0.19, -depth * 0.16], 16769707, {
      segments: 24,
      emissive: 16760156,
      emissiveIntensity: 0.38,
      roughness: 0.24,
    })
    return true
  } else if (modelItem.type === 'glasspartition') {
    const glasspartitionFrameWidth = Math.min(Math.max(itemWidth * 0.018, 0.018), 0.035),
      glasspartitionFrameDepth = Math.max(depth, 0.045),
      glasspartitionGlassWidth = Math.max(itemWidth - glasspartitionFrameWidth * 2.4, glasspartitionFrameWidth),
      glasspartitionGlassHeight = Math.max(itemHeight - glasspartitionFrameWidth * 2.4, glasspartitionFrameWidth),
      glasspartitionFrameOptions = {
        rounded: false,
        metalness: 0.58,
        roughness: 0.24,
        castShadow: false,
        receiveShadow: false,
      }
    box(
      itemModelNode,
      [glasspartitionGlassWidth, glasspartitionGlassHeight, Math.max(depth * 0.24, 0.012)],
      [0, itemHeight * 0.5, 0],
      backgroundSettingsSnapshot.glass,
      {
        rounded: false,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
        side: THREE.DoubleSide,
        metalness: 0.04,
        roughness: 0.08,
        castShadow: false,
        receiveShadow: false,
        renderOrder: 6,
      },
    )
    box(
      itemModelNode,
      [itemWidth, glasspartitionFrameWidth, glasspartitionFrameDepth],
      [0, glasspartitionFrameWidth * 0.5, 0],
      backgroundSettingsSnapshot.frame,
      glasspartitionFrameOptions,
    )
    box(
      itemModelNode,
      [itemWidth, glasspartitionFrameWidth, glasspartitionFrameDepth],
      [0, itemHeight - glasspartitionFrameWidth * 0.5, 0],
      backgroundSettingsSnapshot.frame,
      glasspartitionFrameOptions,
    )
    box(
      itemModelNode,
      [glasspartitionFrameWidth, itemHeight, glasspartitionFrameDepth],
      [-itemWidth * 0.5 + glasspartitionFrameWidth * 0.5, itemHeight * 0.5, 0],
      backgroundSettingsSnapshot.frame,
      glasspartitionFrameOptions,
    )
    box(
      itemModelNode,
      [glasspartitionFrameWidth, itemHeight, glasspartitionFrameDepth],
      [itemWidth * 0.5 - glasspartitionFrameWidth * 0.5, itemHeight * 0.5, 0],
      backgroundSettingsSnapshot.frame,
      glasspartitionFrameOptions,
    )
    for (const glasspartitionHingeX of [-itemWidth * 0.34, itemWidth * 0.34])
      box(
        itemModelNode,
        [glasspartitionFrameWidth * 1.7, glasspartitionFrameWidth * 2.2, glasspartitionFrameDepth * 1.18],
        [glasspartitionHingeX, glasspartitionFrameWidth * 1.3, 0],
        furnitureSoft,
        glasspartitionFrameOptions,
      )
    return true
  }
  return false
}

/** 物品模型分派族：living。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

export function buildShowerBasin(scope: ItemModelScope): boolean {
  const {
    itemModelNode,
    modelItem,
    itemWidth,
    depth,
    itemHeight,
    backgroundSettingsSnapshot,
    furniture,
    furnitureSoft,
    furnitureLight,
    furnitureDark,
  } = scope

  if (modelItem.type === 'shower') {
    const showerMetal = backgroundSettingsSnapshot.showerMetal ?? furnitureLight,
      showerRailZ = -depth * 0.42,
      showerRailBottomY = itemHeight * 0.13,
      showerRailTopY = itemHeight * 0.9,
      showerRailHeight = showerRailTopY - showerRailBottomY,
      showerMetalOptions = {
        rounded: false,
        metalness: 0.68,
        roughness: 0.22,
      }
    box(
      itemModelNode,
      [0.045, showerRailHeight, 0.045],
      [0, (showerRailBottomY + showerRailTopY) * 0.5, showerRailZ],
      showerMetal,
      showerMetalOptions,
    )
    for (const showerHingeY of [showerRailBottomY, itemHeight * 0.47, itemHeight * 0.78, showerRailTopY])
      box(itemModelNode, [0.085, 0.085, 0.065], [0, showerHingeY, showerRailZ], showerMetal, showerMetalOptions)
    for (const showerBracketY of [showerRailBottomY, showerRailTopY])
      cyl(
        itemModelNode,
        [itemWidth * 0.055, itemWidth * 0.055, 0.04],
        [0, showerBracketY, -depth * 0.47],
        showerMetal,
        {
          segments: 28,
          rotationX: Math.PI / 2,
          metalness: 0.7,
          roughness: 0.2,
        },
      )
    const showerHeadY = itemHeight * 0.12
    box(
      itemModelNode,
      [itemWidth * 0.36, 0.065, 0.065],
      [0, showerHeadY, showerRailZ + depth * 0.08],
      showerMetal,
      showerMetalOptions,
    )
    for (const showerHeadX of [-itemWidth * 0.2, itemWidth * 0.2]) {
      cyl(
        itemModelNode,
        [itemWidth * 0.055, itemWidth * 0.055, 0.045],
        [showerHeadX, showerHeadY, -depth * 0.45],
        showerMetal,
        {
          segments: 28,
          rotationX: Math.PI / 2,
          metalness: 0.7,
          roughness: 0.2,
        },
      )
      box(
        itemModelNode,
        [0.05, 0.05, depth * 0.13],
        [showerHeadX, showerHeadY, showerRailZ + depth * 0.01],
        showerMetal,
        showerMetalOptions,
      )
    }
    box(
      itemModelNode,
      [0.045, itemHeight * 0.12, 0.045],
      [0, showerHeadY - itemHeight * 0.045, showerRailZ + depth * 0.13],
      showerMetal,
      showerMetalOptions,
    )
    const showerRailTopPoint = new THREE.Vector3(0, showerRailTopY, showerRailZ),
      showerHeadPoint = new THREE.Vector3(0, itemHeight * 0.76, depth * 0.08),
      showerSpoutDeltaY = showerHeadPoint.y - showerRailTopPoint.y,
      showerSpoutDeltaZ = showerHeadPoint.z - showerRailTopPoint.z,
      showerSpoutLength = Math.hypot(showerSpoutDeltaY, showerSpoutDeltaZ),
      showerSpoutMesh = box(
        itemModelNode,
        [0.055, showerSpoutLength, 0.055],
        [0, (showerRailTopPoint.y + showerHeadPoint.y) * 0.5, (showerRailTopPoint.z + showerHeadPoint.z) * 0.5],
        showerMetal,
        showerMetalOptions,
      )
    showerSpoutMesh.rotation.x = Math.atan2(showerSpoutDeltaZ, showerSpoutDeltaY)
    box(
      itemModelNode,
      [0.055, itemHeight * 0.13, 0.055],
      [0, itemHeight * 0.705, showerHeadPoint.z],
      showerMetal,
      showerMetalOptions,
    )
    box(
      itemModelNode,
      [itemWidth * 0.34, 0.035, depth * 0.3],
      [0, itemHeight * 0.64, showerHeadPoint.z + depth * 0.03],
      showerMetal,
      {
        rounded: false,
        metalness: 0.64,
        roughness: 0.24,
      },
    )
    return true
  } else if (modelItem.type === 'basin') {
    box(itemModelNode, [itemWidth * 0.92, itemHeight * 0.72, depth * 0.9], [0, itemHeight * 0.36, 0], furniture)
    box(itemModelNode, [itemWidth, 0.065, depth], [0, itemHeight * 0.75, 0], furnitureLight, {
      roughness: 0.3,
    })
    cyl(itemModelNode, [itemWidth * 0.25, itemWidth * 0.21, 0.08], [0, itemHeight * 0.8, depth * 0.02], furnitureSoft, {
      roughness: 0.28,
    })
    cyl(itemModelNode, [0.018, 0.018, itemHeight * 0.2], [0, itemHeight * 0.9, -depth * 0.2], furnitureDark, {
      metalness: 0.78,
      roughness: 0.18,
    })
    cyl(itemModelNode, [0.018, 0.018, depth * 0.2], [0, itemHeight * 0.99, -depth * 0.11], furnitureDark, {
      rotationX: Math.PI / 2,
      metalness: 0.78,
      roughness: 0.18,
    })
    box(itemModelNode, [0.012, itemHeight * 0.62, depth * 0.02], [0, itemHeight * 0.34, depth * 0.46], furnitureDark, {
      rounded: false,
    })
    const basinMirrorTopY = itemHeight * 1.05,
      basinMirrorWidth = itemWidth * 0.72,
      basinMirrorHeight = 0.72,
      basinMirrorZ = -depth * 0.46
    box(
      itemModelNode,
      [basinMirrorWidth, basinMirrorHeight, 0.018],
      [0, basinMirrorTopY + basinMirrorHeight * 0.5, basinMirrorZ],
      backgroundSettingsSnapshot.glass,
      {
        rounded: false,
        transparent: true,
        opacity: 0.46,
        depthWrite: false,
        metalness: 0.26,
        roughness: 0.12,
        castShadow: false,
        renderOrder: 6,
      },
    )
    box(itemModelNode, [basinMirrorWidth + 0.055, 0.035, 0.045], [0, basinMirrorTopY, basinMirrorZ], furnitureDark, {
      metalness: 0.35,
    })
    box(
      itemModelNode,
      [basinMirrorWidth + 0.055, 0.035, 0.045],
      [0, basinMirrorTopY + basinMirrorHeight, basinMirrorZ],
      furnitureDark,
      {
        metalness: 0.35,
      },
    )
    box(
      itemModelNode,
      [0.035, basinMirrorHeight, 0.045],
      [-basinMirrorWidth * 0.5, basinMirrorTopY + basinMirrorHeight * 0.5, basinMirrorZ],
      furnitureDark,
      {
        metalness: 0.35,
      },
    )
    box(
      itemModelNode,
      [0.035, basinMirrorHeight, 0.045],
      [basinMirrorWidth * 0.5, basinMirrorTopY + basinMirrorHeight * 0.5, basinMirrorZ],
      furnitureDark,
      {
        metalness: 0.35,
      },
    )
    return true
  }
  return false
}

/** 物品模型分派族：storage-lower。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */
