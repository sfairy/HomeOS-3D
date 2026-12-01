import { airflowLayerGeometry as airflowLayerGeometry2 } from './geometry/transform-geometry'
import {
  coverComponentIsDream as coverComponentIsDream2,
  iconButtonEffectLightVisualAwaiting as iconButtonEffectLightVisualAwaiting2,
  renderAirConditionerAirflowLayer as renderAirConditionerAirflowLayer2,
  renderRegisteredComponent as renderRegisteredComponent2,
  vacuumMapImageSource as vacuumMapImageSource2,
} from './registry/index'
import {
  coverMotorIsReversedForComponent as coverMotorIsReversedForComponent2,
  coverToggleServiceForComponent as coverToggleServiceForComponent2,
  relatedAirerCurrentPositionSensor as relatedAirerCurrentPositionSensor2,
  relatedAirerLightEntity as relatedAirerLightEntity2,
  relatedAirerMotorActionEntities as relatedAirerMotorActionEntities2,
  relatedAirerMotorSpeedSensor as relatedAirerMotorSpeedSensor2,
  relatedAirerPositionNumberEntity as relatedAirerPositionNumberEntity2,
  relatedCoverMotorReverseEntity as relatedCoverMotorReverseEntity2,
  relatedDeviceDomainEntity as relatedDeviceDomainEntity2,
  relatedDeviceEntity as relatedDeviceEntity2,
  relatedWaterHeaterEntities as relatedWaterHeaterEntities2,
  runtimeCoverStateIsActive as runtimeCoverStateIsActive2,
  runtimeEntityStateIsActive as runtimeEntityStateIsActive2,
} from './controls/cover-runtime'
import {
  componentHostZIndex as componentHostZIndex2,
  effectFadeDuration as effectFadeDuration2,
} from './geometry/effect-geometry'
import {
  entityPowerIsOn as entityPowerIsOn2,
  entityToggleCommand as entityToggleCommand2,
  optimisticToggleState as optimisticToggleState2,
} from './entity-power'
import { PanelRenderer } from './panel-renderer'
import { ComponentPayload } from './renderer-types'
import { randomUUID } from '@/kernel/core/random-uuid'
import { componentSupportsAction, isDocumentHidden, maxRuntimeEntitySubscriptions } from './renderer-helpers'
import { isVirtualEntityId as isVirtualEntityId2 } from '../shared/virtual-entities'
import { interaction3dControlTimeout } from '../shared/util/control-timeout'
import { EVENT_LOG_WALL_AUTO_ENTITY_LIMIT, isEventLogWallDomain } from './controls/event-log-runtime'
import {
  collectComponents as collectComponents2,
  collectEntityIds as collectEntityIds2,
  lineChartRuntimeStateNeedsHydration as lineChartRuntimeStateNeedsHydration2,
  syncedLineChartProperties as syncedLineChartProperties2,
} from './panel-document'
import {
  entityMetadataIsAvailable as entityMetadataIsAvailable2,
  relatedVacuumBatteryEntity as relatedVacuumBatteryEntity2,
  relatedVacuumStatusEntities as relatedVacuumStatusEntities2,
  vacuumMapAvailable as vacuumMapAvailable2,
} from '@/studio/shared/device'
import { navigateInShell } from '@/studio/platform/shell-navigation'
import { presenceMotionEventConfig as presenceMotionEventConfig2 } from '@/studio/panel-renderer/controls/presence-runtime'
import { isOlderFrameTimestamp } from '@/domain/entity/state'
import {
  HISTORY_FETCH_TIMEOUT_MS as HISTORY_FETCH_TIMEOUT_MS2,
  cacheHistorySeries as cacheHistorySeries2,
  historyRequestStillRelevant as historyRequestStillRelevant2,
  historySeriesCacheKey as historySeriesCacheKey2,
} from './panel-caches'
import { createSceneActionRequests } from './scene-mode'

/**
 * 实体「恢复可用」检测（修复：实体恢复后折线图仍停在旧数据）。
 *
 * 问题根因是**缓存与退避都不会因为「实体又活了」而复位**：
 *
 * 1. `historySeriesCache` 里的旧点还在，取用时按 `fetchedAt + interval` 判定「还新鲜」，
 * 于是恢复后第一次刷新仍然拿到停机前的数据；
 * 2. `EntityRequestPolicy` 会把 404 / 410 之类判成永久屏蔽（`nextAt = Infinity`），
 * HA 那边实体重建后，这边永远不再请求；
 * 3. 重试计数 `historyRetryAttempt` 到上限后停在原地，需要外部把它清零。
 *
 * 所以恢复判定必须发生在**状态流**这一层：只有这里同时知道「上一帧不可用、这一帧可用」。
 * 判定为恢复时做三件事 —— 清该实体历史缓存、解除请求屏蔽、重置重试计数 —— 然后
 * 合并成一次历史刷新（同一批恢复的实体不该各刷一遍）。
 */

/** 结构类型：只声明本模块真正读写的字段，避免把 PanelRenderer 拖成依赖。 */
export type HistoryRecoveryTarget = {
  historySeries: Map<unknown, unknown>
  historySeriesCache: Map<string, unknown>
  historyRequestPolicy: { success(entityId: string): void }
  historyRetryAttempt: number
}

const availabilityByOwner = new WeakMap<object, Map<string, boolean>>()
const pendingByOwner = new WeakMap<object, Set<string>>()
const timerByOwner = new WeakMap<object, ReturnType<typeof setTimeout>>()

/** 这批恢复合并成一次刷新的等待时间：足够让同一批快照里的实体都处理完。 */
const RECOVERY_REFRESH_DELAY_MS = 300

/**
 * 实体是否「真的可用」。
 *
 * 与 `lineChartRuntimeStateNeedsHydration` 同口径，但**不**把 `0` / `off` 当成不可用：
 * 灯关着、电量为 0 都是正常状态，恢复判定只关心 unknown / unavailable / none。
 */
export function entityIsAvailable(state: unknown): boolean {
  if (!state || typeof state !== 'object') return false
  const resolved = (state as { newState?: unknown }).newState || state
  if (!resolved || typeof resolved !== 'object') return false
  const record = resolved as { available?: unknown; state?: unknown }
  if (record.available === false) return false
  const value = String(record.state ?? '')
    .trim()
    .toLowerCase()
  return value !== '' && !['unknown', 'unavailable', 'none', 'null'].includes(value)
}

function availabilityMap(owner: object): Map<string, boolean> {
  const existing = availabilityByOwner.get(owner)
  if (existing) return existing
  const created = new Map<string, boolean>()
  availabilityByOwner.set(owner, created)
  return created
}

/** 删掉该实体的历史缓存（`historySeries` 单条 + `historySeriesCache` 全部窗口）。 */
function invalidateHistory(target: HistoryRecoveryTarget, entityId: string): void {
  target.historySeries.delete(entityId)
  const prefix = `${entityId}:`
  for (const key of [...target.historySeriesCache.keys()]) {
    if (key.startsWith(prefix)) target.historySeriesCache.delete(key)
  }
}

/**
 * 记下这次可用性；**只在「上次不可用 → 这次可用」**时返回 true。
 *
 * 首次观测不算恢复（`before` 是 undefined）：否则页面初次加载就会清一遍缓存，
 * 把「打开即命中缓存」这个正常收益丢掉。
 */
export function noteEntityAvailability(owner: object, entityId: string, state: unknown): boolean {
  const map = availabilityMap(owner)
  const available = entityIsAvailable(state)
  const before = map.get(entityId)
  map.set(entityId, available)
  return before === false && available
}

/**
 * 处理一次恢复：清缓存、解除屏蔽、重置退避，并合并调度一次历史刷新。
 *
 * @param refresh 触发历史刷新（通常是 `refreshHistorySeries` 的绑定版本）
 */
export function handleEntityRecovered(
  owner: object,
  entityId: string,
  target: HistoryRecoveryTarget,
  refresh: () => void,
): void {
  invalidateHistory(target, entityId)
  target.historyRequestPolicy.success(entityId)
  // 退避计数必须清零：否则「连续失败 4 次后永久不再重试」会让恢复后的图表永远停在旧数据。
  target.historyRetryAttempt = 0
  const pending = pendingByOwner.get(owner) ?? new Set<string>()
  pendingByOwner.set(owner, pending)
  pending.add(entityId)
  if (timerByOwner.has(owner)) return
  timerByOwner.set(
    owner,
    setTimeout(() => {
      timerByOwner.delete(owner)
      pendingByOwner.delete(owner)
      refresh()
    }, RECOVERY_REFRESH_DELAY_MS),
  )
}

/** 断开连接 / 销毁时清理：不清会让同一批实体在下次连接里被误判成「恢复」。 */
export function resetEntityRecovery(owner: object): void {
  availabilityByOwner.delete(owner)
  pendingByOwner.delete(owner)
  const timer = timerByOwner.get(owner)
  if (timer !== undefined) clearTimeout(timer)
  timerByOwner.delete(owner)
}

