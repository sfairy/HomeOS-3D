export function popupLayoutColumns(options: any) {
  const columns = Number(options?.columns)
  return columns >= 2 && columns <= 4 ? columns : 3
}
function popupModuleColumnSpan(moduleSpec: any) {
  const moduleType = typeof moduleSpec == 'string' ? moduleSpec : moduleSpec?.type,
    moduleDeviceType = typeof moduleSpec == 'object' ? moduleSpec?.deviceType || moduleSpec?.properties?.deviceType : ''
  return moduleType === 'electric-bed' ||
    moduleDeviceType === 'electric-bed' ||
    ['climate', 'air-purifier', 'water-heater', 'media-player', 'camera', 'line-chart'].includes(moduleType)
    ? 2
    : 1
}
function popupModuleRowSpan(_rowModuleSpec: any) {
  return 1
}
function placeModules(modules: any, columnLimit: any) {
  const placements: any[] = [],
    occupied: any = []
  for (const module of modules || []) {
    const columnSpan = popupModuleColumnSpan(module),
      rowSpan = popupModuleRowSpan(module)
    if (columnSpan > columnLimit) return null
    let placement: any = null
    const maxRows = Math.max(4, (modules?.length || 0) * 2 + 1)
    for (let row = 0; row < maxRows && !placement; row += 1)
      for (let column = 0; column <= columnLimit - columnSpan; column += 1)
        if (
          Array.from(
            {
              length: rowSpan,
            },
            (_unusedRowIndex, rowOffset) =>
              Array.from(
                {
                  length: columnSpan,
                },
                (_unusedColumnIndex, columnOffset) => !occupied[row + rowOffset]?.[column + columnOffset],
              ).every(Boolean),
          ).every(Boolean)
        ) {
          placement = {
            x: column,
            y: row,
            width: columnSpan,
            height: rowSpan,
          }
          for (let rowIndex = 0; rowIndex < rowSpan; rowIndex += 1) {
            occupied[row + rowIndex] || (occupied[row + rowIndex] = [])
            for (let columnIndex = 0; columnIndex < columnSpan; columnIndex += 1)
              occupied[row + rowIndex][column + columnIndex] = true
          }
          break
        }
    if (!placement) return null
    placements.push(placement)
  }
  return placements
}
export function packPopupModules(moduleList: any, columnTotal: any) {
  const columnCount = popupLayoutColumns(columnTotal),
    packedPlacements = placeModules(moduleList, columnCount) || [],
    rowCount = Math.max(
      1,
      packedPlacements.reduce(
        (maxRow, packedPlacement) => Math.max(maxRow, packedPlacement.y + packedPlacement.height),
        0,
      ),
    )
  return {
    rows: Math.min(rowCount, 3),
    columns: columnCount,
    placements: packedPlacements,
    fits: rowCount <= 3,
  }
}
export function popupLayoutMetrics(moduleSpecs: any, layoutOptions: any) {
  const layout = packPopupModules(moduleSpecs, layoutOptions),
    gridWidth = 56 + layout.columns * 420 + (layout.columns - 1) * 14,
    gridHeight = 56 + layout.rows * 470 + (layout.rows - 1) * 14
  return {
    ...layout,
    gridWidth: gridWidth,
    gridHeight: gridHeight,
    popupWidth: gridWidth,
    popupHeight: 88 + gridHeight,
  }
}

/** 组合弹窗分页（1.0.1 `popup-layout.js` + `editor-popup-pages.js` 等价实现）。 */

export interface PopupPageRecord {
  id: string
  name: string
}

export interface PopupPageWithModules<Module = any> extends PopupPageRecord {
  modules: Module[]
}

export interface PopupWithPages<Module = any> {
  id?: string
  layout?: any
  pages?: PopupPageRecord[]
  modules?: Module[]
  [key: string]: any
}

export const NEW_POPUP_PAGE = '@new'

function popupPageId(): string {
  return `popup-page-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`
}

function popupModuleId(): string {
  return `popup-module-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`
}

