import { type EditorContext } from './editor-context'
import {
  lightStatisticsEntityStateStatus,
  lightStatisticsEntitySupport,
} from '@/studio/panel-renderer/controls/light-statistics-runtime'
import { findComponent } from '../component-tree'
import { createIconVisibilityVirtualEntity } from '../../shared/virtual-entities'
import { domElement } from '@/studio/shared/util/dom'
import { EDITOR_PICKER_PAGE_SIZES, editorEntityPickerPage } from '@/studio/shared/picker/editor-picker-pagination'

/* 实体与标签（实体命名/解析、灯光统计、组件树遍历） */

export interface EntityLabelsDeps {
  editorCtx: EditorContext
  ENTITY_DOMAIN_LABELS: any
  MAX_LIGHT_STATISTICS_ENTITIES: any
  currentPage: any
  effectIconLabelElementById: any
  scrollPreviewLabelsByRow: any
  effectIconLabelSelector: any
  effectIconName: (...args: any[]) => any
  helperEntityDomainSet: any
  lightStatisticsEntityButtonElement: HTMLButtonElement
  lightStatisticsEntityCountElement: any
  lightStatisticsEntityListElement: HTMLElement
  lightStatisticsEntityMessageElement: any
  lightStatisticsEntityOptionsElement: HTMLElement
  lightStatisticsEntityPendingElement: HTMLElement
  mutateDocument: any
  navigationIconValue: (...args: any[]) => any
  removedComponent: any
  renderNavigationIconPreview: any
  registerOverflowScrollPreviewRow: any
  setPickerButtonLabel: any
  collectPageComponents: (...args: any[]) => any[]
  normalizeWhitespace: any
  showLightStatisticsMessage: any
  ensureInspectorPickerValueSpan: any
  flattenComponentTree: any
  clearLightStatisticsSelection: any
  formatEntitySummary: any
  collectEntityIds: (...args: any[]) => any[]
  resolveEntityCatalog: any
  describeEntityDomain: any
  describeEntityState: any
  findIconVisibilityVirtualEntity: any
  formatEntityLabel: any
  resolveEntityDisplayName: any
}

export function describeEntityDomain(deps: EntityLabelsDeps, entity: any) {
  const navigationIconPreview = deps.renderNavigationIconPreview(entity)
  return entity?.virtual
    ? '虚拟实体'
    : deps.helperEntityDomainSet.has(navigationIconPreview)
      ? '辅助元素'
      : (deps.ENTITY_DOMAIN_LABELS as any)[navigationIconPreview] || navigationIconPreview || '实体'
}

export function normalizeWhitespace(_deps: EntityLabelsDeps, text: any) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function navigationIconValue(deps: EntityLabelsDeps, entity: any) {
  return deps.normalizeWhitespace(deps.editorCtx.deviceNamesByDeviceId.get(String(entity?.deviceId || '')))
}

export function resolveEntityDisplayName(
  deps: EntityLabelsDeps,
  entity: any,
  displayName = deps.navigationIconValue(entity),
) {
  const nameCursor = deps.normalizeWhitespace(entity?.name),
    originalNameCursor = deps.normalizeWhitespace(entity?.originalName)
  // 只回答「这个实体叫什么」：解析不到返回空串，由调用方给占位文案（不回落实体 ID）。
  if (!displayName) return nameCursor || originalNameCursor || ''
  const navigationIconValueState =
    nameCursor === displayName
      ? ''
      : nameCursor.startsWith(displayName + ' ')
        ? nameCursor.slice(displayName.length).trim()
        : nameCursor.startsWith(displayName + '·')
          ? nameCursor.slice(displayName.length + 1).trim()
          : nameCursor
  return navigationIconValueState && navigationIconValueState !== displayName
    ? navigationIconValueState
    : originalNameCursor && originalNameCursor !== displayName
      ? originalNameCursor
      : ''
}

