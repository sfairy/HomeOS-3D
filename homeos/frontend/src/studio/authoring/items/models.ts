import { RoundedBoxGeometry } from '/static/vendor/three/0.188.0/RoundedBoxGeometry.js'
import { applyReviewedShells } from '../scene/shells/reviewed-shells'
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { applyTextureQuality } from '../render/texture-quality'
import { createWarmTelevisionGlass } from '@/studio/shared/scene/television'
import { drawTelevisionPoster } from '@/studio/shared/scene/television'
import { box } from './mesh-shorthand'
import { createNativeDeviceMaterial } from '../materials/natural-wood/native-materials'
import { isArcWall, projectWallArc, wallArcFrame, wallArcMetrics } from '@/studio/shared/scene/arc'

/**
 * 单杆晾衣架开孔挂板的几何常量。
 *
 * 挂孔是单杆机型的识别特征（晾衣杆穿过开孔板），漏掉就变成一块实心板；
 * 逐孔重排也会把板画歪（上游按 `width / 1.9` 整体缩放）。
 *
 * 这些值原本写在 `studio-airer.ts` 里，但那个模块 import 了 three 的 addon，
 * Node 测试环境只能解析到 shim，跑不起来。把纯数值部分单独拎出来，
 * 「21 个孔、左右对称、孔在板内」才可以被静态断言。
 */

/** 板长（米）。挤出后按 `width / plateWidth` 整体缩放。 */
const AIRER_PLATE_WIDTH = 1.9

/** 相邻两个孔的间距（米）。 */
const AIRER_PLATE_HOLE_SPACING = 0.085

/** 孔径半径（米）。 */
const AIRER_PLATE_HOLE_RADIUS = 0.0075

/** 21 个孔的 X 偏移，从 -0.85 到 0.85。 */
function singleAirerPlateHoleOffsets(): number[] {
  const offsets: number[] = []
  for (let holeIndex = -10; holeIndex <= 10; holeIndex++) offsets.push(holeIndex * AIRER_PLATE_HOLE_SPACING)
  return offsets
}

/** 板体宽度方向缩放：保持孔与杆的相对位置，不逐孔重排。 */
function airerPlateScale(airerWidth: number): number {
  return Number.isFinite(airerWidth) && airerWidth > 0 ? airerWidth / AIRER_PLATE_WIDTH : 1
}

type AirerDimensionOptions = {
  elevation?: unknown
  airerExtension?: unknown
  airerPreview?: unknown
  airerStyle?: unknown
  width?: unknown
  depth?: unknown
}
export function airerDimensions(options: AirerDimensionOptions = {}) {
  const toFiniteNumber = (rawValue: any, fallback: any) =>
      rawValue !== null && rawValue !== '' && Number.isFinite(Number(rawValue)) ? Number(rawValue) : fallback,
    clamp = (numericValue: any, minValue: any, maxValue: any) => Math.max(minValue, Math.min(maxValue, numericValue)),
    elevation = clamp(toFiniteNumber(options.elevation, 2.7), 0.5, 6),
    airerExtension = clamp(toFiniteNumber(options.airerExtension, 1.2), 0.3, Math.min(2.4, elevation - 0.12)),
    airerStyle = String(options.airerStyle || 'double') === 'single' ? 'single' : 'double'
  return {
    elevation: elevation,
    airerExtension: airerExtension,
    airerPreview: clamp(toFiniteNumber(options.airerPreview, 55), 0, 100),
    airerStyle,
    width: clamp(toFiniteNumber(options.width, 2.24), 1, 3.5),
    depth: clamp(toFiniteNumber(options.depth, 0.57), 0.4, 1),
    height: airerExtension,
  }
}

/** 电动单杆晾衣架（吊线）。 */
function createSingleAirerModel(three: any, airerConfig: any, palette: any) {
  const dimensions = airerDimensions(airerConfig),
    materialColors = {
      body: palette.appliance,
      soft: palette.applianceSoft,
      dark: palette.applianceDark,
      metal: palette.applianceDark,
    },
    airerGroup = new three.Group()
  airerGroup.name = 'ceiling-single-airer'
  const materialsByRole = Object.fromEntries(
      ['body', 'soft', 'dark', 'metal'].map((materialSlot) => [
        materialSlot,
        createNativeDeviceMaterial(three, 'airer', materialSlot, palette, {
          color: (materialColors as any)[materialSlot],
          roughness: materialSlot === 'metal' || materialSlot === 'dark' ? 0.4 : 0.72,
          metalness: materialSlot === 'metal' || materialSlot === 'dark' ? 0.45 : 0.06,
        }),
      ]),
    ),
    addMesh = (meshGeometry: any, meshRole: any, meshParent = airerGroup) => {
      const mesh = new three.Mesh(meshGeometry, materialsByRole[meshRole])
      return ((mesh.castShadow = true), (mesh.receiveShadow = true), meshParent.add(mesh), mesh)
    }
  addMesh(new RoundedBoxGeometry(dimensions.width * 0.92, 0.08, 0.14, 2, 0.02), 'body').name = 'fixed-housing'
  const movingRack = new three.Group()
  movingRack.name = 'moving-rack'
  airerGroup.add(movingRack)
  const rail = addMesh(new three.CylinderGeometry(0.018, 0.018, dimensions.width * 0.85, 16), 'metal', movingRack)
  rail.rotation.z = Math.PI / 2
  rail.name = 'rack-rail'
  // 开孔挂板：1.9 × 0.06 的圆角长条，21 个 Ø0.015 的孔，挤出 0.014 后绕 X 轴立起来。
  // 宽度不做逐孔重排，按 width/1.9 整体缩放（上游同口径）。
  const plateShape = new three.Shape(),
    plateWidth = AIRER_PLATE_WIDTH,
    plateHeight = 0.06,
    plateCorner = 0.008
  plateShape.moveTo(-plateWidth / 2 + plateCorner, -plateHeight / 2)
  plateShape.lineTo(plateWidth / 2 - plateCorner, -plateHeight / 2)
  plateShape.quadraticCurveTo(plateWidth / 2, -plateHeight / 2, plateWidth / 2, -plateHeight / 2 + plateCorner)
  plateShape.lineTo(plateWidth / 2, plateHeight / 2 - plateCorner)
  plateShape.quadraticCurveTo(plateWidth / 2, plateHeight / 2, plateWidth / 2 - plateCorner, plateHeight / 2)
  plateShape.lineTo(-plateWidth / 2 + plateCorner, plateHeight / 2)
  plateShape.quadraticCurveTo(-plateWidth / 2, plateHeight / 2, -plateWidth / 2, plateHeight / 2 - plateCorner)
  plateShape.lineTo(-plateWidth / 2, -plateHeight / 2 + plateCorner)
  plateShape.quadraticCurveTo(-plateWidth / 2, -plateHeight / 2, -plateWidth / 2 + plateCorner, -plateHeight / 2)
  for (const holeOffset of singleAirerPlateHoleOffsets()) {
    const holePath = new three.Path()
    holePath.absarc(holeOffset, 0, AIRER_PLATE_HOLE_RADIUS, 0, Math.PI * 2, true)
    plateShape.holes.push(holePath)
  }
  const plateGeometry = new three.ExtrudeGeometry(plateShape, {
      depth: 0.014,
      bevelEnabled: false,
      curveSegments: 5,
      steps: 1,
    }),
    platePositions = plateGeometry.attributes.position,
    plateIndex: number[] = []
  // ExtrudeGeometry 是非索引几何：只把面积不为 0 的三角形写进索引，退化三角形会让
  // 阴影/法线出现黑点。上游 `I()` 走的是同一条判定。
  for (let vertexIndex = 0; vertexIndex < platePositions.count; vertexIndex += 3) {
    const firstCorner = new three.Vector3().fromBufferAttribute(platePositions, vertexIndex),
      secondCorner = new three.Vector3().fromBufferAttribute(platePositions, vertexIndex + 1).sub(firstCorner),
      thirdCorner = new three.Vector3().fromBufferAttribute(platePositions, vertexIndex + 2).sub(firstCorner)
    secondCorner.cross(thirdCorner).lengthSq() > 1e-20 && plateIndex.push(vertexIndex, vertexIndex + 1, vertexIndex + 2)
  }
  plateGeometry.setIndex(plateIndex)
  plateGeometry.rotateX(Math.PI / 2)
  plateGeometry.name = 'rack-plate'
  const plateMesh = addMesh(plateGeometry, 'body', movingRack)
  plateMesh.scale.x = airerPlateScale(dimensions.width)
  for (const side of [-1, 1])
    addMesh(new RoundedBoxGeometry(0.05, 0.05, 0.05, 2, 0.01), 'soft', movingRack).position.set(
      side * dimensions.width * 0.42,
      0,
      0,
    )
  const cableGroup = new three.Group()
  cableGroup.name = 'lift-cables'
  airerGroup.add(cableGroup)
  const cables = [-dimensions.width * 0.32, dimensions.width * 0.32].map((offsetX) => {
    const cable = addMesh(new three.CylinderGeometry(0.004, 0.004, 1, 8), 'dark', cableGroup)
    return (cable.position.set(offsetX, 0, 0), cable)
  })
  function updateRackPose(previewPercent: any) {
    const previewRatio = three.MathUtils.clamp(previewPercent, 0, 100) / 100,
      extensionSpan = 0.18 + (1 - previewRatio) * (dimensions.airerExtension - 0.18)
    movingRack.position.y = -extensionSpan
    for (const cable of cables) {
      cable.scale.y = Math.max(0.05, extensionSpan)
      cable.position.y = -extensionSpan / 2
    }
  }
  airerGroup.scale.set(1, 1, dimensions.depth / 0.57)
  updateRackPose(dimensions.airerPreview)
  for (const restShadowNode of [movingRack, ...cables]) {
    restShadowNode.updateMatrix()
    restShadowNode.userData.contactShadowRestMatrix = restShadowNode.matrix.toArray()
  }
  return (
    (airerGroup.userData.airerRig = {
      preview: dimensions.airerPreview,
      pose: updateRackPose,
      setLight: () => {},
      airerStyle: 'single',
      liftShadow: () => ({
        rack: movingRack,
        casters: [movingRack, ...cables],
        rails: [{ start: -0.95, end: 0.95, y: -0.014, radius: 0.11 }],
      }),
    }),
    (airerGroup.userData.airerStyle = 'single'),
    airerGroup
  )
}

