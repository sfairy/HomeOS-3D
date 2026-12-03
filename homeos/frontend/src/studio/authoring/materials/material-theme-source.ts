/**
 * 材质主题的读写与变更广播（上游 `material-theme-source.js`）。
 *
 * 主题是**独立持久化**的（`/api/v1/material-themes`），不随仪表盘草稿保存：
 * - 同一份主题可以被多个仪表盘复用；
 * - 主题的修订号单独参与项目 revision（后端 `materialThemeRevision`），
 *   所以「改了主题、墙板自动刷新」不需要重新保存每个仪表盘。
 *
 * 本地只存两样东西：
 * - `ha-bridge:studio:material-theme`：编辑器**当前选中**的主题 id（设备偏好，
 *   与 `preview-style` 同口径）；
 * - `ha-bridge:material-themes:change`：时间戳戳记，用来跨标签页通知「主题库变了」。
 */

import { MATERIAL_THEME_SLOTS } from './material-theme-slots'

/** 主题 id：`mtheme:<32 位小写 hex>`。 */
const THEME_ID_PATTERN = /^mtheme:[0-9a-f]{32}$/

export const MATERIAL_THEMES_CHANGED_KEY = 'ha-bridge:material-themes:change'
export const DRAWING_MATERIAL_THEME_KEY = 'ha-bridge:studio:material-theme'

export interface MaterialThemeSlotValue {
  color?: string
  textureId?: string
  scaleMeters?: number
  rotation?: number
  roughness?: number
  metalness?: number
  tone?: number
  mirror?: boolean
}

export interface MaterialThemeDocument {
  schemaVersion?: number
  id: string
  revision: number
  updatedAt?: string
  name: string
  baseStyle: string
  slots: Record<string, MaterialThemeSlotValue>
}

export interface MaterialThemeIdentity {
  id: string
  revision: number
}

export function normalizeMaterialThemeId(value: unknown): string | null {
  return typeof value === 'string' && THEME_ID_PATTERN.test(value) ? value : null
}

/** 主题身份 = `[id, revision, updatedAt?]`；用于缓存键与「是否同一版」。 */
export function materialThemeIdentity(theme: unknown): [string, number, string?] | null {
  const record = theme as Partial<MaterialThemeDocument> | null
  const id = normalizeMaterialThemeId(record?.id)
  if (!id || !Number.isSafeInteger(record?.revision)) return null
  const updatedAt = typeof record?.updatedAt === 'string' ? record.updatedAt : undefined
  return updatedAt ? [id, record!.revision as number, updatedAt] : [id, record!.revision as number]
}

export function readDrawingMaterialThemeId(): string | null {
  try {
    return normalizeMaterialThemeId(localStorage.getItem(DRAWING_MATERIAL_THEME_KEY))
  } catch {
    return null
  }
}

export function writeDrawingMaterialThemeId(themeId: string | null): void {
  try {
    if (themeId) localStorage.setItem(DRAWING_MATERIAL_THEME_KEY, themeId)
    else localStorage.removeItem(DRAWING_MATERIAL_THEME_KEY)
  } catch {
    /* 隐私模式下 localStorage 不可写：主题仍生效，只是不记忆 */
  }
}

export function notifyMaterialThemesChanged(): void {
  try {
    localStorage.setItem(MATERIAL_THEMES_CHANGED_KEY, `${Date.now()}/${Math.random()}`)
  } catch {
    /* 同上 */
  }
  globalThis.dispatchEvent?.(new Event('hb-material-themes-changed'))
}

/** 归一化一份主题文档（服务端已校验，前端只兜「缺字段」与未知槽位）。 */
export function normalizeMaterialThemeDocument(raw: unknown): MaterialThemeDocument | null {
  const record = raw as Partial<MaterialThemeDocument> | null
  const id = normalizeMaterialThemeId(record?.id)
  if (!id || !Number.isSafeInteger(record?.revision)) return null
  const known = new Set(Object.keys(MATERIAL_THEME_SLOTS))
  const slots: Record<string, MaterialThemeSlotValue> = {}
  for (const [slotId, value] of Object.entries(record?.slots || {})) {
    if (!known.has(slotId) || !value || typeof value !== 'object') continue
    slots[slotId] = value as MaterialThemeSlotValue
  }
  return {
    schemaVersion: 1,
    id,
    revision: record!.revision as number,
    updatedAt: typeof record?.updatedAt === 'string' ? record.updatedAt : undefined,
    name: typeof record?.name === 'string' ? record.name : '材质主题',
    baseStyle: typeof record?.baseStyle === 'string' ? record.baseStyle : 'default',
    slots,
  }
}

/** 读取一份主题；403/404 视为「主题已删/无权」，返回 `null` 而不是抛错。 */
export async function fetchMaterialTheme(
  themeId: unknown,
  { signal, fetcher = globalThis.fetch }: { signal?: AbortSignal; fetcher?: typeof fetch } = {},
): Promise<MaterialThemeDocument | null> {
  const id = normalizeMaterialThemeId(themeId)
  if (!id) return null
  const response = await fetcher(`/api/v1/material-themes/${id.slice(7)}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  if (response.status === 403 || response.status === 404) return null
  if (!response.ok) throw new Error('无法载入自定义材质主题。')
  const payload = await response.json().catch(() => null)
  const theme = normalizeMaterialThemeDocument(payload)
  return theme?.id === id ? theme : null
}

/** 列出主题（工作台与导图下拉共用）。 */
export async function listMaterialThemes({
  signal,
  fetcher = globalThis.fetch,
}: {
  signal?: AbortSignal
  fetcher?: typeof fetch
} = {}): Promise<MaterialThemeDocument[]> {
  const response = await fetcher('/api/v1/material-themes', {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  if (!response.ok) throw new Error('无法载入材质主题列表。')
  const payload = await response.json().catch(() => null)
  const items = Array.isArray(payload?.themes) ? payload.themes : []
  return items
    .map(normalizeMaterialThemeDocument)
    .filter((theme: MaterialThemeDocument | null): theme is MaterialThemeDocument => !!theme)
}
