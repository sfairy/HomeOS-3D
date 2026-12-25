import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { SceneFloorCap } from './scene-floor-structure'
import { pointInPolygon, polygonArea } from '../plan/geometry'
import { createFloorFinishMaterial, floorRegionTone, floorTopGeometry } from '../plan/floor-finish'
import { layoutFromRegionsInMeters, levelPipes, trialRisers, type TrialLayout } from '../plan/levels-trial'
import { FloorRenderRecord } from '../plan/floor-finish'
import { tagMaterialThemeSlot } from '../materials/material-theme-batches'
import { StudioAppContext } from '../app/app-context'
import { resolveHeatingPolylines } from './underfloor-heating'
import { HeatingPolyline } from './underfloor-heating'

/**
 * 地面分区板与地暖盘管的**挂载器**。
 *
 * 与 `plan/floor-finish.ts` 的分工：那边只算规格（纯函数、可断言），
 * 这边唯一职责是把规格变成 three 对象并挂进场景根。
 *
 * ## 必须保持的三件事
 *
 * 1. **先隐藏整板再挂分区板**：两张面共面会 z-fighting，表现为地面持续闪烁；
 * 找不到整板时仍然挂分区板（宁可少一层阴影，也不要地面不出现）。
 * 2. **分区板带 `regionReceiverKind = 'floor'`**：与整板同标记，才不会被
 * 「导出 / 阴影」两条链路当成外来物体。
 * 3. **盘管用 `LineSegments` 而不是管子**：几十米管径做 TubeGeometry 会给每层增加
 * 数万三角面；一根 1.5px 的线在俯视里已经够辨识。
 *
 * ## 为什么用窄类型而不是宽类型转换
 *
 * three 由 `/static/vendor/...` 以原始 ES 模块导入，没有类型声明。用 `as` 直转宽类型
 * 会把「拼错类名」也放过去（运行期才炸），而本仓的宽类型棘轮只降不升。
 * 这里声明一个**只含用到成员**的接口，拼错会当场编译失败。
 */

/** 盘管离地高度（米）：略高于地面板，避免与板共面闪烁。 */
const HEATING_LIFT = 0.004

/** 盘管颜色（橙红，与「供热」语义一致）。 */
const HEATING_COLOR = 0xd4622a

/** 平面点（`{x, y}`，与 `FloorPoint` 同形）。 */
type PlanPt = { x: number; y: number }
type ThreeObject = {
  position: {
    set: (x: number, y: number, z: number) => void
    copy: (vec: { x: number; y: number; z: number }) => void
    z?: number
  }
  rotation: { x: number; y: number; z: number }
  userData: Record<string, unknown>
  children: ThreeObject[]
  traverse: (visitor: (child: ThreeObject) => void) => void
  add: (...children: ThreeObject[]) => void
  remove: (...children: ThreeObject[]) => void
}
/** 分区板材质参数（由 `plan/floor-finish.ts` 产出）。 */
type FloorFinishCapVisual = SceneFloorCap

/** 环列表 → `THREE.Shape`（正面积外环，负面积洞口挂到包含它的外环上；对齐上游 `shapesFromUnionLoops`）。 */
function floorShapesFromLoops(loops: ReadonlyArray<ReadonlyArray<PlanPt>>): any[] {
  const outerEntries: Array<{ loop: readonly PlanPt[]; area: number; holes: PlanPt[][] }> = [],
    holeQueue: PlanPt[][] = []
  for (const loop of loops || []) {
    const area = polygonArea(loop as any) as number
    if (area > 0) outerEntries.push({ loop, area, holes: [] })
    else if (area < 0) holeQueue.push([...loop])
  }
  if (!outerEntries.length)
    for (const holeLoop of holeQueue.splice(0)) {
      const reversed = [...holeLoop].reverse()
      outerEntries.push({ loop: reversed, area: Math.abs(polygonArea(reversed as any) as number), holes: [] })
    }
  for (const holeLoop of holeQueue) {
    const host = outerEntries
      .filter((entry) => pointInPolygon(holeLoop[0]!, entry.loop as any, 1e-6))
      .sort((left, right) => left.area - right.area)[0]
    host?.holes.push(holeLoop)
  }
  return outerEntries.map((entry) => {
    const shape = new THREE.Shape()
    entry.loop.forEach((point, pointIndex) => {
      pointIndex === 0 ? shape.moveTo(point.x, point.y) : shape.lineTo(point.x, point.y)
    })
    shape.closePath()
    for (const holeLoop of entry.holes) {
      const holePath = new THREE.Path()
      holeLoop.forEach((holePoint, holePointIndex) => {
        holePointIndex === 0 ? holePath.moveTo(holePoint.x, holePoint.y) : holePath.lineTo(holePoint.x, holePoint.y)
      })
      holePath.closePath()
      shape.holes.push(holePath)
    }
    return shape
  })
}

/** 释放本模块挂载的地面盖板 / 立板 / 盘管节点（几何与材质均为本模块新建）。 */
function disposeFloorFinishVisual(node: any): void {
  node.traverse?.((child: any) => {
    child.geometry?.dispose?.()
    const material = child.material
    if (Array.isArray(material)) material.forEach((entry: any) => entry?.dispose?.())
    else material?.dispose?.()
  })
}