export function formatEntityLabel(deps: EntityLabelsDeps, entity: any, navigationIconPreviewElement = '') {
  // 解析不到名字就返回空串：实体 ID 只允许出现在下拉的次级行，不能当名字用。
  if (entity?.virtual) return entity.name || ''
  const navigationIconLabel = deps.navigationIconValue(entity),
    friendlyName =
      deps.normalizeWhitespace(navigationIconPreviewElement) ||
      deps.resolveEntityDisplayName(entity, navigationIconLabel)
  return navigationIconLabel
    ? friendlyName && friendlyName !== navigationIconLabel
      ? navigationIconLabel + ' · ' + friendlyName
      : navigationIconLabel
    : friendlyName || ''
}

/**
 * 选择器触发按钮的主名：**实体自身名称优先**，实体没名字时才用所属设备名。
 *
 * 为什么不设备名优先：同一台设备的多个实体（摄像头的主码流 / 子码流、门锁的
 * 开关门 / 电量）都印设备名时，按钮会长得一模一样、无法区分。用户明确要求
 * 「显示实体名，而不是设备名」。重名实体由下拉里的实体 ID 次级行消歧。
 */
export function formatEntityPrimaryName(deps: EntityLabelsDeps, entity: any) {
  if (!entity) return ''
  if (entity.virtual) return entity.name || ''
  return (
    deps.resolveEntityDisplayName(entity, '') ||
    deps.normalizeWhitespace(entity.name) ||
    deps.normalizeWhitespace(entity.originalName) ||
    deps.navigationIconValue(entity) ||
    ''
  )
}

export function formatEntitySummary(deps: EntityLabelsDeps, entity: any) {
  const entitySnapshot = deps.formatEntityLabel(entity),
    navigationIconPreviewElementState = entity?.entityId || ''
  return (
    '[' +
    deps.describeEntityDomain(entity) +
    '] ' +
    entitySnapshot +
    (entitySnapshot && entitySnapshot !== navigationIconPreviewElementState
      ? ' · ' + navigationIconPreviewElementState
      : '')
  )
}

export function collectEntityIds(deps: EntityLabelsDeps, component = deps.removedComponent()) {
  return [
    ...new Set(
      (Array.isArray(component?.properties?.entityIds) ? component.properties.entityIds : [])
        .map((mappedItemsState: any) => String(mappedItemsState || '').trim())
        .filter(Boolean),
    ),
  ]
}

export function describeEntityState(deps: EntityLabelsDeps, entityId: any, entityState: any = null) {
  if (!entityState)
    return {
      label: '实体已删除',
      tone: 'missing',
    }
  const navigationIconLabelElementState = deps.editorCtx.editorRenderer?.states?.get?.(entityId),
    navigationIconLabelElementValue = navigationIconLabelElementState?.newState || navigationIconLabelElementState,
    lowerCase2 = String(navigationIconLabelElementValue?.state ?? '')
      .trim()
      .toLowerCase(),
    navigationIconLabelElement = lightStatisticsEntityStateStatus(entityState, navigationIconLabelElementValue)
  return navigationIconLabelElement === 'on'
    ? {
        label: '已开启/运行',
        tone: 'on',
      }
    : navigationIconLabelElement === 'off'
      ? {
          label: '已关闭',
          tone: 'off',
        }
      : lowerCase2 === 'unavailable'
        ? {
            label: '暂时不可用',
            tone: 'abnormal',
          }
        : lowerCase2 === 'unknown'
          ? {
              label: '状态未知',
              tone: 'abnormal',
            }
          : lowerCase2
            ? {
                label: '无法判断：' + lowerCase2,
                tone: 'abnormal',
              }
            : {
                label: '等待状态',
                tone: 'abnormal',
              }
}

export function showLightStatisticsMessage(deps: EntityLabelsDeps, message = '', isError = false) {
  ;(deps.lightStatisticsEntityMessageElement.textContent = message),
    (deps.lightStatisticsEntityMessageElement.hidden = !message),
    deps.lightStatisticsEntityMessageElement.classList.toggle('error', !!isError)
}

