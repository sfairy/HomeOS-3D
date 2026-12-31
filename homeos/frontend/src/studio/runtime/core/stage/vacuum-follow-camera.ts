/** 扫地机（vacuum）家族：跟随漫游 / 地图与运动同步 / 石头位置轮询 / 绑定与快捷收集。从 `mountStage()` 闭包切出；全部可变状态（跟随快照、`vacuumHaSession`、轮询 scope、签名快照、覆盖层映射）经依赖袋访问器走宿主 `ctx` / 袋，禁止提升模块作用域。 */

import { createVacuumMotion, vacuumBirdCamera, vacuumFollowPose } from '../../devices/vacuum/vacuum'
import {
  createVacuumMaps,
  vacuumStatusPresentation,
  vacuumBindingsForMap,
  vacuumMapCapability,
} from '../../devices/vacuum/vacuum'
import type { VacuumFrame } from '../../devices/vacuum/vacuum-map-frame'
import { createRoborockPositionPoller, roborockPositionTargets } from '../../devices/vacuum/vacuum-position'
import {
  DEFAULT_BUTTON_SIZE as defaultButtonSize,
  buttonIconSize as resolveButtonIconSize,
} from '@/studio/bridge/presets'

/** vacuum 家族依赖袋：`mountOptions` / `stageModelIndex` 是挂载期不变量直接持有；宿主函数与可变状态一律走 getter / setter 现取。 */
interface VacuumFamilyDeps {
  mountOptions: any
  stageModelIndex: any
  three: any
  getVacuumFollowCamera: () => any
  getVacuumMotion: () => any
  getVacuumMaps: () => any
  getRoborockPoller: () => any
  getFollowToggleButton: () => any
  postHostMessage: (hostMessage: any) => void
  getOptions: () => any
  getDeviceStates: () => any
  getIsEditing: () => boolean
  getIsControlReady: () => boolean
  getIsStagePresented: () => boolean
  getIsPresentedVisible: () => boolean
  getIsAwaitingFloorViewAdjust: () => boolean
  getIsRangeEditorOpen: () => boolean
  getActiveModule: () => string
  getSelectedFloorId: () => string
  getFocusedItemId: () => string
  getStartupProgress: () => number
  getCameraMotionSnapshot: () => any
  setCameraMotionSnapshot: (nextSnapshot: any) => void
  getFollowVacuumId: () => string
  setFollowVacuumId: (nextVacuumId: string) => void
  getFollowReturnCamera: () => any
  setFollowReturnCamera: (nextSnapshot: any) => void
  getFollowCameraPose: () => any
  setFollowCameraPose: (nextPose: any) => void
  getVacuumHaSession: () => string
  setVacuumHaSession: (nextSession: string) => void
  getRoborockPositionScope: () => any
  setRoborockPositionScope: (nextScope: any) => void
  nextRoborockPositionScopeId: () => number
  getPolledRoborockPositions: () => Map<string, { x: number; y: number; heading?: number | null }>
  getVacuumTraceStatusByEntity: () => Map<string, string>
  getVacuumSyncSignature: () => any
  setVacuumSyncSignature: (nextSignature: any) => void
  getVacuumMapSignature: () => any
  setVacuumMapSignature: (nextSignature: any) => void
  getVacuumOverlayByKey: () => Map<any, any>
  getTrackedHaSource: () => string | undefined
  getTrackedHaEpoch: () => number | undefined
  matchesSelectedFloor: (floorBinding: any) => boolean
  isBindingOnSelectedFloor: (binding: any) => boolean
  wakeSceneBackground: () => void
  wakeBackgroundAnimation: () => void
  startCameraMotion: (
    cameraMotionSnapshot: any,
    motionFlagA: any,
    motionFlagB: any,
    motionCallback: () => void,
    motionOwner: string,
  ) => void
  exitFocusMode: (exitOptions?: { immediate?: boolean; preserveCamera?: boolean }) => void
  syncFocusHidden: () => void
  syncCameraInteraction: () => void
  syncAvailability: () => void
  getStageHandlersHost: () => any
}

export const VACUUM_FOCUS_LIFT = 0.06