export function optimisticStateIsConfirmed(self: PanelRenderer, optimisticEntityId: any, optimisticInputPayload: any) {
  const pendingOptimisticState = self.pendingOptimisticStates.get(String(optimisticEntityId || ''))
  if (!pendingOptimisticState) return true
  if (Date.now() >= pendingOptimisticState.expiresAt)
    return (self.pendingOptimisticStates.delete(String(optimisticEntityId || '')), true)
  const matchingEffectComponent = [...self.componentRecords.values()].find((effectComponentRecord) => {
    const componentEntityIdValue = effectComponentRecord.bindings?.entity?.entityId
    return (
      componentEntityIdValue &&
      self.powerEntityId(effectComponentRecord, componentEntityIdValue) === String(optimisticEntityId)
    )
  })
  return entityPowerIsOn2(
    String(optimisticEntityId || ''),
    optimisticInputPayload?.newState || optimisticInputPayload,
    matchingEffectComponent || {},
  ) === pendingOptimisticState.desiredActive
    ? pendingOptimisticState.desiredActive === true &&
      matchingEffectComponent?.type === 'icon-button-effect' &&
      iconButtonEffectLightVisualAwaiting2(matchingEffectComponent, {
        states: new Map([
          [String(optimisticEntityId || ''), optimisticInputPayload?.newState || optimisticInputPayload],
        ]),
      })
      ? false
      : (self.rememberLightVisualState?.(optimisticEntityId, optimisticInputPayload),
        self.pendingOptimisticStates.delete(String(optimisticEntityId || '')),
        true)
    : false
}
export function updateOptimisticToggleVisuals(
  self: PanelRenderer,
  optimisticToggleEntityId: any,
  componentIdFilterSet: any = null,
) {
  for (const [optimisticComponentId, optimisticComponentRecord] of self.componentRecords) {
    const optimisticEntityIdValue = optimisticComponentRecord.bindings?.entity?.entityId,
      powerEntityId3 = optimisticEntityIdValue
        ? self.powerEntityId(optimisticComponentRecord, optimisticEntityIdValue)
        : ''
    if (
      !optimisticEntityIdValue ||
      (componentIdFilterSet
        ? !componentIdFilterSet.has(optimisticComponentId)
        : powerEntityId3 !== optimisticToggleEntityId)
    )
      continue
    if (optimisticComponentRecord.type === 'scene-mode') {
      self.componentHosts
        .get(optimisticComponentId)
        ?.querySelector('.hb-scene-mode')
        ?.sceneModeController?.update(
          self.states.get(optimisticEntityIdValue),
          self.componentPreviewStates.get(optimisticComponentId) || 'auto',
        )
      continue
    }
    if (
      !['icon-button-effect', 'icon-button', 'device-button', 'navigation-button', 'air-conditioner'].includes(
        optimisticComponentRecord.type,
      )
    )
      continue
    const optimisticEntityState = self.states.get(powerEntityId3),
      startsWith = String(powerEntityId3 || '').startsWith('cover.'),
      isCoverDream =
        startsWith &&
        coverComponentIsDream2(optimisticComponentRecord, powerEntityId3, optimisticEntityState, self.entityMetadata),
      runtimePowerComponent = self.runtimePowerComponent(optimisticComponentRecord, optimisticEntityIdValue),
      isActiveStateDesired = startsWith
        ? isCoverDream
          ? runtimeEntityStateIsActive2(optimisticEntityState)
          : runtimeCoverStateIsActive2(optimisticEntityState)
        : entityPowerIsOn2(powerEntityId3, optimisticEntityState, runtimePowerComponent),
      previewStateText = self.componentPreviewStates.get(optimisticComponentId) || 'auto',
      isStateOptimistic =
        previewStateText === 'on'
          ? true
          : previewStateText === 'off'
            ? false
            : startsWith &&
                coverMotorIsReversedForComponent2(
                  optimisticComponentRecord,
                  self.entityMetadata,
                  self.states,
                  powerEntityId3,
                )
              ? !isActiveStateDesired
              : isActiveStateDesired,
      optimisticHostElement = self.componentHosts.get(optimisticComponentId)
    if (
      (self.cleanupRenderedComponent(optimisticComponentId),
      optimisticHostElement && optimisticComponentRecord.type === 'icon-button-effect')
    ) {
      const existingEffectLayerElement = optimisticHostElement.querySelector(':scope > .hb-icon-button-effect'),
        effectLayerRenderOptions = {
          document: self.document,
          page: self.page,
          states: self.states,
          history: self.historySeries,
          entityMetadata: self.entityMetadata,
          deviceMetadata: self.deviceMetadata,
          entityTranslations: self.entityTranslations,
          renderNamespace: self.renderNamespace,
          editable: !!self.options.editable,
          editorWorkspace: self.options.editorWorkspace === true,
          liveMedia: self.options.liveMedia !== false,
          previewState: self.componentPreviewStates.get(optimisticComponentId) || 'auto',
          isIconVisible: (iconVisibilityEntityKey: any) => self.iconVisibilityState(iconVisibilityEntityKey),
          navigate: (navigationPathValue: any) => self.navigate(navigationPathValue),
          invalidate: () => self.updateOptimisticToggleVisuals('', new Set([optimisticComponentId])),
          cleanup: (effectCleanupCallback: any) =>
            self.registerComponentCleanup(optimisticComponentId, effectCleanupCallback),
        },
        newEffectLayerElement = renderRegisteredComponent2(runtimePowerComponent, effectLayerRenderOptions),
        effectCanvasScale = Number(self.document.canvas.componentScale || 1)
      effectCanvasScale !== 1 &&
        ((newEffectLayerElement.style.width = 100 / effectCanvasScale + '%'),
        (newEffectLayerElement.style.height = 100 / effectCanvasScale + '%'),
        (newEffectLayerElement.style.transform = 'scale(' + effectCanvasScale + ')'),
        (newEffectLayerElement.style.transformOrigin = 'top left')),
        existingEffectLayerElement
          ? existingEffectLayerElement.replaceWith(newEffectLayerElement)
          : optimisticHostElement.prepend(newEffectLayerElement)
    }
    if (
      optimisticHostElement &&
      ['icon-button', 'device-button', 'navigation-button'].includes(optimisticComponentRecord.type)
    ) {
      const existingConditionerElement =
          optimisticComponentRecord.type === 'navigation-button'
            ? optimisticHostElement.querySelector(':scope > .hb-navigation-button')
            : optimisticHostElement.querySelector(':scope > .hb-icon-button'),
        conditionerRenderOptions = {
          document: self.document,
          page: self.page,
          states: self.states,
          history: self.historySeries,
          entityMetadata: self.entityMetadata,
          deviceMetadata: self.deviceMetadata,
          entityTranslations: self.entityTranslations,
          renderNamespace: self.renderNamespace,
          editable: !!self.options.editable,
          editorWorkspace: self.options.editorWorkspace === true,
          liveMedia: self.options.liveMedia !== false,
          previewState: self.componentPreviewStates.get(optimisticComponentId) || 'auto',
          isIconVisible: (conditionerIconEntityId: any) => self.iconVisibilityState(conditionerIconEntityId),
          navigate: (conditionerNavigationPath: any) => self.navigate(conditionerNavigationPath),
          invalidate: () => self.updateOptimisticToggleVisuals('', new Set([optimisticComponentId])),
          cleanup: (conditionerCleanupCallback: any) =>
            self.registerComponentCleanup(optimisticComponentId, conditionerCleanupCallback),
        },
        newConditionerElement = renderRegisteredComponent2(runtimePowerComponent, conditionerRenderOptions),
        conditionerCanvasScale = Number(self.document.canvas.componentScale || 1)
      if (
        (conditionerCanvasScale !== 1 &&
          ((newConditionerElement.style.width = 100 / conditionerCanvasScale + '%'),
          (newConditionerElement.style.height = 100 / conditionerCanvasScale + '%'),
          (newConditionerElement.style.transform = 'scale(' + conditionerCanvasScale + ')'),
          (newConditionerElement.style.transformOrigin = 'top left')),
        existingConditionerElement
          ? existingConditionerElement.replaceWith(newConditionerElement)
          : optimisticHostElement.prepend(newConditionerElement),
        optimisticComponentRecord.type === 'device-button')
      ) {
        const conditionerActionHitboxElement = optimisticHostElement.querySelector(':scope > .hb-runtime-action-hitbox')
        conditionerActionHitboxElement &&
          (conditionerActionHitboxElement.hidden = !self.updateDeviceButtonSelectionBounds(
            optimisticHostElement,
            optimisticComponentRecord,
            conditionerActionHitboxElement,
          ))
      }
    }
    if (optimisticHostElement && optimisticComponentRecord.type === 'air-conditioner') {
      const airflowRenderOptions = {
          document: self.document,
          page: self.page,
          states: self.states,
          history: self.historySeries,
          entityMetadata: self.entityMetadata,
          deviceMetadata: self.deviceMetadata,
          entityTranslations: self.entityTranslations,
          renderNamespace: self.renderNamespace,
          editable: !!self.options.editable,
          editorWorkspace: self.options.editorWorkspace === true,
          liveMedia: self.options.liveMedia !== false,
          previewState: self.componentPreviewStates.get(optimisticComponentId) || 'auto',
          isIconVisible: (airflowIconEntityId: any) => self.iconVisibilityState(airflowIconEntityId),
          navigate: (airflowNavigationPath: any) => self.navigate(airflowNavigationPath),
          invalidate: () => self.updateOptimisticToggleVisuals('', new Set([optimisticComponentId])),
          cleanup: (airflowCleanupCallback: any) =>
            self.registerComponentCleanup(optimisticComponentId, airflowCleanupCallback),
        },
        existingAirflowElement = optimisticHostElement.querySelector(':scope > .hb-air-conditioner'),
        newAirflowElement = renderRegisteredComponent2(runtimePowerComponent, airflowRenderOptions),
        airflowCanvasScale = Number(self.document.canvas.componentScale || 1)
      airflowCanvasScale !== 1 &&
        ((newAirflowElement.style.width = 100 / airflowCanvasScale + '%'),
        (newAirflowElement.style.height = 100 / airflowCanvasScale + '%'),
        (newAirflowElement.style.transform = 'scale(' + airflowCanvasScale + ')'),
        (newAirflowElement.style.transformOrigin = 'top left')),
        existingAirflowElement
          ? existingAirflowElement.replaceWith(newAirflowElement)
          : optimisticHostElement.prepend(newAirflowElement),
        self.componentAirflowLayers.get(optimisticComponentId)?.remove(),
        self.componentAirflowLayers.delete(optimisticComponentId)
      const airflowLayerElement = renderAirConditionerAirflowLayer2(runtimePowerComponent, airflowRenderOptions)
      if (airflowLayerElement) {
        const isAirflowGrouped = optimisticHostElement.parentElement !== self.canvas,
          airflowGeometry = airflowLayerGeometry2(optimisticComponentRecord, {
            grouped: isAirflowGrouped,
          }),
          airflowZIndex = Number(
            optimisticHostElement.style.getPropertyValue('--hb-component-z') ||
              optimisticComponentRecord.position?.zIndex ||
              1,
          )
        ;(airflowLayerElement.dataset.airflowFor = optimisticComponentId),
          (airflowLayerElement.hidden = optimisticComponentRecord.style?.visible === false),
          Object.assign(airflowLayerElement.style, {
            left: airflowGeometry.left + 'px',
            top: airflowGeometry.top + 'px',
            width: airflowGeometry.width + 'px',
            height: airflowGeometry.height + 'px',
            zIndex: String(airflowZIndex),
            transform: 'rotate(' + airflowGeometry.rotation + 'deg) scale(' + airflowGeometry.scale + ')',
          }),
          isAirflowGrouped
            ? optimisticHostElement.append(airflowLayerElement)
            : self.canvas.insertBefore(airflowLayerElement, optimisticHostElement),
          self.componentAirflowLayers.set(optimisticComponentId, airflowLayerElement),
          self.options.editable &&
            self.selectedComponentIds.size === 1 &&
            self.selectedComponentId === optimisticComponentId &&
            self.componentSelectionLayers.get(optimisticComponentId) === 'airflow' &&
            self.syncSelection()
      }
    }
    if (optimisticComponentRecord.type !== 'icon-button-effect') continue
    const componentEffectLayerElement = self.componentEffectLayers.get(optimisticComponentId)
    self.syncEffectLayerLightVisual(optimisticComponentRecord, componentEffectLayerElement),
      self.setEffectLayerActive(
        componentEffectLayerElement,
        isStateOptimistic,
        effectFadeDuration2(optimisticComponentRecord),
      )
  }
}
export function applyOptimisticToggle(
  self: PanelRenderer,
  optimisticToggleTarget: any,
  optimisticComponent: any = null,
) {
  const optimisticEntityIdString = optimisticToggleTarget,
    powerEntityId4 = self.powerEntityId(optimisticComponent, optimisticEntityIdString),
    optimisticStateRecord = self.states.get(powerEntityId4),
    optimisticStatePayload = optimisticStateRecord?.newState ||
      optimisticStateRecord || {
        entityId: powerEntityId4,
        attributes: {} as Record<string, any>,
      },
    startsWith2 = String(powerEntityId4 || '').startsWith('cover.'),
    isDreamCover =
      startsWith2 &&
      coverComponentIsDream2(optimisticComponent, powerEntityId4, optimisticStateRecord, self.entityMetadata),
    runtimePowerComponent2 = self.runtimePowerComponent(optimisticComponent, optimisticEntityIdString),
    isCoverOpen = !(startsWith2
      ? isDreamCover
        ? runtimeEntityStateIsActive2(optimisticStateRecord)
        : runtimeCoverStateIsActive2(optimisticStateRecord)
      : entityPowerIsOn2(powerEntityId4, optimisticStateRecord, runtimePowerComponent2)),
    coverTogglePayload = startsWith2
      ? {
          ...optimisticStatePayload,
          state: isCoverOpen ? 'open' : 'closed',
          ...(isDreamCover
            ? {}
            : {
                attributes: {
                  ...(optimisticStatePayload.attributes || {}),
                  current_position: isCoverOpen ? 100 : 0,
                },
              }),
        }
      : optimisticToggleState2(powerEntityId4, optimisticStatePayload, runtimePowerComponent2)
  if (isCoverOpen && String(powerEntityId4 || '').startsWith('light.')) {
    const cachedLightVisualState = self.cachedLightVisualState(powerEntityId4)
    cachedLightVisualState?.attributes &&
      (coverTogglePayload.attributes = {
        ...(coverTogglePayload.attributes || {}),
        ...cachedLightVisualState.attributes,
      })
  }
  const confirmedOptimisticState = optimisticStateRecord?.newState
      ? {
          ...optimisticStateRecord,
          newState: coverTogglePayload,
        }
      : coverTogglePayload,
    optimisticEntityKey = String(powerEntityId4 || ''),
    optimisticPendingRecord = {
      desiredActive: isCoverOpen,
      expiresAt: Date.now() + 8000,
    }
  self.pendingOptimisticStates.set(optimisticEntityKey, optimisticPendingRecord)
  const optimisticTimeoutId = window.setTimeout(() => {
    self.pendingOptimisticStates.get(optimisticEntityKey) === optimisticPendingRecord &&
      (self.pendingOptimisticStates.delete(optimisticEntityKey),
      self.states.get(powerEntityId4) === confirmedOptimisticState &&
        (optimisticStateRecord === undefined
          ? self.states.delete(powerEntityId4)
          : self.states.set(powerEntityId4, optimisticStateRecord),
        self.updateOptimisticToggleVisuals(powerEntityId4)))
  }, 8000)
  return (
    self.states.set(powerEntityId4, confirmedOptimisticState),
    self.updateOptimisticToggleVisuals(powerEntityId4),
    () => {
      window.clearTimeout(optimisticTimeoutId),
        self.pendingOptimisticStates.get(optimisticEntityKey) === optimisticPendingRecord &&
          self.pendingOptimisticStates.delete(optimisticEntityKey),
        self.states.get(powerEntityId4) === confirmedOptimisticState &&
          (optimisticStateRecord === undefined
            ? self.states.delete(powerEntityId4)
            : self.states.set(powerEntityId4, optimisticStateRecord),
          self.updateOptimisticToggleVisuals(powerEntityId4))
    }
  )
}

