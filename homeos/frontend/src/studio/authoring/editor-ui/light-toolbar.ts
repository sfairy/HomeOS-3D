/** 灯光定向工具条：DOM 结构、交互状态机、选项装配、几何视图。 */

import {
  type LightAxis,
  LIGHT_AXIS_LABELS,
  LIGHT_AXIS_COLORS,
  type LightPoseLike,
  axisRayParameter,
  lightMovePosition,
  planeRayPoint,
  ringRayAngle,
  unwrapRingRadians,
  type GizmoHandleSpec,
  lightFrame,
  lightGizmoHandles,
} from '../interaction/light-gizmo'
import { editNumberText } from '../edit-metrics'
import { type Ray, type Vec3 } from '../interaction/gesture'
import { type StudioAppRuntime } from '../app-runtime/contract'
import {
  findItem,
  planPointOf,
  type Geometry,
  writeItemState,
  type SelectionBridge,
  isLightItem,
  modelPendingOf,
  screenPixelsPerMeter,
  elevationLimitsOf,
  type TransactionState,
} from './editor-3d'
import { applyPlacementSnap } from '../interaction/drag-and-drop'
import { supportsItemThreeRotation } from '../items/item-pose'
import {
  isGizmoEligibleItem,
  isItemEditable,
  isItemInLibraryScope,
  isItemShown,
} from '../items/placement/placed-item-visibility'
import { libraryModeOf } from './asset-library'
import { itemElevationMeaning } from '../loaders/normalization'

type LightMode = 'move' | 'rotate'
type LightSpace = 'world' | 'local'

interface SnapSensingOptions {
  /** 轴向平移的贴墙 / 贴边吸附；用拖动中的探针位姿参与计算。 */
  placementSnap?: (
    pose: { x: number; y: number; elevation: number },
    freedom: { x: number; y: number },
  ) => { delta: { x: number; y: number }; keys: string[] } | null
  /** 吸附总开关（`Qt`）。 */
  snapEnabled?: () => boolean
  /** 角度吸附开关（`settings.snapAngles`）。 */
  snapAngles?: () => boolean
  /** 网格量化开关（`settings.snapGrid`）。 */
  snapGrid?: () => boolean
}

/**
 * 灯带工具条的 DOM。
 *
 * 外层仍是 `div.editor-light-toolbar`（`role=group`、`aria-label=灯光三维操作`），
 * 内部按三行组织：
 * 1. `.editor-light-toolbar-row.is-tools` —— `移动 / 旋转 / 世界轴 / 自身轴`；
 * 2. `.editor-light-toolbar-row.is-axes` —— `旋转轴` 标签 + 三个 `button[data-light-axis]`；
 * 3. `output.editor-light-status` —— 静止高度 / 拖动中的即时读数。
 *
 * 为什么分行：早先用一个 `flex: 0 0 100%` 的空 span 当换行占位，在 `width: max-content`
 * 的容器里它会吃掉全部可用宽度，工具条被撑到画布整宽、两侧留白。真实的行容器让根节点
 * 的宽度只由最宽那一行的内容决定。
 *
 * 这里只建节点、绑最基础的点击回调，不碰状态机。
 */

interface ToolbarDom {
  root: HTMLElement
  modeButtons: Map<LightMode, HTMLButtonElement>
  spaceButtons: Map<LightSpace, HTMLButtonElement>
  axisButtons: Map<LightAxis, HTMLButtonElement>
  /** 轴按钮上的实时角度读数（0–360°，例如 `45°`）。 */
  axisValues: Map<LightAxis, HTMLSpanElement>
  status: HTMLOutputElement
  /** 「旋转轴」分组标签。 */
  axisLabel: HTMLSpanElement
  /** 工具按钮那一行（三轴物件要整行藏起来，只留轴）。 */
  toolsRow: HTMLDivElement
}

const AXIS_ORDER: readonly LightAxis[] = ['rotation', 'verticalRotation', 'stripRollRotation']

/**
 * 轴按钮文案：灯具与三轴物件各用一套说法。
 *
 * 同一根环在两处的语义完全不同：
 * - 灯带：平面方向 / 安装倾斜 / 出光方向（`stripRollRotation`）；
 * - 家具等三轴物件：水平旋转 / 左右倾斜 / 前后俯仰（`rollRotation`）。
 */
const STRIP_AXIS_LABELS: Readonly<Record<LightAxis, string>> = {
  rotation: '平面方向',
  verticalRotation: '安装倾斜',
  stripRollRotation: '出光方向',
  rollRotation: '前后俯仰',
}
const THREE_AXIS_LABELS: Readonly<Record<LightAxis, string>> = {
  rotation: '水平旋转',
  verticalRotation: '左右倾斜',
  stripRollRotation: '出光方向',
  rollRotation: '前后俯仰',
}

const THREE_AXIS_ORDER: readonly LightAxis[] = ['rotation', 'verticalRotation', 'rollRotation']
function axisLabelFor(axis: LightAxis, threeAxis: boolean): string {
  return (threeAxis ? THREE_AXIS_LABELS : STRIP_AXIS_LABELS)[axis] ?? LIGHT_AXIS_LABELS[axis]
}

const MODE_ITEMS: ReadonlyArray<readonly [LightMode, string]> = [
  ['move', '移动'],
  ['rotate', '旋转'],
]
const SPACE_ITEMS: ReadonlyArray<readonly [LightSpace, string]> = [
  ['world', '世界轴'],
  ['local', '自身轴'],
]

interface ShellCallbacks {
  onMode: (mode: LightMode) => void
  onSpace: (space: LightSpace) => void
  onAxis: (axis: LightAxis) => void
}

function createButton(documentNode: Document, datasetKey: string, datasetValue: string, label: string, title?: string) {
  const button = documentNode.createElement('button')
  button.type = 'button'
  button.dataset[datasetKey] = datasetValue
  button.textContent = label
  button.setAttribute('aria-pressed', 'false')
  if (title) button.title = title
  return button
}

function createToolButtons(documentNode: Document, callbacks: ShellCallbacks) {
  const modeButtons = new Map<LightMode, HTMLButtonElement>()
  const spaceButtons = new Map<LightSpace, HTMLButtonElement>()
  const MODE_TITLES: Record<LightMode, string> = {
    move: '移动模式：拖动三根箭头平移灯具',
    rotate: '旋转模式：拖动彩色圆环调整角度',
  }
  const SPACE_TITLES: Record<LightSpace, string> = {
    world: '按世界坐标轴移动',
    local: '按灯具自身轴向移动',
  }
  for (const [mode, label] of MODE_ITEMS) {
    const button = createButton(documentNode, 'lightTool', mode, label, MODE_TITLES[mode])
    button.addEventListener('click', () => callbacks.onMode(mode))
    modeButtons.set(mode, button)
  }
  for (const [space, label] of SPACE_ITEMS) {
    const button = createButton(documentNode, 'lightTool', space, label, SPACE_TITLES[space])
    button.addEventListener('click', () => callbacks.onSpace(space))
    spaceButtons.set(space, button)
  }
  return { modeButtons, spaceButtons }
}

