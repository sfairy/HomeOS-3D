/** 材质主题的读写、材质库接口与变更广播（对齐上游 `material-theme-source.js` 与 `theme-studio.js` 的请求口径）。 */

import { MATERIAL_THEME_SLOTS } from './material-theme-slots'
import { readLocalStorage, removeLocalStorage, writeLocalStorage } from '@/kernel/core/local-storage'
import { withRequestTimeout } from '@/studio/shared/util/request-timeout'

/** 主题 id：`mtheme:<32 位小写 hex>`。 */
const THEME_ID_PATTERN = /^mtheme:[0-9a-f]{32}$/

export const MATERIAL_THEMES_CHANGED_KEY = 'ha-bridge:material-themes:change'
const DRAWING_MATERIAL_THEME_KEY = 'ha-bridge:studio:material-theme'

/** 主题名称长度上限（与后端 / 工作台保存校验同口径）。 */
export const MATERIAL_THEME_NAME_LIMIT = 40
/** 单张上传图片上限。 */
export const MATERIAL_UPLOAD_MAX_BYTES = 8 * 1024 * 1024
/** 源图像素上限（解码前先看尺寸）。 */
export const MATERIAL_UPLOAD_MAX_PIXELS = 16_000_000
/** 目标尺寸档：地面类槽用 1024，其余 512。 */
export const MATERIAL_TARGET_SIZES = Object.freeze({ standard: 512, floor: 1024 } as const)
export type MaterialTarget = keyof typeof MATERIAL_TARGET_SIZES

const MATERIAL_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const MATERIAL_IMAGE_EXTENSION = /\.(?:jpe?g|png|webp)$/i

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

/** 材质库条目（内置材质或用户上传）。 */
export interface MaterialLibraryItem {
  id: string
  name: string
  category?: string
  builtin: boolean
  url?: string
  thumbUrl?: string
  target?: string
  width?: number
  height?: number
  recommendedSlots?: string[]
  sha256?: string
}

export interface MaterialLibrary {
  builtin: MaterialLibraryItem[]
  uploaded: MaterialLibraryItem[]
  limits?: { maxUploadBytes?: number }
}

export function normalizeMaterialThemeId(value: unknown): string | null {
  return typeof value === 'string' && THEME_ID_PATTERN.test(value) ? value : null
}

/** 主题身份 = `[id, revision, updatedAt?, JSON([baseStyle, slots])]`；用于判定是否同一版（缓存键、是否变脏）。 */
export function materialThemeIdentity(theme: unknown): unknown[] | null {
  const record = theme as Partial<MaterialThemeDocument> | null
  if (!normalizeMaterialThemeId(record?.id) || !Number.isSafeInteger(record?.revision)) return null
  const identity: unknown[] = [record!.id, record!.revision]
  if (record?.updatedAt) identity.push(record.updatedAt)
  if (record?.slots) identity.push(JSON.stringify([record.baseStyle, record.slots]))
  return identity
}

export function readDrawingMaterialThemeId(): string | null {
  return normalizeMaterialThemeId(readLocalStorage(DRAWING_MATERIAL_THEME_KEY))
}

export function writeDrawingMaterialThemeId(themeId: string | null): void {
  if (themeId) writeLocalStorage(DRAWING_MATERIAL_THEME_KEY, themeId)
  else removeLocalStorage(DRAWING_MATERIAL_THEME_KEY)
}

export function notifyMaterialThemesChanged(): void {
  writeLocalStorage(MATERIAL_THEMES_CHANGED_KEY, `${Date.now()}/${Math.random()}`)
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

/** 选择 / 清除贴图时同步颜色：写入贴图会清掉旧的颜色覆盖（贴图接管颜色）；清除贴图保留当前颜色作为纯色。 */
export function materialThemeSlotWithTexture(
  value: MaterialThemeSlotValue,
  textureId: string | null,
): MaterialThemeSlotValue {
  if ((value.textureId ?? null) === textureId) return value
  const next: MaterialThemeSlotValue = { ...value, textureId: textureId || undefined }
  if (textureId) delete next.color
  if (!next.textureId) delete next.textureId
  return next
}

/** 错误对象 / 字符串 → 可展示文案。 */
export function materialErrorMessage(error: unknown, fallback = '材质请求失败，请重试。'): string {
  if (typeof error === 'string') return error || fallback
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message?: unknown }).message || '')
    return message || fallback
  }
  return fallback
}

/** 材质库请求失败时拼出对用户可读的原因（冲突 / 被引用时带上名称列表）。 */
export function materialLibraryFailureMessage(detail: unknown, fallback: string): string {
  const payload = detail as {
    code?: string
    message?: string
    projects?: unknown
    themes?: unknown
  } | null
  if (payload?.code === 'MATERIAL_THEME_REVISION_CONFLICT') {
    return '此主题已在其他窗口更新。可先复制当前草稿，或重新打开该主题获取最新版本。'
  }
  const named = Array.isArray(payload?.projects) ? payload.projects : payload?.themes
  const names = Array.isArray(named)
    ? named.filter((item): item is string => typeof item === 'string' && !!item.trim())
    : []
  const message = (typeof detail === 'string' ? detail : payload?.message) || fallback
  return names.length ? message + ' ' + names.map((name) => `「${name}」`).join('、') : message
}

