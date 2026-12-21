import { ComponentControllerElement } from '../renderer-types'
import type { PanelRenderer } from '../renderer-types'
import { applyRangeProgressCss } from '../../shared/util/range-progress'
import { domElement } from '@/studio/shared/util/dom'
import { motionPosition, railCorrection } from '@/studio/runtime/core/reported-motion'
import {
  airerDevicePosition as airerDevicePositionImpl,
  airerPresentationPositionForState,
  airerReportedPosition,
  coverPendingDisplayPosition,
  coverPositionReachedTarget,
  coverSupportsService,
  coverTiltEndpoints,
  coverTiltLegend,
  dreamCurtainIsRetracted,
  hasNativeCoverTilt,
  reportedCoverPosition,
  reportedCoverState,
  learnAirerPositionCalibration,
  physicalCoverState,
} from './cover-runtime'
import { dreamBladesAllowed } from '@/studio/runtime/devices/cover/dream-blades'
import {
  createCoverPositionRow,
  createNativeCoverTiltControls,
} from '@/studio/runtime/devices/cover/cover-position-controls'

export function createCoverDetailsControls(
  this: PanelRenderer,
  coverDetailsEntityId: any,
  coverStateObject: any,
  {
    interactive: isCoverInteractive = true,
    dream: isTilt = false,
    airer: isAirer = false,
    tilt: isTiltMode = false,
    motorReversed: isMotorReversed = false,
    positionState: positionStateOption = null,
    positionCommandEntityId: coverCommandEntityId = '',
    positionCommandState: positionCommandStateOption = null,
    motorState: motorStateOption = null,
    airerActionEntityIds: airerActionEntityIds = {},
    positionCalibration: positionCalibration = {},
    onVisualChange: onCoverVisualChange = null,
    onCurtainPositionChange: onCurtainPositionChange = null,
  }: any = {},
): ComponentControllerElement {
  const coverControlsPanel: ComponentControllerElement = document.createElement('section')
  coverControlsPanel.className = 'hb-cover-details-controls'
  coverControlsPanel.inert = !isCoverInteractive
  const positionRow = createCoverPositionRow(
    isTilt ? '叶片角度' : isAirer ? '晾杆高度' : '开合位置',
    isTilt ? ['0 · 一侧闭合', '50 · 90°打开', '100 · 反向闭合'] : isAirer ? ['下降', '升起'] : ['关闭', '打开'],
  )
  const coverPositionField = positionRow.root
  const coverPositionOutputElement = positionRow.output
  const coverPositionSlider = positionRow.slider
  const coverDefaultLegend = isTilt
    ? ['0 · 一侧闭合', '50 · 90°打开', '100 · 反向闭合']
    : isAirer
      ? ['下降', '升起']
      : ['关闭', '打开']
  const coverActionsRow = domElement(document, 'div', 'hb-cover-details-actions')
  const coverNativeTiltControls = createNativeCoverTiltControls(async (tiltService, tiltData) => {
    const restoreCoverTiltFeedback = this.captureDeviceFeedback()
    try {
      await this.callEntityService('cover', tiltService, coverDetailsEntityId, tiltData)
    } catch (tiltControlError: any) {
      restoreCoverTiltFeedback()
      this.options.onError?.(tiltControlError)
    }
  })
  coverNativeTiltControls.root.hidden = true
  const openCoverService = 'open_cover',
    stopCoverService = 'stop_cover',
    closeCoverService = 'close_cover',
    normalizedOpenService = isMotorReversed ? openCoverService : closeCoverService,
    normalizedCloseService = isMotorReversed ? closeCoverService : openCoverService
  let isCurtainRetractedState = dreamCurtainIsRetracted(coverStateObject?.state, isMotorReversed)
  const coverActionEntries = (
    isTilt
      ? [
          {
            label: '关闭',
            icon: '←',
            service: normalizedOpenService,
            curtainRetracted: false,
          },
          {
            label: '暂停',
            icon: 'Ⅱ',
            service: stopCoverService,
          },
          {
            label: '开启',
            icon: '→',
            service: normalizedCloseService,
            curtainRetracted: true,
          },
        ]
      : isAirer
        ? [
            {
              label: '下降',
              icon: '↓',
              service: normalizedOpenService,
              action: 'down',
            },
            {
              label: '暂停',
              icon: 'Ⅱ',
              service: stopCoverService,
              action: 'pause',
            },
            {
              label: '升起',
              icon: '↑',
              service: normalizedCloseService,
              action: 'up',
            },
          ]
        : [
            {
              label: '关闭',
              icon: '←',
              service: normalizedOpenService,
            },
            {
              label: '暂停',
              icon: 'Ⅱ',
              service: stopCoverService,
            },
            {
              label: '打开',
              icon: '→',
              service: normalizedCloseService,
            },
          ]
  ).map((coverAction: any) => {
    const coverActionButton = document.createElement('button')
    coverActionButton.type = 'button'
    coverActionButton.dataset.coverAction = coverAction.service
    const coverActionIcon = document.createElement('i')
    coverActionIcon.textContent = coverAction.icon
    coverActionIcon.setAttribute('aria-hidden', 'true')
    const coverActionLabel = document.createElement('strong')
    return (
      (coverActionLabel.textContent = coverAction.label),
      coverActionButton.append(coverActionIcon, coverActionLabel),
      coverActionButton.addEventListener('click', async () => {
        if (coverActionButton.disabled || !isCoverInteractive || coverActionButton.classList.contains('is-pending'))
          return
        {
          isTilt &&
            typeof coverAction.curtainRetracted == 'boolean' &&
            coverControlsPanel.beginDreamCurtainMotion?.(coverAction.curtainRetracted)
          !isTilt && coverAction.service === normalizedCloseService
            ? coverControlsPanel.beginCoverMotion?.(100, 'opening')
            : !isTilt && coverAction.service === normalizedOpenService
              ? coverControlsPanel.beginCoverMotion?.(0, 'closing')
              : coverControlsPanel.stopCoverMotion?.()
          coverActionButton.classList.add('is-pending')
          try {
            const airerActionEntityId =
              isAirer && coverAction.action ? (airerActionEntityIds as any)[coverAction.action] : ''
            if (isAirer && coverCommandEntityId && ['up', 'down'].includes(coverAction.action)) {
              const airerMoveTargetPosition = coverAction.action === 'up' ? 100 : 0,
                airerMovePosition = airerDevicePositionImpl(airerMoveTargetPosition, positionCalibration)
              await this.callEntityService('number', 'set_value', coverCommandEntityId, {
                value: airerMovePosition,
              })
            } else
              isAirer && coverAction.action === 'pause'
                ? await this.callEntityService('cover', stopCoverService, coverDetailsEntityId)
                : airerActionEntityId
                  ? await this.callEntityService('button', 'press', airerActionEntityId)
                  : await this.callEntityService('cover', coverAction.service, coverDetailsEntityId)
          } catch (coverActionError: any) {
            coverControlsPanel.cancelDreamCurtainMotion?.()
            coverControlsPanel.cancelCoverMotion?.()
            coverControlsPanel.syncCoverState?.(coverStateObject)
            this.options.onError?.(coverActionError)
          } finally {
            coverActionButton.classList.remove('is-pending')
          }
        }
      }),
      coverActionsRow.append(coverActionButton),
      { button: coverActionButton, definition: coverAction }
    )
  })
  let coverPositionStateSnapshot = positionStateOption,
    coverPositionCommandSnapshot = positionCommandStateOption,
    coverMotorStateSnapshot = motorStateOption
  const syncCoverDerivedState = () => {
    isAirer &&
      learnAirerPositionCalibration(
        positionCalibration,
        coverPositionStateSnapshot?.state,
        coverPositionCommandSnapshot?.state,
        coverMotorStateSnapshot?.state,
      )
  }
  syncCoverDerivedState()
  let coverStateText = String(coverStateObject?.state || ''),
    currentTiltControlMode = isTiltMode
  const reversedCoverAxis = isMotorReversed && !isAirer && !isTilt && !isTiltMode
  const coverStateAvailable = (positionSourceState: any) => {
    const source = reportedCoverState(positionSourceState)
    return source?.available !== false && ['open', 'closed', 'opening', 'closing'].includes(String(source?.state || ''))
  }
  const reverseAxisValue = (value: number) => (reversedCoverAxis ? 100 - value : value)
  const resolveCoverPosition = (positionSourceState: any) => {
    const source = reportedCoverState(positionSourceState)
    if (!coverStateAvailable(source)) return null
    const computedCoverPosition = isAirer
      ? airerReportedPosition(coverPositionStateSnapshot, source, positionCalibration)
      : reportedCoverPosition(source?.attributes?.[isTiltMode ? 'current_tilt_position' : 'current_position'])
    if (computedCoverPosition !== null) {
      const clampedPosition = Math.max(0, Math.min(100, computedCoverPosition))
      return isAirer
        ? airerPresentationPositionForState(
            clampedPosition,
            coverStateText || source?.state,
            positionCalibration,
            isMotorReversed,
          )
        : reverseAxisValue(clampedPosition)
    }
    return !isTilt && !isTiltMode && source?.state === 'closed' ? reverseAxisValue(0) : null
  }
  let primaryCoverState = coverStateObject,
    resolvedCoverPosition = resolveCoverPosition(coverStateObject),
    displayCoverPosition = resolvedCoverPosition,
    isCoverMotionActive = false,
    coverHandleIndex = 0,
    coverCorrectionTimeout: number | null = null,
    coverMotionState: any = null,
    airerHoldPosition: any = null,
    airerHoldExpiryMs = 0,
    isCoverSliderCommitPending = false,
    dreamCurtainTarget: any = null,
    // 下三个缓存记录「上一次真正写进 DOM / classList 的值」，逐帧调用时用来跳过重复写入
    appliedCoverSliderText = '',
    appliedCoverPercentText = '',
    appliedCoverActionPhase = '',
    lastCoverTiltEndpoints: any = undefined
  const clearCoverMotionTimers = () => {
      window.cancelAnimationFrame(coverHandleIndex)
      coverHandleIndex = 0
      coverCorrectionTimeout !== null && window.clearTimeout(coverCorrectionTimeout)
      coverCorrectionTimeout = null
    },
    coverStateTimestamp = (state: any) => Date.parse(state?.updatedAt ?? state?.last_updated ?? ''),
    // 按钮 is-active 只取决于动作相位（opening / closing），与位置无关。开合动画期间 updateCoverPosition 每帧调一次，改前每帧都要对三个按钮各做一遍 classList.toggle。
    syncCoverActionActivePhase = (coverMotionPhase: string) => {
      if (coverMotionPhase === appliedCoverActionPhase) return
      appliedCoverActionPhase = coverMotionPhase
      const activeCoverService =
        coverMotionPhase === 'opening' ? openCoverService : coverMotionPhase === 'closing' ? closeCoverService : ''
      for (const { button: coverActionButtonElement } of coverActionEntries)
        coverActionButtonElement.classList.toggle(
          'is-active',
          coverActionButtonElement.dataset.coverAction === activeCoverService,
        )
    },
    updateCoverPosition = (nextCoverPosition: any, coverMotionPhase = '') => {
      displayCoverPosition =
        nextCoverPosition === null ? null : Math.max(0, Math.min(100, Number(nextCoverPosition) || 0))
      const coverSliderText = String(displayCoverPosition ?? 0),
        coverPercentText = displayCoverPosition === null ? '位置未知' : Math.round(displayCoverPosition) + '%'
      // 滑块与轨道进度必须跟手（逐帧写），但写同一个值是纯浪费：起手那帧位置就等于起点，且设备状态推送触发的 syncCoverDetails 里位置多数时候根本没变。
      if (coverSliderText !== appliedCoverSliderText) {
        appliedCoverSliderText = coverSliderText
        coverPositionSlider.value = coverSliderText
        applyRangeProgressCss(coverPositionSlider, (displayCoverPosition ?? 0) + '%')
        coverPositionSlider.style.setProperty('--hb-cover-position-progress', `${displayCoverPosition ?? 0}%`)
      }
      // 百分比文案是取整后的整数，1% 以内的位移不该重写文本节点
      if (coverPercentText !== appliedCoverPercentText) {
        appliedCoverPercentText = coverPercentText
        coverPositionOutputElement.textContent = coverPercentText
      }
      syncCoverActionActivePhase(coverMotionPhase)
      // 仍然逐帧回调：details.ts:1498 的 onVisualChange 用 position 驱动 3D 开合动画与实时位置文案，把它降到「相位变化」会直接变成动画卡顿；这里只去掉无变化的重复 DOM 写入。
      onCoverVisualChange?.({
        position: displayCoverPosition,
        state: coverMotionPhase,
        tiltEndpoints: lastCoverTiltEndpoints,
      })
    }
  coverControlsPanel.setDreamCurtainRetracted = (retractedState, isCurtainMoving = false) => {
    isTilt &&
      ((isCurtainRetractedState = !!retractedState),
      onCurtainPositionChange?.({
        retracted: isCurtainRetractedState,
        moving: !!isCurtainMoving,
      }))
  }
  coverControlsPanel.isDreamCurtainRetracted = () => isCurtainRetractedState
  coverControlsPanel.beginDreamCurtainMotion = (curtainRetractedValue) => {
    isTilt &&
      ((dreamCurtainTarget = {
        target: !!curtainRetractedValue,
        expiresAt: Date.now() + 10000,
      }),
      coverControlsPanel.setDreamCurtainRetracted?.(dreamCurtainTarget.target, true))
  }
  coverControlsPanel.cancelDreamCurtainMotion = () => {
    dreamCurtainTarget = null
  }
  coverControlsPanel.beginCoverMotion = (targetCoverPosition, coverMotionPhaseName) => {
    clearCoverMotionTimers(), (airerHoldPosition = null), (airerHoldExpiryMs = 0)
    if (displayCoverPosition === null) {
      coverMotionState = null
      return
    }
    const motionStartPosition = displayCoverPosition,
      motionTargetPosition = Math.max(0, Math.min(100, Number(targetCoverPosition) || 0))
    coverMotionState = {
      direction: motionTargetPosition >= motionStartPosition ? 1 : -1,
      target: motionTargetPosition,
      state: coverMotionPhaseName,
      initialPosition: motionStartPosition,
      initialTime: coverStateTimestamp(primaryCoverState),
      lastServerPosition: motionStartPosition,
      sawMotorRunning: false,
      observedTravel: false,
      completed: false,
      correction: null,
      ignoreStaleUntil: Date.now() + 4000,
      expiresAt: Date.now() + (isAirer ? 120000 : 10000),
    }
    const motionStateRecord = coverMotionState,
      motionStartTimeMs = performance.now(),
      motionDurationMs = Math.max(900, Math.abs(motionTargetPosition - motionStartPosition) * 28),
      motionFrame = (motionTimestamp: any) => {
        if (coverMotionState !== motionStateRecord) return
        const motionProgress = Math.min(1, (motionTimestamp - motionStartTimeMs) / motionDurationMs),
          motionEasing = 1 - (1 - motionProgress) ** 3
        updateCoverPosition(
          motionStartPosition + (motionTargetPosition - motionStartPosition) * motionEasing,
          coverMotionPhaseName,
        ),
          motionProgress < 1
            ? (coverHandleIndex = window.requestAnimationFrame(motionFrame))
            : ((coverHandleIndex = 0),
              !isAirer &&
                !isTilt &&
                motionStartPosition !== motionTargetPosition &&
                ((motionStateRecord.completed = true), (coverPositionOutputElement.textContent = '未确认')))
      }
    updateCoverPosition(motionStartPosition, coverMotionPhaseName),
      (coverHandleIndex = window.requestAnimationFrame(motionFrame))
  }
  coverControlsPanel.stopCoverMotion = () => {
    clearCoverMotionTimers(), (coverMotionState = null), updateCoverPosition(displayCoverPosition, '')
  }
  coverControlsPanel.cancelCoverMotion = () => {
    clearCoverMotionTimers(), (coverMotionState = null)
  }
  coverControlsPanel.holdCoverPosition = (holdCoverPosition) => {
    clearCoverMotionTimers(), (airerHoldPosition = null), (airerHoldExpiryMs = 0)
    const holdTargetPosition = Math.max(0, Math.min(100, Number(holdCoverPosition) || 0)),
      holdInitialPosition = resolvedCoverPosition ?? 0,
      holdDirection = holdTargetPosition >= holdInitialPosition ? 1 : -1,
      holdMotionPhase =
        isTilt || Math.abs(holdTargetPosition - holdInitialPosition) < 0.5
          ? ''
          : holdDirection > 0
            ? 'opening'
            : 'closing'
    ;(coverMotionState = {
      direction: holdDirection,
      target: holdTargetPosition,
      state: holdMotionPhase,
      initialPosition: holdInitialPosition,
      initialTime: coverStateTimestamp(primaryCoverState),
      lastServerPosition: holdInitialPosition,
      sawMotorRunning: false,
      observedTravel: false,
      completed: true,
      correction: null,
      ignoreStaleUntil: Date.now() + 4000,
      expiresAt: Date.now() + (isAirer ? 120000 : 10000),
    }),
      updateCoverPosition(holdTargetPosition, holdMotionPhase)
  }
  /** 窗帘轨道极值回弹校正：乐观动画已结束但设备仍报初始/反向极值开度时，延后执行 railCorrection 曲线并覆盖旧的位置反馈。 */
  const handleCoverCorrection = (motionState: any, serverPosition: number | null, serverPhase: string) => {
    if (
      !motionState.completed ||
      serverPosition === null ||
      coverPositionReachedTarget(serverPosition, motionState.target, motionState.direction) ||
      serverPhase === (motionState.direction > 0 ? 'closing' : 'opening')
    )
      return false
    const atEndpoint = serverPhase === 'open' || serverPhase === 'closed',
      unchangedSinceCommand =
        serverPosition === motionState.initialPosition &&
        !(coverStateTimestamp(primaryCoverState) > motionState.initialTime)
    if (!atEndpoint || unchangedSinceCommand || primaryCoverState?.attributes?.assumed_state === true) {
      if (motionState.correction) {
        clearCoverMotionTimers()
        motionState.correction = null
        updateCoverPosition(motionState.target, motionState.state)
      }
      coverPositionOutputElement.textContent = '未确认'
      return true
    }
    const nowMs = Date.now(),
      nextCorrection = railCorrection(
        motionState.correction,
        displayCoverPosition ?? motionState.target,
        serverPosition,
        motionState.initialPosition,
        nowMs,
        motionState.expiresAt,
      )
    if (motionState.correction === nextCorrection) return true
    clearCoverMotionTimers()
    motionState.correction = nextCorrection
    coverCorrectionTimeout = window.setTimeout(
      () => {
        coverCorrectionTimeout = null
        if (coverMotionState !== motionState || motionState.correction !== nextCorrection) return
        const curve = { ...nextCorrection, start: performance.now() },
          correctionFrame = (timestamp: number) => {
            if (coverMotionState !== motionState || motionState.correction !== nextCorrection) return
            updateCoverPosition(motionPosition(curve, timestamp), serverPhase)
            if (timestamp < curve.start + curve.duration)
              coverHandleIndex = window.requestAnimationFrame(correctionFrame)
            else coverControlsPanel.cancelCoverMotion?.()
          }
        coverHandleIndex = window.requestAnimationFrame(correctionFrame)
      },
      Math.max(0, nextCorrection.start - nowMs),
    )
    return true
  }

  const syncCoverDetails = (primaryStateSource: any, { primary: shouldUpdatePrimary = false } = {}) => {
    shouldUpdatePrimary &&
      ((primaryCoverState = primaryStateSource || primaryCoverState),
      (coverStateText = String(primaryStateSource?.state || coverStateText)))
    airerHoldPosition !== null &&
      Date.now() >= airerHoldExpiryMs &&
      ((airerHoldPosition = null), (airerHoldExpiryMs = 0))
    const currentServerPosition =
      isAirer && airerHoldPosition !== null ? airerHoldPosition : resolveCoverPosition(primaryStateSource)
    resolvedCoverPosition = currentServerPosition
    const reportedSourceState = reportedCoverState(primaryStateSource)
    const serverStateText = String(reportedSourceState?.state || '')
    const coverAttributes = reportedSourceState?.attributes || {}
    const coverAvailable = coverStateAvailable(reportedSourceState)
    const coverHasTiltFeedback = hasNativeCoverTilt(coverAttributes)
    const coverEffectiveTiltMode = isTiltMode || coverHasTiltFeedback
    currentTiltControlMode = coverEffectiveTiltMode
    const coverNativeTilt = !isAirer && !isTilt && coverHasTiltFeedback
    const coverPositionService = coverEffectiveTiltMode ? 'set_cover_tilt_position' : 'set_cover_position'
    const coverPositionControlSupported =
      (isAirer && !!coverCommandEntityId) || coverSupportsService(coverAttributes, coverPositionService)
    const dreamBladesPermitted =
      !isTilt || dreamBladesAllowed(reportedSourceState, coverHasTiltFeedback, isMotorReversed)
    coverPositionSlider.disabled =
      !isCoverInteractive ||
      isCoverSliderCommitPending ||
      !coverAvailable ||
      !dreamBladesPermitted ||
      !coverPositionControlSupported
    if (coverPositionSlider.disabled) {
      clearCoverMotionTimers()
      coverMotionState = null
    }
    for (const { button: actionButton, definition: actionDefinition } of coverActionEntries) {
      const airerActionSupported =
        isAirer &&
        ((!!actionDefinition.action && !!(airerActionEntityIds as any)[actionDefinition.action]) ||
          (!!coverCommandEntityId && ['up', 'down'].includes(actionDefinition.action)))
      actionButton.disabled =
        !isCoverInteractive ||
        !coverAvailable ||
        !(airerActionSupported || coverSupportsService(coverAttributes, actionDefinition.service))
      actionButton.classList.toggle('is-disabled', actionButton.disabled)
    }
    coverControlsPanel.classList.toggle('has-native-tilt', coverNativeTilt)
    coverNativeTiltControls.sync(reportedSourceState, coverNativeTilt, coverAvailable, isCoverInteractive)
    if (coverNativeTilt) {
      coverActionsRow.hidden = !coverActionEntries.some(({ definition: actionDefinition }) =>
        isAirer
          ? (!!actionDefinition.action && !!(airerActionEntityIds as any)[actionDefinition.action]) ||
            (!!coverCommandEntityId && ['up', 'down'].includes(actionDefinition.action))
          : coverSupportsService(coverAttributes, actionDefinition.service),
      )
      coverPositionField.hidden =
        coverActionsRow.hidden &&
        !coverSupportsService(coverAttributes, 'set_cover_position') &&
        reportedCoverPosition(coverAttributes.current_position) === null
    } else {
      coverActionsRow.hidden = false
      coverPositionField.hidden = false
    }
    if (isTilt) {
      const dreamTiltEndpoints = coverHasTiltFeedback ? coverTiltEndpoints(coverAttributes) : undefined
      lastCoverTiltEndpoints = dreamTiltEndpoints
      positionRow.setLegend(dreamTiltEndpoints?.declared ? coverTiltLegend(dreamTiltEndpoints) : coverDefaultLegend)
    }
    if (!coverAvailable) {
      clearCoverMotionTimers()
      coverMotionState = null
      dreamCurtainTarget = null
      isCoverMotionActive = false
      isTilt && coverControlsPanel.setDreamCurtainRetracted?.(false)
      updateCoverPosition(null, 'unavailable')
      appliedCoverPercentText = '不可用'
      coverPositionOutputElement.textContent = '不可用'
      return
    }
    if (isTilt) {
      const physicalState = physicalCoverState(serverStateText, isMotorReversed),
        isAirerCurtainRetracted = dreamCurtainIsRetracted(serverStateText, isMotorReversed)
      if (dreamCurtainTarget && isAirerCurtainRetracted === dreamCurtainTarget.target) {
        const dreamCurtainTargetValue = dreamCurtainTarget.target
        dreamCurtainTarget = null
        coverControlsPanel.setDreamCurtainRetracted?.(dreamCurtainTargetValue, false)
      } else
        dreamCurtainTarget && Date.now() < dreamCurtainTarget.expiresAt
          ? coverControlsPanel.setDreamCurtainRetracted?.(dreamCurtainTarget.target, true)
          : ((dreamCurtainTarget = null),
            coverControlsPanel.setDreamCurtainRetracted?.(
              isAirerCurtainRetracted,
              physicalState === 'opening' || physicalState === 'closing',
            ))
    }
    if (!isCoverMotionActive) {
      if (coverMotionState) {
        if (handleCoverCorrection(coverMotionState, currentServerPosition, serverStateText)) return
        const motionNowMs = Date.now(),
          { direction: motionDirection, target: motionTarget, state: motionPhase } = coverMotionState,
          hasReachedTarget = coverPositionReachedTarget(currentServerPosition, motionTarget, motionDirection),
          isAtBoundary =
            (motionTarget <= 0.5 && serverStateText === 'closed') ||
            (motionTarget >= 99.5 && serverStateText === 'open'),
          motorNumericState = Number(coverMotorStateSnapshot?.state),
          finite7 =
            isAirer &&
            coverMotionState.sawMotorRunning &&
            Number.isFinite(motorNumericState) &&
            Math.abs(motorNumericState) < 0.5,
          oppositePhase = motionDirection > 0 ? 'closing' : 'opening'
        if (
          !isAirer &&
          !isTilt &&
          (serverStateText === oppositePhase ||
            ((serverStateText === 'open' || serverStateText === 'closed') && coverMotionState.observedTravel) ||
            motionNowMs >= coverMotionState.expiresAt)
        ) {
          clearCoverMotionTimers()
          coverMotionState = null
          updateCoverPosition(currentServerPosition, serverStateText)
          return
        }
        if (
          isAirer
            ? isAtBoundary || (finite7 && hasReachedTarget)
            : hasReachedTarget || isAtBoundary || (motionTarget >= 99.5 && currentServerPosition >= 99.5)
        ) {
          clearCoverMotionTimers()
          isAirer && ((airerHoldPosition = motionTarget), (airerHoldExpiryMs = Date.now() + 120000))
          coverMotionState = null
          updateCoverPosition(motionTarget, serverStateText || (motionDirection < 0 ? 'closed' : 'open'))
          return
        }
        if (
          motionDirection < 0
            ? currentServerPosition < coverMotionState.lastServerPosition - 0.5 || serverStateText === 'closing'
            : currentServerPosition > coverMotionState.lastServerPosition + 0.5 || serverStateText === 'opening'
        ) {
          coverMotionState.observedTravel = true
          coverMotionState.lastServerPosition =
            motionDirection < 0
              ? Math.min(coverMotionState.lastServerPosition, currentServerPosition)
              : Math.max(coverMotionState.lastServerPosition, currentServerPosition)
          const pendingDisplayPosition = coverPendingDisplayPosition(
            displayCoverPosition,
            currentServerPosition,
            motionDirection,
          )
          updateCoverPosition(pendingDisplayPosition, motionPhase)
          return
        }
        if (
          motionNowMs < coverMotionState.ignoreStaleUntil ||
          (isAirer && motionNowMs < coverMotionState.expiresAt) ||
          (motionNowMs < coverMotionState.expiresAt &&
            Math.abs(currentServerPosition - coverMotionState.initialPosition) < 0.5)
        )
          return
        clearCoverMotionTimers()
        coverMotionState = null
      } else clearCoverMotionTimers()
      updateCoverPosition(currentServerPosition, serverStateText)
    }
  }
  return (
    coverPositionSlider.addEventListener('pointerdown', () => {
      coverPositionSlider.disabled ||
        ((isCoverMotionActive = true), clearCoverMotionTimers(), (coverMotionState = null))
    }),
    coverPositionSlider.addEventListener('input', () => {
      if (coverPositionSlider.disabled) return
      isCoverMotionActive = true
      clearCoverMotionTimers()
      coverMotionState = null
      const sliderPositionValue = Number(coverPositionSlider.value)
      updateCoverPosition(sliderPositionValue, isTilt ? '' : sliderPositionValue > 0 ? 'open' : 'closed')
    }),
    coverPositionSlider.addEventListener('change', async () => {
      if (
        ((isCoverMotionActive = false),
        !isCoverInteractive || isCoverSliderCommitPending || coverPositionSlider.disabled)
      )
        return
      const sliderTargetValue = Number(coverPositionSlider.value),
        airerDevicePosition = airerDevicePositionImpl(sliderTargetValue, positionCalibration)
      isCoverSliderCommitPending = true
      coverPositionSlider.disabled = true
      coverControlsPanel.setAttribute('aria-busy', 'true')
      coverControlsPanel.holdCoverPosition!(sliderTargetValue)
      try {
        isAirer && coverCommandEntityId
          ? await this.callEntityService('number', 'set_value', coverCommandEntityId, {
              value: airerDevicePosition,
            })
          : await this.callEntityService(
              'cover',
              currentTiltControlMode ? 'set_cover_tilt_position' : 'set_cover_position',
              coverDetailsEntityId,
              {
                [currentTiltControlMode ? 'tilt_position' : 'position']: sliderTargetValue,
              },
            )
      } catch (coverSyncError: any) {
        coverControlsPanel.cancelCoverMotion!()
        syncCoverDetails(primaryCoverState)
        this.options.onError?.(coverSyncError)
      } finally {
        isCoverSliderCommitPending = false
        coverControlsPanel.removeAttribute('aria-busy')
        syncCoverDetails(primaryCoverState)
      }
    }),
    coverPositionSlider.addEventListener('pointercancel', () => {
      isCoverMotionActive = false
      syncCoverDetails(primaryCoverState)
    }),
    coverControlsPanel.append(coverPositionField, coverNativeTiltControls.root, coverActionsRow),
    (coverControlsPanel.syncCoverState = (coverStateSourceArg) =>
      syncCoverDetails(coverStateSourceArg, {
        primary: true,
      })),
    (coverControlsPanel.syncCoverPositionState = (coverPositionStateArg) => {
      coverPositionStateSnapshot = coverPositionStateArg || coverPositionStateSnapshot
      syncCoverDerivedState()
      syncCoverDetails(primaryCoverState)
    }),
    (coverControlsPanel.syncCoverPositionCommandState = (coverPositionCommandArg) => {
      coverPositionCommandSnapshot = coverPositionCommandArg || coverPositionCommandSnapshot
      syncCoverDerivedState()
      syncCoverDetails(primaryCoverState)
    }),
    (coverControlsPanel.syncAirerMotorState = (coverMotorStateArg) => {
      coverMotorStateSnapshot = coverMotorStateArg || coverMotorStateSnapshot
      const motorStateNumber = Number(coverMotorStateSnapshot?.state)
      coverMotionState &&
        Number.isFinite(motorStateNumber) &&
        Math.abs(motorStateNumber) >= 0.5 &&
        (coverMotionState.sawMotorRunning = true)
      syncCoverDerivedState()
      syncCoverDetails(primaryCoverState)
    }),
    (coverControlsPanel.cleanupCoverDetails = () => {
      clearCoverMotionTimers()
      coverMotionState = null
      dreamCurtainTarget = null
      isCoverMotionActive = false
      coverNativeTiltControls.root.remove()
    }),
    syncCoverDetails(coverStateObject, {
      primary: true,
    }),
    coverControlsPanel
  )
}