export function bindRuntimeActions(self: PanelRenderer, actionHostElement: any, actionOptions: any) {
  let tapTimeoutId: any = null,
    holdTimeoutId: any = null,
    moveTimeoutId: any = null,
    hasLongPressed = false,
    activePointerRecord: any = null,
    lastTapRecord: any = null,
    tapCooldownUntil = 0,
    optimisticRollbackHandler: any = null,
    optimisticPreviousState: any
  const tap = componentSupportsAction(actionOptions, actionOptions.actions?.tap) ? actionOptions.actions.tap : null,
    doubleTap = componentSupportsAction(actionOptions, actionOptions.actions?.doubleTap)
      ? actionOptions.actions.doubleTap
      : null,
    hold = componentSupportsAction(actionOptions, actionOptions.actions?.hold) ? actionOptions.actions.hold : null,
    hasTapAction = !!(tap?.type && tap.type !== 'none'),
    hasDoubleTapAction = !!(doubleTap?.type && doubleTap.type !== 'none'),
    hasHoldAction = !!(hold?.type && hold.type !== 'none'),
    resetTapState = () => {
      if (optimisticRollbackHandler || tap?.type !== 'toggle') return
      const bindingEntityId = actionOptions.bindings?.entity?.entityId
      bindingEntityId &&
        !isVirtualEntityId2(bindingEntityId) &&
        ((optimisticPreviousState = self.states.get(self.powerEntityId(actionOptions, bindingEntityId))),
        (optimisticRollbackHandler = self.applyOptimisticToggle(bindingEntityId, actionOptions)))
    },
    clearTapTimers = () => {
      optimisticRollbackHandler?.(), (optimisticRollbackHandler = null), (optimisticPreviousState = undefined)
    },
    resetPointerState = () => {
      const rollbackHandler = optimisticRollbackHandler,
        previousEntityState = optimisticPreviousState
      ;(optimisticRollbackHandler = null),
        (optimisticPreviousState = undefined),
        hasTapAction &&
          self.runAction(actionOptions, tap, {
            optimisticAlreadyApplied: !!rollbackHandler,
            optimisticRollback: rollbackHandler,
            optimisticPreviousState: previousEntityState,
          })
    }
  // A3：键盘激活（Enter / Space）复用 click 的二择语义，避免与 pointer click 双触发。
  // 只有 role=button + 可聚焦（tabIndex>=0）的宿主才绑定，普通组件容器仍走 pointer。
  const isKeyboardActionHost = () =>
      actionHostElement.getAttribute('role') === 'button' && actionHostElement.tabIndex >= 0,
    activateActionByKeyboard = () => {
      hasDoubleTapAction
        ? (resetTapState(),
          window.clearTimeout(tapTimeoutId),
          (tapTimeoutId = window.setTimeout(() => {
            resetPointerState()
          }, 180)))
        : hasTapAction
          ? self.runAction(actionOptions, tap)
          : hasHoldAction && self.runAction(actionOptions, hold)
    },
    handleKeyboardActivation = (keyboardEvent: any) => {
      keyboardEvent.repeat ||
        keyboardEvent.target !== actionHostElement ||
        !isKeyboardActionHost() ||
        (keyboardEvent.key !== 'Enter' && keyboardEvent.key !== ' ' && keyboardEvent.key !== 'Spacebar') ||
        (keyboardEvent.preventDefault(),
        keyboardEvent.stopPropagation(),
        (hasLongPressed = false),
        activateActionByKeyboard())
    }
  ;(actionHostElement.style.touchAction = 'manipulation'),
    actionHostElement.addEventListener('contextmenu', (menuPointerEvent: any) => menuPointerEvent.preventDefault()),
    actionHostElement.addEventListener('selectstart', (selectStartEvent: any) => selectStartEvent.preventDefault()),
    actionHostElement.addEventListener('dragstart', (dragStartEvent: any) => dragStartEvent.preventDefault()),
    actionHostElement.addEventListener('pointerdown', (pointerDownEvent: any) => {
      ;(hasLongPressed = false),
        (activePointerRecord = {
          pointerId: pointerDownEvent.pointerId,
          pointerType: pointerDownEvent.pointerType || 'mouse',
          x: pointerDownEvent.clientX,
          y: pointerDownEvent.clientY,
          moved: false,
        }),
        hasHoldAction &&
          (moveTimeoutId = window.setTimeout(() => {
            ;(hasLongPressed = true),
              (lastTapRecord = null),
              window.clearTimeout(holdTimeoutId),
              self.runAction(actionOptions, hold)
          }, 400))
    })
  const clearLongPressTimer = () => window.clearTimeout(moveTimeoutId)
  actionHostElement.addEventListener('pointermove', (pointerMoveEvent: any) => {
    !activePointerRecord ||
      activePointerRecord.pointerId !== pointerMoveEvent.pointerId ||
      Math.hypot(pointerMoveEvent.clientX - activePointerRecord.x, pointerMoveEvent.clientY - activePointerRecord.y) <=
        18 ||
      ((activePointerRecord.moved = true), clearLongPressTimer())
  }),
    actionHostElement.addEventListener('pointerup', (pointerUpEvent: any) => {
      clearLongPressTimer()
      const activePointerState =
        activePointerRecord?.pointerId === pointerUpEvent.pointerId ? activePointerRecord : null
      if (
        ((activePointerRecord = null),
        !activePointerState || activePointerState.pointerType === 'mouse' || activePointerState.moved || hasLongPressed)
      )
        return
      pointerUpEvent.preventDefault(), (tapCooldownUntil = performance.now() + 700)
      const currentTimeMs = performance.now()
      if (
        hasDoubleTapAction &&
        lastTapRecord &&
        currentTimeMs - lastTapRecord.time <= 180 &&
        Math.hypot(pointerUpEvent.clientX - lastTapRecord.x, pointerUpEvent.clientY - lastTapRecord.y) <= 34
      ) {
        window.clearTimeout(holdTimeoutId),
          clearTapTimers(),
          (lastTapRecord = null),
          self.runAction(actionOptions, doubleTap)
        return
      }
      ;(lastTapRecord = {
        time: currentTimeMs,
        x: pointerUpEvent.clientX,
        y: pointerUpEvent.clientY,
      }),
        hasDoubleTapAction
          ? (resetTapState(),
            window.clearTimeout(holdTimeoutId),
            (holdTimeoutId = window.setTimeout(() => {
              resetPointerState(), (lastTapRecord = null)
            }, 180)))
          : (hasTapAction && self.runAction(actionOptions, tap), (lastTapRecord = null))
    }),
    actionHostElement.addEventListener('pointercancel', () => {
      clearLongPressTimer(), (activePointerRecord = null)
    }),
    actionHostElement.addEventListener('click', () => {
      performance.now() < tapCooldownUntil ||
        hasLongPressed ||
        (hasDoubleTapAction
          ? (resetTapState(),
            window.clearTimeout(tapTimeoutId),
            (tapTimeoutId = window.setTimeout(() => {
              resetPointerState()
            }, 180)))
          : hasTapAction && self.runAction(actionOptions, tap))
    }),
    actionHostElement.addEventListener('dblclick', () => {
      window.clearTimeout(tapTimeoutId),
        clearTapTimers(),
        hasDoubleTapAction && self.runAction(actionOptions, doubleTap)
    }),
    actionHostElement.addEventListener('keydown', handleKeyboardActivation),
    self.cleanups.push(() => {
      window.clearTimeout(tapTimeoutId),
        window.clearTimeout(holdTimeoutId),
        window.clearTimeout(moveTimeoutId),
        clearTapTimers()
    })
}
export function triggerRuntimeAction(
  self: PanelRenderer,
  runtimeActionComponent: any,
  actionPayload: any,
  actionRuntimeOptions: Record<string, any> = {},
) {
  !actionPayload?.type ||
    actionPayload.type === 'none' ||
    self.dispatchAction(runtimeActionComponent, actionPayload, actionRuntimeOptions).catch((actionError) => {
      window.HomeOSLog?.error!(actionError, {
        componentId: runtimeActionComponent.id,
        entityId: runtimeActionComponent.bindings?.entity?.entityId || '',
        phase: 'component-action',
      }),
        self.options.onError?.(actionError)!
    })
}
export function previewAction(self: PanelRenderer, actionPreviewComponent: any, previewActionPayload: any) {
  previewActionPayload?.type === 'more-info' &&
    self.showActionPopup(actionPreviewComponent, previewActionPayload, {
      preview: true,
    })
}
export async function dispatchAction(
  self: PanelRenderer,
  toggleComponentRecord: any,
  toggleActionRecord: any,
  {
    optimisticAlreadyApplied: isOptimisticAlreadyApplied = false,
    optimisticRollback: optimisticRollbackCallback = null,
    optimisticPreviousState: optimisticPreviousValue,
  }: {
    optimisticAlreadyApplied?: boolean
    optimisticRollback?: any
    optimisticPreviousState?: any
  } = {},
) {
  if (toggleActionRecord.type === 'toggle') {
    const toggleEntityId = toggleComponentRecord.bindings?.entity?.entityId
    if (!toggleEntityId) throw new Error('该控件没有关联实体。')
    if (isVirtualEntityId2(toggleEntityId)) {
      self.toggleVirtualEntity(toggleEntityId)
      return
    }
    const powerEntityId5 =
        typeof self.powerEntityId == 'function'
          ? self.powerEntityId(toggleComponentRecord, toggleEntityId)
          : toggleEntityId,
      toggleEntityDomain = powerEntityId5.split('.', 1)[0]
    if (['button', 'script'].includes(toggleEntityDomain)) {
      const toggleServiceCommand = entityToggleCommand2(
        powerEntityId5,
        self.states.get(powerEntityId5),
        toggleComponentRecord,
      )
      await self.callEntityService(
        toggleServiceCommand.domain,
        toggleServiceCommand.service,
        powerEntityId5,
        toggleServiceCommand.data,
      )
      return
    }
    const toggleTargetState = isOptimisticAlreadyApplied ? optimisticPreviousValue : self.states.get(powerEntityId5),
      optimisticToggle = isOptimisticAlreadyApplied
        ? optimisticRollbackCallback || (() => {})
        : self.applyOptimisticToggle(powerEntityId5, toggleComponentRecord)
    try {
      if (toggleEntityDomain === 'cover') {
        const optimisticStatesMap = new Map(self.states)
        toggleTargetState === undefined
          ? optimisticStatesMap.delete(powerEntityId5)
          : optimisticStatesMap.set(powerEntityId5, toggleTargetState),
          await self.callEntityService(
            'cover',
            coverToggleServiceForComponent2(
              toggleComponentRecord,
              self.entityMetadata,
              optimisticStatesMap,
              powerEntityId5,
            ),
            powerEntityId5,
          )
      } else {
        if (['climate', 'fan', 'water_heater', 'media_player'].includes(toggleEntityDomain)) {
          const runtimePowerComponent4 =
              typeof self.runtimePowerComponent == 'function'
                ? self.runtimePowerComponent(toggleComponentRecord, toggleEntityId)
                : toggleComponentRecord,
            coverServiceCommand = entityToggleCommand2(powerEntityId5, toggleTargetState, runtimePowerComponent4)
          await self.callEntityService(
            coverServiceCommand.domain,
            coverServiceCommand.service,
            powerEntityId5,
            coverServiceCommand.data,
          )
        } else await self.callEntityService('homeassistant', 'toggle', powerEntityId5)
      }
    } catch (toggleError: any) {
      throw (optimisticToggle(), toggleError)
    }
    return
  }
  if (toggleActionRecord.type === 'more-info') {
    self.showActionPopup(toggleComponentRecord, toggleActionRecord)
    return
  }
  if (toggleActionRecord.type === 'navigate') {
    if (
      !toggleActionRecord.target ||
      !self.document?.pages?.some((pageRecordCandidate: any) => pageRecordCandidate.path === toggleActionRecord.target)
    )
      throw new Error('跳转的页面不存在。')
    self.navigate(toggleActionRecord.target)
  }
}

export async function callEntityService(
  _self: PanelRenderer,
  serviceDomain: string,
  serviceName: string,
  serviceEntityId: string,
  servicePayload: Record<string, unknown> = {},
) {
  await requestHAControl(serviceDomain, serviceName, serviceEntityId, servicePayload)
}

/**
 * 渲染器弹窗里的所有 HA 控制请求都从这里走（`requestHAControl`）：
 * 统一超时 + `timedOut` 标记 + 文案，避免每个面板各写一套 fetch。
 *
 * 超时不是固定值：`ai_task` / `assist_satellite.ask_question` / `update.install`
 * 要等模型或固件，固定 15 秒会在设备还在干活时就报失败；红外/射频学习更是
 * 随「等待时长 × 指令条数 × 相位」线性增长（算法与后端 `_remote_learning_timeout` 一致）。
 * 所以预算统一交给 `interaction3dControlTimeout`，这里只负责按预算 abort。
 */
async function requestHAControl(
  serviceDomain: string,
  serviceName: string,
  serviceEntityId: string,
  servicePayload: Record<string, unknown> = {},
) {
  const controlTimeoutMs = interaction3dControlTimeout({
      domain: serviceDomain,
      service: serviceName,
      data: servicePayload,
    }),
    controlAbortController = new AbortController(),
    controlTimeoutId = window.setTimeout(() => controlAbortController.abort('timeout'), controlTimeoutMs)
  const serviceRequestInit: RequestInit & { hbLogContext?: ComponentPayload } = {
    signal: controlAbortController.signal,
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      domain: serviceDomain,
      service: serviceName,
      entityId: serviceEntityId,
      data: servicePayload,
      // 同一手势的幂等键：断网重发（浏览器/代理层）不会真的执行两次。
      idempotency_key: randomUUID(),
    }),
    hbLogContext: {
      entityId: serviceEntityId,
      service: serviceDomain + '.' + serviceName,
      phase: 'device-control',
    },
  }
  let serviceResponse: Response
  try {
    serviceResponse = await fetch('/api/v1/ha/services/call', serviceRequestInit)
  } catch (controlError: unknown) {
    const isTimedOut =
        controlError instanceof Error &&
        controlError.name === 'AbortError' &&
        controlAbortController.signal.reason === 'timeout',
      controlFailure: Error & { timedOut?: boolean } = new Error(
        isTimedOut
          ? '请求超时，请检查设备状态后再操作。'
          : controlError instanceof Error
            ? controlError.message || '实体操作失败。'
            : '实体操作失败。',
      )
    throw (
      (controlFailure.timedOut = isTimedOut), window.HomeOSLog?.linkError?.(controlFailure, undefined) || controlFailure
    )
  } finally {
    window.clearTimeout(controlTimeoutId)
  }
  if (!serviceResponse.ok) {
    const serviceErrorBody = await serviceResponse.json().catch(() => ({})),
      error = new Error(
        typeof serviceErrorBody.detail == 'string'
          ? serviceErrorBody.detail
          : serviceErrorBody.detail?.message || '实体操作失败。',
      )
    throw window.HomeOSLog?.linkError!(error, serviceResponse)! || error
  }
  // 后置校验三态：服务端把 `verified:false` 明确回传时，面板不能把它当成功 ——
  // 只记一条 warning（不打断用户操作），和实体卡的提示口径一致。
  const serviceBody = (await serviceResponse.json().catch(() => null)) as {
    verified?: boolean | null
    verification?: { reason?: string; observedState?: string | null }
  } | null
  if (serviceBody?.verified === false) {
    window.HomeOSLog?.warn?.(`[设备操作] 已下发但状态未确认: ${serviceDomain}.${serviceName} → ${serviceEntityId}`, {
      reason: serviceBody.verification?.reason,
      observedState: serviceBody.verification?.observedState,
    })
  }
}

const RUNTIME_SILENCE_TIMEOUT_MS = 65_000

/** 重新武装静默看门狗（每次收到任何帧都调用）。 */
function armRuntimeWatchdog(self: PanelRenderer): void {
  window.clearTimeout(self.runtimeWatchdogTimer!)
  self.runtimeWatchdogTimer = window.setTimeout(() => {
    self.runtimeWatchdogTimer = null
    const socket = self.socket
    // 主动断开已经被别处接管（断开/重连中）：不重复动作。
    if (!socket || socket.readyState === WebSocket.CLOSED) return
    window.HomeOSLog?.report!(
      'warning',
      '实时连接',
      `实时状态连接超过 ${RUNTIME_SILENCE_TIMEOUT_MS / 1000} 秒没有任何数据帧，主动重连`,
      { phase: 'websocket-stalled', path: '/api/v1/ws/runtime' },
    )!
    // 关掉之后由 close 回调里的指数退避重连接手，不在这里另开一条连接。
    try {
      socket.close()
    } catch {
      /* 已经关掉：close 回调不会再触发，下一次 configure 会重建 */
    }
  }, RUNTIME_SILENCE_TIMEOUT_MS)
}

/** 清除静默看门狗（断开 / 停机 / bfcache 冻结）。 */
function clearRuntimeWatchdog(self: PanelRenderer): void {
  window.clearTimeout(self.runtimeWatchdogTimer!)
  self.runtimeWatchdogTimer = null
}