export function clearLightStatisticsSelection(deps: EntityLabelsDeps, { clearMessage: runBound = true } = {}) {
  ;(deps.editorCtx.statisticsEntityId = ''),
    (deps.editorCtx.statisticsReplaceIndex = -1),
    (deps.editorCtx.statisticsComponentId = ''),
    (deps.lightStatisticsEntityPendingElement.hidden = true),
    deps.setPickerButtonLabel(deps.lightStatisticsEntityButtonElement, '选择一个实体'),
    runBound && deps.showLightStatisticsMessage('')
}

export function renderLightStatisticsEntityOptions(deps: EntityLabelsDeps, query = '') {
  if (deps.removedComponent()?.type !== 'light-statistics') return
  const localeLowerCase = query.trim().toLocaleLowerCase('zh-CN'),
    navigationIconLabelElementConfig: HTMLElement[] = deps
      .resolveEntityCatalog('light-statistics')
      .map((mappedItemsValue: any, mappedItemsConfig: any) => ({
        entity: mappedItemsValue,
        index: mappedItemsConfig,
        support: lightStatisticsEntitySupport(mappedItemsValue),
      }))
      .filter(
        ({ entity: navigationIconLabelElementRef }: any) =>
          !localeLowerCase ||
          (
            deps.formatEntitySummary(navigationIconLabelElementRef) +
            ' ' +
            deps.renderNavigationIconPreview(navigationIconLabelElementRef)
          )
            .toLocaleLowerCase('zh-CN')
            .includes(localeLowerCase),
      )
      .sort(
        (navigationIconLabelElementEntry: any, navigationIconUrlState: any) =>
          Number(navigationIconUrlState.support.supported) -
            Number(navigationIconLabelElementEntry.support.supported) ||
          +(deps.renderNavigationIconPreview(navigationIconUrlState.entity) === 'light') -
            +(deps.renderNavigationIconPreview(navigationIconLabelElementEntry.entity) === 'light') ||
          navigationIconLabelElementEntry.index - navigationIconUrlState.index,
      )
      .map(({ entity: mappedItemsRef }: any) => {
        const navigationIconUrlElement = document.createElement('button')
        ;(navigationIconUrlElement.type = 'button'),
          (navigationIconUrlElement.className =
            'inspector-entity-option' +
            (mappedItemsRef.entityId === deps.editorCtx.statisticsEntityId ? ' selected' : '')),
          (navigationIconUrlElement.dataset.lightStatisticsEntityId = mappedItemsRef.entityId),
          navigationIconUrlElement.setAttribute('role', 'option'),
          navigationIconUrlElement.setAttribute(
            'aria-selected',
            String(mappedItemsRef.entityId === deps.editorCtx.statisticsEntityId),
          )
        const navigationIconUrlElementElement = document.createElement('span')
        ;(navigationIconUrlElementElement.className = 'inspector-entity-option-content'),
          (navigationIconUrlElementElement.title = deps.formatEntitySummary(mappedItemsRef))
        const navigationIconUrlElementPanel = document.createElement('span')
        navigationIconUrlElementPanel.className = 'inspector-entity-option-line inspector-entity-name-line'
        const navigationIconUrlElementSection = document.createElement('span')
        ;(navigationIconUrlElementSection.className = 'inspector-entity-kind'),
          (navigationIconUrlElementSection.textContent = '[' + deps.describeEntityDomain(mappedItemsRef) + '] ')
        const navigationIconUrlElementCard = document.createElement('span')
        ;(navigationIconUrlElementCard.className = 'inspector-entity-name'),
          (navigationIconUrlElementCard.textContent = deps.formatEntityLabel(mappedItemsRef)),
          navigationIconUrlElementPanel.append(navigationIconUrlElementSection, navigationIconUrlElementCard)
        const navigationIconUrlElementBar = document.createElement('span')
        return (
          (navigationIconUrlElementBar.className = 'inspector-entity-option-line inspector-entity-id'),
          (navigationIconUrlElementBar.textContent = mappedItemsRef.entityId),
          (navigationIconUrlElementBar.title = mappedItemsRef.entityId),
          navigationIconUrlElementElement.append(navigationIconUrlElementPanel, navigationIconUrlElementBar),
          deps.registerOverflowScrollPreviewRow(navigationIconUrlElement, navigationIconUrlElementPanel),
          navigationIconUrlElement.append(navigationIconUrlElementElement),
          navigationIconUrlElement
        )
      })
  if (!navigationIconLabelElementConfig.length) {
    const navigationIconUrlElementList = document.createElement('div')
    ;(navigationIconUrlElementList.className = 'inspector-picker-empty'),
      (navigationIconUrlElementList.textContent = '没有匹配的实体'),
      navigationIconLabelElementConfig.push(navigationIconUrlElementList)
  }
  deps.lightStatisticsEntityOptionsElement.replaceChildren(...navigationIconLabelElementConfig),
    (deps.lightStatisticsEntityOptionsElement.scrollTop = 0)
}