export function createAirerModel(
  three: any,
  airerConfig: any,
  palette: any,
  /**
   * 复核外壳剔除。上游默认开，本项目**默认关**，理由是实测的：
   * `reviewed-shell-data.ts` 的掩码是按上游几何的指纹人工复核的，本仓机型几何
   * 是期移植版，指纹对不上（fan / airer / camera / presence 实测命中 0 条），
   * 开着只会为每个模型多付一遍全量顶点+索引哈希（实测风扇 +8.5ms/个），一个三角形都剔不掉。
   * 重新按本仓几何复核掩码后，把这里的默认值改回 true 即可。
   */
  { pruneShell = false }: { pruneShell?: boolean } = {},
) {
  if (airerDimensions(airerConfig).airerStyle === 'single') return createSingleAirerModel(three, airerConfig, palette)
  const dimensions = airerDimensions(airerConfig),
    armSegmentCount = Math.max(3, Math.ceil(dimensions.airerExtension / 0.4)),
    materialColors = {
      body: palette.appliance,
      soft: palette.applianceSoft,
      dark: palette.applianceDark,
      trim: palette.warmWood ? palette.wood : palette.appliance,
    },
    airerGroup = new three.Group()
  airerGroup.name = 'electric-airer'
  airerGroup.userData.airerStyle = 'double'
  const materialsByRole = Object.fromEntries(
      ['body', 'soft', 'dark', 'trim'].map((materialSlot) => [
        materialSlot,
        createNativeDeviceMaterial(three, 'airer', materialSlot, palette, {
          color: (materialColors as any)[materialSlot],
          roughness: materialSlot === 'dark' ? 0.55 : 0.75,
          metalness: materialSlot === 'dark' ? 0.18 : 0.04,
        }),
      ]),
    ),
    addMesh = (meshGeometry: any, meshRole: any, meshParent = airerGroup) => {
      const mesh = new three.Mesh(meshGeometry, materialsByRole[meshRole])
      return ((mesh.castShadow = true), (mesh.receiveShadow = true), meshParent.add(mesh), mesh)
    },
    addRoundedBox = (
      boxWidth: any,
      boxHeight: any,
      boxDepth: any,
      positionX: any,
      positionY: any,
      positionZ: any,
      boxRole: any,
      boxParent = airerGroup,
      cornerRadius = 0.012,
    ) => {
      const boxMesh = addMesh(
        new RoundedBoxGeometry(
          boxWidth,
          boxHeight,
          boxDepth,
          2,
          Math.min(cornerRadius, boxWidth / 3, boxHeight / 3, boxDepth / 3),
        ),
        boxRole,
        boxParent,
      )
      return (boxMesh.position.set(positionX, positionY, positionZ), boxMesh)
    },
    addStrut = (startPoint: any, endPoint: any, strutRadius: any, strutRole: any, strutParent = airerGroup) => {
      const startVector = new three.Vector3(...startPoint),
        endVector = new three.Vector3(...endPoint),
        strutMesh = addMesh(
          new three.CylinderGeometry(strutRadius, strutRadius, startVector.distanceTo(endVector), 10),
          strutRole,
          strutParent,
        )
      return (
        strutMesh.position.copy(startVector).add(endVector).multiplyScalar(0.5),
        strutMesh.quaternion.setFromUnitVectors(new three.Vector3(0, 1, 0), endVector.sub(startVector).normalize()),
        strutMesh
      )
    },
    rackBaseY = 0,
    movingRack = new three.Group()
  movingRack.name = 'moving-rack'
  airerGroup.add(movingRack)
  for (const railOffsetZ of [-0.26, 0.26]) {
    addStrut([-1.02, 0, railOffsetZ], [1.02, 0, railOffsetZ], 0.02, 'soft', movingRack)
    for (const railSideSign of [-1, 1]) {
      addStrut([railSideSign * 0.95, 0, railOffsetZ], [railSideSign * 1.1, 0, railOffsetZ], 0.014, 'body', movingRack)
      addRoundedBox(0.04, 0.048, 0.048, railSideSign * 1.1, 0, railOffsetZ, 'trim', movingRack, 0.01)
    }
    for (let toothIndex = 0; toothIndex < 13; toothIndex++)
      addMesh(new three.TorusGeometry(0.016, 0.004, 6, 12), 'body', movingRack).position.set(
        (toothIndex - 6) * 0.142,
        -0.023,
        railOffsetZ,
      )
  }
  for (const hangerOffset of [-0.68, 0.68]) {
    addRoundedBox(0.056, 0.04, 0.55, hangerOffset, 0.012, 0, 'trim', movingRack, 0.012)
    addRoundedBox(0.074, 0.055, 0.13, hangerOffset, 0.02, 0, 'body', movingRack)
  }
  for (const crossBarX of [-0.96, 0.96]) addStrut([crossBarX, 0, -0.26], [crossBarX, 0, 0.26], 0.01, 'body', movingRack)
  const rackSides: any = []
  for (const armSide of [-1, 1]) {
    const armX = armSide * 0.68,
      armMeshes: any[] = [],
      pinMeshes: any[] = []
    for (let segmentIndex = 0; segmentIndex < armSegmentCount; segmentIndex++)
      for (let rowIndex = 0; rowIndex < 2; rowIndex++) {
        const armBarMesh = addRoundedBox(0.016, 1, 0.024, 0, 0, 0, rowIndex ? 'body' : 'dark')
        armMeshes.push(armBarMesh)
      }
    for (let pinIndex = 0; pinIndex < armSegmentCount * 3 + 2; pinIndex++) {
      const pinMesh = addMesh(new three.CylinderGeometry(0.019, 0.019, 0.032, 12), 'trim')
      pinMesh.rotation.z = Math.PI / 2
      pinMeshes.push(pinMesh)
    }
    rackSides.push({
      x: armX,
      arms: armMeshes,
      pins: pinMeshes,
    })
    addRoundedBox(0.065, 0.018, 0.3, armX, rackBaseY, 0, 'body').name = armSide < 0 ? 'mount-left' : 'mount-right'
  }
  function updateRackPose(previewPercent: any) {
    const previewRatio = three.MathUtils.clamp(previewPercent, 0, 100) / 100,
      extensionSpan = 0.22 + (1 - previewRatio) * (dimensions.airerExtension - 0.22),
      segmentLength = extensionSpan / armSegmentCount,
      segmentArmLength = Math.hypot(dimensions.airerExtension / armSegmentCount, 0.12),
      armSpread = Math.sqrt(Math.max(0, segmentArmLength * segmentArmLength - segmentLength * segmentLength))
    movingRack.position.y = rackBaseY - extensionSpan
    for (const { x: rackX, arms: arms, pins: pins } of rackSides) {
      let armMeshIndex = 0,
        pinMeshIndex = 0
      for (let stepIndex = 0; stepIndex < armSegmentCount; stepIndex++) {
        const segmentY = rackBaseY - stepIndex * segmentLength
        for (const armSign of [-1, 1]) {
          const armStart = new three.Vector3(
              rackX + (armSign > 0 ? 0.011 : -0.011),
              segmentY,
              (armSign * armSpread) / 2,
            ),
            armEnd = new three.Vector3(armStart.x, segmentY - segmentLength, (-armSign * armSpread) / 2),
            armMesh = arms[armMeshIndex++]
          armMesh.position.copy(armStart).add(armEnd).multiplyScalar(0.5)
          armMesh.scale.y = segmentArmLength
          armMesh.quaternion.setFromUnitVectors(new three.Vector3(0, 1, 0), armEnd.sub(armStart).normalize())
        }
        pins[pinMeshIndex++].position.set(rackX, segmentY - segmentLength / 2, 0)
      }
      for (let pinRowIndex = 0; pinRowIndex <= armSegmentCount; pinRowIndex++)
        for (const pinSide of [-1, 1])
          pins[pinMeshIndex++].position.set(rackX, rackBaseY - pinRowIndex * segmentLength, (pinSide * armSpread) / 2)
    }
  }
  airerGroup.scale.set(dimensions.width / 2.24, 1, dimensions.depth / 0.57)
  updateRackPose(dimensions.airerPreview)
  for (const restShadowNode of [movingRack, ...rackSides.flatMap(({ arms, pins }: any) => [...arms, ...pins])]) {
    restShadowNode.updateMatrix()
    restShadowNode.userData.contactShadowRestMatrix = restShadowNode.matrix.toArray()
  }
  /**
   * 复核外壳剔除放在最后一步：它会重建索引、压紧顶点并重算 groups，
   * 必须等 `airerRig` 与 `contactShadowRestMatrix` 都按原始几何写完之后再进行，
   * 免得后续还要按顶点表定位的代码读到压紧过的数据。
   */
  return (
    (airerGroup.userData.airerRig = {
      preview: dimensions.airerPreview,
      pose: updateRackPose,
      setLight: () => {},
      liftShadow: () => ({
        rack: movingRack,
        casters: [movingRack, ...rackSides.flatMap(({ arms, pins }: any) => [...arms, ...pins])],
        rails: [-0.26, 0.26].map((railZ) => ({ start: -1.12, end: 1.12, y: -0.02, z: railZ, radius: 0.1 })),
      }),
    }),
    pruneShell && applyReviewedShells(three, airerGroup, 'airer'),
    airerGroup
  )
}

export function addChargingPadModel(
  chargingPadParent: any,
  chargingPadItem: any,
  chargingPadWidth: any,
  chargingPadDepth: any,
  chargingPadY: any,
  /** 舞台内嵌模式：内嵌时不开设备（与单体里同名闭包变量口径一致），搬出后显式传入。 */
  isEmbeddedStage: boolean,
) {
  if (chargingPadItem.chargingEnabled !== true) return
  const chargingPadCanvas = document.createElement('canvas')
  chargingPadCanvas.width = 256
  chargingPadCanvas.height = 256
  const chargingPadPainter = chargingPadCanvas.getContext('2d'),
    padCanvasCenter = chargingPadCanvas.width / 2,
    radialGradient2 = chargingPadPainter!.createRadialGradient(
      padCanvasCenter,
      padCanvasCenter,
      0,
      padCanvasCenter,
      padCanvasCenter,
      padCanvasCenter,
    )
  radialGradient2.addColorStop(0, 'rgba(79, 239, 183, .48)')
  radialGradient2.addColorStop(0.46, 'rgba(79, 239, 183, .23)')
  radialGradient2.addColorStop(1, 'rgba(79, 239, 183, 0)')
  chargingPadPainter!.fillStyle = radialGradient2
  chargingPadPainter!.fillRect(0, 0, chargingPadCanvas.width, chargingPadCanvas.height)
  for (let padGridY = 18; padGridY < chargingPadCanvas.height - 18; padGridY += 10)
    for (let padGridX = 18; padGridX < chargingPadCanvas.width - 18; padGridX += 10) {
      const padGridDistance = Math.hypot(padGridX - padCanvasCenter, padGridY - padCanvasCenter) / padCanvasCenter,
        padGlowAlpha = Math.max(0, 1 - padGridDistance) * 0.32
      padGlowAlpha <= 0.01 ||
        ((chargingPadPainter!.fillStyle = 'rgba(116, 255, 202, ' + padGlowAlpha + ')'),
        chargingPadPainter!.beginPath(),
        chargingPadPainter!.arc(padGridX, padGridY, 1.45, 0, Math.PI * 2),
        chargingPadPainter!.fill())
    }
  const chargingPadTexture = new THREE.CanvasTexture(chargingPadCanvas)
  chargingPadTexture.colorSpace = THREE.SRGBColorSpace
  chargingPadTexture.needsUpdate = true
  const chargingPadMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(chargingPadWidth * 1.72, chargingPadDepth * 1.42),
    new THREE.MeshBasicMaterial({
      map: chargingPadTexture,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
      forceSinglePass: isEmbeddedStage,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -3,
    }),
  )
  chargingPadMesh.rotation.x = -Math.PI / 2
  chargingPadMesh.position.y = 0.014
  chargingPadMesh.renderOrder = 2
  chargingPadMesh.castShadow = false
  chargingPadMesh.receiveShadow = false
  chargingPadParent.add(chargingPadMesh)
  const boltShape = new THREE.Shape()
  boltShape.moveTo(0.08, 0.5)
  boltShape.lineTo(-0.22, 0.04)
  boltShape.lineTo(-0.03, 0.04)
  boltShape.lineTo(-0.13, -0.5)
  boltShape.lineTo(0.25, -0.02)
  boltShape.lineTo(0.05, -0.02)
  boltShape.closePath()
  const boltMesh = new THREE.Mesh(
      new THREE.ShapeGeometry(boltShape),
      new THREE.MeshBasicMaterial({
        color: 8257488,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
        side: THREE.DoubleSide,
        forceSinglePass: isEmbeddedStage,
      }),
    ),
    boltScale = Math.max(Math.min(chargingPadWidth, chargingPadDepth) * 0.22, 0.18)
  boltMesh.scale.setScalar(boltScale)
  boltMesh.rotation.x = -Math.PI / 2
  boltMesh.position.set(0, chargingPadY + 0.04, 0)
  boltMesh.renderOrder = 9
  boltMesh.castShadow = false
  boltMesh.receiveShadow = false
  chargingPadParent.add(boltMesh)
}

/**
 * 排气扇的挂墙定位（`studio-exhaust-fan.js` 的等价实现）。
 *
 * 与门窗不同，排气扇是普通场景条目（`items`），它的洞口由自身位置反推：
 * - `snapExhaustFan` 把条目吸到最近的墙段中心线上（只认 `t ∈ [0,1]`、≤ 0.2 m）；
 * - `exhaustFanInstallation` 再按 84% 开洞，并检查洞口是否完整落在墙高内。
 *
 * 新建路径先 `{ orient: true }` 吸墙对齐，拖动路径保持当前朝向（`orient: false`），
 * 朝向没对齐时不会吸过去 —— 这是实际行为，不要合并成一种模式。
 */

type ExhaustFanWall = {
  id: string
  start: { x: number; y: number }
  end: { x: number; y: number }
  thickness?: number
  height?: number
  arcBulge?: number
}