/** 四个轴按钮（每个自由度一个），带颜色点和角度读数。按钮一次建全，按当前物件类型显隐。 */
function createAxisButtons(documentNode: Document, callbacks: ShellCallbacks) {
  const axisButtons = new Map<LightAxis, HTMLButtonElement>()
  const axisValues = new Map<LightAxis, HTMLSpanElement>()
  const allAxes: readonly LightAxis[] = ['rotation', 'verticalRotation', 'stripRollRotation', 'rollRotation']
  for (const axis of allAxes) {
    const label = LIGHT_AXIS_LABELS[axis]
    const button = documentNode.createElement('button')
    button.type = 'button'
    button.dataset.lightAxis = axis
    button.style.setProperty('--light-axis-color', LIGHT_AXIS_COLORS[axis])
    button.title = `选择${label}轴（自动进入旋转模式），拖动圆环即可调整`
    button.setAttribute('aria-label', `选择${label}旋转轴`)
    button.setAttribute('aria-pressed', 'false')
    const name = documentNode.createElement('span')
    name.className = 'editor-light-toolbar-axis-name'
    name.textContent = label
    const value = documentNode.createElement('span')
    value.className = 'editor-light-toolbar-axis-value'
    button.append(name, value)
    button.addEventListener('click', () => callbacks.onAxis(axis))
    button.addEventListener('keydown', (event: KeyboardEvent) => {
      // 方向键交给全局快捷键（否则调轴时会顺带把物件挪 5cm）。
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) event.preventDefault()
    })
    axisButtons.set(axis, button)
    axisValues.set(axis, value)
  }
  return { axisButtons, axisValues }
}

function createRow(documentNode: Document, className: string) {
  const row = documentNode.createElement('div')
  row.className = `editor-light-toolbar-row ${className}`
  return row
}

function createToolbarDom(documentNode: Document, host: HTMLElement, callbacks: ShellCallbacks): ToolbarDom {
  const root = documentNode.createElement('div')
  root.className = 'editor-light-toolbar'
  root.setAttribute('role', 'group')
  root.setAttribute('aria-label', '灯光三维操作')
  root.hidden = true
  const tools = createToolButtons(documentNode, callbacks)
  const axes = createAxisButtons(documentNode, callbacks)
  const status = documentNode.createElement('output')
  status.className = 'editor-light-status'
  status.setAttribute('aria-live', 'off')
  const axisLabel = documentNode.createElement('span')
  axisLabel.className = 'editor-light-toolbar-group-label'
  axisLabel.textContent = '旋转轴'
  const toolsRow = createRow(documentNode, 'is-tools')
  toolsRow.append(...tools.modeButtons.values(), ...tools.spaceButtons.values())
  const axesRow = createRow(documentNode, 'is-axes')
  axesRow.append(axisLabel, ...axes.axisButtons.values())
  root.append(toolsRow, axesRow, status)
  host.append(root)
  return {
    root,
    modeButtons: tools.modeButtons,
    spaceButtons: tools.spaceButtons,
    axisButtons: axes.axisButtons,
    axisValues: axes.axisValues,
    status,
    axisLabel,
    toolsRow,
  }
}

/**
 * 灯带工具条的交互状态机。
 * 两处交互都要「开始 → 移动 → 结束」三个阶段，且共用同一条提交链路（撤销快照 + 校验）：
 * - 圆环拖动：`ringRayAngle` 累计角度，5°（Alt 1°）吸附；
 * - 移动手柄：`axisRayParameter` 求位移，按轴换算平面位置 / 离地。
 *
 * 状态机只改数值并回调 `onAngle` / `onMovePose`，不碰 DOM 结构。
 */

const ANGLE_SNAP_DEGREES = 5
const ANGLE_SNAP_FINE_DEGREES = 1
const PLANE_NORMAL: Vec3 = { x: 0, y: 1, z: 0 }

interface HandleStateOptions extends SnapSensingOptions {
  pose: () => LightPoseLike | null
  center: () => Vec3 | null
  pointerRay?: (clientX: number, clientY: number) => Ray | null
  pixelsPerMeter?: () => number
  minimumElevation?: () => number
  onBegin: () => void
  onEnd: () => void
  onAngle: (axis: LightAxis, degrees: number) => void
  onMovePose?: (pose: { x: number; y: number; elevation: number }) => void
  onStatus: (text: string) => void
}

type HandleDrag =
  | { kind: 'rotate'; spec: GizmoHandleSpec; lastAngle: number; accumulated: number; startDegrees: number }
  | { kind: 'move'; spec: GizmoHandleSpec; startT: number; startPose: { x: number; y: number; elevation: number } }
  | {
      kind: 'plane'
      spec: GizmoHandleSpec
      startPoint: Vec3
      startPose: { x: number; y: number; elevation: number }
    }

function rotateDragOf(
  spec: GizmoHandleSpec,
  pose: LightPoseLike,
  center: Vec3,
  ray: Ray,
  onStatus: (text: string) => void,
): Extract<HandleDrag, { kind: 'rotate' }> | null {
  if (!spec.field) return null
  const startAngle = ringRayAngle(ray, center, spec.axis, spec.u, spec.v)
  if (startAngle === null) {
    onStatus('当前轴接近侧视，请转动视角后拖动圆环')
    return null
  }
  return {
    kind: 'rotate',
    spec,
    lastAngle: startAngle,
    accumulated: 0,
    startDegrees: Number(pose[spec.field] || 0),
  }
}

function moveDragOf(
  spec: GizmoHandleSpec,
  pose: LightPoseLike,
  center: Vec3,
  ray: Ray,
  onStatus: (text: string) => void,
): Extract<HandleDrag, { kind: 'move' }> | null {
  const startT = axisRayParameter(ray, center, spec.axis)
  if (startT === null) {
    onStatus('当前轴接近侧视，请转动视角后拖动圆环')
    return null
  }
  return {
    kind: 'move',
    spec,
    startT,
    startPose: { x: Number(pose.x || 0), y: Number(pose.y || 0), elevation: Number(pose.elevation || 0) },
  }
}

