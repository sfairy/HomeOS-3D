/**
 * @file entity-store-optimistic.util.ts
 * @module frontend/src/stores
 * 实体 store 乐观更新（Optimistic UI）：domain/service 预测纯函数 + 有状态应用/回滚。
 * 原由独立的 optimistic 纯函数模块与 entity-store-support.ts 的
 * createEntityOptimisticState 合并为完整模块（从 entity-store-support.ts 拆回）；现统一在本文件导出。
 */
import { toRaw } from 'vue'
import { useChromeStore } from '@/kernel/ui/chrome/chrome-store'
import {
  optimisticExpectationSatisfied,
  OPTIMISTIC_TIMEOUT_MESSAGE,
} from '@/domain/entity/store/optimistic-expectation'
import { clonePlain } from '@/kernel/core/clone-plain'
import { lightBrightnessFromPct } from '@/domain/entity/control/light-control-core'
import type { EntityOptimisticDeps, HaEntityState, OptimisticPrediction } from '@/kernel/entity'

/** turn_on 时把 brightness / color_temp / rgb 写入 attrs。 */
function applyLightTurnOnAttrs(attrs: Record<string, unknown>, sd: Record<string, unknown>): void {
  if (sd.brightness_pct != null) attrs.brightness = lightBrightnessFromPct(Number(sd.brightness_pct))
  if (sd.brightness != null) attrs.brightness = sd.brightness
  if (sd.color_temp_kelvin != null) attrs.color_temp_kelvin = sd.color_temp_kelvin
  if (sd.color_temp != null) {
    attrs.color_temp = sd.color_temp
    attrs.color_temp_kelvin = Math.round(1000000 / Number(sd.color_temp))
  }
  if (sd.rgb_color) attrs.rgb_color = sd.rgb_color
}

/** light 域乐观预测，从 predictOptimistic 拆出压 max / gt10。 */
function predictLightOptimistic(service: string, sd: Record<string, unknown>): OptimisticPrediction | null {
  if (service === 'turn_off') return { state: 'off' }
  if (service !== 'turn_on') return null
  const attrs: Record<string, unknown> = {}
  applyLightTurnOnAttrs(attrs, sd)
  if (!Object.keys(attrs).length) return { state: 'on' }
  return { state: 'on', attributes: attrs }
}

/**
 * 根据 domain / service 预测实体的目标状态（乐观更新）。
 *
 * 处理逻辑：
 * - toggle：取反当前 state（on ↔ off）。
 * - 各域按 service 分别预测 state 与 attributes：
 *   - light：turn_on 时同步预测 brightness / color_temp / rgb_color 等。
 *   - climate：turn_on 时根据 hvac_modes 与当前 hvac_mode 预测目标模式。
 *   - cover / valve：open / close / set_position 预测 state 与 current_position。
 *   - media_player：play / pause / stop / volume_set / volume_mute 等预测。
 *   - 其他域（switch / fan / lock / vacuum / number / select 等）按各自语义预测。
 * - 无法预测时返回 null。
 *
 * @param domain 实体域。
 * @param service HA service 名。
 * @param entityId 实体 ID。
 * @param serviceData service 参数。
 * @param current 当前实体状态（用于 toggle 与 climate 模式推断）。
 * @returns 预测结果（含 state 与 / 或 attributes）；无法预测时返回 null。
 */
