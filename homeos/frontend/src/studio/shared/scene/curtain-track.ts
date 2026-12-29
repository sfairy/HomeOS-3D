/** 帘轨 / 帘布的可配置字段。 */
type CurtainTrackOptions = {
  /** 帘种：「roller」走卷帘分支，其余按帘轨处理。 */
  curtainForm?: string
  /** 帘轨形状：straight / l / u（卷帘恒为 straight）。 */
  curtainTrack?: string
  curtainArcBulge?: number | string
  /** L 形轨的拐角方向：left / right。 */
  curtainCorner?: string
  /** L/U 型轨道各段弯曲量（米）：left / main / right，正数向外、负数向内。 */
  curtainBends?: Record<string, number>
  /** 帘布展开方向：left / right / split。 */
  curtainPosition?: string
  /** 帘布材质：cloth / sheer。 */
  curtainFabric?: string
  curtainLeftLength?: number | string
  curtainRightLength?: number | string
  /** 帘布合拢程度（百分数）。 */
  curtainMeet?: number | string
  /** 预览展开程度（百分数 0-100）。 */
  curtainPreview?: number | string
  /** 帘宽（米）：width 优先于 curtainWidth。 */
  width?: number | string
  curtainWidth?: number | string
  /** 帘高（米）。 */
  height?: number | string
  /** 直轨深度（米），只影响占地深度。 */
  depth?: number | string
}

/** 帘布 / 帘杆的颜色覆盖，由材质库按主题传入； */
type CurtainColorOverrides = {
  /** 直接替换帘布材质； */
  material?: any
  /** 帘布底色。 */
  light?: number
  /** 帘杆 / 卷帘管底色。 */
  dark?: number
}

import { isArcWall, projectWallArc, wallArcMetrics } from './arc'

const clampOptionalNumber = (rawValue: any, fallback: any, minimum: any, maximum: any) => {
  const parsedValue = rawValue == null || rawValue === '' ? NaN : Number(rawValue)
  return Number.isFinite(parsedValue) ? Math.max(minimum, Math.min(maximum, parsedValue)) : fallback
}

