import { coverComponentIsDream } from '@/studio/panel-renderer/registry/cover-climate-state'
import { entityMetadataIsAvailable } from '@/studio/shared/device'
export function runtimeEntityStateIsActive(runtimeEntity: any) {
  const normalizedStateText = String(runtimeEntity?.newState?.state ?? runtimeEntity?.state ?? '')
    .trim()
    .toLowerCase()
  return ['on', 'open', 'true', 'home'].includes(normalizedStateText)
}
const POSITION_TOLERANCE_PERCENT = 1
const COVER_FEATURE_BITS: Record<string, number> = Object.freeze({
  open_cover: 1,
  close_cover: 2,
  set_cover_position: 4,
  stop_cover: 8,
  open_cover_tilt: 16,
  close_cover_tilt: 32,
  stop_cover_tilt: 64,
  set_cover_tilt_position: 128,
})
export const REPORTED_COVER_STATE = Symbol('reportedCoverState')
export function reportedCoverState(state: any) {
  return state && Object.hasOwn(state, REPORTED_COVER_STATE) ? state[REPORTED_COVER_STATE] : state
}
export function reportedCoverPosition(value: any): number | null {
  const parsed = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 100 ? parsed : null
}
function coverSupportedFeatures(attributes: any): number {
  const raw = attributes?.supported_features
  const parsed = typeof raw === 'string' && /^[+]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw.trim()) ? Number(raw) : raw
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 2147483647 ? parsed : 0
}
export function coverSupportsService(attributes: any, service: string): boolean {
  const bit = COVER_FEATURE_BITS[service]
  return !!bit && !!(coverSupportedFeatures(attributes) & bit)
}
export function hasNativeCoverTilt(attributes: any): boolean {
  return (
    !!(coverSupportedFeatures(attributes) & 240) || reportedCoverPosition(attributes?.current_tilt_position) !== null
  )
}
export type CoverTiltEndpoints = { open: number; closed: number[]; declared: boolean }
function normalizedTiltAngle(value: any): number | null {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null
  const parsed = Number(value)
  return Number.isInteger(parsed) && Math.abs(parsed) <= 90 ? parsed : null
}
/** 叶片角度端点映射（`tilt_start_angle` / `tilt_end_angle` / `open_tilt_position` / `closed_tilt_positions`）。 */
export function coverTiltEndpoints(attributes: any = {}): CoverTiltEndpoints {
  const startAngle = normalizedTiltAngle(attributes.tilt_start_angle),
    endAngle = normalizedTiltAngle(attributes.tilt_end_angle),
    hasRange = startAngle !== null && endAngle !== null && startAngle !== endAngle,
    reportedOpen = reportedCoverPosition(attributes.open_tilt_position),
    reportedClosed = Array.isArray(attributes.closed_tilt_positions)
      ? attributes.closed_tilt_positions
          .map(reportedCoverPosition)
          .filter((value: number | null) => value === 0 || value === 100)
      : [],
    open = hasRange ? Math.max(0, Math.min(100, Math.round((100 * -startAngle!) / (endAngle! - startAngle!)))) : 100,
    defaultClosed =
      !hasRange || Math.abs(startAngle!) > Math.abs(endAngle!)
        ? [0]
        : Math.abs(startAngle!) < Math.abs(endAngle!)
          ? [100]
          : [0, 100]
  return {
    open: reportedOpen ?? open,
    closed: reportedClosed.length ? [...new Set(reportedClosed as number[])] : (defaultClosed as number[]),
    declared: reportedOpen !== null || reportedClosed.length > 0 || hasRange,
  }
}
export function coverTiltLegend(endpoints: CoverTiltEndpoints): string[] {
  return [...new Set([0, endpoints.open, 100])]
    .sort((left, right) => left - right)
    .map((position) => {
      const label = position === endpoints.open ? '打开' : endpoints.closed.includes(position) ? '关闭' : ''
      return label ? `${position}% ${label}` : `${position}%`
    })
}
function airerPositionFromState(entityState: any) {
  const runtimeStateData = entityState?.newState || entityState || {},
    rawPositionValue = Number(runtimeStateData.attributes?.current_position)
  return Number.isFinite(rawPositionValue) ? Math.max(0, Math.min(100, rawPositionValue)) : null
}
export function coverPositionReachedTarget(currentPosition: any, targetPosition: any, motorDirection: any) {
  const clampedCurrentPosition = Math.max(0, Math.min(100, Number(currentPosition) || 0)),
    clampedTargetPosition = Math.max(0, Math.min(100, Number(targetPosition) || 0))
  return motorDirection < 0
    ? clampedCurrentPosition <= clampedTargetPosition + 0.5
    : clampedCurrentPosition >= clampedTargetPosition - 0.5
}
export function coverPendingDisplayPosition(
  pendingCurrentPosition: any,
  pendingTargetPosition: any,
  pendingMotorDirection: any,
) {
  return pendingMotorDirection < 0
    ? Math.min(pendingCurrentPosition, pendingTargetPosition)
    : Math.max(pendingCurrentPosition, pendingTargetPosition)
}
export function runtimeCoverStateIsActive(coverEntityState: any) {
  const coverStateData = coverEntityState?.newState || coverEntityState || {},
    coverStateText = String(coverStateData.state || '')
      .trim()
      .toLowerCase()
  if (coverStateText === 'opening') return true
  if (coverStateText === 'closing') return false
  const coverPositionValue = airerPositionFromState(coverStateData)
  return coverPositionValue !== null
    ? coverPositionValue > POSITION_TOLERANCE_PERCENT
    : runtimeEntityStateIsActive(coverStateData)
}
/**
 * 在同一设备的同领域实体里挑一个可用候选：取源实体的 deviceId，筛出 deviceId + domain 匹配、
 * 元数据可用的候选，再按调用方给的规则排序取第一个。两个调用方的差异（还要求哪些条件、怎么排序）
 * 全部由入参表达，取源实体/展开候选/取首项这段样板只写一份。
 */