type ExhaustFanOpening = {
  id: string
  wallId: string
  t: number
  width: number
  height: number
  sill: number
}

type ExhaustFanInstallation = {
  wall: ExhaustFanWall
  distance: number
  opening: ExhaustFanOpening
}

type ExhaustFanSnap = {
  wall: ExhaustFanWall
  x: number
  y: number
  distance: number
  angle: number
}

const EXHAUST_FAN_TYPE = 'exhaust-fan',
  /** 洞口宽度 / 高度占设备包围盒的比例（固定 84%）。 */
  OPENING_RATIO = 0.84,
  /** 设备中心允许偏离墙中心线的距离（米）。 */
  INSTALL_TOLERANCE = 0.012,
  /** 吸墙半径（米）。 */
  SNAP_RADIUS = 0.2,
  /** 朝向对齐的余弦阈值（约 2.6°）。 */
  ALIGN_COS = 0.999

function wallMetrics(wall: ExhaustFanWall) {
  const deltaX = wall.end.x - wall.start.x,
    deltaY = wall.end.y - wall.start.y,
    length = Math.hypot(deltaX, deltaY)
  return { deltaX, deltaY, length }
}

/** 弧墙排气扇按投影点切线拉成局部直线，再复用直墙开洞 / 吸附。 */
function linearizedExhaustWall(wall: ExhaustFanWall, item: { x: number; y: number }): ExhaustFanWall {
  if (!isArcWall(wall)) return wall
  const metrics = wallArcMetrics(wall),
    frame = wallArcFrame(metrics, projectWallArc(item, metrics).t),
    along = (distance: number) => ({
      x: frame.point.x + frame.tangent.x * distance,
      y: frame.point.y + frame.tangent.y * distance,
    })
  return { ...wall, start: along(-frame.s), end: along(metrics.length - frame.s) }
}

/**
 * 计算排气扇在墙上的洞口。找不到合适的墙返回 `null`。
 *
 * `tolerance` 是「像素/米」（调用处统一 `getPixelsPerMeter() || 100`），
 * 因为 `item.x/y` 与墙体坐标都是像素。
 */
export function exhaustFanInstallation(
  item: any,
  walls: ExhaustFanWall[] = [],
  tolerance = 100,
  wallHeight = 2.8,
): ExhaustFanInstallation | null {
  if (item?.type !== EXHAUST_FAN_TYPE || !(tolerance > 0)) return null
  const rotationRad = ((Number(item.rotation) || 0) * Math.PI) / 180
  let bestInstallation: ExhaustFanInstallation | null = null
  for (const wall of walls) {
    const linearizedWall = linearizedExhaustWall(wall, item),
      { deltaX, deltaY, length } = wallMetrics(linearizedWall)
    if (!length) continue
    /** 设备朝向必须与墙走向平行（正反都行）。 */
    if (Math.abs((Math.cos(rotationRad) * deltaX) / length + (Math.sin(rotationRad) * deltaY) / length) < ALIGN_COS)
      continue
    const wallT =
        ((item.x - linearizedWall.start.x) * deltaX + (item.y - linearizedWall.start.y) * deltaY) / (length * length),
      distance =
        Math.abs((item.x - linearizedWall.start.x) * deltaY - (item.y - linearizedWall.start.y) * deltaX) /
        length /
        tolerance,
      openingWidth = (Number(item.width) || 0) * OPENING_RATIO,
      openingHeight = (Number(item.height) || 0) * OPENING_RATIO,
      sill = (Number(item.elevation) || 0) + (Number(item.height) || 0) * 0.08
    if (
      distance > INSTALL_TOLERANCE ||
      (wallT * length) / tolerance < openingWidth / 2 ||
      ((1 - wallT) * length) / tolerance < openingWidth / 2 ||
      sill < 0 ||
      sill + openingHeight > (linearizedWall.height || wallHeight)
    )
      continue
    if (!bestInstallation || distance < bestInstallation.distance)
      bestInstallation = {
        wall,
        distance,
        opening: {
          id: 'exhaust:' + item.id,
          wallId: wall.id,
          t: wallT,
          width: openingWidth,
          height: openingHeight,
          sill,
        },
      }
  }
  return bestInstallation
}

/**
 * 把排气扇吸到最近的墙中心线上并写回 `x/y/depth`（以及可选的 `rotation`）。
 *
 * 返回命中的墙段信息（供调用方判断是否真的贴上了墙），未命中返回 `null`。
 */
export function snapExhaustFan(
  item: any,
  walls: ExhaustFanWall[] = [],
  tolerance = 100,
  { orient = false }: { orient?: boolean } = {},
): ExhaustFanSnap | null {
  if (item?.type !== EXHAUST_FAN_TYPE || !(tolerance > 0)) return null
  let bestSnap: ExhaustFanSnap | null = null
  for (const wall of walls) {
    const linearizedWall = linearizedExhaustWall(wall, item),
      { deltaX, deltaY, length } = wallMetrics(linearizedWall)
    if (!length) continue
    const wallT =
        ((item.x - linearizedWall.start.x) * deltaX + (item.y - linearizedWall.start.y) * deltaY) / (length * length),
      projectedX = linearizedWall.start.x + deltaX * wallT,
      projectedY = linearizedWall.start.y + deltaY * wallT,
      distance = Math.hypot(item.x - projectedX, item.y - projectedY) / tolerance,
      angle = (Math.atan2(deltaY, deltaX) * 180) / Math.PI
    if (
      wallT < 0 ||
      wallT > 1 ||
      distance > SNAP_RADIUS ||
      (!orient && Math.abs(Math.cos((((item.rotation || 0) - angle) * Math.PI) / 180)) < ALIGN_COS)
    )
      continue
    if (!bestSnap || distance < bestSnap.distance)
      bestSnap = { wall: linearizedWall, x: projectedX, y: projectedY, distance, angle }
  }
  if (!bestSnap) return null
  item.x = bestSnap.x
  item.y = bestSnap.y
  item.depth = bestSnap.wall.thickness || 0.16
  orient && (item.rotation = bestSnap.angle)
  return bestSnap
}

/**
 * 把一批排气扇条目换算成墙体洞口：`buildInteriorScene` 与占位冲突检查共用。
 *
 * 与 `snapExhaustFan` 不同，这里**不改**条目，只读当前位置。
 */
export function collectExhaustFanOpenings(
  items: any[] = [],
  walls: ExhaustFanWall[] = [],
  tolerance = 100,
  wallHeight = 2.8,
): { item: any; installation: ExhaustFanInstallation }[] {
  const results: { item: any; installation: ExhaustFanInstallation }[] = []
  for (const item of items) {
    if (item?.type !== EXHAUST_FAN_TYPE) continue
    const installation = exhaustFanInstallation(item, walls, tolerance, wallHeight)
    installation && results.push({ item, installation })
  }
  return results
}

