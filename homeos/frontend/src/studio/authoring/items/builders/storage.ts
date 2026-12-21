import { box, cyl } from '../mesh-shorthand'
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { buildPillarSolidGeometry, normalizePillarShape } from '../item-posture'
import { setWallGradientHeight } from '../../materials/wall'
import { tagMaterialThemeSlot } from '../../materials/material-theme-batches'
import { beamCapGeometry, beamSideGeometry, pillarBeamJoint } from '../../plan/structure-geometry'

import type { ItemModelScope } from './_types'

export function buildStorageLower(scope: ItemModelScope): boolean {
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
    })
    box(itemModelNode, [itemWidth, 0.045, depth], [0, sideboardLowerBlockHeight, 0], furnitureSoft, {
      roughness: 0.5,
    })
    box(
      itemModelNode,
      [itemWidth, sideboardNicheTop - sideboardCounterTop, 0.045],
      [0, (sideboardCounterTop + sideboardNicheTop) * 0.5, -depth * 0.46],
      furniture,
      {
        rounded: false,
        roughness: 0.62,
      },
    )
    box(
      itemModelNode,
      [itemWidth, sideboardUpperBlockHeight, depth],
      [0, sideboardNicheTop + sideboardUpperBlockHeight * 0.5, 0],
      furniture,
      {
        roughness: 0.58,
      },
    )
    for (const sideboardDoorOffset of [-0.33, 0, 0.33]) {
      box(
        itemModelNode,
        [sideboardDoorPanelWidth, sideboardLowerDoorHeight, 0.026],
        [itemWidth * sideboardDoorOffset, sideboardLowerBlockHeight * 0.48, depth * 0.515],
        sideboardDoorFrontColor,
        {
          rounded: false,
          roughness: 0.45,
        },
      )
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
    }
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
    )
    box(
      itemModelNode,
      [shoecabinetLeftColumnWidth, shoecabinetBenchBlockHeight * 0.56, depth * 0.92],
      [shoecabinetLeftColumnX, shoecabinetBenchBlockHeight * 0.35, 0],
      furniture,
      {
        roughness: 0.56,
      },
    )
    box(
      itemModelNode,
      [shoecabinetLeftColumnWidth * 1.02, 0.055, depth * 1.04],
      [shoecabinetLeftColumnX, shoecabinetBenchBlockHeight * 0.67, 0],
      shoecabinetTopColor,
      {
        roughness: 0.5,
      },
    )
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
    box(itemModelNode, [itemWidth, itemHeight, depth], [0, itemHeight / 2, 0], furniture)
    box(itemModelNode, [0.018, itemHeight * 0.9, depth * 1.01], [0, itemHeight * 0.52, depth * 0.01], furnitureDark)
    box(itemModelNode, [0.025, 0.16, 0.035], [-0.08, itemHeight * 0.55, depth * 0.515], furnitureLight, {
      metalness: 0.55,
    })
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
    )
    box(
      itemModelNode,
      [glasscabinetFrameThickness, itemHeight, depth],
      [itemWidth * 0.5 - glasscabinetFrameThickness * 0.5, itemHeight * 0.5, 0],
      furniture,
      glasscabinetFrameOptions,
    )
    box(
      itemModelNode,
      [itemWidth, itemHeight, glasscabinetBackThickness + 0.004],
      [0, itemHeight * 0.5, -depth * 0.5 + glasscabinetBackThickness * 0.5 - 0.002],
      furniture,
      glasscabinetFrameOptions,
    )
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
      )
      glasscabinetDoorCursor += glasscabinetDoorWidths[glasscabinetDoorIndex]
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
      )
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
      )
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
      )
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
    )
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
          )
          glasscabinetBottleCursor += glasscabinetBottleEachWidth + glasscabinetBottleGap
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
    glasscabinetBottleRow(0, 1, 7, 0)
    glasscabinetBottleRow(2, 2, 4, 2)
    glasscabinetPlatterRow(0, 0, 3, 2)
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