function relatedDeviceCandidate(
  entityByEntityId: any,
  entityId: any,
  domain: any,
  isEligibleCandidate: (deviceCandidate: any) => boolean,
  compareCandidates: (leftCandidate: any, rightCandidate: any) => number,
) {
  const sourceEntity = entityByEntityId.get(entityId)
  if (!sourceEntity?.deviceId) return null
  const deviceCandidates = [...entityByEntityId.values()].filter(
    (deviceCandidate) =>
      deviceCandidate.deviceId === sourceEntity.deviceId &&
      deviceCandidate.domain === domain &&
      entityMetadataIsAvailable(deviceCandidate) &&
      isEligibleCandidate(deviceCandidate),
  )
  return deviceCandidates.sort(compareCandidates)[0] || null
}
export function relatedDeviceEntity(
  entityByEntityId: any,
  entityId: any,
  domain: any,
  translationKey: any,
  preferredEntityId = '',
) {
  return relatedDeviceCandidate(
    entityByEntityId,
    entityId,
    domain,
    (deviceCandidate: any) => deviceCandidate.translationKey === translationKey,
    (leftDeviceCandidate: any, rightDeviceCandidate: any) => {
      const leftDeviceEntityId = String(leftDeviceCandidate.entityId || ''),
        rightDeviceEntityId = String(rightDeviceCandidate.entityId || '')
      if (leftDeviceEntityId === preferredEntityId) return -1
      if (rightDeviceEntityId === preferredEntityId) return 1
      const leftIsRoomScoped = /_room_\d+_/.test(leftDeviceEntityId),
        rightIsRoomScoped = /_room_\d+_/.test(rightDeviceEntityId)
      return leftIsRoomScoped !== rightIsRoomScoped
        ? leftIsRoomScoped
          ? 1
          : -1
        : leftDeviceEntityId.length - rightDeviceEntityId.length ||
            leftDeviceEntityId.localeCompare(rightDeviceEntityId)
    },
  )
}
export function relatedDeviceDomainEntity(domainEntityByEntityId: any, targetEntityId: any, targetDomain: any) {
  return relatedDeviceCandidate(
    domainEntityByEntityId,
    targetEntityId,
    targetDomain,
    () => true,
    (leftDomainCandidate: any, rightDomainCandidate: any) => {
      const leftLightScore = /灯|照明|light/i.test(
          (leftDomainCandidate.name || '') + ' ' + (leftDomainCandidate.entityId || ''),
        )
          ? 0
          : 1,
        rightLightScore = /灯|照明|light/i.test(
          (rightDomainCandidate.name || '') + ' ' + (rightDomainCandidate.entityId || ''),
        )
          ? 0
          : 1
      return (
        leftLightScore - rightLightScore ||
        String(leftDomainCandidate.entityId || '').length - String(rightDomainCandidate.entityId || '').length ||
        String(leftDomainCandidate.entityId || '').localeCompare(String(rightDomainCandidate.entityId || ''))
      )
    },
  )
}
const airerNamePattern = /airer|clothes.?rack|laundry.?rack|晾衣机|晾衣架/i,
  lightNamePattern = /light|lamp|灯光|照明|灯(?:$|[\s_-])/i,
  setPositionPattern = /set[_\s-]?position|target[_\s-]?position|设定位置|设置位置|目标位置/i,
  currentPositionPattern = /current[_\s-]?position|当前位置|当前高度/i,
  motorSpeedPattern = /motor[_\s-]?speed|电机速度/i,
  motorActionPatterns = {
    up: /motor[_\s-]?control[_\s-]?up|晾杆控制[^\n]*(?:上升|升起)/i,
    down: /motor[_\s-]?control[_\s-]?down|晾杆控制[^\n]*下降/i,
    pause: /motor[_\s-]?control[_\s-]?(?:pause|stop)|晾杆控制[^\n]*(?:停止|暂停)/i,
  }
