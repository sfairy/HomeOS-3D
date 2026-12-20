import { box, cyl } from './mesh-shorthand'
import { buildPressProfile } from './models'
import * as THREE from '/static/vendor/three/0.187.0/three.module.min.js'
import { addSecurityModel } from '../loaders/security-models'
import { clamp } from '../plan/geometry'
import { addFurnitureAssembly } from './batching'
import {
  applianceItemTypeSet,
  itemTypeCatalog,
  lampItemTypeSet,
  roundTableTypeSet,
  stairItemTypeSet,
  stairStepCount,
} from './item-catalog'
import { isTurntableRoundTable } from '../editor-ui/naming'
import { TV_FLOOR_STAND, computeTelevisionProportions, tvFloorStandLegs, tvScreenLayout } from './models'
import { ALL_ITEM_MODELS } from '../loaders/studio-external-models'
import { needsExternalModelAsset } from '../loaders/external-models/all-item-models'
import { addChargingPadModel } from './models'
import { buildPillarSolidGeometry, normalizePillarShape } from './item-posture'
import { setWallGradientHeight } from '../materials/wall'
import { tagMaterialThemeSlot } from '../materials/material-theme-batches'
import { beamCapGeometry, beamSideGeometry, pillarBeamJoint } from '../plan/structure-geometry'
import { activeNaturalWoodLibrary } from '../materials/natural-wood/model-theme'
import { createNativeDeviceMaterial } from '../materials/natural-wood/native-materials'

