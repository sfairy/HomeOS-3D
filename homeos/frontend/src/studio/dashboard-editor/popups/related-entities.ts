/**
 * 设备弹窗的「关联功能」选择器：卡片入口 + 模态对话框。
 *
 * 归入 `popups/`：它与组合弹窗同属「设备弹窗」域，此前叫 `home-related-popup.ts`，
 * `home-` 前缀既不表达职责、也与目录名重复。
 */
import { findComponent } from '../component-tree'
import { domElement } from '@/studio/shared/util/dom'
import {
  RELATED_ENTITY_DOMAIN_LABELS,
  manualRelatedEntityConfig,
  relatedEntityIsAvailable,
  relatedEntityLabel,
  relatedEntityNeedsConfirmation,
  relatedPopupCandidates,
  relatedPopupContext,
  relatedPopupSelectionLimit,
  selectedRelatedEntityIds,
} from '../../shared/related-entities'

interface RelatedPopupContext {
  get entities(): any[]
  get devices(): any[]
  getSelectedComponentId: () => any
  removedComponent: () => any
  mutateDocument: (mutateDraft: (draftDocument: any) => void) => void
  registerOverflowScrollPreviewRow: (panel: any, aux: any) => void
  formatEntityLabel: (sample: any, preview?: string) => string
}

let relatedPopupCtx: RelatedPopupContext | null = null

let relatedPopupElement: any = null
let relatedPopupTitleElement: any = null
let relatedPopupSummaryElement: any = null
let relatedPopupHintElement: any = null
let relatedPopupListElement: any = null
let relatedPopupOpenButtonElement: any = null
let relatedPopupDialogElement: any = null
let relatedPopupDialogTitleElement: any = null
let relatedPopupSearchInputElement: any = null

function entitiesByEntityId() {
  const ctx = relatedPopupCtx!
  return new Map(
    ctx.entities
      .map((entityRecord: any) => [String(entityRecord.entityId || ''), entityRecord] as const)
      .filter(([entityValue]: any) => entityValue),
  )
}

function devicesByDeviceId() {
  const ctx = relatedPopupCtx!
  return new Map(
    ctx.devices
      .map((deviceRecord: any) => [String(deviceRecord.deviceId || ''), deviceRecord] as const)
      .filter(([deviceValue]: any) => deviceValue),
  )
}

function filterRelatedEntityOptions() {
  const searchTerm = String(relatedPopupSearchInputElement?.value || '')
    .trim()
    .toLocaleLowerCase('zh-CN')
  let visibleCount = 0
  for (const optionElement of relatedPopupListElement?.querySelectorAll('[data-related-entity-id]') || []) {
    const isVisible = !searchTerm || String(optionElement.dataset.relatedEntitySearch || '').includes(searchTerm)
    optionElement.hidden = !isVisible
    if (isVisible) visibleCount += 1
  }
  const filterEmptyElement = relatedPopupListElement?.querySelector('.popup-related-entity-filter-empty')
  if (filterEmptyElement) filterEmptyElement.hidden = visibleCount > 0
}

