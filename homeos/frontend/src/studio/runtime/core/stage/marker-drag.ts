/** 标记拖拽 / 屏幕点投影：指针 → 楼层平面坐标换算与拖拽位移回写。从 `mountStage()` 闭包切出，依赖袋 `StageMarkerDragDeps`（每次调用现取，等价闭包读值；本族切片只读不写宿主状态，拖拽可变状态仍在 `ctx.activePointerDrag`）。 */

import { clampScreenPercent, isFixedPositionAlarm } from './preview-markers'

/** 依赖袋（宿主 `mountStage` 作用域）：`element` / `three` / 拾取暂存对象都是挂载期不变量，直接持有引用。 */
export interface StageMarkerDragDeps {
  mountOptions: any
  element: any
  three: any
  scratchPointerNdc: any
  scratchRaycaster: any
  screenPointToFixedPercent: (pointerEvent: { clientX: number; clientY: number }) => { x: number; y: number } | null
  findBindingById: (bindingId: any) => any
  getDrag: () => any
  setDrag: (drag: any) => void
  getActiveModule: () => string
  renderMarkerPositions: (isForced?: boolean) => void
  syncCameraInteraction: () => void
}

/** 屏幕点 → 楼层平面归一化坐标（拖拽起点 / 位移共用）。 */
export function screenPointToFloorCore(deps: StageMarkerDragDeps, floorPointerEvent: any, floorMarkerItem: any) {
  const worldPoint = deps.mountOptions.worldPoint(floorMarkerItem.floorId, 0, 0, floorMarkerItem.height)
  if (!worldPoint) return null
  const floorCanvasRect = deps.element.getBoundingClientRect(),
    pointerNdc = deps.scratchPointerNdc.set(
      ((floorPointerEvent.clientX - floorCanvasRect.left) / floorCanvasRect.width) * 2 - 1,
      1 - ((floorPointerEvent.clientY - floorCanvasRect.top) / floorCanvasRect.height) * 2,
    )
  deps.mountOptions.presentationRay
    ? deps.mountOptions.presentationRay(floorMarkerItem.floorId, pointerNdc, deps.scratchRaycaster)
    : deps.scratchRaycaster.setFromCamera(pointerNdc, deps.mountOptions.camera)
  const intersectPlane = deps.scratchRaycaster.ray.intersectPlane(
    new deps.three.Plane(new deps.three.Vector3(0, 1, 0), -worldPoint.y),
    new deps.three.Vector3(),
  )
  if (!intersectPlane) return null
  const sub = deps.mountOptions.worldPoint(floorMarkerItem.floorId, 1, 0, floorMarkerItem.height).sub(worldPoint),
    markerOffset = deps.mountOptions.worldPoint(floorMarkerItem.floorId, 0, 1, floorMarkerItem.height).sub(worldPoint),
    planeOffset = intersectPlane.sub(worldPoint)
  return {
    x: Math.round((planeOffset.dot(sub) / sub.lengthSq()) * 100) / 100,
    y: Math.round((planeOffset.dot(markerOffset) / markerOffset.lengthSq()) * 100) / 100,
  }
}

/** 拖拽位移：固定位置告警走屏幕百分比，其余走楼层平面投影；灯光模块实时回写绑定。 */
export function moveMarkerDragCore(deps: StageMarkerDragDeps, dragMovePointerEvent: any) {
  const activePointerDrag = deps.getDrag()
  if (
    !activePointerDrag ||
    activePointerDrag.pointerId !== dragMovePointerEvent.pointerId ||
    (Math.hypot(
      dragMovePointerEvent.clientX - activePointerDrag.clientX,
      dragMovePointerEvent.clientY - activePointerDrag.clientY,
    ) < 4 &&
      !activePointerDrag.moved)
  )
    return
  const dragMarkerBinding = deps.findBindingById(activePointerDrag.id)
  if (isFixedPositionAlarm(dragMarkerBinding)) {
    const fixedPercentPoint = deps.screenPointToFixedPercent(dragMovePointerEvent)
    fixedPercentPoint &&
      ((activePointerDrag.moved = true),
      (activePointerDrag.point = {
        x: Math.round(clampScreenPercent(fixedPercentPoint.x + activePointerDrag.offset.x) * 100) / 100,
        y: Math.round(clampScreenPercent(fixedPercentPoint.y + activePointerDrag.offset.y) * 100) / 100,
      }),
      deps.renderMarkerPositions(true))
    return
  }
  const dragCurrentFloorPoint = screenPointToFloorCore(
    deps,
    dragMovePointerEvent,
    deps.findBindingById(activePointerDrag.id),
  )
  dragCurrentFloorPoint &&
    ((activePointerDrag.moved = true),
    (activePointerDrag.point = {
      x: Math.round((dragCurrentFloorPoint.x + activePointerDrag.offset.x) * 100) / 100,
      y: Math.round((dragCurrentFloorPoint.y + activePointerDrag.offset.y) * 100) / 100,
    }),
    deps.getActiveModule() === 'light' &&
      Object.assign(deps.findBindingById(activePointerDrag.id), activePointerDrag.point),
    deps.renderMarkerPositions(true))
}

/** 取消拖拽：灯光模块回滚原始位置，收尾同步相机交互与标记位置。 */
export function cancelMarkerDragCore(deps: StageMarkerDragDeps) {
  const activePointerDrag = deps.getDrag()
  activePointerDrag &&
    deps.getActiveModule() === 'light' &&
    Object.assign(deps.findBindingById(activePointerDrag.id), activePointerDrag.original)
  deps.setDrag(null)
  deps.syncCameraInteraction()
  deps.renderMarkerPositions(true)
}
