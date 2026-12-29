/** 车辆「在家 / 离家」的驶离与倒回动画（`car-presence.js`）。为什么单独成控制器：它必须与其余动画共用同一条节流通道（`setRenderObjects` → 反射 / 阴影重算），并且要在**编辑态**下直接落位、不补间：编辑器里拖家具时车在动会让人以为拖错了对象。 */

import { carPresenceMappingError, carPresenceReading } from './vehicle'
import { mountDeviceGroundShadow } from '../../core/stage/device-ground-shadow'

/** 驶离（在家 → 离家）的基础时长。 */
const CAR_PRESENCE_AWAY_MS = 1350

/** 归来（离家 → 在家）的基础时长。比驶离长一档，视觉上更「稳」。 */
const CAR_PRESENCE_HOME_MS = 1600

/** 车模位移长度上限（米）。 */
const CAR_PRESENCE_MAX_DISTANCE_M = 6

/** 车模位移长度下限（米）。 */
const CAR_PRESENCE_MIN_DISTANCE_M = 1.2

/** 位移 = 车长 × 该系数（留出一点余量，避免车头刚好顶到墙）。 */
const CAR_PRESENCE_DISTANCE_RATIO = 1.1

/** 车型缺省车长（米）：没有注册表信息时的兜底。 */
const DEFAULT_VEHICLE_LENGTH_M = 4.8

/** 哪些模型类型算「车」。与 `supportsCarOpenings` 同源，但电瓶车也支持驶离。 */
const CAR_PRESENCE_MODEL_TYPES: readonly string[] = Object.freeze(['smallcar', 'suv', 'scooter'])

/** 平滑缓动 `t²(3−2t)`：两端速度为 0，起步与收尾都不突兀。 */
function carPresenceEase(t: number): number {
  const clamped = Math.min(1, Math.max(0, t))
  return clamped * clamped * (3 - 2 * clamped)
}

/** 驶离/归来的时长（毫秒），随位移比例开方缩放。 */
function carPresenceDuration(fromProgress: number, targetProgress: number): number {
  const baseMs = targetProgress === 1 ? CAR_PRESENCE_AWAY_MS : CAR_PRESENCE_HOME_MS
  return baseMs * Math.sqrt(Math.abs(targetProgress - fromProgress))
}

/** 车模驶离的位移（米）。 */
function carPresenceDistance(vehicleLength?: number | null): number {
  const length =
    Number.isFinite(vehicleLength) && (vehicleLength as number) > 0
      ? (vehicleLength as number)
      : DEFAULT_VEHICLE_LENGTH_M
  return Math.min(
    CAR_PRESENCE_MAX_DISTANCE_M,
    Math.max(CAR_PRESENCE_MIN_DISTANCE_M, length * CAR_PRESENCE_DISTANCE_RATIO),
  )
}

/** 一条绑定（车辆配置）在舞台侧的输入。 */
type CarPresenceBinding = {
  id?: string
  floorId?: string
  modelId?: string
  presenceEntityId?: string
  presenceStates?: { home?: string[]; away?: string[] }
}

type CarPresenceMotion = { from: number; target: number; start: number; duration: number }

/** 一台车模的位姿记录（同一辆车可能有多个副本：主场景 + 保留根）。 */
type CarPresencePose = {
  /** 本位（停在家时）的位置。首次出现时从模型当前位置抄下来。 */
  rest: any
  /** 上一帧应用过的位置：与模型当前位置不一致时说明有人外部挪过它，要重抄本位。 */
  applied: any
  /** 位移方向（单位向量，模型局部 +Z 经朝向旋转）。 */
  forward: any
  /** 该副本当前是否在动。 */
  moving: boolean
  /** 首次记录的模型可见性：绑定移除 / 切层清理时还原。 */
  visible: boolean
  hadShadowFlag?: boolean
  shadowFlag?: boolean
  contactShadowDisabled?: boolean
  removeShadow?: (() => void) | null
}