export function coverComponentIsAirer(
  component: any,
  airerEntityId = '',
  airerEntityState: any = null,
  airerEntityByEntityId = new Map(),
  deviceById = new Map(),
) {
  const coverKind = component?.properties?.coverKind
  if (coverKind === 'airer') return true
  if (['standard', 'dream'].includes(coverKind)) return false
  const airerStateData = airerEntityState?.newState || airerEntityState || {},
    airerEntityRecord = airerEntityByEntityId.get(airerEntityId) || {},
    airerDeviceRecord = airerEntityRecord.deviceId ? deviceById.get(airerEntityRecord.deviceId) || {} : {}
  return airerNamePattern.test(
    [
      airerEntityId,
      airerStateData.attributes?.friendly_name,
      airerEntityRecord.name,
      airerEntityRecord.originalName,
      airerEntityRecord.translationKey,
      airerEntityRecord.uniqueId,
      airerDeviceRecord.name,
      airerDeviceRecord.model,
    ]
      .filter(Boolean)
      .join(' '),
  )
}
function airerEntityNumberIds(numberSourceEntityId: any) {
  return new Set(
    [...String(numberSourceEntityId || '').matchAll(/_(?:s|p)_(\d+)(?:_|$)/gi)].map(
      (numberIdMatch) => numberIdMatch[1],
    ),
  )
}
export function relatedAirerLightEntity(lightEntityByEntityId: any, lightSourceEntityId: any) {
  const lightSourceEntity = lightEntityByEntityId.get(lightSourceEntityId)
  if (!lightSourceEntity?.deviceId) return null
  const sourceNumberIds = airerEntityNumberIds(lightSourceEntity.entityId)
  return (
    [...lightEntityByEntityId.values()]
      .filter(
        (lightCandidate) =>
          lightCandidate.entityId !== lightSourceEntityId &&
          lightCandidate.deviceId === lightSourceEntity.deviceId &&
          ['light', 'switch'].includes(String(lightCandidate.domain || '')) &&
          entityMetadataIsAvailable(lightCandidate),
      )
      .map((scoredLightCandidate) => {
        const lightCandidateText =
          (scoredLightCandidate.entityId || '') +
          ' ' +
          (scoredLightCandidate.name || '') +
          ' ' +
          (scoredLightCandidate.originalName || '') +
          ' ' +
          (scoredLightCandidate.translationKey || '')
        if (scoredLightCandidate.domain === 'switch' && !lightNamePattern.test(lightCandidateText)) return null
        const lightCandidateNumberIds = airerEntityNumberIds(scoredLightCandidate.entityId),
          sharesNumberId = [...sourceNumberIds].some((numberId) => lightCandidateNumberIds.has(numberId))
        let lightScore = scoredLightCandidate.domain === 'light' ? 180 : 80
        return (
          sharesNumberId && (lightScore += 360),
          airerNamePattern.test(lightCandidateText) && (lightScore += 180),
          lightNamePattern.test(lightCandidateText) && (lightScore += 90),
          /night.?light|夜灯/i.test(lightCandidateText) && (lightScore -= 60),
          {
            item: scoredLightCandidate,
            score: lightScore,
          }
        )
      })
      .filter(Boolean)
      .sort(
        (leftLightEntry, rightLightEntry) =>
          rightLightEntry!.score - leftLightEntry!.score ||
          String(leftLightEntry!.item.entityId || '').length - String(rightLightEntry!.item.entityId || '').length ||
          String(leftLightEntry!.item.entityId || '').localeCompare(String(rightLightEntry!.item.entityId || '')),
      )[0]?.item || null
  )
}
function findRelatedAirerEntity(
  airerLookupByEntityId: any,
  airerTargetEntityId: any,
  airerTargetDomain: any,
  airerNameMatcher: any,
) {
  const airerSourceEntity = airerLookupByEntityId.get(airerTargetEntityId)
  if (!airerSourceEntity?.deviceId) {
    const airerDevicePatternMatch = String(airerTargetEntityId || '').match(
      /^cover\.(hyd_cn_[a-z0-9]+_pro2)_s_\d+_airer$/i,
    )
    return airerDevicePatternMatch
      ? airerTargetDomain === 'number' && airerNameMatcher === setPositionPattern
        ? {
            entityId: 'number.' + airerDevicePatternMatch[1] + '_set_position_p_4_9',
            domain: 'number',
          }
        : airerTargetDomain === 'sensor' && airerNameMatcher === currentPositionPattern
          ? {
              entityId: 'sensor.' + airerDevicePatternMatch[1] + '_current_position_p_4_11',
              domain: 'sensor',
            }
          : airerTargetDomain === 'sensor' && airerNameMatcher === motorSpeedPattern
            ? {
                entityId: 'sensor.' + airerDevicePatternMatch[1] + '_motor_speed_p_4_12',
                domain: 'sensor',
              }
            : null
      : null
  }
  return (
    [...airerLookupByEntityId.values()]
      .filter(
        (airerCandidate) =>
          airerCandidate.entityId !== airerTargetEntityId &&
          airerCandidate.deviceId === airerSourceEntity.deviceId &&
          airerCandidate.domain === airerTargetDomain &&
          entityMetadataIsAvailable(airerCandidate),
      )
      .map((scoredAirerCandidate) => {
        const airerCandidateText =
          (scoredAirerCandidate.entityId || '') +
          ' ' +
          (scoredAirerCandidate.name || '') +
          ' ' +
          (scoredAirerCandidate.originalName || '') +
          ' ' +
          (scoredAirerCandidate.translationKey || '')
        if (!airerNameMatcher.test(airerCandidateText)) return null
        let airerCandidateScore = 0
        return (
          airerNameMatcher.test(String(scoredAirerCandidate.translationKey || '')) && (airerCandidateScore += 300),
          airerNameMatcher.test(String(scoredAirerCandidate.entityId || '')) && (airerCandidateScore += 180),
          airerNamePattern.test(airerCandidateText) && (airerCandidateScore += 90),
          {
            item: scoredAirerCandidate,
            score: airerCandidateScore,
          }
        )
      })
      .filter(Boolean)
      .sort(
        (leftAirerEntry, rightAirerEntry) =>
          rightAirerEntry!.score - leftAirerEntry!.score ||
          String(leftAirerEntry!.item.entityId || '').length - String(rightAirerEntry!.item.entityId || '').length ||
          String(leftAirerEntry!.item.entityId || '').localeCompare(String(rightAirerEntry!.item.entityId || '')),
      )[0]?.item || null
  )
}
export function relatedAirerPositionNumberEntity(positionEntityByEntityId: any, positionEntityId: any) {
  return findRelatedAirerEntity(positionEntityByEntityId, positionEntityId, 'number', setPositionPattern)
}
export function relatedAirerCurrentPositionSensor(positionSensorByEntityId: any, positionSensorEntityId: any) {
  return findRelatedAirerEntity(positionSensorByEntityId, positionSensorEntityId, 'sensor', currentPositionPattern)
}
export function relatedAirerMotorSpeedSensor(motorSensorByEntityId: any, motorSensorEntityId: any) {
  return findRelatedAirerEntity(motorSensorByEntityId, motorSensorEntityId, 'sensor', motorSpeedPattern)
}
export function relatedAirerMotorActionEntities(motorEntityByEntityId: any, motorSourceEntityId: any) {
  const motorSourceEntity = motorEntityByEntityId.get(motorSourceEntityId)
  if (!motorSourceEntity?.deviceId)
    return {
      up: null as any,
      down: null as any,
      pause: null as any,
    }
  const motorButtonEntities = [...motorEntityByEntityId.values()].filter(
    (motorButtonCandidate) =>
      motorButtonCandidate.entityId !== motorSourceEntityId &&
      motorButtonCandidate.deviceId === motorSourceEntity.deviceId &&
      motorButtonCandidate.domain === 'button' &&
      entityMetadataIsAvailable(motorButtonCandidate),
  )
  return Object.fromEntries(
    Object.entries(motorActionPatterns).map(([motorActionName, motorActionMatcher]) => {
      const matchedMotorButton = motorButtonEntities.find((motorButtonEntity) =>
        motorActionMatcher.test(
          (motorButtonEntity.entityId || '') +
            ' ' +
            (motorButtonEntity.name || '') +
            ' ' +
            (motorButtonEntity.originalName || '') +
            ' ' +
            (motorButtonEntity.translationKey || ''),
        ),
      )
      return [motorActionName, matchedMotorButton || null]
    }),
  )
}
/** 晾衣架的行程标定：raised / lowered 是实测得到的上下限位置（%），command* 是下发指令时的参考位置，用于判断标定是否仍然有效。 */
type AirerPositionCalibration = {
  raised?: number | null
  lowered?: number | null
  commandRaised?: number | null
  commandLowered?: number | null
}

