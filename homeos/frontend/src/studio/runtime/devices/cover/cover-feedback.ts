import {
  continueCoverTravel,
  coverTravel,
  motionAge,
  previewCoverTravel,
  travelMillis,
} from '@/studio/runtime/core/reported-motion'
import type { CoverTravelState } from '@/studio/runtime/core/reported-motion'

/**
 * 三次 Hermite 切线缓动（两端切线为 0，等价 smoothstep）。
 * 单独导出便于测试：窗帘、电机、梦幻帘共用同一条曲线。
 */
function coverEaseTangent(progress: number) {
  const clampedProgress = Math.max(0, Math.min(1, Number(progress) || 0))
  return clampedProgress * clampedProgress * (3 - 2 * clampedProgress)
}

export function createCoverFeedback({
  now: now = () => performance.now(),
  smoothingTime: smoothingTime = 180,
  commandPreview: commandPreview = false,
  travelTime: travelTime = 20000,
  storage: storage,
  scope: scope,
  wallNow: wallNow = () => Date.now(),
  /**
   * 瞬态停滞判定窗口（ms）：设备报 opening/closing 时，若位置长时间零推进、又没有在途的乐观动画，
   * 就认定这一轮瞬态是「卡在状态上没回收」而不是真的在走，把它降级为 unknown（界面回落「在线」）。
   * 取 120s：一次完整行程通常不超过 1 分钟，正常开合绝不会被误判；实测卡死一次持续了 37 分钟，
   * 两分钟后回落「在线」对用户来说仍然及时。
   */
  stallTimeout: stallTimeoutMs = 120000,
  /**
   * 拖动上报节流（ms）：窗帘与电机共用。指针移动事件远高于渲染帧率，
   * 每个事件都改 draft 会让卡片/3D 每帧重建；50ms（≈20Hz）足够跟手。
   */
  reportInterval: reportIntervalMs = 50,
}: {
  now?: () => number
  smoothingTime?: number
  commandPreview?: boolean
  travelTime?: number
  storage?: Storage
  scope?: string
  wallNow?: () => number
  stallTimeout?: number
  reportInterval?: number
} = {}) {
  const feedbackByEntityId = new Map()
  let feedbackRevision = 0
  /**
   * 该设备按物理开合方向计算出的行程时长（ms）。
   * 优先级：叶片固定 smoothingTime > 后端 coverTravel 学习值 / 手动配置 > 默认 travelTime。
   * 方向换算：晾衣架 `travelReversed` 把物理方向反转，避免把上升时长套到下降。
   */
  function travelTimeFor(trackedEntry: any, direction = trackedEntry.intent?.direction): number {
    if (trackedEntry.actual.axis === 'blade') return travelTime
    const opening = trackedEntry.actual.travelReversed ? direction < 0 : direction > 0
    return trackedEntry.actual.travelTime ?? travelMillis(trackedEntry.actual.raw, opening, null, travelTime)
  }
  const readLastUpdated = (state: any) => Date.parse(state.raw?.last_updated ?? state.raw?.updatedAt ?? ''),
    storageKeyFor = (entityId: any) => (scope ? 'hb-cover-presentation:v1:' + scope + ':' + entityId : null),
    shouldPersist = (entry: any) =>
      commandPreview && entry.actual.dream && entry.actual.overallFeedbackAvailable === false
  function clearPresentation(clearedEntityId: any) {
    try {
      const storageKey = storageKeyFor(clearedEntityId)
      storageKey && storage?.removeItem(storageKey)
    } catch {
      /* 存储写入是 best-effort：隐私模式 / 配额 / 序列化失败都不应影响本次渲染 */
    }
  }
  function savePresentation(savedEntityId: any, savedEntry: any) {
    if (!shouldPersist(savedEntry) || !savedEntry.estimated || savedEntry.position === null) return
    const activeMotion = savedEntry.motion,
      payload = {
        position: savedEntry.position,
        savedAt: wallNow(),
        motion: activeMotion
          ? {
              to: activeMotion.to,
              duration: Math.max(0, activeMotion.duration - (now() - activeMotion.start)),
            }
          : null,
      }
    try {
      const writeStorageKey = storageKeyFor(savedEntityId)
      writeStorageKey && storage?.setItem(writeStorageKey, JSON.stringify(payload))
    } catch {
      /* 存储写入是 best-effort：隐私模式 / 配额 / 序列化失败都不应影响本次渲染 */
    }
  }
  function restorePresentation(restoredEntityId: any, restoredEntry: any) {
    if (!shouldPersist(restoredEntry)) {
      clearPresentation(restoredEntityId)
      return
    }
    // 梦幻帘拿不到叶片反馈，位置为 null 时清掉历史估算的陈旧位置
    if (restoredEntry.position === null) {
      clearPresentation(restoredEntityId)
      return
    }
    try {
      const readStorageKey = storageKeyFor(restoredEntityId),
        stored = readStorageKey && JSON.parse(storage?.getItem(readStorageKey) || 'null'),
        isValidPosition = (candidatePosition: any) =>
          typeof candidatePosition == 'number' &&
          Number.isFinite(candidatePosition) &&
          candidatePosition >= 0 &&
          candidatePosition <= 100
      if (!stored || !isValidPosition(stored.position) || !Number.isFinite(stored.savedAt)) return
      const elapsedMs = Math.max(0, wallNow() - stored.savedAt),
        storedMotion = stored.motion
      if (
        storedMotion &&
        (!isValidPosition(storedMotion.to) ||
          !Number.isFinite(storedMotion.duration) ||
          storedMotion.duration < 0 ||
          storedMotion.duration > travelTime)
      )
        return
      if (((restoredEntry.position = stored.position), storedMotion)) {
        const progress = storedMotion.duration > 0 ? Math.min(1, elapsedMs / storedMotion.duration) : 1
        restoredEntry.position += (storedMotion.to - restoredEntry.position) * progress
        progress < 1 &&
          (restoredEntry.motion = {
            from: restoredEntry.position,
            to: storedMotion.to,
            start: now(),
            duration: storedMotion.duration - elapsedMs,
          })
      }
      restoredEntry.estimated = true
      restoredEntry.railUnconfirmed = true
    } catch {
      /* 存储写入是 best-effort：隐私模式 / 配额 / 序列化失败都不应影响本次渲染 */
    }
  }
  function trackProgress(trackedEntry: any, nextActual: any) {
    if (!nextActual.moving) {
      trackedEntry.progressAt = null
      trackedEntry.progressPosition = null
      trackedEntry.stalled = false
      return
    }
    // 没有位置轴的设备拿不到推进证据，继续相信设备报的瞬态
    if (nextActual.position === null || nextActual.position === undefined) {
      trackedEntry.progressAt = now()
      trackedEntry.progressPosition = null
      trackedEntry.stalled = false
      return
    }
    // 状态变化不可靠（closing↔opening 反复横跳），只认位置变化
    ;(trackedEntry.progressPosition === null || trackedEntry.progressPosition !== nextActual.position) &&
      ((trackedEntry.progressAt = now()), (trackedEntry.progressPosition = nextActual.position))
  }
  function refreshStall(trackedEntry: any, timeMs: any) {
    // 有在途乐观动画（本地预览）时不算停滞
    const nextStalled = !!(
      trackedEntry.actual?.moving &&
      !trackedEntry.motion &&
      trackedEntry.progressAt !== null &&
      trackedEntry.progressPosition !== null &&
      timeMs - trackedEntry.progressAt > stallTimeoutMs
    )
    if (nextStalled === trackedEntry.stalled) return false
    trackedEntry.stalled = nextStalled
    // 判停时释放 intent，卡片显示"在线"而非"忙碌"
    nextStalled && (trackedEntry.intent = null)
    return true
  }
  function advanceMotion(trackedEntry: any, timeMs: any) {
    if (trackedEntry.probe) continueCoverTravel(trackedEntry as CoverTravelState, timeMs)
    if (!trackedEntry.motion) return false
    const {
        from: fromPosition,
        to: toPosition,
        start: startedAt,
        duration: durationMs = smoothingTime,
      } = trackedEntry.motion,
      linearProgress = Math.max(0, Math.min(1, (timeMs - startedAt) / durationMs)),
      // 切线曲线：起止速度为 0 的三次 Hermite（smoothstep），
      // 窗帘与电机共用，避免线性动画在启动/停止瞬间「顿一下」。
      motionProgress = commandPreview ? coverEaseTangent(linearProgress) : linearProgress
    return (
      (trackedEntry.position = fromPosition + (toPosition - fromPosition) * motionProgress),
      motionProgress === 1 && ((trackedEntry.motion = null), (trackedEntry.probe = null)),
      true
    )
  }
  function retargetMotion(retargetedEntry: any, targetPosition: any) {
    const isResumable = commandPreview && retargetedEntry.actual.axis !== 'blade'
    if (
      targetPosition === null ||
      retargetedEntry.position === null ||
      smoothingTime <= 0 ||
      (!isResumable && !retargetedEntry.actual.moving && retargetedEntry.actual.axis !== 'blade')
    ) {
      retargetedEntry.position = targetPosition
      retargetedEntry.motion = null
      return
    }
    if (retargetedEntry.motion?.to === targetPosition) return
    retargetedEntry.probe = null
    const remainingDistance = Math.abs(targetPosition - retargetedEntry.position),
      retargetDurationMs =
        isResumable && !retargetedEntry.actual.moving && retargetedEntry.intent?.service !== 'stop_cover'
          ? Math.max(smoothingTime, Math.min(1200, (remainingDistance / 100) * travelTimeFor(retargetedEntry)))
          : smoothingTime
    retargetedEntry.motion =
      remainingDistance === 0
        ? null
        : {
            from: retargetedEntry.position,
            to: targetPosition,
            start: now(),
            duration: retargetDurationMs,
          }
  }
  function sync(syncedEntityId: any, nextState: any) {
    feedbackRevision += 1
    let stateEntry = feedbackByEntityId.get(syncedEntityId)
    if (!stateEntry) {
      stateEntry = {
        actual: nextState,
        position: nextState.position,
        motion: null as any,
        probe: null as any,
        intent: null as any,
        token: null as any,
        error: '',
        draft: null as any,
        bladeHold: null as any,
        railUnconfirmed: false,
        estimated: false,
        lastAvailable: nextState.available ? nextState : null,
        lastTimestamp: readLastUpdated(nextState),
        progressAt: null as any,
        progressPosition: null as any,
        stalled: false,
      }
      restorePresentation(syncedEntityId, stateEntry)
      // 首次见到即武装停滞计时，否则沉默设备永远不启动计时
      trackProgress(stateEntry, nextState)
      // 设备可能停在久远的 opening/closing 上（例如 12 小时前就没再更新）：
      // 用状态自带的 updatedAt 回推停滞起点，否则刚打开页面还会先显示 2 分钟「正在关闭」并锁住控件。
      const firstUpdatedAt = readLastUpdated(nextState)
      if (nextState.moving && stateEntry.progressAt !== null && Number.isFinite(firstUpdatedAt)) {
        const stateAgeMs = Math.max(0, wallNow() - firstUpdatedAt)
        stateEntry.progressAt = Math.min(stateEntry.progressAt, now() - stateAgeMs)
      }
      refreshStall(stateEntry, now())
      feedbackByEntityId.set(syncedEntityId, stateEntry)
      return
    }
    const previousState = stateEntry.actual
    if (readLastUpdated(nextState) < stateEntry.lastTimestamp) return
    if (
      (Number.isFinite(readLastUpdated(nextState)) && (stateEntry.lastTimestamp = readLastUpdated(nextState)),
      nextState.dream !== previousState.dream ||
        nextState.overallFeedbackAvailable !== previousState.overallFeedbackAvailable)
    ) {
      feedbackByEntityId.delete(syncedEntityId)
      sync(syncedEntityId, nextState)
      return
    }
    const isPositionChanged = nextState.position !== previousState.position,
      isStateChanged = nextState.state !== previousState.state,
      lastAvailableChanged =
        !stateEntry.lastAvailable ||
        nextState.position !== stateEntry.lastAvailable.position ||
        nextState.state !== stateEntry.lastAvailable.state
    trackProgress(stateEntry, nextState)
    if (((stateEntry.actual = nextState), advanceMotion(stateEntry, now()), !nextState.available)) {
      stateEntry.motion = null
      stateEntry.intent = null
      stateEntry.draft = null
      stateEntry.bladeHold = null
      stateEntry.railUnconfirmed = !!nextState.dream
      savePresentation(syncedEntityId, stateEntry)
      return
    }
    refreshStall(stateEntry, now())
    // 反馈缺失时的外部行程外推：设备只报 opening/closing、不报实时位置（或有位置但没更新方向），
    // 用学习到的完整行程时间补出移动；一旦真实位置上报，下面的分支会立即接管（反馈优先）。
    if (
      commandPreview &&
      nextState.available &&
      nextState.moving &&
      !stateEntry.intent &&
      !stateEntry.motion &&
      !stateEntry.probe &&
      nextState.axis !== 'blade' &&
      nextState.estimateMotion !== false
    ) {
      const estimateDirection = nextState.opening ? 1 : -1,
        travel = travelTimeFor(stateEntry, estimateDirection),
        target = estimateDirection > 0 ? 100 : 0,
        anchor = stateEntry.position ?? (estimateDirection > 0 ? 0 : 100),
        wallAge =
          nextState.positionReported && nextState.position !== null
            ? motionAge(nextState.raw, nextState.position, estimateDirection, travel, wallNow())
            : null
      if (anchor !== null && anchor !== target && !isPositionChanged && !previousState.moving) {
        const startedAt = wallAge !== null ? now() - wallAge : now()
        stateEntry.motion = coverTravel(anchor, target, startedAt, travel)
        stateEntry.estimated = true
      }
    }

    if (
      stateEntry.estimated &&
      !stateEntry.intent &&
      !stateEntry.motion &&
      nextState.position !== null &&
      Math.abs(nextState.position - stateEntry.position) > 0.01
    ) {
      stateEntry.position = nextState.position
      stateEntry.estimated = false
      stateEntry.railUnconfirmed = false
      stateEntry.lastAvailable = nextState
      clearPresentation(syncedEntityId)
      return
    }
    if (((stateEntry.lastAvailable = nextState), stateEntry.bladeHold !== null)) {
      if (nextState.position !== stateEntry.bladeHold) return
      stateEntry.position = nextState.position
      stateEntry.motion = null
      stateEntry.estimated = false
      stateEntry.bladeHold = null
      stateEntry.intent = null
      return
    }
    const intentDirection = stateEntry.intent?.direction
    if (
      (commandPreview &&
      !nextState.dream &&
      nextState.axis !== 'blade' &&
      stateEntry.intent?.target !== null &&
      ((intentDirection > 0 && nextState.opening) || (intentDirection < 0 && nextState.closing)) &&
      nextState.position !== null &&
      stateEntry.position !== null &&
      (nextState.position - stateEntry.position) * intentDirection < 0
        ? (stateEntry.estimated = true)
        : (isPositionChanged ||
            (stateEntry.estimated &&
              nextState.axis === 'blade' &&
              !stateEntry.intent &&
              readLastUpdated(nextState) > readLastUpdated(previousState)) ||
            (isStateChanged && !nextState.moving)) &&
          ((stateEntry.estimated = false), retargetMotion(stateEntry, nextState.position)),
      lastAvailableChanged &&
        nextState.overallFeedbackAvailable !== false &&
        ((stateEntry.railUnconfirmed = false), stateEntry.intent))
    ) {
      const reachedIntentTarget = nextState.position !== null && nextState.position === stateEntry.intent.target
      ;(!nextState.moving &&
        (reachedIntentTarget || stateEntry.intent.service === 'stop_cover' || stateEntry.intent.confirmed)) ||
      (isPositionChanged && !nextState.moving)
        ? (stateEntry.intent = null)
        : nextState.moving && ((stateEntry.intent.confirmed = true), (stateEntry.intent.expires = Infinity))
    }
  }
  function begin(command: any, token: any, { defer: defer = false } = {}) {
    const commandEntry = feedbackByEntityId.get(command.entityId)
    if (!commandEntry) return
    feedbackRevision += 1
    advanceMotion(commandEntry, now())
    commandEntry.error = ''
    commandEntry.token = token
    commandEntry.probe = null
    const draftPosition = commandEntry.draft
    commandEntry.draft = null
    commandEntry.bladeHold = null
    const intentTarget =
        command.service === 'open_cover'
          ? 100
          : command.service === 'close_cover'
            ? 0
            : command.service === 'stop_cover'
              ? null
              : command.data.position,
      commandDirection =
        command.service === 'open_cover'
          ? 1
          : command.service === 'close_cover'
            ? -1
            : intentTarget === null
              ? 0
              : Math.sign(intentTarget - (commandEntry.position ?? commandEntry.actual.position ?? intentTarget))
    commandPreview &&
      command.service === 'set_cover_position' &&
      draftPosition !== null &&
      draftPosition === intentTarget &&
      ((commandEntry.position = draftPosition),
      (commandEntry.motion = null),
      (commandEntry.estimated = true),
      commandEntry.actual.axis === 'blade' && (commandEntry.bladeHold = intentTarget))
    ;(command.service === 'stop_cover' || defer) && ((commandEntry.motion = null), (commandEntry.probe = null))
    commandEntry.intent = {
      service: command.service,
      target: intentTarget,
      direction: commandDirection,
      confirmed: false,
      expires: now() + 15000,
    }
    commandPreview && !defer && intentTarget !== null && startPreview(command.entityId, token)
    commandEntry.actual.dream &&
      ['open_cover', 'close_cover', 'stop_cover'].includes(command.service) &&
      (commandEntry.railUnconfirmed =
        commandEntry.railUnconfirmed || command.service === 'open_cover' || !commandEntry.actual.closedConfirmed)
    savePresentation(command.entityId, commandEntry)
  }
  function startPreview(previewEntityId: any, previewToken: any) {
    const previewEntry = feedbackByEntityId.get(previewEntityId)
    if (
      !commandPreview ||
      !previewEntry?.intent ||
      previewEntry.token !== previewToken ||
      previewEntry.intent.target === null
    )
      return false
    advanceMotion(previewEntry, now())
    const startPosition = previewEntry.position ?? (previewEntry.intent.target === 0 ? 100 : 0),
      previewTargetPosition = previewEntry.intent.target,
      travel = travelTimeFor(previewEntry),
      previewState =
        startPosition === previewTargetPosition
          ? { motion: null, probe: null }
          : previewCoverTravel(
              coverTravel(startPosition, previewTargetPosition, now(), travel),
              !!previewEntry.actual.positionReported &&
                !previewEntry.actual.assumed &&
                previewEntry.actual.overallFeedbackAvailable !== false,
            )
    return (
      (previewEntry.position = startPosition),
      (previewEntry.estimated =
        !!previewEntry.actual.assumed ||
        startPosition !== previewTargetPosition ||
        previewEntry.actual.position !== previewTargetPosition ||
        previewEntry.railUnconfirmed),
      (previewEntry.motion = previewState.motion),
      (previewEntry.probe = previewState.probe),
      savePresentation(previewEntityId, previewEntry),
      (feedbackRevision += 1),
      true
    )
  }
  function fail(failedEntityId: any, failedToken: any, message: any) {
    const failedEntry = feedbackByEntityId.get(failedEntityId)
    return !failedEntry || failedEntry.token !== failedToken
      ? false
      : (advanceMotion(failedEntry, now()),
        (failedEntry.motion = null),
        (failedEntry.probe = null),
        (failedEntry.intent = null),
        (failedEntry.draft = null),
        (failedEntry.bladeHold = null),
        (failedEntry.error = message),
        failedEntry.actual.position !== null &&
          ((failedEntry.position = failedEntry.actual.position), (failedEntry.estimated = false)),
        clearPresentation(failedEntityId),
        (feedbackRevision += 1),
        true)
  }
  function read(readEntityId: any, fallbackState: any) {
    const snapshotEntry = feedbackByEntityId.get(readEntityId)
    if (!snapshotEntry) return fallbackState
    // 停滞降级为 unknown，位置仍按设备最后上报值展示
    const isStalled = !!snapshotEntry.stalled && !snapshotEntry.motion,
      // 方向以设备为准，其次才轮到本地预览动画：
      //   1) 设备自己在报 opening/closing → 直接用它的方向。本地预览为了对齐设备上报位置会做一次
      //      反向微调（开启途中预览跑到 54、设备报 50，回补动画是 54→50 的下降），若按动画方向判，
      //      卡片会在「整体正在开启」上闪一下「整体正在关闭」。
      //   2) 设备已报出终态（open/closed）→ 位置可能还在收尾对齐，但「正在开启/关闭」已经不成立，
      //      标签立刻采信设备终态，只有位置继续动画。
      //   3) 设备沉默（还没回报）→ 才用本地预览动画的方向。
      deviceMoving = !isStalled && (!!snapshotEntry.actual.opening || !!snapshotEntry.actual.closing),
      deviceSettled = !isStalled && (snapshotEntry.actual.state === 'open' || snapshotEntry.actual.state === 'closed'),
      hasMotionEstimate = !!(commandPreview && snapshotEntry.motion),
      motionOpening = hasMotionEstimate ? snapshotEntry.motion.to > snapshotEntry.motion.from : false,
      // 设备已报终态时以设备为准，但刚下发的指令还没被设备确认时例外（否则点了关闭瞬间仍显示已开启）
      useMotionDirection = hasMotionEstimate && !deviceMoving && (!deviceSettled || !!snapshotEntry.intent),
      opening = isStalled ? false : deviceMoving ? !!snapshotEntry.actual.opening : useMotionDirection && motionOpening,
      closing = isStalled ? false : deviceMoving ? !!snapshotEntry.actual.closing : useMotionDirection && !motionOpening
    return {
      ...snapshotEntry.actual,
      position: (commandPreview ? snapshotEntry.draft : null) ?? snapshotEntry.position,
      estimated: snapshotEntry.estimated,
      dragging: !!(commandPreview && snapshotEntry.draft !== null),
      state: isStalled ? 'unknown' : opening ? 'opening' : closing ? 'closing' : snapshotEntry.actual.state,
      opening: opening,
      closing: closing,
      moving: opening || closing,
      stalled: isStalled,
      on:
        snapshotEntry.actual.available &&
        (shouldPersist(snapshotEntry) && snapshotEntry.estimated
          ? snapshotEntry.position > 0
          : snapshotEntry.actual.on),
      closedConfirmed: !!(
        snapshotEntry.actual.closedConfirmed &&
        !snapshotEntry.railUnconfirmed &&
        !snapshotEntry.motion &&
        !snapshotEntry.estimated
      ),
      awaitingArrival: snapshotEntry.railUnconfirmed,
      targetPosition: snapshotEntry.draft ?? snapshotEntry.intent?.target ?? null,
      pendingService: snapshotEntry.intent?.service || '',
      preview: !!snapshotEntry.intent,
      error: snapshotEntry.error,
    }
  }
  function tick(nowMs = now()) {
    let hasChanged = false
    for (const tickEntry of feedbackByEntityId.values()) {
      refreshStall(tickEntry, nowMs) && (hasChanged = true)
      tickEntry.intent?.expires <= nowMs &&
        ((tickEntry.intent = null),
        (hasChanged = true),
        tickEntry.actual.axis === 'blade' &&
          ((tickEntry.motion = null),
          (tickEntry.position = tickEntry.actual.position),
          (tickEntry.estimated = false),
          (tickEntry.bladeHold = null)))
      hasChanged = advanceMotion(tickEntry, nowMs) || hasChanged
    }
    return hasChanged && ((feedbackRevision += 1), true)
  }
  function nextDelay(currentTimeMs = now()) {
    let delayMs = Infinity
    for (const delayEntry of feedbackByEntityId.values()) {
      // 主动排唤醒：设备沉默时停滞计时到点后弹窗回落"在线"
      const stallDelay =
        delayEntry.actual?.moving &&
        !delayEntry.stalled &&
        delayEntry.progressAt !== null &&
        delayEntry.progressPosition !== null
          ? Math.max(0, delayEntry.progressAt + stallTimeoutMs - currentTimeMs)
          : Infinity
      delayMs = Math.min(
        delayMs,
        delayEntry.motion ? 0 : Infinity,
        delayEntry.intent ? Math.max(0, delayEntry.intent.expires - currentTimeMs) : Infinity,
        stallDelay,
      )
    }
    return delayMs
  }
  function retain(entityIds: any) {
    const retainedEntityIdSet = new Set(entityIds)
    for (const staleEntityId of feedbackByEntityId.keys())
      retainedEntityIdSet.has(staleEntityId) || feedbackByEntityId.delete(staleEntityId)
  }
  function preview(draftEntityId: any, position: any) {
    const draftEntry = feedbackByEntityId.get(draftEntityId)
    draftEntry &&
      ((draftEntry.draft = Number.isFinite(position) ? Math.max(0, Math.min(100, position)) : null),
      (feedbackRevision += 1))
  }
  /**
   * 拖动上报：与 `preview` 同一语义，但按 `reportInterval` 节流。
   * 清空（null）永远立即生效，否则松手后最后一帧会被节流吞掉，轨道停在半路。
   */
  function report(draftEntityId: string, position: number | null, timeMs = now()) {
    const draftEntry = feedbackByEntityId.get(draftEntityId)
    if (!draftEntry) return false
    const nextPosition = position !== null && Number.isFinite(position) ? Math.max(0, Math.min(100, position)) : null
    if (
      nextPosition !== null &&
      draftEntry.lastReportAt !== undefined &&
      timeMs - draftEntry.lastReportAt < reportIntervalMs
    )
      return false
    return ((draftEntry.lastReportAt = timeMs), (draftEntry.draft = nextPosition), (feedbackRevision += 1), true)
  }
  /** 卡片首帧查询：没有缓存时回退到调用方给的初始状态，行为等同于 read。 */
  function probe<T>(probeEntityId: string, fallbackState: T): T {
    return feedbackByEntityId.has(probeEntityId) ? read(probeEntityId, fallbackState) : fallbackState
  }
  return {
    sync: sync,
    begin: begin,
    startPreview: startPreview,
    fail: fail,
    read: read,
    tick: tick,
    nextDelay: nextDelay,
    retain: retain,
    preview: preview,
    report: report,
    probe: probe,
    get revision() {
      return feedbackRevision
    },
    clear: () => {
      feedbackByEntityId.clear()
      feedbackRevision += 1
    },
  }
}

export {
  continueCoverTravel,
  coverRailClosedAt,
  coverTravel,
  echoUntil,
  motionAge,
  previewCoverTravel,
  travelMillis,
} from '@/studio/runtime/core/reported-motion'
