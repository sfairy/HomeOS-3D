import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { mergeGeometries } from '/static/vendor/three/0.188.0/BufferGeometryUtils.js'
import { tagMaterialThemeSlot } from '../materials/material-theme-batches'
import type { MaterialThemeSlotId } from '../materials/material-theme-slots'

export interface SolarSettings {
  solarColumns: number
  solarRows: number
  solarTilt: number
  solarBase: number
  solarFinish: 'blue' | 'black'
}

function finiteOr(value: unknown, fallback: number, min: number, max: number) {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? Math.min(max, Math.max(min, numeric)) : fallback
}

export function solarSettings(source: Record<string, any> = {}): SolarSettings {
  return {
    solarColumns: Math.round(finiteOr(source.solarColumns, 3, 1, 12)),
    solarRows: Math.round(finiteOr(source.solarRows, 2, 1, 6)),
    solarTilt: finiteOr(source.solarTilt, 30, 0, 85),
    solarBase: finiteOr(source.solarBase, 0.3, 0.1, 2),
    solarFinish: source.solarFinish === 'black' ? 'black' : 'blue',
  }
}

export function solarDimensions(source: Record<string, any>, changes: Record<string, any> = {}) {
  const current = solarSettings(source),
    next = solarSettings({ ...current, ...changes }),
    reference =
      Math.hypot(source.depth, Math.max(0, source.height - current.solarBase - 0.05)) *
      (next.solarRows / current.solarRows),
    tilt = (next.solarTilt * Math.PI) / 180,
    maxLength = Math.min(reference, 8 / Math.cos(tilt), (6 - next.solarBase - 0.05) / Math.max(0.0001, Math.sin(tilt)))
  return {
    ...next,
    width: Math.min(8, source.width * (next.solarColumns / current.solarColumns)),
    depth: Math.max(0.1, Math.min(8, maxLength * Math.cos(tilt))),
    height: Math.min(6, next.solarBase + 0.05 + maxLength * Math.sin(tilt)),
  }
}

export interface SolarPanelBuildOptions {
  appliance?: number
  furnitureLight?: number
  warmWood?: boolean
  naturalWood?: boolean
  materialThemeRoles?: boolean
  deviceStatusAnchor?: [number, number, number]
  solarSurface?: [number, number, number, number, number]
}