function planeDragOf(
  spec: GizmoHandleSpec,
  pose: LightPoseLike,
  center: Vec3,
  ray: Ray,
  onStatus: (text: string) => void,
): Extract<HandleDrag, { kind: 'plane' }> | null {
  const startPoint = planeRayPoint(ray, center, PLANE_NORMAL)
  if (!startPoint) {
    onStatus('当前视角接近水平，请转动视角后拖动')
    return null
  }
  return {
    kind: 'plane',
    spec,
    startPoint,
    startPose: { x: Number(pose.x || 0), y: Number(pose.y || 0), elevation: Number(pose.elevation || 0) },
  }
}

/** 圆环移动：累计弧度 → 方向符号 → 增量吸附 → 起始角 + 增量。吸附的是增量（`original + 吸附后的增量`），不是绝对角度。 */
function rotateDragStep(
  active: Extract<HandleDrag, { kind: 'rotate' }>,
  ray: Ray,
  center: Vec3,
  fine: boolean,
  options: HandleStateOptions,
): void {
  const current = ringRayAngle(ray, center, active.spec.axis, active.spec.u, active.spec.v)
  if (current === null) return
  active.accumulated += unwrapRingRadians(active.lastAngle, current)
  active.lastAngle = current
  const field = active.spec.field
  if (!field) return
  let deltaDegrees = ((active.accumulated * 180) / Math.PI) * (active.spec.sign || 1)
  if (options.snapEnabled?.() !== false && options.snapAngles?.() !== false) {
    const step = fine ? ANGLE_SNAP_FINE_DEGREES : ANGLE_SNAP_DEGREES
    deltaDegrees = Math.round(deltaDegrees / step) * step
  }
  const degrees = (((active.startDegrees + deltaDegrees) % 360) + 360) % 360
  options.onAngle(field, degrees)
  options.onStatus(`${active.spec.short} ${editNumberText(deltaDegrees)}°`)
}

interface HandleStateMachine {
  handlePointer: (spec: GizmoHandleSpec, phase: 'begin' | 'move' | 'end', event: PointerEvent) => void
  cancel: () => void
  readonly dragging: boolean
}

function gridStep(fine: boolean): number {
  return fine ? 0.01 : 0.05
}

function axisSnapCorrection(
  probe: { x: number; y: number; elevation: number },
  axis: Vec3,
  pixelsPerMeter: number,
  options: HandleStateOptions,
): number | null {
  const result = options.placementSnap?.(probe, { x: axis.x, y: axis.z })
  if (!result?.keys.length) return null
  const denominator = pixelsPerMeter * (axis.x * axis.x + axis.z * axis.z)
  if (!(denominator > 0)) return null
  return (result.delta.x * axis.x + result.delta.y * axis.z) / denominator
}

/**
 * 移动手柄的一步：轴向位移 → 贴墙/贴边吸附 → 网格量化 → 换算位姿。
 * 命中吸附时不再量化网格（两套都改位移会互相打架）。
 */
function moveDragStep(
  active: Extract<HandleDrag, { kind: 'move' }>,
  ray: Ray,
  center: Vec3,
  fine: boolean,
  options: HandleStateOptions,
): void {
  const currentT = axisRayParameter(ray, center, active.spec.axis)
  if (currentT === null) return
  const axis = active.spec.axis
  const pixelsPerMeter = options.pixelsPerMeter?.() ?? 100
  const limits = { minimum: options.minimumElevation?.() ?? 0 }
  let travel = currentT - active.startT
  const horizontal = Math.abs(axis.y) < 1e-7
  const correction = horizontal
    ? axisSnapCorrection(
        lightMovePosition(active.startPose, travel, axis, pixelsPerMeter, limits),
        axis,
        pixelsPerMeter,
        options,
      )
    : null
  const snapGrid = options.snapGrid?.() !== false && options.snapEnabled?.() !== false
  if (correction !== null) travel += correction
  else if (snapGrid) travel = Math.round(travel / gridStep(fine)) * gridStep(fine)
  const moved = lightMovePosition(active.startPose, travel, axis, pixelsPerMeter, limits)
  options.onMovePose?.(moved)
  const signed = travel >= 0 ? `+${editNumberText(travel)}` : editNumberText(travel)
  options.onStatus(`${active.spec.short} ${signed} → ${editNumberText(moved.elevation)} m`)
}

function stepDrag(active: HandleDrag, ray: Ray, center: Vec3, fine: boolean, options: HandleStateOptions): void {
  if (active.kind === 'rotate') {
    rotateDragStep(active, ray, center, fine, options)
    return
  }
  if (active.kind === 'plane') {
    const point = planeRayPoint(ray, center, PLANE_NORMAL)
    if (!point) return
    const scale = options.pixelsPerMeter?.() ?? 100
    options.onMovePose?.({
      x: active.startPose.x + (point.x - active.startPoint.x) * scale,
      y: active.startPose.y + (point.z - active.startPoint.z) * scale,
      elevation: active.startPose.elevation,
    })
    options.onStatus('平面移动')
    return
  }
  moveDragStep(active, ray, center, fine, options)
}

interface MachineState {
  drag: HandleDrag | null
}

function beginDrag(
  state: MachineState,
  options: HandleStateOptions,
  spec: GizmoHandleSpec,
  pose: LightPoseLike,
  center: Vec3,
  ray: Ray,
): boolean {
  const next =
    spec.kind === 'rotate'
      ? rotateDragOf(spec, pose, center, ray, options.onStatus)
      : spec.kind === 'plane'
        ? planeDragOf(spec, pose, center, ray, options.onStatus)
        : moveDragOf(spec, pose, center, ray, options.onStatus)
  if (!next) return false
  state.drag = next
  return true
}

function handlePointerEvent(
  state: MachineState,
  options: HandleStateOptions,
  spec: GizmoHandleSpec,
  phase: 'begin' | 'move' | 'end',
  event: PointerEvent,
): void {
  // 「抬起」必须在投影守卫之前处理：那一帧若相机正好被重建、`pointerRay` 求不出来，
  // 拖动态会永久卡住（下一次按下会以新的 startT 覆盖，物件就此错位）。
  if (phase === 'end') {
    if (!state.drag) return
    state.drag = null
    options.onEnd()
    return
  }
  const pose = options.pose()
  const center = options.center()
  const ray = options.pointerRay?.(event.clientX, event.clientY)
  if (!pose || !center || !ray) return
  if (phase === 'begin') {
    if (beginDrag(state, options, spec, pose, center, ray)) options.onBegin()
    return
  }
  if (!state.drag) return
  stepDrag(state.drag, ray, center, event.altKey, options)
}

