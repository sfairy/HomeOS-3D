/** 独立动作编辑器（上游 `independent-actions.js` 对应的检查器与配置弹窗）。
 *
 * 三个部分：
 * 1. `createScriptActionsInspector`：检查器底部「独立动作」区块（点按 / 双击 / 长按）；
 * 2. `pickIndependentAction`：带分类工具栏的分页实体选择器；
 * 3. `configureActionTarget`：动作分类 + 参数表单弹窗，保存前用 `validateTarget` 校验。
 */
import {
  ACTION_KINDS,
  actionDomain,
  gestureTarget,
  validateTarget,
  type ActionOptions,
  type ActionTarget,
} from '../shared/independent-actions'
import { SCRIPT_GESTURES, supportsScriptActions } from '../shared/script-actions'
import {
  EDITOR_PICKER_PAGE_SIZES,
  editorEntityPickerInitialPage,
  editorEntityPickerPage,
} from '../shared/picker/editor-picker-pagination'

export const ACTION_CATEGORIES: Record<string, string> = {
  all: '全部',
  script: '脚本',
  scene: '场景',
  automation: '自动化',
  helper: '辅助元素',
  device: '开关与按钮',
}

export function actionCategoryForDomain(domain: string): string {
  if (['script', 'scene', 'automation'].includes(domain)) return domain
  if (['switch', 'button'].includes(domain)) return 'device'
  return 'helper'
}

export interface IndependentActionEditorDeps {
  renderCopyBackupDialog: (payload: any) => any
  requestJson: (path: string, options?: any) => Promise<any>
  getEntities: () => any[]
  /** 把实体记录转成展示名（解析不到时回退到实体 ID）。 */
  entityName: (entity: any) => string
  /** 检查器实体选项（本地 `createEditorEntityPickerOption` 的包装）。 */
  createEntityOption: (entity: any, currentEntityId: string) => HTMLElement
  /** 选择器「清除独立动作」行（本地 `editorPickerClearAction` 的包装）。 */
  createClearAction: (label: string, selected: boolean) => HTMLElement
  onError?: (error: any) => void
  document?: Document
}

export type ScriptActionsInspectorSync = (owner: any) => void

/** 检查器里的「独立动作」区块控制器：`sync(owner)` 负责显隐与按钮文案。 */
export function createScriptActionsInspector(
  container: HTMLElement,
  {
    pick,
    nameOf,
  }: {
    pick: (triggerButton: HTMLButtonElement, trigger: string) => void
    nameOf: (entityId: string) => string
  },
): ScriptActionsInspectorSync {
  const inspectorDocument = container.ownerDocument || document
  const createElement = (tagName: string, className = '', textContent = '') => {
    const element = inspectorDocument.createElement(tagName)
    element.className = className
    element.textContent = textContent
    return element
  }
  const createButton = (textContent: string, onClick: () => void) => {
    const button = inspectorDocument.createElement('button')
    button.type = 'button'
    button.textContent = textContent
    button.addEventListener('click', onClick)
    return button
  }

  const section = createElement('section', 'inspector-section script-actions')
  section.hidden = true
  section.append(createElement('h3', '', '独立动作'))
  const rows = Object.entries(SCRIPT_GESTURES).map(([trigger, label]) => {
    const row = createElement('div')
    const triggerButton = createButton('', () => pick(triggerButton, trigger))
    triggerButton.dataset.scriptTrigger = trigger
    row.append(createElement('span', '', label), triggerButton)
    section.append(row)
    return { triggerButton, trigger, label }
  })
  section.append(createElement('p', '', '仅替换所选手势。清除后恢复原操作，控件仍显示原实体状态。'))

  return (owner: any) => {
    section.hidden = !supportsScriptActions(owner)
    if (section.hidden) return
    if (section !== container.lastElementChild) container.append(section)
    for (const { triggerButton, trigger, label } of rows) {
      const target = gestureTarget(owner, trigger)
      const boundEntityId = target?.entityId || ''
      const operationLabel = ACTION_KINDS[actionDomain(boundEntityId)]?.[1]?.[target?.operation || '']
      triggerButton.textContent = boundEntityId
        ? (operationLabel || '需重新设置') + ' · ' + (nameOf(boundEntityId) || boundEntityId)
        : '选择动作'
      triggerButton.title = boundEntityId || '选择动作'
      triggerButton.classList.toggle('active', !!boundEntityId)
      triggerButton.setAttribute('aria-label', label + '，' + triggerButton.textContent)
    }
  }
}

