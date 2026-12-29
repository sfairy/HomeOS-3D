/** 组合弹窗编辑器：工具栏、分页导航、网格舞台、模块卡片的拖拽排序。 */
import { createUiIcon } from '@/studio/shared/ui'
import { findCustomPopup, popupModuleDropPosition, popupModuleTypeLabel, reorderedPopupModules } from '../editor'
import {
  NEW_POPUP_PAGE,
  addOrEditPopupModule,
  changePopupPage,
  overflowingPopupPage,
  popupLayoutColumns,
  popupLayoutMetrics,
  popupPages,
} from '../../shared/popup-layout'
import { domElement } from '@/studio/shared/util/dom'

import { createPopupClimateSettings } from './module-settings/climate'
import { createPopupCoverSettings } from './module-settings/cover'
import { createPopupLineChartSettings } from './module-settings/line-chart'
import { currentPopupPage, findPopup, selectPopupPage } from './popup-document'

export interface CustomPopupEditorContext {
  activeProject: any
  currentPage: any
  customPopupEditorElement: any
  deviceNameValue: any
  editorMode: any
  handleOperationError: any
  mutateDocument: any
  openPopupModuleDialog: any
  selectedPopupId: any
  popupPageDialogElement?: any
  loadNavigationIconOptions?: any
}

export interface PopupPageEditor {
  select: (popupId: any, pageId: any) => void
  current: (popup: any, pages?: any[]) => any
  navigation: (popup: any, pages: any[], activePage: any) => HTMLElement
  fit: (root: ParentNode) => void
  open: (popup: any, pages: any[], page: any) => void
}

function nextPopupPageName(pages: any[]) {
  const names = new Set(pages.map((page) => page.name))
  let index = pages.length + 1
  while (names.has(`第 ${index} 页`)) index += 1
  return `第 ${index} 页`
}

