/**
 * 组合弹窗编辑器：工具栏、网格舞台、模块卡片的拖拽排序。
 *
 * 三种模块的「设置表单」（窗帘 / 空调 / 折线图）各自在 `module-settings/` 下，
 * 本文件只负责舞台与卡片。文档查找与类型守卫统一走 `popup-document.ts`。
 */
import { createUiIcon } from '@/studio/shared/ui'
import {
  clone,
  findCustomPopup,
  newId,
  popupModuleDropPosition,
  popupModuleTypeLabel,
  reorderedPopupModules,
} from '../editor'
import { packPopupModules, popupLayoutColumns, popupLayoutMetrics } from '../../shared/popup-layout'
import { domElement } from '@/studio/shared/util/dom'

import { createPopupClimateSettings } from './module-settings/climate'
import { createPopupCoverSettings } from './module-settings/cover'
import { createPopupLineChartSettings } from './module-settings/line-chart'
import { findPopup } from './popup-document'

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
  const layoutMetrics = popupLayoutMetrics(editedPopup.modules || [], editedPopup.layout)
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
  const popupDefinition = (ctx.activeProject?.document?.customPopups || []).find(
    (candidatePopupModule: any) => candidatePopupModule.id === popupIdValue,
  )
  if (!popupDefinition) return
  const reorderedModules = reorderedPopupModules(popupDefinition.modules, moduleId, beforeModuleId, placeAfter)
  const isUnchanged =
    reorderedModules.length === (popupDefinition.modules || []).length &&
    reorderedModules.every((moduleEntry, moduleIndex) => moduleEntry.id === popupDefinition.modules[moduleIndex]?.id)
  if (isUnchanged) return
  if (!packPopupModules(reorderedModules, popupDefinition.layout).fits) {
    ctx.handleOperationError(new Error('这个排序会使当前布局超过 3 行。'))
    return
  }
  ctx.mutateDocument((reorderDraft: any) => {
    const draftPopup = findPopup(reorderDraft, popupIdValue)
    if (draftPopup) draftPopup.modules = reorderedPopupModules(draftPopup.modules, moduleId, beforeModuleId, placeAfter)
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

  const popupEditorShellElement = domElement(document, 'div', 'custom-popup-editor-shell')
  const toolbarElement = domElement(document, 'div', 'custom-popup-editor-toolbar')
  const titleGroupElement = document.createElement('div')
  const popupNameElement = document.createElement('strong')
  popupNameElement.textContent = activePopup.name
  const layoutSummaryElement = document.createElement('span')
  const metrics = popupLayoutMetrics(activePopup.modules || [], activePopup.layout)
  layoutSummaryElement.textContent = `${metrics.columns} 列 × ${metrics.rows} 行·行数自适应`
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
      if (!packPopupModules(activePopup.modules || [], nextState).fits) {
        ctx.handleOperationError(new Error(`当前模块在 ${columnCount} 列布局中会超过 3 行。`))
        return
      }
      ctx.mutateDocument((layoutDraft: any) => {
        const layoutPopup = findPopup(layoutDraft, activePopup.id)
        if (layoutPopup) layoutPopup.layout = { ...(layoutPopup.layout || {}), columns: columnCount }
      })
    })
    columnToggleElement.append(columnButtonElement)
  }
  const addModuleButtonElement = document.createElement('button')
  addModuleButtonElement.type = 'button'
  addModuleButtonElement.textContent = '＋ 添加模块'
  addModuleButtonElement.addEventListener('click', () => ctx.openPopupModuleDialog())
  toolbarActionsElement.append(columnToggleElement, addModuleButtonElement)
  toolbarElement.append(titleGroupElement, toolbarActionsElement)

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
  for (const [moduleSlotIndex, popupModuleEntry] of (activePopup.modules || []).entries()) {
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
      const duplicatedModules = [...(activePopup.modules || []), { ...clone(popupModuleEntry), id: 'candidate' }]
      if (!packPopupModules(duplicatedModules, activePopup.layout).fits) {
        ctx.handleOperationError(new Error('当前布局已放不下这个复制模块。'))
        return
      }
      ctx.mutateDocument((duplicateDraft: any) => {
        const duplicatePopup = findPopup(duplicateDraft, activePopup.id)
        const sourceModule = duplicatePopup?.modules?.find(
          (duplicatedModuleCandidate: any) => duplicatedModuleCandidate.id === popupModuleEntry.id,
        )
        if (sourceModule) duplicatePopup.modules.push({ ...clone(sourceModule), id: newId('popup-module') })
      })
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

  if (!(activePopup.modules || []).length) {
    const stageEmptyElement = document.createElement('div')
    stageEmptyElement.className = 'custom-popup-empty'
    stageEmptyElement.style.gridColumn = '1 / -1'
    stageEmptyElement.style.gridRow = '1 / -1'
    stageEmptyElement.textContent = '点击“添加模块”开始组合弹窗'
    stageGridElement.append(stageEmptyElement)
  }

  viewportWrapElement.append(stageGridElement)
  editorStageWrapElement.append(viewportWrapElement)
  popupEditorShellElement.append(toolbarElement, editorStageWrapElement)
  ctx.customPopupEditorElement.append(popupEditorShellElement)
  window.requestAnimationFrame(() => syncCustomPopupStage(ctx))
}