type FanDimensionConfig = {
  fanScale?: unknown
  fanHeight?: unknown
  width?: unknown
  height?: unknown
}
export function fanDimensions(config: FanDimensionConfig = {}) {
  const numberOrDefault = (candidate: any, fallback: any) =>
      Number.isFinite(Number(candidate)) ? Number(candidate) : fallback,
    fanScale = Math.max(
      0.6,
      Math.min(1.6, numberOrDefault(config.fanScale, numberOrDefault(config.width, 0.434) / 0.434)),
    ),
    fanHeight = Math.max(
      0.65,
      Math.min(1.8, numberOrDefault(config.fanHeight, numberOrDefault(config.height, 1.23) / fanScale)),
    )
  return {
    fanScale: fanScale,
    fanHeight: fanHeight,
    width: 0.434 * fanScale,
    depth: 0.324 * fanScale,
    height: fanHeight * fanScale,
  }
}
export function createFanModel(
  three: any,
  mergeGeometries: any,
  options: any,
  theme: any,
  /**
   * 复核外壳剔除。上游默认开，本项目**默认关**，理由是实测的：
   * `reviewed-shell-data.ts` 的掩码是按上游几何的指纹人工复核的，本仓机型几何
   * 是期移植版，指纹对不上（fan / airer / camera / presence 实测命中 0 条），
   * 开着只会为每个模型多付一遍全量顶点+索引哈希（实测风扇 +8.5ms/个），一个三角形都剔不掉。
   * 重新按本仓几何复核掩码后，把这里的默认值改回 true 即可。
   */
  { pruneShell = false }: { pruneShell?: boolean } = {},
) {
  const palette = {
    body: theme.appliance,
    soft: theme.applianceSoft,
    dark: theme.applianceDark,
    accent: theme.warmWood ? theme.woodDark : theme.furnitureDark,
    stem: theme.warmWood ? theme.wood : theme.appliance,
    base: theme.appliance,
    blade: theme.warmWood ? theme.woodLight : theme.applianceDark,
  }
  function addMesh(parent: any, geometry: any, material: any, partName: any, offsetX = 0, offsetY = 0, offsetZ = 0) {
    const mesh = new three.Mesh(geometry, material)
    return (
      (mesh.name = partName),
      mesh.position.set(offsetX, offsetY, offsetZ),
      (mesh.castShadow = true),
      (mesh.receiveShadow = true),
      parent.add(mesh),
      mesh
    )
  }
  function addCylinder(
    cylinderParent: any,
    radiusTop: any,
    radiusBottom: any,
    height: any,
    cylinderMaterial: any,
    cylinderName: any,
    cylinderX = 0,
    cylinderY = 0,
    cylinderZ = 0,
  ) {
    return addMesh(
      cylinderParent,
      new three.CylinderGeometry(radiusTop, radiusBottom, height, 48),
      cylinderMaterial,
      cylinderName,
      cylinderX,
      cylinderY,
      cylinderZ,
    )
  }
  function addCrossCylinder(
    crossParent: any,
    topRadius: any,
    bottomRadius: any,
    length: any,
    crossMaterial: any,
    crossName: any,
    crossX = 0,
    crossY = 0,
    crossZ = 0,
  ) {
    const crossMesh = addCylinder(
      crossParent,
      topRadius,
      bottomRadius,
      length,
      crossMaterial,
      crossName,
      crossX,
      crossY,
      crossZ,
    )
    return ((crossMesh.rotation.x = Math.PI / 2), crossMesh)
  }
  function addTorus(
    torusParent: any,
    ringRadius: any,
    tubeRadius: any,
    torusMaterial: any,
    torusName: any,
    torusZ = 0,
  ) {
    return addMesh(
      torusParent,
      new three.TorusGeometry(ringRadius, tubeRadius, 6, 80),
      torusMaterial,
      torusName,
      0,
      0,
      torusZ,
    )
  }
  function addLathe(latheParent: any, points: any, latheMaterial: any, latheName: any) {
    return addMesh(
      latheParent,
      new three.LatheGeometry(
        points.map(([pointX, pointY]: any) => new three.Vector2(pointX, pointY)),
        64,
      ),
      latheMaterial,
      latheName,
    )
  }
  function buildTube(path: any, thickness = 0.0011) {
    return new three.TubeGeometry(new three.CatmullRomCurve3(path), 12, thickness, 4, false)
  }
  function buildFan(colorPalette: any) {
    const root = new three.Group()
    root.name = 'pedestal-fan'
    const materialMap = Object.fromEntries(
      Object.entries(colorPalette)
        .filter(([entryKey]) => entryKey !== 'ground')
        .map(([slotKey, slotColor]) => [
          slotKey,
          createNativeDeviceMaterial(three, 'fan', slotKey, theme, {
            color: slotColor,
            roughness: slotKey === 'stem' ? 0.48 : 0.64,
            metalness: slotKey === 'dark' ? 0.13 : 0.04,
          }),
        ]),
    )
    addCylinder(root, 0.153, 0.146, 0.012, materialMap.dark, 'base-foot', 0, 0.009, 0)
    addLathe(
      root,
      [
        [0, 0.012],
        [0.138, 0.012],
        [0.154, 0.016],
        [0.162, 0.027],
        [0.162, 0.038],
        [0.157, 0.046],
        [0.144, 0.05],
        [0.07, 0.053],
        [0, 0.053],
      ],
      materialMap.base,
      'weighted-base',
    )
    addCylinder(root, 0.034, 0.048, 0.024, materialMap.body, 'stem-socket', 0, 0.061, -0.028)
    const lowerColumn = addCylinder(root, 0.018, 0.022, 0.615, materialMap.stem, 'lower-column', 0, 0.374, -0.028),
      heightCollar = addCylinder(root, 0.0186, 0.0186, 0.017, materialMap.accent, 'height-collar', 0, 0.678, -0.028),
      upperColumn = addCylinder(root, 0.014, 0.014, 0.192, materialMap.soft, 'upper-column', 0, 0.779, -0.028),
      neck = addCylinder(root, 0.026, 0.02, 0.035, materialMap.body, 'neck', 0, 0.885, -0.028),
      touchPad = addCylinder(root, 0.025, 0.025, 0.002, materialMap.dark, 'touch-pad', 0, 0.054, 0.094)
    touchPad.scale.z = 0.77
    addMesh(
      root,
      new three.TorusGeometry(0.006, 0.0007, 4, 22, Math.PI * 1.55),
      materialMap.soft,
      'power-symbol',
      0,
      0.0555,
      0.093,
    ).rotation.set(-Math.PI / 2, 0, Math.PI * 0.725)
    addMesh(root, new three.BoxGeometry(0.0011, 0.0007, 0.0055), materialMap.soft, 'power-stroke', 0, 0.056, 0.088)
    for (let dotIndex = 0; dotIndex < 3; dotIndex++)
      addCylinder(root, 0.0013, 0.0013, 0.0008, materialMap.soft, 'speed-dot', -0.009 + dotIndex * 0.009, 0.055, 0.106)
    const pivot = new three.Group()
    pivot.name = 'oscillation-pivot'
    pivot.position.set(0, 0.885, -0.028)
    root.add(pivot)
    const head = new three.Group()
    head.name = 'head-tilt'
    head.position.y = 0.125
    head.rotation.x = -0.075
    pivot.add(head)
    addCrossCylinder(head, 0.018, 0.018, 0.045, materialMap.body, 'tilt-joint', 0, -0.047, -0.071).rotation.set(
      0,
      0,
      Math.PI / 2,
    )
    const neckStart = new three.Vector3(0, -0.132, -0.01),
      neckEnd = new three.Vector3(0, -0.047, -0.071),
      neckMid = neckStart.clone().add(neckEnd).multiplyScalar(0.5)
    addCylinder(
      head,
      0.013,
      0.016,
      neckStart.distanceTo(neckEnd),
      materialMap.body,
      'neck-arm',
      ...neckMid.toArray(),
    ).quaternion.setFromUnitVectors(new three.Vector3(0, 1, 0), neckEnd.clone().sub(neckStart).normalize())
    addCrossCylinder(head, 0.061, 0.051, 0.115, materialMap.body, 'motor-shell', 0, 0, -0.059)
    addCrossCylinder(head, 0.05, 0.05, 0.009, materialMap.dark, 'rear-vent-recess', 0, 0, -0.12)
    const ventBars: any[] = []
    for (let barIndex = 0; barIndex < 10; barIndex++) {
      const barOffset = (barIndex - 4.5) * 0.0072,
        barLength = 2 * Math.sqrt(0.044 ** 2 - barOffset * barOffset),
        barGeometry = new three.BoxGeometry(0.003, barLength, 0.004)
      barGeometry.translate(barOffset, 0, -0.126)
      ventBars.push(barGeometry)
    }
    addMesh(head, mergeGeometries(ventBars), materialMap.body, 'rear-vent-bars')
    ventBars.forEach((ventBarGeometry) => ventBarGeometry.dispose())
    addCrossCylinder(head, 0.014, 0.014, 0.003, materialMap.soft, 'rear-badge', 0, 0, -0.131)
    addCylinder(head, 0.007, 0.007, 0.018, materialMap.dark, 'oscillation-knob', 0, 0.059, -0.075)
    addCylinder(head, 0.01, 0.01, 0.005, materialMap.soft, 'oscillation-knob-cap', 0, 0.069, -0.075)
    const rotor = new three.Group()
    rotor.name = 'blade-rotor'
    rotor.position.z = 0.024
    head.add(rotor)
    const bladeShape = new three.Shape()
    bladeShape.moveTo(0.025, -0.019)
    bladeShape.bezierCurveTo(0.077, -0.064, 0.152, -0.056, 0.179, -0.011)
    bladeShape.bezierCurveTo(0.195, 0.015, 0.18, 0.049, 0.16, 0.061)
    bladeShape.bezierCurveTo(0.128, 0.081, 0.081, 0.052, 0.025, 0.022)
    bladeShape.quadraticCurveTo(0.016, 0, 0.025, -0.019)
    const bladeGeometry = new three.ExtrudeGeometry(bladeShape, {
      depth: 0.003,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.002,
      bevelThickness: 0.001,
      curveSegments: 14,
    })
    for (let bladeIndex = 0; bladeIndex < 5; bladeIndex++) {
      const blade = addMesh(rotor, bladeGeometry, materialMap.blade, 'blade-' + (bladeIndex + 1))
      blade.rotation.z = (bladeIndex * Math.PI * 2) / 5
      blade.rotation.y = -0.09
    }
    addCrossCylinder(rotor, 0.037, 0.035, 0.025, materialMap.body, 'rotor-hub', 0, 0, 0.009)
    addCrossCylinder(rotor, 0.021, 0.027, 0.01, materialMap.soft, 'rotor-cap', 0, 0, 0.026)
    addTorus(head, 0.211, 0.006, materialMap.body, 'cage-rim', 0.01)
    addTorus(head, 0.209, 0.002, materialMap.soft, 'cage-front-seam', 0.025)
    addTorus(head, 0.209, 0.002, materialMap.dark, 'cage-rear-seam', -0.008)
    const frontCurves: any[] = [],
      rearCurves: any[] = []
    for (let segmentIndex = 0; segmentIndex < 56; segmentIndex++) {
      const angle = (segmentIndex * Math.PI * 2) / 56,
        frontPoints: any[] = [],
        rearPoints: any[] = []
      for (let pointIndex = 0; pointIndex <= 6; pointIndex++) {
        const radius = 0.036 + (0.172 * pointIndex) / 6,
          bulge = Math.sqrt(Math.max(0, 1 - (radius / 0.214) ** 2))
        frontPoints.push(new three.Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, 0.024 + 0.046 * bulge))
        segmentIndex % 2 === 0 &&
          rearPoints.push(new three.Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, 0.006 - 0.047 * bulge))
      }
      frontCurves.push(buildTube(frontPoints, 0.00095))
      rearPoints.length && rearCurves.push(buildTube(rearPoints, 0.00115))
    }
    const frontGrille = addMesh(head, mergeGeometries(frontCurves), materialMap.soft, 'front-safety-grille')
    frontGrille.castShadow = false
    const rearGrille = addMesh(head, mergeGeometries(rearCurves), materialMap.body, 'rear-safety-grille')
    rearGrille.castShadow = false
    ;[...frontCurves, ...rearCurves].forEach((grilleCurve) => grilleCurve.dispose())
    addTorus(head, 0.139, 0.0012, materialMap.soft, 'front-brace-ring', 0.059)
    addTorus(head, 0.146, 0.0013, materialMap.body, 'rear-brace-ring', -0.028)
    addCrossCylinder(head, 0.037, 0.038, 0.009, materialMap.body, 'grille-centre', 0, 0, 0.073)
    addCrossCylinder(head, 0.03, 0.03, 0.002, materialMap.soft, 'centre-inlay', 0, 0, 0.079)
    addMesh(head, new three.BoxGeometry(0.012, 0.0015, 0.001), materialMap.accent, 'centre-mark', 0, 0, 0.0805)
    for (const clipAngle of [Math.PI / 2, (Math.PI * 7) / 6, (Math.PI * 11) / 6]) {
      const clip = addMesh(
        head,
        new three.BoxGeometry(0.014, 0.01, 0.022),
        materialMap.body,
        'cage-clip',
        Math.cos(clipAngle) * 0.211,
        Math.sin(clipAngle) * 0.211,
        0.008,
      )
      clip.rotation.z = clipAngle - Math.PI / 2
    }
    root.userData.dimensions = {
      width: 0.434,
      height: 1.23,
      depth: 0.324,
    }
    root.userData.theme = colorPalette
    function setHeight(targetHeight: any) {
      const clampedHeight = three.MathUtils.clamp(targetHeight, 0.65, 1.8),
        heightDelta = clampedHeight - 1.23,
        baseY = 0.0665,
        topY = 0.875 + heightDelta,
        collarY = topY - baseY,
        columnHeight = Math.min(0.615, Math.max(0.145, collarY - 0.09)),
        upperTop = baseY + columnHeight - 0.01,
        upperHeight = topY - upperTop
      lowerColumn.scale.y = columnHeight / 0.615
      lowerColumn.position.y = baseY + columnHeight / 2
      heightCollar.position.y = baseY + columnHeight - 0.0035
      upperColumn.scale.y = upperHeight / 0.192
      upperColumn.position.y = upperTop + upperHeight / 2
      neck.position.y = 0.885 + heightDelta
      pivot.position.y = 0.885 + heightDelta
      root.userData.dimensions.height = clampedHeight
    }
    function setScale(scale: any) {
      root.scale.setScalar(three.MathUtils.clamp(scale, 0.6, 1.6))
    }
    return {
      root: root,
      yaw: pivot,
      rotor: rotor,
      head: head,
      setHeight: setHeight,
      setScale: setScale,
    }
  }
  const fan = buildFan(palette),
    dimensions = fanDimensions(options)
  fan.setHeight(dimensions.fanHeight)
  fan.setScale(dimensions.fanScale)
  fan.yaw.userData.fanPart = 'yaw'
  fan.rotor.userData.fanPart = 'rotor'
  for (const restShadowNode of [fan.yaw, fan.rotor]) {
    restShadowNode.updateMatrix()
    restShadowNode.userData.contactShadowRestMatrix = restShadowNode.matrix.toArray()
  }
  // 扇叶与摇头臂是独立作用域（`fanPart`），掩码按作用域分别核对指纹，剔除后再返回。
  return (pruneShell && applyReviewedShells(three, fan.root, 'fan'), fan.root)
}

/** 洁具（马桶）**压型轮廓**几何：由分节断面 + 圆弧扫掠出盆体。
 *
 * 从 `../studio/studio-app.ts` 的巨型闭包中抽出（P4 拆单体）：纯函数（只读入参 → 新几何），无闭包依赖。
 */