/**
 * 取消进行中的拖动：把位姿写回按下前的值，再走同一条提交链路。
 *
 * 只把 `state.drag` 置空是不够的 —— 拖动是「边拖边写」的，直接取消会停在中途的
 * 半成品角度上。`startDegrees` / `startPose` 在 begin 时就已经存好，这里原地回滚。
 */
function cancelDrag(state: MachineState, options: HandleStateOptions): void {
  const active = state.drag
  if (!active) return
  state.drag = null
  if (active.kind === 'rotate') {
    if (active.spec.field) options.onAngle(active.spec.field, active.startDegrees)
  } else {
    options.onMovePose?.({ ...active.startPose })
  }
  options.onEnd()
}

function createHandleStateMachine(options: HandleStateOptions): HandleStateMachine {
  const state: MachineState = { drag: null }
  return {
    handlePointer: (spec, phase, event) => handlePointerEvent(state, options, spec, phase, event),
    cancel() {
      cancelDrag(state, options)
    },
    get dragging() {
      return Boolean(state.drag)
    },
  }
}

interface ToolbarOptionDeps {
  runtime: StudioAppRuntime
  geometry: Geometry
  selection: SelectionBridge
  tx: TransactionState
  beginInteraction: () => void
  commitLights: () => void
}

/**
 * gizmo 的锚点与世界坐标（圆环中心 / 移动箭头原点都从这里出发）。
 *
 * 高度按物件类型分支：
 * - 灯具 → `elevation`（灯位圆点也在发光面附近，两者才对得上）；
 * - 家具 → 包围盒中点。
 *
 * 灯具若也按 `elevation + height/2` 取中点，浅俯角下圆环会浮到灯体上方几十毫米，
 * 而灯位圆点仍在发光面，看起来就是「圆点和坐标系不是同一个地方」。
 */
function anchorOf(runtime: StudioAppRuntime, geometry: Geometry, selection: SelectionBridge): Vec3 | null {
  const id = selection.ids()[0]
  const item = id ? findItem(runtime, id) : undefined
  const plan = id ? planPointOf(runtime, id) : null
  if (!item || !plan) return null
  const elevation = isLightItem(item) ? plan.elevation : plan.elevation + Number(item.height || 0) / 2
  return geometry.toWorld(plan.x, plan.y, elevation)
}

function centerOf(runtime: StudioAppRuntime, geometry: Geometry, selection: SelectionBridge): Vec3 | null {
  return anchorOf(runtime, geometry, selection)
}

/**
 * 圆环半径（米）：**固定 42 屏幕像素**。
 *
 * 用物件尺寸当半径会让大沙发画出直径两三米的环、小台灯缩成一个点；
 * 固定屏幕尺寸后，任何物件在任何相机距离下看到的环都一样大。
 * 像素/米必须在**锚点**上量：同一屏里俯角不同，天花板附近和地面附近的像素/米并不相等。
 */
function radiusOf(runtime: StudioAppRuntime, geometry: Geometry, selection: SelectionBridge): number {
  const anchor = anchorOf(runtime, geometry, selection)
  if (!anchor) return 0.3
  const screenPixels = screenPixelsPerMeter(runtime, geometry, anchor)
  return screenPixels > 0 ? 42 / screenPixels : 0.3
}

function markerOf(
  runtime: StudioAppRuntime,
  geometry: Geometry,
  item: Record<string, unknown>,
): { id: string; name: string; screen: { x: number; y: number } } | null {
  const id = String(item.id || '')
  const plan = id ? planPointOf(runtime, id) : null
  if (!plan) return null
  // 锚点是发光面上的点 —— 从安装原点沿发光法线回退 25mm（灯带 40mm）。
  // 用模型半高会把圆点顶到灯具中段，大俯角下明显偏出灯罩。
  const { normalAxis } = lightFrame(item)
  const offset = item.type === 'striplight' ? -0.04 : -0.025
  const world = geometry.toWorld(plan.x, plan.y, plan.elevation)
  world.x += normalAxis.x * offset
  world.y += normalAxis.y * offset
  world.z += normalAxis.z * offset
  const screen = geometry.project(world)
  if (!screen) return null
  return { id, name: String(item.note || item.name || item.type || '灯光'), screen }
}

function showsLightMarkers(runtime: StudioAppRuntime): boolean {
  const appCtx = runtime.appCtx
  const selected = appCtx.selectedItem as { kind?: string; id?: unknown } | null | undefined
  const hasMultiSelection = (appCtx.selectedItems ?? []).length > 0
  if (selected?.kind === 'item' && !hasMultiSelection) {
    const selectedItem = findItem(runtime, String(selected.id ?? ''))
    if (
      selectedItem &&
      isItemInLibraryScope(appCtx, selectedItem) &&
      isItemShown(appCtx, selectedItem) &&
      isGizmoEligibleItem(selectedItem)
    ) {
      return true
    }
  }
  return libraryModeOf(appCtx) === 'placed' || appCtx.activeLibraryCategory === 'light'
}

function markersOf(runtime: StudioAppRuntime, geometry: Geometry) {
  if (runtime.isEmbeddedStage || !showsLightMarkers(runtime)) return []
  const canvasSize = geometry.hostSize()
  const markers: Array<{ id: string; name: string; screen: { x: number; y: number } }> = []
  for (const item of runtime.appCtx.studioState.items as Array<Record<string, unknown>>) {
    if (!isLightItem(item)) continue
    if (!isItemEditable(runtime.appCtx, item)) continue
    const marker = markerOf(runtime, geometry, item)
    if (!marker) continue
    if (marker.screen.x < 0 || marker.screen.x > canvasSize.width) continue
    if (marker.screen.y < 0 || marker.screen.y > canvasSize.height) continue
    markers.push(marker)
  }
  return markers
}

function editableOf(runtime: StudioAppRuntime, item: Record<string, unknown>): boolean {
  if (runtime.isEmbeddedStage || runtime.appCtx.isInteractionLocked) return false
  return isItemEditable(runtime.appCtx, item) && !modelPendingOf(runtime)
}