function createElementFrom(doc: Document, tagName: string, className = '', textContent = '') {
  const element = doc.createElement(tagName)
  element.className = className
  if (textContent) element.textContent = textContent
  return element
}

function createButtonFrom(doc: Document, textContent: string, onClick: () => void) {
  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = textContent
  button.addEventListener('click', onClick)
  return button
}

/** 动作参数表单构建器（与上游 `RF` 同口径）。`container` 会被清空并写入字段。 */
export function buildActionParams(
  container: HTMLElement,
  domain: string,
  operation: string,
  currentData: Record<string, any>,
  options: ActionOptions,
): () => Record<string, any> {
  const paramsDocument = container.ownerDocument || document
  container.replaceChildren()
  const addField = (labelText: string, inputType: string, value: any = '') => {
    const label = createElementFrom(paramsDocument, 'label', '', labelText)
    const input = paramsDocument.createElement('input')
    input.type = inputType
    input.value = value == null ? '' : String(value)
    label.append(input)
    container.append(label)
    return input as HTMLInputElement
  }
  const addHint = (text: string) => container.append(createElementFrom(paramsDocument, 'p', '', text))

  if (domain === 'automation' && ['trigger', 'turn_off'].includes(operation)) {
    const isTrigger = operation === 'trigger'
    const checkbox = addField(isTrigger ? '检查自动化条件' : '同时停止正在执行的动作', 'checkbox')
    checkbox.checked = isTrigger ? currentData.skip_condition !== true : currentData.stop_actions === true
    isTrigger && addHint('手动执行不会产生原触发器数据。关闭检查后会跳过自动化条件。')
    return () => (isTrigger ? { skip_condition: !checkbox.checked } : { stop_actions: checkbox.checked })
  }
  if (operation === 'set_value') {
    const isText = domain === 'input_text'
    const input = addField(isText ? '目标文本' : '目标数值', 'text', currentData.value)
    const minimum = options.min ?? options.minimum
    const maximum = options.max ?? options.maximum
    if (isText) {
      input.autocomplete = 'off'
      addHint('文本会保存在仪表盘配置中，请勿填写密码或密钥。')
    } else input.inputMode = 'decimal'
    if (minimum != null || maximum != null) {
      addHint((isText ? '字数' : '数值') + '范围 ' + (minimum ?? '不限') + ' 至 ' + (maximum ?? '不限'))
    }
    return () => {
      if (isText) return { value: input.value }
      const trimmedValue = input.value.trim()
      return {
        value: /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmedValue) ? Number(trimmedValue) : NaN,
      }
    }
  }
  if (operation === 'select_option') {
    if (!Array.isArray(options.options) || !options.options.length) {
      throw new Error('实体暂无可用选项。')
    }
    const label = createElementFrom(paramsDocument, 'label', '', '目标选项')
    const select = paramsDocument.createElement('select')
    select.append(new Option('请选择', ''), ...options.options.map((option) => new Option(option, option)))
    select.value = currentData.option || ''
    label.append(select)
    container.append(label)
    return () => ({ option: select.value })
  }
  if (operation === 'set_datetime') {
    const dateInput = options.has_date
      ? addField('日期', 'date', currentData.date || currentData.datetime?.slice(0, 10))
      : null
    const timeInput = options.has_time
      ? addField('时间', 'time', currentData.time || currentData.datetime?.slice(11))
      : null
    if (timeInput) timeInput.step = '1'
    if (!dateInput && !timeInput) throw new Error('无法确认该实体支持的日期或时间。')
    return () => {
      const normalizedTime = timeInput && (timeInput.value.length === 5 ? timeInput.value + ':00' : timeInput.value)
      return dateInput && timeInput
        ? { datetime: dateInput.value + ' ' + normalizedTime }
        : dateInput
          ? { date: dateInput.value }
          : { time: normalizedTime }
    }
  }
  if (operation === 'start') {
    const durationInput = addField('时长（秒，可选）', 'text', currentData.duration)
    durationInput.inputMode = 'numeric'
    addHint('留空时使用定时器默认时长，暂停后则继续剩余时间。')
    return () => (durationInput.value.trim() ? { duration: Number(durationInput.value) } : {})
  }
  if (domain === 'automation' && operation === 'toggle') {
    addHint('停用时允许正在执行的动作完成。')
  }
  if (operation === 'finish') {
    addHint('立即结束，会触发定时器完成事件。')
  }
  return () => ({})
}

export interface ConfigureActionTargetArgs {
  targetButton: HTMLElement
  entityId: string
  name: string
  current: ActionTarget | null
  isCurrent: () => boolean
  save: (target: ActionTarget) => void
  loadAttributes: (entityId: string, signal: AbortSignal) => Promise<ActionOptions>
  onError?: (error: any) => void
  document?: Document
}