/** 分页设置对话框（上游 `editor-popup-pages.js` 的 `createPopupPageEditor`）。 */
export function createPopupPageEditor(
  dialog: any,
  mutatePopup: (popupId: any, updater: (popup: any) => any) => void,
  onPageChange: () => void,
  renderSelect?: (select: HTMLElement) => void,
): PopupPageEditor {
  const form = dialog?.querySelector('form')
  const pageNameInput = form?.elements?.pageName
  const positionSelect = dialog?.querySelector('[name="position"]')
  const heading = dialog?.querySelector('h2')
  const pageSettings = dialog?.querySelector('[data-page-settings]')
  const deleteWarning = dialog?.querySelector('.delete-warning')
  let selectedPage: { popupId: string; id: string } | null = null
  let dialogAction: { popupId: string; id: string | undefined; action: 'edit' | 'add' } | null = null

  const select = (popupId: any, pageId: any) => {
    selectedPage = { popupId: String(popupId), id: String(pageId) }
    selectPopupPage(popupId, pageId)
  }
  const current = (popup: any, pages = popupPages(popup)) =>
    (selectedPage?.popupId === String(popup?.id) && pages.find((page: any) => page.id === selectedPage?.id)) || pages[0]

  const open = (popup: any, pages: any[], page: any) => {
    if (!dialog) return
    dialogAction = { popupId: popup.id, id: page?.id, action: page ? 'edit' : 'add' }
    if (heading) heading.textContent = page ? '分页设置' : '添加页面'
    if (form) form.hidden = false
    if (deleteWarning) deleteWarning.hidden = true
    if (pageSettings) pageSettings.hidden = !page
    pageNameInput.value = page ? page.name : nextPopupPageName(pages)
    const legacyOverflow = !popup.pages && overflowingPopupPage(popup)
    const legacyNote = dialog.querySelector('[data-legacy-layout]')
    if (legacyNote) legacyNote.hidden = !legacyOverflow
    const copyButton = dialog.querySelector('[data-copy]')
    if (copyButton) copyButton.disabled = !!legacyOverflow
    pageNameInput.setCustomValidity('')
    positionSelect.replaceChildren(
      ...pages.map((_page: any, index: number) => new Option(`第 ${index + 1} 页`, String(index))),
    )
    positionSelect.value = String(Math.max(0, pages.indexOf(page)))
    renderSelect?.(positionSelect)
    const removeButton = dialog.querySelector('[data-remove]')
    if (removeButton) removeButton.disabled = pages.length === 1
    const warningName = deleteWarning?.querySelector('b')
    if (warningName) warningName.textContent = page?.name || ''
    const warningDetail = deleteWarning?.querySelector('p')
    if (warningDetail)
      warningDetail.textContent = `本页的 ${page?.modules.length || 0} 个模块也会删除。所有使用此组合弹窗的仪表盘都会同步更改。`
    dialog.showModal()
    pageNameInput.select()
  }

  const commit = (action: 'add' | 'copy' | 'remove' | 'edit') => {
    if (!dialogAction) return
    const { popupId, id } = dialogAction
    const change = { action, id, name: pageNameInput.value.trim(), position: Number(positionSelect.value) }
    dialog?.close()
    mutatePopup(popupId, (popup) => changePopupPage(popup, change))
  }

  if (dialog) {
    pageNameInput?.addEventListener('input', () => pageNameInput.setCustomValidity(''))
    form?.addEventListener('submit', (event: Event) => {
      event.preventDefault()
      if (!pageNameInput.value.trim()) {
        pageNameInput.setCustomValidity('请输入页面名称。')
        pageNameInput.reportValidity()
        return
      }
      dialogAction && commit(dialogAction.action)
    })
    for (const dismissButton of dialog.querySelectorAll('[data-dismiss]'))
      dismissButton.addEventListener('click', () => dialog.close())
    dialog.querySelector('[data-copy]')?.addEventListener('click', () => commit('copy'))
    dialog.querySelector('[data-remove]')?.addEventListener('click', () => {
      if (form) form.hidden = true
      if (deleteWarning) deleteWarning.hidden = false
      if (heading) heading.textContent = '删除页面'
      ;(deleteWarning?.querySelector('[data-cancel]') as HTMLElement | null)?.focus()
    })
    deleteWarning?.querySelector('[data-cancel]')?.addEventListener('click', () => {
      if (form) form.hidden = false
      if (deleteWarning) deleteWarning.hidden = true
      if (heading) heading.textContent = '分页设置'
      ;(form?.querySelector('[data-remove]') as HTMLElement | null)?.focus()
    })
    deleteWarning?.querySelector('[data-confirm]')?.addEventListener('click', () => commit('remove'))
  }

  const navigation = (popup: any, pages: any[], activePage: any) => {
    const nav = document.createElement('nav')
    nav.className = 'popup-page-bar'
    nav.setAttribute('aria-label', '组合弹窗分页')
    const tabs = document.createElement('div')
    tabs.className = 'popup-page-tabs'
    const createPageButton = (label: string, onActivate: () => void) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      button.addEventListener('click', onActivate)
      return button
    }
    for (const page of pages) {
      const tabButton = createPageButton(page.name, () => {
        if (page === activePage) return
        select(popup.id, page.id)
        onPageChange()
        ;(document.querySelector('.popup-page-tabs .active') as HTMLElement | null)?.focus({ preventScroll: true })
      })
      tabButton.dataset.popupPageId = page.id
      tabButton.title = page.name
      tabButton.classList.toggle('active', page === activePage)
      tabButton.setAttribute('aria-pressed', String(page === activePage))
      tabs.append(tabButton)
    }
    const createStepButton = (delta: number, label: string) => {
      const index = pages.indexOf(activePage) + delta
      const stepButton = createPageButton(delta < 0 ? '‹' : '›', () => (tabs.children[index] as HTMLElement)?.click())
      stepButton.className = 'popup-page-step'
      stepButton.setAttribute('aria-label', label)
      ;(stepButton as HTMLButtonElement).disabled = !pages[index]
      stepButton.hidden = true
      return stepButton
    }
    const picker = document.createElement('div')
    picker.className = 'popup-page-picker'
    picker.append(createStepButton(-1, '上一页'), tabs, createStepButton(1, '下一页'))
    nav.append(
      picker,
      createPageButton('＋ 添加页面', () => open(popup, pages, null)),
      createPageButton('分页设置', () => open(popup, pages, activePage)),
    )
    return nav
  }

  const fit = (root: ParentNode) => {
    const tabs = root.querySelector('.popup-page-tabs')
    if (!tabs) return
    const steps = root.querySelectorAll('.popup-page-step')
    for (const step of steps) (step as HTMLElement).hidden = true
    const overflowed = tabs.scrollWidth > tabs.clientWidth + 1
    for (const step of steps) (step as HTMLElement).hidden = !overflowed
    const activeTab = tabs.querySelector('.active') as HTMLElement | null
    if (overflowed && activeTab) tabs.scrollLeft = activeTab.offsetLeft - (tabs.clientWidth - activeTab.offsetWidth) / 2
  }

  return { select, current, navigation, fit, open }
}