export function connectRuntime(this: PanelRenderer, { force: isForcedConnect = false } = {}) {
  if (!this.document || this.destroyed) {
    this.disconnectRuntime()
    return
  }
  const page = this.page || this.document.pages?.[0],
    sharedComponentsById = new Map(
      (this.document.sharedComponents || []).map((sharedComponent: any) => [sharedComponent.id, sharedComponent]),
    ),
    pageComponents = [
      ...(page?.sharedComponentIds || [])
        .map((isForcedConnectSharedComponentId: any) => sharedComponentsById.get(isForcedConnectSharedComponentId))
        .filter(Boolean),
      ...(page?.components || []),
    ],
    runtimeEntityIdSet = collectEntityIds2(pageComponents),
    activePopupEntry = this.activePopupId
      ? (this.document.customPopups || []).find(
          (popupModule: any) => String(popupModule.id || '') === this.activePopupId,
        )
      : null
  for (const eventLogWallComponent of collectComponents2(
    pageComponents,
    (componentCandidate) => componentCandidate.type === 'event-log-wall',
  )) {
    const eventLogWallProperties = eventLogWallComponent.properties || {}
    if (eventLogWallProperties.enabled === false) continue
    if (String(eventLogWallProperties.watchScope || 'auto') === 'manual') {
      for (const manualEventLogWallEntityId of Array.isArray(eventLogWallProperties.entityIds)
        ? eventLogWallProperties.entityIds
        : [])
        manualEventLogWallEntityId &&
          !isVirtualEntityId2(manualEventLogWallEntityId) &&
          runtimeEntityIdSet.add(String(manualEventLogWallEntityId))
      continue
    }
    const eventLogWallAutoBudget = Math.min(
      EVENT_LOG_WALL_AUTO_ENTITY_LIMIT,
      Math.max(0, maxRuntimeEntitySubscriptions - runtimeEntityIdSet.size),
    )
    let eventLogWallAutoCount = 0
    for (const [eventLogWallAutoEntityId, eventLogWallAutoMetadata] of this.entityMetadata) {
      if (eventLogWallAutoCount >= eventLogWallAutoBudget) break
      if (isVirtualEntityId2(eventLogWallAutoEntityId)) continue
      if (!isEventLogWallDomain(eventLogWallAutoMetadata?.domain || eventLogWallAutoEntityId)) continue
      runtimeEntityIdSet.add(eventLogWallAutoEntityId)
      eventLogWallAutoCount += 1
    }
  }
  for (const moduleRecord of activePopupEntry?.modules || [])
    moduleRecord.entityId && !isVirtualEntityId2(moduleRecord.entityId) && runtimeEntityIdSet.add(moduleRecord.entityId)
  for (const eventEntityId of [...runtimeEntityIdSet]) {
    if (this.entityMetadata.get(eventEntityId)?.domain !== 'event') continue
    const presenceComponentRecord = collectComponents2(
      pageComponents,
      (presenceComponentCandidate) =>
        presenceComponentCandidate.type === 'presence-sensor' &&
        presenceComponentCandidate.bindings?.entity?.entityId === eventEntityId,
    )[0]
    if (!presenceComponentRecord) continue
    const presenceMotionConfig = presenceMotionEventConfig2(
      eventEntityId,
      this.states.get(eventEntityId),
      this.entityMetadata,
      this.states,
      presenceComponentRecord.properties,
    )
    for (const motionCompanionEntityId of presenceMotionConfig.companionEntityIds)
      runtimeEntityIdSet.add(motionCompanionEntityId)
  }
  addVacuumCompanionEntities(this, runtimeEntityIdSet)
  for (const coverEntityId of [...runtimeEntityIdSet]) {
    if ((this.entityMetadata.get(coverEntityId)?.domain || String(coverEntityId || '').split('.', 1)[0]) !== 'cover')
      continue
    const motorReverseEntity = relatedCoverMotorReverseEntity2(this.entityMetadata, coverEntityId)
    motorReverseEntity?.entityId && runtimeEntityIdSet.add(motorReverseEntity.entityId)
    const airerLightEntity = relatedAirerLightEntity2(this.entityMetadata, coverEntityId)
    airerLightEntity?.entityId && runtimeEntityIdSet.add(airerLightEntity.entityId)
    const airerPositionEntity = relatedAirerPositionNumberEntity2(this.entityMetadata, coverEntityId)
    airerPositionEntity?.entityId && runtimeEntityIdSet.add(airerPositionEntity.entityId)
    const airerCurrentPositionEntity = relatedAirerCurrentPositionSensor2(this.entityMetadata, coverEntityId)
    airerCurrentPositionEntity?.entityId && runtimeEntityIdSet.add(airerCurrentPositionEntity.entityId)
    const airerMotorSpeedEntity = relatedAirerMotorSpeedSensor2(this.entityMetadata, coverEntityId)
    airerMotorSpeedEntity?.entityId && runtimeEntityIdSet.add(airerMotorSpeedEntity.entityId)
    const airerMotorActionEntities = relatedAirerMotorActionEntities2(this.entityMetadata, coverEntityId)
    for (const motorActionEntity of Object.values(airerMotorActionEntities))
      motorActionEntity?.entityId && runtimeEntityIdSet.add(motorActionEntity.entityId)
  }
  for (const climateEntityId of [...runtimeEntityIdSet]) {
    const climateMetadata = this.entityMetadata.get(climateEntityId)
    if (!['climate', 'fan'].includes(String(climateMetadata?.domain || ''))) continue
    const relatedLightEntity = relatedDeviceDomainEntity2(this.entityMetadata, climateEntityId, 'light')
    relatedLightEntity?.entityId && runtimeEntityIdSet.add(relatedLightEntity.entityId)
  }
  for (const isForcedConnectWaterHeaterEntityId of [...runtimeEntityIdSet])
    if (this.entityMetadata.get(isForcedConnectWaterHeaterEntityId)?.domain === 'water_heater') {
      for (const waterHeaterEntity of relatedWaterHeaterEntities2(
        this.entityMetadata,
        isForcedConnectWaterHeaterEntityId,
      ))
        runtimeEntityIdSet.add(waterHeaterEntity.entityId)
    }
  for (const profileEntityId of [...runtimeEntityIdSet]) {
    const entityDeviceProfile = this.deviceProfile(profileEntityId)
    if (entityDeviceProfile)
      for (const profileRole of [
        'climate',
        'cover',
        'fan',
        'light',
        'power',
        'mode',
        'temperature',
        'humidity',
        'pm25',
        'hcho',
        'pm10',
        'filterLife',
        'filterLeftTime',
        'airQuality',
        'backrest',
        'leg',
        'waist',
        'memory1',
        'memory2',
      ]) {
        const profileRoleEntityId = entityDeviceProfile.roles?.[profileRole]
        profileRoleEntityId && runtimeEntityIdSet.add(profileRoleEntityId)
      }
  }
  const collectedEntityIds = [...runtimeEntityIdSet]
  if (!collectedEntityIds.length) {
    this.disconnectRuntime(), (this.runtimeHydrationRetryAttempt = 0)
    return
  }
  if (collectedEntityIds.length > maxRuntimeEntitySubscriptions) {
    this.disconnectRuntime()
    const entityCountText = String(collectedEntityIds.length)
    this.runtimeEntityLimitSignature !== entityCountText &&
      ((this.runtimeEntityLimitSignature = entityCountText),
      this.options.onError?.(
        new Error(
          '当前项目需要实时订阅 ' +
            collectedEntityIds.length +
            ' 个实体，已超过 ' +
            maxRuntimeEntitySubscriptions +
            ' 个上限。请减少统计或控件中绑定的实体。',
        ),
      ))
    return
  }
  this.runtimeEntityLimitSignature = ''
  const entitySignature = JSON.stringify([...collectedEntityIds].sort()),
    runtimeSubscription = this.runtimeSubscription,
    isSocketConnecting = this.socket?.readyState === WebSocket.CONNECTING,
    isSocketOpen = this.socket?.readyState === WebSocket.OPEN
  if (!isForcedConnect && runtimeSubscription) {
    if (isSocketConnecting) {
      // 连接还在握手：直接改本地要订阅的集合，open 回调会用最新集合发 subscribe。
      runtimeSubscription.entityIds = collectedEntityIds
      runtimeSubscription.runtimeComponents = pageComponents
      runtimeSubscription.signature = entitySignature
      return
    }
    if (isSocketOpen && runtimeSubscription.signature === entitySignature) {
      // 组件引用变了但实体集合没变：只换引用，不打扰连接。
      runtimeSubscription.entityIds = collectedEntityIds
      runtimeSubscription.runtimeComponents = pageComponents
      this.scheduleRuntimeHydrationRetry(runtimeSubscription, this.socketGeneration)
      return
    }
    if (isSocketOpen) {
      runtimeSubscription.entityIds = collectedEntityIds
      runtimeSubscription.runtimeComponents = pageComponents
      runtimeSubscription.signature = entitySignature
      if (sendRuntimeSubscriptionUpdate(this, runtimeSubscription)) {
        this.scheduleRuntimeHydrationRetry(runtimeSubscription, this.socketGeneration)
        return
      }
      // 发送失败（连接刚好断开）：退化成重连，下面的逻辑会重建连接。
    }
  }
  runtimeSubscription?.signature !== entitySignature && (this.runtimeHydrationRetryAttempt = 0),
    this.disconnectRuntime()
  const socketGeneration = this.socketGeneration,
    runtimeSubscriptionOptions = {
      entityIds: collectedEntityIds,
      runtimeComponents: pageComponents,
      signature: entitySignature,
    }
  this.runtimeSubscription = runtimeSubscriptionOptions
  const webSocketProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws',
    webSocket = new WebSocket(webSocketProtocol + '://' + window.location.host + '/api/v1/ws/runtime')
  ;(this.socket = webSocket),
    webSocket.addEventListener('open', () => {
      socketGeneration === this.socketGeneration &&
        (this.reconnectAttempt > 0 &&
          window.HomeOSLog?.report!('success', '实时连接', '实时状态连接已恢复', {
            phase: 'websocket-reconnected',
            path: '/api/v1/ws/runtime',
          })!,
        (this.reconnectAttempt = 0),
        // 握手期也要有上限：服务端若一直不回快照（订阅帧丢失 / 反代挂住），
        // 看门狗会在 65s 后主动重连，而不是让面板永久停在旧值。
        armRuntimeWatchdog(this),
        webSocket.send(
          JSON.stringify({
            type: 'subscribe',
            entityIds: runtimeSubscriptionOptions.entityIds,
            // 服务端据此决定是否把同一瞬间的多条状态合并成一帧（旧缓存不认识批量帧，
            // 所以必须显式协商，不能默认开启）。
            supportsStateBatch: true,
          }),
        ))
    }),
    webSocket.addEventListener('message', (socketMessageEvent) => {
      if (socketGeneration !== this.socketGeneration) return
      // 任何一帧（快照 / 增量 / 服务端 ping）都证明连接还活着。
      armRuntimeWatchdog(this)
      const { entityIds: subscriptionEntityIds } = runtimeSubscriptionOptions
      let runtimeMessage
      try {
        runtimeMessage = JSON.parse(socketMessageEvent.data)
      } catch (runtimeMessageError: any) {
        window.HomeOSLog?.error!(
          runtimeMessageError,
          {
            phase: 'websocket-message',
            path: '/api/v1/ws/runtime',
          },
          '实时状态消息格式异常',
        )!
        return
      }
      if (runtimeMessage.type === 'ha_status') {
        // 墙屏与仪表盘共用同一个 HA 连接：这条帧是「中枢失联」与「设备真的关了」
        // 的唯一区分依据。状态为 connected 时强制补一次快照以外的水合（断线期间
        // 发生的变更不会补发，重连后的快照会覆盖，这里只需要刷新展示态）。
        const haStatus = String(runtimeMessage.status || '')
        this.runtimeHaConnected = haStatus === 'connected'
        this.options.onRuntimeHaStatus?.(haStatus, runtimeMessage)
        window.dispatchEvent?.(
          new CustomEvent('hb-ha-status', {
            detail: { status: haStatus, payload: runtimeMessage },
          }),
        )
        if (haStatus !== 'connected') {
          // 断线期间数值会冻结：暂停依赖连续状态变化的流线动画，并标记快照需要重建，
          // 避免界面把旧值当成实时值继续演绎。
          this.pauseRuntimeFlowLines()
        }
        return
      }
      if (runtimeMessage.type === 'snapshot') {
        this.runtimeSnapshotReady = true
        const snapshotStates = runtimeMessage.states || [],
          restoredEntityIdSet = new Set(
            [...this.removedRuntimeEntityIds].filter((removedRuntimeEntityId) =>
              snapshotStates.some(
                (snapshotState: any) => String(snapshotState?.entityId || '') === removedRuntimeEntityId,
              ),
            ),
          )
        for (const restoredEntityId of restoredEntityIdSet) this.historyRequestPolicy?.success(restoredEntityId)
        this.historyRequestPolicy?.authenticated(),
          window.dispatchEvent?.(
            new CustomEvent('hb-runtime-ready', {
              detail: {
                entityIds: [...restoredEntityIdSet],
              },
            }),
          )
        const activeEntityIdSet = new Set(
          snapshotStates.map((snapshotEntry: any) => String(snapshotEntry?.entityId || '')).filter(Boolean),
        )
        for (const subscriptionEntityId of subscriptionEntityIds)
          activeEntityIdSet.has(subscriptionEntityId) ||
            (this.removedRuntimeEntityIds.add(subscriptionEntityId), this.states.delete(subscriptionEntityId))
        for (const cachedEntityId of [...this.states.keys()])
          activeEntityIdSet.has(cachedEntityId) || this.states.delete(cachedEntityId)
        for (const incomingState of snapshotStates)
          this.optimisticStateIsConfirmed(incomingState.entityId, incomingState) &&
            (this.rememberLightVisualState(incomingState.entityId, incomingState),
            this.removedRuntimeEntityIds.delete(incomingState.entityId),
            this.states.set(incomingState.entityId, incomingState),
            this.applyRuntimeStateHandlers(incomingState.entityId, incomingState.newState || incomingState))
        this.options.onRuntimeStateChange?.(snapshotStates), this.tryOpenPendingEntityDetails()
        for (const mapState of snapshotStates) this.refreshVacuumMapEntity(mapState.entityId)
        if (this.detailsStateSync?.handlers)
          for (const [registeredEntityId, entityStateHandlers] of this.detailsStateSync.handlers) {
            const isForcedConnectEntityStateSnapshot = this.states.get(registeredEntityId)
            if (isForcedConnectEntityStateSnapshot) {
              for (const entityHandler of entityStateHandlers)
                entityHandler(isForcedConnectEntityStateSnapshot.newState || isForcedConnectEntityStateSnapshot)
            }
          }
        else {
          const detailsSyncState = this.detailsStateSync ? this.states.get(this.detailsStateSync.entityId) : null
          this.detailsStateSync &&
            detailsSyncState &&
            this.detailsStateSync.apply(detailsSyncState.newState || detailsSyncState)
        }
        this.refreshRuntimeComponents([...activeEntityIdSet, ...this.removedRuntimeEntityIds]),
          snapshotStates.some(
            (stateNeedingHydration: any) => !lineChartRuntimeStateNeedsHydration2(stateNeedingHydration),
          ) &&
            (window.clearTimeout(this.runtimeHydrationRetryTimer!),
            (this.runtimeHydrationRetryTimer = null),
            (this.runtimeHydrationRetryAttempt = 0)),
          this.scheduleRuntimeHydrationRetry(runtimeSubscriptionOptions, socketGeneration)
      } else {
        if (runtimeMessage.type === 'entity_catalog_changed') {
          // 目录变更（新增 / 删除实体、注册表刷新）：墙屏的实体元数据来自启动时的
          // 一次性目录，不校准的话新设备永远不出现在选择器里、删掉的设备也还留着。
          // 派发事件让展示页按 catalogRevision 重新校准（内部有指纹去重，重复帧很便宜）。
          window.dispatchEvent?.(
            new CustomEvent('hb-entity-catalog-changed', {
              detail: {
                operation: String(runtimeMessage.operation || 'updated'),
                counts: runtimeMessage.counts || {},
              },
            }),
          )
          return
        }
        if (runtimeMessage.type === 'project_revision_changed') {
          // 仪表盘草稿被保存：用 WS 事件代替 10 秒轮询（墙板改完布局要立刻看到）。
          // 展示页据此按 projectId 过滤后重拉草稿；interval 轮询降级为兜底。
          window.dispatchEvent?.(
            new CustomEvent('hb-project-revision-changed', {
              detail: {
                projectId: String(runtimeMessage.projectId || ''),
                revision: Number(runtimeMessage.revision) || 0,
              },
            }),
          )
          return
        }
        if (runtimeMessage.type === 'state_removed') {
          const removedEntityId = String(runtimeMessage.entityId || '')
          if (!removedEntityId) return
          const removedStateOptions = {
            type: 'state_changed',
            entityId: removedEntityId,
            domain: removedEntityId.split('.', 1)[0],
            state: 'unavailable',
            attributes: {} as Record<string, any>,
            available: false,
          }
          if (
            (this.removedRuntimeEntityIds.add(removedEntityId),
            this.states.delete(removedEntityId),
            this.options.onRuntimeStateChange?.([]),
            this.tryOpenPendingEntityDetails(),
            this.detailsStateSync?.handlers?.has(removedEntityId))
          ) {
            for (const stateHandlerFn of this.detailsStateSync!.handlers.get(removedEntityId))
              stateHandlerFn(removedStateOptions)
          } else this.detailsStateSync?.entityId === removedEntityId && this.detailsStateSync.apply(removedStateOptions)
          this.applyRuntimeStateHandlers(removedEntityId, removedStateOptions),
            this.refreshRuntimeComponents([removedEntityId])
          for (const componentId of this.runtimeEntityComponentIndex.get(removedEntityId) || []) {
            const componentEntry = this.componentRecords.get(componentId)
            ;['line-chart', 'camera', 'vacuum-map'].includes(componentEntry?.type) &&
              this.refreshRuntimeComponent(componentId)
          }
          this.refreshVacuumMapEntity(removedEntityId)
        } else {
          if (runtimeMessage.type === 'resync_required')
            socketGeneration === this.socketGeneration &&
              !this.destroyed &&
              this.connectRuntime({
                force: true,
              })
          else {
            if (runtimeMessage.type === 'state_changed') {
              applyRuntimeStateEvent(this, runtimeMessage)
            } else if (runtimeMessage.type === 'state_changed_batch' && Array.isArray(runtimeMessage.events)) {
              // 同一次场景切换 / 全屋开关的多条状态被服务端合并成一帧：
              // 逐条套用与单条帧完全相同的落点逻辑，只是省掉了 N-1 次 JSON 解析与调度。
              for (const batchedStateEvent of runtimeMessage.events) applyRuntimeStateEvent(this, batchedStateEvent)
            }
          }
        }
      }
    }),
    webSocket.addEventListener('close', (socketCloseEvent) => {
      if (socketGeneration !== this.socketGeneration || this.destroyed) return
      clearRuntimeWatchdog(this)
      if (
        (this.pauseRuntimeFlowLines(),
        (this.runtimeHaConnected = false),
        (this.socket = null),
        (this.runtimeSubscription = null),
        window.clearTimeout(this.runtimeHydrationRetryTimer!),
        (this.runtimeHydrationRetryTimer = null),
        window.HomeOSLog?.report!(
          'warning',
          '实时连接',
          '实时状态连接已断开（' +
            socketCloseEvent.code +
            '）' +
            ([4400, 4401, 4403].includes(socketCloseEvent.code) ? '' : '，正在重连'),
          {
            code: socketCloseEvent.code,
            phase: 'websocket-disconnected',
            path: '/api/v1/ws/runtime',
          },
        )!,
        socketCloseEvent.code === 4401)
      ) {
        // 会话失效一律回登录页，登录后由路由守卫放行。
        navigateInShell('/login')
        return
      }
      if (socketCloseEvent.code === 4403) {
        navigateInShell('/activate')
        return
      }
      if (socketCloseEvent.code === 4400) {
        const socketErrorText =
          socketCloseEvent.reason === 'too many entities'
            ? '当前项目的实时订阅实体超过 ' +
              maxRuntimeEntitySubscriptions +
              ' 个，已停止重连。请减少统计或控件中绑定的实体。'
            : '实时状态订阅请求无效，已停止自动重连。'
        this.options.onError?.(new Error(socketErrorText))
        return
      }
      // 指数退避加抖动：全屋多块墙屏 + 手机在同一个 HA 重启后往往同时重连，
      // 固定间隔会让它们每一轮都撞在同一时刻（同刻 SYN、同刻超时），把恢复拖慢。
      // 抖动只向下取 0.5~1.0，因此等待时间永远不会超过 15s 上限。
      const reconnectDelayMs = Math.max(
        200,
        Math.round(Math.min(1000 * 2 ** this.reconnectAttempt, 15000) * (0.5 + Math.random() * 0.5)),
      )
      ;(this.reconnectAttempt += 1),
        (this.reconnectTimer = window.setTimeout(() => this.connectRuntime(), reconnectDelayMs))
    }),
    webSocket.addEventListener('error', () => {
      webSocket.readyState === WebSocket.OPEN && webSocket.close()
    })
}