type CarPresenceModelState = CarPresencePose & {
  key: string
  floorId?: string
  resident: boolean
}

type CarPresenceEntry = {
  key: string
  floorId?: string
  /** 配置签名：绑定变化就重建补间状态，避免沿用旧目标。 */
  signature: string
  home: boolean | null
  progress: number
  motion: CarPresenceMotion | null
  distance: number
  width: number
  depth: number
  regionLighting: boolean
}

type CarPresenceOptions = {
  requestFrame?: () => void
  setRenderObjects?: (renderObjects: unknown[]) => void
  THREE?: any
  api?: any
  /** 车模宽 / 深（米）：柔光下动态地面阴影用。 */
  vehicleSize?: (binding: CarPresenceBinding) => { width?: number; depth?: number } | null | undefined
  /** 车长（米）。上游从摆放物品的 depth 取，这里让调用方注入。 */
  vehicleLength?: (binding: CarPresenceBinding) => number | null | undefined
  /** 接触阴影需要重烘焙（车影修复：移动中/离场后不能保留旧影子）。 */
  onShadowChange?: () => void
  now?: () => number
}

export function createCarPresence({
  requestFrame: requestFrame = () => {},
  setRenderObjects: setRenderObjects = () => {},
  THREE: threeNamespace = null,
  vehicleSize: vehicleSizeOf = () => null,
  vehicleLength: vehicleLengthOf = () => null,
  onShadowChange: onShadowChange = () => {},
  now: now = () => performance.now(),
}: CarPresenceOptions = {}) {
  let entries = new Map<string, CarPresenceEntry>(),
    /** 模型 → (key, floorId)。同时存在同一辆车的多个副本。 */
    modelIndex = new Map<any, { key: string; floorId?: string; resident: boolean }>(),
    /** 模型 → 位姿状态。跨条目重建保留本位（上游 `m`），条目被删 / 模型离场时据此复原。 */
    modelStates = new Map<any, CarPresenceModelState>(),
    indexedRoots: any[] = [],
    indexedRevision: any,
    movingModels: any[] = [],
    lastSceneId: any,
    lastHaSource: any,
    presentationRevision = 0,
    isDisposed = false

  const modelKey = (floorId: unknown, modelId: unknown) => String(floorId ?? '') + '/' + String(modelId ?? '')

  /** 重建「模型 → (floorId, modelId)」索引。根集合或版本变了才重建。 */
  function reindexModels(rootList: any[], revision: any) {
    if (
      revision === indexedRevision &&
      rootList.length === indexedRoots.length &&
      rootList.every((candidate, index) => candidate === indexedRoots[index])
    )
      return
    indexedRoots = rootList
    indexedRevision = revision
    modelIndex = new Map()
    rootList.forEach((root, rootIndex) => {
      root?.traverse?.((sceneObject: any) => {
        const { environmentModelType, environmentFloorId, environmentModelId } = sceneObject.userData || {}
        // 只认车模：其它环境模型带同样字段，误收会把地板/墙当车开走。
        if (!environmentModelId || !CAR_PRESENCE_MODEL_TYPES.includes(environmentModelType)) return
        modelIndex.set(sceneObject, {
          key: modelKey(environmentFloorId, environmentModelId),
          floorId: environmentFloorId,
          resident: rootIndex === 0,
        })
      })
    })
  }

  /** 该 (floorId, modelId) 对应的模型是否在给定根之下（决定要不要为它补间）。 */
  function isUnderRoot(bindingKey: string, root: any): boolean {
    if (!root) return false
    for (const [model, record] of modelIndex)
      if (record.key === bindingKey)
        for (let ancestor = model; ancestor; ancestor = ancestor.parent) if (ancestor === root) return true
    return false
  }

  /** 取（必要时创建）某台车模的位姿记录；跨条目重建保留本位。 */
  function modelStateOf(
    model: any,
    record: { key: string; floorId?: string; resident: boolean },
  ): CarPresenceModelState {
    let state = modelStates.get(model)
    if (!state) {
      state = {
        rest: model.position.clone(),
        applied: model.position.clone(),
        forward: model.position.clone(),
        moving: false,
        visible: model.visible,
        removeShadow: null,
        key: record.key,
        floorId: record.floorId,
        resident: record.resident,
      }
      modelStates.set(model, state)
    } else {
      state.key = record.key
      state.floorId = record.floorId
      state.resident = record.resident
    }
    return state
  }

  /** 应用一台车的位姿：本位 + 朝向 × (位移 × progress)，到位后隐藏；`entry` 为空时复原到本位。 */
  function applyPose(entry: CarPresenceEntry | null, model: any, state: CarPresenceModelState): boolean {
    // 有人从外部挪过模型（拖拽 / 换楼层）→ 重抄本位，否则车会「飞回去」。
    model.position.equals(state.applied) || state.rest.copy(model.position)
    const amount = entry?.progress || 0,
      isMoving = !!entry?.motion,
      visible = state.visible && amount < 1,
      targetPosition = state.rest.clone()
    if (entry && entry.distance > 0 && amount > 0) {
      state.forward.set(0, 0, 1).applyQuaternion(model.quaternion)
      targetPosition.addScaledVector(state.forward, entry.distance * amount)
    }
    // 移动中与已驶离都要把接触阴影标记为禁用，否则车影会拖在车后 / 留在原车位；复原时还原原值。
    const shouldDisableShadow = isMoving || !visible
    let shadowFlagChanged = false
    if (shouldDisableShadow !== state.contactShadowDisabled && model.userData) {
      if (shouldDisableShadow) {
        state.hadShadowFlag = Object.hasOwn(model.userData, 'disableContactShadow')
        state.shadowFlag = model.userData.disableContactShadow
        model.userData.disableContactShadow = true
      } else if (state.hadShadowFlag) model.userData.disableContactShadow = state.shadowFlag
      else delete model.userData.disableContactShadow
      state.contactShadowDisabled = shouldDisableShadow
      shadowFlagChanged = true
    }
    let movingFlagChanged = false
    if (model.userData && !!model.userData.vehiclePresenceMoving !== isMoving) {
      if (isMoving) model.userData.vehiclePresenceMoving = true
      else delete model.userData.vehiclePresenceMoving
      movingFlagChanged = true
    }
    // 柔光（区域光照）下移动中的车需要自带动态地面阴影；停稳 / 离场 / 复原后销毁并交还接触阴影。
    const useDynamicShadow =
      isMoving && visible && !!entry?.regionLighting && state.resident && !!threeNamespace && !!model.parent
    if (useDynamicShadow !== !!state.removeShadow) {
      state.removeShadow?.()
      state.removeShadow = useDynamicShadow
        ? mountDeviceGroundShadow(threeNamespace, model, entry?.width || 1.8, entry?.depth || 4.8)
        : null
      onShadowChange()
    }
    shadowFlagChanged && onShadowChange()
    if (model.visible === visible && model.position.equals(targetPosition) && state.moving === isMoving)
      return shadowFlagChanged || movingFlagChanged
    return (
      model.position.copy(targetPosition),
      (model.visible = visible),
      model.updateMatrix(),
      state.applied.copy(model.position),
      (state.moving = isMoving),
      true
    )
  }

  /** 逐模型落地一次，返回是否有变化（有变化才请求重画）。条目被删 / 模型不再索引时先复原。 */
  function applyAll(): boolean {
    let hasChanged = false
    for (const [model, state] of [...modelStates]) {
      const record = modelIndex.get(model)
      if (!record) {
        applyPose(null, model, state) && (hasChanged = true)
        modelStates.delete(model)
        continue
      }
      const entry = entries.get(record.key)
      if (entry) modelStateOf(model, record)
      else {
        state.key = record.key
        state.floorId = record.floorId
        state.resident = record.resident
      }
      if (applyPose(entry || null, model, state)) hasChanged = true
    }
    for (const [model, record] of modelIndex) {
      if (modelStates.has(model)) continue
      const entry = entries.get(record.key)
      if (!entry) continue
      const state = modelStateOf(model, record)
      applyPose(entry, model, state) && (hasChanged = true)
    }
    syncRenderObjects()
    hasChanged && requestFrame()
    return hasChanged
  }

  /** 把「正在动的车」同步给宿主的动态渲染名单（反射 / 阴影据此决定重算）。 */
  function syncRenderObjects() {
    const nextMovingModels: any[] = []
    for (const model of modelStates.keys()) {
      const record = modelIndex.get(model)
      if (!record) continue
      entries.get(record.key)?.motion && nextMovingModels.push(model)
    }
    nextMovingModels.length === movingModels.length &&
    nextMovingModels.every((candidate, index) => candidate === movingModels[index])
      ? undefined
      : ((movingModels = nextMovingModels), setRenderObjects(nextMovingModels))
  }

  return {
    /** 表现版本号：宿主的反射 / 阴影缓存用它判断「要不要重画」。 */
    get presentationRevision() {
      return presentationRevision
    },

    /** 该绑定是否已经「停在家」（未驶离）。 */
    parked(binding: CarPresenceBinding): boolean {
      const entry = entries.get(modelKey(binding.floorId, binding.modelId))
      return !entry || (entry.home !== false && entry.progress === 0)
    },

    sync({
      root: rootModel,
      retainedRoots: retainedModelRoots = [],
      revision: sceneRevision,
      sceneId: currentSceneId,
      haSource: currentHaSource = '',
      bindings: presenceBindings = [],
      states: entityStates = {},
      editing: isEditing = false,
      regionLighting = false,
      canAnimate: canAnimateBinding = () => true,
      time: timestamp = now(),
    }: {
      root?: any
      retainedRoots?: any[]
      revision?: any
      sceneId?: any
      haSource?: string
      bindings?: readonly CarPresenceBinding[]
      states?: Record<string, any>
      editing?: boolean
      regionLighting?: boolean
      canAnimate?: (binding: CarPresenceBinding) => boolean
      time?: number
    }): boolean {
      if (isDisposed) return false
      // 既没有在动的车、也没有任何绑定配了在家/离家 → 完全不用管（热路径）。
      if (!entries.size && !presenceBindings.some((binding) => binding.presenceEntityId)) return false
      reindexModels([rootModel, ...retainedModelRoots].filter(Boolean), sceneRevision)

      // 换场景 / 换 HA 来源时不沿用旧补间：目标可能整批变了。
      const sameSource = lastSceneId === currentSceneId && lastHaSource === currentHaSource,
        previousEntries = sameSource ? entries : new Map<string, CarPresenceEntry>()
      lastSceneId = currentSceneId
      lastHaSource = currentHaSource
      const nextEntries = new Map<string, CarPresenceEntry>()
      let hasChanged = false

      for (const binding of presenceBindings) {
        if (!binding.presenceEntityId || carPresenceMappingError(binding)) continue
        const bindingKey = modelKey(binding.floorId, binding.modelId),
          signature = JSON.stringify([
            binding.id,
            binding.presenceEntityId,
            binding.presenceStates?.home || [],
            binding.presenceStates?.away || [],
          ]),
          previousEntry = previousEntries.get(bindingKey),
          previousParked = !previousEntry || (previousEntry.home !== false && previousEntry.progress === 0),
          reading = carPresenceReading(binding, entityStates, currentHaSource),
          targetProgress = reading.home === false ? 1 : 0,
          reusableEntry: CarPresenceEntry =
            previousEntry?.signature === signature
              ? previousEntry
              : {
                  key: bindingKey,
                  floorId: binding.floorId,
                  signature,
                  home: reading.home,
                  progress: 0,
                  motion: null,
                  distance: 0,
                  width: 1.8,
                  depth: 4.8,
                  regionLighting: false,
                }
        // 读数匹配上才更新 home；`null`（未匹配）保留上次的判定，避免瞬时抖动把车开走。注意：`reusableEntry` 可能是 `previousEntry` 本身，所以**先存旧值再写**，否则下面的「home 变化了没」永远比对成未变化，补间一步都不会起。
        const previousHome = reusableEntry.home
        reading.home !== null && (reusableEntry.home = reading.home)
        reusableEntry.regionLighting = regionLighting === true
        if (!reusableEntry.distance || reusableEntry.regionLighting || reusableEntry.motion) {
          const vehicleSize = vehicleSizeOf(binding)
          reusableEntry.width = vehicleSize?.width || 1.8
          reusableEntry.depth = vehicleSize?.depth || vehicleLengthOf(binding) || 4.8
          reusableEntry.distance = carPresenceDistance(reusableEntry.depth)
        }
        if (isEditing || !canAnimateBinding(binding)) {
          // 编辑态 / 不允许动画：直接落位，不补间。
          reusableEntry.progress = isEditing ? 0 : targetProgress
          reusableEntry.motion = null
        } else if (
          reading.home !== null &&
          previousHome !== reading.home &&
          reusableEntry.progress !== targetProgress &&
          isUnderRoot(bindingKey, rootModel)
        ) {
          reusableEntry.motion = {
            from: reusableEntry.progress,
            target: targetProgress,
            start: timestamp,
            duration: carPresenceDuration(reusableEntry.progress, targetProgress),
          }
        } else if (!reusableEntry.motion || reusableEntry.motion.target !== targetProgress) {
          reusableEntry.progress = targetProgress
          reusableEntry.motion = null
        }
        nextEntries.set(bindingKey, reusableEntry)
        hasChanged ||= previousParked !== (reusableEntry.home !== false && reusableEntry.progress === 0)
      }
      // 绑定被删掉的条目：如果它原本不在家，也算一次可见变化（车要留在原位）。
      for (const [previousKey, previousEntry] of previousEntries)
        !nextEntries.has(previousKey) &&
          !(previousEntry.home !== false && previousEntry.progress === 0) &&
          (hasChanged = true)

      entries = nextEntries
      hasChanged && presentationRevision++
      applyAll()
      entries.size || ((modelIndex = new Map()), (indexedRoots = []))
      return hasChanged
    },

    /** 推进补间。返回「这一步是否有车刚刚落位」。 */
    tick(timestamp: number = now()): boolean {
      let hasSettled = false,
        hasMotion = false
      for (const entry of entries.values()) {
        const motion = entry.motion
        if (!motion) continue
        const rawProgress = Math.min(1, Math.max(0, (timestamp - motion.start) / motion.duration))
        entry.progress = motion.from + (motion.target - motion.from) * carPresenceEase(rawProgress)
        rawProgress === 1 && ((entry.progress = motion.target), (entry.motion = null), (hasSettled = true))
        hasMotion = true
      }
      hasSettled && presentationRevision++
      hasMotion && applyAll()
      return hasSettled
    },

    /** 下一帧的延时：有车在动 → 下一帧；全部静止 → `Infinity`（休眠，不空转）。 */
    nextDelay(): number {
      for (const entry of entries.values()) if (entry.motion) return 0
      return Infinity
    },

    dispose() {
      if (isDisposed) return
      isDisposed = true
      for (const state of modelStates.values()) state.removeShadow?.()
      entries.clear()
      modelStates.clear()
      modelIndex.clear()
      indexedRoots = []
      movingModels = []
      setRenderObjects([])
    },
  }
}