/** 把相机机位重新对准目标点（保持相对偏移，不改朝向/距离）。对应上游 `Us`。 */
export function offsetVacuumFocusCamera(cameraPose: any, targetPoint: number[]) {
  return {
    ...cameraPose,
    target: [...targetPoint],
    position: (cameraPose.position || [0, 1, 0]).map(
      (componentValue: number, axisIndex: number) =>
        targetPoint[axisIndex] + componentValue - (cameraPose.target?.[axisIndex] ?? 0),
    ),
  }
}

/** 以目标点为中心的俯视跟随基准机位（对应上游 `sc`，扫地机近距跟随取 0.28 缩放）。 */
export function vacuumFocusBaseCamera(cameraPose: any, targetPoint: number[], scale = 0.28) {
  const offsetX = (cameraPose?.position?.[0] || 0) - (cameraPose?.target?.[0] || 0),
    offsetZ = (cameraPose?.position?.[2] || 1) - (cameraPose?.target?.[2] || 0),
    horizontalScale = (2.5 * scale) / (Math.hypot(offsetX, offsetZ) || 1)
  return {
    ...cameraPose,
    mode: 'perspective',
    position: [
      targetPoint[0] + offsetX * horizontalScale,
      targetPoint[1] + 6 * scale,
      targetPoint[2] + offsetZ * horizontalScale,
    ],
    target: [...targetPoint],
    up: [0, 1, 0],
    zoom: 1,
    focalLength: 40,
    frameSize: 5,
  }
}

/** 解算扫地机当前世界锚点（对应上游 `Yr`）：实际世界坐标抬高 `VACUUM_FOCUS_LIFT`。 */
export function vacuumFocusAnchor(vacuumMotion: any, vacuumMarkerId: any, focusLift = VACUUM_FOCUS_LIFT) {
  const anchorPoint = vacuumMotion?.worldPosition?.(vacuumMarkerId)
  if (!anchorPoint) return null
  anchorPoint.y += focusLift
  return anchorPoint
}

/** 按目标包围球半径与弹窗占位把相机推近到可清晰看到扫地机（对应上游 `Cm`）。 */
export function fitVacuumFocus(
  three: any,
  cameraPose: any,
  focusRadiusValue: number,
  width: number,
  height: number,
  popupBounds?: { left: number; top: number; right: number; bottom: number } | null,
) {
  const fullRect = { x: 0, y: 0, w: width, h: height },
    candidateRects = popupBounds
      ? [
          { ...fullRect, w: width * popupBounds.left },
          { ...fullRect, x: width * popupBounds.right, w: width * (1 - popupBounds.right) },
          { ...fullRect, h: height * popupBounds.top },
          { ...fullRect, y: height * popupBounds.bottom, h: height * (1 - popupBounds.bottom) },
        ]
      : [fullRect],
    focalPixels = (Math.max(width, height) * (Number(cameraPose?.focalLength) || 40)) / 35
  let bestFit: { distance: number; dx: number; dy: number } | null = null
  for (const rect of candidateRects) {
    if (rect.w <= 0 || rect.h <= 0) continue
    const dx = rect.x + rect.w / 2 - width / 2,
      dy = rect.y + rect.h / 2 - height / 2,
      distance =
        focusRadiusValue *
        Math.max(
          Math.hypot(focalPixels, Math.abs(dx) + 0.4 * rect.w) / (0.4 * rect.w),
          Math.hypot(focalPixels, Math.abs(dy) + 0.4 * rect.h) / (0.4 * rect.h),
        )
    if (!bestFit || distance < bestFit.distance) bestFit = { distance, dx, dy }
  }
  if (!bestFit) return null
  const viewDirection = new three.Vector3(...(cameraPose.position || [0, 1, 0])).sub(
      new three.Vector3(...(cameraPose.target || [0, 0, 0])),
    ),
    distance = Math.max(bestFit.distance, popupBounds ? 1.45 : viewDirection.length())
  viewDirection.normalize()
  const rightAxis = new three.Vector3().crossVectors(new three.Vector3(0, 1, 0), viewDirection).normalize(),
    upAxis = new three.Vector3().crossVectors(viewDirection, rightAxis),
    shift = rightAxis
      .multiplyScalar((-bestFit.dx * distance) / focalPixels)
      .addScaledVector(upAxis, (bestFit.dy * distance) / focalPixels),
    fittedTarget = new three.Vector3(...(cameraPose.target || [0, 0, 0])).add(shift)
  return {
    ...cameraPose,
    target: fittedTarget.toArray(),
    position: fittedTarget.addScaledVector(viewDirection, distance).toArray(),
  }
}

