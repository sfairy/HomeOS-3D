/** 仪表盘日夜设置：侧栏入口、设置弹窗、预览相位、备用外观与控件锁色。对齐 1.0.0 `day-night-editor.js`。 */

import { listMaterialThemes, type MaterialThemeDocument } from '@/studio/authoring/materials/material-theme-source'
import { BACKGROUND_THEMES } from '@/studio/runtime/core/background-theme'
import { PAGE_BACKGROUND_PRESETS, pageBackgroundPreset } from '@/studio/shared/page-background'
import { SCENE_STYLES, normalizeSceneStyle, warmBackgroundChoices } from '@/studio/shared/scene-styles'
import { appearanceItems, appearanceKey, enableDayNight } from '@/studio/shared/day-night/appearance'
import { colorTargets } from '@/studio/shared/day-night/colors'
import { enabledDayNight, otherPhase, validTimes, type DayNightPhase } from '@/studio/shared/day-night/schema'
import { findComponent } from './component-tree'

const CHOICE_TAG = 'hb-choice'
const phaseLabel = (phase: string) => (phase === 'day' ? '白天' : '晚上')
const phaseMark = (phase: string) => (phase === 'day' ? '☀ ' : '🌙 ') + phaseLabel(phase)
const TONES = [
  ['light', '浅色底'],
  ['dark', '深色底'],
] as const

type AppearanceEntry = { item: any; page: string }
type DayNightEditorHandle = {
  sync: (component?: any) => void
  phase: () => string | null | undefined
}

const byId = (name: string) => document.getElementById('day-night-' + name)

function el(tag: string, text?: string) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  return node
}

function choiceField(
  label: string,
  options: ReadonlyArray<readonly [string, string] | [string, string]>,
  value: string | null,
  onChange: (value: string) => void,
) {
  const wrap = el('label', label)
  const choice = document.createElement(CHOICE_TAG) as HTMLElement & { value: string }
  choice.setAttribute('aria-label', label)
  choice.replaceChildren(
    ...options.map(([id, text]) => {
      const option = document.createElement('option')
      option.value = id
      option.textContent = text
      return option
    }),
  )
  if (value === null) {
    const mixed = document.createElement('option')
    mixed.value = ''
    mixed.textContent = '统一选择…'
    mixed.hidden = mixed.disabled = true
    choice.prepend(mixed)
  }
  wrap.append(choice)
  // `hb-choice` 要等节点进文档后才有内部 select；调用方会同步 append，微任务里再写值。
  queueMicrotask(() => {
    choice.value = value ?? ''
  })
  choice.addEventListener('change', () => onChange(choice.value))
  return wrap
}

function bindSegments(group: HTMLElement, onPick: (value: string) => void) {
  for (const button of group.children) {
    ;(button as HTMLButtonElement).onclick = () => {
      if (button.getAttribute('aria-pressed') !== 'true') onPick((button as HTMLButtonElement).value)
    }
  }
  return (value: string) => {
    for (const button of group.children)
      button.setAttribute('aria-pressed', String((button as HTMLButtonElement).value === value))
  }
}

export function canvasAppearance(component: any, themes: Array<{ id: string; name: string }> = []) {
  const props = component.properties || {}
  if (component.type === 'page-background') {
    if (props.backgroundSource !== 'image') return pageBackgroundPreset(props.preset)[1]
    const tone = TONES.find(([id]) => id === props.backgroundTone)
    return tone ? '自传图片（' + tone[1] + '）' : '自传图片'
  }
  const sceneStyle = normalizeSceneStyle(props.sceneStyle)
  const styleLabel = props.materialThemeId
    ? themes.find((theme) => theme.id === props.materialThemeId)?.name || '自定义材质'
    : SCENE_STYLES.find(([id]) => id === sceneStyle)?.[1]
  const backgrounds = sceneStyle === 'default' ? BACKGROUND_THEMES : warmBackgroundChoices(sceneStyle)
  const backgroundId = sceneStyle === 'default' ? props.backgroundTheme : props.warmBackgroundTheme
  const backgroundChoices = backgrounds as Array<[string, string]>
  const backgroundLabel = backgroundChoices.find(([id]) => id === backgroundId)?.[1] || backgroundChoices[0][1]
  return styleLabel + ' · ' + (props.backgroundVisible === false ? '不显示背景' : backgroundLabel)
}