/** 材质库错误（带服务端业务码，删除冲突处理按 `code` 分支）。 */
export class MaterialLibraryRequestError extends Error {
  readonly code?: string
  readonly detail?: unknown
  constructor(message: string, code?: string, detail?: unknown) {
    super(message)
    this.name = 'MaterialLibraryRequestError'
    this.code = code
    this.detail = detail
  }
}

interface MaterialLibraryRequestOptions {
  method?: string
  json?: unknown
  body?: BodyInit | null
  headers?: Record<string, string>
  errorMessage?: string
  signal?: AbortSignal
}

/** 统一的 `/api/v1` JSON 请求：20 秒超时、HTTP 错误提取 detail 文案、204 返回 `null`。 */
export async function requestMaterialLibrary<T = any>(
  path: string,
  {
    signal,
    method = 'GET',
    json,
    errorMessage = '材质请求失败，请重试。',
    ...rest
  }: MaterialLibraryRequestOptions = {},
): Promise<T> {
  return withRequestTimeout(
    20_000,
    async (requestSignal) => {
      const response = await fetch('/api/v1' + path, {
        credentials: 'same-origin',
        ...(json !== undefined ? { headers: { 'Content-Type': 'application/json' } } : {}),
        ...rest,
        ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
        method,
        signal: requestSignal,
      })
      if (response.status === 204) return null as T
      const payload = await response.json().catch(() => null)
      if (response.ok && payload) return payload as T
      const detail = payload?.detail
      const message = materialLibraryFailureMessage(detail, errorMessage)
      throw new MaterialLibraryRequestError(message, detail?.code, detail)
    },
    signal,
  )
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

/** 列出主题（工作台与导图下拉共用）。兼容 `items`（上游）与 `themes`（旧接口）两种字段。 */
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
  const items = Array.isArray(payload?.items) ? payload.items : Array.isArray(payload?.themes) ? payload.themes : []
  return items
    .map(normalizeMaterialThemeDocument)
    .filter((theme: MaterialThemeDocument | null): theme is MaterialThemeDocument => !!theme)
}

/** 工作台 / 删除确认页加载主题库：`items` + `restoreGeneration`。 */
export async function fetchMaterialThemeLibraryForDeletion({
  signal,
}: {
  signal?: AbortSignal
} = {}): Promise<{ items: MaterialThemeDocument[]; restoreGeneration: string }> {
  const payload = await requestMaterialLibrary('/material-themes?forDeletion=true', {
    signal,
    errorMessage: '主题库无法载入，请重试。',
  })
  const rawItems = Array.isArray(payload?.items) ? payload.items : Array.isArray(payload?.themes) ? payload.themes : []
  const items = rawItems
    .map(normalizeMaterialThemeDocument)
    .filter((theme: MaterialThemeDocument | null): theme is MaterialThemeDocument => !!theme)
  return {
    items,
    restoreGeneration: typeof payload?.restoreGeneration === 'string' ? payload.restoreGeneration : '',
  }
}

/** 新建 / 更新主题（更新时带 `expectedRevision`，与服务端 CAS 对齐）。 */
export async function saveMaterialTheme(
  theme: {
    id?: string
    revision?: number
    name: string
    baseStyle: string
    slots: Record<string, MaterialThemeSlotValue>
  },
  existingRevision: number | undefined,
  signal?: AbortSignal,
): Promise<MaterialThemeDocument> {
  const path = theme.id ? `/material-themes/${encodeURIComponent(theme.id.slice(7))}` : '/material-themes'
  const payload = await requestMaterialLibrary(path, {
    method: theme.id ? 'PUT' : 'POST',
    signal,
    errorMessage: '主题无法保存，请重试。',
    json: {
      name: theme.name,
      baseStyle: theme.baseStyle,
      slots: theme.slots,
      ...(theme.id ? { expectedRevision: existingRevision ?? theme.revision ?? 0 } : {}),
    },
  })
  const saved = normalizeMaterialThemeDocument(payload)
  if (!saved) throw new MaterialLibraryRequestError('主题无法保存，请重试。')
  return saved
}

/** 删除主题（携带 `expectedRevision` 与 `restoreGeneration`；缺少确认信息服务端会 428）。 */
export async function deleteMaterialTheme(
  themeId: string,
  {
    expectedRevision,
    restoreGeneration,
    signal,
  }: { expectedRevision: number; restoreGeneration: string; signal?: AbortSignal },
): Promise<void> {
  const query = new URLSearchParams({ expectedRevision: String(expectedRevision) })
  if (restoreGeneration) query.set('restoreGeneration', restoreGeneration)
  await requestMaterialLibrary(`/material-themes/${encodeURIComponent(themeId.slice(7))}?${query}`, {
    method: 'DELETE',
    signal,
    errorMessage: '删除失败，请重试。',
  })
}

