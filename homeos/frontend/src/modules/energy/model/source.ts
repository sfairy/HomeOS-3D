import {
  ENERGY_CONVENTION_PREFIX,
  createDefaultEnergySource,
  getFieldDef,
  balanceAttrCandidatesForField,
  type EnergyCategory,
  type EnergyFieldDef,
} from '@/modules/energy/model/fields'
import { readEntityAttr } from '@/modules/energy/model/entity-read'
import {
  resolveAccountNumbers,
  resolvePrimaryAccountIndex,
  resolveConventionAccountAtIndex,
  resolveRawAccountRowCount,
} from '@/modules/energy/model/account/resolve'
import {
  resolveAccountEntityEntries,
  resolveMultiAccountEntries,
  resolveMultiAccountEntityMap,
} from '@/modules/energy/model/account/entity'
import { resolveConfiguredAccountIndices } from '@/modules/energy/model/account/display'
import type { HaEntityState } from '@/modules/entities/model/entity'
import type { EnergyAccountSourceLike } from '@/modules/energy/model/account/types'
import { parseJsonLoose } from '@/core/format/values'

type StatsSensors = {
  energySources?: Partial<Record<EnergyCategory, Record<string, unknown>>>
  powerEntityId?: string
  meterEntityId?: string
}

type EntityMap = Record<string, HaEntityState | undefined>

type EnergySourceCfg = EnergyAccountSourceLike & {
  attrMap?: Record<string, string>
  entities?: Array<{ entityId?: string }>
}

/**
 * entity 模式下解析指定账户索引的主实体 ID。
 * resolveTargetEntityId / resolvePrimaryEntityId 共用，避免双份分支漂移。
 */
function resolveEntityModePrimaryId(cfg: EnergySourceCfg, accountIndex = 0): string {
  if (Array.isArray(cfg.accountEntities) && cfg.accountEntities.length) {
    const rows = cfg.accountEntities
    const direct = String(rows[accountIndex]?.entityId ?? '').trim()
    if (direct) return direct
    const primaryIndex = resolvePrimaryAccountIndex(cfg, rows.length)
    return (
      String(rows[primaryIndex]?.entityId ?? '').trim() ||
      rows.map((row: { entityId?: string }) => String(row?.entityId ?? '').trim()).find(Boolean) ||
      ''
    )
  }
  const entityEntries = resolveAccountEntityEntries(cfg)
  if (entityEntries.length) {
    const direct = String(entityEntries[accountIndex]?.entityId ?? '').trim()
    if (direct) return direct
    const primaryIndex = resolvePrimaryAccountIndex(cfg, entityEntries.length)
    return entityEntries[primaryIndex]?.entityId?.trim() || entityEntries[0]?.entityId?.trim() || ''
  }
  return cfg.entityId?.trim() || ''
}

/**
 * 解析 entity 模式下指定账户索引对应的目标实体 ID；其它模式取顶层 entityId。
 *
 * @param cfg 能源源配置。
 * @param accountIndex 账户索引，默认 0。
 * @returns 目标实体 ID；无可用配置时返回空字符串。
 */
function resolveTargetEntityId(cfg: EnergySourceCfg, accountIndex = 0): string {
  if (cfg.mode === 'entity') {
    return resolveEntityModePrimaryId(cfg, accountIndex)
  }
  return cfg.entityId?.trim() || ''
}

/**
 * 解析能源配置：合并默认值 + 原始配置（convention 模式 trim account），按 stats/cat 缓存复用。
 * @param statsSensors 统计传感器配置对象。
 * @param cat 能源类别。
 * @returns 规范化后的能源配置对象。
 */
type NormalizedEnergySourceCfg = EnergySourceCfg & ReturnType<typeof createDefaultEnergySource>

/** 同一 statsSensors 对象上按 category 复用规范化结果（多类别轮询不再单槽互斥）。 */
const normalizeEnergySourceCache = new WeakMap<object, Map<string, NormalizedEnergySourceCfg>>()
let normalizeEnergySourceNullCache: Map<string, NormalizedEnergySourceCfg> | null = null