export function buildSolarPanel(parent: any, item: Record<string, any>, options: SolarPanelBuildOptions = {}) {
  const { solarColumns: columns, solarRows: rows, solarBase, solarFinish } = solarSettings(item),
    { width, height, depth } = item,
    baseX = Math.min(solarBase, height * 0.9),
    frameSize = Math.min(0.05, height - baseX, (width / columns) * 0.12, (depth / rows) * 0.14),
    panelSpan = height - baseX - frameSize,
    tiltAngle = Math.atan2(panelSpan, depth),
    panelLength = Math.hypot(depth, panelSpan),
    cellWidth = width / columns,
    cellLength = panelLength / rows,
    frameGeometries: any[] = [],
    glassGeometries: any[] = [],
    cellGeometries: any[] = [],
    gridGeometries: any[] = []

  const addAxisBox = (
      target: any[],
      sizeX: number,
      sizeY: number,
      sizeZ: number,
      x: number,
      y: number,
      z: number,
      rotationX = 0,
    ) => {
      target.push(new THREE.BoxGeometry(sizeX, sizeY, sizeZ).rotateX(rotationX).translate(x, y, z))
    },
    addPanelBox = (
      target: any[],
      sizeX: number,
      sizeZ: number,
      centerX: number,
      centerZ: number,
      centerY: number,
      thickness: number,
    ) => {
      const geometry = new THREE.BoxGeometry(sizeX, thickness, sizeZ)
      geometry.translate(centerX, centerY, centerZ)
      geometry.rotateX(tiltAngle)
      geometry.translate(0, baseX + panelSpan / 2 + frameSize / 2, 0)
      target.push(geometry)
    }

  for (let column = 0; column < columns; ++column)
    for (let row = 0; row < rows; ++row) {
      const centerX = (column + 0.5) * cellWidth - width / 2,
        centerZ = (row + 0.5) * cellLength - panelLength / 2
      addPanelBox(
        glassGeometries,
        cellWidth * 0.989,
        cellLength * 0.99,
        centerX,
        centerZ,
        -0.08 * frameSize,
        0.84 * frameSize,
      )
      const cellPaneWidth = cellWidth * 0.956,
        cellPaneLength = cellLength * 0.967
      addPanelBox(cellGeometries, cellPaneWidth, cellPaneLength, centerX, centerZ, 0.41 * frameSize, 0.14 * frameSize)
      for (let dividerIndex = 1; dividerIndex < 6; ++dividerIndex)
        addPanelBox(
          gridGeometries,
          cellPaneWidth * 0.004,
          cellPaneLength,
          centerX + cellPaneWidth * (dividerIndex / 6 - 0.5),
          centerZ,
          0.49 * frameSize,
          0.02 * frameSize,
        )
      for (let dividerIndex = 1; dividerIndex < 10; ++dividerIndex)
        addPanelBox(
          gridGeometries,
          cellPaneWidth,
          cellPaneLength * (dividerIndex === 5 ? 0.006 : 0.0024),
          centerX,
          centerZ + cellPaneLength * (dividerIndex / 10 - 0.5),
          0.49 * frameSize,
          0.02 * frameSize,
        )
    }

  for (let column = 0; column <= columns; ++column) {
    const centerX = (column / columns - 0.5) * (width - cellWidth * 0.22)
    addAxisBox(frameGeometries, frameSize, frameSize, depth * 0.88, centerX, frameSize / 2, 0)
    for (const side of [-1, 1]) {
      const legZ = side * depth * 0.38,
        legY = baseX + panelSpan * (0.5 - side * 0.38)
      addAxisBox(frameGeometries, frameSize, legY, frameSize, centerX, legY / 2, legZ)
      addAxisBox(frameGeometries, frameSize * 1.9, frameSize * 0.35, frameSize * 2, centerX, frameSize * 0.175, legZ)
    }
    const braceHeight = baseX + panelSpan * 0.88 - frameSize
    addAxisBox(
      frameGeometries,
      frameSize * 0.7,
      frameSize * 0.7,
      Math.hypot(depth * 0.76, braceHeight),
      centerX,
      frameSize + braceHeight / 2,
      0,
      Math.atan2(braceHeight, depth * 0.76),
    )
    addPanelBox(frameGeometries, frameSize, panelLength * 0.88, centerX, 0, -frameSize, frameSize)
  }
  for (const side of [-1, 1])
    addPanelBox(frameGeometries, width * 0.96, frameSize, 0, side * panelLength * 0.35, -frameSize, frameSize)

  const addMaterialMesh = (
    geometries: any[],
    color: number,
    roughness: number,
    metalness: number,
    slot: MaterialThemeSlotId | null = null,
  ) => {
    const material = new THREE.MeshStandardMaterial({ color, roughness, metalness })
    if (slot) material.userData.hbMaterialSlot = slot
    const merged = mergeGeometries(geometries, false)
    geometries.forEach((geometry) => geometry.dispose())
    const mesh = new THREE.Mesh(merged, material)
    if (slot) tagMaterialThemeSlot(mesh, slot)
    mesh.castShadow = true
    mesh.receiveShadow = true
    parent.add(mesh)
    return mesh
  }

  addMaterialMesh(
    frameGeometries,
    options.naturalWood ? 8945264 : options.warmWood ? 10590344 : 8885411,
    0.46,
    0.48,
    options.materialThemeRoles ? 'metalFrame' : null,
  )
  const glass = addMaterialMesh(
    glassGeometries,
    options.appliance ?? options.furnitureLight ?? 0x98a1ad,
    0.34,
    0.4,
    options.materialThemeRoles ? 'metalFrame' : null,
  )
  glass.name = 'solar-panel-glass'
  const cells = addMaterialMesh(
    cellGeometries,
    solarFinish === 'black' ? 1449511 : options.naturalWood ? 2373970 : options.warmWood ? 2441057 : 1587557,
    0.24,
    0.15,
    options.materialThemeRoles ? 'appliance' : null,
  )
  cells.name = 'solar-panel-cells'
  addMaterialMesh(gridGeometries, solarFinish === 'black' ? 4739677 : 8494777, 0.42, 0.24, null)

  parent.userData.deviceStatusAnchor = options.deviceStatusAnchor ?? [width * 0.46, baseX + frameSize, depth * 0.5]
  parent.userData.solarSurface = options.solarSurface ?? [
    width,
    panelLength,
    tiltAngle,
    baseX + panelSpan / 2 + frameSize / 2,
    frameSize * 0.53,
  ]
  return parent
}