function normalizeMaterialItem(raw: any, fallbackBuiltin: boolean): MaterialLibraryItem | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null
  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name ? raw.name : raw.id,
    category: typeof raw.category === 'string' ? raw.category : undefined,
    builtin: typeof raw.builtin === 'boolean' ? raw.builtin : fallbackBuiltin,
    url: typeof raw.url === 'string' ? raw.url : undefined,
    thumbUrl: typeof raw.thumbUrl === 'string' ? raw.thumbUrl : undefined,
    target: typeof raw.target === 'string' ? raw.target : undefined,
    width: typeof raw.width === 'number' ? raw.width : undefined,
    height: typeof raw.height === 'number' ? raw.height : undefined,
    recommendedSlots: Array.isArray(raw.recommendedSlots)
      ? raw.recommendedSlots.filter((slot: unknown): slot is string => typeof slot === 'string')
      : undefined,
    sha256: typeof raw.sha256 === 'string' ? raw.sha256 : undefined,
  }
}

/** 拉取材质库（内置 + 用户上传）。 */
export async function fetchMaterialLibrary(signal?: AbortSignal): Promise<MaterialLibrary> {
  const payload = await requestMaterialLibrary('/materials', {
    signal,
    errorMessage: '材质列表无法载入，请重试。',
  })
  const builtin = (Array.isArray(payload?.builtin) ? payload.builtin : [])
    .map((item: unknown) => normalizeMaterialItem(item, true))
    .filter((item: MaterialLibraryItem | null): item is MaterialLibraryItem => !!item)
  const uploaded = (Array.isArray(payload?.uploaded) ? payload.uploaded : [])
    .map((item: unknown) => normalizeMaterialItem(item, false))
    .filter((item: MaterialLibraryItem | null): item is MaterialLibraryItem => !!item)
  return {
    builtin,
    uploaded,
    limits: payload?.limits && typeof payload.limits === 'object' ? payload.limits : undefined,
  }
}

/**
 * 上传前压缩：校验类型 / 大小 / 像素；最长边超过目标（地面 1024 / 常规 512）时中心裁成正方形并压成 WebP。
 * 小图直接传原文件（服务端仍会裁切成正方形与目标档）。
 */
export async function prepareMaterialUploadFile(
  file: File,
  target: MaterialTarget,
  signal?: AbortSignal,
): Promise<Blob> {
  if (!(MATERIAL_IMAGE_TYPES.has(file.type) || (!file.type && MATERIAL_IMAGE_EXTENSION.test(file.name)))) {
    throw new Error('请选择 JPG、PNG 或 WebP 图片。')
  }
  if (file.size > MATERIAL_UPLOAD_MAX_BYTES) {
    throw new Error('单张图片不得超过 8 MB。')
  }
  const objectUrl = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = objectUrl
    try {
      await image.decode()
    } catch {
      return file
    }
    if (signal?.aborted) throw signal.reason
    const width = image.naturalWidth
    const height = image.naturalHeight
    if (width * height > MATERIAL_UPLOAD_MAX_PIXELS) {
      throw new Error('图片总像素不得超过 1600 万。')
    }
    const limit = MATERIAL_TARGET_SIZES[target]
    if (Math.max(width, height) <= limit) return file
    const side = Math.min(width, height)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = limit
    try {
      const context = canvas.getContext('2d', { alpha: false })
      if (!context) return file
      context.fillStyle = '#fff'
      context.fillRect(0, 0, limit, limit)
      context.drawImage(image, (width - side) / 2, (height - side) / 2, side, side, 0, 0, limit, limit)
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.88))
      return blob?.type === 'image/webp' && blob.size < file.size ? blob : file
    } catch {
      return file
    } finally {
      canvas.width = canvas.height = 1
    }
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

/** 上传已压缩的八位字节流（工作台先调 `prepareMaterialUploadFile` 再调这里，避免压两次）；文件名放 `X-File-Name`（URI 编码）。 */
export async function uploadPreparedMaterial(
  body: Blob,
  fileName: string,
  target: MaterialTarget,
  signal?: AbortSignal,
): Promise<MaterialLibraryItem> {
  const payload = await requestMaterialLibrary(`/materials/user?target=${target}`, {
    method: 'POST',
    body,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(fileName),
    },
    signal,
    errorMessage: '上传失败，请重试。',
  })
  const item = normalizeMaterialItem(payload, false)
  if (!item) throw new MaterialLibraryRequestError('上传失败，请重试。')
  return item
}

/** 上传用户材质：先压缩，再以八位字节流发送。 */
export async function uploadMaterialImage(
  file: File,
  target: MaterialTarget,
  signal?: AbortSignal,
): Promise<MaterialLibraryItem> {
  const body = await prepareMaterialUploadFile(file, target, signal)
  return uploadPreparedMaterial(body, file.name, target, signal)
}

/** 删除用户上传的材质（仍被主题引用时服务端返回 409 `MATERIAL_IN_USE`）。 */
export async function deleteUploadedMaterial(materialId: string, signal?: AbortSignal): Promise<void> {
  await requestMaterialLibrary(`/materials/user/${encodeURIComponent(materialId.slice(4))}`, {
    method: 'DELETE',
    signal,
    errorMessage: '删除失败，请重试。',
  })
}