export function normalizeEnergySource(statsSensors: StatsSensors | null | undefined, cat: EnergyCategory | string) {
  const key = String(cat)
  let byCat: Map<string, NormalizedEnergySourceCfg> | null | undefined
  if (statsSensors && typeof statsSensors === 'object') {
    byCat = normalizeEnergySourceCache.get(statsSensors)
    if (!byCat) {
      byCat = new Map()
      normalizeEnergySourceCache.set(statsSensors, byCat)
    }
  } else {
    byCat = normalizeEnergySourceNullCache || (normalizeEnergySourceNullCache = new Map())
  }
  const hit = byCat.get(key)
  if (hit) return hit
  const stats = statsSensors || {}
  const raw = stats.energySources?.[cat as EnergyCategory]
  const base = {
    ...createDefaultEnergySource(),
    ...((raw || {}) as Partial<ReturnType<typeof createDefaultEnergySource>>),
  } as NormalizedEnergySourceCfg
  const cfg = base.mode === 'convention' ? { ...base, account: base.account?.trim() || '' } : base
  byCat.set(key, cfg)
  return cfg
}

/**
 * 按约定规则拼装实体 ID：`sensor.{prefix}_{account后4位}_{suffix}`。
 *
 * @param cat 能源类别。
 * @param account 账户号码。
 * @param suffix 后缀（如 balance / power / 日用量等）。
 * @returns 拼装的实体 ID；账户号或后缀为空时返回空字符串。
 */
function conventionEntityId(
  cat: EnergyCategory | string,
  account: string | null | undefined,
  suffix: string | null | undefined,
) {
  const acc = String(account || '').trim()
  if (!acc || !suffix) return ''
  const prefix = (ENERGY_CONVENTION_PREFIX as Record<string, string>)[cat]
  const base = acc.slice(-4)
  return `sensor.${prefix}_${base}_${suffix}`
}

/**
 * 读取实体的 state 值，过滤 HA 的无效状态（unavailable / unknown）。
 *
 * @param entities 实体映射表。
 * @param entityId 实体 ID。
 * @returns state 字符串；实体不存在或状态无效时返回 undefined。
 */
export function readEntityState(entities: EntityMap, entityId: string | null | undefined) {
  if (!entityId) return undefined
  const ent = entities[entityId]
  if (!ent) return undefined
  const state = ent.state
  if (state === 'unavailable' || state === 'unknown') return undefined
  return state
}

/**
 * 将值宽松解析为 JSON；解析失败时返回原始值（'raw' 模式）。
 *
 * @param val 原始值（可能是 JSON 字符串、数字、对象等）。
 * @returns 解析后的值。
 */
export function parseJsonValue(val: unknown) {
  return parseJsonLoose(val, 'raw')
}

function balanceEntityId(cat: EnergyCategory | string, account: string | null | undefined) {
  return conventionEntityId(cat, account, 'balance')
}

/** 从约定模式的 balance 实体 attributes 中按候选键读字段，返回首个非空值。 */
function readBalanceField(
  cat: EnergyCategory | string,
  fieldKey: string,
  def: EnergyFieldDef | undefined,
  entities: EntityMap,
  account: string,
) {
  const mainId = balanceEntityId(cat, account)
  if (!mainId) return undefined
  for (const key of balanceAttrCandidatesForField(cat, fieldKey, def)) {
    const val = readEntityAttr(entities, mainId, key)
    if (val !== undefined && val !== null && val !== '') return val
  }
  return undefined
}

/** 解析弹窗场景的余额实体 ID：entity 模式直接用主 entityId；约定模式派生前缀拼 balance；其余回退主实体。 */
export function resolvePopupBalanceId(
  cat: EnergyCategory | string,
  statsSensors: StatsSensors | null | undefined,
  activeEntityId: string | null | undefined,
) {
  const cfg = normalizeEnergySource(statsSensors, cat)
  if (cfg.mode === 'entity' && cfg.entityId?.trim()) return cfg.entityId.trim()
  if (activeEntityId) {
    const prefix = resolveEntityPrefix(cat, statsSensors, activeEntityId)
    if (prefix) return prefix + 'balance'
  }
  return resolvePrimaryEntityId(cat, statsSensors)
}

/** 判断字段是否可跨账户合计：number / balance / 带单位 → 可；list/object/string/日期时间 → 不可。 */
function isAggregatableField(fieldKey: string, def: EnergyFieldDef | undefined): boolean {
  if (!def) return false
  if (def.type === 'list' || def.type === 'object') return false
  if (def.type === 'string') return false
  if (fieldKey.includes('Date') || fieldKey.includes('Time') || fieldKey === 'refreshTime') return false
  return def.type === 'number' || fieldKey === 'balance' || !!def.unit
}

