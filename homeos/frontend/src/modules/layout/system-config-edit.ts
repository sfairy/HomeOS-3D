/** 系统配置可编辑视图构建工具 */
import { getSectionLabels } from '@/modules/layout/composables/use-system-config'
import { inferSystemConfigFieldType, NESTED_JSON_FIELDS } from '@/core/config/system-config.expert.ts'
import { SYSTEM_CONFIG_FIELD_KEYS } from '@/core/config/system-config.expert.ts'
import { isNumericMultiField } from '@/core/config/system-config.expert.ts'
import type { SystemConfig } from '@/core/config/system-config.types.ts'
import type {
  EditableConfigField,
  EditableConfigSection,
  EditableConfigSnapshot,
  SystemConfigPendingFieldKey,
} from '@/core/config/system-config.types.ts'

const CONFIG_MASK = '••••••••'

const EXCLUDED_SECTIONS = new Set([
  'voice',
  'envSensorMap',
  'mediaPlaylists',
  'voiceCommands',
  'profiles',
  'clientPower',
])

/** 把字段值适配为表单展示值：object→JSON 文本，array→逗号串，其余原样 */
function fieldDisplayValue(type: string, value: unknown): string | number | boolean {
  if (type === 'object') return JSON.stringify(value ?? {}, null, 2)
  if (Array.isArray(value)) return value.map((item) => String(item)).join(', ')
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  return value == null ? '' : String(value)
}

/**
 * 对象数组没有可逆的「逗号串」表单表示：渲染成 "[object Object]"、存回去就是一堆字符串。
 * 这类字段各自有专用编辑卡（如 `ui.agentQuickPrompts`），通用表单直接跳过。
 */
function isObjectArrayList(value: unknown): boolean {
  return Array.isArray(value) && value.some((item) => item !== null && typeof item === 'object')
}

/** 能安全渲染成表单控件的值：标量、字符串数组，或白名单内的 JSON 对象 */
function isEditableFieldValue(fieldKey: string, value: unknown): boolean {
  if (isObjectArrayList(value)) return false
  const plainObject = !!value && typeof value === 'object'
  return !plainObject || NESTED_JSON_FIELDS.has(fieldKey)
}

/**
 * 把 SystemConfig 转换为可编辑分节视图
 *
 * 跳过 _ 前缀字段、非对象、数组、EXCLUDED_SECTIONS 与未在字段白名单内的字段；
 * 密码字段若为掩码则标记 isMasked。
 *
 * @param data - 后端返回的 SystemConfig。
 * @returns 可编辑分节数组；无可编辑字段时分节为空。
 */
export function toEditableSections(data: SystemConfig | Record<string, unknown>): EditableConfigSection[] {
  const sections: EditableConfigSection[] = []
  const record = data as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (key.startsWith('_')) continue
    const rawValue = record[key]
    if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) continue
    if (EXCLUDED_SECTIONS.has(key)) continue
    const section = rawValue as Record<string, unknown>
    const fields: EditableConfigSection['fields'] = []
    for (const fieldKey of Object.keys(section)) {
      if (!SYSTEM_CONFIG_FIELD_KEYS.has(fieldKey)) continue
      const value = section[fieldKey]
      if (!isEditableFieldValue(fieldKey, value)) continue
      const type = inferSystemConfigFieldType(value, fieldKey)
      const isMasked = type === 'password' && (value === CONFIG_MASK || value === '********')
      fields.push({
        key: fieldKey,
        type,
        value: fieldDisplayValue(type, value),
        isMasked,
      })
    }
    if (fields.length) {
      sections.push({ key, label: getSectionLabels()[key] || '运行参数', fields })
    }
  }
  return sections
}

/** 表单展示值 → 持久化值（按字段类型分派）。 */
function coerceFieldValue(sectionKey: string, field: EditableConfigField): unknown {
  const raw: unknown = field.value
  if (field.type === 'object') {
    try {
      return JSON.parse(String(raw || '{}'))
    } catch {
      throw new Error(`${sectionKey}.${field.key} JSON 格式无效`)
    }
  }
  if (field.type === 'array' || field.type === 'entity-list' || field.type === 'multi-select') {
    return parseListValue(field.key, raw)
  }
  if (field.type === 'number') return Number(raw)
  return raw
}

/** 列表型字段：逗号串 / 数组 → 字符串数组（数字型多选还原成数字）。 */
function parseListValue(key: string, raw: unknown): unknown[] {
  const tokens = Array.isArray(raw)
    ? raw.map((item) => String(item ?? '').trim()).filter(Boolean)
    : String(raw ?? '')
        .split(/[,，\s]+/)
        .map((token) => token.trim())
        .filter(Boolean)
  // ``dndWeekdays`` 这类字段后端按整数校验，逗号串必须还原成数字，
  // 否则「周一」存进去变成 "1" 字符串，保存直接 422。
  return isNumericMultiField(key) ? tokens.map((token) => Number(token)).filter((num) => Number.isFinite(num)) : tokens
}

export function fromEditableSections(sectionList: EditableConfigSection[]): EditableConfigSnapshot {
  const out: EditableConfigSnapshot = {}
  for (const section of sectionList) {
    out[section.key] = {}
    for (const field of section.fields) {
      if (
        field.type === 'password' &&
        field.isMasked &&
        (field.value === CONFIG_MASK || field.value === '********' || !String(field.value || '').trim())
      ) {
        continue
      }
      out[section.key][field.key] = coerceFieldValue(section.key, field)
    }
  }
  return out
}