function mutatePopup(ctx: CustomPopupEditorContext, popupId: any, updater: (popup: any) => any) {
  ctx.mutateDocument((draftDocument: any) => {
    const popup = findPopup(draftDocument, popupId)
    if (!popup) return
    const result = updater(popup)
    if (!result) return
    Object.assign(popup, result.popup)
    if (result.selected) selectPopupPage(popupId, result.selected)
  })
}

let popupPageEditor: PopupPageEditor | null = null
let popupPageEditorDialog: any = null

function getPopupPageEditor(ctx: CustomPopupEditorContext): PopupPageEditor {
  const dialog = ctx.popupPageDialogElement || document.getElementById('popup-page-dialog')
  if (popupPageEditor && popupPageEditorDialog === dialog) return popupPageEditor
  popupPageEditorDialog = dialog
  popupPageEditor = createPopupPageEditor(
    dialog,
    (popupId, updater) => mutatePopup(ctx, popupId, updater),
    () => renderCustomPopupEditor(ctx),
    ctx.loadNavigationIconOptions,
  )
  return popupPageEditor
}

/** 保存模块到指定分页（或新建分页）。溢出时报告错误并保持对话框打开。 */
export function savePopupModule(
  ctx: CustomPopupEditorContext,
  popupId: any,
  targetId: any,
  modulePayload: any,
  targetPageId: any,
  isCopy = false,
) {
  const popup = findCustomPopup(ctx.activeProject?.document, popupId)
  if (!popup) return false
  let preview: any
  try {
    preview = addOrEditPopupModule(popup, targetId, modulePayload, targetPageId, isCopy)
  } catch (error: any) {
    ctx.handleOperationError(error)
    return false
  }
  if (preview === null) {
    ctx.handleOperationError(new Error('目标页已放不下这个模块。'))
    return false
  }
  mutatePopup(ctx, popupId, (draftPopup) => {
    const result = addOrEditPopupModule(draftPopup, targetId, modulePayload, targetPageId, isCopy)
    if (result === null) throw new Error('目标页已放不下这个模块，请选择其他页面。')
    return result
  })
  return true
}

/** 舞台尺寸随容器自适应：网格按容器宽度/高度等比缩放。 */
export function syncCustomPopupStage(ctx: CustomPopupEditorContext) {
  if (ctx.editorMode !== 'popup') return
  const editedPopup = findCustomPopup(ctx.activeProject?.document, ctx.selectedPopupId)
  const stageWrapElement = ctx.customPopupEditorElement.querySelector('.custom-popup-stage-wrap')
  const viewportElement = ctx.customPopupEditorElement.querySelector('.custom-popup-viewport')
  const stageElement = ctx.customPopupEditorElement.querySelector('.custom-popup-stage')
  const editorToolbarElement = ctx.customPopupEditorElement.querySelector('.custom-popup-editor-toolbar')
  if (!editedPopup || !stageWrapElement || !viewportElement || !stageElement || !editorToolbarElement) return
  const pageEditor = getPopupPageEditor(ctx)
  pageEditor.fit(editorToolbarElement)
  const activePage = pageEditor.current(editedPopup)
  const layoutMetrics = popupLayoutMetrics(activePage.modules || [], editedPopup.layout)
  const gridWidth = layoutMetrics.gridWidth
  const gridHeight = layoutMetrics.gridHeight
  const stageScale = Math.max(
    0.2,
    Math.min(stageWrapElement.clientWidth / gridWidth, stageWrapElement.clientHeight / gridHeight),
  )
  const viewportWidthPx = Math.max(1, gridWidth * stageScale)
  const viewportHeightPx = Math.max(1, gridHeight * stageScale)
  viewportElement.style.width = `${viewportWidthPx}px`
  viewportElement.style.height = `${viewportHeightPx}px`
  stageElement.style.width = `${gridWidth}px`
  stageElement.style.height = `${gridHeight}px`
  stageElement.style.transform = `scale(${stageScale})`
  editorToolbarElement.style.width = `${stageWrapElement.clientWidth}px`
}