export function predictOptimistic(
  domain: string,
  service: string,
  _entityId: string,
  serviceData: Record<string, unknown> | null | undefined,
  current: HaEntityState | null | undefined,
): OptimisticPrediction | null {
  const sd = serviceData || {}
  const attrs: Record<string, unknown> = {}
  let state: string | undefined

  if (service === 'toggle') {
    // 仅在当前状态明确为 on/off 时取反；unknown/unavailable/null 等未知状态不预测，避免产生假状态
    const currentState = current?.state
    if (currentState !== 'on' && currentState !== 'off') return null
    state = currentState === 'on' ? 'off' : 'on'
    return { state }
  }

  if (domain === 'light') return predictLightOptimistic(service, sd)

  switch (domain) {
    case 'scene':
      if (service === 'turn_on' || service === 'turn_off') state = service === 'turn_on' ? 'on' : 'off'
      else return null
      break
    case 'switch':
    case 'input_boolean':
    case 'siren':
    case 'remote':
      if (service === 'turn_off') state = 'off'
      else if (service === 'turn_on') state = 'on'
      else return null
      break
    case 'fan':
      if (service === 'turn_off') state = 'off'
      else if (service === 'turn_on') {
        state = 'on'
        if (sd.percentage != null) attrs.percentage = sd.percentage
        if (sd.preset_mode != null) attrs.preset_mode = sd.preset_mode
      } else if (service === 'set_percentage' && sd.percentage != null) {
        state = Number(sd.percentage) > 0 ? 'on' : 'off'
        attrs.percentage = sd.percentage
      } else if (service === 'set_preset_mode' && sd.preset_mode != null) {
        attrs.preset_mode = sd.preset_mode
      } else if (service === 'set_timer') {
        if (sd.timer_option != null) attrs.timer_option = sd.timer_option
        else if (sd.timer != null) attrs.timer_option = sd.timer
        else return null
      } else return null
      break
    case 'humidifier':
      if (service === 'turn_off') state = 'off'
      else if (service === 'turn_on') state = 'on'
      else if (service === 'set_humidity' && sd.humidity != null) attrs.humidity = sd.humidity
      else return null
      break
    case 'water_heater':
      if (service === 'turn_off') state = 'off'
      else if (service === 'turn_on') state = 'on'
      else if (service === 'set_temperature' && sd.temperature != null) attrs.temperature = sd.temperature
      else if (service === 'set_operation_mode' && sd.operation_mode) state = String(sd.operation_mode)
      else return null
      break
    case 'cover':
      if (service === 'close_cover') state = 'closed'
      else if (service === 'open_cover') state = 'open'
      else if (service === 'set_cover_position' && sd.position != null) {
        const position = Number(sd.position)
        attrs.current_position = position
        // 同步推导 state，避免卡片只看 state 时仍显示 closed 而位置已是 50%
        state = position <= 0 ? 'closed' : position >= 100 ? 'open' : 'open'
      } else return null
      break
    case 'valve':
      if (service === 'close_valve') state = 'closed'
      else if (service === 'open_valve') state = 'open'
      else if (service === 'set_position' && sd.position != null) {
        const position = Number(sd.position)
        attrs.current_position = position
        state = position <= 0 ? 'closed' : position >= 100 ? 'open' : 'open'
      } else return null
      break
    case 'lock':
      if (service === 'lock') state = 'locked'
      else if (service === 'unlock') state = 'unlocked'
      else return null
      break
    case 'media_player':
      if (service === 'media_play') state = 'playing'
      else if (service === 'media_pause') state = 'paused'
      else if (service === 'media_stop' || service === 'turn_off') state = service === 'turn_off' ? 'off' : 'idle'
      else if (service === 'volume_set' && sd.volume_level != null) {
        attrs.volume_level = sd.volume_level
      } else if (service === 'volume_mute' && sd.is_volume_muted != null) {
        attrs.is_volume_muted = sd.is_volume_muted
      } else return null
      break
    case 'climate':
      if (service === 'turn_off') state = 'off'
      else if (service === 'turn_on') {
        const modes = current?.attributes?.hvac_modes
        const preferred = current?.attributes?.hvac_mode
        state =
          preferred && preferred !== 'off'
            ? String(preferred)
            : (Array.isArray(modes) ? modes.find((m) => m && m !== 'off') : null) || 'cool'
      } else if (service === 'set_hvac_mode' && sd.hvac_mode) state = String(sd.hvac_mode)
      else if (service === 'set_fan_mode' && sd.fan_mode) attrs.fan_mode = sd.fan_mode
      else if (service === 'set_temperature') {
        if (sd.temperature != null) attrs.temperature = sd.temperature
        if (sd.target_temp_low != null) attrs.target_temp_low = sd.target_temp_low
        if (sd.target_temp_high != null) attrs.target_temp_high = sd.target_temp_high
        if (sd.temperature == null && sd.target_temp_low == null && sd.target_temp_high == null) return null
      } else if (service === 'set_swing_mode' && sd.swing_mode) attrs.swing_mode = sd.swing_mode
      else if (service === 'set_preset_mode' && sd.preset_mode) attrs.preset_mode = sd.preset_mode
      else return null
      break
    case 'vacuum':
      if (service === 'start') state = 'cleaning'
      else if (service === 'return_to_base') state = 'returning'
      else if (service === 'stop' || service === 'pause') state = 'paused'
      else if (service === 'set_fan_speed' && sd.fan_speed) attrs.fan_speed = sd.fan_speed
      else return null
      break
    case 'number':
      if (service === 'set_value' && sd.value != null) state = String(sd.value)
      else return null
      break
    case 'input_number':
      if (service === 'set_value' && sd.value != null) state = String(sd.value)
      else return null
      break
    case 'select':
    case 'input_select':
      if (service === 'select_option' && sd.option) state = String(sd.option)
      else return null
      break
    default:
      if (service === 'turn_off') state = 'off'
      else if (service === 'turn_on') state = 'on'
      else return null
  }

  const result: OptimisticPrediction = {}
  if (state !== undefined) result.state = state
  if (Object.keys(attrs).length) result.attributes = attrs
  return Object.keys(result).length ? result : null
}