/** 扫地机标签点击后的近距跟随取景状态：`{item, base, view, anchor, fitId, bounds}`，随标签移动每帧跟随。 */
export function createVacuumFocusController(deps: VacuumFamilyDeps) {
  let focusState: any = null,
    fitCounter = 0
  const canvasSize = () => {
    const canvasElement = deps.mountOptions.canvas || deps.mountOptions.container
    return {
      width: canvasElement?.clientWidth || 0,
      height: canvasElement?.clientHeight || 0,
    }
  }
  const applyFittedView = (view: any) => {
    const motionSnapshot = deps.getCameraMotionSnapshot()
    if (motionSnapshot?.owner === 'focus' && motionSnapshot.focused)
      deps.startCameraMotion(view, true, false, () => {}, 'focus')
    else if (!motionSnapshot) deps.mountOptions.applyCameraPose(view)
  }
  const refit = (anchorPoint: any, applyCamera = true) => {
    if (!focusState || !anchorPoint) return
    const { width, height } = canvasSize(),
      radius = deps.getVacuumMotion()?.focusRadius?.(focusState.item.id, VACUUM_FOCUS_LIFT)
    if (!(width > 0 && height > 0 && radius > 0 && Number.isFinite(radius))) return
    const fittedView = fitVacuumFocus(
      deps.three,
      offsetVacuumFocusCamera(focusState.base, anchorPoint.toArray()),
      radius,
      width,
      height,
      focusState.bounds,
    )
    if (!fittedView) return
    focusState.anchor = anchorPoint.toArray()
    focusState.view = fittedView
    applyCamera && applyFittedView(fittedView)
  }
  return {
    get fitId() {
      return focusState?.fitId || 0
    },
    get active() {
      return !!focusState
    },
    anchorFor(vacuumMarkerId: any) {
      return vacuumFocusAnchor(deps.getVacuumMotion(), vacuumMarkerId)
    },
    enter(item: any, cameraPose: any, anchorPoint: any) {
      if (!anchorPoint) {
        focusState = null
        return null
      }
      const targetArray = anchorPoint.toArray(),
        baseCamera = vacuumFocusBaseCamera(cameraPose, targetArray)
      focusState = {
        item,
        base: baseCamera,
        view: baseCamera,
        anchor: [...targetArray],
        bounds: null,
        fitId: ++fitCounter,
      }
      refit(anchorPoint, false)
      return { view: focusState.view, fitId: focusState.fitId }
    },
    clear() {
      focusState = null
    },
    handlePopupLayout(message: any, focusedId: any) {
      if (!focusState || !message?.fitId || message.fitId !== focusState.fitId || message.id !== focusedId) return
      const { left, top, right, bottom } = message.bounds || {}
      if (
        ![left, top, right, bottom].every(
          (boundValue: any) => Number.isFinite(boundValue) && boundValue >= 0 && boundValue <= 1,
        ) ||
        left >= right ||
        top >= bottom
      )
        return
      focusState.bounds = { left, top, right, bottom }
      refit(vacuumFocusAnchor(deps.getVacuumMotion(), focusedId))
    },
    tick(moved: boolean) {
      if (!focusState || deps.getCameraMotionSnapshot()) return
      const liveAnchor = vacuumFocusAnchor(deps.getVacuumMotion(), focusState.item.id)
      if (!liveAnchor) {
        focusState = null
        return
      }
      const delta = liveAnchor.toArray().map((component: number, axis: number) => component - focusState.anchor[axis])
      if (!delta.some((component: number) => Math.abs(component) > 1e-6)) return
      const nextViewTarget = focusState.view.target.map((component: number, axis: number) => component + delta[axis]),
        nextView = offsetVacuumFocusCamera(focusState.view, nextViewTarget)
      focusState.view = nextView
      focusState.anchor = liveAnchor.toArray()
      moved && deps.mountOptions.applyCameraPose(nextView)
    },
  }
}