function ensureRelatedPopupElement() {
  if (relatedPopupElement) return relatedPopupElement
  const ctx = relatedPopupCtx!
  relatedPopupElement = document.createElement('div')
  relatedPopupElement.id = 'popup-related-entity-settings'
  relatedPopupElement.className = 'popup-related-entity-settings'
  relatedPopupTitleElement = document.createElement('strong')
  relatedPopupSummaryElement = document.createElement('span')
  relatedPopupOpenButtonElement = document.createElement('button')
  relatedPopupOpenButtonElement.type = 'button'
  relatedPopupOpenButtonElement.className = 'popup-related-entity-open'
  const arrowIconElement = document.createElement('i')
  arrowIconElement.setAttribute('aria-hidden', 'true')
  arrowIconElement.textContent = '›'
  relatedPopupOpenButtonElement.append(relatedPopupSummaryElement, arrowIconElement)
  relatedPopupHintElement = document.createElement('p')
  relatedPopupElement.append(relatedPopupTitleElement, relatedPopupOpenButtonElement, relatedPopupHintElement)
  relatedPopupDialogElement = document.createElement('dialog')
  relatedPopupDialogElement.id = 'popup-related-entity-dialog'
  relatedPopupDialogElement.className = 'popup-related-entity-dialog'
  const dialogCardElement = domElement(document, 'div', 'popup-related-entity-dialog-card')
  const dialogHeadingElement = domElement(document, 'div', 'popup-related-entity-dialog-heading')
  const headingTextElement = document.createElement('div')
  relatedPopupDialogTitleElement = document.createElement('strong')
  const headingHintElement = document.createElement('span')
  headingHintElement.textContent = '选择要放进设备弹窗的功能'
  headingTextElement.append(relatedPopupDialogTitleElement, headingHintElement)
  const closeButtonElement = document.createElement('button')
  closeButtonElement.type = 'button'
  closeButtonElement.setAttribute('aria-label', '关闭关联功能选择')
  closeButtonElement.textContent = '×'
  dialogHeadingElement.append(headingTextElement, closeButtonElement)
  const searchLabelElement = document.createElement('label')
  searchLabelElement.className = 'popup-related-entity-dialog-search'
  relatedPopupSearchInputElement = document.createElement('input')
  relatedPopupSearchInputElement.type = 'search'
  relatedPopupSearchInputElement.name = 'popup-related-entity-search'
  relatedPopupSearchInputElement.placeholder = '搜索功能名称或实体 ID'
  relatedPopupSearchInputElement.autocomplete = 'off'
  searchLabelElement.append(relatedPopupSearchInputElement)
  relatedPopupListElement = document.createElement('div')
  relatedPopupListElement.className = 'popup-related-entity-list'
  const dialogFooterElement = domElement(document, 'div', 'popup-related-entity-dialog-footer')
  const doneButtonElement = document.createElement('button')
  doneButtonElement.type = 'button'
  doneButtonElement.textContent = '完成'
  dialogFooterElement.append(doneButtonElement)
  dialogCardElement.append(dialogHeadingElement, searchLabelElement, relatedPopupListElement, dialogFooterElement)
  relatedPopupDialogElement.append(dialogCardElement)
  document.body.append(relatedPopupDialogElement)
  relatedPopupOpenButtonElement.addEventListener('click', () => {
    if (relatedPopupDialogElement.open) return
    relatedPopupSearchInputElement.value = ''
    filterRelatedEntityOptions()
    relatedPopupDialogElement.showModal()
    window.requestAnimationFrame(() =>
      relatedPopupSearchInputElement.focus({
        preventScroll: true,
      }),
    )
  })
  relatedPopupSearchInputElement.addEventListener('input', filterRelatedEntityOptions)
  closeButtonElement.addEventListener('click', () => relatedPopupDialogElement.close())
  doneButtonElement.addEventListener('click', () => relatedPopupDialogElement.close())
  relatedPopupDialogElement.addEventListener('click', (dialogClickEvent: any) => {
    if (dialogClickEvent.target === relatedPopupDialogElement) relatedPopupDialogElement.close()
  })
  relatedPopupListElement.addEventListener('click', (listClickEvent: any) => {
    const relatedOptionElement = listClickEvent.target.closest('[data-related-entity-id]')
    const activeComponentId = ctx.getSelectedComponentId()
    if (!relatedOptionElement || !activeComponentId || relatedOptionElement.disabled) return
    const selectedEntityId = String(relatedOptionElement.dataset.relatedEntityId || '')
    const editedComponent = ctx.removedComponent()
    const entityMap = entitiesByEntityId()
    const deviceMap = devicesByDeviceId()
    if (!relatedPopupContext(editedComponent, entityMap, deviceMap)) return
    const configuredRelatedIds = selectedRelatedEntityIds(editedComponent)
    const selectedIdSet = new Set(configuredRelatedIds === null ? [] : configuredRelatedIds)
    const popup = relatedPopupContext(editedComponent, entityMap, deviceMap)
    const selectionLimit = relatedPopupSelectionLimit(popup)
    if (selectedIdSet.has(selectedEntityId)) selectedIdSet.delete(selectedEntityId)
    else {
      if (!selectionLimit || selectedIdSet.size < selectionLimit) selectedIdSet.add(selectedEntityId)
      else return
    }
    ctx.mutateDocument((draftDocument: any) => {
      const targetComponent = findComponent(draftDocument, activeComponentId)?.component
      if (targetComponent) {
        targetComponent.properties = {
          ...(targetComponent.properties || {}),
          relatedEntities: manualRelatedEntityConfig([...selectedIdSet]),
        }
      }
    })
  })
  return relatedPopupElement
}

