import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { type WallBandOptions, type WallTopSurfaceOptions, type WallSurfaceMaterialOptions } from '../app/app-types'
import { mergeGeometries } from '/static/vendor/three/0.188.0/BufferGeometryUtils.js'
import {
  wallEmissiveIntensity,
  wallFilmOpacity,
  createWallSideMaterial,
  prepareWallSideOrder,
  setWallCornerDistances,
  setWallGradientHeight,
  WALL_SURFACE_FINISH,
  enableArcSurfaceMaterial,
} from '../materials/wall'
import {
  canonicalPolygonKey,
  defaultDoorOpening,
  doorDisplayRotation,
  clamp,
  clampWindowT,
  closedWallFloorPolygons,
  cornerWallOpeningCuts,
  doorHingePlacement,
  doorInteriorSide,
  doorLeafRotation,
  pointInPolygon,
  polygonArea,
  wallLengthMeters,
  wallSolidPieces,
} from '../plan/geometry'
import * as wallUnion from '../plan/wall-segments'
import { buildWallSpanFootprint } from '../plan/wall-segments'
import { doorMaterialPartRoleFor } from '../materials/model-material-roles'
import { tagMaterialThemeSlot } from '../materials/material-theme-batches'
import { materialThemeSlotColorOr } from '../materials/material-theme'
import { finite } from '../loaders/normalization'
import { openingFrameDepth, windowGeometryParts } from '../plan/annotations'
import { addCustomWindow } from '../window-designer/model'
import { isCustomWindow } from '@/studio/shared/scene/window/layout'
import { windowModelId } from '@/studio/shared/scene/window/models'
import { collectExhaustFanOpenings } from '../items/models'
import { layoutFromRegions, threshold, wallBottom, wallContactLayers } from '../plan/levels-trial'
import { isArcWall, pointOnWall, wallTangentAt } from '@/studio/shared/scene/arc'
import { assignArcWallBandUVs, sampledWalls } from '@/studio/shared/scene/arc-structure'
import { createArcWindowFactory } from '@/studio/shared/scene/window/arc-window'
import { arcLeaves, setSlidePosition } from '@/studio/shared/scene/door-arc'

/** 墙体分层 solo（仅开发期）。 */

/** 墙体分层：侧面 / 顶盖 / 洞口底盖。 */
type WallDebugPart = 'side' | 'top' | 'soffit'

function readDebugParts(): Set<WallDebugPart> | null {
  const isDev = import.meta.env.DEV
  if (!isDev || !(typeof window < 'u')) return null
  const raw = new URLSearchParams(window.location.search).get('wall-debug')
  if (!raw) return null
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part): part is WallDebugPart => part === 'side' || part === 'top' || part === 'soffit')
  return parts.length ? new Set(parts) : null
}

/** 该分层当前是否可见。没带 `?wall-debug` 时一律可见；带参数时是**并集**语义（`side,top` 只留这两层），方便逐层截对比图。 */
function isWallPartVisible(part: WallDebugPart): boolean {
  const debugParts = readDebugParts()
  return !debugParts || debugParts.has(part)
}

/** 一层墙的分层绘制：墙带 → 顶盖 → 洞口过梁底面（soffit）→ 选中高亮层。`buildBand` 由宿主注入而不是 `import { buildWallBandMesh }`：两个模块互相引用会形成运行时循环依赖，而这里只需要一个函数值。 */

/** 高度比较用的 epsilon（米）。低于它视为同一层。 */
const LEVEL_EPSILON = 0.000001

/** 墙带体块：一面墙被洞口和高度层切出来的一个矩形块（`bottom`/`top` 为世界高度）。 */
interface WallVolumeSlice {
  wallId: string
  footprint: WallCapLoop[]
  bottom: number
  top: number
  opacity: number
  wallHeight?: number
}

/** 主题里墙用到的三档颜色（`backgroundSettings()` 的墙分支）。 */
interface WallLevelTint {
  wall: number
  wallTop: number
  accent: number
  warmWood?: boolean
}

/** 注入的墙带构建器（见文件头说明：避免运行时循环依赖）。 */
type BuildWallBandMesh = (
  deps: StudioWallsDeps,
  loops: WallCapLoop[][],
  baseHeight: number,
  topHeight: number,
  color: number,
  opacity: number,
  options?: WallBandOptions,
) => void

interface WallLevelContext {
  deps: StudioWallsDeps
  /** 顶盖 / soffit 共用的盖面上下文（并集缓存 + 墙顶材质）。 */
  capBuilder: WallCapContext
  buildBand: BuildWallBandMesh
  tint: WallLevelTint
  wallVolumes: WallVolumeSlice[]
  /** 楼板完成面高度：最底层墙带向下延伸到这里，消掉墙脚那条缝。 */
  floorSurfaceY: number
}

/** 最底层墙带的下沿：楼板面在 0 以下时把墙补到楼板里，其余层原样。 */
function resolveWallBandBaseHeight(lowerWallLevel: number, floorSurfaceY: number) {
  return lowerWallLevel <= LEVEL_EPSILON ? Math.min(lowerWallLevel, floorSurfaceY) : lowerWallLevel
}

/** 取横跨本层中线的体块（同高层的墙才会出现在这里）。 */
function collectLevelVolumes(wallVolumes: WallVolumeSlice[], lowerWallLevel: number, upperWallLevel: number) {
  const midWallLevel = (lowerWallLevel + upperWallLevel) / 2
  return wallVolumes.filter(
    (wallVolume) => midWallLevel > wallVolume.bottom - LEVEL_EPSILON && midWallLevel < wallVolume.top + LEVEL_EPSILON,
  )
}

/** 按透明度分组：不同透明度的墙要各自一套材质，不然半透明墙会被不透明墙带偏。 */
function groupWallVolumesByOpacity(levelVolumes: WallVolumeSlice[]) {
  const groups = new Map<string, { opacity: number; volumes: WallVolumeSlice[] }>()
  for (const wallVolume of levelVolumes) {
    const groupKey = wallVolume.opacity.toFixed(4),
      existingGroup = groups.get(groupKey)
    existingGroup
      ? existingGroup.volumes.push(wallVolume)
      : groups.set(groupKey, { opacity: wallVolume.opacity, volumes: [wallVolume] })
  }
  return groups
}

/** 取「上边界 / 下边界正好落在 `height`」的体块足迹。下边界额外排除贴着地面的体块（`bottom > 0`）：地面那侧由接触阴影和楼板负责，再补一层朝下的面片只会在视线高度糊一条暗带。 */
function levelFootprintsAt(volumes: WallVolumeSlice[], height: number, edge: 'top' | 'bottom') {
  return volumes
    .filter((wallVolume) =>
      edge === 'top'
        ? Math.abs(wallVolume.top - height) <= LEVEL_EPSILON
        : wallVolume.bottom > LEVEL_EPSILON && Math.abs(wallVolume.bottom - height) <= LEVEL_EPSILON,
    )
    .map((wallVolume) => wallVolume.footprint)
}

function selectedFootprints(context: WallLevelContext, volumes: WallVolumeSlice[]) {
  return volumes
    .filter((wallVolume) => context.deps.createSelectionRef('wall', wallVolume.wallId))
    .map((wallVolume) => wallVolume.footprint)
}

/** 一个透明度分组的墙带 + 顶盖 + 过梁底面。 */
function buildOpacityLayers(
  context: WallLevelContext,
  group: { opacity: number; volumes: WallVolumeSlice[] },
  lowerWallLevel: number,
  upperWallLevel: number,
  baseHeight: number,
) {
  const { deps, capBuilder, buildBand, tint } = context,
    soffitFactor = tint.warmWood ? 0.88 : 0.82
  buildBand(
    deps,
    group.volumes.map((wallVolume) => wallVolume.footprint),
    baseHeight,
    upperWallLevel,
    tint.wall,
    group.opacity,
    { castShadow: true, lightOccluder: true, heightSpan: group.volumes[0]?.wallHeight },
  )
  buildWallCapSurface(capBuilder, {
    loops: levelFootprintsAt(group.volumes, upperWallLevel, 'top'),
    height: upperWallLevel,
    color: tint.wall,
    opacity: group.opacity,
    facing: 'up',
    options: { topColor: tint.warmWood ? tint.wallTop : tint.wall },
  })
  buildWallCapSurface(capBuilder, {
    loops: levelFootprintsAt(group.volumes, lowerWallLevel, 'bottom'),
    height: lowerWallLevel,
    color: shadeTint(tint.wall, soffitFactor),
    opacity: group.opacity,
    facing: 'down',
    options: {
      topColor: shadeTint(tint.warmWood ? tint.wallTop : tint.wall, soffitFactor),
      emissiveIntensity: 0.1,
    },
  })
}

/** 选中墙的高亮层（比墙带亮一档、`renderOrder` 更高）。 */
function buildAccentLayers(
  context: WallLevelContext,
  levelVolumes: WallVolumeSlice[],
  upperWallLevel: number,
  baseHeight: number,
) {
  const { deps, capBuilder, buildBand, tint } = context,
    accentFootprints = selectedFootprints(context, levelVolumes)
  if (!accentFootprints.length) return
  buildBand(deps, accentFootprints, baseHeight, upperWallLevel, tint.accent, 0.28, {
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    polygonOffset: true,
    emissive: tint.accent,
    emissiveIntensity: 0.08,
    renderOrder: 5,
  })
  buildWallCapSurface(capBuilder, {
    loops: levelFootprintsAt(
      levelVolumes.filter((wallVolume) => deps.createSelectionRef('wall', wallVolume.wallId)),
      upperWallLevel,
      'top',
    ),
    height: upperWallLevel,
    color: tint.accent,
    opacity: 0.28,
    facing: 'up',
    options: {
      depthWrite: false,
      depthFunc: THREE.LessEqualDepth,
      polygonOffset: true,
      emissive: tint.accent,
      emissiveIntensity: 0.08,
      topOpacity: 0.12,
      renderOrder: 6,
    },
  })
}

/** 画一层墙：[lowerWallLevel, upperWallLevel] 之间所有体块。 */
function buildWallLevelLayers(context: WallLevelContext, lowerWallLevel: number, upperWallLevel: number) {
  if (upperWallLevel - lowerWallLevel <= LEVEL_EPSILON) return
  const baseHeight = resolveWallBandBaseHeight(lowerWallLevel, context.floorSurfaceY),
    levelVolumes = collectLevelVolumes(context.wallVolumes, lowerWallLevel, upperWallLevel)
  for (const opacityGroup of groupWallVolumesByOpacity(levelVolumes).values())
    buildOpacityLayers(context, opacityGroup, lowerWallLevel, upperWallLevel, baseHeight)
  buildAccentLayers(context, levelVolumes, upperWallLevel, baseHeight)
}

/** 墙体平面环（世界米制）。 */
type WallCapLoop = { x: number; y: number }