export function addLightStatisticsEntity(
  deps: EntityLabelsDeps,
  entityId: any,
  replaceIndex = deps.editorCtx.statisticsReplaceIndex,
) {
  const navigationIconUrl = deps.removedComponent()
  if (
    navigationIconUrl?.type !== 'light-statistics' ||
    !deps
      .resolveEntityCatalog('light-statistics')
      .find((renderIconButtonEffectIconPreview: any) => renderIconButtonEffectIconPreview.entityId === entityId)
  )
    return
  const existingIndex = deps.collectEntityIds(navigationIconUrl).indexOf(entityId)
  if (existingIndex >= 0 && existingIndex !== replaceIndex) {
    deps.showLightStatisticsMessage('该实体已添加，请选择其它实体。', true)
    return
  }
  return (
    (deps.editorCtx.statisticsEntityId = entityId),
    (deps.editorCtx.statisticsReplaceIndex = Number.isInteger(replaceIndex) ? replaceIndex : -1),
    (deps.editorCtx.statisticsComponentId = navigationIconUrl.id),
    deps.effectIconName()
  )
}

export function effectIconName(deps: EntityLabelsDeps) {
  const effectIconValueState = deps.editorCtx.selectedComponentId,
    statisticsEntityId = deps.editorCtx.statisticsEntityId,
    replaceIndex = deps.editorCtx.statisticsReplaceIndex,
    effectIconValue = deps.editorCtx.entities.find(
      (effectIconPreviewElementState: any) => effectIconPreviewElementState.entityId === statisticsEntityId,
    )
  if (!effectIconValueState || !statisticsEntityId || !effectIconValue) return
  const effectIconPreviewElement = deps.removedComponent()
  if (
    replaceIndex < 0 &&
    deps.collectEntityIds(effectIconPreviewElement).length >= deps.MAX_LIGHT_STATISTICS_ENTITIES
  ) {
    deps.showLightStatisticsMessage('每个统计控件最多添加 ' + deps.MAX_LIGHT_STATISTICS_ENTITIES + ' 个实体。', true)
    return
  }
  return deps
    .mutateDocument((effectIconPreviewElementValue: any) => {
      const effectIconPreviewElementConfig = findComponent(
        effectIconPreviewElementValue,
        effectIconValueState,
      )?.component
      if (!effectIconPreviewElementConfig || effectIconPreviewElementConfig.type !== 'light-statistics')
        return 'component-invalid'
      const orderEntries = deps.collectEntityIds(effectIconPreviewElementConfig),
        duplicateIndex = orderEntries.indexOf(statisticsEntityId)
      if (duplicateIndex >= 0 && duplicateIndex !== replaceIndex) return 'duplicate'
      const effectIconPreviewElementRef =
        replaceIndex >= 0 && replaceIndex < orderEntries.length ? orderEntries[replaceIndex] : ''
      if (!effectIconPreviewElementRef && orderEntries.length >= deps.MAX_LIGHT_STATISTICS_ENTITIES)
        return 'limit-reached'
      if (replaceIndex >= 0 && !effectIconPreviewElementRef) return 'component-invalid'
      effectIconPreviewElementRef
        ? orderEntries.splice(replaceIndex, 1, statisticsEntityId)
        : orderEntries.push(statisticsEntityId)
      const effectIconPreviewState = {
        ...(effectIconPreviewElementConfig.properties?.entityLabels || {}),
      }
      return (
        effectIconPreviewElementRef &&
          effectIconPreviewElementRef !== statisticsEntityId &&
          delete effectIconPreviewState[String(effectIconPreviewElementRef)],
        (effectIconPreviewState[statisticsEntityId] = deps.formatEntityLabel(effectIconValue)),
        (effectIconPreviewElementConfig.properties = {
          ...(effectIconPreviewElementConfig.properties || {}),
          entityIds: orderEntries,
          entityLabels: effectIconPreviewState,
        }),
        effectIconPreviewElementRef ? 'replaced' : 'added'
      )
    })
    .then((effectIconPreviewElementEntry: any) =>
      effectIconPreviewElementEntry === 'limit-reached'
        ? (deps.showLightStatisticsMessage(
            '每个统计控件最多添加 ' + deps.MAX_LIGHT_STATISTICS_ENTITIES + ' 个实体。',
            true,
          ),
          effectIconPreviewElementEntry)
        : effectIconPreviewElementEntry === 'duplicate'
          ? (deps.showLightStatisticsMessage('该实体已添加，请选择其它实体。', true), effectIconPreviewElementEntry)
          : effectIconPreviewElementEntry === 'component-invalid'
            ? (deps.showLightStatisticsMessage('当前统计控件已发生变化，请重新选择。', true),
              effectIconPreviewElementEntry)
            : ((effectIconPreviewElementEntry !== 'added' && effectIconPreviewElementEntry !== 'replaced') ||
                (deps.clearLightStatisticsSelection({
                  clearMessage: false,
                }),
                deps.showLightStatisticsMessage(
                  effectIconPreviewElementEntry === 'replaced' ? '已更换统计实体。' : '已加入统计列表。',
                )),
              effectIconPreviewElementEntry),
    )
}