function nextPopupPageName(pages: readonly PopupPageRecord[]): string {
  const names = new Set(pages.map((page) => page.name))
  let index = pages.length + 1
  while (names.has(`第 ${index} 页`)) index += 1
  return `第 ${index} 页`
}

function copiedPopupPageName(sourceName: string, pages: readonly PopupPageRecord[], limit = 32): string {
  const names = new Set(pages.map((page) => page.name))
  let index = 1
  let candidate = `${sourceName} 副本`
  if ([...candidate].length > limit) candidate = `${[...sourceName].slice(0, Math.max(1, limit - 3)).join('')} 副本`
  while (names.has(candidate)) {
    index += 1
    const suffix = ` 副本 ${index}`
    const base = [...sourceName].slice(0, Math.max(1, limit - [...suffix].length)).join('')
    candidate = `${base}${suffix}`
  }
  return candidate
}

/** 把没有 `pages` 的旧弹窗按行数限制拆分为多页（上游 `$`）。 */
function normalizePopupPages<Module extends Record<string, any>>(
  popup: PopupWithPages<Module>,
): PopupWithPages<Module> & { pages: PopupPageRecord[]; modules: Module[] } {
  if (popup.pages?.length) {
    return popup as PopupWithPages<Module> & { pages: PopupPageRecord[]; modules: Module[] }
  }
  const [firstPage] = popupPages(popup)
  const layout = { ...(popup.layout || {}), columns: popupLayoutColumns(popup.layout) }
  const pages: PopupPageRecord[] = [{ id: firstPage.id, name: firstPage.name }]
  let bucket: Module[] = []
  const modules = firstPage.modules.map((module) => {
    if (!packPopupModules([...bucket, module], layout).fits) {
      pages.push({ id: popupPageId(), name: `续页 ${pages.length}` })
      bucket = []
    }
    bucket.push(module)
    return { ...module, pageId: pages[pages.length - 1].id }
  })
  return { ...popup, layout, pages, modules }
}

/** 按 `pages` 归属拆分模块；旧数据回退为第 1 页。 */
export function popupPages<Module extends { pageId?: string } = any>(
  popup: PopupWithPages<Module>,
): PopupPageWithModules<Module>[] {
  if (!popup?.pages?.length) {
    return [{ id: 'default', name: '第 1 页', modules: popup?.modules || [] }]
  }
  const pages: PopupPageWithModules<Module>[] = popup.pages.map(({ id, name }) => ({ id, name, modules: [] }))
  const byId = new Map(pages.map((page) => [page.id, page]))
  for (const module of popup.modules || []) {
    ;(byId.get(module.pageId || '') || pages[0]).modules.push(module)
  }
  return pages
}

export function overflowingPopupPage(popup: PopupWithPages, layout = popup.layout) {
  return popupPages(popup).find((page) => !packPopupModules(page.modules, layout).fits)
}

export interface ChangePopupPageOptions {
  action: 'add' | 'copy' | 'remove' | 'edit'
  id?: string
  name?: string
  position?: number
}

/** 分页增 / 复制 / 删除 / 改名与排序，返回新的弹窗对象与当前选中分页。 */
export function changePopupPage<Module extends Record<string, any>>(
  popup: PopupWithPages<Module>,
  { action, id, name, position }: ChangePopupPageOptions,
): { popup: PopupWithPages<Module> & { pages: PopupPageRecord[]; modules: Module[] }; selected: string } {
  const normalized = normalizePopupPages(popup)
  const pages = [...normalized.pages]
  const currentIndex = pages.findIndex((page) => page.id === id)
  if (currentIndex < 0 && action !== 'add') {
    throw new Error('当前分页已不存在，请重新选择。')
  }
  let modules = normalized.modules
  let selected = id || ''
  if (action === 'add' || action === 'copy') {
    selected = popupPageId()
    const isCopy = action === 'copy'
    const pageName = isCopy
      ? copiedPopupPageName(pages[currentIndex].name, pages, 32)
      : name || nextPopupPageName(pages)
    pages.splice(isCopy ? currentIndex + 1 : pages.length, 0, { id: selected, name: pageName })
    if (isCopy) {
      modules = [
        ...modules,
        ...modules
          .filter((module) => module.pageId === id)
          .map((module) => ({ ...structuredClone(module), pageId: selected, id: popupModuleId() })),
      ]
    }
  } else if (action === 'remove') {
    if (pages.length === 1) throw new Error('组合弹窗需要保留至少一页。')
    pages.splice(currentIndex, 1)
    modules = modules.filter((module) => module.pageId !== id)
    selected = pages[Math.min(currentIndex, pages.length - 1)].id
  } else if (action === 'edit') {
    const targetPosition = position ?? currentIndex
    if (targetPosition === currentIndex && pages[currentIndex].name === name) {
      return { popup: normalized, selected }
    }
    const [movedPage] = pages.splice(currentIndex, 1)
    pages.splice(Math.max(0, Math.min(pages.length, targetPosition)), 0, { ...movedPage, name: name ?? movedPage.name })
  } else {
    throw new Error('无法识别分页操作。')
  }
  return { popup: { ...normalized, pages, modules }, selected }
}