export function airerVisualDrop(
  airerRawPosition: any,
  airerStateText = '',
  airerCalibration: AirerPositionCalibration = {},
) {
  if (airerStateText === 'open') return 2
  if (airerStateText === 'closed') return 40
  const clampedAirerPosition = Math.max(0, Math.min(100, Number(airerRawPosition) || 0)),
    raisedCalibrationValue =
      airerCalibration.raised === null || airerCalibration.raised === undefined
        ? Number.NaN
        : Number(airerCalibration.raised),
    loweredCalibrationValue =
      airerCalibration.lowered === null || airerCalibration.lowered === undefined
        ? Number.NaN
        : Number(airerCalibration.lowered),
    raisedFallbackPosition = Number.isFinite(raisedCalibrationValue)
      ? raisedCalibrationValue
      : Number.isFinite(loweredCalibrationValue) && loweredCalibrationValue >= 50
        ? 0
        : 100,
    airerTravelSpan =
      (Number.isFinite(loweredCalibrationValue) ? loweredCalibrationValue : raisedFallbackPosition < 50 ? 100 : 0) -
      raisedFallbackPosition
  return (
    2 +
    (Math.abs(airerTravelSpan) < 0.5
      ? 0
      : Math.max(0, Math.min(1, (clampedAirerPosition - raisedFallbackPosition) / airerTravelSpan))) *
      38
  )
}
export function airerPositionCalibration(
  calibrationEntityByEntityId: any,
  calibrationDeviceById: any,
  calibrationEntityId: any,
) {
  const calibrationEntityRecord = calibrationEntityByEntityId.get(calibrationEntityId),
    calibrationDeviceRecord = calibrationEntityRecord?.deviceId
      ? calibrationDeviceById.get(calibrationEntityRecord.deviceId)
      : null,
    calibrationIdentityText =
      (calibrationDeviceRecord?.model || '') +
      ' ' +
      (calibrationDeviceRecord?.name || '') +
      ' ' +
      (calibrationEntityRecord?.entityId || '') +
      ' ' +
      (calibrationEntityId || '')
  return /hyd\.airer\.pro2|hyd_cn_[a-z0-9_]*_pro2(?:_|$)/i.test(calibrationIdentityText)
    ? {
        raised: null as any,
        lowered: null as any,
        commandRaised: 0,
        commandLowered: 100,
      }
    : {
        raised: null as any,
        lowered: null as any,
        commandRaised: null as any,
        commandLowered: null as any,
      }
}
export function learnAirerPositionCalibration(
  calibrationState: AirerPositionCalibration = {},
  reachedPosition: any,
  commandReferencePosition: any,
  positionErrorValue: any,
) {
  const reachedPositionNumber = Number(reachedPosition),
    commandReferenceNumber = Number(commandReferencePosition),
    positionErrorNumber = Number(positionErrorValue),
    commandRaisedValue =
      calibrationState.commandRaised === null || calibrationState.commandRaised === undefined
        ? Number.NaN
        : Number(calibrationState.commandRaised),
    commandLoweredValue =
      calibrationState.commandLowered === null || calibrationState.commandLowered === undefined
        ? Number.NaN
        : Number(calibrationState.commandLowered)
  return (
    !Number.isFinite(reachedPositionNumber) ||
      !Number.isFinite(commandReferenceNumber) ||
      !Number.isFinite(positionErrorNumber) ||
      Math.abs(positionErrorNumber) >= 0.5 ||
      (Number.isFinite(commandRaisedValue) &&
        Math.abs(commandReferenceNumber - commandRaisedValue) <= 0.5 &&
        (calibrationState.raised = Math.max(0, Math.min(100, reachedPositionNumber))),
      Number.isFinite(commandLoweredValue) &&
        Math.abs(commandReferenceNumber - commandLoweredValue) <= 0.5 &&
        (calibrationState.lowered = Math.max(0, Math.min(100, reachedPositionNumber)))),
    calibrationState
  )
}
export function airerPresentationPosition(
  presentationRawPosition: any,
  presentationCalibration: AirerPositionCalibration = {},
) {
  const clampedPresentationPosition = Math.max(0, Math.min(100, Number(presentationRawPosition) || 0)),
    raisedBound =
      presentationCalibration.raised === null || presentationCalibration.raised === undefined
        ? Number.NaN
        : Number(presentationCalibration.raised),
    loweredBound =
      presentationCalibration.lowered === null || presentationCalibration.lowered === undefined
        ? Number.NaN
        : Number(presentationCalibration.lowered)
  if (!Number.isFinite(raisedBound) && !Number.isFinite(loweredBound)) return clampedPresentationPosition
  const effectiveRaisedBound = Number.isFinite(raisedBound) ? raisedBound : 0,
    effectiveLoweredBound = Number.isFinite(loweredBound) ? loweredBound : 100
  return Math.abs(effectiveLoweredBound - effectiveRaisedBound) < 0.5
    ? clampedPresentationPosition
    : Math.max(
        0,
        Math.min(
          100,
          ((effectiveLoweredBound - clampedPresentationPosition) / (effectiveLoweredBound - effectiveRaisedBound)) *
            100,
        ),
      )
}
export function airerPresentationPositionForState(
  statePresentationPosition: any,
  stateEntityState: any,
  stateCalibration: Record<string, any> = {},
  isStateReversed = false,
) {
  const statePhysicalCoverState = physicalCoverState(stateEntityState, isStateReversed)
  return statePhysicalCoverState === 'open'
    ? 100
    : statePhysicalCoverState === 'closed'
      ? 0
      : airerPresentationPosition(statePresentationPosition, stateCalibration)
}
export function airerReportedPosition(
  stateCoverEntity: any,
  attributeCoverEntity: any,
  reportedCalibration: AirerPositionCalibration = {},
) {
  const entityStatePosition = Number(stateCoverEntity?.state),
    attributeCurrentPosition = Number(attributeCoverEntity?.attributes?.current_position),
    hasRaisedCalibration =
      reportedCalibration.raised !== null &&
      reportedCalibration.raised !== undefined &&
      Number.isFinite(Number(reportedCalibration.raised)),
    hasLoweredCalibration =
      reportedCalibration.lowered !== null &&
      reportedCalibration.lowered !== undefined &&
      Number.isFinite(Number(reportedCalibration.lowered))
  return hasRaisedCalibration &&
    hasLoweredCalibration &&
    Math.abs(Number(reportedCalibration.lowered) - Number(reportedCalibration.raised)) >= 0.5 &&
    Number.isFinite(entityStatePosition)
    ? entityStatePosition
    : Number.isFinite(attributeCurrentPosition)
      ? attributeCurrentPosition
      : entityStatePosition
}
export function airerDevicePosition(deviceRawPosition: any, deviceCalibration: AirerPositionCalibration = {}) {
  const clampedDevicePosition = Math.max(0, Math.min(100, Number(deviceRawPosition) || 0)),
    deviceCommandRaised =
      deviceCalibration.commandRaised === null || deviceCalibration.commandRaised === undefined
        ? Number(deviceCalibration.raised)
        : Number(deviceCalibration.commandRaised),
    deviceCommandLowered =
      deviceCalibration.commandLowered === null || deviceCalibration.commandLowered === undefined
        ? Number(deviceCalibration.lowered)
        : Number(deviceCalibration.commandLowered)
  if (
    !Number.isFinite(deviceCommandRaised) ||
    !Number.isFinite(deviceCommandLowered) ||
    Math.abs(deviceCommandLowered - deviceCommandRaised) < 0.5
  )
    return clampedDevicePosition
  const deviceRaisedBound = deviceCommandRaised,
    deviceLoweredBound = deviceCommandLowered
  return deviceLoweredBound - (clampedDevicePosition / 100) * (deviceLoweredBound - deviceRaisedBound)
}
const waterHeaterControlDomains = new Set(['switch', 'select', 'number', 'button'])
export function relatedWaterHeaterEntities(waterHeaterEntityByEntityId: any, waterHeaterSourceEntityId: any) {
  const waterHeaterSourceEntity = waterHeaterEntityByEntityId.get(waterHeaterSourceEntityId)
  if (!waterHeaterSourceEntity?.deviceId) return []
  const waterHeaterDomainOrder = new Map([
    ['switch', 0],
    ['select', 1],
    ['number', 2],
    ['button', 3],
  ])
  return [...waterHeaterEntityByEntityId.values()]
    .filter(
      (waterHeaterCandidate) =>
        waterHeaterCandidate.entityId !== waterHeaterSourceEntityId &&
        waterHeaterCandidate.deviceId === waterHeaterSourceEntity.deviceId &&
        waterHeaterControlDomains.has(String(waterHeaterCandidate.domain || '')) &&
        entityMetadataIsAvailable(waterHeaterCandidate),
    )
    .sort(
      (leftWaterHeaterEntity, rightWaterHeaterEntity) =>
        (waterHeaterDomainOrder.get(leftWaterHeaterEntity.domain) ?? 99) -
          (waterHeaterDomainOrder.get(rightWaterHeaterEntity.domain) ?? 99) ||
        String(leftWaterHeaterEntity.entityId || '').localeCompare(String(rightWaterHeaterEntity.entityId || '')),
    )
}
export function waterHeaterRelatedEntityLabel(waterHeaterComponent: any, waterHeaterRelatedEntity: any) {
  let relatedEntityLabel = String(waterHeaterRelatedEntity?.name || waterHeaterRelatedEntity?.originalName || '')
    .replace(/\s+/g, ' ')
    .trim()
  const componentNameVariants = [
    ...new Set(
      [waterHeaterComponent?.originalName, waterHeaterComponent?.name]
        .map((componentName) =>
          String(componentName || '')
            .replace(/\s+/g, ' ')
            .trim(),
        )
        .filter(Boolean),
    ),
  ].sort((leftNameVariant, rightNameVariant) => rightNameVariant.length - leftNameVariant.length)
  for (const nameVariant of componentNameVariants)
    for (; relatedEntityLabel !== nameVariant && relatedEntityLabel.startsWith(nameVariant + ' '); )
      relatedEntityLabel = relatedEntityLabel.slice(nameVariant.length).trim()
  // 兜底只给通类文案：实体 ID 末段（`xxx_1nni…`）对用户没有语义。
  return relatedEntityLabel || '扩展功能'
}
export function relatedCoverMotorReverseEntity(reverseEntityByEntityId: any, reverseSourceEntityId: any) {
  const reverseSourceEntity = reverseEntityByEntityId.get(reverseSourceEntityId)
  return (
    (reverseSourceEntity?.deviceId &&
      [...reverseEntityByEntityId.values()].find(
        (reverseCandidate) =>
          reverseCandidate.deviceId === reverseSourceEntity.deviceId &&
          ['switch', 'select'].includes(String(reverseCandidate.domain || '')) &&
          /motor_reverse|电机反向/i.test((reverseCandidate.entityId || '') + ' ' + (reverseCandidate.name || '')) &&
          entityMetadataIsAvailable(reverseCandidate),
      )) ||
    null
  )
}
export function coverMotorIsReversedForComponent(
  motorComponent: any,

  _motorDeviceById: any,
  _motorComponentByEntityId: any,
  _motorComponentEntityId2: any,
) {
  const coverMotorDirection = motorComponent?.properties?.coverMotorDirection
  return coverMotorDirection === 'normal' ? false : coverMotorDirection === 'reversed'
}
export function physicalCoverState(physicalStateText: any, isMotorReversed = false) {
  const rawPhysicalState = String(physicalStateText || '')
  return (
    (isMotorReversed &&
      {
        open: 'closed',
        closed: 'open',
        opening: 'closing',
        closing: 'opening',
      }[rawPhysicalState]) ||
    rawPhysicalState
  )
}
export function coverPresentationState(dreamEntityState: any, isDreamReversed = false) {
  const dreamStateData = dreamEntityState?.newState || dreamEntityState || {},
    dreamPhysicalState = physicalCoverState(dreamStateData.state, isDreamReversed)
  if (dreamPhysicalState === 'opening' || dreamPhysicalState === 'closing') return dreamPhysicalState
  const dreamPositionValue = airerPositionFromState(dreamStateData)
  return dreamPositionValue === null
    ? dreamPhysicalState
    : (isDreamReversed ? 100 - dreamPositionValue : dreamPositionValue) <= POSITION_TOLERANCE_PERCENT
      ? 'closed'
      : 'open'
}
function resolvePhysicalCoverState(physicalEntityState: any, isPhysicalReversed = false) {
  const physicalStateData = physicalEntityState?.newState || physicalEntityState || {}
  return physicalCoverState(physicalStateData.state, isPhysicalReversed)
}
export function dreamCurtainBladeLabel(bladeRawPosition: any) {
  const bladeClampedPosition = Math.max(0, Math.min(100, Number(bladeRawPosition) || 0))
  return bladeClampedPosition <= POSITION_TOLERANCE_PERCENT
    ? '正向闭合'
    : bladeClampedPosition >= 100 - POSITION_TOLERANCE_PERCENT
      ? '反向闭合'
      : Math.abs(bladeClampedPosition - 50) <= 2
        ? '90°打开'
        : Math.round(bladeClampedPosition * 1.8) + '°'
}
export function dreamCurtainStatusText(curtainStateText: any, curtainBladePosition: any, isCurtainReversed = false) {
  const curtainPhysicalState = physicalCoverState(curtainStateText, isCurtainReversed)
  return (
    '整体：' +
    ({
      open: '开启',
      closed: '关闭',
      opening: '正在开启',
      closing: '正在关闭',
    }[curtainPhysicalState] || '未知') +
    ' · 叶片：' +
    dreamCurtainBladeLabel(curtainBladePosition)
  )
}
export function dreamCurtainStatusFromRetraction(
  isCurtainRetracted: any,
  isCurtainInMotion: any,
  motionBladePosition: any,
) {
  return (
    '整体：' +
    (isCurtainInMotion ? (isCurtainRetracted ? '正在开启' : '正在关闭') : isCurtainRetracted ? '开启' : '关闭') +
    ' · 叶片：' +
    dreamCurtainBladeLabel(motionBladePosition)
  )
}
export function dreamCurtainIsRetracted(retractionStateText: any, isRetractionReversed = false) {
  const retractionPhysicalState = physicalCoverState(retractionStateText, isRetractionReversed)
  return retractionPhysicalState === 'open' || retractionPhysicalState === 'opening'
}
export function dreamCurtainToggleService(
  isRetractedForToggle: any,
  openCurtainService: any,
  closeCurtainService: any,
) {
  return isRetractedForToggle ? closeCurtainService : openCurtainService
}
export function coverToggleServiceForComponent(
  toggleComponent: any,
  toggleDeviceById: any,
  toggleEntityByEntityId: any,
  toggleEntityId: any,
) {
  const toggleCoverState = toggleEntityByEntityId.get(toggleEntityId),
    toggleMotorReversed = coverMotorIsReversedForComponent(
      toggleComponent,
      toggleDeviceById,
      toggleEntityByEntityId,
      toggleEntityId,
    ),
    togglePresentationState = coverComponentIsDream(toggleComponent, toggleEntityId, toggleCoverState, toggleDeviceById)
      ? resolvePhysicalCoverState(toggleCoverState, toggleMotorReversed)
      : coverPresentationState(toggleCoverState, toggleMotorReversed)
  return togglePresentationState === 'open' || togglePresentationState === 'opening'
    ? toggleMotorReversed
      ? 'open_cover'
      : 'close_cover'
    : toggleMotorReversed
      ? 'close_cover'
      : 'open_cover'
}