/** 物品模型分派族：bath。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

function buildBath(scope: ItemModelScope): boolean {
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
    ;(toiletBaseMesh.castShadow = true), (toiletBaseMesh.receiveShadow = true), itemModelNode.add(toiletBaseMesh)
    const toiletSeatShape = new THREE.Shape()
    toiletSeatShape.moveTo(-itemWidth * 0.46, -depth * 0.44),
      toiletSeatShape.lineTo(itemWidth * 0.46, -depth * 0.44),
      toiletSeatShape.bezierCurveTo(itemWidth * 0.49, -depth * 0.05, itemWidth * 0.49, depth * 0.29, 0, depth * 0.47),
      toiletSeatShape.bezierCurveTo(
        -itemWidth * 0.49,
        depth * 0.29,
        -itemWidth * 0.49,
        -depth * 0.05,
        -itemWidth * 0.46,
        -depth * 0.44,
      ),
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
    ;(toiletSeatMesh.rotation.x = Math.PI / 2),
      toiletSeatMesh.position.set(0, itemHeight * 0.82, 0),
      (toiletSeatMesh.castShadow = true),
      (toiletSeatMesh.receiveShadow = true),
      itemModelNode.add(toiletSeatMesh),
      box(
        itemModelNode,
        [itemWidth * 0.9, itemHeight * 0.095, depth * 0.2],
        [0, itemHeight * 0.775, -depth * 0.34],
        furnitureLight,
        {
          radius: Math.min(itemWidth, depth) * 0.035,
          roughness: 0.36,
        },
      ),
      box(
        itemModelNode,
        [0.016, itemHeight * 0.38, 0.024],
        [-itemWidth * 0.42, itemHeight * 0.38, -depth * 0.18],
        furnitureDark,
        {
          rounded: false,
          roughness: 0.46,
        },
      ),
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
    }),
      box(
        itemModelNode,
        [itemWidth * 0.28, itemHeight * 0.12, depth * 0.58],
        [-itemWidth * 0.34, itemHeight * 0.66, 0],
        furnitureSoft,
        {
          radius: Math.min(itemWidth, depth) * 0.035,
          roughness: 0.4,
        },
      ),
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
    ;(squattoiletTrapMesh.scale.z = 1.75),
      (squattoiletTrapMesh.position.y = itemHeight * 0.67),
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
    urinalBowlMesh.scale.set(0.9, 1.1, 0.62),
      (urinalBowlMesh.rotation.x = Math.PI),
      urinalBowlMesh.position.set(0, itemHeight * 0.53, depth * 0.17),
      itemModelNode.add(urinalBowlMesh),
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
    ),
      box(
        itemModelNode,
        [itemWidth, bathtubInnerHeight, bathtubWallThickness],
        [0, bathtubInnerHeight * 0.5, -depth * 0.5 + bathtubWallThickness * 0.5],
        furnitureLight,
        {
          radius: bathtubWallThickness * 0.5,
          roughness: 0.34,
        },
      ),
      box(
        itemModelNode,
        [itemWidth, bathtubInnerHeight, bathtubWallThickness],
        [0, bathtubInnerHeight * 0.5, depth * 0.5 - bathtubWallThickness * 0.5],
        furnitureLight,
        {
          radius: bathtubWallThickness * 0.5,
          roughness: 0.34,
        },
      ),
      box(
        itemModelNode,
        [bathtubWallThickness, bathtubInnerHeight, bathtubInnerDepth],
        [-itemWidth * 0.5 + bathtubWallThickness * 0.5, bathtubInnerHeight * 0.5, 0],
        furnitureLight,
        {
          radius: bathtubWallThickness * 0.5,
          roughness: 0.34,
        },
      ),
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
    ),
      box(
        itemModelNode,
        [itemWidth, bathtubRimHeight, bathtubWallThickness],
        [0, bathtubRimY, depth * 0.5 - bathtubWallThickness * 0.5],
        furnitureLight,
        {
          radius: bathtubWallThickness * 0.45,
          roughness: 0.29,
        },
      ),
      box(
        itemModelNode,
        [bathtubWallThickness, bathtubRimHeight, bathtubInnerDepth],
        [-itemWidth * 0.5 + bathtubWallThickness * 0.5, bathtubRimY, 0],
        furnitureLight,
        {
          radius: bathtubWallThickness * 0.45,
          roughness: 0.29,
        },
      ),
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
    ),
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

function buildBoiler(scope: ItemModelScope): boolean {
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
const BATH_HEATER_SIZE = Object.freeze({ width: 0.6, depth: 0.3, height: 0.1 })

/** 物品模型分派族：bath-heater（`pb` 移植）。 */
function buildBathHeater(scope: ItemModelScope): boolean {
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

function buildClimateSecurity(scope: ItemModelScope): boolean {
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

  if (modelItem.type === 'wallac') {
    box(itemModelNode, [itemWidth, itemHeight, depth], [0, itemHeight * 0.5, 0], furnitureLight, {
      roughness: 0.46,
    }),
      box(
        itemModelNode,
        [itemWidth * 0.9, itemHeight * 0.08, depth * 0.18],
        [0, itemHeight * 0.18, depth * 0.46],
        furnitureDark,
        {
          rounded: false,
          roughness: 0.3,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.12, itemHeight * 0.08, depth * 0.05],
        [itemWidth * 0.34, itemHeight * 0.68, depth * 0.51],
        furnitureSoft,
        {
          rounded: false,
          emissive: furnitureSoft,
          emissiveIntensity: 0.18,
        },
      )
    return true
  } else if (modelItem.type === 'floorac') {
    cyl(itemModelNode, [itemWidth * 0.46, itemWidth * 0.48, itemHeight], [0, itemHeight * 0.5, 0], furnitureLight, {
      segments: 32,
      roughness: 0.48,
    }),
      box(
        itemModelNode,
        [itemWidth * 0.5, itemHeight * 0.42, 0.025],
        [0, itemHeight * 0.68, depth * 0.48],
        furnitureDark,
        {
          rounded: false,
          roughness: 0.3,
        },
      )
    for (const flooracVaneRatio of [0.58, 0.68, 0.78])
      box(
        itemModelNode,
        [itemWidth * 0.36, 0.012, 0.006],
        [0, itemHeight * flooracVaneRatio, depth * 0.505],
        furnitureDark,
        {
          rounded: false,
          roughness: 0.42,
        },
      )
    return true
  } else if (modelItem.type === 'robotvacuum') {
    box(itemModelNode, [itemWidth * 0.82, 0.035, depth * 0.92], [0, 0.018, 0], furnitureSoft, {
      radius: Math.min(itemWidth, depth) * 0.05,
      roughness: 0.58,
    }),
      box(
        itemModelNode,
        [itemWidth * 0.68, itemHeight * 0.82, depth * 0.48],
        [0, itemHeight * 0.47, -depth * 0.23],
        furnitureLight,
        {
          radius: Math.min(itemWidth, depth) * 0.12,
          roughness: 0.48,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.44, itemHeight * 0.16, 0.03],
        [0, itemHeight * 0.2, depth * 0.02],
        furnitureSoft,
        {
          radius: Math.min(itemWidth, depth) * 0.04,
          roughness: 0.42,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.34, itemHeight * 0.07, 0.035],
        [0, itemHeight * 0.14, depth * 0.04],
        furnitureDark,
        {
          radius: Math.min(itemWidth, depth) * 0.025,
          roughness: 0.28,
        },
      ),
      cyl(
        itemModelNode,
        [itemWidth * 0.31, itemWidth * 0.32, itemHeight * 0.12],
        [0, itemHeight * 0.07, depth * 0.2],
        furnitureLight,
        {
          segments: 32,
          roughness: 0.42,
        },
      ),
      cyl(
        itemModelNode,
        [itemWidth * 0.085, itemWidth * 0.09, itemHeight * 0.055],
        [-itemWidth * 0.08, itemHeight * 0.16, depth * 0.15],
        furnitureSoft,
        {
          segments: 24,
          roughness: 0.34,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.36, itemHeight * 0.045, 0.025],
        [0, itemHeight * 0.08, depth * 0.52],
        furnitureDark,
        {
          radius: Math.min(itemWidth, depth) * 0.025,
          roughness: 0.24,
        },
      )
    return true
  } else if (modelItem.type === 'camera' || modelItem.type === 'presence') {
    addSecurityModel(THREE, itemModelNode, modelItem, backgroundSettingsSnapshot)
    return true
  } else if (modelItem.type === 'nas') {
    const applianceSoft = backgroundSettingsSnapshot.applianceSoft ?? furnitureSoft,
      applianceDark = backgroundSettingsSnapshot.applianceDark ?? furnitureDark
    box(
      itemModelNode,
      [itemWidth, itemHeight * 0.94, depth * 0.94],
      [0, itemHeight * 0.53, -depth * 0.03],
      applianceSoft,
      {
        radius: Math.min(itemWidth, itemHeight, depth) * 0.025,
        roughness: 0.82,
      },
    ),
      box(
        itemModelNode,
        [itemWidth * 0.94, itemHeight * 0.84, depth * 0.04],
        [0, itemHeight * 0.52, depth * 0.46],
        applianceDark,
        {
          rounded: false,
          roughness: 0.82,
        },
      )
    for (const nasDriveOffset of [-0.34, -0.14, 0.06, 0.26])
      box(
        itemModelNode,
        [itemWidth * 0.18, itemHeight * 0.71, depth * 0.02],
        [itemWidth * nasDriveOffset, itemHeight * 0.52, depth * 0.49],
        applianceDark,
        {
          rounded: false,
          roughness: 0.82,
        },
      ),
        box(
          itemModelNode,
          [itemWidth * 0.11, itemHeight * 0.035, depth * 0.01],
          [itemWidth * nasDriveOffset, itemHeight * 0.38, depth * 0.495],
          applianceSoft,
          {
            rounded: false,
            roughness: 0.82,
          },
        )
    for (const nasFootX of [-0.38, 0.38])
      for (const nasFootZ of [-0.33, 0.33])
        box(
          itemModelNode,
          [itemWidth * 0.12, itemHeight * 0.06, depth * 0.12],
          [itemWidth * nasFootX, itemHeight * 0.03, depth * nasFootZ],
          applianceDark,
          {
            rounded: false,
          },
        )
    ;(box(
      itemModelNode,
      [itemWidth * 0.016, itemHeight * 0.022, depth * 0.01],
      [itemWidth * 0.44, itemHeight * 0.82, depth * 0.495],
      8702858,
      {
        rounded: false,
        emissive: 6798195,
        emissiveIntensity: 0.5,
      },
    ).userData.nasIndicator = true),
      (itemModelNode.userData.nasStatusAnchor = [itemWidth * 0.44, itemHeight * 0.82, depth * 0.5])
    return true
  } else if (modelItem.type === 'airpurifier') {
    const airpurifierBodyRadius = Math.min(itemWidth, depth) * 0.47
    cyl(
      itemModelNode,
      [airpurifierBodyRadius * 0.96, airpurifierBodyRadius, itemHeight * 0.92],
      [0, itemHeight * 0.46, 0],
      furnitureLight,
      {
        segments: 36,
        roughness: 0.5,
      },
    ),
      cyl(
        itemModelNode,
        [airpurifierBodyRadius * 0.92, airpurifierBodyRadius * 0.92, itemHeight * 0.055],
        [0, itemHeight * 0.965, 0],
        furnitureDark,
        {
          segments: 36,
          metalness: 0.18,
          roughness: 0.3,
        },
      ),
      cyl(
        itemModelNode,
        [airpurifierBodyRadius * 0.62, airpurifierBodyRadius * 0.62, itemHeight * 0.012],
        [0, itemHeight * 0.998, 0],
        furnitureDark,
        {
          segments: 32,
          metalness: 0.12,
          roughness: 0.48,
        },
      )
    return true
  }
  return false
}

/** 物品模型分派族：decor。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

function buildDecor(scope: ItemModelScope): boolean {
  const {
    addRugMeshes,
    itemModelNode,
    modelItem,
    itemWidth,
    depth,
    itemHeight,
    backgroundSettingsSnapshot,
    furniture,
    furnitureSoft,
    furnitureDark,
  } = scope

  if (modelItem.type === 'rug') {
    if (!addRugMeshes(itemModelNode, modelItem, furniture, furnitureSoft)) {
      const rugPileThickness = clamp(itemHeight, 0.004, 0.018)
      box(itemModelNode, [itemWidth, rugPileThickness, depth], [0, rugPileThickness * 0.5, 0], furniture, {
        radius: Math.min(itemWidth, depth) * 0.018,
        roughness: 1,
        metalness: 0,
        castShadow: false,
        receiveShadow: true,
      })
      const modelShadowIdsRugInsetMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(itemWidth * 0.88, depth * 0.84),
        new THREE.MeshStandardMaterial({
          color: furnitureSoft,
          roughness: 1,
          metalness: 0,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -4,
        }),
      )
      ;(modelShadowIdsRugInsetMesh.rotation.x = -Math.PI / 2),
        (modelShadowIdsRugInsetMesh.position.y = rugPileThickness + 0.001),
        (modelShadowIdsRugInsetMesh.castShadow = false),
        (modelShadowIdsRugInsetMesh.receiveShadow = true),
        (modelShadowIdsRugInsetMesh.renderOrder = 1),
        itemModelNode.add(modelShadowIdsRugInsetMesh)
    }
    return true
  } else if (modelItem.type === 'tvstand') {
    box(itemModelNode, [itemWidth, itemHeight * 0.76, depth], [0, itemHeight * 0.42, 0], furniture)
    const tvstandTopThickness = itemHeight * 0.08,
      tvstandTopY = itemHeight * 0.8
    box(
      itemModelNode,
      [itemWidth * 0.98, tvstandTopThickness, depth],
      [0, tvstandTopY + tvstandTopThickness * 0.5, 0],
      furnitureSoft,
    ),
      box(
        itemModelNode,
        [0.018, itemHeight * 0.58, depth * 1.01],
        [0, itemHeight * 0.43, depth * 0.01],
        furnitureDark,
        {
          rounded: false,
        },
      ),
      box(itemModelNode, [itemWidth * 0.91, 0.015, depth * 1.01], [0, itemHeight * 0.43, depth * 0.01], furnitureDark, {
        rounded: false,
      })
    for (const tvstandFootOffset of [-0.4, 0.4])
      box(
        itemModelNode,
        [0.055, itemHeight * 0.2, 0.055],
        [itemWidth * tvstandFootOffset, itemHeight * 0.1, 0],
        furnitureDark,
        {
          metalness: 0.32,
        },
      )
    return true
  } else if (modelItem.type === 'floorlamp') {
    const floorLampBody = backgroundSettingsSnapshot.floorLampBody ?? furnitureDark,
      floorLampSoftBody = backgroundSettingsSnapshot.floorLampBody ?? furnitureSoft,
      floorlampBaseX = -itemWidth * 0.34,
      floorlampShadeX = itemWidth * 0.31,
      floorlampBaseRadius = Math.min(itemWidth * 0.13, depth * 0.34),
      floorlampShadeRadius = Math.min(itemWidth * 0.18, depth * 0.46),
      floorlampShadeHeight = itemHeight * 0.115,
      floorlampShadeY = itemHeight * 0.76,
      floorlampShadeTopY = floorlampShadeY + floorlampShadeHeight
    cyl(
      itemModelNode,
      [floorlampBaseRadius * 0.82, floorlampBaseRadius, 0.045],
      [floorlampBaseX, 0.0225, 0],
      floorLampBody,
      {
        segments: 32,
        metalness: 0.38,
        roughness: 0.3,
      },
    )
    const floorlampTubeCurve = new THREE.CubicBezierCurve3(
        new THREE.Vector3(floorlampBaseX, 0.045, 0),
        new THREE.Vector3(floorlampBaseX, itemHeight * 0.72, 0),
        new THREE.Vector3(itemWidth * 0.02, itemHeight * 1.01, 0),
        new THREE.Vector3(floorlampShadeX, floorlampShadeTopY, 0),
      ),
      floorlampTubeMesh = new THREE.Mesh(
        new THREE.TubeGeometry(floorlampTubeCurve, 48, Math.max(0.012, itemWidth * 0.012), 8, false),
        new THREE.MeshStandardMaterial({
          color: floorLampBody,
          roughness: 0.3,
          metalness: 0.48,
        }),
      )
    ;(floorlampTubeMesh.castShadow = true), itemModelNode.add(floorlampTubeMesh)
    const floorlampShadeMesh = new THREE.Mesh(
      new THREE.SphereGeometry(floorlampShadeRadius, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({
        color: floorLampSoftBody,
        roughness: 0.62,
        metalness: 0.04,
      }),
    )
    floorlampShadeMesh.scale.set(1, floorlampShadeHeight / floorlampShadeRadius, 1),
      floorlampShadeMesh.position.set(floorlampShadeX, floorlampShadeY, 0),
      (floorlampShadeMesh.castShadow = true),
      itemModelNode.add(floorlampShadeMesh),
      cyl(
        itemModelNode,
        [floorlampShadeRadius * 0.94, floorlampShadeRadius * 0.98, 0.025],
        [floorlampShadeX, floorlampShadeY, 0],
        backgroundSettingsSnapshot.floorLampBody ? backgroundSettingsSnapshot.applianceSoft : furnitureDark,
        {
          segments: 32,
          metalness: 0.12,
          roughness: 0.5,
        },
      ),
      cyl(
        itemModelNode,
        [Math.max(0.018, itemWidth * 0.014), Math.max(0.022, itemWidth * 0.018), 0.045],
        [floorlampShadeX, floorlampShadeTopY + 0.012, 0],
        floorLampBody,
        {
          segments: 20,
          metalness: 0.42,
          roughness: 0.28,
        },
      )
    return true
  } else if (modelItem.type === 'plant') {
    cyl(
      itemModelNode,
      [itemWidth * 0.25, itemWidth * 0.21, itemHeight * 0.22],
      [0, itemHeight * 0.11, 0],
      furnitureSoft,
      {
        segments: 24,
        roughness: 0.82,
      },
    ),
      cyl(itemModelNode, [itemWidth * 0.22, itemWidth * 0.22, 0.035], [0, itemHeight * 0.22, 0], furnitureDark, {
        segments: 24,
        roughness: 0.96,
      })
    const plantLeafBranches = [
      [
        new THREE.Vector3(0, itemHeight * 0.21, 0),
        new THREE.Vector3(-itemWidth * 0.06, itemHeight * 0.58, 0),
        new THREE.Vector3(-itemWidth * 0.27, itemHeight * 0.78, 0),
      ],
      [
        new THREE.Vector3(itemWidth * 0.03, itemHeight * 0.21, 0),
        new THREE.Vector3(itemWidth * 0.06, itemHeight * 0.64, 0),
        new THREE.Vector3(itemWidth * 0.12, itemHeight * 0.94, 0),
      ],
      [
        new THREE.Vector3(0, itemHeight * 0.28, 0),
        new THREE.Vector3(itemWidth * 0.18, itemHeight * 0.62, 0),
        new THREE.Vector3(itemWidth * 0.31, itemHeight * 0.79, 0),
      ],
    ]
    for (const plantLeafBranch of plantLeafBranches) {
      const plantLeafTubeMesh = new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(plantLeafBranch), 20, 0.014, 7, false),
        new THREE.MeshStandardMaterial({
          color: furnitureDark,
          roughness: 0.86,
        }),
      )
      ;(plantLeafTubeMesh.castShadow = true), itemModelNode.add(plantLeafTubeMesh)
    }
    const plantBerryAnchorPoints = [
      [-0.27, 0.78, 0],
      [-0.1, 0.61, 0.02],
      [0.12, 0.94, 0],
      [0.31, 0.79, 0],
      [0.18, 0.63, -0.02],
      [0.02, 0.46, 0.03],
    ]
    for (const [plantBerryX, plantBerryY, plantBerryZ] of plantBerryAnchorPoints)
      for (let plantBerryIndex = 0; plantBerryIndex < 5; plantBerryIndex += 1) {
        const plantBerryAngle = (plantBerryIndex / 5) * Math.PI * 2,
          plantBerryMesh = new THREE.Mesh(
            new THREE.SphereGeometry(0.5, 10, 6),
            new THREE.MeshStandardMaterial({
              color: plantBerryIndex % 2 ? 7835779 : 6257261,
              roughness: 0.9,
            }),
          ),
          plantWarmWoodScale = backgroundSettingsSnapshot.warmWood ? 1.85 : 1
        plantBerryMesh.scale.set(
          itemWidth * 0.045 * plantWarmWoodScale,
          itemHeight * 0.085 * plantWarmWoodScale,
          depth * 0.025 * plantWarmWoodScale,
        ),
          plantBerryMesh.position.set(
            itemWidth * plantBerryX + Math.cos(plantBerryAngle) * itemWidth * 0.08,
            itemHeight * plantBerryY + Math.sin(plantBerryAngle) * itemHeight * 0.035,
            depth * plantBerryZ + Math.sin(plantBerryAngle) * depth * 0.06,
          ),
          (plantBerryMesh.rotation.z = plantBerryAngle - Math.PI / 2),
          (plantBerryMesh.rotation.y = plantBerryAngle * 0.6),
          (plantBerryMesh.castShadow = true),
          itemModelNode.add(plantBerryMesh)
      }
    return true
  }
  return false
}

export const ITEM_MODEL_FAMILIES: ReadonlyArray<ItemModelFamily> = [
  buildMisc,
  buildLiving,
  buildStorageLower,
  buildStorageUpper,
  buildKitchen,
  buildWaterTea,
  buildLaundry,
  buildClimateSecurity,
  buildMediaBath,
  buildWorkspace,
  buildBath,
  buildBoiler,
  buildBathHeater,
  buildLightingGlass,
  buildShowerBasin,
  buildDecor,
]

/** 物品模型分派族：kitchen。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

function buildKitchen(scope: ItemModelScope): boolean {
  const {
    itemModelNode,
    modelItem,
    itemWidth,
    depth,
    itemHeight,
    furniture,
    furnitureSoft,
    furnitureLight,
    furnitureDark,
  } = scope

  if (['kitchenbase', 'kitchensink', 'kitchencooktop'].includes(modelItem.type)) {
    const kitchenToeKickHeight = itemHeight * 0.1,
      kitchenCounterThickness = itemHeight * 0.07,
      kitchenBodyHeight = itemHeight - kitchenToeKickHeight - kitchenCounterThickness,
      kitchenBodyCenterY = kitchenToeKickHeight + kitchenBodyHeight * 0.5
    box(
      itemModelNode,
      [itemWidth * 0.96, kitchenToeKickHeight, depth * 0.8],
      [0, kitchenToeKickHeight * 0.5, -depth * 0.06],
      furnitureDark,
      {
        rounded: false,
        roughness: 0.52,
      },
    ),
      box(itemModelNode, [itemWidth, kitchenBodyHeight, depth], [0, kitchenBodyCenterY, 0], furniture, {
        rounded: false,
        roughness: 0.58,
      }),
      box(
        itemModelNode,
        [itemWidth * 1.02, kitchenCounterThickness, depth * 1.04],
        [0, itemHeight - kitchenCounterThickness * 0.5, 0],
        furnitureLight,
        {
          rounded: false,
          roughness: 0.42,
        },
      )
    const kitchenDoorCount = Math.max(2, Math.min(6, Math.round(itemWidth / 0.6))),
      kitchenDoorWidth = itemWidth / kitchenDoorCount
    for (let kitchenDoorIndex = 0; kitchenDoorIndex < kitchenDoorCount; kitchenDoorIndex += 1) {
      const kitchenDoorX = -itemWidth * 0.5 + kitchenDoorWidth * (kitchenDoorIndex + 0.5)
      box(
        itemModelNode,
        [kitchenDoorWidth * 0.92, kitchenBodyHeight * 0.9, 0.025],
        [kitchenDoorX, kitchenBodyCenterY, depth * 0.515],
        furnitureSoft,
        {
          rounded: false,
          roughness: 0.46,
        },
      ),
        box(
          itemModelNode,
          [kitchenDoorWidth * 0.28, 0.022, 0.03],
          [kitchenDoorX, kitchenToeKickHeight + kitchenBodyHeight * 0.83, depth * 0.535],
          furnitureDark,
          {
            rounded: false,
            metalness: 0.28,
            roughness: 0.3,
          },
        )
    }
    if (modelItem.type === 'kitchensink')
      box(itemModelNode, [itemWidth * 0.42, 0.025, depth * 0.52], [0, itemHeight + 0.008, 0], furnitureDark, {
        rounded: false,
        metalness: 0.42,
        roughness: 0.28,
      }),
        box(itemModelNode, [itemWidth * 0.34, 0.02, depth * 0.4], [0, itemHeight + 0.022, 0], furnitureSoft, {
          rounded: false,
          metalness: 0.18,
          roughness: 0.34,
        }),
        cyl(
          itemModelNode,
          [0.018, 0.018, itemHeight * 0.22],
          [itemWidth * 0.22, itemHeight + itemHeight * 0.11, -depth * 0.17],
          furnitureDark,
          {
            segments: 20,
            metalness: 0.65,
            roughness: 0.2,
          },
        ),
        box(
          itemModelNode,
          [itemWidth * 0.16, 0.035, 0.035],
          [itemWidth * 0.14, itemHeight + itemHeight * 0.2, -depth * 0.17],
          furnitureDark,
          {
            rounded: false,
            metalness: 0.65,
            roughness: 0.2,
          },
        )
    else {
      if (modelItem.type === 'kitchencooktop') {
        box(itemModelNode, [itemWidth * 0.48, 0.025, depth * 0.55], [0, itemHeight + 0.008, 0], furnitureDark, {
          rounded: false,
          metalness: 0.32,
          roughness: 0.25,
        })
        for (const kitchenBurnerX of [-itemWidth * 0.13, itemWidth * 0.13])
          for (const kitchenBurnerZ of [-depth * 0.14, depth * 0.14])
            cyl(
              itemModelNode,
              [itemWidth * 0.06, itemWidth * 0.06, 0.018],
              [kitchenBurnerX, itemHeight + 0.028, kitchenBurnerZ],
              furnitureSoft,
              {
                segments: 28,
                metalness: 0.42,
                roughness: 0.26,
              },
            ),
              cyl(
                itemModelNode,
                [itemWidth * 0.025, itemWidth * 0.025, 0.025],
                [kitchenBurnerX, itemHeight + 0.045, kitchenBurnerZ],
                furnitureDark,
                {
                  segments: 24,
                  metalness: 0.5,
                  roughness: 0.22,
                },
              )
      }
    }
    return true
  } else if (modelItem.type === 'fridge') {
    if (
      (box(itemModelNode, [itemWidth, itemHeight, depth], [0, itemHeight / 2, 0], furnitureLight, {
        metalness: 0.18,
        roughness: 0.5,
      }),
      modelItem.fridgeStyle === 'double')
    ) {
      const fridgeDoorZ = depth * 0.5,
        fridgeDoorThickness = Math.min(0.025, depth * 0.04)
      box(
        itemModelNode,
        [itemWidth * 0.96, itemHeight * 0.96, fridgeDoorThickness],
        [0, itemHeight * 0.5, fridgeDoorZ],
        furnitureDark,
        {
          rounded: false,
          roughness: 0.65,
        },
      )
      for (const fridgeDoorSide of [-1, 1])
        box(
          itemModelNode,
          [itemWidth * 0.466, itemHeight * 0.945, fridgeDoorThickness],
          [fridgeDoorSide * itemWidth * 0.239, itemHeight * 0.5, fridgeDoorZ + fridgeDoorThickness * 0.65],
          furnitureLight,
          {
            metalness: 0.22,
            roughness: 0.42,
          },
        ),
          box(
            itemModelNode,
            [Math.min(0.018, itemWidth * 0.024), itemHeight * 0.3, 0.028],
            [fridgeDoorSide * itemWidth * 0.055, itemHeight * 0.56, fridgeDoorZ + fridgeDoorThickness * 1.3],
            furnitureDark,
            {
              metalness: 0.65,
              roughness: 0.3,
            },
          )
    } else
      box(itemModelNode, [itemWidth * 0.88, 0.018, depth * 1.01], [0, itemHeight * 0.42, depth * 0.01], furnitureDark, {
        metalness: 0.5,
      }),
        box(
          itemModelNode,
          [0.025, itemHeight * 0.27, 0.035],
          [itemWidth * 0.35, itemHeight * 0.65, depth * 0.515],
          furnitureDark,
          {
            metalness: 0.7,
          },
        )
    return true
  } else if (modelItem.type === 'storagewaterheater') {
    const waterheaterTankRadius = Math.min(depth * 0.43, itemHeight * 0.44),
      waterheaterTankY = itemHeight * 0.52
    box(
      itemModelNode,
      [itemWidth * 0.78, itemHeight * 0.12, depth * 0.22],
      [0, itemHeight * 0.1, -depth * 0.36],
      furnitureDark,
      {
        rounded: false,
        metalness: 0.55,
        roughness: 0.3,
      },
    ),
      cyl(
        itemModelNode,
        [waterheaterTankRadius, waterheaterTankRadius, itemWidth * 0.82],
        [0, waterheaterTankY, 0],
        furnitureLight,
        {
          segments: 36,
          rotationZ: Math.PI / 2,
          metalness: 0.2,
          roughness: 0.42,
        },
      )
    for (const waterheaterPipeX of [-itemWidth * 0.43, itemWidth * 0.43])
      cyl(
        itemModelNode,
        [waterheaterTankRadius * 1.03, waterheaterTankRadius * 1.03, 0.025],
        [waterheaterPipeX, waterheaterTankY, 0],
        furnitureSoft,
        {
          segments: 36,
          rotationZ: Math.PI / 2,
          metalness: 0.28,
          roughness: 0.34,
        },
      )
    box(
      itemModelNode,
      [itemWidth * 0.31, itemHeight * 0.23, 0.026],
      [0, itemHeight * 0.51, depth * 0.44],
      furnitureDark,
      {
        rounded: false,
        metalness: 0.18,
        roughness: 0.25,
      },
    ),
      box(itemModelNode, [itemWidth * 0.16, itemHeight * 0.045, 0.018], [0, itemHeight * 0.58, depth * 0.46], 7706534, {
        rounded: false,
        emissive: 7706534,
        emissiveIntensity: 0.18,
        roughness: 0.2,
      })
    for (const waterheaterLegX of [-itemWidth * 0.28, itemWidth * 0.28])
      cyl(
        itemModelNode,
        [0.022, 0.022, itemHeight * 0.16],
        [waterheaterLegX, itemHeight * 0.08, depth * 0.12],
        waterheaterLegX < 0 ? 4885698 : 12868184,
        {
          segments: 18,
          metalness: 0.55,
          roughness: 0.24,
        },
      ),
        cyl(itemModelNode, [0.04, 0.04, 0.028], [waterheaterLegX, 0.015, depth * 0.12], furnitureDark, {
          segments: 20,
          metalness: 0.45,
          roughness: 0.28,
        })
    return true
  } else if (modelItem.type === 'gaswaterheater') {
    const gasheaterBodyHeight = itemHeight * 0.82
    box(itemModelNode, [itemWidth, gasheaterBodyHeight, depth], [0, itemHeight * 0.47, 0], furnitureLight, {
      rounded: false,
      metalness: 0.12,
      roughness: 0.46,
    }),
      box(
        itemModelNode,
        [itemWidth * 0.86, gasheaterBodyHeight * 0.42, 0.026],
        [0, itemHeight * 0.55, depth * 0.515],
        furnitureSoft,
        {
          rounded: false,
          roughness: 0.36,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.44, gasheaterBodyHeight * 0.18, 0.018],
        [0, itemHeight * 0.67, depth * 0.54],
        furnitureDark,
        {
          rounded: false,
          metalness: 0.14,
          roughness: 0.22,
        },
      )
    for (let gasheaterGrilleIndex = 0; gasheaterGrilleIndex < 5; gasheaterGrilleIndex += 1)
      box(
        itemModelNode,
        [itemWidth * 0.62, 0.012, 0.02],
        [0, itemHeight * (0.24 + gasheaterGrilleIndex * 0.07), depth * 0.525],
        furnitureDark,
        {
          rounded: false,
          roughness: 0.3,
        },
      )
    cyl(itemModelNode, [depth * 0.17, depth * 0.17, itemHeight * 0.18], [0, itemHeight * 0.91, 0], furnitureDark, {
      segments: 24,
      metalness: 0.58,
      roughness: 0.24,
    }),
      cyl(itemModelNode, [depth * 0.22, depth * 0.22, 0.035], [0, itemHeight * 0.84, 0], furnitureSoft, {
        segments: 24,
        metalness: 0.5,
        roughness: 0.25,
      })
    for (const [gasheaterKnobX, gasheaterKnobColor] of [
      [-itemWidth * 0.28, 4885698],
      [0, 9410205],
      [itemWidth * 0.28, 12868184],
    ])
      cyl(
        itemModelNode,
        [0.018, 0.018, itemHeight * 0.18],
        [gasheaterKnobX, itemHeight * 0.09, depth * 0.12],
        gasheaterKnobColor,
        {
          segments: 18,
          metalness: 0.62,
          roughness: 0.22,
        },
      ),
        cyl(itemModelNode, [0.034, 0.034, 0.025], [gasheaterKnobX, 0.014, depth * 0.12], furnitureDark, {
          segments: 18,
          metalness: 0.5,
          roughness: 0.25,
        })
    return true
  }
  return false
}

/** 物品模型分派族：laundry。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

function buildLaundry(scope: ItemModelScope): boolean {
  const {
    itemModelNode,
    modelItem,
    itemWidth,
    depth,
    itemHeight,
    furniture,
    furnitureSoft,
    furnitureLight,
    furnitureDark,
  } = scope

  if (modelItem.type === 'washer' || modelItem.type === 'dryer') {
    const isDryer = modelItem.type === 'dryer',
      washerDrumRadius = itemWidth * (isDryer ? 0.32 : 0.29)
    box(itemModelNode, [itemWidth, itemHeight, depth], [0, itemHeight * 0.5, 0], furnitureLight, {
      rounded: false,
      metalness: 0.1,
      roughness: 0.48,
    }),
      box(
        itemModelNode,
        [itemWidth * 0.92, itemHeight * 0.18, 0.035],
        [0, itemHeight * 0.86, depth * 0.505],
        furnitureSoft,
        {
          rounded: false,
          roughness: 0.4,
        },
      ),
      cyl(
        itemModelNode,
        [washerDrumRadius, washerDrumRadius, 0.045],
        [0, itemHeight * 0.47, depth * 0.515],
        furnitureDark,
        {
          segments: 40,
          rotationX: Math.PI / 2,
          metalness: 0.32,
          roughness: 0.28,
        },
      ),
      cyl(
        itemModelNode,
        [washerDrumRadius * 0.74, washerDrumRadius * 0.74, 0.03],
        [0, itemHeight * 0.47, depth * 0.545],
        isDryer ? 2502715 : 3622485,
        {
          segments: 40,
          rotationX: Math.PI / 2,
          metalness: 0.08,
          roughness: 0.22,
        },
      ),
      cyl(
        itemModelNode,
        [itemWidth * 0.055, itemWidth * 0.055, 0.035],
        [itemWidth * 0.27, itemHeight * 0.86, depth * 0.535],
        furnitureDark,
        {
          segments: 24,
          rotationX: Math.PI / 2,
          metalness: 0.4,
          roughness: 0.25,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.25, itemHeight * 0.035, 0.026],
        [-itemWidth * 0.23, itemHeight * 0.86, depth * 0.535],
        furnitureDark,
        {
          rounded: false,
          roughness: 0.3,
        },
      ),
      isDryer ||
        box(
          itemModelNode,
          [itemWidth * 0.2, itemHeight * 0.055, 0.025],
          [-itemWidth * 0.3, itemHeight * 0.12, depth * 0.525],
          furnitureSoft,
          {
            rounded: false,
            roughness: 0.42,
          },
        )
    return true
  } else if (modelItem.type === 'dishwasher') {
    box(itemModelNode, [itemWidth, itemHeight, depth], [0, itemHeight * 0.5, 0], furnitureLight, {
      rounded: false,
      metalness: 0.12,
      roughness: 0.48,
    }),
      box(
        itemModelNode,
        [itemWidth * 0.93, itemHeight * 0.74, 0.028],
        [0, itemHeight * 0.46, depth * 0.515],
        furnitureSoft,
        {
          rounded: false,
          metalness: 0.08,
          roughness: 0.44,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.93, itemHeight * 0.14, 0.032],
        [0, itemHeight * 0.87, depth * 0.52],
        furnitureDark,
        {
          rounded: false,
          metalness: 0.18,
          roughness: 0.3,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.58, itemHeight * 0.026, 0.034],
        [0, itemHeight * 0.78, depth * 0.54],
        furnitureDark,
        {
          rounded: false,
          metalness: 0.5,
          roughness: 0.22,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.9, itemHeight * 0.075, depth * 0.78],
        [0, itemHeight * 0.038, -depth * 0.04],
        furnitureDark,
        {
          rounded: false,
          roughness: 0.4,
        },
      )
    for (const dishwasherKnobRatio of [0.22, 0.31, 0.4])
      cyl(
        itemModelNode,
        [itemWidth * 0.018, itemWidth * 0.018, 0.012],
        [itemWidth * dishwasherKnobRatio, itemHeight * 0.88, depth * 0.545],
        furnitureSoft,
        {
          segments: 18,
          rotationX: Math.PI / 2,
          metalness: 0.26,
          roughness: 0.24,
        },
      )
    return true
  } else if (modelItem.type === 'steamoven') {
    box(itemModelNode, [itemWidth, itemHeight, depth], [0, itemHeight * 0.5, 0], furnitureLight, {
      rounded: false,
      metalness: 0.16,
      roughness: 0.42,
    }),
      box(
        itemModelNode,
        [itemWidth * 0.94, itemHeight * 0.9, 0.026],
        [0, itemHeight * 0.5, depth * 0.515],
        furnitureDark,
        {
          rounded: false,
          metalness: 0.18,
          roughness: 0.25,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.78, itemHeight * 0.56, 0.018],
        [-itemWidth * 0.03, itemHeight * 0.42, depth * 0.54],
        1515819,
        {
          rounded: false,
          metalness: 0.12,
          roughness: 0.18,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.72, itemHeight * 0.035, 0.038],
        [-itemWidth * 0.03, itemHeight * 0.74, depth * 0.56],
        furnitureSoft,
        {
          rounded: false,
          metalness: 0.52,
          roughness: 0.22,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.24, itemHeight * 0.075, 0.022],
        [0, itemHeight * 0.86, depth * 0.545],
        7706534,
        {
          rounded: false,
          emissive: 7706534,
          emissiveIntensity: 0.18,
          roughness: 0.2,
        },
      )
    for (const steamovenHandleRatio of [-0.36, 0.36])
      cyl(
        itemModelNode,
        [itemWidth * 0.045, itemWidth * 0.045, 0.026],
        [itemWidth * steamovenHandleRatio, itemHeight * 0.86, depth * 0.55],
        furnitureSoft,
        {
          segments: 24,
          rotationX: Math.PI / 2,
          metalness: 0.4,
          roughness: 0.24,
        },
      )
    return true
  } else if (modelItem.type === 'microwave') {
    box(itemModelNode, [itemWidth, itemHeight, depth], [0, itemHeight * 0.5, 0], furnitureLight, {
      rounded: false,
      metalness: 0.12,
      roughness: 0.44,
    }),
      box(
        itemModelNode,
        [itemWidth * 0.93, itemHeight * 0.82, 0.025],
        [0, itemHeight * 0.49, depth * 0.515],
        furnitureDark,
        {
          rounded: false,
          metalness: 0.16,
          roughness: 0.24,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.62, itemHeight * 0.63, 0.018],
        [-itemWidth * 0.13, itemHeight * 0.48, depth * 0.54],
        1515819,
        {
          rounded: false,
          metalness: 0.12,
          roughness: 0.18,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.035, itemHeight * 0.54, 0.03],
        [itemWidth * 0.19, itemHeight * 0.48, depth * 0.55],
        furnitureSoft,
        {
          rounded: false,
          metalness: 0.46,
          roughness: 0.22,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.17, itemHeight * 0.1, 0.02],
        [itemWidth * 0.36, itemHeight * 0.72, depth * 0.54],
        7706534,
        {
          rounded: false,
          emissive: 7706534,
          emissiveIntensity: 0.16,
          roughness: 0.2,
        },
      )
    for (const microwaveKnobRatio of [0.48, 0.34, 0.2])
      box(
        itemModelNode,
        [itemWidth * 0.13, itemHeight * 0.055, 0.018],
        [itemWidth * 0.36, itemHeight * microwaveKnobRatio, depth * 0.545],
        furnitureSoft,
        {
          rounded: false,
          roughness: 0.3,
        },
      )
    return true
  } else if (modelItem.type === 'ricecooker') {
    const ricecookerPotRadius = Math.min(itemWidth, depth) * 0.47
    cyl(
      itemModelNode,
      [ricecookerPotRadius * 0.9, ricecookerPotRadius, itemHeight * 0.68],
      [0, itemHeight * 0.38, 0],
      furnitureLight,
      {
        segments: 36,
        roughness: 0.46,
      },
    ),
      cyl(
        itemModelNode,
        [ricecookerPotRadius * 0.94, ricecookerPotRadius * 0.94, itemHeight * 0.12],
        [0, itemHeight * 0.77, 0],
        furnitureSoft,
        {
          segments: 36,
          roughness: 0.38,
        },
      ),
      cyl(
        itemModelNode,
        [ricecookerPotRadius * 0.72, ricecookerPotRadius * 0.74, itemHeight * 0.035],
        [0, itemHeight * 0.85, 0],
        furnitureDark,
        {
          segments: 32,
          metalness: 0.12,
          roughness: 0.28,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.5, itemHeight * 0.16, 0.026],
        [0, itemHeight * 0.42, depth * 0.47],
        furnitureDark,
        {
          radius: Math.min(itemWidth, depth) * 0.04,
          roughness: 0.28,
        },
      ),
      box(itemModelNode, [itemWidth * 0.24, itemHeight * 0.06, 0.018], [0, itemHeight * 0.43, depth * 0.49], 7706534, {
        rounded: false,
        emissive: 7706534,
        emissiveIntensity: 0.16,
        roughness: 0.2,
      }),
      box(
        itemModelNode,
        [itemWidth * 0.05, itemHeight * 0.16, depth * 0.1],
        [-itemWidth * 0.27, itemHeight * 0.86, 0],
        furnitureDark,
        {
          roughness: 0.3,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.05, itemHeight * 0.16, depth * 0.1],
        [itemWidth * 0.27, itemHeight * 0.86, 0],
        furnitureDark,
        {
          roughness: 0.3,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.58, itemHeight * 0.055, depth * 0.1],
        [0, itemHeight * 0.94, 0],
        furnitureDark,
        {
          roughness: 0.3,
        },
      )
    return true
  } else if (modelItem.type === 'rangehood') {
    box(
      itemModelNode,
      [itemWidth * 0.34, itemHeight * 0.72, depth * 0.42],
      [0, itemHeight * 0.6, -depth * 0.18],
      furniture,
      {
        rounded: false,
        metalness: 0.22,
        roughness: 0.42,
      },
    ),
      box(itemModelNode, [itemWidth, itemHeight * 0.22, depth], [0, itemHeight * 0.18, 0], furnitureLight, {
        rounded: false,
        metalness: 0.2,
        roughness: 0.4,
      }),
      box(
        itemModelNode,
        [itemWidth * 0.9, itemHeight * 0.07, depth * 0.8],
        [0, itemHeight * 0.055, depth * 0.02],
        furnitureDark,
        {
          rounded: false,
          metalness: 0.35,
          roughness: 0.28,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.22, itemHeight * 0.035, 0.025],
        [itemWidth * 0.3, itemHeight * 0.2, depth * 0.515],
        furnitureSoft,
        {
          rounded: false,
          emissive: furnitureSoft,
          emissiveIntensity: 0.12,
          roughness: 0.3,
        },
      )
    return true
  }
  return false
}

/** 物品模型分派族：lighting-glass。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

function buildLightingGlass(scope: ItemModelScope): boolean {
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
    ),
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
      ),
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
    walllampShadeMesh.position.set(0, itemHeight * 0.4, -depth * 0.16),
      (walllampShadeMesh.castShadow = true),
      (walllampShadeMesh.receiveShadow = true),
      itemModelNode.add(walllampShadeMesh),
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
    ),
      box(
        itemModelNode,
        [itemWidth, glasspartitionFrameWidth, glasspartitionFrameDepth],
        [0, glasspartitionFrameWidth * 0.5, 0],
        backgroundSettingsSnapshot.frame,
        glasspartitionFrameOptions,
      ),
      box(
        itemModelNode,
        [itemWidth, glasspartitionFrameWidth, glasspartitionFrameDepth],
        [0, itemHeight - glasspartitionFrameWidth * 0.5, 0],
        backgroundSettingsSnapshot.frame,
        glasspartitionFrameOptions,
      ),
      box(
        itemModelNode,
        [glasspartitionFrameWidth, itemHeight, glasspartitionFrameDepth],
        [-itemWidth * 0.5 + glasspartitionFrameWidth * 0.5, itemHeight * 0.5, 0],
        backgroundSettingsSnapshot.frame,
        glasspartitionFrameOptions,
      ),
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

function buildLiving(scope: ItemModelScope): boolean {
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

  if (modelItem.type === 'sofa') {
    const handleOffset = itemHeight * 0.14,
      handlePositionY = (handleHeight: any) => handleHeight - handleOffset + -0.008
    box(
      itemModelNode,
      [itemWidth * 0.92, itemHeight * 0.28, depth * 0.72],
      [0, handlePositionY(itemHeight * 0.28), depth * 0.06],
      furniture,
    ),
      box(
        itemModelNode,
        [itemWidth * 0.92, itemHeight * 0.55, depth * 0.18],
        [0, handlePositionY(itemHeight * 0.56), -depth * 0.35],
        furniture,
      ),
      box(
        itemModelNode,
        [itemWidth * 0.1, itemHeight * 0.48, depth * 0.75],
        [-itemWidth * 0.46, handlePositionY(itemHeight * 0.39), depth * 0.03],
        furniture,
      ),
      box(
        itemModelNode,
        [itemWidth * 0.1, itemHeight * 0.48, depth * 0.75],
        [itemWidth * 0.46, handlePositionY(itemHeight * 0.39), depth * 0.03],
        furniture,
      ),
      box(
        itemModelNode,
        [itemWidth * 0.42, itemHeight * 0.12, depth * 0.55],
        [-itemWidth * 0.22, handlePositionY(itemHeight * 0.47), depth * 0.07],
        furnitureSoft,
      ),
      box(
        itemModelNode,
        [itemWidth * 0.42, itemHeight * 0.12, depth * 0.55],
        [itemWidth * 0.22, handlePositionY(itemHeight * 0.47), depth * 0.07],
        furnitureSoft,
      )
    return true
  } else if (modelItem.type === 'bed') {
    box(itemModelNode, [itemWidth * 0.996, itemHeight * 0.3, depth * 0.996], [0, itemHeight * 0.15, 0], furnitureDark),
      box(
        itemModelNode,
        [itemWidth * 0.96, itemHeight * 0.32, depth * 0.92],
        [0, itemHeight * 0.43, depth * 0.03],
        furnitureSoft,
      ),
      box(
        itemModelNode,
        [itemWidth, itemHeight * 0.95, depth * 0.09],
        [0, itemHeight * 0.48, -depth * 0.455],
        furniture,
      ),
      box(
        itemModelNode,
        [itemWidth * 0.38, itemHeight * 0.14, depth * 0.22],
        [-itemWidth * 0.23, itemHeight * 0.66, -depth * 0.29],
        furnitureLight,
      ),
      box(
        itemModelNode,
        [itemWidth * 0.38, itemHeight * 0.14, depth * 0.22],
        [itemWidth * 0.23, itemHeight * 0.66, -depth * 0.29],
        furnitureLight,
      )
    return true
  } else if (modelItem.type === 'nightstand') {
    box(itemModelNode, [itemWidth, itemHeight * 0.78, depth], [0, itemHeight * 0.49, 0], furniture),
      box(
        itemModelNode,
        [itemWidth * 1.04, itemHeight * 0.07, depth * 1.05],
        [0, itemHeight * 0.91, 0],
        furnitureSoft,
        {
          roughness: 0.5,
        },
      ),
      box(itemModelNode, [itemWidth * 0.9, 0.014, depth * 1.01], [0, itemHeight * 0.63, depth * 0.01], furnitureDark, {
        rounded: false,
      }),
      box(itemModelNode, [itemWidth * 0.9, 0.014, depth * 1.01], [0, itemHeight * 0.38, depth * 0.01], furnitureDark, {
        rounded: false,
      }),
      box(itemModelNode, [itemWidth * 0.22, 0.022, 0.032], [0, itemHeight * 0.5, depth * 0.52], furnitureLight, {
        metalness: 0.5,
      })
    for (const drawerOffsetX of [-0.38, 0.38])
      for (const drawerOffsetZ of [-0.35, 0.35])
        box(
          itemModelNode,
          [0.035, itemHeight * 0.2, 0.035],
          [itemWidth * drawerOffsetX, itemHeight * 0.1, depth * drawerOffsetZ],
          furnitureDark,
          {
            metalness: 0.18,
          },
        )
    return true
  } else if (modelItem.type === 'table') {
    const topPanelWidth = itemWidth * 0.64,
      topPanelDepth = depth * 0.48
    box(itemModelNode, [topPanelWidth, itemHeight * 0.1, topPanelDepth], [0, itemHeight * 0.93, 0], furniture)
    for (const knobOffsetX of [-0.43, 0.43])
      for (const knobOffsetZ of [-0.38, 0.38])
        box(
          itemModelNode,
          [0.07, itemHeight * 0.9, 0.07],
          [topPanelWidth * knobOffsetX, itemHeight * 0.45, topPanelDepth * knobOffsetZ],
          furnitureDark,
        )
    const doorWidth = Math.min(itemWidth * 0.2, 0.5),
      doorDepth = Math.min(depth * 0.27, 0.5),
      doorHeight = itemHeight * 1.18
    addFurnitureAssembly(
      itemModelNode,
      doorWidth,
      doorDepth,
      doorHeight,
      -itemWidth * 0.37,
      0,
      Math.PI / 2,
      furnitureSoft,
      furnitureDark,
    ),
      addFurnitureAssembly(
        itemModelNode,
        doorWidth,
        doorDepth,
        doorHeight,
        itemWidth * 0.37,
        0,
        -Math.PI / 2,
        furnitureSoft,
        furnitureDark,
      ),
      addFurnitureAssembly(
        itemModelNode,
        doorWidth,
        doorDepth,
        doorHeight,
        0,
        -depth * 0.35,
        0,
        furnitureSoft,
        furnitureDark,
      ),
      addFurnitureAssembly(
        itemModelNode,
        doorWidth,
        doorDepth,
        doorHeight,
        0,
        depth * 0.35,
        Math.PI,
        furnitureSoft,
        furnitureDark,
      )
    return true
  } else if (roundTableTypeSet.has(modelItem.type)) {
    const sinkRadius = Math.min(itemWidth, depth) * 0.32,
      sinkDepth = Math.max(itemHeight * 0.07, 0.045),
      sinkTopY = itemHeight * 0.92
    cyl(itemModelNode, [sinkRadius, sinkRadius, sinkDepth], [0, sinkTopY, 0], furnitureLight, {
      segments: 48,
      roughness: 0.5,
      metalness: 0.08,
    }),
      cyl(
        itemModelNode,
        [Math.min(itemWidth, depth) * 0.22, Math.min(itemWidth, depth) * 0.3, itemHeight * 0.68],
        [0, itemHeight * 0.43, 0],
        furniture,
        {
          segments: 36,
          roughness: 0.55,
          metalness: 0.06,
        },
      ),
      cyl(
        itemModelNode,
        [Math.min(itemWidth, depth) * 0.34, Math.min(itemWidth, depth) * 0.34, itemHeight * 0.07],
        [0, itemHeight * 0.045, 0],
        furnitureDark,
        {
          segments: 40,
          roughness: 0.42,
          metalness: 0.12,
        },
      ),
      isTurntableRoundTable(modelItem) &&
        (cyl(
          itemModelNode,
          [sinkRadius * 0.58, sinkRadius * 0.58, Math.max(itemHeight * 0.035, 0.025)],
          [0, sinkTopY + sinkDepth * 0.58, 0],
          furnitureSoft,
          {
            segments: 48,
            roughness: 0.48,
            metalness: 0.08,
          },
        ),
        cyl(
          itemModelNode,
          [sinkRadius * 0.44, sinkRadius * 0.44, 0.018],
          [0, sinkTopY + sinkDepth * 0.58 + 0.036, 0],
          furnitureDark,
          {
            segments: 48,
            roughness: 0.32,
            metalness: 0.12,
          },
        ))
    const burnerWidth = Math.min(itemWidth * 0.17, 0.42),
      burnerDepth = Math.min(depth * 0.19, 0.44),
      burnerHeight = itemHeight * 1.15
    addFurnitureAssembly(
      itemModelNode,
      burnerWidth,
      burnerDepth,
      burnerHeight,
      -itemWidth * 0.38,
      0,
      Math.PI / 2,
      furnitureSoft,
      furnitureDark,
    ),
      addFurnitureAssembly(
        itemModelNode,
        burnerWidth,
        burnerDepth,
        burnerHeight,
        itemWidth * 0.38,
        0,
        -Math.PI / 2,
        furnitureSoft,
        furnitureDark,
      ),
      addFurnitureAssembly(
        itemModelNode,
        burnerWidth,
        burnerDepth,
        burnerHeight,
        0,
        -depth * 0.38,
        0,
        furnitureSoft,
        furnitureDark,
      ),
      addFurnitureAssembly(
        itemModelNode,
        burnerWidth,
        burnerDepth,
        burnerHeight,
        0,
        depth * 0.38,
        Math.PI,
        furnitureSoft,
        furnitureDark,
      )
    return true
  } else if (modelItem.type === 'bar') {
    box(itemModelNode, [itemWidth, itemHeight * 0.12, depth], [0, itemHeight * 0.94, 0], furnitureSoft, {
      roughness: 0.5,
    }),
      box(
        itemModelNode,
        [itemWidth * 0.92, itemHeight * 0.78, depth * 0.46],
        [0, itemHeight * 0.45, -depth * 0.18],
        furniture,
        {
          roughness: 0.65,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.86, itemHeight * 0.48, 0.035],
        [0, itemHeight * 0.42, depth * 0.28],
        furnitureDark,
        {
          rounded: false,
          roughness: 0.48,
        },
      )
    for (const burnerOffsetX of [-0.3, 0, 0.3])
      cyl(
        itemModelNode,
        [depth * 0.14, depth * 0.14, 0.045],
        [itemWidth * burnerOffsetX, itemHeight * 0.66, depth * 0.52],
        furnitureSoft,
        {
          segments: 28,
          roughness: 0.52,
        },
      ),
        cyl(
          itemModelNode,
          [0.025, 0.025, itemHeight * 0.62],
          [itemWidth * burnerOffsetX, itemHeight * 0.34, depth * 0.52],
          furnitureDark,
          {
            segments: 18,
            metalness: 0.38,
            roughness: 0.28,
          },
        ),
        cyl(
          itemModelNode,
          [depth * 0.1, depth * 0.12, 0.035],
          [itemWidth * burnerOffsetX, 0.018, depth * 0.52],
          furnitureDark,
          {
            segments: 24,
            metalness: 0.3,
            roughness: 0.34,
          },
        )
    return true
  } else if (modelItem.type === 'aquarium') {
    const baseCabinetHeight = Math.max(itemHeight * 0.52, 0.45),
      baseCabinetTopY = baseCabinetHeight,
      upperCabinetHeight = Math.max(itemHeight - baseCabinetHeight, 0.2),
      cabinetFrameSize = Math.min(Math.max(Math.min(itemWidth, depth) * 0.025, 0.012), 0.028),
      cabinetOptions = {
        rounded: false,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        side: THREE.DoubleSide,
        roughness: 0.06,
        metalness: 0.02,
        castShadow: false,
        receiveShadow: false,
        renderOrder: 6,
      }
    box(itemModelNode, [itemWidth, baseCabinetHeight, depth], [0, baseCabinetHeight * 0.5, 0], furniture, {
      rounded: false,
      roughness: 0.56,
    }),
      box(itemModelNode, [itemWidth, 0.035, depth], [0, baseCabinetHeight, 0], backgroundSettingsSnapshot.frame, {
        rounded: false,
        metalness: 0.34,
        roughness: 0.3,
      }),
      box(
        itemModelNode,
        [itemWidth - cabinetFrameSize * 2, upperCabinetHeight, cabinetFrameSize],
        [0, baseCabinetTopY + upperCabinetHeight * 0.5, -depth * 0.5 + cabinetFrameSize * 0.5],
        backgroundSettingsSnapshot.glass,
        cabinetOptions,
      ),
      box(
        itemModelNode,
        [itemWidth - cabinetFrameSize * 2, upperCabinetHeight, cabinetFrameSize],
        [0, baseCabinetTopY + upperCabinetHeight * 0.5, depth * 0.5 - cabinetFrameSize * 0.5],
        backgroundSettingsSnapshot.glass,
        cabinetOptions,
      ),
      box(
        itemModelNode,
        [cabinetFrameSize, upperCabinetHeight, depth - cabinetFrameSize * 2],
        [-itemWidth * 0.5 + cabinetFrameSize * 0.5, baseCabinetTopY + upperCabinetHeight * 0.5, 0],
        backgroundSettingsSnapshot.glass,
        cabinetOptions,
      ),
      box(
        itemModelNode,
        [cabinetFrameSize, upperCabinetHeight, depth - cabinetFrameSize * 2],
        [itemWidth * 0.5 - cabinetFrameSize * 0.5, baseCabinetTopY + upperCabinetHeight * 0.5, 0],
        backgroundSettingsSnapshot.glass,
        cabinetOptions,
      )
    return true
  } else if (modelItem.type === 'coffeetable') {
    const handleKnobRadius = Math.min(itemWidth * 0.34, depth * 0.42),
      handleSmallKnobRadius = Math.min(itemWidth * 0.23, depth * 0.29),
      knobX = -itemWidth * 0.16,
      knobZ = depth * 0.08,
      smallKnobX = itemWidth * 0.24,
      smallKnobZ = -depth * 0.2,
      knobBaseY = itemHeight * 0.58,
      smallKnobBaseY = itemHeight * 0.76
    cyl(
      itemModelNode,
      [handleKnobRadius * 0.3, handleKnobRadius * 0.5, knobBaseY],
      [knobX, knobBaseY * 0.5, knobZ],
      furniture,
      {
        segments: 40,
        roughness: 0.82,
      },
    )
    const knobBarDiameter = itemHeight * 0.07,
      knobCapDiameter = itemHeight * 0.055,
      knobBarCenterY = knobBaseY + knobBarDiameter * 0.5 + 0.001,
      knobCapCenterY = knobBarCenterY + (knobBarDiameter + knobCapDiameter) * 0.5 + 0.001
    cyl(
      itemModelNode,
      [handleKnobRadius * 1.02, handleKnobRadius * 1.02, knobBarDiameter],
      [knobX, knobBarCenterY, knobZ],
      furnitureDark,
      {
        segments: 48,
        roughness: 0.72,
      },
    ),
      cyl(
        itemModelNode,
        [handleKnobRadius, handleKnobRadius, knobCapDiameter],
        [knobX, knobCapCenterY, knobZ],
        furnitureLight,
        {
          segments: 48,
          roughness: 0.9,
        },
      ),
      cyl(
        itemModelNode,
        [handleSmallKnobRadius * 0.32, handleSmallKnobRadius * 0.52, smallKnobBaseY],
        [smallKnobX, smallKnobBaseY * 0.5, smallKnobZ],
        furnitureSoft,
        {
          segments: 40,
          roughness: 0.82,
        },
      )
    const smallKnobBarDiameter = itemHeight * 0.07,
      smallKnobCapDiameter = itemHeight * 0.055,
      smallKnobBarCenterY = smallKnobBaseY + smallKnobBarDiameter * 0.5 + 0.001,
      smallKnobCapCenterY = smallKnobBarCenterY + (smallKnobBarDiameter + smallKnobCapDiameter) * 0.5 + 0.001
    cyl(
      itemModelNode,
      [handleSmallKnobRadius * 1.02, handleSmallKnobRadius * 1.02, smallKnobBarDiameter],
      [smallKnobX, smallKnobBarCenterY, smallKnobZ],
      furnitureDark,
      {
        segments: 48,
        roughness: 0.72,
      },
    ),
      cyl(
        itemModelNode,
        [handleSmallKnobRadius, handleSmallKnobRadius, smallKnobCapDiameter],
        [smallKnobX, smallKnobCapCenterY, smallKnobZ],
        furnitureLight,
        {
          segments: 48,
          roughness: 0.9,
        },
      )
    return true
  } else if (modelItem.type === 'squarecoffeetable') {
    const drawerFrontHeight = Math.max(itemHeight * 0.22, 0.085),
      drawerGapHeight = Math.max(itemHeight * 0.16, 0.065),
      drawerTopOffset = drawerFrontHeight + 0.012,
      drawerPanelHeight = Math.max(itemHeight - drawerTopOffset - drawerGapHeight, 0.16),
      drawerSideWidth = Math.max(itemWidth * 0.075, 0.045),
      drawerFrontDepth = Math.max(depth * 0.035, 0.018),
      drawerFrontPanelHeight = drawerPanelHeight * 0.72,
      drawerFrontPanelY = drawerTopOffset + drawerPanelHeight * 0.48,
      drawerHandleWidth = itemWidth * 0.27,
      drawerHandleOffset = itemWidth * 0.34,
      drawerFrontColor = furniture,
      drawerHandleColor = furnitureSoft
    box(
      itemModelNode,
      [itemWidth * 0.98, drawerGapHeight, depth * 1.03],
      [0, drawerTopOffset + drawerPanelHeight + drawerGapHeight * 0.5, 0],
      drawerHandleColor,
      {
        radius: Math.min(itemWidth, depth) * 0.035,
        roughness: 0.5,
        metalness: 0.02,
      },
    ),
      box(
        itemModelNode,
        [drawerSideWidth, drawerPanelHeight, depth * 0.92],
        [-itemWidth * 0.5 + drawerSideWidth * 0.5, drawerTopOffset + drawerPanelHeight * 0.5, 0],
        drawerFrontColor,
        {
          rounded: false,
          roughness: 0.6,
        },
      ),
      box(
        itemModelNode,
        [drawerSideWidth, drawerPanelHeight, depth * 0.92],
        [itemWidth * 0.5 - drawerSideWidth * 0.5, drawerTopOffset + drawerPanelHeight * 0.5, 0],
        drawerFrontColor,
        {
          rounded: false,
          roughness: 0.6,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.86, drawerPanelHeight * 0.9, 0.035],
        [0, drawerTopOffset + drawerPanelHeight * 0.52, -depth * 0.45],
        drawerFrontColor,
        {
          rounded: false,
          roughness: 0.75,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.86, drawerPanelHeight * 0.1, depth * 0.9],
        [0, drawerTopOffset + drawerPanelHeight * 0.08, 0],
        drawerFrontColor,
        {
          rounded: false,
          roughness: 0.58,
        },
      )
    for (const drawerHandleX of [-drawerHandleOffset, 0, drawerHandleOffset]) {
      box(
        itemModelNode,
        [drawerHandleWidth, drawerFrontPanelHeight, drawerFrontDepth],
        [drawerHandleX, drawerFrontPanelY, depth * 0.48],
        drawerHandleColor,
        {
          radius: Math.min(itemWidth, depth) * 0.025,
          roughness: 0.52,
        },
      )
      const handleBarY =
        drawerHandleX === 0
          ? 0
          : drawerHandleX + (drawerHandleX < 0 ? drawerHandleWidth * 0.3 : -drawerHandleWidth * 0.3)
      box(
        itemModelNode,
        [0.022, drawerFrontPanelHeight * 0.2, 0.025],
        [handleBarY, drawerFrontPanelY, depth * 0.505],
        furnitureDark,
        {
          radius: 0.009,
          metalness: 0.22,
          roughness: 0.3,
        },
      )
    }
    const legRadius = Math.max(Math.min(itemWidth, depth) * 0.055, 0.035)
    for (const legOffsetX of [-itemWidth * 0.4, itemWidth * 0.4])
      for (const legOffsetZ of [-depth * 0.36, depth * 0.36]) {
        const legMesh = box(
          itemModelNode,
          [legRadius, drawerFrontHeight, legRadius],
          [legOffsetX, drawerFrontHeight * 0.5, legOffsetZ],
          furnitureDark,
          {
            radius: legRadius * 0.22,
            roughness: 0.55,
            metalness: 0.02,
          },
        )
        ;(legMesh.rotation.z = (legOffsetX < 0 ? -1 : 1) * 0.09),
          (legMesh.rotation.x = (legOffsetZ < 0 ? -1 : 1) * 0.06)
      }
    return true
  } else if (modelItem.type === 'chair') {
    addFurnitureAssembly(itemModelNode, itemWidth, depth, itemHeight, 0, 0, 0, furniture, furnitureDark)
    return true
  }
  return false
}

/** 物品模型分派族：media-bath。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

function buildMediaBath(scope: ItemModelScope): boolean {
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

  if (modelItem.type === 'tv') {
    // 四脚落地支架。它有自己的机身/中心比例（`bodyRatio 0.6 / centerRatio `），且屏幕占比更大、面板更薄 —— 不能套用下面「宽度定屏幕」的等比轴，否则 1.48m 高的支架会被撑成一张矮扁的板。
    if (modelItem.tvMountStyle === TV_FLOOR_STAND) {
      const layout = tvScreenLayout({ tvMountStyle: TV_FLOOR_STAND, width: itemWidth, height: itemHeight, depth }),
        { radius: legRadius, legs } = tvFloorStandLegs(itemWidth, itemHeight, depth),
        bodyBottomY = Math.max(layout.centerY - layout.bodyHeight * 0.5, 0.05)
      for (const standLeg of legs) {
        // 斜撑用「垂直细柱 + 脚垫」近似：真斜柱要额外算三轴旋转，视觉差异远小于收益。
        box(
          itemModelNode,
          [legRadius * 2, bodyBottomY, legRadius * 2],
          [(standLeg.topX + standLeg.footX) / 2, bodyBottomY / 2, (standLeg.topZ + standLeg.footZ) / 2],
          furnitureDark,
          { rounded: false, metalness: 0.5, roughness: 0.32 },
        ),
          box(
            itemModelNode,
            [legRadius * 4, legRadius * 1.2, legRadius * 4],
            [standLeg.footX, legRadius * 0.6, standLeg.footZ],
            furnitureDark,
            { radius: legRadius * 0.6, metalness: 0.45, roughness: 0.3 },
          )
      }
      box(
        itemModelNode,
        [itemWidth, layout.bodyHeight, Math.max(layout.panelDepth, 0.03)],
        [0, layout.centerY, 0],
        furnitureDark,
        { radius: Math.min(itemWidth, layout.bodyHeight) * 0.012, roughness: 0.28 },
      )
      return true
    }
    const { bodyHeight: bodyHeight, centerY: centerY } = computeTelevisionProportions(modelItem, itemWidth, itemHeight),
      tvStandTopY = centerY - bodyHeight * 0.5
    if (modelItem.tvMountStyle === 'mobile') {
      const tvBaseThickness = Math.max(itemHeight * 0.045, 0.055),
        tvBaseWidth = itemWidth * 0.7,
        tvBaseDepth = Math.max(depth * 0.78, 0.3),
        tvNeckHeight = Math.max(tvStandTopY - tvBaseThickness * 0.7, itemHeight * 0.22),
        tvNeckY = tvBaseThickness * 0.7 + tvNeckHeight * 0.5
      box(itemModelNode, [tvBaseWidth, tvBaseThickness, tvBaseDepth], [0, tvBaseThickness * 0.72, 0], furnitureDark, {
        radius: Math.min(tvBaseThickness, tvBaseDepth) * 0.22,
        metalness: 0.18,
        roughness: 0.32,
      }),
        box(
          itemModelNode,
          [itemWidth * 0.075, tvNeckHeight, Math.max(depth * 0.2, 0.06)],
          [-itemWidth * 0.035, tvNeckY, -depth * 0.03],
          furnitureDark,
          {
            rounded: false,
            metalness: 0.2,
            roughness: 0.3,
          },
        ),
        box(
          itemModelNode,
          [itemWidth * 0.105, tvNeckHeight * 0.86, Math.max(depth * 0.12, 0.04)],
          [itemWidth * 0.025, tvNeckY + tvNeckHeight * 0.02, depth * 0.015],
          furnitureSoft,
          {
            rounded: false,
            metalness: 0.35,
            roughness: 0.28,
          },
        ),
        box(
          itemModelNode,
          [itemWidth * 0.34, Math.max(itemHeight * 0.018, 0.025), Math.max(depth * 0.5, 0.2)],
          [0, tvStandTopY * 0.76, depth * 0.04],
          furnitureDark,
          {
            radius: 0.012,
            metalness: 0.22,
            roughness: 0.3,
          },
        )
      const tvFootSize = Math.max(Math.min(itemWidth, depth) * 0.045, 0.025)
      for (const tvFootX of [-tvBaseWidth * 0.42, tvBaseWidth * 0.42])
        for (const tvFootZ of [-tvBaseDepth * 0.34, tvBaseDepth * 0.34])
          cyl(
            itemModelNode,
            [tvFootSize, tvFootSize, Math.max(tvFootSize * 0.56, 0.018)],
            [tvFootX, tvFootSize, tvFootZ],
            1448479,
            {
              segments: 20,
              rotationZ: Math.PI / 2,
              roughness: 0.38,
              metalness: 0.1,
            },
          )
    } else {
      if (modelItem.tvMountStyle === 'tabletop') {
        const tvTabletopThickness = Math.max(itemHeight * 0.035, 0.028),
          tvTabletopBaseWidth = itemWidth * 0.34,
          tvTabletopBaseDepth = Math.max(depth * 0.72, 0.16),
          tvTabletopNeckHeight = Math.max(tvStandTopY - tvTabletopThickness, itemHeight * 0.12)
        box(
          itemModelNode,
          [tvTabletopBaseWidth, tvTabletopThickness, tvTabletopBaseDepth],
          [0, tvTabletopThickness * 0.5, 0],
          furnitureDark,
          {
            radius: Math.min(tvTabletopThickness, tvTabletopBaseDepth) * 0.26,
            metalness: 0.2,
            roughness: 0.3,
          },
        ),
          box(
            itemModelNode,
            [itemWidth * 0.075, tvTabletopNeckHeight, Math.max(depth * 0.24, 0.05)],
            [0, tvTabletopThickness + tvTabletopNeckHeight * 0.5, -depth * 0.03],
            furnitureSoft,
            {
              rounded: false,
              metalness: 0.34,
              roughness: 0.28,
            },
          ),
          box(
            itemModelNode,
            [itemWidth * 0.18, Math.max(itemHeight * 0.025, 0.022), Math.max(depth * 0.34, 0.08)],
            [0, tvStandTopY, 0],
            furnitureDark,
            {
              radius: 0.008,
              metalness: 0.22,
              roughness: 0.3,
            },
          )
      }
    }
    box(itemModelNode, [itemWidth, bodyHeight, Math.max(depth * 0.28, 0.05)], [0, centerY, 0], furnitureDark, {
      radius: Math.min(itemWidth, bodyHeight) * 0.012,
      roughness: 0.28,
    })
    return true
  } else if (modelItem.type === 'vanity') {
    const vanityCounterY = Math.min(0.76, itemHeight * 0.5)
    box(itemModelNode, [itemWidth, 0.075, depth], [0, vanityCounterY, 0], furniture),
      box(
        itemModelNode,
        [itemWidth * 0.27, vanityCounterY * 0.82, depth * 0.88],
        [-itemWidth * 0.34, vanityCounterY * 0.42, 0],
        furniture,
      ),
      box(
        itemModelNode,
        [itemWidth * 0.27, vanityCounterY * 0.82, depth * 0.88],
        [itemWidth * 0.34, vanityCounterY * 0.42, 0],
        furniture,
      )
    for (const vanityFrontX of [-0.34, 0.34])
      for (const vanityFrontY of [0.23, 0.48])
        box(
          itemModelNode,
          [itemWidth * 0.22, 0.012, depth * 0.02],
          [itemWidth * vanityFrontX, vanityCounterY * vanityFrontY, depth * 0.46],
          furnitureDark,
          {
            rounded: false,
          },
        )
    const vanityMirrorHeight = Math.max(itemHeight - vanityCounterY - 0.08, 0.45)
    box(
      itemModelNode,
      [itemWidth * 0.54, vanityMirrorHeight, 0.025],
      [0, vanityCounterY + vanityMirrorHeight * 0.5, -depth * 0.43],
      backgroundSettingsSnapshot.glass,
      {
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
        metalness: 0.22,
        roughness: 0.16,
        renderOrder: 6,
      },
    ),
      box(
        itemModelNode,
        [itemWidth * 0.59, 0.045, 0.05],
        [0, vanityCounterY + vanityMirrorHeight, -depth * 0.43],
        furnitureLight,
        {
          metalness: 0.12,
        },
      ),
      box(itemModelNode, [itemWidth * 0.59, 0.045, 0.05], [0, vanityCounterY, -depth * 0.43], furnitureLight, {
        metalness: 0.12,
      }),
      box(
        itemModelNode,
        [0.045, vanityMirrorHeight, 0.05],
        [-itemWidth * 0.295, vanityCounterY + vanityMirrorHeight * 0.5, -depth * 0.43],
        furnitureLight,
        {
          metalness: 0.12,
        },
      ),
      box(
        itemModelNode,
        [0.045, vanityMirrorHeight, 0.05],
        [itemWidth * 0.295, vanityCounterY + vanityMirrorHeight * 0.5, -depth * 0.43],
        furnitureLight,
        {
          metalness: 0.12,
        },
      )
    return true
  }
  return false
}

/** 物品模型分派族：misc。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

function buildMisc(scope: ItemModelScope): boolean {
  const {
    createPlanLabel,
    addLightModel,
    addStripLightPreview,
    applyItemOptimization,
    isEmbeddedStage,
    itemModelNode,
    modelItem,
    modelShadowIds,
    itemWidth,
    depth,
    itemHeight,
    furniture,
    appliance,
    backgroundSettingsSnapshot,
    furnitureSoft,
    furnitureLight,
    furnitureDark,
  } = scope

  if (lampItemTypeSet.has(modelItem.type)) {
    addLightModel(itemModelNode, modelItem, modelShadowIds), addStripLightPreview(itemModelNode, modelItem)
    return true
  } else if (modelItem.type === 'planlabel') {
    itemModelNode.add(createPlanLabel(modelItem))
    return true
  } else if (
    (modelItem.offlineModelExport !== true || needsExternalModelAsset(modelItem.type)) &&
    (ALL_ITEM_MODELS as any)[modelItem.type] &&
    !(modelItem.type === 'fridge' && modelItem.fridgeStyle === 'double') &&
    !['smallcar', 'suv', 'scooter'].includes(modelItem.type)
  ) {
    applyItemOptimization(itemModelNode, modelItem) ||
      box(
        itemModelNode,
        [itemWidth, itemHeight, depth],
        [0, itemHeight * 0.5, 0],
        applianceItemTypeSet.has(modelItem.type) ? appliance : furniture,
        {
          rounded: false,
          roughness: 0.6,
          metalness: 0.1,
        },
      )
    return true
  } else if (['smallcar', 'suv', 'scooter'].includes(modelItem.type)) {
    if (!applyItemOptimization(itemModelNode, modelItem)) {
      box(itemModelNode, [itemWidth * 0.96, itemHeight * 0.38, depth * 0.9], [0, itemHeight * 0.28, 0], furniture, {
        roughness: 0.46,
        metalness: 0.18,
      }),
        box(
          itemModelNode,
          [itemWidth * 0.78, itemHeight * 0.42, depth * 0.48],
          [0, itemHeight * 0.62, -depth * 0.03],
          furnitureSoft,
          {
            roughness: 0.38,
            metalness: 0.12,
          },
        )
      for (const curtainOffsetX of [-0.48, 0.48])
        for (const curtainOffsetZ of [-0.3, 0.3])
          box(
            itemModelNode,
            [itemWidth * 0.1, itemHeight * 0.22, depth * 0.17],
            [curtainOffsetX * itemWidth, itemHeight * 0.17, curtainOffsetZ * depth],
            furnitureDark,
            {
              rounded: false,
              roughness: 0.82,
            },
          )
    }
    isEmbeddedStage || addChargingPadModel(itemModelNode, modelItem, itemWidth, depth, itemHeight, isEmbeddedStage)
    return true
  } else if (modelItem.type === 'curtain') {
    const resolvedCurtainPosition = ['left', 'right', 'split'].includes(modelItem.curtainPosition)
        ? modelItem.curtainPosition
        : 'split',
      modelChildCount = itemModelNode.children.length
    isEmbeddedStage &&
      ((itemModelNode.userData.curtainRigRoot = true),
      (itemModelNode.userData.curtainRigBasis = [itemWidth, itemHeight, depth]))
    const frameBarSize = Math.min(Math.max(depth * 0.09, 0.012), 0.028),
      frameTopY = itemHeight - frameBarSize * 1.8,
      frameLowerY = frameTopY - frameBarSize * 1.8,
      frameInset = Math.max(itemHeight * 0.025, 0.025),
      framePanelHeight = Math.max(frameLowerY - frameInset, itemHeight * 0.72)
    cyl(itemModelNode, [frameBarSize, frameBarSize, itemWidth * 1.06], [0, frameTopY, 0], furnitureDark, {
      segments: 18,
      rotationZ: Math.PI / 2,
      metalness: 0.68,
      roughness: 0.22,
    })
    for (const frameSideX of [-itemWidth * 0.52, itemWidth * 0.52])
      cyl(
        itemModelNode,
        [frameBarSize * 1.45, frameBarSize * 1.45, frameBarSize * 0.9],
        [frameSideX, frameTopY, 0],
        furnitureLight,
        {
          segments: 18,
          rotationZ: Math.PI / 2,
          metalness: 0.52,
          roughness: 0.26,
        },
      )
    const addPanelRow = (panelStartX: any, panelTotalWidth: any) => {
      const panelStep = panelTotalWidth / 7
      for (let panelIndex = 0; panelIndex < 7; panelIndex += 1) {
        const panelX = panelStartX + panelStep * (panelIndex + 0.5),
          panelZ = panelIndex % 2 === 0 ? depth * 0.1 : -depth * 0.1
        box(
          itemModelNode,
          [panelStep * 1.24, framePanelHeight, depth * 0.62],
          [panelX, frameInset + framePanelHeight * 0.5, panelZ],
          furnitureLight,
          {
            radius: Math.min(panelStep * 0.34, 0.035),
            roughness: 0.94,
            metalness: 0,
          },
        )
      }
      box(
        itemModelNode,
        [panelTotalWidth * 1.03, Math.max(itemHeight * 0.018, 0.025), depth * 0.74],
        [panelStartX + panelTotalWidth * 0.5, frameInset + itemHeight * 0.015, 0],
        furnitureDark,
        {
          radius: 0.01,
          roughness: 0.72,
          metalness: 0.02,
        },
      ),
        box(
          itemModelNode,
          [panelTotalWidth * 1.06, Math.max(itemHeight * 0.025, 0.035), depth * 0.82],
          [panelStartX + panelTotalWidth * 0.5, frameInset + framePanelHeight * 0.52, 0],
          furnitureLight,
          {
            radius: 0.012,
            roughness: 0.48,
            metalness: 0.08,
          },
        )
    }
    resolvedCurtainPosition === 'left'
      ? addPanelRow(-itemWidth * 0.5, itemWidth * 0.24)
      : resolvedCurtainPosition === 'right'
        ? addPanelRow(itemWidth * 0.26, itemWidth * 0.24)
        : (addPanelRow(-itemWidth * 0.5, itemWidth * 0.16), addPanelRow(itemWidth * 0.34, itemWidth * 0.16)),
      isEmbeddedStage &&
        itemModelNode.children.slice(modelChildCount).forEach((curtainChild: any, curtainChildIndex: any) => {
          curtainChild.userData.curtainPart =
            curtainChildIndex === 0
              ? 'rod'
              : curtainChildIndex < 3
                ? 'cap'
                : (curtainChildIndex - 3) % 9 < 7
                  ? 'cloth'
                  : 'band'
        })
    return true
  } else if (stairItemTypeSet.has(modelItem.type)) {
    if (modelItem.type === 'module-steps') {
      // 模块台阶：不使用外部 GLB，按总高和进深自动分级生成实心阶梯盒体。
      const stepCount = stairStepCount(modelItem),
        stepDepth = depth / stepCount,
        naturalWoodLibrary = backgroundSettingsSnapshot.naturalWood === true ? activeNaturalWoodLibrary() : null,
        sharedWoodMaterial = naturalWoodLibrary
          ? Object.assign(naturalWoodLibrary.create({ kind: 'wood', color: furniture, localCoordinates: true }), {
              userData: {},
            })
          : null
      if (sharedWoodMaterial) {
        sharedWoodMaterial.userData = {
          ...(sharedWoodMaterial.userData || {}),
          naturalWoodLocalCoordinates: true,
        }
      }
      for (let stepIndex = 0; stepIndex < stepCount; stepIndex += 1) {
        const stepTop = (itemHeight * (stepIndex + 1)) / stepCount,
          stepCenterZ = -depth * 0.5 + stepDepth * (stepIndex + 0.5)
        if (sharedWoodMaterial) {
          // 盒体平移烘焙进几何顶点，保证局部坐标木纹跨踏板连续。
          const geometry = new THREE.BoxGeometry(itemWidth, stepTop, stepDepth)
          geometry.translate(0, stepTop * 0.5, stepCenterZ)
          naturalWoodLibrary!.prepareGeometry({ geometry, material: sharedWoodMaterial })
          const stepMesh = new THREE.Mesh(geometry, sharedWoodMaterial)
          stepMesh.castShadow = true
          stepMesh.receiveShadow = true
          stepMesh.userData.architectureSharedMaterial = true
          stepMesh.userData.preserveDetailedSurface = true
          itemModelNode.add(stepMesh)
        } else {
          box(itemModelNode, [itemWidth, stepTop, stepDepth], [0, stepTop * 0.5, stepCenterZ], furniture, {
            rounded: false,
            roughness: 0.82,
          })
        }
      }
      itemModelNode.userData.architectureSharedMaterial = true
      itemModelNode.userData.preserveDetailedSurface = true
      return true
    }
    const slatStep = depth / 10
    for (let modelShadowIdsSlatIndex = 0; modelShadowIdsSlatIndex < 10; modelShadowIdsSlatIndex += 1) {
      const slatY = (itemHeight * (modelShadowIdsSlatIndex + 1)) / 10,
        slatZ = -depth * 0.5 + slatStep * (modelShadowIdsSlatIndex + 0.5)
      box(
        itemModelNode,
        [itemWidth, slatY, slatStep * 1.015],
        [0, slatY * 0.5, slatZ],
        modelShadowIdsSlatIndex % 2 ? furniture : furnitureSoft,
        {
          rounded: false,
          roughness: 0.82,
        },
      ),
        box(itemModelNode, [itemWidth * 1.01, 0.018, slatStep * 0.94], [0, slatY + 0.009, slatZ], furnitureLight, {
          rounded: false,
          castShadow: false,
          roughness: 0.72,
        })
    }
    return true
  }
  return false
}

/** 物品模型分派族：shower-basin。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

function buildShowerBasin(scope: ItemModelScope): boolean {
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
    for (const showerHeadX of [-itemWidth * 0.2, itemWidth * 0.2])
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
      ),
        box(
          itemModelNode,
          [0.05, 0.05, depth * 0.13],
          [showerHeadX, showerHeadY, showerRailZ + depth * 0.01],
          showerMetal,
          showerMetalOptions,
        )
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
    ;(showerSpoutMesh.rotation.x = Math.atan2(showerSpoutDeltaZ, showerSpoutDeltaY)),
      box(
        itemModelNode,
        [0.055, itemHeight * 0.13, 0.055],
        [0, itemHeight * 0.705, showerHeadPoint.z],
        showerMetal,
        showerMetalOptions,
      ),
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
    box(itemModelNode, [itemWidth * 0.92, itemHeight * 0.72, depth * 0.9], [0, itemHeight * 0.36, 0], furniture),
      box(itemModelNode, [itemWidth, 0.065, depth], [0, itemHeight * 0.75, 0], furnitureLight, {
        roughness: 0.3,
      }),
      cyl(
        itemModelNode,
        [itemWidth * 0.25, itemWidth * 0.21, 0.08],
        [0, itemHeight * 0.8, depth * 0.02],
        furnitureSoft,
        {
          roughness: 0.28,
        },
      ),
      cyl(itemModelNode, [0.018, 0.018, itemHeight * 0.2], [0, itemHeight * 0.9, -depth * 0.2], furnitureDark, {
        metalness: 0.78,
        roughness: 0.18,
      }),
      cyl(itemModelNode, [0.018, 0.018, depth * 0.2], [0, itemHeight * 0.99, -depth * 0.11], furnitureDark, {
        rotationX: Math.PI / 2,
        metalness: 0.78,
        roughness: 0.18,
      }),
      box(
        itemModelNode,
        [0.012, itemHeight * 0.62, depth * 0.02],
        [0, itemHeight * 0.34, depth * 0.46],
        furnitureDark,
        {
          rounded: false,
        },
      )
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
    ),
      box(itemModelNode, [basinMirrorWidth + 0.055, 0.035, 0.045], [0, basinMirrorTopY, basinMirrorZ], furnitureDark, {
        metalness: 0.35,
      }),
      box(
        itemModelNode,
        [basinMirrorWidth + 0.055, 0.035, 0.045],
        [0, basinMirrorTopY + basinMirrorHeight, basinMirrorZ],
        furnitureDark,
        {
          metalness: 0.35,
        },
      ),
      box(
        itemModelNode,
        [0.035, basinMirrorHeight, 0.045],
        [-basinMirrorWidth * 0.5, basinMirrorTopY + basinMirrorHeight * 0.5, basinMirrorZ],
        furnitureDark,
        {
          metalness: 0.35,
        },
      ),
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

function buildStorageLower(scope: ItemModelScope): boolean {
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

  if (modelItem.type === 'sideboard') {
    const sideboardNominalHeight = Math.max(itemHeight, 1.8),
      sideboardLowerBlockHeight = sideboardNominalHeight * 0.39,
      sideboardNicheHeight = sideboardNominalHeight * 0.22,
      sideboardNicheTop = sideboardLowerBlockHeight + sideboardNicheHeight,
      sideboardUpperBlockHeight = sideboardNominalHeight - sideboardNicheTop,
      sideboardDoorFrontColor = furnitureSoft,
      sideboardDoorPanelWidth = itemWidth * 0.31,
      sideboardLowerDoorHeight = sideboardLowerBlockHeight * 0.88,
      sideboardUpperDoorHeight = sideboardUpperBlockHeight * 0.86,
      sideboardCounterThickness = 0.045,
      sideboardCounterBottom = sideboardLowerBlockHeight - sideboardCounterThickness * 0.5,
      sideboardCounterTop = sideboardLowerBlockHeight + sideboardCounterThickness * 0.5
    box(itemModelNode, [itemWidth, sideboardCounterBottom, depth], [0, sideboardCounterBottom * 0.5, 0], furniture, {
      roughness: 0.58,
    }),
      box(itemModelNode, [itemWidth, 0.045, depth], [0, sideboardLowerBlockHeight, 0], furnitureSoft, {
        roughness: 0.5,
      }),
      box(
        itemModelNode,
        [itemWidth, sideboardNicheTop - sideboardCounterTop, 0.045],
        [0, (sideboardCounterTop + sideboardNicheTop) * 0.5, -depth * 0.46],
        furniture,
        {
          rounded: false,
          roughness: 0.62,
        },
      ),
      box(
        itemModelNode,
        [itemWidth, sideboardUpperBlockHeight, depth],
        [0, sideboardNicheTop + sideboardUpperBlockHeight * 0.5, 0],
        furniture,
        {
          roughness: 0.58,
        },
      )
    for (const sideboardDoorOffset of [-0.33, 0, 0.33])
      box(
        itemModelNode,
        [sideboardDoorPanelWidth, sideboardLowerDoorHeight, 0.026],
        [itemWidth * sideboardDoorOffset, sideboardLowerBlockHeight * 0.48, depth * 0.515],
        sideboardDoorFrontColor,
        {
          rounded: false,
          roughness: 0.45,
        },
      ),
        box(
          itemModelNode,
          [sideboardDoorPanelWidth, sideboardUpperDoorHeight, 0.026],
          [itemWidth * sideboardDoorOffset, sideboardNicheTop + sideboardUpperBlockHeight * 0.5, depth * 0.515],
          sideboardDoorFrontColor,
          {
            rounded: false,
            roughness: 0.45,
          },
        )
    return true
  } else if (modelItem.type === 'shoecabinet') {
    const shoecabinetNominalHeight = Math.max(itemHeight, 1.9),
      shoecabinetBoardColor = furnitureSoft,
      shoecabinetTopColor = furnitureSoft,
      shoecabinetLeftColumnWidth = itemWidth * 0.5,
      shoecabinetRightColumnWidth = itemWidth * 0.5,
      shoecabinetLeftColumnX = -itemWidth * 0.25,
      shoecabinetRightColumnX = itemWidth * 0.25,
      shoecabinetBenchBlockHeight = shoecabinetNominalHeight * 0.22,
      shoecabinetUpperBlockHeight = shoecabinetNominalHeight * 0.43,
      shoecabinetMidBlockHeight = shoecabinetNominalHeight * 0.21,
      shoecabinetTopBlockHeight = shoecabinetNominalHeight * 0.37
    box(
      itemModelNode,
      [itemWidth * 0.98, shoecabinetNominalHeight * 0.93, 0.045],
      [0, shoecabinetNominalHeight * 0.48, -depth * 0.47],
      furniture,
      {
        rounded: false,
        roughness: 0.62,
      },
    ),
      box(
        itemModelNode,
        [shoecabinetLeftColumnWidth, shoecabinetBenchBlockHeight * 0.56, depth * 0.92],
        [shoecabinetLeftColumnX, shoecabinetBenchBlockHeight * 0.35, 0],
        furniture,
        {
          roughness: 0.56,
        },
      ),
      box(
        itemModelNode,
        [shoecabinetLeftColumnWidth * 1.02, 0.055, depth * 1.04],
        [shoecabinetLeftColumnX, shoecabinetBenchBlockHeight * 0.67, 0],
        shoecabinetTopColor,
        {
          roughness: 0.5,
        },
      ),
      box(
        itemModelNode,
        [shoecabinetRightColumnWidth, shoecabinetUpperBlockHeight, depth],
        [shoecabinetRightColumnX, shoecabinetUpperBlockHeight * 0.5, 0],
        furniture,
        {
          roughness: 0.58,
        },
      )
    for (const shoecabinetBenchHandleOffset of [-0.245, 0.245])
      box(
        itemModelNode,
        [shoecabinetRightColumnWidth * 0.47, shoecabinetUpperBlockHeight * 0.84, 0.026],
        [
          shoecabinetRightColumnX + shoecabinetRightColumnWidth * shoecabinetBenchHandleOffset,
          shoecabinetUpperBlockHeight * 0.48,
          depth * 0.515,
        ],
        shoecabinetBoardColor,
        {
          rounded: false,
          roughness: 0.45,
        },
      )
    const shoecabinetMidBlockY = shoecabinetNominalHeight - shoecabinetMidBlockHeight - 0.045
    box(
      itemModelNode,
      [shoecabinetLeftColumnWidth, shoecabinetMidBlockHeight, depth],
      [shoecabinetLeftColumnX, shoecabinetMidBlockY + shoecabinetMidBlockHeight * 0.5, 0],
      furniture,
      {
        roughness: 0.58,
      },
    )
    for (const shoecabinetMidHandleOffset of [-0.245, 0.245])
      box(
        itemModelNode,
        [shoecabinetLeftColumnWidth * 0.47, shoecabinetMidBlockHeight * 0.86, 0.026],
        [
          shoecabinetLeftColumnX + shoecabinetLeftColumnWidth * shoecabinetMidHandleOffset,
          shoecabinetMidBlockY + shoecabinetMidBlockHeight * 0.5,
          depth * 0.515,
        ],
        shoecabinetBoardColor,
        {
          rounded: false,
          roughness: 0.45,
        },
      )
    const shoecabinetTopBlockY = shoecabinetNominalHeight - shoecabinetTopBlockHeight - 0.045
    box(
      itemModelNode,
      [shoecabinetRightColumnWidth, shoecabinetTopBlockHeight, depth],
      [shoecabinetRightColumnX, shoecabinetTopBlockY + shoecabinetTopBlockHeight * 0.5, 0],
      furniture,
      {
        roughness: 0.58,
      },
    )
    for (const shoecabinetTopHandleOffset of [-0.245, 0.245])
      box(
        itemModelNode,
        [shoecabinetRightColumnWidth * 0.47, shoecabinetTopBlockHeight * 0.9, 0.026],
        [
          shoecabinetRightColumnX + shoecabinetRightColumnWidth * shoecabinetTopHandleOffset,
          shoecabinetTopBlockY + shoecabinetTopBlockHeight * 0.5,
          depth * 0.515,
        ],
        shoecabinetBoardColor,
        {
          rounded: false,
          roughness: 0.45,
        },
      )
    return true
  } else if (modelItem.type === 'cabinet') {
    box(itemModelNode, [itemWidth, itemHeight, depth], [0, itemHeight / 2, 0], furniture),
      box(itemModelNode, [0.018, itemHeight * 0.9, depth * 1.01], [0, itemHeight * 0.52, depth * 0.01], furnitureDark),
      box(itemModelNode, [0.025, 0.16, 0.035], [-0.08, itemHeight * 0.55, depth * 0.515], furnitureLight, {
        metalness: 0.55,
      }),
      box(itemModelNode, [0.025, 0.16, 0.035], [0.08, itemHeight * 0.55, depth * 0.515], furnitureLight, {
        metalness: 0.55,
      })
    return true
  } else if (modelItem.type === 'glasscabinet') {
    const glasscabinetFrameThickness = Math.min(Math.max(Math.min(itemWidth, depth) * 0.1, 0.032), 0.058),
      glasscabinetBackThickness = Math.min(Math.max(depth * 0.075, 0.018), 0.032),
      glasscabinetMullionWidth = Math.min(Math.max(itemWidth * 0.014, 0.016), 0.03),
      glasscabinetInnerWidth = Math.max(itemWidth - glasscabinetFrameThickness * 2, itemWidth * 0.7),
      glasscabinetLowerRatio = 0.13,
      glasscabinetTowerRatio = 0.3,
      glasscabinetShelfCount = 4,
      glasscabinetLowerShelfY = itemHeight * glasscabinetLowerRatio,
      glasscabinetTowerBaseY = itemHeight * glasscabinetTowerRatio,
      glasscabinetTowerHeight = itemHeight - glasscabinetFrameThickness - glasscabinetTowerBaseY,
      glasscabinetShelfSpacing = glasscabinetTowerHeight / glasscabinetShelfCount,
      glasscabinetColumnRatios = [0.56, 0.24, 0.2],
      glasscabinetColumnOffsets = [
        0,
        glasscabinetColumnRatios[0],
        glasscabinetColumnRatios[0] + glasscabinetColumnRatios[1],
      ],
      slice = glasscabinetColumnOffsets.slice(1),
      glasscabinetDoorGap = Math.max(itemWidth * 0.005, 0.005),
      glasscabinetFrontZ = depth * 0.5 + 0.012,
      glasscabinetFrameOptions = {
        rounded: false,
        roughness: 0.62,
        metalness: 0.015,
      },
      glasscabinetShelfOptions = {
        rounded: false,
        roughness: 0.48,
        metalness: 0.035,
      },
      glasscabinetGlassOptions = {
        rounded: false,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
        side: THREE.DoubleSide,
        roughness: 0.08,
        metalness: 0.08,
        castShadow: false,
        receiveShadow: false,
        renderOrder: 7,
      },
      glasscabinetHighlightOptions = {
        rounded: false,
        transparent: true,
        opacity: 0.5,
        depthWrite: false,
        roughness: 0.12,
        metalness: 0,
        castShadow: false,
        receiveShadow: false,
        renderOrder: 8,
      }
    box(
      itemModelNode,
      [glasscabinetFrameThickness, itemHeight, depth],
      [-itemWidth * 0.5 + glasscabinetFrameThickness * 0.5, itemHeight * 0.5, 0],
      furniture,
      glasscabinetFrameOptions,
    ),
      box(
        itemModelNode,
        [glasscabinetFrameThickness, itemHeight, depth],
        [itemWidth * 0.5 - glasscabinetFrameThickness * 0.5, itemHeight * 0.5, 0],
        furniture,
        glasscabinetFrameOptions,
      ),
      box(
        itemModelNode,
        [itemWidth, itemHeight, glasscabinetBackThickness + 0.004],
        [0, itemHeight * 0.5, -depth * 0.5 + glasscabinetBackThickness * 0.5 - 0.002],
        furniture,
        glasscabinetFrameOptions,
      ),
      box(
        itemModelNode,
        [itemWidth, glasscabinetFrameThickness, depth],
        [0, itemHeight - glasscabinetFrameThickness * 0.5, 0],
        furniture,
        glasscabinetFrameOptions,
      )
    for (let glasscabinetShelfIndex = 0; glasscabinetShelfIndex < glasscabinetShelfCount; glasscabinetShelfIndex += 1)
      box(
        itemModelNode,
        [glasscabinetInnerWidth, glasscabinetFrameThickness * 0.72, depth * 0.9],
        [0, glasscabinetTowerBaseY + glasscabinetShelfSpacing * glasscabinetShelfIndex, -depth * 0.025],
        furnitureSoft,
        glasscabinetFrameOptions,
      )
    box(
      itemModelNode,
      [glasscabinetInnerWidth, glasscabinetFrameThickness * 0.72, depth * 0.9],
      [0, glasscabinetLowerShelfY, -depth * 0.025],
      furnitureSoft,
      glasscabinetFrameOptions,
    )
    for (const glasscabinetDividerRatio of slice) {
      const glasscabinetDividerX = -glasscabinetInnerWidth * 0.5 + glasscabinetInnerWidth * glasscabinetDividerRatio
      box(
        itemModelNode,
        [glasscabinetFrameThickness * 0.72, itemHeight - glasscabinetFrameThickness, depth * 0.9],
        [glasscabinetDividerX, (itemHeight - glasscabinetFrameThickness) * 0.5, -depth * 0.025],
        furniture,
        glasscabinetFrameOptions,
      )
    }
    const glasscabinetTowerGlassHeight =
        glasscabinetTowerBaseY - glasscabinetLowerShelfY - glasscabinetFrameThickness * 0.9,
      glasscabinetDoorWidths = [
        glasscabinetInnerWidth * glasscabinetColumnRatios[0],
        glasscabinetInnerWidth * (1 - glasscabinetColumnRatios[0]),
      ]
    let glasscabinetDoorCursor = -glasscabinetInnerWidth * 0.5
    for (
      let glasscabinetDoorIndex = 0;
      glasscabinetDoorIndex < glasscabinetDoorWidths.length;
      glasscabinetDoorIndex += 1
    ) {
      const glasscabinetDoorWidth = glasscabinetDoorWidths[glasscabinetDoorIndex] - glasscabinetDoorGap,
        glasscabinetDoorX = glasscabinetDoorCursor + glasscabinetDoorWidths[glasscabinetDoorIndex] * 0.5
      box(
        itemModelNode,
        [glasscabinetDoorWidth, glasscabinetTowerGlassHeight, 0.03],
        [
          glasscabinetDoorX,
          glasscabinetLowerShelfY + (glasscabinetTowerBaseY - glasscabinetLowerShelfY) * 0.5,
          glasscabinetFrontZ,
        ],
        glasscabinetDoorIndex ? furnitureSoft : furniture,
        {
          ...glasscabinetShelfOptions,
          roughness: 0.56,
        },
      ),
        (glasscabinetDoorCursor += glasscabinetDoorWidths[glasscabinetDoorIndex])
    }
    for (
      let glasscabinetColumnIndex = 0;
      glasscabinetColumnIndex < glasscabinetColumnRatios.length;
      glasscabinetColumnIndex += 1
    ) {
      const glasscabinetColumnX =
          -glasscabinetInnerWidth * 0.5 + glasscabinetInnerWidth * glasscabinetColumnOffsets[glasscabinetColumnIndex],
        glasscabinetColumnWidth = glasscabinetInnerWidth * glasscabinetColumnRatios[glasscabinetColumnIndex],
        glasscabinetColumnCenterX = glasscabinetColumnX + glasscabinetColumnWidth * 0.5,
        glasscabinetWindowWidth = Math.max(
          glasscabinetColumnWidth - glasscabinetMullionWidth * 1.65,
          glasscabinetColumnWidth * 0.76,
        ),
        glasscabinetWindowHeight = Math.max(
          glasscabinetTowerHeight - glasscabinetMullionWidth * 1.55,
          glasscabinetTowerHeight * 0.86,
        )
      box(
        itemModelNode,
        [glasscabinetWindowWidth, glasscabinetWindowHeight, 0.018],
        [glasscabinetColumnCenterX, glasscabinetTowerBaseY + glasscabinetTowerHeight * 0.5, glasscabinetFrontZ],
        backgroundSettingsSnapshot.glass,
        glasscabinetGlassOptions,
      ),
        box(
          itemModelNode,
          [glasscabinetMullionWidth, glasscabinetTowerHeight, 0.032],
          [
            glasscabinetColumnX + glasscabinetMullionWidth * 0.5,
            glasscabinetTowerBaseY + glasscabinetTowerHeight * 0.5,
            glasscabinetFrontZ + 0.009,
          ],
          furniture,
          glasscabinetShelfOptions,
        ),
        glasscabinetColumnIndex === glasscabinetColumnRatios.length - 1 &&
          box(
            itemModelNode,
            [glasscabinetMullionWidth, glasscabinetTowerHeight, 0.032],
            [
              glasscabinetColumnX + glasscabinetColumnWidth - glasscabinetMullionWidth * 0.5,
              glasscabinetTowerBaseY + glasscabinetTowerHeight * 0.5,
              glasscabinetFrontZ + 0.009,
            ],
            furniture,
            glasscabinetShelfOptions,
          )
      const glasscabinetHandleWidth = Math.max(glasscabinetWindowWidth * 0.025, 0.007)
      box(
        itemModelNode,
        [glasscabinetHandleWidth, glasscabinetWindowHeight * 0.88, 0.006],
        [
          glasscabinetColumnCenterX - glasscabinetWindowWidth * 0.37,
          glasscabinetTowerBaseY + glasscabinetTowerHeight * 0.52,
          glasscabinetFrontZ + 0.014,
        ],
        14282227,
        glasscabinetHighlightOptions,
      ),
        box(
          itemModelNode,
          [glasscabinetWindowWidth * 0.34, Math.max(glasscabinetMullionWidth * 0.11, 0.004), 0.006],
          [
            glasscabinetColumnCenterX - glasscabinetWindowWidth * 0.18,
            glasscabinetTowerBaseY + glasscabinetTowerHeight * 0.88,
            glasscabinetFrontZ + 0.014,
          ],
          15267578,
          glasscabinetHighlightOptions,
        )
    }
    box(
      itemModelNode,
      [glasscabinetInnerWidth, glasscabinetMullionWidth, 0.032],
      [0, glasscabinetTowerBaseY + glasscabinetMullionWidth * 0.5, glasscabinetFrontZ + 0.009],
      furniture,
      glasscabinetShelfOptions,
    ),
      box(
        itemModelNode,
        [glasscabinetInnerWidth, glasscabinetMullionWidth, 0.032],
        [0, itemHeight - glasscabinetFrameThickness - glasscabinetMullionWidth * 0.5, glasscabinetFrontZ + 0.009],
        furniture,
        glasscabinetShelfOptions,
      )
    const glasscabinetBottleColors = [14736852, 13025203, 10327434, 7301474, furnitureSoft, furnitureLight],
      glasscabinetBottleRow = (
        glasscabinetBottleColumnIndex: any,
        glasscabinetBottleRowIndex: any,
        glasscabinetBottleCount = 5,
        glasscabinetBottleSeed = 0,
      ) => {
        const glasscabinetBottleZoneWidth =
            glasscabinetInnerWidth * glasscabinetColumnRatios[glasscabinetBottleColumnIndex],
          glasscabinetBottleZoneX =
            -glasscabinetInnerWidth * 0.5 +
            glasscabinetInnerWidth * glasscabinetColumnOffsets[glasscabinetBottleColumnIndex],
          glasscabinetBottleBaseY =
            glasscabinetTowerBaseY +
            glasscabinetShelfSpacing * glasscabinetBottleRowIndex +
            glasscabinetFrameThickness * 0.42,
          glasscabinetBottleGap = Math.max(glasscabinetBottleZoneWidth * 0.022, 0.004),
          glasscabinetBottleWidth =
            (glasscabinetBottleZoneWidth * 0.72 - glasscabinetBottleGap * (glasscabinetBottleCount - 1)) /
            glasscabinetBottleCount
        let glasscabinetBottleCursor = glasscabinetBottleZoneX + glasscabinetBottleZoneWidth * 0.13
        for (
          let glasscabinetBottleIndex = 0;
          glasscabinetBottleIndex < glasscabinetBottleCount;
          glasscabinetBottleIndex += 1
        ) {
          const glasscabinetBottleEachWidth =
              glasscabinetBottleWidth *
              [0.8, 1.05, 0.9, 0.72, 0.96][(glasscabinetBottleIndex + glasscabinetBottleSeed) % 5],
            glasscabinetBottleEachHeight =
              glasscabinetShelfSpacing *
              [0.48, 0.58, 0.52, 0.64, 0.55][(glasscabinetBottleIndex * 2 + glasscabinetBottleSeed) % 5]
          box(
            itemModelNode,
            [glasscabinetBottleEachWidth, glasscabinetBottleEachHeight, depth * 0.42],
            [
              glasscabinetBottleCursor + glasscabinetBottleEachWidth * 0.5,
              glasscabinetBottleBaseY + glasscabinetBottleEachHeight * 0.5,
              depth * 0.12,
            ],
            glasscabinetBottleColors[
              (glasscabinetBottleIndex + glasscabinetBottleSeed) % glasscabinetBottleColors.length
            ],
            {
              radius: Math.min(glasscabinetBottleEachWidth * 0.12, 0.009),
              roughness: 0.78,
              metalness: 0,
            },
          ),
            (glasscabinetBottleCursor += glasscabinetBottleEachWidth + glasscabinetBottleGap)
        }
      },
      glasscabinetPlatterRow = (
        glasscabinetPlatterColumnIndex: any,
        glasscabinetPlatterRowIndex: any,
        glasscabinetPlatterCount = 3,
        glasscabinetPlatterSeed = 0,
      ) => {
        const glasscabinetPlatterZoneWidth =
            glasscabinetInnerWidth * glasscabinetColumnRatios[glasscabinetPlatterColumnIndex],
          glasscabinetPlatterZoneX =
            -glasscabinetInnerWidth * 0.5 +
            glasscabinetInnerWidth * glasscabinetColumnOffsets[glasscabinetPlatterColumnIndex] +
            glasscabinetPlatterZoneWidth * 0.5,
          glasscabinetPlatterBaseY =
            glasscabinetTowerBaseY +
            glasscabinetShelfSpacing * glasscabinetPlatterRowIndex +
            glasscabinetFrameThickness * 0.42
        for (
          let glasscabinetPlatterIndex = 0;
          glasscabinetPlatterIndex < glasscabinetPlatterCount;
          glasscabinetPlatterIndex += 1
        )
          box(
            itemModelNode,
            [glasscabinetPlatterZoneWidth * 0.56, glasscabinetFrameThickness * 0.48, depth * 0.4],
            [
              glasscabinetPlatterZoneX,
              glasscabinetPlatterBaseY + glasscabinetFrameThickness * (0.3 + glasscabinetPlatterIndex * 0.52),
              depth * 0.12,
            ],
            glasscabinetBottleColors[
              (glasscabinetPlatterIndex + glasscabinetPlatterSeed) % glasscabinetBottleColors.length
            ],
            {
              radius: 0.006,
              roughness: 0.78,
              metalness: 0,
            },
          )
      }
    glasscabinetBottleRow(0, 1, 7, 0),
      glasscabinetBottleRow(2, 2, 4, 2),
      glasscabinetPlatterRow(0, 0, 3, 2),
      glasscabinetPlatterRow(1, 2, 3, 4)
    for (const [glasscabinetJarColumnIndex, glasscabinetJarRowIndex, glasscabinetJarScale, glasscabinetJarColor] of [
      [1, 1, 0.16, 12169895],
      [0, 2, 0.075, 9406334],
      [2, 3, 0.14, 13749184],
    ]) {
      const glasscabinetJarZoneWidth = glasscabinetInnerWidth * glasscabinetColumnRatios[glasscabinetJarColumnIndex],
        glasscabinetJarX =
          -glasscabinetInnerWidth * 0.5 +
          glasscabinetInnerWidth * glasscabinetColumnOffsets[glasscabinetJarColumnIndex] +
          glasscabinetJarZoneWidth * 0.5,
        glasscabinetJarY =
          glasscabinetTowerBaseY +
          glasscabinetShelfSpacing * glasscabinetJarRowIndex +
          glasscabinetFrameThickness * 0.42
      cyl(
        itemModelNode,
        [
          glasscabinetJarZoneWidth * glasscabinetJarScale * 0.72,
          glasscabinetJarZoneWidth * glasscabinetJarScale,
          glasscabinetShelfSpacing * 0.46,
        ],
        [glasscabinetJarX, glasscabinetJarY + glasscabinetShelfSpacing * 0.23, depth * 0.12],
        glasscabinetJarColor,
        {
          segments: 24,
          roughness: 0.68,
        },
      )
    }
    return true
  }
  return false
}

/** 物品模型分派族：storage-upper。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

function buildStorageUpper(scope: ItemModelScope): boolean {
  const {
    createWallSideMaterial,
    createWallTopMaterial,
    lampsLayerIndex,
    itemModelNode,
    modelItem,
    itemWidth,
    depth,
    itemHeight,
    backgroundSettingsSnapshot,
    furniture,
    furnitureSoft,
    furnitureLight,
  } = scope

  if (modelItem.type === 'bookcase') {
    const bookcaseFrameThickness = Math.min(Math.max(Math.min(itemWidth, depth) * 0.11, 0.032), 0.062),
      bookcaseBackThickness = Math.min(Math.max(depth * 0.075, 0.018), 0.032),
      bookcaseInnerWidth = Math.max(itemWidth - bookcaseFrameThickness * 2, itemWidth * 0.72),
      bookcaseUpperRatio = 0.255,
      bookcaseShelfRatios = [bookcaseUpperRatio, 0.47, 0.59, 0.79],
      bookcaseTopInnerY = itemHeight - bookcaseFrameThickness * 0.5,
      bookcaseWingWidth = bookcaseInnerWidth * 0.27,
      bookcaseLeftWingX = itemWidth * 0.5 - bookcaseFrameThickness * 1.5 - bookcaseWingWidth,
      bookcaseRightBayWidth = bookcaseInnerWidth - bookcaseWingWidth - bookcaseFrameThickness,
      bookcaseRightBayX = -bookcaseInnerWidth * 0.5 + bookcaseRightBayWidth * 0.5,
      bookcaseRightBayCenterX = bookcaseInnerWidth * 0.5 - bookcaseWingWidth * 0.5,
      bookcaseFrameOptions = {
        rounded: false,
        roughness: 0.62,
        metalness: 0.015,
      },
      bookcaseFrontZ = depth * 0.5 + 0.013
    box(
      itemModelNode,
      [bookcaseFrameThickness, itemHeight, depth],
      [-itemWidth * 0.5 + bookcaseFrameThickness * 0.5, itemHeight * 0.5, 0],
      furniture,
      bookcaseFrameOptions,
    ),
      box(
        itemModelNode,
        [bookcaseFrameThickness, itemHeight, depth],
        [itemWidth * 0.5 - bookcaseFrameThickness * 0.5, itemHeight * 0.5, 0],
        furniture,
        bookcaseFrameOptions,
      ),
      box(
        itemModelNode,
        [itemWidth, itemHeight, bookcaseBackThickness + 0.004],
        [0, itemHeight * 0.5, -depth * 0.5 + bookcaseBackThickness * 0.5 - 0.002],
        furniture,
        bookcaseFrameOptions,
      ),
      box(
        itemModelNode,
        [bookcaseInnerWidth, itemHeight * bookcaseUpperRatio - bookcaseFrameThickness * 0.5, depth * 0.9],
        [0, itemHeight * bookcaseUpperRatio * 0.5, -depth * 0.025],
        furnitureSoft,
        {
          ...bookcaseFrameOptions,
          roughness: 0.66,
        },
      )
    for (const bookcaseShelfRatio of bookcaseShelfRatios)
      box(
        itemModelNode,
        [bookcaseInnerWidth, bookcaseFrameThickness, depth],
        [0, itemHeight * bookcaseShelfRatio, 0],
        furnitureSoft,
        bookcaseFrameOptions,
      )
    box(
      itemModelNode,
      [itemWidth, bookcaseFrameThickness, depth],
      [0, bookcaseTopInnerY, 0],
      furniture,
      bookcaseFrameOptions,
    )
    const bookcaseMidRailBottom = itemHeight * bookcaseShelfRatios[1] + bookcaseFrameThickness * 0.5,
      bookcaseMidRailTop = itemHeight - bookcaseFrameThickness
    box(
      itemModelNode,
      [bookcaseFrameThickness, bookcaseMidRailTop - bookcaseMidRailBottom, depth],
      [bookcaseLeftWingX, (bookcaseMidRailTop + bookcaseMidRailBottom) * 0.5, 0],
      furniture,
      bookcaseFrameOptions,
    )
    const bookcaseDividerCount = 3,
      bookcaseDividerWidth = bookcaseFrameThickness * 0.72,
      bookcaseDividerTopY = itemHeight * bookcaseUpperRatio - bookcaseFrameThickness * 0.5,
      bookcaseDividerHeight = Math.max(bookcaseDividerTopY - bookcaseDividerWidth, itemHeight * 0.16),
      bookcaseDividerGap = Math.max(itemWidth * 0.008, 0.008),
      bookcaseDividerOffsetX = -bookcaseInnerWidth * 0.18,
      bookcaseLeftDividerWidth = bookcaseDividerOffsetX + bookcaseInnerWidth * 0.5 - bookcaseDividerGap * 0.5,
      bookcaseRightDividerWidth = bookcaseInnerWidth - bookcaseLeftDividerWidth - bookcaseDividerGap,
      bookcaseDividerEachHeight =
        (bookcaseDividerHeight - bookcaseDividerGap * (bookcaseDividerCount - 1)) / bookcaseDividerCount
    for (let bookcaseDividerIndex = 0; bookcaseDividerIndex < bookcaseDividerCount; bookcaseDividerIndex += 1) {
      const bookcaseDividerY =
        bookcaseDividerWidth +
        bookcaseDividerEachHeight * 0.5 +
        bookcaseDividerIndex * (bookcaseDividerEachHeight + bookcaseDividerGap)
      box(
        itemModelNode,
        [bookcaseLeftDividerWidth, bookcaseDividerEachHeight, 0.026],
        [-bookcaseInnerWidth * 0.5 + bookcaseLeftDividerWidth * 0.5, bookcaseDividerY, bookcaseFrontZ],
        furniture,
        {
          ...bookcaseFrameOptions,
          roughness: 0.55,
        },
      ),
        box(
          itemModelNode,
          [bookcaseRightDividerWidth, bookcaseDividerEachHeight, 0.026],
          [
            bookcaseDividerOffsetX + bookcaseDividerGap * 0.5 + bookcaseRightDividerWidth * 0.5,
            bookcaseDividerY,
            bookcaseFrontZ,
          ],
          furnitureSoft,
          {
            ...bookcaseFrameOptions,
            roughness: 0.55,
          },
        )
    }
    const bookcaseBackBraceHeight =
      itemHeight * (bookcaseShelfRatios[2] - bookcaseShelfRatios[1]) - bookcaseFrameThickness * 1.15
    box(
      itemModelNode,
      [bookcaseRightBayWidth * 0.97, bookcaseBackBraceHeight, 0.028],
      [bookcaseRightBayX, itemHeight * (bookcaseShelfRatios[1] + bookcaseShelfRatios[2]) * 0.5, bookcaseFrontZ],
      furniture,
      {
        ...bookcaseFrameOptions,
        roughness: 0.54,
      },
    )
    const bookcaseBookColors = [14276045, 12499117, 10459536, 7828334, furnitureLight, furnitureSoft],
      bookcaseBookRow = ({
        startX: bookcaseRowStartX,
        maxWidth: bookcaseRowMaxWidth,
        shelfY: bookcaseRowShelfY,
        availableHeight: bookcaseRowHeight,
        count: bookcaseRowCount = 6,
        seed: bookcaseRowSeed = 0,
      }: any) => {
        const bookcaseBookGap = Math.max(bookcaseRowMaxWidth * 0.018, 0.006),
          bookcaseBookWidth = Math.max(
            (bookcaseRowMaxWidth - bookcaseBookGap * (bookcaseRowCount + 1)) / bookcaseRowCount,
            0.026,
          )
        let bookcaseBookCursor = bookcaseRowStartX + bookcaseBookGap
        for (let bookcaseBookIndex = 0; bookcaseBookIndex < bookcaseRowCount; bookcaseBookIndex += 1) {
          const bookcaseBookWidthRatio = [0.72, 0.9, 0.78, 1.04, 0.82, 0.68][(bookcaseBookIndex + bookcaseRowSeed) % 6],
            bookcaseBookWidthValue = bookcaseBookWidth * bookcaseBookWidthRatio,
            bookcaseBookHeightRatio = [0.72, 0.88, 0.78, 0.94, 0.82, 0.68][
              (bookcaseBookIndex * 2 + bookcaseRowSeed) % 6
            ],
            bookcaseBookHeightValue = bookcaseRowHeight * bookcaseBookHeightRatio
          if (bookcaseBookCursor + bookcaseBookWidthValue > bookcaseRowStartX + bookcaseRowMaxWidth - bookcaseBookGap)
            break
          const bookcaseBookMesh = box(
            itemModelNode,
            [
              bookcaseBookWidthValue,
              bookcaseBookHeightValue,
              depth * (0.47 + ((bookcaseBookIndex + bookcaseRowSeed) % 3) * 0.045),
            ],
            [
              bookcaseBookCursor + bookcaseBookWidthValue * 0.5,
              bookcaseRowShelfY + bookcaseBookHeightValue * 0.5,
              depth * 0.15,
            ],
            bookcaseBookColors[(bookcaseBookIndex + bookcaseRowSeed) % bookcaseBookColors.length],
            {
              radius: Math.min(bookcaseBookWidthValue * 0.14, 0.012),
              roughness: 0.78,
              metalness: 0,
            },
          )
          bookcaseBookIndex === bookcaseRowCount - 1 &&
            bookcaseRowSeed % 2 === 1 &&
            (bookcaseBookMesh.rotation.z = -0.07),
            (bookcaseBookCursor += bookcaseBookWidthValue + bookcaseBookGap)
        }
      },
      bookcaseJarRow = (
        bookcaseJarX: any,
        bookcaseJarY: any,
        bookcaseJarWidth: any,
        bookcaseJarCount = 3,
        bookcaseJarSeed = 0,
      ) => {
        for (let bookcaseJarIndex = 0; bookcaseJarIndex < bookcaseJarCount; bookcaseJarIndex += 1)
          box(
            itemModelNode,
            [bookcaseJarWidth, bookcaseFrameThickness * 0.54, depth * 0.48],
            [bookcaseJarX, bookcaseJarY + bookcaseFrameThickness * (0.38 + bookcaseJarIndex * 0.56), depth * 0.15],
            bookcaseBookColors[(bookcaseJarIndex + bookcaseJarSeed) % bookcaseBookColors.length],
            {
              radius: 0.007,
              roughness: 0.78,
              metalness: 0,
            },
          )
      },
      bookcaseFirstShelfY = itemHeight * bookcaseShelfRatios[0] + bookcaseFrameThickness * 0.5
    bookcaseBookRow({
      startX: -bookcaseInnerWidth * 0.47,
      maxWidth: bookcaseInnerWidth * 0.29,
      shelfY: bookcaseFirstShelfY,
      availableHeight: itemHeight * 0.15,
      count: 5,
      seed: 2,
    }),
      bookcaseBookRow({
        startX: bookcaseInnerWidth * 0.04,
        maxWidth: bookcaseInnerWidth * 0.38,
        shelfY: bookcaseFirstShelfY,
        availableHeight: itemHeight * 0.16,
        count: 7,
        seed: 4,
      })
    const bookcaseSecondShelfY = itemHeight * bookcaseShelfRatios[1] + bookcaseFrameThickness * 0.5
    bookcaseBookRow({
      startX: bookcaseLeftWingX + bookcaseFrameThickness * 0.6,
      maxWidth: bookcaseWingWidth * 0.82,
      shelfY: bookcaseSecondShelfY,
      availableHeight: itemHeight * 0.075,
      count: 4,
      seed: 1,
    })
    const bookcaseThirdShelfY = itemHeight * bookcaseShelfRatios[2] + bookcaseFrameThickness * 0.5
    bookcaseBookRow({
      startX: -bookcaseInnerWidth * 0.47,
      maxWidth: bookcaseRightBayWidth * 0.42,
      shelfY: bookcaseThirdShelfY,
      availableHeight: itemHeight * 0.14,
      count: 6,
      seed: 0,
    }),
      box(
        itemModelNode,
        [bookcaseRightBayWidth * 0.17, itemHeight * 0.12, 0.022],
        [bookcaseRightBayX + bookcaseRightBayWidth * 0.27, bookcaseThirdShelfY + itemHeight * 0.065, depth * 0.22],
        11972517,
        {
          rounded: false,
          roughness: 0.5,
        },
      ),
      box(
        itemModelNode,
        [bookcaseRightBayWidth * 0.125, itemHeight * 0.085, 0.026],
        [bookcaseRightBayX + bookcaseRightBayWidth * 0.27, bookcaseThirdShelfY + itemHeight * 0.065, depth * 0.235],
        7762283,
        {
          rounded: false,
          roughness: 0.42,
        },
      ),
      bookcaseJarRow(bookcaseRightBayCenterX, bookcaseThirdShelfY, bookcaseWingWidth * 0.48, 3, 3)
    const bookcaseFourthShelfY = itemHeight * bookcaseShelfRatios[3] + bookcaseFrameThickness * 0.5
    bookcaseJarRow(
      bookcaseRightBayX - bookcaseRightBayWidth * 0.22,
      bookcaseFourthShelfY,
      bookcaseRightBayWidth * 0.24,
      2,
      1,
    ),
      cyl(
        itemModelNode,
        [bookcaseRightBayWidth * 0.055, bookcaseRightBayWidth * 0.075, itemHeight * 0.12],
        [bookcaseRightBayX - bookcaseRightBayWidth * 0.08, bookcaseFourthShelfY + itemHeight * 0.06, depth * 0.12],
        5196615,
        {
          segments: 22,
          roughness: 0.66,
        },
      ),
      cyl(
        itemModelNode,
        [bookcaseRightBayWidth * 0.045, bookcaseRightBayWidth * 0.064, itemHeight * 0.15],
        [bookcaseRightBayX + bookcaseRightBayWidth * 0.08, bookcaseFourthShelfY + itemHeight * 0.075, depth * 0.12],
        6643802,
        {
          segments: 22,
          roughness: 0.66,
        },
      ),
      bookcaseJarRow(bookcaseRightBayCenterX, bookcaseFourthShelfY, bookcaseWingWidth * 0.5, 2, 4)
    return true
  } else if (modelItem.type === 'shelf') {
    const shelfPostSize = Math.min(Math.max(Math.min(itemWidth, depth) * 0.07, 0.028), 0.052),
      shelfBoardThickness = Math.min(Math.max(itemHeight * 0.022, 0.028), 0.052),
      shelfBoardDepth = Math.max(depth - shelfPostSize * 1.4, depth * 0.78),
      shelfPostOptions = {
        rounded: false,
        metalness: 0.62,
        roughness: 0.28,
      },
      shelfBoardOptions = {
        rounded: false,
        metalness: 0.18,
        roughness: 0.48,
      }
    for (const shelfPostX of [-itemWidth * 0.5 + shelfPostSize * 0.5, itemWidth * 0.5 - shelfPostSize * 0.5])
      for (const shelfPostZ of [-depth * 0.5 + shelfPostSize * 0.5, depth * 0.5 - shelfPostSize * 0.5])
        box(
          itemModelNode,
          [shelfPostSize, itemHeight, shelfPostSize],
          [shelfPostX, itemHeight * 0.5, shelfPostZ],
          furniture,
          shelfPostOptions,
        )
    for (const shelfHeightRatio of [0.04, 0.26, 0.49, 0.72, 0.96])
      box(
        itemModelNode,
        [itemWidth, shelfBoardThickness, shelfBoardDepth],
        [0, itemHeight * shelfHeightRatio, 0],
        shelfHeightRatio === 0.96 ? furnitureLight : furnitureSoft,
        shelfBoardOptions,
      ),
        box(
          itemModelNode,
          [itemWidth, shelfPostSize * 0.65, shelfPostSize],
          [0, itemHeight * shelfHeightRatio, -depth * 0.5 + shelfPostSize * 0.5],
          furniture,
          shelfPostOptions,
        )
    const shelfClearWidth = Math.max(itemWidth - shelfPostSize * 2, shelfPostSize),
      shelfTotalHeight = itemHeight * 0.84,
      shelfBraceLength = Math.hypot(shelfClearWidth, shelfTotalHeight)
    for (const shelfBraceSign of [-1, 1]) {
      const shelfDiagonalBrace = box(
        itemModelNode,
        [shelfPostSize * 0.48, shelfBraceLength, shelfPostSize * 0.42],
        [0, itemHeight * 0.5, -depth * 0.5 + shelfPostSize * 0.18],
        furniture,
        {
          ...shelfPostOptions,
          castShadow: false,
        },
      )
      shelfDiagonalBrace.rotation.z = shelfBraceSign * Math.atan2(shelfClearWidth, shelfTotalHeight)
    }
    return true
  } else if (modelItem.type === 'beam') {
    // 横梁：与柱子同一套墙体材质（配墙）。默认是闭合盒体；当调用方提供了 `structurePillars`（同层柱子）时，用结构布尔把梁切成柱外段，避免梁端插进柱体内部产生暗线（上游 `pillarBeamJoint`）。
    const beamWallOpacity = backgroundSettingsSnapshot.wallOpacity,
      beamSide = createWallSideMaterial(backgroundSettingsSnapshot.wall, beamWallOpacity, {
        depthWrite: false,
        depthFunc: THREE.LessDepth,
      }),
      beamCap = createWallTopMaterial(backgroundSettingsSnapshot.wall, beamWallOpacity, {
        topColor: backgroundSettingsSnapshot.wallTop ?? backgroundSettingsSnapshot.wall,
      }),
      beamPixelsPerMeter = Number(modelItem.pixelsPerMeter) || 100,
      beamJoint =
        Array.isArray(modelItem.structurePillars) && modelItem.structurePillars.length
          ? pillarBeamJoint(
              {
                // x/y 是平面像素（与 item 同口径），宽/深/高已经是米：`pillarBeamJoint` 内部只把 x/y 除以 pixelsPerMeter。
                x: Number(modelItem.x) || 0,
                y: Number(modelItem.y) || 0,
                width: itemWidth,
                depth: depth,
                height: itemHeight,
                rotation: Number(modelItem.rotation) || 0,
              },
              modelItem.structurePillars,
              beamPixelsPerMeter,
            )
          : null
    if (beamJoint) {
      const beamHeight = itemHeight,
        sideMesh = new THREE.Mesh(beamSideGeometry(THREE, beamJoint.sides, beamHeight), beamSide),
        topMesh = new THREE.Mesh(beamCapGeometry(THREE, beamJoint.top, beamHeight, false), beamCap),
        bottomMesh = new THREE.Mesh(beamCapGeometry(THREE, beamJoint.bottom, 0, true), beamCap)
      for (const part of [sideMesh, topMesh, bottomMesh]) {
        ;(part.castShadow = part !== bottomMesh),
          (part.receiveShadow = true),
          (part.renderOrder = 4),
          (part.userData.reflectionRole = 'wall'),
          part.layers.set(lampsLayerIndex),
          itemModelNode.add(part)
      }
      tagMaterialThemeSlot(beamSide, 'wall')
      tagMaterialThemeSlot(beamCap, 'wall')
      return true
    }
    const beamMesh = new THREE.Mesh(new THREE.BoxGeometry(itemWidth, itemHeight, depth), [
      beamSide,
      beamSide,
      beamCap,
      beamSide,
      beamSide,
      beamSide,
    ])
    ;(beamMesh.position.y = itemHeight * 0.5),
      (beamMesh.castShadow = true),
      (beamMesh.receiveShadow = true),
      (beamMesh.renderOrder = 4),
      (beamMesh.userData.reflectionRole = 'wall'),
      beamMesh.layers.set(lampsLayerIndex),
      tagMaterialThemeSlot(beamSide, 'wall'),
      itemModelNode.add(beamMesh)
    return true
  } else if (modelItem.type === 'pillar') {
    /** 方柱是**闭合盒子**、`createWallSideMaterial` 又是 `DoubleSide` + `depthWrite: false`：同一个像素会先后叠到近面与远面两层，所以每层直接用 `wallOpacity`，叠出来的浓度正好等于墙面的膜厚（`1 - (1 - wallOpacity)²`，与 `wallFilmOpacity` 同值）。 */
    const pillarWallOpacity = backgroundSettingsSnapshot.wallOpacity,
      wallSideMaterial = createWallSideMaterial(backgroundSettingsSnapshot.wall, pillarWallOpacity, {
        depthWrite: false,
        depthFunc: THREE.LessDepth,
      }),
      wallTopMaterial = createWallTopMaterial(backgroundSettingsSnapshot.wall, pillarWallOpacity, {
        topColor: backgroundSettingsSnapshot.wallTop ?? backgroundSettingsSnapshot.wall,
      }),
      pillarShape = normalizePillarShape(modelItem.pillarShape),
      pillarGeometry =
        pillarShape === 'square'
          ? new THREE.BoxGeometry(itemWidth, itemHeight, depth)
          : buildPillarSolidGeometry(pillarShape, itemWidth, depth, itemHeight),
      pillarMesh = new THREE.Mesh(
        pillarGeometry,
        pillarShape === 'square'
          ? [wallSideMaterial, wallSideMaterial, wallTopMaterial, wallSideMaterial, wallSideMaterial, wallSideMaterial]
          : [wallTopMaterial, wallSideMaterial],
      )
    ;(pillarMesh.position.y = itemHeight * 0.5),
      setWallGradientHeight(THREE, pillarMesh.geometry, 'y', itemHeight * 0.5, 1, itemHeight),
      (pillarMesh.castShadow = true),
      (pillarMesh.receiveShadow = true),
      (pillarMesh.renderOrder = 4),
      (pillarMesh.userData.reflectionRole = 'wall'),
      pillarMesh.layers.set(lampsLayerIndex),
      itemModelNode.add(pillarMesh)
    return true
  } else if (modelItem.type === 'wallcabinet') {
    const wallcabinetLowerHeight = itemHeight * 0.28,
      wallcabinetUpperHeight = itemHeight - wallcabinetLowerHeight,
      wallcabinetCounterY = 1.4 + wallcabinetLowerHeight,
      wallcabinetPanelThickness = Math.min(0.045, itemWidth * 0.15, depth * 0.2, wallcabinetLowerHeight * 0.2),
      wallcabinetInnerWidth = itemWidth - wallcabinetPanelThickness * 2,
      wallcabinetBottomY = 1.4 - wallcabinetPanelThickness / 2,
      wallcabinetTopY = 1.4 + itemHeight,
      wallcabinetCeilingY = wallcabinetCounterY + wallcabinetPanelThickness / 2
    box(
      itemModelNode,
      [wallcabinetInnerWidth, wallcabinetTopY - wallcabinetCeilingY, depth],
      [0, (wallcabinetTopY + wallcabinetCeilingY) / 2, 0],
      furniture,
      {
        rounded: false,
      },
    ),
      box(
        itemModelNode,
        [
          wallcabinetInnerWidth,
          wallcabinetCeilingY - wallcabinetBottomY - wallcabinetPanelThickness * 2,
          wallcabinetPanelThickness,
        ],
        [0, (wallcabinetBottomY + wallcabinetCeilingY) / 2, -depth / 2 + wallcabinetPanelThickness / 2],
        furniture,
        {
          rounded: false,
          roughness: 0.62,
        },
      ),
      box(itemModelNode, [wallcabinetInnerWidth, wallcabinetPanelThickness, depth], [0, 1.4, 0], furnitureSoft, {
        rounded: false,
        roughness: 0.5,
      }),
      box(
        itemModelNode,
        [wallcabinetInnerWidth, wallcabinetPanelThickness, depth],
        [0, wallcabinetCounterY, 0],
        furnitureSoft,
        {
          rounded: false,
          roughness: 0.5,
        },
      ),
      box(
        itemModelNode,
        [wallcabinetPanelThickness, wallcabinetTopY - wallcabinetBottomY, depth],
        [-(itemWidth - wallcabinetPanelThickness) / 2, (wallcabinetBottomY + wallcabinetTopY) / 2, 0],
        furniture,
        {
          rounded: false,
        },
      ),
      box(
        itemModelNode,
        [wallcabinetPanelThickness, wallcabinetTopY - wallcabinetBottomY, depth],
        [(itemWidth - wallcabinetPanelThickness) / 2, (wallcabinetBottomY + wallcabinetTopY) / 2, 0],
        furniture,
        {
          rounded: false,
        },
      )
    const wallcabinetDoorWidth = itemWidth * 0.31
    for (const wallcabinetDoorOffset of [-0.33, 0, 0.33])
      box(
        itemModelNode,
        [wallcabinetDoorWidth, wallcabinetUpperHeight * 0.9, 0.026],
        [itemWidth * wallcabinetDoorOffset, wallcabinetCounterY + wallcabinetUpperHeight * 0.5, depth * 0.515],
        furnitureSoft,
        {
          rounded: false,
          roughness: 0.45,
        },
      )
    return true
  }
  return false
}