/**
 * 添加或编辑模块；`targetPageId === NEW_POPUP_PAGE` 时把模块移入新建分页。
 * `isCopy=true` 时复制 `targetId` 对应模块，`module` 为覆盖字段。
 */
export function addOrEditPopupModule<Module extends Record<string, any>>(
  popup: PopupWithPages<Module>,
  targetId: string | null | undefined,
  module: Partial<Module> & Record<string, any>,
  targetPageId?: string,
  isCopy = false,
): { popup: PopupWithPages<Module>; selected: string } | null | undefined {
  const existing = (popup.modules || []).find((candidate) => candidate.id === targetId)
  if (targetId && !existing) return
  const { deviceType, ...rest } = module
  const nextModule: Record<string, any> = isCopy && existing ? structuredClone(existing) : { ...existing, ...rest }
  if ((!existing || isCopy) && !nextModule.id) nextModule.id = popupModuleId()
  if (isCopy && existing) nextModule.id = popupModuleId()
  if (!isCopy) {
    if (!module.title) delete nextModule.title
    if (module.type === 'climate') {
      nextModule.properties = { ...(existing?.properties || {}), deviceType }
      delete nextModule.deviceType
    } else if (existing && existing.type !== nextModule.type && typeof existing.deviceType !== 'undefined') {
      delete nextModule.deviceType
      if (existing.properties?.deviceType) {
        const { deviceType: _removed, ...remaining } = existing.properties
        if (Object.keys(remaining).length) nextModule.properties = remaining
        else delete nextModule.properties
      }
    }
  }
  let workingPopup: PopupWithPages<Module> = popup
  let selected = targetPageId || ''
  if (targetPageId === NEW_POPUP_PAGE) {
    const withoutModule = {
      ...popup,
      modules: (popup.modules || []).filter((candidate) => candidate.id !== nextModule.id),
    }
    const added = changePopupPage(withoutModule as any, { action: 'add' })
    workingPopup = added.popup as any
    selected = added.selected
  }
  const pages = popupPages(workingPopup as any)
  const targetPage = pages.find((page) => page.id === selected)
  if (!targetPage) throw new Error('目标分页已不存在，请重新选择。')
  const pageModules = workingPopup.pages?.length
    ? ({ ...nextModule, pageId: selected } as unknown as Module)
    : (nextModule as Module)
  const existsInTarget = targetPage.modules.some((candidate) => candidate.id === pageModules.id)
  const nextTargetModules = existsInTarget
    ? targetPage.modules.map((candidate) => (candidate.id === pageModules.id ? pageModules : candidate))
    : [...targetPage.modules, pageModules]
  if (!packPopupModules(nextTargetModules, workingPopup.layout).fits) return null
  const nextModules = existsInTarget
    ? (workingPopup.modules || []).map((candidate) => (candidate.id === pageModules.id ? pageModules : candidate))
    : [...(workingPopup.modules || []).filter((candidate) => candidate.id !== pageModules.id), pageModules]
  return { popup: { ...workingPopup, modules: nextModules }, selected }
}