export function buildPressProfile(pressWidth: any, pressDepth: any, pressHeight: any) {
  const pressProfileSections = [
      {
        y: 0,
        halfWidth: pressWidth * 0.31,
        backZ: -pressDepth * 0.16,
        sideZ: pressDepth * 0.08,
        frontZ: pressDepth * 0.46,
      },
      {
        y: pressHeight * 0.42,
        halfWidth: pressWidth * 0.43,
        backZ: -pressDepth * 0.34,
        sideZ: pressDepth * 0.08,
        frontZ: pressDepth * 0.47,
      },
      {
        y: pressHeight * 0.72,
        halfWidth: pressWidth * 0.49,
        backZ: -pressDepth * 0.47,
        sideZ: pressDepth * 0.08,
        frontZ: pressDepth * 0.47,
      },
    ],
    mapPressSection = (pressSection: any) => {
      const pressSectionPoints = [
        new THREE.Vector3(-pressSection.halfWidth, pressSection.y, pressSection.backZ),
        new THREE.Vector3(pressSection.halfWidth, pressSection.y, pressSection.backZ),
        new THREE.Vector3(pressSection.halfWidth, pressSection.y, pressSection.sideZ),
      ]
      for (let arcPointIndex = 1; arcPointIndex <= 18; arcPointIndex += 1) {
        const arcAngleRad = (arcPointIndex / 18) * Math.PI
        pressSectionPoints.push(
          new THREE.Vector3(
            Math.cos(arcAngleRad) * pressSection.halfWidth,
            pressSection.y,
            pressSection.sideZ + Math.sin(arcAngleRad) * (pressSection.frontZ - pressSection.sideZ),
          ),
        )
      }
      return pressSectionPoints
    },
    pressProfilePoints = pressProfileSections.map(mapPressSection),
    sectionPointCount = pressProfilePoints[0].length,
    flatMap = pressProfilePoints.flatMap((profileSection) =>
      profileSection.flatMap((profilePoint) => [profilePoint.x, profilePoint.y, profilePoint.z]),
    ),
    pressProfileIndices: any[] = []
  for (let profileRowIndex = 0; profileRowIndex < pressProfilePoints.length - 1; profileRowIndex += 1) {
    const rowStartIndex = profileRowIndex * sectionPointCount,
      nextRowStartIndex = (profileRowIndex + 1) * sectionPointCount
    for (let profileColumnIndex = 0; profileColumnIndex < sectionPointCount; profileColumnIndex += 1) {
      const nextColumnIndex = (profileColumnIndex + 1) % sectionPointCount,
        quadIndexA = rowStartIndex + profileColumnIndex,
        quadIndexB = rowStartIndex + nextColumnIndex,
        quadIndexC = nextRowStartIndex + profileColumnIndex,
        quadIndexD = nextRowStartIndex + nextColumnIndex
      pressProfileIndices.push(quadIndexA, quadIndexD, quadIndexB, quadIndexA, quadIndexC, quadIndexD)
    }
  }
  const capStartIndex = flatMap.length / 3
  flatMap.push(0, pressProfileSections[0].y, pressDepth * 0.08)
  const capEndIndex = flatMap.length / 3
  flatMap.push(0, pressProfileSections.at(-1)!.y, pressDepth * 0.08)
  const capEndOffset = (pressProfilePoints.length - 1) * sectionPointCount
  for (let capIndex = 0; capIndex < sectionPointCount; capIndex += 1) {
    const capNextIndex = (capIndex + 1) % sectionPointCount
    pressProfileIndices.push(capStartIndex, capIndex, capNextIndex)
    pressProfileIndices.push(capEndIndex, capEndOffset + capNextIndex, capEndOffset + capIndex)
  }
  const pressGeometry = new THREE.BufferGeometry()
  return (
    pressGeometry.setAttribute('position', new THREE.Float32BufferAttribute(flatMap, 3)),
    pressGeometry.setIndex(pressProfileIndices),
    pressGeometry.computeVertexNormals(),
    pressGeometry.computeBoundingSphere(),
    pressGeometry
  )
}

const canvasCacheByDocument = new WeakMap()
function getCanvasCache(contentDocument: any) {
  let cacheEntry = canvasCacheByDocument.get(contentDocument)
  return (
    cacheEntry ||
      ((cacheEntry = {
        weave: null as any,
        grilles: new Map(),
      }),
      canvasCacheByDocument.set(contentDocument, cacheEntry)),
    cacheEntry
  )
}
function createWeaveCanvas(weaveDocument: any) {
  const canvasCache = getCanvasCache(weaveDocument)
  if (canvasCache.weave) return canvasCache.weave
  const weaveCanvas = weaveDocument.createElement('canvas')
  weaveCanvas.width = 512
  weaveCanvas.height = 512
  const weavePainter = weaveCanvas.getContext('2d'),
    weavePixels = weavePainter.createImageData(512, 512)
  for (let sampleRowIndex = 0; sampleRowIndex < 512; sampleRowIndex++)
    for (let sampleColumnIndex = 0; sampleColumnIndex < 512; sampleColumnIndex++) {
      const sampleUAngle = (sampleColumnIndex / 512) * Math.PI * 2 * 64,
        sampleVAngle = (sampleRowIndex / 512) * Math.PI * 2 * 64,
        grayLevel = Math.round(
          128 + 55 * Math.sin(sampleUAngle) * Math.sin(sampleVAngle) + 20 * Math.cos(sampleUAngle * 2 + sampleVAngle),
        ),
        pixelOffset = (sampleRowIndex * 512 + sampleColumnIndex) * 4
      weavePixels.data[pixelOffset] = weavePixels.data[pixelOffset + 1] = weavePixels.data[pixelOffset + 2] = grayLevel
      weavePixels.data[pixelOffset + 3] = 255
    }
  return (weavePainter.putImageData(weavePixels, 0, 0), (canvasCache.weave = weaveCanvas), weaveCanvas)
}
function createGrilleCanvas(grilleDocument: any, backgroundColorHex: any, holeColorHex: any) {
  const documentCache = getCanvasCache(grilleDocument),
    grilleCacheKey = backgroundColorHex + '|' + holeColorHex
  if (documentCache.grilles.has(grilleCacheKey)) return documentCache.grilles.get(grilleCacheKey)
  const grilleCanvas = grilleDocument.createElement('canvas')
  grilleCanvas.width = 2048
  grilleCanvas.height = 1024
  const grillePainter = grilleCanvas.getContext('2d'),
    toHexColor = (colorCode: any) => '#' + colorCode.toString(16).padStart(6, '0')
  grillePainter.fillStyle = toHexColor(backgroundColorHex)
  grillePainter.fillRect(0, 0, 2048, 1024)
  grillePainter.fillStyle = toHexColor(holeColorHex)
  for (let holeRowIndex = 0; holeRowIndex < 48; holeRowIndex++)
    for (let holeColumnIndex = 0; holeColumnIndex < 128; holeColumnIndex++) {
      const holeRowRatio = 0.042 + holeRowIndex * 0.00345
      grillePainter.beginPath()
      grillePainter.ellipse(
        (holeColumnIndex + (holeRowIndex % 2) * 0.5) * 16,
        1024 * (1 - holeRowRatio / 0.227),
        2.2,
        2.5,
        0,
        0,
        Math.PI * 2,
      )
      grillePainter.fill()
    }
  return (
    documentCache.grilles.size >= 2 && documentCache.grilles.delete(documentCache.grilles.keys().next().value),
    documentCache.grilles.set(grilleCacheKey, grilleCanvas),
    grilleCanvas
  )
}
const textureCacheByDocument = new WeakMap<any, Map<string, { texture: any; users: number }>>()

function sharedTextureEntry(contentDocument: any, cacheKey: string, createTexture: () => any) {
  let documentTextureCache = textureCacheByDocument.get(contentDocument)
  if (!documentTextureCache) {
    documentTextureCache = new Map()
    textureCacheByDocument.set(contentDocument, documentTextureCache)
  }
  let textureCacheEntry = documentTextureCache.get(cacheKey)
  if (!textureCacheEntry) {
    textureCacheEntry = { texture: createTexture(), users: 0 }
    documentTextureCache.set(cacheKey, textureCacheEntry)
  }
  textureCacheEntry.users += 1
  return textureCacheEntry
}

function releaseSharedTexture(contentDocument: any, cacheKey: string) {
  const documentTextureCache = textureCacheByDocument.get(contentDocument)
  if (!documentTextureCache) return
  const textureCacheEntry = documentTextureCache.get(cacheKey)
  if (!textureCacheEntry) return
  textureCacheEntry.users -= 1
  if (textureCacheEntry.users > 0) return
  documentTextureCache.delete(cacheKey)
  textureCacheEntry.texture.dispose()
}

export function createSpeakerModel(
  three: any,
  dimensions: any,
  options: any,
  /**
   * 复核外壳剔除。上游默认开，本项目**默认关**，理由是实测的：
   * `reviewed-shell-data.ts` 的掩码是按上游几何的指纹人工复核的，本仓机型几何
   * 是期移植版，指纹对不上（fan / airer / camera / presence 实测命中 0 条），
   * 开着只会为每个模型多付一遍全量顶点+索引哈希（实测风扇 +8.5ms/个），一个三角形都剔不掉。
   * 重新按本仓几何复核掩码后，把这里的默认值改回 true 即可。
   */
  { pruneShell = false }: { pruneShell?: boolean } = {},
) {
  const isWarmWood = !!options.warmWood,
    speakerWeaveCanvas = createWeaveCanvas(document),
    speakerWeaveEntry = sharedTextureEntry(document, 'weave', () => {
      const weaveTexture = new three.CanvasTexture(speakerWeaveCanvas)
      return (
        (weaveTexture.wrapS = weaveTexture.wrapT = three.RepeatWrapping), weaveTexture.repeat.set(1, 1), weaveTexture
      )
    }),
    weaveTexture = speakerWeaveEntry.texture
  const createMaterial = (role: string, baseColor: any, roughness = 0.65, metalness = 0) =>
      createNativeDeviceMaterial(three, 'speaker', role, options, {
        color: baseColor,
        roughness: roughness,
        metalness: metalness,
      }),
    bodyMaterial = createMaterial('fabric', isWarmWood ? options.furnitureLight : options.appliance, 0.92)
  bodyMaterial.bumpMap = weaveTexture
  bodyMaterial.bumpScale = 0.00022
  const footRingMaterial = createMaterial('trim', isWarmWood ? options.wood : options.applianceDark, 0.52, 0.08),
    topPlateMaterial = createMaterial('top', isWarmWood ? options.appliance : options.applianceDark, 0.53, 0.05),
    darkMaterial = createMaterial('seam', options.applianceDark, 0.8),
    accentMaterial = createMaterial('icons', isWarmWood ? options.woodDark : options.applianceSoft, 0.5),
    speakerGroup = new three.Group()
  function addMesh(meshGeometry: any, meshMaterial: any, positionX = 0, positionY = 0, positionZ = 0) {
    const partMesh = new three.Mesh(meshGeometry, meshMaterial)
    return (
      partMesh.position.set(positionX, positionY, positionZ),
      (partMesh.castShadow = true),
      (partMesh.receiveShadow = false),
      speakerGroup.add(partMesh),
      partMesh
    )
  }
  function addLatheMesh(profilePoints: any, latheMaterial: any) {
    return addMesh(
      new three.LatheGeometry(
        profilePoints.map(([pointX, pointY]: any) => new three.Vector2(pointX, pointY)),
        96,
      ),
      latheMaterial,
    )
  }
  function addCylinder(radius: any, height: any, offsetY: any, cylinderMaterial: any) {
    return addMesh(new three.CylinderGeometry(radius, radius, height, 96), cylinderMaterial, 0, offsetY)
  }
  addCylinder(0.069, 0.006, 0.004, darkMaterial)
  addLatheMesh(
    [
      [0, 0.006],
      [0.069, 0.006],
      [0.076, 0.008],
      [0.081, 0.012],
      [0.083, 0.018],
      [0.083, 0.025],
      [0.081, 0.03],
      [0, 0.03],
    ],
    footRingMaterial,
  )
  addLatheMesh(
    [
      [0, 0.024],
      [0.077, 0.024],
      [0.081, 0.028],
      [0.0835, 0.036],
      [0.085, 0.05],
      [0.085, 0.182],
      [0.084, 0.202],
      [0.08, 0.215],
      [0.075, 0.224],
      [0.071, 0.227],
      [0.0698, 0.227],
      [0.0698, 0.223],
    ],
    bodyMaterial,
  )
  const speakerGrilleBackgroundColor =
      options.naturalWood === true ? 13878185 : isWarmWood ? options.furnitureLight : options.appliance,
    speakerGrilleHoleColor =
      options.naturalWood === true ? 11115911 : isWarmWood ? options.solidDoorFrame : options.applianceDark,
    speakerGrilleCacheKey = 'grille:' + speakerGrilleBackgroundColor + '|' + speakerGrilleHoleColor,
    speakerGrilleCanvas = createGrilleCanvas(document, speakerGrilleBackgroundColor, speakerGrilleHoleColor),
    speakerGrilleEntry = sharedTextureEntry(document, speakerGrilleCacheKey, () => {
      const grilleTexture = new three.CanvasTexture(speakerGrilleCanvas)
      return ((grilleTexture.colorSpace = three.SRGBColorSpace), grilleTexture)
    }),
    grilleTexture = speakerGrilleEntry.texture
  const topPlateMesh = speakerGroup.children[speakerGroup.children.length - 1],
    platePositionAttribute = topPlateMesh.geometry.attributes.position,
    plateUvAttribute = topPlateMesh.geometry.attributes.uv
  for (let uvIndex = 0; uvIndex < plateUvAttribute.count; uvIndex++)
    plateUvAttribute.setY(uvIndex, platePositionAttribute.getY(uvIndex) / 0.227)
  plateUvAttribute.needsUpdate = true
  bodyMaterial.map = grilleTexture
  bodyMaterial.color.setRGB(1, 1, 1)
  addCylinder(0.0715, 0.002, 0.2278, darkMaterial)
  function createRingGeometry(tubeRadius: any) {
    const ringGeometry = new three.TorusGeometry(0.0709, tubeRadius, 12, 160),
      ringPositionAttribute = ringGeometry.attributes.position,
      colorComponents: any[] = [],
      ringColor = new three.Color()
    for (let ringVertexIndex = 0; ringVertexIndex < ringPositionAttribute.count; ringVertexIndex++) {
      const hue =
        (Math.atan2(ringPositionAttribute.getY(ringVertexIndex), ringPositionAttribute.getX(ringVertexIndex)) /
          (Math.PI * 2) +
          1) %
        1
      ringColor.setHSL(hue, 0.95, 0.48)
      colorComponents.push(ringColor.r, ringColor.g, ringColor.b)
    }
    return (ringGeometry.setAttribute('color', new three.Float32BufferAttribute(colorComponents, 3)), ringGeometry)
  }
  const ringMaterial = new three.MeshBasicMaterial({
      color: 16777215,
      vertexColors: true,
      toneMapped: false,
    }),
    ringMesh = addMesh(createRingGeometry(0.0016), ringMaterial, 0, 0.232, 0)
  ringMesh.rotation.x = Math.PI / 2
  ringMesh.castShadow = false
  const haloRings = [0.0025, 0.004, 0.006].map((haloRadius, haloIndex) => {
    const haloMaterial = new three.MeshBasicMaterial({
        color: 16777215,
        vertexColors: true,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: three.AdditiveBlending,
        toneMapped: false,
      }),
      haloMesh = addMesh(createRingGeometry(haloRadius), haloMaterial, 0, 0.232, 0)
    return (
      (haloMesh.rotation.x = Math.PI / 2),
      (haloMesh.castShadow = false),
      (haloMesh.renderOrder = 2 + haloIndex),
      {
        mesh: haloMesh,
        material: haloMaterial,
        peak: [0.3, 0.14, 0.06][haloIndex],
      }
    )
  })
  addLatheMesh(
    [
      [0, 0.229],
      [0.066, 0.229],
      [0.069, 0.23],
      [0.069, 0.231],
      [0.0675, 0.232],
      [0, 0.232],
    ],
    topPlateMaterial,
  )
  const addTopBox = (boxWidth: any, boxDepth: any, boxX: any, boxZ: any) => {
    const detailMesh = addMesh(new three.BoxGeometry(boxWidth, 0.0006, boxDepth), accentMaterial, boxX, 0.2324, boxZ)
    return ((detailMesh.castShadow = false), detailMesh)
  }
  addTopBox(0.01, 0.0015, -0.034, 0)
  addTopBox(0.0015, 0.00425, -0.034, -0.002875)
  addTopBox(0.0015, 0.00425, -0.034, 0.002875)
  addTopBox(0.01, 0.0015, 0.034, 0)
  addTopBox(0.0017, 0.009, -0.0024, 0)
  addTopBox(0.0017, 0.009, 0.0024, 0)
  for (const screwX of [-0.029, 0.029])
    for (const screwZ of [-0.037, 0.037]) {
      const pinMesh = addCylinder(0.0011, 0.0005, 0.2324, darkMaterial)
      pinMesh.position.set(screwX, 0.2324, screwZ)
      pinMesh.castShadow = false
    }
  addMesh(new three.BoxGeometry(0.013, 0.004, 0.0018), darkMaterial, 0, 0.017, -0.083)
  addMesh(new three.BoxGeometry(0.009, 0.0013, 0.0019), accentMaterial, 0, 0.017, -0.084)
  ringMesh.userData.speakerRing = true
  ringMesh.visible = false
  for (const haloRing of haloRings) {
    haloRing.mesh.userData.speakerHalo = haloRing.peak
    haloRing.mesh.visible = false
  }
  /**
   * 共享纹理的生命周期挂在 geometry 上：`disposeObjectTree` 释放几何体时计数减一，
   * 归零才真正 `texture.dispose()`。多音箱共用一个模型时不会被第一个销毁带走。
   */
  speakerGroup.traverse((speakerMeshNode: any) => {
    const speakerGeometry = speakerMeshNode.geometry
    if (!speakerMeshNode.isMesh || !speakerGeometry || speakerGeometry.__speakerSharedTexture) return
    speakerGeometry.__speakerSharedTexture = true
    speakerMeshNode.userData.externalModelSharedTextures = true
    const releaseSpeakerTextures = () => {
      speakerGeometry.removeEventListener('dispose', releaseSpeakerTextures)
      releaseSharedTexture(document, 'weave')
      releaseSharedTexture(document, speakerGrilleCacheKey)
    }
    speakerGeometry.addEventListener('dispose', releaseSpeakerTextures)
  })
  return (
    speakerGroup.scale.set(dimensions.width / 0.17, dimensions.height / 0.2336, dimensions.depth / 0.17),
    // 先缩放再剔除：掩码是按「未缩放几何」复核出来的，指纹只读几何与节点矩阵，缩放不影响它。
    pruneShell && applyReviewedShells(three, speakerGroup, 'speaker'),
    speakerGroup
  )
}

