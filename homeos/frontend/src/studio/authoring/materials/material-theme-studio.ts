/**
 * 全屏 DIY 材质工作台（上游 `theme-studio.js`）。
 *
 * 布局与上游对齐：**左 = 材质槽位列表 / 中 = 户型实时预览 / 右 = 当前槽位参数**。
 *
 * ## 为什么预览要「搬画布」而不是另开一个渲染器
 *
 * 上游让宿主把**编辑器自己的画布**挂进工作台（`mountPreview`），关掉时再放回去。
 * 这样预览里的东西就是最终效果（同一份场景、同一套光照、同一台相机），不需要维护
 * 第二套渲染管线，也避免「工作台里好看、回到编辑器变形」这类不一致。
 *
 * 本仓库编辑器本来就做过同样的事（导出面板把 `threeRenderer.domElement` 挂进
 * `#export-preview-stage`），这里复用同一条链路。
 *
 * ## 继承语义
 *
 * 每个槽位的每一项都可以是「继承基底」：没有显式值的项显示「继承基底」并留空，
 * 有值的项才写进主题。这比「永远写全量」重要 —— 后者会让主题与基底风格脱钩，
 * 换基底后旧的每一项都把人拽回原样。
 */

import {
  MATERIAL_THEME_SLOT_GROUPS,
  MATERIAL_THEME_SLOTS,
  colorToHex,
  materialThemeSlotBaseColor,
} from './material-theme-slots'
import {
  fetchMaterialTheme,
  normalizeMaterialThemeDocument,
  type MaterialThemeDocument,
  type MaterialThemeSlotValue,
} from './material-theme-source'
import { syncHtmlRangeProgress } from '@/studio/shared/util/range-progress'
import './material-theme-studio.css'

const STYLE_OPTIONS: ReadonlyArray<readonly [string, string]> = [
  ['default', '深蓝静境'],
  ['warm-wood', '暖阳原木'],
  ['natural-wood', '自然木语'],
]

/** 材质来源页签：纯色 / 官方材质 / 我的材质。 */
type SourceTab = 'color' | 'builtin' | 'uploaded'

interface BuiltinMaterial {
  id: string
  name: string
  category?: string
  url?: string
  thumbUrl?: string
  builtin?: boolean
}