function applyPopupModuleReorder(
  ctx: CustomPopupEditorContext,
  popupIdValue: any,
  moduleId: any,
  beforeModuleId: any = null,
  placeAfter = false,
) {
  const popupDefinition = findCustomPopup(ctx.activeProject?.document, popupIdValue)
  const movedModule = (popupDefinition?.modules || []).find((moduleEntry: any) => moduleEntry.id === moduleId)
  if (!movedModule) return
  const movedPageId = movedModule.pageId
  mutatePopup(ctx, popupIdValue, (draftPopup) => {
    const targetPage = popupPages(draftPopup).find((page: any) => page.id === (movedPageId || 'default'))
    if (!targetPage?.modules.some((moduleEntry: any) => moduleEntry.id === moduleId)) return
    const reorderedPageModules = reorderedPopupModules(targetPage.modules, moduleId, beforeModuleId, placeAfter)
    let pageModuleIndex = 0
    const nextModules = draftPopup.modules.map((moduleEntry: any) =>
      moduleEntry.pageId === movedPageId ? reorderedPageModules[pageModuleIndex++] : moduleEntry,
    )
    if (overflowingPopupPage({ ...draftPopup, modules: nextModules }, draftPopup.layout))
      throw new Error('这个排序会使当前布局超过 3 行。')
    return { popup: { modules: nextModules } }
  })
}