/**
 * 电视模型构件：屏幕本体 / 发光层 / 贴图（`createTelevisionPoster`）与挂装比例的换算
 * （`computeTelevisionProportions`，桌面 / 移动 / 壁挂三档）。
 *
 * 从 studio-app.ts 单体切出（P4）。只读输入；三个外部状态按 deps 显式传入 ——
 * `isEmbeddedStage`（嵌入舞台开关）、`threeRenderer`（只读 `capabilities` 定贴图各向异性上限）、
 * `backgroundSettings`（warm-wood 主题下的玻璃材质替换）。
 */

/** 电视模型构件需要的外部状态（均为只读）。 */
interface StudioTelevisionDeps {
  isEmbeddedStage: boolean
  threeRenderer: any
  backgroundSettings: () => { warmWood?: boolean } & Record<string, any>
}

function createTelevisionPoster(deps: StudioTelevisionDeps) {
  const posterCanvas = document.createElement('canvas')
  posterCanvas.width = 960
  posterCanvas.height = 540
  const posterCanvasPainter = posterCanvas.getContext('2d')
  if (!posterCanvasPainter) return null
  drawTelevisionPoster(posterCanvas, posterCanvasPainter)
  const posterTexture = new THREE.CanvasTexture(posterCanvas)
  return (
    applyTextureQuality(posterTexture, deps.threeRenderer, THREE.SRGBColorSpace),
    (posterTexture.needsUpdate = true),
    posterTexture
  )
}

