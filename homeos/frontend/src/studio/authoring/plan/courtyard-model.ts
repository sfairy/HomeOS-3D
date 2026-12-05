import { courtyardPalette } from './courtyard-palette'
import { decorateWarmFloor } from '../scene/studio-scene-style'
import { activeNaturalWoodLibrary } from '../materials/natural-wood/model-theme'
import { materialThemeController } from '../materials/material-theme'
import { courtyardThemeSlot } from '../materials/model-material-theme-roles'
import type { MaterialThemeSlotId } from '../materials/material-theme-slots'
import { hexToColor } from '../materials/material-theme-slots'
import {
  localPoints,
  pathPoints,
  samplePath,
  clippedLine,
  validLoop,
  validHole,
  surfaceRegions,
  hedgeSamples,
  courtyardSurfaceRise,
} from './courtyard-geometry'
/**
 * 庭院构件 → 自然木语的**地表种类**（`naturalCourtyardSurface` 的收敛版）。
 *
 * 上游按「节点类型 + 部位角色」逐条判（水 / 草 / 叶 / 土 / 麻 / 石 / 玻璃 / 木）。
 * 本项目的地面是按**颜色分组批量合并**的，手里只有「最终颜色 + 调色板」，所以这里
 * 用「颜色等于哪个调色键」反推角色，再叠加节点类型与样式判断 —— 结论一致，
 * 不会出现「草坪被当成石材」这类错配。
 */
/** 铺装样式 → 地表种类（没有登记的样式一律按石材）。 */
const SURFACE_BY_STYLE: Readonly<Record<string, 'grass' | 'wood'>> = Object.freeze({
  lawn: 'grass',
  deck: 'wood',
})

function courtyardNaturalSurface(
  courtyardNode: { type?: string; drawing?: { style?: string } },
  color: number,
  palette: Record<string, number>,
  options: Record<string, unknown>,
): 'grass' | 'stone' | 'wood' | 'water' {
  const byStyle = SURFACE_BY_STYLE[courtyardNode.drawing?.style ?? '']
  if (courtyardNode.type === 'courtyard-area') {
    // 地面自己那一格跟随铺装样式；其它格（边缘、台阶）只在草坪上保持草色。
    if (color === options.floor) return byStyle ?? 'stone'
    return byStyle === 'grass' ? 'grass' : 'stone'
  }
  if (color === palette.leaf) return 'grass'
  if (color === palette.water) return 'water'
  return color === palette.dark || courtyardNode.type === 'courtyard-path' ? 'stone' : 'wood'
}

/** 明暗（`factor` > 1 提亮、< 1 压暗），只作用于 RGB 通道。 */
function shadeCourtyardColor(color: number, factor: number): number {
  const channel = (shift: number) => Math.max(0, Math.min(255, Math.round(((color >>> shift) & 0xff) * factor)))
  return ((channel(16) << 16) | (channel(8) << 8) | channel(0)) >>> 0
}

/**
 * 材质主题的三个**室外槽**在程序化庭院构件上的落点。
 *
 * 为什么要在这里做：`courtyard-area` / `courtyard-path` / `courtyard-fence` / `courtyard-gate`
 * 不是 GLB 模型，而是按颜色分组合并出来的盒子几何 —— `modelMaterialThemeSlot` 与
 * `applyMaterialThemeToTree` 都碰不到它们，工作台里改「庭院草坪 / 铺装 / 防腐木」
 * 只会静默无效。这里在**建材质之前**把主题色并进调色板。
 *
 * 只覆盖「主面」一个键，再按明暗派生相邻键：整块刷成一个色会丢掉铺装缝 / 板缝的层次，
 * 而完全不动其它键又会让主题看起来「只改了一小块」。
 */
