import { box, cyl } from '../mesh-shorthand'
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { clamp } from '../../plan/geometry'
import { TV_FLOOR_STAND, computeTelevisionProportions, tvFloorStandLegs, tvScreenLayout } from '../models'

import type { ItemModelScope } from './_types'

export function buildKitchen(scope: ItemModelScope): boolean {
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
    )
    box(itemModelNode, [itemWidth, kitchenBodyHeight, depth], [0, kitchenBodyCenterY, 0], furniture, {
      rounded: false,
      roughness: 0.58,
    })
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
      )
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
    if (modelItem.type === 'kitchensink') {
      box(itemModelNode, [itemWidth * 0.42, 0.025, depth * 0.52], [0, itemHeight + 0.008, 0], furnitureDark, {
        rounded: false,
        metalness: 0.42,
        roughness: 0.28,
      })
      box(itemModelNode, [itemWidth * 0.34, 0.02, depth * 0.4], [0, itemHeight + 0.022, 0], furnitureSoft, {
        rounded: false,
        metalness: 0.18,
        roughness: 0.34,
      })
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
      )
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
    } else {
      if (modelItem.type === 'kitchencooktop') {
        box(itemModelNode, [itemWidth * 0.48, 0.025, depth * 0.55], [0, itemHeight + 0.008, 0], furnitureDark, {
          rounded: false,
          metalness: 0.32,
          roughness: 0.25,
        })
        for (const kitchenBurnerX of [-itemWidth * 0.13, itemWidth * 0.13])
          for (const kitchenBurnerZ of [-depth * 0.14, depth * 0.14]) {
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
            )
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
      for (const fridgeDoorSide of [-1, 1]) {
        box(
          itemModelNode,
          [itemWidth * 0.466, itemHeight * 0.945, fridgeDoorThickness],
          [fridgeDoorSide * itemWidth * 0.239, itemHeight * 0.5, fridgeDoorZ + fridgeDoorThickness * 0.65],
          furnitureLight,
          {
            metalness: 0.22,
            roughness: 0.42,
          },
        )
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
      }
    } else {
      box(itemModelNode, [itemWidth * 0.88, 0.018, depth * 1.01], [0, itemHeight * 0.42, depth * 0.01], furnitureDark, {
        metalness: 0.5,
      })
      box(
        itemModelNode,
        [0.025, itemHeight * 0.27, 0.035],
        [itemWidth * 0.35, itemHeight * 0.65, depth * 0.515],
        furnitureDark,
        {
          metalness: 0.7,
        },
      )
    }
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
    )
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
    )
    box(itemModelNode, [itemWidth * 0.16, itemHeight * 0.045, 0.018], [0, itemHeight * 0.58, depth * 0.46], 7706534, {
      rounded: false,
      emissive: 7706534,
      emissiveIntensity: 0.18,
      roughness: 0.2,
    })
    for (const waterheaterLegX of [-itemWidth * 0.28, itemWidth * 0.28]) {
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
      )
      cyl(itemModelNode, [0.04, 0.04, 0.028], [waterheaterLegX, 0.015, depth * 0.12], furnitureDark, {
        segments: 20,
        metalness: 0.45,
        roughness: 0.28,
      })
    }
    return true
  } else if (modelItem.type === 'gaswaterheater') {
    const gasheaterBodyHeight = itemHeight * 0.82
    box(itemModelNode, [itemWidth, gasheaterBodyHeight, depth], [0, itemHeight * 0.47, 0], furnitureLight, {
      rounded: false,
      metalness: 0.12,
      roughness: 0.46,
    })
    box(
      itemModelNode,
      [itemWidth * 0.86, gasheaterBodyHeight * 0.42, 0.026],
      [0, itemHeight * 0.55, depth * 0.515],
      furnitureSoft,
      {
        rounded: false,
        roughness: 0.36,
      },
    )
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
    })
    cyl(itemModelNode, [depth * 0.22, depth * 0.22, 0.035], [0, itemHeight * 0.84, 0], furnitureSoft, {
      segments: 24,
      metalness: 0.5,
      roughness: 0.25,
    })
    for (const [gasheaterKnobX, gasheaterKnobColor] of [
      [-itemWidth * 0.28, 4885698],
      [0, 9410205],
      [itemWidth * 0.28, 12868184],
    ]) {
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
      )
      cyl(itemModelNode, [0.034, 0.034, 0.025], [gasheaterKnobX, 0.014, depth * 0.12], furnitureDark, {
        segments: 18,
        metalness: 0.5,
        roughness: 0.25,
      })
    }
    return true
  }
  return false
}

/** 物品模型分派族：laundry。由 `items/item-model.ts` 的 `buildItemModel` 按固定顺序调用；命中任一分支返回 true，否则返回 false。 */

