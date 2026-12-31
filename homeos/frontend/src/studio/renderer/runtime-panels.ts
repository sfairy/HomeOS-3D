import { airflowLayerGeometry } from './geometry/transform-geometry'
import {
  coverComponentIsDream,
  iconButtonEffectLightVisualAwaiting,
  patchRegisteredComponent,
  renderAirConditionerAirflowLayer,
  renderRegisteredComponent,
  vacuumMapImageSource,
} from './registry/index'
import {
  coverMotorIsReversedForComponent,
  coverSupportsService,
  coverToggleServiceForComponent,
  reportedCoverState,
  relatedAirerCurrentPositionSensor,
  relatedAirerLightEntity,
  relatedAirerMotorActionEntities,
  relatedAirerMotorSpeedSensor,
  relatedAirerPositionNumberEntity,
  relatedCoverMotorReverseEntity,
  relatedDeviceDomainEntity,
  relatedDeviceEntity,
  relatedWaterHeaterEntities,
  runtimeCoverStateIsActive,
  runtimeEntityStateIsActive,
} from './controls/cover-runtime'
import { componentHostZIndex, effectFadeDuration } from './geometry/effect-geometry'
import { entityPowerIsOn, entityToggleCommand, optimisticToggleState } from './entity-power'
import type { PanelRenderer } from './renderer-types'
import { ComponentPayload } from './renderer-types'
import { randomUUID } from '@/core/base/random-uuid'
import {
  componentSupportsAction,
  entityHydrationMessage,
  isDocumentHidden,
  maxRuntimeEntitySubscriptions,
} from './renderer-primitives'
import { saverActive } from './display-visibility'
import { includeSun } from '@/studio/shared/day-night/phase'
import { effectiveAppearance } from '@/studio/shared/day-night/appearance'
import { componentCalendarEnabled } from '../shared/action-rules'
import { gestureTarget, hasGestureTargets, independentCommand } from '../shared/independent-actions'
import { scriptTarget } from '../shared/script-actions'
import { isVirtualEntityId } from '../shared/virtual-entities'
import { interaction3dControlTimeout } from '../shared/util/control-timeout'
import { EVENT_LOG_WALL_AUTO_ENTITY_LIMIT, isEventLogWallAutoEntity } from './controls/event-log-runtime'
import {
  collectComponents,
  collectEntityIds,
  lineChartRuntimeStateNeedsHydration as lineChartRuntimeStateNeedsHydrationImpl,
  syncedLineChartProperties,
} from './document'
import {
  entityMetadataIsAvailable,
  relatedVacuumBatteryEntity,
  relatedVacuumStatusEntities,
  vacuumMapAvailable,
} from '@/studio/shared/device'
import { navigateInShell } from '@/studio/platform/shell-navigation'
import { presenceMotionEventConfig } from '@/studio/renderer/controls/presence-runtime'
import { isOlderFrameTimestamp } from '@homeos/shared/ha/frame-timestamp'
import {
  HISTORY_FETCH_TIMEOUT_MS,
  cacheHistorySeries,
  historyRequestStillRelevant,
  historySeriesCacheKey,
} from './caches'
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
type HistoryRecoveryTarget = {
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
function entityIsAvailable(state: unknown): boolean {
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
function noteEntityAvailability(owner: object, entityId: string, state: unknown): boolean {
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
function handleEntityRecovered(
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
function resetEntityRecovery(owner: object): void {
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
  return entityPowerIsOn(
    String(optimisticEntityId || ''),
    optimisticInputPayload?.newState || optimisticInputPayload,
    matchingEffectComponent || {},
  ) === pendingOptimisticState.desiredActive
    ? pendingOptimisticState.desiredActive === true &&
      matchingEffectComponent?.type === 'icon-button-effect' &&
      iconButtonEffectLightVisualAwaiting(matchingEffectComponent, {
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
      componentPowerEntityId = optimisticEntityIdValue
        ? self.powerEntityId(optimisticComponentRecord, optimisticEntityIdValue)
        : ''
    if (
      !optimisticEntityIdValue ||
      (componentIdFilterSet
        ? !componentIdFilterSet.has(optimisticComponentId)
        : componentPowerEntityId !== optimisticToggleEntityId)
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
    const optimisticEntityState = self.states.get(componentPowerEntityId),
      startsWith = String(componentPowerEntityId || '').startsWith('cover.'),
      isCoverDream =
        startsWith &&
        coverComponentIsDream(
          optimisticComponentRecord,
          componentPowerEntityId,
          optimisticEntityState,
          self.entityMetadata,
        ),
      runtimePowerComponent = self.runtimePowerComponent(optimisticComponentRecord, optimisticEntityIdValue),
      isActiveStateDesired = startsWith
        ? isCoverDream
          ? runtimeEntityStateIsActive(optimisticEntityState)
          : runtimeCoverStateIsActive(optimisticEntityState)
        : entityPowerIsOn(componentPowerEntityId, optimisticEntityState, runtimePowerComponent),
      previewStateText = self.componentPreviewStates.get(optimisticComponentId) || 'auto',
      isStateOptimistic =
        previewStateText === 'on'
          ? true
          : previewStateText === 'off'
            ? false
            : startsWith &&
                coverMotorIsReversedForComponent(
                  optimisticComponentRecord,
                  self.entityMetadata,
                  self.states,
                  componentPowerEntityId,
                )
              ? !isActiveStateDesired
              : isActiveStateDesired,
      optimisticHostElement = self.componentHosts.get(optimisticComponentId)
    if (optimisticComponentRecord.type === 'icon-button-effect') {
      if (!optimisticHostElement) {
        self.cleanupRenderedComponent(optimisticComponentId)
      } else {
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
          effectLayerPatched =
            !!existingEffectLayerElement &&
            patchRegisteredComponent(runtimePowerComponent, effectLayerRenderOptions, existingEffectLayerElement)
        if (!effectLayerPatched) {
          self.cleanupRenderedComponent(optimisticComponentId)
          const newEffectLayerElement = renderRegisteredComponent(runtimePowerComponent, effectLayerRenderOptions),
            effectCanvasScale = Number(self.document.canvas.componentScale || 1)
          effectCanvasScale !== 1 &&
            ((newEffectLayerElement.style.width = 100 / effectCanvasScale + '%'),
            (newEffectLayerElement.style.height = 100 / effectCanvasScale + '%'),
            (newEffectLayerElement.style.transform = 'scale(' + effectCanvasScale + ')'),
            (newEffectLayerElement.style.transformOrigin = 'top left'))
          existingEffectLayerElement
            ? existingEffectLayerElement.replaceWith(newEffectLayerElement)
            : optimisticHostElement.prepend(newEffectLayerElement)
        }
      }
    }
    if (['icon-button', 'device-button', 'navigation-button'].includes(optimisticComponentRecord.type)) {
      if (!optimisticHostElement) {
        self.cleanupRenderedComponent(optimisticComponentId)
      } else {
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
          conditionerPatched =
            !!existingConditionerElement &&
            patchRegisteredComponent(runtimePowerComponent, conditionerRenderOptions, existingConditionerElement)
        if (!conditionerPatched) {
          self.cleanupRenderedComponent(optimisticComponentId)
          const newConditionerElement = renderRegisteredComponent(runtimePowerComponent, conditionerRenderOptions),
            conditionerCanvasScale = Number(self.document.canvas.componentScale || 1)
          conditionerCanvasScale !== 1 &&
            ((newConditionerElement.style.width = 100 / conditionerCanvasScale + '%'),
            (newConditionerElement.style.height = 100 / conditionerCanvasScale + '%'),
            (newConditionerElement.style.transform = 'scale(' + conditionerCanvasScale + ')'),
            (newConditionerElement.style.transformOrigin = 'top left'))
          existingConditionerElement
            ? existingConditionerElement.replaceWith(newConditionerElement)
            : optimisticHostElement.prepend(newConditionerElement)
        }
        if (optimisticComponentRecord.type === 'device-button') {
          const conditionerActionHitboxElement = optimisticHostElement.querySelector(
            ':scope > .hb-runtime-action-hitbox',
          )
          conditionerActionHitboxElement &&
            (conditionerActionHitboxElement.hidden = !self.updateDeviceButtonSelectionBounds(
              optimisticHostElement,
              optimisticComponentRecord,
              conditionerActionHitboxElement,
            ))
        }
      }
    }
    if (optimisticComponentRecord.type === 'air-conditioner') {
      if (!optimisticHostElement) {
        self.cleanupRenderedComponent(optimisticComponentId)
      } else {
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
          airflowPatched =
            !!existingAirflowElement &&
            patchRegisteredComponent(runtimePowerComponent, airflowRenderOptions, existingAirflowElement)
        if (!airflowPatched) {
          self.cleanupRenderedComponent(optimisticComponentId)
          const newAirflowElement = renderRegisteredComponent(runtimePowerComponent, airflowRenderOptions),
            airflowCanvasScale = Number(self.document.canvas.componentScale || 1)
          airflowCanvasScale !== 1 &&
            ((newAirflowElement.style.width = 100 / airflowCanvasScale + '%'),
            (newAirflowElement.style.height = 100 / airflowCanvasScale + '%'),
            (newAirflowElement.style.transform = 'scale(' + airflowCanvasScale + ')'),
            (newAirflowElement.style.transformOrigin = 'top left'))
          existingAirflowElement
            ? existingAirflowElement.replaceWith(newAirflowElement)
            : optimisticHostElement.prepend(newAirflowElement)
        }
        // 气流层优先复用已有节点：仅 SVG 数据源变化时更新 src，避免每次状态刷新都重建图层并重启气流动画。
        const existingAirflowLayerElement = self.componentAirflowLayers.get(optimisticComponentId),
          nextAirflowLayerElement = renderAirConditionerAirflowLayer(runtimePowerComponent, airflowRenderOptions)
        if (!nextAirflowLayerElement) {
          existingAirflowLayerElement?.remove()
          self.componentAirflowLayers.delete(optimisticComponentId)
        } else {
          const airflowLayerElement = existingAirflowLayerElement || nextAirflowLayerElement
          if (existingAirflowLayerElement) {
            const previousAirflowImageElement = existingAirflowLayerElement.querySelector('img'),
              nextAirflowImageElement = nextAirflowLayerElement.querySelector('img')
            previousAirflowImageElement &&
              nextAirflowImageElement &&
              previousAirflowImageElement.getAttribute('src') !== nextAirflowImageElement.getAttribute('src') &&
              previousAirflowImageElement.setAttribute('src', nextAirflowImageElement.getAttribute('src') || '')
          }
          const isAirflowGrouped = optimisticHostElement.parentElement !== self.canvas,
            airflowGeometry = airflowLayerGeometry(optimisticComponentRecord, {
              grouped: isAirflowGrouped,
            }),
            airflowZIndex = Number(
              optimisticHostElement.style.getPropertyValue('--hb-component-z') ||
                optimisticComponentRecord.position?.zIndex ||
                1,
            )
          airflowLayerElement.dataset.airflowFor === optimisticComponentId ||
            (airflowLayerElement.dataset.airflowFor = optimisticComponentId)
          const shouldHideAirflowLayer = optimisticComponentRecord.style?.visible === false
          airflowLayerElement.hidden !== shouldHideAirflowLayer && (airflowLayerElement.hidden = shouldHideAirflowLayer)
          const nextAirflowStyle: Record<string, string> = {
            left: airflowGeometry.left + 'px',
            top: airflowGeometry.top + 'px',
            width: airflowGeometry.width + 'px',
            height: airflowGeometry.height + 'px',
            zIndex: String(airflowZIndex),
            transform: 'rotate(' + airflowGeometry.rotation + 'deg) scale(' + airflowGeometry.scale + ')',
          }
          for (const [styleProperty, styleValue] of Object.entries(nextAirflowStyle))
            airflowLayerElement.style[styleProperty] !== styleValue &&
              (airflowLayerElement.style[styleProperty] = styleValue)
          if (!existingAirflowLayerElement) {
            isAirflowGrouped
              ? optimisticHostElement.append(airflowLayerElement)
              : self.canvas.insertBefore(airflowLayerElement, optimisticHostElement)
            self.componentAirflowLayers.set(optimisticComponentId, airflowLayerElement)
          }
          self.options.editable &&
            self.selectedComponentIds.size === 1 &&
            self.selectedComponentId === optimisticComponentId &&
            self.componentSelectionLayers.get(optimisticComponentId) === 'airflow' &&
            self.syncSelection()
        }
      }
    }
    if (optimisticComponentRecord.type !== 'icon-button-effect') continue
    const componentEffectLayerElement = self.componentEffectLayers.get(optimisticComponentId)
    self.syncEffectLayerLightVisual(optimisticComponentRecord, componentEffectLayerElement)
    self.setEffectLayerActive(
      componentEffectLayerElement,
      isStateOptimistic,
      effectFadeDuration(optimisticComponentRecord),
    )
  }
}
export function applyOptimisticToggle(
  self: PanelRenderer,
  optimisticToggleTarget: any,
  optimisticComponent: any = null,
) {
  const optimisticEntityIdString = optimisticToggleTarget,
    optimisticPowerEntityId = self.powerEntityId(optimisticComponent, optimisticEntityIdString),
    optimisticStateRecord = self.states.get(optimisticPowerEntityId),
    optimisticStatePayload = optimisticStateRecord?.newState ||
      optimisticStateRecord || {
        entityId: optimisticPowerEntityId,
        attributes: {} as Record<string, any>,
      },
    isCoverEntityId = String(optimisticPowerEntityId || '').startsWith('cover.'),
    isDreamCover =
      isCoverEntityId &&
      coverComponentIsDream(optimisticComponent, optimisticPowerEntityId, optimisticStateRecord, self.entityMetadata),
    optimisticPowerComponent = self.runtimePowerComponent(optimisticComponent, optimisticEntityIdString),
    isCoverOpen = !(isCoverEntityId
      ? isDreamCover
        ? runtimeEntityStateIsActive(optimisticStateRecord)
        : runtimeCoverStateIsActive(optimisticStateRecord)
      : entityPowerIsOn(optimisticPowerEntityId, optimisticStateRecord, optimisticPowerComponent)),
    coverTogglePayload = isCoverEntityId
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
      : optimisticToggleState(optimisticPowerEntityId, optimisticStatePayload, optimisticPowerComponent)
  if (isCoverOpen && String(optimisticPowerEntityId || '').startsWith('light.')) {
    const cachedLightVisualState = self.cachedLightVisualState(optimisticPowerEntityId)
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
    optimisticEntityKey = String(optimisticPowerEntityId || ''),
    optimisticPendingRecord = {
      desiredActive: isCoverOpen,
      expiresAt: Date.now() + 8000,
    }
  self.pendingOptimisticStates.set(optimisticEntityKey, optimisticPendingRecord)
  const optimisticTimeoutId = window.setTimeout(() => {
    self.pendingOptimisticStates.get(optimisticEntityKey) === optimisticPendingRecord &&
      (self.pendingOptimisticStates.delete(optimisticEntityKey),
      self.states.get(optimisticPowerEntityId) === confirmedOptimisticState &&
        (optimisticStateRecord === undefined
          ? self.states.delete(optimisticPowerEntityId)
          : self.states.set(optimisticPowerEntityId, optimisticStateRecord),
        self.updateOptimisticToggleVisuals(optimisticPowerEntityId)))
  }, 8000)
  return (
    self.states.set(optimisticPowerEntityId, confirmedOptimisticState),
    self.updateOptimisticToggleVisuals(optimisticPowerEntityId),
    () => {
      window.clearTimeout(optimisticTimeoutId)
      self.pendingOptimisticStates.get(optimisticEntityKey) === optimisticPendingRecord &&
        self.pendingOptimisticStates.delete(optimisticEntityKey)
      self.states.get(optimisticPowerEntityId) === confirmedOptimisticState &&
        (optimisticStateRecord === undefined
          ? self.states.delete(optimisticPowerEntityId)
          : self.states.set(optimisticPowerEntityId, optimisticStateRecord),
        self.updateOptimisticToggleVisuals(optimisticPowerEntityId))
    }
  )
}

/** 实体状态是否不可用（与上游 `Nt` 同口径）。`button` 的 `unknown` 视作可用。 */
function runtimeEntityStateUnavailable(state: any, isButtonEntity = false, isInputText = false): boolean {
  const resolved = state?.newState || state
  if (isInputText ? resolved?.state == null : !resolved?.state) return true
  if (resolved.available === false || resolved.state === 'unavailable') return true
  return resolved.state === 'unknown' && !(isButtonEntity && resolved.available === true)
}

export function guardTouchNavigationClick(self: PanelRenderer, { clientX, clientY, pointerId, pointerType }: any) {
  self.clearTouchNavigationClick?.()
  const containerElement = self.container
  const release = () => {
    window.clearTimeout(guardTimerId)
    containerElement.removeEventListener('pointerdown', release, true)
    containerElement.removeEventListener('click', guardClick, true)
    if (self.clearTouchNavigationClick === release) self.clearTouchNavigationClick = null
  }
  const guardClick = (clickEvent: any) => {
    if (
      !clickEvent.detail ||
      Math.hypot(clickEvent.clientX - clientX, clickEvent.clientY - clientY) > 4 ||
      (clickEvent.pointerType === pointerType && clickEvent.pointerId !== pointerId)
    ) {
      return
    }
    release()
    clickEvent.preventDefault()
    clickEvent.stopImmediatePropagation()
  }
  const guardTimerId = window.setTimeout(release, 700)
  self.clearTouchNavigationClick = release
  containerElement.addEventListener('pointerdown', release, true)
  containerElement.addEventListener('click', guardClick, true)
}

export function bindRuntimeActions(
  self: PanelRenderer,
  actionHostElement: any,
  actionOptions: any,
  sceneDefaultHandler: (() => any) | null = null,
) {
  let tapTimeoutId: any = null,
    pointerUpTapTimeoutId: any = null,
    holdTimeoutId: any = null,
    clickSingleTapReady = false,
    activePointerRecord: any = null,
    lastTapRecord: any = null,
    tapCooldownUntil = 0,
    optimisticRollbackHandler: any = null,
    optimisticPreviousState: any,
    controlCheckEpoch: number | undefined = undefined
  const hasGestureOverrides = hasGestureTargets(actionOptions),
    resolveTriggerAction = (trigger: string) => {
      if (scriptTarget(actionOptions, trigger)) return { type: 'run-script', trigger }
      if (gestureTarget(actionOptions, trigger)) return { type: 'independent', trigger }
      if (sceneDefaultHandler) return trigger === 'tap' ? { type: 'scene-default' } : null
      const configuredAction = actionOptions.actions?.[trigger]
      return componentSupportsAction(actionOptions, configuredAction) ? configuredAction : null
    },
    tap = resolveTriggerAction('tap'),
    doubleTap = resolveTriggerAction('doubleTap'),
    hold = resolveTriggerAction('hold'),
    hasTapAction = !!(tap?.type && tap.type !== 'none'),
    hasDoubleTapAction = !!(doubleTap?.type && doubleTap.type !== 'none'),
    hasHoldAction = !!(hold?.type && hold.type !== 'none'),
    calendarTriggerElement =
      componentCalendarEnabled(actionOptions) &&
      tap?.type === 'more-info' &&
      (tap.data?.popupSource || 'current') === 'current'
        ? actionHostElement
        : null,
    runTapAction = (runtimeOptions: Record<string, any> = {}, activation: 'keyboard' | 'pointer' = 'pointer') =>
      tap?.type === 'scene-default'
        ? sceneDefaultHandler?.()
        : calendarTriggerElement
          ? self.runAction(actionOptions, tap, {
              ...runtimeOptions,
              calendarTrigger: calendarTriggerElement,
              calendarActivation: activation,
            })
          : self.runAction(
              actionOptions,
              tap,
              hasGestureOverrides ? { ...runtimeOptions, gestureHost: actionHostElement } : runtimeOptions,
            ),
    displayConnection = self.options?.displayConnection,
    actionAllowed = (actionRecord: any) => {
      if (
        !displayConnection ||
        actionRecord?.type !== 'toggle' ||
        isVirtualEntityId(actionOptions.bindings?.entity?.entityId)
      )
        return true
      if (
        displayConnection.controlsAvailable &&
        (controlCheckEpoch === undefined || controlCheckEpoch === displayConnection.epoch)
      )
        return true
      displayConnection.controlError?.()
      return false
    },
    applyOptimisticTap = () => {
      if (optimisticRollbackHandler || tap?.type !== 'toggle') return
      const bindingEntityId = actionOptions.bindings?.entity?.entityId
      if (!bindingEntityId || isVirtualEntityId(bindingEntityId)) return
      const powerEntityId = self.powerEntityId(actionOptions, bindingEntityId),
        currentState = self.states.get(powerEntityId)
      if (
        ['button', 'script'].includes(String(powerEntityId || '').split('.', 1)[0]) ||
        runtimeEntityStateUnavailable(currentState)
      )
        return
      optimisticPreviousState = currentState
      optimisticRollbackHandler = self.applyOptimisticToggle(bindingEntityId, actionOptions)
    },
    clearTapState = () => {
      optimisticRollbackHandler?.()
      optimisticRollbackHandler = null
      optimisticPreviousState = undefined
    },
    resetPointerState = (inputSource: 'keyboard' | 'pointer' = 'pointer') => {
      const rollbackHandler = optimisticRollbackHandler,
        previousEntityState = optimisticPreviousState
      optimisticRollbackHandler = null
      optimisticPreviousState = undefined
      hasTapAction &&
        runTapAction(
          {
            optimisticAlreadyApplied: !!rollbackHandler,
            optimisticRollback: rollbackHandler,
            optimisticPreviousState: previousEntityState,
          },
          inputSource,
        )
    },
    clearHoldTimer = () => {
      window.clearTimeout(holdTimeoutId)
      holdTimeoutId = null
    },
    clearPointerSession = () => {
      clearHoldTimer()
      activePointerRecord = null
      holdTriggered = false
      window.removeEventListener?.('blur', handleWindowBlur)
    },
    handleWindowBlur = () => {
      clearPointerSession()
      clickSingleTapReady = false
    }
  let holdTriggered = false
  // A3：键盘激活（Enter / Space）复用 click 的二择语义，避免与 pointer click 双触发。
  const isKeyboardActionHost = () =>
      actionHostElement.getAttribute('role') === 'button' && actionHostElement.tabIndex >= 0 && !calendarTriggerElement,
    activateActionByKeyboard = () => {
      if (hasDoubleTapAction) {
        clearTapState()
        if (!actionAllowed(tap)) return
        applyOptimisticTap()
        window.clearTimeout(tapTimeoutId)
        tapTimeoutId = window.setTimeout(() => {
          tapTimeoutId = null
          clickSingleTapReady = hasTapAction
          resetPointerState('keyboard')
        }, 500)
      } else if (hasTapAction) {
        actionAllowed(tap) && runTapAction({}, 'keyboard')
      } else if (hasHoldAction && actionAllowed(hold)) {
        self.runAction(actionOptions, hold, hasGestureOverrides ? { gestureHost: actionHostElement } : {})
      }
    },
    handleKeyboardActivation = (keyboardEvent: any) => {
      if (
        keyboardEvent.repeat ||
        keyboardEvent.target !== actionHostElement ||
        !isKeyboardActionHost() ||
        (keyboardEvent.key !== 'Enter' && keyboardEvent.key !== ' ' && keyboardEvent.key !== 'Spacebar')
      )
        return
      keyboardEvent.preventDefault()
      keyboardEvent.stopPropagation()
      clickSingleTapReady = false
      activateActionByKeyboard()
    }
  actionHostElement.style.touchAction = 'manipulation'
  if (calendarTriggerElement) {
    const calendarTrigger = calendarTriggerElement as HTMLElement
    calendarTrigger.tabIndex = 0
    calendarTrigger.classList.add('hb-calendar-trigger')
    calendarTrigger.setAttribute('role', 'button')
    calendarTrigger.setAttribute('aria-haspopup', 'dialog')
    let calendarSpacePressed = false
    const calendarKeyAllowed = (keyboardEvent: KeyboardEvent) =>
        !keyboardEvent.altKey && !keyboardEvent.ctrlKey && !keyboardEvent.metaKey,
      handleCalendarKeydown = (keyboardEvent: KeyboardEvent) => {
        if (keyboardEvent.repeat || keyboardEvent.target !== calendarTrigger || !calendarKeyAllowed(keyboardEvent))
          return
        if (keyboardEvent.key !== 'Enter' && keyboardEvent.key !== ' ') return
        keyboardEvent.preventDefault()
        keyboardEvent.key === 'Enter' ? runTapAction({}, 'keyboard') : (calendarSpacePressed = true)
      },
      handleCalendarKeyup = (keyboardEvent: KeyboardEvent) => {
        if (keyboardEvent.key !== ' ' || !calendarSpacePressed) return
        calendarSpacePressed = false
        if (!calendarKeyAllowed(keyboardEvent)) return
        keyboardEvent.preventDefault()
        runTapAction({}, 'keyboard')
      },
      handleCalendarBlur = () => {
        calendarSpacePressed = false
      }
    calendarTrigger.addEventListener('keydown', handleCalendarKeydown)
    calendarTrigger.addEventListener('keyup', handleCalendarKeyup)
    calendarTrigger.addEventListener('blur', handleCalendarBlur)
    self.cleanups.push(() => {
      calendarTrigger.removeEventListener('keydown', handleCalendarKeydown)
      calendarTrigger.removeEventListener('keyup', handleCalendarKeyup)
      calendarTrigger.removeEventListener('blur', handleCalendarBlur)
    })
  }
  actionHostElement.addEventListener('contextmenu', (menuPointerEvent: any) => menuPointerEvent.preventDefault())
  actionHostElement.addEventListener('selectstart', (selectStartEvent: any) => selectStartEvent.preventDefault())
  actionHostElement.addEventListener('dragstart', (dragStartEvent: any) => dragStartEvent.preventDefault())
  actionHostElement.addEventListener('pointerdown', (pointerDownEvent: any) => {
    clearPointerSession()
    clickSingleTapReady = false
    if (pointerDownEvent.isPrimary === false || pointerDownEvent.button > 0) return
    if (calendarTriggerElement && pointerDownEvent.button === 0) {
      pointerDownEvent.preventDefault()
      if (document.activeElement === calendarTriggerElement) (calendarTriggerElement as HTMLElement).blur?.()
    }
    controlCheckEpoch = displayConnection?.controlsAvailable === false ? -1 : displayConnection?.epoch
    activePointerRecord = {
      pointerId: pointerDownEvent.pointerId,
      pointerType: pointerDownEvent.pointerType || 'mouse',
      x: pointerDownEvent.clientX,
      y: pointerDownEvent.clientY,
      moved: false,
    }
    window.addEventListener?.('blur', handleWindowBlur)
    if (hasHoldAction) {
      const armedPointerRecord = activePointerRecord
      holdTimeoutId = window.setTimeout(() => {
        if (activePointerRecord !== armedPointerRecord || armedPointerRecord.moved) return
        holdTimeoutId = null
        activePointerRecord = null
        lastTapRecord = null
        holdTriggered = true
        window.clearTimeout(pointerUpTapTimeoutId)
        actionAllowed(hold) &&
          self.runAction(actionOptions, hold, hasGestureOverrides ? { gestureHost: actionHostElement } : {})
      }, 400)
    }
  })
  actionHostElement.addEventListener('pointermove', (pointerMoveEvent: any) => {
    !activePointerRecord ||
      activePointerRecord.pointerId !== pointerMoveEvent.pointerId ||
      Math.hypot(pointerMoveEvent.clientX - activePointerRecord.x, pointerMoveEvent.clientY - activePointerRecord.y) <=
        18 ||
      ((activePointerRecord.moved = true), clearHoldTimer())
  })
  actionHostElement.addEventListener('pointerup', (pointerUpEvent: any) => {
    const activePointerState = activePointerRecord?.pointerId === pointerUpEvent.pointerId ? activePointerRecord : null
    if (!activePointerState) return
    const holdWasTriggered = holdTriggered
    clearPointerSession()
    if (activePointerState.pointerType === 'mouse' || activePointerState.moved || holdWasTriggered) return
    pointerUpEvent.preventDefault()
    tapCooldownUntil = performance.now() + 700
    const currentTimeMs = performance.now()
    if (
      hasDoubleTapAction &&
      lastTapRecord &&
      currentTimeMs - lastTapRecord.time <= 180 &&
      Math.hypot(pointerUpEvent.clientX - lastTapRecord.x, pointerUpEvent.clientY - lastTapRecord.y) <= 34
    ) {
      window.clearTimeout(pointerUpTapTimeoutId)
      clearTapState()
      lastTapRecord = null
      if (actionAllowed(doubleTap)) {
        doubleTap.type === 'navigate' && guardTouchNavigationClick(self, pointerUpEvent)
        self.runAction(actionOptions, doubleTap, hasGestureOverrides ? { gestureHost: actionHostElement } : {})
      }
      return
    }
    lastTapRecord = {
      time: currentTimeMs,
      x: pointerUpEvent.clientX,
      y: pointerUpEvent.clientY,
    }
    if (hasDoubleTapAction) {
      if (!actionAllowed(tap)) return
      applyOptimisticTap()
      window.clearTimeout(pointerUpTapTimeoutId)
      pointerUpTapTimeoutId = window.setTimeout(() => {
        resetPointerState()
        lastTapRecord = null
      }, 180)
    } else if (hasTapAction && actionAllowed(tap)) {
      tap.type === 'navigate' && guardTouchNavigationClick(self, pointerUpEvent)
      runTapAction()
    }
    lastTapRecord = hasDoubleTapAction ? lastTapRecord : null
  })
  const cancelPointer = (cancelEvent: any) => {
    if (!activePointerRecord || activePointerRecord.pointerId !== cancelEvent.pointerId) return
    clearPointerSession()
  }
  for (const cancelEventName of ['pointercancel', 'pointerleave', 'lostpointercapture'] as const) {
    actionHostElement.addEventListener(cancelEventName, cancelPointer)
  }
  actionHostElement.addEventListener('click', (clickEvent: any) => {
    if (performance.now() < tapCooldownUntil || holdTriggered) return
    const activationSource = clickEvent.detail === 0 && !clickEvent.pointerType ? 'keyboard' : 'pointer'
    if (hasDoubleTapAction) {
      if (clickEvent.detail > 1) return
      clickSingleTapReady = false
      if (!actionAllowed(tap)) return
      applyOptimisticTap()
      window.clearTimeout(tapTimeoutId)
      tapTimeoutId = window.setTimeout(() => {
        tapTimeoutId = null
        clickSingleTapReady = hasTapAction
        resetPointerState(activationSource)
      }, 500)
    } else if (hasTapAction && actionAllowed(tap)) {
      runTapAction({}, activationSource)
    }
  })
  actionHostElement.addEventListener('dblclick', () => {
    window.clearTimeout(tapTimeoutId)
    tapTimeoutId = null
    clearTapState()
    if (!clickSingleTapReady && hasDoubleTapAction && actionAllowed(doubleTap)) {
      self.runAction(actionOptions, doubleTap, hasGestureOverrides ? { gestureHost: actionHostElement } : {})
    }
  })
  actionHostElement.addEventListener('keydown', handleKeyboardActivation)
  self.cleanups.push(() => {
    window.clearTimeout(tapTimeoutId)
    window.clearTimeout(pointerUpTapTimeoutId)
    clearPointerSession()
    clearTapState()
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
    self
      .dispatchAction(runtimeActionComponent, actionPayload, actionRuntimeOptions)
      .then((actionResult: any) => {
        const gestureHostElement = actionRuntimeOptions.gestureHost
        if (
          actionResult !== true ||
          !gestureHostElement?.isConnected ||
          self.destroyed ||
          runtimeActionComponent.properties?.activationAnimation === 'none' ||
          globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        )
          return
        gestureHostElement.animate?.([{ filter: 'brightness(1.32)' }, { filter: 'brightness(1)' }], { duration: 320 })
      })
      .catch((actionError: any) => {
        const actionEntityId =
          gestureTarget(runtimeActionComponent, actionPayload.trigger)?.entityId ||
          runtimeActionComponent.bindings?.entity?.entityId ||
          ''
        if (self.reportTerminalState?.(actionEntityId)) return
        if (self.states?.get(actionEntityId)?.hydration === 'pending') {
          self.options.onInfo?.(actionError.message)
          return
        }
        window.HomeOSLog?.error!(actionError, {
          componentId: runtimeActionComponent.id,
          entityId: actionEntityId,
          phase: 'component-action',
        })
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
    calendarTrigger: calendarTriggerElement,
    calendarActivation,
  }: {
    optimisticAlreadyApplied?: boolean
    optimisticRollback?: any
    optimisticPreviousState?: any
    calendarTrigger?: HTMLElement
    calendarActivation?: 'keyboard' | 'pointer'
  } = {},
) {
  if (toggleActionRecord.type === 'run-script' || toggleActionRecord.type === 'independent') {
    const actionTarget = gestureTarget(toggleComponentRecord, toggleActionRecord.trigger),
      actionEntityId = actionTarget?.entityId,
      isScriptAction = toggleActionRecord.type === 'run-script'
    if (
      !actionEntityId ||
      self.options?.editable ||
      isScriptAction !== !!scriptTarget(toggleComponentRecord, toggleActionRecord.trigger)
    )
      throw new Error(isScriptAction ? '脚本动作不可用。' : '独立动作不可用。')
    const actionEntityState = self.states.get(actionEntityId),
      actionHydrationMessage = entityHydrationMessage(actionEntityState)
    if (actionHydrationMessage) throw new Error(actionHydrationMessage)
    const isMomentaryEntity = /^(?:scene|input_button|button|input_datetime)\./.test(actionEntityId)
    if (
      self.removedRuntimeEntityIds?.has(actionEntityId) ||
      (actionEntityState &&
        runtimeEntityStateUnavailable(actionEntityState, isMomentaryEntity, actionEntityId.startsWith('input_text.')))
    )
      throw new Error(isScriptAction ? '脚本当前不可用，操作未发送。' : '动作实体当前不可用，操作未发送。')
    const {
        domain: actionDomain,
        service: actionService,
        data: actionData,
      } = independentCommand(actionTarget!, actionEntityState),
      pendingGestures: Set<string> = ((self as any).pendingGestures ??= new Set()),
      gestureKey = JSON.stringify([actionEntityId, toggleActionRecord.trigger, actionTarget!.operation, actionData])
    if (pendingGestures.has(gestureKey)) return
    pendingGestures.add(gestureKey)
    try {
      return (await self.callEntityService(actionDomain, actionService, actionEntityId, actionData), true)
    } finally {
      pendingGestures.delete(gestureKey)
    }
  }
  if (toggleActionRecord.type === 'toggle') {
    const toggleEntityId = toggleComponentRecord.bindings?.entity?.entityId
    if (!toggleEntityId) throw new Error('该控件没有关联实体。')
    if (isVirtualEntityId(toggleEntityId)) {
      self.toggleVirtualEntity(toggleEntityId)
      return
    }
    const togglePowerEntityId =
        typeof self.powerEntityId == 'function'
          ? self.powerEntityId(toggleComponentRecord, toggleEntityId)
          : toggleEntityId,
      toggleEntityDomain = togglePowerEntityId.split('.', 1)[0],
      toggleCurrentState = self.states.get(togglePowerEntityId),
      toggleHydrationMessage = entityHydrationMessage(toggleCurrentState)
    if (
      self.removedRuntimeEntityIds?.has(togglePowerEntityId) ||
      toggleHydrationMessage ||
      runtimeEntityStateUnavailable(toggleCurrentState, toggleEntityDomain === 'button')
    ) {
      optimisticRollbackCallback?.()
      throw new Error(toggleHydrationMessage || '设备当前不可用，操作未发送。')
    }
    if (['button', 'script'].includes(toggleEntityDomain)) {
      const toggleServiceCommand = entityToggleCommand(togglePowerEntityId, toggleCurrentState, toggleComponentRecord)
      await self.callEntityService(
        toggleServiceCommand.domain,
        toggleServiceCommand.service,
        togglePowerEntityId,
        toggleServiceCommand.data,
      )
      return
    }
    const toggleTargetState = isOptimisticAlreadyApplied ? optimisticPreviousValue : toggleCurrentState,
      optimisticToggle = isOptimisticAlreadyApplied
        ? optimisticRollbackCallback || (() => {})
        : self.applyOptimisticToggle(togglePowerEntityId, toggleComponentRecord)
    try {
      if (toggleEntityDomain === 'cover') {
        const optimisticStatesMap = new Map(self.states)
        toggleTargetState === undefined
          ? optimisticStatesMap.delete(togglePowerEntityId)
          : optimisticStatesMap.set(togglePowerEntityId, toggleTargetState)
        const coverToggleService = coverToggleServiceForComponent(
            toggleComponentRecord,
            self.entityMetadata,
            optimisticStatesMap,
            togglePowerEntityId,
          ),
          coverStateRecord = reportedCoverState(toggleCurrentState),
          coverAttributes = (coverStateRecord?.newState || coverStateRecord)?.attributes
        if (!coverSupportsService(coverAttributes, coverToggleService)) {
          throw new Error('设备当前不支持此窗帘操作。')
        }
        await self.callEntityService('cover', coverToggleService, togglePowerEntityId)
      } else {
        if (['climate', 'fan', 'water_heater', 'media_player'].includes(toggleEntityDomain)) {
          const togglePowerComponent =
              typeof self.runtimePowerComponent == 'function'
                ? self.runtimePowerComponent(toggleComponentRecord, toggleEntityId)
                : toggleComponentRecord,
            coverServiceCommand = entityToggleCommand(togglePowerEntityId, toggleTargetState, togglePowerComponent)
          await self.callEntityService(
            coverServiceCommand.domain,
            coverServiceCommand.service,
            togglePowerEntityId,
            coverServiceCommand.data,
          )
        } else await self.callEntityService('homeassistant', 'toggle', togglePowerEntityId)
      }
    } catch (toggleError: any) {
      throw (optimisticToggle(), toggleError)
    }
    return
  }
  if (toggleActionRecord.type === 'more-info') {
    self.showActionPopup(toggleComponentRecord, toggleActionRecord, {
      calendarTrigger: calendarTriggerElement,
      calendarActivation,
    })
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
  self: PanelRenderer,
  serviceDomain: string,
  serviceName: string,
  serviceEntityId: string,
  servicePayload: Record<string, unknown> = {},
  serviceOptions: {
    signal?: AbortSignal
    expectedHaSource?: string
    dreamBlades?: boolean
    coverBinding?: any
  } = {},
) {
  const hydrationMessage = entityHydrationMessage(self.states?.get(serviceEntityId))
  if (hydrationMessage) throw new Error(hydrationMessage)
  await requestHAControl(serviceDomain, serviceName, serviceEntityId, servicePayload, serviceOptions)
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
  serviceOptions: {
    signal?: AbortSignal
    expectedHaSource?: string
    dreamBlades?: boolean
    coverBinding?: any
  } = {},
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
      ...(serviceOptions.expectedHaSource ? { expected_ha_source: serviceOptions.expectedHaSource } : {}),
      ...(serviceOptions.dreamBlades !== undefined ? { dream_blades: serviceOptions.dreamBlades } : {}),
      ...(serviceOptions.coverBinding ? { cover_binding: serviceOptions.coverBinding } : {}),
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
    runtimeEntityIdSet = collectEntityIds(pageComponents),
    activePopupEntry = this.activePopupId
      ? (this.document.customPopups || []).find(
          (popupModule: any) => String(popupModule.id || '') === this.activePopupId,
        )
      : null
  // 消息墙自动模式共享同一份额度：重复声明消息墙不重复扣减，页面其它组件已绑定的实体也不占用这份额度。
  let eventLogWallAutoRemaining: number | null = null
  for (const eventLogWallComponent of collectComponents(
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
          !isVirtualEntityId(manualEventLogWallEntityId) &&
          runtimeEntityIdSet.add(String(manualEventLogWallEntityId))
      continue
    }
    eventLogWallAutoRemaining ??= Math.min(
      EVENT_LOG_WALL_AUTO_ENTITY_LIMIT,
      Math.max(0, maxRuntimeEntitySubscriptions - runtimeEntityIdSet.size),
    )
    for (const [eventLogWallAutoEntityId, eventLogWallAutoMetadata] of this.entityMetadata) {
      if (eventLogWallAutoRemaining <= 0) break
      if (isVirtualEntityId(eventLogWallAutoEntityId)) continue
      // 自动模式只订阅控制类设备，不订阅 sensor，且排除 NAS / 插件运行态等基础设施 binary_sensor 噪声。
      if (
        !isEventLogWallAutoEntity(
          eventLogWallAutoMetadata?.domain || eventLogWallAutoEntityId,
          eventLogWallAutoMetadata,
        )
      )
        continue
      if (runtimeEntityIdSet.has(eventLogWallAutoEntityId)) continue
      runtimeEntityIdSet.add(eventLogWallAutoEntityId)
      eventLogWallAutoRemaining -= 1
    }
  }
  for (const moduleRecord of activePopupEntry?.modules || [])
    moduleRecord.entityId && !isVirtualEntityId(moduleRecord.entityId) && runtimeEntityIdSet.add(moduleRecord.entityId)
  for (const eventEntityId of [...runtimeEntityIdSet]) {
    if (this.entityMetadata.get(eventEntityId)?.domain !== 'event') continue
    const presenceComponentRecord = collectComponents(
      pageComponents,
      (presenceComponentCandidate) =>
        presenceComponentCandidate.type === 'presence-sensor' &&
        presenceComponentCandidate.bindings?.entity?.entityId === eventEntityId,
    )[0]
    if (!presenceComponentRecord) continue
    const presenceMotionConfig = presenceMotionEventConfig(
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
    const motorReverseEntity = relatedCoverMotorReverseEntity(this.entityMetadata, coverEntityId)
    motorReverseEntity?.entityId && runtimeEntityIdSet.add(motorReverseEntity.entityId)
    const airerLightEntity = relatedAirerLightEntity(this.entityMetadata, coverEntityId)
    airerLightEntity?.entityId && runtimeEntityIdSet.add(airerLightEntity.entityId)
    const airerPositionEntity = relatedAirerPositionNumberEntity(this.entityMetadata, coverEntityId)
    airerPositionEntity?.entityId && runtimeEntityIdSet.add(airerPositionEntity.entityId)
    const airerCurrentPositionEntity = relatedAirerCurrentPositionSensor(this.entityMetadata, coverEntityId)
    airerCurrentPositionEntity?.entityId && runtimeEntityIdSet.add(airerCurrentPositionEntity.entityId)
    const airerMotorSpeedEntity = relatedAirerMotorSpeedSensor(this.entityMetadata, coverEntityId)
    airerMotorSpeedEntity?.entityId && runtimeEntityIdSet.add(airerMotorSpeedEntity.entityId)
    const airerMotorActionEntities = relatedAirerMotorActionEntities(this.entityMetadata, coverEntityId)
    for (const motorActionEntity of Object.values(airerMotorActionEntities))
      motorActionEntity?.entityId && runtimeEntityIdSet.add(motorActionEntity.entityId)
  }
  for (const climateEntityId of [...runtimeEntityIdSet]) {
    const climateMetadata = this.entityMetadata.get(climateEntityId)
    if (!['climate', 'fan'].includes(String(climateMetadata?.domain || ''))) continue
    const relatedLightEntity = relatedDeviceDomainEntity(this.entityMetadata, climateEntityId, 'light')
    relatedLightEntity?.entityId && runtimeEntityIdSet.add(relatedLightEntity.entityId)
  }
  for (const isForcedConnectWaterHeaterEntityId of [...runtimeEntityIdSet])
    if (this.entityMetadata.get(isForcedConnectWaterHeaterEntityId)?.domain === 'water_heater') {
      for (const waterHeaterEntity of relatedWaterHeaterEntities(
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
  const sunAvailable = includeSun(runtimeEntityIdSet, this.document?.dayNight, maxRuntimeEntitySubscriptions)
  sunAvailable || this.dayNightRuntime?.updateSun?.(null)
  const collectedEntityIds = [...runtimeEntityIdSet]
  if (!collectedEntityIds.length) {
    this.disconnectRuntime()
    this.runtimeHydrationRetryAttempt = 0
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
      updateRuntimeChartHints(this, runtimeSubscription)
      return
    }
    if (isSocketOpen) {
      runtimeSubscription.entityIds = collectedEntityIds
      runtimeSubscription.runtimeComponents = pageComponents
      runtimeSubscription.signature = entitySignature
      if (sendRuntimeSubscriptionUpdate(this, runtimeSubscription)) {
        updateRuntimeChartHints(this, runtimeSubscription)
        return
      }
      // 发送失败（连接刚好断开）：退化成重连，下面的逻辑会重建连接。
    }
  }
  runtimeSubscription?.signature !== entitySignature && (this.runtimeHydrationRetryAttempt = 0)
  this.disconnectRuntime()
  const socketGeneration = this.socketGeneration,
    runtimeSubscriptionOptions: RuntimeSubscriptionFrame = {
      entityIds: collectedEntityIds,
      runtimeComponents: pageComponents,
      signature: entitySignature,
      hintedCharts: undefined,
      haOffline: false,
    }
  this.runtimeSubscription = runtimeSubscriptionOptions
  const webSocketProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws',
    webSocket = new WebSocket(webSocketProtocol + '://' + window.location.host + '/api/v1/ws/runtime')
  this.socket = webSocket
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
      (() => {
        const subscribeFrame: Record<string, any> = {
          type: 'subscribe',
          entityIds: runtimeSubscriptionOptions.entityIds,
          // 服务端据此决定是否把同一瞬间的多条状态合并成一帧（旧缓存不认识批量帧，
          // 所以必须显式协商，不能默认开启）。
          supportsStateBatch: true,
          // 握手后由服务端补发缺失/失败实体的状态补取结果；未到前先以 pending 占位。
          stateHydration: true,
        }
        if (this.options?.displayConnection) {
          // 展示连接把折线图实体作为 chart-hint 交给后端：后端只对缺失/不可用图表
          // 走 CHART_RETRY_DELAYS 后台补取，避免客户端用重连来重试拖累其它设备。
          const chartEntityIds = runtimeChartEntityIds(this, runtimeSubscriptionOptions)
          runtimeSubscriptionOptions.hintedCharts = chartEntityIds
          if (chartEntityIds.size) subscribeFrame.chartEntityIds = [...chartEntityIds]
        }
        webSocket.send(JSON.stringify(subscribeFrame))
      })())
  })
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
      runtimeSubscriptionOptions.haOffline = haStatus !== 'connected'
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
      runtimeSubscriptionOptions.haOffline = runtimeMessage.haConnected === false
      let pendingSnapshotRows: any[] | null = null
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
      // 快照未覆盖但服务端承诺补取的实体：先用占位态标记 hydration，避免控件把
      // 缺失误判成普通 unavailable 或空白；state_hydration 到达后再落终态。
      const pendingHydrationEntityIds: string[] = []
      if (Array.isArray(runtimeMessage.pendingEntityIds)) {
        const pendingRows: any[] = []
        for (const pendingEntityId of runtimeMessage.pendingEntityIds) {
          if (typeof pendingEntityId !== 'string' || !subscriptionEntityIds.includes(pendingEntityId)) continue
          if (activeEntityIdSet.has(pendingEntityId)) continue
          this.removedRuntimeEntityIds.delete(pendingEntityId)
          this.pendingOptimisticStates?.delete(pendingEntityId)
          const placeholder = {
            entityId: pendingEntityId,
            state: 'unavailable',
            available: false,
            attributes: {},
            hydration: 'pending',
          }
          this.states.set(pendingEntityId, placeholder)
          pendingHydrationEntityIds.push(pendingEntityId)
          pendingRows.push(placeholder)
        }
        if (pendingRows.length) pendingSnapshotRows = pendingRows
      }
      this.dayNightRuntime?.updateSun?.(subscriptionEntityIds.includes('sun.sun') ? this.states.get('sun.sun') : null)
      this.options.onRuntimeStateChange?.(
        pendingSnapshotRows ? [...snapshotStates, ...pendingSnapshotRows] : snapshotStates,
      )
      this.tryOpenPendingEntityDetails()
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
      this.refreshRuntimeComponents([
        ...activeEntityIdSet,
        ...pendingHydrationEntityIds,
        ...this.removedRuntimeEntityIds,
      ]),
        this.scheduleRuntimeHydrationRetry(runtimeSubscriptionOptions, socketGeneration)
    } else if (runtimeMessage.type === 'state_hydration') {
      if (this.runtimeSnapshotReady) {
        for (const [messageKey, hydrationStatus] of [
          ['missingEntityIds', 'missing'],
          ['failedEntityIds', 'failed'],
        ] as const) {
          const entityIdList = Array.isArray(runtimeMessage[messageKey])
            ? runtimeMessage[messageKey].filter((entityId: any) => typeof entityId === 'string')
            : []
          for (const entityId of entityIdList) {
            const existingState = this.states.get(entityId)
            if (existingState?.hydration !== 'pending') continue
            const terminalState = { ...existingState, hydration: hydrationStatus }
            this.states.set(entityId, terminalState)
            hydrationStatus === 'missing' && this.removedRuntimeEntityIds.add(entityId)
            this.applyRuntimeStateHandlers(entityId, terminalState)
            if (this.detailsStateSync?.handlers?.has(entityId)) {
              for (const detailsHandler of this.detailsStateSync.handlers.get(entityId)) detailsHandler(terminalState)
            } else if (this.detailsStateSync?.entityId === entityId) {
              this.detailsStateSync.apply(terminalState)
            }
            this.scheduleRuntimeRender(entityId)
          }
        }
        const failedSubscribedEntityIds = Array.isArray(runtimeMessage.failedEntityIds)
          ? runtimeMessage.failedEntityIds.filter(
              (entityId: any) => typeof entityId === 'string' && this.states.get(entityId)?.hydration === 'failed',
            )
          : []
        !this.tryOpenPendingEntityDetails() &&
          failedSubscribedEntityIds.length &&
          this.reportHydrationFailure?.(failedSubscribedEntityIds)
      }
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
  })
  webSocket.addEventListener('close', (socketCloseEvent) => {
    if (socketGeneration !== this.socketGeneration || this.destroyed) return
    this.dayNightRuntime?.updateSun?.(null)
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
  })
  webSocket.addEventListener('error', () => {
    webSocket.readyState === WebSocket.OPEN && webSocket.close()
  })
}

/**
 * 增量订阅帧的载荷：只需实体集合，其余字段（签名 / 组件列表）由调用方自己持有。
 */
type RuntimeSubscriptionFrame = {
  entityIds: string[]
  runtimeComponents?: any[]
  signature?: string
  hintedCharts?: Set<string>
  haOffline?: boolean
}

/**
 * 当前订阅中的折线图实体（页面组件 + 当前打开的弹窗当前页模块）。
 *
 * 与上游 `renderer.js::runtimeChartEntityIds` 同口径：只统计已在订阅集合里的实体，
 * 供展示连接在 subscribe / update_subscription 后上报 `chartEntityIds`/`chart-hint`。
 */
function runtimeChartEntityIds(self: PanelRenderer, subscription: RuntimeSubscriptionFrame): Set<string> {
  const entityIds = new Set(subscription.entityIds || [])
  const chartEntityIds = new Set(
    collectComponents(subscription.runtimeComponents || [], (chartComponent) => chartComponent.type === 'line-chart')
      .map((chartComponent) => String(chartComponent.bindings?.entity?.entityId || ''))
      .filter((chartEntityId) => chartEntityId && entityIds.has(chartEntityId)),
  )
  const popupPage = self.activePopupId ? self.detailsStateSync?.popupPage : null
  for (const popupModule of popupPage?.modules || [])
    if (popupModule.type === 'line-chart' && entityIds.has(popupModule.entityId))
      chartEntityIds.add(popupModule.entityId)
  return chartEntityIds
}

/**
 * 展示连接向服务端发 chart-hint；普通仪表盘走客户端静默退避重连策略。
 * 与上游 `renderer.js::updateChartHints` 同口径。
 */
/** 状态条目是否为等待服务端补取的占位态。 */
export function updateRuntimeChartHints(self: PanelRenderer, subscription: RuntimeSubscriptionFrame) {
  if (!self.options?.displayConnection) {
    scheduleRuntimeHydrationRetry(self, subscription, self.socketGeneration)
    return
  }
  const socket = self.socket
  if (!socket || socket.readyState !== WebSocket.OPEN || !subscription?.hintedCharts) return
  const entityIds = new Set(subscription.entityIds || [])
  for (const hintedChartId of [...subscription.hintedCharts])
    entityIds.has(hintedChartId) || subscription.hintedCharts.delete(hintedChartId)
  const chartEntityIds = [...runtimeChartEntityIds(self, subscription)].filter(
    (chartEntityId) => !subscription.hintedCharts!.has(chartEntityId),
  )
  if (!chartEntityIds.length) return
  try {
    socket.send(JSON.stringify({ type: 'chart-hint', chartEntityIds }))
  } catch {
    return
  }
  for (const chartEntityId of chartEntityIds) subscription.hintedCharts.add(chartEntityId)
}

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
    if (!entityMetadataIsAvailable(metadataEntry)) continue
    if (!byDeviceId.has(deviceId)) byDeviceId.set(deviceId, metadataEntry)
  }
  return byDeviceId
}

/** 一台 vacuum 的关联实体：清扫模式 select、电量 sensor、状态类实体。 */
function addVacuumRelatedEntities(self: PanelRenderer, runtimeEntityIdSet: Set<string>, vacuumEntityId: string) {
  const entitySuffix = vacuumEntityId.slice(vacuumEntityId.indexOf('.') + 1)
  const cleaningModeEntity = relatedDeviceEntity(
    self.entityMetadata,
    vacuumEntityId,
    'select',
    'cleaning_mode',
    'select.' + entitySuffix + '_cleaning_mode',
  )
  cleaningModeEntity?.entityId && runtimeEntityIdSet.add(cleaningModeEntity.entityId)
  const batteryEntity = relatedVacuumBatteryEntity(self.entityMetadata, self.states, vacuumEntityId)
  batteryEntity?.entityId && runtimeEntityIdSet.add(batteryEntity.entityId)
  for (const statusEntityRecord of relatedVacuumStatusEntities(self.entityMetadata, vacuumEntityId))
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
        stateHydration: true,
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
  window.clearTimeout(this.reconnectTimer!)
  this.reconnectTimer = null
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
  this.reconnectAttempt = 0
  this.lastRuntimeResumeAt = now
  this.connectRuntime({ force: true })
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
  if (wasRemoved || previousState?.hydration) {
    self.historyRequestPolicy?.success(runtimeMessage.entityId)
    window.dispatchEvent?.(
      new CustomEvent('hb-runtime-ready', {
        detail: { entityIds: [runtimeMessage.entityId] },
      }),
    )
  }
  self.rememberLightVisualState(runtimeMessage.entityId, runtimeMessage)
  self.removedRuntimeEntityIds.delete(runtimeMessage.entityId)
  self.states.set(runtimeMessage.entityId, runtimeMessage)
  self.options.onRuntimeStateChange?.([runtimeMessage])
  self.tryOpenPendingEntityDetails()
  self.refreshVacuumMapEntity(runtimeMessage.entityId)
  if (self.detailsStateSync?.handlers?.has(runtimeMessage.entityId)) {
    for (const detailsHandler of self.detailsStateSync!.handlers.get(runtimeMessage.entityId))
      detailsHandler(runtimeMessage.newState || runtimeMessage)
  } else if (self.detailsStateSync?.entityId === runtimeMessage.entityId) {
    self.detailsStateSync!.apply(runtimeMessage.newState || runtimeMessage)
  }
  self.applyRuntimeStateHandlers(runtimeMessage.entityId, runtimeMessage.newState || runtimeMessage)
  self.pushEventLogWallEntries(runtimeMessage.entityId, previousState, runtimeMessage.newState || runtimeMessage)
  self.scheduleRuntimeRender(runtimeMessage.entityId)
}

const INTERACTION3D_PREWARM_SETTLE_MS = 1500
const INTERACTION3D_PREWARM_IDLE_TIMEOUT_MS = 3000
const INTERACTION3D_PREWARM_TTL_MS = 30000
export const INTERACTION3D_RETAIN_TTL_MS = 60000

type Interaction3dPrewarmIdleWindow = Window & {
  requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number
  cancelIdleCallback?: (handle: number) => void
}

function interaction3dPrewarmAllowed(): boolean {
  if (typeof document === 'undefined' || document.hidden || document.visibilityState === 'hidden') return false
  if (typeof navigator === 'undefined') return false
  if (navigator.connection?.saveData === true) return false
  const effectiveType = navigator.connection?.effectiveType
  if (effectiveType === 'slow-2g' || effectiveType === '2g' || effectiveType === '3g') return false
  const deviceMemory = Number(navigator.deviceMemory)
  if (Number.isFinite(deviceMemory) && deviceMemory > 0 && deviceMemory < 4) return false
  const hardwareConcurrency = Number(navigator.hardwareConcurrency)
  if (Number.isFinite(hardwareConcurrency) && hardwareConcurrency > 0 && hardwareConcurrency < 4) return false
  return true
}

function scheduleInteraction3dPrewarmIdle(run: () => void): () => void {
  const idleWindow = window as Interaction3dPrewarmIdleWindow
  if (typeof idleWindow.requestIdleCallback === 'function') {
    const idleHandle = idleWindow.requestIdleCallback(run, { timeout: INTERACTION3D_PREWARM_IDLE_TIMEOUT_MS })
    return () => idleWindow.cancelIdleCallback?.(idleHandle)
  }
  const timeoutHandle = window.setTimeout(run, 400)
  return () => window.clearTimeout(timeoutHandle)
}

export function cancelInteraction3dPrewarm(self: PanelRenderer) {
  clearTimeout(self.stagePrewarmTimer ?? undefined)
  self.stagePrewarmTimer = null
  self.stagePrewarmIdleCancel?.()
  self.stagePrewarmIdleCancel = null
}

export function scheduleInteraction3dPrewarm(self: PanelRenderer) {
  cancelInteraction3dPrewarm(self)
  if (self.options?.editable || self.destroyed || !self.document?.pages) return
  if (!interaction3dPrewarmAllowed()) return
  // 等首屏渲染稳定后，再在真正的空闲窗口里预热隐藏 3D 舞台，避免与首屏带宽/主线程争抢。
  self.stagePrewarmTimer = setTimeout(() => {
    self.stagePrewarmTimer = null
    if (self.destroyed || self.retainedInteraction3d || !self.canvas?.isConnected) return
    if (!interaction3dPrewarmAllowed()) return
    if (window.HomeOSDisplayBoot?.pending) {
      self.scheduleInteraction3dPrewarm()
      return
    }
    self.stagePrewarmIdleCancel = scheduleInteraction3dPrewarmIdle(() => {
      self.stagePrewarmIdleCancel = null
      if (self.destroyed || self.retainedInteraction3d || !self.canvas?.isConnected) return
      if (window.HomeOSDisplayBoot?.pending || !interaction3dPrewarmAllowed()) return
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
        collectComponents(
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
      prewarmHostElement.inert = true
      prewarmHostElement.style.opacity = '0'
      prewarmHostElement.style.pointerEvents = 'none'
      prewarmHostElement.setAttribute('aria-hidden', 'true')
      self.retainedInteraction3d = {
        component: {
          id: prewarmPageRecord.id,
          type: prewarmPageRecord.type,
          properties: {
            sceneId: prewarmPageRecord.properties?.sceneId,
            lightingMode: prewarmPageRecord.properties?.lightingMode,
            lightingModeVersion: prewarmPageRecord.properties?.lightingModeVersion,
          },
        },
        host: prewarmHostElement,
        timer: null as any,
        prewarmed: true,
      }
      // 预热条目必须有寿命：正常「保留上一页舞台」的路径会在 INTERACTION3D_RETAIN_TTL_MS 后释放
      // （见 renderer.ts）。写死 timer: null 等于让一个完整的隐藏舞台（iframe + three.js + GLB
      // 场景图 + WebGL 上下文）永久驻留，墙板上等于白白多跑一整套 3D。
      const prewarmEntry = self.retainedInteraction3d
      if (prewarmEntry) {
        prewarmEntry.timer = setTimeout(() => {
          self.retainedInteraction3d === prewarmEntry && self.releaseRetainedInteraction3d()
        }, INTERACTION3D_PREWARM_TTL_MS)
      }
    })
  }, INTERACTION3D_PREWARM_SETTLE_MS)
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
  self.runtimeStateHandlers.has(normalizedEntityId) || self.runtimeStateHandlers.set(normalizedEntityId, new Set())
  self.runtimeStateHandlers.get(normalizedEntityId).add(stateHandlerFunction)
  const unregisterStateHandler = () => {
    const entityStateHandlerSet = self.runtimeStateHandlers.get(normalizedEntityId)
    entityStateHandlerSet?.delete(stateHandlerFunction)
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
  handledEntityKey === 'sun.sun' && self.dayNightRuntime?.updateSun?.(entityStateSnapshot)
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
  if (!self.eventLogWallComponentIds.size) return
  const handledEntityMetadata = self.entityMetadata.get(handledEntityId)
  const isHandledEntityAutoAllowed = isEventLogWallAutoEntity(handledEntityId, handledEntityMetadata)
  for (const eventLogWallComponentId of self.eventLogWallComponentIds) {
    const eventLogWallHostElement = self.componentHosts.get(eventLogWallComponentId)
    if (!eventLogWallHostElement?.isConnected) continue
    const eventLogWallProperties = self.componentRecords.get(eventLogWallComponentId)?.properties || {}
    if (eventLogWallProperties.enabled === false) continue
    const isManualScope = String(eventLogWallProperties.watchScope || 'auto') === 'manual'
    if (isManualScope) {
      if (
        !(Array.isArray(eventLogWallProperties.entityIds) && eventLogWallProperties.entityIds.includes(handledEntityId))
      )
        continue
    } else if (!isHandledEntityAutoAllowed) {
      // 自动模式仅展示控制类设备：其他组件订阅到的 sensor（功率、电量、网络流量等）与基础设施噪声即使状态有变化也不推入消息墙。
      continue
    }
    eventLogWallHostElement
      .querySelector('.hb-event-log-wall')
      ?.pushEvent?.(handledEntityId, previousStateEntry, nextStateEntry, { manual: isManualScope })
  }
}
export function runtimeEntityIdsForComponent(self: PanelRenderer, runtimeEntityComponent: any) {
  const runtimeEntityIdCollection = collectEntityIds([
      {
        ...runtimeEntityComponent,
        children: [] as any[],
      },
    ]),
    boundEntityId = runtimeEntityComponent?.bindings?.entity?.entityId || ''
  if (boundEntityId) {
    runtimeEntityIdCollection.add(boundEntityId)
    const boundPowerEntityId = self.powerEntityId(runtimeEntityComponent, boundEntityId)
    boundPowerEntityId && runtimeEntityIdCollection.add(boundPowerEntityId)
    const resolvedDeviceProfile = self.deviceProfile(boundEntityId)
    for (const roleBindingEntityId of Object.values(resolvedDeviceProfile?.roles || {}) as string[])
      roleBindingEntityId && runtimeEntityIdCollection.add(roleBindingEntityId)
    // 人在/运动传感器依赖同设备的「自定义无人移动超时」「无移动持续时间」伴随实体，
    // 纳入组件依赖索引才能在它们变化时实时重绘，而不是只依赖全局订阅集合。
    if (runtimeEntityComponent?.type === 'presence-sensor') {
      const motionEventConfig = presenceMotionEventConfig(
        boundEntityId,
        self.states.get(boundEntityId),
        self.entityMetadata,
        self.states,
        runtimeEntityComponent.properties,
      )
      for (const companionEntityId of motionEventConfig.companionEntityIds)
        companionEntityId && runtimeEntityIdCollection.add(companionEntityId)
    }
  }
  return [...runtimeEntityIdCollection].map((collectedEntityId) => String(collectedEntityId || '')).filter(Boolean)
}
export function indexRuntimeComponent(self: PanelRenderer, indexedComponent: any) {
  indexedComponent.type === 'event-log-wall' &&
    indexedComponent.id &&
    self.eventLogWallComponentIds.add(indexedComponent.id)
  for (const indexedEntityId of self.runtimeEntityIdsForComponent(indexedComponent)) {
    self.runtimeEntityComponentIndex.has(indexedEntityId) ||
      self.runtimeEntityComponentIndex.set(indexedEntityId, new Set())
    self.runtimeEntityComponentIndex.get(indexedEntityId).add(indexedComponent.id)
  }
}
export function unindexRuntimeComponent(self: PanelRenderer, unindexedComponent: any) {
  self.eventLogWallComponentIds.delete(unindexedComponent)
  for (const [indexedEntityKey, componentIndexSet] of self.runtimeEntityComponentIndex) {
    componentIndexSet.delete(unindexedComponent)
    componentIndexSet.size || self.runtimeEntityComponentIndex.delete(indexedEntityKey)
  }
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
/** 渲染器级稳定回调集合：避免每次组件刷新都重新创建约 15 个箭头闭包。 */
const runtimeRenderBaseByOwner = new WeakMap<object, Record<string, any>>()

function runtimeRenderOptionBase(self: PanelRenderer): Record<string, any> {
  const existing = runtimeRenderBaseByOwner.get(self)
  if (existing) return existing
  const base: Record<string, any> = {
    isIconVisible: (iconVisibilityEntityId: any) => self.iconVisibilityState(iconVisibilityEntityId),
    navigate: (navigationTargetPath: any) => self.navigate(navigationTargetPath),
    callEntityService: (...serviceCallArgs: [any, any, any, any?]) => self.callEntityService(...serviceCallArgs),
    sceneActionRequests: (self.sceneActionRequests ||= createSceneActionRequests()),
    openScenePopup: (scenePopupRecord: any) => self.showScenePopup(scenePopupRecord),
    openCameraPreview: (interaction3dCameraRecord: any, cameraOptions: any, cameraCallback: any) =>
      self.openInteraction3dCameraPreview(interaction3dCameraRecord, cameraOptions, cameraCallback),
    openVacuumDetails: (vacuumComponentRecord: any, vacuumOptions: any, vacuumCallback: any) =>
      self.openInteraction3dVacuumDetails(vacuumComponentRecord, vacuumOptions, vacuumCallback),
    onError: (renderErrorObject: any) => self.options.onError?.(renderErrorObject),
    onInfo: (infoMessage: any) => self.options.onInfo?.(infoMessage),
    reportTerminalState: (terminalEntityId: any) => self.reportTerminalState?.(terminalEntityId) === true,
    openEntityDetails: (eventLogWallEntityId: any) => {
      const entityId = String(eventLogWallEntityId || '').trim()
      if (!entityId) return
      navigateInShell(`/device?id=${encodeURIComponent(entityId)}`)
    },
    runtimeStateReady: () => self.runtimeSnapshotReady === true,
  }
  runtimeRenderBaseByOwner.set(self, base)
  return base
}

export function refreshRuntimeComponent(self: PanelRenderer, refreshComponentId: any, preserveState = false) {
  const refreshComponentRecord = self.componentRecords.get(refreshComponentId),
    refreshHostElement = self.componentHosts.get(refreshComponentId)
  if (!refreshComponentRecord || !refreshHostElement || !refreshHostElement.isConnected) return
  // 隐藏的控件先不动：把这次刷新挂起，等重新显示时由 IntersectionObserver 补一次。
  // 编辑态例外 —— 编辑器里隐藏的控件仍要能被选中并显示数据。
  // 可见性由共享 IntersectionObserver 状态表提供，刷新批次内不再逐控件读取布局。
  if (!self.options.editable && componentIsHiddenWithinBatch(self, String(refreshComponentId), refreshHostElement)) {
    deferComponentRefresh(self, String(refreshComponentId), refreshHostElement, () =>
      refreshRuntimeComponent(self, refreshComponentId),
    )
    return
  }
  forgetComponentRefresh(self, String(refreshComponentId))
  if (refreshComponentRecord.type === 'interaction3d') {
    refreshHostElement
      .querySelector('.hb-interaction3d-host')
      ?.updateInteraction3d?.(
        effectiveAppearance(refreshComponentRecord, self.document?.dayNight, self.dayNightRuntime?.phase ?? null),
        self.document,
        self.entityMetadata,
        self.entityTranslations,
        self.entityCatalogSource,
        self.page,
        preserveState,
        self.deviceMetadata,
      )
    return
  }
  const stableRenderOptions = runtimeRenderOptionBase(self)
  const refreshRenderOptions = {
      ...stableRenderOptions,
      document: self.document,
      page: self.page,
      states: self.states,
      history: self.historySeries,
      entityMetadata: self.entityMetadata,
      deviceMetadata: self.deviceMetadata,
      entityTranslations: self.entityTranslations,
      entityTranslationSource: self.entityCatalogSource,
      renderNamespace: self.renderNamespace,
      editable: !!self.options.editable,
      editorWorkspace: self.options.editorWorkspace === true,
      getSavedComponent: self.options.getSavedComponent,
      liveMedia: self.options.liveMedia !== false,
      previewState: self.componentPreviewStates.get(refreshComponentId) || 'auto',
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
      registerRuntimeStateHandler: (stateHandlerEntityKey: any, stateHandlerCallback: any) =>
        self.registerRuntimeStateHandler(stateHandlerEntityKey, stateHandlerCallback, refreshComponentId),
      invalidate: () => self.refreshRuntimeComponent(refreshComponentId),
      cleanup: (refreshCleanupCallback: any) =>
        self.registerComponentCleanup(refreshComponentId, refreshCleanupCallback),
    },
    refreshRuntimePowerComponent = self.runtimePowerComponent(refreshComponentRecord),
    existingComponentContent = self.runtimeComponentContent(refreshHostElement)
  if (
    existingComponentContent &&
    patchRegisteredComponent(refreshRuntimePowerComponent, refreshRenderOptions, existingComponentContent)
  )
    return
  self.cleanupRenderedComponent(refreshComponentId)
  const refreshedComponentElement = renderRegisteredComponent(refreshRuntimePowerComponent, refreshRenderOptions),
    refreshCanvasScale = Number(self.document.canvas.componentScale || 1)
  refreshCanvasScale !== 1 &&
    ((refreshedComponentElement.style.width = 100 / refreshCanvasScale + '%'),
    (refreshedComponentElement.style.height = 100 / refreshCanvasScale + '%'),
    (refreshedComponentElement.style.transform = 'scale(' + refreshCanvasScale + ')'),
    (refreshedComponentElement.style.transformOrigin = 'top left'))
  if (
    (existingComponentContent
      ? existingComponentContent.replaceWith(refreshedComponentElement)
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
      self.updateTransformHandleScale(refreshHostElement, refreshComponentRecord, refreshActionHitboxElement))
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
        componentZIndex = componentHostZIndex(editorComponentRecord, rawZIndex, parentElement === self.canvas)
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
      })
      editorHostElement.style.setProperty('--hb-component-z', String(componentZIndex))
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
  self.cameraCleanups.delete(editorComponentId)
  self.componentEffectLayers.get(editorComponentId)?.remove()
  self.componentEffectLayers.delete(editorComponentId)
  self.componentAirflowLayers.get(editorComponentId)?.remove()
  self.componentAirflowLayers.delete(editorComponentId)
  editorHostElement.remove()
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
  if (saverActive()) {
    for (const dirtyEntityId of dirtyEntityIds || []) self.runtimeRenderEntityIds.add(String(dirtyEntityId))
    return
  }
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
  // 两阶段：先按可见性状态表分流（不读写布局），再只对可见控件执行刷新。
  const visibleRefreshIds: any[] = []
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
        const flowLineHost = self.componentHosts.get(renderableComponentKey)
        if (
          !self.options.editable &&
          flowLineHost &&
          flowLineHost.isConnected &&
          componentIsHiddenWithinBatch(self, String(renderableComponentKey), flowLineHost)
        ) {
          deferComponentRefresh(self, String(renderableComponentKey), flowLineHost, () => {
            self.componentHosts
              .get(renderableComponentKey)
              ?.querySelector('.hb-flow-line')
              ?.syncFlowLineState?.(self.states.get(renderableComponentRecord.bindings?.entity?.entityId))
          })
          continue
        }
        flowLineHost
          ?.querySelector('.hb-flow-line')
          ?.syncFlowLineState?.(self.states.get(renderableComponentRecord.bindings?.entity?.entityId))
        continue
      }
      const componentHost = self.componentHosts.get(renderableComponentKey)
      if (
        !self.options.editable &&
        componentHost &&
        componentHost.isConnected &&
        componentIsHiddenWithinBatch(self, String(renderableComponentKey), componentHost)
      ) {
        deferComponentRefresh(self, String(renderableComponentKey), componentHost, () =>
          refreshRuntimeComponent(self, renderableComponentKey),
        )
      } else {
        visibleRefreshIds.push(renderableComponentKey)
      }
    }
  }
  for (const visibleComponentId of visibleRefreshIds) self.refreshRuntimeComponent(visibleComponentId)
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
  self.document = updatedDocument
  if (self.dayNightRuntime) self.dayNightRuntime.config = updatedDocument?.dayNight
  self.page =
    self.document.pages?.find((resolvedTargetPage: any) => resolvedTargetPage.path === updatedPagePath) ||
    self.document.pages?.find((fallbackPageRecord: any) => fallbackPageRecord.path === self.document.defaultPagePath) ||
    self.document.pages?.[0] ||
    null
  for (const { componentId: replacedComponentId, component: replacedComponentPayload } of validComponentUpdates) {
    const replacedComponentRecord = self.componentRecords.get(replacedComponentId)
    self.unindexRuntimeComponent(replacedComponentId)
    const { children: childComponentList, ...componentRestPayload } = replacedComponentPayload
    for (const staleComponentKey of Object.keys(replacedComponentRecord))
      delete replacedComponentRecord[staleComponentKey]
    Object.assign(replacedComponentRecord, structuredClone(componentRestPayload))
    childComponentList &&
      (replacedComponentRecord.children = childComponentList.map((childComponentDefinition: any) =>
        self.componentRecords.get(childComponentDefinition.id),
      ))
    self.indexRuntimeComponent(replacedComponentRecord)
  }
  const refreshedComponentIdSet = new Set(
    validComponentUpdates.map(({ componentId: refreshedComponentId }) => refreshedComponentId),
  )
  for (const { componentId: groupRefreshComponentId } of validComponentUpdates) {
    const groupComponentRecord = self.componentRecords.get(groupRefreshComponentId)
    if (groupComponentRecord.type === 'group') {
      for (const nestedComponentRecord of collectComponents(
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
  if (self.destroyed || !self.document || !scheduledEntityId) return
  self.runtimeRenderEntityIds.add(String(scheduledEntityId))
  if (saverActive()) return
  window.clearTimeout(self.runtimeRenderTimer)
  self.runtimeRenderTimer = window.setTimeout(
    () => {
      self.runtimeRenderTimer = 0
      const scheduledEntityIds = [...self.runtimeRenderEntityIds]
      self.runtimeRenderEntityIds.clear()
      self.destroyed || self.refreshRuntimeComponents(scheduledEntityIds)
    },
    Math.max(0, Number(renderDelayMs) || 0),
  )
}
export function refreshVacuumMapEntity(self: PanelRenderer, vacuumImageEntityId: any) {
  if (self.options.liveMedia === false || !/^(image|camera)\./.test(String(vacuumImageEntityId || ''))) return
  const vacuumImageState = self.states.get(vacuumImageEntityId),
    vacuumImageSource = vacuumMapImageSource(vacuumImageEntityId, vacuumImageState)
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
    vacuumMapAvailable(vacuumImageState) &&
    self.options.liveMedia !== false &&
    self.vacuumMapEntityIds.has(vacuumImageEntityId) &&
    self.runtimeVacuumMapImagePreloader.enqueue(vacuumImageSource)
}
export function disconnectRuntime(self: PanelRenderer) {
  self.pauseRuntimeFlowLines()
  self.socketGeneration += 1
  window.clearTimeout(self.reconnectTimer!)
  self.reconnectTimer = null
  window.clearTimeout(self.runtimeWatchdogTimer!)
  self.runtimeWatchdogTimer = null
  window.clearTimeout(self.runtimeHydrationRetryTimer!)
  self.runtimeHydrationRetryTimer = null
  // 断连后重置恢复判定：否则重连回来的第一帧会被当成「恢复」，白清一遍历史缓存。
  resetEntityRecovery(self)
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
      window.clearTimeout(socketReconnectTimerId)
      socket!.removeEventListener('open', handleSocketOpen)
      socket!.removeEventListener('close', handleSocketClose)
    },
    handleSocketOpen = () => {
      handleSocketClose()
      socket!.readyState < WebSocket.CLOSING && socket!.close()
    }
  socket!.addEventListener('open', handleSocketOpen, {
    once: true,
  })
  socket!.addEventListener('close', handleSocketClose, {
    once: true,
  })
  socketReconnectTimerId = window.setTimeout(handleSocketOpen, 12000)
}
export function scheduleRuntimeHydrationRetry(self: PanelRenderer, subscription: any, socketGenerationValue: any) {
  // 展示连接与 HA 离线交由后端的 chart-hint 补取/重连恢复，不在客户端循环重连。
  if (self.options?.displayConnection || subscription?.haOffline) return
  const isSubscriptionActive = () => {
    const { entityIds: pendingEntityIds } = subscription,
      hydrationEntityIdSet = runtimeChartEntityIds(self, subscription)
    return (
      pendingEntityIds.filter(
        (hydrationEntityId: any) =>
          hydrationEntityIdSet.has(hydrationEntityId) &&
          lineChartRuntimeStateNeedsHydrationImpl(self.states.get(hydrationEntityId)),
      ).length > 0
    )
  }
  if (!isSubscriptionActive()) {
    window.clearTimeout(self.runtimeHydrationRetryTimer!)
    self.runtimeHydrationRetryTimer = null
    self.runtimeHydrationRetryAttempt = 0
    return
  }
  if (self.runtimeHydrationRetryTimer || !(self.runtimeHydrationRetryAttempt < 5)) return
  self.runtimeHydrationRetryAttempt += 1
  const hydrationRetryDelayMs = Math.min(10000, 500 * 2 ** (self.runtimeHydrationRetryAttempt - 1))
  self.runtimeHydrationRetryTimer = window.setTimeout(() => {
    self.runtimeHydrationRetryTimer = null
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
  self.historyRetryAttempt += 1
  self.historyRetryTimer = window.setTimeout(() => {
    ;(self.historyRetryTimer = 0), self.refreshHistorySeries()
  }, historyRetryDelayMs)
}
export async function refreshHistorySeriesPass(self: PanelRenderer) {
  if (!self.document || self.destroyed || document.visibilityState === 'hidden') return
  const historyDocumentGeneration = self.historyDocumentGeneration,
    historyPopupGeneration = self.historyPopupGeneration,
    pagePathValue = self.page?.path || '',
    historyRequestByEntityId = new Map(),
    registerHistoryRequests = (components: any, requestDefaults: any) => {
      const historyComponents = collectComponents(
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
  })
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
        properties: syncedLineChartProperties(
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
        const [requestEntityId, historyRequest] = requestEntries.shift()!
        if (
          self.destroyed ||
          isDocumentHidden() ||
          !historyRequestStillRelevant(historyRequest, getHistoryRequestSnapshot()) ||
          !self.historyRequestPolicy.canRequest(requestEntityId)
        )
          continue
        const cachedSeries = self.historySeries.get(requestEntityId),
          cachedSeriesEntry = self.historySeriesCache.get(historySeriesCacheKey(requestEntityId, historyRequest.hours)),
          combinedSeries = [cachedSeries, cachedSeriesEntry]
            .filter(
              (seriesEntry) =>
                seriesEntry && seriesEntry.hours === historyRequest.hours && Array.isArray(seriesEntry.points),
            )
            .sort((seriesEntryA, seriesEntryB) => seriesEntryB.fetchedAt - seriesEntryA.fetchedAt)[0]
        if (combinedSeries && requestTimestamp - combinedSeries.fetchedAt < historyRequest.interval * 1000) {
          cachedSeries !== combinedSeries &&
            (self.historySeries.set(requestEntityId, combinedSeries), (hasHistoryChanged = true))
          continue
        }
        if (self.historyFetches.has(requestEntityId)) continue
        self.historyFetches.add(requestEntityId)
        const abortController = typeof AbortController == 'function' ? new AbortController() : null
        abortController && self.historyAbortControllers.add(abortController)
        const historyFetchTimer = window.setTimeout(() => abortController?.abort(), HISTORY_FETCH_TIMEOUT_MS)
        try {
          const historyResponse = await fetch(
            '/api/v1/ha/history?entityId=' + encodeURIComponent(requestEntityId) + '&hours=' + historyRequest.hours,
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
            if (!historyRequestStillRelevant(historyRequest, getHistoryRequestSnapshot()) || self.destroyed) continue
            shouldRetryHistory =
              Number.isFinite(self.historyRequestPolicy.failure(requestEntityId, historyResponse.status)) ||
              shouldRetryHistory
            continue
          }
          const json = await historyResponse.json()
          if (
            self.destroyed ||
            isDocumentHidden() ||
            !historyRequestStillRelevant(historyRequest, getHistoryRequestSnapshot())
          )
            continue
          if (!Array.isArray(json.points)) throw new Error('历史数据格式异常')
          self.historyRequestPolicy?.success(requestEntityId)
          const historySeriesOptions = {
            points: json.points,
            hours: historyRequest.hours,
            fetchedAt: Date.now(),
          }
          self.historySeries.set(requestEntityId, historySeriesOptions)
          cacheHistorySeries(self.historySeriesCache, requestEntityId, historySeriesOptions)
          hasHistoryChanged = true
        } catch (historyFetchError: any) {
          if (
            self.destroyed ||
            isDocumentHidden() ||
            abortController?.signal.reason === 'lifecycle' ||
            !historyRequestStillRelevant(historyRequest, getHistoryRequestSnapshot())
          )
            continue
          self.historyRequestPolicy.failure(requestEntityId)
          historyFetchError?.name === 'AbortError' &&
            window.HomeOSLog?.report!('warning', '网络请求', '历史曲线请求超时', {
              entityId: requestEntityId,
              phase: 'history-timeout',
              path: '/api/v1/ha/history',
              durationMs: HISTORY_FETCH_TIMEOUT_MS,
            })!
          shouldRetryHistory = true
        } finally {
          window.clearTimeout(historyFetchTimer)
          self.historyFetches.delete(requestEntityId)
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
  /** 可见性状态表：由 IntersectionObserver 异步维护，刷新批次内零布局读取 */
  visibility: Map<string, boolean>
  hostToComponent: Map<HTMLElement, string>
}

const stateByOwner = new WeakMap<object, PauseState>()

function stateFor(owner: object): PauseState {
  const existing = stateByOwner.get(owner)
  if (existing) return existing
  const created: PauseState = {
    observer: null,
    pending: new Map(),
    hosts: new Map(),
    visibility: new Map(),
    hostToComponent: new Map(),
  }
  stateByOwner.set(owner, created)
  return created
}

function ensureComponentObserved(state: PauseState, componentId: string, host: HTMLElement): void {
  const previousHost = state.hosts.get(componentId)
  if (previousHost === host) return
  if (previousHost) {
    state.hostToComponent.delete(previousHost)
    state.observer?.unobserve(previousHost)
  }
  state.hosts.set(componentId, host)
  state.hostToComponent.set(host, componentId)
  // 新挂载控件默认按可见处理：首轮刷新不被延迟，随后由 observer 异步修正隐藏状态
  if (!state.visibility.has(componentId)) state.visibility.set(componentId, true)
  if (typeof IntersectionObserver === 'function') {
    state.observer ??= createObserver(state)
    state.observer?.observe(host)
  }
}

/** 刷新批次内的可见性判定：优先读状态表；无 IntersectionObserver 时回退同步检查。 */
function componentIsHiddenWithinBatch(
  owner: object,
  componentId: string,
  host: HTMLElement | null | undefined,
): boolean {
  if (!host || !host.isConnected) return true
  if (typeof IntersectionObserver !== 'function') return hostIsHiddenWithinBatch(host)
  const state = stateFor(owner)
  ensureComponentObserved(state, componentId, host)
  return state.visibility.get(componentId) === false
}

/** 元素当前是否「不可见」到可以暂停。 */
function hostIsHidden(host: HTMLElement | null | undefined): boolean {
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
function deferComponentRefresh(owner: object, componentId: string, host: HTMLElement, resume: ResumeCallback): void {
  const state = stateFor(owner)
  state.pending.set(componentId, resume)
  ensureComponentObserved(state, componentId, host)
}

function createObserver(state: PauseState): IntersectionObserver | null {
  if (typeof IntersectionObserver !== 'function') return null
  return new IntersectionObserver((observedEntries) => {
    for (const entry of observedEntries) {
      const host = entry.target as HTMLElement
      const componentId = state.hostToComponent.get(host)
      if (componentId === undefined) continue
      let hidden =
        !entry.isIntersecting || entry.boundingClientRect.width === 0 || entry.boundingClientRect.height === 0
      if (!hidden) {
        const view = host.ownerDocument?.defaultView
        if (view) {
          const style = view.getComputedStyle(host)
          hidden = style.display === 'none' || style.visibility === 'hidden'
        }
      }
      state.visibility.set(componentId, !hidden)
      host.classList.toggle('is-offscreen', hidden)
      if (hidden) continue
      // 重新出现：把期间合并的挂起刷新补一次
      const resume = state.pending.get(componentId)
      if (resume) {
        state.pending.delete(componentId)
        resume()
      }
    }
  })
}

/** 控件完成刷新后清掉它的待补刷新回调；观察器继续维护可见性状态表。 */
function forgetComponentRefresh(owner: object, componentId: string): void {
  const state = stateByOwner.get(owner)
  if (!state) return
  state.pending.delete(componentId)
}

/** 清理已脱离文档的控件条目：避免 hosts/hostToComponent/visibility/pending 长期强引用旧 DOM。 */
export function pruneComponentVisibility(owner: object): void {
  const state = stateByOwner.get(owner)
  if (!state || !state.hosts.size) return
  for (const [componentId, host] of state.hosts) {
    if (host.isConnected) continue
    state.observer?.unobserve(host)
    state.hosts.delete(componentId)
    state.hostToComponent.delete(host)
    state.visibility.delete(componentId)
    state.pending.delete(componentId)
  }
}

/** 销毁渲染器时清空：观察器本身不持有 DOM，但待刷新回调会闭包住整棵组件树。 */
function resetComponentVisibilityPause(owner: object): void {
  const state = stateByOwner.get(owner)
  if (!state) return
  state.observer?.disconnect()
  state.pending.clear()
  state.hosts.clear()
  state.visibility.clear()
  state.hostToComponent.clear()
  stateByOwner.delete(owner)
}
