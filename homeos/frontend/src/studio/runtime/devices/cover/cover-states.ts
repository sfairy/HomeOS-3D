import { attributesOf, haNumber } from '../device/device-primitives'
import { airerVisualPosition, normalizeAirerDirection } from './airer-bridge'
import { dreamBladesAllowed } from '@/studio/runtime/devices/cover/dream-blades'

/** HA 窗帘能力位。 */
const COVER_FEATURE_OPEN = 1,
  COVER_FEATURE_CLOSE = 2,
  COVER_FEATURE_SET_POSITION = 4,
  COVER_FEATURE_STOP = 8,
  COVER_FEATURE_SET_TILT_POSITION = 128,
  /** 240 = 16+32+64+128：HA 里全部 tilt（开合角度）相关能力位的并集。 */
  COVER_TILT_FEATURE_MASK = 240
/**
 * 取窗帘能力位；设备**从不**上报 `supported_features` 时，按它已经报出来的状态推断。
 */
function coverFeaturesOrInferred(attributes: any) {
  const reportedFeatures = haNumber(attributes?.supported_features)
  if (reportedFeatures !== null)
    return Number.isSafeInteger(reportedFeatures) && reportedFeatures >= 0 ? reportedFeatures : 0
  let inferredFeatures = COVER_FEATURE_OPEN | COVER_FEATURE_CLOSE | COVER_FEATURE_STOP
  if (haNumber(attributes?.current_position) !== null) inferredFeatures |= COVER_FEATURE_SET_POSITION
  if (haNumber(attributes?.current_tilt_position) !== null) inferredFeatures |= COVER_FEATURE_SET_TILT_POSITION
  return inferredFeatures
}
/** 是否有叶片反馈证据：上报了 current_tilt_position，或置起了任意一个 tilt 能力位。 */
function coverReportsTilt(attributes: any, features: number) {
  return haNumber(attributes?.current_tilt_position) !== null || !!(features & COVER_TILT_FEATURE_MASK)
}
const stateLabelByState = {
  open: '已打开',
  closed: '已关闭',
  opening: '正在打开',
  closing: '正在关闭',
}
export function coverStateLabel(stateKey: any, options: { airer?: boolean } = {}) {
  if (options.airer) {
    // 晾衣架的 HA 坐标系：100 = 升到最高（收起），0 = 落到最低（放下）。
    const airerLabelByState = {
      open: '已收起',
      closed: '已放下',
      opening: '正在上升',
      closing: '正在下降',
    }
    return Object.hasOwn(airerLabelByState, stateKey)
      ? (airerLabelByState as any)[stateKey]
      : Object.hasOwn(stateLabelByState, stateKey)
        ? (stateLabelByState as any)[stateKey]
        : '设备不可用'
  }
  return Object.hasOwn(stateLabelByState, stateKey) ? (stateLabelByState as any)[stateKey] : '设备不可用'
}
/** 晾衣架状态：positionReversed + liftReversed 交换 opening/capabilities。 */
export function airerState(coverStatus: any, binding: any = {}) {
  const direction = normalizeAirerDirection(binding)
  const source = coverStatus?.airerAdapted
    ? {
        position: coverStatus.devicePosition,
        opening: coverStatus.deviceOpening,
        closing: coverStatus.deviceClosing,
        openSupported: coverStatus.deviceOpenSupported,
        closeSupported: coverStatus.deviceCloseSupported,
        memory: coverStatus.deviceMemory,
      }
    : coverStatus
  const visualPosition = airerVisualPosition(source.position, binding)
  const opening = direction.liftReversed ? source.closing : source.opening
  const closing = direction.liftReversed ? source.opening : source.closing
  return {
    ...coverStatus,
    airerAdapted: true,
    devicePosition: source.position,
    deviceOpening: source.opening,
    deviceClosing: source.closing,
    deviceOpenSupported: source.openSupported,
    deviceCloseSupported: source.closeSupported,
    deviceMemory: source.memory,
    // 记忆位置也要按晾衣架的方向换算，否则「上次停在 80」会在反向配置的晾衣架上反着走。
    memory: source.memory
      ? {
          ...source.memory,
          position: airerVisualPosition(source.memory.position, binding),
          target: airerVisualPosition(source.memory.target, binding),
          ...((source.memory as any).probeEnd !== undefined
            ? { probeEnd: airerVisualPosition((source.memory as any).probeEnd, binding) }
            : {}),
        }
      : null,
    // 升降反向时，学习到的「上升/下降」行程时长与视觉方向相反，供反馈层换算。
    travelReversed: !!(binding.positionReversed === true) !== !!(binding.liftReversed === true),
    position: visualPosition,
    visualPosition,
    opening,
    closing,
    moving: !!(opening || closing),
    openSupported: direction.liftReversed ? source.closeSupported : source.openSupported,
    closeSupported: direction.liftReversed ? source.openSupported : source.closeSupported,
  }
}
export function coverIconIsOn(component: any, coverFeedback: any) {
  if (!coverFeedback?.available) return false
  const isAirer = !!(component?.airer || component?.coverKind === 'airer')
  // 晾衣架 unknown 时图标不亮
  if (isAirer && coverFeedback.state === 'unknown') return false
  const adapted = isAirer ? airerState(coverFeedback, component) : coverFeedback
  // 设备没报位置时退回「记忆位置」：刚打开页面、HA 还没回 current_position 的那几秒，
  // 图标不能因为「位置未知」就直接熄灭。
  const knownPosition = adapted.position ?? adapted.rememberedPosition ?? adapted.memory?.position ?? null
  const isCoverOn = isAirer
    ? adapted.closing || (knownPosition !== null && knownPosition !== undefined ? knownPosition < 100 : false)
    : coverFeedback.on
  return !!(component?.iconStateReversed === true ? !isCoverOn : isCoverOn)
}
function coverMemorySample(
  deviceState: any,
  binding: any,
  key: string,
  reportedPos: number | null,
  { now: nowMs = Date.now() } = {},
) {
  if (reportedPos !== null) return null
  const memory = deviceState.coverMemory
  if (!memory || typeof memory != 'object') return null
  const isAirer = !!(binding.airer || binding.coverKind === 'airer'),
    isDream = binding.coverKind === 'dream',
    sampleKey =
      key === 'tilt'
        ? 'tilt'
        : key === 'legacy-tilt'
          ? 'legacy-tilt'
          : isAirer
            ? 'airer:' + +(binding.positionReversed === true) + ':' + +(binding.liftReversed === true)
            : key === 'dream'
              ? 'dream'
              : 'rail'
  let sample = key === 'dream' ? null : memory[key === 'tilt' ? 'tilt' : 'position']
  // 梦幻帘的「整体位置」与「叶片角度」是两套机构：反馈形态和记忆形态对不上就不用。
  if (
    isDream &&
    sample &&
    ((key === 'rail' && sample.nativeTilt !== true) || (key === 'legacy-tilt' && sample.nativeTilt === true))
  )
    sample = null
  // 普通帘：后端记录了「已合拢」的时刻且比快照新，直接按 0 处理（合拢是确定的终态）。
  if (!isDream && key === 'rail' && Number.isFinite(memory.closedAt) && (!sample || memory.closedAt > sample.at))
    sample = { position: 0, at: memory.closedAt }
  const estimate = memory.estimates?.[sampleKey],
    latest = estimate && (!sample || estimate.at >= sample.at) ? estimate : sample
  if (
    !latest ||
    typeof latest.position != 'number' ||
    !Number.isFinite(latest.position) ||
    latest.position < 0 ||
    latest.position > 100 ||
    !Number.isFinite(latest.at) ||
    // 允许 5s 的时钟偏差；更超前的记忆一定是脏数据。
    latest.at > nowMs + 5000 ||
    latest.at < 0
  )
    return null
  const updatedAt = Date.parse(deviceState.updatedAt || deviceState.last_updated || '')
  if (
    !isDream &&
    key === 'rail' &&
    deviceState.state === 'closed' &&
    (!Number.isFinite(updatedAt) || updatedAt >= latest.at)
  )
    return null
  const target =
      typeof latest.target == 'number' && Number.isFinite(latest.target) && latest.target >= 0 && latest.target <= 100
        ? latest.target
        : null,
    durationMs =
      Number.isFinite(latest.duration) && latest.duration >= 0 && latest.duration <= 600000 ? latest.duration : 0,
    delayMs = Number.isFinite(latest.delay) && latest.delay >= 0 && latest.delay <= 2400 ? latest.delay : 0,
    elapsedMs = Math.max(0, nowMs - latest.at),
    movedElapsedMs = Math.max(0, elapsedMs - delayMs),
    progress = durationMs > 0 ? Math.min(1, movedElapsedMs / durationMs) : 1
  return {
    position: target === null ? latest.position : latest.position + (target - latest.position) * progress,
    target: target,
    sampledAt: nowMs,
    // 剩余行程 / 剩余延迟：给渲染层决定「还要不要继续补间」。
    duration: Math.max(0, durationMs - movedElapsedMs),
    delay: Math.max(0, delayMs - elapsedMs),
    at: latest.at,
    key: JSON.stringify([sampleKey, latest.at, latest.position, target, durationMs, delayMs]),
  }
}