/** 多账户字段合计：仅 1 账户直接返回；不可合计取主账户值；可合计遍历所有账户求和。 */
export function resolveFieldRawAggregated(
  cat: EnergyCategory | string,
  fieldKey: string,
  statsSensors: StatsSensors | null | undefined,
  entities: EntityMap,
) {
  const cfg = normalizeEnergySource(statsSensors, cat)
  const def = getFieldDef(cat as EnergyCategory, fieldKey)
  if (!def) return undefined
  const indices = resolveConfiguredAccountIndices(cfg)
  if (indices.length <= 1) {
    return resolveFieldRaw(cat, fieldKey, statsSensors, entities, indices[0] ?? 0, cfg)
  }
  if (!isAggregatableField(fieldKey, def)) {
    const primaryIdx = resolvePrimaryAccountIndex(cfg, resolveRawAccountRowCount(cfg))
    const preferred = indices.includes(primaryIdx) ? primaryIdx : indices[0]
    return resolveFieldRaw(cat, fieldKey, statsSensors, entities, preferred, cfg)
  }
  let sum = 0
  let hasAny = false
  for (const idx of indices) {
    const raw = resolveFieldRaw(cat, fieldKey, statsSensors, entities, idx, cfg)
    if (raw == null || raw === '' || raw === '--' || raw === 'unavailable' || raw === 'unknown') continue
    const num = parseFloat(String(raw))
    if (Number.isNaN(num)) continue
    sum += num
    hasAny = true
  }
  return hasAny ? sum : undefined
}

/**
 * 解析单个逻辑字段的原始值：按 convention / entity / multi 三种模式分别处理。
 * list/object 尝试 JSON 解析；balance 优先读 state；cfgOverride 传入可跳过重复 normalize。
 * @param cat 能源类别。
 * @param fieldKey 字段 key。
 * @param statsSensors 统计传感器配置。
 * @param entities 实体映射表。
 * @param accountIndex 账户索引，默认 0。
 * @param cfgOverride 已规范化的能源配置；传入时可跳过重复 normalize。
 * @returns 字段原始值；无法解析时返回 undefined。
 */