export function removeLightStatisticsEntityAt(deps: EntityLabelsDeps, entityIndex: any) {
  const effectIconPreviewElementRecord = deps.editorCtx.selectedComponentId
  !effectIconPreviewElementRecord ||
    !Number.isInteger(entityIndex) ||
    entityIndex < 0 ||
    (deps.mutateDocument((effectIconPreviewElementName: any) => {
      const effectIconPreviewElementKey = findComponent(
        effectIconPreviewElementName,
        effectIconPreviewElementRecord,
      )?.component
      if (!effectIconPreviewElementKey || effectIconPreviewElementKey.type !== 'light-statistics') return
      const orderEntries = deps.collectEntityIds(effectIconPreviewElementKey),
        [removedEntityId] = orderEntries.splice(entityIndex, 1),
        effectIconPreviewCache = {
          ...(effectIconPreviewElementKey.properties?.entityLabels || {}),
        }
      removedEntityId && delete effectIconPreviewCache[String(removedEntityId)],
        (effectIconPreviewElementKey.properties = {
          ...(effectIconPreviewElementKey.properties || {}),
          entityIds: orderEntries,
          entityLabels: effectIconPreviewCache,
        })
    }),
    deps.clearLightStatisticsSelection())
}

export function renderLightStatisticsEntityList(deps: EntityLabelsDeps, component = deps.removedComponent()) {
  if (component?.type !== 'light-statistics') return
  const orderEntries = deps.collectEntityIds(component),
    effectIconPreviewElementPath = component.properties?.entityLabels || {}
  deps.lightStatisticsEntityCountElement.textContent = orderEntries.length + ' 个'
  const mappedItemsRecord = orderEntries.map((mappedItemsName, mappedItemsKey) => {
    const effectIconPreviewElementText =
        deps
          .resolveEntityCatalog('light-statistics')
          .find((effectIconNameState: any) => effectIconNameState.entityId === mappedItemsName) || null,
      entityStatus = deps.describeEntityState(mappedItemsName, effectIconPreviewElementText),
      effectIconPreviewElementElement = document.createElement('div')
    effectIconPreviewElementElement.className =
      'light-statistics-entity-row ' + entityStatus.tone + (effectIconPreviewElementText ? '' : ' missing')
    const effectIconPreviewElementPanel = document.createElement('div'),
      effectIconPreviewElementSection = document.createElement('strong')
    effectIconPreviewElementSection.textContent = effectIconPreviewElementText
      ? deps.formatEntityLabel(effectIconPreviewElementText)
      : effectIconPreviewElementPath[String(mappedItemsName)] || mappedItemsName
    const effectIconValueElement = document.createElement('small')
    ;(effectIconValueElement.textContent = mappedItemsName + ' · ' + entityStatus.label),
      effectIconPreviewElementPanel.append(effectIconPreviewElementSection, effectIconValueElement)
    const effectIconPreviewElementCard = domElement(document, 'span', 'light-statistics-entity-actions')
    const effectIconLabelElementElement = document.createElement('button')
    ;(effectIconLabelElementElement.type = 'button'),
      (effectIconLabelElementElement.dataset.lightStatisticsReplaceIndex = String(mappedItemsKey)),
      (effectIconLabelElementElement.textContent = '更换')
    const effectIconUrlElement = document.createElement('button')
    return (
      (effectIconUrlElement.type = 'button'),
      (effectIconUrlElement.dataset.lightStatisticsRemoveIndex = String(mappedItemsKey)),
      (effectIconUrlElement.textContent = '删除'),
      effectIconPreviewElementCard.append(effectIconLabelElementElement, effectIconUrlElement),
      effectIconPreviewElementElement.append(effectIconPreviewElementPanel, effectIconPreviewElementCard),
      effectIconPreviewElementElement
    )
  })
  deps.lightStatisticsEntityListElement.replaceChildren(...mappedItemsRecord)
}