function applyCourtyardTheme(
  palette: Record<string, number>,
  courtyardNode: { type?: string },
  drawing: { style?: string },
): Record<string, number> {
  const controller = materialThemeController()
  const slotId: MaterialThemeSlotId | null =
    courtyardThemeSlot(String(courtyardNode.type || ''), drawing.style) ??
    (courtyardNode.type === 'courtyard-area' ? 'courtyardStone' : 'courtyardWood')
  if (!slotId || !controller.hasSlotOverride(slotId)) return palette

  const themeColor = hexToColor(controller.resolveSlot(slotId).color)
  if (themeColor === null) return palette

  const isLawn = drawing.style === 'lawn' || drawing.style === 'grass'
  const isWater = drawing.style === 'pond' || drawing.style === 'pool' || drawing.style === 'fountain'
  // 水体 / 植物的主面不是「铺装」，主题色只作为一层很淡的染色，避免把水染成石头色。
  if (isWater) return palette
  const primaryKey = isLawn ? 'leaf' : 'base'
  const themedPalette: Record<string, number> = { ...palette, [primaryKey]: themeColor }
  // 派生面：亮面提一档、暗面压一档，保留原来的「缝 / 边 / 阴影」层次。
  if (typeof palette.light === 'number') themedPalette.light = shadeCourtyardColor(themeColor, 1.16)
  if (typeof palette.dark === 'number') themedPalette.dark = shadeCourtyardColor(themeColor, 0.72)
  if (typeof palette.accent === 'number') themedPalette.accent = shadeCourtyardColor(themeColor, 1.08)
  return themedPalette
}

/** 本函数只用到的 three 构造器（结构化声明，避免为一次调用引入宽类型）。 */ type CourtyardThree = {
  MeshStandardMaterial: new (options: Record<string, unknown>) => Record<string, unknown>
  Color: new (value: number) => Record<string, unknown>
}

function courtyardGroundMaterial(
  three: CourtyardThree,
  context: {
    color: number
    isWarmFloor: boolean
    courtyardNode: { type?: string; drawing?: { style?: string } }
    palette: Record<string, number>
    options: Record<string, unknown>
    mergedGeometry: unknown
  },
) {
  const { color, isWarmFloor, courtyardNode, palette, options, mergedGeometry } = context
  const emissiveIntensity = isWarmFloor ? 0.025 : options.warmWood ? 0.045 : 0.025
  const library = activeNaturalWoodLibrary()
  if (!library) {
    const standardMaterial = new three.MeshStandardMaterial({
      color,
      roughness: isWarmFloor ? 0.96 : 0.92,
      metalness: 0,
      emissive: color,
      emissiveIntensity,
    })
    if (isWarmFloor) decorateWarmFloor(standardMaterial, options)
    return standardMaterial
  }
  // 自然木语：库材质没有自发光，按原口径补一点，免得庭院比屋内暗一档。
  const naturalMaterial = Object.assign(
    library.courtyardSurface(courtyardNaturalSurface(courtyardNode, color, palette, options), color),
    { emissive: new three.Color(color), emissiveIntensity },
  )
  library.prepareGeometry({ geometry: mergedGeometry, material: naturalMaterial })
  return naturalMaterial
}