function createSnapOptions(
  runtime: StudioAppRuntime,
  geometry: Geometry,
  selectedId: () => string | null,
): SnapSensingOptions {
  return {
    placementSnap: (pose, freedom) => {
      const id = selectedId()
      const item = id ? findItem(runtime, id) : null
      if (!id || !item) return null
      const result = applyPlacementSnap(runtime.appCtx, [id], geometry.mapper().pixelsPerMeter, {
        zoom: runtime.appCtx.planView?.zoom,
        freedom,
        moving: [{ ...(item as Record<string, unknown>), ...pose } as never],
      })
      return { delta: result.delta, keys: result.keys }
    },
    snapEnabled: () => runtime.isSnapEnabled?.() ?? true,
    snapAngles: () => (runtime.appCtx.studioState.settings ?? {}).snapAngles !== false,
    snapGrid: () => (runtime.appCtx.studioState.settings ?? {}).snapGrid !== false,
  }
}

export function createToolbarOptions(deps: ToolbarOptionDeps): LightToolbarOptions {
  const { runtime, geometry, selection, beginInteraction, commitLights } = deps
  // gizmo 只服务单选：多选时若取第一个 id，拖动圆环只会转其中一件，用户会以为「多选失效」。
  const selectedId = (): string | null => {
    const ids = selection.ids()
    return ids.length === 1 ? ids[0] : null
  }
  return {
    host: globalThis.document.getElementById('preview-3d') as HTMLElement,
    pose: () => {
      const id = selectedId()
      const item = id ? findItem(runtime, id) : null
      if (!id || !item) return null
      if (!isItemInLibraryScope(runtime.appCtx, item)) return null
      if (!isItemShown(runtime.appCtx, item)) return null
      if (!isGizmoEligibleItem(item)) return null
      return item as Record<string, unknown>
    },
    isLight: (pose) => isLightItem(pose as Record<string, unknown>),
    center: () => centerOf(runtime, geometry, selection),
    project: geometry.project,
    pointerRay: geometry.pointerRay,
    pixelsPerMeter: () => geometry.mapper().pixelsPerMeter,
    radius: () => radiusOf(runtime, geometry, selection),
    itemId: selectedId,
    markers: () => markersOf(runtime, geometry),
    editable: () => {
      const id = selectedId()
      const item = id ? findItem(runtime, id) : null
      return item ? editableOf(runtime, item as Record<string, unknown>) : false
    },
    minimumElevation: () => {
      const id = selectedId()
      return id ? elevationLimitsOf(runtime, id).minimum : 0
    },
    ...createSnapOptions(runtime, geometry, selectedId),
    onSelectItem: (id: string) => {
      runtime.selectSceneObject('item', id)
      runtime.refreshStudioUi?.()
      runtime.refreshStudioView?.()
    },
    onChange: (axis: LightAxis, degrees: number) => {
      const id = selectedId()
      const item = findItem(runtime, id ?? '')
      if (!id || !item) return
      writeItemState(runtime, selection, id, (target) => {
        if (isLightItem(target)) target.stripMount = 'custom'
        target[axis] = ((degrees % 360) + 360) % 360
      })
      runtime.refreshStudioView?.()
    },
    onMovePose: (next: { x: number; y: number; elevation: number }) => {
      const id = selectedId()
      if (!id) return
      writeItemState(runtime, selection, id, (item) => {
        item.x = next.x
        item.y = next.y
        item.elevation = next.elevation
      })
      const object = selection.liveObject(id)
      if (object) {
        const world = geometry.toWorld(next.x, next.y, next.elevation)
        ;(object.position as { set: (x: number, y: number, z: number) => void }).set(world.x, world.y, world.z)
      }
      runtime.refreshStudioView?.()
    },
    onBegin: () => {
      beginInteraction()
    },
    onEnd: () => {
      commitLights()
    },
  }
}

/**
 * 灯带 gizmo 的 SVG 视图：圆环 / 箭头 + 手柄 + 灯位圆点。
 * 角度换算、滑杆、提交链路仍在工具条里。
 *
 * 为什么 SVG 而不是 DOM 绝对定位：圆环是二维折线，SVG 的 `path` 一条就够，
 * 用 div 拼 40 段会多出 120 个节点且缩放时线宽会漂。
 */

const SVG_NS = 'http://www.w3.org/2000/svg'

interface LightGizmoMarker {
  id: string
  name: string
  screen: { x: number; y: number }
}

interface LightGizmoRenderState {
  handles: GizmoHandleSpec[] | null
  mode: 'move' | 'rotate'
  space: 'world' | 'local'
  rotationAxis: LightAxis
  editable: boolean
  itemId: string | null
  width: number
  height: number
}

interface LightGizmoViewOptions {
  host: HTMLElement
  markers: () => LightGizmoMarker[]
  onSelectItem: (id: string) => void
  onAxisPointer: (handle: GizmoHandleSpec, phase: 'begin' | 'move' | 'end', event: PointerEvent) => void
  onAxisFocus: (axis: LightAxis) => void
}

interface LightGizmoView {
  render: (state: LightGizmoRenderState | null) => void
  dispose: () => void
}

/**
 * 屏幕坐标 → SVG 属性文本。
 *
 * **不取整**：取整会让灯位圆点只能按 1px 台阶移动，相机连续旋转 / 缩放时整层圆点「一跳一跳」，
 * 而圆环路径是 0.1px 精度 —— 两者一动一静，看起来就是灯光图在抖。浮点写法的浏览器光栅化本来就是抗锯齿的。
 */
function pointText(value: number): string {
  return Number.isFinite(value) ? String(value) : '0'
}

interface GizmoNodes {
  svg: SVGSVGElement
  handleLayer: SVGGElement
  pointLayer: SVGGElement
  handles: Map<string, HandleNodes>
  points: Map<string, SVGCircleElement>
  dragging: { spec: GizmoHandleSpec; pointerId: number } | null
}

interface HandleNodes {
  group: SVGGElement
  hit: SVGPathElement
  line: SVGPathElement
  head: SVGPathElement
  label: SVGTextElement
  spec: GizmoHandleSpec
}

function createLayer(documentNode: Document, svg: SVGSVGElement, className: string): SVGGElement {
  const layer = documentNode.createElementNS(SVG_NS, 'g')
  layer.classList.add(className)
  svg.append(layer)
  return layer
}

function createHandleGroup(documentNode: Document, spec: GizmoHandleSpec): HandleNodes {
  const group = documentNode.createElementNS(SVG_NS, 'g')
  group.dataset.lightHandle = spec.key
  group.setAttribute('role', 'slider')
  group.setAttribute('tabindex', '0')
  group.setAttribute('aria-label', spec.label)
  const hit = documentNode.createElementNS(SVG_NS, 'path')
  hit.classList.add('light-handle-hit')
  const line = documentNode.createElementNS(SVG_NS, 'path')
  line.classList.add('light-handle-line')
  const head = documentNode.createElementNS(SVG_NS, 'path')
  head.classList.add('light-handle-head')
  const label = documentNode.createElementNS(SVG_NS, 'text')
  label.classList.add('light-handle-label')
  group.append(hit, line, head, label)
  return { group, hit, line, head, label, spec }
}

