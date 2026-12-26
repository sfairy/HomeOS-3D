/** 状态文本的 `data-save-state`：样式与自动化走查都按它区分。 */
type ConfigurationFeedbackState = 'dirty' | 'saving' | 'saved' | 'error'

interface ConfigurationFeedbackOptions {
  /** 当前待保存数据的快照读取器（要能被 `JSON.stringify` 序列化）。 */
  read: () => unknown
  /** 状态文本节点（调用方负责放进弹窗头部）。 */
  status: HTMLElement
  /** 创建 dialog / button 用的文档。 */
  document: Document
  /** 已保存且无新修改时的提示语。 */
  savedMessage?: string
}

interface ConfigurationFeedback {
  readonly dirty: boolean
  readonly saving: boolean
  /** 数据被改过：之后按「已改动」口径判断脏。 */
  changed(): void
  /** 批量应用之后的状态行（上游 `已应用到 N 个目标，待保存配置`）。与 `changed()` 的区别只有文案：同样把数据标脏，否则「改了一半直接退出」的拦截会失效。 */
  applied(statusText: string): void
  /** 外部数据换了基线（未改动过时才重取基线）。 */
  refresh(): void
  /** 进入保存：先把快照拷出来，保存成功后把它当作新基线。 */
  capture<T = unknown>(): T
  /** 保存成功：`savedSnapshot` 成为新基线。 */
  saved(savedSnapshot: unknown): void
  /** 保存/应用失败：只提示，不改变脏状态。 */
  failed(error: unknown): void
  /** 直接写状态文本（不使用保存状态机语义时）。 */
  message(text: string, state?: ConfigurationFeedbackState): void
  /** 请求退出：脏时弹三出口，保存按钮走 `save`。 */
  requestClose(proceed: () => void, save: () => Promise<unknown>): void
  dispose(): void
}

function errorMessageOf(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error)
    return String((error as { message?: unknown }).message ?? '')
  return String(error ?? '')
}