/**
 * 增量订阅帧的载荷：只需实体集合，其余字段（签名 / 组件列表）由调用方自己持有。
 */
type RuntimeSubscriptionFrame = { entityIds: string[] }

/**
 * 把「同设备的 vacuum 及其实体」补进订阅集合。
 *
 * 原实现对每个 sensor 在**全量实体目录**上做 ``find``，是 O(sensors × catalog)；
 * 连接在挂载、组件编辑与 WS 重连时都会重新计算，实体上千条时每次都要白扫一遍。
 * 这里先按 ``deviceId`` 预建索引（只收可用 vacuum，与原谓词取舍一致）再查。
 *
 * 抽成独立函数的另一个原因是 ``connectRuntime`` 的圈复杂度已被棘轮钉住。
 */
function addVacuumCompanionEntities(self: PanelRenderer, runtimeEntityIdSet: Set<string>) {
  const vacuumByDeviceId = vacuumMetadataByDeviceId(self)
  for (const candidateSensorEntityId of [...runtimeEntityIdSet]) {
    const sensorMetadata = self.entityMetadata.get(candidateSensorEntityId)
    if (
      sensorMetadata?.domain !== 'sensor' ||
      !sensorMetadata.deviceId ||
      !['state', 'status', 'task_status'].includes(sensorMetadata.translationKey)
    )
      continue
    const vacuumMetadata = vacuumByDeviceId.get(String(sensorMetadata.deviceId))
    vacuumMetadata?.entityId && runtimeEntityIdSet.add(vacuumMetadata.entityId)
  }
  for (const vacuumEntityId of [...runtimeEntityIdSet]) {
    if (self.entityMetadata.get(vacuumEntityId)?.domain === 'vacuum')
      addVacuumRelatedEntities(self, runtimeEntityIdSet, vacuumEntityId)
  }
}

/** ``deviceId → 可用 vacuum 元数据``（每个设备只留第一条）。 */
function vacuumMetadataByDeviceId(self: PanelRenderer) {
  const byDeviceId = new Map<string, ReturnType<PanelRenderer['entityMetadata']['get']>>()
  for (const metadataEntry of self.entityMetadata.values()) {
    const deviceId = String(metadataEntry?.deviceId || '')
    if (!deviceId || metadataEntry?.domain !== 'vacuum') continue
    if (!entityMetadataIsAvailable2(metadataEntry)) continue
    if (!byDeviceId.has(deviceId)) byDeviceId.set(deviceId, metadataEntry)
  }
  return byDeviceId
}

/** 一台 vacuum 的关联实体：清扫模式 select、电量 sensor、状态类实体。 */
function addVacuumRelatedEntities(self: PanelRenderer, runtimeEntityIdSet: Set<string>, vacuumEntityId: string) {
  const entitySuffix = vacuumEntityId.slice(vacuumEntityId.indexOf('.') + 1)
  const cleaningModeEntity = relatedDeviceEntity2(
    self.entityMetadata,
    vacuumEntityId,
    'select',
    'cleaning_mode',
    'select.' + entitySuffix + '_cleaning_mode',
  )
  cleaningModeEntity?.entityId && runtimeEntityIdSet.add(cleaningModeEntity.entityId)
  const batteryEntity = relatedVacuumBatteryEntity2(self.entityMetadata, self.states, vacuumEntityId)
  batteryEntity?.entityId && runtimeEntityIdSet.add(batteryEntity.entityId)
  for (const statusEntityRecord of relatedVacuumStatusEntities2(self.entityMetadata, vacuumEntityId))
    runtimeEntityIdSet.add(statusEntityRecord.entityId)
}

/**
 * 在**已经建立**的连接上发送增量订阅帧。
 *
 * 返回 ``false`` 表示当前没有可写连接（调用方需要退回「断开重连」）。
 * 服务端收到后只替换订阅集合，并补一份新集合的快照，不会重下整表。
 */
function sendRuntimeSubscriptionUpdate(self: PanelRenderer, subscription: RuntimeSubscriptionFrame): boolean {
  const socket = self.socket
  if (!socket || socket.readyState !== WebSocket.OPEN) return false
  try {
    socket.send(
      JSON.stringify({
        type: 'update_subscription',
        entityIds: subscription.entityIds,
        supportsStateBatch: true,
      }),
    )
    return true
  } catch {
    return false
  }
}

/**
 * 页面进入 bfcache 前主动断开实时通道（**保留**订阅参数）。
 *
 * 为什么不能交给浏览器：文档被冻结时浏览器会自己切断 WebSocket，但冻结期间既没有
 * `close` 回调也没有定时器，`connectRuntime` 里那套指数退避一次都不会跑 —— 回到页面后
 * 只能等 `visibilitychange` 碰巧触发，期间界面停在旧值。主动关还能省掉控制台那条
 * `Page entered Back-Forward Cache` 的误导性报错。
 *
 * 保留 `runtimeSubscription` 是关键：回来时按原实体集合直接重订阅，不需要重新等文档 /
 * 实体元数据就绪。
 */
export function suspendRuntime(this: PanelRenderer) {
  if (this.destroyed) return
  window.clearTimeout(this.reconnectTimer!), (this.reconnectTimer = null)
  clearRuntimeWatchdog(this)
  this.runtimeSuspended = true
  // 增代让这次主动关闭触发的 close 回调直接失效，否则它会再排一轮退避重连，
  // 与我们回来时的手动重连撞在一起。
  this.socketGeneration += 1
  const socket = this.socket
  this.socket = null
  socket && socket.readyState < WebSocket.CLOSING && socket.close()
}

/**
 * 从 bfcache 恢复：按原订阅立刻重连，并把退避计数清零（不沿用冻结前攒下的失败次数）。
 */
export function resumeRuntime(this: PanelRenderer) {
  if (this.destroyed || !this.runtimeSuspended) return
  this.runtimeSuspended = false
  if (!this.runtimeSubscription) return
  const now = Date.now()
  // bfcache 恢复同时会触发 visibilitychange，那条路已经强制重连过一次。
  // 1.5s 内不重复建连：否则两个新 socket 会把对方关掉，而 CONNECTING 状态的关闭
  // 要拖到 open 才真正生效，服务端会看到一条刚建就连断的抖动。
  if (now - this.lastRuntimeResumeAt < 1500 && this.socket) return
  ;(this.reconnectAttempt = 0), (this.lastRuntimeResumeAt = now), this.connectRuntime({ force: true })
}

/** 实时状态帧里参与「新旧判定」的字段；缺时间戳时按非陈旧处理。 */
type RuntimeStateFrame = {
  entityId: string
  updatedAt?: string | number | null
  lastChanged?: string | number | null
}

/**
 * 判断一条 runtime 状态帧是否比本地已有的更旧。
 *
 * `/ws/runtime` 的两路数据（握手期排队的订阅帧、快照后的差异帧）在服务端是分开取数的：
 * 队列里的帧可能先于快照产生、后于快照到达。旧值一旦落库就没有任何机制能自愈 ——
 * HA 只在实体真正变化时才推送，界面会一直停在错误状态直到用户手动刷新。
 *
 * 缺 `updatedAt` / `lastChanged` 时不判定陈旧：宁可多合并一次，也不能丢掉真实更新。
 */
function runtimeStateFrameIsStale(self: PanelRenderer, runtimeMessage: RuntimeStateFrame): boolean {
  const existing = self.states.get(runtimeMessage.entityId)
  if (!existing) return false
  // 与 socket.io 侧共用同一份判据：旧帧（快照之后才到的握手期事件）一律丢弃，
  // 否则界面会被推回快照之前的状态，而且之后没有任何推送会来纠正它。
  return isOlderFrameTimestamp(
    runtimeMessage?.updatedAt ?? runtimeMessage?.lastChanged,
    existing.updatedAt ?? existing.lastChanged,
  )
}

/**
 * 套用一条 `state_changed`（单条帧与批量帧共用）。
 *
 * 抽出来的目的是让服务端可以把一次场景切换的 N 条状态合并成一帧下发，而落点逻辑
 * （乐观态确认、光效记忆、详情面板、事件日志、组件重绘）与逐条推送时完全一致。
 */
function applyRuntimeStateEvent(self: PanelRenderer, runtimeMessage: any) {
  if (!self.optimisticStateIsConfirmed(runtimeMessage.entityId, runtimeMessage)) return
  if (runtimeStateFrameIsStale(self, runtimeMessage)) return
  const previousState = self.states.get(runtimeMessage.entityId)
  const wasRemoved = self.removedRuntimeEntityIds.has(runtimeMessage.entityId)
  if (wasRemoved) {
    self.historyRequestPolicy?.success(runtimeMessage.entityId)
    window.dispatchEvent?.(
      new CustomEvent('hb-runtime-ready', {
        detail: { entityIds: [runtimeMessage.entityId] },
      }),
    )
  }
  self.rememberLightVisualState(runtimeMessage.entityId, runtimeMessage),
    self.removedRuntimeEntityIds.delete(runtimeMessage.entityId),
    self.states.set(runtimeMessage.entityId, runtimeMessage),
    self.options.onRuntimeStateChange?.([runtimeMessage]),
    self.tryOpenPendingEntityDetails(),
    self.refreshVacuumMapEntity(runtimeMessage.entityId)
  if (self.detailsStateSync?.handlers?.has(runtimeMessage.entityId)) {
    for (const detailsHandler of self.detailsStateSync!.handlers.get(runtimeMessage.entityId))
      detailsHandler(runtimeMessage.newState || runtimeMessage)
  } else if (self.detailsStateSync?.entityId === runtimeMessage.entityId) {
    self.detailsStateSync!.apply(runtimeMessage.newState || runtimeMessage)
  }
  self.applyRuntimeStateHandlers(runtimeMessage.entityId, runtimeMessage.newState || runtimeMessage),
    self.pushEventLogWallEntries(runtimeMessage.entityId, previousState, runtimeMessage.newState || runtimeMessage),
    self.scheduleRuntimeRender(runtimeMessage.entityId)
}

