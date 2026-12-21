import { box, cyl } from '../mesh-shorthand'
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { addSecurityModel } from '../../loaders/security-models'
import { applianceItemTypeSet, lampItemTypeSet, stairItemTypeSet, stairStepCount } from '../item-catalog'
import { ALL_ITEM_MODELS } from '../../loaders/studio-external-models'
import { needsExternalModelAsset } from '../../loaders/external-models/all-item-models'
import { addChargingPadModel } from '../models'
import { activeNaturalWoodLibrary } from '../../materials/natural-wood/model-theme'

import type { ItemModelScope } from './_types'

const PIPELINE_DISPENSER_MODEL_TYPES: ReadonlySet<string> = new Set([
  'pipelinewaterpurifier',
  'rectangular-pipeline-dispenser',
])

export function buildMisc(scope: ItemModelScope): boolean {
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
    addLightModel(itemModelNode, modelItem, modelShadowIds)
    addStripLightPreview(itemModelNode, modelItem)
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
      })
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
      )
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
        : (addPanelRow(-itemWidth * 0.5, itemWidth * 0.16), addPanelRow(itemWidth * 0.34, itemWidth * 0.16))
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
      )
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

export function buildLaundry(scope: ItemModelScope): boolean {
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
    })
    box(
      itemModelNode,
      [itemWidth * 0.92, itemHeight * 0.18, 0.035],
      [0, itemHeight * 0.86, depth * 0.505],
      furnitureSoft,
      {
        rounded: false,
        roughness: 0.4,
      },
    )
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
    )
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
    )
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
    )
    box(
      itemModelNode,
      [itemWidth * 0.25, itemHeight * 0.035, 0.026],
      [-itemWidth * 0.23, itemHeight * 0.86, depth * 0.535],
      furnitureDark,
      {
        rounded: false,
        roughness: 0.3,
      },
    )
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
    })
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
    )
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
    )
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
    )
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
    })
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
    )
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
    )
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
    )
    box(itemModelNode, [itemWidth * 0.24, itemHeight * 0.075, 0.022], [0, itemHeight * 0.86, depth * 0.545], 7706534, {
      rounded: false,
      emissive: 7706534,
      emissiveIntensity: 0.18,
      roughness: 0.2,
    })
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
    })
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
    )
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
    )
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
    )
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
    )
    cyl(
      itemModelNode,
      [ricecookerPotRadius * 0.94, ricecookerPotRadius * 0.94, itemHeight * 0.12],
      [0, itemHeight * 0.77, 0],
      furnitureSoft,
      {
        segments: 36,
        roughness: 0.38,
      },
    )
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
    )
    box(
      itemModelNode,
      [itemWidth * 0.5, itemHeight * 0.16, 0.026],
      [0, itemHeight * 0.42, depth * 0.47],
      furnitureDark,
      {
        radius: Math.min(itemWidth, depth) * 0.04,
        roughness: 0.28,
      },
    )
    box(itemModelNode, [itemWidth * 0.24, itemHeight * 0.06, 0.018], [0, itemHeight * 0.43, depth * 0.49], 7706534, {
      rounded: false,
      emissive: 7706534,
      emissiveIntensity: 0.16,
      roughness: 0.2,
    })
    box(
      itemModelNode,
      [itemWidth * 0.05, itemHeight * 0.16, depth * 0.1],
      [-itemWidth * 0.27, itemHeight * 0.86, 0],
      furnitureDark,
      {
        roughness: 0.3,
      },
    )
    box(
      itemModelNode,
      [itemWidth * 0.05, itemHeight * 0.16, depth * 0.1],
      [itemWidth * 0.27, itemHeight * 0.86, 0],
      furnitureDark,
      {
        roughness: 0.3,
      },
    )
    box(itemModelNode, [itemWidth * 0.58, itemHeight * 0.055, depth * 0.1], [0, itemHeight * 0.94, 0], furnitureDark, {
      roughness: 0.3,
    })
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
    )
    box(itemModelNode, [itemWidth, itemHeight * 0.22, depth], [0, itemHeight * 0.18, 0], furnitureLight, {
      rounded: false,
      metalness: 0.2,
      roughness: 0.4,
    })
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
    )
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

