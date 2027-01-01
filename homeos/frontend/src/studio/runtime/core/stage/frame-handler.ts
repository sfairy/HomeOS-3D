import { vacuumStatusPresentation } from '../../devices/vacuum/vacuum'
import { type StageHandlersHost } from './host'

export function createRunFrame(host: StageHandlersHost) {
  const speakerTickers = Object.values<{
      tick: (nowMs: number) => unknown
      nextDelay: (nowMs?: number) => number
    }>(host.speakerStatusByModelType),
    waterHeaterTickers = Object.values(host.waterHeaterStatusByModelType) as any[],
    genericTickers = Object.values(host.entries) as any[]
  let vacuumActiveCache: {
      options: any
      vacuumList: any
      deviceStates: any
      active: boolean
    } | null = null,
    trackedVacuumCache: {
      options: any
      vacuumList: any
      selectedFloorId: any
      trackingRevision: any
      tracked: boolean
    } | null = null,
    lastStageFrameChecks = -1,
    lastStageFrameChecksWriteAt = -Infinity
  function resolveAnyVacuumActive(vacuumList: any) {
    const options = host.options,
      deviceStates = host.deviceStates
    if (
      vacuumActiveCache &&
      vacuumActiveCache.options === options &&
      vacuumActiveCache.vacuumList === vacuumList &&
      vacuumActiveCache.deviceStates === deviceStates
    )
      return vacuumActiveCache.active
    let isActive = false
    if (vacuumList)
      for (let vacuumIndex = 0; vacuumIndex < vacuumList.length; vacuumIndex++) {
        if (vacuumStatusPresentation(vacuumList[vacuumIndex], deviceStates).active) {
          isActive = true
          break
        }
      }
    vacuumActiveCache = { options, vacuumList, deviceStates, active: isActive }
    return isActive
  }
  function resolveAnyTrackedVacuumOnFloor(vacuumList: any) {
    const options = host.options,
      selectedFloorId = host.selectedFloorId,
      trackingRevision = host.vacuumMotion?.trackingRevision
    if (
      trackedVacuumCache &&
      trackedVacuumCache.options === options &&
      trackedVacuumCache.vacuumList === vacuumList &&
      trackedVacuumCache.selectedFloorId === selectedFloorId &&
      trackedVacuumCache.trackingRevision === trackingRevision
    )
      return trackedVacuumCache.tracked
    let isTracked = false
    if (vacuumList)
      for (let vacuumIndex = 0; vacuumIndex < vacuumList.length; vacuumIndex++) {
        const trackedVacuumItem = vacuumList[vacuumIndex]
        if (host.matchesSelectedFloor(trackedVacuumItem) && host.vacuumMotion.hasTracking(trackedVacuumItem.id)) {
          isTracked = true
          break
        }
      }
    trackedVacuumCache = { options, vacuumList, selectedFloorId, trackingRevision, tracked: isTracked }
    return isTracked
  }
  return function runFrame(frameTimestamp: any) {
    if (host.isControlBusy || document.hidden || host.isCameraMoving || host.startupProgress === 0) return Infinity
    // 分类过渡采样：没有采样会话时返回 null，`stage()` 会直接忽略。
    const categoryFrameStartedAt = host.categoryDiagnostics?.startFrame?.() ?? null
    host.syncPresenceScene()
    const floorTransitionRunning =
      host.mountOptions.floorTransitionActive || host.cameraMotionSnapshot?.owner === 'floor'
    if ((host.mountOptions.recordFloorFrame?.(frameTimestamp, !!floorTransitionRunning), !floorTransitionRunning)) {
      host.rebuildCurtainMotion()
      host.syncNasOverlay()
      host.syncCameraOverlay()
      host.syncEnvironmentLayers()
      host.syncVacuumMotion()
      host.speakerRings.tick(frameTimestamp)
      host.carCharging.tick(frameTimestamp)
      host.fanMotion.tick(frameTimestamp)
      host.airerMotion.tick(frameTimestamp)
      host.carPresence.tick(frameTimestamp)
      host.carOpenings.tick(frameTimestamp)
      host.nasStatus.tick(frameTimestamp)
      host.projectorStatus.tick(frameTimestamp)
      for (let tickerIndex = 0; tickerIndex < speakerTickers.length; tickerIndex++)
        speakerTickers[tickerIndex].tick(frameTimestamp)
      for (let tickerIndex = 0; tickerIndex < waterHeaterTickers.length; tickerIndex++)
        waterHeaterTickers[tickerIndex].tick(frameTimestamp)
      for (let tickerIndex = 0; tickerIndex < genericTickers.length; tickerIndex++)
        genericTickers[tickerIndex].tick(frameTimestamp)
      const coverFeedbackChanged = host.coverFeedback.tick(frameTimestamp),
        dreamTiltFeedbackChanged = host.dreamTiltFeedback.tick(frameTimestamp)
      ;(coverFeedbackChanged || dreamTiltFeedbackChanged) &&
        (host.pruneTiltPreviews(),
        host.syncCoverIconStates(),
        host.getFocusedEntry()?.deviceKind === 'cover' && host.updateDevicePanel())
      host.curtainMotion.update(frameTimestamp)
    }
    host.syncVacuumMap()
    host.mountOptions.curtainFrame?.({
      key: host.curtainMotion.poseKey(),
      structure: host.curtainMotion.structureKey(),
      poseEntries: host.curtainMotion.poseEntries?.(),
      structureEntries: host.curtainMotion.structureEntries?.(),
      floorIds: host.list,
      hasLocalShadow: host.curtainMotion.hasLocalShadow,
      moving: host.startupProgress > 0 && (host.curtainMotion.isMoving() || host.nextCoverFeedbackDelay() <= 1000 / 30),
    })
    host.cameraViews.tick(frameTimestamp)
    const tick = host.presenceWaves.tick(frameTimestamp),
      environmentAnimating = host.environmentScene.tick(frameTimestamp),
      tickDeviceMist = host.deviceMist?.tick(frameTimestamp),
      tickRangehoodAirflow = host.rangehoodAirflow?.tick(frameTimestamp)
    floorTransitionRunning || host.environmentAirflow.tick(frameTimestamp)
    host.mountOptions.setEnvironmentActive?.(host.environmentScene.isActive)
    host.advanceCameraMotion(frameTimestamp)
    const backgroundAnimating = host.sceneBackgroundController.tick(frameTimestamp),
      vacuumMapsAnimating = host.vacuumMaps.tick(frameTimestamp)
    host.idleFocusExitControl.tick(frameTimestamp)
    host.idleRotationControl.tick(frameTimestamp)
    host.idleIconVisibilityControl.tick(frameTimestamp)
    host.vector.expire() && host.syncMarkers()
    const deltaSeconds = host.lastIdleFrameMs ? Math.min(0.1, (frameTimestamp - host.lastIdleFrameMs) / 1000) : 0
    host.lastIdleFrameMs = frameTimestamp
    const lightBindingFrame = host.buildLockMotionInput(),
      lockMotionMoving =
        !floorTransitionRunning &&
        host.lockMotion.tick(frameTimestamp, lightBindingFrame.bindings, lightBindingFrame.states)
    host.mountOptions.setLockMoving?.(lockMotionMoving)
    // 窗扇和门一样是「状态驱动 + 本地补间」：先解出每扇的开合目标，再让动画追上去。
    const windowBindingFrame = host.buildWindowMotionInput()
    !floorTransitionRunning &&
      host.windowMotion.tick(frameTimestamp, windowBindingFrame.bindings, windowBindingFrame.states, {
        scope: windowBindingFrame.scope,
        animateInitial: windowBindingFrame.animateInitial === true,
      })
    const presenceAnimating = !floorTransitionRunning && host.presenceScene.tick(deltaSeconds)
    host.layoutPresenceHitBoxes(presenceAnimating)
    const vacuumAnimating = !floorTransitionRunning && host.vacuumMotion.tick(deltaSeconds)
    vacuumAnimating && ((host.lastRenderSignature = ''), host.renderMarkerPositions(true))
    const vacuumList = host.options.devices?.vacuums,
      anyVacuumActive = resolveAnyVacuumActive(vacuumList),
      floor = Math.floor(frameTimestamp / 7000)
    anyVacuumActive && floor !== host.lastIdleFloorId && ((host.lastIdleFloorId = floor), host.syncMarkers())
    host.revealFollowCamera()
    host.updateVacuumFocusCamera?.(vacuumAnimating)
    const cameraQuaternion = host.mountOptions.camera.quaternion
    if (cameraQuaternion && (!host.cameraQuaternionKey || !host.scratchQuaternion.equals(cameraQuaternion))) {
      const frameDeltaSeconds =
          Math.min(100, Math.max(1, frameTimestamp - (host.lastQuaternionMs ?? frameTimestamp - 16.7))) / 1000,
        cameraAngularSpeed = host.scratchQuaternion.angleTo(host.mountOptions.camera.quaternion) / frameDeltaSeconds
      host.cameraQuaternionKey &&
        !host.cameraMotionSnapshot &&
        !host.followVacuumId &&
        (host.set.size || host.isPointerHeld || cameraAngularSpeed > 0.035) &&
        (host.idleIconDelayUntilMs = frameTimestamp + 60)
      host.cameraQuaternionKey = 'tracked'
    }
    host.scratchQuaternion.copy(host.mountOptions.camera.quaternion)
    host.lastQuaternionMs = frameTimestamp
    const isRotatingByPointer =
        host.isIdleIconHidden &&
        !host.cameraMotionSnapshot &&
        !host.followVacuumId &&
        (host.set.size > 0 || host.isPointerHeld),
      shouldHideIconsWhileRotating =
        host.pageBehavior.hideIconsWhileRotating === true &&
        !host.isEditing &&
        !host.isAwaitingFloorViewAdjust &&
        (host.isIdleRotationRunning || isRotatingByPointer || frameTimestamp < host.idleIconDelayUntilMs)
    shouldHideIconsWhileRotating !== host.isIdleIconHidden &&
      ((host.isIdleIconHidden = shouldHideIconsWhileRotating), host.syncStageVisibility())
    const anyTrackedVacuumOnFloor = resolveAnyTrackedVacuumOnFloor(vacuumList)
    host.categoryDiagnostics?.stage?.(categoryFrameStartedAt, !!floorTransitionRunning)
    const followHidden =
        host.isEditing || (!host.followVacuumId && (host.activeModule !== 'vacuum' || !anyTrackedVacuumOnFloor)),
      followDisabled = !host.followVacuumId && !anyTrackedVacuumOnFloor
    host.followToggleButton.hidden !== followHidden && (host.followToggleButton.hidden = followHidden)
    host.toolbarElement.hidden !== followHidden && (host.toolbarElement.hidden = followHidden)
    host.followToggleButton.disabled !== followDisabled && (host.followToggleButton.disabled = followDisabled)
    host.renderMarkerPositions()
    const stageFrameCheckCount = host.sceneBackground?.stats?.frames ?? 0
    stageFrameCheckCount !== lastStageFrameChecks &&
      (lastStageFrameChecks < 0 || frameTimestamp - lastStageFrameChecksWriteAt >= 1000) &&
      ((lastStageFrameChecks = stageFrameCheckCount),
      (lastStageFrameChecksWriteAt = frameTimestamp),
      (host.canvasElement.dataset.stageFrameChecks = String(stageFrameCheckCount)))
    let nextFrameDelay = Math.min(
      host.carCharging.nextDelay(),
      host.airerMotion.nextDelay(),
      host.fanMotion.nextDelay(),
      host.carPresence.nextDelay(),
      host.carOpenings.nextDelay(),
      host.speakerRings.nextDelay(),
      lockMotionMoving ? 1000 / 30 : Infinity,
      backgroundAnimating,
      tick ? 1000 / 30 : Infinity,
      host.screenOutlines.nextDelay(),
      presenceAnimating ? 0 : Infinity,
      vacuumAnimating || host.followVacuumId ? 1000 / 30 : Infinity,
      host.isIdleIconHidden ? 60 : Infinity,
      anyVacuumActive ? 7000 - (frameTimestamp % 7000) : Infinity,
      host.cameraMotionSnapshot || environmentAnimating || vacuumMapsAnimating || tickDeviceMist || tickRangehoodAirflow
        ? 0
        : Infinity,
      host.curtainMotion.isMoving() ? 1000 / 30 : Infinity,
      Math.min(host.coverFeedback.nextDelay(frameTimestamp), host.dreamTiltFeedback.nextDelay(frameTimestamp)),
      host.environmentAirflow.nextDelay(),
      host.deviceMist?.nextDelay() ?? Infinity,
      host.rangehoodAirflow?.nextDelay() ?? Infinity,
      host.nasStatus.nextDelay(frameTimestamp),
      host.projectorStatus.nextDelay(frameTimestamp),
      host.cameraViews.nextDelay(frameTimestamp),
      host.idleFocusExitControl.nextDelay(frameTimestamp),
      host.idleRotationControl.nextDelay(frameTimestamp),
      host.idleIconVisibilityControl.nextDelay(frameTimestamp),
      host.vector.nextDelay(frameTimestamp),
    )
    for (let tickerIndex = 0; tickerIndex < speakerTickers.length; tickerIndex++)
      nextFrameDelay = Math.min(nextFrameDelay, speakerTickers[tickerIndex].nextDelay(frameTimestamp))
    for (let tickerIndex = 0; tickerIndex < waterHeaterTickers.length; tickerIndex++)
      nextFrameDelay = Math.min(nextFrameDelay, waterHeaterTickers[tickerIndex].nextDelay(frameTimestamp))
    for (let tickerIndex = 0; tickerIndex < genericTickers.length; tickerIndex++)
      nextFrameDelay = Math.min(nextFrameDelay, genericTickers[tickerIndex].nextDelay(frameTimestamp))
    return nextFrameDelay
  }
}