export function buildStorageUpper(scope: ItemModelScope): boolean {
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
    )
    box(
      itemModelNode,
      [bookcaseFrameThickness, itemHeight, depth],
      [itemWidth * 0.5 - bookcaseFrameThickness * 0.5, itemHeight * 0.5, 0],
      furniture,
      bookcaseFrameOptions,
    )
    box(
      itemModelNode,
      [itemWidth, itemHeight, bookcaseBackThickness + 0.004],
      [0, itemHeight * 0.5, -depth * 0.5 + bookcaseBackThickness * 0.5 - 0.002],
      furniture,
      bookcaseFrameOptions,
    )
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
      )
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
            (bookcaseBookMesh.rotation.z = -0.07)
          bookcaseBookCursor += bookcaseBookWidthValue + bookcaseBookGap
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
    })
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
    })
    box(
      itemModelNode,
      [bookcaseRightBayWidth * 0.17, itemHeight * 0.12, 0.022],
      [bookcaseRightBayX + bookcaseRightBayWidth * 0.27, bookcaseThirdShelfY + itemHeight * 0.065, depth * 0.22],
      11972517,
      {
        rounded: false,
        roughness: 0.5,
      },
    )
    box(
      itemModelNode,
      [bookcaseRightBayWidth * 0.125, itemHeight * 0.085, 0.026],
      [bookcaseRightBayX + bookcaseRightBayWidth * 0.27, bookcaseThirdShelfY + itemHeight * 0.065, depth * 0.235],
      7762283,
      {
        rounded: false,
        roughness: 0.42,
      },
    )
    bookcaseJarRow(bookcaseRightBayCenterX, bookcaseThirdShelfY, bookcaseWingWidth * 0.48, 3, 3)
    const bookcaseFourthShelfY = itemHeight * bookcaseShelfRatios[3] + bookcaseFrameThickness * 0.5
    bookcaseJarRow(
      bookcaseRightBayX - bookcaseRightBayWidth * 0.22,
      bookcaseFourthShelfY,
      bookcaseRightBayWidth * 0.24,
      2,
      1,
    )
    cyl(
      itemModelNode,
      [bookcaseRightBayWidth * 0.055, bookcaseRightBayWidth * 0.075, itemHeight * 0.12],
      [bookcaseRightBayX - bookcaseRightBayWidth * 0.08, bookcaseFourthShelfY + itemHeight * 0.06, depth * 0.12],
      5196615,
      {
        segments: 22,
        roughness: 0.66,
      },
    )
    cyl(
      itemModelNode,
      [bookcaseRightBayWidth * 0.045, bookcaseRightBayWidth * 0.064, itemHeight * 0.15],
      [bookcaseRightBayX + bookcaseRightBayWidth * 0.08, bookcaseFourthShelfY + itemHeight * 0.075, depth * 0.12],
      6643802,
      {
        segments: 22,
        roughness: 0.66,
      },
    )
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
    for (const shelfHeightRatio of [0.04, 0.26, 0.49, 0.72, 0.96]) {
      box(
        itemModelNode,
        [itemWidth, shelfBoardThickness, shelfBoardDepth],
        [0, itemHeight * shelfHeightRatio, 0],
        shelfHeightRatio === 0.96 ? furnitureLight : furnitureSoft,
        shelfBoardOptions,
      )
      box(
        itemModelNode,
        [itemWidth, shelfPostSize * 0.65, shelfPostSize],
        [0, itemHeight * shelfHeightRatio, -depth * 0.5 + shelfPostSize * 0.5],
        furniture,
        shelfPostOptions,
      )
    }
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
        part.castShadow = part !== bottomMesh
        part.receiveShadow = true
        part.renderOrder = 4
        part.userData.reflectionRole = 'wall'
        part.layers.set(lampsLayerIndex)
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
    beamMesh.position.y = itemHeight * 0.5
    beamMesh.castShadow = true
    beamMesh.receiveShadow = true
    beamMesh.renderOrder = 4
    beamMesh.userData.reflectionRole = 'wall'
    beamMesh.layers.set(lampsLayerIndex)
    tagMaterialThemeSlot(beamSide, 'wall')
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
    pillarMesh.position.y = itemHeight * 0.5
    setWallGradientHeight(THREE, pillarMesh.geometry, 'y', itemHeight * 0.5, 1, itemHeight)
    pillarMesh.castShadow = true
    pillarMesh.receiveShadow = true
    pillarMesh.renderOrder = 4
    pillarMesh.userData.reflectionRole = 'wall'
    pillarMesh.layers.set(lampsLayerIndex)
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
    )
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
    )
    box(itemModelNode, [wallcabinetInnerWidth, wallcabinetPanelThickness, depth], [0, 1.4, 0], furnitureSoft, {
      rounded: false,
      roughness: 0.5,
    })
    box(
      itemModelNode,
      [wallcabinetInnerWidth, wallcabinetPanelThickness, depth],
      [0, wallcabinetCounterY, 0],
      furnitureSoft,
      {
        rounded: false,
        roughness: 0.5,
      },
    )
    box(
      itemModelNode,
      [wallcabinetPanelThickness, wallcabinetTopY - wallcabinetBottomY, depth],
      [-(itemWidth - wallcabinetPanelThickness) / 2, (wallcabinetBottomY + wallcabinetTopY) / 2, 0],
      furniture,
      {
        rounded: false,
      },
    )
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