export function appearanceGroups(document: any) {
  const items = appearanceItems(document)
  const groups = ['interaction3d', 'page-background']
    .map((type) => items.filter(({ item }) => item.type === type))
    .filter((group) => group.length)
  const multi = new Set(groups.filter((group) => group.length > 1).map((group) => group[0].item.type))
  return { groups, details: items.filter(({ item }) => multi.has(item.type)) }
}

const alternateKey = (component: any) =>
  component.type === 'interaction3d' ? 'alternateAppearance' : 'alternateBackground'

function sharedValue(entries: AppearanceEntry[], read: (item: any) => unknown) {
  const first = read(entries[0].item)
  return entries.every(({ item }) => read(item) === first) ? first : null
}

export function alternateSelection(entries: AppearanceEntry[]) {
  const key = alternateKey(entries[0].item)
  const defaults =
    key === 'alternateAppearance'
      ? { sceneStyle: '', materialThemeId: '', backgroundTheme: 'grid', warmBackgroundTheme: 'warm-sunlight' }
      : { backgroundSource: '', preset: '', assetId: '', backgroundTone: '' }
  const values: Record<string, any> = {}
  for (const [field, fallback] of Object.entries(defaults))
    values[field] = sharedValue(entries, (item) => item.properties?.[key]?.[field] ?? fallback)
  return { values, mixed: Object.values(values).includes(null) }
}

export function setAlternate(entries: AppearanceEntry[], next: Record<string, unknown>) {
  const key = alternateKey(entries[0].item)
  for (const { item } of entries) item.properties[key] = { ...next }
}

export function setOriginalColors(components: any[], locked: boolean) {
  for (const component of colorTargets(components))
    locked
      ? ((component.style ??= {}).dayNightLockOriginal = true)
      : component.style && delete component.style.dayNightLockOriginal
}

export function startColorSelection(
  event: PointerEvent,
  renderer: any,
  components: any[],
  onSelect: (ids: string[]) => void,
) {
  if (
    !(renderer?.dayNightRuntime || renderer?.dayNight) ||
    !renderer.options?.editable ||
    renderer.activeEditorGestures?.size ||
    event.button !== 0 ||
    !event.isPrimary ||
    event.pointerType === 'touch'
  )
    return
  const canvas = renderer.canvas as HTMLElement | undefined
  if (!canvas) return
  const target = event.target as Element | null
  if (target !== canvas && !target?.closest?.('.hb-component-page-background.layout-fill')) return
  const { clientX, clientY, pointerId } = event
  const box = document.createElement('div')
  box.className = 'day-night-selection'
  const abort = new AbortController()
  const { signal } = abort
  const finish = () => {
    abort.abort()
    box.remove()
    canvas.hasPointerCapture(pointerId) && canvas.releasePointerCapture(pointerId)
    renderer.finishEditorGesture?.(finish)
  }
  canvas.setPointerCapture(pointerId)
  renderer.registerActiveEditorGesture?.(finish)
  window.addEventListener('blur', finish, { signal })
  for (const type of ['lostpointercapture', 'pointercancel'])
    canvas.addEventListener(
      type,
      (pointerEvent) => {
        ;(pointerEvent as PointerEvent).pointerId === pointerId && finish()
      },
      { signal },
    )
  canvas.addEventListener(
    'pointermove',
    (moveEvent) => {
      const pointer = moveEvent as PointerEvent
      if (pointer.pointerId !== pointerId) return
      const width = Math.abs(clientX - pointer.clientX)
      const height = Math.abs(clientY - pointer.clientY)
      if (!box.isConnected && Math.max(width, height) < 5) return
      box.isConnected || document.body.append(box)
      Object.assign(box.style, {
        left: Math.min(clientX, pointer.clientX) + 'px',
        top: Math.min(clientY, pointer.clientY) + 'px',
        width: width + 'px',
        height: height + 'px',
      })
    },
    { signal },
  )
  canvas.addEventListener(
    'pointerup',
    (upEvent) => {
      const pointer = upEvent as PointerEvent
      if (pointer.pointerId !== pointerId) return
      const rect = box.isConnected ? box.getBoundingClientRect() : null
      finish()
      if (!rect) return
      const hits = components.filter((component) => {
        if (
          component.type === 'interaction3d' ||
          component.type === 'page-background' ||
          component.properties?.layoutMode === 'fill'
        )
          return false
        const host = renderer.componentHosts.get(component.id)?.getBoundingClientRect()
        if (!host?.width || !host.height) return false
        const cx = host.x + host.width / 2
        const cy = host.y + host.height / 2
        return cx >= rect.left && cx <= rect.right && cy >= rect.top && cy <= rect.bottom
      })
      colorTargets(hits).length && onSelect(hits.map((component) => component.id))
    },
    { signal },
  )
}