export function addTelevisionModel(
  deps: StudioTelevisionDeps,
  televisionParent: any,
  televisionScreenItem: any,
  televisionWidth: any,
  televisionDepth: any,
  televisionModelHeight: any,
) {
  const {
      centerY: centerY,
      screenWidth,
      screenHeight,
    } = computeTelevisionProportions(televisionScreenItem, televisionWidth, televisionModelHeight),
    screenThickness = 0.012,
    screenFrontDepth = Math.max(televisionDepth * 0.28, 0.05) * 0.5 + 0.006,
    screenBodyZ = screenFrontDepth - screenThickness * 0.5,
    screenFaceZ = screenBodyZ + screenThickness * 0.5
  if (deps.isEmbeddedStage || televisionScreenItem.screenEnabled === false) {
    const screenBodyMesh = box(
      televisionParent,
      [screenWidth, screenHeight, screenThickness],
      [0, centerY, screenBodyZ],
      527122,
      {
        roughness: 0.18,
      },
    )
    if (deps.backgroundSettings().warmWood) {
      const screenBodyMaterial = screenBodyMesh.material,
        screenGlassMaterial = createWarmTelevisionGlass(THREE)
      ;(screenBodyMesh as { material: unknown }).material = [
        screenBodyMaterial,
        screenBodyMaterial,
        screenBodyMaterial,
        screenBodyMaterial,
        screenGlassMaterial,
        screenBodyMaterial,
      ]
    }
    screenBodyMesh.userData.sceneStyle = deps.backgroundSettings().warmWood ? 'warm-wood' : 'default'
    screenBodyMesh.userData.televisionScreen = true
    deps.isEmbeddedStage && (screenBodyMesh.userData.environmentEffect = true)
    return
  }
  const screenGlowMesh = new THREE.Mesh(
    // 发光层贴在屏幕正前方：z 必须是「屏幕面 + 4 mm」，尺寸只比画面大 1%。
    // 把 z 算成「屏幕面 − 0.014」会让整块埋进机身里看不见；尺寸高出机身 1.6 cm 也会露边。
    new THREE.PlaneGeometry(screenWidth * 1.01, screenHeight * 1.01),
    new THREE.MeshBasicMaterial({
      color: 7253215,
      transparent: true,
      opacity: 0.09,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  )
  screenGlowMesh.userData.televisionGlow = true
  deps.isEmbeddedStage && (screenGlowMesh.userData.environmentEffect = true)
  screenGlowMesh.position.set(0, centerY, screenFaceZ + 0.004)
  screenGlowMesh.renderOrder = 8
  screenGlowMesh.castShadow = false
  screenGlowMesh.receiveShadow = false
  televisionParent.add(screenGlowMesh)
  const televisionPoster = createTelevisionPoster(deps),
    screenEdgeMaterial = new THREE.MeshBasicMaterial({
      color: 527122,
      toneMapped: false,
    }),
    screenBackMaterial = new THREE.MeshBasicMaterial({
      color: televisionPoster ? 16777215 : 1519946,
      map: televisionPoster,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    screenInsetMesh = new THREE.Mesh(new THREE.BoxGeometry(screenWidth, screenHeight, screenThickness), [
      screenEdgeMaterial,
      screenEdgeMaterial,
      screenEdgeMaterial,
      screenEdgeMaterial,
      screenBackMaterial,
      screenEdgeMaterial,
    ])
  screenInsetMesh.userData.sceneStyle = deps.backgroundSettings().warmWood ? 'warm-wood' : 'default'
  screenInsetMesh.userData.televisionScreen = true
  deps.isEmbeddedStage && (screenInsetMesh.userData.environmentEffect = true)
  screenInsetMesh.position.set(0, centerY, screenBodyZ)
  screenInsetMesh.renderOrder = 7
  screenInsetMesh.castShadow = false
  screenInsetMesh.receiveShadow = false
  televisionParent.add(screenInsetMesh)
}

/**
 * 电视面板 / 屏幕的比例换算（纯函数，无 three 依赖，便于契约测试）。
 *
 * 面板一律 **16:9 由宽度决定**：屏幕贴图（960×540 的宣传画、512×288 的运行时画布）都是
 * 16:9，面板一旦不是 16:9，画面就会被拉宽或压扁——「电视画面显示异常」大半来自这里。
 *
 * 原实现把两条约束写成了互相独立的两步：先 `min(width × 9/16, height × 8)` 求机身，
 * 再 `机身 × 4` 求屏幕。只要物件高偏矮、`height × 8` 这一支生效，屏幕就变成
 * 比 16:9 更宽的长条，贴图被横向拉伸。现在统一在等比轴上：先由宽度定屏幕，再按物件高度
 * 上限**等比**回收（`fitScale`），机身始终 = 屏幕高 / 4。
 *
 * 多了第四种安装方式 **四脚落地支架**（`floor-stand`）：它有自己的机身/中心比例，
 * 并且**没有外部 GLB**（`tvExternalModelType` 返回空 → 走参数化几何）。
 */
/** 只读 `tvMountStyle` 一档：给结构类型而非宽类型，安装方式打错字时编译期就能发现。 */
interface TelevisionMountItem {
  tvMountStyle?: string
  height?: number
  depth?: number
  elevation?: number
}

/** 安装方式：四脚落地支架。 */
export const TV_FLOOR_STAND = 'floor-stand'

/** 四种安装方式。 */
type TvMountStyle = 'standard' | 'tabletop' | 'mobile' | 'floor-stand'

/** 一档安装方式的比例参数；`floorSize` 只有「落地件」才有。 */
type TvMountRatio = {
  bodyRatio: number
  centerRatio: number
  floorSize?: { height: number; depth: number }
}

/** 四种安装方式的比例参数（机身占高比 / 屏幕中心占高比 / 落地最小尺寸）。 */
const TV_MOUNT_RATIOS: Readonly<Record<TvMountStyle, TvMountRatio>> = Object.freeze({
  standard: Object.freeze({ bodyRatio: 0.62, centerRatio: 0.62 }),
  tabletop: Object.freeze({ bodyRatio: 0.56, centerRatio: 0.67 }),
  mobile: Object.freeze({
    bodyRatio: 0.43,
    centerRatio: 0.76,
    floorSize: Object.freeze({ height: 1.55, depth: 0.55 }),
  }),
  [TV_FLOOR_STAND]: Object.freeze({
    bodyRatio: 0.6,
    centerRatio: 0.7,
    floorSize: Object.freeze({ height: 1.48, depth: 0.5 }),
  }),
})

/** 归一化安装方式：未知值一律按 `standard`（与「未知风格按默认渲染」的既有口径一致）。 */
function normalizeTvMountStyle(mountStyle: unknown): TvMountStyle {
  return typeof mountStyle === 'string' && Object.hasOwn(TV_MOUNT_RATIOS, mountStyle)
    ? (mountStyle as TvMountStyle)
    : 'standard'
}

/**
 * 外部模型类型：`standard` → `tv_standard`、`mobile` → `tv_mobile`。
 * 四脚落地支架没有外部模型，返回空串让调用方走参数化几何。
 */
export function tvExternalModelType(mountStyle: unknown): string {
  const normalized = normalizeTvMountStyle(mountStyle)
  return normalized === TV_FLOOR_STAND ? '' : 'tv_' + normalized
}

/**
 * 切换安装方式（就地改物件，与上游一致）。
 *
 * 两条规则：
 * 1. 从「有落地尺寸」的档切走时，若当前高/深正好等于该档的最小值，改写成目标档的
 *    `floorSize`（或调用方给的兜底尺寸）—— 否则会残留一个「既不是落地件也不是桌面件」的高度；
 * 2. 切到「有落地尺寸」的档时，高/深**向上取到**该档最小值，且 `elevation` 归零
 *    （落地支架本身就站地上，浮空会穿地）。
 */
export function setTvMountStyle(
  televisionItem: TelevisionMountItem,
  nextMountStyle: unknown,
  fallbackSize: { height: number; depth: number } = { height: 1.2, depth: 0.3 },
): TvMountStyle {
  const previousStyle = normalizeTvMountStyle(televisionItem.tvMountStyle),
    normalizedNext = normalizeTvMountStyle(nextMountStyle)
  televisionItem.tvMountStyle = normalizedNext
  if (previousStyle === normalizedNext) return normalizedNext
  const previousFloorSize = TV_MOUNT_RATIOS[previousStyle].floorSize,
    nextFloorSize = TV_MOUNT_RATIOS[normalizedNext].floorSize
  if (
    previousFloorSize &&
    Math.abs((televisionItem.height ?? 0) - previousFloorSize.height) < 0.001 &&
    Math.abs((televisionItem.depth ?? 0) - previousFloorSize.depth) < 0.001
  ) {
    const targetSize = nextFloorSize ?? fallbackSize
    televisionItem.height = targetSize.height
    televisionItem.depth = targetSize.depth
  }
  if (nextFloorSize) {
    televisionItem.height = Math.max(televisionItem.height ?? 0, nextFloorSize.height)
    televisionItem.depth = Math.max(televisionItem.depth ?? 0, nextFloorSize.depth)
    televisionItem.elevation = 0
  }
  return normalizedNext
}

/** 屏幕与机身的几何描述（`tvScreenLayout`，上游同名字段）。 */
type TvScreenLayout = {
  bodyHeight: number
  centerY: number
  panelDepth: number
  screenWidth: number
  screenHeight: number
  screenY: number
}

/**
 * 按安装方式算屏幕 / 机身几何。
 *
 * 四脚落地支架与其它三档的差别：屏幕占比更大（`0.94 / 0.9` 而不是 `0.965 / 0.94`）、
 * 面板更薄（`min(depth × 0.14, 0.06)`），因为落地支架没有壁挂背板。
 */
export function tvScreenLayout({
  tvMountStyle,
  width,
  height,
  depth,
}: {
  tvMountStyle?: string
  width: number
  height: number
  depth: number
}): TvScreenLayout {
  const mountStyle = normalizeTvMountStyle(tvMountStyle),
    ratios = TV_MOUNT_RATIOS[mountStyle],
    isFloorStand = mountStyle === TV_FLOOR_STAND,
    bodyHeight = height * ratios.bodyRatio,
    centerY = height * ratios.centerRatio
  return {
    bodyHeight,
    centerY,
    panelDepth: isFloorStand ? Math.min(depth * 0.14, 0.06) : Math.max(depth * 0.28, 0.05),
    screenWidth: width * (isFloorStand ? 0.94 : 0.965),
    screenHeight: bodyHeight * (isFloorStand ? 0.9 : 0.94),
    screenY: isFloorStand ? centerY + bodyHeight * 0.02 : centerY,
  }
}

/** 一条落地支腿：腿顶（贴机身）与脚（贴地）的平面坐标。 */
type TvFloorStandLeg = { topX: number; topZ: number; footX: number; footZ: number }

/**
 * 四脚落地支架的四条腿（前后各两条，X 左右、Z 前后）。
 *
 * 腿越粗越像落地支架，但太粗会压过屏幕边框，所以半径取四者的最小值封顶 0.012 m。
 * 前脚比后脚略外撇（0.47 vs 0.42 倍宽），是落地支架的常见形态。
 */
export function tvFloorStandLegs(
  standWidth: number,
  standHeight: number,
  standDepth: number,
): { radius: number; legs: TvFloorStandLeg[] } {
  const radius = Math.min(0.012, standWidth * 0.009, standHeight * 0.055, standDepth * 0.2),
    legs = [-1, 1].flatMap((side) => [
      {
        topX: side * standWidth * 0.36,
        topZ: standDepth * 0.2,
        footX: side * standWidth * 0.47,
        footZ: standDepth * 0.44,
      },
      {
        topX: side * standWidth * 0.36,
        topZ: -standDepth * 0.2,
        footX: side * standWidth * 0.42,
        footZ: -standDepth * 0.44,
      },
    ])
  return { radius, legs }
}

export function computeTelevisionProportions(
  televisionItem: TelevisionMountItem | null | undefined,
  televisionWidth: number,
  televisionHeight: number,
) {
  const mountStyle = televisionItem?.tvMountStyle,
    floorStandMount = mountStyle === TV_FLOOR_STAND,
    mobileMount = mountStyle === 'mobile',
    tabletopMount = mountStyle === 'tabletop'
  // 落地支架直接走 `tvScreenLayout`：它按机身占高比算，不能再用「宽度定屏幕」那条轴
  // （否则 1.48m 高的支架会被屏幕撑成一张矮扁的板）。
  if (floorStandMount) {
    const layout = tvScreenLayout({
      tvMountStyle: mountStyle,
      width: televisionWidth,
      height: televisionHeight,
      depth: 0,
    })
    return {
      screenWidth: layout.screenWidth,
      screenHeight: layout.screenHeight,
      bodyHeight: layout.bodyHeight,
      centerY: layout.centerY,
    }
  }
  const screenAspect = 9 / 16,
    // 机身最多占物件高的 98%，屏幕再按 0.94 收进机身内 —— 两条约束都落在等比轴上。
    maxScreenHeight = televisionHeight * 0.98 * 0.94,
    fitScale = Math.min(1, maxScreenHeight / (televisionWidth * 0.965 * screenAspect)),
    screenWidth = televisionWidth * 0.965 * fitScale,
    screenHeight = screenWidth * screenAspect
  return {
    screenWidth,
    screenHeight,
    // 屏幕四周留 3% 边框：机身 = 屏幕高 / 0.94。
    bodyHeight: screenHeight / 0.94,
    centerY: televisionHeight * (mobileMount ? 0.76 : tabletopMount ? 0.67 : 0.62),
  }
}

type ThreeObject3D = InstanceType<typeof THREE.Object3D>
type ThreeMesh = InstanceType<typeof THREE.Mesh>
type ThreeVector3 = InstanceType<typeof THREE.Vector3>

//: 车辆模型类型（导出常量）：充电几何、车辆动效都按这个集合判定。
const VEHICLE_MODEL_TYPES = Object.freeze(['smallcar', 'suv', 'scooter'])

export function isVehicleModelType(candidateType: unknown): boolean {
  return VEHICLE_MODEL_TYPES.includes(candidateType as string)
}

/**
 * 车型 → 开合件模型 id。
 *
 * 只有轿车与 SUV 有可开合的六件套；电瓶车没有，返回 `null` 表示「不挂」。
 * 开合件是**独立 GLB**（`car-openings` / `suv-openings`），不是车身的子网格。
 */
export function carOpeningsModelType(vehicleType: unknown): string | null {
  return vehicleType === 'smallcar' ? 'smallcar-openings' : vehicleType === 'suv' ? 'suv-openings' : null
}

/**
 * 把开合件的可动件挂到车身模型上（`car-openings` 挂载约定）。
 *
 * ## 为什么要挂成子节点
 *
 * 开合件只有「门 / 舱盖本身」，没有车身。运行时控制器按
 * `(environmentFloorId, environmentModelId)` 把「车身」与「可动件」配成一对；
 * 因此挂载时必须把**车身的身份**写到可动件上，否则控制器找不到它们。
 *
 * ## 为什么克隆而不是搬
 *
 * 开合件模板是**共享**的（同车型的所有实例都从它克隆）。直接把它下面的节点搬进
 * 这一台车，会让模板残缺、第二台车就没有门了。所以每个部件克隆一份再挂。
 *
 * ## 为什么只挑带 `vehicleOpening` 的
 *
 * 开合件里还有车身替代件（`body` / `roof`），接进来会和主车身重叠（z-fighting）。
 * 只认带 `vehicleOpening` 元数据的节点。
 *
 * @returns 实际挂上的可动件数量（0 表示没有可用部件）
 */
export function mountCarOpeningParts(carModel: any, openingsScene: any): number {
  if (!carModel?.add || !openingsScene) return 0
  const previousParts = carModel.userData?.hbCarOpeningParts
  if (Array.isArray(previousParts))
    for (const previousPart of previousParts) {
      previousPart?.parent === carModel && carModel.remove(previousPart)
      previousPart?.geometry?.dispose?.()
    }
  const attachedParts: any[] = []
  openingsScene.traverse?.((partNode: any) => {
    if (!partNode?.userData?.vehicleOpening) return
    const clonedPart = partNode.clone(true)
    // 枢轴就在节点原点上，位置与旋转必须原样保留（门才会绕铰链转）。
    clonedPart.userData.environmentModelType = carModel.userData?.environmentModelType
    clonedPart.userData.environmentFloorId = carModel.userData?.environmentFloorId
    clonedPart.userData.environmentModelId = carModel.userData?.environmentModelId
    carModel.add(clonedPart)
    attachedParts.push(clonedPart)
  })
  carModel.userData && (carModel.userData.hbCarOpeningParts = attachedParts)
  return attachedParts.length
}

export function prepareVehicleChargeGeometry(threeModule: any, rootObject: any) {
  rootObject.updateMatrixWorld(true)
  const bounds = new threeModule.Box3().setFromObject(rootObject),
    vehicleLength = bounds.max.z - bounds.min.z
  if (!(vehicleLength > 0.001)) throw new Error('Vehicle length is invalid')
  const centerZ = (bounds.max.z + bounds.min.z) / 2,
    vertex = new threeModule.Vector3()
  rootObject.traverse((mesh: any) => {
    if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return
    const geometry = mesh.geometry.clone(),
      positionAttribute = geometry.attributes.position,
      lengthValues = new Float32Array(positionAttribute.count)
    for (let vertexIndex = 0; vertexIndex < positionAttribute.count; vertexIndex++) {
      vertex.fromBufferAttribute(positionAttribute, vertexIndex).applyMatrix4(mesh.matrixWorld)
      lengthValues[vertexIndex] = ((vertex.z - centerZ) / vehicleLength) * 6
    }
    geometry.setAttribute('hbVehicleLength', new threeModule.BufferAttribute(lengthValues, 1))
    mesh.geometry = geometry
  })
}
/** 车漆收尾用到的场景风格开关。 */
type VehicleFinishOptions = {
  /** 暖木主题：车漆走米白高光，暗部发光也换成暖色。 */
  warmWood?: boolean
  /** 暗色车漆的替换色（暖木主题下生效），默认 0x4B5455。 */
  applianceDark?: number
  /** 座椅等家具件的替换色（暖木主题下生效），默认 0x655341。 */
  furnitureDark?: number
}

export function applyVehicleFinish(
  _model: any,
  material: any,
  sourceMaterial: any,
  options: VehicleFinishOptions = {},
) {
  /**
   * 车漆本体槽位。完整件导出名是 `scooter-body` / `body`，lite 旧名是 `gogoro_color`；
   * 只认裸 `"body"` 会让完整件（以及对齐命名后的 lite）走不到车漆分支，暖木主题下
   * 车身不会换成米白高光。这里按「尾段是 body」判定，两种命名都命中。
   */
  const isBodyColor = /(?:^|-)body$/.test(sourceMaterial.name || '') || sourceMaterial.name === 'gogoro_color',
    isDarkColor = sourceMaterial.color.r + sourceMaterial.color.g + sourceMaterial.color.b < 0.08,
    /**
     * 车辆玻璃槽位：GLB 里是一族 `glass` / `glass_01` / `glass_02` / `glass_back`
     * （SUV 四个全在，`glass_back` 是尾灯灯罩）。必须前缀匹配：只认恰好等于 `"glass"`
     * 会让其余三个玻璃件走不透明分支，而被认出的那个又被下面强制
     * `transparent = false`，整台车的玻璃全变实心。
     */
    isGlass = /^glass(?:_|$)/.test(sourceMaterial.name || ''),
    isEmissive = sourceMaterial.emissive?.getHex() !== 0
  if (
    (material.emissive.copy(sourceMaterial.emissive),
    (material.emissiveIntensity = sourceMaterial.emissiveIntensity),
    isBodyColor)
  ) {
    if ((material.color.copy(sourceMaterial.color), options.warmWood)) {
      const fillScale =
        0.68 +
        0.32 * (sourceMaterial.color.r * 0.2126 + sourceMaterial.color.g * 0.7152 + sourceMaterial.color.b * 0.0722)
      material.color.setRGB(0.94 * fillScale, 0.925 * fillScale, 0.89 * fillScale)
    }
    material.roughness = options.warmWood ? 0.38 : 0.5
  } else
    isDarkColor &&
      !isEmissive &&
      (material.color.setHex(options.warmWood ? (options.applianceDark ?? 4936789) : 2369836),
      (material.roughness = isGlass ? 0.32 : 0.65),
      // 暖木主题会给暗色件补一层自发光来抬暗部；玻璃吃这层光会变成磨砂奶白，跳过。
      options.warmWood && !isGlass && (material.emissive.copy(material.color), (material.emissiveIntensity = 0.11)))
  options.warmWood &&
    !isEmissive &&
    !isDarkColor &&
    !isGlass &&
    (material.emissive.copy(material.color), (material.emissiveIntensity = isBodyColor ? 0.08 : 0.065))
  sourceMaterial.name === 'scooter-seat' &&
    options.warmWood &&
    (material.color.setHex(options.furnitureDark ?? 6640449),
    material.emissive.copy(material.color),
    (material.emissiveIntensity = 0.065))
  /**
   * 玻璃：保留 GLB 的 `alphaMode: BLEND` 与 `baseColorFactor.a`（SUV 前挡 0.16、
   * 侧后窗 0.42），只把表面参数调成玻璃的观感。
   *
   * 之前这里把 `transparent` 强制关掉、`opacity` 拉满，是拿「不透明深色玻璃」当性能
   * 兜底；代价是玻璃彻底没了通透感，也和角色表里 `transparent: true` 的声明自相矛盾。
   * 透明件必须 `depthWrite = false`，否则会按绘制顺序挡住后面的物体（车身/座椅）。
   */
  isGlass &&
    ((material.transparent = sourceMaterial.transparent !== false),
    (material.opacity = material.transparent ? Math.max(0.06, Math.min(1, sourceMaterial.opacity ?? 0.42)) : 1),
    (material.depthWrite = !material.transparent),
    (material.roughness = 0.08),
    (material.metalness = 0.02),
    (material.side = sourceMaterial.side ?? material.side),
    (material.needsUpdate = true))
  material.userData.plan2SurfaceContact = false
  const originalOnBeforeCompile = material.onBeforeCompile,
    originalCacheKey = material.customProgramCacheKey()
  return (
    (material.onBeforeCompile = function (shader: any, renderer: any) {
      originalOnBeforeCompile.call(this, shader, renderer)
      isGlass &&
        ((shader.fragmentShader = '#define HB_CAR_GLASS_FINISH\n' + shader.fragmentShader),
        (shader.fragmentShader = shader.fragmentShader.replace(
          '#include <color_fragment>',
          '#include <color_fragment>\nfloat hbCarGlass = 1.0;',
        )))
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        '\n      ' +
          (isBodyColor && options.warmWood
            ? 'vec3 vehicleNormal = inverseTransformDirection(normal, viewMatrix);\n      float vehicleFill = .64 + .20 * max(vehicleNormal.y, 0.0)\n        + .12 * max(dot(vehicleNormal, normalize(vec3(-.4,.85,.32))), 0.0);\n      outgoingLight = mix(outgoingLight, diffuseColor.rgb * vehicleFill, .45);'
            : '') +
          '\n      ' +
          (isDarkColor && !isEmissive
            ? 'vec3 vehicleReflection = inverseTransformDirection(reflect(-normalize(vViewPosition), normal), viewMatrix);\n      float vehicleSky = smoothstep(-.15,.85,vehicleReflection.y);\n      float vehicleFresnel = pow(1.0 - abs(dot(normal,normalize(vViewPosition))),4.0);\n      outgoingLight += vec3(.68,.79,.94) * (.012 + .025 * vehicleSky + .035 * vehicleFresnel) * .85;'
            : '') +
          '\n      #include <opaque_fragment>',
      )
    }),
    (material.customProgramCacheKey = () =>
      originalCacheKey +
      '|vehicle-finish-v3:' +
      Number(isBodyColor) +
      ':' +
      Number(isDarkColor) +
      ':' +
      Number(isEmissive) +
      ':' +
      Number(isGlass) +
      ':' +
      +(sourceMaterial.name === 'scooter-seat') +
      ':' +
      +(options.warmWood === true)),
    material
  )
}

/**
 * SUV 顶棚玻璃（`prepareSuvRoofGlass`）。
 *
 * SUV 的 GLB 把顶棚做成车身的一部分（`suv-base`），于是从俯视角度看不到玻璃。
 * 这里把车身顶上朝上的三角面挑出来，单独生成一张 `suv-roof-glass` 网格：
 *
 * - 只取 `y > 1.5` 且法线 `y > 0.5` 的面（顶面，不含侧面/前挡）；
 * - 排除 `|x| < 0.11 && -1.53 < z < -1.23`（行李架/天线开孔，盖住会穿模）；
 * - 材质名容错 `suv-base` / `suv-glass`，找不到玻璃材质就跳过（不改车身）。
 *
 * 顶点先转到世界坐标挑面，再转回模板局部坐标系，避免 SUV 模板自身的
 * 位置/旋转把顶棚挪走。
 */
export function prepareSuvRoofGlass(threeModule: typeof THREE, rootObject: ThreeObject3D) {
  if (!threeModule || !rootObject?.traverse || !rootObject?.updateMatrixWorld) return null
  rootObject.updateMatrixWorld(true)
  const baseMeshes: ThreeMesh[] = [],
    glassCandidates: ThreeMesh[] = []
  rootObject.traverse((object3d: ThreeObject3D) => {
    const mesh = object3d as ThreeMesh
    if (!mesh.isMesh) return
    const meshMaterial = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material,
      materialName = String(meshMaterial?.name || ''),
      meshName = String(mesh.name || ''),
      identifier = `${meshName} ${materialName}`.toLowerCase()
    if (/suv-glass|(?:^|[\s_-])glass(?:$|[\s_-])/.test(identifier)) glassCandidates.push(mesh)
    if (/suv-base|suv-body|(?:^|[\s_-])body(?:$|[\s_-])/.test(identifier)) baseMeshes.push(mesh)
  })
  const glassSourceMesh = glassCandidates[0],
    glassSourceMaterial = Array.isArray(glassSourceMesh?.material)
      ? glassSourceMesh.material[0]
      : glassSourceMesh?.material
  if (!baseMeshes.length || !glassSourceMaterial) return null

  const worldVertex = new threeModule.Vector3(),
    worldNormal = new threeModule.Vector3(),
    normalMatrix = new threeModule.Matrix3(),
    inverseRootMatrix = new threeModule.Matrix4().copy(rootObject.matrixWorld).invert(),
    roofPositions: number[] = []
  const isExcludedRoofPoint = (x: number, z: number) => Math.abs(x) < 0.11 && z > -1.53 && z < -1.23
  for (const baseMesh of baseMeshes) {
    const geometry = baseMesh.geometry,
      positionAttribute = geometry?.attributes?.position,
      normalAttribute = geometry?.attributes?.normal
    if (!positionAttribute || !normalAttribute) continue
    normalMatrix.getNormalMatrix(baseMesh.matrixWorld)
    const indexAttribute = geometry.index,
      triangleCount = Math.floor((indexAttribute ? indexAttribute.count : positionAttribute.count) / 3)
    for (let triangleIndex = 0; triangleIndex < triangleCount; triangleIndex += 1) {
      const triangleVertices: ThreeVector3[] = [],
        triangleWorld: ThreeVector3[] = []
      let keepTriangle = true
      for (let cornerIndex = 0; cornerIndex < 3; cornerIndex += 1) {
        const vertexIndex = indexAttribute
          ? indexAttribute.getX(triangleIndex * 3 + cornerIndex)
          : triangleIndex * 3 + cornerIndex
        worldVertex.fromBufferAttribute(positionAttribute, vertexIndex).applyMatrix4(baseMesh.matrixWorld)
        worldNormal.fromBufferAttribute(normalAttribute, vertexIndex).applyMatrix3(normalMatrix).normalize()
        triangleWorld.push(worldVertex.clone())
        if (worldVertex.y <= 1.5 || worldNormal.y <= 0.5) keepTriangle = false
        triangleVertices.push(worldVertex.clone().applyMatrix4(inverseRootMatrix))
      }
      if (!keepTriangle) continue
      const centerWorld = new threeModule.Vector3(
        (triangleWorld[0].x + triangleWorld[1].x + triangleWorld[2].x) / 3,
        (triangleWorld[0].y + triangleWorld[1].y + triangleWorld[2].y) / 3,
        (triangleWorld[0].z + triangleWorld[1].z + triangleWorld[2].z) / 3,
      )
      if (isExcludedRoofPoint(centerWorld.x, centerWorld.z)) continue
      for (const roofVertex of triangleVertices) roofPositions.push(roofVertex.x, roofVertex.y, roofVertex.z)
    }
  }
  if (!roofPositions.length) return null
  const roofGeometry = new threeModule.BufferGeometry()
  roofGeometry.setAttribute('position', new threeModule.Float32BufferAttribute(roofPositions, 3))
  roofGeometry.computeVertexNormals()
  const roofMaterial = glassSourceMaterial.clone ? glassSourceMaterial.clone() : glassSourceMaterial,
    roofGlassMesh = new threeModule.Mesh(roofGeometry, roofMaterial)
  roofGlassMesh.name = 'suv-roof-glass'
  roofGlassMesh.material.name = 'suv-roof-glass'
  roofGlassMesh.material.transparent = true
  roofGlassMesh.material.opacity = Math.max(0.08, Math.min(0.5, roofGlassMesh.material.opacity ?? 0.28))
  roofGlassMesh.material.depthWrite = false
  roofGlassMesh.material.needsUpdate = true
  roofGlassMesh.renderOrder = (glassSourceMesh.renderOrder || 0) + 1
  roofGlassMesh.castShadow = false
  roofGlassMesh.receiveShadow = false
  rootObject.add(roofGlassMesh)
  return roofGlassMesh
}