/** three 的 `Shape`。浏览器直载模块在编译期只有影子声明（`ShapeGeometry` 无类型），这里只标记「几何输入对象」，不引入 three 的类型。 */
type WallCapShape = THREE.Shape

type WallCapMaterial = THREE.Material

/** 盖面朝向：`up` 顶盖，`down` 洞口过梁底面。 */
type WallCapFacing = 'up' | 'down'

/** 并集结果：`unionValid` 决定是否退回「更保守」的深度设置（与原顶盖分支同义）。 */
interface WallCapShapes {
  shapes: WallCapShape[]
  unionValid: boolean
}

interface WallCapContext {
  deps: StudioWallsDeps
  /** 并集 + 带洞形状（由 `studio-walls` 注入，含并集失败回退）。 */
  resolveShapes: (loops: WallCapLoop[][]) => WallCapShapes
  /** 盖面材质（墙顶材质，含半透明膜浓度）。 */
  createMaterial: (color: number, opacity: number, options: WallTopSurfaceOptions) => WallCapMaterial
}

function createWallCapContext(
  deps: StudioWallsDeps,
  resolveShapes: WallCapContext['resolveShapes'],
  createMaterial: WallCapContext['createMaterial'],
): WallCapContext {
  return { deps, resolveShapes, createMaterial }
}

/** 按比例压暗一个 sRGB 色值（过梁底面比顶面暗一档，符合「朝下的面吃不到天光」）。 */
function shadeTint(colorValue: number, factor: number) {
  return new THREE.Color(colorValue).multiplyScalar(factor).getHex()
}

/** 并集失败时给半透明盖面一个「只写深度」的兜底：宁可盖住后面的墙，也不要让两层膜叠亮。 */
function resolveCapRenderOptions(options: WallTopSurfaceOptions, unionValid: boolean, opacity: number) {
  if (unionValid || opacity >= 0.999 || options.depthWrite !== undefined) return options
  return { ...options, depthWrite: true, depthFunc: THREE.LessDepth }
}

/** 把同一层的盖面合并成一张几何：一层墙顶/一圈过梁底面就一个 draw call。分开画时相邻盖面的半透明边缘还会互相叠一层，俯视能看到细亮线。 */
function mergeCapGeometries(shapes: WallCapShape[]) {
  const shapeGeometries = shapes.map((capShape) => new THREE.ShapeGeometry(capShape, 1)),
    mergedGeometry = shapeGeometries.length === 1 ? shapeGeometries[0] : mergeGeometries(shapeGeometries)
  if (shapeGeometries.length > 1) {
    for (const geometry of shapeGeometries) geometry.dispose()
    if (!mergedGeometry) return null
  }
  return mergedGeometry
}

/** 摆好面片：绕 X +90°（法线朝 -Y）、抬到 `height`，并按盖面用途打标记。 */
function attachCapMesh(
  context: WallCapContext,
  geometry: THREE.BufferGeometry,
  material: WallCapMaterial,
  height: number,
  facing: WallCapFacing,
  renderOrder: number,
) {
  const capMesh = new THREE.Mesh(geometry, material)
  capMesh.rotation.x = Math.PI / 2
  capMesh.position.y = height + (facing === 'up' ? 0.0005 : -0.0005)
  capMesh.userData.reflectionRole = 'wall'
  capMesh.userData.wallCapFacing = facing
  // 盖面属于墙：不显式声明的话，`classifyReceiverKind` 会沿祖先读到 `modelLayer = 'architecture'`，落到 `furniture` 受光体 —— 吃 `furnitureGain`而不是墙的`wallGain`，于是同一段墙的顶面永远比立面亮一档，看起来像另贴了一条白边。
  capMesh.userData.regionReceiverKind = 'wall'
  capMesh.castShadow = false
  // 过梁底面（`facing === 'down'`）是朝下的，柜体/窗框的影子落上去才有「洞口进深」；顶盖朝上，收不收阴影无所谓，但两边共用一份材质与程序，一起打开更省一次分支。
  capMesh.receiveShadow = true
  capMesh.renderOrder = renderOrder
  context.deps.isEmbeddedStage && material.transparent && (material.forceSinglePass = true)
  context.deps.sceneRootNode.add(capMesh)
}

/** 在 `height` 处铺一层盖面。面片本身是 `ShapeGeometry`（法线 +Z），绕 X 轴 +90° 之后法线朝 **-Y**；材质是 `DoubleSide`，所以 `up` / `down` 的差别只在高度 epsilon 与压暗，不在朝向 —— 保持与原顶盖完全一致的朝向，避免改变既有观感。 */
function buildWallCapSurface(
  context: WallCapContext,
  {
    loops,
    height,
    color,
    opacity,
    options = {},
    facing,
  }: {
    loops: WallCapLoop[][]
    height: number
    color: number
    opacity: number
    options?: WallTopSurfaceOptions
    facing: WallCapFacing
  },
) {
  if (!isWallPartVisible(facing === 'up' ? 'top' : 'soffit') || !loops.length) return
  const { shapes, unionValid } = context.resolveShapes(loops)
  if (!shapes.length) return
  const resolvedOptions = resolveCapRenderOptions(options, unionValid, opacity),
    capGeometry = mergeCapGeometries(shapes)
  if (!capGeometry) return
  const capMaterial = context.createMaterial(color, opacity, resolvedOptions)
  attachCapMesh(context, capGeometry, capMaterial, height, facing, resolvedOptions.renderOrder ?? 4)
}

/** 墙顶盖面（wall top）材质。 */

/** 墙面运行时方案是否走专用墙面着色器（`?wall-trial=shader`）。 */
function isWallTrialShaderEnabled(deps: StudioWallsDeps) {
  return (
    deps.isEmbedStageMode &&
    (new URLSearchParams(window.location.search).get('wall-trial') ?? deps.defaultWallRuntimeProfile)
      .split(',')
      .includes('shader')
  )
}

function resolveFilmOpacity(wallTopOpacity: number) {
  return wallFilmOpacity(wallTopOpacity)
}

function resolveEmissiveIntensity(wallTopOptions: WallSurfaceMaterialOptions, warmWood: boolean) {
  if (wallTopOptions.emissiveIntensity) return wallTopOptions.emissiveIntensity * 0.3
  return wallEmissiveIntensity(warmWood)
}

/** 深度 / 多边形偏移：不透明时按标准深度写入，半透明时只写更近的片元并轻微偏移。 */
function resolveDepthSettings(wallTopOptions: WallSurfaceMaterialOptions, isWallTopOpaque: boolean) {
  const depthFunc = isWallTopOpaque ? THREE.LessEqualDepth : THREE.LessDepth
  return {
    depthWrite: wallTopOptions.depthWrite ?? isWallTopOpaque,
    depthFunc: wallTopOptions.depthFunc ?? depthFunc,
    polygonOffset: wallTopOptions.polygonOffset === true,
    polygonOffsetFactor: wallTopOptions.polygonOffsetFactor ?? -2,
    polygonOffsetUnits: wallTopOptions.polygonOffsetUnits ?? -4,
  }
}

export function createWallTopMaterial(
  deps: StudioWallsDeps,
  wallTopBaseColor: number,
  wallTopOpacity: number,
  wallTopOptions: WallSurfaceMaterialOptions = {},
) {
  const isPolygonOffset = wallTopOptions.polygonOffset === true,
    warmWood = deps.backgroundSettings().warmWood && !isPolygonOffset,
    isWallTopOpaque = wallTopOpacity >= 0.999,
    wallTopTint = new THREE.Color(wallTopOptions.topColor ?? wallTopBaseColor)
  if (isWallTrialShaderEnabled(deps) && !isPolygonOffset) wallTopTint.multiplyScalar(1.2)
  const wallTopMaterial = new THREE.MeshStandardMaterial({
    ...resolveDepthSettings(wallTopOptions, isWallTopOpaque),
    color: wallTopTint,
    roughness: 0.76,
    metalness: 0,
    transparent: !isWallTopOpaque,
    opacity: wallTopOptions.topOpacity ?? (isWallTopOpaque ? 1 : resolveFilmOpacity(wallTopOpacity)),
    side: THREE.DoubleSide,
    emissive: wallTopOptions.emissive ?? wallTopOptions.topColor ?? wallTopBaseColor,
    // `createWallTopMaterial`：暖木 0.38 / 冷色 0.08，但那一档只对专用墙面着色器成立。物理材质这条路墙顶要跟侧面 `wallEmissiveIntensity` 齐平：写 0.08 会比墙面暗一档，俯视时整圈墙像被啃掉边；写回 0.30 又会被均匀底色把灯光洗平。
    emissiveIntensity: resolveEmissiveIntensity(wallTopOptions, warmWood),
  })
  if (!isPolygonOffset) wallTopMaterial.userData.environmentWallTop = true
  return wallTopMaterial
}

/** 墙体构件族：轮廓路径 → 带洞形状 → 侧 / 顶材质 → 分段墙带 → 顶面 → 接触阴影，最后 `buildInteriorScene` 把它们串成完整室内场景。`addArchitectureMesh` / `addWindowFrames` 已是宿主上的薄转发器，这里按函数值注入，避免重复装配盒子网格缓存。 */

/** 窗玻璃 / 窗框的通用网格选项。 */
const WINDOW_GLASS_MESH_OPTIONS = {
  rounded: false,
  transparent: true,
  opacity: 0.2,
  depthWrite: false,
  side: THREE.DoubleSide,
  roughness: 0.08,
  metalness: 0.04,
  castShadow: false,
  renderOrder: 6,
}

/** 窗框网格选项（金属感、不投影、不接收阴影）。 */
const WINDOW_FRAME_MESH_OPTIONS = {
  rounded: false,
  metalness: 0.15,
  castShadow: false,
  receiveShadow: false,
}

/** 金属件网格选项（门五金 / 栏杆立杆与扶手共用：同一套金属观感）。 */
const METAL_PART_MESH_OPTIONS = {
  rounded: false,
  metalness: 0.58,
  roughness: 0.24,
  castShadow: false,
  receiveShadow: false,
}

/** 墙体构件族的外部状态（只读：本族不写入任何外部可变绑定）。 */
interface StudioWallsDeps {
  activeFloorId: any
  addArchitectureMesh: any
  addWindowFrames: any
  backgroundSettings: any
  cachedWallJoinExtensions: any
  createSelectionRef: any
  defaultWallRuntimeProfile: any
  doorPartDisplayColor: any
  doorPartMeshOptions: any
  doorPartThemeColor: any
  geometryCacheHandle: any
  isEmbedStageMode: any
  isEmbeddedStage: any
  lampsLayerIndex: any
  resolveDoorPartMaterials: any
  sceneRootNode: any
  sceneStyle: any
  studioState: any
  floorRegions?: any[]
  wallOpacityValue: any
}

export function createOutlinePath(_deps: StudioWallsDeps, outlineShapeConstructor: any, outlinePointList: any) {
  const outlinePath = new outlineShapeConstructor()
  return (
    outlinePointList.forEach((outlinePoint: any, outlinePointIndex: any) => {
      outlinePointIndex === 0
        ? outlinePath.moveTo(outlinePoint.x, outlinePoint.y)
        : outlinePath.lineTo(outlinePoint.x, outlinePoint.y)
    }),
    outlinePath.closePath(),
    outlinePath
  )
}