export function createDayNightEditor(options: {
  current: () => any
  apply: (original: any, draft: any) => Promise<unknown> | unknown
  preview: (phase: string) => void
  loadThemes: () => Promise<MaterialThemeDocument[]>
  images: () => Array<{ assetId: string; name?: string }>
  upload: (files: FileList) => Promise<{ assetId: string; name?: string }>
  selection: () => string[]
  mutate: (mutator: (document: any) => void) => Promise<unknown> | unknown
}): DayNightEditorHandle {
  const popup = byId('popup') as HTMLElement | null
  const popupRow = byId('popup-row')
  const popupHint = byId('popup-hint')
  const dialog = byId('dialog') as HTMLDialogElement | null
  const form = byId('form') as HTMLFormElement | null
  if (!popup || !popupRow || !popupHint || !dialog || !form) {
    return { sync() {}, phase: () => options.current()?.dayNight?.basePhase }
  }

  const setPopup = bindSegments(popup, (value) => {
    Promise.resolve(
      options.mutate((document) => {
        value === 'auto' ? delete document.popupTheme : (document.popupTheme = value)
      }),
    ).finally(() => syncPopup(options.current()))
  })

  function syncPopup(document: any) {
    popupRow!.hidden = !document
    const theme = document?.popupTheme ?? 'auto'
    setPopup(theme)
    popupHint!.hidden = theme === 'auto'
    theme === 'auto'
      ? popup!.removeAttribute('aria-describedby')
      : popup!.setAttribute('aria-describedby', 'day-night-popup-hint')
  }

  const lock = byId('lock') as HTMLButtonElement | null
  const selectedComponents = (document: any, ids: string[]) => ids.map((id) => findComponent(document, id)?.component)
  function syncLock(document: any) {
    const lockRow = byId('lock-row')
    const mixed = byId('mixed')
    if (!lock || !lockRow || !mixed) return
    const targets = enabledDayNight(document?.dayNight)
      ? colorTargets(selectedComponents(document, options.selection()))
      : []
    lockRow.hidden = !targets.length
    const locked = targets.filter((item) => item.style?.dayNightLockOriginal === true).length
    const partial = locked > 0 && locked < targets.length
    lock.setAttribute('aria-checked', partial ? 'mixed' : String(locked > 0))
    mixed.hidden = !partial
  }
  if (lock) {
    lock.onclick = () => {
      const ids = options.selection()
      const next = lock.getAttribute('aria-checked') !== 'true'
      Promise.resolve(options.mutate((document) => setOriginalColors(selectedComponents(document, ids), next))).finally(
        () => syncLock(options.current()),
      )
    }
  }

  const enabled = byId('enabled') as HTMLButtonElement
  const preview = byId('preview') as HTMLElement
  const summary = byId('summary') as HTMLElement
  const error = byId('error') as HTMLElement
  const dayStart = byId('day') as HTMLInputElement
  const nightStart = byId('night') as HTMLInputElement
  const submit = form.querySelector('[type=submit]') as HTMLButtonElement
  let original: any
  let draft: any
  let themes: MaterialThemeDocument[] = []
  let previewPhase: string | null = null
  let projectId: string | undefined
  let summaryId: string | undefined
  let uploading = false
  const userImages = () => options.images().filter((item) => item.assetId.startsWith('user:'))
  const currentPhase = () => previewPhase || options.current()?.dayNight?.basePhase

  function sync(component?: any) {
    const document = options.current()
    syncLock(document)
    syncPopup(document)
    if (projectId !== document?.projectId || !enabledDayNight(document?.dayNight)) previewPhase = null
    projectId = document?.projectId
    const open = byId('open')
    if (open) open.hidden = !document
    preview.hidden = !enabledDayNight(document?.dayNight)
    for (const button of preview.children)
      button.setAttribute('aria-pressed', String((button as HTMLElement).dataset.phase === currentPhase()))
    summary.hidden = preview.hidden || !['interaction3d', 'page-background'].includes(component?.type)
    if (summary.hidden) return
    summaryId = component.id
    const alternateAppearance = component.properties?.alternateAppearance
    const alternateBackground = component.properties?.alternateBackground
    let label = '未设置'
    if (alternateAppearance)
      label = alternateAppearance.materialThemeId
        ? themes.find((theme) => theme.id === alternateAppearance.materialThemeId)?.name || '自定义材质'
        : SCENE_STYLES.find(([id]) => id === alternateAppearance.sceneStyle)?.[1] || '未设置'
    if (alternateBackground)
      label =
        alternateBackground.backgroundSource === 'image'
          ? userImages().find((item) => item.assetId === alternateBackground.assetId)?.name || '自传图片'
          : String(pageBackgroundPreset(alternateBackground.preset)[1])
    const span = summary.querySelector('span')
    if (span) span.textContent = phaseLabel(otherPhase(document.dayNight.basePhase)) + '外观：' + label
  }

  function showPreview(phase: string) {
    previewPhase = phase
    for (const button of preview.children)
      button.setAttribute('aria-pressed', String((button as HTMLElement).dataset.phase === phase))
    options.preview(phase)
  }

  preview.addEventListener('click', (event) => {
    const phase = (event.target as HTMLElement).closest('[data-phase]')?.getAttribute('data-phase')
    if (!phase || preview.hidden) return
    showPreview(phase)
  })

  const details = byId('details') as HTMLDetailsElement
  const pages = byId('pages') as HTMLElement
  const groups = byId('groups') as HTMLElement
  const sections = new Map<HTMLElement, AppearanceEntry[]>()

  function renderSection(section: HTMLElement, entries: AppearanceEntry[], refresh: () => void) {
    const { item, page } = entries[0]
    const is3d = item.type === 'interaction3d'
    const kind = is3d ? '3D 外观' : '页面背景'
    const name = item.properties.label || item.properties.instanceName || (is3d ? '3D 交互' : kind)
    const title =
      entries.length > 1
        ? '全部 ' + kind + '（共 ' + entries.length + ' 项）'
        : section.closest('details')
          ? '页面：' + page + ' · 控件：' + name
          : kind + '（' + page + '）'
    const basePhase = draft.dayNight.basePhase as DayNightPhase
    const alternatePhase = otherPhase(basePhase)
    const allImages = !is3d && entries.every(({ item: current }) => current.properties.backgroundSource === 'image')
    const canvasTone = allImages && sharedValue(entries, (current) => current.properties.backgroundTone)
    const canvasLabel =
      sharedValue(entries, appearanceKey) !== null && canvasTone !== null
        ? canvasAppearance(item, themes)
        : '各页面不同'
    section.replaceChildren(el('strong', title), el('p', phaseMark(basePhase) + '（当前画布）：' + canvasLabel))
    if (allImages)
      section.append(
        choiceField(phaseLabel(basePhase) + '图片底色', TONES, canvasTone as string | null, (tone) => {
          for (const { item: current } of entries) current.properties.backgroundTone = tone
          refresh()
        }),
      )
    const { values, mixed } = alternateSelection(entries)
    const heading = el('h4', phaseMark(alternatePhase) + '切换为：')
    if (mixed) {
      heading.append(el('span', '各页面已分别设置'))
      heading.append(el('small', '重新选择将统一此类外观'))
    }
    section.append(heading)
    const applyAlternate = (next: Record<string, unknown>) => {
      setAlternate(entries, next)
      refresh()
    }
    if (is3d) {
      const styles: Array<[string, string]> = [
        ...SCENE_STYLES.map(([id, label]) => [id, label] as [string, string]),
        ...themes.map((theme) => [theme.id, theme.name + '（自定义）'] as [string, string]),
      ]
      if (values.materialThemeId && !themes.some((theme) => theme.id === values.materialThemeId))
        styles.push([values.materialThemeId, '已选自定义材质'])
      const selected =
        values.materialThemeId === null || !values.sceneStyle ? null : values.materialThemeId || values.sceneStyle
      const backgrounds = {
        backgroundTheme: values.backgroundTheme ?? 'grid',
        warmBackgroundTheme: values.warmBackgroundTheme ?? 'warm-sunlight',
      }
      section.append(
        choiceField('3D 风格', styles, selected, (value) => {
          const theme = themes.find((item) => item.id === value)
          applyAlternate({ ...backgrounds, sceneStyle: theme?.baseStyle || value, materialThemeId: theme?.id || '' })
        }),
      )
      if (!selected) return
      const warm = values.sceneStyle !== 'default'
      const field = warm ? 'warmBackgroundTheme' : 'backgroundTheme'
      const choices = (warm ? warmBackgroundChoices(values.sceneStyle) : BACKGROUND_THEMES) as Array<[string, string]>
      section.append(
        choiceField('背景主题', choices, values[field], (value) =>
          applyAlternate({ ...values, ...backgrounds, [field]: value }),
        ),
      )
      return
    }
    const oppositeTone = basePhase === 'day' ? 'dark' : 'light'
    const setPreset = (preset: string) => applyAlternate({ backgroundSource: 'preset', preset })
    const setImage = (assetId: string, tone: string) =>
      applyAlternate({ backgroundSource: 'image', assetId, backgroundTone: tone })
    section.append(
      choiceField(
        '背景来源',
        [
          ['preset', '内置背景'],
          ['image', '自传图片'],
        ],
        values.backgroundSource,
        (value) =>
          value === 'image'
            ? applyAlternate({ backgroundSource: value, backgroundTone: oppositeTone })
            : setPreset(oppositeTone === 'dark' ? 'default/grid' : 'natural-wood/warm-sunlight'),
      ),
    )
    if (values.backgroundSource === 'preset')
      section.append(
        choiceField(
          '内置背景',
          PAGE_BACKGROUND_PRESETS.map(([id, label]) => [id, label] as [string, string]),
          values.preset,
          setPreset,
        ),
      )
    else if (values.backgroundSource === 'image') {
      const pick = (assetId: string) => setImage(assetId, values.backgroundTone || oppositeTone)
      section.append(
        choiceField(
          '自传图片',
          [
            ['', '选择图片'],
            ...userImages().map((item) => [item.assetId, item.name || item.assetId] as [string, string]),
          ],
          values.assetId ?? '',
          pick,
        ),
      )
      const file = el('input') as HTMLInputElement
      file.type = 'file'
      file.accept = '.jpg,.jpeg,.png,.webp,.svg'
      file.hidden = true
      const upload = el('button', '上传图片') as HTMLButtonElement
      upload.type = 'button'
      upload.onclick = () => file.click()
      file.onchange = async () => {
        if (!file.files?.length || uploading) return
        const snapshot = draft
        const previous = entries.map(({ item: current }) => current.properties.alternateBackground)
        uploading = true
        submit.disabled = true
        upload.textContent = '正在上传…'
        try {
          const uploaded = await options.upload(file.files)
          snapshot === draft &&
            dialog!.open &&
            entries.every(({ item: current }, index) => current.properties.alternateBackground === previous[index]) &&
            pick(uploaded.assetId)
        } catch (uploadError: any) {
          snapshot === draft && (error.textContent = uploadError.message)
        } finally {
          uploading = false
          submit.disabled = false
          upload.textContent = '上传图片'
        }
      }
      if (values.assetId !== null)
        section.append(
          choiceField(
            phaseLabel(alternatePhase) + '图片底色',
            TONES,
            values.backgroundTone === '' ? oppositeTone : values.backgroundTone,
            (tone) => setImage(values.assetId, tone),
          ),
        )
      section.append(upload, file)
    }
  }

  const setMode = bindSegments(byId('mode') as HTMLElement, (value) => {
    if (value === 'sun' && !validTimes(draft.dayNight)) {
      error.textContent = '请先填写两个不同的时间。'
      return
    }
    draft.dayNight.mode = value
    syncSchedule()
  })
  const setBase = bindSegments(byId('base') as HTMLElement, (value) => {
    draft.dayNight.basePhase = value
    renderLooks()
  })

  function syncEnabled(focusId?: string) {
    const on = enabledDayNight(draft.dayNight)
    enabled.setAttribute('aria-checked', String(on))
    byId('options')!.hidden = !on
    byId('intro')!.hidden = on
    if (!on) {
      dayStart.disabled = nightStart.disabled = true
      return
    }
    syncSchedule()
    renderLooks(focusId)
  }

  function syncSchedule() {
    const config = draft.dayNight
    const custom = config.mode === 'schedule'
    setMode(config.mode)
    dayStart.disabled = nightStart.disabled = !custom
    byId('times')!.hidden = !custom
    dayStart.value = config.dayStart
    nightStart.value = config.nightStart
    byId('fallback')!.textContent = custom
      ? '按显示设备的本地时间切换，时间可以跨过午夜。'
      : '日出日落数据不可用时，按本地时间 ' + config.dayStart + ' 进入白天，' + config.nightStart + ' 进入晚上。'
  }

  function refreshSection(section: HTMLElement, entries: AppearanceEntry[]) {
    renderSection(section, entries, () => {
      for (const [other, otherEntries] of sections)
        entries[0].item.type === otherEntries[0].item.type &&
          (section === other || entries.length > 1 || otherEntries.length > 1) &&
          refreshSection(other, otherEntries)
    })
  }

  function mountSection(host: HTMLElement, entries: AppearanceEntry[]) {
    const section = el('section') as HTMLElement
    entries.length === 1
      ? (section.dataset.appearanceId = entries[0].item.id)
      : (section.dataset.appearanceGroup = entries[0].item.type)
    host.append(section)
    sections.set(section, entries)
    refreshSection(section, entries)
  }

  function renderLooks(focusId?: string) {
    const basePhase = draft.dayNight.basePhase as DayNightPhase
    setBase(basePhase)
    byId('alternate')!.textContent =
      '平时编辑的画布用于' + phaseLabel(basePhase) + '，下面只需配置' + phaseLabel(otherPhase(basePhase)) + '外观。'
    const grouped = appearanceGroups(draft)
    byId('alternate')!.hidden = !grouped.groups.length
    sections.clear()
    groups.replaceChildren()
    pages.replaceChildren()
    for (const group of grouped.groups) mountSection(groups, group)
    grouped.groups.length || groups.append(el('p', '当前仪表盘还没有 3D 控件或页面背景。'))
    details.hidden = !grouped.details.length
    details.querySelector('summary')!.textContent = '按页面分别微调（共 ' + grouped.details.length + ' 项）'
    const fillPages = () => {
      if (details.open && !pages.childElementCount) for (const entry of grouped.details) mountSection(pages, [entry])
    }
    details.ontoggle = fillPages
    if (focusId && grouped.details.some(({ item }) => item.id === focusId)) details.open = true
    fillPages()
    if (focusId) {
      const section = [...sections.keys()].find((node) => node.dataset.appearanceId === focusId)
      section && focusSection(section)
    }
  }

  function focusSection(section: HTMLElement) {
    requestAnimationFrame(() => {
      if (!dialog!.open || !section.isConnected) return
      section.scrollIntoView({ block: 'center' })
      const focusTarget =
        (section.querySelector('.custom-select-button') as HTMLElement | null) ||
        (section.querySelector(CHOICE_TAG) as HTMLElement | null)
      focusTarget?.focus({ preventScroll: true })
    })
  }

  function openDialog(focusId?: string) {
    original = options.current()
    if (!original) return
    draft = structuredClone(original)
    enabledDayNight(draft.dayNight) && enableDayNight(draft)
    error.textContent = ''
    details.open = false
    dialog!.showModal()
    const body = dialog!.querySelector('.day-night-body') as HTMLElement | null
    if (body) body.scrollTop = 0
    syncEnabled(focusId)
    const opened = draft
    options
      .loadThemes()
      .then((next) => {
        if (opened !== draft || !dialog!.open) return
        themes = next
        if (!enabledDayNight(draft.dayNight)) return
        for (const [section, entries] of sections) {
          if (entries[0].item.type !== 'interaction3d') continue
          const focused = section.contains(document.activeElement)
          refreshSection(section, entries)
          focused && focusSection(section)
        }
      })
      .catch(() => {
        opened === draft && dialog!.open && (error.textContent = '无法读取自定义材质，仍可使用内置风格。')
      })
  }

  const openButton = byId('open')
  if (openButton) openButton.onclick = () => openDialog()
  const summaryButton = summary.querySelector('button')
  if (summaryButton) summaryButton.onclick = () => openDialog(summaryId)
  for (const dismiss of dialog.querySelectorAll('[data-dismiss]'))
    (dismiss as HTMLElement).onclick = () => dialog.close()
  dialog.addEventListener('close', () => {
    original = draft = null
    sections.clear()
    details.ontoggle = null
    groups.replaceChildren()
    pages.replaceChildren()
  })
  enabled.onclick = () => {
    error.textContent = ''
    enabledDayNight(draft.dayNight) ? (draft.dayNight.enabled = false) : enableDayNight(draft)
    syncEnabled()
  }
  dayStart.oninput = () => {
    draft.dayNight.dayStart = dayStart.value
    error.textContent = ''
  }
  nightStart.oninput = () => {
    draft.dayNight.nightStart = nightStart.value
    error.textContent = ''
  }
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (uploading || submit.disabled || !draft) return
    if (original !== options.current()) {
      error.textContent = '仪表盘已更新，请重新打开设置。'
      return
    }
    const on = enabledDayNight(draft.dayNight)
    if (!on && !original.dayNight?.enabled) {
      dialog.close()
      return
    }
    if (on && !validTimes(draft.dayNight)) {
      error.textContent = '请填写两个不同的开始时间。'
      return
    }
    const backgrounds = on ? appearanceItems(draft).filter(({ item }) => item.type === 'page-background') : []
    const missing = backgrounds.find(({ item }) => {
      const alternate = item.properties.alternateBackground
      return alternate?.backgroundSource === 'image' && !alternate.assetId
    })
    if (missing) {
      error.textContent = '请为自传背景选择图片。'
      alternateSelection(backgrounds).mixed && renderLooks(missing.item.id)
      return
    }
    submit.disabled = true
    const snapshot = draft
    const previewAfter = on ? otherPhase(draft.dayNight.basePhase as DayNightPhase) : null
    try {
      await options.apply(original, on ? draft : null)
      if (snapshot !== draft) return
      dialog.close()
      if (previewAfter) {
        showPreview(previewAfter)
        sync()
      }
    } catch (applyError: any) {
      snapshot === draft && (error.textContent = applyError.message)
    } finally {
      submit.disabled = false
    }
  }

  return { sync, phase: currentPhase }
}

export async function loadDayNightMaterialThemes() {
  return listMaterialThemes()
}
