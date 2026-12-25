/** 窗扇「模型」列表：给开窗器 / 窗磁的选择器提供可选窗扇。 */

import { normalizeModelRemark } from '@/studio/shared/model-remarks'

import { entries, isCustomWindow, type WindowLeaf, type WindowRecord } from './layout'
import { isArcWall, wallArcFrame, wallArcMetrics } from '@/studio/shared/scene/arc'
import { paneBounds, panelSpan, trackLane } from './arc'

export const windowFrameId = (windowId: unknown): string => 'window:' + encodeURIComponent(String(windowId)) + ':@frame'

/** 窗扇的模型身份：两段都做 URL 转义，和后端 `window_model_id` 完全一致。 */
export const windowModelId = (windowId: unknown, sashId: unknown): string =>
  'window:' + encodeURIComponent(String(windowId)) + ':' + encodeURIComponent(String(sashId))

/** 一条窗侧绑定（开窗器 / 安防窗磁共用的最小形状）。 */
type WindowBindingRecord = {
  floorId?: string
  modelId?: string
  /** 开窗器侧的主实体。 */
  entityId?: string
  /** 安防窗磁侧的检测实体。 */
  doorEntityId?: string
}

/** 一份配置里可能出现窗侧绑定的两个位置。 */
type WindowBindingProperties =
  | {
      environment?: { windowOpeners?: ReadonlyArray<WindowBindingRecord> }
      security?: { windows?: ReadonlyArray<WindowBindingRecord> }
    }
  | null
  | undefined

/** 同一条窗模型可接受的身份集合（整组 id + 旧扇 id）。 */
export function windowModelIdSet(
  windowModel:
    | {
        modelId?: string
        id?: string
        legacyModels?: ReadonlyArray<{ modelId?: string; id?: string }>
      }
    | null
    | undefined,
): Set<string> {
  const ids = new Set<string>()
  const groupId = String(windowModel?.modelId || windowModel?.id || '')
  groupId && ids.add(groupId)
  for (const legacyModel of windowModel?.legacyModels || []) {
    const legacyId = String(legacyModel?.modelId || legacyModel?.id || '')
    legacyId && ids.add(legacyId)
  }
  return ids
}

/** 该设备种类**对面**那侧的绑定列表：开窗器看安防窗磁，窗磁看开窗器。 */
function oppositeSideBindings(
  properties: WindowBindingProperties,
  deviceKind: string,
): ReadonlyArray<WindowBindingRecord> {
  return deviceKind === 'window-opener'
    ? properties?.security?.windows || []
    : properties?.environment?.windowOpeners || []
}

/** 一条绑定是否「已经占了这扇窗」：本层 + 同一身份 + 那一侧确实绑了实体。 */
function bindingOccupiesWindow(
  binding: WindowBindingRecord,
  floorId: string,
  modelIdSet: Set<string>,
  /** 对面那侧绑的是哪个字段：开窗器用 `entityId`，安防窗磁用 `doorEntityId`。传「当前侧」时这里要反过来取 —— 当前是开窗器，对面就是窗磁。 */
  oppositeIsOpener: boolean,
): boolean {
  const boundEntity = oppositeIsOpener ? binding.entityId : binding.doorEntityId
  return binding.floorId === floorId && !!boundEntity && modelIdSet.has(String(binding.modelId || ''))
}

/** 这条窗扇模型在**另一侧**已经配了什么（`windowBindingHint`）。同一扇窗可能在**安防**里配了窗磁、又在**环境**里配了开窗器；选择器必须提示「对面配过了」，否则用户会在这里再选一次，得到两条抢同一扇窗的配置。 */
export function windowBindingHint(
  windowModel: Parameters<typeof windowModelIdSet>[0] | null,
  floorId: string,
  deviceKind: string,
  properties: WindowBindingProperties,
): string {
  if (!windowModel || !['window-opener', 'window'].includes(deviceKind)) return ''
  const isOpenerKind = deviceKind === 'window-opener',
    modelIdSet = windowModelIdSet(windowModel)
  // 对面那侧是不是开窗器：当前是窗磁时对面才是开窗器。
  const oppositeIsOpener = !isOpenerKind
  const hasOppositeSideBinding = oppositeSideBindings(properties, deviceKind).some((binding) =>
    bindingOccupiesWindow(binding, floorId, modelIdSet, oppositeIsOpener),
  )
  if (!hasOppositeSideBinding) return ''
  return isOpenerKind ? '已配安防窗户传感器' : '已配开窗器'
}