export function buildShapesWithHoles(deps: StudioWallsDeps, polygonLoopList: any) {
  const outerLoopEntries: any[] = [],
    holeLoopQueue: any[] = []
  for (const polygonLoop of polygonLoopList) {
    const polygonLoopArea = polygonArea(polygonLoop)
    polygonLoopArea > 0
      ? outerLoopEntries.push({
          loop: polygonLoop,
          area: polygonLoopArea,
          holes: [] as any[],
        })
      : polygonLoopArea < 0 && holeLoopQueue.push(polygonLoop)
  }
  if (!outerLoopEntries.length)
    for (const reversedPolygonLoop of holeLoopQueue.splice(0)) {
      const reverse = [...reversedPolygonLoop].reverse()
      outerLoopEntries.push({
        loop: reverse,
        area: Math.abs(polygonArea(reverse)),
        holes: [] as any[],
      })
    }
  for (const pendingHoleLoop of holeLoopQueue) {
    const containingOuterEntry = outerLoopEntries
      .filter((candidateOuterEntry) => pointInPolygon(pendingHoleLoop[0], candidateOuterEntry.loop, 0.000001))
      .sort((firstAreaEntry, secondAreaEntry) => firstAreaEntry.area - secondAreaEntry.area)[0]
    containingOuterEntry && containingOuterEntry.holes.push(pendingHoleLoop)
  }
  return outerLoopEntries.map((outerLoopEntry) => {
    const outerLoopOutline = createOutlinePath(deps, THREE.Shape, outerLoopEntry.loop)
    for (const holeLoopShapeSource of outerLoopEntry.holes)
      outerLoopOutline.holes.push(createOutlinePath(deps, THREE.Path, holeLoopShapeSource))
    return outerLoopOutline
  })
}

export function createSceneWallSideMaterial(
  deps: StudioWallsDeps,
  wallSideColor: any,
  wallSideOpacity: any,
  wallSideOptions: WallSurfaceMaterialOptions = {},
) {
  const warmWood = deps.backgroundSettings().warmWood && wallSideOptions.polygonOffset !== true,
    isWallSideOpaque = wallSideOpacity >= 0.999,
    alphaWallBand = deps.isEmbedStageMode && !isWallSideOpaque,
    wallSideMaterial = createWallSideMaterial(
      THREE,
      {
        color: wallSideColor,
        roughness: WALL_SURFACE_FINISH.roughness,
        metalness: WALL_SURFACE_FINISH.metalness,
        clearcoat: WALL_SURFACE_FINISH.clearcoat,
        clearcoatRoughness: WALL_SURFACE_FINISH.clearcoatRoughness,
        // 半透明只由 opacity 表达。`transmission` 哪怕只有 0.012 也会让 three 编译`USE_TRANSMISSION`、每帧多跑一遍透射采样（还要一张背景缓冲），而视觉上与「alpha 混合」几乎没有区别 —— 编辑器里那 1.2% 的透射纯属付费看噪点。
        transmission: 0,
        thickness: 0.1,
        ior: 1.22,
        transparent: !isWallSideOpaque,
        opacity: wallSideOpacity,
        depthWrite: wallSideOptions.depthWrite ?? isWallSideOpaque,
        depthFunc: wallSideOptions.depthFunc ?? (isWallSideOpaque ? THREE.LessEqualDepth : THREE.LessDepth),
        polygonOffset: wallSideOptions.polygonOffset === true,
        polygonOffsetFactor: wallSideOptions.polygonOffsetFactor ?? -2,
        polygonOffsetUnits: wallSideOptions.polygonOffsetUnits ?? -4,
        side: THREE.DoubleSide,
        emissive: wallSideOptions.emissive ?? wallSideColor,

        emissiveIntensity: wallSideOptions.emissiveIntensity ?? wallEmissiveIntensity(warmWood),
      },
      wallSideOptions.polygonOffset !== true,
      deps.isEmbedStageMode && typeof window < 'u'
        ? (new URLSearchParams(window.location.search).get('wall-trial') ?? deps.defaultWallRuntimeProfile)
        : '',
      warmWood,
    )
  return ((wallSideMaterial.userData.alphaWallBand = alphaWallBand), wallSideMaterial)
}

function createHiddenBasicMaterial(_deps: StudioWallsDeps) {
  const hiddenBasicMaterial = new THREE.MeshBasicMaterial()
  return ((hiddenBasicMaterial.visible = false), hiddenBasicMaterial)
}
/** 墙带的两个「按上下文补默认值」：竖向渐变的归一化基准 + 并集失败时的深度兜底。抽出来是为了 `buildWallBandMesh` 别继续变长 —— 它已经 80 行上下，每加一个默认值都会把圈复杂度和函数长度一起顶过门禁。 */
function resolveWallBandRenderOptions(
  deps: StudioWallsDeps,
  wallBandOptions: WallBandOptions,
  wallBandOpacity: number,
  unionValid: boolean,
) {
  const heightSpan = Math.max(Number(wallBandOptions.heightSpan) || 0, 0) || deps.studioState.settings.wallHeight,
    options =
      !unionValid && wallBandOpacity < 0.999 && wallBandOptions.depthWrite === undefined
        ? { ...wallBandOptions, depthWrite: true, depthFunc: THREE.LessDepth }
        : wallBandOptions
  return { heightSpan, options }
}

function buildWallBandMesh(
  deps: StudioWallsDeps,
  wallBandLoopList: any,
  wallBandBaseHeight: any,
  wallBandTopHeight: any,
  wallBandColor: any,
  wallBandOpacity: any,
  wallBandOptions: WallBandOptions = {},
) {
  if (!wallBandLoopList.length || wallBandTopHeight - wallBandBaseHeight <= 0.000001 || !isWallPartVisible('side'))
    return
  const validatedWallBandLoops = wallUnion.cachedWallUnionLoops(deps, wallBandLoopList),
    hasValidWallBandLoops = validatedWallBandLoops.length > 0,
    bandShapes = buildShapesWithHoles(deps, hasValidWallBandLoops ? validatedWallBandLoops : wallBandLoopList),
    { heightSpan: wallBandHeightSpan, options: resolvedWallBandOptions } = resolveWallBandRenderOptions(
      deps,
      wallBandOptions,
      wallBandOpacity,
      hasValidWallBandLoops,
    )
  for (const wallBandShape of bandShapes) {
    // 转角压暗不能只给专用墙面着色器算：物理材质这条路只有墙根渐变，长墙从上到下一条亮度带、转角没有暗边，整圈墙像折纸板。`polygonOffset`（装饰墙带）排除，避免叠加两次。
    const usesCornerDistance = wallBandOptions.polygonOffset !== true,
      extractPoints = wallBandShape.extractPoints(1),
      buildWallBandGeometry = () => {
        const extrudedGeometry = new THREE.ExtrudeGeometry(wallBandShape, {
          depth: wallBandTopHeight - wallBandBaseHeight,
          bevelEnabled: false,
          steps: 1,
          curveSegments: 1,
        })
        return (
          setWallGradientHeight(THREE, extrudedGeometry, 'z', wallBandTopHeight, -1, wallBandHeightSpan),
          usesCornerDistance &&
            setWallCornerDistances(THREE, extrudedGeometry, [extractPoints.shape, ...extractPoints.holes]),
          assignArcWallBandUVs(
            THREE,
            extrudedGeometry,
            deps.studioState.walls,
            deps.studioState.calibration?.pixelsPerMeter || 100,
          ),
          extrudedGeometry
        )
      },
      wallBandGeometry = deps.geometryCacheHandle
        ? deps.geometryCacheHandle.geometry(
            THREE,
            'wall-band',
            [
              extractPoints,
              wallBandBaseHeight,
              wallBandTopHeight,
              wallBandHeightSpan,
              usesCornerDistance,
              (deps.studioState.walls || []).map((wall: any) => [
                wall.id,
                wall.arcBulge || 0,
                wall.start?.x,
                wall.start?.y,
                wall.end?.x,
                wall.end?.y,
                wall.thickness,
              ]),
            ],
            buildWallBandGeometry,
          )
        : buildWallBandGeometry()
    const hiddenWallBandMaterial = createHiddenBasicMaterial(deps),
      wallBandMaterial = createSceneWallSideMaterial(deps, wallBandColor, wallBandOpacity, resolvedWallBandOptions),
      wallBandMesh = new THREE.Mesh(wallBandGeometry, [hiddenWallBandMaterial, wallBandMaterial])
    wallBandGeometry.attributes.hbArcUV && enableArcSurfaceMaterial(wallBandMaterial)
    // 材质主题槽位：墙体是「室内墙面／横梁／立柱」这一槽。标在材质上，共享材质的多个网格只会被套用一次（见 material-theme-batches）。
    tagMaterialThemeSlot(wallBandMaterial, 'wall')
    wallBandMesh.userData.hbMergeWallBand =
      wallBandOptions.polygonOffset !== true && (wallBandOptions.renderOrder ?? 4) === 4
    wallBandMesh.userData.reflectionRole = 'wall'
    // 区域光照的受光体类型必须显式声明：墙带是「薄 + 高」的盒子（厚 0.15 < 0.18、高 2.8 > 1.5），正好命中包围盒启发式里「地面」那条判据，整圈墙被当成地面受光体 —— 吃 floorGain 而不是wallGain，也拿不到墙面朝向补偿，轻量柔光下整面墙一个亮度。合并墙带路径本来就写了 'wall'。
    wallBandMesh.userData.regionReceiverKind = 'wall'
    wallBandMesh.rotation.x = Math.PI / 2
    wallBandMesh.position.y = wallBandTopHeight
    wallBandMesh.castShadow = wallBandOptions.castShadow === true
    wallBandOptions.lightOccluder && wallBandMesh.layers.set(deps.lampsLayerIndex)
    // 区域灯（轻量柔光）没有阴影图，靠这个标记从墙带里取墙体线段做遮挡。
    wallBandMesh.userData.lightOccluder = wallBandOptions.lightOccluder === true
    // 墙面必须吃阴影：现实里白天的窗光、家具影、人的影子都会落在墙上，夜晚吊灯的光被柜体挡住的那一块也靠这张阴影图。别按「墙不透明」开关（默认 0.36 永远到不了不透明）：那会让墙成为唯一不接收阴影的受体，整面墙平得像贴图。
    wallBandMesh.receiveShadow = wallBandOptions.receiveShadow ?? true
    wallBandMesh.renderOrder = wallBandOptions.renderOrder ?? 4
    // 半透明合并墙带：每帧按相机侧重排三角形顺序。不能只在创作态启用（`deps.isEmbedStageMode ||`）：运行态舞台沿用固定顺序时，站在墙背面看，近侧墙被远侧墙抢先画，整面墙糊成一层雾。
    prepareWallSideOrder(THREE, wallBandMesh)
    deps.sceneRootNode.add(wallBandMesh)
  }
}