export function buildClimateSecurity(scope: ItemModelScope): boolean {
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
    })
    box(
      itemModelNode,
      [itemWidth * 0.9, itemHeight * 0.08, depth * 0.18],
      [0, itemHeight * 0.18, depth * 0.46],
      furnitureDark,
      {
        rounded: false,
        roughness: 0.3,
      },
    )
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
    })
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
    })
    box(
      itemModelNode,
      [itemWidth * 0.68, itemHeight * 0.82, depth * 0.48],
      [0, itemHeight * 0.47, -depth * 0.23],
      furnitureLight,
      {
        radius: Math.min(itemWidth, depth) * 0.12,
        roughness: 0.48,
      },
    )
    box(
      itemModelNode,
      [itemWidth * 0.44, itemHeight * 0.16, 0.03],
      [0, itemHeight * 0.2, depth * 0.02],
      furnitureSoft,
      {
        radius: Math.min(itemWidth, depth) * 0.04,
        roughness: 0.42,
      },
    )
    box(
      itemModelNode,
      [itemWidth * 0.34, itemHeight * 0.07, 0.035],
      [0, itemHeight * 0.14, depth * 0.04],
      furnitureDark,
      {
        radius: Math.min(itemWidth, depth) * 0.025,
        roughness: 0.28,
      },
    )
    cyl(
      itemModelNode,
      [itemWidth * 0.31, itemWidth * 0.32, itemHeight * 0.12],
      [0, itemHeight * 0.07, depth * 0.2],
      furnitureLight,
      {
        segments: 32,
        roughness: 0.42,
      },
    )
    cyl(
      itemModelNode,
      [itemWidth * 0.085, itemWidth * 0.09, itemHeight * 0.055],
      [-itemWidth * 0.08, itemHeight * 0.16, depth * 0.15],
      furnitureSoft,
      {
        segments: 24,
        roughness: 0.34,
      },
    )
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
    )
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
    for (const nasDriveOffset of [-0.34, -0.14, 0.06, 0.26]) {
      box(
        itemModelNode,
        [itemWidth * 0.18, itemHeight * 0.71, depth * 0.02],
        [itemWidth * nasDriveOffset, itemHeight * 0.52, depth * 0.49],
        applianceDark,
        {
          rounded: false,
          roughness: 0.82,
        },
      )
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
    }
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
    box(
      itemModelNode,
      [itemWidth * 0.016, itemHeight * 0.022, depth * 0.01],
      [itemWidth * 0.44, itemHeight * 0.82, depth * 0.495],
      8702858,
      {
        rounded: false,
        emissive: 6798195,
        emissiveIntensity: 0.5,
      },
    ).userData.nasIndicator = true
    itemModelNode.userData.nasStatusAnchor = [itemWidth * 0.44, itemHeight * 0.82, depth * 0.5]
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
    )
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
    )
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

export function buildWaterTea(scope: ItemModelScope): boolean {
  const { itemModelNode, modelItem, itemWidth, depth, itemHeight, furnitureSoft, furnitureLight, furnitureDark } = scope

  if (PIPELINE_DISPENSER_MODEL_TYPES.has(modelItem.type)) {
    const purifierBodyHeight = itemHeight * 0.9
    box(itemModelNode, [itemWidth, purifierBodyHeight, depth], [0, purifierBodyHeight * 0.5, 0], furnitureLight, {
      rounded: false,
      metalness: 0.04,
      roughness: 0.4,
    })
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
    )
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
    for (const purifierFootX of [-itemWidth * 0.2, itemWidth * 0.2]) {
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
      )
      cyl(itemModelNode, [0.024, 0.018, 0.035], [purifierFootX, itemHeight * 0.425, depth * 0.52], furnitureDark, {
        segments: 18,
        rotationX: Math.PI / 2,
        metalness: 0.46,
        roughness: 0.22,
      })
    }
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
    )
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
    })
    box(
      itemModelNode,
      [itemWidth * 0.94, 0.028, depth * 1.02],
      [0, teabarBaseHeight * 0.5, depth * 0.515],
      furnitureDark,
      {
        rounded: false,
        roughness: 0.34,
      },
    )
    box(itemModelNode, [itemWidth * 0.94, 0.032, depth * 1.02], [0, teabarBaseHeight, 0], furnitureSoft, {
      rounded: false,
      roughness: 0.42,
    })
    box(itemModelNode, [itemWidth * 0.94, itemHeight * 0.04, depth * 1.04], [0, teabarCounterY, 0], furnitureLight, {
      rounded: false,
      roughness: 0.36,
      metalness: 0.1,
    })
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
      )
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
      )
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
      )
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