export function flattenComponentTree(deps: EntityLabelsDeps, component: any, collected: any[] = []) {
  for (const effectIconLabelElementState of component || [])
    collected.push(effectIconLabelElementState),
      flattenComponentTree(deps, effectIconLabelElementState.children, collected)
  return collected
}

export function collectPageComponents(deps: EntityLabelsDeps, page = deps.currentPage()) {
  if (!page || !deps.editorCtx.activeProject?.document) return []
  const mappedItemById = new Map(
      (deps.editorCtx.activeProject.document.sharedComponents || []).map((mappedItemsPath: any) => [
        mappedItemsPath.id,
        mappedItemsPath,
      ]),
    ),
    mappedItemsText = (page.sharedComponentIds || [])
      .map((mappedItemsCount: any) => mappedItemById.get(mappedItemsCount))
      .filter(Boolean)
  return deps.flattenComponentTree([...(page.components || []), ...mappedItemsText])
}

export function findIconVisibilityVirtualEntity(deps: EntityLabelsDeps, page = deps.currentPage()) {
  return deps
    .collectPageComponents(page)
    .some((effectIconLabelElementValue) => effectIconLabelElementValue.type === 'icon-button-effect')
    ? [createIconVisibilityVirtualEntity(page?.path)]
    : []
}

export function resolveEntityCatalog(deps: EntityLabelsDeps, pageType = 'image') {
  return pageType === 'scene-mode'
    ? deps.editorCtx.entities
    : [...deps.editorCtx.entities, ...deps.findIconVisibilityVirtualEntity()]
}

export function registerOverflowScrollPreviewRow(
  deps: EntityLabelsDeps,
  effectIconLabelElementPanel: any,
  entityIds: any,
) {
  const iconButtonFollowsEntity = (Array.isArray(entityIds) ? entityIds : [entityIds]).filter(Boolean)
  for (const effectIconLabelElementSection of iconButtonFollowsEntity)
    effectIconLabelElementSection.dataset.overflowScrollPreview = 'true'
  effectIconLabelElementPanel &&
    iconButtonFollowsEntity.length &&
    ((effectIconLabelElementPanel.dataset.overflowScrollPreviewRow = 'true'),
    deps.scrollPreviewLabelsByRow.set(effectIconLabelElementPanel, iconButtonFollowsEntity))
}