/** 盖面上下文：并集缓存 + 带洞形状 + 墙顶材质。顶盖与过梁底面共用同一份。 */
function createWallCapBuilder(deps: StudioWallsDeps) {
  return createWallCapContext(
    deps,
    (capLoops: WallCapLoop[][]) => {
      const validatedLoops = wallUnion.cachedWallUnionLoops(deps, capLoops),
        usesUnionLoops = validatedLoops.length > 0
      return {
        shapes: buildShapesWithHoles(deps, usesUnionLoops ? validatedLoops : capLoops),
        unionValid: usesUnionLoops,
      }
    },
    (capColor: number, capOpacity: number, capOptions: WallTopSurfaceOptions) =>
      tagMaterialThemeSlot(createWallTopMaterial(deps, capColor, capOpacity, capOptions), 'wallTop'),
  )
}

export function expandPolygonOutward(_deps: StudioWallsDeps, polygonPointList: any, outwardOffset: any) {
  const reduce = polygonPointList.reduce(
    (accumulatedPoint: any, offsetPointEntry: any) => ({
      x: accumulatedPoint.x + offsetPointEntry.x / polygonPointList.length,
      y: accumulatedPoint.y + offsetPointEntry.y / polygonPointList.length,
    }),
    {
      x: 0,
      y: 0,
    },
  )
  return polygonPointList.map((polygonPoint: any) => {
    const pointDeltaX = polygonPoint.x - reduce.x,
      pointDeltaY = polygonPoint.y - reduce.y,
      pointDistance = Math.max(Math.hypot(pointDeltaX, pointDeltaY), 0.000001)
    return {
      x: polygonPoint.x + (pointDeltaX / pointDistance) * outwardOffset,
      y: polygonPoint.y + (pointDeltaY / pointDistance) * outwardOffset,
    }
  })
}

export function createWallContactShadowGeometry(
  deps: StudioWallsDeps,
  wallPolygonList: any,
  contactShadowHeight: any,
  levels: any = null,
) {
  const expandedPolygonLoops = wallPolygonList.map((wallPolygon: any) =>
      expandPolygonOutward(deps, wallPolygon, 0.028),
    ),
    courtyardBaseLoops = deps.sceneRootNode.userData?.courtyardBaseLoops || [],
    layerEntries: Array<{ shape: any; offset: number }> = levels
      ? [...wallContactLayers(expandedPolygonLoops, levels, courtyardBaseLoops)].flatMap(([layerOffset, layerLoops]) =>
          buildShapesWithHoles(deps, layerLoops).map((layerShape: any) => ({
            shape: layerShape,
            offset: layerOffset,
          })),
        )
      : expandedPolygonLoops.map((expandedPolygon: any) => ({
          shape: createOutlinePath(
            deps,
            THREE.Shape,
            polygonArea(expandedPolygon) >= 0 ? expandedPolygon : [...expandedPolygon].reverse(),
          ),
          offset: 0,
        }))
  if (!layerEntries.length) return new THREE.BufferGeometry()
  const layerGeometries = layerEntries.map(({ shape, offset }) => {
      const layerGeometry = new THREE.ShapeGeometry(shape)
      return (
        layerGeometry.rotateX(Math.PI / 2),
        layerGeometry.translate(0, contactShadowHeight, 0),
        offset && layerGeometry.translate(0, offset, 0),
        layerGeometry
      )
    }),
    mergedContactGeometry = mergeGeometries(layerGeometries)
  for (const disposableGeometry of layerGeometries) disposableGeometry.dispose()
  return mergedContactGeometry || new THREE.BufferGeometry()
}