/** 打开动作配置弹窗；单操作实体（脚本 / 场景 / 按钮等）直接保存不弹窗。 */
export function configureActionTarget({
  targetButton,
  entityId,
  name,
  current,
  isCurrent,
  save,
  loadAttributes,
  onError,
  document: targetDocument,
}: ConfigureActionTargetArgs): void {
  const domain = actionDomain(entityId)
  if (!domain || !isCurrent()) return
  const [domainLabel, operations] = ACTION_KINDS[domain]
  const operationKeys = Object.keys(operations)
  if (operationKeys.length === 1 && ['turn_on', 'press'].includes(operationKeys[0])) {
    save({ entityId, operation: operationKeys[0], data: {} })
    return
  }
  const doc = targetDocument || targetButton.ownerDocument || document
  const currentTarget = current?.entityId === entityId ? current : null
  let selectedOperation = currentTarget?.operation || operationKeys[0]
  let paramsBuilder: (() => Record<string, any>) | null = null
  let actionOptions: ActionOptions = {}
  let selectionGeneration = 0

  const dialog = createElementFrom(doc, 'dialog', 'settings-dialog independent-dialog') as HTMLDialogElement
  dialog.setAttribute('aria-label', '设置独立动作')
  const card = createElementFrom(doc, 'div', 'independent-card')
  const categories = createElementFrom(doc, 'div', 'independent-categories')
  const paramsContainer = createElementFrom(doc, 'div', 'independent-params')
  const errorLine = createElementFrom(doc, 'p', 'independent-error')
  errorLine.setAttribute('role', 'alert')
  const footer = createElementFrom(doc, 'div', 'independent-footer')
  const abortController = new AbortController()

  const confirmButton = createButtonFrom(doc, '确定', () => {
    try {
      if (!paramsBuilder || !isCurrent()) {
        throw new Error('控件或 HA 来源已变化，请重新选择。')
      }
      const target: ActionTarget = { entityId, operation: selectedOperation, data: paramsBuilder() }
      validateTarget(target, actionOptions)
      save(target)
      dialog.close()
    } catch (error: any) {
      errorLine.textContent = error?.message || '保存失败'
    }
  })
  confirmButton.className = 'primary'
  footer.append(
    createButtonFrom(doc, '取消', () => dialog.close()),
    confirmButton,
  )

  async function selectOperation(operation: string) {
    const generation = ++selectionGeneration
    selectedOperation = operation
    paramsBuilder = null
    confirmButton.disabled = true
    paramsContainer.replaceChildren()
    errorLine.textContent = ''
    for (const categoryButton of categories.children) {
      categoryButton.setAttribute(
        'aria-pressed',
        String((categoryButton as HTMLElement).dataset.operation === operation),
      )
    }
    try {
      if (['set_value', 'select_option', 'set_datetime'].includes(operation)) {
        paramsContainer.append(createElementFrom(doc, 'p', '', '正在读取可用参数…'))
        const loaded = await loadAttributes(entityId, abortController.signal)
        if (generation !== selectionGeneration || !dialog.open) return
        actionOptions = loaded || {}
        if (actionOptions.mode === 'password') {
          throw new Error('密码型辅助文本不支持保存到仪表盘。')
        }
      }
      const initialData = currentTarget?.operation === operation ? currentTarget.data || {} : {}
      paramsBuilder = buildActionParams(paramsContainer, domain, operation, initialData, actionOptions)
      confirmButton.disabled = false
    } catch (error: any) {
      if (generation !== selectionGeneration || !dialog.open) return
      paramsContainer.replaceChildren()
      errorLine.textContent = error?.message || '读取失败，请重新选择。'
      onError?.(error)
    }
  }

  for (const [operation, operationLabel] of Object.entries(operations)) {
    const categoryButton = createButtonFrom(doc, operationLabel, () => selectOperation(operation))
    categoryButton.dataset.operation = operation
    categories.append(categoryButton)
  }
  card.append(
    createElementFrom(doc, 'h3', '', domainLabel + ' · ' + name),
    createElementFrom(doc, 'p', '', entityId),
    categories,
    paramsContainer,
    errorLine,
    footer,
  )
  dialog.append(card)
  dialog.addEventListener(
    'close',
    () => {
      abortController.abort()
      dialog.remove()
      targetButton.isConnected && targetButton.focus({ preventScroll: true })
    },
    { once: true },
  )
  doc.body.append(dialog)
  dialog.showModal()
  void selectOperation(selectedOperation)
}