export function resolveOverflowScrollPreviewContainer(deps: EntityLabelsDeps, element: any) {
  const effectIconLabelElementConfig = element.closest?.(deps.effectIconLabelSelector)
  if (effectIconLabelElementConfig) return effectIconLabelElementConfig
  const effectIconLabelElementRef = element.closest?.('[data-overflow-scroll-preview-row]')
  return deps.scrollPreviewLabelsByRow.get(effectIconLabelElementRef)?.[0] || null
}

export function findEnclosingScrollPreviewRow(_deps: EntityLabelsDeps, element: any) {
  return element?.closest?.('[data-overflow-scroll-preview-row]') || element
}

export function stopOverflowScrollAnimation(deps: EntityLabelsDeps, effectIconLabelElementCard: any) {
  const effectIconLabelElement = deps.effectIconLabelElementById.get(effectIconLabelElementCard)
  effectIconLabelElement &&
    (window.clearTimeout(effectIconLabelElement.timer),
    window.cancelAnimationFrame(effectIconLabelElement.frame),
    deps.effectIconLabelElementById.delete(effectIconLabelElementCard)),
    (effectIconLabelElementCard.scrollLeft = 0),
    effectIconLabelElementCard.classList.remove('hover-scrolling')
}

export function ensureInspectorPickerValueSpan(deps: EntityLabelsDeps, effectIconUrlElementElement: any) {
  if (!effectIconUrlElementElement) return null
  let effectIconUrl = effectIconUrlElementElement.querySelector('.inspector-picker-value')
  return (
    effectIconUrl ||
      ((effectIconUrl = document.createElement('span')),
      (effectIconUrl.className = 'inspector-picker-value'),
      (effectIconUrl.textContent = effectIconUrlElementElement.textContent.trim()),
      effectIconUrlElementElement.replaceChildren(effectIconUrl)),
    deps.registerOverflowScrollPreviewRow(effectIconUrlElementElement, effectIconUrl),
    effectIconUrl
  )
}

export function setPickerButtonLabel(
  deps: EntityLabelsDeps,
  triggerButton: any,
  label: any,
  renderIconButtonIconPreview = '',
) {
  const fallbackResult = deps.ensureInspectorPickerValueSpan(triggerButton)
  fallbackResult &&
    ((fallbackResult.textContent = label),
    (fallbackResult.title = renderIconButtonIconPreview || label),
    (triggerButton.title = renderIconButtonIconPreview || label))
}

/* 实体选项列表（弹窗模块 / 弹窗动作共用同一套「主按钮 + 名称行 + id 行」结构） */

interface EntityOptionListEntity {
  entityId: string
}

interface EntityOptionListDeps<T extends EntityOptionListEntity> {
  describeEntityDomain: (entity: T) => string
  formatEntityLabel: (entity: T) => string
  registerOverflowScrollPreviewRow: (button: HTMLElement, nameLine: HTMLElement) => void
}

interface EntityOptionListOptions<T extends EntityOptionListEntity> {
  selectedId: T['entityId']
  datasetKey: 'popupModuleEntityId' | 'popupActionEntityId'
  deps: EntityOptionListDeps<T>
}

export function renderEntityOptionButtons<T extends EntityOptionListEntity>(
  container: HTMLElement,
  items: readonly T[],
  { selectedId, datasetKey, deps }: EntityOptionListOptions<T>,
) {
  container.replaceChildren(
    ...items.map((entity) => {
      const button = document.createElement('button')
      ;(button.type = 'button'),
        (button.className = 'inspector-entity-option' + (entity.entityId === selectedId ? ' selected' : '')),
        (button.dataset[datasetKey] = entity.entityId),
        button.setAttribute('role', 'option'),
        button.setAttribute('aria-selected', String(entity.entityId === selectedId))
      const content = domElement(document, 'span', 'inspector-entity-option-content')
      const nameLine = document.createElement('span')
      ;(nameLine.className = 'inspector-entity-option-line inspector-entity-name-line'),
        (nameLine.textContent = '[' + deps.describeEntityDomain(entity) + '] ' + deps.formatEntityLabel(entity))
      const idLine = document.createElement('span')
      return (
        (idLine.className = 'inspector-entity-option-line inspector-entity-id'),
        (idLine.textContent = entity.entityId),
        content.append(nameLine, idLine),
        deps.registerOverflowScrollPreviewRow(button, nameLine),
        button.append(content),
        button
      )
    }),
  )
}

