/** 自定义材质主题的共享内存列表与入口选项同步（编辑器风格选择器 / 导出面板共享）。 */

import { syncStudioSelect } from '../editor-ui/widgets'
import {
  listMaterialThemes,
  normalizeMaterialThemeDocument,
  normalizeMaterialThemeId,
  type MaterialThemeDocument,
} from './material-theme-source'

const themeCache = new Map<string, MaterialThemeDocument>()
let refreshGeneration = 0

function compareThemes(left: MaterialThemeDocument, right: MaterialThemeDocument): number {
  const compared = left.name.localeCompare(right.name, 'zh-CN')
  return compared || left.id.localeCompare(right.id)
}

/** 返回按名称排序的主题列表副本。 */
export function cachedMaterialThemes(): MaterialThemeDocument[] {
  return [...themeCache.values()].sort(compareThemes)
}

export function getCachedMaterialTheme(themeId: unknown): MaterialThemeDocument | null {
  const id = normalizeMaterialThemeId(themeId)
  return id ? (themeCache.get(id) ?? null) : null
}

/** 替换整个主题缓存；调用方应随后同步选择器与选项组。 */
export function replaceCachedMaterialThemes(items: unknown): MaterialThemeDocument[] {
  themeCache.clear()
  for (const raw of Array.isArray(items) ? items : []) {
    const theme = normalizeMaterialThemeDocument(raw)
    if (theme) themeCache.set(theme.id, theme)
  }
  syncMaterialThemeOptionGroups()
  return cachedMaterialThemes()
}

/** 写入一份主题（保存 / 上传 / 拉取后）。 */
export function cacheMaterialTheme(raw: unknown): MaterialThemeDocument | null {
  const theme = normalizeMaterialThemeDocument(raw)
  if (!theme) return null
  themeCache.set(theme.id, theme)
  syncMaterialThemeOptionGroups()
  return theme
}

export function removeCachedMaterialTheme(themeId: unknown): boolean {
  const id = normalizeMaterialThemeId(themeId)
  if (!id || !themeCache.has(id)) return false
  themeCache.delete(id)
  syncMaterialThemeOptionGroups()
  return true
}

let inFlightRefresh: Promise<MaterialThemeDocument[]> | null = null

/** 拉取主题库并刷新共享缓存与选项组；并发调用复用同一次请求（跨标签页监听可能连续触发）。 */
export async function refreshMaterialThemeLibrary(signal?: AbortSignal): Promise<MaterialThemeDocument[]> {
  if (inFlightRefresh && !signal) return inFlightRefresh
  const generation = ++refreshGeneration
  const request = listMaterialThemes({ signal }).then((items) => {
    if (generation === refreshGeneration) replaceCachedMaterialThemes(items)
    return cachedMaterialThemes()
  })
  if (!signal) {
    inFlightRefresh = request
    void request.finally(() => {
      if (inFlightRefresh === request) inFlightRefresh = null
    })
  }
  return request
}

/** 把缓存里的主题灌进两个入口的 optgroup（`#drawing-material-theme-options` / `#export-material-theme-options`）。 */
export function syncMaterialThemeOptionGroups(): void {
  const themes = cachedMaterialThemes()
  for (const [selectId, groupId] of [
    ['editor-scene-style', 'drawing-material-theme-options'],
    ['export-scene-style-select', 'export-material-theme-options'],
  ] as const) {
    const select = globalThis.document?.getElementById(selectId) as HTMLSelectElement | null
    if (!select) continue
    let group = globalThis.document.getElementById(groupId) as HTMLOptGroupElement | null
    if (!group) {
      group = globalThis.document.createElement('optgroup')
      group.id = groupId
      group.label = '我的自定义主题'
      select.append(group)
    }
    group.replaceChildren(
      ...themes.map((theme) => {
        const option = globalThis.document.createElement('option')
        option.value = theme.id
        option.textContent = theme.name
        return option
      }),
    )
    group.hidden = themes.length === 0
    syncStudioSelect(select)
  }
}