// ── entity-store-optimistic.util ──
export interface OptimisticEntry {
  backup: HaEntityState | null
  /** TTL 定时器（由 armTtl 建立 / 重排；未布防时为 null） */
  timer: ReturnType<typeof setTimeout> | null
  /** 乐观预测期望（state/attributes 并集）：用于 WS 推送确认时判断是否与预测一致（B4） */
  expected?: OptimisticPrediction
  /**
   * 是否收到过「推送值本身已满足目标」的服务端帧。
   *
   * TTL 到期时 ``entities`` 里是**本地强制写入**的乐观投影，必然满足 ``expected``，
   * 直接拿它做「已达成」判定等于永远为真 —— 回滚与「未收到设备确认」提示变成死代码。
   * 只有这个标记为真（服务端确实报过目标态）才允许静默收尾。
   */
  confirmedByServer?: boolean
}

/**
 * 实体 store 乐观更新（Optimistic UI）
 */
export function createEntityOptimisticState({
  entities,
  optimisticTtlMs,
  patchDerivedChanges,
  patchProjectionsFromChanges,
  emitStateListeners,
  bumpEntityStateRevision,
  fetchEntityState,
}: EntityOptimisticDeps) {
  const optimisticState = new Map<string, OptimisticEntry>()

  /** TTL 回滚后按需 REST 校正：备份可能停在乐观写入之前的旧值 */
  function refreshAfterRollback(entityId: string): void {
    if (!fetchEntityState) return
    void fetchEntityState(entityId)
      .then((fetched) => {
        // 校正期间又产生了新的乐观写入时让位，避免覆盖用户刚点的目标态
        if (!fetched?.entity_id || entities[entityId]?._optimistic) return
        const prev = entities[entityId] ?? null
        entities[entityId] = fetched
        patchDerivedChanges([{ entity_id: entityId, oldEntity: prev, newEntity: fetched }])
        patchProjectionsFromChanges([{ entity_id: entityId }], entities)
        emitStateListeners(entityId, fetched, prev)
        bumpEntityStateRevision(entityId)
      })
      .catch(() => undefined)
  }

  function applyOptimistic(entityId: string, predicted: OptimisticPrediction): void {
    const existingEntity = entities[entityId] || null
    const existing = optimisticState.get(entityId)
    // 备份必须深拷贝：attributes 里含嵌套数组/对象（rgb_color、hvac_modes、preset_modes 等），
    // 浅拷贝会把引用共享给主缓存，后续合并或原地修改都会污染「快照」，回滚就复原不回去。
    const backup = existing ? existing.backup : existingEntity ? clonePlain(existingEntity) : null
    if (existing?.timer) clearTimeout(existing.timer)

    // 累计期望目标（state/attributes 并集）：连续多次乐观调用（如先开灯再调亮度）时
    // 期望为各次预测的并集，任一服务端推送达到最终目标即视为确认
    const expected: OptimisticPrediction = {
      state: predicted.state !== undefined ? predicted.state : existing?.expected?.state,
      attributes: {
        ...(existing?.expected?.attributes || {}),
        ...(predicted.attributes || {}),
      },
    }

    const merged: HaEntityState = existingEntity
      ? {
          ...existingEntity,
          ...(predicted.state !== undefined ? { state: predicted.state } : {}),
          attributes: { ...(existingEntity.attributes || {}), ...(predicted.attributes || {}) },
          _optimistic: true,
        }
      : {
          entity_id: entityId,
          state: predicted.state ?? 'unknown',
          attributes: predicted.attributes || {},
          _optimistic: true,
        }

    entities[entityId] = merged
    patchDerivedChanges([{ entity_id: entityId, oldEntity: existingEntity, newEntity: merged }])
    patchProjectionsFromChanges([{ entity_id: entityId }], entities)
    emitStateListeners(entityId, merged, existingEntity)
    bumpEntityStateRevision(entityId)

    optimisticState.set(entityId, { backup, timer: null, expected })
    armTtl(entityId)
  }

  /**
   * 为某实体的乐观态（重新）布一个 TTL 定时器。
   *
   * 定时器从「命令真正下发完成」重新起算，而不是从点击时刻：云端设备（小米 /
   * Yeelight）一次往返常见 2–5s，再叠 6s 确认窗口，从点击计时的预算会被往返吃掉。
   */
  function armTtl(entityId: string): void {
    const entry = optimisticState.get(entityId)
    if (!entry) return
    if (entry.timer) clearTimeout(entry.timer)
    entry.timer = setTimeout(() => expireOptimistic(entityId), optimisticTtlMs())
  }

  function touchOptimistic(entityId: string): void {
    if (!optimisticState.has(entityId)) return
    armTtl(entityId)
  }

  /**
   * TTL 到期：仍未收到服务端确认。
   *
   * 先做一次「目标态是否已达成」的兜底判定 —— 已达成时只收标记、不报警。否则回滚到
   * 最后一次确认的服务端状态并提示「未收到设备确认」，提示文案与「下发失败」严格区分：
   * 超时只代表**没等到确认**，不代表命令没生效。
   */
  function expireOptimistic(entityId: string): void {
    const entry = optimisticState.get(entityId)
    const c = entities[entityId]
    if (!c || !c._optimistic) {
      optimisticState.delete(entityId)
      return
    }
    if (entry?.confirmedByServer && optimisticExpectationSatisfied(entry?.expected, c)) {
      // 只有在**服务端确实报过目标态**时才静默收尾。``c`` 是本地强制写入的乐观投影，
      // 无条件用它做「已达成」判定会让这个分支永远成立，回滚与「未收到设备确认」
      // 提示都变成死代码 —— 命令根本没执行，界面却一直显示已生效。
      const settled: HaEntityState = { ...toRaw(c) }
      delete settled._optimistic
      entities[entityId] = settled
      patchDerivedChanges([{ entity_id: entityId, oldEntity: c, newEntity: settled }])
      patchProjectionsFromChanges([{ entity_id: entityId }], entities)
      bumpEntityStateRevision(entityId)
      optimisticState.delete(entityId)
      return
    }
    const prev: HaEntityState = { ...toRaw(c) }
    if (entry?.backup) {
      entities[entityId] = entry.backup
      patchDerivedChanges([{ entity_id: entityId, oldEntity: prev, newEntity: entry.backup }])
      patchProjectionsFromChanges([{ entity_id: entityId }], entities)
      emitStateListeners(entityId, entry.backup, prev)
    } else {
      // 与 rollbackOptimistic 语义统一：无备份（乐观新建实体）时删除实体，
      // 而非仅剥离乐观标记残留幽灵实体，避免派生索引与实体表不一致
      delete entities[entityId]
      patchDerivedChanges([{ entity_id: entityId, oldEntity: prev, newEntity: null }])
      emitStateListeners(entityId, null, prev)
    }
    bumpEntityStateRevision(entityId)
    useChromeStore().notify(OPTIMISTIC_TIMEOUT_MESSAGE, 'warning')
    // 备份是「乐观写入前」的旧值，可能已被其他推送刷新；回滚后异步拉一次真值校正
    refreshAfterRollback(entityId)
    optimisticState.delete(entityId)
  }

  function clearOptimistic(entityId: string): void {
    const e = optimisticState.get(entityId)
    if (!e) return
    if (e.timer) clearTimeout(e.timer)
    optimisticState.delete(entityId)
  }

  function rollbackOptimistic(entityId: string): void {
    const e = optimisticState.get(entityId)
    if (!e) return
    if (e.timer) clearTimeout(e.timer)
    optimisticState.delete(entityId)
    const previousEntity = entities[entityId]
    if (previousEntity && previousEntity._optimistic) {
      const optimisticSnapshot: HaEntityState = { ...toRaw(previousEntity) }
      if (e.backup) {
        entities[entityId] = e.backup
        patchDerivedChanges([{ entity_id: entityId, oldEntity: optimisticSnapshot, newEntity: e.backup }])
        patchProjectionsFromChanges([{ entity_id: entityId }], entities)
        emitStateListeners(entityId, e.backup, optimisticSnapshot)
      } else {
        delete entities[entityId]
        patchDerivedChanges([{ entity_id: entityId, oldEntity: optimisticSnapshot, newEntity: null }])
        emitStateListeners(entityId, null, optimisticSnapshot)
      }
      bumpEntityStateRevision(entityId)
    }
  }

  /** 回滚全部未确认乐观态（队列丢弃 / 背压重同步时调用） */
  function rollbackAllOptimistic(): number {
    const ids = [...optimisticState.keys()]
    for (const id of ids) rollbackOptimistic(id)
    return ids.length
  }

  /** 期望已达成：静默摘 `_optimistic` 标记。 */
  function settleMatchedOptimistic(entityId: string, current: HaEntityState, entry: OptimisticEntry | undefined): void {
    if (entry?.timer) clearTimeout(entry.timer)
    const settledEntity: HaEntityState = { ...toRaw(current) }
    delete settledEntity._optimistic
    entities[entityId] = settledEntity
    patchDerivedChanges([{ entity_id: entityId, oldEntity: current, newEntity: settledEntity }])
    patchProjectionsFromChanges([{ entity_id: entityId }], entities)
    bumpEntityStateRevision(entityId)
    optimisticState.delete(entityId)
  }

  /** 期望未达成：REST 拉真值覆盖仍挂着的乐观假象。 */
  function resyncOptimisticFromFetch(entityId: string): void {
    if (!fetchEntityState) return
    void fetchEntityState(entityId)
      .then((fetched) => {
        if (!fetched?.entity_id) return
        const live = optimisticState.get(entityId)
        if (!live) return
        if (live.timer) clearTimeout(live.timer)
        optimisticState.delete(entityId)
        const prev = entities[entityId] ?? null
        const clean: HaEntityState = { ...fetched }
        delete clean._optimistic
        entities[entityId] = clean
        patchDerivedChanges([{ entity_id: entityId, oldEntity: prev, newEntity: clean }])
        patchProjectionsFromChanges([{ entity_id: entityId }], entities)
        emitStateListeners(entityId, clean, prev)
        bumpEntityStateRevision(entityId)
      })
      .catch(() => undefined)
  }

  /**
   * F10：状态推送积压丢包并对齐后，按缓存/REST 真值结清乐观态。
   *
   * - 期望已达成 → 静默摘 `_optimistic`（不误报超时）
   * - 期望未达成 → REST 拉真值覆盖；仍挂着乐观假象时不会被 soft-resync 跳过
   */
  function confirmOptimisticAfterResync(_reason?: string): number {
    const ids = [...optimisticState.keys()]
    let settled = 0
    for (const entityId of ids) {
      const entry = optimisticState.get(entityId)
      const current = entities[entityId]
      if (!current) {
        clearOptimistic(entityId)
        continue
      }
      if (optimisticExpectationSatisfied(entry?.expected, current)) {
        settleMatchedOptimistic(entityId, current, entry)
        settled += 1
        continue
      }
      resyncOptimisticFromFetch(entityId)
    }
    return settled
  }

  /**
   * 静默丢弃全部乐观态（不写回备份、不派发通知）。
   *
   * 用于「整表清空」：账号切换 / 登出时 ``entities`` 已经被清掉，此时若让 TTL 到期或
   * 反向回滚把 ``entry.backup`` 写回去，上一账号的实体（含 ``rgb_color`` / ``hvac_modes``
   * 这些属性）就会出现在新账号的实体表里，而且没有任何后续推送会纠正它。
   * 关键是**连定时器一起清**：只清 Map 不清 ``timer`` 的话，定时器仍会在新会话触发。
   */
  function discardAllOptimistic(): number {
    const count = optimisticState.size
    for (const entry of optimisticState.values()) {
      if (entry.timer) clearTimeout(entry.timer)
    }
    optimisticState.clear()
    return count
  }

  return {
    applyOptimistic,
    clearOptimistic,
    rollbackOptimistic,
    rollbackAllOptimistic,
    confirmOptimisticAfterResync,
    discardAllOptimistic,
    touchOptimistic,
    optimisticState,
  }
}