function bindHandlePointer(nodes: HandleNodes, gizmo: GizmoNodes, options: LightGizmoViewOptions): void {
  const resolve = (): GizmoHandleSpec | null => gizmo.handles.get(String(nodes.group.dataset.lightHandle))?.spec ?? null
  nodes.hit.addEventListener('pointerdown', (event: PointerEvent) => {
    if (event.button !== 0) return
    const spec = resolve()
    if (!spec) return
    event.preventDefault()
    event.stopPropagation()
    gizmo.dragging = { spec, pointerId: event.pointerId }
    nodes.group.setPointerCapture?.(event.pointerId)
    if (spec.field) options.onAxisFocus(spec.field)
    options.onAxisPointer(spec, 'begin', event)
  })
  nodes.group.addEventListener('pointermove', (event: PointerEvent) => {
    if (!gizmo.dragging || gizmo.dragging.pointerId !== event.pointerId) return
    event.preventDefault()
    event.stopPropagation()
    options.onAxisPointer(gizmo.dragging.spec, 'move', event)
  })
  const finish = (event: PointerEvent): void => {
    if (!gizmo.dragging || gizmo.dragging.pointerId !== event.pointerId) return
    const spec = gizmo.dragging.spec
    gizmo.dragging = null
    nodes.group.releasePointerCapture?.(event.pointerId)
    options.onAxisPointer(spec, 'end', event)
  }
  nodes.group.addEventListener('pointerup', finish)
  nodes.group.addEventListener('pointercancel', finish)
  nodes.group.addEventListener('focus', () => {
    const spec = resolve()
    if (spec?.field) options.onAxisFocus(spec.field)
  })
}

function createPointNode(
  documentNode: Document,
  marker: LightGizmoMarker,
  options: LightGizmoViewOptions,
): SVGCircleElement {
  const circle = documentNode.createElementNS(SVG_NS, 'circle')
  circle.classList.add('editor-light-point')
  circle.dataset.editorLightId = marker.id
  circle.setAttribute('r', '6')
  circle.setAttribute('role', 'button')
  const pick = (event: Event): void => {
    event.preventDefault()
    event.stopPropagation()
    options.onSelectItem(marker.id)
  }
  circle.addEventListener('pointerdown', pick)
  circle.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') pick(event)
  })
  return circle
}

function renderPoints(
  gizmo: GizmoNodes,
  documentNode: Document,
  options: LightGizmoViewOptions,
  itemId: string | null,
): boolean {
  const visible = new Set<string>()
  for (const marker of options.markers()) {
    visible.add(marker.id)
    const circle = gizmo.points.get(marker.id) ?? createPointNode(documentNode, marker, options)
    if (!gizmo.points.has(marker.id)) {
      gizmo.pointLayer.append(circle)
      gizmo.points.set(marker.id, circle)
    }
    circle.setAttribute('cx', pointText(marker.screen.x))
    circle.setAttribute('cy', pointText(marker.screen.y))
    circle.setAttribute('aria-label', `选择灯光 ${marker.name}`)
    circle.setAttribute('aria-pressed', String(marker.id === itemId))
  }
  for (const [id, circle] of gizmo.points) {
    if (visible.has(id)) continue
    circle.remove()
    gizmo.points.delete(id)
  }
  return visible.size > 0
}

function renderHandleSpec(nodes: HandleNodes, spec: GizmoHandleSpec, state: LightGizmoRenderState): void {
  const inactive = spec.kind === 'rotate' && spec.field !== null && spec.field !== state.rotationAxis
  nodes.spec = spec
  nodes.group.style.display = ''
  nodes.group.style.setProperty('--light-axis-color', spec.color)
  nodes.group.classList.toggle('is-inactive-axis', inactive)
  nodes.group.classList.toggle('is-selected-axis', spec.kind === 'rotate' && !inactive)
  nodes.group.classList.toggle('disabled', !state.editable)
  nodes.group.setAttribute('aria-disabled', String(!state.editable || inactive))
  nodes.group.setAttribute('tabindex', inactive ? '-1' : '0')
  nodes.hit.setAttribute('d', spec.path)
  nodes.line.setAttribute('d', spec.path)
  nodes.head.setAttribute('d', spec.head)
  nodes.label.textContent = spec.short
  nodes.label.setAttribute('x', pointText(spec.labelPoint.x))
  nodes.label.setAttribute('y', pointText(spec.labelPoint.y))
  nodes.label.style.display = ''
}

function renderHandles(
  gizmo: GizmoNodes,
  documentNode: Document,
  options: LightGizmoViewOptions,
  state: LightGizmoRenderState,
): void {
  const visible = new Set<string>()
  for (const spec of state.handles ?? []) {
    visible.add(spec.key)
    let nodes = gizmo.handles.get(spec.key)
    if (!nodes) {
      nodes = createHandleGroup(documentNode, spec)
      gizmo.handleLayer.append(nodes.group)
      bindHandlePointer(nodes, gizmo, options)
      gizmo.handles.set(spec.key, nodes)
    }
    renderHandleSpec(nodes, spec, state)
  }
  for (const [key, nodes] of gizmo.handles) {
    if (visible.has(key)) continue
    nodes.group.style.display = 'none'
  }
}

/**
 * 清掉所有手柄节点。
 *
 * 必须有这一支：没有手柄的帧（取消选中、灯具被隐藏）**不能只是跳过渲染** ——
 * 灯位圆点还让 svg 保持可见，上一帧的箭头就会留在画面上「点得到但拖不动」。
 */
function hideAllHandles(gizmo: GizmoNodes): void {
  for (const nodes of gizmo.handles.values()) nodes.group.style.display = 'none'
}