/** 物品模型总装的显式依赖与共享局部量。`StudioItemModelDeps` 全部为只读句柄；`ItemModelLocals` 是分派前由 `buildItemModel` 计算出的局部量。 */

export interface StudioItemModelDeps {
  /** 圆柱网格构件（宿主兄弟函数，切片内 69 处调用）。 */
  addCylinderMesh: (
    cylinderParent: any,
    cylinderRadiusTop: any,
    cylinderRadiusBottom: any,
    cylinderHeight: any,
    cylinderX: any,
    cylinderY: any,
    cylinderZ: any,
    cylinderColor: any,
    cylinderOptions?: any,
  ) => any
  /** 强调发光（选中态自发光的开关与强度）。 */
  applyAccentEmissive: (accentRoot: any, isAccentActive: any) => any
  /** 选中态判定（由选中种类 + id 生成 `userData` 引用）。 */
  createSelectionRef: (selectionKind: any, selectionId: any) => any
  /** 平面铭牌（地面文字贴图）。 */
  createPlanLabel: (labelSpec: any) => any
  /** 灯具模型（点 / 聚 / 带灯的光源与灯罩）。 */
  addLightModel: (lightModelParent: any, lightModelItem: any, shadowLightIdSet: any) => any
  /** 地毯网格。 */
  addRugMeshes: (rugParent: any, rugItem: any, rugBaseColor: any, rugInsetColor: any) => any
  /** 灯带预览（导出用光源示意，不进平面图）。 */
  addStripLightPreview: (stripPreviewParent: any, stripLightItem: any) => any
  /** 递归释放几何 / 材质 / 贴图。 */
  disposeObjectTree: (disposedRoot: any) => any
  /** 按类型合批子网格（合批前的材质签名去重也在里面）。 */
  mergeMeshesByType: (mergeRoot: any, mergeItemType: any) => any
  /** 墙面侧材质。 */
  createWallSideMaterial: (wallSideColor: any, wallSideOpacity: any, wallSideOptions?: any) => any
  /** 墙顶材质。 */
  createWallTopMaterial: (wallTopBaseColor: any, wallTopOpacity: any, wallTopOptions?: any) => any
  /** 外部模型优化（几何合并 / 顶点着色 / 命中盒裁剪）。 */
  applyItemOptimization: (modelSource: any, itemRecordRef: any, modelLoadOptions?: any) => any
  /** 标定比例（像素 / 米）。 */
  getPixelsPerMeter: () => number
  /** 封闭墙体回路（缓存进 `studioState.walls`）。 */
  cachedWallPolygons: (wallLoopList: any) => any
  /** 当前主题的视图设置。 */
  backgroundSettings: () => { warmWood?: boolean } & Record<string, any>
  /** 项目文档（只读遍历；可变的是它的字段，不是这个绑定）。 */
  studioState: any
  /** 电视模型构件的 deps 工厂（见 `./studio-television-model`），按需透传。 */
  studioTelevisionDeps: () => any
  /** 当前楼层 id。 */
  activeFloorId: string
  /** 嵌入舞台开关（影响灯光亮度上限与静态顶点着色）。 */
  isEmbeddedStage: boolean
  /** 是否开启性能诊断（决定是否统计三角面 / 外部网格）。 */
  isPerformanceDiagnostics: boolean
  /** 灯具图层序号。 */
  lampsLayerIndex: number
  /** 诊断统计表（`type -> 三角面数 / 外部网格数`）。 */
  meshStatsByType: Map<string, any>
  /** 十条起步的物品类型集合。 */
  nextTenItemTypeSet: Set<string>
  /** 可合批优化类型集合。 */
  optimizationItemTypeSet: Set<string>
  /** 家电类可优化类型集合。 */
  applianceOptimizationTypeSet: Set<string>
}