function createWallContactShadowMesh(
  deps: StudioWallsDeps,
  wallPolygonList: any,
  contactShadowHeight: any,
  levels: any = null,
) {
  if (!wallPolygonList.length || isWallTrialShaderEnabled(deps)) return
  const contactGeometry = createWallContactShadowGeometry(deps, wallPolygonList, contactShadowHeight, levels)
  if (!contactGeometry) return
  const wallContactShadowMesh = new THREE.Mesh(
    contactGeometry,
    new THREE.MeshBasicMaterial({
      color: 527122,
      transparent: true,
      opacity: 0.052,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -4,
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  )
  wallContactShadowMesh.renderOrder = 1
  wallContactShadowMesh.userData.batchedWallContactShadowCount = wallPolygonList.length
  levels &&
    Object.assign(wallContactShadowMesh.userData, {
      levelContactPolygons: wallPolygonList,
      contactY: contactShadowHeight,
    })
  wallContactShadowMesh.userData.exportRole = 'background'
  wallContactShadowMesh.visible = deps.sceneStyle !== 'warm-wood'
  deps.sceneRootNode.add(wallContactShadowMesh)
}

export function buildInteriorScene(
  deps: StudioWallsDeps,
  {
    ppm: interiorPixelsPerMeter,
    toWorld: interiorToWorld,
    floorSurfaceY: interiorFloorSurfaceY,
    floorPolygons: interiorFloorPolygons,
    levels: interiorLevels = null,
  }: any,
) {
  const floorRegionList = deps.floorRegions || [],
    regionsHaveLevels = floorRegionList.some((region: any) => region?.levelCm),
    floorLayout =
      interiorLevels ??
      (regionsHaveLevels
        ? layoutFromRegions(
            floorRegionList.map((region: any) => ({
              ...region,
              outline: (region.outline || []).map((point: any) => {
                const worldPoint = interiorToWorld(point)
                return { x: worldPoint.x, y: worldPoint.z }
              }),
              holes: (region.holes || []).map((hole: any[]) =>
                hole.map((point: any) => {
                  const worldPoint = interiorToWorld(point)
                  return { x: worldPoint.x, y: worldPoint.z }
                }),
              ),
            })),
          )
        : null),
    hasFloorLevels = Boolean(interiorLevels) || regionsHaveLevels,
    planPointToMeters = interiorToWorld,
    backgroundSettingsSnapshot = deps.backgroundSettings(),
    activeFloorId = typeof deps.activeFloorId == 'string' ? deps.activeFloorId : '',
    buildInteriorSceneIsEmbeddedStage =
      typeof window < 'u' && window.location.pathname === '/api/v1/modules/interaction3d/stage.html',
    /** 门扇朝哪边开要用「屋里在哪侧」来判断（`doorInteriorSide`）：拿 `createFloorWorldMapper` 已经算好的楼层多边形，没有就按墙自己闭合一遍。只在嵌入式舞台（运行态）需要，编辑器里门不动。 */
    doorFloorPolygons = buildInteriorSceneIsEmbeddedStage
      ? (interiorFloorPolygons ?? closedWallFloorPolygons(deps.studioState.walls, 1))
      : [],
    resolveDoorMaterialType = (rawDoorType: any) =>
      rawDoorType === 'entry' || rawDoorType === 'entry-child-mother'
        ? 'entry'
        : rawDoorType === 'solid'
          ? 'wood'
          : rawDoorType === 'double'
            ? 'double'
            : rawDoorType === 'glass'
              ? 'glass'
              : rawDoorType === 'sliding-glass'
                ? 'sliding'
                : rawDoorType === 'roller-shutter'
                  ? 'roller'
                  : 'static',
    existingChildSet = new Set(deps.sceneRootNode.children),
    cornerOpeningCutsByWall = cornerWallOpeningCuts(deps.studioState, interiorPixelsPerMeter),
    doorThresholdByKey = new Map<string, number>(),
    floorOpenings = [
      ...deps.studioState.windows,
      ...deps.studioState.doors.map((doorEntry: any) => {
        const doorWall = deps.studioState.walls.find((candidateWall: any) => candidateWall.id === doorEntry.wallId),
          doorThresholdOffset =
            hasFloorLevels && doorWall && floorLayout
              ? threshold(floorLayout, doorWall, doorEntry, interiorPixelsPerMeter, planPointToMeters)
              : 0
        hasFloorLevels && doorThresholdByKey.set('door:' + doorEntry.id, doorThresholdOffset)
        return {
          ...doorEntry,
          sill: doorThresholdOffset,
        }
      }),
      ...deps.studioState.railings.map((railingEntry: any) => {
        const railingWall = deps.studioState.walls.find(
          (candidateWall: any) => candidateWall.id === railingEntry.wallId,
        )
        return {
          ...railingEntry,
          sill: 0,
          height: railingWall?.height || deps.studioState.settings.wallHeight,
        }
      }),
      /** 排气扇是场景条目而非洞口集合，洞口由自身位置 + 墙体反推（84% 真洞）。 */
      ...collectExhaustFanOpenings(
        deps.studioState.items,
        deps.studioState.walls,
        interiorPixelsPerMeter,
        deps.studioState.settings.wallHeight,
      ).map((exhaustOpeningEntry) => exhaustOpeningEntry.installation.opening),
      ...[...cornerOpeningCutsByWall.values()].flat(),
    ],
    wallVolumes: WallVolumeSlice[] = [],
    wallVolumeKeySet = new Set(),
    wallJoinExtensions = deps.cachedWallJoinExtensions(interiorPixelsPerMeter)
  const sampledInteriorWalls = sampledWalls(
    { ...deps.studioState, walls: deps.studioState.walls },
    interiorPixelsPerMeter,
  )
  for (const currentWall of sampledInteriorWalls) {
    const wallOpacity =
        deps.wallOpacityValue ??
        (currentWall.opacity === null || currentWall.opacity === undefined
          ? deps.studioState.settings.wallOpacity
          : clamp(finite(currentWall.opacity, deps.studioState.settings.wallOpacity), 0, 1)),
      wallBottomOffset = hasFloorLevels
        ? wallBottom(floorLayout, currentWall, interiorPixelsPerMeter, planPointToMeters)
        : 0,
      wallOpenings = wallBottomOffset
        ? floorOpenings.map((wallOpening: any) => ({
            ...wallOpening,
            sill: (wallOpening.sill || 0) - wallBottomOffset,
          }))
        : floorOpenings
    for (const wallSolidPiece of wallSolidPieces(
      currentWall,
      wallOpenings,
      interiorPixelsPerMeter,
      currentWall.height - wallBottomOffset,
    )) {
      const spanFootprint = buildWallSpanFootprint(
        currentWall,
        wallSolidPiece,
        interiorPixelsPerMeter,
        interiorToWorld,
        wallJoinExtensions[currentWall.id],
      )
      if (!spanFootprint) continue
      const sliceBottom = wallBottomOffset
          ? wallSolidPiece.bottom + wallBottomOffset + (wallSolidPiece.bottom === 0 ? interiorFloorSurfaceY : 0)
          : wallSolidPiece.bottom,
        sliceTop = wallBottomOffset ? wallSolidPiece.top + wallBottomOffset : wallSolidPiece.top,
        volumeKey = [
          currentWall.id,
          canonicalPolygonKey(spanFootprint, 4),
          sliceBottom.toFixed(5),
          sliceTop.toFixed(5),
          wallOpacity.toFixed(4),
        ].join('|')
      wallVolumeKeySet.has(volumeKey) ||
        (wallVolumeKeySet.add(volumeKey),
        wallVolumes.push({
          wallId: currentWall.id,
          footprint: spanFootprint,
          bottom: sliceBottom,
          top: sliceTop,
          opacity: wallOpacity,
          wallHeight: currentWall.height,
        }))
    }
  }
  const wallLevels = [
    ...new Set(
      wallVolumes
        .flatMap((flatWallVolume) => [flatWallVolume.bottom, flatWallVolume.top])
        .map((wallLevelNumber) => wallLevelNumber.toFixed(6)),
    ),
  ]
    .map(Number)
    .sort((firstWallLevel, secondWallLevel) => firstWallLevel - secondWallLevel)
  createWallContactShadowMesh(
    deps,
    wallVolumes
      .filter((bottomWallVolume) => bottomWallVolume.bottom <= 0.000001)
      .map((lowWallVolume) => lowWallVolume.footprint),
    interiorFloorSurfaceY + 0.0025,
    hasFloorLevels ? floorLayout : null,
  )
  /** 按高度层画墙：每层一次性交给 `buildWallLevelLayers`（墙带 / 顶盖 / 过梁底面 / 选中高亮层都在那边）。这里只负责「层从哪来、层间顺序」。 */
  const wallLevelContext: WallLevelContext = {
    deps,
    capBuilder: createWallCapBuilder(deps),
    buildBand: buildWallBandMesh,
    tint: backgroundSettingsSnapshot,
    wallVolumes,
    floorSurfaceY: interiorFloorSurfaceY,
  }
  wallLevels
    .slice(0, -1)
    .forEach((lowerWallLevel, wallLevelIndex) =>
      buildWallLevelLayers(wallLevelContext, lowerWallLevel, wallLevels[wallLevelIndex + 1]),
    )
  for (const openingWall of sampledInteriorWalls) {
    const openingWallDeltaX = openingWall.end.x - openingWall.start.x,
      openingWallDeltaZ = openingWall.end.y - openingWall.start.y,
      openingWallLength = Math.hypot(openingWallDeltaX, openingWallDeltaZ)
    if (!openingWallLength) continue
    let openingWallAngle = -Math.atan2(openingWallDeltaZ, openingWallDeltaX)
    for (const currentWindow of deps.studioState.windows.filter(
      (buildInteriorSceneWindowCandidate: any) => buildInteriorSceneWindowCandidate.wallId === openingWall.id,
    )) {
      const windowPositionT = clampWindowT(openingWall, currentWindow, interiorPixelsPerMeter),
        windowCenterPlanPoint = pointOnWall(openingWall, windowPositionT),
        windowWorldPoint = interiorToWorld(windowCenterPlanPoint),
        windowGroup = new THREE.Group()
      if (isArcWall(openingWall)) {
        const tangent = wallTangentAt(openingWall, windowPositionT)
        openingWallAngle = -Math.atan2(tangent.y, tangent.x)
      }
      windowGroup.position.set(windowWorldPoint.x, 0, windowWorldPoint.z)
      windowGroup.rotation.y = openingWallAngle
      const windowWidth = Math.min(currentWindow.width, wallLengthMeters(openingWall, interiorPixelsPerMeter)),
        windowSillHeight = clamp(currentWindow.sill, 0, openingWall.height),
        windowHeight = Math.min(currentWindow.height, openingWall.height - windowSillHeight)
      const arcWindow = isArcWall(openingWall)
        ? createArcWindowFactory(
            openingWall,
            interiorPixelsPerMeter,
            windowPositionT,
            isCustomWindow(currentWindow) ? (currentWindow.windowDesign?.wallDirection ?? 1) : 1,
          )
        : null
      if (arcWindow) {
        const world = interiorToWorld(arcWindow.point)
        windowGroup.position.set(world.x, 0, world.z)
        windowGroup.rotation.y = arcWindow.yaw
      }
      if (isCustomWindow(currentWindow)) {
        // 自定义窗型：走向由设计里的 wallDirection 决定，朝内开就要把整组掉个头。
        if (currentWindow.windowDesign?.wallDirection === -1) windowGroup.rotation.y += Math.PI
        const customWindowAccent = deps.createSelectionRef('window', currentWindow.id)
          ? backgroundSettingsSnapshot.accent
          : materialThemeSlotColorOr(
              'metalFrame',
              backgroundSettingsSnapshot.windowFrame ?? backgroundSettingsSnapshot.furniture,
              backgroundSettingsSnapshot,
            )
        try {
          addCustomWindow({
            group: windowGroup,
            window: currentWindow,
            width: windowWidth,
            height: windowHeight,
            sill: windowSillHeight,
            style: backgroundSettingsSnapshot,
            frameColor: customWindowAccent,
            addBoxes: deps.addArchitectureMesh,
            // 外框深度同样按墙厚收口，否则自定义窗还是一条缝。
            frameDepth: openingFrameDepth(openingWall.thickness),
            // 运行态要能开合；编辑器里保持静态，减少 draw call 也避免误触。
            animated: buildInteriorSceneIsEmbeddedStage,
            arc: arcWindow,
            staticFrameFloor: buildInteriorSceneIsEmbeddedStage && arcWindow ? activeFloorId : null,
          })
        } catch (customWindowError) {
          // 设计不合法时整层楼不能跟着消失：退回普通窗，让用户还能选中重画。
          console.warn('[studio] 自定义窗型构建失败，回退普通窗', currentWindow.id, customWindowError)
          windowGroup.clear()
          const fallbackParts = windowGeometryParts(
            windowWidth,
            windowHeight,
            windowSillHeight,
            currentWindow.hasDivider !== false,
            openingWall.thickness,
          )
          if (!fallbackParts) continue
          deps.addArchitectureMesh(
            windowGroup,
            arcWindow ? arcWindow.geometry(fallbackParts.glass) : fallbackParts.glass,
            backgroundSettingsSnapshot.glass,
            WINDOW_GLASS_MESH_OPTIONS,
          )
          deps.addArchitectureMesh(
            windowGroup,
            arcWindow ? arcWindow.geometry(fallbackParts.frames) : fallbackParts.frames,
            customWindowAccent,
            WINDOW_FRAME_MESH_OPTIONS,
          )
        }
        if (buildInteriorSceneIsEmbeddedStage) {
          // 运行期按窗扇绑定选中：每个可动件都要能被 `window:<id>:<sash>` 找到。
          if (!arcWindow)
            windowGroup.userData.windowOutline = {
              width: windowWidth,
              height: windowHeight,
              sill: windowSillHeight,
            }
          windowGroup.traverse((windowNode: any) => {
            if (!windowNode.userData.windowSashId) return
            const sashId = windowNode.userData.windowSashId
            const groupId = windowNode.userData.windowGroupId
            if (arcWindow) windowNode.userData.arcWindowSash = true
            Object.assign(windowNode.userData, {
              environmentModelId: windowModelId(currentWindow.id, groupId || sashId),
              environmentFloorId: activeFloorId,
              environmentModelType: 'window',
              editorModelId: windowModelId(currentWindow.id, groupId || sashId),
              editorFloorId: activeFloorId,
            })
          })
        }
        deps.sceneRootNode.add(windowGroup)
        continue
      }
      const windowParts = windowGeometryParts(
        windowWidth,
        windowHeight,
        windowSillHeight,
        currentWindow.hasDivider !== false,
        openingWall.thickness,
      )
      if (!windowParts) continue
      deps.addArchitectureMesh(
        windowGroup,
        arcWindow ? arcWindow.geometry(windowParts.glass) : windowParts.glass,
        backgroundSettingsSnapshot.glass,
        WINDOW_GLASS_MESH_OPTIONS,
      )
      const accent = deps.createSelectionRef('window', currentWindow.id)
        ? backgroundSettingsSnapshot.accent
        : // 「窗框与金属五金」主题槽：窗框是程序化盒子，不在 GLB 材质流水线里，
          // 只能在这里取一次主题色，否则工作台改这一槽窗框完全不动。
          materialThemeSlotColorOr(
            'metalFrame',
            backgroundSettingsSnapshot.windowFrame ?? backgroundSettingsSnapshot.furniture,
            backgroundSettingsSnapshot,
          )
      deps.addArchitectureMesh(
        windowGroup,
        arcWindow ? arcWindow.geometry(windowParts.frames) : windowParts.frames,
        accent,
        WINDOW_FRAME_MESH_OPTIONS,
      )
      windowGroup.userData.optimizationStats = {
        type: windowParts.divided ? 'window-divided' : 'window-plain',
        before: windowParts.divided ? 6 : 5,
        after: 2,
      }
      deps.sceneRootNode.add(windowGroup)
    }
    for (const currentRailing of deps.studioState.railings.filter(
      (buildInteriorSceneRailingCandidate: any) => buildInteriorSceneRailingCandidate.wallId === openingWall.id,
    )) {
      const railingPositionT = clampWindowT(openingWall, currentRailing, interiorPixelsPerMeter),
        railingCenterPlanPoint = pointOnWall(openingWall, railingPositionT),
        railingWorldPoint = interiorToWorld(railingCenterPlanPoint),
        railingGroup = new THREE.Group()
      if (isArcWall(openingWall)) {
        const tangent = wallTangentAt(openingWall, railingPositionT)
        openingWallAngle = -Math.atan2(tangent.y, tangent.x)
      }
      railingGroup.position.set(railingWorldPoint.x, 0, railingWorldPoint.z)
      railingGroup.rotation.y = openingWallAngle
      const railingWidth = Math.min(currentRailing.width, wallLengthMeters(openingWall, interiorPixelsPerMeter)),
        railingHeight = Math.min(currentRailing.height, openingWall.height),
        railingSelectionRef = deps.createSelectionRef('railing', currentRailing.id)
          ? backgroundSettingsSnapshot.accent
          : backgroundSettingsSnapshot.frame,
        railingPostThickness = Math.min(Math.max(railingWidth * 0.012, 0.028), 0.05),
        railingRailInset = 0.08,
        railingClearHeight = Math.max(railingHeight - railingRailInset - railingPostThickness * 1.4, 0.2)
      deps.addArchitectureMesh(
        railingGroup,
        [
          [
            Math.max(railingWidth - railingPostThickness * 2.4, 0.2),
            railingClearHeight,
            0.018,
            0,
            railingRailInset + railingClearHeight * 0.5,
            0,
          ],
        ],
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
      const railingMaterialOptions = METAL_PART_MESH_OPTIONS,
        railingPostCount = Math.max(2, Math.min(16, Math.ceil(railingWidth / 1.5) + 1)),
        railingPostSpans = [[railingWidth, railingPostThickness, 0.055, 0, railingHeight, 0]],
        railingRailSpans: any[] = []
      for (let railingPostIndex = 0; railingPostIndex < railingPostCount; railingPostIndex += 1) {
        const railingPostX = -railingWidth / 2 + (railingWidth * railingPostIndex) / (railingPostCount - 1)
        railingPostSpans.push([railingPostThickness, railingHeight, 0.055, railingPostX, railingHeight * 0.5, 0])
        railingRailSpans.push([
          railingPostThickness * 2,
          railingPostThickness * 0.8,
          0.08,
          railingPostX,
          railingPostThickness * 0.4,
          0,
        ])
      }
      deps.addArchitectureMesh(railingGroup, railingPostSpans, railingSelectionRef, railingMaterialOptions)
      deps.addArchitectureMesh(
        railingGroup,
        railingRailSpans,
        backgroundSettingsSnapshot.furnitureSoft,
        railingMaterialOptions,
      )
      railingGroup.userData.optimizationStats = {
        type: 'glass-railing',
        before: 2 + railingPostCount * 2,
        after: 3,
      }
      deps.sceneRootNode.add(railingGroup)
    }
    for (const currentDoor of deps.studioState.doors.filter(
      (buildInteriorSceneDoorCandidate: any) => buildInteriorSceneDoorCandidate.wallId === openingWall.id,
    )) {
      const doorPositionT = clampWindowT(openingWall, currentDoor, interiorPixelsPerMeter),
        doorCenterPlanPoint = pointOnWall(openingWall, doorPositionT),
        doorWorldPoint = interiorToWorld(doorCenterPlanPoint),
        doorGroup = new THREE.Group(),
        doorThresholdOffset =
          doorThresholdByKey.get('door:' + currentDoor.id) ??
          (hasFloorLevels && floorLayout
            ? threshold(floorLayout, openingWall, currentDoor, interiorPixelsPerMeter, planPointToMeters)
            : 0)
      buildInteriorSceneIsEmbeddedStage &&
        Object.assign(doorGroup.userData, {
          editorModelId: 'door:' + currentDoor.id,
          editorFloorId: activeFloorId,
        })
      if (isArcWall(openingWall)) {
        const tangent = wallTangentAt(openingWall, doorPositionT)
        openingWallAngle = -Math.atan2(tangent.y, tangent.x)
      }
      doorGroup.position.set(doorWorldPoint.x, doorThresholdOffset, doorWorldPoint.z)
      doorGroup.rotation.y = openingWallAngle
      buildInteriorSceneIsEmbeddedStage &&
        ((doorGroup.userData.environmentModelId = 'door:' + currentDoor.id),
        (doorGroup.userData.environmentFloorId = activeFloorId),
        (doorGroup.userData.environmentModelType = 'door'),
        (doorGroup.userData.doorAnimationType = resolveDoorMaterialType(currentDoor.doorType || 'solid')))
      const doorOpenRatio = defaultDoorOpening(currentDoor, buildInteriorSceneIsEmbeddedStage) / 100
      doorGroup.userData.defaultOpening = doorOpenRatio * 100
      const buildInteriorSceneDoorWidth = Math.min(
          currentDoor.width,
          wallLengthMeters(openingWall, interiorPixelsPerMeter),
        ),
        buildInteriorSceneDoorHeight = Math.min(currentDoor.height, openingWall.height - doorThresholdOffset)
      buildInteriorSceneIsEmbeddedStage &&
        Object.assign(doorGroup.userData, doorHingePlacement(currentDoor, buildInteriorSceneDoorWidth), {
          doorInteriorSide: doorInteriorSide(openingWall, currentDoor, doorFloorPolygons, interiorPixelsPerMeter),
        })
      const doorSelection = deps.createSelectionRef('door', currentDoor.id),
        doorType = currentDoor.doorType || 'solid',
        isSolidDoorLeaf = doorType === 'solid' || doorType === 'frame-only',
        doorParts = deps.resolveDoorPartMaterials(currentDoor, backgroundSettingsSnapshot),
        doorPartForRole = (roleName: any) => doorParts[doorMaterialPartRoleFor(doorType, roleName)],
        doorPartColor = (roleName: any) =>
          deps.doorPartDisplayColor(doorPartForRole(roleName), doorSelection, backgroundSettingsSnapshot),
        doorPartOptions = (roleName: any, baseOptions: any) =>
          deps.doorPartMeshOptions(doorPartForRole(roleName), baseOptions),
        doorGlassColor =
          doorParts.glass?.colorValue ?? deps.doorPartThemeColor(doorType, 'glass', backgroundSettingsSnapshot),
        doorLeafMaterialOptions = backgroundSettingsSnapshot.warmWood
          ? {
              emissive: doorPartForRole('door')?.colorValue ?? backgroundSettingsSnapshot.doorLeaf,
              emissiveIntensity: 0.4,
            }
          : {},
        doorLeafThickness = 0.065,
        doorFrameDepth = openingFrameDepth(openingWall.thickness),
        // 门套 / 五金 / 门扇三组网格选项：同一扇门里多处部件共用，逐字内联会让「改一次金属粗糙度要记得改六处」。
        doorTrimMeshOptions = { rounded: false, roughness: 0.5, castShadow: false, receiveShadow: false },
        doorLeafPartMeshOptions = {
          rounded: false,
          roughness: 0.58,
          metalness: 0.1,
          castShadow: false,
          receiveShadow: false,
        },
        doorLeafOptions = {
          rounded: false,
          metalness: 0.08,
          castShadow: false,
          receiveShadow: false,
          ...(isSolidDoorLeaf ? doorLeafMaterialOptions : {}),
        },
        arcDoor = isArcWall(openingWall)
          ? createArcWindowFactory(openingWall, interiorPixelsPerMeter, doorPositionT)
          : null,
        arcDoorLeaves = arcDoor ? arcLeaves(currentDoor, arcDoor.radius) : [],
        addDoorMesh = (parent: any, specs: any, color: any, options: any, skipSplits = true) =>
          deps.addArchitectureMesh(parent, arcDoor ? arcDoor.geometry(specs, 0, skipSplits) : specs, color, options),
        addDoorWindowFrames = (parent: any, openings: any[], frameColor: any, glassColor: any) => {
          if (!arcDoor) {
            deps.addWindowFrames(parent, openings, frameColor, glassColor)
            return
          }
          const frameSpecs: any[] = [],
            glassSpecs: any[] = []
          for (const opening of openings) {
            const inset = Math.min(0.045, opening.width * 0.08, opening.height * 0.04),
              innerWidth = Math.max(opening.width - inset * 2, 0.04),
              innerHeight = Math.max(opening.height - inset * 2, 0.08)
            glassSpecs.push([innerWidth, innerHeight, 0.018, opening.centerX, opening.height / 2, opening.centerZ])
            frameSpecs.push(
              [opening.width, inset, 0.045, opening.centerX, inset / 2, opening.centerZ],
              [opening.width, inset, 0.045, opening.centerX, opening.height - inset / 2, opening.centerZ],
              [
                inset,
                opening.height,
                0.045,
                opening.centerX - opening.width / 2 + inset / 2,
                opening.height / 2,
                opening.centerZ,
              ],
              [
                inset,
                opening.height,
                0.045,
                opening.centerX + opening.width / 2 - inset / 2,
                opening.height / 2,
                opening.centerZ,
              ],
            )
          }
          deps.addArchitectureMesh(parent, arcDoor.geometry(glassSpecs, 0, true), glassColor, {
            rounded: false,
            transparent: true,
            opacity: backgroundSettingsSnapshot.warmWood ? 0.2 : 0.24,
            depthWrite: false,
            side: THREE.DoubleSide,
            roughness: 0.08,
            metalness: backgroundSettingsSnapshot.warmWood ? 0.04 : 0.03,
            castShadow: false,
            receiveShadow: false,
            renderOrder: 7,
          })
          deps.addArchitectureMesh(parent, arcDoor.geometry(frameSpecs, 0, true), frameColor, {
            rounded: false,
            metalness: 0.18,
            roughness: 0.36,
            castShadow: false,
            receiveShadow: false,
          })
        }
      if (arcDoor) {
        const arcDoorWorld = interiorToWorld(arcDoor.point)
        doorGroup.userData.arcDoor = true
        buildInteriorSceneIsEmbeddedStage &&
          (doorGroup.userData.doorOutline = {
            width: buildInteriorSceneDoorWidth,
            height: buildInteriorSceneDoorHeight,
            sill: 0,
            radius: arcDoor.radius,
            sweep: buildInteriorSceneDoorWidth / arcDoor.radius,
          })
        doorGroup.position.set(arcDoorWorld.x, doorThresholdOffset, arcDoorWorld.z)
        doorGroup.rotation.y = arcDoor.yaw
      }
      const doorLeafPanels = [
        [
          doorLeafThickness,
          buildInteriorSceneDoorHeight,
          doorFrameDepth,
          -buildInteriorSceneDoorWidth / 2,
          buildInteriorSceneDoorHeight / 2,
          0,
        ],
        [
          doorLeafThickness,
          buildInteriorSceneDoorHeight,
          doorFrameDepth,
          buildInteriorSceneDoorWidth / 2,
          buildInteriorSceneDoorHeight / 2,
          0,
        ],
        [
          buildInteriorSceneDoorWidth + doorLeafThickness,
          doorLeafThickness,
          doorFrameDepth,
          0,
          buildInteriorSceneDoorHeight,
          0,
        ],
      ]
      if (doorType === 'roller-shutter') {
        const doorSwingSign = currentDoor.swing === -1 ? -1 : 1
        doorLeafPanels.push([
          buildInteriorSceneDoorWidth + doorLeafThickness * 0.6,
          doorLeafThickness * 1.8,
          0.13,
          0,
          buildInteriorSceneDoorHeight - doorLeafThickness * 0.35,
          doorSwingSign * 0.04,
        ])
      }
      if (
        (addDoorMesh(
          doorGroup,
          doorLeafPanels,
          doorPartColor('frame'),
          doorPartOptions('frame', doorLeafOptions),
          false,
        ),
        doorType === 'frame-only')
      ) {
        doorGroup.userData.optimizationStats = {
          type: 'door-frame-only',
          before: 3,
          after: 1,
        }
        deps.sceneRootNode.add(doorGroup)
        continue
      }
      if (arcDoorLeaves.length) {
        const leafHeight = Math.max(buildInteriorSceneDoorHeight - doorLeafThickness / 2, 0.4)
        for (const leaf of arcDoorLeaves) {
          const leafGroup = new THREE.Group(),
            leafOffset = (-leaf.side * leaf.length) / 2
          leafGroup.position.set(leaf.pin.x, 0, leaf.pin.z)
          leafGroup.rotation.y = leaf.yaw + leaf.angle * doorOpenRatio
          doorGroup.add(leafGroup)
          buildInteriorSceneIsEmbeddedStage &&
            Object.assign(leafGroup.userData, {
              doorHingePivot: true,
              doorFixedHinge: true,
              entryDoorPivot: doorType === 'entry',
              doorRestRotation: leafGroup.rotation.y,
              doorClosedRotation: leaf.yaw,
              doorOpenRotation: leaf.angle,
            })
          doorType === 'glass'
            ? addDoorWindowFrames(
                leafGroup,
                [
                  {
                    width: leaf.length,
                    height: leafHeight,
                    centerX: leafOffset,
                    centerZ: 0,
                  },
                ],
                doorPartColor('frame'),
                doorGlassColor,
              )
            : addDoorMesh(
                leafGroup,
                [[leaf.length, leafHeight, leaf.depth, leafOffset, leafHeight / 2, 0]],
                doorPartColor('door'),
                doorPartOptions('door', {
                  ...doorLeafMaterialOptions,
                  rounded: false,
                  roughness: 0.66,
                  castShadow: false,
                  receiveShadow: false,
                }),
                true,
              )
          addDoorMesh(
            leafGroup,
            [-1, 1].map((side) => [
              0.035,
              0.055,
              0.065,
              leafOffset * 1.68,
              buildInteriorSceneDoorHeight * 0.5,
              side * 0.04,
            ]),
            doorPartColor('metal'),
            doorPartOptions('metal', {
              rounded: false,
              metalness: 0.45,
              castShadow: false,
              receiveShadow: false,
            }),
            true,
          )
        }
        doorGroup.userData.optimizationStats = {
          type: 'door-arc-' + doorType,
          before: 7,
          after: 3,
        }
        deps.sceneRootNode.add(doorGroup)
        continue
      }
      if (doorType === 'sliding-glass') {
        const doorLeafMaxHeight = Math.max(buildInteriorSceneDoorHeight - doorLeafThickness * 0.85, 0.4),
          doorLeafMaxWidth = Math.max(buildInteriorSceneDoorWidth * 0.54, 0.28),
          doorHingeSign = currentDoor.hinge === 'right' ? 1 : -1
        for (const slidingPanelSign of [-1, 1]) {
          const slidingPanelGroup = new THREE.Group(),
            slidingPanelOffset = slidingPanelSign * buildInteriorSceneDoorWidth * 0.23,
            slidingPanelRestOffset =
              slidingPanelSign === -doorHingeSign
                ? doorHingeSign * buildInteriorSceneDoorWidth * 0.46 * doorOpenRatio
                : 0
          slidingPanelGroup.position.x = slidingPanelRestOffset
          if (arcDoor) {
            slidingPanelGroup.userData.doorSlideRadius = arcDoor.radius
            setSlidePosition(slidingPanelGroup, slidingPanelGroup.position.x)
          }
          buildInteriorSceneIsEmbeddedStage &&
            Object.assign(slidingPanelGroup.userData, {
              doorSlidePivot: true,
              doorSlideSide: slidingPanelSign,
              doorRestTranslation: arcDoor ? slidingPanelGroup.userData.slideDistance : slidingPanelRestOffset,
              doorSlideTravel: buildInteriorSceneDoorWidth * 0.46,
            })
          doorGroup.add(slidingPanelGroup)
          addDoorWindowFrames(
            slidingPanelGroup,
            [
              {
                width: doorLeafMaxWidth,
                height: doorLeafMaxHeight,
                centerX: slidingPanelOffset,
                centerZ: slidingPanelSign * 0.024,
              },
            ],
            doorPartColor('frame'),
            doorGlassColor,
          )
          const slidingPanelTrackOffset = slidingPanelOffset - slidingPanelSign * doorLeafMaxWidth * 0.36
          addDoorMesh(
            slidingPanelGroup,
            [
              [
                0.026,
                0.15,
                0.055,
                slidingPanelTrackOffset,
                buildInteriorSceneDoorHeight * 0.52,
                slidingPanelSign * 0.052,
              ],
            ],
            doorPartColor('metal'),
            doorPartOptions('metal', {
              rounded: false,
              metalness: 0.5,
              castShadow: false,
              receiveShadow: false,
            }),
            true,
          )
        }
        buildInteriorSceneIsEmbeddedStage &&
          ((doorGroup.userData.doorSlideOpenTranslation = buildInteriorSceneDoorWidth * 0.46),
          (doorGroup.userData.doorSlideClosedTranslation = 0))
        doorGroup.userData.optimizationStats = {
          type: 'door-sliding-glass',
          before: 15,
          after: 5,
        }
        deps.sceneRootNode.add(doorGroup)
        continue
      }
      if (doorType === 'roller-shutter') {
        const pocketDoorWidth = Math.max(buildInteriorSceneDoorWidth - doorLeafThickness * 1.3, 0.4),
          pocketDoorHeight = Math.max(buildInteriorSceneDoorHeight - doorLeafThickness * 0.85, 0.8),
          pocketSwingSign = currentDoor.swing === -1 ? -1 : 1,
          pocketDoorGroup = new THREE.Group()
        pocketDoorGroup.position.y = pocketDoorHeight * doorOpenRatio
        pocketDoorGroup.scale.y = Math.max(0.001, 1 - doorOpenRatio)
        buildInteriorSceneIsEmbeddedStage &&
          ((pocketDoorGroup.userData.doorRollerPivot = true),
          (pocketDoorGroup.userData.doorRestTranslation = pocketDoorGroup.position.y),
          (pocketDoorGroup.userData.doorRollerClosedTranslation = 0),
          (pocketDoorGroup.userData.doorRollerOpenTranslation = pocketDoorHeight))
        addDoorMesh(
          pocketDoorGroup,
          [[pocketDoorWidth, pocketDoorHeight, 0.045, 0, pocketDoorHeight * 0.5, pocketSwingSign * 0.04]],
          doorPartColor('shutter'),
          doorPartOptions('shutter', {
            ...doorLeafMaterialOptions,
            rounded: false,
            metalness: backgroundSettingsSnapshot.warmWood ? 0.08 : 0.36,
            roughness: 0.42,
            castShadow: false,
            receiveShadow: false,
          }),
        )
        const pocketSlatCount = Math.max(5, Math.min(36, Math.round(pocketDoorHeight / 0.12))),
          pocketSlatOffsets: any[] = []
        for (let pocketSlatIndex = 1; pocketSlatIndex < pocketSlatCount; pocketSlatIndex += 1) {
          const pocketSlatOffset = (pocketDoorHeight * pocketSlatIndex) / pocketSlatCount
          pocketSlatOffsets.push([pocketDoorWidth * 0.98, 0.012, 0.052, 0, pocketSlatOffset, pocketSwingSign * 0.052])
        }
        addDoorMesh(
          pocketDoorGroup,
          pocketSlatOffsets,
          doorPartColor('slat'),
          doorPartOptions('slat', {
            ...doorLeafMaterialOptions,
            rounded: false,
            metalness: backgroundSettingsSnapshot.warmWood ? 0.08 : 0.42,
            roughness: 0.34,
            castShadow: false,
            receiveShadow: false,
          }),
        )
        doorGroup.add(pocketDoorGroup)
        doorGroup.userData.optimizationStats = {
          type: 'door-roller-shutter',
          before: 5 + pocketSlatCount,
          after: 3,
        }
        deps.sceneRootNode.add(doorGroup)
        continue
      }
      if (doorType === 'entry') {
        const pocketLeafWidth = Math.max(buildInteriorSceneDoorWidth - doorLeafThickness * 1.5, 0.4),
          pocketLeafHeight = Math.max(buildInteriorSceneDoorHeight - doorLeafThickness * 0.85, 0.8),
          pocketSwingSign = currentDoor.swing === -1 ? -1 : 1,
          pocketLeafFaceZ = pocketSwingSign * Math.max(0, (0.09 - doorLeafThickness) / 2) * 0.9,
          pocketTrimZ = pocketLeafFaceZ + pocketSwingSign * 0.012,
          pocketHandleZ = pocketLeafFaceZ + pocketSwingSign * 0.055
        addDoorMesh(
          doorGroup,
          [[pocketLeafWidth, pocketLeafHeight, 0.065, 0, pocketLeafHeight * 0.5, pocketLeafFaceZ]],
          doorPartColor('door'),
          doorPartOptions('door', doorLeafPartMeshOptions),
        )
        addDoorMesh(
          doorGroup,
          [
            [pocketLeafWidth * 0.76, 0.022, 0.078, 0, buildInteriorSceneDoorHeight * 0.68, pocketTrimZ],
            [pocketLeafWidth * 0.76, 0.022, 0.078, 0, buildInteriorSceneDoorHeight * 0.34, pocketTrimZ],
          ],
          doorPartColor('trim'),
          doorPartOptions('trim', doorTrimMeshOptions),
        )
        const pocketHingeOffset = currentDoor.hinge === 'right' ? -pocketLeafWidth * 0.34 : pocketLeafWidth * 0.34
        addDoorMesh(
          doorGroup,
          [[0.035, 0.18, 0.085, pocketHingeOffset, buildInteriorSceneDoorHeight * 0.5, pocketHandleZ]],
          doorPartColor('metal'),
          doorPartOptions('metal', METAL_PART_MESH_OPTIONS),
        )
        const pocketLeafGroup = new THREE.Group()
        pocketLeafGroup.position.x = ((currentDoor.hinge === 'right' ? 1 : -1) * pocketLeafWidth) / 2
        for (const pocketPanel of [...doorGroup.children].slice(1)) {
          pocketPanel.position.x -= pocketLeafGroup.position.x
          pocketLeafGroup.add(pocketPanel)
        }
        doorGroup.add(pocketLeafGroup)
        pocketLeafGroup.rotation.y = doorDisplayRotation(doorLeafRotation(currentDoor, Math.PI * 0.42), doorOpenRatio)
        buildInteriorSceneIsEmbeddedStage &&
          ((pocketLeafGroup.userData.entryDoorPivot = true),
          (pocketLeafGroup.userData.doorHingePivot = true),
          (pocketLeafGroup.userData.doorRestRotation = pocketLeafGroup.rotation.y),
          (doorGroup.userData.entryDoorSign =
            (currentDoor.hinge === 'right' ? 1 : -1) * (currentDoor.swing === -1 ? -1 : 1)),
          (doorGroup.userData.entryDoorLeafWidth = pocketLeafWidth),
          (doorGroup.userData.doorLeafWidth = pocketLeafWidth),
          (doorGroup.userData.doorClosedRotation = 0))
        doorGroup.userData.optimizationStats = {
          type: 'door-entry',
          before: 7,
          after: 4,
        }
        deps.sceneRootNode.add(doorGroup)
        continue
      }
      if (doorType === 'entry-child-mother') {
        /** 入户子母门：宽扇（母门）带铰链可开，窄扇（子门）常闭，两扇不等宽。 */
        const childMotherHingeSign = currentDoor.hinge === 'right' ? 1 : -1,
          childMotherSwingSign = currentDoor.swing === -1 ? -1 : 1,
          childMotherLeafHeight = Math.max(buildInteriorSceneDoorHeight - doorLeafThickness * 0.85, 0.8),
          childMotherUsableWidth = Math.max(buildInteriorSceneDoorWidth - doorLeafThickness * 1.5, 0.34),
          childMotherChildWidth = Math.min(
            Math.max(childMotherUsableWidth * 0.3, 0.22),
            Math.max(childMotherUsableWidth * 0.45, childMotherUsableWidth - 0.4),
          ),
          childMotherMotherWidth = Math.max(childMotherUsableWidth - childMotherChildWidth, 0.2),
          /** 母门扇在铰链枢轴内的局部偏移；子门中心恰好与它同号同值。 */
          childMotherLeafOffsetX = -childMotherHingeSign * (childMotherMotherWidth / 2),
          childMotherFaceZ = childMotherSwingSign * Math.max(0, (0.09 - doorLeafThickness) / 2) * 0.9,
          childMotherTrimZ = childMotherFaceZ + childMotherSwingSign * 0.012,
          childMotherHandleZ = childMotherFaceZ + childMotherSwingSign * 0.055,
          childMotherMotherGroup = new THREE.Group()
        childMotherMotherGroup.position.x = (childMotherHingeSign * childMotherUsableWidth) / 2
        addDoorMesh(
          childMotherMotherGroup,
          [
            [
              childMotherMotherWidth,
              childMotherLeafHeight,
              doorLeafThickness,
              childMotherLeafOffsetX,
              childMotherLeafHeight / 2,
              childMotherFaceZ,
            ],
          ],
          doorPartColor('door'),
          doorPartOptions('door', {
            ...doorLeafMaterialOptions,
            ...doorLeafPartMeshOptions,
          }),
        )
        addDoorMesh(
          childMotherMotherGroup,
          [
            [
              childMotherMotherWidth * 0.76,
              0.022,
              0.078,
              childMotherLeafOffsetX,
              buildInteriorSceneDoorHeight * 0.68,
              childMotherTrimZ,
            ],
            [
              childMotherMotherWidth * 0.76,
              0.022,
              0.078,
              childMotherLeafOffsetX,
              buildInteriorSceneDoorHeight * 0.34,
              childMotherTrimZ,
            ],
          ],
          doorPartColor('trim'),
          doorPartOptions('trim', doorTrimMeshOptions),
        )
        addDoorMesh(
          childMotherMotherGroup,
          [
            [
              0.035,
              0.18,
              0.085,
              -childMotherHingeSign * childMotherMotherWidth * 0.4,
              buildInteriorSceneDoorHeight * 0.5,
              childMotherHandleZ,
            ],
          ],
          doorPartColor('metal'),
          doorPartOptions('metal', METAL_PART_MESH_OPTIONS),
        )
        /** 子门：常闭窄扇，带上下两道插销。 */
        addDoorMesh(
          doorGroup,
          [
            [
              childMotherChildWidth,
              childMotherLeafHeight,
              doorLeafThickness,
              childMotherLeafOffsetX,
              childMotherLeafHeight / 2,
              childMotherFaceZ,
            ],
          ],
          doorPartColor('door'),
          doorPartOptions('door', {
            ...doorLeafMaterialOptions,
            ...doorLeafPartMeshOptions,
          }),
        )
        addDoorMesh(
          doorGroup,
          [
            [
              0.045,
              0.028,
              0.06,
              childMotherLeafOffsetX + childMotherHingeSign * childMotherChildWidth * 0.35,
              buildInteriorSceneDoorHeight * 0.62,
              childMotherHandleZ,
            ],
            [
              0.045,
              0.028,
              0.06,
              childMotherLeafOffsetX + childMotherHingeSign * childMotherChildWidth * 0.35,
              buildInteriorSceneDoorHeight * 0.36,
              childMotherHandleZ,
            ],
          ],
          doorPartColor('metal'),
          doorPartOptions('metal', {
            rounded: false,
            metalness: 0.52,
            roughness: 0.3,
            castShadow: false,
            receiveShadow: false,
          }),
        )
        doorGroup.add(childMotherMotherGroup)
        childMotherMotherGroup.rotation.y = doorDisplayRotation(
          doorLeafRotation(currentDoor, Math.PI * 0.42),
          doorOpenRatio,
        )
        buildInteriorSceneIsEmbeddedStage &&
          (Object.assign(childMotherMotherGroup.userData, {
            entryDoorPivot: true,
            doorHingePivot: true,
            doorFixedHinge: true,
            doorRestRotation: childMotherMotherGroup.rotation.y,
            doorClosedRotation: 0,
          }),
          (doorGroup.userData.entryDoorSign = childMotherHingeSign * childMotherSwingSign),
          (doorGroup.userData.entryDoorLeafWidth = childMotherMotherWidth),
          (doorGroup.userData.doorLeafWidth = childMotherMotherWidth),
          (doorGroup.userData.doorClosedRotation = 0))
        doorGroup.userData.optimizationStats = {
          type: 'door-entry-child-mother',
          before: 9,
          after: 6,
        }
        deps.sceneRootNode.add(doorGroup)
        continue
      }
      if (doorType === 'double') {
        const splitPanelWidth = Math.max((buildInteriorSceneDoorWidth - doorLeafThickness) / 2 - 0.003, 0.25),
          splitPanelHeight = Math.max(buildInteriorSceneDoorHeight - doorLeafThickness / 2 - 0.006, 0.4),
          splitPanelSwingAngle = (currentDoor.swing === -1 ? 1 : -1) * Math.PI * 0.42
        for (const splitPanelSign of [-1, 1]) {
          const splitPanelOffset = splitPanelSign * (buildInteriorSceneDoorWidth / 2 - doorLeafThickness * 0.5),
            splitPanelGroup = new THREE.Group()
          const splitPanelOpenRotation = splitPanelSign < 0 ? splitPanelSwingAngle : -splitPanelSwingAngle
          splitPanelGroup.position.x = splitPanelOffset
          splitPanelGroup.rotation.y = doorDisplayRotation(splitPanelOpenRotation, doorOpenRatio)
          buildInteriorSceneIsEmbeddedStage &&
            ((splitPanelGroup.userData.doorHingePivot = true),
            (splitPanelGroup.userData.doorFixedHinge = true),
            (splitPanelGroup.userData.doorRestRotation = splitPanelGroup.rotation.y),
            (splitPanelGroup.userData.doorOpenRotation = splitPanelOpenRotation))
          const splitPanelHandleOffset = splitPanelSign < 0 ? splitPanelWidth / 2 : -splitPanelWidth / 2
          addDoorMesh(
            splitPanelGroup,
            [[splitPanelWidth, splitPanelHeight, 0.04, splitPanelHandleOffset, splitPanelHeight / 2, 0]],
            doorPartColor('door'),
            doorPartOptions('door', {
              ...doorLeafMaterialOptions,
              rounded: false,
              roughness: 0.66,
              castShadow: false,
              receiveShadow: false,
            }),
          )
          const splitPanelHandleX = splitPanelSign < 0 ? splitPanelWidth * 0.84 : -splitPanelWidth * 0.84
          addDoorMesh(
            splitPanelGroup,
            [[0.035, 0.055, 0.065, splitPanelHandleX, buildInteriorSceneDoorHeight * 0.5, 0.04]],
            doorPartColor('metal'),
            doorPartOptions('metal', {
              rounded: false,
              metalness: 0.45,
              castShadow: false,
              receiveShadow: false,
            }),
          )
          doorGroup.add(splitPanelGroup)
        }
        doorGroup.userData.optimizationStats = {
          type: 'door-double',
          before: 7,
          after: 3,
        }
        deps.sceneRootNode.add(doorGroup)
        continue
      }
      const isRightHingeLeaf = currentDoor.hinge === 'right',
        foldLeafWidth = Math.max(buildInteriorSceneDoorWidth - doorLeafThickness * 1.4, 0.2),
        foldLeafHeight = Math.max(buildInteriorSceneDoorHeight - doorLeafThickness * 0.8, 0.4),
        foldLeafGroup = new THREE.Group()
      foldLeafGroup.position.x = isRightHingeLeaf
        ? buildInteriorSceneDoorWidth / 2 - doorLeafThickness * 0.5
        : -buildInteriorSceneDoorWidth / 2 + doorLeafThickness * 0.5
      foldLeafGroup.rotation.y = doorDisplayRotation(doorLeafRotation(currentDoor, Math.PI * 0.42), doorOpenRatio)
      buildInteriorSceneIsEmbeddedStage &&
        ((foldLeafGroup.userData.doorHingePivot = true),
        (foldLeafGroup.userData.doorRestRotation = foldLeafGroup.rotation.y))
      doorGroup.add(foldLeafGroup)
      const foldLeafOffset = isRightHingeLeaf ? -foldLeafWidth / 2 : foldLeafWidth / 2
      doorType === 'glass'
        ? addDoorWindowFrames(
            foldLeafGroup,
            [
              {
                width: foldLeafWidth,
                height: foldLeafHeight,
                centerX: foldLeafOffset,
                centerZ: 0,
              },
            ],
            doorPartColor('frame'),
            doorGlassColor,
          )
        : addDoorMesh(
            foldLeafGroup,
            [[foldLeafWidth, foldLeafHeight, 0.04, foldLeafOffset, foldLeafHeight / 2, 0]],
            doorPartColor('door'),
            doorPartOptions('door', {
              ...doorLeafMaterialOptions,
              rounded: false,
              roughness: 0.66,
              castShadow: false,
              receiveShadow: false,
            }),
          )
      const foldLeafHingeOffset = isRightHingeLeaf ? -foldLeafWidth * 0.84 : foldLeafWidth * 0.84
      addDoorMesh(
        foldLeafGroup,
        [[0.035, 0.055, 0.065, foldLeafHingeOffset, buildInteriorSceneDoorHeight * 0.5, 0.04]],
        doorPartColor('metal'),
        doorPartOptions('metal', {
          rounded: false,
          metalness: 0.45,
          castShadow: false,
          receiveShadow: false,
        }),
      )
      buildInteriorSceneIsEmbeddedStage &&
        ((doorGroup.userData.doorLeafWidth = foldLeafWidth),
        (doorGroup.userData.doorClosedRotation = 0),
        // 会给普通门扇写开门位：拿不到楼层多边形时（开放平面）靠它定开向。
        (doorGroup.userData.doorOpenRotation = doorLeafRotation(currentDoor, Math.PI * 0.42)))
      doorGroup.userData.optimizationStats = {
        type: doorType === 'glass' ? 'door-glass' : 'door-solid',
        before: doorType === 'glass' ? 9 : 5,
        after: doorType === 'glass' ? 4 : 3,
      }
      deps.sceneRootNode.add(doorGroup)
    }
  }
  for (const interiorChildObject of deps.sceneRootNode.children)
    existingChildSet.has(interiorChildObject) ||
      ((interiorChildObject.userData.modelLayer = 'architecture'),
      interiorChildObject.traverse((interiorDescendant: any) => {
        interiorDescendant.userData.exportRole || (interiorDescendant.userData.exportRole = 'plan')
      }))
}