function disposePreviousFloorFinishVisuals(root: any): void {
  for (const staleNode of [...root.children]) {
    if (
      staleNode.userData?.floorFinishCap !== true &&
      staleNode.userData?.floorRegionRiser !== true &&
      staleNode.userData?.underfloorHeating !== true &&
      staleNode.userData?.floorRegionPlates !== true
    )
      continue
    root.remove(staleNode)
    disposeFloorFinishVisual(staleNode)
  }
}

type SceneFloorVisualMountOptions = {
  appCtx: StudioAppContext
  toWorld: (point: PlanPt) => { x: number; z: number }
  floorSurfaceY: number
  sceneStyle: string
  naturalWood: boolean
  floorRegions: ReadonlyArray<any>
  caps: ReadonlyArray<FloorFinishCapVisual>
  layout: TrialLayout | null
  createSlabMaterial: (slot?: 'floorWood' | 'wallTop') => any
  slabMaterial?: any
  floorRecord?: any
  /** 整层重建时主楼板已按 cap 去顶，不需要旧式「隐藏整板」兜底。 */
  slabStripped?: boolean
}

/**
 * 挂载 0.9.8 地面铺面盖板 / 高差立板 / 地暖盘管（对齐上游 `FD` + `z7`）：
 * - 盖板轮廓来自 `floorFinishLayers` 裁切后的 cap（不是原始分区轮廓）；
 * - `theme` 盖板用独立 `floorWood` 材质，`wood`/`tile` 用 `createFloorFinishMaterial`（色档走分区 tones）；
 * - 有高差时盖板加 `trialLevel`，相邻高差立板用 `wallTop` 材质并挂 `regionReceiverKind = 'wall'`。
 */
export function mountFloorFinishVisualsForScene(options: SceneFloorVisualMountOptions): void {
  const {
      appCtx,
      toWorld,
      floorSurfaceY,
      sceneStyle,
      naturalWood,
      floorRegions,
      caps,
      layout,
      createSlabMaterial,
      floorRecord,
    } = options,
    root = appCtx.sceneRootNode
  if (!root) return
  disposePreviousFloorFinishVisuals(root)
  const activeFloorId = appCtx.activeFloorId,
    hasOffset = caps.some((cap) => Boolean(cap.offset)),
    regionsList = Array.isArray(floorRegions) ? floorRegions : [],
    baseMaterial = options.slabMaterial || createSlabMaterial('wallTop')
  for (const cap of caps) {
    const kind = (cap.kind || 'theme') as 'theme' | 'wood' | 'tile',
      region = cap.regionId ? regionsList.find((entry: any) => entry?.id === cap.regionId) : undefined
    let material: any
    if (kind === 'theme') {
      material = createSlabMaterial('floorWood')
    } else {
      const toneKind = kind === 'tile' ? 'tile' : 'wood',
        tone = floorRegionTone(floorRecord, sceneStyle, toneKind, region?.tones)
      material = createFloorFinishMaterial(THREE, toneKind, sceneStyle, baseMaterial, tone)
    }
    tagMaterialThemeSlot(material, kind === 'tile' ? 'floorTile' : 'floorWood')
    const shapes = floorShapesFromLoops(cap.loops)
    if (!shapes.length) {
      material?.dispose?.()
      continue
    }
    const geometry = floorTopGeometry(THREE, shapes),
      mesh = new THREE.Mesh(geometry, material)
    mesh.rotation.x = Math.PI / 2
    mesh.position.y = floorSurfaceY + (Number(cap.offset) || 0)
    mesh.castShadow = false
    mesh.receiveShadow = true
    Object.assign(mesh.userData, {
      exportRole: 'plan',
      regionReceiverKind: 'floor',
      regionFloorId: activeFloorId,
      floorFinishKind: kind,
      floorRegionId: cap.regionId,
      floorFinishCap: true,
      ...(hasOffset ? { trialLevel: true } : {}),
      ...(material.userData?.naturalWoodKind ? { preserveDetailedSurface: true } : {}),
      ...(kind === 'theme' && naturalWood ? { architectureSharedMaterial: true } : {}),
    })
    root.add(mesh)
  }
  if (layout?.sides.length) {
    const riserMaterial = createSlabMaterial('wallTop'),
      risers = new THREE.Mesh(trialRisers(THREE, layout.sides), riserMaterial)
    risers.position.y = floorSurfaceY
    risers.receiveShadow = true
    Object.assign(risers.userData, {
      exportRole: 'plan',
      regionReceiverKind: 'wall',
      regionFloorId: activeFloorId,
      floorRegionRiser: true,
      ...(naturalWood ? { architectureSharedMaterial: true } : {}),
    })
    root.add(risers)
  }
  const heating = buildHeatingGroup(
    floorRecord ?? { underfloorHeating: activeFloorId ? false : undefined },
    toWorld,
    floorSurfaceY,
    layout ?? layoutFromRegionsInMeters([], 100),
  )
  if (heating) root.add(heating)
  // 旧式增量路径（未重建主楼板）在出现 cap 时仍需隐藏未去顶的整板，避免共面闪烁。
  if (!options.slabStripped) {
    for (const child of root.children) {
      if (
        child.userData?.regionReceiverKind !== 'floor' ||
        child.userData?.floorFinishCap === true ||
        child.userData?.courtyardFoundation === true ||
        child.userData?.floorSlabStripped === true
      )
        continue
      child.visible = caps.length ? false : true
    }
  }
  root.userData.floorRegionPlatesActive = caps.length > 0
}