interface ItemModelLocals {
  itemModelNode: any
  modelItem: any
  modelShadowIds: any
  itemWidth: any
  depth: any
  itemHeight: any
  backgroundSettingsSnapshot: any
  furniture: any
  appliance: any
  furnitureSoft: any
  furnitureLight: any
  furnitureDark: any
}

export type ItemModelScope = StudioItemModelDeps & ItemModelLocals

/** 单个物品族的分派函数：命中返回 true，未命中返回 false。 */
type ItemModelFamily = (scope: ItemModelScope) => boolean

/** 物品模型分派族：water-tea。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

/** 管线机（含「矩形双出水」外观变体）共用的机身形体族。物品类型在切换款式后仍是 `pipelinewaterpurifier`，变体只通过模型类型体现；这里把变体类型一并纳入，保证按模型类型分派的路径也落在同一族里。 */
const PIPELINE_DISPENSER_MODEL_TYPES: ReadonlySet<string> = new Set([
  'pipelinewaterpurifier',
  'rectangular-pipeline-dispenser',
])

function buildWaterTea(scope: ItemModelScope): boolean {
  const { itemModelNode, modelItem, itemWidth, depth, itemHeight, furnitureSoft, furnitureLight, furnitureDark } = scope

  if (PIPELINE_DISPENSER_MODEL_TYPES.has(modelItem.type)) {
    const purifierBodyHeight = itemHeight * 0.9
    box(itemModelNode, [itemWidth, purifierBodyHeight, depth], [0, purifierBodyHeight * 0.5, 0], furnitureLight, {
      rounded: false,
      metalness: 0.04,
      roughness: 0.4,
    }),
      box(
        itemModelNode,
        [itemWidth * 0.92, purifierBodyHeight * 0.27, 0.028],
        [0, itemHeight * 0.76, depth * 0.515],
        furnitureDark,
        {
          rounded: false,
          metalness: 0.16,
          roughness: 0.18,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.34, purifierBodyHeight * 0.045, 0.014],
        [-itemWidth * 0.08, itemHeight * 0.79, depth * 0.54],
        10470608,
        {
          rounded: false,
          emissive: 10470608,
          emissiveIntensity: 0.2,
          roughness: 0.22,
        },
      )
    for (const purifierValveOffset of [-0.26, 0, 0.26])
      cyl(
        itemModelNode,
        [Math.min(itemWidth, depth) * 0.055, Math.min(itemWidth, depth) * 0.055, 0.018],
        [itemWidth * purifierValveOffset, itemHeight * 0.66, depth * 0.535],
        furnitureSoft,
        {
          segments: 24,
          rotationX: Math.PI / 2,
          metalness: 0.22,
          roughness: 0.28,
        },
      )
    for (const purifierFootX of [-itemWidth * 0.2, itemWidth * 0.2])
      cyl(
        itemModelNode,
        [0.014, 0.014, itemHeight * 0.12],
        [purifierFootX, itemHeight * 0.49, depth * 0.48],
        furnitureDark,
        {
          segments: 18,
          metalness: 0.46,
          roughness: 0.22,
        },
      ),
        cyl(itemModelNode, [0.024, 0.018, 0.035], [purifierFootX, itemHeight * 0.425, depth * 0.52], furnitureDark, {
          segments: 18,
          rotationX: Math.PI / 2,
          metalness: 0.46,
          roughness: 0.22,
        })
    box(
      itemModelNode,
      [itemWidth * 0.68, itemHeight * 0.045, depth * 0.52],
      [0, itemHeight * 0.11, depth * 0.16],
      furnitureDark,
      {
        rounded: false,
        metalness: 0.2,
        roughness: 0.3,
      },
    ),
      box(itemModelNode, [itemWidth * 0.42, 0.028, depth * 0.28], [0, itemHeight * 0.16, depth * 0.28], furnitureSoft, {
        rounded: false,
        roughness: 0.34,
      })
    return true
  } else if (modelItem.type === 'tea_bar_machine') {
    const teabarBaseHeight = itemHeight * 0.67,
      teabarCounterY = teabarBaseHeight + itemHeight * 0.045,
      teabarBackHeight = itemHeight - teabarCounterY
    box(itemModelNode, [itemWidth, teabarBaseHeight, depth], [0, teabarBaseHeight * 0.5, 0], furnitureLight, {
      rounded: false,
      roughness: 0.5,
      metalness: 0.04,
    }),
      box(
        itemModelNode,
        [itemWidth * 0.94, 0.028, depth * 1.02],
        [0, teabarBaseHeight * 0.5, depth * 0.515],
        furnitureDark,
        {
          rounded: false,
          roughness: 0.34,
        },
      ),
      box(itemModelNode, [itemWidth * 0.94, 0.032, depth * 1.02], [0, teabarBaseHeight, 0], furnitureSoft, {
        rounded: false,
        roughness: 0.42,
      }),
      box(itemModelNode, [itemWidth * 0.94, itemHeight * 0.04, depth * 1.04], [0, teabarCounterY, 0], furnitureLight, {
        rounded: false,
        roughness: 0.36,
        metalness: 0.1,
      }),
      box(
        itemModelNode,
        [itemWidth * 0.92, teabarBackHeight, 0.032],
        [0, teabarCounterY + teabarBackHeight * 0.5, -depth * 0.46],
        furnitureSoft,
        {
          rounded: false,
          roughness: 0.56,
        },
      )
    for (const teabarPillarX of [-itemWidth * 0.46, itemWidth * 0.46])
      box(
        itemModelNode,
        [itemWidth * 0.075, teabarBackHeight, depth * 0.78],
        [teabarPillarX, teabarCounterY + teabarBackHeight * 0.5, 0],
        furnitureLight,
        {
          rounded: false,
          roughness: 0.48,
        },
      )
    box(
      itemModelNode,
      [itemWidth * 0.86, itemHeight * 0.14, depth * 0.18],
      [0, itemHeight * 0.9, depth * 0.48],
      furnitureDark,
      {
        rounded: false,
        metalness: 0.32,
        roughness: 0.22,
      },
    )
    for (const teabarBottleX of [-itemWidth * 0.22, itemWidth * 0.22]) {
      cyl(
        itemModelNode,
        [Math.min(itemWidth, depth) * 0.035, Math.min(itemWidth, depth) * 0.035, 0.018],
        [teabarBottleX, itemHeight * 0.9, depth * 0.585],
        furnitureSoft,
        {
          segments: 20,
          rotationX: Math.PI / 2,
          metalness: 0.2,
          roughness: 0.25,
        },
      ),
        cyl(
          itemModelNode,
          [0.012, 0.012, itemHeight * 0.11],
          [teabarBottleX, itemHeight * 0.79, depth * 0.5],
          furnitureDark,
          {
            segments: 18,
            metalness: 0.48,
            roughness: 0.22,
          },
        )
      const teabarBottleSize = Math.min(itemWidth, depth) * 0.16
      cyl(
        itemModelNode,
        [teabarBottleSize * 0.9, teabarBottleSize, itemHeight * 0.13],
        [teabarBottleX, itemHeight * 0.75, depth * 0.12],
        teabarBottleX < 0 ? 8752009 : furnitureSoft,
        {
          segments: 28,
          metalness: 0.08,
          roughness: 0.34,
        },
      ),
        cyl(
          itemModelNode,
          [teabarBottleSize * 0.84, teabarBottleSize * 0.84, 0.016],
          [teabarBottleX, itemHeight * 0.82, depth * 0.12],
          furnitureDark,
          {
            segments: 28,
            metalness: 0.18,
            roughness: 0.28,
          },
        ),
        box(
          itemModelNode,
          [itemWidth * 0.12, itemHeight * 0.06, 0.016],
          [teabarBottleX, itemHeight * 0.77, depth * 0.3],
          furnitureDark,
          {
            radius: 0.012,
            metalness: 0.24,
            roughness: 0.24,
          },
        )
    }
    box(itemModelNode, [itemWidth * 0.92, itemHeight * 0.055, depth * 0.82], [0, 0.028, 0], furnitureDark, {
      rounded: false,
      roughness: 0.36,
    })
    return true
  }
  return false
}