export function createConfigurationFeedback({
  read,
  status,
  document: ownerDocument,
  savedMessage = '配置已应用，请保存仪表盘。',
}: ConfigurationFeedbackOptions): ConfigurationFeedback {
  let baselineSnapshot = JSON.stringify(read()),
    isTouched = false,
    hasSavedOnce = false,
    isSaving = false,
    isDisposed = false,
    unsavedDialogElement: HTMLDialogElement | null = null

  const snapshotOf = () => JSON.stringify(read())

  const isDirty = () => isTouched && snapshotOf() !== baselineSnapshot

  const setMessage = (text: string, state: ConfigurationFeedbackState = 'dirty') => {
    if (isDisposed) return
    status.textContent = text
    status.hidden = !text
    status.setAttribute('data-save-state', state)
  }

  const refreshStatus = () => {
    if (isSaving) setMessage('正在应用配置…', 'saving')
    else if (isDirty())
      setMessage(hasSavedOnce ? '配置已应用，另有新修改未保存。' : '有未保存的修改，请保存配置。', 'dirty')
    else setMessage(hasSavedOnce ? savedMessage : '', 'saved')
  }

  const closeUnsavedDialog = () => {
    unsavedDialogElement?.close()
    unsavedDialogElement?.remove()
    unsavedDialogElement = null
  }

  const create = (tagName: string, textContent = '', className = ''): HTMLElement => {
    const node = ownerDocument.createElement(tagName)
    node.textContent = textContent
    node.className = className
    return node
  }

  return {
    get dirty() {
      return isDirty()
    },
    get saving() {
      return isSaving
    },
    changed() {
      isTouched = true
      refreshStatus()
    },
    applied(statusText: string) {
      isTouched = true
      setMessage(statusText, 'dirty')
    },
    refresh() {
      if (!isTouched && !hasSavedOnce) baselineSnapshot = snapshotOf()
      refreshStatus()
    },
    capture<T = unknown>(): T {
      const snapshot = structuredClone(read()) as T
      isSaving = true
      refreshStatus()
      return snapshot
    },
    saved(savedSnapshot: unknown) {
      if (isDisposed) return
      baselineSnapshot = JSON.stringify(savedSnapshot)
      isTouched = true
      hasSavedOnce = true
      isSaving = false
      refreshStatus()
    },
    failed(error: unknown) {
      isSaving = false
      setMessage(errorMessageOf(error), 'error')
    },
    message: setMessage,
    requestClose(proceed: () => void, save: () => Promise<unknown>) {
      if (isDisposed || unsavedDialogElement) return
      if (isSaving) {
        setMessage('配置正在应用，请完成后再退出。', 'saving')
        return
      }
      if (!isDirty()) {
        proceed()
        return
      }
      const dialogElement = create('dialog', '', 'settings-dialog i3d-unsaved-dialog') as HTMLDialogElement
      unsavedDialogElement = dialogElement
      dialogElement.setAttribute('aria-label', '尚有未保存的修改')
      const mainElement = create('div', '', 'native-confirm-main')
      const iconElement = create('div', '', 'native-confirm-icon is-danger')
      iconElement.setAttribute('aria-hidden', 'true')
      iconElement.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>'
      const copyElement = create('div', '', 'native-confirm-copy')
      const headingElement = create('h3', '尚有未保存的修改')
      headingElement.className = 'hos-modal-title'
      const noteElement = create('p', '退出会放弃本窗口尚未保存的修改。已应用的配置不会撤销。')
      copyElement.append(headingElement, noteElement)
      const closeButton = create('button', '×', 'native-confirm-close') as HTMLButtonElement
      closeButton.type = 'button'
      closeButton.setAttribute('aria-label', '继续编辑')
      closeButton.addEventListener('click', closeUnsavedDialog)
      mainElement.append(iconElement, copyElement, closeButton)
      const actionsElement = create('div', '', 'dialog-actions hos-modal-footer'),
        actionButtons: HTMLButtonElement[] = []
      const addAction = (label: string, handleClick: () => void) => {
        const actionButton = create('button', label) as HTMLButtonElement
        actionButton.type = 'button'
        actionButton.className = 'hos-modal-btn hos-modal-btn--ghost'
        actionButton.addEventListener('click', handleClick)
        actionsElement.append(actionButton)
        actionButtons.push(actionButton)
        return actionButton
      }
      addAction('继续编辑', closeUnsavedDialog)
      const discardAndExitButton = addAction('放弃修改并退出', () => {
        closeUnsavedDialog()
        proceed()
      })
      discardAndExitButton.className = 'hos-modal-btn hos-modal-btn--danger'
      const saveAndExitButton = addAction('保存配置并退出', async () => {
        if (saveAndExitButton.disabled) return
        for (const actionButton of actionButtons) actionButton.disabled = true
        try {
          await save()
          if (isDisposed || unsavedDialogElement !== dialogElement) return
          closeUnsavedDialog()
          if (!isSaving && !isDirty()) proceed()
        } catch (saveError) {
          if (isDisposed || unsavedDialogElement !== dialogElement) return
          isSaving = false
          closeUnsavedDialog()
          setMessage(errorMessageOf(saveError), 'error')
        }
      })
      saveAndExitButton.className = 'hos-modal-btn hos-modal-btn--primary primary'
      dialogElement.append(mainElement, actionsElement)
      dialogElement.addEventListener('cancel', (cancelEvent: Event) => {
        // `cancel` 会继续冒泡到外层弹窗（配置/安防编辑器本身也是一个 dialog），不拦住就会「关掉未保存提示的同时把整个配置弹窗一起关了」。
        cancelEvent.preventDefault()
        cancelEvent.stopPropagation()
        if (!isSaving) closeUnsavedDialog()
      })
      ownerDocument.body.append(dialogElement)
      dialogElement.showModal()
    },
    dispose() {
      if (isDisposed) return
      isDisposed = true
      closeUnsavedDialog()
    },
  }
}