export function buildMediaBath(scope: ItemModelScope): boolean {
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
        )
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
      })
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
      )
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
      )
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
        )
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
        )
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
    box(itemModelNode, [itemWidth, 0.075, depth], [0, vanityCounterY, 0], furniture)
    box(
      itemModelNode,
      [itemWidth * 0.27, vanityCounterY * 0.82, depth * 0.88],
      [-itemWidth * 0.34, vanityCounterY * 0.42, 0],
      furniture,
    )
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
    )
    box(
      itemModelNode,
      [itemWidth * 0.59, 0.045, 0.05],
      [0, vanityCounterY + vanityMirrorHeight, -depth * 0.43],
      furnitureLight,
      {
        metalness: 0.12,
      },
    )
    box(itemModelNode, [itemWidth * 0.59, 0.045, 0.05], [0, vanityCounterY, -depth * 0.43], furnitureLight, {
      metalness: 0.12,
    })
    box(
      itemModelNode,
      [0.045, vanityMirrorHeight, 0.05],
      [-itemWidth * 0.295, vanityCounterY + vanityMirrorHeight * 0.5, -depth * 0.43],
      furnitureLight,
      {
        metalness: 0.12,
      },
    )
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

export function buildWorkspace(scope: ItemModelScope): boolean {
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
    box(itemModelNode, [itemWidth, itemHeight * 0.1, depth], [0, itemHeight * 0.93, 0], furniture)
    box(
      itemModelNode,
      [itemWidth * 0.05, itemHeight * 0.88, depth * 0.82],
      [-itemWidth * 0.44, itemHeight * 0.44, 0],
      furnitureDark,
    )
    box(
      itemModelNode,
      [itemWidth * 0.05, itemHeight * 0.88, depth * 0.82],
      [itemWidth * 0.44, itemHeight * 0.44, 0],
      furnitureDark,
    )
    box(
      itemModelNode,
      [itemWidth * 0.34, itemHeight * 0.18, depth * 0.78],
      [itemWidth * 0.22, itemHeight * 0.74, 0],
      furniture,
    )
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
    )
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
    )
    box(
      itemModelNode,
      [0.035, itemHeight * 0.24, 0.035],
      [-itemWidth * 0.06, itemHeight * 0.25, -depth * 0.25],
      furnitureDark,
      {
        metalness: 0.5,
      },
    )
    box(
      itemModelNode,
      [itemWidth * 0.28, 0.025, depth * 0.3],
      [-itemWidth * 0.06, 0.02, -depth * 0.22],
      furnitureDark,
      {
        metalness: 0.42,
      },
    )
    box(
      itemModelNode,
      [itemWidth * 0.58, 0.022, depth * 0.38],
      [-itemWidth * 0.08, 0.025, depth * 0.24],
      furnitureSoft,
      {
        rounded: false,
        roughness: 0.5,
      },
    )
    box(itemModelNode, [itemWidth * 0.1, 0.035, depth * 0.22], [itemWidth * 0.36, 0.028, depth * 0.24], furnitureSoft, {
      radius: Math.min(itemWidth, depth) * 0.035,
      roughness: 0.46,
    })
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
    laptopScreenMesh.rotation.x = -Math.PI * 0.08
    box(itemModelNode, [itemWidth * 0.86, itemHeight * 0.63, 0.01], [0, itemHeight * 0.43, -depth * 0.278], 659740, {
      rounded: false,
      emissive: 1585226,
      emissiveIntensity: 0.38,
      roughness: 0.18,
    })
    box(itemModelNode, [itemWidth * 0.62, 0.009, depth * 0.34], [0, 0.035, depth * 0.12], furnitureDark, {
      rounded: false,
    })
    return true
  }
  return false
}

export function buildDecor(scope: ItemModelScope): boolean {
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
      modelShadowIdsRugInsetMesh.rotation.x = -Math.PI / 2
      modelShadowIdsRugInsetMesh.position.y = rugPileThickness + 0.001
      modelShadowIdsRugInsetMesh.castShadow = false
      modelShadowIdsRugInsetMesh.receiveShadow = true
      modelShadowIdsRugInsetMesh.renderOrder = 1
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
    )
    box(itemModelNode, [0.018, itemHeight * 0.58, depth * 1.01], [0, itemHeight * 0.43, depth * 0.01], furnitureDark, {
      rounded: false,
    })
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
    floorlampTubeMesh.castShadow = true
    itemModelNode.add(floorlampTubeMesh)
    const floorlampShadeMesh = new THREE.Mesh(
      new THREE.SphereGeometry(floorlampShadeRadius, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({
        color: floorLampSoftBody,
        roughness: 0.62,
        metalness: 0.04,
      }),
    )
    floorlampShadeMesh.scale.set(1, floorlampShadeHeight / floorlampShadeRadius, 1)
    floorlampShadeMesh.position.set(floorlampShadeX, floorlampShadeY, 0)
    floorlampShadeMesh.castShadow = true
    itemModelNode.add(floorlampShadeMesh)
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
    )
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
    )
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
      plantLeafTubeMesh.castShadow = true
      itemModelNode.add(plantLeafTubeMesh)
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
        )
        plantBerryMesh.position.set(
          itemWidth * plantBerryX + Math.cos(plantBerryAngle) * itemWidth * 0.08,
          itemHeight * plantBerryY + Math.sin(plantBerryAngle) * itemHeight * 0.035,
          depth * plantBerryZ + Math.sin(plantBerryAngle) * depth * 0.06,
        )
        plantBerryMesh.rotation.z = plantBerryAngle - Math.PI / 2
        plantBerryMesh.rotation.y = plantBerryAngle * 0.6
        plantBerryMesh.castShadow = true
        itemModelNode.add(plantBerryMesh)
      }
    return true
  }
  return false
}