export function createCourtyardDrawingModel(
  three: any,
  mergeGeometries: any,
  courtyardNode: any,
  options: any,
  surfaceExclusions: any[] = [],
) {
  const drawingGroup = new three.Group(),
    drawing = courtyardNode.drawing,
    paletteVariant = options.warmWood ? 'warm' : 'default',
    paletteKey =
      courtyardNode.type === 'courtyard-area'
        ? 'garden-' + drawing.style
        : courtyardNode.type === 'courtyard-path'
          ? 'garden-stepping'
          : drawing.style === 'hedge'
            ? 'garden-hedge'
            : ['wall', 'brick'].includes(drawing.style)
              ? 'garden-low-wall'
              : drawing.style === 'metal'
                ? 'garden-gate'
                : 'garden-fence',
    palette = courtyardPalette(paletteKey, paletteVariant),
    /** 材质主题的三个室外槽在**程序化**庭院构件上的落点（见下方 `applyCourtyardTheme`）。 */
    themedPalette = applyCourtyardTheme(palette, courtyardNode, drawing),
    /**
     * 主题化后的「地表颜色」。
     *
     * `isWarmFloor` 与 `courtyardNaturalSurface` 都靠「颜色 === 地面色」做判定；
     * 主题改色后仍拿原调色板的 `options.floor` 去比会永远不相等，
     * 木地板着色器与「草 / 石 / 木 / 水」的识别就一起失效。
     */
    courtyardSurfaceColor =
      drawing.style === 'lawn'
        ? themedPalette.leaf
        : drawing.style === 'deck'
          ? themedPalette.base
          : themedPalette.light,
    themedOptions = { ...options, floor: courtyardSurfaceColor },
    geometriesByColor = new Map()
  function addGeometryByColor(geometry: any, colorKey: any) {
    geometriesByColor.has(colorKey) || geometriesByColor.set(colorKey, []),
      geometriesByColor.get(colorKey).push(geometry.index ? geometry.toNonIndexed() : geometry),
      geometry.index && geometry.dispose()
  }
  function addBox(
    centerX: any,
    centerY: any,
    centerZ: any,
    width: any,
    height: any,
    depth: any,
    boxColor: any,
    yawRad = 0,
  ) {
    if (width <= 0 || height <= 0 || depth <= 0) return
    const boxGeometry = new three.BoxGeometry(width, height, depth)
    boxGeometry.rotateY(-yawRad),
      boxGeometry.translate(centerX, centerY, centerZ),
      addGeometryByColor(boxGeometry, boxColor)
  }
  function addBeam(beamStartPoint: any, beamEndPoint: any, beamCenterY: any, beamThickness: any, beamColor: any) {
    const beamLength = Math.hypot(beamEndPoint.x - beamStartPoint.x, beamEndPoint.y - beamStartPoint.y)
    addBox(
      (beamStartPoint.x + beamEndPoint.x) / 2,
      beamCenterY,
      (beamStartPoint.y + beamEndPoint.y) / 2,
      beamLength,
      beamThickness,
      beamThickness,
      beamColor,
      Math.atan2(beamEndPoint.y - beamStartPoint.y, beamEndPoint.x - beamStartPoint.x),
    )
  }
  function createShape(shapeOutlinePoints: any, shapeHoleLoops: any[] = []) {
    const shape = new three.Shape(
      shapeOutlinePoints.map((shapeOutlinePoint: any) => new three.Vector2(shapeOutlinePoint.x, -shapeOutlinePoint.y)),
    )
    for (const holeLoop of shapeHoleLoops)
      shape.holes.push(
        new three.Path(holeLoop.map((holeLoopPoint: any) => new three.Vector2(holeLoopPoint.x, -holeLoopPoint.y))),
      )
    return shape
  }
  function addExtrusion(
    extrudeOutlinePoints: any,
    extrudeHoleLoops: any,
    extrudeDepth: any,
    extrudeColor: any,
    extrudeYOffset = 0,
  ) {
    const extrudeGeometry = new three.ExtrudeGeometry(createShape(extrudeOutlinePoints, extrudeHoleLoops), {
      depth: extrudeDepth,
      bevelEnabled: false,
      steps: 1,
      curveSegments: 1,
    })
    extrudeGeometry.rotateX(-Math.PI / 2),
      extrudeGeometry.translate(0, extrudeYOffset, 0),
      addGeometryByColor(extrudeGeometry, extrudeColor)
  }
  if (courtyardNode.type === 'courtyard-area') {
    const areaOutlinePoints = localPoints(courtyardNode)
    if (!validLoop(areaOutlinePoints)) return drawingGroup
    const validHoleLoops: any[] = []
    for (const holeOutlinePoints of drawing.holes.map((hole: any) => localPoints(courtyardNode, hole)))
      validHole(holeOutlinePoints, areaOutlinePoints, validHoleLoops) && validHoleLoops.push(holeOutlinePoints)
    const surfaceColor = courtyardSurfaceColor,
      regions = surfaceRegions(courtyardNode, surfaceExclusions),
      surfaceTopY = -0.006 + courtyardSurfaceRise(courtyardNode)
    for (const region of regions) {
      const regionGeometry = new three.ShapeGeometry(createShape(region.outline, region.holes))
      regionGeometry.rotateX(-Math.PI / 2),
        regionGeometry.translate(0, surfaceTopY, 0),
        addGeometryByColor(regionGeometry, surfaceColor)
      const extrusionDepth = Math.max(0, Number(courtyardNode.elevation) || 0) + courtyardSurfaceRise(courtyardNode)
      if (extrusionDepth > 0) {
        const regionExtrudeGeometry = new three.ExtrudeGeometry(createShape(region.outline, region.holes), {
            depth: extrusionDepth,
            bevelEnabled: false,
            steps: 1,
          }),
          sideGroup = regionExtrudeGeometry.groups.find((extrusionGroup: any) => extrusionGroup.materialIndex === 1)
        if (sideGroup) {
          const positionAttribute = regionExtrudeGeometry.getAttribute('position'),
            sideGeometry = new three.BufferGeometry()
          sideGeometry.setAttribute(
            'position',
            new three.Float32BufferAttribute(
              positionAttribute.array.slice(sideGroup.start * 3, (sideGroup.start + sideGroup.count) * 3),
              3,
            ),
          ),
            sideGeometry.computeVertexNormals(),
            sideGeometry.rotateX(-Math.PI / 2),
            sideGeometry.translate(0, surfaceTopY - extrusionDepth, 0),
            addGeometryByColor(sideGeometry, options.floor ?? themedPalette.light)
        }
        regionExtrudeGeometry.dispose()
      }
    }
    if (drawing.style !== 'lawn') {
      const patternAngleRad = (drawing.angle * Math.PI) / 180,
        patternCos = Math.cos(patternAngleRad),
        patternSin = Math.sin(patternAngleRad),
        diagonalLength = Math.hypot(courtyardNode.width, courtyardNode.depth),
        lineVertices: any = [],
        rotatePatternPoint = (patternPoint: any) => ({
          x: patternPoint.x * patternCos - patternPoint.y * patternSin,
          y: patternPoint.x * patternSin + patternPoint.y * patternCos,
        }),
        traceClippedSegment = (clipStartPoint: any, clipEndPoint: any) => {
          for (const [segmentStart, segmentEnd] of regions.flatMap((clipRegion: any) =>
            clippedLine(rotatePatternPoint(clipStartPoint), rotatePatternPoint(clipEndPoint), [
              clipRegion.outline,
              ...clipRegion.holes,
            ]),
          ))
            lineVertices.push(
              segmentStart.x,
              surfaceTopY + 0.002,
              segmentStart.y,
              segmentEnd.x,
              surfaceTopY + 0.002,
              segmentEnd.y,
            )
        },
        patternWidth = Math.max(drawing.patternWidth, diagonalLength / 180),
        patternLength = Math.max(drawing.patternLength, diagonalLength / 100)
      for (
        let rowIndex = Math.ceil(-diagonalLength / patternWidth);
        rowIndex <= diagonalLength / patternWidth;
        rowIndex++
      ) {
        const rowOffset = rowIndex * patternWidth
        if (
          (traceClippedSegment(
            {
              x: -diagonalLength,
              y: rowOffset,
            },
            {
              x: diagonalLength,
              y: rowOffset,
            },
          ),
          drawing.style === 'paving')
        ) {
          for (
            let columnOffset = -diagonalLength + ((rowIndex % 2) * patternLength) / 2;
            columnOffset <= diagonalLength;
            columnOffset += patternLength
          )
            traceClippedSegment(
              {
                x: columnOffset,
                y: rowOffset,
              },
              {
                x: columnOffset,
                y: rowOffset + patternWidth,
              },
            )
        }
      }
      const lineGeometry = new three.BufferGeometry()
      lineGeometry.setAttribute('position', new three.Float32BufferAttribute(lineVertices, 3))
      const lineSegments = new three.LineSegments(
        lineGeometry,
        new three.LineBasicMaterial({
          color: drawing.style === 'deck' ? themedPalette.dark : themedPalette.base,
        }),
      )
      drawingGroup.add(lineSegments)
    }
  } else {
    if (courtyardNode.type === 'courtyard-path') {
      const pathSamples = samplePath(pathPoints(courtyardNode), Math.max(drawing.spacing, drawing.stoneDepth + 0.05))
      for (const pathSample of pathSamples) {
        let stoneOutline
        drawing.style === 'square'
          ? (stoneOutline = [
              [-0.5, -0.5],
              [0.5, -0.5],
              [0.5, 0.5],
              [-0.5, 0.5],
            ])
          : (stoneOutline = Array.from(
              {
                length: drawing.style === 'round' ? 12 : 7,
              },
              (_unusedValue, stoneIndex) => {
                const stoneAngleRad = (stoneIndex * Math.PI * 2) / (drawing.style === 'round' ? 12 : 7),
                  radiusFactor = drawing.style === 'round' ? 1 : [1, 0.88, 1, 0.9, 0.94, 1, 0.85][stoneIndex]
                return [Math.cos(stoneAngleRad) * 0.5 * radiusFactor, Math.sin(stoneAngleRad) * 0.5 * radiusFactor]
              },
            ))
        const stoneRotationRad = pathSample.angle - Math.PI / 2,
          stoneCos = Math.cos(stoneRotationRad),
          stoneSin = Math.sin(stoneRotationRad)
        addExtrusion(
          stoneOutline.map(([outlineX, outlineY]) => ({
            x: pathSample.x + outlineX * drawing.stoneWidth * stoneCos - outlineY * drawing.stoneDepth * stoneSin,
            y: pathSample.y + outlineX * drawing.stoneWidth * stoneSin + outlineY * drawing.stoneDepth * stoneCos,
          })),
          [],
          courtyardNode.height,
          themedPalette.light,
        )
      }
    } else {
      if (drawing.style === 'hedge')
        for (const hedgeSample of hedgeSamples(courtyardNode, drawing.openings || [])) {
          const hedgeSphereGeometry = new three.SphereGeometry(1, 8, 6)
          hedgeSphereGeometry.scale(drawing.thickness * 1.5, courtyardNode.height / 2, drawing.thickness * 1.5),
            hedgeSphereGeometry.translate(hedgeSample.x, courtyardNode.height / 2, hedgeSample.y),
            addGeometryByColor(hedgeSphereGeometry, themedPalette.leaf)
        }
      else {
        let addPost = function (postPoint: any) {
          const pointKey = postPoint.x.toFixed(4) + ':' + postPoint.y.toFixed(4)
          seenPointKeysSet.has(pointKey) ||
            postCount++ > 3000 ||
            (seenPointKeysSet.add(pointKey),
            addBox(
              postPoint.x,
              (slatBottomY + wallHeight) / 2,
              postPoint.y,
              wallThickness,
              wallHeight - slatBottomY,
              wallThickness,
              railColor,
            ),
            addBox(
              postPoint.x,
              wallHeight + 0.015,
              postPoint.y,
              wallThickness * 1.18,
              0.03,
              wallThickness * 1.18,
              railColor,
            ))
        }
        const outlinePathPoints = pathPoints(courtyardNode),
          wallHeight = courtyardNode.height,
          wallThickness = drawing.thickness,
          isWallStyle = ['wall', 'brick', 'slatwall'].includes(drawing.style),
          isMetalStyle = drawing.style === 'metal',
          railColor = isMetalStyle ? themedPalette.dark : themedPalette.base,
          capHeight = drawing.style === 'slatwall' ? Math.min(0.05, wallHeight * 0.08) : 0.05,
          slatBottomY = drawing.style === 'slatwall' ? wallHeight * 0.4 + capHeight : 0,
          seenPointKeysSet = new Set()
        let distanceAlong = 0,
          postCount = 0
        const openings = [
          ...(drawing.openings || []),
          ...(drawing.gateWidth > 0
            ? [
                {
                  offset: drawing.gateOffset,
                  width: drawing.gateWidth,
                },
              ]
            : []),
        ]
        for (let segmentIndex = 1; segmentIndex < outlinePathPoints.length; segmentIndex++) {
          const segmentStartPoint = outlinePathPoints[segmentIndex - 1],
            segmentEndPoint = outlinePathPoints[segmentIndex],
            segmentLength = Math.hypot(segmentEndPoint.x - segmentStartPoint.x, segmentEndPoint.y - segmentStartPoint.y)
          if (segmentLength < 0.001) continue
          const directionX = (segmentEndPoint.x - segmentStartPoint.x) / segmentLength,
            directionY = (segmentEndPoint.y - segmentStartPoint.y) / segmentLength,
            pointAtDistance = (distance: any) => ({
              x: segmentStartPoint.x + directionX * distance,
              y: segmentStartPoint.y + directionY * distance,
            }),
            cutDistances = [0, segmentLength]
          for (const opening of openings)
            for (const openingEdge of [opening.offset, opening.offset + opening.width])
              openingEdge > distanceAlong &&
                openingEdge < distanceAlong + segmentLength &&
                cutDistances.push(openingEdge - distanceAlong)
          cutDistances.sort((leftDistance, rightDistance) => leftDistance - rightDistance)
          for (let cutIndex = 1; cutIndex < cutDistances.length; cutIndex++) {
            const cutStart = cutDistances[cutIndex - 1],
              cutEnd = cutDistances[cutIndex],
              cutMidpoint = distanceAlong + (cutStart + cutEnd) / 2
            if (
              openings.some(
                (checkedOpening) =>
                  cutMidpoint > checkedOpening.offset && cutMidpoint < checkedOpening.offset + checkedOpening.width,
              )
            )
              continue
            const isAlignedToOpeningEnd = openings.some(
                (endMatchOpening) =>
                  Math.abs(distanceAlong + cutStart - endMatchOpening.offset - endMatchOpening.width) < 0.000001,
              ),
              isAlignedToOpeningStart = openings.some(
                (startMatchOpening) => Math.abs(distanceAlong + cutEnd - startMatchOpening.offset) < 0.000001,
              ),
              panelStart = cutStart + (isAlignedToOpeningEnd ? 0.002 : 0),
              panelEnd = cutEnd - (isAlignedToOpeningStart ? 0.002 : 0)
            if (panelEnd - panelStart < 0.001) continue
            const panelStartPoint = pointAtDistance(panelStart),
              panelEndPoint = pointAtDistance(panelEnd),
              panelLength = panelEnd - panelStart,
              panelAngleRad = Math.atan2(directionY, directionX)
            if (isWallStyle) {
              const slatHeight = drawing.style === 'slatwall' ? wallHeight * 0.4 : wallHeight
              if (
                (addBox(
                  (panelStartPoint.x + panelEndPoint.x) / 2,
                  slatHeight / 2,
                  (panelStartPoint.y + panelEndPoint.y) / 2,
                  panelLength,
                  slatHeight,
                  wallThickness,
                  themedPalette.light,
                  panelAngleRad,
                ),
                addBox(
                  (panelStartPoint.x + panelEndPoint.x) / 2,
                  slatHeight + capHeight / 2,
                  (panelStartPoint.y + panelEndPoint.y) / 2,
                  panelLength,
                  capHeight,
                  wallThickness * 1.15,
                  themedPalette.base,
                  panelAngleRad,
                ),
                drawing.style === 'brick')
              )
                for (let brickRowIndex = 0; brickRowIndex < Math.min(25, wallHeight / 0.2); brickRowIndex++) {
                  const brickRowPoint = pointAtDistance((panelStart + panelEnd) / 2)
                  brickRowIndex &&
                    addBox(
                      brickRowPoint.x,
                      brickRowIndex * 0.2,
                      brickRowPoint.y,
                      panelLength,
                      0.012,
                      wallThickness * 1.02,
                      themedPalette.base,
                      panelAngleRad,
                    )
                  for (
                    let brickOffset = 0.4 + (brickRowIndex % 2) * 0.25;
                    brickOffset < panelLength;
                    brickOffset += 0.5
                  ) {
                    const brickPoint = pointAtDistance(panelStart + brickOffset)
                    addBox(
                      brickPoint.x,
                      brickRowIndex * 0.2 + 0.1,
                      brickPoint.y,
                      0.012,
                      Math.min(0.19, wallHeight - brickRowIndex * 0.2),
                      wallThickness * 1.02,
                      themedPalette.base,
                      panelAngleRad,
                    )
                  }
                }
              if (drawing.style !== 'slatwall') continue
            }
            const slatCount = Math.min(150, Math.max(1, Math.ceil(panelLength / drawing.spacing))),
              cornerInset = ((wallThickness * 1.18) / 2) * (Math.abs(directionX) + Math.abs(directionY)),
              insetStart = panelStart + (isAlignedToOpeningEnd ? cornerInset : 0),
              insetEnd = panelEnd - (isAlignedToOpeningStart ? cornerInset : 0)
            if (insetEnd >= insetStart) {
              for (let slatIndex = 0; slatIndex <= slatCount; slatIndex++)
                addPost(pointAtDistance(insetStart + ((insetEnd - insetStart) * slatIndex) / slatCount))
            }
            if (drawing.style === 'horizontal') {
              for (let railIndex = 1; railIndex <= 4; railIndex++)
                addBeam(
                  panelStartPoint,
                  panelEndPoint,
                  (wallHeight * railIndex) / 5,
                  Math.min(0.12, wallThickness * 0.75),
                  railColor,
                )
            } else {
              if (drawing.style === 'lattice') {
                for (const latticeRailY of [0.1, wallHeight - 0.1])
                  addBeam(panelStartPoint, panelEndPoint, latticeRailY, 0.06, railColor)
                for (let latticeIndex = 0; latticeIndex < slatCount; latticeIndex++) {
                  const cellStart =
                      panelStart +
                      (panelLength * latticeIndex) / slatCount +
                      (latticeIndex === 0 && isAlignedToOpeningEnd ? 0.045 : 0),
                    cellEnd =
                      panelStart +
                      (panelLength * (latticeIndex + 1)) / slatCount -
                      (latticeIndex === slatCount - 1 && isAlignedToOpeningStart ? 0.045 : 0)
                  if (!(cellEnd <= cellStart))
                    for (const isTopRail of [false, true]) {
                      const cellStartPoint = pointAtDistance(cellStart),
                        cellEndPoint = pointAtDistance(cellEnd),
                        cellStartVector = new three.Vector3(
                          cellStartPoint.x,
                          isTopRail ? wallHeight - 0.12 : 0.12,
                          cellStartPoint.y,
                        ),
                        cellEndVector = new three.Vector3(
                          cellEndPoint.x,
                          isTopRail ? 0.12 : wallHeight - 0.12,
                          cellEndPoint.y,
                        ),
                        barDirection = cellEndVector.clone().sub(cellStartVector),
                        barGeometry = new three.BoxGeometry(0.045, barDirection.length(), 0.045)
                      barGeometry.applyQuaternion(
                        new three.Quaternion().setFromUnitVectors(new three.Vector3(0, 1, 0), barDirection.normalize()),
                      ),
                        barGeometry.translate(...cellStartVector.add(cellEndVector).multiplyScalar(0.5).toArray()),
                        addGeometryByColor(barGeometry, railColor)
                    }
                }
              } else {
                const railingBottomY = drawing.style === 'slatwall' ? Math.max(slatBottomY, wallHeight * 0.44) : 0.12,
                  railThickness = Math.min(0.055, (wallHeight - railingBottomY) / 4),
                  railOffset = Math.min(0.12, (wallHeight - railingBottomY) / 4)
                for (const railHeight of [railingBottomY + railOffset, wallHeight - railOffset])
                  addBeam(panelStartPoint, panelEndPoint, railHeight, railThickness, railColor)
                const spindleCount = Math.min(220, Math.max(1, Math.ceil(panelLength / (isMetalStyle ? 0.13 : 0.18))))
                for (let spindleIndex = 1; spindleIndex < spindleCount; spindleIndex++) {
                  const spindleDistance = panelStart + (panelLength * spindleIndex) / spindleCount,
                    spindleThickness = (isMetalStyle ? 0.025 : 0.075) / 2
                  if (
                    (isAlignedToOpeningEnd && spindleDistance - spindleThickness < panelStart) ||
                    (isAlignedToOpeningStart && spindleDistance + spindleThickness > panelEnd)
                  )
                    continue
                  const spindlePoint = pointAtDistance(spindleDistance)
                  addBox(
                    spindlePoint.x,
                    (railingBottomY + wallHeight) / 2,
                    spindlePoint.y,
                    spindleThickness * 2,
                    wallHeight - railingBottomY,
                    isMetalStyle ? 0.025 : 0.05,
                    railColor,
                    panelAngleRad,
                  )
                }
              }
            }
          }
          distanceAlong += segmentLength
        }
      }
    }
  }
  for (const [color, colorGeometries] of geometriesByColor) {
    if (!colorGeometries.length) continue
    const mergedGeometry = mergeGeometries(colorGeometries, false)
    if ((colorGeometries.forEach((disposedGeometry: any) => disposedGeometry.dispose()), !mergedGeometry)) continue
    const isWarmFloor = courtyardNode.type === 'courtyard-area' && color === themedOptions.floor,
      meshMaterial = courtyardGroundMaterial(three as CourtyardThree, {
        color,
        isWarmFloor,
        courtyardNode,
        // 必须传**主题化后**的调色板：`courtyardNaturalSurface` 靠「颜色等于哪个调色键」
        // 反推地表种类（草 / 石 / 木 / 水），传原表会让主题色一个都对不上。
        palette: themedPalette,
        options: themedOptions,
        mergedGeometry,
      })
    const mesh = new three.Mesh(mergedGeometry, meshMaterial)
    ;(mesh.castShadow = true),
      (mesh.receiveShadow = true),
      (courtyardNode.type === 'courtyard-area' || courtyardNode.type === 'courtyard-path') &&
        (mesh.userData.regionReceiverKind = 'floor'),
      drawingGroup.add(mesh)
  }
  return (
    (drawingGroup.userData.courtyardSurface = ['courtyard-area', 'courtyard-path'].includes(courtyardNode.type)),
    (drawingGroup.userData.squareEdges = true),
    drawingGroup
  )
}