function createLightGizmoView(options: LightGizmoViewOptions): LightGizmoView {
  const documentNode = options.host.ownerDocument
  const svg = documentNode.createElementNS(SVG_NS, 'svg')
  svg.classList.add('editor-light-gizmo')
  svg.toggleAttribute('hidden', true)
  svg.setAttribute('aria-hidden', 'true')
  const gizmo: GizmoNodes = {
    svg,
    handleLayer: createLayer(documentNode, svg, 'editor-light-handles'),
    pointLayer: createLayer(documentNode, svg, 'editor-light-points'),
    handles: new Map(),
    points: new Map(),
    dragging: null,
  }
  options.host.append(svg)

  return {
    render(state) {
      if (!state) {
        svg.toggleAttribute('hidden', true)
        hideAllHandles(gizmo)
        renderPoints(gizmo, documentNode, options, null)
        return
      }
      const hasHandles = Boolean(state.handles?.length)
      svg.setAttribute('viewBox', `0 0 ${Math.max(1, state.width)} ${Math.max(1, state.height)}`)
      const hasPoints = renderPoints(gizmo, documentNode, options, state.itemId)
      if (hasHandles) renderHandles(gizmo, documentNode, options, state)
      else hideAllHandles(gizmo)
      svg.toggleAttribute('hidden', !hasHandles && !hasPoints)
    },
    dispose() {
      gizmo.dragging = null
      svg.remove()
      gizmo.handles.clear()
      gizmo.points.clear()
    },
  }
}

/**
 * 灯带方向工具条。固定在画布左上角的横排容器，含
 * `移动 / 旋转 / 世界轴 / 自身轴`、三个 `button[data-light-axis]`、`output.editor-light-status`。
 *
 * 本实现的行为约定：
 * - 点轴按钮**直接进入旋转模式**，不再要求先点「旋转」；
 * - 轴的高亮只在旋转模式下成立；
 * - Esc / 工作区切换会**回滚**进行中的拖动。
 */

interface LightToolbarOptions extends SnapSensingOptions {
  host: HTMLElement
  pose: () => LightPoseLike | null
  isLight?: (pose: LightPoseLike) => boolean
  center?: () => Vec3 | null
  project?: (world: Vec3) => { x: number; y: number } | null
  pointerRay?: (clientX: number, clientY: number) => Ray | null
  markers?: () => LightGizmoMarker[]
  onSelectItem?: (id: string) => void
  itemId?: () => string | null
  radius?: () => number
  onChange: (axis: LightAxis, degrees: number) => void
  onMovePose?: (pose: { x: number; y: number; elevation: number }) => void
  onBegin: () => void
  onEnd: () => void
  minimumElevation?: () => number
  pixelsPerMeter?: () => number
  editable?: () => boolean
}

interface LightToolbar {
  update: () => void
  cancel: () => void
  dispose: () => void
}

function axisValueText(pose: LightPoseLike | null, axis: LightAxis): string {
  const value = Number(pose?.[axis])
  if (!pose || !Number.isFinite(value)) return ''
  return `${editNumberText(((value % 360) + 360) % 360)}°`
}

/**
 * 轴按钮的态、文案与读数。
 *
 * 显隐规则：
 * - 灯带：平面方向 / 安装倾斜 / 出光方向；
 * - 三轴物件（家具 / 上传模型 / 庭院模型）：水平旋转 / 左右倾斜 / 前后俯仰；
 * - 普通灯具：只有平面方向。
 */
function syncAxisButtons(
  dom: ToolbarDom,
  pose: LightPoseLike | null,
  options: { isStrip: boolean; isThreeAxis: boolean; effectiveAxis: LightAxis; rotating: boolean; editable: boolean },
): void {
  const visibleAxes = options.isStrip ? AXIS_ORDER : options.isThreeAxis ? THREE_AXIS_ORDER : (['rotation'] as const)
  for (const [candidate, button] of dom.axisButtons) {
    const visible = visibleAxes.includes(candidate)
    button.hidden = !visible
    button.disabled = !options.editable
    button.setAttribute('aria-pressed', String(options.rotating && candidate === options.effectiveAxis))
    if (!visible) continue
    const label = axisLabelFor(candidate, options.isThreeAxis)
    const nameNode = button.querySelector('.editor-light-toolbar-axis-name')
    if (nameNode && nameNode.textContent !== label) nameNode.textContent = label
    button.title = `选择${label}轴（自动进入旋转模式），拖动圆环即可调整`
    button.setAttribute('aria-label', `选择${label}旋转轴`)
    const value = dom.axisValues.get(candidate)
    if (!value) continue
    const text = axisValueText(pose, candidate)
    if (value.textContent !== text) value.textContent = text
  }
}

/**
 * 按钮态同步。
 * - 轴按钮**永不因模式变灰**：点它本身就是「切到旋转并用这根轴」的入口；
 * - 轴的高亮只在旋转模式下成立；
 * - 不可编辑时全部按钮置灰。
 */
function syncButtons(
  dom: ToolbarDom,
  state: { mode: LightMode; space: LightSpace; axis: LightAxis },
  pose: LightPoseLike | null,
  editable: boolean,
): void {
  const isStrip = pose?.type === 'striplight'
  const isThreeAxis = !isStrip && Boolean(pose && supportsItemThreeRotation(pose as { type?: string }))
  const effectiveAxis: LightAxis = isStrip || isThreeAxis ? state.axis : 'rotation'
  const rotating = state.mode === 'rotate'
  for (const [candidate, button] of dom.modeButtons) {
    if (candidate === 'rotate') button.hidden = !isStrip && !isThreeAxis
    button.disabled = !editable
    button.setAttribute('aria-pressed', String(candidate === state.mode))
  }
  for (const [candidate, button] of dom.spaceButtons) {
    button.disabled = !editable || rotating
    button.setAttribute('aria-pressed', String(rotating ? false : candidate === state.space))
  }
  syncAxisButtons(dom, pose, { isStrip, isThreeAxis, effectiveAxis, rotating, editable })
}

const TOOLBAR_TITLE =
  '拖动箭头移动；点「旋转轴」里的彩色按钮直接进入旋转，再拖动加粗圆环。Alt 精调，S 暂停吸附，Esc 取消。'
const THREE_AXIS_TOOLBAR_TITLE =
  '点「水平旋转 / 左右倾斜 / 前后俯仰」切换要调的轴，再拖动加粗圆环；Alt 精调，Esc 取消。'

function idleStatusText(pose: LightPoseLike): string {
  const elevation = Number(pose.elevation)
  return `${itemElevationMeaning(pose.type).label} ${editNumberText(Number.isFinite(elevation) ? elevation : 0)} m`
}

interface ToolbarState {
  mode: LightMode
  space: LightSpace
  axis: LightAxis
}

function renderEmptyGizmo(options: LightToolbarOptions, gizmo: LightGizmoView, state: ToolbarState): void {
  gizmo.render({
    handles: [],
    mode: state.mode,
    space: state.space,
    rotationAxis: state.axis,
    editable: false,
    itemId: null,
    width: options.host.clientWidth,
    height: options.host.clientHeight,
  })
}

