/** 全屏 DIY 材质工作台（上游 `theme-studio.js`）。这样预览里的东西就是最终效果（同一份场景、同一套光照、同一台相机），不需要维护第二套渲染管线，也避免「工作台里好看、回到编辑器变形」这类不一致。 */

import {
  MATERIAL_THEME_SLOT_GROUPS,
  MATERIAL_THEME_SLOTS,
  materialThemeSlotAcceptsMaterial,
  materialThemeSlotBaseColor,
  type MaterialThemeSlot,
  type MaterialThemeSlotId,
} from './material-theme-slots'
import {
  MATERIAL_THEME_NAME_LIMIT,
  MaterialLibraryRequestError,
  deleteMaterialTheme,
  deleteUploadedMaterial,
  fetchMaterialLibrary,
  fetchMaterialThemeLibraryForDeletion,
  materialErrorMessage,
  materialThemeSlotWithTexture,
  normalizeMaterialThemeId,
  prepareMaterialUploadFile,
  saveMaterialTheme,
  uploadPreparedMaterial,
  type MaterialLibrary,
  type MaterialLibraryItem,
  type MaterialTarget,
  type MaterialThemeDocument,
  type MaterialThemeSlotValue,
} from './material-theme-source'
import { SCENE_STYLES, normalizeSceneStyle } from '@/studio/shared/scene-styles'
import { disposeStudioSelects, enhanceStudioSelect, initializeStudioSelects, syncStudioSelect } from '../editor/widgets'
import {
  createViewportTransition,
  nextAnimationFrame,
  type ViewportTransitionHandle,
} from '@/studio/shared/viewport-transition'
import './material-theme-studio.css'

/** 材质来源页签：纯色 / 官方材质 / 我的材质。 */
type SourceTab = 'color' | 'builtin' | 'uploaded'

type RangeField = 'scaleMeters' | 'roughness' | 'metalness' | 'tone'

interface StudioThemeDraft {
  name: string
  baseStyle: string
  slots: Record<string, MaterialThemeSlotValue>
}

export interface MaterialThemePreviewTheme extends StudioThemeDraft {
  id?: string
  revision?: number
}

export interface MaterialThemePreviewReadyInfo {
  floors?: Array<{ id: string; name: string }>
  activeFloorId?: string
  hasCourtyard?: boolean
}

export interface MaterialThemePreviewSession {
  update(theme: MaterialThemePreviewTheme): void
  selectFloor(id: string | 'all'): void | Promise<void>
  resetCamera(): void
  setPicking(picking: boolean): void
  destroy(): void | Promise<void>
}

export interface MaterialThemePreviewMountContext {
  container: HTMLElement
  signal: AbortSignal
  onPick(slot: MaterialThemeSlotId): void
  onReady(info: MaterialThemePreviewReadyInfo): void
  onError(error: unknown): void
  onEscape?: () => void
}

export interface MaterialThemeLibraryChange {
  kind: 'theme' | 'material'
  action: 'upsert' | 'delete'
  id: string
  entry?: unknown
}

export interface MaterialThemeStudioOptions {
  /** 当前场景风格（新建主题的默认基底）。 */
  sceneStyle: string
  /** 当前生效的主题 id（打开时定位到它）。 */
  materialThemeId: string | null
  /** 把编辑器画布挂进预览宿主；返回预览会话（见 `PreviewSession`）。 */
  mountPreview?: (
    context: MaterialThemePreviewMountContext,
  ) => Promise<MaterialThemePreviewSession | null> | MaterialThemePreviewSession | null
  /** 主题库或材质库变更后的通知（宿主据此刷新列表 / 主题入口）。 */
  onLibraryChange?: (change: MaterialThemeLibraryChange) => Promise<void> | void
  signal?: AbortSignal
}

const MATERIAL_CATEGORIES: ReadonlyArray<readonly [string, string]> = [
  ['recommended', '推荐'],
  ['wood', '木纹与地板'],
  ['stone', '瓷砖与石材'],
  ['wall', '墙面肌理'],
  ['fabric', '布艺与皮革'],
  ['textile', '地毯与窗帘'],
  ['outdoor', '室外庭院'],
  ['all', '全部'],
]

const COLOR_SWATCHES = ['#f3ede2', '#d6c7b5', '#c8a97e', '#9b7959', '#766b59', '#8b9a86', '#70889a', '#36343a']

const RANGE_FIELDS: Readonly<
  Record<
    RangeField,
    {
      label: string
      min: number
      max: number
      step: number
      initial: number
      format: (value: number) => string
    }
  >
> = {
  scaleMeters: {
    label: '平铺尺寸',
    min: 0.15,
    max: 6,
    step: 0.05,
    initial: 1,
    format: (value) => value.toFixed(2) + ' m',
  },
  roughness: { label: '粗糙度', min: 0.08, max: 1, step: 0.01, initial: 0.8, format: (value) => value.toFixed(2) },
  metalness: { label: '金属度', min: 0, max: 1, step: 0.01, initial: 0, format: (value) => value.toFixed(2) },
  tone: {
    label: '明暗',
    min: -20,
    max: 20,
    step: 1,
    initial: 0,
    format: (value) => (value > 0 ? '+' + value : String(value)),
  },
}