export function resolveFieldRaw(
  cat: EnergyCategory | string,
  fieldKey: string,
  statsSensors: StatsSensors | null | undefined,
  entities: EntityMap,
  accountIndex = 0,
  cfgOverride?: NormalizedEnergySourceCfg,
) {
  const cfg = cfgOverride ?? normalizeEnergySource(statsSensors, cat)
  const def = getFieldDef(cat as EnergyCategory, fieldKey)
  if (!def) return undefined
  const accounts = resolveAccountNumbers(cfg)
  if (cfg.mode === 'convention') {
    const account =
      Array.isArray(cfg.accountEntries) && cfg.accountEntries.length
        ? resolveConventionAccountAtIndex(cfg, accountIndex)
        : accounts[accountIndex] || accounts[0] || ''
    if (!account) return undefined
    if (def.type === 'list' || def.type === 'object') {
      const mainId = balanceEntityId(cat, account)
      const attrName = def.defaultAttr || def.listAttrFallback
      const val = parseJsonValue(readEntityAttr(entities, mainId, attrName))
      if (val != null && val !== '') return val
      if (def.conventionSuffix) {
        const chartEnt = conventionEntityId(cat, account, def.conventionSuffix)
        const chartAttr = def.listAttrFallback || def.defaultAttr
        return parseJsonValue(readEntityAttr(entities, chartEnt, chartAttr))
      }
      return undefined
    }
    if (fieldKey === 'balance') {
      return readEntityState(entities, balanceEntityId(cat, account))
    }
    if (def.balanceAttrOnly || !def.conventionSuffix) {
      const fromBalance = readBalanceField(cat, fieldKey, def, entities, account)
      if (fromBalance !== undefined) return fromBalance
    }
    if (def.conventionSuffix) {
      const entityId = conventionEntityId(cat, account, def.conventionSuffix)
      const entityState = readEntityState(entities, entityId)
      if (entityState !== undefined) return entityState
    }
    return readBalanceField(cat, fieldKey, def, entities, account)
  }
  if (cfg.mode === 'entity') {
    const entityId = resolveTargetEntityId(cfg, accountIndex)
    if (!entityId) return undefined
    const attrName = cfg.attrMap?.[fieldKey]?.trim()
    if (fieldKey === 'balance' && !attrName) {
      const bal = readEntityState(entities, entityId)
      if (bal !== undefined) return bal
    }
    if (def.type === 'list' || def.type === 'object') {
      const keys = attrName ? [attrName] : balanceAttrCandidatesForField(cat, fieldKey, def)
      for (const key of keys) {
        const val = parseJsonValue(readEntityAttr(entities, entityId, key))
        if (val != null && val !== '') return val
      }
      if (def.conventionSuffix) {
        const prefix = resolveEntityPrefix(cat, statsSensors, entityId)
        const chartEnt = prefix ? prefix + def.conventionSuffix : ''
        if (chartEnt && entities[chartEnt]) {
          return parseJsonValue(readEntityAttr(entities, chartEnt, def.listAttrFallback || def.defaultAttr))
        }
      }
      return undefined
    }
    if (attrName) {
      const attrVal = readEntityAttr(entities, entityId, attrName)
      if (attrVal !== undefined) return attrVal
    }
    const mappedEntity = cfg.entityMap?.[fieldKey]?.trim()
    if (mappedEntity) {
      const entityState = readEntityState(entities, mappedEntity)
      if (entityState !== undefined) return entityState
    }
    for (const key of balanceAttrCandidatesForField(cat, fieldKey, def)) {
      const attrVal = readEntityAttr(entities, entityId, key)
      if (attrVal !== undefined && attrVal !== null && attrVal !== '') return attrVal
    }
    const prefix = resolveEntityPrefix(cat, statsSensors, entityId)
    if (prefix && def.conventionSuffix) {
      const sibling = readEntityState(entities, prefix + def.conventionSuffix)
      if (sibling !== undefined) return sibling
    }
    if (fieldKey === 'balance') return readEntityState(entities, entityId)
    return undefined
  }
  if (cfg.mode === 'multi') {
    const map = resolveMultiAccountEntityMap(cfg, accountIndex)
    if (def.type === 'list' || def.type === 'object') {
      const mapped = map[fieldKey]?.trim()
      const candidates = [mapped, map.balance?.trim(), resolvePrimaryEntityId(cat, statsSensors, accountIndex)].filter(
        Boolean,
      ) as string[]
      for (const entityId of candidates) {
        if (mapped && entityId === mapped) {
          const entityState = readEntityState(entities, entityId)
          if (entityState !== undefined) {
            const parsed = parseJsonValue(entityState)
            if (parsed != null && parsed !== '') return parsed
          }
        }
        const keys = balanceAttrCandidatesForField(cat, fieldKey, def)
        for (const key of keys) {
          const val = parseJsonValue(readEntityAttr(entities, entityId, key))
          if (val != null && val !== '') return val
        }
      }
      return undefined
    }
    const entityId = map[fieldKey]?.trim()
    return readEntityState(entities, entityId)
  }
  return undefined
}

/**
 * 解析主实体 ID（弹窗/分析用）：entity 按 accountEntities 索引取；multi 按 multiAccounts 索引或 entityMap.balance；
 * convention 按账户号拼 balance 实体 ID。
 * @param cat 能源类别。
 * @param statsSensors 统计传感器配置。
 * @param accountIndex 账户索引，默认 0。
 * @returns 主实体 ID；无配置时返回空字符串。
 */
function resolvePrimaryEntityId(
  cat: EnergyCategory | string,
  statsSensors: StatsSensors | null | undefined,
  accountIndex = 0,
) {
  const cfg = normalizeEnergySource(statsSensors, cat)
  if (cfg.mode === 'entity') {
    return resolveEntityModePrimaryId(cfg, accountIndex)
  }
  if (cfg.mode === 'multi') {
    const rows =
      Array.isArray(cfg.multiAccounts) && cfg.multiAccounts.length ? cfg.multiAccounts : resolveMultiAccountEntries(cfg)
    if (rows.length) {
      const primaryIndex = resolvePrimaryAccountIndex(cfg, rows.length)
      const row = rows[accountIndex] || rows[primaryIndex] || rows[0]
      return (
        row?.entityId?.trim() ||
        row?.entityMap?.balance?.trim() ||
        Object.values(row?.entityMap || {}).find((candidateValue) => String(candidateValue || '').trim()) ||
        ''
      )
    }
    return (
      cfg.entityMap?.balance?.trim() ||
      Object.values(cfg.entityMap || {}).find((candidateValue) => String(candidateValue || '').trim()) ||
      ''
    )
  }
  const account = resolveConventionAccountAtIndex(cfg, accountIndex)
  if (account) {
    return conventionEntityId(cat, account, 'balance')
  }
  return ''
}