/** 物品模型分派族：workspace。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

function buildWorkspace(scope: ItemModelScope): boolean {
  const {
    itemModelNode,
    modelItem,
    itemWidth,
    depth,
    itemHeight,
    furniture,
    furnitureSoft,
    furnitureLight,
    furnitureDark,
  } = scope

  if (modelItem.type === 'desk') {
    box(itemModelNode, [itemWidth, itemHeight * 0.1, depth], [0, itemHeight * 0.93, 0], furniture),
      box(
        itemModelNode,
        [itemWidth * 0.05, itemHeight * 0.88, depth * 0.82],
        [-itemWidth * 0.44, itemHeight * 0.44, 0],
        furnitureDark,
      ),
      box(
        itemModelNode,
        [itemWidth * 0.05, itemHeight * 0.88, depth * 0.82],
        [itemWidth * 0.44, itemHeight * 0.44, 0],
        furnitureDark,
      ),
      box(
        itemModelNode,
        [itemWidth * 0.34, itemHeight * 0.18, depth * 0.78],
        [itemWidth * 0.22, itemHeight * 0.74, 0],
        furniture,
      ),
      box(
        itemModelNode,
        [itemWidth * 0.27, 0.018, depth * 0.04],
        [itemWidth * 0.22, itemHeight * 0.73, depth * 0.41],
        furnitureLight,
        {
          metalness: 0.35,
        },
      )
    return true
  } else if (modelItem.type === 'desktop') {
    const desktopScreenWidth = itemWidth * 0.72,
      desktopScreenHeight = itemHeight * 0.58
    box(
      itemModelNode,
      [desktopScreenWidth, desktopScreenHeight, 0.035],
      [-itemWidth * 0.06, itemHeight * 0.66, -depth * 0.25],
      furnitureDark,
      {
        rounded: false,
        roughness: 0.24,
      },
    ),
      box(
        itemModelNode,
        [desktopScreenWidth * 0.9, desktopScreenHeight * 0.84, 0.01],
        [-itemWidth * 0.06, itemHeight * 0.66, -depth * 0.19],
        659481,
        {
          rounded: false,
          roughness: 0.18,
          emissive: 1517112,
          emissiveIntensity: 0.35,
        },
      ),
      box(
        itemModelNode,
        [0.035, itemHeight * 0.24, 0.035],
        [-itemWidth * 0.06, itemHeight * 0.25, -depth * 0.25],
        furnitureDark,
        {
          metalness: 0.5,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.28, 0.025, depth * 0.3],
        [-itemWidth * 0.06, 0.02, -depth * 0.22],
        furnitureDark,
        {
          metalness: 0.42,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.58, 0.022, depth * 0.38],
        [-itemWidth * 0.08, 0.025, depth * 0.24],
        furnitureSoft,
        {
          rounded: false,
          roughness: 0.5,
        },
      ),
      box(
        itemModelNode,
        [itemWidth * 0.1, 0.035, depth * 0.22],
        [itemWidth * 0.36, 0.028, depth * 0.24],
        furnitureSoft,
        {
          radius: Math.min(itemWidth, depth) * 0.035,
          roughness: 0.46,
        },
      )
    return true
  } else if (modelItem.type === 'laptop') {
    box(itemModelNode, [itemWidth, 0.025, depth * 0.72], [0, 0.018, depth * 0.08], furniture, {
      metalness: 0.28,
      roughness: 0.36,
    })
    const laptopScreenMesh = box(
      itemModelNode,
      [itemWidth * 0.96, itemHeight * 0.78, 0.018],
      [0, itemHeight * 0.43, -depth * 0.29],
      furnitureDark,
      {
        rounded: false,
        metalness: 0.22,
        roughness: 0.25,
      },
    )
    ;(laptopScreenMesh.rotation.x = -Math.PI * 0.08),
      box(itemModelNode, [itemWidth * 0.86, itemHeight * 0.63, 0.01], [0, itemHeight * 0.43, -depth * 0.278], 659740, {
        rounded: false,
        emissive: 1585226,
        emissiveIntensity: 0.38,
        roughness: 0.18,
      }),
      box(itemModelNode, [itemWidth * 0.62, 0.009, depth * 0.34], [0, 0.035, depth * 0.12], furnitureDark, {
        rounded: false,
      })
    return true
  }
  return false
}