/** 「跟随漫游」按钮点击回调：未跟随时选目标进入，已跟随时退出。 */
function toggleVacuumFollow(deps: VacuumFamilyDeps, followToggleButton: any, requestedVacuumId = '') {
  if (deps.getFollowVacuumId()) {
    stopVacuumFollow(deps, followToggleButton)
    return
  }
  if (deps.mountOptions.floorTransitionActive || deps.getCameraMotionSnapshot()?.owner === 'floor') return
  if (deps.getIsEditing() || !deps.getIsControlReady()) return
  const followableVacuums = (deps.getOptions().devices?.vacuums || []).filter(
      (followableVacuum: any) =>
        deps.matchesSelectedFloor(followableVacuum) && deps.getVacuumMotion()?.hasTracking(followableVacuum.id),
    ),
    followVacuum =
      (requestedVacuumId ? followableVacuums.find((candidate: any) => candidate.id === requestedVacuumId) : null) ||
      followableVacuums.find(
        (followCandidateVacuum: any) => 'vacuum:' + followCandidateVacuum.id === deps.getFocusedItemId(),
      ) ||
      followableVacuums.find(
        (activeFollowVacuum: any) => vacuumStatusPresentation(activeFollowVacuum, deps.getDeviceStates()).active,
      ) ||
      followableVacuums[0]
  if (!followVacuum) return
  const cameraStateSnapshot = structuredClone(deps.mountOptions.cameraState(true))
  deps.postHostMessage({
    type: 'vacuum-follow-state',
    active: true,
    fitId: 'vacuum:' + followVacuum.id,
  })
  deps.postHostMessage({
    type: 'vacuum-popup-close',
  })
  deps.postHostMessage({
    type: 'vacuum-popup-layout',
    fitId: 'vacuum:' + followVacuum.id,
    follow: true,
  })
  deps.exitFocusMode({
    immediate: true,
  })
  deps.setCameraMotionSnapshot(null)
  deps.mountOptions.endCameraMotion()
  deps.setFollowReturnCamera(cameraStateSnapshot)
  deps.setFollowVacuumId(followVacuum.id)
  deps.setFollowCameraPose(
    structuredClone(
      followVacuum.followCamera ||
        vacuumBirdCamera(
          deps.getOptions().camera || cameraStateSnapshot,
          deps.mountOptions.environmentModelPose(followVacuum.floorId, followVacuum.modelId)?.center ||
            cameraStateSnapshot.target,
        ),
    ),
  )
  deps.mountOptions.setFocusViewport(0)
  deps.mountOptions.beginCameraMotion(deps.getFollowCameraPose().mode)
  followToggleButton.textContent = '退出跟随'
  followToggleButton.setAttribute('aria-pressed', 'true')
  deps.syncFocusHidden()
  deps.syncCameraInteraction()
  deps.syncAvailability()
  deps.wakeSceneBackground()
}

/** 退出跟随：清快照、广播停机并可选恢复机位。 */
export function stopVacuumFollow(deps: VacuumFamilyDeps, followToggleButton: any, shouldRestoreCamera = true) {
  if (!deps.getFollowVacuumId()) return
  const returnCameraSnapshot = deps.getFollowReturnCamera()
  deps.setFollowVacuumId('')
  deps.setFollowReturnCamera(null)
  deps.setFollowCameraPose(null)
  deps.getVacuumFollowCamera()?.reset()
  deps.postHostMessage({
    type: 'vacuum-follow-state',
    active: false,
  })
  followToggleButton.textContent = '跟随漫游'
  followToggleButton.setAttribute('aria-pressed', 'false')
  deps.mountOptions.endCameraMotion()
  shouldRestoreCamera &&
    returnCameraSnapshot &&
    deps.startCameraMotion(
      returnCameraSnapshot,
      false,
      false,
      () => deps.mountOptions.restoreCamera(returnCameraSnapshot),
      'follow-return',
    )
  deps.syncFocusHidden()
  deps.syncCameraInteraction()
  deps.syncAvailability()
}

/** 创建「跟随漫游」按钮并绑定点击切换（不 append，追加时机留在宿主）。 */
export function createVacuumFollowToggleButton(
  deps: VacuumFamilyDeps,
  createStageElement: (elementTagName: any, elementClassName?: string, elementTextContent?: string) => any,
) {
  const followToggleButton = createStageElement('button', '', '跟随漫游')
  followToggleButton.type = 'button'
  followToggleButton.hidden = true
  followToggleButton.title = '以鸟瞰视角跟随扫地机'
  followToggleButton.addEventListener('click', () => toggleVacuumFollow(deps, followToggleButton))
  return followToggleButton
}