export function coverState(
  entityId: any,
  stateChange: any,
  options: {
    coverKind?: string
    /** 开窗器：支持行程估算，且不支持 tilt。 */
    windowOpener?: boolean
    /** 估算行程秒数（默认 20s）。 */
    travelSeconds?: number
    /** 关掉行程估算（如实回放设备上报值）。 */
    estimateMotion?: boolean
  } = {},
) {
  const rawState = stateChange?.newState || stateChange || {},
    stateAttributes = attributesOf(rawState),
    normalizedState = String(rawState.state || '')
      .trim()
      .toLowerCase(),
    currentPosition = haNumber(stateAttributes.current_position),
    currentTiltPosition = haNumber(stateAttributes.current_tilt_position),
    isDreamCover = options.coverKind === 'dream',
    supportedFeatures = coverFeaturesOrInferred(stateAttributes),
    hasTiltFeedback = coverReportsTilt(stateAttributes, supportedFeatures),
    // 设备自报的「已完全合拢」布尔位（HA 语义：current_position === 0 时为 true）。
    reportedClosed = stateAttributes.is_closed === true,
    // 实测（乐屋/dream 帘 + 小米网关一路，supported_features=15，无 tilt 能力位）两端终态的实体属性：
    //   全关：state="closed"  is_closed=true   current_position=0
    //   全开：state="open"    is_closed=false  current_position=100
    //   （另有 device_class="curtain"、friendly_name、supported_features=15，与开合无关）
    // 注意 is_closed 只有 true / false 两个取值，没有 "open" 这种文案：开=is_closed:false，
    // 所以「全开」只能由 state="open" 表态，「全关」则 state="closed" 与 is_closed=true 都算。
    // is_closed=true 与 state="opening" 同时出现属于自相矛盾，以「正在开启」为准。
    settledClosedByDevice = normalizedState !== 'opening' && (normalizedState === 'closed' || reportedClosed),
    settledOpenByDevice = normalizedState === 'open',
    // 瞬态（opening / closing）先原样采信：实体确实在走行程时必须如实显示「整体正在开启 / 整体正在关闭」，
    // 右上角图标也据此播开合动画，不能一律吞成「在线」。
    // 但这台电机既会在真正运行时连续上报瞬态（实测约 2–4s 一次），也会把瞬态压在 closing/opening 上
    // 数十分钟不回收（实测一次卡了 37 分钟），单看某一帧快照无法区分。区分靠时间：交给反馈层看门狗
    // （cover-feedback.ts 的 stalled）——位置长时间零推进且没有在途动画时，把这一轮瞬态降级为 unknown，
    // 卡片回落「在线」，图标停动画。
    isTransientState = normalizedState === 'opening' || normalizedState === 'closing',
    // 梦幻帘由「整体轨道 + 叶片」两套机构组成，整体反馈往往不可信：拿到独立叶片反馈
    // （current_tilt_position 或 tilt 能力位）才敢相信；拿不到时至少要有终态证据或瞬态证据。
    hasOverallFeedback =
      !isDreamCover || hasTiltFeedback || settledClosedByDevice || settledOpenByDevice || isTransientState,
    normalizedRailState = settledClosedByDevice ? 'closed' : settledOpenByDevice ? 'open' : normalizedState,
    effectiveState = hasOverallFeedback ? normalizedRailState : 'unknown',
    // 可信时位置取设备上报值；全关位缺位置时按 0 兜底（statePositionHint 同口径）。
    // 瞬态缺位置不猜端点：电机没报行程就别摆位，交给乐观预览。
    effectivePosition = hasOverallFeedback
      ? settledClosedByDevice
        ? 0
        : currentPosition === null
          ? normalizedState === 'closed'
            ? 0
            : null
          : Math.max(0, Math.min(100, currentPosition))
      : null,
    // 梦幻帘没有独立叶片通道时，`current_position` 是整体轨道位置，不能冒充叶片角度；
    // 否则界面会把「整体开合 50%」显示成「叶片角度 50%」。
    computedTiltPosition = hasTiltFeedback ? currentTiltPosition : isDreamCover ? null : currentPosition,
    isKnownRailState = Object.hasOwn(stateLabelByState, normalizedState),
    isBoundCover = /^cover\.[a-z0-9_]+$/.test(entityId) && rawState.available !== false,
    // 晾衣架需具备 open/close/stop（features & 0xb），且
    // available!==false 或 availabilityReason==='unknown'（状态 unknown 亦可交互）
    isAirerDevice = !!(options as any).airer || options.coverKind === 'airer',
    // 开窗器：HA 里同样是 cover 域，但只有「开 / 关 / 停 + 目标位置」四件套，
    // 且状态常常停在 unknown —— 放行条件比窗帘宽一档（能力位用 0xf 而不是 0xb）。
    isWindowOpener = options.windowOpener === true || options.coverKind === 'window',
    isAvailable = isAirerDevice
      ? /^cover\.[a-z0-9_]+$/.test(entityId) &&
        normalizedState !== 'unavailable' &&
        !!(supportedFeatures! & 0xb) &&
        (rawState.available !== false ||
          rawState.availabilityReason === 'unknown' ||
          (rawState as any).availability_reason === 'unknown')
      : isWindowOpener
        ? /^cover\.[a-z0-9_]+$/.test(entityId) &&
          normalizedState !== 'unavailable' &&
          !!(supportedFeatures! & 0xf) &&
          (rawState.available !== false ||
            rawState.availabilityReason === 'unknown' ||
            (rawState as any).availability_reason === 'unknown')
        : isBoundCover && isKnownRailState
  const coverStatus = {
    entityId: entityId,
    raw: rawState,
    available: isAvailable,
    dream: isDreamCover,
    assumed: stateAttributes.assumed_state === true,
    hasTiltFeedback: hasTiltFeedback,
    overallFeedbackAvailable: hasOverallFeedback,
    // 开窗器附带行程参数，渲染层据此做「开门 20s」那类补间。
    ...(isWindowOpener
      ? {
          windowOpener: true,
          travelTime: ((options.travelSeconds || 20) as number) * 1000,
          estimateMotion: options.estimateMotion !== false,
        }
      : {}),
    // 展示名只印名字：`cover.xxx` 这类实体 ID 对用户没有语义。
    name: String(stateAttributes.friendly_name || '窗帘'),
    state: effectiveState,
    position: effectivePosition,
    positionKnown: effectivePosition !== null,
    positionReported: hasOverallFeedback && currentPosition !== null,
    // 位置缺失时的兜底姿态（0 / 100 / null）：设备只报 opened / closed 而没报 current_position 时，
    // 仍能让 3D 窗帘动画摆到对应那一端，而不是一律当作全关。
    // 同样只认「可信的整体反馈」：梦幻帘拿不到叶片反馈时整体状态整个不可信，连摆位也不猜，
    // 轨道只跟随用户的乐观预览，避免把已关闭的帘摆成开启。
    statePositionHint:
      isAvailable && hasOverallFeedback
        ? normalizedRailState === 'open'
          ? 100
          : normalizedRailState === 'closed'
            ? 0
            : null
        : null,
    features: supportedFeatures,
    closedConfirmed:
      isAvailable &&
      !(stateAttributes.assumed_state === true) &&
      effectiveState === 'closed' &&
      effectivePosition === 0,
    tiltPosition: computedTiltPosition === null ? null : Math.max(0, Math.min(100, computedTiltPosition)),
    tiltPositionKnown: computedTiltPosition !== null,
    opening: isAvailable && effectiveState === 'opening',
    closing: isAvailable && effectiveState === 'closing',
    moving: isAvailable && ['opening', 'closing'].includes(effectiveState),
    on:
      isAvailable &&
      (effectiveState === 'opening' ||
        (effectivePosition !== null ? effectivePosition > 0 : effectiveState === 'open')),
    openSupported: !!(supportedFeatures! & COVER_FEATURE_OPEN) || (isAirerDevice && !isKnownRailState && isAvailable),
    closeSupported: !!(supportedFeatures! & COVER_FEATURE_CLOSE) || (isAirerDevice && !isKnownRailState && isAvailable),
    positionSupported:
      !!(supportedFeatures! & COVER_FEATURE_SET_POSITION) || (isAirerDevice && !isKnownRailState && isAvailable),
    stopSupported: !!(supportedFeatures! & COVER_FEATURE_STOP) || (isAirerDevice && !isKnownRailState && isAvailable),
    tiltSupported: !!(supportedFeatures! & COVER_FEATURE_SET_TILT_POSITION),
    tiltOpenSupported: !!(supportedFeatures! & 16),
    tiltCloseSupported: !!(supportedFeatures! & 32),
    tiltStopSupported: !!(supportedFeatures! & 64),
    // 叶片可调能力：声明了 set_tilt_position 位即可 —— 设备不报能力位时，该位由
    // coverFeaturesOrInferred 从 current_tilt_position 推断出来。
    bladeSupported:
      !!(supportedFeatures! & COVER_FEATURE_SET_TILT_POSITION) ||
      (!hasTiltFeedback && !!(supportedFeatures! & COVER_FEATURE_SET_POSITION)),
  }
  // 设备没报位置时才需要记忆值；估算被关掉的开窗器连 estimates 都不认。
  const memorySource =
    isWindowOpener && options.estimateMotion === false
      ? { ...rawState, coverMemory: { ...(rawState as any).coverMemory, estimates: {} } }
      : rawState
  ;(coverStatus as any).memory = coverMemorySample(
    memorySource,
    options,
    isDreamCover && !hasTiltFeedback ? 'dream' : 'rail',
    hasOverallFeedback ? effectivePosition : null,
  )
  ;(coverStatus as any).tiltMemory = coverMemorySample(
    rawState,
    options,
    hasTiltFeedback ? 'tilt' : 'legacy-tilt',
    computedTiltPosition,
  )
  return isAirerDevice ? airerState(coverStatus as any, options) : coverStatus
}
export function coverCanAdjustBlades(coverStatus: any, estimatedStatus = coverStatus, motorReversed = false) {
  if (
    !coverStatus.available ||
    !(coverStatus.bladeSupported || coverStatus.tiltOpenSupported || coverStatus.tiltCloseSupported)
  )
    return false
  // 普通窗帘的滑杆就是整体开合位置，有位置能力即可调。
  if (!coverStatus.dream) return true
  // 梦幻帘没有原生叶片通道（无 tilt 能力位、也无 current_tilt_position）时，
  // 这台设备只有整体轨道轴，不存在可调的叶片；不能再用位置通道冒充叶片。
  if (!coverStatus.tiltSupported && !coverStatus.tiltOpenSupported && !coverStatus.tiltCloseSupported) return false
  // 运动过程中（含轨道在途 / 乐观预览）一律不许调叶片，否则界面会先「到位」放行滑杆，
  // 而后端此刻仍认为轨道在运行，下发就被拒。必须等 HA 真的报停稳。
  if (estimatedStatus?.moving || estimatedStatus?.opening || estimatedStatus?.closing) return false
  // 与后端 `validate_cover_command` 同一套联锁：必须等设备自报停稳在「整体完全关闭」
  // 端点（反向电机为 state=open + current_position=100）才允许翻转叶片。
  return dreamBladesAllowed(
    { ...((coverStatus.raw || {}) as any), available: coverStatus.available },
    !!coverStatus.hasTiltFeedback,
    motorReversed,
  )
}
export function coverControl(coverDevice: any, serviceName: any, targetPosition: any) {
  const deviceLabel = coverDevice.windowOpener ? '开窗器' : '窗帘'
  if (!coverDevice.available) throw new Error(deviceLabel + '当前不可用。')
  // 开窗器没有叶片机构：任何 tilt 类指令一律拒绝（否则 HA 会回 400，用户只看到一句看不懂的报错）。
  if (coverDevice.windowOpener && String(serviceName).includes('_tilt')) throw new Error('开窗器不支持此操作。')
  const capabilityKey = (
    {
      open_cover: 'openSupported',
      close_cover: 'closeSupported',
      stop_cover: 'stopSupported',
      set_cover_position: 'positionSupported',
      set_cover_tilt_position: 'tiltSupported',
      open_cover_tilt: 'tiltOpenSupported',
      close_cover_tilt: 'tiltCloseSupported',
      stop_cover_tilt: 'tiltStopSupported',
    } as any
  )[serviceName]
  // 晾衣架状态未知时 supported_features 可能尚未回报：仍允许 open/close/stop
  const allowAirerUnknown =
    coverDevice.state === 'unknown' &&
    ['open_cover', 'close_cover', 'stop_cover', 'set_cover_position'].includes(serviceName)
  if (!capabilityKey || (!coverDevice[capabilityKey] && !allowAirerUnknown))
    throw new Error('设备不支持此' + deviceLabel + '操作。')
  // 梦幻帘只有真正的叶片服务（翻转）才需要「整体停稳且完全关闭」的联锁；
  // `set_cover_position` 始终控制整体轨道，不再当作叶片通道拦截。
  if (
    coverDevice.dream &&
    ['set_cover_tilt_position', 'open_cover_tilt', 'close_cover_tilt'].includes(serviceName) &&
    !coverCanAdjustBlades(coverDevice, coverDevice, coverDevice.motorReversed === true)
  )
    throw new Error('只有确认整体完全关闭且停止后，才能调整叶片。')
  let serviceData: Record<string, any> = {}
  if (serviceName === 'set_cover_position' || serviceName === 'set_cover_tilt_position') {
    const parsedPosition = haNumber(targetPosition)
    if (!Number.isInteger(parsedPosition) || parsedPosition! < 0 || parsedPosition! > 100)
      throw new Error('目标位置必须是 0–100 之间的整数。')
    serviceData =
      serviceName === 'set_cover_tilt_position'
        ? {
            tilt_position: parsedPosition,
          }
        : {
            position: parsedPosition,
          }
  }
  return {
    entityId: coverDevice.entityId,
    domain: 'cover',
    service: serviceName,
    data: serviceData,
    // 标记设备形态：后端 `_environment_device_flags` 靠它区分「开窗器 / 开门器 / 窗帘」，
    // 少了它一律按窗帘集合查绑定，于是「此窗帘未配置到当前 3D 交互控件」。
    ...(coverDevice.windowOpener
      ? { deviceKind: 'window-opener' }
      : coverDevice.doorOpener
        ? { deviceKind: 'door-opener' }
        : {}),
  }
}

export {
  coverRailClosedAt,
  coverTravel,
  continueCoverTravel,
  echoUntil,
  motionAge,
  previewCoverTravel,
  travelMillis,
} from '@/studio/runtime/core/reported-motion'