export function scheduleInteraction3dPrewarm(self: PanelRenderer) {
  clearTimeout(self.stagePrewarmTimer ?? undefined),
    !(self.options?.editable || self.destroyed || !self.document?.pages) &&
      (self.stagePrewarmTimer = setTimeout(() => {
        if (
          ((self.stagePrewarmTimer = null), self.destroyed || self.retainedInteraction3d || !self.canvas?.isConnected)
        )
          return
        if (window.HomeOSDisplayBoot?.pending || document.hidden) {
          self.scheduleInteraction3dPrewarm()
          return
        }
        const sharedComponentMapById = new Map(
            (self.document.sharedComponents || []).map((sharedComponentDefinition: any) => [
              sharedComponentDefinition.id,
              sharedComponentDefinition,
            ]),
          ),
          pageComponentsWithShared = (sourcePageRecord: any) => [
            ...(sourcePageRecord.components || []),
            ...(sourcePageRecord.sharedComponentIds || [])
              .map((sharedComponentKey: any) => sharedComponentMapById.get(sharedComponentKey))
              .filter(Boolean),
          ]
        if (
          collectComponents2(
            pageComponentsWithShared(self.page),
            (interaction3dComponent) => interaction3dComponent.type === 'interaction3d',
          ).length
        )
          return
        const prewarmPageRecord = self.document.pages
          .filter((candidatePageRecord: any) => candidatePageRecord !== self.page)
          .flatMap(pageComponentsWithShared)
          .find(
            (interaction3dPageComponent: any) =>
              interaction3dPageComponent.type === 'interaction3d' &&
              interaction3dPageComponent.style?.visible !== false &&
              interaction3dPageComponent.properties?.sceneId,
          )
        if (!prewarmPageRecord) return
        self.prewarmingStageId = prewarmPageRecord.id
        try {
          self.renderComponent(prewarmPageRecord, self.canvas)
        } finally {
          self.prewarmingStageId = null
        }
        const prewarmHostElement = self.componentHosts.get(prewarmPageRecord.id)
        ;(prewarmHostElement.inert = true),
          (prewarmHostElement.style.opacity = '0'),
          (prewarmHostElement.style.pointerEvents = 'none'),
          prewarmHostElement.setAttribute('aria-hidden', 'true'),
          (self.retainedInteraction3d = {
            component: structuredClone(prewarmPageRecord),
            host: prewarmHostElement,
            timer: null as any,
            prewarmed: true,
          })
        // 预热条目必须有寿命：正常「保留上一页舞台」的路径会在 120 秒后释放
        // （见 panel-renderer.ts 的 setTimeout）。写死 timer: null 等于让一个完整的
        // 隐藏舞台（iframe + three.js + GLB 场景图 + WebGL 上下文）永久驻留，
        // 墙板上等于白白多跑一整套 3D。
        const prewarmEntry = self.retainedInteraction3d
        if (prewarmEntry) {
          prewarmEntry.timer = setTimeout(() => {
            self.retainedInteraction3d === prewarmEntry && self.releaseRetainedInteraction3d()
          }, 120000)
        }
      }, 200))
}
export function releaseRetainedInteraction3d(self: PanelRenderer) {
  const retainedInteraction3d = self.retainedInteraction3d
  retainedInteraction3d &&
    ((self.retainedInteraction3d = null),
    clearTimeout(retainedInteraction3d.timer),
    self.cleanupRenderedComponent(retainedInteraction3d.component.id),
    retainedInteraction3d.host.remove())
}
export function cleanupRenderedComponent(self: PanelRenderer, cleanupTargetComponentId: any) {
  const componentCleanupCallbacks = self.componentCleanups.get(cleanupTargetComponentId) || []
  self.componentCleanups.delete(cleanupTargetComponentId)
  for (const cleanupRunnable of componentCleanupCallbacks.splice(0)) cleanupRunnable()
}
export function registerRuntimeStateHandler(
  self: PanelRenderer,
  stateHandlerEntityId: any,
  stateHandlerFunction: any,
  stateHandlerComponentId: any = null,
) {
  const normalizedEntityId = String(stateHandlerEntityId || '')
  if (!normalizedEntityId || typeof stateHandlerFunction != 'function') return
  self.runtimeStateHandlers.has(normalizedEntityId) || self.runtimeStateHandlers.set(normalizedEntityId, new Set()),
    self.runtimeStateHandlers.get(normalizedEntityId).add(stateHandlerFunction)
  const unregisterStateHandler = () => {
    const entityStateHandlerSet = self.runtimeStateHandlers.get(normalizedEntityId)
    entityStateHandlerSet?.delete(stateHandlerFunction),
      entityStateHandlerSet?.size === 0 && self.runtimeStateHandlers.delete(normalizedEntityId)
  }
  stateHandlerComponentId
    ? self.registerComponentCleanup(stateHandlerComponentId, unregisterStateHandler)
    : self.cleanups.push(unregisterStateHandler)
}
export function registerHistoryChartRefresher(
  self: PanelRenderer,
  historyRefresherFunction: any,
  historyRefresherComponentId: any = null,
) {
  if (typeof historyRefresherFunction != 'function') return
  self.historyChartRefreshers.add(historyRefresherFunction)
  const deregisterHistoryRefresher = () => self.historyChartRefreshers.delete(historyRefresherFunction)
  historyRefresherComponentId
    ? self.registerComponentCleanup(historyRefresherComponentId, deregisterHistoryRefresher)
    : self.cleanups.push(deregisterHistoryRefresher)
}
export function applyRuntimeStateHandlers(self: PanelRenderer, handledEntityId: any, entityStateSnapshot: any) {
  const handledEntityKey = String(handledEntityId || '')
  // 「实体恢复可用」必须在这里判定：只有这条路径同时看得见上一帧与这一帧。
  // 恢复时清历史缓存并合并成一次刷新，否则折线图会停在停机前的旧数据上。
  if (noteEntityAvailability(self, handledEntityKey, entityStateSnapshot)) {
    handleEntityRecovered(self, handledEntityKey, self as unknown as HistoryRecoveryTarget, () =>
      refreshHistorySeries(self),
    )
  }
  for (const entityStateHandler of self.runtimeStateHandlers.get(handledEntityKey) || [])
    entityStateHandler(entityStateSnapshot)
}
export function pushEventLogWallEntries(
  self: PanelRenderer,
  handledEntityId: any,
  previousStateEntry: any,
  nextStateEntry: any,
) {
  if (!self.eventLogWallComponentIds.size || !isEventLogWallDomain(handledEntityId)) return
  for (const eventLogWallComponentId of self.eventLogWallComponentIds) {
    const eventLogWallHostElement = self.componentHosts.get(eventLogWallComponentId)
    if (!eventLogWallHostElement?.isConnected) continue
    const eventLogWallProperties = self.componentRecords.get(eventLogWallComponentId)?.properties || {}
    if (eventLogWallProperties.enabled === false) continue
    if (
      String(eventLogWallProperties.watchScope || 'auto') === 'manual' &&
      !(Array.isArray(eventLogWallProperties.entityIds) && eventLogWallProperties.entityIds.includes(handledEntityId))
    )
      continue
    eventLogWallHostElement
      .querySelector('.hb-event-log-wall')
      ?.pushEvent?.(handledEntityId, previousStateEntry, nextStateEntry)
  }
}
export function runtimeEntityIdsForComponent(self: PanelRenderer, runtimeEntityComponent: any) {
  const runtimeEntityIdCollection = collectEntityIds2([
      {
        ...runtimeEntityComponent,
        children: [] as any[],
      },
    ]),
    boundEntityId = runtimeEntityComponent?.bindings?.entity?.entityId || ''
  if (boundEntityId) {
    runtimeEntityIdCollection.add(boundEntityId)
    const powerEntityId2 = self.powerEntityId(runtimeEntityComponent, boundEntityId)
    powerEntityId2 && runtimeEntityIdCollection.add(powerEntityId2)
    const resolvedDeviceProfile = self.deviceProfile(boundEntityId)
    for (const roleBindingEntityId of Object.values(resolvedDeviceProfile?.roles || {}) as string[])
      roleBindingEntityId && runtimeEntityIdCollection.add(roleBindingEntityId)
  }
  return [...runtimeEntityIdCollection].map((collectedEntityId) => String(collectedEntityId || '')).filter(Boolean)
}
export function indexRuntimeComponent(self: PanelRenderer, indexedComponent: any) {
  indexedComponent.type === 'event-log-wall' &&
    indexedComponent.id &&
    self.eventLogWallComponentIds.add(indexedComponent.id)
  for (const indexedEntityId of self.runtimeEntityIdsForComponent(indexedComponent))
    self.runtimeEntityComponentIndex.has(indexedEntityId) ||
      self.runtimeEntityComponentIndex.set(indexedEntityId, new Set()),
      self.runtimeEntityComponentIndex.get(indexedEntityId).add(indexedComponent.id)
}
export function unindexRuntimeComponent(self: PanelRenderer, unindexedComponent: any) {
  self.eventLogWallComponentIds.delete(unindexedComponent)
  for (const [indexedEntityKey, componentIndexSet] of self.runtimeEntityComponentIndex)
    componentIndexSet.delete(unindexedComponent),
      componentIndexSet.size || self.runtimeEntityComponentIndex.delete(indexedEntityKey)
}
export function runtimeComponentContent(_self: PanelRenderer, renderHostElement: any) {
  return (
    [...(renderHostElement?.children || [])].find(
      (componentChildElement) =>
        !componentChildElement.classList.contains('hb-component') &&
        !componentChildElement.classList.contains('hb-runtime-action-hitbox') &&
        !componentChildElement.classList.contains('hb-selection-bounds') &&
        !componentChildElement.classList.contains('hb-transform-handle'),
    ) || null
  )
}
export function refreshRuntimeComponent(self: PanelRenderer, refreshComponentId: any) {
  const refreshComponentRecord = self.componentRecords.get(refreshComponentId),
    refreshHostElement = self.componentHosts.get(refreshComponentId)
  if (!refreshComponentRecord || !refreshHostElement || !refreshHostElement.isConnected) return
  // 隐藏的控件先不动：把这次刷新挂起，等重新显示时由 IntersectionObserver 补一次。
  // 编辑态例外 —— 编辑器里隐藏的控件仍要能被选中并显示数据。
  //
  // 判定走 32ms 的短期缓存：`hostIsHidden` 要读 `getClientRects()` + `getComputedStyle()`，
  // 而一个 120ms 批次里会对每个脏组件各读一次、紧跟着又是一串 DOM 写入 —— 每次都把
  // 布局标脏再同步重排（实测每组件 2–6ms）。同一批次内的可见性不会变，缓存即可。
  if (!self.options.editable && hostIsHiddenWithinBatch(refreshHostElement)) {
    deferComponentRefresh(self, String(refreshComponentId), refreshHostElement, () =>
      refreshRuntimeComponent(self, refreshComponentId),
    )
    return
  }
  forgetComponentRefresh(self, String(refreshComponentId))
  if (refreshComponentRecord.type === 'interaction3d') {
    refreshHostElement
      .querySelector('.hb-interaction3d-host')
      ?.updateInteraction3d?.(refreshComponentRecord, self.document)
    return
  }
  self.cleanupRenderedComponent(refreshComponentId)
  const refreshRenderOptions = {
      document: self.document,
      page: self.page,
      states: self.states,
      history: self.historySeries,
      entityMetadata: self.entityMetadata,
      deviceMetadata: self.deviceMetadata,
      entityTranslations: self.entityTranslations,
      renderNamespace: self.renderNamespace,
      editable: !!self.options.editable,
      editorWorkspace: self.options.editorWorkspace === true,
      liveMedia: self.options.liveMedia !== false,
      previewState: self.componentPreviewStates.get(refreshComponentId) || 'auto',
      isIconVisible: (iconVisibilityEntityId: any) => self.iconVisibilityState(iconVisibilityEntityId),
      navigate: (navigationTargetPath: any) => self.navigate(navigationTargetPath),
      callEntityService: (...serviceCallArgs: [any, any, any, any?]) => self.callEntityService(...serviceCallArgs),
      sceneActionRequests: (self.sceneActionRequests ||= createSceneActionRequests()),
      openScenePopup: (scenePopupRecord: any) => self.showScenePopup(scenePopupRecord),
      openCameraPreview: (interaction3dCameraRecord: any, cameraOptions: any, cameraCallback: any) =>
        self.openInteraction3dCameraPreview(interaction3dCameraRecord, cameraOptions, cameraCallback),
      openVacuumDetails: (vacuumComponentRecord: any, vacuumOptions: any, vacuumCallback: any) =>
        self.openInteraction3dVacuumDetails(vacuumComponentRecord, vacuumOptions, vacuumCallback),
      runVacuumRoom: (vacuumRoomRecord: any) =>
        self.dispatchAction(
          {
            id: refreshComponentRecord.id + ':room:' + vacuumRoomRecord.id,
            type: 'device-button',
            properties: {
              label: vacuumRoomRecord.label,
            },
            bindings: {
              entity: {
                entityId: vacuumRoomRecord.entityId,
              },
            },
          },
          {
            type: 'toggle',
            data: {} as Record<string, any>,
          },
        ),
      onError: (renderErrorObject: any) => self.options.onError?.(renderErrorObject),
      openEntityDetails: (eventLogWallEntityId: any) => {
        const entityId = String(eventLogWallEntityId || '').trim()
        if (!entityId) return
        navigateInShell(`/device?id=${encodeURIComponent(entityId)}`)
      },
      registerRuntimeStateHandler: (stateHandlerEntityKey: any, stateHandlerCallback: any) =>
        self.registerRuntimeStateHandler(stateHandlerEntityKey, stateHandlerCallback, refreshComponentId),
      runtimeStateReady: () => self.runtimeSnapshotReady === true,
      invalidate: () => self.refreshRuntimeComponent(refreshComponentId),
      cleanup: (refreshCleanupCallback: any) =>
        self.registerComponentCleanup(refreshComponentId, refreshCleanupCallback),
    },
    refreshedComponentElement = renderRegisteredComponent2(
      self.runtimePowerComponent(refreshComponentRecord),
      refreshRenderOptions,
    ),
    refreshCanvasScale = Number(self.document.canvas.componentScale || 1)
  refreshCanvasScale !== 1 &&
    ((refreshedComponentElement.style.width = 100 / refreshCanvasScale + '%'),
    (refreshedComponentElement.style.height = 100 / refreshCanvasScale + '%'),
    (refreshedComponentElement.style.transform = 'scale(' + refreshCanvasScale + ')'),
    (refreshedComponentElement.style.transformOrigin = 'top left'))
  const runtimeComponentContent = self.runtimeComponentContent(refreshHostElement)
  if (
    (runtimeComponentContent
      ? runtimeComponentContent.replaceWith(refreshedComponentElement)
      : refreshHostElement.prepend(refreshedComponentElement),
    refreshComponentRecord.type === 'title-button' || refreshComponentRecord.type === 'light-statistics')
  ) {
    const actionHitboxElement = refreshHostElement.querySelector(':scope > .hb-runtime-action-hitbox')
    if (actionHitboxElement) {
      const lightStatisticsSelectionBounds =
        refreshComponentRecord.type === 'light-statistics'
          ? self.updateLightStatisticsSelectionBounds(refreshHostElement, refreshComponentRecord, actionHitboxElement)
          : self.updateTitleButtonSelectionBounds(refreshHostElement, refreshComponentRecord, actionHitboxElement)
      actionHitboxElement.hidden = !lightStatisticsSelectionBounds
    }
  }
  if (refreshComponentRecord.type === 'light-statistics') {
    const refreshActionHitboxElement =
      self.componentSelectionOverlays.get(refreshComponentId)?.querySelector(':scope > .hb-selection-bounds') ||
      refreshHostElement.querySelector(':scope > .hb-selection-bounds')
    refreshActionHitboxElement &&
      (self.updateLightStatisticsSelectionBounds(
        refreshHostElement,
        refreshComponentRecord,
        refreshActionHitboxElement,
      ) ||
        Object.assign(refreshActionHitboxElement.style, {
          left: '0',
          top: '0',
          width: '100%',
          height: '100%',
        }),
      self.updateTransformHandleScale(refreshHostElement, refreshComponentRecord, refreshActionHitboxElement)),
      self.refreshMultiSelectionBounds()
  }
}
export function refreshEditorComponent(self: PanelRenderer, editorComponentId: any) {
  if (!self.options.editable) return false
  const editorComponentRecord = self.componentRecords.get(editorComponentId),
    editorHostElement = self.componentHosts.get(editorComponentId)
  if (!editorComponentRecord || !editorHostElement?.isConnected) return false
  const parentElement = editorHostElement.parentElement
  if (!parentElement) return false
  const baseZIndex =
    parentElement === self.canvas && (self.page.sharedComponentIds || []).includes(editorComponentRecord.id)
      ? 100000
      : 0
  if (editorComponentRecord.type === 'interaction3d' || editorComponentRecord.type === 'group')
    return (
      self.renderComponent(
        editorComponentRecord,
        parentElement,
        baseZIndex,
        new Map([[editorComponentRecord.id, editorHostElement]]),
      ),
      self.syncSelection(),
      true
    )
  if (editorComponentRecord.type === 'floorplan-auto-diagram') {
    const wantsPreviewElement =
        editorComponentRecord.properties?.previewReady === true &&
        (editorComponentRecord.properties?.generated !== true || editorComponentRecord.properties?.previewing === true),
      floorplanPreviewElement = editorHostElement.querySelector('.hb-floorplan-auto-diagram-preview')
    if (!!floorplanPreviewElement === wantsPreviewElement) {
      const editorPosition = editorComponentRecord.position || {},
        isFillLayout = parentElement === self.canvas && editorComponentRecord.properties?.layoutMode === 'fill',
        editorLayoutPosition = isFillLayout
          ? {
              ...editorPosition,
              x: 0,
              y: 0,
              width: Number(self.document.canvas?.width || 2778),
              height: Number(self.document.canvas?.height || 1940),
              rotation: 0,
            }
          : editorPosition,
        editorComponentScale = Math.max(0.01, Math.min(5, Number(editorComponentRecord.style?.scale || 1))),
        rawZIndex = baseZIndex + Number(editorLayoutPosition.zIndex || 1),
        componentZIndex = componentHostZIndex2(editorComponentRecord, rawZIndex, parentElement === self.canvas)
      Object.assign(editorHostElement.style, {
        left: (editorLayoutPosition.x || 0) + 'px',
        top: (editorLayoutPosition.y || 0) + 'px',
        width: (editorLayoutPosition.width || 100) + 'px',
        height: (editorLayoutPosition.height || 100) + 'px',
        zIndex: String(componentZIndex),
        transform:
          'rotate(' +
          (editorLayoutPosition.rotation || 0) +
          'deg) scale(' +
          (isFillLayout ? 1 : editorComponentScale) +
          ')',
      }),
        editorHostElement.style.setProperty('--hb-component-z', String(componentZIndex)),
        editorHostElement.classList.toggle('layout-fill', isFillLayout)
      const floorplanHintElement = editorHostElement.querySelector('.hb-floorplan-auto-diagram-preview-hint'),
        isViewMode = editorComponentRecord.properties?.interactionMode === 'view'
      return (
        floorplanPreviewElement?.classList.toggle('is-view-mode', isViewMode),
        floorplanPreviewElement?.classList.toggle('is-position-mode', !isViewMode),
        floorplanHintElement &&
          (floorplanHintElement.textContent = isViewMode
            ? '拖动旋转 · 右键平移 · 滚轮缩放'
            : '拖动控件调整位置，右下角调整大小'),
        self.syncSelection(),
        self.updateTransformHandleScale(editorHostElement, editorComponentRecord),
        true
      )
    }
  }
  const nextSibling = editorHostElement.nextSibling
  self.cleanupRenderedComponent(editorComponentId)
  for (const cameraCleanupFunction of self.cameraCleanups.get(editorComponentId)?.splice(0) || [])
    cameraCleanupFunction()
  self.cameraCleanups.delete(editorComponentId),
    self.componentEffectLayers.get(editorComponentId)?.remove(),
    self.componentEffectLayers.delete(editorComponentId),
    self.componentAirflowLayers.get(editorComponentId)?.remove(),
    self.componentAirflowLayers.delete(editorComponentId),
    editorHostElement.remove(),
    self.renderComponent(editorComponentRecord, parentElement, baseZIndex)
  const relocatedHostElement = self.componentHosts.get(editorComponentId)
  return (
    relocatedHostElement &&
      nextSibling?.parentElement === parentElement &&
      parentElement.insertBefore(relocatedHostElement, nextSibling),
    self.syncSelection(),
    true
  )
}
export function refreshRuntimeComponents(self: PanelRenderer, dirtyEntityIds: any) {
  const affectedComponentIdSet = new Set()
  for (const dirtyEntityId of dirtyEntityIds || [])
    for (const affectedComponentId of self.runtimeEntityComponentIndex.get(String(dirtyEntityId || '')) || [])
      affectedComponentIdSet.add(affectedComponentId)
  if (!affectedComponentIdSet.size) return
  const runtimeRenderableTypeSet = new Set([
      'icon-button-effect',
      'icon-button',
      'device-button',
      'navigation-button',
      'air-conditioner',
      'scene-mode',
    ]),
    affectedEntityIdSet = new Set(
      [...affectedComponentIdSet].filter((renderableTypeComponentId) =>
        runtimeRenderableTypeSet.has(self.componentRecords.get(renderableTypeComponentId)?.type),
      ),
    )
  affectedEntityIdSet.size && self.updateOptimisticToggleVisuals('', affectedEntityIdSet)
  for (const renderableComponentKey of affectedComponentIdSet) {
    const renderableComponentRecord = self.componentRecords.get(renderableComponentKey)
    if (
      !(
        !renderableComponentRecord ||
        runtimeRenderableTypeSet.has(renderableComponentRecord.type) ||
        ['line-chart', 'camera', 'vacuum-map'].includes(renderableComponentRecord.type)
      )
    ) {
      if (renderableComponentRecord.type === 'flow-line') {
        self.componentHosts
          .get(renderableComponentKey)
          ?.querySelector('.hb-flow-line')
          ?.syncFlowLineState?.(self.states.get(renderableComponentRecord.bindings?.entity?.entityId))
        continue
      }
      self.refreshRuntimeComponent(renderableComponentKey)
    }
  }
}
export function applyEditorComponentUpdates(
  self: PanelRenderer,
  updatedDocument: any,
  updatedPagePath: any,
  componentUpdates: any[] = [],
) {
  if (!self.options.editable || !self.document || !Array.isArray(componentUpdates)) return false
  const validComponentUpdates = componentUpdates
    .map((componentUpdateEntry) => ({
      componentId: String(componentUpdateEntry?.componentId || ''),
      component: componentUpdateEntry?.component,
    }))
    .filter((validComponentUpdate) => validComponentUpdate.componentId && validComponentUpdate.component)
  if (
    validComponentUpdates.length !== componentUpdates.length ||
    validComponentUpdates.some(({ componentId: updatedComponentId, component: updatedComponentPayload }) => {
      const existingComponentRecord = self.componentRecords.get(updatedComponentId)
      return (
        !existingComponentRecord ||
        !self.componentHosts.get(updatedComponentId)?.isConnected ||
        existingComponentRecord.type !== updatedComponentPayload.type
      )
    })
  )
    return false
  const previousEntityIdSet = new Set()
  for (const { componentId: updatedComponentKey } of validComponentUpdates) {
    const updatedComponentRecord = self.componentRecords.get(updatedComponentKey)
    for (const componentEntityId of self.runtimeEntityIdsForComponent(updatedComponentRecord))
      previousEntityIdSet.add(componentEntityId)
  }
  ;(self.document = updatedDocument),
    (self.page =
      self.document.pages?.find((resolvedTargetPage: any) => resolvedTargetPage.path === updatedPagePath) ||
      self.document.pages?.find(
        (fallbackPageRecord: any) => fallbackPageRecord.path === self.document.defaultPagePath,
      ) ||
      self.document.pages?.[0] ||
      null)
  for (const { componentId: replacedComponentId, component: replacedComponentPayload } of validComponentUpdates) {
    const replacedComponentRecord = self.componentRecords.get(replacedComponentId)
    self.unindexRuntimeComponent(replacedComponentId)
    const { children: childComponentList, ...componentRestPayload } = replacedComponentPayload
    for (const staleComponentKey of Object.keys(replacedComponentRecord))
      delete replacedComponentRecord[staleComponentKey]
    Object.assign(replacedComponentRecord, structuredClone(componentRestPayload)),
      childComponentList &&
        (replacedComponentRecord.children = childComponentList.map((childComponentDefinition: any) =>
          self.componentRecords.get(childComponentDefinition.id),
        )),
      self.indexRuntimeComponent(replacedComponentRecord)
  }
  const refreshedComponentIdSet = new Set(
    validComponentUpdates.map(({ componentId: refreshedComponentId }) => refreshedComponentId),
  )
  for (const { componentId: groupRefreshComponentId } of validComponentUpdates) {
    const groupComponentRecord = self.componentRecords.get(groupRefreshComponentId)
    if (groupComponentRecord.type === 'group') {
      for (const nestedComponentRecord of collectComponents2(
        groupComponentRecord.children || [],
        (nestedComponentCandidate) =>
          ['icon-button-effect', 'interaction3d', 'floorplan-auto-diagram'].includes(nestedComponentCandidate.type!),
      ))
        refreshedComponentIdSet.add(nestedComponentRecord.id!)
    }
  }
  for (const refreshableComponentId of refreshedComponentIdSet) self.refreshEditorComponent(refreshableComponentId)
  self.syncSelection()
  const nextEntityIdSet = new Set()
  for (const { componentId: entityRefreshComponentId } of validComponentUpdates)
    for (const refreshedEntityId of self.runtimeEntityIdsForComponent(
      self.componentRecords.get(entityRefreshComponentId),
    ))
      nextEntityIdSet.add(refreshedEntityId)
  return (
    (previousEntityIdSet.size !== nextEntityIdSet.size ||
      [...previousEntityIdSet].some((missingEntityId) => !nextEntityIdSet.has(missingEntityId))) &&
      self.connectRuntime(),
    true
  )
}
export function scheduleRuntimeRender(self: PanelRenderer, scheduledEntityId: any, renderDelayMs = 120) {
  self.destroyed ||
    !self.document ||
    !scheduledEntityId ||
    (self.runtimeRenderEntityIds.add(String(scheduledEntityId)),
    window.clearTimeout(self.runtimeRenderTimer),
    (self.runtimeRenderTimer = window.setTimeout(
      () => {
        self.runtimeRenderTimer = 0
        const scheduledEntityIds = [...self.runtimeRenderEntityIds]
        self.runtimeRenderEntityIds.clear(), self.destroyed || self.refreshRuntimeComponents(scheduledEntityIds)
      },
      Math.max(0, Number(renderDelayMs) || 0),
    )))
}
export function refreshVacuumMapEntity(self: PanelRenderer, vacuumImageEntityId: any) {
  if (self.options.liveMedia === false || !/^(image|camera)\./.test(String(vacuumImageEntityId || ''))) return
  const vacuumImageState = self.states.get(vacuumImageEntityId),
    vacuumImageSource = vacuumMapImageSource2(vacuumImageEntityId, vacuumImageState)
  let hasHandledVacuumImage = false
  for (const [vacuumComponentId, vacuumRuntimeComponentRecord] of self.componentRecords) {
    if (
      vacuumRuntimeComponentRecord.type !== 'vacuum-map' ||
      vacuumRuntimeComponentRecord.bindings?.entity?.entityId !== vacuumImageEntityId
    )
      continue
    const vacuumImageElement = self.componentHosts.get(vacuumComponentId)?.querySelector('.hb-vacuum-map-image')
    vacuumImageElement && ((hasHandledVacuumImage = true), vacuumImageElement.hbSyncVacuumMap?.())
  }
  !hasHandledVacuumImage &&
    vacuumImageEntityId.startsWith('image.') &&
    vacuumMapAvailable2(vacuumImageState) &&
    self.options.liveMedia !== false &&
    self.vacuumMapEntityIds.has(vacuumImageEntityId) &&
    self.runtimeVacuumMapImagePreloader.enqueue(vacuumImageSource)
}
export function disconnectRuntime(self: PanelRenderer) {
  self.pauseRuntimeFlowLines(),
    (self.socketGeneration += 1),
    window.clearTimeout(self.reconnectTimer!),
    (self.reconnectTimer = null),
    window.clearTimeout(self.runtimeWatchdogTimer!),
    (self.runtimeWatchdogTimer = null),
    window.clearTimeout(self.runtimeHydrationRetryTimer!),
    (self.runtimeHydrationRetryTimer = null),
    // 断连后重置恢复判定：否则重连回来的第一帧会被当成「恢复」，白清一遍历史缓存。
    resetEntityRecovery(self),
    // 隐藏控件的观察器与待刷新回调同样要清：它们闭包住整棵组件树。
    resetComponentVisibilityPause(self)
  const socket = self.socket
  if (((self.socket = null), (self.runtimeSubscription = null), !socket || socket.readyState >= WebSocket.CLOSING))
    return
  if (socket!.readyState !== WebSocket.CONNECTING) {
    socket!.close()
    return
  }
  let socketReconnectTimerId: any
  const handleSocketClose = () => {
      window.clearTimeout(socketReconnectTimerId),
        socket!.removeEventListener('open', handleSocketOpen),
        socket!.removeEventListener('close', handleSocketClose)
    },
    handleSocketOpen = () => {
      handleSocketClose(), socket!.readyState < WebSocket.CLOSING && socket!.close()
    }
  socket!.addEventListener('open', handleSocketOpen, {
    once: true,
  }),
    socket!.addEventListener('close', handleSocketClose, {
      once: true,
    }),
    (socketReconnectTimerId = window.setTimeout(handleSocketOpen, 12000))
}
export function scheduleRuntimeHydrationRetry(self: PanelRenderer, subscription: any, socketGenerationValue: any) {
  const isSubscriptionActive = () => {
    const { entityIds: pendingEntityIds, runtimeComponents: pendingRuntimeComponents } = subscription,
      hydrationEntityIdSet = new Set(
        collectComponents2(pendingRuntimeComponents, (lineChartComponent) => lineChartComponent.type === 'line-chart')
          .map((componentWithEntity) => String(componentWithEntity.bindings?.entity?.entityId || ''))
          .filter(Boolean),
      )
    return (
      pendingEntityIds.filter(
        (hydrationEntityId: any) =>
          hydrationEntityIdSet.has(hydrationEntityId) &&
          lineChartRuntimeStateNeedsHydration2(self.states.get(hydrationEntityId)),
      ).length > 0
    )
  }
  if (!isSubscriptionActive()) {
    window.clearTimeout(self.runtimeHydrationRetryTimer!),
      (self.runtimeHydrationRetryTimer = null),
      (self.runtimeHydrationRetryAttempt = 0)
    return
  }
  if (self.runtimeHydrationRetryTimer || !(self.runtimeHydrationRetryAttempt < 5)) return
  self.runtimeHydrationRetryAttempt += 1
  const hydrationRetryDelayMs = Math.min(10000, 500 * 2 ** (self.runtimeHydrationRetryAttempt - 1))
  self.runtimeHydrationRetryTimer = window.setTimeout(() => {
    ;(self.runtimeHydrationRetryTimer = null),
      socketGenerationValue === self.socketGeneration &&
        !self.destroyed &&
        (isSubscriptionActive()
          ? self.connectRuntime({
              force: true,
            })
          : (self.runtimeHydrationRetryAttempt = 0))
  }, hydrationRetryDelayMs)
}
export function refreshHistorySeries(self: PanelRenderer) {
  if (!self.document || self.destroyed || document.visibilityState === 'hidden') return
  const join = [
    self.historyDocumentGeneration,
    self.page?.path || '',
    self.activePopupId || '',
    self.historyPopupGeneration,
  ].join(':')
  return self.historyRefreshCoordinator.request(join, () => self.refreshHistorySeriesPass())
}
export function scheduleHistoryRetry(self: PanelRenderer) {
  if (self.destroyed || isDocumentHidden() || self.historyRetryTimer || self.historyRetryAttempt >= 4) return
  const historyRetryAttempt = self.historyRetryAttempt,
    historyRetryDelayMs = Math.min(8000, 1000 * 2 ** historyRetryAttempt)
  ;(self.historyRetryAttempt += 1),
    (self.historyRetryTimer = window.setTimeout(() => {
      ;(self.historyRetryTimer = 0), self.refreshHistorySeries()
    }, historyRetryDelayMs))
}
export async function refreshHistorySeriesPass(self: PanelRenderer) {
  if (!self.document || self.destroyed || document.visibilityState === 'hidden') return
  const historyDocumentGeneration = self.historyDocumentGeneration,
    historyPopupGeneration = self.historyPopupGeneration,
    pagePathValue = self.page?.path || '',
    historyRequestByEntityId = new Map(),
    registerHistoryRequests = (components: any, requestDefaults: any) => {
      const historyComponents = collectComponents2(
        components,
        (historyComponentFilter) =>
          historyComponentFilter.type === 'line-chart' || historyComponentFilter.type === 'presence-sensor',
      )
      for (const historyComponent of historyComponents) {
        const historyEntityId = historyComponent.bindings?.entity?.entityId
        if (!historyEntityId) continue
        const isPresenceComponent = historyComponent.type === 'presence-sensor',
          minUpdateInterval = Math.max(
            30,
            Math.min(86400, Number(isPresenceComponent ? 300 : historyComponent.properties?.updateInterval || 600)),
          ),
          minHistoryHours = Math.max(
            1,
            Math.min(
              168,
              Number(
                isPresenceComponent
                  ? historyComponent.properties?.historyHours || 24
                  : historyComponent.properties?.hours || 24,
              ),
            ),
          ),
          existingRequest = historyRequestByEntityId.get(historyEntityId)
        historyRequestByEntityId.set(historyEntityId, {
          interval: Math.min(existingRequest?.interval ?? minUpdateInterval, minUpdateInterval),
          hours: Math.max(existingRequest?.hours ?? minHistoryHours, minHistoryHours),
          documentGeneration: historyDocumentGeneration,
          shared: !!(existingRequest?.shared || requestDefaults.shared),
          pagePath: existingRequest?.pagePath ?? requestDefaults.pagePath ?? null,
          popupId: existingRequest?.popupId ?? requestDefaults.popupId ?? null,
          popupGeneration: historyPopupGeneration,
        })
      }
    }
  registerHistoryRequests(self.document.sharedComponents || [], {
    shared: true,
  }),
    registerHistoryRequests(self.page?.components || [], {
      pagePath: pagePathValue,
    })
  const historyPopupEntry = self.activePopupId
      ? (self.document.customPopups || []).find(
          (historyPopupModule: any) => String(historyPopupModule.id || '') === self.activePopupId,
        )
      : null,
    pendingHistoryRequests: any[] = []
  for (const lineChartModule of historyPopupEntry?.modules || [])
    lineChartModule.type === 'line-chart' &&
      lineChartModule.entityId &&
      pendingHistoryRequests.push({
        type: 'line-chart',
        bindings: {
          entity: {
            entityId: lineChartModule.entityId,
          },
        },
        properties: syncedLineChartProperties2(
          self.document,
          self.page,
          lineChartModule.entityId,
          lineChartModule.properties,
        ),
      })
  registerHistoryRequests(pendingHistoryRequests, {
    popupId: self.activePopupId || null,
  })
  const requestTimestamp = Date.now()
  let hasHistoryChanged = false,
    shouldRetryHistory = false
  self.historyRequestPolicy.retain(new Set(historyRequestByEntityId.keys()))
  const requestEntries = [...historyRequestByEntityId],
    getHistoryRequestSnapshot = () => ({
      documentGeneration: self.historyDocumentGeneration,
      pagePath: self.page?.path || '',
      popupId: self.activePopupId || null,
      popupGeneration: self.historyPopupGeneration,
    }),
    fetchHistorySeries = async () => {
      for (; requestEntries.length; ) {
        const [shift2, shift3] = requestEntries.shift()!
        if (
          self.destroyed ||
          isDocumentHidden() ||
          !historyRequestStillRelevant2(shift3, getHistoryRequestSnapshot()) ||
          !self.historyRequestPolicy.canRequest(shift2)
        )
          continue
        const cachedSeries = self.historySeries.get(shift2),
          cachedSeriesEntry = self.historySeriesCache.get(historySeriesCacheKey2(shift2, shift3.hours)),
          combinedSeries = [cachedSeries, cachedSeriesEntry]
            .filter(
              (seriesEntry) => seriesEntry && seriesEntry.hours === shift3.hours && Array.isArray(seriesEntry.points),
            )
            .sort((seriesEntryA, seriesEntryB) => seriesEntryB.fetchedAt - seriesEntryA.fetchedAt)[0]
        if (combinedSeries && requestTimestamp - combinedSeries.fetchedAt < shift3.interval * 1000) {
          cachedSeries !== combinedSeries &&
            (self.historySeries.set(shift2, combinedSeries), (hasHistoryChanged = true))
          continue
        }
        if (self.historyFetches.has(shift2)) continue
        self.historyFetches.add(shift2)
        const abortController = typeof AbortController == 'function' ? new AbortController() : null
        abortController && self.historyAbortControllers.add(abortController)
        const historyFetchTimer = window.setTimeout(() => abortController?.abort(), HISTORY_FETCH_TIMEOUT_MS2)
        try {
          const historyResponse = await fetch(
            '/api/v1/ha/history?entityId=' + encodeURIComponent(shift2) + '&hours=' + shift3.hours,
            {
              credentials: 'same-origin',
              headers: {
                Accept: 'application/json',
              },
              ...(abortController
                ? {
                    signal: abortController.signal,
                  }
                : {}),
            },
          )
          if (!historyResponse.ok) {
            if (!historyRequestStillRelevant2(shift3, getHistoryRequestSnapshot()) || self.destroyed) continue
            shouldRetryHistory =
              Number.isFinite(self.historyRequestPolicy.failure(shift2, historyResponse.status)) || shouldRetryHistory
            continue
          }
          const json = await historyResponse.json()
          if (
            self.destroyed ||
            isDocumentHidden() ||
            !historyRequestStillRelevant2(shift3, getHistoryRequestSnapshot())
          )
            continue
          if (!Array.isArray(json.points)) throw new Error('历史数据格式异常')
          self.historyRequestPolicy?.success(shift2)
          const historySeriesOptions = {
            points: json.points,
            hours: shift3.hours,
            fetchedAt: Date.now(),
          }
          self.historySeries.set(shift2, historySeriesOptions),
            cacheHistorySeries2(self.historySeriesCache, shift2, historySeriesOptions),
            (hasHistoryChanged = true)
        } catch (historyFetchError: any) {
          if (
            self.destroyed ||
            isDocumentHidden() ||
            abortController?.signal.reason === 'lifecycle' ||
            !historyRequestStillRelevant2(shift3, getHistoryRequestSnapshot())
          )
            continue
          self.historyRequestPolicy.failure(shift2),
            historyFetchError?.name === 'AbortError' &&
              window.HomeOSLog?.report!('warning', '网络请求', '历史曲线请求超时', {
                entityId: shift2,
                phase: 'history-timeout',
                path: '/api/v1/ha/history',
                durationMs: HISTORY_FETCH_TIMEOUT_MS2,
              })!,
            (shouldRetryHistory = true)
        } finally {
          window.clearTimeout(historyFetchTimer),
            self.historyFetches.delete(shift2),
            self.historyAbortControllers.delete(abortController!)
        }
      }
    }
  if (
    (await Promise.all(
      Array.from(
        {
          length: Math.min(2, requestEntries.length),
        },
        () => fetchHistorySeries(),
      ),
    ),
    shouldRetryHistory && !self.destroyed ? self.scheduleHistoryRetry() : (self.historyRetryAttempt = 0),
    hasHistoryChanged && !self.destroyed)
  ) {
    self.detailsStateSync?.refreshHistory?.()
    for (const historyChartRefresher of self.historyChartRefreshers) historyChartRefresher()
  }
}