/** 每帧跟拍机位推进：优先环境位姿中心，退回实时世界坐标；目标丢失自动退出跟随。 */
export function revealFollowCamera(
  deps: VacuumFamilyDeps,
  followScratch: { center: any; lift: any; target: any; position: number[] },
) {
  if (!deps.getFollowVacuumId()) return
  const worldPosition = deps.getVacuumMotion()?.worldPosition(deps.getFollowVacuumId()),
    followVacuumBinding = (deps.getOptions().devices?.vacuums || []).find(
      (followVacuumMatch: any) => followVacuumMatch.id === deps.getFollowVacuumId(),
    )
  if (!worldPosition || !followVacuumBinding) {
    stopVacuumFollow(deps, deps.getFollowToggleButton())
    return
  }
  const vacuumCenter = deps.mountOptions.environmentModelPose(
    followVacuumBinding.floorId,
    followVacuumBinding.modelId,
  )?.center
  // 有环境位姿时用它，否则退回实时世界坐标；都写进 scratch 向量
  if (vacuumCenter) followScratch.center.set(vacuumCenter[0], vacuumCenter[1], vacuumCenter[2])
  else followScratch.center.copy(worldPosition)
  const add = followScratch.center.add(followScratch.lift),
    followPose = vacuumFollowPose(deps.getFollowCameraPose(), add.toArray(followScratch.position)),
    followTargetVector = followScratch.target.set(
      followPose.position[0],
      followPose.position[1],
      followPose.position[2],
    )
  deps.getVacuumFollowCamera().reveal(deps.mountOptions, followVacuumBinding, add, followTargetVector)
  deps.mountOptions.setFocusViewport(0)
  deps.mountOptions.applyCameraPose(followPose)
}

/** 地图控制器创建：帧回调里回写运动同步与轨迹可用性广播。 */
export function createVacuumMapsController(deps: VacuumFamilyDeps, syncVacuumMotion: (force?: boolean) => void) {
  return createVacuumMaps(
    deps.mountOptions,
    () => {
      deps.mountOptions.requestRender?.()
      deps.wakeBackgroundAnimation()
    },
    (entityId: string, frame: VacuumFrame | null) => {
      syncVacuumMotion(true)
      if (
        deps.getIsEditing() &&
        deps
          .getOptions()
          .devices?.vacuums?.some(
            (vacuumBindingItem: any) =>
              vacuumBindingItem.map?.entityId === entityId && vacuumBindingItem.map.traceOnly === true,
          )
      ) {
        const available = !!frame?.trace,
          configId = deps.getStageHandlersHost()?.lastAppliedConfigId || '',
          traceStatusKey = JSON.stringify([configId, deps.getVacuumHaSession(), available])
        if (deps.getVacuumTraceStatusByEntity().get(entityId) !== traceStatusKey) {
          deps.getVacuumTraceStatusByEntity().set(entityId, traceStatusKey)
          deps.postHostMessage({
            type: 'vacuum-trace-status',
            entityId,
            available,
            configId,
          })
        }
      }
    },
  )
}

/** 运动控制器创建：地图帧源经 `frameFor` 提供。 */
export function createVacuumMotionController(deps: VacuumFamilyDeps, vacuumMaps: any) {
  return createVacuumMotion(deps.mountOptions, deps.wakeSceneBackground, (binding: any) => vacuumMaps.frameFor(binding))
}

/** 石头位置轮询创建：结果落在独立映射，scope / 会话校验失败直接丢弃。 */
export function createRoborockPollerController(deps: VacuumFamilyDeps, syncVacuumMotion: (force?: boolean) => void) {
  return createRoborockPositionPoller((item: any, scope: any, result: any) => {
    if (
      !result ||
      deps.getRoborockPositionScope() !== scope ||
      !deps.getIsControlReady() ||
      !isVacuumTrackingActive(deps) ||
      !Number.isFinite(result.x) ||
      !Number.isFinite(result.y) ||
      scope.haSource !== deps.getTrackedHaSource() ||
      scope.haEpoch !== deps.getTrackedHaEpoch()
    )
      return
    const currentBinding = collectVacuumBindingsView(deps).find((binding: any) => binding.id === item.id)
    if (!currentBinding || !vacuumStatusPresentation(currentBinding, deps.getDeviceStates()).moving) return
    deps.getPolledRoborockPositions().set(item.id, { x: result.x, y: result.y })
    syncVacuumMotion(true)
  })
}