export function renderCustomPopupEditor(ctx: CustomPopupEditorContext) {
  if (ctx.editorMode !== 'popup') return
  const activePopup = findCustomPopup(ctx.activeProject?.document, ctx.selectedPopupId)
  ctx.customPopupEditorElement.replaceChildren()
  if (!activePopup) {
    const popupEmptyStateElement = document.createElement('div')
    popupEmptyStateElement.className = 'custom-popup-empty'
    popupEmptyStateElement.innerHTML =
      '<div><strong>还没有组合弹窗</strong><p>从左侧新建后，可以混合添加灯光、空调、空气净化器、窗帘、摄像头和折线图。</p></div>'
    ctx.customPopupEditorElement.append(popupEmptyStateElement)
    return
  }

  const pageEditor = getPopupPageEditor(ctx)
  const pages = popupPages(activePopup)
  const activePage = pageEditor.current(activePopup, pages)
  const popupEditorShellElement = domElement(document, 'div', 'custom-popup-editor-shell')
  const toolbarElement = domElement(document, 'div', 'custom-popup-editor-toolbar')
  const titleGroupElement = document.createElement('div')
  const popupNameElement = document.createElement('strong')
  popupNameElement.textContent = activePopup.name
  popupNameElement.title = activePopup.name
  const layoutSummaryElement = document.createElement('span')
  const metrics = popupLayoutMetrics(activePage.modules || [], activePopup.layout)
  layoutSummaryElement.textContent = `${metrics.columns} 列 × ${metrics.rows} 行 · 行数自适应`
  layoutSummaryElement.title = '所有页面共用列数，每页最多 3 行'
  titleGroupElement.append(popupNameElement, layoutSummaryElement)

  const toolbarActionsElement = domElement(document, 'div', 'custom-popup-toolbar-actions')
  const columnToggleElement = domElement(document, 'span', 'custom-popup-layout-toggle')
  for (const columnCount of [2, 3, 4]) {
    const columnButtonElement = document.createElement('button')
    columnButtonElement.type = 'button'
    columnButtonElement.textContent = `${columnCount} 列`
    columnButtonElement.classList.toggle('active', popupLayoutColumns(activePopup.layout) === columnCount)
    columnButtonElement.addEventListener('click', () => {
      if (popupLayoutColumns(activePopup.layout) === columnCount) return
      const nextState = { ...(activePopup.layout || {}), columns: columnCount }
      const overflowedPage = overflowingPopupPage(activePopup, nextState)
      if (overflowedPage) {
        ctx.handleOperationError(new Error(`「${overflowedPage.name}」在 ${columnCount} 列布局中会超过 3 行。`))
        return
      }
      mutatePopup(ctx, activePopup.id, (layoutPopup) => {
        const nextLayout = { ...(layoutPopup.layout || {}), columns: columnCount }
        if (overflowingPopupPage(layoutPopup, nextLayout))
          throw new Error(`当前模块在 ${columnCount} 列布局中会超过 3 行。`)
        return { popup: { layout: nextLayout } }
      })
    })
    columnToggleElement.append(columnButtonElement)
  }
  const addModuleButtonElement = document.createElement('button')
  addModuleButtonElement.type = 'button'
  addModuleButtonElement.textContent = '＋ 添加模块'
  addModuleButtonElement.addEventListener('click', () => ctx.openPopupModuleDialog())
  toolbarActionsElement.append(columnToggleElement, addModuleButtonElement)
  toolbarElement.append(titleGroupElement, toolbarActionsElement, pageEditor.navigation(activePopup, pages, activePage))

  const editorStageWrapElement = domElement(document, 'div', 'custom-popup-stage-wrap')
  const viewportWrapElement = domElement(document, 'div', 'custom-popup-viewport')
  const stageGridElement = document.createElement('div')
  stageGridElement.className = 'custom-popup-stage'
  stageGridElement.style.width = `${metrics.gridWidth}px`
  stageGridElement.style.height = `${metrics.gridHeight}px`
  stageGridElement.style.setProperty('--popup-columns', String(metrics.columns))
  stageGridElement.style.setProperty('--popup-rows', String(metrics.rows))
  stageGridElement.style.gridTemplateColumns = `repeat(${metrics.columns}, minmax(0, 1fr))`
  stageGridElement.style.gridTemplateRows = `repeat(${metrics.rows}, minmax(0, 1fr))`

  let draggedModuleId: any = null
  const clearDropIndicators = () => {
    stageGridElement.classList.remove('popup-module-append-target')
    for (const dropIndicatorElement of stageGridElement.querySelectorAll(
      '.popup-module-drop-top,.popup-module-drop-right,.popup-module-drop-bottom,.popup-module-drop-left',
    )) {
      dropIndicatorElement.classList.remove(
        'popup-module-drop-top',
        'popup-module-drop-right',
        'popup-module-drop-bottom',
        'popup-module-drop-left',
      )
    }
  }
  stageGridElement.addEventListener('dragover', (dragEvent) => {
    if (!draggedModuleId || (dragEvent.target as Element).closest('.popup-module-card')) return
    dragEvent.preventDefault()
    clearDropIndicators()
    stageGridElement.classList.add('popup-module-append-target')
    if (dragEvent.dataTransfer) dragEvent.dataTransfer.dropEffect = 'move'
  })
  stageGridElement.addEventListener('drop', (dropEvent) => {
    if (!draggedModuleId || (dropEvent.target as Element).closest('.popup-module-card')) return
    dropEvent.preventDefault()
    const movedModuleId = draggedModuleId
    clearDropIndicators()
    applyPopupModuleReorder(ctx, activePopup.id, movedModuleId)
  })

  const wideModuleTypes = ['climate', 'air-purifier', 'water-heater', 'media-player', 'camera', 'line-chart']
  for (const [moduleSlotIndex, popupModuleEntry] of (activePage.modules || []).entries()) {
    const placement = metrics.placements[moduleSlotIndex] || { x: 0, y: moduleSlotIndex, width: 1, height: 1 }
    const columnSpan = wideModuleTypes.includes(popupModuleEntry.type) ? 2 : placement.width
    const moduleCardElement = document.createElement('article')
    moduleCardElement.className = 'popup-module-card'
    moduleCardElement.dataset.popupModuleId = popupModuleEntry.id
    moduleCardElement.draggable = true
    moduleCardElement.setAttribute(
      'aria-label',
      `${popupModuleEntry.title || ctx.deviceNameValue(popupModuleEntry.entityId)}，可拖动排序`,
    )
    moduleCardElement.style.gridColumn = `${placement.x + 1} / span ${columnSpan}`
    moduleCardElement.style.gridRow = `${placement.y + 1} / span ${placement.height}`

    const cardHeadingElement = domElement(document, 'div', 'popup-module-card-heading')
    const cardTitleWrapElement = document.createElement('div')
    const cardTitleElement = document.createElement('strong')
    cardTitleElement.textContent = popupModuleEntry.title || ctx.deviceNameValue(popupModuleEntry.entityId)
    cardTitleWrapElement.append(cardTitleElement)

    const cardActionsElement = domElement(document, 'span', 'popup-module-card-actions')
    const editModuleButtonElement = document.createElement('button')
    editModuleButtonElement.type = 'button'
    editModuleButtonElement.append(createUiIcon(document, 'pencil-outline'))
    editModuleButtonElement.title = '编辑模块'
    editModuleButtonElement.setAttribute('aria-label', '编辑模块')
    editModuleButtonElement.addEventListener('click', () => ctx.openPopupModuleDialog(popupModuleEntry))

    const duplicateModuleButtonElement = document.createElement('button')
    duplicateModuleButtonElement.type = 'button'
    duplicateModuleButtonElement.append(createUiIcon(document, 'content-copy'))
    duplicateModuleButtonElement.title = '复制模块'
    duplicateModuleButtonElement.setAttribute('aria-label', '复制模块')
    duplicateModuleButtonElement.addEventListener('click', () => {
      savePopupModule(ctx, activePopup.id, popupModuleEntry.id, {}, activePage.id, true)
    })

    const deleteModuleButtonElement = document.createElement('button')
    deleteModuleButtonElement.type = 'button'
    deleteModuleButtonElement.textContent = '×'
    deleteModuleButtonElement.title = '删除模块'
    deleteModuleButtonElement.setAttribute('aria-label', '删除模块')
    deleteModuleButtonElement.addEventListener('click', () => {
      ctx.mutateDocument((deleteDraft: any) => {
        const deletePopup = findPopup(deleteDraft, activePopup.id)
        if (deletePopup) {
          deletePopup.modules = deletePopup.modules.filter(
            (moduleToRemove: any) => moduleToRemove.id !== popupModuleEntry.id,
          )
        }
      })
    })
    cardActionsElement.append(editModuleButtonElement, duplicateModuleButtonElement, deleteModuleButtonElement)

    moduleCardElement.addEventListener('pointerdown', (pointerDownEvent) => {
      moduleCardElement.dataset.dragBlocked = String(
        !!(pointerDownEvent.target as Element).closest(
          '.popup-module-card-actions,.popup-cover-settings,.popup-climate-settings,.popup-line-chart-settings',
        ),
      )
    })
    moduleCardElement.addEventListener('pointerup', () => {
      delete moduleCardElement.dataset.dragBlocked
    })
    moduleCardElement.addEventListener('pointercancel', () => {
      delete moduleCardElement.dataset.dragBlocked
    })
    moduleCardElement.addEventListener('dragstart', (dragStartEvent) => {
      if (moduleCardElement.dataset.dragBlocked === 'true') {
        dragStartEvent.preventDefault()
        delete moduleCardElement.dataset.dragBlocked
        return
      }
      draggedModuleId = popupModuleEntry.id
      moduleCardElement.classList.add('popup-module-dragging')
      moduleCardElement.setAttribute('aria-grabbed', 'true')
      if (dragStartEvent.dataTransfer) {
        dragStartEvent.dataTransfer.effectAllowed = 'move'
        dragStartEvent.dataTransfer.setData('text/plain', popupModuleEntry.id)
      }
    })
    moduleCardElement.addEventListener('dragover', (cardDragOverEvent) => {
      if (!draggedModuleId || draggedModuleId === popupModuleEntry.id) return
      cardDragOverEvent.preventDefault()
      cardDragOverEvent.stopPropagation()
      clearDropIndicators()
      const { edge: dropEdge } = popupModuleDropPosition(moduleCardElement, cardDragOverEvent)
      moduleCardElement.classList.add(`popup-module-drop-${dropEdge}`)
      if (cardDragOverEvent.dataTransfer) cardDragOverEvent.dataTransfer.dropEffect = 'move'
    })
    moduleCardElement.addEventListener('drop', (cardDropEvent) => {
      if (!draggedModuleId || draggedModuleId === popupModuleEntry.id) return
      cardDropEvent.preventDefault()
      cardDropEvent.stopPropagation()
      const sourceModuleId = draggedModuleId
      const { placeAfter: placeAfterModule } = popupModuleDropPosition(moduleCardElement, cardDropEvent)
      clearDropIndicators()
      applyPopupModuleReorder(ctx, activePopup.id, sourceModuleId, popupModuleEntry.id, placeAfterModule)
    })
    moduleCardElement.addEventListener('dragend', () => {
      draggedModuleId = null
      delete moduleCardElement.dataset.dragBlocked
      moduleCardElement.classList.remove('popup-module-dragging')
      moduleCardElement.removeAttribute('aria-grabbed')
      clearDropIndicators()
    })

    cardHeadingElement.append(cardTitleWrapElement, cardActionsElement)
    const placeholderElement = domElement(document, 'div', 'popup-module-placeholder')
    const placeholderTitleElement = document.createElement('strong')
    placeholderTitleElement.textContent = `${popupModuleTypeLabel(popupModuleEntry.type)}交互模块`
    const placeholderEntityElement = domElement(document, 'span', null, ctx.deviceNameValue(popupModuleEntry.entityId))
    // 这里只印实体名：`sensor.xxx` 这类实体 ID 不画进弹窗预览卡片，ID 退到 `title` 供排障。
    placeholderElement.title = popupModuleEntry.entityId || ''
    placeholderElement.append(placeholderTitleElement, placeholderEntityElement)
    if (popupModuleEntry.type === 'cover') {
      placeholderElement.append(createPopupCoverSettings(ctx, activePopup.id, popupModuleEntry))
    }
    if (popupModuleEntry.type === 'climate') {
      placeholderElement.append(createPopupClimateSettings(ctx, activePopup.id, popupModuleEntry))
    }
    if (popupModuleEntry.type === 'line-chart') {
      placeholderElement.append(createPopupLineChartSettings(ctx, activePopup.id, popupModuleEntry))
    }
    moduleCardElement.append(cardHeadingElement, placeholderElement)
    stageGridElement.append(moduleCardElement)
  }

  if (!(activePage.modules || []).length) {
    const stageEmptyElement = document.createElement('div')
    stageEmptyElement.className = 'custom-popup-empty'
    stageEmptyElement.style.gridColumn = '1 / -1'
    stageEmptyElement.style.gridRow = '1 / -1'
    stageEmptyElement.textContent = '点击“添加模块”向本页添加设备或图表'
    stageGridElement.append(stageEmptyElement)
  }

  viewportWrapElement.append(stageGridElement)
  editorStageWrapElement.append(viewportWrapElement)
  popupEditorShellElement.append(toolbarElement, editorStageWrapElement)
  ctx.customPopupEditorElement.append(popupEditorShellElement)
  window.requestAnimationFrame(() => syncCustomPopupStage(ctx))
}

export { NEW_POPUP_PAGE, currentPopupPage }