/** L/U 型窗帘的三个分段边（主边与两侧返边）及其归一化弯曲量。 */
export function curtainEdges(options: CurtainTrackOptions = {}) {
  const isUShape = options.curtainTrack === 'u'
  if ((!isUShape && options.curtainTrack !== 'l') || options.curtainForm === 'roller') return []
  const dimension = (rawValue: any, fallback: number, maximum: number) =>
      clampOptionalNumber(rawValue, fallback, 0.2, maximum),
    width = dimension(options.width ?? options.curtainWidth, 1.8, 8),
    leftLength = isUShape || options.curtainCorner === 'left' ? dimension(options.curtainLeftLength, 1.2, 7.8) : 0,
    rightLength = isUShape || options.curtainCorner !== 'left' ? dimension(options.curtainRightLength, 1.2, 7.8) : 0,
    baseZ = -Math.max(leftLength, rightLength) / 2,
    shortest = Math.min(width, leftLength || Infinity, rightLength || Infinity),
    inwardLimit = Math.min(0.2, 0.04 + 0.75 * (shortest - 0.2))
  function edge(key: string, x0: number, z0: number, dx: number, dz: number, chord: number, ushape: boolean) {
    const min =
        key === 'main' || !ushape ? -inwardLimit : -Math.min(inwardLimit, (width - 0.18) / Math.max(chord, 1e-6)),
      max = 0.4,
      rawBend = options.curtainBends?.[key],
      b =
        Number.isFinite(rawBend) && Math.abs(rawBend as number) >= 1e-6
          ? Math.max(min, Math.min(max, rawBend as number))
          : 0
    return {
      key,
      x0,
      z0,
      dx,
      dz,
      chord,
      min,
      max,
      b,
      x: x0 + (dx * chord) / 2 + (dz * chord * b) / 2,
      z: z0 + (dz * chord) / 2 - (dx * chord * b) / 2,
    }
  }
  return [
    ...(leftLength ? [edge('left', -width / 2, baseZ + leftLength, 0, -1, leftLength, false)] : []),
    edge('main', -width / 2, baseZ, 1, 0, width, isUShape),
    ...(rightLength ? [edge('right', width / 2, baseZ, 0, 1, rightLength, isUShape)] : []),
  ]
}
export function normalizedCurtainBends(options: CurtainTrackOptions = {}) {
  if (!options.curtainBends) return undefined
  const bends: Record<string, number> = {}
  for (const edge of curtainEdges(options)) edge.b && (bends[edge.key] = edge.b)
  return Object.keys(bends).length ? bends : undefined
}
export function curtainBox(item: any, pixelsPerMeter = 100) {
  if (!item?.curtainBends) return item
  const edges = curtainEdges(item)
  if (!edges.length) return item
  const main = edges.find((edge: any) => edge.key === 'main')!,
    minX = Math.min(...edges.map((edge: any) => edge.x), -main.chord / 2),
    maxX = Math.max(...edges.map((edge: any) => edge.x), main.chord / 2),
    minZ = Math.min(main.z, main.z0),
    maxZ = Math.max(main.z, -main.z0),
    offsetX = ((minX + maxX) * pixelsPerMeter) / 2,
    offsetZ = ((minZ + maxZ) * pixelsPerMeter) / 2,
    rotation = ((Number(item.rotation) || 0) * Math.PI) / 180
  return {
    ...item,
    width: maxX - minX,
    depth: maxZ - minZ + 0.18,
    x: item.x + offsetX * Math.cos(rotation) - offsetZ * Math.sin(rotation),
    y: item.y + offsetX * Math.sin(rotation) + offsetZ * Math.cos(rotation),
  }
}
function createCurtainEdgeCurve(edge: any) {
  const { x0, z0, dx, dz, chord, b: bend } = edge,
    curvature = (4 * bend) / (chord * (1 + bend * bend)),
    length = bend ? (4 * Math.atan(bend)) / curvature : chord
  return {
    length,
    curvature,
    sample(distance: number, sampleOut: any = {}) {
      const angle = (distance - length / 2) * curvature,
        sin = Math.sin(angle),
        cos = Math.cos(angle),
        along = bend ? chord / 2 + sin / curvature : distance,
        offset = bend ? (chord * bend) / 2 - (2 * Math.sin(angle / 2) ** 2) / curvature : 0
      return (
        (sampleOut.x = x0 + dx * along + dz * offset),
        (sampleOut.z = z0 + dz * along - dx * offset),
        (sampleOut.tx = dx * cos - dz * sin),
        (sampleOut.tz = dz * cos + dx * sin),
        sampleOut
      )
    },
  }
}
function connectCurtainEdges(firstCurve: any, secondCurve: any, radius: number) {
  let firstDistance = firstCurve.length,
    secondDistance = 0
  const firstPoint: any = {},
    secondPoint: any = {}
  for (let iteration = 0; iteration < 12; iteration++) {
    firstCurve.sample(firstDistance, firstPoint)
    secondCurve.sample(secondDistance, secondPoint)
    const normalX = secondPoint.x - firstPoint.x + radius * (firstPoint.tz - secondPoint.tz),
      normalZ = secondPoint.z - firstPoint.z + radius * (secondPoint.tx - firstPoint.tx),
      cross = firstPoint.tx * secondPoint.tz - firstPoint.tz * secondPoint.tx
    if (Math.hypot(normalX, normalZ) < 1e-11) {
      const angle = Math.atan2(cross, firstPoint.tx * secondPoint.tx + firstPoint.tz * secondPoint.tz),
        centerX = firstPoint.x - radius * firstPoint.tz,
        centerZ = firstPoint.z + radius * firstPoint.tx
      return {
        firstDistance,
        secondDistance,
        curve: {
          length: radius * angle,
          sample(distance: number, sampleOut: any = {}) {
            const sin = Math.sin(distance / radius),
              cos = Math.cos(distance / radius)
            return (
              (sampleOut.tx = firstPoint.tx * cos - firstPoint.tz * sin),
              (sampleOut.tz = firstPoint.tz * cos + firstPoint.tx * sin),
              (sampleOut.x = centerX + radius * sampleOut.tz),
              (sampleOut.z = centerZ - radius * sampleOut.tx),
              sampleOut
            )
          },
        },
      }
    }
    firstDistance +=
      (normalX * secondPoint.tz - normalZ * secondPoint.tx) / (cross * (1 - radius * firstCurve.curvature))
    secondDistance +=
      (normalX * firstPoint.tz - normalZ * firstPoint.tx) / (cross * (1 - radius * secondCurve.curvature))
  }
  throw new RangeError('窗帘转角过急，请减小弯曲距离。')
}
/** 把 L/U 型的三段边（含弯曲弧线）合成一条连续可采样路径。 */
export function segmentedPath(options: CurtainTrackOptions = {}) {
  const edges = curtainEdges(options)
  if (!edges.length) throw new RangeError('窗帘轨道没有可用分段。')
  const curves = edges.map(createCurtainEdgeCurve),
    pieces: Array<{ curve: any; offset: number; end: number }> = []
  let totalLength = 0,
    nextOffset = 0
  function pushPiece(curve: any, offset: number, length: number) {
    totalLength += length - offset
    pieces.push({ curve, offset, end: totalLength })
  }
  for (let index = 0; index < edges.length; index++) {
    const edgeCurve = curves[index]
    const nextCurve = curves[index + 1]
    if (!nextCurve) {
      pushPiece(edgeCurve, nextOffset, edgeCurve.length)
      break
    }
    const radius = Math.min(0.08, edges[index].chord / 3, edges[index + 1].chord / 3),
      join = connectCurtainEdges(edgeCurve, nextCurve, radius)
    pushPiece(edgeCurve, nextOffset, join.firstDistance)
    pushPiece(join.curve, 0, join.curve.length)
    nextOffset = join.secondDistance
  }
  const vertices = edges.map((edge: any) => ({ x: edge.x0, z: edge.z0 }))
  const lastCurve = curves[curves.length - 1]
  const finalPoint = lastCurve.sample(lastCurve.length, {})
  vertices.push({ x: finalPoint.x, z: finalPoint.z })
  return {
    vertices,
    length: totalLength,
    sample(distanceAlong: number, sampleOut: any = {}) {
      const distance = clampOptionalNumber(distanceAlong, 0, 0, totalLength)
      let pieceIndex = 0
      while (pieceIndex < pieces.length - 1 && distance > pieces[pieceIndex].end) pieceIndex++
      const piece = pieces[pieceIndex]
      return piece.curve.sample(distance - (pieceIndex ? pieces[pieceIndex - 1].end : 0) + piece.offset, sampleOut)
    },
  }
}
export function normalizeCurtainTrack(inputOptions: CurtainTrackOptions = {}) {
  const normalizedBends = normalizedCurtainBends(
    inputOptions.curtainTrack === 'l' || inputOptions.curtainTrack === 'u' ? inputOptions : {},
  )
  return {
    ...(normalizedBends ? { curtainBends: normalizedBends } : {}),
    ...(inputOptions.curtainForm === 'roller'
      ? {
          curtainForm: 'roller',
        }
      : {}),
    ...(inputOptions.curtainTrack === 'arc' && inputOptions.curtainForm !== 'roller'
      ? {
          curtainArcBulge: (() => {
            const bulge = clampOptionalNumber(inputOptions.curtainArcBulge, 0.2, -0.95, 0.95)
            return Math.abs(bulge) < 1e-6 ? 0 : bulge
          })(),
        }
      : {}),
    curtainTrack:
      inputOptions.curtainForm === 'roller'
        ? 'straight'
        : ['straight', 'l', 'u', 'arc'].includes(inputOptions.curtainTrack ?? '')
          ? inputOptions.curtainTrack
          : 'straight',
    curtainCorner: inputOptions.curtainCorner === 'left' ? 'left' : 'right',
    curtainLeftLength: clampOptionalNumber(inputOptions.curtainLeftLength, 1.2, 0.2, 7.8),
    curtainRightLength: clampOptionalNumber(inputOptions.curtainRightLength, 1.2, 0.2, 7.8),
    curtainMeet: clampOptionalNumber(inputOptions.curtainMeet, 50, 5, 95),
    curtainPreview: clampOptionalNumber(inputOptions.curtainPreview, 0, 0, 100),
    ...(inputOptions.curtainFabric === 'cloth' || inputOptions.curtainFabric === 'sheer'
      ? {
          curtainFabric: inputOptions.curtainFabric,
        }
      : {}),
  }
}
export function curtainFootprintDepth(trackConfig: any) {
  const trackModel = normalizeCurtainTrack(trackConfig)
  if (trackModel.curtainBends) return curtainBox(trackConfig, 1).depth
  return trackModel.curtainTrack === 'arc'
    ? 0.18 +
        (Math.abs(trackModel.curtainArcBulge || 0) *
          clampOptionalNumber(trackConfig.width ?? trackConfig.curtainWidth, 1.8, 0.2, 8)) /
          2
    : trackModel.curtainTrack === 'straight'
      ? clampOptionalNumber(trackConfig.depth, 0.18, 0.05, 8)
      : 0.18 +
        (trackModel.curtainTrack === 'u'
          ? Math.max(trackModel.curtainLeftLength, trackModel.curtainRightLength)
          : trackModel.curtainCorner === 'left'
            ? trackModel.curtainLeftLength
            : trackModel.curtainRightLength)
}
export function createCurtainTrack(options: CurtainTrackOptions = {}) {
  const normalizedTrack = normalizeCurtainTrack(options),
    width = clampOptionalNumber(options.width ?? options.curtainWidth, 1.8, 0.2, 8),
    arcBulge = normalizedTrack.curtainArcBulge
  if (normalizedTrack.curtainBends) {
    const path = segmentedPath({ ...normalizedTrack, width })
    return {
      ...normalizedTrack,
      width,
      ...path,
    }
  }
  if (arcBulge) {
    const signedRadius = (width * (1 + arcBulge * arcBulge)) / (4 * arcBulge),
      arcLength = 4 * signedRadius * Math.atan(arcBulge),
      sagitta = (width * arcBulge) / 4
    return {
      ...normalizedTrack,
      width,
      length: arcLength,
      vertices: [
        { x: -width / 2, z: sagitta },
        { x: width / 2, z: sagitta },
      ],
      sample(distanceAlong: number, sampleOut: any = {}) {
        const angle = (clampOptionalNumber(distanceAlong, 0, 0, arcLength) - arcLength / 2) / signedRadius
        sampleOut.tx = Math.cos(angle)
        sampleOut.tz = Math.sin(angle)
        sampleOut.x = signedRadius * sampleOut.tz
        sampleOut.z = 2 * signedRadius * Math.sin(angle / 2) ** 2 - sagitta
        return sampleOut
      },
    }
  }
  const leftReturnLength =
      normalizedTrack.curtainTrack === 'u' ||
      (normalizedTrack.curtainTrack === 'l' && normalizedTrack.curtainCorner === 'left')
        ? normalizedTrack.curtainLeftLength
        : 0,
    rightReturnLength =
      normalizedTrack.curtainTrack === 'u' ||
      (normalizedTrack.curtainTrack === 'l' && normalizedTrack.curtainCorner === 'right')
        ? normalizedTrack.curtainRightLength
        : 0,
    baseZ = -Math.max(leftReturnLength, rightReturnLength) / 2,
    vertices = [
      ...(leftReturnLength
        ? [
            {
              x: -width / 2,
              z: baseZ + leftReturnLength,
            },
          ]
        : []),
      {
        x: -width / 2,
        z: baseZ,
      },
      {
        x: width / 2,
        z: baseZ,
      },
      ...(rightReturnLength
        ? [
            {
              x: width / 2,
              z: baseZ + rightReturnLength,
            },
          ]
        : []),
    ],
    segments: any = []
  let totalLength = 0
  const addStraightSegment = (fromPoint: any, toPoint: any) => {
    const segmentLength = Math.hypot(toPoint.x - fromPoint.x, toPoint.z - fromPoint.z)
    if (segmentLength < 1e-8) return
    const directionX = (toPoint.x - fromPoint.x) / segmentLength,
      directionZ = (toPoint.z - fromPoint.z) / segmentLength
    segments.push({
      start: totalLength,
      length: segmentLength,
      sample: (distanceAlong: any) => ({
        x: fromPoint.x + directionX * distanceAlong,
        z: fromPoint.z + directionZ * distanceAlong,
        tx: directionX,
        tz: directionZ,
      }),
    })
    totalLength += segmentLength
  }
  let cursorPoint = vertices[0]
  for (let vertexIndex = 1; vertexIndex < vertices.length - 1; vertexIndex++) {
    const previousPoint = vertices[vertexIndex - 1],
      cornerPoint = vertices[vertexIndex],
      nextPoint = vertices[vertexIndex + 1],
      previousLength = Math.hypot(cornerPoint.x - previousPoint.x, cornerPoint.z - previousPoint.z),
      nextLength = Math.hypot(nextPoint.x - cornerPoint.x, nextPoint.z - cornerPoint.z),
      filletRadius = Math.min(0.08, previousLength / 3, nextLength / 3),
      previousDirectionX = (cornerPoint.x - previousPoint.x) / previousLength,
      previousDirectionZ = (cornerPoint.z - previousPoint.z) / previousLength,
      nextDirectionX = (nextPoint.x - cornerPoint.x) / nextLength,
      nextDirectionZ = (nextPoint.z - cornerPoint.z) / nextLength,
      arcStartPoint = {
        x: cornerPoint.x - previousDirectionX * filletRadius,
        z: cornerPoint.z - previousDirectionZ * filletRadius,
      }
    addStraightSegment(cursorPoint, arcStartPoint)
    const arcCenter = {
        x: arcStartPoint.x + nextDirectionX * filletRadius,
        z: arcStartPoint.z + nextDirectionZ * filletRadius,
      },
      startAngle = Math.atan2(arcStartPoint.z - arcCenter.z, arcStartPoint.x - arcCenter.x),
      turnSign = Math.sign(previousDirectionX * nextDirectionZ - previousDirectionZ * nextDirectionX),
      arcLength = (filletRadius * Math.PI) / 2
    segments.push({
      start: totalLength,
      length: arcLength,
      sample: (arcDistance: any) => {
        const arcAngle = startAngle + (turnSign * arcDistance) / filletRadius
        return {
          x: arcCenter.x + filletRadius * Math.cos(arcAngle),
          z: arcCenter.z + filletRadius * Math.sin(arcAngle),
          tx: -turnSign * Math.sin(arcAngle),
          tz: turnSign * Math.cos(arcAngle),
        }
      },
    })
    totalLength += arcLength
    cursorPoint = {
      x: cornerPoint.x + nextDirectionX * filletRadius,
      z: cornerPoint.z + nextDirectionZ * filletRadius,
    }
  }
  return (
    addStraightSegment(cursorPoint, vertices.at(-1)),
    {
      ...normalizedTrack,
      width: width,
      length: totalLength,
      vertices: vertices,
      sample(distance: any) {
        const clampedDistance = clampOptionalNumber(distance, 0, 0, totalLength),
          activeSegment =
            segments.find((segment: any) => clampedDistance <= segment.start + segment.length) || segments.at(-1)
        return activeSegment.sample(Math.max(0, Math.min(activeSegment.length, clampedDistance - activeSegment.start)))
      },
    }
  )
}
export function curtainPanelRanges(panelTrack: any, previewPercent = 0, position = 'split') {
  const coverageScale = 1 - (0.88 * clampOptionalNumber(previewPercent, 0, 0, 100)) / 100,
    trackLength = panelTrack.length,
    meetOffset = (trackLength * panelTrack.curtainMeet) / 100
  return [
    {
      visible: position !== 'right',
      start: 0,
      end: (position === 'split' ? meetOffset : trackLength) * coverageScale,
    },
    {
      visible: position !== 'left',
      start: trackLength - (position === 'split' ? trackLength - meetOffset : trackLength) * coverageScale,
      end: trackLength,
    },
  ]
}
export function createTrackClothGeometry(THREE: any, clothTrack: any, clothHeight: any, fabric = 'cloth') {
  const folds = Math.max(4, Math.min(160, Math.round(clothTrack.length / (fabric === 'sheer' ? 0.1 : 0.15)))),
    segmentCount = Math.max(64, folds * 8),
    geometry = new THREE.PlaneGeometry(1, 1, segmentCount, 1)
  return (
    geometry.setAttribute(
      'color',
      new THREE.Float32BufferAttribute(new Float32Array((segmentCount + 1) * 6).fill(1), 3),
    ),
    (geometry.userData.curtainCloth = {
      segments: segmentCount,
      height: clothHeight,
      folds: folds,
      fabric: fabric,
      amplitude: fabric === 'sheer' ? 0.023 : 0.046,
    }),
    geometry.attributes.position.setUsage(THREE.DynamicDrawUsage),
    geometry
  )
}
export function poseTrackCloth(clothGeometry: any, posedTrack: any, panel: any) {
  const {
      segments: meshSegments,
      height: height,
      folds: foldCount,
      fabric: fabricKind,
      amplitude: amplitude,
    } = clothGeometry.userData.curtainCloth,
    positionAttribute = clothGeometry.attributes.position,
    foldRatio = panel.side === 0 ? posedTrack.curtainMeet / 100 : 1 - posedTrack.curtainMeet / 100,
    panelFoldCount = Math.max(2, Math.round(foldCount * (panel.split ? foldRatio : 1)))
  for (let segmentIndex = 0; segmentIndex <= meshSegments; segmentIndex++) {
    const foldFraction = segmentIndex / meshSegments,
      trackPoint = posedTrack.sample(panel.start + (panel.end - panel.start) * foldFraction),
      waveOffset = amplitude * Math.sin(foldFraction * panelFoldCount * Math.PI * 2),
      foldDarkness = 0.5 - 0.5 * Math.sin(foldFraction * panelFoldCount * Math.PI * 2),
      foldShade = 1 - (fabricKind === 'sheer' ? 0.16 : 0.34) * foldDarkness * foldDarkness
    for (let colorRowIndex = 0; colorRowIndex < 2; colorRowIndex++)
      clothGeometry.attributes.color.setXYZ(
        colorRowIndex * (meshSegments + 1) + segmentIndex,
        foldShade,
        foldShade,
        foldShade,
      )
    for (let positionRowIndex = 0; positionRowIndex < 2; positionRowIndex++)
      positionAttribute.setXYZ(
        positionRowIndex * (meshSegments + 1) + segmentIndex,
        trackPoint.x - trackPoint.tz * waveOffset,
        0.06 + (positionRowIndex === 0 ? Math.max(0.1, height - 0.12) : 0),
        trackPoint.z + trackPoint.tx * waveOffset,
      )
  }
  positionAttribute.needsUpdate = true
  clothGeometry.attributes.color.needsUpdate = true
  clothGeometry.computeVertexNormals()
  clothGeometry.computeBoundingBox()
  clothGeometry.computeBoundingSphere()
}
export function addTrackCurtain(
  three: any,
  rigRoot: any,
  curtainOptions: any,
  colorOverrides: CurtainColorOverrides = {},
) {
  if (curtainOptions.curtainForm === 'roller') {
    const rollerRig = createRollerCurtain(three, curtainOptions, colorOverrides)
    return (
      (rigRoot.userData.curtainRigRoot = true),
      (rigRoot.userData.curtainRigBasis = [rollerRig.width, rollerRig.height, curtainFootprintDepth(curtainOptions)]),
      (rigRoot.userData.curtainRollerModel = true),
      rigRoot.add(rollerRig.group),
      rollerRig.pose(curtainOptions.curtainPreview),
      rigRoot
    )
  }
  const curtainTrack = createCurtainTrack(curtainOptions),
    curtainHeight = clampOptionalNumber(curtainOptions.height, 2.4, 0.2, 6),
    curtainFabric = curtainOptions.curtainFabric || 'cloth'
  rigRoot.userData.curtainRigRoot = true
  rigRoot.userData.curtainTrackModel = true
  rigRoot.userData.curtainRigBasis = [curtainTrack.width, curtainHeight, curtainFootprintDepth(curtainOptions)]
  class CurtainTrackCurve extends three.Curve {
    ['getPoint'](curveT: any, target = new three.Vector3()) {
      const curvePoint = curtainTrack.sample(curveT * curtainTrack.length)
      return target.set(curvePoint.x, curtainHeight - 0.025, curvePoint.z)
    }
  }
  const rodMaterial = new three.MeshStandardMaterial({
      color: colorOverrides.dark ?? 6647932,
      roughness: 0.38,
      metalness: 0.5,
    }),
    rodMesh = new three.Mesh(
      new three.TubeGeometry(
        new CurtainTrackCurve(),
        Math.max(32, Math.ceil(curtainTrack.length * 24)),
        0.015,
        8,
        false,
      ),
      rodMaterial,
    )
  rodMesh.userData.curtainPart = 'rod'
  rigRoot.add(rodMesh)
  const clothMaterial = new three.MeshStandardMaterial({
    color: curtainFabric === 'sheer' ? 16118766 : (colorOverrides.light ?? 13094354),
    roughness: 0.94,
    vertexColors: true,
    side: three.DoubleSide,
    transparent: curtainFabric === 'sheer',
    opacity: curtainFabric === 'sheer' ? 0.48 : 1,
    depthWrite: curtainFabric !== 'sheer',
  })
  clothMaterial.forceSinglePass = true
  const panelPosition = ['left', 'right', 'split'].includes(curtainOptions.curtainPosition)
    ? curtainOptions.curtainPosition
    : 'split'
  return (
    curtainPanelRanges(curtainTrack, curtainTrack.curtainPreview, panelPosition).forEach((panelRange, sideIndex) => {
      const clothPieceGeometry = createTrackClothGeometry(three, curtainTrack, curtainHeight, curtainFabric)
      poseTrackCloth(clothPieceGeometry, curtainTrack, {
        ...panelRange,
        side: sideIndex,
        split: panelPosition === 'split',
      })
      const clothMesh = new three.Mesh(clothPieceGeometry, clothMaterial)
      clothMesh.visible = panelRange.visible
      clothMesh.userData.curtainPart = 'cloth'
      clothMesh.castShadow = curtainFabric !== 'sheer'
      clothMesh.receiveShadow = true
      rigRoot.add(clothMesh)
    }),
    rigRoot
  )
}
export function createRollerCurtain(
  rollerThree: any,
  rollerOptions: CurtainTrackOptions = {},
  rollerColorOverrides: CurtainColorOverrides = {},
) {
  const rollerWidth = clampOptionalNumber(rollerOptions.width ?? rollerOptions.curtainWidth, 1.8, 0.2, 8),
    rollerHeight = clampOptionalNumber(rollerOptions.height, 2.4, 0.2, 6),
    rollerTubeRadius = Math.min(0.045, rollerHeight * 0.12),
    rollerFabricThickness = 0.0016,
    rollerTopY =
      rollerHeight - Math.sqrt(rollerTubeRadius * rollerTubeRadius + (rollerHeight * rollerFabricThickness) / Math.PI),
    rollerPanelHeight = Math.max(0.04, rollerTopY - 0.035),
    rollerGroup = new rollerThree.Group(),
    rollerParts: any = [],
    isRollerSheer = rollerOptions.curtainFabric === 'sheer',
    rollerClothMaterial =
      rollerColorOverrides.material ||
      new rollerThree.MeshStandardMaterial({
        color: rollerColorOverrides.light ?? 13094354,
        roughness: 0.94,
        side: rollerThree.DoubleSide,
        transparent: isRollerSheer,
        opacity: isRollerSheer ? 0.48 : 1,
        depthWrite: !isRollerSheer,
      })
  rollerClothMaterial.vertexColors = false
  const rollerMetalMaterial = new rollerThree.MeshStandardMaterial({
      color: rollerColorOverrides.dark ?? 8884634,
      roughness: 0.4,
      metalness: 0.45,
    }),
    addRollerPart = (rollerGeometry: any, rollerMaterial: any, rollerPartName: any) => {
      const rollerMesh = new rollerThree.Mesh(rollerGeometry, rollerMaterial)
      return (
        (rollerMesh.userData.curtainPart = rollerPartName),
        (rollerMesh.castShadow = !isRollerSheer),
        (rollerMesh.receiveShadow = true),
        rollerParts.push(rollerMesh),
        rollerGroup.add(rollerMesh),
        rollerMesh
      )
    },
    rollerPanelMesh = addRollerPart(
      new rollerThree.PlaneGeometry(rollerWidth, rollerPanelHeight),
      rollerClothMaterial,
      'cloth',
    ),
    rollerTubeMesh = addRollerPart(
      new rollerThree.CylinderGeometry(1, 1, rollerWidth, 32),
      rollerClothMaterial,
      'cloth',
    )
  rollerTubeMesh.rotation.z = Math.PI / 2
  rollerTubeMesh.position.y = rollerTopY
  const rollerBottomBarMesh = addRollerPart(
    new rollerThree.BoxGeometry(rollerWidth + 0.018, 0.025, 0.028),
    rollerMetalMaterial,
    'band',
  )
  for (const rollerEndX of [-rollerWidth / 2 - 0.018, rollerWidth / 2 + 0.018])
    addRollerPart(
      new rollerThree.BoxGeometry(0.025, rollerTubeRadius * 2.5, rollerTubeRadius * 2.5),
      rollerMetalMaterial,
      'cap',
    ).position.set(rollerEndX, rollerTopY, 0)
  function poseRollerCurtain(rollerPreviewPercent: number | string = 0) {
    const rolledFraction = clampOptionalNumber(rollerPreviewPercent, 0, 0, 100) / 100,
      rolledLength = rollerPanelHeight * rolledFraction,
      hangingLength = rollerPanelHeight - rolledLength,
      currentTubeRadius = Math.sqrt(
        rollerTubeRadius * rollerTubeRadius + (rolledLength * rollerFabricThickness) / Math.PI,
      ),
      rollerPositionAttribute = rollerPanelMesh.geometry.attributes.position,
      rollerUvAttribute = rollerPanelMesh.geometry.attributes.uv
    for (let rollerVertexIndex = 0; rollerVertexIndex < 4; rollerVertexIndex++) {
      const isTopVertex = rollerVertexIndex < 2
      rollerPositionAttribute.setXYZ(
        rollerVertexIndex,
        rollerVertexIndex % 2 ? rollerWidth / 2 : -rollerWidth / 2,
        isTopVertex ? rollerTopY : rollerTopY - hangingLength,
        currentTubeRadius,
      )
      rollerUvAttribute.setY(rollerVertexIndex, isTopVertex ? 1 - rolledFraction : 0)
    }
    return (
      (rollerPositionAttribute.needsUpdate = true),
      (rollerUvAttribute.needsUpdate = true),
      rollerPanelMesh.geometry.computeBoundingBox(),
      rollerPanelMesh.geometry.computeBoundingSphere(),
      (rollerPanelMesh.visible = hangingLength > 0.0001),
      rollerTubeMesh.scale.set(currentTubeRadius, 1, currentTubeRadius),
      (rollerTubeMesh.rotation.x = (-2 * Math.PI * (currentTubeRadius - rollerTubeRadius)) / rollerFabricThickness),
      rollerBottomBarMesh.position.set(0, rollerTopY - hangingLength, currentTubeRadius),
      {
        top: rollerTopY,
        bottom: rollerTopY - hangingLength,
        radius: currentTubeRadius,
        hanging: hangingLength,
      }
    )
  }
  return (
    poseRollerCurtain(rollerOptions.curtainPreview),
    {
      group: rollerGroup,
      meshes: rollerParts,
      material: rollerClothMaterial,
      width: rollerWidth,
      height: rollerHeight,
      pose: poseRollerCurtain,
      dispose({ keepMaterial: keepMaterial = false } = {}) {
        for (const rollerPart of rollerParts) rollerPart.geometry.dispose()
        rollerMetalMaterial.dispose()
        keepMaterial || rollerClothMaterial.dispose()
      },
    }
  )
}
export function createDreamBladeGeometry(bladeThree: any, bladeTrack: any, bladeHeight: any) {
  const bladeCount = Math.max(4, Math.min(160, Math.ceil(bladeTrack.length / 0.12))),
    bladeGeometry = new bladeThree.BufferGeometry()
  bladeGeometry.setAttribute('position', new bladeThree.Float32BufferAttribute(new Float32Array(bladeCount * 12), 3))
  const bladeColorValues: any[] = []
  for (let bladeIndex = 0; bladeIndex < bladeCount; bladeIndex++)
    for (const bladeShade of [0.72, 1, 0.72, 1]) bladeColorValues.push(bladeShade, bladeShade, bladeShade)
  bladeGeometry.setAttribute('color', new bladeThree.Float32BufferAttribute(bladeColorValues, 3))
  bladeGeometry.attributes.position.setUsage(bladeThree.DynamicDrawUsage)
  const indices: any[] = []
  for (let bladeQuadIndex = 0; bladeQuadIndex < bladeCount; bladeQuadIndex++) {
    const vertexOffset = bladeQuadIndex * 4
    indices.push(vertexOffset, vertexOffset + 1, vertexOffset + 2, vertexOffset + 2, vertexOffset + 1, vertexOffset + 3)
  }
  return (
    bladeGeometry.setIndex(indices),
    (bladeGeometry.userData.dreamBlades = {
      count: bladeCount,
      height: bladeHeight,
      width: (bladeTrack.length / bladeCount) * 1.08,
    }),
    bladeGeometry
  )
}
export function poseDreamBlades(bladeStripGeometry: any, dreamTrack: any, dreamPanel: any, tiltPercent = 50) {
  const { count: bladeTotal, height: bladeTopY, width: bladeWidth } = bladeStripGeometry.userData.dreamBlades,
    bladePositions = bladeStripGeometry.attributes.position,
    activeBladeCount = Math.max(
      2,
      Math.round(
        bladeTotal *
          (dreamPanel.split
            ? dreamPanel.side === 0
              ? dreamTrack.curtainMeet / 100
              : 1 - dreamTrack.curtainMeet / 100
            : 1),
      ),
    ),
    tiltEpsilon = 0.02,
    tiltAngle = Math.max(
      tiltEpsilon,
      Math.min(Math.PI - tiltEpsilon, (clampOptionalNumber(tiltPercent, 50, 0, 100) * Math.PI) / 100),
    )
  for (let bladeCursor = 0; bladeCursor < bladeTotal; bladeCursor++) {
    const bladeTrackPoint = dreamTrack.sample(
        dreamPanel.start +
          ((dreamPanel.end - dreamPanel.start) * (Math.min(bladeCursor, activeBladeCount - 1) + 0.5)) /
            activeBladeCount,
      ),
      halfSpan = bladeCursor < activeBladeCount ? bladeWidth / 2 : 0,
      offsetX = (bladeTrackPoint.tx * Math.cos(tiltAngle) - bladeTrackPoint.tz * Math.sin(tiltAngle)) * halfSpan,
      offsetZ = (bladeTrackPoint.tz * Math.cos(tiltAngle) + bladeTrackPoint.tx * Math.sin(tiltAngle)) * halfSpan
    bladePositions.setXYZ(bladeCursor * 4, bladeTrackPoint.x - offsetX, 0.06, bladeTrackPoint.z - offsetZ)
    bladePositions.setXYZ(bladeCursor * 4 + 1, bladeTrackPoint.x + offsetX, 0.06, bladeTrackPoint.z + offsetZ)
    bladePositions.setXYZ(
      bladeCursor * 4 + 2,
      bladeTrackPoint.x - offsetX,
      bladeTopY - 0.06,
      bladeTrackPoint.z - offsetZ,
    )
    bladePositions.setXYZ(
      bladeCursor * 4 + 3,
      bladeTrackPoint.x + offsetX,
      bladeTopY - 0.06,
      bladeTrackPoint.z + offsetZ,
    )
  }
  bladePositions.needsUpdate = true
  bladeStripGeometry.computeVertexNormals()
  bladeStripGeometry.computeBoundingBox()
  bladeStripGeometry.computeBoundingSphere()
}