function syncLightChrome(
  dom: ToolbarDom,
  pose: LightPoseLike,
  state: ToolbarState,
  mode: LightMode,
  dragging: boolean,
  editable: boolean,
): void {
  syncButtons(dom, { mode, space: state.space, axis: state.axis }, pose, editable)
  dom.root.title = TOOLBAR_TITLE
  dom.root.toggleAttribute('data-dragging', dragging)
  if (!dragging) dom.status.textContent = idleStatusText(pose)
}

function gizmoHandlesOf(
  options: LightToolbarOptions,
  pose: LightPoseLike,
  mode: LightMode,
  isLight: boolean,
  space: LightSpace,
): ReturnType<typeof lightGizmoHandles> {
  const center = options.center?.()
  const project = options.project
  if (!center || !project) return []
  return lightGizmoHandles({
    center,
    pose,
    radius: options.radius?.() ?? 0.3,
    project,
    mode,
    space,
    rotationLabel: isLight ? '平面方向' : '平面旋转',
    planeCenter: !isLight,
  })
}

function renderToolbar(
  options: LightToolbarOptions,
  dom: ToolbarDom,
  gizmo: LightGizmoView,
  state: ToolbarState,
  dragging: boolean,
): void {
  const pose = options.pose()
  if (!pose) {
    dom.root.hidden = true
    renderEmptyGizmo(options, gizmo, state)
    return
  }
  const isLight = options.isLight?.(pose) ?? true
  const isThreeAxis = !isLight && supportsItemThreeRotation(pose as { type?: string })
  dom.root.hidden = !isLight && !isThreeAxis
  dom.toolsRow?.toggleAttribute('hidden', !isLight)
  const mode: LightMode = isLight ? state.mode : 'rotate'
  /*
   * 轴按钮与圆环必须用**同一个**生效轴：单自由度物件只剩「平面方向」一根环，
   * 若这里仍传 `state.axis`（默认还是 `stripRollRotation`），那唯一的一根环会被
   * gizmo 判成「非当前轴」而变灰、不可拖 —— 看起来就是「旋转模式没反应」。
   */
  const rotationAxis: LightAxis = pose.type === 'striplight' || isThreeAxis ? state.axis : 'rotation'
  const editable = options.editable?.() ?? true
  if (isLight || isThreeAxis) {
    syncLightChrome(dom, pose, state, mode, dragging, editable)
    if (!isLight) dom.root.title = THREE_AXIS_TOOLBAR_TITLE
  }
  gizmo.render({
    handles: gizmoHandlesOf(options, pose, mode, isLight, state.space),
    mode,
    space: state.space,
    rotationAxis,
    editable,
    itemId: options.itemId?.() ?? null,
    width: options.host.clientWidth,
    height: options.host.clientHeight,
  })
}

function createMachineOptions(
  options: LightToolbarOptions,
  dom: ToolbarDom,
  onSettled: () => void,
): Parameters<typeof createHandleStateMachine>[0] {
  return {
    pose: options.pose,
    center: () => options.center?.() ?? null,
    pointerRay: options.pointerRay,
    pixelsPerMeter: options.pixelsPerMeter,
    minimumElevation: options.minimumElevation,
    placementSnap: options.placementSnap,
    snapEnabled: options.snapEnabled,
    snapAngles: options.snapAngles,
    snapGrid: options.snapGrid,
    onBegin: options.onBegin,
    onEnd: () => {
      options.onEnd()
      onSettled()
    },
    onAngle: options.onChange,
    onMovePose: options.onMovePose,
    onStatus: (text) => {
      dom.status.textContent = text
    },
  }
}

/** Esc 取消进行中的拖动。捕获阶段接管并阻止冒泡，否则同一次 Esc 会走到全局处理器把相机也复位。 */
function bindEscapeCancel(documentNode: Document, cancel: () => void, dragging: () => boolean): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !dragging()) return
    event.preventDefault()
    event.stopPropagation()
    cancel()
  }
  documentNode.addEventListener('keydown', onKeyDown, true)
  return () => documentNode.removeEventListener('keydown', onKeyDown, true)
}

export function createLightToolbar(options: LightToolbarOptions): LightToolbar {
  const documentNode = options.host.ownerDocument
  const state: ToolbarState = { mode: 'move', space: 'local', axis: 'stripRollRotation' }
  let lastPoseKey = ''
  const update = (): void => {
    const pose = options.pose()
    if (!pose) {
      lastPoseKey = ''
    } else {
      const key = `${options.itemId?.() ?? ''}|${String(pose.type ?? '')}`
      if (key !== lastPoseKey) {
        lastPoseKey = key
        // 灯带默认给「移动」箭头；三轴物件没有箭头，直接进旋转（否则选中家具后
        // 工具条亮着却没有可拖的东西，要再点一次轴按钮才出现圆环）。
        if (pose.type === 'striplight') state.mode = 'move'
        else if (supportsItemThreeRotation(pose as { type?: string })) {
          state.mode = 'rotate'
          // 默认落在「水平旋转」：多数人先转朝向，而不是先倾斜。
          if (state.axis !== 'rotation' && state.axis !== 'verticalRotation' && state.axis !== 'rollRotation') {
            state.axis = 'rotation'
          }
        } else state.mode = 'move'
      }
    }
    renderToolbar(options, dom, gizmo, state, machine.dragging)
  }
  const dom = createToolbarDom(documentNode, options.host, {
    onMode: (next) => {
      state.mode = next
      update()
    },
    onSpace: (next) => {
      state.space = next
      update()
    },
    onAxis: (axis) => {
      state.mode = 'rotate'
      state.axis = axis
      update()
    },
  })

  const machine: HandleStateMachine = createHandleStateMachine(createMachineOptions(options, dom, update))

  const gizmo: LightGizmoView = createLightGizmoView({
    host: options.host,
    markers: () => options.markers?.() ?? [],
    onSelectItem: (id) => options.onSelectItem?.(id),
    onAxisFocus: (axis) => {
      state.axis = axis
      update()
    },
    onAxisPointer: (spec, phase, event) => machine.handlePointer(spec, phase, event),
  })

  const unbindEscape = bindEscapeCancel(
    documentNode,
    () => {
      machine.cancel()
      update()
    },
    () => machine.dragging,
  )

  return {
    update,
    cancel() {
      machine.cancel()
      update()
    },
    dispose() {
      unbindEscape()
      gizmo.dispose()
      dom.root.remove()
    },
  }
}