/** 跟拍 / 轮询 / 地图可见性的公共开关判定。 */
function isVacuumTrackingActive(deps: VacuumFamilyDeps) {
  return (
    deps.getStartupProgress() > 0 &&
    deps.getIsStagePresented() &&
    !deps.getIsEditing() &&
    !deps.getIsAwaitingFloorViewAdjust() &&
    !deps.getIsRangeEditorOpen() &&
    deps.getIsPresentedVisible() &&
    !document.hidden &&
    !deps.mountOptions.floorTransitionActive &&
    deps.getCameraMotionSnapshot()?.owner !== 'floor'
  )
}

/** 运动同步：标量签名命中时零分配返回；回充停靠清轮询落点。 */
export function syncVacuumMotionCore(
  deps: VacuumFamilyDeps,
  syncRoborockPolling: (isEnabled: boolean) => void,
  force = false,
) {
  if (deps.getStartupProgress() === 0) return
  const isVacuumSyncEnabled = isVacuumTrackingActive(deps),
    isRoborockPollingEnabled = isVacuumSyncEnabled && deps.getIsControlReady(),
    vacuumSyncSignature = deps.getVacuumSyncSignature()
  // 每帧调用：命中标量快照时零分配返回，避免每次构造签名数组。
  if (
    !force &&
    vacuumSyncSignature &&
    vacuumSyncSignature.options === deps.getOptions() &&
    vacuumSyncSignature.states === deps.getDeviceStates() &&
    vacuumSyncSignature.revision === deps.mountOptions.sceneRevision &&
    vacuumSyncSignature.environmentRevision === deps.mountOptions.environmentRevision &&
    vacuumSyncSignature.modelRoot === deps.mountOptions.modelRoot &&
    vacuumSyncSignature.document === deps.mountOptions.document &&
    vacuumSyncSignature.selectedFloorId === deps.getSelectedFloorId() &&
    vacuumSyncSignature.enabled === isVacuumSyncEnabled &&
    vacuumSyncSignature.controlReady === deps.getIsControlReady() &&
    vacuumSyncSignature.session === deps.getVacuumHaSession()
  )
    return
  deps.setVacuumSyncSignature({
    options: deps.getOptions(),
    states: deps.getDeviceStates(),
    revision: deps.mountOptions.sceneRevision,
    environmentRevision: deps.mountOptions.environmentRevision,
    modelRoot: deps.mountOptions.modelRoot,
    document: deps.mountOptions.document,
    selectedFloorId: deps.getSelectedFloorId(),
    enabled: isVacuumSyncEnabled,
    controlReady: deps.getIsControlReady(),
    session: deps.getVacuumHaSession(),
  })
  syncRoborockPolling(isRoborockPollingEnabled)
  const bindings = vacuumBindingsForMap(deps.getOptions().devices?.vacuums || [], deps.getDeviceStates()).filter(
    deps.isBindingOnSelectedFloor,
  )
  for (const binding of bindings)
    vacuumStatusPresentation(binding, deps.getDeviceStates()).docked &&
      deps.getPolledRoborockPositions().delete(binding.id)
  deps
    .getVacuumMotion()
    ?.sync(
      bindings,
      deps.getDeviceStates(),
      isVacuumSyncEnabled,
      Object.fromEntries(deps.getPolledRoborockPositions()),
      deps.getVacuumHaSession(),
    )
}