/** 盘管分组（没有可画的段时返回 `null`）。 */
function buildHeatingGroup(
  floorRecord: FloorRenderRecord | null | undefined,
  toWorld: (point: PlanPt) => { x: number; z: number },
  floorSurfaceY: number,
  layout: TrialLayout,
): ThreeObject | null {
  const polylines = resolveHeatingPolylines(floorRecord, toWorld)
  if (polylines.length === 0) return null
  const positions = heatingPositions(polylines, floorSurfaceY, layout)
  if (positions.length === 0) return null
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  const lines = new THREE.LineSegments(
    geometry,
    new THREE.LineBasicMaterial({ color: HEATING_COLOR, transparent: true, opacity: 0.72 }),
  )
  lines.userData.underfloorHeating = true
  lines.userData.exportRole = 'plan'
  lines.name = 'underfloor-heating'
  lines.visible = floorRecord?.underfloorHeating === true
  return lines as unknown as ThreeObject
}

/** 折线 → 顶点数组（按分区高差分段并抬升；高差边界补一段竖直立管）。 */
function heatingPositions(polylines: readonly HeatingPolyline[], floorSurfaceY: number, layout: TrialLayout): number[] {
  const positions: number[] = []
  const planPolylines = polylines.map((polyline) => ({
    points: polyline.points.map((point) => ({ x: point.x, y: point.z })),
  }))
  if (!layout.caps.length) {
    for (const polyline of polylines) {
      for (let pointIndex = 1; pointIndex < polyline.points.length; pointIndex += 1) {
        const start = polyline.points[pointIndex - 1]!,
          end = polyline.points[pointIndex]!
        positions.push(start.x, floorSurfaceY + HEATING_LIFT, start.z, end.x, floorSurfaceY + HEATING_LIFT, end.z)
      }
    }
    return positions
  }
  for (const run of levelPipes(
    planPolylines.map((polyline) => polyline.points),
    layout,
    0.019,
  )) {
    for (let pointIndex = 1; pointIndex < run.length; pointIndex += 1) {
      const start = run[pointIndex - 1]!,
        end = run[pointIndex]!
      positions.push(
        start.x,
        floorSurfaceY + HEATING_LIFT + start.offset,
        start.y,
        end.x,
        floorSurfaceY + HEATING_LIFT + end.offset,
        end.y,
      )
    }
  }
  return positions
}

/**
 * 墙面家具预览的**批处理收尾**（`studio-wall-preview.js`）。
 *
 * ## 这个模块解决什么
 *
 * 挂墙家具（电视、壁挂空调、装饰画、壁灯…）在同一次装配里会被合批成 InstancedMesh。
 * 合批后同一批内所有实例共享一个 draw call，但它带来两个副作用：
 *
 * 1. **透明件失去稳定顺序**：合批把「先画不透明、后画透明」的绘制顺序抹平了，
 * 相邻两帧可能换上不同的顺序 —— 表现为玻璃面板闪烁（z-fighting 的邻居）。
 * three 对透明物体按 `renderOrder` / `id` 排序，我们给每件透明/透射网格写一个
 * **小数排序键**（`userData.studioEditorSortId`），键落在「本批最大 id 之上」，
 * 既不打乱不透明件，又让透明件在批内顺序确定。
 * 2. **批次可能漏件**：合批是按签名分组的，签名算错或可见性判断不一致时会静默漏掉
 * 一件。`planWallFurniture` 先做一次「声明参与合批的每一件都被覆盖」的校验，
 * 不满足就返回 `null`，调用方保持原状（宁可少一次优化，也不能让家具消失）。
 *
 * ## 与上游的两处有意差异
 *
 * - 上游还会重排 `root.children`（把批次与单品按固定顺序重挂）。本项目的图层顺序
 * 由 `scene-layers.ts` 统一管理（灯光/地面/墙体/物品各有固定层），在此重排会把
 * 层序打乱，因此只写排序键、不动 children。
 * - 上游的 `rebaseWallBatches`（墙体平移后按缓存原点重定位实例）在本项目**不需要**：
 * 墙体变动走整层重建（`scene-rebuild.ts`），批处理不复用，没有跨编辑累积漂移。
 *
 * ## 为什么类型这么窄
 *
 * 本模块只碰 three 的三样东西：`userData`、`material`、`traverse`。用窄接口而不是
 * 宽泛类型，既是门禁要求（宽类型棘轮只许下降），也顺手把「读哪个字段」写清楚了。
 */