/** 解析多账户选项列表（弹窗账户切换）：entity 返回所有 entityId；multi 返回各行 entityId/balance；convention 拼 balance 实体 ID。 */
export function resolveAccountEntityIds(cat: EnergyCategory | string, statsSensors: StatsSensors | null | undefined) {
  const cfg = normalizeEnergySource(statsSensors, cat)
  if (cfg.mode === 'entity') {
    const entityEntries = resolveAccountEntityEntries(cfg)
    if (entityEntries.length) {
      return entityEntries.map((entry) => entry.entityId).filter(Boolean)
    }
    const id = cfg.entityId?.trim()
    return id ? [id] : []
  }
  if (cfg.mode === 'multi') {
    return resolveMultiAccountEntries(cfg)
      .map((row) => row.entityId?.trim() || row.entityMap?.balance?.trim() || '')
      .filter(Boolean)
  }
  return resolveAccountNumbers(cfg)
    .map((acc) => conventionEntityId(cat, acc, 'balance'))
    .filter(Boolean)
}

/**
 * 解析实体 ID 前缀（用于派生兄弟实体如日用量、曲线等）。
 * entity 模式取主 entityId 最后一个 `_` 之前；convention 模式从账户号派生。
 * @param cat 能源类别。
 * @param statsSensors 统计传感器配置。
 * @param entityId 参考实体 ID。
 * @param accountIndex 账户索引，默认 0。
 * @returns 实体 ID 前缀字符串。
 */
export function resolveEntityPrefix(
  cat: EnergyCategory | string,
  statsSensors: StatsSensors | null | undefined,
  entityId: string | null | undefined,
  accountIndex = 0,
) {
  const cfg = normalizeEnergySource(statsSensors, cat)
  const eid = entityId || resolvePrimaryEntityId(cat, statsSensors, accountIndex)
  if (cfg.mode === 'entity') {
    const mainId = String(eid || cfg.entityId || '').trim()
    if (mainId) {
      const i = mainId.lastIndexOf('_')
      if (i > 0) return mainId.substring(0, i + 1)
      return `${mainId}_`
    }
  }
  if (cfg.mode === 'convention' || !cfg.mode) {
    // convention 模式下**账户号是权威来源**，必须排在「从实体 ID 猜」前面。
    // 从实体 ID 猜（取最后一个 `_` 之前）对多段后缀不成立：
    // `sensor.gas_3430_daily_usage` → 拼出不存在的 `sensor.gas_3430_daily_balance`，
    // daylist/monthlist 全部取不到（表现为燃气卡永远空、电力卡正常）。
    const account = resolveConventionAccountAtIndex(cfg, accountIndex)
    if (account) {
      const prefix = (ENERGY_CONVENTION_PREFIX as Record<string, string>)[cat]
      if (prefix) return `sensor.${prefix}_${account.slice(-4)}_`
    }
    if (eid) {
      const i = eid.lastIndexOf('_')
      if (i > 0) return eid.substring(0, i + 1)
    }
  }
  if (eid) {
    const i = eid.lastIndexOf('_')
    return i > 0 ? eid.substring(0, i + 1) : `${eid}_`
  }
  return ''
}

/**
 * 格式化数字为指定小数位数的字符串。
 *
 * @param val 原始值。
 * @param decimals 小数位数，默认 2。
 * @returns 格式化后的字符串；无效值返回 '--'。
 */
export function formatNum(val: unknown, decimals = 2) {
  if (val === '--' || val === null || val === undefined) return '--'
  const num = parseFloat(String(val))
  return Number.isNaN(num) ? '--' : num.toFixed(decimals)
}