/** 石头位置轮询：只对「开了轮询、没有三点标定、正在清扫/回充」的绑定取数。 */
export function syncRoborockPollingCore(deps: VacuumFamilyDeps, isEnabled: boolean) {
  const haSource = typeof deps.getTrackedHaSource() === 'string' ? (deps.getTrackedHaSource() as string) : '',
    trackedHaEpoch = deps.getTrackedHaEpoch(),
    haEpoch = typeof trackedHaEpoch === 'number' && Number.isFinite(trackedHaEpoch) ? trackedHaEpoch : undefined,
    projectId = typeof deps.getStageHandlersHost()?.projectId === 'string' ? deps.getStageHandlersHost().projectId : '',
    componentId =
      typeof deps.getStageHandlersHost()?.componentId === 'string' ? deps.getStageHandlersHost().componentId : ''
  if (!isEnabled || !deps.getIsControlReady() || !haSource || haEpoch === undefined || !projectId || !componentId) {
    // 与上游一致：轮询停摆（scope 清空）时丢掉上一轮落点，避免恢复后短暂显示过期位置。
    if (deps.getRoborockPositionScope()) {
      deps.setRoborockPositionScope(null)
      deps.getPolledRoborockPositions().clear()
    }
    deps.getRoborockPoller()?.sync(null, [])
    return
  }
  // scope 候选 ID：当前楼层且模型可用（对应上游 stage `Qc` 的 `modelAvailable && Le(m)`）；
  // 绑定全集仍传入 `roborockPositionTargets`，以便 `roborockFloorAmbiguous` 能识别跨楼层的同实体绑定。
  const sourceBindings: any[] = collectVacuumBindingsView(deps),
    scopeBindingIds = new Set<string>(
      sourceBindings
        .filter((binding: any) => binding.modelAvailable !== false && deps.isBindingOnSelectedFloor(binding))
        .map((binding: any) => String(binding.id)),
    ),
    bindings = vacuumBindingsForMap(sourceBindings, deps.getDeviceStates())
  const targets = roborockPositionTargets(
    bindings as any,
    deps.getDeviceStates() as any,
    scopeBindingIds,
    (item, mapState) => {
      const capability = vacuumMapCapability(item, mapState)
      return {
        standard: capability.standard,
        ecovacs: capability.ecovacs,
        moving: vacuumStatusPresentation(item, deps.getDeviceStates()).moving,
      }
    },
  )
  const configId = String(deps.getStageHandlersHost()?.lastAppliedConfigId ?? ''),
    selectedFloorId = String(deps.getSelectedFloorId() ?? ''),
    scopeKey = JSON.stringify([
      configId,
      selectedFloorId,
      haSource,
      haEpoch,
      projectId,
      componentId,
      targets.map((target: any) => target.id),
    ])
  if (!deps.getRoborockPositionScope() || deps.getRoborockPositionScope().key !== scopeKey) {
    // scope 变化（换配置/楼层/来源或目标集合变化）时清空旧落点，对应上游 `dr = Object.create(null)`。
    deps.getPolledRoborockPositions().clear()
    deps.setRoborockPositionScope({
      key: scopeKey,
      configId,
      scopeId: deps.nextRoborockPositionScopeId(),
      haSource,
      haEpoch,
      projectId,
      componentId,
    })
  }
  deps.getRoborockPoller()?.sync(deps.getRoborockPositionScope(), targets as any)
}

/** 地图同步：可见性签名命中时零分配返回；随后顺跑一次运动同步。 */
export function syncVacuumMapCore(deps: VacuumFamilyDeps, syncVacuumMotion: (force?: boolean) => void) {
  const isVacuumMapVisible =
      deps.getActiveModule() === 'vacuum' &&
      !deps.getIsAwaitingFloorViewAdjust() &&
      !deps.getIsRangeEditorOpen() &&
      !deps.mountOptions.floorTransitionActive &&
      deps.getCameraMotionSnapshot()?.owner !== 'floor' &&
      deps.getIsPresentedVisible() &&
      !document.hidden,
    isVacuumTrackingEnabled = isVacuumTrackingActive(deps),
    vacuumMapSignature = deps.getVacuumMapSignature()
  // 每帧调用：命中标量快照时零分配返回，避免每次构造签名数组。
  if (
    vacuumMapSignature &&
    vacuumMapSignature.options === deps.getOptions() &&
    vacuumMapSignature.states === deps.getDeviceStates() &&
    vacuumMapSignature.revision === deps.mountOptions.sceneRevision &&
    vacuumMapSignature.environmentRevision === deps.mountOptions.environmentRevision &&
    vacuumMapSignature.modelRoot === deps.mountOptions.modelRoot &&
    vacuumMapSignature.document === deps.mountOptions.document &&
    vacuumMapSignature.selectedFloorId === deps.getSelectedFloorId() &&
    vacuumMapSignature.visible === isVacuumMapVisible &&
    vacuumMapSignature.tracking === isVacuumTrackingEnabled &&
    vacuumMapSignature.session === deps.getVacuumHaSession()
  )
    return
  deps.setVacuumMapSignature({
    options: deps.getOptions(),
    states: deps.getDeviceStates(),
    revision: deps.mountOptions.sceneRevision,
    environmentRevision: deps.mountOptions.environmentRevision,
    modelRoot: deps.mountOptions.modelRoot,
    document: deps.mountOptions.document,
    selectedFloorId: deps.getSelectedFloorId(),
    visible: isVacuumMapVisible,
    tracking: isVacuumTrackingEnabled,
    session: deps.getVacuumHaSession(),
  })
  deps
    .getVacuumMaps()
    ?.sync(
      vacuumBindingsForMap(collectVacuumBindingsView(deps), deps.getDeviceStates()),
      isVacuumMapVisible,
      deps.getSelectedFloorId(),
      deps.getDeviceStates(),
      { tracking: isVacuumTrackingEnabled, session: deps.getVacuumHaSession() },
    )
  syncVacuumMotion()
}