/**
 * 隐藏控件的运行暂停（隐藏的仪表盘控件和分组暂停运行，重新显示时自动恢复）。
 *
 * 为什么值得单独做：仪表盘上「隐藏」通常只是把容器 `display:none`，但控件自己并不知道 ——
 * 每次状态推送仍然会重建一遍 DOM（折线图还会重画整条路径）。一个藏着十几张图表的页面
 * 在后台持续刷新，是整个面板掉帧的主要来源之一。
 *
 * 判据（按代价从低到高，命中即暂停）：
 * 1. 已卸载（`isConnected === false`）；
 * 2. 没有布局盒（`getClientRects.length === 0`：`display:none` 或零尺寸）；
 * 3. 计算样式是 `display:none` / `visibility:hidden`（覆盖 `content-visibility` 之类不产生盒子的写法）。
 *
 * 恢复用 `IntersectionObserver`：隐藏容器被重新显示时浏览器会自动补一次回调，
 * 不需要轮询，也不需要在业务代码里手动调用「恢复了」。
 *
 * **编辑态一律不暂停**：编辑器里隐藏的控件仍然要能被选中、能在属性面板里显示数据。
 */

type ResumeCallback = () => void

type PauseState = {
  observer: IntersectionObserver | null
  pending: Map<string, ResumeCallback>
  hosts: Map<string, HTMLElement>
}