interface MaterialThemeStudioOptions {
  /** 当前场景风格（新建主题的默认基底）。 */
  sceneStyle: string
  /** 当前生效的主题 id（打开时定位到它）。 */
  materialThemeId: string | null
  /** 把编辑器画布挂进预览宿主；返回「放回原处」的清理函数。 */
  mountPreview?: (host: HTMLElement) => (() => void) | null
  /** 宿主尺寸变化后重算渲染器尺寸（传入预览宿主，按它的尺寸算）。 */
  resizePreview?: (host: HTMLElement) => void
  /** 重置到默认机位（预览左下角按钮）。 */
  resetCamera?: () => void
  /** 当前户型是否有庭院（决定「室外环境」组的提示语）。 */
  hasCourtyard?: boolean
  /** 预览回调：传草稿让 3D 立即变化；传 `null` 表示恢复原状。 */
  onApply: (theme: MaterialThemeDocument | null) => void
  /** 关闭（无论保存与否）。 */
  onClose?: () => void
  /** 「清除当前主题」：把场景恢复成只用基底风格（主题本体不删）。 */
  onCleared?: () => void
  /** 保存成功：调用方据此把「当前主题 id」写回文档。 */
  onSaved?: (theme: MaterialThemeDocument) => void
  /** 主题库或材质库变更后的通知（编辑器据此重建）。 */
  onLibraryChange?: () => void
  signal?: AbortSignal
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function button(label: string, onClick: () => void, className = ''): HTMLButtonElement {
  const node = el('button', className, label)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

/** 槽位 → 材质库分类（与后端 `normalize_category` 的取值一致）。 */
function materialCategoryForSlot(slotId: string): string {
  if (slotId.startsWith('courtyard') || slotId === 'wall') return 'wall'
  if (slotId === 'rug' || slotId === 'curtain' || slotId === 'sofaFabric' || slotId === 'bedding') return 'fabric'
  if (slotId === 'countertop' || slotId === 'courtyardStone') return 'stone'
  if (slotId === 'metalFrame' || slotId === 'appliance') return 'metal'
  return 'wood'
}

function blankTheme(sceneStyle: string): MaterialThemeDocument {
  return {
    id: '',
    revision: 0,
    name: '我的材质主题',
    baseStyle: STYLE_OPTIONS.some(([id]) => id === sceneStyle) ? sceneStyle : 'default',
    slots: {},
  }
}

/** 从主题库接口拉材质（内置 + 用户上传）。失败时只是没有可选材质，不阻断编辑。 */
async function loadMaterials(signal?: AbortSignal): Promise<BuiltinMaterial[]> {
  try {
    const response = await fetch('/api/v1/materials', { credentials: 'same-origin', signal })
    if (!response.ok) return []
    const payload = await response.json().catch(() => null)
    const builtin = Array.isArray(payload?.builtin) ? payload.builtin : []
    const uploaded = Array.isArray(payload?.uploaded) ? payload.uploaded : []
    return [...builtin, ...uploaded].filter((item: any) => item && typeof item.id === 'string')
  } catch {
    return []
  }
}

/* ── 颜色工具：由基底色生成一排「同族」候选色，避免给用户一个空取色板 ───────── */

function rgbToHsl(hex: number): [number, number, number] {
  const r = ((hex >> 16) & 255) / 255
  const g = ((hex >> 8) & 255) / 255
  const b = (hex & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const lightness = (max + min) / 2
  if (max === min) return [0, 0, lightness]
  const delta = max - min
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min)
  let hue = 0
  if (max === r) hue = ((g - b) / delta + (g < b ? 6 : 0)) / 6
  else if (max === g) hue = ((b - r) / delta + 2) / 6
  else hue = ((r - g) / delta + 4) / 6
  return [hue, saturation, lightness]
}

function hslToHex(hue: number, saturation: number, lightness: number): number {
  const wrap = (value: number) => ((value % 1) + 1) % 1
  const channel = (offset: number) => {
    const t = wrap(hue + offset)
    const q = lightness < 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation
    const p = 2 * lightness - q
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  const toByte = (value: number) => Math.max(0, Math.min(255, Math.round(value * 255)))
  return (toByte(channel(1 / 3)) << 16) | (toByte(channel(0)) << 8) | toByte(channel(-1 / 3))
}

/** 12 个候选色：明暗三档 × 相邻色相。 */
function paletteFor(base: number): number[] {
  const [hue, saturation, lightness] = rgbToHsl(base)
  const swatches: number[] = [base]
  for (const hueShift of [-0.045, 0, 0.045]) {
    for (const lightShift of [-0.12, 0, 0.12]) {
      if (hueShift === 0 && lightShift === 0) continue
      swatches.push(
        hslToHex(
          hue + hueShift,
          Math.min(1, Math.max(0, saturation * (lightShift === 0 ? 1 : 0.9))),
          Math.min(0.94, Math.max(0.08, lightness + lightShift)),
        ),
      )
    }
  }
  return [...new Set(swatches)].slice(0, 12)
}

export async function openMaterialThemeStudio(options: MaterialThemeStudioOptions): Promise<void> {
  const {
    sceneStyle,
    materialThemeId,
    mountPreview,
    resizePreview,
    resetCamera,
    hasCourtyard = false,
    onApply,
    onClose,
    onSaved,
    onCleared,
    onLibraryChange,
    signal,
  } = options
  if (document.querySelector('.material-theme-studio[open]')) return

  let restoreGeneration = ''
  const loadThemeLibrary = async (): Promise<MaterialThemeDocument[]> => {
    try {
      const response = await fetch('/api/v1/material-themes?forDeletion=true', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
      })
      if (!response.ok) return []
      const payload = await response.json().catch(() => null)
      restoreGeneration = typeof payload?.restoreGeneration === 'string' ? payload.restoreGeneration : ''
      const items = Array.isArray(payload?.themes) ? payload.themes : Array.isArray(payload?.items) ? payload.items : []
      return items
        .map(normalizeMaterialThemeDocument)
        .filter((theme: MaterialThemeDocument | null): theme is MaterialThemeDocument => !!theme)
    } catch {
      return []
    }
  }
  let [themes, materials] = await Promise.all<[Promise<MaterialThemeDocument[]>, Promise<BuiltinMaterial[]>]>([
    loadThemeLibrary(),
    loadMaterials(signal),
  ])
  if (signal?.aborted) return

  const dialog = el('dialog', 'material-theme-studio')
  dialog.setAttribute('aria-labelledby', 'material-theme-studio-title')

  let draft = blankTheme(sceneStyle)
  let originalId: string | null = null
  let selectedSlot = 'floorWood' as keyof typeof MATERIAL_THEME_SLOTS
  let sourceTab: SourceTab = 'color'
  const undoStack: string[] = []
  const redoStack: string[] = []
  let restorePreview: (() => void) | null = null
  let statusTimer = 0

  const snapshot = () => JSON.stringify(draft)
  const pushHistory = () => {
    undoStack.push(snapshot())
    if (undoStack.length > 50) undoStack.shift()
    redoStack.length = 0
  }

  /* ── 头部 ──────────────────────────────────────────────────────────── */

  const header = el('header', 'mts-header')
  const heading = el('div', 'mts-heading')
  const title = el('h1', '', 'DIY 材质主题')
  title.id = 'material-theme-studio-title'
  heading.append(
    button('← 返回', () => close(false), 'mts-back'),
    title,
  )

  const nameInput = el('input')
  nameInput.type = 'text'
  nameInput.maxLength = 80
  nameInput.placeholder = '输入主题名称'
  nameInput.autocomplete = 'off'
  nameInput.addEventListener('input', () => {
    draft = { ...draft, name: nameInput.value }
  })
  nameInput.addEventListener('change', () => applyDraft())

  /**
   * 「基底」不再给下拉：主题只是叠在**当前场景风格**之上的一层覆盖。
   *
   * 3D 工作台换了 `baseStyle` 并不会切换场景风格（那要走 `applyPreviewStyle` 并写脏文档，
   * 取消工作台时无法原样恢复），此前表现为「切了基底，预览一点没变」。
   * `baseStyle` 字段继续随主题保存给 2D 自动导图用（它靠这个字段选基底）。
   */
  const baseStyleNote = el('span', 'mts-muted', STYLE_OPTIONS.find(([id]) => id === draft.baseStyle)?.[1] || '默认')

  const themeSelect = el('select')
  themeSelect.addEventListener('change', () => {
    const found = themes.find((theme) => theme.id === themeSelect.value)
    if (!found) return
    pushHistory()
    openTheme(found)
  })

  const identity = el('div', 'mts-identity')
  identity.append(
    field('主题名称', nameInput),
    field('基底（跟随当前场景风格）', baseStyleNote),
    field('主题库', themeSelect),
  )

  const actions = el('div', 'mts-actions')
  const more = el('details', 'mts-more')
  const moreTrigger = el('summary', 'mts-more-trigger', '更多')
  const moreMenu = el('div', 'mts-more-menu')
  const moreItem = (label: string, act: () => void) =>
    button(
      label,
      () => {
        more.open = false
        act()
      },
      'mts-quiet',
    )
  moreMenu.append(
    moreItem('复制主题', () => {
      pushHistory()
      draft = { ...deepClone(draft), id: '', revision: 0, name: `${draft.name || '我的材质主题'} 副本` }
      originalId = null
      render()
    }),
    moreItem('恢复基底', () => {
      pushHistory()
      draft = { ...draft, slots: {} }
      applyDraft()
    }),
    moreItem('清除当前主题', () => clearTheme()),
    moreItem('删除主题', () => void removeTheme()),
  )
  more.append(moreTrigger, moreMenu)
  actions.append(
    button('撤销', () => undo()),
    button('重做', () => redo()),
    button('＋ 新建', () => {
      pushHistory()
      draft = blankTheme(draft.baseStyle)
      originalId = null
      sourceTab = 'color'
      render()
    }),
    more,
    button('保存并关闭', () => void save(), 'mts-primary'),
  )
  header.append(heading, identity, actions)

  /* ── 工作区 ────────────────────────────────────────────────────────── */

  const workspace = el('div', 'mts-workspace')
  const slotsColumn = el('nav', 'mts-slots')
  slotsColumn.id = 'material-theme-slots'
  slotsColumn.setAttribute('aria-label', '材质槽位')

  const centerColumn = el('section', 'mts-center')
  centerColumn.setAttribute('aria-label', '户型实时预览')
  const previewHost = el('div', 'mts-preview')
  const sceneStatus = el('p', 'mts-scene-status', '预览与编辑器同一场景 · 所见即所得')
  sceneStatus.setAttribute('role', 'status')
  const viewBar = el('div', 'mts-view-bar')
  const resetViewButton = button('重置视角', () => resetCamera?.())
  resetViewButton.disabled = !resetCamera
  viewBar.append(resetViewButton, el('span', 'mts-muted', '拖动旋转 · 滚轮缩放'))
  centerColumn.append(previewHost, sceneStatus, viewBar)

  const properties = el('aside', 'mts-properties')
  properties.id = 'material-theme-properties'
  properties.setAttribute('aria-label', '当前槽位参数')

  workspace.append(slotsColumn, centerColumn, properties)
  dialog.append(header, workspace)
  document.body.append(dialog)

  function field(labelText: string, control: HTMLElement): HTMLElement {
    const wrapper = el('label', 'mts-field')
    wrapper.append(el('span', '', labelText), control)
    return wrapper
  }

  /* ── 应用 / 渲染 ───────────────────────────────────────────────────── */

  function applyDraft(): void {
    onApply(
      normalizeMaterialThemeDocument({
        ...draft,
        id: draft.id || `mtheme:${'0'.repeat(32)}`,
        revision: draft.revision || 1,
      }),
    )
  }

  function render(): void {
    renderIdentity()
    renderSlots()
    renderProperties()
  }

  function renderIdentity(): void {
    nameInput.value = draft.name
    baseStyleNote.textContent = STYLE_OPTIONS.find(([id]) => id === draft.baseStyle)?.[1] || '默认'
    themeSelect.replaceChildren()
    const none = el('option', '', '（未保存的新主题）')
    none.value = ''
    themeSelect.append(none)
    for (const theme of themes) {
      const option = el('option', '', `${theme.name}（r${theme.revision}）`)
      option.value = theme.id
      themeSelect.append(option)
    }
    themeSelect.value = draft.id || ''
  }

  function slotColor(slotId: keyof typeof MATERIAL_THEME_SLOTS): string {
    const value = draft.slots[slotId]
    const base = materialThemeSlotBaseColor(slotId)
    return value?.color || (value?.textureId ? '#8a8f96' : colorToHex(base))
  }

  function renderSlots(): void {
    slotsColumn.replaceChildren()
    for (const group of MATERIAL_THEME_SLOT_GROUPS) {
      const groupNode = el('section', 'mts-slot-group')
      groupNode.append(el('h2', '', group))
      for (const slotId of Object.keys(MATERIAL_THEME_SLOTS) as Array<keyof typeof MATERIAL_THEME_SLOTS>) {
        const slot = MATERIAL_THEME_SLOTS[slotId]
        if (slot.group !== group) continue
        const item = button(
          slot.name,
          () => {
            selectedSlot = slotId
            render()
          },
          'mts-slot',
        )
        item.dataset.slot = slotId
        item.setAttribute('aria-pressed', String(selectedSlot === slotId))
        const swatch = el('span', 'mts-slot-swatch')
        swatch.style.background = slotColor(slotId)
        item.prepend(swatch)
        if (draft.slots[slotId]) item.classList.add('is-overridden')
        groupNode.append(item)
      }
      // 室外组：户型没有庭院时给一句提示（上游同）。
      if (group === MATERIAL_THEME_SLOT_GROUPS[MATERIAL_THEME_SLOT_GROUPS.length - 1] && !hasCourtyard) {
        groupNode.append(el('p', 'mts-muted', '本户型没有庭院，可先配置室外材质。'))
      }
      slotsColumn.append(groupNode)
    }
  }

  /** 写入当前槽位：`null` 表示清空（回到继承基底）。 */
  function updateSlot(patch: MaterialThemeSlotValue | null): void {
    pushHistory()
    const slots = { ...draft.slots }
    // `color: undefined` 这类「显式置空」的键必须剔除：留着会让 `Object.keys().length` 为 1，
    // 「重置此槽位」按钮显示为可点，但槽位其实什么都没写（保存后还是继承基底）。
    const cleanedPatch = patch
      ? Object.fromEntries(Object.entries(patch).filter(([, patchValue]) => patchValue !== undefined))
      : null
    if (!cleanedPatch || Object.keys(cleanedPatch).length === 0) delete slots[selectedSlot]
    else slots[selectedSlot] = cleanedPatch as MaterialThemeSlotValue
    draft = { ...draft, slots }
    applyDraft()
    renderSlots()
    renderProperties()
  }

  function currentValue(): MaterialThemeSlotValue {
    return draft.slots[selectedSlot] || {}
  }

  function renderProperties(): void {
    const slot = MATERIAL_THEME_SLOTS[selectedSlot]
    const value = currentValue()
    properties.replaceChildren()

    const titleRow = el('div', 'mts-property-title')
    const reset = button('重置此槽位', () => updateSlot(null), 'mts-quiet')
    reset.disabled = !Object.keys(value).length
    titleRow.append(el('h2', '', slot.name), reset)
    properties.append(titleRow)

    // 材质来源页签（只有允许贴图的槽才有）。
    if (slot.texture) {
      const tabs = el('div', 'mts-tabs')
      tabs.setAttribute('aria-label', '材质来源')
      for (const [id, label] of [
        ['color', '纯色'],
        ['builtin', '官方材质'],
        ['uploaded', '我的材质'],
      ] as const) {
        const tab = button(label, () => {
          if (id === 'color' && value.textureId) updateSlot({ ...value, textureId: undefined })
          sourceTab = id
          renderProperties()
        })
        tab.dataset.materialTab = id
        tab.setAttribute('aria-pressed', String(sourceTab === id))
        tabs.append(tab)
      }
      properties.append(tabs)
    }

    const tuning = el('section', 'mts-tuning')
    tuning.setAttribute('aria-label', '材质微调')
    tuning.append(colorSection(slot, value))
    if (slot.texture && sourceTab !== 'color') tuning.append(materialPicker(value))
    tuning.append(...adjustmentSection(slot, value))
    properties.append(tuning)
  }

  /** 颜色区：继承基底 + 取色器 + 候选色板。 */
  function colorSection(
    slot: (typeof MATERIAL_THEME_SLOTS)[keyof typeof MATERIAL_THEME_SLOTS],
    value: MaterialThemeSlotValue,
  ): HTMLElement {
    const section = el('section', 'mts-color-panel')
    section.append(el('h3', 'mts-property-subtitle', '颜色'))
    const base = colorToHex(materialThemeSlotBaseColor(slot.id))
    const inherits = !value.color && !value.textureId

    const inheritRow = el('label', 'mts-inherit-row')
    const inheritCheckbox = el('input')
    inheritCheckbox.type = 'checkbox'
    inheritCheckbox.checked = inherits
    const inheritSwatch = el('span', 'mts-inherit-swatch')
    inheritSwatch.style.background = base
    inheritCheckbox.addEventListener('change', () => {
      if (inheritCheckbox.checked) updateSlot({ ...value, color: undefined, textureId: undefined })
      else updateSlot({ ...value, color: value.color || base })
    })
    inheritRow.append(
      inheritCheckbox,
      inheritSwatch,
      el('span', '', inherits ? '继承基底' : '跟随基底颜色'),
      el('span', 'mts-inherit-value', inherits ? base.toUpperCase() : ''),
    )
    section.append(inheritRow)

    const colorRow = el('div', 'mts-color-row')
    const colorInput = el('input', 'mts-color-input')
    colorInput.type = 'color'
    colorInput.value = value.color || base
    colorInput.disabled = Boolean(value.textureId)
    colorInput.addEventListener('change', () =>
      updateSlot({ ...value, color: colorInput.value.toLowerCase(), textureId: undefined }),
    )
    const readout = el('output', 'mts-color-readout', value.color ? value.color.toUpperCase() : '继承基底')
    colorRow.append(colorInput, readout)
    section.append(colorRow)

    const swatchRow = el('div', 'mts-colors')
    for (const swatchColor of paletteFor(materialThemeSlotBaseColor(slot.id))) {
      const hex = colorToHex(swatchColor)
      const chip = button('', () => updateSlot({ ...value, color: hex, textureId: undefined }), 'mts-swatch')
      chip.style.background = hex
      chip.title = hex.toUpperCase()
      chip.setAttribute('aria-label', hex.toUpperCase())
      if (value.color === hex) chip.classList.add('is-active')
      swatchRow.append(chip)
    }
    section.append(swatchRow)
    return section
  }

  /** 材质库（官方 / 我的）。 */
  function materialPicker(value: MaterialThemeSlotValue): HTMLElement {
    const section = el('section', 'mts-picker')
    const library = el('div', 'mts-library')
    library.setAttribute('role', 'region')
    library.setAttribute('aria-label', '材质列表')
    const wanted = sourceTab === 'uploaded' ? materials.filter((item) => item.builtin === false) : materials
    const list = wanted.length ? wanted : materials
    for (const material of list) {
      const item = button(
        '',
        () => {
          updateSlot({ ...value, textureId: material.id, color: undefined })
        },
        'mts-material',
      )
      item.title = material.name
      const thumb = el('img')
      thumb.src = material.thumbUrl || material.url || ''
      thumb.alt = material.name
      /*
       * 不用 `loading="lazy"`：材质库一屏最多几十张小图，外层又是 208px 高的滚动容器，
       * Chromium 会先把它们换成占位符（控制台那条 "Images loaded lazily and replaced
       * with placeholders. Load events are deferred." 就是它），打开工作台时整片灰块、
       * 滚动才逐张补图。这里直接加载，解码仍放异步线程，不阻塞渲染。
       */
      thumb.decoding = 'async'
      item.append(thumb)
      if (value.textureId === material.id) item.classList.add('is-active')
      library.append(item)
    }
    if (!list.length) library.append(el('p', 'mts-muted', '还没有可用材质，可在「我的材质」里上传。'))

    const upload = el('input')
    upload.type = 'file'
    upload.accept = 'image/jpeg,image/png,image/webp'
    upload.className = 'mts-upload-input'
    upload.addEventListener('change', () => void uploadTexture(upload))
    const uploadButton = el('label', 'mts-upload-button')
    uploadButton.append(upload, el('span', '', '上传贴图（JPG / PNG / WebP，≤ 8 MB）'))
    section.append(library, uploadButton)
    return section
  }

  /**
   * 微调滑块与选项。
   *
   * 每行是「标签 + 数值胶囊」上排、滑块下排：
   * - 数值胶囊是**按钮**：点一下把这个字段退回「继承基底」（比再点一次滑块猜值快）；
   * - 滑块复用全站 `hos-range-ui`；未设置时只把强调色换成中性灰（胶囊同时写着「继承基底」），
   *   不再画虚线轨道 + 空心拇指 —— 300px 宽的面板里那个样子更像控件坏了；
   * - 拖动时胶囊实时显示当前值，松手才写进主题（避免每像素一次历史）。
   */
  function adjustmentSection(
    slot: (typeof MATERIAL_THEME_SLOTS)[keyof typeof MATERIAL_THEME_SLOTS],
    value: MaterialThemeSlotValue,
  ): HTMLElement[] {
    const nodes: HTMLElement[] = []

    /** 一行「标签 + 可点胶囊」。`onReset` 为空表示该字段没有「继承」语义。 */
    const rowHead = (label: string, readout: string, inherited: boolean, onReset?: () => void) => {
      const head = el('div', 'mts-slider-head')
      head.append(el('span', 'mts-slider-label', label))
      const pill = onReset ? button(readout, onReset, 'mts-value-pill') : el('span', 'mts-value-pill', readout)
      pill.classList.toggle('is-inherited', inherited)
      if (onReset) {
        pill.title = inherited ? '当前继承基底' : '点击恢复为继承基底'
        ;(pill as HTMLElement).setAttribute('aria-label', `${label}：${readout}`)
      }
      head.append(pill)
      return { head, pill }
    }

    const slider = (
      key: 'scaleMeters' | 'roughness' | 'metalness' | 'tone',
      label: string,
      min: number,
      max: number,
      step: number,
      format: (input: number) => string,
    ) => {
      const raw = value[key]
      const hasValue = typeof raw === 'number'
      // 几何与配色统一走 `main.css` 的 `hos-range-ui`：同屏检查器 / 材质槽 / 吸附距离
      // 都是这套 8px 胶囊轨道 + 16px 圆点，工作台不再自带一条细轨。
      const input = el('input', 'mts-range hos-range-ui')
      input.type = 'range'
      input.min = String(min)
      input.max = String(max)
      input.step = String(step)
      // 继承时把拇指摆在「中间偏基值」的位置：放在最左会让人以为可以往左调。
      input.value = String(hasValue ? raw : (min + max) / 2)
      input.setAttribute('aria-label', label)
      const { head, pill } = rowHead(label, hasValue ? format(raw) : '继承基底', !hasValue, () =>
        updateSlot({ ...currentValue(), [key]: undefined }),
      )
      const paint = (live: boolean) => {
        const numeric = Number(input.value)
        // `hos-range-ui` 的左侧填充靠 `--progress-pct` 裁切，由这条工具同步。
        syncHtmlRangeProgress(input)
        input.classList.toggle('is-inherited', !hasValue && !live)
        pill.textContent = hasValue || live ? format(numeric) : '继承基底'
        pill.classList.toggle('is-inherited', !hasValue && !live)
      }
      paint(false)
      input.addEventListener('input', () => paint(true))
      input.addEventListener('change', () => updateSlot({ ...value, [key]: Number(input.value) }))
      const row = el('div', 'mts-slider')
      row.append(head, input)
      nodes.push(row)
    }

    if (slot.texture) slider('scaleMeters', '平铺尺寸 / m', 0.05, 8, 0.05, (input) => input.toFixed(2))
    if (slot.rotate) {
      const rotateSelect = el('select')
      for (const degrees of [0, 90, 180, 270]) {
        const option = el('option', '', `${degrees}°`)
        option.value = String(degrees)
        rotateSelect.append(option)
      }
      rotateSelect.value = String(value.rotation ?? 0)
      rotateSelect.addEventListener('change', () => updateSlot({ ...value, rotation: Number(rotateSelect.value) }))
      const row = el('div', 'mts-inline-field')
      row.append(el('span', 'mts-slider-label', '旋转'), rotateSelect)
      nodes.push(row)
    }
    if (slot.mirror) {
      const checkbox = el('input')
      checkbox.type = 'checkbox'
      checkbox.checked = value.mirror === true
      checkbox.addEventListener('change', () => updateSlot({ ...value, mirror: checkbox.checked }))
      const toggle = el('span', 'mts-switch')
      toggle.append(checkbox, el('span', 'mts-switch-track'))
      const row = el('label', 'mts-inline-field')
      row.append(el('span', 'mts-slider-label', '镜像平铺'), toggle)
      nodes.push(row)
    }
    slider('roughness', '粗糙度', 0, 1, 0.01, (input) => input.toFixed(2))
    if (slot.metalness) slider('metalness', '金属度', 0, 1, 0.01, (input) => input.toFixed(2))
    if (slot.tone) slider('tone', '明暗', -20, 20, 1, (input) => (input > 0 ? `+${input}` : String(input)))
    return nodes
  }

  function setStatus(message: string, isError = false): void {
    window.clearTimeout(statusTimer)
    sceneStatus.textContent = message
    sceneStatus.classList.toggle('is-error', isError)
    if (message) statusTimer = window.setTimeout(() => setSceneStatusIdle(), 6000)
  }

  function setSceneStatusIdle(): void {
    sceneStatus.textContent = '预览与编辑器同一场景 · 所见即所得'
    sceneStatus.classList.remove('is-error')
  }

  function undo(): void {
    const previous = undoStack.pop()
    if (!previous) return
    redoStack.push(snapshot())
    draft = JSON.parse(previous) as MaterialThemeDocument
    applyDraft()
    render()
  }

  function redo(): void {
    const next = redoStack.pop()
    if (!next) return
    undoStack.push(snapshot())
    draft = JSON.parse(next) as MaterialThemeDocument
    applyDraft()
    render()
  }

  function openTheme(theme: MaterialThemeDocument): void {
    draft = deepClone(theme)
    originalId = theme.id
    sourceTab = Object.values(draft.slots).some((entry) => entry?.textureId) ? 'builtin' : 'color'
    selectedSlot = (Object.keys(draft.slots)[0] as keyof typeof MATERIAL_THEME_SLOTS) || 'floorWood'
    applyDraft()
    render()
  }

  async function uploadTexture(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0]
    if (!file) return
    if (file.size > 8 * 1024 * 1024) {
      setStatus('单张图片不得超过 8 MB。', true)
      return
    }
    const params = new URLSearchParams({
      name: file.name,
      // 分类按槽位推断：一律写 `wood` 会让上传的布艺 / 石材在材质库筛选里全被标成木纹。
      category: materialCategoryForSlot(selectedSlot),
      target: String(selectedSlot).startsWith('floor') ? 'floor' : 'standard',
    })
    try {
      setStatus('正在上传…')
      const response = await fetch(`/api/v1/materials/user?${params}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': file.type || 'application/octet-stream' },
        body: file,
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload?.id) {
        setStatus(payload?.message || payload?.detail || '上传失败，请重试。', true)
        return
      }
      materials.unshift(payload as BuiltinMaterial)
      sourceTab = 'uploaded'
      updateSlot({ ...currentValue(), textureId: payload.id, color: undefined })
      onLibraryChange?.()
      setStatus('已上传并应用。')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '上传失败，请重试。', true)
    } finally {
      input.value = ''
    }
  }

  async function save(): Promise<void> {
    // 名字以输入框为准：`input` 事件在某些输入法/程序化赋值下可能没触发，
    // 只读草稿会把用户刚敲的名字丢掉。
    const typedName = nameInput.value.trim()
    if (typedName && typedName !== draft.name) draft = { ...draft, name: typedName }
    if (!draft.name.trim()) {
      setStatus('请填写主题名称。', true)
      nameInput.focus()
      return
    }
    const body = JSON.stringify({
      name: draft.name.trim(),
      baseStyle: draft.baseStyle,
      slots: draft.slots,
      ...(draft.id ? { expectedRevision: draft.revision } : {}),
    })
    try {
      setStatus('正在保存…')
      const response = await fetch(
        draft.id ? `/api/v1/material-themes/${draft.id.slice(7)}` : '/api/v1/material-themes',
        {
          method: draft.id ? 'PUT' : 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body,
        },
      )
      const payload = await response.json().catch(() => null)
      if (response.status === 409) {
        const conflictDetail = payload?.detail || payload || {}
        if (
          conflictDetail?.code === 'MATERIAL_THEME_REVISION_CONFLICT' ||
          payload?.detail?.code === 'MATERIAL_THEME_REVISION_CONFLICT'
        ) {
          // 主题库在别处更新过：刷新列表但保留当前草稿，允许另存。
          themes = await loadThemeLibrary()
          renderIdentity()
          setStatus('主题库已更新，未保存。当前草稿可另存，请从主题库重新选择。', true)
          return
        }
        setStatus(conflictDetail?.message || '此主题已在其他窗口更新，请重新打开。', true)
        return
      }
      const saved = normalizeMaterialThemeDocument(payload)
      if (!response.ok || !saved) {
        setStatus(payload?.detail?.message || payload?.message || '保存失败，请重试。', true)
        return
      }
      const existingIndex = themes.findIndex((theme) => theme.id === saved.id)
      if (existingIndex >= 0) themes[existingIndex] = saved
      else themes.unshift(saved)
      draft = deepClone(saved)
      originalId = saved.id
      onApply(saved)
      onSaved?.(saved)
      onLibraryChange?.()
      close(true)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '保存失败，请重试。', true)
    }
  }

  function clearTheme(): void {
    draft = blankTheme(draft.baseStyle)
    originalId = null
    onApply(null)
    onCleared?.()
    render()
    setStatus('已清除当前主题，场景回到基底风格。')
  }

  async function removeTheme(): Promise<void> {
    if (!draft.id) {
      setStatus('新主题尚未保存，无需删除。', true)
      return
    }
    if (!globalThis.confirm?.(`删除材质主题「${draft.name}」？`)) return
    try {
      const deletedThemeId = draft.id
      const deleteParams = new URLSearchParams({
        expectedRevision: String(draft.revision),
        restoreGeneration: restoreGeneration,
      })
      const response = await fetch(`/api/v1/material-themes/${deletedThemeId.slice(7)}?${deleteParams}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      })
      if (response.status === 409) {
        const payload = await response.json().catch(() => null)
        const detail = payload?.detail || payload || {}
        if (detail?.code === 'MATERIAL_THEME_REVISION_CONFLICT') {
          themes = await loadThemeLibrary()
          const latest = themes.find((theme) => theme.id === deletedThemeId)
          if (latest) openTheme(latest)
          else {
            draft = blankTheme(draft.baseStyle)
            originalId = null
            onApply(null)
            render()
          }
          setStatus(
            '主题库已更新，未删除。' + (latest ? '请核对新版后再确认。' : '当前草稿可另存，请从主题库重新选择。'),
            true,
          )
          return
        }
        setStatus(detail?.message || '该主题仍被仪表盘引用，无法删除。', true)
        return
      }
      if (!response.ok && response.status !== 204) {
        setStatus('删除失败，请重试。', true)
        return
      }
      const index = themes.findIndex((theme) => theme.id === draft.id)
      if (index >= 0) themes.splice(index, 1)
      draft = blankTheme(draft.baseStyle)
      originalId = null
      onApply(null)
      onLibraryChange?.()
      render()
      setStatus('已删除。')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '删除失败，请重试。', true)
    }
  }

  function close(saved: boolean): void {
    if (!saved) {
      // 未保存：恢复打开时的主题（没有就回到基底）。
      const original = originalId ? themes.find((theme) => theme.id === originalId) : null
      onApply(original ?? null)
    }
    restorePreview?.()
    restorePreview = null
    window.clearTimeout(statusTimer)
    window.removeEventListener('resize', handleResize)
    dialog.close()
    dialog.remove()
    onClose?.()
  }

  function handleResize(): void {
    resizePreview?.(previewHost)
  }

  // 打开时定位到「当前生效的主题」；没有就停在草稿态。
  const initial = materialThemeId ? await fetchMaterialTheme(materialThemeId, { signal }).catch(() => null) : null
  if (initial) {
    const index = themes.findIndex((theme) => theme.id === initial.id)
    if (index >= 0) themes[index] = initial
    else themes.unshift(initial)
    openTheme(initial)
  } else {
    render()
  }

  // 把编辑器画布挂进来：预览就是最终效果，不需要第二套渲染。
  dialog.showModal()
  restorePreview = mountPreview?.(previewHost) ?? null
  if (!restorePreview) setStatus('预览不可用：编辑器画布未就绪。', true)
  // 两帧：第一帧 DOM 布局完成，第二帧容器尺寸稳定 —— 渲染器尺寸必须按后者算。
  requestAnimationFrame(() => {
    resizePreview?.(previewHost)
    requestAnimationFrame(() => resizePreview?.(previewHost))
  })
  window.addEventListener('resize', handleResize)

  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    close(false)
  })
}

function deepClone<T>(value: T): T {
  return typeof structuredClone === 'function' ? structuredClone(value) : (JSON.parse(JSON.stringify(value)) as T)
}