/** 仅序列化含 pending 字段的分区（保存时避免覆盖未修改分区） */
export function fromEditableSectionsPending(
  sectionList: EditableConfigSection[],
  pendingFieldKeys: Set<SystemConfigPendingFieldKey | string>,
): EditableConfigSnapshot {
  const pendingSections = new Set<string>()
  for (const key of pendingFieldKeys) {
    const sep = key.indexOf(':')
    if (sep > 0) pendingSections.add(key.slice(0, sep))
  }
  if (!pendingSections.size) return {}
  const full = fromEditableSections(sectionList)
  const out: EditableConfigSnapshot = {}
  for (const sk of Object.keys(full)) {
    if (pendingSections.has(sk)) out[sk] = full[sk]
  }
  return out
}

/** 解析已保存快照 JSON 字符串；空或非法时返回 null（不抛错以容错） */
function parseSavedSnapshot(savedSnapshot: string | null | undefined): EditableConfigSnapshot | null {
  if (!savedSnapshot) return null
  try {
    const parsed = JSON.parse(savedSnapshot) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as EditableConfigSnapshot) : null
  } catch {
    return null
  }
}

function configValueEquals(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a == null || b == null) return false
  if (typeof a !== 'object' || typeof b !== 'object') return false
  return JSON.stringify(a) === JSON.stringify(b)
}

export interface SystemConfigPendingSummary {
  keys: Set<SystemConfigPendingFieldKey>
  sectionMap: Record<string, number>
}

/** 一次解析快照、一次遍历得出 pending 键集合与分区计数（避免重复 JSON.parse/stringify）。 */
export function getSystemConfigPendingSummary(
  sectionList: EditableConfigSection[],
  savedSnapshot: string | null | undefined,
): SystemConfigPendingSummary {
  const prev = parseSavedSnapshot(savedSnapshot)
  if (!prev) return { keys: new Set(), sectionMap: {} }
  const cur = fromEditableSections(sectionList)
  const keys = new Set<SystemConfigPendingFieldKey>()
  const sectionMap: Record<string, number> = {}
  for (const sk of Object.keys(cur)) {
    let count = 0
    for (const fieldKey of Object.keys(cur[sk] || {})) {
      const currentValue = cur[sk][fieldKey]
      const previousValue = prev[sk]?.[fieldKey]
      if (!configValueEquals(currentValue, previousValue)) {
        keys.add(`${sk}:${fieldKey}`)
        count++
      }
    }
    if (count) sectionMap[sk] = count
  }
  return { keys, sectionMap }
}

/** 对比当前编辑态与快照，返回 pending 字段键集合（sectionKey:fieldKey） */
export function getSystemConfigPendingFieldKeys(
  sectionList: EditableConfigSection[],
  savedSnapshot: string | null | undefined,
): Set<SystemConfigPendingFieldKey> {
  return getSystemConfigPendingSummary(sectionList, savedSnapshot).keys
}

/** 各分区未保存字段数量 */
export function getSystemConfigSectionPendingMap(
  sectionList: EditableConfigSection[],
  savedSnapshot: string | null | undefined,
): Record<string, number> {
  return getSystemConfigPendingSummary(sectionList, savedSnapshot).sectionMap
}

const PRICING_TIER_ONLY_KEYS = new Set(['tier1Kwh', 'tier1Price', 'tier2Price', 'tier3Price'])
const PRICING_FIXED_ONLY_KEYS = new Set(['fixedPrice', 'regionLabel'])
const PRICING_TOU_ONLY_KEYS = new Set([
  'peakStart1',
  'peakEnd1',
  'peakStart2',
  'peakEnd2',
  'valleyStart',
  'valleyEnd',
  'peakPrice',
  'valleyPrice',
  'flatPrice',
])

/** pricing 分区按 pricingMode / timeOfUseEnabled 隐藏无关字段 */
export function filterPricingSectionFields<T extends { key: string; value?: unknown }>(
  fields: T[],
  sectionKey?: string,
): T[] {
  if (sectionKey !== 'pricing') return fields
  const modeField = fields.find((field) => field.key === 'pricingMode')
  const mode = String(modeField?.value ?? 'tiered')
  const touField = fields.find((field) => field.key === 'timeOfUseEnabled')
  const touOn = touField?.value !== false && touField?.value !== 'false'
  return fields.filter((field) => {
    if (PRICING_FIXED_ONLY_KEYS.has(field.key)) return mode === 'fixed'
    if (PRICING_TIER_ONLY_KEYS.has(field.key)) return mode === 'tiered'
    if (PRICING_TOU_ONLY_KEYS.has(field.key)) return touOn
    return true
  })
}

/** 待保存字段总数（用于「保存全部」按钮角标） */
export function countSystemConfigPendingChanges(
  sectionList: EditableConfigSection[],
  savedSnapshot: string | null | undefined,
) {
  return getSystemConfigPendingSummary(sectionList, savedSnapshot).keys.size
}

/** 将已保存快照写回编辑态（取消修改） */
export function applyEditableSnapshotToSections(
  sectionList: EditableConfigSection[],
  savedSnapshot: string | null | undefined,
): boolean {
  const prev = parseSavedSnapshot(savedSnapshot)
  if (!prev) return false
  for (const section of sectionList) {
    const snapSection = prev[section.key]
    if (!snapSection) continue
    for (const field of section.fields) {
      if (!(field.key in snapSection)) continue
      const value = snapSection[field.key]
      field.value = fieldDisplayValue(field.type, value)
      if (field.type === 'password') {
        field.isMasked = value === CONFIG_MASK || value === '********'
      }
    }
  }
  return true
}