/** 打开分页实体选择器，选中后进入动作配置。 */
export function pickIndependentAction(
  deps: IndependentActionEditorDeps,
  {
    button,
    trigger,
    current,
    isCurrent,
    save,
  }: {
    button: HTMLElement
    trigger: string
    current: ActionTarget | null
    isCurrent: () => boolean
    save: (target: ActionTarget | null) => void
  },
): void {
  if (!Object.hasOwn(SCRIPT_GESTURES, trigger)) return
  const dialogDocument = deps.document || button.ownerDocument || document
  const availableEntities = deps
    .getEntities()
    .filter(
      (entity: any) =>
        entity &&
        !entity.virtual &&
        !entity.disabledBy &&
        entity.status !== 'disabled' &&
        !!actionDomain(entity.entityId),
    )
  const initialCategory = current?.entityId ? actionCategoryForDomain(actionDomain(current.entityId)) : 'all'
  let selectedCategory = initialCategory
  const entitiesInCategory = () =>
    selectedCategory === 'all'
      ? availableEntities
      : availableEntities.filter(
          (entity: any) => actionCategoryForDomain(actionDomain(entity.entityId)) === selectedCategory,
        )
  const displayName = (entity: any) => deps.entityName(entity) || entity.entityId

  deps.renderCopyBackupDialog({
    kind: 'entity',
    title: SCRIPT_GESTURES[trigger as keyof typeof SCRIPT_GESTURES] + ' · 独立动作',
    subtitle: '选择执行目标，原有设备绑定保持不变。',
    searchPlaceholder: '搜索名称或实体 ID',
    triggerButton: button,
    pageSize: EDITOR_PICKER_PAGE_SIZES.entity,
    initialPage: editorEntityPickerInitialPage(
      entitiesInCategory().findIndex((entity: any) => entity.entityId === current?.entityId),
      null,
    ),
    selectedText: current?.entityId || '使用原操作',
    emptyText: '没有匹配的可操作实体',
    itemClass: 'entity-list',
    buildToolbar({ toolbar, controller }: any) {
      const categoryGroup = createElementFrom(dialogDocument, 'div', 'independent-categories')
      for (const [categoryKey, categoryLabel] of Object.entries(ACTION_CATEGORIES)) {
        const categoryButton = createButtonFrom(dialogDocument, categoryLabel, () => {
          selectedCategory = categoryKey
          for (const sibling of categoryGroup.children) {
            sibling.setAttribute('aria-pressed', String(sibling === categoryButton))
          }
          const searchInput = toolbar
            .closest?.('dialog')
            ?.querySelector?.('input[type="search"]') as HTMLInputElement | null
          if (searchInput?.value) {
            searchInput.value = ''
            searchInput.dispatchEvent(new Event('input', { bubbles: true }))
          }
          controller.refresh({ resetPage: true })
        })
        categoryButton.dataset.actionCategory = categoryKey
        categoryButton.setAttribute('aria-pressed', String(categoryKey === selectedCategory))
        categoryGroup.append(categoryButton)
      }
      toolbar.append(categoryGroup)
    },
    getPage({ query, page }: { query: string; page: number }) {
      const normalizedQuery = String(query || '')
        .trim()
        .toLowerCase()
      const filtered = entitiesInCategory().filter((entity: any) => {
        if (!normalizedQuery) return true
        const domainLabel = ACTION_KINDS[actionDomain(entity.entityId)][0]
        return (displayName(entity) + ' ' + entity.entityId + ' ' + domainLabel).toLowerCase().includes(normalizedQuery)
      })
      return editorEntityPickerPage(filtered, page, null)
    },
    renderSelectedActions: () => [deps.createClearAction('清除独立动作', !current)],
    renderItem: (entity: any) => deps.createEntityOption(entity, current?.entityId || ''),
    onSelect(pickedEntityId: any) {
      if (!isCurrent()) return
      if (!pickedEntityId) {
        save(null)
        return
      }
      const pickedEntity = availableEntities.find((entity: any) => entity.entityId === pickedEntityId)
      if (!pickedEntity) {
        deps.onError?.(new Error('实体已变化，请重新选择。'))
        return
      }
      configureActionTarget({
        targetButton: button,
        entityId: pickedEntityId,
        name: displayName(pickedEntity),
        current: current?.entityId === pickedEntityId ? current : null,
        isCurrent,
        save,
        loadAttributes: (entityId, signal) =>
          deps.requestJson('/ha/action-options?entity_id=' + encodeURIComponent(entityId), { signal }),
        onError: deps.onError,
        document: dialogDocument,
      })
    },
  })
}
