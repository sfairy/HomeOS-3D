/**
 * 开门器 / 开窗器配置段的共用拼装。
 *
 * 两边文案不同、预览回调不同，但「动画来源 / 估算 / 行程 / 开度 / 预览」骨架相同；
 * 抽到这里避免两份拷贝漂移。门专属的开关方式仍留在 door-opener-section。
 */

export type OpenerEditorChrome = {
  createElement: <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ) => HTMLElementTagNameMap[K]
  createButton: (label: string, onClick: () => unknown) => HTMLButtonElement
}

export type OpenerSectionChrome = {
  editorHost: OpenerEditorChrome
  createConfigRow: (parentSectionElement: HTMLElement) => HTMLElement
  createSelectRow: (...args: unknown[]) => HTMLSelectElement
  createNumberRow: (...args: unknown[]) => HTMLInputElement
  refreshEditorPreview: (markChanged?: boolean) => unknown
  renderPanel: () => unknown
}

export type OpenerMotionFields = {
  id?: string
  motionSource?: string
  estimateMotion?: boolean
  travelSeconds?: number
  openPercent?: number
}

/** 首行说明：已有接触传感器时列名字，否则给「可单独使用」文案。 */
export function contactPresenceNote(
  contacts: ReadonlyArray<{ label?: string }>,
  copy: { empty: string; namedPrefix: string; unnamed: string; suffix: string },
): string {
  if (!contacts.length) return copy.empty
  const names = contacts.map((contact) => String(contact.label || '').trim()).filter(Boolean)
  return (names.length ? copy.namedPrefix + names.join('、') + '。' : copy.unnamed) + copy.suffix
}

/** 动画来源三选一（auto / opener / contact）。 */
export function appendMotionSourceSelect(
  deps: OpenerSectionChrome,
  settingsRow: HTMLElement,
  item: OpenerMotionFields,
  options: [string, string][],
): void {
  deps.createSelectRow(
    settingsRow,
    '动画来源',
    options,
    ['auto', 'opener', 'contact'].includes(String(item.motionSource)) ? item.motionSource : 'auto',
    (pickedMotionSource: unknown) => {
      item.motionSource = String(pickedMotionSource)
      deps.refreshEditorPreview()
      deps.renderPanel()
    },
  )
}

/** 全行程时间 + 最大显示开度。 */
export function appendTravelAndOpenPercent(
  deps: OpenerSectionChrome,
  settingsRow: HTMLElement,
  item: OpenerMotionFields,
): void {
  deps.createNumberRow(
    settingsRow,
    '全行程时间（秒）',
    Number.isFinite(item.travelSeconds) ? item.travelSeconds : 20,
    5,
    180,
    1,
    (pickedTravelSeconds: unknown) => {
      item.travelSeconds = Number(pickedTravelSeconds)
      deps.refreshEditorPreview()
    },
  )
  deps.createNumberRow(
    settingsRow,
    '最大显示开度（%）',
    Number.isFinite(item.openPercent) ? item.openPercent : 100,
    0,
    100,
    1,
    (pickedOpenPercent: unknown) => {
      item.openPercent = Number(pickedOpenPercent)
      deps.refreshEditorPreview()
    },
  )
}

/**
 * 「无位置回报时显示估算动画」；`motionSource=contact` 且本层无接触传感器时提示保留姿态。
 * `trailingHint` 给门点动型补一句说明。
 */
export function appendEstimateMotionRow(
  deps: OpenerSectionChrome,
  sectionElement: HTMLElement,
  item: OpenerMotionFields,
  options: { hasContactOnFloor: boolean; missingContactNote: string; trailingHint?: string },
): void {
  const { editorHost, createConfigRow } = deps
  if (item.motionSource === 'contact' && !options.hasContactOnFloor)
    sectionElement.append(editorHost.createElement('p', 'i3d-note', options.missingContactNote))
  const estimateMotionRow = createConfigRow(sectionElement),
    estimateMotionInput = editorHost.createElement('input')
  estimateMotionInput.type = 'checkbox'
  estimateMotionInput.checked = item.estimateMotion !== false
  estimateMotionInput.onchange = () => {
    item.estimateMotion = estimateMotionInput.checked
    deps.refreshEditorPreview()
    deps.renderPanel()
  }
  estimateMotionRow.append(editorHost.createElement('span', '', '无位置回报时显示估算动画'), estimateMotionInput)
  options.trailingHint && estimateMotionRow.append(editorHost.createElement('small', '', options.trailingHint))
}

/** 预览开 / 关按钮；舞台没下发动作时禁用。 */
export function buildOpenerPreviewControls(
  deps: OpenerSectionChrome,
  item: OpenerMotionFields,
  options: {
    openLabel: string
    closeLabel: string
    preview?: (itemId: string, opening: boolean) => unknown
  },
): HTMLElement[] {
  const { editorHost } = deps,
    previewRow = editorHost.createElement('div', 'i3d-security-grid i3d-lock-motion-grid')
  for (const [previewLabel, previewOpening] of [
    [options.openLabel, true],
    [options.closeLabel, false],
  ] as [string, boolean][]) {
    const previewButton = editorHost.createButton(previewLabel, () =>
      options.preview?.(String(item.id || ''), previewOpening),
    )
    previewButton.disabled = !options.preview
    previewRow.append(previewButton)
  }
  return [previewRow, editorHost.createElement('p', 'i3d-note', '预览只检查模型动作，不发送设备指令。')]
}