/** 扫地机绑定视图：地图 offset 叠加在模型位姿上。 */
export function collectVacuumBindingsView(deps: VacuumFamilyDeps) {
  return (deps.getOptions().devices?.vacuums || []).map((vacuumSourceEntry: any) => {
    const vacuumModel = deps.stageModelIndex.item(vacuumSourceEntry.floorId, vacuumSourceEntry.modelId, 'robotvacuum'),
      vacuumMapOffset = (!deps.getIsEditing() && deps.getVacuumMotion()?.offset(vacuumSourceEntry.id)) || {
        x: 0,
        y: 0,
      }
    return {
      ...vacuumSourceEntry,
      deviceKind: 'vacuum',
      clickAction: vacuumSourceEntry.clickAction || 'focus-panel',
      x: (Number.isFinite(vacuumSourceEntry.x) ? vacuumSourceEntry.x : (vacuumModel?.x ?? 0)) + vacuumMapOffset.x,
      y: (Number.isFinite(vacuumSourceEntry.y) ? vacuumSourceEntry.y : (vacuumModel?.y ?? 0)) + vacuumMapOffset.y,
      height: Number.isFinite(vacuumSourceEntry.height)
        ? vacuumSourceEntry.height
        : (Number(vacuumModel?.elevation) || 0) + (Number(vacuumModel?.height) || 0.85) + 0.25,
      modelAvailable: !!vacuumModel,
      icon: vacuumSourceEntry.icon || 'mdi:robot-vacuum',
    }
  })
}

/** 扫地机快捷房间绑定视图（快捷按钮尺寸走按钮预设）。 */
export function collectVacuumShortcutsView(deps: VacuumFamilyDeps) {
  const hostIsEditing = deps.getIsEditing()
  return collectVacuumBindingsView(deps)
    .filter(
      (vacuumShortcutEntry: any) =>
        vacuumShortcutEntry.visible !== false &&
        (hostIsEditing || vacuumShortcutEntry.entityId) &&
        (hostIsEditing ||
          (!vacuumStatusPresentation(vacuumShortcutEntry, deps.getDeviceStates()).active &&
            !vacuumStatusPresentation(vacuumShortcutEntry, deps.getDeviceStates()).paused)),
    )
    .flatMap((vacuumShortcutSource: any) =>
      (vacuumShortcutSource.shortcuts || [])
        .filter((vacuumShortcut: any) => hostIsEditing || vacuumShortcut.entityId)
        .map((vacuumShortcutRoom: any) => ({
          ...vacuumShortcutRoom,
          id: 'vacuum-room:' + vacuumShortcutSource.id + ':' + vacuumShortcutRoom.id,
          vacuumId: vacuumShortcutSource.id,
          shortcutId: vacuumShortcutRoom.id,
          floorId: vacuumShortcutSource.floorId,
          height: vacuumShortcutRoom.height ?? 0.08,
          deviceKind: 'vacuum-room',
          modelAvailable: vacuumShortcutSource.modelAvailable,
          icon: vacuumShortcutRoom.icon || 'mdi:broom',
          size: vacuumShortcutRoom.size ?? defaultButtonSize,
          iconSize: vacuumShortcutRoom.iconSize ?? resolveButtonIconSize(defaultButtonSize),
          hitSize: vacuumShortcutRoom.hitSize ?? defaultButtonSize,
        })),
    )
}