export function updateRelatedPopup(editedComponent: any, anchorElement: any) {
  const ctx = relatedPopupCtx!
  const relatedPopupRoot = ensureRelatedPopupElement()
  const entityMap = entitiesByEntityId()
  const deviceMap = devicesByDeviceId()
  const related = relatedPopupContext(editedComponent, entityMap, deviceMap)
  if (!related || !anchorElement) {
    relatedPopupRoot.hidden = true
    if (relatedPopupDialogElement?.open) relatedPopupDialogElement.close()
    return
  }
  if (relatedPopupRoot.previousElementSibling !== anchorElement) {
    anchorElement.insertAdjacentElement('afterend', relatedPopupRoot)
  }
  relatedPopupRoot.hidden = false
  const storedRelatedIds = selectedRelatedEntityIds(editedComponent)
  const isAutomaticSelection = storedRelatedIds === null
  const currentRelatedIdSet = new Set(isAutomaticSelection ? [] : storedRelatedIds)
  const popupSelectionLimit = relatedPopupSelectionLimit(related)
  const isLimitReached = popupSelectionLimit > 0 && currentRelatedIdSet.size >= popupSelectionLimit
  const candidateEntities = relatedPopupCandidates(editedComponent, entityMap, deviceMap)
  const knownEntityIdSet = new Set(candidateEntities.map((candidateEntityRecord) => candidateEntityRecord.entityId))
  for (const relatedEntityId of currentRelatedIdSet) {
    if (!knownEntityIdSet.has(relatedEntityId)) {
      candidateEntities.push({
        entityId: relatedEntityId,
        domain: String(relatedEntityId).split('.', 1)[0],
        name: relatedEntityId,
        status: 'missing',
      })
    }
  }
  relatedPopupTitleElement.textContent = `${related.deviceLabel}弹窗功能`
  relatedPopupSummaryElement.textContent = isAutomaticSelection
    ? '自动适配'
    : `已选 ${currentRelatedIdSet.size}${popupSelectionLimit ? ` / ${popupSelectionLimit}` : ''} 项`
  relatedPopupSummaryElement.classList.toggle('is-automatic', isAutomaticSelection)
  relatedPopupHintElement.textContent = isAutomaticSelection
    ? '当前沿用原来的自动适配，点击可改为手动选择。'
    : `只显示已勾选的关联功能${popupSelectionLimit ? `，最多 ${popupSelectionLimit} 项` : ''}。`
  relatedPopupDialogTitleElement.textContent =
    `${related.deviceLabel}弹窗功能 · ` +
    (isAutomaticSelection
      ? '自动适配'
      : `已选 ${currentRelatedIdSet.size}${popupSelectionLimit ? ` / ${popupSelectionLimit}` : ''} 项`)
  const optionButtons: HTMLElement[] = candidateEntities.map((candidate) => {
    const isSelected = currentRelatedIdSet.has(candidate.entityId)
    const isAvailable = relatedEntityIsAvailable(candidate)
    const candidateButton = document.createElement('button')
    candidateButton.type = 'button'
    const isDisabledByLimit = isLimitReached && !isSelected
    candidateButton.className =
      'popup-related-entity-option' +
      (isSelected ? ' selected' : '') +
      (isAvailable ? '' : ' unavailable') +
      (isDisabledByLimit ? ' limit-reached' : '')
    candidateButton.dataset.relatedEntityId = candidate.entityId
    candidateButton.setAttribute('aria-pressed', String(isSelected))
    candidateButton.disabled = (!isAvailable && !isSelected) || isDisabledByLimit
    const iconElement = document.createElement('i')
    iconElement.setAttribute('aria-hidden', 'true')
    const labelElement = document.createElement('span')
    const entityNameElement = document.createElement('strong')
    const entityLabel = relatedEntityLabel(related, candidate)
    entityNameElement.textContent = ctx.formatEntityLabel(candidate, entityLabel)
    const metaElement = document.createElement('small')
    const metaParts = [
      (RELATED_ENTITY_DOMAIN_LABELS as any)[String(candidate.domain || candidate.entityId || '').split('.', 1)[0]] ||
        '实体',
      candidate.entityId,
    ]
    if (isAvailable) {
      if (isDisabledByLimit) metaParts.push(`最多选择 ${popupSelectionLimit} 项`)
      else if (relatedEntityNeedsConfirmation(candidate)) metaParts.push('点击时需确认')
    } else {
      metaParts.push('暂时不可用')
    }
    metaElement.textContent = metaParts.join(' · ')
    candidateButton.dataset.relatedEntitySearch = (
      entityNameElement.textContent +
      ' ' +
      (candidate.name || '') +
      ' ' +
      (candidate.originalName || '') +
      ' ' +
      metaElement.textContent
    ).toLocaleLowerCase('zh-CN')
    ctx.registerOverflowScrollPreviewRow(candidateButton, entityNameElement)
    labelElement.append(entityNameElement, metaElement)
    candidateButton.append(iconElement, labelElement)
    return candidateButton
  })
  if (optionButtons.length) {
    const noMatchElement = document.createElement('div')
    noMatchElement.className = 'popup-related-entity-empty popup-related-entity-filter-empty'
    noMatchElement.textContent = '没有匹配的关联功能。'
    noMatchElement.hidden = true
    optionButtons.push(noMatchElement)
  } else {
    const emptyMessageElement = document.createElement('div')
    emptyMessageElement.className = 'popup-related-entity-empty'
    emptyMessageElement.textContent = '这个 HA 设备暂时没有可选择的关联实体。'
    optionButtons.push(emptyMessageElement)
  }
  relatedPopupListElement.replaceChildren(...optionButtons)
  filterRelatedEntityOptions()
}

export function setupRelatedPopup(ctx: RelatedPopupContext) {
  relatedPopupCtx = ctx
  return { updateRelatedPopup }
}