const stateByOwner = new WeakMap<object, PauseState>()

function stateFor(owner: object): PauseState {
  const existing = stateByOwner.get(owner)
  if (existing) return existing
  const created: PauseState = { observer: null, pending: new Map(), hosts: new Map() }
  stateByOwner.set(owner, created)
  return created
}

/** 元素当前是否「不可见」到可以暂停。 */
export function hostIsHidden(host: HTMLElement | null | undefined): boolean {
  if (!host || !host.isConnected) return true
  if (host.getClientRects().length === 0) return true
  const view = host.ownerDocument?.defaultView
  if (!view) return false
  const style = view.getComputedStyle(host)
  return style.display === 'none' || style.visibility === 'hidden'
}

/** `hostIsHidden` 同一批次内的缓存窗口（毫秒）。 */
const HIDDEN_CHECK_WINDOW_MS = 32
const hiddenCheckCache = new WeakMap<object, { checkedAtMs: number; hidden: boolean }>()

/**
 * 同一渲染批次内复用可见性判定。
 *
 * `scheduleRuntimeRender` 用 120ms 防抖把一批组件放在同一次任务里刷新；批内可见性
 * 不会变化，所以 32ms 的窗口足够去重，又不会让「刚好变可见」等太久
 * （真的变化会由 IntersectionObserver 再触发一次刷新）。
 */
function hostIsHiddenWithinBatch(host: HTMLElement | null | undefined): boolean {
  if (!host || !host.isConnected) return true
  const nowMs = performance.now()
  const cached = hiddenCheckCache.get(host)
  if (cached && nowMs - cached.checkedAtMs < HIDDEN_CHECK_WINDOW_MS) return cached.hidden
  const hidden = hostIsHidden(host)
  hiddenCheckCache.set(host, { checkedAtMs: nowMs, hidden })
  return hidden
}

/**
 * 记下「这个控件暂停了、恢复时要重新渲染一次」。
 *
 * 同一控件重复标记只保留最后一次回调：恢复只需要跑最新的一次，
 * 把期间所有状态变化合并成一次重绘 —— 这正是暂停想要的效果。
 */
export function deferComponentRefresh(
  owner: object,
  componentId: string,
  host: HTMLElement,
  resume: ResumeCallback,
): void {
  const state = stateFor(owner)
  state.pending.set(componentId, resume)
  if (state.hosts.get(componentId) === host) return
  state.hosts.set(componentId, host)
  state.observer ??= createObserver(state)
  state.observer?.observe(host)
}

function createObserver(state: PauseState): IntersectionObserver | null {
  if (typeof IntersectionObserver !== 'function') return null
  return new IntersectionObserver((observedEntries) => {
    for (const entry of observedEntries) {
      if (!entry.isIntersecting) continue
      // 只处理「重新出现」的：一直在视野内的元素不需要额外动作（它们的刷新本来就会执行）。
      for (const [componentId, host] of state.hosts) {
        if (host !== entry.target) continue
        state.hosts.delete(componentId)
        state.observer?.unobserve(host)
        const resume = state.pending.get(componentId)
        state.pending.delete(componentId)
        resume?.()
      }
    }
  })
}

/** 控件被卸载 / 重新挂载时清掉它的观察与待刷新回调。 */
export function forgetComponentRefresh(owner: object, componentId: string): void {
  const state = stateByOwner.get(owner)
  if (!state) return
  const host = state.hosts.get(componentId)
  if (host) state.observer?.unobserve(host)
  state.hosts.delete(componentId)
  state.pending.delete(componentId)
}

/** 销毁渲染器时清空：观察器本身不持有 DOM，但待刷新回调会闭包住整棵组件树。 */
export function resetComponentVisibilityPause(owner: object): void {
  const state = stateByOwner.get(owner)
  if (!state) return
  state.observer?.disconnect()
  state.pending.clear()
  state.hosts.clear()
  stateByOwner.delete(owner)
}