export function fitCurtainToNearbyArcWall(item: any, walls: any[], pixelsPerMeter: number) {
  const ppm = Number(pixelsPerMeter) || 100
  const center = { x: Number(item.x) || 0, y: Number(item.y) || 0 }
  let best: { wall: any; distance: number } | null = null
  for (const wall of walls || []) {
    if (!isArcWall(wall)) continue
    const hit = projectWallArc(center, wallArcMetrics(wall))
    const limit = Math.max(((Number(wall.thickness) || 0.16) * ppm) / 2 + 24, 24)
    if (hit.distance > limit) continue
    if (!best || hit.distance < best.distance) best = { wall, distance: hit.distance }
  }
  if (!best) return null
  return {
    ...item,
    curtainTrack: 'arc',
    curtainArcBulge: best.wall.arcBulge,
  }
}

export function hitCurtainArc(point: { x: number; y: number }, item: any, pixelsPerMeter: number) {
  const track = createCurtainTrack(item)
  const ppm = Number(pixelsPerMeter) || 100
  if (
    track.curtainTrack !== 'l' &&
    track.curtainTrack !== 'u' &&
    (track.curtainTrack !== 'arc' || !track.curtainArcBulge)
  )
    return false
  const rotation = ((Number(item.rotation) || 0) * Math.PI) / 180,
    cos = Math.cos(rotation),
    sin = Math.sin(rotation),
    localX = ((point.x - (Number(item.x) || 0)) * cos + (point.y - (Number(item.y) || 0)) * sin) / ppm,
    localY = (-(point.x - (Number(item.x) || 0)) * sin + (point.y - (Number(item.y) || 0)) * cos) / ppm,
    threshold = Math.max(0.09, 0.07)
  if (track.curtainTrack === 'l' || track.curtainTrack === 'u') {
    const sampleCount = Math.ceil(track.length / 0.024)
    let previous = track.sample(0)
    for (let index = 1; index <= sampleCount; index++) {
      const current = track.sample((index * track.length) / sampleCount),
        segmentX = current.x - previous.x,
        segmentZ = current.z - previous.z,
        segmentLengthSq = segmentX * segmentX + segmentZ * segmentZ,
        projection =
          segmentLengthSq > 0
            ? Math.max(
                0,
                Math.min(1, ((localX - previous.x) * segmentX + (localY - previous.z) * segmentZ) / segmentLengthSq),
              )
            : 0
      if (
        (localX - previous.x - projection * segmentX) ** 2 + (localY - previous.z - projection * segmentZ) ** 2 <=
        threshold * threshold
      )
        return true
      previous = current
    }
    return false
  }
  const width = track.width,
    bulge = Number(track.curtainArcBulge)
  let sampleDistance = localX * ppm + (width * ppm) / 2
  if (bulge) {
    const unit = (width * (1 + bulge * bulge)) / (4 * bulge)
    sampleDistance = (track.length * ppm) / 2 + unit * Math.atan2(localX, 1 - (localY + (width * bulge) / 4) / unit)
  }
  const closest = track.sample(sampleDistance / ppm)
  return Math.hypot(localX - closest.x, localY - closest.z) <= threshold
}