const MATERIAL_PICK_HINT = '该 1024 材质适用于木地板、瓷砖和庭院铺装。'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function button(label: string, onClick: (event: MouseEvent) => void, className = ''): HTMLButtonElement {
  const node = el('button', className, label)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

function optionElement(value: string | number, label: string): HTMLOptionElement {
  const option = el('option', '', label)
  option.value = String(value)
  return option
}

function setSelectOptions(
  select: HTMLSelectElement,
  options: ReadonlyArray<readonly [string | number, string]>,
  optgroupLabel?: string,
): void {
  const optionNodes = options.map(([value, label]) => optionElement(value, label))
  if (!optgroupLabel) {
    select.replaceChildren(...optionNodes)
    return
  }
  const group = el('optgroup')
  group.label = optgroupLabel
  group.append(...optionNodes)
  select.replaceChildren(group)
}

function syncSelectValue(select: HTMLSelectElement, value: string | number): void {
  if (select.value !== String(value)) {
    select.value = String(value)
    syncStudioSelect(select)
  }
}

function field(labelText: string, control: HTMLElement): HTMLElement {
  const wrapper = el(control.matches('select') ? 'div' : 'label', 'mts-field')
  wrapper.append(el('span', '', labelText), control)
  return wrapper
}

function styleLabel(style: string): string {
  const normalized = normalizeSceneStyle(style)
  return SCENE_STYLES.find(([id]) => id === normalized)?.[1] ?? '深蓝静境'
}

function previewTone(style: string): 'light' | 'dark' {
  return style === 'warm-wood' || style === 'natural-wood' ? 'light' : 'dark'
}

function cloneDraft(theme: {
  name?: string
  baseStyle?: string
  slots?: Record<string, MaterialThemeSlotValue>
}): StudioThemeDraft {
  return {
    name: typeof theme.name === 'string' ? theme.name : '',
    baseStyle: normalizeSceneStyle(theme.baseStyle),
    slots: structuredClone(theme.slots || {}),
  }
}

function sourceTabForTexture(textureId: string | undefined): SourceTab {
  return textureId?.startsWith('mat:') ? 'uploaded' : textureId?.startsWith('builtin-mat:') ? 'builtin' : 'color'
}

function createStudio(
  options: MaterialThemeStudioOptions,
  resolve: (theme: MaterialThemeDocument | null) => void,
  reject: (error: unknown) => void,
) {
  const { sceneStyle: openSceneStyle, materialThemeId, mountPreview, onLibraryChange, signal } = options
  const doc = document
  const abortController = new AbortController()
  const requestSignal = abortController.signal
  const transition: ViewportTransitionHandle = createViewportTransition({ doc })

  let dialog!: HTMLDialogElement
  let slotsNav!: HTMLElement
  let propertiesPanel!: HTMLElement
  let center!: HTMLElement
  let previewHost!: HTMLElement
  let sceneStatus!: HTMLElement
  let floorSelect!: HTMLSelectElement
  let resetViewButton!: HTMLButtonElement
  let pickButton!: HTMLButtonElement
  let slotsHandle!: HTMLButtonElement
  let propertiesHandle!: HTMLButtonElement
  let nameInput!: HTMLInputElement
  let baseSelect!: HTMLSelectElement
  let themeSelect!: HTMLSelectElement
  let newButton!: HTMLButtonElement
  let undoButton!: HTMLButtonElement
  let redoButton!: HTMLButtonElement
  let moreDetails!: HTMLDetailsElement
  let moreTrigger!: HTMLElement
  let copyThemeButton!: HTMLButtonElement
  let restoreBaseButton!: HTMLButtonElement
  let deleteThemeButton!: HTMLButtonElement
  let saveButton!: HTMLButtonElement
  let backButton!: HTMLButtonElement
  let noticeElement!: HTMLElement
  let noticeText!: HTMLElement
  let reloadButton!: HTMLButtonElement
  let courtyardHint!: HTMLElement
  let disposeInitialSelects: (() => void) | null = null
  let preview: MaterialThemePreviewSession | null = null
  let previewPromise: Promise<MaterialThemePreviewSession | null> | null = null
  let previewTransitionEnd: ((opts?: { immediate?: boolean }) => void) | null = null
  let confirmationCancel: (() => void) | null = null
  let materialObserver: IntersectionObserver | null = null
  let materialButtons: Array<[HTMLButtonElement, string]> = []
  let painters: Array<(slot: MaterialThemeSlotValue) => void> = []
  let slotControls = new Map<MaterialThemeSlotId, { option: HTMLButtonElement; swatch: HTMLElement }>()
  let savedTheme: MaterialThemeDocument | null = null
  let draft: StudioThemeDraft = cloneDraft({ name: '', baseStyle: openSceneStyle, slots: {} })
  let baseline: StudioThemeDraft | null = null
  let restoreGeneration = ''
  let libraryLoadToken = 0
  let themes: MaterialThemeDocument[] = []
  let selectedSlot: MaterialThemeSlotId = 'floorWood'
  let sourceTab: SourceTab = 'color'
  let categoryFilter = 'recommended'
  let searchQuery = ''
  let mergeKey = ''
  let libraryReady = false
  let busy = false
  let closed = false
  let picking = false
  let hasCourtyard: boolean | undefined
  let materials: MaterialLibrary | null = null
  let materialsLoading = false
  let materialsError = ''
  let savedResult: MaterialThemeDocument | null = null
  const undoStack: StudioThemeDraft[] = []
  const redoStack: StudioThemeDraft[] = []
  const hostFocus = doc.activeElement instanceof HTMLElement ? doc.activeElement : null

  function notify(text: string, isError = false): void {
    noticeText.textContent = text
    noticeElement.hidden = !text
    noticeElement.dataset.error = String(isError)
  }

  function notifyLibraryChange(
    kind: MaterialThemeLibraryChange['kind'],
    action: MaterialThemeLibraryChange['action'],
    id: string,
    entry?: unknown,
  ): void {
    if (!onLibraryChange) return
    Promise.resolve()
      .then(() => onLibraryChange({ kind, action, id, entry }))
      .catch((error) => {
        if (closed) return
        notify('材质库已更新，列表同步失败。' + materialErrorMessage(error, ''), true)
      })
  }

  function selectControl(
    ariaLabel: string,
    optionsList: ReadonlyArray<readonly [string | number, string]>,
    onChange: (value: string) => void | Promise<void>,
    optgroupLabel?: string,
  ): HTMLSelectElement {
    const select = el('select')
    select.dataset.nativeSelect = 'true'
    select.dataset.floatingMenu = ''
    select.setAttribute('aria-label', ariaLabel)
    setSelectOptions(select, optionsList, optgroupLabel)
    select.addEventListener('change', () => {
      const result = onChange(select.value)
      if (result && typeof (result as Promise<void>).catch === 'function') {
        ;(result as Promise<void>).catch((error) => {
          if (!closed) notify(materialErrorMessage(error, '操作失败，请重试。'), true)
        })
      }
    })
    return select
  }

  function isDirty(): boolean {
    return JSON.stringify(draft) !== JSON.stringify(baseline)
  }

  function currentSlotValue(): MaterialThemeSlotValue {
    return draft.slots[selectedSlot] || {}
  }

  function resetMerge(): void {
    mergeKey = ''
  }

  function defaultNewTheme(): StudioThemeDraft {
    const style = normalizeSceneStyle(openSceneStyle)
    return { name: '我的' + styleLabel(style), baseStyle: style, slots: {} }
  }

  function setPanel(
    panelName: 'slots' | 'properties',
    panel: HTMLElement,
    handle: HTMLButtonElement,
    open: boolean,
  ): void {
    const isSlots = panelName === 'slots'
    ;(dialog.querySelector('.mts-workspace') as HTMLElement).dataset[panelName] = open ? 'open' : 'closed'
    panel.hidden = !open
    handle.textContent = open === isSlots ? '‹' : '›'
    handle.setAttribute('aria-expanded', String(open))
    const label = (open ? '收起' : '展开') + (isSlots ? '材质槽位' : '材质参数')
    handle.setAttribute('aria-label', label)
    handle.title = label
  }

  function refreshDisabled(): void {
    ;[nameInput, baseSelect, newButton, themeSelect, copyThemeButton, saveButton].forEach((control) => {
      control.disabled = !libraryReady || busy
    })
    moreDetails.inert = !libraryReady || busy
    reloadButton.disabled = busy
    backButton.disabled = busy
    undoButton.disabled = busy || !undoStack.length
    redoButton.disabled = busy || !redoStack.length
    restoreBaseButton.disabled = busy || !Object.keys(draft?.slots || {}).length
    deleteThemeButton.disabled = busy || !savedTheme?.id
    slotsNav.inert = propertiesPanel.inert = !libraryReady || busy
    dialog.setAttribute('aria-busy', String(busy))
    const uploadButton = propertiesPanel.querySelector('.mts-upload-button') as HTMLButtonElement | null
    if (uploadButton) uploadButton.disabled = busy || !materials
    // 增强下拉的禁用态不会随原生 select 立即更新（MutationObserver 是微任务），这里显式同步一次。
    for (const select of [baseSelect, themeSelect, floorSelect]) syncStudioSelect(select)
  }

  function refreshThemeSelect(): void {
    setSelectOptions(
      themeSelect,
      themes.map((theme) => [theme.id, theme.name] as const),
      '我的自定义主题',
    )
    const unsaved = optionElement('', '未保存主题')
    unsaved.disabled = true
    themeSelect.prepend(unsaved)
    themeSelect.value = savedTheme?.id || ''
    syncStudioSelect(themeSelect)
  }

  function refreshSlotState(): void {
    for (const [slotId, { option, swatch }] of slotControls) {
      option.setAttribute('aria-pressed', String(slotId === selectedSlot))
      const value = draft.slots[slotId]
      option.dataset.override = String(Boolean(value))
      swatch.style.backgroundColor = value?.color || materialThemeSlotBaseColor(draft.baseStyle, slotId)
    }
    const value = currentSlotValue()
    for (const painter of painters) painter(value)
    for (const [option, materialId] of materialButtons) {
      option.setAttribute('aria-pressed', String(value.textureId === materialId))
    }
  }

  function updatePreview(): void {
    preview?.update({ ...draft, id: savedTheme?.id, revision: savedTheme?.revision || 0 })
  }

  function syncAllUi(rebuild = false): void {
    if (nameInput.value !== draft.name) nameInput.value = draft.name
    syncSelectValue(baseSelect, draft.baseStyle)
    if (rebuild) buildProperties()
    refreshSlotState()
    refreshDisabled()
    updatePreview()
  }

  function setThemeState(
    theme: { name?: string; baseStyle?: string; slots?: Record<string, MaterialThemeSlotValue> },
    saved: MaterialThemeDocument | null,
  ): void {
    savedTheme = saved
    draft = cloneDraft(theme)
    baseline = cloneDraft(theme)
    undoStack.length = 0
    redoStack.length = 0
    resetMerge()
    sourceTab = sourceTabForTexture(currentSlotValue().textureId)
    refreshThemeSelect()
    syncAllUi(true)
  }

  async function loadThemeLibrary(): Promise<void> {
    const token = ++libraryLoadToken
    libraryReady = false
    busy = true
    refreshDisabled()
    reloadButton.hidden = true
    notify('正在载入主题库…')
    try {
      const library = await fetchMaterialThemeLibraryForDeletion({ signal: requestSignal })
      if (closed || token !== libraryLoadToken) return
      restoreGeneration = library.restoreGeneration
      themes = library.items
      const requestedId = normalizeMaterialThemeId(materialThemeId)
      const matched = requestedId ? themes.find((theme) => theme.id === requestedId) : undefined
      libraryReady = true
      setThemeState(matched || defaultNewTheme(), matched || null)
      notify(requestedId && !matched ? '原主题已不存在，当前按基底预览。' : '')
    } catch {
      if (closed || token !== libraryLoadToken) return
      reloadButton.hidden = false
      notify('主题库无法载入，请重试。', true)
    } finally {
      if (token === libraryLoadToken) {
        busy = false
        if (!closed) refreshDisabled()
      }
    }
  }

  function confirmDialog(
    titleText: string,
    messageText: string,
    actionLabel: string,
    trigger: HTMLElement | null = doc.activeElement instanceof HTMLElement ? doc.activeElement : null,
  ): Promise<boolean> {
    if (confirmationCancel || closed) return Promise.resolve(false)
    const confirmation = el('dialog', 'mts-confirmation')
    const heading = el('h2', '', titleText)
    const message = el('p', '', messageText)
    heading.id = 'material-theme-confirmation-title'
    message.id = 'material-theme-confirmation-message'
    confirmation.setAttribute('aria-labelledby', heading.id)
    confirmation.setAttribute('aria-describedby', message.id)
    const actions = el('div', 'mts-confirmation-actions')
    return new Promise<boolean>((resolveConfirmation) => {
      let finished = false
      const cancel = () => finish(false)
      const finish = (value: boolean) => {
        if (finished || confirmationCancel !== cancel) return
        finished = true
        confirmationCancel = null
        if (confirmation.open) confirmation.close()
        confirmation.remove()
        if (!closed && trigger?.isConnected) trigger.focus({ preventScroll: true })
        resolveConfirmation(value)
      }
      confirmationCancel = cancel
      const cancelButton = button('取消', cancel)
      const confirmButton = button(actionLabel, () => finish(true), 'mts-confirmation-action')
      actions.append(cancelButton, confirmButton)
      confirmation.append(heading, message, actions)
      confirmation.addEventListener('cancel', (event) => {
        event.preventDefault()
        cancel()
      })
      confirmation.addEventListener('close', cancel)
      dialog.append(confirmation)
      confirmation.showModal()
      cancelButton.focus()
    })
  }

  function confirmDiscard(trigger?: HTMLElement | null): boolean | Promise<boolean> {
    return !isDirty() || confirmDialog('舍弃未保存的修改', '当前主题的修改尚未保存。', '舍弃', trigger ?? undefined)
  }

  async function selectTheme(themeId: string, trigger?: HTMLElement | null): Promise<void> {
    const active = doc.activeElement
    const selectTrigger =
      (themeSelect.closest('.studio-select')?.querySelector('.studio-select-trigger') as HTMLElement | null) ||
      themeSelect
    const activeInSelectMenu =
      active instanceof HTMLElement && Boolean(active.closest?.('.studio-select-menu, .studio-select'))
    const focusTrigger =
      trigger ??
      (active instanceof HTMLElement &&
      active !== doc.body &&
      active !== dialog &&
      !themeSelect.contains(active) &&
      !activeInSelectMenu
        ? active
        : selectTrigger)
    if (!(await confirmDiscard(focusTrigger))) {
      syncSelectValue(themeSelect, savedTheme?.id || '')
      return
    }
    if (closed) return
    const found = themes.find((theme) => theme.id === themeId)
    const next = found || defaultNewTheme()
    const finish = preview
      ? transition.begin({
          host: center,
          indicator: true,
          label: '正在切换材质主题',
          tone: previewTone(next.baseStyle),
          durationMs: 280,
          minVisibleMs: 280,
        })
      : null
    try {
      if (finish && (await nextAnimationFrame(), closed)) {
        finish({ immediate: true })
        return
      }
      setThemeState(next, found || null)
      notify('')
    } finally {
      finish?.()
    }
  }

  function changeDraft(nextDraft: StudioThemeDraft, key?: string, rebuild = false): void {
    if (JSON.stringify(nextDraft) === JSON.stringify(draft)) return
    if (!key || key !== mergeKey) {
      undoStack.push(draft)
      if (undoStack.length > 80) undoStack.shift()
    }
    mergeKey = key || ''
    redoStack.length = 0
    draft = nextDraft
    syncAllUi(rebuild)
  }

  function stepHistory(fromStack: StudioThemeDraft[], toStack: StudioThemeDraft[]): void {
    if (busy || !fromStack.length) return
    resetMerge()
    const previousTab = sourceTabForTexture(currentSlotValue().textureId)
    toStack.push(draft)
    draft = fromStack.pop()!
    const nextTab = sourceTabForTexture(currentSlotValue().textureId)
    const sourceChanged = previousTab !== nextTab
    if (sourceChanged) sourceTab = nextTab
    syncAllUi(sourceChanged)
  }

  function updateSlotField(fieldName: string, value: unknown, merge = false): void {
    const slots = { ...draft.slots, [selectedSlot]: { ...currentSlotValue(), [fieldName]: value } }
    changeDraft({ ...draft, slots }, merge ? selectedSlot + '.' + fieldName : undefined)
  }

  function selectTexture(textureId: string | null): void {
    const slotValue = currentSlotValue()
    const next = materialThemeSlotWithTexture(slotValue, textureId)
    if (next !== slotValue) {
      changeDraft({ ...draft, slots: { ...draft.slots, [selectedSlot]: next } })
    }
  }

  function resetSelectedSlot(): void {
    const slots = { ...draft.slots }
    delete slots[selectedSlot]
    changeDraft({ ...draft, slots }, undefined, true)
  }

  function selectSlot(slotId: MaterialThemeSlotId): void {
    if (!libraryReady || busy || !Object.hasOwn(MATERIAL_THEME_SLOTS, slotId) || slotId === selectedSlot) return
    selectedSlot = slotId
    resetMerge()
    categoryFilter = 'recommended'
    searchQuery = ''
    sourceTab = sourceTabForTexture(currentSlotValue().textureId)
    buildProperties()
    refreshSlotState()
    slotControls.get(slotId)?.option.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }

  function buildColorPanel(): HTMLElement {
    const panel = el('div', 'mts-color-panel')
    const colorInput = el('input', 'mts-color-input')
    colorInput.type = 'color'
    colorInput.setAttribute('aria-label', '材质颜色')
    colorInput.addEventListener('input', () => updateSlotField('color', colorInput.value, true))
    colorInput.addEventListener('change', resetMerge)
    const resetColor = button('跟随基底颜色', () => {
      const nextSlot: MaterialThemeSlotValue = { ...currentSlotValue() }
      delete nextSlot.color
      const slots = { ...draft.slots }
      if (Object.keys(nextSlot).length) slots[selectedSlot] = nextSlot
      else delete slots[selectedSlot]
      changeDraft({ ...draft, slots })
    })
    const colors = el('div', 'mts-colors')
    colors.setAttribute('aria-label', '精选颜色')
    for (const swatch of COLOR_SWATCHES) {
      const swatchButton = button('', () => updateSlotField('color', swatch))
      swatchButton.style.setProperty('--swatch', swatch)
      swatchButton.setAttribute('aria-label', '颜色 ' + swatch)
      colors.append(swatchButton)
    }
    const row = el('div', 'mts-color-row')
    const output = el('output')
    row.append(colorInput, output, resetColor)
    const heading = el('h3')
    panel.append(heading, row, colors)
    painters.push((slotValue) => {
      const isTexture = Boolean(slotValue.textureId)
      const baseColor = materialThemeSlotBaseColor(draft.baseStyle, selectedSlot)
      heading.textContent = isTexture ? '贴图调色' : '颜色'
      colorInput.value = slotValue.color || (isTexture ? '#ffffff' : baseColor)
      output.value = slotValue.color?.toUpperCase() || (isTexture ? '原图颜色' : '继承基底')
      resetColor.textContent = isTexture ? '恢复原图颜色' : '跟随基底颜色'
      resetColor.disabled = !slotValue.color
    })
    return panel
  }

  function buildRange(fieldName: RangeField): HTMLElement {
    const config = RANGE_FIELDS[fieldName]
    const rangeInput = el('input', 'mts-range')
    rangeInput.type = 'range'
    rangeInput.min = String(config.min)
    rangeInput.max = String(config.max)
    rangeInput.step = String(config.step)
    rangeInput.setAttribute('aria-label', config.label)
    const labelSpan = el('span', '', config.label)
    const output = el('output')
    const wrapper = el('label', 'mts-slider')
    wrapper.append(labelSpan, output, rangeInput)
    rangeInput.addEventListener('input', () => updateSlotField(fieldName, rangeInput.valueAsNumber, true))
    rangeInput.addEventListener('change', resetMerge)
    painters.push((slotValue) => {
      const stored = slotValue[fieldName]
      rangeInput.value = String(stored ?? config.initial)
      rangeInput.style.setProperty(
        '--mts-range-fill',
        ((Number(rangeInput.value) - config.min) / (config.max - config.min)) * 100 + '%',
      )
      output.value = stored === undefined ? '继承基底' : config.format(stored)
      rangeInput.setAttribute('aria-valuetext', output.value)
    })
    return wrapper
  }

  function buildAdjustments(slot: MaterialThemeSlot): HTMLElement {
    const section = el('section', 'mts-adjustments')
    if (slot.texture) section.append(buildRange('scaleMeters'))
    const optionsRow = el('div', 'mts-adjustment-options')
    const wallSlot = slot.id === 'wall'
    const rotateKey = wallSlot ? 'arcRotation' : 'rotation'
    const mirrorKey = wallSlot ? 'arcMirror' : 'mirror'
    if (slot.rotate || wallSlot) {
      const rotateSelect = selectControl(
        wallSlot ? '弧墙旋转' : '旋转',
        [0, 90, 180, 270].map((degree) => [degree, degree + '°'] as const),
        (value) => updateSlotField(rotateKey, Number(value)),
      )
      painters.push((slotValue) =>
        syncSelectValue(rotateSelect, Number((slotValue as Record<string, unknown>)[rotateKey] ?? 0)),
      )
      optionsRow.append(field(wallSlot ? '弧墙旋转' : '旋转', rotateSelect))
    }
    if (slot.mirror || wallSlot) {
      const mirrorInput = el('input')
      mirrorInput.type = 'checkbox'
      mirrorInput.setAttribute('role', 'switch')
      const switchElement = el('span', 'mts-switch')
      const switchTrack = el('span', 'mts-switch-track')
      switchTrack.setAttribute('aria-hidden', 'true')
      switchElement.append(mirrorInput, switchTrack)
      mirrorInput.addEventListener('change', () => updateSlotField(mirrorKey, mirrorInput.checked))
      optionsRow.append(field(wallSlot ? '弧墙镜像平铺' : '镜像平铺', switchElement))
      painters.push((slotValue) => {
        mirrorInput.checked = (slotValue as Record<string, unknown>)[mirrorKey] === true
      })
    }
    if (optionsRow.childElementCount) section.append(optionsRow)
    section.append(buildRange('roughness'))
    if (slot.metalness) section.append(buildRange('metalness'))
    if (slot.tone) section.append(buildRange('tone'))
    return section
  }

  function buildUpload(slot: MaterialThemeSlot): HTMLElement {
    const wrap = el('div', 'mts-upload')
    const fileInput = el('input')
    fileInput.type = 'file'
    fileInput.accept = 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp'
    fileInput.hidden = true
    fileInput.setAttribute('aria-label', '材质图片文件')
    const uploadButton = button('＋ 上传图片', () => fileInput.click(), 'mts-upload-button')
    uploadButton.disabled = busy || !materials
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0]
      fileInput.value = ''
      if (file) void uploadMaterialFile(file, slot.target ?? 'standard')
    })
    wrap.append(uploadButton, fileInput)
    return wrap
  }

  function buildPicker(slot: MaterialThemeSlot): HTMLElement {
    const section = el('section', 'mts-picker')
    const filter = el('div', 'mts-filter')
    const library = el('div', 'mts-library')
    library.setAttribute('role', 'region')
    library.setAttribute('aria-label', '材质列表')
    library.tabIndex = 0
    const search = el('input')
    search.type = 'search'
    search.placeholder = '搜索材质'
    search.setAttribute('aria-label', search.placeholder)
    search.value = searchQuery
    search.addEventListener('input', () => {
      searchQuery = search.value
      renderMaterialList(library, slot)
    })
    if (sourceTab === 'builtin') {
      const categorySelect = selectControl('材质分类', MATERIAL_CATEGORIES, (value) => {
        categoryFilter = value
        renderMaterialList(library, slot)
      })
      syncSelectValue(categorySelect, categoryFilter)
      filter.append(categorySelect)
    }
    filter.append(search)
    if (sourceTab === 'uploaded') filter.append(buildUpload(slot))
    section.append(filter, library)
    renderMaterialList(library, slot)
    if (!materials && !materialsLoading && !materialsError) void loadMaterials()
    return section
  }

  function refreshMaterialViews(): void {
    const library = propertiesPanel.querySelector('.mts-library') as HTMLElement | null
    if (library) renderMaterialList(library, MATERIAL_THEME_SLOTS[selectedSlot])
    const uploadButton = propertiesPanel.querySelector('.mts-upload-button') as HTMLButtonElement | null
    if (uploadButton) uploadButton.disabled = busy || !materials
  }

  function renderMaterialList(container: HTMLElement, _slot: MaterialThemeSlot): void {
    materialObserver?.disconnect()
    materialObserver = null
    materialButtons = []
    container.replaceChildren()
    if (materialsError) {
      container.append(
        el('p', 'mts-muted', materialsError),
        button('重试', () => void loadMaterials()),
      )
      return
    }
    if (!materials) {
      container.append(el('p', 'mts-muted', '正在载入材质…'))
      return
    }
    const keyword = searchQuery.trim().toLocaleLowerCase()
    const isRecommended = (item: MaterialLibraryItem) => Boolean(item.recommendedSlots?.includes(selectedSlot))
    const items = (sourceTab === 'builtin' ? materials.builtin : sourceTab === 'uploaded' ? materials.uploaded : [])
      .filter((item) => {
        if (keyword && !item.name.toLocaleLowerCase().includes(keyword) && !item.id.includes(keyword)) return false
        if (sourceTab !== 'builtin' || categoryFilter === 'all') return true
        if (categoryFilter === 'recommended') return Boolean(keyword) || isRecommended(item)
        return item.category === categoryFilter
      })
      .sort((left, right) => Number(isRecommended(right)) - Number(isRecommended(left)))
    if (!items.length) {
      container.append(
        el(
          'p',
          'mts-muted',
          sourceTab === 'uploaded' && !keyword ? '上传图片后可在多个主题中复用。' : '没有匹配的材质。',
        ),
      )
      return
    }
    const Observer = doc.defaultView?.IntersectionObserver ?? globalThis.IntersectionObserver
    materialObserver = Observer
      ? new Observer(
          (entries, observer) => {
            for (const { isIntersecting, target } of entries) {
              if (!isIntersecting) continue
              const image = target as HTMLImageElement
              image.src = image.dataset.thumbUrl || ''
              observer.unobserve(image)
            }
          },
          { root: container, rootMargin: '64px 0px' },
        )
      : null
    for (const item of items) {
      const card = el('div', 'mts-material')
      const useButton = button('', () => selectTexture(item.id), 'mts-material-use')
      useButton.setAttribute('aria-pressed', String(currentSlotValue().textureId === item.id))
      const usable = materialThemeSlotAcceptsMaterial(selectedSlot, item)
      useButton.disabled = !usable
      useButton.title = !usable ? MATERIAL_PICK_HINT : item.name
      const image = el('img')
      image.alt = ''
      image.width = 96
      image.height = 96
      // 已用 IntersectionObserver 控制 src 写入时机，不再叠加原生 lazy，避免浏览器占位告警。
      image.decoding = 'async'
      if (materialObserver) {
        image.dataset.thumbUrl = item.thumbUrl || ''
        materialObserver.observe(image)
      } else {
        image.src = item.thumbUrl || ''
      }
      useButton.append(image, el('span', '', item.name))
      materialButtons.push([useButton, item.id])
      card.append(useButton)
      if (sourceTab === 'uploaded') {
        const deleteButton = button(
          '删除',
          (event) => void deleteMaterial(item, event.currentTarget as HTMLElement),
          'mts-material-delete',
        )
        deleteButton.setAttribute('aria-label', '删除材质 ' + item.name)
        card.append(deleteButton)
      }
      container.append(card)
    }
  }

  async function loadMaterials(): Promise<void> {
    if (materialsLoading) return
    materialsLoading = true
    materialsError = ''
    refreshMaterialViews()
    try {
      materials = await fetchMaterialLibrary(requestSignal)
    } catch {
      if (closed) return
      materialsError = '材质列表无法载入，请重试。'
    } finally {
      materialsLoading = false
      if (!closed) refreshMaterialViews()
    }
  }

  async function runBusy(action: () => Promise<void>, message: string): Promise<void> {
    if (busy || closed) return
    busy = true
    refreshDisabled()
    notify(message)
    try {
      await action()
    } catch (error) {
      if (!closed) notify(materialErrorMessage(error, '操作失败，请重试。'), true)
    } finally {
      busy = false
      if (!closed) refreshDisabled()
    }
  }

  async function uploadMaterialFile(file: File, target: MaterialTarget): Promise<void> {
    await runBusy(async () => {
      const prepared = await prepareMaterialUploadFile(file, target, requestSignal)
      const uploaded = await uploadPreparedMaterial(prepared, file.name, target, requestSignal)
      if (closed) return
      if (materials) materials.uploaded = [uploaded, ...(materials.uploaded || [])]
      notifyLibraryChange('material', 'upsert', uploaded.id, uploaded)
      selectTexture(uploaded.id)
      refreshMaterialViews()
      if (!materials) void loadMaterials()
      notify('已上传并应用材质。')
    }, '正在压缩和上传…')
  }

  async function deleteMaterial(material: MaterialLibraryItem, trigger: HTMLElement): Promise<void> {
    if (draft.slots && Object.values(draft.slots).some((slotValue) => slotValue.textureId === material.id)) {
      notify('当前草稿引用了此材质，请先更换或重置对应槽位。', true)
      return
    }
    const confirmed = await confirmDialog('删除材质', '确定删除材质「' + material.name + '」吗？', '删除', trigger)
    if (!confirmed) return
    await runBusy(async () => {
      await deleteUploadedMaterial(material.id, requestSignal)
      if (closed) return
      if (materials) materials.uploaded = materials.uploaded.filter((item) => item.id !== material.id)
      notifyLibraryChange('material', 'delete', material.id)
      refreshMaterialViews()
      notify('已删除材质。')
    }, '正在删除材质…')
  }

  async function deleteSavedTheme(trigger: HTMLElement): Promise<void> {
    const target = savedTheme
    if (!target) return
    const confirmed = await confirmDialog('删除主题', '确定删除主题「' + target.name + '」吗？', '删除', trigger)
    if (!confirmed) return
    if (savedTheme !== target) return
    await runBusy(async () => {
      const { id, revision } = target
      const hadUnsavedChanges = isDirty()
      try {
        await deleteMaterialTheme(id, { expectedRevision: revision, restoreGeneration, signal: requestSignal })
      } catch (error) {
        if (
          closed ||
          !(error instanceof MaterialLibraryRequestError) ||
          error.code !== 'MATERIAL_THEME_REVISION_CONFLICT'
        ) {
          throw error
        }
        const library = await fetchMaterialThemeLibraryForDeletion({ signal: requestSignal })
        if (closed) return
        themes = library.items
        restoreGeneration = library.restoreGeneration
        const latest = themes.find((theme) => theme.id === id)
        if (hadUnsavedChanges) {
          savedTheme = null
          baseline = null
          resetMerge()
          refreshThemeSelect()
          syncAllUi()
        } else {
          setThemeState(latest || defaultNewTheme(), latest || null)
        }
        notify(
          '主题库已更新，未删除。' +
            (hadUnsavedChanges ? '当前草稿可另存，请从主题库重新选择。' : '请核对新版后再确认。'),
          true,
        )
        return
      }
      if (closed) return
      themes = themes.filter((theme) => theme.id !== id)
      notifyLibraryChange('theme', 'delete', id)
      setThemeState(defaultNewTheme(), null)
      notify('已删除主题。')
    }, '正在删除主题…')
  }

  async function saveAndPreview(): Promise<void> {
    const trimmedName = draft.name.trim()
    if (!trimmedName || [...trimmedName].length > MATERIAL_THEME_NAME_LIMIT) {
      notify('主题名称需为 1–40 个字符。', true)
      nameInput.focus()
      return
    }
    await runBusy(async () => {
      if (!savedTheme || isDirty()) {
        const payload = savedTheme
          ? { ...draft, name: trimmedName, id: savedTheme.id, revision: savedTheme.revision }
          : { ...draft, name: trimmedName }
        const saved = await saveMaterialTheme(payload, savedTheme?.revision, requestSignal)
        if (closed) return
        savedTheme = saved
        notifyLibraryChange('theme', 'upsert', saved.id, saved)
      }
      savedResult = savedTheme
      destroy()
    }, '正在保存主题…')
  }

  function buildProperties(): void {
    materialObserver?.disconnect()
    materialObserver = null
    disposeStudioSelects(propertiesPanel)
    painters = []
    materialButtons = []
    const slot = MATERIAL_THEME_SLOTS[selectedSlot]
    const titleRow = el('div', 'mts-property-title')
    const resetSlotButton = button('重置此槽位', resetSelectedSlot, 'mts-quiet')
    painters.push((slotValue) => {
      resetSlotButton.disabled = !Object.keys(slotValue).length
    })
    titleRow.append(el('h2', '', slot.name), resetSlotButton)
    propertiesPanel.replaceChildren(titleRow)
    if (slot.texture) {
      const tabs = el('div', 'mts-tabs')
      tabs.setAttribute('aria-label', '材质来源')
      for (const [tabId, tabLabel] of [
        ['color', '纯色'],
        ['builtin', '官方材质'],
        ['uploaded', '我的材质'],
      ] as const) {
        const tabButton = button(tabLabel, () => {
          if (tabId === 'color') selectTexture(null)
          if (sourceTab !== tabId) {
            sourceTab = tabId
            categoryFilter = 'recommended'
            searchQuery = ''
            buildProperties()
            refreshSlotState()
            ;(propertiesPanel.querySelector(`[data-material-tab="${tabId}"]`) as HTMLElement | null)?.focus()
          }
        })
        tabButton.dataset.materialTab = tabId
        tabButton.setAttribute('aria-pressed', String(sourceTab === tabId))
        tabs.append(tabButton)
      }
      propertiesPanel.append(tabs)
    }
    if (sourceTab !== 'color' && slot.texture) propertiesPanel.append(buildPicker(slot))
    const tuning = el('section', 'mts-tuning')
    tuning.setAttribute('aria-label', '材质微调')
    tuning.append(buildColorPanel(), buildAdjustments(slot))
    propertiesPanel.append(tuning)
    for (const select of propertiesPanel.querySelectorAll('select')) {
      enhanceStudioSelect(select, { menuRoot: dialog })
    }
  }

  function handlePreviewError(error: unknown): void {
    if (closed) return
    previewTransitionEnd = null
    transition.cancel()
    sceneStatus.textContent =
      typeof error === 'string' ? error : (error as { message?: string } | null)?.message || '户型预览加载失败。'
    sceneStatus.hidden = false
    resetViewButton.disabled = pickButton.disabled = true
  }

  function restoreHostFocus(): void {
    if (hostFocus?.isConnected) hostFocus.focus({ preventScroll: true })
  }

  function destroy(error?: unknown): void {
    if (closed) return
    closed = true
    previewTransitionEnd = null
    transition.dispose()
    abortController.abort()
    signal?.removeEventListener('abort', onAbort)
    materialObserver?.disconnect()
    materialObserver = null
    confirmationCancel?.()
    disposeInitialSelects?.()
    disposeInitialSelects = null
    disposeStudioSelects(dialog)
    dialog.inert = true
    const finish = (destroyFailure?: unknown) => {
      if (dialog.open) dialog.close()
      dialog.remove()
      restoreHostFocus()
      if (error) reject(error)
      else if (destroyFailure) reject(destroyFailure)
      else resolve(savedResult)
    }
    const pendingSession = preview
    const pending = previewPromise
      ? previewPromise
          .catch(() => null)
          .then((session) => {
            const target = session ?? pendingSession
            return target?.destroy?.()
          })
      : Promise.resolve().then(() => pendingSession?.destroy?.())
    Promise.resolve(pending).then(
      () => finish(),
      (destroyError) => finish(destroyError),
    )
  }

  function handleEscape(): void {
    if (confirmationCancel) {
      confirmationCancel()
      return
    }
    if (moreDetails.open) {
      moreDetails.open = false
      ;(moreTrigger as HTMLElement).focus()
      return
    }
    void requestBack()
  }

  async function requestBack(trigger?: HTMLElement | null): Promise<void> {
    if (busy) return
    if (await confirmDiscard(trigger)) destroy()
  }

  function onAbort(): void {
    destroy()
  }

  // ── DOM 骨架 ──
  dialog = el('dialog', 'material-theme-studio')
  dialog.setAttribute('aria-labelledby', 'material-theme-studio-title')
  const header = el('header', 'mts-header')
  const heading = el('div', 'mts-heading')
  const title = el('h1', '', '材质工作台')
  title.id = 'material-theme-studio-title'
  backButton = button('← 返回', () => void requestBack(backButton))
  heading.append(backButton, title)

  const identity = el('div', 'mts-identity')
  nameInput = el('input')
  nameInput.type = 'text'
  nameInput.maxLength = 80
  nameInput.placeholder = '输入主题名称'
  nameInput.autocomplete = 'off'
  nameInput.addEventListener('input', () => changeDraft({ ...draft, name: nameInput.value }, 'name'))
  nameInput.addEventListener('change', resetMerge)
  baseSelect = selectControl(
    '基底风格',
    SCENE_STYLES,
    async (value) => {
      if (busy || value === draft?.baseStyle) return
      const finish = preview
        ? transition.begin({
            host: center,
            indicator: true,
            label: '正在切换材质主题',
            tone: previewTone(value),
            durationMs: 280,
            minVisibleMs: 300,
          })
        : null
      try {
        if (finish && (await nextAnimationFrame(), closed)) {
          finish({ immediate: true })
          return
        }
        changeDraft({ ...draft, baseStyle: value })
      } finally {
        finish?.()
      }
    },
    '内置风格',
  )
  themeSelect = selectControl('主题库', [], (value) => selectTheme(value))
  identity.append(field('主题名称', nameInput), field('基底', baseSelect), field('主题库', themeSelect))

  const actions = el('div', 'mts-actions')
  undoButton = button('撤销', () => stepHistory(undoStack, redoStack))
  redoButton = button('重做', () => stepHistory(redoStack, undoStack))
  newButton = button('＋ 新建', (event) => void selectTheme('', event.currentTarget as HTMLElement))
  moreDetails = el('details', 'mts-more')
  moreTrigger = el('summary', 'mts-more-trigger', '更多')
  const moreMenu = el('div', 'mts-more-menu')
  const moreAction = (label: string, action: () => void): HTMLButtonElement =>
    button(
      label,
      () => {
        moreDetails.open = false
        moreTrigger.focus()
        action()
      },
      'mts-quiet',
    )
  copyThemeButton = moreAction('复制主题', () => {
    const copyName = [...(draft.name.trim() || '我的材质主题')].slice(0, 37).join('') + ' 副本'
    setThemeState({ ...draft, name: copyName }, null)
    baseline = cloneDraft(defaultNewTheme())
    notify('已将当前设置复制到新主题。')
  })
  deleteThemeButton = moreAction('删除主题', () => void deleteSavedTheme(moreTrigger))
  restoreBaseButton = moreAction('恢复基底', () => changeDraft({ ...draft, slots: {} }, undefined, true))
  moreMenu.append(copyThemeButton, restoreBaseButton, deleteThemeButton)
  moreDetails.append(moreTrigger, moreMenu)
  saveButton = button('保存并预览', () => void saveAndPreview(), 'mts-primary')
  actions.append(newButton, undoButton, redoButton, moreDetails, saveButton)
  header.append(heading, identity, actions)

  noticeElement = el('div', 'mts-notice')
  noticeText = el('p')
  noticeText.setAttribute('role', 'status')
  reloadButton = button('重新加载', () => void loadThemeLibrary())
  noticeElement.append(noticeText, reloadButton)
  noticeElement.hidden = reloadButton.hidden = true

  const workspace = el('div', 'mts-workspace')
  slotsNav = el('nav', 'mts-slots')
  slotsNav.id = 'material-theme-slots'
  slotsNav.setAttribute('aria-label', '材质槽位')
  courtyardHint = el('p', 'mts-muted')
  for (const groupName of MATERIAL_THEME_SLOT_GROUPS) {
    const entries = Object.entries(MATERIAL_THEME_SLOTS).filter(([, slot]) => slot.group === groupName) as Array<
      [MaterialThemeSlotId, MaterialThemeSlot]
    >
    if (!entries.length) continue
    const section = el('section', 'mts-slot-group')
    section.append(el('h2', '', groupName))
    for (const [slotId, slot] of entries) {
      const slotButton = button(slot.name, () => selectSlot(slotId), 'mts-slot')
      const swatch = el('span', 'mts-slot-swatch')
      slotButton.prepend(swatch)
      slotButton.dataset.slot = slotId
      slotControls.set(slotId, { option: slotButton, swatch })
      section.append(slotButton)
    }
    if (entries.some(([slotId]) => slotId.startsWith('courtyard'))) section.append(courtyardHint)
    slotsNav.append(section)
  }

  center = el('section', 'mts-center')
  center.setAttribute('aria-label', '户型实时预览')
  previewHost = el('div', 'mts-preview')
  sceneStatus = el('p', 'mts-scene-status', '正在载入户型…')
  sceneStatus.setAttribute('role', 'status')
  sceneStatus.hidden = true
  slotsHandle = button('', () => setPanel('slots', slotsNav, slotsHandle, Boolean(slotsNav.hidden)), 'mts-panel-handle')
  slotsHandle.dataset['for'] = 'slots'
  slotsHandle.setAttribute('aria-controls', slotsNav.id)
  propertiesHandle = button(
    '',
    () => setPanel('properties', propertiesPanel, propertiesHandle, Boolean(propertiesPanel.hidden)),
    'mts-panel-handle',
  )
  propertiesHandle.dataset['for'] = 'properties'
  const viewBar = el('div', 'mts-view-bar')
  floorSelect = selectControl('预览楼层', [], async (value) => {
    if (!preview || busy) return
    const finish = transition.begin({
      host: center,
      indicator: true,
      label: value === 'all' ? '正在切换全层预览' : '正在切换楼层',
      tone: previewTone(draft?.baseStyle),
      durationMs: 260,
      minVisibleMs: 280,
    })
    try {
      if ((await nextAnimationFrame(), closed)) {
        finish({ immediate: true })
        return
      }
      await preview.selectFloor(value)
    } finally {
      finish()
    }
  })
  floorSelect.hidden = true
  resetViewButton = button('重置视角', () => preview?.resetCamera())
  pickButton = button('点选定位', () => {
    picking = !picking
    pickButton.setAttribute('aria-pressed', String(picking))
    previewHost.classList.toggle('is-material-picking', picking)
    preview?.setPicking(picking)
  })
  pickButton.setAttribute('aria-pressed', 'false')
  resetViewButton.disabled = pickButton.disabled = true
  viewBar.append(floorSelect, resetViewButton, pickButton)
  center.append(previewHost, sceneStatus, viewBar)

  propertiesPanel = el('aside', 'mts-properties')
  propertiesPanel.id = 'material-theme-properties'
  propertiesPanel.setAttribute('aria-label', '当前槽位参数')
  propertiesHandle.setAttribute('aria-controls', propertiesPanel.id)
  workspace.append(slotsNav, center, propertiesPanel, slotsHandle, propertiesHandle)
  dialog.append(header, noticeElement, workspace)

  function open(): void {
    if (signal?.aborted) {
      destroy()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    setThemeState(defaultNewTheme(), null)
    resetMerge()
    disposeInitialSelects = initializeStudioSelects(dialog, { menuRoot: dialog })
    const narrow = globalThis.matchMedia?.('(max-width: 800px)').matches ?? false
    setPanel('slots', slotsNav, slotsHandle, !narrow)
    setPanel('properties', propertiesPanel, propertiesHandle, !narrow)
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault()
      handleEscape()
    })
    dialog.addEventListener('click', (event) => {
      if (moreDetails.open && !moreDetails.contains(event.target as Node)) moreDetails.open = false
    })
    dialog.addEventListener('close', () => destroy())
    dialog.addEventListener(
      'keydown',
      (event) => {
        if (
          confirmationCancel ||
          event.isComposing ||
          !(event.metaKey || event.ctrlKey) ||
          event.altKey ||
          event.key.toLowerCase() !== 'z'
        ) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        if (event.shiftKey) stepHistory(redoStack, undoStack)
        else stepHistory(undoStack, redoStack)
      },
      { capture: true },
    )
    doc.body.append(dialog)
    dialog.showModal()
    backButton.focus()
    previewTransitionEnd = transition.begin({
      host: center,
      indicator: true,
      label: '正在准备材质预览',
      tone: previewTone(draft?.baseStyle),
      durationMs: 260,
      minVisibleMs: 300,
    })
    previewPromise = nextAnimationFrame().then(() => {
      if (closed) return null
      if (!mountPreview) throw new Error('当前 3D 预览不可用，请稍后再打开。')
      return mountPreview({
        container: previewHost,
        signal: requestSignal,
        onPick(slotId) {
          if (!picking || busy || !libraryReady) return
          setPanel('slots', slotsNav, slotsHandle, true)
          selectSlot(slotId)
        },
        onReady(info = {}) {
          if (closed) return
          hasCourtyard = info.hasCourtyard
          sceneStatus.hidden = true
          resetViewButton.disabled = pickButton.disabled = false
          const floorEntries = (info.floors || []).map(({ id, name }) => [id, name] as const)
          const floorOptions: Array<readonly [string, string]> =
            floorEntries.length > 1 ? [['all', '全部楼层'], ...floorEntries] : [...floorEntries]
          setSelectOptions(floorSelect, floorOptions)
          floorSelect.value = floorOptions.some(([id]) => id === info.activeFloorId)
            ? String(info.activeFloorId)
            : floorOptions[0]?.[0] || ''
          floorSelect.hidden = floorEntries.length < 2
          syncStudioSelect(floorSelect)
          courtyardHint.textContent = hasCourtyard === false ? '本户型没有庭院，可预先配置室外材质。' : ''
          const end = previewTransitionEnd
          previewTransitionEnd = null
          end?.()
        },
        onError: handlePreviewError,
        onEscape: handleEscape,
      })
    })
    previewPromise
      .then((session) => {
        if (closed) return
        if (!session) throw new Error('当前 3D 预览不可用，请稍后再打开。')
        preview = session
        updatePreview()
      })
      .catch(handlePreviewError)
    void loadThemeLibrary()
  }

  return { open, destroy }
}

export async function openMaterialThemeStudio(
  options: MaterialThemeStudioOptions,
): Promise<MaterialThemeDocument | null> {
  if (options.signal?.aborted) return null
  if (document.querySelector('.material-theme-studio[open]')) return null
  return new Promise<MaterialThemeDocument | null>((resolve, reject) => {
    const controller = createStudio(options, resolve, reject)
    try {
      controller.open()
    } catch (error) {
      controller.destroy(error)
    }
  })
}