/**
 * 情景弹窗编辑器接线：把编辑器宿主的 `pickEntity` / `pickIcon`
 * 接到主编辑器已有的分页选择器上，避免再实现一套选择器。
 *
 * 依赖袋由 `boot.ts` 的 `copyBackupPickersDeps` 提供（键名与
 * `copy-backup-pickers.ts` 的 `CopyBackupPickersDeps` 保持一致）。
 */

const ENTITY_PICKER_HINT = '推荐去 HA 复制实体 ID，粘贴搜索。可精准选择。'

export function openScenePopupEntityPicker(
  deps: any,
  triggerButton: HTMLElement,
  currentEntityId: string,
  onPick: (entityId: string) => void,
) {
  const selectedEntity = deps.resolveEntityCatalog?.('scene-mode') ? undefined : undefined
  void selectedEntity
  triggerButton.setAttribute('disabled', 'true')
  try {
    deps.renderCopyBackupDialog({
      kind: 'entity',
      title: '选择实体',
      subtitle: '情景模式 · ' + (deps.entityPickerHintText || ENTITY_PICKER_HINT),
      searchPlaceholder: '搜索实体名称或 ID',
      triggerButton,
      pageSize: EDITOR_PICKER_PAGE_SIZES.entity,
      selectedText: currentEntityId || '不使用实体',
      emptyText: '没有匹配的实体',
      itemClass: 'entity-list',
      getPage({ query: entityQuery, page: entityPage }: any) {
        return editorEntityPickerPage(deps.editorEntityMatches('scene-mode', entityQuery), entityPage, null)
      },
      renderLeadingItems: () => [],
      renderSelectedContent: () => [
        deps.createEditorPickerCurrentEntity(
          deps.editorCtx.entities.find((candidateEntity: any) => candidateEntity.entityId === currentEntityId),
        ),
      ],
      renderSelectedActions: () => [deps.createEditorEntityPickerOption('不使用实体', !currentEntityId)],
      renderItem: (candidateEntity: any) => deps.createIconPickerOption(candidateEntity, currentEntityId),
      onSelect: (pickedEntityId: any) => onPick?.(pickedEntityId),
    })
  } finally {
    triggerButton.removeAttribute('disabled')
  }
}

export function openScenePopupIconPicker(
  deps: any,
  triggerButton: HTMLElement,
  currentIcon: string,
  onPick: (icon: string) => void,
) {
  const clearLabel = '不使用图标'
  triggerButton.setAttribute('disabled', 'true')
  try {
    deps.renderCopyBackupDialog({
      kind: 'icon',
      title: '选择情景图标',
      searchPlaceholder: '搜索图标名称',
      triggerButton,
      pageSize: EDITOR_PICKER_PAGE_SIZES.icon,
      selectedText: '',
      emptyText: '没有匹配的图标',
      itemClass: 'icon-grid',
      async getPage({ query: iconQuery, page: iconPage, pageSize }: any) {
        const iconOffset = (iconPage - 1) * pageSize
        const iconPayload = await deps.requestJson(
          '/icons?query=' + encodeURIComponent(iconQuery) + '&limit=' + pageSize + '&offset=' + iconOffset,
        )
        return { items: iconPayload.items || [], total: Number(iconPayload.total) || 0 }
      },
      renderLeadingItems: () => [],
      renderSelectedActions: () => [
        deps.createIconPickerClearOption(currentIcon, clearLabel),
        deps.createEditorEntityPickerOption(clearLabel, !currentIcon),
      ],
      renderItem: (iconEntry: any) => {
        const iconOptionElement = deps.createIconPickerClearOptionState(iconEntry, currentIcon, 'editorPickerValue')
        iconOptionElement.dataset.editorPickerValue = iconEntry.name
        return iconOptionElement
      },
      onSelect: (pickedIcon: any) => onPick?.(pickedIcon),
    })
  } finally {
    triggerButton.removeAttribute('disabled')
  }
}