/** 列出一层楼里所有可绑定的窗扇。 */
export function windowModels(floor: any, options: { includeLegacy?: boolean; includeFrames?: boolean } = {}): any[] {
  const flattenModels = (models: any[]) =>
    options.includeLegacy ? models.flatMap((model) => [model, ...(model.legacyModels || [])]) : models
  if (!floor?.scene)
    return flattenModels(
      (floor?.windowSashes || [])
        .filter((sash: any) => options.includeFrames || sash.kind !== 'frame')
        .map((sash: any) => ({ ...sash, modelId: sash.modelId || sash.id })),
    )

  const scene = floor.scene
  const pixelsPerMeter = scene.calibration?.pixelsPerMeter || 100
  return (scene.windows || []).flatMap((window: WindowRecord, windowIndex: number) => {
    const wall = scene.walls?.find((candidate: any) => candidate.id === window.wallId)
    if (!wall) return []
    if (!isCustomWindow(window)) {
      if (!options.includeFrames || !isArcWall(wall)) return []
      const metrics = wallArcMetrics(wall),
        halfT = Math.min(0.5, (window.width * pixelsPerMeter) / 2 / metrics.length),
        { point } = wallArcFrame(metrics, Math.max(halfT, Math.min(1 - halfT, window.t ?? 0.5))),
        frameId = windowFrameId(window.id)
      return [
        {
          id: frameId,
          modelId: frameId,
          windowId: window.id,
          kind: 'frame',
          name: normalizeModelRemark(window.remark) || '窗户 ' + (windowIndex + 1),
          x: point.x,
          y: point.y,
          height: (window.sill || 0) + window.height / 2,
        },
      ]
    }
    const deltaX = wall.end.x - wall.start.x
    const deltaY = wall.end.y - wall.start.y
    const wallLength = Math.hypot(deltaX, deltaY)
    if (!wallLength) return []
    const arcMetrics = isArcWall(wall) ? wallArcMetrics(wall) : null
    const wallDirection = window.windowDesign?.wallDirection ?? 1
    return flattenModels(
      entries(window)
        .filter((entry) => !entry.node.children)
        .flatMap((entry, entryIndex) => {
          const node = entry.node
          if ((node as WindowLeaf).kind === 'fixed') return []
          const buildModel = (sashId: string, positionRatio: number, suffix: string, remark: unknown) => {
            // 窗格中心到整窗中心的偏移（厘米），再沿墙方向投影出平面坐标。
            const offset = (entry.x + entry.width * positionRatio - window.width / 2) * pixelsPerMeter * wallDirection
            const baseName = normalizeModelRemark(window.remark) || '窗户 ' + (windowIndex + 1)
            let arcPoint: { x: number; y: number } | undefined
            let arcHeight: number | undefined
            if (arcMetrics) {
              const { w, cx, cy } = paneBounds(entry, window.width, window.height),
                panelIndex =
                  (node as WindowLeaf).kind === 'sliding' ? ((node as WindowLeaf).panelIds?.indexOf(sashId) ?? -1) : -1,
                span = panelSpan(w, (node as any).count),
                along = panelIndex < 0 ? cx : cx - w / 2 + span / 2 + panelIndex * (span - 0.025),
                lane = panelIndex < 0 ? 0 : trackLane(panelIndex, (node as any).count)
              arcHeight = (window.sill || 0) + cy
              const halfT = Math.min(0.5, (window.width * pixelsPerMeter) / 2 / arcMetrics.length),
                t = Math.max(halfT, Math.min(1 - halfT, window.t ?? 0.5)),
                frame = wallArcFrame(arcMetrics, t + (along * wallDirection * pixelsPerMeter) / arcMetrics.length),
                radial = lane * wallDirection * pixelsPerMeter
              arcPoint = {
                x: frame.point.x + radial * frame.normal.x,
                y: frame.point.y + radial * frame.normal.y,
              }
            }
            return {
              id: windowModelId(window.id, sashId),
              modelId: windowModelId(window.id, sashId),
              windowId: window.id,
              sashId,
              name: baseName + ' · 窗格 ' + (entryIndex + 1) + suffix,
              remark: normalizeModelRemark(remark),
              kind: (node as WindowLeaf).kind,
              x: arcPoint?.x ?? wall.start.x + deltaX * (window.t ?? 0) + (offset * deltaX) / wallLength,
              y: arcPoint?.y ?? wall.start.y + deltaY * (window.t ?? 0) + (offset * deltaY) / wallLength,
              height: arcHeight ?? (window.sill || 0) + window.height - entry.y - entry.height / 2,
            }
          }
          const leaf = node as WindowLeaf,
            groupModel: {
              legacyModels?: Array<ReturnType<typeof buildModel>>
            } & ReturnType<typeof buildModel> = buildModel(
              leaf.id,
              0.5,
              leaf.kind === 'sliding' ? ' 推拉窗组' : '',
              (window.windowDesign?.sashRemarks || {})[leaf.id],
            )
          if (leaf.kind === 'sliding' && Array.isArray(leaf.panelIds) && leaf.panelIds.length > 1)
            groupModel.legacyModels = leaf.panelIds.map((panelId: string, panelIndex: number) =>
              buildModel(
                panelId,
                (panelIndex + 0.5) / leaf.panelIds.length,
                ' 第 ' + (panelIndex + 1) + ' 扇',
                (window.windowDesign?.sashRemarks || {})[panelId],
              ),
            )
          return [groupModel]
        }),
    )
  })
}
